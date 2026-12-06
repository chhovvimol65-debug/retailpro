import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeSha256Hex } from '@/src/lib/utils/reports';
import { ADMIN_MFA_REQUIRED_MESSAGES } from '@/src/modules/auth/server-guard';

const ADMIN_USER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_USER_ID = '12121212-1212-4121-8121-121212121212';
const ADMIN_ROLE_ID = '22222222-2222-4222-8222-222222222222';
const CASHIER_ROLE_ID = '23232323-2323-4232-8232-232323232323';
const PERM_ID = '24242424-2424-4242-8242-242424242424';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const BACKUP_ID = '44444444-4444-4444-8444-444444444444';
const EXPENSE_ID = '55555555-5555-4555-8555-555555555555';
const EXPENSE_CAT_ID = '56565656-5656-4565-8565-565656565656';
const PO_ID = '66666666-6666-4666-8666-666666666666';
const PAYMENT_ID = '77777777-7777-4777-8777-777777777777';
const PAYMENT_METHOD_ID = '88888888-8888-4888-8888-888888888888';
const CUSTOMER_ID = '99999999-9999-4999-8999-999999999999';
const SALE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const BACKUP_SNAPSHOT = {
  schemaVersion: 'phase-7',
  capturedAt: '2026-12-01T00:00:00.000Z',
  system_settings: [
    {
      store_name_en: 'RetailPro Store',
      store_name_km: 'ហាង RetailPro',
      brand_primary_hex: '#0F766E',
      receipt_paper_width_mm: 80,
    },
  ],
};
const BACKUP_CHECKSUM = computeSha256Hex(BACKUP_SNAPSHOT);

const ALL_ADMIN_PERMISSIONS = [
  'users.manage',
  'roles.manage',
  'settings.manage',
  'backups.manage',
  'expenses.view',
  'expenses.create',
  'expenses.approve',
  'purchases.view',
  'purchases.create',
  'purchases.approve',
  'pos.access',
  'sales.void',
  'payments.supplier.create',
  'reports.view',
  'audit.view',
];

interface MockState {
  expenseRow: {
    id: string;
    expense_number: string;
    status: string;
    requested_by: string;
    amount_usd: number;
  };
  poRow: {
    id: string;
    po_number: string;
    status: string;
    subtotal_usd: number;
    created_by: string;
  };
  targetUserPatch: Record<string, unknown> | null;
  systemSettingsRow: Record<string, unknown>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
}

const makeDefaultState = (): MockState => ({
  expenseRow: {
    id: EXPENSE_ID,
    expense_number: 'EXP-2026-00010',
    status: 'SUBMITTED',
    requested_by: ADMIN_USER_ID,
    amount_usd: 150,
  },
  poRow: {
    id: PO_ID,
    po_number: 'PO-2026-00010',
    status: 'SUBMITTED',
    subtotal_usd: 500,
    created_by: ADMIN_USER_ID,
  },
  targetUserPatch: null,
  systemSettingsRow: {
    id: 1,
    store_name_en: 'RetailPro Store',
    store_name_km: 'ហាង RetailPro',
    store_phone: null,
    store_email: null,
    store_address_en: null,
    store_address_km: null,
    logo_file_id: null,
    default_locale: 'km',
    default_currency: 'USD',
    functional_currency: 'USD',
    exchange_rate_usd_to_khr: 4100,
    default_theme: 'light',
    brand_primary_hex: '#0f766e',
    receipt_paper_width_mm: 80,
    receipt_header_en: null,
    receipt_header_km: null,
    receipt_footer_en: null,
    receipt_footer_km: null,
    receipt_show_logo: true,
    receipt_show_customer: true,
    receipt_show_seller: true,
    receipt_default_locale: 'km',
    self_approval_threshold_usd: null,
  },
  rpcCalls: [],
});

let mockState: MockState = makeDefaultState();
let tokenCounter = 0;

function makeFakeJwt(aal: 'aal1' | 'aal2'): string {
  tokenCounter += 1;
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: ADMIN_USER_ID,
      session_id: `sess-mfa-${tokenCounter}`,
      aal,
    }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  let insertPayload: Record<string, unknown> | Array<Record<string, unknown>> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let eqTargetUserId = false;
  let eqCashierRole = false;
  let hasIsDeletedNull = false;
  let hasCountOption = false;
  let hasNeq = false;

  const resolveResult = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'sess-row-1',
          revoked_at: null,
          last_active_at: new Date().toISOString(),
        },
        error: null,
      };
    }
    if (table === 'user_profiles') {
      if (hasCountOption) {
        return { count: 2, data: [{ id: ADMIN_USER_ID }], error: null };
      }
      if (hasNeq) {
        return { data: null, error: null };
      }
      if (eqTargetUserId) {
        if (updatePayload) {
          mockState.targetUserPatch = updatePayload;
        }
        return {
          data: {
            id: TARGET_USER_ID,
            username: 'cashier1',
            email: null,
            full_name_en: 'Cashier One',
            full_name_km: 'បេឡាករ',
            phone: null,
            role_id: CASHIER_ROLE_ID,
            is_active: true,
            roles: { role_key: 'cashier' },
          },
          error: null,
        };
      }
      return {
        data: {
          id: ADMIN_USER_ID,
          username: 'admin1',
          email: 'admin@retailpro.test',
          full_name_en: 'System Admin',
          full_name_km: 'អ្នកគ្រប់គ្រង',
          phone: null,
          role_id: ADMIN_ROLE_ID,
          is_active: true,
          preferred_locale: 'en',
          preferred_theme: 'light',
          roles: {
            role_key: 'admin',
            name_en: 'Admin',
            name_km: 'អ្នកគ្រប់គ្រង',
          },
        },
        error: null,
      };
    }
    if (table === 'roles') {
      if (insertPayload) {
        return { data: { id: '29292929-2929-4292-8292-292929292929' }, error: null };
      }
      return {
        data: {
          id: eqCashierRole ? CASHIER_ROLE_ID : ADMIN_ROLE_ID,
          role_key: eqCashierRole ? 'cashier' : 'manager',
          role_permissions: [{ permissions: { permission_key: 'pos.access' } }],
        },
        error: null,
      };
    }
    if (table === 'permissions') {
      return {
        data: [{ id: PERM_ID, permission_key: 'pos.access' }],
        error: null,
      };
    }
    if (table === 'role_permissions') {
      if (insertPayload || !hasIsDeletedNull) {
        return {
          data: ALL_ADMIN_PERMISSIONS.map((k) => ({
            permission_id: PERM_ID,
            permissions: { permission_key: k },
          })),
          error: null,
        };
      }
      return {
        data: ALL_ADMIN_PERMISSIONS.map((k) => ({
          permission_id: PERM_ID,
          permissions: { permission_key: k },
        })),
        error: null,
      };
    }
    if (table === 'user_permission_overrides') {
      return { data: [], error: null };
    }
    if (table === 'warehouses') {
      return { data: { id: WAREHOUSE_ID }, error: null };
    }
    if (table === 'system_settings') {
      if (updatePayload) {
        mockState.systemSettingsRow = {
          ...mockState.systemSettingsRow,
          ...updatePayload,
        };
      }
      return { data: mockState.systemSettingsRow, error: null };
    }
    if (table === 'backup_records') {
      if (insertPayload) {
        return {
          data: {
            id: '45454545-4545-4454-8454-454545454545',
            backup_code: 'DBKP-2026-00002',
            backup_scope: 'DATABASE',
            status: 'COMPLETED',
          },
          error: null,
        };
      }
      return {
        data: {
          id: BACKUP_ID,
          backup_code: 'DBKP-2026-00001',
          backup_scope: 'DATABASE',
          status: 'COMPLETED',
          checksum_sha256: BACKUP_CHECKSUM,
          schema_version: 'phase-7',
          snapshot_payload: BACKUP_SNAPSHOT,
        },
        error: null,
      };
    }
    if (table === 'backup_schedules') {
      return { data: { retention_days: 30 }, error: null };
    }
    if (table === 'restore_history') {
      return {
        data: {
          id: '46464646-4646-4464-8464-464646464646',
          backup_id: BACKUP_ID,
          status: 'COMPLETED',
        },
        error: null,
      };
    }
    if (table === 'expense_categories') {
      return { data: { id: EXPENSE_CAT_ID, is_active: true }, error: null };
    }
    if (table === 'expenses') {
      if (insertPayload && !Array.isArray(insertPayload)) {
        mockState.expenseRow = {
          ...mockState.expenseRow,
          status: String(insertPayload.status ?? 'DRAFT'),
          requested_by: String(insertPayload.requested_by ?? ADMIN_USER_ID),
          amount_usd: Number(insertPayload.amount_usd ?? 150),
        };
        return { data: mockState.expenseRow, error: null };
      }
      if (updatePayload) {
        mockState.expenseRow = { ...mockState.expenseRow, ...updatePayload } as MockState['expenseRow'];
        return { data: mockState.expenseRow, error: null };
      }
      return { data: mockState.expenseRow, error: null };
    }
    if (table === 'purchase_orders') {
      return { data: mockState.poRow, error: null };
    }
    if (table === 'payment_methods') {
      return {
        data: [
          {
            id: PAYMENT_METHOD_ID,
            affects_cash_session: false,
            is_active: true,
          },
        ],
        error: null,
      };
    }
    if (table === 'audit_logs') {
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
    upsert: () => chain,
    delete: () => chain,
    eq: (col?: string, val?: unknown) => {
      if (col === 'id' && val === TARGET_USER_ID) eqTargetUserId = true;
      if (col === 'id' && val === CASHIER_ROLE_ID) eqCashierRole = true;
      return chain;
    },
    neq: () => {
      hasNeq = true;
      return chain;
    },
    is: () => {
      hasIsDeletedNull = true;
      return chain;
    },
    in: () => chain,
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
        data: { user: { id: ADMIN_USER_ID } },
        error: null,
      }),
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    auth: {
      admin: {
        updateUserById: async () => ({ data: { user: { id: TARGET_USER_ID } }, error: null }),
      },
    },
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      if (fn === 'generate_next_document_number') {
        return { data: 'DOC-2026-00050', error: null };
      }
      if (fn === 'next_finance_doc_number') {
        return { data: 'EPAY-2026-00001', error: null };
      }
      if (fn === 'next_backup_code') {
        return { data: 'DBKP-2026-00002', error: null };
      }
      if (fn === 'approve_expense_atomic') {
        mockState.expenseRow.status = 'APPROVED';
        return { data: 'jnl-exp-1', error: null };
      }
      if (fn === 'approve_purchase_order') {
        mockState.poRow.status = 'APPROVED';
        return { data: [{ po_status: 'APPROVED', reserved_usd: 0 }], error: null };
      }
      if (fn === 'create_unified_payment_atomic') {
        return { data: PAYMENT_ID, error: null };
      }
      if (fn === 'reverse_unified_payment_atomic') {
        return { data: 'rev-jnl-1', error: null };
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
const originalEnforceAdminMfa = process.env.ENFORCE_ADMIN_MFA;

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
  invalidateStoreSettingsCache();
  mockState = makeDefaultState();
});

afterEach(() => {
  if (originalEnforceAdminMfa === undefined) {
    delete process.env.ENFORCE_ADMIN_MFA;
  } else {
    process.env.ENFORCE_ADMIN_MFA = originalEnforceAdminMfa;
  }
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

const systemSettingsPayload = {
  storeNameEn: 'RetailPro Store Updated',
  storeNameKm: 'ហាង RetailPro ថ្មី',
  defaultLocale: 'km',
  defaultCurrency: 'USD',
  exchangeRateUsdToKhr: 4100,
  defaultTheme: 'light',
  brandPrimaryHex: '#0F766E',
  receiptPaperWidthMm: 80,
};

const outboundPaymentPayload = {
  idempotencyKey: 'mfa-payment-test-key-0001',
  paymentScope: 'EXPENSE_PAYMENT',
  tenders: [
    {
      paymentMethodId: PAYMENT_METHOD_ID,
      currencyCode: 'USD',
      amountOriginal: 50,
    },
  ],
  allocations: [
    {
      expenseId: EXPENSE_ID,
      allocatedUsd: 50,
    },
  ],
};

describe('Task 2: ENFORCE_ADMIN_MFA (aal2) enforcement for sensitive admin actions', () => {
  it('blocks aal1 requests with 403 AUTH_FORBIDDEN (en & km messages) when ENFORCE_ADMIN_MFA=true', async () => {
    process.env.ENFORCE_ADMIN_MFA = 'true';
    const aal1Token = makeFakeJwt('aal1');

    // 1. Backup restore (check Khmer message via x-locale: km)
    const restoreRes = await fetch(`${baseUrl}/api/backups/${BACKUP_ID}/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
        'x-locale': 'km',
      },
      body: JSON.stringify({ confirmRestore: true }),
    });
    const restoreJson = (await restoreRes.json()) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    expect(restoreRes.status).toBe(403);
    expect(restoreJson.error.code).toBe('AUTH_FORBIDDEN');
    expect(restoreJson.error.message).toBe(ADMIN_MFA_REQUIRED_MESSAGES.km);

    // 2. Role creation & permission matrix change (English message via x-locale: en)
    const createRoleRes = await fetch(`${baseUrl}/api/roles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
        'x-locale': 'en',
      },
      body: JSON.stringify({
        roleKey: 'auditor',
        nameEn: 'Auditor',
        nameKm: 'សវនករ',
      }),
    });
    const createRoleJson = (await createRoleRes.json()) as {
      error: { code: string; message: string };
    };
    expect(createRoleRes.status).toBe(403);
    expect(createRoleJson.error.code).toBe('AUTH_FORBIDDEN');
    expect(createRoleJson.error.message).toBe(ADMIN_MFA_REQUIRED_MESSAGES.en);

    const rolePermsRes = await fetch(`${baseUrl}/api/roles/${CASHIER_ROLE_ID}/permissions`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ permissionKeys: ['pos.access'] }),
    });
    expect(rolePermsRes.status).toBe(403);

    // 3. User permission overrides & user role change / deactivation
    const overrideRes = await fetch(`${baseUrl}/api/users/${TARGET_USER_ID}/overrides`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ permissionKey: 'pos.access', effect: 'ALLOW' }),
    });
    expect(overrideRes.status).toBe(403);

    const roleChangeRes = await fetch(`${baseUrl}/api/users/${TARGET_USER_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ roleId: ADMIN_ROLE_ID }),
    });
    expect(roleChangeRes.status).toBe(403);

    const deactivateRes = await fetch(`${baseUrl}/api/users/${TARGET_USER_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ isActive: false }),
    });
    expect(deactivateRes.status).toBe(403);

    // 4. settings.manage write
    const settingsRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify(systemSettingsPayload),
    });
    expect(settingsRes.status).toBe(403);

    // 5. Admin self-approvals: expense, purchase order, payment disbursement & reversal
    const expApproveRes = await fetch(`${baseUrl}/api/expenses/${EXPENSE_ID}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
    });
    expect(expApproveRes.status).toBe(403);

    // Creating expense with submitImmediately on aal1 must NOT auto-approve
    const expCreateRes = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({
        categoryId: EXPENSE_CAT_ID,
        titleEn: 'Office Supplies',
        titleKm: 'សម្ភារៈការិយាល័យ',
        expenseDate: '2026-12-06',
        currencyCode: 'USD',
        amountOriginal: 75,
        submitImmediately: true,
      }),
    });
    const expCreateJson = (await expCreateRes.json()) as {
      ok: boolean;
      autoApproved: boolean;
    };
    expect(expCreateRes.status).toBe(201);
    expect(expCreateJson.autoApproved).toBe(false);
    expect(mockState.rpcCalls.some((c) => c.fn === 'approve_expense_atomic')).toBe(false);

    const poApproveRes = await fetch(`${baseUrl}/api/purchase-orders/${PO_ID}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
    });
    expect(poApproveRes.status).toBe(403);

    const paymentCreateRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify(outboundPaymentPayload),
    });
    expect(paymentCreateRes.status).toBe(403);

    const paymentReverseRes = await fetch(`${baseUrl}/api/payments/${PAYMENT_ID}/reverse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ reason: 'Wrong amount entered' }),
    });
    expect(paymentReverseRes.status).toBe(403);
  });

  it('allows aal2 requests across all sensitive admin endpoints when ENFORCE_ADMIN_MFA=true', async () => {
    process.env.ENFORCE_ADMIN_MFA = 'true';
    const aal2Token = makeFakeJwt('aal2');

    const restoreRes = await fetch(`${baseUrl}/api/backups/${BACKUP_ID}/restore`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify({ confirmRestore: true }),
    });
    expect(restoreRes.status).toBe(200);

    const createRoleRes = await fetch(`${baseUrl}/api/roles`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify({
        roleKey: 'auditor',
        nameEn: 'Auditor',
        nameKm: 'សវនករ',
      }),
    });
    expect(createRoleRes.status).toBe(201);

    const rolePermsRes = await fetch(`${baseUrl}/api/roles/${CASHIER_ROLE_ID}/permissions`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify({ permissionKeys: ['pos.access'] }),
    });
    expect(rolePermsRes.status).toBe(200);

    const deactivateRes = await fetch(`${baseUrl}/api/users/${TARGET_USER_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify({ isActive: false }),
    });
    expect(deactivateRes.status).toBe(200);

    const settingsRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify(systemSettingsPayload),
    });
    expect(settingsRes.status).toBe(200);

    const expApproveRes = await fetch(`${baseUrl}/api/expenses/${EXPENSE_ID}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal2Token}` },
    });
    expect(expApproveRes.status).toBe(200);

    const expCreateRes = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify({
        categoryId: EXPENSE_CAT_ID,
        titleEn: 'Packaging Tape',
        titleKm: 'ស្កុតវេចខ្ចប់',
        expenseDate: '2026-12-06',
        currencyCode: 'USD',
        amountOriginal: 40,
        submitImmediately: true,
      }),
    });
    const expCreateJson = (await expCreateRes.json()) as { autoApproved: boolean };
    expect(expCreateRes.status).toBe(201);
    expect(expCreateJson.autoApproved).toBe(true);

    const poApproveRes = await fetch(`${baseUrl}/api/purchase-orders/${PO_ID}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal2Token}` },
    });
    expect(poApproveRes.status).toBe(200);

    const paymentCreateRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify(outboundPaymentPayload),
    });
    expect(paymentCreateRes.status).toBe(201);

    const paymentReverseRes = await fetch(`${baseUrl}/api/payments/${PAYMENT_ID}/reverse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal2Token}`,
      },
      body: JSON.stringify({ reason: 'Wrong amount entered' }),
    });
    expect(paymentReverseRes.status).toBe(200);
  });

  it('preserves old behavior (allows aal1) when ENFORCE_ADMIN_MFA is false', async () => {
    process.env.ENFORCE_ADMIN_MFA = 'false';
    const aal1Token = makeFakeJwt('aal1');

    const settingsRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify(systemSettingsPayload),
    });
    expect(settingsRes.status).toBe(200);

    const expApproveRes = await fetch(`${baseUrl}/api/expenses/${EXPENSE_ID}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
    });
    expect(expApproveRes.status).toBe(200);

    const poApproveRes = await fetch(`${baseUrl}/api/purchase-orders/${PO_ID}/approve`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${aal1Token}` },
    });
    expect(poApproveRes.status).toBe(200);

    const paymentReverseRes = await fetch(`${baseUrl}/api/payments/${PAYMENT_ID}/reverse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ reason: 'Wrong amount entered' }),
    });
    expect(paymentReverseRes.status).toBe(200);
  });

  it('still allows non-sensitive edits (profile name update, inbound customer receipt) on aal1 even when flag is on', async () => {
    process.env.ENFORCE_ADMIN_MFA = 'true';
    const aal1Token = makeFakeJwt('aal1');

    const profileEditRes = await fetch(`${baseUrl}/api/users/${TARGET_USER_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({ fullNameEn: 'Cashier Updated Name' }),
    });
    expect(profileEditRes.status).toBe(200);

    const inboundReceiptRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aal1Token}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'mfa-inbound-receipt-0001',
        paymentScope: 'CUSTOMER_RECEIPT',
        customerId: CUSTOMER_ID,
        tenders: [
          {
            paymentMethodId: PAYMENT_METHOD_ID,
            currencyCode: 'USD',
            amountOriginal: 25,
          },
        ],
        allocations: [
          {
            saleId: SALE_ID,
            allocatedUsd: 25,
          },
        ],
      }),
    });
    expect(inboundReceiptRes.status).toBe(201);
  });
});
