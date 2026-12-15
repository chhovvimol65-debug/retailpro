-- ============================================================================
-- RetailPro — Migration 0039: Persistent Customer & COD Recipient Facebook
--                             Name and Linked Waybill Enrichment
-- Status: Additive migration (requires 0001..0038 applied first)
--
-- Scope:
--   1. Add customers.facebook_name TEXT NULL (+ case-insensitive index).
--   2. Add sales.recipient_fb_name_snapshot TEXT NULL (+ case-insensitive index).
--   3. Add courier_shipments.recipient_fb_name TEXT NULL (+ case-insensitive index).
--   4. Drop 25-arg confirm_pos_checkout and recreate 26-arg confirm_pos_checkout
--      with p_recipient_fb_name TEXT DEFAULT NULL, persisting
--      sales.recipient_fb_name_snapshot and updating customers.facebook_name on
--      COD sales when provided, preserving search_path and service_role grants.
--   5. Update 12-arg attach_courier_waybill_atomic to persist
--      courier_shipments.recipient_fb_name from payload or linked sale snapshot.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Additive Facebook name columns & indexes
-- ============================================================================
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS facebook_name TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_customers_facebook_name
  ON public.customers (LOWER(facebook_name))
  WHERE facebook_name IS NOT NULL;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS recipient_fb_name_snapshot TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_sales_recipient_fb_name
  ON public.sales (LOWER(recipient_fb_name_snapshot))
  WHERE recipient_fb_name_snapshot IS NOT NULL;

ALTER TABLE public.courier_shipments
  ADD COLUMN IF NOT EXISTS recipient_fb_name TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_courier_shipments_recipient_fb_name
  ON public.courier_shipments (LOWER(recipient_fb_name))
  WHERE recipient_fb_name IS NOT NULL;

-- ============================================================================
-- 2. Replace confirm_pos_checkout (drop 25-arg overload, recreate 26-arg)
-- ============================================================================
DROP FUNCTION IF EXISTS public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB,
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT
);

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
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.confirm_pos_checkout(
  TEXT, TEXT, UUID, UUID, UUID, public.pos_price_type, public.currency_code, NUMERIC,
  public.pos_discount_type, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, UUID, TEXT, JSONB, JSONB,
  BOOLEAN, TEXT, UUID, TEXT, TEXT, TEXT, TEXT
) TO service_role;

-- ============================================================================
-- 3. Update attach_courier_waybill_atomic (12-arg) to persist recipient_fb_name
-- ============================================================================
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
  v_recipient_fb_name TEXT;
  v_sender_phone TEXT;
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
    v_recipient_fb_name := COALESCE(
      NULLIF(TRIM(COALESCE(v_payload->>'recipient_fb_name', '')), ''),
      CASE WHEN v_has_target_sale THEN NULLIF(TRIM(COALESCE(v_sale.recipient_fb_name_snapshot, '')), '') ELSE NULL END
    );
    v_sender_phone := NULLIF(TRIM(COALESCE(v_payload->>'sender_phone_waybill', '')), '');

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
      ELSIF p_sale_id IS NOT NULL THEN
        v_review_status := 'LINKED'::public.waybill_review_status;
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
        recipient_name_waybill, recipient_phone_waybill, recipient_address_waybill,
        recipient_fb_name,
        sender_info_waybill, sender_phone_waybill,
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
        v_recipient_fb_name,
        NULLIF(TRIM(COALESCE(v_payload->>'sender_info_waybill', '')), ''),
        v_sender_phone,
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
        'senderPhoneWaybill', v_ship.sender_phone_waybill,
        'recipientPhoneWaybill', v_ship.recipient_phone_waybill,
        'recipientFbName', v_ship.recipient_fb_name,
        'tripleCheckPassed', v_ship.triple_check_passed,
        'source', v_ship.source,
        'reviewStatus', v_ship.review_status,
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
        recipient_fb_name = CASE WHEN v_payload ? 'recipient_fb_name' THEN NULLIF(TRIM(COALESCE(v_payload->>'recipient_fb_name', '')), '') ELSE recipient_fb_name END,
        sender_info_waybill = CASE WHEN v_payload ? 'sender_info_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'sender_info_waybill', '')), '') ELSE sender_info_waybill END,
        sender_phone_waybill = CASE WHEN v_payload ? 'sender_phone_waybill' THEN NULLIF(TRIM(COALESCE(v_payload->>'sender_phone_waybill', '')), '') ELSE sender_phone_waybill END,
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
      'senderPhoneWaybill', v_before_ship.sender_phone_waybill,
      'recipientPhoneWaybill', v_before_ship.recipient_phone_waybill,
      'recipientFbName', v_before_ship.recipient_fb_name,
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
      'senderPhoneWaybill', v_ship.sender_phone_waybill,
      'recipientPhoneWaybill', v_ship.recipient_phone_waybill,
      'recipientFbName', v_ship.recipient_fb_name,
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
