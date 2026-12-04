-- ============================================================================
-- RetailPro — Migration 0018: P0 COD Pending Returns, P1 Self-Approval Governance,
--                             P2 Bootstrap DB Guard & Migration Health Count
-- Status: Additive migration (requires 0017_cod_return_pending_enum.sql first)
--
-- Scope:
--   1. P0 COD Return Fraud Protection:
--      - Allow 'RETURN_PENDING' in sales_return_items.stock_condition check constraint.
--      - Track inspection workflow columns on public.sales_returns
--        (inspection_status, inspected_by, inspected_at, inspection_notes,
--         inspected_condition, pending_debt_reduction_usd).
--      - Add public.create_cod_pending_return_atomic(...) which restocks to
--        'RETURN_PENDING' (unsellable) and defers receivable clearing until
--        warehouse inspection confirmation. Idempotent on repeat calls.
--      - Add public.confirm_cod_return_atomic(...) restricted to service_role,
--        requiring an actor != sale.seller_id (unless active admin), moving stock
--        atomically from 'RETURN_PENDING' -> 'AVAILABLE' or 'DAMAGED' and
--        clearing remaining COD receivable + customer ledger atomically.
--   2. P1 Admin Self-Approval Governance:
--      - Add public.system_settings.self_approval_threshold_usd (NUMERIC NULL).
--      - Add public.assert_self_approval_allowed(...) helper rejecting admin
--        self-approvals above threshold with SELF_APPROVAL_THRESHOLD_EXCEEDED.
--      - Enforce threshold in RPCs (approve_purchase_order, confirm_purchase_receipt,
--        approve_post_receipt_cost_adjustment, approve_or_execute_sale_void,
--        approve_expense_atomic) AND across all 10 approval table triggers.
--   3. P2 Bootstrap Race Guard & Migration Count Diagnostic:
--      - Add public.admin_bootstrap_state singleton guard + advisory-locked RPCs
--        claim_admin_bootstrap_guard / release_admin_bootstrap_guard.
--      - Add public.get_applied_migration_count() diagnostic RPC.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. P0 — COD Pending-Inspection Returns & Warehouse Confirmation
-- ============================================================================
ALTER TABLE public.sales_return_items
  DROP CONSTRAINT IF EXISTS sales_return_items_stock_condition_check;

ALTER TABLE public.sales_return_items
  ADD CONSTRAINT sales_return_items_stock_condition_check
  CHECK (stock_condition IN ('AVAILABLE', 'DAMAGED', 'RETURN_PENDING'));

ALTER TABLE public.sales_returns
  ADD COLUMN IF NOT EXISTS inspection_status TEXT NOT NULL DEFAULT 'CONFIRMED'
    CHECK (inspection_status IN ('PENDING_INSPECTION', 'CONFIRMED')),
  ADD COLUMN IF NOT EXISTS inspected_by UUID NULL REFERENCES public.user_profiles(id),
  ADD COLUMN IF NOT EXISTS inspected_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS inspection_notes TEXT NULL,
  ADD COLUMN IF NOT EXISTS inspected_condition public.stock_condition NULL,
  ADD COLUMN IF NOT EXISTS pending_debt_reduction_usd NUMERIC(14, 4) NOT NULL DEFAULT 0
    CHECK (pending_debt_reduction_usd >= 0);

CREATE INDEX IF NOT EXISTS idx_sales_returns_sale_inspection
  ON public.sales_returns (sale_id, inspection_status, created_at DESC);

CREATE OR REPLACE FUNCTION public.create_cod_pending_return_atomic(
  p_return_number TEXT,
  p_sale_id UUID,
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
  v_existing_return_id UUID;
  v_return_number TEXT;
  v_return_id UUID;
  v_entry JSONB;
  v_sale_item public.sale_items%ROWTYPE;
  v_qty INTEGER;
  v_pending_debt_red NUMERIC(14, 4);
  v_total_pending_debt NUMERIC(14, 4) := 0;
BEGIN
  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Original sale invoice not found';
  END IF;

  IF v_sale.status = 'VOIDED' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Cannot process COD return for a voided sale';
  END IF;

  -- Idempotency: if a pending-inspection or confirmed COD return already exists for this sale, return it
  SELECT sr.id INTO v_existing_return_id
  FROM public.sales_returns sr
  WHERE sr.sale_id = p_sale_id
    AND (
      sr.inspection_status = 'PENDING_INSPECTION'
      OR sr.inspected_at IS NOT NULL
    )
  ORDER BY sr.created_at DESC
  LIMIT 1;

  IF v_existing_return_id IS NOT NULL THEN
    RETURN v_existing_return_id;
  END IF;

  IF v_sale.paid_usd > 0.001 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: COD order already has recorded payments; use Sales Return or Void instead';
  END IF;

  v_return_number := COALESCE(
    NULLIF(TRIM(p_return_number), ''),
    public.generate_next_document_number('SALES_RETURN')
  );

  INSERT INTO public.sales_returns (
    return_number,
    sale_id,
    customer_id,
    warehouse_id,
    cash_session_id,
    fx_rate_snapshot,
    total_refund_usd,
    total_debt_reduction_usd,
    pending_debt_reduction_usd,
    inspection_status,
    reason,
    created_by
  ) VALUES (
    v_return_number,
    v_sale.id,
    v_sale.customer_id,
    v_sale.warehouse_id,
    NULL,
    COALESCE(p_fx_rate_snapshot, v_sale.fx_rate_snapshot),
    0,
    0,
    0,
    'PENDING_INSPECTION',
    COALESCE(NULLIF(TRIM(p_reason), ''), 'COD delivery returned pending warehouse inspection'),
    p_actor_user_id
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
    IF v_qty <= 0 OR (v_sale_item.returned_qty_pcs + v_qty) > v_sale_item.quantity_pcs THEN
      RAISE EXCEPTION 'OVER_RETURN_FORBIDDEN: Return qty (%) exceeds eligible sold qty (%)',
        v_qty, (v_sale_item.quantity_pcs - v_sale_item.returned_qty_pcs);
    END IF;

    v_pending_debt_red := GREATEST(0, ROUND(COALESCE((v_entry->>'debtReductionUsd')::NUMERIC, 0), 4));

    UPDATE public.sale_items
    SET returned_qty_pcs = returned_qty_pcs + v_qty
    WHERE id = v_sale_item.id;

    -- Restock into RETURN_PENDING (never directly into sellable AVAILABLE stock)
    PERFORM public.apply_stock_movement(
      v_sale_item.variant_id,
      v_sale.warehouse_id,
      v_sale_item.location_id,
      'RETURN_PENDING',
      'SALE_RETURN_IN',
      v_qty,
      v_sale_item.cost_wac_usd_snapshot,
      COALESCE(p_fx_rate_snapshot, v_sale.fx_rate_snapshot),
      'SALES_RETURN',
      v_return_id,
      v_return_number,
      NULL,
      jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'condition', 'RETURN_PENDING',
        'reason', p_reason
      ),
      'COD pending inspection return: ' || v_return_number,
      p_actor_user_id
    );

    INSERT INTO public.sales_return_items (
      sales_return_id,
      sale_item_id,
      variant_id,
      location_id,
      stock_condition,
      quantity_pcs,
      unit_price_usd_snapshot,
      original_cost_wac_usd_snapshot,
      refund_usd,
      debt_reduction_usd
    ) VALUES (
      v_return_id,
      v_sale_item.id,
      v_sale_item.variant_id,
      v_sale_item.location_id,
      'RETURN_PENDING',
      v_qty,
      v_sale_item.unit_price_usd_snapshot,
      v_sale_item.cost_wac_usd_snapshot,
      0,
      0
    );

    v_total_pending_debt := ROUND(v_total_pending_debt + v_pending_debt_red, 4);
  END LOOP;

  IF v_total_pending_debt > v_sale.outstanding_usd + 0.01 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Pending debt reduction exceeds invoice outstanding balance';
  END IF;

  UPDATE public.sales_returns
  SET pending_debt_reduction_usd = v_total_pending_debt
  WHERE id = v_return_id;

  -- Receivable & sale status remain open until warehouse confirms physical inspection
  UPDATE public.sales
  SET delivery_status = 'RETURNED',
      updated_at = NOW()
  WHERE id = v_sale.id;

  RETURN v_return_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_cod_return_atomic(
  p_sale_id UUID,
  p_target_condition public.stock_condition,
  p_notes TEXT,
  p_actor_user_id UUID
)
RETURNS TABLE(
  return_id UUID,
  return_number TEXT,
  idempotent_replay BOOLEAN,
  debt_cleared_usd NUMERIC
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_ret public.sales_returns%ROWTYPE;
  v_item RECORD;
  v_debt_clear NUMERIC(14, 4) := 0;
  v_new_outstanding NUMERIC(14, 4) := 0;
  v_item_debt NUMERIC(14, 4) := 0;
  v_remaining_clear NUMERIC(14, 4) := 0;
  v_item_count INTEGER := 0;
  v_idx INTEGER := 0;
BEGIN
  IF p_target_condition NOT IN ('AVAILABLE', 'DAMAGED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: COD return confirmation condition must be AVAILABLE or DAMAGED';
  END IF;

  SELECT * INTO v_sale
  FROM public.sales
  WHERE id = p_sale_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Sale invoice not found';
  END IF;

  IF v_sale.status = 'VOIDED' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Cannot confirm COD return for a voided sale';
  END IF;

  -- Invoice seller cannot confirm their own COD return unless they are an active admin
  IF v_sale.seller_id IS NOT NULL
     AND v_sale.seller_id = p_actor_user_id
     AND NOT public.is_active_admin(p_actor_user_id) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Invoice seller cannot confirm own COD return without Admin role';
  END IF;

  SELECT * INTO v_ret
  FROM public.sales_returns sr
  WHERE sr.sale_id = p_sale_id
  ORDER BY (sr.inspection_status = 'PENDING_INSPECTION') DESC, sr.created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: No pending COD return found for this invoice';
  END IF;

  -- Strict idempotency: repeat confirm calls never double-move stock or double-clear debt
  IF v_ret.inspection_status = 'CONFIRMED' THEN
    return_id := v_ret.id;
    return_number := v_ret.return_number;
    idempotent_replay := TRUE;
    debt_cleared_usd := COALESCE(v_ret.total_debt_reduction_usd, 0);
    RETURN NEXT;
    RETURN;
  END IF;

  v_debt_clear := LEAST(
    GREATEST(0, v_sale.outstanding_usd),
    GREATEST(0, COALESCE(NULLIF(v_ret.pending_debt_reduction_usd, 0), v_sale.outstanding_usd))
  );
  v_remaining_clear := v_debt_clear;

  SELECT COUNT(*)::INTEGER INTO v_item_count
  FROM public.sales_return_items
  WHERE sales_return_id = v_ret.id
    AND stock_condition = 'RETURN_PENDING';

  FOR v_item IN
    SELECT *
    FROM public.sales_return_items
    WHERE sales_return_id = v_ret.id
      AND stock_condition = 'RETURN_PENDING'
    ORDER BY id ASC
    FOR UPDATE
  LOOP
    v_idx := v_idx + 1;
    IF v_idx = v_item_count THEN
      v_item_debt := v_remaining_clear;
    ELSE
      v_item_debt := ROUND(v_debt_clear / GREATEST(1, v_item_count), 4);
      v_remaining_clear := GREATEST(0, ROUND(v_remaining_clear - v_item_debt, 4));
    END IF;

    -- Move stock out of RETURN_PENDING into target warehouse condition (AVAILABLE or DAMAGED)
    PERFORM public.apply_stock_movement(
      v_item.variant_id,
      v_sale.warehouse_id,
      v_item.location_id,
      'RETURN_PENDING',
      'ADJUSTMENT_OUT',
      -v_item.quantity_pcs,
      v_item.original_cost_wac_usd_snapshot,
      v_ret.fx_rate_snapshot,
      'COD_RETURN_CONFIRM',
      v_ret.id,
      v_ret.return_number,
      NULL,
      jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'from_condition', 'RETURN_PENDING',
        'to_condition', p_target_condition
      ),
      'COD return inspection release: ' || v_ret.return_number,
      p_actor_user_id
    );

    PERFORM public.apply_stock_movement(
      v_item.variant_id,
      v_sale.warehouse_id,
      v_item.location_id,
      p_target_condition,
      'ADJUSTMENT_IN',
      v_item.quantity_pcs,
      v_item.original_cost_wac_usd_snapshot,
      v_ret.fx_rate_snapshot,
      'COD_RETURN_CONFIRM',
      v_ret.id,
      v_ret.return_number,
      NULL,
      jsonb_build_object(
        'invoice_number', v_sale.invoice_number,
        'from_condition', 'RETURN_PENDING',
        'to_condition', p_target_condition
      ),
      'COD return inspection confirmed (' || p_target_condition::TEXT || '): ' || v_ret.return_number,
      p_actor_user_id
    );

    UPDATE public.sales_return_items
    SET stock_condition = p_target_condition,
        debt_reduction_usd = v_item_debt
    WHERE id = v_item.id;
  END LOOP;

  UPDATE public.sales_returns
  SET inspection_status = 'CONFIRMED',
      inspected_by = p_actor_user_id,
      inspected_at = NOW(),
      inspection_notes = NULLIF(TRIM(COALESCE(p_notes, '')), ''),
      inspected_condition = p_target_condition,
      total_debt_reduction_usd = v_debt_clear
  WHERE id = v_ret.id;

  IF v_debt_clear > 0 THEN
    v_new_outstanding := GREATEST(0, ROUND(v_sale.outstanding_usd - v_debt_clear, 4));
    UPDATE public.sales
    SET outstanding_usd = v_new_outstanding,
        status = CASE WHEN v_new_outstanding = 0 THEN 'COMPLETED'::public.sale_status ELSE status END,
        delivery_status = 'RETURNED',
        updated_at = NOW()
    WHERE id = v_sale.id;

    IF v_sale.customer_id IS NOT NULL THEN
      UPDATE public.customers
      SET outstanding_balance_usd = GREATEST(0, outstanding_balance_usd - v_debt_clear),
          updated_at = NOW()
      WHERE id = v_sale.customer_id;

      INSERT INTO public.customer_ledger_entries (
        customer_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        v_sale.customer_id,
        'SALES_RETURN_REDUCTION',
        'SALES_RETURN',
        v_ret.id,
        v_ret.return_number,
        -v_debt_clear,
        v_sale.currency_code,
        v_ret.fx_rate_snapshot,
        'COD return confirmed (' || p_target_condition::TEXT || ') for ' || v_sale.invoice_number,
        p_actor_user_id
      );
    END IF;
  END IF;

  return_id := v_ret.id;
  return_number := v_ret.return_number;
  idempotent_replay := FALSE;
  debt_cleared_usd := v_debt_clear;
  RETURN NEXT;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_cod_pending_return_atomic(TEXT, UUID, TEXT, NUMERIC, JSONB, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_cod_pending_return_atomic(TEXT, UUID, TEXT, NUMERIC, JSONB, UUID)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.confirm_cod_return_atomic(UUID, public.stock_condition, TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_cod_return_atomic(UUID, public.stock_condition, TEXT, UUID)
  TO service_role;

-- ============================================================================
-- 2. P1 — Admin Self-Approval Threshold Governance (DB-Enforced)
-- ============================================================================
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS self_approval_threshold_usd NUMERIC(14, 4) NULL DEFAULT NULL
    CHECK (self_approval_threshold_usd IS NULL OR self_approval_threshold_usd >= 0);

CREATE OR REPLACE FUNCTION public.assert_self_approval_allowed(
  p_actor_user_id UUID,
  p_requester_id UUID,
  p_amount_usd NUMERIC,
  p_allow_auto_execute BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_threshold NUMERIC(14, 4);
BEGIN
  IF p_actor_user_id IS NULL OR p_requester_id IS NULL OR p_actor_user_id <> p_requester_id THEN
    RETURN;
  END IF;

  IF NOT public.is_active_admin(p_actor_user_id) THEN
    IF NOT p_allow_auto_execute THEN
      RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Non-admin user cannot self-approve own record';
    END IF;
    RETURN;
  END IF;

  SELECT ss.self_approval_threshold_usd INTO v_threshold
  FROM public.system_settings ss
  WHERE ss.id = 1;

  IF v_threshold IS NOT NULL AND COALESCE(p_amount_usd, 0) > (v_threshold + 0.0001) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_THRESHOLD_EXCEEDED: Admin self-approval amount (%) exceeds threshold (%)',
      COALESCE(p_amount_usd, 0), v_threshold;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.assert_self_approval_allowed(UUID, UUID, NUMERIC, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_self_approval_allowed(UUID, UUID, NUMERIC, BOOLEAN)
  TO service_role;

-- Update RPCs to enforce self_approval_threshold_usd inside PostgreSQL
CREATE OR REPLACE FUNCTION public.approve_purchase_order(
  p_po_id UUID,
  p_actor_user_id UUID
)
RETURNS TABLE(po_status public.purchase_order_status, reserved_usd NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.purchase_orders%ROWTYPE;
  v_budget public.purchase_budgets%ROWTYPE;
  v_available NUMERIC(14, 4);
BEGIN
  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Purchase order not found';
  END IF;

  PERFORM public.assert_self_approval_allowed(p_actor_user_id, v_po.created_by, v_po.subtotal_usd, FALSE);

  IF v_po.status NOT IN ('DRAFT', 'SUBMITTED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only DRAFT or SUBMITTED purchase orders can be approved';
  END IF;

  IF v_po.subtotal_usd <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Purchase order must contain at least one item with positive value';
  END IF;

  IF v_po.budget_id IS NOT NULL AND v_po.reserved_budget_usd = 0 THEN
    SELECT * INTO v_budget
    FROM public.purchase_budgets
    WHERE id = v_po.budget_id
    FOR UPDATE;

    IF NOT FOUND OR NOT v_budget.is_active THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Linked purchase budget is missing or inactive';
    END IF;

    v_available := v_budget.total_budget_usd - v_budget.actual_spend_usd - v_budget.reserved_amount_usd;
    IF v_available + 0.0001 < v_po.subtotal_usd THEN
      RAISE EXCEPTION 'BUDGET_EXCEEDED: Available budget (%) is less than PO subtotal (%)',
        v_available, v_po.subtotal_usd;
    END IF;

    UPDATE public.purchase_budgets
    SET reserved_amount_usd = reserved_amount_usd + v_po.subtotal_usd,
        updated_at = NOW()
    WHERE id = v_budget.id;
  END IF;

  UPDATE public.purchase_orders
  SET status = 'APPROVED',
      reserved_budget_usd = CASE WHEN budget_id IS NOT NULL AND reserved_budget_usd = 0 THEN subtotal_usd ELSE reserved_budget_usd END,
      approved_by = p_actor_user_id,
      approved_at = NOW(),
      updated_at = NOW()
  WHERE id = p_po_id
  RETURNING status, reserved_budget_usd INTO po_status, reserved_usd;

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_purchase_receipt(
  p_receipt_id UUID,
  p_actor_user_id UUID,
  p_is_variance_approval BOOLEAN DEFAULT FALSE
)
RETURNS TABLE(receipt_status public.purchase_receipt_status, po_status public.purchase_order_status)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_receipt public.purchase_receipts%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_budget public.purchase_budgets%ROWTYPE;
  v_item RECORD;
  v_po_item public.purchase_order_items%ROWTYPE;
  v_variant public.product_variants%ROWTYPE;
  v_existing_qty INTEGER;
  v_wac_before NUMERIC(14, 4);
  v_landed_unit NUMERIC(14, 4);
  v_wac_after NUMERIC(14, 4);
  v_receipt_purchase_total NUMERIC(14, 4) := 0;
  v_unreceived_count INTEGER := 0;
  v_budget_to_convert NUMERIC(14, 4) := 0;
  v_budget_overage NUMERIC(14, 4) := 0;
  v_receipt_est_total NUMERIC(14, 4) := 0;
BEGIN
  SELECT * INTO v_receipt
  FROM public.purchase_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Receipt not found';
  END IF;

  IF v_receipt.status = 'CONFIRMED' THEN
    RAISE EXCEPTION 'CONFLICT_DUPLICATE: Receipt already confirmed';
  END IF;

  IF p_is_variance_approval THEN
    SELECT COALESCE(SUM(received_qty_pcs * received_unit_cost_usd), 0) INTO v_receipt_est_total
    FROM public.purchase_receipt_items
    WHERE receipt_id = p_receipt_id;

    PERFORM public.assert_self_approval_allowed(
      p_actor_user_id,
      v_receipt.received_by,
      v_receipt_est_total,
      FALSE
    );
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = v_receipt.purchase_order_id
  FOR UPDATE;

  IF v_po.status NOT IN ('APPROVED', 'PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Purchase order is not open for receiving';
  END IF;

  FOR v_item IN
    SELECT * FROM public.purchase_receipt_items WHERE receipt_id = p_receipt_id ORDER BY created_at ASC
  LOOP
    SELECT * INTO v_po_item
    FROM public.purchase_order_items
    WHERE id = v_item.purchase_order_item_id
    FOR UPDATE;

    IF v_po_item.received_qty_pcs + v_item.received_qty_pcs > v_po_item.ordered_qty_pcs THEN
      RAISE EXCEPTION 'OVER_RECEIVING_FORBIDDEN: Receiving (%) exceeds remaining ordered quantity (%)',
        v_item.received_qty_pcs, (v_po_item.ordered_qty_pcs - v_po_item.received_qty_pcs);
    END IF;

    SELECT * INTO v_variant
    FROM public.product_variants
    WHERE id = v_item.variant_id
    FOR UPDATE;

    SELECT COALESCE(SUM(quantity_pcs), 0)::INTEGER INTO v_existing_qty
    FROM public.inventory_balances
    WHERE variant_id = v_item.variant_id
      AND warehouse_id = v_receipt.warehouse_id
      AND stock_condition = 'AVAILABLE';

    v_wac_before := COALESCE(v_variant.current_wac_usd, 0);
    v_landed_unit := ROUND(
      ((v_item.received_qty_pcs * v_item.received_unit_cost_usd) + v_item.allocated_shipping_usd + v_item.allocated_additional_usd)
      / v_item.received_qty_pcs,
      4
    );

    IF v_existing_qty <= 0 THEN
      v_wac_after := v_landed_unit;
    ELSE
      v_wac_after := ROUND(
        ((v_existing_qty * v_wac_before) + (v_item.received_qty_pcs * v_landed_unit))
        / (v_existing_qty + v_item.received_qty_pcs),
        4
      );
    END IF;

    UPDATE public.purchase_receipt_items
    SET landed_unit_cost_usd = v_landed_unit
    WHERE id = v_item.id;

    UPDATE public.purchase_order_items
    SET received_qty_pcs = received_qty_pcs + v_item.received_qty_pcs,
        updated_at = NOW()
    WHERE id = v_po_item.id;

    PERFORM public.apply_stock_movement(
      v_item.variant_id,
      v_receipt.warehouse_id,
      v_item.location_id,
      'AVAILABLE',
      'PURCHASE_IN',
      v_item.received_qty_pcs,
      v_landed_unit,
      v_receipt.fx_rate_snapshot,
      'PURCHASE_RECEIPT',
      v_receipt.id,
      v_receipt.receipt_number,
      NULL,
      jsonb_build_object('po_number', v_po.po_number, 'receipt_number', v_receipt.receipt_number),
      'PO Receiving: ' || v_po.po_number,
      p_actor_user_id
    );

    UPDATE public.product_variants
    SET current_wac_usd = v_wac_after,
        updated_at = NOW()
    WHERE id = v_item.variant_id;

    UPDATE public.inventory_balances
    SET wac_usd_snapshot = v_wac_after,
        updated_at = NOW()
    WHERE variant_id = v_item.variant_id
      AND warehouse_id = v_receipt.warehouse_id
      AND stock_condition = 'AVAILABLE';

    INSERT INTO public.variant_wac_history (
      variant_id, warehouse_id, receipt_id,
      purchase_cost_usd, shipping_cost_usd, additional_cost_usd, fx_rate_snapshot,
      allocated_unit_cost_usd, wac_before_usd, wac_after_usd,
      qty_before_pcs, qty_received_pcs, created_by
    ) VALUES (
      v_item.variant_id, v_receipt.warehouse_id, v_receipt.id,
      ROUND(v_item.received_qty_pcs * v_item.received_unit_cost_usd, 4),
      v_item.allocated_shipping_usd,
      v_item.allocated_additional_usd,
      v_receipt.fx_rate_snapshot,
      v_landed_unit,
      v_wac_before,
      v_wac_after,
      v_existing_qty,
      v_item.received_qty_pcs,
      p_actor_user_id
    );

    v_receipt_purchase_total := v_receipt_purchase_total + ROUND(v_item.received_qty_pcs * v_item.received_unit_cost_usd, 4);
  END LOOP;

  IF v_receipt_purchase_total > 0 THEN
    INSERT INTO public.supplier_ledger_entries (
      supplier_id, entry_type, reference_type, reference_id, reference_number,
      amount_usd, currency_code, fx_rate_snapshot, notes, created_by
    ) VALUES (
      v_po.supplier_id, 'RECEIPT_PAYABLE', 'PURCHASE_RECEIPT', v_receipt.id, v_receipt.receipt_number,
      v_receipt_purchase_total, v_po.currency_code, v_receipt.fx_rate_snapshot,
      'Goods received under PO ' || v_po.po_number, p_actor_user_id
    );
  END IF;

  IF v_po.budget_id IS NOT NULL THEN
    SELECT * INTO v_budget
    FROM public.purchase_budgets
    WHERE id = v_po.budget_id
    FOR UPDATE;

    IF FOUND THEN
      v_budget_to_convert := LEAST(v_po.reserved_budget_usd, v_receipt_purchase_total);
      v_budget_overage := GREATEST(0, v_receipt_purchase_total - v_budget_to_convert);

      IF (v_budget.actual_spend_usd + v_receipt_purchase_total + GREATEST(0, v_budget.reserved_amount_usd - v_budget_to_convert)) > (v_budget.total_budget_usd + 0.001) THEN
        RAISE EXCEPTION 'BUDGET_EXCEEDED: Confirmed receipt spend exceeds remaining budget capacity';
      END IF;

      UPDATE public.purchase_budgets
      SET reserved_amount_usd = GREATEST(0, reserved_amount_usd - v_budget_to_convert),
          actual_spend_usd = actual_spend_usd + v_receipt_purchase_total,
          updated_at = NOW()
      WHERE id = v_budget.id;

      UPDATE public.purchase_orders
      SET reserved_budget_usd = GREATEST(0, reserved_budget_usd - v_budget_to_convert)
      WHERE id = v_po.id;
    END IF;
  END IF;

  SELECT COUNT(*) INTO v_unreceived_count
  FROM public.purchase_order_items
  WHERE purchase_order_id = v_po.id
    AND received_qty_pcs < ordered_qty_pcs;

  UPDATE public.purchase_orders
  SET status = CASE WHEN v_unreceived_count = 0 THEN 'RECEIVED'::public.purchase_order_status ELSE 'PARTIALLY_RECEIVED'::public.purchase_order_status END,
      updated_at = NOW()
  WHERE id = v_po.id
  RETURNING status INTO po_status;

  UPDATE public.purchase_receipts
  SET status = 'CONFIRMED',
      approved_by = CASE WHEN p_is_variance_approval THEN p_actor_user_id ELSE approved_by END,
      approved_at = CASE WHEN p_is_variance_approval THEN NOW() ELSE approved_at END,
      confirmed_at = NOW()
  WHERE id = p_receipt_id
  RETURNING status INTO receipt_status;

  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_post_receipt_cost_adjustment(
  p_adjustment_id UUID,
  p_actor_user_id UUID
)
RETURNS TABLE(remaining_impact_usd NUMERIC, sold_cogs_impact_usd NUMERIC, wac_after_usd NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_adj public.post_receipt_cost_adjustments%ROWTYPE;
  v_receipt_item public.purchase_receipt_items%ROWTYPE;
  v_receipt public.purchase_receipts%ROWTYPE;
  v_variant public.product_variants%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_remaining_qty INTEGER;
  v_eff_remaining INTEGER;
  v_sold_qty INTEGER;
  v_delta NUMERIC(14, 4);
  v_rem_impact NUMERIC(14, 4);
  v_sold_impact NUMERIC(14, 4);
  v_wac_before NUMERIC(14, 4);
  v_wac_after NUMERIC(14, 4);
  v_total_received_impact NUMERIC(14, 4);
BEGIN
  SELECT * INTO v_adj
  FROM public.post_receipt_cost_adjustments
  WHERE id = p_adjustment_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Cost adjustment not found';
  END IF;

  IF v_adj.status <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'CONFLICT_DUPLICATE: Cost adjustment is already processed';
  END IF;

  v_delta := v_adj.new_unit_cost_usd - v_adj.old_unit_cost_usd;
  v_total_received_impact := ROUND(v_adj.received_qty_pcs * v_delta, 4);

  PERFORM public.assert_self_approval_allowed(
    p_actor_user_id,
    v_adj.requested_by,
    ABS(v_total_received_impact),
    FALSE
  );

  SELECT * INTO v_receipt_item FROM public.purchase_receipt_items WHERE id = v_adj.receipt_item_id;
  SELECT * INTO v_receipt FROM public.purchase_receipts WHERE id = v_receipt_item.receipt_id;
  SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_receipt.purchase_order_id;
  SELECT * INTO v_variant FROM public.product_variants WHERE id = v_adj.variant_id FOR UPDATE;

  SELECT COALESCE(SUM(quantity_pcs), 0)::INTEGER INTO v_remaining_qty
  FROM public.inventory_balances
  WHERE variant_id = v_adj.variant_id
    AND warehouse_id = v_receipt.warehouse_id
    AND stock_condition = 'AVAILABLE';

  v_eff_remaining := LEAST(v_remaining_qty, v_adj.received_qty_pcs);
  v_sold_qty := GREATEST(0, v_adj.received_qty_pcs - v_eff_remaining);
  v_rem_impact := ROUND(v_eff_remaining * v_delta, 4);
  v_sold_impact := ROUND(v_sold_qty * v_delta, 4);

  v_wac_before := COALESCE(v_variant.current_wac_usd, 0);
  IF v_remaining_qty > 0 THEN
    v_wac_after := GREATEST(0, ROUND(((v_remaining_qty * v_wac_before) + v_rem_impact) / v_remaining_qty, 4));
  ELSE
    v_wac_after := v_wac_before;
  END IF;

  UPDATE public.product_variants
  SET current_wac_usd = v_wac_after,
      updated_at = NOW()
  WHERE id = v_adj.variant_id;

  UPDATE public.inventory_balances
  SET wac_usd_snapshot = v_wac_after,
      updated_at = NOW()
  WHERE variant_id = v_adj.variant_id
    AND warehouse_id = v_receipt.warehouse_id
    AND stock_condition = 'AVAILABLE';

  INSERT INTO public.variant_wac_history (
    variant_id, warehouse_id, receipt_id, cost_adjustment_id,
    purchase_cost_usd, shipping_cost_usd, additional_cost_usd, fx_rate_snapshot,
    allocated_unit_cost_usd, wac_before_usd, wac_after_usd,
    qty_before_pcs, qty_received_pcs, created_by
  ) VALUES (
    v_adj.variant_id, v_receipt.warehouse_id, v_receipt.id, v_adj.id,
    v_rem_impact, 0, 0, v_receipt.fx_rate_snapshot,
    v_adj.new_unit_cost_usd, v_wac_before, v_wac_after,
    v_remaining_qty, 0, p_actor_user_id
  );

  IF v_total_received_impact <> 0 THEN
    INSERT INTO public.supplier_ledger_entries (
      supplier_id, entry_type, reference_type, reference_id, reference_number,
      amount_usd, currency_code, fx_rate_snapshot, notes, created_by
    ) VALUES (
      v_po.supplier_id, 'POST_COST_ADJUSTMENT', 'COST_ADJUSTMENT', v_adj.id, v_adj.adjustment_number,
      v_total_received_impact, v_po.currency_code, v_receipt.fx_rate_snapshot,
      'Post-receipt cost adjustment (' || v_adj.reason || ')', p_actor_user_id
    );
  END IF;

  UPDATE public.post_receipt_cost_adjustments
  SET remaining_qty_snapshot_pcs = v_eff_remaining,
      remaining_inventory_impact_usd = v_rem_impact,
      sold_cogs_impact_usd = v_sold_impact,
      status = 'APPROVED',
      approved_by = p_actor_user_id,
      approved_at = NOW()
  WHERE id = p_adjustment_id;

  remaining_impact_usd := v_rem_impact;
  sold_cogs_impact_usd := v_sold_impact;
  wac_after_usd := v_wac_after;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_or_execute_sale_void(
  p_void_request_id UUID,
  p_actor_user_id UUID,
  p_allow_auto_execute BOOLEAN DEFAULT FALSE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_void public.sale_void_requests%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_item RECORD;
  v_remaining_qty INTEGER;
BEGIN
  SELECT * INTO v_void
  FROM public.sale_void_requests
  WHERE id = p_void_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Void request not found';
  END IF;

  IF v_void.status <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Void request has already been processed';
  END IF;

  PERFORM public.assert_self_approval_allowed(
    p_actor_user_id,
    v_void.requested_by,
    v_void.sale_total_usd,
    p_allow_auto_execute
  );

  SELECT * INTO v_sale FROM public.sales WHERE id = v_void.sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.status = 'VOIDED' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Sale invoice is already voided';
  END IF;

  FOR v_item IN SELECT * FROM public.sale_items WHERE sale_id = v_sale.id
  LOOP
    v_remaining_qty := v_item.quantity_pcs - v_item.returned_qty_pcs;
    IF v_remaining_qty > 0 THEN
      PERFORM public.apply_stock_movement(
        v_item.variant_id,
        v_sale.warehouse_id,
        v_item.location_id,
        'AVAILABLE',
        'VOID_RESTORE_IN',
        v_remaining_qty,
        v_item.cost_wac_usd_snapshot,
        v_sale.fx_rate_snapshot,
        'SALE_VOID',
        v_void.id,
        v_void.void_number,
        NULL,
        jsonb_build_object('invoice_number', v_sale.invoice_number, 'reason', v_void.reason),
        'Sale void reversal: ' || v_sale.invoice_number,
        p_actor_user_id
      );
    END IF;
  END LOOP;

  IF v_sale.customer_id IS NOT NULL AND v_sale.outstanding_usd > 0 THEN
    UPDATE public.customers
    SET outstanding_balance_usd = GREATEST(0, outstanding_balance_usd - v_sale.outstanding_usd),
        updated_at = NOW()
    WHERE id = v_sale.customer_id;

    INSERT INTO public.customer_ledger_entries (
      customer_id, entry_type, reference_type, reference_id, reference_number,
      amount_usd, currency_code, fx_rate_snapshot, notes, created_by
    ) VALUES (
      v_sale.customer_id, 'VOID_REVERSAL', 'SALE_VOID', v_void.id, v_void.void_number,
      -v_sale.outstanding_usd, v_sale.currency_code, v_sale.fx_rate_snapshot,
      'Void reversal for invoice ' || v_sale.invoice_number, p_actor_user_id
    );
  END IF;

  UPDATE public.sales
  SET status = 'VOIDED',
      outstanding_usd = 0,
      voided_by = p_actor_user_id,
      voided_at = NOW(),
      updated_at = NOW()
  WHERE id = v_sale.id;

  UPDATE public.sale_void_requests
  SET status = 'APPROVED',
      approved_by = CASE
        WHEN p_allow_auto_execute
             AND v_void.requested_by = p_actor_user_id
             AND NOT public.is_active_admin(p_actor_user_id)
          THEN NULL
        ELSE p_actor_user_id
      END,
      approved_at = NOW()
  WHERE id = v_void.id;

  RETURN v_sale.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_expense_atomic(
  p_expense_id UUID,
  p_actor_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_exp public.expenses%ROWTYPE;
  v_cat public.expense_categories%ROWTYPE;
  v_journal_id UUID;
BEGIN
  SELECT * INTO v_exp
  FROM public.expenses
  WHERE id = p_expense_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Expense record not found';
  END IF;

  PERFORM public.assert_self_approval_allowed(p_actor_user_id, v_exp.requested_by, v_exp.amount_usd, FALSE);

  IF v_exp.status NOT IN ('DRAFT', 'SUBMITTED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only DRAFT or SUBMITTED expenses can be approved';
  END IF;

  SELECT * INTO v_cat FROM public.expense_categories WHERE id = v_exp.category_id;

  UPDATE public.expenses
  SET status = 'APPROVED',
      outstanding_usd = v_exp.amount_usd,
      approved_by = p_actor_user_id,
      approved_at = NOW(),
      updated_at = NOW()
  WHERE id = p_expense_id;

  v_journal_id := public.post_balanced_journal_entry(
    'EXPENSE'::public.journal_source_type,
    'EXPENSE_APPROVAL:' || v_exp.id::TEXT,
    v_exp.expense_date,
    v_exp.expense_number,
    'Approved expense: ' || v_exp.title_en,
    v_exp.currency_code,
    v_exp.fx_rate_snapshot,
    jsonb_build_array(
      jsonb_build_object(
        'accountCode', COALESCE(v_cat.ledger_account_code, '6190'),
        'debitUsd', v_exp.amount_usd,
        'creditUsd', 0,
        'originalCurrency', v_exp.currency_code,
        'originalAmount', v_exp.amount_original,
        'memo', v_exp.title_en
      ),
      jsonb_build_object(
        'accountCode', '2030',
        'debitUsd', 0,
        'creditUsd', v_exp.amount_usd,
        'originalCurrency', v_exp.currency_code,
        'originalAmount', v_exp.amount_original,
        'memo', 'Accrued payable for ' || v_exp.expense_number
      )
    ),
    p_actor_user_id,
    jsonb_build_object('expenseId', v_exp.id::TEXT)
  );

  RETURN v_journal_id;
END;
$$;

-- Trigger enforcement across all 10 approval tables
CREATE OR REPLACE FUNCTION public.enforce_non_admin_self_approval_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requester_col TEXT := TG_ARGV[0];
  v_requester_id UUID;
  v_amount_usd NUMERIC(14, 4) := 0;
  v_rec_json JSONB;
BEGIN
  IF NEW.approved_by IS NULL THEN
    RETURN NEW;
  END IF;

  v_rec_json := to_jsonb(NEW);
  v_requester_id := NULLIF(v_rec_json->>v_requester_col, '')::UUID;

  IF v_requester_id IS NULL OR NEW.approved_by <> v_requester_id THEN
    RETURN NEW;
  END IF;

  IF NOT public.is_active_admin(NEW.approved_by) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Non-admin user (%) cannot self-approve record in %',
      NEW.approved_by, TG_TABLE_NAME;
  END IF;

  IF TG_TABLE_NAME = 'purchase_orders' THEN
    v_amount_usd := COALESCE((v_rec_json->>'subtotal_usd')::NUMERIC, 0);
  ELSIF TG_TABLE_NAME = 'purchase_order_revisions' THEN
    v_amount_usd := GREATEST(
      COALESCE((v_rec_json->>'proposed_subtotal_usd')::NUMERIC, 0),
      ABS(
        COALESCE((v_rec_json->>'proposed_subtotal_usd')::NUMERIC, 0) -
        COALESCE((v_rec_json->>'previous_subtotal_usd')::NUMERIC, 0)
      )
    );
  ELSIF TG_TABLE_NAME = 'expenses' THEN
    v_amount_usd := COALESCE((v_rec_json->>'amount_usd')::NUMERIC, 0);
  ELSIF TG_TABLE_NAME = 'sale_void_requests' THEN
    v_amount_usd := COALESCE((v_rec_json->>'sale_total_usd')::NUMERIC, 0);
  ELSIF TG_TABLE_NAME = 'stock_adjustments' THEN
    v_amount_usd := GREATEST(
      COALESCE((v_rec_json->>'total_shortage_usd')::NUMERIC, 0),
      COALESCE((v_rec_json->>'total_surplus_usd')::NUMERIC, 0)
    );
  ELSIF TG_TABLE_NAME = 'repair_requests' THEN
    v_amount_usd := GREATEST(
      COALESCE((v_rec_json->>'actual_repair_cost_usd')::NUMERIC, 0),
      COALESCE((v_rec_json->>'estimated_repair_cost_usd')::NUMERIC, 0)
    );
  ELSIF TG_TABLE_NAME = 'lost_stock_recoveries' THEN
    v_amount_usd := ROUND(
      COALESCE((v_rec_json->>'quantity_pcs')::NUMERIC, 0) *
      COALESCE((v_rec_json->>'restored_cost_usd_snapshot')::NUMERIC, 0),
      4
    );
  ELSIF TG_TABLE_NAME = 'post_receipt_cost_adjustments' THEN
    v_amount_usd := ABS(
      ROUND(
        COALESCE((v_rec_json->>'received_qty_pcs')::NUMERIC, 0) *
        (
          COALESCE((v_rec_json->>'new_unit_cost_usd')::NUMERIC, 0) -
          COALESCE((v_rec_json->>'old_unit_cost_usd')::NUMERIC, 0)
        ),
        4
      )
    );
  ELSIF TG_TABLE_NAME = 'purchase_receipts' THEN
    SELECT COALESCE(SUM(pri.received_qty_pcs * pri.received_unit_cost_usd), 0)
    INTO v_amount_usd
    FROM public.purchase_receipt_items pri
    WHERE pri.receipt_id = (v_rec_json->>'id')::UUID;
  ELSIF TG_TABLE_NAME = 'stock_count_sessions' THEN
    SELECT COALESCE(SUM(ABS(sci.variance_pcs) * sci.unit_wac_usd_snapshot), 0)
    INTO v_amount_usd
    FROM public.stock_count_items sci
    WHERE sci.session_id = (v_rec_json->>'id')::UUID;
  END IF;

  PERFORM public.assert_self_approval_allowed(
    NEW.approved_by,
    v_requester_id,
    v_amount_usd,
    FALSE
  );

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_non_admin_self_approval_guard()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_non_admin_self_approval_guard()
  TO service_role;

-- ============================================================================
-- 3. P2 — Bootstrap DB Guard & Migration Diagnostic
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.admin_bootstrap_state (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  claimed_by UUID NULL REFERENCES public.user_profiles(id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_bootstrap_state ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.claim_admin_bootstrap_guard(
  p_action TEXT DEFAULT 'ACQUIRE',
  p_user_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_admins INTEGER := 0;
  v_existing public.admin_bootstrap_state%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(88421001);

  IF p_action = 'RELEASE' THEN
    DELETE FROM public.admin_bootstrap_state
    WHERE id = 1
      AND claimed_by IS NULL;
    RETURN TRUE;
  END IF;

  IF p_action = 'FINALIZE' THEN
    INSERT INTO public.admin_bootstrap_state (id, claimed_by, claimed_at)
    VALUES (1, p_user_id, NOW())
    ON CONFLICT (id) DO UPDATE
    SET claimed_by = EXCLUDED.claimed_by,
        claimed_at = NOW();
    RETURN TRUE;
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_active_admins
  FROM public.user_profiles up
  JOIN public.roles r ON r.id = up.role_id
  WHERE r.role_key = 'admin'
    AND up.is_active = TRUE
    AND up.deleted_at IS NULL;

  IF v_active_admins > 0 THEN
    RAISE EXCEPTION 'AUTH_FORBIDDEN: Initial Admin account has already been claimed';
  END IF;

  SELECT * INTO v_existing
  FROM public.admin_bootstrap_state
  WHERE id = 1
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.claimed_by IS NOT NULL OR v_existing.claimed_at > (NOW() - INTERVAL '60 seconds') THEN
      RAISE EXCEPTION 'AUTH_FORBIDDEN: Initial Admin bootstrap is already claimed or in progress';
    END IF;
    DELETE FROM public.admin_bootstrap_state WHERE id = 1;
  END IF;

  INSERT INTO public.admin_bootstrap_state (id, claimed_by, claimed_at)
  VALUES (1, NULL, NOW());

  RETURN TRUE;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_admin_bootstrap_guard(TEXT, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_admin_bootstrap_guard(TEXT, UUID)
  TO service_role;

CREATE OR REPLACE FUNCTION public.get_applied_migration_count()
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER := 0;
BEGIN
  SELECT COUNT(*)::INTEGER INTO v_count
  FROM supabase_migrations.schema_migrations;
  RETURN COALESCE(v_count, 0);
EXCEPTION
  WHEN undefined_table OR invalid_schema_name OR insufficient_privilege THEN
    RETURN 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_applied_migration_count()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_applied_migration_count()
  TO service_role;

COMMIT;
