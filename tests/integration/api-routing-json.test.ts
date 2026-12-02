import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';

const mockState: { rolePermissions: string[] } = {
  rolePermissions: ['purchases.view'],
};

function makeFakeJwt(sessionId = 'sess-routing'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: sessionId })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const resolveResult = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: '66666666-6666-4666-8666-666666666666',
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
          username: 'buyer',
          email: 'buyer@retailpro.test',
          full_name_en: 'Buyer User',
          full_name_km: 'អ្នកបញ្ជាទិញ',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: {
            role_key: 'stock_keeper',
            name_en: 'Stock Keeper',
            name_km: 'អ្នកគ្រប់គ្រងស្តុក',
          },
        },
        error: null,
      };
    }
    if (table === 'role_permissions') {
      return {
        data: mockState.rolePermissions.map((k) => ({ permissions: { permission_key: k } })),
        error: null,
      };
    }
    if (table === 'user_permission_overrides') {
      return { data: [], error: null };
    }
    if (table === 'categories') {
      return {
        data: [
          {
            id: '44444444-4444-4444-8444-444444444444',
            code: 'SHIRT',
            sku_prefix: 'SH',
            parent_id: null,
            name_en: 'Shirts',
            name_km: 'អាវ',
            is_active: true,
          },
        ],
        error: null,
      };
    }
    if (table === 'warehouse_locations') {
      return {
        data: [
          {
            id: '55555555-5555-4555-8555-555555555555',
            warehouse_id: WAREHOUSE_ID,
            location_code: 'A-01-01',
            rack: 'A',
            shelf: '01',
            bin: '01',
            max_pcs_capacity: 500,
            max_volume_cm3: null,
            max_weight_kg: null,
            is_active: true,
          },
        ],
        error: null,
      };
    }
    if (table === 'inventory_balances') {
      return { data: [], error: null };
    }
    return { data: [], error: null };
  };

  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    gt: () => chain,
    order: () => chain,
    limit: () => chain,
    single: () => Promise.resolve(resolveResult()),
    maybeSingle: () => Promise.resolve(resolveResult()),
    then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) =>
      Promise.resolve(resolveResult()).then(resolve, reject),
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
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: USER_ID, email: 'buyer@retailpro.test' } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
  }),
}));

import { ApiClientError, apiFetch } from '@/src/lib/api/client';
import { createApp } from '@/src/server-app';

describe('API JSON routing & purchasing lookup endpoints', () => {
  let server: Server;
  let baseUrl: string;

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    mockState.rolePermissions = ['purchases.view'];
  });

  it('returns JSON 404 for unknown /api/* paths instead of falling through to HTML', async () => {
    const res = await fetch(`${baseUrl}/api/non-existent-endpoint`);
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('NOT_FOUND');
  });

  it('serves GET /api/categories for users with purchases.view permission', async () => {
    const res = await fetch(`${baseUrl}/api/categories`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      categories: Array<{ code: string; nameEn: string }>;
    };
    expect(json.ok).toBe(true);
    expect(json.categories).toHaveLength(1);
    expect(json.categories[0]?.code).toBe('SHIRT');
  });

  it('serves GET /api/warehouse/locations and /api/warehouse-locations for purchases.view', async () => {
    for (const endpoint of ['/api/warehouse/locations', '/api/warehouse-locations']) {
      const res = await fetch(`${baseUrl}${endpoint}`, {
        headers: { Authorization: `Bearer ${makeFakeJwt()}` },
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        ok: boolean;
        locations: Array<{ locationCode: string }>;
      };
      expect(json.ok).toBe(true);
      expect(json.locations[0]?.locationCode).toBe('A-01-01');
    }
  });

  it('rejects GET /api/categories with 403 when user lacks view permissions', async () => {
    mockState.rolePermissions = ['pos.access'];
    const res = await fetch(`${baseUrl}/api/categories`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(res.status).toBe(403);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.error.code).toBe('AUTH_FORBIDDEN');
  });

  it('converts HTML non-JSON responses in apiFetch into ApiClientError', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(async () =>
      new Response('<!DOCTYPE html><html><body>Error</body></html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      }),
    ) as typeof fetch;

    try {
      await expect(apiFetch('/api/test-html', { locale: 'en' })).rejects.toThrowError(
        ApiClientError,
      );
      await expect(apiFetch('/api/test-html', { locale: 'en' })).rejects.toMatchObject({
        status: 502,
        code: 'INTERNAL_ERROR',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
