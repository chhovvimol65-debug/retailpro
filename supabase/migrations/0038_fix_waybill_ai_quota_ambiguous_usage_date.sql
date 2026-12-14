-- ============================================================================
-- RetailPro — Migration 0038: Fix Ambiguous usage_date (42702) in AI Daily Quota RPC
-- Additive-only & idempotent (safe on live Supabase PostgreSQL; never modifies 0001..0037)
--
-- Root Cause:
--   `public.consume_waybill_ai_daily_quota` (from 0028) returns `TABLE (..., usage_date DATE, ...)`,
--   which declares an OUT variable named `usage_date` in PL/pgSQL.
--   `INSERT INTO public.waybill_ai_daily_usage (...) ON CONFLICT (usage_date, scope_key) DO NOTHING`
--   triggered PostgreSQL SQLSTATE 42702 ("column reference 'usage_date' is ambiguous").
--
-- Fix:
--   `CREATE OR REPLACE FUNCTION public.consume_waybill_ai_daily_quota` with full body from 0028,
--   adding `#variable_conflict use_column` and targeting `ON CONFLICT ON CONSTRAINT waybill_ai_daily_usage_pkey`.
-- ============================================================================

BEGIN;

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
#variable_conflict use_column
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
  ON CONFLICT ON CONSTRAINT waybill_ai_daily_usage_pkey DO NOTHING;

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

REVOKE EXECUTE ON FUNCTION public.consume_waybill_ai_daily_quota(UUID, DATE)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_waybill_ai_daily_quota(UUID, DATE)
  TO service_role;

COMMIT;
