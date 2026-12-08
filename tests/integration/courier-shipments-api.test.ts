import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const SALE_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_SALE_ID = '66666666-6666-4666-8666-666666666666';
const UNPAID_SALE_ID = '55555555-5555-4555-8555-555555555501';
const PARTIAL_SALE_ID = '55555555-5555-4555-8555-555555555502';
const VOID_PENDING_SALE_ID = '55555555-5555-4555-8555-555555555503';
const VOIDED_SALE_ID = '55555555-5555-4555-8555-555555555504';
const COD_FAILED_SALE_ID = '55555555-5555-4555-8555-555555555505';
const COD_RETURNED_SALE_ID = '55555555-5555-4555-8555-555555555506';
const COD_SECOND_SALE_ID = '55555555-5555-4555-8555-555555555507';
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
  payout_batch_id?: string | null;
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
  autoTransitOnWaybillAttach: boolean;
  activeModeALocks: number;
  simulateUniqueViolationOnce: 'sale' | 'awb' | null;
}

const initialSales = (): Record<string, Record<string, unknown>> => ({
  [SALE_ID]: {
    id: SALE_ID,
    invoice_number: 'INV-2026-00101',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'PENDING_DISPATCH',
    outstanding_usd: 11.71,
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
    outstanding_usd: 0,
    shipping_provider_id: JTE_PROVIDER_ID,
    courier_name: 'J&T Express',
    customer_name_snapshot: 'Chanthy',
    customer_phone_snapshot: '012345678',
    customer_address_snapshot: 'Siem Reap',
    fx_rate_snapshot: 4100,
  },
  [UNPAID_SALE_ID]: {
    id: UNPAID_SALE_ID,
    invoice_number: 'INV-2026-00103',
    seller_id: USER_ID,
    status: 'UNPAID',
    delivery_status: null,
    outstanding_usd: 10,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Unpaid Cust',
    customer_phone_snapshot: '011111111',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [PARTIAL_SALE_ID]: {
    id: PARTIAL_SALE_ID,
    invoice_number: 'INV-2026-00104',
    seller_id: USER_ID,
    status: 'PARTIAL_PAID',
    delivery_status: null,
    outstanding_usd: 5,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Partial Cust',
    customer_phone_snapshot: '011111112',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [VOID_PENDING_SALE_ID]: {
    id: VOID_PENDING_SALE_ID,
    invoice_number: 'INV-2026-00105',
    seller_id: USER_ID,
    status: 'VOID_PENDING',
    delivery_status: null,
    outstanding_usd: 10,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Void Pending Cust',
    customer_phone_snapshot: '011111113',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [VOIDED_SALE_ID]: {
    id: VOIDED_SALE_ID,
    invoice_number: 'INV-2026-00106',
    seller_id: USER_ID,
    status: 'VOIDED',
    delivery_status: null,
    outstanding_usd: 0,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Voided Cust',
    customer_phone_snapshot: '011111114',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [COD_FAILED_SALE_ID]: {
    id: COD_FAILED_SALE_ID,
    invoice_number: 'INV-2026-00107',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'FAILED',
    outstanding_usd: 10,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Failed COD Cust',
    customer_phone_snapshot: '011111115',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [COD_RETURNED_SALE_ID]: {
    id: COD_RETURNED_SALE_ID,
    invoice_number: 'INV-2026-00108',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'RETURNED',
    outstanding_usd: 10,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Returned COD Cust',
    customer_phone_snapshot: '011111116',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
  },
  [COD_SECOND_SALE_ID]: {
    id: COD_SECOND_SALE_ID,
    invoice_number: 'INV-2026-00109',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'PENDING_DISPATCH',
    outstanding_usd: 12,
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Second COD Cust',
    customer_phone_snapshot: '011111117',
    customer_address_snapshot: 'Kandal',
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
  autoTransitOnWaybillAttach: true,
  activeModeALocks: 0,
  simulateUniqueViolationOnce: null,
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
  const isFilters: Record<string, unknown> = {};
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
    for (const [k, v] of Object.entries(isFilters)) {
      const actual = (row as unknown as Record<string, unknown>)[k] ?? null;
      if (actual !== v) return false;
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
    if (table === 'stock_count_sessions') {
      return {
        data: null,
        count: mockState.activeModeALocks,
        error: null,
      };
    }
    if (table === 'system_settings') {
      if (updatePayload) {
        if (typeof updatePayload.auto_transit_on_waybill_attach === 'boolean') {
          mockState.autoTransitOnWaybillAttach = updatePayload.auto_transit_on_waybill_attach;
        }
      }
      return {
        data: {
          id: 1,
          store_name_en: 'RetailPro',
          store_name_km: 'RetailPro',
          store_phone: null,
          store_email: null,
          store_address_en: null,
          store_address_km: null,
          logo_file_id: null,
          default_locale: 'km',
          default_currency: 'USD',
          exchange_rate_usd_to_khr: 4100,
          default_theme: 'light',
          brand_primary_hex: '#0f766e',
          receipt_paper_width_mm: 80,
          receipt_header_en: null,
          receipt_header_km: null,
          receipt_footer_en: null,
          receipt_footer_km: null,
          receipt_show_logo: true,
          receipt_show_customer: true,
          receipt_show_seller: true,
          receipt_default_locale: 'km',
          self_approval_threshold_usd: null,
          auto_transit_on_waybill_attach: mockState.autoTransitOnWaybillAttach,
          waybill_ai_min_confidence: 0.7,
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
          awb_pattern: '^J[0-9]{10,15}$',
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
    is: (col: string, val: unknown) => {
      isFilters[col] = val;
      return chain;
    },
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
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      if (fn !== 'attach_courier_waybill_atomic') {
        return { data: null, error: null };
      }

      if (mockState.simulateUniqueViolationOnce) {
        const mode = mockState.simulateUniqueViolationOnce;
        mockState.simulateUniqueViolationOnce = null;
        return {
          data: null,
          error: {
            code: '23505',
            message:
              mode === 'sale'
                ? 'duplicate key value violates unique constraint "idx_courier_shipments_sale_active"'
                : 'duplicate key value violates unique constraint "idx_courier_shipments_provider_awb_active"',
          },
        };
      }

      const payload = (args.p_payload ?? {}) as Record<string, unknown>;
      const shipmentId = args.p_shipment_id ? String(args.p_shipment_id) : null;
      const updateSaleId = Boolean(args.p_update_sale_id);
      const requestedSaleId = args.p_sale_id ? String(args.p_sale_id) : null;
      const actorId = String(args.p_actor_user_id ?? USER_ID);
      const computeFee = (cod: number) => (cod <= 0 ? 0 : Math.ceil((cod * 0.01) / 100) * 100);
      const now = new Date().toISOString();

      if (!shipmentId) {
        const awb = String(args.p_awb_number ?? '');
        const providerId = String(args.p_shipping_provider_id ?? JTE_PROVIDER_ID);
        if (
          mockState.shipments.some(
            (s) =>
              s.shipping_provider_id === providerId &&
              s.awb_number === awb &&
              s.review_status !== 'REJECTED',
          )
        ) {
          return {
            data: null,
            error: {
              code: '23505',
              message: 'duplicate key value violates unique constraint "idx_courier_shipments_provider_awb_active"',
            },
          };
        }
        if (
          requestedSaleId &&
          mockState.shipments.some(
            (s) => s.sale_id === requestedSaleId && s.review_status !== 'REJECTED',
          )
        ) {
          return {
            data: null,
            error: {
              code: '23505',
              message: 'duplicate key value violates unique constraint "idx_courier_shipments_sale_active"',
            },
          };
        }

        const codKhr = Number(payload.cod_amount_khr ?? 0);
        const expectedFee = computeFee(codKhr);
        const netPayout = Math.max(0, codKhr - expectedFee);
        const linkedSale = requestedSaleId ? mockState.salesById[requestedSaleId] : null;
        let saleAutoTransitioned = false;
        let saleDeliveryStatus: string | null = linkedSale?.delivery_status
          ? String(linkedSale.delivery_status)
          : null;

        if (linkedSale) {
          const shouldAutoTransit =
            mockState.autoTransitOnWaybillAttach &&
            linkedSale.status === 'COD' &&
            linkedSale.delivery_status === 'PENDING_DISPATCH';
          const salePatch: Record<string, unknown> = {
            shipping_provider_id: linkedSale.shipping_provider_id ?? providerId,
            courier_name: linkedSale.courier_name ?? 'J&T Express',
          };
          if (shouldAutoTransit) {
            salePatch.delivery_status = 'IN_TRANSIT';
            saleDeliveryStatus = 'IN_TRANSIT';
            saleAutoTransitioned = true;
          }
          mockState.saleUpdates.push({ id: linkedSale.id, ...salePatch });
          mockState.salesById[String(linkedSale.id)] = {
            ...linkedSale,
            ...salePatch,
          };
        }

        const updatedSale = requestedSaleId ? mockState.salesById[requestedSaleId] : null;
        const created: MockShipmentRow = {
          id: `cccccccc-cccc-4ccc-8ccc-${String(mockState.shipments.length + 1).padStart(12, '0')}`,
          shipping_provider_id: providerId,
          sale_id: requestedSaleId,
          awb_number: awb,
          waybill_sorting_code: (payload.waybill_sorting_code as string | null) ?? null,
          fb_page_name: (payload.fb_page_name as string | null) ?? null,
          ship_date: String(payload.ship_date ?? '2026-12-03'),
          label_printed_at: null,
          hub_code: null,
          service_code: null,
          delivery_branch: (payload.delivery_branch as string | null) ?? null,
          branch_phone: (payload.branch_phone as string | null) ?? null,
          recipient_name_waybill: (payload.recipient_name_waybill as string | null) ?? null,
          recipient_phone_waybill: (payload.recipient_phone_waybill as string | null) ?? null,
          recipient_address_waybill: (payload.recipient_address_waybill as string | null) ?? null,
          sender_info_waybill: null,
          shipping_fee_payment_type: String(payload.shipping_fee_payment_type ?? 'PP_CASH'),
          weight_kg: (payload.weight_kg as number | null) ?? null,
          delivery_fee_khr: Number(payload.delivery_fee_khr ?? 0),
          cod_amount_khr: codKhr,
          cod_amount_usd: Number(payload.cod_amount_usd ?? 0),
          courier_fx_rate: (payload.courier_fx_rate as number | null) ?? null,
          retailpro_fx_rate_snapshot: Number(payload.retailpro_fx_rate_snapshot ?? 4100),
          expected_courier_fee_khr: expectedFee,
          actual_courier_fee_khr: null,
          net_payout_khr: netPayout,
          payout_date: (payload.payout_date as string | null) ?? null,
          source: String(payload.source ?? 'MANUAL'),
          barcode_top_awb: (payload.barcode_top_awb as string | null) ?? null,
          barcode_bottom_awb: (payload.barcode_bottom_awb as string | null) ?? null,
          triple_check_passed: Boolean(payload.triple_check_passed),
          review_status: String(payload.review_status ?? (requestedSaleId ? 'LINKED' : 'APPROVED')),
          reconciliation_status: 'UNRECONCILED',
          payout_batch_id: null,
          notes: (payload.notes as string | null) ?? null,
          created_by: actorId,
          created_at: now,
          updated_at: now,
          shipping_providers: {
            id: JTE_PROVIDER_ID,
            code: 'JTE',
            name_en: 'J&T Express',
            name_km: 'J&T Express',
          },
          sales: updatedSale
            ? {
                id: String(updatedSale.id),
                invoice_number: String(updatedSale.invoice_number),
                seller_id: updatedSale.seller_id ? String(updatedSale.seller_id) : null,
                status: String(updatedSale.status),
                delivery_status: updatedSale.delivery_status
                  ? String(updatedSale.delivery_status)
                  : null,
                amount_collected_at: null,
              }
            : null,
        };
        mockState.shipments.push(created);
        mockState.auditLogs.push({
          actor_user_id: actorId,
          action: 'CREATE',
          module: 'sales',
          record_id: created.id,
          metadata: {
            event: 'WAYBILL_ATTACHED',
            autoTransitionedToInTransit: saleAutoTransitioned,
            overrideCodAmountReason: args.p_override_cod_reason ?? null,
          },
        });
        return {
          data: {
            shipmentId: created.id,
            saleAutoTransitioned,
            saleDeliveryStatus,
          },
          error: null,
        };
      }

      const idx = mockState.shipments.findIndex((s) => s.id === shipmentId);
      if (idx === -1) {
        return { data: null, error: { message: 'NOT_FOUND: Courier shipment could not be found' } };
      }
      const before = mockState.shipments[idx]!;
      const nextSaleId = updateSaleId ? requestedSaleId : before.sale_id;
      const nextCod =
        payload.cod_amount_khr !== undefined ? Number(payload.cod_amount_khr) : before.cod_amount_khr;
      const nextExpectedFee = computeFee(nextCod);
      const nextActualFee =
        payload.actual_courier_fee_khr !== undefined
          ? (payload.actual_courier_fee_khr as number | null)
          : before.actual_courier_fee_khr;
      const nextNet = Math.max(0, nextCod - (nextActualFee ?? nextExpectedFee));
      let nextReview = before.review_status;
      if (typeof payload.review_status === 'string') {
        nextReview = payload.review_status;
      } else if (updateSaleId) {
        nextReview = nextSaleId ? 'LINKED' : before.review_status === 'LINKED' ? 'APPROVED' : before.review_status;
      }

      let saleAutoTransitioned = false;
      const targetSale = nextSaleId ? mockState.salesById[nextSaleId] : null;
      let saleDeliveryStatus: string | null = targetSale?.delivery_status
        ? String(targetSale.delivery_status)
        : null;

      if (targetSale && updateSaleId && requestedSaleId && nextReview !== 'REJECTED') {
        const shouldAutoTransit =
          mockState.autoTransitOnWaybillAttach &&
          targetSale.status === 'COD' &&
          targetSale.delivery_status === 'PENDING_DISPATCH';
        const salePatch: Record<string, unknown> = {
          shipping_provider_id: targetSale.shipping_provider_id ?? before.shipping_provider_id,
          courier_name: targetSale.courier_name ?? 'J&T Express',
        };
        if (shouldAutoTransit) {
          salePatch.delivery_status = 'IN_TRANSIT';
          saleDeliveryStatus = 'IN_TRANSIT';
          saleAutoTransitioned = true;
        }
        mockState.saleUpdates.push({ id: targetSale.id, ...salePatch });
        mockState.salesById[String(targetSale.id)] = {
          ...targetSale,
          ...salePatch,
        };
      }

      const refreshedSale = nextSaleId ? mockState.salesById[nextSaleId] : null;
      mockState.shipments[idx] = {
        ...before,
        ...(payload as Partial<MockShipmentRow>),
        sale_id: nextSaleId,
        cod_amount_khr: nextCod,
        expected_courier_fee_khr: nextExpectedFee,
        actual_courier_fee_khr: nextActualFee,
        net_payout_khr: nextNet,
        review_status: nextReview,
        updated_at: now,
        sales: refreshedSale
          ? {
              id: String(refreshedSale.id),
              invoice_number: String(refreshedSale.invoice_number),
              seller_id: refreshedSale.seller_id ? String(refreshedSale.seller_id) : null,
              status: String(refreshedSale.status),
              delivery_status: refreshedSale.delivery_status
                ? String(refreshedSale.delivery_status)
                : null,
              amount_collected_at: null,
            }
          : null,
      };
      mockState.auditLogs.push({
        actor_user_id: actorId,
        action: 'UPDATE',
        module: 'sales',
        record_id: shipmentId,
        metadata: {
          event: nextReview === 'REJECTED' ? 'WAYBILL_REJECTED' : 'WAYBILL_UPDATED',
          autoTransitionedToInTransit: saleAutoTransitioned,
          overrideCodAmountReason: args.p_override_cod_reason ?? null,
        },
      });
      return {
        data: {
          shipmentId,
          saleAutoTransitioned,
          saleDeliveryStatus,
        },
        error: null,
      };
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';
import { invalidateStoreSettingsCache } from '@/src/modules/inventory/shared';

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
  invalidateStoreSettingsCache();
  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
  mockState.salesById = initialSales();
  mockState.shipments = [];
  mockState.auditLogs = [];
  mockState.saleUpdates = [];
  mockState.autoTransitOnWaybillAttach = true;
  mockState.activeModeALocks = 0;
  mockState.simulateUniqueViolationOnce = null;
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

  it('ignores client reconciliationStatus on POST, blocks PATCH to SETTLED, enforces permissions for DISPUTED/MATCHED, and protects SETTLED rows', async () => {
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void', 'reports.export'];

    // Create prepaid parcel with client trying to spoof reconciliationStatus: 'SETTLED' -> ignored, forced to UNRECONCILED
    const prepaidRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: null,
        awbNumber: 'J01438165777',
        waybillSortingCode: 'A21-185-203',
        shipDate: '2026-12-03',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
        reconciliationStatus: 'SETTLED',
      }),
    });
    const prepaidBody = (await prepaidRes.json()) as {
      shipment: {
        id: string;
        expectedCourierFeeKhr: number;
        netPayoutKhr: number;
        reconciliationStatus: string;
      };
    };
    expect(prepaidRes.status).toBe(201);
    expect(prepaidBody.shipment.expectedCourierFeeKhr).toBe(0);
    expect(prepaidBody.shipment.netPayoutKhr).toBe(0);
    expect(prepaidBody.shipment.reconciliationStatus).toBe('UNRECONCILED');

    // Attempt to mark SETTLED via PATCH -> rejected 400
    const settleAttempt = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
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
    expect(settleAttempt.status).toBe(400);

    // Attempt DISPUTED/MATCHED without settings.manage -> rejected 403 AUTH_FORBIDDEN
    const disputedForbidden = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        reconciliationStatus: 'DISPUTED',
      }),
    });
    expect(disputedForbidden.status).toBe(403);

    const matchedForbidden = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        reconciliationStatus: 'MATCHED',
      }),
    });
    expect(matchedForbidden.status).toBe(403);

    // Allowed transition UNRECONCILED -> VARIANCE_FLAGGED + update COD with cod.waybill.manage
    const patchVarianceRes = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        codAmountKhr: 54000,
        reconciliationStatus: 'VARIANCE_FLAGGED',
        payoutDate: '2026-12-04',
      }),
    });
    const patchedBody = (await patchVarianceRes.json()) as {
      shipment: { expectedCourierFeeKhr: number; netPayoutKhr: number; reconciliationStatus: string };
    };
    expect(patchVarianceRes.status).toBe(200);
    expect(patchedBody.shipment.expectedCourierFeeKhr).toBe(600);
    expect(patchedBody.shipment.netPayoutKhr).toBe(53400);
    expect(patchedBody.shipment.reconciliationStatus).toBe('VARIANCE_FLAGGED');

    // Admin with settings.manage can transition to DISPUTED / MATCHED and back to UNRECONCILED
    mockState.roleKey = 'admin';
    mockState.rolePermissions = [
      'pos.access',
      'cod.waybill.manage',
      'sales.void',
      'reports.export',
      'settings.manage',
      'reports.view',
    ];
    invalidateAuthCache();

    const patchDisputedOk = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'DISPUTED' }),
    });
    expect(patchDisputedOk.status).toBe(200);

    // Non-settings.manage cannot transition OUT of DISPUTED
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void', 'reports.export'];
    invalidateAuthCache();
    const leaveDisputedForbidden = await fetch(
      `${baseUrl}/api/shipments/${prepaidBody.shipment.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeFakeJwt()}`,
        },
        body: JSON.stringify({ reconciliationStatus: 'UNRECONCILED' }),
      },
    );
    expect(leaveDisputedForbidden.status).toBe(403);

    // Simulate shipment already settled via payout batch -> blocks COD & reconciliationStatus changes
    const targetRow = mockState.shipments.find((s) => s.id === prepaidBody.shipment.id)!;
    targetRow.reconciliation_status = 'SETTLED';
    targetRow.payout_batch_id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    const settledCodBlocked = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ codAmountKhr: 10000 }),
    });
    expect(settledCodBlocked.status).toBe(400);

    const settledStatusBlocked = await fetch(`${baseUrl}/api/shipments/${prepaidBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'UNRECONCILED' }),
    });
    expect(settledStatusBlocked.status).toBe(400);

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
    invalidateAuthCache();
    const exportForbidden = await fetch(`${baseUrl}/api/shipments/export`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(exportForbidden.status).toBe(403);
  });

  it('lists existing SETTLED shipments with payout_batch_id IS NULL via read-only admin anomaly diagnostic without modifying them', async () => {
    const now = new Date().toISOString();
    mockState.shipments.push(
      {
        id: 'dddddddd-1111-4111-8111-111111111111',
        shipping_provider_id: JTE_PROVIDER_ID,
        sale_id: SALE_ID,
        awb_number: 'J01438169991',
        waybill_sorting_code: null,
        fb_page_name: null,
        ship_date: '2026-12-03',
        label_printed_at: null,
        hub_code: null,
        service_code: null,
        delivery_branch: null,
        branch_phone: null,
        recipient_name_waybill: null,
        recipient_phone_waybill: null,
        recipient_address_waybill: null,
        sender_info_waybill: null,
        shipping_fee_payment_type: 'PP_CASH',
        weight_kg: 1,
        delivery_fee_khr: 6200,
        cod_amount_khr: 48000,
        cod_amount_usd: 11.71,
        courier_fx_rate: null,
        retailpro_fx_rate_snapshot: 4100,
        expected_courier_fee_khr: 500,
        actual_courier_fee_khr: null,
        net_payout_khr: 47500,
        payout_date: '2026-12-03',
        source: 'MANUAL',
        barcode_top_awb: null,
        barcode_bottom_awb: null,
        triple_check_passed: false,
        review_status: 'LINKED',
        reconciliation_status: 'SETTLED',
        payout_batch_id: null,
        notes: null,
        created_by: USER_ID,
        created_at: now,
        updated_at: now,
        sales: {
          id: SALE_ID,
          invoice_number: 'INV-2026-00101',
          seller_id: USER_ID,
          status: 'COD',
          delivery_status: 'IN_TRANSIT',
          amount_collected_at: null,
        },
      },
      {
        id: 'dddddddd-2222-4222-8222-222222222222',
        shipping_provider_id: JTE_PROVIDER_ID,
        sale_id: OTHER_SALE_ID,
        awb_number: 'J01438169992',
        waybill_sorting_code: null,
        fb_page_name: null,
        ship_date: '2026-12-03',
        label_printed_at: null,
        hub_code: null,
        service_code: null,
        delivery_branch: null,
        branch_phone: null,
        recipient_name_waybill: null,
        recipient_phone_waybill: null,
        recipient_address_waybill: null,
        sender_info_waybill: null,
        shipping_fee_payment_type: 'PP_CASH',
        weight_kg: 1,
        delivery_fee_khr: 6200,
        cod_amount_khr: 50000,
        cod_amount_usd: 12.2,
        courier_fx_rate: null,
        retailpro_fx_rate_snapshot: 4100,
        expected_courier_fee_khr: 500,
        actual_courier_fee_khr: 500,
        net_payout_khr: 49500,
        payout_date: '2026-12-03',
        source: 'MANUAL',
        barcode_top_awb: null,
        barcode_bottom_awb: null,
        triple_check_passed: false,
        review_status: 'LINKED',
        reconciliation_status: 'SETTLED',
        payout_batch_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        notes: null,
        created_by: USER_ID,
        created_at: now,
        updated_at: now,
      },
    );

    // Cashier cannot access admin diagnostic endpoint
    const forbiddenRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(forbiddenRes.status).toBe(403);

    // Admin with settings.manage/reports.view sees only the orphaned SETTLED row and row stays untouched
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage', 'reports.view'];
    invalidateAuthCache();

    const diagRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(diagRes.status).toBe(200);
    const diagBody = (await diagRes.json()) as {
      ok: boolean;
      schemaReady: boolean;
      count: number;
      rows: Array<{ id: string; awbNumber: string; payoutBatchId: string | null }>;
    };
    expect(diagBody.ok).toBe(true);
    expect(diagBody.schemaReady).toBe(true);
    expect(diagBody.count).toBe(1);
    expect(diagBody.rows).toHaveLength(1);
    expect(diagBody.rows[0]?.awbNumber).toBe('J01438169991');
    expect(diagBody.rows[0]?.payoutBatchId).toBeNull();
    // Ensure diagnostic did NOT mutate the bad row
    expect(mockState.shipments[0]?.reconciliation_status).toBe('SETTLED');
    expect(mockState.shipments[0]?.payout_batch_id).toBeNull();
  });

  it('Task 4: rejects non-COD, VOIDED/VOID_PENDING, and FAILED/RETURNED sales on POST and PATCH', async () => {
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'settings.manage'];
    invalidateAuthCache();

    const ineligibleCases = [
      { id: OTHER_SALE_ID, expectedStatus: 400 }, // COMPLETED
      { id: UNPAID_SALE_ID, expectedStatus: 400 },
      { id: PARTIAL_SALE_ID, expectedStatus: 400 },
      { id: VOID_PENDING_SALE_ID, expectedStatus: 409 },
      { id: VOIDED_SALE_ID, expectedStatus: 409 },
      { id: COD_FAILED_SALE_ID, expectedStatus: 400 },
      { id: COD_RETURNED_SALE_ID, expectedStatus: 400 },
    ];

    for (const [idx, c] of ineligibleCases.entries()) {
      const postRes = await fetch(`${baseUrl}/api/shipments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeFakeJwt()}`,
        },
        body: JSON.stringify({
          shippingProviderId: JTE_PROVIDER_ID,
          saleId: c.id,
          awbNumber: `J0143816090${idx}`,
          deliveryFeeKhr: 6000,
        }),
      });
      expect(postRes.status).toBe(c.expectedStatus);
    }

    // Create standalone draft waybill, then verify PATCH linking to ineligible sales is also blocked
    const draftRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        awbNumber: 'J01438160999',
        deliveryFeeKhr: 6000,
        codAmountKhr: 48000,
      }),
    });
    expect(draftRes.status).toBe(201);
    const { shipment: draft } = (await draftRes.json()) as { shipment: { id: string } };

    for (const c of ineligibleCases) {
      const patchRes = await fetch(`${baseUrl}/api/shipments/${draft.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeFakeJwt()}`,
        },
        body: JSON.stringify({ saleId: c.id }),
      });
      expect(patchRes.status).toBe(c.expectedStatus);
    }
  });

  it('Task 4: defaults codAmountKhr to outstanding_usd * fx_rate_snapshot, enforces overrideCodAmountReason + manage-all permission, and audits overrides', async () => {
    // 1. Cashier omits codAmountKhr on POST -> defaults to 11.71 * 4100 = 48011
    const defaultPost = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438161111',
        deliveryFeeKhr: 6000,
      }),
    });
    expect(defaultPost.status).toBe(201);
    const defaultBody = (await defaultPost.json()) as { shipment: { codAmountKhr: number } };
    expect(defaultBody.shipment.codAmountKhr).toBe(48011);

    // 2. Cashier trying to set mismatched COD beyond tolerance (10000 vs 49200) -> 403 AUTH_FORBIDDEN
    const cashierMismatch = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438162222',
        codAmountKhr: 10000,
        overrideCodAmountReason: 'Attempt without manage-all',
      }),
    });
    expect(cashierMismatch.status).toBe(403);

    // 3. Manager with manage-all but NO overrideCodAmountReason -> 400 VALIDATION_FAILED
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void'];
    invalidateAuthCache();

    const missingReason = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438162222',
        codAmountKhr: 10000,
      }),
    });
    expect(missingReason.status).toBe(400);

    // 4. Manager with overrideCodAmountReason -> succeeds 201 and logs audit metadata
    const overrideOk = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438162222',
        codAmountKhr: 10000,
        overrideCodAmountReason: 'Customer prepaid $9.50 deposit directly via bank',
      }),
    });
    expect(overrideOk.status).toBe(201);
    const overrideAudit = mockState.auditLogs.find(
      (a) =>
        (a.metadata as { overrideCodAmountReason?: string | null } | undefined)
          ?.overrideCodAmountReason === 'Customer prepaid $9.50 deposit directly via bank',
    );
    expect(overrideAudit).toBeDefined();
  });

  it('Task 4: enforces assertNoActiveModeALock (409), maps 23505 unique violations to 409 CONFLICT_DUPLICATE, and honors autoTransitOnWaybillAttach setting', async () => {
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'settings.manage'];
    invalidateAuthCache();

    // 1. Active Mode-A lock blocks POST and PATCH with 409 COUNT_SESSION_LOCKED
    mockState.activeModeALocks = 1;
    const lockedPost = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438163333',
      }),
    });
    expect(lockedPost.status).toBe(409);
    const lockedBody = (await lockedPost.json()) as { error?: { code?: string } };
    expect(lockedBody.error?.code).toBe('COUNT_SESSION_LOCKED');

    mockState.activeModeALocks = 0;

    // 2. DB 23505 unique constraint inside attach_courier_waybill_atomic maps cleanly to 409 CONFLICT_DUPLICATE
    mockState.simulateUniqueViolationOnce = 'sale';
    const raceDup = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438163334',
      }),
    });
    expect(raceDup.status).toBe(409);
    const raceDupBody = (await raceDup.json()) as { error?: { code?: string } };
    expect(raceDupBody.error?.code).toBe('CONFLICT_DUPLICATE');

    // 3. Default autoTransitOnWaybillAttach = ON transitions PENDING_DISPATCH -> IN_TRANSIT
    const transitOnRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438163335',
      }),
    });
    expect(transitOnRes.status).toBe(201);
    const transitOnBody = (await transitOnRes.json()) as {
      saleAutoTransitioned: boolean;
      saleDeliveryStatus: string | null;
    };
    expect(transitOnBody.saleAutoTransitioned).toBe(true);
    expect(transitOnBody.saleDeliveryStatus).toBe('IN_TRANSIT');
    expect(mockState.salesById[SALE_ID]?.delivery_status).toBe('IN_TRANSIT');

    // 4. Turn autoTransitOnWaybillAttach OFF via /api/settings/system -> PENDING_DISPATCH stays PENDING_DISPATCH
    const patchSettingRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        storeNameEn: 'RetailPro',
        storeNameKm: 'RetailPro',
        defaultLocale: 'km',
        defaultCurrency: 'USD',
        exchangeRateUsdToKhr: 4100,
        defaultTheme: 'light',
        brandPrimaryHex: '#0f766e',
        receiptPaperWidthMm: 80,
        receiptShowLogo: true,
        receiptShowCustomer: true,
        receiptShowSeller: true,
        receiptDefaultLocale: 'km',
        autoTransitOnWaybillAttach: false,
      }),
    });
    expect(patchSettingRes.status).toBe(200);

    const transitOffRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438163336',
      }),
    });
    expect(transitOffRes.status).toBe(201);
    const transitOffBody = (await transitOffRes.json()) as {
      saleAutoTransitioned: boolean;
      saleDeliveryStatus: string | null;
    };
    expect(transitOffBody.saleAutoTransitioned).toBe(false);
    expect(transitOffBody.saleDeliveryStatus).toBe('PENDING_DISPATCH');
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.delivery_status).toBe('PENDING_DISPATCH');
  });
});
