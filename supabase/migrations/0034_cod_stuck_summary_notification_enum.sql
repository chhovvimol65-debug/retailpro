-- ============================================================================
-- RetailPro — Migration 0034: Add COD_STUCK_SUMMARY to notification_type enum
-- Status: Additive enum expansion (must run outside transaction block)
-- ============================================================================

ALTER TYPE public.notification_type ADD VALUE IF NOT EXISTS 'COD_STUCK_SUMMARY';
