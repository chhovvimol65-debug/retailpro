import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const JTE_PROVIDER_ID = '77777777-7777-4777-8777-777777777777';
const BANK_METHOD_ID = '88888888-8888-4888-8888-888888888881';
const CASH_METHOD_ID = '88888888-8888-4888-8888-888888888882';
const OWNED_CASH_SESSION_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1';
const OTHER_CASH_SESSION_ID = 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa2';
const CUSTOMER_A_ID = 'cccccccc-1111-4111-8111-ccccccccccc1';
const CUSTOMER_B_ID = 'cccccccc-2222-4222-8222-ccccccccccc2';

const SALE_CUST_A_ID = '55555555-1111-4111-8111-555555555551';
const SALE_CUST_B_ID = '55555555-2222-4222-8222-555555555552';
const SALE_WALKIN_ID = '55555555-3333-4333-8333-555555555553';
const SALE_FAILED_ID = '55555555-4444-4444-8444-555555555554';
const SALE_OTHER_SELLER_ID = '55555555-5555-4555-8555-555555555555';

const SHIPMENT_A_ID = 'dddddddd-1111-4111-8111-ddddddddddd1';
const SHIPMENT_B_ID = 'dddddddd-2222-4222-8222-ddddddddddd2';
const SHIPMENT_WALKIN_ID = 'dddddddd-3333-4333-8333-ddddddddddd3';
const SHIPMENT_FAILED_ID = 'dddddddd-4444-4444-8444-ddddddddddd4';
const SHIPMENT_OTHER_SELLER_ID = 'dddddddd-5555-4555-8555-ddddddddddd5';

interface MockState {
  roleKey: string;
  rolePermissions: string[];
  batchSchemaMissing: boolean;
  shipments: Array<Record<string, unknown>>;
  salesById: Record<string, Record<string, unknown>>;
  batches: Array<Record<string, unknown>>;
  rpcCalls: Array<{ fn: string; params: Record<string, unknown> }>;
  auditLogs: Array<Record<string, unknown>>;
}

function makeInitialSales(): Record<string, Record<string, unknown>> {
  return {
    [SALE_CUST_A_ID]: {
      id: SALE_CUST_A_ID,
      invoice_number: 'INV-2026-00201',
      seller_id: USER_ID,
      customer_id: CUSTOMER_A_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 12.2,
      total_usd: 12.2,
      total_khr: 50000,
      fx_rate_snapshot: 4100,
    },
    [SALE_CUST_B_ID]: {
      id: SALE_CUST_B_ID,
      invoice_number: 'INV-2026-00202',
      seller_id: USER_ID,
      customer_id: CUSTOMER_B_ID,
      status: 'COD',
      delivery_status: 'DELIVERED',
      outstanding_usd: 10.73,
      total_usd: 10.73,
      total_khr: 44000,
      fx_rate_snapshot: 4100,
    },
    [SALE_WALKIN_ID]: {
      id: SALE_WALKIN_ID,
      invoice_number: 'INV-2026-00203',
      seller_id: USER_ID,
      customer_id: null,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 13.17,
      total_usd: 13.17,
      total_khr: 54000,
      fx_rate_snapshot: 4100,
    },
    [SALE_FAILED_ID]: {
      id: SALE_FAILED_ID,
      invoice_number: 'INV-2026-00204',
      seller_id: USER_ID,
      customer_id: CUSTOMER_A_ID,
      status: 'COD',
      delivery_status: 'FAILED',
      outstanding_usd: 7.32,
      total_usd: 7.32,
      total_khr: 30000,
      fx_rate_snapshot: 4100,
    },
    [SALE_OTHER_SELLER_ID]: {
      id: SALE_OTHER_SELLER_ID,
      invoice_number: 'INV-2026-00205',
      seller_id: OTHER_USER_ID,
      customer_id: CUSTOMER_A_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 9.76,
      total_usd: 9.76,
      total_khr: 40000,
      fx_rate_snapshot: 4100,
    },
  };
}

function makeInitialShipments(salesById: Record<string, Record<string, unknown>>) {
  return [
    {
      id: SHIPMENT_A_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000201',
      sale_id: SALE_CUST_A_ID,
      cod_amount_khr: 50000,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: null,
      net_payout_khr: 49500,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_CUST_A_ID],
    },
    {
      id: SHIPMENT_B_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000202',
      sale_id: SALE_CUST_B_ID,
      cod_amount_khr: 44000,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: null,
      net_payout_khr: 43500,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_CUST_B_ID],
    },
    {
      id: SHIPMENT_WALKIN_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000203',
      sale_id: SALE_WALKIN_ID,
      cod_amount_khr: 54000,
      expected_courier_fee_khr: 600,
      actual_courier_fee_khr: null,
      net_payout_khr: 53400,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_WALKIN_ID],
    },
    {
      id: SHIPMENT_FAILED_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000204',
      sale_id: SALE_FAILED_ID,
      cod_amount_khr: 30000,
      expected_courier_fee_khr: 300,
      actual_courier_fee_khr: null,
      net_payout_khr: 29700,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_FAILED_ID],
    },
    {
      id: SHIPMENT_OTHER_SELLER_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000205',
      sale_id: SALE_OTHER_SELLER_ID,
      cod_amount_khr: 40000,
      expected_courier_fee_khr: 400,
      actual_courier_fee_khr: null,
      net_payout_khr: 39600,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_OTHER_SELLER_ID],
    },
  ];
}

const mockState: MockState = {
  roleKey: 'cashier',
  rolePermissions: ['pos.access', 'cod.waybill.manage', 'reports.view'],
  batchSchemaMissing: false,
  salesById: makeInitialSales(),
  shipments: [],
  batches: [],
  rpcCalls: [],
  auditLogs: [],
};

function makeFakeJwt(sessionId = 'sess-payout'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: sessionId }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const eqFilters: Record<string, unknown> = {};
  const neqFilters: Record<string, unknown> = {};
  const inFilters: Record<string, unknown[]> = {};
  let insertPayload: Record<string, unknown> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let withCount = false;

  const resolveResult = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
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
          username: 'cashier_payout',
          email: 'payout@retailpro.test',
          full_name_en: 'Payout Staff',
          full_name_km: 'បុគ្គលិកទូទាត់',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: {
            role_key: mockState.roleKey,
            name_en: mockState.roleKey,
            name_km: mockState.roleKey,
            role_permissions: mockState.rolePermissions.map((k) => ({
              permissions: { permission_key: k },
            })),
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
    if (table === 'user_permission_overrides' || table === 'stock_count_sessions') {
      return { data: [], count: 0, error: null };
    }
    if (table === 'warehouses') {
      return { data: { id: '33333333-3333-4333-8333-333333333333' }, error: null };
    }
    if (table === 'system_settings') {
      return {
        data: {
          store_name_en: 'RetailPro',
          store_name_km: 'RetailPro',
          exchange_rate_usd_to_khr: 4100,
          default_currency: 'USD',
        },
        error: null,
      };
    }
    if (table === 'shipping_providers') {
      return {
        data: {
          id: JTE_PROVIDER_ID,
          code: 'JTE',
          name_en: 'J&T Express',
          name_km: 'J&T Express',
          is_active: true,
        },
        error: null,
      };
    }
    if (table === 'courier_fee_rules') {
      return {
        data: {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          shipping_provider_id: JTE_PROVIDER_ID,
          rule_name: 'J&T 1% Standard',
          fee_pct: 1,
          rounding_step_khr: 100,
          rounding_mode: 'CEIL',
          min_fee_khr: 0,
          max_fee_khr: null,
          tolerance_khr: 100,
          effective_from: '2026-01-01',
          is_active: true,
        },
        error: null,
      };
    }
    if (table === 'payment_methods') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      const methods: Record<string, Record<string, unknown>> = {
        [BANK_METHOD_ID]: {
          id: BANK_METHOD_ID,
          code: 'ABA_KHQR',
          name_en: 'ABA Bank Transfer',
          name_km: 'ផ្ទេរប្រាក់ ABA',
          ledger_account_code: '1020',
          affects_cash_session: false,
          supports_usd: true,
          supports_khr: true,
          is_active: true,
        },
        [CASH_METHOD_ID]: {
          id: CASH_METHOD_ID,
          code: 'CASH',
          name_en: 'Cash',
          name_km: 'សាច់ប្រាក់',
          ledger_account_code: '1010',
          affects_cash_session: true,
          supports_usd: true,
          supports_khr: true,
          is_active: true,
        },
      };
      return { data: targetId ? (methods[targetId] ?? null) : null, error: null };
    }
    if (table === 'cash_sessions') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      const sessions: Record<string, Record<string, unknown>> = {
        [OWNED_CASH_SESSION_ID]: {
          id: OWNED_CASH_SESSION_ID,
          status: 'OPEN',
          opened_by: USER_ID,
        },
        [OTHER_CASH_SESSION_ID]: {
          id: OTHER_CASH_SESSION_ID,
          status: 'OPEN',
          opened_by: OTHER_USER_ID,
        },
      };
      return { data: targetId ? (sessions[targetId] ?? null) : null, error: null };
    }
    if (table === 'ledger_accounts') {
      return {
        data: [{ code: '6030' }, { code: '1020' }, { code: '1010' }],
        error: null,
      };
    }
    if (table === 'courier_shipments') {
      if (updatePayload && eqFilters.id) {
        const idx = mockState.shipments.findIndex((s) => s.id === eqFilters.id);
        if (idx >= 0) {
          mockState.shipments[idx] = { ...mockState.shipments[idx], ...updatePayload };
        }
        return { data: mockState.shipments[idx] ?? null, error: null };
      }

      const filtered = mockState.shipments.filter((s) => {
        for (const [col, val] of Object.entries(eqFilters)) {
          if (s[col] !== val) return false;
        }
        for (const [col, val] of Object.entries(neqFilters)) {
          if (s[col] === val) return false;
        }
        for (const [col, arr] of Object.entries(inFilters)) {
          if (!arr.includes(s[col])) return false;
        }
        return true;
      });
      return { data: filtered, error: null };
    }
    if (table === 'courier_payout_batches') {
      if (mockState.batchSchemaMissing) {
        return {
          data: null,
          error: {
            code: 'PGRST205',
            message: "Could not find the table 'public.courier_payout_batches' in the schema cache",
          },
        };
      }
      if (insertPayload) {
        const created = {
          id: `ffffffff-ffff-4fff-8fff-${String(mockState.batches.length + 1).padStart(12, '0')}`,
          ...insertPayload,
          shipping_providers: {
            id: JTE_PROVIDER_ID,
            code: 'JTE',
            name_en: 'J&T Express',
            name_km: 'J&T Express',
          },
          payment_methods: {
            id: String(insertPayload.payment_method_id),
            code: insertPayload.payment_method_id === CASH_METHOD_ID ? 'CASH' : 'ABA_KHQR',
            name_en: 'ABA Bank Transfer',
            name_km: 'ផ្ទេរប្រាក់ ABA',
          },
          created_at: new Date().toISOString(),
        };
        mockState.batches.unshift(created);
        return { data: created, error: null };
      }
      if (eqFilters.idempotency_key) {
        const found = mockState.batches.find(
          (b) => b.idempotency_key === eqFilters.idempotency_key,
        );
        return { data: found ?? null, error: null };
      }
      return {
        data: mockState.batches,
        count: withCount ? mockState.batches.length : undefined,
        error: null,
      };
    }
    if (table === 'audit_logs') {
      if (insertPayload) mockState.auditLogs.push(insertPayload);
      return { data: null, error: null };
    }
    return { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string }) => {
      if (opts?.count) withCount = true;
      return chain;
    },
    insert: (payload: Record<string, unknown>) => {
      insertPayload = payload;
      return chain;
    },
    update: (payload: Record<string, unknown>) => {
      updatePayload = payload;
      return chain;
    },
    eq: (col: string, val: unknown) => {
      eqFilters[col] = val;
      return chain;
    },
    neq: (col: string, val: unknown) => {
      neqFilters[col] = val;
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      inFilters[col] = vals;
      return chain;
    },
    is: () => chain,
    gte: () => chain,
    lte: () => chain,
    or: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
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
    rpc: async (fn: string, params: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, params });
      if (fn === 'generate_next_document_number') {
        const paySeq = mockState.rpcCalls.filter(
          (c) => c.fn === 'generate_next_document_number',
        ).length;
        return { data: `PAY-2026-${String(paySeq).padStart(5, '0')}`, error: null };
      }
      if (fn === 'create_unified_payment_atomic') {
        const seq = mockState.rpcCalls.filter(
          (c) => c.fn === 'create_unified_payment_atomic',
        ).length;
        return { data: `99999999-0000-4000-8000-${String(seq).padStart(12, '0')}`, error: null };
      }
      if (fn === 'post_balanced_journal_entry') {
        return { data: '77777777-0000-4000-8000-000000000001', error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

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
  invalidateAuthCache();
  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'reports.view'];
  mockState.batchSchemaMissing = false;
  mockState.salesById = makeInitialSales();
  mockState.shipments = makeInitialShipments(mockState.salesById);
  mockState.batches = [];
  mockState.rpcCalls = [];
  mockState.auditLogs = [];
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

async function makeSamplePayoutXlsxBase64(): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Payout');
  sheet.addRow([
    'No',
    'Ship Date',
    'Bill No.',
    'Barcode/AWB',
    'FB Page Name',
    'Recipient',
    'Phone',
    'Weight',
    'Delivery Fee',
    'Original COD',
    'J&T Fee 1%',
    'Net Paid Amount',
    'Payout Date',
    'Status',
  ]);
  sheet.addRow([
    1,
    '2026-06-29',
    'B14-001',
    'J01000000201',
    'FB Main',
    'Cust A',
    '012111111',
    '1KG',
    6200,
    50000,
    500,
    49500,
    '2026-06-30',
    'Paid',
  ]);
  sheet.addRow([
    2,
    '2026-06-29',
    'B14-002',
    'J01000000202',
    'FB Main',
    'Cust B',
    '012222222',
    '1KG',
    6200,
    44000,
    500,
    43500,
    '2026-06-30',
    'Paid',
  ]);
  sheet.addRow([
    3,
    '2026-06-29',
    'B14-003',
    'J01000000203',
    'FB Main',
    'Walk-in COD',
    '012333333',
    '1KG',
    6200,
    54000,
    600,
    53400,
    '2026-06-30',
    'Paid',
  ]);
  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf).toString('base64');
}

describe('Courier Payout Import & Batch Settlement API (/api/shipments/*)', () => {
  it('enforces auth & permissions and parses real .xlsx payout preview', async () => {
    const token = makeFakeJwt();
    const base64 = await makeSamplePayoutXlsxBase64();

    mockState.rolePermissions = ['pos.access'];
    const denied = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fileBase64: base64, filename: 'jt.xlsx' }),
    });
    expect(denied.status).toBe(403);

    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    const badFile = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileBase64: Buffer.from('not-an-excel-file').toString('base64'),
        filename: 'bad.xlsx',
      }),
    });
    expect(badFile.status).toBe(400);

    const previewRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: base64,
        filename: 'jt-payout.xlsx',
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      ok: boolean;
      summary: { matchedCount: number; eligibleNetPayoutKhr: number };
      rows: Array<{ awbNumber: string; matchStatus: string; invoiceNumber: string }>;
    };
    expect(previewJson.ok).toBe(true);
    expect(previewJson.summary.matchedCount).toBe(3);
    expect(previewJson.summary.eligibleNetPayoutKhr).toBe(146400);
    expect(previewJson.rows.map((r) => r.matchStatus)).toEqual([
      'MATCHED',
      'MATCHED',
      'MATCHED',
    ]);
  });

  it('settles multi-customer COD invoices grouped by customer_id, updates shipments, posts 6030 fee JE, and replays idempotently', async () => {
    const token = makeFakeJwt();
    const payload = {
      idempotencyKey: 'payout-batch-test-001',
      shippingProviderId: JTE_PROVIDER_ID,
      payoutDate: '2026-06-30',
      paymentMethodId: BANK_METHOD_ID,
      courierFxRate: 4100,
      sourceFilename: 'jt-payout.xlsx',
      items: [
        {
          shipmentId: SHIPMENT_A_ID,
          reportedCodKhr: 50000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 49500,
          varianceReasons: [],
        },
        {
          shipmentId: SHIPMENT_B_ID,
          reportedCodKhr: 44000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 43500,
          varianceReasons: [],
        },
        {
          shipmentId: SHIPMENT_WALKIN_ID,
          reportedCodKhr: 54000,
          reportedCourierFeeKhr: 600,
          reportedNetPaidKhr: 53400,
          varianceReasons: [],
        },
      ],
    };

    const res = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      ok: boolean;
      settledCount: number;
      paymentIds: string[];
      batch: {
        id: string;
        batchNumber: string;
        totalShipments: number;
        totalCodKhr: number;
        totalCourierFeeKhr: number;
        totalNetPayoutKhr: number;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.settledCount).toBe(3);
    expect(body.paymentIds).toHaveLength(3); // Customer A, Customer B, Walk-in
    expect(body.batch.totalShipments).toBe(3);
    expect(body.batch.totalCodKhr).toBe(148000);
    expect(body.batch.totalCourierFeeKhr).toBe(1600);
    expect(body.batch.totalNetPayoutKhr).toBe(146400);

    const paymentRpcs = mockState.rpcCalls.filter(
      (c) => c.fn === 'create_unified_payment_atomic',
    );
    expect(paymentRpcs).toHaveLength(3);
    expect(paymentRpcs.map((c) => c.params.p_idempotency_key)).toEqual([
      `payout-batch-test-001:cust:${CUSTOMER_A_ID}`,
      `payout-batch-test-001:cust:${CUSTOMER_B_ID}`,
      'payout-batch-test-001:cust:walkin',
    ]);

    const jeRpc = mockState.rpcCalls.find((c) => c.fn === 'post_balanced_journal_entry');
    expect(jeRpc).toBeDefined();
    expect(jeRpc?.params.p_source_type).toBe('SHIPPING_COST');
    expect(jeRpc?.params.p_dedupe_key).toBe(`COURIER_PAYOUT_FEE:${body.batch.id}`);
    const jeLines = jeRpc?.params.p_lines as Array<{ accountCode: string; debitUsd: number; creditUsd: number }>;
    expect(jeLines[0]?.accountCode).toBe('6030');
    expect(jeLines[1]?.accountCode).toBe('1020');

    const updatedShipmentA = mockState.shipments.find((s) => s.id === SHIPMENT_A_ID);
    expect(updatedShipmentA?.reconciliation_status).toBe('SETTLED');
    expect(updatedShipmentA?.payout_batch_id).toBe(body.batch.id);
    expect(updatedShipmentA?.actual_courier_fee_khr).toBe(500);

    expect(mockState.auditLogs.some((a) => (a.metadata as { event?: string })?.event === 'COURIER_PAYOUT_BATCH_SETTLED')).toBe(true);

    // Idempotent replay with same idempotencyKey
    const replay = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as { idempotentReplay?: boolean; batch: { id: string } };
    expect(replayJson.idempotentReplay).toBe(true);
    expect(replayJson.batch.id).toBe(body.batch.id);
    // No duplicate payment RPCs fired
    expect(
      mockState.rpcCalls.filter((c) => c.fn === 'create_unified_payment_atomic'),
    ).toHaveLength(3);
  });

  it('enforces cash session ownership for CASH method, blocks FAILED COD orders, and enforces seller ownership', async () => {
    const token = makeFakeJwt();

    // 1. CASH without open session -> 400
    const missingSession = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-cash-missing-001',
        payoutDate: '2026-06-30',
        paymentMethodId: CASH_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(missingSession.status).toBe(400);

    // 2. CASH with another user's cash session -> 403
    const foreignSession = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-cash-foreign-001',
        payoutDate: '2026-06-30',
        paymentMethodId: CASH_METHOD_ID,
        cashSessionId: OTHER_CASH_SESSION_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(foreignSession.status).toBe(403);

    // 3. FAILED COD order -> 400
    const failedCod = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-failed-cod-001',
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_FAILED_ID,
            reportedCodKhr: 30000,
            reportedCourierFeeKhr: 300,
            reportedNetPaidKhr: 29700,
          },
        ],
      }),
    });
    expect(failedCod.status).toBe(400);

    // 4. Cashier settling another seller's shipment -> 403
    const otherSeller = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-other-seller-001',
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(otherSeller.status).toBe(403);

    // 5. Manager with sales.void can settle another seller's shipment cleanly using owned cash session
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void'];
    invalidateAuthCache();

    const managerOwnedCash = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-mgr-owned-cash-001',
        payoutDate: '2026-06-30',
        paymentMethodId: CASH_METHOD_ID,
        cashSessionId: OWNED_CASH_SESSION_ID,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(managerOwnedCash.status).toBe(201);
  });

  it('GET /api/shipments/payout-batches handles schemaPending gracefully and returns settled batches', async () => {
    const token = makeFakeJwt();

    mockState.batchSchemaMissing = true;
    const pendingRes = await fetch(`${baseUrl}/api/shipments/payout-batches`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { schemaPending?: boolean; batches: unknown[] };
    expect(pendingJson.schemaPending).toBe(true);
    expect(pendingJson.batches).toEqual([]);

    mockState.batchSchemaMissing = false;
    await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-list-check-001',
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });

    const listRes = await fetch(`${baseUrl}/api/shipments/payout-batches`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      batches: Array<{ batchNumber: string; totalNetPayoutKhr: number }>;
    };
    expect(listJson.ok).toBe(true);
    expect(listJson.batches).toHaveLength(1);
    expect(listJson.batches[0]?.totalNetPayoutKhr).toBe(49500);
  });
});
