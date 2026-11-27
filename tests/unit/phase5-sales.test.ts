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
  });
});
