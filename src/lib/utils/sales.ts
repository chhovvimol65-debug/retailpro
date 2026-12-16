import { fromUnits4, roundKhr, roundUsd, toUnits4 } from '@/src/lib/utils/currency';
import type { CurrencyCode, PosDiscountType, PosPriceType } from '@/src/types/domain';

export function computeAvailableCreditUsd(
  creditLimitUsd: number,
  outstandingBalanceUsd: number,
): number {
  return fromUnits4(Math.max(0, toUnits4(creditLimitUsd) - toUnits4(outstandingBalanceUsd)));
}

export interface PosCartLineInput {
  variantId: string;
  quantityPcs: number;
  retailPriceUsd: number;
  retailPriceKhr: number;
  wholesalePriceUsd: number;
  wholesalePriceKhr: number;
  discountType?: PosDiscountType;
  discountValue?: number;
}

export interface PosComputedLine {
  variantId: string;
  quantityPcs: number;
  unitPriceUsd: number;
  unitPriceKhr: number;
  grossLineTotalUsd: number;
  grossLineTotalKhr: number;
  lineDiscountUsd: number;
  lineDiscountKhr: number;
  lineTotalUsd: number;
  lineTotalKhr: number;
}

export interface PosCheckoutCalculation {
  lines: PosComputedLine[];
  subtotalUsd: number;
  subtotalKhr: number;
  itemDiscountUsd: number;
  invoiceDiscountUsd: number;
  discountUsd: number;
  totalUsd: number;
  totalKhr: number;
}

export function computePosTotals(params: {
  items: PosCartLineInput[];
  priceType: PosPriceType;
  currencyCode: CurrencyCode;
  discountType: PosDiscountType;
  discountValue: number;
  fxRateUsdToKhr: number;
}): PosCheckoutCalculation {
  const fx = params.fxRateUsdToKhr > 0 ? params.fxRateUsdToKhr : 4100;

  const fxInt = Math.round(fx);

  let subtotalUsdUnits = 0;
  let subtotalKhr = 0;
  let itemDiscountUsdUnits = 0;

  const lines: PosComputedLine[] = params.items.map((item) => {
    const rawUsd =
      params.priceType === 'WHOLESALE' ? item.wholesalePriceUsd : item.retailPriceUsd;
    const rawKhr =
      params.priceType === 'WHOLESALE' ? item.wholesalePriceKhr : item.retailPriceKhr;

    const unitPriceUsdUnits =
      rawUsd > 0 ? toUnits4(rawUsd) : toUnits4(rawKhr > 0 ? rawKhr / fx : 0);
    const unitPriceUsd = fromUnits4(unitPriceUsdUnits);
    const unitPriceKhr =
      rawKhr > 0
        ? roundKhr(rawKhr)
        : Math.round((unitPriceUsdUnits * fxInt) / 10_000);

    const grossLineUsdUnits = unitPriceUsdUnits * item.quantityPcs;
    const grossLineKhr = roundKhr(unitPriceKhr * item.quantityPcs);
    subtotalUsdUnits += grossLineUsdUnits;
    subtotalKhr += grossLineKhr;

    let lineDiscountUsdUnits = 0;
    const itemDiscountVal = Math.max(0, Number(item.discountValue) || 0);
    if (item.discountType === 'PERCENTAGE' && itemDiscountVal > 0) {
      const pct = Math.min(100, itemDiscountVal);
      const pctUnits = toUnits4(pct);
      lineDiscountUsdUnits = Math.round((grossLineUsdUnits * pctUnits) / 1_000_000);
    } else if (item.discountType === 'FIXED_AMOUNT' && itemDiscountVal > 0) {
      const rawLineDiscountUnits =
        params.currencyCode === 'KHR'
          ? toUnits4(itemDiscountVal / fx)
          : toUnits4(itemDiscountVal);
      lineDiscountUsdUnits = Math.min(grossLineUsdUnits, Math.max(0, rawLineDiscountUnits));
    }

    itemDiscountUsdUnits += lineDiscountUsdUnits;
    const lineNetUsdUnits = Math.max(0, grossLineUsdUnits - lineDiscountUsdUnits);
    const lineDiscountKhr =
      lineDiscountUsdUnits > 0
        ? Math.min(grossLineKhr, Math.round((lineDiscountUsdUnits * fxInt) / 10_000))
        : 0;
    const lineNetKhr =
      grossLineKhr > 0 ? Math.max(0, grossLineKhr - lineDiscountKhr) : 0;

    return {
      variantId: item.variantId,
      quantityPcs: item.quantityPcs,
      unitPriceUsd,
      unitPriceKhr,
      grossLineTotalUsd: fromUnits4(grossLineUsdUnits),
      grossLineTotalKhr: grossLineKhr,
      lineDiscountUsd: fromUnits4(lineDiscountUsdUnits),
      lineDiscountKhr,
      lineTotalUsd: fromUnits4(lineNetUsdUnits),
      lineTotalKhr: lineNetKhr,
    };
  });

  const subtotalUsd = fromUnits4(subtotalUsdUnits);
  subtotalKhr = roundKhr(subtotalKhr);

  const afterItemSubtotalUsdUnits = Math.max(0, subtotalUsdUnits - itemDiscountUsdUnits);
  let invoiceDiscountUsdUnits = 0;
  if (params.discountType === 'PERCENTAGE') {
    const pct = Math.min(100, Math.max(0, params.discountValue));
    const pctUnits = toUnits4(pct);
    invoiceDiscountUsdUnits = Math.round((afterItemSubtotalUsdUnits * pctUnits) / 1_000_000);
  } else if (params.discountType === 'FIXED_AMOUNT') {
    const rawDiscountUnits =
      params.currencyCode === 'KHR'
        ? toUnits4(params.discountValue / fx)
        : toUnits4(params.discountValue);
    invoiceDiscountUsdUnits = Math.min(afterItemSubtotalUsdUnits, Math.max(0, rawDiscountUnits));
  }

  const discountUsdUnits = Math.min(
    subtotalUsdUnits,
    itemDiscountUsdUnits + invoiceDiscountUsdUnits,
  );
  const itemDiscountUsd = fromUnits4(itemDiscountUsdUnits);
  const invoiceDiscountUsd = fromUnits4(invoiceDiscountUsdUnits);
  const discountUsd = fromUnits4(discountUsdUnits);
  const totalUsd = fromUnits4(Math.max(0, subtotalUsdUnits - discountUsdUnits));
  const discountKhr = Math.round((discountUsdUnits * fxInt) / 10_000);
  const totalKhr =
    subtotalUsdUnits > 0 ? Math.max(0, subtotalKhr - discountKhr) : 0;

  return {
    lines,
    subtotalUsd,
    subtotalKhr,
    itemDiscountUsd,
    invoiceDiscountUsd,
    discountUsd,
    totalUsd,
    totalKhr,
  };
}

export function validateRoleDiscountCap(params: {
  subtotalUsd: number;
  discountUsd: number;
  maxDiscountPct: number;
  maxDiscountUsd: number;
}): { allowed: boolean; effectivePct: number } {
  if (params.discountUsd <= 0) {
    return { allowed: true, effectivePct: 0 };
  }
  const effectivePct =
    params.subtotalUsd > 0
      ? roundUsd((params.discountUsd / params.subtotalUsd) * 100)
      : 100;
  const pctAllowed = effectivePct <= params.maxDiscountPct + 0.01;
  const usdAllowed = params.discountUsd <= params.maxDiscountUsd + 0.01;
  return {
    allowed: pctAllowed && usdAllowed,
    effectivePct,
  };
}

export function computeCashSessionBalances(params: {
  openingUsd: number;
  openingKhr: number;
  cashInUsd: number;
  cashInKhr: number;
  cashOutUsd: number;
  cashOutKhr: number;
  actualUsd: number;
  actualKhr: number;
}): {
  expectedUsd: number;
  expectedKhr: number;
  differenceUsd: number;
  differenceKhr: number;
} {
  const expectedUsdUnits =
    toUnits4(params.openingUsd) + toUnits4(params.cashInUsd) - toUnits4(params.cashOutUsd);
  const expectedUsd = fromUnits4(expectedUsdUnits);
  const expectedKhr = roundKhr(params.openingKhr + params.cashInKhr - params.cashOutKhr);
  return {
    expectedUsd,
    expectedKhr,
    differenceUsd: fromUnits4(toUnits4(params.actualUsd) - expectedUsdUnits),
    differenceKhr: roundKhr(params.actualKhr - expectedKhr),
  };
}

export function evaluateVoidThreshold(params: {
  saleTotalUsd: number;
  autoApproveMaxUsd: number;
  requiresAdminAboveUsd: number;
  actorRoleKey: string;
}): {
  canAutoExecute: boolean;
  requiresAdminApproval: boolean;
} {
  const isAdmin = params.actorRoleKey === 'admin';
  const canAutoExecute =
    isAdmin ||
    (params.saleTotalUsd <= params.autoApproveMaxUsd + 0.001 &&
      params.saleTotalUsd <= params.requiresAdminAboveUsd + 0.001);
  const requiresAdminApproval =
    params.saleTotalUsd > params.requiresAdminAboveUsd + 0.001;
  return {
    canAutoExecute,
    requiresAdminApproval,
  };
}
