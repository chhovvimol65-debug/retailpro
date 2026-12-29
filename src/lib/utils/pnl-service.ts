import type { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  fetchAllPaginated,
  fetchInChunks,
  normalizePhnomPenhDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';
import type { PnlAnalyticsRawInput } from '@/src/lib/utils/analytics';
import { computeProfitAndLoss, type ProfitLossSummary } from '@/src/lib/utils/finance';

type AdminSupabaseClient = ReturnType<typeof createServerAdminSupabaseClient>;

const CORE_PNL_GL_ACCOUNTS = [
  '4010',
  '4020',
  '5010',
  '5020',
  '6010',
  '6020',
  '6030',
  '6040',
  '6050',
  '6060',
  '6070',
  '6080',
  '6090',
  '6100',
  '6110',
  '6120',
  '6130',
  '6140',
  '6150',
  '6160',
  '6170',
  '6180',
  '6190',
];

function extractJournalEntryMeta(rel: unknown): { entryDate: string; sourceType: string | null } {
  const obj = Array.isArray(rel) ? rel[0] : rel;
  if (obj && typeof obj === 'object') {
    const rec = obj as { entry_date?: unknown; source_type?: unknown };
    return {
      entryDate: typeof rec.entry_date === 'string' ? rec.entry_date : '',
      sourceType: typeof rec.source_type === 'string' ? rec.source_type : null,
    };
  }
  return { entryDate: '', sourceType: null };
}

export interface UnifiedPnlResult {
  pnl: ProfitLossSummary;
  grossSalesKhr: number;
  writeoffAccountCode: string;
  pnlRaw: PnlAnalyticsRawInput;
}

export async function resolveCourierWriteoffAccountCode(
  adminClient: AdminSupabaseClient,
): Promise<string> {
  try {
    const { data } = await adminClient
      .from('system_settings')
      .select('courier_variance_writeoff_account_code')
      .eq('id', 1)
      .maybeSingle();
    const raw = (data as { courier_variance_writeoff_account_code?: string | null } | null)
      ?.courier_variance_writeoff_account_code;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : '6030';
  } catch {
    return '6030';
  }
}

/**
 * Single Source of Truth (SSOT) Profit & Loss computation across:
 * - GET /api/reports/profit-loss
 * - GET /api/finance/profit-loss
 * - GET /api/finance/profit-loss/analytics
 * - Books Integrity Check #9 (P&L Net Profit vs GL 4xxx - 5xxx - 6xxx)
 *
 * Guarantees:
 * - Asia/Phnom_Penh (UTC+7) business-day bounds
 * - Excludes VOIDED sales and PENDING_INSPECTION sales returns
 * - Includes 5020 (PURCHASE_RETURN / MANUAL_ADJUSTMENT), 6190 (ADDITIONAL_CHARGE / MANUAL_ADJUSTMENT),
 *   and MANUAL_ADJUSTMENT journal lines on 4xxx/5xxx/6xxx without double-counting EXPENSE/COST_ADJUSTMENT
 * - Preserves negative credits on 6010/6020/6030 (recoveries, stock surpluses, shipping reclasses)
 */
export async function computeUnifiedProfitAndLoss(params: {
  adminClient: AdminSupabaseClient;
  from?: string | null;
  to?: string | null;
  writeoffAccountCode?: string;
}): Promise<UnifiedPnlResult> {
  const { adminClient } = params;
  const { fromDate, toDate, fromIsoStart, toIsoEnd } = normalizePhnomPenhDateRangeFilter(
    params.from,
    params.to,
  );

  const writeoffAccountCode =
    params.writeoffAccountCode ?? (await resolveCourierWriteoffAccountCode(adminClient));

  const queryAccountCodes = Array.from(
    new Set(
      writeoffAccountCode && !CORE_PNL_GL_ACCOUNTS.includes(writeoffAccountCode)
        ? [...CORE_PNL_GL_ACCOUNTS, writeoffAccountCode]
        : CORE_PNL_GL_ACCOUNTS,
    ),
  );

  const [
    rawActiveSales,
    rawActiveReturns,
    activeAdjs,
    approvedExpenses,
    journalLines,
  ] = await Promise.all([
    fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('sales')
        .select('id, status, total_usd, total_khr, currency_code, created_at')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (typeof (q as { neq?: unknown }).neq === 'function') {
        q = q.neq('status', 'VOIDED');
      }
      if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('sales_returns')
        .select('id, inspection_status, total_refund_usd, total_debt_reduction_usd, created_at')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (fromIsoStart) q = q.gte('created_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('created_at', toIsoEnd);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('post_receipt_cost_adjustments')
        .select('id, remaining_inventory_impact_usd, sold_cogs_impact_usd, status, approved_at')
        .eq('status', 'APPROVED')
        .order('approved_at', { ascending: true })
        .order('id', { ascending: true });
      if (fromIsoStart) q = q.gte('approved_at', fromIsoStart);
      if (toIsoEnd) q = q.lte('approved_at', toIsoEnd);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('expenses')
        .select('id, amount_usd, status, expense_date')
        .in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID'])
        .order('expense_date', { ascending: true })
        .order('id', { ascending: true });
      if (fromDate) q = q.gte('expense_date', fromDate);
      if (toDate) q = q.lte('expense_date', toDate);
      return q.range(from, to);
    }),
    fetchAllPaginated((from, to) => {
      let q = adminClient
        .from('journal_lines')
        .select('id, account_code, debit_usd, credit_usd, journal_entries!inner(entry_date, source_type)')
        .in('account_code', queryAccountCodes)
        .order('id', { ascending: true });
      if (fromDate) q = q.gte('journal_entries.entry_date', fromDate);
      if (toDate) q = q.lte('journal_entries.entry_date', toDate);
      return q.range(from, to);
    }),
  ]);

  const activeSales = rawActiveSales.filter((s) => s.status !== 'VOIDED');
  const activeReturns = rawActiveReturns.filter(
    (sr) => (sr as { inspection_status?: string | null }).inspection_status !== 'PENDING_INSPECTION',
  );

  const [saleItems, salesReturnItems] = await Promise.all([
    fetchInChunks(
      activeSales.map((s) => s.id),
      (ids) =>
        adminClient
          .from('sale_items')
          .select('sale_id, quantity_pcs, cost_wac_usd_snapshot')
          .in('sale_id', ids),
    ),
    fetchInChunks(
      activeReturns.map((sr) => sr.id),
      (ids) =>
        adminClient
          .from('sales_return_items')
          .select('sales_return_id, quantity_pcs, original_cost_wac_usd_snapshot')
          .in('sales_return_id', ids),
    ),
  ]);

  const grossSalesUsd = activeSales.reduce((sum, s) => sum + Number(s.total_usd ?? 0), 0);
  const grossSalesKhr = activeSales
    .filter((s) => s.currency_code === 'KHR')
    .reduce((sum, s) => sum + Number(s.total_khr ?? 0), 0);

  const historicalSalesCogsUsd = saleItems.reduce(
    (sum, it) => sum + Number(it.quantity_pcs ?? 0) * Number(it.cost_wac_usd_snapshot ?? 0),
    0,
  );

  const salesReturnsUsd = activeReturns.reduce(
    (sum, sr) => sum + Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0),
    0,
  );
  const salesReturnCostRestoredUsd = salesReturnItems.reduce(
    (sum, sri) =>
      sum + Number(sri.quantity_pcs ?? 0) * Number(sri.original_cost_wac_usd_snapshot ?? 0),
    0,
  );

  const postReceiptSoldCogsAdjustmentUsd = activeAdjs.reduce(
    (sum, ca) => sum + Number(ca.sold_cogs_impact_usd ?? 0),
    0,
  );
  const postReceiptRemainingInventoryAdjustmentUsd = activeAdjs.reduce(
    (sum, ca) => sum + Number(ca.remaining_inventory_impact_usd ?? 0),
    0,
  );

  const operatingExpensesUsd = approvedExpenses.reduce(
    (sum, ex) => sum + Number(ex.amount_usd ?? 0),
    0,
  );

  let manualRevenueAdjustmentUsd = 0;
  let otherCogsAdjustmentUsd = 0;
  let inventoryLossExpenseUsd = 0;
  let shippingExpenseUsd = 0;
  let additionalExpensesUsd = 0;
  const journalExpenseLines: PnlAnalyticsRawInput['journalExpenseLines'] = [];

  for (const jl of journalLines) {
    const accountCode = String(jl.account_code ?? '');
    const meta = extractJournalEntryMeta((jl as { journal_entries?: unknown }).journal_entries);
    const netDebit = Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
    const isCustomWriteoff =
      writeoffAccountCode !== '6030' &&
      !CORE_PNL_GL_ACCOUNTS.includes(writeoffAccountCode) &&
      accountCode === writeoffAccountCode &&
      meta.sourceType === 'SHIPPING_COST';

    if (isCustomWriteoff || accountCode === '6030') {
      shippingExpenseUsd += netDebit;
      journalExpenseLines.push({
        account_code: accountCode,
        debit_usd: jl.debit_usd as number | null,
        credit_usd: jl.credit_usd as number | null,
        entry_date: meta.entryDate,
        source_type: meta.sourceType,
        is_writeoff_extra: isCustomWriteoff,
      });
    } else if (accountCode === '6010' || accountCode === '6020') {
      inventoryLossExpenseUsd += netDebit;
      journalExpenseLines.push({
        account_code: accountCode,
        debit_usd: jl.debit_usd as number | null,
        credit_usd: jl.credit_usd as number | null,
        entry_date: meta.entryDate,
        source_type: meta.sourceType,
      });
    } else if (accountCode === '5020') {
      if (
        !meta.sourceType ||
        meta.sourceType === 'PURCHASE_RETURN' ||
        meta.sourceType === 'MANUAL_ADJUSTMENT'
      ) {
        otherCogsAdjustmentUsd += netDebit;
        journalExpenseLines.push({
          account_code: accountCode,
          debit_usd: jl.debit_usd as number | null,
          credit_usd: jl.credit_usd as number | null,
          entry_date: meta.entryDate,
          source_type: meta.sourceType,
        });
      }
    } else if (accountCode === '5010') {
      if (meta.sourceType === 'MANUAL_ADJUSTMENT') {
        otherCogsAdjustmentUsd += netDebit;
        journalExpenseLines.push({
          account_code: accountCode,
          debit_usd: jl.debit_usd as number | null,
          credit_usd: jl.credit_usd as number | null,
          entry_date: meta.entryDate,
          source_type: meta.sourceType,
        });
      }
    } else if (accountCode === '6190') {
      if (
        !meta.sourceType ||
        meta.sourceType === 'ADDITIONAL_CHARGE' ||
        meta.sourceType === 'MANUAL_ADJUSTMENT'
      ) {
        additionalExpensesUsd += netDebit;
        journalExpenseLines.push({
          account_code: accountCode,
          debit_usd: jl.debit_usd as number | null,
          credit_usd: jl.credit_usd as number | null,
          entry_date: meta.entryDate,
          source_type: meta.sourceType,
        });
      }
    } else if (accountCode === '4010' || accountCode === '4020') {
      if (meta.sourceType === 'MANUAL_ADJUSTMENT') {
        manualRevenueAdjustmentUsd += -netDebit;
        journalExpenseLines.push({
          account_code: accountCode,
          debit_usd: jl.debit_usd as number | null,
          credit_usd: jl.credit_usd as number | null,
          entry_date: meta.entryDate,
          source_type: meta.sourceType,
        });
      }
    } else if (accountCode.startsWith('6') && meta.sourceType === 'MANUAL_ADJUSTMENT') {
      additionalExpensesUsd += netDebit;
      journalExpenseLines.push({
        account_code: accountCode,
        debit_usd: jl.debit_usd as number | null,
        credit_usd: jl.credit_usd as number | null,
        entry_date: meta.entryDate,
        source_type: meta.sourceType,
      });
    }
  }

  const pnl = computeProfitAndLoss({
    grossSalesUsd,
    salesReturnsUsd,
    manualRevenueAdjustmentUsd,
    historicalSalesCogsUsd,
    salesReturnCostRestoredUsd,
    postReceiptSoldCogsAdjustmentUsd,
    otherCogsAdjustmentUsd,
    postReceiptRemainingInventoryAdjustmentUsd,
    operatingExpensesUsd,
    inventoryLossExpenseUsd,
    shippingExpenseUsd,
    additionalExpensesUsd,
  });

  return {
    pnl,
    grossSalesKhr,
    writeoffAccountCode,
    pnlRaw: {
      sales: activeSales,
      saleItems,
      salesReturns: activeReturns,
      salesReturnItems,
      costAdjustments: activeAdjs,
      expenses: approvedExpenses,
      journalExpenseLines,
    },
  };
}
