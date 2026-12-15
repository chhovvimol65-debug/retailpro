import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const VARIANT_A = '11111111-aaaa-4111-8111-111111111111';
const VARIANT_B = '99999999-bbbb-4999-8999-999999999999';
const SALE_ID = '55555555-5555-4555-8555-555555555555';
const CASH_SESSION_ID = '88888888-8888-4888-8888-888888888888';

interface MockState {
  isActive: boolean;
  roleKey: string;
  rolePermissions: string[];
  salesOrFilters: string[];
  storageDownloadBytes: Buffer;
  storageRemovedPaths: string[];
  fileMetadataInserts: Array<Record<string, unknown>>;
  fileMetadataById: Record<string, Record<string, unknown>>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  signInPasswordShouldFail: boolean;
}

const mockState: MockState = {
  isActive: true,
  roleKey: 'cashier',
  rolePermissions: ['pos.access', 'products.edit'],
  salesOrFilters: [],
  storageDownloadBytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
  storageRemovedPaths: [],
  fileMetadataInserts: [],
  fileMetadataById: {},
  rpcCalls: [],
  signInPasswordShouldFail: true,
};

function makeFakeJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: 'sess-p3' })).toString(
    'base64url',
  );
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const filters: Record<string, unknown> = {};
  let insertedRow: Record<string, unknown> | null = null;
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
      if (filters.username === 'targetuser' || !filters.username) {
        return {
          data: {
            id: USER_ID,
            username: 'targetuser',
            email: 'target@retailpro.test',
            full_name_en: 'Target Staff',
            full_name_km: 'បុគ្គលិក',
            phone: null,
            role_id: ROLE_ID,
            is_active: mockState.isActive,
            preferred_locale: 'km',
            preferred_theme: 'light',
            roles: {
              role_key: mockState.roleKey,
              name_en: 'Staff',
              name_km: 'បុគ្គលិក',
            },
          },
          error: null,
        };
      }
      return { data: null, error: null };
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
      return { data: { exchange_rate_usd_to_khr: 4100 }, error: null };
    }
    if (table === 'role_discount_limits') {
      return {
        data: {
          allow_wholesale_price: false,
          allow_credit_sale: false,
          max_discount_pct: 0,
          max_discount_usd: 0,
        },
        error: null,
      };
    }
    if (table === 'cash_sessions') {
      return {
        data: { id: CASH_SESSION_ID, status: 'OPEN', opened_by: USER_ID },
        error: null,
      };
    }
    if (table === 'product_variants') {
      return {
        data: [
          {
            id: VARIANT_A,
            sku: 'SKU-A',
            is_active: true,
            current_wac_usd: 10,
            products: {
              id: 'aaaaaaaa-1111-4111-8111-111111111111',
              is_active: true,
              retail_price_usd: 20,
              retail_price_khr: 82000,
              wholesale_price_usd: 15,
              wholesale_price_khr: 61500,
            },
          },
          {
            id: VARIANT_B,
            sku: 'SKU-B',
            is_active: true,
            current_wac_usd: 14,
            products: {
              id: 'bbbbbbbb-2222-4222-8222-222222222222',
              is_active: true,
              retail_price_usd: 30,
              retail_price_khr: 123000,
              wholesale_price_usd: 22,
              wholesale_price_khr: 90200,
            },
          },
        ],
        error: null,
      };
    }
    if (table === 'sales') {
      if (filters.idempotency_key) {
        return { data: null, error: null };
      }
      const sampleSale = {
        id: SALE_ID,
        invoice_number: 'INV-2025-00042',
        customer_name_snapshot: 'Walk-in Customer',
        customer_phone_snapshot: null,
        total_usd: 50,
        status: 'COMPLETED',
        sale_items: [
          {
            id: 'si-1',
            variant_id: VARIANT_A,
            sku_snapshot: 'SKU-A',
            quantity_pcs: 1,
            unit_price_usd_snapshot: 20,
            cost_wac_usd_snapshot: 10,
            line_total_usd: 20,
          },
        ],
        sale_payments: [],
      };
      if (filters.id) {
        return { data: sampleSale, error: null };
      }
      return { data: [sampleSale], error: null };
    }
    if (table === 'file_storage_settings') {
      return {
        data: {
          id: 1,
          private_bucket_name: 'retailpro-private',
          allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
          max_file_size_bytes: 5_242_880,
          upload_permission: 'products.edit',
          view_permission: 'products.view',
          download_permission: 'reports.export',
          signed_url_ttl_seconds: 300,
        },
        error: null,
      };
    }
    if (table === 'file_metadata') {
      if (insertedRow) {
        return {
          data: { id: '77777777-7777-4777-8777-777777777777', ...insertedRow },
          error: null,
        };
      }
      if (typeof filters.id === 'string' && mockState.fileMetadataById[filters.id]) {
        return { data: mockState.fileMetadataById[filters.id], error: null };
      }
      return { data: null, error: null };
    }
    if (table === 'audit_logs') {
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
      insertedRow = payload;
      if (table === 'file_metadata') {
        mockState.fileMetadataInserts.push(payload);
      }
      return chain;
    },
    update: () => chain,
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return chain;
    },
    in: () => chain,
    is: () => chain,
    or: (expr: string) => {
      if (table === 'sales') {
        mockState.salesOrFilters.push(expr);
      }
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
      signInWithPassword: async () => {
        if (mockState.signInPasswordShouldFail) {
          return {
            data: { session: null },
            error: { status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' },
          };
        }
        return {
          data: {
            session: {
              access_token: 'mock-access-token',
              refresh_token: 'mock-refresh-token',
            },
          },
          error: null,
        };
      },
    },
  }),
  createServerAdminSupabaseClient: () => ({
    auth: {
      admin: {
        listUsers: async () => ({
          data: { users: [] },
          error: null,
        }),
        getUserById: async () => ({
          data: { user: { id: USER_ID, email: 'target@retailpro.test' } },
          error: null,
        }),
      },
    },
    storage: {
      listBuckets: async () => ({ data: [{ name: 'retailpro-private' }], error: null }),
      createBucket: async () => ({ data: null, error: null }),
      from: () => ({
        upload: async () => ({ data: null, error: null }),
        createSignedUploadUrl: async (path: string) => ({
          data: {
            signedUrl: `https://example.supabase.co/storage/v1/upload/sign/retailpro-private/${path}?token=abc`,
            token: 'signed-upload-token',
            path,
          },
          error: null,
        }),
        download: async () => ({
          data: new Blob([new Uint8Array(mockState.storageDownloadBytes)]),
          error: null,
        }),
        createSignedUrl: async (path: string, expiresIn: number) => ({
          data: {
            signedUrl: `https://example.supabase.co/storage/v1/object/sign/retailpro-private/${path}?expires=${expiresIn}`,
          },
          error: null,
        }),
        remove: async (paths: string[]) => {
          mockState.storageRemovedPaths.push(...paths);
          return { data: null, error: null };
        },
      }),
    },
    from: (table: string) => createQueryChain(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      if (fn === 'check_rate_limit_atomic' || fn === 'get_rate_limit_status') {
        return { data: null, error: { message: 'function not found' } };
      }
      return { data: SALE_ID, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import { resetRateLimitStore } from '@/src/lib/http/rate-limit';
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
  resetRateLimitStore();
  mockState.isActive = true;
  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['pos.access', 'products.edit'];
  mockState.salesOrFilters = [];
  mockState.storageDownloadBytes = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00,
  ]);
  mockState.storageRemovedPaths = [];
  mockState.fileMetadataInserts = [];
  mockState.fileMetadataById = {};
  mockState.rpcCalls = [];
  mockState.signInPasswordShouldFail = true;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Security Hardening Phase 3 — Points 7, 8, 9, 10 Integration', () => {
  it('enforces per-username lockout after 8 failed logins regardless of spoofed IP headers, and clears on success (Point 7)', async () => {
    for (let i = 0; i < 8; i += 1) {
      const res = await fetch(`${baseUrl}/api/auth/login-with-username`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': `203.0.113.${i + 10}`,
        },
        body: JSON.stringify({ username: 'targetuser', password: 'WrongPassword1' }),
      });
      expect(res.status).toBe(401);
    }

    // 9th attempt for same username -> 429 RATE_LIMITED even with a brand new IP header
    const lockedRes = await fetch(`${baseUrl}/api/auth/login-with-username`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '198.51.100.250',
      },
      body: JSON.stringify({ username: 'targetuser', password: 'WrongPassword1' }),
    });
    expect(lockedRes.status).toBe(429);
    const lockedJson = (await lockedRes.json()) as { error: { code: string } };
    expect(lockedJson.error.code).toBe('RATE_LIMITED');

    // Different username is NOT locked out
    const otherRes = await fetch(`${baseUrl}/api/auth/login-with-username`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'otherstaff', password: 'WrongPassword1' }),
    });
    expect(otherRes.status).toBe(401);

    // Clear lockout on valid login (after reset window)
    resetRateLimitStore('auth:lockout:user');
    mockState.signInPasswordShouldFail = false;
    const okRes = await fetch(`${baseUrl}/api/auth/login-with-username`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'targetuser', password: 'ValidPassword1' }),
    });
    expect(okRes.status).toBe(200);
  });

  it('issues signed upload URLs, rejects spoofed magic bytes with storage cleanup, and records valid files (Point 8)', async () => {
    const token = makeFakeJwt();

    // 1. Obtain signed upload URL for a 4.8MB PNG (would have exceeded Vercel 4.5MB JSON limit)
    const presignRes = await fetch(`${baseUrl}/api/files/signed-upload-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        originalFilename: 'receipt.png',
        mimeType: 'image/png',
        sizeBytes: 4_800_000,
        entityType: 'EXPENSE',
      }),
    });
    expect(presignRes.status).toBe(200);
    const presignJson = (await presignRes.json()) as {
      ok: boolean;
      storagePath: string;
      token: string;
      signedUrl: string;
    };
    expect(presignJson.ok).toBe(true);
    expect(presignJson.storagePath.startsWith('expense/')).toBe(true);
    expect(presignJson.token).toBe('signed-upload-token');

    // 2. If uploaded content is actually HTML/JS masquerading as PNG -> reject & delete from Storage
    mockState.storageDownloadBytes = Buffer.from('<script>alert(1)</script>', 'utf8');
    const spoofConfirmRes = await fetch(`${baseUrl}/api/files/confirm-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        storagePath: presignJson.storagePath,
        originalFilename: 'receipt.png',
        mimeType: 'image/png',
        entityType: 'EXPENSE',
      }),
    });
    expect(spoofConfirmRes.status).toBe(400);
    const spoofJson = (await spoofConfirmRes.json()) as { error: { code: string } };
    expect(spoofJson.error.code).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(mockState.storageRemovedPaths).toContain(presignJson.storagePath);
    expect(mockState.fileMetadataInserts).toHaveLength(0);

    // 3. Valid PNG magic bytes -> 201 and inserts file_metadata with verified size & MIME
    mockState.storageDownloadBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02,
    ]);
    const validConfirmRes = await fetch(`${baseUrl}/api/files/confirm-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        storagePath: presignJson.storagePath,
        originalFilename: 'receipt.png',
        mimeType: 'image/png',
        entityType: 'EXPENSE',
      }),
    });
    expect(validConfirmRes.status).toBe(201);
    expect(mockState.fileMetadataInserts).toHaveLength(1);
    expect(mockState.fileMetadataInserts[0]?.mime_type).toBe('image/png');
    expect(mockState.fileMetadataInserts[0]?.size_bytes).toBe(10);
  });

  it('pushes GET /api/sales search into DB .or() filter and hides cost_wac_usd_snapshot from cashier (Point 9)', async () => {
    const token = makeFakeJwt();

    const cashierRes = await fetch(`${baseUrl}/api/sales?search=INV-2025`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(cashierRes.status).toBe(200);
    expect(mockState.salesOrFilters).toHaveLength(1);
    expect(mockState.salesOrFilters[0]).toContain('invoice_number.ilike.%INV-2025%');

    const cashierJson = (await cashierRes.json()) as {
      sales: Array<{ sale_items: Array<Record<string, unknown>> }>;
    };
    expect(cashierJson.sales[0]?.sale_items[0]?.unit_price_usd_snapshot).toBe(20);
    expect('cost_wac_usd_snapshot' in (cashierJson.sales[0]?.sale_items[0] ?? {})).toBe(false);

    // Single sale GET also strips cost_wac_usd_snapshot for cashier
    const singleCashierRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(singleCashierRes.status).toBe(200);
    const singleCashierJson = (await singleCashierRes.json()) as {
      sale: { sale_items: Array<Record<string, unknown>> };
    };
    expect('cost_wac_usd_snapshot' in (singleCashierJson.sale.sale_items[0] ?? {})).toBe(false);

    // Manager with reports.view DOES receive cost_wac_usd_snapshot
    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'reports.view'];

    const managerRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(managerRes.status).toBe(200);
    const managerJson = (await managerRes.json()) as {
      sale: { sale_items: Array<Record<string, unknown>> };
    };
    expect(managerJson.sale.sale_items[0]?.cost_wac_usd_snapshot).toBe(10);
  });

  it('sorts checkout p_items deterministically by variantId before calling confirm_pos_checkout RPC (Point 10)', async () => {
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'deadlock-sort-key-001',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        // Intentionally sent out of UUID order: VARIANT_B then VARIANT_A
        items: [
          { variantId: VARIANT_B, quantityPcs: 1 },
          { variantId: VARIANT_A, quantityPcs: 1 },
        ],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });

    expect(res.status).toBe(201);
    expect(mockState.rpcCalls).toHaveLength(1);
    const sentItems = mockState.rpcCalls[0]?.args.p_items as Array<{
      variantId: string;
      unitPriceUsd: number;
    }>;
    expect(sentItems.map((it) => it.variantId)).toEqual([VARIANT_A, VARIANT_B]);
    expect(sentItems.map((it) => it.unitPriceUsd)).toEqual([20, 30]);
  });

  it('requires settings.manage on /api/health/details and roles.manage on /api/rbac/evaluate, and reflects role/active changes immediately without cache (Points 13 & 15)', async () => {
    const token = makeFakeJwt();

    // Cashier without settings.manage / roles.manage gets 403 AUTH_FORBIDDEN
    const forbiddenDetails = await fetch(`${baseUrl}/api/health/details`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(forbiddenDetails.status).toBe(403);
    const forbiddenDetailsJson = (await forbiddenDetails.json()) as { error: { code: string } };
    expect(forbiddenDetailsJson.error.code).toBe('AUTH_FORBIDDEN');

    const forbiddenEval = await fetch(`${baseUrl}/api/rbac/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ roleKey: 'cashier', permissionKey: 'sales.void', userOverride: 'INHERIT' }),
    });
    expect(forbiddenEval.status).toBe(403);
    const forbiddenEvalJson = (await forbiddenEval.json()) as { error: { code: string } };
    expect(forbiddenEvalJson.error.code).toBe('AUTH_FORBIDDEN');

    // Grant permissions WITHOUT calling invalidateAuthCache() -> takes effect immediately
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage', 'roles.manage'];

    const okDetails = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(okDetails.status).toBe(200);

    const okEval = await fetch(`${baseUrl}/api/rbac/evaluate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ roleKey: 'cashier', permissionKey: 'sales.void', userOverride: 'INHERIT' }),
    });
    expect(okEval.status).toBe(200);
    const okEvalJson = (await okEval.json()) as { ok: boolean; result: { allowed: boolean } };
    expect(okEvalJson.ok).toBe(true);
    expect(okEvalJson.result.allowed).toBe(false);

    // Deactivate user WITHOUT calling invalidateAuthCache() -> immediately rejected with 401
    mockState.isActive = false;
    const deactivatedRes = await fetch(`${baseUrl}/api/health/details?refresh=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deactivatedRes.status).toBe(401);
  });

  it('adds Deprecation and successor Link headers on legacy POST /api/files/upload while validating magic bytes (Point 8)', async () => {
    const token = makeFakeJwt();
    const validPngBase64 = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]).toString('base64');

    const res = await fetch(`${baseUrl}/api/files/upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        originalFilename: 'logo.png',
        mimeType: 'image/png',
        base64Content: validPngBase64,
        entityType: 'PRODUCT',
      }),
    });

    expect(res.status).toBe(201);
    expect(res.headers.get('deprecation')).toBe('true');
    expect(res.headers.get('link')).toContain('/api/files/signed-upload-url');
  });

  it('authorizes COURIER_WAYBILL private storage upload/confirm/signed-url via COD/POS permissions and blocks unauthorized viewers', async () => {
    const token = makeFakeJwt();
    const waybillFileId = '77777777-7777-4777-8777-777777777777';

    // 1. Cashier with ONLY pos.access (lacks products.edit) CAN presign & confirm COURIER_WAYBILL upload
    mockState.rolePermissions = ['pos.access'];
    const presignRes = await fetch(`${baseUrl}/api/files/signed-upload-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        originalFilename: 'waybill-photo.png',
        mimeType: 'image/png',
        sizeBytes: 240_000,
        entityType: 'COURIER_WAYBILL',
      }),
    });
    expect(presignRes.status).toBe(200);
    const presignJson = (await presignRes.json()) as { storagePath: string };
    expect(presignJson.storagePath.startsWith('courier_waybill/')).toBe(true);

    mockState.storageDownloadBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02,
    ]);
    const confirmRes = await fetch(`${baseUrl}/api/files/confirm-upload`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        storagePath: presignJson.storagePath,
        originalFilename: 'waybill-photo.png',
        mimeType: 'image/png',
        entityType: 'COURIER_WAYBILL',
      }),
    });
    expect(confirmRes.status).toBe(201);
    expect(mockState.fileMetadataInserts[0]?.entity_type).toBe('COURIER_WAYBILL');

    // Store row for signed-url read checks
    mockState.fileMetadataById[waybillFileId] = {
      id: waybillFileId,
      bucket_name: 'retailpro-private',
      storage_path: presignJson.storagePath,
      entity_type: 'COURIER_WAYBILL',
      deleted_at: null,
    };

    // 2. Role with cod.received.confirm (without products.view) CAN obtain signed download URL
    mockState.rolePermissions = ['cod.received.confirm'];
    const signedOkRes = await fetch(`${baseUrl}/api/files/${waybillFileId}/signed-url`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(signedOkRes.status).toBe(200);
    const signedOkJson = (await signedOkRes.json()) as { ok: boolean; signedUrl: string };
    expect(signedOkJson.ok).toBe(true);
    expect(signedOkJson.signedUrl).toContain(presignJson.storagePath);

    // 3. Role lacking COD/POS/Reports/products.view permissions gets 403 AUTH_FORBIDDEN
    mockState.rolePermissions = ['inventory.view'];
    const deniedUploadRes = await fetch(`${baseUrl}/api/files/signed-upload-url`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        originalFilename: 'waybill-photo.png',
        mimeType: 'image/png',
        sizeBytes: 120_000,
        entityType: 'COURIER_WAYBILL',
      }),
    });
    expect(deniedUploadRes.status).toBe(403);

    const deniedReadRes = await fetch(`${baseUrl}/api/files/${waybillFileId}/signed-url`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deniedReadRes.status).toBe(403);
  });
});
