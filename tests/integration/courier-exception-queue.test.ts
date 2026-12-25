import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS } from '@/src/lib/permissions/rbac';
import type { CourierExceptionItem, CourierExceptionReasonCode } from '@/src/lib/utils/courierExceptionQueue';

const MANAGER_ID = '11111111-1111-4111-8111-111111111111';
const CASHIER_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '44444444-4444-4444-8444-444444444444';
const JTE_ID = '77777777-7777-4777-8777-777777777777';
const VET_ID = '77777777-7777-4777-8777-777777777788';
const WAREHOUSE_LOC_ID = 'aaaa1111-1111-4111-8111-111111111111';

interface MockState {
  actorId: string;
  roleKey: string;
  rolePermissions: readonly string[];
  deliveredUnpaidOverdueDays: number;
  inTransitOverdueDays: number;
  noWaybillOverdueHours: number;
  courierPayoutReconciliationEnabled: boolean;
  providers: Array<{ id: string; code: string; name_en: string; name_km: string; awb_pattern: string | null; is_active: boolean }>;
  shipments: Array<Record<string, unknown>>;
  sales: Array<Record<string, unknown>>;
  extractions: Array<Record<string, unknown>>;
  auditLogs: Array<Record<string, unknown>>;
}

const mockState: MockState = {
  actorId: MANAGER_ID,
  roleKey: 'manager',
  rolePermissions: DEFAULT_ROLE_PERMISSIONS.manager,
  deliveredUnpaidOverdueDays: 7,
  inTransitOverdueDays: 7,
  noWaybillOverdueHours: 24,
  courierPayoutReconciliationEnabled: true,
  providers: [],
  shipments: [],
  sales: [],
  extractions: [],
  auditLogs: [],
};

function makeProviders() {
  return [
    {
      id: JTE_ID,
      code: 'JTE',
      name_en: 'J&T Express',
      name_km: 'J&T Express',
      awb_pattern: '^J[0-9]{10,15}$',
      is_active: true,
    },
    {
      id: VET_ID,
      code: 'VET',
      name_en: 'Vireak Buntham Express',
      name_km: 'វីរៈប៊ុនថាំ',
      awb_pattern: null,
      is_active: true,
    },
  ];
}

function buildSeededAll8Reasons(): void {
  const now = Date.now();
  const daysAgoIso = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const daysAgoDate = (days: number) => daysAgoIso(days).slice(0, 10);

  const saleDeliveredOverdueId = '55555555-5555-4555-8555-555555555501';
  const saleInTransitOverdueId = '55555555-5555-4555-8555-555555555502';
  const saleVarianceId = '55555555-5555-4555-8555-555555555503';
  const saleDisputedId = '55555555-5555-4555-8555-555555555504';
  const saleAiId = '55555555-5555-4555-8555-555555555505';
  const saleRecentId = '55555555-5555-4555-8555-555555555506';

  mockState.providers = makeProviders();
  mockState.sales = [
    {
      id: saleDeliveredOverdueId,
      invoice_number: 'INV-DELIV-12D',
      seller_id: CASHIER_ID,
      status: 'COD',
      delivery_status: 'DELIVERED',
      customer_name_snapshot: 'Delivered Unpaid Customer',
      total_khr: 61500,
      outstanding_usd: 15,
      paid_usd: 0,
      fx_rate_snapshot: 4100,
      written_off_at: null,
      written_off_usd: 0,
      shipping_provider_id: JTE_ID,
      updated_at: daysAgoIso(12),
      created_at: daysAgoIso(13),
    },
    {
      id: saleInTransitOverdueId,
      invoice_number: 'INV-TRANSIT-10D',
      seller_id: CASHIER_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      customer_name_snapshot: 'In Transit Customer',
      total_khr: 41000,
      outstanding_usd: 10,
      paid_usd: 0,
      fx_rate_snapshot: 4100,
      written_off_at: null,
      written_off_usd: 0,
      shipping_provider_id: VET_ID,
      updated_at: daysAgoIso(10),
      created_at: daysAgoIso(10),
    },
    {
      id: saleVarianceId,
      invoice_number: 'INV-VAR-06D',
      seller_id: OTHER_USER_ID,
      status: 'COD',
      delivery_status: 'DELIVERED',
      customer_name_snapshot: 'Variance Customer',
      total_khr: 82000,
      outstanding_usd: 5,
      paid_usd: 15,
      fx_rate_snapshot: 4100,
      written_off_at: null,
      written_off_usd: 0,
      shipping_provider_id: JTE_ID,
      updated_at: daysAgoIso(6),
      created_at: daysAgoIso(8),
    },
    {
      id: saleDisputedId,
      invoice_number: 'INV-DISP-09D',
      seller_id: OTHER_USER_ID,
      status: 'COD',
      delivery_status: 'DELIVERED',
      customer_name_snapshot: 'Dispute Customer',
      total_khr: 102500,
      outstanding_usd: 12,
      paid_usd: 13,
      fx_rate_snapshot: 4100,
      written_off_at: null,
      written_off_usd: 0,
      shipping_provider_id: VET_ID,
      updated_at: daysAgoIso(9),
      created_at: daysAgoIso(11),
    },
    {
      id: saleAiId,
      invoice_number: 'INV-AI-02D',
      seller_id: CASHIER_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      customer_name_snapshot: 'AI Customer',
      total_khr: 49200,
      outstanding_usd: 12,
      paid_usd: 0,
      fx_rate_snapshot: 4100,
      written_off_at: null,
      written_off_usd: 0,
      shipping_provider_id: JTE_ID,
      updated_at: daysAgoIso(2),
      created_at: daysAgoIso(2),
    },
    {
      id: saleRecentId,
      invoice_number: 'INV-OK-01D',
      seller_id: CASHIER_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      customer_name_snapshot: 'Fresh Customer',
      total_khr: 41000,
      outstanding_usd: 10,
      paid_usd: 0,
      fx_rate_snapshot: 4100,
      written_off_at: null,
      written_off_usd: 0,
      shipping_provider_id: JTE_ID,
      updated_at: daysAgoIso(1),
      created_at: daysAgoIso(1),
    },
  ];

  mockState.shipments = [
    // 1. AI_UNSURE
    {
      id: '10000000-0000-4000-8000-000000000001',
      shipping_provider_id: JTE_ID,
      sale_id: saleAiId,
      awb_number: 'J855017597001',
      ship_date: daysAgoDate(2),
      recipient_name_waybill: 'AI Customer',
      shipping_fee_payment_type: 'PP_CASH',
      delivery_fee_khr: 6000,
      cod_amount_khr: 49200,
      cod_amount_usd: 12,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      net_payout_khr: 48700,
      source: 'AI',
      barcode_top_awb: 'J855017597001',
      barcode_bottom_awb: 'J855017597001',
      triple_check_passed: true,
      review_status: 'DRAFT_AI',
      reconciliation_status: 'UNRECONCILED',
      ai_confidence: 0.62,
      created_at: daysAgoIso(2),
      updated_at: daysAgoIso(2),
    },
    // 2. BARCODE_MISMATCH
    {
      id: '10000000-0000-4000-8000-000000000002',
      shipping_provider_id: JTE_ID,
      sale_id: saleRecentId,
      awb_number: 'J855017597002',
      ship_date: daysAgoDate(3),
      recipient_name_waybill: 'Mismatch Customer',
      shipping_fee_payment_type: 'PP_CASH',
      delivery_fee_khr: 6000,
      cod_amount_khr: 41000,
      cod_amount_usd: 10,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      net_payout_khr: 40500,
      source: 'SCAN',
      barcode_top_awb: 'J855017597002',
      barcode_bottom_awb: 'J855017597999',
      triple_check_passed: false,
      review_status: 'NEEDS_RESCAN',
      reconciliation_status: 'UNRECONCILED',
      created_at: daysAgoIso(3),
      updated_at: daysAgoIso(3),
    },
    // 3. UNLINKED_WAYBILL
    {
      id: '10000000-0000-4000-8000-000000000003',
      shipping_provider_id: JTE_ID,
      sale_id: null,
      awb_number: 'J855017597003',
      ship_date: daysAgoDate(4),
      recipient_name_waybill: 'Unlinked Parcel',
      shipping_fee_payment_type: 'PP_CASH',
      delivery_fee_khr: 6000,
      cod_amount_khr: 50000,
      cod_amount_usd: 12.2,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 500,
      net_payout_khr: 49500,
      source: 'MANUAL',
      barcode_top_awb: 'J855017597003',
      barcode_bottom_awb: 'J855017597003',
      triple_check_passed: true,
      review_status: 'APPROVED',
      reconciliation_status: 'UNRECONCILED',
      created_at: daysAgoIso(4),
      updated_at: daysAgoIso(4),
    },
    // 4. DELIVERED_UNPAID_OVERDUE (linked shipment)
    {
      id: '10000000-0000-4000-8000-000000000004',
      shipping_provider_id: JTE_ID,
      sale_id: saleDeliveredOverdueId,
      awb_number: 'J855017597004',
      ship_date: daysAgoDate(13),
      recipient_name_waybill: 'Delivered Unpaid Customer',
      shipping_fee_payment_type: 'PP_CASH',
      delivery_fee_khr: 6000,
      cod_amount_khr: 61500,
      cod_amount_usd: 15,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 700,
      net_payout_khr: 60800,
      source: 'MANUAL',
      barcode_top_awb: 'J855017597004',
      barcode_bottom_awb: 'J855017597004',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'UNRECONCILED',
      created_at: daysAgoIso(13),
      updated_at: daysAgoIso(12),
    },
    // 5. IN_TRANSIT_OVERDUE (unshipped sale `saleInTransitOverdueId` ALSO covers unshipped sale path!)
    // 6. VARIANCE_FLAGGED
    {
      id: '10000000-0000-4000-8000-000000000006',
      shipping_provider_id: JTE_ID,
      sale_id: saleVarianceId,
      awb_number: 'J855017597006',
      ship_date: daysAgoDate(8),
      recipient_name_waybill: 'Variance Customer',
      shipping_fee_payment_type: 'PP_CASH',
      delivery_fee_khr: 6000,
      cod_amount_khr: 82000,
      cod_amount_usd: 20,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 900,
      net_payout_khr: 81100,
      source: 'MANUAL',
      barcode_top_awb: 'J855017597006',
      barcode_bottom_awb: 'J855017597006',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'VARIANCE_FLAGGED',
      shortage_amount_khr: 20500,
      variance_reason: 'Short paid',
      created_at: daysAgoIso(8),
      updated_at: daysAgoIso(6),
    },
    // 7. COD_DISPUTED
    {
      id: '10000000-0000-4000-8000-000000000007',
      shipping_provider_id: VET_ID,
      sale_id: saleDisputedId,
      awb_number: 'VET855017597007',
      ship_date: daysAgoDate(11),
      recipient_name_waybill: 'Dispute Customer',
      shipping_fee_payment_type: 'PP_CASH',
      delivery_fee_khr: 6000,
      cod_amount_khr: 102500,
      cod_amount_usd: 25,
      retailpro_fx_rate_snapshot: 4100,
      expected_courier_fee_khr: 1100,
      net_payout_khr: 101400,
      source: 'MANUAL',
      barcode_top_awb: 'VET855017597007',
      barcode_bottom_awb: 'VET855017597007',
      triple_check_passed: true,
      review_status: 'LINKED',
      reconciliation_status: 'DISPUTED',
      shortage_amount_khr: 49200,
      variance_reason: 'Damaged parcel dispute',
      created_at: daysAgoIso(11),
      updated_at: daysAgoIso(9),
    },
  ];
  mockState.extractions = [];
  mockState.auditLogs = [];
}

function attachJoins(row: Record<string, unknown>, table: string): Record<string, unknown> {
  if (table === 'courier_shipments') {
    const sp = mockState.providers.find((p) => p.id === row.shipping_provider_id) ?? null;
    const sale = row.sale_id
      ? mockState.sales.find((s) => s.id === row.sale_id) ?? null
      : null;
    return {
      ...row,
      shipping_providers: sp
        ? { id: sp.id, code: sp.code, name_en: sp.name_en, name_km: sp.name_km }
        : null,
      sales: sale
        ? {
            id: sale.id,
            invoice_number: sale.invoice_number,
            seller_id: sale.seller_id,
            status: sale.status,
            delivery_status: sale.delivery_status,
            customer_name_snapshot: sale.customer_name_snapshot,
            total_khr: sale.total_khr,
            outstanding_usd: sale.outstanding_usd,
            fx_rate_snapshot: sale.fx_rate_snapshot,
            amount_collected_at: sale.amount_collected_at ?? null,
            paid_usd: sale.paid_usd ?? 0,
            written_off_at: sale.written_off_at ?? null,
            written_off_usd: sale.written_off_usd ?? 0,
            updated_at: sale.updated_at,
            created_at: sale.created_at,
          }
        : null,
    };
  }
  if (table === 'sales') {
    const sp = row.shipping_provider_id
      ? mockState.providers.find((p) => p.id === row.shipping_provider_id) ?? null
      : null;
    return {
      ...row,
      shipping_providers: sp
        ? { id: sp.id, code: sp.code, name_en: sp.name_en, name_km: sp.name_km }
        : null,
    };
  }
  return { ...row };
}

function makeQuery(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let sortCol: string | null = null;
  let sortAsc = true;
  let limitVal: number | null = null;
  let rangeBounds: [number, number] | null = null;
  let singleMode: 'single' | 'maybe' | null = null;
  let insertPayload: Record<string, unknown> | null = null;

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === 'warehouses') return [{ id: WAREHOUSE_LOC_ID, code: 'WH-MAIN' }];
    if (table === 'system_settings') {
      return [
        {
          id: 1,
          exchange_rate_usd_to_khr: 4100,
          auto_transit_on_waybill_attach: true,
          waybill_ai_min_confidence: 0.7,
          waybill_ai_daily_user_limit: 200,
          waybill_ai_daily_global_limit: 1000,
          courier_variance_writeoff_account_code: '6030',
          courier_stale_variance_days: 14,
          payout_batch_max_rows: 500,
          cod_delivered_unpaid_overdue_days: mockState.deliveredUnpaidOverdueDays,
          cod_in_transit_overdue_days: mockState.inTransitOverdueDays,
          cod_no_waybill_overdue_hours: mockState.noWaybillOverdueHours,
          courier_payout_reconciliation_enabled: mockState.courierPayoutReconciliationEnabled,
        },
      ];
    }
    if (table === 'courier_fee_rules') {
      return [
        {
          id: 'fee-1',
          shipping_provider_id: JTE_ID,
          fee_pct: 1,
          rounding_step_khr: 100,
          rounding_mode: 'CEIL',
          min_fee_khr: 0,
          max_fee_khr: null,
          tolerance_khr: 100,
          effective_from: '2026-01-01',
          is_active: true,
        },
      ];
    }
    if (table === 'shipping_providers') return mockState.providers;
    if (table === 'courier_shipments') {
      return mockState.shipments.map((r) => attachJoins(r, 'courier_shipments'));
    }
    if (table === 'sales') return mockState.sales.map((r) => attachJoins(r, 'sales'));
    if (table === 'courier_waybill_extractions') return mockState.extractions;
    if (table === 'audit_logs') return mockState.auditLogs;
    if (table === 'stock_count_sessions') return [];
    return [];
  };

  let selectColumnError: { code: string; message: string } | null = null;
  const EXTRACTION_COLUMNS = new Set([
    'id',
    'shipping_provider_id',
    'awb_number',
    'barcode_top_awb',
    'barcode_bottom_awb',
    'triple_check_passed',
    'ai_confidence',
    'ai_raw_json',
    'extracted_draft',
    'min_confidence_threshold',
    'created_by',
    'consumed_shipment_id',
    'consumed_at',
    'expires_at',
    'created_at',
  ]);

  const execute = async () => {
    if (selectColumnError) {
      return { data: null, error: selectColumnError };
    }
    if (insertPayload) {
      if (table === 'audit_logs') {
        const rec = {
          id: `audit-${mockState.auditLogs.length + 1}`,
          created_at: new Date().toISOString(),
          ...insertPayload,
        };
        mockState.auditLogs.unshift(rec);
        return { data: rec, error: null };
      }
      return { data: insertPayload, error: null };
    }

    let rows = getRows().filter((r) => filters.every((fn) => fn(r)));
    if (sortCol) {
      const col = sortCol;
      rows.sort((a, b) => {
        const av = String(a[col] ?? '');
        const bv = String(b[col] ?? '');
        return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
      });
    }
    if (rangeBounds) {
      rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
    } else if (limitVal !== null) {
      rows = rows.slice(0, limitVal);
    }

    if (singleMode === 'maybe') {
      return { data: rows[0] ?? null, error: null };
    }
    if (singleMode === 'single') {
      return rows[0] ? { data: rows[0], error: null } : { data: null, error: { code: 'PGRST116' } };
    }
    return { data: rows, count: rows.length, error: null };
  };

  const builder: Record<string, unknown> = {
    select: (cols?: string) => {
      if (table === 'courier_waybill_extractions' && typeof cols === 'string' && cols.trim() !== '*') {
        for (const rawCol of cols.split(',')) {
          const col = rawCol.trim();
          if (col && !EXTRACTION_COLUMNS.has(col)) {
            selectColumnError = {
              code: '42703',
              message: `column courier_waybill_extractions.${col} does not exist`,
            };
            break;
          }
        }
      }
      return builder;
    },
    insert: (payload: Record<string, unknown>) => {
      insertPayload = payload;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    neq: (col: string, val: unknown) => {
      filters.push((r) => r[col] !== val);
      return builder;
    },
    in: (col: string, vals: unknown[]) => {
      filters.push((r) => vals.includes(r[col]));
      return builder;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (r[col] ?? null) === val);
      return builder;
    },
    gt: (col: string, val: unknown) => {
      filters.push((r) => String(r[col] ?? '') > String(val));
      return builder;
    },
    order: (col: string, opts?: { ascending?: boolean }) => {
      sortCol = col;
      sortAsc = opts?.ascending !== false;
      return builder;
    },
    limit: (n: number) => {
      limitVal = n;
      return builder;
    },
    range: (from: number, to: number) => {
      rangeBounds = [from, to];
      return builder;
    },
    maybeSingle: () => {
      singleMode = 'maybe';
      return builder;
    },
    single: () => {
      singleMode = 'single';
      return builder;
    },
    then: (onFulfilled: (val: unknown) => unknown, onRejected?: (err: unknown) => unknown) =>
      execute().then(onFulfilled, onRejected),
  };
  return builder;
}

vi.mock('@/src/lib/supabase/server', () => ({
  verifySupabaseAccessToken: vi.fn(async (token: string) => ({
    id: `auth-${token}`,
    email: `${mockState.roleKey}@retailpro.test`,
    aal: 'aal2',
  })),
  createServerAdminSupabaseClient: vi.fn(() => ({
    from: (table: string) => makeQuery(table),
    rpc: vi.fn(async () => ({ data: {}, error: null })),
  })),
}));

vi.mock('@/src/modules/auth/server-guard', () => ({
  loadAuthContextForUser: vi.fn(async () => ({
    userId: mockState.actorId,
    authSessionId: 'sess-1',
    authAal: 'aal2',
    profile: {
      id: mockState.actorId,
      roleId: ROLE_ID,
      roleKey: mockState.roleKey,
      username: mockState.roleKey,
      email: `${mockState.roleKey}@retailpro.test`,
      isActive: true,
    },
    effectivePermissions: mockState.rolePermissions,
  })),
  requireAuthAndPermission:
    (required?: string | readonly string[]) =>
    async (
      req: { headers: Record<string, string | undefined>; auth?: unknown },
      _res: unknown,
      next: (err?: unknown) => void,
    ) => {
      const authHeader = req.headers.authorization;
      if (!authHeader) {
        const err = new Error('AUTH_UNAUTHORIZED');
        (err as Error & { statusCode?: number }).statusCode = 401;
        next(err);
        return;
      }
      if (required) {
        const perms = Array.isArray(required) ? required : [required];
        const ok = perms.some((p) => mockState.rolePermissions.includes(p));
        if (!ok) {
          const err = new Error('AUTH_FORBIDDEN');
          (err as Error & { statusCode?: number }).statusCode = 403;
          next(err);
          return;
        }
      }
      req.auth = {
        userId: mockState.actorId,
        authSessionId: 'sess-1',
        authAal: 'aal2',
        profile: {
          id: mockState.actorId,
          roleId: ROLE_ID,
          roleKey: mockState.roleKey,
          username: mockState.roleKey,
          email: `${mockState.roleKey}@retailpro.test`,
          isActive: true,
        },
        effectivePermissions: [...mockState.rolePermissions],
      };
      next();
    },
}));

describe('GET /api/shipments/exceptions (Courier Exception Queue Integration)', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(async () => {
    const { createApp } = await import('@/src/server-app');
    const app = createApp();
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    mockState.actorId = MANAGER_ID;
    mockState.roleKey = 'manager';
    mockState.rolePermissions = DEFAULT_ROLE_PERMISSIONS.manager;
    mockState.deliveredUnpaidOverdueDays = 7;
    mockState.inTransitOverdueDays = 7;
    mockState.noWaybillOverdueHours = 24;
    mockState.courierPayoutReconciliationEnabled = true;
    buildSeededAll8Reasons();
  });

  it('surfaces all 8 exception reasons (including duplicate AWB attempt logged via 409 conflict), filters, and sorts by age', async () => {
    // Trigger a live duplicate AWB attempt on POST /api/shipments -> 409 CONFLICT_DUPLICATE + audit log
    const dupRes = await fetch(`${baseUrl}/api/shipments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer mgr-token',
      },
      body: JSON.stringify({
        shippingProviderId: JTE_ID,
        saleId: '55555555-5555-4555-8555-555555555502',
        awbNumber: 'J855017597003',
        source: 'MANUAL',
        codAmountKhr: 50000,
      }),
    });
    expect(dupRes.status).toBe(409);

    // Fetch full Exception Queue sorted by age DESC (oldest first)
    const res = await fetch(`${baseUrl}/api/shipments/exceptions?sortDir=desc&pageSize=25`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      items: CourierExceptionItem[];
      totalCount: number;
      summary: {
        totalExceptions: number;
        byReason: Record<CourierExceptionReasonCode, number>;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.totalCount).toBe(8);
    expect(body.summary.totalExceptions).toBe(8);
    expect(body.summary.byReason).toEqual({
      COD_NO_WAYBILL: 0,
      AI_UNSURE: 1,
      BARCODE_MISMATCH: 1,
      UNLINKED_WAYBILL: 1,
      DELIVERED_UNPAID_OVERDUE: 1,
      IN_TRANSIT_OVERDUE: 1,
      VARIANCE_FLAGGED: 1,
      COD_DISPUTED: 1,
      DUPLICATE_AWB_ATTEMPT: 1,
    });

    // Verify descending age sort order
    for (let i = 1; i < body.items.length; i += 1) {
      expect(body.items[i - 1]!.ageDays).toBeGreaterThanOrEqual(body.items[i]!.ageDays);
    }

    // Filter by reason & provider
    const vetOnly = await fetch(
      `${baseUrl}/api/shipments/exceptions?shippingProviderId=${VET_ID}`,
      { headers: { Authorization: 'Bearer mgr-token' } },
    );
    const vetBody = (await vetOnly.json()) as { items: CourierExceptionItem[]; totalCount: number };
    expect(vetBody.totalCount).toBe(2);
    expect(vetBody.items.every((it) => it.providerCode === 'VET')).toBe(true);

    const dupOnly = await fetch(
      `${baseUrl}/api/shipments/exceptions?reason=DUPLICATE_AWB_ATTEMPT`,
      { headers: { Authorization: 'Bearer mgr-token' } },
    );
    const dupBody = (await dupOnly.json()) as { items: CourierExceptionItem[]; totalCount: number };
    expect(dupBody.totalCount).toBe(1);
    expect(dupBody.items[0]?.awbNumber).toBe('J855017597003');
    expect(dupBody.items[0]?.nextAction.code).toBe('INSPECT_DUPLICATE_AWB');

    // Verify ascending age sort
    const ascRes = await fetch(`${baseUrl}/api/shipments/exceptions?sortDir=asc`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    const ascBody = (await ascRes.json()) as { items: CourierExceptionItem[] };
    for (let i = 1; i < ascBody.items.length; i += 1) {
      expect(ascBody.items[i - 1]!.ageDays).toBeLessThanOrEqual(ascBody.items[i]!.ageDays);
    }
  });

  it('paginates server-side without dropping or duplicating items', async () => {
    const seenIds = new Set<string>();
    for (const pageNum of [1, 2, 3]) {
      const res = await fetch(
        `${baseUrl}/api/shipments/exceptions?page=${pageNum}&pageSize=3&sortDir=desc`,
        { headers: { Authorization: 'Bearer mgr-token' } },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        items: CourierExceptionItem[];
        totalCount: number;
        page: number;
        totalPages: number;
      };
      expect(body.totalCount).toBe(7); // 7 seeded without duplicate trigger
      expect(body.totalPages).toBe(3);
      expect(body.page).toBe(pageNum);
      expect(body.items.length).toBe(pageNum === 3 ? 1 : 3);
      for (const item of body.items) {
        seenIds.add(item.id);
      }
    }
    expect(seenIds.size).toBe(7);
  });

  it('returns permission-aware nextAction flags for manager vs cashier vs warehouse', async () => {
    // 1. Cashier: cannot approve AI or resolve variance/dispute, CAN link/rescan/settle/mark-delivered on own invoices
    mockState.actorId = CASHIER_ID;
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = DEFAULT_ROLE_PERMISSIONS.cashier;

    const cashierRes = await fetch(`${baseUrl}/api/shipments/exceptions`, {
      headers: { Authorization: 'Bearer cashier-token' },
    });
    const cashierBody = (await cashierRes.json()) as { items: CourierExceptionItem[] };
    const byReasonCashier = Object.fromEntries(
      cashierBody.items.map((it) => [it.reasonCode, it.nextAction]),
    );

    expect(byReasonCashier.AI_UNSURE?.allowed).toBe(false);
    expect(byReasonCashier.AI_UNSURE?.requiredPermission).toBe('cod.variance.approve');
    expect(byReasonCashier.VARIANCE_FLAGGED?.allowed).toBe(false);
    expect(byReasonCashier.COD_DISPUTED?.allowed).toBe(false);
    expect(byReasonCashier.UNLINKED_WAYBILL?.allowed).toBe(true);
    expect(byReasonCashier.BARCODE_MISMATCH?.allowed).toBe(true);
    expect(byReasonCashier.DELIVERED_UNPAID_OVERDUE?.allowed).toBe(true);
    expect(byReasonCashier.IN_TRANSIT_OVERDUE?.allowed).toBe(true); // owned by CASHIER_ID

    // 2. Warehouse (`stock_keeper`): no `pos.access` and no `cod.variance.approve`
    mockState.actorId = WAREHOUSE_ID;
    mockState.roleKey = 'stock_keeper';
    mockState.rolePermissions = DEFAULT_ROLE_PERMISSIONS.stock_keeper;

    const whRes = await fetch(`${baseUrl}/api/shipments/exceptions`, {
      headers: { Authorization: 'Bearer wh-token' },
    });
    const whBody = (await whRes.json()) as { items: CourierExceptionItem[] };
    const byReasonWh = Object.fromEntries(whBody.items.map((it) => [it.reasonCode, it.nextAction]));

    expect(byReasonWh.UNLINKED_WAYBILL?.allowed).toBe(true);
    // Linked to CASHIER_ID's sale; PATCH /api/shipments/:id requires owner or supervisor
    expect(byReasonWh.BARCODE_MISMATCH?.allowed).toBe(false);
    expect(byReasonWh.IN_TRANSIT_OVERDUE?.allowed).toBe(false);
    expect(byReasonWh.VARIANCE_FLAGGED?.allowed).toBe(false);
    expect(byReasonWh.AI_UNSURE?.allowed).toBe(false);
  });

  it('honors configurable overdue day thresholds and returns clean empty state when zero exceptions exist', async () => {
    // Raise thresholds above seeded ages (12d / 10d) -> overdue items disappear
    mockState.deliveredUnpaidOverdueDays = 20;
    mockState.inTransitOverdueDays = 20;

    const raisedRes = await fetch(`${baseUrl}/api/shipments/exceptions`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    const raisedBody = (await raisedRes.json()) as {
      thresholds: { deliveredUnpaidOverdueDays: number; inTransitOverdueDays: number };
      summary: { byReason: Record<CourierExceptionReasonCode, number> };
    };
    expect(raisedBody.thresholds).toEqual({
      deliveredUnpaidOverdueDays: 20,
      inTransitOverdueDays: 20,
      noWaybillOverdueHours: 24,
    });
    expect(raisedBody.summary.byReason.DELIVERED_UNPAID_OVERDUE).toBe(0);
    expect(raisedBody.summary.byReason.IN_TRANSIT_OVERDUE).toBe(0);

    // Clear all exceptions -> clean empty state
    mockState.shipments = [];
    mockState.sales = [];
    mockState.extractions = [];
    mockState.auditLogs = [];

    const emptyRes = await fetch(`${baseUrl}/api/shipments/exceptions`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(emptyRes.status).toBe(200);
    const emptyBody = (await emptyRes.json()) as {
      items: CourierExceptionItem[];
      totalCount: number;
      totalPages: number;
      summary: { totalExceptions: number };
    };
    expect(emptyBody.items).toEqual([]);
    expect(emptyBody.totalCount).toBe(0);
    expect(emptyBody.totalPages).toBe(1);
    expect(emptyBody.summary.totalExceptions).toBe(0);
  });

  it('surfaces COD_NO_WAYBILL for COD orders older than configurable noWaybillOverdueHours without an active waybill', async () => {
    const now = Date.now();
    const hoursAgoIso = (h: number) => new Date(now - h * 3_600_000).toISOString();

    mockState.shipments = [];
    mockState.extractions = [];
    mockState.auditLogs = [];
    mockState.noWaybillOverdueHours = 12;
    mockState.sales = [
      {
        id: '55555555-5555-4555-8555-555555555591',
        invoice_number: 'INV-NO-WB-OLD',
        seller_id: CASHIER_ID,
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        customer_name_snapshot: 'Overdue No Waybill',
        total_khr: 61500,
        outstanding_usd: 15,
        paid_usd: 0,
        fx_rate_snapshot: 4100,
        written_off_at: null,
        written_off_usd: 0,
        shipping_provider_id: JTE_ID,
        updated_at: hoursAgoIso(18),
        created_at: hoursAgoIso(18),
      },
      {
        id: '55555555-5555-4555-8555-555555555592',
        invoice_number: 'INV-NO-WB-FRESH',
        seller_id: CASHIER_ID,
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        customer_name_snapshot: 'Fresh No Waybill',
        total_khr: 41000,
        outstanding_usd: 10,
        paid_usd: 0,
        fx_rate_snapshot: 4100,
        written_off_at: null,
        written_off_usd: 0,
        shipping_provider_id: JTE_ID,
        updated_at: hoursAgoIso(6),
        created_at: hoursAgoIso(6),
      },
    ];

    const res = await fetch(`${baseUrl}/api/shipments/exceptions?reason=COD_NO_WAYBILL`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      thresholds: { noWaybillOverdueHours: number };
      items: CourierExceptionItem[];
      summary: { byReason: Record<CourierExceptionReasonCode, number> };
    };
    expect(body.thresholds.noWaybillOverdueHours).toBe(12);
    expect(body.summary.byReason.COD_NO_WAYBILL).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      reasonCode: 'COD_NO_WAYBILL',
      invoiceNumber: 'INV-NO-WB-OLD',
    });
    expect(body.items[0]?.nextAction.code).toBe('UPLOAD_WAYBILL');
    expect(body.items[0]?.ageHours).toBeGreaterThanOrEqual(17);
  });

  it('surfaces unconsumed AI extractions with BARCODE_MISMATCH using extracted_draft JSONB columns', async () => {
    const futureIso = new Date(Date.now() + 24 * 3_600_000).toISOString();
    mockState.shipments = [];
    mockState.sales = [];
    mockState.auditLogs = [];
    mockState.extractions = [
      {
        id: '90000000-0000-4000-8000-000000000001',
        shipping_provider_id: JTE_ID,
        awb_number: 'J855017597888',
        barcode_top_awb: 'J855017597888',
        barcode_bottom_awb: 'J855017597111',
        triple_check_passed: false,
        ai_confidence: 0.91,
        extracted_draft: {
          codAmountKhr: 82000,
          codAmountUsd: 20,
          recipientNameWaybill: 'Sokha Draft',
        },
        created_by: CASHIER_ID,
        created_at: new Date(Date.now() - 24 * 3_600_000).toISOString(),
        expires_at: futureIso,
        consumed_shipment_id: null,
      },
    ];

    const res = await fetch(`${baseUrl}/api/shipments/exceptions?reason=BARCODE_MISMATCH`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: CourierExceptionItem[];
      summary: { byReason: Record<CourierExceptionReasonCode, number> };
    };
    expect(body.summary.byReason.BARCODE_MISMATCH).toBe(1);
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      sourceType: 'EXTRACTION',
      extractionId: '90000000-0000-4000-8000-000000000001',
      awbNumber: 'J855017597888',
      amountKhr: 82000,
      amountUsd: 20,
      recipientName: 'Sokha Draft',
    });
  });

  it('suppresses VARIANCE_FLAGGED and COD_DISPUTED items (including direct reason filters) when courier_payout_reconciliation_enabled is false while keeping parcel exceptions', async () => {
    mockState.courierPayoutReconciliationEnabled = false;
    const res = await fetch(`${baseUrl}/api/shipments/exceptions?pageSize=25`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      courierPayoutReconciliationEnabled: boolean;
      items: CourierExceptionItem[];
      summary: { totalExceptions: number; byReason: Record<CourierExceptionReasonCode, number> };
    };
    expect(body.courierPayoutReconciliationEnabled).toBe(false);
    expect(body.summary.byReason.VARIANCE_FLAGGED).toBe(0);
    expect(body.summary.byReason.COD_DISPUTED).toBe(0);
    expect(body.items.some((i) => i.reasonCode === 'AI_UNSURE')).toBe(true);
    expect(body.items.some((i) => i.reasonCode === 'UNLINKED_WAYBILL')).toBe(true);

    const varRes = await fetch(`${baseUrl}/api/shipments/exceptions?reason=VARIANCE_FLAGGED`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(varRes.status).toBe(200);
    const varBody = (await varRes.json()) as { items: CourierExceptionItem[]; totalCount: number };
    expect(varBody.items).toEqual([]);
    expect(varBody.totalCount).toBe(0);

    const dispRes = await fetch(`${baseUrl}/api/shipments/exceptions?reason=COD_DISPUTED`, {
      headers: { Authorization: 'Bearer mgr-token' },
    });
    expect(dispRes.status).toBe(200);
    const dispBody = (await dispRes.json()) as { items: CourierExceptionItem[]; totalCount: number };
    expect(dispBody.items).toEqual([]);
    expect(dispBody.totalCount).toBe(0);
  });
});
