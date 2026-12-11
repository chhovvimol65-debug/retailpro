-- ============================================================================
-- RetailPro — Migration 0028: Daily Caps on Gemini Waybill AI Extraction
-- Scope:
--   1. Add configurable per-user (`waybill_ai_daily_user_limit`, default 200)
--      and store-wide (`waybill_ai_daily_global_limit`, default 1000) daily caps
--      to `public.system_settings`.
--   2. Create `public.waybill_ai_daily_usage` keyed by `(usage_date, scope_key)`
--      with RLS enabled (no public/authenticated policies; service-role/RPC only).
--   3. Add atomic, deadlock-free `SECURITY DEFINER` RPCs:
--      - `public.consume_waybill_ai_daily_quota(p_user_id, p_usage_date)`
--      - `public.release_waybill_ai_daily_quota(p_user_id, p_usage_date)`
-- ============================================================================

BEGIN;

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS waybill_ai_daily_user_limit INTEGER NOT NULL DEFAULT 200
    CHECK (waybill_ai_daily_user_limit >= 0 AND waybill_ai_daily_user_limit <= 100000);

ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS waybill_ai_daily_global_limit INTEGER NOT NULL DEFAULT 1000
    CHECK (waybill_ai_daily_global_limit >= 0 AND waybill_ai_daily_global_limit <= 1000000);

CREATE TABLE IF NOT EXISTS public.waybill_ai_daily_usage (
  usage_date DATE NOT NULL,
  scope_key TEXT NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (usage_date, scope_key)
);

CREATE INDEX IF NOT EXISTS idx_waybill_ai_daily_usage_date
  ON public.waybill_ai_daily_usage (usage_date);

ALTER TABLE public.waybill_ai_daily_usage ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.consume_waybill_ai_daily_quota(
  p_user_id UUID,
  p_usage_date DATE DEFAULT (NOW() AT TIME ZONE 'Asia/Phnom_Penh')::DATE
)
RETURNS TABLE (
  allowed BOOLEAN,
  limit_scope TEXT,
  usage_date DATE,
  user_used INTEGER,
  user_limit INTEGER,
  global_used INTEGER,
  global_limit INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_usage_date DATE := COALESCE(p_usage_date, (NOW() AT TIME ZONE 'Asia/Phnom_Penh')::DATE);
  v_user_scope TEXT;
  v_user_limit INTEGER := 200;
  v_global_limit INTEGER := 1000;
  v_global_count INTEGER := 0;
  v_user_count INTEGER := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_FAILED: actor user_id is required for daily AI quota check';
  END IF;

  v_user_scope := 'USER:' || p_user_id::TEXT;

  SELECT
    GREATEST(0, COALESCE(waybill_ai_daily_user_limit, 200)),
    GREATEST(0, COALESCE(waybill_ai_daily_global_limit, 1000))
  INTO v_user_limit, v_global_limit
  FROM public.system_settings
  WHERE id = 1;

  IF NOT FOUND THEN
    v_user_limit := 200;
    v_global_limit := 1000;
  END IF;

  -- Idempotently ensure daily counter rows exist for GLOBAL and USER scopes
  INSERT INTO public.waybill_ai_daily_usage (usage_date, scope_key, request_count, updated_at)
  VALUES
    (v_usage_date, 'GLOBAL', 0, NOW()),
    (v_usage_date, v_user_scope, 0, NOW())
  ON CONFLICT (usage_date, scope_key) DO NOTHING;

  -- Acquire row locks in strict canonical order ('GLOBAL' then 'USER:<uuid>') to prevent deadlocks
  SELECT request_count INTO v_global_count
  FROM public.waybill_ai_daily_usage
  WHERE public.waybill_ai_daily_usage.usage_date = v_usage_date
    AND public.waybill_ai_daily_usage.scope_key = 'GLOBAL'
  FOR UPDATE;

  SELECT request_count INTO v_user_count
  FROM public.waybill_ai_daily_usage
  WHERE public.waybill_ai_daily_usage.usage_date = v_usage_date
    AND public.waybill_ai_daily_usage.scope_key = v_user_scope
  FOR UPDATE;

  v_global_count := COALESCE(v_global_count, 0);
  v_user_count := COALESCE(v_user_count, 0);

  IF v_global_count >= v_global_limit THEN
    RETURN QUERY
    SELECT
      FALSE,
      'GLOBAL'::TEXT,
      v_usage_date,
      v_user_count,
      v_user_limit,
      v_global_count,
      v_global_limit;
    RETURN;
  END IF;

  IF v_user_count >= v_user_limit THEN
    RETURN QUERY
    SELECT
      FALSE,
      'USER'::TEXT,
      v_usage_date,
      v_user_count,
      v_user_limit,
      v_global_count,
      v_global_limit;
    RETURN;
  END IF;

  UPDATE public.waybill_ai_daily_usage
  SET
    request_count = public.waybill_ai_daily_usage.request_count + 1,
    updated_at = NOW()
  WHERE public.waybill_ai_daily_usage.usage_date = v_usage_date
    AND public.waybill_ai_daily_usage.scope_key IN ('GLOBAL', v_user_scope);

  RETURN QUERY
  SELECT
    TRUE,
    NULL::TEXT,
    v_usage_date,
    (v_user_count + 1)::INTEGER,
    v_user_limit,
    (v_global_count + 1)::INTEGER,
    v_global_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_waybill_ai_daily_quota(
  p_user_id UUID,
  p_usage_date DATE DEFAULT (NOW() AT TIME ZONE 'Asia/Phnom_Penh')::DATE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_usage_date DATE := COALESCE(p_usage_date, (NOW() AT TIME ZONE 'Asia/Phnom_Penh')::DATE);
  v_user_scope TEXT;
  v_dummy INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN;
  END IF;

  v_user_scope := 'USER:' || p_user_id::TEXT;

  -- Lock in the exact same canonical order as consume_waybill_ai_daily_quota
  SELECT request_count INTO v_dummy
  FROM public.waybill_ai_daily_usage
  WHERE public.waybill_ai_daily_usage.usage_date = v_usage_date
    AND public.waybill_ai_daily_usage.scope_key = 'GLOBAL'
  FOR UPDATE;

  SELECT request_count INTO v_dummy
  FROM public.waybill_ai_daily_usage
  WHERE public.waybill_ai_daily_usage.usage_date = v_usage_date
    AND public.waybill_ai_daily_usage.scope_key = v_user_scope
  FOR UPDATE;

  UPDATE public.waybill_ai_daily_usage
  SET
    request_count = GREATEST(0, public.waybill_ai_daily_usage.request_count - 1),
    updated_at = NOW()
  WHERE public.waybill_ai_daily_usage.usage_date = v_usage_date
    AND public.waybill_ai_daily_usage.scope_key IN ('GLOBAL', v_user_scope)
    AND public.waybill_ai_daily_usage.request_count > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_waybill_ai_daily_quota(UUID, DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_waybill_ai_daily_quota(UUID, DATE)
  TO service_role;

REVOKE EXECUTE ON FUNCTION public.release_waybill_ai_daily_quota(UUID, DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_waybill_ai_daily_quota(UUID, DATE)
  TO service_role;

COMMIT;
