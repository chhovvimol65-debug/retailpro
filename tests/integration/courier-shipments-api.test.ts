import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const SALE_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_SALE_ID = '66666666-6666-4666-8666-666666666666';
const JTE_PROVIDER_ID = '77777777-7777-4777-8777-777777777777';

interface MockShipmentRow {
  id: string;
  shipping_provider_id: string;
  sale_id: string | null;
  awb_number: string;
  waybill_sorting_code: string | null;
  fb_page_name: string | null;
  ship_date: string;
  label_printed_at: string | null;
  hub_code: string | null;
  service_code: string | null;
  delivery_branch: string | null;
  branch_phone: string | null;
  recipient_name_waybill: string | null;
  recipient_phone_waybill: string | null;
  recipient_address_waybill: string | null;
  sender_info_waybill: string | null;
  shipping_fee_payment_type: string;
  weight_kg: number | null;
  delivery_fee_khr: number;
  cod_amount_khr: number;
  cod_amount_usd: number | null;
  courier_fx_rate: number | null;
  retailpro_fx_rate_snapshot: number | null;
  expected_courier_fee_khr: number;
  actual_courier_fee_khr: number | null;
  net_payout_khr: number;
  payout_date: string | null;
  source: string;
  barcode_top_awb: string | null;
  barcode_bottom_awb: string | null;
  triple_check_passed: boolean;
  review_status: string;
  reconciliation_status: string;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  shipping_providers?: {
    id: string;
    code: string;
    name_en: string;
    name_km: string;
  } | null;
  sales?: {
    id: string;
    invoice_number: string;
    seller_id?: string | null;
    status: string;
    delivery_status: string | null;
    amount_collected_at: string | null;
  } | null;
}

interface MockState {
  roleKey: string;
  rolePermissions: string[];
  salesById: Record<string, Record<string, unknown>>;
  shipments: MockShipmentRow[];
  auditLogs: Array<Record<string, unknown>>;
  saleUpdates: Array<Record<string, unknown>>;
}

const initialSales = (): Record<string, Record<string, unknown>> => ({
  [SALE_ID]: {
    id: SALE_ID,
    invoice_number: 'INV-2026-00101',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'PENDING_DISPATCH',
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Sok Dara',
    customer_phone_snapshot: '092741806',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [OTHER_SALE_ID]: {
    id: OTHER_SALE_ID,
    invoice_number: 'INV-2026-00102',
    seller_id: OTHER_USER_ID,
    status: 'COMPLETED',
    delivery_status: null,
    shipping_provider_id: JTE_PROVIDER_ID,
    courier_name: 'J&T Express',
    customer_name_snapshot: 'Chanthy',
    customer_phone_snapshot: '012345678',
    customer_address_snapshot: 'Siem Reap',
    fx_rate_snapshot: 4100,
  },
});

const mockState: MockState = {
  roleKey: 'cashier',
  rolePermissions: ['pos.access', 'cod.waybill.manage'],
  salesById: initialSales(),
  shipments: [],
  auditLogs: [],
  saleUpdates: [],
};

function makeFakeJwt(sessionId = 'sess-shipments'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: sessionId }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const eqFilters: Record<string, unknown> = {};
  const neqFilters: Record<string, unknown> = {};
  const gtFilters: Record<string, number> = {};
  let orSearch: string | null = null;
  let insertPayload: Record<string, unknown> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let withCount = false;

  const matchesShipment = (row: MockShipmentRow): boolean => {
    for (const [k, v] of Object.entries(eqFilters)) {
      if ((row as unknown as Record<string, unknown>)[k] !== v) return false;
    }
    for (const [k, v] of Object.entries(neqFilters)) {
      if ((row as unknown as Record<string, unknown>)[k] === v) return false;
    }
    for (const [k, v] of Object.entries(gtFilters)) {
      if (Number((row as unknown as Record<string, unknown>)[k] ?? 0) <= v) return false;
    }
    if (orSearch) {
      const m = orSearch.match(/%([^%]+)%/);
      const q = (m?.[1] ?? '').toLowerCase();
      if (q) {
        const hay = [
          row.awb_number,
          row.waybill_sorting_code ?? '',
          row.fb_page_name ?? '',
          row.recipient_name_waybill ?? '',
          row.recipient_phone_waybill ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
    }
    return true;
  };

  const resolveResult = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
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
          username: 'cashier_waybill',
          email: 'waybill@retailpro.test',
          full_name_en: 'Waybill Staff',
          full_name_km: 'បុគ្គលិកដឹកជញ្ជូន',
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
    if (table === 'user_permission_overrides') {
      return { data: [], error: null };
    }
    if (table === 'warehouses') {
      return {
        data: { id: '33333333-3333-4333-8333-333333333333' },
        error: null,
      };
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
      if (eqFilters.id && eqFilters.id !== JTE_PROVIDER_ID) {
        return { data: null, error: null };
      }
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
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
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
          shipping_providers: {
            id: JTE_PROVIDER_ID,
            code: 'JTE',
            name_en: 'J&T Express',
            name_km: 'J&T Express',
          },
        },
        error: null,
      };
    }
    if (table === 'sales') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      if (updatePayload && targetId) {
        mockState.saleUpdates.push({ id: targetId, ...updatePayload });
        if (mockState.salesById[targetId]) {
          mockState.salesById[targetId] = {
            ...mockState.salesById[targetId],
            ...updatePayload,
          };
        }
        return { data: mockState.salesById[targetId] ?? null, error: null };
      }
      if (targetId) {
        return { data: mockState.salesById[targetId] ?? null, error: null };
      }
      return { data: Object.values(mockState.salesById), error: null };
    }
    if (table === 'courier_shipments') {
      if (insertPayload) {
        const now = new Date().toISOString();
        const linkedSale = insertPayload.sale_id
          ? mockState.salesById[String(insertPayload.sale_id)]
          : null;
        const created: MockShipmentRow = {
          id: `cccccccc-cccc-4ccc-8ccc-${String(mockState.shipments.length + 1).padStart(12, '0')}`,
          ...(insertPayload as Omit<MockShipmentRow, 'id' | 'created_at' | 'updated_at'>),
          created_at: now,
          updated_at: now,
          shipping_providers: {
            id: JTE_PROVIDER_ID,
            code: 'JTE',
            name_en: 'J&T Express',
            name_km: 'J&T Express',
          },
          sales: linkedSale
            ? {
                id: String(linkedSale.id),
                invoice_number: String(linkedSale.invoice_number),
                seller_id: linkedSale.seller_id ? String(linkedSale.seller_id) : null,
                status: String(linkedSale.status),
                delivery_status: linkedSale.delivery_status
                  ? String(linkedSale.delivery_status)
                  : null,
                amount_collected_at: null,
              }
            : null,
        };
        mockState.shipments.push(created);
        return { data: created, error: null };
      }

      if (updatePayload) {
        const targetId = eqFilters.id ? String(eqFilters.id) : null;
        const idx = mockState.shipments.findIndex((s) => s.id === targetId);
        if (idx === -1) return { data: null, error: null };
        mockState.shipments[idx] = {
          ...mockState.shipments[idx]!,
          ...updatePayload,
        };
        return { data: mockState.shipments[idx]!, error: null };
      }

      const filtered = mockState.shipments.filter(matchesShipment);
      if (eqFilters.id || eqFilters.awb_number || eqFilters.sale_id) {
        return { data: filtered[0] ?? null, error: null };
      }
      return {
        data: filtered,
        count: withCount ? filtered.length : undefined,
        error: null,
      };
    }
    if (table === 'audit_logs') {
      if (insertPayload) {
        mockState.auditLogs.push(insertPayload);
      }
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
    gt: (col: string, val: number) => {
      gtFilters[col] = val;
      return chain;
    },
    gte: () => chain,
    lte: () => chain,
    is: () => chain,
    in: () => chain,
    or: (expr: string) => {
      orSearch = expr;
      return chain;
    },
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
    rpc: async () => ({ data: null, error: null }),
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
  mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
  mockState.salesById = initialSales();
  mockState.shipments = [];
  mockState.auditLogs = [];
  mockState.saleUpdates = [];
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('Courier Shipments Phase 1 API (/api/shipments*)', () => {
  it('blocks unauthenticated requests and missing cod.waybill.manage permission', async () => {
    const noAuth = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(noAuth.status).toBe(401);

    mockState.rolePermissions = ['pos.access'];
    const noPerm = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        awbNumber: 'J01438165915',
      }),
    });
    expect(noPerm.status).toBe(403);
  });

  it('blocks cashier from attaching waybill to another seller invoice', async () => {
    const res = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: OTHER_SALE_ID,
        awbNumber: 'J01438165915',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
      }),
    });
    expect(res.status).toBe(403);
  });

  it('rejects triple-check barcode mismatch with 400 WAYBILL_AWB_MISMATCH', async () => {
    const res = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438165915',
        barcodeTopAwb: 'J01438165915',
        barcodeBottomAwb: 'J01438165999',
        source: 'SCAN',
      }),
    });
    const body = (await res.json()) as { error?: { code?: string } };
    expect(res.status).toBe(400);
    expect(body.error?.code).toBe('WAYBILL_AWB_MISMATCH');
  });

  it('attaches PP_CASH + COD waybill, computes 1% CEIL fee, populates courier on sale, and blocks duplicates', async () => {
    const createRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: ' j01438165915 ',
        barcodeTopAwb: 'J01438165915',
        barcodeBottomAwb: 'J01438165915',
        waybillSortingCode: 'A21-185-203',
        fbPageName: 'RetailPro Bags KH',
        shipDate: '2026-12-03',
        shippingFeePaymentType: 'PP_CASH',
        weightKg: 1,
        deliveryFeeKhr: 6200,
        codAmountKhr: 48000,
        source: 'SCAN',
      }),
    });
    const createdBody = (await createRes.json()) as {
      ok: boolean;
      shipment: {
        id: string;
        awbNumber: string;
        tripleCheckPassed: boolean;
        expectedCourierFeeKhr: number;
        netPayoutKhr: number;
        deliveryFeeKhr: number;
        codAmountKhr: number;
      };
    };

    expect(createRes.status).toBe(201);
    expect(createdBody.shipment.awbNumber).toBe('J01438165915');
    expect(createdBody.shipment.tripleCheckPassed).toBe(true);
    expect(createdBody.shipment.deliveryFeeKhr).toBe(6200);
    expect(createdBody.shipment.codAmountKhr).toBe(48000);
    expect(createdBody.shipment.expectedCourierFeeKhr).toBe(500);
    expect(createdBody.shipment.netPayoutKhr).toBe(47500);
    expect(mockState.saleUpdates).toHaveLength(1);
    expect(mockState.auditLogs.some((a) => a.action === 'CREATE')).toBe(true);

    // Duplicate AWB blocked with 409
    const dupAwb = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        awbNumber: 'J01438165915',
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
      }),
    });
    expect(dupAwb.status).toBe(409);

    // Duplicate waybill on same sale blocked with 409
    const dupSale = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438165988',
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
      }),
    });
    expect(dupSale.status).toBe(409);
  });

  it('supports non-COD prepaid parcel (COD = 0), PATCH settled guard, filtering, and XLSX export', async () => {
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void', 'reports.export'];

    // Create prepaid parcel (COD = 0, PP_CASH = 6200)
    const prepaidRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: OTHER_SALE_ID,
        awbNumber: 'J01438165777',
        waybillSortingCode: 'A21-185-203',
        shipDate: '2026-12-03',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
      }),
    });
    const prepaidBody = (await prepaidRes.json()) as {
      shipment: { id: string; expectedCourierFeeKhr: number; netPayoutKhr: number };
    };
    expect(prepaidRes.status).toBe(201);
    expect(prepaidBody.shipment.expectedCourierFeeKhr).toBe(0);
    expect(prepaidBody.shipment.netPayoutKhr).toBe(0);

    // Update COD + mark SETTLED
    const patchRes = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        codAmountKhr: 54000,
        reconciliationStatus: 'SETTLED',
        payoutDate: '2026-12-04',
      }),
    });
    const patchedBody = (await patchRes.json()) as {
      shipment: { expectedCourierFeeKhr: number; netPayoutKhr: number; reconciliationStatus: string };
    };
    expect(patchRes.status).toBe(200);
    expect(patchedBody.shipment.expectedCourierFeeKhr).toBe(600);
    expect(patchedBody.shipment.netPayoutKhr).toBe(53400);
    expect(patchedBody.shipment.reconciliationStatus).toBe('SETTLED');

    // Settled shipment blocks COD modification
    const settledBlocked = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ codAmountKhr: 10000 }),
    });
    expect(settledBlocked.status).toBe(400);

    // List with search & paymentFilter=COD
    const listRes = await fetch(
      `${baseUrl}/api/shipments?paymentFilter=COD&search=J01438165777`,
      {
        headers: { Authorization: `Bearer ${makeFakeJwt()}` },
      },
    );
    const listBody = (await listRes.json()) as {
      shipments: Array<{ awbNumber: string }>;
      summary: { totalCodKhr: number };
    };
    expect(listRes.status).toBe(200);
    expect(listBody.shipments).toHaveLength(1);
    expect(listBody.summary.totalCodKhr).toBe(54000);

    // Export requires reports.export
    const exportOk = await fetch(`${baseUrl}/api/shipments/export`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(exportOk.status).toBe(200);
    expect(exportOk.headers.get('content-type')).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    const exportBuf = Buffer.from(await exportOk.arrayBuffer());
    expect(exportBuf.length).toBeGreaterThan(1000);

    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    const exportForbidden = await fetch(`${baseUrl}/api/shipments/export`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(exportForbidden.status).toBe(403);
  });
});
