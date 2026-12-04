-- ============================================================================
-- RetailPro — Migration 0017: Add RETURN_PENDING to stock_condition enum
-- Status: Additive enum expansion (must run outside transaction block before 0018)
-- ============================================================================

ALTER TYPE public.stock_condition ADD VALUE IF NOT EXISTS 'RETURN_PENDING';
