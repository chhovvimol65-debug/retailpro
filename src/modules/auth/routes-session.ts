import type { NextFunction, Request, Response, Router } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import {
  assertUsernameLoginAllowed,
  clearUsernameLoginFailures,
  createRateLimiter,
  extractClientIp,
  recordUsernameLoginFailure,
} from '@/src/lib/http/rate-limit';
import { logger } from '@/src/lib/logging/logger';
import { resolvePublicSupabaseFromRecord } from '@/src/lib/supabase/public-env';
import {
  createServerAdminSupabaseClient,
  createServerAnonSupabaseClient,
} from '@/src/lib/supabase/server';
import {
  bootstrapAdminSchema,
  forgotPasswordRequestSchema,
  loginFailedAuditSchema,
  parseWithAppError,
  registerSessionSchema,
  signInSchema,
  userPreferencesSchema,
} from '@/src/lib/validation/schemas';
import { resolveSafeRedirectUrl } from '@/src/modules/auth/recovery-url';
import {
  buildInternalAuthEmail,
  countActiveAdmins,
  invalidateActiveAdminsCache,
  isInternalPlaceholderEmail,
  isMissingUsernameColumnError,
  mapSupabasePasswordResetError,
  maskEmailForAudit,
  maskUsernameForAudit,
  normalizeOptionalEmail,
  passwordChangedSchema,
  timingSafeTokenMatch,
  withBootstrapMutex,
  writeAuthAuditLog,
} from '@/src/modules/auth/routes-shared';
import {
  invalidateAuthCache,
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import {
  deriveBaseUsernameFromEmail,
  resolveLegacyUsernameMap,
} from '@/src/modules/auth/username-fallback';

export function registerAuthSessionRoutes(router: Router): void {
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

        if (
          configuredToken &&
          (!providedToken || !timingSafeTokenMatch(providedToken, configuredToken))
        ) {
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

          await writeAuthAuditLog({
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

        let profileRow: {
          id: string;
          username?: string | null;
          email: string | null;
          is_active: boolean;
        } | null = null;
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
                username:
                  legacyMap.get(matched.id) ?? deriveBaseUsernameFromEmail(matched.email, matched.id),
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
            writeAuthAuditLog({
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
            writeAuthAuditLog({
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
            if (
              errCode !== 'invalid_credentials' &&
              !lowerMsg.includes('invalid login credentials')
            ) {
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
            writeAuthAuditLog({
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

  // 2c. Forgot Password request by username or recovery email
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

            void writeAuthAuditLog({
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

        void writeAuthAuditLog({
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
        await writeAuthAuditLog({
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
        await writeAuthAuditLog({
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

          void writeAuthAuditLog({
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
}
