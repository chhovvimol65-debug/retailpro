import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const SALE_STUCK_ID = '55555555-1111-4111-8111-555555555551';
const SALE_OTHER_STAFF_ID = '55555555-2222-4222-8222-555555555552';

interface MockState {
  rolePermissions: string[];
  courierSchemaMissing: boolean;
  includeWriteOffCase: boolean;
  savedLayout: Array<Record<string, unknown>> | null;
}

const state: MockState = {
  rolePermissions: ['dashboard.view', 'pos.access', 'cod.waybill.manage', 'reports.view'],
  courierSchemaMissing: false,
  includeWriteOffCase: false,
  savedLayout: null,
};

function createQueryChain(table: string) {
  const filters: Array<{ op: string; col: string; val: unknown }> = [];
  let isSingle = false;

  const chain: {
    select: ReturnType<typeof vi.fn>;
    insert: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    eq: ReturnType<typeof vi.fn>;
    neq: ReturnType<typeof vi.fn>;
    in: ReturnType<typeof vi.fn>;
    gt: ReturnType<typeof vi.fn>;
    gte: ReturnType<typeof vi.fn>;
    lte: ReturnType<typeof vi.fn>;
    is: ReturnType<typeof vi.fn>;
    order: ReturnType<typeof vi.fn>;
    limit: ReturnType<typeof vi.fn>;
    range: ReturnType<typeof vi.fn>;
    maybeSingle: ReturnType<typeof vi.fn>;
    then: (
      onFulfilled?: (val: { data: unknown; error: unknown }) => unknown,
      onRejected?: (err: unknown) => unknown,
    ) => Promise<unknown>;
  } = {
    select: vi.fn(() => chain),
    insert: vi.fn((payload: Record<string, unknown>) => {
      if (table === 'dashboard_layouts' && Array.isArray(payload.widgets)) {
        state.savedLayout = payload.widgets as Array<Record<string, unknown>>;
      }
      return chain;
    }),
    update: vi.fn((payload: Record<string, unknown>) => {
      if (table === 'dashboard_layouts' && Array.isArray(payload.widgets)) {
        state.savedLayout = payload.widgets as Array<Record<string, unknown>>;
      }
      return chain;
    }),
    eq: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'eq', col, val });
      return chain;
    }),
    neq: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'neq', col, val });
      return chain;
    }),
    in: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'in', col, val });
      return chain;
    }),
    gt: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'gt', col, val });
      return chain;
    }),
    gte: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'gte', col, val });
      return chain;
    }),
    lte: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'lte', col, val });
      return chain;
    }),
    is: vi.fn((col: string, val: unknown) => {
      filters.push({ op: 'is', col, val });
      return chain;
    }),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain),
    range: vi.fn(() => chain),
    maybeSingle: vi.fn(() => {
      isSingle = true;
      return chain;
    }),
    then(onFulfilled, onRejected) {
      return Promise.resolve(executeQuery(table, filters, isSingle)).then(onFulfilled, onRejected);
    },
  };

  return chain;
}

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

function executeQuery(
  table: string,
  filters: Array<{ op: string; col: string; val: unknown }>,
  isSingle: boolean,
): { data: unknown; error: unknown } {
  if (table === 'dashboard_layouts') {
    const scopeFilter = filters.find((f) => f.op === 'eq' && f.col === 'scope_type')?.val;
    if (isSingle) {
      if (scopeFilter === 'USER' && state.savedLayout) {
        return { data: { id: 'layout-1', widgets: state.savedLayout }, error: null };
      }
      return { data: null, error: null };
    }
    return { data: [], error: null };
  }

  if (table === 'courier_shipments') {
    if (state.courierSchemaMissing) {
      return {
        data: null,
        error: {
          code: 'PGRST205',
          message: "Could not find the table 'public.courier_shipments' in the schema cache",
        },
      };
    }

    const rows = [
      {
        id: 'sh-1',
        awb_number: 'J01438165915',
        sale_id: SALE_STUCK_ID,
        recipient_name_waybill: 'Sok Dara',
        ship_date: daysAgoIso(10).slice(0, 10),
        created_at: daysAgoIso(10),
        updated_at: daysAgoIso(10),
        cod_amount_khr: 50000,
        delivery_fee_khr: 6200,
        expected_courier_fee_khr: 500,
        actual_courier_fee_khr: null,
        net_payout_khr: 49500,
        payout_date: null,
        review_status: 'LINKED',
        reconciliation_status: 'UNRECONCILED',
        variance_reason: null,
        created_by: USER_ID,
        shipping_providers: { name_en: 'J&T Express', name_km: 'J&T Express' },
        sales: {
          id: SALE_STUCK_ID,
          invoice_number: 'INV-2026-0501',
          status: 'COD',
          delivery_status: 'IN_TRANSIT',
          seller_id: USER_ID,
        },
      },
      {
        id: 'sh-2',
        awb_number: 'J01438165916',
        sale_id: SALE_OTHER_STAFF_ID,
        recipient_name_waybill: 'Nita',
        ship_date: daysAgoIso(4).slice(0, 10),
        created_at: daysAgoIso(4),
        updated_at: daysAgoIso(4),
        cod_amount_khr: 44000,
        delivery_fee_khr: 6200,
        expected_courier_fee_khr: 500,
        actual_courier_fee_khr: 500,
        net_payout_khr: 43500,
        payout_date: daysAgoIso(1).slice(0, 10),
        review_status: 'LINKED',
        reconciliation_status: 'SETTLED',
        variance_reason: null,
        created_by: OTHER_USER_ID,
        shipping_providers: { name_en: 'J&T Express', name_km: 'J&T Express' },
        sales: {
          id: SALE_OTHER_STAFF_ID,
          invoice_number: 'INV-2026-0502',
          status: 'PAID',
          delivery_status: 'COLLECTED',
          seller_id: OTHER_USER_ID,
          paid_usd: 10.61,
          written_off_at: null,
          written_off_usd: 0,
          amount_collected_at: daysAgoIso(1),
        },
      },
      ...(state.includeWriteOffCase
        ? [
            {
              id: 'sh-3-writeoff',
              awb_number: 'J01438165917',
              sale_id: '55555555-3333-4333-8333-555555555553',
              payout_batch_id: 'batch-2',
              recipient_name_waybill: 'WriteOff Cust',
              ship_date: daysAgoIso(3).slice(0, 10),
              created_at: daysAgoIso(3),
              updated_at: daysAgoIso(1),
              cod_amount_khr: 50000,
              delivery_fee_khr: 6200,
              expected_courier_fee_khr: 500,
              actual_courier_fee_khr: 500,
              net_payout_khr: 49500,
              reported_net_paid_khr: 0,
              shortage_amount_khr: 0,
              courier_fx_rate: 4100,
              retailpro_fx_rate_snapshot: 4100,
              payout_date: daysAgoIso(1).slice(0, 10),
              review_status: 'LINKED',
              reconciliation_status: 'SETTLED',
              variance_reason: 'COD_MISMATCH',
              created_by: OTHER_USER_ID,
              shipping_providers: { name_en: 'J&T Express', name_km: 'J&T Express' },
              sales: {
                id: '55555555-3333-4333-8333-555555555553',
                invoice_number: 'INV-2026-0503',
                status: 'COMPLETED',
                delivery_status: 'DELIVERED',
                seller_id: OTHER_USER_ID,
                paid_usd: 0,
                written_off_at: daysAgoIso(1),
                written_off_usd: 12.2,
                amount_collected_at: null,
              },
            },
          ]
        : []),
    ];
    return { data: rows, error: null };
  }

  if (table === 'courier_payout_batches') {
    if (state.courierSchemaMissing) {
      return {
        data: null,
        error: {
          code: 'PGRST205',
          message: "Could not find the table 'public.courier_payout_batches' in the schema cache",
        },
      };
    }
    return {
      data: [
        {
          id: 'batch-1',
          total_net_payout_khr: 43500,
          total_settled_usd: 10.61,
          total_shipments: 1,
          payout_date: daysAgoIso(1).slice(0, 10),
        },
      ],
      error: null,
    };
  }

  if (table === 'sales') {
    const sellerFilter = filters.find((f) => f.op === 'eq' && f.col === 'seller_id')?.val;
    const isCodOnlyQuery = filters.some((f) => f.op === 'eq' && f.col === 'status' && f.val === 'COD');
    let rows = [
      {
        id: SALE_STUCK_ID,
        invoice_number: 'INV-2026-0501',
        status: 'COD',
        delivery_status: 'IN_TRANSIT',
        customer_name_snapshot: 'Sok Dara',
        courier_name: 'J&T Express',
        seller_id: USER_ID,
        seller_name_snapshot: 'Cashier One',
        total_usd: 12.2,
        paid_usd: 0,
        outstanding_usd: 12.2,
        total_khr: 50000,
        failed_at: null,
        updated_at: daysAgoIso(10),
        created_at: daysAgoIso(10),
      },
      {
        id: SALE_OTHER_STAFF_ID,
        invoice_number: 'INV-2026-0502',
        status: 'PAID',
        delivery_status: 'COLLECTED',
        customer_name_snapshot: 'Nita',
        courier_name: 'J&T Express',
        seller_id: OTHER_USER_ID,
        seller_name_snapshot: 'Cashier Two',
        total_usd: 10.73,
        paid_usd: 10.73,
        outstanding_usd: 0,
        total_khr: 44000,
        failed_at: null,
        updated_at: daysAgoIso(4),
        created_at: daysAgoIso(4),
      },
    ];
    if (isCodOnlyQuery) {
      rows = rows.filter((r) => r.status === 'COD');
    }
    if (sellerFilter) {
      rows = rows.filter((r) => r.seller_id === sellerFilter);
    }
    return { data: rows, error: null };
  }

  if (table === 'user_profiles') {
    return {
      data: [
        { id: USER_ID, full_name_en: 'Cashier One', full_name_km: 'បេឡា ១', email: 'c1@retailpro.kh' },
        { id: OTHER_USER_ID, full_name_en: 'Cashier Two', full_name_km: 'បេឡា ២', email: 'c2@retailpro.kh' },
      ],
      error: null,
    };
  }

  return { data: [], error: null };
}

vi.mock('@/src/lib/supabase/server', () => ({
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
  }),
}));

vi.mock('@/src/modules/auth/server-guard', async () => {
  const { AppError } = await import('@/src/lib/errors/app-error');
  return {
    requireAuthAndPermission:
      (requiredPermission?: string | string[]) =>
      (req: Record<string, unknown>, _res: unknown, next: (err?: unknown) => void) => {
        const authHeader = String(
          ((req.headers as Record<string, unknown>)?.authorization as string) ?? '',
        );
        if (!authHeader.startsWith('Bearer ')) {
          next(new AppError('AUTH_UNAUTHORIZED'));
          return;
        }
        if (requiredPermission) {
          const allowed = Array.isArray(requiredPermission)
            ? requiredPermission.some((p) => state.rolePermissions.includes(p))
            : state.rolePermissions.includes(requiredPermission);
          if (!allowed) {
            next(new AppError('AUTH_FORBIDDEN'));
            return;
          }
        }
        req.auth = {
          userId: USER_ID,
          sessionId: 'sess-1',
          profile: {
            id: USER_ID,
            email: 'manager@retailpro.kh',
            fullNameEn: 'Manager',
            fullNameKm: 'អ្នកគ្រប់គ្រង',
            roleId: ROLE_ID,
            roleKey: 'manager',
            roleNameEn: 'Manager',
            roleNameKm: 'អ្នកគ្រប់គ្រង',
            status: 'ACTIVE',
            preferredLocale: 'km',
            preferredTheme: 'light',
          },
          effectivePermissions: state.rolePermissions,
        };
        next();
      },
  };
});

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
  state.rolePermissions = ['dashboard.view', 'pos.access', 'cod.waybill.manage', 'reports.view'];
  state.courierSchemaMissing = false;
  state.includeWriteOffCase = false;
  state.savedLayout = null;
});

describe('RetailPro Phase 4 — Dashboard Courier/COD Analytics & Layout API', () => {
  it('returns Courier/COD KPIs and overdue alerts when permitted and applies stuckDays + staffId filters', async () => {
    const res = await fetch(`${baseUrl}/api/dashboard/analytics?stuckDays=7`, {
      headers: { Authorization: 'Bearer valid-token', 'x-locale': 'km' },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      permissions: { canCourierCod: boolean };
      courierCod: {
        schemaPending: boolean;
        kpis: {
          totalShipments: number;
          openCodReceivableKhr: number;
          settledNetPayoutKhr: number;
          payoutBatchCount: number;
          stuckCodCount: number;
        };
        alerts: {
          thresholdDays: number;
          stuckInTransitCount: number;
          totalAlertCount: number;
          items: Array<{ awbNumber: string | null; invoiceNumber: string | null }>;
        };
      };
    };

    expect(json.ok).toBe(true);
    expect(json.permissions.canCourierCod).toBe(true);
    expect(json.courierCod.schemaPending).toBe(false);
    expect(json.courierCod.kpis).toMatchObject({
      totalShipments: 2,
      openCodReceivableKhr: 50000,
      settledNetPayoutKhr: 43500,
      payoutBatchCount: 1,
      stuckCodCount: 1,
    });
    expect(json.courierCod.alerts.thresholdDays).toBe(7);
    expect(json.courierCod.alerts.stuckInTransitCount).toBe(1);
    expect(json.courierCod.alerts.items[0]).toMatchObject({
      invoiceNumber: 'INV-2026-0501',
      awbNumber: 'J01438165915',
    });

    // Raising stuckDays to 30 clears the 10-day stuck alert
    const res30 = await fetch(`${baseUrl}/api/dashboard/analytics?stuckDays=30`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    const json30 = (await res30.json()) as typeof json;
    expect(json30.courierCod.alerts.totalAlertCount).toBe(0);

    // Invalid stuckDays rejected cleanly
    const badRes = await fetch(`${baseUrl}/api/dashboard/analytics?stuckDays=-5`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    expect(badRes.status).toBe(400);

    // Staff filter scopes shipments to that seller (settled shipment belongs to OTHER_USER_ID)
    const staffRes = await fetch(`${baseUrl}/api/dashboard/analytics?staffId=${USER_ID}`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    const staffJson = (await staffRes.json()) as typeof json;
    expect(staffJson.courierCod.kpis.totalShipments).toBe(1);
    expect(staffJson.courierCod.kpis.settledNetPayoutKhr).toBe(0);
  });

  it('masks courierCod with null when user lacks pos.access, cod.waybill.manage, and reports.view', async () => {
    state.rolePermissions = ['dashboard.view'];
    const res = await fetch(`${baseUrl}/api/dashboard/analytics`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      permissions: { canCourierCod: boolean };
      courierCod: unknown;
    };
    expect(json.permissions.canCourierCod).toBe(false);
    expect(json.courierCod).toBeNull();
  });

  it('degrades gracefully with schemaPending=true if courier tables are not yet applied in Supabase', async () => {
    state.courierSchemaMissing = true;
    const res = await fetch(`${baseUrl}/api/dashboard/analytics?stuckDays=7`, {
      headers: { Authorization: 'Bearer valid-token' },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      courierCod: {
        schemaPending: boolean;
        kpis: { totalShipments: number; stuckCodCount: number };
        alerts: { stuckInTransitCount: number };
      };
    };
    expect(json.courierCod.schemaPending).toBe(true);
    expect(json.courierCod.kpis.totalShipments).toBe(0);
    // Stuck COD order from sales is still surfaced!
    expect(json.courierCod.kpis.stuckCodCount).toBe(1);
    expect(json.courierCod.alerts.stuckInTransitCount).toBe(1);
  });

  it('accepts kpi_courier_cod and alerts_courier_cod when saving dashboard layout', async () => {
    const putRes = await fetch(`${baseUrl}/api/dashboard/layout`, {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer valid-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        scopeType: 'USER',
        widgets: [
          { id: 'kpi_courier_cod', visible: true, order: 0, cols: 3 },
          { id: 'alerts_courier_cod', visible: true, order: 1, cols: 3 },
        ],
      }),
    });
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as {
      ok: boolean;
      widgets: Array<{ id: string }>;
    };
    expect(putJson.ok).toBe(true);
    expect(putJson.widgets.some((w) => w.id === 'kpi_courier_cod')).toBe(true);
    expect(putJson.widgets.some((w) => w.id === 'alerts_courier_cod')).toBe(true);
  });

  it('excludes written-off COD amounts from settledNetPayoutKhr while reporting writtenOffCount and writtenOffUsd', async () => {
    state.includeWriteOffCase = true;
    const res = await fetch(`${baseUrl}/api/dashboard/analytics?stuckDays=7`, {
      headers: { Authorization: 'Bearer valid-token', 'x-locale': 'en' },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      courierCod: {
        kpis: {
          totalShipments: number;
          settledNetPayoutKhr: number;
          settledShipmentCount: number;
          writtenOffCount: number;
          writtenOffUsd: number;
        };
      };
    };
    expect(json.ok).toBe(true);
    expect(json.courierCod.kpis).toMatchObject({
      totalShipments: 3,
      settledNetPayoutKhr: 43500,
      settledShipmentCount: 1,
      writtenOffCount: 1,
      writtenOffUsd: 12.2,
    });
  });

  it('omits businessSummary and financial decisionInsights on GET /api/dashboard/analytics when user lacks reports.view', async () => {
    state.rolePermissions = ['dashboard.view', 'pos.access'];
    const res = await fetch(`${baseUrl}/api/dashboard/analytics`, {
      headers: { Authorization: 'Bearer valid-token', 'x-locale': 'en' },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      permissions: { canSales: boolean; canFinance: boolean };
      kpis: { netProfitUsd: number | null; cogsUsd: number | null };
      comparison: { netProfitDeltaUsd: number | null; grossMarginPct: number | null } | null;
      businessSummary: unknown;
      decisionInsights: unknown[];
    };
    expect(json.ok).toBe(true);
    expect(json.permissions.canSales).toBe(true);
    expect(json.permissions.canFinance).toBe(false);
    expect(json.kpis.netProfitUsd).toBeNull();
    expect(json.kpis.cogsUsd).toBeNull();
    expect(json.businessSummary).toBeNull();
    expect(json.decisionInsights).toEqual([]);
    if (json.comparison) {
      expect(json.comparison.netProfitDeltaUsd).toBeNull();
      expect(json.comparison.grossMarginPct).toBeNull();
    }
  });
});
