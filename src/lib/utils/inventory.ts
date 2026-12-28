import { AppError } from '@/src/lib/errors/app-error';

export interface EffectiveVariantSpecs {
  weightKg: number | null;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  volumeCm3: number | null;
  effectiveLocationId: string | null;
}

export function resolveVariantSpecs(
  product: {
    weightKg?: number | null;
    lengthCm?: number | null;
    widthCm?: number | null;
    heightCm?: number | null;
    volumeCm3?: number | null;
    defaultLocationId?: string | null;
  },
  variant: {
    weightKgOverride?: number | null;
    lengthCmOverride?: number | null;
    widthCmOverride?: number | null;
    heightCmOverride?: number | null;
    volumeCm3Override?: number | null;
    locationOverrideId?: string | null;
  },
): EffectiveVariantSpecs {
  const lengthCm = variant.lengthCmOverride ?? product.lengthCm ?? null;
  const widthCm = variant.widthCmOverride ?? product.widthCm ?? null;
  const heightCm = variant.heightCmOverride ?? product.heightCm ?? null;
  const computedVol =
    lengthCm !== null && widthCm !== null && heightCm !== null
      ? Number((lengthCm * widthCm * heightCm).toFixed(2))
      : null;

  return {
    weightKg: variant.weightKgOverride ?? product.weightKg ?? null,
    lengthCm,
    widthCm,
    heightCm,
    volumeCm3: variant.volumeCm3Override ?? product.volumeCm3 ?? computedVol,
    effectiveLocationId: variant.locationOverrideId ?? product.defaultLocationId ?? null,
  };
}

export interface LocationCapacityUtilization {
  usedPcs: number;
  usedVolumeCm3: number;
  usedWeightKg: number;
  pcsPct: number | null;
  volumePct: number | null;
  weightPct: number | null;
  status: 'OK' | 'WARNING' | 'EXCEEDED';
}

export function computeLocationUtilization(params: {
  usedPcs: number;
  usedVolumeCm3: number;
  usedWeightKg: number;
  maxPcsCapacity: number | null;
  maxVolumeCm3: number | null;
  maxWeightKg: number | null;
}): LocationCapacityUtilization {
  const pcsPct =
    params.maxPcsCapacity && params.maxPcsCapacity > 0
      ? Number(((params.usedPcs / params.maxPcsCapacity) * 100).toFixed(1))
      : null;
  const volumePct =
    params.maxVolumeCm3 && params.maxVolumeCm3 > 0
      ? Number(((params.usedVolumeCm3 / params.maxVolumeCm3) * 100).toFixed(1))
      : null;
  const weightPct =
    params.maxWeightKg && params.maxWeightKg > 0
      ? Number(((params.usedWeightKg / params.maxWeightKg) * 100).toFixed(1))
      : null;

  const pcts = [pcsPct, volumePct, weightPct].filter((p): p is number => p !== null);
  const maxPct = pcts.length > 0 ? Math.max(...pcts) : 0;

  let status: 'OK' | 'WARNING' | 'EXCEEDED' = 'OK';
  if (maxPct > 100) status = 'EXCEEDED';
  else if (maxPct >= 85) status = 'WARNING';

  return {
    usedPcs: params.usedPcs,
    usedVolumeCm3: Number(params.usedVolumeCm3.toFixed(2)),
    usedWeightKg: Number(params.usedWeightKg.toFixed(3)),
    pcsPct,
    volumePct,
    weightPct,
    status,
  };
}

export function assertNotSelfApproval(
  requesterId: string,
  approverId: string,
  options?: { approverRoleKey?: string },
): void {
  if (options?.approverRoleKey === 'admin') {
    return;
  }
  if (requesterId === approverId) {
    throw new AppError('SELF_APPROVAL_FORBIDDEN');
  }
}

export function assertSelfApprovalThresholdAllowed(params: {
  requesterId: string | null | undefined;
  approverId: string;
  approverRoleKey?: string;
  amountUsd: number;
  thresholdUsd: number | null | undefined;
}): void {
  if (!params.requesterId || params.requesterId !== params.approverId) {
    return;
  }
  if (params.approverRoleKey !== 'admin') {
    return;
  }
  if (params.thresholdUsd === null || params.thresholdUsd === undefined) {
    return;
  }
  if (Number(params.amountUsd) > Number(params.thresholdUsd) + 0.0001) {
    throw new AppError('SELF_APPROVAL_THRESHOLD_EXCEEDED');
  }
}

export interface AdjustmentRuleCandidate {
  categoryId: string | null;
  roleKey: string | null;
  autoApproveMaxPcs: number;
  autoApproveMaxShortageUsd: number;
  autoApproveMaxShortageKhr: number;
}

export function evaluateAdjustmentRequiresApproval(params: {
  adjustmentKind: 'OPENING_STOCK' | 'MANUAL_ADJUSTMENT' | 'STOCK_COUNT_ADJUSTMENT' | 'DAMAGE_LOSS_REVERSAL';
  totalAbsPcs: number;
  totalShortageUsd: number;
  fxRateUsdToKhr: number;
  requesterRoleKey: string;
  productCategoryIds: string[];
  rules: AdjustmentRuleCandidate[];
}): boolean {
  if (params.requesterRoleKey === 'admin') {
    return false;
  }

  if (params.adjustmentKind === 'OPENING_STOCK') {
    // Opening stock still requires explicit post/approval when submitted unless rule matches; default require approval for audit safety
    return true;
  }

  const totalShortageKhr = params.totalShortageUsd * params.fxRateUsdToKhr;
  if (params.rules.length === 0) {
    return true;
  }

  // Pick most specific active rule matching role and/or category
  const matching = params.rules.filter((rule) => {
    const roleMatch = !rule.roleKey || rule.roleKey === params.requesterRoleKey;
    const catMatch = !rule.categoryId || params.productCategoryIds.includes(rule.categoryId);
    return roleMatch && catMatch;
  });

  if (matching.length === 0) {
    return true;
  }

  // Use strictest threshold across matched rules
  const minPcs = Math.min(...matching.map((r) => r.autoApproveMaxPcs));
  const minUsd = Math.min(...matching.map((r) => r.autoApproveMaxShortageUsd));
  const minKhr = Math.min(...matching.map((r) => r.autoApproveMaxShortageKhr));

  const withinAutoApprove =
    params.totalAbsPcs <= minPcs &&
    params.totalShortageUsd <= minUsd &&
    totalShortageKhr <= minKhr;

  return !withinAutoApprove;
}

export function computeStockCountLineVariance(params: {
  snapshotSystemPcs: number;
  subsequentMovementPcs: number;
  concurrencyMode: 'BLOCK_OPERATIONS' | 'TRACK_MOVEMENTS' | 'FREEZE_SNAPSHOT';
  physicalCountedPcs: number;
  unitWacUsd: number;
}): {
  reconciledSystemPcs: number;
  variancePcs: number;
  varianceUsd: number;
  financialClassification: 'EXPENSE_LOSS' | 'INVENTORY_ADJUSTMENT' | 'NONE';
} {
  // Mode A: system frozen -> subsequent movements 0
  // Mode B (TRACK_MOVEMENTS) & Mode C (FREEZE_SNAPSHOT): reconcile physical count against snapshot + movements
  const reconciledSystemPcs =
    params.concurrencyMode === 'BLOCK_OPERATIONS'
      ? params.snapshotSystemPcs
      : params.snapshotSystemPcs + params.subsequentMovementPcs;

  const variancePcs = params.physicalCountedPcs - reconciledSystemPcs;
  const varianceUsd = Number((variancePcs * params.unitWacUsd).toFixed(4));

  const financialClassification =
    variancePcs < 0
      ? 'EXPENSE_LOSS'
      : variancePcs > 0
        ? 'INVENTORY_ADJUSTMENT'
        : 'NONE';

  return {
    reconciledSystemPcs,
    variancePcs,
    varianceUsd,
    financialClassification,
  };
}

export interface InventoryAnomalyCounts {
  negativeCount: number;
  outOfStockCount: number;
  lowStockCount: number;
  damagedOrLostCount: number;
}

export function summarizeInventoryAnomalies(
  balances: Array<{
    stockCondition: string;
    quantityPcs: number;
    minStockPcs: number;
  }>,
): InventoryAnomalyCounts {
  let negativeCount = 0;
  let outOfStockCount = 0;
  let lowStockCount = 0;
  let damagedOrLostCount = 0;

  for (const row of balances) {
    if (row.quantityPcs < 0) {
      negativeCount += 1;
    }
    if (row.stockCondition === 'AVAILABLE') {
      if (row.quantityPcs === 0) {
        outOfStockCount += 1;
      } else if (row.quantityPcs > 0 && row.quantityPcs <= row.minStockPcs) {
        lowStockCount += 1;
      }
    } else if (row.stockCondition === 'DAMAGED' || row.stockCondition === 'LOST') {
      if (row.quantityPcs !== 0) {
        damagedOrLostCount += 1;
      }
    }
  }

  return {
    negativeCount,
    outOfStockCount,
    lowStockCount,
    damagedOrLostCount,
  };
}

export interface ScannableStockCountItem {
  id: string;
  variantSku: string;
  productBarcode?: string | null;
  locationCode: string;
}

export type StockCountScanMatchResult<T extends ScannableStockCountItem> =
  | { kind: 'MATCHED'; item: T }
  | { kind: 'AMBIGUOUS'; items: T[] }
  | { kind: 'NOT_FOUND' };

export function resolveStockCountScanMatch<T extends ScannableStockCountItem>(
  items: T[],
  rawCode: string,
  preferredLocationCode?: string,
): StockCountScanMatchResult<T> {
  const code = rawCode.trim().toLowerCase();
  if (!code) return { kind: 'NOT_FOUND' };

  const skuMatches = items.filter((it) => it.variantSku.trim().toLowerCase() === code);
  const barcodeMatches =
    skuMatches.length > 0
      ? []
      : items.filter((it) => (it.productBarcode ?? '').trim().toLowerCase() === code);

  const candidates = skuMatches.length > 0 ? skuMatches : barcodeMatches;
  const firstCandidate = candidates[0];
  if (!firstCandidate) return { kind: 'NOT_FOUND' };
  if (candidates.length === 1) return { kind: 'MATCHED', item: firstCandidate };

  if (preferredLocationCode) {
    const locNorm = preferredLocationCode.trim().toLowerCase();
    const locFiltered = candidates.filter(
      (it) => it.locationCode.trim().toLowerCase() === locNorm,
    );
    const matchedLocItem = locFiltered[0];
    if (locFiltered.length === 1 && matchedLocItem) {
      return { kind: 'MATCHED', item: matchedLocItem };
    }
  }

  return { kind: 'AMBIGUOUS', items: candidates };
}

export interface ScannableReceivingLine {
  purchaseOrderItemId: string;
  sku: string;
  barcode?: string | null;
  remainingQty: number;
  receivedQtyPcs: number;
}

export type ReceivingScanMatchResult<T extends ScannableReceivingLine> =
  | { kind: 'MATCHED'; line: T; atCapacity: boolean }
  | { kind: 'NOT_FOUND' };

export function resolveReceivingScanMatch<T extends ScannableReceivingLine>(
  lines: T[],
  rawCode: string,
): ReceivingScanMatchResult<T> {
  const code = rawCode.trim().toLowerCase();
  if (!code) return { kind: 'NOT_FOUND' };

  const skuMatches = lines.filter((line) => line.sku.trim().toLowerCase() === code);
  const barcodeMatches =
    skuMatches.length > 0
      ? []
      : lines.filter((line) => (line.barcode ?? '').trim().toLowerCase() === code);

  const candidates = skuMatches.length > 0 ? skuMatches : barcodeMatches;
  const firstCandidate = candidates[0];
  if (!firstCandidate) return { kind: 'NOT_FOUND' };

  const pendingLine = candidates.find((line) => line.receivedQtyPcs < line.remainingQty);
  if (pendingLine) {
    return { kind: 'MATCHED', line: pendingLine, atCapacity: false };
  }

  return { kind: 'MATCHED', line: firstCandidate, atCapacity: true };
}

