import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from '@/src/lib/errors/app-error';
import { DEFAULT_ROLE_PERMISSIONS } from '@/src/lib/permissions/rbac';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const CASHIER_ID = '22222222-2222-4222-8222-222222222222';
const ROLE_ID = '44444444-4444-4444-8444-444444444444';
const JTE_ID = '77777777-7777-4777-8777-777777777777';

interface MockState {
  actorId: string;
  roleKey: string;
  rolePermissions: readonly string[];
  simulateMissingEnum0034: boolean;
  sales: Array<Record<string, unknown>>;
  shipments: Array<Record<string, unknown>>;
  notifications: Array<Record<string, unknown>>;
  providers: Array<Record<string, unknown>>;
}

const mockState: MockState = {
  actorId: ADMIN_ID,
  roleKey: 'admin',
  rolePermissions: DEFAULT_ROLE_PERMISSIONS.admin,
  simulateMissingEnum0034: false,
  sales: [],
  shipments: [],
  notifications: [],
  providers: [],
};

function makeQuery(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let upsertPayload: Record<string, unknown> | Array<Record<string, unknown>> | null = null;
  let upsertOpts: { onConflict?: string; ignoreDuplicates?: boolean } | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let singleMode: 'none' | 'maybe' | 'single' = 'none';
  let rangeBounds: [number, number] | null = null;
  let limitVal: number | null = null;

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === 'warehouses') {
      return [{ id: 'aaaa1111-1111-4111-8111-111111111111', code: 'WH-MAIN' }];
    }
    if (table === 'system_settings') {
      return [
        {
          id: 1,
          exchange_rate_usd_to_khr: 4100,
          fx_rate_usd_to_khr: 4100,
          default_currency: 'USD',
          default_locale: 'km',
          cod_delivered_unpaid_overdue_days: 7,
          cod_in_transit_overdue_days: 7,
        },
      ];
    }
    if (table === 'sales') {
      return mockState.sales.map((s) => ({
        ...s,
        shipping_providers:
          mockState.providers.find((p) => p.id === s.shipping_provider_id) ?? null,
      }));
    }
    if (table === 'courier_shipments') {
      return mockState.shipments.map((sh) => ({
        ...sh,
        shipping_providers:
          mockState.providers.find((p) => p.id === sh.shipping_provider_id) ?? null,
      }));
    }
    if (table === 'notifications') return mockState.notifications;
    if (
      table === 'inventory_balances' ||
      table === 'expenses' ||
      table === 'purchase_orders' ||
      table === 'stock_adjustments' ||
      table === 'customers' ||
      table === 'notification_preferences'
    ) {
      return [];
    }
    return [];
  };

  const execute = async () => {
    if (table === 'notifications' && upsertPayload) {
      const items = Array.isArray(upsertPayload) ? upsertPayload : [upsertPayload];
      const inserted: Array<Record<string, unknown>> = [];

      for (const item of items) {
        if (
          mockState.simulateMissingEnum0034 &&
          item.notification_type === 'COD_STUCK_SUMMARY'
        ) {
          return {
            data: null,
            error: {
              code: '22P02',
              message: 'invalid input value for enum notification_type: "COD_STUCK_SUMMARY"',
            },
          };
        }

        const dedupeKey = item.dedupe_key ? String(item.dedupe_key) : null;
        const exists =
          dedupeKey !== null &&
          mockState.notifications.some((n) => n.dedupe_key === dedupeKey);

        if (exists && upsertOpts?.ignoreDuplicates) {
          continue;
        }
        const row: Record<string, unknown> = {
          id: `00000000-0000-4000-8000-${String(mockState.notifications.length + 1).padStart(12, '0')}`,
          created_at: new Date().toISOString(),
          is_read: false,
          is_archived: false,
          retry_count: 0,
          last_error: null,
          ...item,
        };
        mockState.notifications.push(row);
        inserted.push(row);
      }

      if (singleMode === 'maybe') {
        return { data: inserted[0] ?? null, error: null };
      }
      if (singleMode === 'single') {
        return inserted[0]
          ? { data: inserted[0], error: null }
          : { data: null, error: { code: 'PGRST116' } };
      }
      return { data: inserted, error: null };
    }

    if (table === 'notifications' && updatePayload) {
      const updated: Array<Record<string, unknown>> = [];
      for (const n of mockState.notifications) {
        if (filters.every((fn) => fn(n))) {
          Object.assign(n, updatePayload);
          updated.push(n);
        }
      }
      return { data: updated, error: null };
    }

    let rows = getRows().filter((r) => filters.every((fn) => fn(r)));
    if (rangeBounds) rows = rows.slice(rangeBounds[0], rangeBounds[1] + 1);
    if (limitVal !== null) rows = rows.slice(0, limitVal);
    if (singleMode === 'maybe') return { data: rows[0] ?? null, error: null };
    if (singleMode === 'single') {
      return rows[0]
        ? { data: rows[0], error: null }
        : { data: null, error: { code: 'PGRST116' } };
    }
    return { data: rows, count: rows.length, error: null };
  };

  const builder: Record<string, unknown> = {
    select: () => builder,
    upsert: (
      payload: Record<string, unknown> | Array<Record<string, unknown>>,
      opts?: { onConflict?: string; ignoreDuplicates?: boolean },
    ) => {
      upsertPayload = payload;
      upsertOpts = opts ?? null;
      return builder;
    },
    update: (payload: Record<string, unknown>) => {
      updatePayload = payload;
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
    not: (col: string, op: string, val: unknown) => {
      if (op === 'is' && val === null) {
        filters.push((r) => r[col] !== null && r[col] !== undefined);
      }
      return builder;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (r[col] ?? null) === val);
      return builder;
    },
    gt: (col: string, val: unknown) => {
      filters.push((r) => Number(r[col] ?? 0) > Number(val));
      return builder;
    },
    order: () => builder,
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
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
  }),
  createServerAdminSupabaseClient: vi.fn(() => ({
    from: (table: string) => makeQuery(table),
    rpc: vi.fn(async () => ({ data: null, error: null })),
  })),
}));

vi.mock('@/src/modules/auth/server-guard', () => ({
  extractBearerToken: (req: { headers?: Record<string, string | undefined> }) => {
    const header = req.headers?.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    const token = header.slice('Bearer '.length).trim();
    return token.length > 0 ? token : null;
  },
  isAdminMfaEnforced: () => false,
  assertAal2IfEnforced: () => undefined,
  getJwksVerificationStatus: async () => ({
    jwtSecretConfigured: true,
    jwksVerified: true,
  }),
  requireAuthAndPermission:
    (required?: string | readonly string[]) =>
    async (
      req: { headers: Record<string, string | undefined>; auth?: unknown },
      _res: unknown,
      next: (err?: unknown) => void,
    ) => {
      const authHeader = req.headers.authorization;
      if (
        !authHeader ||
        (authHeader !== 'Bearer admin-jwt' && authHeader !== 'Bearer user-jwt')
      ) {
        next(new AppError('AUTH_UNAUTHORIZED'));
        return;
      }
      if (required) {
        const perms = Array.isArray(required) ? required : [required];
        const ok = perms.some((p) => mockState.rolePermissions.includes(p));
        if (!ok) {
          next(new AppError('AUTH_FORBIDDEN'));
          return;
        }
      }
      req.auth = {
        userId: mockState.actorId,
        authSessionId: 'sess-1',
        aal: 'aal2',
        profile: {
          id: mockState.actorId,
          roleId: ROLE_ID,
          roleKey: mockState.roleKey,
          username: mockState.roleKey,
          email: `${mockState.roleKey}@retailpro.test`,
          isActive: true,
        },
        effectivePermissions: mockState.rolePermissions,
      };
      next();
    },
}));

describe('Task 8: /api/cron/stuck-cod-summary & sync-alerts integration', () => {
  let server: Server;
  let baseUrl = '';
  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    const { createApp } = await import('@/src/server-app');
    const app = createApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    mockState.actorId = ADMIN_ID;
    mockState.roleKey = 'admin';
    mockState.rolePermissions = DEFAULT_ROLE_PERMISSIONS.admin;
    mockState.simulateMissingEnum0034 = false;
    mockState.notifications = [];
    mockState.providers = [
      { id: JTE_ID, code: 'JTE', name_en: 'J&T Express', name_km: 'J&T Express' },
    ];
    mockState.sales = [
      {
        id: '55555555-5555-4555-8555-555555555501',
        invoice_number: 'INV-STUCK-01',
        status: 'COD',
        delivery_status: 'FAILED',
        outstanding_usd: 25.5,
        total_khr: 104550,
        fx_rate_snapshot: 4100,
        failed_at: daysAgo(9),
        updated_at: daysAgo(9),
        created_at: daysAgo(10),
        written_off_at: null,
        shipping_provider_id: JTE_ID,
        customer_name_snapshot: 'Test Customer',
      },
    ];
    mockState.shipments = [
      {
        id: '10000000-0000-4000-8000-000000000001',
        sale_id: '55555555-5555-4555-8555-555555555501',
        awb_number: 'J8550001',
        reconciliation_status: 'UNRECONCILED',
        review_status: 'LINKED',
        ship_date: daysAgo(10).slice(0, 10),
        cod_amount_khr: 104550,
        cod_amount_usd: 25.5,
        shipping_provider_id: JTE_ID,
      },
    ];

    delete process.env.CRON_SECRET;
    delete process.env.NOTIFICATION_EMAIL_WEBHOOK_URL;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete process.env.CRON_SECRET;
    delete process.env.NOTIFICATION_EMAIL_WEBHOOK_URL;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;
  });

  it('rejects unauthenticated, wrong CRON_SECRET, and non-admin requests (fail-closed)', async () => {
    process.env.CRON_SECRET = 'super-cron-secret-value';

    const unauthRes = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`);
    expect(unauthRes.status).toBe(401);

    const wrongSecretRes = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer wrong-secret' },
    });
    expect(wrongSecretRes.status).toBe(401);

    mockState.actorId = CASHIER_ID;
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = DEFAULT_ROLE_PERMISSIONS.cashier;
    const nonAdminRes = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer user-jwt' },
    });
    expect(nonAdminRes.status).toBe(403);

    mockState.actorId = ADMIN_ID;
    mockState.roleKey = 'admin';
    mockState.rolePermissions = DEFAULT_ROLE_PERMISSIONS.admin;
    const adminRes = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer admin-jwt' },
    });
    expect(adminRes.status).toBe(200);
  });

  it('authenticates via CRON_SECRET, creates 1 daily notification, dispatches external channels once, and deduplicates repeat runs', async () => {
    process.env.CRON_SECRET = 'super-cron-secret-value';
    process.env.NOTIFICATION_EMAIL_WEBHOOK_URL = 'https://hooks.example.test/email';
    process.env.TELEGRAM_BOT_TOKEN = '123456:TEST_TOKEN';
    process.env.TELEGRAM_CHAT_ID = '-100999888';

    const outboundCalls: Array<{ url: string; body: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith(baseUrl)) {
        return originalFetch(input, init);
      }
      outboundCalls.push({ url, body: String(init?.body ?? '') });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    const res1 = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer super-cron-secret-value' },
    });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      ok: boolean;
      skipped: boolean;
      notificationCreated: boolean;
      deliveryStatus: string;
      externalDelivery: { emailWebhook: string; telegram: string };
      summary: { totalCount: number; failedCount: number; totalAtRiskUsd: number };
    };

    expect(body1.ok).toBe(true);
    expect(body1.skipped).toBe(false);
    expect(body1.notificationCreated).toBe(true);
    expect(body1.deliveryStatus).toBe('SENT');
    expect(body1.externalDelivery).toEqual({ emailWebhook: 'sent', telegram: 'sent' });
    expect(body1.summary.totalCount).toBe(1);
    expect(body1.summary.failedCount).toBe(1);
    expect(body1.summary.totalAtRiskUsd).toBe(25.5);
    expect(mockState.notifications).toHaveLength(1);
    expect(mockState.notifications[0]?.notification_type).toBe('COD_STUCK_SUMMARY');
    expect(outboundCalls).toHaveLength(2);

    // Repeat run on the same ICT date must not duplicate notification or re-dispatch external alerts
    const res2 = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer super-cron-secret-value' },
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { notificationCreated: boolean; skipped: boolean };
    expect(body2.skipped).toBe(false);
    expect(body2.notificationCreated).toBe(false);
    expect(mockState.notifications).toHaveLength(1);
    expect(outboundCalls).toHaveLength(2);
  });

  it('skips creating notifications when 0 stuck CODs exist and falls back to SALES if 0034 enum is not applied yet', async () => {
    process.env.CRON_SECRET = 'super-cron-secret-value';

    mockState.simulateMissingEnum0034 = true;
    const fallbackRes = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer super-cron-secret-value' },
    });
    expect(fallbackRes.status).toBe(200);
    expect(mockState.notifications).toHaveLength(1);
    expect(mockState.notifications[0]?.notification_type).toBe('SALES');

    mockState.notifications = [];
    mockState.sales = [];
    const emptyRes = await originalFetch(`${baseUrl}/api/cron/stuck-cod-summary`, {
      headers: { Authorization: 'Bearer super-cron-secret-value' },
    });
    expect(emptyRes.status).toBe(200);
    const emptyBody = (await emptyRes.json()) as {
      skipped: boolean;
      notificationCreated: boolean;
      summary: { totalCount: number };
    };
    expect(emptyBody.skipped).toBe(true);
    expect(emptyBody.notificationCreated).toBe(false);
    expect(emptyBody.summary.totalCount).toBe(0);
    expect(mockState.notifications).toHaveLength(0);
  });

  it('includes daily stuck-COD summary when admin triggers POST /api/notifications/sync-alerts', async () => {
    const res = await originalFetch(`${baseUrl}/api/notifications/sync-alerts`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer admin-jwt',
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      syncedCount: number;
      checkedCount: number;
      stuckCodSummary: { totalCount: number; totalAtRiskUsd: number };
    };
    expect(body.ok).toBe(true);
    expect(body.checkedCount).toBe(1);
    expect(body.syncedCount).toBe(1);
    expect(body.stuckCodSummary.totalCount).toBe(1);
    expect(mockState.notifications).toHaveLength(1);
    expect(mockState.notifications[0]?.notification_type).toBe('COD_STUCK_SUMMARY');
  });
});
