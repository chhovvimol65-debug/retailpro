import { canApproveCourierVariance, canManageAllCodOrders } from '@/src/lib/permissions/rbac';
import { deriveCourierDisplayStatus } from '@/src/lib/utils/courierDisplayStatus';
import { normalizeAwbNumber } from '@/src/lib/utils/courierShipments';
import { roundUsd } from '@/src/lib/utils/currency';
import type {
  CodDeliveryStatus,
  CourierShipmentRecord,
  PermissionKey,
  ShipmentReconciliationStatus,
  WaybillReviewStatus,
} from '@/src/types/domain';

export const COURIER_EXCEPTION_REASON_CODES = [
  'COD_NO_WAYBILL',
  'AI_UNSURE',
  'BARCODE_MISMATCH',
  'UNLINKED_WAYBILL',
  'DELIVERED_UNPAID_OVERDUE',
  'IN_TRANSIT_OVERDUE',
  'VARIANCE_FLAGGED',
  'COD_DISPUTED',
  'DUPLICATE_AWB_ATTEMPT',
] as const;

export type CourierExceptionReasonCode = (typeof COURIER_EXCEPTION_REASON_CODES)[number];

export type CourierExceptionNextActionCode =
  | 'UPLOAD_WAYBILL'
  | 'APPROVE_AI_WAYBILL'
  | 'RESCAN_WAYBILL'
  | 'LINK_INVOICE'
  | 'SETTLE_PAYOUT'
  | 'MARK_DELIVERED'
  | 'RESOLVE_VARIANCE'
  | 'RESOLVE_DISPUTE'
  | 'INSPECT_DUPLICATE_AWB';

export interface CourierExceptionNextAction {
  code: CourierExceptionNextActionCode;
  labelEn: string;
  labelKm: string;
  requiredPermission: PermissionKey;
  allowed: boolean;
}

export interface CourierExceptionItem {
  id: string;
  sourceType: 'SHIPMENT' | 'SALE' | 'EXTRACTION' | 'AUDIT_LOG';
  reasonCode: CourierExceptionReasonCode;
  reasonLabelEn: string;
  reasonLabelKm: string;
  reasonBadgeClass: string;
  displayStatus: ReturnType<typeof deriveCourierDisplayStatus>['status'];
  displayLabelEn: string;
  displayLabelKm: string;
  displayBadgeClass: string;
  ageDays: number;
  ageHours?: number;
  referenceDate: string;
  amountKhr: number;
  amountUsd: number;
  shippingProviderId: string | null;
  providerCode: string | null;
  providerNameEn: string | null;
  providerNameKm: string | null;
  shipmentId: string | null;
  saleId: string | null;
  extractionId: string | null;
  awbNumber: string | null;
  invoiceNumber: string | null;
  recipientName: string | null;
  reviewStatus: WaybillReviewStatus | null;
  reconciliationStatus: ShipmentReconciliationStatus | null;
  saleDeliveryStatus: CodDeliveryStatus | null;
  shipment?: CourierShipmentRecord | null;
  nextAction: CourierExceptionNextAction;
}

export const COURIER_EXCEPTION_REASON_META: Record<
  CourierExceptionReasonCode,
  {
    labelEn: string;
    labelKm: string;
    badgeClass: string;
  }
> = {
  COD_NO_WAYBILL: {
    labelEn: 'No Waybill Yet (Overdue)',
    labelKm: 'មិនទាន់មានប័ណ្ណដឹក (ហួសម៉ោង)',
    badgeClass:
      'bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-700',
  },
  AI_UNSURE: {
    labelEn: 'AI Unsure (Review Required)',
    labelKm: 'AI មិនច្បាស់ (ត្រូវការពិនិត្យ)',
    badgeClass:
      'bg-indigo-50 text-indigo-800 border-indigo-200 dark:bg-indigo-950/40 dark:text-indigo-300 dark:border-indigo-800',
  },
  BARCODE_MISMATCH: {
    labelEn: 'Barcode Mismatch',
    labelKm: 'បាកូដមិនត្រូវគ្នា',
    badgeClass:
      'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800',
  },
  UNLINKED_WAYBILL: {
    labelEn: 'Not Linked to Invoice',
    labelKm: 'មិនទាន់ភ្ជាប់វិក្កយបត្រ',
    badgeClass:
      'bg-orange-50 text-orange-800 border-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:border-orange-800',
  },
  DELIVERED_UNPAID_OVERDUE: {
    labelEn: 'Delivered & Unpaid Overdue',
    labelKm: 'បានដឹកដល់តែមិនទាន់បង់យូរ',
    badgeClass:
      'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
  },
  IN_TRANSIT_OVERDUE: {
    labelEn: 'In Transit Overdue',
    labelKm: 'កំពុងដឹកជញ្ជូនយូរហួសកំណត់',
    badgeClass:
      'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:border-sky-800',
  },
  VARIANCE_FLAGGED: {
    labelEn: 'Payout Variance Flagged',
    labelKm: 'មានភាពខុសគ្នាទឹកប្រាក់ទូទាត់',
    badgeClass:
      'bg-red-50 text-red-800 border-red-200 dark:bg-red-950/40 dark:text-red-300 dark:border-red-800',
  },
  COD_DISPUTED: {
    labelEn: 'Payout Disputed',
    labelKm: 'មានជម្លោះទូទាត់ជាមួយអ្នកដឹក',
    badgeClass:
      'bg-purple-50 text-purple-800 border-purple-200 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-800',
  },
  DUPLICATE_AWB_ATTEMPT: {
    labelEn: 'Duplicate AWB Attempt',
    labelKm: 'ព្យាយាមបញ្ចូលលេខ AWB ស្ទួន',
    badgeClass:
      'bg-slate-100 text-slate-800 border-slate-300 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700',
  },
};

export interface ExceptionPermissionContext {
  actorProfileId: string;
  effectivePermissions: readonly string[];
}

export function buildExceptionNextAction(
  reasonCode: CourierExceptionReasonCode,
  ctx: ExceptionPermissionContext,
  options?: { saleSellerId?: string | null; hasShipment?: boolean },
): CourierExceptionNextAction {
  const canApprove = canApproveCourierVariance(ctx.effectivePermissions);
  const canManageWaybill = ctx.effectivePermissions.includes('cod.waybill.manage');
  const hasPosAccess = ctx.effectivePermissions.includes('pos.access');
  const canManageAllCod = canManageAllCodOrders(ctx.effectivePermissions);
  const isOwner = Boolean(options?.saleSellerId && options.saleSellerId === ctx.actorProfileId);
  const canUpdateSaleDelivery = hasPosAccess && (canManageAllCod || !options?.saleSellerId || isOwner);

  switch (reasonCode) {
    case 'COD_NO_WAYBILL':
      return {
        code: 'UPLOAD_WAYBILL',
        labelEn: 'Upload Waybill',
        labelKm: 'ផ្ទុកឡើងប័ណ្ណដឹក',
        requiredPermission: 'cod.waybill.manage',
        allowed: canManageWaybill && (canManageAllCod || !options?.saleSellerId || isOwner),
      };
    case 'AI_UNSURE':
      return {
        code: 'APPROVE_AI_WAYBILL',
        labelEn: 'Review & Approve',
        labelKm: 'ត្រួតពិនិត្យ និងអនុម័ត',
        requiredPermission: 'cod.variance.approve',
        allowed: canApprove,
      };
    case 'BARCODE_MISMATCH':
      return {
        code: 'RESCAN_WAYBILL',
        labelEn: 'Rescan / Fix Barcodes',
        labelKm: 'ស្កេនឡើងវិញ / កែបាកូដ',
        requiredPermission: 'cod.waybill.manage',
        allowed: canManageWaybill && (canManageAllCod || !options?.saleSellerId || isOwner),
      };
    case 'UNLINKED_WAYBILL':
      return {
        code: 'LINK_INVOICE',
        labelEn: 'Attach to Invoice',
        labelKm: 'ភ្ជាប់ទៅវិក្កយបត្រ',
        requiredPermission: 'cod.waybill.manage',
        allowed: canManageWaybill,
      };
    case 'DELIVERED_UNPAID_OVERDUE':
      return {
        code: 'SETTLE_PAYOUT',
        labelEn: options?.hasShipment === false ? 'Attach / Settle COD' : 'Settle Payout',
        labelKm: options?.hasShipment === false ? 'ភ្ជាប់ / ទូទាត់ COD' : 'ទូទាត់បញ្ជីប្រាក់',
        requiredPermission: 'cod.waybill.manage',
        allowed: canManageWaybill || hasPosAccess,
      };
    case 'IN_TRANSIT_OVERDUE':
      return {
        code: 'MARK_DELIVERED',
        labelEn: 'Mark Delivered',
        labelKm: 'បញ្ជាក់បានដឹកដល់',
        requiredPermission: 'pos.access',
        allowed: canUpdateSaleDelivery,
      };
    case 'VARIANCE_FLAGGED':
      return {
        code: 'RESOLVE_VARIANCE',
        labelEn: 'Resolve Variance',
        labelKm: 'ដោះស្រាយភាពខុសគ្នា',
        requiredPermission: 'cod.variance.approve',
        allowed: canApprove,
      };
    case 'COD_DISPUTED':
      return {
        code: 'RESOLVE_DISPUTE',
        labelEn: 'Resolve Dispute',
        labelKm: 'ដោះស្រាយជម្លោះ',
        requiredPermission: 'cod.variance.approve',
        allowed: canApprove,
      };
    case 'DUPLICATE_AWB_ATTEMPT':
      return {
        code: 'INSPECT_DUPLICATE_AWB',
        labelEn: 'Inspect Active Waybill',
        labelKm: 'ពិនិត្យប័ណ្ណដែលមានស្រាប់',
        requiredPermission: 'cod.waybill.manage',
        allowed: canManageWaybill,
      };
  }
}

export function computeExceptionAgeDays(
  referenceDate: string | null | undefined,
  nowMs = Date.now(),
): { ageDays: number; elapsedMs: number; referenceIso: string } {
  if (!referenceDate) {
    return {
      ageDays: 0,
      elapsedMs: 0,
      referenceIso: new Date(nowMs).toISOString().slice(0, 10),
    };
  }
  const normalized =
    /^\d{4}-\d{2}-\d{2}$/.test(referenceDate.trim())
      ? `${referenceDate.trim()}T00:00:00.000Z`
      : referenceDate.trim();
  const refMs = Date.parse(normalized);
  if (!Number.isFinite(refMs)) {
    return {
      ageDays: 0,
      elapsedMs: 0,
      referenceIso: referenceDate,
    };
  }
  const elapsedMs = Math.max(0, nowMs - refMs);
  const ageDays = Math.floor(elapsedMs / 86_400_000);
  return {
    ageDays,
    elapsedMs,
    referenceIso: referenceDate.slice(0, 10),
  };
}

export function hasWaybillBarcodeMismatch(input: {
  awbNumber?: string | null;
  barcodeTopAwb?: string | null;
  barcodeBottomAwb?: string | null;
  tripleCheckPassed?: boolean;
}): boolean {
  const awb = input.awbNumber ? normalizeAwbNumber(input.awbNumber) : '';
  const top = input.barcodeTopAwb ? normalizeAwbNumber(input.barcodeTopAwb) : '';
  const bottom = input.barcodeBottomAwb ? normalizeAwbNumber(input.barcodeBottomAwb) : '';

  if (top && awb && top !== awb) return true;
  if (bottom && awb && bottom !== awb) return true;
  if (top && bottom && top !== bottom) return true;
  if (input.tripleCheckPassed === false && Boolean(top || bottom)) return true;
  return false;
}

export interface EvaluateShipmentExceptionParams {
  shipment: CourierShipmentRecord;
  saleSellerId?: string | null;
  saleUpdatedAt?: string | null;
  saleCreatedAt?: string | null;
  saleOutstandingUsd?: number | null;
  saleTotalKhr?: number | null;
  saleFxRate?: number | null;
  thresholds: {
    deliveredUnpaidOverdueDays: number;
    inTransitOverdueDays: number;
  };
  permCtx: ExceptionPermissionContext;
  nowMs?: number;
}

export function evaluateShipmentForExceptionQueue(
  params: EvaluateShipmentExceptionParams,
): CourierExceptionItem | null {
  const { shipment, thresholds, permCtx } = params;
  if (shipment.reviewStatus === 'REJECTED') {
    return null;
  }

  const nowMs = params.nowMs ?? Date.now();
  const derived = deriveCourierDisplayStatus({
    deliveryStatus: shipment.saleDeliveryStatus ?? null,
    reviewStatus: shipment.reviewStatus,
    reconciliationStatus: shipment.reconciliationStatus,
    saleStatus: shipment.saleStatus ?? null,
    saleId: shipment.saleId ?? null,
    codAmountKhr: shipment.codAmountKhr,
    varianceReason: shipment.varianceReason ?? null,
  });

  // Ignore voided/rejected or already written-off/settled rows
  if (derived.reasonCode === 'WAYBILL_REJECTED' || derived.reasonCode === 'SALE_VOIDED') {
    return null;
  }

  const fxRate =
    Number(shipment.retailproFxRateSnapshot ?? 0) > 0
      ? Number(shipment.retailproFxRateSnapshot)
      : Number(shipment.courierFxRate ?? 0) > 0
        ? Number(shipment.courierFxRate)
        : Number(params.saleFxRate ?? 0) > 0
          ? Number(params.saleFxRate)
          : 4100;

  const amountKhr = Math.max(
    0,
    Math.round(
      Number(shipment.codAmountKhr ?? 0) > 0
        ? Number(shipment.codAmountKhr)
        : Number(params.saleTotalKhr ?? 0),
    ),
  );
  const amountUsd =
    Number(shipment.codAmountUsd ?? 0) > 0
      ? roundUsd(Number(shipment.codAmountUsd))
      : params.saleOutstandingUsd !== null &&
          params.saleOutstandingUsd !== undefined &&
          Number(params.saleOutstandingUsd) > 0
        ? roundUsd(Number(params.saleOutstandingUsd))
        : amountKhr > 0 && fxRate > 0
          ? roundUsd(amountKhr / fxRate)
          : 0;

  let reasonCode: CourierExceptionReasonCode | null = null;
  let refDateRaw: string | null = shipment.shipDate || shipment.createdAt;

  if (derived.reasonCode === 'COD_DISPUTED') {
    reasonCode = 'COD_DISPUTED';
    refDateRaw = shipment.updatedAt || shipment.shipDate || shipment.createdAt;
  } else if (derived.reasonCode === 'COD_VARIANCE_FLAGGED') {
    reasonCode = 'VARIANCE_FLAGGED';
    refDateRaw = shipment.updatedAt || shipment.shipDate || shipment.createdAt;
  } else if (
    derived.reasonCode === 'AI_NEEDS_RESCAN' ||
    derived.reasonCode === 'AI_DRAFT_PENDING'
  ) {
    const mismatch = hasWaybillBarcodeMismatch({
      awbNumber: shipment.awbNumber,
      barcodeTopAwb: shipment.barcodeTopAwb,
      barcodeBottomAwb: shipment.barcodeBottomAwb,
      tripleCheckPassed: shipment.tripleCheckPassed,
    });
    reasonCode = mismatch ? 'BARCODE_MISMATCH' : 'AI_UNSURE';
    refDateRaw = shipment.createdAt || shipment.shipDate;
  } else if (derived.reasonCode === 'UNLINKED_WAYBILL') {
    reasonCode = 'UNLINKED_WAYBILL';
    refDateRaw = shipment.shipDate || shipment.createdAt;
  } else if (
    !shipment.saleWrittenOffAt &&
    shipment.reconciliationStatus !== 'SETTLED' &&
    shipment.saleStatus === 'COD'
  ) {
    const statusAgeRef = params.saleUpdatedAt || shipment.shipDate || params.saleCreatedAt || shipment.createdAt;
    const { elapsedMs } = computeExceptionAgeDays(statusAgeRef, nowMs);
    if (
      shipment.saleDeliveryStatus === 'DELIVERED' &&
      (params.saleOutstandingUsd === undefined ||
        params.saleOutstandingUsd === null ||
        Number(params.saleOutstandingUsd) > 0.005)
    ) {
      if (elapsedMs > thresholds.deliveredUnpaidOverdueDays * 86_400_000) {
        reasonCode = 'DELIVERED_UNPAID_OVERDUE';
        refDateRaw = statusAgeRef;
      }
    } else if (shipment.saleDeliveryStatus === 'IN_TRANSIT') {
      if (elapsedMs > thresholds.inTransitOverdueDays * 86_400_000) {
        reasonCode = 'IN_TRANSIT_OVERDUE';
        refDateRaw = statusAgeRef;
      }
    }
  }

  if (!reasonCode) {
    return null;
  }

  const age = computeExceptionAgeDays(refDateRaw, nowMs);
  const meta = COURIER_EXCEPTION_REASON_META[reasonCode];
  const nextAction = buildExceptionNextAction(reasonCode, permCtx, {
    saleSellerId: params.saleSellerId,
    hasShipment: true,
  });

  return {
    id: `shipment:${shipment.id}:${reasonCode}`,
    sourceType: 'SHIPMENT',
    reasonCode,
    reasonLabelEn: meta.labelEn,
    reasonLabelKm: meta.labelKm,
    reasonBadgeClass: meta.badgeClass,
    displayStatus: derived.status,
    displayLabelEn: derived.labelEn,
    displayLabelKm: derived.labelKm,
    displayBadgeClass: derived.badgeClass,
    ageDays: age.ageDays,
    referenceDate: age.referenceIso,
    amountKhr,
    amountUsd,
    shippingProviderId: shipment.shippingProviderId,
    providerCode: shipment.providerCode ?? null,
    providerNameEn: shipment.providerNameEn ?? null,
    providerNameKm: shipment.providerNameKm ?? null,
    shipmentId: shipment.id,
    saleId: shipment.saleId ?? null,
    extractionId: shipment.extractionId ?? null,
    awbNumber: shipment.awbNumber,
    invoiceNumber: shipment.invoiceNumber ?? null,
    recipientName: shipment.recipientNameWaybill ?? null,
    reviewStatus: shipment.reviewStatus,
    reconciliationStatus: shipment.reconciliationStatus,
    saleDeliveryStatus: shipment.saleDeliveryStatus ?? null,
    shipment,
    nextAction,
  };
}

export interface EvaluateUnshippedCodSaleParams {
  sale: {
    id: string;
    invoice_number: string;
    seller_id?: string | null;
    status: string;
    delivery_status?: CodDeliveryStatus | null;
    customer_name_snapshot?: string | null;
    total_khr?: number | string | null;
    outstanding_usd?: number | string | null;
    fx_rate_snapshot?: number | string | null;
    written_off_at?: string | null;
    shipping_provider_id?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
    shipping_providers?: {
      id?: string;
      code?: string;
      name_en?: string;
      name_km?: string;
    } | null;
  };
  thresholds: {
    deliveredUnpaidOverdueDays: number;
    inTransitOverdueDays: number;
    noWaybillOverdueHours?: number;
  };
  permCtx: ExceptionPermissionContext;
  nowMs?: number;
}

export function evaluateUnshippedCodSaleForExceptionQueue(
  params: EvaluateUnshippedCodSaleParams,
): CourierExceptionItem | null {
  const { sale, thresholds, permCtx } = params;
  if (sale.status !== 'COD' || sale.written_off_at) {
    return null;
  }
  const deliveryStatus = sale.delivery_status ?? null;
  if (
    deliveryStatus !== 'PENDING_DISPATCH' &&
    deliveryStatus !== 'DELIVERED' &&
    deliveryStatus !== 'IN_TRANSIT'
  ) {
    return null;
  }
  const outstandingUsd = Number(sale.outstanding_usd ?? 0);
  if (deliveryStatus === 'DELIVERED' && outstandingUsd <= 0.005) {
    return null;
  }

  const nowMs = params.nowMs ?? Date.now();
  const statusRefTs = sale.updated_at || sale.created_at || null;
  const statusAge = computeExceptionAgeDays(statusRefTs, nowMs);
  const noWaybillRefTs = sale.created_at || sale.updated_at || null;
  const noWaybillAge = computeExceptionAgeDays(noWaybillRefTs, nowMs);
  const noWaybillOverdueHours = Math.max(
    1,
    Math.min(720, Math.floor(thresholds.noWaybillOverdueHours ?? 24)),
  );

  let reasonCode: CourierExceptionReasonCode | null = null;
  let age = statusAge;
  if (
    deliveryStatus === 'DELIVERED' &&
    statusAge.elapsedMs > thresholds.deliveredUnpaidOverdueDays * 86_400_000
  ) {
    reasonCode = 'DELIVERED_UNPAID_OVERDUE';
  } else if (
    deliveryStatus === 'IN_TRANSIT' &&
    statusAge.elapsedMs > thresholds.inTransitOverdueDays * 86_400_000
  ) {
    reasonCode = 'IN_TRANSIT_OVERDUE';
  } else if (noWaybillAge.elapsedMs > noWaybillOverdueHours * 3_600_000) {
    reasonCode = 'COD_NO_WAYBILL';
    age = noWaybillAge;
  }

  if (!reasonCode) {
    return null;
  }

  const derived = deriveCourierDisplayStatus({
    deliveryStatus,
    saleStatus: sale.status,
    saleId: sale.id,
    codAmountKhr: Number(sale.total_khr ?? 0),
  });
  const fx = Number(sale.fx_rate_snapshot ?? 0) > 0 ? Number(sale.fx_rate_snapshot) : 4100;
  const amountUsd = roundUsd(Math.max(0, outstandingUsd));
  const amountKhr =
    Number(sale.total_khr ?? 0) > 0
      ? Math.round(Number(sale.total_khr))
      : Math.round(amountUsd * fx);
  const meta = COURIER_EXCEPTION_REASON_META[reasonCode];
  const sp = sale.shipping_providers ?? null;

  return {
    id: `sale:${sale.id}:${reasonCode}`,
    sourceType: 'SALE',
    reasonCode,
    reasonLabelEn: meta.labelEn,
    reasonLabelKm: meta.labelKm,
    reasonBadgeClass: meta.badgeClass,
    displayStatus: derived.status,
    displayLabelEn: derived.labelEn,
    displayLabelKm: derived.labelKm,
    displayBadgeClass: derived.badgeClass,
    ageDays: age.ageDays,
    ageHours: Math.floor(age.elapsedMs / 3_600_000),
    referenceDate: age.referenceIso,
    amountKhr,
    amountUsd,
    shippingProviderId: sale.shipping_provider_id ? String(sale.shipping_provider_id) : null,
    providerCode: sp?.code ?? null,
    providerNameEn: sp?.name_en ?? null,
    providerNameKm: sp?.name_km ?? null,
    shipmentId: null,
    saleId: String(sale.id),
    extractionId: null,
    awbNumber: null,
    invoiceNumber: String(sale.invoice_number),
    recipientName: sale.customer_name_snapshot ? String(sale.customer_name_snapshot) : null,
    reviewStatus: null,
    reconciliationStatus: null,
    saleDeliveryStatus: deliveryStatus,
    shipment: null,
    nextAction: buildExceptionNextAction(reasonCode, permCtx, {
      saleSellerId: sale.seller_id ?? null,
      hasShipment: false,
    }),
  };
}
