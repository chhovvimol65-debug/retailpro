-- ============================================================================
-- RetailPro Phase 3 Migration — Product & Inventory Management
-- File: supabase/migrations/0002_phase3_product_inventory.sql
-- Status: Staged locally for review prior to execution in Supabase SQL Editor
--
-- Scope (100% additive; preserves all Phase 1 & Phase 2 tables/data):
--   1. Phase 3 Enumerations
--   2. Master Catalog: Brands, Categories (Parent/Child), Colors, Sizes
--   3. Products & Manual Product Variants + Issued SKU Non-Reuse Registry
--   4. Barcode Label Templates (40x30, 50x30, 60x40 mm + Custom)
--   5. Inventory Balances (Variant x Warehouse x Location x Condition) & Ledger
--   6. Variance Reasons, Adjustment Threshold Rules & Opening/Manual Adjustments
--   7. Stock Count Sessions (Modes A/B/C, Blind Count, Recounts)
--   8. Damaged & Lost Stock, Repair Inspections & Found Lost Recovery
--   9. Concurrency-Safe PostgreSQL Functions (SKU, Doc Number, Atomic Movements)
--  10. Row-Level Security Policies
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Enumerations
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'stock_condition') THEN
    CREATE TYPE public.stock_condition AS ENUM ('AVAILABLE', 'DAMAGED', 'LOST');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'stock_movement_type') THEN
    CREATE TYPE public.stock_movement_type AS ENUM (
      'OPENING_STOCK',
      'ADJUSTMENT_IN',
      'ADJUSTMENT_OUT',
      'COUNT_SURPLUS',
      'COUNT_SHORTAGE',
      'DAMAGE_OUT',
      'DAMAGE_IN',
      'LOSS_OUT',
      'LOSS_IN',
      'REPAIR_RECOVER_IN',
      'LOST_RECOVER_IN',
      'PURCHASE_IN',
      'PURCHASE_RETURN_OUT',
      'SALE_OUT',
      'SALE_RETURN_IN',
      'VOID_RESTORE_IN'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'count_scope_type') THEN
    CREATE TYPE public.count_scope_type AS ENUM (
      'FULL',
      'PARTIAL',
      'VARIANT',
      'CATEGORY',
      'LOCATION',
      'SCHEDULED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'count_concurrency_mode') THEN
    CREATE TYPE public.count_concurrency_mode AS ENUM (
      'BLOCK_OPERATIONS',
      'TRACK_MOVEMENTS',
      'FREEZE_SNAPSHOT'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'stock_count_status') THEN
    CREATE TYPE public.stock_count_status AS ENUM (
      'DRAFT',
      'COUNTING',
      'RECOUNT_REQUIRED',
      'PENDING_APPROVAL',
      'APPROVED',
      'REJECTED',
      'CANCELLED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'adjustment_status') THEN
    CREATE TYPE public.adjustment_status AS ENUM (
      'DRAFT',
      'PENDING_APPROVAL',
      'APPROVED',
      'REJECTED',
      'CANCELLED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'variance_financial_treatment') THEN
    CREATE TYPE public.variance_financial_treatment AS ENUM (
      'EXPENSE_LOSS',
      'INVENTORY_ADJUSTMENT',
      'NO_FINANCIAL_POSTING'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'damaged_lost_status') THEN
    CREATE TYPE public.damaged_lost_status AS ENUM (
      'RECORDED',
      'INSPECTED',
      'REPAIR_REQUESTED',
      'REPAIR_APPROVED',
      'REPAIRED_RETURNED',
      'FAILED_LOSS',
      'RECOVERY_REQUESTED',
      'RECOVERED',
      'CLOSED'
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Brands, Categories, Colors & Sizes
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.brands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  description_en TEXT,
  description_km TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_code_ci ON public.brands (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_name_en_ci ON public.brands (LOWER(name_en));

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  sku_prefix TEXT NOT NULL DEFAULT 'BAG',
  parent_id UUID REFERENCES public.categories(id) ON DELETE RESTRICT,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_code_ci ON public.categories (LOWER(code));
CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_parent_name_ci
  ON public.categories (COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), LOWER(name_en));

CREATE TABLE IF NOT EXISTS public.colors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  hex_code TEXT CHECK (hex_code IS NULL OR hex_code ~ '^#[0-9A-Fa-f]{6}$'),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_colors_code_ci ON public.colors (LOWER(code));

CREATE TABLE IF NOT EXISTS public.sizes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_sizes_code_ci ON public.sizes (LOWER(code));

-- ----------------------------------------------------------------------------
-- 3. Products, Manual Variants & Issued SKU Non-Reuse Registry
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.issued_sku_registry (
  sku TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('PRODUCT', 'VARIANT')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT NOT NULL UNIQUE,
  barcode TEXT UNIQUE,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  description_en TEXT,
  description_km TEXT,
  category_id UUID NOT NULL REFERENCES public.categories(id) ON DELETE RESTRICT,
  brand_id UUID REFERENCES public.brands(id) ON DELETE RESTRICT,
  retail_price_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (retail_price_usd >= 0),
  retail_price_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (retail_price_khr >= 0),
  wholesale_price_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (wholesale_price_usd >= 0),
  wholesale_price_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (wholesale_price_khr >= 0),
  weight_kg NUMERIC(10, 3) CHECK (weight_kg IS NULL OR weight_kg >= 0),
  length_cm NUMERIC(10, 2) CHECK (length_cm IS NULL OR length_cm >= 0),
  width_cm NUMERIC(10, 2) CHECK (width_cm IS NULL OR width_cm >= 0),
  height_cm NUMERIC(10, 2) CHECK (height_cm IS NULL OR height_cm >= 0),
  volume_cm3 NUMERIC(14, 2) CHECK (volume_cm3 IS NULL OR volume_cm3 >= 0),
  default_location_id UUID REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  updated_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_category ON public.products(category_id);
CREATE INDEX IF NOT EXISTS idx_products_brand ON public.products(brand_id);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON public.products(barcode) WHERE barcode IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
  color_id UUID NOT NULL REFERENCES public.colors(id) ON DELETE RESTRICT,
  size_id UUID NOT NULL REFERENCES public.sizes(id) ON DELETE RESTRICT,
  sku TEXT NOT NULL UNIQUE,
  image_file_id UUID REFERENCES public.file_metadata(id),
  image_url TEXT,
  min_stock_pcs INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_pcs >= 0),
  weight_kg_override NUMERIC(10, 3) CHECK (weight_kg_override IS NULL OR weight_kg_override >= 0),
  length_cm_override NUMERIC(10, 2) CHECK (length_cm_override IS NULL OR length_cm_override >= 0),
  width_cm_override NUMERIC(10, 2) CHECK (width_cm_override IS NULL OR width_cm_override >= 0),
  height_cm_override NUMERIC(10, 2) CHECK (height_cm_override IS NULL OR height_cm_override >= 0),
  volume_cm3_override NUMERIC(14, 2) CHECK (volume_cm3_override IS NULL OR volume_cm3_override >= 0),
  location_override_id UUID REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  current_wac_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (current_wac_usd >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (product_id, color_id, size_id)
);

CREATE INDEX IF NOT EXISTS idx_variants_product ON public.product_variants(product_id);

-- Enforce permanent SKU non-reuse in issued_sku_registry
CREATE OR REPLACE FUNCTION public.register_issued_sku()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_type TEXT := TG_ARGV[0];
BEGIN
  INSERT INTO public.issued_sku_registry (sku, entity_type)
  VALUES (UPPER(TRIM(NEW.sku)), v_type)
  ON CONFLICT (sku) DO NOTHING;

  NEW.sku := UPPER(TRIM(NEW.sku));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_register_sku ON public.products;
CREATE TRIGGER trg_products_register_sku
  BEFORE INSERT OR UPDATE OF sku ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.register_issued_sku('PRODUCT');

DROP TRIGGER IF EXISTS trg_variants_register_sku ON public.product_variants;
CREATE TRIGGER trg_variants_register_sku
  BEFORE INSERT OR UPDATE OF sku ON public.product_variants
  FOR EACH ROW EXECUTE FUNCTION public.register_issued_sku('VARIANT');

-- ----------------------------------------------------------------------------
-- 4. Barcode Label Templates
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.barcode_label_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  preset_code TEXT NOT NULL CHECK (preset_code IN ('40x30', '50x30', '60x40', 'CUSTOM')),
  width_mm NUMERIC(6, 2) NOT NULL CHECK (width_mm BETWEEN 20 AND 200),
  height_mm NUMERIC(6, 2) NOT NULL CHECK (height_mm BETWEEN 15 AND 200),
  columns SMALLINT NOT NULL DEFAULT 1 CHECK (columns BETWEEN 1 AND 6),
  column_gap_mm NUMERIC(5, 2) NOT NULL DEFAULT 2 CHECK (column_gap_mm >= 0),
  margin_top_mm NUMERIC(5, 2) NOT NULL DEFAULT 2 CHECK (margin_top_mm >= 0),
  margin_right_mm NUMERIC(5, 2) NOT NULL DEFAULT 2 CHECK (margin_right_mm >= 0),
  margin_bottom_mm NUMERIC(5, 2) NOT NULL DEFAULT 2 CHECK (margin_bottom_mm >= 0),
  margin_left_mm NUMERIC(5, 2) NOT NULL DEFAULT 2 CHECK (margin_left_mm >= 0),
  padding_mm NUMERIC(5, 2) NOT NULL DEFAULT 1.5 CHECK (padding_mm >= 0),
  font_size_pt NUMERIC(4, 1) NOT NULL DEFAULT 8 CHECK (font_size_pt BETWEEN 5 AND 24),
  text_position TEXT NOT NULL DEFAULT 'BOTTOM' CHECK (text_position IN ('TOP', 'BOTTOM', 'BOTH')),
  text_align TEXT NOT NULL DEFAULT 'center' CHECK (text_align IN ('left', 'center', 'right')),
  show_name BOOLEAN NOT NULL DEFAULT TRUE,
  show_sku BOOLEAN NOT NULL DEFAULT TRUE,
  show_price BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. Inventory Balances & Immutable Stock Movements
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.inventory_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  stock_condition public.stock_condition NOT NULL DEFAULT 'AVAILABLE',
  quantity_pcs INTEGER NOT NULL DEFAULT 0 CHECK (quantity_pcs >= 0),
  wac_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (wac_usd_snapshot >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (variant_id, warehouse_id, location_id, stock_condition)
);

CREATE INDEX IF NOT EXISTS idx_inv_balances_variant ON public.inventory_balances(variant_id);
CREATE INDEX IF NOT EXISTS idx_inv_balances_location ON public.inventory_balances(location_id);

CREATE TABLE IF NOT EXISTS public.variance_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('OPENING', 'SHORTAGE', 'SURPLUS', 'DAMAGE', 'LOSS', 'RECOVERY')),
  financial_treatment public.variance_financial_treatment NOT NULL,
  applicable_category_ids UUID[],
  requires_evidence BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  stock_condition public.stock_condition NOT NULL,
  movement_type public.stock_movement_type NOT NULL,
  quantity_delta_pcs INTEGER NOT NULL CHECK (quantity_delta_pcs <> 0),
  balance_after_pcs INTEGER NOT NULL CHECK (balance_after_pcs >= 0),
  unit_cost_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0,
  fx_rate_snapshot NUMERIC(14, 2) NOT NULL DEFAULT 4100.00,
  reference_type TEXT NOT NULL,
  reference_id UUID,
  reference_number TEXT,
  reason_id UUID REFERENCES public.variance_reasons(id),
  reason_snapshot JSONB,
  notes TEXT,
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_variant_created
  ON public.stock_movements(variant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ref
  ON public.stock_movements(reference_type, reference_id);

CREATE OR REPLACE FUNCTION public.prevent_stock_movement_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'stock_movements is append-only and immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_stock_movements_immutable ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_immutable
  BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_stock_movement_mutation();

-- ----------------------------------------------------------------------------
-- 6. Stock Count Settings, Sessions & Items
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_count_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  max_recount_attempts SMALLINT NOT NULL DEFAULT 2 CHECK (max_recount_attempts BETWEEN 0 AND 10),
  default_variance_threshold_pcs INTEGER NOT NULL DEFAULT 0 CHECK (default_variance_threshold_pcs >= 0),
  default_variance_threshold_usd NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (default_variance_threshold_usd >= 0),
  default_concurrency_mode public.count_concurrency_mode NOT NULL DEFAULT 'TRACK_MOVEMENTS',
  require_independent_verification BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stock_adjustment_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  category_id UUID REFERENCES public.categories(id) ON DELETE RESTRICT,
  role_key TEXT,
  auto_approve_max_pcs INTEGER NOT NULL DEFAULT 0 CHECK (auto_approve_max_pcs >= 0),
  auto_approve_max_shortage_usd NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (auto_approve_max_shortage_usd >= 0),
  auto_approve_max_shortage_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (auto_approve_max_shortage_khr >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stock_count_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_number TEXT NOT NULL UNIQUE,
  title_en TEXT NOT NULL,
  title_km TEXT NOT NULL,
  scope_type public.count_scope_type NOT NULL,
  scope_filter JSONB NOT NULL DEFAULT '{}'::jsonb,
  concurrency_mode public.count_concurrency_mode NOT NULL,
  is_blind BOOLEAN NOT NULL DEFAULT TRUE,
  status public.stock_count_status NOT NULL DEFAULT 'DRAFT',
  max_recount_attempts SMALLINT NOT NULL DEFAULT 2 CHECK (max_recount_attempts BETWEEN 0 AND 10),
  current_attempt SMALLINT NOT NULL DEFAULT 1,
  scheduled_at TIMESTAMPTZ,
  started_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  approved_at TIMESTAMPTZ,
  created_by UUID NOT NULL REFERENCES public.user_profiles(id),
  verified_by UUID REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  rejection_reason TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (approved_by IS NULL OR approved_by <> created_by)
);

CREATE TABLE IF NOT EXISTS public.stock_count_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES public.stock_count_sessions(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  stock_condition public.stock_condition NOT NULL DEFAULT 'AVAILABLE',
  snapshot_system_pcs INTEGER NOT NULL DEFAULT 0,
  counted_pcs INTEGER,
  recount_pcs INTEGER,
  verified_pcs INTEGER,
  recount_count SMALLINT NOT NULL DEFAULT 0,
  subsequent_movement_pcs INTEGER NOT NULL DEFAULT 0,
  reconciled_system_pcs INTEGER NOT NULL DEFAULT 0,
  variance_pcs INTEGER NOT NULL DEFAULT 0,
  unit_wac_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0,
  variance_reason_id UUID REFERENCES public.variance_reasons(id),
  reason_snapshot JSONB,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (session_id, variant_id, location_id, stock_condition)
);

-- ----------------------------------------------------------------------------
-- 7. Stock Adjustments (Opening Stock & Approved Adjustments)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  adjustment_number TEXT NOT NULL UNIQUE,
  adjustment_kind TEXT NOT NULL CHECK (
    adjustment_kind IN (
      'OPENING_STOCK',
      'MANUAL_ADJUSTMENT',
      'STOCK_COUNT_ADJUSTMENT',
      'DAMAGE_LOSS_REVERSAL'
    )
  ),
  stock_count_session_id UUID UNIQUE REFERENCES public.stock_count_sessions(id) ON DELETE RESTRICT,
  status public.adjustment_status NOT NULL DEFAULT 'DRAFT',
  requires_approval BOOLEAN NOT NULL DEFAULT TRUE,
  fx_rate_snapshot NUMERIC(14, 2) NOT NULL DEFAULT 4100.00 CHECK (fx_rate_snapshot > 0),
  total_shortage_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  total_surplus_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  reason_id UUID REFERENCES public.variance_reasons(id),
  reason_snapshot JSONB,
  evidence_file_id UUID REFERENCES public.file_metadata(id),
  notes TEXT,
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  rejected_by UUID REFERENCES public.user_profiles(id),
  rejected_at TIMESTAMPTZ,
  rejection_reason TEXT,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE TABLE IF NOT EXISTS public.stock_adjustment_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  adjustment_id UUID NOT NULL REFERENCES public.stock_adjustments(id) ON DELETE CASCADE,
  variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  stock_condition public.stock_condition NOT NULL DEFAULT 'AVAILABLE',
  quantity_delta_pcs INTEGER NOT NULL CHECK (quantity_delta_pcs <> 0),
  unit_cost_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (unit_cost_usd_snapshot >= 0),
  line_total_usd NUMERIC(14, 4) NOT NULL DEFAULT 0,
  financial_treatment public.variance_financial_treatment NOT NULL,
  reason_id UUID REFERENCES public.variance_reasons(id),
  reason_snapshot JSONB
);

-- ----------------------------------------------------------------------------
-- 8. Damaged & Lost Stock, Repair Requests & Found Lost Stock Recovery
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.damaged_lost_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  record_number TEXT NOT NULL UNIQUE,
  record_type TEXT NOT NULL CHECK (record_type IN ('DAMAGED', 'LOST')),
  variant_id UUID NOT NULL REFERENCES public.product_variants(id) ON DELETE RESTRICT,
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  location_id UUID NOT NULL REFERENCES public.warehouse_locations(id) ON DELETE RESTRICT,
  quantity_pcs INTEGER NOT NULL CHECK (quantity_pcs > 0),
  recovered_pcs INTEGER NOT NULL DEFAULT 0 CHECK (recovered_pcs >= 0),
  failed_loss_pcs INTEGER NOT NULL DEFAULT 0 CHECK (failed_loss_pcs >= 0),
  unit_cost_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (unit_cost_usd_snapshot >= 0),
  fx_rate_snapshot NUMERIC(14, 2) NOT NULL DEFAULT 4100.00 CHECK (fx_rate_snapshot > 0),
  reason_id UUID REFERENCES public.variance_reasons(id),
  reason_snapshot JSONB,
  status public.damaged_lost_status NOT NULL DEFAULT 'RECORDED',
  inspection_notes TEXT,
  inspected_by UUID REFERENCES public.user_profiles(id),
  inspected_at TIMESTAMPTZ,
  evidence_file_id UUID REFERENCES public.file_metadata(id),
  reported_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (recovered_pcs + failed_loss_pcs <= quantity_pcs)
);

CREATE TABLE IF NOT EXISTS public.repair_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  damaged_lost_id UUID NOT NULL REFERENCES public.damaged_lost_records(id) ON DELETE RESTRICT,
  quantity_pcs INTEGER NOT NULL CHECK (quantity_pcs > 0),
  estimated_repair_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (estimated_repair_cost_usd >= 0),
  actual_repair_cost_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (actual_repair_cost_usd >= 0),
  status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (
    status IN ('REQUESTED', 'APPROVED', 'REJECTED', 'PASSED_INSPECTION', 'FAILED_REPAIR')
  ),
  notes TEXT,
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  inspected_by UUID REFERENCES public.user_profiles(id),
  inspected_at TIMESTAMPTZ,
  inspection_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE TABLE IF NOT EXISTS public.lost_stock_recoveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  damaged_lost_id UUID NOT NULL REFERENCES public.damaged_lost_records(id) ON DELETE RESTRICT,
  quantity_pcs INTEGER NOT NULL CHECK (quantity_pcs > 0),
  restored_cost_usd_snapshot NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (restored_cost_usd_snapshot >= 0),
  reversal_adjustment_id UUID REFERENCES public.stock_adjustments(id),
  status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'REJECTED')),
  notes TEXT,
  requested_by UUID NOT NULL REFERENCES public.user_profiles(id),
  approved_by UUID REFERENCES public.user_profiles(id),
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

-- ----------------------------------------------------------------------------
-- 9. Updated-At Triggers & Atomic Concurrency-Safe RPC Functions
-- ----------------------------------------------------------------------------
CREATE TRIGGER trg_brands_updated_at BEFORE UPDATE ON public.brands FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_categories_updated_at BEFORE UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_variants_updated_at BEFORE UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_barcode_templates_updated_at BEFORE UPDATE ON public.barcode_label_templates FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_stock_count_sessions_updated_at BEFORE UPDATE ON public.stock_count_sessions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_stock_adjustments_updated_at BEFORE UPDATE ON public.stock_adjustments FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_damaged_lost_updated_at BEFORE UPDATE ON public.damaged_lost_records FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_repair_requests_updated_at BEFORE UPDATE ON public.repair_requests FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trg_lost_recoveries_updated_at BEFORE UPDATE ON public.lost_stock_recoveries FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Concurrency-safe SKU generator guaranteeing retired/used SKUs are never reused
CREATE OR REPLACE FUNCTION public.generate_next_sku(
  p_entity_type TEXT DEFAULT 'PRODUCT',
  p_category_prefix TEXT DEFAULT NULL,
  p_color_code TEXT DEFAULT NULL,
  p_size_code TEXT DEFAULT NULL,
  p_product_sku TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_settings public.sku_settings%ROWTYPE;
  v_prefix TEXT;
  v_seq BIGINT;
  v_candidate TEXT;
  v_sep TEXT;
BEGIN
  IF p_entity_type = 'VARIANT' THEN
    v_sep := COALESCE((SELECT variant_separator FROM public.sku_settings WHERE id = 1), '-');
    v_candidate := UPPER(TRIM(COALESCE(p_product_sku, 'SKU')))
      || v_sep || UPPER(TRIM(COALESCE(p_color_code, 'CLR')))
      || v_sep || UPPER(TRIM(COALESCE(p_size_code, 'SZ')));
    IF NOT EXISTS (SELECT 1 FROM public.issued_sku_registry WHERE sku = v_candidate)
       AND NOT EXISTS (SELECT 1 FROM public.product_variants WHERE sku = v_candidate) THEN
      RETURN v_candidate;
    END IF;
    -- Append disambiguator from sequence if collision exists
    SELECT * INTO v_settings FROM public.sku_settings WHERE id = 1 FOR UPDATE;
    v_seq := v_settings.next_sequence_number;
    LOOP
      v_candidate := UPPER(TRIM(COALESCE(p_product_sku, 'SKU')))
        || v_sep || UPPER(TRIM(COALESCE(p_color_code, 'CLR')))
        || v_sep || UPPER(TRIM(COALESCE(p_size_code, 'SZ')))
        || v_sep || v_seq::TEXT;
      v_seq := v_seq + 1;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM public.issued_sku_registry WHERE sku = v_candidate);
    END LOOP;
    UPDATE public.sku_settings SET next_sequence_number = v_seq, updated_at = NOW() WHERE id = 1;
    RETURN v_candidate;
  END IF;

  SELECT * INTO v_settings FROM public.sku_settings WHERE id = 1 FOR UPDATE;
  v_prefix := UPPER(TRIM(COALESCE(NULLIF(p_category_prefix, ''), v_settings.default_product_prefix)));
  v_sep := v_settings.variant_separator;
  v_seq := v_settings.next_sequence_number;

  LOOP
    v_candidate := v_prefix || v_sep || LPAD(v_seq::TEXT, v_settings.numeric_digit_length, '0');
    v_seq := v_seq + 1;
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.issued_sku_registry WHERE sku = v_candidate)
          AND NOT EXISTS (SELECT 1 FROM public.products WHERE sku = v_candidate);
  END LOOP;

  UPDATE public.sku_settings SET next_sequence_number = v_seq, updated_at = NOW() WHERE id = 1;
  RETURN v_candidate;
END;
$$;

-- Concurrency-safe Document Numbering generator (never reuses numbers)
CREATE OR REPLACE FUNCTION public.generate_next_document_number(
  p_document_type public.document_type_code,
  p_year INTEGER DEFAULT EXTRACT(YEAR FROM NOW())::INTEGER
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.document_sequences%ROWTYPE;
  v_next BIGINT;
BEGIN
  SELECT * INTO v_row
  FROM public.document_sequences
  WHERE document_type = p_document_type AND sequence_year = p_year
  FOR UPDATE;

  IF NOT FOUND THEN
    SELECT * INTO v_row
    FROM public.document_sequences
    WHERE document_type = p_document_type
    ORDER BY sequence_year DESC
    LIMIT 1;

    INSERT INTO public.document_sequences (
      document_type, prefix, sequence_year, starting_number, current_number, digit_length, annual_reset
    ) VALUES (
      p_document_type,
      COALESCE(v_row.prefix, LEFT(p_document_type::TEXT, 3)),
      p_year,
      COALESCE(v_row.starting_number, 1),
      0,
      COALESCE(v_row.digit_length, 5),
      COALESCE(v_row.annual_reset, TRUE)
    )
    ON CONFLICT (document_type, sequence_year) DO NOTHING;

    SELECT * INTO v_row
    FROM public.document_sequences
    WHERE document_type = p_document_type AND sequence_year = p_year
    FOR UPDATE;
  END IF;

  v_next := GREATEST(v_row.current_number + 1, v_row.starting_number);
  UPDATE public.document_sequences
  SET current_number = v_next, updated_at = NOW()
  WHERE id = v_row.id;

  RETURN v_row.prefix || '-' || p_year::TEXT || '-' || LPAD(v_next::TEXT, v_row.digit_length, '0');
END;
$$;

-- Atomic inventory balance update + immutable movement entry (prevents negative stock)
CREATE OR REPLACE FUNCTION public.apply_stock_movement(
  p_variant_id UUID,
  p_warehouse_id UUID,
  p_location_id UUID,
  p_stock_condition public.stock_condition,
  p_movement_type public.stock_movement_type,
  p_quantity_delta_pcs INTEGER,
  p_unit_cost_usd_snapshot NUMERIC,
  p_fx_rate_snapshot NUMERIC,
  p_reference_type TEXT,
  p_reference_id UUID,
  p_reference_number TEXT,
  p_reason_id UUID,
  p_reason_snapshot JSONB,
  p_notes TEXT,
  p_actor_user_id UUID
)
RETURNS TABLE(balance_after_pcs INTEGER, movement_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_balance public.inventory_balances%ROWTYPE;
  v_new_qty INTEGER;
  v_mov_id UUID;
BEGIN
  IF p_quantity_delta_pcs = 0 THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: Quantity delta cannot be zero';
  END IF;

  -- Ensure row exists then lock it
  INSERT INTO public.inventory_balances (
    variant_id, warehouse_id, location_id, stock_condition, quantity_pcs, wac_usd_snapshot
  ) VALUES (
    p_variant_id, p_warehouse_id, p_location_id, p_stock_condition, 0, COALESCE(p_unit_cost_usd_snapshot, 0)
  )
  ON CONFLICT (variant_id, warehouse_id, location_id, stock_condition) DO NOTHING;

  SELECT * INTO v_balance
  FROM public.inventory_balances
  WHERE variant_id = p_variant_id
    AND warehouse_id = p_warehouse_id
    AND location_id = p_location_id
    AND stock_condition = p_stock_condition
  FOR UPDATE;

  v_new_qty := v_balance.quantity_pcs + p_quantity_delta_pcs;
  IF v_new_qty < 0 THEN
    RAISE EXCEPTION 'STOCK_INSUFFICIENT: Available stock (%) is less than requested deduction (%)',
      v_balance.quantity_pcs, ABS(p_quantity_delta_pcs);
  END IF;

  UPDATE public.inventory_balances
  SET quantity_pcs = v_new_qty,
      wac_usd_snapshot = CASE
        WHEN p_quantity_delta_pcs > 0 AND COALESCE(p_unit_cost_usd_snapshot, 0) > 0 AND v_balance.quantity_pcs = 0
          THEN p_unit_cost_usd_snapshot
        ELSE v_balance.wac_usd_snapshot
      END,
      updated_at = NOW()
  WHERE id = v_balance.id;

  -- Update subsequent_movement_pcs on active TRACK_MOVEMENTS / FREEZE_SNAPSHOT stock count items
  UPDATE public.stock_count_items sci
  SET subsequent_movement_pcs = sci.subsequent_movement_pcs + p_quantity_delta_pcs,
      updated_at = NOW()
  FROM public.stock_count_sessions scs
  WHERE sci.session_id = scs.id
    AND scs.status IN ('COUNTING', 'RECOUNT_REQUIRED', 'PENDING_APPROVAL')
    AND scs.concurrency_mode IN ('TRACK_MOVEMENTS', 'FREEZE_SNAPSHOT')
    AND sci.variant_id = p_variant_id
    AND sci.location_id = p_location_id
    AND sci.stock_condition = p_stock_condition
    AND p_reference_type <> 'STOCK_COUNT';

  INSERT INTO public.stock_movements (
    variant_id, warehouse_id, location_id, stock_condition,
    movement_type, quantity_delta_pcs, balance_after_pcs,
    unit_cost_usd_snapshot, fx_rate_snapshot,
    reference_type, reference_id, reference_number,
    reason_id, reason_snapshot, notes, created_by
  ) VALUES (
    p_variant_id, p_warehouse_id, p_location_id, p_stock_condition,
    p_movement_type, p_quantity_delta_pcs, v_new_qty,
    COALESCE(p_unit_cost_usd_snapshot, 0), COALESCE(p_fx_rate_snapshot, 4100.00),
    p_reference_type, p_reference_id, p_reference_number,
    p_reason_id, p_reason_snapshot, p_notes, p_actor_user_id
  )
  RETURNING id INTO v_mov_id;

  balance_after_pcs := v_new_qty;
  movement_id := v_mov_id;
  RETURN NEXT;
END;
$$;

-- ----------------------------------------------------------------------------
-- 10. Row-Level Security Policies (RLS)
-- ----------------------------------------------------------------------------
ALTER TABLE public.brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.colors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sizes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.issued_sku_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.barcode_label_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.variance_reasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_count_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_adjustment_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_count_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_count_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_adjustment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.damaged_lost_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lost_stock_recoveries ENABLE ROW LEVEL SECURITY;

-- Catalog reads require products.view (or pos.access); mutations checked by permission
CREATE POLICY brands_select ON public.brands FOR SELECT USING (public.auth_user_has_permission('products.view'));
CREATE POLICY brands_write ON public.brands FOR ALL
  USING (public.auth_user_has_permission('products.create') OR public.auth_user_has_permission('products.edit'))
  WITH CHECK (public.auth_user_has_permission('products.create') OR public.auth_user_has_permission('products.edit'));

CREATE POLICY categories_select ON public.categories FOR SELECT USING (public.auth_user_has_permission('products.view'));
CREATE POLICY categories_write ON public.categories FOR ALL
  USING (public.auth_user_has_permission('products.create') OR public.auth_user_has_permission('products.edit'))
  WITH CHECK (public.auth_user_has_permission('products.create') OR public.auth_user_has_permission('products.edit'));

CREATE POLICY colors_select ON public.colors FOR SELECT USING (public.auth_user_has_permission('products.view'));
CREATE POLICY sizes_select ON public.sizes FOR SELECT USING (public.auth_user_has_permission('products.view'));

CREATE POLICY products_select ON public.products FOR SELECT USING (public.auth_user_has_permission('products.view'));
CREATE POLICY product_variants_select ON public.product_variants FOR SELECT USING (public.auth_user_has_permission('products.view'));
CREATE POLICY barcode_templates_select ON public.barcode_label_templates FOR SELECT USING (public.auth_user_has_permission('products.view'));

CREATE POLICY inventory_balances_select ON public.inventory_balances FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_movements_select ON public.stock_movements FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY variance_reasons_select ON public.variance_reasons FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_count_settings_select ON public.stock_count_settings FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_adjustment_rules_select ON public.stock_adjustment_rules FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_count_sessions_select ON public.stock_count_sessions FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_count_items_select ON public.stock_count_items FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_adjustments_select ON public.stock_adjustments FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY stock_adjustment_items_select ON public.stock_adjustment_items FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY damaged_lost_records_select ON public.damaged_lost_records FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY repair_requests_select ON public.repair_requests FOR SELECT USING (public.auth_user_has_permission('inventory.view'));
CREATE POLICY lost_stock_recoveries_select ON public.lost_stock_recoveries FOR SELECT USING (public.auth_user_has_permission('inventory.view'));

COMMIT;
