-- ============================================================================
-- RetailPro Migration 0008: Username-Only Login & Optional Recovery Email
-- File: supabase/migrations/0008_username_login.sql
--
-- Scope:
--   1. Add `username` column to public.user_profiles
--   2. Backfill existing accounts automatically from email prefix before `@`
--      with deterministic collision deduplication (_2, _3, ...)
--   3. Enforce lowercase format CHECK + NOT NULL + case-insensitive UNIQUE index
--   4. Allow public.user_profiles.email to be NULL (optional recovery email)
-- ============================================================================

BEGIN;

-- 1. Add username column (nullable initially for safe backfill)
ALTER TABLE public.user_profiles
  ADD COLUMN IF NOT EXISTS username TEXT;

-- 2. Backfill existing users from email local-part before `@`
WITH normalized_candidates AS (
  SELECT
    id,
    created_at,
    NULLIF(
      trim(both '._-' FROM regexp_replace(lower(split_part(COALESCE(email, ''), '@', 1)), '[^a-z0-9._-]+', '_', 'g')),
      ''
    ) AS raw_base
  FROM public.user_profiles
  WHERE username IS NULL
),
sized_candidates AS (
  SELECT
    id,
    created_at,
    CASE
      WHEN raw_base IS NULL OR length(raw_base) < 3 THEN
        left(COALESCE(raw_base, 'user') || '_' || substr(replace(id::text, '-', ''), 1, 4), 24)
      ELSE
        left(raw_base, 24)
    END AS base_username
  FROM normalized_candidates
),
ranked_candidates AS (
  SELECT
    id,
    base_username,
    ROW_NUMBER() OVER (PARTITION BY base_username ORDER BY created_at ASC, id ASC) AS dup_rank
  FROM sized_candidates
),
proposed_usernames AS (
  SELECT
    id,
    CASE
      WHEN dup_rank = 1 THEN base_username
      ELSE base_username || '_' || dup_rank::text
    END AS candidate_username
  FROM ranked_candidates
)
UPDATE public.user_profiles AS up
SET username = CASE
  WHEN EXISTS (
    SELECT 1
    FROM public.user_profiles existing
    WHERE lower(existing.username) = lower(p.candidate_username)
      AND existing.id <> up.id
  )
  THEN left(p.candidate_username, 24) || '_' || substr(replace(up.id::text, '-', ''), 1, 7)
  ELSE p.candidate_username
END
FROM proposed_usernames AS p
WHERE up.id = p.id
  AND up.username IS NULL;

-- 3. Enforce format, NOT NULL, and active-record uniqueness on username
ALTER TABLE public.user_profiles
  ALTER COLUMN username SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_user_profiles_username_format'
      AND conrelid = 'public.user_profiles'::regclass
  ) THEN
    ALTER TABLE public.user_profiles
      ADD CONSTRAINT chk_user_profiles_username_format
      CHECK (username ~ '^[a-z0-9._-]{3,32}$');
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_profiles_username_unique
  ON public.user_profiles (lower(username))
  WHERE deleted_at IS NULL;

-- 4. Make recovery email optional for staff accounts
ALTER TABLE public.user_profiles
  ALTER COLUMN email DROP NOT NULL;

COMMIT;
