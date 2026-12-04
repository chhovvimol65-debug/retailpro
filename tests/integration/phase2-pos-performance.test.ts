import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const CATEGORY_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const PRODUCT_ID_1 = '77777777-7777-4777-8777-777777777701';
const PRODUCT_ID_2 = '77777777-7777-4777-8777-777777777702';

function makeUuid(idx: number): string {
  return `44444444-4444-4444-8444-${String(idx).padStart(12, '0')}`;
}

interface RecordedQuery {
  table: string;
  selectCols: string;
  eqFilters: Record<string, unknown>;
  gtFilters: Record<string, unknown>;
  inFilters: Array<{ col: string; vals: unknown[] }>;
  orFilter: string | null;
  range: [number, number] | null;
  limit: number | null;
}

interface MockPerfState {
  rolePermissions: string[];
  manyVariantsCount: number;
  recordedQueries: RecordedQuery[];
  customersDataset: Array<{
    id: string;
    customer_code: string;
    customer_type: 'RETAIL' | 'WHOLESALE';
    name_en: string;
    name_km: string;
    phone: string | null;
    email: string | null;
    address_en: string | null;
    address_km: string | null;
    credit_limit_usd: number;
    outstanding_balance_usd: number;
    notes: string | null;
    is_active: boolean;
    created_at: string;
  }>;
}

const mockState: MockPerfState = {
  rolePermissions: ['pos.access', 'reports.view'],
  manyVariantsCount: 1,
  recordedQueries: [],
  customersDataset: [],
};

function createCustomersFixture() {
  return [
    {
      id: '99999999-9999-4999-8999-999999999901',
      customer_code: 'CUST-0001',
      customer_type: 'RETAIL' as const,
      name_en: 'Sokha Chan',
      name_km: 'សុខា ចាន់',
      phone: '012345678',
      email: 'sokha@test.com',
      address_en: 'Phnom Penh',
      address_km: 'ភ្នំពេញ',
      credit_limit_usd: 100,
      outstanding_balance_usd: 20,
      notes: null,
      is_active: true,
      created_at: '2026-12-01T10:00:00.000Z',
    },
    {
      id: '99999999-9999-4999-8999-999999999902',
      customer_code: 'CUST-0002',
      customer_type: 'WHOLESALE' as const,
      name_en: 'Dara Wholesale Shop',
      name_km: 'ហាងបោះដុំ ដារ៉ា',
      phone: '098765432',
      email: null,
      address_en: 'Siem Reap',
      address_km: 'សៀមរាប',
      credit_limit_usd: 2000,
      outstanding_balance_usd: 350,
      notes: 'VIP',
      is_active: true,
      created_at: '2026-12-01T09:00:00.000Z',
    },
    {
      id: '99999999-9999-4999-8999-999999999903',
      customer_code: 'CUST-0003',
      customer_type: 'RETAIL' as const,
      name_en: 'Inactive Buyer',
      name_km: 'អតិថិជនផ្អាក',
      phone: '011222333',
      email: null,
      address_en: null,
      address_km: null,
      credit_limit_usd: 0,
      outstanding_balance_usd: 0,
      notes: null,
      is_active: false,
      created_at: '2026-12-01T08:00:00.000Z',
    },
  ];
}

function createQueryChain(table: string) {
  const entry: RecordedQuery = {
    table,
    selectCols: '',
    eqFilters: {},
    gtFilters: {},
    inFilters: [],
    orFilter: null,
    range: null,
    limit: null,
  };
  let ilikeCol: string | null = null;
  let ilikePattern = '';

  const resolveResult = () => {
    mockState.recordedQueries.push(entry);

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
      return {
        data: {
          id: USER_ID,
          username: 'perf_user',
          email: 'perf@retailpro.test',
          full_name_en: 'Perf Cashier',
          full_name_km: 'អ្នកគិតលុយ',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: { role_key: 'cashier', name_en: 'Cashier', name_km: 'អ្នកគិតលុយ' },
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
    if (table === 'categories') {
      return {
        data: [{ id: CATEGORY_ID, name_en: 'Tote Bags', name_km: 'កាបូបយួរ' }],
        error: null,
      };
    }
    if (table === 'product_variants') {
      const term = ilikePattern.replace(/%/g, '').toLowerCase();
      if (ilikeCol === 'sku' && term === 'var-blue-99') {
        return { data: [{ product_id: PRODUCT_ID_2 }], error: null };
      }
      const inId = entry.inFilters.find((f) => f.col === 'id');
      if (inId && inId.vals.includes(makeUuid(999))) {
        return { data: [{ product_id: PRODUCT_ID_2 }], error: null };
      }
      return { data: [], error: null };
    }
    if (table === 'products') {
      const variantCount = mockState.manyVariantsCount;
      const prod1Variants = Array.from({ length: variantCount }, (_, i) => ({
        id: makeUuid(i + 1),
        sku: `BAG-BLK-${i + 1}`,
        is_active: true,
        min_stock_pcs: 2,
        color_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        size_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        image_url: null,
        location_override_id: null,
        colors: { code: 'BLK', name_en: 'Black', name_km: 'ខ្មៅ', hex_code: '#000000' },
        sizes: { code: 'M', name_en: 'M', name_km: 'M' },
      }));

      const allProds = [
        {
          id: PRODUCT_ID_1,
          sku: 'BAG-0001',
          barcode: '8850001112223',
          name_en: 'Canvas Tote Bag',
          name_km: 'កាបូបក្រណាត់',
          category_id: CATEGORY_ID,
          brand_id: null,
          retail_price_usd: 22,
          retail_price_khr: 90200,
          wholesale_price_usd: 16,
          wholesale_price_khr: 65600,
          default_location_id: null,
          is_active: true,
          categories: { name_en: 'Tote Bags', name_km: 'កាបូបយួរ' },
          brands: null,
          product_variants: prod1Variants,
        },
        {
          id: PRODUCT_ID_2,
          sku: 'BAG-0002',
          barcode: '8850001112999',
          name_en: 'Leather Crossbody',
          name_km: 'កាបូបស្ពាយ',
          category_id: CATEGORY_ID,
          brand_id: null,
          retail_price_usd: 45,
          retail_price_khr: 184500,
          wholesale_price_usd: 32,
          wholesale_price_khr: 131200,
          default_location_id: null,
          is_active: true,
          categories: { name_en: 'Tote Bags', name_km: 'កាបូបយួរ' },
          brands: null,
          product_variants: [
            {
              id: makeUuid(999),
              sku: 'VAR-BLUE-99',
              is_active: true,
              min_stock_pcs: 1,
              color_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
              size_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
              image_url: null,
              location_override_id: null,
              colors: { code: 'BLU', name_en: 'Blue', name_km: 'ខៀវ', hex_code: '#1d4ed8' },
              sizes: { code: 'L', name_en: 'L', name_km: 'L' },
            },
          ],
        },
      ];

      let filtered = allProds;
      const explicitIn = entry.inFilters.find((f) => f.col === 'id');
      if (explicitIn) {
        const allowSet = new Set(explicitIn.vals.map(String));
        filtered = filtered.filter((p) => allowSet.has(p.id));
      } else if (entry.orFilter) {
        if (entry.orFilter.includes(PRODUCT_ID_2)) {
          filtered = filtered.filter((p) => p.id === PRODUCT_ID_2);
        } else if (entry.orFilter.toLowerCase().includes('canvas')) {
          filtered = filtered.filter((p) => p.id === PRODUCT_ID_1);
        }
      }

      return { data: filtered, count: variantCount > 1 ? 120 : filtered.length, error: null };
    }
    if (table === 'inventory_balances') {
      const inVariant = entry.inFilters.find((f) => f.col === 'variant_id');
      const vids = (inVariant?.vals ?? []).map(String);
      return {
        data: vids.map((vid) => ({ variant_id: vid, quantity_pcs: 3 })),
        error: null,
      };
    }
    if (table === 'customers') {
      let list = [...mockState.customersDataset];
      if (typeof entry.eqFilters.is_active === 'boolean') {
        list = list.filter((c) => c.is_active === entry.eqFilters.is_active);
      }
      if (typeof entry.eqFilters.customer_type === 'string') {
        list = list.filter((c) => c.customer_type === entry.eqFilters.customer_type);
      }
      if (entry.orFilter) {
        const m = entry.orFilter.match(/ilike\.%([^%]+)%/i);
        const term = (m?.[1] ?? '').toLowerCase();
        if (term) {
          list = list.filter(
            (c) =>
              c.customer_code.toLowerCase().includes(term) ||
              c.name_en.toLowerCase().includes(term) ||
              c.name_km.toLowerCase().includes(term) ||
              (c.phone ?? '').toLowerCase().includes(term),
          );
        }
      }
      const total = list.length;
      if (entry.range) {
        list = list.slice(entry.range[0], entry.range[1] + 1);
      } else if (entry.limit !== null) {
        list = list.slice(0, entry.limit);
      }
      return { data: list, count: total, error: null };
    }
    if (
      table === 'shipping_providers' ||
      table === 'cash_registers' ||
      table === 'cash_sessions' ||
      table === 'pos_held_carts' ||
      table === 'role_discount_limits'
    ) {
      return { data: [], error: null };
    }
    if (table === 'roles') {
      return {
        data: [{ id: ROLE_ID, role_key: 'cashier', name_en: 'Cashier', name_km: 'អ្នកគិតលុយ' }],
        error: null,
      };
    }
    if (table === 'pos_user_preferences') {
      return { data: null, error: null };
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
    return { data: [], count: 0, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (cols?: string) => {
      entry.selectCols = cols ?? '';
      return chain;
    },
    eq: (col: string, val: unknown) => {
      entry.eqFilters[col] = val;
      return chain;
    },
    gt: (col: string, val: unknown) => {
      entry.gtFilters[col] = val;
      return chain;
    },
    ilike: (col: string, pattern: string) => {
      ilikeCol = col;
      ilikePattern = pattern;
      return chain;
    },
    or: (expr: string) => {
      entry.orFilter = expr;
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      entry.inFilters.push({ col, vals });
      return chain;
    },
    is: () => chain,
    order: () => chain,
    range: (from: number, to: number) => {
      entry.range = [from, to];
      return chain;
    },
    limit: (n: number) => {
      entry.limit = n;
      return chain;
    },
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
    rpc: async () => ({ data: null, error: null }),
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';

let server: Server;
let baseUrl: string;

function makeFakeJwt(): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: 'sess-perf-1' })).toString('base64url');
  return `${header}.${payload}.sig`;
}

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

beforeEach(() => {
  invalidateAuthCache();
  mockState.rolePermissions = ['pos.access'];
  mockState.manyVariantsCount = 1;
  mockState.recordedQueries = [];
  mockState.customersDataset = createCustomersFixture();
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('Phase 2 POS Performance — Bootstrap Compacting, Chunking, Server Customer Pagination & POS Product Search', () => {
  it('4.1 compacts /pos/bootstrap payload, respects warehouseId, returns productTotal, and chunks >100 variant balance lookups', async () => {
    mockState.manyVariantsCount = 240; // 240 + 1 = 241 variants -> 3 chunks (100, 100, 41)
    const token = makeFakeJwt();

    const res = await fetch(`${baseUrl}/api/pos/bootstrap?warehouseId=${WAREHOUSE_ID}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      products: Array<{ variants: Array<Record<string, unknown>>; totalAvailablePcs: number }>;
      productTotal: number;
      categories: Array<{ id: string; nameEn: string }>;
    };

    expect(json.ok).toBe(true);
    expect(json.productTotal).toBe(120);
    expect(json.categories).toHaveLength(1);
    // Product 1 has 240 variants * 3 pcs each = 720 pcs
    expect(json.products[0]?.totalAvailablePcs).toBe(720);
    expect('currentWacUsd' in (json.products[0]?.variants[0] ?? {})).toBe(false);

    // Compact product select omits description_* and weight/dimension fields
    const prodQuery = mockState.recordedQueries.find((q) => q.table === 'products');
    expect(prodQuery?.range).toEqual([0, 59]);
    expect(prodQuery?.selectCols).not.toContain('description_en');
    expect(prodQuery?.selectCols).not.toContain('weight_kg');

    // Customers query in bootstrap is bounded and omits audit/notes columns
    const custQuery = mockState.recordedQueries.find((q) => q.table === 'customers');
    expect(custQuery?.limit).toBe(100);
    expect(custQuery?.selectCols).not.toContain('notes');

    // Inventory balances queries were chunked into batches <= 100 and filtered by warehouse_id + quantity_pcs > 0
    const balQueries = mockState.recordedQueries.filter((q) => q.table === 'inventory_balances');
    expect(balQueries).toHaveLength(3);
    expect(balQueries.map((q) => q.inFilters[0]?.vals.length)).toEqual([100, 100, 41]);
    for (const bq of balQueries) {
      expect(bq.eqFilters.warehouse_id).toBe(WAREHOUSE_ID);
      expect(bq.eqFilters.stock_condition).toBe('AVAILABLE');
      expect(bq.gtFilters.quantity_pcs).toBe(0);
    }
  });

  it('4.2 supports server-side search, active/type filters, and pagination on GET /api/customers', async () => {
    const token = makeFakeJwt();

    // Filter by search & active status
    const res1 = await fetch(
      `${baseUrl}/api/customers?search=dara&isActive=true&customerType=WHOLESALE&page=1&pageSize=10`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(res1.status).toBe(200);
    const json1 = (await res1.json()) as {
      ok: boolean;
      customers: Array<{ customerCode: string }>;
      total: number;
      page: number;
      pageSize: number;
    };
    expect(json1.customers.map((c) => c.customerCode)).toEqual(['CUST-0002']);
    expect(json1.total).toBe(1);
    expect(json1.page).toBe(1);
    expect(json1.pageSize).toBe(10);

    // Pagination slice page=2&pageSize=1
    const res2 = await fetch(`${baseUrl}/api/customers?page=2&pageSize=1`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res2.status).toBe(200);
    const json2 = (await res2.json()) as {
      customers: Array<{ customerCode: string }>;
      total: number;
      page: number;
      pageSize: number;
    };
    expect(json2.customers.map((c) => c.customerCode)).toEqual(['CUST-0002']);
    expect(json2.total).toBe(3);

    // Rejects invalid pagination or filter parameters
    const badRes = await fetch(`${baseUrl}/api/customers?page=0&pageSize=500`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(badRes.status).toBe(400);
  });

  it('4.3 serves WAC-free GET /api/pos/products with variant SKU search and variantIds batch lookup', async () => {
    const token = makeFakeJwt();

    // Variant SKU search finds Product 2 even if outside page 1
    const resSearch = await fetch(
      `${baseUrl}/api/pos/products?search=VAR-BLUE-99&warehouseId=${WAREHOUSE_ID}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(resSearch.status).toBe(200);
    const jsonSearch = (await resSearch.json()) as {
      ok: boolean;
      products: Array<{ id: string; variants: Array<Record<string, unknown>> }>;
    };
    expect(jsonSearch.products).toHaveLength(1);
    expect(jsonSearch.products[0]?.id).toBe(PRODUCT_ID_2);
    expect('currentWacUsd' in (jsonSearch.products[0]?.variants[0] ?? {})).toBe(false);

    // Batch variantIds lookup for held-cart resume
    const resVariants = await fetch(
      `${baseUrl}/api/pos/products?variantIds=${makeUuid(999)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(resVariants.status).toBe(200);
    const jsonVariants = (await resVariants.json()) as {
      products: Array<{ id: string }>;
    };
    expect(jsonVariants.products.map((p) => p.id)).toEqual([PRODUCT_ID_2]);

    // Enforces pos.access
    mockState.rolePermissions = [];
    const deniedRes = await fetch(`${baseUrl}/api/pos/products?search=BAG`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deniedRes.status).toBe(403);
  });
});
