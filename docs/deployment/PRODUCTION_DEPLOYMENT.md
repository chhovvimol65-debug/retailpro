# RetailPro — Production Deployment Guide (GitHub, Supabase & Vercel)

Last Updated: 2026-12-19

## 1. Environment Variables Checklist

### Client-Safe Variables (Vite Bundle)
- `VITE_SUPABASE_URL` — Public Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — Public Supabase anonymous/publishable key
- `VITE_DEFAULT_LOCALE` — Default UI language (`km`)
- `VITE_DEFAULT_CURRENCY` — Default currency (`USD`)

### Server-Only Secrets (NEVER prefix with `VITE_`)
- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_ANON_KEY` — Supabase anon key used as fallback verifier for caller JWT tokens
- `SUPABASE_SERVICE_ROLE_KEY` — Privileged service key restricted strictly to backend `/api/*` routes
- `SUPABASE_JWT_SECRET` — **Recommended** Supabase Auth HS256 JWT secret (paired with JWKS ES256 verification for fast local JWT validation on the server; `GET /api/health/details` warns if unset)
- `BOOTSTRAP_TOKEN` — Required in production when invoking `/api/auth/bootstrap-admin` for initial Admin setup
- `UPSTASH_REDIS_REST_URL` — **Recommended** Upstash Redis REST URL for multi-instance Vercel rate limiting and distributed auth-epoch invalidation (`GET /api/health/details` warns if unset)
- `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis REST token paired with `UPSTASH_REDIS_REST_URL`
- `SENTRY_DSN` — **Recommended** Sentry DSN for server-side 5xx exception reporting (scrubs auth/cookies and omits request bodies; `GET /api/health/details` warns if unset)
- `NODE_ENV` — Set to `production` in deployed server runtimes
- `ENFORCE_ADMIN_MFA` — Set to `true` after all Admin accounts enroll TOTP MFA (`docs/security/ADMIN_MFA_GUIDE.md`)

---

## 2. Migration Order & Supabase Pre-Launch Checklist

### Migration order (`0001` through `0046`)

Execute all versioned migrations strictly in numerical order via Supabase CLI (`npm run db:push` / `supabase db push`) or in the Supabase SQL Editor (followed by `supabase/seed.sql` and `seed_phase3.sql`–`seed_phase7.sql`, which `supabase db reset` applies automatically via `supabase/config.toml`):

1. `supabase/migrations/0001_phase1_foundation.sql` + `supabase/seed.sql`
2. `supabase/migrations/0002_phase3_product_inventory.sql` + `supabase/seed_phase3.sql`
3. `supabase/migrations/0003_phase4_purchase_shipping.sql` + `supabase/seed_phase4.sql`
4. `supabase/migrations/0004_phase5_pos_sales.sql` + `supabase/seed_phase5.sql`
5. `supabase/migrations/0005_phase6_payments_finance.sql` + `supabase/seed_phase6.sql`
6. `supabase/migrations/0006_phase7_reports_admin.sql` + `supabase/seed_phase7.sql`
7. `supabase/migrations/0007_security_hardening.sql`
8. `supabase/migrations/0008_username_login.sql`
9. `supabase/migrations/0009_security_hardening_phase2.sql`
10. `supabase/migrations/0010_security_hardening_phase3.sql`
11. `supabase/migrations/0011_user_sessions_dedup_unique.sql`
12. `supabase/migrations/0012_cod_sale_status_enum.sql`
13. `supabase/migrations/0013_cod_sales_tracking.sql`
14. `supabase/migrations/0014_admin_approval_bypass.sql`
15. `supabase/migrations/0015_fix_pos_checkout_location_lookup.sql` (required for POS checkout warehouse location allocation)
16. `supabase/migrations/0016_performance_indexes.sql` (hot-path indexes for username login, POS sales, stock count locks, and positive inventory lookup)
17. `supabase/migrations/0017_cod_return_pending_enum.sql` (adds `'RETURN_PENDING'` to `public.stock_condition`)
18. `supabase/migrations/0018_p0_p1_p2_governance_and_bootstrap.sql` (COD return inspection RPCs, self-approval threshold governance, and DB advisory bootstrap guard)
19. `supabase/migrations/0019_cod_failed_and_return_hardening.sql` (`sales.failed_at` aging index, cumulative refund cap in `create_sales_return_atomic`, and advisory lock on `confirm_pos_checkout` idempotency)
20. `supabase/migrations/0020_courier_waybills_phase1.sql` (`courier_fee_rules`, `courier_shipments`, courier enums, and `cod.waybill.manage` permission)
21. `supabase/migrations/0021_courier_waybills_phase2_ai.sql` (AI extraction metadata columns & review queue index on `courier_shipments`)
22. `supabase/migrations/0022_courier_payout_batches_phase3.sql` (`courier_payout_batches` table & batch reconciliation columns on `courier_shipments`)
23. `supabase/migrations/0023_courier_waybill_hardening.sql` (`trg_courier_shipments_settled_guard` trigger, `courier_payout_batches.payment_ids`, atomic `settle_courier_payout_batch_atomic` & `attach_courier_waybill_atomic` RPCs, and `system_settings.auto_transit_on_waybill_attach`)
24. `supabase/migrations/0024_courier_variance_and_settlement_guard.sql` (variance reopen & batch-linked immutability guards, `sale_id IS NULL` / non-COD settlement checks, and `cod.variance.approve` permission)
25. `supabase/migrations/0025_courier_variance_resolution.sql` (append-only `courier_variance_resolutions` log and atomic `resolve_courier_variance_atomic` RPC for `RECEIVED_LATER` / `WRITE_OFF` / `DISPUTE`)
26. `supabase/migrations/0026_courier_ai_auto_link.sql` (update `attach_courier_waybill_atomic` for one-step AI auto-link when matching barcodes, confidence >= threshold, and COD invoice are provided)
27. `supabase/migrations/0027_courier_scale_indexes.sql` (partial indexes on `courier_shipments` & `courier_payout_batches` for 100+ shipments/day scaling)
28. `supabase/migrations/0028_waybill_ai_daily_caps.sql` (configurable per-user & global daily Gemini waybill extraction limits, `waybill_ai_daily_usage`, and atomic quota RPCs)
29. `supabase/migrations/0029_courier_variance_writeoff_hardening.sql` (configurable write-off expense account in `system_settings`, `sales.written_off_at`/`written_off_usd` markers, and `resolve_courier_variance_atomic` `WRITE_OFF` status & `CONFIG_MISSING` hardening)
30. `supabase/migrations/0030_courier_stale_variance_days_setting.sql` (configurable `system_settings.courier_stale_variance_days`, default `14`, for read-only legacy courier diagnostic thresholds)
31. `supabase/migrations/0031_courier_payout_file_hash_idempotency.sql` (`courier_payout_batches.source_file_sha256` unique index, `system_settings.payout_batch_max_rows` default `500`, and file-hash duplicate guard in `settle_courier_payout_batch_atomic`)
32. `supabase/migrations/0032_courier_exception_thresholds.sql` (configurable `system_settings.cod_delivered_unpaid_overdue_days` & `cod_in_transit_overdue_days`, default `7`, for the Courier Exception Queue)
33. `supabase/migrations/0033_payout_auto_settle_within_tolerance.sql` (`system_settings.payout_auto_settle_within_tolerance` default `FALSE` and `courier_payout_batches.auto_settled_within_tolerance` audit flag)
34. `supabase/migrations/0034_cod_stuck_summary_notification_enum.sql` (add `COD_STUCK_SUMMARY` enum value to `public.notification_type` outside transaction block)
35. `supabase/migrations/0035_courier_sender_phone_waybill.sql` (add `courier_shipments.sender_phone_waybill` column, partial index, and updated `attach_courier_waybill_atomic` RPC)
36. `supabase/migrations/0036_soft_archive_and_draft_controls.sql` (add `sales.archived_at` / `archived_by` and `expenses.canceled_at` / `canceled_by` for Admin invoice soft-archive and safe draft cancel)
37. `supabase/migrations/0037_cod_parcel_tracking_simplification.sql` (seed `cod.received.confirm` for `admin`/`manager`, `OTHER` courier, `1030` clearing account, `COD_VIA_COURIER` payment method, and simplified COD parcel tracking settings)
38. `supabase/migrations/0038_fix_waybill_ai_quota_ambiguous_usage_date.sql` (fix SQLSTATE `42702` ambiguous `usage_date` in `consume_waybill_ai_daily_quota` via `#variable_conflict use_column` and `ON CONFLICT ON CONSTRAINT waybill_ai_daily_usage_pkey`)
39. `supabase/migrations/0039_cod_invoices_fb_name_and_linked_waybills.sql` (add `customers.facebook_name`, `sales.recipient_fb_name_snapshot`, `courier_shipments.recipient_fb_name`, 26-arg `confirm_pos_checkout` with `p_recipient_fb_name`, and updated `attach_courier_waybill_atomic`)
40. `supabase/migrations/0040_cod_waybill_linkage_receipt_tracking.sql` (add `courier_shipments.received_at`/`received_by`/`received_note` audit columns and enforce mandatory linked COD `sale_id` + `waybill_image_file_id` update persistence in `attach_courier_waybill_atomic`)
41. `supabase/migrations/0041_sync_wac_from_opening_stock_and_backfill_cogs.sql` (sync `product_variants.current_wac_usd` from `OPENING_STOCK`/`ADJUSTMENT_IN`/`COUNT_SURPLUS`, add balance WAC fallback in `confirm_pos_checkout`, and idempotently backfill zero-cost variants, balances, and historical `sale_items` COGS)
42. `supabase/migrations/0042_harden_apply_stock_movement_search_path.sql` (metadata-only `ALTER FUNCTION public.apply_stock_movement` 15-arg `SET search_path = public, pg_temp`)
43. `supabase/migrations/0043_atomic_cod_received_and_not_received.sql` (atomic `mark_cod_received_atomic` & `mark_cod_not_received_atomic` RPCs combining COD receipt payment, waybill stamp, and audit logging in one transaction)
44. `supabase/migrations/0044_validate_waybill_image_file_id.sql` (validate `waybill_image_file_id` ownership, `COURIER_WAYBILL` entity type, active status, and 1-to-1 shipment uniqueness in `attach_courier_waybill_atomic`)
45. `supabase/migrations/0045_provider_aware_waybill_scanning.sql` (configurable `system_settings.waybill_auto_link_provider_codes`, `VET`/`OTHER` generic `awb_pattern = NULL`, and provider-aware AI/SCAN auto-link gating in `attach_courier_waybill_atomic`)
46. `supabase/migrations/0046_product_images_and_file_links.sql` (add `products.image_file_id` and `products.image_url` columns plus partial indexes on `products.image_file_id` and `product_variants.image_file_id` for direct master product & variant image uploads)
47. `supabase/migrations/0047_accounting_period_locks_and_integrity.sql` (enforce `CLOSED` `financial_periods` locks across operational tables in `Asia/Phnom_Penh` timezone with hardened `service_role`-only `SECURITY DEFINER` triggers)

> **CRITICAL SQL EDITOR WARNING (Enum Transaction Rule):**
> - Run `0012_cod_sale_status_enum.sql` and `0013_cod_sales_tracking.sql` as **SEPARATE** SQL Editor executions.
> - Run `0017_cod_return_pending_enum.sql` and `0018_p0_p1_p2_governance_and_bootstrap.sql` as **SEPARATE** SQL Editor executions (commit `0017` completely before running `0018`).
> - Run `0034_cod_stuck_summary_notification_enum.sql` as a **SEPARATE** SQL Editor execution outside any transaction block.
> PostgreSQL forbids referencing a newly added enum value (`'COD'`, `'RETURN_PENDING'`, `'COD_STUCK_SUMMARY'`) inside the same transaction as `ALTER TYPE ... ADD VALUE` (`SQLSTATE 55P04`).

### Additional Supabase & Security Actions (Manual Infrastructure Steps)
1. **Database Backups & PITR:** Enable Supabase Point-in-Time Recovery (PITR) or scheduled automated daily backups in **Supabase Dashboard -> Database -> Backups** before accepting live money.
2. **Admin MFA:** Require TOTP Multi-Factor Authentication for all Admin accounts (`docs/security/ADMIN_MFA_GUIDE.md`).
3. **Private Storage Bucket:** Create the private (non-public) storage bucket `retailpro-private` in Supabase Storage if uploading receipts/logos/attachments in production.
4. **Auth URLs & Bootstrap:** Configure Supabase Auth Site URL and Redirect URLs to match the deployed Vercel/production domain, set `BOOTSTRAP_TOKEN`, and claim the initial Admin account via First-Run Setup.
5. **Health Check Verification:** Call `GET /api/health/details` (as Admin) and verify:
   - `supabase.connected === true`, `supabase.seeded === true`, and `schemaReady` / `phase3SchemaReady`–`phase7SchemaReady` are all `true`.
   - `operations.appliedMigrationsCount >= 22`.
   - `warnings` is `[]` (flags region mismatch, missing Upstash, missing `SUPABASE_JWT_SECRET`, unapplied migrations, non-production `NODE_ENV`, and missing `SENTRY_DSN`).
6. *(Optional Performance for Large Catalogs)* Enable `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`) and `gin_trgm_ops` indexes on `products(sku, barcode, name_en, name_km)`, `product_variants(sku)`, and `customers(customer_code, name_en, name_km, phone)`. In Supabase SQL Editor, omit `CONCURRENTLY`.

---

## 3. Vercel Deployment

This repository standardizes exclusively on **`npm`** (`package-lock.json`; `bun.lock` removed) and configures `vercel.json` + `api/index.ts`:
- Install command: `npm ci`
- Build command: `npm run build` (`vite build && node scripts/build-api.mjs`)
- Output directory: `dist`
- Function Region: `regions: ["sin1"]` (Singapore) — keep `vercel.json` `"regions"` aligned with your Supabase project region (e.g., `ap-southeast-1` -> `sin1`) to minimize API-to-DB latency.
- API routing: `/api/(.*)` -> `api/index.ts` (Express serverless adapter)
- SPA fallback: non-API paths -> `dist/index.html`

---

## 4. Node.js Server Production Mode

For container or Node hosting:
```bash
npm ci
npm run build
NODE_ENV=production npm start
```
Express listens on port `3000` and serves the built bundle from `dist/` alongside `/api/*`.

---

## 5. Pre-Release Quality & Reconciliation Verification

1. Run `npx tsc --noEmit` — 0 TypeScript errors.
2. Run `npx vitest run` — all unit and integration suites pass.
3. Run `npm run test:db` against staging/local Supabase (with Docker running) — all real PostgreSQL RPC & concurrency tests pass.
4. Run `npm run build` — clean frontend and serverless bundle (`dist/` + `api/_app.mjs`).
5. Run all scenarios in `docs/testing/STAGING_CHECKLIST.md`.
6. Open **System Admin -> Reconciliation & Readiness** in the app and verify:
   - Double-Entry Journal variance is `$0.00`.
   - Inventory balance rows have zero negatives and match stock movements.
   - Sales / Customer AR / Supplier AP bounds pass.
   - All Production Readiness checks report `PASS`.
