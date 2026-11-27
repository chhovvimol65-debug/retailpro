import { describe, expect, it } from 'vitest';
import {
  allocateCostDeterministically,
  computeBudgetAvailableUsd,
  computePostReceiptAdjustmentImpact,
  computeShippingResponsibility,
  computeWeightedAverageCost,
  evaluateCostVariance,
  matchCostVarianceRule,
} from '@/src/lib/utils/purchasing';
import type { CostVarianceRuleRecord } from '@/src/types/domain';

describe('RetailPro Phase 4 — Purchasing, Shipping & WAC Domain Logic', () => {
  it('computes Available Budget = Total - Actual - Reserved deterministically', () => {
    expect(computeBudgetAvailableUsd(10000, 3250.5, 1749.5)).toBe(5000);
    expect(computeBudgetAvailableUsd(5000, 4800, 200)).toBe(0);
  });

  it('computes Shop, Supplier, and Shared shipping responsibility splits cleanly', () => {
    expect(
      computeShippingResponsibility({ totalChargeUsd: 120, responsibility: 'SHOP' }),
    ).toEqual({ shopSharePct: 100, shopShareUsd: 120, supplierShareUsd: 0 });

    expect(
      computeShippingResponsibility({ totalChargeUsd: 120, responsibility: 'SUPPLIER' }),
    ).toEqual({ shopSharePct: 0, shopShareUsd: 0, supplierShareUsd: 120 });

    expect(
      computeShippingResponsibility({
        totalChargeUsd: 100,
        responsibility: 'SHARED',
        shopSharePct: 40,
      }),
    ).toEqual({ shopSharePct: 40, shopShareUsd: 40, supplierShareUsd: 60 });

    expect(
      computeShippingResponsibility({
        totalChargeUsd: 90,
        responsibility: 'SHARED',
        shopShareUsd: 30,
      }),
    ).toEqual({ shopSharePct: 33.3333, shopShareUsd: 30, supplierShareUsd: 60 });
  });

  it('allocates shipping & additional charges by QTY, VALUE, and WEIGHT with exact sum', () => {
    const lines = [
      { id: '1', variantId: 'v1', qtyPcs: 3, purchaseValueUsd: 30, totalWeightKg: 1.5 },
      { id: '2', variantId: 'v2', qtyPcs: 7, purchaseValueUsd: 140, totalWeightKg: 3.5 },
      { id: '3', variantId: 'v3', qtyPcs: 2, purchaseValueUsd: 30, totalWeightKg: 1.0 },
    ];

    for (const method of ['BY_QTY', 'BY_VALUE', 'BY_WEIGHT'] as const) {
      const allocs = allocateCostDeterministically(100.01, lines, method);
      const sum = Number(allocs.reduce((s, a) => s + a.allocatedUsd, 0).toFixed(4));
      expect(sum).toBe(100.01);
    }
  });

  it('matches Cost Variance Rules by priority: Product > Category > Supplier > Default', () => {
    const rules: CostVarianceRuleRecord[] = [
      {
        id: 'default',
        nameEn: 'Default',
        nameKm: 'Default',
        scopeType: 'DEFAULT',
        supplierId: null,
        categoryId: null,
        productId: null,
        pctThreshold: 5,
        fixedUsdThreshold: 2,
        priority: 999,
        isDefault: true,
        isActive: true,
      },
      {
        id: 'supplier',
        nameEn: 'Supplier Rule',
        nameKm: 'Supplier',
        scopeType: 'SUPPLIER',
        supplierId: 'sup-1',
        categoryId: null,
        productId: null,
        pctThreshold: 10,
        fixedUsdThreshold: 5,
        priority: 50,
        isDefault: false,
        isActive: true,
      },
      {
        id: 'product',
        nameEn: 'Product Rule',
        nameKm: 'Product',
        scopeType: 'PRODUCT',
        supplierId: null,
        categoryId: null,
        productId: 'prod-1',
        pctThreshold: 2,
        fixedUsdThreshold: 0.5,
        priority: 10,
        isDefault: false,
        isActive: true,
      },
    ];

    const matchedProd = matchCostVarianceRule(
      { supplierId: 'sup-1', categoryId: 'cat-1', productId: 'prod-1' },
      rules,
    );
    expect(matchedProd?.id).toBe('product');

    const varianceExceed = evaluateCostVariance({
      orderedUnitCostUsd: 20,
      receivedUnitCostUsd: 21,
      rule: matchedProd,
    });
    expect(varianceExceed.exceedsThreshold).toBe(true);

    const matchedSup = matchCostVarianceRule(
      { supplierId: 'sup-1', categoryId: null, productId: 'prod-other' },
      rules,
    );
    expect(matchedSup?.id).toBe('supplier');

    const varianceWithin = evaluateCostVariance({
      orderedUnitCostUsd: 50,
      receivedUnitCostUsd: 53,
      rule: matchedSup,
    });
    expect(varianceWithin.exceedsThreshold).toBe(false);
  });

  it('computes Weighted Average Cost (WAC) across existing WH-MAIN AVAILABLE qty + receipt', () => {
    expect(
      computeWeightedAverageCost({
        existingQtyPcs: 0,
        existingWacUsd: 0,
        addedQtyPcs: 10,
        landedUnitCostUsd: 15.5,
      }),
    ).toEqual({ totalQtyAfterPcs: 10, wacAfterUsd: 15.5 });

    // (10 * 10.00 + 10 * 16.00) / 20 = 13.00
    expect(
      computeWeightedAverageCost({
        existingQtyPcs: 10,
        existingWacUsd: 10,
        addedQtyPcs: 10,
        landedUnitCostUsd: 16,
      }),
    ).toEqual({ totalQtyAfterPcs: 20, wacAfterUsd: 13 });
  });

  it('separates Remaining Inventory Impact vs Already-Sold COGS Impact for post-receipt cost adjustment', () => {
    const impact = computePostReceiptAdjustmentImpact({
      receivedQtyPcs: 20,
      currentRemainingQtyPcs: 8,
      oldUnitCostUsd: 10,
      newUnitCostUsd: 12.5,
    });
    expect(impact).toEqual({
      effectiveRemainingQtyPcs: 8,
      soldQtyPcs: 12,
      remainingInventoryImpactUsd: 20,
      soldCogsImpactUsd: 30,
      totalImpactUsd: 50,
    });
  });
});
