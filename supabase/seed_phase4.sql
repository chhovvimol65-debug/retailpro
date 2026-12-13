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
  ('SELF-FREIGHT', 'Local Freight / Pickup', 'ដឹកជញ្ជូនផ្ទាល់', NULL, 'Supplier or shop direct truck delivery', TRUE),
  ('OTHER', 'Other Courier', 'ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេងទៀត', NULL, 'Generic courier provider for COD parcels outside JTE / VET', TRUE)
ON CONFLICT (code) DO NOTHING;

-- Ensure 2026 document sequences exist for Phase 4 types
INSERT INTO public.document_sequences (document_type, prefix, sequence_year, starting_number, current_number, digit_length, annual_reset)
VALUES
  ('PURCHASE_ORDER', 'PO', 2026, 1, 0, 5, TRUE),
  ('PURCHASE_RETURN', 'PR', 2026, 1, 0, 5, TRUE),
  ('SUPPLIER_PAYMENT', 'SPAY', 2026, 1, 0, 5, TRUE)
ON CONFLICT (document_type, sequence_year) DO NOTHING;

-- Ensure default J&T Express Cambodia 1% CEIL-to-100-KHR rule exists after fresh reset
INSERT INTO public.courier_fee_rules (
  shipping_provider_id,
  rule_name,
  fee_pct,
  rounding_step_khr,
  rounding_mode,
  min_fee_khr,
  tolerance_khr,
  effective_from,
  is_active
)
SELECT
  sp.id,
  'J&T Express Cambodia COD Fee 1% (Round Up 100 KHR)',
  1.0000,
  100,
  'CEIL',
  0,
  100,
  DATE '2026-01-01',
  TRUE
FROM public.shipping_providers sp
WHERE UPPER(sp.code) = 'JTE'
  AND NOT EXISTS (
    SELECT 1
    FROM public.courier_fee_rules cfr
    WHERE cfr.shipping_provider_id = sp.id
      AND cfr.is_active = TRUE
  );
