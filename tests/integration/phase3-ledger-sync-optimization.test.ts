import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';

function makeSaleId(idx: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(idx).padStart(12, '0')}`;
}

interface MockSyncState {
  rolePermissions: string[];
  tables: Record<string, Array<Record<string, unknown>>>;
  failTable: string | null;
  failDedupeKeys: Set<string>;
  rpcDelayMs: number;
  activeRpcCount: number;
  maxObservedRpcConcurrency: number;
  rpcCalls: string[];
  recordedRanges: Array<{ table: string; from: number; to: number; orderedById: boolean }>;
}

const mockState: MockSyncState = {
  rolePermissions: ['reports.view'],
  tables: {},
  failTable: null,
  failDedupeKeys: new Set(),
  rpcDelayMs: 0,
  activeRpcCount: 0,
  maxObservedRpcConcurrency: 0,
  rpcCalls: [],
  recordedRanges: [],
};

function resetMockTables() {
  mockState.tables = {
    journal_entries: [],
    journal_lines: [],
    sales: [],
    sale_items: [],
    sale_payments: [],
    sales_returns: [],
    sales_return_items: [],
    sale_void_requests: [],
    purchase_receipts: [],
    purchase_receipt_items: [],
    purchase_returns: [],
    purchase_return_items: [],
    purchase_shipments: [],
    purchase_additional_charges: [],
    post_receipt_cost_adjustments: [],
    stock_adjustments: [],
    stock_adjustment_items: [],
    damaged_lost_records: [],
    lost_stock_recoveries: [],
  };
  mockState.failTable = null;
  mockState.failDedupeKeys = new Set();
  mockState.rpcDelayMs = 0;
  mockState.activeRpcCount = 0;
  mockState.maxObservedRpcConcurrency = 0;
  mockState.rpcCalls = [];
  mockState.recordedRanges = [];
}

function createQueryChain(table: string) {
  let rangeBounds: [number, number] | null = null;
  let orderedById = false;
  const eqFilters: Record<string, unknown> = {};
  const inFilters: Array<{ col: string; vals: unknown[] }> = [];
  const neqFilters: Array<{ col: string; val: unknown }> = [];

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
          username: 'finance_admin',
          email: 'finance@retailpro.test',
          full_name_en: 'Finance Admin',
          full_name_km: 'អ្នកគ្រប់គ្រងហិរញ្ញវត្ថុ',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: { role_key: 'admin', name_en: 'Admin', name_km: 'អ្នកគ្រប់គ្រង' },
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

    if (mockState.failTable === table) {
      return {
        data: null,
        error: { message: `Simulated DB read error on ${table}`, code: '08006' },
      };
    }

    if (rangeBounds) {
      mockState.recordedRanges.push({
        table,
        from: rangeBounds[0],
        to: rangeBounds[1],
        orderedById,
      });
    }

    const VALID_ADJUSTMENT_STATUSES = new Set([
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED',
      'REJECTED',
      'CANCELLED',
    ]);

    let rows = [...(mockState.tables[table] ?? [])];
    for (const [col, val] of Object.entries(eqFilters)) {
      if (table === 'stock_adjustments' && col === 'status' && !VALID_ADJUSTMENT_STATUSES.has(String(val))) {
        return {
          data: null,
          error: {
            code: '22P02',
            message: `invalid input value for enum adjustment_status: "${String(val)}"`,
          },
        };
      }
      rows = rows.filter((r) => r[col] === val);
    }
    for (const { col, val } of neqFilters) {
      rows = rows.filter((r) => r[col] !== val);
    }
    for (const { col, vals } of inFilters) {
      if (table === 'stock_adjustments' && col === 'status') {
        const bad = vals.find((v) => !VALID_ADJUSTMENT_STATUSES.has(String(v)));
        if (bad !== undefined) {
          return {
            data: null,
            error: {
              code: '22P02',
              message: `invalid input value for enum adjustment_status: "${String(bad)}"`,
            },
          };
        }
      }
      const set = new Set(vals);
      rows = rows.filter((r) => set.has(r[col]));
    }
    if (orderedById) {
      rows.sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')));
    }
    if (rangeBounds) {
      rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
    }

    return { data: rows, error: null };
  };

  const chain: Record<string, unknown> = {
    select: () => chain,
    update: () => chain,
    eq: (col: string, val: unknown) => {
      eqFilters[col] = val;
      return chain;
    },
    neq: (col: string, val: unknown) => {
      neqFilters.push({ col, val });
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      inFilters.push({ col, vals });
      return chain;
    },
    is: () => chain,
    order: (col: string) => {
      if (col === 'id') orderedById = true;
      return chain;
    },
    range: (from: number, to: number) => {
      rangeBounds = [from, to];
      return chain;
    },
    limit: () => chain,
    maybeSingle: async () => resolveResult(),
    single: async () => resolveResult(),
    then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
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
      getUser: async () => ({
        data: { user: { id: USER_ID } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async (fnName: string, params: Record<string, unknown>) => {
      if (fnName !== 'post_balanced_journal_entry') {
        return { data: null, error: null };
      }

      mockState.activeRpcCount += 1;
      if (mockState.activeRpcCount > mockState.maxObservedRpcConcurrency) {
        mockState.maxObservedRpcConcurrency = mockState.activeRpcCount;
      }

      try {
        if (mockState.rpcDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, mockState.rpcDelayMs));
        }

        const dedupeKey = String(params.p_dedupe_key ?? '');
        mockState.rpcCalls.push(dedupeKey);

        if (mockState.failDedupeKeys.has(dedupeKey)) {
          return {
            data: null,
            error: {
              message: `FINANCIAL_PERIOD_CLOSED: Financial period is closed for ${dedupeKey}`,
            },
          };
        }

        return { data: `je-${mockState.rpcCalls.length}`, error: null };
      } finally {
        mockState.activeRpcCount -= 1;
      }
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

let server: Server;
let baseUrl: string;

function makeFakeJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: 'sess-phase3-1' }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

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

beforeEach(() => {
  invalidateAuthCache();
  mockState.rolePermissions = ['reports.view'];
  resetMockTables();
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('Phase 3 Finance Ledger Sync Optimization (4.4)', () => {
  it('paginates >1,000 source rows without silent truncation and posts via bounded concurrency (<=5)', async () => {
    const totalSales = 1205;
    mockState.rpcDelayMs = 2;
    mockState.tables.sales = Array.from({ length: totalSales }, (_, idx) => ({
      id: makeSaleId(idx + 1),
      invoice_number: `INV-${String(idx + 1).padStart(5, '0')}`,
      status: 'PAID',
      currency_code: 'USD',
      fx_rate_snapshot: 4100,
      total_usd: 25,
      created_at: '2026-12-01T10:00:00.000Z',
    }));
    mockState.tables.sale_payments = Array.from({ length: totalSales }, (_, idx) => ({
      id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(idx + 1).padStart(12, '0')}`,
      sale_id: makeSaleId(idx + 1),
      payment_method: 'CASH',
      amount_usd: 25,
      currency_code: 'USD',
      amount_original: 25,
    }));

    const res = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${makeFakeJwt()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      newlyPostedCount: number;
      totalPostedEntries: number;
      skippedUnbalancedCount: number;
      failedCount: number;
      failures: unknown[];
    };

    expect(json.ok).toBe(true);
    expect(json.newlyPostedCount).toBe(totalSales);
    expect(json.totalPostedEntries).toBe(totalSales);
    expect(json.skippedUnbalancedCount).toBe(0);
    expect(json.failedCount).toBe(0);
    expect(json.failures).toEqual([]);

    const salesRanges = mockState.recordedRanges.filter((r) => r.table === 'sales');
    expect(salesRanges).toEqual([
      { table: 'sales', from: 0, to: 999, orderedById: true },
      { table: 'sales', from: 1000, to: 1999, orderedById: true },
    ]);

    expect(mockState.maxObservedRpcConcurrency).toBeGreaterThan(1);
    expect(mockState.maxObservedRpcConcurrency).toBeLessThanOrEqual(5);
  });

  it('propagates Supabase query errors instead of silently returning 0 posted entries', async () => {
    mockState.failTable = 'purchase_receipts';

    const res = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${makeFakeJwt()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(500);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.ok).toBe(false);
    expect(json.error.code).toBe('INTERNAL_ERROR');
  });

  it('tracks skippedUnbalancedCount, failedCount, and failure details while skipping NO_FINANCIAL_POSTING cleanly', async () => {
    const validSaleId = makeSaleId(1);
    const unbalancedSaleId = makeSaleId(2);
    const closedPeriodSaleId = makeSaleId(3);
    const noPostAdjId = 'cccccccc-cccc-4ccc-8ccc-000000000001';

    mockState.tables.sales = [
      {
        id: validSaleId,
        invoice_number: 'INV-VALID-1',
        status: 'PAID',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        total_usd: 40,
        created_at: '2026-12-01T10:00:00.000Z',
      },
      {
        id: unbalancedSaleId,
        invoice_number: 'INV-UNBAL-2',
        status: 'PAID',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        total_usd: 0,
        created_at: '2026-12-01T10:05:00.000Z',
      },
      {
        id: closedPeriodSaleId,
        invoice_number: 'INV-CLOSED-3',
        status: 'PAID',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        total_usd: 55,
        created_at: '2026-11-15T10:00:00.000Z',
      },
    ];
    mockState.tables.sale_payments = [
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001',
        sale_id: validSaleId,
        payment_method: 'CASH',
        amount_usd: 40,
        currency_code: 'USD',
        amount_original: 40,
      },
      {
        // Overpaid payment vs total_usd causes debit 25 != credit 10 (unbalanced)
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002',
        sale_id: unbalancedSaleId,
        payment_method: 'CASH',
        amount_usd: 25,
        currency_code: 'USD',
        amount_original: 25,
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003',
        sale_id: closedPeriodSaleId,
        payment_method: 'QR',
        amount_usd: 55,
        currency_code: 'USD',
        amount_original: 55,
      },
    ];
    mockState.tables.stock_adjustments = [
      {
        id: noPostAdjId,
        adjustment_number: 'ADJ-NOPOST-1',
        adjustment_kind: 'CYCLE_COUNT',
        status: 'APPROVED',
        fx_rate_snapshot: 4100,
        posted_at: '2026-12-01T12:00:00.000Z',
        created_at: '2026-12-01T12:00:00.000Z',
      },
    ];
    mockState.tables.stock_adjustment_items = [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-000000000001',
        adjustment_id: noPostAdjId,
        quantity_delta_pcs: 1,
        unit_cost_usd_snapshot: 5,
        line_total_usd: 5,
        financial_treatment: 'NO_FINANCIAL_POSTING',
      },
    ];

    mockState.failDedupeKeys.add(`SALE:${closedPeriodSaleId}`);

    const res = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${makeFakeJwt()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      newlyPostedCount: number;
      totalPostedEntries: number;
      skippedUnbalancedCount: number;
      failedCount: number;
      failures: Array<{
        dedupeKey: string;
        sourceType: string;
        referenceNumber: string;
        reason: string;
        kind: 'UNBALANCED' | 'RPC_ERROR';
      }>;
    };

    expect(json.ok).toBe(true);
    expect(json.newlyPostedCount).toBe(1);
    expect(json.totalPostedEntries).toBe(1);
    expect(json.skippedUnbalancedCount).toBe(1);
    expect(json.failedCount).toBe(1);
    expect(json.failures).toHaveLength(2);
    expect(json.failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dedupeKey: `SALE:${unbalancedSaleId}`,
          sourceType: 'SALE',
          referenceNumber: 'INV-UNBAL-2',
          kind: 'UNBALANCED',
        }),
        expect.objectContaining({
          dedupeKey: `SALE:${closedPeriodSaleId}`,
          sourceType: 'SALE',
          referenceNumber: 'INV-CLOSED-3',
          kind: 'RPC_ERROR',
          reason: expect.stringContaining('FINANCIAL_PERIOD_CLOSED'),
        }),
      ]),
    );
  });

  it('syncs APPROVED stock adjustments without querying invalid enum values', async () => {
    const adjId = 'cccccccc-cccc-4ccc-8ccc-000000000099';
    mockState.tables.stock_adjustments = [
      {
        id: adjId,
        adjustment_number: 'ADJ-OPEN-99',
        adjustment_kind: 'OPENING_STOCK',
        status: 'APPROVED',
        fx_rate_snapshot: 4100,
        posted_at: '2026-12-05T09:00:00.000Z',
        created_at: '2026-12-05T09:00:00.000Z',
      },
    ];
    mockState.tables.stock_adjustment_items = [
      {
        id: 'dddddddd-dddd-4ddd-8ddd-000000000099',
        adjustment_id: adjId,
        quantity_delta_pcs: 4,
        unit_cost_usd_snapshot: 12.5,
        line_total_usd: 50,
        financial_treatment: 'INVENTORY_ADJUSTMENT',
      },
    ];

    const res = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${makeFakeJwt()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      newlyPostedCount: number;
      failedCount: number;
    };
    expect(json.ok).toBe(true);
    expect(json.newlyPostedCount).toBe(1);
    expect(json.failedCount).toBe(0);
    expect(mockState.rpcCalls).toContain(`STOCK_ADJUSTMENT:${adjId}`);
  });

  it('backfills missing 5010 COGS journal entries for already-synced sales without duplicating existing 5010 postings', async () => {
    const missingCogsSaleId = makeSaleId(10);
    const alreadyHasCogsSaleId = makeSaleId(11);

    mockState.tables.journal_entries = [
      {
        id: 'je-existing-missing-cogs',
        dedupe_key: `SALE:${missingCogsSaleId}`,
      },
      {
        id: 'je-existing-has-cogs',
        dedupe_key: `SALE:${alreadyHasCogsSaleId}`,
      },
    ];
    mockState.tables.journal_lines = [
      {
        id: 'jl-existing-5010',
        journal_entry_id: 'je-existing-has-cogs',
        account_code: '5010',
      },
    ];
    mockState.tables.sales = [
      {
        id: missingCogsSaleId,
        invoice_number: 'INV-00010',
        status: 'COMPLETED',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        total_usd: 30,
        created_at: '2026-12-06T10:00:00.000Z',
      },
      {
        id: alreadyHasCogsSaleId,
        invoice_number: 'INV-00011',
        status: 'COMPLETED',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        total_usd: 20,
        created_at: '2026-12-06T11:00:00.000Z',
      },
    ];
    mockState.tables.sale_items = [
      {
        id: 'si-10',
        sale_id: missingCogsSaleId,
        quantity_pcs: 2,
        cost_wac_usd_snapshot: 8.5,
        returned_qty_pcs: 0,
      },
      {
        id: 'si-11',
        sale_id: alreadyHasCogsSaleId,
        quantity_pcs: 1,
        cost_wac_usd_snapshot: 7,
        returned_qty_pcs: 0,
      },
    ];

    const res = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${makeFakeJwt()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      newlyPostedCount: number;
      failedCount: number;
    };
    expect(json.ok).toBe(true);
    expect(json.newlyPostedCount).toBe(1);
    expect(json.failedCount).toBe(0);
    expect(mockState.rpcCalls).toEqual([`SALE_COGS_BACKFILL:${missingCogsSaleId}`]);
  });

  it('continues enforcing reports.view RBAC guard on /api/ledger/sync-postings', async () => {
    mockState.rolePermissions = ['pos.access'];

    const res = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${makeFakeJwt()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });

    expect(res.status).toBe(403);
  });
});
