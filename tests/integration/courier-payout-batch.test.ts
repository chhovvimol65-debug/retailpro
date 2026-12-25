import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { computeExpectedCourierFeeKhr } from '@/src/lib/utils/courierShipments';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '99999999-9999-4999-8999-999999999999';
const ROLE_ID = '22222222-2222-4222-8222-222222222222';
const JTE_PROVIDER_ID = '77777777-7777-4777-8777-777777777777';
const BANK_METHOD_ID = '88888888-8888-4888-8888-888888888881';
const CASH_METHOD_ID = '88888888-8888-4888-8888-888888888882';
const OWNED_CASH_SESSION_ID = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1';
const OTHER_CASH_SESSION_ID = 'aaaaaaaa-2222-4222-8222-aaaaaaaaaaa2';
const CUSTOMER_A_ID = 'cccccccc-1111-4111-8111-ccccccccccc1';
const CUSTOMER_B_ID = 'cccccccc-2222-4222-8222-ccccccccccc2';

const SALE_CUST_A_ID = '55555555-1111-4111-8111-555555555551';
const SALE_CUST_B_ID = '55555555-2222-4222-8222-555555555552';
const SALE_WALKIN_ID = '55555555-3333-4333-8333-555555555553';
const SALE_FAILED_ID = '55555555-4444-4444-8444-555555555554';
const SALE_OTHER_SELLER_ID = '55555555-5555-4555-8555-555555555555';

const SHIPMENT_A_ID = 'dddddddd-1111-4111-8111-ddddddddddd1';
const SHIPMENT_B_ID = 'dddddddd-2222-4222-8222-ddddddddddd2';
const SHIPMENT_WALKIN_ID = 'dddddddd-3333-4333-8333-ddddddddddd3';
const SHIPMENT_FAILED_ID = 'dddddddd-4444-4444-8444-ddddddddddd4';
const SHIPMENT_OTHER_SELLER_ID = 'dddddddd-5555-4555-8555-ddddddddddd5';

interface MockState {
  roleKey: string;
  rolePermissions: string[];
  batchSchemaMissing: boolean;
  rpcMissing: boolean;
  toleranceKhr: number;
  payoutBatchMaxRows: number;
  payoutAutoSettleWithinTolerance: boolean;
  courierPayoutReconciliationEnabled: boolean;
  selfApprovalThresholdUsd: number | null;
  activeLedgerAccounts: string[];
  failStep: null | 'PAYMENT_SECOND_BUCKET' | 'SHIPMENT_UPDATE' | 'JOURNAL_POST';
  shipments: Array<Record<string, unknown>>;
  salesById: Record<string, Record<string, unknown>>;
  batches: Array<Record<string, unknown>>;
  payments: Array<Record<string, unknown>>;
  journalEntries: Array<Record<string, unknown>>;
  rpcCalls: Array<{ fn: string; params: Record<string, unknown> }>;
  auditLogs: Array<Record<string, unknown>>;
}

function makeInitialSales(): Record<string, Record<string, unknown>> {
  return {
    [SALE_CUST_A_ID]: {
      id: SALE_CUST_A_ID,
      invoice_number: 'INV-2026-00201',
      seller_id: USER_ID,
      customer_id: CUSTOMER_A_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 12.2,
      total_usd: 12.2,
      total_khr: 50000,
      fx_rate_snapshot: 4100,
    },
    [SALE_CUST_B_ID]: {
      id: SALE_CUST_B_ID,
      invoice_number: 'INV-2026-00202',
      seller_id: USER_ID,
      customer_id: CUSTOMER_B_ID,
      status: 'COD',
      delivery_status: 'DELIVERED',
      outstanding_usd: 10.73,
      total_usd: 10.73,
      total_khr: 44000,
      fx_rate_snapshot: 4100,
    },
    [SALE_WALKIN_ID]: {
      id: SALE_WALKIN_ID,
      invoice_number: 'INV-2026-00203',
      seller_id: USER_ID,
      customer_id: null,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 13.17,
      total_usd: 13.17,
      total_khr: 54000,
      fx_rate_snapshot: 4100,
    },
    [SALE_FAILED_ID]: {
      id: SALE_FAILED_ID,
      invoice_number: 'INV-2026-00204',
      seller_id: USER_ID,
      customer_id: CUSTOMER_A_ID,
      status: 'COD',
      delivery_status: 'FAILED',
      outstanding_usd: 7.32,
      total_usd: 7.32,
      total_khr: 30000,
      fx_rate_snapshot: 4100,
    },
    [SALE_OTHER_SELLER_ID]: {
      id: SALE_OTHER_SELLER_ID,
      invoice_number: 'INV-2026-00205',
      seller_id: OTHER_USER_ID,
      customer_id: CUSTOMER_A_ID,
      status: 'COD',
      delivery_status: 'IN_TRANSIT',
      outstanding_usd: 9.76,
      total_usd: 9.76,
      total_khr: 40000,
      fx_rate_snapshot: 4100,
    },
  };
}

function makeInitialShipments(salesById: Record<string, Record<string, unknown>>) {
  return [
    {
      id: SHIPMENT_A_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000201',
      sale_id: SALE_CUST_A_ID,
      cod_amount_khr: 50000,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: null,
      net_payout_khr: 49500,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_CUST_A_ID],
    },
    {
      id: SHIPMENT_B_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000202',
      sale_id: SALE_CUST_B_ID,
      cod_amount_khr: 44000,
      expected_courier_fee_khr: 500,
      actual_courier_fee_khr: null,
      net_payout_khr: 43500,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_CUST_B_ID],
    },
    {
      id: SHIPMENT_WALKIN_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000203',
      sale_id: SALE_WALKIN_ID,
      cod_amount_khr: 54000,
      expected_courier_fee_khr: 600,
      actual_courier_fee_khr: null,
      net_payout_khr: 53400,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_WALKIN_ID],
    },
    {
      id: SHIPMENT_FAILED_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000204',
      sale_id: SALE_FAILED_ID,
      cod_amount_khr: 30000,
      expected_courier_fee_khr: 300,
      actual_courier_fee_khr: null,
      net_payout_khr: 29700,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      sales: salesById[SALE_FAILED_ID],
    },
    {
      id: SHIPMENT_OTHER_SELLER_ID,
      shipping_provider_id: JTE_PROVIDER_ID,
      awb_number: 'J01000000205',
      sale_id: SALE_OTHER_SELLER_ID,
      cod_amount_khr: 40000,
      expected_courier_fee_khr: 400,
      actual_courier_fee_khr: null,
      net_payout_khr: 39600,
      reconciliation_status: 'UNRECONCILED',
      review_status: 'LINKED',
      created_by: OTHER_USER_ID,
      sales: salesById[SALE_OTHER_SELLER_ID],
    },
  ];
}

const mockState: MockState = {
  roleKey: 'cashier',
  rolePermissions: ['pos.access', 'cod.waybill.manage', 'reports.view'],
  batchSchemaMissing: false,
  rpcMissing: false,
  toleranceKhr: 100,
  payoutBatchMaxRows: 500,
  payoutAutoSettleWithinTolerance: false,
  courierPayoutReconciliationEnabled: true,
  selfApprovalThresholdUsd: null,
  activeLedgerAccounts: ['6030', '1020', '1010'],
  failStep: null,
  salesById: makeInitialSales(),
  shipments: [],
  batches: [],
  payments: [],
  journalEntries: [],
  rpcCalls: [],
  auditLogs: [],
};

let rpcMutex: Promise<void> = Promise.resolve();
async function withSimulatedRowLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = rpcMutex;
  let release!: () => void;
  rpcMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

function makeFakeJwt(sessionId = 'sess-payout'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ sub: USER_ID, session_id: sessionId }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

function createQueryChain(table: string) {
  const eqFilters: Record<string, unknown> = {};
  const neqFilters: Record<string, unknown> = {};
  const inFilters: Record<string, unknown[]> = {};
  let insertPayload: Record<string, unknown> | null = null;
  let updatePayload: Record<string, unknown> | null = null;
  let withCount = false;

  const resolveResult = () => {
    if (table === 'user_sessions') {
      return {
        data: {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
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
          username: 'cashier_payout',
          email: 'payout@retailpro.test',
          full_name_en: 'Payout Staff',
          full_name_km: 'បុគ្គលិកទូទាត់',
          phone: null,
          role_id: ROLE_ID,
          is_active: true,
          preferred_locale: 'km',
          preferred_theme: 'light',
          roles: {
            role_key: mockState.roleKey,
            name_en: mockState.roleKey,
            name_km: mockState.roleKey,
            role_permissions: mockState.rolePermissions.map((k) => ({
              permissions: { permission_key: k },
            })),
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
    if (table === 'user_permission_overrides' || table === 'stock_count_sessions') {
      return { data: [], count: 0, error: null };
    }
    if (table === 'warehouses') {
      return { data: { id: '33333333-3333-4333-8333-333333333333' }, error: null };
    }
    if (table === 'system_settings') {
      return {
        data: {
          store_name_en: 'RetailPro',
          store_name_km: 'RetailPro',
          exchange_rate_usd_to_khr: 4100,
          default_currency: 'USD',
          payout_batch_max_rows: mockState.payoutBatchMaxRows,
          payout_auto_settle_within_tolerance: mockState.payoutAutoSettleWithinTolerance,
          courier_payout_reconciliation_enabled: mockState.courierPayoutReconciliationEnabled,
        },
        error: null,
      };
    }
    if (table === 'shipping_providers') {
      return {
        data: {
          id: JTE_PROVIDER_ID,
          code: 'JTE',
          name_en: 'J&T Express',
          name_km: 'J&T Express',
          awb_pattern: '^J[0-9]{10,15}$',
          is_active: true,
        },
        error: null,
      };
    }
    if (table === 'courier_fee_rules') {
      return {
        data: {
          id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          shipping_provider_id: JTE_PROVIDER_ID,
          rule_name: 'J&T 1% Standard',
          fee_pct: 1,
          rounding_step_khr: 100,
          rounding_mode: 'CEIL',
          min_fee_khr: 0,
          max_fee_khr: null,
          tolerance_khr: mockState.toleranceKhr,
          effective_from: '2026-01-01',
          is_active: true,
        },
        error: null,
      };
    }
    if (table === 'payment_methods') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      const methods: Record<string, Record<string, unknown>> = {
        [BANK_METHOD_ID]: {
          id: BANK_METHOD_ID,
          code: 'ABA_KHQR',
          name_en: 'ABA Bank Transfer',
          name_km: 'ផ្ទេរប្រាក់ ABA',
          ledger_account_code: '1020',
          affects_cash_session: false,
          supports_usd: true,
          supports_khr: true,
          is_active: true,
        },
        [CASH_METHOD_ID]: {
          id: CASH_METHOD_ID,
          code: 'CASH',
          name_en: 'Cash',
          name_km: 'សាច់ប្រាក់',
          ledger_account_code: '1010',
          affects_cash_session: true,
          supports_usd: true,
          supports_khr: true,
          is_active: true,
        },
      };
      return { data: targetId ? (methods[targetId] ?? null) : null, error: null };
    }
    if (table === 'cash_sessions') {
      const targetId = eqFilters.id ? String(eqFilters.id) : null;
      const sessions: Record<string, Record<string, unknown>> = {
        [OWNED_CASH_SESSION_ID]: {
          id: OWNED_CASH_SESSION_ID,
          status: 'OPEN',
          opened_by: USER_ID,
        },
        [OTHER_CASH_SESSION_ID]: {
          id: OTHER_CASH_SESSION_ID,
          status: 'OPEN',
          opened_by: OTHER_USER_ID,
        },
      };
      return { data: targetId ? (sessions[targetId] ?? null) : null, error: null };
    }
    if (table === 'ledger_accounts') {
      return {
        data: [{ code: '6030' }, { code: '1020' }, { code: '1010' }],
        error: null,
      };
    }
    if (table === 'courier_shipments') {
      if (updatePayload && eqFilters.id) {
        const idx = mockState.shipments.findIndex((s) => s.id === eqFilters.id);
        if (idx >= 0) {
          mockState.shipments[idx] = { ...mockState.shipments[idx], ...updatePayload };
        }
        return { data: mockState.shipments[idx] ?? null, error: null };
      }

      const filtered = mockState.shipments.filter((s) => {
        for (const [col, val] of Object.entries(eqFilters)) {
          if (s[col] !== val) return false;
        }
        for (const [col, val] of Object.entries(neqFilters)) {
          if (s[col] === val) return false;
        }
        for (const [col, arr] of Object.entries(inFilters)) {
          if (!arr.includes(s[col])) return false;
        }
        return true;
      });
      return { data: filtered, error: null };
    }
    if (table === 'courier_payout_batches') {
      if (mockState.batchSchemaMissing) {
        return {
          data: null,
          error: {
            code: 'PGRST205',
            message: "Could not find the table 'public.courier_payout_batches' in the schema cache",
          },
        };
      }
      if (insertPayload) {
        const created = {
          id: `ffffffff-ffff-4fff-8fff-${String(mockState.batches.length + 1).padStart(12, '0')}`,
          auto_settled_within_tolerance: false,
          ...insertPayload,
          shipping_providers: {
            id: JTE_PROVIDER_ID,
            code: 'JTE',
            name_en: 'J&T Express',
            name_km: 'J&T Express',
          },
          payment_methods: {
            id: String(insertPayload.payment_method_id),
            code: insertPayload.payment_method_id === CASH_METHOD_ID ? 'CASH' : 'ABA_KHQR',
            name_en: 'ABA Bank Transfer',
            name_km: 'ផ្ទេរប្រាក់ ABA',
          },
          created_at: new Date().toISOString(),
        };
        mockState.batches.unshift(created);
        return { data: created, error: null };
      }
      if (updatePayload && eqFilters.id) {
        const idx = mockState.batches.findIndex((b) => b.id === eqFilters.id);
        if (idx >= 0) {
          mockState.batches[idx] = { ...mockState.batches[idx], ...updatePayload };
          return { data: mockState.batches[idx], error: null };
        }
        return { data: null, error: null };
      }
      if (eqFilters.idempotency_key || eqFilters.source_file_sha256) {
        const found = mockState.batches.find((b) =>
          Object.entries(eqFilters).every(([col, val]) => b[col] === val),
        );
        return { data: found ?? null, error: null };
      }
      const filteredBatches = mockState.batches.filter((b) =>
        Object.entries(eqFilters).every(([col, val]) => b[col] === val),
      );
      return {
        data: filteredBatches,
        count: withCount ? filteredBatches.length : undefined,
        error: null,
      };
    }
    if (table === 'audit_logs') {
      if (insertPayload) mockState.auditLogs.push(insertPayload);
      return { data: null, error: null };
    }
    return { data: null, error: null };
  };

  const chain: Record<string, unknown> = {
    select: (_cols?: string, opts?: { count?: string }) => {
      if (opts?.count) withCount = true;
      return chain;
    },
    insert: (payload: Record<string, unknown>) => {
      insertPayload = payload;
      return chain;
    },
    update: (payload: Record<string, unknown>) => {
      updatePayload = payload;
      return chain;
    },
    eq: (col: string, val: unknown) => {
      eqFilters[col] = val;
      return chain;
    },
    neq: (col: string, val: unknown) => {
      neqFilters[col] = val;
      return chain;
    },
    in: (col: string, vals: unknown[]) => {
      inFilters[col] = vals;
      return chain;
    },
    is: () => chain,
    gte: () => chain,
    lte: () => chain,
    or: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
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
    rpc: async (fn: string, params: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, params });
      if (fn === 'settle_courier_payout_batch_atomic') {
        if (mockState.batchSchemaMissing) {
          return {
            data: null,
            error: {
              code: 'PGRST205',
              message: "Could not find the table 'public.courier_payout_batches' in the schema cache",
            },
          };
        }
        if (mockState.rpcMissing) {
          return {
            data: null,
            error: {
              code: 'PGRST202',
              message: 'Could not find the function public.settle_courier_payout_batch_atomic',
            },
          };
        }

        return withSimulatedRowLock(async () => {
          // Yield microtask to allow Promise.all callers to race for row lock
          await Promise.resolve();

          const idempotencyKey = String(params.p_idempotency_key ?? '').trim();
          const existing = mockState.batches.find((b) => b.idempotency_key === idempotencyKey);
          if (existing) {
            const batchShipments = mockState.shipments.filter(
              (s) => s.payout_batch_id === existing.id,
            );
            const settledShipmentCount = batchShipments.filter(
              (s) => s.reconciliation_status === 'SETTLED',
            ).length;
            const varianceFlaggedCount = batchShipments.filter(
              (s) => s.reconciliation_status === 'VARIANCE_FLAGGED',
            ).length;
            return {
              data: {
                idempotentReplay: true,
                batch: existing,
                settledCount: settledShipmentCount || existing.total_shipments,
                settledShipmentCount: settledShipmentCount || existing.total_shipments,
                varianceFlaggedCount,
                paymentIds: (existing.payment_ids as string[]) ?? [],
              },
              error: null,
            };
          }

          // Snapshot state for atomic rollback on any failure
          const snapshot = {
            salesById: structuredClone(mockState.salesById),
            shipments: structuredClone(mockState.shipments),
            batches: structuredClone(mockState.batches),
            payments: structuredClone(mockState.payments),
            journalEntries: structuredClone(mockState.journalEntries),
          };

          const rollback = (errorMessage: string) => {
            mockState.salesById = snapshot.salesById;
            mockState.shipments = snapshot.shipments;
            mockState.batches = snapshot.batches;
            mockState.payments = snapshot.payments;
            mockState.journalEntries = snapshot.journalEntries;
            return { data: null, error: { message: errorMessage } };
          };

          const items = (params.p_items ?? []) as Array<{
            shipmentId: string;
            reportedCodKhr: number;
            reportedCourierFeeKhr: number;
            reportedNetPaidKhr: number;
          }>;
          const maxBatchRows = Math.max(1, Math.min(5000, mockState.payoutBatchMaxRows || 500));
          if (items.length < 1 || items.length > maxBatchRows) {
            return rollback(
              `VALIDATION_FAILED: items must contain between 1 and ${maxBatchRows} shipments`,
            );
          }

          const actorId = String(params.p_actor_user_id ?? '');
          const canManageAll = Boolean(params.p_can_manage_all);
          const acknowledgeVariance = Boolean(params.p_acknowledge_variance);
          const canApproveVariance = Boolean(params.p_can_approve_variance);
          const providerId = String(params.p_shipping_provider_id ?? JTE_PROVIDER_ID);
          const sourceFileSha256 =
            typeof params.p_source_file_sha256 === 'string' && params.p_source_file_sha256.trim()
              ? params.p_source_file_sha256.trim().toLowerCase()
              : null;

          if (sourceFileSha256) {
            const dupFileBatch = mockState.batches.find(
              (b) =>
                b.shipping_provider_id === providerId &&
                b.source_file_sha256 === sourceFileSha256,
            );
            if (dupFileBatch) {
              return rollback(
                `CONFLICT_DUPLICATE: Payout file (SHA-256 ${sourceFileSha256}) has already been settled in batch ${String(dupFileBatch.batch_number)}`,
              );
            }
          }

          const methodId = String(params.p_payment_method_id ?? BANK_METHOD_ID);
          const payoutDate = String(params.p_payout_date ?? '2026-06-30');
          const effectiveFx = Number(params.p_courier_fx_rate ?? params.p_default_fx_rate ?? 4100);
          const toleranceKhr = Math.max(0, mockState.toleranceKhr);
          const feeRule = {
            feePct: 1,
            roundingStepKhr: 100,
            roundingMode: 'CEIL' as const,
            minFeeKhr: 0,
            maxFeeKhr: null,
          };

          // Lock & validate shipments
          const lockedShipments: Array<Record<string, unknown>> = [];
          for (const item of items) {
            const ship = mockState.shipments.find((s) => s.id === item.shipmentId);
            if (!ship) return rollback('NOT_FOUND: One or more selected courier shipments were not found');
            if (ship.review_status === 'REJECTED') {
              return rollback(`VALIDATION_FAILED: Shipment ${String(ship.awb_number)} is rejected and cannot be settled`);
            }
            if (ship.review_status === 'DRAFT_AI' || ship.review_status === 'NEEDS_RESCAN') {
              return rollback(
                `VALIDATION_FAILED: Shipment ${String(ship.awb_number)} has review_status ${String(ship.review_status)} and must be approved before payout settlement`,
              );
            }
            if (ship.reconciliation_status === 'SETTLED') {
              return rollback(`CONFLICT_DUPLICATE: Shipment ${String(ship.awb_number)} is already settled`);
            }
            if (ship.payout_batch_id) {
              return rollback(
                `CONFLICT_DUPLICATE: Shipment ${String(ship.awb_number)} is already linked to a payout batch and cannot be settled again`,
              );
            }
            if (String(ship.shipping_provider_id) !== providerId) {
              return rollback(`VALIDATION_FAILED: Shipment ${String(ship.awb_number)} belongs to a different shipping provider`);
            }
            lockedShipments.push(ship);
          }

          // Lock & validate sales + server-side variance validation (Task 3)
          type ResolvedItem = {
            shipmentId: string;
            saleId: string | null;
            reportedCodKhr: number;
            reportedCourierFeeKhr: number;
            recognizedFeeKhr: number;
            reportedNetPaidKhr: number;
            targetReconStatus: 'SETTLED' | 'VARIANCE_FLAGGED';
            varianceReason: string | null;
            varianceReasons: string[];
            shortageAmountKhr: number | null;
            allocatedUsd: number;
          };
          type Bucket = {
            customerId: string | null;
            totalUsd: number;
            allocations: Array<{ saleId: string; allocatedUsd: number }>;
          };

          const resolvedItems: ResolvedItem[] = [];
          const buckets = new Map<string, Bucket>();
          let anyVariance = false;
          let hasSelfOwnedVariance = false;
          let selfApprovalVarianceUsd = 0;
          let settledShipmentCount = 0;
          let varianceFlaggedCount = 0;
          let totalCodKhr = 0;
          let totalCourierFeeKhr = 0;
          let totalNetPayoutKhr = 0;

          for (let i = 0; i < items.length; i += 1) {
            const item = items[i]!;
            const ship = lockedShipments[i]!;
            const saleId = ship.sale_id ? String(ship.sale_id) : null;
            const sale = saleId ? mockState.salesById[saleId] : null;
            if (!saleId || !sale) {
              return rollback(
                `VALIDATION_FAILED: Shipment ${String(ship.awb_number)} is not linked to a COD invoice and cannot be settled in a payout batch`,
              );
            }
            const isOwner = sale.seller_id === actorId;
            if (!canManageAll && !isOwner) {
              return rollback(`AUTH_FORBIDDEN: You may only settle shipments linked to your own sales invoices (${String(sale.invoice_number)})`);
            }
            if (sale.status === 'VOIDED' || sale.status === 'VOID_PENDING') {
              return rollback(`SALE_ALREADY_VOIDED: Invoice ${String(sale.invoice_number)} is voided`);
            }
            if (sale.status !== 'COD') {
              return rollback(
                `VALIDATION_FAILED: Shipment ${String(ship.awb_number)} invoice ${String(sale.invoice_number)} is status ${String(sale.status)} and is not an open COD invoice`,
              );
            }
            if (sale.delivery_status === 'FAILED' || sale.delivery_status === 'RETURNED') {
              return rollback(`VALIDATION_FAILED: COD invoice ${String(sale.invoice_number)} is marked ${String(sale.delivery_status)}`);
            }

            const reportedCod = Math.round(item.reportedCodKhr);
            const reportedFee = Math.round(item.reportedCourierFeeKhr);
            const reportedNet = Math.round(item.reportedNetPaidKhr);

            // Rule 1: reportedNet MUST equal reportedCod - reportedFee within tolerance_khr
            const impliedNet = Math.max(0, reportedCod - reportedFee);
            if (Math.abs(reportedNet - impliedNet) > toleranceKhr) {
              return rollback(
                `VALIDATION_FAILED: NET_MATH_MISMATCH for shipment ${String(ship.awb_number)}: reportedNet (${reportedNet}) != reportedCod - reportedFee (${impliedNet}) within tolerance (${toleranceKhr} KHR)`,
              );
            }

            const systemCod = Math.round(Number(ship.cod_amount_khr ?? 0));
            const saleFx =
              sale && Number(sale.fx_rate_snapshot ?? 0) > 0
                ? Number(sale.fx_rate_snapshot)
                : effectiveFx;
            const invoiceOutstandingKhr = sale
              ? Math.round(Math.max(0, Number(sale.outstanding_usd ?? 0)) * saleFx)
              : systemCod;

            const systemExpectedFee =
              Number(ship.expected_courier_fee_khr ?? 0) > 0
                ? Math.round(Number(ship.expected_courier_fee_khr))
                : computeExpectedCourierFeeKhr(systemCod, feeRule);
            const expectedFeeForReportedCod = computeExpectedCourierFeeKhr(reportedCod, feeRule);

            const targetCodKhr =
              sale && Math.abs(invoiceOutstandingKhr - systemCod) > toleranceKhr
                ? Math.max(systemCod, invoiceOutstandingKhr)
                : systemCod;
            const targetExpectedFee =
              targetCodKhr === systemCod
                ? systemExpectedFee
                : computeExpectedCourierFeeKhr(targetCodKhr, feeRule);
            const targetNetKhr = Math.max(0, targetCodKhr - targetExpectedFee);

            const reasons: string[] = [];
            if (Math.abs(reportedCod - systemCod) > toleranceKhr) {
              reasons.push('COD_AMOUNT_MISMATCH');
            }
            if (
              Math.abs(reportedFee - expectedFeeForReportedCod) > toleranceKhr ||
              (Math.abs(reportedCod - systemCod) <= toleranceKhr &&
                Math.abs(reportedFee - systemExpectedFee) > toleranceKhr)
            ) {
              reasons.push('COURIER_FEE_DEVIATION');
            }
            if (sale && Math.abs(systemCod - invoiceOutstandingKhr) > toleranceKhr) {
              reasons.push('INVOICE_COD_MISMATCH');
            }
            if (targetNetKhr - reportedNet > toleranceKhr) {
              reasons.push('SHORT_PAYMENT');
            } else if (reportedNet - targetNetKhr > toleranceKhr) {
              reasons.push('OVER_PAYMENT');
            }

            const hasVariance = reasons.length > 0;
            let recognizedFee = reportedFee;
            let allocatedUsd = 0;
            let shortageKhr: number | null = null;
            let targetReconStatus: 'SETTLED' | 'VARIANCE_FLAGGED' = 'SETTLED';

            if (!hasVariance) {
              settledShipmentCount += 1;
              allocatedUsd = sale ? Math.round(Math.max(0, Number(sale.outstanding_usd ?? 0)) * 10000) / 10000 : 0;
            } else {
              anyVariance = true;
              varianceFlaggedCount += 1;
              targetReconStatus = 'VARIANCE_FLAGGED';
              shortageKhr = Math.max(0, Math.round((targetNetKhr - reportedNet) * 100) / 100);
              recognizedFee = Math.min(reportedFee, expectedFeeForReportedCod);
              if (systemExpectedFee > 0) {
                recognizedFee = Math.min(recognizedFee, systemExpectedFee);
              }
              recognizedFee = Math.max(0, recognizedFee);

              const saleOutstanding = sale ? Math.round(Math.max(0, Number(sale.outstanding_usd ?? 0)) * 10000) / 10000 : 0;
              if (!sale || saleOutstanding <= 0.005) {
                allocatedUsd = 0;
              } else if (
                targetNetKhr - reportedNet > toleranceKhr ||
                reportedNet + recognizedFee < invoiceOutstandingKhr - toleranceKhr
              ) {
                const effectiveGrossPaidKhr = Math.max(0, reportedNet + recognizedFee);
                allocatedUsd = Math.min(
                  saleOutstanding,
                  Math.round((effectiveGrossPaidKhr / effectiveFx) * 10000) / 10000,
                );
              } else {
                allocatedUsd = saleOutstanding;
              }
              if (allocatedUsd <= 0.005) allocatedUsd = 0;

              const shipCreator = ship.created_by ? String(ship.created_by) : null;
              const saleSeller = sale?.seller_id ? String(sale.seller_id) : null;
              if (shipCreator === actorId || saleSeller === actorId) {
                hasSelfOwnedVariance = true;
                const maxDiffKhr = Math.max(
                  shortageKhr,
                  Math.abs(reportedCod - systemCod),
                  Math.abs(reportedFee - expectedFeeForReportedCod),
                  Math.abs(systemCod - invoiceOutstandingKhr),
                );
                selfApprovalVarianceUsd =
                  Math.round((selfApprovalVarianceUsd + maxDiffKhr / effectiveFx) * 10000) / 10000;
              }
            }

            if (sale && allocatedUsd > 0.005 && (sale.customer_id || sale.status === 'COD')) {
              const custKey = sale.customer_id ? String(sale.customer_id) : 'walkin';
              const bucket = buckets.get(custKey) ?? {
                customerId: sale.customer_id ? String(sale.customer_id) : null,
                totalUsd: 0,
                allocations: [],
              };
              bucket.totalUsd = Math.round((bucket.totalUsd + allocatedUsd) * 10000) / 10000;
              bucket.allocations.push({ saleId: String(sale.id), allocatedUsd });
              buckets.set(custKey, bucket);
            }

            totalCodKhr += reportedCod;
            totalCourierFeeKhr += recognizedFee;
            totalNetPayoutKhr += reportedNet;

            resolvedItems.push({
              shipmentId: String(ship.id),
              saleId,
              reportedCodKhr: reportedCod,
              reportedCourierFeeKhr: reportedFee,
              recognizedFeeKhr: recognizedFee,
              reportedNetPaidKhr: reportedNet,
              targetReconStatus,
              varianceReason: reasons.length > 0 ? reasons.join(', ') : null,
              varianceReasons: reasons,
              shortageAmountKhr: shortageKhr,
              allocatedUsd,
            });
          }

          if (anyVariance) {
            if (!acknowledgeVariance) {
              return rollback(
                `VALIDATION_FAILED: Payout batch has variance exceeding tolerance (${toleranceKhr} KHR) and requires acknowledgeVariance = true with approval permission`,
              );
            }
            if (!canApproveVariance) {
              return rollback(
                'AUTH_FORBIDDEN: Variance approval permission is required to acknowledge and settle shipments with payout variance',
              );
            }
            if (hasSelfOwnedVariance) {
              if (mockState.roleKey !== 'admin') {
                return rollback('SELF_APPROVAL_FORBIDDEN: Non-admin user cannot self-approve own record');
              }
              if (
                mockState.selfApprovalThresholdUsd !== null &&
                selfApprovalVarianceUsd > mockState.selfApprovalThresholdUsd + 0.0001
              ) {
                return rollback(
                  `SELF_APPROVAL_THRESHOLD_EXCEEDED: Admin self-approval amount (${selfApprovalVarianceUsd}) exceeds threshold (${mockState.selfApprovalThresholdUsd})`,
                );
              }
            }
          }

          // Create unified payments inside txn
          const paymentIds: string[] = [];
          let totalSettledUsd = 0;
          let bucketIndex = 0;
          for (const [custKey, bucket] of buckets.entries()) {
            bucketIndex += 1;
            if (mockState.failStep === 'PAYMENT_SECOND_BUCKET' && bucketIndex === 2) {
              return rollback('INTERNAL_ERROR: Simulated payment creation failure on second customer');
            }
            const paymentId = `99999999-0000-4000-8000-${String(mockState.payments.length + 1).padStart(12, '0')}`;
            mockState.payments.push({
              id: paymentId,
              idempotency_key: `${idempotencyKey}:cust:${custKey}`,
              customer_id: bucket.customerId,
              total_amount_usd: bucket.totalUsd,
              status: 'POSTED',
            });
            for (const alloc of bucket.allocations) {
              const s = mockState.salesById[alloc.saleId];
              if (s) {
                const newOutstanding = Math.max(
                  0,
                  Math.round((Number(s.outstanding_usd ?? 0) - alloc.allocatedUsd) * 10000) / 10000,
                );
                s.outstanding_usd = newOutstanding;
                if (newOutstanding <= 0.001) {
                  s.status = 'COMPLETED';
                  s.delivery_status = 'COLLECTED';
                }
              }
            }
            paymentIds.push(paymentId);
            totalSettledUsd = Math.round((totalSettledUsd + bucket.totalUsd) * 10000) / 10000;
          }

          // Insert batch
          const batchId = `ffffffff-ffff-4fff-8fff-${String(mockState.batches.length + 1).padStart(12, '0')}`;
          const batchRow: Record<string, unknown> = {
            id: batchId,
            batch_number: `CPB-${payoutDate.replace(/-/g, '')}-${String(mockState.batches.length + 1).padStart(6, '0')}`,
            idempotency_key: idempotencyKey,
            shipping_provider_id: providerId,
            shipping_providers: {
              id: JTE_PROVIDER_ID,
              code: 'JTE',
              name_en: 'J&T Express',
              name_km: 'J&T Express',
            },
            payout_date: payoutDate,
            payment_method_id: methodId,
            payment_methods: {
              id: methodId,
              code: methodId === CASH_METHOD_ID ? 'CASH' : 'ABA_KHQR',
              name_en: methodId === CASH_METHOD_ID ? 'Cash' : 'ABA Bank Transfer',
              name_km: methodId === CASH_METHOD_ID ? 'សាច់ប្រាក់' : 'ផ្ទេរប្រាក់ ABA',
            },
            cash_session_id: params.p_cash_session_id ?? null,
            courier_fx_rate: params.p_courier_fx_rate ?? null,
            source_filename: params.p_source_filename ?? null,
            source_file_sha256: sourceFileSha256,
            total_shipments: items.length,
            total_cod_khr: totalCodKhr,
            total_courier_fee_khr: totalCourierFeeKhr,
            total_net_payout_khr: totalNetPayoutKhr,
            total_settled_usd: totalSettledUsd,
            payment_ids: paymentIds,
            notes: params.p_notes ?? null,
            settled_by: actorId,
            settled_at: new Date().toISOString(),
            created_at: new Date().toISOString(),
          };
          mockState.batches.unshift(batchRow);

          // Update shipments
          if (mockState.failStep === 'SHIPMENT_UPDATE') {
            return rollback('INTERNAL_ERROR: Simulated shipment update constraint failure');
          }
          for (const rItem of resolvedItems) {
            const ship = mockState.shipments.find((s) => s.id === rItem.shipmentId)!;
            ship.reconciliation_status = rItem.targetReconStatus;
            ship.payout_batch_id = batchId;
            ship.actual_courier_fee_khr = rItem.reportedCourierFeeKhr;
            ship.net_payout_khr = rItem.reportedNetPaidKhr;
            ship.payout_date = payoutDate;
            ship.reported_cod_khr = rItem.reportedCodKhr;
            ship.reported_net_paid_khr = rItem.reportedNetPaidKhr;
            ship.variance_reason = rItem.varianceReason;
            ship.shortage_amount_khr = rItem.shortageAmountKhr;
          }

          // Post fee journal (strictly fail & rollback if accounts missing/inactive or JE fails)
          const feeUsd = Math.round((totalCourierFeeKhr / effectiveFx) * 100) / 100;
          const creditAcct = methodId === CASH_METHOD_ID ? '1010' : '1020';
          if (feeUsd >= 0.01) {
            if (
              !mockState.activeLedgerAccounts.includes('6030') ||
              !mockState.activeLedgerAccounts.includes(creditAcct)
            ) {
              return rollback(`CONFIG_MISSING: Active ledger accounts 6030 and ${creditAcct} are required`);
            }
            if (mockState.failStep === 'JOURNAL_POST') {
              return rollback('FINANCIAL_PERIOD_CLOSED: Financial period is closed for posting');
            }
            mockState.journalEntries.push({
              dedupe_key: `COURIER_PAYOUT_FEE:${batchId}`,
              debit_account: '6030',
              credit_account: creditAcct,
              amount_usd: feeUsd,
            });
          }

          return {
            data: {
              idempotentReplay: false,
              batch: batchRow,
              settledCount: settledShipmentCount,
              settledShipmentCount,
              varianceFlaggedCount,
              paymentIds,
              itemResults: resolvedItems.map((rItem) => ({
                shipmentId: rItem.shipmentId,
                reconciliationStatus: rItem.targetReconStatus,
                varianceReasons: rItem.varianceReasons,
                shortageAmountKhr: rItem.shortageAmountKhr,
                allocatedUsd: rItem.allocatedUsd,
              })),
            },
            error: null,
          };
        });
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
  mockState.roleKey = 'cashier';
  mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'reports.view'];
  mockState.batchSchemaMissing = false;
  mockState.rpcMissing = false;
  mockState.toleranceKhr = 100;
  mockState.payoutBatchMaxRows = 500;
  mockState.payoutAutoSettleWithinTolerance = false;
  mockState.courierPayoutReconciliationEnabled = true;
  mockState.selfApprovalThresholdUsd = null;
  mockState.activeLedgerAccounts = ['6030', '1020', '1010'];
  mockState.failStep = null;
  mockState.salesById = makeInitialSales();
  mockState.shipments = makeInitialShipments(mockState.salesById);
  mockState.batches = [];
  mockState.payments = [];
  mockState.journalEntries = [];
  mockState.rpcCalls = [];
  mockState.auditLogs = [];
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
});

async function makeSamplePayoutXlsxBase64(): Promise<string> {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Payout');
  sheet.addRow([
    'No',
    'Ship Date',
    'Bill No.',
    'Barcode/AWB',
    'FB Page Name',
    'Recipient',
    'Phone',
    'Weight',
    'Delivery Fee',
    'Original COD',
    'J&T Fee 1%',
    'Net Paid Amount',
    'Payout Date',
    'Status',
  ]);
  sheet.addRow([
    1,
    '2026-06-29',
    'B14-001',
    'J01000000201',
    'FB Main',
    'Cust A',
    '012111111',
    '1KG',
    6200,
    50000,
    500,
    49500,
    '2026-06-30',
    'Paid',
  ]);
  sheet.addRow([
    2,
    '2026-06-29',
    'B14-002',
    'J01000000202',
    'FB Main',
    'Cust B',
    '012222222',
    '1KG',
    6200,
    44000,
    500,
    43500,
    '2026-06-30',
    'Paid',
  ]);
  sheet.addRow([
    3,
    '2026-06-29',
    'B14-003',
    'J01000000203',
    'FB Main',
    'Walk-in COD',
    '012333333',
    '1KG',
    6200,
    54000,
    600,
    53400,
    '2026-06-30',
    'Paid',
  ]);
  const arrBuf = await wb.xlsx.writeBuffer();
  return Buffer.from(arrBuf).toString('base64');
}

describe('Courier Payout Import & Batch Settlement API (/api/shipments/*)', () => {
  it('enforces auth & permissions and parses real .xlsx payout preview', async () => {
    const token = makeFakeJwt();
    const base64 = await makeSamplePayoutXlsxBase64();

    mockState.rolePermissions = ['pos.access'];
    const denied = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fileBase64: base64, filename: 'jt.xlsx' }),
    });
    expect(denied.status).toBe(403);

    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    const badFile = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        fileBase64: Buffer.from('not-an-excel-file').toString('base64'),
        filename: 'bad.xlsx',
      }),
    });
    expect(badFile.status).toBe(400);

    const previewRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: base64,
        filename: 'jt-payout.xlsx',
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      ok: boolean;
      summary: { matchedCount: number; eligibleNetPayoutKhr: number };
      rows: Array<{ awbNumber: string; matchStatus: string; invoiceNumber: string }>;
    };
    expect(previewJson.ok).toBe(true);
    expect(previewJson.summary.matchedCount).toBe(3);
    expect(previewJson.summary.eligibleNetPayoutKhr).toBe(146400);
    expect(previewJson.rows.map((r) => r.matchStatus)).toEqual([
      'MATCHED',
      'MATCHED',
      'MATCHED',
    ]);
  });

  it('settles multi-customer COD invoices grouped by customer_id, updates shipments, posts 6030 fee JE, and replays idempotently', async () => {
    const token = makeFakeJwt();
    const payload = {
      idempotencyKey: 'payout-batch-test-001',
      shippingProviderId: JTE_PROVIDER_ID,
      payoutDate: '2026-06-30',
      paymentMethodId: BANK_METHOD_ID,
      courierFxRate: 4100,
      sourceFilename: 'jt-payout.xlsx',
      items: [
        {
          shipmentId: SHIPMENT_A_ID,
          reportedCodKhr: 50000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 49500,
          varianceReasons: [],
        },
        {
          shipmentId: SHIPMENT_B_ID,
          reportedCodKhr: 44000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 43500,
          varianceReasons: [],
        },
        {
          shipmentId: SHIPMENT_WALKIN_ID,
          reportedCodKhr: 54000,
          reportedCourierFeeKhr: 600,
          reportedNetPaidKhr: 53400,
          varianceReasons: [],
        },
      ],
    };

    const res = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      ok: boolean;
      settledCount: number;
      paymentIds: string[];
      batch: {
        id: string;
        batchNumber: string;
        totalShipments: number;
        totalCodKhr: number;
        totalCourierFeeKhr: number;
        totalNetPayoutKhr: number;
      };
    };

    expect(body.ok).toBe(true);
    expect(body.settledCount).toBe(3);
    expect(body.paymentIds).toHaveLength(3); // Customer A, Customer B, Walk-in
    expect(body.batch.totalShipments).toBe(3);
    expect(body.batch.totalCodKhr).toBe(148000);
    expect(body.batch.totalCourierFeeKhr).toBe(1600);
    expect(body.batch.totalNetPayoutKhr).toBe(146400);

    const atomicRpcCalls = mockState.rpcCalls.filter(
      (c) => c.fn === 'settle_courier_payout_batch_atomic',
    );
    expect(atomicRpcCalls).toHaveLength(1);
    expect(mockState.payments.map((p) => p.idempotency_key)).toEqual([
      `payout-batch-test-001:cust:${CUSTOMER_A_ID}`,
      `payout-batch-test-001:cust:${CUSTOMER_B_ID}`,
      'payout-batch-test-001:cust:walkin',
    ]);

    const je = mockState.journalEntries.find(
      (j) => j.dedupe_key === `COURIER_PAYOUT_FEE:${body.batch.id}`,
    );
    expect(je).toBeDefined();
    expect(je?.debit_account).toBe('6030');
    expect(je?.credit_account).toBe('1020');

    const updatedShipmentA = mockState.shipments.find((s) => s.id === SHIPMENT_A_ID);
    expect(updatedShipmentA?.reconciliation_status).toBe('SETTLED');
    expect(updatedShipmentA?.payout_batch_id).toBe(body.batch.id);
    expect(updatedShipmentA?.actual_courier_fee_khr).toBe(500);

    expect(
      mockState.auditLogs.some(
        (a) => (a.metadata as { event?: string })?.event === 'COURIER_PAYOUT_BATCH_SETTLED',
      ),
    ).toBe(true);

    // Idempotent replay with same idempotencyKey returns identical batch, totals, AND real paymentIds
    const replay = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as {
      idempotentReplay?: boolean;
      settledCount: number;
      paymentIds: string[];
      batch: { id: string; totalSettledUsd: number };
    };
    expect(replayJson.idempotentReplay).toBe(true);
    expect(replayJson.batch.id).toBe(body.batch.id);
    expect(replayJson.settledCount).toBe(3);
    expect(replayJson.paymentIds).toEqual(body.paymentIds);
    // No duplicate payments created on replay
    expect(mockState.payments).toHaveLength(3);
  });

  it('rolls back all state on failure at any step (payment, shipment update, missing 6030 ledger account, or journal post)', async () => {
    const token = makeFakeJwt();
    const basePayload = {
      shippingProviderId: JTE_PROVIDER_ID,
      payoutDate: '2026-06-30',
      paymentMethodId: BANK_METHOD_ID,
      courierFxRate: 4100,
      items: [
        {
          shipmentId: SHIPMENT_A_ID,
          reportedCodKhr: 50000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 49500,
        },
        {
          shipmentId: SHIPMENT_B_ID,
          reportedCodKhr: 44000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 43500,
        },
      ],
    };

    const assertZeroStatePersisted = () => {
      expect(mockState.payments).toHaveLength(0);
      expect(mockState.batches).toHaveLength(0);
      expect(mockState.journalEntries).toHaveLength(0);
      expect(mockState.shipments.every((s) => s.reconciliation_status === 'UNRECONCILED')).toBe(
        true,
      );
      expect(Number(mockState.salesById[SALE_CUST_A_ID]?.outstanding_usd)).toBe(12.2);
      expect(Number(mockState.salesById[SALE_CUST_B_ID]?.outstanding_usd)).toBe(10.73);
    };

    // Step 1 failure: second customer payment fails -> nothing persisted
    mockState.failStep = 'PAYMENT_SECOND_BUCKET';
    const payFailRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, idempotencyKey: 'rollback-pay-001' }),
    });
    expect(payFailRes.status).toBe(500);
    assertZeroStatePersisted();

    // Step 2 failure: shipment update fails -> payments & batch rolled back
    mockState.failStep = 'SHIPMENT_UPDATE';
    const shipFailRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, idempotencyKey: 'rollback-ship-001' }),
    });
    expect(shipFailRes.status).toBe(500);
    assertZeroStatePersisted();

    // Step 3 failure: ledger account 6030 missing/inactive -> CONFIG_MISSING (503) & full rollback
    mockState.failStep = null;
    mockState.activeLedgerAccounts = ['1020', '1010']; // missing 6030
    const acctMissingRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, idempotencyKey: 'rollback-acct-001' }),
    });
    expect(acctMissingRes.status).toBe(503);
    const acctJson = (await acctMissingRes.json()) as {
      error: { code: string; messages: { en: string; km: string } };
    };
    expect(acctJson.error.code).toBe('CONFIG_MISSING');
    expect(acctJson.error.messages.km).toContain('6030');
    assertZeroStatePersisted();

    // Step 4 failure: journal entry posting raises (e.g. closed period) -> 409 & full rollback
    mockState.activeLedgerAccounts = ['6030', '1020', '1010'];
    mockState.failStep = 'JOURNAL_POST';
    const jeFailRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...basePayload, idempotencyKey: 'rollback-je-001' }),
    });
    expect(jeFailRes.status).toBe(409);
    assertZeroStatePersisted();
  });

  it('rejects concurrent settle calls with different idempotency keys targeting the same shipments so exactly one succeeds', async () => {
    const token = makeFakeJwt();
    const makePayload = (idempotencyKey: string) => ({
      idempotencyKey,
      shippingProviderId: JTE_PROVIDER_ID,
      payoutDate: '2026-06-30',
      paymentMethodId: BANK_METHOD_ID,
      items: [
        {
          shipmentId: SHIPMENT_A_ID,
          reportedCodKhr: 50000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 49500,
        },
      ],
    });

    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(makePayload('concurrent-key-1')),
      }),
      fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(makePayload('concurrent-key-2')),
      }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);
    expect(mockState.batches).toHaveLength(1);
    expect(mockState.payments).toHaveLength(1);
  });

  it('enforces cash session ownership for CASH method, blocks FAILED COD orders, and enforces seller ownership', async () => {
    const token = makeFakeJwt();

    // 1. CASH without open session -> 400
    const missingSession = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-cash-missing-001',
        payoutDate: '2026-06-30',
        paymentMethodId: CASH_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(missingSession.status).toBe(400);

    // 2. CASH with another user's cash session -> 403
    const foreignSession = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-cash-foreign-001',
        payoutDate: '2026-06-30',
        paymentMethodId: CASH_METHOD_ID,
        cashSessionId: OTHER_CASH_SESSION_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(foreignSession.status).toBe(403);

    // 3. FAILED COD order -> 400
    const failedCod = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-failed-cod-001',
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_FAILED_ID,
            reportedCodKhr: 30000,
            reportedCourierFeeKhr: 300,
            reportedNetPaidKhr: 29700,
          },
        ],
      }),
    });
    expect(failedCod.status).toBe(400);

    // 4. Cashier settling another seller's shipment -> 403
    const otherSeller = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-other-seller-001',
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(otherSeller.status).toBe(403);

    // 5. Manager with sales.void can settle another seller's shipment cleanly using owned cash session
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void'];
    invalidateAuthCache();

    const managerOwnedCash = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-mgr-owned-cash-001',
        payoutDate: '2026-06-30',
        paymentMethodId: CASH_METHOD_ID,
        cashSessionId: OWNED_CASH_SESSION_ID,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(managerOwnedCash.status).toBe(201);
  });

  it('GET /api/shipments/payout-batches handles schemaPending gracefully and returns settled batches', async () => {
    const token = makeFakeJwt();

    mockState.batchSchemaMissing = true;
    const pendingRes = await fetch(`${baseUrl}/api/shipments/payout-batches`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { schemaPending?: boolean; batches: unknown[] };
    expect(pendingJson.schemaPending).toBe(true);
    expect(pendingJson.batches).toEqual([]);

    mockState.batchSchemaMissing = false;
    await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        idempotencyKey: 'payout-list-check-001',
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });

    const listRes = await fetch(`${baseUrl}/api/shipments/payout-batches`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      ok: boolean;
      batches: Array<{ batchNumber: string; totalNetPayoutKhr: number }>;
    };
    expect(listJson.ok).toBe(true);
    expect(listJson.batches).toHaveLength(1);
    expect(listJson.batches[0]?.totalNetPayoutKhr).toBe(49500);
  });

  it('Task 3: rejects NET_MATH_MISMATCH, blocks unacknowledged short-payment, respects tolerance boundary, enforces Option 2 partial settlement + VARIANCE_FLAGGED, and honors admin self-approval threshold', async () => {
    const token = makeFakeJwt();

    // 1. net != cod - fee (NET_MATH_MISMATCH) is ALWAYS rejected (even with acknowledgeVariance: true by admin)
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve', 'settings.manage', 'sales.void'];
    invalidateAuthCache();

    const netMathRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-net-math-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 48000, // 50000 - 500 = 49500 != 48000
          },
        ],
      }),
    });
    expect(netMathRes.status).toBe(400);
    const netMathJson = (await netMathRes.json()) as {
      error: { code: string; messages: { en: string; km: string } };
    };
    expect(netMathJson.error.code).toBe('VALIDATION_FAILED');
    expect(netMathJson.error.messages.en).toContain('NET_MATH_MISMATCH');
    expect(mockState.payments).toHaveLength(0);

    // 2. Tolerance boundary: diff === 100 KHR (within tolerance) settles cleanly as SETTLED when variance is acknowledged under default OFF setting
    const boundaryOkRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-boundary-ok-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_B_ID, // system cod=44000, fee=500, net=43500
            reportedCodKhr: 43900, // diff = 100 <= tolerance 100
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 43400, // diff vs target 43500 = 100 <= 100
          },
        ],
      }),
    });
    expect(boundaryOkRes.status).toBe(201);
    const settledB = mockState.shipments.find((s) => s.id === SHIPMENT_B_ID);
    expect(settledB?.reconciliation_status).toBe('SETTLED');
    expect(settledB?.shortage_amount_khr).toBeNull();
    expect(Number(mockState.salesById[SALE_CUST_B_ID]?.outstanding_usd)).toBe(0);

    // 3. Tolerance boundary exceeded by 1 KHR (diff = 101 > 100) without acknowledgeVariance -> rejected (400)
    const boundaryFailRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-boundary-fail-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID, // cod=50000, fee=500, net=49500
            reportedCodKhr: 49899, // diff = 101 > tolerance 100
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49399,
          },
        ],
      }),
    });
    expect(boundaryFailRes.status).toBe(400);

    // 4. Short payment without acknowledgement -> 400 VALIDATION_FAILED
    const unackedShortRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-unacked-short-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(unackedShortRes.status).toBe(400);

    // 5. Cashier (no approval permission) sending acknowledgeVariance: true -> 403 AUTH_FORBIDDEN
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage'];
    invalidateAuthCache();

    const cashierAckRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-cashier-ack-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(cashierAckRes.status).toBe(403);

    // 5b. Manager with only sales.void + expenses.approve (lacking cod.variance.approve) sending acknowledgeVariance -> 403 AUTH_FORBIDDEN
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'sales.void', 'expenses.approve'];
    invalidateAuthCache();

    const mgrLegacyPermRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-mgr-legacy-ack-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID,
            reportedCodKhr: 30000,
            reportedCourierFeeKhr: 300,
            reportedNetPaidKhr: 29700,
          },
        ],
      }),
    });
    expect(mgrLegacyPermRes.status).toBe(403);

    // 6. Non-admin manager with cod.variance.approve self-approving variance on own sale -> 403 SELF_APPROVAL_FORBIDDEN
    mockState.roleKey = 'manager';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve', 'sales.void'];
    invalidateAuthCache();

    const managerSelfRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-mgr-self-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_A_ID, // owned by USER_ID
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(managerSelfRes.status).toBe(403);
    const mgrSelfJson = (await managerSelfRes.json()) as { error: { code: string } };
    expect(mgrSelfJson.error.code).toBe('SELF_APPROVAL_FORBIDDEN');

    // 7. Non-admin manager approving variance on ANOTHER seller's shipment -> Option 2 Partial Settlement + VARIANCE_FLAGGED!
    const paymentsBeforePartial = mockState.payments.length;
    const managerOtherRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-mgr-other-partial-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID, // cod=40000, fee=400, net=39600, sale outstanding=9.76
            reportedCodKhr: 30000,
            reportedCourierFeeKhr: 300,
            reportedNetPaidKhr: 29700,
            // Fake/tampered client text must be ignored; server computes canonical enum codes
            varianceReasons: ['FAKE_CLIENT_TEXT_IGNORED'],
          },
        ],
      }),
    });
    expect(managerOtherRes.status).toBe(201);
    const mgrOtherJson = (await managerOtherRes.json()) as {
      settledShipmentCount: number;
      varianceFlaggedCount: number;
      batch: { totalSettledUsd: number; totalCourierFeeKhr: number };
    };
    expect(mgrOtherJson.settledShipmentCount).toBe(0);
    expect(mgrOtherJson.varianceFlaggedCount).toBe(1);
    expect(mockState.payments).toHaveLength(paymentsBeforePartial + 1);
    // Allocated USD is ONLY actual paid (29700 + 300 = 30000 KHR / 4100 = 7.3171 USD), NOT 9.76!
    expect(mgrOtherJson.batch.totalSettledUsd).toBeCloseTo(7.3171, 4);
    expect(Number(mockState.salesById[SALE_OTHER_SELLER_ID]?.outstanding_usd)).toBeCloseTo(2.4429, 4);
    expect(mockState.salesById[SALE_OTHER_SELLER_ID]?.status).toBe('COD');
    expect(mockState.salesById[SALE_OTHER_SELLER_ID]?.delivery_status).toBe('IN_TRANSIT');

    const flaggedShip = mockState.shipments.find((s) => s.id === SHIPMENT_OTHER_SELLER_ID);
    expect(flaggedShip?.reconciliation_status).toBe('VARIANCE_FLAGGED');
    expect(flaggedShip?.shortage_amount_khr).toBe(9900); // 39600 - 29700
    expect(flaggedShip?.variance_reason).toBe('COD_AMOUNT_MISMATCH, SHORT_PAYMENT');
    expect(String(flaggedShip?.variance_reason)).not.toContain('FAKE_CLIENT_TEXT_IGNORED');

    // Re-settling a shipment already VARIANCE_FLAGGED in a batch must fail with 409 CONFLICT_DUPLICATE
    const resettledFlagged = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-resettle-flagged-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_OTHER_SELLER_ID,
            reportedCodKhr: 30000,
            reportedCourierFeeKhr: 300,
            reportedNetPaidKhr: 29700,
          },
        ],
      }),
    });
    expect(resettledFlagged.status).toBe(409);

    // 8. Admin self-approval threshold governance (migrations 0014/0018):
    // Shortage on SHIPMENT_A_ID is 50000->40000 (~$2.44 variance); threshold = $1.00 -> 403 SELF_APPROVAL_THRESHOLD_EXCEEDED
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve', 'settings.manage', 'sales.void'];
    mockState.selfApprovalThresholdUsd = 1.0;
    invalidateAuthCache();

    const adminOverThreshold = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-admin-over-thresh-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 40000,
            reportedCourierFeeKhr: 400,
            reportedNetPaidKhr: 39600,
          },
        ],
      }),
    });
    expect(adminOverThreshold.status).toBe(403);
    const overJson = (await adminOverThreshold.json()) as { error: { code: string } };
    expect(overJson.error.code).toBe('SELF_APPROVAL_THRESHOLD_EXCEEDED');

    // Raise threshold to $10.00 -> admin self-approval succeeds & records partial payment + capped fee JE
    mockState.selfApprovalThresholdUsd = 10.0;
    const adminWithinThreshold = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task3-admin-within-thresh-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          {
            shipmentId: SHIPMENT_A_ID, // Fee overcharge: 50000 COD, courier charged 5000 fee, paid 45000 net (expected fee 500)
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 5000,
            reportedNetPaidKhr: 45000,
          },
        ],
      }),
    });
    expect(adminWithinThreshold.status).toBe(201);
    const adminWithinJson = (await adminWithinThreshold.json()) as {
      varianceFlaggedCount: number;
      batch: { totalCourierFeeKhr: number; totalSettledUsd: number };
    };
    expect(adminWithinJson.varianceFlaggedCount).toBe(1);
    // Recognized fee capped at 500 (not 5000); allocated USD = (45000 + 500) / 4100 = 11.0976 USD!
    expect(adminWithinJson.batch.totalCourierFeeKhr).toBe(500);
    expect(adminWithinJson.batch.totalSettledUsd).toBeCloseTo(11.0976, 4);
    expect(Number(mockState.salesById[SALE_CUST_A_ID]?.outstanding_usd)).toBeCloseTo(1.1024, 4);
    expect(mockState.salesById[SALE_CUST_A_ID]?.status).toBe('COD');

    const flaggedA = mockState.shipments.find((s) => s.id === SHIPMENT_A_ID);
    expect(flaggedA?.reconciliation_status).toBe('VARIANCE_FLAGGED');
    expect(flaggedA?.shortage_amount_khr).toBe(4500);
    expect(flaggedA?.variance_reason).toBe('COURIER_FEE_DEVIATION, SHORT_PAYMENT');
  });

  it('Task 5: blocks DRAFT_AI and NEEDS_RESCAN shipments in import-payout/preview and reconcile-batch until approved', async () => {
    const token = makeFakeJwt();
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'settings.manage', 'reports.view'];
    invalidateAuthCache();

    // Mark SHIPMENT_A_ID as NEEDS_RESCAN
    const shipA = mockState.shipments.find((s) => s.id === SHIPMENT_A_ID)!;
    shipA.review_status = 'NEEDS_RESCAN';

    // 1. Direct reconcile-batch call must be rejected (400 VALIDATION_FAILED)
    const blockedRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task5-unapproved-block-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(blockedRes.status).toBe(400);
    const blockedJson = (await blockedRes.json()) as {
      error: { code: string; messages: { en: string; km: string } };
    };
    expect(blockedJson.error.code).toBe('VALIDATION_FAILED');
    expect(blockedJson.error.messages.en).toContain('must be approved');
    expect(mockState.payments).toHaveLength(0);

    // 2. Preview upload classifies NEEDS_RESCAN row as REVIEW_NOT_APPROVED and non-selectable
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Payout');
    ws.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'COD', 'Fee', 'Net', 'Status', 'Date']);
    ws.addRow(['J01000000201', 'Cust A', '012', 50000, 500, 49500, 'Paid', '2026-06-30']);
    const buf = await wb.xlsx.writeBuffer();

    const previewRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        filename: 'jt-task5-check.xlsx',
        fileBase64: Buffer.from(buf).toString('base64'),
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      rows: Array<{ varianceReasons: string[]; canSettle: boolean }>;
    };
    expect(previewJson.rows[0]?.varianceReasons).toContain('REVIEW_NOT_APPROVED');
    expect(previewJson.rows[0]?.canSettle).toBe(false);

    // 3. After approving review_status -> settle succeeds cleanly
    mockState.shipments.find((s) => s.id === SHIPMENT_A_ID)!.review_status = 'APPROVED';
    const settleOkRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'task5-approved-ok-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(settleOkRes.status).toBe(201);
  });

  it('Audit Fixes 5.1 & 5.3: blocks unlinked (sale_id=null), non-COD, and payout_batch_id-linked shipments in preview and reconcile-batch', async () => {
    const token = makeFakeJwt();
    mockState.roleKey = 'admin';
    mockState.rolePermissions = [
      'pos.access',
      'cod.waybill.manage',
      'cod.variance.approve',
      'settings.manage',
      'reports.view',
    ];
    invalidateAuthCache();

    // 1. Unlinked shipment (sale_id: null)
    const shipA = mockState.shipments.find((s) => s.id === SHIPMENT_A_ID)!;
    shipA.sale_id = null;
    shipA.sales = null;
    shipA.review_status = 'APPROVED';

    // 2. Non-COD sale shipment (COMPLETED)
    const shipB = mockState.shipments.find((s) => s.id === SHIPMENT_B_ID)!;
    mockState.salesById[SALE_CUST_B_ID]!.status = 'COMPLETED';

    // 3. Shipment with payout_batch_id set even if reconciliation_status were reset
    const shipWalkin = mockState.shipments.find((s) => s.id === SHIPMENT_WALKIN_ID)!;
    shipWalkin.payout_batch_id = 'ffffffff-ffff-4fff-8fff-999999999999';
    shipWalkin.reconciliation_status = 'UNRECONCILED';

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Payout');
    ws.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'COD', 'Fee', 'Net', 'Status', 'Date']);
    ws.addRow(['J01000000201', 'Cust A', '012', 50000, 500, 49500, 'Paid', '2026-06-30']);
    ws.addRow(['J01000000202', 'Cust B', '013', 44000, 500, 43500, 'Paid', '2026-06-30']);
    ws.addRow(['J01000000203', 'Walkin', '014', 54000, 600, 53400, 'Paid', '2026-06-30']);
    const buf = await wb.xlsx.writeBuffer();

    const previewRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        filename: 'jt-audit-51-53.xlsx',
        fileBase64: Buffer.from(buf).toString('base64'),
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      rows: Array<{
        awbNumber: string;
        matchStatus: string;
        varianceReasons: string[];
        canSettle: boolean;
      }>;
    };
    const rowUnlinked = previewJson.rows.find((r) => r.awbNumber === 'J01000000201');
    const rowNonCod = previewJson.rows.find((r) => r.awbNumber === 'J01000000202');
    const rowBatchLinked = previewJson.rows.find((r) => r.awbNumber === 'J01000000203');

    expect(rowUnlinked).toMatchObject({
      matchStatus: 'VARIANCE',
      canSettle: false,
    });
    expect(rowUnlinked?.varianceReasons).toContain('UNLINKED_WAYBILL');
    expect(rowNonCod).toMatchObject({
      matchStatus: 'VARIANCE',
      canSettle: false,
    });
    expect(rowNonCod?.varianceReasons).toContain('SALE_NOT_COD');
    expect(rowBatchLinked).toMatchObject({
      matchStatus: 'ALREADY_SETTLED',
      canSettle: false,
      varianceReasons: ['ALREADY_SETTLED'],
    });

    // Direct reconcile-batch calls for each blocked category fail cleanly without side effects
    const unlinkedRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'audit-53-unlinked-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(unlinkedRes.status).toBe(400);

    const nonCodRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'audit-53-noncod-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_B_ID,
            reportedCodKhr: 44000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 43500,
          },
        ],
      }),
    });
    expect(nonCodRes.status).toBe(400);

    const batchLinkedRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'audit-51-batchlinked-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_WALKIN_ID,
            reportedCodKhr: 54000,
            reportedCourierFeeKhr: 600,
            reportedNetPaidKhr: 53400,
          },
        ],
      }),
    });
    expect(batchLinkedRes.status).toBe(409);
    expect(mockState.payments).toHaveLength(0);
    expect(mockState.batches).toHaveLength(0);
  });

  it('Task 4: rejects invalid file extensions/MIME/sizes and enforces configurable payout_batch_max_rows', async () => {
    const token = makeFakeJwt();
    const validBase64 = await makeSamplePayoutXlsxBase64();

    // 1. Non-.xlsx extension rejected (400 FILE_TYPE_NOT_ALLOWED)
    const badExtRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: validBase64,
        filename: 'jt-payout.csv',
      }),
    });
    expect(badExtRes.status).toBe(400);
    const badExtJson = (await badExtRes.json()) as { error?: { code?: string } };
    expect(badExtJson.error?.code).toBe('FILE_TYPE_NOT_ALLOWED');

    // 2. Disallowed MIME type rejected (400 FILE_TYPE_NOT_ALLOWED)
    const badMimeRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: validBase64,
        filename: 'jt-payout.xlsx',
        mimeType: 'text/csv',
      }),
    });
    expect(badMimeRes.status).toBe(400);
    const badMimeJson = (await badMimeRes.json()) as { error?: { code?: string } };
    expect(badMimeJson.error?.code).toBe('FILE_TYPE_NOT_ALLOWED');

    // 3. Oversized (> 3 MB) payload rejected (400 FILE_TOO_LARGE)
    const oversizedBuf = Buffer.alloc(3 * 1024 * 1024 + 16, 0x41);
    oversizedBuf[0] = 0x50;
    oversizedBuf[1] = 0x4b;
    oversizedBuf[2] = 0x03;
    oversizedBuf[3] = 0x04;
    const tooLargeRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: oversizedBuf.toString('base64'),
        filename: 'huge-payout.xlsx',
      }),
    });
    expect(tooLargeRes.status).toBe(400);
    const tooLargeJson = (await tooLargeRes.json()) as { error?: { code?: string } };
    expect(tooLargeJson.error?.code).toBe('FILE_TOO_LARGE');

    // 4. Configurable payout_batch_max_rows = 2 rejects 3-row preview & 3-item reconcile-batch
    mockState.payoutBatchMaxRows = 2;
    const overCapPreview = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: validBase64,
        filename: 'jt-3-rows.xlsx',
      }),
    });
    expect(overCapPreview.status).toBe(400);

    const overCapSettle = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't4-over-cap-001',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
          {
            shipmentId: SHIPMENT_B_ID,
            reportedCodKhr: 44000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 43500,
          },
          {
            shipmentId: SHIPMENT_WALKIN_ID,
            reportedCodKhr: 54000,
            reportedCourierFeeKhr: 600,
            reportedNetPaidKhr: 53400,
          },
        ],
      }),
    });
    expect(overCapSettle.status).toBe(400);
    expect(mockState.batches).toHaveLength(0);
  });

  it('Task 4: computes SHA-256 on preview, warns and rejects duplicate file settlement (409), allows modified file, and preserves idempotency_key replay', async () => {
    const token = makeFakeJwt();

    // File 1 contains only SHIPMENT_A and SHIPMENT_B
    const wb1 = new ExcelJS.Workbook();
    const ws1 = wb1.addWorksheet('Payout');
    ws1.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'Original COD', 'Courier Fee', 'Net Paid Amount', 'Status', 'Payout Date']);
    ws1.addRow(['J01000000201', 'Cust A', '012111111', 50000, 500, 49500, 'Paid', '2026-06-30']);
    ws1.addRow(['J01000000202', 'Cust B', '012222222', 44000, 500, 43500, 'Paid', '2026-06-30']);
    const file1Base64 = Buffer.from(await wb1.xlsx.writeBuffer()).toString('base64');

    // First preview: clean, no duplicateFileWarning
    const p1 = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: file1Base64,
        filename: 'jt-week1.xlsx',
      }),
    });
    expect(p1.status).toBe(200);
    const p1Json = (await p1.json()) as {
      fileSha256: string;
      duplicateFileWarning: null | { alreadyImported: boolean; existingBatch: { batchNumber: string } };
    };
    expect(p1Json.fileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(p1Json.duplicateFileWarning).toBeNull();

    // Confirm settle File 1 -> 201
    const settle1 = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't4-file1-key-1',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        sourceFilename: 'jt-week1.xlsx',
        sourceFileSha256: p1Json.fileSha256,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
          {
            shipmentId: SHIPMENT_B_ID,
            reportedCodKhr: 44000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 43500,
          },
        ],
      }),
    });
    expect(settle1.status).toBe(201);
    const settle1Json = (await settle1.json()) as {
      batch: { id: string; batchNumber: string; sourceFileSha256?: string | null };
    };
    expect(settle1Json.batch.sourceFileSha256).toBe(p1Json.fileSha256);

    // Same idempotencyKey replay -> 200 idempotentReplay: true
    const replay1 = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't4-file1-key-1',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        sourceFilename: 'jt-week1.xlsx',
        sourceFileSha256: p1Json.fileSha256,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
          {
            shipmentId: SHIPMENT_B_ID,
            reportedCodKhr: 44000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 43500,
          },
        ],
      }),
    });
    expect(replay1.status).toBe(200);
    const replay1Json = (await replay1.json()) as { idempotentReplay?: boolean };
    expect(replay1Json.idempotentReplay).toBe(true);

    // Second preview of exact same file -> duplicateFileWarning with existingBatch
    const p2 = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: file1Base64,
        filename: 'jt-week1-renamed.xlsx',
      }),
    });
    expect(p2.status).toBe(200);
    const p2Json = (await p2.json()) as {
      fileSha256: string;
      duplicateFileWarning: null | {
        alreadyImported: boolean;
        fileSha256: string;
        existingBatch: { batchNumber: string; sourceFileSha256?: string | null };
      };
    };
    expect(p2Json.fileSha256).toBe(p1Json.fileSha256);
    expect(p2Json.duplicateFileWarning).toMatchObject({
      alreadyImported: true,
      fileSha256: p1Json.fileSha256,
      existingBatch: {
        batchNumber: settle1Json.batch.batchNumber,
      },
    });

    // Confirming exact same SHA-256 with a new idempotencyKey -> 409 CONFLICT_DUPLICATE (even with another unsettled item)
    const dupConfirm = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't4-file1-key-new',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        sourceFilename: 'jt-week1-renamed.xlsx',
        sourceFileSha256: p1Json.fileSha256,
        items: [
          {
            shipmentId: SHIPMENT_WALKIN_ID,
            reportedCodKhr: 54000,
            reportedCourierFeeKhr: 600,
            reportedNetPaidKhr: 53400,
          },
        ],
      }),
    });
    expect(dupConfirm.status).toBe(409);
    const dupConfirmJson = (await dupConfirm.json()) as { error?: { code?: string } };
    expect(dupConfirmJson.error?.code).toBe('CONFLICT_DUPLICATE');

    // Modified/corrected file (includes SHIPMENT_A already settled + SHIPMENT_WALKIN unsettled) -> new SHA-256
    const wb2 = new ExcelJS.Workbook();
    const ws2 = wb2.addWorksheet('Payout');
    ws2.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'Original COD', 'Courier Fee', 'Net Paid Amount', 'Status', 'Payout Date']);
    ws2.addRow(['J01000000201', 'Cust A', '012111111', 50000, 500, 49500, 'Paid', '2026-06-30']);
    ws2.addRow(['J01000000203', 'Walk-in', '012333333', 54000, 600, 53400, 'Paid', '2026-06-30']);
    const file2Base64 = Buffer.from(await wb2.xlsx.writeBuffer()).toString('base64');

    const pModified = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64: file2Base64,
        filename: 'jt-week1-corrected.xlsx',
      }),
    });
    expect(pModified.status).toBe(200);
    const pModJson = (await pModified.json()) as {
      fileSha256: string;
      duplicateFileWarning: null | Record<string, unknown>;
      rows: Array<{ awbNumber: string; matchStatus: string; canSettle: boolean }>;
    };
    expect(pModJson.fileSha256).not.toBe(p1Json.fileSha256);
    expect(pModJson.duplicateFileWarning).toBeNull();
    expect(pModJson.rows.find((r) => r.awbNumber === 'J01000000201')).toMatchObject({
      matchStatus: 'ALREADY_SETTLED',
      canSettle: false,
    });
    expect(pModJson.rows.find((r) => r.awbNumber === 'J01000000203')).toMatchObject({
      matchStatus: 'MATCHED',
      canSettle: true,
    });

    // Settling the remaining unsettled shipment from corrected file succeeds (201)
    const settleModified = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't4-file2-key-1',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        sourceFilename: 'jt-week1-corrected.xlsx',
        sourceFileSha256: pModJson.fileSha256,
        items: [
          {
            shipmentId: SHIPMENT_WALKIN_ID,
            reportedCodKhr: 54000,
            reportedCourierFeeKhr: 600,
            reportedNetPaidKhr: 53400,
          },
        ],
      }),
    });
    expect(settleModified.status).toBe(201);
    expect(mockState.batches).toHaveLength(2);
  });

  it('Task 4: concurrent reconcile-batch requests with the same sourceFileSha256 and different idempotencyKeys create exactly one batch', async () => {
    const token = makeFakeJwt();
    const sharedSha256 = 'a'.repeat(64);

    // Trigger both simultaneously against different unsettled shipments so only the file-hash guard decides the winner
    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 't4-conc-1',
          shippingProviderId: JTE_PROVIDER_ID,
          payoutDate: '2026-06-30',
          paymentMethodId: BANK_METHOD_ID,
          sourceFilename: 'jt-conc.xlsx',
          sourceFileSha256: sharedSha256,
          items: [
            {
              shipmentId: SHIPMENT_A_ID,
              reportedCodKhr: 50000,
              reportedCourierFeeKhr: 500,
              reportedNetPaidKhr: 49500,
            },
          ],
        }),
      }),
      fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 't4-conc-2',
          shippingProviderId: JTE_PROVIDER_ID,
          payoutDate: '2026-06-30',
          paymentMethodId: BANK_METHOD_ID,
          sourceFilename: 'jt-conc.xlsx',
          sourceFileSha256: sharedSha256,
          items: [
            {
              shipmentId: SHIPMENT_B_ID,
              reportedCodKhr: 44000,
              reportedCourierFeeKhr: 500,
              reportedNetPaidKhr: 43500,
            },
          ],
        }),
      }),
    ]);

    expect([res1.status, res2.status].sort((a, b) => a - b)).toEqual([201, 409]);
    expect(mockState.batches).toHaveLength(1);
    expect(mockState.payments).toHaveLength(1);
  });

  it('Task 6 (OFF default): rejects unacknowledged within-tolerance diff (50 KHR and 100 KHR === tolerance) and marks preview row as VARIANCE', async () => {
    const token = makeFakeJwt();
    mockState.payoutAutoSettleWithinTolerance = false;

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Payout');
    ws.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'Original COD', 'Courier Fee', 'Net Paid Amount', 'Status', 'Payout Date']);
    ws.addRow(['J01000000201', 'Chan', '012111111', 50000, 500, 49500, 'Paid', '2026-06-30']); // exact 0 diff
    ws.addRow(['J01000000202', 'Bora', '012222222', 43950, 500, 43450, 'Paid', '2026-06-30']); // within 50 KHR
    const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');

    const previewRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64,
        filename: 't6-off-preview.xlsx',
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      autoSettleWithinToleranceEnabled: boolean;
      summary: { matchedCount: number; varianceCount: number; withinToleranceCount?: number };
      rows: Array<{ awbNumber: string; matchStatus: string; defaultSelected: boolean; varianceReasons: string[]; withinTolerance?: boolean }>;
    };
    expect(previewJson.autoSettleWithinToleranceEnabled).toBe(false);
    expect(previewJson.summary).toMatchObject({
      matchedCount: 1,
      varianceCount: 1,
      withinToleranceCount: 1,
    });
    expect(previewJson.rows.find((r) => r.awbNumber === 'J01000000202')).toMatchObject({
      matchStatus: 'VARIANCE',
      withinTolerance: true,
      defaultSelected: false,
      varianceReasons: ['WITHIN_TOLERANCE_APPROVAL_REQUIRED'],
    });

    // Cashier without acknowledgeVariance -> rejected 400
    const cashierRejectRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-off-cashier-reject',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          { shipmentId: SHIPMENT_B_ID, reportedCodKhr: 43900, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43400 },
        ],
      }),
    });
    expect(cashierRejectRes.status).toBe(400);
    const rejectJson = (await cashierRejectRes.json()) as {
      error: { code: string; messages: { en: string; km: string } };
    };
    expect(rejectJson.error.code).toBe('VALIDATION_FAILED');
    expect(rejectJson.error.messages.en).toContain('Auto-Settle Within Tolerance is OFF');
    expect(rejectJson.error.messages.km).toContain('Auto-Settle Within Tolerance');
    expect(mockState.batches).toHaveLength(0);

    // Exact 0 diff still settles cleanly without acknowledgeVariance
    const exactRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-off-exact-ok',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          { shipmentId: SHIPMENT_A_ID, reportedCodKhr: 50000, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 49500 },
        ],
      }),
    });
    expect(exactRes.status).toBe(201);
    const exactJson = (await exactRes.json()) as { autoSettledWithinTolerance: boolean; batch: { autoSettledWithinTolerance?: boolean } };
    expect(exactJson.autoSettledWithinTolerance).toBe(false);
    expect(exactJson.batch.autoSettledWithinTolerance).toBe(false);

    // Admin with acknowledgeVariance settles the within-tolerance row normally (not flagged autoSettledWithinTolerance)
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve', 'reports.view'];
    const adminAckRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-off-admin-ack',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          { shipmentId: SHIPMENT_B_ID, reportedCodKhr: 43900, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43400 },
        ],
      }),
    });
    expect(adminAckRes.status).toBe(201);
    const adminAckJson = (await adminAckRes.json()) as { autoSettledWithinTolerance: boolean };
    expect(adminAckJson.autoSettledWithinTolerance).toBe(false);
  });

  it('Task 6 (ON): auto-settles exact tolerance boundary (diff === 100 === tolerance_khr) without cod.variance.approve and records batch & audit flags', async () => {
    const token = makeFakeJwt();
    mockState.payoutAutoSettleWithinTolerance = true;
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'reports.view'];

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Payout');
    ws.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'Original COD', 'Courier Fee', 'Net Paid Amount', 'Status', 'Payout Date']);
    ws.addRow(['J01000000201', 'Chan', '012111111', 49950, 500, 49450, 'Paid', '2026-06-30']); // diff 50
    ws.addRow(['J01000000202', 'Bora', '012222222', 43900, 500, 43400, 'Paid', '2026-06-30']); // diff 100 === tolerance
    const fileBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');

    const previewRes = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shippingProviderId: JTE_PROVIDER_ID,
        fileBase64,
        filename: 't6-on-preview.xlsx',
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as {
      autoSettleWithinToleranceEnabled: boolean;
      summary: { matchedCount: number; varianceCount: number; withinToleranceCount?: number };
      rows: Array<{ awbNumber: string; matchStatus: string; defaultSelected: boolean; withinTolerance?: boolean }>;
    };
    expect(previewJson.autoSettleWithinToleranceEnabled).toBe(true);
    expect(previewJson.summary).toMatchObject({
      matchedCount: 2,
      varianceCount: 0,
      withinToleranceCount: 2,
    });
    expect(previewJson.rows.every((r) => r.matchStatus === 'MATCHED' && r.defaultSelected && r.withinTolerance)).toBe(true);

    const settleRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-on-auto-settle',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          { shipmentId: SHIPMENT_A_ID, reportedCodKhr: 49950, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 49450 },
          { shipmentId: SHIPMENT_B_ID, reportedCodKhr: 43900, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43400 },
        ],
      }),
    });
    expect(settleRes.status).toBe(201);
    const settleJson = (await settleRes.json()) as {
      autoSettledWithinTolerance: boolean;
      settledCount: number;
      batch: { id: string; autoSettledWithinTolerance?: boolean };
    };
    expect(settleJson.autoSettledWithinTolerance).toBe(true);
    expect(settleJson.batch.autoSettledWithinTolerance).toBe(true);
    expect(settleJson.settledCount).toBe(2);

    const shipA = mockState.shipments.find((s) => s.id === SHIPMENT_A_ID);
    const shipB = mockState.shipments.find((s) => s.id === SHIPMENT_B_ID);
    expect(shipA?.reconciliation_status).toBe('SETTLED');
    expect(shipB?.reconciliation_status).toBe('SETTLED');
    expect(shipB?.shortage_amount_khr).toBeNull();

    const storedBatch = mockState.batches.find((b) => b.id === settleJson.batch.id);
    expect(storedBatch?.auto_settled_within_tolerance).toBe(true);

    const batchAudit = mockState.auditLogs.find((a) => a.record_id === settleJson.batch.id);
    expect(batchAudit?.after_value).toMatchObject({
      autoSettledWithinTolerance: true,
      autoSettledWithinToleranceCount: 2,
      toleranceKhr: 100,
    });
    expect(batchAudit?.metadata).toMatchObject({
      autoSettledWithinTolerance: true,
      autoSettleSettingEnabled: true,
      autoSettledShipmentIds: [SHIPMENT_A_ID, SHIPMENT_B_ID],
    });
  });

  it('Task 6 (ON): out-of-tolerance diff (101 KHR > 100 KHR or mixed batch) NEVER auto-settles', async () => {
    const token = makeFakeJwt();
    mockState.payoutAutoSettleWithinTolerance = true;
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'reports.view'];

    // 1. Out of tolerance by 1 KHR (diff = 101 > 100) without acknowledgeVariance -> rejected (400)
    const overNoAckRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-on-over-no-ack',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          { shipmentId: SHIPMENT_B_ID, reportedCodKhr: 43899, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43399 },
        ],
      }),
    });
    expect(overNoAckRes.status).toBe(400);
    expect(mockState.batches).toHaveLength(0);

    // 2. Mixed batch (one within 50 KHR, one out of tolerance by 500 KHR) -> never auto-settles; cashier with acknowledgeVariance gets 403
    const mixedCashierAckRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-on-mixed-cashier-ack',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          { shipmentId: SHIPMENT_A_ID, reportedCodKhr: 49950, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 49450 },
          { shipmentId: SHIPMENT_B_ID, reportedCodKhr: 43500, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43000 },
        ],
      }),
    });
    expect(mixedCashierAckRes.status).toBe(403);
    expect(mockState.batches).toHaveLength(0);

    // 3. Admin with cod.variance.approve + acknowledgeVariance settles out-of-tolerance as VARIANCE_FLAGGED, with autoSettledWithinTolerance = false
    mockState.roleKey = 'admin';
    mockState.rolePermissions = ['pos.access', 'cod.waybill.manage', 'cod.variance.approve', 'reports.view'];
    const adminOverRes = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 't6-on-admin-over',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        acknowledgeVariance: true,
        items: [
          { shipmentId: SHIPMENT_B_ID, reportedCodKhr: 43899, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43399 },
        ],
      }),
    });
    expect(adminOverRes.status).toBe(201);
    const adminOverJson = (await adminOverRes.json()) as {
      autoSettledWithinTolerance: boolean;
      varianceFlaggedCount: number;
      batch: { autoSettledWithinTolerance?: boolean };
    };
    expect(adminOverJson.autoSettledWithinTolerance).toBe(false);
    expect(adminOverJson.batch.autoSettledWithinTolerance).toBe(false);
    expect(adminOverJson.varianceFlaggedCount).toBe(1);
    const flaggedShipB = mockState.shipments.find((s) => s.id === SHIPMENT_B_ID);
    expect(flaggedShipB?.reconciliation_status).toBe('VARIANCE_FLAGGED');
  });

  it('F1 & F2: blocks all payout/variance routes with 403 FEATURE_DISABLED when flag is OFF and rejects pos.access-only users on payout-batches GET routes', async () => {
    const token = makeFakeJwt();
    const xlsxBase64 = await makeSamplePayoutXlsxBase64();

    // 1. F2: Even when payout reconciliation is enabled, a cashier with only pos.access cannot view payout batches
    mockState.courierPayoutReconciliationEnabled = true;
    mockState.roleKey = 'cashier';
    mockState.rolePermissions = ['pos.access'];
    invalidateAuthCache();

    const listDenied = await fetch(`${baseUrl}/api/shipments/payout-batches`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listDenied.status).toBe(403);
    const listDeniedBody = (await listDenied.json()) as { error?: { code?: string } };
    expect(listDeniedBody.error?.code).toBe('AUTH_FORBIDDEN');

    const detailDenied = await fetch(
      `${baseUrl}/api/shipments/payout-batches/bbbbbbbb-1111-4111-8111-bbbbbbbbbbb1`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(detailDenied.status).toBe(403);
    const detailDeniedBody = (await detailDenied.json()) as { error?: { code?: string } };
    expect(detailDeniedBody.error?.code).toBe('AUTH_FORBIDDEN');

    // 2. F1: When courier_payout_reconciliation_enabled = false, even Admin with full permissions gets 403 FEATURE_DISABLED
    mockState.courierPayoutReconciliationEnabled = false;
    mockState.roleKey = 'admin';
    mockState.rolePermissions = [
      'pos.access',
      'cod.waybill.manage',
      'cod.variance.approve',
      'reports.view',
      'settings.manage',
    ];
    invalidateAuthCache();

    const previewDisabled = await fetch(`${baseUrl}/api/shipments/import-payout/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'payout.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        fileBase64: xlsxBase64,
      }),
    });
    expect(previewDisabled.status).toBe(403);
    expect(((await previewDisabled.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FEATURE_DISABLED',
    );

    const listDisabled = await fetch(`${baseUrl}/api/shipments/payout-batches`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listDisabled.status).toBe(403);
    expect(((await listDisabled.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FEATURE_DISABLED',
    );

    const detailDisabled = await fetch(
      `${baseUrl}/api/shipments/payout-batches/bbbbbbbb-1111-4111-8111-bbbbbbbbbbb1`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(detailDisabled.status).toBe(403);
    expect(((await detailDisabled.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FEATURE_DISABLED',
    );

    const reconcileDisabled = await fetch(`${baseUrl}/api/shipments/reconcile-batch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        idempotencyKey: 'f1-disabled-reconcile',
        shippingProviderId: JTE_PROVIDER_ID,
        payoutDate: '2026-06-30',
        paymentMethodId: BANK_METHOD_ID,
        items: [
          {
            shipmentId: SHIPMENT_A_ID,
            reportedCodKhr: 50000,
            reportedCourierFeeKhr: 500,
            reportedNetPaidKhr: 49500,
          },
        ],
      }),
    });
    expect(reconcileDisabled.status).toBe(403);
    expect(((await reconcileDisabled.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FEATURE_DISABLED',
    );

    const varianceHistDisabled = await fetch(
      `${baseUrl}/api/shipments/${SHIPMENT_A_ID}/variance-resolutions`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(varianceHistDisabled.status).toBe(403);
    expect(
      ((await varianceHistDisabled.json()) as { error?: { code?: string } }).error?.code,
    ).toBe('FEATURE_DISABLED');

    const resolveDisabled = await fetch(
      `${baseUrl}/api/shipments/${SHIPMENT_A_ID}/resolve-variance`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'f1-disabled-resolve',
          resolution: 'DISPUTE',
          note: 'Feature disabled check',
        }),
      },
    );
    expect(resolveDisabled.status).toBe(403);
    expect(((await resolveDisabled.json()) as { error?: { code?: string } }).error?.code).toBe(
      'FEATURE_DISABLED',
    );
  });
});


