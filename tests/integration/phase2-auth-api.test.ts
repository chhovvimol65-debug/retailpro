import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '@/server';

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

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Phase 2 — Express HTTP API & Auth Guard Integration', () => {
  it('returns runtime health payload from GET /api/health', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      service: string;
      phase: string;
      supabase: {
        phase3SchemaReady: boolean;
        phase4SchemaReady: boolean;
        phase5SchemaReady: boolean;
        phase6SchemaReady: boolean;
        phase7SchemaReady: boolean;
      };
      environment: { defaultLocale: string; defaultCurrency: string };
    };
    expect(body.status).toBe('ok');
    expect(body.service).toBe('retailpro-api');
    expect(body.phase).toBe('phase-8-production-ready');
    expect(typeof body.supabase.phase3SchemaReady).toBe('boolean');
    expect(typeof body.supabase.phase4SchemaReady).toBe('boolean');
    expect(typeof body.supabase.phase5SchemaReady).toBe('boolean');
    expect(typeof body.supabase.phase6SchemaReady).toBe('boolean');
    expect(typeof body.supabase.phase7SchemaReady).toBe('boolean');
    expect(body.environment.defaultLocale).toBe('km');
    expect(body.environment.defaultCurrency).toBe('USD');
  });

  it('evaluates RBAC precedence accurately and rejects unknown permission keys', async () => {
    const denyRes = await fetch(`${baseUrl}/api/rbac/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({
        roleKey: 'manager',
        permissionKey: 'sales.void',
        userOverride: 'DENY',
      }),
    });
    expect(denyRes.status).toBe(200);
    const denyJson = (await denyRes.json()) as {
      ok: boolean;
      result: { allowed: boolean; source: string };
    };
    expect(denyJson).toEqual({
      ok: true,
      result: { allowed: false, source: 'USER_DENY' },
    });

    const invalidRes = await fetch(`${baseUrl}/api/rbac/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'km' },
      body: JSON.stringify({
        roleKey: 'cashier',
        permissionKey: 'nonexistent.perm',
        userOverride: 'INHERIT',
      }),
    });
    expect(invalidRes.status).toBe(400);
    const invalidJson = (await invalidRes.json()) as {
      ok: boolean;
      error: { code: string };
    };
    expect(invalidJson.ok).toBe(false);
    expect(invalidJson.error.code).toBe('VALIDATION_FAILED');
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

  it('validates login-failed audit payload without exposing secrets', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login-failed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-locale': 'en' },
      body: JSON.stringify({ email: 'invalid-email' }),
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

    const prevUrl = process.env.SUPABASE_URL;
    const prevViteUrl = process.env.VITE_SUPABASE_URL;
    const prevAnon = process.env.SUPABASE_ANON_KEY;
    const prevViteAnon = process.env.VITE_SUPABASE_ANON_KEY;
    const makeJwt = (role: string) => {
      const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(JSON.stringify({ iss: 'supabase', role })).toString('base64url');
      return `${header}.${payload}.sig`;
    };

    try {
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
        supabaseAnonKey: string | null;
      };
      expect(okJson.ok).toBe(true);
      expect(okJson.configured).toBe(true);
      expect(okJson.reason).toBeNull();
      expect(okJson.supabaseAnonKey).toBe(anonJwt);
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevViteUrl === undefined) delete process.env.VITE_SUPABASE_URL;
      else process.env.VITE_SUPABASE_URL = prevViteUrl;
      if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
      else process.env.SUPABASE_ANON_KEY = prevAnon;
      if (prevViteAnon === undefined) delete process.env.VITE_SUPABASE_ANON_KEY;
      else process.env.VITE_SUPABASE_ANON_KEY = prevViteAnon;
    }
  });
});
