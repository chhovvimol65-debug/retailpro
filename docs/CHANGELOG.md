# Changelog

## 0.1.0 — Phase 1: Project Foundation and Database Setup (Local Verified)

- Configured TypeScript strict mode, Tailwind CSS v4 (class-based dark mode + Khmer fonts), and Express + Vite server (`server.ts`).
- Added bilingual translations (`messages/km.json`, `messages/en.json`) and React `I18nProvider`.
- Implemented split browser/server Supabase clients (`src/lib/supabase/client.ts`, `src/lib/supabase/server.ts`).
- Implemented centralized bilingual error taxonomy (`AppError`), Zod validation foundation, secret-redacting structured logger, RBAC precedence engine, and audit record builder.
- Staged version-controlled SQL migration (`supabase/migrations/0001_phase1_foundation.sql`) and idempotent seed (`supabase/seed.sql`) for review prior to live execution.
- Added Vitest unit test suite (`tests/unit/phase1-foundation.test.ts`) and Phase 1 architecture/database/RBAC documentation.

## 0.2.0 — Phase 2: Authentication and Security

- Added one-time First-Run Admin claim workflow (`GET /api/auth/bootstrap-status`, `POST /api/auth/bootstrap-admin`), locked permanently once an active Admin exists.
- Added Supabase Auth Login, Logout, Forgot Password, Password Recovery Reset, and Change Password flows (`AuthContext.tsx`, `AuthGateView.tsx`, `ProfileSecurityPanel.tsx`).
- Implemented server-side session registry and revocation (`user_sessions` check inside `requireAuthAndPermission`, `GET /api/sessions`, `POST /api/sessions/:id/revoke`, `SessionsPanel.tsx`).
- Implemented User Management (Create, Inline Edit, Role assignment, Activate/Deactivate, Activity viewer), Custom Role Creation, Permission Matrix editor, and Per-User ALLOW/DENY Overrides (`UsersPanel.tsx`, `RolesPanel.tsx`) with last-Admin protection and Supabase Auth ban sync.
- Implemented Immutable Audit Log Viewer (`GET /api/audit-logs` with module/action/`actorUserId` filtering, `AuditLogsPanel.tsx`) recording `LOGIN`, `LOGIN_FAILED`, `LOGOUT`, `PASSWORD_CHANGE`, `CREATE`, `UPDATE`, `PERMISSION_CHANGE`, and `SESSION_REVOKE`.
- Added self-preference persistence (`PATCH /api/auth/me/preferences`) syncing user `preferred_locale` and `preferred_theme` across sessions.
- Added HTTP integration test suite (`tests/integration/phase2-auth-api.test.ts`).

## 0.3.0 — Phase 3: Product & Inventory Management (Implemented Locally; SQL Migration Staged)

- Staged additive Phase 3 PostgreSQL schema (`supabase/migrations/0002_phase3_product_inventory.sql`) and seed (`supabase/seed_phase3.sql`) with `issued_sku_registry` non-reuse triggers, `inventory_balances` non-negative PCS checks, immutable `stock_movements`, self-approval constraints, and atomic RPCs (`generate_next_sku`, `generate_next_document_number`, `apply_stock_movement`).
- Implemented server Express routers (`src/modules/catalog/routes.ts`, `src/modules/inventory/routes.ts`, `src/modules/inventory/shared.ts`) for Brands, Categories, Colors, Sizes, Admin SKU settings, Products, manual Color × Size Variants, Barcode generation/templates, WH-MAIN locations/utilization, Balances, Movements, Stock Adjustments, Stock Counts (Modes A/B/C & Blind), and Damaged/Repair/Lost Recovery.
- Built zero-dependency EAN-13 + Code128-B vector SVG generator (`src/lib/utils/barcode.ts`) and inventory domain math (`src/lib/utils/inventory.ts`).
- Built bilingual React UI panels (`ProductsPanel.tsx`, `CatalogMetaPanel.tsx`, `BarcodeDesignerPanel.tsx`, `InventoryPanel.tsx`, `StockCountPanel.tsx`, `DamagedLostPanel.tsx`) and `Phase3SchemaNotice.tsx` for graceful handling prior to live SQL migration execution.
- Added Phase 3 unit and Express HTTP API integration tests (`tests/unit/phase3-inventory.test.ts`, `tests/integration/phase3-api.test.ts`).

## 0.4.0 — Phase 4: Purchase & Shipping Management (Implemented Locally; SQL Migration Staged)

- Staged additive Phase 4 PostgreSQL schema (`supabase/migrations/0003_phase4_purchase_shipping.sql`) and seed (`supabase/seed_phase4.sql`) covering Suppliers, immutable `supplier_ledger_entries`, Monthly/Quarterly/Annual Purchase Budgets, Purchase Orders, non-overlapping Revisions, Cost Variance Rules, Shipping Providers/Shipments/Payments, Additional Charges with duplicate protection, Purchase Receipts, Landed Cost Allocations, immutable `variant_wac_history`, Post-Receipt Cost Adjustments, Purchase Returns, and atomic `SECURITY DEFINER` RPCs.
- Added pure deterministic Phase 4 calculation helpers (`src/lib/utils/purchasing.ts`) for budget availability, Shop/Supplier/Shared shipping splits, remainder-safe QTY/VALUE/WEIGHT allocation, priority-ranked cost variance rules, WH-MAIN WAC updates, and remaining-inventory vs sold-COGS adjustment splits.
- Implemented Express Purchasing & Shipping router (`src/modules/purchasing/routes.ts`) mounted at `/api` and extended `/api/health` with `phase4SchemaReady`.
- Built bilingual React UI panels (`SuppliersPanel.tsx`, `PurchaseOrdersPanel.tsx`, `ReceivingShippingPanel.tsx`) and `Phase4SchemaNotice.tsx`.
- Added Phase 4 Vitest unit and HTTP integration tests (`tests/unit/phase4-purchasing.test.ts`, `tests/integration/phase4-api.test.ts`).

## 0.5.0 — Phase 5: POS & Sales Management (Implemented Locally; SQL Migration Staged)

- Staged additive Phase 5 PostgreSQL schema (`supabase/migrations/0004_phase5_pos_sales.sql`) and seed (`supabase/seed_phase5.sql`) covering Customers, immutable `customer_ledger_entries`, `role_discount_limits`, `void_approval_thresholds`, `pos_user_preferences`, `cash_registers`, `cash_sessions` (1 `OPEN` session per register), `pos_held_carts`, `sales` (with `idempotency_key`), `sale_items` (price & WAC snapshots), `sale_payments`, `sales_returns`, `sales_return_items`, `sale_void_requests`, and 6 `SECURITY DEFINER` atomic RPCs (`open_cash_session`, `close_cash_session`, `confirm_pos_checkout`, `reallocate_invoice_customer`, `create_sales_return_atomic`, `approve_or_execute_sale_void`).
- Added pure deterministic Phase 5 domain logic helpers (`src/lib/utils/sales.ts`) for customer available credit, POS Retail/Wholesale & USD/KHR discount totals, role discount cap checks, multi-currency cash session reconciliation, and threshold-based void evaluation.
- Implemented Express POS & Sales router (`src/modules/sales/routes.ts`) mounted at `/api` and extended `/api/health` with `phase5SchemaReady`.
- Built bilingual React UI panels (`PosTerminalPanel.tsx`, `CustomersPanel.tsx`, `SalesHistoryCashPanel.tsx`) and `Phase5SchemaNotice.tsx` supporting multi-cart POS, barcode scanning, grid/list & left/right cart customization, hold/resume carts, split USD/KHR checkout, printable bilingual invoice preview, non-financial invoice editing, sales returns, threshold-based void approval, and cash session open/close/review.
- Added Phase 5 Vitest unit and HTTP integration tests (`tests/unit/phase5-sales.test.ts`, `tests/integration/phase5-api.test.ts`).

## 0.6.0 — Phase 6: Payments & Financial Management (Implemented Locally; SQL Migration Staged)

- Staged additive Phase 6 PostgreSQL schema (`supabase/migrations/0005_phase6_payments_finance.sql`) and seed (`supabase/seed_phase6.sql`) covering Chart of Accounts (`ledger_accounts`), Monthly `financial_periods`, `payment_methods`, `expense_categories`, `expenses` (self-approval blocked), Unified `payments`, multi-currency `payment_tenders`, explicit-FK `payment_allocations`, immutable balanced `journal_entries`/`journal_lines`, and 4 `SECURITY DEFINER` RPCs (`post_balanced_journal_entry`, `approve_expense_atomic`, `create_unified_payment_atomic`, `reverse_unified_payment_atomic`).
- Added deterministic Phase 6 financial helpers (`src/lib/utils/finance.ts`) for USD/KHR tender conversion, anti-overpayment balancing, 0–30/31–60/61–90/90+ day debt aging, journal Debit=Credit verification, and P&L / COGS calculation separating historical WAC COGS from post-receipt cost adjustments (`remaining_inventory_impact_usd` vs `sold_cogs_impact_usd`).
- Implemented Express Payments & Finance router (`src/modules/finance/routes.ts`) mounted at `/api` (including idempotent `POST /api/ledger/sync-postings` across all operational transaction types and `GET /api/finance/profit-loss`) and extended `/api/health` with `phase6SchemaReady`.
- Built bilingual React UI panels (`PaymentsCenterPanel.tsx`, `ExpensesPanel.tsx`, `FinancialLedgerPanel.tsx`) and `Phase6SchemaNotice.tsx` wired into `FoundationShell` and `App.tsx`.
- Added Phase 6 Vitest unit and HTTP API auth-guard integration tests (`tests/unit/phase6-finance.test.ts`, `tests/integration/phase6-api.test.ts`).

## 0.7.0 — Phase 7: Reports & System Administration (Implemented Locally; SQL Migration Staged)

- Staged additive Phase 7 PostgreSQL schema (`supabase/migrations/0006_phase7_reports_admin.sql`) and seed (`supabase/seed_phase7.sql`) covering `dashboard_layouts`, `notifications`, `notification_preferences`, `search_history`, `saved_search_filters`, `file_storage_settings`, `backup_schedules`, `backup_records`, `restore_history`, `next_backup_code()`, and additive columns on `system_settings` and `file_metadata`.
- Implemented Express Reports & Admin routers (`src/modules/reports/routes.ts`, `src/modules/admin/routes.ts`) mounted at `/api` and extended `GET /api/audit-logs` with `q`, `from`, and `to` filters and `/api/health` with `phase7SchemaReady`.
- Built configurable Dashboard (`DashboardPanel.tsx`) with show/hide, reorder, and 1/2/3-column widget sizing, Role/User/Global default layouts, and Staff/Product/Period analytics (no branch scope).
- Built 8 Financial Reports (`ReportsCenterPanel.tsx`) with multi-dimensional filters, styled `.xlsx` spreadsheet downloads powered by `exceljs` (`buildReportWorkbookBuffer`), and A4 Portrait/Landscape Khmer PDF print previews with repeating headers (`src/index.css`).
- Built Notification Center (`NotificationsPanel.tsx`) with 10 alert types, In-App/Email delivery & retry tracking, user preferences, and real workflow `Approve`/`Reject` actions (`EXPENSE`, `PURCHASE_ORDER`, `STOCK_ADJUSTMENT`).
- Built Global Search (`GlobalSearchPanel.tsx`), Enhanced Audit Viewer with JSON Before/After diff inspection (`AuditLogsPanel.tsx`), and System Admin workspace (`SystemAdminPanel.tsx`) for Store/FX/Receipt settings, 8 Document Numbering sequences, Private Storage Signed URLs (`retailpro-private`), and Backup/6-Step Safe Restore.
- Added Phase 7 unit and HTTP API auth-guard tests (`tests/unit/phase7-reports-admin.test.ts`, `tests/integration/phase7-api.test.ts`).

## 0.8.0 — Phase 8: Final Testing, Reconciliation, Print & Production Deployment

- Added deterministic accounting, inventory, sales/AR/AP, and deployment readiness reconciliation helpers (`src/lib/utils/reconciliation.ts`), `GET /api/admin/reconciliation` API endpoint (`src/modules/admin/routes.ts`), and **Reconciliation & Readiness** diagnostics tab (`src/modules/admin/SystemAdminPanel.tsx`).
- Added `58mm` and `80mm` `@page` thermal receipt CSS rules and modal print isolation (`src/index.css`), plus shared bilingual `ThermalReceiptContent.tsx` wired to `system_settings` inside `PosTerminalPanel.tsx` and `SalesHistoryCashPanel.tsx`.
- Hardened Express response headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`), updated `/api/health` phase to `phase-8-production-ready`, and added Vercel serverless/SPA deployment configuration (`api/index.ts`, `vercel.json`).
- Added Phase 8 reconciliation unit tests (`tests/unit/phase8-reconciliation.test.ts`), security/print/deployment integration tests (`tests/integration/phase8-e2e-security.test.ts`), and `docs/deployment/PRODUCTION_DEPLOYMENT.md`.

