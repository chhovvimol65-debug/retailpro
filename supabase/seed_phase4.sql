-- ============================================================================
-- RetailPro Phase 4 Seed Data (Idempotent)
-- File: supabase/seed_phase4.sql
-- ============================================================================

-- Default Cost Variance Rule (5% or $2.00 USD tolerance)
INSERT INTO public.cost_variance_rules (
  name_en, name_km, scope_type, pct_threshold, fixed_usd_threshold, priority, is_default, is_active
)
SELECT
  'Default Cost Variance Rule',
  'ច្បាប់គម្លាតថ្លៃដើមលំនាំដើម',
  'DEFAULT',
  5.00,
  2.0000,
  999,
  TRUE,
  TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.cost_variance_rules WHERE is_default = TRUE
);

-- Baseline Shipping Providers
INSERT INTO public.shipping_providers (code, name_en, name_km, phone, notes, is_active)
VALUES
  ('VET', 'Vireak Buntham Express', 'វិរៈប៊ុនថាំ អ៊ិចប្រេស', '081 911 911', 'Domestic Cambodia courier & freight', TRUE),
  ('JTE', 'J&T Express Cambodia', 'ជេ&ធី អ៊ិចប្រេស កម្ពុជា', '023 999 000', 'Parcel and wholesale bag delivery', TRUE),
  ('SELF-FREIGHT', 'Local Freight / Pickup', 'ដឹកជញ្ជូនផ្ទាល់', NULL, 'Supplier or shop direct truck delivery', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Ensure 2026 document sequences exist for Phase 4 types
INSERT INTO public.document_sequences (document_type, prefix, sequence_year, starting_number, current_number, digit_length, annual_reset)
VALUES
  ('PURCHASE_ORDER', 'PO', 2026, 1, 0, 5, TRUE),
  ('PURCHASE_RETURN', 'PR', 2026, 1, 0, 5, TRUE),
  ('SUPPLIER_PAYMENT', 'SPAY', 2026, 1, 0, 5, TRUE)
ON CONFLICT (document_type, sequence_year) DO NOTHING;
