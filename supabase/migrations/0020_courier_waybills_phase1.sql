-- ============================================================================
-- RetailPro — Migration 0020: Courier Waybills & Tracking (Phase 1)
-- Status: Additive migration (requires 0001..0019 applied first)
--
-- Scope (Phase 1 — Manual + Dual-Barcode Scan, No AI yet):
--   1. Enumerations:
--      - public.courier_fee_payment_type ('PP_CASH', 'PP_PM', 'CC_CASH', 'OTHER')
--      - public.shipment_extraction_source ('MANUAL', 'SCAN', 'AI', 'IMPORT')
--      - public.waybill_review_status ('DRAFT_AI', 'NEEDS_RESCAN', 'APPROVED', 'LINKED', 'REJECTED')
--      - public.shipment_reconciliation_status ('UNRECONCILED', 'MATCHED', 'VARIANCE_FLAGGED', 'SETTLED', 'DISPUTED')
--   2. Table: public.courier_fee_rules
--      - Configurable per-courier fee percentage & KHR rounding rule (e.g. J&T 1% CEIL 100 KHR)
--   3. Table: public.courier_shipments
--      - Links shipping_providers + optional sales invoice with real J&T thermal label fields:
--        AWB, non-unique sorting/bill code, FB page, ship date, hub/service/branch/branch-phone,
--        shipping_fee_payment_type (coexists with COD >= 0), weight, delivery fee, COD KHR/USD,
--        courier FX vs RetailPro FX snapshot, expected/actual courier fee, net payout, payout date,
--        dual-barcode triple-check fields, review & reconciliation status.
--   4. Permission: 'cod.waybill.manage' seeded & granted to admin, manager, cashier, stock_keeper.
--   5. Row-Level Security (RLS) enabled on new tables.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Enumerations (Idempotent)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'courier_fee_payment_type') THEN
    CREATE TYPE public.courier_fee_payment_type AS ENUM (
      'PP_CASH',
      'PP_PM',
      'CC_CASH',
      'OTHER'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'shipment_extraction_source') THEN
    CREATE TYPE public.shipment_extraction_source AS ENUM (
      'MANUAL',
      'SCAN',
      'AI',
      'IMPORT'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'waybill_review_status') THEN
    CREATE TYPE public.waybill_review_status AS ENUM (
      'DRAFT_AI',
      'NEEDS_RESCAN',
      'APPROVED',
      'LINKED',
      'REJECTED'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'shipment_reconciliation_status') THEN
    CREATE TYPE public.shipment_reconciliation_status AS ENUM (
      'UNRECONCILED',
      'MATCHED',
      'VARIANCE_FLAGGED',
      'SETTLED',
      'DISPUTED'
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Courier Fee Rules
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.courier_fee_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipping_provider_id UUID NOT NULL REFERENCES public.shipping_providers(id) ON DELETE RESTRICT,
  rule_name TEXT NOT NULL,
  fee_pct NUMERIC(6, 4) NOT NULL DEFAULT 1.0000 CHECK (fee_pct >= 0 AND fee_pct <= 100),
  rounding_step_khr INTEGER NOT NULL DEFAULT 100 CHECK (rounding_step_khr IN (1, 10, 50, 100, 500, 1000)),
  rounding_mode TEXT NOT NULL DEFAULT 'CEIL' CHECK (rounding_mode IN ('CEIL', 'ROUND', 'FLOOR')),
  min_fee_khr NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (min_fee_khr >= 0),
  max_fee_khr NUMERIC(14, 2) CHECK (max_fee_khr IS NULL OR max_fee_khr >= 0),
  tolerance_khr NUMERIC(14, 2) NOT NULL DEFAULT 100 CHECK (tolerance_khr >= 0),
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_courier_fee_rules_provider_active
  ON public.courier_fee_rules (shipping_provider_id, effective_from DESC)
  WHERE is_active = TRUE;

DROP TRIGGER IF EXISTS trg_courier_fee_rules_updated_at ON public.courier_fee_rules;
CREATE TRIGGER trg_courier_fee_rules_updated_at
  BEFORE UPDATE ON public.courier_fee_rules
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed default J&T Express Cambodia 1% CEIL-to-100-KHR rule idempotently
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

-- ----------------------------------------------------------------------------
-- 3. Courier Shipments (Waybills)
--    NOTE:
--    - waybill_sorting_code (Bill No., e.g. A02-131-801) is intentionally NON-UNIQUE
--      because courier routing/hub sorting codes repeat across parcels.
--    - shipping_fee_payment_type (e.g. PP_CASH) and cod_amount_khr are independent:
--      a parcel can have BOTH PP_CASH = 6,200 KHR prepaid shipping AND COD = 48,000 KHR,
--      or PP_CASH = 6,200 KHR and COD = 0 KHR (non-COD shipment).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.courier_shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shipping_provider_id UUID NOT NULL REFERENCES public.shipping_providers(id) ON DELETE RESTRICT,
  sale_id UUID NULL REFERENCES public.sales(id) ON DELETE RESTRICT,

  awb_number TEXT NOT NULL,
  waybill_sorting_code TEXT,
  fb_page_name TEXT,
  ship_date DATE NOT NULL DEFAULT CURRENT_DATE,
  label_printed_at TIMESTAMPTZ,

  hub_code TEXT,
  service_code TEXT,
  delivery_branch TEXT,
  branch_phone TEXT,

  recipient_name_waybill TEXT,
  recipient_phone_waybill TEXT,
  recipient_address_waybill TEXT,
  sender_info_waybill TEXT,

  shipping_fee_payment_type public.courier_fee_payment_type NOT NULL DEFAULT 'PP_CASH',
  weight_kg NUMERIC(8, 3) CHECK (weight_kg IS NULL OR weight_kg >= 0),
  delivery_fee_khr NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (delivery_fee_khr >= 0),

  cod_amount_khr NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (cod_amount_khr >= 0),
  cod_amount_usd NUMERIC(14, 4) CHECK (cod_amount_usd IS NULL OR cod_amount_usd >= 0),
  courier_fx_rate NUMERIC(14, 2) CHECK (courier_fx_rate IS NULL OR courier_fx_rate > 0),
  retailpro_fx_rate_snapshot NUMERIC(14, 2) CHECK (retailpro_fx_rate_snapshot IS NULL OR retailpro_fx_rate_snapshot > 0),

  expected_courier_fee_khr NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (expected_courier_fee_khr >= 0),
  actual_courier_fee_khr NUMERIC(14, 2) CHECK (actual_courier_fee_khr IS NULL OR actual_courier_fee_khr >= 0),
  net_payout_khr NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (net_payout_khr >= 0),
  payout_date DATE,

  source public.shipment_extraction_source NOT NULL DEFAULT 'MANUAL',
  barcode_top_awb TEXT,
  barcode_bottom_awb TEXT,
  triple_check_passed BOOLEAN NOT NULL DEFAULT FALSE,

  review_status public.waybill_review_status NOT NULL DEFAULT 'APPROVED',
  reconciliation_status public.shipment_reconciliation_status NOT NULL DEFAULT 'UNRECONCILED',

  notes TEXT,
  reviewed_by UUID REFERENCES public.user_profiles(id),
  reviewed_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce unique active AWB per courier (soft-rejected waybills can be re-attached)
CREATE UNIQUE INDEX IF NOT EXISTS idx_courier_shipments_provider_awb_active
  ON public.courier_shipments (shipping_provider_id, awb_number)
  WHERE review_status <> 'REJECTED';

-- Enforce at most one active waybill per linked sale invoice
CREATE UNIQUE INDEX IF NOT EXISTS idx_courier_shipments_sale_active
  ON public.courier_shipments (sale_id)
  WHERE sale_id IS NOT NULL AND review_status <> 'REJECTED';

CREATE INDEX IF NOT EXISTS idx_courier_shipments_ship_date
  ON public.courier_shipments (ship_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_courier_shipments_reconcile_status
  ON public.courier_shipments (reconciliation_status, ship_date DESC);

CREATE INDEX IF NOT EXISTS idx_courier_shipments_sorting_code
  ON public.courier_shipments (waybill_sorting_code)
  WHERE waybill_sorting_code IS NOT NULL;

DROP TRIGGER IF EXISTS trg_courier_shipments_updated_at ON public.courier_shipments;
CREATE TRIGGER trg_courier_shipments_updated_at
  BEFORE UPDATE ON public.courier_shipments
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. Row-Level Security (RLS)
-- ----------------------------------------------------------------------------
ALTER TABLE public.courier_fee_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.courier_shipments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS courier_fee_rules_read ON public.courier_fee_rules;
CREATE POLICY courier_fee_rules_read ON public.courier_fee_rules
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS courier_fee_rules_manage ON public.courier_fee_rules;
CREATE POLICY courier_fee_rules_manage ON public.courier_fee_rules
  FOR ALL USING (public.auth_user_has_permission('settings.manage'))
  WITH CHECK (public.auth_user_has_permission('settings.manage'));

DROP POLICY IF EXISTS courier_shipments_read ON public.courier_shipments;
CREATE POLICY courier_shipments_read ON public.courier_shipments
  FOR SELECT USING (
    public.auth_user_has_permission('pos.access')
    OR public.auth_user_has_permission('cod.waybill.manage')
    OR public.auth_user_has_permission('reports.view')
  );

DROP POLICY IF EXISTS courier_shipments_write ON public.courier_shipments;
CREATE POLICY courier_shipments_write ON public.courier_shipments
  FOR ALL USING (public.auth_user_has_permission('cod.waybill.manage'))
  WITH CHECK (public.auth_user_has_permission('cod.waybill.manage'));

-- ----------------------------------------------------------------------------
-- 5. RBAC Permission Seed ('cod.waybill.manage')
-- ----------------------------------------------------------------------------
INSERT INTO public.permissions (permission_key, module, action, label_en, label_km)
VALUES (
  'cod.waybill.manage',
  'sales',
  'edit',
  'Manage Courier Waybills & Tracking',
  'គ្រប់គ្រងប័ណ្ណដឹកជញ្ជូន និងការតាមដាន'
)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.permission_key = 'cod.waybill.manage'
WHERE r.role_key IN ('admin', 'manager', 'cashier', 'stock_keeper')
ON CONFLICT DO NOTHING;

COMMIT;
