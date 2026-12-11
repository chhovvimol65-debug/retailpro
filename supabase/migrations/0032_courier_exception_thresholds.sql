-- ============================================================================
-- RetailPro — Migration 0032: Configurable Courier Exception Aging Thresholds
-- Status: Staged for manual review (requires 0001..0031 applied first)
--
-- Scope:
--   Add configurable aging thresholds on `public.system_settings` for the
--   Courier Exception Queue (`GET /api/shipments/exceptions`):
--     - `cod_delivered_unpaid_overdue_days` (INTEGER NOT NULL DEFAULT 7, 1..365)
--     - `cod_in_transit_overdue_days` (INTEGER NOT NULL DEFAULT 7, 1..365)
--
-- Index Note:
--   Reuses existing partial indexes from 0027 (`idx_courier_shipments_attention_queue`,
--   `idx_courier_shipments_open_cod_provider_date`), 0013 (`idx_sales_cod_pending`),
--   0019 (`idx_sales_cod_stuck`), 0023 (`idx_courier_waybill_extractions_creator`),
--   and 0001 (`idx_audit_logs_module_created`). No speculative indexes added.
-- ============================================================================

BEGIN;

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS cod_delivered_unpaid_overdue_days INTEGER NOT NULL DEFAULT 7
    CHECK (cod_delivered_unpaid_overdue_days >= 1 AND cod_delivered_unpaid_overdue_days <= 365),
  ADD COLUMN IF NOT EXISTS cod_in_transit_overdue_days INTEGER NOT NULL DEFAULT 7
    CHECK (cod_in_transit_overdue_days >= 1 AND cod_in_transit_overdue_days <= 365);

COMMIT;
