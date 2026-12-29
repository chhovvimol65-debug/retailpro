-- ============================================================================
-- Migration 0047: Operational Financial Period Locks (RPT-14)
-- Purpose:
--   Enforce CLOSED financial_periods protection at the database level across
--   operational financial documents (not only manual/synced journal_entries):
--     - sales (INSERT on checkout; UPDATE transitioning into VOIDED)
--     - sales_returns (INSERT; UPDATE confirming PENDING_INSPECTION)
--     - purchase_receipts (INSERT/UPDATE transitioning into CONFIRMED)
--     - purchase_returns (INSERT)
--     - post_receipt_cost_adjustments (INSERT/UPDATE transitioning into APPROVED)
--     - stock_adjustments (INSERT/UPDATE transitioning into APPROVED)
--     - damaged_lost_records (INSERT)
--     - lost_stock_recoveries (INSERT/UPDATE transitioning into APPROVED)
--     - payments (INSERT on payment_date; UPDATE transitioning into REVERSED)
--     - expenses (INSERT on expense_date; UPDATE transitioning into APPROVED)
--   All dates resolved in Asia/Phnom_Penh (UTC+7) to align with RPT-05..RPT-14.
--   All functions use SECURITY DEFINER, SET search_path = public, pg_temp, and
--   service_role-only EXECUTE privileges.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Core Financial Period Open Guard Function
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_financial_period_open(
  p_target_date DATE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_period public.financial_periods%ROWTYPE;
BEGIN
  IF p_target_date IS NULL THEN
    RETURN;
  END IF;

  SELECT *
  INTO v_period
  FROM public.financial_periods
  WHERE p_target_date BETWEEN start_date AND end_date
    AND status = 'CLOSED'
  ORDER BY closed_at DESC NULLS LAST, start_date DESC
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'FINANCIAL_PERIOD_CLOSED: Financial period % (% to %) is closed for date %',
      v_period.period_code, v_period.start_date, v_period.end_date, p_target_date;
  END IF;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. Trigger Functions per Operational Financial Table
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_sales()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_financial_period_open(
      (COALESCE(NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'VOIDED' AND NEW.status = 'VOIDED' THEN
      PERFORM public.assert_financial_period_open(
        (COALESCE(NEW.voided_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_sales_returns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_financial_period_open(
      (COALESCE(NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.inspection_status = 'PENDING_INSPECTION'
       AND NEW.inspection_status IS DISTINCT FROM 'PENDING_INSPECTION' THEN
      PERFORM public.assert_financial_period_open(
        (COALESCE(NEW.inspected_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_purchase_receipts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'CONFIRMED'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'CONFIRMED') THEN
    PERFORM public.assert_financial_period_open(
      (COALESCE(NEW.confirmed_at, NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_purchase_returns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.assert_financial_period_open(
    (COALESCE(NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
  );
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_post_cost_adjustments()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'APPROVED'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'APPROVED') THEN
    PERFORM public.assert_financial_period_open(
      (COALESCE(NEW.approved_at, NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_stock_adjustments()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'APPROVED'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'APPROVED') THEN
    PERFORM public.assert_financial_period_open(
      (COALESCE(NEW.posted_at, NEW.approved_at, NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_damaged_lost()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.assert_financial_period_open(
    (COALESCE(NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
  );
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_lost_recoveries()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.status = 'APPROVED'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'APPROVED') THEN
    PERFORM public.assert_financial_period_open(
      (COALESCE(NEW.approved_at, NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_payments()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_financial_period_open(
      COALESCE(NEW.payment_date, (COALESCE(NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.status IS DISTINCT FROM 'REVERSED' AND NEW.status = 'REVERSED' THEN
      PERFORM public.assert_financial_period_open(
        (COALESCE(NEW.reversed_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_period_lock_expenses()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM public.assert_financial_period_open(
      COALESCE(NEW.expense_date, (COALESCE(NEW.created_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'APPROVED' AND OLD.status IS DISTINCT FROM 'APPROVED' THEN
      PERFORM public.assert_financial_period_open(
        COALESCE(NEW.expense_date, (COALESCE(NEW.approved_at, NOW()) AT TIME ZONE 'Asia/Phnom_Penh')::date)
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Attach BEFORE INSERT/UPDATE Triggers
-- ----------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_period_lock_sales ON public.sales;
CREATE TRIGGER trg_period_lock_sales
  BEFORE INSERT OR UPDATE ON public.sales
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_sales();

DROP TRIGGER IF EXISTS trg_period_lock_sales_returns ON public.sales_returns;
CREATE TRIGGER trg_period_lock_sales_returns
  BEFORE INSERT OR UPDATE ON public.sales_returns
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_sales_returns();

DROP TRIGGER IF EXISTS trg_period_lock_purchase_receipts ON public.purchase_receipts;
CREATE TRIGGER trg_period_lock_purchase_receipts
  BEFORE INSERT OR UPDATE ON public.purchase_receipts
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_purchase_receipts();

DROP TRIGGER IF EXISTS trg_period_lock_purchase_returns ON public.purchase_returns;
CREATE TRIGGER trg_period_lock_purchase_returns
  BEFORE INSERT ON public.purchase_returns
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_purchase_returns();

DROP TRIGGER IF EXISTS trg_period_lock_post_cost_adjustments ON public.post_receipt_cost_adjustments;
CREATE TRIGGER trg_period_lock_post_cost_adjustments
  BEFORE INSERT OR UPDATE ON public.post_receipt_cost_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_post_cost_adjustments();

DROP TRIGGER IF EXISTS trg_period_lock_stock_adjustments ON public.stock_adjustments;
CREATE TRIGGER trg_period_lock_stock_adjustments
  BEFORE INSERT OR UPDATE ON public.stock_adjustments
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_stock_adjustments();

DROP TRIGGER IF EXISTS trg_period_lock_damaged_lost ON public.damaged_lost_records;
CREATE TRIGGER trg_period_lock_damaged_lost
  BEFORE INSERT ON public.damaged_lost_records
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_damaged_lost();

DROP TRIGGER IF EXISTS trg_period_lock_lost_recoveries ON public.lost_stock_recoveries;
CREATE TRIGGER trg_period_lock_lost_recoveries
  BEFORE INSERT OR UPDATE ON public.lost_stock_recoveries
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_lost_recoveries();

DROP TRIGGER IF EXISTS trg_period_lock_payments ON public.payments;
CREATE TRIGGER trg_period_lock_payments
  BEFORE INSERT OR UPDATE ON public.payments
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_payments();

DROP TRIGGER IF EXISTS trg_period_lock_expenses ON public.expenses;
CREATE TRIGGER trg_period_lock_expenses
  BEFORE INSERT OR UPDATE ON public.expenses
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_fn_period_lock_expenses();

-- ----------------------------------------------------------------------------
-- 4. Lock Down Function Execution Privileges (service_role only)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.assert_financial_period_open(DATE) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assert_financial_period_open(DATE) TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_sales() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_sales() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_sales_returns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_sales_returns() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_purchase_receipts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_purchase_receipts() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_purchase_returns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_purchase_returns() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_post_cost_adjustments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_post_cost_adjustments() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_stock_adjustments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_stock_adjustments() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_damaged_lost() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_damaged_lost() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_lost_recoveries() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_lost_recoveries() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_payments() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_payments() TO service_role;

REVOKE ALL ON FUNCTION public.trg_fn_period_lock_expenses() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_fn_period_lock_expenses() TO service_role;

COMMIT;
