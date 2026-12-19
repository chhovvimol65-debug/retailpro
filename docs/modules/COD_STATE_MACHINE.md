# RetailPro — COD Delivery State Machine & Aging Policy

Last Updated: 2026-12-19

## 1. Overview

Cash-on-Delivery (COD) invoices are created via `POST /api/sales/checkout` (`paymentMode: 'COD'`, `status = 'COD'`, initial `delivery_status = 'PENDING_DISPATCH'`). Stock is deducted immediately from `AVAILABLE` upon checkout, and the invoice remains in open COD receivable (`outstanding_usd > 0`) until cash is collected or returned goods pass warehouse inspection.

---

## 2. State Transition Matrix (`delivery_status`)

Transitions on `PATCH /api/sales/:id/cod-status` are guarded by `isAllowedCodStatusTransition(saleStatus, currentDeliveryStatus, nextDeliveryStatus)` (`src/lib/utils/posTerminal.ts`). Only invoices with `sales.status = 'COD'` can transition.

| Current `delivery_status` | Allowed Next Statuses (`PATCH /cod-status`) | Blocked Transitions |
| --- | --- | --- |
| `PENDING_DISPATCH` | `PENDING_DISPATCH`, `IN_TRANSIT`, `DELIVERED`, `FAILED`, `RETURNED` | `COLLECTED` (via `POST /cod-collect` only) |
| `IN_TRANSIT` | `PENDING_DISPATCH`, `IN_TRANSIT`, `DELIVERED`, `FAILED`, `RETURNED` | `COLLECTED` (via `POST /cod-collect` only) |
| `DELIVERED` | `PENDING_DISPATCH`, `IN_TRANSIT`, `DELIVERED`, `FAILED`, `RETURNED` | `COLLECTED` (via `POST /cod-collect` only) |
| `FAILED` | `PENDING_DISPATCH`, `IN_TRANSIT`, `DELIVERED`, `FAILED`, `RETURNED` | `COLLECTED` (blocked until re-dispatched) |
| `RETURNED` | *(Terminal)* | All transitions (`400 VALIDATION_FAILED`; repeat `RETURNED` is idempotent) |
| `COLLECTED` | *(Terminal)* | All transitions (`400 VALIDATION_FAILED`) |

Non-COD invoices (`COMPLETED`, `PARTIAL_PAID`, `UNPAID`, `VOID_PENDING`, `VOIDED`) reject all COD status transitions.

---

## 3. Stock, Receivable & Timestamp Effects per Status

| Status | Stock Effect | Receivable (`outstanding_usd`) | Timestamps (`failed_at` / `amount_collected_at`) | `POST /cod-collect` Allowed? |
| --- | --- | --- | --- | --- |
| `PENDING_DISPATCH` | Checked out (deducted at POS) | Remains open (`> 0`) | Clears `failed_at = NULL` | Yes |
| `IN_TRANSIT` | Checked out (with courier) | Remains open (`> 0`) | Clears `failed_at = NULL` | Yes |
| `DELIVERED` | Checked out (handed to buyer) | Remains open (`> 0`) | Clears `failed_at = NULL` | Yes |
| `FAILED` | **No restock** (goods still with courier) | **Remains open** (`> 0`) | Stamps `failed_at = NOW()` (preserved on repeat `FAILED`) | **Blocked (`400 VALIDATION_FAILED`)** |
| `RETURNED` | Places remaining qty into **`RETURN_PENDING`** (non-sellable) via `create_cod_pending_return_atomic` | **Remains open** until warehouse confirms (`POST /cod-return/confirm`) | Preserves audit trail | **Blocked (`400 VALIDATION_FAILED`)** |
| `COLLECTED` | No change | Cleared via `create_unified_payment_atomic` (`POST /cod-collect`) | Sets `amount_collected_at = NOW()` | N/A (already collected) |

---

## 4. `FAILED` Behavior & Stuck Aging Report

- **Why `FAILED` does not restock or clear debt:** A failed delivery attempt means the parcel is still physically with the courier/rider awaiting re-attempt or return. Restocking or clearing receivables prematurely would create phantom sellable inventory and uncollected revenue write-offs.
- **Collection Guard:** `POST /api/sales/:id/cod-collect` explicitly rejects invoices whose `delivery_status` is `FAILED` or `RETURNED` (`400 VALIDATION_FAILED`). If the courier re-attempts delivery, staff must first update `delivery_status` to `IN_TRANSIT` or `DELIVERED` (which clears `failed_at`). If the parcel comes back to the warehouse, staff mark `RETURNED` (or process a manual Sales Return) so stock enters `RETURN_PENDING` inspection.
- **Aging & Monitoring (`> N` days, default `7`):**
  - `sales.failed_at` (`TIMESTAMPTZ NULL`) records when an order entered `FAILED`, indexed by `idx_sales_cod_stuck`.
  - `isCodOrderStuck(sale, minDays)` evaluates `FAILED` rows using `failed_at` (fallback `updated_at`/`created_at`) and `IN_TRANSIT` rows using `updated_at` (fallback `created_at`).
  - Surfaced in two places:
    1. **Sales History -> Stuck COD tab** (`GET /api/sales?codStuckDays=7`) with configurable day threshold.
    2. **Reports Center -> Stuck COD Orders (>7d)** (`GET /api/reports/cod-stuck?stuckDays=7`) with XLSX & A4 Print/PDF export.

---

## 5. `RETURNED` Two-Step Warehouse Inspection

1. **Request (`PATCH /api/sales/:id/cod-status` with `deliveryStatus = 'RETURNED'`):**
   - Requires invoice ownership (`seller_id === actorId`) or `sales.cod.manage` / `sales.void` / `settings.manage`.
   - Calls `create_cod_pending_return_atomic(...)` which moves unreturned units into `RETURN_PENDING` (`sales_returns.inspection_status = 'PENDING_INSPECTION'`).
   - Rejects orders with prior partial payments (`paid_usd > 0.001`), directing staff to standard Sales Return or Void.
   - Repeat calls return `idempotentReplay: true` without double-restocking.
2. **Warehouse Confirmation (`POST /api/sales/:id/cod-return/confirm`):**
   - Requires `inventory.adjust` or `inventory.approve`.
   - Non-admin invoice sellers are blocked (`403 SELF_APPROVAL_FORBIDDEN`).
   - Calls `confirm_cod_return_atomic(p_sale_id, p_target_condition, p_notes, p_actor_user_id)` which moves stock atomically from `RETURN_PENDING` to `AVAILABLE` or `DAMAGED` and clears `outstanding_usd` + customer ledger balance. Repeat calls return `idempotentReplay: true` with `debtClearedUsd: 0`.

---

## 6. Read-Only Legacy & Stale Variance SQL Diagnostics (Admin Only)

Exposed via `GET /api/admin/courier-settlement-anomalies?staleDays=14&page=1&pageSize=25` (requires `settings.manage` or `cod.variance.approve`, server-paginated, strictly read-only with no automatic mutation; default `staleDays` is configurable via `system_settings.courier_stale_variance_days`, default `14`) and surfaced in **System Admin → Reconciliation**.

1. **Legacy `SETTLED` shipments without a `payout_batch_id`:**

```sql
SELECT
  cs.id,
  cs.awb_number,
  cs.sale_id,
  s.invoice_number,
  s.status AS sale_status,
  s.outstanding_usd,
  cs.cod_amount_khr,
  cs.net_payout_khr,
  cs.payout_date,
  cs.reconciliation_status,
  cs.payout_batch_id,
  cs.updated_at
FROM public.courier_shipments cs
LEFT JOIN public.sales s ON s.id = cs.sale_id
WHERE cs.reconciliation_status = 'SETTLED'
  AND cs.payout_batch_id IS NULL
ORDER BY cs.updated_at DESC;
```

2. **Stale `VARIANCE_FLAGGED` / `DISPUTED` shipments older than `N` days (replace `14` or read from `system_settings.courier_stale_variance_days`):**

```sql
SELECT
  cs.id,
  cs.awb_number,
  cs.reconciliation_status,
  cs.payout_batch_id,
  cs.sale_id,
  s.invoice_number,
  s.status AS sale_status,
  s.outstanding_usd,
  cs.cod_amount_khr,
  cs.reported_cod_khr,
  cs.reported_net_paid_khr,
  cs.shortage_amount_khr,
  cs.variance_reason,
  EXTRACT(DAY FROM (NOW() - cs.updated_at))::INTEGER AS age_days,
  cs.updated_at
FROM public.courier_shipments cs
LEFT JOIN public.sales s ON s.id = cs.sale_id
WHERE cs.reconciliation_status IN ('VARIANCE_FLAGGED', 'DISPUTED')
  AND cs.updated_at < NOW() - MAKE_INTERVAL(days => 14)
ORDER BY cs.updated_at ASC;
```

3. **Payout batches whose `total_settled_usd` does not equal the sum of their `POSTED` payments:**

```sql
WITH batch_payments AS (
  SELECT
    b.id AS batch_id,
    b.batch_number,
    b.payout_date,
    b.total_settled_usd,
    COALESCE(SUM(p.total_amount_usd) FILTER (WHERE p.status = 'POSTED'), 0)::NUMERIC(14, 4) AS payments_sum_usd,
    COUNT(p.id) FILTER (WHERE p.status = 'POSTED') AS posted_payment_count
  FROM public.courier_payout_batches b
  LEFT JOIN public.payments p
    ON (
      (COALESCE(array_length(b.payment_ids, 1), 0) > 0 AND p.id = ANY(b.payment_ids))
      OR (
        COALESCE(array_length(b.payment_ids, 1), 0) = 0
        AND p.payment_scope = 'CUSTOMER_RECEIPT'
        AND p.idempotency_key LIKE b.idempotency_key || ':cust:%'
      )
    )
  GROUP BY b.id, b.batch_number, b.payout_date, b.total_settled_usd
)
SELECT
  batch_id,
  batch_number,
  payout_date,
  total_settled_usd,
  payments_sum_usd,
  (total_settled_usd - payments_sum_usd)::NUMERIC(14, 4) AS variance_usd,
  posted_payment_count
FROM batch_payments
WHERE ABS(total_settled_usd - payments_sum_usd) > 0
ORDER BY payout_date DESC, batch_number DESC;
```

4. **COD sales with `outstanding_usd > 0` whose linked shipment is `SETTLED`:**

```sql
SELECT
  cs.id AS shipment_id,
  cs.awb_number,
  cs.reconciliation_status,
  cs.payout_batch_id,
  cs.payout_date,
  s.id AS sale_id,
  s.invoice_number,
  s.status AS sale_status,
  s.delivery_status,
  s.total_usd,
  s.paid_usd,
  s.outstanding_usd,
  s.written_off_usd,
  cs.updated_at
FROM public.courier_shipments cs
JOIN public.sales s ON s.id = cs.sale_id
WHERE cs.reconciliation_status = 'SETTLED'
  AND s.status = 'COD'
  AND s.outstanding_usd > 0
ORDER BY cs.updated_at DESC;
```

---

## 7. Courier Payout Variance Resolution (`POST /api/shipments/:id/resolve-variance`)

Shipments in `VARIANCE_FLAGGED` or `DISPUTED` (linked to an open `COD` sale) cannot be reopened back to `UNRECONCILED` or `MATCHED` after batch settlement; they must be closed via `resolve_courier_variance_atomic` (`0025_courier_variance_resolution.sql`), requiring `cod.variance.approve` (or `settings.manage`), a resolution note, an `idempotencyKey`, and `assert_self_approval_allowed` against both shipment creator and invoice seller. Audit history is served via `GET /api/shipments/:id/variance-resolutions` (`CourierVarianceResolveModal.tsx`):

| Resolution | Financial & Ledger Effect | Shipment & Invoice Outcome |
| --- | --- | --- |
| `RECEIVED_LATER` | Validates `paymentMethodId` (+ owned `OPEN` `cash_session_id` if cash) and records recovery payment through `create_unified_payment_atomic` (`p_received_amount_khr` optional; defaults to remaining `outstanding_usd`). | Transitions shipment to `SETTLED` (`shortage_amount_khr = 0`) and sale to `COMPLETED` / `COLLECTED` when `outstanding_usd <= 0.005`; otherwise stays `VARIANCE_FLAGGED` with updated `shortage_amount_khr`. |
| `WRITE_OFF` | Posts balanced journal entry **`DR 6030`** (Shipping & Delivery Expense) / **`CR 1100`** (Accounts Receivable) via `post_balanced_journal_entry`, zeroes `sales.outstanding_usd`, and records negative `MANUAL_ADJUSTMENT` in `customer_ledger_entries` if a customer is attached. | Transitions shipment to `SETTLED` (`shortage_amount_khr = 0`) and marks COD invoice `COMPLETED` / `COLLECTED`. |
| `DISPUTE` | No payment or ledger entry; preserves open COD AR balance. | Transitions/keeps shipment in `DISPUTED` and appends dated resolution note in `courier_shipments.notes` and `courier_variance_resolutions`. |

Additionally, `trg_courier_shipments_settled_guard` (`0024_courier_variance_and_settlement_guard.sql`) freezes `payout_batch_id` once assigned and rejects attempts to move `VARIANCE_FLAGGED` / `DISPUTED` or batch-linked shipments back to `UNRECONCILED` or `MATCHED`.

---

## 8. Derived Staff Display Status (`src/lib/utils/courierDisplayStatus.ts`)

While PostgreSQL preserves all three operational dimensions (`sales.delivery_status`, `courier_shipments.review_status`, and `courier_shipments.reconciliation_status`) plus `sales.status`, staff-facing screens (`CourierTrackingTab.tsx`, `WaybillAttachModal.tsx`, `SalesHistoryCashPanel.tsx`) present **one unified status** computed by `deriveCourierDisplayStatus(...)`:

| Priority | Display Status | Label (EN / KM) | Trigger Condition | `canSettle` |
| --- | --- | --- | --- | --- |
| 1 | `NEEDS_ATTENTION` | Needs Attention / ត្រូវការត្រួតពិនិត្យ | Any integrity/exception/review blocker (see reason codes below) | `false` |
| 2 | `FAILED_RETURNED` | Failed / Returned / បរាជ័យ / ត្រឡប់វិញ | `delivery_status` in `('FAILED', 'RETURNED')` | `false` |
| 3 | `PAID` | Paid / បង់រួច | `reconciliation_status = 'SETTLED'`, `delivery_status = 'COLLECTED'`, or `DELIVERED` non-COD paid / `<= 0` KHR | `false` |
| 4 | `DELIVERED_AWAITING_PAYOUT` | Delivered (Awaiting Payout) / បានដឹកដល់ (រង់ចាំទូទាត់) | `delivery_status = 'DELIVERED'` (`true` only when `sale.status = 'COD'`, `reconciliation_status = 'UNRECONCILED'`, and `review_status` in `APPROVED \| LINKED`) | `true` (when eligible) |
| 5 | `IN_TRANSIT` | In Transit / កំពុងដឹកជញ្ជូន | `delivery_status = 'IN_TRANSIT'` | `false` |
| 6 | `WAITING_DISPATCH` | Waiting Dispatch / រង់ចាំផ្ញើចេញ | `delivery_status = 'PENDING_DISPATCH'` or fallback | `false` |

### `NEEDS_ATTENTION` Reason Codes (`CourierAttentionReasonCode`)

| Precedence | `reasonCode` | Underlying Trigger | Required Next Action |
| --- | --- | --- | --- |
| 1 | `WAYBILL_REJECTED` | `review_status = 'REJECTED'` | Re-attach valid waybill or clear rejection |
| 2 | `SALE_VOIDED` | `sale_status` in `('VOIDED', 'VOID_PENDING')` | Detach or review voided invoice |
| 3 | `COD_DISPUTED` | `reconciliation_status = 'DISPUTED'` | Resolve via `resolve-variance` (`cod.variance.approve`) |
| 4 | `COD_VARIANCE_FLAGGED` | `reconciliation_status = 'VARIANCE_FLAGGED'` | Resolve via `RECEIVED_LATER`, `WRITE_OFF`, or `DISPUTE` |
| 5 | `AI_NEEDS_RESCAN` | `review_status = 'NEEDS_RESCAN'` | Rescan label photo or manager approve (`cod.variance.approve`) |
| 6 | `AI_DRAFT_PENDING` | `review_status = 'DRAFT_AI'` | Manager review & approve (`cod.variance.approve`) |
| 7 | `UNLINKED_WAYBILL` | `sale_id IS NULL` and `reconciliation_status != 'SETTLED'` | Attach to matching COD invoice |

---

## 9. Simplified Staff Flows (Attach & Delivery)

1. **One-Screen AI Waybill Attach (`WaybillAttachModal.tsx`, `POST /api/shipments/extract-waybill`, `POST /api/shipments`, `0026_courier_ai_auto_link.sql`):**
   - Staff capture/upload a photo (or enter AWB directly), review AI-matched COD invoice candidates (`candidateSales`), and save on **one screen**.
   - **Auto-Link Rule:** If both top and bottom barcodes are present and match (`validateWaybillTripleCheck` -> `tripleCheckPassed: true`), server-verified `ai_confidence >= system_settings.waybill_ai_min_confidence` (default `0.70`), and a valid `COD` invoice is selected, `attach_courier_waybill_atomic` saves immediately as `review_status = 'LINKED'` (and optionally advances `PENDING_DISPATCH -> IN_TRANSIT` when `system_settings.auto_transit_on_waybill_attach = true`).
   - Otherwise, the waybill saves as `NEEDS_RESCAN` (`NEEDS_ATTENTION`), and **cannot** be included in any payout settlement until approved by a user holding `cod.variance.approve`.
   - Non-admin staff UI hides manual COD amount overrides and manual `MATCHED`/`DISPUTED` status controls (server-side override remains strictly gated to `settings.manage` + `overrideCodAmountReason`).
2. **Delivery Screen (`SalesHistoryCashPanel.tsx`):**
   - For `IN_TRANSIT` shipments, staff see only two primary actions: **Delivered** (`IN_TRANSIT -> DELIVERED`) and **Failed / Returned** (`IN_TRANSIT -> FAILED` or `RETURNED`), backed by `isAllowedCodStatusTransition`.

---

## 10. Primary Payout Import, Weekly Close & Batch Drilldown

- **Excel Import (`CourierPayoutImportModal.tsx`, `POST /api/shipments/import-payout/preview`):**
  - Validates `.xlsx` extension, MIME type, non-empty `<= 3 MB` size, ZIP (`PK`) file signature (`validatePayoutImportWorkbookFile`), and configurable max rows per batch (`system_settings.payout_batch_max_rows`, default `500`).
  - Computes a server-side **SHA-256** digest (`fileSha256`) of the uploaded workbook and checks `courier_payout_batches (shipping_provider_id, source_file_sha256)`. If already settled, preview returns `duplicateFileWarning` with existing batch details and the UI blocks re-confirmation while allowing a modified/corrected file (new SHA-256) to settle remaining eligible parcels.
  - Parses J&T `.xlsx` payout statements (`parseJtPayoutWorkbookBuffer`), matches rows by normalized AWB (`normalizeAwbNumber`), and classifies each row via `classifyPayoutImportRows` into `MATCHED`, `VARIANCE`, `ALREADY_SETTLED`, `UNMATCHED_AWB`, `NOT_PAID_IN_FILE`, or `DUPLICATE_IN_FILE`.
  - **Auto-Settle Within Tolerance (`0033_payout_auto_settle_within_tolerance.sql`, Default `OFF`):**
    - `system_settings.payout_auto_settle_within_tolerance` defaults to `FALSE` (`OFF`).
    - **When `OFF`:** Only exact matches (`0` KHR diff) settle without extra approval; rows with small non-zero differences within `courier_fee_rules.tolerance_khr` (e.g. `1..100` KHR) require `acknowledgeVariance: true` + `cod.variance.approve` (`VARIANCE` in preview).
    - **When `ON`:** Matched rows within `<= courier_fee_rules.tolerance_khr` settle without extra approval (`cod.variance.approve` / `acknowledgeVariance` not required), and the batch is audited with `courier_payout_batches.auto_settled_within_tolerance = TRUE` plus `audit_logs` metadata.
    - **Out-of-Tolerance (`> tolerance_khr`):** Never auto-settles regardless of the setting; always requires `acknowledgeVariance: true` + `cod.variance.approve`.
  - Excludes `ALREADY_SETTLED`, `DUPLICATE_IN_FILE`, `UNMATCHED_AWB`, `NOT_PAID_IN_FILE`, and blocked/standalone `sale_id IS NULL` rows from settlement submission.
- **Weekly Close Mode (`buildWeeklyCloseBatchPlan`):**
  - Finance enters the courier net transfer amount, reviews `DELIVERED_AWAITING_PAYOUT` items with expected net payout, separates out-of-tolerance variances (`> fee_rule.tolerance_khr`, default `100` KHR — requiring `cod.variance.approve` + variance reason), and submits once to `POST /api/shipments/reconcile-batch` (`settle_courier_payout_batch_atomic`). Manual Weekly Close batches leave `source_file_sha256 = NULL`.
  - Inside `settle_courier_payout_batch_atomic` (`0031`), `idempotency_key` replay still returns `200 idempotentReplay: true`, duplicate `(shipping_provider_id, source_file_sha256)` uploads are advisory-locked and rejected with `409 CONFLICT_DUPLICATE`, standalone shipments (`sale_id IS NULL`), non-COD sales, unapproved `DRAFT_AI`/`NEEDS_RESCAN` waybills, oversized batches (`> payout_batch_max_rows`), and already batch-linked/settled shipments are strictly rejected.
- **Batch History & Drilldown:**
  - `GET /api/shipments/payout-batches` lists reconciled batches; `GET /api/shipments/payout-batches/:id` (`CourierPayoutBatchDetailModal.tsx`) displays every shipment linked to a payout batch (`idx_courier_shipments_payout_batch`).

---

## 11. Manager Attention Queue & Scale Indexes (`0027_courier_scale_indexes.sql`)

- `GET /api/shipments` supports server-side pagination plus `displayStatus=NEEDS_ATTENTION`, `unsettledOnly=true`, and `payoutBatchId=<uuid>` filtering.
- `CourierTrackingTab.tsx` surfaces a dedicated **Needs Attention** filter pill with live count (`summary.needsAttentionCount`) and inline manager actions (`Approve`, `Resolve Variance`).
- Partial scale indexes in `0027_courier_scale_indexes.sql` (`idx_courier_shipments_needs_attention`, `idx_courier_shipments_unsettled_open`, `idx_courier_shipments_payout_batch`, `idx_courier_payout_batches_provider_date`) keep queries indexed past 100+ shipments/day.

---

## 12. RBAC Permission Separation (`0024`)

| Permission | Seeded Roles (`0024` / `seed.sql`) | Allowed Operations |
| --- | --- | --- |
| `cod.waybill.manage` | `super_admin`, `admin`, `manager`, `cashier`, `warehouse` | Extract/attach waybills, view tracking list, update delivery status (`Delivered` / `Failed` / `Returned`) |
| `cod.variance.approve` | `super_admin`, `admin`, `manager` (**never** auto-granted to cashier/warehouse) | Approve `DRAFT_AI`/`NEEDS_RESCAN` waybills, resolve variances (`RECEIVED_LATER` / `WRITE_OFF` / `DISPUTE`), acknowledge out-of-tolerance batch variances, transition to/from `DISPUTED`/`MATCHED`/`VARIANCE_FLAGGED` |

---

## 13. Courier & COD Exception Queue (`GET /api/shipments/exceptions`, `0032`)

- **Endpoint & Screen:** `GET /api/shipments/exceptions` (server-side filter by `reason`, `shippingProviderId`, `search`; sort by `age` `desc`/`asc`; server-side pagination via `page`/`pageSize`) and `CourierExceptionQueueTab.tsx` (sub-tab under **Sales History & Cash → Exception Queue**).
- **Configurable Overdue Thresholds (`0032_courier_exception_thresholds.sql`):**
  - `system_settings.cod_delivered_unpaid_overdue_days` (default `7`)
  - `system_settings.cod_in_transit_overdue_days` (default `7`)
- **8 Exception Reasons & Permission-Aware Single Next Action:**

| Reason Code | Trigger | Single Next Action | Required Permission |
| --- | --- | --- | --- |
| `AI_UNSURE` | `review_status IN ('DRAFT_AI', 'NEEDS_RESCAN')` without barcode mismatch | `APPROVE_AI_WAYBILL` | `cod.variance.approve` |
| `BARCODE_MISMATCH` | Top/bottom/AWB mismatch on active shipment or unconsumed AI extraction | `RESCAN_WAYBILL` | `cod.waybill.manage` (+ invoice ownership for non-managers) |
| `UNLINKED_WAYBILL` | `sale_id IS NULL` and `reconciliation_status != 'SETTLED'` | `LINK_INVOICE` | `cod.waybill.manage` |
| `DELIVERED_UNPAID_OVERDUE` | `COD` + `DELIVERED` + `outstanding_usd > 0.005` + age `> N` days | `SETTLE_PAYOUT` | `cod.waybill.manage` (or `pos.access` when unshipped) |
| `IN_TRANSIT_OVERDUE` | `COD` + `IN_TRANSIT` + age `> N` days | `MARK_DELIVERED` | `pos.access` (+ invoice ownership for non-managers) |
| `VARIANCE_FLAGGED` | `reconciliation_status = 'VARIANCE_FLAGGED'` | `RESOLVE_VARIANCE` | `cod.variance.approve` |
| `COD_DISPUTED` | `reconciliation_status = 'DISPUTED'` | `RESOLVE_DISPUTE` | `cod.variance.approve` |
| `DUPLICATE_AWB_ATTEMPT` | `COURIER_DUPLICATE_AWB_ATTEMPT` logged in `audit_logs` on `409 CONFLICT_DUPLICATE` | `INSPECT_DUPLICATE_AWB` | `cod.waybill.manage` |

- **Query Plan Verification (`EXPLAIN ANALYZE`):**
  No new indexes were added in `0032` because existing indexes (`idx_courier_shipments_attention_queue`, `idx_courier_shipments_open_cod_provider_date`, `idx_sales_cod_pending`, `idx_sales_cod_stuck`, `idx_courier_waybill_extractions_creator`, `idx_audit_logs_module_created`) already cover the predicates. Verify plans on live Supabase at 100+ shipments/day using:

```sql
EXPLAIN ANALYZE
SELECT id, awb_number, review_status, reconciliation_status, sale_id, ship_date
FROM public.courier_shipments
WHERE review_status <> 'REJECTED'
  AND reconciliation_status <> 'SETTLED';

EXPLAIN ANALYZE
SELECT id, invoice_number, delivery_status, outstanding_usd, updated_at
FROM public.sales
WHERE status = 'COD'
  AND delivery_status IN ('DELIVERED', 'IN_TRANSIT');
```

---

## 14. Simplified Sale-Linked COD Parcel Tracking Mode (`0037`–`0045`, Payout Reconciliation OFF)

When `system_settings.courier_payout_reconciliation_enabled = FALSE` (current default), courier waybills exist strictly to track parcels for existing COD sales invoices created in POS:

1. **Mandatory Sale Linkage & `COURIER_WAYBILL` Image Integrity (`0040`, `0044`):**
   - Every new waybill requires a valid, open `COD` invoice (`p_sale_id NOT NULL`, never `VOIDED` / `VOID_PENDING` / `FAILED` / `RETURNED`) and cannot be unlinked on update.
   - `POST /api/shipments`, `PATCH /api/shipments/:id`, and `attach_courier_waybill_atomic` verify that any attached `waybill_image_file_id` exists in `file_metadata` (`deleted_at IS NULL`), has `entity_type = 'COURIER_WAYBILL'`, belongs to the uploader (unless manager/admin with `canManageAll`), and is not already linked to another shipment.
   - `POST /api/sales/:id/cod-collect` (direct cash-session COD collection) is blocked (`400 VALIDATION_FAILED`) whenever the COD invoice has an active non-`REJECTED` waybill attached, directing managers to confirm receipt via `/api/sales/:id/cod-received`.
   - Any historical standalone waybills (`sale_id IS NULL`) created prior to `0040` are surfaced read-only via `GET /api/admin/legacy-standalone-waybills` (`settings.manage` or `cod.variance.approve`).
2. **Provider-Aware Waybill Scanning (`0045`):**
   - `shipping_providers` includes active `JTE`, `VET` (`awb_pattern = NULL`), and `OTHER` (`awb_pattern = NULL`).
   - `system_settings.waybill_auto_link_provider_codes` defaults to `['JTE']`. Providers in this list auto-link as `LINKED` when dual barcodes match (`tripleCheckPassed = true`) and `ai_confidence >= waybill_ai_min_confidence`. Providers not in this list (`VET`, `OTHER`) bypass J&T dual-barcode failure and hold AI/SCAN results as `DRAFT_AI` (or `NEEDS_RESCAN` below confidence threshold) until confirmed.
3. **Atomic Recipient Received (`POST /api/sales/:id/cod-received`, `0043`):**
   - Guarded by `cod.received.confirm` permission (`admin`, `manager`).
   - Calls `mark_cod_received_atomic(...)` (`SECURITY DEFINER`, `SET search_path = public, pg_temp`) which in **one transaction** locks `sales` and the active `courier_shipments` row `FOR UPDATE`, validates `COD` open balance and `APPROVED`/`LINKED` waybill (or audited `overrideReason` logged as `COD_DISPATCH_NO_WAYBILL_OVERRIDE`), settles the remaining balance via `create_unified_payment_atomic` using non-cash `COD_VIA_COURIER` (`cash_session_id = NULL`, ledger clearing account `1030`), stamps `courier_shipments.received_at` / `received_by` / `received_note` (+ `payout_date` if unbatched), sets `sales.status = 'COMPLETED'` / `delivery_status = 'COLLECTED'`, and writes `audit_logs` (`COD_RECIPIENT_RECEIVED`). Staff UI displays status **`RECEIVED`**.
4. **Atomic Not Received / Returned (`POST /api/sales/:id/cod-not-received`, `0043`):**
   - Calls `mark_cod_not_received_atomic(...)` to move open COD orders transactionally to `FAILED` (`failed_at` stamped) or `RETURNED` (optionally queuing unreturned quantities into `RETURN_PENDING` via `create_cod_pending_return_atomic`), plus `audit_logs` (`COD_NOT_RECEIVED`).

