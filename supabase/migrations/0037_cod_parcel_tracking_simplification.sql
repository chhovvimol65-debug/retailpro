-- ============================================================================
-- RetailPro — Migration 0037: Simplified COD Parcel Tracking Workflow
-- Additive-only & idempotent (safe on live Supabase PostgreSQL; never modifies 0001..0036)
--
-- Scope:
--   1. Seed RBAC permission `cod.received.confirm` and grant ONLY to `admin` and `manager`.
--   2. Add generic `OTHER` courier row in `public.shipping_providers`.
--   3. Add Asset clearing account `1030` ('Courier COD Clearing') in `public.ledger_accounts`.
--   4. Add non-cash-session payment method `COD_VIA_COURIER` ('COD via courier' /
--      'COD តាមរយៈ courier') linked to `1030` (`affects_cash_session = FALSE`).
--   5. Add configurable COD tracking & payout UI settings on `public.system_settings`:
--      - `cod_require_waybill_before_dispatch` (DEFAULT TRUE)
--      - `cod_no_waybill_overdue_hours` (DEFAULT 24, CHECK BETWEEN 1 AND 720)
--      - `courier_payout_reconciliation_enabled` (DEFAULT FALSE)
-- ============================================================================

BEGIN;

-- 1. RBAC Permission: 'cod.received.confirm' (Admin & Manager only)
INSERT INTO public.permissions (permission_key, module, action, label_en, label_km)
VALUES (
  'cod.received.confirm',
  'sales',
  'approve',
  'Confirm COD Recipient Received / Not Received',
  'បញ្ជាក់អ្នកទទួលបានទទួលប្រាក់ COD ឬមិនបានទទួល/ត្រឡប់វិញ'
)
ON CONFLICT (permission_key) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.permission_key = 'cod.received.confirm'
WHERE r.role_key IN ('admin', 'manager')
ON CONFLICT DO NOTHING;

-- 2. Generic 'OTHER' Courier Provider (awb_pattern = NULL)
INSERT INTO public.shipping_providers (code, name_en, name_km, phone, notes, awb_pattern, is_active)
VALUES (
  'OTHER',
  'Other Courier',
  'ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេងទៀត',
  NULL,
  'Generic courier provider for COD parcels outside JTE / VET',
  NULL,
  TRUE
)
ON CONFLICT (code) DO NOTHING;

-- 3. Asset Ledger Account '1030' — Courier COD Clearing
INSERT INTO public.ledger_accounts (code, name_en, name_km, account_type, normal_balance, description, is_system, is_active)
VALUES (
  '1030',
  'Courier COD Clearing',
  'សមតុល្យ COD តាមក្រុមហ៊ុនដឹកជញ្ជូន',
  'ASSET',
  'DEBIT',
  'Clearing balance for COD parcel collections confirmed via courier without touching cash sessions',
  TRUE,
  TRUE
)
ON CONFLICT (code) DO NOTHING;

-- 4. Payment Method 'COD_VIA_COURIER' (never touches cash sessions)
INSERT INTO public.payment_methods (
  code,
  method_type,
  name_en,
  name_km,
  ledger_account_code,
  affects_cash_session,
  supports_usd,
  supports_khr,
  is_system,
  is_active
)
VALUES (
  'COD_VIA_COURIER',
  'OTHER',
  'COD via courier',
  'COD តាមរយៈ courier',
  '1030',
  FALSE,
  TRUE,
  TRUE,
  TRUE,
  TRUE
)
ON CONFLICT (code) DO NOTHING;

-- 5. System Settings toggles & thresholds for COD Parcel Tracking
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS cod_require_waybill_before_dispatch BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS cod_no_waybill_overdue_hours INTEGER NOT NULL DEFAULT 24
    CHECK (cod_no_waybill_overdue_hours BETWEEN 1 AND 720),
  ADD COLUMN IF NOT EXISTS courier_payout_reconciliation_enabled BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
