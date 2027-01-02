import { roundKhr, roundUsd } from '@/src/lib/utils/currency';
import type {
  CodDeliveryStatus,
  CurrencyCode,
  Locale,
  PosDiscountType,
  PosPriceType,
  ProductRecord,
  ProductVariantRecord,
} from '@/src/types/domain';

export interface CartLineItem {
  variantId: string;
  sku: string;
  productNameEn: string;
  productNameKm: string;
  variantLabel: string;
  imageUrl?: string | null;
  barcode?: string | null;
  categoryLabel?: string | null;
  retailPriceUsd: number;
  retailPriceKhr: number;
  wholesalePriceUsd: number;
  wholesalePriceKhr: number;
  quantityPcs: number;
  availablePcs: number;
  discountType?: PosDiscountType;
  discountValue?: string;
}

export interface CartPaymentLine {
  id: string;
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'ABA' | 'CARD';
  currencyCode: CurrencyCode;
  amountOriginal: string;
  referenceNo: string;
}

export interface PosCartTab {
  localId: string;
  label: string;
  idempotencyKey: string;
  customerId: string;
  priceType: PosPriceType;
  currencyCode: CurrencyCode;
  discountType: PosDiscountType;
  discountValue: string;
  notes: string;
  paymentMode: 'STANDARD' | 'COD';
  shippingProviderId: string;
  courierName: string;
  recipientName: string;
  recipientPhone: string;
  recipientAddress: string;
  recipientFbName: string;
  inlineWaybillEnabled: boolean;
  waybillShippingProviderId: string;
  waybillAwbNumber: string;
  waybillCodAmountKhr: string;
  waybillDeliveryFeeKhr: string;
  waybillShipDate: string;
  waybillNotes: string;
  waybillSource: 'MANUAL' | 'SCAN' | 'AI';
  waybillExtractionId: string;
  waybillImageFileId: string;
  waybillBarcodeTopAwb: string;
  waybillBarcodeBottomAwb: string;
  items: CartLineItem[];
  payments: CartPaymentLine[];
}

export interface HeldCartRow {
  id: string;
  cart_label: string;
  customer_id: string | null;
  price_type: PosPriceType;
  currency_code: CurrencyCode;
  discount_type: PosDiscountType;
  discount_value: number;
  notes: string | null;
  items: Array<{
    variantId: string;
    quantityPcs: number;
    locationId?: string;
    discountType?: PosDiscountType;
    discountValue?: number;
  }>;
  created_at: string;
  customers?: { customer_code?: string; name_en?: string; name_km?: string } | null;
}

export interface SaleInvoiceRecord {
  id: string;
  invoice_number: string;
  status: string;
  customer_name_snapshot: string;
  customer_phone_snapshot: string | null;
  customer_address_snapshot: string | null;
  recipient_fb_name_snapshot?: string | null;
  price_type: PosPriceType;
  currency_code: CurrencyCode;
  fx_rate_snapshot: number;
  subtotal_usd: number;
  discount_type: PosDiscountType;
  discount_value: number;
  discount_usd: number;
  total_usd: number;
  total_khr: number;
  paid_usd: number;
  outstanding_usd: number;
  seller_name_snapshot: string;
  notes: string | null;
  delivery_status?: CodDeliveryStatus | null;
  courier_name?: string | null;
  shipping_provider_id?: string | null;
  amount_collected_at?: string | null;
  failed_at?: string | null;
  updated_at?: string | null;
  active_waybill?: unknown | null;
  no_waybill_yet?: boolean;
  shipping_providers?: {
    id: string;
    code: string;
    name_en: string;
    name_km: string;
  } | null;
  created_at: string;
  sale_items?: Array<{
    id: string;
    sku_snapshot: string;
    product_name_en_snapshot: string;
    product_name_km_snapshot: string;
    quantity_pcs: number;
    unit_price_usd_snapshot: number;
    unit_price_khr_snapshot: number;
    line_total_usd: number;
    line_total_khr: number;
  }>;
  sale_payments?: Array<{
    id: string;
    payment_number: string;
    payment_method: string;
    currency_code: CurrencyCode;
    amount_original: number;
    amount_usd: number;
    reference_no: string | null;
  }>;
}

export interface PosCategorySummary {
  id: string;
  name: string;
  count: number;
}

export type PosStockState = 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OF_STOCK';

export interface ProductStockSummary {
  totalAvailablePcs: number;
  minThresholdPcs: number;
  status: PosStockState;
}

export interface NormalizedCheckoutPayment {
  paymentMethod: 'CASH' | 'BANK_TRANSFER' | 'ABA' | 'CARD';
  currencyCode: CurrencyCode;
  amountOriginal: number;
  referenceNo: string;
}

export interface NormalizedCheckoutPaymentsResult {
  ok: boolean;
  reason?: 'NON_CASH_EXCEEDS_TOTAL';
  rawPaidUsd: number;
  appliedPaidUsd: number;
  changeUsd: number;
  changeKhr: number;
  hasCashLine: boolean;
  appliedPayments: NormalizedCheckoutPayment[];
}

export function derivePosCategories(
  products: ProductRecord[],
  locale: Locale,
): PosCategorySummary[] {
  const map = new Map<string, PosCategorySummary>();

  for (const product of products) {
    if (!product.categoryId) continue;
    const label =
      (locale === 'km'
        ? product.categoryNameKm || product.categoryNameEn
        : product.categoryNameEn || product.categoryNameKm) || 'Other';

    const existing = map.get(product.categoryId);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(product.categoryId, {
        id: product.categoryId,
        name: label,
        count: 1,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function getProductStockSummary(product: ProductRecord): ProductStockSummary {
  const activeVariants = (product.variants ?? []).filter((v) => v.isActive);
  const variantSum = activeVariants.reduce(
    (sum, v) => sum + Math.max(0, Number(v.totalAvailablePcs ?? 0)),
    0,
  );
  const totalAvailablePcs =
    activeVariants.length > 0
      ? variantSum
      : Math.max(0, Number(product.totalAvailablePcs ?? 0));

  const minThresholdPcs = activeVariants.reduce(
    (maxMin, v) => Math.max(maxMin, Number(v.minStockPcs ?? 0)),
    0,
  );
  const lowCutoff = minThresholdPcs > 0 ? minThresholdPcs : 5;

  let status: PosStockState = 'IN_STOCK';
  if (totalAvailablePcs <= 0) {
    status = 'OUT_OF_STOCK';
  } else if (totalAvailablePcs <= lowCutoff) {
    status = 'LOW_STOCK';
  }

  return {
    totalAvailablePcs,
    minThresholdPcs: lowCutoff,
    status,
  };
}

export type PosStockFilterMode = 'ALL' | 'IN_STOCK' | 'LOW_STOCK' | 'OUT_OR_ANOMALY';

export function hasProductStockAnomaly(product: ProductRecord): boolean {
  if (Number(product.totalAvailablePcs ?? 0) < 0) return true;
  const activeVariants = (product.variants ?? []).filter((v) => v.isActive);
  return activeVariants.some((v) => Number(v.totalAvailablePcs ?? 0) < 0);
}

export function getPrimaryProductImage(product: ProductRecord): string | null {
  if (typeof product.imageUrl === 'string' && product.imageUrl.trim().length > 0) {
    return product.imageUrl.trim();
  }

  const activeMatch = (product.variants ?? []).find(
    (v) => v.isActive && typeof v.imageUrl === 'string' && v.imageUrl.trim().length > 0,
  );
  if (activeMatch?.imageUrl) return activeMatch.imageUrl.trim();

  const anyMatch = (product.variants ?? []).find(
    (v) => typeof v.imageUrl === 'string' && v.imageUrl.trim().length > 0,
  );
  return anyMatch?.imageUrl ? anyMatch.imageUrl.trim() : null;
}

export function getProductInitials(nameEn: string, nameKm: string): string {
  const source = (nameEn || nameKm || 'RP').trim();
  const words = source.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export function normalizePosCheckoutPayments(params: {
  payments: CartPaymentLine[];
  totalDueUsd: number;
  fxRateUsdToKhr: number;
}): NormalizedCheckoutPaymentsResult {
  const fx = params.fxRateUsdToKhr > 0 ? params.fxRateUsdToKhr : 4100;
  const positiveLines = params.payments
    .map((p) => ({
      paymentMethod: p.paymentMethod,
      currencyCode: p.currencyCode,
      amountOriginal: Number(p.amountOriginal) || 0,
      referenceNo: p.referenceNo.trim(),
    }))
    .filter((p) => p.amountOriginal > 0);

  const hasCashLine = positiveLines.some((p) => p.paymentMethod === 'CASH');

  const rawPaidUsd = roundUsd(
    positiveLines.reduce(
      (sum, p) => sum + (p.currencyCode === 'KHR' ? p.amountOriginal / fx : p.amountOriginal),
      0,
    ),
  );

  const overpaidUsd = Math.max(0, roundUsd(rawPaidUsd - params.totalDueUsd));
  if (overpaidUsd <= 0.01) {
    return {
      ok: true,
      rawPaidUsd,
      appliedPaidUsd: rawPaidUsd,
      changeUsd: 0,
      changeKhr: 0,
      hasCashLine,
      appliedPayments: positiveLines,
    };
  }

  const cashPaidUsd = roundUsd(
    positiveLines
      .filter((p) => p.paymentMethod === 'CASH')
      .reduce(
        (sum, p) => sum + (p.currencyCode === 'KHR' ? p.amountOriginal / fx : p.amountOriginal),
        0,
      ),
  );

  if (!hasCashLine || overpaidUsd > cashPaidUsd + 0.01) {
    return {
      ok: false,
      reason: 'NON_CASH_EXCEEDS_TOTAL',
      rawPaidUsd,
      appliedPaidUsd: rawPaidUsd,
      changeUsd: 0,
      changeKhr: 0,
      hasCashLine,
      appliedPayments: [],
    };
  }

  // Deduct physical cash change from CASH lines so submitted payments match totalDueUsd
  // and satisfy backend confirm_pos_checkout invariant (v_paid_usd <= p_total_usd + 0.01).
  let remainingChangeUsd = overpaidUsd;
  const adjustedPayments: NormalizedCheckoutPayment[] = [];

  for (const line of positiveLines) {
    if (line.paymentMethod !== 'CASH' || remainingChangeUsd <= 0) {
      adjustedPayments.push(line);
      continue;
    }

    const lineUsd =
      line.currencyCode === 'KHR' ? line.amountOriginal / fx : line.amountOriginal;
    const deductUsd = Math.min(lineUsd, remainingChangeUsd);
    const netUsd = Math.max(0, lineUsd - deductUsd);
    remainingChangeUsd = roundUsd(remainingChangeUsd - deductUsd);

    const normalizedAmount =
      line.currencyCode === 'KHR' ? roundKhr(netUsd * fx) : roundUsd(netUsd);
    if (normalizedAmount > 0) {
      adjustedPayments.push({
        ...line,
        amountOriginal: normalizedAmount,
      });
    }
  }

  const appliedPaidUsd = roundUsd(
    adjustedPayments.reduce(
      (sum, p) => sum + (p.currencyCode === 'KHR' ? p.amountOriginal / fx : p.amountOriginal),
      0,
    ),
  );

  return {
    ok: true,
    rawPaidUsd,
    appliedPaidUsd,
    changeUsd: overpaidUsd,
    changeKhr: roundKhr(overpaidUsd * fx),
    hasCashLine,
    appliedPayments: adjustedPayments,
  };
}

export function isAllowedCodStatusTransition(
  saleStatus: string,
  currentDeliveryStatus: CodDeliveryStatus | string | null | undefined,
  nextDeliveryStatus: Exclude<CodDeliveryStatus, 'COLLECTED'>,
): boolean {
  if (saleStatus !== 'COD') return false;
  if (currentDeliveryStatus === 'COLLECTED' || currentDeliveryStatus === 'RETURNED') {
    return false;
  }
  const validNext = new Set<Exclude<CodDeliveryStatus, 'COLLECTED'>>([
    'PENDING_DISPATCH',
    'IN_TRANSIT',
    'DELIVERED',
    'FAILED',
    'RETURNED',
  ]);
  return validNext.has(nextDeliveryStatus);
}

export function hasNoWaybillYetBadge(sale: {
  status?: string | null;
  delivery_status?: CodDeliveryStatus | string | null;
  active_waybill?: unknown | null;
}): boolean {
  if (sale.status !== 'COD') return false;
  if (
    sale.delivery_status === 'FAILED' ||
    sale.delivery_status === 'RETURNED' ||
    sale.delivery_status === 'COLLECTED'
  ) {
    return false;
  }
  return !sale.active_waybill;
}

export interface CodStuckEvaluation {
  stuck: boolean;
  ageDays: number;
  referenceTimestamp: string | null;
}

/**
 * Evaluates whether a COD invoice is stuck in FAILED or IN_TRANSIT
 * for at least `minDays` (default 7 days).
 * For FAILED rows, aging uses `failed_at` (fallback `updated_at` / `created_at`).
 * For IN_TRANSIT rows, aging uses `updated_at` (fallback `created_at`).
 */
export function isCodOrderStuck(
  sale: {
    status: string;
    delivery_status?: CodDeliveryStatus | string | null;
    failed_at?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  },
  minDays = 7,
  nowMs = Date.now(),
): CodStuckEvaluation {
  if (
    sale.status !== 'COD' ||
    (sale.delivery_status !== 'FAILED' && sale.delivery_status !== 'IN_TRANSIT')
  ) {
    return { stuck: false, ageDays: 0, referenceTimestamp: null };
  }

  const refTs =
    sale.delivery_status === 'FAILED'
      ? sale.failed_at || sale.updated_at || sale.created_at || null
      : sale.updated_at || sale.created_at || null;

  if (!refTs) {
    return { stuck: false, ageDays: 0, referenceTimestamp: null };
  }

  const refMs = Date.parse(refTs);
  if (!Number.isFinite(refMs)) {
    return { stuck: false, ageDays: 0, referenceTimestamp: refTs };
  }

  const safeMinDays = Math.max(0, Number.isFinite(minDays) ? minDays : 7);
  const elapsedMs = Math.max(0, nowMs - refMs);
  const ageDays = Math.floor(elapsedMs / 86_400_000);
  const stuck = elapsedMs >= safeMinDays * 86_400_000;

  return { stuck, ageDays, referenceTimestamp: refTs };
}

export interface CodReturnableSaleItemInput {
  id: string;
  quantity_pcs: number;
  returned_qty_pcs: number;
  unit_price_usd_snapshot: number;
}

export interface CodAutoReturnItemPayload {
  saleItemId: string;
  stockCondition: 'AVAILABLE';
  quantityPcs: number;
  refundUsd: number;
  debtReductionUsd: number;
}

/**
 * Builds deterministic sales return line payloads to restock all remaining unreturned COD units
 * and allocate the invoice's remaining outstanding balance proportionally across items.
 */
export function buildCodReturnItemsAllocation(
  items: readonly CodReturnableSaleItemInput[],
  targetOutstandingUsd: number,
): CodAutoReturnItemPayload[] {
  const remaining = items
    .map((item) => ({
      id: item.id,
      remQty: Math.max(0, Math.trunc(Number(item.quantity_pcs ?? 0) - Number(item.returned_qty_pcs ?? 0))),
      unitPrice: Math.max(0, Number(item.unit_price_usd_snapshot ?? 0)),
    }))
    .filter((item) => item.remQty > 0);

  if (remaining.length === 0) {
    return [];
  }

  const targetCents = Math.max(0, Math.round(Number(targetOutstandingUsd || 0) * 10_000));
  const weights = remaining.map((item) => Math.max(0, Math.round(item.remQty * item.unitPrice * 10_000)));
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  let allocatedCents = 0;
  return remaining.map((item, idx) => {
    const isLast = idx === remaining.length - 1;
    let itemCents = 0;
    if (targetCents > 0) {
      if (isLast) {
        itemCents = Math.max(0, targetCents - allocatedCents);
      } else if (totalWeight > 0) {
        itemCents = Math.min(
          targetCents - allocatedCents,
          Math.floor((targetCents * weights[idx]!) / totalWeight),
        );
      } else {
        itemCents = Math.min(
          targetCents - allocatedCents,
          Math.floor(targetCents / remaining.length),
        );
      }
      allocatedCents += itemCents;
    }

    return {
      saleItemId: item.id,
      stockCondition: 'AVAILABLE',
      quantityPcs: item.remQty,
      refundUsd: 0,
      debtReductionUsd: Number((itemCents / 10_000).toFixed(4)),
    };
  });
}

export type PosScanMatchResult =
  | { kind: 'VARIANT_MATCH'; product: ProductRecord; variant: ProductVariantRecord }
  | { kind: 'PICK_VARIANT'; product: ProductRecord }
  | { kind: 'NO_MATCH' };

export function looksLikeBarcodeInput(rawQuery: string): boolean {
  const trimmed = rawQuery.trim();
  if (trimmed.length < 4 || /\s/.test(trimmed)) return false;
  return (
    /^\d{4,}$/.test(trimmed) ||
    (/^[A-Za-z0-9._-]{4,}$/.test(trimmed) && /\d/.test(trimmed))
  );
}

export function resolvePosScanMatch(
  catalog: ProductRecord[],
  rawInput: string,
): PosScanMatchResult {
  const code = rawInput.trim().toLowerCase();
  if (!code) return { kind: 'NO_MATCH' };

  for (const prod of catalog) {
    if (!prod.isActive) continue;
    for (const v of prod.variants ?? []) {
      if (v.isActive && v.sku.toLowerCase() === code) {
        return { kind: 'VARIANT_MATCH', product: prod, variant: v };
      }
    }
  }

  const prodMatch = catalog.find(
    (p) =>
      p.isActive &&
      ((p.barcode && p.barcode.toLowerCase() === code) || p.sku.toLowerCase() === code),
  );
  if (!prodMatch) {
    return { kind: 'NO_MATCH' };
  }

  const activeVars = (prodMatch.variants ?? []).filter((v) => v.isActive);
  if (activeVars.length === 1 && activeVars[0]) {
    return { kind: 'VARIANT_MATCH', product: prodMatch, variant: activeVars[0] };
  }
  if (activeVars.length > 1) {
    return { kind: 'PICK_VARIANT', product: prodMatch };
  }

  return { kind: 'NO_MATCH' };
}

export function extractScannableCodeFromQrPayload(rawText: string): string {
  const cleaned = rawText
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .trim();
  if (!cleaned) return '';

  if (cleaned.startsWith('{') && cleaned.endsWith('}')) {
    try {
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;
      for (const key of ['barcode', 'sku', 'code', 'productCode', 'variantSku']) {
        const val = parsed[key];
        if (typeof val === 'string' && val.trim()) {
          return val.trim();
        }
      }
    } catch {
      // Fallback to raw handling if malformed JSON
    }
  }

  const prefixMatch = cleaned.match(/^(?:barcode|sku|code|item)\s*[:=]\s*(.+)$/i);
  if (prefixMatch?.[1] && !/^https?:\/\//i.test(cleaned)) {
    const extracted = prefixMatch[1].trim();
    if (extracted) return extracted;
  }

  if (/^(?:https?|retailpro):\/\//i.test(cleaned)) {
    try {
      const parsedUrl = new URL(cleaned);
      for (const param of ['barcode', 'sku', 'code', 'item']) {
        const paramVal = parsedUrl.searchParams.get(param)?.trim();
        if (paramVal) return paramVal;
      }
      const segments = parsedUrl.pathname
        .split('/')
        .map((seg) => seg.trim())
        .filter(Boolean);
      const lastSeg = segments[segments.length - 1];
      if (lastSeg && looksLikeBarcodeInput(lastSeg)) {
        return lastSeg;
      }
    } catch {
      // Fallback to cleaned string
    }
  }

  return cleaned;
}

export function sortCameraDevicesForScanner<T extends { id: string; label: string }>(
  devices: readonly T[],
): T[] {
  const score = (label: string): number => {
    const lower = label.toLowerCase();
    if (/(back|rear|environment|world|main)/.test(lower)) return 0;
    if (/(front|user|facetime|selfie)/.test(lower)) return 2;
    return 1;
  };
  return [...devices].sort((a, b) => score(a.label) - score(b.label));
}

