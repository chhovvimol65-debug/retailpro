-- ============================================================================
-- Migration 0042: Harden public.apply_stock_movement search_path
-- Purpose:
--   Migration 0041 defined public.apply_stock_movement (15-arg signature) with
--   SET search_path = public (without pg_temp). This metadata-only migration
--   sets search_path = public, pg_temp on the exact 15-arg signature without
--   altering the function body or altering its service_role-only grants.
--   Safe whether or not 0041 has been applied.
-- ============================================================================

BEGIN;

ALTER FUNCTION public.apply_stock_movement(
  UUID,
  UUID,
  UUID,
  public.stock_condition,
  public.stock_movement_type,
  INTEGER,
  NUMERIC,
  NUMERIC,
  TEXT,
  UUID,
  TEXT,
  UUID,
  JSONB,
  TEXT,
  UUID
) SET search_path = public, pg_temp;

COMMIT;
