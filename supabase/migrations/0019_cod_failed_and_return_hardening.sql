-- ============================================================================
-- RetailPro — Migration 0019: COD FAILED Timestamp, Sales Return Refund Cap &
--                             Concurrent POS Checkout Idempotency Serialization
-- Status: Additive migration (requires 0001..0018 applied first)
--
-- Scope:
--   1. COD Delivery FAILED Aging Support:
--      - Add public.sales.failed_at (TIMESTAMPTZ NULL) to track when a COD order
--        entered FAILED status, plus partial index for aging queries on
--        FAILED / IN_TRANSIT COD invoices.
--   2. Sales Return Refund Cap Hardening:
--      - Replace public.create_sales_return_atomic(...) to reject cash refunds
--        whose cumulative total across returns exceeds the invoice's paid_usd.
--   3. Parallel Checkout Idempotency Safety:
--      - Replace public.confirm_pos_checkout(...) to serialize concurrent calls
--        sharing the same p_idempotency_key via pg_advisory_xact_lock so
--        concurrent identical replays cleanly return the original sale_id
--        instead of racing on the unique idempotency_key constraint.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. COD FAILED aging column & partial index
-- ============================================================================
ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS idx_sales_cod_stuck
  ON public.sales (delivery_status, failed_at, created_at)
  WHERE status = 'COD' AND delivery_status IN ('FAILED', 'IN_TRANSIT');

-- ============================================================================
-- 2. Harden create_sales_return_atomic: enforce cumulative refund <= paid_usd
-- ============================================================================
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
  v_session public.cash_sessions%ROWTYPE;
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
  v_prior_refund_usd NUMERIC(14, 4) := 0;
  v_new_outstanding NUMERIC(14, 4);
BEGIN
  IF p_cash_session_id IS NOT NULL THEN
    SELECT * INTO v_session
    FROM public.cash_sessions
    WHERE id = p_cash_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.status <> 'OPEN' THEN
      RAISE EXCEPTION 'CASH_SESSION_CLOSED: Selected cash session is not open';
    END IF;

    IF v_session.opened_by IS DISTINCT FROM p_actor_user_id THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: Selected cash session belongs to another user';
    END IF;
  END IF;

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

    v_total_refund := ROUND(v_total_refund + v_refund, 4);
    v_total_debt_red := ROUND(v_total_debt_red + v_debt_red, 4);
  END LOOP;

  IF v_total_refund > 0 AND p_cash_session_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Open cash session is required when issuing a cash refund';
  END IF;

  SELECT COALESCE(SUM(sr.total_refund_usd), 0) INTO v_prior_refund_usd
  FROM public.sales_returns sr
  WHERE sr.sale_id = v_sale.id
    AND sr.id <> v_return_id;

  IF (v_prior_refund_usd + v_total_refund) > (v_sale.paid_usd + 0.01) THEN
    RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Total refund (%) exceeds invoice paid amount (%)',
      ROUND(v_prior_refund_usd + v_total_refund, 4), v_sale.paid_usd;
  END IF;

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

REVOKE EXECUTE ON FUNCTION public.create_sales_return_atomic(
  TEXT, UUID, UUID, TEXT, NUMERIC, JSONB, UUID
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_sales_return_atomic(
  TEXT, UUID, UUID, TEXT, NUMERIC, JSONB, UUID
) TO service_role;

-- ============================================================================
-- 3. Harden confirm_pos_checkout: serialize concurrent calls sharing same key
-- ============================================================================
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
  p_payments JSONB,
  p_is_cod BOOLEAN DEFAULT FALSE,
  p_courier_name TEXT DEFAULT NULL,
  p_shipping_provider_id UUID DEFAULT NULL,
  p_recipient_name TEXT DEFAULT NULL,
  p_recipient_phone TEXT DEFAULT NULL,
  p_recipient_address TEXT DEFAULT NULL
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
  v_provider public.shipping_providers%ROWTYPE;
  v_sale_id UUID;
  v_paid_usd NUMERIC(14, 4) := 0;
  v_outstanding_usd NUMERIC(14, 4) := 0;
  v_sale_status public.sale_status := 'COMPLETED';
  v_delivery_status public.cod_delivery_status := NULL;
  v_courier_name TEXT := NULL;
  v_shipping_provider_id UUID := NULL;
  v_collected_at TIMESTAMPTZ := NULL;
  v_is_cod BOOLEAN := COALESCE(p_is_cod, FALSE);
  v_item JSONB;
  v_variant public.product_variants%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_qty INTEGER;
  v_explicit_loc_id UUID;
  v_preferred_loc_id UUID;
  v_loc_id UUID;
  v_total_avail INTEGER;
  v_remaining_qty INTEGER;
  v_take_qty INTEGER;
  v_bal RECORD;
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
  -- 0. Per-idempotency-key advisory lock so parallel retries serialize cleanly
  IF p_idempotency_key IS NOT NULL AND LENGTH(TRIM(p_idempotency_key)) > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('confirm_pos_checkout:' || p_idempotency_key));
  END IF;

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

  -- 4. Courier validation & Customer / COD checks
  IF v_is_cod THEN
    IF p_shipping_provider_id IS NOT NULL THEN
      SELECT * INTO v_provider
      FROM public.shipping_providers
      WHERE id = p_shipping_provider_id
        AND is_active = TRUE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'NOT_FOUND: Active shipping provider not found';
      END IF;

      v_shipping_provider_id := v_provider.id;
      v_courier_name := COALESCE(NULLIF(TRIM(COALESCE(p_courier_name, '')), ''), v_provider.name_en);
    ELSE
      v_courier_name := NULLIF(TRIM(COALESCE(p_courier_name, '')), '');
    END IF;

    IF v_courier_name IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Courier name or shipping provider is required for COD orders';
    END IF;
  END IF;

  IF p_customer_id IS NULL THEN
    IF v_is_cod THEN
      v_cust_name := NULLIF(TRIM(COALESCE(p_recipient_name, '')), '');
      v_cust_phone := NULLIF(TRIM(COALESCE(p_recipient_phone, '')), '');
      v_cust_addr := NULLIF(TRIM(COALESCE(p_recipient_address, '')), '');
      IF v_cust_name IS NULL OR v_cust_phone IS NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Recipient name and phone are required for COD orders';
      END IF;
    ELSE
      IF v_outstanding_usd > 0.01 THEN
        RAISE EXCEPTION 'WALK_IN_CREDIT_FORBIDDEN: Walk-in customers must complete full immediate payment';
      END IF;
      v_outstanding_usd := 0;
    END IF;
  ELSE
    SELECT * INTO v_customer
    FROM public.customers
    WHERE id = p_customer_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_customer.is_active THEN
      RAISE EXCEPTION 'NOT_FOUND: Active registered customer not found';
    END IF;

    IF NOT v_is_cod AND v_outstanding_usd > 0.001 THEN
      IF (v_customer.outstanding_balance_usd + v_outstanding_usd) > (v_customer.credit_limit_usd + 0.001) THEN
        RAISE EXCEPTION 'CREDIT_LIMIT_EXCEEDED: Outstanding (%) + New Debt (%) exceeds credit limit (%)',
          v_customer.outstanding_balance_usd, v_outstanding_usd, v_customer.credit_limit_usd;
      END IF;
    END IF;

    IF v_is_cod THEN
      v_cust_name := COALESCE(NULLIF(TRIM(COALESCE(p_recipient_name, '')), ''), v_customer.name_en);
      v_cust_phone := COALESCE(NULLIF(TRIM(COALESCE(p_recipient_phone, '')), ''), v_customer.phone);
      v_cust_addr := COALESCE(NULLIF(TRIM(COALESCE(p_recipient_address, '')), ''), v_customer.address_en);
      IF v_cust_phone IS NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Recipient phone is required for COD orders';
      END IF;
    ELSE
      v_cust_name := v_customer.name_en;
      v_cust_phone := v_customer.phone;
      v_cust_addr := v_customer.address_en;
    END IF;
  END IF;

  IF v_is_cod THEN
    IF v_outstanding_usd <= 0.001 THEN
      v_outstanding_usd := 0;
      v_sale_status := 'COMPLETED';
      v_delivery_status := 'COLLECTED';
      v_collected_at := NOW();
    ELSE
      v_sale_status := 'COD';
      v_delivery_status := 'PENDING_DISPATCH';
      v_collected_at := NULL;
    END IF;
  ELSE
    IF v_outstanding_usd <= 0.001 THEN
      v_outstanding_usd := 0;
      v_sale_status := 'COMPLETED';
    ELSIF v_paid_usd > 0 THEN
      v_sale_status := 'PARTIAL_PAID';
    ELSE
      v_sale_status := 'UNPAID';
    END IF;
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
    paid_usd, outstanding_usd, status,
    delivery_status, courier_name, shipping_provider_id, amount_collected_at,
    notes, seller_id, seller_name_snapshot
  ) VALUES (
    v_invoice_number, p_idempotency_key, p_warehouse_id, p_cash_session_id,
    p_customer_id, v_cust_name, v_cust_phone, v_cust_addr,
    p_price_type, p_currency_code, p_fx_rate_snapshot,
    p_subtotal_usd, p_discount_type, p_discount_value, p_discount_usd, p_total_usd, p_total_khr,
    v_paid_usd, v_outstanding_usd, v_sale_status,
    v_delivery_status, v_courier_name, v_shipping_provider_id, v_collected_at,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''),
    p_seller_id, COALESCE(NULLIF(TRIM(COALESCE(p_seller_name, '')), ''), 'Staff')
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
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Item quantity must be positive';
    END IF;

    v_unit_price_usd := ROUND((v_item->>'unitPriceUsd')::NUMERIC, 4);
    v_unit_price_khr := ROUND((v_item->>'unitPriceKhr')::NUMERIC, 2);

    v_explicit_loc_id := NULLIF(TRIM(COALESCE(v_item->>'locationId', '')), '')::UUID;

    IF v_explicit_loc_id IS NOT NULL THEN
      SELECT wl.id INTO v_loc_id
      FROM public.warehouse_locations wl
      WHERE wl.id = v_explicit_loc_id
        AND wl.warehouse_id = p_warehouse_id;

      IF v_loc_id IS NULL THEN
        RAISE EXCEPTION 'NOT_FOUND: Selected warehouse location does not exist in this warehouse';
      END IF;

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
        jsonb_build_object('invoice_number', v_invoice_number, 'price_type', p_price_type, 'is_cod', v_is_cod),
        CASE WHEN v_is_cod THEN 'POS COD Sale: ' || v_invoice_number ELSE 'POS Sale: ' || v_invoice_number END,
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
    ELSE
      v_preferred_loc_id := COALESCE(v_variant.location_override_id, v_product.default_location_id);
      v_loc_id := NULL;

      IF v_preferred_loc_id IS NOT NULL THEN
        SELECT ib.location_id INTO v_loc_id
        FROM public.inventory_balances ib
        WHERE ib.variant_id = v_variant.id
          AND ib.warehouse_id = p_warehouse_id
          AND ib.location_id = v_preferred_loc_id
          AND ib.stock_condition = 'AVAILABLE'
          AND ib.quantity_pcs >= v_qty
        LIMIT 1;
      END IF;

      IF v_loc_id IS NULL THEN
        SELECT ib.location_id INTO v_loc_id
        FROM public.inventory_balances ib
        WHERE ib.variant_id = v_variant.id
          AND ib.warehouse_id = p_warehouse_id
          AND ib.stock_condition = 'AVAILABLE'
          AND ib.quantity_pcs >= v_qty
        ORDER BY ib.quantity_pcs DESC, ib.location_id ASC
        LIMIT 1;
      END IF;

      IF v_loc_id IS NOT NULL THEN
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
          jsonb_build_object('invoice_number', v_invoice_number, 'price_type', p_price_type, 'is_cod', v_is_cod),
          CASE WHEN v_is_cod THEN 'POS COD Sale: ' || v_invoice_number ELSE 'POS Sale: ' || v_invoice_number END,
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
      ELSE
        SELECT COALESCE(SUM(ib.quantity_pcs), 0) INTO v_total_avail
        FROM public.inventory_balances ib
        WHERE ib.variant_id = v_variant.id
          AND ib.warehouse_id = p_warehouse_id
          AND ib.stock_condition = 'AVAILABLE'
          AND ib.quantity_pcs > 0;

        IF v_total_avail < v_qty THEN
          RAISE EXCEPTION 'STOCK_INSUFFICIENT: Available stock (%) is less than requested qty (%) for variant %',
            v_total_avail, v_qty, v_variant.sku;
        END IF;

        v_remaining_qty := v_qty;

        FOR v_bal IN
          SELECT ib.location_id, ib.quantity_pcs
          FROM public.inventory_balances ib
          WHERE ib.variant_id = v_variant.id
            AND ib.warehouse_id = p_warehouse_id
            AND ib.stock_condition = 'AVAILABLE'
            AND ib.quantity_pcs > 0
          ORDER BY
            (ib.location_id IS NOT DISTINCT FROM v_preferred_loc_id) DESC,
            ib.quantity_pcs DESC,
            ib.location_id ASC
          FOR UPDATE
        LOOP
          EXIT WHEN v_remaining_qty <= 0;

          v_take_qty := LEAST(v_remaining_qty, v_bal.quantity_pcs);
          v_line_total_usd := ROUND(v_unit_price_usd * v_take_qty, 4);
          v_line_total_khr := ROUND(v_unit_price_khr * v_take_qty, 2);

          PERFORM public.apply_stock_movement(
            v_variant.id,
            p_warehouse_id,
            v_bal.location_id,
            'AVAILABLE',
            'SALE_OUT',
            -v_take_qty,
            v_variant.current_wac_usd,
            p_fx_rate_snapshot,
            'SALE_INVOICE',
            v_sale_id,
            v_invoice_number,
            NULL,
            jsonb_build_object('invoice_number', v_invoice_number, 'price_type', p_price_type, 'is_cod', v_is_cod),
            CASE WHEN v_is_cod THEN 'POS COD Sale: ' || v_invoice_number ELSE 'POS Sale: ' || v_invoice_number END,
            p_seller_id
          );

          INSERT INTO public.sale_items (
            sale_id, variant_id, location_id,
            sku_snapshot, product_name_en_snapshot, product_name_km_snapshot,
            quantity_pcs, price_type, unit_price_usd_snapshot, unit_price_khr_snapshot,
            cost_wac_usd_snapshot, line_total_usd, line_total_khr
          ) VALUES (
            v_sale_id, v_variant.id, v_bal.location_id,
            v_variant.sku, v_product.name_en, v_product.name_km,
            v_take_qty, p_price_type, v_unit_price_usd, v_unit_price_khr,
            v_variant.current_wac_usd, v_line_total_usd, v_line_total_khr
          );

          v_remaining_qty := v_remaining_qty - v_take_qty;
        END LOOP;

        IF v_remaining_qty > 0 THEN
          RAISE EXCEPTION 'STOCK_INSUFFICIENT: Insufficient available stock for variant %', v_variant.sku;
        END IF;
      END IF;
    END IF;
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

  -- 8. Update Customer Outstanding Debt & Immutable Ledger (if registered customer)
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
      CASE
        WHEN v_is_cod THEN 'COD receivable from invoice ' || v_invoice_number
        ELSE 'Credit balance from invoice ' || v_invoice_number
      END,
      p_seller_id
    );
  END IF;

  RETURN v_sale_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB,
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB,
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT
) TO service_role;

COMMIT;
