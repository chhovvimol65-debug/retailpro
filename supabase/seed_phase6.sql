-- ============================================================================
-- RetailPro Phase 6 Seed Data (Idempotent)
-- File: supabase/seed_phase6.sql
-- ============================================================================

-- 1. Core Chart of Accounts (Functional Currency: USD)
INSERT INTO public.ledger_accounts (code, name_en, name_km, account_type, normal_balance, description, is_system, is_active)
VALUES
  ('1010', 'Cash on Hand', 'សាច់ប្រាក់ក្នុងដៃ', 'ASSET', 'DEBIT', 'Physical USD & KHR cash drawers', TRUE, TRUE),
  ('1020', 'Bank & Mobile Banking', 'គណនីធនាគារ និងធនាគារចល័ត', 'ASSET', 'DEBIT', 'ABA, ACLEDA, KHQR, and bank transfers', TRUE, TRUE),
  ('1030', 'Courier COD Clearing', 'សមតុល្យ COD តាមក្រុមហ៊ុនដឹកជញ្ជូន', 'ASSET', 'DEBIT', 'Clearing balance for COD parcel collections confirmed via courier without touching cash sessions', TRUE, TRUE),
  ('1100', 'Accounts Receivable', 'គណនីត្រូវទទួលពីអតិថិជន', 'ASSET', 'DEBIT', 'Customer credit & installment balances', TRUE, TRUE),
  ('1200', 'Inventory Asset', 'ទ្រព្យសកម្មស្តុកទំនិញ', 'ASSET', 'DEBIT', 'WH-MAIN inventory valuation at WAC', TRUE, TRUE),
  ('2010', 'Accounts Payable — Suppliers', 'បំណុលត្រូវបង់អ្នកផ្គត់ផ្គង់', 'LIABILITY', 'CREDIT', 'Confirmed supplier purchase payables', TRUE, TRUE),
  ('2020', 'Shipping & Freight Clearing', 'គណនីបង់ថ្លៃដឹកជញ្ជូន', 'LIABILITY', 'CREDIT', 'Carrier shipping payable & landed clearing', TRUE, TRUE),
  ('2030', 'Accrued Operating Expenses Payable', 'បំណុលចំណាយប្រតិបត្តិការត្រូវបង់', 'LIABILITY', 'CREDIT', 'Approved unpaid operating expenses', TRUE, TRUE),
  ('2040', 'Landed Charge Clearing', 'គណនីចំណាយបន្ថែមលើទំនិញ', 'LIABILITY', 'CREDIT', 'Packaging, loading, handling clearing', TRUE, TRUE),
  ('3010', 'Opening Balance Equity', 'មូលធនសមតុល្យបើកដំបូង', 'EQUITY', 'CREDIT', 'Opening stock & initial balance equity', TRUE, TRUE),
  ('4010', 'Sales Revenue', 'ចំណូលពីការលក់', 'REVENUE', 'CREDIT', 'Retail & wholesale bag sales revenue', TRUE, TRUE),
  ('4020', 'Sales Returns & Allowances', 'ការប្រគល់ទំនិញលក់ត្រឡប់', 'REVENUE', 'DEBIT', 'Contra revenue for customer returns', TRUE, TRUE),
  ('5010', 'Cost of Goods Sold (COGS)', 'ថ្លៃដើមទំនិញលក់ (COGS)', 'COGS', 'DEBIT', 'Historical WAC snapshot COGS on sales', TRUE, TRUE),
  ('5020', 'Inventory Cost Adjustment (COGS)', 'ការកែតម្រូវថ្លៃដើមទំនិញលក់រួច', 'COGS', 'DEBIT', 'Already-sold portion of post-receipt cost adjustments', TRUE, TRUE),
  ('6010', 'Inventory Shortage & Loss Expense', 'ចំណាយខ្វះស្តុក និងទំនិញបាត់បង់', 'EXPENSE', 'DEBIT', 'Shortages, lost stock & recovery offsets', TRUE, TRUE),
  ('6020', 'Damaged Stock Write-Off Expense', 'ចំណាយទំនិញខូចខាត', 'EXPENSE', 'DEBIT', 'Damaged stock & failed repair losses', TRUE, TRUE),
  ('6030', 'Shipping & Delivery Expense', 'ចំណាយដឹកជញ្ជូន', 'EXPENSE', 'DEBIT', 'Non-capitalized shipping expenses', TRUE, TRUE),
  ('6100', 'Rent & Utilities Expense', 'ចំណាយជួលទីតាំង និងទឹកភ្លើង', 'EXPENSE', 'DEBIT', 'Store and warehouse rent, power, internet', TRUE, TRUE),
  ('6110', 'Salaries & Wages Expense', 'ចំណាយប្រាក់បៀវត្សរ៍បុគ្គលិក', 'EXPENSE', 'DEBIT', 'Staff compensation', TRUE, TRUE),
  ('6120', 'Marketing & Packaging Supplies', 'ចំណាយផ្សព្វផ្សាយ និងសម្ភារៈវេចខ្ចប់', 'EXPENSE', 'DEBIT', 'Store bags, ads, promotions', TRUE, TRUE),
  ('6190', 'General Operating Expense', 'ចំណាយប្រតិបត្តិការទូទៅ', 'EXPENSE', 'DEBIT', 'Miscellaneous operational expenses', TRUE, TRUE)
ON CONFLICT (code) DO NOTHING;

-- 2. Default Payment Methods (Admin-Configurable)
INSERT INTO public.payment_methods (code, method_type, name_en, name_km, ledger_account_code, affects_cash_session, supports_usd, supports_khr, is_system, is_active)
VALUES
  ('CASH', 'CASH', 'Cash Drawer', 'សាច់ប្រាក់', '1010', TRUE, TRUE, TRUE, TRUE, TRUE),
  ('BANK_TRANSFER', 'BANK_TRANSFER', 'Bank Transfer', 'ផ្ទេរប្រាក់តាមធនាគារ', '1020', FALSE, TRUE, TRUE, TRUE, TRUE),
  ('ABA_KHQR', 'MOBILE_BANKING', 'ABA / KHQR', 'ABA / KHQR', '1020', FALSE, TRUE, TRUE, FALSE, TRUE),
  ('CARD', 'CARD', 'Debit / Credit Card', 'កាតធនាគារ', '1020', FALSE, TRUE, TRUE, FALSE, TRUE),
  ('COD_VIA_COURIER', 'OTHER', 'COD via courier', 'COD តាមរយៈ courier', '1030', FALSE, TRUE, TRUE, TRUE, TRUE)
ON CONFLICT (code) DO NOTHING;

-- 3. Default Expense Categories
INSERT INTO public.expense_categories (code, name_en, name_km, ledger_account_code, description, is_active)
VALUES
  ('RENT_UTIL', 'Rent & Utilities', 'ថ្លៃជួល និងទឹកភ្លើង', '6100', 'Store/warehouse rent, electricity, water, internet', TRUE),
  ('PAYROLL', 'Staff Salaries & Allowances', 'ប្រាក់បៀវត្សរ៍បុគ្គលិក', '6110', 'Monthly staff payroll and commissions', TRUE),
  ('MARKETING', 'Marketing & Packaging', 'ផ្សព្វផ្សាយ និងសម្ភារៈវេចខ្ចប់', '6120', 'Store bags, social ads, promotional materials', TRUE),
  ('LOGISTICS', 'Local Delivery & Logistics', 'ដឹកជញ្ជូនក្នុងស្រុក', '6030', 'Courier and transport fees not allocated to PO inventory', TRUE),
  ('GENERAL', 'General & Office Supplies', 'ចំណាយទូទៅ និងការិយាល័យ', '6190', 'Maintenance, stationery, and miscellaneous store costs', TRUE)
ON CONFLICT (code) DO NOTHING;

-- 4. 2026 Financial Periods (Jan–Dec)
INSERT INTO public.financial_periods (period_code, period_year, period_month, start_date, end_date, status)
SELECT
  '2026-' || LPAD(m::TEXT, 2, '0'),
  2026,
  m,
  make_date(2026, m, 1),
  (make_date(2026, m, 1) + INTERVAL '1 month - 1 day')::DATE,
  'OPEN'::public.financial_period_status
FROM generate_series(1, 12) AS m
ON CONFLICT (period_code) DO NOTHING;

-- 5. Ensure 2026 Document Sequences for Phase 6
INSERT INTO public.document_sequences (document_type, prefix, sequence_year, starting_number, current_number, digit_length, annual_reset)
VALUES
  ('EXPENSE', 'EXP', 2026, 1, 0, 5, TRUE),
  ('CUSTOMER_PAYMENT', 'CPAY', 2026, 1, 0, 5, TRUE),
  ('SUPPLIER_PAYMENT', 'SPAY', 2026, 1, 0, 5, TRUE)
ON CONFLICT (document_type, sequence_year) DO NOTHING;
