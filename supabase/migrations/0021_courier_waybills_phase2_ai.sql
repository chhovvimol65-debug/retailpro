-- ============================================================================
-- RetailPro — Migration 0021: Courier Waybills AI Metadata (Phase 2)
-- Status: Additive migration (requires 0001..0020 applied first)
--
-- Scope (Phase 2 — Gemini Vision AI Photo Extraction & Invoice Auto-Match):
--   1. Add ai_confidence (0.0000..1.0000), ai_raw_json (JSONB), and
--      waybill_image_file_id (nullable FK to public.file_metadata) to
--      public.courier_shipments.
--   2. Add partial index on review_status for DRAFT_AI / NEEDS_RESCAN queue.
-- ============================================================================

BEGIN;

ALTER TABLE public.courier_shipments
  ADD COLUMN IF NOT EXISTS ai_confidence NUMERIC(5, 4)
    CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1)),
  ADD COLUMN IF NOT EXISTS ai_raw_json JSONB,
  ADD COLUMN IF NOT EXISTS waybill_image_file_id UUID
    REFERENCES public.file_metadata(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_courier_shipments_ai_review_queue
  ON public.courier_shipments (review_status, created_at DESC)
  WHERE review_status IN ('DRAFT_AI', 'NEEDS_RESCAN');

COMMIT;
