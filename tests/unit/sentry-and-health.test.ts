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
        listUsers: async () => ({ data: { users: [] }, error: null }),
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
        return { data: 18, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

describe('Sentry Error Reporter & Health Operations Telemetry', () => {
  const originalFetch = globalThis.fetch;
  const prevSentryDsn = process.env.SENTRY_DSN;
  const prevRegion = process.env.VERCEL_REGION;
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
    if (prevSentryDsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = prevSentryDsn;
    if (prevRegion === undefined) delete process.env.VERCEL_REGION;
    else process.env.VERCEL_REGION = prevRegion;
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

  it('includes operations status fields on GET /api/health/details', async () => {
    process.env.VERCEL_REGION = 'sin1';
    process.env.SENTRY_DSN = 'https://pub@ingest.sentry.io/42';

    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: ADMIN_ID, session_id: 'sess-1' })).toString('base64url');
    const token = `${header}.${payload}.sig`;

    const res = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = (await res.json()) as {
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
    };

    expect(res.status).toBe(200);
    expect(json.status).toBe('ok');
    expect(json.operations).toMatchObject({
      region: 'sin1',
      appliedMigrationsCount: 18,
      sentryConfigured: true,
    });
    expect(typeof json.operations?.upstashConfigured).toBe('boolean');
    expect(typeof json.operations?.jwtSecretConfigured).toBe('boolean');
    expect(typeof json.operations?.jwksVerified).toBe('boolean');
  });
});
