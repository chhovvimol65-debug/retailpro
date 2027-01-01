import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { USER_ID, OTHER_USER_ID, ROLE_ID, SESSION_ID, LOCATION_ID, mockState } = vi.hoisted(() => ({
  USER_ID: '11111111-1111-4111-8111-111111111111',
  OTHER_USER_ID: '11111111-1111-4111-8111-111111111112',
  ROLE_ID: '22222222-2222-4222-8222-222222222222',
  SESSION_ID: '66666666-6666-4666-8666-666666666666',
  LOCATION_ID: '33333333-3333-4333-8333-333333333333',
  mockState: {
    permissions: ['reports.view', 'reports.export', 'pos.access', 'sales.void'] as string[],
    tables: {} as Record<string, Array<Record<string, unknown>>>,
  },
}));

const SALE_ID_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const CUST_ID_1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const SUP_ID_1 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const VARIANT_ID_1 = '56565656-5656-4565-8565-565656565651';
const PRODUCT_ID_1 = '57575757-5757-4575-8575-575757575751';
const REG_ID_1 = '71717171-7171-4717-8717-717171717171';
const CASH_SESS_OWN = '72727272-7272-4727-8727-727272727271';
const CASH_SESS_OTHER = '72727272-7272-4727-8727-727272727272';

function resetMockDb() {
  mockState.permissions = ['reports.view', 'reports.export', 'pos.access', 'sales.void'];
  mockState.tables = {
    user_profiles: [
      {
        id: USER_ID,
        username: 'chief_accountant',
        email: 'acct@retailpro.test',
        full_name_en: 'Chief Accountant',
        full_name_km: 'ប្រធានគណនេយ្យ',
        role_id: ROLE_ID,
        is_active: true,
        preferred_locale: 'km',
        preferred_theme: 'light',
      },
      {
        id: OTHER_USER_ID,
        username: 'cashier_two',
        email: 'cashier2@retailpro.test',
        full_name_en: 'Cashier Two',
        full_name_km: 'អ្នកគិតលុយទី២',
        role_id: ROLE_ID,
        is_active: true,
      },
    ],
    system_settings: [
      {
        id: 1,
        store_name_en: 'RetailPro Bags Store',
        store_name_km: 'ហាងកាបូប RetailPro',
        store_phone: '012 999 888',
        store_address_en: 'Phnom Penh',
        store_address_km: 'ភ្នំពេញ',
        receipt_paper_width_mm: 80,
        default_warehouse_id: LOCATION_ID,
        default_fx_rate_usd_to_khr: 4100,
        courier_variance_writeoff_account_code: '6030',
        self_approval_threshold_usd: null,
      },
    ],
    warehouses: [{ id: LOCATION_ID, code: 'WH-MAIN', name_en: 'Main Warehouse', name_km: 'ឃ្លាំងមេ' }],
    warehouse_locations: [{ id: LOCATION_ID, location_code: 'WH-MAIN-A1' }],
    categories: [{ id: 'cat-1', name_en: 'Backpacks', name_km: 'កាបូបស្ពាយ' }],
    products: [{ id: PRODUCT_ID_1, sku: 'SKU-01', name_en: 'Canvas Bag', name_km: 'កាបូបក្រណាត់', category_id: 'cat-1' }],
    product_variants: [{ id: VARIANT_ID_1, product_id: PRODUCT_ID_1, sku: 'SKU-01-BLK' }],
    customers: [
      {
        id: CUST_ID_1,
        customer_code: 'CUST-001',
        name_en: 'Dara',
        name_km: 'តារា',
        phone: '011223344',
        credit_limit_usd: 500,
        outstanding_balance_usd: 150,
      },
    ],
    suppliers: [
      {
        id: SUP_ID_1,
        code: 'SUP-001',
        name_en: 'PP Supply',
        name_km: 'ផ្គត់ផ្គង់ភ្នំពេញ',
        phone: '012334455',
        payment_terms_days: 30,
      },
    ],
    payment_methods: [
      { id: 'pm-cash', code: 'CASH', name_en: 'Cash', name_km: 'សាច់ប្រាក់', ledger_account_code: '1010', is_active: true, affects_cash_session: true },
      { id: 'pm-aba', code: 'ABA', name_en: 'ABA KHQR', name_km: 'ABA QR', ledger_account_code: '1020', is_active: true, affects_cash_session: false },
      { id: 'pm-cod', code: 'COD_VIA_COURIER', name_en: 'COD', name_km: 'COD', ledger_account_code: '1030', is_active: true, affects_cash_session: false },
    ],
    ledger_accounts: [
      { id: 'la-1010', code: '1010', name_en: 'Cash on Hand', name_km: 'សាច់ប្រាក់', account_type: 'ASSET', normal_balance: 'DEBIT', is_active: true },
      { id: 'la-1020', code: '1020', name_en: 'Bank / QR', name_km: 'ធនាគារ', account_type: 'ASSET', normal_balance: 'DEBIT', is_active: true },
      { id: 'la-1030', code: '1030', name_en: 'Courier COD Clearing', name_km: 'គណនី COD', account_type: 'ASSET', normal_balance: 'DEBIT', is_active: true },
      { id: 'la-1100', code: '1100', name_en: 'Accounts Receivable', name_km: 'បំណុលត្រូវទទួល', account_type: 'ASSET', normal_balance: 'DEBIT', is_active: true },
      { id: 'la-1200', code: '1200', name_en: 'Inventory Asset', name_km: 'សន្និធិទំនិញ', account_type: 'ASSET', normal_balance: 'DEBIT', is_active: true },
      { id: 'la-2010', code: '2010', name_en: 'Accounts Payable', name_km: 'បំណុលត្រូវសង', account_type: 'LIABILITY', normal_balance: 'CREDIT', is_active: true },
      { id: 'la-3010', code: '3010', name_en: 'Opening Equity', name_km: 'ដើមទុន', account_type: 'EQUITY', normal_balance: 'CREDIT', is_active: true },
      { id: 'la-4010', code: '4010', name_en: 'Sales Revenue', name_km: 'ចំណូលលក់', account_type: 'REVENUE', normal_balance: 'CREDIT', is_active: true },
      { id: 'la-5010', code: '5010', name_en: 'COGS', name_km: 'ថ្លៃដើមទំនិញលក់', account_type: 'COGS', normal_balance: 'DEBIT', is_active: true },
    ],
    inventory_balances: [
      { id: 'ib-avail', variant_id: VARIANT_ID_1, location_id: LOCATION_ID, stock_condition: 'AVAILABLE', quantity_pcs: 10, wac_usd_snapshot: 40, updated_at: '2026-05-01T10:00:00Z' },
    ],
    stock_movements: [],
    cash_registers: [
      { id: REG_ID_1, code: 'REG-01', name_en: 'Main Counter', name_km: 'បញ្ជរមេ' },
    ],
    cash_sessions: [
      {
        id: CASH_SESS_OWN,
        session_number: 'CS-2026-001',
        register_id: REG_ID_1,
        status: 'OPEN',
        opened_by: USER_ID,
        opened_at: '2026-05-02T01:00:00Z',
        opening_usd: 100,
        opening_khr: 400000,
        cash_in_usd: 350,
        cash_in_khr: 0,
        cash_out_usd: 0,
        cash_out_khr: 0,
        expected_usd: 450,
        expected_khr: 400000,
        actual_usd: null,
        actual_khr: null,
        difference_usd: null,
        difference_khr: null,
        closed_by: null,
        closed_at: null,
        closing_notes: null,
        reviewed_by: null,
        reviewed_at: null,
        review_notes: null,
      },
      {
        id: CASH_SESS_OTHER,
        session_number: 'CS-2026-002',
        register_id: REG_ID_1,
        status: 'CLOSED',
        opened_by: OTHER_USER_ID,
        opened_at: '2026-05-01T01:00:00Z',
        opening_usd: 50,
        opening_khr: 0,
        cash_in_usd: 0,
        cash_in_khr: 0,
        cash_out_usd: 0,
        cash_out_khr: 0,
        expected_usd: 50,
        expected_khr: 0,
        actual_usd: 50,
        actual_khr: 0,
        difference_usd: 0,
        difference_khr: 0,
        closed_by: OTHER_USER_ID,
        closed_at: '2026-05-01T11:00:00Z',
        closing_notes: 'All good',
        reviewed_by: null,
        reviewed_at: null,
        review_notes: null,
      },
    ],
    sales: [
      {
        id: SALE_ID_1,
        invoice_number: 'INV-2026-101',
        customer_id: CUST_ID_1,
        cash_session_id: CASH_SESS_OWN,
        status: 'PARTIAL_PAID',
        total_usd: 500,
        total_khr: 0,
        paid_usd: 350,
        outstanding_usd: 150,
        discount_usd: 0,
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        seller_id: USER_ID,
        seller_name_snapshot: 'Chief Accountant',
        created_at: '2026-05-02T03:00:00.000Z',
      },
    ],
    sale_items: [
      { id: 'si-1', sale_id: SALE_ID_1, variant_id: VARIANT_ID_1, quantity_pcs: 10, returned_qty_pcs: 0, line_total_usd: 500, cost_wac_usd_snapshot: 20 },
    ],
    sale_payments: [
      { id: 'sp-1', sale_id: SALE_ID_1, cash_session_id: CASH_SESS_OWN, payment_method: 'CASH', currency_code: 'USD', amount_original: 350, amount_usd: 350 },
    ],
    sales_returns: [],
    sales_return_items: [],
    sale_void_requests: [],
    purchase_orders: [],
    purchase_receipts: [],
    purchase_receipt_items: [],
    post_receipt_cost_adjustments: [],
    purchase_returns: [],
    purchase_shipments: [],
    purchase_additional_charges: [],
    stock_adjustments: [],
    stock_adjustment_items: [],
    damaged_lost_records: [],
    lost_stock_recoveries: [],
    expenses: [],
    payments: [],
    payment_tenders: [],
    payment_allocations: [],
    journal_entries: [
      // 2026-04-30 Opening: Cash 1010 = 100 Dr, Inventory 1200 = 600 Dr, Equity 3010 = 700 Cr
      { id: 'je-open', entry_number: 'JE-0001', source_type: 'MANUAL_ADJUSTMENT', dedupe_key: 'MANUAL:open', reference_number: 'OPEN', description: 'Opening balances', original_currency: 'USD', fx_rate_snapshot: 4000, entry_date: '2026-04-30' },
      // 2026-05-02 Sale: Cash 1010 = 350 Dr, AR 1100 = 150 Dr, Revenue 4010 = 500 Cr; COGS 5010 = 200 Dr, Inv 1200 = 200 Cr
      { id: 'je-sale', entry_number: 'JE-0002', source_type: 'SALE', dedupe_key: `SALE:${SALE_ID_1}`, reference_number: 'INV-2026-101', description: 'Sale INV-2026-101', original_currency: 'USD', fx_rate_snapshot: 4100, entry_date: '2026-05-02' },
      // 2026-05-03 Non-cash COD order: 1030 COD Clearing = 60 Dr, Revenue 4010 = 60 Cr
      { id: 'je-cod', entry_number: 'JE-0003', source_type: 'SALE', dedupe_key: 'SALE:cod-only', reference_number: 'INV-COD', description: 'COD Clearing entry', original_currency: 'USD', fx_rate_snapshot: 4100, entry_date: '2026-05-03' },
      // 2026-05-10 Future entry (for cutoff tests): Bank 1020 = 90 Dr, Equity 3010 = 90 Cr
      { id: 'je-future', entry_number: 'JE-0004', source_type: 'MANUAL_ADJUSTMENT', dedupe_key: 'MANUAL:future', reference_number: 'FUT', description: 'Future capital deposit', original_currency: 'USD', fx_rate_snapshot: 4100, entry_date: '2026-05-10' },
    ],
    journal_lines: [
      { id: 'jl-1a', journal_entry_id: 'je-open', line_no: 1, account_code: '1010', debit_usd: 100, credit_usd: 0, memo: 'Opening cash' },
      { id: 'jl-1b', journal_entry_id: 'je-open', line_no: 2, account_code: '1200', debit_usd: 600, credit_usd: 0, memo: 'Opening stock' },
      { id: 'jl-1c', journal_entry_id: 'je-open', line_no: 3, account_code: '3010', debit_usd: 0, credit_usd: 700, memo: 'Opening equity' },

      { id: 'jl-2a', journal_entry_id: 'je-sale', line_no: 1, account_code: '1010', debit_usd: 350, credit_usd: 0, memo: 'Cash collected' },
      { id: 'jl-2b', journal_entry_id: 'je-sale', line_no: 2, account_code: '1100', debit_usd: 150, credit_usd: 0, memo: 'Credit AR' },
      { id: 'jl-2c', journal_entry_id: 'je-sale', line_no: 3, account_code: '4010', debit_usd: 0, credit_usd: 500, memo: 'Revenue' },
      { id: 'jl-2d', journal_entry_id: 'je-sale', line_no: 4, account_code: '5010', debit_usd: 200, credit_usd: 0, memo: 'COGS' },
      { id: 'jl-2e', journal_entry_id: 'je-sale', line_no: 5, account_code: '1200', debit_usd: 0, credit_usd: 200, memo: 'Stock out' },

      { id: 'jl-3a', journal_entry_id: 'je-cod', line_no: 1, account_code: '1030', debit_usd: 60, credit_usd: 0, memo: 'COD clearing' },
      { id: 'jl-3b', journal_entry_id: 'je-cod', line_no: 2, account_code: '4010', debit_usd: 0, credit_usd: 60, memo: 'COD revenue' },

      { id: 'jl-4a', journal_entry_id: 'je-future', line_no: 1, account_code: '1020', debit_usd: 90, credit_usd: 0, memo: 'Future bank' },
      { id: 'jl-4b', journal_entry_id: 'je-future', line_no: 2, account_code: '3010', debit_usd: 0, credit_usd: 90, memo: 'Future equity' },
    ],
    financial_periods: [],
    audit_logs: [],
    notifications: [],
  };
}

function createQueryChain(table: string) {
  let isSingle = false;
  let rangeBounds: [number, number] | null = null;
  let limitCount: number | null = null;
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];

  const getAttr = (row: Record<string, unknown>, col: string): unknown => {
    if (col === 'journal_entries.entry_date') {
      return (row.journal_entries as { entry_date?: string } | undefined)?.entry_date;
    }
    return row[col];
  };

  let selectedCols: string | null = null;
  const resolve = () => {
    if (table === 'inventory_movements') {
      return { data: null, error: { code: '42P01', message: 'relation "public.inventory_movements" does not exist' } };
    }
    if (table === 'sales' && selectedCols && /\bpayment_method\b/.test(selectedCols)) {
      return { data: null, error: { code: '42703', message: 'column sales.payment_method does not exist' } };
    }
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
    if (table === 'stock_count_sessions') {
      return { count: 0, data: [], error: null };
    }

    const base = [...(mockState.tables[table] ?? [])].map((row) => {
      if (table === 'journal_lines' && !row.journal_entries && row.journal_entry_id) {
        const je = (mockState.tables.journal_entries ?? []).find(
          (entry) => entry.id === row.journal_entry_id,
        );
        if (je) {
          return {
            ...row,
            journal_entries: {
              entry_date: je.entry_date,
              source_type: je.source_type,
            },
          };
        }
      }
      return row;
    });
    const filtered = base.filter((row) => filters.every((fn) => fn(row)));
    if (isSingle) {
      return { data: filtered[0] ?? null, error: null };
    }
    let result = filtered;
    if (rangeBounds) {
      result = result.slice(rangeBounds[0], rangeBounds[1] + 1);
    } else if (limitCount !== null) {
      result = result.slice(0, limitCount);
    }
    return { data: result, count: filtered.length, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (cols?: string) => {
      selectedCols = typeof cols === 'string' ? cols : null;
      return chain;
    },
    insert: (payload: unknown) => {
      const rows = Array.isArray(payload) ? payload : [payload];
      const existing = mockState.tables[table] ?? [];
      for (const r of rows) {
        existing.push({ id: `${table}-${existing.length + 1}`, ...(r as Record<string, unknown>) });
      }
      mockState.tables[table] = existing;
      return chain;
    },
    update: () => chain,
    delete: () => chain,
    eq: (col: string, val: unknown) => {
      filters.push((r) => getAttr(r, col) === val);
      return chain;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (val === null ? getAttr(r, col) == null : getAttr(r, col) === val));
      return chain;
    },
    neq: (col: string, val: unknown) => {
      filters.push((r) => getAttr(r, col) !== val);
      return chain;
    },
    gt: (col: string, val: number) => {
      filters.push((r) => Number(getAttr(r, col) ?? 0) > val);
      return chain;
    },
    lt: (col: string, val: unknown) => {
      filters.push((r) => String(getAttr(r, col) ?? '') < String(val));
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
    not: () => chain,
    or: () => chain,
    order: () => chain,
    limit: (n: number) => {
      limitCount = n;
      return chain;
    },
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
    rpc: vi.fn(async () => ({ data: null, error: null })),
  })),
  createServerAnonSupabaseClient: vi.fn(() => ({
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: USER_ID, email: 'acct@retailpro.test' } },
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

describe('Reports Audit Phase C Integration (Balance Sheet, Cash Flow, X/Z Report, Accountant Pack)', () => {
  it('GET /api/ledger/balance-sheet and /api/reports/balance-sheet enforce RBAC and compute balanced GL position as of cutoff date', async () => {
    mockState.permissions = [];
    const forbidden = await fetch(`${baseUrl}/api/ledger/balance-sheet?asOf=2026-05-03`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(forbidden.status).toBe(403);

    mockState.permissions = ['reports.view'];
    const ledgerRes = await fetch(`${baseUrl}/api/ledger/balance-sheet?asOf=2026-05-03`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(ledgerRes.status).toBe(200);
    const ledgerJson = (await ledgerRes.json()) as {
      ok: boolean;
      balanceSheet: {
        asOfDate: string;
        totalAssetsUsd: number;
        totalLiabilitiesUsd: number;
        contributedEquityUsd: number;
        currentNetEarningsUsd: number;
        totalEquityUsd: number;
        balanced: boolean;
        trialBalanced: boolean;
      };
    };

    expect(ledgerJson.ok).toBe(true);
    expect(ledgerJson.balanceSheet.asOfDate).toBe('2026-05-03');
    // As of 2026-05-03 (excludes 2026-05-10 future bank deposit of $90):
    // Assets: Cash 450 + COD 60 + AR 150 + Inventory 400 = 1060
    // Equity: 3010 (700) + Net Earnings (560 - 200 = 360) = 1060
    expect(ledgerJson.balanceSheet.totalAssetsUsd).toBe(1060);
    expect(ledgerJson.balanceSheet.contributedEquityUsd).toBe(700);
    expect(ledgerJson.balanceSheet.currentNetEarningsUsd).toBe(360);
    expect(ledgerJson.balanceSheet.totalEquityUsd).toBe(1060);
    expect(ledgerJson.balanceSheet.balanced).toBe(true);
    expect(ledgerJson.balanceSheet.trialBalanced).toBe(true);

    const reportRes = await fetch(`${baseUrl}/api/reports/balance-sheet?to=2026-05-03`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(reportRes.status).toBe(200);
    const reportJson = (await reportRes.json()) as {
      ok: boolean;
      report: {
        reportType: string;
        summary: { totalAssetsUsd: number; currentNetEarningsUsd: number };
      };
    };
    expect(reportJson.report.reportType).toBe('balance-sheet');
    expect(reportJson.report.summary.totalAssetsUsd).toBe(1060);
    expect(reportJson.report.summary.currentNetEarningsUsd).toBe(360);
  });

  it('GET /api/ledger/cash-flow and /api/reports/cash-flow reconcile 1010+1020 Opening to Closing and isolate 1030 COD Clearing', async () => {
    const res = await fetch(`${baseUrl}/api/ledger/cash-flow?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      cashFlow: {
        openingTotalUsd: number;
        totalInflowUsd: number;
        totalOutflowUsd: number;
        closingTotalUsd: number;
        reconciled: boolean;
        codClearingMemo: { addedUsd: number; closingUsd: number };
        movements: Array<{ accountCode: string; cashInUsd: number }>;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.cashFlow.openingTotalUsd).toBe(100);
    expect(body.cashFlow.totalInflowUsd).toBe(350);
    expect(body.cashFlow.totalOutflowUsd).toBe(0);
    expect(body.cashFlow.closingTotalUsd).toBe(450);
    expect(body.cashFlow.reconciled).toBe(true);
    expect(body.cashFlow.movements).toHaveLength(1);
    expect(body.cashFlow.movements[0]?.accountCode).toBe('1010');
    expect(body.cashFlow.codClearingMemo.addedUsd).toBe(60);
    expect(body.cashFlow.codClearingMemo.closingUsd).toBe(60);

    const rptRes = await fetch(`${baseUrl}/api/reports/cash-flow?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(rptRes.status).toBe(200);
    const rptBody = (await rptRes.json()) as {
      report: { reportType: string; summary: { closingTotalUsd: number; closingCodClearingUsd: number } };
    };
    expect(rptBody.report.reportType).toBe('cash-flow');
    expect(rptBody.report.summary.closingTotalUsd).toBe(450);
    expect(rptBody.report.summary.closingCodClearingUsd).toBe(60);
  });

  it('GET /api/reports/accountant-pack/export generates 11-sheet XLSX workbook with 4 embedded trend PNG charts, enforces reports.export + reports.view, and logs ACCOUNTANT_PACK_EXPORT', async () => {
    // Missing reports.export -> 403
    mockState.permissions = ['reports.view'];
    const noExport = await fetch(`${baseUrl}/api/reports/accountant-pack/export?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(noExport.status).toBe(403);

    // Missing reports.view -> 403
    mockState.permissions = ['reports.export'];
    const noView = await fetch(`${baseUrl}/api/reports/accountant-pack/export?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(noView.status).toBe(403);

    mockState.permissions = ['reports.view', 'reports.export'];
    const okRes = await fetch(`${baseUrl}/api/reports/accountant-pack/export?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('content-type')).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    const arrayBuffer = await okRes.arrayBuffer();
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(arrayBuffer) as unknown as Parameters<typeof workbook.xlsx.load>[0]);

    const sheetNames = workbook.worksheets.map((ws) => ws.name);
    expect(sheetNames).toEqual([
      'Executive & Integrity',
      'Business Analysis & Charts',
      'Trends & Benchmarks',
      'Profit & Loss',
      'Balance Sheet',
      'Trial Balance',
      'Cash Flow Book',
      'Journal Entries',
      'Customer Debt Aging',
      'Supplier Debt',
      'Stock Valuation',
    ]);

    const chartSheet = workbook.getWorksheet('Business Analysis & Charts');
    expect(chartSheet).toBeDefined();
    expect(chartSheet?.getImages()).toHaveLength(4);

    const exportAudits = (mockState.tables.audit_logs ?? []).filter(
      (a) => a.action === 'REPORT_EXPORT' && a.record_id === 'accountant-pack',
    );
    expect(exportAudits).toHaveLength(1);
  });

  it('GET /api/finance/business-insights and /api/reports/business-insights enforce reports.view and default to previous_period baseline', async () => {
    mockState.permissions = ['pos.access'];
    const forbiddenFin = await fetch(`${baseUrl}/api/finance/business-insights?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(forbiddenFin.status).toBe(403);

    const forbiddenRpt = await fetch(`${baseUrl}/api/reports/business-insights?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(forbiddenRpt.status).toBe(403);

    mockState.permissions = ['reports.view'];
    const finRes = await fetch(`${baseUrl}/api/finance/business-insights?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(finRes.status).toBe(200);
    const finBody = (await finRes.json()) as {
      ok: boolean;
      businessIntelligence: {
        compareMode: string;
        comparePeriod: { from: string; to: string } | null;
        ratios: { grossMarginPct: number; netMarginPct: number };
        pnlSummary: { netRevenueUsd: number; netProfitUsd: number };
        cashFlowSummary: { closingTotalUsd: number };
        insights: Array<{ id: string; titleEn: string; titleKm: string }>;
      };
    };
    expect(finBody.ok).toBe(true);
    expect(finBody.businessIntelligence.compareMode).toBe('previous_period');
    expect(finBody.businessIntelligence.comparePeriod).not.toBeNull();
    expect(finBody.businessIntelligence.pnlSummary.netRevenueUsd).toBe(500);
    expect(finBody.businessIntelligence.cashFlowSummary.closingTotalUsd).toBe(450);

    const rptRes = await fetch(`${baseUrl}/api/reports/business-insights?from=2026-05-01&to=2026-05-05`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(rptRes.status).toBe(200);
    const rptBody = (await rptRes.json()) as {
      ok: boolean;
      businessIntelligence: { compareMode: string; pnlSummary: { netRevenueUsd: number } };
    };
    expect(rptBody.ok).toBe(true);
    expect(rptBody.businessIntelligence.compareMode).toBe('previous_period');
    expect(rptBody.businessIntelligence.pnlSummary.netRevenueUsd).toBe(500);
  });

  it('GET /api/cash-sessions/:id/xz-report returns X/Z report and restricts viewing other cashiers without manager permission', async () => {
    // Plain cashier without sales.void -> allowed on own session (X-Report), forbidden on other cashier (403)
    mockState.permissions = ['pos.access'];
    const ownRes = await fetch(`${baseUrl}/api/cash-sessions/${CASH_SESS_OWN}/xz-report`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(ownRes.status).toBe(200);
    const ownBody = (await ownRes.json()) as {
      ok: boolean;
      report: {
        reportType: 'X' | 'Z';
        salesSummary: { netSalesUsd: number };
        tenderBreakdown: Array<{ paymentMethodCode: string; totalUsdEquivalent: number }>;
        drawerReconciliation: { expectedUsd: number };
      };
    };
    expect(ownBody.report.reportType).toBe('X');
    expect(ownBody.report.salesSummary.netSalesUsd).toBe(500);
    expect(ownBody.report.tenderBreakdown[0]).toMatchObject({
      paymentMethodCode: 'CASH',
      totalUsdEquivalent: 350,
    });
    expect(ownBody.report.drawerReconciliation.expectedUsd).toBe(450);

    const otherForbidden = await fetch(`${baseUrl}/api/cash-sessions/${CASH_SESS_OTHER}/xz-report`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(otherForbidden.status).toBe(403);

    // Supervisor with sales.void can inspect other cashier's CLOSED Z-Report
    mockState.permissions = ['pos.access', 'sales.void'];
    const otherOk = await fetch(`${baseUrl}/api/cash-sessions/${CASH_SESS_OTHER}/xz-report`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(otherOk.status).toBe(200);
    const otherBody = (await otherOk.json()) as {
      report: { reportType: 'X' | 'Z'; session: { closingNotes: string | null } };
    };
    expect(otherBody.report.reportType).toBe('Z');
    expect(otherBody.report.session.closingNotes).toBe('All good');
  });
});
