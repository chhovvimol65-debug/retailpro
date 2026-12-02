import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
const SALE_ID = '55555555-5555-4555-8555-555555555555';
const CASH_SESSION_ID = '88888888-8888-4888-8888-888888888888';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';

interface MockDbState {
  sessionRow: { id: string; revoked_at: string | null; last_active_at: string | null } | null;
  cashSessionRow: { id: string; status: string; opened_by: string } | null;
  roleKey: string;
  rolePermissions: string[];
  overrides: Array<{ permissionKey: string; effect: 'ALLOW' | 'DENY' }>;
  existingIdempotentSale: Record<string, unknown> | null;
  roleDiscountLimit: {
    allow_wholesale_price: boolean;
    allow_credit_sale: boolean;
    max_discount_pct: number;
    max_discount_usd: number;
  } | null;
  variantPriceUsd: number;
  rpcResults: Array<{ fn: string; data: unknown; error: { code?: string; message?: string; details?: string } | null }>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  sessionLastActiveUpdates: number;
  simulateShippingJoinMissing: boolean;
  profileLookups: number;
  getUserCalls: number;
}

const mockState: MockDbState = {
  sessionRow: {
    id: '66666666-6666-4666-8666-666666666666',
    revoked_at: null,
    last_active_at: new Date().toISOString(),
  },
  cashSessionRow: {
    id: CASH_SESSION_ID,
    status: 'OPEN',
    opened_by: USER_ID,
  },
  roleKey: 'cashier',
  rolePermissions: ['pos.access', 'pos.discount'],
  overrides: [],
  existingIdempotentSale: null,
  roleDiscountLimit: {
    allow_wholesale_price: true,
    allow_credit_sale: false,
    max_discount_pct: 10,
    max_discount_usd: 20,
  },
  variantPriceUsd: 25,
  rpcResults: [],
  rpcCalls: [],
  sessionLastActiveUpdates: 0,
  simulateShippingJoinMissing: false,
  profileLookups: 0,
  getUserCalls: 0,
};

function makeFakeJwt(sessionId = 'sess-123'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: sessionId })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const filters: Record<string, unknown> = {};
  let isUpdate = false;
  let headCount = false;

  let selectCols = '';
  const resolveResult = (singleMode: boolean) => {
    if (table === 'user_sessions' && isUpdate) {
      mockState.sessionLastActiveUpdates += 1;
      if (filters.revoked_at === null) {
        mockState.sessionRow = mockState.sessionRow
          ? { ...mockState.sessionRow, revoked_at: new Date().toISOString() }
          : null;
        return { data: mockState.sessionRow ? [mockState.sessionRow] : [], error: null };
      }
      return { data: null, error: null };
    }
    if (table === 'user_sessions') {
      return { data: mockState.sessionRow, error: null };
    }
    if (table === 'user_profiles') {
      mockState.profileLookups += 1;
      return {
        data: {
          id: USER_ID,
          username: 'cashier_test',
          email: 'cashier@retailpro.test',
          full_name_en: 'Test Cashier',
          full_name_km: 'អ្នកគិតលុយ',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: {
            role_key: mockState.roleKey,
            name_en: 'Cashier',
            name_km: 'អ្នកគិតលុយ',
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
      return {
        data: mockState.overrides.map((o) => ({
          effect: o.effect,
          permissions: { permission_key: o.permissionKey },
        })),
        error: null,
      };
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
          id: 1,
          store_name_en: 'RetailPro',
          store_name_km: 'រីថេលប្រូ',
          exchange_rate_usd_to_khr: 4100,
          default_locale: 'km',
          default_currency: 'USD',
          functional_currency: 'USD',
          default_theme: 'light',
          brand_primary_hex: '#0F766E',
          receipt_paper_width_mm: 80,
        },
        error: null,
      };
    }
    if (table === 'products') {
      return {
        data: [
          {
            id: '77777777-7777-4777-8777-777777777777',
            sku: 'PROD-TEST-01',
            barcode: null,
            name_en: 'Cotton T-Shirt',
            name_km: 'អាវយឺតកប្បាស',
            description_en: null,
            description_km: null,
            category_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            brand_id: null,
            retail_price_usd: mockState.variantPriceUsd,
            retail_price_khr: mockState.variantPriceUsd * 4100,
            wholesale_price_usd: 20,
            wholesale_price_khr: 82000,
            weight_kg: null,
            length_cm: null,
            width_cm: null,
            height_cm: null,
            volume_cm3: null,
            default_location_id: null,
            is_active: true,
            categories: { name_en: 'Shirts', name_km: 'អាវ' },
            brands: null,
            product_variants: [
              {
                id: VARIANT_ID,
                sku: 'SKU-TEST-01',
                is_active: true,
                min_stock_pcs: 1,
                color_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                size_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                image_url: null,
                current_wac_usd: 12,
                location_override_id: null,
                colors: { code: 'BLK', name_en: 'Black', name_km: 'ខ្មៅ', hex_code: '#000000' },
                sizes: { code: 'M', name_en: 'M', name_km: 'M' },
              },
            ],
          },
        ],
        count: 1,
        error: null,
      };
    }
    if (table === 'inventory_balances') {
      return { data: [{ variant_id: VARIANT_ID, quantity_pcs: 8 }], error: null };
    }
    if (table === 'customers' || table === 'shipping_providers' || table === 'cash_registers' || table === 'pos_held_carts') {
      return { data: [], error: null };
    }
    if (table === 'roles') {
      return {
        data: [{ id: ROLE_ID, role_key: mockState.roleKey, name_en: 'Cashier', name_km: 'អ្នកគិតលុយ' }],
        error: null,
      };
    }
    if (table === 'pos_user_preferences') {
      return { data: null, error: null };
    }
    if (table === 'sales') {
      if (mockState.simulateShippingJoinMissing && selectCols.includes('shipping_providers')) {
        return {
          data: null,
          error: {
            code: 'PGRST200',
            message: "Could not find a relationship between 'sales' and 'shipping_providers' in the schema cache",
          },
        };
      }
      if (filters.idempotency_key) {
        return { data: mockState.existingIdempotentSale, error: null };
      }
      return {
        data: {
          id: SALE_ID,
          invoice_number: 'INV-2026-00001',
          total_usd: mockState.variantPriceUsd,
          status: 'COMPLETED',
          sale_items: [],
          sale_payments: [],
        },
        error: null,
      };
    }
    if (table === 'role_discount_limits') {
      if (!singleMode) {
        return {
          data: mockState.roleDiscountLimit ? [{ role_id: ROLE_ID, ...mockState.roleDiscountLimit }] : [],
          error: null,
        };
      }
      return { data: mockState.roleDiscountLimit, error: null };
    }
    if (table === 'cash_sessions') {
      if (!singleMode && !filters.id) {
        return {
          data: mockState.cashSessionRow
            ? [
                {
                  ...mockState.cashSessionRow,
                  session_number: 'CS-2026-0001',
                  register_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
                  cash_registers: { code: 'REG-01', name_en: 'Main', name_km: 'កណ្តាល' },
                  opener: { email: 'cashier@retailpro.test' },
                  opened_at: new Date().toISOString(),
                  opening_usd: 50,
                  opening_khr: 0,
                  cash_in_usd: 0,
                  cash_in_khr: 0,
                  cash_out_usd: 0,
                  cash_out_khr: 0,
                },
              ]
            : [],
          error: null,
        };
      }
      if (filters.id && mockState.cashSessionRow && filters.id !== mockState.cashSessionRow.id) {
        return { data: null, error: null };
      }
      return { data: mockState.cashSessionRow, error: null };
    }
    if (table === 'product_variants') {
      return {
        data: [
          {
            id: VARIANT_ID,
            sku: 'SKU-TEST-01',
            is_active: true,
            current_wac_usd: 12,
            products: {
              id: '77777777-7777-4777-8777-777777777777',
              is_active: true,
              retail_price_usd: mockState.variantPriceUsd,
              retail_price_khr: mockState.variantPriceUsd * 4100,
              wholesale_price_usd: 20,
              wholesale_price_khr: 82000,
            },
          },
        ],
        error: null,
      };
    }
    if (table === 'audit_logs') {
      return { data: null, error: null };
    }
    return headCount ? { count: 0, data: null, error: null } : { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (cols?: string, opts?: { count?: string; head?: boolean }) => {
      selectCols = cols ?? '';
      if (opts?.head) headCount = true;
      return chain;
    },
    insert: () => chain,
    update: () => {
      isUpdate = true;
      return chain;
    },
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return chain;
    },
    is: (col: string, val: unknown) => {
      filters[col] = val;
      return chain;
    },
    in: () => chain,
    order: () => chain,
    range: () => chain,
    limit: () => chain,
    maybeSingle: async () => resolveResult(true),
    single: async () => resolveResult(true),
    then: (resolve: (val: unknown) => void, reject?: (err: unknown) => void) =>
      Promise.resolve(resolveResult(false)).then(resolve, reject),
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
      getUser: async () => {
        mockState.getUserCalls += 1;
        return {
          data: { user: { id: USER_ID } },
          error: null,
        };
      },
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      const next = mockState.rpcResults.shift();
      if (next && next.fn === fn) {
        return { data: next.data, error: next.error };
      }
      if (fn === 'generate_next_document_number') {
        return { data: 'INV-2026-00099', error: null };
      }
      return { data: SALE_ID, error: null };
    },
  }),
}));

import crypto from 'node:crypto';
import { createApp } from '@/server';
import { invalidateAuthCache, setAuthCacheEnabledForTest } from '@/src/modules/auth/server-guard';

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
  mockState.sessionRow = {
    id: '66666666-6666-4666-8666-666666666666',
    revoked_at: null,
    last_active_at: new Date().toISOString(),
  };
  mockState.cashSessionRow = {
    id: CASH_SESSION_ID,
    status: 'OPEN',
    opened_by: USER_ID,
  };
  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['pos.access', 'pos.discount'];
  mockState.overrides = [];
  mockState.existingIdempotentSale = null;
  mockState.roleDiscountLimit = {
    allow_wholesale_price: true,
    allow_credit_sale: false,
    max_discount_pct: 10,
    max_discount_usd: 20,
  };
  mockState.variantPriceUsd = 25;
  mockState.rpcResults = [];
  mockState.rpcCalls = [];
  mockState.sessionLastActiveUpdates = 0;
  mockState.simulateShippingJoinMissing = false;
  mockState.profileLookups = 0;
  mockState.getUserCalls = 0;
  setAuthCacheEnabledForTest(null);
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Phase 5 & Auth Guard — Financial Invariants & Session Hardening', () => {
  it('computes checkout totals authoritatively from DB prices and passes p_invoice_number: null to SQL RPC', async () => {
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-0001',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        // Even if an attacker tries sending fake price fields, schema strips/ignores them
        items: [{ variantId: VARIANT_ID, quantityPcs: 2, unitPriceUsd: 0.01 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });

    expect(res.status).toBe(201);
    expect(mockState.rpcCalls).toHaveLength(1);
    expect(mockState.rpcCalls[0]?.fn).toBe('confirm_pos_checkout');
    expect(mockState.rpcCalls[0]?.args.p_invoice_number).toBeNull();
    expect(mockState.rpcCalls[0]?.args.p_subtotal_usd).toBe(50);
    expect(mockState.rpcCalls[0]?.args.p_total_usd).toBe(50);
  });

  it('rejects walk-in credit sales before calling RPC (no invoice sequence wasted)', async () => {
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-0002',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 10 }],
      }),
    });

    expect(res.status).toBe(400);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.error.code).toBe('WALK_IN_CREDIT_FORBIDDEN');
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('enforces role discount cap before calling RPC', async () => {
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-0003',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'PERCENTAGE',
        discountValue: 25,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 37.5 }],
      }),
    });

    expect(res.status).toBe(403);
    const json = (await res.json()) as { ok: boolean; error: { code: string } };
    expect(json.error.code).toBe('DISCOUNT_LIMIT_EXCEEDED');
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('returns idempotent replay without executing confirm_pos_checkout RPC', async () => {
    mockState.existingIdempotentSale = {
      id: SALE_ID,
      invoice_number: 'INV-2026-00001',
      total_usd: 50,
      status: 'COMPLETED',
    };
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-replay',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; idempotentReplay?: boolean };
    expect(json.ok).toBe(true);
    expect(json.idempotentReplay).toBe(true);
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('falls back to generate_next_document_number only if DB still rejects NULL invoice_number (pre-0007)', async () => {
    mockState.rpcResults.push({
      fn: 'confirm_pos_checkout',
      data: null,
      error: {
        code: '23502',
        message: 'null value in column "invoice_number" of relation "sales" violates not-null constraint',
      },
    });
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-fallback',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });

    expect(res.status).toBe(201);
    expect(mockState.rpcCalls.map((c) => c.fn)).toEqual([
      'confirm_pos_checkout',
      'generate_next_document_number',
      'confirm_pos_checkout',
    ]);
    expect(mockState.rpcCalls[0]?.args.p_invoice_number).toBeNull();
    expect(mockState.rpcCalls[2]?.args.p_invoice_number).toBe('INV-2026-00099');
  });

  it('denies wholesale pricing for cashier when no role_discount_limits row exists (Point 5)', async () => {
    mockState.roleDiscountLimit = null;
    const token = makeFakeJwt();
    const res = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-wholesale-default-deny',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'WHOLESALE',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 1 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 20 }],
      }),
    });

    expect(res.status).toBe(403);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe('AUTH_FORBIDDEN');
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('requires an open cashSessionId for CASH checkout, allows BANK_TRANSFER without one, and blocks other users sessions (Point 6)', async () => {
    const token = makeFakeJwt();

    // 1. CASH without cashSessionId -> 400 VALIDATION_FAILED
    const missingSessRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-no-session',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });
    expect(missingSessRes.status).toBe(400);
    const missingJson = (await missingSessRes.json()) as { error: { code: string } };
    expect(missingJson.error.code).toBe('VALIDATION_FAILED');
    expect(mockState.rpcCalls).toHaveLength(0);

    // 2. BANK_TRANSFER without cashSessionId -> 201 OK
    const bankRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-bank-no-session',
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'BANK_TRANSFER', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });
    expect(bankRes.status).toBe(201);
    expect(mockState.rpcCalls).toHaveLength(1);
    expect(mockState.rpcCalls[0]?.args.p_cash_session_id).toBeNull();

    // 3. Another user's open cash session -> 403 AUTH_FORBIDDEN before RPC
    mockState.cashSessionRow = {
      id: CASH_SESSION_ID,
      status: 'OPEN',
      opened_by: OTHER_USER_ID,
    };
    const stolenSessRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-other-session',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 2 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 50 }],
      }),
    });
    expect(stolenSessRes.status).toBe(403);
    const stolenJson = (await stolenSessRes.json()) as { error: { code: string } };
    expect(stolenJson.error.code).toBe('AUTH_FORBIDDEN');
    expect(mockState.rpcCalls).toHaveLength(1);
  });

  it('rejects unregistered and revoked sessions immediately and throttles last_active_at updates', async () => {
    const token = makeFakeJwt();

    // Unregistered session must be blocked on normal routes
    mockState.sessionRow = null;
    const unregRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(unregRes.status).toBe(401);
    const unregJson = (await unregRes.json()) as { error: { code: string } };
    expect(unregJson.error.code).toBe('AUTH_SESSION_REVOKED');

    // Active session within 5 minutes should NOT trigger last_active_at write
    mockState.sessionRow = {
      id: '66666666-6666-4666-8666-666666666666',
      revoked_at: null,
      last_active_at: new Date().toISOString(),
    };
    const okRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(okRes.status).toBe(200);
    expect(mockState.sessionLastActiveUpdates).toBe(0);

    // Revoking the session must take effect immediately even while identity is cached
    mockState.sessionRow = {
      id: '66666666-6666-4666-8666-666666666666',
      revoked_at: new Date().toISOString(),
      last_active_at: new Date().toISOString(),
    };
    const revokedRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(revokedRes.status).toBe(401);
    const revokedJson = (await revokedRes.json()) as { error: { code: string } };
    expect(revokedJson.error.code).toBe('AUTH_SESSION_REVOKED');

    // Stale last_active_at (>5 min old) triggers a throttled update
    mockState.sessionRow = {
      id: '66666666-6666-4666-8666-666666666666',
      revoked_at: null,
      last_active_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    };
    const staleRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(staleRes.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(mockState.sessionLastActiveUpdates).toBe(1);
  });

  it('falls back cleanly when shipping_providers relationship is absent (pre-0013) and maps 23503 location_id cleanly', async () => {
    mockState.simulateShippingJoinMissing = true;
    const token = makeFakeJwt();

    const fallbackRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-pre0013-fallback',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 1 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 25 }],
      }),
    });
    expect(fallbackRes.status).toBe(201);
    const fallbackJson = (await fallbackRes.json()) as {
      ok: boolean;
      sale: { invoice_number: string } | null;
    };
    expect(fallbackJson.ok).toBe(true);
    expect(fallbackJson.sale?.invoice_number).toBe('INV-2026-00001');

    mockState.simulateShippingJoinMissing = false;
    mockState.rpcResults.push({
      fn: 'confirm_pos_checkout',
      data: null,
      error: {
        code: '23503',
        message: 'insert or update on table "inventory_balances" violates foreign key constraint "inventory_balances_location_id_fkey"',
        details: 'Key (location_id)=(aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa) is not present in table "warehouse_locations".',
      },
    });
    const fkRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        idempotencyKey: 'checkout-key-fk-location',
        cashSessionId: CASH_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 1 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 25 }],
      }),
    });
    expect(fkRes.status).toBe(400);
    const fkJson = (await fkRes.json()) as { error: { code: string; message: string } };
    expect(fkJson.error.code).toBe('VALIDATION_FAILED');
    expect(fkJson.error.message).toContain('0015_fix_pos_checkout_location_lookup.sql');
  });

  it('serves consolidated GET /api/pos/bootstrap in a single request and enforces pos.access', async () => {
    const token = makeFakeJwt();
    const okRes = await fetch(`${baseUrl}/api/pos/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(okRes.status).toBe(200);
    const json = (await okRes.json()) as {
      ok: boolean;
      phase5SchemaReady: boolean;
      products: Array<{ id: string; totalAvailablePcs: number }>;
      customers: unknown[];
      couriers: unknown[];
      registers: unknown[];
      sessions: unknown[];
      heldCarts: unknown[];
      limits: unknown[];
      preference: { layoutMode: string };
      settings: { exchangeRateUsdToKhr: number } | null;
    };
    expect(json.ok).toBe(true);
    expect(json.phase5SchemaReady).toBe(true);
    expect(json.products).toHaveLength(1);
    expect(json.products[0]?.totalAvailablePcs).toBe(8);
    expect(json.sessions).toHaveLength(1);
    expect(json.limits).toHaveLength(1);
    expect(json.settings?.exchangeRateUsdToKhr).toBe(4100);

    mockState.rolePermissions = [];
    const deniedRes = await fetch(`${baseUrl}/api/pos/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deniedRes.status).toBe(403);
  });

  it('verifies HS256 JWT locally without calling getUser, caches auth context for 15s, and invalidates immediately on revoke-current', async () => {
    const prevSecret = process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_JWT_SECRET = 'unit-test-jwt-secret-key-at-least-32-chars';
    setAuthCacheEnabledForTest(true);

    try {
      const signHs256 = (payloadObj: Record<string, unknown>, secret = process.env.SUPABASE_JWT_SECRET!) => {
        const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
        const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
        const sig = crypto
          .createHmac('sha256', secret)
          .update(`${header}.${payload}`)
          .digest('base64url');
        return `${header}.${payload}.${sig}`;
      };

      const validToken = signHs256({
        sub: USER_ID,
        session_id: 'sess-local-jwt',
        exp: Math.floor(Date.now() / 1000) + 300,
      });

      const firstRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      expect(firstRes.status).toBe(200);
      expect(mockState.getUserCalls).toBe(0);
      expect(mockState.profileLookups).toBe(1);

      // Second request hits 15s cache: 0 getUser calls, 0 additional user_profiles queries
      const cachedRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      expect(cachedRes.status).toBe(200);
      expect(mockState.getUserCalls).toBe(0);
      expect(mockState.profileLookups).toBe(1);

      // Revoking current session immediately clears the 15s cache
      const logoutRes = await fetch(`${baseUrl}/api/auth/sessions/revoke-current`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${validToken}` },
      });
      expect(logoutRes.status).toBe(200);

      const postLogoutRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${validToken}` },
      });
      expect(postLogoutRes.status).toBe(401);

      // Expired and tampered tokens are rejected locally without calling getUser
      const expiredToken = signHs256({
        sub: USER_ID,
        session_id: 'sess-expired',
        exp: Math.floor(Date.now() / 1000) - 60,
      });
      const expiredRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${expiredToken}` },
      });
      expect(expiredRes.status).toBe(401);

      const tamperedToken = signHs256(
        {
          sub: USER_ID,
          session_id: 'sess-tampered',
          exp: Math.floor(Date.now() / 1000) + 300,
        },
        'wrong-secret-key',
      );
      const tamperedRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${tamperedToken}` },
      });
      expect(tamperedRes.status).toBe(401);
      expect(mockState.getUserCalls).toBe(0);
    } finally {
      setAuthCacheEnabledForTest(null);
      if (prevSecret === undefined) {
        delete process.env.SUPABASE_JWT_SECRET;
      } else {
        process.env.SUPABASE_JWT_SECRET = prevSecret;
      }
    }
  });
});
