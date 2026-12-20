# RetailPro — COD Parcel Tracking Completion & Costing Hardening Report

Generated: 2026-12-19  
Target Scope: Tasks 0–6 (Sale-Linked COD Parcel Tracking, Costing Preflight, Atomic Settlement, Image Integrity, Multi-Provider Waybills, Tests & Documentation)

---

## 1. Executive Task Summary

| Task | Scope | Status | Key Deliverables |
| --- | --- | --- | --- |
| **Task 0** | Make migration `0041` safe (WAC & historical COGS backfill) | **PARTIAL** *(code/docs/integration tests `DONE`; DB tests auto-skipped without local Supabase; no `.git` commit)* | `supabase/migrations/0042_harden_apply_stock_movement_search_path.sql` *(staged)*, read-only `GET /api/admin/cogs-backfill-diagnostic` (`routes-shared.ts`, `routes-backups-reconciliation.ts`), `docs/deployment/COGS_BACKFILL_PREFLIGHT.md`, `tests/integration/admin-cogs-diagnostic.test.ts`, `tests/db/wac-cogs-backfill.db.test.ts` |
| **Task 1** | Make "Recipient received" & "Not received" fully atomic | **DONE** *(DB execution pending staging/local Postgres; no `.git` commit)* | `supabase/migrations/0043_atomic_cod_received_and_not_received.sql` *(staged; `mark_cod_received_atomic`, `mark_cod_not_received_atomic`)*, `src/modules/sales/routes-orders-cod.ts`, updated `tests/integration/cod-sales-workflow.test.ts` |
| **Task 2** | Enforce `waybill_image_file_id` entity, ownership & 1-to-1 integrity | **DONE** *(DB execution pending staging/local Postgres; no `.git` commit)* | `supabase/migrations/0044_validate_waybill_image_file_id.sql` *(staged; 12-arg `attach_courier_waybill_atomic`)*, `assertValidWaybillImageFileId` & `mapAttachWaybillRpcError` (`src/modules/sales/shipments-shared.ts`), `src/modules/sales/shipments-crud-routes.ts`, `tests/integration/courier-waybill-ai.test.ts`, `tests/integration/courier-shipments-api.test.ts` |
| **Task 3** | Provider-aware waybill scanning (`JTE`, `VET`, `OTHER`) | **DONE** *(real `VET`/`OTHER` samples pending owner upload; no `.git` commit)* | `supabase/migrations/0045_provider_aware_waybill_scanning.sql` *(staged)*, `waybill-ai.ts`, `shipments-ai-routes.ts`, `shipments-crud-routes.ts`, `WaybillAttachModal.tsx`, `routes-files-settings.ts`, `src/modules/inventory/shared.ts`, `schemas.ts`, `domain.ts`, synthetic fixtures (`vet-placeholder.json`, `other-placeholder.json`), `tests/unit/waybill-ai-fixtures.test.ts`, `tests/integration/courier-waybill-ai.test.ts` |
| **Task 4** | Real-Postgres COD tests & RPC access lock-down | **PARTIAL** *(DB test suites written & discovery-verified; execution auto-skipped without Docker/Supabase CLI)* | Expanded `tests/db/cod-tracking-and-fb.db.test.ts` covering `0038`–`0045`; verified `SERVICE_ROLE_ONLY_RPCS` in `tests/db/security-definer-rpc-access.db.test.ts` includes all `0001`–`0045` `SECURITY DEFINER` RPCs; verified `/cod-collect` block tests in `tests/integration/cod-sales-workflow.test.ts` |
| **Task 5** | Read-only Legacy Standalone Waybills admin report (`sale_id IS NULL`) | **DONE** *(no `.git` commit)* | `fetchLegacyStandaloneWaybills` (`src/modules/admin/routes-shared.ts`), `GET /api/admin/legacy-standalone-waybills` (`src/modules/admin/routes-backups-reconciliation.ts`), `tests/integration/admin-legacy-waybills.test.ts` |
| **Task 6** | Documentation, Khmer operations guide & completion report | **DONE** *(no `.git` commit)* | `docs/modules/COD_STATE_MACHINE.md`, `docs/operations/STAFF_DAILY_COD_GUIDE_KM.md`, `docs/PROJECT_PROGRESS.md`, `docs/database/MIGRATION_GUIDE.md`, `docs/deployment/PRODUCTION_DEPLOYMENT.md`, `docs/operations/COD_COMPLETION_REPORT.md` |

> **Environment Disclosure:**
> 1. **Real-Postgres DB Tests Not Executed (`npm run test:db`):** This container has no local Docker daemon, `supabase` CLI, or `psql`, so `tests/db/*.db.test.ts` automatically skipped (`7` files / `36` tests skipped cleanly). Run `npm run test:db` against a local/staging Supabase instance before applying `0041`–`0045` to production.
> 2. **Git Repository Absent (`NO_GIT`):** `/app/applet` contains no `.git` directory (`git status -sb` fails with `not a git repository`), so git branch creation (`cod-tracking-completion`), per-task commits, and commit hashes could not be created here.

---

## 2. COGS Journal Posting Investigation (Task 0a)

1. **How POS Checkout & Ledger Record COGS:**
   - `confirm_pos_checkout` (`0039` / `0041`) does **not** emit `journal_entries` synchronously; it snapshots unit WAC into `sale_items.cost_wac_usd_snapshot`.
   - Operational P&L / Gross Profit / Analytics endpoints (`src/modules/reports/routes.ts`, `src/modules/finance/routes-ledger.ts`, `src/lib/utils/analytics.ts`) compute COGS directly from `SUM(sale_items.quantity_pcs * sale_items.cost_wac_usd_snapshot)` net of `sales_return_items.original_cost_wac_usd_snapshot`.
   - Ledger Sync (`POST /api/ledger/sync-postings` in `src/modules/finance/routes-ledger.ts`) reads `sale_items.cost_wac_usd_snapshot` to emit `DR 5010` (COGS) / `CR 1200` (Inventory Asset) on `SALE:{saleId}` (or `SALE_COGS_BACKFILL:{saleId}` when a `SALE:{saleId}` entry already exists without any `5010` line).
2. **Will Reports and Ledger Diverge After Migration `0041`?**
   - **Yes**, unless reconciled afterward:
     1. *Immediate unsynced gap:* Updating historical `sale_items` updates operational P&L reports immediately while `journal_entries` remain unchanged until `POST /api/ledger/sync-postings` runs.
     2. *Mixed-item skip (`MIXED_ITEM_SKIPPED_BY_SYNC`):* For an invoice that originally had one priced item (`cost > 0`) and one zero-cost item (`cost = 0`), `SALE:{saleId}` already has a `5010` line (`entriesWithCogs5010`), causing `sync-postings` to skip emitting `SALE_COGS_BACKFILL:{saleId}` for the newly backfilled item.
     3. *Closed financial periods (`CLOSED_PERIOD`):* Historical sales inside a `CLOSED` `financial_periods` row cannot receive back-dated `SALE_COGS_BACKFILL:{saleId}` journals without reopening or posting a dated adjustment in the current open period.
   - Read-only visibility is provided before execution via `GET /api/admin/cogs-backfill-diagnostic` (`settings.manage`) and the SQL query in `docs/deployment/COGS_BACKFILL_PREFLIGHT.md`.

---

## 3. PENDING DECISIONS (Owner / Accountant Review Required)

1. **`PENDING DECISION #1` — Migration `0041` Historical COGS Backfill vs Accounting Ledger Divergence:**
   - Choose between **Option A** (backup + staging preflight -> execute `0041` + `0042` -> run `POST /api/ledger/sync-postings` -> Accountant posts one dated `DR 5010 / CR 1200` adjusting journal in the current open period for any `MIXED_ITEM_SKIPPED_BY_SYNC` / `CLOSED_PERIOD` gap) or **Option B** (apply only `apply_stock_movement` + `confirm_pos_checkout` functions from `0041` plus `0042`, skipping historical `UPDATE` statements `3a`–`3d` if `0041` has not run yet and prior statements are closed). See `docs/deployment/COGS_BACKFILL_PREFLIGHT.md`.
2. **`PENDING DECISION #2` — Manual Clearance Procedure for Account `1030` (`Courier COD Clearing` / `COD_VIA_COURIER`):**
   - `courier_payout_reconciliation_enabled` remains `FALSE` (automatic payout batch reconciliation disabled). Confirming **Recipient Received** posts customer receipt clearing through `COD_VIA_COURIER` (`cash_session_id = NULL`) into `1030 Courier COD Clearing`. Finance/Owner must define the recurring manual journal schedule (`DR Bank / Cash`, `CR 1030`) when courier settlements arrive on bank statements.
3. **`PENDING DECISION #3` — Real Anonymized `VET` and `OTHER` Waybill Photos:**
   - Because real `VET` and `OTHER` waybill samples were not provided, both providers use `awb_pattern = NULL`, synthetic JSON test placeholders (`tests/fixtures/waybills/vet-placeholder.json`, `other-placeholder.json`), generic Gemini extraction instructions, and remain **excluded** from `system_settings.waybill_auto_link_provider_codes` (`['JTE']`).
   - **Action Reminder:** Collect 5–10 anonymized real photos for `VET` and `OTHER` parcels, verify Gemini extraction accuracy + AWB regex formats, and update `waybill_auto_link_provider_codes` / `shipping_providers.awb_pattern` only after validation.
4. **`PENDING DECISION #4` — Location of Per-Provider Auto-Link Setting:**
   - Implemented as `system_settings.waybill_auto_link_provider_codes TEXT[] NOT NULL DEFAULT ARRAY['JTE']::TEXT[]` (`0045`) to honor the rule keeping toggles in `system_settings` and avoiding unrequested columns on other tables. Confirm whether to keep it in `system_settings` long-term or add a dedicated boolean column on `shipping_providers` later.
5. **`PENDING DECISION #5` — Git Branch & Staging/Live SQL Execution:**
   - Create branch `cod-tracking-completion` in the git-tracked repository, commit changes per task, verify `0041` status in Supabase before running `0042`–`0045`, and execute `npm run test:db` against staging before production rollout.

---

## 4. Exact SQL & RPC Diffs (`0042`–`0045`)

All `0001`–`0041` migrations remain **unmodified**. All new `SECURITY DEFINER` RPCs use `SET search_path = public, pg_temp`, `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated`, `GRANT EXECUTE ... TO service_role`, and are registered in `tests/db/security-definer-rpc-access.db.test.ts`.

| Migration | Target Object | Exact Change Summary (vs Prior Latest Definition) |
| --- | --- | --- |
| `0042_harden_apply_stock_movement_search_path.sql` | `public.apply_stock_movement` (15-arg, `0041`) | Metadata-only `ALTER FUNCTION public.apply_stock_movement(...) SET search_path = public, pg_temp;`. Zero body change; `service_role`-only grants preserved; safe whether or not `0041` ran. |
| `0043_atomic_cod_received_and_not_received.sql` | `public.mark_cod_received_atomic` (7-arg), `public.mark_cod_not_received_atomic` (6-arg) | New atomic RPCs. `mark_cod_received_atomic` locks `sales` + active non-`REJECTED` `courier_shipments` `FOR UPDATE`, handles payment idempotency + concurrent replay, checks open `COD` status (non-`VOIDED`/`VOID_PENDING`/`FAILED`/`RETURNED`) and `APPROVED`/`LINKED` waybill (or logs `COD_DISPATCH_NO_WAYBILL_OVERRIDE`), invokes `create_unified_payment_atomic` (`COD_VIA_COURIER`, `cash_session_id = NULL`), stamps `received_at`/`received_by`/`received_note` (+ `payout_date` if unbatched), and writes `audit_logs`. `mark_cod_not_received_atomic` wraps `FAILED` / `RETURNED` (`create_cod_pending_return_atomic` `RETURN_PENDING`) + `audit_logs`. |
| `0044_validate_waybill_image_file_id.sql` | `public.attach_courier_waybill_atomic` (12-arg, copied from `0040`) | In Mode 1 (`CREATE`, when `v_waybill_image_file_id IS NOT NULL`) and Mode 2 (`UPDATE`, when `v_payload ? 'waybill_image_file_id'` and non-null), locks `file_metadata` `FOR UPDATE` and validates: exists (`VALIDATION_FAILED`), `deleted_at IS NULL` (`VALIDATION_FAILED`), `entity_type = 'COURIER_WAYBILL'` (`VALIDATION_FAILED`), `uploaded_by = p_actor_user_id OR p_can_manage_all` (`AUTH_FORBIDDEN`), and not attached to another shipment (`CONFLICT_DUPLICATE`). Rest of `0040` body unchanged. |
| `0045_provider_aware_waybill_scanning.sql` | `system_settings`, `shipping_providers`, `public.attach_courier_waybill_atomic` (12-arg, copied from `0044`) | Adds `system_settings.waybill_auto_link_provider_codes TEXT[] NOT NULL DEFAULT ARRAY['JTE']::TEXT[]`; ensures active `VET`/`OTHER` rows (`awb_pattern = NULL`); updates `attach_courier_waybill_atomic` to read `waybill_auto_link_provider_codes`, hold non-auto-link `AI`/`SCAN` waybills in `DRAFT_AI` (or `NEEDS_RESCAN` only when `ai_confidence < v_min_ai_confidence`) without requiring dual J&T barcodes, and add `providerCode`/`autoLinkEnabled` to `audit_logs`. |

### Exact Staged Migration Order (`0042`–`0045`) & `0041` Compatibility

None of `0042`–`0045` have been executed against any live/remote database (all four are **staged** as files only).

| Step | Migration | Status | Safe If `0041` Is NOT Applied? | Safe If `0041` IS Already Applied? | Ordering Constraint |
| --- | --- | --- | --- | --- | --- |
| *(Optional)* | `0041_sync_wac_from_opening_stock_and_backfill_cogs.sql` | **Unknown Live Status** | N/A | Idempotent (`CREATE OR REPLACE`) | Only run after `COGS_BACKFILL_PREFLIGHT.md` backup + `GET /api/admin/cogs-backfill-diagnostic` review (`PENDING DECISION #1`). |
| 1 | `0042_harden_apply_stock_movement_search_path.sql` | **Staged** | **Yes** (`apply_stock_movement` 15-arg signature exists since `0002`) | **Yes** | **Must run AFTER `0041`** if `0041` is run later, because `0041` re-creates `apply_stock_movement` with `SET search_path = public` (without `pg_temp`). Re-running `0042` is safe and idempotent. |
| 2 | `0043_atomic_cod_received_and_not_received.sql` | **Staged** | **Yes** (depends on `0037`–`0040`, not `0041`) | **Yes** | Requires `0037`–`0040` applied (`courier_shipments`, `received_*` columns, `create_unified_payment_atomic`, `create_cod_pending_return_atomic`). |
| 3 | `0044_validate_waybill_image_file_id.sql` | **Staged** | **Yes** (depends on `0040`, not `0041`) | **Yes** | Must run **before `0045`** (and `0045` supersedes its 12-arg `attach_courier_waybill_atomic` definition). |
| 4 | `0045_provider_aware_waybill_scanning.sql` | **Staged** | **Yes** (depends on `0040` & `0044`, not `0041`) | **Yes** | Must run **after `0044`** (otherwise `0044` would overwrite `0045`'s `attach_courier_waybill_atomic` body). |

---

## 5. Modified & Added Files Inventory

### Backend & Migrations
- `supabase/migrations/0042_harden_apply_stock_movement_search_path.sql` *(new)*
- `supabase/migrations/0043_atomic_cod_received_and_not_received.sql` *(new)*
- `supabase/migrations/0044_validate_waybill_image_file_id.sql` *(new)*
- `supabase/migrations/0045_provider_aware_waybill_scanning.sql` *(new)*
- `src/types/domain.ts`, `src/lib/validation/schemas.ts`
- `src/modules/admin/routes-shared.ts`, `src/modules/admin/routes-backups-reconciliation.ts`, `src/modules/admin/routes-files-settings.ts`
- `src/modules/inventory/shared.ts`
- `src/modules/sales/routes-orders-cod.ts`, `src/modules/sales/shipments-shared.ts`, `src/modules/sales/shipments-crud-routes.ts`, `src/modules/sales/shipments-ai-routes.ts`, `src/modules/sales/waybill-ai.ts`

### Frontend (Scoped Strictly to COD Waybill Modal)
- `src/modules/sales/WaybillAttachModal.tsx` (provider `<select>` above scanner with `localStorage` persistence, passes `providerCode` to `/extract-waybill`, provider-aware AI/SCAN `DRAFT_AI` hold notice & `AWB / Receipt No.` non-JTE label; no unrelated panels modified)

### Tests Modified or Added
- **Modified Intentionally (`Task 1` atomic RPC refactor):** `tests/integration/cod-sales-workflow.test.ts` (updated mocks/assertions for `mark_cod_received_atomic` and `mark_cod_not_received_atomic`, including override audit & rollback cases; `/cod-collect` block tests preserved and verified)
- **Modified (`Task 2` & mock fix):** `tests/integration/courier-shipments-api.test.ts` (added `waybillImageFileId` integrity tests + fixed `.maybeSingle()` mock handling with `expectSingle`)
- **Modified (`Task 2` & `Task 3`):** `tests/integration/courier-waybill-ai.test.ts`
- **Modified (`Task 0`–`Task 3`):** `tests/unit/migration-manifest.test.ts`
- **Modified (`Task 4`):** `tests/db/cod-tracking-and-fb.db.test.ts`, `tests/db/security-definer-rpc-access.db.test.ts`
- **New Tests & Fixtures:**
  - `tests/db/wac-cogs-backfill.db.test.ts`
  - `tests/integration/admin-cogs-diagnostic.test.ts`
  - `tests/integration/admin-legacy-waybills.test.ts`
  - `tests/unit/waybill-ai-fixtures.test.ts`
  - `tests/fixtures/waybills/vet-placeholder.json`, `tests/fixtures/waybills/other-placeholder.json`, `tests/fixtures/waybills/README.md`

### Documentation Updated / Created
- `docs/deployment/COGS_BACKFILL_PREFLIGHT.md` *(new + route path fix `/api/ledger/sync-postings`)*
- `docs/modules/COD_STATE_MACHINE.md` *(Section 14 added)*
- `docs/operations/STAFF_DAILY_COD_GUIDE_KM.md` *(Khmer daily staff guide + accountant `1030` / `COD_VIA_COURIER` note)*
- `docs/PROJECT_PROGRESS.md`, `docs/database/MIGRATION_GUIDE.md`, `docs/deployment/PRODUCTION_DEPLOYMENT.md`
- `docs/operations/COD_COMPLETION_REPORT.md` *(this file)*

---

## 6. Test Counts Before / After & Verification Matrix

### Test Suite & Build Progression
- **Initial Baseline (before Tasks 0–6):** `55` test files / `346` tests passing; `0` TS errors.
- **Interrupted Pre-Continuation Snapshot:** `7` empty (`0`-byte) files, `5` TypeScript errors (`waybill-ai-fixtures.test.ts`), `15` failing tests across `7` files (`343` passing).
- **Final State (verified directly in workspace):**
  - `find . -path ./node_modules -prune -o -path ./.git -prune -o -type f -empty -print` -> **`0` empty files**.
  - `npx tsc --noEmit` -> **`0` TypeScript errors**.
  - `npx vitest run` -> **`57` test files passed / `358` tests passed (`0` failed, `0` skipped)**.
  - `npm run test:db` (`vitest run --config supabase/tests/vitest.db.config.ts`) -> **`7` DB test files discovered / `36` DB tests auto-skipped** (clean exit `0`, awaiting local/staging Supabase).
  - `compile_applet` & `lint_applet` -> **both passed** (`0` build/lint errors).

### Modified Test Justification (Zero Weakened or Deleted Tests)
- `tests/integration/cod-sales-workflow.test.ts`: Updated route-handler mocks & assertions to match the Task 1 refactor where `/sales/:id/cod-received` and `/sales/:id/cod-not-received` delegate atomically to `mark_cod_received_atomic` and `mark_cod_not_received_atomic` instead of performing multi-step client-side queries/pre-0040 fallback; existing `/sales/:id/cod-collect` block and override tests remain intact.
- `tests/integration/courier-shipments-api.test.ts`: Added Task 2 `waybillImageFileId` validation tests and fixed the Supabase query mock helper so `.maybeSingle()` honors `expectSingle` accurately.
- No existing assertions were deleted, weakened, or `.skip()`-ed in any unit or integration test.

### Verified vs Could Not Verify
| Check / Claim | Status | Notes |
| --- | --- | --- |
| TypeScript (`npx tsc --noEmit`), Vite build (`compile_applet`), ESLint (`lint_applet`) | **Verified** | Passed with 0 errors after all file edits. |
| Unit & integration test suite (`npx vitest run`) | **Verified** | 57 files / 358 tests passing (`0` failed). |
| Zero `0`-byte files across workspace | **Verified** | Verified via `find ... -empty -print`. |
| `SECURITY DEFINER` RPC hardening (`search_path`, `REVOKE`/`GRANT`, DB test registration) | **Verified in SQL & Test Registry** | Static SQL audit + `SERVICE_ROLE_ONLY_RPCS` list checked; live Postgres role enforcement pending `npm run test:db`. |
| Real-Postgres DB test execution (`npm run test:db`) | **Not Executed (`auto-skipped`)** | Container lacks local Supabase / Docker / `psql`. |
| Git branch (`cod-tracking-completion`) & per-task commits | **Could Not Verify (`NO_GIT`)** | No `.git` directory in workspace; no branch/commits/hashes exist. |
| Live DB status of `0041` & real `VET`/`OTHER` courier photos | **Pending Owner Action** | See `PENDING DECISION #1` and `#3` (`COGS_BACKFILL_PREFLIGHT.md`). |
