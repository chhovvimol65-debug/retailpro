import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const SUPPLIER_ID = '33333333-3333-4333-8333-333333333333';
const RECEIPT_ID = '44444444-4444-4444-8444-444444444444';
const SHIPMENT_ID = '55555555-5555-4555-8555-555555555555';
const CASH_METHOD_ID = '66666666-6666-4666-8666-666666666666';
const BANK_METHOD_ID = '77777777-7777-4777-8777-777777777777';
const CASH_SESSION_ID = '88888888-8888-4888-8888-888888888888';
const SALE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SALE_ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PAYMENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const RETURN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

interface MockState {
  roleKey: string;
  rolePermissions: string[];
  cashSessionRow: { id: string; status: string; opened_by: string } | null;
  recordedPaymentScopeFilter: { op: 'eq' | 'in'; value: unknown } | null;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
}

const mockState: MockState = {
  roleKey: 'stock_keeper',
  rolePermissions: ['purchases.view', 'purchases.create'],
  cashSessionRow: {
    id: CASH_SESSION_ID,
    status: 'OPEN',
    opened_by: USER_ID,
  },
  recordedPaymentScopeFilter: null,
  rpcCalls: [],
};

function makeFakeJwt(sessionId = 'sess-phase6'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: sessionId })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const filters: Record<string, unknown> = {};
  let headCount = false;

  const resolveResult = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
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
          username: 'test_actor',
          email: 'actor@retailpro.test',
          full_name_en: 'Test Actor',
          full_name_km: 'អ្នកសាកល្បង',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'en',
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
    if (table === 'stock_count_sessions') {
      return { count: 0, data: null, error: null };
    }
    if (table === 'warehouses') {
      return { data: { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, error: null };
    }
    if (table === 'system_settings') {
      return { data: { exchange_rate_usd_to_khr: 4100 }, error: null };
    }
    if (table === 'payment_methods') {
      return {
        data: [
          { id: CASH_METHOD_ID, affects_cash_session: true, is_active: true },
          { id: BANK_METHOD_ID, affects_cash_session: false, is_active: true },
        ],
        error: null,
      };
    }
    if (table === 'cash_sessions') {
      return { data: mockState.cashSessionRow, error: null };
    }
    if (table === 'payments') {
      return { data: [], error: null };
    }
    if (table === 'purchase_shipments') {
      return {
        data: {
          id: SHIPMENT_ID,
          shop_share_usd: 100,
          paid_usd: 0,
        },
        error: null,
      };
    }
    if (table === 'shipping_payments') {
      return {
        data: {
          id: '12121212-1212-4121-8121-121212121212',
          payment_number: 'SHIPPAY-2026-00001',
          amount_usd: 25,
        },
        error: null,
      };
    }
    if (table === 'sales_returns') {
      return { data: { return_number: 'SRET-2026-00001' }, error: null };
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
    insert: () => chain,
    update: () => chain,
    order: () => chain,
    limit: () => chain,
    is: () => chain,
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      if (table === 'payments' && col === 'payment_scope') {
        mockState.recordedPaymentScopeFilter = { op: 'eq', value: val };
      }
      return chain;
    },
    in: (col: string, val: unknown) => {
      filters[col] = val;
      if (table === 'payments' && col === 'payment_scope') {
        mockState.recordedPaymentScopeFilter = { op: 'in', value: val };
      }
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
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      if (fn === 'next_finance_doc_number' || fn === 'generate_next_document_number') {
        return { data: 'DOC-2026-00001', error: null };
      }
      if (fn === 'create_unified_payment_atomic') {
        return { data: PAYMENT_ID, error: null };
      }
      if (fn === 'create_sales_return_atomic') {
        return { data: RETURN_ID, error: null };
      }
      if (fn === 'close_cash_session') {
        return { data: { sessionId: CASH_SESSION_ID }, error: null };
      }
      return { data: null, error: null };
    },
  }),
}));

import { createApp } from '@/server';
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
  mockState.roleKey = 'stock_keeper';
  mockState.rolePermissions = ['purchases.view', 'purchases.create'];
  mockState.cashSessionRow = {
    id: CASH_SESSION_ID,
    status: 'OPEN',
    opened_by: USER_ID,
  };
  mockState.recordedPaymentScopeFilter = null;
  mockState.rpcCalls = [];
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('RetailPro Points 4 & 6 — Payment Segregation & Cash Session Guards', () => {
  it('blocks stock_keeper (purchases.create) from posting supplier/shipping disbursements and reading customer receipts', async () => {
    const token = makeFakeJwt();

    const supPayRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'pay-sup-stock-keeper-01',
        paymentScope: 'SUPPLIER_PAYABLE',
        supplierId: SUPPLIER_ID,
        paymentDate: '2026-11-30',
        currencyCode: 'USD',
        tenders: [{ paymentMethodId: BANK_METHOD_ID, currencyCode: 'USD', amountOriginal: 50 }],
        allocations: [{ purchaseReceiptId: RECEIPT_ID, allocatedUsd: 50 }],
      }),
    });
    expect(supPayRes.status).toBe(403);
    expect(((await supPayRes.json()) as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');

    const shipPayRes = await fetch(`${baseUrl}/api/purchase-shipments/${SHIPMENT_ID}/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        currencyCode: 'USD',
        amount: 25,
        paymentMethod: 'BANK_TRANSFER',
      }),
    });
    expect(shipPayRes.status).toBe(403);
    expect(((await shipPayRes.json()) as { error: { code: string } }).error.code).toBe('AUTH_FORBIDDEN');

    const readCustRes = await fetch(`${baseUrl}/api/payments?scope=CUSTOMER_RECEIPT`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(readCustRes.status).toBe(403);

    const readOwnRes = await fetch(`${baseUrl}/api/payments`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(readOwnRes.status).toBe(200);
    expect(mockState.recordedPaymentScopeFilter).toEqual({
      op: 'in',
      value: ['SUPPLIER_PAYABLE', 'SHIPPING_PAYMENT'],
    });
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it('isolates cashier GET /api/payments to CUSTOMER_RECEIPT only and blocks unauthorized scope queries', async () => {
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access'];
    const token = makeFakeJwt();

    const okRes = await fetch(`${baseUrl}/api/payments`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(okRes.status).toBe(200);
    expect(mockState.recordedPaymentScopeFilter).toEqual({
      op: 'eq',
      value: 'CUSTOMER_RECEIPT',
    });

    const forbiddenRes = await fetch(`${baseUrl}/api/payments?scope=SUPPLIER_PAYABLE`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(forbiddenRes.status).toBe(403);
    expect(((await forbiddenRes.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );
  });

  it('allows payments.supplier.create holder to disburse supplier & shipping payments', async () => {
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['purchases.view', 'payments.supplier.create'];
    const token = makeFakeJwt();

    const supPayRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'pay-sup-manager-01',
        paymentScope: 'SUPPLIER_PAYABLE',
        supplierId: SUPPLIER_ID,
        paymentDate: '2026-11-30',
        currencyCode: 'USD',
        tenders: [{ paymentMethodId: BANK_METHOD_ID, currencyCode: 'USD', amountOriginal: 50 }],
        allocations: [{ purchaseReceiptId: RECEIPT_ID, allocatedUsd: 50 }],
      }),
    });
    expect(supPayRes.status).toBe(201);
    expect(mockState.rpcCalls.some((c) => c.fn === 'create_unified_payment_atomic')).toBe(true);

    const shipPayRes = await fetch(`${baseUrl}/api/purchase-shipments/${SHIPMENT_ID}/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        currencyCode: 'USD',
        amount: 25,
        paymentMethod: 'BANK_TRANSFER',
      }),
    });
    expect(shipPayRes.status).toBe(201);
  });

  it('requires an owned open cashSessionId for drawer tenders in POST /api/payments and cash refunds in POST /api/sales-returns', async () => {
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access'];
    const token = makeFakeJwt();

    // 1. POST /api/payments with cash-drawer tender without session -> 400
    const missingDrawerSess = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'pay-cust-cash-no-session',
        paymentScope: 'CUSTOMER_RECEIPT',
        customerId: SUPPLIER_ID,
        paymentDate: '2026-11-30',
        currencyCode: 'USD',
        tenders: [{ paymentMethodId: CASH_METHOD_ID, currencyCode: 'USD', amountOriginal: 25 }],
        allocations: [{ saleId: SALE_ID, allocatedUsd: 25 }],
      }),
    });
    expect(missingDrawerSess.status).toBe(400);
    expect(((await missingDrawerSess.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // 2. POST /api/payments with another user's cashSessionId -> 403
    mockState.cashSessionRow = {
      id: CASH_SESSION_ID,
      status: 'OPEN',
      opened_by: OTHER_USER_ID,
    };
    const foreignDrawerSess = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'pay-cust-cash-foreign-session',
        paymentScope: 'CUSTOMER_RECEIPT',
        customerId: SUPPLIER_ID,
        cashSessionId: CASH_SESSION_ID,
        paymentDate: '2026-11-30',
        currencyCode: 'USD',
        tenders: [{ paymentMethodId: CASH_METHOD_ID, currencyCode: 'USD', amountOriginal: 25 }],
        allocations: [{ saleId: SALE_ID, allocatedUsd: 25 }],
      }),
    });
    expect(foreignDrawerSess.status).toBe(403);
    expect(((await foreignDrawerSess.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );

    // 3. POST /api/sales-returns with cash refund and missing session -> 400
    const missingRetSess = await fetch(`${baseUrl}/api/sales-returns`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        saleId: SALE_ID,
        reason: 'Customer changed mind',
        items: [
          {
            saleItemId: SALE_ITEM_ID,
            stockCondition: 'AVAILABLE',
            quantityPcs: 1,
            refundUsd: 10,
            debtReductionUsd: 0,
          },
        ],
      }),
    });
    expect(missingRetSess.status).toBe(400);
    expect(((await missingRetSess.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );
  });

  it('blocks cashier from closing another user session while allowing sales.void manager', async () => {
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access'];
    mockState.cashSessionRow = {
      id: CASH_SESSION_ID,
      status: 'OPEN',
      opened_by: OTHER_USER_ID,
    };
    const token = makeFakeJwt();

    const deniedClose = await fetch(`${baseUrl}/api/cash-sessions/${CASH_SESSION_ID}/close`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ actualUsd: 100, actualKhr: 400000 }),
    });
    expect(deniedClose.status).toBe(403);
    expect(((await deniedClose.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );

    invalidateAuthCache();
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'sales.void'];
    const managerClose = await fetch(`${baseUrl}/api/cash-sessions/${CASH_SESSION_ID}/close`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ actualUsd: 100, actualKhr: 400000 }),
    });
    expect(managerClose.status).toBe(200);
    expect(mockState.rpcCalls.some((c) => c.fn === 'close_cash_session')).toBe(true);
  });
});
