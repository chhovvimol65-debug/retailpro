-- ============================================================================
-- Migration 0033: Payout Auto-Settle Within Tolerance Setting & Batch Audit Flag
-- Task 6 (P3):
--   1) Adds configurable system_settings.payout_auto_settle_within_tolerance
--      (default FALSE / OFF).
--   2) Adds courier_payout_batches.auto_settled_within_tolerance audit flag
--      (default FALSE).
--
-- Note: DB settlement rules (settle_courier_payout_batch_atomic & triggers)
-- remain completely unchanged; auto-settle gating is orchestrated in the API.
-- ============================================================================

BEGIN;

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS payout_auto_settle_within_tolerance BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.courier_payout_batches
  ADD COLUMN IF NOT EXISTS auto_settled_within_tolerance BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
