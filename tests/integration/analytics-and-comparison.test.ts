import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { USER_ID, ROLE_ID, SESSION_ID, mockState } = vi.hoisted(() => ({
  USER_ID: '11111111-1111-4111-8111-111111111111',
  ROLE_ID: '22222222-2222-4222-8222-222222222222',
  SESSION_ID: '66666666-6666-4666-8666-666666666666',
  mockState: {
    permissions: ['reports.view', 'reports.export'] as string[],
    tables: {} as Record<string, Array<Record<string, unknown>>>,
  },
}));

function resetMockDb() {
  mockState.permissions = ['reports.view', 'reports.export'];
  mockState.tables = {
    products: [
      {
        id: 'p1',
        sku: 'SKU-001',
        name_en: 'T-Shirt',
        name_km: 'អាវយឺត',
        category_id: 'c1',
      },
    ],
    product_variants: [
      { id: 'v1', product_id: 'p1', sku: 'SKU-001-BLK-M', color_id: 'col1', size_id: 'sz1' },
      { id: 'v2', product_id: 'p1', sku: 'SKU-001-WHT-L', color_id: 'col2', size_id: 'sz2' },
    ],
    categories: [{ id: 'c1', name_en: 'Apparel', name_km: 'សម្លៀកបំពាក់' }],
    customers: [
      {
        id: 'cust1',
        customer_code: 'C001',
        name_en: 'Sokha',
        name_km: 'សុខា',
        phone: '012345678',
        credit_limit_usd: 500,
        outstanding_balance_usd: 45,
      },
    ],
    suppliers: [
      {
        id: 'sup1',
        code: 'S001',
        name_en: 'Phnom Penh Supply',
        name_km: 'ផ្គត់ផ្គង់ភ្នំពេញ',
        phone: '099888777',
        payment_terms_days: 30,
      },
    ],
    user_profiles: [
      {
        id: USER_ID,
        username: 'finance_mgr',
        email: 'finance@retailpro.test',
        full_name_en: 'Finance Manager',
        full_name_km: 'ប្រធានគណនេយ្យ',
        role_id: ROLE_ID,
        is_active: true,
        preferred_locale: 'km',
        preferred_theme: 'light',
      },
    ],
    sales: [
      {
        id: 'sale-2026-jan',
        invoice_number: 'INV-2026-001',
        status: 'COMPLETED',
        total_usd: 500,
        total_khr: 0,
        paid_usd: 500,
        written_off_usd: 0,
        outstanding_usd: 0,
        currency_code: 'USD',
        customer_id: 'cust1',
        seller_id: USER_ID,
        seller_name_snapshot: 'Finance Manager',
        created_at: '2026-01-12T08:00:00.000Z',
      },
      {
        id: 'sale-2026-mar',
        invoice_number: 'INV-2026-002',
        status: 'PARTIAL_PAID',
        total_usd: 700,
        total_khr: 0,
        paid_usd: 655,
        written_off_usd: 0,
        outstanding_usd: 45,
        currency_code: 'USD',
        customer_id: 'cust1',
        seller_id: USER_ID,
        seller_name_snapshot: 'Finance Manager',
        created_at: '2026-03-01T18:30:00.000Z', // 2026-03-02 UTC+7
      },
      {
        id: 'sale-2025-jan',
        invoice_number: 'INV-2025-001',
        status: 'COMPLETED',
        total_usd: 800,
        total_khr: 0,
        paid_usd: 800,
        written_off_usd: 0,
        outstanding_usd: 0,
        currency_code: 'USD',
        customer_id: 'cust1',
        seller_id: USER_ID,
        seller_name_snapshot: 'Finance Manager',
        created_at: '2025-01-15T08:00:00.000Z',
      },
    ],
    sale_items: [
      { sale_id: 'sale-2026-jan', variant_id: 'v1', quantity_pcs: 10, returned_qty_pcs: 0, line_total_usd: 500, cost_wac_usd_snapshot: 20 },
      { sale_id: 'sale-2026-mar', variant_id: 'v1', quantity_pcs: 10, returned_qty_pcs: 0, line_total_usd: 700, cost_wac_usd_snapshot: 25 },
      { sale_id: 'sale-2025-jan', variant_id: 'v1', quantity_pcs: 20, returned_qty_pcs: 0, line_total_usd: 800, cost_wac_usd_snapshot: 20 },
    ],
    sales_returns: [],
    sales_return_items: [],
    post_receipt_cost_adjustments: [],
    expenses: [
      {
        id: 'exp-2026-01',
        expense_number: 'EXP-001',
        category_id: 'ec1',
        title_en: 'Rent Jan',
        title_km: 'ថ្លៃជួល មករា',
        expense_date: '2026-01-20',
        vendor_name: 'Landlord',
        requested_by: USER_ID,
        status: 'PAID',
        amount_usd: 150,
        paid_usd: 150,
        outstanding_usd: 0,
      },
      {
        id: 'exp-2025-01',
        expense_number: 'EXP-25-001',
        category_id: 'ec1',
        title_en: 'Rent Jan 2025',
        title_km: 'ថ្លៃជួល មករា ២០២៥',
        expense_date: '2025-01-20',
        vendor_name: 'Landlord',
        requested_by: USER_ID,
        status: 'PAID',
        amount_usd: 100,
        paid_usd: 100,
        outstanding_usd: 0,
      },
    ],
    journal_lines: [],
    inventory_balances: [
      {
        id: 'ib1',
        variant_id: 'v1',
        location_id: 'loc1',
        stock_condition: 'AVAILABLE',
        quantity_pcs: 10,
        wac_usd_snapshot: 20,
        updated_at: '2026-03-01T00:00:00Z',
      },
      {
        id: 'ib2',
        variant_id: 'v2',
        location_id: 'loc1',
        stock_condition: 'AVAILABLE',
        quantity_pcs: 50,
        wac_usd_snapshot: 30,
        updated_at: '2026-03-01T00:00:00Z',
      },
    ],
    warehouse_locations: [{ id: 'loc1', location_code: 'WH-MAIN-A1' }],
    system_settings: [{ id: 1, courier_variance_writeoff_account_code: '6030' }],
    audit_logs: [],
  };
}

function createQueryChain(table: string) {
  let isSingle = false;
  let rangeBounds: [number, number] | null = null;
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];

  const getAttr = (row: Record<string, unknown>, col: string): unknown => {
    if (col === 'journal_entries.entry_date') {
      const je = row.journal_entries as { entry_date?: string } | undefined;
      return je?.entry_date;
    }
    return row[col];
  };

  const resolve = () => {
    if (table === 'user_sessions') {
      return {
        data: { id: SESSION_ID, revoked_at: null, last_active_at: new Date().toISOString() },
        error: null,
      };
    }
    if (table === 'user_profiles' && isSingle) {
      return {
        data: {
          ...(mockState.tables.user_profiles?.[0] ?? {}),
          roles: { role_key: 'admin', name_en: 'Admin', name_km: 'អ្នកគ្រប់គ្រង' },
        },
        error: null,
      };
    }
    if (table === 'role_permissions') {
      return {
        data: mockState.permissions.map((permission_key) => ({
          permissions: { permission_key },
        })),
        error: null,
      };
    }
    if (table === 'user_permission_overrides') {
      return { data: [], error: null };
    }

    const base = [...(mockState.tables[table] ?? [])];
    const filtered = base.filter((row) => filters.every((fn) => fn(row)));
    if (isSingle) {
      return { data: filtered[0] ?? null, error: null };
    }
    const sliced = rangeBounds ? filtered.slice(rangeBounds[0], rangeBounds[1] + 1) : filtered;
    return { data: sliced, error: null };
  };

  const chain: Record<string, unknown> = {
    select: () => chain,
    insert: () => chain,
    update: () => chain,
    delete: () => chain,
    eq: (col: string, val: unknown) => {
      filters.push((r) => getAttr(r, col) === val);
      return chain;
    },
    is: () => chain,
    neq: (col: string, val: unknown) => {
      filters.push((r) => getAttr(r, col) !== val);
      return chain;
    },
    gt: (col: string, val: number) => {
      filters.push((r) => Number(getAttr(r, col) ?? 0) > val);
      return chain;
    },
    gte: (col: string, val: string) => {
      filters.push((r) => String(getAttr(r, col) ?? '') >= val);
      return chain;
    },
    lte: (col: string, val: string) => {
      filters.push((r) => String(getAttr(r, col) ?? '') <= val);
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      const set = new Set(vals);
      filters.push((r) => set.has(getAttr(r, col)));
      return chain;
    },
    or: () => chain,
    order: () => chain,
    limit: () => chain,
    range: (from: number, to: number) => {
      rangeBounds = [from, to];
      return chain;
    },
    maybeSingle: () => {
      isSingle = true;
      return Promise.resolve(resolve());
    },
    single: () => {
      isSingle = true;
      return Promise.resolve(resolve());
    },
    then: (
      onFulfilled?: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve(resolve()).then(onFulfilled, onRejected),
  };

  return chain;
}

vi.mock('@/src/lib/supabase/server', () => ({
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
  }),
  createServerAdminSupabaseClient: vi.fn(() => ({
    from: (table: string) => createQueryChain(table),
    rpc: vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'Could not find the function' },
    }),
  })),
  createServerAnonSupabaseClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: {
            id: USER_ID,
            email: 'finance@retailpro.test',
          },
        },
        error: null,
      }),
    },
  })),
}));

import { createApp } from '@/server';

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

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

beforeEach(() => {
  resetMockDb();
});

describe('Trend Charts & Period Comparison APIs', () => {
  it('enforces auth & RBAC on /api/finance/profit-loss/analytics', async () => {
    const unauth = await fetch(`${baseUrl}/api/finance/profit-loss/analytics`);
    expect(unauth.status).toBe(401);

    mockState.permissions = [];
    const forbidden = await fetch(`${baseUrl}/api/finance/profit-loss/analytics`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(forbidden.status).toBe(403);
  });

  it('returns monthly P&L trend series, deltas, and comparative statement matching period totals', async () => {
    const res = await fetch(
      `${baseUrl}/api/finance/profit-loss/analytics?granularity=monthly&from=2026-01-01&to=2026-12-31&compareMode=previous_period`,
      { headers: { Authorization: 'Bearer tok', 'x-locale': 'km' } },
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      granularity: string;
      period: { from: string; to: string };
      comparePeriod: { from: string; to: string } | null;
      currentSummary: { netRevenueUsd: number; totalCogsUsd: number; operatingExpensesUsd: number; netProfitUsd: number };
      previousSummary: { netRevenueUsd: number; totalCogsUsd: number; operatingExpensesUsd: number; netProfitUsd: number };
      deltas: { netRevenueUsd: { delta: number; deltaPct: number | null } };
      series: Array<{ bucketKey: string; netRevenueUsd: number; cogsUsd: number; previous?: { netRevenueUsd: number } | null }>;
      comparisonRows: Array<{ metricKey: string; currentValue: number; previousValue: number; deltaValue: number }>;
    };

    expect(json.ok).toBe(true);
    expect(json.granularity).toBe('monthly');
    expect(json.period).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(json.comparePeriod).toEqual({ from: '2025-01-01', to: '2025-12-31' });
    expect(json.series).toHaveLength(12);

    // Jan 2026: rev=500, cogs=200, exp=150, net=150 | Jan 2025: rev=800, cogs=400, exp=100, net=300
    expect(json.series[0]?.bucketKey).toBe('2026-01');
    expect(json.series[0]?.netRevenueUsd).toBe(500);
    expect(json.series[0]?.cogsUsd).toBe(200);
    expect(json.series[0]?.previous?.netRevenueUsd).toBe(800);

    // Mar 2026 (2026-03-01T18:30Z -> Mar 02 UTC+7): rev=700, cogs=250
    expect(json.series[2]?.bucketKey).toBe('2026-03');
    expect(json.series[2]?.netRevenueUsd).toBe(700);
    expect(json.series[2]?.cogsUsd).toBe(250);

    expect(json.currentSummary.netRevenueUsd).toBe(1200);
    expect(json.currentSummary.totalCogsUsd).toBe(450);
    expect(json.currentSummary.operatingExpensesUsd).toBe(150);
    expect(json.currentSummary.netProfitUsd).toBe(600);

    expect(json.previousSummary.netRevenueUsd).toBe(800);
    expect(json.deltas.netRevenueUsd.delta).toBe(400);
    expect(json.deltas.netRevenueUsd.deltaPct).toBe(50);

    const netProfitComp = json.comparisonRows.find((r) => r.metricKey === 'netProfitUsd');
    expect(netProfitComp?.deltaValue).toBe(300); // 600 - 300
  });

  it('adds Daily/Monthly/Yearly trend & comparison analytics to /api/reports/sales and ranking to /api/reports/stock', async () => {
    const salesRes = await fetch(
      `${baseUrl}/api/reports/sales?granularity=daily&from=2026-03-01&to=2026-03-03&compareMode=previous_period`,
      { headers: { Authorization: 'Bearer tok', 'x-locale': 'en' } },
    );
    expect(salesRes.status).toBe(200);
    const salesJson = (await salesRes.json()) as {
      ok: boolean;
      report: {
        analytics: {
          chartKind: string;
          series: Array<{ bucketKey: string; primaryUsd: number; secondaryUsd?: number; tertiaryUsd?: number }>;
          comparisonRows: Array<{ metricKey: string; currentValue: number }>;
        };
      };
    };

    expect(salesJson.report.analytics.chartKind).toBe('trend');
    expect(salesJson.report.analytics.series.map((b) => b.bucketKey)).toEqual([
      '2026-03-01',
      '2026-03-02',
      '2026-03-03',
    ]);
    // UTC+7 shift lands 2026-03-01T18:30Z on 2026-03-02
    expect(salesJson.report.analytics.series[1]?.primaryUsd).toBe(700);
    expect(salesJson.report.analytics.series[1]?.secondaryUsd).toBe(250);
    expect(salesJson.report.analytics.series[1]?.tertiaryUsd).toBe(450);
    expect(salesJson.report.analytics.comparisonRows.length).toBeGreaterThan(0);

    const stockRes = await fetch(`${baseUrl}/api/reports/stock`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(stockRes.status).toBe(200);
    const stockJson = (await stockRes.json()) as {
      report: { analytics: { chartKind: string; ranking: Array<{ key: string; valueUsd: number }> } };
    };
    expect(stockJson.report.analytics.chartKind).toBe('ranking');
    expect(stockJson.report.analytics.ranking[0]?.key).toBe('SKU-001-WHT-L');
    expect(stockJson.report.analytics.ranking[0]?.valueUsd).toBe(1500); // 50 * 30
  });

  it('exports XLSX report including Trend Series and Period Comparison sheets', async () => {
    const res = await fetch(
      `${baseUrl}/api/reports/sales/export?format=xlsx&granularity=monthly&from=2026-01-01&to=2026-12-31&compareMode=previous_period`,
      { headers: { Authorization: 'Bearer tok', 'x-locale': 'en' } },
    );
    expect(res.status).toBe(200);
    const arrBuf = await res.arrayBuffer();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(Buffer.from(arrBuf) as unknown as Parameters<typeof wb.xlsx.load>[0]);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Sales Report',
      'Trend Series',
      'Period Comparison',
    ]);
  });
});
