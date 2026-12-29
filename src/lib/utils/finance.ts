import { fromUnits4, round4, roundKhr, roundUsd, toUnits4 } from '@/src/lib/utils/currency';
import type { CurrencyCode } from '@/src/types/domain';

export { round4 };

export interface TenderComputationInput {
  currencyCode: CurrencyCode;
  amountOriginal: number;
}

export interface TenderComputedOutput {
  currencyCode: CurrencyCode;
  amountOriginal: number;
  amountUsd: number;
  fxRateSnapshot: number;
}

export function convertTenderToUsd(
  input: TenderComputationInput,
  fxRateUsdToKhr: number,
): TenderComputedOutput {
  const fx = fxRateUsdToKhr > 0 ? fxRateUsdToKhr : 4100;
  if (!Number.isFinite(input.amountOriginal) || input.amountOriginal <= 0) {
    throw new RangeError('Tender amount must be strictly positive.');
  }

  const amountOriginalUnits = toUnits4(input.amountOriginal);
  const amountOriginal =
    input.currencyCode === 'KHR' ? roundKhr(input.amountOriginal) : fromUnits4(amountOriginalUnits);
  const amountUsd =
    input.currencyCode === 'KHR'
      ? fromUnits4(toUnits4(amountOriginal / fx))
      : fromUnits4(amountOriginalUnits);

  return {
    currencyCode: input.currencyCode,
    amountOriginal,
    amountUsd,
    fxRateSnapshot: fx,
  };
}

export function validatePaymentBalance(params: {
  tendersUsd: number[];
  allocations: Array<{ allocatedUsd: number; remainingBalanceUsd: number }>;
}): {
  ok: boolean;
  reason?: 'TENDER_MISMATCH' | 'OVERPAYMENT' | 'EMPTY';
  totalTenderUsd: number;
  totalAllocatedUsd: number;
} {
  const totalTenderUnits = params.tendersUsd.reduce((sum, v) => sum + toUnits4(v), 0);
  const totalAllocatedUnits = params.allocations.reduce(
    (sum, a) => sum + toUnits4(a.allocatedUsd),
    0,
  );
  const totalTenderUsd = fromUnits4(totalTenderUnits);
  const totalAllocatedUsd = fromUnits4(totalAllocatedUnits);

  if (totalTenderUnits <= 0 || totalAllocatedUnits <= 0) {
    return {
      ok: false,
      reason: 'EMPTY',
      totalTenderUsd,
      totalAllocatedUsd,
    };
  }

  for (const alloc of params.allocations) {
    const allocUnits = toUnits4(alloc.allocatedUsd);
    const remUnits = toUnits4(alloc.remainingBalanceUsd);
    if (allocUnits <= 0 || allocUnits > remUnits + 50) {
      return {
        ok: false,
        reason: 'OVERPAYMENT',
        totalTenderUsd,
        totalAllocatedUsd,
      };
    }
  }

  if (Math.abs(totalTenderUnits - totalAllocatedUnits) > 100) {
    return {
      ok: false,
      reason: 'TENDER_MISMATCH',
      totalTenderUsd,
      totalAllocatedUsd,
    };
  }

  return {
    ok: true,
    totalTenderUsd,
    totalAllocatedUsd,
  };
}

export interface DebtAgingBuckets {
  bucket0To30Usd: number;
  bucket31To60Usd: number;
  bucket61To90Usd: number;
  bucketOver90Usd: number;
  totalOutstandingUsd: number;
}

export function computeDebtAgingBuckets(
  items: Array<{ outstandingUsd: number; createdAt: string }>,
  asOfDate: Date = new Date(),
): DebtAgingBuckets {
  let u0To30 = 0;
  let u31To60 = 0;
  let u61To90 = 0;
  let uOver90 = 0;
  let uTotal = 0;

  const asOfMs = asOfDate.getTime();
  const dayMs = 86_400_000;

  for (const item of items) {
    const amtUnits = Math.max(0, toUnits4(item.outstandingUsd));
    if (amtUnits <= 0) continue;

    const createdMs = new Date(item.createdAt).getTime();
    const ageDays = Number.isFinite(createdMs)
      ? Math.max(0, Math.floor((asOfMs - createdMs) / dayMs))
      : 0;

    if (ageDays <= 30) {
      u0To30 += amtUnits;
    } else if (ageDays <= 60) {
      u31To60 += amtUnits;
    } else if (ageDays <= 90) {
      u61To90 += amtUnits;
    } else {
      uOver90 += amtUnits;
    }
    uTotal += amtUnits;
  }

  return {
    bucket0To30Usd: fromUnits4(u0To30),
    bucket31To60Usd: fromUnits4(u31To60),
    bucket61To90Usd: fromUnits4(u61To90),
    bucketOver90Usd: fromUnits4(uOver90),
    totalOutstandingUsd: fromUnits4(uTotal),
  };
}

export interface JournalLineInput {
  accountCode: string;
  debitUsd: number;
  creditUsd: number;
}

export function validateJournalBalance(lines: JournalLineInput[]): {
  balanced: boolean;
  totalDebitUsd: number;
  totalCreditUsd: number;
  reason?: string;
} {
  if (lines.length < 2) {
    return {
      balanced: false,
      totalDebitUsd: 0,
      totalCreditUsd: 0,
      reason: 'A journal entry requires at least 2 lines.',
    };
  }

  let totalDebitUnits = 0;
  let totalCreditUnits = 0;
  for (const line of lines) {
    const dUnits = toUnits4(line.debitUsd);
    const cUnits = toUnits4(line.creditUsd);
    if (dUnits < 0 || cUnits < 0 || (dUnits === 0 && cUnits === 0) || (dUnits > 0 && cUnits > 0)) {
      return {
        balanced: false,
        totalDebitUsd: fromUnits4(totalDebitUnits),
        totalCreditUsd: fromUnits4(totalCreditUnits),
        reason: 'Each line must have either positive debit or positive credit, never both.',
      };
    }
    totalDebitUnits += dUnits;
    totalCreditUnits += cUnits;
  }

  const balanced = totalDebitUnits > 0 && Math.abs(totalDebitUnits - totalCreditUnits) <= 1;
  return {
    balanced,
    totalDebitUsd: fromUnits4(totalDebitUnits),
    totalCreditUsd: fromUnits4(totalCreditUnits),
    ...(balanced ? {} : { reason: 'Total debit must equal total credit.' }),
  };
}

export interface ProfitLossInput {
  grossSalesUsd: number;
  salesReturnsUsd: number;
  manualRevenueAdjustmentUsd?: number;
  historicalSalesCogsUsd: number;
  salesReturnCostRestoredUsd: number;
  postReceiptSoldCogsAdjustmentUsd: number;
  otherCogsAdjustmentUsd?: number;
  postReceiptRemainingInventoryAdjustmentUsd: number;
  operatingExpensesUsd: number;
  inventoryLossExpenseUsd: number;
  shippingExpenseUsd: number;
  additionalExpensesUsd?: number;
}

export interface ProfitLossSummary {
  grossSalesUsd: number;
  salesReturnsUsd: number;
  manualRevenueAdjustmentUsd: number;
  netRevenueUsd: number;
  historicalCogsUsd: number;
  soldCogsAdjustmentUsd: number;
  otherCogsAdjustmentUsd: number;
  totalCogsUsd: number;
  grossProfitUsd: number;
  grossMarginPct: number;
  operatingExpensesUsd: number;
  inventoryLossExpenseUsd: number;
  shippingExpenseUsd: number;
  additionalExpensesUsd: number;
  totalExpensesUsd: number;
  netProfitUsd: number;
  remainingInventoryAdjustmentUsd: number;
}

export function computeProfitAndLoss(input: ProfitLossInput): ProfitLossSummary {
  const grossSalesUnits = toUnits4(input.grossSalesUsd);
  const salesReturnsUnits = toUnits4(input.salesReturnsUsd);
  const manualRevUnits = toUnits4(input.manualRevenueAdjustmentUsd ?? 0);
  const netRevenueUnits = grossSalesUnits - salesReturnsUnits + manualRevUnits;

  const historicalCogsUnits = Math.max(
    0,
    toUnits4(input.historicalSalesCogsUsd) - toUnits4(input.salesReturnCostRestoredUsd),
  );
  const soldCogsAdjustmentUnits = toUnits4(input.postReceiptSoldCogsAdjustmentUsd);
  const otherCogsAdjustmentUnits = toUnits4(input.otherCogsAdjustmentUsd ?? 0);
  const totalCogsUnits = historicalCogsUnits + soldCogsAdjustmentUnits + otherCogsAdjustmentUnits;

  const grossProfitUnits = netRevenueUnits - totalCogsUnits;
  const netRevenueUsd = fromUnits4(netRevenueUnits);
  const grossProfitUsd = fromUnits4(grossProfitUnits);
  const grossMarginPct =
    netRevenueUnits > 0 ? roundUsd((grossProfitUnits / netRevenueUnits) * 100) : 0;

  const operatingExpensesUnits = toUnits4(input.operatingExpensesUsd);
  const inventoryLossExpenseUnits = toUnits4(input.inventoryLossExpenseUsd);
  const shippingExpenseUnits = toUnits4(input.shippingExpenseUsd);
  const additionalExpensesUnits = toUnits4(input.additionalExpensesUsd ?? 0);
  const totalExpensesUnits =
    operatingExpensesUnits +
    inventoryLossExpenseUnits +
    shippingExpenseUnits +
    additionalExpensesUnits;
  const netProfitUnits = grossProfitUnits - totalExpensesUnits;

  return {
    grossSalesUsd: fromUnits4(grossSalesUnits),
    salesReturnsUsd: fromUnits4(salesReturnsUnits),
    manualRevenueAdjustmentUsd: fromUnits4(manualRevUnits),
    netRevenueUsd,
    historicalCogsUsd: fromUnits4(historicalCogsUnits),
    soldCogsAdjustmentUsd: fromUnits4(soldCogsAdjustmentUnits),
    otherCogsAdjustmentUsd: fromUnits4(otherCogsAdjustmentUnits),
    totalCogsUsd: fromUnits4(totalCogsUnits),
    grossProfitUsd,
    grossMarginPct,
    operatingExpensesUsd: fromUnits4(operatingExpensesUnits),
    inventoryLossExpenseUsd: fromUnits4(inventoryLossExpenseUnits),
    shippingExpenseUsd: fromUnits4(shippingExpenseUnits),
    additionalExpensesUsd: fromUnits4(additionalExpensesUnits),
    totalExpensesUsd: fromUnits4(totalExpensesUnits),
    netProfitUsd: fromUnits4(netProfitUnits),
    remainingInventoryAdjustmentUsd: fromUnits4(
      toUnits4(input.postReceiptRemainingInventoryAdjustmentUsd),
    ),
  };
}

export interface FinanceOverviewSummary {
  totalCustomerReceivableUsd: number;
  overdue90PlusUsd: number;
  customerDebtCount: number;
  totalSupplierPayableUsd: number;
  totalShippingPayableUsd: number;
  totalPayablesUsd: number;
  supplierPayableCount: number;
  unpaidExpensesUsd: number;
  unpaidExpenseCount: number;
}

export function computeFinanceOverviewSummary(params: {
  customers: Array<{ outstandingBalanceUsd: number }>;
  overallAging: DebtAgingBuckets | null;
  suppliers: Array<{ outstandingBalanceUsd: number }>;
  shipments: Array<{ outstandingUsd: number }>;
  unpaidExpenses: Array<{ outstandingUsd: number }>;
}): FinanceOverviewSummary {
  const custUnits = params.customers.reduce(
    (sum, c) => sum + Math.max(0, toUnits4(c.outstandingBalanceUsd)),
    0,
  );
  const supUnits = params.suppliers.reduce(
    (sum, s) => sum + Math.max(0, toUnits4(s.outstandingBalanceUsd)),
    0,
  );
  const shipUnits = params.shipments.reduce(
    (sum, s) => sum + Math.max(0, toUnits4(s.outstandingUsd)),
    0,
  );
  const expUnits = params.unpaidExpenses.reduce(
    (sum, e) => sum + Math.max(0, toUnits4(e.outstandingUsd)),
    0,
  );

  const totalCustomerReceivableUsd =
    params.overallAging && params.overallAging.totalOutstandingUsd > 0
      ? fromUnits4(toUnits4(params.overallAging.totalOutstandingUsd))
      : fromUnits4(custUnits);

  return {
    totalCustomerReceivableUsd,
    overdue90PlusUsd: fromUnits4(toUnits4(params.overallAging?.bucketOver90Usd ?? 0)),
    customerDebtCount: params.customers.filter((c) => toUnits4(c.outstandingBalanceUsd) > 0).length,
    totalSupplierPayableUsd: fromUnits4(supUnits),
    totalShippingPayableUsd: fromUnits4(shipUnits),
    totalPayablesUsd: fromUnits4(supUnits + shipUnits),
    supplierPayableCount: params.suppliers.filter((s) => toUnits4(s.outstandingBalanceUsd) > 0)
      .length,
    unpaidExpensesUsd: fromUnits4(expUnits),
    unpaidExpenseCount: params.unpaidExpenses.filter((e) => toUnits4(e.outstandingUsd) > 0).length,
  };
}

export function buildFullAllocationMap(
  obligations: Array<{ id: string; outstandingUsd: number }>,
): {
  allocationAmounts: Record<string, string>;
  totalUsd: number;
} {
  const allocationAmounts: Record<string, string> = {};
  let totalUnits = 0;

  for (const ob of obligations) {
    const units = Math.max(0, toUnits4(ob.outstandingUsd));
    if (units > 0) {
      const val = fromUnits4(units);
      allocationAmounts[ob.id] = val.toFixed(2);
      totalUnits += units;
    }
  }

  return {
    allocationAmounts,
    totalUsd: fromUnits4(totalUnits),
  };
}

