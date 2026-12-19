import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const SALE_MATCH_ID = '55555555-5555-4555-8555-555555555555';
const SALE_LINKED_ID = '44444444-4444-4444-8444-444444444444';
const SALE_ALT_ID = '44444444-4444-4444-8444-444444444401';
const SALE_THIRD_ID = '44444444-4444-4444-8444-444444444402';
const SALE_FOURTH_ID = '44444444-4444-4444-8444-444444444403';
const SALE_FIFTH_ID = '44444444-4444-4444-8444-444444444404';
const OTHER_SELLER_SALE_ID = '66666666-6666-4666-8666-666666666666';
const JTE_PROVIDER_ID = '77777777-7777-4777-8777-777777777777';
const VET_PROVIDER_ID = '77777777-7777-4777-8777-777777777703';
const OTHER_PROVIDER_ID = '77777777-7777-4777-8777-777777777704';
const CUSTOM_PROVIDER_ID = '77777777-7777-4777-8777-777777777702';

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
  ai_confidence?: number | null;
  ai_raw_json?: Record<string, unknown> | null;
  waybill_image_file_id?: string | null;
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

const mockAiState = {
  calls: [] as Array<{ model: string; contents: unknown; config: unknown; httpOptions: unknown }>,
  nextText: '',
  nextError: null as Error | null,
};

vi.mock('@google/genai', () => {
  class MockGoogleGenAI {
    private readonly opts: unknown;
    constructor(opts: unknown) {
      this.opts = opts;
    }
    models = {
      generateContent: async (args: { model: string; contents: unknown; config: unknown }) => {
        mockAiState.calls.push({
          model: args.model,
          contents: args.contents,
          config: args.config,
          httpOptions: (this.opts as { httpOptions?: unknown }).httpOptions,
        });
        if (mockAiState.nextError) {
          throw mockAiState.nextError;
        }
        return { text: mockAiState.nextText };
      },
    };
  }
  return {
    GoogleGenAI: MockGoogleGenAI,
    ThinkingLevel: { LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH' },
    Type: {
      OBJECT: 'OBJECT',
      STRING: 'STRING',
      NUMBER: 'NUMBER',
      ARRAY: 'ARRAY',
      BOOLEAN: 'BOOLEAN',
      INTEGER: 'INTEGER',
    },
  };
});

const initialSales = (): Record<string, Record<string, unknown>> => ({
  [SALE_MATCH_ID]: {
    id: SALE_MATCH_ID,
    invoice_number: 'INV-2026-00201',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'PENDING_DISPATCH',
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Sokha Meas',
    customer_phone_snapshot: '092741806',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
    total_usd: 11.71,
    total_khr: 48000,
    outstanding_usd: 11.71,
    created_at: '2026-12-03T08:00:00Z',
  },
  [SALE_LINKED_ID]: {
    id: SALE_LINKED_ID,
    invoice_number: 'INV-2026-00202',
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'IN_TRANSIT',
    shipping_provider_id: JTE_PROVIDER_ID,
    courier_name: 'J&T Express',
    customer_name_snapshot: 'Sokha Meas',
    customer_phone_snapshot: '092741806',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
    total_usd: 11.71,
    total_khr: 48000,
    outstanding_usd: 11.71,
    created_at: '2026-12-03T09:00:00Z',
  },
  [OTHER_SELLER_SALE_ID]: {
    id: OTHER_SELLER_SALE_ID,
    invoice_number: 'INV-2026-00203',
    seller_id: OTHER_USER_ID,
    status: 'COD',
    delivery_status: 'PENDING_DISPATCH',
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: 'Sokha Meas',
    customer_phone_snapshot: '092741806',
    customer_address_snapshot: 'Takeo',
    fx_rate_snapshot: 4100,
    total_usd: 11.71,
    total_khr: 48000,
    outstanding_usd: 11.71,
    created_at: '2026-12-03T07:00:00Z',
  },
});

function makeExtraCodSale(id: string, invoiceNumber: string, name: string): Record<string, unknown> {
  return {
    id,
    invoice_number: invoiceNumber,
    seller_id: USER_ID,
    status: 'COD',
    delivery_status: 'PENDING_DISPATCH',
    shipping_provider_id: null,
    courier_name: null,
    customer_name_snapshot: name,
    customer_phone_snapshot: '012888777',
    customer_address_snapshot: 'Phnom Penh',
    fx_rate_snapshot: 4100,
    total_usd: 11.71,
    total_khr: 48000,
    outstanding_usd: 11.71,
    created_at: '2026-12-03T06:00:00Z',
  };
}

const mockState = {
  roleKey: 'cashier',
  rolePermissions: ['pos.access', 'cod.waybill.manage'],
  waybillAiMinConfidence: 0.7,
  waybillAiDailyUserLimit: 200,
  waybillAiDailyGlobalLimit: 1000,
  waybillAutoLinkProviderCodes: ['JTE'] as string[],
  aiDailyUsage: {} as Record<string, number>,
  salesById: initialSales(),
  shipments: [] as MockShipmentRow[],
  extractionsById: {} as Record<string, Record<string, unknown>>,
  auditLogs: [] as Array<Record<string, unknown>>,
  salesLookupError: null as { code?: string; message?: string } | null,
  extractionInsertError: null as { code?: string; message?: string; details?: string } | null,
};

function seedAlreadyLinkedShipment(): MockShipmentRow {
  return {
    id: 'dddddddd-dddd-4ddd-8ddd-000000000001',
    shipping_provider_id: JTE_PROVIDER_ID,
    sale_id: SALE_LINKED_ID,
    awb_number: 'J01438160001',
    waybill_sorting_code: 'A10-100-100',
    fb_page_name: null,
    ship_date: '2026-12-03',
    label_printed_at: null,
    hub_code: null,
    service_code: null,
    delivery_branch: null,
    branch_phone: null,
    recipient_name_waybill: 'Sokha Meas',
    recipient_phone_waybill: '092741806',
    recipient_address_waybill: 'Phnom Penh',
    sender_info_waybill: null,
    shipping_fee_payment_type: 'PP_CASH',
    weight_kg: 1,
    delivery_fee_khr: 6200,
    cod_amount_khr: 48000,
    cod_amount_usd: 11.71,
    courier_fx_rate: 4100,
    retailpro_fx_rate_snapshot: 4100,
    expected_courier_fee_khr: 500,
    actual_courier_fee_khr: null,
    net_payout_khr: 47500,
    payout_date: null,
    source: 'MANUAL',
    barcode_top_awb: 'J01438160001',
    barcode_bottom_awb: 'J01438160001',
    triple_check_passed: true,
    review_status: 'LINKED',
    reconciliation_status: 'UNRECONCILED',
    notes: null,
    created_by: USER_ID,
    created_at: '2026-12-03T09:05:00Z',
    updated_at: '2026-12-03T09:05:00Z',
  };
}

function makeFakeJwt(sessionId = 'sess-ai-waybill', userId = USER_ID): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: userId, session_id: sessionId }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const eqFilters: Record<string, unknown> = {};
  const neqFilters: Record<string, unknown> = {};
  const inFilters: Record<string, unknown[]> = {};
  let insertPayload: Record<string, unknown> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let expectSingle = false;

  const matchesShipment = (row: MockShipmentRow): boolean => {
    for (const [k, v] of Object.entries(eqFilters)) {
      if ((row as unknown as Record<string, unknown>)[k] !== v) return false;
    }
    for (const [k, v] of Object.entries(neqFilters)) {
      if ((row as unknown as Record<string, unknown>)[k] === v) return false;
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
      const resolvedId = eqFilters.id ? String(eqFilters.id) : USER_ID;
      return {
        data: {
          id: resolvedId,
          username: resolvedId === OTHER_USER_ID ? 'cashier_ai_other' : 'cashier_ai',
          email: 'ai@retailpro.test',
          full_name_en: 'AI Waybill Staff',
          full_name_km: 'បុគ្គលិក AI',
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
      return { data: { id: '33333333-3333-4333-8333-333333333333' }, error: null };
    }
    if (table === 'stock_count_sessions') {
      return { data: null, count: 0, error: null };
    }
    if (table === 'system_settings') {
      if (updatePayload) {
        if (updatePayload.waybill_ai_min_confidence !== undefined) {
          mockState.waybillAiMinConfidence = Number(updatePayload.waybill_ai_min_confidence);
        }
        if (updatePayload.waybill_ai_daily_user_limit !== undefined) {
          mockState.waybillAiDailyUserLimit = Number(updatePayload.waybill_ai_daily_user_limit);
        }
        if (updatePayload.waybill_ai_daily_global_limit !== undefined) {
          mockState.waybillAiDailyGlobalLimit = Number(updatePayload.waybill_ai_daily_global_limit);
        }
        if (Array.isArray(updatePayload.waybill_auto_link_provider_codes)) {
          mockState.waybillAutoLinkProviderCodes = updatePayload.waybill_auto_link_provider_codes.map(
            (c) => String(c).toUpperCase(),
          );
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
          functional_currency: 'USD',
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
          auto_transit_on_waybill_attach: true,
          waybill_ai_min_confidence: mockState.waybillAiMinConfidence,
          waybill_ai_daily_user_limit: mockState.waybillAiDailyUserLimit,
          waybill_ai_daily_global_limit: mockState.waybillAiDailyGlobalLimit,
          waybill_auto_link_provider_codes: mockState.waybillAutoLinkProviderCodes,
        },
        error: null,
      };
    }
    if (table === 'waybill_ai_daily_usage') {
      const targetDate = eqFilters.usage_date ? String(eqFilters.usage_date) : '';
      const targetScopes = inFilters.scope_key?.map(String) ?? null;
      const rows = Object.entries(mockState.aiDailyUsage)
        .filter(([compoundKey]) => {
          const [d, s] = compoundKey.split('::');
          if (targetDate && d !== targetDate) return false;
          if (targetScopes && !targetScopes.includes(s ?? '')) return false;
          return true;
        })
        .map(([compoundKey, count]) => {
          const [d, s] = compoundKey.split('::');
          return {
            usage_date: d,
            scope_key: s,
            request_count: count,
          };
        });
      return { data: rows, error: null };
    }
    if (table === 'shipping_providers') {
      const providers = [
        {
          id: JTE_PROVIDER_ID,
          code: 'JTE',
          name_en: 'J&T Express',
          name_km: 'J&T Express',
          awb_pattern: '^J[0-9]{10,15}$',
          is_active: true,
        },
        {
          id: VET_PROVIDER_ID,
          code: 'VET',
          name_en: 'Vireak Buntham Express',
          name_km: 'វិរៈប៊ុនថាំ អ៊ិចប្រេស',
          awb_pattern: null,
          is_active: true,
        },
        {
          id: OTHER_PROVIDER_ID,
          code: 'OTHER',
          name_en: 'Other Courier',
          name_km: 'ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេងទៀត',
          awb_pattern: null,
          is_active: true,
        },
        {
          id: CUSTOM_PROVIDER_ID,
          code: 'CUSTOM',
          name_en: 'Custom Local Courier',
          name_km: 'ក្រុមហ៊ុនដឹកជញ្ជូនផ្ទាល់ខ្លួន',
          awb_pattern: null,
          is_active: true,
        },
      ];
      if (eqFilters.id) {
        const found = providers.find((p) => p.id === eqFilters.id) ?? null;
        return { data: found, error: null };
      }
      if (eqFilters.code) {
        const found =
          providers.find((p) => p.code.toUpperCase() === String(eqFilters.code).toUpperCase()) ??
          null;
        return { data: found, error: null };
      }
      return { data: providers[0]!, error: null };
    }
    if (table === 'courier_waybill_extractions') {
      if (insertPayload) {
        if (mockState.extractionInsertError) {
          return { data: null, error: mockState.extractionInsertError };
        }
        const id = `eeeeeeee-eeee-4eee-8eee-${String(Object.keys(mockState.extractionsById).length + 1).padStart(12, '0')}`;
        const row = {
          id,
          ...insertPayload,
          consumed_shipment_id: null,
          consumed_at: null,
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          created_at: new Date().toISOString(),
        };
        mockState.extractionsById[id] = row;
        return { data: row, error: null };
      }
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      return { data: targetId ? (mockState.extractionsById[targetId] ?? null) : null, error: null };
    }
    if (table === 'file_metadata') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      return {
        data: targetId
          ? {
              id: targetId,
              entity_type: 'COURIER_WAYBILL',
              uploaded_by: USER_ID,
              deleted_at: null,
            }
          : null,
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
        },
        error: null,
      };
    }
    if (table === 'sales') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      if (updatePayload && targetId) {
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
      if (mockState.salesLookupError) {
        return { data: null, error: mockState.salesLookupError };
      }
      let rows = Object.values(mockState.salesById);
      if (eqFilters.seller_id) {
        rows = rows.filter((r) => r.seller_id === eqFilters.seller_id);
      }
      if (neqFilters.status) {
        rows = rows.filter((r) => r.status !== neqFilters.status);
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
        const nextRow = {
          ...mockState.shipments[idx]!,
          ...updatePayload,
        };
        const linkedSale = nextRow.sale_id
          ? mockState.salesById[String(nextRow.sale_id)]
          : null;
        nextRow.sales = linkedSale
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
          : null;
        mockState.shipments[idx] = nextRow;
        return { data: nextRow, error: null };
      }

      const filtered = mockState.shipments.filter(matchesShipment);
      if (expectSingle) {
        return { data: filtered[0] ?? null, error: null };
      }
      return { data: filtered, error: null };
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
    select: () => chain,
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
    gt: () => chain,
    gte: () => chain,
    lte: () => chain,
    is: () => chain,
    in: (col: string, vals: unknown[]) => {
      inFilters[col] = vals;
      return chain;
    },
    or: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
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
      getUser: async (token?: string) => {
        let resolvedSub = USER_ID;
        try {
          const payloadPart = token?.split('.')[1];
          if (payloadPart) {
            const decoded = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as {
              sub?: string;
            };
            if (decoded.sub) resolvedSub = decoded.sub;
          }
        } catch {
          // keep default
        }
        return {
          data: { user: { id: resolvedSub } },
          error: null,
        };
      },
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      if (fn === 'consume_waybill_ai_daily_quota') {
        const userId = String(args.p_user_id ?? USER_ID);
        const usageDate = String(args.p_usage_date ?? '2026-12-09');
        const userLimit = Math.max(0, mockState.waybillAiDailyUserLimit);
        const globalLimit = Math.max(0, mockState.waybillAiDailyGlobalLimit);
        const globalKey = `${usageDate}::GLOBAL`;
        const userKey = `${usageDate}::USER:${userId}`;
        const globalUsed = mockState.aiDailyUsage[globalKey] ?? 0;
        const userUsed = mockState.aiDailyUsage[userKey] ?? 0;

        if (globalUsed >= globalLimit) {
          return {
            data: [
              {
                allowed: false,
                limit_scope: 'GLOBAL',
                usage_date: usageDate,
                user_used: userUsed,
                user_limit: userLimit,
                global_used: globalUsed,
                global_limit: globalLimit,
              },
            ],
            error: null,
          };
        }

        if (userUsed >= userLimit) {
          return {
            data: [
              {
                allowed: false,
                limit_scope: 'USER',
                usage_date: usageDate,
                user_used: userUsed,
                user_limit: userLimit,
                global_used: globalUsed,
                global_limit: globalLimit,
              },
            ],
            error: null,
          };
        }

        mockState.aiDailyUsage[globalKey] = globalUsed + 1;
        mockState.aiDailyUsage[userKey] = userUsed + 1;
        return {
          data: [
            {
              allowed: true,
              limit_scope: null,
              usage_date: usageDate,
              user_used: userUsed + 1,
              user_limit: userLimit,
              global_used: globalUsed + 1,
              global_limit: globalLimit,
            },
          ],
          error: null,
        };
      }

      if (fn === 'release_waybill_ai_daily_quota') {
        const userId = String(args.p_user_id ?? USER_ID);
        const usageDate = String(args.p_usage_date ?? '2026-12-09');
        const globalKey = `${usageDate}::GLOBAL`;
        const userKey = `${usageDate}::USER:${userId}`;
        if ((mockState.aiDailyUsage[globalKey] ?? 0) > 0) {
          mockState.aiDailyUsage[globalKey] = mockState.aiDailyUsage[globalKey]! - 1;
        }
        if ((mockState.aiDailyUsage[userKey] ?? 0) > 0) {
          mockState.aiDailyUsage[userKey] = mockState.aiDailyUsage[userKey]! - 1;
        }
        return { data: null, error: null };
      }

      if (fn !== 'attach_courier_waybill_atomic') {
        return { data: null, error: null };
      }

      const payload = (args.p_payload ?? {}) as Record<string, unknown>;
      const shipmentId = args.p_shipment_id ? String(args.p_shipment_id) : null;
      const updateSaleId = Boolean(args.p_update_sale_id);
      const requestedSaleId = args.p_sale_id ? String(args.p_sale_id) : null;
      const actorId = String(args.p_actor_user_id ?? USER_ID);
      const computeFee = (cod: number) => (cod <= 0 ? 0 : Math.ceil((cod * 0.01) / 100) * 100);
      const now = new Date().toISOString();

      if (!shipmentId) {
        if (!requestedSaleId) {
          return {
            data: null,
            error: {
              message: 'VALIDATION_FAILED: A linked COD invoice is required for every courier waybill',
            },
          };
        }
        const providerId = String(args.p_shipping_provider_id ?? JTE_PROVIDER_ID);
        const providerMeta =
          providerId === CUSTOM_PROVIDER_ID
            ? {
                id: CUSTOM_PROVIDER_ID,
                code: 'CUSTOM',
                name_en: 'Custom Local Courier',
                name_km: 'ក្រុមហ៊ុនដឹកជញ្ជូនផ្ទាល់ខ្លួន',
                awb_pattern: null,
              }
            : providerId === VET_PROVIDER_ID
              ? {
                  id: VET_PROVIDER_ID,
                  code: 'VET',
                  name_en: 'Vireak Buntham Express',
                  name_km: 'វិរៈប៊ុនថាំ អ៊ិចប្រេស',
                  awb_pattern: null,
                }
              : providerId === OTHER_PROVIDER_ID
                ? {
                    id: OTHER_PROVIDER_ID,
                    code: 'OTHER',
                    name_en: 'Other Courier',
                    name_km: 'ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេងទៀត',
                    awb_pattern: null,
                  }
                : {
                    id: JTE_PROVIDER_ID,
                    code: 'JTE',
                    name_en: 'J&T Express',
                    name_km: 'J&T Express',
                    awb_pattern: '^J[0-9]{10,15}$',
                  };
        const autoLinkEnabled = mockState.waybillAutoLinkProviderCodes
          .map((c) => c.toUpperCase())
          .includes(providerMeta.code.toUpperCase());
        const awb = String(args.p_awb_number ?? '');
        if (providerMeta.awb_pattern && !new RegExp(providerMeta.awb_pattern).test(awb)) {
          return {
            data: null,
            error: {
              message: `VALIDATION_FAILED: AWB number ${awb} does not match configured format (${providerMeta.awb_pattern}) for shipping provider ${providerMeta.code}`,
            },
          };
        }

        const extractionId = args.p_extraction_id ? String(args.p_extraction_id) : null;
        let aiConfidence: number | null = null;
        let aiRawJson: Record<string, unknown> | null = null;
        let resolvedReview = String(
          payload.review_status ?? (requestedSaleId ? 'LINKED' : 'APPROVED'),
        );
        if (String(payload.source ?? 'MANUAL') === 'AI') {
          if (!extractionId) {
            return {
              data: null,
              error: { message: 'VALIDATION_FAILED: AI waybill creation requires a valid extractionId' },
            };
          }
          const extraction = mockState.extractionsById[extractionId];
          if (!extraction) {
            return {
              data: null,
              error: { message: 'NOT_FOUND: AI extraction record could not be found' },
            };
          }
          if (extraction.consumed_shipment_id) {
            return {
              data: null,
              error: { message: 'CONFLICT_DUPLICATE: This AI extraction has already been used' },
            };
          }
          aiConfidence = Number(extraction.ai_confidence ?? 0);
          aiRawJson = (extraction.ai_raw_json as Record<string, unknown>) ?? {};
          const hasBarcodes = Boolean(payload.barcode_top_awb || payload.barcode_bottom_awb);
          if (!autoLinkEnabled) {
            resolvedReview =
              aiConfidence < mockState.waybillAiMinConfidence ? 'NEEDS_RESCAN' : 'DRAFT_AI';
          } else {
            resolvedReview =
              !hasBarcodes ||
              !Boolean(payload.triple_check_passed) ||
              aiConfidence < mockState.waybillAiMinConfidence
                ? 'NEEDS_RESCAN'
                : requestedSaleId
                  ? 'LINKED'
                  : 'DRAFT_AI';
          }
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
            linkedSale.status === 'COD' && linkedSale.delivery_status === 'PENDING_DISPATCH';
          mockState.salesById[String(linkedSale.id)] = {
            ...linkedSale,
            shipping_provider_id: linkedSale.shipping_provider_id ?? args.p_shipping_provider_id,
            courier_name: linkedSale.courier_name ?? providerMeta.name_en,
            ...(shouldAutoTransit ? { delivery_status: 'IN_TRANSIT' } : {}),
          };
          if (shouldAutoTransit) {
            saleAutoTransitioned = true;
            saleDeliveryStatus = 'IN_TRANSIT';
          }
        }

        const refreshedSale = requestedSaleId ? mockState.salesById[requestedSaleId] : null;
        const createdId = `cccccccc-cccc-4ccc-8ccc-${String(mockState.shipments.length + 1).padStart(12, '0')}`;
        const created: MockShipmentRow = {
          id: createdId,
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
          review_status: resolvedReview,
          reconciliation_status: 'UNRECONCILED',
          ai_confidence: aiConfidence,
          ai_raw_json: aiRawJson,
          waybill_image_file_id: (payload.waybill_image_file_id as string | null) ?? null,
          notes: (payload.notes as string | null) ?? null,
          created_by: actorId,
          created_at: now,
          updated_at: now,
          shipping_providers: {
            id: providerMeta.id,
            code: providerMeta.code,
            name_en: providerMeta.name_en,
            name_km: providerMeta.name_km,
          },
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
        mockState.shipments.push(created);
        if (String(payload.source ?? 'MANUAL') === 'AI' && extractionId && mockState.extractionsById[extractionId]) {
          mockState.extractionsById[extractionId]!.consumed_shipment_id = createdId;
          mockState.extractionsById[extractionId]!.consumed_at = now;
        }
        mockState.auditLogs.push({
          actor_user_id: actorId,
          action: 'CREATE',
          module: 'sales',
          record_id: created.id,
        });
        return {
          data: { shipmentId: created.id, saleAutoTransitioned, saleDeliveryStatus },
          error: null,
        };
      }

      const idx = mockState.shipments.findIndex((s) => s.id === shipmentId);
      if (idx === -1) return { data: null, error: { message: 'NOT_FOUND' } };
      const before = mockState.shipments[idx]!;
      const canApproveReview = Boolean(args.p_can_approve_review);
      const nextSaleId = updateSaleId ? requestedSaleId : before.sale_id;
      const nextCod =
        payload.cod_amount_khr !== undefined ? Number(payload.cod_amount_khr) : before.cod_amount_khr;
      const nextExpectedFee = computeFee(nextCod);
      const nextNet = Math.max(0, nextCod - (before.actual_courier_fee_khr ?? nextExpectedFee));
      let nextReview = before.review_status;
      const requestedReview =
        typeof payload.review_status === 'string' ? payload.review_status : null;
      if (before.review_status === 'DRAFT_AI' || before.review_status === 'NEEDS_RESCAN') {
        if (requestedReview === 'APPROVED' || requestedReview === 'LINKED') {
          if (!canApproveReview) {
            return {
              data: null,
              error: {
                message:
                  'AUTH_FORBIDDEN: Approval permission is required to approve a DRAFT_AI or NEEDS_RESCAN waybill',
              },
            };
          }
          nextReview = requestedReview;
        } else if (requestedReview) {
          nextReview = requestedReview;
        } else if (updateSaleId && requestedSaleId && canApproveReview) {
          nextReview = 'LINKED';
        } else {
          nextReview = before.review_status;
        }
      } else if (requestedReview) {
        nextReview = requestedReview;
      } else if (updateSaleId) {
        nextReview = nextSaleId ? 'LINKED' : before.review_status;
      }

      let saleAutoTransitioned = false;
      const targetSale = nextSaleId ? mockState.salesById[nextSaleId] : null;
      let saleDeliveryStatus: string | null = targetSale?.delivery_status
        ? String(targetSale.delivery_status)
        : null;
      if (targetSale && updateSaleId && requestedSaleId && nextReview !== 'REJECTED') {
        const shouldAutoTransit =
          targetSale.status === 'COD' && targetSale.delivery_status === 'PENDING_DISPATCH';
        mockState.salesById[String(targetSale.id)] = {
          ...targetSale,
          shipping_provider_id: targetSale.shipping_provider_id ?? before.shipping_provider_id,
          courier_name: targetSale.courier_name ?? 'J&T Express',
          ...(shouldAutoTransit ? { delivery_status: 'IN_TRANSIT' } : {}),
        };
        if (shouldAutoTransit) {
          saleAutoTransitioned = true;
          saleDeliveryStatus = 'IN_TRANSIT';
        }
      }
      const refreshedSale = nextSaleId ? mockState.salesById[nextSaleId] : null;
      mockState.shipments[idx] = {
        ...before,
        ...(payload as Partial<MockShipmentRow>),
        sale_id: nextSaleId,
        cod_amount_khr: nextCod,
        expected_courier_fee_khr: nextExpectedFee,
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
      return {
        data: { shipmentId, saleAutoTransitioned, saleDeliveryStatus },
        error: null,
      };
    },
  }),
}));

import { createApp } from '@/server';
import { resetRateLimitStore } from '@/src/lib/http/rate-limit';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';
import { invalidateStoreSettingsCache } from '@/src/modules/inventory/shared';

const SAMPLE_IMAGE_BASE64 = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from('fake-jpeg-waybill-bytes-for-unit-test'),
]).toString('base64');
const SAMPLE_PNG_BASE64 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-waybill-bytes-for-unit-test'),
]).toString('base64');

let server: Server;
let baseUrl: string;
const originalGeminiKey = process.env.GEMINI_API_KEY;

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
  vi.useRealTimers();
  resetRateLimitStore();
  invalidateAuthCache();
  invalidateStoreSettingsCache();
  process.env.GEMINI_API_KEY = 'test-gemini-key';
  mockAiState.calls = [];
  mockAiState.nextError = null;
  mockAiState.nextText = JSON.stringify({
    awbNumber: 'J01438165915',
    barcodeTopAwb: 'J01438165915',
    barcodeBottomAwb: 'J01438165915',
    waybillSortingCode: 'B14-251-004',
    shipDate: '2026-12-03',
    labelPrintedAt: '2026-12-03 14:20:00',
    hubCode: 'KZCDP01',
    serviceCode: 'EZ',
    deliveryBranch: 'Phnom Penh Chamkar Mon',
    branchPhone: '023999000',
    recipientNameWaybill: 'Sokha Meas',
    recipientPhoneWaybill: '+855 92 741 806',
    recipientAddressWaybill: 'St 271, Phnom Penh',
    senderInfoWaybill: 'RetailPro Shop',
    shippingFeePaymentType: 'PP_CASH',
    deliveryFeeKhr: 6200,
    codAmountKhr: 48000,
    codAmountUsd: null,
    courierFxRate: 4100,
    weightKg: 1,
    confidence: 0.94,
    warnings: [],
  });

  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
  mockState.waybillAiMinConfidence = 0.7;
  mockState.waybillAiDailyUserLimit = 200;
  mockState.waybillAiDailyGlobalLimit = 1000;
  mockState.waybillAutoLinkProviderCodes = ['JTE'];
  mockState.aiDailyUsage = {};
  mockState.salesById = initialSales();
  mockState.shipments = [seedAlreadyLinkedShipment()];
  mockState.extractionsById = {};
  mockState.auditLogs = [];
  mockState.salesLookupError = null;
  mockState.extractionInsertError = null;
});

afterAll(async () => {
  if (originalGeminiKey === undefined) {
    delete process.env.GEMINI_API_KEY;
  } else {
    process.env.GEMINI_API_KEY = originalGeminiKey;
  }
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('Courier Waybill AI Extraction & Auto-Match Phase 2 API', () => {
  it('enforces auth, cod.waybill.manage permission, MIME validation, and missing GEMINI_API_KEY', async () => {
    const noAuth = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    expect(noAuth.status).toBe(401);

    mockState.rolePermissions = ['pos.access'];
    const noPerm = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    expect(noPerm.status).toBe(403);

    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    const badMime = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/gif' }),
    });
    expect(badMime.status).toBe(400);

    const spoofedMagic = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: Buffer.from('not-a-real-jpeg-file-payload-for-magic-byte-check').toString('base64'),
        mimeType: 'image/jpeg',
      }),
    });
    expect(spoofedMagic.status).toBe(400);
    expect(((await spoofedMagic.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FILE_TYPE_NOT_ALLOWED',
    );

    const oversizedBuf = Buffer.alloc(3 * 1024 * 1024 + 16, 0);
    oversizedBuf[0] = 0xff;
    oversizedBuf[1] = 0xd8;
    oversizedBuf[2] = 0xff;
    const oversizedRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: oversizedBuf.toString('base64'),
        mimeType: 'image/jpeg',
      }),
    });
    expect(oversizedRes.status).toBe(400);
    expect(((await oversizedRes.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FILE_TOO_LARGE',
    );
    expect(mockAiState.calls).toHaveLength(0);

    delete process.env.GEMINI_API_KEY;
    const noKey = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    const noKeyBody = (await noKey.json()) as { error?: { code?: string } };
    expect(noKey.status).toBe(503);
    expect(noKeyBody.error?.code).toBe('CONFIG_MISSING');
    expect(mockAiState.calls).toHaveLength(0);
  });

  it('calls gemini-4-hydrogen with User-Agent aistudio-build, separates branchPhone, ranks eligible candidateSales, and omits base64 from audit', async () => {
    const res = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: `data:image/jpeg;base64,${SAMPLE_IMAGE_BASE64}`,
        mimeType: 'image/jpeg',
      }),
    });

    const body = (await res.json()) as {
      ok: boolean;
      extracted: {
        awbNumber: string;
        branchPhone: string | null;
        recipientPhoneWaybill: string | null;
        shippingFeePaymentType: string;
        deliveryFeeKhr: number;
        codAmountKhr: number;
        confidence: number;
      };
      tripleCheck: { tripleCheckPassed: boolean };
      expectedCourierFeeKhr: number;
      netPayoutKhr: number;
      candidateSales: Array<{ saleId: string; score: number }>;
    };

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(mockAiState.calls).toHaveLength(1);
    expect(mockAiState.calls[0]!.model).toBe('gemini-4-hydrogen');
    expect(mockAiState.calls[0]!.httpOptions).toEqual({
      headers: { 'User-Agent': 'aistudio-build' },
    });

    expect(body.extracted.awbNumber).toBe('J01438165915');
    expect(body.extracted.branchPhone).toBe('023999000');
    expect(body.extracted.recipientPhoneWaybill).toBe('+855 92 741 806');
    expect(body.extracted.shippingFeePaymentType).toBe('PP_CASH');
    expect(body.extracted.deliveryFeeKhr).toBe(6200);
    expect(body.extracted.codAmountKhr).toBe(48000);
    expect(body.tripleCheck.tripleCheckPassed).toBe(true);
    expect(body.expectedCourierFeeKhr).toBe(500);
    expect(body.netPayoutKhr).toBe(47500);

    // Must match only SALE_MATCH_ID (excludes already-linked SALE_LINKED_ID and other seller OTHER_SELLER_SALE_ID)
    expect(body.candidateSales).toHaveLength(1);
    expect(body.candidateSales[0]!.saleId).toBe(SALE_MATCH_ID);
    expect(body.candidateSales[0]!.score).toBe(100);

    // Verify audit logged without raw imageBase64
    expect(mockState.auditLogs).toHaveLength(1);
    expect(JSON.stringify(mockState.auditLogs[0])).not.toContain(SAMPLE_IMAGE_BASE64);
  });

  it('handles non-COD prepaid waybill (PP_CASH=6200, COD=0) with zero courier fee', async () => {
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'J01438165988',
      barcodeTopAwb: 'J01438165988',
      barcodeBottomAwb: 'J01438165988',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6200,
      codAmountKhr: 0,
      confidence: 0.91,
      warnings: [],
    });

    const res = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_PNG_BASE64,
        mimeType: 'image/png',
      }),
    });

    const body = (await res.json()) as {
      expectedCourierFeeKhr: number;
      netPayoutKhr: number;
      extracted: { codAmountKhr: number; deliveryFeeKhr: number };
    };
    expect(res.status).toBe(200);
    expect(body.extracted.deliveryFeeKhr).toBe(6200);
    expect(body.extracted.codAmountKhr).toBe(0);
    expect(body.expectedCourierFeeKhr).toBe(0);
    expect(body.netPayoutKhr).toBe(0);
  });

  it('rejects unlinked AI waybills, links AI shipment with waybillImageFileId using server extractionId, prevents premature approval, and promotes to LINKED once an approver confirms', async () => {
    const extractRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
      }),
    });
    expect(extractRes.status).toBe(200);
    const extractBody = (await extractRes.json()) as { extractionId: string };
    expect(extractBody.extractionId).toBeTruthy();

    // Candidate search endpoint matches unlinked COD invoice before waybill creation
    const candRes = await fetch(
      `${baseUrl}/api/shipments/match-candidates?phone=%2B85592741806&codAmountKhr=48000`,
      { headers: { Authorization: `Bearer ${makeFakeJwt()}` } },
    );
    const candBody = (await candRes.json()) as {
      candidates: Array<{ saleId: string; invoiceNumber: string }>;
    };
    expect(candRes.status).toBe(200);
    expect(candBody.candidates).toHaveLength(1);
    expect(candBody.candidates[0]!.saleId).toBe(SALE_MATCH_ID);

    // Standalone unlinked creation (saleId: null) is blocked with 400 VALIDATION_FAILED
    const unlinkedRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: null,
        awbNumber: 'J01438165915',
        source: 'AI',
        extractionId: extractBody.extractionId,
      }),
    });
    expect(unlinkedRes.status).toBe(400);

    // Even if client tries to spoof aiConfidence / aiRawJson / reviewStatus: 'APPROVED',
    // server copies extraction metadata, attaches waybillImageFileId, and forces NEEDS_RESCAN when bottom barcode is missing
    const waybillPhotoId = '99999999-9999-4999-8999-999999999911';
    const createRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_MATCH_ID,
        awbNumber: 'J01438165915',
        barcodeTopAwb: 'J01438165915',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 48000,
        recipientNameWaybill: 'Sokha Meas',
        recipientPhoneWaybill: '092741806',
        reviewStatus: 'APPROVED',
        source: 'AI',
        extractionId: extractBody.extractionId,
        waybillImageFileId: waybillPhotoId,
        aiConfidence: 0.1,
        aiRawJson: { tampered: true },
      }),
    });

    const createdBody = (await createRes.json()) as {
      ok: boolean;
      saleAutoTransitioned: boolean;
      saleDeliveryStatus: string | null;
      shipment: {
        id: string;
        reviewStatus: string;
        source: string;
        saleId: string | null;
        aiConfidence: number | null;
        aiRawJson: Record<string, unknown> | null;
        waybillImageFileId: string | null;
      };
    };
    expect(createRes.status).toBe(201);
    expect(createdBody.shipment.reviewStatus).toBe('NEEDS_RESCAN');
    expect(createdBody.shipment.source).toBe('AI');
    expect(createdBody.shipment.saleId).toBe(SALE_MATCH_ID);
    expect(createdBody.shipment.waybillImageFileId).toBe(waybillPhotoId);
    expect(createdBody.shipment.aiConfidence).toBe(0.94);
    expect(createdBody.shipment.aiRawJson?.awbNumber).toBe('J01438165915');
    expect(createdBody.saleAutoTransitioned).toBe(true);
    expect(createdBody.saleDeliveryStatus).toBe('IN_TRANSIT');

    // Unlinking via PATCH { saleId: null } is blocked with 400 VALIDATION_FAILED
    const unlinkAttemptRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ saleId: null }),
    });
    expect(unlinkAttemptRes.status).toBe(400);

    // Re-linking to already-linked SALE_LINKED_ID returns 409 CONFLICT_DUPLICATE
    const dupLinkRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ saleId: SALE_LINKED_ID }),
    });
    expect(dupLinkRes.status).toBe(409);

    // Cashier re-linking to SALE_ALT_ID attaches new sale and auto-transits PENDING_DISPATCH -> IN_TRANSIT,
    // while keeping reviewStatus = NEEDS_RESCAN until an approver explicitly approves it
    mockState.salesById[SALE_ALT_ID] = makeExtraCodSale(SALE_ALT_ID, 'INV-2026-00204', 'Dara Kim');
    const linkRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ saleId: SALE_ALT_ID }),
    });
    const linkBody = (await linkRes.json()) as {
      saleAutoTransitioned: boolean;
      saleDeliveryStatus: string | null;
      shipment: { saleId: string | null; invoiceNumber: string | null; reviewStatus: string };
    };
    expect(linkRes.status).toBe(200);
    expect(linkBody.shipment.saleId).toBe(SALE_ALT_ID);
    expect(linkBody.shipment.invoiceNumber).toBe('INV-2026-00204');
    expect(linkBody.shipment.reviewStatus).toBe('NEEDS_RESCAN');
    expect(linkBody.saleAutoTransitioned).toBe(true);
    expect(linkBody.saleDeliveryStatus).toBe('IN_TRANSIT');

    // Cashier trying to force reviewStatus = LINKED/APPROVED -> 403 AUTH_FORBIDDEN
    const cashierApproveRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reviewStatus: 'LINKED' }),
    });
    expect(cashierApproveRes.status).toBe(403);

    // Manager with only sales.void / expenses.approve (without cod.variance.approve or settings.manage) -> 403 AUTH_FORBIDDEN
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void', 'expenses.approve'];
    invalidateAuthCache();

    const legacyPermApproveRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reviewStatus: 'LINKED' }),
    });
    expect(legacyPermApproveRes.status).toBe(403);

    // Approver with dedicated cod.variance.approve marks it LINKED
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve'];
    invalidateAuthCache();

    const approverRes = await fetch(`${baseUrl}/api/shipments/${createdBody.shipment.id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({ reviewStatus: 'LINKED' }),
    });
    const approverBody = (await approverRes.json()) as {
      shipment: { reviewStatus: string };
    };
    expect(approverRes.status).toBe(200);
    expect(approverBody.shipment.reviewStatus).toBe('LINKED');
  });

  it('gates rawJson behind Admin + includeRawJson debug flag', async () => {
    // 1. Non-admin even with includeRawJson: true must NOT receive rawJson
    mockState.roleKey = 'cashier';
    const cashierRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
        includeRawJson: true,
      }),
    });
    const cashierBody = (await cashierRes.json()) as Record<string, unknown>;
    expect(cashierRes.status).toBe(200);
    expect('rawJson' in cashierBody).toBe(false);

    // 2. Admin without includeRawJson flag must NOT receive rawJson
    mockState.roleKey = 'admin';
    const adminDefaultRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
      }),
    });
    const adminDefaultBody = (await adminDefaultRes.json()) as Record<string, unknown>;
    expect(adminDefaultRes.status).toBe(200);
    expect('rawJson' in adminDefaultBody).toBe(false);

    // 3. Admin with includeRawJson: true receives rawJson
    const adminDebugRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${makeFakeJwt()}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
        includeRawJson: true,
      }),
    });
    const adminDebugBody = (await adminDebugRes.json()) as { rawJson?: Record<string, unknown> };
    expect(adminDebugRes.status).toBe(200);
    expect(adminDebugBody.rawJson).toBeDefined();
    expect(adminDebugBody.rawJson?.awbNumber).toBe('J01438165915');
  });

  it('rate limits POST /api/shipments/extract-waybill at 10 req/min per user with Retry-After, isolates users, and resets after window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T10:00:00.000Z'));

    const userAToken = makeFakeJwt('sess-rate-a', USER_ID);
    const userBToken = makeFakeJwt('sess-rate-b', OTHER_USER_ID);

    // 10 allowed requests for User A
    for (let i = 0; i < 10; i++) {
      const res = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userAToken}`,
        },
        body: JSON.stringify({
          imageBase64: SAMPLE_IMAGE_BASE64,
          mimeType: 'image/jpeg',
        }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-ratelimit-limit')).toBe('10');
      expect(res.headers.get('x-ratelimit-remaining')).toBe(String(9 - i));
    }
    expect(mockAiState.calls).toHaveLength(10);

    // 11th request for User A -> 429 RATE_LIMITED with Retry-After header; Gemini must NOT be called
    const blockedRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
      }),
    });
    const blockedBody = (await blockedRes.json()) as { ok: boolean; error: { code: string } };
    expect(blockedRes.status).toBe(429);
    expect(blockedBody.error.code).toBe('RATE_LIMITED');
    expect(Number(blockedRes.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(blockedRes.headers.get('x-ratelimit-remaining')).toBe('0');
    expect(mockAiState.calls).toHaveLength(10);

    // User B is completely unaffected
    const userBRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBToken}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
      }),
    });
    expect(userBRes.status).toBe(200);
    expect(mockAiState.calls).toHaveLength(11);

    // Advance clock past the 60s window -> User A is allowed again
    vi.advanceTimersByTime(60_001);
    const afterResetRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
      }),
    });
    expect(afterResetRes.status).toBe(200);
    expect(afterResetRes.headers.get('x-ratelimit-remaining')).toBe('9');
    expect(mockAiState.calls).toHaveLength(12);

    vi.useRealTimers();
  });

  it('Task 5: rejects AI shipments without extractionId, prevents reusing or cross-user extractionId, forces NEEDS_RESCAN for low confidence/missing barcodes/SCAN mismatch, and enforces configurable AWB format', async () => {
    const token = makeFakeJwt();
    mockState.salesById[SALE_ALT_ID] = makeExtraCodSale(SALE_ALT_ID, 'INV-2026-00204', 'Dara Kim');
    mockState.salesById[SALE_THIRD_ID] = makeExtraCodSale(SALE_THIRD_ID, 'INV-2026-00205', 'Bopha Lin');
    mockState.salesById[SALE_FOURTH_ID] = makeExtraCodSale(SALE_FOURTH_ID, 'INV-2026-00206', 'Vanna Sok');
    mockState.salesById[SALE_FIFTH_ID] = makeExtraCodSale(SALE_FIFTH_ID, 'INV-2026-00207', 'Rithy Chann');

    // 1. source = 'AI' without extractionId -> 400 VALIDATION_FAILED
    const missingExtRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_MATCH_ID,
        awbNumber: 'J01438165915',
        barcodeTopAwb: 'J01438165915',
        barcodeBottomAwb: 'J01438165915',
        source: 'AI',
        codAmountKhr: 48000,
      }),
    });
    expect(missingExtRes.status).toBe(400);

    // 2. Low AI confidence (< 0.7) -> forces NEEDS_RESCAN even if client sends APPROVED
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'J01438165921',
      barcodeTopAwb: 'J01438165921',
      barcodeBottomAwb: 'J01438165921',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6200,
      codAmountKhr: 48000,
      confidence: 0.55,
      warnings: ['blurry'],
    });
    const lowConfExt = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    const lowConfBody = (await lowConfExt.json()) as { extractionId: string };

    const lowConfCreate = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_MATCH_ID,
        awbNumber: 'J01438165921',
        barcodeTopAwb: 'J01438165921',
        barcodeBottomAwb: 'J01438165921',
        source: 'AI',
        extractionId: lowConfBody.extractionId,
        reviewStatus: 'APPROVED',
        codAmountKhr: 48000,
      }),
    });
    const lowConfShipment = (await lowConfCreate.json()) as {
      shipment: { reviewStatus: string; aiConfidence: number };
    };
    expect(lowConfCreate.status).toBe(201);
    expect(lowConfShipment.shipment.reviewStatus).toBe('NEEDS_RESCAN');
    expect(lowConfShipment.shipment.aiConfidence).toBe(0.55);

    // 3. Reusing already-consumed extractionId -> 409 CONFLICT_DUPLICATE
    const reuseRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_ALT_ID,
        awbNumber: 'J01438165922',
        barcodeTopAwb: 'J01438165922',
        barcodeBottomAwb: 'J01438165922',
        source: 'AI',
        extractionId: lowConfBody.extractionId,
        codAmountKhr: 48000,
      }),
    });
    expect(reuseRes.status).toBe(409);

    // 4. Another user attempting to consume User A's extractionId -> 403 AUTH_FORBIDDEN
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'J01438165923',
      barcodeTopAwb: 'J01438165923',
      barcodeBottomAwb: 'J01438165923',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6200,
      codAmountKhr: 48000,
      confidence: 0.92,
      warnings: [],
    });
    const userAExt = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    const userAExtBody = (await userAExt.json()) as { extractionId: string };

    const otherToken = makeFakeJwt('sess-other-user', OTHER_USER_ID);
    const stolenExtRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherToken}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: OTHER_SELLER_SALE_ID,
        awbNumber: 'J01438165923',
        barcodeTopAwb: 'J01438165923',
        barcodeBottomAwb: 'J01438165923',
        source: 'AI',
        extractionId: userAExtBody.extractionId,
        codAmountKhr: 48000,
      }),
    });
    expect(stolenExtRes.status).toBe(403);

    // 5. source = 'SCAN' with missing barcodes -> forces NEEDS_RESCAN even if client requests APPROVED
    const scanNoBarcode = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_THIRD_ID,
        awbNumber: 'J01438165924',
        source: 'SCAN',
        reviewStatus: 'APPROVED',
        codAmountKhr: 48000,
      }),
    });
    const scanBody = (await scanNoBarcode.json()) as {
      shipment: { reviewStatus: string; tripleCheckPassed: boolean };
    };
    expect(scanNoBarcode.status).toBe(201);
    expect(scanBody.shipment.tripleCheckPassed).toBe(false);
    expect(scanBody.shipment.reviewStatus).toBe('NEEDS_RESCAN');

    // 6. Configurable AWB validation: JTE rejects malformed AWB on POST & PATCH, CUSTOM (awb_pattern = null) accepts custom AWB
    const badJtePost = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_FOURTH_ID,
        awbNumber: 'BAD-AWB-999',
        source: 'MANUAL',
      }),
    });
    expect(badJtePost.status).toBe(400);

    const customOkPost = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: CUSTOM_PROVIDER_ID,
        saleId: SALE_FIFTH_ID,
        awbNumber: 'CUSTOM-LOCAL-001',
        source: 'MANUAL',
      }),
    });
    expect(customOkPost.status).toBe(201);
  });

  it('Phase B2: one-screen AI attach auto-links immediately to LINKED when barcodes match, confidence >= threshold, and saleId is selected; low confidence saves as NEEDS_RESCAN', async () => {
    const token = makeFakeJwt();
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    invalidateAuthCache();

    // 1. High confidence + triple-check barcode match + COD invoice selected -> immediate LINKED (no separate review step)
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'J01438165930',
      barcodeTopAwb: 'J01438165930',
      barcodeBottomAwb: 'J01438165930',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6200,
      codAmountKhr: 48000,
      confidence: 0.94,
      warnings: [],
    });
    const highExtRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    const highExtBody = (await highExtRes.json()) as { extractionId: string };

    const autoLinkedRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_MATCH_ID,
        awbNumber: 'J01438165930',
        barcodeTopAwb: 'J01438165930',
        barcodeBottomAwb: 'J01438165930',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 48000,
        source: 'AI',
        extractionId: highExtBody.extractionId,
      }),
    });
    const autoLinkedBody = (await autoLinkedRes.json()) as {
      saleAutoTransitioned: boolean;
      saleDeliveryStatus: string | null;
      shipment: { saleId: string | null; reviewStatus: string; tripleCheckPassed: boolean };
    };
    expect(autoLinkedRes.status).toBe(201);
    expect(autoLinkedBody.shipment.saleId).toBe(SALE_MATCH_ID);
    expect(autoLinkedBody.shipment.tripleCheckPassed).toBe(true);
    expect(autoLinkedBody.shipment.reviewStatus).toBe('LINKED');
    expect(autoLinkedBody.saleAutoTransitioned).toBe(true);
    expect(autoLinkedBody.saleDeliveryStatus).toBe('IN_TRANSIT');

    // Reset mock sale to clean unused sale for low-confidence attach test
    mockState.shipments = mockState.shipments.filter((s) => s.sale_id !== SALE_MATCH_ID);
    mockState.salesById[SALE_MATCH_ID]!.delivery_status = 'PENDING_DISPATCH';

    // 2. Low confidence + selected saleId -> forces NEEDS_RESCAN (NEEDS_ATTENTION in UI)
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'J01438165931',
      barcodeTopAwb: 'J01438165931',
      barcodeBottomAwb: 'J01438165931',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6200,
      codAmountKhr: 48000,
      confidence: 0.48,
      warnings: ['low contrast'],
    });
    const lowExtRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    const lowExtBody = (await lowExtRes.json()) as { extractionId: string };

    const flaggedRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        saleId: SALE_MATCH_ID,
        awbNumber: 'J01438165931',
        barcodeTopAwb: 'J01438165931',
        barcodeBottomAwb: 'J01438165931',
        shippingFeePaymentType: 'PP_CASH',
        deliveryFeeKhr: 6200,
        codAmountKhr: 48000,
        source: 'AI',
        extractionId: lowExtBody.extractionId,
      }),
    });
    const flaggedBody = (await flaggedRes.json()) as {
      shipment: { saleId: string | null; reviewStatus: string };
    };
    expect(flaggedRes.status).toBe(201);
    expect(flaggedBody.shipment.saleId).toBe(SALE_MATCH_ID);
    expect(flaggedBody.shipment.reviewStatus).toBe('NEEDS_RESCAN');
  });

  it('Task 1: enforces per-user and global daily AI caps, isolates users, resets next day, prevents concurrent overshoot, releases failed Gemini calls, and updates dynamically via settings', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-09T03:00:00.000Z')); // 2026-12-09 10:00 Asia/Phnom_Penh

      const userAToken = makeFakeJwt('sess-daily-a', USER_ID);
      const userBToken = makeFakeJwt('sess-daily-b', OTHER_USER_ID);
      mockState.waybillAiDailyUserLimit = 2;
      mockState.waybillAiDailyGlobalLimit = 4;

      const callExtract = (token: string) =>
        fetch(`${baseUrl}/api/shipments/extract-waybill`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
        });

      // 1. Failed Gemini call must release reserved quota slot (does not burn daily budget)
      mockAiState.nextError = new Error('Simulated upstream Gemini failure');
      const failedRes = await callExtract(userAToken);
      expect(failedRes.status).toBe(500);
      mockAiState.nextError = null;
      expect(mockState.aiDailyUsage['2026-12-09::GLOBAL'] ?? 0).toBe(0);
      expect(mockState.aiDailyUsage[`2026-12-09::USER:${USER_ID}`] ?? 0).toBe(0);

      // 2. Concurrent burst of 5 calls for User A with per-user cap = 2:
      //    exactly 2 succeed, 3 fail with 429 RATE_LIMITED (en + km), no overshoot
      const burstResults = await Promise.all([
        callExtract(userAToken),
        callExtract(userAToken),
        callExtract(userAToken),
        callExtract(userAToken),
        callExtract(userAToken),
      ]);
      const burstStatuses = burstResults.map((r) => r.status).sort();
      expect(burstStatuses).toEqual([200, 200, 429, 429, 429]);

      const blockedSample = burstResults.find((r) => r.status === 429)!;
      const blockedBody = (await blockedSample.json()) as {
        ok: boolean;
        error: { code: string; messages: { en: string; km: string } };
      };
      expect(blockedBody.error.code).toBe('RATE_LIMITED');
      expect(blockedBody.error.messages.en).toContain('2/2');
      expect(blockedBody.error.messages.km).toContain('2/2');
      expect(Number(blockedSample.headers.get('retry-after'))).toBeGreaterThanOrEqual(60);

      // 3. Other user (User B) is unaffected by User A reaching per-user cap
      const userB1 = await callExtract(userBToken);
      expect(userB1.status).toBe(200);
      const userB2 = await callExtract(userBToken);
      expect(userB2.status).toBe(200);
      // Global usage is now 4/4 -> even if User A limit is raised later, global limit blocks at 4/4
      expect(mockState.aiDailyUsage['2026-12-09::GLOBAL']).toBe(4);

      // 4. Setting change via PATCH /api/settings/system takes effect immediately without redeploy
      mockState.roleKey = 'admin';
      mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'settings.manage'];

      // Cashier cannot read /shipments/ai-usage before admin role, but Admin can inspect today's usage
      const usageRes = await fetch(`${baseUrl}/api/shipments/ai-usage`, {
        headers: { Authorization: `Bearer ${userAToken}` },
      });
      expect(usageRes.status).toBe(200);
      const usageJson = (await usageRes.json()) as {
        ok: boolean;
        usage: { usageDate: string; userUsed: number; userLimit: number; globalUsed: number; globalLimit: number };
      };
      expect(usageJson.usage).toEqual({
        usageDate: '2026-12-09',
        userUsed: 2,
        userLimit: 2,
        globalUsed: 4,
        globalLimit: 4,
      });

      // Raise limits to user=5, global=10 via PATCH /api/settings/system
      const patchRes = await fetch(`${baseUrl}/api/settings/system`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userAToken}`,
        },
        body: JSON.stringify({
          storeNameEn: 'RetailPro',
          storeNameKm: 'RetailPro',
          defaultLocale: 'km',
          defaultCurrency: 'USD',
          exchangeRateUsdToKhr: 4100,
          defaultTheme: 'light',
          brandPrimaryHex: '#0f766e',
          waybillAiDailyUserLimit: 5,
          waybillAiDailyGlobalLimit: 10,
        }),
      });
      expect(patchRes.status).toBe(200);

      // User A immediately succeeds under raised cap
      resetRateLimitStore();
      const afterRaiseRes = await callExtract(userAToken);
      expect(afterRaiseRes.status).toBe(200);
      const afterRaiseBody = (await afterRaiseRes.json()) as {
        dailyUsage: { usageDate: string; userUsed: number; userLimit: number; globalUsed: number; globalLimit: number };
      };
      expect(afterRaiseBody.dailyUsage).toEqual({
        usageDate: '2026-12-09',
        userUsed: 3,
        userLimit: 5,
        globalUsed: 5,
        globalLimit: 10,
      });

      // Global cap reached check (lower global limit to 5 -> next call from User B hits GLOBAL cap)
      mockState.waybillAiDailyGlobalLimit = 5;
      const globalBlocked = await callExtract(userBToken);
      expect(globalBlocked.status).toBe(429);
      const globalBlockedBody = (await globalBlocked.json()) as {
        error: { code: string; messages: { en: string; km: string } };
      };
      expect(globalBlockedBody.error.code).toBe('RATE_LIMITED');
      expect(globalBlockedBody.error.messages.en).toContain('5/5');

      // 5. Next day in Asia/Phnom_Penh resets counters cleanly
      vi.setSystemTime(new Date('2026-12-09T17:05:00.000Z')); // 2026-12-10 00:05 Asia/Phnom_Penh
      resetRateLimitStore();
      const nextDayRes = await callExtract(userAToken);
      expect(nextDayRes.status).toBe(200);
      const nextDayBody = (await nextDayRes.json()) as {
        dailyUsage: { usageDate: string; userUsed: number; globalUsed: number };
      };
      expect(nextDayBody.dailyUsage.usageDate).toBe('2026-12-10');
      expect(nextDayBody.dailyUsage.userUsed).toBe(1);
      expect(nextDayBody.dailyUsage.globalUsed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Hardening: degrades gracefully to empty candidateSales if sales lookup fails and reports stage-specific DB code when extraction insert fails', async () => {
    const token = makeFakeJwt();
    mockState.salesLookupError = { code: '57014', message: 'statement timeout' };

    const resOk = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'km',
      },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    expect(resOk.status).toBe(200);
    const bodyOk = (await resOk.json()) as {
      ok: boolean;
      extracted: { awbNumber: string };
      candidateSales: unknown[];
    };
    expect(bodyOk.ok).toBe(true);
    expect(bodyOk.extracted.awbNumber).toBe('J01438165915');
    expect(bodyOk.candidateSales).toEqual([]);

    mockState.salesLookupError = null;
    mockState.extractionInsertError = {
      code: '22P05',
      message: 'unsupported Unicode escape sequence',
    };
    const resDbErr = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'km',
      },
      body: JSON.stringify({ imageBase64: SAMPLE_IMAGE_BASE64, mimeType: 'image/jpeg' }),
    });
    expect(resDbErr.status).toBe(500);
    const bodyErr = (await resDbErr.json()) as {
      error?: { code?: string; message?: string; messages?: { en: string; km: string } };
    };
    expect(bodyErr.error?.code).toBe('INTERNAL_ERROR');
    expect(bodyErr.error?.messages?.en).toContain('22P05');
    expect(bodyErr.error?.messages?.km).toContain('22P05');
  });

  it('Task 3 (0045): handles provider-aware VET/OTHER AI scans as DRAFT_AI without requiring dual barcodes, and applies system_settings.waybillAutoLinkProviderCodes', async () => {
    const token = makeFakeJwt();
    mockState.salesById[SALE_ALT_ID] = makeExtraCodSale(SALE_ALT_ID, 'INV-2026-00204', 'Dara Kim');

    // 1. Extract VET waybill without dual barcodes -> uses generic prompt & returns autoLinkEnabled: false
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'SYNTHETIC-VET-001',
      barcodeTopAwb: null,
      barcodeBottomAwb: null,
      recipientNameWaybill: 'Sokha Meas',
      recipientPhoneWaybill: '092741806',
      shippingFeePaymentType: 'CC_CASH',
      deliveryFeeKhr: 8000,
      codAmountKhr: 48000,
      confidence: 0.91,
      warnings: [],
    });

    const vetExtractRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
        shippingProviderId: VET_PROVIDER_ID,
        providerCode: 'VET',
      }),
    });
    expect(vetExtractRes.status).toBe(200);
    const vetExtractBody = (await vetExtractRes.json()) as {
      extractionId: string;
      suggestedProviderId: string | null;
      suggestedProviderCode: string | null;
      autoLinkEnabled: boolean;
      extracted: { awbNumber: string; warnings: string[] };
    };
    expect(vetExtractBody.suggestedProviderId).toBe(VET_PROVIDER_ID);
    expect(vetExtractBody.suggestedProviderCode).toBe('VET');
    expect(vetExtractBody.autoLinkEnabled).toBe(false);
    expect(
      vetExtractBody.extracted.warnings.some((w) => w.includes('saved as DRAFT_AI')),
    ).toBe(true);
    const aiConfig = mockAiState.calls[0]?.config as { systemInstruction?: string } | undefined;
    expect(aiConfig?.systemInstruction).toContain('Vireak Buntham Express / VET');

    // 2. POST /shipments for VET AI without dual barcodes -> 201 saved as DRAFT_AI (not NEEDS_RESCAN or auto-LINKED)
    const vetCreateRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        shippingProviderId: VET_PROVIDER_ID,
        saleId: SALE_MATCH_ID,
        awbNumber: 'SYNTHETIC-VET-001',
        shippingFeePaymentType: 'CC_CASH',
        deliveryFeeKhr: 8000,
        codAmountKhr: 48000,
        source: 'AI',
        extractionId: vetExtractBody.extractionId,
      }),
    });
    expect(vetCreateRes.status).toBe(201);
    const vetCreateBody = (await vetCreateRes.json()) as {
      shipment: { reviewStatus: string; providerCode: string };
    };
    expect(vetCreateBody.shipment.reviewStatus).toBe('DRAFT_AI');
    expect(vetCreateBody.shipment.providerCode).toBe('VET');

    // 3. OTHER courier extract & POST without dual barcodes -> also holds as DRAFT_AI
    mockAiState.nextText = JSON.stringify({
      awbNumber: 'SYNTHETIC-OTHER-001',
      barcodeTopAwb: null,
      barcodeBottomAwb: null,
      shippingFeePaymentType: 'OTHER',
      deliveryFeeKhr: 5000,
      codAmountKhr: 48000,
      confidence: 0.89,
      warnings: [],
    });
    const otherExtractRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
        shippingProviderId: OTHER_PROVIDER_ID,
        providerCode: 'OTHER',
      }),
    });
    expect(otherExtractRes.status).toBe(200);
    const otherExtractBody = (await otherExtractRes.json()) as {
      extractionId: string;
      autoLinkEnabled: boolean;
      suggestedProviderCode: string | null;
    };
    expect(otherExtractBody.suggestedProviderCode).toBe('OTHER');
    expect(otherExtractBody.autoLinkEnabled).toBe(false);

    const otherCreateRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shippingProviderId: OTHER_PROVIDER_ID,
        saleId: SALE_ALT_ID,
        awbNumber: 'SYNTHETIC-OTHER-001',
        shippingFeePaymentType: 'OTHER',
        deliveryFeeKhr: 5000,
        codAmountKhr: 48000,
        source: 'AI',
        extractionId: otherExtractBody.extractionId,
      }),
    });
    expect(otherCreateRes.status).toBe(201);
    const otherCreateBody = (await otherCreateRes.json()) as {
      shipment: { reviewStatus: string };
    };
    expect(otherCreateBody.shipment.reviewStatus).toBe('DRAFT_AI');

    // 4. Admin can enable VET auto-link via PATCH /api/settings/system -> autoLinkEnabled flips to true
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'settings.manage'];
    invalidateAuthCache();

    const patchRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        storeNameEn: 'RetailPro',
        storeNameKm: 'RetailPro',
        defaultLocale: 'km',
        defaultCurrency: 'USD',
        exchangeRateUsdToKhr: 4100,
        defaultTheme: 'light',
        brandPrimaryHex: '#0f766e',
        waybillAutoLinkProviderCodes: ['JTE', 'VET'],
      }),
    });
    expect(patchRes.status).toBe(200);

    const vetEnabledRes = await fetch(`${baseUrl}/api/shipments/extract-waybill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        imageBase64: SAMPLE_IMAGE_BASE64,
        mimeType: 'image/jpeg',
        shippingProviderId: VET_PROVIDER_ID,
      }),
    });
    expect(vetEnabledRes.status).toBe(200);
    const vetEnabledBody = (await vetEnabledRes.json()) as { autoLinkEnabled: boolean };
    expect(vetEnabledBody.autoLinkEnabled).toBe(true);
  });
});
