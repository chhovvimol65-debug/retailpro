import { describe, expect, it } from 'vitest';
import {
  buildFullAllocationMap,
  computeDebtAgingBuckets,
  computeFinanceOverviewSummary,
  computeProfitAndLoss,
  convertTenderToUsd,
  validateJournalBalance,
  validatePaymentBalance,
} from '@/src/lib/utils/finance';

describe('RetailPro Phase 6 — Payments, Debt Aging & Double-Entry Ledger Logic', () => {
  it('converts USD and KHR tenders using active FX rate and rejects non-positive amounts', () => {
    const usd = convertTenderToUsd({ currencyCode: 'USD', amountOriginal: 25.5 }, 4100);
    expect(usd.amountUsd).toBe(25.5);
    expect(usd.amountOriginal).toBe(25.5);
    expect(usd.fxRateSnapshot).toBe(4100);

    const khr = convertTenderToUsd({ currencyCode: 'KHR', amountOriginal: 41000 }, 4100);
    expect(khr.amountOriginal).toBe(41000);
    expect(khr.amountUsd).toBe(10);

    expect(() =>
      convertTenderToUsd({ currencyCode: 'USD', amountOriginal: 0 }, 4100),
    ).toThrow(RangeError);
  });

  it('validates split-currency and partial multi-document payment allocations while blocking overpayment', () => {
    const valid = validatePaymentBalance({
      tendersUsd: [50, 10], // e.g., $50 USD + 41,000 KHR ($10)
      allocations: [
        { allocatedUsd: 40, remainingBalanceUsd: 100 },
        { allocatedUsd: 20, remainingBalanceUsd: 20 },
      ],
    });
    expect(valid.ok).toBe(true);
    expect(valid.totalTenderUsd).toBe(60);
    expect(valid.totalAllocatedUsd).toBe(60);

    const overpaid = validatePaymentBalance({
      tendersUsd: [35],
      allocations: [{ allocatedUsd: 35, remainingBalanceUsd: 30 }],
    });
    expect(overpaid.ok).toBe(false);
    expect(overpaid.reason).toBe('OVERPAYMENT');

    const mismatch = validatePaymentBalance({
      tendersUsd: [45],
      allocations: [{ allocatedUsd: 40, remainingBalanceUsd: 50 }],
    });
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reason).toBe('TENDER_MISMATCH');
  });

  it('categorizes open customer debt into 0-30, 31-60, 61-90, and 90+ day aging buckets', () => {
    const asOf = new Date('2026-11-26T00:00:00Z');
    const aging = computeDebtAgingBuckets(
      [
        { outstandingUsd: 100, createdAt: '2026-11-16T00:00:00Z' }, // 10 days -> 0-30
        { outstandingUsd: 200, createdAt: '2026-10-12T00:00:00Z' }, // 45 days -> 31-60
        { outstandingUsd: 300, createdAt: '2026-09-12T00:00:00Z' }, // 75 days -> 61-90
        { outstandingUsd: 400, createdAt: '2026-07-01T00:00:00Z' }, // 148 days -> 90+
      ],
      asOf,
    );

    expect(aging.bucket0To30Usd).toBe(100);
    expect(aging.bucket31To60Usd).toBe(200);
    expect(aging.bucket61To90Usd).toBe(300);
    expect(aging.bucketOver90Usd).toBe(400);
    expect(aging.totalOutstandingUsd).toBe(1000);
  });

  it('enforces balanced double-entry journal lines (Total Debit = Total Credit) and single-sided lines', () => {
    const balanced = validateJournalBalance([
      { accountCode: '1010', debitUsd: 120, creditUsd: 0 },
      { accountCode: '5010', debitUsd: 70, creditUsd: 0 },
      { accountCode: '4010', debitUsd: 0, creditUsd: 120 },
      { accountCode: '1200', debitUsd: 0, creditUsd: 70 },
    ]);
    expect(balanced.balanced).toBe(true);
    expect(balanced.totalDebitUsd).toBe(190);
    expect(balanced.totalCreditUsd).toBe(190);

    const unbalanced = validateJournalBalance([
      { accountCode: '6110', debitUsd: 100, creditUsd: 0 },
      { accountCode: '2030', debitUsd: 0, creditUsd: 90 },
    ]);
    expect(unbalanced.balanced).toBe(false);

    const twoSidedLine = validateJournalBalance([
      { accountCode: '1010', debitUsd: 50, creditUsd: 50 },
      { accountCode: '4010', debitUsd: 0, creditUsd: 0 },
    ]);
    expect(twoSidedLine.balanced).toBe(false);
  });

  it('computes P&L separating historical COGS, post-receipt sold COGS impact, and remaining inventory impact', () => {
    const pnl = computeProfitAndLoss({
      grossSalesUsd: 1000,
      salesReturnsUsd: 100,
      historicalSalesCogsUsd: 550,
      salesReturnCostRestoredUsd: 50,
      postReceiptSoldCogsAdjustmentUsd: 25,
      postReceiptRemainingInventoryAdjustmentUsd: 75,
      operatingExpensesUsd: 120,
      inventoryLossExpenseUsd: 30,
      shippingExpenseUsd: 15,
    });

    expect(pnl.netRevenueUsd).toBe(900);
    expect(pnl.historicalCogsUsd).toBe(500);
    expect(pnl.soldCogsAdjustmentUsd).toBe(25);
    expect(pnl.totalCogsUsd).toBe(525);
    expect(pnl.grossProfitUsd).toBe(375);
    expect(pnl.totalExpensesUsd).toBe(165);
    expect(pnl.netProfitUsd).toBe(210);
    // Remaining inventory adjustment is preserved for asset valuation and excluded from COGS expense
    expect(pnl.remainingInventoryAdjustmentUsd).toBe(75);
  });

  it('maintains exact integer-scaled balance across fractional journal lines and split tenders', () => {
    const journal = validateJournalBalance([
      { accountCode: '1010', debitUsd: 0.1, creditUsd: 0 },
      { accountCode: '1010', debitUsd: 0.2, creditUsd: 0 },
      { accountCode: '4010', debitUsd: 0, creditUsd: 0.3 },
    ]);
    expect(journal.balanced).toBe(true);
    expect(journal.totalDebitUsd).toBe(0.3);
    expect(journal.totalCreditUsd).toBe(0.3);

    const offByTinyUnit = validateJournalBalance([
      { accountCode: '1010', debitUsd: 33.33, creditUsd: 0 },
      { accountCode: '1010', debitUsd: 33.33, creditUsd: 0 },
      { accountCode: '1010', debitUsd: 33.33, creditUsd: 0 },
      { accountCode: '4010', debitUsd: 0, creditUsd: 100 },
    ]);
    expect(offByTinyUnit.balanced).toBe(false);

    const payment = validatePaymentBalance({
      tendersUsd: [33.33, 33.33, 33.34],
      allocations: [{ allocatedUsd: 100, remainingBalanceUsd: 100 }],
    });
    expect(payment.ok).toBe(true);
    expect(payment.totalTenderUsd).toBe(100);
    expect(payment.totalAllocatedUsd).toBe(100);
  });

  it('computes finance KPI overview summary and builds full obligation allocation maps', () => {
    const overview = computeFinanceOverviewSummary({
      customers: [
        { outstandingBalanceUsd: 120.25 },
        { outstandingBalanceUsd: 0 },
        { outstandingBalanceUsd: 79.75 },
      ],
      overallAging: {
        bucket0To30Usd: 100,
        bucket31To60Usd: 40,
        bucket61To90Usd: 20,
        bucketOver90Usd: 40,
        totalOutstandingUsd: 200,
      },
      suppliers: [{ outstandingBalanceUsd: 350.5 }, { outstandingBalanceUsd: 0 }],
      shipments: [{ outstandingUsd: 49.5 }],
      unpaidExpenses: [{ outstandingUsd: 25.1 }, { outstandingUsd: 14.9 }],
    });

    expect(overview).toEqual({
      totalCustomerReceivableUsd: 200,
      overdue90PlusUsd: 40,
      customerDebtCount: 2,
      totalSupplierPayableUsd: 350.5,
      totalShippingPayableUsd: 49.5,
      totalPayablesUsd: 400,
      supplierPayableCount: 1,
      unpaidExpensesUsd: 40,
      unpaidExpenseCount: 2,
    });

    const allocs = buildFullAllocationMap([
      { id: 'doc-1', outstandingUsd: 12.345 },
      { id: 'doc-2', outstandingUsd: 0 },
      { id: 'doc-3', outstandingUsd: 87.655 },
    ]);
    expect(allocs.allocationAmounts).toEqual({
      'doc-1': '12.35',
      'doc-3': '87.66',
    });
    expect(allocs.totalUsd).toBe(100);
  });
});
