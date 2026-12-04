import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ROLE_ID = 'bbbbbbbb-2222-4222-8222-222222222222';

let getUserCallCount = 0;

function createMockChain(table: string) {
  const resolve = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'cccccccc-3333-4333-8333-333333333333',
          revoked_at: null,
          last_active_at: new Date().toISOString(),
        },
        error: null,
      };
    }
    if (table === 'user_profiles') {
      return {
        data: {
          id: USER_ID,
          username: 'es256_user',
          email: 'es256@retailpro.test',
          full_name_en: 'ES256 User',
          full_name_km: 'អ្នកប្រើ ES256',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: {
            role_key: 'admin',
            name_en: 'Admin',
            name_km: 'អ្នកគ្រប់គ្រង',
            role_permissions: [{ permissions: { permission_key: 'pos.access' } }],
          },
        },
        error: null,
      };
    }
    if (table === 'user_permission_overrides') {
      return { data: [], error: null };
    }
    return { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: () => chain,
    update: () => chain,
    eq: () => chain,
    is: () => chain,
    maybeSingle: async () => resolve(),
    single: async () => resolve(),
    then: (onFulfilled: (v: unknown) => void, onRejected?: (e: unknown) => void) =>
      Promise.resolve(resolve()).then(onFulfilled, onRejected),
  };
  return chain;
}

vi.mock('@/src/lib/supabase/server', () => ({
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
  }),
  createServerAnonSupabaseClient: () => ({
    auth: {
      getUser: async () => {
        getUserCallCount += 1;
        return { data: { user: null }, error: { message: 'Should not call getUser for ES256' } };
      },
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createMockChain(table),
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache, setAuthCacheEnabledForTest } from '@/src/modules/auth/server-guard';

let server: Server;
let baseUrl: string;
let jwksServer: Server;
let jwksBaseUrl: string;

const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const publicJwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'ec-key-1', use: 'sig', alg: 'ES256' };

function signEs256Jwt(payloadObj: Record<string, unknown>, kid = 'ec-key-1'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const signingInput = Buffer.from(`${header}.${payload}`, 'utf8');
  const sig = crypto
    .sign('sha256', signingInput, { key: privateKey, dsaEncoding: 'ieee-p1363' })
    .toString('base64url');
  return `${header}.${payload}.${sig}`;
}

beforeAll(async () => {
  const http = await import('node:http');
  jwksServer = http.createServer((req, res) => {
    if (req.url === '/auth/v1/.well-known/jwks.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => {
    jwksServer.listen(0, '127.0.0.1', () => {
      const addr = jwksServer.address() as AddressInfo;
      jwksBaseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  invalidateAuthCache();
  getUserCallCount = 0;
  setAuthCacheEnabledForTest(true);
});

afterAll(async () => {
  setAuthCacheEnabledForTest(null);
  await Promise.all([
    new Promise<void>((resolve) => server.close(() => resolve())),
    new Promise<void>((resolve) => jwksServer.close(() => resolve())),
  ]);
});

describe('Server Guard Local ES256 JWKS Verification', () => {
  it('verifies Supabase ES256 JWTs locally via JWKS with zero getUser calls and rejects wrong-issuer/tampered signatures', async () => {
    const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const prevAnon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    process.env.NEXT_PUBLIC_SUPABASE_URL = jwksBaseUrl;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key-test';

    try {
      const token = signEs256Jwt({
        sub: USER_ID,
        session_id: 'es256-sess-1',
        aud: 'authenticated',
        role: 'authenticated',
        iss: `${jwksBaseUrl}/auth/v1`,
        exp: Math.floor(Date.now() / 1000) + 300,
      });

      const okRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(okRes.status).toBe(200);
      expect(getUserCallCount).toBe(0);
      expect(okRes.headers.get('server-timing')).toMatch(/^api;dur=\d+\.\d+$/);

      // Wrong audience ('anon') must be rejected locally without hitting getUser
      const anonAudToken = signEs256Jwt({
        sub: USER_ID,
        session_id: 'es256-sess-anon',
        aud: 'anon',
        role: 'anon',
        iss: `${jwksBaseUrl}/auth/v1`,
        exp: Math.floor(Date.now() / 1000) + 300,
      });
      const anonAudRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${anonAudToken}` },
      });
      expect(anonAudRes.status).toBe(401);
      expect(getUserCallCount).toBe(0);

      // Tamper the signature bytes -> must reject 401 without hitting getUser
      const parts = token.split('.');
      const tamperedSig = `${parts[0]}.${parts[1]}.${parts[2]!.slice(0, -2)}AA`;
      const badRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${tamperedSig}` },
      });
      expect(badRes.status).toBe(401);
      expect(getUserCallCount).toBe(0);
    } finally {
      if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
      else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl;
      if (prevAnon === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = prevAnon;
    }
  });
});
