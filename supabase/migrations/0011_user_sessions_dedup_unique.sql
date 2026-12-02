-- ============================================================================
-- RetailPro — Migration 0011: Deduplicate user_sessions & enforce uniqueness
-- Fixes spurious AUTH_SESSION_REVOKED logouts caused by concurrent session
-- registrations inserting duplicate (user_id, auth_session_id) rows.
-- ============================================================================

-- 1. Keep at most one row per (user_id, auth_session_id).
--    Prefer revoked rows first (fail-closed) so a revoked session can never be
--    re-activated by a stale duplicate row; otherwise keep the latest active row.
WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY user_id, auth_session_id
      ORDER BY
        CASE WHEN revoked_at IS NOT NULL THEN 0 ELSE 1 END ASC,
        revoked_at DESC NULLS LAST,
        last_active_at DESC NULLS LAST,
        login_at DESC NULLS LAST,
        id DESC
    ) AS rn
  FROM public.user_sessions
)
DELETE FROM public.user_sessions
WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

-- 2. Prevent future duplicate rows for the same (user_id, auth_session_id)
CREATE UNIQUE INDEX IF NOT EXISTS uq_user_sessions_user_auth_session
  ON public.user_sessions(user_id, auth_session_id);
