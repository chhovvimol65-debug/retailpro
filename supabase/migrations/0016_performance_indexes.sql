-- ============================================================================
-- RetailPro Migration 0016: Hot-Path Performance Indexes for Auth & POS
-- File: supabase/migrations/0016_performance_indexes.sql
-- Safe, non-destructive additive indexes (`IF NOT EXISTS`)
-- ============================================================================

BEGIN;

-- 1. Username lookup index matching `.eq('username', ...)` during login
CREATE INDEX IF NOT EXISTS idx_user_profiles_username_active
  ON public.user_profiles(username)
  WHERE deleted_at IS NULL;

-- 2. POS Sales & Receipt join indexes (sale_items / sale_payments / sales)
CREATE INDEX IF NOT EXISTS idx_sale_items_sale_id
  ON public.sale_items(sale_id);

CREATE INDEX IF NOT EXISTS idx_sale_payments_sale_id
  ON public.sale_payments(sale_id);

CREATE INDEX IF NOT EXISTS idx_sales_created_at_desc
  ON public.sales(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sales_cash_session_id
  ON public.sales(cash_session_id)
  WHERE cash_session_id IS NOT NULL;

-- 3. Mode-A stock count lock check (executed before checkout and stock mutations)
CREATE INDEX IF NOT EXISTS idx_stock_count_sessions_mode_a_active
  ON public.stock_count_sessions(concurrency_mode, status)
  WHERE concurrency_mode = 'BLOCK_OPERATIONS'
    AND status IN ('COUNTING', 'RECOUNT_REQUIRED', 'PENDING_APPROVAL');

-- 4. Available positive inventory lookup for POS catalog & confirm_pos_checkout bin allocation
CREATE INDEX IF NOT EXISTS idx_inv_balances_available_positive
  ON public.inventory_balances(warehouse_id, variant_id, quantity_pcs DESC, location_id)
  WHERE stock_condition = 'AVAILABLE'
    AND quantity_pcs > 0;

-- 5. Active catalog listing in POS bootstrap & products table
CREATE INDEX IF NOT EXISTS idx_products_active_created_at
  ON public.products(is_active, created_at DESC);

COMMIT;
