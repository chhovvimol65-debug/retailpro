import { describe, expect, it } from 'vitest';
import {
  addUnits4,
  fromCents,
  fromUnits4,
  mulQtyByUnits4,
  round4,
  roundKhr,
  roundUsd,
  subUnits4,
  sumCents,
  sumUnits4,
  toCents,
  toUnits4,
} from '@/src/lib/utils/currency';
import {
  computeDebtAgingBuckets,
  computeProfitAndLoss,
  convertTenderToUsd,
  validateJournalBalance,
  validatePaymentBalance,
} from '@/src/lib/utils/finance';
import {
  allocateCostDeterministically,
  computeBudgetAvailableUsd,
  computePostReceiptAdjustmentImpact,
  computeShippingResponsibility,
  computeWeightedAverageCost,
} from '@/src/lib/utils/purchasing';
import {
  evaluateJournalReconciliation,
  evaluateSalesArApReconciliation,
} from '@/src/lib/utils/reconciliation';
import { computeCashSessionBalances, computePosTotals } from '@/src/lib/utils/sales';

describe('D3: Integer Minor-Unit Money Math & Rounding Property Tests', () => {
  it('handles IEEE-754 edge cases (0.1 + 0.2, 1.005, 19.99 * 3, negative half-up) without float drift', () => {
    expect(round4(0.1 + 0.2)).toBe(0.3);
    expect(roundUsd(1.005)).toBe(1.01);
    expect(roundUsd(-1.005)).toBe(-1.01);
    expect(roundUsd(2.675)).toBe(2.68);
    expect(round4(19.99 * 3)).toBe(59.97);
    expect(roundKhr(4100.5)).toBe(4101);
    expect(toUnits4(0.0001) + toUnits4(0.0002)).toBe(3);
    expect(fromUnits4(toUnits4(123.4567))).toBe(123.4567);
    expect(fromCents(toCents(19.99) * 3)).toBe(59.97);
  });

  it('preserves exact conservation across deterministic cost allocations for arbitrary fractional totals', () => {
    const methods = ['BY_QTY', 'BY_VALUE', 'BY_WEIGHT'] as const;
    const totals = [0.01, 0.03, 1.005, 19.99, 100.01, 333.3333, 999.9999];
    const lines = [
      { id: 'l1', variantId: 'v1', qtyPcs: 3, purchaseValueUsd: 11.11, totalWeightKg: 0.7 },
      { id: 'l2', variantId: 'v2', qtyPcs: 7, purchaseValueUsd: 29.99, totalWeightKg: 1.3 },
      { id: 'l3', variantId: 'v3', qtyPcs: 11, purchaseValueUsd: 59.01, totalWeightKg: 2.1 },
    ];

    for (const total of totals) {
      for (const method of methods) {
        const allocated = allocateCostDeterministically(total, lines, method);
        const sumUnits = allocated.reduce((acc, row) => acc + toUnits4(row.allocatedUsd), 0);
        expect(sumUnits).toBe(toUnits4(total));
      }
    }
  });

  it('preserves shop + supplier shipping responsibility conservation for any percentage or fixed share', () => {
    for (const total of [0.01, 1.005, 33.33, 99.99, 250.1234]) {
      for (const pct of [0, 12.5, 33.3333, 50, 66.6667, 100]) {
        const res = computeShippingResponsibility({
          totalChargeUsd: total,
          responsibility: 'SHARED',
          shopSharePct: pct,
        });
        expect(toUnits4(res.shopShareUsd) + toUnits4(res.supplierShareUsd)).toBe(toUnits4(total));
      }
    }
  });

  it('keeps budget, WAC, and post-receipt adjustment impacts exact under 0.1/0.2 fractional arithmetic', () => {
    expect(computeBudgetAvailableUsd(100, 33.33, 66.67)).toBe(0);
    expect(computeBudgetAvailableUsd(0.3, 0.1, 0.2)).toBe(0);

    const wac = computeWeightedAverageCost({
      existingQtyPcs: 3,
      existingWacUsd: 10.1,
      addedQtyPcs: 3,
      landedUnitCostUsd: 10.2,
    });
    expect(wac.wacAfterUsd).toBe(10.15);

    const impact = computePostReceiptAdjustmentImpact({
      receivedQtyPcs: 10,
      currentRemainingQtyPcs: 4,
      oldUnitCostUsd: 0.1,
      newUnitCostUsd: 0.3,
    });
    expect(impact.remainingInventoryImpactUsd).toBe(0.8);
    expect(impact.soldCogsImpactUsd).toBe(1.2);
    expect(impact.totalImpactUsd).toBe(2);
    expect(
      toUnits4(impact.remainingInventoryImpactUsd) + toUnits4(impact.soldCogsImpactUsd),
    ).toBe(toUnits4(impact.totalImpactUsd));
  });

  it('preserves exact sum invariants across POS totals, cash sessions, debt aging, and P&L/reconciliation', () => {
    const pos = computePosTotals({
      items: [
        {
          variantId: 'v1',
          quantityPcs: 3,
          retailPriceUsd: 0.1,
          retailPriceKhr: 410,
          wholesalePriceUsd: 0.1,
          wholesalePriceKhr: 410,
        },
        {
          variantId: 'v2',
          quantityPcs: 2,
          retailPriceUsd: 0.2,
          retailPriceKhr: 820,
          wholesalePriceUsd: 0.2,
          wholesalePriceKhr: 820,
        },
      ],
      priceType: 'RETAIL',
      currencyCode: 'USD',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      fxRateUsdToKhr: 4100,
    });
    expect(pos.subtotalUsd).toBe(0.7);
    expect(pos.discountUsd).toBe(0.07);
    expect(pos.totalUsd).toBe(0.63);
    expect(toUnits4(pos.subtotalUsd) - toUnits4(pos.discountUsd)).toBe(toUnits4(pos.totalUsd));

    const cash = computeCashSessionBalances({
      openingUsd: 10.1,
      openingKhr: 41000,
      cashInUsd: 0.2,
      cashInKhr: 820,
      cashOutUsd: 0.3,
      cashOutKhr: 1230,
      actualUsd: 10,
      actualKhr: 40590,
    });
    expect(cash.expectedUsd).toBe(10);
    expect(cash.differenceUsd).toBe(0);

    const asOf = new Date('2026-12-09T00:00:00Z');
    const aging = computeDebtAgingBuckets(
      [
        { outstandingUsd: 0.1, createdAt: '2026-12-01T00:00:00Z' },
        { outstandingUsd: 0.2, createdAt: '2026-10-20T00:00:00Z' },
        { outstandingUsd: 0.3, createdAt: '2026-09-20T00:00:00Z' },
        { outstandingUsd: 0.4, createdAt: '2026-07-01T00:00:00Z' },
      ],
      asOf,
    );
    expect(aging.totalOutstandingUsd).toBe(1);
    expect(
      toUnits4(aging.bucket0To30Usd) +
        toUnits4(aging.bucket31To60Usd) +
        toUnits4(aging.bucket61To90Usd) +
        toUnits4(aging.bucketOver90Usd),
    ).toBe(toUnits4(aging.totalOutstandingUsd));

    const pnl = computeProfitAndLoss({
      grossSalesUsd: 0.3,
      salesReturnsUsd: 0.1,
      historicalSalesCogsUsd: 0.15,
      salesReturnCostRestoredUsd: 0.05,
      postReceiptSoldCogsAdjustmentUsd: 0.01,
      postReceiptRemainingInventoryAdjustmentUsd: 0.02,
      operatingExpensesUsd: 0.02,
      inventoryLossExpenseUsd: 0.01,
      shippingExpenseUsd: 0.01,
    });
    expect(pnl.netRevenueUsd).toBe(0.2);
    expect(pnl.totalCogsUsd).toBe(0.11);
    expect(pnl.grossProfitUsd).toBe(0.09);
    expect(pnl.totalExpensesUsd).toBe(0.04);
    expect(pnl.netProfitUsd).toBe(0.05);

    const jr = evaluateJournalReconciliation([
      {
        id: 'j1',
        entryNumber: 'JE-1',
        status: 'POSTED',
        lines: [
          { debitUsd: 0.1, creditUsd: 0 },
          { debitUsd: 0.2, creditUsd: 0 },
          { debitUsd: 0, creditUsd: 0.3 },
        ],
      },
    ]);
    expect(jr.balanced).toBe(true);
    expect(jr.varianceUsd).toBe(0);

    const arAp = evaluateSalesArApReconciliation(
      [{ id: 's1', invoiceNumber: 'INV-1', status: 'PARTIAL_PAID', totalUsd: 0.3, paidUsd: 0.1, outstandingUsd: 0.2 }],
      [{ id: 'c1', balanceUsd: 0.2 }],
      [{ id: 'sup1', balanceUsd: 0.3 }],
    );
    expect(arAp.healthy).toBe(true);
    expect(arAp.totalSaleOutstandingUsd).toBe(0.2);

    const jeBal = validateJournalBalance([
      { accountCode: '1010', debitUsd: 19.99, creditUsd: 0 },
      { accountCode: '1010', debitUsd: 19.99, creditUsd: 0 },
      { accountCode: '1010', debitUsd: 19.99, creditUsd: 0 },
      { accountCode: '4010', debitUsd: 0, creditUsd: 59.97 },
    ]);
    expect(jeBal.balanced).toBe(true);

    const payBal = validatePaymentBalance({
      tendersUsd: [0.1, 0.2],
      allocations: [{ allocatedUsd: 0.3, remainingBalanceUsd: 0.3 }],
    });
    expect(payBal.ok).toBe(true);
  });

  it('table-driven: handles .005 / .00005 boundaries, KHR half-up, and large amounts cleanly', () => {
    const usd2Cases: Array<[number, number]> = [
      [0.005, 0.01],
      [-0.005, -0.01],
      [1.005, 1.01],
      [2.675, 2.68],
      [1000.005, 1000.01],
      [99999.005, 99999.01],
      [1000000.005, 1000000.01],
      [-1000000.005, -1000000.01],
      [9999999.99, 9999999.99],
    ];
    for (const [input, expected] of usd2Cases) {
      expect(fromCents(toCents(input))).toBe(expected);
      expect(roundUsd(input)).toBe(expected);
    }

    const usd4Cases: Array<[number, number]> = [
      [0.00005, 0.0001],
      [-0.00005, -0.0001],
      [1.23455, 1.2346],
      [100000.00005, 100000.0001],
      [-100000.00005, -100000.0001],
      [9999999.9999, 9999999.9999],
    ];
    for (const [input, expected] of usd4Cases) {
      expect(fromUnits4(toUnits4(input))).toBe(expected);
      expect(round4(input)).toBe(expected);
    }

    const khrCases: Array<[number, number]> = [
      [0.5, 1],
      [-0.5, -1],
      [4100.5, 4101],
      [-4100.5, -4101],
      [41000000000.5, 41000000001],
    ];
    for (const [input, expected] of khrCases) {
      expect(roundKhr(input)).toBe(expected);
    }

    expect(addUnits4(0.1, 0.2)).toBe(0.3);
    expect(subUnits4(1000000.005, 0.005)).toBe(1000000);
    expect(mulQtyByUnits4(3, 19.99)).toBe(59.97);
    expect(mulQtyByUnits4(7, 1.005)).toBe(7.035);
    expect(sumUnits4([0.1, 0.2, 1000000.0001, -0.0001])).toBe(1000000.3);
    expect(sumCents([19.99, 19.99, 19.99, 1000000.03])).toBe(1000060);
  });

  it('table-driven: maintains KHR -> USD -> POS/Tender parity without rounding drift', () => {
    const converted = convertTenderToUsd({ currencyCode: 'KHR', amountOriginal: 10000 }, 4100);
    expect(converted.amountOriginal).toBe(10000);
    expect(converted.amountUsd).toBe(2.439);

    const pos = computePosTotals({
      items: [
        {
          variantId: 'v-khr',
          quantityPcs: 1,
          retailPriceUsd: 0,
          retailPriceKhr: 10000,
          wholesalePriceUsd: 0,
          wholesalePriceKhr: 10000,
        },
      ],
      priceType: 'RETAIL',
      currencyCode: 'KHR',
      discountType: 'NONE',
      discountValue: 0,
      fxRateUsdToKhr: 4100,
    });
    expect(pos.totalUsd).toBe(converted.amountUsd);
    expect(pos.totalKhr).toBe(10000);

    const splitTenders = Array.from({ length: 10 }, () =>
      convertTenderToUsd({ currencyCode: 'KHR', amountOriginal: 1000 }, 4100).amountUsd,
    );
    expect(sumUnits4(splitTenders)).toBe(converted.amountUsd);

    const payBal = validatePaymentBalance({
      tendersUsd: splitTenders,
      allocations: [{ allocatedUsd: pos.totalUsd, remainingBalanceUsd: pos.totalUsd }],
    });
    expect(payBal.ok).toBe(true);
    expect(payBal.totalTenderUsd).toBe(payBal.totalAllocatedUsd);
  });

  it('property-style (seeded): integer minor-unit paths match legacy round4 within <= 1 minor unit with zero float drift', () => {
    // Deterministic Mulberry32 PRNG for reproducible property checks
    let seed = 0x5f3759df;
    const nextRand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const fxRates = [4000, 4050, 4100, 4125, 4200];

    // 1. Line totals & WAC * qty: mulQtyByUnits4 vs legacy round4(qty * unitCost)
    for (let i = 0; i < 400; i += 1) {
      const qty = 1 + Math.floor(nextRand() * 250);
      const unitUnits4 = 1 + Math.floor(nextRand() * 500_000_000); // $0.0001 to $50,000.0000
      const unitCost = fromUnits4(unitUnits4);

      const newTotal = mulQtyByUnits4(qty, unitCost);
      const legacyTotal = round4(qty * unitCost);

      expect(toUnits4(newTotal)).toBe(qty * unitUnits4);
      expect(Math.abs(toUnits4(newTotal) - toUnits4(legacyTotal))).toBeLessThanOrEqual(1);
    }

    // 2. Invoice/tender/ledger array sums: sumUnits4 & sumCents vs legacy float sums
    for (let i = 0; i < 400; i += 1) {
      const count = 2 + Math.floor(nextRand() * 12);
      const items4: number[] = [];
      const items2: number[] = [];
      let expectedUnits4 = 0;
      let expectedCents = 0;

      for (let j = 0; j < count; j += 1) {
        const u4 = Math.floor(nextRand() * 100_000_000) - 20_000_000;
        const c2 = Math.floor(nextRand() * 1_000_000) - 200_000;
        items4.push(fromUnits4(u4));
        items2.push(fromCents(c2));
        expectedUnits4 += u4;
        expectedCents += c2;
      }

      const newSum4 = sumUnits4(items4);
      const legacySum4 = round4(items4.reduce((a, b) => a + b, 0));
      expect(toUnits4(newSum4)).toBe(expectedUnits4);
      expect(Math.abs(toUnits4(newSum4) - toUnits4(legacySum4))).toBeLessThanOrEqual(1);

      const newSum2 = sumCents(items2);
      const legacySum2 = roundUsd(items2.reduce((a, b) => a + b, 0));
      expect(toCents(newSum2)).toBe(expectedCents);
      expect(Math.abs(toCents(newSum2) - toCents(legacySum2))).toBeLessThanOrEqual(1);
    }

    // 3. convertTenderToUsd (USD & KHR) vs legacy round4 expressions
    for (let i = 0; i < 400; i += 1) {
      const fx = fxRates[i % fxRates.length]!;
      const isKhr = i % 2 === 0;
      if (isKhr) {
        const rawKhr = 100 + Math.floor(nextRand() * 50_000_000) + (i % 5 === 0 ? 0.5 : 0);
        const converted = convertTenderToUsd({ currencyCode: 'KHR', amountOriginal: rawKhr }, fx);
        const legacyOriginal = roundKhr(rawKhr);
        const legacyUsd = round4(legacyOriginal / fx);
        expect(converted.amountOriginal).toBe(legacyOriginal);
        expect(Math.abs(toUnits4(converted.amountUsd) - toUnits4(legacyUsd))).toBeLessThanOrEqual(1);
      } else {
        const rawUsd = fromUnits4(1 + Math.floor(nextRand() * 50_000_000));
        const converted = convertTenderToUsd({ currencyCode: 'USD', amountOriginal: rawUsd }, fx);
        const legacyUsd = round4(rawUsd);
        expect(converted.amountOriginal).toBe(legacyUsd);
        expect(converted.amountUsd).toBe(legacyUsd);
      }
    }
  });
});
