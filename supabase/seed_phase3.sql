-- ============================================================================
-- RetailPro Phase 3 Reference Seed Data (Idempotent)
-- File: supabase/seed_phase3.sql
-- Prerequisite: Execute supabase/migrations/0002_phase3_product_inventory.sql first
-- ============================================================================

INSERT INTO public.stock_count_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Baseline Colors
INSERT INTO public.colors (code, name_en, name_km, hex_code)
VALUES
  ('BK', 'Black', 'ខ្មៅ', '#111827'),
  ('BR', 'Brown', 'ត្នោត', '#78350F'),
  ('BG', 'Beige', 'ពណ៌បន្លែ', '#D6C7B2'),
  ('NV', 'Navy', 'ខៀវចាស់', '#1E3A8A'),
  ('RD', 'Red', 'ក្រហម', '#B91C1C'),
  ('WT', 'White', 'ស', '#F8FAFC'),
  ('GR', 'Olive Green', 'បៃតងចាស់', '#3F6212'),
  ('PK', 'Blush Pink', 'ផ្កាឈូក', '#DB2777')
ON CONFLICT ((LOWER(code))) DO NOTHING;

-- Baseline Sizes
INSERT INTO public.sizes (code, name_en, name_km, sort_order)
VALUES
  ('MINI', 'Mini', 'តូចពិសេស (Mini)', 1),
  ('S', 'Small', 'តូច (S)', 2),
  ('M', 'Medium', 'កណ្តាល (M)', 3),
  ('L', 'Large', 'ធំ (L)', 4),
  ('XL', 'Extra Large', 'ធំពិសេស (XL)', 5),
  ('OS', 'One Size', 'ទំហំតែមួយ (OS)', 6)
ON CONFLICT ((LOWER(code))) DO NOTHING;

-- Baseline Variance Reasons
INSERT INTO public.variance_reasons (code, name_en, name_km, category, financial_treatment, requires_evidence)
VALUES
  ('OPENING_INIT', 'Opening Stock Initialization', 'ស្តុកបើកដំបូង', 'OPENING', 'NO_FINANCIAL_POSTING', FALSE),
  ('COUNT_SHORTAGE_SHRINK', 'Stock Count Shortage / Shrinkage', 'ខ្វះស្តុកពេលរាប់', 'SHORTAGE', 'EXPENSE_LOSS', TRUE),
  ('COUNT_SURPLUS_FOUND', 'Stock Count Surplus Found', 'លើសស្តុកពេលរាប់', 'SURPLUS', 'INVENTORY_ADJUSTMENT', FALSE),
  ('WAREHOUSE_DAMAGE', 'Warehouse Handling Damage', 'ខូចខាតក្នុងឃ្លាំង', 'DAMAGE', 'EXPENSE_LOSS', TRUE),
  ('WAREHOUSE_LOSS', 'Missing / Lost in Warehouse', 'បាត់បង់ក្នុងឃ្លាំង', 'LOSS', 'EXPENSE_LOSS', TRUE),
  ('LOST_FOUND_RECOVERY', 'Found Lost Stock Recovery', 'រកឃើញទំនិញបាត់វិញ', 'RECOVERY', 'INVENTORY_ADJUSTMENT', FALSE)
ON CONFLICT (code) DO NOTHING;

-- Baseline Barcode Label Templates (40x30, 50x30, 60x40 mm)
INSERT INTO public.barcode_label_templates (
  name, preset_code, width_mm, height_mm, columns, column_gap_mm,
  margin_top_mm, margin_right_mm, margin_bottom_mm, margin_left_mm,
  padding_mm, font_size_pt, text_position, text_align, show_name, show_sku, show_price, is_default
)
VALUES
  ('Thermal 40x30 mm', '40x30', 40, 30, 1, 2, 1.5, 1.5, 1.5, 1.5, 1, 7.5, 'BOTTOM', 'center', TRUE, TRUE, TRUE, FALSE),
  ('Thermal 50x30 mm (Default)', '50x30', 50, 30, 1, 2, 2, 2, 2, 2, 1.5, 8.5, 'BOTTOM', 'center', TRUE, TRUE, TRUE, TRUE),
  ('Thermal 60x40 mm', '60x40', 60, 40, 1, 2, 2.5, 2.5, 2.5, 2.5, 2, 9.5, 'BOTH', 'center', TRUE, TRUE, TRUE, FALSE)
ON CONFLICT (name) DO NOTHING;

-- Default Rack / Shelf / Bin Locations in WH-MAIN
INSERT INTO public.warehouse_locations (
  warehouse_id, location_code, rack, shelf, bin, max_pcs_capacity, max_volume_cm3, max_weight_kg
)
SELECT w.id, v.location_code, v.rack, v.shelf, v.bin, v.max_pcs, v.max_vol, v.max_wt
FROM public.warehouses w
CROSS JOIN (
  VALUES
    ('R1-S1-B1', 'R1', 'S1', 'B1', 120, 400000.00, 150.000),
    ('R1-S1-B2', 'R1', 'S1', 'B2', 120, 400000.00, 150.000),
    ('R1-S2-B1', 'R1', 'S2', 'B1', 100, 350000.00, 120.000),
    ('R2-S1-B1', 'R2', 'S1', 'B1', 80, 300000.00, 100.000)
) AS v(location_code, rack, shelf, bin, max_pcs, max_vol, max_wt)
WHERE w.code = 'WH-MAIN'
ON CONFLICT (warehouse_id, location_code) DO NOTHING;

-- Baseline Adjustment Threshold Rule
INSERT INTO public.stock_adjustment_rules (
  name_en, name_km, role_key, auto_approve_max_pcs, auto_approve_max_shortage_usd, auto_approve_max_shortage_khr
)
SELECT 'Default Store Adjustment Policy', 'គោលការណ៍អនុម័តកែតម្រូវស្តុកលំនាំដើម', NULL, 2, 25.00, 102500.00
WHERE NOT EXISTS (SELECT 1 FROM public.stock_adjustment_rules);
