-- ============================================================================
-- RetailPro COD Migration (Step 1 of 2): Add 'COD' to public.sale_status Enum
-- MUST be executed and committed BEFORE 0013_cod_sales_tracking.sql.
-- PostgreSQL (SQLSTATE 55P04) forbids using a newly added enum value inside
-- CHECK constraints or partial index predicates in the same transaction.
-- ============================================================================

ALTER TYPE public.sale_status ADD VALUE IF NOT EXISTS 'COD';
