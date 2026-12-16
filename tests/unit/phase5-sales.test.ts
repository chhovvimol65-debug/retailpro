import { describe, expect, it } from 'vitest';
import {
  computeAvailableCreditUsd,
  computeCashSessionBalances,
  computePosTotals,
  evaluateVoidThreshold,
  validateRoleDiscountCap,
} from '@/src/lib/utils/sales';

describe('RetailPro Phase 5 — POS, Customer Credit, Cash Session & Void Domain Logic', () => {
  it('computes Available Credit = Credit Limit - Outstanding Balance (floored at 0)', () => {
    expect(computeAvailableCreditUsd(500, 125.5)).toBe(374.5);
    expect(computeAvailableCreditUsd(200, 250)).toBe(0);
  });

  it('computes Retail and Wholesale POS totals with percentage and fixed USD/KHR discounts', () => {
    const items = [
      {
        variantId: 'v1',
        quantityPcs: 2,
        retailPriceUsd: 25,
        retailPriceKhr: 102500,
        wholesalePriceUsd: 20,
        wholesalePriceKhr: 82000,
      },
      {
        variantId: 'v2',
        quantityPcs: 1,
        retailPriceUsd: 10,
        retailPriceKhr: 41000,
        wholesalePriceUsd: 8,
        wholesalePriceKhr: 32800,
      },
    ];

    const retailPct = computePosTotals({
      items,
      priceType: 'RETAIL',
      currencyCode: 'USD',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      fxRateUsdToKhr: 4100,
    });
    expect(retailPct.subtotalUsd).toBe(60);
    expect(retailPct.discountUsd).toBe(6);
    expect(retailPct.totalUsd).toBe(54);
    expect(retailPct.totalKhr).toBe(221400);

    const wholesaleFixedKhr = computePosTotals({
      items,
      priceType: 'WHOLESALE',
      currencyCode: 'KHR',
      discountType: 'FIXED_AMOUNT',
      discountValue: 8200,
      fxRateUsdToKhr: 4100,
    });
    expect(wholesaleFixedKhr.subtotalUsd).toBe(48);
    expect(wholesaleFixedKhr.discountUsd).toBe(2);
    expect(wholesaleFixedKhr.totalUsd).toBe(46);
    expect(wholesaleFixedKhr.totalKhr).toBe(188600);
  });

  it('enforces role discount caps across both percentage and USD maximums', () => {
    expect(
      validateRoleDiscountCap({
        subtotalUsd: 100,
        discountUsd: 10,
        maxDiscountPct: 10,
        maxDiscountUsd: 20,
      }),
    ).toEqual({ allowed: true, effectivePct: 10 });

    expect(
      validateRoleDiscountCap({
        subtotalUsd: 100,
        discountUsd: 15,
        maxDiscountPct: 10,
        maxDiscountUsd: 50,
      }).allowed,
    ).toBe(false);

    expect(
      validateRoleDiscountCap({
        subtotalUsd: 1000,
        discountUsd: 40,
        maxDiscountPct: 10,
        maxDiscountUsd: 25,
      }).allowed,
    ).toBe(false);
  });

  it('reconciles USD and KHR cash session balances independently', () => {
    const res = computeCashSessionBalances({
      openingUsd: 100,
      openingKhr: 400000,
      cashInUsd: 85.5,
      cashInKhr: 120000,
      cashOutUsd: 15,
      cashOutKhr: 20000,
      actualUsd: 170,
      actualKhr: 505000,
    });

    expect(res).toEqual({
      expectedUsd: 170.5,
      expectedKhr: 500000,
      differenceUsd: -0.5,
      differenceKhr: 5000,
    });
  });

  it('evaluates sale void threshold rules for Manager vs Admin', () => {
    expect(
      evaluateVoidThreshold({
        saleTotalUsd: 8,
        autoApproveMaxUsd: 10,
        requiresAdminAboveUsd: 50,
        actorRoleKey: 'manager',
      }),
    ).toEqual({ canAutoExecute: true, requiresAdminApproval: false });

    expect(
      evaluateVoidThreshold({
        saleTotalUsd: 30,
        autoApproveMaxUsd: 10,
        requiresAdminAboveUsd: 50,
        actorRoleKey: 'manager',
      }),
    ).toEqual({ canAutoExecute: false, requiresAdminApproval: false });

    expect(
      evaluateVoidThreshold({
        saleTotalUsd: 120,
        autoApproveMaxUsd: 10,
        requiresAdminAboveUsd: 50,
        actorRoleKey: 'manager',
      }),
    ).toEqual({ canAutoExecute: false, requiresAdminApproval: true });

    expect(
      evaluateVoidThreshold({
        saleTotalUsd: 120,
        autoApproveMaxUsd: 200,
        requiresAdminAboveUsd: 50,
        actorRoleKey: 'admin',
      }),
    ).toEqual({ canAutoExecute: true, requiresAdminApproval: true });

    expect(
      evaluateVoidThreshold({
        saleTotalUsd: 500,
        autoApproveMaxUsd: 0,
        requiresAdminAboveUsd: 50,
        actorRoleKey: 'admin',
      }),
    ).toEqual({ canAutoExecute: true, requiresAdminApproval: true });
  });

  it('avoids IEEE-754 floating-point drift across fractional prices, multi-item sums, and cash reconciliation', () => {
    const calc = computePosTotals({
      items: [
        {
          variantId: 'v1',
          quantityPcs: 3,
          retailPriceUsd: 19.99,
          retailPriceKhr: 81959,
          wholesalePriceUsd: 15,
          wholesalePriceKhr: 61500,
        },
        {
          variantId: 'v2',
          quantityPcs: 1,
          retailPriceUsd: 0.1,
          retailPriceKhr: 410,
          wholesalePriceUsd: 0.1,
          wholesalePriceKhr: 410,
        },
        {
          variantId: 'v3',
          quantityPcs: 1,
          retailPriceUsd: 0.2,
          retailPriceKhr: 820,
          wholesalePriceUsd: 0.2,
          wholesalePriceKhr: 820,
        },
      ],
      priceType: 'RETAIL',
      currencyCode: 'USD',
      discountType: 'FIXED_AMOUNT',
      discountValue: 0.3,
      fxRateUsdToKhr: 4100,
    });

    expect(calc.lines[0]?.lineTotalUsd).toBe(59.97);
    expect(calc.subtotalUsd).toBe(60.27);
    expect(calc.discountUsd).toBe(0.3);
    expect(calc.totalUsd).toBe(59.97);

    const session = computeCashSessionBalances({
      openingUsd: 0.1,
      openingKhr: 0,
      cashInUsd: 0.2,
      cashInKhr: 0,
      cashOutUsd: 0.3,
      cashOutKhr: 0,
      actualUsd: 0,
      actualKhr: 0,
    });
    expect(session.expectedUsd).toBe(0);
    expect(session.differenceUsd).toBe(0);
  });

  it('computes additive per-item (% and fixed USD/KHR) discounts stacked with invoice-level discounts', () => {
    const items = [
      {
        variantId: 'v1',
        quantityPcs: 2,
        retailPriceUsd: 15,
        retailPriceKhr: 61500,
        wholesalePriceUsd: 12,
        wholesalePriceKhr: 49200,
        discountType: 'PERCENTAGE' as const,
        discountValue: 10, // 10% off $30.00 = $3.00 -> net $27.00
      },
      {
        variantId: 'v2',
        quantityPcs: 1,
        retailPriceUsd: 20,
        retailPriceKhr: 82000,
        wholesalePriceUsd: 16,
        wholesalePriceKhr: 65600,
        discountType: 'FIXED_AMOUNT' as const,
        discountValue: 2, // $2.00 off $20.00 -> net $18.00
      },
    ];

    // Gross subtotal = $50.00; item discounts = $5.00; remaining = $45.00
    // Invoice discount = 10% of $45.00 = $4.50 -> combined discount = $9.50 -> total = $40.50
    const combinedUsd = computePosTotals({
      items,
      priceType: 'RETAIL',
      currencyCode: 'USD',
      discountType: 'PERCENTAGE',
      discountValue: 10,
      fxRateUsdToKhr: 4100,
    });

    expect(combinedUsd.subtotalUsd).toBe(50);
    expect(combinedUsd.lines[0]?.grossLineTotalUsd).toBe(30);
    expect(combinedUsd.lines[0]?.lineDiscountUsd).toBe(3);
    expect(combinedUsd.lines[0]?.lineTotalUsd).toBe(27);
    expect(combinedUsd.lines[1]?.grossLineTotalUsd).toBe(20);
    expect(combinedUsd.lines[1]?.lineDiscountUsd).toBe(2);
    expect(combinedUsd.lines[1]?.lineTotalUsd).toBe(18);
    expect(combinedUsd.itemDiscountUsd).toBe(5);
    expect(combinedUsd.invoiceDiscountUsd).toBe(4.5);
    expect(combinedUsd.discountUsd).toBe(9.5);
    expect(combinedUsd.totalUsd).toBe(40.5);
    expect(combinedUsd.totalKhr).toBe(166050);

    // KHR currency mode caps over-100% fixed item + invoice discount at subtotal
    const cappedKhr = computePosTotals({
      items: [
        {
          variantId: 'v3',
          quantityPcs: 1,
          retailPriceUsd: 10,
          retailPriceKhr: 41000,
          wholesalePriceUsd: 8,
          wholesalePriceKhr: 32800,
          discountType: 'FIXED_AMOUNT',
          discountValue: 60000, // exceeds 41,000 KHR -> capped at $10.00
        },
      ],
      priceType: 'RETAIL',
      currencyCode: 'KHR',
      discountType: 'FIXED_AMOUNT',
      discountValue: 10000,
      fxRateUsdToKhr: 4100,
    });
    expect(cappedKhr.itemDiscountUsd).toBe(10);
    expect(cappedKhr.invoiceDiscountUsd).toBe(0);
    expect(cappedKhr.totalUsd).toBe(0);
    expect(cappedKhr.totalKhr).toBe(0);
  });
});

