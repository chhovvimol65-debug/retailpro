# RetailPro — Real PostgreSQL RPC & Playwright E2E Testing Guide

Last Updated: 2026-12-06

Default unit and integration tests (`npm test` / `npx vitest run`) run quickly using mocked Supabase clients and do not require Docker or a running browser. Use the commands below when validating SQL RPC functions against a real PostgreSQL instance or running end-to-end browser smoke checks.

## 1. Real Database RPC & Security Tests (`npm run test:db`)

The real-DB suites in `supabase/tests/db-rpc.test.ts` and `tests/db/*.db.test.ts` use `supabase/tests/vitest.db.config.ts` so they are **excluded** from fast `npx vitest run`, and automatically skip if `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_ANON_KEY` for anonymous/authenticated API & privilege tests) are not configured.

### Prerequisites
1. Start local Supabase (requires Docker + Supabase CLI) or point at a dedicated staging database:
   ```bash
   supabase start
   supabase db reset
   ```
2. Apply all migrations `0001` through `0022` and initial seed scripts (`supabase/seed.sql`, `seed_phase3.sql`, `seed_phase4.sql`, `seed_phase5.sql`, `seed_phase6.sql`, `seed_phase7.sql`).
3. Set environment variables pointing ONLY to local/staging test Supabase (never production):
   ```bash
   export SUPABASE_URL="http://127.0.0.1:54321"
   export SUPABASE_ANON_KEY="<local-or-staging-anon-key>"
   export SUPABASE_SERVICE_ROLE_KEY="<local-or-staging-service-role-key>"
   ```
4. Execute the suite:
   ```bash
   npm run test:db
   ```

### Covered Database Invariants
- `confirm_pos_checkout`: stock deduction, idempotency replay without burning `document_sequences`, `STOCK_INSUFFICIENT` rejection, cash session ownership enforcement, and concurrent last-unit race protection (no oversell).
- `post_balanced_journal_entry`: debits = credits enforcement, `UNBALANCED_JOURNAL_ENTRY` rejection, and `dedupe_key` idempotency.
- `create_sales_return_atomic`: restock quantity, cash session ownership enforcement, over-return rejection, and cumulative refund cap (`OVERPAYMENT_FORBIDDEN`).
- `create_unified_payment_atomic` & `courier_payout_batches`: cash session ownership, `FAILED` COD order blocking, `OVERPAYMENT_FORBIDDEN`, and no double payout (`idempotency_key` replay + `SETTLED` conflict).
- `create_cod_pending_return_atomic` & `confirm_cod_return_atomic`: P0 `RETURN_PENDING` isolation & seller self-confirmation rejection.
- `approve_purchase_order`: admin vs non-admin self-approval and `system_settings.self_approval_threshold_usd` DB enforcement.
- `user_sessions`: active unique `(user_id, auth_session_id)` constraint (`23505`).
- `SECURITY DEFINER` privilege regression: direct RPC execution with `anon` and `authenticated` roles is denied (`42501`) on all 29 service-role-only functions.

### Automated CI
GitHub Actions (`.github/workflows/ci.yml`) automatically runs `npx tsc --noEmit`, `npx vitest run`, starts local Supabase, applies migrations `0001`–`0022` and all phase seed scripts, and executes `npm run test:db` on pushes to `main` and pull requests.

## 2. Optional Playwright E2E Smoke Test (`npm run test:e2e`)

The Playwright smoke test (`tests/e2e/pos-smoke.spec.ts`) is optional / CI-only and skips automatically unless `E2E_BASE_URL`, `E2E_USERNAME`, and `E2E_PASSWORD` are set.

### Running Locally or in CI
1. Install Playwright browser binaries once:
   ```bash
   npx playwright install chromium
   ```
2. Start the app against staging/local Supabase and run:
   ```bash
   E2E_BASE_URL="http://127.0.0.1:3000" \
   E2E_USERNAME="cashier_test" \
   E2E_PASSWORD="YourStagingPassword" \
   npm run test:e2e
   ```
