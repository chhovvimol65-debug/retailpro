import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';

const mockState = vi.hoisted(() => ({
  userId: '11111111-1111-4111-8111-111111111111',
  roleKey: 'admin',
  rolePermissions: ['settings.manage', 'reports.view'] as string[],
  courierShipments: [] as Array<Record<string, unknown>>,
  mutationAttemptCount: 0,
}));

function createQueryBuilder(table: string) {
  const filters: Array<(row: Record<string, unknown>) => boolean> = [];
  let rangeBounds: [number, number] | null = null;
  let wantExactCount = false;

  const getRows = (): Array<Record<string, unknown>> => {
    if (table === 'courier_shipments') {
      return mockState.courierShipments;
    }
    return [];
  };

  const execute = async () => {
    const filtered = getRows().filter((r) => filters.every((fn) => fn(r)));
    const totalCount = filtered.length;
    const rows = rangeBounds ? filtered.slice(rangeBounds[0], rangeBounds[1] + 1) : filtered;
    return {
      data: rows,
      count: wantExactCount ? totalCount : undefined,
      error: null,
    };
  };

  const builder: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string }) => {
      if (opts?.count === 'exact') wantExactCount = true;
      return builder;
    },
    insert: () => {
      mockState.mutationAttemptCount += 1;
      return builder;
    },
    update: () => {
      mockState.mutationAttemptCount += 1;
      return builder;
    },
    delete: () => {
      mockState.mutationAttemptCount += 1;
      return builder;
    },
    eq: (col: string, val: unknown) => {
      filters.push((r) => r[col] === val);
      return builder;
    },
    is: (col: string, val: unknown) => {
      filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
      return builder;
    },
    order: () => builder,
    range: (from: number, to: number) => {
      rangeBounds = [from, to];
      return builder;
    },
    then: (resolve: (value: unknown) => void, reject?: (err: unknown) => void) =>
      execute().then(resolve, reject),
  };
  return builder;
}

vi.mock('@/src/lib/supabase/server', () => ({
  getServerSupabaseConfigStatus: () => ({
    urlConfigured: true,
    anonKeyConfigured: true,
    serviceRoleConfigured: true,
    missingServerVars: [],
  }),
  createServerSupabaseClient: () => ({}),
  createServerAnonSupabaseClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: mockState.userId, email: 'admin@retailpro.local' } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => {
      if (table === 'user_profiles') {
        const profileData = {
          id: mockState.userId,
          email: 'admin@retailpro.local',
          username: 'admin',
          full_name_en: 'Admin',
          full_name_km: 'អ្នកគ្រប់គ្រង',
          is_active: true,
          auth_epoch: 1,
          last_active_at: new Date().toISOString(),
          preferred_language: 'en',
          preferred_currency: 'USD',
          roles: {
            role_key: mockState.roleKey,
            role_permissions: mockState.rolePermissions.map((k) => ({
              permissions: { permission_key: k },
            })),
          },
          user_permission_overrides: [],
        };
        const b: Record<string, unknown> = {
          select: () => b,
          update: () => b,
          eq: () => b,
          is: () => b,
          limit: () => b,
          single: async () => ({ data: profileData, error: null }),
          maybeSingle: async () => ({ data: profileData, error: null }),
          then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
        };
        return b;
      }
      if (table === 'user_sessions') {
        const b: Record<string, unknown> = {
          select: () => b,
          update: () => b,
          eq: () => b,
          is: () => b,
          maybeSingle: async () => ({
            data: { id: 'sess-1', revoked_at: null, is_revoked: false },
            error: null,
          }),
          then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null }),
        };
        return b;
      }
      return createQueryBuilder(table);
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

let server: Server;
let baseUrl = '';

function makeFakeJwt(): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub: mockState.userId, session_id: 's1' })).toString('base64url');
  return `${h}.${p}.sig`;
}

describe('GET /api/admin/legacy-standalone-waybills (Read-Only Legacy Standalone Waybills Report)', () => {
  beforeAll(async () => {
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 3000;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(() => {
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage', 'reports.view'];
    mockState.courierShipments = [];
    mockState.mutationAttemptCount = 0;
    invalidateAuthCache();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects cashier (pos.access) and reports-only user (reports.view) with 403', async () => {
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access'];
    invalidateAuthCache();

    const cashierRes = await fetch(`${baseUrl}/api/admin/legacy-standalone-waybills`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(cashierRes.status).toBe(403);

    mockState.roleKey = 'viewer';
    mockState.rolePermissions = ['reports.view'];
    invalidateAuthCache();

    const viewerRes = await fetch(`${baseUrl}/api/admin/legacy-standalone-waybills`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(viewerRes.status).toBe(403);
  });

  it('allows settings.manage and cod.variance.approve and handles empty dataset cleanly', async () => {
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['cod.variance.approve'];
    invalidateAuthCache();

    const res = await fetch(`${baseUrl}/api/admin/legacy-standalone-waybills`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      readOnly: boolean;
      totalCount: number;
      waybills: unknown[];
      pagination: { totalPages: number };
    };
    expect(body.ok).toBe(true);
    expect(body.readOnly).toBe(true);
    expect(body.totalCount).toBe(0);
    expect(body.waybills).toEqual([]);
    expect(body.pagination.totalPages).toBe(1);
    expect(mockState.mutationAttemptCount).toBe(0);
  });

  it('lists only sale_id IS NULL rows with pagination, computed ageHours/ageDays, and suggestedNextAction', async () => {
    const now = Date.now();
    const recentCreatedAt = new Date(now - 5 * 3_600_000).toISOString(); // 5 hours old
    const staleCreatedAt = new Date(now - 20 * 86_400_000).toISOString(); // 20 days old
    const rejectedRecentAt = new Date(now - 2 * 86_400_000).toISOString(); // 2 days old, REJECTED

    mockState.courierShipments = [
      {
        id: 'wb-recent',
        awb_number: 'J01111111111',
        shipping_provider_id: 'sp-jte',
        sale_id: null,
        recipient_name_waybill: 'Sophea',
        recipient_phone_waybill: '012333444',
        cod_amount_khr: 102500,
        ship_date: '2026-12-18',
        review_status: 'LINKED',
        reconciliation_status: 'UNRECONCILED',
        created_at: recentCreatedAt,
        shipping_providers: { id: 'sp-jte', code: 'JTE', name_en: 'J&T Express', name_km: 'J&T' },
      },
      {
        id: 'wb-stale',
        awb_number: 'J01222222222',
        shipping_provider_id: 'sp-vet',
        sale_id: null,
        recipient_name_waybill: 'Dara',
        recipient_phone_waybill: '015999888',
        cod_amount_khr: 82000,
        ship_date: '2026-11-28',
        review_status: 'DRAFT_AI',
        reconciliation_status: 'UNRECONCILED',
        created_at: staleCreatedAt,
        shipping_providers: { id: 'sp-vet', code: 'VET', name_en: 'Vireak Buntham (VET)', name_km: 'វីរៈប៊ុនថាំ' },
      },
      {
        id: 'wb-rejected',
        awb_number: 'J01333333333',
        shipping_provider_id: 'sp-jte',
        sale_id: null,
        recipient_name_waybill: 'Nita',
        recipient_phone_waybill: '099111222',
        cod_amount_khr: 41000,
        ship_date: '2026-12-17',
        review_status: 'REJECTED',
        reconciliation_status: 'UNRECONCILED',
        created_at: rejectedRecentAt,
        shipping_providers: { id: 'sp-jte', code: 'JTE', name_en: 'J&T Express', name_km: 'J&T' },
      },
      {
        id: 'wb-linked-sale',
        awb_number: 'J01444444444',
        shipping_provider_id: 'sp-jte',
        sale_id: 'sale-123',
        recipient_name_waybill: 'Should Exclude',
        recipient_phone_waybill: '011000111',
        cod_amount_khr: 50000,
        ship_date: '2026-12-18',
        review_status: 'APPROVED',
        reconciliation_status: 'UNRECONCILED',
        created_at: recentCreatedAt,
        shipping_providers: { id: 'sp-jte', code: 'JTE', name_en: 'J&T Express', name_km: 'J&T' },
      },
    ];

    const page1Res = await fetch(`${baseUrl}/api/admin/legacy-standalone-waybills?page=1&pageSize=2`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      ok: boolean;
      readOnly: boolean;
      page: number;
      pageSize: number;
      totalCount: number;
      pagination: { totalPages: number };
      waybills: Array<{
        id: string;
        providerCode: string;
        ageHours: number;
        ageDays: number;
        suggestedNextAction: string;
      }>;
    };

    expect(page1.ok).toBe(true);
    expect(page1.readOnly).toBe(true);
    expect(page1.totalCount).toBe(3);
    expect(page1.pagination.totalPages).toBe(2);
    expect(page1.waybills).toHaveLength(2);
    expect(page1.waybills[0]?.id).toBe('wb-recent');
    expect(page1.waybills[0]?.ageHours).toBeGreaterThanOrEqual(4);
    expect(page1.waybills[0]?.ageDays).toBe(0);
    expect(page1.waybills[0]?.suggestedNextAction).toBe('LINK_TO_COD_INVOICE');

    expect(page1.waybills[1]?.id).toBe('wb-stale');
    expect(page1.waybills[1]?.providerCode).toBe('VET');
    expect(page1.waybills[1]?.ageDays).toBeGreaterThanOrEqual(19);
    expect(page1.waybills[1]?.suggestedNextAction).toBe('REJECT');

    const page2Res = await fetch(`${baseUrl}/api/admin/legacy-standalone-waybills?page=2&pageSize=2`, {
      headers: { Authorization: `Bearer ${makeFakeJwt()}` },
    });
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as {
      waybills: Array<{ id: string; suggestedNextAction: string }>;
    };
    expect(page2.waybills).toHaveLength(1);
    expect(page2.waybills[0]?.id).toBe('wb-rejected');
    expect(page2.waybills[0]?.suggestedNextAction).toBe('REJECT');
    expect(mockState.mutationAttemptCount).toBe(0);
  });
});
