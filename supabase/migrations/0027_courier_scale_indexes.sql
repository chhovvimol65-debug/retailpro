-- ============================================================================
-- RetailPro — Migration 0027: Courier Scale Indexes (Phase C2)
-- Status: Staged for manual review (requires 0001..0026 applied first)
--
-- Scope:
--   Non-destructive partial indexes on public.courier_shipments and
--   public.courier_payout_batches to keep Weekly Close, Attention Queue, and
--   Payout Batch Drilldown queries fast at 100+ shipments/day (3,000+/month).
-- ============================================================================

BEGIN;

-- 1. Open / unsettled COD shipments by provider & ship_date (Weekly Finance Close)
CREATE INDEX IF NOT EXISTS idx_courier_shipments_open_cod_provider_date
  ON public.courier_shipments (shipping_provider_id, ship_date DESC, created_at DESC)
  WHERE review_status <> 'REJECTED'
    AND reconciliation_status <> 'SETTLED'
    AND payout_batch_id IS NULL
    AND cod_amount_khr > 0;

-- 2. Needs-Attention queue (AI review pending, variance/dispute open, or unlinked)
CREATE INDEX IF NOT EXISTS idx_courier_shipments_attention_queue
  ON public.courier_shipments (ship_date DESC, created_at DESC)
  WHERE review_status IN ('DRAFT_AI', 'NEEDS_RESCAN')
    OR reconciliation_status IN ('VARIANCE_FLAGGED', 'DISPUTED')
    OR sale_id IS NULL;

-- 3. Recent payout batches ordered by settled_at
CREATE INDEX IF NOT EXISTS idx_courier_payout_batches_settled_at
  ON public.courier_payout_batches (settled_at DESC);

COMMIT;
