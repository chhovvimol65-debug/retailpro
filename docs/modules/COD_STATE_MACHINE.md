# RetailPro — COD Delivery State Machine & Aging Policy

Last Updated: 2026-12-04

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
