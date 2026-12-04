import crypto from 'node:crypto';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const CASHIER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const LOCATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
const PRODUCT_ID = '77777777-7777-4777-8777-777777777777';
const SALE_ID = '55555555-5555-4555-8555-555555555555';
const MY_OPEN_SESSION_ID = '88888888-8888-4888-8888-888888888881';
const MY_CLOSED_SESSION_ID = '88888888-8888-4888-8888-888888888882';
const OTHER_OPEN_SESSION_ID = '88888888-8888-4888-8888-888888888883';
const OTHER_CLOSED_SESSION_ID = '88888888-8888-4888-8888-888888888884';

interface MockState {
  sessionRow: { id: string; revoked_at: string | null; last_active_at: string | null } | null;
  roleKey: string;
  rolePermissions: string[];
  profileLookups: number;
  recordedProductSelects: string[];
  recordedCashSessionEqFilters: Array<Record<string, unknown>>;
}

const mockState: MockState = {
  sessionRow: {
    id: '66666666-6666-4666-8666-666666666666',
    revoked_at: null,
    last_active_at: new Date().toISOString(),
  },
  roleKey: 'cashier',
  rolePermissions: ['dashboard.view', 'products.view', 'inventory.view', 'pos.access'],
  profileLookups: 0,
  recordedProductSelects: [],
  recordedCashSessionEqFilters: [],
};

const ALL_CASH_SESSIONS = [
  {
    id: MY_OPEN_SESSION_ID,
    session_number: 'CS-2026-0001',
    register_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    status: 'OPEN',
    opened_by: CASHIER_ID,
    opened_at: '2026-12-01T08:00:00.000Z',
    opening_usd: 100,
    opening_khr: 0,
    cash_in_usd: 50,
    cash_in_khr: 0,
    cash_out_usd: 0,
    cash_out_khr: 0,
    expected_usd: 150,
    expected_khr: 0,
    actual_usd: null,
    actual_khr: null,
    difference_usd: null,
    difference_khr: null,
    closed_by: null,
    closed_at: null,
    closing_notes: null,
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    cash_registers: { code: 'REG-01', name_en: 'Main', name_km: 'កណ្តាល' },
    opener: { email: 'cashier1@retailpro.test' },
  },
  {
    id: MY_CLOSED_SESSION_ID,
    session_number: 'CS-2026-0000',
    register_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    status: 'CLOSED',
    opened_by: CASHIER_ID,
    opened_at: '2026-11-30T08:00:00.000Z',
    opening_usd: 100,
    opening_khr: 0,
    cash_in_usd: 200,
    cash_in_khr: 0,
    cash_out_usd: 10,
    cash_out_khr: 0,
    expected_usd: 290,
    expected_khr: 0,
    actual_usd: 288,
    actual_khr: 0,
    difference_usd: -2,
    difference_khr: 0,
    closed_by: CASHIER_ID,
    closed_at: '2026-11-30T18:00:00.000Z',
    closing_notes: 'Short $2',
    reviewed_by: OTHER_USER_ID,
    reviewed_at: '2026-11-30T19:00:00.000Z',
    review_notes: 'Approved variance',
    cash_registers: { code: 'REG-01', name_en: 'Main', name_km: 'កណ្តាល' },
    opener: { email: 'cashier1@retailpro.test' },
  },
  {
    id: OTHER_OPEN_SESSION_ID,
    session_number: 'CS-2026-0002',
    register_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    status: 'OPEN',
    opened_by: OTHER_USER_ID,
    opened_at: '2026-12-01T09:00:00.000Z',
    opening_usd: 500,
    opening_khr: 100000,
    cash_in_usd: 300,
    cash_in_khr: 0,
    cash_out_usd: 25,
    cash_out_khr: 0,
    expected_usd: 775,
    expected_khr: 100000,
    actual_usd: null,
    actual_khr: null,
    difference_usd: null,
    difference_khr: null,
    closed_by: null,
    closed_at: null,
    closing_notes: null,
    reviewed_by: null,
    reviewed_at: null,
    review_notes: null,
    cash_registers: { code: 'REG-02', name_en: 'Counter 2', name_km: 'បញ្ជរ ២' },
    opener: { email: 'other.staff@retailpro.test' },
  },
  {
    id: OTHER_CLOSED_SESSION_ID,
    session_number: 'CS-2026-0003',
    register_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
    status: 'CLOSED',
    opened_by: OTHER_USER_ID,
    opened_at: '2026-11-29T08:00:00.000Z',
    opening_usd: 400,
    opening_khr: 0,
    cash_in_usd: 900,
    cash_in_khr: 0,
    cash_out_usd: 50,
    cash_out_khr: 0,
    expected_usd: 1250,
    expected_khr: 0,
    actual_usd: 1200,
    actual_khr: 0,
    difference_usd: -50,
    difference_khr: 0,
    closed_by: OTHER_USER_ID,
    closed_at: '2026-11-29T18:00:00.000Z',
    closing_notes: 'Confidential manager note',
    reviewed_by: OTHER_USER_ID,
    reviewed_at: '2026-11-29T19:00:00.000Z',
    review_notes: 'Investigate shortage',
    cash_registers: { code: 'REG-02', name_en: 'Counter 2', name_km: 'បញ្ជរ ២' },
    opener: { email: 'other.staff@retailpro.test' },
  },
];

function createQueryChain(table: string) {
  const filters: Record<string, unknown> = {};
  let selectCols = '';

  const resolveResult = () => {
    if (table === 'user_sessions') {
      return { data: mockState.sessionRow, error: null };
    }
    if (table === 'user_profiles') {
      mockState.profileLookups += 1;
      return {
        data: {
          id: CASHIER_ID,
          username: 'cashier1',
          email: 'cashier1@retailpro.test',
          full_name_en: 'Cashier One',
          full_name_km: 'អ្នកគិតលុយ ១',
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
    if (table === 'products') {
      mockState.recordedProductSelects.push(selectCols);
      const includeWacCol = selectCols.includes('current_wac_usd');
      return {
        data: [
          {
            id: PRODUCT_ID,
            sku: 'PROD-SEC-01',
            barcode: null,
            name_en: 'Security Test Shirt',
            name_km: 'អាវសាកល្បង',
            description_en: null,
            description_km: null,
            category_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            brand_id: null,
            retail_price_usd: 25,
            retail_price_khr: 102500,
            wholesale_price_usd: 18,
            wholesale_price_khr: 73800,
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
                sku: 'SKU-SEC-01',
                is_active: true,
                min_stock_pcs: 2,
                color_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
                size_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
                image_url: null,
                ...(includeWacCol ? { current_wac_usd: 11.75 } : {}),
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
      const includeWac = selectCols.includes('wac_usd_snapshot');
      if (!selectCols.includes('warehouse_locations')) {
        return { data: [{ variant_id: VARIANT_ID, quantity_pcs: 15 }], error: null };
      }
      return {
        data: [
          {
            id: '12121212-1212-4121-8121-121212121212',
            variant_id: VARIANT_ID,
            warehouse_id: WAREHOUSE_ID,
            location_id: LOCATION_ID,
            stock_condition: 'AVAILABLE',
            quantity_pcs: 15,
            ...(includeWac ? { wac_usd_snapshot: 11.75 } : {}),
            updated_at: '2026-12-01T10:00:00.000Z',
            warehouse_locations: { location_code: 'R1-S1-B1' },
            product_variants: {
              sku: 'SKU-SEC-01',
              min_stock_pcs: 2,
              product_id: PRODUCT_ID,
              colors: { name_en: 'Black', name_km: 'ខ្មៅ' },
              sizes: { code: 'M' },
              products: { sku: 'PROD-SEC-01', name_en: 'Security Test Shirt', name_km: 'អាវសាកល្បង', barcode: null },
            },
          },
        ],
        error: null,
      };
    }
    if (table === 'stock_movements') {
      const includeCost = selectCols.includes('unit_cost_usd_snapshot');
      return {
        data: [
          {
            id: '23232323-2323-4232-8232-232323232323',
            variant_id: VARIANT_ID,
            stock_condition: 'AVAILABLE',
            movement_type: 'PURCHASE_RECEIPT',
            quantity_delta_pcs: 15,
            balance_after_pcs: 15,
            ...(includeCost ? { unit_cost_usd_snapshot: 11.75 } : {}),
            fx_rate_snapshot: 4100,
            reference_type: 'PURCHASE',
            reference_number: 'PO-001',
            notes: null,
            created_at: '2026-12-01T10:00:00.000Z',
            warehouse_locations: { location_code: 'R1-S1-B1' },
            product_variants: { sku: 'SKU-SEC-01', products: { name_en: 'Security Test Shirt', name_km: 'អាវសាកល្បង' } },
            user_profiles: { email: 'stock@retailpro.test' },
          },
        ],
        count: 1,
        error: null,
      };
    }
    if (table === 'stock_adjustments') {
      const includeCost = selectCols.includes('*');
      return {
        data: [
          {
            id: '34343434-3434-4343-8343-343434343434',
            adjustment_number: 'ADJ-2026-001',
            adjustment_kind: 'MANUAL_ADJUSTMENT',
            status: 'APPROVED',
            ...(includeCost ? { total_shortage_usd: 23.5, total_surplus_usd: 0 } : {}),
            notes: 'Count variance',
            requested_by: OTHER_USER_ID,
            created_at: '2026-12-01T10:00:00.000Z',
            user_profiles: { email: 'stock@retailpro.test' },
            stock_adjustment_items: [
              {
                id: '45454545-4545-4454-8454-454545454545',
                variant_id: VARIANT_ID,
                location_id: LOCATION_ID,
                stock_condition: 'AVAILABLE',
                quantity_delta_pcs: -2,
                ...(includeCost ? { unit_cost_usd_snapshot: 11.75, line_total_usd: -23.5 } : {}),
                financial_treatment: 'EXPENSE_LOSS',
                product_variants: { sku: 'SKU-SEC-01' },
                warehouse_locations: { location_code: 'R1-S1-B1' },
              },
            ],
          },
        ],
        error: null,
      };
    }
    if (table === 'cash_sessions') {
      if (filters.id) {
        const match = ALL_CASH_SESSIONS.find((s) => s.id === filters.id) ?? null;
        return { data: match, error: null };
      }
      mockState.recordedCashSessionEqFilters.push({ ...filters });
      const filtered = ALL_CASH_SESSIONS.filter((s) => {
        if (filters.opened_by && s.opened_by !== filters.opened_by) return false;
        if (filters.status && s.status !== filters.status) return false;
        return true;
      });
      return { data: filtered, error: null };
    }
    if (table === 'customers' || table === 'shipping_providers' || table === 'cash_registers' || table === 'pos_held_carts') {
      return { data: [], error: null };
    }
    if (table === 'roles') {
      return {
        data: [{ id: ROLE_ID, role_key: mockState.roleKey, name_en: mockState.roleKey, name_km: mockState.roleKey }],
        error: null,
      };
    }
    if (table === 'role_discount_limits') {
      return {
        data: filters.role_id
          ? { allow_wholesale_price: false, allow_credit_sale: false, max_discount_pct: 0, max_discount_usd: 0 }
          : [],
        error: null,
      };
    }
    if (table === 'pos_user_preferences') {
      return { data: null, error: null };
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
    if (table === 'stock_count_sessions') {
      return { count: 0, data: null, error: null };
    }
    if (table === 'product_variants') {
      return {
        data: [
          {
            id: VARIANT_ID,
            sku: 'SKU-SEC-01',
            is_active: true,
            current_wac_usd: 11.75,
            products: {
              id: PRODUCT_ID,
              is_active: true,
              retail_price_usd: 25,
              retail_price_khr: 102500,
              wholesale_price_usd: 18,
              wholesale_price_khr: 73800,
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
      return {
        data: {
          id: SALE_ID,
          invoice_number: 'INV-2026-00100',
          total_usd: 25,
          status: 'COMPLETED',
          sale_items: [],
          sale_payments: [],
        },
        error: null,
      };
    }
    if (table === 'audit_logs') {
      return { data: null, error: null };
    }
    return { count: 0, data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (cols?: string) => {
      selectCols = cols ?? '';
      return chain;
    },
    insert: () => chain,
    update: () => chain,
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
        data: { user: { id: CASHIER_ID } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async () => ({ data: SALE_ID, error: null }),
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache, setAuthCacheEnabledForTest } from '@/src/modules/auth/server-guard';

let server: Server;
let baseUrl: string;
let upstashServer: Server;
let upstashBaseUrl: string;
const upstashStore = new Map<string, number>();

function makeHs256Jwt(secret: string, sessionId = 'sess-sec-1'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: CASHIER_ID,
      session_id: sessionId,
      exp: Math.floor(Date.now() / 1000) + 300,
    }),
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function makeFakeJwt(sessionId = 'sess-sec-1'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: CASHIER_ID, session_id: sessionId })).toString('base64url');
  return `${header}.${payload}.sig`;
}

beforeAll(async () => {
  upstashServer = http.createServer((req, res) => {
    if (req.url === '/pipeline' && req.method === 'POST') {
      let rawBody = '';
      req.on('data', (chunk) => {
        rawBody += String(chunk);
      });
      req.on('end', () => {
        const cmds = JSON.parse(rawBody) as Array<[string, ...Array<string | number>]>;
        const out = cmds.map((cmd) => {
          const [op, key] = cmd;
          if (op === 'GET') {
            return { result: upstashStore.has(String(key)) ? String(upstashStore.get(String(key))) : null };
          }
          if (op === 'INCR') {
            const next = (upstashStore.get(String(key)) ?? 0) + 1;
            upstashStore.set(String(key), next);
            return { result: next };
          }
          return { result: 1 };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => {
    upstashServer.listen(0, '127.0.0.1', () => {
      const addr = upstashServer.address() as AddressInfo;
      upstashBaseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

beforeEach(async () => {
  setAuthCacheEnabledForTest(null);
  await invalidateAuthCache();
  upstashStore.clear();
  mockState.sessionRow = {
    id: '66666666-6666-4666-8666-666666666666',
    revoked_at: null,
    last_active_at: new Date().toISOString(),
  };
  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['dashboard.view', 'products.view', 'inventory.view', 'pos.access'];
  mockState.profileLookups = 0;
  mockState.recordedProductSelects = [];
  mockState.recordedCashSessionEqFilters = [];
});

afterAll(async () => {
  setAuthCacheEnabledForTest(null);
  await Promise.all([
    new Promise<void>((resolve) => server.close(() => resolve())),
    new Promise<void>((resolve) => upstashServer.close(() => resolve())),
  ]);
});

describe('Phase 1 Security Hardening — WAC Protection, Cash Session Scoping & Distributed Revocation', () => {
  it('3.1 strips WAC and cost snapshots from catalog, POS bootstrap, and inventory endpoints for cashier while preserving checkout and authorized access', async () => {
    const token = makeFakeJwt();

    // Cashier: GET /api/products omits currentWacUsd and does not select current_wac_usd
    const prodCashierRes = await fetch(`${baseUrl}/api/products`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(prodCashierRes.status).toBe(200);
    const prodCashierJson = (await prodCashierRes.json()) as {
      products: Array<{ variants: Array<Record<string, unknown>> }>;
    };
    const cashierVariant = prodCashierJson.products[0]?.variants[0] ?? {};
    expect('currentWacUsd' in cashierVariant).toBe(false);
    expect(mockState.recordedProductSelects[0]).not.toContain('current_wac_usd');

    // Cashier: GET /api/pos/bootstrap omits currentWacUsd
    const bootCashierRes = await fetch(`${baseUrl}/api/pos/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bootCashierRes.status).toBe(200);
    const bootCashierJson = (await bootCashierRes.json()) as {
      products: Array<{ variants: Array<Record<string, unknown>> }>;
    };
    expect('currentWacUsd' in (bootCashierJson.products[0]?.variants[0] ?? {})).toBe(false);

    // Cashier: GET /api/inventory/balances, movements, adjustments omit cost snapshots
    const balCashierRes = await fetch(`${baseUrl}/api/inventory/balances`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(balCashierRes.status).toBe(200);
    const balCashierJson = (await balCashierRes.json()) as {
      balances: Array<Record<string, unknown>>;
    };
    expect('wacUsdSnapshot' in (balCashierJson.balances[0] ?? {})).toBe(false);

    const movCashierRes = await fetch(`${baseUrl}/api/inventory/movements`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(movCashierRes.status).toBe(200);
    const movCashierJson = (await movCashierRes.json()) as {
      movements: Array<Record<string, unknown>>;
    };
    expect('unitCostUsdSnapshot' in (movCashierJson.movements[0] ?? {})).toBe(false);

    const adjCashierRes = await fetch(`${baseUrl}/api/inventory/adjustments`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(adjCashierRes.status).toBe(200);
    const adjCashierJson = (await adjCashierRes.json()) as {
      adjustments: Array<Record<string, unknown> & { stock_adjustment_items: Array<Record<string, unknown>> }>;
    };
    expect('total_shortage_usd' in (adjCashierJson.adjustments[0] ?? {})).toBe(false);
    expect('unit_cost_usd_snapshot' in (adjCashierJson.adjustments[0]?.stock_adjustment_items[0] ?? {})).toBe(false);

    // Cashier: Checkout still succeeds cleanly using server-side pricing
    const checkoutRes = await fetch(`${baseUrl}/api/sales/checkout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'sec-wac-checkout-001',
        cashSessionId: MY_OPEN_SESSION_ID,
        priceType: 'RETAIL',
        currencyCode: 'USD',
        discountType: 'NONE',
        discountValue: 0,
        items: [{ variantId: VARIANT_ID, quantityPcs: 1 }],
        payments: [{ paymentMethod: 'CASH', currencyCode: 'USD', amountOriginal: 25 }],
      }),
    });
    expect(checkoutRes.status).toBe(201);

    // Stock Keeper / Manager retains legitimate WAC access on catalog & inventory, while POS bootstrap still omits WAC
    mockState.roleKey = 'stock_keeper';
    mockState.rolePermissions = ['products.view', 'inventory.view', 'inventory.adjust', 'purchases.view', 'pos.access'];
    const prodStockRes = await fetch(`${baseUrl}/api/products`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(prodStockRes.status).toBe(200);
    const prodStockJson = (await prodStockRes.json()) as {
      products: Array<{ variants: Array<{ currentWacUsd?: number }> }>;
    };
    expect(prodStockJson.products[0]?.variants[0]?.currentWacUsd).toBe(11.75);

    const balStockRes = await fetch(`${baseUrl}/api/inventory/balances`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(balStockRes.status).toBe(200);
    const balStockJson = (await balStockRes.json()) as {
      balances: Array<{ wacUsdSnapshot?: number }>;
    };
    expect(balStockJson.balances[0]?.wacUsdSnapshot).toBe(11.75);

    const bootStockRes = await fetch(`${baseUrl}/api/pos/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bootStockRes.status).toBe(200);
    const bootStockJson = (await bootStockRes.json()) as {
      products: Array<{ variants: Array<Record<string, unknown>> }>;
    };
    expect('currentWacUsd' in (bootStockJson.products[0]?.variants[0] ?? {})).toBe(false);
  });

  it('3.2 restricts /pos/bootstrap and /cash-sessions to caller-owned sessions for cashier while allowing manager audit access', async () => {
    const token = makeFakeJwt();

    // Cashier: /pos/bootstrap only returns caller's own OPEN session
    const bootRes = await fetch(`${baseUrl}/api/pos/bootstrap`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(bootRes.status).toBe(200);
    const bootJson = (await bootRes.json()) as {
      sessions: Array<{ id: string; openedBy: string; status: string }>;
    };
    expect(bootJson.sessions).toHaveLength(1);
    expect(bootJson.sessions[0]?.id).toBe(MY_OPEN_SESSION_ID);
    expect(bootJson.sessions[0]?.openedBy).toBe(CASHIER_ID);
    expect(bootJson.sessions[0]?.status).toBe('OPEN');

    // Cashier: /cash-sessions only returns caller's own sessions (never other staff's financial details)
    const listCashierRes = await fetch(`${baseUrl}/api/cash-sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listCashierRes.status).toBe(200);
    const listCashierJson = (await listCashierRes.json()) as {
      sessions: Array<{ id: string; openedBy: string }>;
    };
    expect(listCashierJson.sessions.map((s) => s.id)).toEqual([
      MY_OPEN_SESSION_ID,
      MY_CLOSED_SESSION_ID,
    ]);
    expect(listCashierJson.sessions.every((s) => s.openedBy === CASHIER_ID)).toBe(true);

    // Invalid status query param is rejected cleanly
    const badStatusRes = await fetch(`${baseUrl}/api/cash-sessions?status=INVALID`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(badStatusRes.status).toBe(400);

    // Manager with sales.void can see all staff sessions for reconciliation & review
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'sales.void', 'reports.view'];
    const listManagerRes = await fetch(`${baseUrl}/api/cash-sessions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listManagerRes.status).toBe(200);
    const listManagerJson = (await listManagerRes.json()) as {
      sessions: Array<{ id: string }>;
    };
    expect(listManagerJson.sessions).toHaveLength(4);
  });

  it('3.3 immediately rejects cross-instance session revocations without local invalidateAuthCache (Postgres fallback)', async () => {
    const prevSecret = process.env.SUPABASE_JWT_SECRET;
    process.env.SUPABASE_JWT_SECRET = 'phase1-sec-test-jwt-secret-key-32-chars';
    setAuthCacheEnabledForTest(true);

    try {
      const token = makeHs256Jwt(process.env.SUPABASE_JWT_SECRET);

      // Request 1 populates 15s cache
      const res1 = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res1.status).toBe(200);
      expect(mockState.profileLookups).toBe(1);

      // Request 2 hits cache without re-querying user_profiles
      const res2 = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res2.status).toBe(200);
      expect(mockState.profileLookups).toBe(1);

      // Simulate another Vercel instance revoking user_sessions in DB without calling local invalidateAuthCache()
      mockState.sessionRow = {
        id: '66666666-6666-4666-8666-666666666666',
        revoked_at: new Date().toISOString(),
        last_active_at: new Date().toISOString(),
      };

      const res3 = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res3.status).toBe(401);
      const json3 = (await res3.json()) as { error: { code: string } };
      expect(json3.error.code).toBe('AUTH_SESSION_REVOKED');
    } finally {
      setAuthCacheEnabledForTest(null);
      if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
      else process.env.SUPABASE_JWT_SECRET = prevSecret;
    }
  });

  it('3.3 detects cross-instance permission/role revocations immediately when Upstash Redis epoch is configured', async () => {
    const prevSecret = process.env.SUPABASE_JWT_SECRET;
    const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
    const prevToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    process.env.SUPABASE_JWT_SECRET = 'phase1-sec-test-jwt-secret-key-32-chars';
    process.env.UPSTASH_REDIS_REST_URL = upstashBaseUrl;
    process.env.UPSTASH_REDIS_REST_TOKEN = 'upstash-test-token';
    setAuthCacheEnabledForTest(true);

    try {
      const token = makeHs256Jwt(process.env.SUPABASE_JWT_SECRET, 'sess-upstash-1');
      mockState.rolePermissions = ['pos.access', 'inventory.view', 'reports.view'];

      // Request 1 loads context and reads initial epoch 0:0
      const res1 = await fetch(`${baseUrl}/api/inventory/balances`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res1.status).toBe(200);
      const json1 = (await res1.json()) as { balances: Array<{ wacUsdSnapshot?: number }> };
      expect(json1.balances[0]?.wacUsdSnapshot).toBe(11.75);
      expect(mockState.profileLookups).toBe(1);

      // Request 2 hits cache with matching epoch (still 1 profile lookup)
      const res2 = await fetch(`${baseUrl}/api/inventory/balances`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res2.status).toBe(200);
      expect(mockState.profileLookups).toBe(1);

      // Simulate Instance A stripping reports.view & bumping distributed user epoch in Redis (WITHOUT local invalidateAuthCache)
      mockState.rolePermissions = ['pos.access', 'inventory.view'];
      upstashStore.set(`auth:epoch:user:${CASHIER_ID}`, 1);

      const res3 = await fetch(`${baseUrl}/api/inventory/balances`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res3.status).toBe(200);
      const json3 = (await res3.json()) as { balances: Array<Record<string, unknown>> };
      expect('wacUsdSnapshot' in (json3.balances[0] ?? {})).toBe(false);
      expect(mockState.profileLookups).toBe(2);
    } finally {
      setAuthCacheEnabledForTest(null);
      if (prevSecret === undefined) delete process.env.SUPABASE_JWT_SECRET;
      else process.env.SUPABASE_JWT_SECRET = prevSecret;
      if (prevUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
      else process.env.UPSTASH_REDIS_REST_URL = prevUrl;
      if (prevToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
      else process.env.UPSTASH_REDIS_REST_TOKEN = prevToken;
    }
  });
});
