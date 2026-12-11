# Finance Weekly COD Close Checklist / បញ្ជីត្រួតពិនិត្យបិទបញ្ជី COD ប្រចាំសប្តាហ៍

**Target Role / តួនាទី៖** Finance Officer / Manager / Admin (`cod.waybill.manage` + `cod.variance.approve` for variances)  
**Navigation / ទីតាំង៖** `Sales History & Cash` → `Courier Tracking` tab → `Import Payout / Close Account`

---

## Step 1: Pre-Close Attention Queue Review / ពិនិត្យជួរត្រូវការត្រួតពិនិត្យមុនបិទបញ្ជី
- [ ] Filter **Courier Tracking** by **`Needs Attention` (`ត្រូវការត្រួតពិនិត្យ`)**.
  - ត្រួតពិនិត្យករណីដែលនៅសល់ពីសប្តាហ៍មុន៖
    - **`AI_NEEDS_RESCAN` / `AI_DRAFT_PENDING`:** Rescan blurry waybill photo or verify AWB/invoice match and approve (`cod.variance.approve`).
    - **`UNLINKED_WAYBILL`:** Attach the shipment to its matching COD invoice (`sale_id IS NULL` shipments are blocked from payout settlement).
    - **`SALE_VOIDED`:** Confirm the invoice is voided and detach/close the orphaned shipment.
- [ ] Check **Stuck COD Orders (`> 7 days`)** under `Sales History` or `Reports Center` for any `IN_TRANSIT` / `FAILED` parcels overdue with the courier.

---

## Step 2: Import Courier Statement (Primary Path) / បញ្ចូលឯកសារទូទាត់ពីអ្នកដឹក (CSV/XLSX)
- [ ] Download the weekly payout `.xlsx` or `.csv` statement from the courier portal (J&T / VET) and verify the actual bank transfer received (ABA / Bank Transfer).
- [ ] Click **`Import Payout / Close`** → choose **`Excel / CSV Import`** (or **`Weekly Close`** for manual < 20/day reconciliation).
- [ ] Select **Courier**, **Payout Date**, **Payment Method** (`ABA_KHQR` / Bank Transfer), and upload the statement to run **`POST /api/shipments/import-payout/preview`**.
- [ ] Review preview buckets carefully:
  - **`MATCHED` / `VARIANCE_TOLERANCE`:** Ready for settlement within configured `tolerance_khr` (default `±100 KHR`).
  - **`VARIANCE_OUTSIDE_TOLERANCE`:** Listed separately — verify whether courier overcharged fee or short-paid COD; requires **`cod.variance.approve` + Variance Reason** to include in batch (`VARIANCE_FLAGGED` after settle).
  - **`UNMATCHED` / `DUPLICATE_IN_FILE` / `ALREADY_SETTLED` / `STANDALONE_NO_SALE` / `NEEDS_APPROVAL`:** Excluded automatically; verify why each row was excluded (missing waybill in RetailPro, duplicate row in courier file, or unapproved AI draft).

---

## Step 3: Execute Atomic Batch Settlement / បិទបញ្ជីទូទាត់ប្រាក់តែមួយដង
- [ ] Confirm total **Bank Transfer Received (`totalBankReceivedKhr`)** matches the net cash deposited into the company bank account.
- [ ] Enter optional batch reference / courier statement note and submit **`Close Account` / `Settle Batch`** (`POST /api/shipments/reconcile-batch`).
- [ ] Verify success confirmation and open the created batch row (`CourierPayoutBatchDetailModal`) to confirm:
  - Matched shipments moved to **Paid (`SETTLED`)** and linked COD invoices closed as **`COMPLETED` / `COLLECTED`**.
  - `courier_payout_batches.payment_ids` recorded receipts cleanly (never double-posted).

---

## Step 4: Resolve Flagged Variances & Disputes / ដោះស្រាយភាពខុសគ្នានៃទឹកប្រាក់
- [ ] For any shipment left in **`VARIANCE_FLAGGED`** or **`DISPUTED`**, open **`Resolve Variance`** (`CourierVarianceResolveModal`) — **requires `cod.variance.approve` and non-self-approver**:
  - **`RECEIVED_LATER`:** Courier transferred remaining shortage later → select bank/payment method + date to post recovery via `create_unified_payment_atomic` and close shipment as `SETTLED`.
  - **`WRITE_OFF`:** Approved shortage write-off → posts balanced journal **`DR 6030` (Shipping & Delivery Expense) / `CR 1100` (Accounts Receivable)** and clears invoice AR.
  - **`DISPUTE`:** Escalated with courier → keeps open AR balance and appends timestamped dispute note to `courier_variance_resolutions`.
- [ ] Never try to manually revert `VARIANCE_FLAGGED` / `DISPUTED` rows back to `UNRECONCILED` (blocked by API & DB trigger `trg_courier_shipments_settled_guard`).

---

## Step 5: Post-Close Audit & Admin Sanity Check / ផ្ទៀងផ្ទាត់ក្រោយបិទបញ្ជី
- [ ] Run **Reports → Profit & Loss** and **General Ledger** check to confirm Shipping Expense (`6030`) and COD receivable clearances match the bank statement.
- [ ] *(Admin weekly check)* Visit **System Admin → Reconciliation** (`GET /api/admin/courier-settlement-anomalies?staleDays=7`) and confirm zero unexplained legacy `SETTLED` rows without `payout_batch_id` and no forgotten `> 7d` open disputes.
- [ ] Export batch summary / XLSX if needed for monthly accounting archive.
