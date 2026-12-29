import type { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { fromUnits4, toUnits4 } from '@/src/lib/utils/currency';
import { computeUnifiedProfitAndLoss } from '@/src/lib/utils/pnl-service';
import {
  type BooksIntegrityResult,
  evaluateBooksIntegrity,
  evaluateJournalReconciliation,
  type PendingSyncSummary,
} from '@/src/lib/utils/reconciliation';

type AdminSupabaseClient = ReturnType<typeof createServerAdminSupabaseClient>;

function extractRel<T extends Record<string, unknown>>(val: unknown): T | null {
  const obj = Array.isArray(val) ? val[0] : val;
  return obj && typeof obj === 'object' ? (obj as T) : null;
}

export async function computeBooksIntegrityReport(
  adminClient: AdminSupabaseClient,
): Promise<{
  booksIntegrity: BooksIntegrityResult;
  rawJournalEntriesCount: number;
}> {
  const [
    journalEntries,
    journalLines,
    ledgerAccounts,
    invBalances,
    sales,
    customers,
    rawSalesReturns,
    voidReqs,
    receipts,
    receiptItems,
    purchaseReturns,
    costAdjs,
    shipments,
    addCharges,
    stockAdjs,
    stockAdjItems,
    damagedLost,
    lostRecoveries,
    paymentAllocations,
    paymentTenders,
    unifiedPnl,
  ] = await Promise.all([
    fetchAllPaginated((from, to) =>
      adminClient
        .from('journal_entries')
        .select('id, entry_number, source_type, dedupe_key')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('journal_lines')
        .select('journal_entry_id, account_code, debit_usd, credit_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('ledger_accounts')
        .select('code, account_type')
        .order('code', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('inventory_balances')
        .select('stock_condition, quantity_pcs, wac_usd_snapshot')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('sales')
        .select('id, invoice_number, customer_id, status, total_usd, paid_usd, outstanding_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('customers')
        .select('id, outstanding_balance_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('sales_returns')
        .select('id, inspection_status')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('sale_void_requests')
        .select('id, status')
        .eq('status', 'APPROVED')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('purchase_receipts')
        .select('id, status, purchase_orders(supplier_id)')
        .eq('status', 'CONFIRMED')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('purchase_receipt_items')
        .select('id, receipt_id, received_qty_pcs, received_unit_cost_usd, allocated_shipping_usd, allocated_additional_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('purchase_returns')
        .select('id, receipt_id, total_payable_reduction_usd, total_refund_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('post_receipt_cost_adjustments')
        .select('id, receipt_item_id, status, remaining_inventory_impact_usd, sold_cogs_impact_usd')
        .eq('status', 'APPROVED')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('purchase_shipments')
        .select('id, delivery_status, shop_share_usd, allocated_to_receipts_usd, paid_usd')
        .neq('delivery_status', 'CANCELLED')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('purchase_additional_charges')
        .select('id, include_in_inventory_cost, amount_usd')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('stock_adjustments')
        .select('id, status')
        .eq('status', 'APPROVED')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('stock_adjustment_items')
        .select('id, adjustment_id, quantity_delta_pcs, unit_cost_usd_snapshot, line_total_usd, financial_treatment')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('damaged_lost_records')
        .select('id, quantity_pcs, unit_cost_usd_snapshot')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('lost_stock_recoveries')
        .select('id, status, quantity_pcs, restored_cost_usd_snapshot')
        .eq('status', 'APPROVED')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('payment_allocations')
        .select('payment_id, sale_id, purchase_receipt_id, allocated_usd, is_reversed, payments(status, payment_direction)')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllPaginated((from, to) =>
      adminClient
        .from('payment_tenders')
        .select('payment_id, payment_method_code, amount_usd, payment_methods(code), payments(status, payment_direction)')
        .order('id', { ascending: true })
        .range(from, to),
    ),
    computeUnifiedProfitAndLoss({ adminClient }),
  ]);

  // 1. Journal lines grouped by entry and summed by account_code
  const linesByEntryId = new Map<string, Array<{ debitUsd: number; creditUsd: number }>>();
  const netDebitUnitsByAcct = new Map<string, number>();

  for (const jl of journalLines as Array<{
    journal_entry_id?: string | null;
    account_code?: string | null;
    debit_usd?: number | null;
    credit_usd?: number | null;
  }>) {
    const eid = String(jl.journal_entry_id ?? '');
    const debit = Number(jl.debit_usd ?? 0);
    const credit = Number(jl.credit_usd ?? 0);
    if (eid) {
      const list = linesByEntryId.get(eid) ?? [];
      list.push({ debitUsd: debit, creditUsd: credit });
      linesByEntryId.set(eid, list);
    }
    const acct = String(jl.account_code ?? '');
    if (acct) {
      const deltaUnits = toUnits4(debit) - toUnits4(credit);
      netDebitUnitsByAcct.set(acct, (netDebitUnitsByAcct.get(acct) ?? 0) + deltaUnits);
    }
  }

  const journal = evaluateJournalReconciliation(
    (
      journalEntries as Array<{
        id: string;
        entry_number: string;
      }>
    ).map((je) => ({
      id: String(je.id),
      entryNumber: String(je.entry_number),
      status: 'POSTED',
      lines: linesByEntryId.get(String(je.id)) ?? [],
    })),
  );

  const accountTypeByCode = new Map<string, string>();
  for (const acc of ledgerAccounts as Array<{ code?: string; account_type?: string }>) {
    if (acc.code && acc.account_type) {
      accountTypeByCode.set(acc.code, acc.account_type);
    }
  }

  const netDebit = (code: string) => fromUnits4(netDebitUnitsByAcct.get(code) ?? 0);
  const netCredit = (code: string) => fromUnits4(-(netDebitUnitsByAcct.get(code) ?? 0));

  const glInventory1200Usd = netDebit('1200');
  const glAr1100Usd = netDebit('1100');
  const glAp2010Usd = netCredit('2010');
  const glShippingPayable2020Usd = netCredit('2020');
  const glCodClearing1030Usd = netDebit('1030');
  const glRevenueNetUsd = fromUnits4(
    -(netDebitUnitsByAcct.get('4010') ?? 0) - (netDebitUnitsByAcct.get('4020') ?? 0),
  );

  let glNetProfitUnits = 0;
  for (const [acctCode, netDrUnits] of netDebitUnitsByAcct.entries()) {
    const type = accountTypeByCode.get(acctCode);
    const isPnl =
      type === 'REVENUE' ||
      type === 'COGS' ||
      type === 'EXPENSE' ||
      acctCode.startsWith('4') ||
      acctCode.startsWith('5') ||
      acctCode.startsWith('6');
    if (isPnl) {
      // Credit balances (revenue) increase net profit; debit balances (COGS/expense) reduce it.
      glNetProfitUnits -= netDrUnits;
    }
  }
  const glNetProfitUsd = fromUnits4(glNetProfitUnits);

  // 2. Operational Inventory Valuation
  let availInvUnits = 0;
  let dmgInvUnits = 0;
  let lostInvUnits = 0;
  for (const b of invBalances as Array<{
    stock_condition?: string;
    quantity_pcs?: number | null;
    wac_usd_snapshot?: number | null;
  }>) {
    const valUnits = Math.round(
      Number(b.quantity_pcs ?? 0) * toUnits4(Number(b.wac_usd_snapshot ?? 0)),
    );
    if (b.stock_condition === 'AVAILABLE') availInvUnits += valUnits;
    else if (b.stock_condition === 'DAMAGED') dmgInvUnits += valUnits;
    else if (b.stock_condition === 'LOST') lostInvUnits += valUnits;
  }

  // 3 & 4. Open Sales AR & Customer Subledger
  let openSalesArUnits = 0;
  let registeredOpenSalesArUnits = 0;
  let walkInOpenCodUnits = 0;
  const voidedSaleIds = new Set<string>();
  for (const s of sales as Array<{
    id: string;
    customer_id?: string | null;
    status?: string | null;
    outstanding_usd?: number | null;
  }>) {
    if (s.status === 'VOIDED') {
      voidedSaleIds.add(String(s.id));
      continue;
    }
    const outUnits = toUnits4(Number(s.outstanding_usd ?? 0));
    openSalesArUnits += outUnits;
    if (s.customer_id) {
      registeredOpenSalesArUnits += outUnits;
    } else {
      walkInOpenCodUnits += outUnits;
    }
  }

  const customerSubledgerUnits = (
    customers as Array<{ outstanding_balance_usd?: number | null }>
  ).reduce((sum, c) => sum + toUnits4(Number(c.outstanding_balance_usd ?? 0)), 0);

  // 5. Accounts Payable (receipt goods + approved post-receipt cost adjustments - purchase returns - posted payments)
  const receiptIdByItemId = new Map<string, string>();
  const receiptGoodsUnits = new Map<string, number>();
  for (const ri of receiptItems as Array<{
    id: string;
    receipt_id: string;
    received_qty_pcs?: number | null;
    received_unit_cost_usd?: number | null;
  }>) {
    receiptIdByItemId.set(String(ri.id), String(ri.receipt_id));
    const amtUnits = Math.round(
      Number(ri.received_qty_pcs ?? 0) * toUnits4(Number(ri.received_unit_cost_usd ?? 0)),
    );
    receiptGoodsUnits.set(
      String(ri.receipt_id),
      (receiptGoodsUnits.get(String(ri.receipt_id)) ?? 0) + amtUnits,
    );
  }

  const receiptCostAdjUnits = new Map<string, number>();
  for (const ca of costAdjs as Array<{
    receipt_item_id: string;
    remaining_inventory_impact_usd?: number | null;
    sold_cogs_impact_usd?: number | null;
  }>) {
    const rid = receiptIdByItemId.get(String(ca.receipt_item_id));
    if (!rid) continue;
    const deltaUnits =
      toUnits4(Number(ca.remaining_inventory_impact_usd ?? 0)) +
      toUnits4(Number(ca.sold_cogs_impact_usd ?? 0));
    receiptCostAdjUnits.set(rid, (receiptCostAdjUnits.get(rid) ?? 0) + deltaUnits);
  }

  const receiptReturnUnits = new Map<string, number>();
  for (const pr of purchaseReturns as Array<{
    receipt_id?: string | null;
    total_payable_reduction_usd?: number | null;
  }>) {
    if (!pr.receipt_id) continue;
    const rid = String(pr.receipt_id);
    receiptReturnUnits.set(
      rid,
      (receiptReturnUnits.get(rid) ?? 0) + toUnits4(Number(pr.total_payable_reduction_usd ?? 0)),
    );
  }

  const receiptPaidUnits = new Map<string, number>();
  const allocsByPaymentId = new Map<string, Array<{ saleId: string | null; allocatedUnits: number }>>();
  for (const pa of paymentAllocations as Array<{
    payment_id?: string | null;
    sale_id?: string | null;
    purchase_receipt_id?: string | null;
    allocated_usd?: number | null;
    is_reversed?: boolean | null;
    payments?: unknown;
  }>) {
    const payRel = extractRel<{ status?: string; payment_direction?: string }>(pa.payments);
    const isPosted = (payRel?.status ?? 'POSTED') === 'POSTED' && !pa.is_reversed;
    if (!isPosted) continue;

    const allocUnits = toUnits4(Number(pa.allocated_usd ?? 0));
    if (pa.purchase_receipt_id) {
      const rid = String(pa.purchase_receipt_id);
      receiptPaidUnits.set(rid, (receiptPaidUnits.get(rid) ?? 0) + allocUnits);
    }
    if (pa.payment_id && pa.sale_id) {
      const pid = String(pa.payment_id);
      const list = allocsByPaymentId.get(pid) ?? [];
      list.push({ saleId: String(pa.sale_id), allocatedUnits: allocUnits });
      allocsByPaymentId.set(pid, list);
    }
  }

  let operationalApUnits = 0;
  for (const rec of receipts as Array<{ id: string }>) {
    const rid = String(rec.id);
    const totalUnits =
      (receiptGoodsUnits.get(rid) ?? 0) +
      (receiptCostAdjUnits.get(rid) ?? 0) -
      (receiptReturnUnits.get(rid) ?? 0) -
      (receiptPaidUnits.get(rid) ?? 0);
    operationalApUnits += Math.max(0, totalUnits);
  }

  // 6. Shipping Payable
  let operationalShippingPayableUnits = 0;
  for (const shp of shipments as Array<{
    shop_share_usd?: number | null;
    paid_usd?: number | null;
  }>) {
    const remUnits = toUnits4(Number(shp.shop_share_usd ?? 0)) - toUnits4(Number(shp.paid_usd ?? 0));
    operationalShippingPayableUnits += Math.max(0, remUnits);
  }

  // 7. Courier COD Clearing (1030): POSTED inbound COD_VIA_COURIER tenders minus voided sale reversals
  const codTenderUnitsByPayment = new Map<string, number>();
  const totalTenderUnitsByPayment = new Map<string, number>();
  for (const pt of paymentTenders as Array<{
    payment_id?: string | null;
    payment_method_code?: string | null;
    amount_usd?: number | null;
    payment_methods?: unknown;
    payments?: unknown;
  }>) {
    const payRel = extractRel<{ status?: string; payment_direction?: string }>(pt.payments);
    if (payRel?.status !== 'POSTED' || payRel?.payment_direction !== 'INBOUND') continue;
    const pid = String(pt.payment_id ?? '');
    if (!pid) continue;
    const amtUnits = Math.max(0, toUnits4(Number(pt.amount_usd ?? 0)));
    totalTenderUnitsByPayment.set(pid, (totalTenderUnitsByPayment.get(pid) ?? 0) + amtUnits);
    const methRel = extractRel<{ code?: string }>(pt.payment_methods);
    const methodCode = pt.payment_method_code ?? methRel?.code ?? '';
    if (methodCode === 'COD_VIA_COURIER') {
      codTenderUnitsByPayment.set(pid, (codTenderUnitsByPayment.get(pid) ?? 0) + amtUnits);
    }
  }

  let operationalCodClearingUnits = 0;
  for (const [pid, codUnits] of codTenderUnitsByPayment.entries()) {
    const totalUnits = totalTenderUnitsByPayment.get(pid) ?? codUnits;
    const allocs = allocsByPaymentId.get(pid) ?? [];
    if (allocs.length === 0 || totalUnits <= 0) {
      operationalCodClearingUnits += codUnits;
      continue;
    }
    let activeShareUnits = 0;
    let totalAllocUnits = 0;
    for (const al of allocs) {
      totalAllocUnits += al.allocatedUnits;
      if (!al.saleId || !voidedSaleIds.has(al.saleId)) {
        activeShareUnits += al.allocatedUnits;
      }
    }
    if (totalAllocUnits <= 0) {
      operationalCodClearingUnits += codUnits;
    } else {
      operationalCodClearingUnits += Math.round((codUnits * activeShareUnits) / totalAllocUnits);
    }
  }

  // Pending Ledger Sync breakdown
  const postedDedupeKeys = new Set(
    (journalEntries as Array<{ dedupe_key?: string | null }>)
      .map((je) => je.dedupe_key)
      .filter((k): k is string => typeof k === 'string' && k.length > 0),
  );
  const bySourceType: Record<string, number> = {};
  const addPending = (sourceType: string) => {
    bySourceType[sourceType] = (bySourceType[sourceType] ?? 0) + 1;
  };

  for (const s of sales as Array<{ id: string; total_usd?: number | null }>) {
    if (Number(s.total_usd ?? 0) > 0 && !postedDedupeKeys.has(`SALE:${s.id}`)) {
      addPending('SALE');
    }
  }
  for (const sr of rawSalesReturns as Array<{ id: string; inspection_status?: string | null }>) {
    if (sr.inspection_status === 'PENDING_INSPECTION') continue;
    if (!postedDedupeKeys.has(`SALES_RETURN:${sr.id}`)) {
      addPending('SALES_RETURN');
    }
  }
  for (const vr of voidReqs as Array<{ id: string }>) {
    if (!postedDedupeKeys.has(`SALE_VOID:${vr.id}`)) {
      addPending('SALE_VOID');
    }
  }
  for (const rec of receipts as Array<{ id: string }>) {
    if ((receiptGoodsUnits.get(rec.id) ?? 0) > 0 && !postedDedupeKeys.has(`PURCHASE_RECEIPT:${rec.id}`)) {
      addPending('PURCHASE_RECEIPT');
    }
  }
  for (const pr of purchaseReturns as Array<{ id: string }>) {
    if (!postedDedupeKeys.has(`PURCHASE_RETURN:${pr.id}`)) {
      addPending('PURCHASE_RETURN');
    }
  }
  for (const shp of shipments as Array<{
    id: string;
    shop_share_usd?: number | null;
    allocated_to_receipts_usd?: number | null;
  }>) {
    const unallocUnits = Math.max(
      0,
      toUnits4(Number(shp.shop_share_usd ?? 0)) -
        toUnits4(Number(shp.allocated_to_receipts_usd ?? 0)),
    );
    if (unallocUnits > 10 && !postedDedupeKeys.has(`SHIPPING_COST:${shp.id}`)) {
      addPending('SHIPPING_COST');
    }
  }
  for (const chg of addCharges as Array<{
    id: string;
    include_in_inventory_cost?: boolean | null;
    amount_usd?: number | null;
  }>) {
    if (
      !chg.include_in_inventory_cost &&
      Number(chg.amount_usd ?? 0) > 0 &&
      !postedDedupeKeys.has(`ADDITIONAL_CHARGE:${chg.id}`)
    ) {
      addPending('ADDITIONAL_CHARGE');
    }
  }
  for (const ca of costAdjs as Array<{
    id: string;
    remaining_inventory_impact_usd?: number | null;
    sold_cogs_impact_usd?: number | null;
  }>) {
    const hasImpact =
      toUnits4(Number(ca.remaining_inventory_impact_usd ?? 0)) !== 0 ||
      toUnits4(Number(ca.sold_cogs_impact_usd ?? 0)) !== 0;
    if (hasImpact && !postedDedupeKeys.has(`COST_ADJUSTMENT:${ca.id}`)) {
      addPending('COST_ADJUSTMENT');
    }
  }
  const adjIdsWithFinancialLines = new Set<string>();
  for (const sai of stockAdjItems as Array<{
    adjustment_id: string;
    financial_treatment?: string | null;
    quantity_delta_pcs?: number | null;
    unit_cost_usd_snapshot?: number | null;
    line_total_usd?: number | null;
  }>) {
    if (sai.financial_treatment === 'NO_FINANCIAL_POSTING') continue;
    const rawUnits =
      sai.line_total_usd !== null && sai.line_total_usd !== undefined
        ? toUnits4(Number(sai.line_total_usd))
        : Math.round(
            Number(sai.quantity_delta_pcs ?? 0) * toUnits4(Number(sai.unit_cost_usd_snapshot ?? 0)),
          );
    if (Math.abs(rawUnits) > 0) {
      adjIdsWithFinancialLines.add(String(sai.adjustment_id));
    }
  }
  for (const adj of stockAdjs as Array<{ id: string }>) {
    if (adjIdsWithFinancialLines.has(adj.id) && !postedDedupeKeys.has(`STOCK_ADJUSTMENT:${adj.id}`)) {
      addPending('STOCK_ADJUSTMENT');
    }
  }
  for (const dl of damagedLost as Array<{
    id: string;
    quantity_pcs?: number | null;
    unit_cost_usd_snapshot?: number | null;
  }>) {
    const amtUnits = Math.round(
      Number(dl.quantity_pcs ?? 0) * toUnits4(Number(dl.unit_cost_usd_snapshot ?? 0)),
    );
    if (amtUnits > 0 && !postedDedupeKeys.has(`DAMAGED_LOST:${dl.id}`)) {
      addPending('DAMAGED_LOST');
    }
  }
  for (const lr of lostRecoveries as Array<{
    id: string;
    quantity_pcs?: number | null;
    restored_cost_usd_snapshot?: number | null;
  }>) {
    const amtUnits = Math.round(
      Number(lr.quantity_pcs ?? 0) * toUnits4(Number(lr.restored_cost_usd_snapshot ?? 0)),
    );
    if (amtUnits > 0 && !postedDedupeKeys.has(`LOST_RECOVERY:${lr.id}`)) {
      addPending('LOST_RECOVERY');
    }
  }

  const totalPendingCount = Object.values(bySourceType).reduce((sum, n) => sum + n, 0);
  const pendingSync: PendingSyncSummary = {
    totalPendingCount,
    bySourceType,
  };

  const booksIntegrity = evaluateBooksIntegrity({
    journal,
    glInventory1200Usd,
    operationalInventoryAvailableUsd: fromUnits4(availInvUnits),
    operationalInventoryDamagedUsd: fromUnits4(dmgInvUnits),
    operationalInventoryLostUsd: fromUnits4(lostInvUnits),
    glAr1100Usd,
    openSalesArUsd: fromUnits4(openSalesArUnits),
    registeredOpenSalesArUsd: fromUnits4(registeredOpenSalesArUnits),
    walkInOpenCodUsd: fromUnits4(walkInOpenCodUnits),
    customerSubledgerTotalUsd: fromUnits4(customerSubledgerUnits),
    glAp2010Usd,
    operationalApUsd: fromUnits4(operationalApUnits),
    glShippingPayable2020Usd,
    operationalShippingPayableUsd: fromUnits4(operationalShippingPayableUnits),
    glCodClearing1030Usd,
    operationalCodClearingUsd: fromUnits4(operationalCodClearingUnits),
    glRevenueNetUsd,
    ssotNetRevenueUsd: unifiedPnl.pnl.netRevenueUsd,
    glNetProfitUsd,
    ssotNetProfitUsd: unifiedPnl.pnl.netProfitUsd,
    pendingSync,
  });

  return {
    booksIntegrity,
    rawJournalEntriesCount: journalEntries.length,
  };
}
