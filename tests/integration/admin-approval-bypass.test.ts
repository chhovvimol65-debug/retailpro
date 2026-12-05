import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
const LOCATION_ID = '34343434-3434-4343-8343-343434343434';
const VARIANT_ID = '44444444-4444-4444-8444-444444444444';
const CATEGORY_ID = '45454545-4545-4454-8454-454545454545';
const REASON_ID = '46464646-4646-4464-8464-464646464646';
const SUPPLIER_ID = '47474747-4747-4474-8474-474747474747';
const ADJ_ID = '55555555-5555-4555-8555-555555555555';
const PO_ID = '66666666-6666-4666-8666-666666666666';
const REV_ID = '77777777-7777-4777-8777-777777777777';
const SALE_ID = '88888888-8888-4888-8888-888888888888';
const VOID_REQ_ID = '99999999-9999-4999-8999-999999999999';
const EXPENSE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EXPENSE_CAT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

interface MockState {
  roleKey: string;
  rolePermissions: string[];
  adjustmentRow: {
    id: string;
    adjustment_number: string;
    adjustment_kind: string;
    status: string;
    posted_at: string | null;
    requested_by: string;
    fx_rate_snapshot: number;
    total_shortage_usd: number;
    total_surplus_usd: number;
    reason_snapshot: Record<string, unknown>;
    notes: string | null;
    stock_adjustment_items: Array<Record<string, unknown>>;
  };
  poRow: {
    id: string;
    po_number: string;
    status: string;
    currency_code: 'USD' | 'KHR';
    fx_rate_snapshot: number;
    subtotal_usd: number;
    reserved_budget_usd: number;
    budget_id: string | null;
    revision_number: number;
    created_by: string;
  };
  revisionRow: {
    id: string;
    purchase_order_id: string;
    revision_number: number;
    status: string;
    reason: string;
    previous_subtotal_usd: number;
    proposed_subtotal_usd: number;
    proposed_items: Array<Record<string, unknown>>;
    requested_by: string;
  };
  voidReqRow: {
    id: string;
    void_number: string;
    sale_id: string;
    status: string;
    requested_by: string;
    requires_admin_approval: boolean;
    sale_total_usd: number;
  };
  expenseRow: {
    id: string;
    expense_number: string;
    status: string;
    requested_by: string;
    amount_usd: number;
  };
  systemSettingsRow: {
    id: number;
    store_name_en: string;
    store_name_km: string;
    store_phone: string | null;
    store_email: string | null;
    store_address_en: string | null;
    store_address_km: string | null;
    logo_file_id: string | null;
    default_locale: 'km' | 'en';
    default_currency: 'USD' | 'KHR';
    functional_currency: 'USD';
    exchange_rate_usd_to_khr: number;
    default_theme: 'light' | 'dark';
    brand_primary_hex: string;
    receipt_paper_width_mm: 58 | 80;
    receipt_header_en: string | null;
    receipt_header_km: string | null;
    receipt_footer_en: string | null;
    receipt_footer_km: string | null;
    receipt_show_logo: boolean;
    receipt_show_customer: boolean;
    receipt_show_seller: boolean;
    receipt_default_locale: 'km' | 'en';
    self_approval_threshold_usd: number | null;
  };
  selfApprovalRows: Record<string, Array<Record<string, unknown>>>;
  auditLogs: Array<Record<string, unknown>>;
  rpcCalls: Array<{ fn: string; args: Record<string, unknown> }>;
}

const makeDefaultState = (): MockState => ({
  roleKey: 'admin',
  rolePermissions: [
    'inventory.view',
    'inventory.adjust',
    'inventory.approve',
    'purchases.view',
    'purchases.create',
    'purchases.approve',
    'sales.view',
    'sales.void',
    'expenses.view',
    'expenses.create',
    'expenses.approve',
    'reports.view',
    'audit.view',
    'settings.manage',
  ],
  adjustmentRow: {
    id: ADJ_ID,
    adjustment_number: 'ADJ-2026-00001',
    adjustment_kind: 'OPENING_STOCK',
    status: 'PENDING_APPROVAL',
    posted_at: null,
    requested_by: USER_ID,
    fx_rate_snapshot: 4100,
    total_shortage_usd: 0,
    total_surplus_usd: 100,
    reason_snapshot: { code: 'OPENING_INIT', nameEn: 'Opening Stock', nameKm: 'ស្តុកបើកដំបូង' },
    notes: 'Initial stock',
    stock_adjustment_items: [
      {
        variant_id: VARIANT_ID,
        location_id: LOCATION_ID,
        stock_condition: 'AVAILABLE',
        quantity_delta_pcs: 10,
        unit_cost_usd_snapshot: 10,
        reason_id: REASON_ID,
        reason_snapshot: { code: 'OPENING_INIT' },
      },
    ],
  },
  poRow: {
    id: PO_ID,
    po_number: 'PO-2026-00001',
    status: 'APPROVED',
    currency_code: 'USD',
    fx_rate_snapshot: 4100,
    subtotal_usd: 100,
    reserved_budget_usd: 0,
    budget_id: null,
    revision_number: 1,
    created_by: USER_ID,
  },
  revisionRow: {
    id: REV_ID,
    purchase_order_id: PO_ID,
    revision_number: 2,
    status: 'PENDING_APPROVAL',
    reason: 'Adjust unit cost',
    previous_subtotal_usd: 100,
    proposed_subtotal_usd: 120,
    proposed_items: [
      {
        variantId: VARIANT_ID,
        orderedQtyPcs: 10,
        unitCostUsd: 12,
        unitCostKhr: 49200,
        lineTotalUsd: 120,
        notes: null,
      },
    ],
    requested_by: USER_ID,
  },
  voidReqRow: {
    id: VOID_REQ_ID,
    void_number: 'VOID-2026-00001',
    sale_id: SALE_ID,
    status: 'PENDING_APPROVAL',
    requested_by: USER_ID,
    requires_admin_approval: true,
    sale_total_usd: 250,
  },
  expenseRow: {
    id: EXPENSE_ID,
    expense_number: 'EXP-2026-00001',
    status: 'SUBMITTED',
    requested_by: USER_ID,
    amount_usd: 45,
  },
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
  selfApprovalRows: {},
  auditLogs: [],
  rpcCalls: [],
});

let mockState: MockState = makeDefaultState();

function makeFakeJwt(sessionId = 'sess-admin-bypass'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: USER_ID, session_id: sessionId })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  let insertPayload: Record<string, unknown> | Array<Record<string, unknown>> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let headCount = false;
  let hasNotApprovedByFilter = false;
  let hasInFilter = false;

  const resolveResult = () => {
    if (hasNotApprovedByFilter) {
      return { data: mockState.selfApprovalRows[table] ?? [], error: null };
    }
    if (table === 'user_sessions') {
      return {
        data: {
          id: '12121212-1212-4121-8121-121212121212',
          revoked_at: null,
          last_active_at: new Date().toISOString(),
        },
        error: null,
      };
    }
    if (table === 'user_profiles') {
      const profileObj = {
        id: USER_ID,
        username: 'actor',
        email: 'actor@retailpro.test',
        full_name_en: 'Test Actor',
        full_name_km: 'អ្នកប្រើប្រាស់សាកល្បង',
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
      };
      return {
        data: hasInFilter ? [profileObj] : profileObj,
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
      return { data: { id: WAREHOUSE_ID }, error: null };
    }
    if (table === 'system_settings') {
      if (updatePayload) {
        mockState.systemSettingsRow = {
          ...mockState.systemSettingsRow,
          ...updatePayload,
        } as MockState['systemSettingsRow'];
      }
      return { data: mockState.systemSettingsRow, error: null };
    }
    if (table === 'variance_reasons') {
      return {
        data: {
          id: REASON_ID,
          code: 'OPENING_INIT',
          name_en: 'Opening Stock',
          name_km: 'ស្តុកបើកដំបូង',
          financial_treatment: 'NO_FINANCIAL_POSTING',
        },
        error: null,
      };
    }
    if (table === 'product_variants') {
      return {
        data: [
          {
            id: VARIANT_ID,
            current_wac_usd: 10,
            products: { category_id: CATEGORY_ID },
          },
        ],
        error: null,
      };
    }
    if (table === 'stock_adjustment_rules') {
      return { data: [], error: null };
    }
    if (table === 'stock_adjustments') {
      if (insertPayload && !Array.isArray(insertPayload)) {
        mockState.adjustmentRow = {
          ...mockState.adjustmentRow,
          status: String(insertPayload.status ?? 'PENDING_APPROVAL'),
          posted_at: null,
          requested_by: String(insertPayload.requested_by ?? USER_ID),
        };
        return { data: mockState.adjustmentRow, error: null };
      }
      if (updatePayload) {
        mockState.adjustmentRow = { ...mockState.adjustmentRow, ...updatePayload } as MockState['adjustmentRow'];
        return { data: mockState.adjustmentRow, error: null };
      }
      return { data: mockState.adjustmentRow, error: null };
    }
    if (table === 'stock_adjustment_items') {
      return { data: mockState.adjustmentRow.stock_adjustment_items, error: null };
    }
    if (table === 'purchase_orders') {
      if (insertPayload && !Array.isArray(insertPayload)) {
        mockState.poRow = {
          ...mockState.poRow,
          status: String(insertPayload.status ?? 'DRAFT'),
          created_by: String(insertPayload.created_by ?? USER_ID),
        };
        return { data: mockState.poRow, error: null };
      }
      if (updatePayload) {
        mockState.poRow = { ...mockState.poRow, ...updatePayload } as MockState['poRow'];
        return { data: mockState.poRow, error: null };
      }
      return { data: mockState.poRow, error: null };
    }
    if (table === 'purchase_order_items') {
      return {
        data: [
          {
            id: '48484848-4848-4484-8484-484848484848',
            variant_id: VARIANT_ID,
            received_qty_pcs: 0,
            ordered_qty_pcs: 10,
          },
        ],
        error: null,
      };
    }
    if (table === 'purchase_order_revisions') {
      if (headCount) return { count: 0, data: null, error: null };
      if (insertPayload && !Array.isArray(insertPayload)) {
        mockState.revisionRow = {
          ...mockState.revisionRow,
          status: String(insertPayload.status ?? 'PENDING_APPROVAL'),
          requested_by: String(insertPayload.requested_by ?? USER_ID),
        };
        return { data: mockState.revisionRow, error: null };
      }
      if (updatePayload) {
        mockState.revisionRow = { ...mockState.revisionRow, ...updatePayload } as MockState['revisionRow'];
        return { data: mockState.revisionRow, error: null };
      }
      return { data: mockState.revisionRow, error: null };
    }
    if (table === 'sales') {
      if (updatePayload) {
        return { data: { id: SALE_ID, ...updatePayload }, error: null };
      }
      return {
        data: {
          id: SALE_ID,
          invoice_number: 'INV-2026-0001',
          total_usd: 250,
          status: 'COMPLETED',
          paid_usd: 250,
          outstanding_usd: 0,
          delivery_status: null,
        },
        error: null,
      };
    }
    if (table === 'void_approval_thresholds') {
      return {
        data: [
          {
            id: '49494949-4949-4494-8494-494949494949',
            role_id: null,
            transaction_type: 'SALE_VOID',
            auto_approve_max_usd: 0,
            requires_admin_above_usd: 50,
            is_active: true,
          },
        ],
        error: null,
      };
    }
    if (table === 'sale_void_requests') {
      if (insertPayload && !Array.isArray(insertPayload)) {
        mockState.voidReqRow = {
          ...mockState.voidReqRow,
          requested_by: String(insertPayload.requested_by ?? USER_ID),
          requires_admin_approval: Boolean(insertPayload.requires_admin_approval),
        };
        return { data: mockState.voidReqRow, error: null };
      }
      if (updatePayload) {
        mockState.voidReqRow = { ...mockState.voidReqRow, ...updatePayload } as MockState['voidReqRow'];
        return { data: mockState.voidReqRow, error: null };
      }
      return { data: mockState.voidReqRow, error: null };
    }
    if (table === 'expense_categories') {
      return { data: { id: EXPENSE_CAT_ID, is_active: true }, error: null };
    }
    if (table === 'expenses') {
      if (insertPayload && !Array.isArray(insertPayload)) {
        mockState.expenseRow = {
          ...mockState.expenseRow,
          status: String(insertPayload.status ?? 'DRAFT'),
          requested_by: String(insertPayload.requested_by ?? USER_ID),
        };
        return { data: mockState.expenseRow, error: null };
      }
      if (updatePayload) {
        mockState.expenseRow = { ...mockState.expenseRow, ...updatePayload } as MockState['expenseRow'];
        return { data: mockState.expenseRow, error: null };
      }
      return { data: mockState.expenseRow, error: null };
    }
    if (table === 'audit_logs') {
      if (insertPayload) {
        const items = Array.isArray(insertPayload) ? insertPayload : [insertPayload];
        mockState.auditLogs.push(...items);
      }
      return { data: null, error: null };
    }
    return headCount ? { count: 0, data: null, error: null } : { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string; head?: boolean }) => {
      if (opts?.head) headCount = true;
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
    delete: () => chain,
    eq: () => chain,
    neq: () => chain,
    gte: () => chain,
    lte: () => chain,
    not: (col?: string) => {
      if (col === 'approved_by') hasNotApprovedByFilter = true;
      return chain;
    },
    in: () => {
      hasInFilter = true;
      return chain;
    },
    is: () => chain,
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
    },
  }),
  createServerAdminSupabaseClient: () => ({
    from: (table: string) => createQueryChain(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      if (fn === 'generate_next_document_number') {
        return { data: 'DOC-2026-00099', error: null };
      }
      if (fn === 'apply_stock_movement') {
        return { data: 'mov-id', error: null };
      }
      if (fn === 'approve_purchase_order') {
        mockState.poRow.status = 'APPROVED';
        return { data: [{ po_status: 'APPROVED', reserved_usd: 0 }], error: null };
      }
      if (fn === 'approve_or_execute_sale_void') {
        mockState.voidReqRow.status = 'APPROVED';
        return { data: SALE_ID, error: null };
      }
      if (fn === 'approve_expense_atomic') {
        mockState.expenseRow.status = 'APPROVED';
        return { data: 'jnl-id', error: null };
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

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err);
      else resolve();
    });
  });
});

describe('Admin Auto-Approve & Self-Approval Bypass vs Non-Admin Separation of Duties', () => {
  it('auto-approves Stock Adjustments for admin on submit, while non-admin remains pending and blocked from self-approval', async () => {
    const token = makeFakeJwt();

    // 1. Admin creates adjustment with autoSubmit: true -> autoApproved & stock movement applied
    mockState.roleKey = 'admin';
    const adminCreateRes = await fetch(`${baseUrl}/api/inventory/adjustments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        adjustmentKind: 'OPENING_STOCK',
        reasonId: REASON_ID,
        autoSubmit: true,
        items: [
          {
            variantId: VARIANT_ID,
            locationId: LOCATION_ID,
            stockCondition: 'AVAILABLE',
            quantityDeltaPcs: 10,
            unitCostUsd: 10,
          },
        ],
      }),
    });
    const adminCreateJson = (await adminCreateRes.json()) as {
      ok: boolean;
      autoApproved: boolean;
    };
    expect(adminCreateRes.status).toBe(201);
    expect(adminCreateJson.ok).toBe(true);
    expect(adminCreateJson.autoApproved).toBe(true);
    expect(mockState.adjustmentRow.status).toBe('APPROVED');
    expect(mockState.rpcCalls.some((c) => c.fn === 'apply_stock_movement')).toBe(true);

    // 2. Manager creates adjustment with autoSubmit: true -> stays PENDING_APPROVAL, no movement yet
    mockState = makeDefaultState();
    mockState.roleKey = 'manager';
    const mgrCreateRes = await fetch(`${baseUrl}/api/inventory/adjustments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        adjustmentKind: 'OPENING_STOCK',
        reasonId: REASON_ID,
        autoSubmit: true,
        items: [
          {
            variantId: VARIANT_ID,
            locationId: LOCATION_ID,
            stockCondition: 'AVAILABLE',
            quantityDeltaPcs: 10,
            unitCostUsd: 10,
          },
        ],
      }),
    });
    const mgrCreateJson = (await mgrCreateRes.json()) as {
      ok: boolean;
      autoApproved: boolean;
    };
    expect(mgrCreateRes.status).toBe(201);
    expect(mgrCreateJson.autoApproved).toBe(false);
    expect(mockState.adjustmentRow.status).toBe('PENDING_APPROVAL');
    expect(mockState.rpcCalls.some((c) => c.fn === 'apply_stock_movement')).toBe(false);

    // 3. Manager trying to approve own adjustment -> 403 SELF_APPROVAL_FORBIDDEN
    const mgrApproveRes = await fetch(`${baseUrl}/api/inventory/adjustments/${ADJ_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const mgrApproveJson = (await mgrApproveRes.json()) as { ok: boolean; error: { code: string } };
    expect(mgrApproveRes.status).toBe(403);
    expect(mgrApproveJson.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

    // 4. Admin approving own pending adjustment -> succeeds
    mockState.roleKey = 'admin';
    const adminApproveRes = await fetch(`${baseUrl}/api/inventory/adjustments/${ADJ_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    expect(adminApproveRes.status).toBe(200);
    expect(mockState.adjustmentRow.status).toBe('APPROVED');
  });

  it('auto-approves PO creation/revision for admin while blocking non-admin self-approval on PO revisions', async () => {
    const token = makeFakeJwt();

    // Admin creates PO with submitImmediately: true -> autoApproved
    mockState.roleKey = 'admin';
    const poRes = await fetch(`${baseUrl}/api/purchase-orders`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        supplierId: SUPPLIER_ID,
        currencyCode: 'USD',
        submitImmediately: true,
        items: [{ variantId: VARIANT_ID, orderedQtyPcs: 10, unitCost: 10 }],
      }),
    });
    const poJson = (await poRes.json()) as {
      ok: boolean;
      autoApproved: boolean;
      purchaseOrder: { status: string };
    };
    expect(poRes.status).toBe(201);
    expect(poJson.autoApproved).toBe(true);
    expect(poJson.purchaseOrder.status).toBe('APPROVED');
    expect(mockState.rpcCalls.some((c) => c.fn === 'approve_purchase_order')).toBe(true);

    // Admin creates PO revision -> autoApproved immediately
    const revRes = await fetch(`${baseUrl}/api/purchase-orders/${PO_ID}/revisions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        reason: 'Supplier price update',
        items: [{ variantId: VARIANT_ID, orderedQtyPcs: 10, unitCost: 12 }],
      }),
    });
    const revJson = (await revRes.json()) as {
      ok: boolean;
      autoApproved: boolean;
      revision: { status: string };
    };
    expect(revRes.status).toBe(201);
    expect(revJson.autoApproved).toBe(true);
    expect(revJson.revision.status).toBe('APPROVED');

    // Manager trying to self-approve a pending PO revision -> 403 SELF_APPROVAL_FORBIDDEN
    mockState = makeDefaultState();
    mockState.roleKey = 'manager';
    const mgrRevApprove = await fetch(`${baseUrl}/api/purchase-order-revisions/${REV_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const mgrRevJson = (await mgrRevApprove.json()) as { ok: boolean; error: { code: string } };
    expect(mgrRevApprove.status).toBe(403);
    expect(mgrRevJson.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
  });

  it('auto-executes over-threshold Sale Void and auto-approves Expenses for admin while enforcing non-admin guards', async () => {
    const token = makeFakeJwt();

    // Admin requests void on $250 sale (threshold $50, autoApproveMax $0) -> autoExecuted: true
    mockState.roleKey = 'admin';
    const adminVoidRes = await fetch(`${baseUrl}/api/sales/${SALE_ID}/void-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: 'Wrong order entered' }),
    });
    const adminVoidJson = (await adminVoidRes.json()) as {
      ok: boolean;
      autoExecuted: boolean;
    };
    expect(adminVoidRes.status).toBe(201);
    expect(adminVoidJson.autoExecuted).toBe(true);
    expect(mockState.rpcCalls.some((c) => c.fn === 'approve_or_execute_sale_void')).toBe(true);

    // Admin creates expense with submitImmediately -> autoApproved: true
    const adminExpRes = await fetch(`${baseUrl}/api/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        categoryId: EXPENSE_CAT_ID,
        titleEn: 'Electricity Bill',
        titleKm: 'ថ្លៃអគ្គិសនី',
        expenseDate: '2026-12-01',
        currencyCode: 'USD',
        amountOriginal: 45,
        submitImmediately: true,
      }),
    });
    const adminExpJson = (await adminExpRes.json()) as {
      ok: boolean;
      autoApproved: boolean;
      expense: { status: string };
    };
    expect(adminExpRes.status).toBe(201);
    expect(adminExpJson.autoApproved).toBe(true);
    expect(adminExpJson.expense.status).toBe('APPROVED');

    // Manager trying to self-reject own expense or sale void -> 403 SELF_APPROVAL_FORBIDDEN
    mockState = makeDefaultState();
    mockState.roleKey = 'manager';
    const mgrExpReject = await fetch(`${baseUrl}/api/expenses/${EXPENSE_ID}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: 'Test reject' }),
    });
    expect(mgrExpReject.status).toBe(403);

    const mgrVoidReject = await fetch(`${baseUrl}/api/sale-voids/${VOID_REQ_ID}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: 'Test reject' }),
    });
    expect(mgrVoidReject.status).toBe(403);

    // Admin can self-reject own pending expense & sale void
    mockState.roleKey = 'admin';
    const adminVoidReject = await fetch(`${baseUrl}/api/sale-voids/${VOID_REQ_ID}/reject`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ reason: 'Admin cancelled request' }),
    });
    expect(adminVoidReject.status).toBe(200);
  });

  it('enforces selfApprovalThresholdUsd across explicit approvals and auto-approve submission paths', async () => {
    const token = makeFakeJwt();
    mockState.roleKey = 'admin';

    // 1. Update store settings to cap admin self-approval at $50 USD
    const patchRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        storeNameEn: 'RetailPro Store',
        storeNameKm: 'ហាង RetailPro',
        defaultLocale: 'km',
        defaultCurrency: 'USD',
        exchangeRateUsdToKhr: 4100,
        defaultTheme: 'light',
        brandPrimaryHex: '#0f766e',
        receiptPaperWidthMm: 80,
        selfApprovalThresholdUsd: 50,
      }),
    });
    expect(patchRes.status).toBe(200);
    expect(mockState.systemSettingsRow.self_approval_threshold_usd).toBe(50);

    const getRes = await fetch(`${baseUrl}/api/settings/system`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const getJson = (await getRes.json()) as {
      ok: boolean;
      settings: { selfApprovalThresholdUsd: number | null };
    };
    expect(getRes.status).toBe(200);
    expect(getJson.settings.selfApprovalThresholdUsd).toBe(50);

    // 2. Admin creating adjustment ($100 > $50) with autoSubmit skips auto-approval (stays pending for second admin)
    const adjCreateRes = await fetch(`${baseUrl}/api/inventory/adjustments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        adjustmentKind: 'OPENING_STOCK',
        reasonId: REASON_ID,
        autoSubmit: true,
        items: [
          {
            variantId: VARIANT_ID,
            locationId: LOCATION_ID,
            stockCondition: 'AVAILABLE',
            quantityDeltaPcs: 10,
            unitCostUsd: 10,
          },
        ],
      }),
    });
    const adjCreateJson = (await adjCreateRes.json()) as { ok: boolean; autoApproved: boolean };
    expect(adjCreateRes.status).toBe(201);
    expect(adjCreateJson.autoApproved).toBe(false);
    expect(mockState.adjustmentRow.status).toBe('PENDING_APPROVAL');

    // 3. Explicit self-approval of $100 adjustment -> 403 SELF_APPROVAL_THRESHOLD_EXCEEDED
    const adjApproveRes = await fetch(`${baseUrl}/api/inventory/adjustments/${ADJ_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const adjApproveJson = (await adjApproveRes.json()) as { error: { code: string } };
    expect(adjApproveRes.status).toBe(403);
    expect(adjApproveJson.error.code).toBe('SELF_APPROVAL_THRESHOLD_EXCEEDED');

    // 4. Explicit self-approval of $120 PO revision -> 403 SELF_APPROVAL_THRESHOLD_EXCEEDED
    const revApproveRes = await fetch(`${baseUrl}/api/purchase-order-revisions/${REV_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const revApproveJson = (await revApproveRes.json()) as { error: { code: string } };
    expect(revApproveRes.status).toBe(403);
    expect(revApproveJson.error.code).toBe('SELF_APPROVAL_THRESHOLD_EXCEEDED');

    // 5. Explicit self-approval of $250 sale void -> 403 SELF_APPROVAL_THRESHOLD_EXCEEDED
    const voidApproveRes = await fetch(`${baseUrl}/api/sale-voids/${VOID_REQ_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const voidApproveJson = (await voidApproveRes.json()) as { error: { code: string } };
    expect(voidApproveRes.status).toBe(403);
    expect(voidApproveJson.error.code).toBe('SELF_APPROVAL_THRESHOLD_EXCEEDED');

    // 6. Explicit self-approval of $75 expense (> $50) -> 403; $45 expense (<= $50) -> 200
    mockState.expenseRow.amount_usd = 75;
    const expOverRes = await fetch(`${baseUrl}/api/expenses/${EXPENSE_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    const expOverJson = (await expOverRes.json()) as { error: { code: string } };
    expect(expOverRes.status).toBe(403);
    expect(expOverJson.error.code).toBe('SELF_APPROVAL_THRESHOLD_EXCEEDED');

    mockState.expenseRow.amount_usd = 45;
    const expWithinRes = await fetch(`${baseUrl}/api/expenses/${EXPENSE_ID}/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({}),
    });
    expect(expWithinRes.status).toBe(200);
  });

  it('lists Admin self-approved records across all 10 approval tables via GET /api/reports/admin-self-approvals', async () => {
    const token = makeFakeJwt();
    mockState.roleKey = 'admin';
    mockState.selfApprovalRows = {
      stock_count_sessions: [
        {
          id: 'sc-1',
          session_number: 'CNT-001',
          created_by: USER_ID,
          approved_by: USER_ID,
          approved_at: '2026-12-01T08:00:00.000Z',
        },
      ],
      stock_adjustments: [
        {
          id: 'sa-1',
          adjustment_number: 'ADJ-001',
          requested_by: USER_ID,
          approved_by: USER_ID,
          total_shortage_usd: 0,
          total_surplus_usd: 55,
          approved_at: '2026-12-01T09:00:00.000Z',
        },
      ],
      repair_requests: [
        {
          id: 'rr-1',
          request_number: 'REP-001',
          requested_by: USER_ID,
          approved_by: USER_ID,
          actual_repair_cost_usd: 15,
          estimated_repair_cost_usd: 12,
          approved_at: '2026-12-01T10:00:00.000Z',
        },
      ],
      lost_stock_recoveries: [
        {
          id: 'rec-11112222',
          requested_by: USER_ID,
          approved_by: USER_ID,
          quantity_pcs: 2,
          restored_cost_usd_snapshot: 10,
          approved_at: '2026-12-01T11:00:00.000Z',
        },
      ],
      purchase_orders: [
        {
          id: 'po-1',
          po_number: 'PO-001',
          created_by: USER_ID,
          approved_by: USER_ID,
          subtotal_usd: 200,
          approved_at: '2026-12-01T12:00:00.000Z',
        },
      ],
      purchase_order_revisions: [
        {
          id: 'rev-1',
          revision_number: 2,
          requested_by: USER_ID,
          approved_by: USER_ID,
          proposed_subtotal_usd: 220,
          approved_at: '2026-12-01T13:00:00.000Z',
        },
      ],
      purchase_receipts: [
        {
          id: 'pr-1',
          receipt_number: 'GRN-001',
          received_by: USER_ID,
          approved_by: USER_ID,
          total_landed_cost_usd: 180,
          approved_at: '2026-12-01T14:00:00.000Z',
        },
      ],
      post_receipt_cost_adjustments: [
        {
          id: 'pca-1',
          adjustment_number: 'PCA-001',
          requested_by: USER_ID,
          approved_by: USER_ID,
          remaining_inventory_impact_usd: 10,
          sold_cogs_impact_usd: 5,
          approved_at: '2026-12-01T15:00:00.000Z',
        },
      ],
      sale_void_requests: [
        {
          id: 'svr-1',
          void_number: 'VOID-001',
          requested_by: USER_ID,
          approved_by: USER_ID,
          sale_total_usd: 90,
          approved_at: '2026-12-01T16:00:00.000Z',
        },
      ],
      expenses: [
        {
          id: 'exp-1',
          expense_number: 'EXP-001',
          requested_by: USER_ID,
          approved_by: USER_ID,
          amount_usd: 30,
          approved_at: '2026-12-01T17:00:00.000Z',
        },
      ],
    };

    const res = await fetch(`${baseUrl}/api/reports/admin-self-approvals`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const json = (await res.json()) as {
      ok: boolean;
      records: Array<{
        tableName: string;
        documentNumber: string;
        actorName: string | null;
        amountUsd: number;
        approvedAt: string;
      }>;
      summary: {
        totalRecords: number;
        totalAmountUsd: number;
        uniqueAdmins: number;
        byTable: Record<string, number>;
      };
    };

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.summary.totalRecords).toBe(10);
    expect(json.summary.uniqueAdmins).toBe(1);
    expect(json.summary.totalAmountUsd).toBe(825);
    expect(Object.keys(json.summary.byTable)).toHaveLength(10);
    expect(json.records[0]?.actorName).toBe('Test Actor');
    expect(json.records.some((r) => r.tableName === 'expenses' && r.documentNumber === 'EXP-001')).toBe(true);
  });

  it('validates settings.manage permission, rejects negative threshold, supports null disable, and writes audit entry on threshold changes', async () => {
    const token = makeFakeJwt();
    const basePayload = {
      storeNameEn: 'RetailPro Store',
      storeNameKm: 'ហាង RetailPro',
      defaultLocale: 'km',
      defaultCurrency: 'USD',
      exchangeRateUsdToKhr: 4100,
      defaultTheme: 'light',
      brandPrimaryHex: '#0f766e',
      receiptPaperWidthMm: 80,
    };

    // 1. Caller without settings.manage receives 403 AUTH_FORBIDDEN
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access'];
    const forbiddenRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...basePayload, selfApprovalThresholdUsd: 50 }),
    });
    expect(forbiddenRes.status).toBe(403);
    expect(((await forbiddenRes.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_FORBIDDEN',
    );

    // 2. Negative selfApprovalThresholdUsd returns 400 VALIDATION_FAILED
    invalidateAuthCache();
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['settings.manage'];
    const negativeRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...basePayload, selfApprovalThresholdUsd: -5 }),
    });
    expect(negativeRes.status).toBe(400);
    expect(((await negativeRes.json()) as { error: { code: string } }).error.code).toBe(
      'VALIDATION_FAILED',
    );

    // 3. Updating null -> 50 emits audit entry with oldValue, newValue, and actor
    const setCapRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...basePayload, selfApprovalThresholdUsd: 50 }),
    });
    expect(setCapRes.status).toBe(200);
    const capAudit = mockState.auditLogs.find(
      (entry) => entry.record_id === 'self_approval_threshold',
    );
    expect(capAudit).toBeTruthy();
    expect(capAudit).toMatchObject({
      actor_user_id: USER_ID,
      action: 'SETTINGS_CHANGE',
      module: 'settings',
      before_value: {
        selfApprovalThresholdUsd: null,
        actorUserId: USER_ID,
        actorEmail: 'actor@retailpro.test',
      },
      after_value: {
        selfApprovalThresholdUsd: 50,
        actorUserId: USER_ID,
        actorEmail: 'actor@retailpro.test',
      },
    });

    // 4. Setting selfApprovalThresholdUsd = null disables the cap and logs 50 -> null transition
    mockState.auditLogs = [];
    const clearCapRes = await fetch(`${baseUrl}/api/settings/system`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...basePayload, selfApprovalThresholdUsd: null }),
    });
    expect(clearCapRes.status).toBe(200);
    expect(mockState.systemSettingsRow.self_approval_threshold_usd).toBeNull();
    const clearAudit = mockState.auditLogs.find(
      (entry) => entry.record_id === 'self_approval_threshold',
    );
    expect(clearAudit).toMatchObject({
      before_value: { selfApprovalThresholdUsd: 50, actorUserId: USER_ID },
      after_value: { selfApprovalThresholdUsd: null, actorUserId: USER_ID },
    });
  });
});
