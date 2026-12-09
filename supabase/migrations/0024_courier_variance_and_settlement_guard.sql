-- ============================================================================
-- RetailPro — Migration 0024: Courier Variance Reopen Guard, Unlinked Waybill
--                            Settlement Block & Dedicated Variance Permission
-- Status: Staged for manual review (requires 0001..0023 applied first)
--
-- Scope:
--   1. Finding 5.1 [P1] — Prevent VARIANCE_FLAGGED / DISPUTED Reopen & Duplicate Settle:
--      - Upgrade `guard_courier_shipment_settled_transition()` trigger to freeze
--        `payout_batch_id` once assigned, block reopening VARIANCE_FLAGGED/DISPUTED
--        back to UNRECONCILED (unless `app.courier_variance_resolve = 'on'`),
--        and freeze financial/sale/AWB/reject fields on batch-linked variance rows.
--      - Upgrade `settle_courier_payout_batch_atomic` to reject ANY shipment where
--        `payout_batch_id IS NOT NULL` regardless of current `reconciliation_status`.
--      - Upgrade `attach_courier_waybill_atomic` Mode 2 to enforce the same
--        VARIANCE_FLAGGED/DISPUTED reopen & batch-linked immutability guards.
--   2. Finding 5.3 [P1] — Block Settling Unlinked Shipments (`sale_id IS NULL`):
--      - Upgrade `settle_courier_payout_batch_atomic` to reject any shipment with
--        `sale_id IS NULL` or a linked sale whose status is not `'COD'`.
--   3. Finding 5.5 [P2] — Narrow Variance Approval Permission:
--      - Seed dedicated `'cod.variance.approve'` permission and grant to `admin`
--        and `manager` roles only (removing reliance on `sales.void`).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Dedicated RBAC Permission: 'cod.variance.approve' (Admin & Manager only)
-- ----------------------------------------------------------------------------
INSERT INTO public.permissions (permission_key, module, action, label_en, label_km)
VALUES (
  'cod.variance.approve',
  'sales',
  'approve',
  'Approve Courier Payout Variances & AI Reviews',
  'អនុម័តភាពខុសគ្នានៃការទូទាត់ COD និងប័ណ្ណដឹកជញ្ជូន AI'
)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.permission_key = 'cod.variance.approve'
WHERE r.role_key IN ('admin', 'manager')
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. Trigger Guard Upgrade: Protect SETTLED, payout_batch_id, and VARIANCE_FLAGGED/DISPUTED
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_courier_shipment_settled_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_settle_flag TEXT := COALESCE(current_setting('app.courier_settle', true), '');
  v_resolve_flag TEXT := COALESCE(current_setting('app.courier_variance_resolve', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.reconciliation_status = 'SETTLED' AND v_settle_flag <> 'on' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Only payout settlement RPC may set courier_shipments.reconciliation_status = SETTLED';
    END IF;
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF NEW.reconciliation_status = 'SETTLED'
     AND OLD.reconciliation_status IS DISTINCT FROM 'SETTLED'
     AND v_settle_flag <> 'on' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only payout settlement RPC may transition courier_shipments.reconciliation_status to SETTLED';
  END IF;

  IF OLD.reconciliation_status = 'SETTLED' THEN
    IF NEW.reconciliation_status IS DISTINCT FROM 'SETTLED' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Cannot transition courier_shipments out of SETTLED status';
    END IF;

    IF NEW.cod_amount_khr IS DISTINCT FROM OLD.cod_amount_khr
       OR NEW.cod_amount_usd IS DISTINCT FROM OLD.cod_amount_usd
       OR NEW.delivery_fee_khr IS DISTINCT FROM OLD.delivery_fee_khr
       OR NEW.expected_courier_fee_khr IS DISTINCT FROM OLD.expected_courier_fee_khr
       OR NEW.actual_courier_fee_khr IS DISTINCT FROM OLD.actual_courier_fee_khr
       OR NEW.net_payout_khr IS DISTINCT FROM OLD.net_payout_khr
       OR NEW.reported_cod_khr IS DISTINCT FROM OLD.reported_cod_khr
       OR NEW.reported_net_paid_khr IS DISTINCT FROM OLD.reported_net_paid_khr
       OR NEW.shortage_amount_khr IS DISTINCT FROM OLD.shortage_amount_khr
       OR NEW.payout_batch_id IS DISTINCT FROM OLD.payout_batch_id
       OR NEW.sale_id IS DISTINCT FROM OLD.sale_id
       OR NEW.shipping_provider_id IS DISTINCT FROM OLD.shipping_provider_id
       OR NEW.awb_number IS DISTINCT FROM OLD.awb_number
       OR NEW.review_status = 'REJECTED' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Settled courier shipment financial, sale, provider, AWB, or batch fields cannot be modified';
    END IF;
  END IF;

  -- Finding 5.1 (A1): Once assigned to a payout batch, payout_batch_id cannot be cleared or overwritten,
  -- a batch-linked shipment cannot return to UNRECONCILED/MATCHED outside settle/resolve RPCs,
  -- and financial/sale/provider/AWB/reject fields remain frozen.
  IF OLD.payout_batch_id IS NOT NULL
     AND v_settle_flag <> 'on'
     AND v_resolve_flag <> 'on' THEN
    IF NEW.payout_batch_id IS DISTINCT FROM OLD.payout_batch_id THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Courier shipment payout_batch_id cannot be modified or cleared once assigned to a payout batch';
    END IF;

    IF NEW.reconciliation_status IN ('UNRECONCILED', 'MATCHED')
       AND NEW.reconciliation_status IS DISTINCT FROM OLD.reconciliation_status THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Batch-linked % courier shipment cannot return to % outside payout settle/resolve RPCs',
        OLD.reconciliation_status, NEW.reconciliation_status;
    END IF;

    IF NEW.cod_amount_khr IS DISTINCT FROM OLD.cod_amount_khr
       OR NEW.cod_amount_usd IS DISTINCT FROM OLD.cod_amount_usd
       OR NEW.delivery_fee_khr IS DISTINCT FROM OLD.delivery_fee_khr
       OR NEW.expected_courier_fee_khr IS DISTINCT FROM OLD.expected_courier_fee_khr
       OR NEW.actual_courier_fee_khr IS DISTINCT FROM OLD.actual_courier_fee_khr
       OR NEW.net_payout_khr IS DISTINCT FROM OLD.net_payout_khr
       OR NEW.reported_cod_khr IS DISTINCT FROM OLD.reported_cod_khr
       OR NEW.reported_net_paid_khr IS DISTINCT FROM OLD.reported_net_paid_khr
       OR NEW.shortage_amount_khr IS DISTINCT FROM OLD.shortage_amount_khr
       OR NEW.sale_id IS DISTINCT FROM OLD.sale_id
       OR NEW.shipping_provider_id IS DISTINCT FROM OLD.shipping_provider_id
       OR NEW.awb_number IS DISTINCT FROM OLD.awb_number
       OR NEW.review_status = 'REJECTED' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Batch-linked courier shipment financial, sale, provider, AWB, or reject status cannot be modified';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_courier_shipments_settled_guard ON public.courier_shipments;
CREATE TRIGGER trg_courier_shipments_settled_guard
  BEFORE INSERT OR UPDATE ON public.courier_shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_courier_shipment_settled_transition();

REVOKE EXECUTE ON FUNCTION public.guard_courier_shipment_settled_transition() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guard_courier_shipment_settled_transition() TO service_role;

-- ----------------------------------------------------------------------------
-- 3. Atomic Payout Batch Settlement RPC (Hardened for 5.1 & 5.3)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.settle_courier_payout_batch_atomic(
  p_idempotency_key TEXT,
  p_shipping_provider_id UUID,
  p_payout_date DATE,
  p_payment_method_id UUID,
  p_cash_session_id UUID,
  p_courier_fx_rate NUMERIC,
  p_default_fx_rate NUMERIC,
  p_source_filename TEXT,
  p_notes TEXT,
  p_items JSONB,
  p_actor_user_id UUID,
  p_can_manage_all BOOLEAN DEFAULT FALSE,
  p_acknowledge_variance BOOLEAN DEFAULT FALSE,
  p_can_approve_variance BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_idempotency_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_existing_batch public.courier_payout_batches%ROWTYPE;
  v_replay_payment_ids UUID[] := '{}'::uuid[];
  v_replay_settled_count INTEGER := 0;
  v_replay_variance_count INTEGER := 0;
  v_provider public.shipping_providers%ROWTYPE;
  v_method public.payment_methods%ROWTYPE;
  v_session public.cash_sessions%ROWTYPE;
  v_rule_fee_pct NUMERIC(10, 4) := 1.0000;
  v_rule_rounding_step INTEGER := 100;
  v_rule_rounding_mode TEXT := 'CEIL';
  v_rule_min_fee NUMERIC(14, 2) := 0;
  v_rule_max_fee NUMERIC(14, 2) := NULL;
  v_tolerance_khr NUMERIC(14, 2) := 100;
  v_shipment_ids UUID[] := '{}'::uuid[];
  v_distinct_shipment_count INTEGER := 0;
  v_locked_shipment_count INTEGER := 0;
  v_ship public.courier_shipments%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_has_sale BOOLEAN := FALSE;
  v_item_rec RECORD;
  v_effective_fx NUMERIC(14, 2);
  v_settings_fx NUMERIC(14, 2);
  v_sale_fx NUMERIC(14, 2);
  v_total_shipments INTEGER := 0;
  v_total_cod_khr NUMERIC(16, 2) := 0;
  v_total_courier_fee_khr NUMERIC(16, 2) := 0;
  v_total_net_payout_khr NUMERIC(16, 2) := 0;
  v_total_settled_usd NUMERIC(14, 4) := 0;
  v_payment_ids UUID[] := '{}'::uuid[];
  v_bucket RECORD;
  v_payment_number TEXT;
  v_tender_currency public.currency_code;
  v_tender_original NUMERIC(16, 4);
  v_bucket_notes TEXT;
  v_payment_id UUID;
  v_actual_payment_usd NUMERIC(14, 4);
  v_batch_number TEXT;
  v_batch_row public.courier_payout_batches%ROWTYPE;
  v_fee_usd NUMERIC(14, 2);
  v_credit_account_code TEXT;
  v_active_account_count INTEGER := 0;
  v_journal_id UUID;
  v_current_year INTEGER := EXTRACT(YEAR FROM NOW() AT TIME ZONE 'UTC')::INTEGER;
  v_batch_json JSONB;

  -- Per-item validation & variance computation
  v_reported_cod NUMERIC(14, 2);
  v_reported_fee NUMERIC(14, 2);
  v_reported_net NUMERIC(14, 2);
  v_implied_net NUMERIC(14, 2);
  v_system_cod NUMERIC(14, 2);
  v_invoice_outstanding_khr NUMERIC(14, 2);
  v_raw_fee NUMERIC(18, 6);
  v_step NUMERIC(14, 2);
  v_system_expected_fee NUMERIC(14, 2);
  v_expected_fee_for_reported_cod NUMERIC(14, 2);
  v_target_cod_khr NUMERIC(14, 2);
  v_target_expected_fee NUMERIC(14, 2);
  v_target_net_khr NUMERIC(14, 2);
  v_item_reasons TEXT[];
  v_has_variance BOOLEAN;
  v_any_variance BOOLEAN := FALSE;
  v_recognized_fee NUMERIC(14, 2);
  v_effective_gross_paid_khr NUMERIC(14, 2);
  v_item_alloc_usd NUMERIC(14, 4);
  v_shortage_khr NUMERIC(14, 2);
  v_target_recon_status public.shipment_reconciliation_status;
  v_variance_reason_text TEXT;
  v_self_approval_variance_usd NUMERIC(14, 4) := 0;
  v_has_self_owned_variance BOOLEAN := FALSE;
  v_item_variance_usd NUMERIC(14, 4);
  v_settled_count INTEGER := 0;
  v_variance_flagged_count INTEGER := 0;
  v_resolved_items JSONB := '[]'::jsonb;
  v_item_results JSONB := '[]'::jsonb;
  v_res_item JSONB;
BEGIN
  IF v_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: idempotencyKey is required';
  END IF;

  IF p_payout_date IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: payoutDate is required';
  END IF;

  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: actorUserId is required';
  END IF;

  -- Serialize concurrent retries sharing the same idempotency_key
  PERFORM pg_advisory_xact_lock(hashtext('courier_payout_batch:' || v_idempotency_key));

  -- 1. Idempotent replay check (return original batch, totals, counts, and real payment_ids)
  SELECT * INTO v_existing_batch
  FROM public.courier_payout_batches
  WHERE idempotency_key = v_idempotency_key;

  IF FOUND THEN
    v_replay_payment_ids := COALESCE(v_existing_batch.payment_ids, '{}'::uuid[]);
    IF COALESCE(array_length(v_replay_payment_ids, 1), 0) = 0 THEN
      SELECT COALESCE(array_agg(p.id ORDER BY p.created_at, p.id), '{}'::uuid[])
      INTO v_replay_payment_ids
      FROM public.payments p
      WHERE p.idempotency_key LIKE v_idempotency_key || ':cust:%';
    END IF;

    SELECT
      COUNT(*) FILTER (WHERE reconciliation_status = 'SETTLED')::INTEGER,
      COUNT(*) FILTER (WHERE reconciliation_status = 'VARIANCE_FLAGGED')::INTEGER
    INTO v_replay_settled_count, v_replay_variance_count
    FROM public.courier_shipments
    WHERE payout_batch_id = v_existing_batch.id;

    IF v_replay_settled_count = 0 AND v_replay_variance_count = 0 THEN
      v_replay_settled_count := v_existing_batch.total_shipments;
    END IF;

    SELECT jsonb_build_object(
      'id', v_existing_batch.id,
      'batch_number', v_existing_batch.batch_number,
      'shipping_provider_id', v_existing_batch.shipping_provider_id,
      'shipping_providers', (
        SELECT jsonb_build_object('id', sp.id, 'code', sp.code, 'name_en', sp.name_en, 'name_km', sp.name_km)
        FROM public.shipping_providers sp
        WHERE sp.id = v_existing_batch.shipping_provider_id
      ),
      'payout_date', v_existing_batch.payout_date,
      'payment_method_id', v_existing_batch.payment_method_id,
      'payment_methods', (
        SELECT jsonb_build_object('id', pm.id, 'code', pm.code, 'name_en', pm.name_en, 'name_km', pm.name_km)
        FROM public.payment_methods pm
        WHERE pm.id = v_existing_batch.payment_method_id
      ),
      'cash_session_id', v_existing_batch.cash_session_id,
      'courier_fx_rate', v_existing_batch.courier_fx_rate,
      'source_filename', v_existing_batch.source_filename,
      'total_shipments', v_existing_batch.total_shipments,
      'total_cod_khr', v_existing_batch.total_cod_khr,
      'total_courier_fee_khr', v_existing_batch.total_courier_fee_khr,
      'total_net_payout_khr', v_existing_batch.total_net_payout_khr,
      'total_settled_usd', v_existing_batch.total_settled_usd,
      'notes', v_existing_batch.notes,
      'settled_by', v_existing_batch.settled_by,
      'settled_at', v_existing_batch.settled_at,
      'created_at', v_existing_batch.created_at
    ) INTO v_batch_json;

    RETURN jsonb_build_object(
      'idempotentReplay', TRUE,
      'batch', v_batch_json,
      'settledCount', v_replay_settled_count,
      'settledShipmentCount', v_replay_settled_count,
      'varianceFlaggedCount', v_replay_variance_count,
      'paymentIds', to_jsonb(v_replay_payment_ids)
    );
  END IF;

  -- 2. Validate payload items & collect unique shipment IDs
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: items must be a non-empty array';
  END IF;

  v_total_shipments := jsonb_array_length(p_items);
  IF v_total_shipments < 1 OR v_total_shipments > 500 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: items must contain between 1 and 500 shipments';
  END IF;

  SELECT
    array_agg((elem->>'shipmentId')::UUID),
    COUNT(DISTINCT (elem->>'shipmentId')::UUID)
  INTO v_shipment_ids, v_distinct_shipment_count
  FROM jsonb_array_elements(p_items) AS elem;

  IF v_distinct_shipment_count <> v_total_shipments THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Duplicate shipmentId found in payout batch payload';
  END IF;

  -- 3. Validate payment method & cash session ownership (locked FOR UPDATE)
  SELECT * INTO v_method
  FROM public.payment_methods
  WHERE id = p_payment_method_id
    AND is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Invalid or inactive payment method selected';
  END IF;

  IF v_method.affects_cash_session AND p_cash_session_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: An open cash session belonging to your account is required for CASH transactions';
  END IF;

  IF p_cash_session_id IS NOT NULL THEN
    SELECT * INTO v_session
    FROM public.cash_sessions
    WHERE id = p_cash_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.status <> 'OPEN' THEN
      RAISE EXCEPTION 'CASH_SESSION_CLOSED: Selected cash session is not open';
    END IF;

    IF v_session.opened_by IS DISTINCT FROM p_actor_user_id THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: You cannot record transactions against a cash session opened by another user';
    END IF;
  END IF;

  -- 4. Resolve active shipping provider & active courier_fee_rules
  IF p_shipping_provider_id IS NOT NULL THEN
    SELECT * INTO v_provider
    FROM public.shipping_providers
    WHERE id = p_shipping_provider_id
      AND is_active = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: No active shipping provider was found';
    END IF;
  ELSE
    SELECT * INTO v_provider
    FROM public.shipping_providers
    WHERE code = 'JTE' AND is_active = TRUE
    LIMIT 1;

    IF NOT FOUND THEN
      SELECT * INTO v_provider
      FROM public.shipping_providers
      WHERE is_active = TRUE
      ORDER BY created_at ASC
      LIMIT 1;
    END IF;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: No active shipping provider was found';
    END IF;
  END IF;

  SELECT
    COALESCE(fee_pct, 1.0000),
    COALESCE(rounding_step_khr, 100),
    COALESCE(rounding_mode, 'CEIL'),
    COALESCE(min_fee_khr, 0),
    max_fee_khr,
    GREATEST(0, COALESCE(tolerance_khr, 100))
  INTO
    v_rule_fee_pct,
    v_rule_rounding_step,
    v_rule_rounding_mode,
    v_rule_min_fee,
    v_rule_max_fee,
    v_tolerance_khr
  FROM public.courier_fee_rules
  WHERE shipping_provider_id = v_provider.id
    AND is_active = TRUE
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1;

  v_step := GREATEST(1, COALESCE(v_rule_rounding_step, 100));

  -- 5. Lock shipments FOR UPDATE in deterministic ID order (prevents deadlocks & concurrent double-settle)
  FOR v_ship IN
    SELECT *
    FROM public.courier_shipments
    WHERE id = ANY(v_shipment_ids)
    ORDER BY id
    FOR UPDATE
  LOOP
    v_locked_shipment_count := v_locked_shipment_count + 1;

    IF v_ship.review_status = 'REJECTED' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % is rejected and cannot be settled', v_ship.awb_number;
    END IF;

    IF v_ship.review_status IN ('DRAFT_AI', 'NEEDS_RESCAN') THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % has review_status % and must be approved before payout settlement',
        v_ship.awb_number, v_ship.review_status;
    END IF;

    IF v_ship.reconciliation_status = 'SETTLED' THEN
      RAISE EXCEPTION 'CONFLICT_DUPLICATE: Shipment % is already settled', v_ship.awb_number;
    END IF;

    -- Finding 5.1: Reject ANY shipment already linked to a payout batch regardless of reconciliation_status
    IF v_ship.payout_batch_id IS NOT NULL THEN
      IF v_ship.reconciliation_status IN ('VARIANCE_FLAGGED', 'DISPUTED') THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: Shipment % already has a payout variance pending resolution', v_ship.awb_number;
      ELSE
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: Shipment % is already linked to a payout batch and cannot be settled again', v_ship.awb_number;
      END IF;
    END IF;

    -- Finding 5.3: Reject unlinked shipments without a linked COD invoice before creating batches/journals
    IF v_ship.sale_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % is not linked to a COD invoice (sale_id is required before payout settlement)',
        v_ship.awb_number;
    END IF;

    IF v_ship.shipping_provider_id IS DISTINCT FROM v_provider.id THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % belongs to a different shipping provider', v_ship.awb_number;
    END IF;
  END LOOP;

  IF v_locked_shipment_count <> v_total_shipments THEN
    RAISE EXCEPTION 'NOT_FOUND: One or more selected courier shipments were not found';
  END IF;

  -- 6. Lock all linked sales FOR UPDATE and re-verify status and ownership
  FOR v_sale IN
    SELECT s.*
    FROM public.sales s
    WHERE s.id IN (
      SELECT cs.sale_id
      FROM public.courier_shipments cs
      WHERE cs.id = ANY(v_shipment_ids)
        AND cs.sale_id IS NOT NULL
    )
    ORDER BY s.id
    FOR UPDATE
  LOOP
    IF NOT p_can_manage_all AND v_sale.seller_id IS DISTINCT FROM p_actor_user_id THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only settle shipments linked to your own sales invoices (%)', v_sale.invoice_number;
    END IF;

    IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
      RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Invoice % is voided or void-pending', v_sale.invoice_number;
    END IF;

    IF v_sale.status <> 'COD' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Invoice % has status % and is not an open COD invoice eligible for payout settlement',
        v_sale.invoice_number, v_sale.status;
    END IF;

    IF v_sale.delivery_status IN ('FAILED', 'RETURNED') THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: COD invoice % is marked % and cannot be settled in a payout batch',
        v_sale.invoice_number, v_sale.delivery_status;
    END IF;
  END LOOP;

  -- 7. Compute effective FX rate
  SELECT exchange_rate_usd_to_khr INTO v_settings_fx
  FROM public.system_settings
  WHERE id = 1;

  v_effective_fx := CASE
    WHEN p_courier_fx_rate IS NOT NULL AND p_courier_fx_rate > 0 THEN ROUND(p_courier_fx_rate, 2)
    WHEN p_default_fx_rate IS NOT NULL AND p_default_fx_rate > 0 THEN ROUND(p_default_fx_rate, 2)
    WHEN v_settings_fx IS NOT NULL AND v_settings_fx > 0 THEN ROUND(v_settings_fx, 2)
    ELSE 4100.00
  END;

  -- 8. Server-side variance validation & partial-settlement computation (never trust client varianceReasons)
  FOR v_item_rec IN
    SELECT elem.val, elem.ord::INTEGER AS item_ord
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS elem(val, ord)
    ORDER BY elem.ord
  LOOP
    IF COALESCE((v_item_rec.val->>'reportedCodKhr')::NUMERIC, -1) < 0
       OR COALESCE((v_item_rec.val->>'reportedCourierFeeKhr')::NUMERIC, -1) < 0
       OR COALESCE((v_item_rec.val->>'reportedNetPaidKhr')::NUMERIC, -1) < 0 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Reported payout KHR amounts must be non-negative';
    END IF;

    v_reported_cod := ROUND((v_item_rec.val->>'reportedCodKhr')::NUMERIC, 0);
    v_reported_fee := ROUND((v_item_rec.val->>'reportedCourierFeeKhr')::NUMERIC, 0);
    v_reported_net := ROUND((v_item_rec.val->>'reportedNetPaidKhr')::NUMERIC, 0);

    SELECT * INTO v_ship
    FROM public.courier_shipments
    WHERE id = (v_item_rec.val->>'shipmentId')::UUID;

    v_has_sale := FALSE;
    IF v_ship.sale_id IS NOT NULL THEN
      SELECT * INTO v_sale FROM public.sales WHERE id = v_ship.sale_id;
      v_has_sale := FOUND;
    END IF;

    IF NOT v_has_sale THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % is not linked to a COD invoice (sale_id is required before payout settlement)',
        v_ship.awb_number;
    END IF;

    -- Rule 1: reportedNet MUST equal reportedCod - reportedFee within tolerance_khr
    v_implied_net := GREATEST(0, v_reported_cod - v_reported_fee);
    IF ABS(v_reported_net - v_implied_net) > v_tolerance_khr THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: NET_MATH_MISMATCH for shipment %: reportedNet (%) != reportedCod - reportedFee (%) within tolerance (% KHR)',
        v_ship.awb_number, v_reported_net, v_implied_net, v_tolerance_khr;
    END IF;

    v_system_cod := ROUND(COALESCE(v_ship.cod_amount_khr, 0), 0);
    v_sale_fx := CASE
      WHEN v_has_sale AND COALESCE(v_sale.fx_rate_snapshot, 0) > 0 THEN ROUND(v_sale.fx_rate_snapshot, 2)
      ELSE v_effective_fx
    END;
    v_invoice_outstanding_khr := CASE
      WHEN v_has_sale THEN ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)) * v_sale_fx, 0)
      ELSE v_system_cod
    END;

    -- Compute expected fee for v_system_cod
    IF COALESCE(v_ship.expected_courier_fee_khr, 0) > 0 THEN
      v_system_expected_fee := ROUND(v_ship.expected_courier_fee_khr, 0);
    ELSIF v_system_cod <= 0 OR v_rule_fee_pct <= 0 THEN
      v_system_expected_fee := 0;
    ELSE
      v_raw_fee := (v_system_cod * v_rule_fee_pct) / 100.0;
      IF v_rule_rounding_mode = 'FLOOR' THEN
        v_system_expected_fee := FLOOR((v_raw_fee / v_step) + 0.000000001) * v_step;
      ELSIF v_rule_rounding_mode = 'ROUND' THEN
        v_system_expected_fee := ROUND(v_raw_fee / v_step) * v_step;
      ELSE
        v_system_expected_fee := CEIL((v_raw_fee / v_step) - 0.000000001) * v_step;
      END IF;
      IF COALESCE(v_rule_min_fee, 0) > 0 THEN
        v_system_expected_fee := GREATEST(v_system_expected_fee, v_rule_min_fee);
      END IF;
      IF v_rule_max_fee IS NOT NULL AND v_rule_max_fee >= 0 THEN
        v_system_expected_fee := LEAST(v_system_expected_fee, v_rule_max_fee);
      END IF;
      v_system_expected_fee := GREATEST(0, ROUND(v_system_expected_fee, 0));
    END IF;

    -- Compute expected fee for v_reported_cod
    IF v_reported_cod <= 0 OR v_rule_fee_pct <= 0 THEN
      v_expected_fee_for_reported_cod := 0;
    ELSE
      v_raw_fee := (v_reported_cod * v_rule_fee_pct) / 100.0;
      IF v_rule_rounding_mode = 'FLOOR' THEN
        v_expected_fee_for_reported_cod := FLOOR((v_raw_fee / v_step) + 0.000000001) * v_step;
      ELSIF v_rule_rounding_mode = 'ROUND' THEN
        v_expected_fee_for_reported_cod := ROUND(v_raw_fee / v_step) * v_step;
      ELSE
        v_expected_fee_for_reported_cod := CEIL((v_raw_fee / v_step) - 0.000000001) * v_step;
      END IF;
      IF COALESCE(v_rule_min_fee, 0) > 0 THEN
        v_expected_fee_for_reported_cod := GREATEST(v_expected_fee_for_reported_cod, v_rule_min_fee);
      END IF;
      IF v_rule_max_fee IS NOT NULL AND v_rule_max_fee >= 0 THEN
        v_expected_fee_for_reported_cod := LEAST(v_expected_fee_for_reported_cod, v_rule_max_fee);
      END IF;
      v_expected_fee_for_reported_cod := GREATEST(0, ROUND(v_expected_fee_for_reported_cod, 0));
    END IF;

    -- Target COD / Expected Fee / Net (incorporating invoice outstanding if waybill COD differed)
    IF v_has_sale AND ABS(v_invoice_outstanding_khr - v_system_cod) > v_tolerance_khr THEN
      v_target_cod_khr := GREATEST(v_system_cod, v_invoice_outstanding_khr);
      IF v_target_cod_khr = v_system_cod THEN
        v_target_expected_fee := v_system_expected_fee;
      ELSIF v_target_cod_khr <= 0 OR v_rule_fee_pct <= 0 THEN
        v_target_expected_fee := 0;
      ELSE
        v_raw_fee := (v_target_cod_khr * v_rule_fee_pct) / 100.0;
        IF v_rule_rounding_mode = 'FLOOR' THEN
          v_target_expected_fee := FLOOR((v_raw_fee / v_step) + 0.000000001) * v_step;
        ELSIF v_rule_rounding_mode = 'ROUND' THEN
          v_target_expected_fee := ROUND(v_raw_fee / v_step) * v_step;
        ELSE
          v_target_expected_fee := CEIL((v_raw_fee / v_step) - 0.000000001) * v_step;
        END IF;
        IF COALESCE(v_rule_min_fee, 0) > 0 THEN
          v_target_expected_fee := GREATEST(v_target_expected_fee, v_rule_min_fee);
        END IF;
        IF v_rule_max_fee IS NOT NULL AND v_rule_max_fee >= 0 THEN
          v_target_expected_fee := LEAST(v_target_expected_fee, v_rule_max_fee);
        END IF;
        v_target_expected_fee := GREATEST(0, ROUND(v_target_expected_fee, 0));
      END IF;
    ELSE
      v_target_cod_khr := v_system_cod;
      v_target_expected_fee := v_system_expected_fee;
    END IF;
    v_target_net_khr := GREATEST(0, v_target_cod_khr - v_target_expected_fee);

    v_item_reasons := '{}'::text[];

    -- Rule 2: reportedCod vs waybill cod_amount_khr
    IF ABS(v_reported_cod - v_system_cod) > v_tolerance_khr THEN
      v_item_reasons := array_append(v_item_reasons, 'COD_AMOUNT_MISMATCH');
    END IF;

    -- Rule 3: reportedFee vs expected fee
    IF ABS(v_reported_fee - v_expected_fee_for_reported_cod) > v_tolerance_khr
       OR (ABS(v_reported_cod - v_system_cod) <= v_tolerance_khr
           AND ABS(v_reported_fee - v_system_expected_fee) > v_tolerance_khr) THEN
      v_item_reasons := array_append(v_item_reasons, 'COURIER_FEE_DEVIATION');
    END IF;

    -- Rule 4: waybill cod_amount_khr vs invoice outstanding (KHR at sale fx_rate_snapshot)
    IF v_has_sale AND ABS(v_system_cod - v_invoice_outstanding_khr) > v_tolerance_khr THEN
      v_item_reasons := array_append(v_item_reasons, 'INVOICE_COD_MISMATCH');
    END IF;

    -- Net direction indicator
    IF (v_target_net_khr - v_reported_net) > v_tolerance_khr THEN
      v_item_reasons := array_append(v_item_reasons, 'SHORT_PAYMENT');
    ELSIF (v_reported_net - v_target_net_khr) > v_tolerance_khr THEN
      v_item_reasons := array_append(v_item_reasons, 'OVER_PAYMENT');
    END IF;

    v_has_variance := COALESCE(array_length(v_item_reasons, 1), 0) > 0;

    IF NOT v_has_variance THEN
      v_target_recon_status := 'SETTLED';
      v_variance_reason_text := NULL;
      v_shortage_khr := NULL;
      v_recognized_fee := v_reported_fee;
      v_item_alloc_usd := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)), 4);
      v_settled_count := v_settled_count + 1;
    ELSE
      v_any_variance := TRUE;
      v_target_recon_status := 'VARIANCE_FLAGGED';
      v_variance_reason_text := array_to_string(v_item_reasons, ', ');
      v_shortage_khr := GREATEST(0, ROUND(v_target_net_khr - v_reported_net, 2));

      -- Cap recognized expense fee at expected rule fee so fee overcharges are never expensed into 6030
      v_recognized_fee := LEAST(v_reported_fee, v_expected_fee_for_reported_cod);
      IF v_system_expected_fee > 0 THEN
        v_recognized_fee := LEAST(v_recognized_fee, v_system_expected_fee);
      END IF;
      v_recognized_fee := GREATEST(0, v_recognized_fee);

      -- Option 2 Partial Settlement: record customer payment ONLY for actual net paid + recognized fee
      IF ROUND(COALESCE(v_sale.outstanding_usd, 0), 4) <= 0.005 THEN
        v_item_alloc_usd := 0;
      ELSIF (v_target_net_khr - v_reported_net) > v_tolerance_khr
         OR (v_reported_net + v_recognized_fee) < (v_invoice_outstanding_khr - v_tolerance_khr) THEN
        v_effective_gross_paid_khr := GREATEST(0, v_reported_net + v_recognized_fee);
        v_item_alloc_usd := LEAST(
          ROUND(COALESCE(v_sale.outstanding_usd, 0), 4),
          ROUND(v_effective_gross_paid_khr / v_effective_fx, 4)
        );
      ELSE
        -- Overpayment or neutral variance: allocate up to open invoice balance (never overpay)
        v_item_alloc_usd := ROUND(COALESCE(v_sale.outstanding_usd, 0), 4);
      END IF;

      IF ROUND(COALESCE(v_item_alloc_usd, 0), 4) <= 0.005 THEN
        v_item_alloc_usd := 0;
      END IF;

      v_variance_flagged_count := v_variance_flagged_count + 1;

      -- Track self-approval exposure for migrations 0014/0018 governance
      IF v_ship.created_by = p_actor_user_id OR v_sale.seller_id = p_actor_user_id THEN
        v_has_self_owned_variance := TRUE;
        v_item_variance_usd := ROUND(
          GREATEST(
            v_shortage_khr,
            ABS(v_reported_cod - v_system_cod),
            ABS(v_reported_fee - v_expected_fee_for_reported_cod),
            ABS(v_system_cod - v_invoice_outstanding_khr)
          ) / v_effective_fx,
          4
        );
        v_self_approval_variance_usd := ROUND(v_self_approval_variance_usd + v_item_variance_usd, 4);
      END IF;
    END IF;

    v_total_cod_khr := v_total_cod_khr + v_reported_cod;
    v_total_courier_fee_khr := v_total_courier_fee_khr + v_recognized_fee;
    v_total_net_payout_khr := v_total_net_payout_khr + v_reported_net;

    v_resolved_items := v_resolved_items || jsonb_build_array(
      jsonb_build_object(
        'shipmentId', v_ship.id,
        'saleId', v_ship.sale_id,
        'itemOrd', v_item_rec.item_ord,
        'reportedCodKhr', v_reported_cod,
        'reportedCourierFeeKhr', v_reported_fee,
        'recognizedFeeKhr', v_recognized_fee,
        'reportedNetPaidKhr', v_reported_net,
        'targetReconStatus', v_target_recon_status::TEXT,
        'varianceReason', v_variance_reason_text,
        'varianceReasons', to_jsonb(v_item_reasons),
        'shortageAmountKhr', v_shortage_khr,
        'allocatedUsd', v_item_alloc_usd
      )
    );

    v_item_results := v_item_results || jsonb_build_array(
      jsonb_build_object(
        'shipmentId', v_ship.id,
        'reconciliationStatus', v_target_recon_status::TEXT,
        'varianceReasons', to_jsonb(v_item_reasons),
        'shortageAmountKhr', v_shortage_khr,
        'allocatedUsd', v_item_alloc_usd
      )
    );
  END LOOP;

  -- Enforce variance acknowledgement, approval permission, and migrations 0014/0018 self-approval governance
  IF v_any_variance THEN
    IF NOT COALESCE(p_acknowledge_variance, FALSE) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Payout batch has variance exceeding tolerance (% KHR) and requires acknowledgeVariance = true with approval permission',
        v_tolerance_khr;
    END IF;

    IF NOT COALESCE(p_can_approve_variance, FALSE) THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: Variance approval permission is required to acknowledge and settle shipments with payout variance';
    END IF;

    IF v_has_self_owned_variance THEN
      PERFORM public.assert_self_approval_allowed(
        p_actor_user_id,
        p_actor_user_id,
        v_self_approval_variance_usd,
        FALSE
      );
    END IF;
  END IF;

  -- 9. Group eligible open COD sales by customer_id (preserving payload order) and create unified payments
  v_tender_currency := CASE
    WHEN v_method.supports_usd = FALSE AND v_method.supports_khr = TRUE THEN 'KHR'::public.currency_code
    ELSE 'USD'::public.currency_code
  END;

  FOR v_bucket IN
    WITH resolved_rows AS (
      SELECT
        (elem->>'saleId')::UUID AS sale_id,
        (elem->>'itemOrd')::INTEGER AS item_ord,
        ROUND(COALESCE((elem->>'allocatedUsd')::NUMERIC, 0), 4) AS allocated_usd
      FROM jsonb_array_elements(v_resolved_items) AS elem
      WHERE NULLIF(elem->>'saleId', '') IS NOT NULL
        AND ROUND(COALESCE((elem->>'allocatedUsd')::NUMERIC, 0), 4) > 0.005
    ),
    eligible_sales AS (
      SELECT DISTINCT ON (s.id)
        s.id AS sale_id,
        s.invoice_number,
        s.customer_id,
        COALESCE(s.customer_id::TEXT, 'walkin') AS cust_key,
        LEAST(ROUND(COALESCE(s.outstanding_usd, 0), 4), rr.allocated_usd) AS allocated_usd,
        rr.item_ord
      FROM resolved_rows rr
      JOIN public.sales s ON s.id = rr.sale_id
      WHERE ROUND(COALESCE(s.outstanding_usd, 0), 4) > 0.005
        AND (s.customer_id IS NOT NULL OR s.status = 'COD')
      ORDER BY s.id, rr.item_ord
    )
    SELECT
      cust_key,
      customer_id,
      ROUND(SUM(allocated_usd), 4) AS total_usd,
      jsonb_agg(
        jsonb_build_object('saleId', sale_id, 'allocatedUsd', allocated_usd)
        ORDER BY item_ord
      ) AS allocations,
      string_agg(invoice_number, ', ' ORDER BY item_ord) AS invoice_list
    FROM eligible_sales
    WHERE allocated_usd > 0.005
    GROUP BY cust_key, customer_id
    ORDER BY MIN(item_ord)
  LOOP
    IF COALESCE(v_bucket.total_usd, 0) <= 0.005 THEN
      CONTINUE;
    END IF;

    v_payment_number := public.generate_next_document_number('CUSTOMER_PAYMENT', v_current_year);
    v_tender_original := CASE
      WHEN v_tender_currency = 'KHR' THEN ROUND(v_bucket.total_usd * v_effective_fx, 0)
      ELSE v_bucket.total_usd
    END;

    v_bucket_notes := COALESCE(
      NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      'J&T COD payout settlement (' || p_payout_date::TEXT || ') — ' || COALESCE(v_bucket.invoice_list, '')
    );

    v_payment_id := public.create_unified_payment_atomic(
      v_payment_number,
      v_idempotency_key || ':cust:' || v_bucket.cust_key,
      'INBOUND'::public.payment_direction,
      'CUSTOMER_RECEIPT'::public.payment_scope,
      v_bucket.customer_id,
      NULL,
      p_cash_session_id,
      p_payout_date,
      v_tender_currency,
      v_effective_fx,
      v_bucket_notes,
      jsonb_build_array(
        jsonb_build_object(
          'paymentMethodId', v_method.id,
          'currencyCode', v_tender_currency,
          'amountOriginal', v_tender_original,
          'amountUsd', v_bucket.total_usd,
          'referenceNo', COALESCE(NULLIF(TRIM(COALESCE(p_source_filename, '')), ''), ''),
          'notes', v_bucket_notes
        )
      ),
      v_bucket.allocations,
      p_actor_user_id
    );

    IF v_payment_id IS NULL THEN
      RAISE EXCEPTION 'INTERNAL_ERROR: Failed to create customer receipt payment';
    END IF;

    SELECT total_amount_usd INTO v_actual_payment_usd
    FROM public.payments
    WHERE id = v_payment_id AND status = 'POSTED';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'INTERNAL_ERROR: Created payment % could not be verified', v_payment_id;
    END IF;

    v_payment_ids := array_append(v_payment_ids, v_payment_id);
    v_total_settled_usd := ROUND(v_total_settled_usd + COALESCE(v_actual_payment_usd, 0), 4);
  END LOOP;

  -- 10. Insert immutable courier_payout_batches header (total_settled_usd strictly matches actual payments created)
  v_batch_number := 'CPB-' || TO_CHAR(p_payout_date, 'YYYYMMDD') || '-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', ''), 1, 6));

  INSERT INTO public.courier_payout_batches (
    batch_number, idempotency_key, shipping_provider_id, payout_date,
    payment_method_id, cash_session_id, courier_fx_rate, source_filename,
    total_shipments, total_cod_khr, total_courier_fee_khr, total_net_payout_khr,
    total_settled_usd, payment_ids, notes, settled_by, settled_at
  ) VALUES (
    v_batch_number,
    v_idempotency_key,
    v_provider.id,
    p_payout_date,
    v_method.id,
    p_cash_session_id,
    CASE WHEN p_courier_fx_rate IS NOT NULL AND p_courier_fx_rate > 0 THEN ROUND(p_courier_fx_rate, 2) ELSE NULL END,
    NULLIF(TRIM(COALESCE(p_source_filename, '')), ''),
    v_total_shipments,
    v_total_cod_khr,
    v_total_courier_fee_khr,
    v_total_net_payout_khr,
    ROUND(v_total_settled_usd, 4),
    v_payment_ids,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    p_actor_user_id,
    NOW()
  )
  RETURNING * INTO v_batch_row;

  -- 11. Update all courier_shipments inside the guarded settle context (SETTLED vs VARIANCE_FLAGGED)
  PERFORM set_config('app.courier_settle', 'on', true);

  FOR v_res_item IN SELECT * FROM jsonb_array_elements(v_resolved_items)
  LOOP
    UPDATE public.courier_shipments
    SET reconciliation_status = (v_res_item->>'targetReconStatus')::public.shipment_reconciliation_status,
        actual_courier_fee_khr = ROUND((v_res_item->>'reportedCourierFeeKhr')::NUMERIC, 0),
        net_payout_khr = ROUND((v_res_item->>'reportedNetPaidKhr')::NUMERIC, 0),
        payout_date = p_payout_date,
        payout_batch_id = v_batch_row.id,
        reported_cod_khr = ROUND((v_res_item->>'reportedCodKhr')::NUMERIC, 0),
        reported_net_paid_khr = ROUND((v_res_item->>'reportedNetPaidKhr')::NUMERIC, 0),
        variance_reason = NULLIF(v_res_item->>'varianceReason', ''),
        shortage_amount_khr = CASE
          WHEN NULLIF(v_res_item->>'shortageAmountKhr', '') IS NULL THEN NULL
          ELSE ROUND((v_res_item->>'shortageAmountKhr')::NUMERIC, 2)
        END,
        courier_fx_rate = CASE
          WHEN p_courier_fx_rate IS NOT NULL AND p_courier_fx_rate > 0 THEN ROUND(p_courier_fx_rate, 2)
          ELSE courier_fx_rate
        END,
        updated_at = NOW()
    WHERE id = (v_res_item->>'shipmentId')::UUID;
  END LOOP;

  PERFORM set_config('app.courier_settle', 'off', true);

  -- 12. Post Shipping Expense Journal Entry (DR 6030 / CR payment method ledger account) using recognized fee
  v_fee_usd := ROUND(v_total_courier_fee_khr / v_effective_fx, 2);
  v_credit_account_code := COALESCE(NULLIF(TRIM(COALESCE(v_method.ledger_account_code, '')), ''), '1020');

  IF v_fee_usd >= 0.01 THEN
    SELECT COUNT(DISTINCT code) INTO v_active_account_count
    FROM public.ledger_accounts
    WHERE code IN ('6030', v_credit_account_code)
      AND is_active = TRUE;

    IF (v_credit_account_code = '6030' AND v_active_account_count < 1)
       OR (v_credit_account_code <> '6030' AND v_active_account_count < 2) THEN
      RAISE EXCEPTION 'CONFIG_MISSING: Active ledger accounts 6030 and % are required for courier fee journal entry',
        v_credit_account_code;
    END IF;

    v_journal_id := public.post_balanced_journal_entry(
      'SHIPPING_COST'::public.journal_source_type,
      'COURIER_PAYOUT_FEE:' || v_batch_row.id::TEXT,
      p_payout_date,
      v_batch_row.batch_number,
      'Courier COD fee deduction (' || v_batch_row.batch_number || ')',
      'KHR'::public.currency_code,
      v_effective_fx,
      jsonb_build_array(
        jsonb_build_object(
          'accountCode', '6030',
          'debitUsd', v_fee_usd,
          'creditUsd', 0,
          'memo', 'Courier fee (' || ROUND(v_total_courier_fee_khr, 0)::TEXT || ' KHR)'
        ),
        jsonb_build_object(
          'accountCode', v_credit_account_code,
          'debitUsd', 0,
          'creditUsd', v_fee_usd,
          'memo', 'Net settlement deduction (' || v_batch_row.batch_number || ')'
        )
      ),
      p_actor_user_id,
      '{}'::jsonb
    );

    IF v_journal_id IS NULL THEN
      RAISE EXCEPTION 'INTERNAL_ERROR: Courier fee journal entry failed to post';
    END IF;
  END IF;

  SELECT jsonb_build_object(
    'id', v_batch_row.id,
    'batch_number', v_batch_row.batch_number,
    'shipping_provider_id', v_batch_row.shipping_provider_id,
    'shipping_providers', jsonb_build_object('id', v_provider.id, 'code', v_provider.code, 'name_en', v_provider.name_en, 'name_km', v_provider.name_km),
    'payout_date', v_batch_row.payout_date,
    'payment_method_id', v_batch_row.payment_method_id,
    'payment_methods', jsonb_build_object('id', v_method.id, 'code', v_method.code, 'name_en', v_method.name_en, 'name_km', v_method.name_km),
    'cash_session_id', v_batch_row.cash_session_id,
    'courier_fx_rate', v_batch_row.courier_fx_rate,
    'source_filename', v_batch_row.source_filename,
    'total_shipments', v_batch_row.total_shipments,
    'total_cod_khr', v_batch_row.total_cod_khr,
    'total_courier_fee_khr', v_batch_row.total_courier_fee_khr,
    'total_net_payout_khr', v_batch_row.total_net_payout_khr,
    'total_settled_usd', v_batch_row.total_settled_usd,
    'notes', v_batch_row.notes,
    'settled_by', v_batch_row.settled_by,
    'settled_at', v_batch_row.settled_at,
    'created_at', v_batch_row.created_at
  ) INTO v_batch_json;

  RETURN jsonb_build_object(
    'idempotentReplay', FALSE,
    'batch', v_batch_json,
    'settledCount', v_settled_count,
    'settledShipmentCount', v_settled_count,
    'varianceFlaggedCount', v_variance_flagged_count,
    'paymentIds', to_jsonb(v_payment_ids),
    'itemResults', v_item_results
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.settle_courier_payout_batch_atomic(
  TEXT, UUID, DATE, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, JSONB, UUID, BOOLEAN, BOOLEAN, BOOLEAN
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.settle_courier_payout_batch_atomic(
  TEXT, UUID, DATE, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, JSONB, UUID, BOOLEAN, BOOLEAN, BOOLEAN
) TO service_role;

-- ----------------------------------------------------------------------------
-- 4. Atomic Waybill Attach/Update RPC (Hardened Mode 2 for 5.1)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.attach_courier_waybill_atomic(
  p_shipment_id UUID DEFAULT NULL,
  p_shipping_provider_id UUID DEFAULT NULL,
  p_sale_id UUID DEFAULT NULL,
  p_update_sale_id BOOLEAN DEFAULT FALSE,
  p_awb_number TEXT DEFAULT NULL,
  p_payload JSONB DEFAULT '{}'::jsonb,
  p_actor_user_id UUID DEFAULT NULL,
  p_can_manage_all BOOLEAN DEFAULT FALSE,
  p_default_fx_rate NUMERIC DEFAULT 4100,
  p_override_cod_reason TEXT DEFAULT NULL,
  p_can_approve_review BOOLEAN DEFAULT FALSE,
  p_extraction_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_payload JSONB := COALESCE(p_payload, '{}'::jsonb);
  v_override_reason TEXT := NULLIF(TRIM(COALESCE(p_override_cod_reason, '')), '');
  v_awb TEXT := UPPER(REGEXP_REPLACE(TRIM(COALESCE(p_awb_number, '')), '\s+', '', 'g'));
  v_provider public.shipping_providers%ROWTYPE;
  v_ship public.courier_shipments%ROWTYPE;
  v_before_ship public.courier_shipments%ROWTYPE;
  v_extraction public.courier_waybill_extractions%ROWTYPE;
  v_prev_sale public.sales%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_has_prev_sale BOOLEAN := FALSE;
  v_has_target_sale BOOLEAN := FALSE;
  v_target_sale_id UUID := NULL;
  v_rule_fee_pct NUMERIC(10, 4) := 1.0000;
  v_rule_rounding_step INTEGER := 100;
  v_rule_rounding_mode TEXT := 'CEIL';
  v_rule_min_fee NUMERIC(14, 2) := 0;
  v_rule_max_fee NUMERIC(14, 2) := NULL;
  v_tolerance_khr NUMERIC(14, 2) := 100;
  v_retailpro_fx NUMERIC(14, 2);
  v_effective_fx NUMERIC(14, 2);
  v_expected_sale_cod_khr NUMERIC(14, 2) := NULL;
  v_cod_amount_khr NUMERIC(14, 2) := 0;
  v_cod_amount_usd NUMERIC(14, 4) := NULL;
  v_cod_overridden BOOLEAN := FALSE;
  v_raw_fee NUMERIC(18, 6);
  v_step NUMERIC(14, 2);
  v_expected_fee_khr NUMERIC(14, 2) := 0;
  v_actual_fee_khr NUMERIC(14, 2) := NULL;
  v_effective_fee_for_net NUMERIC(14, 2) := 0;
  v_net_payout_khr NUMERIC(14, 2) := 0;
  v_auto_transit_enabled BOOLEAN := TRUE;
  v_min_ai_confidence NUMERIC(4, 3) := 0.700;
  v_should_auto_transit BOOLEAN := FALSE;
  v_before_delivery_status TEXT := NULL;
  v_after_delivery_status TEXT := NULL;
  v_source public.shipment_extraction_source;
  v_barcode_top TEXT := NULL;
  v_barcode_bottom TEXT := NULL;
  v_triple_check_passed BOOLEAN := FALSE;
  v_ai_confidence NUMERIC(5, 4) := NULL;
  v_ai_raw_json JSONB := NULL;
  v_requested_review_text TEXT := NULL;
  v_can_approve_review BOOLEAN := COALESCE(p_can_approve_review, FALSE);
  v_next_awb TEXT := NULL;
  v_review_status public.waybill_review_status;
  v_recon_status public.shipment_reconciliation_status;
  v_is_settled BOOLEAN := FALSE;
  v_has_batch_link BOOLEAN := FALSE;
  v_audit_event TEXT;
  v_recipient_name TEXT;
  v_recipient_phone TEXT;
  v_recipient_address TEXT;
BEGIN
  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: actorUserId is required';
  END IF;

  -- ==========================================================================
  -- MODE 1: CREATE NEW WAYBILL (p_shipment_id IS NULL)
  -- ==========================================================================
  IF p_shipment_id IS NULL THEN
    IF p_shipping_provider_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: shippingProviderId is required';
    END IF;
    IF v_awb IS NULL OR LENGTH(v_awb) < 4 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: awbNumber is required';
    END IF;

    SELECT * INTO v_provider
    FROM public.shipping_providers
    WHERE id = p_shipping_provider_id
      AND is_active = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Selected shipping provider is inactive or not found';
    END IF;

    IF NULLIF(TRIM(COALESCE(v_provider.awb_pattern, '')), '') IS NOT NULL
       AND NOT (v_awb ~ TRIM(v_provider.awb_pattern)) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: AWB number % does not match configured format (%) for shipping provider %',
        v_awb, v_provider.awb_pattern, v_provider.code;
    END IF;

    SELECT
      fee_pct, rounding_step_khr, rounding_mode, min_fee_khr, max_fee_khr, tolerance_khr
    INTO
      v_rule_fee_pct, v_rule_rounding_step, v_rule_rounding_mode, v_rule_min_fee, v_rule_max_fee, v_tolerance_khr
    FROM public.courier_fee_rules
    WHERE shipping_provider_id = v_provider.id
      AND is_active = TRUE
    ORDER BY effective_from DESC, created_at DESC
    LIMIT 1;

    IF NOT FOUND THEN
      v_rule_fee_pct := 1.0000;
      v_rule_rounding_step := 100;
      v_rule_rounding_mode := 'CEIL';
      v_rule_min_fee := 0;
      v_rule_max_fee := NULL;
      v_tolerance_khr := 100;
    END IF;

    IF p_sale_id IS NOT NULL THEN
      SELECT * INTO v_sale
      FROM public.sales
      WHERE id = p_sale_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Target sale invoice could not be found';
      END IF;
      v_has_target_sale := TRUE;

      IF NOT ((v_sale.seller_id IS NOT NULL AND v_sale.seller_id = p_actor_user_id) OR p_can_manage_all) THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only attach courier waybills to your own sales invoices';
      END IF;

      IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
        RAISE EXCEPTION 'SALE_ALREADY_VOIDED: This sale invoice is voided or pending void approval';
      END IF;

      IF v_sale.status <> 'COD' THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Waybills may only be attached to COD sales (current status: %)', v_sale.status;
      END IF;

      IF v_sale.delivery_status IN ('FAILED', 'RETURNED') THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Cannot attach waybill to COD sale in % delivery status', v_sale.delivery_status;
      END IF;

      v_retailpro_fx := COALESCE(NULLIF(v_sale.fx_rate_snapshot, 0), p_default_fx_rate, 4100);
      v_expected_sale_cod_khr := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)) * v_retailpro_fx);

      IF (v_payload ? 'cod_amount_khr') AND (v_payload->>'cod_amount_khr') IS NOT NULL THEN
        v_cod_amount_khr := ROUND(GREATEST(0, (v_payload->>'cod_amount_khr')::NUMERIC));
        IF ABS(v_cod_amount_khr - v_expected_sale_cod_khr) > v_tolerance_khr THEN
          IF NOT p_can_manage_all THEN
            RAISE EXCEPTION 'AUTH_FORBIDDEN: Manage-all COD permission is required to override invoice COD amount';
          END IF;
          IF v_override_reason IS NULL THEN
            RAISE EXCEPTION 'VALIDATION_FAILED: overrideCodAmountReason is required when COD amount differs from invoice outstanding beyond tolerance';
          END IF;
          v_cod_overridden := TRUE;
        END IF;
      ELSE
        v_cod_amount_khr := v_expected_sale_cod_khr;
      END IF;
    ELSE
      v_retailpro_fx := COALESCE(NULLIF((v_payload->>'retailpro_fx_rate_snapshot')::NUMERIC, 0), p_default_fx_rate, 4100);
      v_cod_amount_khr := ROUND(GREATEST(0, COALESCE((v_payload->>'cod_amount_khr')::NUMERIC, 0)));
    END IF;

    v_effective_fx := COALESCE(NULLIF((v_payload->>'courier_fx_rate')::NUMERIC, 0), v_retailpro_fx);
    IF (v_payload ? 'cod_amount_usd') AND (v_payload->>'cod_amount_usd') IS NOT NULL THEN
      v_cod_amount_usd := ROUND(GREATEST(0, (v_payload->>'cod_amount_usd')::NUMERIC), 4);
    ELSIF v_cod_amount_khr > 0 AND v_effective_fx > 0 THEN
      v_cod_amount_usd := ROUND(v_cod_amount_khr / v_effective_fx, 4);
    ELSE
      v_cod_amount_usd := 0;
    END IF;

    -- Compute expected courier fee from active rule
    IF v_cod_amount_khr <= 0 OR v_rule_fee_pct <= 0 THEN
      v_expected_fee_khr := 0;
    ELSE
      v_raw_fee := (v_cod_amount_khr * v_rule_fee_pct) / 100.0;
      v_step := GREATEST(1, COALESCE(v_rule_rounding_step, 100));
      IF v_rule_rounding_mode = 'CEIL' THEN
        v_expected_fee_khr := CEIL(v_raw_fee / v_step) * v_step;
      ELSIF v_rule_rounding_mode = 'FLOOR' THEN
        v_expected_fee_khr := FLOOR(v_raw_fee / v_step) * v_step;
      ELSE
        v_expected_fee_khr := ROUND(v_raw_fee / v_step) * v_step;
      END IF;
      IF v_expected_fee_khr < v_rule_min_fee THEN
        v_expected_fee_khr := v_rule_min_fee;
      END IF;
      IF v_rule_max_fee IS NOT NULL AND v_expected_fee_khr > v_rule_max_fee THEN
        v_expected_fee_khr := v_rule_max_fee;
      END IF;
    END IF;
    v_net_payout_khr := GREATEST(0, v_cod_amount_khr - v_expected_fee_khr);

    v_recipient_name := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_name_waybill', '')), ''),
      CASE WHEN v_has_target_sale THEN NULLIF(TRIM(COALESCE(v_sale.customer_name_snapshot, '')), '') ELSE NULL END
    );
    v_recipient_phone := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_phone_waybill', '')), ''),
      CASE WHEN v_has_target_sale THEN NULLIF(TRIM(COALESCE(v_sale.customer_phone_snapshot, '')), '') ELSE NULL END
    );
    v_recipient_address := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_address_waybill', '')), ''),
      CASE WHEN v_has_target_sale THEN NULLIF(TRIM(COALESCE(v_sale.customer_address_snapshot, '')), '') ELSE NULL END
    );

    v_source := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'source', '')), '')::public.shipment_extraction_source,
      'MANUAL'::public.shipment_extraction_source
    );
    v_barcode_top := NULLIF(UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_payload->>'barcode_top_awb', '')), '\s+', '', 'g')), '');
    v_barcode_bottom := NULLIF(UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_payload->>'barcode_bottom_awb', '')), '\s+', '', 'g')), '');

    IF v_barcode_top IS NOT NULL AND v_barcode_top IS DISTINCT FROM v_awb THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Top barcode AWB does not match primary AWB';
    END IF;
    IF v_barcode_bottom IS NOT NULL AND v_barcode_bottom IS DISTINCT FROM v_awb THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Bottom barcode AWB does not match primary AWB';
    END IF;
    IF v_barcode_top IS NOT NULL AND v_barcode_bottom IS NOT NULL AND v_barcode_top IS DISTINCT FROM v_barcode_bottom THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Top and bottom barcode AWBs do not match';
    END IF;

    v_triple_check_passed := (
      v_awb <> ''
      AND v_barcode_top IS NOT NULL
      AND v_barcode_bottom IS NOT NULL
      AND v_awb = v_barcode_top
      AND v_barcode_top = v_barcode_bottom
    );

    SELECT COALESCE(waybill_ai_min_confidence, 0.700)
    INTO v_min_ai_confidence
    FROM public.system_settings
    WHERE id = 1;
    v_min_ai_confidence := COALESCE(v_min_ai_confidence, 0.700);

    IF v_source = 'AI' THEN
      IF p_extraction_id IS NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: AI waybill creation requires a valid extractionId';
      END IF;

      SELECT * INTO v_extraction
      FROM public.courier_waybill_extractions
      WHERE id = p_extraction_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: AI extraction record could not be found';
      END IF;
      IF v_extraction.consumed_shipment_id IS NOT NULL THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: This AI extraction has already been used';
      END IF;
      IF v_extraction.expires_at <= NOW() THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: AI extraction record has expired';
      END IF;
      IF NOT p_can_manage_all AND v_extraction.created_by IS DISTINCT FROM p_actor_user_id THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only use your own AI waybill extraction record';
      END IF;

      v_ai_confidence := v_extraction.ai_confidence;
      v_ai_raw_json := v_extraction.ai_raw_json;

      IF (v_barcode_top IS NULL AND v_barcode_bottom IS NULL)
         OR NOT v_triple_check_passed
         OR v_ai_confidence < v_min_ai_confidence THEN
        v_review_status := 'NEEDS_RESCAN'::public.waybill_review_status;
      ELSE
        v_review_status := 'DRAFT_AI'::public.waybill_review_status;
      END IF;
    ELSIF v_source = 'SCAN' THEN
      v_ai_confidence := NULL;
      v_ai_raw_json := NULL;

      IF (v_barcode_top IS NULL AND v_barcode_bottom IS NULL)
         OR NOT v_triple_check_passed THEN
        v_review_status := 'NEEDS_RESCAN'::public.waybill_review_status;
      ELSE
        v_requested_review_text := NULLIF(TRIM(COALESCE(v_payload->>'review_status', '')), '');
        v_review_status := CASE
          WHEN v_requested_review_text IN ('DRAFT_AI', 'NEEDS_RESCAN')
            THEN v_requested_review_text::public.waybill_review_status
          WHEN p_sale_id IS NOT NULL THEN 'LINKED'::public.waybill_review_status
          ELSE 'APPROVED'::public.waybill_review_status
        END;
      END IF;
    ELSE
      v_ai_confidence := NULL;
      v_ai_raw_json := NULL;
      v_requested_review_text := NULLIF(TRIM(COALESCE(v_payload->>'review_status', '')), '');
      v_review_status := COALESCE(
        v_requested_review_text::public.waybill_review_status,
        CASE WHEN p_sale_id IS NOT NULL THEN 'LINKED'::public.waybill_review_status ELSE 'APPROVED'::public.waybill_review_status END
      );
    END IF;

    BEGIN
      INSERT INTO public.courier_shipments (
        shipping_provider_id, sale_id, awb_number, waybill_sorting_code, fb_page_name,
        ship_date, label_printed_at, hub_code, service_code, delivery_branch, branch_phone,
        recipient_name_waybill, recipient_phone_waybill, recipient_address_waybill, sender_info_waybill,
        shipping_fee_payment_type, weight_kg, delivery_fee_khr,
        cod_amount_khr, cod_amount_usd, courier_fx_rate, retailpro_fx_rate_snapshot,
        expected_courier_fee_khr, net_payout_khr, payout_date,
        source, barcode_top_awb, barcode_bottom_awb, triple_check_passed,
        review_status, reconciliation_status, notes,
        ai_confidence, ai_raw_json, waybill_image_file_id, extraction_id,
        reviewed_by, reviewed_at, created_by
      ) VALUES (
        v_provider.id,
        p_sale_id,
        v_awb,
        NULLIF(TRIM(COALESCE(v_payload->>'waybill_sorting_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'fb_page_name', '')), ''),
        COALESCE(NULLIF(TRIM(COALESCE(v_payload->>'ship_date', '')), '')::DATE, CURRENT_DATE),
        NULLIF(TRIM(COALESCE(v_payload->>'label_printed_at', '')), '')::TIMESTAMPTZ,
        NULLIF(TRIM(COALESCE(v_payload->>'hub_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'service_code', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'delivery_branch', '')), ''),
        NULLIF(TRIM(COALESCE(v_payload->>'branch_phone', '')), ''),
        v_recipient_name,
        v_recipient_phone,
        v_recipient_address,
        NULLIF(TRIM(COALESCE(v_payload->>'sender_info_waybill', '')), ''),
        COALESCE(NULLIF(TRIM(COALESCE(v_payload->>'shipping_fee_payment_type', '')), '')::public.courier_fee_payment_type, 'PP_CASH'::public.courier_fee_payment_type),
        CASE WHEN NULLIF(v_payload->>'weight_kg', '') IS NULL THEN NULL ELSE (v_payload->>'weight_kg')::NUMERIC END,
        ROUND(GREATEST(0, COALESCE((v_payload->>'delivery_fee_khr')::NUMERIC, 0))),
        v_cod_amount_khr,
        v_cod_amount_usd,
        CASE WHEN NULLIF(v_payload->>'courier_fx_rate', '') IS NULL THEN NULL ELSE (v_payload->>'courier_fx_rate')::NUMERIC END,
        v_retailpro_fx,
        v_expected_fee_khr,
        v_net_payout_khr,
        NULLIF(TRIM(COALESCE(v_payload->>'payout_date', '')), '')::DATE,
        v_source,
        v_barcode_top,
        v_barcode_bottom,
        v_triple_check_passed,
        v_review_status,
        'UNRECONCILED'::public.shipment_reconciliation_status,
        NULLIF(TRIM(COALESCE(v_payload->>'notes', '')), ''),
        v_ai_confidence,
        v_ai_raw_json,
        CASE WHEN NULLIF(TRIM(COALESCE(v_payload->>'waybill_image_file_id', '')), '') IS NULL THEN NULL ELSE (v_payload->>'waybill_image_file_id')::UUID END,
        CASE WHEN v_source = 'AI' THEN p_extraction_id ELSE NULL END,
        p_actor_user_id,
        NOW(),
        p_actor_user_id
      )
      RETURNING * INTO v_ship;
    EXCEPTION
      WHEN unique_violation THEN
        IF SQLERRM ILIKE '%idx_courier_shipments_sale_active%' THEN
          RAISE EXCEPTION 'CONFLICT_DUPLICATE: This invoice already has an active courier waybill attached';
        ELSE
          RAISE EXCEPTION 'CONFLICT_DUPLICATE: An active waybill with AWB % already exists for this courier', v_awb;
        END IF;
    END;

    IF v_source = 'AI' AND p_extraction_id IS NOT NULL THEN
      UPDATE public.courier_waybill_extractions
      SET consumed_shipment_id = v_ship.id,
          consumed_at = NOW()
      WHERE id = p_extraction_id;
    END IF;

    IF v_has_target_sale THEN
      SELECT COALESCE(auto_transit_on_waybill_attach, TRUE)
      INTO v_auto_transit_enabled
      FROM public.system_settings
      WHERE id = 1;

      v_before_delivery_status := v_sale.delivery_status::TEXT;
      v_should_auto_transit :=
        COALESCE(v_auto_transit_enabled, TRUE)
        AND v_sale.status = 'COD'
        AND v_sale.delivery_status = 'PENDING_DISPATCH';
      v_after_delivery_status := CASE
        WHEN v_should_auto_transit THEN 'IN_TRANSIT'
        ELSE v_before_delivery_status
      END;

      UPDATE public.sales
      SET shipping_provider_id = COALESCE(shipping_provider_id, v_provider.id),
          courier_name = COALESCE(NULLIF(TRIM(COALESCE(courier_name, '')), ''), v_provider.name_en),
          delivery_status = CASE
            WHEN v_should_auto_transit THEN 'IN_TRANSIT'::public.cod_delivery_status
            ELSE delivery_status
          END,
          failed_at = CASE
            WHEN v_should_auto_transit THEN NULL
            ELSE failed_at
          END,
          updated_at = NOW()
      WHERE id = v_sale.id;
    END IF;

    INSERT INTO public.audit_logs (
      actor_user_id, action, module, record_id, before_value, after_value, metadata
    ) VALUES (
      p_actor_user_id,
      'CREATE',
      'sales',
      v_ship.id::TEXT,
      NULL,
      jsonb_build_object(
        'awbNumber', v_ship.awb_number,
        'saleId', v_ship.sale_id,
        'shippingProviderId', v_ship.shipping_provider_id,
        'shippingFeePaymentType', v_ship.shipping_fee_payment_type,
        'deliveryFeeKhr', v_ship.delivery_fee_khr,
        'codAmountKhr', v_ship.cod_amount_khr,
        'expectedCourierFeeKhr', v_ship.expected_courier_fee_khr,
        'netPayoutKhr', v_ship.net_payout_khr,
        'tripleCheckPassed', v_ship.triple_check_passed,
        'source', v_ship.source,
        'saleDeliveryStatus', v_after_delivery_status
      ),
      jsonb_build_object(
        'event', 'WAYBILL_ATTACHED',
        'autoTransitionedToInTransit', v_should_auto_transit,
        'saleDeliveryStatusBefore', v_before_delivery_status,
        'saleDeliveryStatusAfter', v_after_delivery_status,
        'codAmountOverridden', v_cod_overridden,
        'expectedSaleCodKhr', v_expected_sale_cod_khr,
        'overrideCodAmountReason', v_override_reason
      )
    );

    RETURN jsonb_build_object(
      'shipmentId', v_ship.id,
      'saleAutoTransitioned', v_should_auto_transit,
      'saleDeliveryStatus', v_after_delivery_status
    );
  END IF;

  -- ==========================================================================
  -- MODE 2: UPDATE / LINK EXISTING WAYBILL (p_shipment_id IS NOT NULL)
  -- ==========================================================================
  SELECT * INTO v_before_ship
  FROM public.courier_shipments
  WHERE id = p_shipment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Courier shipment could not be found';
  END IF;

  SELECT * INTO v_provider
  FROM public.shipping_providers
  WHERE id = v_before_ship.shipping_provider_id;

  SELECT
    fee_pct, rounding_step_khr, rounding_mode, min_fee_khr, max_fee_khr, tolerance_khr
  INTO
    v_rule_fee_pct, v_rule_rounding_step, v_rule_rounding_mode, v_rule_min_fee, v_rule_max_fee, v_tolerance_khr
  FROM public.courier_fee_rules
  WHERE shipping_provider_id = v_before_ship.shipping_provider_id
    AND is_active = TRUE
  ORDER BY effective_from DESC, created_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    v_rule_fee_pct := 1.0000;
    v_rule_rounding_step := 100;
    v_rule_rounding_mode := 'CEIL';
    v_rule_min_fee := 0;
    v_rule_max_fee := NULL;
    v_tolerance_khr := 100;
  END IF;

  IF v_before_ship.sale_id IS NOT NULL THEN
    SELECT * INTO v_prev_sale
    FROM public.sales
    WHERE id = v_before_ship.sale_id
    FOR UPDATE;
    IF FOUND THEN
      v_has_prev_sale := TRUE;
      IF NOT ((v_prev_sale.seller_id IS NOT NULL AND v_prev_sale.seller_id = p_actor_user_id) OR p_can_manage_all) THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only update courier waybills linked to your own sales invoices';
      END IF;
    END IF;
  END IF;

  v_is_settled := (v_before_ship.reconciliation_status = 'SETTLED');
  v_has_batch_link := (v_before_ship.payout_batch_id IS NOT NULL);

  IF v_is_settled AND (v_payload ? 'reconciliation_status') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Settled shipments cannot transition out of SETTLED reconciliation status';
  END IF;

  IF v_is_settled AND (v_payload ? 'awb_number') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Settled shipments cannot modify AWB number';
  END IF;

  IF v_is_settled AND (
    p_update_sale_id
    OR (v_payload ? 'cod_amount_khr')
    OR (v_payload ? 'cod_amount_usd')
    OR (v_payload ? 'courier_fx_rate')
    OR (v_payload ? 'delivery_fee_khr')
    OR (v_payload ? 'actual_courier_fee_khr')
    OR (v_payload ? 'payout_date')
    OR (v_payload->>'review_status' = 'REJECTED')
  ) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Settled shipments cannot modify COD, fee, payout date, linked invoice, or active review status';
  END IF;

  -- Finding 5.1 (A1): Protect VARIANCE_FLAGGED / DISPUTED & batch-linked shipments in Mode 2
  IF (v_payload ? 'reconciliation_status')
     AND NULLIF(TRIM(COALESCE(v_payload->>'reconciliation_status', '')), '') IS NOT NULL THEN
    IF v_before_ship.reconciliation_status IN ('VARIANCE_FLAGGED', 'DISPUTED')
       AND (v_payload->>'reconciliation_status') IS DISTINCT FROM v_before_ship.reconciliation_status::TEXT
       AND NOT v_can_approve_review THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: Permission cod.variance.approve is required to change % reconciliation status',
        v_before_ship.reconciliation_status;
    END IF;

    IF v_has_batch_link
       AND (v_payload->>'reconciliation_status') IN ('UNRECONCILED', 'MATCHED')
       AND (v_payload->>'reconciliation_status') IS DISTINCT FROM v_before_ship.reconciliation_status::TEXT THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Batch-linked % courier shipment cannot return to % outside payout settle/resolve RPCs',
        v_before_ship.reconciliation_status, (v_payload->>'reconciliation_status');
    END IF;
  END IF;

  IF v_has_batch_link AND NOT v_is_settled AND (
    p_update_sale_id
    OR (v_payload ? 'awb_number')
    OR (v_payload ? 'cod_amount_khr')
    OR (v_payload ? 'cod_amount_usd')
    OR (v_payload ? 'courier_fx_rate')
    OR (v_payload ? 'delivery_fee_khr')
    OR (v_payload ? 'actual_courier_fee_khr')
    OR (v_payload ? 'payout_date')
    OR (v_payload->>'review_status' = 'REJECTED')
  ) THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Batch-linked courier shipment financial, sale, AWB, or reject status cannot be modified';
  END IF;

  IF (v_payload ? 'awb_number') THEN
    v_next_awb := UPPER(REGEXP_REPLACE(TRIM(COALESCE(v_payload->>'awb_number', '')), '\s+', '', 'g'));
    IF LENGTH(v_next_awb) < 4 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: awbNumber must be at least 4 characters';
    END IF;
    IF NULLIF(TRIM(COALESCE(v_provider.awb_pattern, '')), '') IS NOT NULL
       AND NOT (v_next_awb ~ TRIM(v_provider.awb_pattern)) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: AWB number % does not match configured format (%) for shipping provider %',
        v_next_awb, v_provider.awb_pattern, v_provider.code;
    END IF;
  END IF;

  v_target_sale_id := CASE WHEN p_update_sale_id THEN p_sale_id ELSE v_before_ship.sale_id END;

  IF p_update_sale_id AND p_sale_id IS NOT NULL THEN
    IF v_has_prev_sale AND v_prev_sale.id = p_sale_id THEN
      v_sale := v_prev_sale;
      v_has_target_sale := TRUE;
    ELSE
      SELECT * INTO v_sale
      FROM public.sales
      WHERE id = p_sale_id
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Target sale invoice could not be found';
      END IF;
      v_has_target_sale := TRUE;
    END IF;

    IF NOT ((v_sale.seller_id IS NOT NULL AND v_sale.seller_id = p_actor_user_id) OR p_can_manage_all) THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: You may only link courier waybills to your own sales invoices';
    END IF;
    IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
      RAISE EXCEPTION 'SALE_ALREADY_VOIDED: This sale invoice is voided or pending void approval';
    END IF;
    IF v_sale.status <> 'COD' THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Waybills may only be attached to COD sales (current status: %)', v_sale.status;
    END IF;
    IF v_sale.delivery_status IN ('FAILED', 'RETURNED') THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Cannot attach waybill to COD sale in % delivery status', v_sale.delivery_status;
    END IF;
  ELSIF v_target_sale_id IS NOT NULL AND v_has_prev_sale THEN
    v_sale := v_prev_sale;
    v_has_target_sale := TRUE;
  END IF;

  IF v_has_target_sale AND v_sale.status = 'COD' THEN
    v_retailpro_fx := COALESCE(NULLIF(v_sale.fx_rate_snapshot, 0), NULLIF(v_before_ship.retailpro_fx_rate_snapshot, 0), p_default_fx_rate, 4100);
    v_expected_sale_cod_khr := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)) * v_retailpro_fx);
    IF (v_payload ? 'cod_amount_khr') AND (v_payload->>'cod_amount_khr') IS NOT NULL THEN
      v_cod_amount_khr := ROUND(GREATEST(0, (v_payload->>'cod_amount_khr')::NUMERIC));
      IF ABS(v_cod_amount_khr - v_expected_sale_cod_khr) > v_tolerance_khr THEN
        IF NOT p_can_manage_all THEN
          RAISE EXCEPTION 'AUTH_FORBIDDEN: Manage-all COD permission is required to override invoice COD amount';
        END IF;
        IF v_override_reason IS NULL THEN
          RAISE EXCEPTION 'VALIDATION_FAILED: overrideCodAmountReason is required when COD amount differs from invoice outstanding beyond tolerance';
        END IF;
        v_cod_overridden := TRUE;
      END IF;
    ELSIF p_update_sale_id AND p_sale_id IS NOT NULL AND v_before_ship.sale_id IS DISTINCT FROM p_sale_id THEN
      v_cod_amount_khr := v_expected_sale_cod_khr;
    ELSE
      v_cod_amount_khr := COALESCE(v_before_ship.cod_amount_khr, 0);
    END IF;
  ELSE
    v_retailpro_fx := COALESCE(NULLIF(v_before_ship.retailpro_fx_rate_snapshot, 0), p_default_fx_rate, 4100);
    v_cod_amount_khr := CASE
      WHEN (v_payload ? 'cod_amount_khr') AND (v_payload->>'cod_amount_khr') IS NOT NULL
        THEN ROUND(GREATEST(0, (v_payload->>'cod_amount_khr')::NUMERIC))
      ELSE COALESCE(v_before_ship.cod_amount_khr, 0)
    END;
  END IF;

  v_effective_fx := CASE
    WHEN (v_payload ? 'courier_fx_rate') AND NULLIF(v_payload->>'courier_fx_rate', '') IS NOT NULL
      THEN (v_payload->>'courier_fx_rate')::NUMERIC
    WHEN v_before_ship.courier_fx_rate IS NOT NULL AND v_before_ship.courier_fx_rate > 0
      THEN v_before_ship.courier_fx_rate
    ELSE v_retailpro_fx
  END;

  IF (v_payload ? 'cod_amount_usd') THEN
    v_cod_amount_usd := CASE
      WHEN NULLIF(v_payload->>'cod_amount_usd', '') IS NULL THEN NULL
      ELSE ROUND(GREATEST(0, (v_payload->>'cod_amount_usd')::NUMERIC), 4)
    END;
  ELSIF v_cod_amount_khr IS DISTINCT FROM v_before_ship.cod_amount_khr THEN
    IF v_cod_amount_khr > 0 AND v_effective_fx > 0 THEN
      v_cod_amount_usd := ROUND(v_cod_amount_khr / v_effective_fx, 4);
    ELSE
      v_cod_amount_usd := 0;
    END IF;
  ELSE
    v_cod_amount_usd := v_before_ship.cod_amount_usd;
  END IF;

  IF v_cod_amount_khr <= 0 OR v_rule_fee_pct <= 0 THEN
    v_expected_fee_khr := 0;
  ELSE
    v_raw_fee := (v_cod_amount_khr * v_rule_fee_pct) / 100.0;
    v_step := GREATEST(1, COALESCE(v_rule_rounding_step, 100));
    IF v_rule_rounding_mode = 'CEIL' THEN
      v_expected_fee_khr := CEIL(v_raw_fee / v_step) * v_step;
    ELSIF v_rule_rounding_mode = 'FLOOR' THEN
      v_expected_fee_khr := FLOOR(v_raw_fee / v_step) * v_step;
    ELSE
      v_expected_fee_khr := ROUND(v_raw_fee / v_step) * v_step;
    END IF;
    IF v_expected_fee_khr < v_rule_min_fee THEN
      v_expected_fee_khr := v_rule_min_fee;
    END IF;
    IF v_rule_max_fee IS NOT NULL AND v_expected_fee_khr > v_rule_max_fee THEN
      v_expected_fee_khr := v_rule_max_fee;
    END IF;
  END IF;

  IF (v_payload ? 'actual_courier_fee_khr') THEN
    v_actual_fee_khr := CASE
      WHEN NULLIF(v_payload->>'actual_courier_fee_khr', '') IS NULL THEN NULL
      ELSE ROUND(GREATEST(0, (v_payload->>'actual_courier_fee_khr')::NUMERIC))
    END;
  ELSE
    v_actual_fee_khr := v_before_ship.actual_courier_fee_khr;
  END IF;

  v_effective_fee_for_net := COALESCE(v_actual_fee_khr, v_expected_fee_khr);
  v_net_payout_khr := GREATEST(0, v_cod_amount_khr - v_effective_fee_for_net);

  v_requested_review_text := NULLIF(TRIM(COALESCE(v_payload->>'review_status', '')), '');

  IF v_before_ship.review_status IN ('DRAFT_AI', 'NEEDS_RESCAN') THEN
    IF v_requested_review_text IN ('APPROVED', 'LINKED') THEN
      IF NOT v_can_approve_review THEN
        RAISE EXCEPTION 'AUTH_FORBIDDEN: Approval permission is required to approve a DRAFT_AI or NEEDS_RESCAN waybill';
      END IF;
      v_review_status := v_requested_review_text::public.waybill_review_status;
    ELSIF v_requested_review_text IS NOT NULL THEN
      v_review_status := v_requested_review_text::public.waybill_review_status;
    ELSIF p_update_sale_id AND p_sale_id IS NOT NULL AND v_can_approve_review THEN
      v_review_status := 'LINKED'::public.waybill_review_status;
    ELSE
      v_review_status := v_before_ship.review_status;
    END IF;
  ELSIF v_requested_review_text IS NOT NULL THEN
    v_review_status := v_requested_review_text::public.waybill_review_status;
  ELSIF p_update_sale_id THEN
    IF p_sale_id IS NOT NULL THEN
      v_review_status := 'LINKED'::public.waybill_review_status;
    ELSIF v_before_ship.review_status = 'LINKED' THEN
      v_review_status := 'APPROVED'::public.waybill_review_status;
    ELSE
      v_review_status := v_before_ship.review_status;
    END IF;
  ELSE
    v_review_status := v_before_ship.review_status;
  END IF;

  v_recon_status := CASE
    WHEN (v_payload ? 'reconciliation_status') AND NULLIF(TRIM(COALESCE(v_payload->>'reconciliation_status', '')), '') IS NOT NULL
      THEN (v_payload->>'reconciliation_status')::public.shipment_reconciliation_status
    ELSE v_before_ship.reconciliation_status
  END;

  BEGIN
    UPDATE public.courier_shipments
    SET sale_id = v_target_sale_id,
        awb_number = COALESCE(v_next_awb, awb_number),
        waybill_sorting_code = CASE WHEN v_payload ? 'waybill_sorting_code' THEN NULLIF(TRIM(COALESCE(v_payload->>'waybill_sorting_code', '')), '') ELSE waybill_sorting_code END,
        fb_page_name = CASE WHEN v_payload ? 'fb_page_name' THEN NULLIF(TRIM(COALESCE(v_payload->>'fb_page_name', '')), '') ELSE fb_page_name END,
        ship_date = CASE WHEN v_payload ? 'ship_date' AND NULLIF(TRIM(COALESCE(v_payload->>'ship_date', '')), '') IS NOT NULL THEN (v_payload->>'ship_date')::DATE ELSE ship_date END,
        hub_code = CASE WHEN v_payload ? 'hub_code' THEN NULLIF(TRIM(COALESCE(v_payload->>'hub_code', '')), '') ELSE hub_code END,
        service_code = CASE WHEN v_payload ? 'service_code' THEN NULLIF(TRIM(COALESCE(v_payload->>'service_code', '')), '') ELSE service_code END,
        delivery_branch = CASE WHEN v_payload ? 'delivery_branch' THEN NULLIF(TRIM(COALESCE(v_payload->>'delivery_branch', '')), '') ELSE delivery_branch END,
        branch_phone = CASE WHEN v_payload ? 'branch_phone' THEN NULLIF(TRIM(COALESCE(v_payload->>'branch_phone', '')), '') ELSE branch_phone END,
        recipient_name_waybill = CASE WHEN v_payload ? 'recipient_name_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_name_waybill', '')), '') ELSE recipient_name_waybill END,
        recipient_phone_waybill = CASE WHEN v_payload ? 'recipient_phone_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_phone_waybill', '')), '') ELSE recipient_phone_waybill END,
        recipient_address_waybill = CASE WHEN v_payload ? 'recipient_address_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_address_waybill', '')), '') ELSE recipient_address_waybill END,
        sender_info_waybill = CASE WHEN v_payload ? 'sender_info_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'sender_info_waybill', '')), '') ELSE sender_info_waybill END,
        shipping_fee_payment_type = CASE WHEN v_payload ? 'shipping_fee_payment_type' AND NULLIF(TRIM(COALESCE(v_payload->>'shipping_fee_payment_type', '')), '') IS NOT NULL THEN (v_payload->>'shipping_fee_payment_type')::public.courier_fee_payment_type ELSE shipping_fee_payment_type END,
        weight_kg = CASE WHEN v_payload ? 'weight_kg' THEN CASE WHEN NULLIF(v_payload->>'weight_kg', '') IS NULL THEN NULL ELSE (v_payload->>'weight_kg')::NUMERIC END ELSE weight_kg END,
        delivery_fee_khr = CASE WHEN v_payload ? 'delivery_fee_khr' AND NULLIF(v_payload->>'delivery_fee_khr', '') IS NOT NULL THEN ROUND(GREATEST(0, (v_payload->>'delivery_fee_khr')::NUMERIC)) ELSE delivery_fee_khr END,
        cod_amount_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN cod_amount_khr ELSE v_cod_amount_khr END,
        cod_amount_usd = CASE WHEN (v_is_settled OR v_has_batch_link) THEN cod_amount_usd ELSE v_cod_amount_usd END,
        courier_fx_rate = CASE WHEN v_payload ? 'courier_fx_rate' THEN CASE WHEN NULLIF(v_payload->>'courier_fx_rate', '') IS NULL THEN NULL ELSE (v_payload->>'courier_fx_rate')::NUMERIC END ELSE courier_fx_rate END,
        expected_courier_fee_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN expected_courier_fee_khr ELSE v_expected_fee_khr END,
        actual_courier_fee_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN actual_courier_fee_khr ELSE v_actual_fee_khr END,
        net_payout_khr = CASE WHEN (v_is_settled OR v_has_batch_link) THEN net_payout_khr ELSE v_net_payout_khr END,
        payout_date = CASE WHEN v_payload ? 'payout_date' THEN NULLIF(TRIM(COALESCE(v_payload->>'payout_date', '')), '')::DATE ELSE payout_date END,
        reconciliation_status = v_recon_status,
        review_status = v_review_status,
        notes = CASE WHEN v_payload ? 'notes' THEN NULLIF(TRIM(COALESCE(v_payload->>'notes', '')), '') ELSE notes END,
        reviewed_by = CASE WHEN (v_payload ? 'review_status') OR p_update_sale_id THEN p_actor_user_id ELSE reviewed_by END,
        reviewed_at = CASE WHEN (v_payload ? 'review_status') OR p_update_sale_id THEN NOW() ELSE reviewed_at END,
        updated_at = NOW()
    WHERE id = p_shipment_id
    RETURNING * INTO v_ship;
  EXCEPTION
    WHEN unique_violation THEN
      IF SQLERRM ILIKE '%idx_courier_shipments_sale_active%' THEN
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: This invoice already has an active courier waybill attached';
      ELSE
        RAISE EXCEPTION 'CONFLICT_DUPLICATE: An active waybill with this AWB already exists for this courier';
      END IF;
  END;

  IF v_has_target_sale AND p_update_sale_id AND p_sale_id IS NOT NULL AND v_ship.review_status <> 'REJECTED' THEN
    SELECT COALESCE(auto_transit_on_waybill_attach, TRUE)
    INTO v_auto_transit_enabled
    FROM public.system_settings
    WHERE id = 1;

    v_before_delivery_status := v_sale.delivery_status::TEXT;
    v_should_auto_transit :=
      COALESCE(v_auto_transit_enabled, TRUE)
      AND v_sale.status = 'COD'
      AND v_sale.delivery_status = 'PENDING_DISPATCH';
    v_after_delivery_status := CASE
      WHEN v_should_auto_transit THEN 'IN_TRANSIT'
      ELSE v_before_delivery_status
    END;

    UPDATE public.sales
    SET shipping_provider_id = COALESCE(shipping_provider_id, v_before_ship.shipping_provider_id),
        courier_name = COALESCE(NULLIF(TRIM(COALESCE(courier_name, '')), ''), v_provider.name_en),
        delivery_status = CASE
          WHEN v_should_auto_transit THEN 'IN_TRANSIT'::public.cod_delivery_status
          ELSE delivery_status
        END,
        failed_at = CASE
          WHEN v_should_auto_transit THEN NULL
          ELSE failed_at
        END,
        updated_at = NOW()
    WHERE id = v_sale.id;
  ELSIF v_has_target_sale THEN
    v_before_delivery_status := v_sale.delivery_status::TEXT;
    v_after_delivery_status := v_before_delivery_status;
  END IF;

  v_audit_event := CASE
    WHEN v_ship.review_status = 'REJECTED' THEN 'WAYBILL_REJECTED'
    ELSE 'WAYBILL_UPDATED'
  END;

  INSERT INTO public.audit_logs (
    actor_user_id, action, module, record_id, before_value, after_value, metadata
  ) VALUES (
    p_actor_user_id,
    'UPDATE',
    'sales',
    v_ship.id::TEXT,
    jsonb_build_object(
      'awbNumber', v_before_ship.awb_number,
      'saleId', v_before_ship.sale_id,
      'fbPageName', v_before_ship.fb_page_name,
      'codAmountKhr', v_before_ship.cod_amount_khr,
      'deliveryFeeKhr', v_before_ship.delivery_fee_khr,
      'reconciliationStatus', v_before_ship.reconciliation_status,
      'reviewStatus', v_before_ship.review_status,
      'payoutDate', v_before_ship.payout_date
    ),
    jsonb_build_object(
      'awbNumber', v_ship.awb_number,
      'saleId', v_ship.sale_id,
      'fbPageName', v_ship.fb_page_name,
      'codAmountKhr', v_ship.cod_amount_khr,
      'deliveryFeeKhr', v_ship.delivery_fee_khr,
      'reconciliationStatus', v_ship.reconciliation_status,
      'reviewStatus', v_ship.review_status,
      'payoutDate', v_ship.payout_date,
      'saleDeliveryStatus', v_after_delivery_status
    ),
    jsonb_build_object(
      'event', v_audit_event,
      'autoTransitionedToInTransit', v_should_auto_transit,
      'saleDeliveryStatusBefore', v_before_delivery_status,
      'saleDeliveryStatusAfter', v_after_delivery_status,
      'codAmountOverridden', v_cod_overridden,
      'expectedSaleCodKhr', v_expected_sale_cod_khr,
      'overrideCodAmountReason', v_override_reason
    )
  );

  RETURN jsonb_build_object(
    'shipmentId', v_ship.id,
    'saleAutoTransitioned', v_should_auto_transit,
    'saleDeliveryStatus', v_after_delivery_status
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(
  UUID, UUID, UUID, BOOLEAN, TEXT, JSONB, UUID, BOOLEAN, NUMERIC, TEXT, BOOLEAN, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.attach_courier_waybill_atomic(
  UUID, UUID, UUID, BOOLEAN, TEXT, JSONB, UUID, BOOLEAN, NUMERIC, TEXT, BOOLEAN, UUID
) TO service_role;

COMMIT;
