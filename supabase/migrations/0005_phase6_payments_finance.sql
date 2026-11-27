-- ============================================================================
-- RetailPro Phase 6 Migration — Payments & Financial Management
-- File: supabase/migrations/0005_phase6_payments_finance.sql
-- Status: Staged locally for review prior to execution in Supabase SQL Editor
--
-- Scope (100% additive; preserves all Phase 1–5 tables & data):
--   1. Phase 6 Enumerations & Document Sequences
--   2. Admin-Configured Payment Methods (Cash, Bank, Mobile, Card)
--   3. Expense Categories & Expenses (Separate Approval vs Payment, No Self-Approve)
--   4. Unified Payments (Header, Multi-Currency Tenders, Explicit FK Allocations)
--   5. Financial Ledger (Accounts, Financial Periods, Immutable Balanced Journal Entries & Lines)
--   6. Concurrency-Safe PostgreSQL RPCs (Post Journal, Approve Expense, Create Payment, Reverse Payment)
--   7. Row-Level Security Policies
-- ============================================================================

BEGIN;

-- Ensure shared immutability helper exists
CREATE OR REPLACE FUNCTION public.prevent_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION '% is append-only and immutable', TG_TABLE_NAME;
END;
$$;

-- Dedicated sequences for Phase 6 payment & journal numbers (no ALTER TYPE inside txn)
CREATE SEQUENCE IF NOT EXISTS public.finance_payment_seq START 1;
CREATE SEQUENCE IF NOT EXISTS public.journal_entry_seq START 1;
CREATE SEQUENCE IF NOT EXISTS public.expense_doc_seq START 1;

CREATE OR REPLACE FUNCTION public.next_finance_doc_number(
  p_prefix TEXT,
  p_seq_name TEXT,
  p_year INTEGER DEFAULT EXTRACT(YEAR FROM NOW())::INTEGER
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_val BIGINT;
BEGIN
  v_val := nextval(('public.' || p_seq_name)::regclass);
  RETURN p_prefix || '-' || p_year::TEXT || '-' || LPAD(v_val::TEXT, 5, '0');
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. Enumerations
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_method_type') THEN
    CREATE TYPE public.payment_method_type AS ENUM (
      'CASH',
      'BANK_TRANSFER',
      'MOBILE_BANKING',
      'CARD',
      'OTHER'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_direction') THEN
    CREATE TYPE public.payment_direction AS ENUM ('INBOUND', 'OUTBOUND');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_scope') THEN
    CREATE TYPE public.payment_scope AS ENUM (
      'CUSTOMER_RECEIPT',
      'SUPPLIER_PAYABLE',
      'EXPENSE_PAYMENT',
      'SHIPPING_PAYMENT'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'payment_status') THEN
    CREATE TYPE public.payment_status AS ENUM ('POSTED', 'REVERSED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'expense_status') THEN
    CREATE TYPE public.expense_status AS ENUM (
      'DRAFT',
      'SUBMITTED',
      'APPROVED',
      'REJECTED',
      'PARTIAL_PAID',
      'PAID'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ledger_account_type') THEN
    CREATE TYPE public.ledger_account_type AS ENUM (
      'ASSET',
      'LIABILITY',
      'EQUITY',
      'REVENUE',
      'COGS',
      'EXPENSE'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'normal_balance_type') THEN
    CREATE TYPE public.normal_balance_type AS ENUM ('DEBIT', 'CREDIT');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'financial_period_status') THEN
    CREATE TYPE public.financial_period_status AS ENUM ('OPEN', 'CLOSED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'journal_source_type') THEN
    CREATE TYPE public.journal_source_type AS ENUM (
      'SALE',
      'SALES_RETURN',
      'SALE_VOID',
      'PURCHASE_RECEIPT',
      'PURCHASE_RETURN',
      'SHIPPING_COST',
      'ADDITIONAL_CHARGE',
      'COST_ADJUSTMENT',
      'STOCK_ADJUSTMENT',
      'DAMAGED_LOST',
      'LOST_RECOVERY',
      'EXPENSE',
      'PAYMENT',
      'PAYMENT_REVERSAL',
      'MANUAL_ADJUSTMENT'
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Financial Ledger Accounts & Financial Periods
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  account_type public.ledger_account_type NOT NULL,
  normal_balance public.normal_balance_type NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_accounts_code_unique UNIQUE (code)
);

CREATE INDEX IF NOT EXISTS idx_ledger_accounts_type ON public.ledger_accounts(account_type, is_active);

CREATE TABLE IF NOT EXISTS public.financial_periods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  period_code TEXT NOT NULL,
  period_year INTEGER NOT NULL CHECK (period_year BETWEEN 2024 AND 2100),
  period_month INTEGER NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status public.financial_period_status NOT NULL DEFAULT 'OPEN',
  closed_by UUID REFERENCES public.user_profiles(id),
  closed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT financial_periods_code_unique UNIQUE (period_code),
  CONSTRAINT financial_periods_ym_unique UNIQUE (period_year, period_month),
  CONSTRAINT financial_periods_dates_valid CHECK (end_date >= start_date)
);

-- ----------------------------------------------------------------------------
-- 3. Admin-Configured Payment Methods
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_methods (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  method_type public.payment_method_type NOT NULL DEFAULT 'CASH',
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  ledger_account_code TEXT NOT NULL DEFAULT '1010',
  affects_cash_session BOOLEAN NOT NULL DEFAULT FALSE,
  supports_usd BOOLEAN NOT NULL DEFAULT TRUE,
  supports_khr BOOLEAN NOT NULL DEFAULT TRUE,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_methods_code_unique UNIQUE (code)
);

-- ----------------------------------------------------------------------------
-- 4. Expense Categories & Expenses (Separate Approval & Payment)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  ledger_account_code TEXT NOT NULL DEFAULT '6190',
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT expense_categories_code_unique UNIQUE (code)
);

CREATE TABLE IF NOT EXISTS public.expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_number TEXT NOT NULL,
  category_id UUID NOT NULL REFERENCES public.expense_categories(id),
  title_en TEXT NOT NULL,
  title_km TEXT NOT NULL,
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  vendor_name TEXT,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  amount_original NUMERIC(16, 4) NOT NULL CHECK (amount_original > 0),
  amount_usd NUMERIC(14, 4) NOT NULL CHECK (amount_usd > 0),
  paid_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (paid_usd >= 0),
  outstanding_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (outstanding_usd >= 0),
  status public.expense_status NOT NULL DEFAULT 'DRAFT',
  evidence_file_id UUID REFERENCES public.file_metadata(id),
  evidence_url TEXT,
  notes TEXT,
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  submitted_at TIMESTAMPTZ,
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  rejected_by UUID REFERENCES public.user_profiles(id),
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT expenses_number_unique UNIQUE (expense_number),
  CONSTRAINT expense_no_self_approve CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CONSTRAINT expense_paid_within_total CHECK (paid_usd <= amount_usd + 0.001)
);

CREATE INDEX IF NOT EXISTS idx_expenses_status_date ON public.expenses(status, expense_date DESC);

-- ----------------------------------------------------------------------------
-- 5. Unified Payments: Header, Tender Lines, Explicit FK Allocations
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_number TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  payment_direction public.payment_direction NOT NULL,
  payment_scope public.payment_scope NOT NULL,
  status public.payment_status NOT NULL DEFAULT 'POSTED',
  customer_id UUID REFERENCES public.customers(id),
  supplier_id UUID REFERENCES public.suppliers(id),
  cash_session_id UUID REFERENCES public.cash_sessions(id),
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  total_amount_usd NUMERIC(14, 4) NOT NULL CHECK (total_amount_usd > 0),
  total_amount_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_amount_khr >= 0),
  allocated_amount_usd NUMERIC(14, 4) NOT NULL CHECK (allocated_amount_usd > 0),
  notes TEXT,
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  reversed_by UUID REFERENCES public.user_profiles(id),
  reversed_at TIMESTAMPTZ,
  reversal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payments_number_unique UNIQUE (payment_number),
  CONSTRAINT payments_idempotency_unique UNIQUE (idempotency_key),
  CONSTRAINT payments_scope_party_valid CHECK (
    (payment_scope = 'CUSTOMER_RECEIPT' AND payment_direction = 'INBOUND' AND customer_id IS NOT NULL AND supplier_id IS NULL)
    OR (payment_scope = 'SUPPLIER_PAYABLE' AND payment_direction = 'OUTBOUND' AND supplier_id IS NOT NULL AND customer_id IS NULL)
    OR (payment_scope IN ('EXPENSE_PAYMENT', 'SHIPPING_PAYMENT') AND payment_direction = 'OUTBOUND' AND customer_id IS NULL AND supplier_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_payments_scope_created ON public.payments(payment_scope, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_customer ON public.payments(customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_supplier ON public.payments(supplier_id) WHERE supplier_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.payment_tenders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  payment_method_id UUID NOT NULL REFERENCES public.payment_methods(id),
  payment_method_code TEXT NOT NULL,
  currency_code public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  amount_original NUMERIC(16, 4) NOT NULL CHECK (amount_original > 0),
  amount_usd NUMERIC(14, 4) NOT NULL CHECK (amount_usd > 0),
  reference_no TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payment_tenders_payment ON public.payment_tenders(payment_id);

CREATE TABLE IF NOT EXISTS public.payment_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id UUID NOT NULL REFERENCES public.payments(id) ON DELETE CASCADE,
  sale_id UUID REFERENCES public.sales(id),
  purchase_receipt_id UUID REFERENCES public.purchase_receipts(id),
  expense_id UUID REFERENCES public.expenses(id),
  shipment_id UUID REFERENCES public.purchase_shipments(id),
  allocated_usd NUMERIC(14, 4) NOT NULL CHECK (allocated_usd > 0),
  is_reversed BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_alloc_exactly_one_fk CHECK (
    ((sale_id IS NOT NULL)::INTEGER +
     (purchase_receipt_id IS NOT NULL)::INTEGER +
     (expense_id IS NOT NULL)::INTEGER +
     (shipment_id IS NOT NULL)::INTEGER) = 1
  )
);

CREATE INDEX IF NOT EXISTS idx_payment_alloc_sale ON public.payment_allocations(sale_id) WHERE sale_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_alloc_receipt ON public.payment_allocations(purchase_receipt_id) WHERE purchase_receipt_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_alloc_expense ON public.payment_allocations(expense_id) WHERE expense_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_alloc_shipment ON public.payment_allocations(shipment_id) WHERE shipment_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 6. Immutable Financial Journal Entries & Lines (Debit = Credit)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.journal_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_number TEXT NOT NULL,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  period_id UUID REFERENCES public.financial_periods(id),
  source_type public.journal_source_type NOT NULL,
  dedupe_key TEXT NOT NULL,
  sale_id UUID REFERENCES public.sales(id),
  sales_return_id UUID REFERENCES public.sales_returns(id),
  sale_void_request_id UUID REFERENCES public.sale_void_requests(id),
  purchase_receipt_id UUID REFERENCES public.purchase_receipts(id),
  purchase_return_id UUID REFERENCES public.purchase_returns(id),
  shipment_id UUID REFERENCES public.purchase_shipments(id),
  additional_charge_id UUID REFERENCES public.purchase_additional_charges(id),
  cost_adjustment_id UUID REFERENCES public.post_receipt_cost_adjustments(id),
  stock_adjustment_id UUID REFERENCES public.stock_adjustments(id),
  damaged_lost_id UUID REFERENCES public.damaged_lost_records(id),
  lost_recovery_id UUID REFERENCES public.lost_stock_recoveries(id),
  expense_id UUID REFERENCES public.expenses(id),
  payment_id UUID REFERENCES public.payments(id),
  reversal_of_entry_id UUID REFERENCES public.journal_entries(id),
  reference_number TEXT,
  description TEXT NOT NULL,
  original_currency public.currency_code NOT NULL DEFAULT 'USD',
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  total_debit_usd NUMERIC(14, 4) NOT NULL CHECK (total_debit_usd > 0),
  total_credit_usd NUMERIC(14, 4) NOT NULL CHECK (total_credit_usd > 0),
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT journal_entries_number_unique UNIQUE (entry_number),
  CONSTRAINT journal_entries_dedupe_unique UNIQUE (dedupe_key),
  CONSTRAINT journal_entries_balanced CHECK (ABS(total_debit_usd - total_credit_usd) <= 0.0001)
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON public.journal_entries(entry_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_journal_entries_source ON public.journal_entries(source_type);

DROP TRIGGER IF EXISTS trg_journal_entries_immutable ON public.journal_entries;
CREATE TRIGGER trg_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON public.journal_entries
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_mutation();

CREATE TABLE IF NOT EXISTS public.journal_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_entry_id UUID NOT NULL REFERENCES public.journal_entries(id) ON DELETE RESTRICT,
  line_no SMALLINT NOT NULL CHECK (line_no >= 1),
  account_id UUID NOT NULL REFERENCES public.ledger_accounts(id),
  account_code TEXT NOT NULL,
  debit_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (debit_usd >= 0),
  credit_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (credit_usd >= 0),
  original_currency public.currency_code NOT NULL DEFAULT 'USD',
  original_amount NUMERIC(16, 4) NOT NULL DEFAULT 0 CHECK (original_amount >= 0),
  fx_rate_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 4100.0000 CHECK (fx_rate_snapshot > 0),
  memo TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT journal_line_one_side CHECK (
    (debit_usd > 0 AND credit_usd = 0) OR (credit_usd > 0 AND debit_usd = 0)
  )
);

CREATE INDEX IF NOT EXISTS idx_journal_lines_entry ON public.journal_lines(journal_entry_id, line_no);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON public.journal_lines(account_id);

DROP TRIGGER IF EXISTS trg_journal_lines_immutable ON public.journal_lines;
CREATE TRIGGER trg_journal_lines_immutable
  BEFORE UPDATE OR DELETE ON public.journal_lines
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_immutable_mutation();

-- ----------------------------------------------------------------------------
-- 7. Concurrency-Safe PostgreSQL RPCs
-- ----------------------------------------------------------------------------

-- 7.1 Post Balanced Journal Entry (Idempotent, Period-Checked, Debit == Credit)
CREATE OR REPLACE FUNCTION public.post_balanced_journal_entry(
  p_source_type public.journal_source_type,
  p_dedupe_key TEXT,
  p_entry_date DATE,
  p_reference_number TEXT,
  p_description TEXT,
  p_original_currency public.currency_code,
  p_fx_rate_snapshot NUMERIC,
  p_lines JSONB,
  p_actor_user_id UUID,
  p_refs JSONB DEFAULT '{}'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_id UUID;
  v_period public.financial_periods%ROWTYPE;
  v_entry_id UUID;
  v_entry_number TEXT;
  v_line JSONB;
  v_line_no SMALLINT := 0;
  v_account public.ledger_accounts%ROWTYPE;
  v_debit NUMERIC(14, 4);
  v_credit NUMERIC(14, 4);
  v_total_debit NUMERIC(14, 4) := 0;
  v_total_credit NUMERIC(14, 4) := 0;
  v_orig_curr public.currency_code;
  v_orig_amt NUMERIC(16, 4);
  v_line_count INTEGER := 0;
BEGIN
  -- 1. Idempotency check (prevent double posting)
  SELECT id INTO v_existing_id
  FROM public.journal_entries
  WHERE dedupe_key = p_dedupe_key;

  IF FOUND THEN
    RETURN v_existing_id;
  END IF;

  -- 2. Financial period lock check
  SELECT * INTO v_period
  FROM public.financial_periods
  WHERE p_entry_date BETWEEN start_date AND end_date
  LIMIT 1;

  IF FOUND AND v_period.status = 'CLOSED' THEN
    RAISE EXCEPTION 'FINANCIAL_PERIOD_CLOSED: Financial period % is closed for posting', v_period.period_code;
  END IF;

  -- 3. Validate lines & balance
  FOR v_line IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb))
  LOOP
    v_line_count := v_line_count + 1;
    v_debit := ROUND(COALESCE((v_line->>'debitUsd')::NUMERIC, 0), 4);
    v_credit := ROUND(COALESCE((v_line->>'creditUsd')::NUMERIC, 0), 4);

    IF v_debit < 0 OR v_credit < 0 OR (v_debit = 0 AND v_credit = 0) OR (v_debit > 0 AND v_credit > 0) THEN
      RAISE EXCEPTION 'UNBALANCED_JOURNAL_ENTRY: Each journal line must have strictly positive debit OR credit';
    END IF;

    v_total_debit := ROUND(v_total_debit + v_debit, 4);
    v_total_credit := ROUND(v_total_credit + v_credit, 4);
  END LOOP;

  IF v_line_count < 2 OR v_total_debit <= 0 OR ABS(v_total_debit - v_total_credit) > 0.0001 THEN
    RAISE EXCEPTION 'UNBALANCED_JOURNAL_ENTRY: Total debit (%) must equal total credit (%)',
      v_total_debit, v_total_credit;
  END IF;

  v_entry_number := public.next_finance_doc_number('JE', 'journal_entry_seq', EXTRACT(YEAR FROM p_entry_date)::INTEGER);

  INSERT INTO public.journal_entries (
    entry_number, entry_date, period_id, source_type, dedupe_key,
    sale_id, sales_return_id, sale_void_request_id,
    purchase_receipt_id, purchase_return_id, shipment_id, additional_charge_id,
    cost_adjustment_id, stock_adjustment_id, damaged_lost_id, lost_recovery_id,
    expense_id, payment_id, reversal_of_entry_id,
    reference_number, description, original_currency, fx_rate_snapshot,
    total_debit_usd, total_credit_usd, created_by
  ) VALUES (
    v_entry_number,
    p_entry_date,
    v_period.id,
    p_source_type,
    p_dedupe_key,
    NULLIF(p_refs->>'saleId', '')::UUID,
    NULLIF(p_refs->>'salesReturnId', '')::UUID,
    NULLIF(p_refs->>'saleVoidRequestId', '')::UUID,
    NULLIF(p_refs->>'purchaseReceiptId', '')::UUID,
    NULLIF(p_refs->>'purchaseReturnId', '')::UUID,
    NULLIF(p_refs->>'shipmentId', '')::UUID,
    NULLIF(p_refs->>'additionalChargeId', '')::UUID,
    NULLIF(p_refs->>'costAdjustmentId', '')::UUID,
    NULLIF(p_refs->>'stockAdjustmentId', '')::UUID,
    NULLIF(p_refs->>'damagedLostId', '')::UUID,
    NULLIF(p_refs->>'lostRecoveryId', '')::UUID,
    NULLIF(p_refs->>'expenseId', '')::UUID,
    NULLIF(p_refs->>'paymentId', '')::UUID,
    NULLIF(p_refs->>'reversalOfEntryId', '')::UUID,
    NULLIF(TRIM(COALESCE(p_reference_number, '')), ''),
    p_description,
    COALESCE(p_original_currency, 'USD'),
    COALESCE(p_fx_rate_snapshot, 4100.0000),
    v_total_debit,
    v_total_credit,
    p_actor_user_id
  )
  RETURNING id INTO v_entry_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(p_lines)
  LOOP
    v_line_no := v_line_no + 1;
    SELECT * INTO v_account
    FROM public.ledger_accounts
    WHERE code = TRIM(v_line->>'accountCode') AND is_active = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Active ledger account % not found', v_line->>'accountCode';
    END IF;

    v_debit := ROUND(COALESCE((v_line->>'debitUsd')::NUMERIC, 0), 4);
    v_credit := ROUND(COALESCE((v_line->>'creditUsd')::NUMERIC, 0), 4);
    v_orig_curr := COALESCE(NULLIF(v_line->>'originalCurrency', '')::public.currency_code, p_original_currency, 'USD');
    v_orig_amt := ROUND(COALESCE((v_line->>'originalAmount')::NUMERIC, GREATEST(v_debit, v_credit)), 4);

    INSERT INTO public.journal_lines (
      journal_entry_id, line_no, account_id, account_code,
      debit_usd, credit_usd, original_currency, original_amount,
      fx_rate_snapshot, memo
    ) VALUES (
      v_entry_id, v_line_no, v_account.id, v_account.code,
      v_debit, v_credit, v_orig_curr, v_orig_amt,
      COALESCE(p_fx_rate_snapshot, 4100.0000),
      NULLIF(TRIM(COALESCE(v_line->>'memo', '')), '')
    );
  END LOOP;

  RETURN v_entry_id;
END;
$$;

-- 7.2 Approve Expense Atomically (No Self-Approval, Separate from Payment, Posts Accrued Liability)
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

  IF v_exp.requested_by = p_actor_user_id THEN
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

-- 7.3 Unified Atomic Payment (Multi-Tender, Multi-Currency, Multi-Allocation, Anti-Overpayment, Balanced Ledger)
CREATE OR REPLACE FUNCTION public.create_unified_payment_atomic(
  p_payment_number TEXT,
  p_idempotency_key TEXT,
  p_payment_direction public.payment_direction,
  p_payment_scope public.payment_scope,
  p_customer_id UUID,
  p_supplier_id UUID,
  p_cash_session_id UUID,
  p_payment_date DATE,
  p_currency_code public.currency_code,
  p_fx_rate_snapshot NUMERIC,
  p_notes TEXT,
  p_tenders JSONB,
  p_allocations JSONB,
  p_actor_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_id UUID;
  v_payment_id UUID;
  v_tender JSONB;
  v_alloc JSONB;
  v_method public.payment_methods%ROWTYPE;
  v_session public.cash_sessions%ROWTYPE;
  v_customer public.customers%ROWTYPE;
  v_supplier public.suppliers%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_receipt public.purchase_receipts%ROWTYPE;
  v_po public.purchase_orders%ROWTYPE;
  v_expense public.expenses%ROWTYPE;
  v_shipment public.purchase_shipments%ROWTYPE;
  v_total_tender_usd NUMERIC(14, 4) := 0;
  v_total_tender_khr NUMERIC(16, 2) := 0;
  v_total_alloc_usd NUMERIC(14, 4) := 0;
  v_amt_orig NUMERIC(16, 4);
  v_amt_usd NUMERIC(14, 4);
  v_alloc_usd NUMERIC(14, 4);
  v_tender_curr public.currency_code;
  v_cash_delta_usd NUMERIC(14, 4) := 0;
  v_cash_delta_khr NUMERIC(16, 2) := 0;
  v_needs_cash_session BOOLEAN := FALSE;
  v_receipt_base_usd NUMERIC(14, 4);
  v_receipt_adj_usd NUMERIC(14, 4);
  v_receipt_ret_usd NUMERIC(14, 4);
  v_receipt_paid_usd NUMERIC(14, 4);
  v_receipt_remaining_usd NUMERIC(14, 4);
  v_new_outstanding NUMERIC(14, 4);
  v_journal_lines JSONB := '[]'::jsonb;
  v_offset_account TEXT;
  v_ship_pay_seq TEXT;
  v_ship_idx INTEGER := 0;
BEGIN
  -- 1. Idempotency check
  SELECT id INTO v_existing_id
  FROM public.payments
  WHERE idempotency_key = p_idempotency_key;

  IF FOUND THEN
    RETURN v_existing_id;
  END IF;

  -- 2. Compute & validate tender sum
  FOR v_tender IN SELECT * FROM jsonb_array_elements(COALESCE(p_tenders, '[]'::jsonb))
  LOOP
    v_amt_orig := ROUND(COALESCE((v_tender->>'amountOriginal')::NUMERIC, 0), 4);
    v_amt_usd := ROUND(COALESCE((v_tender->>'amountUsd')::NUMERIC, 0), 4);
    v_tender_curr := COALESCE((v_tender->>'currencyCode')::public.currency_code, 'USD');

    IF v_amt_orig <= 0 OR v_amt_usd <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Tender amount must be strictly positive';
    END IF;

    SELECT * INTO v_method
    FROM public.payment_methods
    WHERE id = (v_tender->>'paymentMethodId')::UUID
      AND is_active = TRUE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Active payment method not found';
    END IF;

    IF v_method.affects_cash_session THEN
      v_needs_cash_session := TRUE;
      IF v_tender_curr = 'KHR' THEN
        v_cash_delta_khr := v_cash_delta_khr + ROUND(v_amt_orig, 2);
      ELSE
        v_cash_delta_usd := v_cash_delta_usd + v_amt_orig;
      END IF;
    END IF;

    v_total_tender_usd := ROUND(v_total_tender_usd + v_amt_usd, 4);
    IF v_tender_curr = 'KHR' THEN
      v_total_tender_khr := ROUND(v_total_tender_khr + v_amt_orig, 2);
    ELSE
      v_total_tender_khr := ROUND(v_total_tender_khr + (v_amt_usd * p_fx_rate_snapshot), 2);
    END IF;
  END LOOP;

  -- 3. Compute & validate allocation sum
  FOR v_alloc IN SELECT * FROM jsonb_array_elements(COALESCE(p_allocations, '[]'::jsonb))
  LOOP
    v_alloc_usd := ROUND(COALESCE((v_alloc->>'allocatedUsd')::NUMERIC, 0), 4);
    IF v_alloc_usd <= 0 THEN
      RAISE EXCEPTION 'VALIDATION_FAILED: Allocation amount must be strictly positive';
    END IF;
    v_total_alloc_usd := ROUND(v_total_alloc_usd + v_alloc_usd, 4);
  END LOOP;

  IF v_total_tender_usd <= 0 OR v_total_alloc_usd <= 0 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Payment tenders and allocations cannot be empty';
  END IF;

  IF ABS(v_total_tender_usd - v_total_alloc_usd) > 0.01 THEN
    RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Total tender (%) must match total allocated obligations (%)',
      v_total_tender_usd, v_total_alloc_usd;
  END IF;

  -- 4. Lock cash session if provided (required if cash drawer method used when session selected)
  IF p_cash_session_id IS NOT NULL THEN
    SELECT * INTO v_session
    FROM public.cash_sessions
    WHERE id = p_cash_session_id
    FOR UPDATE;

    IF NOT FOUND OR v_session.status <> 'OPEN' THEN
      RAISE EXCEPTION 'CASH_SESSION_CLOSED: Selected cash session is not open';
    END IF;
  END IF;

  -- 5. Lock party row if applicable
  IF p_payment_scope = 'CUSTOMER_RECEIPT' THEN
    SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Customer not found';
    END IF;
  ELSIF p_payment_scope = 'SUPPLIER_PAYABLE' THEN
    SELECT * INTO v_supplier FROM public.suppliers WHERE id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'NOT_FOUND: Supplier not found';
    END IF;
  END IF;

  -- 6. Insert Unified Payment Header
  INSERT INTO public.payments (
    payment_number, idempotency_key, payment_direction, payment_scope, status,
    customer_id, supplier_id, cash_session_id, payment_date,
    currency_code, fx_rate_snapshot, total_amount_usd, total_amount_khr, allocated_amount_usd,
    notes, created_by
  ) VALUES (
    p_payment_number, p_idempotency_key, p_payment_direction, p_payment_scope, 'POSTED',
    p_customer_id, p_supplier_id, p_cash_session_id, p_payment_date,
    p_currency_code, p_fx_rate_snapshot, v_total_tender_usd, v_total_tender_khr, v_total_alloc_usd,
    NULLIF(TRIM(COALESCE(p_notes, '')), ''), p_actor_user_id
  )
  RETURNING id INTO v_payment_id;

  -- 7. Insert Payment Tenders & build Cash/Bank journal side
  FOR v_tender IN SELECT * FROM jsonb_array_elements(p_tenders)
  LOOP
    SELECT * INTO v_method
    FROM public.payment_methods
    WHERE id = (v_tender->>'paymentMethodId')::UUID;

    v_amt_orig := ROUND((v_tender->>'amountOriginal')::NUMERIC, 4);
    v_amt_usd := ROUND((v_tender->>'amountUsd')::NUMERIC, 4);
    v_tender_curr := COALESCE((v_tender->>'currencyCode')::public.currency_code, 'USD');

    INSERT INTO public.payment_tenders (
      payment_id, payment_method_id, payment_method_code,
      currency_code, fx_rate_snapshot, amount_original, amount_usd,
      reference_no, notes
    ) VALUES (
      v_payment_id, v_method.id, v_method.code,
      v_tender_curr, p_fx_rate_snapshot, v_amt_orig, v_amt_usd,
      NULLIF(TRIM(COALESCE(v_tender->>'referenceNo', '')), ''),
      NULLIF(TRIM(COALESCE(v_tender->>'notes', '')), '')
    );

    IF p_payment_direction = 'INBOUND' THEN
      v_journal_lines := v_journal_lines || jsonb_build_array(
        jsonb_build_object(
          'accountCode', v_method.ledger_account_code,
          'debitUsd', v_amt_usd,
          'creditUsd', 0,
          'originalCurrency', v_tender_curr,
          'originalAmount', v_amt_orig,
          'memo', 'Payment tender ' || v_method.code
        )
      );
    ELSE
      v_journal_lines := v_journal_lines || jsonb_build_array(
        jsonb_build_object(
          'accountCode', v_method.ledger_account_code,
          'debitUsd', 0,
          'creditUsd', v_amt_usd,
          'originalCurrency', v_tender_curr,
          'originalAmount', v_amt_orig,
          'memo', 'Payment tender ' || v_method.code
        )
      );
    END IF;
  END LOOP;

  -- Update cash session if cash tender used and session selected
  IF p_cash_session_id IS NOT NULL AND v_needs_cash_session AND (v_cash_delta_usd > 0 OR v_cash_delta_khr > 0) THEN
    IF p_payment_direction = 'INBOUND' THEN
      UPDATE public.cash_sessions
      SET cash_in_usd = cash_in_usd + v_cash_delta_usd,
          cash_in_khr = cash_in_khr + v_cash_delta_khr
      WHERE id = p_cash_session_id;
    ELSE
      UPDATE public.cash_sessions
      SET cash_out_usd = cash_out_usd + v_cash_delta_usd,
          cash_out_khr = cash_out_khr + v_cash_delta_khr
      WHERE id = p_cash_session_id;
    END IF;
  END IF;

  -- 8. Process Allocations with strict anti-overpayment checks
  FOR v_alloc IN SELECT * FROM jsonb_array_elements(p_allocations)
  LOOP
    v_alloc_usd := ROUND((v_alloc->>'allocatedUsd')::NUMERIC, 4);

    IF p_payment_scope = 'CUSTOMER_RECEIPT' THEN
      SELECT * INTO v_sale FROM public.sales WHERE id = (v_alloc->>'saleId')::UUID FOR UPDATE;
      IF NOT FOUND OR v_sale.status IN ('VOIDED', 'VOID_PENDING') THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Eligible customer invoice not found';
      END IF;
      IF v_sale.customer_id IS DISTINCT FROM p_customer_id THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Invoice does not belong to selected customer';
      END IF;
      IF v_alloc_usd > v_sale.outstanding_usd + 0.005 THEN
        RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Allocation (%) exceeds invoice remaining balance (%)',
          v_alloc_usd, v_sale.outstanding_usd;
      END IF;

      v_alloc_usd := LEAST(v_alloc_usd, v_sale.outstanding_usd);
      v_new_outstanding := GREATEST(0, ROUND(v_sale.outstanding_usd - v_alloc_usd, 4));

      UPDATE public.sales
      SET paid_usd = ROUND(paid_usd + v_alloc_usd, 4),
          outstanding_usd = v_new_outstanding,
          status = CASE WHEN v_new_outstanding <= 0.001 THEN 'COMPLETED'::public.sale_status ELSE 'PARTIAL_PAID'::public.sale_status END,
          updated_at = NOW()
      WHERE id = v_sale.id;

      UPDATE public.customers
      SET outstanding_balance_usd = GREATEST(0, ROUND(outstanding_balance_usd - v_alloc_usd, 4)),
          updated_at = NOW()
      WHERE id = p_customer_id;

      INSERT INTO public.customer_ledger_entries (
        customer_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        p_customer_id, 'SALE_PAYMENT', 'PAYMENT', v_payment_id, p_payment_number,
        -v_alloc_usd, p_currency_code, p_fx_rate_snapshot,
        'Debt payment ' || p_payment_number || ' allocated to ' || v_sale.invoice_number,
        p_actor_user_id
      );

      INSERT INTO public.payment_allocations (payment_id, sale_id, allocated_usd)
      VALUES (v_payment_id, v_sale.id, v_alloc_usd);

    ELSIF p_payment_scope = 'SUPPLIER_PAYABLE' THEN
      SELECT * INTO v_receipt FROM public.purchase_receipts WHERE id = (v_alloc->>'purchaseReceiptId')::UUID FOR UPDATE;
      IF NOT FOUND OR v_receipt.status <> 'CONFIRMED' THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Confirmed purchase receipt not found';
      END IF;
      SELECT * INTO v_po FROM public.purchase_orders WHERE id = v_receipt.purchase_order_id;
      IF v_po.supplier_id IS DISTINCT FROM p_supplier_id THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Receipt does not belong to selected supplier';
      END IF;

      SELECT COALESCE(SUM(received_qty_pcs * received_unit_cost_usd), 0) INTO v_receipt_base_usd
      FROM public.purchase_receipt_items WHERE receipt_id = v_receipt.id;

      SELECT COALESCE(SUM(prca.received_qty_pcs * (prca.new_unit_cost_usd - prca.old_unit_cost_usd)), 0) INTO v_receipt_adj_usd
      FROM public.post_receipt_cost_adjustments prca
      JOIN public.purchase_receipt_items pri ON pri.id = prca.receipt_item_id
      WHERE pri.receipt_id = v_receipt.id AND prca.status = 'APPROVED';

      SELECT COALESCE(SUM(total_payable_reduction_usd), 0) INTO v_receipt_ret_usd
      FROM public.purchase_returns WHERE receipt_id = v_receipt.id;

      SELECT COALESCE(SUM(allocated_usd), 0) INTO v_receipt_paid_usd
      FROM public.payment_allocations
      WHERE purchase_receipt_id = v_receipt.id AND is_reversed = FALSE;

      v_receipt_remaining_usd := ROUND(v_receipt_base_usd + v_receipt_adj_usd - v_receipt_ret_usd - v_receipt_paid_usd, 4);
      IF v_alloc_usd > v_receipt_remaining_usd + 0.005 THEN
        RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Allocation (%) exceeds receipt payable balance (%)',
          v_alloc_usd, v_receipt_remaining_usd;
      END IF;

      v_alloc_usd := LEAST(v_alloc_usd, GREATEST(0, v_receipt_remaining_usd));

      INSERT INTO public.supplier_ledger_entries (
        supplier_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        p_supplier_id, 'SUPPLIER_PAYMENT', 'PAYMENT', v_payment_id, p_payment_number,
        -v_alloc_usd, p_currency_code, p_fx_rate_snapshot,
        'Supplier payment ' || p_payment_number || ' for receipt ' || v_receipt.receipt_number,
        p_actor_user_id
      );

      INSERT INTO public.payment_allocations (payment_id, purchase_receipt_id, allocated_usd)
      VALUES (v_payment_id, v_receipt.id, v_alloc_usd);

    ELSIF p_payment_scope = 'EXPENSE_PAYMENT' THEN
      SELECT * INTO v_expense FROM public.expenses WHERE id = (v_alloc->>'expenseId')::UUID FOR UPDATE;
      IF NOT FOUND OR v_expense.status NOT IN ('APPROVED', 'PARTIAL_PAID') THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Only approved unpaid or partially paid expenses can be paid';
      END IF;
      IF v_alloc_usd > v_expense.outstanding_usd + 0.005 THEN
        RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Allocation (%) exceeds expense remaining balance (%)',
          v_alloc_usd, v_expense.outstanding_usd;
      END IF;

      v_alloc_usd := LEAST(v_alloc_usd, v_expense.outstanding_usd);
      v_new_outstanding := GREATEST(0, ROUND(v_expense.outstanding_usd - v_alloc_usd, 4));

      UPDATE public.expenses
      SET paid_usd = ROUND(paid_usd + v_alloc_usd, 4),
          outstanding_usd = v_new_outstanding,
          status = CASE WHEN v_new_outstanding <= 0.001 THEN 'PAID'::public.expense_status ELSE 'PARTIAL_PAID'::public.expense_status END,
          updated_at = NOW()
      WHERE id = v_expense.id;

      INSERT INTO public.payment_allocations (payment_id, expense_id, allocated_usd)
      VALUES (v_payment_id, v_expense.id, v_alloc_usd);

    ELSIF p_payment_scope = 'SHIPPING_PAYMENT' THEN
      SELECT * INTO v_shipment FROM public.purchase_shipments WHERE id = (v_alloc->>'shipmentId')::UUID FOR UPDATE;
      IF NOT FOUND OR v_shipment.delivery_status = 'CANCELLED' THEN
        RAISE EXCEPTION 'VALIDATION_FAILED: Active shipment not found';
      END IF;
      IF (v_shipment.paid_usd + v_alloc_usd) > (v_shipment.shop_share_usd + 0.005) THEN
        RAISE EXCEPTION 'OVERPAYMENT_FORBIDDEN: Payment exceeds shipment remaining shop share';
      END IF;

      UPDATE public.purchase_shipments
      SET paid_usd = ROUND(paid_usd + v_alloc_usd, 4),
          updated_at = NOW()
      WHERE id = v_shipment.id;

      v_ship_idx := v_ship_idx + 1;
      v_ship_pay_seq := p_payment_number || '-SHP-' || v_ship_idx::TEXT;

      INSERT INTO public.shipping_payments (
        shipment_id, payment_number, currency_code, fx_rate_snapshot,
        amount_original, amount_usd, payment_method, reference_no, notes, created_by
      ) VALUES (
        v_shipment.id, v_ship_pay_seq, p_currency_code, p_fx_rate_snapshot,
        v_alloc_usd, v_alloc_usd, 'UNIFIED_PAYMENT', p_payment_number, p_notes, p_actor_user_id
      );

      INSERT INTO public.payment_allocations (payment_id, shipment_id, allocated_usd)
      VALUES (v_payment_id, v_shipment.id, v_alloc_usd);
    END IF;
  END LOOP;

  -- 9. Post Balanced Journal Entry for the Payment
  v_offset_account := CASE p_payment_scope
    WHEN 'CUSTOMER_RECEIPT' THEN '1100'
    WHEN 'SUPPLIER_PAYABLE' THEN '2010'
    WHEN 'EXPENSE_PAYMENT' THEN '2030'
    ELSE '2020'
  END;

  IF p_payment_direction = 'INBOUND' THEN
    v_journal_lines := v_journal_lines || jsonb_build_array(
      jsonb_build_object(
        'accountCode', v_offset_account,
        'debitUsd', 0,
        'creditUsd', v_total_alloc_usd,
        'originalCurrency', p_currency_code,
        'originalAmount', v_total_alloc_usd,
        'memo', 'Settlement ' || p_payment_number
      )
    );
  ELSE
    v_journal_lines := v_journal_lines || jsonb_build_array(
      jsonb_build_object(
        'accountCode', v_offset_account,
        'debitUsd', v_total_alloc_usd,
        'creditUsd', 0,
        'originalCurrency', p_currency_code,
        'originalAmount', v_total_alloc_usd,
        'memo', 'Settlement ' || p_payment_number
      )
    );
  END IF;

  PERFORM public.post_balanced_journal_entry(
    'PAYMENT'::public.journal_source_type,
    'PAYMENT:' || v_payment_id::TEXT,
    p_payment_date,
    p_payment_number,
    'Unified payment ' || p_payment_number || ' (' || p_payment_scope::TEXT || ')',
    p_currency_code,
    p_fx_rate_snapshot,
    v_journal_lines,
    p_actor_user_id,
    jsonb_build_object('paymentId', v_payment_id::TEXT)
  );

  RETURN v_payment_id;
END;
$$;

-- 7.4 Atomic Payment Reversal (Reverses Allocations, Balances, Ledger & Journal Entry)
CREATE OR REPLACE FUNCTION public.reverse_unified_payment_atomic(
  p_payment_id UUID,
  p_reason TEXT,
  p_actor_user_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
  v_alloc RECORD;
  v_tender RECORD;
  v_method public.payment_methods%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_expense public.expenses%ROWTYPE;
  v_shipment public.purchase_shipments%ROWTYPE;
  v_orig_journal public.journal_entries%ROWTYPE;
  v_line RECORD;
  v_rev_lines JSONB := '[]'::jsonb;
  v_rev_journal_id UUID;
  v_cash_delta_usd NUMERIC(14, 4) := 0;
  v_cash_delta_khr NUMERIC(16, 2) := 0;
  v_new_outstanding NUMERIC(14, 4);
BEGIN
  SELECT * INTO v_pay FROM public.payments WHERE id = p_payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Payment record not found';
  END IF;

  IF v_pay.status = 'REVERSED' THEN
    RAISE EXCEPTION 'PAYMENT_REVERSED: Payment has already been reversed';
  END IF;

  -- Reverse cash session totals if session is still OPEN
  IF v_pay.cash_session_id IS NOT NULL THEN
    FOR v_tender IN SELECT * FROM public.payment_tenders WHERE payment_id = v_pay.id
    LOOP
      SELECT * INTO v_method FROM public.payment_methods WHERE id = v_tender.payment_method_id;
      IF FOUND AND v_method.affects_cash_session THEN
        IF v_tender.currency_code = 'KHR' THEN
          v_cash_delta_khr := v_cash_delta_khr + ROUND(v_tender.amount_original, 2);
        ELSE
          v_cash_delta_usd := v_cash_delta_usd + v_tender.amount_original;
        END IF;
      END IF;
    END LOOP;

    IF v_cash_delta_usd > 0 OR v_cash_delta_khr > 0 THEN
      IF v_pay.payment_direction = 'INBOUND' THEN
        UPDATE public.cash_sessions
        SET cash_out_usd = cash_out_usd + v_cash_delta_usd,
            cash_out_khr = cash_out_khr + v_cash_delta_khr
        WHERE id = v_pay.cash_session_id AND status = 'OPEN';
      ELSE
        UPDATE public.cash_sessions
        SET cash_in_usd = cash_in_usd + v_cash_delta_usd,
            cash_in_khr = cash_in_khr + v_cash_delta_khr
        WHERE id = v_pay.cash_session_id AND status = 'OPEN';
      END IF;
    END IF;
  END IF;

  -- Reverse all allocations
  FOR v_alloc IN
    SELECT * FROM public.payment_allocations WHERE payment_id = v_pay.id AND is_reversed = FALSE FOR UPDATE
  LOOP
    IF v_alloc.sale_id IS NOT NULL THEN
      SELECT * INTO v_sale FROM public.sales WHERE id = v_alloc.sale_id FOR UPDATE;
      v_new_outstanding := ROUND(v_sale.outstanding_usd + v_alloc.allocated_usd, 4);
      UPDATE public.sales
      SET paid_usd = GREATEST(0, ROUND(paid_usd - v_alloc.allocated_usd, 4)),
          outstanding_usd = v_new_outstanding,
          status = CASE
            WHEN v_sale.status = 'VOIDED' THEN 'VOIDED'::public.sale_status
            WHEN GREATEST(0, ROUND(v_sale.paid_usd - v_alloc.allocated_usd, 4)) <= 0.001 THEN 'UNPAID'::public.sale_status
            ELSE 'PARTIAL_PAID'::public.sale_status
          END,
          updated_at = NOW()
      WHERE id = v_sale.id;

      IF v_pay.customer_id IS NOT NULL THEN
        UPDATE public.customers
        SET outstanding_balance_usd = ROUND(outstanding_balance_usd + v_alloc.allocated_usd, 4),
            updated_at = NOW()
        WHERE id = v_pay.customer_id;

        INSERT INTO public.customer_ledger_entries (
          customer_id, entry_type, reference_type, reference_id, reference_number,
          amount_usd, currency_code, fx_rate_snapshot, notes, created_by
        ) VALUES (
          v_pay.customer_id, 'MANUAL_ADJUSTMENT', 'PAYMENT_REVERSAL', v_pay.id, v_pay.payment_number,
          v_alloc.allocated_usd, v_pay.currency_code, v_pay.fx_rate_snapshot,
          'Reversal of payment ' || v_pay.payment_number || ': ' || p_reason,
          p_actor_user_id
        );
      END IF;

    ELSIF v_alloc.purchase_receipt_id IS NOT NULL AND v_pay.supplier_id IS NOT NULL THEN
      INSERT INTO public.supplier_ledger_entries (
        supplier_id, entry_type, reference_type, reference_id, reference_number,
        amount_usd, currency_code, fx_rate_snapshot, notes, created_by
      ) VALUES (
        v_pay.supplier_id, 'SUPPLIER_PAYMENT', 'PAYMENT_REVERSAL', v_pay.id, v_pay.payment_number,
        v_alloc.allocated_usd, v_pay.currency_code, v_pay.fx_rate_snapshot,
        'Reversal of supplier payment ' || v_pay.payment_number || ': ' || p_reason,
        p_actor_user_id
      );

    ELSIF v_alloc.expense_id IS NOT NULL THEN
      SELECT * INTO v_expense FROM public.expenses WHERE id = v_alloc.expense_id FOR UPDATE;
      v_new_outstanding := ROUND(v_expense.outstanding_usd + v_alloc.allocated_usd, 4);
      UPDATE public.expenses
      SET paid_usd = GREATEST(0, ROUND(paid_usd - v_alloc.allocated_usd, 4)),
          outstanding_usd = v_new_outstanding,
          status = CASE
            WHEN GREATEST(0, ROUND(paid_usd - v_alloc.allocated_usd, 4)) <= 0.001 THEN 'APPROVED'::public.expense_status
            ELSE 'PARTIAL_PAID'::public.expense_status
          END,
          updated_at = NOW()
      WHERE id = v_expense.id;

    ELSIF v_alloc.shipment_id IS NOT NULL THEN
      SELECT * INTO v_shipment FROM public.purchase_shipments WHERE id = v_alloc.shipment_id FOR UPDATE;
      UPDATE public.purchase_shipments
      SET paid_usd = GREATEST(0, ROUND(paid_usd - v_alloc.allocated_usd, 4)),
          updated_at = NOW()
      WHERE id = v_shipment.id;
    END IF;

    UPDATE public.payment_allocations SET is_reversed = TRUE WHERE id = v_alloc.id;
  END LOOP;

  UPDATE public.payments
  SET status = 'REVERSED',
      reversed_by = p_actor_user_id,
      reversed_at = NOW(),
      reversal_reason = p_reason
  WHERE id = v_pay.id;

  -- Create exact mirror reversal journal entry
  SELECT * INTO v_orig_journal
  FROM public.journal_entries
  WHERE dedupe_key = 'PAYMENT:' || v_pay.id::TEXT;

  IF FOUND THEN
    FOR v_line IN
      SELECT * FROM public.journal_lines WHERE journal_entry_id = v_orig_journal.id ORDER BY line_no ASC
    LOOP
      v_rev_lines := v_rev_lines || jsonb_build_array(
        jsonb_build_object(
          'accountCode', v_line.account_code,
          'debitUsd', v_line.credit_usd,
          'creditUsd', v_line.debit_usd,
          'originalCurrency', v_line.original_currency,
          'originalAmount', v_line.original_amount,
          'memo', 'Reversal: ' || COALESCE(v_line.memo, v_pay.payment_number)
        )
      );
    END LOOP;

    v_rev_journal_id := public.post_balanced_journal_entry(
      'PAYMENT_REVERSAL'::public.journal_source_type,
      'PAYMENT_REVERSAL:' || v_pay.id::TEXT,
      CURRENT_DATE,
      v_pay.payment_number,
      'Reversal of payment ' || v_pay.payment_number || ': ' || p_reason,
      v_pay.currency_code,
      v_pay.fx_rate_snapshot,
      v_rev_lines,
      p_actor_user_id,
      jsonb_build_object('paymentId', v_pay.id::TEXT, 'reversalOfEntryId', v_orig_journal.id::TEXT)
    );
  END IF;

  RETURN COALESCE(v_rev_journal_id, v_pay.id);
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. Row-Level Security Policies
-- ----------------------------------------------------------------------------
ALTER TABLE public.ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_tenders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.journal_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ledger_accounts_select ON public.ledger_accounts;
CREATE POLICY ledger_accounts_select ON public.ledger_accounts FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS financial_periods_select ON public.financial_periods;
CREATE POLICY financial_periods_select ON public.financial_periods FOR SELECT USING (public.auth_user_has_permission('reports.view'));

DROP POLICY IF EXISTS payment_methods_select ON public.payment_methods;
CREATE POLICY payment_methods_select ON public.payment_methods FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS expense_categories_select ON public.expense_categories;
CREATE POLICY expense_categories_select ON public.expense_categories FOR SELECT USING (
  public.auth_user_has_permission('expenses.create')
  OR public.auth_user_has_permission('expenses.approve')
  OR public.auth_user_has_permission('reports.view')
);

DROP POLICY IF EXISTS expenses_select ON public.expenses;
CREATE POLICY expenses_select ON public.expenses FOR SELECT USING (
  public.auth_user_has_permission('expenses.create')
  OR public.auth_user_has_permission('expenses.approve')
  OR public.auth_user_has_permission('reports.view')
);

DROP POLICY IF EXISTS payments_select ON public.payments;
CREATE POLICY payments_select ON public.payments FOR SELECT USING (
  public.auth_user_has_permission('pos.access')
  OR public.auth_user_has_permission('purchases.view')
  OR public.auth_user_has_permission('expenses.create')
  OR public.auth_user_has_permission('reports.view')
);

DROP POLICY IF EXISTS payment_tenders_select ON public.payment_tenders;
CREATE POLICY payment_tenders_select ON public.payment_tenders FOR SELECT USING (
  public.auth_user_has_permission('pos.access')
  OR public.auth_user_has_permission('purchases.view')
  OR public.auth_user_has_permission('expenses.create')
  OR public.auth_user_has_permission('reports.view')
);

DROP POLICY IF EXISTS payment_allocations_select ON public.payment_allocations;
CREATE POLICY payment_allocations_select ON public.payment_allocations FOR SELECT USING (
  public.auth_user_has_permission('pos.access')
  OR public.auth_user_has_permission('purchases.view')
  OR public.auth_user_has_permission('expenses.create')
  OR public.auth_user_has_permission('reports.view')
);

DROP POLICY IF EXISTS journal_entries_select ON public.journal_entries;
CREATE POLICY journal_entries_select ON public.journal_entries FOR SELECT USING (public.auth_user_has_permission('reports.view'));

DROP POLICY IF EXISTS journal_lines_select ON public.journal_lines;
CREATE POLICY journal_lines_select ON public.journal_lines FOR SELECT USING (public.auth_user_has_permission('reports.view'));

COMMIT;
