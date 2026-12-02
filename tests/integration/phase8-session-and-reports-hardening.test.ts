import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const TOTAL_SALES_ROWS = 1250;

const SALES_DATASET = Array.from({ length: TOTAL_SALES_ROWS }, (_, idx) => ({
  id: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, '0')}`,
  created_at: '2026-11-15T10:00:00.000Z',
  invoice_number: `INV-2026-${String(idx + 1).padStart(5, '0')}`,
  customer_id: null,
  seller_id: USER_ID,
  seller_name_snapshot: 'Cashier One',
  status: 'COMPLETED',
  currency_code: 'USD',
  total_usd: 10,
  paid_usd: 10,
  outstanding_usd: 0,
}));

const SALE_ITEMS_DATASET = SALES_DATASET.map((s) => ({
  sale_id: s.id,
  variant_id: '33333333-3333-4333-8333-333333333333',
  quantity_pcs: 1,
  line_total_usd: 10,
  cost_wac_usd_snapshot: 6,
}));

type SessionMode =
  | 'single_active'
  | 'duplicate_active_pgrst116'
  | 'mixed_revoked_and_active_pgrst116'
  | 'all_revoked_pgrst116'
  | 'transient_db_error'
  | 'unique_violation_race';

interface MockState {
  sessionMode: SessionMode;
  roleKey: string;
  rolePermissions: string[];
  deletedDuplicateSessionIds: string[];
  rateLimitRpcCalls: number;
}

const mockState: MockState = {
  sessionMode: 'single_active',
  roleKey: 'manager',
  rolePermissions: ['reports.view', 'pos.access'],
  deletedDuplicateSessionIds: [],
  rateLimitRpcCalls: 0,
};

function makeFakeJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: 'sess-dedup-test' }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const filters: Record<string, unknown> = {};
  let inFilter: { col: string; values: unknown[] } | null = null;
  let rangeWindow: [number, number] | null = null;
  let isDelete = false;
  let isInsert = false;
  let isUpdate = false;

  const resolveRows = () => {
    if (table === 'user_sessions') {
      if (isDelete && inFilter?.col === 'id') {
        mockState.deletedDuplicateSessionIds.push(...inFilter.values.map(String));
        return { data: null, error: null };
      }
      if (isUpdate) {
        return { data: null, error: null };
      }
      if (isInsert && mockState.sessionMode === 'unique_violation_race') {
        // After concurrent insert loses the 23505 race, lookup sees the winner row
        mockState.sessionMode = 'single_active';
        return {
          data: null,
          error: { code: '23505', message: 'duplicate key value violates unique constraint' },
        };
      }
      if (isInsert) {
        return {
          data: { id: 'sess-row-new' },
          error: null,
        };
      }
      if (mockState.sessionMode === 'transient_db_error') {
        return {
          data: null,
          error: { code: '57014', message: 'statement timeout' },
        };
      }
      if (mockState.sessionMode === 'duplicate_active_pgrst116') {
        return {
          data: [
            {
              id: 'sess-dup-2',
              revoked_at: null,
              last_active_at: new Date().toISOString(),
            },
            {
              id: 'sess-dup-1',
              revoked_at: null,
              last_active_at: new Date(Date.now() - 5000).toISOString(),
            },
          ],
          error: null,
        };
      }
      if (mockState.sessionMode === 'mixed_revoked_and_active_pgrst116') {
        return {
          data: [
            {
              id: 'sess-active-newer',
              revoked_at: null,
              last_active_at: new Date().toISOString(),
            },
            {
              id: 'sess-revoked-older',
              revoked_at: '2026-12-01T00:00:00.000Z',
              last_active_at: new Date(Date.now() - 5000).toISOString(),
            },
          ],
          error: null,
        };
      }
      if (mockState.sessionMode === 'all_revoked_pgrst116') {
        return {
          data: [
            {
              id: 'sess-rev-2',
              revoked_at: '2026-12-01T00:00:00.000Z',
              last_active_at: new Date().toISOString(),
            },
            {
              id: 'sess-rev-1',
              revoked_at: '2026-11-30T00:00:00.000Z',
              last_active_at: new Date().toISOString(),
            },
          ],
          error: null,
        };
      }
      if (mockState.sessionMode === 'unique_violation_race') {
        return { data: null, error: null };
      }
      return {
        data: {
          id: 'sess-row-1',
          revoked_at: null,
          last_active_at: new Date().toISOString(),
        },
        error: null,
      };
    }

    if (table === 'user_profiles') {
      if (rangeWindow) {
        const [from, to] = rangeWindow;
        return {
          data: from === 0 ? [{ id: USER_ID, full_name_en: 'Cashier One', full_name_km: null, email: null }].slice(from, to + 1) : [],
          error: null,
        };
      }
      return {
        data: {
          id: USER_ID,
          username: 'cashier1',
          email: null,
          full_name_en: 'Cashier One',
          full_name_km: 'បុគ្គលិក ១',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: {
            role_key: mockState.roleKey,
            name_en: mockState.roleKey,
            name_km: mockState.roleKey,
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

    if (table === 'sales') {
      const [from, to] = rangeWindow ?? [0, 999];
      return {
        data: SALES_DATASET.slice(from, to + 1),
        error: null,
      };
    }

    if (table === 'sale_items') {
      if (inFilter?.col === 'sale_id') {
        const idSet = new Set(inFilter.values.map(String));
        return {
          data: SALE_ITEMS_DATASET.filter((item) => idSet.has(item.sale_id)),
          error: null,
        };
      }
      return { data: SALE_ITEMS_DATASET, error: null };
    }

    if (table === 'suppliers') {
      return { data: [], error: null };
    }

    if (table === 'audit_logs') {
      return { data: null, error: null };
    }

    return { data: [], error: null };
  };

  const chain: Record<string, unknown> = {
    select: () => chain,
    insert: () => {
      isInsert = true;
      return chain;
    },
    update: () => {
      isUpdate = true;
      return chain;
    },
    delete: () => {
      isDelete = true;
      return chain;
    },
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return chain;
    },
    in: (col: string, values: unknown[]) => {
      inFilter = { col, values };
      return chain;
    },
    is: () => chain,
    gte: () => chain,
    lte: () => chain,
    or: () => chain,
    order: () => chain,
    limit: () => chain,
    range: (from: number, to: number) => {
      rangeWindow = [from, to];
      return chain;
    },
    maybeSingle: async () => {
      if (
        table === 'user_sessions' &&
        (mockState.sessionMode === 'duplicate_active_pgrst116' ||
          mockState.sessionMode === 'mixed_revoked_and_active_pgrst116' ||
          mockState.sessionMode === 'all_revoked_pgrst116')
      ) {
        return {
          data: null,
          error: {
            code: 'PGRST116',
            message: 'JSON object requested, multiple (or no) rows returned',
          },
        };
      }
      return resolveRows();
    },
    single: async () => resolveRows(),
    then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(resolveRows()).then(resolve, reject),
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
      getUser: async () => ({
        data: { user: { id: USER_ID } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async (fn: string) => {
      if (fn === 'check_rate_limit_atomic' || fn === 'get_rate_limit_status') {
        mockState.rateLimitRpcCalls += 1;
        return { data: null, error: { message: 'Could not find the function' } };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import {
  assertUsernameLoginAllowed,
  consumeRateLimit,
  resetRateLimitStore,
} from '@/src/lib/http/rate-limit';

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
  mockState.sessionMode = 'single_active';
  mockState.roleKey = 'manager';
  mockState.rolePermissions = ['reports.view', 'pos.access'];
  mockState.deletedDuplicateSessionIds = [];
  mockState.rateLimitRpcCalls = 0;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Session Integrity, >1000-Row Reports, Permission Matrix & Rate-Limit Fallback', () => {
  it('survives duplicate user_sessions rows (PGRST116) without false AUTH_SESSION_REVOKED and cleans duplicates on register', async () => {
    const token = makeFakeJwt();
    mockState.sessionMode = 'duplicate_active_pgrst116';

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(meRes.status).toBe(200);

    const regRes = await fetch(`${baseUrl}/api/auth/sessions/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deviceLabel: 'Desktop', browserLabel: 'Chrome' }),
    });
    expect(regRes.status).toBe(200);
    expect(mockState.deletedDuplicateSessionIds).toEqual(['sess-dup-1']);
  });

  it('recovers from 23505 unique-constraint race during /api/auth/sessions/register', async () => {
    const token = makeFakeJwt();
    mockState.sessionMode = 'unique_violation_race';

    const regRes = await fetch(`${baseUrl}/api/auth/sessions/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deviceLabel: 'Desktop', browserLabel: 'Chrome' }),
    });
    expect(regRes.status).toBe(200);
    const json = (await regRes.json()) as { ok: boolean; sessionId: string };
    expect(json.ok).toBe(true);
    expect(json.sessionId).toBe('sess-row-1');
  });

  it('rejects genuinely revoked or mixed active+revoked multi-row sessions fail-closed with 401 AUTH_SESSION_REVOKED, but returns 500 on transient DB errors', async () => {
    const token = makeFakeJwt();

    mockState.sessionMode = 'mixed_revoked_and_active_pgrst116';
    const mixedMeRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(mixedMeRes.status).toBe(401);
    const mixedMeJson = (await mixedMeRes.json()) as { error: { code: string } };
    expect(mixedMeJson.error.code).toBe('AUTH_SESSION_REVOKED');

    const mixedRegRes = await fetch(`${baseUrl}/api/auth/sessions/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deviceLabel: 'Desktop', browserLabel: 'Chrome' }),
    });
    expect(mixedRegRes.status).toBe(401);
    expect(mockState.deletedDuplicateSessionIds).toEqual([]);

    mockState.sessionMode = 'all_revoked_pgrst116';
    const revokedRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(revokedRes.status).toBe(401);
    const revokedJson = (await revokedRes.json()) as { error: { code: string } };
    expect(revokedJson.error.code).toBe('AUTH_SESSION_REVOKED');

    mockState.sessionMode = 'transient_db_error';
    const transientRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(transientRes.status).toBe(500);
    const transientJson = (await transientRes.json()) as { error: { code: string } };
    expect(transientJson.error.code).toBe('INTERNAL_ERROR');
  });

  it('paginates >1000 rows accurately in GET /api/reports/sales without Supabase 1000-row truncation', async () => {
    const token = makeFakeJwt();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['reports.view'];

    const res = await fetch(`${baseUrl}/api/reports/sales`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      report: {
        rows: Array<{ cogsUsd: number; grossProfitUsd: number }>;
        summary: {
          invoiceCount: number;
          totalSalesUsd: number;
          totalPaidUsd: number;
          totalOutstandingUsd: number;
        };
      };
    };
    expect(json.ok).toBe(true);
    expect(json.report.rows).toHaveLength(TOTAL_SALES_ROWS);
    expect(json.report.summary.invoiceCount).toBe(TOTAL_SALES_ROWS);
    expect(json.report.summary.totalSalesUsd).toBe(TOTAL_SALES_ROWS * 10);
    expect(json.report.summary.totalPaidUsd).toBe(TOTAL_SALES_ROWS * 10);
    const totalCogs = json.report.rows.reduce((sum, r) => sum + r.cogsUsd, 0);
    const totalProfit = json.report.rows.reduce((sum, r) => sum + r.grossProfitUsd, 0);
    expect(totalCogs).toBe(TOTAL_SALES_ROWS * 6);
    expect(totalProfit).toBe(TOTAL_SALES_ROWS * 4);
  });

  it('enforces role permission matrix across protected Express routes', async () => {
    const token = makeFakeJwt();

    // Cashier cannot view reports, users, or system diagnostics
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'sales.create'];
    for (const path of ['/api/reports/sales', '/api/users', '/api/health/details']) {
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status, `cashier GET ${path}`).toBe(403);
    }

    // Stock keeper with purchases.view can view suppliers, cannot view sales reports or users
    mockState.roleKey = 'stock_keeper';
    mockState.rolePermissions = ['inventory.view', 'purchases.view', 'purchases.create'];
    const supRes = await fetch(`${baseUrl}/api/suppliers`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(supRes.status).toBe(200);
    const repForbidden = await fetch(`${baseUrl}/api/reports/sales`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(repForbidden.status).toBe(403);
  });

  it('falls back cleanly to in-memory rate limiting when Postgres rate-limit RPCs are missing', async () => {
    const prevVitest = process.env.VITEST;
    try {
      delete process.env.VITEST;
      for (let i = 0; i < 8; i += 1) {
        const result = await consumeRateLimit({
          keyPrefix: 'auth:lockout:user',
          clientKey: 'missing-rpc-test-user',
          windowMs: 60_000,
          maxRequests: 8,
        });
        expect(result.allowed).toBe(true);
      }

      const blocked = await consumeRateLimit({
        keyPrefix: 'auth:lockout:user',
        clientKey: 'missing-rpc-test-user',
        windowMs: 60_000,
        maxRequests: 8,
      });
      expect(blocked.allowed).toBe(false);
      expect(mockState.rateLimitRpcCalls).toBeGreaterThanOrEqual(9);

      await expect(assertUsernameLoginAllowed('FallbackTestUser')).resolves.toBeUndefined();
    } finally {
      if (prevVitest === undefined) delete process.env.VITEST;
      else process.env.VITEST = prevVitest;
    }
  });
});
