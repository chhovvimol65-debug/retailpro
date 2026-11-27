import { roundKhr, roundUsd } from '@/src/lib/utils/currency';
import type { CurrencyCode, PosDiscountType, PosPriceType } from '@/src/types/domain';

function round4(n: number): number {
  return Math.round((n + Number.EPSILON) * 10000) / 10000;
}

export function computeAvailableCreditUsd(
  creditLimitUsd: number,
  outstandingBalanceUsd: number,
): number {
  return round4(Math.max(0, creditLimitUsd - outstandingBalanceUsd));
}

export interface PosCartLineInput {
  variantId: string;
  quantityPcs: number;
  retailPriceUsd: number;
  retailPriceKhr: number;
  wholesalePriceUsd: number;
  wholesalePriceKhr: number;
}

export interface PosComputedLine {
  variantId: string;
  quantityPcs: number;
  unitPriceUsd: number;
  unitPriceKhr: number;
  lineTotalUsd: number;
  lineTotalKhr: number;
}

export interface PosCheckoutCalculation {
  lines: PosComputedLine[];
  subtotalUsd: number;
  subtotalKhr: number;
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

  const lines: PosComputedLine[] = params.items.map((item) => {
    const rawUsd =
      params.priceType === 'WHOLESALE' ? item.wholesalePriceUsd : item.retailPriceUsd;
    const rawKhr =
      params.priceType === 'WHOLESALE' ? item.wholesalePriceKhr : item.retailPriceKhr;

    const unitPriceUsd =
      rawUsd > 0 ? round4(rawUsd) : round4(rawKhr > 0 ? rawKhr / fx : 0);
    const unitPriceKhr =
      rawKhr > 0 ? roundKhr(rawKhr) : roundKhr(unitPriceUsd * fx);

    return {
      variantId: item.variantId,
      quantityPcs: item.quantityPcs,
      unitPriceUsd,
      unitPriceKhr,
      lineTotalUsd: round4(unitPriceUsd * item.quantityPcs),
      lineTotalKhr: roundKhr(unitPriceKhr * item.quantityPcs),
    };
  });

  const subtotalUsd = round4(lines.reduce((sum, l) => sum + l.lineTotalUsd, 0));
  const subtotalKhr = roundKhr(lines.reduce((sum, l) => sum + l.lineTotalKhr, 0));

  let discountUsd = 0;
  if (params.discountType === 'PERCENTAGE') {
    const pct = Math.min(100, Math.max(0, params.discountValue));
    discountUsd = round4((subtotalUsd * pct) / 100);
  } else if (params.discountType === 'FIXED_AMOUNT') {
    const rawDiscountUsd =
      params.currencyCode === 'KHR'
        ? params.discountValue / fx
        : params.discountValue;
    discountUsd = round4(Math.min(subtotalUsd, Math.max(0, rawDiscountUsd)));
  }

  const totalUsd = round4(Math.max(0, subtotalUsd - discountUsd));
  const totalKhr =
    subtotalUsd > 0
      ? roundKhr(Math.max(0, subtotalKhr - discountUsd * fx))
      : 0;

  return {
    lines,
    subtotalUsd,
    subtotalKhr,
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
  const expectedUsd = round4(params.openingUsd + params.cashInUsd - params.cashOutUsd);
  const expectedKhr = roundKhr(params.openingKhr + params.cashInKhr - params.cashOutKhr);
  return {
    expectedUsd,
    expectedKhr,
    differenceUsd: round4(params.actualUsd - expectedUsd),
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
    params.saleTotalUsd <= params.autoApproveMaxUsd + 0.001 &&
    (params.saleTotalUsd <= params.requiresAdminAboveUsd + 0.001 || isAdmin);
  const requiresAdminApproval =
    params.saleTotalUsd > params.requiresAdminAboveUsd + 0.001;
  return {
    canAutoExecute,
    requiresAdminApproval,
  };
}
