-- ============================================================================
-- RetailPro Phase 5 Migration — POS & Sales Management
-- File: supabase/migrations/0004_phase5_pos_sales.sql
-- Status: Staged locally for review prior to execution in Supabase SQL Editor
--
-- Scope (100% additive; preserves all Phase 1–4 tables & data):
--   1. Phase 5 Enumerations
--   2. Customers & Immutable Customer Debt/Payment Ledger
--   3. Role-Based Discount Limits, Void Thresholds & POS User Preferences
--   4. Cash Registers & Multi-Currency Cash Sessions (1 open session/register)
--   5. Held Carts (non-stock-deducting)
--   6. Atomic Sales, Sale Items (price + WAC snapshots), Sale Payments
--   7. Sales Returns & Threshold-Based Sales Void Requests
--   8. Concurrency-Safe PostgreSQL RPCs
--   9. Row-Level Security Policies
-- ============================================================================

BEGIN;

-- Ensure shared immutability helper exists even if prior phase ran earlier version
CREATE OR REPLACE FUNCTION public.prevent_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only and immutable', TG_TABLE_NAME;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Enumerations
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'customer_type') THEN
    CREATE TYPE public.customer_type AS ENUM ('RETAIL', 'WHOLESALE');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'customer_ledger_entry_type') THEN
    CREATE TYPE public.customer_ledger_entry_type AS ENUM (
      'SALE_DEBT',
      'SALE_PAYMENT',
      'SALES_RETURN_REDUCTION',
      'VOID_REVERSAL',
      'INVOICE_REALLOCATION',
      'MANUAL_ADJUSTMENT'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'pos_price_type') THEN
    CREATE TYPE public.pos_price_type AS ENUM ('RETAIL', 'WHOLESALE');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'pos_discount_type') THEN
    CREATE TYPE public.pos_discount_type AS ENUM ('NONE', 'PERCENTAGE', 'FIXED_AMOUNT');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'sale_status') THEN
    CREATE TYPE public.sale_status AS ENUM (
      'COMPLETED',
      'PARTIAL_PAID',
      'UNPAID',
      'VOID_PENDING',
      'VOIDED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'cash_session_status') THEN
    CREATE TYPE public.cash_session_status AS ENUM ('OPEN', 'CLOSED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'void_request_status') THEN
    CREATE TYPE public.void_request_status AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED');
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Customers & Immutable Customer Ledger
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_code TEXT NOT NULL,
  customer_type public.customer_type NOT NULL DEFAULT 'RETAIL',
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address_en TEXT,
  address_km TEXT,
  credit_limit_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (credit_limit_usd >= 0),
  outstanding_balance_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (outstanding_balance_usd >= 0),
  notes TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  updated_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT customers_code_unique UNIQUE (customer_code)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_customers_phone_nonempty
  ON public.customers (LOWER(TRIM(phone)))
  WHERE phone IS NOT NULL AND TRIM(phone) <> '';

CREATE INDEX IF NOT EXISTS idx_customers_active ON public.customers(is_active, customer_type);

CREATE TABLE IF NOT EXISTS public.customer_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES public.customers(id),
  entry_type public.customer_ledger_entry_type NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id UUID,
  reference_number TEXT,
  amount_usd NUMERIC(14, 4) NOT NULL,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  notes TEXT,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_ledger_customer
  ON public.customer_ledger_entries(customer_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_customer_ledger_immutable ON public.customer_ledger_entries;
CREATE TRIGGER trg_customer_ledger_immutable
  BEFORE UPDATE OR DELETE ON public.customer_ledger_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_mutation();

-- ----------------------------------------------------------------------------
-- 3. Role Discount Limits, Void Thresholds & POS User Preferences
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.role_discount_limits (
  role_id UUID PRIMARY KEY REFERENCES public.roles(id) ON DELETE CASCADE,
  max_discount_pct NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (max_discount_pct BETWEEN 0 AND 100),
  max_discount_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (max_discount_usd >= 0),
  allow_wholesale_price BOOLEAN NOT NULL DEFAULT FALSE,
  allow_credit_sale BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by UUID REFERENCES public.user_profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.void_approval_thresholds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_type TEXT NOT NULL CHECK (transaction_type IN ('SALE_VOID', 'SALES_RETURN')),
  role_id UUID REFERENCES public.roles(id) ON DELETE CASCADE,
  auto_approve_max_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (auto_approve_max_usd >= 0),
  requires_admin_above_usd NUMERIC(14, 4) NOT NULL DEFAULT 100 CHECK (requires_admin_above_usd >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES public.user_profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_void_threshold_scope
  ON public.void_approval_thresholds (
    transaction_type,
    COALESCE(role_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

CREATE TABLE IF NOT EXISTS public.pos_user_preferences (
  user_id UUID PRIMARY KEY REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  layout_mode TEXT NOT NULL DEFAULT 'GRID' CHECK (layout_mode IN ('GRID', 'LIST')),
  cart_position TEXT NOT NULL DEFAULT 'RIGHT' CHECK (cart_position IN ('RIGHT', 'LEFT')),
  default_price_type public.pos_price_type NOT NULL DEFAULT 'RETAIL',
  quick_actions JSONB NOT NULL DEFAULT '["HOLD_CART","RETAIL_WHOLESALE","OPEN_SESSION"]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 4. Cash Registers & Multi-Currency Cash Sessions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.cash_registers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT cash_registers_code_unique UNIQUE (code)
);

CREATE TABLE IF NOT EXISTS public.cash_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_number TEXT NOT NULL,
  register_id UUID NOT NULL REFERENCES public.cash_registers(id),
  status public.cash_session_status NOT NULL DEFAULT 'OPEN',
  opened_by UUID NOT NULL REFERENCES public.user_profiles(id),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  opening_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (opening_usd >= 0),
  opening_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (opening_khr >= 0),
  cash_in_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (cash_in_usd >= 0),
  cash_in_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (cash_in_khr >= 0),
  cash_out_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (cash_out_usd >= 0),
  cash_out_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (cash_out_khr >= 0),
  expected_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  expected_khr NUMERIC(16, 2) NOT NULL DEFAULT 0,
  actual_usd NUMERIC(14, 4),
  actual_khr NUMERIC(16, 2),
  difference_usd NUMERIC(14, 4),
  difference_khr NUMERIC(16, 2),
  closed_by UUID REFERENCES public.user_profiles(id),
  closed_at TIMESTAMPTZ,
  closing_notes TEXT,
  reviewed_by UUID REFERENCES public.user_profiles(id),
  reviewed_at TIMESTAMPTZ,
  review_notes TEXT,
  CONSTRAINT cash_sessions_number_unique UNIQUE (session_number)
);

-- Enforce single active OPEN session per register
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_open_session_per_register
  ON public.cash_sessions (register_id)
  WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS idx_cash_sessions_register_time
  ON public.cash_sessions(register_id, opened_at DESC);

-- ----------------------------------------------------------------------------
-- 5. Held Carts (No Stock Deduction)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.pos_held_carts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_label TEXT NOT NULL,
  cashier_user_id UUID NOT NULL REFERENCES public.user_profiles(id),
  customer_id UUID REFERENCES public.customers(id),
  price_type public.pos_price_type NOT NULL DEFAULT 'RETAIL',
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  discount_type public.pos_discount_type NOT NULL DEFAULT 'NONE',
  discount_value NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  notes TEXT,
  items JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'HELD' CHECK (status IN ('HELD', 'RESUMED', 'DISCARDED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pos_held_carts_cashier
  ON public.pos_held_carts(cashier_user_id, status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 6. Sales, Sale Items & Sale Payments
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  cash_session_id UUID REFERENCES public.cash_sessions(id),
  customer_id UUID REFERENCES public.customers(id),
  customer_name_snapshot TEXT NOT NULL,
  customer_phone_snapshot TEXT,
  customer_address_snapshot TEXT,
  price_type public.pos_price_type NOT NULL DEFAULT 'RETAIL',
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  subtotal_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (subtotal_usd >= 0),
  discount_type public.pos_discount_type NOT NULL DEFAULT 'NONE',
  discount_value NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  discount_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (discount_usd >= 0),
  total_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (total_usd >= 0),
  total_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_khr >= 0),
  paid_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (paid_usd >= 0),
  outstanding_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (outstanding_usd >= 0),
  status public.sale_status NOT NULL DEFAULT 'COMPLETED',
  notes TEXT,
  seller_id UUID NOT NULL REFERENCES public.user_profiles(id),
  seller_name_snapshot TEXT NOT NULL,
  voided_by UUID REFERENCES public.user_profiles(id),
  voided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sales_invoice_number_unique UNIQUE (invoice_number),
  CONSTRAINT sales_idempotency_unique UNIQUE (idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_sales_customer ON public.sales(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_status ON public.sales(status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.sale_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id),
  sku_snapshot TEXT NOT NULL,
  product_name_en_snapshot TEXT NOT NULL,
  product_name_km_snapshot TEXT NOT NULL,
  quantity_pcs INTEGER NOT NULL CHECK (quantity_pcs > 0),
  returned_qty_pcs INTEGER NOT NULL DEFAULT 0 CHECK (returned_qty_pcs >= 0),
  price_type public.pos_price_type NOT NULL DEFAULT 'RETAIL',
  unit_price_usd_snapshot NUMERIC(14, 4) NOT NULL CHECK (unit_price_usd_snapshot >= 0),
  unit_price_khr_snapshot NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (unit_price_khr_snapshot >= 0),
  cost_wac_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (cost_wac_usd_snapshot >= 0),
  line_total_usd NUMERIC(14, 4) NOT NULL CHECK (line_total_usd >= 0),
  line_total_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (line_total_khr >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sale_items_no_over_return CHECK (returned_qty_pcs <= quantity_pcs)
);

CREATE TABLE IF NOT EXISTS public.sale_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  payment_number TEXT NOT NULL,
  cash_session_id UUID REFERENCES public.cash_sessions(id),
  payment_method TEXT NOT NULL DEFAULT 'CASH',
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  amount_original NUMERIC(16, 4) NOT NULL CHECK (amount_original > 0),
  amount_usd NUMERIC(14, 4) NOT NULL CHECK (amount_usd > 0),
  reference_no TEXT,
  notes TEXT,
  received_by UUID NOT NULL REFERENCES public.user_profiles(id),
  paid_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sale_payments_number_unique UNIQUE (payment_number)
);

-- ----------------------------------------------------------------------------
-- 7. Sales Returns & Sales Void Requests
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sales_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_number TEXT NOT NULL,
  sale_id UUID NOT NULL REFERENCES public.sales(id),
  customer_id UUID REFERENCES public.customers(id),
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id),
  cash_session_id UUID REFERENCES public.cash_sessions(id),
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  reason TEXT NOT NULL,
  total_refund_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (total_refund_usd >= 0),
  total_debt_reduction_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (total_debt_reduction_usd >= 0),
  status TEXT NOT NULL DEFAULT 'CONFIRMED',
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sales_returns_number_unique UNIQUE (return_number)
);

CREATE TABLE IF NOT EXISTS public.sales_return_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sales_return_id UUID NOT NULL REFERENCES public.sales_returns(id) ON DELETE CASCADE,
  sale_item_id UUID NOT NULL REFERENCES public.sale_items(id),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id),
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id),
  stock_condition public.stock_condition NOT NULL DEFAULT 'AVAILABLE' CHECK (stock_condition IN ('AVAILABLE', 'DAMAGED')),
  quantity_pcs INTEGER NOT NULL CHECK (quantity_pcs > 0),
  unit_price_usd_snapshot NUMERIC(14, 4) NOT NULL CHECK (unit_price_usd_snapshot >= 0),
  original_cost_wac_usd_snapshot NUMERIC(14, 4) NOT NULL CHECK (original_cost_wac_usd_snapshot >= 0),
  refund_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (refund_usd >= 0),
  debt_reduction_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (debt_reduction_usd >= 0)
);

CREATE TABLE IF NOT EXISTS public.sale_void_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  void_number TEXT NOT NULL,
  sale_id UUID NOT NULL REFERENCES public.sales(id),
  reason TEXT NOT NULL,
  sale_total_usd NUMERIC(14, 4) NOT NULL CHECK (sale_total_usd >= 0),
  status public.void_request_status NOT NULL DEFAULT 'PENDING_APPROVAL',
  requires_admin_approval BOOLEAN NOT NULL DEFAULT TRUE,
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sale_void_number_unique UNIQUE (void_number),
  CONSTRAINT sale_void_no_self_approve CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_void_one_active
  ON public.sale_void_requests (sale_id)
  WHERE status IN ('PENDING_APPROVAL', 'APPROVED');

-- ----------------------------------------------------------------------------
-- 8. Concurrency-Safe PostgreSQL Functions
-- ----------------------------------------------------------------------------

-- 8.1 Open Cash Session (1 active session per register)
CREATE OR REPLACE FUNCTION public.open_cash_session(
  p_register_id UUID,
  p_session_number TEXT,
  p_opening_usd NUMERIC,
  p_opening_khr NUMERIC,
  p_actor_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session_id UUID;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.cash_registers WHERE id = p_register_id AND is_active = TRUE) THEN
    RAISE EXCEPTION 'NOT_FOUND: Active cash register not found';
  END IF;

  IF EXISTS (SELECT 1 FROM public.cash_sessions WHERE register_id = p_register_id AND status = 'OPEN') THEN
    RAISE EXCEPTION 'CASH_SESSION_ALREADY_OPEN: An active cash session is already open on this register';
  END IF;

  INSERT INTO public.cash_sessions (
    session_number, register_id, status, opened_by,
    opening_usd, opening_khr, expected_usd, expected_khr
  ) VALUES (
    p_session_number, p_register_id, 'OPEN', p_actor_user_id,
    GREATEST(0, COALESCE(p_opening_usd, 0)),
    GREATEST(0, COALESCE(p_opening_khr, 0)),
    GREATEST(0, COALESCE(p_opening_usd, 0)),
    GREATEST(0, COALESCE(p_opening_khr, 0))
  )
  RETURNING id INTO v_session_id;

  RETURN v_session_id;
END;
$$;

-- 8.2 Close Cash Session (prevent duplicate close; reconcile USD & KHR separately)
CREATE OR REPLACE FUNCTION public.close_cash_session(
  p_session_id UUID,
  p_actual_usd NUMERIC,
  p_actual_khr NUMERIC,
  p_closing_notes TEXT,
  p_actor_user_id UUID
)
RETURNS TABLE(expected_usd NUMERIC, expected_khr NUMERIC, difference_usd NUMERIC, difference_khr NUMERIC)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess public.cash_sessions%ROWTYPE;
  v_exp_usd NUMERIC(14, 4);
  v_exp_khr NUMERIC(16, 2);
  v_diff_usd NUMERIC(14, 4);
  v_diff_khr NUMERIC(16, 2);
BEGIN
  SELECT * INTO v_sess
  FROM public.cash_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Cash session not found';
  END IF;

  IF v_sess.status <> 'OPEN' THEN
    RAISE EXCEPTION 'CASH_SESSION_CLOSED: Cash session is already closed';
  END IF;

  v_exp_usd := ROUND(v_sess.opening_usd + v_sess.cash_in_usd - v_sess.cash_out_usd, 4);
  v_exp_khr := ROUND(v_sess.opening_khr + v_sess.cash_in_khr - v_sess.cash_out_khr, 2);
  v_diff_usd := ROUND(COALESCE(p_actual_usd, 0) - v_exp_usd, 4);
  v_diff_khr := ROUND(COALESCE(p_actual_khr, 0) - v_exp_khr, 2);

  UPDATE public.cash_sessions
  SET status = 'CLOSED',
      expected_usd = v_exp_usd,
      expected_khr = v_exp_khr,
      actual_usd = COALESCE(p_actual_usd, 0),
      actual_khr = COALESCE(p_actual_khr, 0),
      difference_usd = v_diff_usd,
      difference_khr = v_diff_khr,
      closed_by = p_actor_user_id,
      closed_at = NOW(),
      closing_notes = NULLIF(TRIM(COALESCE(p_closing_notes, '')), '')
  WHERE id = p_session_id;

  expected_usd := v_exp_usd;
  expected_khr := v_exp_khr;
  difference_usd := v_diff_usd;
  difference_khr := v_diff_khr;
  RETURN NEXT;
END;
$$;

-- 8.3 Atomic POS Checkout (Idempotent, Stock-Locked, Credit-Validated, WAC Snapshot)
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
  -- 1. Idempotency protection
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

  -- 5. Insert Sale Header
  INSERT INTO public.sales (
    invoice_number, idempotency_key, warehouse_id, cash_session_id,
    customer_id, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot,
    price_type, currency_code, fx_rate_snapshot,
    subtotal_usd, discount_type, discount_value, discount_usd, total_usd, total_khr,
    paid_usd, outstanding_usd, status, notes, seller_id, seller_name_snapshot
  ) VALUES (
    p_invoice_number, p_idempotency_key, p_warehouse_id, p_cash_session_id,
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
      p_invoice_number,
      NULL,
      jsonb_build_object('invoice_number', p_invoice_number, 'price_type', p_price_type),
      'POS Sale: ' || p_invoice_number,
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
    v_pay_seq := p_invoice_number || '-PAY-' || v_pay_idx::TEXT;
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
      p_customer_id, 'SALE_DEBT', 'SALE_INVOICE', v_sale_id, p_invoice_number,
      v_outstanding_usd, p_currency_code, p_fx_rate_snapshot,
      'Credit balance from invoice ' || p_invoice_number, p_seller_id
    );
  END IF;

  RETURN v_sale_id;
END;
$$;

-- 8.4 Non-Financial Invoice Customer Reallocation & Edit
CREATE OR REPLACE FUNCTION public.reallocate_invoice_customer(
  p_sale_id UUID,
  p_new_customer_id UUID,
  p_note TEXT,
  p_phone TEXT,
  p_address TEXT,
  p_actor_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sale public.sales%ROWTYPE;
  v_old_cust public.customers%ROWTYPE;
  v_new_cust public.customers%ROWTYPE;
  v_new_name TEXT;
  v_new_phone TEXT;
  v_new_addr TEXT;
BEGIN
  SELECT * INTO v_sale FROM public.sales WHERE id = p_sale_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Sale invoice not found';
  END IF;

  IF v_sale.status = 'VOIDED' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Voided invoices cannot be edited';
  END IF;

  IF p_new_customer_id IS DISTINCT FROM v_sale.customer_id THEN
    IF v_sale.outstanding_usd > 0 AND p_new_customer_id IS NULL THEN
      RAISE EXCEPTION 'WALK_IN_CREDIT_FORBIDDEN: Cannot reallocate an unpaid invoice to Walk-in';
    END IF;

    IF p_new_customer_id IS NOT NULL THEN
      SELECT * INTO v_new_cust FROM public.customers WHERE id = p_new_customer_id FOR UPDATE;
      IF NOT FOUND OR NOT v_new_cust.is_active THEN
        RAISE EXCEPTION 'NOT_FOUND: Target customer not found or inactive';
      END IF;

      IF v_sale.outstanding_usd > 0 AND
         (v_new_cust.outstanding_balance_usd + v_sale.outstanding_usd) > (v_new_cust.credit_limit_usd + 0.001) THEN
        RAISE EXCEPTION 'CREDIT_LIMIT_EXCEEDED: Target customer lacks available credit for outstanding invoice debt';
      END IF;
    END IF;

    IF v_sale.customer_id IS NOT NULL AND v_sale.outstanding_usd > 0 THEN
      SELECT * INTO v_old_cust FROM public.customers WHERE id = v_sale.customer_id FOR UPDATE;
      UPDATE public.customers
      SET outstanding_balance_usd = GREATEST(0, outstanding_balance_usd - v_sale.outstanding_usd),
          updated_at = NOW()
      WHERE id = v_old_cust.id;

      INSERT INTO public.customer_ledger_entries (
        customer_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        v_old_cust.id, 'INVOICE_REALLOCATION', 'SALE_INVOICE', v_sale.id, v_sale.invoice_number,
        -v_sale.outstanding_usd, v_sale.currency_code, v_sale.fx_rate_snapshot,
        'Debt moved out from invoice ' || v_sale.invoice_number, p_actor_user_id
      );
    END IF;

    IF p_new_customer_id IS NOT NULL AND v_sale.outstanding_usd > 0 THEN
      UPDATE public.customers
      SET outstanding_balance_usd = outstanding_balance_usd + v_sale.outstanding_usd,
          updated_at = NOW()
      WHERE id = p_new_customer_id;

      INSERT INTO public.customer_ledger_entries (
        customer_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        p_new_customer_id, 'INVOICE_REALLOCATION', 'SALE_INVOICE', v_sale.id, v_sale.invoice_number,
        v_sale.outstanding_usd, v_sale.currency_code, v_sale.fx_rate_snapshot,
        'Debt assigned from invoice ' || v_sale.invoice_number, p_actor_user_id
      );
    END IF;

    v_new_name := CASE WHEN p_new_customer_id IS NOT NULL THEN v_new_cust.name_en ELSE 'Walk-in Customer' END;
    v_new_phone := COALESCE(NULLIF(TRIM(COALESCE(p_phone, '')), ''), CASE WHEN p_new_customer_id IS NOT NULL THEN v_new_cust.phone ELSE NULL END);
    v_new_addr := COALESCE(NULLIF(TRIM(COALESCE(p_address, '')), ''), CASE WHEN p_new_customer_id IS NOT NULL THEN v_new_cust.address_en ELSE NULL END);
  ELSE
    v_new_name := v_sale.customer_name_snapshot;
    v_new_phone := COALESCE(NULLIF(TRIM(COALESCE(p_phone, '')), ''), v_sale.customer_phone_snapshot);
    v_new_addr := COALESCE(NULLIF(TRIM(COALESCE(p_address, '')), ''), v_sale.customer_address_snapshot);
  END IF;

  UPDATE public.sales
  SET customer_id = p_new_customer_id,
      customer_name_snapshot = v_new_name,
      customer_phone_snapshot = v_new_phone,
      customer_address_snapshot = v_new_addr,
      notes = COALESCE(NULLIF(TRIM(COALESCE(p_note, '')), ''), notes),
      updated_at = NOW()
  WHERE id = p_sale_id;

  RETURN p_sale_id;
END;
$$;

-- 8.5 Atomic Sales Return (Resellable -> AVAILABLE, Damaged -> DAMAGED, Preserve Cost Snapshot)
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

  INSERT INTO public.sales_returns (
    return_number, sale_id, customer_id, warehouse_id, cash_session_id,
    fx_rate_snapshot, reason, created_by
  ) VALUES (
    p_return_number, v_sale.id, v_sale.customer_id, v_sale.warehouse_id, p_cash_session_id,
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
      p_return_number,
      NULL,
      jsonb_build_object('invoice_number', v_sale.invoice_number, 'condition', v_cond, 'reason', p_reason),
      'Sales return: ' || p_return_number,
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
        v_sale.customer_id, 'SALES_RETURN_REDUCTION', 'SALES_RETURN', v_return_id, p_return_number,
        -v_total_debt_red, v_sale.currency_code, COALESCE(p_fx_rate_snapshot, v_sale.fx_rate_snapshot),
        'Debt reduction from sales return ' || p_return_number, p_actor_user_id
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

-- 8.6 Atomic Sale Void (Reverse Stock & Customer Debt without Destroying Records)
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

  IF NOT p_allow_auto_execute AND v_void.requested_by = p_actor_user_id THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Requester cannot approve own void request';
  END IF;

  SELECT * INTO v_sale FROM public.sales WHERE id = v_void.sale_id FOR UPDATE;
  IF NOT FOUND OR v_sale.status = 'VOIDED' THEN
    RAISE EXCEPTION 'SALE_ALREADY_VOIDED: Sale invoice is already voided';
  END IF;

  -- Restore unreturned sold quantities back into AVAILABLE inventory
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

  -- Reverse remaining customer debt if any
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
      approved_by = CASE WHEN p_allow_auto_execute AND v_void.requested_by = p_actor_user_id THEN NULL ELSE p_actor_user_id END,
      approved_at = NOW()
  WHERE id = v_void.id;

  RETURN v_sale.id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Row-Level Security Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_discount_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.void_approval_thresholds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pos_held_carts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_void_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS customers_select ON public.customers;
CREATE POLICY customers_select ON public.customers FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS customer_ledger_select ON public.customer_ledger_entries;
CREATE POLICY customer_ledger_select ON public.customer_ledger_entries FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS role_discount_limits_select ON public.role_discount_limits;
CREATE POLICY role_discount_limits_select ON public.role_discount_limits FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS void_thresholds_select ON public.void_approval_thresholds;
CREATE POLICY void_thresholds_select ON public.void_approval_thresholds FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS pos_user_prefs_select ON public.pos_user_preferences;
CREATE POLICY pos_user_prefs_select ON public.pos_user_preferences FOR SELECT USING (user_id = auth.uid() OR public.auth_user_has_permission('settings.manage'));
DROP POLICY IF EXISTS cash_registers_select ON public.cash_registers;
CREATE POLICY cash_registers_select ON public.cash_registers FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS cash_sessions_select ON public.cash_sessions;
CREATE POLICY cash_sessions_select ON public.cash_sessions FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS pos_held_carts_select ON public.pos_held_carts;
CREATE POLICY pos_held_carts_select ON public.pos_held_carts FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS sales_select ON public.sales;
CREATE POLICY sales_select ON public.sales FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS sale_items_select ON public.sale_items;
CREATE POLICY sale_items_select ON public.sale_items FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS sale_payments_select ON public.sale_payments;
CREATE POLICY sale_payments_select ON public.sale_payments FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS sales_returns_select ON public.sales_returns;
CREATE POLICY sales_returns_select ON public.sales_returns FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS sales_return_items_select ON public.sales_return_items;
CREATE POLICY sales_return_items_select ON public.sales_return_items FOR SELECT USING (public.auth_user_has_permission('pos.access'));
DROP POLICY IF EXISTS sale_void_requests_select ON public.sale_void_requests;
CREATE POLICY sale_void_requests_select ON public.sale_void_requests FOR SELECT USING (public.auth_user_has_permission('pos.access'));

COMMIT;
