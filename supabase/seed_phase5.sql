-- ============================================================================
-- RetailPro Phase 5 Seed Data (Idempotent)
-- File: supabase/seed_phase5.sql
-- ============================================================================

-- Default Cash Registers on WH-MAIN
INSERT INTO public.cash_registers (code, name_en, name_km, warehouse_id, is_active)
SELECT
  v.code,
  v.name_en,
  v.name_km,
  w.id,
  TRUE
FROM (
  VALUES
    ('REG-01', 'Main Counter Register', 'បញ្ជរគិតលុយកណ្តាល'),
    ('REG-02', 'Wholesale Counter Register', 'បញ្ជរគិតលុយលក់ដុំ')
) AS v(code, name_en, name_km)
CROSS JOIN public.warehouses w
WHERE w.code = 'WH-MAIN'
ON CONFLICT (code) DO NOTHING;

-- Default Role Discount Limits & Wholesale/Credit Permissions
INSERT INTO public.role_discount_limits (role_id, max_discount_pct, max_discount_usd, allow_wholesale_price, allow_credit_sale)
SELECT
  r.id,
  CASE r.role_key
    WHEN 'admin' THEN 100.00
    WHEN 'manager' THEN 25.00
    WHEN 'cashier' THEN 5.00
    ELSE 0.00
  END,
  CASE r.role_key
    WHEN 'admin' THEN 100000.0000
    WHEN 'manager' THEN 200.0000
    WHEN 'cashier' THEN 10.0000
    ELSE 0.0000
  END,
  CASE WHEN r.role_key IN ('admin', 'manager', 'cashier') THEN TRUE ELSE FALSE END,
  CASE WHEN r.role_key IN ('admin', 'manager') THEN TRUE ELSE FALSE END
FROM public.roles r
ON CONFLICT (role_id) DO NOTHING;

-- Default Void Approval Thresholds
INSERT INTO public.void_approval_thresholds (transaction_type, role_id, auto_approve_max_usd, requires_admin_above_usd, is_active)
SELECT 'SALE_VOID', NULL, 0.0000, 50.0000, TRUE
WHERE NOT EXISTS (
  SELECT 1 FROM public.void_approval_thresholds WHERE transaction_type = 'SALE_VOID' AND role_id IS NULL
);

-- Ensure 2026 document sequences exist for Phase 5
INSERT INTO public.document_sequences (document_type, prefix, sequence_year, starting_number, current_number, digit_length, annual_reset)
VALUES
  ('SALES_INVOICE', 'INV', 2026, 1, 0, 5, TRUE),
  ('SALES_RETURN', 'SRET', 2026, 1, 0, 5, TRUE),
  ('CUSTOMER_PAYMENT', 'CPAY', 2026, 1, 0, 5, TRUE)
ON CONFLICT (document_type, sequence_year) DO NOTHING;
