-- ============================================================================
-- RetailPro — Migration 0025: Atomic Courier Variance Resolution Flow (A2)
-- Status: Staged for manual review (requires 0001..0024 applied first)
--
-- Scope:
--   1. Table: public.courier_variance_resolutions
--      - Append-only, idempotency-keyed log of courier variance resolutions
--        ('RECEIVED_LATER', 'WRITE_OFF', 'DISPUTE') with links to payments,
--        journal_entries, remaining shortage/outstanding snapshots, and actor.
--   2. Atomic RPC: public.resolve_courier_variance_atomic(...)
--      - Validates cod.variance.approve permission, non-empty reason note, and
--        migrations 0014/0018 self-approval governance via
--        assert_self_approval_allowed(...) against shipment creator & seller.
--      - Locks courier_shipments & linked sales FOR UPDATE and supports:
--          * RECEIVED_LATER: records courier shortage payment through
--            create_unified_payment_atomic; transitions shipment to SETTLED
--            once remaining outstanding_usd <= 0.005 (or keeps VARIANCE_FLAGGED
--            with updated shortage_amount_khr on partial recovery).
--          * WRITE_OFF (Option A): posts balanced journal entry DR 6030
--            (Shipping & Delivery Expense) / CR 1100 (Accounts Receivable) via
--            post_balanced_journal_entry, clears open COD sale & customer
--            receivable + ledger entry, and transitions shipment to SETTLED.
--          * DISPUTE: preserves open AR, updates shipment to DISPUTED with
--            dated note, and keeps resolution trail strictly idempotent.
--      - Writes immutable audit_logs inside the same PostgreSQL transaction.
--      - Hardened SECURITY DEFINER (SET search_path = public, pg_temp;
--        service_role EXECUTE only).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Append-Only Variance Resolution Audit & Idempotency Table
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.courier_variance_resolutions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key TEXT NOT NULL UNIQUE,
  shipment_id UUID NOT NULL REFERENCES public.courier_shipments(id) ON DELETE RESTRICT,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
  resolution TEXT NOT NULL CHECK (resolution IN ('RECEIVED_LATER', 'WRITE_OFF', 'DISPUTE')),
  note TEXT NOT NULL,
  resolution_date DATE NOT NULL DEFAULT CURRENT_DATE,
  fx_rate_snapshot NUMERIC(14, 2) NOT NULL DEFAULT 4100.00 CHECK (fx_rate_snapshot > 0),
  resolved_amount_khr NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (resolved_amount_khr >= 0),
  resolved_amount_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (resolved_amount_usd >= 0),
  remaining_shortage_khr NUMERIC(14, 2) CHECK (remaining_shortage_khr IS NULL OR remaining_shortage_khr >= 0),
  remaining_outstanding_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (remaining_outstanding_usd >= 0),
  previous_reconciliation_status public.shipment_reconciliation_status NOT NULL,
  resulting_reconciliation_status public.shipment_reconciliation_status NOT NULL,
  payment_method_id UUID REFERENCES public.payment_methods(id),
  cash_session_id UUID REFERENCES public.cash_sessions(id),
  payment_id UUID REFERENCES public.payments(id),
  journal_entry_id UUID REFERENCES public.journal_entries(id),
  resolved_by UUID NOT NULL REFERENCES public.user_profiles(id),
  resolved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_courier_variance_resolutions_shipment
  ON public.courier_variance_resolutions (shipment_id, resolved_at DESC);

CREATE INDEX IF NOT EXISTS idx_courier_variance_resolutions_sale
  ON public.courier_variance_resolutions (sale_id, resolved_at DESC);

DROP TRIGGER IF EXISTS trg_courier_variance_resolutions_immutable ON public.courier_variance_resolutions;
CREATE TRIGGER trg_courier_variance_resolutions_immutable
  BEFORE UPDATE OR DELETE ON public.courier_variance_resolutions
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_mutation();

ALTER TABLE public.courier_variance_resolutions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS courier_variance_resolutions_read ON public.courier_variance_resolutions;
CREATE POLICY courier_variance_resolutions_read ON public.courier_variance_resolutions
  FOR SELECT USING (
    public.auth_user_has_permission('cod.variance.approve')
    OR public.auth_user_has_permission('cod.waybill.manage')
    OR public.auth_user_has_permission('reports.view')
  );

-- ----------------------------------------------------------------------------
-- 2. Atomic Courier Variance Resolution RPC (A2)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_courier_variance_atomic(
  p_shipment_id UUID,
  p_resolution TEXT,
  p_note TEXT,
  p_actor_user_id UUID,
  p_idempotency_key TEXT,
  p_payment_method_id UUID DEFAULT NULL,
  p_cash_session_id UUID DEFAULT NULL,
  p_resolution_date DATE DEFAULT CURRENT_DATE,
  p_received_amount_khr NUMERIC DEFAULT NULL,
  p_can_approve_variance BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_idempotency_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_resolution TEXT := UPPER(TRIM(COALESCE(p_resolution, '')));
  v_note TEXT := NULLIF(TRIM(COALESCE(p_note, '')), '');
  v_resolution_date DATE := COALESCE(p_resolution_date, CURRENT_DATE);
  v_existing_res public.courier_variance_resolutions%ROWTYPE;
  v_res_row public.courier_variance_resolutions%ROWTYPE;
  v_ship public.courier_shipments%ROWTYPE;
  v_updated_ship public.courier_shipments%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_method public.payment_methods%ROWTYPE;
  v_session public.cash_sessions%ROWTYPE;
  v_settings_fx NUMERIC(14, 2);
  v_effective_fx NUMERIC(14, 2);
  v_open_outstanding_usd NUMERIC(14, 4) := 0;
  v_open_shortage_khr NUMERIC(14, 2) := 0;
  v_exposure_usd NUMERIC(14, 4) := 0;
  v_requested_usd NUMERIC(14, 4) := 0;
  v_alloc_usd NUMERIC(14, 4) := 0;
  v_resolved_khr NUMERIC(14, 2) := 0;
  v_resolved_usd NUMERIC(14, 4) := 0;
  v_next_outstanding_usd NUMERIC(14, 4) := 0;
  v_next_shortage_khr NUMERIC(14, 2) := NULL;
  v_next_recon public.shipment_reconciliation_status;
  v_tender_currency public.currency_code;
  v_tender_original NUMERIC(16, 4);
  v_payment_number TEXT;
  v_payment_id UUID := NULL;
  v_journal_id UUID := NULL;
  v_active_account_count INTEGER := 0;
  v_next_notes TEXT;
  v_before_snapshot JSONB;
  v_after_snapshot JSONB;
BEGIN
  -- 1. Validate required inputs and permission
  IF v_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: idempotencyKey is required';
  END IF;

  IF p_shipment_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: shipmentId is required';
  END IF;

  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: actorUserId is required';
  END IF;

  IF v_resolution NOT IN ('RECEIVED_LATER', 'WRITE_OFF', 'DISPUTE') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: resolution must be RECEIVED_LATER, WRITE_OFF, or DISPUTE';
  END IF;

  IF v_note IS NULL OR LENGTH(v_note) < 3 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: A resolution note of at least 3 characters is required';
  END IF;

  IF NOT COALESCE(p_can_approve_variance, FALSE) THEN
    RAISE EXCEPTION 'AUTH_FORBIDDEN: Variance approval permission (cod.variance.approve) is required to resolve courier payout variances';
  END IF;

  -- Serialize concurrent retries sharing the same idempotency_key
  PERFORM pg_advisory_xact_lock(hashtext('courier_variance_resolve:' || v_idempotency_key));

  -- 2. Strict idempotent replay check
  SELECT * INTO v_existing_res
  FROM public.courier_variance_resolutions
  WHERE idempotency_key = v_idempotency_key;

  IF FOUND THEN
    IF v_existing_res.shipment_id IS DISTINCT FROM p_shipment_id
       OR v_existing_res.resolution IS DISTINCT FROM v_resolution THEN
      RAISE EXCEPTION 'CONFLICT_DUPLICATE: idempotencyKey has already been used for a different variance resolution';
    END IF;

    SELECT * INTO v_updated_ship
    FROM public.courier_shipments
    WHERE id = v_existing_res.shipment_id;

    RETURN jsonb_build_object(
      'idempotentReplay', TRUE,
      'resolutionRecord', to_jsonb(v_existing_res),
      'shipmentId', v_updated_ship.id,
      'reconciliationStatus', v_updated_ship.reconciliation_status::TEXT,
      'shortageAmountKhr', v_updated_ship.shortage_amount_khr,
      'paymentId', v_existing_res.payment_id,
      'journalEntryId', v_existing_res.journal_entry_id,
      'remainingOutstandingUsd', v_existing_res.remaining_outstanding_usd,
      'remainingShortageKhr', v_existing_res.remaining_shortage_khr
    );
  END IF;

  -- 3. Lock courier shipment FOR UPDATE and verify state
  SELECT * INTO v_ship
  FROM public.courier_shipments
  WHERE id = p_shipment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Courier shipment not found';
  END IF;

  IF v_ship.review_status = 'REJECTED' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % is rejected and cannot have variance resolved', v_ship.awb_number;
  END IF;

  IF v_ship.reconciliation_status NOT IN ('VARIANCE_FLAGGED', 'DISPUTED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only VARIANCE_FLAGGED or DISPUTED shipments can be resolved (current status: %)',
      v_ship.reconciliation_status;
  END IF;

  IF v_ship.sale_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Shipment % is not linked to a COD invoice (sale_id is required before variance resolution)',
      v_ship.awb_number;
  END IF;

  -- 4. Lock linked sale FOR UPDATE and verify COD invoice state
  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = v_ship.sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Linked sale invoice not found';
  END IF;

  IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Linked invoice % is voided or void-pending', v_sale.invoice_number;
  END IF;

  IF v_sale.status <> 'COD' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Linked invoice % has status % and is not an open COD invoice',
      v_sale.invoice_number, v_sale.status;
  END IF;

  -- 5. Compute FX rate, open AR/shortage exposure, and enforce self-approval governance
  SELECT exchange_rate_usd_to_khr INTO v_settings_fx
  FROM public.system_settings
  WHERE id = 1;

  v_effective_fx := CASE
    WHEN COALESCE(v_ship.courier_fx_rate, 0) > 0 THEN ROUND(v_ship.courier_fx_rate, 2)
    WHEN COALESCE(v_ship.retailpro_fx_rate_snapshot, 0) > 0 THEN ROUND(v_ship.retailpro_fx_rate_snapshot, 2)
    WHEN COALESCE(v_sale.fx_rate_snapshot, 0) > 0 THEN ROUND(v_sale.fx_rate_snapshot, 2)
    WHEN COALESCE(v_settings_fx, 0) > 0 THEN ROUND(v_settings_fx, 2)
    ELSE 4100.00
  END;

  v_open_outstanding_usd := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)), 4);
  v_open_shortage_khr := ROUND(GREATEST(0, COALESCE(v_ship.shortage_amount_khr, 0)), 2);
  IF v_open_shortage_khr <= 0 AND v_open_outstanding_usd > 0 THEN
    v_open_shortage_khr := ROUND(v_open_outstanding_usd * v_effective_fx, 0);
  END IF;

  v_exposure_usd := ROUND(GREATEST(v_open_outstanding_usd, v_open_shortage_khr / v_effective_fx), 4);

  IF v_ship.created_by IS NOT NULL THEN
    PERFORM public.assert_self_approval_allowed(
      p_actor_user_id,
      v_ship.created_by,
      v_exposure_usd,
      FALSE
    );
  END IF;

  IF v_sale.seller_id IS NOT NULL AND v_sale.seller_id IS DISTINCT FROM v_ship.created_by THEN
    PERFORM public.assert_self_approval_allowed(
      p_actor_user_id,
      v_sale.seller_id,
      v_exposure_usd,
      FALSE
    );
  END IF;

  v_before_snapshot := jsonb_build_object(
    'reconciliationStatus', v_ship.reconciliation_status::TEXT,
    'shortageAmountKhr', v_ship.shortage_amount_khr,
    'payoutBatchId', v_ship.payout_batch_id,
    'saleId', v_sale.id,
    'saleStatus', v_sale.status::TEXT,
    'saleOutstandingUsd', v_open_outstanding_usd
  );

  -- 6. Execute chosen resolution branch atomically
  IF v_resolution = 'DISPUTE' THEN
    v_next_recon := 'DISPUTED';
    v_next_shortage_khr := v_ship.shortage_amount_khr;
    v_next_outstanding_usd := v_open_outstanding_usd;
    v_resolved_khr := 0;
    v_resolved_usd := 0;
    v_next_notes := CASE
      WHEN NULLIF(TRIM(COALESCE(v_ship.notes, '')), '') IS NULL
        THEN '[DISPUTE ' || v_resolution_date::TEXT || '] ' || v_note
      ELSE v_ship.notes || E'\n[DISPUTE ' || v_resolution_date::TEXT || '] ' || v_note
    END;

    PERFORM set_config('app.courier_variance_resolve', 'on', true);
    UPDATE public.courier_shipments
    SET reconciliation_status = 'DISPUTED',
        variance_reason = COALESCE(NULLIF(TRIM(COALESCE(variance_reason, '')), ''), 'DISPUTE'),
        notes = v_next_notes,
        updated_at = NOW()
    WHERE id = v_ship.id
    RETURNING * INTO v_updated_ship;
    PERFORM set_config('app.courier_variance_resolve', 'off', true);

  ELSIF v_resolution = 'RECEIVED_LATER' THEN
    IF p_payment_method_id IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: paymentMethodId is required when resolution is RECEIVED_LATER';
    END IF;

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

    IF v_open_outstanding_usd <= 0.005 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Linked invoice % has no remaining outstanding balance to collect; use WRITE_OFF or DISPUTE instead',
        v_sale.invoice_number;
    END IF;

    IF p_received_amount_khr IS NOT NULL THEN
      IF p_received_amount_khr <= 0 THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: receivedAmountKhr must be strictly positive';
      END IF;

      v_requested_usd := ROUND(p_received_amount_khr / v_effective_fx, 4);
      IF v_requested_usd > (v_open_outstanding_usd + 0.01) THEN
        RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Received amount (% USD) exceeds remaining invoice balance (% USD)',
          v_requested_usd, v_open_outstanding_usd;
      END IF;

      v_alloc_usd := LEAST(v_open_outstanding_usd, v_requested_usd);
      IF v_alloc_usd <= 0.005 THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Received recovery amount is too small to record';
      END IF;
      v_resolved_khr := ROUND(p_received_amount_khr, 2);
    ELSE
      v_alloc_usd := v_open_outstanding_usd;
      v_resolved_khr := ROUND(v_alloc_usd * v_effective_fx, 0);
    END IF;

    v_tender_currency := CASE
      WHEN v_method.supports_usd = FALSE AND v_method.supports_khr = TRUE THEN 'KHR'::public.currency_code
      ELSE 'USD'::public.currency_code
    END;
    v_tender_original := CASE
      WHEN v_tender_currency = 'KHR' THEN COALESCE(NULLIF(ROUND(COALESCE(p_received_amount_khr, 0), 0), 0), ROUND(v_alloc_usd * v_effective_fx, 0))
      ELSE v_alloc_usd
    END;

    v_payment_number := public.generate_next_document_number(
      'CUSTOMER_PAYMENT'::public.document_type_code,
      EXTRACT(YEAR FROM v_resolution_date)::INTEGER
    );

    v_payment_id := public.create_unified_payment_atomic(
      v_payment_number,
      v_idempotency_key || ':pay',
      'INBOUND'::public.payment_direction,
      'CUSTOMER_RECEIPT'::public.payment_scope,
      v_sale.customer_id,
      NULL,
      p_cash_session_id,
      v_resolution_date,
      v_tender_currency,
      v_effective_fx,
      'Courier variance recovery (' || v_ship.awb_number || '): ' || v_note,
      jsonb_build_array(
        jsonb_build_object(
          'paymentMethodId', v_method.id,
          'currencyCode', v_tender_currency,
          'amountOriginal', v_tender_original,
          'amountUsd', v_alloc_usd,
          'referenceNo', v_ship.awb_number,
          'notes', v_note
        )
      ),
      jsonb_build_array(
        jsonb_build_object(
          'saleId', v_sale.id,
          'allocatedUsd', v_alloc_usd
        )
      ),
      p_actor_user_id
    );

    IF v_payment_id IS NULL THEN
      RAISE EXCEPTION 'INTERNAL_ERROR: Failed to record courier variance recovery payment';
    END IF;

    SELECT * INTO v_sale FROM public.sales WHERE id = v_sale.id;
    v_next_outstanding_usd := ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)), 4);
    v_resolved_usd := v_alloc_usd;

    IF v_next_outstanding_usd <= 0.005 THEN
      v_next_recon := 'SETTLED';
      v_next_shortage_khr := 0;
    ELSE
      v_next_recon := 'VARIANCE_FLAGGED';
      v_next_shortage_khr := GREATEST(0, ROUND(v_next_outstanding_usd * v_effective_fx, 0));
    END IF;

    v_next_notes := CASE
      WHEN NULLIF(TRIM(COALESCE(v_ship.notes, '')), '') IS NULL
        THEN '[RECEIVED_LATER ' || v_resolution_date::TEXT || '] ' || v_note
      ELSE v_ship.notes || E'\n[RECEIVED_LATER ' || v_resolution_date::TEXT || '] ' || v_note
    END;

    PERFORM set_config('app.courier_variance_resolve', 'on', true);
    IF v_next_recon = 'SETTLED' THEN
      PERFORM set_config('app.courier_settle', 'on', true);
    END IF;

    UPDATE public.courier_shipments
    SET reconciliation_status = v_next_recon,
        shortage_amount_khr = v_next_shortage_khr,
        payout_date = COALESCE(payout_date, v_resolution_date),
        notes = v_next_notes,
        updated_at = NOW()
    WHERE id = v_ship.id
    RETURNING * INTO v_updated_ship;

    PERFORM set_config('app.courier_settle', 'off', true);
    PERFORM set_config('app.courier_variance_resolve', 'off', true);

  ELSIF v_resolution = 'WRITE_OFF' THEN
    v_resolved_usd := v_open_outstanding_usd;
    v_resolved_khr := CASE
      WHEN v_open_shortage_khr > 0 THEN v_open_shortage_khr
      ELSE ROUND(v_resolved_usd * v_effective_fx, 0)
    END;

    IF v_resolved_usd > 0.005 THEN
      SELECT COUNT(DISTINCT code) INTO v_active_account_count
      FROM public.ledger_accounts
      WHERE code IN ('6030', '1100')
        AND is_active = TRUE;

      IF v_active_account_count < 2 THEN
        RAISE EXCEPTION 'CONFIG_MISSING: Active ledger accounts 6030 and 1100 are required for courier variance write-off journal entry';
      END IF;

      -- Option A: DR 6030 Shipping & Delivery Expense / CR 1100 Accounts Receivable
      v_journal_id := public.post_balanced_journal_entry(
        'SHIPPING_COST'::public.journal_source_type,
        'COURIER_VARIANCE_WRITEOFF:' || v_ship.id::TEXT,
        v_resolution_date,
        v_ship.awb_number,
        'Courier variance write-off (' || v_ship.awb_number || ' / ' || v_sale.invoice_number || '): ' || v_note,
        'USD'::public.currency_code,
        v_effective_fx,
        jsonb_build_array(
          jsonb_build_object(
            'accountCode', '6030',
            'debitUsd', v_resolved_usd,
            'creditUsd', 0,
            'originalCurrency', 'USD',
            'originalAmount', v_resolved_usd,
            'memo', 'Courier shortage write-off (' || v_ship.awb_number || ')'
          ),
          jsonb_build_object(
            'accountCode', '1100',
            'debitUsd', 0,
            'creditUsd', v_resolved_usd,
            'originalCurrency', 'USD',
            'originalAmount', v_resolved_usd,
            'memo', 'Clear unrecovered COD receivable (' || v_sale.invoice_number || ')'
          )
        ),
        p_actor_user_id,
        jsonb_build_object('saleId', v_sale.id::TEXT)
      );

      IF v_journal_id IS NULL THEN
        RAISE EXCEPTION 'INTERNAL_ERROR: Courier variance write-off journal entry failed to post';
      END IF;

      UPDATE public.sales
      SET outstanding_usd = 0,
          status = 'COMPLETED'::public.sale_status,
          delivery_status = 'COLLECTED'::public.cod_delivery_status,
          amount_collected_at = COALESCE(amount_collected_at, NOW()),
          notes = CASE
            WHEN NULLIF(TRIM(COALESCE(notes, '')), '') IS NULL
              THEN '[VARIANCE_WRITEOFF ' || v_resolution_date::TEXT || '] ' || v_note
            ELSE notes || E'\n[VARIANCE_WRITEOFF ' || v_resolution_date::TEXT || '] ' || v_note
          END,
          updated_at = NOW()
      WHERE id = v_sale.id;

      IF v_sale.customer_id IS NOT NULL THEN
        SELECT * INTO v_customer
        FROM public.customers
        WHERE id = v_sale.customer_id
        FOR UPDATE;

        IF FOUND THEN
          UPDATE public.customers
          SET outstanding_balance_usd = GREATEST(0, ROUND(outstanding_balance_usd - v_resolved_usd, 4)),
              updated_at = NOW()
          WHERE id = v_sale.customer_id;

          INSERT INTO public.customer_ledger_entries (
            customer_id, entry_type, reference_type, reference_id, reference_number,
            amount_usd, currency_code, fx_rate_snapshot, notes, created_by
          ) VALUES (
            v_sale.customer_id,
            'MANUAL_ADJUSTMENT',
            'COURIER_VARIANCE_WRITEOFF',
            v_ship.id,
            v_ship.awb_number,
            -v_resolved_usd,
            v_sale.currency_code,
            v_effective_fx,
            'Courier variance write-off for ' || v_sale.invoice_number || ' (' || v_ship.awb_number || '): ' || v_note,
            p_actor_user_id
          );
        END IF;
      END IF;
    ELSE
      UPDATE public.sales
      SET outstanding_usd = 0,
          status = 'COMPLETED'::public.sale_status,
          delivery_status = 'COLLECTED'::public.cod_delivery_status,
          amount_collected_at = COALESCE(amount_collected_at, NOW()),
          updated_at = NOW()
      WHERE id = v_sale.id;
    END IF;

    v_next_outstanding_usd := 0;
    v_next_shortage_khr := 0;
    v_next_recon := 'SETTLED';
    v_next_notes := CASE
      WHEN NULLIF(TRIM(COALESCE(v_ship.notes, '')), '') IS NULL
        THEN '[WRITE_OFF ' || v_resolution_date::TEXT || '] ' || v_note
      ELSE v_ship.notes || E'\n[WRITE_OFF ' || v_resolution_date::TEXT || '] ' || v_note
    END;

    PERFORM set_config('app.courier_variance_resolve', 'on', true);
    PERFORM set_config('app.courier_settle', 'on', true);

    UPDATE public.courier_shipments
    SET reconciliation_status = 'SETTLED',
        shortage_amount_khr = 0,
        notes = v_next_notes,
        updated_at = NOW()
    WHERE id = v_ship.id
    RETURNING * INTO v_updated_ship;

    PERFORM set_config('app.courier_settle', 'off', true);
    PERFORM set_config('app.courier_variance_resolve', 'off', true);
  END IF;

  -- 7. Record immutable resolution row & atomic audit log
  INSERT INTO public.courier_variance_resolutions (
    idempotency_key,
    shipment_id,
    sale_id,
    resolution,
    note,
    resolution_date,
    fx_rate_snapshot,
    resolved_amount_khr,
    resolved_amount_usd,
    remaining_shortage_khr,
    remaining_outstanding_usd,
    previous_reconciliation_status,
    resulting_reconciliation_status,
    payment_method_id,
    cash_session_id,
    payment_id,
    journal_entry_id,
    resolved_by
  ) VALUES (
    v_idempotency_key,
    v_ship.id,
    v_sale.id,
    v_resolution,
    v_note,
    v_resolution_date,
    v_effective_fx,
    v_resolved_khr,
    v_resolved_usd,
    v_next_shortage_khr,
    v_next_outstanding_usd,
    v_ship.reconciliation_status,
    v_next_recon,
    p_payment_method_id,
    p_cash_session_id,
    v_payment_id,
    v_journal_id,
    p_actor_user_id
  )
  RETURNING * INTO v_res_row;

  SELECT * INTO v_sale FROM public.sales WHERE id = v_sale.id;
  v_after_snapshot := jsonb_build_object(
    'reconciliationStatus', v_updated_ship.reconciliation_status::TEXT,
    'shortageAmountKhr', v_updated_ship.shortage_amount_khr,
    'payoutBatchId', v_updated_ship.payout_batch_id,
    'saleId', v_sale.id,
    'saleStatus', v_sale.status::TEXT,
    'saleOutstandingUsd', ROUND(GREATEST(0, COALESCE(v_sale.outstanding_usd, 0)), 4),
    'resolution', v_resolution,
    'resolvedAmountKhr', v_resolved_khr,
    'resolvedAmountUsd', v_resolved_usd,
    'paymentId', v_payment_id,
    'journalEntryId', v_journal_id
  );

  INSERT INTO public.audit_logs (
    actor_user_id,
    action,
    module,
    record_id,
    before_value,
    after_value,
    metadata
  ) VALUES (
    p_actor_user_id,
    'APPROVE',
    'sales',
    v_ship.id::TEXT,
    v_before_snapshot,
    v_after_snapshot,
    jsonb_build_object(
      'event', 'COURIER_VARIANCE_RESOLVED',
      'resolution', v_resolution,
      'resolutionId', v_res_row.id,
      'idempotencyKey', v_idempotency_key,
      'awbNumber', v_ship.awb_number,
      'invoiceNumber', v_sale.invoice_number,
      'paymentId', v_payment_id,
      'journalEntryId', v_journal_id,
      'note', v_note
    )
  );

  RETURN jsonb_build_object(
    'idempotentReplay', FALSE,
    'resolutionRecord', to_jsonb(v_res_row),
    'shipmentId', v_updated_ship.id,
    'reconciliationStatus', v_updated_ship.reconciliation_status::TEXT,
    'shortageAmountKhr', v_updated_ship.shortage_amount_khr,
    'paymentId', v_payment_id,
    'journalEntryId', v_journal_id,
    'remainingOutstandingUsd', v_next_outstanding_usd,
    'remainingShortageKhr', v_next_shortage_khr
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_courier_variance_atomic(
  UUID, TEXT, TEXT, UUID, TEXT, UUID, UUID, DATE, NUMERIC, BOOLEAN
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.resolve_courier_variance_atomic(
  UUID, TEXT, TEXT, UUID, TEXT, UUID, UUID, DATE, NUMERIC, BOOLEAN
) TO service_role;

COMMIT;
