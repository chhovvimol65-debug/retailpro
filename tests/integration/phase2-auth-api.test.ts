import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '@/server';
import { resetRateLimitStore } from '@/src/lib/http/rate-limit';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${address.port}`;
      resolve();
    });
  });
});

beforeEach(() => {
  resetRateLimitStore();
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Phase 2 — Express HTTP API & Auth Guard Integration', () => {
  it('returns lightweight liveness payload from GET /api/health without internal diagnostics', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('ok');
    expect(body.service).toBe('retailpro-api');
    expect(body.phase).toBe('phase-8-production-ready');
    expect(typeof body.timestamp).toBe('string');
    expect('supabase' in body).toBe(false);
    expect('environment' in body).toBe(false);
  });

  it('requires authentication on GET /api/health/details and POST /api/rbac/evaluate', async () => {
    const detailsRes = await fetch(`${baseUrl}/api/health/details`);
    expect(detailsRes.status).toBe(401);
    const detailsJson = (await detailsRes.json()) as { ok: boolean; error: { code: string } };
    expect(detailsJson.ok).toBe(false);
    expect(detailsJson.error.code).toBe('AUTH_UNAUTHORIZED');

    const evalRes = await fetch(`${baseUrl}/api/rbac/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({
        roleKey: 'manager',
        permissionKey: 'sales.void',
        userOverride: 'DENY',
      }),
    });
    expect(evalRes.status).toBe(401);
    const evalJson = (await evalRes.json()) as { ok: boolean; error: { code: string } };
    expect(evalJson.ok).toBe(false);
    expect(evalJson.error.code).toBe('AUTH_UNAUTHORIZED');
  });

  it('blocks unauthenticated requests on all Phase 2 protected routes with 401 AUTH_UNAUTHORIZED', async () => {
    const protectedEndpoints: Array<{ method: string; path: string }> = [
      { method: 'GET', path: '/api/auth/me' },
      { method: 'PATCH', path: '/api/auth/me/preferences' },
      { method: 'POST', path: '/api/auth/password-changed' },
      { method: 'GET', path: '/api/sessions' },
      { method: 'POST', path: '/api/sessions/00000000-0000-0000-0000-000000000001/revoke' },
      { method: 'GET', path: '/api/users' },
      { method: 'POST', path: '/api/users' },
      { method: 'PATCH', path: '/api/users/00000000-0000-0000-0000-000000000001' },
      { method: 'POST', path: '/api/users/00000000-0000-0000-0000-000000000001/reset-password' },
      { method: 'GET', path: '/api/roles' },
      { method: 'POST', path: '/api/roles' },
      { method: 'PUT', path: '/api/roles/00000000-0000-0000-0000-000000000001/permissions' },
      { method: 'GET', path: '/api/users/00000000-0000-0000-0000-000000000001/overrides' },
      { method: 'PUT', path: '/api/users/00000000-0000-0000-0000-000000000001/overrides' },
      { method: 'GET', path: '/api/audit-logs' },
    ];

    for (const endpoint of protectedEndpoints) {
      const res = await fetch(`${baseUrl}${endpoint.path}`, {
        method: endpoint.method,
        headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
        body:
          endpoint.method === 'GET'
            ? undefined
            : JSON.stringify({}),
      });
      expect(res.status, `${endpoint.method} ${endpoint.path}`).toBe(401);
      const json = (await res.json()) as { ok: boolean; error: { code: string } };
      expect(json.ok).toBe(false);
      expect(json.error.code).toBe('AUTH_UNAUTHORIZED');
    }
  });

  it('validates username-only login, password-reset request, and login-failed audit payloads', async () => {
    const emailLoginRes = await fetch(`${baseUrl}/api/auth/login-with-username`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ username: 'staff@company.com', password: 'StrongPassword1' }),
    });
    expect(emailLoginRes.status).toBe(400);
    const emailLoginJson = (await emailLoginRes.json()) as { ok: boolean; error: { code: string } };
    expect(emailLoginJson.ok).toBe(false);
    expect(emailLoginJson.error.code).toBe('VALIDATION_FAILED');

    const resetReqRes = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ identifier: 'ab' }),
    });
    expect(resetReqRes.status).toBe(400);
    const resetReqJson = (await resetReqRes.json()) as { ok: boolean; error: { code: string } };
    expect(resetReqJson.error.code).toBe('VALIDATION_FAILED');

    const invalidRedirectRes = await fetch(`${baseUrl}/api/auth/request-password-reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ identifier: 'cashier01', redirectTo: 'not-a-valid-url' }),
    });
    expect(invalidRedirectRes.status).toBe(400);
    const invalidRedirectJson = (await invalidRedirectRes.json()) as {
      ok: boolean;
      error: { code: string };
    };
    expect(invalidRedirectJson.error.code).toBe('VALIDATION_FAILED');

    const res = await fetch(`${baseUrl}/api/auth/login-failed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('VALIDATION_FAILED');
  });

  it('returns public Supabase URL & Anon key via GET /api/auth/public-config without exposing service role secrets', async () => {
    const res = await fetch(`${baseUrl}/api/auth/public-config`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const rawText = await res.text();
    const json = JSON.parse(rawText) as {
      ok: boolean;
      configured: boolean;
      supabaseUrl: string | null;
      supabaseAnonKey: string | null;
    };
    expect(json.ok).toBe(true);
    expect(typeof json.configured).toBe('boolean');
    expect('serviceRoleKey' in json).toBe(false);
    expect('SUPABASE_SERVICE_ROLE_KEY' in json).toBe(false);
    const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
    if (serviceRole) {
      expect(rawText.includes(serviceRole)).toBe(false);
    }

    const trackedEnvKeys = [
      'SUPABASE_URL',
      'VITE_SUPABASE_URL',
      'SUPABASE_ANON_KEY',
      'VITE_SUPABASE_ANON_KEY',
      'SUPABASE_PUBLISHABLE_KEY',
      'SUPABASE_SECRET_KEY',
      'RETAILPRO_SUPABASE_URL',
      'RETAILPRO_SUPABASE_PUBLISHABLE_KEY',
      'RETAILPRO_SUPABASE_SECRET_KEY',
      'VERCEL_ENV',
    ] as const;
    const prevEnv = Object.fromEntries(trackedEnvKeys.map((k) => [k, process.env[k]]));
    const makeJwt = (role: string) => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ iss: 'supabase', role })).toString('base64url');
      return `${header}.${payload}.sig`;
    };

    try {
      for (const k of trackedEnvKeys) {
        delete process.env[k];
      }

      process.env.VITE_SUPABASE_URL = 'https://example.supabase.co';
      process.env.SUPABASE_URL = 'https://example.supabase.co';
      process.env.VITE_SUPABASE_ANON_KEY = makeJwt('service_role');
      process.env.SUPABASE_ANON_KEY = makeJwt('service_role');

      const blockedRes = await fetch(`${baseUrl}/api/auth/public-config`);
      const blockedJson = (await blockedRes.json()) as {
        ok: boolean;
        configured: boolean;
        reason: string | null;
        supabaseAnonKey: string | null;
      };
      expect(blockedJson.ok).toBe(true);
      expect(blockedJson.configured).toBe(false);
      expect(blockedJson.reason).toBe('SECRET_KEY_IN_PUBLIC_ENV');
      expect(blockedJson.supabaseAnonKey).toBeNull();

      const anonJwt = makeJwt('anon');
      process.env.VITE_SUPABASE_ANON_KEY = anonJwt;
      const okRes = await fetch(`${baseUrl}/api/auth/public-config`);
      const okJson = (await okRes.json()) as {
        ok: boolean;
        configured: boolean;
        reason: string | null;
        missingKeys: string[];
        vercelEnv: string | null;
        detectedEnvKeys: string[];
        supabaseAnonKey: string | null;
      };
      expect(okJson.ok).toBe(true);
      expect(okJson.configured).toBe(true);
      expect(okJson.reason).toBeNull();
      expect(okJson.missingKeys).toEqual([]);
      expect(okJson.vercelEnv).toBeNull();
      expect(okJson.detectedEnvKeys).toEqual([]);
      expect(okJson.supabaseAnonKey).toBe(anonJwt);

      // Vercel Supabase Integration with custom prefix + secret key never exposed
      delete process.env.VITE_SUPABASE_URL;
      delete process.env.SUPABASE_URL;
      delete process.env.VITE_SUPABASE_ANON_KEY;
      delete process.env.SUPABASE_ANON_KEY;
      process.env.RETAILPRO_SUPABASE_URL = 'https://prefixed-vercel.supabase.co';
      process.env.RETAILPRO_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_prefixed_ok';
      process.env.RETAILPRO_SUPABASE_SECRET_KEY = 'sb_secret_must_never_leak';

      const prefixedRes = await fetch(`${baseUrl}/api/auth/public-config`);
      const prefixedRaw = await prefixedRes.text();
      const prefixedJson = JSON.parse(prefixedRaw) as {
        ok: boolean;
        configured: boolean;
        supabaseUrl: string | null;
        supabaseAnonKey: string | null;
      };
      expect(prefixedJson.ok).toBe(true);
      expect(prefixedJson.configured).toBe(true);
      expect(prefixedJson.supabaseUrl).toBe('https://prefixed-vercel.supabase.co');
      expect(prefixedJson.supabaseAnonKey).toBe('sb_publishable_prefixed_ok');
      expect(prefixedRaw.includes('sb_secret_must_never_leak')).toBe(false);

      // Missing public keys on Vercel preview reports safe key names & vercelEnv only
      delete process.env.RETAILPRO_SUPABASE_URL;
      delete process.env.RETAILPRO_SUPABASE_PUBLISHABLE_KEY;
      delete process.env.RETAILPRO_SUPABASE_SECRET_KEY;
      process.env.VERCEL_ENV = 'preview';
      process.env.SUPABASE_SECRET_KEY = 'sb_secret_only_on_server';

      const missingRes = await fetch(`${baseUrl}/api/auth/public-config`);
      const missingRaw = await missingRes.text();
      const missingJson = JSON.parse(missingRaw) as {
        ok: boolean;
        configured: boolean;
        reason: string | null;
        missingKeys: string[];
        vercelEnv: string | null;
        detectedEnvKeys: string[];
      };
      expect(missingJson.ok).toBe(true);
      expect(missingJson.configured).toBe(false);
      expect(missingJson.reason).toBe('MISSING_PUBLIC_CONFIG');
      expect(missingJson.missingKeys).toEqual([
        'VITE_SUPABASE_URL / SUPABASE_URL',
        'VITE_SUPABASE_ANON_KEY / SUPABASE_ANON_KEY',
      ]);
      expect(missingJson.vercelEnv).toBe('preview');
      expect(missingJson.detectedEnvKeys).toContain('SUPABASE_SECRET_KEY');
      expect(missingRaw.includes('sb_secret_only_on_server')).toBe(false);
    } finally {
      for (const k of trackedEnvKeys) {
        const prev = prevEnv[k];
        if (prev === undefined) delete process.env[k];
        else process.env[k] = prev;
      }
    }
  });

  it('rate-limits excessive POST /api/auth/login-failed requests with 429 RATE_LIMITED', async () => {
    for (let i = 0; i < 15; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/login-failed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
    }

    const limitedRes = await fetch(`${baseUrl}/api/auth/login-failed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({}),
    });
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get('retry-after')).toBeTruthy();
    const limitedJson = (await limitedRes.json()) as { ok: boolean; error: { code: string } };
    expect(limitedJson.ok).toBe(false);
    expect(limitedJson.error.code).toBe('RATE_LIMITED');
  });

  it('rejects /api/auth/bootstrap-admin when BOOTSTRAP_TOKEN is missing or wrong and in production without token', async () => {
    const prevBootstrap = process.env.BOOTSTRAP_TOKEN;
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      process.env.BOOTSTRAP_TOKEN = 'super-secret-setup-token';
      const missingRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
        body: JSON.stringify({
          username: 'admin01',
          email: 'admin@example.com',
          password: 'StrongPassword!123',
          fullNameEn: 'Admin User',
        }),
      });
      expect(missingRes.status).toBe(403);
      const missingJson = (await missingRes.json()) as { ok: boolean; error: { code: string } };
      expect(missingJson.error.code).toBe('AUTH_FORBIDDEN');

      delete process.env.BOOTSTRAP_TOKEN;
      process.env.NODE_ENV = 'production';
      const prodRes = await fetch(`${baseUrl}/api/auth/bootstrap-admin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
        body: JSON.stringify({
          username: 'admin01',
          email: 'admin@example.com',
          password: 'StrongPassword!123',
          fullNameEn: 'Admin User',
        }),
      });
      expect(prodRes.status).toBe(403);
      const prodJson = (await prodRes.json()) as { ok: boolean; error: { code: string } };
      expect(prodJson.error.code).toBe('AUTH_FORBIDDEN');
    } finally {
      if (prevBootstrap === undefined) delete process.env.BOOTSTRAP_TOKEN;
      else process.env.BOOTSTRAP_TOKEN = prevBootstrap;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  });
});
