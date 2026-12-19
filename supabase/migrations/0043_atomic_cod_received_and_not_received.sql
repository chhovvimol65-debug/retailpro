-- ============================================================================
-- Migration 0043: Atomic COD Recipient Received & Not Received RPCs
-- Purpose:
--   1. Create public.mark_cod_received_atomic(...) (`SECURITY DEFINER`,
--      `SET search_path = public, pg_temp`) so confirming "Recipient received"
--      locks the COD sale and active shipment FOR UPDATE, verifies sale &
--      approved/linked waybill state (or audited override reason), books full
--      balance via COD_VIA_COURIER with NULL cash session (calling
--      public.create_unified_payment_atomic inside the same transaction),
--      stamps received_at / received_by / received_note (+ payout_date when
--      unbatched & non-SETTLED), and writes audit_logs atomically.
--   2. Create public.mark_cod_not_received_atomic(...) (`SECURITY DEFINER`,
--      `SET search_path = public, pg_temp`) wrapping RETURN_PENDING return
--      creation + sales status/failed_at/notes update + audit_logs in ONE
--      transaction under FOR UPDATE locking.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.mark_cod_received_atomic(
  p_sale_id UUID,
  p_idempotency_key TEXT,
  p_payment_date DATE DEFAULT CURRENT_DATE,
  p_notes TEXT DEFAULT NULL,
  p_actor_user_id UUID DEFAULT NULL,
  p_override_no_waybill_reason TEXT DEFAULT NULL,
  p_fx_rate_snapshot NUMERIC DEFAULT NULL
)
RETURNS TABLE(
  payment_id UUID,
  payment_number TEXT,
  received_at TIMESTAMPTZ,
  received_by UUID,
  received_note TEXT,
  awb_number TEXT,
  idempotent_replay BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_idemp_key TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
  v_override_reason TEXT := NULLIF(TRIM(COALESCE(p_override_no_waybill_reason, '')), '');
  v_received_note TEXT := NULLIF(TRIM(COALESCE(p_notes, '')), '');
  v_sale public.sales%ROWTYPE;
  v_shipment public.courier_shipments%ROWTYPE;
  v_has_active_shipment BOOLEAN := FALSE;
  v_has_approved_waybill BOOLEAN := FALSE;
  v_existing_payment public.payments%ROWTYPE;
  v_method public.payment_methods%ROWTYPE;
  v_require_waybill BOOLEAN := TRUE;
  v_settings_fx NUMERIC(14, 2) := 4100;
  v_effective_fx NUMERIC(14, 2);
  v_pay_date DATE := COALESCE(p_payment_date, CURRENT_DATE);
  v_remaining_usd NUMERIC(14, 4);
  v_payment_number TEXT;
  v_payment_id UUID;
  v_note_text TEXT;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF p_sale_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Sale ID is required';
  END IF;

  IF v_idemp_key IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Idempotency key is required';
  END IF;

  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Actor user ID is required';
  END IF;

  -- Lock parent sale row first, then active non-REJECTED shipment rows deterministically
  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Sale invoice not found';
  END IF;

  SELECT cs.* INTO v_shipment
  FROM public.courier_shipments cs
  WHERE cs.sale_id = p_sale_id
    AND cs.review_status <> 'REJECTED'
  ORDER BY cs.created_at DESC
  LIMIT 1
  FOR UPDATE;

  v_has_active_shipment := FOUND;

  -- Idempotency check 1: matching payment idempotency key
  SELECT p.* INTO v_existing_payment
  FROM public.payments p
  WHERE p.idempotency_key = v_idemp_key;

  IF FOUND THEN
    IF EXISTS (
      SELECT 1
      FROM public.payment_allocations pa
      WHERE pa.payment_id = v_existing_payment.id
        AND pa.sale_id IS DISTINCT FROM p_sale_id
    ) THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Idempotency key is already linked to a different sale';
    END IF;

    payment_id := v_existing_payment.id;
    payment_number := v_existing_payment.payment_number;
    received_at := CASE WHEN v_has_active_shipment THEN v_shipment.received_at ELSE NULL END;
    received_by := CASE WHEN v_has_active_shipment THEN v_shipment.received_by ELSE NULL END;
    received_note := CASE WHEN v_has_active_shipment THEN v_shipment.received_note ELSE NULL END;
    awb_number := CASE WHEN v_has_active_shipment THEN v_shipment.awb_number ELSE NULL END;
    idempotent_replay := TRUE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Cannot confirm Recipient Received on a voided or void-pending invoice';
  END IF;

  IF v_sale.delivery_status IN ('FAILED', 'RETURNED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Cannot confirm Recipient Received when parcel is FAILED or RETURNED';
  END IF;

  -- Idempotency check 2: concurrent second request arriving with a different key after settlement
  IF v_sale.status = 'COMPLETED'
     AND v_sale.delivery_status = 'COLLECTED'
     AND COALESCE(v_sale.outstanding_usd, 0) <= 0.001 THEN
    SELECT p.* INTO v_existing_payment
    FROM public.payment_allocations pa
    JOIN public.payments p ON p.id = pa.payment_id
    WHERE pa.sale_id = p_sale_id
      AND p.status = 'POSTED'
    ORDER BY p.created_at DESC
    LIMIT 1;

    payment_id := v_existing_payment.id;
    payment_number := v_existing_payment.payment_number;
    received_at := CASE WHEN v_has_active_shipment THEN v_shipment.received_at ELSE NULL END;
    received_by := CASE WHEN v_has_active_shipment THEN v_shipment.received_by ELSE NULL END;
    received_note := CASE WHEN v_has_active_shipment THEN v_shipment.received_note ELSE NULL END;
    awb_number := CASE WHEN v_has_active_shipment THEN v_shipment.awb_number ELSE NULL END;
    idempotent_replay := TRUE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_sale.status <> 'COD' OR COALESCE(v_sale.outstanding_usd, 0) <= 0.001 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only open COD orders with a remaining balance can be confirmed as Recipient Received';
  END IF;

  -- Read configured waybill enforcement & default FX rate
  SELECT
    COALESCE(ss.cod_require_waybill_before_dispatch, TRUE),
    COALESCE(ss.fx_rate_usd_to_khr, 4100)
  INTO v_require_waybill, v_settings_fx
  FROM public.system_settings ss
  WHERE ss.id = 1;

  v_has_approved_waybill := (
    v_has_active_shipment
    AND v_shipment.review_status IN ('APPROVED', 'LINKED')
  );

  IF NOT v_has_approved_waybill THEN
    IF v_has_active_shipment AND v_override_reason IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Active courier waybill (%) requires review approval (APPROVED/LINKED) before confirming Recipient Received unless an override reason is provided',
        v_shipment.awb_number;
    ELSIF NOT v_has_active_shipment AND COALESCE(v_require_waybill, TRUE) AND v_override_reason IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: This COD order has no active waybill yet; attach/approve a waybill first or provide an override reason';
    END IF;
  END IF;

  SELECT * INTO v_method
  FROM public.payment_methods
  WHERE code = 'COD_VIA_COURIER'
    AND is_active = TRUE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONFIG_MISSING: Payment method COD_VIA_COURIER is missing or inactive';
  END IF;

  v_remaining_usd := ROUND(v_sale.outstanding_usd, 4);
  v_effective_fx := COALESCE(NULLIF(p_fx_rate_snapshot, 0), v_settings_fx, v_sale.fx_rate_snapshot, 4100);
  v_note_text := COALESCE(v_received_note, 'Recipient received COD via courier for ' || v_sale.invoice_number);

  IF NOT v_has_approved_waybill AND v_override_reason IS NOT NULL THEN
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
      'UPDATE',
      'sales',
      p_sale_id::TEXT,
      jsonb_build_object(
        'delivery_status', v_sale.delivery_status,
        'hasActiveWaybill', v_has_active_shipment,
        'waybillReviewStatus', CASE WHEN v_has_active_shipment THEN v_shipment.review_status::TEXT ELSE NULL END
      ),
      jsonb_build_object(
        'targetDeliveryStatus', 'COLLECTED',
        'overrideReason', v_override_reason
      ),
      jsonb_build_object('event', 'COD_DISPATCH_NO_WAYBILL_OVERRIDE')
    );
  END IF;

  v_payment_number := public.generate_next_document_number('CUSTOMER_PAYMENT');

  v_payment_id := public.create_unified_payment_atomic(
    v_payment_number,
    v_idemp_key,
    'INBOUND'::public.payment_direction,
    'CUSTOMER_RECEIPT'::public.payment_scope,
    v_sale.customer_id,
    NULL,
    NULL,
    v_pay_date,
    'USD'::public.currency_code,
    v_effective_fx,
    v_note_text,
    jsonb_build_array(
      jsonb_build_object(
        'paymentMethodId', v_method.id,
        'currencyCode', 'USD',
        'amountOriginal', v_remaining_usd,
        'amountUsd', v_remaining_usd,
        'referenceNo', CASE WHEN v_has_active_shipment THEN COALESCE(v_shipment.awb_number, '') ELSE '' END,
        'notes', v_note_text
      )
    ),
    jsonb_build_array(
      jsonb_build_object(
        'saleId', v_sale.id,
        'allocatedUsd', v_remaining_usd
      )
    ),
    p_actor_user_id
  );

  IF v_has_active_shipment THEN
    UPDATE public.courier_shipments cs
    SET received_at = v_now,
        received_by = p_actor_user_id,
        received_note = v_received_note,
        payout_date = CASE
          WHEN cs.reconciliation_status <> 'SETTLED'
           AND cs.payout_batch_id IS NULL
           AND cs.payout_date IS NULL
            THEN v_pay_date
          ELSE cs.payout_date
        END,
        updated_at = v_now
    WHERE cs.sale_id = p_sale_id
      AND cs.review_status <> 'REJECTED';
  END IF;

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
    'PAYMENT',
    'sales',
    p_sale_id::TEXT,
    jsonb_build_object(
      'status', v_sale.status,
      'delivery_status', v_sale.delivery_status,
      'outstanding_usd', v_remaining_usd
    ),
    jsonb_build_object(
      'paymentId', v_payment_id,
      'paymentNumber', v_payment_number,
      'paymentMethodCode', 'COD_VIA_COURIER',
      'collectedUsd', v_remaining_usd,
      'cashSessionId', NULL,
      'awbNumber', CASE WHEN v_has_active_shipment THEN v_shipment.awb_number ELSE NULL END,
      'receivedAt', CASE WHEN v_has_active_shipment THEN v_now ELSE NULL END,
      'receivedBy', CASE WHEN v_has_active_shipment THEN p_actor_user_id ELSE NULL END,
      'receivedNote', CASE WHEN v_has_active_shipment THEN v_received_note ELSE NULL END,
      'status', 'COMPLETED',
      'delivery_status', 'COLLECTED'
    ),
    jsonb_build_object('event', 'COD_RECIPIENT_RECEIVED')
  );

  payment_id := v_payment_id;
  payment_number := v_payment_number;
  received_at := CASE WHEN v_has_active_shipment THEN v_now ELSE NULL END;
  received_by := CASE WHEN v_has_active_shipment THEN p_actor_user_id ELSE NULL END;
  received_note := CASE WHEN v_has_active_shipment THEN v_received_note ELSE NULL END;
  awb_number := CASE WHEN v_has_active_shipment THEN v_shipment.awb_number ELSE NULL END;
  idempotent_replay := FALSE;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_cod_received_atomic(
  UUID, TEXT, DATE, TEXT, UUID, TEXT, NUMERIC
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mark_cod_received_atomic(
  UUID, TEXT, DATE, TEXT, UUID, TEXT, NUMERIC
) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Atomic COD Not Received / Returned RPC
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_cod_not_received_atomic(
  p_sale_id UUID,
  p_outcome TEXT,
  p_reason TEXT DEFAULT NULL,
  p_fx_rate_snapshot NUMERIC DEFAULT NULL,
  p_items JSONB DEFAULT NULL,
  p_actor_user_id UUID DEFAULT NULL
)
RETURNS TABLE(
  sale_id UUID,
  outcome TEXT,
  auto_restock_return_id UUID,
  inspection_status TEXT,
  idempotent_replay BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_outcome TEXT := UPPER(TRIM(COALESCE(p_outcome, '')));
  v_reason TEXT := NULLIF(TRIM(COALESCE(p_reason, '')), '');
  v_sale public.sales%ROWTYPE;
  v_existing_return_id UUID := NULL;
  v_existing_inspection TEXT := NULL;
  v_return_id UUID := NULL;
  v_inspection TEXT := NULL;
  v_now TIMESTAMPTZ := NOW();
  v_fx NUMERIC(14, 2);
BEGIN
  IF p_sale_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Sale ID is required';
  END IF;

  IF v_outcome NOT IN ('FAILED', 'RETURNED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Outcome must be FAILED or RETURNED';
  END IF;

  IF p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Actor user ID is required';
  END IF;

  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Sale invoice not found';
  END IF;

  IF v_sale.delivery_status::TEXT = v_outcome THEN
    IF v_outcome = 'RETURNED' THEN
      SELECT sr.id, sr.inspection_status
      INTO v_existing_return_id, v_existing_inspection
      FROM public.sales_returns sr
      WHERE sr.sale_id = p_sale_id
      ORDER BY sr.created_at DESC
      LIMIT 1;
      v_existing_inspection := COALESCE(v_existing_inspection, 'PENDING_INSPECTION');
    END IF;

    sale_id := p_sale_id;
    outcome := v_outcome;
    auto_restock_return_id := v_existing_return_id;
    inspection_status := v_existing_inspection;
    idempotent_replay := TRUE;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_sale.status <> 'COD'
     OR v_sale.delivery_status IS NULL
     OR v_sale.delivery_status IN ('COLLECTED', 'RETURNED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: This COD parcel cannot be marked Not Received / Returned in its current state';
  END IF;

  IF v_outcome = 'RETURNED'
     AND p_items IS NOT NULL
     AND jsonb_typeof(p_items) = 'array'
     AND jsonb_array_length(p_items) > 0 THEN
    IF COALESCE(v_sale.paid_usd, 0) > 0.001 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: This COD order already has recorded payments. Use Sales Return (with cash session) or Void instead';
    END IF;

    SELECT COALESCE(NULLIF(p_fx_rate_snapshot, 0), ss.fx_rate_usd_to_khr, v_sale.fx_rate_snapshot, 4100)
    INTO v_fx
    FROM public.system_settings ss
    WHERE ss.id = 1;

    v_return_id := public.create_cod_pending_return_atomic(
      NULL,
      p_sale_id,
      COALESCE(v_reason, 'COD delivery not received — returned pending inspection'),
      v_fx,
      p_items,
      p_actor_user_id
    );
    v_inspection := 'PENDING_INSPECTION';
  END IF;

  UPDATE public.sales s
  SET delivery_status = v_outcome::public.cod_delivery_status,
      failed_at = CASE
        WHEN v_outcome = 'FAILED' THEN COALESCE(s.failed_at, v_now)
        ELSE s.failed_at
      END,
      notes = COALESCE(v_reason, s.notes),
      updated_at = v_now
  WHERE s.id = p_sale_id;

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
    'UPDATE',
    'sales',
    p_sale_id::TEXT,
    jsonb_build_object(
      'status', v_sale.status,
      'delivery_status', v_sale.delivery_status,
      'outstanding_usd', v_sale.outstanding_usd
    ),
    jsonb_build_object(
      'outcome', v_outcome,
      'reason', v_reason,
      'autoRestockReturnId', v_return_id,
      'inspectionStatus', v_inspection
    ),
    jsonb_build_object('event', 'COD_NOT_RECEIVED')
  );

  sale_id := p_sale_id;
  outcome := v_outcome;
  auto_restock_return_id := v_return_id;
  inspection_status := v_inspection;
  idempotent_replay := FALSE;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mark_cod_not_received_atomic(
  UUID, TEXT, TEXT, NUMERIC, JSONB, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.mark_cod_not_received_atomic(
  UUID, TEXT, TEXT, NUMERIC, JSONB, UUID
) TO service_role;

COMMIT;
