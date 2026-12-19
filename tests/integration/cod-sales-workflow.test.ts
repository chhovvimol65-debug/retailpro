import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
const SALE_ID = '55555555-5555-4555-8555-555555555555';
const SHIPPING_PROVIDER_ID = '77777777-7777-4777-8777-777777777777';
const CASH_SESSION_ID = '88888888-8888-4888-8888-888888888888';
const CASH_METHOD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BANK_METHOD_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PAYMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VOID_REQ_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

interface MockSaleRow {
  id: string;
  invoice_number: string;
  status: string;
  delivery_status: string | null;
  courier_name: string | null;
  shipping_provider_id: string | null;
  amount_collected_at: string | null;
  failed_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
  customer_id: string | null;
  seller_id: string | null;
  paid_usd: number;
  outstanding_usd: number;
  total_usd: number;
  sale_items?: unknown[];
  sale_payments?: unknown[];
}

interface MockSaleItemRow {
  id: string;
  sale_id: string;
  quantity_pcs: number;
  returned_qty_pcs: number;
  unit_price_usd_snapshot: number;
}

interface MockState {
  roleKey: string;
  rolePermissions: string[];
  allowCreditSale: boolean;
  codRequireWaybillBeforeDispatch: boolean;
  codViaCourierMethodAvailable: boolean;
  activeWaybillRow: {
    id: string;
    awb_number: string;
    review_status: string;
    received_at?: string | null;
    received_by?: string | null;
    received_note?: string | null;
  } | null;
  cashSessionRow: { id: string; status: string; opened_by: string } | null;
  shippingProviderRow: {
    id: string;
    code?: string;
    name_en: string;
    awb_pattern?: string | null;
    is_active: boolean;
  } | null;
  saleRow: MockSaleRow | null;
  salesList: MockSaleRow[] | null;
  saleItemRows: MockSaleItemRow[];
  voidReqRow: {
    id: string;
    sale_id: string;
    requested_by: string;
    status: string;
  } | null;
  existingPaymentRow: { id: string; payment_number: string } | null;
  codReturnRow: {
    id: string;
    sale_id: string;
    return_number: string;
    inspection_status: 'PENDING_INSPECTION' | 'CONFIRMED';
    inspected_condition: 'AVAILABLE' | 'DAMAGED' | null;
  } | null;
  attachWaybillRpcErrorOnce: { code?: string; message: string } | null;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  saleUpdates: Array<Record<string, unknown>>;
  customerUpdates: Array<Record<string, unknown>>;
  waybillUpdates: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
}

const defaultSaleRow = (): MockSaleRow => ({
  id: SALE_ID,
  invoice_number: 'INV-2026-00088',
  status: 'COD',
  delivery_status: 'PENDING_DISPATCH',
  courier_name: 'J&T Express',
  shipping_provider_id: SHIPPING_PROVIDER_ID,
  amount_collected_at: null,
  customer_id: null,
  seller_id: USER_ID,
  paid_usd: 0,
  outstanding_usd: 50,
  total_usd: 50,
  sale_items: [],
  sale_payments: [],
});

const defaultSaleItemRows = (): MockSaleItemRow[] => [
  {
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    sale_id: SALE_ID,
    quantity_pcs: 2,
    returned_qty_pcs: 0,
    unit_price_usd_snapshot: 25,
  },
];

const mockState: MockState = {
  roleKey: 'cashier',
  rolePermissions: ['pos.access'],
  allowCreditSale: false,
  codRequireWaybillBeforeDispatch: true,
  codViaCourierMethodAvailable: true,
  activeWaybillRow: null,
  cashSessionRow: {
    id: CASH_SESSION_ID,
    status: 'OPEN',
    opened_by: USER_ID,
  },
  shippingProviderRow: {
    id: SHIPPING_PROVIDER_ID,
    code: 'JTE',
    name_en: 'J&T Express',
    awb_pattern: '^J[0-9]{11}$',
    is_active: true,
  },
  saleRow: defaultSaleRow(),
  salesList: null,
  saleItemRows: defaultSaleItemRows(),
  voidReqRow: {
    id: VOID_REQ_ID,
    sale_id: SALE_ID,
    requested_by: OTHER_USER_ID,
    status: 'PENDING_APPROVAL',
  },
  existingPaymentRow: null,
  codReturnRow: null,
  attachWaybillRpcErrorOnce: null,
  rpcCalls: [],
  saleUpdates: [],
  customerUpdates: [],
  waybillUpdates: [],
  auditLogs: [],
};

function makeFakeJwt(sessionId = 'sess-cod'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: sessionId })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const filters: Record<string, unknown> = {};
  const neqFilters: Record<string, unknown> = {};
  const isFilters: Record<string, unknown> = {};
  let orExpr: string | null = null;
  let insertPayload: Record<string, unknown> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let headCount = false;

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
          username: 'cashier_cod',
          email: 'cod@retailpro.test',
          full_name_en: 'COD Cashier',
          full_name_km: 'អ្នកគិតលុយ COD',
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
    if (table === 'stock_count_sessions') {
      return { count: 0, data: null, error: null };
    }
    if (table === 'warehouses') {
      return { data: { id: WAREHOUSE_ID }, error: null };
    }
    if (table === 'system_settings') {
      return {
        data: {
          exchange_rate_usd_to_khr: 4100,
          cod_require_waybill_before_dispatch: mockState.codRequireWaybillBeforeDispatch,
          cod_no_waybill_overdue_hours: 24,
          courier_payout_reconciliation_enabled: false,
        },
        error: null,
      };
    }
    if (table === 'role_discount_limits') {
      return {
        data: {
          allow_wholesale_price: false,
          allow_credit_sale: mockState.allowCreditSale,
          max_discount_pct: 5,
          max_discount_usd: 10,
        },
        error: null,
      };
    }
    if (table === 'product_variants') {
      return {
        data: [
          {
            id: VARIANT_ID,
            sku: 'SKU-COD-01',
            is_active: true,
            current_wac_usd: 12,
            products: {
              id: '12121212-1212-4121-8121-121212121212',
              is_active: true,
              retail_price_usd: 25,
              retail_price_khr: 102500,
              wholesale_price_usd: 20,
              wholesale_price_khr: 82000,
            },
          },
        ],
        error: null,
      };
    }
    if (table === 'shipping_providers') {
      return { data: mockState.shippingProviderRow, error: null };
    }
    if (table === 'cash_sessions') {
      if (filters.id && mockState.cashSessionRow && filters.id !== mockState.cashSessionRow.id) {
        return { data: null, error: null };
      }
      return { data: mockState.cashSessionRow, error: null };
    }
    if (table === 'payment_methods') {
      if (filters.id === CASH_METHOD_ID) {
        return {
          data: { id: CASH_METHOD_ID, code: 'CASH', affects_cash_session: true, is_active: true },
          error: null,
        };
      }
      if (filters.id === BANK_METHOD_ID) {
        return {
          data: { id: BANK_METHOD_ID, code: 'ABA', affects_cash_session: false, is_active: true },
          error: null,
        };
      }
      if (filters.code === 'COD_VIA_COURIER' && mockState.codViaCourierMethodAvailable) {
        return {
          data: {
            id: 'efefefef-efef-4fef-8fef-efefefefefef',
            code: 'COD_VIA_COURIER',
            affects_cash_session: false,
            is_active: true,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    }
    if (table === 'customers') {
      if (updatePayload) {
        mockState.customerUpdates.push({ id: filters.id ?? null, ...updatePayload });
        return { data: { id: filters.id ?? null, ...updatePayload }, error: null };
      }
      if (filters.id) {
        return { data: { id: filters.id, phone: '012345678' }, error: null };
      }
      return { data: null, error: null };
    }
    if (table === 'courier_shipments') {
      if (updatePayload) {
        mockState.waybillUpdates.push({ sale_id: filters.sale_id ?? null, ...updatePayload });
        return { data: mockState.activeWaybillRow, error: null };
      }
      if (
        neqFilters.review_status &&
        mockState.activeWaybillRow?.review_status === neqFilters.review_status
      ) {
        return { data: null, error: null };
      }
      return { data: mockState.activeWaybillRow, error: null };
    }
    if (table === 'payments') {
      if (filters.idempotency_key) {
        return { data: mockState.existingPaymentRow, error: null };
      }
      return { data: null, error: null };
    }
    if (table === 'sales') {
      if (updatePayload) {
        mockState.saleUpdates.push(updatePayload);
        if (mockState.saleRow) {
          mockState.saleRow = {
            ...mockState.saleRow,
            ...updatePayload,
          } as MockSaleRow;
        }
        return { data: mockState.saleRow, error: null };
      }
      if (filters.idempotency_key) {
        return { data: null, error: null };
      }
      if (headCount) {
        return { count: mockState.salesList ? mockState.salesList.length : 1, data: null, error: null };
      }
      if (mockState.salesList && !filters.id) {
        const list = mockState.salesList.filter((row) => {
          for (const [k, v] of Object.entries(filters)) {
            if ((row as unknown as Record<string, unknown>)[k] !== v) return false;
          }
          for (const [k, v] of Object.entries(neqFilters)) {
            if ((row as unknown as Record<string, unknown>)[k] === v) return false;
          }
          for (const [k, v] of Object.entries(isFilters)) {
            const val = (row as unknown as Record<string, unknown>)[k] ?? null;
            if (val !== v) return false;
          }
          if (orExpr === 'status.eq.COD,delivery_status.not.is.null') {
            if (row.status !== 'COD' && row.delivery_status === null) return false;
          }
          return true;
        });
        return { data: list, error: null };
      }
      return { data: mockState.saleRow, error: null };
    }
    if (table === 'sale_items') {
      return { data: mockState.saleItemRows, error: null };
    }
    if (table === 'sales_returns') {
      if (mockState.codReturnRow) {
        return { data: mockState.codReturnRow, error: null };
      }
      return { data: { return_number: 'RET-2026-00011' }, error: null };
    }
    if (table === 'sale_void_requests') {
      return { data: mockState.voidReqRow, error: null };
    }
    if (table === 'audit_logs') {
      if (insertPayload) {
        mockState.auditLogs.push(insertPayload);
      }
      return { data: null, error: null };
    }
    return headCount ? { count: 0, data: null, error: null } : { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) headCount = true;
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
      filters[col] = val;
      return chain;
    },
    neq: (col: string, val: unknown) => {
      neqFilters[col] = val;
      return chain;
    },
    in: () => chain,
    is: (col: string, val: unknown) => {
      isFilters[col] = val;
      return chain;
    },
    not: () => chain,
    or: (expr: string) => {
      orExpr = expr;
      return chain;
    },
    order: () => chain,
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
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      if (fn === 'generate_next_document_number') {
        return { data: 'PAY-2026-00042', error: null };
      }
      if (fn === 'create_unified_payment_atomic') {
        if (mockState.saleRow && mockState.saleRow.status === 'COD') {
          mockState.saleRow = {
            ...mockState.saleRow,
            status: 'COMPLETED',
            delivery_status:
              mockState.saleRow.delivery_status === 'PENDING_DISPATCH' ||
              mockState.saleRow.delivery_status === 'DISPATCHED'
                ? 'COLLECTED'
                : mockState.saleRow.delivery_status,
            paid_usd: mockState.saleRow.total_usd,
            outstanding_usd: 0,
            amount_collected_at: new Date().toISOString(),
          };
        }
        return { data: PAYMENT_ID, error: null };
      }
      if (fn === 'create_sales_return_atomic') {
        if (mockState.saleRow) {
          mockState.saleRow = {
            ...mockState.saleRow,
            outstanding_usd: 0,
            status: 'COMPLETED',
          };
        }
        return { data: 'ffffffff-ffff-4fff-8fff-ffffffffffff', error: null };
      }
      if (fn === 'create_cod_pending_return_atomic') {
        mockState.codReturnRow = {
          id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
          sale_id: String(args.p_sale_id ?? SALE_ID),
          return_number: 'RET-2026-00012',
          inspection_status: 'PENDING_INSPECTION',
          inspected_condition: null,
        };
        return { data: 'ffffffff-ffff-4fff-8fff-ffffffffffff', error: null };
      }
      if (fn === 'confirm_cod_return_atomic') {
        const alreadyConfirmed = mockState.codReturnRow?.inspection_status === 'CONFIRMED';
        const debtCleared = alreadyConfirmed ? 0 : Number(mockState.saleRow?.outstanding_usd ?? 0);
        if (!alreadyConfirmed && mockState.saleRow) {
          mockState.saleRow = {
            ...mockState.saleRow,
            outstanding_usd: 0,
            status: 'COMPLETED',
            delivery_status: 'RETURNED',
          };
        }
        if (mockState.codReturnRow) {
          mockState.codReturnRow = {
            ...mockState.codReturnRow,
            inspection_status: 'CONFIRMED',
            inspected_condition: (args.p_target_condition as 'AVAILABLE' | 'DAMAGED') ?? 'AVAILABLE',
          };
        }
        return {
          data: [
            {
              sales_return_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
              target_condition: String(args.p_target_condition ?? 'AVAILABLE'),
              debt_cleared_usd: debtCleared,
              idempotent_replay: alreadyConfirmed,
            },
          ],
          error: null,
        };
      }
      if (fn === 'confirm_pos_checkout') {
        return { data: SALE_ID, error: null };
      }
      if (fn === 'attach_courier_waybill_atomic') {
        if (mockState.attachWaybillRpcErrorOnce) {
          const err = mockState.attachWaybillRpcErrorOnce;
          mockState.attachWaybillRpcErrorOnce = null;
          return { data: null, error: err };
        }
        const awb = String(args.p_awb_number ?? '');
        const payload = (args.p_payload ?? {}) as Record<string, unknown>;
        mockState.activeWaybillRow = {
          id: 'wb-inline-1',
          awb_number: awb,
          review_status: String(payload.review_status ?? 'LINKED'),
        };
        return {
          data: {
            shipmentId: 'wb-inline-1',
            saleAutoTransitioned: false,
            saleDeliveryStatus: 'PENDING_DISPATCH',
          },
          error: null,
        };
      }
      if (fn === 'mark_cod_received_atomic') {
        if (mockState.saleRow?.status === 'VOIDED' || mockState.saleRow?.status === 'VOID_PENDING') {
          return {
            data: null,
            error: {
              message:
                'VALIDATION_FAILED: Cannot confirm Recipient Received on a voided or void-pending invoice',
            },
          };
        }
        if (
          mockState.saleRow?.delivery_status === 'FAILED' ||
          mockState.saleRow?.delivery_status === 'RETURNED'
        ) {
          return {
            data: null,
            error: {
              message:
                'VALIDATION_FAILED: Cannot confirm Recipient Received when parcel is FAILED or RETURNED',
            },
          };
        }
        const activeWb =
          mockState.activeWaybillRow && mockState.activeWaybillRow.review_status !== 'REJECTED'
            ? mockState.activeWaybillRow
            : null;
        const approvedWb = Boolean(
          activeWb && (activeWb.review_status === 'APPROVED' || activeWb.review_status === 'LINKED'),
        );
        const overrideReason =
          typeof args.p_override_no_waybill_reason === 'string' &&
          args.p_override_no_waybill_reason.trim()
            ? args.p_override_no_waybill_reason.trim()
            : null;
        if (activeWb && !approvedWb && !overrideReason) {
          return {
            data: null,
            error: {
              message: `VALIDATION_FAILED: Active courier waybill (${activeWb.awb_number}) requires review approval`,
            },
          };
        }
        if (!activeWb && mockState.codRequireWaybillBeforeDispatch && !overrideReason) {
          return {
            data: null,
            error: {
              message:
                'VALIDATION_FAILED: This COD order has no active waybill yet; attach/approve a waybill first or provide an override reason',
            },
          };
        }
        const nowIso = new Date().toISOString();
        if (!approvedWb && overrideReason) {
          mockState.auditLogs.push({
            record_id: String(args.p_sale_id ?? SALE_ID),
            metadata: { event: 'COD_DISPATCH_NO_WAYBILL_OVERRIDE' },
          });
        }
        if (mockState.saleRow) {
          mockState.saleRow = {
            ...mockState.saleRow,
            status: 'COMPLETED',
            delivery_status: 'COLLECTED',
            paid_usd: mockState.saleRow.total_usd,
            outstanding_usd: 0,
            amount_collected_at: nowIso,
          };
        }
        if (activeWb) {
          const note = typeof args.p_notes === 'string' ? args.p_notes : null;
          mockState.activeWaybillRow = {
            ...activeWb,
            received_at: nowIso,
            received_by: USER_ID,
            received_note: note,
          };
          mockState.waybillUpdates.push({
            sale_id: String(args.p_sale_id ?? SALE_ID),
            received_at: nowIso,
            received_by: USER_ID,
            received_note: note,
          });
        }
        mockState.auditLogs.push({
          record_id: String(args.p_sale_id ?? SALE_ID),
          metadata: { event: 'COD_RECIPIENT_RECEIVED' },
        });
        return {
          data: [
            {
              payment_id: PAYMENT_ID,
              payment_number: 'PAY-2026-00042',
              received_at: activeWb ? nowIso : null,
              received_by: activeWb ? USER_ID : null,
              received_note: activeWb ? (args.p_notes ?? null) : null,
              awb_number: activeWb?.awb_number ?? null,
              idempotent_replay: false,
            },
          ],
          error: null,
        };
      }
      if (fn === 'mark_cod_not_received_atomic') {
        const outcome = String(args.p_outcome ?? 'FAILED');
        const hasItems = Array.isArray(args.p_items) && args.p_items.length > 0;
        let returnId: string | null = null;
        let inspectionStatus: string | null = null;
        if (outcome === 'RETURNED' && hasItems) {
          returnId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
          inspectionStatus = 'PENDING_INSPECTION';
          mockState.codReturnRow = {
            id: returnId,
            sale_id: String(args.p_sale_id ?? SALE_ID),
            return_number: 'RET-2026-00012',
            inspection_status: 'PENDING_INSPECTION',
            inspected_condition: null,
          };
        }
        if (mockState.saleRow) {
          mockState.saleRow = {
            ...mockState.saleRow,
            delivery_status: outcome,
            failed_at: outcome === 'FAILED' ? new Date().toISOString() : mockState.saleRow.failed_at,
          };
        }
        mockState.auditLogs.push({
          record_id: String(args.p_sale_id ?? SALE_ID),
          metadata: { event: 'COD_NOT_RECEIVED' },
        });
        return {
          data: [
            {
              sale_id: String(args.p_sale_id ?? SALE_ID),
              outcome,
              auto_restock_return_id: returnId,
              inspection_status: inspectionStatus,
              idempotent_replay: false,
            },
          ],
          error: null,
        };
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
  mockState.rolePermissions = ['pos.access'];
  mockState.allowCreditSale = false;
  mockState.codRequireWaybillBeforeDispatch = true;
  mockState.codViaCourierMethodAvailable = true;
  mockState.activeWaybillRow = null;
  mockState.cashSessionRow = {
    id: CASH_SESSION_ID,
    status: 'OPEN',
    opened_by: USER_ID,
  };
  mockState.shippingProviderRow = {
    id: SHIPPING_PROVIDER_ID,
    code: 'JTE',
    name_en: 'J&T Express',
    awb_pattern: '^J[0-9]{11}$',
    is_active: true,
  };
  mockState.saleRow = defaultSaleRow();
  mockState.salesList = null;
  mockState.saleItemRows = defaultSaleItemRows();
  mockState.voidReqRow = {
    id: VOID_REQ_ID,
    sale_id: SALE_ID,
    requested_by: OTHER_USER_ID,
    status: 'PENDING_APPROVAL',
  };
  mockState.existingPaymentRow = null;
  mockState.codReturnRow = null;
  mockState.attachWaybillRpcErrorOnce = null;
  mockState.rpcCalls = [];
  mockState.saleUpdates = [];
  mockState.customerUpdates = [];
  mockState.waybillUpdates = [];
  mockState.auditLogs = [];
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro COD Order Creation, Delivery Tracking & Settlement', () => {
  it('allows cashier without credit permission to create a walk-in COD invoice with courier & recipient details', async () => {
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-checkout-0001',
        paymentMode: 'COD',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        shippingProviderId: SHIPPING_PROVIDER_ID,
        courierName: 'J&T Express',
        recipientName: 'Sok Dara',
        recipientPhone: '012 345 678',
        recipientAddress: 'Street 271, Phnom Penh',
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [],
      }),
    });

    expect(res.status).toBe(201);
    expect(mockState.rpcCalls).toHaveLength(1);
    expect(mockState.rpcCalls[0]?.fn).toBe('confirm_pos_checkout');
    expect(mockState.rpcCalls[0]?.args.p_is_cod).toBe(true);
    expect(mockState.rpcCalls[0]?.args.p_courier_name).toBe('J&T Express');
    expect(mockState.rpcCalls[0]?.args.p_recipient_name).toBe('Sok Dara');
    expect(mockState.rpcCalls[0]?.args.p_recipient_phone).toBe('012 345 678');
  });

  it('rejects COD checkout missing courier or walk-in recipient phone before RPC', async () => {
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-checkout-invalid-0002',
        paymentMode: 'COD',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        courierName: '',
        recipientName: 'Walk-in',
        recipientPhone: '',
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [],
      }),
    });

    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('VALIDATION_FAILED');
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('updates COD delivery status and blocks updates on COLLECTED or VOIDED invoices', async () => {
    const token = makeFakeJwt();
    mockState.activeWaybillRow = { id: 'wb-1', awb_number: 'J01438165915', review_status: 'LINKED' };

    const transitRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deliveryStatus: 'IN_TRANSIT',
        courierName: 'Virak Buntham',
      }),
    });
    expect(transitRes.status).toBe(200);
    expect(mockState.saleUpdates[0]?.delivery_status).toBe('IN_TRANSIT');
    expect(mockState.saleUpdates[0]?.courier_name).toBe('Virak Buntham');

    // Schema must reject setting COLLECTED directly via status update
    const collectedViaStatusRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'COLLECTED' }),
    });
    expect(collectedViaStatusRes.status).toBe(400);

    // Collected or VOIDED invoice cannot mutate delivery status
    mockState.saleRow = {
      ...defaultSaleRow(),
      status: 'COMPLETED',
      delivery_status: 'COLLECTED',
      paid_usd: 50,
      outstanding_usd: 0,
    };
    const blockedRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'FAILED' }),
    });
    expect(blockedRes.status).toBe(400);
  });

  it('enforces owned cash session for CASH COD collection, settles walk-in COD via bank without session, and blocks overpayment', async () => {
    const token = makeFakeJwt();

    // 1. CASH without cashSessionId -> 400 VALIDATION_FAILED
    const noCashSessRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-collect-no-session',
        paymentMethodId: CASH_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 50,
      }),
    });
    expect(noCashSessRes.status).toBe(400);
    expect(((await noCashSessRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // 2. CASH with another user's cashSessionId -> 403 AUTH_FORBIDDEN
    mockState.cashSessionRow = {
      id: CASH_SESSION_ID,
      status: 'OPEN',
      opened_by: OTHER_USER_ID,
    };
    const foreignSessRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-collect-foreign-session',
        paymentMethodId: CASH_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 50,
        cashSessionId: CASH_SESSION_ID,
      }),
    });
    expect(foreignSessRes.status).toBe(403);
    expect(((await foreignSessRes.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );

    // 3. Overpayment above remaining balance -> 400 OVERPAYMENT_FORBIDDEN
    const overpayRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-collect-overpay',
        paymentMethodId: BANK_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 75,
      }),
    });
    expect(overpayRes.status).toBe(409);
    expect(((await overpayRes.json()) as { error: { code: string } }).error.code).toBe(
      'OVERPAYMENT_FORBIDDEN',
    );
    expect(mockState.rpcCalls).toHaveLength(0);

    // 4. Bank transfer for walk-in COD without cash session -> 201 OK & calls create_unified_payment_atomic
    const bankOkRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-collect-bank-ok',
        paymentMethodId: BANK_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 50,
        referenceNo: 'ABA-COD-991',
      }),
    });
    expect(bankOkRes.status).toBe(201);
    const payRpc = mockState.rpcCalls.find((c) => c.fn === 'create_unified_payment_atomic');
    expect(payRpc).toBeTruthy();
    expect(payRpc?.args.p_customer_id).toBeNull();
    expect(payRpc?.args.p_cash_session_id).toBeNull();
    expect(payRpc?.args.p_payment_scope).toBe('CUSTOMER_RECEIPT');
  });

  it('blocks cash /cod-collect when an active courier waybill exists while still permitting REJECTED/walk-in COD collection', async () => {
    const token = makeFakeJwt();
    mockState.activeWaybillRow = {
      id: 'wb-active-guard',
      awb_number: 'J01438165001',
      review_status: 'LINKED',
    };

    const blockedRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-collect-blocked-by-waybill',
        paymentMethodId: CASH_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 50,
        cashSessionId: CASH_SESSION_ID,
      }),
    });
    expect(blockedRes.status).toBe(400);
    const blockedJson = (await blockedRes.json()) as {
      error: { code: string; message: string };
    };
    expect(blockedJson.error.code).toBe('VALIDATION_FAILED');
    expect(blockedJson.error.message).toContain('J01438165001');
    expect(mockState.rpcCalls.filter((c) => c.fn === 'create_unified_payment_atomic')).toHaveLength(0);

    // Rejected waybill should NOT block walk-in cash COD collection
    mockState.activeWaybillRow = {
      id: 'wb-rejected-only',
      awb_number: 'J01438165002',
      review_status: 'REJECTED',
    };
    const walkInOkRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-collect-after-rejected-wb',
        paymentMethodId: BANK_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 50,
      }),
    });
    expect(walkInOkRes.status).toBe(201);
    expect(mockState.rpcCalls.filter((c) => c.fn === 'create_unified_payment_atomic')).toHaveLength(1);
  });

  it('restores status to COD when rejecting a void request on a COD invoice', async () => {
    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'sales.void'];
    mockState.saleRow = {
      ...defaultSaleRow(),
      status: 'VOID_PENDING',
      delivery_status: 'FAILED',
      paid_usd: 0,
      outstanding_usd: 50,
    };

    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sale-voids/${VOID_REQ_ID}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: 'Courier confirmed package returned safely' }),
    });

    expect(res.status).toBe(200);
    expect(mockState.saleUpdates.some((u) => u.status === 'COD')).toBe(true);
  });

  it('blocks cashiers from modifying COD delivery status on another seller invoice, while allowing managers', async () => {
    mockState.saleRow = {
      ...defaultSaleRow(),
      seller_id: OTHER_USER_ID,
    };

    const cashierToken = makeFakeJwt();
    const deniedRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cashierToken}`,
      },
      body: JSON.stringify({ deliveryStatus: 'IN_TRANSIT' }),
    });
    expect(deniedRes.status).toBe(403);
    const deniedJson = (await deniedRes.json()) as { error: { code: string } };
    expect(deniedJson.error.code).toBe('AUTH_FORBIDDEN');
    expect(mockState.saleUpdates).toHaveLength(0);

    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'sales.void'];
    mockState.activeWaybillRow = { id: 'wb-2', awb_number: 'J01438165916', review_status: 'LINKED' };

    const managerRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cashierToken}`,
      },
      body: JSON.stringify({ deliveryStatus: 'DELIVERED' }),
    });
    expect(managerRes.status).toBe(200);
    expect(mockState.saleUpdates.some((u) => u.delivery_status === 'DELIVERED')).toBe(true);
  });

  it('stamps failed_at on FAILED, blocks cod-collect until re-dispatched, and filters stuck COD orders', async () => {
    const token = makeFakeJwt();
    mockState.saleRow = {
      ...defaultSaleRow(),
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 45,
      total_usd: 45,
      paid_usd: 0,
    };

    const failRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deliveryStatus: 'FAILED',
        notes: 'Customer unreachable by phone',
      }),
    });

    expect(failRes.status).toBe(200);
    const failJson = (await failRes.json()) as {
      ok: boolean;
      autoRestockReturnId: string | null;
      sale: MockSaleRow;
    };
    expect(failJson.autoRestockReturnId).toBeNull();
    expect(failJson.sale.delivery_status).toBe('FAILED');
    expect(typeof failJson.sale.failed_at).toBe('string');
    expect(failJson.sale.outstanding_usd).toBe(45);
    expect(mockState.rpcCalls).toHaveLength(0);

    // Collection must be blocked while delivery_status === FAILED
    const blockedCollectRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-collect`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-col-fail-blocked-01',
        paymentMethodId: BANK_METHOD_ID,
        currencyCode: 'USD',
        amountOriginal: 45,
      }),
    });
    expect(blockedCollectRes.status).toBe(400);
    expect(((await blockedCollectRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // Re-dispatching to IN_TRANSIT clears failed_at
    mockState.activeWaybillRow = { id: 'wb-3', awb_number: 'J01438165917', review_status: 'LINKED' };
    const redispatchRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'IN_TRANSIT' }),
    });
    expect(redispatchRes.status).toBe(200);
    const redispatchJson = (await redispatchRes.json()) as { sale: MockSaleRow };
    expect(redispatchJson.sale.failed_at).toBeNull();

    // GET /api/sales?codStuckDays=7 filters stuck FAILED / IN_TRANSIT rows only
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const twoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    mockState.salesList = [
      {
        ...defaultSaleRow(),
        id: '11111111-1111-4111-8111-000000000001',
        invoice_number: 'COD-STUCK-FAILED',
        delivery_status: 'FAILED',
        failed_at: tenDaysAgo,
        updated_at: twoDaysAgo,
        created_at: tenDaysAgo,
      },
      {
        ...defaultSaleRow(),
        id: '11111111-1111-4111-8111-000000000002',
        invoice_number: 'COD-FRESH-FAILED',
        delivery_status: 'FAILED',
        failed_at: twoDaysAgo,
        updated_at: twoDaysAgo,
        created_at: twoDaysAgo,
      },
      {
        ...defaultSaleRow(),
        id: '11111111-1111-4111-8111-000000000003',
        invoice_number: 'COD-STUCK-TRANSIT',
        delivery_status: 'IN_TRANSIT',
        failed_at: null,
        updated_at: tenDaysAgo,
        created_at: tenDaysAgo,
      },
    ];

    const stuckRes = await fetch(`${baseUrl}/api/sales?codStuckDays=7`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(stuckRes.status).toBe(200);
    const stuckJson = (await stuckRes.json()) as {
      ok: boolean;
      stuckCodCount: number;
      sales: MockSaleRow[];
    };
    expect(stuckJson.stuckCodCount).toBe(2);
    expect(stuckJson.sales.map((s) => s.invoice_number)).toEqual([
      'COD-STUCK-FAILED',
      'COD-STUCK-TRANSIT',
    ]);
  });

  it('places COD RETURNED items into RETURN_PENDING without clearing receivable, supports idempotent repeat, and enforces warehouse inspection RBAC/ownership', async () => {
    const token = makeFakeJwt();
    mockState.saleRow = {
      ...defaultSaleRow(),
      outstanding_usd: 45,
      total_usd: 45,
      paid_usd: 0,
    };

    // 1. Owner cashier marks COD RETURNED -> creates RETURN_PENDING return, receivable stays open
    const returnRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deliveryStatus: 'RETURNED',
        notes: 'Customer declined parcel',
      }),
    });

    expect(returnRes.status).toBe(200);
    const returnJson = (await returnRes.json()) as {
      ok: boolean;
      autoRestockReturnId: string | null;
      inspectionStatus: string | null;
      sale: MockSaleRow;
    };
    expect(returnJson.autoRestockReturnId).toBe('ffffffff-ffff-4fff-8fff-ffffffffffff');
    expect(returnJson.inspectionStatus).toBe('PENDING_INSPECTION');
    expect(returnJson.sale.outstanding_usd).toBe(45);

    const retRpc = mockState.rpcCalls.find((c) => c.fn === 'create_cod_pending_return_atomic');
    expect(retRpc).toBeTruthy();
    expect(retRpc?.args.p_sale_id).toBe(SALE_ID);
    expect(retRpc?.args.p_cash_session_id).toBeNull();
    expect(retRpc?.args.p_items).toEqual([
      {
        saleItemId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        stockCondition: 'AVAILABLE',
        quantityPcs: 2,
        refundUsd: 0,
        debtReductionUsd: 45,
      },
    ]);
    expect(mockState.saleUpdates.some((u) => u.delivery_status === 'RETURNED')).toBe(true);

    // 2. Idempotent repeat RETURNED call does NOT invoke RPC a second time
    const repeatReturnRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'RETURNED' }),
    });
    expect(repeatReturnRes.status).toBe(200);
    const repeatJson = (await repeatReturnRes.json()) as {
      idempotentReplay?: boolean;
      autoRestockReturnId?: string | null;
    };
    expect(repeatJson.idempotentReplay).toBe(true);
    expect(repeatJson.autoRestockReturnId).toBe('ffffffff-ffff-4fff-8fff-ffffffffffff');
    expect(mockState.rpcCalls.filter((c) => c.fn === 'create_cod_pending_return_atomic')).toHaveLength(1);

    // 3. Already RETURNED invoice cannot move back to IN_TRANSIT
    const postReturnRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'IN_TRANSIT' }),
    });
    expect(postReturnRes.status).toBe(400);

    // 4. Cashier cannot call POST /cod-return/confirm (lacks inventory.adjust/approve)
    const cashierConfirmRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-return/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ targetCondition: 'AVAILABLE' }),
    });
    expect(cashierConfirmRes.status).toBe(403);
    expect(((await cashierConfirmRes.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );

    // 5. Invoice owner with stock_keeper role cannot self-confirm their own COD return
    invalidateAuthCache();
    mockState.roleKey = 'stock_keeper';
    mockState.rolePermissions = ['inventory.view', 'inventory.adjust'];
    const ownerKeeperRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-return/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ targetCondition: 'AVAILABLE' }),
    });
    expect(ownerKeeperRes.status).toBe(403);
    expect(((await ownerKeeperRes.json()) as { error: { code: string } }).error.code).toBe(
      'SELF_APPROVAL_FORBIDDEN',
    );

    // 6. Non-owner stock_keeper confirms COD return -> clears receivable & moves stock to AVAILABLE
    mockState.saleRow = {
      ...mockState.saleRow!,
      seller_id: OTHER_USER_ID,
    };
    const keeperConfirmRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-return/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ targetCondition: 'AVAILABLE', notes: 'Verified intact at WH-MAIN' }),
    });
    expect(keeperConfirmRes.status).toBe(200);
    const keeperConfirmJson = (await keeperConfirmRes.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      targetCondition: string;
      debtClearedUsd: number;
      sale: MockSaleRow;
    };
    expect(keeperConfirmJson.idempotentReplay).toBe(false);
    expect(keeperConfirmJson.targetCondition).toBe('AVAILABLE');
    expect(keeperConfirmJson.debtClearedUsd).toBe(45);
    expect(keeperConfirmJson.sale.outstanding_usd).toBe(0);

    // 7. Repeat confirmation is idempotent (no double restock or double debt clear)
    const repeatConfirmRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-return/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ targetCondition: 'AVAILABLE' }),
    });
    expect(repeatConfirmRes.status).toBe(200);
    const repeatConfirmJson = (await repeatConfirmRes.json()) as {
      idempotentReplay: boolean;
      debtClearedUsd: number;
    };
    expect(repeatConfirmJson.idempotentReplay).toBe(true);
    expect(repeatConfirmJson.debtClearedUsd).toBe(0);

    // 8. Active Admin CAN confirm COD return into DAMAGED even if they were the invoice seller
    invalidateAuthCache();
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['inventory.view', 'inventory.adjust', 'inventory.approve'];
    mockState.saleRow = {
      ...defaultSaleRow(),
      seller_id: USER_ID,
      delivery_status: 'RETURNED',
      outstanding_usd: 45,
    };
    mockState.codReturnRow = {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      sale_id: SALE_ID,
      return_number: 'RET-2026-00012',
      inspection_status: 'PENDING_INSPECTION',
      inspected_condition: null,
    };
    const adminConfirmRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-return/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ targetCondition: 'DAMAGED', notes: 'Box crushed in transit' }),
    });
    expect(adminConfirmRes.status).toBe(200);
    const adminConfirmJson = (await adminConfirmRes.json()) as {
      targetCondition: string;
      debtClearedUsd: number;
    };
    expect(adminConfirmJson.targetCondition).toBe('DAMAGED');
    expect(adminConfirmJson.debtClearedUsd).toBe(45);
  });

  it('blocks auto-restock on COD RETURNED if partial payment already exists', async () => {
    const token = makeFakeJwt();
    mockState.saleRow = {
      ...defaultSaleRow(),
      paid_usd: 10,
      outstanding_usd: 40,
    };

    const res = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'RETURNED' }),
    });

    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('aligns COD delivery_status to RETURNED when POST /api/sales-returns clears remaining COD balance', async () => {
    const token = makeFakeJwt();
    mockState.saleRow = {
      ...defaultSaleRow(),
      delivery_status: 'FAILED',
      outstanding_usd: 50,
    };

    const res = await fetch(`${baseUrl}/api/sales-returns`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        saleId: SALE_ID,
        reason: 'Courier returned failed COD parcel',
        items: [
          {
            saleItemId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
            stockCondition: 'AVAILABLE',
            quantityPcs: 2,
            refundUsd: 0,
            debtReductionUsd: 50,
          },
        ],
      }),
    });

    expect(res.status).toBe(201);
    expect(mockState.saleUpdates.some((u) => u.delivery_status === 'RETURNED')).toBe(true);
  });

  it('enforces cod_require_waybill_before_dispatch on IN_TRANSIT/DELIVERED and audits manager override', async () => {
    const token = makeFakeJwt();
    mockState.activeWaybillRow = null;
    mockState.codRequireWaybillBeforeDispatch = true;

    // 1. Cashier without active waybill is blocked
    const blockedRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deliveryStatus: 'IN_TRANSIT' }),
    });
    expect(blockedRes.status).toBe(400);
    expect(((await blockedRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // 2. Cashier supplying override reason still gets 403 AUTH_FORBIDDEN
    const cashierOverrideRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deliveryStatus: 'IN_TRANSIT',
        overrideNoWaybillReason: 'Driver took physical label manually',
      }),
    });
    expect(cashierOverrideRes.status).toBe(403);
    expect(((await cashierOverrideRes.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );

    // 3. Manager with cod.received.confirm can override with reason -> 200 + audited
    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.received.confirm', 'cod.variance.approve'];

    const managerOverrideRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deliveryStatus: 'IN_TRANSIT',
        overrideNoWaybillReason: 'Urgent same-day delivery before photo upload',
      }),
    });
    expect(managerOverrideRes.status).toBe(200);
    expect(
      mockState.auditLogs.some((a) => {
        const meta = a.metadata as Record<string, unknown> | undefined;
        return meta?.event === 'COD_DISPATCH_NO_WAYBILL_OVERRIDE';
      }),
    ).toBe(true);
  });

  it('books COD Recipient Received atomically via mark_cod_received_atomic and enforces review, status & RBAC rules', async () => {
    const token = makeFakeJwt();
    mockState.activeWaybillRow = { id: 'wb-recv', awb_number: 'J01438165990', review_status: 'LINKED' };
    mockState.cashSessionRow = null; // Must succeed with ZERO cash session touched or required

    // 1. Cashier lacks cod.received.confirm -> 403 on both endpoints
    const cashierRecvRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ idempotencyKey: 'cod-recv-unauth-1' }),
    });
    expect(cashierRecvRes.status).toBe(403);

    const cashierNotRecvRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-not-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ outcome: 'FAILED', reason: 'Unreachable' }),
    });
    expect(cashierNotRecvRes.status).toBe(403);

    // 2. Manager with unapproved DRAFT_AI waybill is blocked unless override reason is supplied
    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.received.confirm'];
    mockState.activeWaybillRow = { id: 'wb-draft', awb_number: 'J01438165991', review_status: 'DRAFT_AI' };

    const draftBlockedRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ idempotencyKey: 'cod-recv-draft-1' }),
    });
    expect(draftBlockedRes.status).toBe(400);

    // 3. Manager approves / links waybill and confirms Recipient Received -> atomic RPC called
    mockState.activeWaybillRow = { id: 'wb-recv', awb_number: 'J01438165990', review_status: 'LINKED' };
    const recvOkRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-recv-ok-001',
        notes: 'Courier confirmed customer paid 50 USD',
      }),
    });
    expect(recvOkRes.status).toBe(201);
    const recvJson = (await recvOkRes.json()) as {
      ok: boolean;
      paymentMethodCode: string;
      receivedAt?: string | null;
    };
    expect(recvJson.paymentMethodCode).toBe('COD_VIA_COURIER');
    expect(typeof recvJson.receivedAt).toBe('string');
    const atomicRecvRpc = mockState.rpcCalls.find((c) => c.fn === 'mark_cod_received_atomic');
    expect(atomicRecvRpc).toBeTruthy();
    expect(atomicRecvRpc?.args).toMatchObject({
      p_sale_id: SALE_ID,
      p_idempotency_key: 'cod-recv-ok-001',
      p_notes: 'Courier confirmed customer paid 50 USD',
      p_actor_user_id: USER_ID,
      p_override_no_waybill_reason: null,
    });
    expect(
      mockState.waybillUpdates.some(
        (u) =>
          u.sale_id === SALE_ID &&
          typeof u.received_at === 'string' &&
          u.received_by === USER_ID &&
          u.received_note === 'Courier confirmed customer paid 50 USD',
      ),
    ).toBe(true);
    expect(
      mockState.auditLogs.some(
        (a) => (a.metadata as Record<string, unknown> | undefined)?.event === 'COD_RECIPIENT_RECEIVED',
      ),
    ).toBe(true);

    // 4. Idempotent replay when payment key already exists -> does not invoke RPC again
    mockState.existingPaymentRow = { id: PAYMENT_ID, payment_number: 'PAY-2026-00042' };
    const replayRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ idempotencyKey: 'cod-recv-ok-001' }),
    });
    expect(replayRes.status).toBe(200);
    expect(((await replayRes.json()) as { idempotentReplay?: boolean }).idempotentReplay).toBe(true);
    expect(mockState.rpcCalls.filter((c) => c.fn === 'mark_cod_received_atomic')).toHaveLength(1);

    // 5. Override allowed on DRAFT_AI/no-waybill when overrideNoWaybillReason is provided
    mockState.existingPaymentRow = null;
    mockState.saleRow = defaultSaleRow();
    mockState.activeWaybillRow = { id: 'wb-draft', awb_number: 'J01438165991', review_status: 'DRAFT_AI' };
    const overrideRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-recv-override-001',
        overrideNoWaybillReason: 'Manager verified customer payment screenshot',
      }),
    });
    expect(overrideRes.status).toBe(201);
    expect(
      mockState.auditLogs.some(
        (a) =>
          (a.metadata as Record<string, unknown> | undefined)?.event ===
          'COD_DISPATCH_NO_WAYBILL_OVERRIDE',
      ),
    ).toBe(true);

    // 6. VOIDED, FAILED, and RETURNED sales cannot be confirmed Recipient Received
    mockState.activeWaybillRow = { id: 'wb-recv', awb_number: 'J01438165990', review_status: 'LINKED' };
    for (const badState of [
      { status: 'VOIDED', delivery_status: 'PENDING_DISPATCH' },
      { status: 'COD', delivery_status: 'FAILED' },
      { status: 'COD', delivery_status: 'RETURNED' },
    ]) {
      mockState.saleRow = { ...defaultSaleRow(), ...badState };
      const badRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-received`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ idempotencyKey: `cod-recv-bad-${badState.status}-${badState.delivery_status}` }),
      });
      expect(badRes.status).toBe(400);
    }

    // 7. Manager marks Not Received / Returned -> invokes mark_cod_not_received_atomic
    mockState.existingPaymentRow = null;
    mockState.saleRow = defaultSaleRow();
    const notRecvRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/cod-not-received`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        outcome: 'RETURNED',
        reason: 'Recipient refused COD parcel',
      }),
    });
    expect(notRecvRes.status).toBe(200);
    const notRecvJson = (await notRecvRes.json()) as {
      ok: boolean;
      inspectionStatus: string | null;
      autoRestockReturnId: string | null;
    };
    expect(notRecvJson.inspectionStatus).toBe('PENDING_INSPECTION');
    expect(notRecvJson.autoRestockReturnId).toBe('ffffffff-ffff-4fff-8fff-ffffffffffff');
    const retRpc = mockState.rpcCalls.find((c) => c.fn === 'mark_cod_not_received_atomic');
    expect(retRpc).toBeTruthy();
    expect(retRpc?.args).toMatchObject({
      p_sale_id: SALE_ID,
      p_outcome: 'RETURNED',
      p_actor_user_id: USER_ID,
    });
  });

  it('filters GET /api/sales by saleCategory=INSTANT vs saleCategory=COD cleanly', async () => {
    const token = makeFakeJwt();
    mockState.salesList = [
      {
        ...defaultSaleRow(),
        id: '11111111-1111-4111-8111-000000000101',
        invoice_number: 'INV-INSTANT-01',
        status: 'COMPLETED',
        delivery_status: null,
      },
      {
        ...defaultSaleRow(),
        id: '11111111-1111-4111-8111-000000000102',
        invoice_number: 'INV-COD-01',
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
      },
      {
        ...defaultSaleRow(),
        id: '11111111-1111-4111-8111-000000000103',
        invoice_number: 'INV-COD-COLLECTED-01',
        status: 'COMPLETED',
        delivery_status: 'COLLECTED',
      },
    ];

    const instantRes = await fetch(`${baseUrl}/api/sales?saleCategory=INSTANT`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(instantRes.status).toBe(200);
    const instantJson = (await instantRes.json()) as { sales: MockSaleRow[] };
    expect(instantJson.sales.map((s) => s.invoice_number)).toEqual(['INV-INSTANT-01']);

    const codRes = await fetch(`${baseUrl}/api/sales?saleCategory=COD`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(codRes.status).toBe(200);
    const codJson = (await codRes.json()) as { sales: MockSaleRow[] };
    expect(codJson.sales.map((s) => s.invoice_number)).toEqual([
      'INV-COD-01',
      'INV-COD-COLLECTED-01',
    ]);
  });

  it('supports recipientFbName + inline waybill on COD checkout (including partial-attach warning fallback) and nonfinancial FB sync', async () => {
    const customerId = 'abababab-abab-4bab-8bab-abababababab';
    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void'];
    const token = makeFakeJwt();

    // 1. COD checkout with recipientFbName and valid inline manual waybill -> links shipment + updates customer FB name
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-inline-wb-001',
        customerId,
        recipientName: 'Srey Leak',
        recipientPhone: '0882888448',
        recipientAddress: 'Prey Veng',
        recipientFbName: 'Leak Shop FB',
        shippingProviderId: SHIPPING_PROVIDER_ID,
        paymentMode: 'COD',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [],
        waybill: {
          shippingProviderId: SHIPPING_PROVIDER_ID,
          awbNumber: 'J01437995428',
          shipDate: '2026-12-14',
          codAmountKhr: 205000,
          deliveryFeeKhr: 6200,
          waybillImageFileId: '12121212-1212-4121-8121-121212121212',
          source: 'MANUAL',
          notes: 'Fragile item',
        },
      }),
    });
    expect(res.status).toBe(201);
    const json = (await res.json()) as {
      ok: boolean;
      waybillAttachError?: string | null;
      sale: { active_waybill?: { awbNumber: string } | null };
    };
    expect(json.waybillAttachError).toBeUndefined();
    expect(json.sale.active_waybill?.awbNumber).toBe('J01437995428');

    const checkoutRpc = mockState.rpcCalls.find((c) => c.fn === 'confirm_pos_checkout');
    expect(checkoutRpc).toBeTruthy();
    expect(checkoutRpc?.args.p_recipient_fb_name).toBe('Leak Shop FB');

    const wbRpc = mockState.rpcCalls.find((c) => c.fn === 'attach_courier_waybill_atomic');
    expect(wbRpc).toBeTruthy();
    expect((wbRpc?.args.p_payload as Record<string, unknown>)?.recipient_fb_name).toBe(
      'Leak Shop FB',
    );
    expect((wbRpc?.args.p_payload as Record<string, unknown>)?.delivery_fee_khr).toBe(6200);
    expect((wbRpc?.args.p_payload as Record<string, unknown>)?.waybill_image_file_id).toBe(
      '12121212-1212-4121-8121-121212121212',
    );

    // 2. Partial-failure resilience: if attach_courier_waybill_atomic fails, checkout still succeeds 201 with waybillAttachError
    mockState.activeWaybillRow = null;
    mockState.attachWaybillRpcErrorOnce = {
      code: '23505',
      message: 'duplicate key value violates unique constraint "idx_courier_shipments_provider_awb_active"',
    };
    const partialRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'cod-inline-wb-002',
        recipientName: 'Sokha',
        recipientPhone: '012999888',
        recipientAddress: 'Phnom Penh',
        recipientFbName: 'Sokha Beauty',
        shippingProviderId: SHIPPING_PROVIDER_ID,
        paymentMode: 'COD',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 1 }],
        payments: [],
        waybill: {
          shippingProviderId: SHIPPING_PROVIDER_ID,
          awbNumber: 'J01437995429',
          shipDate: '2026-12-14',
          codAmountKhr: 205000,
          deliveryFeeKhr: 6000,
          source: 'MANUAL',
        },
      }),
    });
    expect(partialRes.status).toBe(201);
    const partialJson = (await partialRes.json()) as {
      ok: boolean;
      waybillAttachError: string | null;
    };
    expect(typeof partialJson.waybillAttachError).toBe('string');
    expect(partialJson.waybillAttachError).toContain('J01437995429');

    // 3. PATCH /api/sales/:id/nonfinancial syncs recipientFbName across sale, customer, and active waybill
    mockState.saleRow = {
      ...defaultSaleRow(),
      customer_id: customerId,
    };
    const editRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/nonfinancial`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        customerId,
        customerPhone: '088111222',
        recipientFbName: 'Updated FB Page',
        customerAddress: 'Kandal',
        notes: 'Call before delivery',
      }),
    });
    expect(editRes.status).toBe(200);
    expect(
      mockState.saleUpdates.some((u) => u.recipient_fb_name_snapshot === 'Updated FB Page'),
    ).toBe(true);
    expect(
      mockState.customerUpdates.some(
        (u) => u.id === customerId && u.facebook_name === 'Updated FB Page',
      ),
    ).toBe(true);
    expect(
      mockState.waybillUpdates.some(
        (u) => u.sale_id === SALE_ID && u.recipient_fb_name === 'Updated FB Page',
      ),
    ).toBe(true);
  });
});
