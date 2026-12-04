# RetailPro — Production Deployment Guide (GitHub, Supabase & Vercel)

Last Updated: 2026-12-03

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
- `SUPABASE_JWT_SECRET` — Optional Supabase Auth HS256 JWT secret (paired with JWKS ES256 verification for fast local JWT validation on the server)
- `BOOTSTRAP_TOKEN` — Required in production when invoking `/api/auth/bootstrap-admin` for initial Admin setup
- `UPSTASH_REDIS_REST_URL` — Optional Upstash Redis REST URL for multi-instance Vercel rate limiting and distributed auth-epoch invalidation
- `UPSTASH_REDIS_REST_TOKEN` — Optional Upstash Redis REST token paired with `UPSTASH_REDIS_REST_URL`
- `SENTRY_DSN` — Optional Sentry DSN for server-side 5xx exception reporting (scrubs auth/cookies and omits request bodies)
- `NODE_ENV` — Set to `production` in deployed server runtimes

## 2. Supabase Pre-Launch Checklist

1. Confirm all versioned migrations have executed in order (`0001` through `0018`):
   - `supabase/migrations/0001_phase1_foundation.sql` + `supabase/seed.sql`
   - `supabase/migrations/0002_phase3_product_inventory.sql` + `supabase/seed_phase3.sql`
   - `supabase/migrations/0003_phase4_purchase_shipping.sql` + `supabase/seed_phase4.sql`
   - `supabase/migrations/0004_phase5_pos_sales.sql` + `supabase/seed_phase5.sql`
   - `supabase/migrations/0005_phase6_payments_finance.sql` + `supabase/seed_phase6.sql`
   - `supabase/migrations/0006_phase7_reports_admin.sql` + `supabase/seed_phase7.sql`
   - `supabase/migrations/0007_security_hardening.sql`
   - `supabase/migrations/0008_username_login.sql`
   - `supabase/migrations/0009_security_hardening_phase2.sql`
   - `supabase/migrations/0010_security_hardening_phase3.sql`
   - `supabase/migrations/0011_user_sessions_dedup_unique.sql`
   - `supabase/migrations/0012_cod_sale_status_enum.sql`
   - `supabase/migrations/0013_cod_sales_tracking.sql`
   - `supabase/migrations/0014_admin_approval_bypass.sql`
   - `supabase/migrations/0015_fix_pos_checkout_location_lookup.sql` (required for POS checkout warehouse location allocation)
   - `supabase/migrations/0016_performance_indexes.sql` (hot-path indexes for username login, POS sales, stock count locks, and positive inventory lookup)
   - `supabase/migrations/0017_cod_return_pending_enum.sql` (adds `RETURN_PENDING` to `stock_condition`)
   - `supabase/migrations/0018_p0_p1_p2_governance_and_bootstrap.sql` (COD return inspection RPCs, self-approval threshold governance, and DB advisory bootstrap guard)
2. *(Optional Performance Recommended for Large Catalogs)* Enable `pg_trgm` (`CREATE EXTENSION IF NOT EXISTS pg_trgm;`) and `gin_trgm_ops` indexes on `products(sku, barcode, name_en, name_km)`, `product_variants(sku)`, and `customers(customer_code, name_en, name_km, phone)` to accelerate POS and customer `ILIKE` searches. When running in Supabase SQL Editor, omit `CONCURRENTLY` (or execute single statements outside a transaction block).
3. Verify `/api/health/details` (as Admin) returns `connected: true`, `seeded: true`, `operations.appliedMigrationsCount >= 18`, and `true` across `schemaReady` and `phase3SchemaReady` through `phase7SchemaReady`.
4. Create the private storage bucket `retailpro-private` (non-public) in Supabase Storage if uploading files in production.
5. Configure Supabase Auth Site URL and Redirect URLs to match the deployed Vercel/production domain for password reset emails, and enroll TOTP MFA for Admin accounts (`docs/security/ADMIN_MFA_GUIDE.md`).
6. Set `BOOTSTRAP_TOKEN` in production and claim the initial Admin user via the First-Run Admin screen (or seed via SQL) if no active Admin exists yet.

## 3. Vercel Deployment

This repository includes `vercel.json` and `api/index.ts`:
- Function Region: `regions: ["sin1"]` (Singapore) — keep `vercel.json` `"regions"` aligned with your Supabase project region (e.g., `ap-southeast-1` -> `sin1`) to minimize API-to-DB round-trip latency.
- Build command: `npm run build`
- Output directory: `dist`
- API routing: `/api/(.*)` -> `api/index.ts` (Express serverless adapter)
- SPA fallback: non-API paths -> `dist/index.html`

## 4. Node.js Server Production Mode

For container or Node hosting:
```bash
npm run build
NODE_ENV=production npm start
```
Express listens on port `3000` and serves the built bundle from `dist/` alongside `/api/*`.

## 5. Pre-Release Quality & Reconciliation Verification

1. Run `npm run typecheck` (`tsc --noEmit`) — 0 errors.
2. Run `npm run build` (`vite build && node scripts/build-api.mjs`) — clean bundle.
3. Run `npm run test` (`vitest run`) — all unit and integration suites passing.
4. Open **System Admin → Reconciliation & Readiness** in the app and verify:
   - Double-Entry Journal variance is `$0.00`.
   - Inventory balance rows have zero negatives and match stock movements.
   - Sales / Customer AR / Supplier AP bounds pass.
   - All Production Readiness checks report `PASS`.
5. Run manual thermal print (`58mm` / `80mm`) and A4 Khmer PDF report print checks in browser Print Preview.
