# RetailPro Database Migration Guide

Last Updated: 2026-12-19

## 1. Safety & Authoring Rules

1. **Never edit applied migrations (`0001`–`0040`) or committed `0041`**: `0001`–`0040` are confirmed applied on live Supabase (and `0041` live status is unknown). Always create a new, idempotent file `supabase/migrations/00XX_<description>.sql` (`IF NOT EXISTS` / `CREATE OR REPLACE`).
2. **Supabase CLI naming format**: Name every file `<4-digit-version>_<snake_case_name>.sql` (e.g., `0023_feature_name.sql`) with strictly ascending sequence numbers and zero duplicate prefixes.
3. **`SECURITY DEFINER` function hardening**: Every new `SECURITY DEFINER` function MUST set `SET search_path = public, pg_temp` and immediately lock down privileges:
   ```sql
   REVOKE EXECUTE ON FUNCTION public.<fn>(...) FROM PUBLIC, anon, authenticated;
   GRANT EXECUTE ON FUNCTION public.<fn>(...) TO service_role;
   ```
4. **Enum expansion transaction rule (`SQLSTATE 55P04`)**: Never reference a newly added `ALTER TYPE ... ADD VALUE` literal inside a `CHECK` constraint, partial index predicate, or DML statement in the same transaction/migration file. Place `ALTER TYPE ... ADD VALUE IF NOT EXISTS ...;` in its own standalone migration file (as done in `0012` and `0017`).
5. **Back up before live changes**: Always confirm Supabase PITR / pre-migration backup before running migrations against production.

## 2. Automated Workflow (Supabase CLI — Recommended)

`supabase/config.toml` configures `[db.seed]` (`sql_paths`) to apply all 6 seed scripts in dependency order after migrations `0001`–`0027`.

```bash
# Check local vs linked remote migration status
npm run db:status

# Reset a clean local Postgres database (applies 0001..0027 + all 6 seed files)
npm run db:reset

# Link and push pending staged migrations to staging/production
supabase link --project-ref <your-project-ref>
npm run db:push
```

> **Note for existing production projects migrated manually via SQL Editor**:
> Before using `supabase db push` for future migrations (`0028+`), align remote migration history with `supabase migration repair --status applied 0001 0002 ... 0027` (after verifying `SELECT public.get_applied_migration_count();` or table presence) so the CLI only pushes new versions.

### 3. Complete Ordered Migration & Seed Inventory (`0001`–`0046`)

### Migrations (Apply strictly in numerical order)
1. `0001_phase1_foundation.sql` — Core RBAC (`roles`, `permissions`, `user_profiles`, `user_sessions`), `system_settings`, `warehouses`, `document_sequences`, `audit_logs`, `error_logs`, `file_metadata`.
2. `0002_phase3_product_inventory.sql` — Catalog, variants, `issued_sku_registry`, `inventory_balances`, `stock_movements`, adjustments, stock counts, damaged/lost recovery, and stock RPCs.
3. `0003_phase4_purchase_shipping.sql` — Suppliers, budgets, POs, revisions, cost variance rules, purchase shipments, receipts, landed costs, WAC history, purchase returns.
4. `0004_phase5_pos_sales.sql` — Customers, cash registers/sessions, POS preferences, held carts, `sales`, `sale_items`, `sale_payments`, `sales_returns`, `sale_void_requests`.
5. `0005_phase6_payments_finance.sql` — Chart of accounts (`ledger_accounts`), `financial_periods`, `payment_methods`, `expenses`, unified `payments`, `journal_entries` / `journal_lines`.
6. `0006_phase7_reports_admin.sql` — `dashboard_layouts`, `notifications`, `search_history`, `saved_search_filters`, `file_storage_settings`, `backup_schedules`, `backup_records`, `restore_history`.
7. `0007_security_hardening.sql` — Lock down public/anon/authenticated RPC `EXECUTE` grants; atomic sequence allocation in `confirm_pos_checkout` and `create_sales_return_atomic`.
8. `0008_username_login.sql` — Username login column, backfill, format constraint, active unique index, and optional recovery email.
9. `0009_security_hardening_phase2.sql` — `payments.supplier.create` permission, cashier wholesale default lock, cash session ownership enforcement in RPCs.
10. `0010_security_hardening_phase3.sql` — Postgres `rate_limit_buckets` + atomic rate-limit RPCs; deterministic variant locking in `confirm_pos_checkout`.
11. `0011_user_sessions_dedup_unique.sql` — Deduplicate `user_sessions` and enforce `uq_user_sessions_user_auth_session`.
12. `0012_cod_sale_status_enum.sql` — Add `'COD'` to `public.sale_status` (**must commit before `0013`**).
13. `0013_cod_sales_tracking.sql` — COD delivery tracking columns on `sales`, walk-in COD `CUSTOMER_RECEIPT` support, and updated COD RPCs.
14. `0014_admin_approval_bypass.sql` — `is_active_admin` helper and `enforce_non_admin_self_approval_guard` trigger across all 10 approval tables.
15. `0015_fix_pos_checkout_location_lookup.sql` — Fix `inventory_balances.location_id` selection and multi-bin stock deduction in `confirm_pos_checkout`.
16. `0016_performance_indexes.sql` — Hot-path indexes for username login, sales, Mode-A stock counts, inventory lookup, and products.
17. `0017_cod_return_pending_enum.sql` — Add `'RETURN_PENDING'` to `public.stock_condition` (**must commit before `0018`**).
18. `0018_p0_p1_p2_governance_and_bootstrap.sql` — P0 `RETURN_PENDING` COD return inspection RPCs, P1 `self_approval_threshold_usd` governance, P2 `admin_bootstrap_state` and `get_applied_migration_count()`.
19. `0019_cod_failed_and_return_hardening.sql` — `sales.failed_at` aging index, cumulative refund cap in `create_sales_return_atomic`, and advisory lock on `confirm_pos_checkout` idempotency.
20. `0020_courier_waybills_phase1.sql` — `courier_fee_rules`, `courier_shipments`, courier enums, and `cod.waybill.manage` permission.
21. `0021_courier_waybills_phase2_ai.sql` — AI extraction metadata (`ai_confidence`, `ai_raw_json`, `waybill_image_file_id`) and review queue index on `courier_shipments`.
22. `0022_courier_payout_batches_phase3.sql` — `courier_payout_batches` table and settled batch columns on `courier_shipments`.
23. `0023_courier_waybill_hardening.sql` — `trg_courier_shipments_settled_guard` trigger protecting `SETTLED` transitions/immutability, `courier_payout_batches.payment_ids`, `courier_waybill_extractions`, `shipping_providers.awb_pattern`, atomic `settle_courier_payout_batch_atomic` & `attach_courier_waybill_atomic` RPCs, and `system_settings` (`auto_transit_on_waybill_attach`, `waybill_ai_min_confidence`).
24. `0024_courier_variance_and_settlement_guard.sql` — Block `VARIANCE_FLAGGED`/`DISPUTED -> UNRECONCILED` reopen, freeze `payout_batch_id` & batch-linked fields in `trg_courier_shipments_settled_guard` & `attach_courier_waybill_atomic`, reject `payout_batch_id IS NOT NULL` / `sale_id IS NULL` / non-COD sales in `settle_courier_payout_batch_atomic`, and seed `cod.variance.approve` permission (`admin`, `manager`).
25. `0025_courier_variance_resolution.sql` — Create append-only `courier_variance_resolutions` audit/idempotency log and atomic `resolve_courier_variance_atomic` RPC (`RECEIVED_LATER` via `create_unified_payment_atomic`, `WRITE_OFF` DR 6030 / CR 1100, `DISPUTE`, self-approval & audit log).
26. `0026_courier_ai_auto_link.sql` — Update `attach_courier_waybill_atomic` to link AI waybills immediately (`LINKED`) when matching barcodes, confidence >= threshold, and COD invoice are present (preserving `NEEDS_RESCAN`/`DRAFT_AI` settlement guard).
27. `0027_courier_scale_indexes.sql` — Add partial indexes on `courier_shipments` and `courier_payout_batches` for `unsettledOnly`, `NEEDS_ATTENTION`, and batch drilldowns at 100+ shipments/day.
28. `0028_waybill_ai_daily_caps.sql` — Add configurable per-user & global Gemini waybill extraction daily limits on `system_settings`, `waybill_ai_daily_usage` counter table, and atomic `consume_waybill_ai_daily_quota` / `release_waybill_ai_daily_quota` RPCs.
29. `0029_courier_variance_writeoff_hardening.sql` — Add `system_settings.courier_variance_writeoff_account_code`, `sales.written_off_at` / `sales.written_off_usd`, and harden `resolve_courier_variance_atomic` `WRITE_OFF` accounting & sale status (`DELIVERED`, untouched `amount_collected_at`, `CONFIG_MISSING` if account unset/inactive).
30. `0030_courier_stale_variance_days_setting.sql` — Add configurable `system_settings.courier_stale_variance_days` (default `14`) for read-only legacy courier variance diagnostics.
31. `0031_courier_payout_file_hash_idempotency.sql` — Add `courier_payout_batches.source_file_sha256` with partial unique index `(shipping_provider_id, source_file_sha256)`, configurable `system_settings.payout_batch_max_rows` (default `500`), and 15-arg `settle_courier_payout_batch_atomic` rejecting duplicate files and oversized batches.
32. `0032_courier_exception_thresholds.sql` — Add configurable `system_settings.cod_delivered_unpaid_overdue_days` and `system_settings.cod_in_transit_overdue_days` (default `7`) for the Courier Exception Queue (`GET /api/shipments/exceptions`).
33. `0033_payout_auto_settle_within_tolerance.sql` — Add `system_settings.payout_auto_settle_within_tolerance` (default `FALSE`) and `courier_payout_batches.auto_settled_within_tolerance` audit flag (route/orchestration gating; DB settlement rules unchanged).
34. `0034_cod_stuck_summary_notification_enum.sql` — Add `COD_STUCK_SUMMARY` value to `public.notification_type` enum for daily stuck-COD summary notifications (must run outside transaction block).
35. `0035_courier_sender_phone_waybill.sql` — Add dedicated `courier_shipments.sender_phone_waybill` column, partial index, and update `attach_courier_waybill_atomic` RPC for the 6-field waybill workflow.
36. `0036_soft_archive_and_draft_controls.sql` — Add additive `sales.archived_at` / `archived_by` and `expenses.canceled_at` / `canceled_by` columns with partial indexes for Admin soft-archiving of `VOIDED` invoices and safe expense draft cancellation.
37. `0037_cod_parcel_tracking_simplification.sql` — Seed `cod.received.confirm` (`admin`/`manager`), `OTHER` courier, Asset account `1030`, `COD_VIA_COURIER` payment method (`affects_cash_session = FALSE`), and `system_settings` flags for simplified COD parcel tracking.
38. `0038_fix_waybill_ai_quota_ambiguous_usage_date.sql` — Fix SQLSTATE `42702` ambiguous `usage_date` column reference inside `consume_waybill_ai_daily_quota` (`#variable_conflict use_column` + `ON CONFLICT ON CONSTRAINT waybill_ai_daily_usage_pkey`).
39. `0039_cod_invoices_fb_name_and_linked_waybills.sql` — Add `customers.facebook_name`, `sales.recipient_fb_name_snapshot`, and `courier_shipments.recipient_fb_name`; replace 25-arg `confirm_pos_checkout` with 26-arg `p_recipient_fb_name` and update `attach_courier_waybill_atomic` to persist Facebook names.
40. `0040_cod_waybill_linkage_receipt_tracking.sql` — Add `courier_shipments.received_at` / `received_by` / `received_note` receipt audit columns and enforce mandatory linked `p_sale_id` + `waybill_image_file_id` update persistence inside `attach_courier_waybill_atomic`.
41. `0041_sync_wac_from_opening_stock_and_backfill_cogs.sql` — Sync `product_variants.current_wac_usd` and `inventory_balances.wac_usd_snapshot` from positive-cost `OPENING_STOCK` / `ADJUSTMENT_IN` / `COUNT_SURPLUS` movements inside `apply_stock_movement`, add `inventory_balances.wac_usd_snapshot` fallback inside `confirm_pos_checkout`, and idempotently backfill existing zero-cost variants, balances, and historical `sale_items` COGS snapshots.
42. `0042_harden_apply_stock_movement_search_path.sql` — Metadata-only `ALTER FUNCTION public.apply_stock_movement` (15-arg) `SET search_path = public, pg_temp` (safe whether or not `0041` is applied; `service_role`-only grants unchanged).
43. `0043_atomic_cod_received_and_not_received.sql` — Create atomic `mark_cod_received_atomic` & `mark_cod_not_received_atomic` RPCs (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, `service_role`-only) wrapping `COD_VIA_COURIER` payment, `received_at`/`by`/`note` stamping, `RETURN_PENDING` creation, and `audit_logs` under `FOR UPDATE` locking.
44. `0044_validate_waybill_image_file_id.sql` — Replace `attach_courier_waybill_atomic` (12-arg) to validate non-null `waybill_image_file_id` (`file_metadata` existence, `deleted_at IS NULL`, `entity_type = 'COURIER_WAYBILL'`, uploader ownership or `p_can_manage_all`, and no cross-shipment reuse).
45. `0045_provider_aware_waybill_scanning.sql` — Add `system_settings.waybill_auto_link_provider_codes` (default `ARRAY['JTE']`), ensure `VET`/`OTHER` active providers with `awb_pattern = NULL`, and gate AI/SCAN auto-link inside `attach_courier_waybill_atomic` (12-arg) so non-auto-link couriers stay `DRAFT_AI`.
46. `0046_product_images_and_file_links.sql` — Add `products.image_file_id` (`REFERENCES public.file_metadata(id) ON DELETE SET NULL`) and `products.image_url` columns plus partial indexes on `products.image_file_id` and `product_variants.image_file_id` for master product and variant photo uploads.
47. `0047_accounting_period_locks_and_integrity.sql` — Enforce `CLOSED` `financial_periods` locks across operational tables (`sales`, `sales_returns`, `purchase_receipts`, `purchase_returns`, `post_receipt_cost_adjustments`, `stock_adjustments`, `damaged_lost_records`, `lost_stock_recoveries`, `payments`, `expenses`) using UTC+7 Phnom Penh dates and `service_role`-only `SECURITY DEFINER` triggers.

### Seed Scripts (Idempotent; run after migrations in order)
1. `supabase/seed.sql` — Core roles, permissions (including `cod.waybill.manage`, `cod.variance.approve`, `cod.received.confirm`), role grants, singleton settings, `WH-MAIN` warehouse, baseline document sequences.
2. `supabase/seed_phase3.sql` — Colors, sizes, variance reasons, barcode templates, `WH-MAIN` bin locations, stock count/adjustment defaults.
3. `supabase/seed_phase4.sql` — Default cost variance rule, shipping providers (`VET`, `JTE`, `SELF-FREIGHT`, `OTHER`), and default `JTE` 1% CEIL 100 KHR `courier_fee_rules` row.
4. `supabase/seed_phase5.sql` — `REG-01`/`REG-02` cash registers, role discount limits, void approval thresholds, Phase 5 sequences.
5. `supabase/seed_phase6.sql` — Chart of accounts (`ledger_accounts`, including `1030`), default payment methods (`CASH`, `BANK_TRANSFER`, `ABA_KHQR`, `CARD`, `COD_VIA_COURIER`), expense categories, 2026 financial periods.
6. `supabase/seed_phase7.sql` — Private storage settings, backup schedule defaults, `GLOBAL` dashboard layout.

## 4. Manual SQL Editor Fallback Rules

When executing scripts manually in the Supabase SQL Editor instead of `supabase db push`:
- Execute `0001`–`0047` strictly one by one in order, followed by `seed.sql` and `seed_phase3.sql`–`seed_phase7.sql`.
- Run `0012_cod_sale_status_enum.sql` and `0013_cod_sales_tracking.sql` as **separate** executions.
- Run `0017_cod_return_pending_enum.sql` and `0018_p0_p1_p2_governance_and_bootstrap.sql` as **separate** executions.
- Run `0034_cod_stuck_summary_notification_enum.sql` as a **separate** execution (outside any transaction block).

## 5. Rollback Notes

- Schema additions (`0001`–`0027`) are additive; if reverting an unreleased migration (`0028+`) on staging, write an explicit down-migration script after verifying no live production business rows depend on the new objects.
- Keep `supabase/migrations/` immutable once applied to production; use forward corrective migrations for production fixes.
