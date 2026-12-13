-- ============================================================================
-- RetailPro Phase 1 Seed Data (Idempotent)
-- ============================================================================

INSERT INTO public.roles (role_key, name_en, name_km, description_en, description_km, is_system_role)
VALUES
  ('admin', 'Admin', 'អ្នកគ្រប់គ្រងប្រព័ន្ធ', 'Full system access and administrative control', 'សិទ្ធិគ្រប់គ្រងប្រព័ន្ធពេញលេញ', TRUE),
  ('manager', 'Manager', 'អ្នកគ្រប់គ្រងហាង', 'Operational approvals, reports, voiding, and inventory oversight', 'អនុម័តប្រតិបត្តិការ របាយការណ៍ និងការគ្រប់គ្រងស្តុក', TRUE),
  ('cashier', 'Cashier', 'អ្នកគិតលុយ', 'POS sales checkout and registered customer operations', 'ប្រតិបត្តិការលក់នៅ POS និងអតិថិជន', TRUE),
  ('stock_keeper', 'Stock Keeper', 'អ្នកគ្រប់គ្រងឃ្លាំង', 'Product, variant, warehouse location, and receiving operations', 'គ្រប់គ្រងទំនិញ ទីតាំងឃ្លាំង និងការទទួលទំនិញ', TRUE)
ON CONFLICT (role_key) DO NOTHING;

INSERT INTO public.permissions (permission_key, module, action, label_en, label_km)
VALUES
  ('dashboard.view', 'dashboard', 'view', 'View Dashboard', 'មើលផ្ទាំងគ្រប់គ្រង'),
  ('products.view', 'products', 'view', 'View Products', 'មើលទំនិញ'),
  ('products.create', 'products', 'create', 'Create Products', 'បង្កើតទំនិញ'),
  ('products.edit', 'products', 'edit', 'Edit Products', 'កែប្រែទំនិញ'),
  ('products.delete', 'products', 'delete', 'Deactivate Products', 'បិទដំណើរការទំនិញ'),
  ('inventory.view', 'inventory', 'view', 'View Inventory', 'មើលស្តុក'),
  ('inventory.adjust', 'inventory', 'create', 'Request Stock Adjustment', 'ស្នើសុំកែតម្រូវស្តុក'),
  ('inventory.approve', 'inventory', 'approve', 'Approve Stock Adjustment', 'អនុម័តកែតម្រូវស្តុក'),
  ('purchases.view', 'purchases', 'view', 'View Purchases', 'មើលការបញ្ជាទិញ'),
  ('purchases.create', 'purchases', 'create', 'Create Purchase Orders', 'បង្កើតការបញ្ជាទិញ'),
  ('purchases.approve', 'purchases', 'approve', 'Approve Purchase Orders', 'អនុម័តការបញ្ជាទិញ'),
  ('pos.access', 'pos', 'view', 'Access POS Checkout', 'ប្រើប្រាស់ POS'),
  ('pos.discount', 'pos', 'edit', 'Apply POS Discounts', 'ផ្តល់ការបញ្ចុះតម្លៃ POS'),
  ('sales.void', 'sales', 'approve', 'Void Sales Invoices', 'បោះបង់វិក្កយបត្រលក់'),
  ('cod.waybill.manage', 'sales', 'edit', 'Manage Courier Waybills & Tracking', 'គ្រប់គ្រងប័ណ្ណដឹកជញ្ជូន និងការតាមដាន'),
  ('cod.variance.approve', 'sales', 'approve', 'Approve Courier Payout Variances & AI Reviews', 'អនុម័តភាពខុសគ្នានៃការទូទាត់ COD និងប័ណ្ណដឹកជញ្ជូន AI'),
  ('cod.received.confirm', 'sales', 'approve', 'Confirm COD Recipient Received / Not Received', 'បញ្ជាក់អ្នកទទួលបានទទួលប្រាក់ COD ឬមិនបានទទួល/ត្រឡប់វិញ'),
  ('expenses.create', 'expenses', 'create', 'Create Expenses', 'បង្កើតចំណាយ'),
  ('expenses.approve', 'expenses', 'approve', 'Approve Expenses', 'អនុម័តចំណាយ'),
  ('payments.supplier.create', 'finance', 'create', 'Pay Supplier & Shipping Payables', 'បង់ប្រាក់អ្នកផ្គត់ផ្គង់ និងថ្លៃដឹកជញ្ជូន'),
  ('reports.view', 'reports', 'view', 'View Financial Reports', 'មើលរបាយការណ៍ហិរញ្ញវត្ថុ'),
  ('reports.export', 'reports', 'export', 'Export PDF & Excel', 'នាំចេញ PDF និង Excel'),
  ('users.manage', 'users', 'manage_settings', 'Manage Users', 'គ្រប់គ្រងអ្នកប្រើប្រាស់'),
  ('roles.manage', 'roles', 'manage_settings', 'Manage Roles & Permissions', 'គ្រប់គ្រងតួនាទី និងសិទ្ធិ'),
  ('settings.manage', 'settings', 'manage_settings', 'Manage System Settings', 'គ្រប់គ្រងការកំណត់ប្រព័ន្ធ'),
  ('audit.view', 'audit', 'view', 'View Audit Logs', 'មើលកំណត់ត្រាសវនកម្ម'),
  ('backups.manage', 'backups', 'manage_settings', 'Manage Backups', 'គ្រប់គ្រងការបម្រុងទុក')
ON CONFLICT (permission_key) DO NOTHING;

-- Grant all permissions to Admin
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.role_key = 'admin'
ON CONFLICT DO NOTHING;

-- Grant baseline permissions to Manager
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.permission_key IN (
  'dashboard.view', 'products.view', 'products.create', 'products.edit',
  'inventory.view', 'inventory.adjust', 'inventory.approve',
  'purchases.view', 'purchases.create', 'purchases.approve',
  'pos.access', 'pos.discount', 'sales.void', 'cod.waybill.manage', 'cod.variance.approve', 'cod.received.confirm',
  'expenses.create', 'expenses.approve', 'payments.supplier.create',
  'reports.view', 'reports.export', 'audit.view'
)
WHERE r.role_key = 'manager'
ON CONFLICT DO NOTHING;

-- Grant baseline permissions to Cashier
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.permission_key IN (
  'dashboard.view', 'products.view', 'inventory.view', 'pos.access', 'cod.waybill.manage'
)
WHERE r.role_key = 'cashier'
ON CONFLICT DO NOTHING;

-- Grant baseline permissions to Stock Keeper
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.permission_key IN (
  'dashboard.view', 'products.view', 'products.create', 'products.edit',
  'inventory.view', 'inventory.adjust',
  'purchases.view', 'purchases.create', 'cod.waybill.manage'
)
WHERE r.role_key = 'stock_keeper'
ON CONFLICT DO NOTHING;

-- Singleton system settings & SKU settings
INSERT INTO public.system_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
INSERT INTO public.sku_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- Single Warehouse baseline
INSERT INTO public.warehouses (singleton_guard, code, name_en, name_km)
VALUES (TRUE, 'WH-MAIN', 'Main Warehouse', 'ឃ្លាំងកណ្តាល')
ON CONFLICT (code) DO NOTHING;

-- Initial Document Numbering Sequences (kept separate from SKU settings)
INSERT INTO public.document_sequences (document_type, prefix, sequence_year, starting_number, current_number, digit_length, annual_reset)
VALUES
  ('SALES_INVOICE', 'INV', 2026, 1, 0, 5, TRUE),
  ('PURCHASE_ORDER', 'PO', 2026, 1, 0, 5, TRUE),
  ('STOCK_ADJUSTMENT', 'ADJ', 2026, 1, 0, 5, TRUE),
  ('EXPENSE', 'EXP', 2026, 1, 0, 5, TRUE),
  ('SALES_RETURN', 'SR', 2026, 1, 0, 5, TRUE),
  ('PURCHASE_RETURN', 'PR', 2026, 1, 0, 5, TRUE),
  ('CUSTOMER_PAYMENT', 'CPAY', 2026, 1, 0, 5, TRUE),
  ('SUPPLIER_PAYMENT', 'SPAY', 2026, 1, 0, 5, TRUE)
ON CONFLICT (document_type, sequence_year) DO NOTHING;
