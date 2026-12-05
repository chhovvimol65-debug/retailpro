# RetailPro — Staging Verification Checklist (Pre-Production Sign-Off)

Last Updated: 2026-12-04

Run all checks below on a staging deployment backed by a real Supabase PostgreSQL database and Vercel (or `NODE_ENV=production` server) before handling live transactions.

---

## 1. Fresh Database Migration & Seed Order (`0001`–`0019`)
- **Steps:** Apply `0001`–`0019` plus `seed.sql` and `seed_phase3..7.sql` in strict order. Execute `0012` and `0013` as **separate** SQL Editor runs, and execute `0017` and `0018` as **separate** SQL Editor runs.
- **Expected:** Zero `SQLSTATE 55P04` enum errors, zero missing table/function errors, and `SELECT public.get_applied_migration_count();` returns `>= 19` (or matches all applied SQL migrations).

## 2. Initial Admin Bootstrap & Concurrency Guard
- **Steps:** On a fresh database with no active Admin, open First-Run Admin Setup (with `BOOTSTRAP_TOKEN`), test concurrent `POST /api/auth/bootstrap-admin` requests (or double-click submit), and verify post-bootstrap lockout.
- **Expected:** Exactly one request succeeds (`201`); concurrent/duplicate requests return `403 AUTH_FORBIDDEN` (`claim_admin_bootstrap_guard` advisory lock). Subsequent calls return locked status.

## 3. POS Checkout, Multi-Currency Split, Change & Receipt Print
- **Steps:** Open a Cash Session (`Cash Sessions -> Open Cash Session`), scan/add variants in POS Terminal, apply a USD + KHR split cash payment exceeding total, complete checkout, and open Print Preview (`58mm` and `80mm`, Khmer & English).
- **Expected:** Change USD/KHR displays accurately; `sale_payments` records net applied USD matching `total_usd`; stock deducts from `AVAILABLE`; cash session expected totals update; thermal print fits cleanly without clipped Khmer glyphs.

## 4. Checkout Idempotency & Parallel Double-Submit Safety
- **Steps:** Submit `POST /api/sales/checkout` twice concurrently with the exact same `idempotencyKey` (simulating flaky mobile network retry).
- **Expected:** Both calls return `201` with the **same** `sale.id` and `invoice_number`; `inventory_balances` deducts stock only once (protected by `pg_advisory_xact_lock` in migration `0019`).

## 5. COD Lifecycle, `FAILED` Collection Block & Stuck COD Aging Report
- **Steps:**
  1. Create a COD order -> verify initial status `COD` / `PENDING_DISPATCH`.
  2. Update `deliveryStatus` to `IN_TRANSIT`, then `FAILED` -> inspect row in **Sales History**.
  3. Attempt `POST /api/sales/:id/cod-collect` while `FAILED` (verify UI hides `Collect COD` and API returns `400 VALIDATION_FAILED`).
  4. Verify stuck orders (`> 7` days, or set `codStuckDays=0` in staging) appear in **Sales History -> Stuck COD** and **Reports Center -> Stuck COD Orders (>7d)** (export XLSX + A4 Print PDF).
  5. Re-dispatch to `IN_TRANSIT` (verify `failed_at` clears), then collect full COD payment -> status becomes `COMPLETED` / `COLLECTED`.
- **Expected:** Stock & debt stay open during `FAILED`; collection is blocked while `FAILED`; XLSX/PDF stuck COD reports match UI counts.

## 6. COD `RETURNED` -> `RETURN_PENDING` Inspection & Non-Owner Confirmation
- **Steps:**
  1. Mark an unpaid COD invoice as `RETURNED`.
  2. Check POS Terminal sellable stock for that variant.
  3. Attempt `POST /api/sales/:id/cod-return/confirm` as the cashier who created the invoice (even if granted `inventory.adjust`).
  4. Confirm once as a different `stock_keeper` with `targetCondition: 'AVAILABLE'` (and test another order with `'DAMAGED'`).
  5. Repeat the `POST /cod-return/confirm` call.
- **Expected:** Step 1 moves units to `RETURN_PENDING` and leaves `outstanding_usd > 0`. Step 2 shows stock is **not** sellable in POS. Step 3 returns `403 SELF_APPROVAL_FORBIDDEN`. Step 4 moves stock to `AVAILABLE` / `DAMAGED` and clears COD debt. Step 5 returns `idempotentReplay: true` with `debtClearedUsd: 0`.

## 7. Sales Return with Cash Refund & Cumulative Paid Cap
- **Steps:** Open a sales return for a partially paid or fully paid invoice:
  1. Attempt a cash refund without an open cash session owned by the actor.
  2. Attempt a return whose cumulative refund exceeds `sales.paid_usd`.
  3. Submit a valid return into `DAMAGED` with an owned open cash session.
- **Expected:** Step 1 returns `400`/`403` cash session error; Step 2 returns `400 OVERPAYMENT_FORBIDDEN`; Step 3 restores stock strictly into `DAMAGED` (not `AVAILABLE`) and increments cash session `cash_out_usd`.

## 8. Unified Multi-Invoice Payment, Reversal & Supplier Payment RBAC
- **Steps:** In **Payments Center**:
  1. Attempt an allocation exceeding remaining invoice `outstanding_usd`.
  2. Record a partial payment across two customer invoices, verify balances drop, then reverse the payment.
  3. Attempt a `SUPPLIER_PAYABLE` payment as a `cashier` lacking `payments.supplier.create`.
- **Expected:** Step 1 fails with `OVERPAYMENT_FORBIDDEN`; Step 2 lowers then restores invoice `outstanding_usd` and customer ledger balance; Step 3 returns `403 AUTH_FORBIDDEN`.

## 9. Admin Self-Approval Threshold & Audit Trail
- **Steps:** Open **System Admin -> Store Settings**, verify bilingual help text under **Admin Self-Approval Threshold**, set threshold to `$50`, save, then check `audit_logs`. Have an Admin submit and try to self-approve a `$100` PO / Expense / Adjustment / Void, then clear threshold (blank -> `null`) and save.
- **Expected:** Audit logs record `self_approval_threshold` old/new values and actor; self-approvals above `$50` return `403 SELF_APPROVAL_THRESHOLD_EXCEEDED` while approvals `<= $50` or from a second Admin succeed.

## 10. Stock Count Concurrency (Mode A Lock vs Mode B/C)
- **Steps:** Start a **Mode A (Freeze Operations)** Stock Count session, attempt POS checkout / adjustment / COD return confirmation, then complete/approve the count session.
- **Expected:** Operations block with `COUNT_SESSION_LOCKED` while Mode A is active, and resume immediately once the count is closed.

## 11. Multi-Tab Session Uniqueness & Session Revocation
- **Steps:** Sign in on Browser Tab A and Tab B with the same account (`user_sessions` uniqueness), then revoke the session from **Users & Access** (or another Admin session) and make an API request from Tab A.
- **Expected:** No `23505` duplicate `user_sessions` errors; revoked session immediately returns `401 AUTH_SESSION_REVOKED` (distributed via Upstash when configured).

## 12. Admin `/api/health/details` & Reconciliation `$0.00` Variance
- **Steps:** Log in as Admin and call `GET /api/health/details?refresh=true`, then open **System Admin -> Reconciliation & Readiness**.
- **Expected:** `warnings` array is `[]` (region matches `vercel.json`, `appliedMigrationsCount >= 19`, Upstash/JWT/Sentry/`NODE_ENV=production` all healthy); Double-Entry Journal variance is `$0.00`; zero negative inventory balances.

## 13. Sentry 5xx Capture & Sensitive Data Scrubbing
- **Steps:** Trigger a controlled test 500 error in staging (with `SENTRY_DSN` configured) and inspect the resulting Sentry event payload.
- **Expected:** Event arrives in Sentry with endpoint tag/path, while `Authorization`, `Cookie`, `x-bootstrap-token`, Bearer tokens, and request bodies are completely scrubbed (`[REDACTED]` / omitted).
