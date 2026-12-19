import type { SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALLOW_ANON_DB_TESTS,
  cleanupDbTestUsers,
  createAnonClient,
  createAuthedUserClient,
  createDbTestUser,
  createServiceRoleClient,
} from './helpers';

const ZERO_UUID = '00000000-0000-4000-8000-000000000000';

interface RestrictedRpcSpec {
  fn: string;
  args: Record<string, unknown>;
}

// Every non-trigger SECURITY DEFINER function across all migrations except
// auth_user_has_permission(TEXT) (which is intentionally granted to `authenticated` for RLS).
const SERVICE_ROLE_ONLY_RPCS: RestrictedRpcSpec[] = [
  {
    fn: 'generate_next_sku',
    args: {
      p_entity_type: 'PRODUCT',
      p_category_prefix: 'BAG',
      p_color_code: null,
      p_size_code: null,
      p_product_sku: null,
    },
  },
  {
    fn: 'generate_next_document_number',
    args: { p_document_type: 'SALES_INVOICE', p_year: 2026 },
  },
  {
    fn: 'apply_stock_movement',
    args: {
      p_variant_id: ZERO_UUID,
      p_warehouse_id: ZERO_UUID,
      p_location_id: ZERO_UUID,
      p_stock_condition: 'AVAILABLE',
      p_movement_type: 'ADJUSTMENT_IN',
      p_quantity_delta_pcs: 1,
      p_unit_cost_usd_snapshot: 1,
      p_fx_rate_snapshot: 4100,
      p_reference_type: 'TEST',
      p_reference_id: ZERO_UUID,
      p_reference_number: 'T-1',
      p_reason_id: null,
      p_reason_snapshot: {},
      p_notes: null,
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'approve_purchase_order',
    args: { p_po_id: ZERO_UUID, p_actor_user_id: ZERO_UUID },
  },
  {
    fn: 'close_or_cancel_purchase_order',
    args: {
      p_po_id: ZERO_UUID,
      p_target_status: 'CANCELLED',
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'confirm_purchase_receipt',
    args: {
      p_receipt_id: ZERO_UUID,
      p_actor_user_id: ZERO_UUID,
      p_is_variance_approval: false,
    },
  },
  {
    fn: 'approve_post_receipt_cost_adjustment',
    args: { p_adjustment_id: ZERO_UUID, p_actor_user_id: ZERO_UUID },
  },
  {
    fn: 'create_purchase_return_atomic',
    args: {
      p_return_number: 'PR-SEC',
      p_receipt_id: ZERO_UUID,
      p_reason: 'security regression check',
      p_fx_rate_snapshot: 4100,
      p_items: [],
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'open_cash_session',
    args: {
      p_register_id: ZERO_UUID,
      p_session_number: 'CS-SEC',
      p_opening_usd: 0,
      p_opening_khr: 0,
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'close_cash_session',
    args: {
      p_session_id: ZERO_UUID,
      p_actual_usd: 0,
      p_actual_khr: 0,
      p_closing_notes: null,
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'confirm_pos_checkout',
    args: {
      p_invoice_number: null,
      p_idempotency_key: 'sec-rpc-pos',
      p_warehouse_id: ZERO_UUID,
      p_cash_session_id: null,
      p_customer_id: null,
      p_price_type: 'RETAIL',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_discount_type: 'NONE',
      p_discount_value: 0,
      p_discount_usd: 0,
      p_subtotal_usd: 10,
      p_total_usd: 10,
      p_total_khr: 41000,
      p_notes: null,
      p_seller_id: ZERO_UUID,
      p_seller_name: 'SecTest',
      p_items: [],
      p_payments: [],
      p_is_cod: false,
      p_courier_name: null,
      p_shipping_provider_id: null,
      p_recipient_name: null,
      p_recipient_phone: null,
      p_recipient_address: null,
      p_recipient_fb_name: null,
    },
  },
  {
    fn: 'reallocate_invoice_customer',
    args: {
      p_sale_id: ZERO_UUID,
      p_new_customer_id: ZERO_UUID,
      p_note: null,
      p_phone: null,
      p_address: null,
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'create_sales_return_atomic',
    args: {
      p_return_number: null,
      p_sale_id: ZERO_UUID,
      p_cash_session_id: null,
      p_reason: 'security regression check',
      p_fx_rate_snapshot: 4100,
      p_items: [],
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'approve_or_execute_sale_void',
    args: {
      p_void_request_id: ZERO_UUID,
      p_actor_user_id: ZERO_UUID,
      p_allow_auto_execute: false,
    },
  },
  {
    fn: 'next_finance_doc_number',
    args: { p_prefix: 'JE', p_seq_name: 'JOURNAL_ENTRY', p_year: 2026 },
  },
  {
    fn: 'post_balanced_journal_entry',
    args: {
      p_source_type: 'MANUAL_ADJUSTMENT',
      p_dedupe_key: 'sec-rpc-je',
      p_entry_date: '2026-12-01',
      p_reference_number: 'JE-SEC',
      p_description: 'security regression check',
      p_original_currency: 'USD',
      p_fx_rate_snapshot: 4100,
      p_lines: [],
      p_actor_user_id: ZERO_UUID,
      p_refs: {},
    },
  },
  {
    fn: 'approve_expense_atomic',
    args: { p_expense_id: ZERO_UUID, p_actor_user_id: ZERO_UUID },
  },
  {
    fn: 'create_unified_payment_atomic',
    args: {
      p_payment_number: 'PAY-SEC',
      p_idempotency_key: 'sec-rpc-pay',
      p_payment_direction: 'INBOUND',
      p_payment_scope: 'CUSTOMER_RECEIPT',
      p_customer_id: null,
      p_supplier_id: null,
      p_cash_session_id: null,
      p_payment_date: '2026-12-01',
      p_currency_code: 'USD',
      p_fx_rate_snapshot: 4100,
      p_notes: null,
      p_tenders: [],
      p_allocations: [],
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'reverse_unified_payment_atomic',
    args: {
      p_payment_id: ZERO_UUID,
      p_reason: 'security regression check',
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'next_backup_code',
    args: { p_prefix: 'BKP' },
  },
  {
    fn: 'check_rate_limit_atomic',
    args: { p_bucket_key: 'sec-rpc-rl', p_window_ms: 60000, p_max_requests: 5 },
  },
  {
    fn: 'get_rate_limit_status',
    args: { p_bucket_key: 'sec-rpc-rl' },
  },
  {
    fn: 'clear_rate_limit_bucket',
    args: { p_bucket_key: 'sec-rpc-rl' },
  },
  {
    fn: 'is_active_admin',
    args: { p_user_id: ZERO_UUID },
  },
  {
    fn: 'create_cod_pending_return_atomic',
    args: {
      p_return_number: null,
      p_sale_id: ZERO_UUID,
      p_reason: 'security regression check',
      p_fx_rate_snapshot: 4100,
      p_items: [],
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'confirm_cod_return_atomic',
    args: {
      p_sale_id: ZERO_UUID,
      p_target_condition: 'AVAILABLE',
      p_notes: null,
      p_actor_user_id: ZERO_UUID,
    },
  },
  {
    fn: 'assert_self_approval_allowed',
    args: {
      p_actor_user_id: ZERO_UUID,
      p_requester_id: ZERO_UUID,
      p_amount_usd: 100,
      p_allow_auto_execute: false,
    },
  },
  {
    fn: 'claim_admin_bootstrap_guard',
    args: { p_action: 'ACQUIRE', p_user_id: ZERO_UUID },
  },
  {
    fn: 'get_applied_migration_count',
    args: {},
  },
  {
    fn: 'settle_courier_payout_batch_atomic',
    args: {
      p_idempotency_key: 'sec-rpc-cpb',
      p_shipping_provider_id: null,
      p_payout_date: '2026-12-01',
      p_payment_method_id: ZERO_UUID,
      p_cash_session_id: null,
      p_courier_fx_rate: null,
      p_default_fx_rate: 4100,
      p_source_filename: null,
      p_notes: null,
      p_items: [],
      p_actor_user_id: ZERO_UUID,
      p_can_manage_all: false,
      p_acknowledge_variance: false,
      p_can_approve_variance: false,
      p_source_file_sha256: null,
    },
  },
  {
    fn: 'attach_courier_waybill_atomic',
    args: {
      p_shipment_id: null,
      p_shipping_provider_id: ZERO_UUID,
      p_sale_id: null,
      p_update_sale_id: false,
      p_awb_number: 'J01438160000',
      p_payload: {},
      p_actor_user_id: ZERO_UUID,
      p_can_manage_all: false,
      p_default_fx_rate: 4100,
      p_override_cod_reason: null,
      p_can_approve_review: false,
      p_extraction_id: null,
    },
  },
  {
    fn: 'resolve_courier_variance_atomic',
    args: {
      p_shipment_id: ZERO_UUID,
      p_resolution: 'DISPUTE',
      p_note: 'security regression check',
      p_actor_user_id: ZERO_UUID,
      p_idempotency_key: 'sec-rpc-res',
      p_payment_method_id: null,
      p_cash_session_id: null,
      p_resolution_date: '2026-12-01',
      p_received_amount_khr: null,
      p_can_approve_variance: false,
    },
  },
  {
    fn: 'consume_waybill_ai_daily_quota',
    args: {
      p_user_id: ZERO_UUID,
      p_usage_date: '2026-12-09',
    },
  },
  {
    fn: 'release_waybill_ai_daily_quota',
    args: {
      p_user_id: ZERO_UUID,
      p_usage_date: '2026-12-09',
    },
  },
  {
    fn: 'mark_cod_received_atomic',
    args: {
      p_sale_id: ZERO_UUID,
      p_idempotency_key: 'sec-rpc-cod-recv',
      p_payment_date: '2026-12-09',
      p_notes: null,
      p_actor_user_id: ZERO_UUID,
      p_override_no_waybill_reason: null,
      p_fx_rate_snapshot: 4100,
    },
  },
  {
    fn: 'mark_cod_not_received_atomic',
    args: {
      p_sale_id: ZERO_UUID,
      p_outcome: 'FAILED',
      p_reason: 'security regression check',
      p_fx_rate_snapshot: 4100,
      p_items: null,
      p_actor_user_id: ZERO_UUID,
    },
  },
];

function assertPermissionDenied(
  roleLabel: 'anon' | 'authenticated',
  fn: string,
  error: { code?: string; message?: string } | null,
): void {
  expect(
    error,
    `Expected ${roleLabel}.rpc('${fn}') to fail with permission denied (42501), but it succeeded`,
  ).not.toBeNull();

  // Fail loudly if PostgREST could not find the function signature (test bug, not permission denied)
  expect(
    error?.code,
    `Expected ${roleLabel}.rpc('${fn}') to hit PostgreSQL privilege check, got PostgREST signature error: ${error?.message}`,
  ).not.toBe('PGRST202');

  const isDenied =
    error?.code === '42501' || /permission denied/i.test(error?.message ?? '');
  expect(
    isDenied,
    `Expected ${roleLabel}.rpc('${fn}') to return 42501 permission denied, got code=${error?.code} message=${error?.message}`,
  ).toBe(true);
}

describe.skipIf(!ALLOW_ANON_DB_TESTS)(
  'Real Postgres DB: SECURITY DEFINER RPC Privilege Lock-Down (Migration 0007+ Regression)',
  () => {
    let serviceAdmin: SupabaseClient;
    let anonClient: SupabaseClient;
    let authedAdminClient: SupabaseClient;
    const createdUserIds: string[] = [];

    beforeAll(async () => {
      serviceAdmin = createServiceRoleClient();
      anonClient = createAnonClient();

      // Create an active admin user to prove even a privileged authenticated JWT cannot bypass REVOKE EXECUTE
      const adminUser = await createDbTestUser(serviceAdmin, 'admin', 'rpc_sec', createdUserIds);
      const signInRes = await anonClient.auth.signInWithPassword({
        email: adminUser.email,
        password: adminUser.password,
      });
      if (signInRes.error || !signInRes.data.session?.access_token) {
        throw new Error(`Failed signing in admin test user for RPC regression: ${signInRes.error?.message}`);
      }
      authedAdminClient = createAuthedUserClient(signInRes.data.session.access_token);
    });

    afterAll(async () => {
      await cleanupDbTestUsers(serviceAdmin, createdUserIds);
    });

    it(`denies direct RPC execution for anon and authenticated roles across all ${SERVICE_ROLE_ONLY_RPCS.length} service_role-only SECURITY DEFINER functions`, async () => {
      for (const spec of SERVICE_ROLE_ONLY_RPCS) {
        const [anonRes, authedRes] = await Promise.all([
          anonClient.rpc(spec.fn, spec.args),
          authedAdminClient.rpc(spec.fn, spec.args),
        ]);

        assertPermissionDenied('anon', spec.fn, anonRes.error);
        assertPermissionDenied('authenticated', spec.fn, authedRes.error);
      }
    });

    it('denies anon on auth_user_has_permission while allowing authenticated RLS evaluation', async () => {
      const [anonRes, authedRes] = await Promise.all([
        anonClient.rpc('auth_user_has_permission', { p_permission_key: 'pos.access' }),
        authedAdminClient.rpc('auth_user_has_permission', { p_permission_key: 'pos.access' }),
      ]);

      assertPermissionDenied('anon', 'auth_user_has_permission', anonRes.error);
      expect(authedRes.error).toBeNull();
      expect(authedRes.data).toBe(true);
    });

    it('denies direct anon and authenticated table access to courier_waybill_extractions', async () => {
      const [anonSel, authSel, anonIns, authIns] = await Promise.all([
        anonClient.from('courier_waybill_extractions').select('id').limit(1),
        authedAdminClient.from('courier_waybill_extractions').select('id').limit(1),
        anonClient.from('courier_waybill_extractions').insert({
          awb_number: 'J01438160001',
          ai_confidence: 0.99,
          created_by: ZERO_UUID,
        }),
        authedAdminClient.from('courier_waybill_extractions').insert({
          awb_number: 'J01438160002',
          ai_confidence: 0.99,
          created_by: ZERO_UUID,
        }),
      ]);

      // Zero RLS policies on courier_waybill_extractions -> SELECT returns empty or 42501, INSERT always denied (42501)
      expect(anonIns.error).not.toBeNull();
      expect(authIns.error).not.toBeNull();
      expect(anonSel.data ?? []).toHaveLength(0);
      expect(authSel.data ?? []).toHaveLength(0);
    });
  },
);
