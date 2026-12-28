import { fromUnits4, round4, roundUsd, toUnits4 } from '@/src/lib/utils/currency';
import type {
  CostAllocationMethod,
  CostVarianceRuleRecord,
  ShippingResponsibility,
} from '@/src/types/domain';

export { round4 };

export function round2(value: number): number {
  return roundUsd(value);
}

export function computeBudgetAvailableUsd(
  totalBudgetUsd: number,
  actualSpendUsd: number,
  reservedAmountUsd: number,
): number {
  return fromUnits4(
    toUnits4(totalBudgetUsd) - toUnits4(actualSpendUsd) - toUnits4(reservedAmountUsd),
  );
}

export function computeShippingResponsibility(params: {
  totalChargeUsd: number;
  responsibility: ShippingResponsibility;
  shopSharePct?: number | null;
  shopShareUsd?: number | null;
}): {
  shopSharePct: number;
  shopShareUsd: number;
  supplierShareUsd: number;
} {
  const totalUnits = Math.max(0, toUnits4(params.totalChargeUsd));
  const total = fromUnits4(totalUnits);

  if (params.responsibility === 'SHOP') {
    return {
      shopSharePct: 100,
      shopShareUsd: total,
      supplierShareUsd: 0,
    };
  }

  if (params.responsibility === 'SUPPLIER') {
    return {
      shopSharePct: 0,
      shopShareUsd: 0,
      supplierShareUsd: total,
    };
  }

  if (totalUnits === 0) {
    return { shopSharePct: 0, shopShareUsd: 0, supplierShareUsd: 0 };
  }

  if (typeof params.shopShareUsd === 'number' && !Number.isNaN(params.shopShareUsd)) {
    const clampedShopUnits = Math.min(totalUnits, Math.max(0, toUnits4(params.shopShareUsd)));
    const supplierUnits = totalUnits - clampedShopUnits;
    const pct = round4((clampedShopUnits / totalUnits) * 100);
    return {
      shopSharePct: pct,
      shopShareUsd: fromUnits4(clampedShopUnits),
      supplierShareUsd: fromUnits4(supplierUnits),
    };
  }

  const pctUnits = Math.min(1_000_000, Math.max(0, toUnits4(params.shopSharePct ?? 50)));
  const shopUnits = Math.round((totalUnits * pctUnits) / 1_000_000);
  const supplierUnits = totalUnits - shopUnits;
  return {
    shopSharePct: fromUnits4(pctUnits),
    shopShareUsd: fromUnits4(shopUnits),
    supplierShareUsd: fromUnits4(supplierUnits),
  };
}

export interface CostAllocationLineInput {
  id: string;
  variantId: string;
  qtyPcs: number;
  purchaseValueUsd: number;
  totalWeightKg: number;
}

export interface CostAllocationLineResult {
  id: string;
  variantId: string;
  allocatedUsd: number;
}

export function allocateCostDeterministically(
  totalAmountUsd: number,
  lines: CostAllocationLineInput[],
  method: CostAllocationMethod,
): CostAllocationLineResult[] {
  const targetUnits = Math.max(0, toUnits4(totalAmountUsd));
  if (lines.length === 0) {
    return [];
  }
  if (targetUnits === 0) {
    return lines.map((line) => ({ id: line.id, variantId: line.variantId, allocatedUsd: 0 }));
  }

  const getScaledWeight = (line: CostAllocationLineInput, m: CostAllocationMethod): number => {
    if (m === 'BY_VALUE') return Math.max(0, toUnits4(line.purchaseValueUsd));
    if (m === 'BY_WEIGHT') return Math.max(0, toUnits4(line.totalWeightKg));
    return Math.max(0, Math.round(line.qtyPcs));
  };

  let effectiveMethod = method;
  let weights = lines.map((line) => getScaledWeight(line, effectiveMethod));
  let totalWeight = weights.reduce((sum, w) => sum + w, 0);

  // Deterministic fallback to BY_QTY when weight/value basis sums to zero
  if (totalWeight <= 0 && effectiveMethod !== 'BY_QTY') {
    effectiveMethod = 'BY_QTY';
    weights = lines.map((line) => getScaledWeight(line, 'BY_QTY'));
    totalWeight = weights.reduce((sum, w) => sum + w, 0);
  }

  if (totalWeight <= 0) {
    return lines.map((line) => ({ id: line.id, variantId: line.variantId, allocatedUsd: 0 }));
  }

  const allocatedUnits = new Array<number>(lines.length).fill(0);
  let lastPositiveIdx = -1;
  let runningUnits = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const w = weights[i] ?? 0;
    if (w > 0) {
      lastPositiveIdx = i;
    }
    const shareUnits = Math.round((targetUnits * w) / totalWeight);
    allocatedUnits[i] = shareUnits;
    runningUnits += shareUnits;
  }

  // Put rounding remainder deterministically on the last positive-weight line
  const remainderUnits = targetUnits - runningUnits;
  if (remainderUnits !== 0 && lastPositiveIdx >= 0) {
    allocatedUnits[lastPositiveIdx] = Math.max(
      0,
      (allocatedUnits[lastPositiveIdx] ?? 0) + remainderUnits,
    );
  }

  return lines.map((line, i) => ({
    id: line.id,
    variantId: line.variantId,
    allocatedUsd: fromUnits4(allocatedUnits[i] ?? 0),
  }));
}

export function matchCostVarianceRule(
  context: {
    supplierId: string;
    categoryId: string | null;
    productId: string;
  },
  rules: CostVarianceRuleRecord[],
): CostVarianceRuleRecord | null {
  const active = rules.filter((r) => r.isActive);
  if (active.length === 0) return null;

  const sortByPriority = (a: CostVarianceRuleRecord, b: CostVarianceRuleRecord) =>
    a.priority - b.priority;

  const productRule = active
    .filter((r) => r.scopeType === 'PRODUCT' && r.productId === context.productId)
    .sort(sortByPriority)[0];
  if (productRule) return productRule;

  if (context.categoryId) {
    const categoryRule = active
      .filter((r) => r.scopeType === 'CATEGORY' && r.categoryId === context.categoryId)
      .sort(sortByPriority)[0];
    if (categoryRule) return categoryRule;
  }

  const supplierRule = active
    .filter((r) => r.scopeType === 'SUPPLIER' && r.supplierId === context.supplierId)
    .sort(sortByPriority)[0];
  if (supplierRule) return supplierRule;

  return (
    active.filter((r) => r.scopeType === 'DEFAULT' || r.isDefault).sort(sortByPriority)[0] ?? null
  );
}

export function evaluateCostVariance(params: {
  orderedUnitCostUsd: number;
  receivedUnitCostUsd: number;
  rule: CostVarianceRuleRecord | null;
}): {
  diffUsd: number;
  diffPct: number;
  exceedsThreshold: boolean;
} {
  const orderedUnits = toUnits4(params.orderedUnitCostUsd);
  const receivedUnits = toUnits4(params.receivedUnitCostUsd);
  const diffUnits = Math.abs(receivedUnits - orderedUnits);
  const diffUsd = fromUnits4(diffUnits);
  const diffPct =
    orderedUnits > 0
      ? round4((diffUnits / orderedUnits) * 100)
      : receivedUnits > 0
        ? 100
        : 0;

  if (diffUnits === 0) {
    return { diffUsd: 0, diffPct: 0, exceedsThreshold: false };
  }

  if (!params.rule) {
    return { diffUsd, diffPct, exceedsThreshold: true };
  }

  const withinPct = toUnits4(diffPct) <= toUnits4(params.rule.pctThreshold);
  const withinFixed = diffUnits <= toUnits4(params.rule.fixedUsdThreshold);
  const exceedsThreshold = !(withinPct && withinFixed);

  return { diffUsd, diffPct, exceedsThreshold };
}

export function computeWeightedAverageCost(params: {
  existingQtyPcs: number;
  existingWacUsd: number;
  addedQtyPcs: number;
  landedUnitCostUsd: number;
}): {
  totalQtyAfterPcs: number;
  wacAfterUsd: number;
} {
  const existingQty = Math.max(0, Math.floor(params.existingQtyPcs));
  const addedQty = Math.max(0, Math.floor(params.addedQtyPcs));
  const totalQtyAfterPcs = existingQty + addedQty;

  if (totalQtyAfterPcs === 0) {
    return { totalQtyAfterPcs: 0, wacAfterUsd: round4(params.existingWacUsd) };
  }
  if (existingQty === 0) {
    return { totalQtyAfterPcs, wacAfterUsd: round4(params.landedUnitCostUsd) };
  }

  const existingUnits = Math.max(0, toUnits4(params.existingWacUsd));
  const addedUnits = Math.max(0, toUnits4(params.landedUnitCostUsd));
  const totalUnits = existingQty * existingUnits + addedQty * addedUnits;

  return {
    totalQtyAfterPcs,
    wacAfterUsd: fromUnits4(Math.round(totalUnits / totalQtyAfterPcs)),
  };
}

export function computePostReceiptAdjustmentImpact(params: {
  receivedQtyPcs: number;
  currentRemainingQtyPcs: number;
  oldUnitCostUsd: number;
  newUnitCostUsd: number;
}): {
  effectiveRemainingQtyPcs: number;
  soldQtyPcs: number;
  remainingInventoryImpactUsd: number;
  soldCogsImpactUsd: number;
  totalImpactUsd: number;
} {
  const receivedQty = Math.max(0, Math.floor(params.receivedQtyPcs));
  const currentRemaining = Math.max(0, Math.floor(params.currentRemainingQtyPcs));
  const effectiveRemainingQtyPcs = Math.min(receivedQty, currentRemaining);
  const soldQtyPcs = Math.max(0, receivedQty - effectiveRemainingQtyPcs);
  const deltaUnits = toUnits4(params.newUnitCostUsd) - toUnits4(params.oldUnitCostUsd);

  return {
    effectiveRemainingQtyPcs,
    soldQtyPcs,
    remainingInventoryImpactUsd: fromUnits4(effectiveRemainingQtyPcs * deltaUnits),
    soldCogsImpactUsd: fromUnits4(soldQtyPcs * deltaUnits),
    totalImpactUsd: fromUnits4(receivedQty * deltaUnits),
  };
}

export interface LowStockBalanceInput {
  variantId: string;
  variantSku: string;
  productNameEn: string;
  productNameKm: string;
  quantityPcs: number;
  minStockPcs: number;
  wacUsdSnapshot?: number;
}

export interface LowStockPoLineSuggestion {
  variantId: string;
  variantSku: string;
  productNameEn: string;
  productNameKm: string;
  currentQtyPcs: number;
  minStockPcs: number;
  suggestedQtyPcs: number;
  unitCostUsd: number;
}

export function computeSuggestedReorderQty(params: {
  currentQtyPcs: number;
  minStockPcs: number;
  multiplier?: number;
  minimumTargetPcs?: number;
}): number {
  const multiplier = Math.max(1, Math.floor(params.multiplier ?? 2));
  const minTarget = Math.max(1, Math.floor(params.minimumTargetPcs ?? 5));
  const minStock = Math.max(0, Math.floor(params.minStockPcs));
  const current = Math.max(0, Math.floor(params.currentQtyPcs));
  const target = Math.max(minTarget, minStock * multiplier);
  return Math.max(1, target - current);
}

export function buildLowStockPoSuggestions(
  balances: LowStockBalanceInput[],
): LowStockPoLineSuggestion[] {
  const byVariant = new Map<
    string,
    {
      variantId: string;
      variantSku: string;
      productNameEn: string;
      productNameKm: string;
      totalQtyPcs: number;
      minStockPcs: number;
      unitCostUsd: number;
    }
  >();

  for (const row of balances) {
    if (!row.variantId) continue;
    const existing = byVariant.get(row.variantId);
    if (existing) {
      existing.totalQtyPcs += Math.floor(row.quantityPcs);
      existing.minStockPcs = Math.max(existing.minStockPcs, Math.floor(row.minStockPcs));
      if (existing.unitCostUsd <= 0 && typeof row.wacUsdSnapshot === 'number' && row.wacUsdSnapshot > 0) {
        existing.unitCostUsd = roundUsd(row.wacUsdSnapshot);
      }
    } else {
      byVariant.set(row.variantId, {
        variantId: row.variantId,
        variantSku: row.variantSku,
        productNameEn: row.productNameEn,
        productNameKm: row.productNameKm,
        totalQtyPcs: Math.floor(row.quantityPcs),
        minStockPcs: Math.max(0, Math.floor(row.minStockPcs)),
        unitCostUsd:
          typeof row.wacUsdSnapshot === 'number' && row.wacUsdSnapshot > 0
            ? roundUsd(row.wacUsdSnapshot)
            : 0,
      });
    }
  }

  return Array.from(byVariant.values())
    .filter((item) => item.totalQtyPcs <= item.minStockPcs)
    .sort((a, b) => a.totalQtyPcs - b.totalQtyPcs)
    .map((item) => ({
      variantId: item.variantId,
      variantSku: item.variantSku,
      productNameEn: item.productNameEn,
      productNameKm: item.productNameKm,
      currentQtyPcs: item.totalQtyPcs,
      minStockPcs: item.minStockPcs,
      suggestedQtyPcs: computeSuggestedReorderQty({
        currentQtyPcs: item.totalQtyPcs,
        minStockPcs: item.minStockPcs,
      }),
      unitCostUsd: item.unitCostUsd,
    }));
}

