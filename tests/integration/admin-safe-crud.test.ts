import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const ADMIN_ID = '11111111-1111-4111-8111-111111111111';
const MANAGER_ID = '12121212-1212-4121-8121-111111111112';
const STAFF_ID = '13131313-1313-4131-8131-111111111113';
const ADMIN_ROLE_ID = '22222222-2222-4222-8222-222222222222';
const MANAGER_ROLE_ID = '23232323-2323-4232-8232-232323232323';
const STAFF_ROLE_ID = '24242424-2424-4242-8242-242424242424';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';

const VOIDED_SALE_ID = '41414141-4141-4414-8414-414141414141';
const ACTIVE_SALE_ID = '42424242-4242-4424-8424-424242424242';
const CUSTOMER_ID = '43434343-4343-4434-8434-434343434343';

const REFERENCED_PRODUCT_ID = '51515151-5151-4515-8515-515151515151';
const UNUSED_PRODUCT_ID = '52525252-5252-4525-8525-525252525252';
const REFERENCED_LOC_ID = '61616161-6161-4616-8616-616161616161';
const UNUSED_LOC_ID = '62626262-6262-4626-8626-626262626262';

const DRAFT_EXPENSE_ID = '71717171-7171-4717-8717-717171717171';
const APPROVED_EXPENSE_ID = '72727272-7272-4727-8727-727272727272';
const EXPENSE_CAT_ID = '73737373-7373-4737-8737-737373737373';
const PROVIDER_ID = '81818181-8181-4818-8181-818181818181';

const ALL_ADMIN_PERMS = [
  'pos.access',
  'sales.void',
  'products.view',
  'products.create',
  'products.edit',
  'products.delete',
  'settings.manage',
  'expenses.create',
  'expenses.approve',
  'purchases.view',
  'purchases.create',
];

interface MockDbState {
  currentAuthUserId: string;
  sales: Record<string, Record<string, unknown>>;
  products: Record<string, Record<string, unknown>>;
  variantCountByProduct: Record<string, number>;
  locations: Record<string, Record<string, unknown>>;
  locationRefs: Record<string, { bal: number; mov: number; prod: number; var: number }>;
  expenses: Record<string, Record<string, unknown>>;
  expenseCategories: Record<string, Record<string, unknown>>;
  shippingProviders: Record<string, Record<string, unknown>>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
  audits: Array<Record<string, unknown>>;
}

function makeInitialState(): MockDbState {
  return {
    currentAuthUserId: ADMIN_ID,
    sales: {
      [VOIDED_SALE_ID]: {
        id: VOIDED_SALE_ID,
        invoice_number: 'INV-2026-00901',
        status: 'VOIDED',
        customer_id: null,
        customer_name_snapshot: 'Walk-in',
        customer_phone_snapshot: '012345678',
        customer_address_snapshot: 'Phnom Penh',
        notes: 'Voided duplicate invoice',
        archived_at: null,
        archived_by: null,
      },
      [ACTIVE_SALE_ID]: {
        id: ACTIVE_SALE_ID,
        invoice_number: 'INV-2026-00902',
        status: 'COMPLETED',
        customer_id: null,
        customer_name_snapshot: 'Dara Sok',
        customer_phone_snapshot: '092111222',
        customer_address_snapshot: 'Siem Reap',
        notes: 'Delivered',
        archived_at: null,
        archived_by: null,
      },
    },
    products: {
      [REFERENCED_PRODUCT_ID]: {
        id: REFERENCED_PRODUCT_ID,
        sku: 'SKU-REF-001',
        name_en: 'Referenced Shirt',
        is_active: true,
      },
      [UNUSED_PRODUCT_ID]: {
        id: UNUSED_PRODUCT_ID,
        sku: 'SKU-NEW-002',
        name_en: 'Unused Cap',
        is_active: true,
      },
    },
    variantCountByProduct: {
      [REFERENCED_PRODUCT_ID]: 2,
      [UNUSED_PRODUCT_ID]: 0,
    },
    locations: {
      [REFERENCED_LOC_ID]: {
        id: REFERENCED_LOC_ID,
        warehouse_id: WAREHOUSE_ID,
        location_code: 'R1-S1-B1',
        rack: 'R1',
        shelf: 'S1',
        bin: 'B1',
        max_pcs_capacity: 120,
        max_weight_kg: 150,
        is_active: true,
      },
      [UNUSED_LOC_ID]: {
        id: UNUSED_LOC_ID,
        warehouse_id: WAREHOUSE_ID,
        location_code: 'R9-S9-B9',
        rack: 'R9',
        shelf: 'S9',
        bin: 'B9',
        max_pcs_capacity: 50,
        max_weight_kg: 80,
        is_active: true,
      },
    },
    locationRefs: {
      [REFERENCED_LOC_ID]: { bal: 1, mov: 3, prod: 0, var: 0 },
      [UNUSED_LOC_ID]: { bal: 0, mov: 0, prod: 0, var: 0 },
    },
    expenses: {
      [DRAFT_EXPENSE_ID]: {
        id: DRAFT_EXPENSE_ID,
        expense_number: 'EXP-2026-00081',
        category_id: EXPENSE_CAT_ID,
        title_en: 'Packing Tape',
        title_km: 'ស្កុតវេចខ្ចប់',
        expense_date: '2026-12-10',
        vendor_name: 'Stationery Mart',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        amount_original: 15,
        amount_usd: 15,
        paid_usd: 0,
        outstanding_usd: 15,
        status: 'REJECTED',
        requested_by: STAFF_ID,
        canceled_at: null,
        canceled_by: null,
      },
      [APPROVED_EXPENSE_ID]: {
        id: APPROVED_EXPENSE_ID,
        expense_number: 'EXP-2026-00082',
        category_id: EXPENSE_CAT_ID,
        title_en: 'Store Rent',
        title_km: 'ថ្លៃជួលហាង',
        expense_date: '2026-12-01',
        vendor_name: 'Landlord',
        currency_code: 'USD',
        fx_rate_snapshot: 4100,
        amount_original: 500,
        amount_usd: 500,
        paid_usd: 0,
        outstanding_usd: 500,
        status: 'APPROVED',
        requested_by: STAFF_ID,
        canceled_at: null,
        canceled_by: null,
      },
    },
    expenseCategories: {
      [EXPENSE_CAT_ID]: {
        id: EXPENSE_CAT_ID,
        code: 'PACKING',
        name_en: 'Packing Supplies',
        name_km: 'សម្ភារៈវេចខ្ចប់',
        ledger_account_code: '6110',
        description: null,
        is_active: true,
      },
    },
    shippingProviders: {
      [PROVIDER_ID]: {
        id: PROVIDER_ID,
        code: 'JTE',
        name_en: 'J&T Express',
        name_km: 'J&T Express',
        phone: '023999000',
        email: null,
        awb_pattern: null,
        notes: null,
        is_active: true,
      },
    },
    rpcCalls: [],
    audits: [],
  };
}

let db: MockDbState = makeInitialState();
let tokenSeq = 0;

function makeJwt(userId: string, aal: 'aal1' | 'aal2' = 'aal2'): string {
  tokenSeq += 1;
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: userId,
      session_id: `sess-crud-${tokenSeq}`,
      aal,
    }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  let insertPayload: Record<string, unknown> | Array<Record<string, unknown>> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let isDelete = false;
  let hasCountOption = false;
  const eqFilters: Record<string, unknown> = {};

  const resolve = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'sess-row-crud',
          revoked_at: null,
          last_active_at: new Date().toISOString(),
        },
        error: null,
      };
    }
    if (table === 'user_profiles') {
      const uid = String(eqFilters.id ?? db.currentAuthUserId);
      if (uid === MANAGER_ID) {
        return {
          data: {
            id: MANAGER_ID,
            username: 'manager1',
            email: 'manager@retailpro.test',
            full_name_en: 'Branch Manager',
            full_name_km: 'អ្នកគ្រប់គ្រងសាខា',
            phone: null,
            role_id: MANAGER_ROLE_ID,
            is_active: true,
            preferred_locale: 'en',
            preferred_theme: 'light',
            roles: { role_key: 'manager', name_en: 'Manager', name_km: 'អ្នកគ្រប់គ្រងសាខា' },
          },
          error: null,
        };
      }
      if (uid === STAFF_ID) {
        return {
          data: {
            id: STAFF_ID,
            username: 'staff1',
            email: 'staff@retailpro.test',
            full_name_en: 'Staff One',
            full_name_km: 'បុគ្គលិក',
            phone: null,
            role_id: STAFF_ROLE_ID,
            is_active: true,
            preferred_locale: 'en',
            preferred_theme: 'light',
            roles: { role_key: 'cashier', name_en: 'Cashier', name_km: 'បេឡាករ' },
          },
          error: null,
        };
      }
      return {
        data: {
          id: ADMIN_ID,
          username: 'admin1',
          email: 'admin@retailpro.test',
          full_name_en: 'System Admin',
          full_name_km: 'អ្នកគ្រប់គ្រង',
          phone: null,
          role_id: ADMIN_ROLE_ID,
          is_active: true,
          preferred_locale: 'en',
          preferred_theme: 'light',
          roles: { role_key: 'admin', name_en: 'Admin', name_km: 'អ្នកគ្រប់គ្រង' },
        },
        error: null,
      };
    }
    if (table === 'role_permissions') {
      const rid = String(eqFilters.role_id ?? ADMIN_ROLE_ID);
      const perms =
        rid === ADMIN_ROLE_ID
          ? ALL_ADMIN_PERMS
          : rid === MANAGER_ROLE_ID
            ? ['pos.access', 'sales.void', 'expenses.create']
            : ['pos.access', 'expenses.create'];
      return {
        data: perms.map((k) => ({ permission_id: k, permissions: { permission_key: k } })),
        error: null,
      };
    }
    if (table === 'user_permission_overrides') {
      return { data: [], error: null };
    }
    if (table === 'system_settings') {
      return {
        data: {
          id: 1,
          default_locale: 'km',
          default_currency: 'USD',
          functional_currency: 'USD',
          exchange_rate_usd_to_khr: 4100,
          self_approval_threshold_usd: null,
        },
        error: null,
      };
    }
    if (table === 'warehouses') {
      return { data: { id: WAREHOUSE_ID, code: 'WH-MAIN' }, error: null };
    }
    if (table === 'sales') {
      const id = String(eqFilters.id ?? '');
      const row = db.sales[id] ?? null;
      if (!row) return { data: null, error: null };
      if (updatePayload) {
        db.sales[id] = { ...row, ...updatePayload };
        return { data: db.sales[id], error: null };
      }
      return {
        data: {
          ...row,
          shipping_providers: null,
          sale_items: [],
          sale_payments: [],
        },
        error: null,
      };
    }
    if (table === 'products') {
      const id = String(eqFilters.id ?? '');
      const row = db.products[id] ?? null;
      if (!row) return { data: null, error: null };
      if (isDelete) {
        delete db.products[id];
        return { data: null, error: null };
      }
      return { data: row, error: null };
    }
    if (table === 'product_variants') {
      if (hasCountOption) {
        if (eqFilters.product_id) {
          return {
            count: db.variantCountByProduct[String(eqFilters.product_id)] ?? 0,
            data: [],
            error: null,
          };
        }
        if (eqFilters.location_override_id) {
          return {
            count: db.locationRefs[String(eqFilters.location_override_id)]?.var ?? 0,
            data: [],
            error: null,
          };
        }
      }
      return { count: 0, data: [], error: null };
    }
    if (table === 'warehouse_locations') {
      const id = String(eqFilters.id ?? '');
      const row = db.locations[id] ?? null;
      if (!row) return { data: null, error: null };
      if (isDelete) {
        delete db.locations[id];
        return { data: null, error: null };
      }
      if (updatePayload) {
        db.locations[id] = { ...row, ...updatePayload };
        return { data: db.locations[id], error: null };
      }
      return { data: row, error: null };
    }
    if (table === 'inventory_balances') {
      const locId = String(eqFilters.location_id ?? '');
      return { count: db.locationRefs[locId]?.bal ?? 0, data: [], error: null };
    }
    if (table === 'stock_movements') {
      const locId = String(eqFilters.location_id ?? '');
      return { count: db.locationRefs[locId]?.mov ?? 0, data: [], error: null };
    }
    if (table === 'expenses') {
      const id = String(eqFilters.id ?? '');
      const row = db.expenses[id] ?? null;
      if (!row) return { data: null, error: null };
      if (updatePayload) {
        db.expenses[id] = { ...row, ...updatePayload };
        return { data: db.expenses[id], error: null };
      }
      return { data: row, error: null };
    }
    if (table === 'expense_categories') {
      const id = String(eqFilters.id ?? '');
      const row = db.expenseCategories[id] ?? null;
      if (!row) return { data: null, error: null };
      if (updatePayload) {
        db.expenseCategories[id] = { ...row, ...updatePayload };
        return { data: db.expenseCategories[id], error: null };
      }
      return { data: row, error: null };
    }
    if (table === 'ledger_accounts') {
      return { data: { code: String(eqFilters.code ?? '6110'), is_active: true }, error: null };
    }
    if (table === 'payment_allocations') {
      return { count: 0, data: [], error: null };
    }
    if (table === 'shipping_providers') {
      const id = String(eqFilters.id ?? '');
      if (id) {
        const row = db.shippingProviders[id] ?? null;
        if (!row) return { data: null, error: null };
        if (updatePayload) {
          db.shippingProviders[id] = { ...row, ...updatePayload };
          return { data: db.shippingProviders[id], error: null };
        }
        return { data: row, error: null };
      }
      return { data: Object.values(db.shippingProviders), error: null };
    }
    if (table === 'audit_logs') {
      if (insertPayload && !Array.isArray(insertPayload)) {
        db.audits.push(insertPayload);
      }
      return { data: null, error: null };
    }
    return { data: [], error: null };
  };

  const chain: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.count) hasCountOption = true;
      return chain;
    },
    insert: (payload: Record<string, unknown> | Array<Record<string, unknown>>) => {
      insertPayload = payload;
      return chain;
    },
    update: (payload: Record<string, unknown>) => {
      updatePayload = payload;
      return chain;
    },
    delete: () => {
      isDelete = true;
      return chain;
    },
    eq: (col: string, val: unknown) => {
      eqFilters[col] = val;
      return chain;
    },
    neq: () => chain,
    is: () => chain,
    in: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => resolve(),
    single: async () => resolve(),
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve(resolve()).then(res, rej),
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
        data: { user: { id: db.currentAuthUserId } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      db.rpcCalls.push({ fn, args });
      if (fn === 'reallocate_invoice_customer') {
        const sid = String(args.p_sale_id ?? '');
        if (db.sales[sid]) {
          db.sales[sid] = {
            ...db.sales[sid],
            customer_id: args.p_new_customer_id ?? null,
            customer_phone_snapshot: args.p_phone || db.sales[sid].customer_phone_snapshot,
            customer_address_snapshot: args.p_address || db.sales[sid].customer_address_snapshot,
            notes: args.p_note || db.sales[sid].notes,
          };
        }
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
import { invalidateAuthCache } from '@/src/modules/auth/server-guard';
import { invalidateStoreSettingsCache } from '@/src/modules/inventory/shared';

let server: Server;
let baseUrl: string;
const origMfaEnv = process.env.ENFORCE_ADMIN_MFA;

beforeAll(async () => {
  process.env.ENFORCE_ADMIN_MFA = 'true';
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
  db = makeInitialState();
  invalidateAuthCache();
  invalidateStoreSettingsCache();
});

afterEach(() => {
  invalidateAuthCache();
});

afterAll(async () => {
  process.env.ENFORCE_ADMIN_MFA = origMfaEnv;
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

describe('System-Wide Safe Edit, Delete/Archive & RBAC Safeguards', () => {
  it('blocks non-admin from archiving voided invoices and blocks archiving active invoices', async () => {
    db.currentAuthUserId = MANAGER_ID;
    const managerToken = makeJwt(MANAGER_ID);
    const forbiddenRes = await fetch(`${baseUrl}/api/sales/${VOIDED_SALE_ID}/archive`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true, reason: 'Cleanup' }),
    });
    expect(forbiddenRes.status).toBe(403);
    const forbiddenJson = (await forbiddenRes.json()) as { error: { code: string } };
    expect(forbiddenJson.error.code).toBe('AUTH_FORBIDDEN');

    db.currentAuthUserId = ADMIN_ID;
    const adminToken = makeJwt(ADMIN_ID);
    const activeErrRes = await fetch(`${baseUrl}/api/sales/${ACTIVE_SALE_ID}/archive`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true, reason: 'Try archive active' }),
    });
    expect(activeErrRes.status).toBe(400);
    const activeErrJson = (await activeErrRes.json()) as { error: { code: string } };
    expect(activeErrJson.error.code).toBe('VALIDATION_FAILED');
  });

  it('allows Admin to archive and restore a VOIDED invoice with audit logging', async () => {
    db.currentAuthUserId = ADMIN_ID;
    const adminToken = makeJwt(ADMIN_ID);

    const archiveRes = await fetch(`${baseUrl}/api/sales/${VOIDED_SALE_ID}/archive`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: true, reason: 'Hide duplicate voided receipt' }),
    });
    expect(archiveRes.status).toBe(200);
    expect(db.sales[VOIDED_SALE_ID]?.archived_at).toBeTruthy();
    expect(db.sales[VOIDED_SALE_ID]?.archived_by).toBe(ADMIN_ID);

    const restoreRes = await fetch(`${baseUrl}/api/sales/${VOIDED_SALE_ID}/archive`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ archived: false, reason: 'Re-review audit' }),
    });
    expect(restoreRes.status).toBe(200);
    expect(db.sales[VOIDED_SALE_ID]?.archived_at).toBeNull();
    expect(db.sales[VOIDED_SALE_ID]?.archived_by).toBeNull();
  });

  it('allows authorized Admin to edit non-financial invoice metadata and customer assignment', async () => {
    db.currentAuthUserId = STAFF_ID;
    const staffToken = makeJwt(STAFF_ID);
    const staffDenied = await fetch(`${baseUrl}/api/sales/${ACTIVE_SALE_ID}/nonfinancial`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ customerPhone: '099888777' }),
    });
    expect(staffDenied.status).toBe(403);

    db.currentAuthUserId = ADMIN_ID;
    const adminToken = makeJwt(ADMIN_ID);
    const okRes = await fetch(`${baseUrl}/api/sales/${ACTIVE_SALE_ID}/nonfinancial`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customerId: CUSTOMER_ID,
        customerPhone: '099888777',
        customerAddress: 'Battambang',
        notes: 'Updated delivery contact',
      }),
    });
    expect(okRes.status).toBe(200);
    expect(db.rpcCalls.some((c) => c.fn === 'reallocate_invoice_customer')).toBe(true);
    expect(db.sales[ACTIVE_SALE_ID]?.customer_phone_snapshot).toBe('099888777');
  });

  it('protects referenced products and warehouse locations from deletion while allowing unused ones', async () => {
    db.currentAuthUserId = ADMIN_ID;
    const adminToken = makeJwt(ADMIN_ID);

    const refProdRes = await fetch(`${baseUrl}/api/products/${REFERENCED_PRODUCT_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(refProdRes.status).toBe(409);
    const refProdJson = (await refProdRes.json()) as { error: { code: string } };
    expect(refProdJson.error.code).toBe('REFERENCED_RECORD_PROTECTED');
    expect(db.products[REFERENCED_PRODUCT_ID]).toBeDefined();

    const unusedProdRes = await fetch(`${baseUrl}/api/products/${UNUSED_PRODUCT_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(unusedProdRes.status).toBe(200);
    expect(db.products[UNUSED_PRODUCT_ID]).toBeUndefined();

    const refLocRes = await fetch(`${baseUrl}/api/warehouse/locations/${REFERENCED_LOC_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(refLocRes.status).toBe(409);
    const refLocJson = (await refLocRes.json()) as { error: { code: string } };
    expect(refLocJson.error.code).toBe('REFERENCED_RECORD_PROTECTED');

    const unusedLocRes = await fetch(`${baseUrl}/api/warehouse/locations/${UNUSED_LOC_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(unusedLocRes.status).toBe(200);
    expect(db.locations[UNUSED_LOC_ID]).toBeUndefined();
  });

  it('enforces ownership/status on expense draft edits & soft-cancels unposted expenses only', async () => {
    db.currentAuthUserId = MANAGER_ID;
    const managerToken = makeJwt(MANAGER_ID);
    const otherOwnerDenied = await fetch(`${baseUrl}/api/expenses/${DRAFT_EXPENSE_ID}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ titleEn: 'Hijacked' }),
    });
    expect(otherOwnerDenied.status).toBe(403);

    db.currentAuthUserId = STAFF_ID;
    const staffToken = makeJwt(STAFF_ID);

    const lockedRes = await fetch(`${baseUrl}/api/expenses/${APPROVED_EXPENSE_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Try delete approved expense' }),
    });
    expect(lockedRes.status).toBe(409);
    const lockedJson = (await lockedRes.json()) as { error: { code: string } };
    expect(lockedJson.error.code).toBe('REFERENCED_RECORD_PROTECTED');

    const editDraftRes = await fetch(`${baseUrl}/api/expenses/${DRAFT_EXPENSE_ID}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ titleEn: 'Heavy Packing Tape', amountOriginal: 20 }),
    });
    expect(editDraftRes.status).toBe(200);
    expect(db.expenses[DRAFT_EXPENSE_ID]?.status).toBe('DRAFT');
    expect(db.expenses[DRAFT_EXPENSE_ID]?.amount_usd).toBe(20);

    const cancelDraftRes = await fetch(`${baseUrl}/api/expenses/${DRAFT_EXPENSE_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${staffToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Entered on wrong date' }),
    });
    expect(cancelDraftRes.status).toBe(200);
    expect(db.expenses[DRAFT_EXPENSE_ID]?.canceled_at).toBeTruthy();
    expect(db.expenses[DRAFT_EXPENSE_ID]?.canceled_by).toBe(STAFF_ID);
  });

  it('updates expense categories and shipping providers safely with normalized camelCase list response', async () => {
    db.currentAuthUserId = ADMIN_ID;
    const adminToken = makeJwt(ADMIN_ID);

    const catRes = await fetch(`${baseUrl}/api/expense-categories/${EXPENSE_CAT_ID}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ nameEn: 'Warehouse Packing', isActive: false }),
    });
    expect(catRes.status).toBe(200);
    expect(db.expenseCategories[EXPENSE_CAT_ID]?.name_en).toBe('Warehouse Packing');
    expect(db.expenseCategories[EXPENSE_CAT_ID]?.is_active).toBe(false);

    const provPatchRes = await fetch(`${baseUrl}/api/shipping-providers/${PROVIDER_ID}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '023888999', isActive: false }),
    });
    expect(provPatchRes.status).toBe(200);
    expect(db.shippingProviders[PROVIDER_ID]?.phone).toBe('023888999');
    expect(db.shippingProviders[PROVIDER_ID]?.is_active).toBe(false);

    const provListRes = await fetch(`${baseUrl}/api/shipping-providers`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(provListRes.status).toBe(200);
    const provListJson = (await provListRes.json()) as {
      ok: boolean;
      providers: Array<{ id: string; nameEn: string; isActive: boolean }>;
    };
    expect(provListJson.providers[0]).toMatchObject({
      id: PROVIDER_ID,
      nameEn: 'J&T Express',
      isActive: false,
    });
  });
});
