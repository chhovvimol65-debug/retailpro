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
  historicalSalesCogsUsd: number;
  salesReturnCostRestoredUsd: number;
  postReceiptSoldCogsAdjustmentUsd: number;
  postReceiptRemainingInventoryAdjustmentUsd: number;
  operatingExpensesUsd: number;
  inventoryLossExpenseUsd: number;
  shippingExpenseUsd: number;
}

export interface ProfitLossSummary {
  grossSalesUsd: number;
  salesReturnsUsd: number;
  netRevenueUsd: number;
  historicalCogsUsd: number;
  soldCogsAdjustmentUsd: number;
  totalCogsUsd: number;
  grossProfitUsd: number;
  grossMarginPct: number;
  operatingExpensesUsd: number;
  inventoryLossExpenseUsd: number;
  shippingExpenseUsd: number;
  totalExpensesUsd: number;
  netProfitUsd: number;
  remainingInventoryAdjustmentUsd: number;
}

export function computeProfitAndLoss(input: ProfitLossInput): ProfitLossSummary {
  const grossSalesUnits = toUnits4(input.grossSalesUsd);
  const salesReturnsUnits = toUnits4(input.salesReturnsUsd);
  const netRevenueUnits = grossSalesUnits - salesReturnsUnits;

  const historicalCogsUnits = Math.max(
    0,
    toUnits4(input.historicalSalesCogsUsd) - toUnits4(input.salesReturnCostRestoredUsd),
  );
  const soldCogsAdjustmentUnits = toUnits4(input.postReceiptSoldCogsAdjustmentUsd);
  const totalCogsUnits = historicalCogsUnits + soldCogsAdjustmentUnits;

  const grossProfitUnits = netRevenueUnits - totalCogsUnits;
  const netRevenueUsd = fromUnits4(netRevenueUnits);
  const grossProfitUsd = fromUnits4(grossProfitUnits);
  const grossMarginPct =
    netRevenueUnits > 0 ? roundUsd((grossProfitUnits / netRevenueUnits) * 100) : 0;

  const operatingExpensesUnits = toUnits4(input.operatingExpensesUsd);
  const inventoryLossExpenseUnits = toUnits4(input.inventoryLossExpenseUsd);
  const shippingExpenseUnits = toUnits4(input.shippingExpenseUsd);
  const totalExpensesUnits =
    operatingExpensesUnits + inventoryLossExpenseUnits + shippingExpenseUnits;
  const netProfitUnits = grossProfitUnits - totalExpensesUnits;

  return {
    grossSalesUsd: fromUnits4(grossSalesUnits),
    salesReturnsUsd: fromUnits4(salesReturnsUnits),
    netRevenueUsd,
    historicalCogsUsd: fromUnits4(historicalCogsUnits),
    soldCogsAdjustmentUsd: fromUnits4(soldCogsAdjustmentUnits),
    totalCogsUsd: fromUnits4(totalCogsUnits),
    grossProfitUsd,
    grossMarginPct,
    operatingExpensesUsd: fromUnits4(operatingExpensesUnits),
    inventoryLossExpenseUsd: fromUnits4(inventoryLossExpenseUnits),
    shippingExpenseUsd: fromUnits4(shippingExpenseUnits),
    totalExpensesUsd: fromUnits4(totalExpensesUnits),
    netProfitUsd: fromUnits4(netProfitUnits),
    remainingInventoryAdjustmentUsd: fromUnits4(
      toUnits4(input.postReceiptRemainingInventoryAdjustmentUsd),
    ),
  };
}
