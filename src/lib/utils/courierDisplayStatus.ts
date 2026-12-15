import type {
  CodDeliveryStatus,
  CourierShipmentRecord,
  Locale,
  ShipmentReconciliationStatus,
  WaybillReviewStatus,
} from '@/src/types/domain';
import {
  computeExpectedCourierFeeKhr,
  computeNetPayoutKhr,
  DEFAULT_JT_FEE_RULE,
  type CourierFeeRuleParams,
} from '@/src/lib/utils/courierShipments';
import { isAllowedCodStatusTransition } from '@/src/lib/utils/posTerminal';

export type CourierDisplayStatus =
  | 'WAITING_DISPATCH'
  | 'IN_TRANSIT'
  | 'DELIVERED_AWAITING_PAYOUT'
  | 'RECEIVED'
  | 'PAID'
  | 'NEEDS_ATTENTION'
  | 'FAILED_RETURNED';

export type CourierAttentionReasonCode =
  | 'NONE'
  | 'AI_NEEDS_RESCAN'
  | 'AI_DRAFT_PENDING'
  | 'WAYBILL_REJECTED'
  | 'COD_VARIANCE_FLAGGED'
  | 'COD_DISPUTED'
  | 'UNLINKED_WAYBILL'
  | 'SALE_VOIDED';

export interface CourierDisplayStatusInput {
  deliveryStatus?: CodDeliveryStatus | string | null;
  reviewStatus?: WaybillReviewStatus | string | null;
  reconciliationStatus?: ShipmentReconciliationStatus | string | null;
  saleStatus?: string | null;
  saleId?: string | null;
  codAmountKhr?: number | null;
  varianceReason?: string | null;
  receivedAt?: string | null;
}

export interface CourierDisplayStatusResult {
  status: CourierDisplayStatus;
  reasonCode: CourierAttentionReasonCode;
  labelEn: string;
  labelKm: string;
  reasonLabelEn: string | null;
  reasonLabelKm: string | null;
  badgeClass: string;
  canSettle: boolean;
}

interface BilingualLabelMeta {
  en: string;
  km: string;
  badgeClass: string;
}

export const COURIER_DISPLAY_STATUS_META: Record<CourierDisplayStatus, BilingualLabelMeta> = {
  WAITING_DISPATCH: {
    en: 'Waiting Dispatch',
    km: 'រង់ចាំផ្ញើចេញ',
    badgeClass:
      'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  },
  IN_TRANSIT: {
    en: 'In Transit',
    km: 'កំពុងដឹកជញ្ជូន',
    badgeClass:
      'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800',
  },
  DELIVERED_AWAITING_PAYOUT: {
    en: 'Delivered (Awaiting Payout)',
    km: 'បានដឹកដល់ (រង់ចាំទូទាត់)',
    badgeClass:
      'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
  },
  RECEIVED: {
    en: 'Recipient Received',
    km: 'អ្នកទទួលបានទទួល',
    badgeClass:
      'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/40 dark:text-teal-300 dark:border-teal-800',
  },
  PAID: {
    en: 'Paid',
    km: 'បង់រួច',
    badgeClass:
      'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
  },
  NEEDS_ATTENTION: {
    en: 'Needs Attention',
    km: 'ត្រូវការត្រួតពិនិត្យ',
    badgeClass:
      'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800',
  },
  FAILED_RETURNED: {
    en: 'Failed / Returned',
    km: 'បរាជ័យ / ត្រឡប់វិញ',
    badgeClass:
      'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800',
  },
};

export const COURIER_ATTENTION_REASON_META: Record<
  Exclude<CourierAttentionReasonCode, 'NONE'>,
  { en: string; km: string }
> = {
  WAYBILL_REJECTED: {
    en: 'Waybill rejected / detached',
    km: 'ប័ណ្ណដឹកត្រូវបានបដិសេធ ឬផ្តាច់',
  },
  SALE_VOIDED: {
    en: 'Linked invoice is voided or pending void',
    km: 'វិក្កយបត្រភ្ជាប់ត្រូវបានបោះបង់ ឬរង់ចាំបោះបង់',
  },
  COD_DISPUTED: {
    en: 'Payout disputed with courier',
    km: 'មានជម្លោះទូទាត់ជាមួយអ្នកដឹក',
  },
  COD_VARIANCE_FLAGGED: {
    en: 'Payout variance requires approval',
    km: 'មានភាពខុសគ្នាទឹកប្រាក់ត្រូវការអនុម័ត',
  },
  AI_NEEDS_RESCAN: {
    en: 'Barcode mismatch or low AI confidence — rescan/review required',
    km: 'បាកូដមិនត្រូវគ្នា ឬ AI មិនច្បាស់ — ត្រូវការពិនិត្យមុនទូទាត់',
  },
  AI_DRAFT_PENDING: {
    en: 'AI draft waiting approval before payout',
    km: 'ព្រាង AI រង់ចាំការអនុម័តមុនទូទាត់',
  },
  UNLINKED_WAYBILL: {
    en: 'Not linked to a COD invoice yet',
    km: 'មិនទាន់ភ្ជាប់ជាមួយវិក្កយបត្រ COD',
  },
};

function normalizeToken(value?: string | null): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function buildResult(
  status: CourierDisplayStatus,
  reasonCode: CourierAttentionReasonCode,
  canSettle: boolean,
): CourierDisplayStatusResult {
  const statusMeta = COURIER_DISPLAY_STATUS_META[status];
  const reasonMeta = reasonCode === 'NONE' ? null : COURIER_ATTENTION_REASON_META[reasonCode];
  return {
    status,
    reasonCode,
    labelEn: statusMeta.en,
    labelKm: statusMeta.km,
    reasonLabelEn: reasonMeta?.en ?? null,
    reasonLabelKm: reasonMeta?.km ?? null,
    badgeClass: statusMeta.badgeClass,
    canSettle,
  };
}

/**
 * Maps the 3 courier/waybill DB state dimensions (`delivery_status`, `review_status`,
 * `reconciliation_status`) + `sale_status` into ONE staff-facing display status.
 *
 * Precedence keeps backend money/review rules transparent:
 * 1. Review/exception/integrity blocks (`REJECTED`, `VOIDED`, `DISPUTED`,
 *    `VARIANCE_FLAGGED`, `NEEDS_RESCAN`, `DRAFT_AI`, unlinked) -> `NEEDS_ATTENTION`
 * 2. Failed or returned parcel (`FAILED`, `RETURNED`) -> `FAILED_RETURNED`
 * 3. Settled / collected / already paid -> `PAID`
 * 4. Delivered awaiting courier transfer -> `DELIVERED_AWAITING_PAYOUT`
 * 5. In transit -> `IN_TRANSIT`
 * 6. Pending dispatch / default -> `WAITING_DISPATCH`
 */
export function deriveCourierDisplayStatus(
  input: CourierDisplayStatusInput,
): CourierDisplayStatusResult {
  const delivery = normalizeToken(input.deliveryStatus);
  const review = normalizeToken(input.reviewStatus);
  const recon = normalizeToken(input.reconciliationStatus);
  const sale = normalizeToken(input.saleStatus);
  const hasExplicitNoSale =
    input.saleId === null || (input.saleId === undefined && sale === '');

  // 1. Attention / approval / exception states (must never be masked)
  if (review === 'REJECTED') {
    return buildResult('NEEDS_ATTENTION', 'WAYBILL_REJECTED', false);
  }
  if (sale === 'VOIDED' || sale === 'VOID_PENDING') {
    return buildResult('NEEDS_ATTENTION', 'SALE_VOIDED', false);
  }
  if (recon === 'DISPUTED') {
    return buildResult('NEEDS_ATTENTION', 'COD_DISPUTED', false);
  }
  if (recon === 'VARIANCE_FLAGGED') {
    return buildResult('NEEDS_ATTENTION', 'COD_VARIANCE_FLAGGED', false);
  }
  if (review === 'NEEDS_RESCAN') {
    return buildResult('NEEDS_ATTENTION', 'AI_NEEDS_RESCAN', false);
  }
  if (review === 'DRAFT_AI') {
    return buildResult('NEEDS_ATTENTION', 'AI_DRAFT_PENDING', false);
  }
  if (hasExplicitNoSale && recon !== 'SETTLED') {
    return buildResult('NEEDS_ATTENTION', 'UNLINKED_WAYBILL', false);
  }

  // 2. Parcel delivery failure or return
  if (delivery === 'FAILED' || delivery === 'RETURNED') {
    return buildResult('FAILED_RETURNED', 'NONE', false);
  }

  // 3. Settled via courier payout batch vs Recipient Received vs already paid
  if (recon === 'SETTLED') {
    return buildResult('PAID', 'NONE', false);
  }
  if (delivery === 'COLLECTED' || Boolean(input.receivedAt)) {
    return buildResult('RECEIVED', 'NONE', false);
  }

  const isCodSale = sale === 'COD';
  const isPaidSale = sale === 'PAID' || sale === 'COMPLETED';
  const isZeroCod =
    input.codAmountKhr !== undefined &&
    input.codAmountKhr !== null &&
    Math.round(Number(input.codAmountKhr)) <= 0;

  if (delivery === 'DELIVERED') {
    if (!isCodSale && (isPaidSale || isZeroCod)) {
      return buildResult('PAID', 'NONE', false);
    }
    const eligibleForSettlement =
      isCodSale &&
      recon === 'UNRECONCILED' &&
      (review === '' || review === 'APPROVED' || review === 'LINKED');
    return buildResult('DELIVERED_AWAITING_PAYOUT', 'NONE', eligibleForSettlement);
  }

  if (delivery === 'IN_TRANSIT') {
    return buildResult('IN_TRANSIT', 'NONE', false);
  }

  if (delivery === 'PENDING_DISPATCH') {
    return buildResult('WAITING_DISPATCH', 'NONE', false);
  }

  // Fallback when deliveryStatus is null (e.g. direct POS PAID receipt or un-dispatched COD)
  if (isPaidSale) {
    return buildResult('PAID', 'NONE', false);
  }

  return buildResult('WAITING_DISPATCH', 'NONE', false);
}

export function getCourierDisplayLabel(
  result: Pick<CourierDisplayStatusResult, 'labelEn' | 'labelKm'>,
  locale: Locale,
): string {
  return locale === 'km' ? result.labelKm : result.labelEn;
}

export function getCourierAttentionReasonLabel(
  result: Pick<CourierDisplayStatusResult, 'reasonLabelEn' | 'reasonLabelKm'>,
  locale: Locale,
): string | null {
  return locale === 'km' ? result.reasonLabelKm : result.reasonLabelEn;
}

export interface InTransitActionAvailability {
  canMarkDelivered: boolean;
  canMarkFailed: boolean;
  canMarkReturned: boolean;
}

/**
 * Shared guard for B3: For IN_TRANSIT COD orders, expose only "Delivered" and
 * "Failed/Returned", backed by existing transition rules (`isAllowedCodStatusTransition`).
 */
export function getInTransitActionAvailability(
  saleStatus?: string | null,
  deliveryStatus?: string | null,
): InTransitActionAvailability {
  const safeSaleStatus = saleStatus ?? '';
  return {
    canMarkDelivered: isAllowedCodStatusTransition(safeSaleStatus, deliveryStatus, 'DELIVERED'),
    canMarkFailed: isAllowedCodStatusTransition(safeSaleStatus, deliveryStatus, 'FAILED'),
    canMarkReturned: isAllowedCodStatusTransition(safeSaleStatus, deliveryStatus, 'RETURNED'),
  };
}

export interface WeeklyCloseReadyItem {
  shipment: CourierShipmentRecord;
  derived: CourierDisplayStatusResult;
  expectedFeeKhr: number;
  expectedNetKhr: number;
}

export interface WeeklyCloseExceptionItem {
  shipment: CourierShipmentRecord;
  derived: CourierDisplayStatusResult;
  expectedFeeKhr: number;
  expectedNetKhr: number;
}

export interface WeeklyClosePartitionResult {
  readyShipments: WeeklyCloseReadyItem[];
  exceptionShipments: WeeklyCloseExceptionItem[];
}

export interface WeeklyCloseAllocationItem {
  shipmentId: string;
  awbNumber: string;
  invoiceNumber: string | null;
  recipientName: string | null;
  shipDate: string;
  expectedCodKhr: number;
  expectedCourierFeeKhr: number;
  expectedNetKhr: number;
  reportedCodKhr: number;
  reportedCourierFeeKhr: number;
  reportedNetPaidKhr: number;
  varianceKhr: number;
  isOutsideTolerance: boolean;
}

export type WeeklyCloseBlockReasonCode =
  | 'NO_SELECTION'
  | 'INVALID_TRANSFER'
  | 'ALLOCATION_MISMATCH'
  | 'PERMISSION_REQUIRED'
  | 'REASON_REQUIRED';

export interface WeeklyCloseBatchPlan {
  selectedCount: number;
  expectedCodTotalKhr: number;
  expectedFeeTotalKhr: number;
  expectedNetTotalKhr: number;
  transferredTotalKhr: number;
  totalDiffKhr: number;
  toleranceKhr: number;
  isOutsideTolerance: boolean;
  withinToleranceItems: WeeklyCloseAllocationItem[];
  outsideToleranceItems: WeeklyCloseAllocationItem[];
  itemsPayload: Array<{
    shipmentId: string;
    reportedCodKhr: number;
    reportedCourierFeeKhr: number;
    reportedNetPaidKhr: number;
  }>;
  acknowledgeVariance: boolean;
  requiresVarianceApproval: boolean;
  canSubmit: boolean;
  blockReasonCode: WeeklyCloseBlockReasonCode | null;
}

/**
 * Partitions unpaid COD shipments for weekly finance closing:
 * - `readyShipments`: DELIVERED_AWAITING_PAYOUT & settle-eligible (not settled, no payout batch, approved/linked).
 * - `exceptionShipments`: open non-zero COD shipments requiring attention or not yet delivered.
 */
export function partitionShipmentsForWeeklyClose(
  shipments: readonly CourierShipmentRecord[],
  feeRule: CourierFeeRuleParams = DEFAULT_JT_FEE_RULE,
): WeeklyClosePartitionResult {
  const readyShipments: WeeklyCloseReadyItem[] = [];
  const exceptionShipments: WeeklyCloseExceptionItem[] = [];

  for (const shipment of shipments) {
    if (shipment.reviewStatus === 'REJECTED') continue;
    const codKhr = Math.max(0, Math.round(Number(shipment.codAmountKhr ?? 0)));
    if (codKhr <= 0) continue;

    const derived = deriveCourierDisplayStatus({
      deliveryStatus: shipment.saleDeliveryStatus ?? null,
      reviewStatus: shipment.reviewStatus,
      reconciliationStatus: shipment.reconciliationStatus,
      saleStatus: shipment.saleStatus ?? null,
      saleId: shipment.saleId ?? null,
      codAmountKhr: codKhr,
      varianceReason: shipment.varianceReason ?? null,
      receivedAt: shipment.receivedAt ?? null,
    });

    if (
      derived.status === 'PAID' ||
      derived.status === 'RECEIVED' ||
      shipment.payoutBatchId
    ) {
      continue;
    }

    const expectedFeeKhr =
      Number(shipment.expectedCourierFeeKhr ?? 0) > 0
        ? Math.round(Number(shipment.expectedCourierFeeKhr))
        : computeExpectedCourierFeeKhr(codKhr, feeRule);
    const expectedNetKhr = computeNetPayoutKhr(codKhr, expectedFeeKhr);

    if (derived.status === 'DELIVERED_AWAITING_PAYOUT' && derived.canSettle) {
      readyShipments.push({
        shipment,
        derived,
        expectedFeeKhr,
        expectedNetKhr,
      });
    } else {
      exceptionShipments.push({
        shipment,
        derived,
        expectedFeeKhr,
        expectedNetKhr,
      });
    }
  }

  readyShipments.sort((a, b) => a.shipment.shipDate.localeCompare(b.shipment.shipDate));
  exceptionShipments.sort((a, b) => a.shipment.shipDate.localeCompare(b.shipment.shipDate));

  return { readyShipments, exceptionShipments };
}

/**
 * Builds an atomic payout-batch payload from the weekly finance close inputs:
 * - Compares entered courier transfer amount against expected net total.
 * - Preserves `reportedNetPaidKhr === reportedCodKhr - reportedCourierFeeKhr` for `0024` RPC checks.
 * - Flags out-of-tolerance batches/items (`> toleranceKhr`) so `cod.variance.approve` + reason are enforced.
 */
export function buildWeeklyCloseBatchPlan(params: {
  readyItems: readonly WeeklyCloseReadyItem[];
  selectedIds: ReadonlySet<string>;
  transferredAmountKhr: number | null;
  toleranceKhr?: number;
  canApproveVariance: boolean;
  varianceReason: string;
  perShipmentNetOverrides?: Readonly<Record<string, number>>;
}): WeeklyCloseBatchPlan {
  const safeTolerance = Math.max(0, Math.round(Number(params.toleranceKhr ?? 100)));
  const selected = params.readyItems.filter((item) => params.selectedIds.has(item.shipment.id));

  let expectedCodTotalKhr = 0;
  let expectedFeeTotalKhr = 0;
  let expectedNetTotalKhr = 0;
  for (const item of selected) {
    expectedCodTotalKhr += Math.max(0, Math.round(Number(item.shipment.codAmountKhr ?? 0)));
    expectedFeeTotalKhr += Math.max(0, Math.round(item.expectedFeeKhr));
    expectedNetTotalKhr += Math.max(0, Math.round(item.expectedNetKhr));
  }

  const rawTransfer = params.transferredAmountKhr;
  const hasValidTransfer =
    rawTransfer !== null && Number.isFinite(rawTransfer) && Math.round(rawTransfer) >= 0;
  const transferredTotalKhr = hasValidTransfer ? Math.round(rawTransfer) : 0;

  if (selected.length === 0) {
    return {
      selectedCount: 0,
      expectedCodTotalKhr: 0,
      expectedFeeTotalKhr: 0,
      expectedNetTotalKhr: 0,
      transferredTotalKhr,
      totalDiffKhr: transferredTotalKhr,
      toleranceKhr: safeTolerance,
      isOutsideTolerance: false,
      withinToleranceItems: [],
      outsideToleranceItems: [],
      itemsPayload: [],
      acknowledgeVariance: false,
      requiresVarianceApproval: false,
      canSubmit: false,
      blockReasonCode: 'NO_SELECTION',
    };
  }

  const baseNets = selected.map((item) => {
    const override = params.perShipmentNetOverrides?.[item.shipment.id];
    if (override !== undefined && Number.isFinite(override) && override >= 0) {
      return Math.round(override);
    }
    return Math.max(0, Math.round(item.expectedNetKhr));
  });

  const targetTotal = hasValidTransfer ? transferredTotalKhr : expectedNetTotalKhr;
  const baseSum = baseNets.reduce((sum, n) => sum + n, 0);
  let remainingDiff = targetTotal - baseSum;

  const finalNets = [...baseNets];
  if (remainingDiff !== 0) {
    for (let idx = selected.length - 1; idx >= 0 && remainingDiff !== 0; idx--) {
      const id = selected[idx]!.shipment.id;
      const isManuallyOverridden =
        params.perShipmentNetOverrides?.[id] !== undefined &&
        Number.isFinite(params.perShipmentNetOverrides[id]);
      if (isManuallyOverridden) continue;

      const current = finalNets[idx]!;
      const next = Math.max(0, current + remainingDiff);
      remainingDiff -= next - current;
      finalNets[idx] = next;
    }
  }

  const allocationItems: WeeklyCloseAllocationItem[] = selected.map((item, idx) => {
    const reportedNetPaidKhr = finalNets[idx]!;
    const reportedCourierFeeKhr = Math.max(0, Math.round(item.expectedFeeKhr));
    const reportedCodKhr = Math.max(0, reportedNetPaidKhr + reportedCourierFeeKhr);
    const varianceKhr = reportedNetPaidKhr - item.expectedNetKhr;
    const isOutsideTolerance = Math.abs(varianceKhr) > safeTolerance;

    return {
      shipmentId: item.shipment.id,
      awbNumber: item.shipment.awbNumber,
      invoiceNumber: item.shipment.invoiceNumber ?? null,
      recipientName: item.shipment.recipientNameWaybill ?? null,
      shipDate: item.shipment.shipDate,
      expectedCodKhr: Math.max(0, Math.round(Number(item.shipment.codAmountKhr ?? 0))),
      expectedCourierFeeKhr: item.expectedFeeKhr,
      expectedNetKhr: item.expectedNetKhr,
      reportedCodKhr,
      reportedCourierFeeKhr,
      reportedNetPaidKhr,
      varianceKhr,
      isOutsideTolerance,
    };
  });

  const allocatedSum = allocationItems.reduce((sum, it) => sum + it.reportedNetPaidKhr, 0);
  const totalDiffKhr = targetTotal - expectedNetTotalKhr;
  const outsideToleranceItems = allocationItems.filter((it) => it.isOutsideTolerance);
  const withinToleranceItems = allocationItems.filter((it) => !it.isOutsideTolerance);

  const isOutsideTolerance =
    Math.abs(totalDiffKhr) > safeTolerance || outsideToleranceItems.length > 0;
  const requiresVarianceApproval = isOutsideTolerance;

  let blockReasonCode: WeeklyCloseBlockReasonCode | null = null;
  if (!hasValidTransfer) {
    blockReasonCode = 'INVALID_TRANSFER';
  } else if (allocatedSum !== targetTotal) {
    blockReasonCode = 'ALLOCATION_MISMATCH';
  } else if (requiresVarianceApproval && !params.canApproveVariance) {
    blockReasonCode = 'PERMISSION_REQUIRED';
  } else if (requiresVarianceApproval && params.varianceReason.trim().length < 3) {
    blockReasonCode = 'REASON_REQUIRED';
  }

  return {
    selectedCount: allocationItems.length,
    expectedCodTotalKhr,
    expectedFeeTotalKhr,
    expectedNetTotalKhr,
    transferredTotalKhr,
    totalDiffKhr,
    toleranceKhr: safeTolerance,
    isOutsideTolerance,
    withinToleranceItems,
    outsideToleranceItems,
    itemsPayload: allocationItems.map((it) => ({
      shipmentId: it.shipmentId,
      reportedCodKhr: it.reportedCodKhr,
      reportedCourierFeeKhr: it.reportedCourierFeeKhr,
      reportedNetPaidKhr: it.reportedNetPaidKhr,
    })),
    acknowledgeVariance: requiresVarianceApproval,
    requiresVarianceApproval,
    canSubmit: blockReasonCode === null,
    blockReasonCode,
  };
}
