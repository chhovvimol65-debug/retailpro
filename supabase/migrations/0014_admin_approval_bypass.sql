-- ============================================================================
-- RetailPro — Migration 0014: Admin Privilege Auto-Approve & Self-Approval Bypass
-- Status: Staged locally for review before applying to live Supabase PostgreSQL
--
-- Scope:
--   1. Helper function public.is_active_admin(p_user_id UUID) verifying an active,
--      non-deleted user_profiles row linked to an active role_key = 'admin'.
--   2. Update RPCs to allow active 'admin' users to approve/confirm records they
--      created/requested while strictly preserving SELF_APPROVAL_FORBIDDEN for
--      all other roles (manager, cashier, stock_keeper, custom roles):
--        - public.approve_purchase_order
--        - public.confirm_purchase_receipt
--        - public.approve_post_receipt_cost_adjustment
--        - public.approve_or_execute_sale_void
--   3. Replace static table-level self-approval CHECK constraints across all
--      10 approval tables with BEFORE INSERT OR UPDATE role-aware triggers
--      (public.enforce_non_admin_self_approval_guard) so active 'admin' users
--      can self-approve/auto-approve while non-admins remain strictly blocked
--      at the database layer even on direct table writes.
-- ============================================================================

BEGIN;

-- 1. Active Admin check helper
CREATE OR REPLACE FUNCTION public.is_active_admin(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_profiles up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.id = p_user_id
      AND up.is_active = TRUE
      AND up.deleted_at IS NULL
      AND r.is_active = TRUE
      AND r.role_key = 'admin'
  );
$$;

-- 2. Approve PO and reserve purchase budget atomically (Admin self-approval bypass)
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

  IF v_po.created_by = p_actor_user_id AND NOT public.is_active_admin(p_actor_user_id) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: PO creator cannot approve own purchase order';
  END IF;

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

-- 3. Confirm Purchase Receipt atomically (Admin variance self-approval bypass)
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

  IF p_is_variance_approval
     AND v_receipt.received_by = p_actor_user_id
     AND NOT public.is_active_admin(p_actor_user_id) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Receipt creator cannot approve above-threshold cost variance';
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

-- 4. Approve Post-Receipt Cost Adjustment (Admin self-approval bypass)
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

  IF v_adj.requested_by = p_actor_user_id AND NOT public.is_active_admin(p_actor_user_id) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Requester cannot approve own cost adjustment';
  END IF;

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
  v_delta := v_adj.new_unit_cost_usd - v_adj.old_unit_cost_usd;
  v_rem_impact := ROUND(v_eff_remaining * v_delta, 4);
  v_sold_impact := ROUND(v_sold_qty * v_delta, 4);
  v_total_received_impact := ROUND(v_adj.received_qty_pcs * v_delta, 4);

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

-- 5. Atomic Sale Void (Admin self-approval & audit approved_by bypass)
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

  IF NOT p_allow_auto_execute
     AND v_void.requested_by = p_actor_user_id
     AND NOT public.is_active_admin(p_actor_user_id) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Requester cannot approve own void request';
  END IF;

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

-- 6. Approve Expense Atomically (Admin self-approval bypass)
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

  IF v_exp.requested_by = p_actor_user_id AND NOT public.is_active_admin(p_actor_user_id) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Requester cannot approve own expense';
  END IF;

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

-- Enforce service_role-only execution (consistent with 0007/0010/0013 hardening)
REVOKE EXECUTE ON FUNCTION public.is_active_admin(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_admin(UUID) TO service_role;

REVOKE EXECUTE ON FUNCTION public.approve_purchase_order(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_purchase_order(UUID, UUID) TO service_role;

REVOKE EXECUTE ON FUNCTION public.confirm_purchase_receipt(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_purchase_receipt(UUID, UUID, BOOLEAN) TO service_role;

REVOKE EXECUTE ON FUNCTION public.approve_post_receipt_cost_adjustment(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_post_receipt_cost_adjustment(UUID, UUID) TO service_role;

REVOKE EXECUTE ON FUNCTION public.approve_or_execute_sale_void(UUID, UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_or_execute_sale_void(UUID, UUID, BOOLEAN) TO service_role;

REVOKE EXECUTE ON FUNCTION public.approve_expense_atomic(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_expense_atomic(UUID, UUID) TO service_role;

-- 7. Replace static table-level self-approval CHECK constraints with role-aware triggers
DO $$
DECLARE
  v_constraint RECORD;
BEGIN
  FOR v_constraint IN
    SELECT
      n.nspname AS schema_name,
      c.relname AS table_name,
      con.conname AS constraint_name
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND con.contype = 'c'
      AND c.relname IN (
        'stock_count_sessions',
        'stock_adjustments',
        'repair_requests',
        'lost_stock_recoveries',
        'purchase_orders',
        'purchase_order_revisions',
        'purchase_receipts',
        'post_receipt_cost_adjustments',
        'sale_void_requests',
        'expenses'
      )
      AND pg_get_constraintdef(con.oid) ~* 'approved_by'
      AND pg_get_constraintdef(con.oid) ~* '(created_by|requested_by|received_by)'
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.%I DROP CONSTRAINT IF EXISTS %I',
      v_constraint.schema_name,
      v_constraint.table_name,
      v_constraint.constraint_name
    );
  END LOOP;
END
$$;

CREATE OR REPLACE FUNCTION public.enforce_non_admin_self_approval_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_requester_col TEXT := TG_ARGV[0];
  v_requester_id UUID;
BEGIN
  IF NEW.approved_by IS NULL THEN
    RETURN NEW;
  END IF;

  v_requester_id := NULLIF(to_jsonb(NEW)->>v_requester_col, '')::UUID;

  IF v_requester_id IS NOT NULL
     AND NEW.approved_by = v_requester_id
     AND NOT public.is_active_admin(NEW.approved_by) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Non-admin user (%) cannot self-approve record in %',
      NEW.approved_by, TG_TABLE_NAME;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_count_sessions_self_approval_guard ON public.stock_count_sessions;
CREATE TRIGGER trg_stock_count_sessions_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.stock_count_sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('created_by');

DROP TRIGGER IF EXISTS trg_stock_adjustments_self_approval_guard ON public.stock_adjustments;
CREATE TRIGGER trg_stock_adjustments_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.stock_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

DROP TRIGGER IF EXISTS trg_repair_requests_self_approval_guard ON public.repair_requests;
CREATE TRIGGER trg_repair_requests_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.repair_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

DROP TRIGGER IF EXISTS trg_lost_stock_recoveries_self_approval_guard ON public.lost_stock_recoveries;
CREATE TRIGGER trg_lost_stock_recoveries_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.lost_stock_recoveries
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

DROP TRIGGER IF EXISTS trg_purchase_orders_self_approval_guard ON public.purchase_orders;
CREATE TRIGGER trg_purchase_orders_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.purchase_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('created_by');

DROP TRIGGER IF EXISTS trg_purchase_order_revisions_self_approval_guard ON public.purchase_order_revisions;
CREATE TRIGGER trg_purchase_order_revisions_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.purchase_order_revisions
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

DROP TRIGGER IF EXISTS trg_purchase_receipts_self_approval_guard ON public.purchase_receipts;
CREATE TRIGGER trg_purchase_receipts_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.purchase_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('received_by');

DROP TRIGGER IF EXISTS trg_post_cost_adj_self_approval_guard ON public.post_receipt_cost_adjustments;
CREATE TRIGGER trg_post_cost_adj_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.post_receipt_cost_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

DROP TRIGGER IF EXISTS trg_sale_void_requests_self_approval_guard ON public.sale_void_requests;
CREATE TRIGGER trg_sale_void_requests_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.sale_void_requests
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

DROP TRIGGER IF EXISTS trg_expenses_self_approval_guard ON public.expenses;
CREATE TRIGGER trg_expenses_self_approval_guard
  BEFORE INSERT OR UPDATE ON public.expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_non_admin_self_approval_guard('requested_by');

REVOKE EXECUTE ON FUNCTION public.enforce_non_admin_self_approval_guard() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_non_admin_self_approval_guard() TO service_role;

COMMIT;
