-- ============================================================================
-- RetailPro — Migration 0007: Security Hardening & Atomic Document Numbering
-- Safe, additive migration preserving existing data and RLS policies.
-- ============================================================================

-- 1. Lock down direct PostgREST / public execution of all functions in public schema.
--    Express backend uses service_role; browser users only need auth_user_has_permission
--    for PostgreSQL Row Level Security (RLS) policy evaluation.
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;

GRANT EXECUTE ON FUNCTION public.auth_user_has_permission(TEXT) TO authenticated;

-- 2. Harden confirm_pos_checkout so invoice numbers are generated INSIDE the
--    transaction only AFTER idempotency, cash session, payment, and credit checks pass.
--    Accepts NULL or blank p_invoice_number (auto-generated) while keeping signature
--    backward-compatible if an explicit invoice number is supplied.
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
  v_cash_in_usd NUMERIC(14, 4) := 0;
  v_cash_in_khr NUMERIC(16, 2) := 0;
  v_cust_name TEXT := 'Walk-in Customer';
  v_cust_phone TEXT := NULL;
  v_cust_addr TEXT := NULL;
BEGIN
  -- 1. Idempotency protection (before generating any document sequence)
  SELECT id INTO v_existing_sale_id
  FROM public.sales
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing_sale_id;
  END IF;

  -- 2. Validate cash session if provided
  IF p_cash_session_id IS NOT NULL THEN
    SELECT * INTO v_session
    FROM public.cash_sessions
    WHERE id = p_cash_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.status <> 'OPEN' THEN
      RAISE EXCEPTION 'CASH_SESSION_CLOSED: Selected cash session is not open';
    END IF;
  END IF;

  -- 3. Sum incoming payments
  FOR v_payment IN SELECT * FROM jsonb_array_elements(COALESCE(p_payments, '[]'::jsonb))
  LOOP
    v_pay_amount_usd := ROUND(COALESCE((v_payment->>'amountUsd')::NUMERIC, 0), 4);
    IF v_pay_amount_usd <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Payment amount must be positive';
    END IF;
    v_paid_usd := ROUND(v_paid_usd + v_pay_amount_usd, 4);
  END LOOP;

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

  -- 6. Process Sale Items & Deduct Stock Atomically
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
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

-- 3. Harden create_sales_return_atomic so return numbers are generated inside the
--    transaction after validating the sale exists and is not voided.
CREATE OR REPLACE FUNCTION public.create_sales_return_atomic(
  p_return_number TEXT,
  p_sale_id UUID,
  p_cash_session_id UUID,
  p_reason TEXT,
  p_fx_rate_snapshot NUMERIC,
  p_items JSONB,
  p_actor_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_return_number TEXT;
  v_return_id UUID;
  v_entry JSONB;
  v_sale_item public.sale_items%ROWTYPE;
  v_qty INTEGER;
  v_cond public.stock_condition;
  v_refund NUMERIC(14, 4);
  v_debt_red NUMERIC(14, 4);
  v_total_refund NUMERIC(14, 4) := 0;
  v_total_debt_red NUMERIC(14, 4) := 0;
  v_new_outstanding NUMERIC(14, 4);
BEGIN
  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Original sale invoice not found';
  END IF;

  IF v_sale.status = 'VOIDED' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Cannot process return for a voided sale';
  END IF;

  v_return_number := COALESCE(
    NULLIF(TRIM(p_return_number), ''),
    public.generate_next_document_number('SALES_RETURN')
  );

  INSERT INTO public.sales_returns (
    return_number, sale_id, customer_id, warehouse_id, cash_session_id,
    fx_rate_snapshot, reason, created_by
  ) VALUES (
    v_return_number, v_sale.id, v_sale.customer_id, v_sale.warehouse_id, p_cash_session_id,
    COALESCE(p_fx_rate_snapshot, v_sale.fx_rate_snapshot), p_reason, p_actor_user_id
  ) RETURNING id INTO v_return_id;

  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_sale_item
    FROM public.sale_items
    WHERE id = (v_entry->>'saleItemId')::UUID
      AND sale_id = p_sale_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Sale item does not belong to selected invoice';
    END IF;

    v_qty := (v_entry->>'quantityPcs')::INTEGER;
    v_cond := COALESCE((v_entry->>'stockCondition')::public.stock_condition, 'AVAILABLE'::public.stock_condition);
    IF v_cond NOT IN ('AVAILABLE', 'DAMAGED') THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Sales return condition must be AVAILABLE or DAMAGED';
    END IF;

    IF v_qty <= 0 OR (v_sale_item.returned_qty_pcs + v_qty) > v_sale_item.quantity_pcs THEN
      RAISE EXCEPTION 'OVER_RETURN_FORBIDDEN: Return qty (%) exceeds eligible sold qty (%)',
        v_qty, (v_sale_item.quantity_pcs - v_sale_item.returned_qty_pcs);
    END IF;

    v_refund := GREATEST(0, ROUND(COALESCE((v_entry->>'refundUsd')::NUMERIC, 0), 4));
    v_debt_red := GREATEST(0, ROUND(COALESCE((v_entry->>'debtReductionUsd')::NUMERIC, 0), 4));

    UPDATE public.sale_items
    SET returned_qty_pcs = returned_qty_pcs + v_qty
    WHERE id = v_sale_item.id;

    -- Restore stock using preserved original WAC cost snapshot
    PERFORM public.apply_stock_movement(
      v_sale_item.variant_id,
      v_sale.warehouse_id,
      v_sale_item.location_id,
      v_cond,
      'SALE_RETURN_IN',
      v_qty,
      v_sale_item.cost_wac_usd_snapshot,
      COALESCE(p_fx_rate_snapshot, v_sale.fx_rate_snapshot),
      'SALES_RETURN',
      v_return_id,
      v_return_number,
      NULL,
      jsonb_build_object('invoice_number', v_sale.invoice_number, 'condition', v_cond, 'reason', p_reason),
      'Sales return: ' || v_return_number,
      p_actor_user_id
    );

    INSERT INTO public.sales_return_items (
      sales_return_id, sale_item_id, variant_id, location_id, stock_condition,
      quantity_pcs, unit_price_usd_snapshot, original_cost_wac_usd_snapshot,
      refund_usd, debt_reduction_usd
    ) VALUES (
      v_return_id, v_sale_item.id, v_sale_item.variant_id, v_sale_item.location_id, v_cond,
      v_qty, v_sale_item.unit_price_usd_snapshot, v_sale_item.cost_wac_usd_snapshot,
      v_refund, v_debt_red
    );

    v_total_refund := v_total_refund + v_refund;
    v_total_debt_red := v_total_debt_red + v_debt_red;
  END LOOP;

  IF v_total_debt_red > v_sale.outstanding_usd + 0.01 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Debt reduction exceeds invoice outstanding balance';
  END IF;

  UPDATE public.sales_returns
  SET total_refund_usd = v_total_refund,
      total_debt_reduction_usd = v_total_debt_red
  WHERE id = v_return_id;

  IF v_total_debt_red > 0 THEN
    v_new_outstanding := GREATEST(0, ROUND(v_sale.outstanding_usd - v_total_debt_red, 4));
    UPDATE public.sales
    SET outstanding_usd = v_new_outstanding,
        status = CASE WHEN v_new_outstanding = 0 THEN 'COMPLETED'::public.sale_status ELSE status END,
        updated_at = NOW()
    WHERE id = v_sale.id;

    IF v_sale.customer_id IS NOT NULL THEN
      UPDATE public.customers
      SET outstanding_balance_usd = GREATEST(0, outstanding_balance_usd - v_total_debt_red),
          updated_at = NOW()
      WHERE id = v_sale.customer_id;

      INSERT INTO public.customer_ledger_entries (
        customer_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        v_sale.customer_id, 'SALES_RETURN_REDUCTION', 'SALES_RETURN', v_return_id, v_return_number,
        -v_total_debt_red, v_sale.currency_code, COALESCE(p_fx_rate_snapshot, v_sale.fx_rate_snapshot),
        'Debt reduction from sales return ' || v_return_number, p_actor_user_id
      );
    END IF;
  END IF;

  IF v_total_refund > 0 AND p_cash_session_id IS NOT NULL THEN
    UPDATE public.cash_sessions
    SET cash_out_usd = cash_out_usd + v_total_refund
    WHERE id = p_cash_session_id AND status = 'OPEN';
  END IF;

  RETURN v_return_id;
END;
$$;

-- Re-apply execute permissions on the replaced functions
REVOKE EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB
) TO service_role;

REVOKE EXECUTE ON FUNCTION public.create_sales_return_atomic(
  TEXT, UUID, UUID, TEXT, NUMERIC, JSONB, UUID
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sales_return_atomic(
  TEXT, UUID, UUID, TEXT, NUMERIC, JSONB, UUID
) TO service_role;
