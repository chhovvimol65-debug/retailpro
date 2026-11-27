-- ============================================================================
-- RetailPro Phase 4 Migration — Purchase & Shipping Management
-- File: supabase/migrations/0003_phase4_purchase_shipping.sql
-- Status: Staged locally for review prior to execution in Supabase SQL Editor
--
-- Scope (100% additive; preserves all Phase 1, Phase 2 & Phase 3 tables/data):
--   1. Phase 4 Enumerations
--   2. Suppliers & Immutable Supplier Ledger Entries
--   3. Purchase Budgets (Monthly / Quarterly / Annual, Category or Total)
--   4. Purchase Orders, Items & Non-Overlapping Revisions
--   5. Cost Variance Rules (Supplier / Category / Product / Default)
--   6. Shipping Providers, Shipments (Shop/Supplier/Shared), Partial Payments & Additional Charges
--   7. Purchase Receipts, Receipt Items, Landed Cost Allocations & Immutable WAC History
--   8. Post-Receipt Cost Adjustments & Purchase Returns
--   9. Atomic PostgreSQL RPCs (Approve PO, Early Close/Cancel, Confirm Receiving + WAC, Cost Adjustment, Purchase Return)
--  10. Row-Level Security Policies
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Enumerations
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'budget_period_type') THEN
    CREATE TYPE public.budget_period_type AS ENUM ('MONTHLY', 'QUARTERLY', 'ANNUAL');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'purchase_order_status') THEN
    CREATE TYPE public.purchase_order_status AS ENUM (
      'DRAFT',
      'SUBMITTED',
      'APPROVED',
      'PARTIALLY_RECEIVED',
      'RECEIVED',
      'CLOSED_EARLY',
      'REJECTED',
      'CANCELLED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'po_revision_status') THEN
    CREATE TYPE public.po_revision_status AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'variance_rule_scope') THEN
    CREATE TYPE public.variance_rule_scope AS ENUM ('DEFAULT', 'SUPPLIER', 'CATEGORY', 'PRODUCT');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'shipment_delivery_status') THEN
    CREATE TYPE public.shipment_delivery_status AS ENUM (
      'PENDING',
      'IN_TRANSIT',
      'ARRIVED',
      'DELIVERED',
      'CANCELLED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'shipping_responsibility') THEN
    CREATE TYPE public.shipping_responsibility AS ENUM ('SHOP', 'SUPPLIER', 'SHARED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'cost_allocation_method') THEN
    CREATE TYPE public.cost_allocation_method AS ENUM ('BY_QTY', 'BY_VALUE', 'BY_WEIGHT');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'additional_charge_type') THEN
    CREATE TYPE public.additional_charge_type AS ENUM (
      'PACKAGING',
      'LOADING',
      'UNLOADING',
      'HANDLING',
      'OTHER'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'purchase_receipt_status') THEN
    CREATE TYPE public.purchase_receipt_status AS ENUM (
      'PENDING_VARIANCE_APPROVAL',
      'CONFIRMED',
      'REJECTED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'cost_adjustment_status') THEN
    CREATE TYPE public.cost_adjustment_status AS ENUM (
      'PENDING_APPROVAL',
      'APPROVED',
      'REJECTED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'supplier_ledger_entry_type') THEN
    CREATE TYPE public.supplier_ledger_entry_type AS ENUM (
      'RECEIPT_PAYABLE',
      'PURCHASE_RETURN_REDUCTION',
      'POST_COST_ADJUSTMENT',
      'SUPPLIER_PAYMENT'
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Suppliers & Immutable Supplier Ledger
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  contact_name TEXT,
  phone TEXT,
  email TEXT,
  address_en TEXT,
  address_km TEXT,
  payment_terms_days INTEGER NOT NULL DEFAULT 0 CHECK (payment_terms_days >= 0),
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT suppliers_code_unique UNIQUE (code)
);

CREATE INDEX IF NOT EXISTS idx_suppliers_active ON public.suppliers(is_active);

CREATE TABLE IF NOT EXISTS public.supplier_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id),
  entry_type public.supplier_ledger_entry_type NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id UUID,
  reference_number TEXT,
  amount_usd NUMERIC(14, 4) NOT NULL,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000,
  notes TEXT,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_supplier_ledger_supplier ON public.supplier_ledger_entries(supplier_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.prevent_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only and immutable', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_supplier_ledger_immutable ON public.supplier_ledger_entries;
CREATE TRIGGER trg_supplier_ledger_immutable
  BEFORE UPDATE OR DELETE ON public.supplier_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_mutation();

-- ----------------------------------------------------------------------------
-- 3. Purchase Budgets
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.purchase_budgets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  period_type public.budget_period_type NOT NULL,
  period_year INTEGER NOT NULL CHECK (period_year BETWEEN 2024 AND 2100),
  period_number INTEGER NOT NULL CHECK (period_number BETWEEN 1 AND 12),
  category_id UUID REFERENCES public.categories(id),
  total_budget_usd NUMERIC(14, 4) NOT NULL CHECK (total_budget_usd >= 0),
  reserved_amount_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (reserved_amount_usd >= 0),
  actual_spend_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (actual_spend_usd >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_budgets_not_exceeded CHECK (reserved_amount_usd + actual_spend_usd <= total_budget_usd + 0.0001)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_purchase_budgets_unique_scope
  ON public.purchase_budgets (period_type, period_year, period_number, COALESCE(category_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ----------------------------------------------------------------------------
-- 4. Purchase Orders, Items & Revisions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.purchase_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number TEXT NOT NULL,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id),
  assigned_buyer_id UUID REFERENCES public.user_profiles(id),
  budget_id UUID REFERENCES public.purchase_budgets(id),
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  status public.purchase_order_status NOT NULL DEFAULT 'DRAFT',
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  subtotal_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (subtotal_usd >= 0),
  reserved_budget_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (reserved_budget_usd >= 0),
  expected_delivery_date DATE,
  notes TEXT,
  attachment_url TEXT,
  revision_number INTEGER NOT NULL DEFAULT 1 CHECK (revision_number >= 1),
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  submitted_by UUID REFERENCES public.user_profiles(id),
  submitted_at TIMESTAMPTZ,
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  rejected_by UUID REFERENCES public.user_profiles(id),
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  closed_by UUID REFERENCES public.user_profiles(id),
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_orders_number_unique UNIQUE (po_number),
  CONSTRAINT po_no_self_approve CHECK (approved_by IS NULL OR approved_by <> created_by)
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_supplier ON public.purchase_orders(supplier_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON public.purchase_orders(status);

CREATE TABLE IF NOT EXISTS public.purchase_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  ordered_qty_pcs INTEGER NOT NULL CHECK (ordered_qty_pcs > 0),
  received_qty_pcs INTEGER NOT NULL DEFAULT 0 CHECK (received_qty_pcs >= 0),
  returned_qty_pcs INTEGER NOT NULL DEFAULT 0 CHECK (returned_qty_pcs >= 0),
  unit_cost_usd NUMERIC(14, 4) NOT NULL CHECK (unit_cost_usd >= 0),
  unit_cost_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (unit_cost_khr >= 0),
  line_total_usd NUMERIC(14, 4) NOT NULL CHECK (line_total_usd >= 0),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT po_items_unique_variant UNIQUE (purchase_order_id, variant_id),
  CONSTRAINT po_items_no_over_receive CHECK (received_qty_pcs <= ordered_qty_pcs),
  CONSTRAINT po_items_no_over_return CHECK (returned_qty_pcs <= received_qty_pcs)
);

CREATE TABLE IF NOT EXISTS public.purchase_order_revisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  revision_number INTEGER NOT NULL CHECK (revision_number >= 2),
  status public.po_revision_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  reason TEXT NOT NULL,
  previous_items JSONB NOT NULL,
  proposed_items JSONB NOT NULL,
  previous_subtotal_usd NUMERIC(14, 4) NOT NULL,
  proposed_subtotal_usd NUMERIC(14, 4) NOT NULL CHECK (proposed_subtotal_usd >= 0),
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT po_rev_no_self_approve CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

-- Prevent overlapping pending revisions on the same PO
CREATE UNIQUE INDEX IF NOT EXISTS idx_po_revisions_one_pending
  ON public.purchase_order_revisions (purchase_order_id)
  WHERE status = 'PENDING_APPROVAL';

-- ----------------------------------------------------------------------------
-- 5. Cost Variance Rules
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cost_variance_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  scope_type public.variance_rule_scope NOT NULL DEFAULT 'DEFAULT',
  supplier_id UUID REFERENCES public.suppliers(id),
  category_id UUID REFERENCES public.categories(id),
  product_id UUID REFERENCES public.products(id),
  pct_threshold NUMERIC(7, 2) NOT NULL DEFAULT 5.00 CHECK (pct_threshold >= 0),
  fixed_usd_threshold NUMERIC(14, 4) NOT NULL DEFAULT 2.0000 CHECK (fixed_usd_threshold >= 0),
  priority INTEGER NOT NULL DEFAULT 100,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 6. Shipping Providers, Shipments, Payments & Additional Charges
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.shipping_providers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shipping_providers_code_unique UNIQUE (code)
);

CREATE TABLE IF NOT EXISTS public.purchase_shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  shipping_provider_id UUID NOT NULL REFERENCES public.shipping_providers(id),
  tracking_number TEXT,
  expected_arrival_date DATE,
  delivery_status public.shipment_delivery_status NOT NULL DEFAULT 'PENDING',
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  total_charge_original NUMERIC(16, 4) NOT NULL CHECK (total_charge_original >= 0),
  total_charge_usd NUMERIC(14, 4) NOT NULL CHECK (total_charge_usd >= 0),
  responsibility public.shipping_responsibility NOT NULL DEFAULT 'SHOP',
  shop_share_pct NUMERIC(7, 4) NOT NULL DEFAULT 100.0000 CHECK (shop_share_pct BETWEEN 0 AND 100),
  shop_share_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (shop_share_usd >= 0),
  supplier_share_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (supplier_share_usd >= 0),
  allocation_method public.cost_allocation_method NOT NULL DEFAULT 'BY_QTY',
  paid_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (paid_usd >= 0),
  allocated_to_receipts_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (allocated_to_receipts_usd >= 0),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shipment_shares_balanced CHECK (ABS((shop_share_usd + supplier_share_usd) - total_charge_usd) <= 0.001),
  CONSTRAINT shipment_paid_within_shop_share CHECK (paid_usd <= shop_share_usd + 0.001)
);

CREATE INDEX IF NOT EXISTS idx_purchase_shipments_po ON public.purchase_shipments(purchase_order_id);

CREATE TABLE IF NOT EXISTS public.shipping_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id UUID NOT NULL REFERENCES public.purchase_shipments(id) ON DELETE CASCADE,
  payment_number TEXT NOT NULL,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  amount_original NUMERIC(16, 4) NOT NULL CHECK (amount_original > 0),
  amount_usd NUMERIC(14, 4) NOT NULL CHECK (amount_usd > 0),
  payment_method TEXT NOT NULL DEFAULT 'CASH',
  reference_no TEXT,
  notes TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shipping_payments_number_unique UNIQUE (payment_number)
);

CREATE TABLE IF NOT EXISTS public.purchase_additional_charges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id) ON DELETE CASCADE,
  charge_type public.additional_charge_type NOT NULL,
  description TEXT NOT NULL,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  amount_original NUMERIC(16, 4) NOT NULL CHECK (amount_original > 0),
  amount_usd NUMERIC(14, 4) NOT NULL CHECK (amount_usd > 0),
  include_in_inventory_cost BOOLEAN NOT NULL DEFAULT TRUE,
  allocation_method public.cost_allocation_method NOT NULL DEFAULT 'BY_QTY',
  allocated_to_receipts_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (allocated_to_receipts_usd >= 0),
  dedupe_key TEXT NOT NULL,
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT additional_charges_no_duplicate UNIQUE (purchase_order_id, dedupe_key)
);

-- ----------------------------------------------------------------------------
-- 7. Purchase Receipts, Landed Cost Allocations & WAC History
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.purchase_receipts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_number TEXT NOT NULL,
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id),
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  status public.purchase_receipt_status NOT NULL DEFAULT 'CONFIRMED',
  has_above_threshold_variance BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  received_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  confirmed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_receipts_number_unique UNIQUE (receipt_number),
  CONSTRAINT receipt_no_self_approve CHECK (approved_by IS NULL OR approved_by <> received_by)
);

CREATE INDEX IF NOT EXISTS idx_purchase_receipts_po ON public.purchase_receipts(purchase_order_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.purchase_receipt_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES public.purchase_receipts(id) ON DELETE CASCADE,
  purchase_order_item_id UUID NOT NULL REFERENCES public.purchase_order_items(id),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id),
  received_qty_pcs INTEGER NOT NULL CHECK (received_qty_pcs > 0),
  po_unit_cost_usd NUMERIC(14, 4) NOT NULL CHECK (po_unit_cost_usd >= 0),
  received_unit_cost_usd NUMERIC(14, 4) NOT NULL CHECK (received_unit_cost_usd >= 0),
  allocated_shipping_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (allocated_shipping_usd >= 0),
  allocated_additional_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (allocated_additional_usd >= 0),
  landed_unit_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (landed_unit_cost_usd >= 0),
  variance_pct NUMERIC(9, 4) NOT NULL DEFAULT 0,
  variance_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  exceeds_threshold BOOLEAN NOT NULL DEFAULT FALSE,
  applied_rule_snapshot JSONB,
  returned_qty_pcs INTEGER NOT NULL DEFAULT 0 CHECK (returned_qty_pcs >= 0 AND returned_qty_pcs <= received_qty_pcs),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.landed_cost_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id UUID NOT NULL REFERENCES public.purchase_receipts(id) ON DELETE CASCADE,
  source_type TEXT NOT NULL CHECK (source_type IN ('SHIPPING', 'ADDITIONAL_CHARGE')),
  source_id UUID NOT NULL,
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  allocation_method public.cost_allocation_method NOT NULL,
  allocated_amount_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (allocated_amount_usd >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.variant_wac_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  receipt_id UUID REFERENCES public.purchase_receipts(id),
  cost_adjustment_id UUID,
  purchase_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  shipping_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  additional_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000,
  allocated_unit_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  wac_before_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  wac_after_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  qty_before_pcs INTEGER NOT NULL DEFAULT 0,
  qty_received_pcs INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_variant_wac_history_variant ON public.variant_wac_history(variant_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_variant_wac_history_immutable ON public.variant_wac_history;
CREATE TRIGGER trg_variant_wac_history_immutable
  BEFORE UPDATE OR DELETE ON public.variant_wac_history
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_mutation();

-- ----------------------------------------------------------------------------
-- 8. Post-Receipt Cost Adjustments & Purchase Returns
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.post_receipt_cost_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  adjustment_number TEXT NOT NULL,
  receipt_item_id UUID NOT NULL REFERENCES public.purchase_receipt_items(id),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  old_unit_cost_usd NUMERIC(14, 4) NOT NULL CHECK (old_unit_cost_usd >= 0),
  new_unit_cost_usd NUMERIC(14, 4) NOT NULL CHECK (new_unit_cost_usd >= 0),
  received_qty_pcs INTEGER NOT NULL CHECK (received_qty_pcs > 0),
  remaining_qty_snapshot_pcs INTEGER NOT NULL DEFAULT 0 CHECK (remaining_qty_snapshot_pcs >= 0),
  remaining_inventory_impact_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  sold_cogs_impact_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status public.cost_adjustment_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT post_cost_adj_number_unique UNIQUE (adjustment_number),
  CONSTRAINT post_cost_adj_no_self_approve CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE TABLE IF NOT EXISTS public.purchase_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_number TEXT NOT NULL,
  purchase_order_id UUID NOT NULL REFERENCES public.purchase_orders(id),
  receipt_id UUID NOT NULL REFERENCES public.purchase_receipts(id),
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id),
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000,
  reason TEXT NOT NULL,
  total_refund_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (total_refund_usd >= 0),
  total_payable_reduction_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (total_payable_reduction_usd >= 0),
  status TEXT NOT NULL DEFAULT 'CONFIRMED',
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT purchase_returns_number_unique UNIQUE (return_number)
);

CREATE TABLE IF NOT EXISTS public.purchase_return_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_return_id UUID NOT NULL REFERENCES public.purchase_returns(id) ON DELETE CASCADE,
  receipt_item_id UUID NOT NULL REFERENCES public.purchase_receipt_items(id),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id),
  stock_condition public.stock_condition NOT NULL DEFAULT 'AVAILABLE',
  quantity_pcs INTEGER NOT NULL CHECK (quantity_pcs > 0),
  original_unit_cost_usd NUMERIC(14, 4) NOT NULL CHECK (original_unit_cost_usd >= 0),
  refund_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (refund_usd >= 0),
  payable_reduction_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (payable_reduction_usd >= 0)
);

-- ----------------------------------------------------------------------------
-- 9. Concurrency-Safe PostgreSQL Functions
-- ----------------------------------------------------------------------------

-- 9.1 Approve PO and reserve purchase budget atomically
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

  IF v_po.created_by = p_actor_user_id THEN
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

-- 9.2 Cancel or Early Close PO + release unreceived budget reservation
CREATE OR REPLACE FUNCTION public.close_or_cancel_purchase_order(
  p_po_id UUID,
  p_target_status public.purchase_order_status,
  p_actor_user_id UUID
)
RETURNS TABLE(po_status public.purchase_order_status, released_budget_usd NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_po public.purchase_orders%ROWTYPE;
  v_budget public.purchase_budgets%ROWTYPE;
  v_release NUMERIC(14, 4) := 0;
BEGIN
  IF p_target_status NOT IN ('CANCELLED', 'CLOSED_EARLY') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Target status must be CANCELLED or CLOSED_EARLY';
  END IF;

  SELECT * INTO v_po
  FROM public.purchase_orders
  WHERE id = p_po_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Purchase order not found';
  END IF;

  IF p_target_status = 'CANCELLED' AND v_po.status NOT IN ('DRAFT', 'SUBMITTED', 'APPROVED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Cannot cancel a purchase order that already has receipts';
  END IF;

  IF p_target_status = 'CLOSED_EARLY' AND v_po.status NOT IN ('APPROVED', 'PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only APPROVED or PARTIALLY_RECEIVED orders can be closed early';
  END IF;

  v_release := COALESCE(v_po.reserved_budget_usd, 0);
  IF v_po.budget_id IS NOT NULL AND v_release > 0 THEN
    SELECT * INTO v_budget
    FROM public.purchase_budgets
    WHERE id = v_po.budget_id
    FOR UPDATE;

    IF FOUND THEN
      UPDATE public.purchase_budgets
      SET reserved_amount_usd = GREATEST(0, reserved_amount_usd - v_release),
          updated_at = NOW()
      WHERE id = v_budget.id;
    END IF;
  END IF;

  UPDATE public.purchase_orders
  SET status = p_target_status,
      reserved_budget_usd = 0,
      closed_by = p_actor_user_id,
      closed_at = NOW(),
      updated_at = NOW()
  WHERE id = p_po_id
  RETURNING status INTO po_status;

  released_budget_usd := v_release;
  RETURN NEXT;
END;
$$;

-- 9.3 Confirm Purchase Receipt atomically: validate qty, lock balances, update WAC, post stock & ledger, settle budget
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

  IF p_is_variance_approval AND v_receipt.received_by = p_actor_user_id THEN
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

    -- Increment inventory balance + append immutable stock movement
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

    -- Update variant & warehouse balance WAC (without modifying past sales COGS)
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

    -- Immutable WAC history entry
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

  -- Append supplier payable ledger entry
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

  -- Convert reserved budget into actual spend on linked budget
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

-- 9.4 Approve Post-Receipt Cost Adjustment (separating remaining inventory vs already-sold COGS)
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

  IF v_adj.requested_by = p_actor_user_id THEN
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

-- 9.5 Create Purchase Return atomically (prevent over-return, preserve cost snapshots, reduce payables)
CREATE OR REPLACE FUNCTION public.create_purchase_return_atomic(
  p_return_number TEXT,
  p_receipt_id UUID,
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
  v_receipt public.purchase_receipts%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_return_id UUID;
  v_entry JSONB;
  v_receipt_item public.purchase_receipt_items%ROWTYPE;
  v_qty INTEGER;
  v_loc_id UUID;
  v_cond public.stock_condition;
  v_refund NUMERIC(14, 4);
  v_pay_red NUMERIC(14, 4);
  v_total_refund NUMERIC(14, 4) := 0;
  v_total_pay_red NUMERIC(14, 4) := 0;
BEGIN
  SELECT * INTO v_receipt FROM public.purchase_receipts WHERE id = p_receipt_id FOR UPDATE;
  IF NOT FOUND OR v_receipt.status <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Only confirmed receipts can be returned';
  END IF;

  SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_receipt.purchase_order_id FOR UPDATE;

  INSERT INTO public.purchase_returns (
    return_number, purchase_order_id, receipt_id, supplier_id, warehouse_id,
    fx_rate_snapshot, reason, created_by
  ) VALUES (
    p_return_number, v_po.id, v_receipt.id, v_po.supplier_id, v_receipt.warehouse_id,
    COALESCE(p_fx_rate_snapshot, v_receipt.fx_rate_snapshot), p_reason, p_actor_user_id
  ) RETURNING id INTO v_return_id;

  FOR v_entry IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    SELECT * INTO v_receipt_item
    FROM public.purchase_receipt_items
    WHERE id = (v_entry->>'receiptItemId')::UUID
      AND receipt_id = p_receipt_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Receipt item does not belong to selected receipt';
    END IF;

    v_qty := (v_entry->>'quantityPcs')::INTEGER;
    v_loc_id := COALESCE((v_entry->>'locationId')::UUID, v_receipt_item.location_id);
    v_cond := COALESCE((v_entry->>'stockCondition')::public.stock_condition, 'AVAILABLE'::public.stock_condition);
    v_refund := COALESCE((v_entry->>'refundUsd')::NUMERIC, 0);
    v_pay_red := COALESCE((v_entry->>'payableReductionUsd')::NUMERIC, ROUND(v_qty * v_receipt_item.received_unit_cost_usd, 4));

    IF v_qty <= 0 OR (v_receipt_item.returned_qty_pcs + v_qty) > v_receipt_item.received_qty_pcs THEN
      RAISE EXCEPTION 'OVER_RETURN_FORBIDDEN: Return qty (%) exceeds eligible received quantity (%)',
        v_qty, (v_receipt_item.received_qty_pcs - v_receipt_item.returned_qty_pcs);
    END IF;

    UPDATE public.purchase_receipt_items
    SET returned_qty_pcs = returned_qty_pcs + v_qty
    WHERE id = v_receipt_item.id;

    UPDATE public.purchase_order_items
    SET returned_qty_pcs = returned_qty_pcs + v_qty,
        updated_at = NOW()
    WHERE id = v_receipt_item.purchase_order_item_id;

    PERFORM public.apply_stock_movement(
      v_receipt_item.variant_id,
      v_receipt.warehouse_id,
      v_loc_id,
      v_cond,
      'PURCHASE_RETURN_OUT',
      -v_qty,
      v_receipt_item.landed_unit_cost_usd,
      COALESCE(p_fx_rate_snapshot, v_receipt.fx_rate_snapshot),
      'PURCHASE_RETURN',
      v_return_id,
      p_return_number,
      NULL,
      jsonb_build_object('receipt_number', v_receipt.receipt_number, 'reason', p_reason),
      'Purchase return: ' || p_return_number,
      p_actor_user_id
    );

    INSERT INTO public.purchase_return_items (
      purchase_return_id, receipt_item_id, variant_id, location_id,
      stock_condition, quantity_pcs, original_unit_cost_usd, refund_usd, payable_reduction_usd
    ) VALUES (
      v_return_id, v_receipt_item.id, v_receipt_item.variant_id, v_loc_id,
      v_cond, v_qty, v_receipt_item.landed_unit_cost_usd, v_refund, v_pay_red
    );

    v_total_refund := v_total_refund + v_refund;
    v_total_pay_red := v_total_pay_red + v_pay_red;
  END LOOP;

  UPDATE public.purchase_returns
  SET total_refund_usd = v_total_refund,
      total_payable_reduction_usd = v_total_pay_red
  WHERE id = v_return_id;

  IF v_total_pay_red > 0 THEN
    INSERT INTO public.supplier_ledger_entries (
      supplier_id, entry_type, reference_type, reference_id, reference_number,
      amount_usd, currency_code, fx_rate_snapshot, notes, created_by
    ) VALUES (
      v_po.supplier_id, 'PURCHASE_RETURN_REDUCTION', 'PURCHASE_RETURN', v_return_id, p_return_number,
      -v_total_pay_red, v_po.currency_code, COALESCE(p_fx_rate_snapshot, v_receipt.fx_rate_snapshot),
      'Payable reduction from purchase return ' || p_return_number, p_actor_user_id
    );
  END IF;

  RETURN v_return_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Row-Level Security Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cost_variance_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipping_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_shipments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipping_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_additional_charges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_receipt_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.landed_cost_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.variant_wac_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_receipt_cost_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_return_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS suppliers_select ON public.suppliers;
CREATE POLICY suppliers_select ON public.suppliers FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS supplier_ledger_select ON public.supplier_ledger_entries;
CREATE POLICY supplier_ledger_select ON public.supplier_ledger_entries FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_budgets_select ON public.purchase_budgets;
CREATE POLICY purchase_budgets_select ON public.purchase_budgets FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_orders_select ON public.purchase_orders;
CREATE POLICY purchase_orders_select ON public.purchase_orders FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_order_items_select ON public.purchase_order_items;
CREATE POLICY purchase_order_items_select ON public.purchase_order_items FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_order_revisions_select ON public.purchase_order_revisions;
CREATE POLICY purchase_order_revisions_select ON public.purchase_order_revisions FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS cost_variance_rules_select ON public.cost_variance_rules;
CREATE POLICY cost_variance_rules_select ON public.cost_variance_rules FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS shipping_providers_select ON public.shipping_providers;
CREATE POLICY shipping_providers_select ON public.shipping_providers FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_shipments_select ON public.purchase_shipments;
CREATE POLICY purchase_shipments_select ON public.purchase_shipments FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS shipping_payments_select ON public.shipping_payments;
CREATE POLICY shipping_payments_select ON public.shipping_payments FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_additional_charges_select ON public.purchase_additional_charges;
CREATE POLICY purchase_additional_charges_select ON public.purchase_additional_charges FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_receipts_select ON public.purchase_receipts;
CREATE POLICY purchase_receipts_select ON public.purchase_receipts FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_receipt_items_select ON public.purchase_receipt_items;
CREATE POLICY purchase_receipt_items_select ON public.purchase_receipt_items FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS landed_cost_allocations_select ON public.landed_cost_allocations;
CREATE POLICY landed_cost_allocations_select ON public.landed_cost_allocations FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS variant_wac_history_select ON public.variant_wac_history;
CREATE POLICY variant_wac_history_select ON public.variant_wac_history FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS post_receipt_cost_adjustments_select ON public.post_receipt_cost_adjustments;
CREATE POLICY post_receipt_cost_adjustments_select ON public.post_receipt_cost_adjustments FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_returns_select ON public.purchase_returns;
CREATE POLICY purchase_returns_select ON public.purchase_returns FOR SELECT USING (public.auth_user_has_permission('purchases.view'));
DROP POLICY IF EXISTS purchase_return_items_select ON public.purchase_return_items;
CREATE POLICY purchase_return_items_select ON public.purchase_return_items FOR SELECT USING (public.auth_user_has_permission('purchases.view'));

COMMIT;
