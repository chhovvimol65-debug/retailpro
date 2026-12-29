import { fromUnits4, roundUsd, toUnits4 } from '@/src/lib/utils/currency';
import { computeProfitAndLoss, type ProfitLossSummary } from '@/src/lib/utils/finance';
import type {
  AnalyticsDeltaMetric,
  AnalyticsGranularity,
  AnalyticsPeriodRange,
  ComparisonMode,
  PnlTrendBucket,
  ReportComparisonRow,
} from '@/src/types/domain';

const PHNOM_PENH_OFFSET_MS = 7 * 60 * 60 * 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_KM = [
  'មករា',
  'កុម្ភៈ',
  'មីនា',
  'មេសា',
  'ឧសភា',
  'មិថុនា',
  'កក្កដា',
  'សីហា',
  'កញ្ញា',
  'តុលា',
  'វិច្ឆិកា',
  'ធ្នូ',
];

export interface BucketDescriptor {
  bucketKey: string;
  labelEn: string;
  labelKm: string;
}

export function isValidIsoDate(value: string | null | undefined): value is string {
  if (!value || !ISO_DATE_RE.test(value)) return false;
  const [yStr, mStr, dStr] = value.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function toPhnomPenhDateStr(input: string | Date): string {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (ISO_DATE_RE.test(trimmed)) return trimmed;
  }
  const dt = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dt.getTime())) {
    const fallback = new Date(Date.now() + PHNOM_PENH_OFFSET_MS);
    return fallback.toISOString().slice(0, 10);
  }
  const shifted = new Date(dt.getTime() + PHNOM_PENH_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function phnomPenhDateBoundsToUtcIso(fromDate: string, toDate: string): {
  fromIsoStart: string;
  toIsoEnd: string;
} {
  return {
    fromIsoStart: new Date(`${fromDate}T00:00:00.000+07:00`).toISOString(),
    toIsoEnd: new Date(`${toDate}T23:59:59.999+07:00`).toISOString(),
  };
}

function parseIsoDateParts(dateStr: string): [number, number, number] {
  const parts = dateStr.split('-');
  return [
    Number(parts[0] ?? 1970),
    Number(parts[1] ?? 1),
    Number(parts[2] ?? 1),
  ];
}

export function addDaysIsoDate(dateStr: string, days: number): string {
  const [y, m, d] = parseIsoDateParts(dateStr);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function daysInUtcMonth(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

export function shiftYearsIsoDate(dateStr: string, deltaYears: number): string {
  const [y, m, d] = parseIsoDateParts(dateStr);
  const targetYear = y + deltaYears;
  const maxDay = daysInUtcMonth(targetYear, m - 1);
  const clampedDay = Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

export function shiftMonthsIsoDate(dateStr: string, deltaMonths: number, snapEndOfMonth = false): string {
  const [y, m, d] = parseIsoDateParts(dateStr);
  const totalMonths = y * 12 + (m - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth0 = ((totalMonths % 12) + 12) % 12;
  const maxDay = daysInUtcMonth(targetYear, targetMonth0);
  const targetDay = snapEndOfMonth ? maxDay : Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth0 + 1).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

export function diffDaysInclusive(fromDate: string, toDate: string): number {
  const [fy, fm, fd] = parseIsoDateParts(fromDate);
  const [ty, tm, td] = parseIsoDateParts(toDate);
  const ms = Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd);
  return Math.max(1, Math.round(ms / 86_400_000) + 1);
}

export function resolveDefaultAnalyticsPeriod(
  granularity: AnalyticsGranularity,
  now: Date = new Date(),
): AnalyticsPeriodRange {
  const today = toPhnomPenhDateStr(now);
  const currentYear = Number(today.slice(0, 4));
  if (granularity === 'daily') {
    return {
      from: addDaysIsoDate(today, -29),
      to: today,
    };
  }
  if (granularity === 'monthly') {
    return {
      from: `${currentYear}-01-01`,
      to: `${currentYear}-12-31`,
    };
  }
  return {
    from: `${currentYear - 4}-01-01`,
    to: `${currentYear}-12-31`,
  };
}

export function resolveAnalyticsPeriod(params: {
  granularity: AnalyticsGranularity;
  from?: string | null;
  to?: string | null;
  now?: Date;
}): AnalyticsPeriodRange {
  const defaults = resolveDefaultAnalyticsPeriod(params.granularity, params.now);
  const fromValid = isValidIsoDate(params.from) ? params.from : null;
  const toValid = isValidIsoDate(params.to) ? params.to : null;

  let from = fromValid ?? defaults.from;
  let to = toValid ?? defaults.to;

  if (fromValid && !toValid) {
    to = toPhnomPenhDateStr(params.now ?? new Date());
    if (to < from) to = from;
  } else if (!fromValid && toValid) {
    from =
      params.granularity === 'daily'
        ? addDaysIsoDate(to, -29)
        : params.granularity === 'monthly'
          ? `${to.slice(0, 4)}-01-01`
          : `${Number(to.slice(0, 4)) - 4}-01-01`;
  }

  if (from > to) {
    return { from: to, to: from };
  }
  return { from, to };
}

export function resolveComparisonPeriod(params: {
  period: AnalyticsPeriodRange;
  compareMode: ComparisonMode;
  compareFrom?: string | null;
  compareTo?: string | null;
}): AnalyticsPeriodRange | null {
  if (params.compareMode === 'none') return null;

  if (params.compareMode === 'custom') {
    if (!isValidIsoDate(params.compareFrom) || !isValidIsoDate(params.compareTo)) {
      return null;
    }
    return params.compareFrom <= params.compareTo
      ? { from: params.compareFrom, to: params.compareTo }
      : { from: params.compareTo, to: params.compareFrom };
  }

  if (params.compareMode === 'year_over_year') {
    return {
      from: shiftYearsIsoDate(params.period.from, -1),
      to: shiftYearsIsoDate(params.period.to, -1),
    };
  }

  // previous_period — calendar-aware for full years & full months
  const { from, to } = params.period;
  const [fy, fm, fd] = parseIsoDateParts(from);
  const [ty, tm, td] = parseIsoDateParts(to);

  const isFullYears = fm === 1 && fd === 1 && tm === 12 && td === 31;
  if (isFullYears) {
    const yearSpan = ty - fy + 1;
    return {
      from: `${String(fy - yearSpan).padStart(4, '0')}-01-01`,
      to: `${String(fy - 1).padStart(4, '0')}-12-31`,
    };
  }

  const isFullMonths = fd === 1 && td === daysInUtcMonth(ty, tm - 1);
  if (isFullMonths) {
    const monthSpan = (ty - fy) * 12 + (tm - fm) + 1;
    return {
      from: shiftMonthsIsoDate(from, -monthSpan, false),
      to: shiftMonthsIsoDate(from, -1, true),
    };
  }

  const spanDays = diffDaysInclusive(from, to);
  const prevTo = addDaysIsoDate(from, -1);
  const prevFrom = addDaysIsoDate(prevTo, -(spanDays - 1));
  return { from: prevFrom, to: prevTo };
}

export function getBucketKeyFromDate(dateStr: string, granularity: AnalyticsGranularity): string {
  if (granularity === 'daily') return dateStr.slice(0, 10);
  if (granularity === 'monthly') return dateStr.slice(0, 7);
  return dateStr.slice(0, 4);
}

export function formatBucketDescriptor(
  bucketKey: string,
  granularity: AnalyticsGranularity,
  multiYear = false,
): BucketDescriptor {
  if (granularity === 'yearly') {
    return { bucketKey, labelEn: bucketKey, labelKm: bucketKey };
  }
  if (granularity === 'monthly') {
    const parts = bucketKey.split('-');
    const yStr = parts[0] ?? '0000';
    const mStr = parts[1] ?? '01';
    const mIdx = Math.max(0, Math.min(11, Number(mStr) - 1));
    const yrShort = yStr.slice(2);
    const monthEn = MONTHS_EN[mIdx] ?? 'Jan';
    const monthKm = MONTHS_KM[mIdx] ?? 'មករា';
    return {
      bucketKey,
      labelEn: multiYear ? `${monthEn} ${yrShort}` : monthEn,
      labelKm: multiYear ? `${monthKm} ${yrShort}` : monthKm,
    };
  }
  const parts = bucketKey.split('-');
  const mStr = parts[1] ?? '01';
  const dStr = parts[2] ?? '01';
  const mIdx = Math.max(0, Math.min(11, Number(mStr) - 1));
  const dayNum = String(Number(dStr));
  const monthEn = MONTHS_EN[mIdx] ?? 'Jan';
  const monthKm = MONTHS_KM[mIdx] ?? 'មករា';
  return {
    bucketKey,
    labelEn: `${monthEn} ${dayNum}`,
    labelKm: `${dayNum} ${monthKm}`,
  };
}

export function buildBucketRange(
  fromDate: string,
  toDate: string,
  granularity: AnalyticsGranularity,
): BucketDescriptor[] {
  const result: BucketDescriptor[] = [];

  if (granularity === 'yearly') {
    const startYear = Number(fromDate.slice(0, 4));
    const endYear = Math.min(startYear + 30, Number(toDate.slice(0, 4)));
    for (let y = startYear; y <= endYear; y += 1) {
      result.push(formatBucketDescriptor(String(y), 'yearly'));
    }
    return result;
  }

  if (granularity === 'monthly') {
    const startMonthKey = fromDate.slice(0, 7);
    const endMonthKey = toDate.slice(0, 7);
    const multiYear = startMonthKey.slice(0, 4) !== endMonthKey.slice(0, 4);
    let cursor = `${startMonthKey}-01`;
    let guard = 0;
    while (cursor.slice(0, 7) <= endMonthKey && guard < 120) {
      result.push(formatBucketDescriptor(cursor.slice(0, 7), 'monthly', multiYear));
      cursor = shiftMonthsIsoDate(cursor, 1, false);
      guard += 1;
    }
    return result;
  }

  let cursor = fromDate;
  let guard = 0;
  while (cursor <= toDate && guard < 400) {
    result.push(formatBucketDescriptor(cursor, 'daily'));
    cursor = addDaysIsoDate(cursor, 1);
    guard += 1;
  }
  return result;
}

export function computeAnalyticsDelta(current: number, previous: number): AnalyticsDeltaMetric {
  const curUnits = toUnits4(current);
  const prevUnits = toUnits4(previous);
  const deltaUsd = fromUnits4(curUnits - prevUnits);
  const prevUsd = fromUnits4(prevUnits);
  const curUsd = fromUnits4(curUnits);

  const deltaPct =
    prevUsd !== 0 ? roundUsd(((curUsd - prevUsd) / Math.abs(prevUsd)) * 100) : null;

  return {
    current: curUsd,
    previous: prevUsd,
    delta: deltaUsd,
    deltaPct,
  };
}

export function buildComparisonRow(params: {
  metricKey: string;
  labelEn: string;
  labelKm: string;
  format: 'currency_usd' | 'integer' | 'percent';
  currentValue: number;
  previousValue: number;
  higherIsBetter?: boolean;
}): ReportComparisonRow {
  const metric = computeAnalyticsDelta(params.currentValue, params.previousValue);
  return {
    metricKey: params.metricKey,
    labelEn: params.labelEn,
    labelKm: params.labelKm,
    format: params.format,
    currentValue: metric.current,
    previousValue: metric.previous,
    deltaValue: metric.delta,
    deltaPct: metric.deltaPct,
    higherIsBetter: params.higherIsBetter ?? true,
  };
}

export function parseGranularityParam(raw: unknown, fallback: AnalyticsGranularity = 'monthly'): AnalyticsGranularity {
  if (raw === 'daily' || raw === 'monthly' || raw === 'yearly') return raw;
  return fallback;
}

export function parseCompareModeParam(raw: unknown, fallback: ComparisonMode = 'none'): ComparisonMode {
  if (raw === 'none' || raw === 'previous_period' || raw === 'year_over_year' || raw === 'custom') {
    return raw;
  }
  return fallback;
}

export interface PnlAnalyticsRawInput {
  sales: Array<{
    id: string;
    total_usd: number | null;
    total_khr?: number | null;
    currency_code?: string | null;
    created_at: string;
  }>;
  saleItems: Array<{
    sale_id: string;
    quantity_pcs: number | null;
    cost_wac_usd_snapshot: number | null;
  }>;
  salesReturns: Array<{
    id: string;
    total_refund_usd: number | null;
    total_debt_reduction_usd: number | null;
    created_at: string;
  }>;
  salesReturnItems: Array<{
    sales_return_id: string;
    quantity_pcs: number | null;
    original_cost_wac_usd_snapshot: number | null;
  }>;
  costAdjustments: Array<{
    sold_cogs_impact_usd: number | null;
    remaining_inventory_impact_usd: number | null;
    approved_at: string | null;
  }>;
  expenses: Array<{
    amount_usd: number | null;
    expense_date: string;
  }>;
  journalExpenseLines: Array<{
    account_code: string;
    debit_usd: number | null;
    credit_usd: number | null;
    entry_date: string;
    source_type?: string | null;
    is_writeoff_extra?: boolean;
  }>;
}

interface BucketAccumulator {
  grossSalesUsd: number;
  grossSalesKhr: number;
  orderCount: number;
  manualRevenueAdjustmentUsd: number;
  historicalSalesCogsUsd: number;
  salesReturnsUsd: number;
  salesReturnCostRestoredUsd: number;
  soldCogsAdjUsd: number;
  otherCogsAdjUsd: number;
  remainingInvAdjUsd: number;
  operatingExpensesUsd: number;
  inventoryLossExpenseUsd: number;
  shippingExpenseUsd: number;
  additionalExpensesUsd: number;
}

function emptyAcc(): BucketAccumulator {
  return {
    grossSalesUsd: 0,
    grossSalesKhr: 0,
    orderCount: 0,
    manualRevenueAdjustmentUsd: 0,
    historicalSalesCogsUsd: 0,
    salesReturnsUsd: 0,
    salesReturnCostRestoredUsd: 0,
    soldCogsAdjUsd: 0,
    otherCogsAdjUsd: 0,
    remainingInvAdjUsd: 0,
    operatingExpensesUsd: 0,
    inventoryLossExpenseUsd: 0,
    shippingExpenseUsd: 0,
    additionalExpensesUsd: 0,
  };
}

export function buildPnlSeriesForPeriod(params: {
  period: AnalyticsPeriodRange;
  granularity: AnalyticsGranularity;
  raw: PnlAnalyticsRawInput;
}): {
  summary: ProfitLossSummary & { grossSalesKhr: number; orderCount: number };
  buckets: PnlTrendBucket[];
} {
  const descriptors = buildBucketRange(params.period.from, params.period.to, params.granularity);
  const accMap = new Map<string, BucketAccumulator>();
  for (const d of descriptors) {
    accMap.set(d.bucketKey, emptyAcc());
  }

  const saleBucket = new Map<string, string>();
  const returnBucket = new Map<string, string>();

  for (const s of params.raw.sales) {
    const ppDate = toPhnomPenhDateStr(s.created_at);
    if (ppDate < params.period.from || ppDate > params.period.to) continue;
    const key = getBucketKeyFromDate(ppDate, params.granularity);
    saleBucket.set(s.id, key);
    const acc = accMap.get(key);
    if (!acc) continue;
    acc.grossSalesUsd += Number(s.total_usd ?? 0);
    if (s.currency_code === 'KHR') {
      acc.grossSalesKhr += Number(s.total_khr ?? 0);
    }
    acc.orderCount += 1;
  }

  for (const it of params.raw.saleItems) {
    const key = saleBucket.get(it.sale_id);
    if (!key) continue;
    const acc = accMap.get(key);
    if (!acc) continue;
    acc.historicalSalesCogsUsd += Number(it.quantity_pcs ?? 0) * Number(it.cost_wac_usd_snapshot ?? 0);
  }

  for (const sr of params.raw.salesReturns) {
    const ppDate = toPhnomPenhDateStr(sr.created_at);
    if (ppDate < params.period.from || ppDate > params.period.to) continue;
    const key = getBucketKeyFromDate(ppDate, params.granularity);
    returnBucket.set(sr.id, key);
    const acc = accMap.get(key);
    if (!acc) continue;
    acc.salesReturnsUsd += Number(sr.total_refund_usd ?? 0) + Number(sr.total_debt_reduction_usd ?? 0);
  }

  for (const sri of params.raw.salesReturnItems) {
    const key = returnBucket.get(sri.sales_return_id);
    if (!key) continue;
    const acc = accMap.get(key);
    if (!acc) continue;
    acc.salesReturnCostRestoredUsd +=
      Number(sri.quantity_pcs ?? 0) * Number(sri.original_cost_wac_usd_snapshot ?? 0);
  }

  for (const ca of params.raw.costAdjustments) {
    if (!ca.approved_at) continue;
    const ppDate = toPhnomPenhDateStr(ca.approved_at);
    if (ppDate < params.period.from || ppDate > params.period.to) continue;
    const key = getBucketKeyFromDate(ppDate, params.granularity);
    const acc = accMap.get(key);
    if (!acc) continue;
    acc.soldCogsAdjUsd += Number(ca.sold_cogs_impact_usd ?? 0);
    acc.remainingInvAdjUsd += Number(ca.remaining_inventory_impact_usd ?? 0);
  }

  for (const ex of params.raw.expenses) {
    const ppDate = toPhnomPenhDateStr(ex.expense_date);
    if (ppDate < params.period.from || ppDate > params.period.to) continue;
    const key = getBucketKeyFromDate(ppDate, params.granularity);
    const acc = accMap.get(key);
    if (!acc) continue;
    acc.operatingExpensesUsd += Number(ex.amount_usd ?? 0);
  }

  for (const jl of params.raw.journalExpenseLines) {
    const ppDate = toPhnomPenhDateStr(jl.entry_date);
    if (ppDate < params.period.from || ppDate > params.period.to) continue;
    const key = getBucketKeyFromDate(ppDate, params.granularity);
    const acc = accMap.get(key);
    if (!acc) continue;
    const netDebit = Number(jl.debit_usd ?? 0) - Number(jl.credit_usd ?? 0);
    const sourceType = jl.source_type ?? null;
    if (jl.is_writeoff_extra || jl.account_code === '6030') {
      acc.shippingExpenseUsd += netDebit;
    } else if (jl.account_code === '6010' || jl.account_code === '6020') {
      acc.inventoryLossExpenseUsd += netDebit;
    } else if (jl.account_code === '5020') {
      if (!sourceType || sourceType === 'PURCHASE_RETURN' || sourceType === 'MANUAL_ADJUSTMENT') {
        acc.otherCogsAdjUsd += netDebit;
      }
    } else if (jl.account_code === '5010') {
      if (sourceType === 'MANUAL_ADJUSTMENT') {
        acc.otherCogsAdjUsd += netDebit;
      }
    } else if (jl.account_code === '6190') {
      if (!sourceType || sourceType === 'ADDITIONAL_CHARGE' || sourceType === 'MANUAL_ADJUSTMENT') {
        acc.additionalExpensesUsd += netDebit;
      }
    } else if (jl.account_code === '4010' || jl.account_code === '4020') {
      if (sourceType === 'MANUAL_ADJUSTMENT') {
        acc.manualRevenueAdjustmentUsd += -netDebit;
      }
    } else if (jl.account_code.startsWith('6') && sourceType === 'MANUAL_ADJUSTMENT') {
      acc.additionalExpensesUsd += netDebit;
    }
  }

  const totalAcc = emptyAcc();
  const buckets: PnlTrendBucket[] = descriptors.map((d) => {
    const acc = accMap.get(d.bucketKey) ?? emptyAcc();
    totalAcc.grossSalesUsd += acc.grossSalesUsd;
    totalAcc.grossSalesKhr += acc.grossSalesKhr;
    totalAcc.orderCount += acc.orderCount;
    totalAcc.manualRevenueAdjustmentUsd += acc.manualRevenueAdjustmentUsd;
    totalAcc.historicalSalesCogsUsd += acc.historicalSalesCogsUsd;
    totalAcc.salesReturnsUsd += acc.salesReturnsUsd;
    totalAcc.salesReturnCostRestoredUsd += acc.salesReturnCostRestoredUsd;
    totalAcc.soldCogsAdjUsd += acc.soldCogsAdjUsd;
    totalAcc.otherCogsAdjUsd += acc.otherCogsAdjUsd;
    totalAcc.remainingInvAdjUsd += acc.remainingInvAdjUsd;
    totalAcc.operatingExpensesUsd += acc.operatingExpensesUsd;
    totalAcc.inventoryLossExpenseUsd += acc.inventoryLossExpenseUsd;
    totalAcc.shippingExpenseUsd += acc.shippingExpenseUsd;
    totalAcc.additionalExpensesUsd += acc.additionalExpensesUsd;

    const pnl = computeProfitAndLoss({
      grossSalesUsd: acc.grossSalesUsd,
      salesReturnsUsd: acc.salesReturnsUsd,
      manualRevenueAdjustmentUsd: acc.manualRevenueAdjustmentUsd,
      historicalSalesCogsUsd: acc.historicalSalesCogsUsd,
      salesReturnCostRestoredUsd: acc.salesReturnCostRestoredUsd,
      postReceiptSoldCogsAdjustmentUsd: acc.soldCogsAdjUsd,
      otherCogsAdjustmentUsd: acc.otherCogsAdjUsd,
      postReceiptRemainingInventoryAdjustmentUsd: acc.remainingInvAdjUsd,
      operatingExpensesUsd: acc.operatingExpensesUsd,
      inventoryLossExpenseUsd: acc.inventoryLossExpenseUsd,
      shippingExpenseUsd: acc.shippingExpenseUsd,
      additionalExpensesUsd: acc.additionalExpensesUsd,
    });

    return {
      bucketKey: d.bucketKey,
      labelEn: d.labelEn,
      labelKm: d.labelKm,
      grossSalesUsd: pnl.grossSalesUsd,
      salesReturnsUsd: pnl.salesReturnsUsd,
      netRevenueUsd: pnl.netRevenueUsd,
      cogsUsd: pnl.totalCogsUsd,
      grossProfitUsd: pnl.grossProfitUsd,
      operatingExpensesUsd: pnl.operatingExpensesUsd,
      otherExpensesUsd: fromUnits4(
        toUnits4(pnl.inventoryLossExpenseUsd) +
          toUnits4(pnl.shippingExpenseUsd) +
          toUnits4(pnl.additionalExpensesUsd),
      ),
      totalExpensesUsd: pnl.totalExpensesUsd,
      netProfitUsd: pnl.netProfitUsd,
      grossMarginPct: pnl.grossMarginPct,
      orderCount: acc.orderCount,
    };
  });

  const periodPnl = computeProfitAndLoss({
    grossSalesUsd: totalAcc.grossSalesUsd,
    salesReturnsUsd: totalAcc.salesReturnsUsd,
    manualRevenueAdjustmentUsd: totalAcc.manualRevenueAdjustmentUsd,
    historicalSalesCogsUsd: totalAcc.historicalSalesCogsUsd,
    salesReturnCostRestoredUsd: totalAcc.salesReturnCostRestoredUsd,
    postReceiptSoldCogsAdjustmentUsd: totalAcc.soldCogsAdjUsd,
    otherCogsAdjustmentUsd: totalAcc.otherCogsAdjUsd,
    postReceiptRemainingInventoryAdjustmentUsd: totalAcc.remainingInvAdjUsd,
    operatingExpensesUsd: totalAcc.operatingExpensesUsd,
    inventoryLossExpenseUsd: totalAcc.inventoryLossExpenseUsd,
    shippingExpenseUsd: totalAcc.shippingExpenseUsd,
    additionalExpensesUsd: totalAcc.additionalExpensesUsd,
  });

  return {
    summary: {
      ...periodPnl,
      grossSalesKhr: Math.round(totalAcc.grossSalesKhr),
      orderCount: totalAcc.orderCount,
    },
    buckets,
  };
}

export function mergePnlComparisonBuckets(
  currentBuckets: PnlTrendBucket[],
  previousBuckets: PnlTrendBucket[] | null,
): PnlTrendBucket[] {
  if (!previousBuckets) return currentBuckets;
  return currentBuckets.map((cur, idx) => {
    const prev = previousBuckets[idx];
    return {
      ...cur,
      previous: prev
        ? {
            bucketKey: prev.bucketKey,
            labelEn: prev.labelEn,
            labelKm: prev.labelKm,
            netRevenueUsd: prev.netRevenueUsd,
            cogsUsd: prev.cogsUsd,
            grossProfitUsd: prev.grossProfitUsd,
            totalExpensesUsd: prev.totalExpensesUsd,
            netProfitUsd: prev.netProfitUsd,
            orderCount: prev.orderCount,
          }
        : null,
    };
  });
}

export function buildPnlComparisonRows(
  current: ProfitLossSummary & { orderCount?: number },
  previous: ProfitLossSummary & { orderCount?: number },
): ReportComparisonRow[] {
  return [
    buildComparisonRow({
      metricKey: 'grossSalesUsd',
      labelEn: 'Gross Sales Revenue',
      labelKm: 'ការលក់សរុប',
      format: 'currency_usd',
      currentValue: current.grossSalesUsd,
      previousValue: previous.grossSalesUsd,
      higherIsBetter: true,
    }),
    buildComparisonRow({
      metricKey: 'salesReturnsUsd',
      labelEn: 'Sales Returns & Allowances',
      labelKm: 'ការប្រគល់ទំនិញលក់ត្រឡប់',
      format: 'currency_usd',
      currentValue: current.salesReturnsUsd,
      previousValue: previous.salesReturnsUsd,
      higherIsBetter: false,
    }),
    buildComparisonRow({
      metricKey: 'netRevenueUsd',
      labelEn: 'Net Sales Revenue',
      labelKm: 'ចំណូលលក់សុទ្ធ',
      format: 'currency_usd',
      currentValue: current.netRevenueUsd,
      previousValue: previous.netRevenueUsd,
      higherIsBetter: true,
    }),
    buildComparisonRow({
      metricKey: 'totalCogsUsd',
      labelEn: 'Total COGS',
      labelKm: 'ថ្លៃដើមទំនិញលក់សរុប',
      format: 'currency_usd',
      currentValue: current.totalCogsUsd,
      previousValue: previous.totalCogsUsd,
      higherIsBetter: false,
    }),
    buildComparisonRow({
      metricKey: 'grossProfitUsd',
      labelEn: 'Gross Profit',
      labelKm: 'ប្រាក់ចំណេញដុល',
      format: 'currency_usd',
      currentValue: current.grossProfitUsd,
      previousValue: previous.grossProfitUsd,
      higherIsBetter: true,
    }),
    buildComparisonRow({
      metricKey: 'grossMarginPct',
      labelEn: 'Gross Margin (%)',
      labelKm: 'អត្រាប្រាក់ចំណេញដុល (%)',
      format: 'percent',
      currentValue: current.grossMarginPct,
      previousValue: previous.grossMarginPct,
      higherIsBetter: true,
    }),
    buildComparisonRow({
      metricKey: 'operatingExpensesUsd',
      labelEn: 'Operating Expenses',
      labelKm: 'ចំណាយប្រតិបត្តិការ',
      format: 'currency_usd',
      currentValue: current.operatingExpensesUsd,
      previousValue: previous.operatingExpensesUsd,
      higherIsBetter: false,
    }),
    buildComparisonRow({
      metricKey: 'totalExpensesUsd',
      labelEn: 'Total Operating & Other Expenses',
      labelKm: 'ចំណាយប្រតិបត្តិការ និងចំណាយផ្សេងៗសរុប',
      format: 'currency_usd',
      currentValue: current.totalExpensesUsd,
      previousValue: previous.totalExpensesUsd,
      higherIsBetter: false,
    }),
    buildComparisonRow({
      metricKey: 'netProfitUsd',
      labelEn: 'Net Profit / (Loss)',
      labelKm: 'ប្រាក់ចំណេញ / (ខាត) សុទ្ធ',
      format: 'currency_usd',
      currentValue: current.netProfitUsd,
      previousValue: previous.netProfitUsd,
      higherIsBetter: true,
    }),
    ...(typeof current.orderCount === 'number' && typeof previous.orderCount === 'number'
      ? [
          buildComparisonRow({
            metricKey: 'orderCount',
            labelEn: 'Completed Orders',
            labelKm: 'ចំនួនវិក្កយបត្រលក់',
            format: 'integer',
            currentValue: current.orderCount,
            previousValue: previous.orderCount,
            higherIsBetter: true,
          }),
        ]
      : []),
  ];
}

