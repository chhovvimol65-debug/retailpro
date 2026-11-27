# RetailPro — Production Deployment Guide (GitHub, Supabase & Vercel)

Last Updated: 2026-11-27

## 1. Environment Variables Checklist

### Client-Safe Variables (Vite Bundle)
- `VITE_SUPABASE_URL` — Public Supabase project URL
- `VITE_SUPABASE_ANON_KEY` — Public Supabase anonymous/publishable key
- `VITE_DEFAULT_LOCALE` — Default UI language (`km`)
- `VITE_DEFAULT_CURRENCY` — Default currency (`USD`)

### Server-Only Secrets (NEVER prefix with `VITE_`)
- `SUPABASE_URL` — Supabase project URL
- `SUPABASE_ANON_KEY` — Supabase anon key used to verify caller JWT tokens
- `SUPABASE_SERVICE_ROLE_KEY` — Privileged service key restricted strictly to backend `/api/*` routes
- `NODE_ENV` — Set to `production` in deployed server runtimes

## 2. Supabase Pre-Launch Checklist

1. Confirm all versioned migrations have executed in order:
   - `supabase/migrations/0001_phase1_foundation.sql` + `supabase/seed.sql`
   - `supabase/migrations/0002_phase3_product_inventory.sql` + `supabase/seed_phase3.sql`
   - `supabase/migrations/0003_phase4_purchase_shipping.sql` + `supabase/seed_phase4.sql`
   - `supabase/migrations/0004_phase5_pos_sales.sql` + `supabase/seed_phase5.sql`
   - `supabase/migrations/0005_phase6_payments_finance.sql` + `supabase/seed_phase6.sql`
   - `supabase/migrations/0006_phase7_reports_admin.sql` + `supabase/seed_phase7.sql`
2. Verify `/api/health` returns `connected: true`, `seeded: true`, and `true` across `schemaReady` and `phase3SchemaReady` through `phase7SchemaReady`.
3. Create the private storage bucket `retailpro-private` (non-public) in Supabase Storage if uploading files in production.
4. Configure Supabase Auth Site URL and Redirect URLs to match the deployed Vercel/production domain for password reset emails.
5. Claim the initial Admin user via the First-Run Admin screen if no active Admin exists yet.

## 3. Vercel Deployment

This repository includes `vercel.json` and `api/index.ts`:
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
2. Run `npm run build` (`vite build`) — clean bundle.
3. Run `npm run test` (`vitest run`) — all unit and integration suites passing.
4. Open **System Admin → Reconciliation & Readiness** in the app and verify:
   - Double-Entry Journal variance is `$0.00`.
   - Inventory balance rows have zero negatives and match stock movements.
   - Sales / Customer AR / Supplier AP bounds pass.
   - All Production Readiness checks report `PASS`.
5. Run manual thermal print (`58mm` / `80mm`) and A4 Khmer PDF report print checks in browser Print Preview.
