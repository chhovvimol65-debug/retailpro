-- ============================================================================
-- RetailPro — Migration 0030: Configurable Stale Courier Variance Threshold
-- Status: Staged for manual review (requires 0001..0029 applied first)
--
-- Scope:
--   Add `courier_stale_variance_days` (INTEGER NOT NULL DEFAULT 14) on
--   `public.system_settings` so the legacy courier variance aging diagnostic
--   threshold (default 14 days) is configurable without code changes.
-- ============================================================================

BEGIN;

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS courier_stale_variance_days INTEGER NOT NULL DEFAULT 14
    CHECK (courier_stale_variance_days >= 1 AND courier_stale_variance_days <= 365);

COMMIT;
