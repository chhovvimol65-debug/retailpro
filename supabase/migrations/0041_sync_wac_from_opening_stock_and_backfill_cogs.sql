-- ============================================================================
-- Migration 0041: Sync Product Variant WAC from Opening/Adjustment Stock &
--                 Backfill Historical COGS Snapshots
-- Purpose:
--   1. Update public.apply_stock_movement (15-arg) so inbound OPENING_STOCK,
--      ADJUSTMENT_IN, and COUNT_SURPLUS with positive unit cost also compute
--      and update product_variants.current_wac_usd and inventory_balances.wac_usd_snapshot
--      (while preserving deadlock-safe product_variants -> inventory_balances lock order).
--   2. Update public.confirm_pos_checkout (26-arg) so sale_items.cost_wac_usd_snapshot
--      falls back to inventory_balances.wac_usd_snapshot when product_variants.current_wac_usd = 0,
--      and self-heals product_variants.current_wac_usd.
--   3. Idempotently backfill existing zero-cost records across:
--      - product_variants.current_wac_usd
--      - inventory_balances.wac_usd_snapshot
--      - sale_items.cost_wac_usd_snapshot
--      - sales_return_items.original_cost_wac_usd_snapshot
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Replace public.apply_stock_movement (preserve exact 15-arg signature)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.apply_stock_movement(
  p_variant_id UUID,
  p_warehouse_id UUID,
  p_location_id UUID,
  p_stock_condition public.stock_condition,
  p_movement_type public.stock_movement_type,
  p_quantity_delta_pcs INTEGER,
  p_unit_cost_usd_snapshot NUMERIC,
  p_fx_rate_snapshot NUMERIC,
  p_reference_type TEXT,
  p_reference_id UUID,
  p_reference_number TEXT,
  p_reason_id UUID,
  p_reason_snapshot JSONB,
  p_notes TEXT,
  p_actor_user_id UUID
)
RETURNS TABLE(balance_after_pcs INTEGER, movement_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_variant public.product_variants%ROWTYPE;
  v_balance public.inventory_balances%ROWTYPE;
  v_new_qty INTEGER;
  v_mov_id UUID;
  v_should_sync_variant_wac BOOLEAN := FALSE;
  v_existing_wh_qty INTEGER := 0;
  v_wac_before NUMERIC(14, 4) := 0;
  v_wac_after NUMERIC(14, 4) := 0;
BEGIN
  IF p_quantity_delta_pcs = 0 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Quantity delta cannot be zero';
  END IF;

  -- For inbound opening/adjustment/surplus with positive unit cost on AVAILABLE stock,
  -- lock product_variants BEFORE inventory_balances (matches confirm_pos_checkout &
  -- confirm_purchase_receipt_atomic lock order to avoid deadlocks).
  v_should_sync_variant_wac := (
    p_movement_type IN ('OPENING_STOCK', 'ADJUSTMENT_IN', 'COUNT_SURPLUS')
    AND p_stock_condition = 'AVAILABLE'
    AND p_quantity_delta_pcs > 0
    AND COALESCE(p_unit_cost_usd_snapshot, 0) > 0
  );

  IF v_should_sync_variant_wac THEN
    SELECT * INTO v_variant
    FROM public.product_variants
    WHERE id = p_variant_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Product variant % not found', p_variant_id;
    END IF;

    SELECT COALESCE(SUM(ib.quantity_pcs), 0)::INTEGER INTO v_existing_wh_qty
    FROM public.inventory_balances ib
    WHERE ib.variant_id = p_variant_id
      AND ib.warehouse_id = p_warehouse_id
      AND ib.stock_condition = 'AVAILABLE';

    v_wac_before := COALESCE(v_variant.current_wac_usd, 0);
    IF v_existing_wh_qty <= 0 OR v_wac_before <= 0 THEN
      v_wac_after := ROUND(p_unit_cost_usd_snapshot, 4);
    ELSE
      v_wac_after := ROUND(
        ((v_existing_wh_qty * v_wac_before) + (p_quantity_delta_pcs * p_unit_cost_usd_snapshot))
        / (v_existing_wh_qty + p_quantity_delta_pcs),
        4
      );
    END IF;
  END IF;

  -- Ensure balance row exists then lock it
  INSERT INTO public.inventory_balances (
    variant_id, warehouse_id, location_id, stock_condition, quantity_pcs, wac_usd_snapshot
  ) VALUES (
    p_variant_id,
    p_warehouse_id,
    p_location_id,
    p_stock_condition,
    0,
    CASE
      WHEN v_should_sync_variant_wac THEN v_wac_after
      ELSE COALESCE(p_unit_cost_usd_snapshot, 0)
    END
  )
  ON CONFLICT (variant_id, warehouse_id, location_id, stock_condition) DO NOTHING;

  SELECT * INTO v_balance
  FROM public.inventory_balances
  WHERE variant_id = p_variant_id
    AND warehouse_id = p_warehouse_id
    AND location_id = p_location_id
    AND stock_condition = p_stock_condition
  FOR UPDATE;

  v_new_qty := v_balance.quantity_pcs + p_quantity_delta_pcs;
  IF v_new_qty < 0 THEN
    RAISE EXCEPTION 'STOCK_INSUFFICIENT: Available stock (%) is less than requested deduction (%)',
      v_balance.quantity_pcs, ABS(p_quantity_delta_pcs);
  END IF;

  UPDATE public.inventory_balances
  SET quantity_pcs = v_new_qty,
      wac_usd_snapshot = CASE
        WHEN v_should_sync_variant_wac THEN v_wac_after
        WHEN p_quantity_delta_pcs > 0 AND COALESCE(p_unit_cost_usd_snapshot, 0) > 0 AND v_balance.quantity_pcs = 0
          THEN p_unit_cost_usd_snapshot
        ELSE v_balance.wac_usd_snapshot
      END,
      updated_at = NOW()
  WHERE id = v_balance.id;

  IF v_should_sync_variant_wac THEN
    UPDATE public.product_variants
    SET current_wac_usd = v_wac_after,
        updated_at = NOW()
    WHERE id = p_variant_id;

    UPDATE public.inventory_balances
    SET wac_usd_snapshot = v_wac_after,
        updated_at = NOW()
    WHERE variant_id = p_variant_id
      AND warehouse_id = p_warehouse_id
      AND stock_condition = 'AVAILABLE'
      AND id <> v_balance.id
      AND (v_wac_before > 0 OR wac_usd_snapshot = 0);
  END IF;

  -- Update subsequent_movement_pcs on active TRACK_MOVEMENTS / FREEZE_SNAPSHOT stock count items
  UPDATE public.stock_count_items sci
  SET subsequent_movement_pcs = sci.subsequent_movement_pcs + p_quantity_delta_pcs,
      updated_at = NOW()
  FROM public.stock_count_sessions scs
  WHERE sci.session_id = scs.id
    AND scs.status IN ('COUNTING', 'RECOUNT_REQUIRED', 'PENDING_APPROVAL')
    AND scs.concurrency_mode IN ('TRACK_MOVEMENTS', 'FREEZE_SNAPSHOT')
    AND sci.variant_id = p_variant_id
    AND sci.location_id = p_location_id
    AND sci.stock_condition = p_stock_condition
    AND p_reference_type <> 'STOCK_COUNT';

  INSERT INTO public.stock_movements (
    variant_id, warehouse_id, location_id, stock_condition,
    movement_type, quantity_delta_pcs, balance_after_pcs,
    unit_cost_usd_snapshot, fx_rate_snapshot,
    reference_type, reference_id, reference_number,
    reason_id, reason_snapshot, notes, created_by
  ) VALUES (
    p_variant_id, p_warehouse_id, p_location_id, p_stock_condition,
    p_movement_type, p_quantity_delta_pcs, v_new_qty,
    COALESCE(p_unit_cost_usd_snapshot, 0), COALESCE(p_fx_rate_snapshot, 4100.00),
    p_reference_type, p_reference_id, p_reference_number,
    p_reason_id, p_reason_snapshot, p_notes, p_actor_user_id
  )
  RETURNING id INTO v_mov_id;

  balance_after_pcs := v_new_qty;
  movement_id := v_mov_id;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.apply_stock_movement(
  UUID, UUID, UUID, public.stock_condition, public.stock_movement_type,
  INTEGER, NUMERIC, NUMERIC, TEXT, UUID, TEXT, UUID, JSONB, TEXT, UUID
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_stock_movement(
  UUID, UUID, UUID, public.stock_condition, public.stock_movement_type,
  INTEGER, NUMERIC, NUMERIC, TEXT, UUID, TEXT, UUID, JSONB, TEXT, UUID
) TO service_role;

-- ============================================================================
-- 2. Replace public.confirm_pos_checkout (preserve exact 26-arg signature)
--    with fallback to inventory_balances.wac_usd_snapshot when variant WAC = 0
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
  p_recipient_address TEXT DEFAULT NULL,
  p_recipient_fb_name TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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
  v_effective_cost_wac NUMERIC(14, 4) := 0;
  v_fallback_wac NUMERIC(14, 4) := 0;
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
  v_cust_fb_name TEXT := NULL;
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
      v_cust_fb_name := NULLIF(TRIM(COALESCE(p_recipient_fb_name, '')), '');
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
      v_cust_fb_name := COALESCE(
        NULLIF(TRIM(COALESCE(p_recipient_fb_name, '')), ''),
        NULLIF(TRIM(COALESCE(v_customer.facebook_name, '')), '')
      );
      IF v_cust_phone IS NULL THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Recipient phone is required for COD orders';
      END IF;

      IF NULLIF(TRIM(COALESCE(p_recipient_fb_name, '')), '') IS NOT NULL THEN
        UPDATE public.customers
        SET facebook_name = NULLIF(TRIM(p_recipient_fb_name), ''),
            updated_at = NOW()
        WHERE id = p_customer_id
          AND facebook_name IS DISTINCT FROM NULLIF(TRIM(p_recipient_fb_name), '');
      END IF;
    ELSE
      v_cust_name := v_customer.name_en;
      v_cust_phone := v_customer.phone;
      v_cust_addr := v_customer.address_en;
      v_cust_fb_name := NULLIF(TRIM(COALESCE(v_customer.facebook_name, '')), '');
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
    recipient_fb_name_snapshot,
    price_type, currency_code, fx_rate_snapshot,
    subtotal_usd, discount_type, discount_value, discount_usd, total_usd, total_khr,
    paid_usd, outstanding_usd, status,
    delivery_status, courier_name, shipping_provider_id, amount_collected_at,
    notes, seller_id, seller_name_snapshot
  ) VALUES (
    v_invoice_number, p_idempotency_key, p_warehouse_id, p_cash_session_id,
    p_customer_id, v_cust_name, v_cust_phone, v_cust_addr,
    v_cust_fb_name,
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
    v_preferred_loc_id := COALESCE(v_variant.location_override_id, v_product.default_location_id);

    v_effective_cost_wac := COALESCE(v_variant.current_wac_usd, 0);
    IF v_effective_cost_wac <= 0 THEN
      v_fallback_wac := 0;
      SELECT ib.wac_usd_snapshot INTO v_fallback_wac
      FROM public.inventory_balances ib
      WHERE ib.variant_id = v_variant.id
        AND ib.warehouse_id = p_warehouse_id
        AND ib.stock_condition = 'AVAILABLE'
        AND ib.wac_usd_snapshot > 0
      ORDER BY
        (ib.location_id IS NOT DISTINCT FROM COALESCE(v_explicit_loc_id, v_preferred_loc_id)) DESC,
        ib.quantity_pcs DESC,
        ib.updated_at DESC
      LIMIT 1;

      IF COALESCE(v_fallback_wac, 0) > 0 THEN
        v_effective_cost_wac := ROUND(v_fallback_wac, 4);
        UPDATE public.product_variants
        SET current_wac_usd = v_effective_cost_wac,
            updated_at = NOW()
        WHERE id = v_variant.id
          AND current_wac_usd = 0;
      END IF;
    END IF;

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
        v_effective_cost_wac,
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
        v_effective_cost_wac, v_line_total_usd, v_line_total_khr
      );
    ELSE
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
          v_effective_cost_wac,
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
          v_effective_cost_wac, v_line_total_usd, v_line_total_khr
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
            v_effective_cost_wac,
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
            v_effective_cost_wac, v_line_total_usd, v_line_total_khr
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
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB,
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT, TEXT
) TO service_role;

-- ============================================================================
-- 3. Idempotent Historical Backfill for Zero-Cost Variants, Balances & Sales
-- ============================================================================

-- 3a. Backfill product_variants.current_wac_usd where still 0
UPDATE public.product_variants pv
SET current_wac_usd = resolved.wac_usd,
    updated_at = NOW()
FROM (
  SELECT
    v.id AS variant_id,
    COALESCE(
      (
        SELECT ROUND(vwh.wac_after_usd, 4)
        FROM public.variant_wac_history vwh
        WHERE vwh.variant_id = v.id
          AND vwh.wac_after_usd > 0
        ORDER BY vwh.created_at DESC
        LIMIT 1
      ),
      (
        SELECT ROUND(sm.unit_cost_usd_snapshot, 4)
        FROM public.stock_movements sm
        WHERE sm.variant_id = v.id
          AND sm.stock_condition = 'AVAILABLE'
          AND sm.movement_type IN ('OPENING_STOCK', 'PURCHASE_IN', 'ADJUSTMENT_IN', 'COUNT_SURPLUS', 'REPAIR_RECOVER_IN', 'LOST_RECOVER_IN')
          AND sm.unit_cost_usd_snapshot > 0
        ORDER BY sm.created_at DESC
        LIMIT 1
      ),
      (
        SELECT ROUND(ib.wac_usd_snapshot, 4)
        FROM public.inventory_balances ib
        WHERE ib.variant_id = v.id
          AND ib.stock_condition = 'AVAILABLE'
          AND ib.wac_usd_snapshot > 0
        ORDER BY ib.quantity_pcs DESC, ib.updated_at DESC
        LIMIT 1
      ),
      0
    ) AS wac_usd
  FROM public.product_variants v
  WHERE v.current_wac_usd = 0
) resolved
WHERE pv.id = resolved.variant_id
  AND pv.current_wac_usd = 0
  AND resolved.wac_usd > 0;

-- 3b. Backfill inventory_balances.wac_usd_snapshot where AVAILABLE balance has 0
UPDATE public.inventory_balances ib
SET wac_usd_snapshot = pv.current_wac_usd,
    updated_at = NOW()
FROM public.product_variants pv
WHERE ib.variant_id = pv.id
  AND ib.stock_condition = 'AVAILABLE'
  AND ib.wac_usd_snapshot = 0
  AND pv.current_wac_usd > 0;

-- 3c. Backfill historical sale_items.cost_wac_usd_snapshot where still 0
UPDATE public.sale_items si
SET cost_wac_usd_snapshot = resolved.historical_cost_usd
FROM (
  SELECT
    si_inner.id AS sale_item_id,
    COALESCE(
      (
        SELECT ROUND(vwh.wac_after_usd, 4)
        FROM public.variant_wac_history vwh
        WHERE vwh.variant_id = si_inner.variant_id
          AND vwh.wac_after_usd > 0
          AND vwh.created_at <= s.created_at
        ORDER BY vwh.created_at DESC
        LIMIT 1
      ),
      (
        SELECT ROUND(sm.unit_cost_usd_snapshot, 4)
        FROM public.stock_movements sm
        WHERE sm.variant_id = si_inner.variant_id
          AND sm.stock_condition = 'AVAILABLE'
          AND sm.movement_type IN ('OPENING_STOCK', 'PURCHASE_IN', 'ADJUSTMENT_IN', 'COUNT_SURPLUS')
          AND sm.unit_cost_usd_snapshot > 0
          AND sm.created_at <= s.created_at
        ORDER BY sm.created_at DESC
        LIMIT 1
      ),
      (
        SELECT ROUND(ib.wac_usd_snapshot, 4)
        FROM public.inventory_balances ib
        WHERE ib.variant_id = si_inner.variant_id
          AND ib.location_id = si_inner.location_id
          AND ib.stock_condition = 'AVAILABLE'
          AND ib.wac_usd_snapshot > 0
        LIMIT 1
      ),
      NULLIF(pv.current_wac_usd, 0),
      0
    ) AS historical_cost_usd
  FROM public.sale_items si_inner
  JOIN public.sales s ON s.id = si_inner.sale_id
  JOIN public.product_variants pv ON pv.id = si_inner.variant_id
  WHERE si_inner.cost_wac_usd_snapshot = 0
) resolved
WHERE si.id = resolved.sale_item_id
  AND si.cost_wac_usd_snapshot = 0
  AND resolved.historical_cost_usd > 0;

-- 3d. Backfill sales_return_items.original_cost_wac_usd_snapshot where linked sale_item was updated
UPDATE public.sales_return_items sri
SET original_cost_wac_usd_snapshot = si.cost_wac_usd_snapshot
FROM public.sale_items si
WHERE sri.sale_item_id = si.id
  AND sri.original_cost_wac_usd_snapshot = 0
  AND si.cost_wac_usd_snapshot > 0;

COMMIT;
