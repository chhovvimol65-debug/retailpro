-- ============================================================================
-- RetailPro — Migration 0022: Courier Payout Batches & Excel Reconciliation (Phase 3)
-- Status: Additive migration (requires 0001..0021 applied first)
--
-- Scope (Phase 3 — J&T Excel Payout Import & Batch Settlement):
--   1. Table: public.courier_payout_batches
--      - Idempotent payout batch header (idempotency_key UNIQUE), courier provider,
--        payout date, payment method, optional owned cash session, courier FX rate,
--        source filename, aggregate KHR/USD totals, actor metadata.
--   2. Additive columns on public.courier_shipments:
--      - payout_batch_id (nullable FK to public.courier_payout_batches)
--      - variance_reason (TEXT NULL)
--      - reported_cod_khr (NUMERIC(14,2) NULL)
--      - reported_net_paid_khr (NUMERIC(14,2) NULL)
--   3. Indexes & RLS policies on public.courier_payout_batches.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Courier Payout Batches
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.courier_payout_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_number TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  shipping_provider_id UUID NOT NULL REFERENCES public.shipping_providers(id) ON DELETE RESTRICT,
  payout_date DATE NOT NULL,
  payment_method_id UUID NOT NULL REFERENCES public.payment_methods(id) ON DELETE RESTRICT,
  cash_session_id UUID NULL REFERENCES public.cash_sessions(id) ON DELETE RESTRICT,
  courier_fx_rate NUMERIC(14, 2) CHECK (courier_fx_rate IS NULL OR courier_fx_rate > 0),
  source_filename TEXT,
  total_shipments INTEGER NOT NULL DEFAULT 0 CHECK (total_shipments >= 0),
  total_cod_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_cod_khr >= 0),
  total_courier_fee_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_courier_fee_khr >= 0),
  total_net_payout_khr NUMERIC(16, 2) NOT NULL DEFAULT 0 CHECK (total_net_payout_khr >= 0),
  total_settled_usd NUMERIC(14, 4) NOT NULL DEFAULT 0 CHECK (total_settled_usd >= 0),
  notes TEXT,
  settled_by UUID NOT NULL REFERENCES public.user_profiles(id),
  settled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_courier_payout_batches_provider_date
  ON public.courier_payout_batches (shipping_provider_id, payout_date DESC, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. Additive Columns on public.courier_shipments
-- ----------------------------------------------------------------------------
ALTER TABLE public.courier_shipments
  ADD COLUMN IF NOT EXISTS payout_batch_id UUID REFERENCES public.courier_payout_batches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS variance_reason TEXT,
  ADD COLUMN IF NOT EXISTS reported_cod_khr NUMERIC(14, 2)
    CHECK (reported_cod_khr IS NULL OR reported_cod_khr >= 0),
  ADD COLUMN IF NOT EXISTS reported_net_paid_khr NUMERIC(14, 2)
    CHECK (reported_net_paid_khr IS NULL OR reported_net_paid_khr >= 0);

CREATE INDEX IF NOT EXISTS idx_courier_shipments_payout_batch
  ON public.courier_shipments (payout_batch_id)
  WHERE payout_batch_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. Row-Level Security (RLS)
-- ----------------------------------------------------------------------------
ALTER TABLE public.courier_payout_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS courier_payout_batches_read ON public.courier_payout_batches;
CREATE POLICY courier_payout_batches_read ON public.courier_payout_batches
  FOR SELECT USING (
    public.auth_user_has_permission('pos.access')
    OR public.auth_user_has_permission('cod.waybill.manage')
    OR public.auth_user_has_permission('reports.view')
  );

DROP POLICY IF EXISTS courier_payout_batches_write ON public.courier_payout_batches;
CREATE POLICY courier_payout_batches_write ON public.courier_payout_batches
  FOR ALL USING (public.auth_user_has_permission('cod.waybill.manage'))
  WITH CHECK (public.auth_user_has_permission('cod.waybill.manage'));

COMMIT;
