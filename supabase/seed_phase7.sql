-- ============================================================================
-- RetailPro Phase 7 Seed: Default Dashboard Layouts, File Storage & Backup Config
-- File: supabase/seed_phase7.sql
-- Idempotent seed script (safe to re-run)
-- ============================================================================

BEGIN;

INSERT INTO public.file_storage_settings (
  id,
  private_bucket_name,
  allowed_mime_types,
  max_file_size_bytes,
  upload_permission,
  view_permission,
  download_permission,
  signed_url_ttl_seconds
)
VALUES (
  1,
  'retailpro-private',
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
  5242880,
  'products.edit',
  'products.view',
  'reports.export',
  300
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.backup_schedules (
  id,
  auto_enabled,
  frequency,
  retention_days,
  include_storage_manifest
)
VALUES (1, FALSE, 'DAILY', 30, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.dashboard_layouts (scope_type, role_id, user_id, widgets)
VALUES (
  'GLOBAL',
  NULL,
  NULL,
  '[
    {"id":"kpi_sales","visible":true,"order":0,"cols":1},
    {"id":"kpi_profit","visible":true,"order":1,"cols":1},
    {"id":"kpi_receivables_payables","visible":true,"order":2,"cols":1},
    {"id":"analytics_by_period","visible":true,"order":3,"cols":3},
    {"id":"analytics_by_product","visible":true,"order":4,"cols":2},
    {"id":"analytics_by_staff","visible":true,"order":5,"cols":1}
  ]'::jsonb
)
ON CONFLICT (scope_type) WHERE scope_type = 'GLOBAL' DO NOTHING;

UPDATE public.system_settings
SET default_dashboard_widgets = '[
  {"id":"kpi_sales","visible":true,"order":0,"cols":1},
  {"id":"kpi_profit","visible":true,"order":1,"cols":1},
  {"id":"kpi_receivables_payables","visible":true,"order":2,"cols":1},
  {"id":"analytics_by_period","visible":true,"order":3,"cols":3},
  {"id":"analytics_by_product","visible":true,"order":4,"cols":2},
  {"id":"analytics_by_staff","visible":true,"order":5,"cols":1}
]'::jsonb
WHERE id = 1
  AND (default_dashboard_widgets IS NULL OR default_dashboard_widgets = '[]'::jsonb);

COMMIT;
