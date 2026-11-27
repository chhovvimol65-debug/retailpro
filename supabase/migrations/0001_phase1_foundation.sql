-- ============================================================================
-- RetailPro Phase 1 Foundation Migration
-- File: supabase/migrations/0001_phase1_foundation.sql
-- Status: Staged locally for review before applying to live Supabase PostgreSQL
--
-- Scope:
--   1. Extensions & Enumerations
--   2. Roles, Permissions, Role-Permission Mapping, User Profiles & Overrides
--   3. User Sessions (Server-side session revocation tracking)
--   4. System Settings (Store info, FX rate, Theme, Receipt, Brand colors)
--   5. Single Warehouse & Internal Locations (Rack / Shelf / Bin)
--   6. Separate SKU Settings & Document Numbering Sequences
--   7. Immutable Audit Logs, Error Logs, and Private File Metadata
--   8. Row-Level Security (RLS) Helper Functions & Policies
--   9. Immutability & Last-Active-Admin Protection Triggers
-- ============================================================================

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Enumerations
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'locale_code') THEN
    CREATE TYPE public.locale_code AS ENUM ('km', 'en');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'currency_code') THEN
    CREATE TYPE public.currency_code AS ENUM ('USD', 'KHR');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'theme_mode') THEN
    CREATE TYPE public.theme_mode AS ENUM ('light', 'dark', 'system');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'override_effect') THEN
    CREATE TYPE public.override_effect AS ENUM ('ALLOW', 'DENY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'document_type_code') THEN
    CREATE TYPE public.document_type_code AS ENUM (
      'SALES_INVOICE',
      'PURCHASE_ORDER',
      'STOCK_ADJUSTMENT',
      'EXPENSE',
      'SALES_RETURN',
      'PURCHASE_RETURN',
      'CUSTOMER_PAYMENT',
      'SUPPLIER_PAYMENT'
    );
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Roles, Permissions & User Profiles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_key TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  description_en TEXT,
  description_km TEXT,
  is_system_role BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  permission_key TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  label_en TEXT NOT NULL,
  label_km TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS public.user_profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name_en TEXT NOT NULL,
  full_name_km TEXT,
  phone TEXT,
  role_id UUID NOT NULL REFERENCES public.roles(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  preferred_locale public.locale_code NOT NULL DEFAULT 'km',
  preferred_theme public.theme_mode NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_role_active
  ON public.user_profiles(role_id, is_active)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.user_permission_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  effect public.override_effect NOT NULL,
  reason TEXT,
  granted_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, permission_id)
);

-- ----------------------------------------------------------------------------
-- 3. User Sessions (Server-Side Session Registry & Revocation)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  auth_session_id TEXT NOT NULL,
  device_label TEXT,
  browser_label TEXT,
  ip_address INET,
  login_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES public.user_profiles(id)
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
  ON public.user_sessions(user_id, last_active_at DESC)
  WHERE revoked_at IS NULL;

-- ----------------------------------------------------------------------------
-- 4. System Settings (Singleton Configuration Row)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.system_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  store_name_en TEXT NOT NULL DEFAULT 'RetailPro Store',
  store_name_km TEXT NOT NULL DEFAULT 'ហាង RetailPro',
  store_phone TEXT,
  store_email TEXT,
  store_address_en TEXT,
  store_address_km TEXT,
  logo_file_id UUID,
  default_locale public.locale_code NOT NULL DEFAULT 'km',
  default_currency public.currency_code NOT NULL DEFAULT 'USD',
  functional_currency public.currency_code NOT NULL DEFAULT 'USD',
  exchange_rate_usd_to_khr NUMERIC(14, 2) NOT NULL DEFAULT 4100.00 CHECK (exchange_rate_usd_to_khr > 0),
  default_theme public.theme_mode NOT NULL DEFAULT 'system',
  brand_primary_hex TEXT NOT NULL DEFAULT '#0F766E' CHECK (brand_primary_hex ~ '^#[0-9A-Fa-f]{6}$'),
  receipt_paper_width_mm SMALLINT NOT NULL DEFAULT 80 CHECK (receipt_paper_width_mm IN (58, 80)),
  receipt_header_en TEXT,
  receipt_header_km TEXT,
  receipt_footer_en TEXT DEFAULT 'Thank you for your business!',
  receipt_footer_km TEXT DEFAULT 'សូមអរគុណសម្រាប់ការគាំទ្រ!',
  updated_by UUID REFERENCES public.user_profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. Single Warehouse & Internal Storage Locations (Rack / Shelf / Bin)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.warehouses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  singleton_guard BOOLEAN NOT NULL DEFAULT TRUE UNIQUE CHECK (singleton_guard = TRUE),
  code TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_km TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.warehouse_locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  warehouse_id UUID NOT NULL REFERENCES public.warehouses(id) ON DELETE RESTRICT,
  location_code TEXT NOT NULL,
  rack TEXT NOT NULL,
  shelf TEXT NOT NULL,
  bin TEXT NOT NULL,
  max_pcs_capacity INTEGER CHECK (max_pcs_capacity IS NULL OR max_pcs_capacity >= 0),
  max_volume_cm3 NUMERIC(14, 2) CHECK (max_volume_cm3 IS NULL OR max_volume_cm3 >= 0),
  max_weight_kg NUMERIC(12, 3) CHECK (max_weight_kg IS NULL OR max_weight_kg >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (warehouse_id, location_code),
  UNIQUE (warehouse_id, rack, shelf, bin)
);

-- ----------------------------------------------------------------------------
-- 6. Separate SKU Settings & Document Numbering Sequences
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sku_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  default_product_prefix TEXT NOT NULL DEFAULT 'BAG',
  numeric_digit_length SMALLINT NOT NULL DEFAULT 4 CHECK (numeric_digit_length BETWEEN 3 AND 8),
  variant_separator TEXT NOT NULL DEFAULT '-',
  next_sequence_number BIGINT NOT NULL DEFAULT 1 CHECK (next_sequence_number >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.document_sequences (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_type public.document_type_code NOT NULL,
  prefix TEXT NOT NULL,
  sequence_year INTEGER NOT NULL CHECK (sequence_year BETWEEN 2020 AND 2100),
  starting_number BIGINT NOT NULL DEFAULT 1 CHECK (starting_number >= 1),
  current_number BIGINT NOT NULL DEFAULT 0 CHECK (current_number >= 0),
  digit_length SMALLINT NOT NULL DEFAULT 5 CHECK (digit_length BETWEEN 3 AND 10),
  annual_reset BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_type, sequence_year)
);

-- ----------------------------------------------------------------------------
-- 7. Immutable Audit Logs, Centralized Error Logs & Private File Metadata
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.user_profiles(id),
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  record_id TEXT NOT NULL,
  before_value JSONB,
  after_value JSONB,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_module_created
  ON public.audit_logs(module, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created
  ON public.audit_logs(actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.error_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  error_code TEXT NOT NULL,
  category TEXT NOT NULL,
  message_en TEXT NOT NULL,
  message_km TEXT NOT NULL,
  module TEXT NOT NULL,
  actor_user_id UUID REFERENCES public.user_profiles(id),
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_error_logs_created
  ON public.error_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS public.file_metadata (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_name TEXT NOT NULL,
  storage_path TEXT NOT NULL UNIQUE,
  original_filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  entity_type TEXT NOT NULL,
  entity_id UUID,
  is_private BOOLEAN NOT NULL DEFAULT TRUE,
  uploaded_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

-- ----------------------------------------------------------------------------
-- 8. Helper Functions & Triggers (Security + Data Integrity)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_roles_updated_at
  BEFORE UPDATE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_user_profiles_updated_at
  BEFORE UPDATE ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER trg_system_settings_updated_at
  BEFORE UPDATE ON public.system_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevent ordinary users or application bugs from mutating or deleting audit_logs
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only and immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable_update ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_immutable_update
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- Protect final active Admin from deactivation, soft-delete, or role change
CREATE OR REPLACE FUNCTION public.protect_last_active_admin()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  old_is_admin BOOLEAN;
  new_is_admin BOOLEAN;
  remaining_admins INTEGER;
BEGIN
  SELECT (r.role_key = 'admin') INTO old_is_admin
  FROM public.roles r WHERE r.id = OLD.role_id;

  IF TG_OP = 'DELETE' THEN
    IF old_is_admin AND OLD.is_active AND OLD.deleted_at IS NULL THEN
      SELECT COUNT(*) INTO remaining_admins
      FROM public.user_profiles up
      JOIN public.roles r ON r.id = up.role_id
      WHERE r.role_key = 'admin' AND up.is_active = TRUE AND up.deleted_at IS NULL AND up.id <> OLD.id;
      IF remaining_admins = 0 THEN
        RAISE EXCEPTION 'LAST_ADMIN_PROTECTED: Cannot delete the final active Admin';
      END IF;
    END IF;
    RETURN OLD;
  END IF;

  SELECT (r.role_key = 'admin') INTO new_is_admin
  FROM public.roles r WHERE r.id = NEW.role_id;

  IF old_is_admin AND OLD.is_active AND OLD.deleted_at IS NULL
     AND (NOT new_is_admin OR NOT NEW.is_active OR NEW.deleted_at IS NOT NULL) THEN
    SELECT COUNT(*) INTO remaining_admins
    FROM public.user_profiles up
    JOIN public.roles r ON r.id = up.role_id
    WHERE r.role_key = 'admin' AND up.is_active = TRUE AND up.deleted_at IS NULL AND up.id <> OLD.id;
    IF remaining_admins = 0 THEN
      RAISE EXCEPTION 'LAST_ADMIN_PROTECTED: Cannot remove administrative access from the final active Admin';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_last_active_admin ON public.user_profiles;
CREATE TRIGGER trg_protect_last_active_admin
  BEFORE UPDATE OR DELETE ON public.user_profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_last_active_admin();

-- Effective RBAC evaluation function in PostgreSQL (matches TypeScript evaluator)
CREATE OR REPLACE FUNCTION public.auth_user_has_permission(p_permission_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_override public.override_effect;
  v_role_allowed BOOLEAN;
BEGIN
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  -- Check active user profile
  IF NOT EXISTS (
    SELECT 1 FROM public.user_profiles up
    WHERE up.id = v_uid AND up.is_active = TRUE AND up.deleted_at IS NULL
  ) THEN
    RETURN FALSE;
  END IF;

  -- 1 & 2. User-specific override (DENY > ALLOW)
  SELECT upo.effect INTO v_override
  FROM public.user_permission_overrides upo
  JOIN public.permissions p ON p.id = upo.permission_id
  WHERE upo.user_id = v_uid AND p.permission_key = p_permission_key;

  IF v_override = 'DENY' THEN
    RETURN FALSE;
  ELSIF v_override = 'ALLOW' THEN
    RETURN TRUE;
  END IF;

  -- 3. Role-based permission
  SELECT EXISTS (
    SELECT 1
    FROM public.user_profiles up
    JOIN public.role_permissions rp ON rp.role_id = up.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE up.id = v_uid AND p.permission_key = p_permission_key
  ) INTO v_role_allowed;

  RETURN COALESCE(v_role_allowed, FALSE);
END;
$$;

-- ----------------------------------------------------------------------------
-- 9. Row-Level Security (RLS) Baseline
-- ----------------------------------------------------------------------------
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warehouse_locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sku_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_metadata ENABLE ROW LEVEL SECURITY;

-- Profiles: users read own profile; users.manage reads/edits all
CREATE POLICY user_profiles_select_self_or_admin ON public.user_profiles
  FOR SELECT USING (id = auth.uid() OR public.auth_user_has_permission('users.manage'));

CREATE POLICY user_profiles_update_admin ON public.user_profiles
  FOR UPDATE USING (public.auth_user_has_permission('users.manage'))
  WITH CHECK (public.auth_user_has_permission('users.manage'));

-- Roles & permissions: authenticated users can read catalog; roles.manage mutates
CREATE POLICY roles_select_authenticated ON public.roles
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY roles_manage_admin ON public.roles
  FOR ALL USING (public.auth_user_has_permission('roles.manage'))
  WITH CHECK (public.auth_user_has_permission('roles.manage'));

CREATE POLICY permissions_select_authenticated ON public.permissions
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY role_permissions_select_authenticated ON public.role_permissions
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY role_permissions_manage_admin ON public.role_permissions
  FOR ALL USING (public.auth_user_has_permission('roles.manage'))
  WITH CHECK (public.auth_user_has_permission('roles.manage'));

CREATE POLICY user_overrides_select_self_or_admin ON public.user_permission_overrides
  FOR SELECT USING (user_id = auth.uid() OR public.auth_user_has_permission('roles.manage'));

CREATE POLICY user_overrides_manage_admin ON public.user_permission_overrides
  FOR ALL USING (public.auth_user_has_permission('roles.manage'))
  WITH CHECK (public.auth_user_has_permission('roles.manage'));

-- Sessions: own sessions or users.manage
CREATE POLICY user_sessions_select_self_or_admin ON public.user_sessions
  FOR SELECT USING (user_id = auth.uid() OR public.auth_user_has_permission('users.manage'));

-- System settings & warehouse: authenticated read; settings.manage write
CREATE POLICY system_settings_select_auth ON public.system_settings
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY system_settings_update_admin ON public.system_settings
  FOR UPDATE USING (public.auth_user_has_permission('settings.manage'))
  WITH CHECK (public.auth_user_has_permission('settings.manage'));

CREATE POLICY warehouses_select_auth ON public.warehouses
  FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY warehouse_locations_select_auth ON public.warehouse_locations
  FOR SELECT USING (auth.uid() IS NOT NULL);

-- Audit logs: append-only via server/triggers; read requires audit.view
CREATE POLICY audit_logs_select_authorized ON public.audit_logs
  FOR SELECT USING (public.auth_user_has_permission('audit.view'));

CREATE POLICY error_logs_select_admin ON public.error_logs
  FOR SELECT USING (public.auth_user_has_permission('settings.manage'));

COMMIT;
