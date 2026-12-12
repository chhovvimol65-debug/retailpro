-- ============================================================================
-- Migration 0036: Soft-Archive Sales (Voided) & Expense Draft Cancel Columns
-- Additive-only DDL (safe on live Supabase PostgreSQL; never drops/renames)
-- ============================================================================

BEGIN;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES public.user_profiles(id);

CREATE INDEX IF NOT EXISTS idx_sales_active_unarchived
  ON public.sales (created_at DESC)
  WHERE archived_at IS NULL;

ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS canceled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS canceled_by UUID REFERENCES public.user_profiles(id);

CREATE INDEX IF NOT EXISTS idx_expenses_active_uncanceled
  ON public.expenses (expense_date DESC, created_at DESC)
  WHERE canceled_at IS NULL;

COMMIT;
