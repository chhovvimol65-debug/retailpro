import crypto from 'crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AppError } from '@/src/lib/errors/app-error';
import {
  assertUsernameLoginAllowed,
  clearUsernameLoginFailures,
  createRateLimiter,
  extractClientIp,
  recordUsernameLoginFailure,
} from '@/src/lib/http/rate-limit';
import { logger } from '@/src/lib/logging/logger';
import {
  assertCanAssignRole,
  assertCanModifyRolePermissions,
  assertCanModifyTargetUser,
  assertCanResetTargetPassword,
  assertCanUpsertUserOverride,
  planRolePermissionDiff,
} from '@/src/lib/permissions/escalation-guard';
import {
  assertNotLastActiveAdmin,
  PERMISSION_CATALOG,
} from '@/src/lib/permissions/rbac';
import { resolvePublicSupabaseFromRecord } from '@/src/lib/supabase/public-env';
import {
  createServerAdminSupabaseClient,
  createServerAnonSupabaseClient,
} from '@/src/lib/supabase/server';
import {
  adminResetPasswordSchema,
  bootstrapAdminSchema,
  createRoleSchema,
  createUserSchema,
  forgotPasswordRequestSchema,
  loginFailedAuditSchema,
  paginationSchema,
  parseWithAppError,
  registerSessionSchema,
  signInSchema,
  updateRolePermissionsSchema,
  updateUserSchema,
  upsertUserOverrideSchema,
  userPreferencesSchema,
} from '@/src/lib/validation/schemas';
import {
  formatSupabaseAuthError,
  resolveSafeRedirectUrl,
} from '@/src/modules/auth/recovery-url';
import {
  assertAal2IfEnforced,
  invalidateAuthCache,
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import {
  deriveBaseUsernameFromEmail,
  resolveLegacyUsernameMap,
} from '@/src/modules/auth/username-fallback';
import { buildImmutableAuditRecord } from '@/src/services/audit-service';
import type { PermissionKey } from '@/src/types/domain';

const uuidParamSchema = z.string().uuid();

function requireUuidParam(value: string | undefined): string {
  return parseWithAppError(uuidParamSchema, value);
}

let activeAdminCache: { count: number; expiresAtMs: number } | null = null;

export function invalidateActiveAdminsCache(): void {
  activeAdminCache = null;
}

async function countActiveAdmins(): Promise<number> {
  const now = Date.now();
  if (process.env.VITEST !== 'true' && activeAdminCache && activeAdminCache.expiresAtMs > now) {
    return activeAdminCache.count;
  }

  const adminClient = createServerAdminSupabaseClient();
  const { data: adminRole } = await adminClient
    .from('roles')
    .select('id')
    .eq('role_key', 'admin')
    .single();

  if (!adminRole) {
    return 0;
  }

  const { count, error } = await adminClient
    .from('user_profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role_id', adminRole.id)
    .eq('is_active', true)
    .is('deleted_at', null);

  if (error) {
    throw new AppError('INTERNAL_ERROR', { cause: error });
  }
  const resolved = count ?? 0;
  if (process.env.VITEST !== 'true') {
    activeAdminCache = { count: resolved, expiresAtMs: Date.now() + 10_000 };
  }
  return resolved;
}

async function writeAuditLog(params: Parameters<typeof buildImmutableAuditRecord>[0]): Promise<void> {
  const adminClient = createServerAdminSupabaseClient();
  const record = buildImmutableAuditRecord(params);
  const { error } = await adminClient.from('audit_logs').insert(record);
  if (error) {
    logger.error('audit', 'insert_failed', { module: params.module, action: params.action });
  }
}

function maskEmailForAudit(email: string): string {
  const [local = '', domain = ''] = email.toLowerCase().split('@');
  const prefix = local.slice(0, Math.min(2, local.length));
  return `${prefix}***@${domain}`;
}

function maskUsernameForAudit(username: string): string {
  const normalized = username.trim().toLowerCase();
  const prefix = normalized.slice(0, Math.min(2, normalized.length));
  return `${prefix}***`;
}

function buildInternalAuthEmail(): string {
  return `noemail_${crypto.randomUUID()}@internal.retailpro.local`;
}

function normalizeOptionalEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

function isMissingUsernameColumnError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    Boolean(err.message?.toLowerCase().includes('username') && err.message?.toLowerCase().includes('column'))
  );
}

function isInternalPlaceholderEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.trim().toLowerCase().endsWith('@internal.retailpro.local'));
}

export function mapSupabasePasswordResetError(err: {
  message?: string;
  status?: number;
  code?: string;
}): AppError {
  const rawMessage = err.message ?? '';
  const code = err.code ?? '';
  const lower = `${code} ${rawMessage}`.toLowerCase();

  if (
    err.status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('security purposes, you can only request this after') ||
    lower.includes('too many requests')
  ) {
    return new AppError('RATE_LIMITED', {
      messages: {
        en: formatSupabaseAuthError(rawMessage, 'en', code),
        km: formatSupabaseAuthError(rawMessage, 'km', code),
      },
      cause: err,
    });
  }

  if (
    lower.includes('redirect') &&
    (lower.includes('not allowed') || lower.includes('invalid') || lower.includes('url'))
  ) {
    return new AppError('VALIDATION_FAILED', {
      messages: {
        en: formatSupabaseAuthError(rawMessage, 'en', code),
        km: formatSupabaseAuthError(rawMessage, 'km', code),
      },
      cause: err,
    });
  }

  return new AppError('CONFIG_MISSING', {
    messages: {
      en: 'Unable to send password reset email via Supabase. Please verify Supabase Redirect URLs / SMTP settings or ask an Admin to reset your password.',
      km: 'មិនអាចផ្ញើអ៊ីមែលកំណត់ពាក្យសម្ងាត់តាម Supabase បានទេ។ សូមពិនិត្យ Redirect URLs / SMTP ក្នុង Supabase ឬទាក់ទង Admin ដើម្បីកំណត់ពាក្យសម្ងាត់ថ្មី។',
    },
    cause: err,
  });
}

const passwordChangedSchema = z.object({
  source: z.enum(['profile', 'recovery']).default('profile'),
});

function timingSafeTokenMatch(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash('sha256').update(provided).digest();
  const expectedDigest = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

let bootstrapAdminQueue: Promise<void> = Promise.resolve();

async function withBootstrapMutex<T>(fn: () => Promise<T>): Promise<T> {
  const prev = bootstrapAdminQueue;
  let release!: () => void;
  bootstrapAdminQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

export function createPhase2AuthRouter(): Router {
  const router = Router();
  const publicConfigLimiter = createRateLimiter({
    keyPrefix: 'auth:public-config',
    windowMs: 60_000,
    maxRequests: 60,
    memoryOnly: true,
  });
  const bootstrapAdminLimiter = createRateLimiter({
    keyPrefix: 'auth:bootstrap-admin',
    windowMs: 15 * 60_000,
    maxRequests: 10,
  });
  const loginFailedLimiter = createRateLimiter({
    keyPrefix: 'auth:login-failed',
    windowMs: 15 * 60_000,
    maxRequests: 15,
  });
  const usernameLoginLimiter = createRateLimiter({
    keyPrefix: 'auth:login-username',
    windowMs: 15 * 60_000,
    maxRequests: 30,
  });
  const passwordResetLimiter = createRateLimiter({
    keyPrefix: 'auth:request-reset',
    windowMs: 15 * 60_000,
    maxRequests: 10,
  });

  // 0. Public runtime Supabase config for browser client (URL + Anon Key only; never service role key)
  router.get('/auth/public-config', publicConfigLimiter, (_req: Request, res: Response) => {
    const resolved = resolvePublicSupabaseFromRecord(process.env);
    const configured = Boolean(resolved.supabaseUrl && resolved.supabaseAnonKey);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      configured,
      reason: configured
        ? null
        : resolved.hasMisconfiguredSecretKey
          ? 'SECRET_KEY_IN_PUBLIC_ENV'
          : resolved.hasMaskedKeyPlaceholder
            ? 'MASKED_KEY_PLACEHOLDER'
            : 'MISSING_PUBLIC_CONFIG',
      missingKeys: resolved.missingKeys,
      supabaseUrl: configured ? resolved.supabaseUrl : null,
      supabaseAnonKey: configured ? resolved.supabaseAnonKey : null,
    });
  });

  // 1. Bootstrap status (public read-only boolean check)
  router.get('/auth/bootstrap-status', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const activeAdmins = await countActiveAdmins();
      res.json({ ok: true, needsAdminSetup: activeAdmins === 0 });
    } catch (error) {
      next(error);
    }
  });

  // 2. One-time First-Run Admin setup (locks permanently once 1 active Admin exists)
  router.post(
    '/auth/bootstrap-admin',
    bootstrapAdminLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const configuredToken =
          process.env.BOOTSTRAP_TOKEN?.trim() || process.env.ADMIN_BOOTSTRAP_TOKEN?.trim() || '';
        const providedHeader =
          typeof req.headers['x-bootstrap-token'] === 'string'
            ? req.headers['x-bootstrap-token'].trim()
            : '';
        const providedBodyToken =
          typeof (req.body as { bootstrapToken?: unknown } | undefined)?.bootstrapToken === 'string'
            ? ((req.body as { bootstrapToken?: string }).bootstrapToken ?? '').trim()
            : '';
        const providedToken = providedHeader || providedBodyToken;

        if (process.env.NODE_ENV === 'production' && !configuredToken) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Public admin bootstrap is disabled in production. Set BOOTSTRAP_TOKEN or seed the initial admin via SQL.',
              km: 'ការបង្កើតគណនី Admin ជាសាធារណៈត្រូវបានបិទក្នុង production។ សូមកំណត់ BOOTSTRAP_TOKEN ឬបង្កើតតាម SQL។',
            },
          });
        }

        if (configuredToken && (!providedToken || !timingSafeTokenMatch(providedToken, configuredToken))) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Invalid or missing bootstrap authorization token.',
              km: 'Bootstrap token មិនត្រឹមត្រូវ ឬមិនត្រូវបានផ្តល់។',
            },
          });
        }

        const result = await withBootstrapMutex(async () => {
          const activeAdmins = await countActiveAdmins();
          if (activeAdmins > 0) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Initial Admin account has already been claimed.',
                km: 'គណនី Admin ដំបូងត្រូវបានបង្កើតរួចហើយ។',
              },
            });
          }

          const body = parseWithAppError(bootstrapAdminSchema, req.body);
          const adminClient = createServerAdminSupabaseClient();

          const { data: existingUsername, error: usernameLookupErr } = await adminClient
            .from('user_profiles')
            .select('id')
            .eq('username', body.username)
            .is('deleted_at', null)
            .maybeSingle();

          if (isMissingUsernameColumnError(usernameLookupErr)) {
            throw new AppError('CONFIG_MISSING', {
              messages: {
                en: 'Database migration 0008_username_login.sql must be applied before creating username accounts.',
                km: 'សូមដំណើរការ SQL Migration 0008_username_login.sql លើ Supabase ជាមុនសិន។',
              },
            });
          }

          if (existingUsername) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'Username already exists.',
                km: 'ឈ្មោះអ្នកប្រើប្រាស់ (Username) នេះមានរួចហើយ។',
              },
            });
          }

          const { data: adminRole, error: roleError } = await adminClient
            .from('roles')
            .select('id')
            .eq('role_key', 'admin')
            .single();

          if (roleError || !adminRole) {
            throw new AppError('CONFIG_MISSING', {
              message: 'Admin role not seeded. Run supabase/seed.sql first.',
            });
          }

          const { error: guardAcquireErr } = await adminClient.rpc('claim_admin_bootstrap_guard', {
            p_action: 'ACQUIRE',
            p_user_id: null,
          });
          if (guardAcquireErr) {
            if (guardAcquireErr.message?.includes('AUTH_FORBIDDEN')) {
              throw new AppError('AUTH_FORBIDDEN', {
                messages: {
                  en: 'Initial Admin account has already been claimed.',
                  km: 'គណនី Admin ដំបូងត្រូវបានបង្កើតរួចហើយ។',
                },
              });
            }
            if (!guardAcquireErr.message?.includes('Could not find the function')) {
              throw new AppError('INTERNAL_ERROR', { cause: guardAcquireErr });
            }
          }

          const releaseBootstrapGuard = async () => {
            try {
              await adminClient.rpc('claim_admin_bootstrap_guard', {
                p_action: 'RELEASE',
                p_user_id: null,
              });
            } catch {
              // Best-effort guard release
            }
          };

          const realEmail = normalizeOptionalEmail(body.email);
          const authEmail = realEmail ?? buildInternalAuthEmail();

          const { data: createdAuth, error: createAuthError } =
            await adminClient.auth.admin.createUser({
              email: authEmail,
              password: body.password,
              email_confirm: true,
              user_metadata: {
                username: body.username,
                full_name_en: body.fullNameEn,
                full_name_km: body.fullNameKm || null,
              },
            });

          if (createAuthError || !createdAuth.user) {
            await releaseBootstrapGuard();
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: createAuthError?.message ?? 'Unable to create Admin user.',
                km: 'មិនអាចបង្កើតគណនី Admin បានទេ។ Username ឬអ៊ីមែលអាចមានរួចហើយ។',
              },
            });
          }

          const { error: profileError } = await adminClient.from('user_profiles').insert({
            id: createdAuth.user.id,
            username: body.username,
            email: realEmail,
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null,
            role_id: adminRole.id,
            is_active: true,
          });

          if (profileError) {
            await adminClient.auth.admin.deleteUser(createdAuth.user.id);
            await releaseBootstrapGuard();
            throw new AppError('INTERNAL_ERROR', { cause: profileError });
          }

          // Cross-instance race guard: if another request claimed Admin simultaneously, roll back ours
          const { data: activeAdminRows } = await adminClient
            .from('user_profiles')
            .select('id')
            .eq('role_id', adminRole.id)
            .eq('is_active', true)
            .is('deleted_at', null)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true });

          if (
            activeAdminRows &&
            activeAdminRows.length > 1 &&
            activeAdminRows[0]?.id !== createdAuth.user.id
          ) {
            await adminClient.from('user_profiles').delete().eq('id', createdAuth.user.id);
            await adminClient.auth.admin.deleteUser(createdAuth.user.id);
            await releaseBootstrapGuard();
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Initial Admin account has already been claimed.',
                km: 'គណនី Admin ដំបូងត្រូវបានបង្កើតរួចហើយ។',
              },
            });
          }

          await adminClient.rpc('claim_admin_bootstrap_guard', {
            p_action: 'FINALIZE',
            p_user_id: createdAuth.user.id,
          });

          await writeAuditLog({
            actorUserId: createdAuth.user.id,
            action: 'CREATE',
            module: 'auth',
            recordId: createdAuth.user.id,
            afterValue: {
              username: body.username,
              email: realEmail,
              roleKey: 'admin',
              bootstrap: true,
            },
          });

          invalidateActiveAdminsCache();
          return { userId: createdAuth.user.id };
        });

        res.status(201).json({ ok: true, userId: result.userId });
      } catch (error) {
        next(error);
      }
    },
  );

  // 2b. Username-only sign-in proxy (never leaks internal/recovery email or account existence)
  router.post(
    '/auth/login-with-username',
    usernameLoginLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(signInSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        let profileRow: { id: string; username?: string | null; email: string | null; is_active: boolean } | null = null;
        let profileLookupErr: { code?: string; message?: string } | null = null;

        const [, primaryLookup] = await Promise.all([
          assertUsernameLoginAllowed(body.username),
          adminClient
            .from('user_profiles')
            .select('id, username, email, is_active')
            .eq('username', body.username)
            .is('deleted_at', null)
            .maybeSingle(),
        ]);

        if (isMissingUsernameColumnError(primaryLookup.error)) {
          const legacyUsers = await adminClient
            .from('user_profiles')
            .select('id, email, is_active, created_at')
            .is('deleted_at', null)
            .order('created_at', { ascending: true });

          if (legacyUsers.error) {
            profileLookupErr = legacyUsers.error;
          } else {
            const legacyMap = resolveLegacyUsernameMap(legacyUsers.data ?? []);
            const matched = (legacyUsers.data ?? []).find(
              (row) => legacyMap.get(row.id) === body.username,
            );
            if (matched) {
              profileRow = {
                id: matched.id,
                username: legacyMap.get(matched.id) ?? deriveBaseUsernameFromEmail(matched.email, matched.id),
                email: matched.email ?? null,
                is_active: matched.is_active,
              };
            }
          }
        } else {
          profileRow = primaryLookup.data;
          profileLookupErr = primaryLookup.error;
        }

        const invalidCredsError = () =>
          new AppError('AUTH_UNAUTHORIZED', {
            messages: {
              en: 'Invalid username or password.',
              km: 'ឈ្មោះអ្នកប្រើប្រាស់ ឬពាក្យសម្ងាត់មិនត្រឹមត្រូវ។',
            },
          });

        if (profileLookupErr || !profileRow || !profileRow.is_active) {
          const maskedUsername = maskUsernameForAudit(body.username);
          await Promise.all([
            recordUsernameLoginFailure(body.username),
            writeAuditLog({
              actorUserId: null,
              action: 'LOGIN_FAILED',
              module: 'auth',
              recordId: maskedUsername,
              afterValue: { maskedUsername },
            }),
          ]);
          throw invalidCredsError();
        }

        const { data: authUserData, error: authUserErr } = await adminClient.auth.admin.getUserById(
          profileRow.id,
        );
        const authEmail = authUserData?.user?.email ?? profileRow.email ?? null;
        if (authUserErr || !authEmail) {
          const maskedUsername = maskUsernameForAudit(body.username);
          await Promise.all([
            recordUsernameLoginFailure(body.username),
            writeAuditLog({
              actorUserId: profileRow.id,
              action: 'LOGIN_FAILED',
              module: 'auth',
              recordId: maskedUsername,
              afterValue: { maskedUsername },
            }),
          ]);
          throw invalidCredsError();
        }

        const anonClient = createServerAnonSupabaseClient();
        const { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
          email: authEmail,
          password: body.password,
        });

        if (
          signInErr ||
          !signInData.session?.access_token ||
          !signInData.session?.refresh_token
        ) {
          if (signInErr) {
            const lowerMsg = (signInErr.message ?? '').toLowerCase();
            const errCode = (signInErr as { code?: string }).code ?? null;
            if (errCode !== 'invalid_credentials' && !lowerMsg.includes('invalid login credentials')) {
              logger.warn('auth', 'sign_in_supabase_error', {
                status: signInErr.status ?? null,
                code: errCode,
                message: signInErr.message,
              });
            }
            if (lowerMsg.includes('invalid api key')) {
              throw new AppError('CONFIG_MISSING', {
                messages: {
                  en: 'Server Supabase SUPABASE_ANON_KEY is invalid or does not match SUPABASE_URL.',
                  km: 'SUPABASE_ANON_KEY នៅលើ Server មិនត្រឹមត្រូវ ឬមិនត្រូវគ្នាជាមួយ SUPABASE_URL ទេ។',
                },
                cause: signInErr,
              });
            }
          }
          const maskedUsername = maskUsernameForAudit(body.username);
          await Promise.all([
            recordUsernameLoginFailure(body.username),
            writeAuditLog({
              actorUserId: profileRow.id,
              action: 'LOGIN_FAILED',
              module: 'auth',
              recordId: maskedUsername,
              afterValue: { maskedUsername },
            }),
          ]);
          throw invalidCredsError();
        }

        void clearUsernameLoginFailures(body.username).catch(() => undefined);
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ok: true,
          session: {
            access_token: signInData.session.access_token,
            refresh_token: signInData.session.refresh_token,
          },
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // 2c. Forgot Password request by username or recovery email (neutral response for unknown/no-email accounts; surfaces real SMTP/rate-limit errors)
  router.post(
    '/auth/request-password-reset',
    passwordResetLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(forgotPasswordRequestSchema, req.body);
        const identifier = body.identifier.trim().toLowerCase();
        const adminClient = createServerAdminSupabaseClient();

        let profileRow: { id: string; email: string | null; is_active: boolean } | null = null;

        if (identifier.includes('@')) {
          const { data } = await adminClient
            .from('user_profiles')
            .select('id, email, is_active')
            .is('deleted_at', null)
            .eq('email', identifier)
            .maybeSingle();
          profileRow = data;
        } else {
          const byUsername = await adminClient
            .from('user_profiles')
            .select('id, email, is_active')
            .is('deleted_at', null)
            .eq('username', identifier)
            .maybeSingle();

          if (isMissingUsernameColumnError(byUsername.error)) {
            const legacyUsers = await adminClient
              .from('user_profiles')
              .select('id, email, is_active, created_at')
              .is('deleted_at', null)
              .order('created_at', { ascending: true });
            const legacyMap = resolveLegacyUsernameMap(legacyUsers.data ?? []);
            const matched = (legacyUsers.data ?? []).find(
              (row) => legacyMap.get(row.id) === identifier,
            );
            profileRow = matched
              ? { id: matched.id, email: matched.email ?? null, is_active: matched.is_active }
              : null;
          } else {
            profileRow = byUsername.data;
          }
        }

        if (profileRow && profileRow.is_active) {
          let recoveryEmail = normalizeOptionalEmail(profileRow.email);
          if (!recoveryEmail) {
            const { data: authUserData, error: authUserErr } =
              await adminClient.auth.admin.getUserById(profileRow.id);
            const authCandidate = !authUserErr
              ? normalizeOptionalEmail(authUserData?.user?.email)
              : null;
            if (authCandidate && !isInternalPlaceholderEmail(authCandidate)) {
              recoveryEmail = authCandidate;
            }
          }

          if (recoveryEmail && !isInternalPlaceholderEmail(recoveryEmail)) {
            const safeRedirectTo = resolveSafeRedirectUrl(
              req.headers,
              body.redirectTo,
              req.protocol,
            );
            const anonClient = createServerAnonSupabaseClient();
            const { error: resetErr } = await anonClient.auth.resetPasswordForEmail(
              recoveryEmail,
              safeRedirectTo ? { redirectTo: safeRedirectTo } : undefined,
            );
            if (resetErr) {
              logger.warn('auth', 'password_reset_email_failed', {
                userId: profileRow.id,
                status: resetErr.status ?? null,
                code: (resetErr as { code?: string }).code ?? null,
                message: resetErr.message,
              });
              throw mapSupabasePasswordResetError(
                resetErr as { message?: string; status?: number; code?: string },
              );
            }
          }
        }

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 3. Register / verify current device session
  router.post(
    '/auth/sessions/register',
    requireAuthAndPermission(undefined, { allowUnregisteredSession: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(registerSessionSchema, req.body ?? {});
        const adminClient = createServerAdminSupabaseClient();

        const rawIp = extractClientIp(req);
        const safeIp = rawIp && /^[0-9a-fA-F:.]+$/.test(rawIp) ? rawIp : null;

        const lookupSession = async () => {
          const primary = await adminClient
            .from('user_sessions')
            .select('id, revoked_at')
            .eq('user_id', auth.userId)
            .eq('auth_session_id', auth.authSessionId)
            .maybeSingle();

          if (!primary.error) {
            return primary.data;
          }

          const isDuplicateError =
            primary.error.code === 'PGRST116' ||
            primary.error.message?.toLowerCase().includes('multiple');
          if (!isDuplicateError) {
            throw new AppError('INTERNAL_ERROR', { cause: primary.error });
          }

          const { data: multiRows, error: multiErr } = await adminClient
            .from('user_sessions')
            .select('id, revoked_at')
            .eq('user_id', auth.userId)
            .eq('auth_session_id', auth.authSessionId)
            .order('login_at', { ascending: false })
            .limit(10);

          if (multiErr) {
            throw new AppError('INTERNAL_ERROR', { cause: multiErr });
          }

          const rows = multiRows ?? [];
          const revokedRow = rows.find((r) => Boolean(r.revoked_at)) ?? null;
          if (revokedRow) {
            return revokedRow;
          }
          const activeRow = rows[0] ?? null;
          if (activeRow) {
            const extraActiveIds = rows
              .filter((r) => !r.revoked_at && r.id !== activeRow.id)
              .map((r) => r.id);
            if (extraActiveIds.length > 0) {
              await adminClient.from('user_sessions').delete().in('id', extraActiveIds);
            }
          }
          return activeRow;
        };

        let existing: { id: string; revoked_at: string | null } | null =
          auth.sessionId && !auth.sessionHadDuplicates
            ? { id: auth.sessionId, revoked_at: null }
            : await lookupSession();

        if (existing?.revoked_at) {
          throw new AppError('AUTH_SESSION_REVOKED');
        }

        let sessionId = existing?.id;
        if (!existing) {
          const { data: inserted, error: insertError } = await adminClient
            .from('user_sessions')
            .insert({
              user_id: auth.userId,
              auth_session_id: auth.authSessionId,
              device_label: body.deviceLabel,
              browser_label: body.browserLabel,
              ip_address: safeIp,
            })
            .select('id')
            .single();

          if (insertError) {
            if (insertError.code === '23505') {
              existing = await lookupSession();
              if (existing?.revoked_at) {
                throw new AppError('AUTH_SESSION_REVOKED');
              }
              if (existing) {
                sessionId = existing.id;
              } else {
                throw new AppError('INTERNAL_ERROR', { cause: insertError });
              }
            } else {
              throw new AppError('INTERNAL_ERROR', { cause: insertError });
            }
          } else {
            sessionId = inserted.id;
            await invalidateAuthCache(auth.userId);

            void writeAuditLog({
              actorUserId: auth.userId,
              action: 'LOGIN',
              module: 'auth',
              recordId: inserted.id,
              afterValue: {
                deviceLabel: body.deviceLabel,
                browserLabel: body.browserLabel,
                ipAddress: safeIp,
              },
            }).catch(() => undefined);
          }
        }

        if (existing) {
          void adminClient
            .from('user_sessions')
            .update({
              device_label: body.deviceLabel,
              browser_label: body.browserLabel,
              last_active_at: new Date().toISOString(),
            })
            .eq('id', existing.id)
            .then(
              () => undefined,
              () => undefined,
            );
        }

        res.json({
          ok: true,
          sessionId,
          profile: auth.profile,
          effectivePermissions: auth.effectivePermissions,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // 4. Revoke current session on logout
  router.post(
    '/auth/sessions/revoke-current',
    requireAuthAndPermission(undefined, { allowUnregisteredSession: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const adminClient = createServerAdminSupabaseClient();
        const { data: revokedRows } = await adminClient
          .from('user_sessions')
          .update({
            revoked_at: new Date().toISOString(),
            revoked_by: auth.userId,
          })
          .eq('user_id', auth.userId)
          .eq('auth_session_id', auth.authSessionId)
          .is('revoked_at', null)
          .select('id');

        await invalidateAuthCache(auth.userId);

        void writeAuditLog({
          actorUserId: auth.userId,
          action: 'LOGOUT',
          module: 'auth',
          recordId: revokedRows?.[0]?.id ?? auth.userId,
          afterValue: {
            authSessionId: auth.authSessionId,
          },
        }).catch(() => undefined);

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 4b. Record failed login attempt (no password or secret ever accepted/stored)
  router.post(
    '/auth/login-failed',
    loginFailedLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(loginFailedAuditSchema, req.body);
        const maskedIdentifier = body.username
          ? maskUsernameForAudit(body.username)
          : maskEmailForAudit(body.email ?? '');
        await writeAuditLog({
          actorUserId: null,
          action: 'LOGIN_FAILED',
          module: 'auth',
          recordId: maskedIdentifier,
          afterValue: {
            maskedIdentifier,
          },
        });
        res.status(202).json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 4c. Record password update event
  router.post(
    '/auth/password-changed',
    requireAuthAndPermission(undefined, { allowUnregisteredSession: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(passwordChangedSchema, req.body ?? {});
        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'PASSWORD_CHANGE',
          module: 'auth',
          recordId: auth.userId,
          afterValue: {
            source: body.source,
          },
        });
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 5. Current user profile & permissions
  router.get(
    '/auth/me',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response) => {
      const auth = req.auth!;
      res.json({
        ok: true,
        profile: auth.profile,
        effectivePermissions: auth.effectivePermissions,
        authSessionId: auth.authSessionId,
      });
    },
  );

  // 5b. Persist self locale/theme preferences
  router.patch(
    '/auth/me/preferences',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(userPreferencesSchema, req.body);
        const patch: Record<string, unknown> = {};
        if (body.preferredLocale !== undefined) patch.preferred_locale = body.preferredLocale;
        if (body.preferredTheme !== undefined) patch.preferred_theme = body.preferredTheme;

        if (Object.keys(patch).length > 0) {
          const adminClient = createServerAdminSupabaseClient();
          const { error } = await adminClient
            .from('user_profiles')
            .update(patch)
            .eq('id', auth.userId);
          if (error) {
            throw new AppError('INTERNAL_ERROR', { cause: error });
          }
          await invalidateAuthCache(auth.userId);
        }

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 6. List sessions (self or users.manage)
  router.get(
    '/sessions',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const requestedUserId =
          typeof req.query.userId === 'string' && req.query.userId.length > 0
            ? req.query.userId
            : auth.userId;

        if (
          requestedUserId !== auth.userId &&
          !auth.effectivePermissions.includes('users.manage')
        ) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        const adminClient = createServerAdminSupabaseClient();
        const query = adminClient
          .from('user_sessions')
          .select(
            'id, user_id, auth_session_id, device_label, browser_label, ip_address, login_at, last_active_at, revoked_at',
          )
          .order('last_active_at', { ascending: false })
          .limit(50);

        const { data, error } =
          req.query.all === 'true' && auth.effectivePermissions.includes('users.manage')
            ? await query
            : await query.eq('user_id', requestedUserId);

        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const sessions = (data ?? []).map((row) => ({
          id: row.id,
          userId: row.user_id,
          authSessionId: row.auth_session_id,
          deviceLabel: row.device_label,
          browserLabel: row.browser_label,
          ipAddress: row.ip_address ? String(row.ip_address) : null,
          loginAt: row.login_at,
          lastActiveAt: row.last_active_at,
          revokedAt: row.revoked_at,
          isCurrent:
            row.user_id === auth.userId && row.auth_session_id === auth.authSessionId,
        }));

        res.json({ ok: true, sessions });
      } catch (error) {
        next(error);
      }
    },
  );

  // 7. Terminate a session (server-side revocation)
  router.post(
    '/sessions/:id/revoke',
    requireAuthAndPermission(),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const sessionId = req.params.id;
        const adminClient = createServerAdminSupabaseClient();

        const { data: target, error: findError } = await adminClient
          .from('user_sessions')
          .select('id, user_id, auth_session_id, revoked_at')
          .eq('id', sessionId)
          .single();

        if (findError || !target) {
          throw new AppError('NOT_FOUND');
        }

        const isSelf = target.user_id === auth.userId;
        if (!isSelf && !auth.effectivePermissions.includes('users.manage')) {
          throw new AppError('AUTH_FORBIDDEN');
        }

        if (!target.revoked_at) {
          const { error: updateError } = await adminClient
            .from('user_sessions')
            .update({
              revoked_at: new Date().toISOString(),
              revoked_by: auth.userId,
            })
            .eq('id', target.id);

          if (updateError) {
            throw new AppError('INTERNAL_ERROR', { cause: updateError });
          }

          await invalidateAuthCache(target.user_id);

          void writeAuditLog({
            actorUserId: auth.userId,
            action: 'SESSION_REVOKE',
            module: 'sessions',
            recordId: target.id,
            afterValue: {
              targetUserId: target.user_id,
              revokedBySelf: isSelf,
            },
          }).catch(() => undefined);
        }

        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 8. List users (users.manage)
  router.get(
    '/users',
    requireAuthAndPermission('users.manage'),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        let usersQuery = await adminClient
          .from('user_profiles')
          .select(
            'id, username, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)',
          )
          .is('deleted_at', null)
          .order('created_at', { ascending: true });

        if (isMissingUsernameColumnError(usersQuery.error)) {
          const legacyQuery = await adminClient
            .from('user_profiles')
            .select(
              'id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)',
            )
            .is('deleted_at', null)
            .order('created_at', { ascending: true });
          const legacyMap = resolveLegacyUsernameMap(legacyQuery.data ?? []);
          usersQuery = {
            ...legacyQuery,
            data: (legacyQuery.data ?? []).map((row) => ({
              ...row,
              username: legacyMap.get(row.id) ?? deriveBaseUsernameFromEmail(row.email, row.id),
            })),
          } as typeof usersQuery;
        }

        if (usersQuery.error) {
          throw new AppError('INTERNAL_ERROR', { cause: usersQuery.error });
        }

        const users = (usersQuery.data ?? []).map((row) => {
          const roleRel = row.roles as unknown as {
            role_key?: string;
            name_en?: string;
            name_km?: string;
          } | null;
          return {
            id: row.id,
            username:
              typeof row.username === 'string' && row.username.trim().length > 0
                ? row.username.trim().toLowerCase()
                : (String(row.email ?? row.id).split('@')[0]?.toLowerCase() || 'user'),
            email: row.email ?? null,
            fullNameEn: row.full_name_en,
            fullNameKm: row.full_name_km,
            phone: row.phone,
            roleId: row.role_id,
            roleKey: roleRel?.role_key ?? 'cashier',
            roleNameEn: roleRel?.name_en ?? 'Cashier',
            roleNameKm: roleRel?.name_km ?? 'អ្នកគិតលុយ',
            isActive: row.is_active,
            preferredLocale: row.preferred_locale,
            preferredTheme: row.preferred_theme,
          };
        });

        res.json({ ok: true, users });
      } catch (error) {
        next(error);
      }
    },
  );

  // 9. Create user (users.manage)
  router.post(
    '/users',
    requireAuthAndPermission('users.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(createUserSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: roleRow, error: roleError }, { data: existingUsername, error: usernameErr }] =
          await Promise.all([
            adminClient
              .from('roles')
              .select('id, role_key, role_permissions(permissions(permission_key))')
              .eq('id', body.roleId)
              .single(),
            adminClient
              .from('user_profiles')
              .select('id')
              .eq('username', body.username)
              .is('deleted_at', null)
              .maybeSingle(),
          ]);

        if (isMissingUsernameColumnError(usernameErr)) {
          throw new AppError('CONFIG_MISSING', {
            messages: {
              en: 'Database migration 0008_username_login.sql must be applied before creating username users.',
              km: 'សូមដំណើរការ SQL Migration 0008_username_login.sql លើ Supabase ជាមុនសិន។',
            },
          });
        }

        if (roleError || !roleRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { roleId: ['Invalid role'] },
          });
        }

        const targetRolePermissions = ((roleRow.role_permissions ?? []) as unknown as {
          permissions?: { permission_key?: string } | null;
        }[])
          .map((rp) => rp.permissions?.permission_key)
          .filter((k): k is string => Boolean(k));

        assertCanAssignRole({
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetRoleKey: roleRow.role_key,
          targetRolePermissions,
        });

        if (existingUsername) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: 'Username already exists.',
              km: 'ឈ្មោះអ្នកប្រើប្រាស់ (Username) នេះមានរួចហើយ។',
            },
          });
        }

        const realEmail = normalizeOptionalEmail(body.email);
        const authEmail = realEmail ?? buildInternalAuthEmail();

        const { data: createdAuth, error: authError } = await adminClient.auth.admin.createUser({
          email: authEmail,
          password: body.password,
          email_confirm: true,
          user_metadata: {
            username: body.username,
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null,
          },
        });

        if (authError || !createdAuth.user) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: authError?.message ?? 'Username or email already exists.',
              km: 'Username ឬអ៊ីមែលនេះមានរួចហើយ ឬមិនអាចបង្កើតគណនីបានទេ។',
            },
          });
        }

        const { error: profileError } = await adminClient.from('user_profiles').insert({
          id: createdAuth.user.id,
          username: body.username,
          email: realEmail,
          full_name_en: body.fullNameEn,
          full_name_km: body.fullNameKm || null,
          phone: body.phone || null,
          role_id: roleRow.id,
          is_active: true,
        });

        if (profileError) {
          await adminClient.auth.admin.deleteUser(createdAuth.user.id);
          throw new AppError('INTERNAL_ERROR', { cause: profileError });
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'users',
          recordId: createdAuth.user.id,
          afterValue: {
            username: body.username,
            email: realEmail,
            fullNameEn: body.fullNameEn,
            roleKey: roleRow.role_key,
          },
        });

        invalidateActiveAdminsCache();
        res.status(201).json({ ok: true, userId: createdAuth.user.id });
      } catch (error) {
        next(error);
      }
    },
  );

  // 10. Update user profile / username / optional email / role / active status (users.manage + last Admin guard)
  router.patch(
    '/users/:id',
    requireAuthAndPermission('users.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateUserSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: existing, error: findError } = await adminClient
          .from('user_profiles')
          .select(
            'id, username, email, full_name_en, full_name_km, phone, role_id, is_active, roles(role_key)',
          )
          .eq('id', targetId)
          .is('deleted_at', null)
          .single();

        if (findError || !existing) {
          throw new AppError('NOT_FOUND');
        }

        const existingRoleRel = existing.roles as unknown as { role_key?: string } | null;
        const existingRoleKey = existingRoleRel?.role_key ?? 'cashier';
        const roleChanged = Boolean(body.roleId && body.roleId !== existing.role_id);

        if (roleChanged || body.isActive === false) {
          assertAal2IfEnforced(req);
        }

        let nextRoleKey = existingRoleKey;
        let targetNextRolePermissions: string[] = [];
        if (roleChanged && body.roleId) {
          const { data: newRole, error: roleError } = await adminClient
            .from('roles')
            .select('id, role_key, role_permissions(permissions(permission_key))')
            .eq('id', body.roleId)
            .single();
          if (roleError || !newRole) {
            throw new AppError('VALIDATION_FAILED', { details: { roleId: ['Invalid role'] } });
          }
          nextRoleKey = newRole.role_key;
          targetNextRolePermissions = ((newRole.role_permissions ?? []) as unknown as {
            permissions?: { permission_key?: string } | null;
          }[])
            .map((rp) => rp.permissions?.permission_key)
            .filter((k): k is string => Boolean(k));
        }

        assertCanModifyTargetUser({
          actorUserId: auth.userId,
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetUserId: targetId,
          targetCurrentRoleKey: existingRoleKey,
          targetNextRoleKey: nextRoleKey,
          targetNextRolePermissions,
          roleChanged,
        });

        if (body.username && body.username !== existing.username) {
          const { data: dupUser } = await adminClient
            .from('user_profiles')
            .select('id')
            .eq('username', body.username)
            .neq('id', targetId)
            .is('deleted_at', null)
            .maybeSingle();
          if (dupUser) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'Username already exists.',
                km: 'ឈ្មោះអ្នកប្រើប្រាស់ (Username) នេះមានរួចហើយ។',
              },
            });
          }
        }

        const nextIsActive = body.isActive ?? existing.is_active;
        const activeAdmins = await countActiveAdmins();
        assertNotLastActiveAdmin({
          targetIsCurrentlyActiveAdmin: existingRoleKey === 'admin' && existing.is_active,
          targetWillRemainActiveAdmin: nextRoleKey === 'admin' && nextIsActive,
          totalActiveAdmins: activeAdmins,
        });

        const nextEmail =
          body.email !== undefined ? normalizeOptionalEmail(body.email) : existing.email;

        if (body.email !== undefined && nextEmail !== (existing.email ?? null)) {
          if (nextEmail) {
            const { data: dupEmail } = await adminClient
              .from('user_profiles')
              .select('id')
              .eq('email', nextEmail)
              .neq('id', targetId)
              .is('deleted_at', null)
              .maybeSingle();
            if (dupEmail) {
              throw new AppError('CONFLICT_DUPLICATE', {
                messages: {
                  en: 'Email is already assigned to another user.',
                  km: 'អ៊ីមែលនេះត្រូវបានប្រើប្រាស់ដោយគណនីផ្សេងរួចហើយ។',
                },
              });
            }
          }

          const { error: authEmailErr } = await adminClient.auth.admin.updateUserById(targetId, {
            email: nextEmail ?? buildInternalAuthEmail(),
            email_confirm: true,
          });
          if (authEmailErr) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: authEmailErr.message,
                km: 'មិនអាចធ្វើបច្ចុប្បន្នភាពអ៊ីមែលគណនីបានទេ។',
              },
            });
          }
        }

        const patch: Record<string, unknown> = {};
        if (body.username !== undefined) patch.username = body.username;
        if (body.email !== undefined) patch.email = nextEmail;
        if (body.fullNameEn !== undefined) patch.full_name_en = body.fullNameEn;
        if (body.fullNameKm !== undefined) patch.full_name_km = body.fullNameKm;
        if (body.phone !== undefined) patch.phone = body.phone;
        if (body.roleId !== undefined) patch.role_id = body.roleId;
        if (body.isActive !== undefined) patch.is_active = body.isActive;
        if (body.preferredLocale !== undefined) patch.preferred_locale = body.preferredLocale;
        if (body.preferredTheme !== undefined) patch.preferred_theme = body.preferredTheme;

        const { error: updateError } = await adminClient
          .from('user_profiles')
          .update(patch)
          .eq('id', targetId);

        if (updateError) {
          throw new AppError('INTERNAL_ERROR', { cause: updateError });
        }

        if (body.isActive === false) {
          await adminClient
            .from('user_sessions')
            .update({
              revoked_at: new Date().toISOString(),
              revoked_by: auth.userId,
            })
            .eq('user_id', targetId)
            .is('revoked_at', null);

          await adminClient.auth.admin.updateUserById(targetId, {
            ban_duration: '876000h',
          });
        } else if (body.isActive === true && !existing.is_active) {
          await adminClient.auth.admin.updateUserById(targetId, {
            ban_duration: 'none',
          });
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'UPDATE',
          module: 'users',
          recordId: targetId,
          beforeValue: {
            username: existing.username,
            email: existing.email,
            roleKey: existingRoleKey,
            isActive: existing.is_active,
            fullNameEn: existing.full_name_en,
          },
          afterValue: {
            username: body.username ?? existing.username,
            email: nextEmail,
            roleKey: nextRoleKey,
            isActive: nextIsActive,
            fullNameEn: body.fullNameEn ?? existing.full_name_en,
          },
        });

        invalidateActiveAdminsCache();
        await invalidateAuthCache(targetId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 10b. Admin Password Reset for staff (especially users without recovery email)
  router.post(
    '/users/:id/reset-password',
    requireAuthAndPermission('users.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetId = requireUuidParam(req.params.id);
        const body = parseWithAppError(adminResetPasswordSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        let existing: { id: string; username: string | null; roleKey: string } | null = null;
        let findErr: { code?: string; message?: string } | null = null;

        const primaryFind = await adminClient
          .from('user_profiles')
          .select('id, username, roles(role_key)')
          .eq('id', targetId)
          .is('deleted_at', null)
          .single();

        if (isMissingUsernameColumnError(primaryFind.error)) {
          const legacyFind = await adminClient
            .from('user_profiles')
            .select('id, email, roles(role_key)')
            .eq('id', targetId)
            .is('deleted_at', null)
            .single();
          findErr = legacyFind.error;
          if (legacyFind.data) {
            const roleRel = legacyFind.data.roles as unknown as { role_key?: string } | null;
            existing = {
              id: legacyFind.data.id,
              username: deriveBaseUsernameFromEmail(legacyFind.data.email, legacyFind.data.id),
              roleKey: roleRel?.role_key ?? 'cashier',
            };
          }
        } else {
          findErr = primaryFind.error;
          if (primaryFind.data) {
            const roleRel = primaryFind.data.roles as unknown as { role_key?: string } | null;
            existing = {
              id: primaryFind.data.id,
              username: primaryFind.data.username,
              roleKey: roleRel?.role_key ?? 'cashier',
            };
          }
        }

        if (findErr || !existing) {
          throw new AppError('NOT_FOUND');
        }

        assertCanResetTargetPassword({
          actorRoleKey: auth.profile.roleKey,
          targetRoleKey: existing.roleKey,
        });

        const { error: resetErr } = await adminClient.auth.admin.updateUserById(targetId, {
          password: body.newPassword,
        });
        if (resetErr) {
          const msg = (resetErr.message ?? '').toLowerCase();
          const code = (resetErr as { code?: string }).code ?? '';
          logger.warn('users', 'admin_reset_password_failed', {
            targetId,
            status: resetErr.status ?? null,
            code,
            message: resetErr.message,
          });
          if (
            msg.includes('password') ||
            msg.includes('weak') ||
            msg.includes('character') ||
            resetErr.status === 422 ||
            resetErr.status === 400
          ) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: resetErr.message || 'New password does not meet Supabase password policy.',
                km: formatSupabaseAuthError(
                  resetErr.message || 'Password rejected by Supabase policy',
                  'km',
                  code || 'weak_password',
                ),
              },
              cause: resetErr,
            });
          }
          throw new AppError('INTERNAL_ERROR', { cause: resetErr });
        }

        // Revoke active sessions so user re-authenticates with the newly assigned password
        const { error: revokeErr } = await adminClient
          .from('user_sessions')
          .update({
            revoked_at: new Date().toISOString(),
            revoked_by: auth.userId,
          })
          .eq('user_id', targetId)
          .is('revoked_at', null);

        if (revokeErr) {
          logger.warn('users', 'admin_reset_session_revoke_failed', {
            targetId,
            message: revokeErr.message,
          });
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'PASSWORD_CHANGE',
          module: 'users',
          recordId: targetId,
          afterValue: {
            username: existing.username,
            resetByAdmin: true,
            sessionsRevoked: !revokeErr,
          },
        });

        await invalidateAuthCache(targetId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 11. List roles with assigned permissions
  router.get(
    '/roles',
    requireAuthAndPermission(),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('roles')
          .select(
            'id, role_key, name_en, name_km, description_en, description_km, is_system_role, is_active, role_permissions(permissions(permission_key))',
          )
          .order('is_system_role', { ascending: false })
          .order('name_en', { ascending: true });

        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const roles = (data ?? []).map((row) => {
          const rpRows = (row.role_permissions ?? []) as unknown as {
            permissions?: { permission_key?: string } | null;
          }[];
          const permissions = rpRows
            .map((rp) => rp.permissions?.permission_key as PermissionKey | undefined)
            .filter((k): k is PermissionKey => Boolean(k));

          return {
            id: row.id,
            roleKey: row.role_key,
            nameEn: row.name_en,
            nameKm: row.name_km,
            descriptionEn: row.description_en,
            descriptionKm: row.description_km,
            isSystemRole: row.is_system_role,
            isActive: row.is_active,
            permissions,
          };
        });

        res.json({ ok: true, roles });
      } catch (error) {
        next(error);
      }
    },
  );

  // 12. Create custom role (roles.manage)
  router.post(
    '/roles',
    requireAuthAndPermission('roles.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const body = parseWithAppError(createRoleSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: created, error } = await adminClient
          .from('roles')
          .insert({
            role_key: body.roleKey,
            name_en: body.nameEn,
            name_km: body.nameKm,
            description_en: body.descriptionEn || null,
            description_km: body.descriptionKm || null,
            is_system_role: false,
            is_active: true,
          })
          .select('id')
          .single();

        if (error || !created) {
          throw new AppError('CONFLICT_DUPLICATE');
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'CREATE',
          module: 'roles',
          recordId: created.id,
          afterValue: body,
        });

        res.status(201).json({ ok: true, roleId: created.id });
      } catch (error) {
        next(error);
      }
    },
  );

  // 13. Update role permission matrix (roles.manage)
  router.put(
    '/roles/:id/permissions',
    requireAuthAndPermission('roles.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const roleId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateRolePermissionsSchema, req.body);
        const validKeys = new Set(PERMISSION_CATALOG.map((p) => p.key));
        const requestedKeys = Array.from(
          new Set(body.permissionKeys.filter((k) => validKeys.has(k as PermissionKey))),
        );

        const adminClient = createServerAdminSupabaseClient();
        const { data: roleRow, error: roleError } = await adminClient
          .from('roles')
          .select('id, role_key')
          .eq('id', roleId)
          .single();

        if (roleError || !roleRow) {
          throw new AppError('NOT_FOUND');
        }

        const [{ data: permRows, error: permError }, { data: prevPerms, error: prevPermsError }] =
          await Promise.all([
            adminClient
              .from('permissions')
              .select('id, permission_key')
              .in('permission_key', requestedKeys.length > 0 ? requestedKeys : ['__none__']),
            adminClient
              .from('role_permissions')
              .select('permission_id, permissions(permission_key)')
              .eq('role_id', roleId),
          ]);

        if (permError || prevPermsError) {
          throw new AppError('INTERNAL_ERROR', { cause: permError ?? prevPermsError });
        }

        const existingRolePermissions = (prevPerms ?? [])
          .map((r) => (r.permissions as unknown as { permission_key?: string } | null)?.permission_key)
          .filter((k): k is string => Boolean(k));

        assertCanModifyRolePermissions({
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetRoleKey: roleRow.role_key,
          existingRolePermissions,
          requestedRolePermissions: requestedKeys,
        });

        // Prevent stripping core admin permissions from system admin role
        if (
          roleRow.role_key === 'admin' &&
          (!requestedKeys.includes('roles.manage') || !requestedKeys.includes('users.manage'))
        ) {
          throw new AppError('LAST_ADMIN_PROTECTED');
        }

        const prevPermissionIds = (prevPerms ?? [])
          .map((r) => r.permission_id)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
        const desiredPermissionIds = (permRows ?? []).map((p) => p.id);

        const { toAdd, toRemove } = planRolePermissionDiff(prevPermissionIds, desiredPermissionIds);

        // Two-phase non-destructive diff update: insert new permissions first, then delete
        // removed ones, rolling back inserts if deletion fails so a role is never wiped empty.
        if (toAdd.length > 0) {
          const inserts = toAdd.map((permissionId) => ({
            role_id: roleId,
            permission_id: permissionId,
          }));
          const { error: insertError } = await adminClient
            .from('role_permissions')
            .insert(inserts);
          if (insertError) {
            throw new AppError('INTERNAL_ERROR', { cause: insertError });
          }
        }

        if (toRemove.length > 0) {
          const { error: deleteError } = await adminClient
            .from('role_permissions')
            .delete()
            .eq('role_id', roleId)
            .in('permission_id', toRemove);
          if (deleteError) {
            if (toAdd.length > 0) {
              await adminClient
                .from('role_permissions')
                .delete()
                .eq('role_id', roleId)
                .in('permission_id', toAdd);
            }
            throw new AppError('INTERNAL_ERROR', { cause: deleteError });
          }
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'PERMISSION_CHANGE',
          module: 'roles',
          recordId: roleId,
          beforeValue: existingRolePermissions,
          afterValue: requestedKeys,
        });

        await invalidateAuthCache();
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 14. User-specific permission overrides (roles.manage)
  router.get(
    '/users/:id/overrides',
    requireAuthAndPermission('roles.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('user_permission_overrides')
          .select('effect, reason, permissions(permission_key)')
          .eq('user_id', req.params.id);

        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const overrides = (data ?? [])
          .map((row) => {
            const perm = row.permissions as unknown as { permission_key?: string } | null;
            if (!perm?.permission_key) return null;
            return {
              permissionKey: perm.permission_key,
              effect: row.effect,
              reason: row.reason,
            };
          })
          .filter(Boolean);

        res.json({ ok: true, overrides });
      } catch (error) {
        next(error);
      }
    },
  );

  router.put(
    '/users/:id/overrides',
    requireAuthAndPermission('roles.manage', { requireAal2: true }),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetUserId = requireUuidParam(req.params.id);
        const body = parseWithAppError(upsertUserOverrideSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: targetUser, error: targetErr }, { data: permRow }] = await Promise.all([
          adminClient
            .from('user_profiles')
            .select('id, roles(role_key)')
            .eq('id', targetUserId)
            .is('deleted_at', null)
            .single(),
          adminClient
            .from('permissions')
            .select('id')
            .eq('permission_key', body.permissionKey)
            .single(),
        ]);

        if (targetErr || !targetUser) {
          throw new AppError('NOT_FOUND');
        }

        if (!permRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { permissionKey: ['Unknown permission key'] },
          });
        }

        const targetRoleRel = targetUser.roles as unknown as { role_key?: string } | null;
        const targetRoleKey = targetRoleRel?.role_key ?? 'cashier';

        assertCanUpsertUserOverride({
          actorUserId: auth.userId,
          actorRoleKey: auth.profile.roleKey,
          actorEffectivePermissions: auth.effectivePermissions,
          targetUserId,
          targetRoleKey,
          permissionKey: body.permissionKey,
          effect: body.effect,
        });

        if (body.effect === 'INHERIT') {
          await adminClient
            .from('user_permission_overrides')
            .delete()
            .eq('user_id', targetUserId)
            .eq('permission_id', permRow.id);
        } else {
          const { error: upsertError } = await adminClient
            .from('user_permission_overrides')
            .upsert(
              {
                user_id: targetUserId,
                permission_id: permRow.id,
                effect: body.effect,
                reason: body.reason ?? null,
                granted_by: auth.userId,
              },
              { onConflict: 'user_id,permission_id' },
            );
          if (upsertError) {
            throw new AppError('INTERNAL_ERROR', { cause: upsertError });
          }
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'PERMISSION_CHANGE',
          module: 'user_overrides',
          recordId: targetUserId,
          afterValue: {
            permissionKey: body.permissionKey,
            effect: body.effect,
          },
        });

        await invalidateAuthCache(targetUserId);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  // 15. Immutable Audit Log Viewer (audit.view)
  router.get(
    '/audit-logs',
    requireAuthAndPermission('audit.view'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const queryParams = parseWithAppError(paginationSchema, req.query);
        const moduleFilter =
          typeof req.query.module === 'string' && req.query.module.trim().length > 0
            ? req.query.module.trim()
            : null;
        const actionFilter =
          typeof req.query.action === 'string' && req.query.action.trim().length > 0
            ? req.query.action.trim()
            : null;
        const actorUserIdFilter =
          typeof req.query.actorUserId === 'string' && req.query.actorUserId.trim().length > 0
            ? requireUuidParam(req.query.actorUserId.trim())
            : null;
        const fromDate =
          typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from.trim())
            ? `${req.query.from.trim()}T00:00:00.000Z`
            : null;
        const toDate =
          typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to.trim())
            ? `${req.query.to.trim()}T23:59:59.999Z`
            : null;
        const searchTerm =
          typeof req.query.q === 'string' && req.query.q.trim().length > 0
            ? req.query.q.trim().toLowerCase()
            : null;

        const adminClient = createServerAdminSupabaseClient();
        const from = (queryParams.page - 1) * queryParams.pageSize;
        const to = from + queryParams.pageSize - 1;

        const buildAuditQuery = (includeUsername: boolean) => {
          let q = adminClient
            .from('audit_logs')
            .select(
              includeUsername
                ? 'id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(username, email)'
                : 'id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(email)',
              { count: 'exact' },
            )
            .order('created_at', { ascending: false });

          if (moduleFilter) q = q.eq('module', moduleFilter);
          if (actionFilter) q = q.eq('action', actionFilter);
          if (actorUserIdFilter) q = q.eq('actor_user_id', actorUserIdFilter);
          if (fromDate) q = q.gte('created_at', fromDate);
          if (toDate) q = q.lte('created_at', toDate);

          if (searchTerm) {
            q = q.range(0, 299);
          } else {
            q = q.range(from, to);
          }
          return q;
        };

        let auditRes = await buildAuditQuery(true);
        if (isMissingUsernameColumnError(auditRes.error)) {
          auditRes = (await buildAuditQuery(false)) as typeof auditRes;
        }
        const { data, count, error } = auditRes;
        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const mapped = (data ?? []).map((row) => {
          const actor = row.user_profiles as unknown as {
            username?: string | null;
            email?: string | null;
          } | null;
          const actorLabel = actor?.username
            ? `@${actor.username}`
            : (actor?.email ?? null);
          return {
            id: row.id,
            actorUserId: row.actor_user_id,
            actorEmail: actorLabel,
            action: row.action,
            module: row.module,
            recordId: row.record_id,
            beforeValue: row.before_value,
            afterValue: row.after_value,
            metadata: row.metadata ?? {},
            createdAt: row.created_at,
          };
        });

        let logs = mapped;
        let totalCount = count ?? 0;
        if (searchTerm) {
          const filtered = mapped.filter((log) => {
            const hay = [
              log.actorEmail ?? '',
              log.module,
              log.action,
              log.recordId,
              JSON.stringify(log.beforeValue ?? ''),
              JSON.stringify(log.afterValue ?? ''),
            ]
              .join(' ')
              .toLowerCase();
            return hay.includes(searchTerm);
          });
          totalCount = filtered.length;
          logs = filtered.slice(from, to + 1);
        }

        res.json({
          ok: true,
          logs,
          total: totalCount,
          page: queryParams.page,
          pageSize: queryParams.pageSize,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
