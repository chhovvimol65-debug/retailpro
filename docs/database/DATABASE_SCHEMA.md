# RetailPro Database Schema — Phase 1 Foundation

**Migration File:** `supabase/migrations/0001_phase1_foundation.sql`
**Seed File:** `supabase/seed.sql`
**Execution Status:** Staged locally for review (not yet applied to a live database).

## Tables & Relationships

| Table | Primary Key | Key Foreign Keys / Constraints | Indexes & Triggers | RLS Strategy |
| :--- | :--- | :--- | :--- | :--- |
| `roles` | `id (UUID)` | `role_key UNIQUE` | `trg_roles_updated_at` | Auth read; `roles.manage` write |
| `permissions` | `id (UUID)` | `permission_key UNIQUE` | — | Auth read; server-managed |
| `role_permissions` | `(role_id, permission_id)` | FK `roles`, FK `permissions` | PK composite | Auth read; `roles.manage` write |
| `user_profiles` | `id (UUID)` | FK `auth.users(id)`, FK `roles(id)`, `email UNIQUE` | `idx_user_profiles_role_active`, `trg_protect_last_active_admin` | Self or `users.manage` |
| `user_permission_overrides` | `id (UUID)` | FK `user_profiles`, FK `permissions`, `UNIQUE (user_id, permission_id)` | — | Self or `roles.manage` |
| `user_sessions` | `id (UUID)` | FK `user_profiles` | `idx_user_sessions_user_active` | Self or `users.manage` |
| `system_settings` | `id (INT)` | `CHECK (id = 1)`, `exchange_rate_usd_to_khr > 0`, `receipt_paper_width_mm IN (58, 80)` | `trg_system_settings_updated_at` | Auth read; `settings.manage` update |
| `warehouses` | `id (UUID)` | `singleton_guard UNIQUE CHECK (singleton_guard = TRUE)`, `code UNIQUE` | — | Auth read |
| `warehouse_locations` | `id (UUID)` | FK `warehouses`, `UNIQUE (warehouse_id, location_code)`, `UNIQUE (warehouse_id, rack, shelf, bin)` | — | Auth read |
| `sku_settings` | `id (INT)` | `CHECK (id = 1)` | — | Server / `settings.manage` |
| `document_sequences` | `id (UUID)` | `UNIQUE (document_type, sequence_year)` | — | Server sequence allocation |
| `audit_logs` | `id (UUID)` | FK `user_profiles` | `idx_audit_logs_module_created`, `idx_audit_logs_actor_created`, `trg_audit_logs_immutable_update` | `audit.view` read; append-only |
| `error_logs` | `id (UUID)` | FK `user_profiles` | `idx_error_logs_created` | `settings.manage` read |
| `file_metadata` | `id (UUID)` | `storage_path UNIQUE`, FK `user_profiles` | — | Role/user file permissions (Phase 2/7) |

## Integrity & Security Safeguards

1. **Immutable Audit Logs**: `trg_audit_logs_immutable_update` raises an exception on any `UPDATE` or `DELETE` against `public.audit_logs`.
2. **Last Active Admin Protection**: `trg_protect_last_active_admin` prevents deactivating, soft-deleting, or changing the role of the final active Admin user.
3. **Single Warehouse Enforcement**: `warehouses.singleton_guard` enforces one warehouse row at the database constraint level.
4. **PostgreSQL RBAC Function**: `public.auth_user_has_permission(TEXT)` mirrors application precedence (`USER_DENY > USER_ALLOW > ROLE_ALLOW`).

---

# Phase 3 Schema Addition — Product & Inventory Management

**Migration File:** `supabase/migrations/0002_phase3_product_inventory.sql`
**Seed File:** `supabase/seed_phase3.sql`
**Execution Status:** Staged locally for review (awaiting execution in Supabase SQL Editor).

## Phase 3 Tables & Functions

| Table / Function | Primary Key / Signature | Key Constraints & Triggers | RLS Strategy |
| :--- | :--- | :--- | :--- |
| `brands` | `id (UUID)` | `code UNIQUE`, soft-deactivate (`is_active`) | `products.view` / `products.create,edit` |
| `categories` | `id (UUID)` | `code UNIQUE`, self-FK `parent_id`, delete blocked when referenced | `products.view` / `products.create,edit,delete` |
| `colors`, `sizes` | `id (UUID)` | `code UNIQUE` | `products.view` / `products.create,edit` |
| `issued_sku_registry` | `sku (TEXT)` | Trigger `trg_products_sku_registry`, `trg_variants_sku_registry` (never reuse retired SKUs) | Server-managed |
| `products` | `id (UUID)` | `sku UNIQUE`, `barcode UNIQUE` (shared across variants), USD/KHR Retail & Wholesale prices `>= 0` | `products.view` / `products.create,edit` |
| `product_variants` | `id (UUID)` | `UNIQUE (product_id, color_id, size_id)`, `sku UNIQUE`, optional dimension/weight/location overrides | `products.view` / `products.create,edit` |
| `barcode_label_templates` | `id (UUID)` | Preset `40x30`, `50x30`, `60x40`, `CUSTOM` | `products.view` / `products.edit` |
| `inventory_balances` | `id (UUID)` | `UNIQUE (variant_id, warehouse_id, location_id, stock_condition)`, `CHECK (quantity_pcs >= 0)` | `inventory.view`; RPC mutated |
| `stock_movements` | `id (UUID)` | Append-only ledger with trigger blocking `UPDATE`/`DELETE` | `inventory.view`; RPC appended |
| `variance_reasons`, `stock_adjustment_rules` | `id (UUID)` | Configurable reasons & auto-approve vs manager-approval thresholds | `inventory.view` / `settings.manage` |
| `stock_adjustments`, `stock_adjustment_items` | `id (UUID)` | `CHECK (approved_by IS NULL OR approved_by <> requested_by)` | `inventory.view` / `adjust,approve` |
| `stock_count_sessions`, `stock_count_items` | `id (UUID)` | `FULL`/`PARTIAL`/`VARIANT`/`CATEGORY`/`LOCATION`/`SCHEDULED`, Modes A/B/C, Blind mask | `inventory.view` / `adjust,approve` |
| `damaged_lost_records`, `repair_requests`, `lost_stock_recoveries` | `id (UUID)` | `CHECK (recovered_pcs + failed_loss_pcs <= quantity_pcs)`, duplicate recovery prevented | `inventory.view` / `adjust,approve` |
| `generate_next_sku`, `generate_next_document_number`, `apply_stock_movement` | PostgreSQL `SECURITY DEFINER` RPCs | Row-level locking (`FOR UPDATE`) preventing negative stock & SKU/document collisions | Executed server-side via admin RPC |

---

# Phase 4 Schema Addition — Purchase & Shipping Management

**Migration File:** `supabase/migrations/0003_phase4_purchase_shipping.sql`
**Seed File:** `supabase/seed_phase4.sql`
**Execution Status:** Staged locally for review (awaiting execution in Supabase SQL Editor).

## Phase 4 Tables & Functions

| Table / Function | Primary Key / Signature | Key Constraints & Triggers | RLS Strategy |
| :--- | :--- | :--- | :--- |
| `suppliers` | `id (UUID)` | `code UNIQUE`, soft-deactivate (`is_active`), payment terms | `purchases.view` / `purchases.create` |
| `supplier_ledger_entries` | `id (UUID)` | Immutable payable/return/payment ledger (`trg_supplier_ledger_immutable`) | `purchases.view`; RPC appended |
| `purchase_budgets` | `id (UUID)` | `MONTHLY`/`QUARTERLY`/`ANNUAL`, optional `category_id`, `CHECK (reserved + actual <= total)` | `purchases.view` / `purchases.approve` |
| `purchase_orders`, `purchase_order_items` | `id (UUID)` | `po_number UNIQUE`, `CHECK (approved_by <> created_by)`, `CHECK (received <= ordered)` | `purchases.view` / `create,approve` |
| `purchase_order_revisions` | `id (UUID)` | Unique partial index blocking overlapping `PENDING_APPROVAL` revisions; self-approval blocked | `purchases.view` / `create,approve` |
| `cost_variance_rules` | `id (UUID)` | Priority-ordered `PRODUCT` > `CATEGORY` > `SUPPLIER` > `DEFAULT` rules | `purchases.view` / `settings.manage` |
| `shipping_providers`, `purchase_shipments`, `shipping_payments` | `id (UUID)` | Shop/Supplier/Shared split check, `paid_usd <= shop_share_usd`, full & partial payments | `purchases.view` / `purchases.create` |
| `purchase_additional_charges` | `id (UUID)` | `UNIQUE (purchase_order_id, dedupe_key)` duplicate guard, `include_in_inventory_cost` flag | `purchases.view` / `purchases.create` |
| `purchase_receipts`, `purchase_receipt_items`, `landed_cost_allocations` | `id (UUID)` | `receipt_number UNIQUE`, variance hold/approval, non-self-approval, allocation breakdown | `purchases.view` / `create,approve` |
| `variant_wac_history` | `id (UUID)` | Immutable WAC snapshots (`trg_variant_wac_history_immutable`) | `purchases.view`; RPC appended |
| `post_receipt_cost_adjustments` | `id (UUID)` | Separates `remaining_inventory_impact_usd` vs `sold_cogs_impact_usd`, self-approval blocked | `purchases.view` / `create,approve` |
| `purchase_returns`, `purchase_return_items` | `id (UUID)` | Prevents over-return (`returned <= received`), restores/reduces payables | `purchases.view`; RPC appended |
| `approve_purchase_order`, `close_or_cancel_purchase_order`, `confirm_purchase_receipt`, `approve_post_receipt_cost_adjustment`, `create_purchase_return_atomic` | PostgreSQL `SECURITY DEFINER` RPCs | Row-level locking (`FOR UPDATE`) guaranteeing atomic budget reservation, stock/WAC updates, and return integrity | Executed server-side via admin RPC |

---

# Phase 5 Schema Addition — POS & Sales Management

**Migration File:** `supabase/migrations/0004_phase5_pos_sales.sql`
**Seed File:** `supabase/seed_phase5.sql`
**Execution Status:** Staged locally for review (awaiting execution in Supabase SQL Editor).

## Phase 5 Tables & Functions

| Table / Function | Primary Key / Signature | Key Constraints & Triggers | RLS Strategy |
| :--- | :--- | :--- | :--- |
| `customers` | `id (UUID)` | `customer_code UNIQUE`, `uq_customers_phone_nonempty`, `credit_limit_usd >= 0`, `outstanding_balance_usd >= 0` | `pos.access` read/create; discount/settings credit limit |
| `customer_ledger_entries` | `id (UUID)` | Immutable customer debt, payment, return, void & reallocation ledger (`trg_customer_ledger_immutable`) | `pos.access` read; RPC appended |
| `role_discount_limits` | `role_id (UUID)` | `max_discount_pct` (0-100), `max_discount_usd`, `allow_wholesale_price`, `allow_credit_sale` | `pos.access` read; `settings.manage` write |
| `void_approval_thresholds` | `id (UUID)` | Scope `transaction_type` × optional `role_id`, `auto_approve_max_usd`, `requires_admin_above_usd` | `pos.access` read; `settings.manage` write |
| `pos_user_preferences` | `user_id (UUID)` | `layout_mode IN ('GRID','LIST')`, `cart_position IN ('RIGHT','LEFT')`, `default_price_type` | Self read/write |
| `cash_registers`, `cash_sessions` | `id (UUID)` | `uq_one_open_session_per_register` (1 `OPEN` per register), separate USD & KHR counters & differences | `pos.access` open/close; `sales.void` review |
| `pos_held_carts` | `id (UUID)` | Stores `HELD`/`RESUMED`/`DISCARDED` carts without deducting inventory stock | `pos.access` read/write |
| `sales`, `sale_items`, `sale_payments` | `id (UUID)` | `invoice_number UNIQUE`, `idempotency_key UNIQUE`, price & WAC cost snapshots, `returned_qty_pcs <= quantity_pcs` | `pos.access` read; RPC checkout; `sales.void` nonfinancial/void |
| `sales_returns`, `sales_return_items` | `id (UUID)` | `return_number UNIQUE`, `stock_condition IN ('AVAILABLE','DAMAGED')`, preserves `original_cost_wac_usd_snapshot` | `pos.access` read; RPC append |
| `sale_void_requests` | `id (UUID)` | `void_number UNIQUE`, `uq_sale_void_one_active`, `CHECK (approved_by IS NULL OR approved_by <> requested_by)` | `pos.access` read; `sales.void` request/approve |
| `open_cash_session`, `close_cash_session`, `confirm_pos_checkout`, `reallocate_invoice_customer`, `create_sales_return_atomic`, `approve_or_execute_sale_void` | PostgreSQL `SECURITY DEFINER` RPCs | Row-level locking (`FOR UPDATE`) guaranteeing atomic checkout, idempotency, walk-in credit block, stock/debt reversal & session reconciliation | Executed server-side via admin RPC |

---

# Phase 6 Schema Addition — Payments & Financial Management

**Migration File:** `supabase/migrations/0005_phase6_payments_finance.sql`
**Seed File:** `supabase/seed_phase6.sql`
**Execution Status:** Staged locally for review (awaiting execution in Supabase SQL Editor).

## Phase 6 Tables & Functions

| Table / Function | Primary Key / Signature | Key Constraints & Triggers | RLS Strategy |
| :--- | :--- | :--- | :--- |
| `ledger_accounts` | `id (UUID)` | `code UNIQUE`, `account_type` (`ASSET`/`LIABILITY`/`EQUITY`/`REVENUE`/`COGS`/`EXPENSE`), `normal_balance` | `reports.view` read; `settings.manage` write |
| `financial_periods` | `id (UUID)` | `period_code UNIQUE`, `UNIQUE (period_year, period_month)`, `status IN ('OPEN','CLOSED')` | `reports.view` read; `settings.manage` write |
| `payment_methods` | `id (UUID)` | `code UNIQUE`, `method_type`, `ledger_account_code` FK, `affects_cash_session`, `supports_usd`/`supports_khr` | Authenticated read; `settings.manage` write |
| `expense_categories` | `id (UUID)` | `code UNIQUE`, `ledger_account_code` FK | `expenses`/`reports` read; `settings`/`expenses.approve` write |
| `expenses` | `id (UUID)` | `expense_number UNIQUE`, `CHECK (approved_by IS NULL OR approved_by <> requested_by)`, separates `APPROVED` from `PAID`/`PARTIAL_PAID` | `expenses.create`/`approve` & RPC |
| `payments` | `id (UUID)` | `payment_number UNIQUE`, `idempotency_key UNIQUE`, `payment_direction`/`payment_scope`/party consistency `CHECK`, `total_amount_usd = allocated_amount_usd` | `pos`/`purchases`/`expenses`/`reports` read; RPC append |
| `payment_tenders` | `id (UUID)` | FK `payments`, FK `payment_methods`, split USD/KHR amounts + `fx_rate_snapshot` | Scoped read; RPC append |
| `payment_allocations` | `id (UUID)` | Explicit nullable FKs (`sale_id`, `purchase_receipt_id`, `expense_id`, `shipment_id`) with exact-1 non-null `CHECK` | Scoped read; RPC append |
| `journal_entries` | `id (UUID)` | `entry_number UNIQUE`, `dedupe_key UNIQUE`, `CHECK (ABS(total_debit_usd - total_credit_usd) <= 0.0001)`, immutable (`prevent_immutable_mutation`) | `reports.view` read; RPC append |
| `journal_lines` | `id (UUID)` | FK `journal_entries`, FK `ledger_accounts(code)`, single-sided `(debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)`, immutable | `reports.view` read; RPC append |
| `post_balanced_journal_entry`, `approve_expense_atomic`, `create_unified_payment_atomic`, `reverse_unified_payment_atomic` | PostgreSQL `SECURITY DEFINER` RPCs | Row-level locking (`FOR UPDATE`) preventing overpayment, closed-period posting, duplicate ledger sync & self-approval | Executed server-side via admin RPC |

---

# Phase 7 Schema Addition — Reports & System Administration

**Migration File:** `supabase/migrations/0006_phase7_reports_admin.sql`
**Seed File:** `supabase/seed_phase7.sql`
**Execution Status:** Staged locally for review (awaiting execution in Supabase SQL Editor).

## Phase 7 Tables & Functions

| Table / Function | Primary Key / Signature | Key Constraints & Triggers | RLS Strategy |
| :--- | :--- | :--- | :--- |
| `system_settings` (extended) | `id = 1` | Added `logo_file_id`, `receipt_show_logo`, `receipt_show_customer`, `receipt_show_seller`, `receipt_default_locale` | Auth read; `settings.manage` update |
| `file_metadata` (extended) | `id (UUID)` | Added `notes`, `deleted_at` for private file soft-delete lifecycle | Role/user permission checked |
| `dashboard_layouts` | `id (UUID)` | `scope_type IN ('GLOBAL','ROLE','USER')`, unique partial indexes per scope (NO branch scope), JSONB widget array | Self or `settings.manage` write |
| `notifications` | `id (UUID)` | 10 `notification_type` enum values, `priority`, `dedupe_key UNIQUE`, `action_status` (`NONE`/`PENDING`/`APPROVED`/`REJECTED`), In-App & Email `delivery_status` + retry count | Filtered by recipient & permission |
| `notification_preferences` | `user_id (UUID)` | `in_app_enabled`, `email_enabled`, `enabled_types`, `min_priority` | Self read/write |
| `search_history`, `saved_search_filters` | `id (UUID)` | Per-user search history & named filter presets (`UNIQUE (user_id, filter_name)`) | Self read/write |
| `file_storage_settings` | `id = 1` | Private bucket `retailpro-private`, allowed MIME list, max file size, RBAC upload/view/download permissions, signed URL TTL | Auth read; `settings.manage` write |
| `backup_schedules` | `id = 1` | Auto-schedule flag, `DAILY`/`WEEKLY`/`MONTHLY`, retention days (7–365), storage manifest toggle | `backups.manage` read/write |
| `backup_records` | `id (UUID)` | `backup_code UNIQUE`, `backup_scope` (`DATABASE`/`STORAGE` separate), `checksum_sha256`, `schema_version`, JSONB snapshot, expiry | `backups.manage` read/write |
| `restore_history` | `id (UUID)` | Links `backup_id` + `pre_restore_backup_id`, records validation, compatibility, Admin confirmation & outcome | `backups.manage` read; server append |
| `next_backup_code(p_prefix TEXT)` | PostgreSQL `SECURITY DEFINER` RPC | Uses `backup_doc_seq` (`DBKP-YYYY-NNNN` / `SBKP-YYYY-NNNN`) for unique non-reusable backup codes | Executed server-side via admin RPC |




