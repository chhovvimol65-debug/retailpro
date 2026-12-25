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
const BANK_METHOD_ID = '88888888-8888-4888-8888-888888888888';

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
  shortage_amount_khr?: number | null;
  variance_reason?: string | null;
  recipient_fb_name?: string | null;
  waybill_image_file_id?: string | null;
  received_at?: string | null;
  received_by?: string | null;
  received_note?: string | null;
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
    total_usd?: number | null;
    paid_usd?: number | null;
    outstanding_usd?: number | null;
    written_off_usd?: number | null;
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
  courierPayoutReconciliationEnabled: boolean;
  writeoffAccountCode: string | null;
  staleVarianceDays: number;
  ledgerAccounts: Array<{ code: string; is_active: boolean }>;
  activeModeALocks: number;
  simulateUniqueViolationOnce: 'sale' | 'awb' | null;
  varianceResolutions: Array<Record<string, unknown>>;
  payoutBatches: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
  journalEntries: Array<Record<string, unknown>>;
  fileMetadataById: Record<
    string,
    { id: string; entity_type: string; uploaded_by: string; deleted_at: string | null }
  >;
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
    total_usd: 11.71,
    total_khr: 48000,
    paid_usd: 0,
    archived_at: null,
    created_at: '2026-12-08T08:00:00Z',
    updated_at: '2026-12-08T08:00:00Z',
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
    total_usd: 12,
    total_khr: 49200,
    paid_usd: 0,
    archived_at: null,
    created_at: '2026-12-01T08:00:00Z',
    updated_at: '2026-12-01T08:00:00Z',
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
  courierPayoutReconciliationEnabled: false,
  writeoffAccountCode: '6030',
  staleVarianceDays: 14,
  ledgerAccounts: [
    { code: '1100', is_active: true },
    { code: '6030', is_active: true },
    { code: '6190', is_active: true },
  ],
  activeModeALocks: 0,
  simulateUniqueViolationOnce: null,
  varianceResolutions: [],
  payoutBatches: [],
  payments: [],
  journalEntries: [],
  fileMetadataById: {
    'aaaaaaaa-bbbb-4ccc-8ddd-111111111111': {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111',
      entity_type: 'COURIER_WAYBILL',
      uploaded_by: USER_ID,
      deleted_at: null,
    },
    'aaaaaaaa-bbbb-4ccc-8ddd-222222222222': {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-222222222222',
      entity_type: 'COURIER_WAYBILL',
      uploaded_by: USER_ID,
      deleted_at: null,
    },
  },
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
  const inFilters: Record<string, unknown[]> = {};
  const gtFilters: Record<string, number> = {};
  const ltFilters: Record<string, string | number> = {};
  const likeFilters: Record<string, string> = {};
  let orSearch: string | null = null;
  let insertPayload: Record<string, unknown> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let withCount = false;
  let expectSingle = false;
  let rangeBounds: { from: number; to: number } | null = null;
  let limitCount: number | null = null;

  const getShipmentField = (row: MockShipmentRow, key: string): unknown => {
    if (key.startsWith('sales.')) {
      const subKey = key.slice('sales.'.length);
      const saleObj =
        (row.sales as unknown as Record<string, unknown> | null | undefined) ??
        (row.sale_id ? mockState.salesById[row.sale_id] : undefined);
      if (!saleObj) return undefined;
      if (saleObj[subKey] !== undefined) return saleObj[subKey];
      const fallbackSale = row.sale_id ? mockState.salesById[row.sale_id] : undefined;
      return fallbackSale?.[subKey];
    }
    return (row as unknown as Record<string, unknown>)[key];
  };

  const matchesShipment = (row: MockShipmentRow): boolean => {
    for (const [k, v] of Object.entries(eqFilters)) {
      if (getShipmentField(row, k) !== v) return false;
    }
    for (const [k, v] of Object.entries(neqFilters)) {
      if (getShipmentField(row, k) === v) return false;
    }
    for (const [k, v] of Object.entries(isFilters)) {
      const actual = getShipmentField(row, k) ?? null;
      if (actual !== v) return false;
    }
    for (const [k, vals] of Object.entries(inFilters)) {
      const actual = getShipmentField(row, k);
      if (!vals.includes(actual)) return false;
    }
    for (const [k, v] of Object.entries(gtFilters)) {
      const raw = getShipmentField(row, k);
      if (raw === undefined || raw === null || Number(raw) <= v) return false;
    }
    for (const [k, v] of Object.entries(ltFilters)) {
      const actual = getShipmentField(row, k);
      if (actual === null || actual === undefined) return false;
      if (typeof v === 'number') {
        if (Number(actual) >= v) return false;
      } else if (String(actual) >= v) {
        return false;
      }
    }
    if (orSearch) {
      const m = orSearch.match(/%([^%]+)%/);
      const q = (m?.[1] ?? '').toLowerCase();
      if (q) {
        const hay = [
          row.awb_number,
          row.waybill_sorting_code ?? '',
          row.fb_page_name ?? '',
          row.recipient_fb_name ?? '',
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
      if (inFilters.id) {
        return {
          data: [
            {
              id: USER_ID,
              username: 'cashier_waybill',
              full_name_en: 'Waybill Staff',
              full_name_km: 'បុគ្គលិកដឹកជញ្ជូន',
            },
            {
              id: OTHER_USER_ID,
              username: 'manager_waybill',
              full_name_en: 'Store Manager',
              full_name_km: 'អ្នកគ្រប់គ្រងហាង',
            },
          ].filter((u) => inFilters.id!.includes(u.id)),
          error: null,
        };
      }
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
    if (table === 'ledger_accounts') {
      const targetCode = eqFilters.code ? String(eqFilters.code) : null;
      if (targetCode) {
        return {
          data: mockState.ledgerAccounts.find((a) => a.code === targetCode) ?? null,
          error: null,
        };
      }
      return { data: mockState.ledgerAccounts, error: null };
    }
    if (table === 'system_settings') {
      if (updatePayload) {
        if (typeof updatePayload.auto_transit_on_waybill_attach === 'boolean') {
          mockState.autoTransitOnWaybillAttach = updatePayload.auto_transit_on_waybill_attach;
        }
        if ('courier_variance_writeoff_account_code' in updatePayload) {
          mockState.writeoffAccountCode =
            updatePayload.courier_variance_writeoff_account_code === null
              ? null
              : String(updatePayload.courier_variance_writeoff_account_code);
        }
        if ('courier_stale_variance_days' in updatePayload) {
          mockState.staleVarianceDays = Number(updatePayload.courier_stale_variance_days);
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
          courier_variance_writeoff_account_code: mockState.writeoffAccountCode,
          courier_stale_variance_days: mockState.staleVarianceDays,
          cod_require_waybill_before_dispatch: true,
          cod_no_waybill_overdue_hours: 24,
          courier_payout_reconciliation_enabled: mockState.courierPayoutReconciliationEnabled,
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
    if (table === 'file_metadata') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      return {
        data: targetId ? (mockState.fileMetadataById[targetId] ?? null) : null,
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
    if (table === 'payment_methods') {
      if (eqFilters.id && eqFilters.id !== BANK_METHOD_ID) {
        return { data: null, error: null };
      }
      return {
        data: {
          id: BANK_METHOD_ID,
          code: 'ABA_BANK',
          name_en: 'ABA Bank Transfer',
          name_km: 'ផ្ទេរប្រាក់តាម ABA',
          ledger_account_code: '1020',
          affects_cash_session: false,
          supports_usd: true,
          supports_khr: true,
          is_active: true,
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
      let rows = Object.values(mockState.salesById);
      for (const [k, v] of Object.entries(eqFilters)) {
        rows = rows.filter((r) => r[k] === v);
      }
      for (const [k, v] of Object.entries(isFilters)) {
        rows = rows.filter((r) => (r[k] ?? null) === v);
      }
      return { data: rows, error: null };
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
      if (expectSingle || eqFilters.id || eqFilters.awb_number || eqFilters.sale_id) {
        return { data: filtered[0] ?? null, error: null };
      }
      const sliced = rangeBounds
        ? filtered.slice(rangeBounds.from, rangeBounds.to + 1)
        : limitCount !== null
          ? filtered.slice(0, limitCount)
          : filtered;
      return {
        data: sliced,
        count: withCount ? filtered.length : undefined,
        error: null,
      };
    }
    if (table === 'courier_payout_batches') {
      let rows = [...mockState.payoutBatches];
      if (eqFilters.shipping_provider_id) {
        rows = rows.filter((b) => b.shipping_provider_id === eqFilters.shipping_provider_id);
      }
      if (eqFilters.id) {
        const hit = rows.find((b) => b.id === eqFilters.id) ?? null;
        return { data: hit, error: null };
      }
      const sliced = rangeBounds
        ? rows.slice(rangeBounds.from, rangeBounds.to + 1)
        : limitCount !== null
          ? rows.slice(0, limitCount)
          : rows;
      return {
        data: sliced,
        count: withCount ? rows.length : undefined,
        error: null,
      };
    }
    if (table === 'payments') {
      let rows = [...mockState.payments];
      for (const [k, v] of Object.entries(eqFilters)) {
        rows = rows.filter((p) => p[k] === v);
      }
      for (const [k, vals] of Object.entries(inFilters)) {
        rows = rows.filter((p) => vals.includes(p[k]));
      }
      for (const [k, pattern] of Object.entries(likeFilters)) {
        const regex = new RegExp(
          `^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`,
        );
        rows = rows.filter((p) => regex.test(String(p[k] ?? '')));
      }
      return {
        data: rows,
        count: withCount ? rows.length : undefined,
        error: null,
      };
    }
    if (table === 'courier_variance_resolutions') {
      const targetShipmentId = eqFilters.shipment_id ? String(eqFilters.shipment_id) : null;
      const rows = mockState.varianceResolutions
        .filter((r) => (!targetShipmentId ? true : String(r.shipment_id) === targetShipmentId))
        .map((r) => ({
          ...r,
          user_profiles: {
            id: String(r.resolved_by ?? USER_ID),
            username: 'finance_mgr',
            full_name_en: 'Finance Manager',
            full_name_km: 'អ្នកគ្រប់គ្រងហិរញ្ញវត្ថុ',
          },
        }))
        .sort((a, b) =>
          String((b as Record<string, unknown>).resolved_at ?? '').localeCompare(
            String((a as Record<string, unknown>).resolved_at ?? ''),
          ),
        );
      return { data: rows, error: null };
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
    lt: (col: string, val: string | number) => {
      ltFilters[col] = val;
      return chain;
    },
    gte: () => chain,
    lte: () => chain,
    is: (col: string, val: unknown) => {
      isFilters[col] = val;
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      inFilters[col] = vals;
      return chain;
    },
    like: (col: string, pattern: string) => {
      likeFilters[col] = pattern;
      return chain;
    },
    or: (expr: string) => {
      orSearch = expr;
      return chain;
    },
    order: () => chain,
    limit: (n: number) => {
      limitCount = n;
      return chain;
    },
    range: (from: number, to: number) => {
      rangeBounds = { from, to };
      return chain;
    },
    maybeSingle: async () => {
      expectSingle = true;
      return resolveResult();
    },
    single: async () => {
      expectSingle = true;
      return resolveResult();
    },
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
      if (fn === 'resolve_courier_variance_atomic') {
        const idempKey = String(args.p_idempotency_key ?? '').trim();
        const shipmentId = String(args.p_shipment_id ?? '');
        const resolution = String(args.p_resolution ?? '');
        const note = String(args.p_note ?? '').trim();
        const actorId = String(args.p_actor_user_id ?? USER_ID);
        const resDate = String(args.p_resolution_date ?? '2026-12-08');
        const canApprove = Boolean(args.p_can_approve_variance);

        if (!canApprove) {
          return {
            data: null,
            error: { message: 'AUTH_FORBIDDEN: Variance approval permission required' },
          };
        }

        const existingRes = mockState.varianceResolutions.find(
          (r) => r.idempotency_key === idempKey,
        );
        if (existingRes) {
          if (existingRes.shipment_id !== shipmentId || existingRes.resolution !== resolution) {
            return {
              data: null,
              error: {
                message: 'CONFLICT_DUPLICATE: idempotencyKey has already been used for a different variance resolution',
              },
            };
          }
          const curShip = mockState.shipments.find((s) => s.id === shipmentId);
          return {
            data: {
              idempotentReplay: true,
              resolutionRecord: existingRes,
              shipmentId,
              reconciliationStatus: curShip?.reconciliation_status ?? existingRes.resulting_reconciliation_status,
              shortageAmountKhr: curShip?.shortage_amount_khr ?? existingRes.remaining_shortage_khr,
              paymentId: existingRes.payment_id ?? null,
              journalEntryId: existingRes.journal_entry_id ?? null,
              remainingOutstandingUsd: existingRes.remaining_outstanding_usd,
              remainingShortageKhr: existingRes.remaining_shortage_khr,
            },
            error: null,
          };
        }

        const idx = mockState.shipments.findIndex((s) => s.id === shipmentId);
        if (idx === -1) {
          return { data: null, error: { message: 'NOT_FOUND: Courier shipment not found' } };
        }
        const ship = mockState.shipments[idx]!;
        if (ship.reconciliation_status !== 'VARIANCE_FLAGGED' && ship.reconciliation_status !== 'DISPUTED') {
          return {
            data: null,
            error: {
              message: `VALIDATION_FAILED: Only VARIANCE_FLAGGED or DISPUTED shipments can be resolved (current status: ${ship.reconciliation_status})`,
            },
          };
        }
        if (!ship.sale_id) {
          return {
            data: null,
            error: { message: 'VALIDATION_FAILED: Shipment is not linked to a COD invoice' },
          };
        }
        const sale = mockState.salesById[ship.sale_id];
        if (!sale || sale.status !== 'COD') {
          return {
            data: null,
            error: { message: 'VALIDATION_FAILED: Linked invoice is not an open COD invoice' },
          };
        }
        if (
          mockState.roleKey !== 'admin' &&
          (ship.created_by === actorId || sale.seller_id === actorId)
        ) {
          return {
            data: null,
            error: { message: 'SELF_APPROVAL_FORBIDDEN: Non-admin users cannot approve self-created records' },
          };
        }

        const fx = Number(ship.retailpro_fx_rate_snapshot ?? sale.fx_rate_snapshot ?? 4100);
        const openUsd = Number(sale.outstanding_usd ?? 0);
        let paymentId: string | null = null;
        let journalEntryId: string | null = null;
        let resolvedKhr = 0;
        let resolvedUsd = 0;
        let nextOutstandingUsd = openUsd;
        let nextShortageKhr: number | null = ship.shortage_amount_khr ?? null;
        let nextRecon = ship.reconciliation_status;

        if (resolution === 'DISPUTE') {
          nextRecon = 'DISPUTED';
          ship.notes = `${ship.notes ? `${ship.notes}\n` : ''}[DISPUTE ${resDate}] ${note}`;
        } else if (resolution === 'RECEIVED_LATER') {
          if (openUsd <= 0.005) {
            return {
              data: null,
              error: { message: 'VALIDATION_FAILED: Linked invoice has no remaining outstanding balance' },
            };
          }
          const recKhr = args.p_received_amount_khr ? Number(args.p_received_amount_khr) : null;
          const allocUsd = recKhr !== null ? Math.min(openUsd, Number((recKhr / fx).toFixed(4))) : openUsd;
          if (recKhr !== null && recKhr / fx > openUsd + 0.01) {
            return {
              data: null,
              error: { message: 'OVERPAYMENT_FORBIDDEN: Received amount exceeds remaining invoice balance' },
            };
          }
          paymentId = `99999999-aaaa-4aaa-8aaa-${String(mockState.payments.length + 1).padStart(12, '0')}`;
          mockState.payments.push({ id: paymentId, saleId: ship.sale_id, amountUsd: allocUsd });
          resolvedUsd = allocUsd;
          resolvedKhr = recKhr ?? Math.round(allocUsd * fx);
          nextOutstandingUsd = Math.max(0, Number((openUsd - allocUsd).toFixed(4)));
          sale.outstanding_usd = nextOutstandingUsd;
          if (nextOutstandingUsd <= 0.005) {
            sale.status = 'COMPLETED';
            sale.delivery_status = 'COLLECTED';
            nextRecon = 'SETTLED';
            nextShortageKhr = 0;
          } else {
            nextRecon = 'VARIANCE_FLAGGED';
            nextShortageKhr = Math.round(nextOutstandingUsd * fx);
          }
          ship.shortage_amount_khr = nextShortageKhr;
          ship.notes = `${ship.notes ? `${ship.notes}\n` : ''}[RECEIVED_LATER ${resDate}] ${note}`;
        } else if (resolution === 'WRITE_OFF') {
          const configuredCode = mockState.writeoffAccountCode?.trim() || null;
          if (!configuredCode) {
            return {
              data: null,
              error: {
                message:
                  'CONFIG_MISSING: Courier variance write-off ledger account is not configured in system_settings',
              },
            };
          }
          const writeOffAcc = mockState.ledgerAccounts.find(
            (a) => a.code === configuredCode && a.is_active,
          );
          if (!writeOffAcc) {
            return {
              data: null,
              error: {
                message: `CONFIG_MISSING: Write-off ledger account (${configuredCode}) is missing or inactive`,
              },
            };
          }
          const arAcc = mockState.ledgerAccounts.find((a) => a.code === '1100' && a.is_active);
          if (!arAcc) {
            return {
              data: null,
              error: {
                message: 'CONFIG_MISSING: Accounts Receivable ledger account (1100) is missing or inactive',
              },
            };
          }

          resolvedUsd = openUsd;
          resolvedKhr = Number(ship.shortage_amount_khr ?? Math.round(openUsd * fx));
          if (resolvedUsd > 0.005) {
            journalEntryId = `77777777-bbbb-4bbb-8bbb-${String(mockState.journalEntries.length + 1).padStart(12, '0')}`;
            mockState.journalEntries.push({
              id: journalEntryId,
              source_type: 'SHIPPING_COST',
              dedupe_key: `COURIER_VARIANCE_WRITEOFF:${shipmentId}`,
              lines: [
                { accountCode: configuredCode, debitUsd: resolvedUsd, creditUsd: 0 },
                { accountCode: '1100', debitUsd: 0, creditUsd: resolvedUsd },
              ],
            });
          }
          sale.outstanding_usd = 0;
          sale.status = 'COMPLETED';
          sale.delivery_status = 'DELIVERED';
          if (resolvedUsd > 0.005) {
            sale.written_off_at = sale.written_off_at ?? new Date().toISOString();
            sale.written_off_usd = Number(
              (Number(sale.written_off_usd ?? 0) + resolvedUsd).toFixed(4),
            );
          }
          nextOutstandingUsd = 0;
          nextShortageKhr = 0;
          nextRecon = 'SETTLED';
          ship.shortage_amount_khr = 0;
          ship.notes = `${ship.notes ? `${ship.notes}\n` : ''}[WRITE_OFF ${resDate}] ${note}`;
        }

        const prevStatus = ship.reconciliation_status;
        ship.reconciliation_status = nextRecon;
        ship.updated_at = new Date().toISOString();

        const rec = {
          id: `66666666-cccc-4ccc-8ccc-${String(mockState.varianceResolutions.length + 1).padStart(12, '0')}`,
          idempotency_key: idempKey,
          shipment_id: shipmentId,
          sale_id: ship.sale_id,
          resolution,
          note,
          resolution_date: resDate,
          fx_rate_snapshot: fx,
          resolved_amount_khr: resolvedKhr,
          resolved_amount_usd: resolvedUsd,
          remaining_shortage_khr: nextShortageKhr,
          remaining_outstanding_usd: nextOutstandingUsd,
          previous_reconciliation_status: prevStatus,
          resulting_reconciliation_status: nextRecon,
          payment_method_id: args.p_payment_method_id ?? null,
          cash_session_id: args.p_cash_session_id ?? null,
          payment_id: paymentId,
          journal_entry_id: journalEntryId,
          resolved_by: actorId,
          resolved_at: new Date().toISOString(),
        };
        mockState.varianceResolutions.push(rec);
        mockState.auditLogs.push({
          actor_user_id: actorId,
          action: 'APPROVE',
          module: 'sales',
          record_id: shipmentId,
          metadata: {
            event: 'COURIER_VARIANCE_RESOLVED',
            resolution,
            paymentId,
            journalEntryId,
          },
        });

        return {
          data: {
            idempotentReplay: false,
            resolutionRecord: rec,
            shipmentId,
            reconciliationStatus: nextRecon,
            shortageAmountKhr: nextShortageKhr,
            paymentId,
            journalEntryId,
            remainingOutstandingUsd: nextOutstandingUsd,
            remainingShortageKhr: nextShortageKhr,
          },
          error: null,
        };
      }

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
          waybill_image_file_id: (payload.waybill_image_file_id as string | null) ?? null,
          received_at: null,
          received_by: null,
          received_note: null,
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
      const nextReconStatus =
        typeof payload.reconciliation_status === 'string'
          ? payload.reconciliation_status
          : before.reconciliation_status;
      if (
        (before.reconciliation_status === 'VARIANCE_FLAGGED' ||
          before.reconciliation_status === 'DISPUTED') &&
        nextReconStatus !== before.reconciliation_status &&
        !args.p_can_approve_review
      ) {
        return {
          data: null,
          error: {
            message:
              'AUTH_FORBIDDEN: Permission cod.variance.approve is required to change variance reconciliation status',
          },
        };
      }
      if (
        before.payout_batch_id &&
        nextReconStatus !== before.reconciliation_status &&
        (nextReconStatus === 'UNRECONCILED' || nextReconStatus === 'MATCHED')
      ) {
        return {
          data: null,
          error: {
            message:
              'VALIDATION_FAILED: Batch-linked shipment cannot return to UNRECONCILED or MATCHED outside payout settle/resolve RPCs',
          },
        };
      }
      if (before.payout_batch_id) {
        const nextSaleIdCheck = updateSaleId ? requestedSaleId : before.sale_id;
        if (
          (payload.cod_amount_khr !== undefined &&
            Number(payload.cod_amount_khr) !== before.cod_amount_khr) ||
          (payload.actual_courier_fee_khr !== undefined &&
            payload.actual_courier_fee_khr !== before.actual_courier_fee_khr) ||
          nextSaleIdCheck !== before.sale_id ||
          (payload.awb_number !== undefined &&
            String(payload.awb_number) !== before.awb_number) ||
          payload.review_status === 'REJECTED'
        ) {
          return {
            data: null,
            error: {
              message:
                'VALIDATION_FAILED: Financial, invoice, and AWB fields on a batch-linked shipment are immutable',
            },
          };
        }
      }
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
        waybill_image_file_id:
          'waybill_image_file_id' in payload
            ? ((payload.waybill_image_file_id as string | null) ?? null)
            : before.waybill_image_file_id ?? null,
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
  mockState.courierPayoutReconciliationEnabled = false;
  mockState.writeoffAccountCode = '6030';
  mockState.staleVarianceDays = 14;
  mockState.ledgerAccounts = [
    { code: '1100', is_active: true },
    { code: '6030', is_active: true },
    { code: '6190', is_active: true },
  ];
  mockState.activeModeALocks = 0;
  mockState.simulateUniqueViolationOnce = null;
  mockState.varianceResolutions = [];
  mockState.payoutBatches = [];
  mockState.payments = [];
  mockState.journalEntries = [];
  mockState.fileMetadataById = {
    'aaaaaaaa-bbbb-4ccc-8ddd-111111111111': {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111',
      entity_type: 'COURIER_WAYBILL',
      uploaded_by: USER_ID,
      deleted_at: null,
    },
    'aaaaaaaa-bbbb-4ccc-8ddd-222222222222': {
      id: 'aaaaaaaa-bbbb-4ccc-8ddd-222222222222',
      entity_type: 'COURIER_WAYBILL',
      uploaded_by: USER_ID,
      deleted_at: null,
    },
  };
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
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438165915',
        deliveryFeeKhr: 6200,
        codAmountKhr: 49200,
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

    // Create zero-COD linked parcel with client trying to spoof reconciliationStatus: 'SETTLED' -> ignored, forced to UNRECONCILED
    const prepaidRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438165777',
        waybillSortingCode: 'A21-185-203',
        shipDate: '2026-12-03',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
        overrideCodAmountReason: 'Zero-COD prepaid replacement parcel',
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
        overrideCodAmountReason: 'Customer adjusted parcel COD amount with manager approval',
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

    const oldTenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const recentTwoDaysAgo = new Date(Date.now() - 2 * 86_400_000).toISOString();
    mockState.shipments.push(
      {
        ...(mockState.shipments[0]!),
        id: 'dddddddd-3333-4333-8333-333333333333',
        awb_number: 'J01438169993',
        reconciliation_status: 'VARIANCE_FLAGGED',
        payout_batch_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        updated_at: oldTenDaysAgo,
        created_at: oldTenDaysAgo,
      },
      {
        ...(mockState.shipments[0]!),
        id: 'dddddddd-4444-4444-8444-444444444444',
        awb_number: 'J01438169994',
        reconciliation_status: 'DISPUTED',
        payout_batch_id: null,
        updated_at: recentTwoDaysAgo,
        created_at: recentTwoDaysAgo,
      },
    );

    // Cashier cannot access admin diagnostic endpoint
    const forbiddenRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(forbiddenRes.status).toBe(403);

    // Admin with settings.manage/reports.view sees orphaned SETTLED rows + stale VARIANCE_FLAGGED/DISPUTED older than N days without mutating any row
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage', 'reports.view'];
    invalidateAuthCache();

    const diagRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies?staleDays=7`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(diagRes.status).toBe(200);
    const diagBody = (await diagRes.json()) as {
      ok: boolean;
      schemaReady: boolean;
      count: number;
      rows: Array<{ id: string; awbNumber: string; payoutBatchId: string | null }>;
      staleVarianceDays: number;
      staleVarianceCount: number;
      staleVarianceRows: Array<{
        id: string;
        awbNumber: string;
        reconciliationStatus: string;
        ageDays: number;
      }>;
    };
    expect(diagBody.ok).toBe(true);
    expect(diagBody.schemaReady).toBe(true);
    expect(diagBody.count).toBe(1);
    expect(diagBody.rows).toHaveLength(1);
    expect(diagBody.rows[0]?.awbNumber).toBe('J01438169991');
    expect(diagBody.rows[0]?.payoutBatchId).toBeNull();
    expect(diagBody.staleVarianceDays).toBe(7);
    expect(diagBody.staleVarianceCount).toBe(1);
    expect(diagBody.staleVarianceRows).toHaveLength(1);
    expect(diagBody.staleVarianceRows[0]?.awbNumber).toBe('J01438169993');
    expect(diagBody.staleVarianceRows[0]?.ageDays).toBeGreaterThanOrEqual(9);

    // Configurable N days threshold (staleDays=1 includes the 2-day-old DISPUTED row as well)
    const diagOneDayRes = await fetch(
      `${baseUrl}/api/admin/courier-settlement-anomalies?staleDays=1`,
      {
        headers: { Authorization: `Bearer ${makeFakeJwt()}` },
      },
    );
    expect(diagOneDayRes.status).toBe(200);
    const diagOneDayBody = (await diagOneDayRes.json()) as { staleVarianceCount: number };
    expect(diagOneDayBody.staleVarianceCount).toBe(2);

    // Ensure diagnostic did NOT mutate any bad row
    expect(mockState.shipments[0]?.reconciliation_status).toBe('SETTLED');
    expect(mockState.shipments[0]?.payout_batch_id).toBeNull();
    expect(mockState.shipments[2]?.reconciliation_status).toBe('VARIANCE_FLAGGED');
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

    // Standalone unlinked POST without saleId is blocked with 400 VALIDATION_FAILED
    const unlinkedPostRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: null,
        awbNumber: 'J01438160998',
        deliveryFeeKhr: 6000,
        codAmountKhr: 48000,
      }),
    });
    expect(unlinkedPostRes.status).toBe(400);

    // Create waybill linked to eligible SALE_ID, then verify PATCH cannot unlink (saleId: null) or link to ineligible sales
    const draftRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438160999',
        deliveryFeeKhr: 6000,
        codAmountKhr: 48000,
      }),
    });
    expect(draftRes.status).toBe(201);
    const { shipment: draft } = (await draftRes.json()) as { shipment: { id: string } };

    const unlinkPatchRes = await fetch(`${baseUrl}/api/shipments/${draft.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ saleId: null }),
    });
    expect(unlinkPatchRes.status).toBe(400);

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

  it('Audit Fixes 5.1 & 5.5: blocks reopening VARIANCE_FLAGGED/DISPUTED (even for Admin), freezes batch-linked fields, and requires cod.variance.approve', async () => {
    // 1. Create shipment as manager, flag variance, and link to a payout batch
    mockState.roleKey = 'admin';
    mockState.rolePermissions = [
      'pos.access',
      'cod.waybill.manage',
      'cod.variance.approve',
      'settings.manage',
    ];
    invalidateAuthCache();

    const createRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438164444',
        codAmountKhr: 48011,
        deliveryFeeKhr: 6000,
      }),
    });
    expect(createRes.status).toBe(201);
    const { shipment: created } = (await createRes.json()) as {
      shipment: { id: string };
    };

    const row = mockState.shipments.find((s) => s.id === created.id)!;
    row.reconciliation_status = 'VARIANCE_FLAGGED';
    row.payout_batch_id = 'ffffffff-ffff-4fff-8fff-000000000099';

    // Admin CANNOT reopen VARIANCE_FLAGGED -> UNRECONCILED (400 VALIDATION_FAILED)
    const reopenVarRes = await fetch(`${baseUrl}/api/shipments/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'UNRECONCILED' }),
    });
    expect(reopenVarRes.status).toBe(400);

    // Admin CANNOT transition batch-linked VARIANCE_FLAGGED -> MATCHED (400 VALIDATION_FAILED)
    const matchedRes = await fetch(`${baseUrl}/api/shipments/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'MATCHED' }),
    });
    expect(matchedRes.status).toBe(400);

    // Admin CANNOT mutate codAmountKhr, saleId, awbNumber, or reject on batch-linked variance row
    for (const payload of [
      { codAmountKhr: 10000 },
      { saleId: null },
      { awbNumber: 'J01438164999' },
      { reviewStatus: 'REJECTED' },
    ]) {
      const mutateRes = await fetch(`${baseUrl}/api/shipments/${created.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeFakeJwt()}`,
        },
        body: JSON.stringify(payload),
      });
      expect(mutateRes.status).toBe(400);
    }

    // Admin CAN transition VARIANCE_FLAGGED -> DISPUTED and update notes, but still CANNOT reopen DISPUTED -> UNRECONCILED
    const disputeRes = await fetch(`${baseUrl}/api/shipments/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'DISPUTED', notes: 'Escalated to courier' }),
    });
    expect(disputeRes.status).toBe(200);

    const reopenDisputedRes = await fetch(`${baseUrl}/api/shipments/${created.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'UNRECONCILED' }),
    });
    expect(reopenDisputedRes.status).toBe(400);

    // 2. Audit 5.5: DRAFT_AI approval rejects sales.void / expenses.approve alone and requires cod.variance.approve
    const draftRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438164555',
        codAmountKhr: 49200,
      }),
    });
    expect(draftRes.status).toBe(201);
    const { shipment: draftShip } = (await draftRes.json()) as { shipment: { id: string } };
    mockState.shipments.find((s) => s.id === draftShip.id)!.review_status = 'DRAFT_AI';

    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void', 'expenses.approve'];
    invalidateAuthCache();

    const forbiddenReview = await fetch(`${baseUrl}/api/shipments/${draftShip.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reviewStatus: 'APPROVED' }),
    });
    expect(forbiddenReview.status).toBe(403);

    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve'];
    invalidateAuthCache();

    const okReview = await fetch(`${baseUrl}/api/shipments/${draftShip.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reviewStatus: 'APPROVED' }),
    });
    expect(okReview.status).toBe(200);

    // 3. A1: Pre-batch (payout_batch_id IS NULL) VARIANCE_FLAGGED -> UNRECONCILED is blocked for cod.waybill.manage-only, allowed for cod.variance.approve
    mockState.shipments.find((s) => s.id === draftShip.id)!.reconciliation_status =
      'VARIANCE_FLAGGED';
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    invalidateAuthCache();

    const cashierReopenBlocked = await fetch(`${baseUrl}/api/shipments/${draftShip.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'UNRECONCILED' }),
    });
    expect(cashierReopenBlocked.status).toBe(403);

    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve'];
    invalidateAuthCache();

    const approverReopenOk = await fetch(`${baseUrl}/api/shipments/${draftShip.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reconciliationStatus: 'UNRECONCILED' }),
    });
    expect(approverReopenOk.status).toBe(200);
  });

  it('A2: resolves VARIANCE_FLAGGED/DISPUTED shipments via POST /api/shipments/:id/resolve-variance (DISPUTE, RECEIVED_LATER partial/full, WRITE_OFF DR 6030 / CR 1100, self-approval & idempotency)', async () => {
    // Seed a COD shipment in VARIANCE_FLAGGED with $10 remaining open AR (41,000 KHR)
    mockState.courierPayoutReconciliationEnabled = true;
    invalidateStoreSettingsCache();
    mockState.roleKey = 'admin';
    mockState.rolePermissions = [
      'pos.access',
      'cod.waybill.manage',
      'cod.variance.approve',
      'settings.manage',
    ];
    invalidateAuthCache();

    const createRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: UNPAID_SALE_ID, // overwritten to COD below to isolate test state
        awbNumber: 'J01438165888',
        codAmountKhr: 41000,
      }),
    });
    // UNPAID_SALE_ID is not COD -> use COD_SECOND_SALE_ID ($12 = 49,200 KHR)
    expect(createRes.status).toBe(400);

    const validCreate = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438165888',
        codAmountKhr: 49200,
      }),
    });
    expect(validCreate.status).toBe(201);
    const { shipment } = (await validCreate.json()) as { shipment: { id: string } };

    // Simulate payout batch left it VARIANCE_FLAGGED with $10 open AR (41,000 KHR shortage)
    const shipRow = mockState.shipments.find((s) => s.id === shipment.id)!;
    shipRow.reconciliation_status = 'VARIANCE_FLAGGED';
    shipRow.payout_batch_id = 'ffffffff-ffff-4fff-8fff-000000000101';
    shipRow.shortage_amount_khr = 41000;
    mockState.salesById[COD_SECOND_SALE_ID]!.outstanding_usd = 10;

    // 1. User without cod.variance.approve is rejected (403 AUTH_FORBIDDEN)
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    invalidateAuthCache();
    const noPermRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-no-perm-1',
        resolution: 'DISPUTE',
        note: 'Trying without approve permission',
      }),
    });
    expect(noPermRes.status).toBe(403);

    // 2. Non-admin Manager self-approval on own created shipment/sale is blocked (403 SELF_APPROVAL_FORBIDDEN)
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve'];
    invalidateAuthCache();
    const selfApproveRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-self-block-1',
        resolution: 'DISPUTE',
        note: 'Manager trying self-approval',
      }),
    });
    expect(selfApproveRes.status).toBe(403);
    const selfErr = (await selfApproveRes.json()) as { error?: { code?: string } };
    expect(selfErr.error?.code).toBe('SELF_APPROVAL_FORBIDDEN');

    // 3. RECEIVED_LATER without paymentMethodId fails validation (400)
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve'];
    invalidateAuthCache();
    const missingMethodRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-missing-method-1',
        resolution: 'RECEIVED_LATER',
        note: 'Courier transferred shortage',
      }),
    });
    expect(missingMethodRes.status).toBe(400);

    // 4. DISPUTE keeps open AR and transitions to DISPUTED
    const disputeRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-dispute-1',
        resolution: 'DISPUTE',
        note: 'J&T branch investigating missing 41,000 KHR parcel COD',
      }),
    });
    expect(disputeRes.status).toBe(201);
    const disputeBody = (await disputeRes.json()) as {
      shipment: { reconciliationStatus: string };
      remainingOutstandingUsd: number;
      journalEntryId: string | null;
      paymentId: string | null;
    };
    expect(disputeBody.shipment.reconciliationStatus).toBe('DISPUTED');
    expect(disputeBody.remainingOutstandingUsd).toBe(10);
    expect(disputeBody.paymentId).toBeNull();
    expect(disputeBody.journalEntryId).toBeNull();

    // 5. RECEIVED_LATER partial recovery (20,500 KHR = $5) creates payment, keeps VARIANCE_FLAGGED with $5 remaining
    const partialRecRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-rec-partial-1',
        resolution: 'RECEIVED_LATER',
        paymentMethodId: BANK_METHOD_ID,
        receivedAmountKhr: 20500,
        note: 'Courier paid half of shortage via ABA',
      }),
    });
    expect(partialRecRes.status).toBe(201);
    const partialBody = (await partialRecRes.json()) as {
      shipment: { reconciliationStatus: string };
      paymentId: string | null;
      remainingOutstandingUsd: number;
      remainingShortageKhr: number | null;
    };
    expect(partialBody.shipment.reconciliationStatus).toBe('VARIANCE_FLAGGED');
    expect(partialBody.paymentId).toBeTruthy();
    expect(partialBody.remainingOutstandingUsd).toBe(5);
    expect(partialBody.remainingShortageKhr).toBe(20500);
    expect(mockState.payments).toHaveLength(1);

    // 6. Strict idempotent replay returns 200 without duplicating payment; different resolution with same key returns 409
    const replayRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-rec-partial-1',
        resolution: 'RECEIVED_LATER',
        paymentMethodId: BANK_METHOD_ID,
        receivedAmountKhr: 20500,
        note: 'Courier paid half of shortage via ABA',
      }),
    });
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as { idempotentReplay: boolean; paymentId: string | null };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.paymentId).toBe(partialBody.paymentId);
    expect(mockState.payments).toHaveLength(1);

    const conflictReplay = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-rec-partial-1',
        resolution: 'WRITE_OFF',
        note: 'Conflicting reuse of key',
      }),
    });
    expect(conflictReplay.status).toBe(409);

    // 7. WRITE_OFF clears remaining $5 AR via DR 6030 / CR 1100 and transitions shipment to SETTLED
    const writeOffRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-writeoff-1',
        resolution: 'WRITE_OFF',
        note: 'Approved shipping expense write-off for unrecovered $5 shortage',
      }),
    });
    expect(writeOffRes.status).toBe(201);
    const writeOffBody = (await writeOffRes.json()) as {
      shipment: { reconciliationStatus: string };
      journalEntryId: string | null;
      remainingOutstandingUsd: number;
      remainingShortageKhr: number | null;
    };
    expect(writeOffBody.shipment.reconciliationStatus).toBe('SETTLED');
    expect(writeOffBody.journalEntryId).toBeTruthy();
    expect(writeOffBody.remainingOutstandingUsd).toBe(0);
    expect(writeOffBody.remainingShortageKhr).toBe(0);
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.status).toBe('COMPLETED');
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.delivery_status).toBe('DELIVERED');
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.amount_collected_at ?? null).toBeNull();
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.written_off_at).toBeTruthy();
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.written_off_usd).toBe(5);
    expect(mockState.journalEntries).toHaveLength(1);
    expect(mockState.journalEntries[0]).toMatchObject({
      source_type: 'SHIPPING_COST',
      lines: [
        { accountCode: '6030', debitUsd: 5, creditUsd: 0 },
        { accountCode: '1100', debitUsd: 0, creditUsd: 5 },
      ],
    });

    // 8. Resolving an already SETTLED shipment fails validation (400)
    const alreadySettledRes = await fetch(`${baseUrl}/api/shipments/${shipment.id}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'res-after-settled-1',
        resolution: 'DISPUTE',
        note: 'Should be blocked after SETTLED',
      }),
    });
    expect(alreadySettledRes.status).toBe(400);
  });

  it('Task 2: validates configurable write-off ledger account via /api/settings/system and fails with CONFIG_MISSING when unset or inactive', async () => {
    mockState.courierPayoutReconciliationEnabled = true;
    invalidateStoreSettingsCache();
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve', 'settings.manage'];
    invalidateAuthCache();

    // 1. Reject non-existent ledger account on PATCH /api/settings/system
    const invalidAccountRes = await fetch(`${baseUrl}/api/settings/system`, {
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
        courierVarianceWriteoffAccountCode: '9999',
      }),
    });
    expect(invalidAccountRes.status).toBe(400);

    // 2. Accept active alternate account '6190'
    const validAccountRes = await fetch(`${baseUrl}/api/settings/system`, {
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
        courierVarianceWriteoffAccountCode: '6190',
      }),
    });
    expect(validAccountRes.status).toBe(200);
    const validAccountBody = (await validAccountRes.json()) as {
      settings: { courier_variance_writeoff_account_code: string | null };
    };
    expect(validAccountBody.settings.courier_variance_writeoff_account_code).toBe('6190');

    const getSettingsRes = await fetch(`${baseUrl}/api/settings/system`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(getSettingsRes.status).toBe(200);
    const getSettingsBody = (await getSettingsRes.json()) as {
      settings: { courierVarianceWriteoffAccountCode: string | null };
    };
    expect(getSettingsBody.settings.courierVarianceWriteoffAccountCode).toBe('6190');

    // 3. Create flagged shipment, verify unset account raises 400 CONFIG_MISSING, then 6190 posts DR 6190 / CR 1100
    const sale = mockState.salesById[COD_SECOND_SALE_ID]!;
    sale.delivery_status = 'DELIVERED';
    sale.outstanding_usd = 5;
    const shipId = 'cccccccc-cccc-4ccc-8ccc-000000000902';
    mockState.shipments.push({
      id: shipId,
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: COD_SECOND_SALE_ID,
      awb_number: 'J01438179902',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-08',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'WriteOff Config Cust',
      recipient_phone_waybill: '012888999',
      recipient_address_waybill: null,
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 49200,
      cod_amount_usd: 12,
      courier_fx_rate: 4100,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: 500,
      net_payout_khr: 48700,
      payout_date: '2026-12-09',
      source: 'MANUAL',
      barcode_top_awb: null,
      barcode_bottom_awb: null,
      triple_check_passed: false,
      review_status: 'LINKED',
      reconciliation_status: 'VARIANCE_FLAGGED',
      payout_batch_id: 'ffffffff-ffff-4fff-8fff-000000000902',
      shortage_amount_khr: 20500,
      variance_reason: 'COD_MISMATCH',
      notes: null,
      created_by: OTHER_USER_ID,
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-09T10:00:00Z',
      sales: {
        id: COD_SECOND_SALE_ID,
        invoice_number: String(sale.invoice_number),
        seller_id: OTHER_USER_ID,
        status: 'COD',
        delivery_status: 'DELIVERED',
        amount_collected_at: null,
      },
    });

    mockState.writeoffAccountCode = null;
    const unsetErrRes = await fetch(`${baseUrl}/api/shipments/${shipId}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 't2-unset-err-1',
        resolution: 'WRITE_OFF',
        note: 'Should fail CONFIG_MISSING when unset',
      }),
    });
    expect(unsetErrRes.status).toBe(503);
    const unsetErrBody = (await unsetErrRes.json()) as { error?: { code?: string } };
    expect(unsetErrBody.error?.code).toBe('CONFIG_MISSING');

    mockState.writeoffAccountCode = '6190';
    const okRes = await fetch(`${baseUrl}/api/shipments/${shipId}/resolve-variance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        idempotencyKey: 't2-6190-ok-1',
        resolution: 'WRITE_OFF',
        note: 'Approved write-off to configured 6190 account',
      }),
    });
    expect(okRes.status).toBe(201);
    expect(mockState.journalEntries).toHaveLength(1);
    expect(mockState.journalEntries[0]).toMatchObject({
      source_type: 'SHIPPING_COST',
      lines: [
        { accountCode: '6190', debitUsd: 5, creditUsd: 0 },
        { accountCode: '1100', debitUsd: 0, creditUsd: 5 },
      ],
    });
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.delivery_status).toBe('DELIVERED');
    expect(mockState.salesById[COD_SECOND_SALE_ID]?.written_off_usd).toBe(5);
  });

  it('Phase C (C1/C2/C3): supports unsettledOnly, server-side displayStatus, needsAttentionCount, GET variance-resolutions, and GET payout-batches/:id', async () => {
    mockState.courierPayoutReconciliationEnabled = true;
    invalidateStoreSettingsCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve'];
    invalidateAuthCache();

    const batchId = 'ffffffff-ffff-4fff-8fff-000000000202';
    mockState.payoutBatches.push({
      id: batchId,
      batch_number: 'CPB-20261209-001',
      shipping_provider_id: JTE_PROVIDER_ID,
      payout_date: '2026-12-09',
      payment_method_id: BANK_METHOD_ID,
      cash_session_id: null,
      courier_fx_rate: 4100,
      source_filename: 'weekly-close.xlsx',
      total_shipments: 1,
      total_cod_khr: 48011,
      total_courier_fee_khr: 500,
      total_net_payout_khr: 47511,
      total_settled_usd: 11.59,
      notes: 'Weekly ABA transfer',
      settled_by: USER_ID,
      settled_at: '2026-12-09T09:00:00Z',
      shipping_providers: {
        id: JTE_PROVIDER_ID,
        code: 'JTE',
        name_en: 'J&T Express',
        name_km: 'J&T Express',
      },
      payment_methods: {
        id: BANK_METHOD_ID,
        code: 'ABA_BANK',
        name_en: 'ABA Bank Transfer',
        name_km: 'ផ្ទេរប្រាក់តាម ABA',
      },
    });

    // 1. Settled shipment linked to batchId
    mockState.shipments.push({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000301',
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: SALE_ID,
      awb_number: 'J01438170001',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-07',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'Settled Cust',
      recipient_phone_waybill: '092741806',
      recipient_address_waybill: null,
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 48011,
      cod_amount_usd: 11.71,
      courier_fx_rate: 4100,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: 500,
      net_payout_khr: 47511,
      payout_date: '2026-12-09',
      source: 'AI',
      barcode_top_awb: 'J01438170001',
      barcode_bottom_awb: 'J01438170001',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'SETTLED',
      payout_batch_id: batchId,
      shortage_amount_khr: 0,
      variance_reason: null,
      notes: null,
      created_by: USER_ID,
      created_at: '2026-12-07T08:00:00Z',
      updated_at: '2026-12-09T09:00:00Z',
      sales: {
        id: SALE_ID,
        invoice_number: 'INV-2026-00101',
        seller_id: USER_ID,
        status: 'COD',
        delivery_status: 'DELIVERED',
        amount_collected_at: '2026-12-09T09:00:00Z',
      },
    });

    // 2. Delivered unpaid COD shipment awaiting payout
    mockState.shipments.push({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000302',
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: COD_SECOND_SALE_ID,
      awb_number: 'J01438170002',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-08',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'Open COD Cust',
      recipient_phone_waybill: '011111117',
      recipient_address_waybill: null,
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 49200,
      cod_amount_usd: 12,
      courier_fx_rate: null,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: null,
      net_payout_khr: 48700,
      payout_date: null,
      source: 'AI',
      barcode_top_awb: 'J01438170002',
      barcode_bottom_awb: 'J01438170002',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'UNRECONCILED',
      payout_batch_id: null,
      shortage_amount_khr: 0,
      variance_reason: null,
      notes: null,
      created_by: USER_ID,
      created_at: '2026-12-08T08:00:00Z',
      updated_at: '2026-12-08T08:00:00Z',
      sales: {
        id: COD_SECOND_SALE_ID,
        invoice_number: 'INV-2026-00109',
        seller_id: USER_ID,
        status: 'COD',
        delivery_status: 'DELIVERED',
        amount_collected_at: null,
      },
    });

    // 3. AI Draft pending approval + VARIANCE_FLAGGED shipment -> 2 NEEDS_ATTENTION rows
    mockState.shipments.push({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000303',
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: null,
      awb_number: 'J01438170003',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-08',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'Draft Cust',
      recipient_phone_waybill: '012999888',
      recipient_address_waybill: null,
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 30000,
      cod_amount_usd: 7.32,
      courier_fx_rate: null,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 300,
      actual_courier_fee_khr: null,
      net_payout_khr: 29700,
      payout_date: null,
      source: 'AI',
      barcode_top_awb: 'J01438170003',
      barcode_bottom_awb: 'J01438170003',
      triple_check_passed: true,
      review_status: 'DRAFT_AI',
      reconciliation_status: 'UNRECONCILED',
      payout_batch_id: null,
      shortage_amount_khr: 0,
      variance_reason: null,
      notes: null,
      created_by: USER_ID,
      created_at: '2026-12-08T09:00:00Z',
      updated_at: '2026-12-08T09:00:00Z',
      sales: null,
    });

    const phaseCOtherSaleId = '88888888-8888-4888-8888-000000000304';
    mockState.salesById[phaseCOtherSaleId] = {
      id: phaseCOtherSaleId,
      invoice_number: 'INV-2026-00304',
      seller_id: OTHER_USER_ID,
      status: 'COD',
      delivery_status: 'DELIVERED',
      outstanding_usd: 11.71,
      shipping_provider_id: JTE_PROVIDER_ID,
      courier_name: 'J&T Express',
      customer_name_snapshot: 'Variance Cust',
      customer_phone_snapshot: '012777666',
      customer_address_snapshot: 'Phnom Penh',
      fx_rate_snapshot: 4100,
    };

    mockState.shipments.push({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000304',
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: phaseCOtherSaleId,
      awb_number: 'J01438170004',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-08',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'Variance Cust',
      recipient_phone_waybill: '012777666',
      recipient_address_waybill: null,
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 48011,
      cod_amount_usd: 11.71,
      courier_fx_rate: 4100,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: 500,
      net_payout_khr: 47511,
      payout_date: '2026-12-09',
      source: 'AI',
      barcode_top_awb: 'J01438170004',
      barcode_bottom_awb: 'J01438170004',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'VARIANCE_FLAGGED',
      payout_batch_id: 'ffffffff-ffff-4fff-8fff-000000000999',
      shortage_amount_khr: 5000,
      variance_reason: 'COD_MISMATCH',
      notes: null,
      created_by: OTHER_USER_ID,
      created_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-09T10:00:00Z',
      sales: {
        id: phaseCOtherSaleId,
        invoice_number: 'INV-2026-00304',
        seller_id: OTHER_USER_ID,
        status: 'COD',
        delivery_status: 'DELIVERED',
        amount_collected_at: null,
      },
    });

    // unsettledOnly=true drops Settled (301) and batch-linked (304), returns open 302 + 303
    const unsettledRes = await fetch(
      `${baseUrl}/api/shipments?paymentFilter=COD&unsettledOnly=true`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(unsettledRes.status).toBe(200);
    const unsettledBody = (await unsettledRes.json()) as {
      shipments: Array<{ awbNumber: string }>;
      summary: { needsAttentionCount: number };
    };
    expect(unsettledBody.shipments.map((s) => s.awbNumber).sort()).toEqual([
      'J01438170002',
      'J01438170003',
    ]);

    // displayStatus=NEEDS_ATTENTION filters server-side across pages and preserves needsAttentionCount=2
    const attentionRes = await fetch(
      `${baseUrl}/api/shipments?displayStatus=NEEDS_ATTENTION`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(attentionRes.status).toBe(200);
    const attentionBody = (await attentionRes.json()) as {
      shipments: Array<{ awbNumber: string }>;
      totalCount: number;
      summary: { needsAttentionCount: number; totalShipments: number };
    };
    expect(attentionBody.totalCount).toBe(2);
    expect(attentionBody.summary.needsAttentionCount).toBe(2);
    expect(attentionBody.shipments.map((s) => s.awbNumber).sort()).toEqual([
      'J01438170003',
      'J01438170004',
    ]);

    // displayStatus=DELIVERED_AWAITING_PAYOUT returns only 302 while reporting needsAttentionCount=2
    const readyRes = await fetch(
      `${baseUrl}/api/shipments?displayStatus=DELIVERED_AWAITING_PAYOUT`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(readyRes.status).toBe(200);
    const readyBody = (await readyRes.json()) as {
      shipments: Array<{ awbNumber: string }>;
      totalCount: number;
      summary: { needsAttentionCount: number };
    };
    expect(readyBody.totalCount).toBe(1);
    expect(readyBody.summary.needsAttentionCount).toBe(2);
    expect(readyBody.shipments[0]?.awbNumber).toBe('J01438170002');

    // payoutBatchId query filter scopes to settled batch shipments
    const byBatchRes = await fetch(
      `${baseUrl}/api/shipments?payoutBatchId=${batchId}`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(byBatchRes.status).toBe(200);
    const byBatchBody = (await byBatchRes.json()) as {
      shipments: Array<{ awbNumber: string }>;
    };
    expect(byBatchBody.shipments.map((s) => s.awbNumber)).toEqual(['J01438170001']);

    // GET /api/shipments/payout-batches/:id returns batch header + shipments; 404 for unknown
    const batchDetailRes = await fetch(
      `${baseUrl}/api/shipments/payout-batches/${batchId}`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(batchDetailRes.status).toBe(200);
    const batchDetailBody = (await batchDetailRes.json()) as {
      batch: { batchNumber: string };
      shipments: Array<{ awbNumber: string }>;
    };
    expect(batchDetailBody.batch.batchNumber).toBe('CPB-20261209-001');
    expect(batchDetailBody.shipments.map((s) => s.awbNumber)).toEqual(['J01438170001']);

    const missingBatchRes = await fetch(
      `${baseUrl}/api/shipments/payout-batches/ffffffff-ffff-4fff-8fff-000000000998`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(missingBatchRes.status).toBe(404);

    // Resolve variance on 304 (created by OTHER_USER_ID so manager is not self-approving) and fetch history
    const resolveRes = await fetch(
      `${baseUrl}/api/shipments/cccccccc-cccc-4ccc-8ccc-000000000304/resolve-variance`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${makeFakeJwt()}`,
        },
        body: JSON.stringify({
          idempotencyKey: 'c1-history-test-1',
          resolution: 'DISPUTE',
          note: 'Branch confirmed 5,000 KHR deduction review',
        }),
      },
    );
    expect(resolveRes.status).toBe(201);

    const historyRes = await fetch(
      `${baseUrl}/api/shipments/cccccccc-cccc-4ccc-8ccc-000000000304/variance-resolutions`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as {
      resolutions: Array<{
        resolution: string;
        note: string;
        resolvedByNameEn: string | null;
      }>;
    };
    expect(historyBody.resolutions).toHaveLength(1);
    expect(historyBody.resolutions[0]).toMatchObject({
      resolution: 'DISPUTE',
      note: 'Branch confirmed 5,000 KHR deduction review',
      resolvedByNameEn: 'Finance Manager',
    });
  });

  it('Task 3: read-only legacy data diagnostic checks all 4 anomalies, paginates, uses configurable default 14d, returns empty for clean data, and blocks non-admin', async () => {
    const cleanBatchId = 'ffffffff-ffff-4fff-8fff-000000000311';
    const cleanPayId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000311';

    // Clean baseline data: settled shipment linked to batch, payment sum matches batch, linked sale COMPLETED with outstanding_usd = 0
    mockState.payments.push({
      id: cleanPayId,
      idempotency_key: 'clean-batch-1:cust:walkin',
      payment_scope: 'CUSTOMER_RECEIPT',
      status: 'POSTED',
      total_amount_usd: 15.25,
    });
    mockState.payoutBatches.push({
      id: cleanBatchId,
      batch_number: 'CPB-CLEAN-001',
      idempotency_key: 'clean-batch-1',
      shipping_provider_id: JTE_PROVIDER_ID,
      payout_date: '2026-12-09',
      source_filename: 'clean.xlsx',
      total_shipments: 1,
      total_cod_khr: 62525,
      total_courier_fee_khr: 0,
      total_net_payout_khr: 62525,
      total_settled_usd: 15.25,
      payment_ids: [cleanPayId],
      settled_at: '2026-12-09T10:00:00Z',
      shipping_providers: { code: 'JTE', name_en: 'J&T Express', name_km: 'J&T Express' },
    });
    mockState.shipments.push({
      id: 'cccccccc-cccc-4ccc-8ccc-000000000401',
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: OTHER_SALE_ID,
      awb_number: 'J01438170401',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-08',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'Clean Cust',
      recipient_phone_waybill: '012000001',
      recipient_address_waybill: null,
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 0,
      cod_amount_khr: 62525,
      cod_amount_usd: 15.25,
      courier_fx_rate: 4100,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 0,
      actual_courier_fee_khr: 0,
      net_payout_khr: 62525,
      payout_date: '2026-12-09',
      source: 'AI',
      barcode_top_awb: 'J01438170401',
      barcode_bottom_awb: 'J01438170401',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'SETTLED',
      payout_batch_id: cleanBatchId,
      notes: null,
      created_by: USER_ID,
      created_at: '2026-12-08T08:00:00Z',
      updated_at: '2026-12-09T10:00:00Z',
      sales: {
        id: OTHER_SALE_ID,
        invoice_number: 'INV-2026-00102',
        seller_id: OTHER_USER_ID,
        status: 'COMPLETED',
        delivery_status: 'COLLECTED',
        amount_collected_at: '2026-12-09T10:00:00Z',
        outstanding_usd: 0,
      },
    });

    // 1. Non-admin (cashier & reports.view-only user) must receive 403 AUTH_FORBIDDEN
    const cashierRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(cashierRes.status).toBe(403);

    mockState.roleKey = 'viewer';
    mockState.rolePermissions = ['reports.view', 'dashboard.view'];
    invalidateAuthCache();
    const reportsOnlyRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(reportsOnlyRes.status).toBe(403);

    // 2. Manager (cod.variance.approve) can access and gets zero anomalies for clean data
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['cod.variance.approve'];
    invalidateAuthCache();

    const cleanRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(cleanRes.status).toBe(200);
    const cleanBody = (await cleanRes.json()) as {
      ok: boolean;
      count: number;
      rows: unknown[];
      staleVarianceDays: number;
      staleVarianceCount: number;
      staleVarianceRows: unknown[];
      batchPaymentMismatchCount: number;
      batchPaymentMismatchRows: unknown[];
      settledCodOpenArCount: number;
      settledCodOpenArRows: unknown[];
      totalAnomalies: number;
    };
    expect(cleanBody.ok).toBe(true);
    expect(cleanBody.staleVarianceDays).toBe(14);
    expect(cleanBody.count).toBe(0);
    expect(cleanBody.staleVarianceCount).toBe(0);
    expect(cleanBody.batchPaymentMismatchCount).toBe(0);
    expect(cleanBody.settledCodOpenArCount).toBe(0);
    expect(cleanBody.totalAnomalies).toBe(0);
    expect(cleanBody.rows).toEqual([]);
    expect(cleanBody.staleVarianceRows).toEqual([]);
    expect(cleanBody.batchPaymentMismatchRows).toEqual([]);
    expect(cleanBody.settledCodOpenArRows).toEqual([]);

    // 3. Seed bad data across ALL 4 checks
    const twentyDaysAgo = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const badPayId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000312';
    const reversedPayId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000313';
    const badBatchId1 = 'ffffffff-ffff-4fff-8fff-000000000312';
    const badBatchId2 = 'ffffffff-ffff-4fff-8fff-000000000313';

    mockState.payments.push(
      {
        id: badPayId,
        idempotency_key: 'bad-batch-1:cust:walkin',
        payment_scope: 'CUSTOMER_RECEIPT',
        status: 'POSTED',
        total_amount_usd: 10.0,
      },
      {
        id: reversedPayId,
        idempotency_key: 'bad-batch-2:cust:walkin',
        payment_scope: 'CUSTOMER_RECEIPT',
        status: 'REVERSED',
        total_amount_usd: 18.0,
      },
    );
    mockState.payoutBatches.push(
      {
        id: badBatchId1,
        batch_number: 'CPB-BAD-001',
        idempotency_key: 'bad-batch-1',
        shipping_provider_id: JTE_PROVIDER_ID,
        payout_date: '2026-12-08',
        total_shipments: 1,
        total_net_payout_khr: 50000,
        total_settled_usd: 12.5, // != 10.00 POSTED payment
        payment_ids: [badPayId],
        settled_at: '2026-12-08T10:00:00Z',
        shipping_providers: { code: 'JTE', name_en: 'J&T Express', name_km: 'J&T Express' },
      },
      {
        id: badBatchId2,
        batch_number: 'CPB-BAD-002',
        idempotency_key: 'bad-batch-2',
        shipping_provider_id: JTE_PROVIDER_ID,
        payout_date: '2026-12-07',
        total_shipments: 1,
        total_net_payout_khr: 73800,
        total_settled_usd: 18.0, // != 0.00 POSTED (payment was REVERSED)
        payment_ids: [reversedPayId],
        settled_at: '2026-12-07T10:00:00Z',
        shipping_providers: { code: 'JTE', name_en: 'J&T Express', name_km: 'J&T Express' },
      },
    );

    // Check 1 & 4: SETTLED shipment with payout_batch_id = null AND linked COD sale with outstanding_usd > 0
    // Plus another SETTLED shipment WITH a batch whose COD sale STILL has outstanding_usd > 0
    mockState.shipments.push(
      {
        ...(mockState.shipments[0]!),
        id: 'cccccccc-cccc-4ccc-8ccc-000000000402',
        sale_id: SALE_ID,
        awb_number: 'J01438170402',
        reconciliation_status: 'SETTLED',
        payout_batch_id: null,
        sales: {
          id: SALE_ID,
          invoice_number: 'INV-2026-00101',
          status: 'COD',
          delivery_status: 'DELIVERED',
          amount_collected_at: null,
          outstanding_usd: 11.71,
        },
      },
      {
        ...(mockState.shipments[0]!),
        id: 'cccccccc-cccc-4ccc-8ccc-000000000403',
        sale_id: COD_SECOND_SALE_ID,
        awb_number: 'J01438170403',
        reconciliation_status: 'SETTLED',
        payout_batch_id: cleanBatchId,
        sales: {
          id: COD_SECOND_SALE_ID,
          invoice_number: 'INV-2026-00109',
          status: 'COD',
          delivery_status: 'DELIVERED',
          amount_collected_at: null,
          outstanding_usd: 12,
        },
      },
      // Check 2: 20d old VARIANCE_FLAGGED (caught by default 14d) and 10d old DISPUTED (only caught when threshold <= 9d)
      {
        ...(mockState.shipments[0]!),
        id: 'cccccccc-cccc-4ccc-8ccc-000000000404',
        sale_id: SALE_ID,
        awb_number: 'J01438170404',
        reconciliation_status: 'VARIANCE_FLAGGED',
        payout_batch_id: cleanBatchId,
        shortage_amount_khr: 4000,
        updated_at: twentyDaysAgo,
        created_at: twentyDaysAgo,
        sales: {
          id: SALE_ID,
          invoice_number: 'INV-2026-00101',
          status: 'COD',
          delivery_status: 'DELIVERED',
          amount_collected_at: null,
          outstanding_usd: 11.71,
        },
      },
      {
        ...(mockState.shipments[0]!),
        id: 'cccccccc-cccc-4ccc-8ccc-000000000405',
        sale_id: COD_SECOND_SALE_ID,
        awb_number: 'J01438170405',
        reconciliation_status: 'DISPUTED',
        payout_batch_id: null,
        updated_at: tenDaysAgo,
        created_at: tenDaysAgo,
        sales: {
          id: COD_SECOND_SALE_ID,
          invoice_number: 'INV-2026-00109',
          status: 'COD',
          delivery_status: 'DELIVERED',
          amount_collected_at: null,
          outstanding_usd: 12,
        },
      },
    );

    // Page 1, pageSize=1 verifies server-side pagination across multi-row results
    const page1Res = await fetch(
      `${baseUrl}/api/admin/courier-settlement-anomalies?page=1&pageSize=1`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(page1Res.status).toBe(200);
    const page1Body = (await page1Res.json()) as {
      count: number;
      rows: Array<{ awbNumber: string }>;
      staleVarianceDays: number;
      staleVarianceCount: number;
      staleVarianceRows: Array<{ awbNumber: string }>;
      batchPaymentMismatchCount: number;
      batchPaymentMismatchRows: Array<{ batchNumber: string; varianceUsd: number }>;
      settledCodOpenArCount: number;
      settledCodOpenArRows: Array<{ awbNumber: string; outstandingUsd: number }>;
      totalAnomalies: number;
      pagination: {
        page: number;
        pageSize: number;
        batchPaymentMismatch: { totalCount: number; totalPages: number };
        settledCodOpenAr: { totalCount: number; totalPages: number };
      };
    };

    expect(page1Body.staleVarianceDays).toBe(14);
    expect(page1Body.count).toBe(1);
    expect(page1Body.rows.map((r) => r.awbNumber)).toEqual(['J01438170402']);
    expect(page1Body.staleVarianceCount).toBe(1);
    expect(page1Body.staleVarianceRows.map((r) => r.awbNumber)).toEqual(['J01438170404']);
    expect(page1Body.batchPaymentMismatchCount).toBe(2);
    expect(page1Body.batchPaymentMismatchRows).toHaveLength(1);
    expect(page1Body.batchPaymentMismatchRows[0]?.batchNumber).toBe('CPB-BAD-001');
    expect(page1Body.batchPaymentMismatchRows[0]?.varianceUsd).toBe(2.5);
    expect(page1Body.settledCodOpenArCount).toBe(2);
    expect(page1Body.settledCodOpenArRows).toHaveLength(1);
    expect(page1Body.totalAnomalies).toBe(6);
    expect(page1Body.pagination.page).toBe(1);
    expect(page1Body.pagination.pageSize).toBe(1);
    expect(page1Body.pagination.batchPaymentMismatch.totalPages).toBe(2);
    expect(page1Body.pagination.settledCodOpenAr.totalPages).toBe(2);

    // Page 2 returns the second page of batch mismatches & settled-COD-open-AR
    const page2Res = await fetch(
      `${baseUrl}/api/admin/courier-settlement-anomalies?page=2&pageSize=1`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    expect(page2Res.status).toBe(200);
    const page2Body = (await page2Res.json()) as {
      batchPaymentMismatchRows: Array<{ batchNumber: string; varianceUsd: number }>;
      settledCodOpenArRows: Array<{ awbNumber: string }>;
    };
    expect(page2Body.batchPaymentMismatchRows).toHaveLength(1);
    expect(page2Body.batchPaymentMismatchRows[0]?.batchNumber).toBe('CPB-BAD-002');
    expect(page2Body.batchPaymentMismatchRows[0]?.varianceUsd).toBe(18);
    expect(page2Body.settledCodOpenArRows).toHaveLength(1);
    expect(page2Body.settledCodOpenArRows[0]?.awbNumber).toBe('J01438170403');

    // Configurable threshold in system_settings (Admin sets courierStaleVarianceDays = 7 -> 10d DISPUTED is now included without ?staleDays=)
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage', 'cod.variance.approve'];
    invalidateAuthCache();

    const saveDaysRes = await fetch(`${baseUrl}/api/settings/system`, {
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
        courierStaleVarianceDays: 7,
      }),
    });
    expect(saveDaysRes.status).toBe(200);

    const configuredRes = await fetch(`${baseUrl}/api/admin/courier-settlement-anomalies`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(configuredRes.status).toBe(200);
    const configuredBody = (await configuredRes.json()) as {
      staleVarianceDays: number;
      staleVarianceCount: number;
    };
    expect(configuredBody.staleVarianceDays).toBe(7);
    expect(configuredBody.staleVarianceCount).toBe(2);

    // Strictly read-only: no shipment, sale, batch, or payment was modified by the diagnostic queries
    expect(mockState.saleUpdates).toHaveLength(0);
    expect(mockState.shipments.find((s) => s.awb_number === 'J01438170402')?.payout_batch_id).toBeNull();
    expect(mockState.shipments.find((s) => s.awb_number === 'J01438170404')?.reconciliation_status).toBe('VARIANCE_FLAGGED');
  });

  it('returns unified COD parcels with NO_WAYBILL, IN_TRANSIT, RECEIVED, FAILED_RETURNED, OVERDUE filters and settings flags', async () => {
    const oldCreatedAt = new Date(Date.now() - 48 * 3_600_000).toISOString();
    mockState.salesById[SALE_ID] = {
      ...mockState.salesById[SALE_ID],
      created_at: oldCreatedAt,
      updated_at: oldCreatedAt,
    };
    mockState.shipments.push(
      {
        id: 'cccccccc-cccc-4ccc-8ccc-000000000501',
        shipping_provider_id: JTE_PROVIDER_ID,
        sale_id: COD_SECOND_SALE_ID,
        awb_number: 'J01438170501',
        waybill_sorting_code: null,
        fb_page_name: null,
        ship_date: '2026-12-10',
        label_printed_at: null,
        hub_code: null,
        service_code: null,
        delivery_branch: null,
        branch_phone: null,
      recipient_name_waybill: 'Second COD Cust',
      recipient_phone_waybill: '011111117',
      recipient_address_waybill: 'Kandal',
      recipient_fb_name: 'FB Second Cust',
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 49200,
      cod_amount_usd: 12,
      courier_fx_rate: 4100,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: null,
      net_payout_khr: 48700,
      payout_date: null,
      source: 'AI',
      barcode_top_awb: 'J01438170501',
      barcode_bottom_awb: 'J01438170501',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'UNRECONCILED',
      notes: null,
      created_by: USER_ID,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      sales: {
        id: COD_SECOND_SALE_ID,
        invoice_number: 'INV-2026-00109',
        seller_id: USER_ID,
        status: 'COD',
        delivery_status: 'IN_TRANSIT',
        amount_collected_at: null,
        paid_usd: 0,
        outstanding_usd: 12,
        total_usd: 12,
      },
    },
    {
      id: 'cccccccc-cccc-4ccc-8ccc-000000000502',
      shipping_provider_id: JTE_PROVIDER_ID,
      sale_id: OTHER_SALE_ID,
      awb_number: 'J01438170502',
      waybill_sorting_code: null,
      fb_page_name: null,
      ship_date: '2026-12-09',
      label_printed_at: null,
      hub_code: null,
      service_code: null,
      delivery_branch: null,
      branch_phone: null,
      recipient_name_waybill: 'Chanthy',
      recipient_phone_waybill: '012345678',
      recipient_address_waybill: 'Siem Reap',
      sender_info_waybill: null,
      shipping_fee_payment_type: 'PP_CASH',
      weight_kg: 1,
      delivery_fee_khr: 6000,
      cod_amount_khr: 61500,
      cod_amount_usd: 15,
      courier_fx_rate: 4100,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 600,
      actual_courier_fee_khr: null,
      net_payout_khr: 60900,
      payout_date: '2026-12-10',
      source: 'AI',
      barcode_top_awb: 'J01438170502',
      barcode_bottom_awb: 'J01438170502',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'SETTLED',
      notes: null,
      created_by: USER_ID,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      sales: {
        id: OTHER_SALE_ID,
        invoice_number: 'INV-2026-00102',
        seller_id: OTHER_USER_ID,
        status: 'COMPLETED',
        delivery_status: 'COLLECTED',
        amount_collected_at: '2026-12-10T10:00:00Z',
        paid_usd: 15,
        outstanding_usd: 0,
        total_usd: 15,
      },
    },
  );

  const allRes = await fetch(`${baseUrl}/api/shipments/cod-parcels`, {
    headers: { Authorization: `Bearer ${makeFakeJwt()}` },
  });
  expect(allRes.status).toBe(200);
  const allJson = (await allRes.json()) as {
    ok: boolean;
    settings: {
      codRequireWaybillBeforeDispatch: boolean;
      codNoWaybillOverdueHours: number;
      courierPayoutReconciliationEnabled: boolean;
    };
    summary: {
      totalCount: number;
      noWaybillCount: number;
      inTransitCount: number;
      receivedCount: number;
      failedReturnedCount: number;
      overdueCount: number;
    };
    parcels: Array<{
      saleId: string | null;
      awbNumber: string | null;
      noWaybillYet: boolean;
      isOverdue: boolean;
      recipientFbName?: string | null;
      deliveryFeeKhr?: number;
      saleTotalUsd?: number;
    }>;
  };
  expect(allJson.ok).toBe(true);
  expect(allJson.settings).toEqual({
    codRequireWaybillBeforeDispatch: true,
    codNoWaybillOverdueHours: 24,
    courierPayoutReconciliationEnabled: false,
  });
  expect(allJson.summary.noWaybillCount).toBe(1);
  expect(allJson.summary.inTransitCount).toBe(1);
  expect(allJson.summary.receivedCount).toBe(1);
  expect(allJson.summary.failedReturnedCount).toBe(2);
  expect(allJson.summary.overdueCount).toBe(1);

  const secondParcel = allJson.parcels.find((p) => p.awbNumber === 'J01438170501');
  expect(secondParcel?.recipientFbName).toBe('FB Second Cust');
  expect(secondParcel?.deliveryFeeKhr).toBe(6000);
  expect(secondParcel?.saleTotalUsd).toBe(12);

  const noWbRes = await fetch(`${baseUrl}/api/shipments/cod-parcels?filter=NO_WAYBILL`, {
    headers: { Authorization: `Bearer ${makeFakeJwt()}` },
  });
  const noWbJson = (await noWbRes.json()) as {
    parcels: Array<{ saleId: string | null; noWaybillYet: boolean }>;
  };
  expect(noWbJson.parcels).toHaveLength(1);
  expect(noWbJson.parcels[0]).toMatchObject({ saleId: SALE_ID, noWaybillYet: true });

  const phoneRes = await fetch(`${baseUrl}/api/shipments/cod-parcels?search=011111117`, {
    headers: { Authorization: `Bearer ${makeFakeJwt()}` },
  });
  const phoneJson = (await phoneRes.json()) as {
    parcels: Array<{ awbNumber: string | null; recipientName: string | null }>;
  };
  expect(phoneJson.parcels).toHaveLength(1);
  expect(phoneJson.parcels[0]?.awbNumber).toBe('J01438170501');

  const fbSearchRes = await fetch(
    `${baseUrl}/api/shipments/cod-parcels?search=${encodeURIComponent('FB Second')}`,
    {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    },
  );
  const fbSearchJson = (await fbSearchRes.json()) as {
    parcels: Array<{ awbNumber: string | null; recipientFbName?: string | null }>;
  };
  expect(fbSearchJson.parcels).toHaveLength(1);
  expect(fbSearchJson.parcels[0]?.awbNumber).toBe('J01438170501');
});

  it('persists waybillImageFileId across POST/PATCH/GET/cod-parcels and exposes receipt audit with distinct RECEIVED displayStatus filter', async () => {
    const file1 = 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111';
    const file2 = 'aaaaaaaa-bbbb-4ccc-8ddd-222222222222';
    const token = makeFakeJwt();

    const createRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438199001',
        codAmountKhr: 48011,
        deliveryFeeKhr: 6000,
        waybillImageFileId: file1,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      shipment: { id: string; waybillImageFileId: string | null };
    };
    expect(createdBody.shipment.waybillImageFileId).toBe(file1);

    const patchRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        waybillImageFileId: file2,
      }),
    });
    expect(patchRes.status).toBe(200);
    const patchedBody = (await patchRes.json()) as {
      shipment: { waybillImageFileId: string | null };
    };
    expect(patchedBody.shipment.waybillImageFileId).toBe(file2);

    // Stamp recipient receipt audit on shipment 1 (unsettled -> RECEIVED), and add a settled shipment 2 (-> PAID)
    const ship1 = mockState.shipments.find((s) => s.id === createdBody.shipment.id)!;
    ship1.received_at = '2026-12-14T10:15:00Z';
    ship1.received_by = OTHER_USER_ID;
    ship1.received_note = 'Courier delivered & customer paid cash';
    mockState.salesById[SALE_ID] = {
      ...mockState.salesById[SALE_ID],
      status: 'COMPLETED',
      delivery_status: 'COLLECTED',
      outstanding_usd: 0,
      paid_usd: 11.71,
    };
    ship1.sales = {
      id: SALE_ID,
      invoice_number: 'INV-2026-00101',
      seller_id: USER_ID,
      status: 'COMPLETED',
      delivery_status: 'COLLECTED',
      amount_collected_at: '2026-12-14T10:15:00Z',
      total_usd: 11.71,
      paid_usd: 11.71,
      outstanding_usd: 0,
    };

    mockState.shipments.push({
      ...ship1,
      id: 'cccccccc-cccc-4ccc-8ccc-000000000902',
      sale_id: OTHER_SALE_ID,
      awb_number: 'J01438199002',
      reconciliation_status: 'SETTLED',
      waybill_image_file_id: null,
      received_at: null,
      received_by: null,
      received_note: null,
      sales: {
        id: OTHER_SALE_ID,
        invoice_number: 'INV-2026-00102',
        seller_id: OTHER_USER_ID,
        status: 'COMPLETED',
        delivery_status: 'COLLECTED',
        amount_collected_at: '2026-12-14T11:00:00Z',
        total_usd: 15,
        paid_usd: 15,
        outstanding_usd: 0,
      },
    });

    // displayStatus=RECEIVED returns only unsettled recipient-received shipment, excluding payout-settled PAID shipment
    const receivedOnlyRes = await fetch(`${baseUrl}/api/shipments?displayStatus=RECEIVED`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(receivedOnlyRes.status).toBe(200);
    const receivedOnlyJson = (await receivedOnlyRes.json()) as {
      shipments: Array<{
        awbNumber: string;
        waybillImageFileId: string | null;
        receivedAt: string | null;
        receivedBy: string | null;
        receivedByName: string | null;
        receivedNote: string | null;
      }>;
      summary: { receivedCount: number; paidCount: number };
    };
    expect(receivedOnlyJson.shipments).toHaveLength(1);
    expect(receivedOnlyJson.shipments[0]).toMatchObject({
      awbNumber: 'J01438199001',
      waybillImageFileId: file2,
      receivedAt: '2026-12-14T10:15:00Z',
      receivedBy: OTHER_USER_ID,
      receivedByName: 'Store Manager',
      receivedNote: 'Courier delivered & customer paid cash',
    });
    expect(receivedOnlyJson.summary.receivedCount).toBe(1);
    expect(receivedOnlyJson.summary.paidCount).toBe(1);

    // Unified COD parcels view also exposes photo file ID + receipt audit fields
    const parcelsRes = await fetch(`${baseUrl}/api/shipments/cod-parcels?filter=RECEIVED`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(parcelsRes.status).toBe(200);
    const parcelsJson = (await parcelsRes.json()) as {
      parcels: Array<{
        awbNumber: string | null;
        waybillImageFileId: string | null;
        receivedAt: string | null;
        receivedByName: string | null;
        receivedNote: string | null;
      }>;
    };
    const matchParcel = parcelsJson.parcels.find((p) => p.awbNumber === 'J01438199001');
    expect(matchParcel).toMatchObject({
      waybillImageFileId: file2,
      receivedAt: '2026-12-14T10:15:00Z',
      receivedByName: 'Store Manager',
      receivedNote: 'Courier delivered & customer paid cash',
    });
  });

  it('validates waybillImageFileId entity_type, deleted_at, uploader ownership, 1-to-1 shipment uniqueness, and allows NULL (Task 2)', async () => {
    const token = makeFakeJwt();
    const validFileA = 'aaaaaaaa-bbbb-4ccc-8ddd-111111111111';
    const wrongEntityFile = 'aaaaaaaa-bbbb-4ccc-8ddd-333333333333';
    const deletedFile = 'aaaaaaaa-bbbb-4ccc-8ddd-444444444444';
    const foreignFile = 'aaaaaaaa-bbbb-4ccc-8ddd-555555555555';
    const missingFile = 'aaaaaaaa-bbbb-4ccc-8ddd-666666666666';

    mockState.fileMetadataById[wrongEntityFile] = {
      id: wrongEntityFile,
      entity_type: 'EXPENSE_RECEIPT',
      uploaded_by: USER_ID,
      deleted_at: null,
    };
    mockState.fileMetadataById[deletedFile] = {
      id: deletedFile,
      entity_type: 'COURIER_WAYBILL',
      uploaded_by: USER_ID,
      deleted_at: '2026-12-10T00:00:00Z',
    };
    mockState.fileMetadataById[foreignFile] = {
      id: foreignFile,
      entity_type: 'COURIER_WAYBILL',
      uploaded_by: OTHER_USER_ID,
      deleted_at: null,
    };

    // 1. Missing file_metadata row -> 400 VALIDATION_FAILED
    const missingRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438200001',
        codAmountKhr: 48011,
        waybillImageFileId: missingFile,
      }),
    });
    expect(missingRes.status).toBe(400);

    // 2. Wrong entity_type -> 400 VALIDATION_FAILED
    const wrongTypeRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438200002',
        codAmountKhr: 48011,
        waybillImageFileId: wrongEntityFile,
      }),
    });
    expect(wrongTypeRes.status).toBe(400);

    // 3. Soft-deleted file -> 400 VALIDATION_FAILED
    const deletedRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438200003',
        codAmountKhr: 48011,
        waybillImageFileId: deletedFile,
      }),
    });
    expect(deletedRes.status).toBe(400);

    // 4. Foreign uploader without manage-all permission -> 403 AUTH_FORBIDDEN
    const foreignRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438200004',
        codAmountKhr: 48011,
        waybillImageFileId: foreignFile,
      }),
    });
    expect(foreignRes.status).toBe(403);

    // 5. Valid COURIER_WAYBILL file owned by actor succeeds on POST -> 201
    const okRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ID,
        awbNumber: 'J01438200005',
        codAmountKhr: 48011,
        waybillImageFileId: validFileA,
      }),
    });
    expect(okRes.status).toBe(201);
    const createdShip = ((await okRes.json()) as { shipment: { id: string } }).shipment;

    // 6. Reusing the same waybillImageFileId on a SECOND shipment -> 409 CONFLICT_DUPLICATE
    const dupFileRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438200006',
        codAmountKhr: 49200,
        waybillImageFileId: validFileA,
      }),
    });
    expect(dupFileRes.status).toBe(409);

    // 7. Re-submitting same waybillImageFileId on the SAME shipment (self PATCH) -> 200
    const selfPatchRes = await fetch(`${baseUrl}/api/shipments/${createdShip.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ waybillImageFileId: validFileA }),
    });
    expect(selfPatchRes.status).toBe(200);

    // 8. NULL waybillImageFileId remains allowed on manual shipments
    const nullPhotoRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: COD_SECOND_SALE_ID,
        awbNumber: 'J01438200007',
        codAmountKhr: 49200,
        waybillImageFileId: null,
      }),
    });
    expect(nullPhotoRes.status).toBe(201);
  });
});
