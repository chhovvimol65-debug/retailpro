import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { logger } from '@/src/lib/logging/logger';
import {
  evaluatePermission,
  PERMISSION_CATALOG,
} from '@/src/lib/permissions/rbac';
import { resolvePublicSupabaseFromRecord } from '@/src/lib/supabase/public-env';
import {
  createServerAdminSupabaseClient,
  createServerAnonSupabaseClient,
} from '@/src/lib/supabase/server';
import { deriveBaseUsernameFromEmail } from '@/src/modules/auth/username-fallback';
import type {
  AuthUserProfile,
  PermissionKey,
  UserPermissionOverride,
} from '@/src/types/domain';

export interface AuthenticatedRequestContext {
  userId: string;
  authSessionId: string;
  aal: string | null;
  sessionId?: string | null;
  sessionHadDuplicates?: boolean;
  profile: AuthUserProfile;
  rolePermissions: PermissionKey[];
  userOverrides: UserPermissionOverride[];
  effectivePermissions: PermissionKey[];
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedRequestContext;
}

const AUTH_CACHE_TTL_MS = 15_000;
const JWKS_CACHE_TTL_MS = 10 * 60_000;
const LAST_ACTIVE_THROTTLE_MS = 5 * 60_000;

let testAuthCacheOverride: boolean | null = null;

export function setAuthCacheEnabledForTest(enabled: boolean | null): void {
  testAuthCacheOverride = enabled;
}

function isAuthCacheEnabled(): boolean {
  if (testAuthCacheOverride !== null) {
    return testAuthCacheOverride;
  }
  return process.env.VITEST !== 'true';
}

export const ADMIN_MFA_REQUIRED_MESSAGES = {
  en: 'Multi-factor authentication (TOTP / aal2) is required for this sensitive admin action. Verify your authenticator in Profile & Security.',
  km: 'សកម្មភាពអ្នកគ្រប់គ្រងដ៏រសើបនេះ តម្រូវឱ្យមានការផ្ទៀងផ្ទាត់ពីរជាន់ (MFA / aal2)។ សូមផ្ទៀងផ្ទាត់ Authenticator នៅក្នុង គណនី និងសុវត្ថិភាព។',
} as const;

export function isAdminMfaEnforced(): boolean {
  return process.env.ENFORCE_ADMIN_MFA === 'true';
}

export function assertAal2IfEnforced(req: AuthenticatedRequest): void {
  if (!isAdminMfaEnforced()) {
    return;
  }
  if (req.auth?.aal !== 'aal2') {
    logger.warn('auth', 'mfa_aal2_required', {
      userId: req.auth?.userId ?? null,
      aal: req.auth?.aal ?? null,
      path: req.originalUrl,
    });
    throw new AppError('AUTH_FORBIDDEN', {
      messages: ADMIN_MFA_REQUIRED_MESSAGES,
    });
  }
}

interface VerifiedJwtResult {
  userId: string;
  authSessionId: string;
  aal: string | null;
  expiresAtMs: number;
}

interface CachedAuthContextEntry {
  sessionRow: { id: string; revoked_at: string | null; last_active_at: string | null } | null;
  sessionHadDuplicates: boolean;
  profile: AuthUserProfile;
  rolePermissions: PermissionKey[];
  userOverrides: UserPermissionOverride[];
  effectivePermissions: PermissionKey[];
  distributedEpoch: string | null;
  expiresAtMs: number;
}

interface CachedJwksEntry {
  keysByKid: Map<string, crypto.KeyObject>;
  fallbackKeys: crypto.KeyObject[];
  expiresAtMs: number;
}

const verifiedTokenCache = new Map<string, VerifiedJwtResult>();
const authContextCache = new Map<string, CachedAuthContextEntry>();
const inflightAuthContextLoads = new Map<
  string,
  Promise<{
    sessionRow: { id: string; revoked_at: string | null; last_active_at: string | null } | null;
    sessionHadDuplicates: boolean;
    profile: AuthUserProfile;
    rolePermissions: PermissionKey[];
    userOverrides: UserPermissionOverride[];
    effectivePermissions: PermissionKey[];
    distributedEpoch: string | null;
  }>
>();

let cachedJwks: CachedJwksEntry | null = null;
let inflightJwksFetch: Promise<CachedJwksEntry | null> | null = null;

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

function hashTokenKey(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function deriveFallbackSessionId(userId: string): string {
  return crypto.createHash('sha256').update(`fallback:${userId}`).digest('hex').slice(0, 32);
}

/**
 * Extracts session_id from a JWT only AFTER verification.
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
  return deriveFallbackSessionId(userId);
}

export function extractAalFromVerifiedJwt(token: string): string | null {
  try {
    const parts = token.split('.');
    if (parts.length === 3 && parts[1]) {
      const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
      const payload = JSON.parse(payloadJson) as { aal?: unknown };
      if (typeof payload.aal === 'string' && payload.aal.trim().length > 0) {
        return payload.aal.trim();
      }
    }
  } catch {
    // Ignore malformed payload
  }
  return null;
}

function parseJwtParts(token: string): {
  header: { alg?: string; kid?: string; typ?: string };
  payload: {
    sub?: string;
    session_id?: string;
    aal?: string;
    exp?: number;
    iss?: string;
    aud?: string | string[];
    role?: string;
  };
  signingInput: Buffer;
  signature: Buffer;
} | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      return null;
    }
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
      typ?: string;
    };
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      sub?: string;
      session_id?: string;
      aal?: string;
      exp?: number;
      iss?: string;
      aud?: string | string[];
      role?: string;
    };
    return {
      header,
      payload,
      signingInput: Buffer.from(`${parts[0]}.${parts[1]}`, 'utf8'),
      signature: Buffer.from(parts[2], 'base64url'),
    };
  } catch {
    return null;
  }
}

async function fetchJwksKeys(forceRefresh = false): Promise<CachedJwksEntry | null> {
  const now = Date.now();
  if (!forceRefresh && cachedJwks && cachedJwks.expiresAtMs > now) {
    return cachedJwks;
  }
  if (!forceRefresh && inflightJwksFetch) {
    return inflightJwksFetch;
  }

  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  const supabaseUrl = publicCfg.supabaseUrl;
  if (!supabaseUrl) {
    return null;
  }

  const promise = (async (): Promise<CachedJwksEntry | null> => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));
      if (!res.ok) {
        return null;
      }
      const data = (await res.json()) as {
        keys?: Array<Record<string, unknown> & { kid?: string }>;
      };
      const keysByKid = new Map<string, crypto.KeyObject>();
      const fallbackKeys: crypto.KeyObject[] = [];
      for (const jwk of data.keys ?? []) {
        try {
          const keyObj = crypto.createPublicKey({
            key: jwk as unknown as crypto.JsonWebKey,
            format: 'jwk',
          });
          if (typeof jwk.kid === 'string' && jwk.kid.length > 0) {
            keysByKid.set(jwk.kid, keyObj);
          }
          fallbackKeys.push(keyObj);
        } catch {
          // Skip unsupported JWK entries
        }
      }
      if (fallbackKeys.length === 0) {
        return null;
      }
      const entry: CachedJwksEntry = {
        keysByKid,
        fallbackKeys,
        expiresAtMs: Date.now() + JWKS_CACHE_TTL_MS,
      };
      cachedJwks = entry;
      return entry;
    } catch {
      return null;
    } finally {
      inflightJwksFetch = null;
    }
  })();

  inflightJwksFetch = promise;
  return promise;
}

export async function getJwksVerificationStatus(): Promise<{
  jwtSecretConfigured: boolean;
  jwksVerified: boolean;
}> {
  const jwtSecretConfigured = Boolean(process.env.SUPABASE_JWT_SECRET?.trim());
  const hasCachedKeys = Boolean(
    cachedJwks &&
      cachedJwks.expiresAtMs > Date.now() &&
      (cachedJwks.fallbackKeys.length > 0 || cachedJwks.keysByKid.size > 0),
  );
  if (hasCachedKeys) {
    return { jwtSecretConfigured, jwksVerified: true };
  }
  if (process.env.VITEST === 'true') {
    return { jwtSecretConfigured, jwksVerified: false };
  }
  const jwks = await fetchJwksKeys(false);
  const jwksVerified = Boolean(
    jwks && (jwks.fallbackKeys.length > 0 || jwks.keysByKid.size > 0),
  );
  return { jwtSecretConfigured, jwksVerified };
}

function verifyAsymmetricSignature(
  alg: string,
  signingInput: Buffer,
  signature: Buffer,
  publicKey: crypto.KeyObject,
): boolean {
  try {
    if (alg === 'ES256') {
      return crypto.verify(
        'sha256',
        signingInput,
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );
    }
    if (alg === 'RS256') {
      return crypto.verify('sha256', signingInput, publicKey, signature);
    }
    if (alg === 'EdDSA') {
      return crypto.verify(null, signingInput, publicKey, signature);
    }
    return false;
  } catch {
    return false;
  }
}

async function tryVerifyJwtLocally(token: string): Promise<VerifiedJwtResult | null> {
  if (process.env.VITEST === 'true' && testAuthCacheOverride === null) {
    return null;
  }
  const parsed = parseJwtParts(token);
  if (!parsed) {
    return null;
  }

  const { header, payload, signingInput, signature } = parsed;
  const userId = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const expSec = typeof payload.exp === 'number' ? payload.exp : 0;
  if (!userId || !Number.isFinite(expSec) || expSec <= 0) {
    return null;
  }

  const nowMs = Date.now();
  const tokenExpMs = expSec * 1000;
  if (tokenExpMs <= nowMs) {
    throw new AppError('AUTH_UNAUTHORIZED');
  }

  const publicCfg = resolvePublicSupabaseFromRecord(process.env);
  if (publicCfg.supabaseUrl && typeof payload.iss === 'string' && payload.iss.length > 0) {
    const expectedPrefix = `${publicCfg.supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
    if (!payload.iss.startsWith(expectedPrefix)) {
      return null;
    }
  }

  const hasValidAudience =
    payload.aud === 'authenticated' ||
    (Array.isArray(payload.aud) && payload.aud.includes('authenticated'));
  if (payload.aud !== undefined && !hasValidAudience) {
    throw new AppError('AUTH_UNAUTHORIZED');
  }
  if (payload.aud === undefined && process.env.VITEST !== 'true') {
    throw new AppError('AUTH_UNAUTHORIZED');
  }
  if (typeof payload.role === 'string' && payload.role.length > 0 && payload.role !== 'authenticated') {
    throw new AppError('AUTH_UNAUTHORIZED');
  }

  const alg = header.alg ?? '';
  if (alg === 'HS256') {
    const jwtSecret = process.env.SUPABASE_JWT_SECRET?.trim();
    if (!jwtSecret) {
      return null;
    }
    const expected = crypto.createHmac('sha256', jwtSecret).update(signingInput).digest();
    if (expected.length !== signature.length || !crypto.timingSafeEqual(expected, signature)) {
      throw new AppError('AUTH_UNAUTHORIZED');
    }
    return {
      userId,
      authSessionId:
        typeof payload.session_id === 'string' && payload.session_id.trim().length > 0
          ? payload.session_id.trim()
          : deriveFallbackSessionId(userId),
      aal: typeof payload.aal === 'string' && payload.aal.trim().length > 0 ? payload.aal.trim() : null,
      expiresAtMs: tokenExpMs,
    };
  }

  if (alg === 'ES256' || alg === 'RS256' || alg === 'EdDSA') {
    let jwks = await fetchJwksKeys(false);
    if (!jwks) {
      return null;
    }
    let keyObj = header.kid ? jwks.keysByKid.get(header.kid) : jwks.fallbackKeys[0];
    if (!keyObj && header.kid) {
      jwks = await fetchJwksKeys(true);
      keyObj = jwks?.keysByKid.get(header.kid);
    }
    if (!keyObj) {
      return null;
    }
    if (!verifyAsymmetricSignature(alg, signingInput, signature, keyObj)) {
      throw new AppError('AUTH_UNAUTHORIZED');
    }
    return {
      userId,
      authSessionId:
        typeof payload.session_id === 'string' && payload.session_id.trim().length > 0
          ? payload.session_id.trim()
          : deriveFallbackSessionId(userId),
      aal: typeof payload.aal === 'string' && payload.aal.trim().length > 0 ? payload.aal.trim() : null,
      expiresAtMs: tokenExpMs,
    };
  }

  return null;
}

async function verifyBearerToken(
  token: string,
): Promise<{ userId: string; authSessionId: string; aal: string | null }> {
  const cacheEnabled = isAuthCacheEnabled();
  const tokenHash = cacheEnabled ? hashTokenKey(token) : '';
  const now = Date.now();

  if (cacheEnabled) {
    const cached = verifiedTokenCache.get(tokenHash);
    if (cached && cached.expiresAtMs > now) {
      return { userId: cached.userId, authSessionId: cached.authSessionId, aal: cached.aal ?? null };
    }
    if (cached) {
      verifiedTokenCache.delete(tokenHash);
    }
  }

  const localVerified = await tryVerifyJwtLocally(token);
  if (localVerified) {
    if (cacheEnabled) {
      const ttlExpiry = Math.min(localVerified.expiresAtMs, now + AUTH_CACHE_TTL_MS);
      if (ttlExpiry > now) {
        verifiedTokenCache.set(tokenHash, {
          ...localVerified,
          expiresAtMs: ttlExpiry,
        });
      }
    }
    return {
      userId: localVerified.userId,
      authSessionId: localVerified.authSessionId,
      aal: localVerified.aal,
    };
  }

  const anonClient = createServerAnonSupabaseClient(token);
  const { data: userData, error: userError } = await anonClient.auth.getUser(token);
  if (userError || !userData.user) {
    throw new AppError('AUTH_UNAUTHORIZED');
  }

  const userId = userData.user.id;
  const authSessionId = extractSessionIdFromVerifiedJwt(token, userId);
  const aal = extractAalFromVerifiedJwt(token);

  if (cacheEnabled) {
    const parsed = parseJwtParts(token);
    const tokenExpMs =
      typeof parsed?.payload.exp === 'number' && Number.isFinite(parsed.payload.exp)
        ? parsed.payload.exp * 1000
        : now + AUTH_CACHE_TTL_MS;
    const ttlExpiry = Math.min(tokenExpMs, now + AUTH_CACHE_TTL_MS);
    if (ttlExpiry > now) {
      if (verifiedTokenCache.size > 500) {
        verifiedTokenCache.clear();
      }
      verifiedTokenCache.set(tokenHash, {
        userId,
        authSessionId,
        aal,
        expiresAtMs: ttlExpiry,
      });
    }
  }

  return { userId, authSessionId, aal };
}

export function computeEffectivePermissions(
  rolePermissions: readonly PermissionKey[],
  userOverrides: readonly UserPermissionOverride[],
): PermissionKey[] {
  return PERMISSION_CATALOG.map((p) => p.key).filter(
    (key) => evaluatePermission(rolePermissions, userOverrides, key).allowed,
  );
}

function getUpstashAuthConfig(): { url: string; token: string } | null {
  if (process.env.VITEST === 'true' && testAuthCacheOverride !== true) {
    return null;
  }
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ''), token };
}

async function readDistributedAuthEpoch(userId: string): Promise<string | null> {
  const cfg = getUpstashAuthConfig();
  if (!cfg) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['GET', 'auth:epoch:global'],
        ['GET', `auth:epoch:user:${userId}`],
      ]),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!res.ok) return null;
    const results = (await res.json()) as Array<{ result?: unknown }>;
    const globalEpoch = results?.[0]?.result ?? '0';
    const userEpoch = results?.[1]?.result ?? '0';
    return `${String(globalEpoch)}:${String(userEpoch)}`;
  } catch {
    return null;
  }
}

async function bumpDistributedAuthEpoch(userId?: string): Promise<void> {
  const cfg = getUpstashAuthConfig();
  if (!cfg) return;

  const key = userId ? `auth:epoch:user:${userId}` : 'auth:epoch:global';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1000);
    await fetch(`${cfg.url}/pipeline`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify([
        ['INCR', key],
        ['EXPIRE', key, 60],
      ]),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
  } catch {
    // Non-fatal: Postgres session check remains fail-closed fallback on other instances
  }
}

function invalidateAuthCacheLocal(userId?: string): void {
  if (!userId) {
    authContextCache.clear();
    verifiedTokenCache.clear();
    return;
  }
  const prefix = `${userId}:`;
  for (const key of authContextCache.keys()) {
    if (key.startsWith(prefix)) {
      authContextCache.delete(key);
    }
  }
  for (const [tokenKey, entry] of verifiedTokenCache.entries()) {
    if (entry.userId === userId) {
      verifiedTokenCache.delete(tokenKey);
    }
  }
}

/**
 * Invalidates cached auth context & verified tokens immediately locally and propagates
 * an invalidation epoch to Upstash Redis when configured for multi-instance Vercel deployments.
 */
export function invalidateAuthCache(userId?: string): Promise<void> {
  invalidateAuthCacheLocal(userId);
  return bumpDistributedAuthEpoch(userId);
}

async function fetchSessionStatusLight(
  userId: string,
  authSessionId: string,
): Promise<{ id: string; revoked_at: string | null } | null> {
  const adminClient = createServerAdminSupabaseClient();
  const primary = await adminClient
    .from('user_sessions')
    .select('id, revoked_at')
    .eq('user_id', userId)
    .eq('auth_session_id', authSessionId)
    .maybeSingle();

  if (!primary.error) {
    return primary.data;
  }

  const isDuplicateRowsError =
    primary.error.code === 'PGRST116' ||
    primary.error.message?.toLowerCase().includes('multiple');

  if (!isDuplicateRowsError) {
    logger.error('auth', 'session_revalidation_failed', {
      userId,
      code: primary.error.code ?? null,
      message: primary.error.message,
    });
    throw new AppError('INTERNAL_ERROR', { cause: primary.error });
  }

  const { data: multiRows, error: multiErr } = await adminClient
    .from('user_sessions')
    .select('id, revoked_at')
    .eq('user_id', userId)
    .eq('auth_session_id', authSessionId)
    .order('login_at', { ascending: false })
    .limit(10);

  if (multiErr) {
    logger.error('auth', 'session_revalidation_failed', {
      userId,
      code: multiErr.code ?? null,
      message: multiErr.message,
    });
    throw new AppError('INTERNAL_ERROR', { cause: multiErr });
  }

  const rows = multiRows ?? [];
  return rows.find((r) => Boolean(r.revoked_at)) ?? rows[0] ?? null;
}

async function fetchAuthContextFromDb(userId: string, authSessionId: string) {
  const adminClient = createServerAdminSupabaseClient();

  const [sessionResult, initialProfileQuery, { data: overrideRows }] = await Promise.all([
    adminClient
      .from('user_sessions')
      .select('id, revoked_at, last_active_at')
      .eq('user_id', userId)
      .eq('auth_session_id', authSessionId)
      .maybeSingle(),
    adminClient
      .from('user_profiles')
      .select(
        'id, username, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, roles(role_key, name_en, name_km, role_permissions(permissions(permission_key)))',
      )
      .eq('id', userId)
      .is('deleted_at', null)
      .single(),
    adminClient
      .from('user_permission_overrides')
      .select('effect, permissions(permission_key)')
      .eq('user_id', userId),
  ]);

  let sessionRow = sessionResult.data;
  let sessionHadDuplicates = false;
  if (sessionResult.error) {
    const isDuplicateRowsError =
      sessionResult.error.code === 'PGRST116' ||
      sessionResult.error.message?.toLowerCase().includes('multiple');
    if (isDuplicateRowsError) {
      sessionHadDuplicates = true;
      const { data: multiRows, error: multiErr } = await adminClient
        .from('user_sessions')
        .select('id, revoked_at, last_active_at')
        .eq('user_id', userId)
        .eq('auth_session_id', authSessionId)
        .order('login_at', { ascending: false })
        .limit(10);
      if (multiErr) {
        logger.error('auth', 'session_lookup_failed', {
          userId,
          code: multiErr.code ?? null,
          message: multiErr.message,
        });
        throw new AppError('INTERNAL_ERROR', { cause: multiErr });
      }
      const rows = multiRows ?? [];
      sessionRow = rows.find((r) => Boolean(r.revoked_at)) ?? rows[0] ?? null;
    } else {
      logger.error('auth', 'session_lookup_failed', {
        userId,
        code: sessionResult.error.code ?? null,
        message: sessionResult.error.message,
      });
      throw new AppError('INTERNAL_ERROR', { cause: sessionResult.error });
    }
  }

  let profileQuery = initialProfileQuery;
  if (
    profileQuery.error &&
    (profileQuery.error.code === '42703' ||
      profileQuery.error.message?.toLowerCase().includes('username'))
  ) {
    const legacyQuery = await adminClient
      .from('user_profiles')
      .select(
        'id, email, full_name_en, full_name_km, phone, role_id, is_active, preferred_locale, preferred_theme, roles(role_key, name_en, name_km, role_permissions(permissions(permission_key)))',
      )
      .eq('id', userId)
      .is('deleted_at', null)
      .single();
    profileQuery = {
      ...legacyQuery,
      data: legacyQuery.data
        ? {
            ...legacyQuery.data,
            username: deriveBaseUsernameFromEmail(legacyQuery.data.email, userId),
          }
        : null,
    } as typeof profileQuery;
  }

  const { data: profileRow, error: profileError } = profileQuery;

  if (profileError || !profileRow || !profileRow.is_active) {
    throw new AppError('AUTH_UNAUTHORIZED');
  }

  type RoleRelShape = {
    role_key?: string;
    name_en?: string;
    name_km?: string;
    role_permissions?: Array<{ permissions?: { permission_key?: string } | null }>;
  };

  const roleRel = profileRow.roles as RoleRelShape | RoleRelShape[] | null;
  const resolvedRole = Array.isArray(roleRel) ? roleRel[0] : roleRel;
  const roleKey = resolvedRole?.role_key ?? 'cashier';

  let rolePermissions: PermissionKey[];
  if (Array.isArray(resolvedRole?.role_permissions)) {
    rolePermissions = resolvedRole.role_permissions
      .map((row) => row.permissions?.permission_key as PermissionKey | undefined)
      .filter((k): k is PermissionKey => Boolean(k));
  } else {
    const { data: rolePermsRows } = await adminClient
      .from('role_permissions')
      .select('permissions(permission_key)')
      .eq('role_id', profileRow.role_id);

    rolePermissions = (rolePermsRows ?? [])
      .map((row) => {
        const perm = row.permissions as unknown as { permission_key?: string } | null;
        return perm?.permission_key as PermissionKey | undefined;
      })
      .filter((k): k is PermissionKey => Boolean(k));
  }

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
      : deriveBaseUsernameFromEmail(profileRow.email, profileRow.id);

  const profile: AuthUserProfile = {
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
  };

  return {
    sessionRow,
    sessionHadDuplicates,
    profile,
    rolePermissions,
    userOverrides,
    effectivePermissions,
  };
}

export function requireAuthAndPermission(
  requiredPermission?: PermissionKey | readonly PermissionKey[],
  options?: { allowUnregisteredSession?: boolean; requireAal2?: boolean },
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

      const { userId, authSessionId, aal } = await verifyBearerToken(token);
      const cacheKey = `${userId}:${authSessionId}`;
      const cacheEnabled = isAuthCacheEnabled();
      const now = Date.now();

      let resolvedContext:
        | {
            sessionRow: { id: string; revoked_at: string | null; last_active_at: string | null } | null;
            sessionHadDuplicates: boolean;
            profile: AuthUserProfile;
            rolePermissions: PermissionKey[];
            userOverrides: UserPermissionOverride[];
            effectivePermissions: PermissionKey[];
            distributedEpoch: string | null;
          }
        | undefined;

      if (cacheEnabled) {
        const cachedEntry = authContextCache.get(cacheKey);
        if (cachedEntry && cachedEntry.expiresAtMs > now) {
          const currentEpoch = await readDistributedAuthEpoch(userId);
          if (currentEpoch !== null) {
            if (currentEpoch !== cachedEntry.distributedEpoch) {
              invalidateAuthCacheLocal(userId);
            } else {
              resolvedContext = cachedEntry;
            }
          } else {
            const freshSession = await fetchSessionStatusLight(userId, authSessionId);
            if (freshSession?.revoked_at) {
              invalidateAuthCacheLocal(userId);
              logger.warn('auth', 'session_revoked', { userId, sessionId: freshSession.id });
              throw new AppError('AUTH_SESSION_REVOKED');
            }
            if (!freshSession) {
              authContextCache.delete(cacheKey);
              if (!options?.allowUnregisteredSession) {
                logger.warn('auth', 'session_unregistered', { userId, authSessionId });
                throw new AppError('AUTH_SESSION_REVOKED');
              }
            } else {
              resolvedContext = cachedEntry;
            }
          }
        } else if (cachedEntry) {
          authContextCache.delete(cacheKey);
        }
      }

      if (!resolvedContext) {
        let inflight = inflightAuthContextLoads.get(cacheKey);
        if (!inflight) {
          inflight = Promise.all([
            fetchAuthContextFromDb(userId, authSessionId),
            cacheEnabled ? readDistributedAuthEpoch(userId) : Promise.resolve(null),
          ])
            .then(([loaded, distributedEpoch]) => {
              const entryWithEpoch = { ...loaded, distributedEpoch };
              if (cacheEnabled && loaded.sessionRow && !loaded.sessionRow.revoked_at) {
                if (authContextCache.size > 500) {
                  authContextCache.clear();
                }
                authContextCache.set(cacheKey, {
                  ...entryWithEpoch,
                  expiresAtMs: Date.now() + AUTH_CACHE_TTL_MS,
                });
              }
              return entryWithEpoch;
            })
            .finally(() => {
              inflightAuthContextLoads.delete(cacheKey);
            });
          inflightAuthContextLoads.set(cacheKey, inflight);
        }
        resolvedContext = await inflight;
      }

      const {
        sessionRow,
        sessionHadDuplicates,
        profile,
        rolePermissions,
        userOverrides,
        effectivePermissions,
      } = resolvedContext;

      if (sessionRow?.revoked_at) {
        logger.warn('auth', 'session_revoked', { userId, sessionId: sessionRow.id });
        throw new AppError('AUTH_SESSION_REVOKED');
      }

      if (!sessionRow && !options?.allowUnregisteredSession) {
        logger.warn('auth', 'session_unregistered', { userId, authSessionId });
        throw new AppError('AUTH_SESSION_REVOKED');
      }

      if (requiredPermission) {
        const requiredList = Array.isArray(requiredPermission)
          ? requiredPermission
          : [requiredPermission];
        const results = requiredList.map((perm) =>
          evaluatePermission(rolePermissions, userOverrides, perm),
        );
        if (!results.some((r) => r.allowed)) {
          logger.warn('auth', 'permission_denied', {
            userId: profile.id,
            requiredPermission: requiredList,
            sources: results.map((r) => r.source),
          });
          throw new AppError('AUTH_FORBIDDEN');
        }
      }

      if (sessionRow && !sessionRow.revoked_at) {
        const lastActiveMs = sessionRow.last_active_at
          ? Date.parse(sessionRow.last_active_at)
          : 0;
        if (!Number.isFinite(lastActiveMs) || now - lastActiveMs >= LAST_ACTIVE_THROTTLE_MS) {
          const nextIso = new Date(now).toISOString();
          sessionRow.last_active_at = nextIso;
          const adminClient = createServerAdminSupabaseClient();
          void adminClient
            .from('user_sessions')
            .update({ last_active_at: nextIso })
            .eq('id', sessionRow.id)
            .then(
              () => undefined,
              () => undefined,
            );
        }
      }

      req.auth = {
        userId: profile.id,
        authSessionId,
        aal,
        sessionId: sessionRow?.id ?? null,
        sessionHadDuplicates,
        profile,
        rolePermissions,
        userOverrides,
        effectivePermissions,
      };

      if (options?.requireAal2) {
        assertAal2IfEnforced(req);
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
