-- ============================================================================
-- RetailPro — Migration 0031: Payout Import File-Hash Idempotency & Batch Cap
-- Status: Staged for manual review (requires 0001..0030 applied first)
--
-- Scope:
--   1. Add `courier_payout_batches.source_file_sha256` (nullable 64-char hex)
--      with a partial unique index `(shipping_provider_id, source_file_sha256)`
--      WHERE `source_file_sha256 IS NOT NULL` so the exact same uploaded payout
--      file cannot be settled twice while allowing corrected files (different
--      SHA-256) and manual Weekly Close batches (`source_file_sha256 IS NULL`).
--   2. Add configurable `system_settings.payout_batch_max_rows` (default 500,
--      range 1..5000) so Admins/Finance can adjust max rows per payout batch.
--   3. Update `settle_courier_payout_batch_atomic` (DROP 14-arg overload, CREATE
--      15-arg signature with `p_source_file_sha256 TEXT DEFAULT NULL`) to:
--        - Enforce `system_settings.payout_batch_max_rows` (default 500)
--        - Advisory-lock & reject duplicate `(shipping_provider_id, source_file_sha256)`
--        - Persist and return `source_file_sha256` on `courier_payout_batches`
-- ============================================================================

BEGIN;

-- 1. Payout batch file-hash column & partial unique index
ALTER TABLE public.courier_payout_batches
  ADD COLUMN IF NOT EXISTS source_file_sha256 TEXT NULL;

ALTER TABLE public.courier_payout_batches
  DROP CONSTRAINT IF EXISTS chk_courier_payout_batches_source_file_sha256;

ALTER TABLE public.courier_payout_batches
  ADD CONSTRAINT chk_courier_payout_batches_source_file_sha256
  CHECK (source_file_sha256 IS NULL OR source_file_sha256 ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX IF NOT EXISTS idx_courier_payout_batches_provider_file_hash
  ON public.courier_payout_batches (shipping_provider_id, source_file_sha256)
  WHERE source_file_sha256 IS NOT NULL;

-- 2. Configurable max rows per payout batch in system_settings (default 500)
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS payout_batch_max_rows INTEGER NOT NULL DEFAULT 500
    CHECK (payout_batch_max_rows >= 1 AND payout_batch_max_rows <= 5000);

-- 3. Drop old 14-arg overload before creating 15-arg signature (prevents PGRST203)
DROP FUNCTION IF EXISTS public.settle_courier_payout_batch_atomic(
  TEXT, UUID, DATE, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, JSONB, UUID, BOOLEAN, BOOLEAN, BOOLEAN
);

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
  p_can_approve_variance BOOLEAN DEFAULT FALSE,
  p_source_file_sha256 TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_idempotency_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_source_file_sha256 TEXT := LOWER(NULLIF(TRIM(COALESCE(p_source_file_sha256, '')), ''));
  v_existing_batch public.courier_payout_batches%ROWTYPE;
  v_existing_file_batch public.courier_payout_batches%ROWTYPE;
  v_replay_payment_ids UUID[] := '{}'::uuid[];
  v_replay_settled_count INTEGER := 0;
  v_replay_variance_count INTEGER := 0;
  v_payout_batch_max_rows INTEGER := 500;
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

  IF v_source_file_sha256 IS NOT NULL AND v_source_file_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: sourceFileSha256 must be a valid 64-character lowercase SHA-256 hex digest';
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
      'source_file_sha256', v_existing_batch.source_file_sha256,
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

  -- 2. Read configurable batch row cap & exchange rate from system_settings
  SELECT
    exchange_rate_usd_to_khr,
    GREATEST(1, LEAST(5000, COALESCE(payout_batch_max_rows, 500)))
  INTO v_settings_fx, v_payout_batch_max_rows
  FROM public.system_settings
  WHERE id = 1;

  v_payout_batch_max_rows := COALESCE(v_payout_batch_max_rows, 500);

  -- Validate payload items & collect unique shipment IDs
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: items must be a non-empty array';
  END IF;

  v_total_shipments := jsonb_array_length(p_items);
  IF v_total_shipments < 1 OR v_total_shipments > v_payout_batch_max_rows THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: items must contain between 1 and % shipments', v_payout_batch_max_rows;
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

  -- 4b. Serialize concurrent uploads of the exact same payout file and reject duplicate file hashes
  IF v_source_file_sha256 IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(
      hashtext('courier_payout_file:' || v_provider.id::TEXT || ':' || v_source_file_sha256)
    );

    SELECT * INTO v_existing_file_batch
    FROM public.courier_payout_batches
    WHERE shipping_provider_id = v_provider.id
      AND source_file_sha256 = v_source_file_sha256
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'CONFLICT_DUPLICATE: Payout file (SHA-256 %) has already been settled in batch %',
        v_source_file_sha256, v_existing_file_batch.batch_number;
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
    payment_method_id, cash_session_id, courier_fx_rate, source_filename, source_file_sha256,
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
    v_source_file_sha256,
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
    'source_file_sha256', v_batch_row.source_file_sha256,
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
  TEXT, UUID, DATE, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, JSONB, UUID, BOOLEAN, BOOLEAN, BOOLEAN, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.settle_courier_payout_batch_atomic(
  TEXT, UUID, DATE, UUID, UUID, NUMERIC, NUMERIC, TEXT, TEXT, JSONB, UUID, BOOLEAN, BOOLEAN, BOOLEAN, TEXT
) TO service_role;

COMMIT;
