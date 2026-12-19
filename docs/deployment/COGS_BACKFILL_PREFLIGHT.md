# COGS Backfill Preflight & Ledger Consistency Runbook (Migration 0041 & 0042)

Last Updated: 2026-12-18

> **IMPORTANT LIVE DB STATUS NOTICE**
> - Migrations `0001`–`0040` are confirmed applied on the live database.
> - Migration `0041_sync_wac_from_opening_stock_and_backfill_cogs.sql` has **UNKNOWN** live status (may or may not have been executed).
> - Migration `0042_harden_apply_stock_movement_search_path.sql` sets `SET search_path = public, pg_temp` on `public.apply_stock_movement` (15-arg) and is safe whether or not `0041` is already applied.

---

## 1. How COGS Journals Are Posted at Sale Time

1. **POS Checkout (`confirm_pos_checkout` RPC):**
   - At checkout time, `confirm_pos_checkout` does **not** post `journal_entries` synchronously.
   - Instead, it snapshots unit cost onto `sale_items.cost_wac_usd_snapshot` (reading `product_variants.current_wac_usd`, plus `0041` falling back to `inventory_balances.wac_usd_snapshot` and self-healing `product_variants.current_wac_usd` if `= 0`).
2. **Financial & Gross Profit Reports (`src/modules/reports/routes.ts`, `src/modules/finance/routes-ledger.ts` `/profit-loss`, `src/lib/utils/analytics.ts`):**
   - Operational P&L / Gross Profit / Analytics compute historical COGS **directly** from `SUM(sale_items.quantity_pcs * sale_items.cost_wac_usd_snapshot)` minus returned cost `SUM(sales_return_items.quantity_pcs * sales_return_items.original_cost_wac_usd_snapshot)`.
3. **General Ledger Sync (`POST /api/ledger/sync-postings` in `src/modules/finance/routes-ledger.ts`):**
   - Reads `sale_items.cost_wac_usd_snapshot` and posts balanced journal lines:
     - `DR 5010` (Cost of Goods Sold)
     - `CR 1200` (Inventory Asset)
   - If a sale's `SALE:{saleId}` journal already exists without any `5010` line (`!entriesWithCogs5010.has(existingSaleEntryId)`), `sync-postings` creates a catch-up entry `SALE_COGS_BACKFILL:{saleId}` dated `sale.created_at`.

---

## 2. Why Reports and Ledger Can Diverge After Migration 0041 Backfill

If historical `sale_items` had `cost_wac_usd_snapshot = 0` when `0041` backfills them, **operational reports and the General Ledger (Account `5010` / `1200`) WILL DIVERGE** for four reasons:

1. **Unsynced Backfill Gap (Immediate):**
   - Immediately after `0041` updates `sale_items.cost_wac_usd_snapshot`, Gross Profit & Analytics Reports increase COGS immediately, while `journal_entries` stays at `$0` COGS for those sales until `POST /api/ledger/sync-postings` is executed.
2. **Mixed-Item Invoice Skip (`entriesWithCogs5010` Condition):**
   - On an invoice that had Item A (`cost > 0`) and Item B (`cost = 0`), the original `SALE:{saleId}` journal entry **already contains a `5010` line** for Item A. Because `sync-postings` checks `!entriesWithCogs5010.has(existingSaleEntryId)`, it **skips** emitting `SALE_COGS_BACKFILL:{saleId}` — leaving Item B's newly backfilled COGS reflected in Reports but permanently missing from the GL!
3. **Closed Accounting Periods (`financial_periods.status = 'CLOSED'`):**
   - `SALE_COGS_BACKFILL:{saleId}` uses `entry_date = sale.created_at::DATE`. If a historical sale falls inside a `CLOSED` financial period, `post_balanced_journal_entry` rejects the journal (`PERIOD_CLOSED`).
4. **Already-Voided Historical Sales / Mixed Returns:**
   - Void requests (`SALE_VOID:{voidRequestId}`) or returns (`SALES_RETURN:{returnId}`) that already posted cannot automatically update partial `5010` lines without an adjusting entry.

---

## 3. PENDING DECISION — Accounting Handling Options

Do **NOT** invent accounts or auto-post unapproved adjusting journals. Before or alongside executing `0041` in production, the **Owner / Accountant** must choose one option:

- **Option A — Keep Historical Backfill + Accountant Dated Adjusting Journal (Recommended if historical COGS reports are inaccurate):**
  1. Run the Read-Only COGS Consistency Diagnostic (`GET /api/admin/cogs-backfill-diagnostic` or the SQL query in Section 4 below) **before** applying `0041`.
  2. Apply `0041` + `0042` on staging (copy of production) first, then on production after backup.
  3. Run `POST /api/ledger/sync-postings` to emit `SALE_COGS_BACKFILL:{id}` entries in open periods where no `5010` line existed yet.
  4. Re-run `GET /api/admin/cogs-backfill-diagnostic` (or compare Total Reports COGS vs Trial Balance `5010`) to measure any remaining divergence (`MIXED_ITEM_SKIPPED_BY_SYNC` or `CLOSED_PERIOD`).
  5. Accountant manually posts **one single dated Manual Journal Entry** in the current open accounting period:
     `DR 5010 (Cost of Goods Sold)` / `CR 1200 (Inventory)` for the documented net remainder (with `Audit Note: 0041 COGS backfill reconciliation`).
- **Option B — Apply Corrected WAC Going Forward Only (Preserve Historical Statements):**
  - If prior months' financial statements/taxes are already filed and must NOT change retrospectively, run **only** functions `1` & `2` of `0041` (WAC sync on `apply_stock_movement` + balance fallback in `confirm_pos_checkout`) plus `0042`, and **skip** Section `3` historical `UPDATE` statements (`3a`–`3d`) on production (if `0041` has not yet been applied).

---

## 4. Read-Only COGS Consistency Diagnostic (API & SQL Query)

### Admin Endpoint (Read-Only, `settings.manage` permission)
```
GET /api/admin/cogs-backfill-diagnostic?page=1&pageSize=50
```
Returns:
- Per-item list (`sale_items` where `cost_wac_usd_snapshot = 0` on non-voided sales) with `wouldAssignUnitCostUsd`, `wouldAssignCogsUsd`, `hasSaleJournal`, `hasBackfillCogsJournal`, `postedLedgerCogsUsdForSale`, and `ledgerBackfillRisk` (`NEEDS_SYNC_POSTINGS`, `MIXED_ITEM_SKIPPED_BY_SYNC`, `CLOSED_PERIOD`, `NO_HISTORICAL_COST_FOUND`).
- Totals summary: `totalBackfilledCogsUsd`, `postedLedgerCogsForAffectedSalesUsd`, `netUnpostedLedgerGapUsd`, `mixedItemRiskSalesCount`, and `closedPeriodRiskSalesCount`.

### Equivalent Read-Only SQL Diagnostic Query (Run in SQL Editor BEFORE Running 0041)

```sql
WITH resolved_variants AS (
  SELECT
    v.id AS variant_id,
    CASE
      WHEN v.current_wac_usd > 0 THEN v.current_wac_usd
      ELSE COALESCE(
        (
          SELECT ROUND(vwh.wac_after_usd, 4)
          FROM public.variant_wac_history vwh
          WHERE vwh.variant_id = v.id AND vwh.wac_after_usd > 0
          ORDER BY vwh.created_at DESC LIMIT 1
        ),
        (
          SELECT ROUND(sm.unit_cost_usd_snapshot, 4)
          FROM public.stock_movements sm
          WHERE sm.variant_id = v.id
            AND sm.stock_condition = 'AVAILABLE'
            AND sm.movement_type IN (
              'OPENING_STOCK', 'PURCHASE_IN', 'ADJUSTMENT_IN',
              'COUNT_SURPLUS', 'REPAIR_RECOVER_IN', 'LOST_RECOVER_IN'
            )
            AND sm.unit_cost_usd_snapshot > 0
          ORDER BY sm.created_at DESC LIMIT 1
        ),
        (
          SELECT ROUND(ib.wac_usd_snapshot, 4)
          FROM public.inventory_balances ib
          WHERE ib.variant_id = v.id AND ib.stock_condition = 'AVAILABLE' AND ib.wac_usd_snapshot > 0
          ORDER BY ib.quantity_pcs DESC, ib.updated_at DESC LIMIT 1
        ),
        0
      )
    END AS resolved_variant_wac_usd
  FROM public.product_variants v
),
candidate_items AS (
  SELECT
    si.id AS sale_item_id,
    s.id AS sale_id,
    s.invoice_number,
    s.created_at AS sale_date,
    s.status AS sale_status,
    si.variant_id,
    si.sku_snapshot,
    si.quantity_pcs,
    COALESCE(
      (
        SELECT ROUND(vwh.wac_after_usd, 4)
        FROM public.variant_wac_history vwh
        WHERE vwh.variant_id = si.variant_id
          AND vwh.wac_after_usd > 0
          AND vwh.created_at <= s.created_at
        ORDER BY vwh.created_at DESC LIMIT 1
      ),
      (
        SELECT ROUND(sm.unit_cost_usd_snapshot, 4)
        FROM public.stock_movements sm
        WHERE sm.variant_id = si.variant_id
          AND sm.stock_condition = 'AVAILABLE'
          AND sm.movement_type IN ('OPENING_STOCK', 'PURCHASE_IN', 'ADJUSTMENT_IN', 'COUNT_SURPLUS')
          AND sm.unit_cost_usd_snapshot > 0
          AND sm.created_at <= s.created_at
        ORDER BY sm.created_at DESC LIMIT 1
      ),
      (
        SELECT ROUND(ib.wac_usd_snapshot, 4)
        FROM public.inventory_balances ib
        WHERE ib.variant_id = si.variant_id
          AND ib.location_id = si.location_id
          AND ib.stock_condition = 'AVAILABLE'
          AND ib.wac_usd_snapshot > 0
        LIMIT 1
      ),
      NULLIF(rv.resolved_variant_wac_usd, 0),
      0
    ) AS would_assign_unit_cost_usd
  FROM public.sale_items si
  JOIN public.sales s ON s.id = si.sale_id
  JOIN resolved_variants rv ON rv.variant_id = si.variant_id
  WHERE si.cost_wac_usd_snapshot = 0
    AND s.status <> 'VOIDED'
),
sale_cogs_journals AS (
  SELECT
    je.dedupe_key,
    REPLACE(REPLACE(je.dedupe_key, 'SALE_COGS_BACKFILL:', ''), 'SALE:', '')::UUID AS sale_id,
    COALESCE(SUM(jl.debit_usd - jl.credit_usd), 0) AS cogs_5010_usd
  FROM public.journal_entries je
  LEFT JOIN public.journal_lines jl
    ON jl.journal_entry_id = je.id AND jl.account_code = '5010'
  WHERE je.dedupe_key LIKE 'SALE:%'
     OR je.dedupe_key LIKE 'SALE_COGS_BACKFILL:%'
  GROUP BY je.dedupe_key
)
SELECT
  ci.sale_id,
  ci.invoice_number,
  ci.sale_date,
  ci.variant_id,
  ci.sku_snapshot,
  ci.quantity_pcs,
  ci.would_assign_unit_cost_usd,
  ROUND(ci.quantity_pcs * ci.would_assign_unit_cost_usd, 4) AS would_assign_cogs_usd,
  EXISTS (
    SELECT 1 FROM sale_cogs_journals scj WHERE scj.sale_id = ci.sale_id
  ) AS has_sale_journal,
  COALESCE((
    SELECT SUM(scj.cogs_5010_usd) FROM sale_cogs_journals scj WHERE scj.sale_id = ci.sale_id
  ), 0) AS posted_ledger_cogs_usd
FROM candidate_items ci
ORDER BY ci.sale_date DESC, ci.invoice_number;
```

---

## 5. Mandatory Preflight Checklist (Backup + Staging Verification)

1. **Take a Full Production Backup First:**
   - Verify Supabase PITR / manual pg_dump snapshot exists immediately prior to any migration.
   - Optionally snapshot the 4 affected columns before running `0041`:
     - `product_variants (id, current_wac_usd)`
     - `inventory_balances (id, wac_usd_snapshot)`
     - `sale_items (id, cost_wac_usd_snapshot)`
     - `sales_return_items (id, original_cost_wac_usd_snapshot)`
2. **Test on a Staging Clone of Production Data:**
   - Restore the production backup into a staging database.
   - Record **Before** values for a chosen reporting window (e.g., current month & previous closed month):
     - Reports (`GET /api/reports/profit-and-loss` & `GET /api/finance/profit-loss`): `historicalSalesCogsUsd`, `grossProfitUsd`.
     - Ledger (`Trial Balance` / `journal_lines` where `account_code = '5010'` and `'1200'`).
     - Run `GET /api/admin/cogs-backfill-diagnostic` and save JSON/CSV output.
   - Apply `0041` + `0042` on staging.
   - Record **After** values for the exact same reporting window:
     - Confirm only `cost = 0` rows changed (`sale_items`, `inventory_balances`, `product_variants`, `sales_return_items`).
     - Measure Reports COGS delta vs `diagnostic.summary.totalBackfilledCogsUsd`.
     - Execute `POST /api/ledger/sync-postings` (if Option A selected) and confirm how much posted cleanly vs remained in `MIXED_ITEM_SKIPPED_BY_SYNC` / `CLOSED_PERIOD`.
3. **Production Execution:**
   - Only proceed after Accountant/Owner approves Option A vs Option B (`PENDING DECISION`).
   - Run `0041` (if not yet applied) followed by `0042` (`SET search_path = public, pg_temp`).

---

## 6. Rollback Note

### What Migration 0041 Modifies
- **Functions replaced:** `public.apply_stock_movement` (15-arg) and `public.confirm_pos_checkout` (26-arg).
  - Rollback: Restore the prior `0002` (`apply_stock_movement`) and `0039` (`confirm_pos_checkout`) function definitions.
- **Data updated (`cost = 0` rows only):**
  1. `product_variants.current_wac_usd` (only rows where `current_wac_usd = 0`)
  2. `inventory_balances.wac_usd_snapshot` (only `AVAILABLE` rows where `wac_usd_snapshot = 0`)
  3. `sale_items.cost_wac_usd_snapshot` (only rows where `cost_wac_usd_snapshot = 0`)
  4. `sales_return_items.original_cost_wac_usd_snapshot` (only rows where `original_cost_wac_usd_snapshot = 0`)
- **How to Restore from Backup:**
  - Because `0041` does not retain the old `0` marker per row once updated, **full restoration requires either Supabase PITR rollback to the pre-0041 timestamp OR restoring the 4 columns from your pre-0041 backup snapshot (`pg_restore` / staging table restore)**.
  - If `POST /api/ledger/sync-postings` already posted `SALE_COGS_BACKFILL:{id}` entries, do not delete immutable `journal_entries`; restore the database snapshot via PITR so Ledger and `sale_items` stay consistent.

### What Migration 0042 Modifies
- Metadata-only `ALTER FUNCTION public.apply_stock_movement(...) SET search_path = public, pg_temp;` — reversible via `SET search_path = public;` if ever needed (not recommended; `pg_temp` hardening is strictly safer).
