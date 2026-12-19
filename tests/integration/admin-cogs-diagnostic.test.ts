import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

const mockState = vi.hoisted(() => ({
  userId: '11111111-1111-4111-8111-111111111111',
  roleKey: 'admin',
  rolePermissions: ['settings.manage', 'reports.view'] as string[],
  saleItems: [] as Array<Record<string, unknown>>,
  variantWacHistory: [] as Array<Record<string, unknown>>,
  stockMovements: [] as Array<Record<string, unknown>>,
  inventoryBalances: [] as Array<Record<string, unknown>>,
  journalEntries: [] as Array<Record<string, unknown>>,
  journalLines: [] as Array<Record<string, unknown>>,
  financialPeriods: [] as Array<Record<string, unknown>>,
}));

function matchesFilter(row: Record<string, unknown>, col: string, val: unknown): boolean {
  if (col === 'status' || col === 'account_code' || col === 'stock_condition' || col === 'cost_wac_usd_snapshot') {
    return row[col] === val;
  }
  return row[col] === val;
}

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let rangeBounds: [number, number] | null = null;

  const getRows = (): Array<Record<string, unknown>> => {
    switch (table) {
      case 'sale_items':
        return mockState.saleItems;
      case 'variant_wac_history':
        return mockState.variantWacHistory;
      case 'stock_movements':
        return mockState.stockMovements;
      case 'inventory_balances':
        return mockState.inventoryBalances;
      case 'journal_entries':
        return mockState.journalEntries;
      case 'journal_lines':
        return mockState.journalLines;
      case 'financial_periods':
        return mockState.financialPeriods;
      default:
        return [];
    }
  };

  const execute = async () => {
    let rows = getRows().filter((r) => filters.every((fn) => fn(r)));
    if (rangeBounds) {
      rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
    }
    return { data: rows, error: null };
  };

  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      filters.push((r) => matchesFilter(r, col, val));
      return builder;
    },
    gt: (col: string, val: number) => {
      filters.push((r) => Number(r[col] ?? 0) > val);
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return builder;
    },
    order: () => builder,
    range: (from: number, to: number) => {
      rangeBounds = [from, to];
      return builder;
    },
    then: (resolve: (value: unknown) => void, reject?: (err: unknown) => void) =>
      execute().then(resolve, reject),
  };
  return builder;
}

vi.mock('@/src/lib/supabase/server', () => ({
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
    missingServerVars: [],
  }),
  createServerSupabaseClient: () => ({}),
  createServerAnonSupabaseClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: mockState.userId, email: 'admin@retailpro.local' } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => {
      if (table === 'user_profiles') {
        const profileData = {
          id: mockState.userId,
          email: 'admin@retailpro.local',
          username: 'admin',
          full_name_en: 'Admin',
          full_name_km: 'អ្នកគ្រប់គ្រង',
          is_active: true,
          auth_epoch: 1,
          last_active_at: new Date().toISOString(),
          preferred_language: 'en',
          preferred_currency: 'USD',
          roles: {
            role_key: mockState.roleKey,
            role_permissions: mockState.rolePermissions.map((k) => ({
              permissions: { permission_key: k },
            })),
          },
          user_permission_overrides: [],
        };
        const b: Record<string, unknown> = {
          select: () => b,
          update: () => b,
          eq: () => b,
          is: () => b,
          limit: () => b,
          single: async () => ({ data: profileData, error: null }),
          maybeSingle: async () => ({ data: profileData, error: null }),
          then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
        };
        return b;
      }
      if (table === 'user_sessions') {
        const b: Record<string, unknown> = {
          select: () => b,
          update: () => b,
          eq: () => b,
          is: () => b,
          maybeSingle: async () => ({ data: { id: 'sess-1', revoked_at: null, is_revoked: false }, error: null }),
          then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
        };
        return b;
      }
      return createQueryBuilder(table);
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

let server: Server;
let baseUrl = '';

function makeFakeJwt(): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub: mockState.userId, session_id: 's1' })).toString('base64url');
  return `${h}.${p}.sig`;
}

describe('GET /api/admin/cogs-backfill-diagnostic (Read-Only COGS Consistency Diagnostic)', () => {
  beforeAll(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage', 'reports.view'];
    mockState.saleItems = [];
    mockState.variantWacHistory = [];
    mockState.stockMovements = [];
    mockState.inventoryBalances = [];
    mockState.journalEntries = [];
    mockState.journalLines = [];
    mockState.financialPeriods = [];
    invalidateAuthCache();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects non-admin users without settings.manage permission (403)', async () => {
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'reports.view'];
    invalidateAuthCache();

    const res = await fetch(`${baseUrl}/api/admin/cogs-backfill-diagnostic`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(res.status).toBe(403);
  });

  it('computes would-assign COGS, detects mixed-item skip & closed period divergence risks, and reads cleanly without mutations', async () => {
    const saleOpenId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const saleClosedId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const varA = 'cccccccc-3333-4333-8333-333333333333';
    const varB = 'dddddddd-4444-4444-8444-444444444444';

    mockState.saleItems = [
      {
        id: 'si-1',
        sale_id: saleOpenId,
        variant_id: varA,
        location_id: 'loc-1',
        sku_snapshot: 'SKU-A',
        product_name_en_snapshot: 'Bag A',
        quantity_pcs: 2,
        cost_wac_usd_snapshot: 0,
        sales: {
          id: saleOpenId,
          invoice_number: 'INV-2026-0001',
          status: 'COMPLETED',
          created_at: '2026-12-05T10:00:00Z',
        },
        product_variants: { id: varA, sku: 'SKU-A', current_wac_usd: 0 },
      },
      {
        id: 'si-2',
        sale_id: saleClosedId,
        variant_id: varB,
        location_id: 'loc-1',
        sku_snapshot: 'SKU-B',
        product_name_en_snapshot: 'Bag B',
        quantity_pcs: 3,
        cost_wac_usd_snapshot: 0,
        sales: {
          id: saleClosedId,
          invoice_number: 'INV-2026-0002',
          status: 'COD',
          created_at: '2026-11-15T10:00:00Z',
        },
        product_variants: { id: varB, sku: 'SKU-B', current_wac_usd: 10 },
      },
    ];

    mockState.stockMovements = [
      {
        variant_id: varA,
        movement_type: 'OPENING_STOCK',
        stock_condition: 'AVAILABLE',
        unit_cost_usd_snapshot: 12.5,
        created_at: '2026-12-01T08:00:00Z',
      },
    ];

    // saleOpenId already has a partial 5010 line from another item -> sync-postings would skip backfill!
    mockState.journalEntries = [
      {
        id: 'je-1',
        dedupe_key: `SALE:${saleOpenId}`,
        entry_date: '2026-12-05',
        reference_number: 'INV-2026-0001',
      },
    ];
    mockState.journalLines = [
      {
        journal_entry_id: 'je-1',
        account_code: '5010',
        debit_usd: 15,
        credit_usd: 0,
      },
    ];
    mockState.financialPeriods = [
      {
        id: 'fp-nov',
        start_date: '2026-11-01',
        end_date: '2026-11-30',
        status: 'CLOSED',
      },
    ];

    const res = await fetch(`${baseUrl}/api/admin/cogs-backfill-diagnostic?page=1&pageSize=10`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      readOnly: boolean;
      summary: {
        totalZeroCostItems: number;
        backfillableItemsCount: number;
        affectedSalesCount: number;
        totalBackfilledCogsUsd: number;
        postedLedgerCogsForAffectedSalesUsd: number;
        netUnpostedLedgerGapUsd: number;
        mixedItemRiskSalesCount: number;
        closedPeriodRiskSalesCount: number;
        divergencePossible: boolean;
      };
      rows: Array<{
        saleId: string;
        wouldAssignUnitCostUsd: number;
        wouldAssignCogsUsd: number;
        hasSaleJournal: boolean;
        postedLedgerCogsUsdForSale: number;
        ledgerBackfillRisk: string;
      }>;
    };

    expect(body.ok).toBe(true);
    expect(body.readOnly).toBe(true);
    expect(body.summary.totalZeroCostItems).toBe(2);
    expect(body.summary.backfillableItemsCount).toBe(2);
    expect(body.summary.affectedSalesCount).toBe(2);
    // 2 * 12.50 + 3 * 10.00 = 55.00
    expect(body.summary.totalBackfilledCogsUsd).toBe(55);
    expect(body.summary.postedLedgerCogsForAffectedSalesUsd).toBe(15);
    expect(body.summary.netUnpostedLedgerGapUsd).toBe(40);
    expect(body.summary.mixedItemRiskSalesCount).toBe(1);
    expect(body.summary.closedPeriodRiskSalesCount).toBe(1);
    expect(body.summary.divergencePossible).toBe(true);

    const row1 = body.rows.find((r) => r.saleId === saleOpenId);
    const row2 = body.rows.find((r) => r.saleId === saleClosedId);
    expect(row1?.wouldAssignUnitCostUsd).toBe(12.5);
    expect(row1?.wouldAssignCogsUsd).toBe(25);
    expect(row1?.hasSaleJournal).toBe(true);
    expect(row1?.postedLedgerCogsUsdForSale).toBe(15);
    expect(row1?.ledgerBackfillRisk).toBe('MIXED_ITEM_SKIPPED_BY_SYNC');
    expect(row2?.wouldAssignUnitCostUsd).toBe(10);
    expect(row2?.wouldAssignCogsUsd).toBe(30);
    expect(row2?.ledgerBackfillRisk).toBe('CLOSED_PERIOD');
  });
});
