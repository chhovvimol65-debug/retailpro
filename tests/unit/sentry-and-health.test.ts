import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  captureServerException,
  isSentryConfigured,
  parseSentryDsn,
  sanitizeSentryHeaders,
  scrubSensitiveText,
} from '@/src/lib/logging/sentry';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
let mockAppliedMigrations = 19;
let mockAuthUsers: Array<{
  id: string;
  factors?: Array<{ factor_type?: string; status?: string }>;
}> = [];

vi.mock('@/src/lib/supabase/server', () => ({
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
  }),
  createServerAnonSupabaseClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: ADMIN_ID } }, error: null }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    auth: {
      admin: {
        listUsers: async () => ({ data: { users: mockAuthUsers }, error: null }),
      },
    },
    from: (table: string) => {
      const resolve = () => {
        if (table === 'user_sessions') {
          return {
            data: { id: 'sess-1', revoked_at: null, last_active_at: new Date().toISOString() },
            error: null,
          };
        }
        if (table === 'user_profiles') {
          return {
            data: {
              id: ADMIN_ID,
              username: 'admin',
              email: 'admin@retailpro.test',
              full_name_en: 'Admin',
              full_name_km: null,
              role_id: ROLE_ID,
              is_active: true,
              preferred_locale: 'en',
              preferred_theme: 'light',
              roles: { role_key: 'admin', name_en: 'Admin', name_km: 'Admin' },
            },
            error: null,
          };
        }
        if (table === 'role_permissions') {
          return {
            data: [{ permissions: { permission_key: 'settings.manage' } }],
            error: null,
          };
        }
        if (table === 'user_permission_overrides') {
          return { data: [], error: null };
        }
        return { count: 4, data: [], error: null };
      };
      const chain: Record<string, unknown> = {
        select: () => chain,
        update: () => chain,
        eq: () => chain,
        is: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => resolve(),
        single: async () => resolve(),
        then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
          Promise.resolve(resolve()).then(res, rej),
      };
      return chain;
    },
    rpc: async (fn: string) => {
      if (fn === 'get_applied_migration_count') {
        return { data: mockAppliedMigrations, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import { getExpectedDeploymentBaseline } from '@/src/lib/utils/health';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

describe('Sentry Error Reporter & Health Operations Telemetry', () => {
  const originalFetch = globalThis.fetch;
  const prevSentryDsn = process.env.SENTRY_DSN;
  const prevRegion = process.env.VERCEL_REGION;
  const prevNodeEnv = process.env.NODE_ENV;
  const prevUpstashUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevUpstashToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const prevJwtSecret = process.env.SUPABASE_JWT_SECRET;
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mockAppliedMigrations = getExpectedDeploymentBaseline().expectedMigrationCount;
    mockAuthUsers = [];
    if (prevSentryDsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = prevSentryDsn;
    if (prevRegion === undefined) delete process.env.VERCEL_REGION;
    else process.env.VERCEL_REGION = prevRegion;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
    if (prevUpstashUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
    else process.env.UPSTASH_REDIS_REST_URL = prevUpstashUrl;
    if (prevUpstashToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
    else process.env.UPSTASH_REDIS_REST_TOKEN = prevUpstashToken;
    if (prevJwtSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
    else process.env.SUPABASE_JWT_SECRET = prevJwtSecret;
    invalidateAuthCache();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  });

  it('parses valid Sentry DSNs and scrubs auth headers, tokens, and secrets cleanly', async () => {
    delete process.env.SENTRY_DSN;
    expect(isSentryConfigured()).toBe(false);
    expect(await captureServerException(new Error('noop'), { allowInTests: true })).toBe(false);

    const parsed = parseSentryDsn('https://pubKey123@o12345.ingest.sentry.io/999888');
    expect(parsed).toEqual({
      endpoint: 'https://o12345.ingest.sentry.io/api/999888/store/',
      publicKey: 'pubKey123',
      projectId: '999888',
    });

    const sanitized = sanitizeSentryHeaders({
      authorization: 'Bearer secret-jwt-token',
      cookie: 'session=abc',
      'x-bootstrap-token': 'boot-secret',
      'x-locale': 'km',
    });
    expect(sanitized.authorization).toBe('[REDACTED]');
    expect(sanitized.cookie).toBe('[REDACTED]');
    expect(sanitized['x-bootstrap-token']).toBe('[REDACTED]');
    expect(sanitized['x-locale']).toBe('km');

    expect(scrubSensitiveText('Auth failed for Bearer mySecret123')).toBe(
      'Auth failed for Bearer [REDACTED]',
    );

    let capturedBody = '';
    process.env.SENTRY_DSN = 'https://pubKey123@o12345.ingest.sentry.io/999888';
    expect(isSentryConfigured()).toBe(true);

    globalThis.fetch = vi.fn(async (_url, init) => {
      capturedBody = String(init?.body ?? '');
      return new Response(JSON.stringify({ id: 'evt-1' }), { status: 200 });
    }) as typeof fetch;

    const sent = await captureServerException(
      new Error('Crash with Bearer leakTokenXYZ'),
      {
        path: '/api/sales/checkout',
        method: 'POST',
        status: 500,
        code: 'INTERNAL_ERROR',
        headers: { authorization: 'Bearer verySecretToken', 'x-locale': 'en' },
        allowInTests: true,
      },
    );

    expect(sent).toBe(true);
    expect(capturedBody).not.toContain('verySecretToken');
    expect(capturedBody).not.toContain('leakTokenXYZ');
    expect(capturedBody).not.toContain('"data":');
  });

  it('returns empty warnings on clean production config and flags all deployment gaps on GET /api/health/details', async () => {
    const baseline = getExpectedDeploymentBaseline();
    mockAppliedMigrations = baseline.expectedMigrationCount;
    process.env.VERCEL_REGION = 'sin1';
    process.env.NODE_ENV = 'production';
    process.env.SENTRY_DSN = 'https://pub@ingest.sentry.io/42';
    process.env.UPSTASH_REDIS_REST_URL = 'https://example.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'upstash-test-token';
    process.env.SUPABASE_JWT_SECRET = 'jwt-test-secret-do-not-leak';

    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: ADMIN_ID, session_id: 'sess-1' })).toString('base64url');
    const token = `${header}.${payload}.sig`;

    const cleanRes = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const cleanJson = (await cleanRes.json()) as {
      ok?: boolean;
      status: string;
      operations?: {
        region: string;
        upstashConfigured: boolean;
        jwtSecretConfigured: boolean;
        jwksVerified: boolean;
        appliedMigrationsCount: number;
        sentryConfigured: boolean;
      };
      warnings?: string[];
    };

    expect(cleanRes.status).toBe(200);
    expect(cleanJson.status).toBe('ok');
    expect(cleanJson.operations).toMatchObject({
      region: 'sin1',
      upstashConfigured: true,
      jwtSecretConfigured: true,
      appliedMigrationsCount: baseline.expectedMigrationCount,
      sentryConfigured: true,
    });
    expect(cleanJson.warnings).toEqual([]);

    // Now simulate misconfigured/staging-incomplete environment -> all 6 warnings triggered
    mockAppliedMigrations = Math.max(0, baseline.expectedMigrationCount - 2);
    process.env.VERCEL_REGION = 'iad1';
    process.env.NODE_ENV = 'development';
    delete process.env.SENTRY_DSN;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.SUPABASE_JWT_SECRET;

    const warnRes = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const warnJson = (await warnRes.json()) as {
      warnings?: string[];
      operations?: { appliedMigrationsCount: number; region: string };
    };

    expect(warnRes.status).toBe(200);
    expect(warnJson.operations?.region).toBe('iad1');
    expect(warnJson.warnings).toHaveLength(6);
    const joined = (warnJson.warnings ?? []).join(' | ');
    expect(joined).toContain('VERCEL_REGION_MISMATCH');
    expect(joined).toContain('UPSTASH_NOT_CONFIGURED');
    expect(joined).toContain('JWT_SECRET_MISSING');
    expect(joined).toContain('MIGRATIONS_BEHIND');
    expect(joined).toContain('NON_PRODUCTION_NODE_ENV');
    expect(joined).toContain('SENTRY_NOT_CONFIGURED');
    expect(joined).not.toContain('jwt-test-secret-do-not-leak');
    expect(joined).not.toContain('upstash-test-token');
  });

  it('A6: reports active admin TOTP readiness counts and enforceAdminMfa=false default on GET /api/health/details', async () => {
    const prevEnforce = process.env.ENFORCE_ADMIN_MFA;
    delete process.env.ENFORCE_ADMIN_MFA;

    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(
      JSON.stringify({ sub: ADMIN_ID, session_id: 'sess-1' }),
    ).toString('base64url');
    const token = `${header}.${payload}.sig`;

    // 1. Admin has no enrolled verified TOTP factor -> adminsWithoutTotpCount = 1
    mockAuthUsers = [{ id: ADMIN_ID, factors: [{ factor_type: 'totp', status: 'unverified' }] }];
    const unverifiedRes = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(unverifiedRes.status).toBe(200);
    const unverifiedBody = (await unverifiedRes.json()) as {
      operations?: {
        enforceAdminMfa?: boolean;
        activeAdminCount?: number;
        adminsWithoutTotpCount?: number;
      };
    };
    expect(unverifiedBody.operations?.enforceAdminMfa).toBe(false);
    expect(unverifiedBody.operations?.activeAdminCount).toBe(1);
    expect(unverifiedBody.operations?.adminsWithoutTotpCount).toBe(1);

    // 2. Admin enrolls & verifies TOTP factor -> adminsWithoutTotpCount = 0
    mockAuthUsers = [{ id: ADMIN_ID, factors: [{ factor_type: 'totp', status: 'verified' }] }];
    const verifiedRes = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(verifiedRes.status).toBe(200);
    const verifiedBody = (await verifiedRes.json()) as {
      operations?: {
        enforceAdminMfa?: boolean;
        activeAdminCount?: number;
        adminsWithoutTotpCount?: number;
      };
    };
    expect(verifiedBody.operations?.enforceAdminMfa).toBe(false);
    expect(verifiedBody.operations?.activeAdminCount).toBe(1);
    expect(verifiedBody.operations?.adminsWithoutTotpCount).toBe(0);

    if (prevEnforce === undefined) delete process.env.ENFORCE_ADMIN_MFA;
    else process.env.ENFORCE_ADMIN_MFA = prevEnforce;
  });
});
