-- ============================================================================
-- RetailPro Phase 7 Migration: Reports & System Administration
-- File: supabase/migrations/0006_phase7_reports_admin.sql
-- Status: Staged locally for explicit user review & execution in Supabase SQL Editor
-- Dependencies: 0001..0005
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Enumerations (Idempotent)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'notification_type') THEN
    CREATE TYPE public.notification_type AS ENUM (
      'LOW_STOCK',
      'OUT_OF_STOCK',
      'PURCHASE',
      'STOCK_ADJUSTMENT',
      'PENDING_EXPENSE_APPROVAL',
      'SALES',
      'CUSTOMER_DEBT',
      'SUPPLIER_PAYMENT',
      'BACKUP_SUCCESS',
      'BACKUP_FAILURE'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'notification_priority') THEN
    CREATE TYPE public.notification_priority AS ENUM ('LOW', 'NORMAL', 'HIGH', 'CRITICAL');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'notification_delivery_status') THEN
    CREATE TYPE public.notification_delivery_status AS ENUM ('IN_APP_ONLY', 'PENDING', 'SENT', 'FAILED');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'backup_scope') THEN
    CREATE TYPE public.backup_scope AS ENUM ('DATABASE', 'STORAGE');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'backup_status') THEN
    CREATE TYPE public.backup_status AS ENUM ('COMPLETED', 'FAILED');
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Sequences for Backup Codes
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.backup_doc_seq START WITH 1 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION public.next_backup_code(p_prefix TEXT DEFAULT 'BKP')
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_num BIGINT;
  v_yr INTEGER := EXTRACT(YEAR FROM NOW())::INTEGER;
BEGIN
  v_num := nextval('public.backup_doc_seq');
  RETURN p_prefix || '-' || v_yr::TEXT || '-' || LPAD(v_num::TEXT, 5, '0');
END;
$$;

-- ----------------------------------------------------------------------------
-- 3. Additive Extensions to System Settings & File Metadata
-- ----------------------------------------------------------------------------
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS receipt_show_logo BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS receipt_show_customer BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS receipt_show_seller BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS receipt_default_locale public.locale_code NOT NULL DEFAULT 'km',
  ADD COLUMN IF NOT EXISTS default_dashboard_widgets JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.file_metadata
  ADD COLUMN IF NOT EXISTS notes TEXT,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- ----------------------------------------------------------------------------
-- 4. Configurable Dashboard Layouts (Global / Role / User)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dashboard_layouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('GLOBAL', 'ROLE', 'USER')),
  role_id UUID REFERENCES public.roles(id) ON DELETE CASCADE,
  user_id UUID REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  widgets JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_dashboard_layout_scope CHECK (
    (scope_type = 'GLOBAL' AND role_id IS NULL AND user_id IS NULL)
    OR (scope_type = 'ROLE' AND role_id IS NOT NULL AND user_id IS NULL)
    OR (scope_type = 'USER' AND user_id IS NOT NULL AND role_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_dashboard_layout_global
  ON public.dashboard_layouts (scope_type)
  WHERE scope_type = 'GLOBAL';

CREATE UNIQUE INDEX IF NOT EXISTS uq_dashboard_layout_role
  ON public.dashboard_layouts (role_id)
  WHERE scope_type = 'ROLE';

CREATE UNIQUE INDEX IF NOT EXISTS uq_dashboard_layout_user
  ON public.dashboard_layouts (user_id)
  WHERE scope_type = 'USER';

-- ----------------------------------------------------------------------------
-- 5. Notification Center & User Notification Preferences
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id UUID REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  target_permission TEXT,
  notification_type public.notification_type NOT NULL,
  priority public.notification_priority NOT NULL DEFAULT 'NORMAL',
  group_key TEXT NOT NULL,
  dedupe_key TEXT UNIQUE,
  title_en TEXT NOT NULL,
  title_km TEXT NOT NULL,
  body_en TEXT NOT NULL,
  body_km TEXT NOT NULL,
  entity_type TEXT,
  entity_id UUID,
  action_status TEXT NOT NULL DEFAULT 'NONE' CHECK (action_status IN ('NONE', 'PENDING', 'APPROVED', 'REJECTED')),
  actioned_by UUID REFERENCES public.user_profiles(id),
  actioned_at TIMESTAMPTZ,
  email_requested BOOLEAN NOT NULL DEFAULT FALSE,
  delivery_status public.notification_delivery_status NOT NULL DEFAULT 'IN_APP_ONLY',
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_error TEXT,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMPTZ,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_active_created
  ON public.notifications (created_at DESC)
  WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id UUID PRIMARY KEY REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  in_app_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  enabled_types JSONB NOT NULL DEFAULT '["LOW_STOCK","OUT_OF_STOCK","PURCHASE","STOCK_ADJUSTMENT","PENDING_EXPENSE_APPROVAL","SALES","CUSTOMER_DEBT","SUPPLIER_PAYMENT","BACKUP_SUCCESS","BACKUP_FAILURE"]'::jsonb,
  min_priority public.notification_priority NOT NULL DEFAULT 'LOW',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 6. Global Search History & Saved Search Filters
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.search_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  query_text TEXT NOT NULL,
  entity_scope TEXT NOT NULL DEFAULT 'ALL',
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  result_count INTEGER NOT NULL DEFAULT 0 CHECK (result_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_search_history_user_created
  ON public.search_history (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.saved_search_filters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  filter_name TEXT NOT NULL,
  query_text TEXT NOT NULL DEFAULT '',
  entity_scope TEXT NOT NULL DEFAULT 'ALL',
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, filter_name)
);

-- ----------------------------------------------------------------------------
-- 7. File Storage Policy Settings
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.file_storage_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  private_bucket_name TEXT NOT NULL DEFAULT 'retailpro-private',
  allowed_mime_types TEXT[] NOT NULL DEFAULT ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  max_file_size_bytes BIGINT NOT NULL DEFAULT 5242880 CHECK (max_file_size_bytes BETWEEN 102400 AND 52428800),
  upload_permission TEXT NOT NULL DEFAULT 'products.edit',
  view_permission TEXT NOT NULL DEFAULT 'products.view',
  download_permission TEXT NOT NULL DEFAULT 'reports.export',
  signed_url_ttl_seconds INTEGER NOT NULL DEFAULT 300 CHECK (signed_url_ttl_seconds BETWEEN 60 AND 3600),
  updated_by UUID REFERENCES public.user_profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 8. Backup Schedules, Backup Records & Restore History
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.backup_schedules (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  auto_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  frequency TEXT NOT NULL DEFAULT 'DAILY' CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY')),
  retention_days INTEGER NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 7 AND 365),
  include_storage_manifest BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  updated_by UUID REFERENCES public.user_profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.backup_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_code TEXT NOT NULL UNIQUE,
  backup_scope public.backup_scope NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('MANUAL', 'SCHEDULED', 'PRE_RESTORE')),
  status public.backup_status NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  schema_version TEXT NOT NULL DEFAULT 'phase-7',
  size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  record_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  snapshot_payload JSONB,
  storage_file_id UUID REFERENCES public.file_metadata(id),
  error_message TEXT,
  expires_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_backup_records_created
  ON public.backup_records (created_at DESC);

CREATE TABLE IF NOT EXISTS public.restore_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  backup_id UUID NOT NULL REFERENCES public.backup_records(id),
  pre_restore_backup_id UUID REFERENCES public.backup_records(id),
  validation_passed BOOLEAN NOT NULL,
  compatibility_checked BOOLEAN NOT NULL,
  admin_confirmed BOOLEAN NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('COMPLETED', 'FAILED', 'REJECTED')),
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_message TEXT,
  restored_by UUID NOT NULL REFERENCES public.user_profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 9. Row-Level Security (RLS)
-- ----------------------------------------------------------------------------
ALTER TABLE public.dashboard_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.search_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.saved_search_filters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.file_storage_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backup_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restore_history ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dashboard_layouts_select ON public.dashboard_layouts;
CREATE POLICY dashboard_layouts_select ON public.dashboard_layouts
  FOR SELECT USING (
    scope_type = 'GLOBAL'
    OR user_id = auth.uid()
    OR public.auth_user_has_permission('settings.manage')
    OR public.auth_user_has_permission('dashboard.view')
  );

DROP POLICY IF EXISTS dashboard_layouts_write ON public.dashboard_layouts;
CREATE POLICY dashboard_layouts_write ON public.dashboard_layouts
  FOR ALL USING (
    (scope_type = 'USER' AND user_id = auth.uid())
    OR public.auth_user_has_permission('settings.manage')
  )
  WITH CHECK (
    (scope_type = 'USER' AND user_id = auth.uid())
    OR public.auth_user_has_permission('settings.manage')
  );

DROP POLICY IF EXISTS notifications_select ON public.notifications;
CREATE POLICY notifications_select ON public.notifications
  FOR SELECT USING (
    auth.uid() IS NOT NULL
    AND deleted_at IS NULL
    AND (
      recipient_user_id IS NULL
      OR recipient_user_id = auth.uid()
      OR public.auth_user_has_permission('settings.manage')
    )
  );

DROP POLICY IF EXISTS notification_preferences_self ON public.notification_preferences;
CREATE POLICY notification_preferences_self ON public.notification_preferences
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS search_history_self ON public.search_history;
CREATE POLICY search_history_self ON public.search_history
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS saved_search_filters_self ON public.saved_search_filters;
CREATE POLICY saved_search_filters_self ON public.saved_search_filters
  FOR ALL USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS file_storage_settings_read ON public.file_storage_settings;
CREATE POLICY file_storage_settings_read ON public.file_storage_settings
  FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS file_storage_settings_write ON public.file_storage_settings;
CREATE POLICY file_storage_settings_write ON public.file_storage_settings
  FOR ALL USING (public.auth_user_has_permission('settings.manage'))
  WITH CHECK (public.auth_user_has_permission('settings.manage'));

DROP POLICY IF EXISTS backup_schedules_manage ON public.backup_schedules;
CREATE POLICY backup_schedules_manage ON public.backup_schedules
  FOR ALL USING (public.auth_user_has_permission('backups.manage'))
  WITH CHECK (public.auth_user_has_permission('backups.manage'));

DROP POLICY IF EXISTS backup_records_manage ON public.backup_records;
CREATE POLICY backup_records_manage ON public.backup_records
  FOR ALL USING (public.auth_user_has_permission('backups.manage'))
  WITH CHECK (public.auth_user_has_permission('backups.manage'));

DROP POLICY IF EXISTS restore_history_manage ON public.restore_history;
CREATE POLICY restore_history_manage ON public.restore_history
  FOR ALL USING (public.auth_user_has_permission('backups.manage'))
  WITH CHECK (public.auth_user_has_permission('backups.manage'));

COMMIT;
