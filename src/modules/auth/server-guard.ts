import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import {
  evaluatePermission,
  PERMISSION_CATALOG,
} from '@/src/lib/permissions/rbac';
import {
  createServerAdminSupabaseClient,
  createServerAnonSupabaseClient,
} from '@/src/lib/supabase/server';
import type {
  AuthUserProfile,
  PermissionKey,
  UserPermissionOverride,
} from '@/src/types/domain';

export interface AuthenticatedRequestContext {
  userId: string;
  authSessionId: string;
  profile: AuthUserProfile;
  rolePermissions: PermissionKey[];
  userOverrides: UserPermissionOverride[];
  effectivePermissions: PermissionKey[];
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedRequestContext;
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

/**
 * Extracts session_id from a JWT only AFTER Supabase Auth has verified its signature.
 */
export function extractSessionIdFromVerifiedJwt(token: string, userId: string): string {
  try {
    const parts = token.split('.');
    if (parts.length === 3 && parts[1]) {
      const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
      const payload = JSON.parse(payloadJson) as { session_id?: string };
      if (typeof payload.session_id === 'string' && payload.session_id.trim().length > 0) {
        return payload.session_id.trim();
      }
    }
  } catch {
    // Fall through to deterministic fallback derived from verified userId
  }
  return crypto.createHash('sha256').update(`fallback:${userId}`).digest('hex').slice(0, 32);
}

export function computeEffectivePermissions(
  rolePermissions: readonly PermissionKey[],
  userOverrides: readonly UserPermissionOverride[],
): PermissionKey[] {
  return PERMISSION_CATALOG.map((p) => p.key).filter(
    (key) => evaluatePermission(rolePermissions, userOverrides, key).allowed,
  );
}

const AUTH_CACHE_TTL_MS = 20_000;
const LAST_ACTIVE_THROTTLE_MS = 5 * 60_000;

interface CachedIdentityData {
  profile: AuthUserProfile;
  rolePermissions: PermissionKey[];
  userOverrides: UserPermissionOverride[];
  effectivePermissions: PermissionKey[];
  expiresAt: number;
}

const identityCache = new Map<string, CachedIdentityData>();

export function invalidateAuthCache(userId?: string): void {
  if (userId) {
    identityCache.delete(userId);
    return;
  }
  identityCache.clear();
}

export function requireAuthAndPermission(
  requiredPermission?: PermissionKey,
  options?: { allowUnregisteredSession?: boolean },
) {
  return async (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const token = extractBearerToken(req);
      if (!token) {
        throw new AppError('AUTH_UNAUTHORIZED');
      }

      const anonClient = createServerAnonSupabaseClient(token);
      const { data: userData, error: userError } = await anonClient.auth.getUser(token);
      if (userError || !userData.user) {
        throw new AppError('AUTH_UNAUTHORIZED');
      }

      const userId = userData.user.id;
      const authSessionId = extractSessionIdFromVerifiedJwt(token, userId);
      const adminClient = createServerAdminSupabaseClient();

      // Check server-side session revocation registry (always fresh, never cached)
      const { data: sessionRow } = await adminClient
        .from('user_sessions')
        .select('id, revoked_at, last_active_at')
        .eq('user_id', userId)
        .eq('auth_session_id', authSessionId)
        .maybeSingle();

      if (sessionRow?.revoked_at) {
        throw new AppError('AUTH_SESSION_REVOKED');
      }

      if (!sessionRow && !options?.allowUnregisteredSession) {
        throw new AppError('AUTH_SESSION_REVOKED');
      }

      const now = Date.now();
      let cached = identityCache.get(userId);
      if (!cached || cached.expiresAt <= now) {
        let profileQuery = await adminClient
          .from('user_profiles')
          .select(
            'id, username, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, roles(role_key, name_en, name_km)',
          )
          .eq('id', userId)
          .is('deleted_at', null)
          .single();

        if (
          profileQuery.error &&
          (profileQuery.error.code === '42703' ||
            profileQuery.error.message?.toLowerCase().includes('username'))
        ) {
          const legacyQuery = await adminClient
            .from('user_profiles')
            .select(
              'id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, roles(role_key, name_en, name_km)',
            )
            .eq('id', userId)
            .is('deleted_at', null)
            .single();
          profileQuery = {
            ...legacyQuery,
            data: legacyQuery.data
              ? {
                  ...legacyQuery.data,
                  username:
                    String(legacyQuery.data.email ?? userId)
                      .split('@')[0]
                      ?.toLowerCase()
                      .replace(/[^a-z0-9._-]+/g, '_') || 'user',
                }
              : null,
          } as typeof profileQuery;
        }

        const { data: profileRow, error: profileError } = profileQuery;

        if (profileError || !profileRow || !profileRow.is_active) {
          identityCache.delete(userId);
          throw new AppError('AUTH_UNAUTHORIZED');
        }

        const roleRel = profileRow.roles as
          | { role_key?: string; name_en?: string; name_km?: string }
          | { role_key?: string; name_en?: string; name_km?: string }[]
          | null;
        const resolvedRole = Array.isArray(roleRel) ? roleRel[0] : roleRel;
        const roleKey = resolvedRole?.role_key ?? 'cashier';

        const [{ data: rolePermsRows }, { data: overrideRows }] = await Promise.all([
          adminClient
            .from('role_permissions')
            .select('permissions(permission_key)')
            .eq('role_id', profileRow.role_id),
          adminClient
            .from('user_permission_overrides')
            .select('effect, permissions(permission_key)')
            .eq('user_id', profileRow.id),
        ]);

        const rolePermissions: PermissionKey[] = (rolePermsRows ?? [])
          .map((row) => {
            const perm = row.permissions as unknown as { permission_key?: string } | null;
            return perm?.permission_key as PermissionKey | undefined;
          })
          .filter((k): k is PermissionKey => Boolean(k));

        const userOverrides: UserPermissionOverride[] = (overrideRows ?? [])
          .map((row) => {
            const perm = row.permissions as unknown as { permission_key?: string } | null;
            if (!perm?.permission_key) {
              return null;
            }
            return {
              permissionKey: perm.permission_key as PermissionKey,
              effect: row.effect as 'ALLOW' | 'DENY',
            };
          })
          .filter((o): o is UserPermissionOverride => Boolean(o));

        const effectivePermissions = computeEffectivePermissions(rolePermissions, userOverrides);

        const derivedUsername =
          typeof profileRow.username === 'string' && profileRow.username.trim().length > 0
            ? profileRow.username.trim().toLowerCase()
            : (String(profileRow.email ?? profileRow.id)
                .split('@')[0]
                ?.toLowerCase()
                .replace(/[^a-z0-9._-]+/g, '_') || 'user');

        cached = {
          profile: {
            id: profileRow.id,
            username: derivedUsername,
            email: profileRow.email ?? null,
            fullNameEn: profileRow.full_name_en,
            fullNameKm: profileRow.full_name_km,
            phone: profileRow.phone,
            roleId: profileRow.role_id,
            roleKey,
            roleNameEn: resolvedRole?.name_en,
            roleNameKm: resolvedRole?.name_km,
            isActive: profileRow.is_active,
            preferredLocale: profileRow.preferred_locale,
            preferredTheme: profileRow.preferred_theme,
          },
          rolePermissions,
          userOverrides,
          effectivePermissions,
          expiresAt: now + AUTH_CACHE_TTL_MS,
        };
        identityCache.set(userId, cached);
      }

      if (requiredPermission) {
        const evalResult = evaluatePermission(
          cached.rolePermissions,
          cached.userOverrides,
          requiredPermission,
        );
        if (!evalResult.allowed) {
          logger.warn('auth', 'permission_denied', {
            userId: cached.profile.id,
            requiredPermission,
            source: evalResult.source,
          });
          throw new AppError('AUTH_FORBIDDEN');
        }
      }

      if (sessionRow && !sessionRow.revoked_at) {
        const lastActiveMs = sessionRow.last_active_at
          ? Date.parse(sessionRow.last_active_at)
          : 0;
        if (!Number.isFinite(lastActiveMs) || now - lastActiveMs >= LAST_ACTIVE_THROTTLE_MS) {
          void adminClient
            .from('user_sessions')
            .update({ last_active_at: new Date(now).toISOString() })
            .eq('id', sessionRow.id)
            .then(
              () => undefined,
              () => undefined,
            );
        }
      }

      req.auth = {
        userId: cached.profile.id,
        authSessionId,
        profile: cached.profile,
        rolePermissions: cached.rolePermissions,
        userOverrides: cached.userOverrides,
        effectivePermissions: cached.effectivePermissions,
      };

      next();
    } catch (error) {
      next(error);
    }
  };
}
