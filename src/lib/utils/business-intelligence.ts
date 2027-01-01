import {
  fetchAllPaginated,
  fetchInChunks,
  normalizePhnomPenhDateRangeFilter,
} from '@/src/lib/supabase/query-helpers';
import type { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  buildPnlComparisonRows,
  buildPnlSeriesForPeriod,
  computeAnalyticsDelta,
  diffDaysInclusive,
  buildBucketRange as enumeratePeriodBuckets,
  getBucketKeyFromDate,
  mergePnlComparisonBuckets,
  type PnlAnalyticsRawInput,
  resolveAnalyticsPeriod,
  resolveComparisonPeriod,
  toPhnomPenhDateStr,
} from '@/src/lib/utils/analytics';
import { fetchBalanceSheetData, fetchCashFlowData } from '@/src/lib/utils/accounting-data';
import { roundUsd as round2, round4 } from '@/src/lib/utils/currency';
import type { ProfitLossSummary } from '@/src/lib/utils/finance';
import {
  computeUnifiedProfitAndLoss,
  resolveCourierWriteoffAccountCode,
} from '@/src/lib/utils/pnl-service';
import type {
  AnalyticsGranularity,
  AnalyticsPeriodRange,
  BalanceSheetStatement,
  BusinessDecisionInsight,
  BusinessIntelligenceSnapshot,
  CashFlowStatement,
  CashFlowTrendBucket,
  ComparisonMode,
  ExpenseCategoryBreakdownItem,
  SlowMovingStockItem,
  StaffPerformanceItem,
  TopProductPerformanceItem,
} from '@/src/types/domain';

type AdminSupabaseClient = ReturnType<typeof createServerAdminSupabaseClient>;

export interface BiSaleInput {
  id: string;
  status: string;
  subtotal_usd?: number | null;
  discount_usd?: number | null;
  total_usd: number | null;
  outstanding_usd?: number | null;
  delivery_status?: string | null;
  seller_id?: string | null;
  seller_name_snapshot?: string | null;
  created_at: string;
}

export interface BiSaleItemInput {
  sale_id: string;
  variant_id: string;
  quantity_pcs: number | null;
  line_total_usd?: number | null;
  cost_wac_usd_snapshot?: number | null;
}

export interface BiExpenseInput {
  id: string;
  category_id?: string | null;
  amount_usd: number | null;
  expense_date: string;
}

export interface BiExpenseCategoryInput {
  id: string;
  code: string;
  name_en: string;
  name_km: string;
}

export interface BiProductInput {
  id: string;
  sku: string;
  name_en: string;
  name_km: string;
}

export interface BiVariantInput {
  id: string;
  product_id: string;
  sku: string;
  is_active?: boolean | null;
  current_wac_usd?: number | null;
}

export interface BiBalanceInput {
  variant_id: string;
  stock_condition: string;
  quantity_pcs: number | null;
  wac_usd_snapshot?: number | null;
  updated_at?: string | null;
}

export interface BiVariantLastActivityInput {
  variant_id: string;
  last_sale_date: string | null;
  last_receipt_date: string | null;
}

export interface BiCodShipmentInput {
  id: string;
  sale_id?: string | null;
  ship_date?: string | null;
  created_at?: string | null;
  cod_amount_khr?: number | null;
  retailpro_fx_rate_snapshot?: number | null;
  review_status?: string | null;
  sale_status?: string | null;
  sale_delivery_status?: string | null;
  sale_outstanding_usd?: number | null;
}

export interface BiComputeInput {
  granularity: AnalyticsGranularity;
  compareMode: ComparisonMode;
  period: AnalyticsPeriodRange;
  comparePeriod: AnalyticsPeriodRange | null;
  stuckDays?: number;
  slowStockThresholdDays?: number;
  currentPnl: { summary: ProfitLossSummary; raw: PnlAnalyticsRawInput };
  previousPnl: { summary: ProfitLossSummary; raw: PnlAnalyticsRawInput } | null;
  balanceSheet: BalanceSheetStatement;
  cashFlow: CashFlowStatement;
  salesInPeriod: BiSaleInput[];
  saleItemsInPeriod: BiSaleItemInput[];
  unpaidSalesAsOfEnd: BiSaleInput[];
  expensesInPeriod: BiExpenseInput[];
  expensesInCompare: BiExpenseInput[];
  expenseCategories: BiExpenseCategoryInput[];
  products: BiProductInput[];
  variants: BiVariantInput[];
  inventoryBalances: BiBalanceInput[];
  variantLastActivity: BiVariantLastActivityInput[];
  users: Array<{ id: string; full_name_en?: string | null; email?: string | null }>;
  supplierPayablesUsd: number;
  codShipments: BiCodShipmentInput[];
}

function buildAgingBuckets(
  unpaidSales: BiSaleInput[],
  asOfDate: string,
  arControlBalanceUsd: number,
  supplierPayablesUsd: number,
) {
  let b0To30 = 0;
  let b31To60 = 0;
  let b61Plus = 0;
  for (const s of unpaidSales) {
    if (s.status === 'VOIDED') continue;
    const out = Number(s.outstanding_usd ?? 0);
    if (out <= 0.004) continue;
    const saleDate = toPhnomPenhDateStr(s.created_at);
    const ageDays = Math.max(0, diffDaysInclusive(saleDate, asOfDate) - 1);
    if (ageDays <= 30) b0To30 += out;
    else if (ageDays <= 60) b31To60 += out;
    else b61Plus += out;
  }

  const rawTotal = round2(b0To30 + b31To60 + b61Plus);
  const effectiveTotal = rawTotal > 0 ? rawTotal : round2(Math.max(0, arControlBalanceUsd));
  const overdueUsd = round2(b31To60 + b61Plus);
  return {
    current0To30Usd: round2(b0To30),
    overdue31To60Usd: round2(b31To60),
    overdue61PlusUsd: round2(b61Plus),
    totalReceivablesUsd: effectiveTotal,
    overduePct: effectiveTotal > 0 ? round2((overdueUsd / effectiveTotal) * 100) : 0,
    supplierPayablesUsd: round2(Math.max(0, supplierPayablesUsd)),
  };
}

function buildCashFlowBuckets(
  cashFlow: CashFlowStatement,
  period: AnalyticsPeriodRange,
  granularity: AnalyticsGranularity,
): CashFlowTrendBucket[] {
  const descriptors = enumeratePeriodBuckets(period.from, period.to, granularity);
  const byKey = new Map<string, { cashIn: number; cashOut: number; lastBal: number | null }>();
  for (const d of descriptors) {
    byKey.set(d.bucketKey, { cashIn: 0, cashOut: 0, lastBal: null });
  }

  for (const m of cashFlow.movements) {
    const dt = String(m.entryDate ?? '').slice(0, 10);
    if (!dt) continue;
    const key = getBucketKeyFromDate(dt, granularity);
    const rec = byKey.get(key);
    if (!rec) continue;
    rec.cashIn += m.cashInUsd;
    rec.cashOut += m.cashOutUsd;
    rec.lastBal = m.runningBalanceUsd;
  }

  let running = cashFlow.openingTotalUsd;
  return descriptors.map((d) => {
    const rec = byKey.get(d.bucketKey) ?? { cashIn: 0, cashOut: 0, lastBal: null };
    const net = round2(rec.cashIn - rec.cashOut);
    running = rec.lastBal !== null ? round2(rec.lastBal) : round2(running + net);
    return {
      bucketKey: d.bucketKey,
      labelEn: d.labelEn,
      labelKm: d.labelKm,
      cashInUsd: round2(rec.cashIn),
      cashOutUsd: round2(rec.cashOut),
      netCashUsd: net,
      closingBalanceUsd: running,
    };
  });
}

export function generateBusinessDecisionInsights(
  snap: Omit<BusinessIntelligenceSnapshot, 'insights'>,
): BusinessDecisionInsight[] {
  const insights: BusinessDecisionInsight[] = [];

  // 1. Profitability & Margin Change
  const netProfit = snap.pnlSummary.netProfitUsd;
  const netMargin = snap.ratios.netMarginPct;
  const marginDelta = snap.deltas?.netMarginPct.delta ?? null;
  if (snap.pnlSummary.netRevenueUsd > 0 && netProfit < 0) {
    insights.push({
      id: 'net-loss-alert',
      severity: 'CRITICAL',
      category: 'PROFITABILITY',
      titleEn: 'Operating Loss Recorded in Period',
      titleKm: 'រកឃើញការខាតបង់សុទ្ធក្នុងគ្រានេះ',
      findingEn: `Net profit is -$${Math.abs(netProfit).toFixed(2)} (${netMargin.toFixed(1)}% margin). COGS and expenses exceeded net sales of $${snap.pnlSummary.netRevenueUsd.toFixed(2)}.`,
      findingKm: `ប្រាក់ចំណេញសុទ្ធគឺ -$${Math.abs(netProfit).toFixed(2)} (អត្រា ${netMargin.toFixed(1)}%) ដោយសារថ្លៃដើម និងចំណាយខ្ពស់ជាងចំណូលសុទ្ធ $${snap.pnlSummary.netRevenueUsd.toFixed(2)}។`,
      actionEn: 'Audit top expense drivers, pause low-margin discounting, and review supplier purchase costs.',
      actionKm: 'ពិនិត្យចំណាយប្រតិបត្តិការខ្ពស់បំផុត កាត់បន្ថយការបញ្ចុះតម្លៃខាតដើម និងពិនិត្យតម្លៃទិញចូលឡើងវិញ។',
      metricLabel: 'Net Profit',
      metricValue: `-$${Math.abs(netProfit).toFixed(2)}`,
      targetTab: 'pnl',
    });
  } else if (marginDelta !== null && marginDelta <= -2) {
    insights.push({
      id: 'margin-compression',
      severity: 'WARNING',
      category: 'PROFITABILITY',
      titleEn: 'Net Profit Margin Compressed vs Previous Period',
      titleKm: 'អត្រាចំណេញសុទ្ធថយចុះធៀបនឹងគ្រាមុន',
      findingEn: `Net margin slipped ${Math.abs(marginDelta).toFixed(1)} pts to ${netMargin.toFixed(1)}% while operating expense ratio is ${snap.ratios.expenseToRevenuePct.toFixed(1)}%.`,
      findingKm: `អត្រាចំណេញសុទ្ធថយចុះ ${Math.abs(marginDelta).toFixed(1)}% មកនៅត្រឹម ${netMargin.toFixed(1)}% ខណៈសមាមាត្រចំណាយធៀបចំណូលគឺ ${snap.ratios.expenseToRevenuePct.toFixed(1)}%។`,
      actionEn: 'Compare category costs and staff discounts against the prior period to protect profit per sale.',
      actionKm: 'ប្រៀបធៀបប្រភេទចំណាយ និងការបញ្ចុះតម្លៃរបស់បុគ្គលិកធៀបនឹងគ្រាមុន ដើម្បីការពារប្រាក់ចំណេញ។',
      metricLabel: 'Net Margin',
      metricValue: `${netMargin.toFixed(1)}% (${marginDelta.toFixed(1)} pts)`,
      targetTab: 'pnl',
    });
  } else if (
    snap.deltas &&
    snap.deltas.netRevenueUsd.delta > 0 &&
    snap.deltas.netProfitUsd.delta > 0
  ) {
    const revPct = snap.deltas.netRevenueUsd.deltaPct;
    insights.push({
      id: 'healthy-profit-growth',
      severity: 'POSITIVE',
      category: 'PROFITABILITY',
      titleEn: 'Revenue & Net Profit Both Growing',
      titleKm: 'ចំណូល និងប្រាក់ចំណេញសុទ្ធកើនឡើងព្រមគ្នា',
      findingEn: `Net revenue grew${revPct !== null ? ` +${revPct.toFixed(1)}%` : ''} to $${snap.pnlSummary.netRevenueUsd.toFixed(2)} with a ${netMargin.toFixed(1)}% net margin ($${netProfit.toFixed(2)}).`,
      findingKm: `ចំណូលសុទ្ធកើន${revPct !== null ? ` +${revPct.toFixed(1)}%` : ''} ដល់ $${snap.pnlSummary.netRevenueUsd.toFixed(2)} ជាមួយអត្រាចំណេញសុទ្ធ ${netMargin.toFixed(1)}% ($${netProfit.toFixed(2)})។`,
      actionEn: 'Double down stock replenishment on top margin products while keeping operating expenses steady.',
      actionKm: 'បន្តបំពេញស្តុកលើផលិតផលលក់ដាច់ដែលមានចំណេញខ្ពស់ និងរក្សាស្ថិរភាពចំណាយប្រតិបត្តិការ។',
      metricLabel: 'Net Margin',
      metricValue: `${netMargin.toFixed(1)}%`,
      targetTab: 'pnl',
    });
  }

  // 2. Cash Flow & Liquidity Runway
  const runway = snap.ratios.cashRunwayDays;
  if (snap.cashFlowSummary.netCashChangeUsd < 0) {
    const sev = runway !== null && runway < 30 ? 'CRITICAL' : 'WARNING';
    insights.push({
      id: 'negative-cash-flow',
      severity: sev,
      category: 'CASH_LIQUIDITY',
      titleEn: 'Net Cash Outflow Exceeded Cash Inflow',
      titleKm: 'លំហូរសាច់ប្រាក់ចេញលើសចំណូលសាច់ប្រាក់ចូល',
      findingEn: `Cash reserves (1010+1020) changed by -$${Math.abs(snap.cashFlowSummary.netCashChangeUsd).toFixed(2)} to $${snap.cashFlowSummary.closingTotalUsd.toFixed(2)}${runway !== null ? ` (~${runway} days runway at current burn)` : ''}.`,
      findingKm: `សាច់ប្រាក់សរុប (1010+1020) ថយចុះ -$${Math.abs(snap.cashFlowSummary.netCashChangeUsd).toFixed(2)} មកនៅ $${snap.cashFlowSummary.closingTotalUsd.toFixed(2)}${runway !== null ? ` (អាចទ្រទ្រង់បានប្រហែល ${runway} ថ្ងៃ)` : ''}។`,
      actionEn: 'Accelerate overdue receivable collections and stagger non-urgent inventory restocking.',
      actionKm: 'ពន្លឿនការប្រមូលបំណុលយឺតយ៉ាវ និងពន្យារពេលទិញស្តុកដែលមិនទាន់ចាំបាច់បន្ទាន់។',
      metricLabel: 'Cash Runway',
      metricValue: runway !== null ? `${runway}d` : `$${snap.cashFlowSummary.closingTotalUsd.toFixed(2)}`,
      targetTab: 'cash-flow',
    });
  } else if (runway !== null && runway < 30) {
    insights.push({
      id: 'cash-runway-low',
      severity: runway < 15 ? 'CRITICAL' : 'WARNING',
      category: 'CASH_LIQUIDITY',
      titleEn: 'Low Cash Runway Buffer (< 30 Days)',
      titleKm: 'ទុនបម្រុងសាច់ប្រាក់មានកម្រិតទាប (< ៣០ថ្ងៃ)',
      findingEn: `Cash & Bank (1010+1020) closed at $${snap.cashFlowSummary.closingTotalUsd.toFixed(2)}, covering only ~${runway} days at current ~$${snap.ratios.avgDailyOutflowUsd.toFixed(2)}/day outflow.`,
      findingKm: `សាច់ប្រាក់ និងធនាគារ (1010+1020) បិទត្រឹម $${snap.cashFlowSummary.closingTotalUsd.toFixed(2)} ដែលអាចទ្រទ្រង់បានត្រឹមប្រហែល ${runway} ថ្ងៃប៉ុណ្ណោះ (ចំណាយជាមធ្យម ~$${snap.ratios.avgDailyOutflowUsd.toFixed(2)}/ថ្ងៃ)។`,
      actionEn: 'Prioritize overdue receivable/COD collections and hold non-essential inventory purchases.',
      actionKm: 'ផ្តោតលើការប្រមូលបំណុលយឺតយ៉ាវ និងបញ្ញើ COD រួចផ្អាកការទិញស្តុកដែលមិនទាន់ចាំបាច់។',
      metricLabel: 'Cash Runway',
      metricValue: `${runway}d`,
      targetTab: 'cash-flow',
    });
  } else if (snap.cashFlowSummary.closingTotalUsd > 0) {
    insights.push({
      id: 'cash-liquidity-positive',
      severity: 'POSITIVE',
      category: 'CASH_LIQUIDITY',
      titleEn: 'Positive Cash Position & Liquidity Buffer',
      titleKm: 'ស្ថានភាពសាច់ប្រាក់រឹងមាំ និងមានលំហូរវិជ្ជមាន',
      findingEn: `Cash & Bank (1010+1020) closed at $${snap.cashFlowSummary.closingTotalUsd.toFixed(2)} (+$${snap.cashFlowSummary.netCashChangeUsd.toFixed(2)} net inflow)${runway !== null ? `, covering ~${runway} days of outflows.` : '.'}`,
      findingKm: `សាច់ប្រាក់ និងធនាគារ (1010+1020) បិទត្រឹម $${snap.cashFlowSummary.closingTotalUsd.toFixed(2)} (+$${snap.cashFlowSummary.netCashChangeUsd.toFixed(2)})${runway !== null ? ` ដែលទ្រទ្រង់ចំណាយបានប្រហែល ${runway} ថ្ងៃ។` : '។'}`,
      actionEn: 'Allocate surplus cash toward fast-turnover inventory or early supplier debt settlement.',
      actionKm: 'បែងចែកសាច់ប្រាក់លើសទៅលើទំនិញលក់ដាច់លឿន ឬទូទាត់បំណុលអ្នកផ្គត់ផ្គង់មុនកាលកំណត់។',
      metricLabel: 'Closing Cash',
      metricValue: `$${snap.cashFlowSummary.closingTotalUsd.toFixed(2)}`,
      targetTab: 'cash-flow',
    });
  }

  // 3. Receivables & COD Clearing Risk
  const overdueTotal = round2(snap.aging.overdue31To60Usd + snap.aging.overdue61PlusUsd);
  if (overdueTotal > 0 || snap.codRisk.overdueCodParcelsCount > 0) {
    const isHighRisk =
      snap.aging.overduePct >= 25 ||
      snap.codRisk.codAtRiskPct >= 20 ||
      snap.aging.overdue61PlusUsd > 0;
    insights.push({
      id: 'receivables-cod-risk',
      severity: isHighRisk ? 'CRITICAL' : 'WARNING',
      category: 'RECEIVABLES_COD',
      titleEn: 'Overdue Receivables or Stuck COD Clearing Requires Follow-Up',
      titleKm: 'បំណុលអតិថិជនយឺតយ៉ាវ ឬបញ្ញើ COD ជាប់គាំងត្រូវតាមដាន',
      findingEn: `AR >30 days overdue: $${overdueTotal.toFixed(2)} (${snap.aging.overduePct.toFixed(1)}% of AR). COD Clearing 1030 holds $${snap.codRisk.openCodBalanceUsd.toFixed(2)} with ${snap.codRisk.overdueCodParcelsCount} overdue parcels ($${snap.codRisk.overdueCodBalanceUsd.toFixed(2)}).`,
      findingKm: `បំណុលអតិថិជនលើស ៣០ថ្ងៃ: $${overdueTotal.toFixed(2)} (${snap.aging.overduePct.toFixed(1)}%) និងគណនី COD 1030 មាន $${snap.codRisk.openCodBalanceUsd.toFixed(2)} ដោយមាន ${snap.codRisk.overdueCodParcelsCount} បញ្ញើយឺត ($${snap.codRisk.overdueCodBalanceUsd.toFixed(2)})។`,
      actionEn: 'Contact 61+ day credit accounts first and audit overdue courier waybills to mark received or return stock.',
      actionKm: 'ទាក់ទងអតិថិជនជំពាក់លើស ៦១ថ្ងៃជាមុន និងផ្ទៀងផ្ទាត់ប័ណ្ណ COD ជាប់គាំងជាមួយក្រុមហ៊ុនដឹកជញ្ជូន។',
      metricLabel: 'AR Overdue + COD Risk',
      metricValue: `$${(overdueTotal + snap.codRisk.overdueCodBalanceUsd).toFixed(2)}`,
      targetTab: 'balance-sheet',
    });
  }

  // 4. Slow-Moving / Dead Stock Capital Lock-up
  if (snap.inventorySummary.slowMovingCount > 0) {
    const shareOfInv =
      snap.inventorySummary.totalValuationUsd > 0
        ? (snap.inventorySummary.slowMovingValueUsd / snap.inventorySummary.totalValuationUsd) * 100
        : 0;
    insights.push({
      id: 'slow-moving-stock',
      severity: shareOfInv >= 20 ? 'CRITICAL' : 'WARNING',
      category: 'INVENTORY',
      titleEn: `${snap.inventorySummary.slowMovingCount} SKUs Unsold for ${snap.inventorySummary.slowStockThresholdDays}+ Days`,
      titleKm: `មាន ${snap.inventorySummary.slowMovingCount} មុខទំនិញមិនទាន់លក់ចេញលើសពី ${snap.inventorySummary.slowStockThresholdDays} ថ្ងៃ`,
      findingEn: `$${snap.inventorySummary.slowMovingValueUsd.toFixed(2)} (${shareOfInv.toFixed(1)}% of inventory value) is tied up in slow-moving items.`,
      findingKm: `ដើមទុនចំនួន $${snap.inventorySummary.slowMovingValueUsd.toFixed(2)} (${shareOfInv.toFixed(1)}% នៃតម្លៃស្តុកសរុប) កំពុងកកស្ទះក្នុងស្តុកលក់យឺត។`,
      actionEn: 'Run bundle promotions or targeted markdowns on top slow-moving SKUs to convert idle stock back to cash.',
      actionKm: 'រៀបចំប្រូម៉ូសិនលក់បញ្ចុះតម្លៃ ឬលក់ជាឈុតសម្រាប់ទំនិញកកស្ទះ ដើម្បីបម្លែងជាសាច់ប្រាក់វិញ។',
      metricLabel: 'Idle Stock Value',
      metricValue: `$${snap.inventorySummary.slowMovingValueUsd.toFixed(2)}`,
    });
  }

  // 5. Top Expense Driver & Staff Discounting Watch
  const topExpense = snap.expenseBreakdown[0];
  if (topExpense && snap.pnlSummary.netRevenueUsd > 0 && topExpense.sharePct >= 35) {
    insights.push({
      id: 'top-expense-driver',
      severity: topExpense.deltaPct !== null && topExpense.deltaPct > 20 ? 'WARNING' : 'INFO',
      category: 'EXPENSES_STAFF',
      titleEn: `Top Expense Concentration: ${topExpense.nameEn}`,
      titleKm: `ប្រភេទចំណាយធំបំផុត៖ ${topExpense.nameKm}`,
      findingEn: `${topExpense.nameEn} accounts for ${topExpense.sharePct.toFixed(1)}% of period expenses ($${topExpense.amountUsd.toFixed(2)}${topExpense.deltaPct !== null ? `, ${topExpense.deltaPct >= 0 ? '+' : ''}${topExpense.deltaPct.toFixed(1)}% vs prior` : ''}).`,
      findingKm: `${topExpense.nameKm} ស្មើនឹង ${topExpense.sharePct.toFixed(1)}% នៃចំណាយសរុប ($${topExpense.amountUsd.toFixed(2)}${topExpense.deltaPct !== null ? `, ${topExpense.deltaPct >= 0 ? '+' : ''}${topExpense.deltaPct.toFixed(1)}% ធៀបគ្រាមុន` : ''})។`,
      actionEn: 'Review vendor contracts or monthly budget caps for this category before the next period closes.',
      actionKm: 'ពិនិត្យកិច្ចសន្យា ឬកំណត់ថវិកាប្រចាំខែលើប្រភេទចំណាយនេះមុនពេលបិទបញ្ជីគ្រាបន្ទាប់។',
      metricLabel: 'Expense Share',
      metricValue: `${topExpense.sharePct.toFixed(1)}%`,
    });
  }

  const highDiscountStaff = snap.staffPerformance.find((st) => st.discountPct >= 10 && st.orders >= 3);
  if (highDiscountStaff) {
    insights.push({
      id: 'staff-discount-watch',
      severity: 'WARNING',
      category: 'EXPENSES_STAFF',
      titleEn: `High Discount Rate Observed (${highDiscountStaff.name})`,
      titleKm: `អត្រាបញ្ចុះតម្លៃខ្ពស់គួរតាមដាន (${highDiscountStaff.name})`,
      findingEn: `${highDiscountStaff.name} granted $${highDiscountStaff.discountUsd.toFixed(2)} in discounts (${highDiscountStaff.discountPct.toFixed(1)}% across ${highDiscountStaff.orders} invoices).`,
      findingKm: `${highDiscountStaff.name} បានបញ្ចុះតម្លៃសរុប $${highDiscountStaff.discountUsd.toFixed(2)} (${highDiscountStaff.discountPct.toFixed(1)}% លើ ${highDiscountStaff.orders} វិក្កយបត្រ)។`,
      actionEn: 'Verify discount approvals and ensure promotional pricing preserves gross margin floors.',
      actionKm: 'ផ្ទៀងផ្ទាត់ការអនុម័តបញ្ចុះតម្លៃ ដើម្បីធានាថាមិនប៉ះពាល់ដល់កម្រិតប្រាក់ចំណេញដុលអប្បបរមា។',
      metricLabel: 'Discount Rate',
      metricValue: `${highDiscountStaff.discountPct.toFixed(1)}%`,
    });
  }

  if (insights.length === 0) {
    insights.push({
      id: 'steady-operations',
      severity: 'INFO',
      category: 'PROFITABILITY',
      titleEn: 'Operations Steady Across Tracked Metrics',
      titleKm: 'ប្រតិបត្តិការអាជីវកម្មមានស្ថិរភាព',
      findingEn: 'No critical margin, cash flow, COD clearing, or slow-moving stock anomalies detected in this range.',
      findingKm: 'មិនមានភាពខុសប្រក្រតីធ្ងន់ធ្ងរលើប្រាក់ចំណេញ សាច់ប្រាក់ COD ឬស្តុកកកស្ទះក្នុងរយៈពេលនេះទេ។',
      actionEn: 'Keep monitoring weekly sales velocity and cash reconciliation before closing the period.',
      actionKm: 'បន្តតាមដានល្បឿនលក់ប្រចាំសប្តាហ៍ និងការផ្ទៀងផ្ទាត់សាច់ប្រាក់មុនពេលបិទគ្រាគណនេយ្យ។',
      metricLabel: 'Status',
      metricValue: 'Nominal',
    });
  }

  return insights;
}

export function computeBusinessIntelligenceSnapshot(
  input: BiComputeInput,
): BusinessIntelligenceSnapshot {
  const stuckDays = input.stuckDays ?? 7;
  const slowStockThresholdDays = input.slowStockThresholdDays ?? 60;
  const periodDays = diffDaysInclusive(input.period.from, input.period.to);

  // 1. P&L trend series & period comparison
  const currSeries = buildPnlSeriesForPeriod({
    period: input.period,
    granularity: input.granularity,
    raw: input.currentPnl.raw,
  });
  const prevSeries =
    input.comparePeriod && input.previousPnl
      ? buildPnlSeriesForPeriod({
          period: input.comparePeriod,
          granularity: input.granularity,
          raw: input.previousPnl.raw,
        })
      : null;

  const pnlSeries = mergePnlComparisonBuckets(
    currSeries.buckets,
    prevSeries ? prevSeries.buckets : null,
  );
  const comparisonRows = prevSeries
    ? buildPnlComparisonRows(currSeries.summary, prevSeries.summary)
    : [];

  const currNetMarginPct =
    currSeries.summary.netRevenueUsd > 0
      ? round2((currSeries.summary.netProfitUsd / currSeries.summary.netRevenueUsd) * 100)
      : 0;
  const prevNetMarginPct =
    prevSeries && prevSeries.summary.netRevenueUsd > 0
      ? round2((prevSeries.summary.netProfitUsd / prevSeries.summary.netRevenueUsd) * 100)
      : 0;

  const deltas = prevSeries
    ? {
        netRevenueUsd: computeAnalyticsDelta(
          currSeries.summary.netRevenueUsd,
          prevSeries.summary.netRevenueUsd,
        ),
        grossProfitUsd: computeAnalyticsDelta(
          currSeries.summary.grossProfitUsd,
          prevSeries.summary.grossProfitUsd,
        ),
        totalExpensesUsd: computeAnalyticsDelta(
          currSeries.summary.totalExpensesUsd,
          prevSeries.summary.totalExpensesUsd,
        ),
        netProfitUsd: computeAnalyticsDelta(
          currSeries.summary.netProfitUsd,
          prevSeries.summary.netProfitUsd,
        ),
        grossMarginPct: computeAnalyticsDelta(
          currSeries.summary.grossMarginPct,
          prevSeries.summary.grossMarginPct,
        ),
        netMarginPct: computeAnalyticsDelta(currNetMarginPct, prevNetMarginPct),
        orderCount: computeAnalyticsDelta(
          currSeries.summary.orderCount,
          prevSeries.summary.orderCount,
        ),
      }
    : null;

  // 2. Cash Flow Trend & Runway
  const cashFlowBuckets = buildCashFlowBuckets(
    input.cashFlow,
    input.period,
    input.granularity,
  );
  const avgDailyOutflowUsd =
    periodDays > 0 ? round2(input.cashFlow.totalOutflowUsd / periodDays) : 0;
  const cashRunwayDays =
    avgDailyOutflowUsd > 0.01 && input.cashFlow.closingTotalUsd > 0
      ? Math.round(input.cashFlow.closingTotalUsd / avgDailyOutflowUsd)
      : null;

  // 3. Receivables Aging & Payables
  const arAccount = input.balanceSheet.assets.find((a) => a.accountCode === '1110');
  const arControlBalanceUsd = arAccount ? arAccount.balanceUsd : 0;
  const aging = buildAgingBuckets(
    input.unpaidSalesAsOfEnd,
    input.period.to,
    arControlBalanceUsd,
    input.supplierPayablesUsd,
  );
  const arDaysDso =
    currSeries.summary.netRevenueUsd > 0
      ? Math.round((aging.totalReceivablesUsd / currSeries.summary.netRevenueUsd) * periodDays)
      : null;

  // 4. Courier COD Risk (Account 1030 & active overdue COD parcels)
  const activeCodShipments = input.codShipments.filter((sh) => {
    if (sh.review_status === 'REJECTED') return false;
    if (sh.sale_status === 'VOIDED') return false;
    return Number(sh.cod_amount_khr ?? 0) > 0;
  });
  let overdueCodParcelsCount = 0;
  let overdueCodBalanceUsd = 0;
  let openCodParcelsCount = 0;
  for (const sh of activeCodShipments) {
    const deliv = String(sh.sale_delivery_status ?? '');
    const isTerminalReceived = deliv === 'RECEIVED' || deliv === 'CANCELLED_RETURNED';
    if (isTerminalReceived) continue;
    openCodParcelsCount += 1;
    const fx = Number(sh.retailpro_fx_rate_snapshot ?? 4100) || 4100;
    const estUsd =
      sh.sale_outstanding_usd !== null && sh.sale_outstanding_usd !== undefined
        ? Math.max(0, Number(sh.sale_outstanding_usd))
        : round2(Number(sh.cod_amount_khr ?? 0) / fx);
    const refDate = toPhnomPenhDateStr(sh.ship_date ?? sh.created_at ?? input.period.to);
    const ageDays = Math.max(0, diffDaysInclusive(refDate, input.period.to) - 1);
    if (ageDays > stuckDays || deliv === 'FAILED') {
      overdueCodParcelsCount += 1;
      overdueCodBalanceUsd += estUsd;
    }
  }
  const codClearing1030Usd = round2(Math.max(0, input.cashFlow.codClearingMemo.closingUsd));
  const openCodRefUsd = codClearing1030Usd > 0 ? codClearing1030Usd : round2(overdueCodBalanceUsd);
  const codAtRiskPct =
    openCodRefUsd > 0
      ? round2(Math.min(100, (overdueCodBalanceUsd / openCodRefUsd) * 100))
      : 0;

  // 5. Inventory Valuation & Slow-Moving Stock (>= 60 days idle)
  const prodById = new Map(input.products.map((p) => [p.id, p]));
  const varById = new Map(input.variants.map((v) => [v.id, v]));
  const actByVarId = new Map(input.variantLastActivity.map((a) => [a.variant_id, a]));

  const qtyByVar = new Map<string, number>();
  const valByVar = new Map<string, number>();
  let totalInventoryValuationUsd = 0;

  for (const b of input.inventoryBalances) {
    if (b.stock_condition !== 'AVAILABLE') continue;
    const qty = Number(b.quantity_pcs ?? 0);
    if (qty <= 0) continue;
    const variant = varById.get(b.variant_id);
    const unitWac = Number(b.wac_usd_snapshot ?? variant?.current_wac_usd ?? 0);
    const val = round2(qty * unitWac);
    totalInventoryValuationUsd += val;
    qtyByVar.set(b.variant_id, (qtyByVar.get(b.variant_id) ?? 0) + qty);
    valByVar.set(b.variant_id, round2((valByVar.get(b.variant_id) ?? 0) + val));
  }
  totalInventoryValuationUsd = round2(totalInventoryValuationUsd);

  const slowMovingStock: SlowMovingStockItem[] = [];
  for (const [vid, qty] of qtyByVar.entries()) {
    if (qty <= 0) continue;
    const v = varById.get(vid);
    if (v && v.is_active === false) continue;
    const p = v ? prodById.get(v.product_id) : null;
    const act = actByVarId.get(vid);
    const lastSaleDate = act?.last_sale_date ?? null;
    const refDate = lastSaleDate ?? act?.last_receipt_date ?? null;
    const daysIdle = refDate
      ? Math.max(0, diffDaysInclusive(refDate, input.period.to) - 1)
      : slowStockThresholdDays + 30;

    if (daysIdle >= slowStockThresholdDays) {
      slowMovingStock.push({
        variantId: vid,
        sku: v?.sku ?? vid.slice(0, 8),
        productNameEn: p?.name_en ?? v?.sku ?? 'SKU',
        productNameKm: p?.name_km ?? p?.name_en ?? v?.sku ?? 'SKU',
        qtyOnHand: qty,
        valuationUsd: round2(valByVar.get(vid) ?? 0),
        daysSinceLastSale: daysIdle,
        lastSaleDate,
      });
    }
  }
  slowMovingStock.sort((a, b) => b.valuationUsd - a.valuationUsd);
  const slowMovingValueUsd = round2(
    slowMovingStock.reduce((sum, s) => sum + s.valuationUsd, 0),
  );
  const inventoryTurnoverDays =
    currSeries.summary.totalCogsUsd > 0
      ? Math.round((totalInventoryValuationUsd / currSeries.summary.totalCogsUsd) * periodDays)
      : null;

  // 6. Top Products (Revenue + Margin %)
  const itemSumBySale = new Map<string, number>();
  for (const it of input.saleItemsInPeriod) {
    itemSumBySale.set(
      it.sale_id,
      (itemSumBySale.get(it.sale_id) ?? 0) + Number(it.line_total_usd ?? 0),
    );
  }
  const saleFactorById = new Map<string, number>();
  for (const s of input.salesInPeriod) {
    if (s.status === 'VOIDED') continue;
    const disc = Number(s.discount_usd ?? 0);
    const itemSum = itemSumBySale.get(s.id) ?? 0;
    const baseSub = Number(s.subtotal_usd ?? itemSum) || itemSum;
    const factor =
      disc > 0 && baseSub > 0 ? Math.max(0, baseSub - disc) / baseSub : 1;
    saleFactorById.set(s.id, factor);
  }

  const productAgg = new Map<string, TopProductPerformanceItem>();
  for (const it of input.saleItemsInPeriod) {
    const v = varById.get(it.variant_id);
    const p = v ? prodById.get(v.product_id) : null;
    if (!v || !p) continue;
    const factor = saleFactorById.get(it.sale_id) ?? 1;
    const rev = Number(it.line_total_usd ?? 0) * factor;
    const qty = Number(it.quantity_pcs ?? 0);
    const cogs = qty * Number(it.cost_wac_usd_snapshot ?? 0);
    const cur = productAgg.get(p.id) ?? {
      productId: p.id,
      sku: p.sku,
      nameEn: p.name_en,
      nameKm: p.name_km,
      qtySoldPcs: 0,
      revenueUsd: 0,
      cogsUsd: 0,
      grossProfitUsd: 0,
      marginPct: 0,
    };
    cur.qtySoldPcs += qty;
    cur.revenueUsd += rev;
    cur.cogsUsd = (cur.cogsUsd ?? 0) + cogs;
    productAgg.set(p.id, cur);
  }
  const topProducts = Array.from(productAgg.values())
    .map((p) => {
      const revenue = round2(p.revenueUsd);
      const cogs = round2(p.cogsUsd ?? 0);
      const gp = round2(revenue - cogs);
      return {
        ...p,
        revenueUsd: revenue,
        cogsUsd: cogs,
        grossProfitUsd: gp,
        marginPct: revenue > 0 ? round2((gp / revenue) * 100) : 0,
      };
    })
    .sort((a, b) => b.revenueUsd - a.revenueUsd)
    .slice(0, 10);

  // 7. Operating Expense Breakdown (Approved Expenses + Journal Loss/Shipping)
  const catById = new Map(input.expenseCategories.map((c) => [c.id, c]));
  const currExpMap = new Map<string, { code: string; nameEn: string; nameKm: string; amount: number }>();
  const addExp = (code: string, nameEn: string, nameKm: string, amt: number) => {
    const cur = currExpMap.get(code) ?? { code, nameEn, nameKm, amount: 0 };
    cur.amount += amt;
    currExpMap.set(code, cur);
  };
  for (const ex of input.expensesInPeriod) {
    const cat = ex.category_id ? catById.get(ex.category_id) : null;
    addExp(
      cat?.code ?? 'OPEX',
      cat?.name_en ?? 'Operating Expense',
      cat?.name_km ?? 'ចំណាយប្រតិបត្តិការ',
      Number(ex.amount_usd ?? 0),
    );
  }
  if (Math.abs(currSeries.summary.shippingExpenseUsd) > 0.005) {
    addExp(
      '6030',
      'Courier & Shipping Expense',
      'ចំណាយដឹកជញ្ជូន',
      currSeries.summary.shippingExpenseUsd,
    );
  }
  if (Math.abs(currSeries.summary.inventoryLossExpenseUsd) > 0.005) {
    addExp(
      '6010/20',
      'Inventory Loss / Shrinkage',
      'ការខូចខាត និងបាត់បង់ស្តុក',
      currSeries.summary.inventoryLossExpenseUsd,
    );
  }
  if (Math.abs(currSeries.summary.additionalExpensesUsd) > 0.005) {
    addExp(
      '6190',
      'Other Ledger Charges',
      'ចំណាយផ្សេងៗក្នុងសៀវភៅធំ',
      currSeries.summary.additionalExpensesUsd,
    );
  }

  const prevExpMap = new Map<string, number>();
  for (const ex of input.expensesInCompare) {
    const cat = ex.category_id ? catById.get(ex.category_id) : null;
    const code = cat?.code ?? 'OPEX';
    prevExpMap.set(code, (prevExpMap.get(code) ?? 0) + Number(ex.amount_usd ?? 0));
  }
  if (prevSeries) {
    if (Math.abs(prevSeries.summary.shippingExpenseUsd) > 0.005) {
      prevExpMap.set('6030', prevSeries.summary.shippingExpenseUsd);
    }
    if (Math.abs(prevSeries.summary.inventoryLossExpenseUsd) > 0.005) {
      prevExpMap.set('6010/20', prevSeries.summary.inventoryLossExpenseUsd);
    }
    if (Math.abs(prevSeries.summary.additionalExpensesUsd) > 0.005) {
      prevExpMap.set('6190', prevSeries.summary.additionalExpensesUsd);
    }
  }

  const totalExpSum = Array.from(currExpMap.values()).reduce((sum, e) => sum + Math.max(0, e.amount), 0);
  const expenseBreakdown: ExpenseCategoryBreakdownItem[] = Array.from(currExpMap.values())
    .map((e) => {
      const amt = round2(e.amount);
      const prevAmt = round2(prevExpMap.get(e.code) ?? 0);
      const deltaPct =
        prevSeries && Math.abs(prevAmt) > 0.01
          ? round2(((amt - prevAmt) / Math.abs(prevAmt)) * 100)
          : null;
      return {
        categoryCode: e.code,
        nameEn: e.nameEn,
        nameKm: e.nameKm,
        amountUsd: amt,
        sharePct: totalExpSum > 0 ? round2((Math.max(0, amt) / totalExpSum) * 100) : 0,
        previousAmountUsd: prevAmt,
        deltaPct,
      };
    })
    .sort((a, b) => b.amountUsd - a.amountUsd);

  // 8. Staff Performance & Discount Monitor
  const userById = new Map(input.users.map((u) => [u.id, u]));
  const staffMap = new Map<
    string,
    { staffId: string; name: string; orders: number; netSales: number; subtotal: number; discount: number }
  >();
  for (const s of input.salesInPeriod) {
    if (s.status === 'VOIDED') continue;
    const sid = s.seller_id ?? 'unknown';
    const u = s.seller_id ? userById.get(s.seller_id) : null;
    const cur = staffMap.get(sid) ?? {
      staffId: sid,
      name: u?.full_name_en ?? u?.email ?? s.seller_name_snapshot ?? 'Staff',
      orders: 0,
      netSales: 0,
      subtotal: 0,
      discount: 0,
    };
    const net = Number(s.total_usd ?? 0);
    const disc = Number(s.discount_usd ?? 0);
    const sub = Number(s.subtotal_usd ?? net + disc);
    cur.orders += 1;
    cur.netSales += net;
    cur.discount += disc;
    cur.subtotal += sub;
    staffMap.set(sid, cur);
  }
  const staffPerformance: StaffPerformanceItem[] = Array.from(staffMap.values())
    .map((st) => ({
      staffId: st.staffId,
      name: st.name,
      orders: st.orders,
      netSalesUsd: round2(st.netSales),
      avgTicketUsd: st.orders > 0 ? round2(st.netSales / st.orders) : 0,
      discountUsd: round2(st.discount),
      discountPct: st.subtotal > 0 ? round2((st.discount / st.subtotal) * 100) : 0,
    }))
    .sort((a, b) => b.netSalesUsd - a.netSalesUsd);

  const workingCapitalUsd = round2(
    input.cashFlow.closingTotalUsd +
      aging.totalReceivablesUsd +
      totalInventoryValuationUsd -
      aging.supplierPayablesUsd,
  );

  const expenseToRevenuePct =
    currSeries.summary.netRevenueUsd > 0
      ? round2((currSeries.summary.totalExpensesUsd / currSeries.summary.netRevenueUsd) * 100)
      : 0;

  const partialSnap: Omit<BusinessIntelligenceSnapshot, 'insights'> = {
    granularity: input.granularity,
    compareMode: input.comparePeriod ? input.compareMode : 'none',
    period: input.period,
    comparePeriod: input.comparePeriod,
    generatedAt: new Date().toISOString(),
    ratios: {
      grossMarginPct: round2(currSeries.summary.grossMarginPct),
      netMarginPct: currNetMarginPct,
      expenseToRevenuePct,
      cashRunwayDays,
      arDaysDso,
      inventoryTurnoverDays,
      codAtRiskPct,
      slowMovingStockCount: slowMovingStock.length,
      slowMovingStockValueUsd: slowMovingValueUsd,
      workingCapitalUsd,
      avgDailyOutflowUsd,
      periodDays,
    },
    pnlSummary: {
      grossSalesUsd: round2(currSeries.summary.grossSalesUsd),
      salesReturnsUsd: round2(currSeries.summary.salesReturnsUsd),
      netRevenueUsd: round2(currSeries.summary.netRevenueUsd),
      totalCogsUsd: round2(currSeries.summary.totalCogsUsd),
      grossProfitUsd: round2(currSeries.summary.grossProfitUsd),
      grossMarginPct: round2(currSeries.summary.grossMarginPct),
      totalExpensesUsd: round2(currSeries.summary.totalExpensesUsd),
      netProfitUsd: round2(currSeries.summary.netProfitUsd),
      netMarginPct: currNetMarginPct,
      orderCount: currSeries.summary.orderCount,
    },
    previousPnlSummary: prevSeries
      ? {
          grossSalesUsd: round2(prevSeries.summary.grossSalesUsd),
          salesReturnsUsd: round2(prevSeries.summary.salesReturnsUsd),
          netRevenueUsd: round2(prevSeries.summary.netRevenueUsd),
          totalCogsUsd: round2(prevSeries.summary.totalCogsUsd),
          grossProfitUsd: round2(prevSeries.summary.grossProfitUsd),
          grossMarginPct: round2(prevSeries.summary.grossMarginPct),
          totalExpensesUsd: round2(prevSeries.summary.totalExpensesUsd),
          netProfitUsd: round2(prevSeries.summary.netProfitUsd),
          netMarginPct: prevNetMarginPct,
          orderCount: prevSeries.summary.orderCount,
        }
      : null,
    deltas,
    pnlSeries,
    comparisonRows,
    cashFlowSummary: {
      openingTotalUsd: round2(input.cashFlow.openingTotalUsd),
      totalInflowUsd: round2(input.cashFlow.totalInflowUsd),
      totalOutflowUsd: round2(input.cashFlow.totalOutflowUsd),
      netCashChangeUsd: round2(input.cashFlow.netCashChangeUsd),
      closingTotalUsd: round2(input.cashFlow.closingTotalUsd),
      closingCashUsd: round2(input.cashFlow.closingCashUsd),
      closingBankUsd: round2(input.cashFlow.closingBankUsd),
      codClearing1030Usd: codClearing1030Usd,
    },
    cashFlowBuckets,
    aging,
    codRisk: {
      openCodParcelsCount,
      openCodBalanceUsd: openCodRefUsd,
      overdueCodParcelsCount,
      overdueCodBalanceUsd: round2(overdueCodBalanceUsd),
      codAtRiskPct,
      thresholdDays: stuckDays,
    },
    inventorySummary: {
      totalValuationUsd: totalInventoryValuationUsd,
      totalActiveSkus: qtyByVar.size,
      slowMovingCount: slowMovingStock.length,
      slowMovingValueUsd,
      slowStockThresholdDays,
    },
    expenseBreakdown,
    staffPerformance,
    topProducts,
    slowMovingStock: slowMovingStock.slice(0, 25),
  };

  return {
    ...partialSnap,
    insights: generateBusinessDecisionInsights(partialSnap),
  };
}

export async function fetchBusinessIntelligenceSnapshot(params: {
  adminClient: AdminSupabaseClient;
  granularity?: AnalyticsGranularity;
  compareMode?: ComparisonMode;
  from?: string | null;
  to?: string | null;
  compareFrom?: string | null;
  compareTo?: string | null;
  stuckDays?: number;
  slowStockThresholdDays?: number;
}): Promise<BusinessIntelligenceSnapshot> {
  const granularity: AnalyticsGranularity = params.granularity ?? 'monthly';
  const compareMode: ComparisonMode = params.compareMode ?? 'previous_period';
  const period = resolveAnalyticsPeriod({
    granularity,
    from: params.from,
    to: params.to,
  });
  const comparePeriod = resolveComparisonPeriod({
    period,
    compareMode,
    compareFrom: params.compareFrom,
    compareTo: params.compareTo,
  });

  const periodIso = normalizePhnomPenhDateRangeFilter(period.from, period.to);
  const writeoffCode = await resolveCourierWriteoffAccountCode(params.adminClient);

  const [
    currUnified,
    prevUnified,
    balanceSheet,
    cashFlow,
    salesInPeriod,
    unpaidSalesAsOfEnd,
    expensesInPeriod,
    expensesInCompare,
    expenseCategories,
    products,
    variants,
    inventoryBalances,
    users,
    receipts,
    receiptItems,
    receiptCostAdjs,
    purchaseReturns,
    supplierPayAllocations,
    codShipmentsRaw,
  ] = await Promise.all([
    computeUnifiedProfitAndLoss({
      adminClient: params.adminClient,
      from: period.from,
      to: period.to,
      writeoffAccountCode: writeoffCode,
    }),
    comparePeriod
      ? computeUnifiedProfitAndLoss({
          adminClient: params.adminClient,
          from: comparePeriod.from,
          to: comparePeriod.to,
          writeoffAccountCode: writeoffCode,
        })
      : Promise.resolve(null),
    fetchBalanceSheetData({ adminClient: params.adminClient, asOfDate: period.to }),
    fetchCashFlowData({ adminClient: params.adminClient, from: period.from, to: period.to }),
    fetchAllPaginated<BiSaleInput>((fromIdx, toIdx) => {
      let q = params.adminClient
        .from('sales')
        .select(
          'id, status, subtotal_usd, discount_usd, total_usd, outstanding_usd, delivery_status, seller_id, seller_name_snapshot, created_at',
        )
        .neq('status', 'VOIDED')
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (periodIso.fromIsoStart) q = q.gte('created_at', periodIso.fromIsoStart);
      if (periodIso.toIsoEnd) q = q.lte('created_at', periodIso.toIsoEnd);
      return q.range(fromIdx, toIdx);
    }),
    fetchAllPaginated<BiSaleInput>((fromIdx, toIdx) => {
      let q = params.adminClient
        .from('sales')
        .select('id, status, total_usd, outstanding_usd, created_at')
        .neq('status', 'VOIDED')
        .gt('outstanding_usd', 0)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true });
      if (periodIso.toIsoEnd) q = q.lte('created_at', periodIso.toIsoEnd);
      return q.range(fromIdx, toIdx);
    }),
    fetchAllPaginated<BiExpenseInput>((fromIdx, toIdx) =>
      params.adminClient
        .from('expenses')
        .select('id, category_id, amount_usd, expense_date')
        .in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID'])
        .gte('expense_date', period.from)
        .lte('expense_date', period.to)
        .order('expense_date', { ascending: true })
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ),
    comparePeriod
      ? fetchAllPaginated<BiExpenseInput>((fromIdx, toIdx) =>
          params.adminClient
            .from('expenses')
            .select('id, category_id, amount_usd, expense_date')
            .in('status', ['APPROVED', 'PARTIAL_PAID', 'PAID'])
            .gte('expense_date', comparePeriod.from)
            .lte('expense_date', comparePeriod.to)
            .order('expense_date', { ascending: true })
            .order('id', { ascending: true })
            .range(fromIdx, toIdx),
        )
      : Promise.resolve([]),
    fetchAllPaginated<BiExpenseCategoryInput>((fromIdx, toIdx) =>
      params.adminClient
        .from('expense_categories')
        .select('id, code, name_en, name_km')
        .order('code', { ascending: true })
        .range(fromIdx, toIdx),
    ),
    fetchAllPaginated<BiProductInput>((fromIdx, toIdx) =>
      params.adminClient
        .from('products')
        .select('id, sku, name_en, name_km')
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ),
    fetchAllPaginated<BiVariantInput>((fromIdx, toIdx) =>
      params.adminClient
        .from('product_variants')
        .select('id, product_id, sku, is_active, current_wac_usd')
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ),
    fetchAllPaginated<BiBalanceInput>((fromIdx, toIdx) =>
      params.adminClient
        .from('inventory_balances')
        .select('variant_id, stock_condition, quantity_pcs, wac_usd_snapshot, updated_at')
        .eq('stock_condition', 'AVAILABLE')
        .gt('quantity_pcs', 0)
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ),
    fetchAllPaginated<{ id: string; full_name_en?: string | null; email?: string | null }>(
      (fromIdx, toIdx) =>
        params.adminClient
          .from('user_profiles')
          .select('id, full_name_en, email')
          .order('id', { ascending: true })
          .range(fromIdx, toIdx),
    ),
    fetchAllPaginated<{ id: string }>((fromIdx, toIdx) =>
      params.adminClient
        .from('purchase_receipts')
        .select('id')
        .eq('status', 'CONFIRMED')
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ).catch(() => []),
    fetchAllPaginated<{
      id: string;
      receipt_id: string;
      received_qty_pcs: number | null;
      received_unit_cost_usd: number | null;
    }>((fromIdx, toIdx) =>
      params.adminClient
        .from('purchase_receipt_items')
        .select('id, receipt_id, received_qty_pcs, received_unit_cost_usd')
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ).catch(() => []),
    fetchAllPaginated<{
      receipt_item_id: string;
      received_qty_pcs: number | null;
      old_unit_cost_usd: number | null;
      new_unit_cost_usd: number | null;
    }>((fromIdx, toIdx) =>
      params.adminClient
        .from('post_receipt_cost_adjustments')
        .select('receipt_item_id, received_qty_pcs, old_unit_cost_usd, new_unit_cost_usd')
        .eq('status', 'APPROVED')
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ).catch(() => []),
    fetchAllPaginated<{ receipt_id: string; total_payable_reduction_usd: number | null }>(
      (fromIdx, toIdx) =>
        params.adminClient
          .from('purchase_returns')
          .select('receipt_id, total_payable_reduction_usd')
          .order('id', { ascending: true })
          .range(fromIdx, toIdx),
    ).catch(() => []),
    fetchAllPaginated<{ purchase_receipt_id: string | null; allocated_usd: number | null }>(
      (fromIdx, toIdx) =>
        params.adminClient
          .from('payment_allocations')
          .select('purchase_receipt_id, allocated_usd')
          .not('purchase_receipt_id', 'is', null)
          .eq('is_reversed', false)
          .order('id', { ascending: true })
          .range(fromIdx, toIdx),
    ).catch(() => []),
    fetchAllPaginated<Record<string, unknown>>((fromIdx, toIdx) =>
      params.adminClient
        .from('courier_shipments')
        .select(
          'id, sale_id, ship_date, created_at, cod_amount_khr, retailpro_fx_rate_snapshot, review_status, sales(status, delivery_status, outstanding_usd)',
        )
        .neq('review_status', 'REJECTED')
        .order('id', { ascending: true })
        .range(fromIdx, toIdx),
    ).catch(() => [] as Array<Record<string, unknown>>),
  ]);

  const activeSaleIds = salesInPeriod.map((s) => s.id).filter(Boolean);
  const activeStockVariantIds = Array.from(
    new Set(inventoryBalances.map((b) => b.variant_id).filter(Boolean)),
  );

  const [saleItemsInPeriod, recentMovements] = await Promise.all([
    activeSaleIds.length > 0
      ? fetchInChunks<BiSaleItemInput, string>(
          activeSaleIds,
          (ids) =>
            params.adminClient
              .from('sale_items')
              .select('sale_id, variant_id, quantity_pcs, line_total_usd, cost_wac_usd_snapshot')
              .in('sale_id', ids),
          100,
        )
      : Promise.resolve([]),
    activeStockVariantIds.length > 0
      ? fetchAllPaginated<{ variant_id: string; movement_type: string; created_at: string }>(
          (fromIdx, toIdx) =>
            params.adminClient
              .from('stock_movements')
              .select('variant_id, movement_type, created_at')
              .in('movement_type', ['SALE_OUT', 'PURCHASE_IN', 'OPENING_STOCK'])
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(fromIdx, toIdx),
        ).catch(() => [])
      : Promise.resolve([]),
  ]);

  const activeVariantSet = new Set(activeStockVariantIds);
  const lastActivityMap = new Map<string, BiVariantLastActivityInput>();
  for (const mv of recentMovements) {
    if (!activeVariantSet.has(mv.variant_id)) continue;
    const dt = toPhnomPenhDateStr(mv.created_at);
    const cur = lastActivityMap.get(mv.variant_id) ?? {
      variant_id: mv.variant_id,
      last_sale_date: null,
      last_receipt_date: null,
    };
    if (mv.movement_type === 'SALE_OUT' && (!cur.last_sale_date || dt > cur.last_sale_date)) {
      cur.last_sale_date = dt;
    }
    if (
      (mv.movement_type === 'PURCHASE_IN' || mv.movement_type === 'OPENING_STOCK') &&
      (!cur.last_receipt_date || dt > cur.last_receipt_date)
    ) {
      cur.last_receipt_date = dt;
    }
    lastActivityMap.set(mv.variant_id, cur);
  }
  // Fallback using inventory balance updated_at when movements haven't been backfilled
  for (const b of inventoryBalances) {
    if (!lastActivityMap.has(b.variant_id)) {
      lastActivityMap.set(b.variant_id, {
        variant_id: b.variant_id,
        last_sale_date: null,
        last_receipt_date: b.updated_at ? toPhnomPenhDateStr(b.updated_at) : null,
      });
    }
  }

  // Supplier payables subledger total (fallback to 2010 AP GL balance)
  const confirmedReceiptIds = new Set(receipts.map((r) => r.id));
  const receiptCostDeltaByItem = new Map<string, number>();
  for (const adj of receiptCostAdjs) {
    const d =
      Number(adj.received_qty_pcs ?? 0) *
      (Number(adj.new_unit_cost_usd ?? 0) - Number(adj.old_unit_cost_usd ?? 0));
    receiptCostDeltaByItem.set(
      adj.receipt_item_id,
      (receiptCostDeltaByItem.get(adj.receipt_item_id) ?? 0) + d,
    );
  }
  let subledgerPayables = 0;
  for (const item of receiptItems) {
    if (!confirmedReceiptIds.has(item.receipt_id)) continue;
    subledgerPayables +=
      Number(item.received_qty_pcs ?? 0) * Number(item.received_unit_cost_usd ?? 0) +
      (receiptCostDeltaByItem.get(item.id) ?? 0);
  }
  for (const ret of purchaseReturns) {
    if (!confirmedReceiptIds.has(ret.receipt_id)) continue;
    subledgerPayables -= Number(ret.total_payable_reduction_usd ?? 0);
  }
  for (const alloc of supplierPayAllocations) {
    if (alloc.purchase_receipt_id && confirmedReceiptIds.has(alloc.purchase_receipt_id)) {
      subledgerPayables -= Number(alloc.allocated_usd ?? 0);
    }
  }
  const apAccountBalanceUsd =
    balanceSheet.liabilities.find((a) => a.accountCode === '2010')?.balanceUsd ?? 0;
  const supplierPayablesUsd =
    confirmedReceiptIds.size > 0
      ? round2(Math.max(0, subledgerPayables))
      : round2(Math.max(0, apAccountBalanceUsd));

  const mappedCodShipments: BiCodShipmentInput[] = codShipmentsRaw.map((row) => {
    const saleRel = row.sales as
      | { status?: string | null; delivery_status?: string | null; outstanding_usd?: number | null }
      | Array<{ status?: string | null; delivery_status?: string | null; outstanding_usd?: number | null }>
      | null
      | undefined;
    const sObj = Array.isArray(saleRel) ? saleRel[0] : saleRel;
    return {
      id: String(row.id ?? ''),
      sale_id: row.sale_id ? String(row.sale_id) : null,
      ship_date: row.ship_date ? String(row.ship_date) : null,
      created_at: row.created_at ? String(row.created_at) : null,
      cod_amount_khr: Number(row.cod_amount_khr ?? 0),
      retailpro_fx_rate_snapshot: row.retailpro_fx_rate_snapshot
        ? Number(row.retailpro_fx_rate_snapshot)
        : 4100,
      review_status: row.review_status ? String(row.review_status) : 'APPROVED',
      sale_status: sObj?.status ?? null,
      sale_delivery_status: sObj?.delivery_status ?? null,
      sale_outstanding_usd: sObj?.outstanding_usd ?? null,
    };
  });

  return computeBusinessIntelligenceSnapshot({
    granularity,
    compareMode,
    period,
    comparePeriod,
    stuckDays: params.stuckDays ?? 7,
    slowStockThresholdDays: params.slowStockThresholdDays ?? 60,
    currentPnl: { summary: currUnified.pnl, raw: currUnified.pnlRaw },
    previousPnl: prevUnified ? { summary: prevUnified.pnl, raw: prevUnified.pnlRaw } : null,
    balanceSheet,
    cashFlow,
    salesInPeriod,
    saleItemsInPeriod,
    unpaidSalesAsOfEnd,
    expensesInPeriod,
    expensesInCompare,
    expenseCategories,
    products,
    variants,
    inventoryBalances,
    variantLastActivity: Array.from(lastActivityMap.values()),
    users,
    supplierPayablesUsd,
    codShipments: mappedCodShipments,
  });
}
