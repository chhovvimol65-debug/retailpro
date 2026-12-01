-- ============================================================================
-- RetailPro Security Hardening Phase 3 (Points 7 & 10)
-- Additive & idempotent migration:
--   1. Create `public.rate_limit_buckets` + atomic RPCs (`check_rate_limit_atomic`,
--      `clear_rate_limit_bucket`) for distributed rate limiting & per-username
--      brute-force lockout across serverless instances (Point 7).
--   2. Update `confirm_pos_checkout` to lock `product_variants` in deterministic
--      UUID order (`ORDER BY variantId, locationId`) to prevent checkout
--      deadlocks under concurrent POS traffic (Point 10), preserving all Point 6
--      cash-session ownership rules from 0009.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Distributed Rate-Limit & Username Lockout Buckets (Point 7)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
  bucket_key TEXT PRIMARY KEY,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  window_expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_expires
  ON public.rate_limit_buckets(window_expires_at);

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.check_rate_limit_atomic(
  p_bucket_key TEXT,
  p_window_ms BIGINT,
  p_max_requests INTEGER
)
RETURNS TABLE (
  allowed BOOLEAN,
  current_count INTEGER,
  retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_window INTERVAL;
  v_next_expires TIMESTAMPTZ;
  v_count INTEGER;
  v_expires TIMESTAMPTZ;
  v_retry INTEGER;
BEGIN
  IF p_bucket_key IS NULL OR LENGTH(TRIM(p_bucket_key)) = 0 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: bucket_key is required';
  END IF;

  v_window := (GREATEST(1000, COALESCE(p_window_ms, 60000))::NUMERIC / 1000.0) * INTERVAL '1 second';
  v_next_expires := v_now + v_window;

  INSERT INTO public.rate_limit_buckets (bucket_key, attempt_count, window_expires_at, updated_at)
  VALUES (p_bucket_key, 1, v_next_expires, v_now)
  ON CONFLICT (bucket_key) DO UPDATE
  SET
    attempt_count = CASE
      WHEN public.rate_limit_buckets.window_expires_at <= v_now THEN 1
      ELSE public.rate_limit_buckets.attempt_count + 1
    END,
    window_expires_at = CASE
      WHEN public.rate_limit_buckets.window_expires_at <= v_now THEN v_next_expires
      ELSE public.rate_limit_buckets.window_expires_at
    END,
    updated_at = v_now
  RETURNING public.rate_limit_buckets.attempt_count, public.rate_limit_buckets.window_expires_at
  INTO v_count, v_expires;

  -- Opportunistic amortized cleanup of expired buckets (~2% of calls)
  IF MOD(ABS(hashtext(p_bucket_key)), 50) = 0 THEN
    DELETE FROM public.rate_limit_buckets
    WHERE window_expires_at < v_now - INTERVAL '1 hour';
  END IF;

  v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_expires - v_now)))::INTEGER);

  RETURN QUERY
  SELECT
    (v_count <= GREATEST(1, COALESCE(p_max_requests, 1))) AS allowed,
    v_count AS current_count,
    v_retry AS retry_after_seconds;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_rate_limit_status(
  p_bucket_key TEXT
)
RETURNS TABLE (
  current_count INTEGER,
  retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := clock_timestamp();
  v_row public.rate_limit_buckets%ROWTYPE;
BEGIN
  IF p_bucket_key IS NULL OR LENGTH(TRIM(p_bucket_key)) = 0 THEN
    RETURN QUERY SELECT 0::INTEGER, 0::INTEGER;
    RETURN;
  END IF;

  SELECT * INTO v_row
  FROM public.rate_limit_buckets
  WHERE bucket_key = p_bucket_key;

  IF NOT FOUND OR v_row.window_expires_at <= v_now THEN
    RETURN QUERY SELECT 0::INTEGER, 0::INTEGER;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    v_row.attempt_count,
    GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.window_expires_at - v_now)))::INTEGER);
END;
$$;

CREATE OR REPLACE FUNCTION public.clear_rate_limit_bucket(
  p_bucket_key TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_bucket_key IS NOT NULL AND LENGTH(TRIM(p_bucket_key)) > 0 THEN
    DELETE FROM public.rate_limit_buckets
    WHERE bucket_key = p_bucket_key;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_rate_limit_atomic(TEXT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit_atomic(TEXT, BIGINT, INTEGER) TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_rate_limit_status(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_rate_limit_status(TEXT) TO service_role;

REVOKE EXECUTE ON FUNCTION public.clear_rate_limit_bucket(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_rate_limit_bucket(TEXT) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Deterministic Locking Order in confirm_pos_checkout (Point 10 Deadlock Fix)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_pos_checkout(
  p_invoice_number TEXT,
  p_idempotency_key TEXT,
  p_warehouse_id UUID,
  p_cash_session_id UUID,
  p_customer_id UUID,
  p_price_type public.pos_price_type,
  p_currency_code public.currency_code,
  p_fx_rate_snapshot NUMERIC,
  p_discount_type public.pos_discount_type,
  p_discount_value NUMERIC,
  p_discount_usd NUMERIC,
  p_subtotal_usd NUMERIC,
  p_total_usd NUMERIC,
  p_total_khr NUMERIC,
  p_notes TEXT,
  p_seller_id UUID,
  p_seller_name TEXT,
  p_items JSONB,
  p_payments JSONB
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_sale_id UUID;
  v_invoice_number TEXT;
  v_customer public.customers%ROWTYPE;
  v_session public.cash_sessions%ROWTYPE;
  v_sale_id UUID;
  v_paid_usd NUMERIC(14, 4) := 0;
  v_outstanding_usd NUMERIC(14, 4) := 0;
  v_sale_status public.sale_status := 'COMPLETED';
  v_item JSONB;
  v_variant public.product_variants%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_qty INTEGER;
  v_loc_id UUID;
  v_unit_price_usd NUMERIC(14, 4);
  v_unit_price_khr NUMERIC(16, 2);
  v_line_total_usd NUMERIC(14, 4);
  v_line_total_khr NUMERIC(16, 2);
  v_payment JSONB;
  v_pay_amount_orig NUMERIC(16, 4);
  v_pay_amount_usd NUMERIC(14, 4);
  v_pay_currency public.currency_code;
  v_pay_method TEXT;
  v_pay_seq TEXT;
  v_pay_idx INTEGER := 0;
  v_has_cash BOOLEAN := FALSE;
  v_cash_in_usd NUMERIC(14, 4) := 0;
  v_cash_in_khr NUMERIC(16, 2) := 0;
  v_cust_name TEXT := 'Walk-in Customer';
  v_cust_phone TEXT := NULL;
  v_cust_addr TEXT := NULL;
BEGIN
  -- 1. Idempotency protection
  SELECT id INTO v_existing_sale_id
  FROM public.sales
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing_sale_id;
  END IF;

  -- 2. Sum incoming payments and detect CASH tenders
  FOR v_payment IN SELECT * FROM jsonb_array_elements(COALESCE(p_payments, '[]'::jsonb))
  LOOP
    v_pay_amount_usd := ROUND(COALESCE((v_payment->>'amountUsd')::NUMERIC, 0), 4);
    IF v_pay_amount_usd <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Payment amount must be positive';
    END IF;
    v_pay_method := COALESCE(NULLIF(TRIM(v_payment->>'paymentMethod'), ''), 'CASH');
    IF v_pay_method = 'CASH' THEN
      v_has_cash := TRUE;
    END IF;
    v_paid_usd := ROUND(v_paid_usd + v_pay_amount_usd, 4);
  END LOOP;

  -- 3. Validate cash session requirement & ownership
  IF v_has_cash AND p_cash_session_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Open cash session is required for CASH payment';
  END IF;

  IF p_cash_session_id IS NOT NULL THEN
    SELECT * INTO v_session
    FROM public.cash_sessions
    WHERE id = p_cash_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.status <> 'OPEN' THEN
      RAISE EXCEPTION 'CASH_SESSION_CLOSED: Selected cash session is not open';
    END IF;

    IF v_session.opened_by IS DISTINCT FROM p_seller_id THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: Selected cash session belongs to another user';
    END IF;
  END IF;

  IF v_paid_usd > p_total_usd + 0.01 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Total payments exceed invoice total';
  END IF;

  v_outstanding_usd := GREATEST(0, ROUND(p_total_usd - v_paid_usd, 4));

  -- 4. Walk-in vs Registered Customer Credit Check
  IF p_customer_id IS NULL THEN
    IF v_outstanding_usd > 0.01 THEN
      RAISE EXCEPTION 'WALK_IN_CREDIT_FORBIDDEN: Walk-in customers must complete full immediate payment';
    END IF;
    v_outstanding_usd := 0;
  ELSE
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = p_customer_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_customer.is_active THEN
      RAISE EXCEPTION 'NOT_FOUND: Active registered customer not found';
    END IF;

    IF v_outstanding_usd > 0.001 THEN
      IF (v_customer.outstanding_balance_usd + v_outstanding_usd) > (v_customer.credit_limit_usd + 0.001) THEN
        RAISE EXCEPTION 'CREDIT_LIMIT_EXCEEDED: Outstanding (%) + New Debt (%) exceeds credit limit (%)',
          v_customer.outstanding_balance_usd, v_outstanding_usd, v_customer.credit_limit_usd;
      END IF;
    END IF;

    v_cust_name := v_customer.name_en;
    v_cust_phone := v_customer.phone;
    v_cust_addr := v_customer.address_en;
  END IF;

  IF v_outstanding_usd <= 0.001 THEN
    v_outstanding_usd := 0;
    v_sale_status := 'COMPLETED';
  ELSIF v_paid_usd > 0 THEN
    v_sale_status := 'PARTIAL_PAID';
  ELSE
    v_sale_status := 'UNPAID';
  END IF;

  -- Generate sequential invoice number only after pre-checks succeed
  v_invoice_number := COALESCE(
    NULLIF(TRIM(p_invoice_number), ''),
    public.generate_next_document_number('SALES_INVOICE')
  );

  -- 5. Insert Sale Header
  INSERT INTO public.sales (
    invoice_number, idempotency_key, warehouse_id, cash_session_id,
    customer_id, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot,
    price_type, currency_code, fx_rate_snapshot,
    subtotal_usd, discount_type, discount_value, discount_usd, total_usd, total_khr,
    paid_usd, outstanding_usd, status, notes, seller_id, seller_name_snapshot
  ) VALUES (
    v_invoice_number, p_idempotency_key, p_warehouse_id, p_cash_session_id,
    p_customer_id, v_cust_name, v_cust_phone, v_cust_addr,
    p_price_type, p_currency_code, p_fx_rate_snapshot,
    p_subtotal_usd, p_discount_type, p_discount_value, p_discount_usd, p_total_usd, p_total_khr,
    v_paid_usd, v_outstanding_usd, v_sale_status, NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    p_seller_id, p_seller_name
  ) RETURNING id INTO v_sale_id;

  -- 6. Process Sale Items & Deduct Stock Atomically in deterministic variantId order
  FOR v_item IN
    SELECT t.value
    FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) AS t(value)
    ORDER BY (t.value->>'variantId')::UUID ASC, COALESCE(t.value->>'locationId', '') ASC
  LOOP
    SELECT * INTO v_variant
    FROM public.product_variants
    WHERE id = (v_item->>'variantId')::UUID
    FOR UPDATE;

    IF NOT FOUND OR NOT v_variant.is_active THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Inactive or missing product variant';
    END IF;

    SELECT * INTO v_product
    FROM public.products
    WHERE id = v_variant.product_id;

    IF NOT FOUND OR NOT v_product.is_active THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Inactive product cannot be sold';
    END IF;

    v_qty := (v_item->>'quantityPcs')::INTEGER;
    v_loc_id := COALESCE((v_item->>'locationId')::UUID, v_variant.location_override_id, v_product.default_location_id);
    IF v_loc_id IS NULL THEN
      SELECT id INTO v_loc_id
      FROM public.inventory_balances
      WHERE variant_id = v_variant.id
        AND warehouse_id = p_warehouse_id
        AND stock_condition = 'AVAILABLE'
        AND quantity_pcs >= v_qty
      ORDER BY quantity_pcs DESC
      LIMIT 1;
    END IF;

    IF v_loc_id IS NULL THEN
      RAISE EXCEPTION 'STOCK_INSUFFICIENT: No location with available stock found for variant %', v_variant.sku;
    END IF;

    v_unit_price_usd := ROUND((v_item->>'unitPriceUsd')::NUMERIC, 4);
    v_unit_price_khr := ROUND((v_item->>'unitPriceKhr')::NUMERIC, 2);
    v_line_total_usd := ROUND(v_unit_price_usd * v_qty, 4);
    v_line_total_khr := ROUND(v_unit_price_khr * v_qty, 2);

    PERFORM public.apply_stock_movement(
      v_variant.id,
      p_warehouse_id,
      v_loc_id,
      'AVAILABLE',
      'SALE_OUT',
      -v_qty,
      v_variant.current_wac_usd,
      p_fx_rate_snapshot,
      'SALE_INVOICE',
      v_sale_id,
      v_invoice_number,
      NULL,
      jsonb_build_object('invoice_number', v_invoice_number, 'price_type', p_price_type),
      'POS Sale: ' || v_invoice_number,
      p_seller_id
    );

    INSERT INTO public.sale_items (
      sale_id, variant_id, location_id,
      sku_snapshot, product_name_en_snapshot, product_name_km_snapshot,
      quantity_pcs, price_type, unit_price_usd_snapshot, unit_price_khr_snapshot,
      cost_wac_usd_snapshot, line_total_usd, line_total_khr
    ) VALUES (
      v_sale_id, v_variant.id, v_loc_id,
      v_variant.sku, v_product.name_en, v_product.name_km,
      v_qty, p_price_type, v_unit_price_usd, v_unit_price_khr,
      v_variant.current_wac_usd, v_line_total_usd, v_line_total_khr
    );
  END LOOP;

  -- 7. Record Tender Payments & Update Cash Session Cash-In
  FOR v_payment IN SELECT * FROM jsonb_array_elements(COALESCE(p_payments, '[]'::jsonb))
  LOOP
    v_pay_idx := v_pay_idx + 1;
    v_pay_seq := v_invoice_number || '-PAY-' || v_pay_idx::TEXT;
    v_pay_currency := COALESCE((v_payment->>'currencyCode')::public.currency_code, 'USD');
    v_pay_method := COALESCE(NULLIF(TRIM(v_payment->>'paymentMethod'), ''), 'CASH');
    v_pay_amount_orig := ROUND((v_payment->>'amountOriginal')::NUMERIC, 4);
    v_pay_amount_usd := ROUND((v_payment->>'amountUsd')::NUMERIC, 4);

    INSERT INTO public.sale_payments (
      sale_id, payment_number, cash_session_id, payment_method,
      currency_code, fx_rate_snapshot, amount_original, amount_usd,
      reference_no, notes, received_by
    ) VALUES (
      v_sale_id, v_pay_seq, p_cash_session_id, v_pay_method,
      v_pay_currency, p_fx_rate_snapshot, v_pay_amount_orig, v_pay_amount_usd,
      NULLIF(TRIM(COALESCE(v_payment->>'referenceNo', '')), ''),
      NULLIF(TRIM(COALESCE(v_payment->>'notes', '')), ''),
      p_seller_id
    );

    IF v_pay_method = 'CASH' AND p_cash_session_id IS NOT NULL THEN
      IF v_pay_currency = 'KHR' THEN
        v_cash_in_khr := v_cash_in_khr + ROUND(v_pay_amount_orig, 2);
      ELSE
        v_cash_in_usd := v_cash_in_usd + v_pay_amount_orig;
      END IF;
    END IF;
  END LOOP;

  IF p_cash_session_id IS NOT NULL AND (v_cash_in_usd > 0 OR v_cash_in_khr > 0) THEN
    UPDATE public.cash_sessions
    SET cash_in_usd = cash_in_usd + v_cash_in_usd,
        cash_in_khr = cash_in_khr + v_cash_in_khr
    WHERE id = p_cash_session_id;
  END IF;

  -- 8. Update Customer Outstanding Debt & Immutable Ledger
  IF p_customer_id IS NOT NULL AND v_outstanding_usd > 0 THEN
    UPDATE public.customers
    SET outstanding_balance_usd = outstanding_balance_usd + v_outstanding_usd,
        updated_at = NOW()
    WHERE id = p_customer_id;

    INSERT INTO public.customer_ledger_entries (
      customer_id, entry_type, reference_type, reference_id, reference_number,
      amount_usd, currency_code, fx_rate_snapshot, notes, created_by
    ) VALUES (
      p_customer_id, 'SALE_DEBT', 'SALE_INVOICE', v_sale_id, v_invoice_number,
      v_outstanding_usd, p_currency_code, p_fx_rate_snapshot,
      'Credit balance from invoice ' || v_invoice_number, p_seller_id
    );
  END IF;

  RETURN v_sale_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB
) TO service_role;

COMMIT;
