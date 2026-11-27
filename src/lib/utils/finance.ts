import { roundKhr, roundUsd } from '@/src/lib/utils/currency';
import type { CurrencyCode } from '@/src/types/domain';

export function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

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

  const amountOriginal =
    input.currencyCode === 'KHR' ? roundKhr(input.amountOriginal) : round4(input.amountOriginal);
  const amountUsd =
    input.currencyCode === 'KHR' ? round4(amountOriginal / fx) : round4(amountOriginal);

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
  const totalTenderUsd = round4(params.tendersUsd.reduce((sum, v) => sum + v, 0));
  const totalAllocatedUsd = round4(
    params.allocations.reduce((sum, a) => sum + a.allocatedUsd, 0),
  );

  if (totalTenderUsd <= 0 || totalAllocatedUsd <= 0) {
    return {
      ok: false,
      reason: 'EMPTY',
      totalTenderUsd,
      totalAllocatedUsd,
    };
  }

  for (const alloc of params.allocations) {
    if (alloc.allocatedUsd <= 0 || alloc.allocatedUsd > alloc.remainingBalanceUsd + 0.005) {
      return {
        ok: false,
        reason: 'OVERPAYMENT',
        totalTenderUsd,
        totalAllocatedUsd,
      };
    }
  }

  if (Math.abs(totalTenderUsd - totalAllocatedUsd) > 0.01) {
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
  const buckets: DebtAgingBuckets = {
    bucket0To30Usd: 0,
    bucket31To60Usd: 0,
    bucket61To90Usd: 0,
    bucketOver90Usd: 0,
    totalOutstandingUsd: 0,
  };

  const asOfMs = asOfDate.getTime();
  const dayMs = 86_400_000;

  for (const item of items) {
    const amt = Math.max(0, round4(item.outstandingUsd));
    if (amt <= 0) continue;

    const createdMs = new Date(item.createdAt).getTime();
    const ageDays = Number.isFinite(createdMs)
      ? Math.max(0, Math.floor((asOfMs - createdMs) / dayMs))
      : 0;

    if (ageDays <= 30) {
      buckets.bucket0To30Usd = round4(buckets.bucket0To30Usd + amt);
    } else if (ageDays <= 60) {
      buckets.bucket31To60Usd = round4(buckets.bucket31To60Usd + amt);
    } else if (ageDays <= 90) {
      buckets.bucket61To90Usd = round4(buckets.bucket61To90Usd + amt);
    } else {
      buckets.bucketOver90Usd = round4(buckets.bucketOver90Usd + amt);
    }
    buckets.totalOutstandingUsd = round4(buckets.totalOutstandingUsd + amt);
  }

  return buckets;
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

  let totalDebit = 0;
  let totalCredit = 0;
  for (const line of lines) {
    const d = round4(line.debitUsd);
    const c = round4(line.creditUsd);
    if (d < 0 || c < 0 || (d === 0 && c === 0) || (d > 0 && c > 0)) {
      return {
        balanced: false,
        totalDebitUsd: round4(totalDebit),
        totalCreditUsd: round4(totalCredit),
        reason: 'Each line must have either positive debit or positive credit, never both.',
      };
    }
    totalDebit = round4(totalDebit + d);
    totalCredit = round4(totalCredit + c);
  }

  const balanced = totalDebit > 0 && Math.abs(totalDebit - totalCredit) <= 0.0001;
  return {
    balanced,
    totalDebitUsd: totalDebit,
    totalCreditUsd: totalCredit,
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
  const grossSalesUsd = round4(input.grossSalesUsd);
  const salesReturnsUsd = round4(input.salesReturnsUsd);
  const netRevenueUsd = round4(grossSalesUsd - salesReturnsUsd);

  const historicalCogsUsd = round4(
    Math.max(0, input.historicalSalesCogsUsd - input.salesReturnCostRestoredUsd),
  );
  const soldCogsAdjustmentUsd = round4(input.postReceiptSoldCogsAdjustmentUsd);
  const totalCogsUsd = round4(historicalCogsUsd + soldCogsAdjustmentUsd);

  const grossProfitUsd = round4(netRevenueUsd - totalCogsUsd);
  const grossMarginPct =
    netRevenueUsd > 0 ? roundUsd((grossProfitUsd / netRevenueUsd) * 100) : 0;

  const operatingExpensesUsd = round4(input.operatingExpensesUsd);
  const inventoryLossExpenseUsd = round4(input.inventoryLossExpenseUsd);
  const shippingExpenseUsd = round4(input.shippingExpenseUsd);
  const totalExpensesUsd = round4(
    operatingExpensesUsd + inventoryLossExpenseUsd + shippingExpenseUsd,
  );
  const netProfitUsd = round4(grossProfitUsd - totalExpensesUsd);

  return {
    grossSalesUsd,
    salesReturnsUsd,
    netRevenueUsd,
    historicalCogsUsd,
    soldCogsAdjustmentUsd,
    totalCogsUsd,
    grossProfitUsd,
    grossMarginPct,
    operatingExpensesUsd,
    inventoryLossExpenseUsd,
    shippingExpenseUsd,
    totalExpensesUsd,
    netProfitUsd,
    remainingInventoryAdjustmentUsd: round4(input.postReceiptRemainingInventoryAdjustmentUsd),
  };
}
