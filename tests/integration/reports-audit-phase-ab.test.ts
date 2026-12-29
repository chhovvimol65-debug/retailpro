import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { USER_ID, ROLE_ID, SESSION_ID, LOCATION_ID, mockState } = vi.hoisted(() => ({
  USER_ID: '11111111-1111-4111-8111-111111111111',
  ROLE_ID: '22222222-2222-4222-8222-222222222222',
  SESSION_ID: '66666666-6666-4666-8666-666666666666',
  LOCATION_ID: '33333333-3333-4333-8333-333333333333',
  mockState: {
    permissions: [
      'reports.view',
      'reports.export',
      'pos.access',
      'expenses.create',
      'payments.customer.create',
      'payments.supplier.create',
      'purchasing.receive',
      'inventory.adjust',
      'settings.manage',
    ] as string[],
    tables: {} as Record<string, Array<Record<string, unknown>>>,
    postedRpcs: [] as Array<{ fn: string; params: Record<string, unknown> }>,
  },
}));

function tableRows(name: string): Array<Record<string, unknown>> {
  if (!mockState.tables[name]) {
    mockState.tables[name] = [];
  }
  return mockState.tables[name]!;
}

const SALE_ID_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const SALE_ID_WALKIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const SALE_ID_VOIDED = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const VOID_REQ_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const CUST_ID_1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const SUP_ID_1 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const PO_ID_1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const REC_ID_1 = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
const REC_ITEM_1 = '12121212-1212-4121-8121-121212121212';
const SHP_ID_1 = '23232323-2323-4232-8232-232323232323';
const PAY_COD_1 = '34343434-3434-4343-8343-343434343431';
const PAY_COD_VOIDED = '34343434-3434-4343-8343-343434343432';
const SR_PENDING_ID = '45454545-4545-4454-8454-454545454541';
const SR_INSPECTED_ID = '45454545-4545-4454-8454-454545454542';
const VARIANT_ID_1 = '56565656-5656-4565-8565-565656565651';
const PRODUCT_ID_1 = '57575757-5757-4575-8575-575757575751';
const PERIOD_ID_1 = '67676767-6767-4676-8676-676767676761';

function resetMockDb() {
  mockState.permissions = [
    'reports.view',
    'reports.export',
    'pos.access',
    'expenses.create',
    'payments.customer.create',
    'payments.supplier.create',
    'purchasing.receive',
    'inventory.adjust',
    'settings.manage',
  ];
  mockState.postedRpcs = [];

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
    ],
    system_settings: [
      {
        id: 1,
        default_warehouse_id: LOCATION_ID,
        default_fx_rate_usd_to_khr: 4100,
        courier_variance_writeoff_account_code: '6030',
        self_approval_threshold_usd: null,
      },
    ],
    warehouses: [{ id: LOCATION_ID, code: 'WH-MAIN', name_en: 'Main Warehouse', name_km: 'ឃ្លាំងមេ' }],
    warehouse_locations: [{ id: LOCATION_ID, location_code: 'WH-MAIN-A1' }],
    products: [{ id: PRODUCT_ID_1, sku: 'SKU-01', name_en: 'Cotton Shirt', name_km: 'អាវកប្បាស' }],
    product_variants: [{ id: VARIANT_ID_1, product_id: PRODUCT_ID_1, sku: 'SKU-01-BLK-M' }],
    customers: [
      {
        id: CUST_ID_1,
        customer_code: 'CUST-001',
        name_en: 'Dara',
        name_km: 'តារា',
        outstanding_balance_usd: 150,
      },
    ],
    suppliers: [
      {
        id: SUP_ID_1,
        code: 'SUP-001',
        name_en: 'Phnom Penh Supply',
        name_km: 'ផ្គត់ផ្គង់ភ្នំពេញ',
        payment_terms_days: 30,
      },
    ],
    payment_methods: [
      { id: '99999999-9999-4999-8999-999999999991', code: 'BANK', ledger_account_code: '1020', is_active: true, affects_cash_session: false },
      { id: 'pm-cash', code: 'CASH', ledger_account_code: '1010', is_active: true, affects_cash_session: true },
      { id: 'pm-aba', code: 'ABA', ledger_account_code: '1020', is_active: true, affects_cash_session: false },
      { id: 'pm-cod', code: 'COD_VIA_COURIER', ledger_account_code: '1030', is_active: true, affects_cash_session: false },
    ],
    ledger_accounts: [
      { id: 'la-1010', code: '1010', name_en: 'Cash on Hand', name_km: 'សាច់ប្រាក់', account_type: 'ASSET', normal_balance: 'DEBIT' },
      { id: 'la-1020', code: '1020', name_en: 'Bank / QR', name_km: 'ធនាគារ', account_type: 'ASSET', normal_balance: 'DEBIT' },
      { id: 'la-1030', code: '1030', name_en: 'Courier COD Clearing', name_km: 'គណនី COD', account_type: 'ASSET', normal_balance: 'DEBIT' },
      { id: 'la-1100', code: '1100', name_en: 'Accounts Receivable', name_km: 'បំណុលត្រូវទទួល', account_type: 'ASSET', normal_balance: 'DEBIT' },
      { id: 'la-1200', code: '1200', name_en: 'Inventory Asset', name_km: 'សន្និធិទំនិញ', account_type: 'ASSET', normal_balance: 'DEBIT' },
      { id: 'la-2010', code: '2010', name_en: 'Accounts Payable', name_km: 'បំណុលត្រូវសង', account_type: 'LIABILITY', normal_balance: 'CREDIT' },
      { id: 'la-2020', code: '2020', name_en: 'Shipping Payable', name_km: 'បំណុលដឹកជញ្ជូន', account_type: 'LIABILITY', normal_balance: 'CREDIT' },
      { id: 'la-3010', code: '3010', name_en: 'Opening Equity', name_km: 'ដើមទុន', account_type: 'EQUITY', normal_balance: 'CREDIT' },
      { id: 'la-4010', code: '4010', name_en: 'Sales Revenue', name_km: 'ចំណូលលក់', account_type: 'REVENUE', normal_balance: 'CREDIT' },
      { id: 'la-4020', code: '4020', name_en: 'Sales Returns', name_km: 'បង្វិលទំនិញលក់', account_type: 'REVENUE', normal_balance: 'DEBIT' },
      { id: 'la-5010', code: '5010', name_en: 'COGS', name_km: 'ថ្លៃដើមទំនិញលក់', account_type: 'COGS', normal_balance: 'DEBIT' },
      { id: 'la-5020', code: '5020', name_en: 'COGS Adjustment', name_km: 'កែតម្រូវថ្លៃដើម', account_type: 'COGS', normal_balance: 'DEBIT' },
      { id: 'la-6030', code: '6030', name_en: 'Shipping Expense', name_km: 'ចំណាយដឹកជញ្ជូន', account_type: 'EXPENSE', normal_balance: 'DEBIT' },
    ],
    inventory_balances: [
      {
        id: 'ib-avail',
        variant_id: VARIANT_ID_1,
        location_id: LOCATION_ID,
        stock_condition: 'AVAILABLE',
        quantity_pcs: 10,
        wac_usd_snapshot: 40, // 400 available
        updated_at: '2026-05-01T10:00:00Z',
      },
      {
        id: 'ib-dmg',
        variant_id: VARIANT_ID_1,
        location_id: LOCATION_ID,
        stock_condition: 'DAMAGED',
        quantity_pcs: 2,
        wac_usd_snapshot: 12.5, // 25 damaged (excluded from GL 1200 comparison)
        updated_at: '2026-05-01T10:00:00Z',
      },
    ],
    inventory_movements: [
      { id: 'im-1', variant_id: VARIANT_ID_1, location_id: LOCATION_ID, stock_condition: 'AVAILABLE', quantity_delta_pcs: 10 },
      { id: 'im-2', variant_id: VARIANT_ID_1, location_id: LOCATION_ID, stock_condition: 'DAMAGED', quantity_delta_pcs: 2 },
    ],
    sales: [
      {
        id: SALE_ID_1,
        invoice_number: 'INV-2026-101',
        customer_id: CUST_ID_1,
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
        created_at: '2026-05-01T17:30:00.000Z', // 2026-05-02 00:30 Asia/Phnom_Penh
      },
      {
        id: SALE_ID_WALKIN,
        invoice_number: 'INV-2026-102',
        customer_id: null,
        status: 'PARTIAL_PAID',
        total_usd: 100,
        total_khr: 0,
        paid_usd: 65,
        outstanding_usd: 35, // Walk-In COD open AR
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
      { id: 'si-2', sale_id: SALE_ID_WALKIN, variant_id: VARIANT_ID_1, quantity_pcs: 2, returned_qty_pcs: 0, line_total_usd: 100, cost_wac_usd_snapshot: 25 },
    ],
    sale_payments: [],
    sales_returns: [],
    sales_return_items: [],
    sale_void_requests: [],
    purchase_orders: [{ id: PO_ID_1, supplier_id: SUP_ID_1, po_number: 'PO-001' }],
    purchase_receipts: [
      {
        id: REC_ID_1,
        receipt_number: 'REC-001',
        purchase_order_id: PO_ID_1,
        status: 'CONFIRMED',
        fx_rate_snapshot: 4100,
        confirmed_at: '2026-05-01T02:00:00.000Z',
        created_at: '2026-05-01T02:00:00.000Z',
        purchase_orders: { supplier_id: SUP_ID_1 },
      },
    ],
    purchase_receipt_items: [
      {
        id: REC_ITEM_1,
        receipt_id: REC_ID_1,
        variant_id: VARIANT_ID_1,
        received_qty_pcs: 10,
        received_unit_cost_usd: 21, // base 210
        allocated_shipping_usd: 0,
        allocated_additional_usd: 0,
      },
    ],
    post_receipt_cost_adjustments: [
      {
        id: 'ca-1',
        adjustment_number: 'CA-001',
        receipt_item_id: REC_ITEM_1,
        status: 'APPROVED',
        remaining_inventory_impact_usd: 25,
        sold_cogs_impact_usd: 0,
        approved_at: '2026-05-01T05:00:00.000Z',
        created_at: '2026-05-01T05:00:00.000Z',
      },
    ],
    purchase_returns: [
      {
        id: 'pr-1',
        return_number: 'PR-001',
        receipt_id: REC_ID_1,
        total_payable_reduction_usd: 15,
        total_refund_usd: 0,
        fx_rate_snapshot: 4100,
        created_at: '2026-05-01T06:00:00.000Z',
      },
    ],
    purchase_return_items: [],
    purchase_shipments: [
      {
        id: SHP_ID_1,
        tracking_number: 'TRK-001',
        delivery_status: 'DELIVERED',
        shop_share_usd: 45,
        allocated_to_receipts_usd: 0,
        paid_usd: 0,
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        created_at: '2026-05-01T07:00:00.000Z',
      },
    ],
    purchase_additional_charges: [],
    stock_adjustments: [],
    stock_adjustment_items: [],
    damaged_lost_records: [],
    lost_stock_recoveries: [],
    expenses: [],
    payments: [
      { id: PAY_COD_1, status: 'POSTED', payment_direction: 'INBOUND', payment_date: '2026-05-02' },
    ],
    payment_tenders: [
      {
        id: 'pt-cod-1',
        payment_id: PAY_COD_1,
        payment_method_id: 'pm-cod',
        payment_method_code: 'COD_VIA_COURIER',
        amount_usd: 90,
        payment_methods: { code: 'COD_VIA_COURIER' },
        payments: { status: 'POSTED', payment_direction: 'INBOUND' },
      },
    ],
    payment_allocations: [
      {
        id: 'pa-cod-1',
        payment_id: PAY_COD_1,
        sale_id: SALE_ID_WALKIN,
        purchase_receipt_id: null,
        allocated_usd: 90,
        is_reversed: false,
        payments: { status: 'POSTED', payment_direction: 'INBOUND' },
      },
    ],
    // Seed balanced journal entries matching ALL operational balances above:
    // - 1200 Inventory = +400 Dr
    // - 1100 AR = +185 Dr (150 registered + 35 walk-in)
    // - 1030 COD Clearing = +90 Dr
    // - 2010 AP = +220 Cr (210 receipt + 25 cost adj - 15 purchase return)
    // - 2020 Shipping Payable = +45 Cr
    // - 4010 Revenue = +600 Cr (500 + 100)
    // - 5010 COGS = +250 Dr (200 + 50)
    // - 6030 Shipping Expense = +45 Dr
    // - Net Profit = 600 - 250 - 45 = 305
    // - Balancing asset/equity plugs (1010 Cash = +235 Dr, 3010 Opening Equity = +290 Cr):
    //   Total Dr = 400 + 185 + 90 + 250 + 45 + 235 = 1205
    //   Total Cr = 220 + 45 + 600 + 290 = 1155 -> plug 1010 = 185, 3010 = 290 -> Dr=1155, Cr=1155!
    journal_entries: [
      { id: 'je-1', entry_number: 'JE-0001', source_type: 'SALE', dedupe_key: `SALE:${SALE_ID_1}`, entry_date: '2026-05-02' },
      { id: 'je-2', entry_number: 'JE-0002', source_type: 'SALE', dedupe_key: `SALE:${SALE_ID_WALKIN}`, entry_date: '2026-05-02' },
      { id: 'je-3', entry_number: 'JE-0003', source_type: 'PURCHASE_RECEIPT', dedupe_key: `PURCHASE_RECEIPT:${REC_ID_1}`, entry_date: '2026-05-01' },
      { id: 'je-4', entry_number: 'JE-0004', source_type: 'COST_ADJUSTMENT', dedupe_key: 'COST_ADJUSTMENT:ca-1', entry_date: '2026-05-01' },
      { id: 'je-5', entry_number: 'JE-0005', source_type: 'PURCHASE_RETURN', dedupe_key: 'PURCHASE_RETURN:pr-1', entry_date: '2026-05-01' },
      { id: 'je-6', entry_number: 'JE-0006', source_type: 'SHIPPING_COST', dedupe_key: `SHIPPING_COST:${SHP_ID_1}`, entry_date: '2026-05-01' },
      { id: 'je-7', entry_number: 'JE-0007', source_type: 'MANUAL', dedupe_key: 'MANUAL:open', entry_date: '2026-05-01' },
    ],
    journal_lines: [
      // je-1 (SALE_ID_1): DR 1010 350 + 1100 150 + 5010 200 = 700 | CR 4010 500 + 1200 200 = 700
      { id: 'jl-1a', journal_entry_id: 'je-1', account_code: '1010', debit_usd: 350, credit_usd: 0 },
      { id: 'jl-1b', journal_entry_id: 'je-1', account_code: '1100', debit_usd: 150, credit_usd: 0 },
      { id: 'jl-1c', journal_entry_id: 'je-1', account_code: '4010', debit_usd: 0, credit_usd: 500 },
      { id: 'jl-1d', journal_entry_id: 'je-1', account_code: '5010', debit_usd: 200, credit_usd: 0 },
      { id: 'jl-1e', journal_entry_id: 'je-1', account_code: '1200', debit_usd: 0, credit_usd: 200 },
      // je-2 (SALE_ID_WALKIN): DR 1030 90 + 1100 35 + 5010 50 = 175 | CR 4010 100 + 1200 50 + 1010 25 = 175
      { id: 'jl-2a', journal_entry_id: 'je-2', account_code: '1030', debit_usd: 90, credit_usd: 0 },
      { id: 'jl-2b', journal_entry_id: 'je-2', account_code: '1100', debit_usd: 35, credit_usd: 0 },
      { id: 'jl-2c', journal_entry_id: 'je-2', account_code: '4010', debit_usd: 0, credit_usd: 100 },
      { id: 'jl-2d', journal_entry_id: 'je-2', account_code: '5010', debit_usd: 50, credit_usd: 0 },
      { id: 'jl-2e', journal_entry_id: 'je-2', account_code: '1200', debit_usd: 0, credit_usd: 50 },
      { id: 'jl-2f', journal_entry_id: 'je-2', account_code: '1010', debit_usd: 0, credit_usd: 25 },
      // je-3 (PURCHASE_RECEIPT REC_ID_1): DR 1200 210 | CR 2010 210
      { id: 'jl-3a', journal_entry_id: 'je-3', account_code: '1200', debit_usd: 210, credit_usd: 0 },
      { id: 'jl-3b', journal_entry_id: 'je-3', account_code: '2010', debit_usd: 0, credit_usd: 210 },
      // je-4 (COST_ADJUSTMENT ca-1): DR 1200 25 | CR 2010 25
      { id: 'jl-4a', journal_entry_id: 'je-4', account_code: '1200', debit_usd: 25, credit_usd: 0 },
      { id: 'jl-4b', journal_entry_id: 'je-4', account_code: '2010', debit_usd: 0, credit_usd: 25 },
      // je-5 (PURCHASE_RETURN pr-1): DR 2010 15 | CR 1200 15
      { id: 'jl-5a', journal_entry_id: 'je-5', account_code: '2010', debit_usd: 15, credit_usd: 0 },
      { id: 'jl-5b', journal_entry_id: 'je-5', account_code: '1200', debit_usd: 0, credit_usd: 15 },
      // je-6 (SHIPPING_COST SHP_ID_1): DR 6030 45 | CR 2020 45
      { id: 'jl-6a', journal_entry_id: 'je-6', account_code: '6030', debit_usd: 45, credit_usd: 0 },
      { id: 'jl-6b', journal_entry_id: 'je-6', account_code: '2020', debit_usd: 0, credit_usd: 45 },
      // je-7 (MANUAL opening): DR 1200 430 + 1010 25 = 455 | CR 3010 455 (leaves 1200 = 400 net!)
      { id: 'jl-7a', journal_entry_id: 'je-7', account_code: '1200', debit_usd: 430, credit_usd: 0 },
      { id: 'jl-7b', journal_entry_id: 'je-7', account_code: '1010', debit_usd: 25, credit_usd: 0 },
      { id: 'jl-7c', journal_entry_id: 'je-7', account_code: '3010', debit_usd: 0, credit_usd: 455 },
    ],
    financial_periods: [
      {
        id: PERIOD_ID_1,
        period_code: '2026-05',
        period_year: 2026,
        period_month: 5,
        start_date: '2026-05-01',
        end_date: '2026-05-31',
        status: 'OPEN',
      },
    ],
    backup_records: [{ id: 'bkp-1', created_at: '2026-05-01T00:00:00Z', status: 'COMPLETED' }],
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
    select: () => chain,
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
    rpc: vi.fn(async (fn: string, params: Record<string, unknown>) => {
      mockState.postedRpcs.push({ fn, params });
      if (fn === 'post_balanced_journal_entry') {
        const entryId = `je-rpc-${mockState.postedRpcs.length}`;
        tableRows('journal_entries').push({
          id: entryId,
          entry_number: `JE-RPC-${mockState.postedRpcs.length}`,
          source_type: params.p_source_type,
          dedupe_key: params.p_dedupe_key,
          entry_date: params.p_entry_date,
        });
        const lines = (params.p_lines as Array<{ accountCode: string; debitUsd: number; creditUsd: number }>) ?? [];
        for (let i = 0; i < lines.length; i += 1) {
          tableRows('journal_lines').push({
            id: `jl-rpc-${mockState.postedRpcs.length}-${i}`,
            journal_entry_id: entryId,
            account_code: lines[i]!.accountCode,
            debit_usd: lines[i]!.debitUsd,
            credit_usd: lines[i]!.creditUsd,
          });
        }
        return { data: entryId, error: null };
      }
      if (fn === 'generate_next_document_number') {
        return { data: 'DOC-2026-0001', error: null };
      }
      return { data: null, error: null };
    }),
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

describe('Reports Audit Phase A & B Integration', () => {
  it('GET /api/reports/books-integrity enforces RBAC and returns 9 passing checks + pendingSync breakdown', async () => {
    const unauth = await fetch(`${baseUrl}/api/reports/books-integrity`);
    expect(unauth.status).toBe(401);

    mockState.permissions = [];
    const forbidden = await fetch(`${baseUrl}/api/reports/books-integrity`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(forbidden.status).toBe(403);

    mockState.permissions = ['reports.view'];
    const okRes = await fetch(`${baseUrl}/api/reports/books-integrity`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'km' },
    });
    expect(okRes.status).toBe(200);
    const body = (await okRes.json()) as {
      ok: boolean;
      booksIntegrity: {
        healthy: boolean;
        passCount: number;
        failCount: number;
        pendingSync: { totalPendingCount: number; bySourceType: Record<string, number> };
        checks: Array<{ key: string; status: string; expectedUsd: number; actualUsd: number }>;
        context: { walkInOpenCodUsd: number; inventoryDamagedUsd: number };
      };
    };

    expect(body.ok).toBe(true);
    expect(body.booksIntegrity.healthy).toBe(true);
    expect(body.booksIntegrity.passCount).toBe(9);
    expect(body.booksIntegrity.failCount).toBe(0);
    expect(body.booksIntegrity.pendingSync.totalPendingCount).toBe(0);
    expect(body.booksIntegrity.context.walkInOpenCodUsd).toBe(35);
    expect(body.booksIntegrity.context.inventoryDamagedUsd).toBe(25);

    // Add a PENDING_INSPECTION sales return (ignored by pending sync) and a CONFIRMED return (counted!)
    tableRows('sales_returns').push(
      { id: SR_PENDING_ID, return_number: 'SR-PEND', inspection_status: 'PENDING_INSPECTION' },
      { id: SR_INSPECTED_ID, return_number: 'SR-INSP', inspection_status: 'INSPECTED' },
    );
    const pendRes = await fetch(`${baseUrl}/api/reports/books-integrity`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    const pendBody = (await pendRes.json()) as typeof body;
    expect(pendBody.booksIntegrity.pendingSync.totalPendingCount).toBe(1);
    expect(pendBody.booksIntegrity.pendingSync.bySourceType).toEqual({ SALES_RETURN: 1 });
  });

  it('GET /api/admin/reconciliation paginates >1000 rows (RPT-01), includes RPT-10 AP adjustments, and embeds booksIntegrity', async () => {
    // Seed 1,050 additional zero-dollar COMPLETED sales to prove fetchAllPaginated exceeds 1000-row cap
    for (let i = 0; i < 1050; i += 1) {
      tableRows('sales').push({
        id: `extra-sale-${i}`,
        invoice_number: `INV-EXTRA-${i}`,
        customer_id: null,
        status: 'COMPLETED',
        total_usd: 0,
        paid_usd: 0,
        outstanding_usd: 0,
        currency_code: 'USD',
        created_at: '2026-05-02T04:00:00Z',
      });
    }

    const res = await fetch(`${baseUrl}/api/admin/reconciliation`, {
      headers: { Authorization: 'Bearer tok', 'x-locale': 'en' },
    });
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      ok: boolean;
      overallHealthy: boolean;
      salesArAp: { checkedSales: number; totalSupplierPayableUsd: number };
      booksIntegrity: { healthy: boolean; passCount: number };
    };

    expect(data.ok).toBe(true);
    expect(data.salesArAp.checkedSales).toBe(1052); // 2 seeded + 1050 extra (not capped at 1000!)
    expect(data.salesArAp.totalSupplierPayableUsd).toBe(220); // 210 + 25 cost adj - 15 purchase return (RPT-10)
    expect(data.booksIntegrity.healthy).toBe(true);
    expect(data.booksIntegrity.passCount).toBe(9);
  });

  it('applies Asia/Phnom_Penh UTC+7 day boundaries on /api/reports/sales and /api/reports/profit-loss', async () => {
    // SALE_ID_1 is 2026-05-01T17:30:00Z = 2026-05-02 00:30 Phnom Penh time
    const may1Res = await fetch(
      `${baseUrl}/api/reports/sales?from=2026-05-01&to=2026-05-01`,
      { headers: { Authorization: 'Bearer tok', 'x-locale': 'en' } },
    );
    const may1Body = (await may1Res.json()) as { report: { rows: Array<{ invoiceNumber?: string }> } };
    expect(may1Body.report.rows).toHaveLength(0);

    const may2Res = await fetch(
      `${baseUrl}/api/reports/sales?from=2026-05-02&to=2026-05-02`,
      { headers: { Authorization: 'Bearer tok', 'x-locale': 'en' } },
    );
    const may2Body = (await may2Res.json()) as { report: { rows: Array<{ invoiceNumber?: string }> } };
    expect(may2Body.report.rows).toHaveLength(2);

    const pnlMay1Res = await fetch(
      `${baseUrl}/api/reports/profit-loss?from=2026-05-01&to=2026-05-01`,
      { headers: { Authorization: 'Bearer tok', 'x-locale': 'en' } },
    );
    const pnlMay1 = (await pnlMay1Res.json()) as {
      report: { summary: { netRevenueUsd: number; shippingExpenseUsd: number } };
    };
    expect(pnlMay1.report.summary.netRevenueUsd).toBe(0);
    // Unallocated shipping (SHP_ID_1 on 2026-05-01T07:00Z = 14:00 PP) lands on May 1
    expect(pnlMay1.report.summary.shippingExpenseUsd).toBe(45);
  });

  it('RPT-14 blocks operational mutations with HTTP 409 FINANCIAL_PERIOD_CLOSED when target period is CLOSED', async () => {
    const todayPp = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    mockState.tables.financial_periods = [
      {
        id: PERIOD_ID_1,
        period_code: 'LOCKED-ALL',
        start_date: '2020-01-01',
        end_date: '2099-12-31',
        status: 'CLOSED',
      },
    ];

    const headers = {
      Authorization: 'Bearer tok',
      'x-locale': 'en',
      'Content-Type': 'application/json',
    };

    const checkoutRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        idempotencyKey: '77777777-7777-4777-8777-777777777771',
        currencyCode: 'USD',
        items: [{ variantId: VARIANT_ID_1, quantityPcs: 1 }],
        payments: [{ paymentMethod: 'CASH', amountOriginal: 50, currencyCode: 'USD' }],
      }),
    });
    expect(checkoutRes.status).toBe(409);
    expect(((await checkoutRes.json()) as { error: { code: string } }).error.code).toBe(
      'FINANCIAL_PERIOD_CLOSED',
    );

    const expenseRes = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        categoryId: '88888888-8888-4888-8888-888888888881',
        titleEn: 'Electricity',
        titleKm: 'អគ្គិសនី',
        expenseDate: todayPp,
        currencyCode: 'USD',
        amountOriginal: 20,
      }),
    });
    expect(expenseRes.status).toBe(409);
    expect(((await expenseRes.json()) as { error: { code: string } }).error.code).toBe(
      'FINANCIAL_PERIOD_CLOSED',
    );

    const paymentRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        idempotencyKey: '88888888-8888-4888-8888-888888888882',
        paymentScope: 'CUSTOMER_RECEIPT',
        customerId: CUST_ID_1,
        paymentDate: todayPp,
        currencyCode: 'USD',
        tenders: [{ paymentMethodId: '99999999-9999-4999-8999-999999999991', amountOriginal: 10, currencyCode: 'USD' }],
        allocations: [{ saleId: SALE_ID_1, allocatedUsd: 10 }],
      }),
    });
    expect(paymentRes.status).toBe(409);
    expect(((await paymentRes.json()) as { error: { code: string } }).error.code).toBe(
      'FINANCIAL_PERIOD_CLOSED',
    );

    const returnRes = await fetch(`${baseUrl}/api/sales-returns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        saleId: SALE_ID_1,
        reason: 'Defective item return',
        items: [
          {
            saleItemId: '99999999-9999-4999-8999-999999999992',
            quantityPcs: 1,
            stockCondition: 'AVAILABLE',
            debtReductionUsd: 10,
          },
        ],
      }),
    });
    expect(returnRes.status).toBe(409);
    expect(((await returnRes.json()) as { error: { code: string } }).error.code).toBe(
      'FINANCIAL_PERIOD_CLOSED',
    );

    const damagedRes = await fetch(`${baseUrl}/api/inventory/damaged-lost`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        recordType: 'DAMAGED',
        variantId: VARIANT_ID_1,
        locationId: LOCATION_ID,
        quantityPcs: 1,
        reasonId: '99999999-9999-4999-8999-999999999993',
        inspectionNotes: 'Dropped box',
      }),
    });
    expect(damagedRes.status).toBe(409);
    expect(((await damagedRes.json()) as { error: { code: string } }).error.code).toBe(
      'FINANCIAL_PERIOD_CLOSED',
    );
  });

  it('RPT-02, RPT-03, RPT-07: sync-postings skips PENDING_INSPECTION returns, voids COD tender to 1030, and reclasses allocated shipping from 6030 to 2020', async () => {
    // RPT-03: Add both PENDING_INSPECTION and INSPECTED sales returns
    tableRows('sales_returns').push(
      {
        id: SR_PENDING_ID,
        return_number: 'SR-PEND',
        sale_id: SALE_ID_1,
        inspection_status: 'PENDING_INSPECTION',
        total_refund_usd: 25,
        total_debt_reduction_usd: 0,
        fx_rate_snapshot: 4100,
        created_at: '2026-05-02T05:00:00Z',
      },
      {
        id: SR_INSPECTED_ID,
        return_number: 'SR-INSP',
        sale_id: SALE_ID_1,
        inspection_status: 'INSPECTED',
        total_refund_usd: 0,
        total_debt_reduction_usd: 50,
        fx_rate_snapshot: 4100,
        created_at: '2026-05-02T06:00:00Z',
      },
    );
    tableRows('sales_return_items').push(
      { sales_return_id: SR_PENDING_ID, quantity_pcs: 1, stock_condition: 'AVAILABLE', original_cost_wac_usd_snapshot: 20 },
      { sales_return_id: SR_INSPECTED_ID, quantity_pcs: 1, stock_condition: 'AVAILABLE', original_cost_wac_usd_snapshot: 20 },
    );

    // RPT-02: Add VOIDED sale whose payment used COD_VIA_COURIER (1030)
    tableRows('sales').push({
      id: SALE_ID_VOIDED,
      invoice_number: 'INV-VOID-COD',
      customer_id: null,
      status: 'VOIDED',
      total_usd: 80,
      paid_usd: 80,
      outstanding_usd: 0,
      currency_code: 'USD',
      fx_rate_snapshot: 4100,
      created_at: '2026-05-02T04:00:00Z',
    });
    tableRows('sale_items').push({
      id: 'si-void',
      sale_id: SALE_ID_VOIDED,
      variant_id: VARIANT_ID_1,
      quantity_pcs: 1,
      returned_qty_pcs: 0,
      line_total_usd: 80,
      cost_wac_usd_snapshot: 30,
    });
    tableRows('sale_void_requests').push({
      id: VOID_REQ_1,
      void_number: 'VOID-001',
      sale_id: SALE_ID_VOIDED,
      status: 'APPROVED',
      approved_at: '2026-05-02T07:00:00Z',
      created_at: '2026-05-02T07:00:00Z',
    });
    tableRows('payments').push({
      id: PAY_COD_VOIDED,
      status: 'POSTED',
      payment_direction: 'INBOUND',
      payment_date: '2026-05-02',
    });
    tableRows('payment_allocations').push({
      id: 'pa-void-cod',
      payment_id: PAY_COD_VOIDED,
      sale_id: SALE_ID_VOIDED,
      purchase_receipt_id: null,
      allocated_usd: 80,
      is_reversed: false,
    });
    tableRows('payment_tenders').push({
      id: 'pt-void-cod',
      payment_id: PAY_COD_VOIDED,
      payment_method_id: 'pm-cod',
      payment_method_code: 'COD_VIA_COURIER',
      amount_usd: 80,
    });
    // Mark SALE already posted so only SALE_VOID is queued
    tableRows('journal_entries').push({
      id: 'je-sale-voided',
      entry_number: 'JE-0008',
      source_type: 'SALE',
      dedupe_key: `SALE:${SALE_ID_VOIDED}`,
      entry_date: '2026-05-02',
    });

    // RPT-07: Shipment SHP_ID_1 previously expensed $45 to 6030, now $30 allocated to receipt -> $15 unallocated -> reclassify $30 (Dr 2020 / Cr 6030)
    const shpRows = tableRows('purchase_shipments');
    shpRows[0] = {
      ...shpRows[0],
      allocated_to_receipts_usd: 30,
      updated_at: '2026-05-02T08:00:00Z',
    };

    const syncRes = await fetch(`${baseUrl}/api/ledger/sync-postings`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer tok',
        'x-locale': 'en',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);

    const postedKeys = mockState.postedRpcs.map((r) => String(r.params.p_dedupe_key));
    expect(postedKeys).not.toContain(`SALES_RETURN:${SR_PENDING_ID}`);
    expect(postedKeys).toContain(`SALES_RETURN:${SR_INSPECTED_ID}`);
    expect(postedKeys).toContain(`SALE_VOID:${VOID_REQ_1}`);

    const voidRpc = mockState.postedRpcs.find((r) => r.params.p_dedupe_key === `SALE_VOID:${VOID_REQ_1}`);
    const voidLines = voidRpc?.params.p_lines as Array<{ accountCode: string; debitUsd: number; creditUsd: number }>;
    expect(voidLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountCode: '1030', creditUsd: 80 }),
      ]),
    );

    const reclassRpc = mockState.postedRpcs.find((r) =>
      String(r.params.p_dedupe_key).startsWith(`SHIPPING_COST_RECLASS:${SHP_ID_1}:`),
    );
    expect(reclassRpc).toBeDefined();
    const reclassLines = reclassRpc?.params.p_lines as Array<{ accountCode: string; debitUsd: number; creditUsd: number }>;
    expect(reclassLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountCode: '2020', debitUsd: 30, creditUsd: 0 }),
        expect.objectContaining({ accountCode: '6030', debitUsd: 0, creditUsd: 30 }),
      ]),
    );
  });
});
