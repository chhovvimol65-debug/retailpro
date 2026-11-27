import crypto from 'crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AppError } from '@/src/lib/errors/app-error';
import { createRateLimiter } from '@/src/lib/http/rate-limit';
import { logger } from '@/src/lib/logging/logger';
import {
  assertNotLastActiveAdmin,
  PERMISSION_CATALOG,
} from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  bootstrapAdminSchema,
  createRoleSchema,
  createUserSchema,
  loginFailedAuditSchema,
  paginationSchema,
  parseWithAppError,
  registerSessionSchema,
  updateRolePermissionsSchema,
  updateUserSchema,
  upsertUserOverrideSchema,
  userPreferencesSchema,
} from '@/src/lib/validation/schemas';
import {
  invalidateAuthCache,
  requireAuthAndPermission,
  type AuthenticatedRequest,
} from '@/src/modules/auth/server-guard';
import { buildImmutableAuditRecord } from '@/src/services/audit-service';
import type { PermissionKey } from '@/src/types/domain';

const uuidParamSchema = z.string().uuid();

function requireUuidParam(value: string | undefined): string {
  return parseWithAppError(uuidParamSchema, value);
}

async function countActiveAdmins(): Promise<number> {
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
  return count ?? 0;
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

const passwordChangedSchema = z.object({
  source: z.enum(['profile', 'recovery']).default('profile'),
});

function isSecretSupabaseKey(key: string): boolean {
  const trimmed = key.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('sb_secret_')) return true;
  const parts = trimmed.split('.');
  if (parts.length === 3 && parts[1]) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
        role?: unknown;
      };
      if (payload.role === 'service_role') {
        return true;
      }
    } catch {
      // Non-JSON or malformed token; ignore
    }
  }
  return false;
}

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

  // 0. Public runtime Supabase config for browser client (URL + Anon Key only; never service role key)
  router.get('/auth/public-config', publicConfigLimiter, (_req: Request, res: Response) => {
    const supabaseUrl =
      (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
    const candidates = [
      process.env.VITE_SUPABASE_ANON_KEY?.trim() ?? '',
      process.env.SUPABASE_ANON_KEY?.trim() ?? '',
    ].filter(Boolean);

    const safeAnonKey = candidates.find((k) => !isSecretSupabaseKey(k)) ?? '';
    const hasMisconfiguredSecretKey =
      candidates.length > 0 && !safeAnonKey && candidates.some((k) => isSecretSupabaseKey(k));
    const configured = Boolean(supabaseUrl && safeAnonKey);

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      configured,
      reason: configured
        ? null
        : hasMisconfiguredSecretKey
          ? 'SECRET_KEY_IN_PUBLIC_ENV'
          : 'MISSING_PUBLIC_CONFIG',
      supabaseUrl: configured ? supabaseUrl : null,
      supabaseAnonKey: configured ? safeAnonKey : null,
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

          const { data: createdAuth, error: createAuthError } =
            await adminClient.auth.admin.createUser({
              email: body.email,
              password: body.password,
              email_confirm: true,
              user_metadata: {
                full_name_en: body.fullNameEn,
                full_name_km: body.fullNameKm || null,
              },
            });

          if (createAuthError || !createdAuth.user) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: createAuthError?.message ?? 'Unable to create Admin user.',
                km: 'មិនអាចបង្កើតគណនី Admin បានទេ។ អ៊ីមែលអាចមានរួចហើយ។',
              },
            });
          }

          const { error: profileError } = await adminClient.from('user_profiles').insert({
            id: createdAuth.user.id,
            email: body.email.toLowerCase(),
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null,
            role_id: adminRole.id,
            is_active: true,
          });

          if (profileError) {
            await adminClient.auth.admin.deleteUser(createdAuth.user.id);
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
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Initial Admin account has already been claimed.',
                km: 'គណនី Admin ដំបូងត្រូវបានបង្កើតរួចហើយ។',
              },
            });
          }

          await writeAuditLog({
            actorUserId: createdAuth.user.id,
            action: 'CREATE',
            module: 'auth',
            recordId: createdAuth.user.id,
            afterValue: {
              email: body.email.toLowerCase(),
              roleKey: 'admin',
              bootstrap: true,
            },
          });

          return { userId: createdAuth.user.id };
        });

        res.status(201).json({ ok: true, userId: result.userId });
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

        const forwardedFor = req.headers['x-forwarded-for'];
        const rawIp =
          typeof forwardedFor === 'string'
            ? (forwardedFor.split(',')[0]?.trim() ?? null)
            : (req.socket.remoteAddress ?? null);
        const safeIp = rawIp && /^[0-9a-fA-F:.]+$/.test(rawIp) ? rawIp : null;

        const { data: existing } = await adminClient
          .from('user_sessions')
          .select('id, revoked_at')
          .eq('user_id', auth.userId)
          .eq('auth_session_id', auth.authSessionId)
          .maybeSingle();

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
            throw new AppError('INTERNAL_ERROR', { cause: insertError });
          }
          sessionId = inserted.id;

          await writeAuditLog({
            actorUserId: auth.userId,
            action: 'LOGIN',
            module: 'auth',
            recordId: inserted.id,
            afterValue: {
              deviceLabel: body.deviceLabel,
              browserLabel: body.browserLabel,
              ipAddress: safeIp,
            },
          });
        } else {
          await adminClient
            .from('user_sessions')
            .update({
              device_label: body.deviceLabel,
              browser_label: body.browserLabel,
              last_active_at: new Date().toISOString(),
            })
            .eq('id', existing.id);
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

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'LOGOUT',
          module: 'auth',
          recordId: revokedRows?.[0]?.id ?? auth.userId,
          afterValue: {
            authSessionId: auth.authSessionId,
          },
        });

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
        const maskedEmail = maskEmailForAudit(body.email);
        await writeAuditLog({
          actorUserId: null,
          action: 'LOGIN_FAILED',
          module: 'auth',
          recordId: maskedEmail,
          afterValue: {
            maskedEmail,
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
          invalidateAuthCache(auth.userId);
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

          await writeAuditLog({
            actorUserId: auth.userId,
            action: 'SESSION_REVOKE',
            module: 'sessions',
            recordId: target.id,
            afterValue: {
              targetUserId: target.user_id,
              revokedBySelf: isSelf,
            },
          });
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
        const { data, error } = await adminClient
          .from('user_profiles')
          .select(
            'id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, created_at, roles(role_key, name_en, name_km)',
          )
          .is('deleted_at', null)
          .order('created_at', { ascending: true });

        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const users = (data ?? []).map((row) => {
          const roleRel = row.roles as unknown as {
            role_key?: string;
            name_en?: string;
            name_km?: string;
          } | null;
          return {
            id: row.id,
            email: row.email,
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

        const { data: roleRow, error: roleError } = await adminClient
          .from('roles')
          .select('id, role_key')
          .eq('id', body.roleId)
          .single();

        if (roleError || !roleRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { roleId: ['Invalid role'] },
          });
        }

        const { data: createdAuth, error: authError } = await adminClient.auth.admin.createUser({
          email: body.email,
          password: body.password,
          email_confirm: true,
          user_metadata: {
            full_name_en: body.fullNameEn,
            full_name_km: body.fullNameKm || null,
          },
        });

        if (authError || !createdAuth.user) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: authError?.message ?? 'Email already exists.',
              km: 'អ៊ីមែលនេះមានរួចហើយ ឬមិនអាចបង្កើតគណនីបានទេ។',
            },
          });
        }

        const { error: profileError } = await adminClient.from('user_profiles').insert({
          id: createdAuth.user.id,
          email: body.email.toLowerCase(),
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
            email: body.email.toLowerCase(),
            fullNameEn: body.fullNameEn,
            roleKey: roleRow.role_key,
          },
        });

        res.status(201).json({ ok: true, userId: createdAuth.user.id });
      } catch (error) {
        next(error);
      }
    },
  );

  // 10. Update user profile / role / active status (users.manage + last Admin guard)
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
          .select('id, email, full_name_en, full_name_km, phone, role_id, is_active, roles(role_key)')
          .eq('id', targetId)
          .is('deleted_at', null)
          .single();

        if (findError || !existing) {
          throw new AppError('NOT_FOUND');
        }

        const existingRoleRel = existing.roles as unknown as { role_key?: string } | null;
        const existingRoleKey = existingRoleRel?.role_key ?? 'cashier';

        let nextRoleKey = existingRoleKey;
        if (body.roleId && body.roleId !== existing.role_id) {
          const { data: newRole, error: roleError } = await adminClient
            .from('roles')
            .select('id, role_key')
            .eq('id', body.roleId)
            .single();
          if (roleError || !newRole) {
            throw new AppError('VALIDATION_FAILED', { details: { roleId: ['Invalid role'] } });
          }
          nextRoleKey = newRole.role_key;
        }

        const nextIsActive = body.isActive ?? existing.is_active;
        const activeAdmins = await countActiveAdmins();
        assertNotLastActiveAdmin({
          targetIsCurrentlyActiveAdmin: existingRoleKey === 'admin' && existing.is_active,
          targetWillRemainActiveAdmin: nextRoleKey === 'admin' && nextIsActive,
          totalActiveAdmins: activeAdmins,
        });

        const patch: Record<string, unknown> = {};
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
            roleKey: existingRoleKey,
            isActive: existing.is_active,
            fullNameEn: existing.full_name_en,
          },
          afterValue: {
            roleKey: nextRoleKey,
            isActive: nextIsActive,
            fullNameEn: body.fullNameEn ?? existing.full_name_en,
          },
        });

        invalidateAuthCache(targetId);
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
    requireAuthAndPermission('roles.manage'),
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
    requireAuthAndPermission('roles.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const roleId = requireUuidParam(req.params.id);
        const body = parseWithAppError(updateRolePermissionsSchema, req.body);
        const validKeys = new Set(PERMISSION_CATALOG.map((p) => p.key));
        const requestedKeys = body.permissionKeys.filter((k) =>
          validKeys.has(k as PermissionKey),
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

        // Prevent stripping core admin permissions from system admin role
        if (
          roleRow.role_key === 'admin' &&
          (!requestedKeys.includes('roles.manage') || !requestedKeys.includes('users.manage'))
        ) {
          throw new AppError('LAST_ADMIN_PROTECTED');
        }

        const { data: permRows } = await adminClient
          .from('permissions')
          .select('id, permission_key')
          .in('permission_key', requestedKeys.length > 0 ? requestedKeys : ['__none__']);

        const { data: prevPerms } = await adminClient
          .from('role_permissions')
          .select('permissions(permission_key)')
          .eq('role_id', roleId);

        await adminClient.from('role_permissions').delete().eq('role_id', roleId);

        if (permRows && permRows.length > 0) {
          const inserts = permRows.map((p) => ({
            role_id: roleId,
            permission_id: p.id,
          }));
          const { error: insertError } = await adminClient
            .from('role_permissions')
            .insert(inserts);
          if (insertError) {
            throw new AppError('INTERNAL_ERROR', { cause: insertError });
          }
        }

        await writeAuditLog({
          actorUserId: auth.userId,
          action: 'PERMISSION_CHANGE',
          module: 'roles',
          recordId: roleId,
          beforeValue: (prevPerms ?? []).map(
            (r) => (r.permissions as unknown as { permission_key?: string } | null)?.permission_key,
          ),
          afterValue: requestedKeys,
        });

        invalidateAuthCache();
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
    requireAuthAndPermission('roles.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        const targetUserId = requireUuidParam(req.params.id);
        const body = parseWithAppError(upsertUserOverrideSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: permRow } = await adminClient
          .from('permissions')
          .select('id')
          .eq('permission_key', body.permissionKey)
          .single();

        if (!permRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { permissionKey: ['Unknown permission key'] },
          });
        }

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

        invalidateAuthCache(targetUserId);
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

        let q = adminClient
          .from('audit_logs')
          .select(
            'id, actor_user_id, action, module, record_id, before_value, after_value, metadata, created_at, user_profiles(email)',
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

        const { data, count, error } = await q;
        if (error) {
          throw new AppError('INTERNAL_ERROR', { cause: error });
        }

        const mapped = (data ?? []).map((row) => {
          const actor = row.user_profiles as unknown as { email?: string } | null;
          return {
            id: row.id,
            actorUserId: row.actor_user_id,
            actorEmail: actor?.email ?? null,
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
