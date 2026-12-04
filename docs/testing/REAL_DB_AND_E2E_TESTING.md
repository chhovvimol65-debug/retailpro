# RetailPro — Real PostgreSQL RPC & Playwright E2E Testing Guide

Last Updated: 2026-12-03

Default unit and integration tests (`npm test` / `npx vitest run`) run quickly using mocked Supabase clients and do not require Docker or a running browser. Use the commands below when validating SQL RPC functions against a real PostgreSQL instance or running end-to-end browser smoke checks.

## 1. Real Database RPC Tests (`npm run test:db`)

The suite at `supabase/tests/db-rpc.test.ts` uses `supabase/tests/vitest.db.config.ts` so it is **excluded** from `npx vitest run`.

### Prerequisites
1. Start local Supabase (requires Docker + Supabase CLI) or point at a dedicated staging database:
   ```bash
   supabase start
   supabase db reset
   ```
2. Apply all migrations `0001` through `0018` and initial seed scripts (`supabase/seed.sql`, `seed_phase3.sql`, `seed_phase4.sql`, `seed_phase5.sql`, `seed_phase6.sql`, `seed_phase7.sql`).
3. Set environment variables pointing ONLY to local/staging test Supabase (never production):
   ```bash
   export SUPABASE_URL="http://127.0.0.1:54321"
   export SUPABASE_SERVICE_ROLE_KEY="<local-or-staging-service-role-key>"
   ```
4. Execute the suite:
   ```bash
   npm run test:db
   ```

### Covered Database Invariants
- `confirm_pos_checkout`: stock deduction, idempotency replay, `STOCK_INSUFFICIENT` rejection, cash session ownership enforcement.
- `create_sales_return_atomic`: restock quantity & receivable reduction.
- `create_unified_payment_atomic`: `OVERPAYMENT_FORBIDDEN` rejection vs exact balance settlement.
- `create_cod_pending_return_atomic` & `confirm_cod_return_atomic`: P0 `RETURN_PENDING` isolation & seller self-confirmation rejection.
- `approve_purchase_order`: admin vs non-admin self-approval and `system_settings.self_approval_threshold_usd` DB enforcement.
- `user_sessions`: active unique `(user_id, auth_session_id)` constraint (`23505`).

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
