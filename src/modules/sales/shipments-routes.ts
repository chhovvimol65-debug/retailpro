import crypto from 'node:crypto';
import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createRateLimiter, extractClientIp } from '@/src/lib/http/rate-limit';
import { assertOwnedOpenCashSession } from '@/src/lib/permissions/cash-session-guard';
import {
  canApproveCourierVariance,
  canManageAllCodOrders,
} from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { deriveCourierDisplayStatus } from '@/src/lib/utils/courierDisplayStatus';
import { round4, roundUsd } from '@/src/lib/utils/currency';
import {
  buildCourierTrackingWorkbookBuffer,
  classifyPayoutImportRows,
  type CandidateSaleInputRow,
  computeExpectedCourierFeeKhr,
  computeNetPayoutKhr,
  DEFAULT_JT_FEE_RULE,
  isValidAwbForProviderPattern,
  normalizeAwbNumber,
  parseJtPayoutWorkbookBuffer,
  rankCandidateSalesForWaybill,
  type ShipmentMatchForReconciliation,
  validateWaybillTripleCheck,
  type CourierFeeRuleParams,
} from '@/src/lib/utils/courierShipments';
import { isAllowedCodStatusTransition } from '@/src/lib/utils/posTerminal';
import {
  courierPayoutBatchesQuerySchema,
  courierReconcileBatchSchema,
  courierShipmentCreateSchema,
  courierShipmentsQuerySchema,
  courierShipmentUpdateSchema,
  courierVarianceResolveSchema,
  parseWithAppError,
  payoutImportPreviewSchema,
  waybillExtractRequestSchema,
  waybillMatchCandidatesQuerySchema,
} from '@/src/lib/validation/schemas';
import {
  type AuthenticatedRequest,
  requireAuthAndPermission,
} from '@/src/modules/auth/server-guard';
import {
  assertNoActiveModeALock,
  getActiveStoreSettings,
  mapPostgresError,
  requireUuid,
  writePhase3Audit,
} from '@/src/modules/inventory/shared';
import { extractWaybillFromPhoto } from '@/src/modules/sales/waybill-ai';
import type {
  CourierFeePaymentType,
  CourierFeeRuleRecord,
  CourierPayoutBatchRecord,
  CourierShipmentRecord,
  CourierVarianceResolutionRecord,
  CourierVarianceResolutionType,
  ShipmentExtractionSource,
  ShipmentReconciliationStatus,
  WaybillCandidateSale,
  WaybillReviewStatus,
} from '@/src/types/domain';

function sanitizeShipmentSearchTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()*\\]/g, ' ')
    .replace(/[%_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim();
}

function mapFeeRuleRow(row: Record<string, unknown>): CourierFeeRuleRecord {
  const sp = row.shipping_providers as
    | { id?: string; code?: string; name_en?: string; name_km?: string }
    | null
    | undefined;
  return {
    id: String(row.id),
    shippingProviderId: String(row.shipping_provider_id),
    providerCode: sp?.code,
    providerNameEn: sp?.name_en,
    providerNameKm: sp?.name_km,
    ruleName: String(row.rule_name ?? ''),
    feePct: Number(row.fee_pct ?? 1),
    roundingStepKhr: Number(row.rounding_step_khr ?? 100),
    roundingMode: (row.rounding_mode as 'CEIL' | 'ROUND' | 'FLOOR') ?? 'CEIL',
    minFeeKhr: Number(row.min_fee_khr ?? 0),
    maxFeeKhr: row.max_fee_khr === null || row.max_fee_khr === undefined ? null : Number(row.max_fee_khr),
    toleranceKhr: Number(row.tolerance_khr ?? 100),
    effectiveFrom: String(row.effective_from ?? ''),
    isActive: Boolean(row.is_active),
  };
}

export function mapCourierShipmentRow(row: Record<string, unknown>): CourierShipmentRecord {
  const sp = row.shipping_providers as
    | { id?: string; code?: string; name_en?: string; name_km?: string }
    | null
    | undefined;
  const sale = row.sales as
    | {
        id?: string;
        invoice_number?: string;
        status?: string;
        delivery_status?: CourierShipmentRecord['saleDeliveryStatus'];
        amount_collected_at?: string | null;
      }
    | null
    | undefined;

  return {
    id: String(row.id),
    shippingProviderId: String(row.shipping_provider_id),
    providerCode: sp?.code ?? null,
    providerNameEn: sp?.name_en ?? null,
    providerNameKm: sp?.name_km ?? null,
    saleId: row.sale_id ? String(row.sale_id) : null,
    invoiceNumber: sale?.invoice_number ?? null,
    saleStatus: sale?.status ?? null,
    saleDeliveryStatus: sale?.delivery_status ?? null,
    saleAmountCollectedAt: sale?.amount_collected_at ?? null,
    awbNumber: String(row.awb_number),
    waybillSortingCode: row.waybill_sorting_code ? String(row.waybill_sorting_code) : null,
    fbPageName: row.fb_page_name ? String(row.fb_page_name) : null,
    shipDate: String(row.ship_date ?? '').slice(0, 10),
    labelPrintedAt: row.label_printed_at ? String(row.label_printed_at) : null,
    hubCode: row.hub_code ? String(row.hub_code) : null,
    serviceCode: row.service_code ? String(row.service_code) : null,
    deliveryBranch: row.delivery_branch ? String(row.delivery_branch) : null,
    branchPhone: row.branch_phone ? String(row.branch_phone) : null,
    recipientNameWaybill: row.recipient_name_waybill ? String(row.recipient_name_waybill) : null,
    recipientPhoneWaybill: row.recipient_phone_waybill ? String(row.recipient_phone_waybill) : null,
    recipientAddressWaybill: row.recipient_address_waybill
      ? String(row.recipient_address_waybill)
      : null,
    senderInfoWaybill: row.sender_info_waybill ? String(row.sender_info_waybill) : null,
    shippingFeePaymentType:
      (row.shipping_fee_payment_type as CourierFeePaymentType) ?? 'PP_CASH',
    weightKg:
      row.weight_kg === null || row.weight_kg === undefined ? null : Number(row.weight_kg),
    deliveryFeeKhr: Number(row.delivery_fee_khr ?? 0),
    codAmountKhr: Number(row.cod_amount_khr ?? 0),
    codAmountUsd:
      row.cod_amount_usd === null || row.cod_amount_usd === undefined
        ? null
        : Number(row.cod_amount_usd),
    courierFxRate:
      row.courier_fx_rate === null || row.courier_fx_rate === undefined
        ? null
        : Number(row.courier_fx_rate),
    retailproFxRateSnapshot:
      row.retailpro_fx_rate_snapshot === null || row.retailpro_fx_rate_snapshot === undefined
        ? null
        : Number(row.retailpro_fx_rate_snapshot),
    expectedCourierFeeKhr: Number(row.expected_courier_fee_khr ?? 0),
    actualCourierFeeKhr:
      row.actual_courier_fee_khr === null || row.actual_courier_fee_khr === undefined
        ? null
        : Number(row.actual_courier_fee_khr),
    netPayoutKhr: Number(row.net_payout_khr ?? 0),
    payoutDate: row.payout_date ? String(row.payout_date).slice(0, 10) : null,
    source: (row.source as ShipmentExtractionSource) ?? 'MANUAL',
    barcodeTopAwb: row.barcode_top_awb ? String(row.barcode_top_awb) : null,
    barcodeBottomAwb: row.barcode_bottom_awb ? String(row.barcode_bottom_awb) : null,
    tripleCheckPassed: Boolean(row.triple_check_passed),
    reviewStatus: (row.review_status as WaybillReviewStatus) ?? 'APPROVED',
    reconciliationStatus:
      (row.reconciliation_status as ShipmentReconciliationStatus) ?? 'UNRECONCILED',
    aiConfidence:
      row.ai_confidence === null || row.ai_confidence === undefined
        ? null
        : Number(row.ai_confidence),
    aiRawJson:
      row.ai_raw_json && typeof row.ai_raw_json === 'object' && !Array.isArray(row.ai_raw_json)
        ? (row.ai_raw_json as Record<string, unknown>)
        : null,
    waybillImageFileId: row.waybill_image_file_id ? String(row.waybill_image_file_id) : null,
    extractionId: row.extraction_id ? String(row.extraction_id) : null,
    payoutBatchId: row.payout_batch_id ? String(row.payout_batch_id) : null,
    varianceReason: row.variance_reason ? String(row.variance_reason) : null,
    shortageAmountKhr:
      row.shortage_amount_khr === null || row.shortage_amount_khr === undefined
        ? null
        : Number(row.shortage_amount_khr),
    reportedCodKhr:
      row.reported_cod_khr === null || row.reported_cod_khr === undefined
        ? null
        : Number(row.reported_cod_khr),
    reportedNetPaidKhr:
      row.reported_net_paid_khr === null || row.reported_net_paid_khr === undefined
        ? null
        : Number(row.reported_net_paid_khr),
    notes: row.notes ? String(row.notes) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
  };
}

async function resolveActiveFeeRuleForProvider(
  shippingProviderId: string,
): Promise<CourierFeeRuleParams> {
  const adminClient = createServerAdminSupabaseClient();
  const { data, error } = await adminClient
    .from('courier_fee_rules')
    .select('fee_pct, rounding_step_khr, rounding_mode, min_fee_khr, max_fee_khr, tolerance_khr')
    .eq('shipping_provider_id', shippingProviderId)
    .eq('is_active', true)
    .order('effective_from', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) {
    return DEFAULT_JT_FEE_RULE;
  }

  return {
    feePct: Number(data.fee_pct ?? 1),
    roundingStepKhr: Number(data.rounding_step_khr ?? 100),
    roundingMode: (data.rounding_mode as 'CEIL' | 'ROUND' | 'FLOOR') ?? 'CEIL',
    minFeeKhr: Number(data.min_fee_khr ?? 0),
    maxFeeKhr:
      data.max_fee_khr === null || data.max_fee_khr === undefined
        ? null
        : Number(data.max_fee_khr),
    toleranceKhr: Number(data.tolerance_khr ?? 100),
  };
}

function isMissingCourierSchemaError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    Boolean(error.message?.includes('courier_shipments')) ||
    Boolean(error.message?.includes('courier_fee_rules'))
  );
}

function isMissingPhase2AiColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code !== '42703' && error.code !== 'PGRST204') return false;
  const msg = error.message ?? '';
  return (
    msg.includes('ai_confidence') ||
    msg.includes('ai_raw_json') ||
    msg.includes('waybill_image_file_id')
  );
}

function isMissingPayoutBatchSchemaError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    msg.includes('courier_payout_batches') ||
    msg.includes('payout_batch_id') ||
    msg.includes('variance_reason') ||
    msg.includes('reported_cod_khr') ||
    msg.includes('reported_net_paid_khr')
  );
}

function mapPayoutBatchRow(row: Record<string, unknown>): CourierPayoutBatchRecord {
  const sp = row.shipping_providers as
    | { id?: string; code?: string; name_en?: string; name_km?: string }
    | null
    | undefined;
  const pm = row.payment_methods as
    | { id?: string; code?: string; name_en?: string; name_km?: string }
    | null
    | undefined;

  return {
    id: String(row.id),
    batchNumber: String(row.batch_number ?? ''),
    shippingProviderId: String(row.shipping_provider_id),
    providerCode: sp?.code ?? null,
    providerNameEn: sp?.name_en ?? null,
    providerNameKm: sp?.name_km ?? null,
    payoutDate: String(row.payout_date ?? '').slice(0, 10),
    paymentMethodId: String(row.payment_method_id),
    paymentMethodCode: pm?.code ?? null,
    paymentMethodNameEn: pm?.name_en ?? null,
    paymentMethodNameKm: pm?.name_km ?? null,
    cashSessionId: row.cash_session_id ? String(row.cash_session_id) : null,
    courierFxRate:
      row.courier_fx_rate === null || row.courier_fx_rate === undefined
        ? null
        : Number(row.courier_fx_rate),
    sourceFilename: row.source_filename ? String(row.source_filename) : null,
    totalShipments: Number(row.total_shipments ?? 0),
    totalCodKhr: Number(row.total_cod_khr ?? 0),
    totalCourierFeeKhr: Number(row.total_courier_fee_khr ?? 0),
    totalNetPayoutKhr: Number(row.total_net_payout_khr ?? 0),
    totalSettledUsd: Number(row.total_settled_usd ?? 0),
    notes: row.notes ? String(row.notes) : null,
    settledBy: String(row.settled_by ?? ''),
    settledAt: String(row.settled_at ?? row.created_at ?? ''),
  };
}

async function resolveProviderIdForExtract(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  requestedProviderId?: string,
): Promise<string | null> {
  if (requestedProviderId) {
    const { data } = await adminClient
      .from('shipping_providers')
      .select('id')
      .eq('id', requestedProviderId)
      .eq('is_active', true)
      .maybeSingle();
    if (data?.id) return String(data.id);
  }
  const { data: jte } = await adminClient
    .from('shipping_providers')
    .select('id')
    .eq('code', 'JTE')
    .eq('is_active', true)
    .maybeSingle();
  if (jte?.id) return String(jte.id);

  const { data: anyProvider } = await adminClient
    .from('shipping_providers')
    .select('id')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  return anyProvider?.id ? String(anyProvider.id) : null;
}

async function findCandidateSalesForWaybill(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  actorProfileId: string,
  canManageAll: boolean,
  criteria: {
    phone?: string | null;
    recipientName?: string | null;
    codAmountKhr?: number | null;
    shipDate?: string | null;
  },
): Promise<WaybillCandidateSale[]> {
  let salesQuery = adminClient
    .from('sales')
    .select(
      'id, invoice_number, seller_id, status, delivery_status, customer_name_snapshot, customer_phone_snapshot, total_usd, total_khr, created_at',
    )
    .neq('status', 'VOIDED')
    .order('created_at', { ascending: false })
    .limit(150);

  if (!canManageAll) {
    salesQuery = salesQuery.eq('seller_id', actorProfileId);
  }

  const [{ data: salesRows, error: salesErr }, { data: existingShipments, error: shipErr }] =
    await Promise.all([
      salesQuery,
      adminClient
        .from('courier_shipments')
        .select('sale_id')
        .neq('review_status', 'REJECTED')
        .limit(500),
    ]);

  if (salesErr) throw mapPostgresError(salesErr);
  if (shipErr && !isMissingCourierSchemaError(shipErr)) {
    throw mapPostgresError(shipErr);
  }

  const linkedSaleIds = new Set<string>();
  for (const row of existingShipments ?? []) {
    const sid = (row as { sale_id?: string | null }).sale_id;
    if (sid) linkedSaleIds.add(String(sid));
  }

  const candidateRows = ((salesRows ?? []) as unknown as Array<CandidateSaleInputRow & { seller_id?: string | null }>)
    .filter(
      (row) =>
        !linkedSaleIds.has(String(row.id)) &&
        row.status === 'COD' &&
        row.delivery_status !== 'FAILED' &&
        row.delivery_status !== 'RETURNED',
    );

  return rankCandidateSalesForWaybill(criteria, candidateRows, 5);
}

function assertSaleEligibleForWaybill(saleRow: {
  status?: unknown;
  delivery_status?: unknown;
}): void {
  const status = String(saleRow.status ?? '');
  const deliveryStatus = saleRow.delivery_status ? String(saleRow.delivery_status) : null;

  if (status === 'VOIDED' || status === 'VOID_PENDING') {
    throw new AppError('SALE_ALREADY_VOIDED', {
      messages: {
        en: 'This sale invoice is voided or pending void approval and cannot have a courier waybill attached.',
        km: 'វិក្កយបត្រលក់នេះត្រូវបានបោះបង់ ឬកំពុងរង់ចាំអនុម័តបោះបង់ ហើយមិនអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានទេ។',
      },
    });
  }

  if (status !== 'COD') {
    throw new AppError('VALIDATION_FAILED', {
      details: { saleId: [`Sale status must be COD (found ${status}).`] },
      messages: {
        en: `Waybills may only be attached to COD sales invoices (current status: ${status}).`,
        km: `ប័ណ្ណដឹកជញ្ជូនអាចភ្ជាប់បានតែវិក្កយបត្រ COD ប៉ុណ្ណោះ (ស្ថានភាពបច្ចុប្បន្ន៖ ${status})។`,
      },
    });
  }

  if (deliveryStatus === 'FAILED' || deliveryStatus === 'RETURNED') {
    throw new AppError('VALIDATION_FAILED', {
      details: { saleId: [`COD delivery status ${deliveryStatus} cannot accept a waybill.`] },
      messages: {
        en: `Cannot attach or link a courier waybill when COD delivery status is ${deliveryStatus}.`,
        km: `មិនអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនពេលស្ថានភាពដឹកជញ្ជូន COD ជា ${deliveryStatus} បានទេ។`,
      },
    });
  }
}

function resolveValidatedSaleCodAmountKhr(params: {
  saleRow: { outstanding_usd?: unknown; fx_rate_snapshot?: unknown };
  defaultFxRate: number;
  toleranceKhr: number;
  clientCodAmountKhr?: number;
  canManageAll: boolean;
  overrideReason?: string | null;
}): { codAmountKhr: number; expectedSaleCodKhr: number; overridden: boolean } {
  const saleFx = Number(params.saleRow.fx_rate_snapshot ?? 0);
  const effectiveFx = saleFx > 0 ? saleFx : params.defaultFxRate > 0 ? params.defaultFxRate : 4100;
  const outstandingUsd = Math.max(0, Number(params.saleRow.outstanding_usd ?? 0));
  const expectedSaleCodKhr = Math.round(outstandingUsd * effectiveFx);

  if (params.clientCodAmountKhr === undefined) {
    return {
      codAmountKhr: expectedSaleCodKhr,
      expectedSaleCodKhr,
      overridden: false,
    };
  }

  const requestedCodKhr = Math.round(params.clientCodAmountKhr);
  const diffKhr = Math.abs(requestedCodKhr - expectedSaleCodKhr);

  if (diffKhr > params.toleranceKhr) {
    if (!params.canManageAll) {
      throw new AppError('AUTH_FORBIDDEN', {
        messages: {
          en: 'Only managers or admins with manage-all COD permission may override the invoice COD amount.',
          km: 'មានតែអ្នកគ្រប់គ្រង ឬ Admin ដែលមានសិទ្ធិគ្រប់គ្រង COD ទាំងអស់ប៉ុណ្ណោះដែលអាចកែប្រែចំនួនទឹកប្រាក់ COD ខុសពីវិក្កយបត្របាន។',
        },
      });
    }

    const reason = params.overrideReason?.trim() ?? '';
    if (reason.length < 3) {
      throw new AppError('VALIDATION_FAILED', {
        details: {
          overrideCodAmountReason: [
            `COD amount differs from invoice outstanding (${expectedSaleCodKhr} KHR) beyond tolerance (${params.toleranceKhr} KHR).`,
          ],
        },
        messages: {
          en: `COD amount (${requestedCodKhr.toLocaleString()} KHR) differs from invoice outstanding (${expectedSaleCodKhr.toLocaleString()} KHR) beyond tolerance (${params.toleranceKhr.toLocaleString()} KHR). Provide overrideCodAmountReason.`,
          km: `ចំនួនទឹកប្រាក់ COD (${requestedCodKhr.toLocaleString()} រៀល) ខុសពីសមតុល្យវិក្កយបត្រ (${expectedSaleCodKhr.toLocaleString()} រៀល) លើសដែនកំណត់ (${params.toleranceKhr.toLocaleString()} រៀល)។ សូមបញ្ចូលមូលហេតុ overrideCodAmountReason។`,
        },
      });
    }

    return {
      codAmountKhr: requestedCodKhr,
      expectedSaleCodKhr,
      overridden: true,
    };
  }

  return {
    codAmountKhr: requestedCodKhr,
    expectedSaleCodKhr,
    overridden: false,
  };
}

function mapAttachWaybillRpcError(
  rpcErr: { code?: string; message?: string; details?: string; hint?: string },
  awbNumber?: string,
): AppError {
  const msg = rpcErr.message ?? '';
  if (
    rpcErr.code === 'PGRST202' ||
    rpcErr.code === '42883' ||
    msg.includes('attach_courier_waybill_atomic')
  ) {
    return new AppError('CONFIG_MISSING', {
      cause: rpcErr,
      messages: {
        en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
        km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
      },
    });
  }

  if (rpcErr.code === '23505' || msg.includes('CONFLICT_DUPLICATE')) {
    const isSaleDup =
      msg.toLowerCase().includes('invoice') ||
      msg.includes('idx_courier_shipments_sale_active');
    return new AppError('CONFLICT_DUPLICATE', {
      cause: rpcErr,
      messages: isSaleDup
        ? {
            en: 'This invoice already has an active courier waybill attached.',
            km: 'វិក្កយបត្រនេះមានប័ណ្ណដឹកជញ្ជូនភ្ជាប់រួចហើយ។',
          }
        : {
            en: awbNumber
              ? `An active waybill with AWB ${awbNumber} already exists for this courier.`
              : 'An active waybill with this AWB already exists for this courier.',
            km: awbNumber
              ? `លេខបាកូដ AWB ${awbNumber} មានក្នុងប្រព័ន្ធរួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។`
              : 'លេខបាកូដ AWB នេះមានក្នុងប្រព័ន្ធរួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។',
          },
    });
  }

  if (msg.includes('SALE_ALREADY_VOIDED')) {
    return new AppError('SALE_ALREADY_VOIDED', {
      cause: rpcErr,
      messages: {
        en: 'This sale invoice is voided or pending void approval and cannot have a courier waybill attached.',
        km: 'វិក្កយបត្រលក់នេះត្រូវបានបោះបង់ ឬកំពុងរង់ចាំអនុម័តបោះបង់ ហើយមិនអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានទេ។',
      },
    });
  }

  if (msg.includes('AUTH_FORBIDDEN')) {
    const isCodOverride = msg.toLowerCase().includes('override');
    const isReviewApproval = msg.toLowerCase().includes('approval permission');
    return new AppError('AUTH_FORBIDDEN', {
      cause: rpcErr,
      messages: isCodOverride
        ? {
            en: 'Only managers or admins with manage-all COD permission may override the invoice COD amount.',
            km: 'មានតែអ្នកគ្រប់គ្រង ឬ Admin ដែលមានសិទ្ធិគ្រប់គ្រង COD ទាំងអស់ប៉ុណ្ណោះដែលអាចកែប្រែចំនួនទឹកប្រាក់ COD ខុសពីវិក្កយបត្របាន។',
          }
        : isReviewApproval
          ? {
              en: 'Approval permission is required to approve a DRAFT_AI or NEEDS_RESCAN waybill.',
              km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីអនុម័តប័ណ្ណ DRAFT_AI ឬ NEEDS_RESCAN។',
            }
          : {
              en: 'You may only attach or update courier waybills for your own sales invoices.',
              km: 'អ្នកអាចភ្ជាប់ ឬកែប្រែប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់របស់អ្នកប៉ុណ្ណោះ។',
            },
    });
  }

  if (msg.includes('NOT_FOUND')) {
    const isExtractionMissing = msg.toLowerCase().includes('extraction');
    return new AppError('NOT_FOUND', {
      cause: rpcErr,
      messages: isExtractionMissing
        ? {
            en: 'AI extraction record could not be found.',
            km: 'រកមិនឃើញទិន្នន័យទាញចេញដោយ AI (extractionId) ទេ។',
          }
        : {
            en: msg.replace(/^NOT_FOUND:\s*/i, '').trim() || 'Target record could not be found.',
            km: 'រកមិនឃើញទិន្នន័យគោលដៅទេ។',
          },
    });
  }

  if (msg.includes('VALIDATION_FAILED')) {
    const cleanEn = msg.replace(/^VALIDATION_FAILED:\s*/i, '').trim() || undefined;
    const isCodStatus = cleanEn?.includes('COD sales');
    const isDeliveryBlocked = cleanEn?.includes('delivery status');
    const isOverrideReason = cleanEn?.includes('overrideCodAmountReason');
    const isAwbFormat = cleanEn?.includes('configured format');
    const isExtractionMissing = cleanEn?.toLowerCase().includes('extractionid');
    const isExtractionExpired = cleanEn?.toLowerCase().includes('expired');
    const isVarianceReopen = cleanEn?.toLowerCase().includes('reopen');
    const isBatchLocked = cleanEn?.toLowerCase().includes('batch-linked');
    const isSettledAwb = cleanEn?.toLowerCase().includes('awb number');
    return new AppError('VALIDATION_FAILED', {
      cause: rpcErr,
      messages: {
        en: cleanEn ?? 'Courier waybill validation failed.',
        km: isOverrideReason
          ? 'ចំនួនទឹកប្រាក់ COD ខុសពីសមតុល្យវិក្កយបត្រលើសដែនកំណត់។ សូមបញ្ចូលមូលហេតុ overrideCodAmountReason។'
          : isDeliveryBlocked
            ? 'មិនអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនពេលស្ថានភាពដឹកជញ្ជូន COD ជា FAILED ឬ RETURNED បានទេ។'
            : isCodStatus
              ? 'ប័ណ្ណដឹកជញ្ជូនអាចភ្ជាប់បានតែវិក្កយបត្រ COD ប៉ុណ្ណោះ។'
              : isAwbFormat
                ? 'លេខបាកូដ AWB មិនត្រឹមត្រូវតាមទម្រង់កំណត់របស់ក្រុមហ៊ុនដឹកជញ្ជូននេះទេ។'
                : isExtractionMissing
                  ? 'ការបង្កើតប័ណ្ណតាម AI ត្រូវការ extractionId ត្រឹមត្រូវពីម៉ាស៊ីនមេ។'
                  : isExtractionExpired
                    ? 'កំណត់ត្រា AI extraction បានផុតកំណត់ហើយ។ សូមស្កេនរូបថតឡើងវិញ។'
                    : isVarianceReopen
                      ? 'ប័ណ្ណដឹកជញ្ជូនដែលមានស្ថានភាព VARIANCE_FLAGGED ឬ DISPUTED មិនអាចបើកត្រឡប់ទៅ UNRECONCILED វិញបានទេ។'
                      : isBatchLocked
                        ? 'ប័ណ្ណដឹកជញ្ជូនដែលភ្ជាប់ជាមួយបញ្ជីទូទាត់រួច មិនអាចកែប្រែទិន្នន័យហិរញ្ញវត្ថុ ឬវិក្កយបត្របានទេ។'
                        : isSettledAwb
                          ? 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចកែប្រែលេខ AWB បានទេ។'
                          : 'ទិន្នន័យប័ណ្ណដឹកជញ្ជូនមិនត្រឹមត្រូវតាមលក្ខខណ្ឌទេ។',
      },
    });
  }

  return mapPostgresError(rpcErr);
}

const SHIPMENT_SELECT_FIELDS =
  '*, shipping_providers(id, code, name_en, name_km), sales(id, invoice_number, status, delivery_status, amount_collected_at)';

export function createCourierShipmentsRouter(): Router {
  const router = Router();
  const extractWaybillRateLimiter = createRateLimiter({
    keyPrefix: 'shipments:extract-waybill:user',
    windowMs: 60_000,
    maxRequests: 10,
    keyGenerator: (req) =>
      (req as AuthenticatedRequest).auth?.userId ?? extractClientIp(req),
  });

  // --------------------------------------------------------------------------
  // 1. Active Courier Fee Rules
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/fee-rules',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (_req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const adminClient = createServerAdminSupabaseClient();
        const { data, error } = await adminClient
          .from('courier_fee_rules')
          .select('*, shipping_providers(id, code, name_en, name_km)')
          .eq('is_active', true)
          .order('effective_from', { ascending: false });

        if (error) {
          if (isMissingCourierSchemaError(error)) {
            res.json({ ok: true, feeRules: [], schemaPending: true });
            return;
          }
          throw mapPostgresError(error);
        }

        const feeRules = (data ?? []).map((row) => mapFeeRuleRow(row as Record<string, unknown>));
        res.json({ ok: true, feeRules });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 1b. Candidate Sales Matching (Phase 2)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/match-candidates',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = parseWithAppError(waybillMatchCandidatesQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);

        const candidates = await findCandidateSalesForWaybill(adminClient, actorId, canManageAll, {
          phone: query.phone || null,
          recipientName: query.name || null,
          codAmountKhr: query.codAmountKhr ?? null,
          shipDate: query.shipDate || null,
        });

        res.json({ ok: true, candidates });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 1c. AI Photo Extraction & Auto-Match (Phase 2 — Server-Side Gemini Vision)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/extract-waybill',
    requireAuthAndPermission('cod.waybill.manage'),
    extractWaybillRateLimiter,
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(waybillExtractRequestSchema, req.body);
        const { draft, rawJson } = await extractWaybillFromPhoto({
          imageBase64: body.imageBase64,
          mimeType: body.mimeType,
        });

        const tripleCheck = validateWaybillTripleCheck({
          awbNumber: draft.awbNumber,
          barcodeTopAwb: draft.barcodeTopAwb,
          barcodeBottomAwb: draft.barcodeBottomAwb,
        });

        const adminClient = createServerAdminSupabaseClient();
        const [providerId, storeSettings] = await Promise.all([
          resolveProviderIdForExtract(adminClient, body.shippingProviderId?.trim() || undefined),
          getActiveStoreSettings(),
        ]);
        const minAiConfidenceThreshold = storeSettings.waybillAiMinConfidence ?? 0.7;
        const feeRule = providerId
          ? await resolveActiveFeeRuleForProvider(providerId)
          : DEFAULT_JT_FEE_RULE;

        const expectedCourierFeeKhr = computeExpectedCourierFeeKhr(draft.codAmountKhr, feeRule);
        const netPayoutKhr = computeNetPayoutKhr(draft.codAmountKhr, expectedCourierFeeKhr);

        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);

        const { data: extractionRecord, error: extractionErr } = await adminClient
          .from('courier_waybill_extractions')
          .insert({
            shipping_provider_id: providerId,
            awb_number: tripleCheck.normalizedAwb || draft.awbNumber || '',
            barcode_top_awb: tripleCheck.normalizedTop,
            barcode_bottom_awb: tripleCheck.normalizedBottom,
            triple_check_passed: tripleCheck.tripleCheckPassed,
            ai_confidence: Math.min(1, Math.max(0, Number(draft.confidence ?? 0))),
            ai_raw_json: rawJson ?? {},
            extracted_draft: draft as unknown as Record<string, unknown>,
            min_confidence_threshold: minAiConfidenceThreshold,
            created_by: actorId,
          })
          .select('id')
          .single();

        if (extractionErr || !extractionRecord?.id) {
          if (
            extractionErr &&
            (extractionErr.code === '42P01' ||
              extractionErr.code === 'PGRST205' ||
              extractionErr.message?.includes('courier_waybill_extractions'))
          ) {
            throw new AppError('CONFIG_MISSING', {
              cause: extractionErr,
              messages: {
                en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
              },
            });
          }
          throw mapPostgresError(extractionErr);
        }

        const candidateSales = await findCandidateSalesForWaybill(
          adminClient,
          actorId,
          canManageAll,
          {
            phone: draft.recipientPhoneWaybill,
            recipientName: draft.recipientNameWaybill,
            codAmountKhr: draft.codAmountKhr,
            shipDate: draft.shipDate,
          },
        );

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'CREATE',
          module: 'sales',
          recordId: String(extractionRecord.id),
          afterValue: {
            extractionId: String(extractionRecord.id),
            awbNumber: draft.awbNumber,
            shippingFeePaymentType: draft.shippingFeePaymentType,
            deliveryFeeKhr: draft.deliveryFeeKhr,
            codAmountKhr: draft.codAmountKhr,
            confidence: draft.confidence,
            candidateCount: candidateSales.length,
          },
          metadata: {
            event: 'WAYBILL_AI_EXTRACTED',
            mimeType: body.mimeType,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        const includeRawJson =
          req.auth!.profile.roleKey === 'admin' &&
          (body.includeRawJson === true || req.query.includeRawJson === 'true');

        res.json({
          ok: true,
          extractionId: String(extractionRecord.id),
          minAiConfidenceThreshold,
          extracted: draft,
          ...(includeRawJson ? { rawJson } : {}),
          tripleCheck,
          suggestedProviderId: providerId,
          expectedCourierFeeKhr,
          netPayoutKhr,
          candidateSales,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  const createFilteredShipmentsQuery = (
    adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
    selectClause: string,
    filters: {
      from?: string;
      to?: string;
      shippingProviderId?: string;
      payoutBatchId?: string;
      paymentFilter: 'ALL' | 'COD' | 'NON_COD';
      reviewStatus: string;
      reconciliationStatus: string;
      unsettledOnly?: boolean;
      displayStatus?: string;
      search?: string;
    },
    options?: { countExact?: boolean },
  ) => {
    let q = options?.countExact
      ? adminClient.from('courier_shipments').select(selectClause, { count: 'exact' })
      : adminClient.from('courier_shipments').select(selectClause);

    if (filters.from) q = q.gte('ship_date', filters.from);
    if (filters.to) q = q.lte('ship_date', filters.to);
    if (filters.shippingProviderId) {
      q = q.eq('shipping_provider_id', filters.shippingProviderId);
    }
    if (filters.payoutBatchId) {
      q = q.eq('payout_batch_id', filters.payoutBatchId);
    }
    if (filters.paymentFilter === 'COD') {
      q = q.gt('cod_amount_khr', 0);
    } else if (filters.paymentFilter === 'NON_COD') {
      q = q.eq('cod_amount_khr', 0);
    }
    if (filters.reviewStatus === 'ALL') {
      q = q.neq('review_status', 'REJECTED');
    } else {
      q = q.eq('review_status', filters.reviewStatus);
    }
    if (filters.reconciliationStatus !== 'ALL') {
      q = q.eq('reconciliation_status', filters.reconciliationStatus);
    }
    if (filters.unsettledOnly) {
      q = q.neq('reconciliation_status', 'SETTLED').is('payout_batch_id', null);
    }
    if (filters.displayStatus === 'DELIVERED_AWAITING_PAYOUT') {
      q = q
        .eq('reconciliation_status', 'UNRECONCILED')
        .is('payout_batch_id', null)
        .in('review_status', ['APPROVED', 'LINKED'])
        .gt('cod_amount_khr', 0);
    } else if (
      filters.displayStatus === 'IN_TRANSIT' ||
      filters.displayStatus === 'WAITING_DISPATCH' ||
      filters.displayStatus === 'FAILED_RETURNED'
    ) {
      q = q
        .neq('reconciliation_status', 'SETTLED')
        .in('review_status', ['APPROVED', 'LINKED']);
    }
    if (filters.search) {
      const term = sanitizeShipmentSearchTerm(filters.search);
      if (term) {
        const orExpr = `awb_number.ilike.%${term}%,waybill_sorting_code.ilike.%${term}%,fb_page_name.ilike.%${term}%,recipient_name_waybill.ilike.%${term}%,recipient_phone_waybill.ilike.%${term}%`;
        q = q.or(orExpr);
      }
    }
    return q;
  };

  const matchesDerivedDisplayStatus = (
    row: Record<string, unknown>,
    targetDisplayStatus: string,
  ): boolean => {
    if (targetDisplayStatus === 'ALL') return true;
    const sale = row.sales as
      | { status?: string | null; delivery_status?: string | null }
      | null
      | undefined;
    const derived = deriveCourierDisplayStatus({
      deliveryStatus: sale?.delivery_status ?? null,
      reviewStatus: row.review_status ? String(row.review_status) : null,
      reconciliationStatus: row.reconciliation_status
        ? String(row.reconciliation_status)
        : null,
      saleStatus: sale?.status ?? null,
      saleId: row.sale_id ? String(row.sale_id) : null,
      codAmountKhr: Number(row.cod_amount_khr ?? 0),
      varianceReason: row.variance_reason ? String(row.variance_reason) : null,
    });
    return derived.status === targetDisplayStatus;
  };

  // --------------------------------------------------------------------------
  // 2. List & Filter Courier Shipments (Phase 1 Tracking Report + Phase C Scale)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(courierShipmentsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        const summarySelect =
          'cod_amount_khr, delivery_fee_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, reconciliation_status, review_status, sale_id, payout_batch_id, variance_reason, sales(status, delivery_status)';

        const baseSummaryQuery = createFilteredShipmentsQuery(
          adminClient,
          summarySelect,
          { ...filters, displayStatus: undefined },
        );

        const computeSummaryFromRows = (
          aggRows: Array<Record<string, unknown>>,
          overrideNeedsAttentionCount?: number,
        ) => {
          const summary = {
            totalShipments: 0,
            codShipments: 0,
            nonCodShipments: 0,
            totalDeliveryFeeKhr: 0,
            totalCodKhr: 0,
            totalCourierFeeKhr: 0,
            totalNetPayoutKhr: 0,
            needsAttentionCount: 0,
          };
          for (const row of aggRows) {
            const cod = Number(row.cod_amount_khr ?? 0);
            const deliv = Number(row.delivery_fee_khr ?? 0);
            const fee = Number(row.actual_courier_fee_khr ?? row.expected_courier_fee_khr ?? 0);
            const net = computeNetPayoutKhr(cod, fee);
            summary.totalShipments += 1;
            if (cod > 0) summary.codShipments += 1;
            else summary.nonCodShipments += 1;
            summary.totalDeliveryFeeKhr += Math.round(deliv);
            summary.totalCodKhr += Math.round(cod);
            summary.totalCourierFeeKhr += Math.round(fee);
            summary.totalNetPayoutKhr += Math.round(net);
            if (overrideNeedsAttentionCount === undefined) {
              if (matchesDerivedDisplayStatus(row, 'NEEDS_ATTENTION')) {
                summary.needsAttentionCount += 1;
              }
            }
          }
          if (overrideNeedsAttentionCount !== undefined) {
            summary.needsAttentionCount = overrideNeedsAttentionCount;
          }
          return summary;
        };

        const offset = (filters.page - 1) * filters.pageSize;

        if (filters.displayStatus !== 'ALL') {
          let schemaPendingHit = false;
          const matchedRawRows = await fetchAllPaginated<Record<string, unknown>>(
            async (from, to) => {
              const result = await createFilteredShipmentsQuery(
                adminClient,
                SHIPMENT_SELECT_FIELDS,
                filters,
              )
                .order('ship_date', { ascending: false })
                .order('created_at', { ascending: false })
                .range(from, to);

              if (result.error && isMissingCourierSchemaError(result.error)) {
                schemaPendingHit = true;
                return { data: [], error: null };
              }
              if (result.error) {
                throw mapPostgresError(result.error);
              }
              return {
                data: (result.data ?? []) as unknown as Array<Record<string, unknown>>,
                error: null,
              };
            },
            { pageSize: 1000, maxRows: 5000 },
          );

          if (schemaPendingHit) {
            res.json({
              ok: true,
              schemaPending: true,
              shipments: [],
              totalCount: 0,
              page: filters.page,
              pageSize: filters.pageSize,
              summary: {
                totalShipments: 0,
                codShipments: 0,
                nonCodShipments: 0,
                totalDeliveryFeeKhr: 0,
                totalCodKhr: 0,
                totalCourierFeeKhr: 0,
                totalNetPayoutKhr: 0,
                needsAttentionCount: 0,
              },
            });
            return;
          }

          const { data: baseSummaryRows, error: baseSumErr } = await baseSummaryQuery.limit(5000);
          if (baseSumErr && !isMissingCourierSchemaError(baseSumErr)) {
            throw mapPostgresError(baseSumErr);
          }
          const baseNeedsAttentionCount = (
            (baseSummaryRows ?? []) as unknown as Array<Record<string, unknown>>
          ).reduce(
            (acc, row) => acc + (matchesDerivedDisplayStatus(row, 'NEEDS_ATTENTION') ? 1 : 0),
            0,
          );

          const derivedFiltered = matchedRawRows.filter((row) =>
            matchesDerivedDisplayStatus(row, filters.displayStatus),
          );
          const pageRows = derivedFiltered.slice(offset, offset + filters.pageSize);
          const shipments = pageRows.map((row) => mapCourierShipmentRow(row));
          const summary = computeSummaryFromRows(derivedFiltered, baseNeedsAttentionCount);

          res.json({
            ok: true,
            shipments,
            totalCount: derivedFiltered.length,
            page: filters.page,
            pageSize: filters.pageSize,
            summary,
          });
          return;
        }

        const dataQuery = createFilteredShipmentsQuery(
          adminClient,
          SHIPMENT_SELECT_FIELDS,
          filters,
          { countExact: true },
        );

        const [{ data, count, error }, { data: summaryRows, error: sumErr }] = await Promise.all([
          dataQuery
            .order('ship_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(offset, offset + filters.pageSize - 1),
          baseSummaryQuery.limit(5000),
        ]);

        if (error) {
          if (isMissingCourierSchemaError(error)) {
            res.json({
              ok: true,
              schemaPending: true,
              shipments: [],
              totalCount: 0,
              page: filters.page,
              pageSize: filters.pageSize,
              summary: {
                totalShipments: 0,
                codShipments: 0,
                nonCodShipments: 0,
                totalDeliveryFeeKhr: 0,
                totalCodKhr: 0,
                totalCourierFeeKhr: 0,
                totalNetPayoutKhr: 0,
                needsAttentionCount: 0,
              },
            });
            return;
          }
          throw mapPostgresError(error);
        }
        if (sumErr && !isMissingCourierSchemaError(sumErr)) {
          throw mapPostgresError(sumErr);
        }

        const shipments = (data ?? []).map((row) =>
          mapCourierShipmentRow(row as unknown as Record<string, unknown>),
        );

        const aggRows = (summaryRows ?? []) as unknown as Array<Record<string, unknown>>;
        const summary = computeSummaryFromRows(aggRows);

        res.json({
          ok: true,
          shipments,
          totalCount: count ?? shipments.length,
          page: filters.page,
          pageSize: filters.pageSize,
          summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3. Export Bilingual 14-Column Excel (.xlsx) Report
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/export',
    requireAuthAndPermission('reports.export'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(courierShipmentsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        const query = createFilteredShipmentsQuery(
          adminClient,
          SHIPMENT_SELECT_FIELDS,
          filters,
        );

        const { data, error } = await query
          .order('ship_date', { ascending: true })
          .order('created_at', { ascending: true })
          .limit(5000);

        if (error) throw mapPostgresError(error);

        const filteredRaw = ((data ?? []) as unknown as Array<Record<string, unknown>>).filter(
          (row) => matchesDerivedDisplayStatus(row, filters.displayStatus),
        );
        const rows = filteredRaw.map((row) => mapCourierShipmentRow(row));

        const buffer = await buildCourierTrackingWorkbookBuffer({ rows });

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'REPORT_EXPORT',
          module: 'sales',
          recordId: 'courier-shipments',
          afterValue: {
            format: 'xlsx',
            rowCount: rows.length,
            filters,
          },
          metadata: {
            event: 'COURIER_TRACKING_EXPORTED',
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        const dateTag = new Date().toISOString().slice(0, 10);
        res.setHeader(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="courier-cod-report-${dateTag}.xlsx"`,
        );
        res.send(buffer);
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3b. Import J&T Excel Payout Preview (Phase 3 — Match & Variance Check)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/import-payout/preview',
    requireAuthAndPermission(['cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const body = parseWithAppError(payoutImportPreviewSchema, req.body);
        const strippedBase64 = body.fileBase64.replace(/^data:[^;]+;base64,/i, '').trim();
        const fileBuffer = Buffer.from(strippedBase64, 'base64');

        if (!fileBuffer || fileBuffer.length === 0 || fileBuffer.length > 4 * 1024 * 1024) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Uploaded Excel file must be between 1 byte and 4 MB.',
              km: 'ឯកសារ Excel ដែលបានបញ្ចូលត្រូវតែមានទំហំត្រឹមត្រូវ (មិនលើស 4 MB)។',
            },
          });
        }

        let excelRows;
        try {
          excelRows = await parseJtPayoutWorkbookBuffer(fileBuffer);
        } catch {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Could not read the uploaded Excel (.xlsx) workbook. Please upload a valid J&T .xlsx report.',
              km: 'មិនអាចអានឯកសារ Excel (.xlsx) នេះបានទេ។ សូមផ្ទុកឡើងឯកសារ .xlsx ត្រឹមត្រូវ។',
            },
          });
        }

        if (excelRows.length === 0) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'No valid waybill/AWB rows were detected in the uploaded Excel file.',
              km: 'រកមិនឃើញទិន្នន័យលេខបាកូដ (AWB) ត្រឹមត្រូវនៅក្នុងឯកសារ Excel នេះទេ។',
            },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const explicitProviderId = body.shippingProviderId?.trim() || undefined;
        const providerId = await resolveProviderIdForExtract(adminClient, explicitProviderId);
        const feeRule = providerId
          ? await resolveActiveFeeRuleForProvider(providerId)
          : DEFAULT_JT_FEE_RULE;

        const uniqueAwbs = Array.from(new Set(excelRows.map((row) => row.awbNumber)));
        const shipmentsByAwb = new Map<string, ShipmentMatchForReconciliation>();

        for (let i = 0; i < uniqueAwbs.length; i += 200) {
          const chunk = uniqueAwbs.slice(i, i + 200);
          let query = adminClient
            .from('courier_shipments')
            .select(
              'id, shipping_provider_id, awb_number, sale_id, cod_amount_khr, expected_courier_fee_khr, review_status, reconciliation_status, payout_batch_id, sales(id, invoice_number, status, delivery_status)',
            )
            .in('awb_number', chunk)
            .neq('review_status', 'REJECTED');

          if (explicitProviderId && providerId) {
            query = query.eq('shipping_provider_id', providerId);
          }

          const { data: shipmentRows, error: shipErr } = await query;
          if (shipErr) {
            if (isMissingCourierSchemaError(shipErr)) {
              throw new AppError('CONFIG_MISSING', {
                messages: {
                  en: 'Courier shipment tables are not ready yet. Please apply migrations 0020–0022.',
                  km: 'តារាងប័ណ្ណដឹកជញ្ជូនមិនទាន់រួចរាល់ទេ។ សូមដំណើរការ Migration 0020–0022 ជាមុនសិន។',
                },
              });
            }
            throw mapPostgresError(shipErr);
          }

          for (const rawRow of shipmentRows ?? []) {
            const r = rawRow as Record<string, unknown>;
            const awb = String(r.awb_number ?? '');
            if (!awb) continue;
            const sale = r.sales as
              | {
                  id?: string;
                  invoice_number?: string;
                  status?: string;
                  delivery_status?: ShipmentMatchForReconciliation['saleDeliveryStatus'];
                }
              | null
              | undefined;
            shipmentsByAwb.set(awb, {
              id: String(r.id),
              awbNumber: awb,
              saleId: r.sale_id ? String(r.sale_id) : null,
              invoiceNumber: sale?.invoice_number ?? null,
              saleStatus: sale?.status ?? null,
              saleDeliveryStatus: sale?.delivery_status ?? null,
              codAmountKhr: Number(r.cod_amount_khr ?? 0),
              expectedCourierFeeKhr: Number(r.expected_courier_fee_khr ?? 0),
              reviewStatus: r.review_status ? String(r.review_status) : null,
              reconciliationStatus: String(r.reconciliation_status ?? 'UNRECONCILED'),
              payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
            });
          }
        }

        const { rows, summary } = classifyPayoutImportRows({
          excelRows,
          shipmentsByAwb,
          feeRule,
        });

        res.json({
          ok: true,
          filename: body.filename,
          providerId,
          feeRule,
          rows,
          summary,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3c. List Settled Courier Payout Batches (Phase 3)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/payout-batches',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const query = parseWithAppError(courierPayoutBatchesQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        let dbQuery = adminClient
          .from('courier_payout_batches')
          .select(
            '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
            { count: 'exact' },
          );

        if (query.shippingProviderId) {
          dbQuery = dbQuery.eq('shipping_provider_id', query.shippingProviderId);
        }

        const offset = (query.page - 1) * query.pageSize;
        const { data, count, error } = await dbQuery
          .order('settled_at', { ascending: false })
          .range(offset, offset + query.pageSize - 1);

        if (error) {
          if (isMissingPayoutBatchSchemaError(error)) {
            res.json({
              ok: true,
              schemaPending: true,
              batches: [],
              totalCount: 0,
              page: query.page,
              pageSize: query.pageSize,
            });
            return;
          }
          throw mapPostgresError(error);
        }

        const batches = (data ?? []).map((row) =>
          mapPayoutBatchRow(row as unknown as Record<string, unknown>),
        );

        res.json({
          ok: true,
          batches,
          totalCount: count ?? batches.length,
          page: query.page,
          pageSize: query.pageSize,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3c-ii. Payout Batch Detail + Linked Shipments (Phase C3)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/payout-batches/:id',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const [{ data: batchRow, error: batchErr }, { data: shipmentRows, error: shipErr }] =
          await Promise.all([
            adminClient
              .from('courier_payout_batches')
              .select(
                '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
              )
              .eq('id', id)
              .maybeSingle(),
            adminClient
              .from('courier_shipments')
              .select(SHIPMENT_SELECT_FIELDS)
              .eq('payout_batch_id', id)
              .order('ship_date', { ascending: true })
              .order('created_at', { ascending: true })
              .limit(1000),
          ]);

        if (batchErr) {
          if (isMissingPayoutBatchSchemaError(batchErr)) {
            throw new AppError('CONFIG_MISSING', {
              cause: batchErr,
              messages: {
                en: 'Database migration 0022_courier_payout_batches_phase3.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0022_courier_payout_batches_phase3.sql នៅឡើយទេ។',
              },
            });
          }
          throw mapPostgresError(batchErr);
        }
        if (!batchRow) {
          throw new AppError('NOT_FOUND', {
            messages: {
              en: 'Courier payout batch could not be found.',
              km: 'រកមិនឃើញបញ្ជីទូទាត់ក្រុមហ៊ុនដឹកជញ្ជូននេះទេ។',
            },
          });
        }
        if (shipErr && !isMissingCourierSchemaError(shipErr)) {
          throw mapPostgresError(shipErr);
        }

        const batch = mapPayoutBatchRow(batchRow as unknown as Record<string, unknown>);
        const shipments = (shipmentRows ?? []).map((row) =>
          mapCourierShipmentRow(row as unknown as Record<string, unknown>),
        );

        res.json({
          ok: true,
          batch,
          shipments,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3d. Reconcile & Settle Courier Payout Batch (Phase 3 — Idempotent + Atomic)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/reconcile-batch',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(courierReconcileBatchSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        const canApproveVariance = canApproveCourierVariance(req.auth!.effectivePermissions);

        if (body.acknowledgeVariance && !canApproveVariance) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Variance approval permission is required to settle shipments with payout variance.',
              km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីទូទាត់ប័ណ្ណដឹកជញ្ជូនដែលមានភាពខុសគ្នា។',
            },
          });
        }

        // Deduplicate shipment IDs in payload
        const shipmentIdSet = new Set<string>();
        for (const item of body.items) {
          if (shipmentIdSet.has(item.shipmentId)) {
            throw new AppError('VALIDATION_FAILED', {
              details: { items: ['Duplicate shipmentId found in payout batch payload.'] },
              messages: {
                en: 'Duplicate shipmentId found in payout batch payload.',
                km: 'មានលេខសម្គាល់ប័ណ្ណដឹកជញ្ជូនស្ទួនគ្នានៅក្នុងបញ្ជីទូទាត់។',
              },
            });
          }
          shipmentIdSet.add(item.shipmentId);
        }

        const requestedProviderId = body.shippingProviderId?.trim() || undefined;
        const providerId = await resolveProviderIdForExtract(adminClient, requestedProviderId);
        if (!providerId) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'No active shipping provider was found.',
              km: 'រកមិនឃើញក្រុមហ៊ុនដឹកជញ្ជូនដែលសកម្មទេ។',
            },
          });
        }

        const { data: methodRow, error: methErr } = await adminClient
          .from('payment_methods')
          .select('id, code, name_en, name_km, ledger_account_code, affects_cash_session, supports_usd, supports_khr, is_active')
          .eq('id', body.paymentMethodId)
          .eq('is_active', true)
          .maybeSingle();

        if (methErr) throw mapPostgresError(methErr);
        if (!methodRow) {
          throw new AppError('VALIDATION_FAILED', {
            details: { paymentMethodId: ['Invalid or inactive payment method selected.'] },
            messages: {
              en: 'Invalid or inactive payment method selected.',
              km: 'វិធីសាស្ត្រទូទាត់ដែលបានជ្រើសរើសមិនត្រឹមត្រូវ ឬមិនសកម្មទេ។',
            },
          });
        }

        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId,
          actorUserId: actorId,
          requireCashSession: Boolean(methodRow.affects_cash_session),
        });

        const storeSettings = await getActiveStoreSettings();
        const defaultFxRate =
          storeSettings.fxRateUsdToKhr > 0 ? storeSettings.fxRateUsdToKhr : 4100;

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'settle_courier_payout_batch_atomic',
          {
            p_idempotency_key: body.idempotencyKey,
            p_shipping_provider_id: providerId,
            p_payout_date: body.payoutDate,
            p_payment_method_id: methodRow.id,
            p_cash_session_id: cashSessionId,
            p_courier_fx_rate: body.courierFxRate ?? null,
            p_default_fx_rate: defaultFxRate,
            p_source_filename: body.sourceFilename?.trim() || null,
            p_notes: body.notes?.trim() || null,
            // Server computes canonical variance_reason; never pass client varianceReasons
            p_items: body.items.map((item) => ({
              shipmentId: item.shipmentId,
              reportedCodKhr: Math.round(item.reportedCodKhr),
              reportedCourierFeeKhr: Math.round(item.reportedCourierFeeKhr),
              reportedNetPaidKhr: Math.round(item.reportedNetPaidKhr),
            })),
            p_actor_user_id: actorId,
            p_can_manage_all: canManageAll,
            p_acknowledge_variance: Boolean(body.acknowledgeVariance),
            p_can_approve_variance: canApproveVariance,
          },
        );

        if (rpcErr) {
          const msg = rpcErr.message ?? '';
          if (isMissingPayoutBatchSchemaError(rpcErr)) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0022_courier_payout_batches_phase3.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0022_courier_payout_batches_phase3.sql នៅឡើយទេ។',
              },
            });
          }
          if (
            rpcErr.code === 'PGRST202' ||
            rpcErr.code === '42883' ||
            msg.includes('settle_courier_payout_batch_atomic')
          ) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
              },
            });
          }
          if (msg.includes('CONFIG_MISSING')) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Required active ledger accounts (6030 / payment method account) are missing or inactive for courier fee posting.',
                km: 'ខ្វះគណនីគណនេយ្យសកម្ម (6030 ឬគណនីវិធីទូទាត់) សម្រាប់កត់ត្រាថ្លៃសេវាក្រុមហ៊ុនដឹកជញ្ជូន។',
              },
            });
          }
          if (msg.includes('SELF_APPROVAL_THRESHOLD_EXCEEDED')) {
            throw new AppError('SELF_APPROVAL_THRESHOLD_EXCEEDED', { cause: rpcErr });
          }
          if (msg.includes('SELF_APPROVAL_FORBIDDEN')) {
            throw new AppError('SELF_APPROVAL_FORBIDDEN', { cause: rpcErr });
          }
          if (msg.includes('CONFLICT_DUPLICATE')) {
            const isPendingVariance = msg.includes('pending resolution');
            const isAlreadyBatchLinked = msg.includes('already linked to a payout batch');
            throw new AppError('CONFLICT_DUPLICATE', {
              cause: rpcErr,
              messages: isPendingVariance
                ? {
                    en: 'One or more selected courier shipments already have a payout variance pending resolution.',
                    km: 'ប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនមានភាពខុសគ្នាក្នុងការទូទាត់កំពុងរង់ចាំដោះស្រាយរួចហើយ។',
                  }
                : isAlreadyBatchLinked
                  ? {
                      en: 'One or more selected courier shipments are already linked to a payout batch and cannot be settled again.',
                      km: 'ប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនត្រូវបានភ្ជាប់ជាមួយបញ្ជីទូទាត់រួចហើយ មិនអាចទូទាត់ម្តងទៀតបានទេ។',
                    }
                  : {
                      en: 'One or more selected courier shipments are already settled.',
                      km: 'ប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនដែលបានជ្រើសរើសត្រូវបានទូទាត់រួចហើយ។',
                    },
            });
          }
          if (msg.includes('AUTH_FORBIDDEN')) {
            const isSessionOwnership = msg.toLowerCase().includes('cash session');
            const isVariancePerm =
              msg.toLowerCase().includes('variance') ||
              msg.toLowerCase().includes('approval permission');
            throw new AppError('AUTH_FORBIDDEN', {
              cause: rpcErr,
              messages: isSessionOwnership
                ? {
                    en: 'You cannot record transactions against a cash session opened by another user.',
                    km: 'អ្នកមិនអាចកត់ត្រាប្រតិបត្តិការចូលក្នុងវគ្គសាច់ប្រាក់ដែលបើកដោយអ្នកប្រើផ្សេងបានទេ។',
                  }
                : isVariancePerm
                  ? {
                      en: 'Variance approval permission is required to acknowledge and settle shipments with payout variance.',
                      km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីបញ្ជាក់ និងទូទាត់ប័ណ្ណដឹកជញ្ជូនដែលមានភាពខុសគ្នា។',
                    }
                  : {
                      en: 'You may only settle shipments linked to your own sales invoices.',
                      km: 'អ្នកអាចទូទាត់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់របស់អ្នកប៉ុណ្ណោះ។',
                    },
            });
          }
          if (msg.includes('VALIDATION_FAILED')) {
            const cleanEn = msg.replace(/^VALIDATION_FAILED:\s*/i, '').trim() || undefined;
            const isNetMathMismatch = msg.includes('NET_MATH_MISMATCH');
            const isUnackedVariance = msg.includes('acknowledgeVariance');
            const isUnapprovedReview = msg.includes('must be approved before payout settlement');
            const isUnlinkedSale = msg.includes('not linked to a COD invoice');
            const isNonCodInvoice = msg.includes('not an open COD invoice');
            const isFailedOrReturned =
              msg.includes('FAILED') || msg.includes('RETURNED');
            const isRejected = msg.includes('rejected');
            const isOtherProvider = msg.includes('different shipping provider');
            throw new AppError('VALIDATION_FAILED', {
              cause: rpcErr,
              messages: {
                en: cleanEn ?? 'Courier payout batch validation failed.',
                km: isNetMathMismatch
                  ? 'ប្រាក់ទទួលបានជាក់ស្តែងមិនស្មើនឹង COD ដកថ្លៃសេវាទេ (NET_MATH_MISMATCH)។ សូមពិនិត្យតួលេខឡើងវិញ។'
                  : isUnackedVariance
                    ? 'បញ្ជីទូទាត់មានទឹកប្រាក់ខុសពីលក្ខខណ្ឌអនុញ្ញាត។ ត្រូវការការបញ្ជាក់ acknowledgeVariance និងសិទ្ធិអនុម័តជាមុនសិន។'
                    : isUnapprovedReview
                      ? 'ប័ណ្ណដឹកជញ្ជូនមានស្ថានភាព DRAFT_AI ឬ NEEDS_RESCAN ត្រូវការការអនុម័តជាមុនសិន មុនពេលទូទាត់។'
                      : isUnlinkedSale
                        ? 'ប័ណ្ណដឹកជញ្ជូនមិនទាន់ភ្ជាប់ជាមួយវិក្កយបត្រ COD ទេ។ សូមភ្ជាប់វិក្កយបត្រជាមុនសិន មុនពេលទូទាត់។'
                        : isNonCodInvoice
                          ? 'វិក្កយបត្រដែលបានភ្ជាប់មិនមែនជាវិក្កយបត្រ COD ដែលកំពុងបើកទេ ហើយមិនអាចទូទាត់ក្នុងបញ្ជីបានឡើយ។'
                          : isFailedOrReturned
                            ? 'វិក្កយបត្រ COD មានស្ថានភាព FAILED ឬ RETURNED ហើយមិនអាចទូទាត់ក្នុងបញ្ជីផ្ទៀងផ្ទាត់បានទេ។'
                            : isRejected
                              ? 'ប័ណ្ណដឹកជញ្ជូនត្រូវបានបោះបង់ ហើយមិនអាចទូទាត់បានទេ។'
                              : isOtherProvider
                                ? 'ប័ណ្ណដឹកជញ្ជូនជារបស់ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេង។'
                                : 'ទិន្នន័យទូទាត់ប័ណ្ណដឹកជញ្ជូនមិនត្រឹមត្រូវតាមលក្ខខណ្ឌទេ។',
              },
            });
          }
          throw mapPostgresError(rpcErr);
        }

        const parsed = (rpcResult ?? {}) as {
          idempotentReplay?: boolean;
          batch?: Record<string, unknown>;
          settledCount?: number;
          settledShipmentCount?: number;
          varianceFlaggedCount?: number;
          paymentIds?: string[];
          itemResults?: Array<Record<string, unknown>>;
        };
        if (!parsed.batch) {
          throw new AppError('INTERNAL_ERROR', {
            messages: {
              en: 'Payout settlement RPC returned an empty batch result.',
              km: 'លទ្ធផលទូទាត់បញ្ជីដឹកជញ្ជូនមិនត្រឹមត្រូវទេ។',
            },
          });
        }

        const mappedBatch = mapPayoutBatchRow(parsed.batch);
        const paymentIds = Array.isArray(parsed.paymentIds)
          ? parsed.paymentIds.map((id) => String(id))
          : [];
        const settledShipmentCount = Number(
          parsed.settledShipmentCount ?? parsed.settledCount ?? mappedBatch.totalShipments,
        );
        const varianceFlaggedCount = Number(parsed.varianceFlaggedCount ?? 0);
        const settledCount = Number(parsed.settledCount ?? settledShipmentCount);
        const itemResults = Array.isArray(parsed.itemResults) ? parsed.itemResults : undefined;

        if (parsed.idempotentReplay) {
          res.status(200).json({
            ok: true,
            idempotentReplay: true,
            batch: mappedBatch,
            settledCount,
            settledShipmentCount,
            varianceFlaggedCount,
            paymentIds,
          });
          return;
        }

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'PAYMENT',
          module: 'sales',
          recordId: mappedBatch.id,
          afterValue: {
            batchNumber: mappedBatch.batchNumber,
            shippingProviderId: mappedBatch.shippingProviderId,
            payoutDate: mappedBatch.payoutDate,
            totalShipments: mappedBatch.totalShipments,
            settledShipmentCount,
            varianceFlaggedCount,
            totalCodKhr: mappedBatch.totalCodKhr,
            totalCourierFeeKhr: mappedBatch.totalCourierFeeKhr,
            totalNetPayoutKhr: mappedBatch.totalNetPayoutKhr,
            totalSettledUsd: mappedBatch.totalSettledUsd,
            paymentIds,
          },
          metadata: {
            event: 'COURIER_PAYOUT_BATCH_SETTLED',
            acknowledgeVariance: Boolean(body.acknowledgeVariance),
            sourceFilename: body.sourceFilename?.trim() || null,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        res.status(201).json({
          ok: true,
          batch: mappedBatch,
          settledCount,
          settledShipmentCount,
          varianceFlaggedCount,
          paymentIds,
          ...(itemResults ? { itemResults } : {}),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3e-0. Variance Resolution History for a Shipment (Phase C1)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments/:id/variance-resolutions',
    requireAuthAndPermission(['cod.variance.approve', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const id = requireUuid(req.params.id);
        const adminClient = createServerAdminSupabaseClient();

        const { data, error } = await adminClient
          .from('courier_variance_resolutions')
          .select('*, user_profiles(id, username, full_name_en, full_name_km)')
          .eq('shipment_id', id)
          .order('resolved_at', { ascending: false })
          .limit(50);

        if (error) {
          const msg = error.message ?? '';
          if (
            error.code === '42P01' ||
            error.code === 'PGRST205' ||
            msg.includes('courier_variance_resolutions')
          ) {
            res.json({
              ok: true,
              schemaPending: true,
              resolutions: [],
            });
            return;
          }
          throw mapPostgresError(error);
        }

        const resolutions: CourierVarianceResolutionRecord[] = (data ?? []).map((raw) => {
          const r = raw as unknown as Record<string, unknown>;
          const actor = r.user_profiles as
            | {
                username?: string | null;
                full_name_en?: string | null;
                full_name_km?: string | null;
              }
            | null
            | undefined;
          return {
            id: String(r.id ?? ''),
            idempotencyKey: String(r.idempotency_key ?? ''),
            shipmentId: String(r.shipment_id ?? id),
            saleId: String(r.sale_id ?? ''),
            resolution: (r.resolution as CourierVarianceResolutionType) ?? 'DISPUTE',
            note: String(r.note ?? ''),
            resolutionDate: String(r.resolution_date ?? '').slice(0, 10),
            fxRateSnapshot: Number(r.fx_rate_snapshot ?? 4100),
            resolvedAmountKhr: Number(r.resolved_amount_khr ?? 0),
            resolvedAmountUsd: Number(r.resolved_amount_usd ?? 0),
            remainingShortageKhr:
              r.remaining_shortage_khr === null || r.remaining_shortage_khr === undefined
                ? null
                : Number(r.remaining_shortage_khr),
            remainingOutstandingUsd: Number(r.remaining_outstanding_usd ?? 0),
            previousReconciliationStatus:
              (r.previous_reconciliation_status as ShipmentReconciliationStatus) ??
              'VARIANCE_FLAGGED',
            resultingReconciliationStatus:
              (r.resulting_reconciliation_status as ShipmentReconciliationStatus) ??
              'VARIANCE_FLAGGED',
            paymentMethodId: r.payment_method_id ? String(r.payment_method_id) : null,
            cashSessionId: r.cash_session_id ? String(r.cash_session_id) : null,
            paymentId: r.payment_id ? String(r.payment_id) : null,
            journalEntryId: r.journal_entry_id ? String(r.journal_entry_id) : null,
            resolvedBy: String(r.resolved_by ?? ''),
            resolvedAt: String(r.resolved_at ?? r.created_at ?? ''),
            resolvedByNameEn: actor?.full_name_en ?? null,
            resolvedByNameKm: actor?.full_name_km ?? null,
            resolvedByUsername: actor?.username ?? null,
          };
        });

        res.json({
          ok: true,
          resolutions,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 3e. Resolve Courier Payout Variance (A2 — Atomic, Audited & Idempotent)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments/:id/resolve-variance',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(courierVarianceResolveSchema, req.body);

        const canApproveVariance = canApproveCourierVariance(req.auth!.effectivePermissions);
        if (!canApproveVariance) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Permission cod.variance.approve (or settings.manage) is required to resolve courier payout variances.',
              km: 'តម្រូវឱ្យមានសិទ្ធិ cod.variance.approve (ឬ settings.manage) ដើម្បីដោះស្រាយភាពខុសគ្នានៃការទូទាត់ COD។',
            },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const paymentMethodId = body.paymentMethodId?.trim() ? body.paymentMethodId.trim() : null;
        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;

        if (body.resolution === 'RECEIVED_LATER') {
          if (!paymentMethodId) {
            throw new AppError('VALIDATION_FAILED', {
              details: { paymentMethodId: ['paymentMethodId is required when resolution is RECEIVED_LATER.'] },
              messages: {
                en: 'A valid payment method is required when recording late courier recovery (RECEIVED_LATER).',
                km: 'តម្រូវឱ្យជ្រើសរើសវិធីសាស្ត្រទូទាត់ នៅពេលកត់ត្រាការទទួលប្រាក់បន្ថែមពីក្រុមហ៊ុនដឹកជញ្ជូន (RECEIVED_LATER)។',
              },
            });
          }

          const { data: methodRow, error: methErr } = await adminClient
            .from('payment_methods')
            .select('id, affects_cash_session, is_active')
            .eq('id', paymentMethodId)
            .eq('is_active', true)
            .maybeSingle();

          if (methErr) throw mapPostgresError(methErr);
          if (!methodRow) {
            throw new AppError('VALIDATION_FAILED', {
              details: { paymentMethodId: ['Invalid or inactive payment method selected.'] },
              messages: {
                en: 'Invalid or inactive payment method selected.',
                km: 'វិធីសាស្ត្រទូទាត់ដែលបានជ្រើសរើសមិនត្រឹមត្រូវ ឬមិនសកម្មទេ។',
              },
            });
          }

          await assertOwnedOpenCashSession({
            adminClient,
            cashSessionId,
            actorUserId: actorId,
            requireCashSession: Boolean(methodRow.affects_cash_session),
          });
        }

        const resolutionDate = body.resolutionDate ?? new Date().toISOString().slice(0, 10);

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'resolve_courier_variance_atomic',
          {
            p_shipment_id: id,
            p_resolution: body.resolution,
            p_note: body.note,
            p_actor_user_id: actorId,
            p_idempotency_key: body.idempotencyKey,
            p_payment_method_id: paymentMethodId,
            p_cash_session_id: cashSessionId,
            p_resolution_date: resolutionDate,
            p_received_amount_khr: body.receivedAmountKhr ?? null,
            p_can_approve_variance: canApproveVariance,
          },
        );

        if (rpcErr) {
          const msg = rpcErr.message ?? '';
          if (
            rpcErr.code === 'PGRST202' ||
            rpcErr.code === '42883' ||
            rpcErr.code === '42P01' ||
            rpcErr.code === 'PGRST205' ||
            msg.includes('resolve_courier_variance_atomic') ||
            msg.includes('courier_variance_resolutions')
          ) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Database migration 0025_courier_variance_resolution.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0025_courier_variance_resolution.sql នៅឡើយទេ។',
              },
            });
          }
          if (msg.includes('CONFIG_MISSING')) {
            throw new AppError('CONFIG_MISSING', {
              cause: rpcErr,
              messages: {
                en: 'Required active ledger accounts (6030 and 1100) are missing or inactive for courier variance write-off.',
                km: 'ខ្វះគណនីគណនេយ្យសកម្ម (6030 និង 1100) សម្រាប់កត់ត្រាការលុបចោលភាពខុសគ្នា (Write-Off)។',
              },
            });
          }
          if (msg.includes('FINANCIAL_PERIOD_CLOSED')) {
            throw new AppError('FINANCIAL_PERIOD_CLOSED', { cause: rpcErr });
          }
          if (msg.includes('CASH_SESSION_CLOSED')) {
            throw new AppError('CASH_SESSION_CLOSED', { cause: rpcErr });
          }
          if (msg.includes('OVERPAYMENT_FORBIDDEN')) {
            throw new AppError('OVERPAYMENT_FORBIDDEN', {
              cause: rpcErr,
              messages: {
                en: msg.replace(/^OVERPAYMENT_FORBIDDEN:\s*/i, '').trim() || 'Received recovery amount exceeds remaining invoice balance.',
                km: 'ចំនួនប្រាក់ដែលទទួលបានលើសពីសមតុល្យបំណុលវិក្កយបត្រដែលនៅសល់។',
              },
            });
          }
          if (msg.includes('SELF_APPROVAL_THRESHOLD_EXCEEDED')) {
            throw new AppError('SELF_APPROVAL_THRESHOLD_EXCEEDED', { cause: rpcErr });
          }
          if (msg.includes('SELF_APPROVAL_FORBIDDEN')) {
            throw new AppError('SELF_APPROVAL_FORBIDDEN', { cause: rpcErr });
          }
          if (msg.includes('SALE_ALREADY_VOIDED')) {
            throw new AppError('SALE_ALREADY_VOIDED', { cause: rpcErr });
          }
          if (msg.includes('CONFLICT_DUPLICATE')) {
            throw new AppError('CONFLICT_DUPLICATE', {
              cause: rpcErr,
              messages: {
                en: 'This idempotencyKey has already been used for a different variance resolution.',
                km: 'លេខសម្គាល់ idempotencyKey នេះត្រូវបានប្រើសម្រាប់ការដោះស្រាយភាពខុសគ្នាផ្សេងរួចហើយ។',
              },
            });
          }
          if (msg.includes('AUTH_FORBIDDEN')) {
            const isCashSession = msg.toLowerCase().includes('cash session');
            throw new AppError('AUTH_FORBIDDEN', {
              cause: rpcErr,
              messages: isCashSession
                ? {
                    en: 'You cannot record transactions against a cash session opened by another user.',
                    km: 'អ្នកមិនអាចកត់ត្រាប្រតិបត្តិការចូលក្នុងវគ្គសាច់ប្រាក់ដែលបើកដោយអ្នកប្រើផ្សេងបានទេ។',
                  }
                : {
                    en: 'Permission cod.variance.approve (or settings.manage) is required to resolve courier payout variances.',
                    km: 'តម្រូវឱ្យមានសិទ្ធិ cod.variance.approve (ឬ settings.manage) ដើម្បីដោះស្រាយភាពខុសគ្នានៃការទូទាត់ COD។',
                  },
            });
          }
          if (msg.includes('NOT_FOUND')) {
            throw new AppError('NOT_FOUND', { cause: rpcErr });
          }
          if (msg.includes('VALIDATION_FAILED')) {
            const cleanEn = msg.replace(/^VALIDATION_FAILED:\s*/i, '').trim() || undefined;
            const isNotVariance = msg.includes('Only VARIANCE_FLAGGED or DISPUTED');
            const isNoOutstanding = msg.includes('no remaining outstanding balance');
            const isUnlinked = msg.includes('not linked to a COD invoice');
            throw new AppError('VALIDATION_FAILED', {
              cause: rpcErr,
              messages: {
                en: cleanEn ?? 'Courier variance resolution validation failed.',
                km: isNotVariance
                  ? 'មានតែប័ណ្ណដឹកជញ្ជូនដែលមានស្ថានភាព VARIANCE_FLAGGED ឬ DISPUTED ប៉ុណ្ណោះទើបអាចដោះស្រាយបាន។'
                  : isNoOutstanding
                    ? 'វិក្កយបត្រនេះមិនមានសមតុល្យនៅសល់សម្រាប់ប្រមូលបន្ថែមទេ។ សូមប្រើ WRITE_OFF ឬ DISPUTE ជំនួសវិញ។'
                    : isUnlinked
                      ? 'ប័ណ្ណដឹកជញ្ជូនមិនទាន់ភ្ជាប់ជាមួយវិក្កយបត្រ COD ទេ។'
                      : 'ទិន្នន័យដោះស្រាយភាពខុសគ្នាមិនត្រឹមត្រូវតាមលក្ខខណ្ឌទេ។',
              },
            });
          }
          throw mapPostgresError(rpcErr);
        }

        const parsed = (rpcResult ?? {}) as {
          idempotentReplay?: boolean;
          resolutionRecord?: Record<string, unknown>;
          paymentId?: string | null;
          journalEntryId?: string | null;
          remainingOutstandingUsd?: number;
          remainingShortageKhr?: number | null;
        };

        const { data: updatedRow, error: fetchUpdatedErr } = await adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS)
          .eq('id', id)
          .single();

        if (fetchUpdatedErr || !updatedRow) {
          throw mapPostgresError(fetchUpdatedErr);
        }

        const shipment = mapCourierShipmentRow(updatedRow as unknown as Record<string, unknown>);
        const rawRec = parsed.resolutionRecord ?? {};
        const resolutionRecord: CourierVarianceResolutionRecord = {
          id: String(rawRec.id ?? ''),
          idempotencyKey: String(rawRec.idempotency_key ?? body.idempotencyKey),
          shipmentId: String(rawRec.shipment_id ?? id),
          saleId: String(rawRec.sale_id ?? shipment.saleId ?? ''),
          resolution:
            (rawRec.resolution as CourierVarianceResolutionType) ?? body.resolution,
          note: String(rawRec.note ?? body.note),
          resolutionDate: String(rawRec.resolution_date ?? resolutionDate).slice(0, 10),
          fxRateSnapshot: Number(rawRec.fx_rate_snapshot ?? 4100),
          resolvedAmountKhr: Number(rawRec.resolved_amount_khr ?? 0),
          resolvedAmountUsd: Number(rawRec.resolved_amount_usd ?? 0),
          remainingShortageKhr:
            rawRec.remaining_shortage_khr === null || rawRec.remaining_shortage_khr === undefined
              ? null
              : Number(rawRec.remaining_shortage_khr),
          remainingOutstandingUsd: Number(
            rawRec.remaining_outstanding_usd ?? parsed.remainingOutstandingUsd ?? 0,
          ),
          previousReconciliationStatus:
            (rawRec.previous_reconciliation_status as ShipmentReconciliationStatus) ??
            'VARIANCE_FLAGGED',
          resultingReconciliationStatus:
            (rawRec.resulting_reconciliation_status as ShipmentReconciliationStatus) ??
            shipment.reconciliationStatus,
          paymentMethodId: rawRec.payment_method_id ? String(rawRec.payment_method_id) : null,
          cashSessionId: rawRec.cash_session_id ? String(rawRec.cash_session_id) : null,
          paymentId: rawRec.payment_id ? String(rawRec.payment_id) : parsed.paymentId ?? null,
          journalEntryId: rawRec.journal_entry_id
            ? String(rawRec.journal_entry_id)
            : parsed.journalEntryId ?? null,
          resolvedBy: String(rawRec.resolved_by ?? actorId),
          resolvedAt: String(rawRec.resolved_at ?? new Date().toISOString()),
        };

        res.status(parsed.idempotentReplay ? 200 : 201).json({
          ok: true,
          idempotentReplay: Boolean(parsed.idempotentReplay),
          resolutionRecord,
          shipment,
          paymentId: resolutionRecord.paymentId,
          journalEntryId: resolutionRecord.journalEntryId,
          remainingOutstandingUsd: resolutionRecord.remainingOutstandingUsd,
          remainingShortageKhr: resolutionRecord.remainingShortageKhr,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 4. Create / Attach Courier Waybill to a Sale Invoice (or Standalone)
  // --------------------------------------------------------------------------
  router.post(
    '/shipments',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const body = parseWithAppError(courierShipmentCreateSchema, req.body);
        const tripleCheck = validateWaybillTripleCheck({
          awbNumber: body.awbNumber,
          barcodeTopAwb: body.barcodeTopAwb,
          barcodeBottomAwb: body.barcodeBottomAwb,
        });

        if (!tripleCheck.valid) {
          throw new AppError('WAYBILL_AWB_MISMATCH', {
            details: { awbNumber: [tripleCheck.reason] },
          });
        }

        const adminClient = createServerAdminSupabaseClient();
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        const canApproveReview = canApproveCourierVariance(req.auth!.effectivePermissions);
        const saleId = body.saleId?.trim() ? body.saleId.trim() : null;
        const extractionId = body.source === 'AI' ? body.extractionId?.trim() || null : null;

        if (body.source === 'AI' && !extractionId) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              extractionId: ['AI waybill creation requires a valid extractionId from /extract-waybill.'],
            },
            messages: {
              en: 'AI waybill creation requires a valid extractionId from photo extraction.',
              km: 'ការបង្កើតប័ណ្ណតាម AI ត្រូវការ extractionId ត្រឹមត្រូវពីការទាញយកទិន្នន័យរូបថត។',
            },
          });
        }

        const [providerRes, storeSettings, feeRule, dupAwbRes, saleRes, dupSaleRes, extractionRes] =
          await Promise.all([
            adminClient
              .from('shipping_providers')
              .select('id, code, name_en, name_km, awb_pattern, is_active')
              .eq('id', body.shippingProviderId)
              .eq('is_active', true)
              .maybeSingle(),
            getActiveStoreSettings(),
            resolveActiveFeeRuleForProvider(body.shippingProviderId),
            adminClient
              .from('courier_shipments')
              .select('id, awb_number')
              .eq('shipping_provider_id', body.shippingProviderId)
              .eq('awb_number', tripleCheck.normalizedAwb)
              .neq('review_status', 'REJECTED')
              .maybeSingle(),
            saleId
              ? adminClient
                  .from('sales')
                  .select(
                    'id, invoice_number, seller_id, status, delivery_status, outstanding_usd, shipping_provider_id, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, fx_rate_snapshot',
                  )
                  .eq('id', saleId)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
            saleId
              ? adminClient
                  .from('courier_shipments')
                  .select('id, awb_number')
                  .eq('sale_id', saleId)
                  .neq('review_status', 'REJECTED')
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
            body.source === 'AI' && extractionId
              ? adminClient
                  .from('courier_waybill_extractions')
                  .select('id, ai_confidence, ai_raw_json, created_by, consumed_shipment_id, expires_at')
                  .eq('id', extractionId)
                  .maybeSingle()
              : Promise.resolve({ data: null, error: null }),
          ]);

        if (providerRes.error) throw mapPostgresError(providerRes.error);
        if (!providerRes.data) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Selected shipping provider is inactive or not found.',
              km: 'ក្រុមហ៊ុនដឹកជញ្ជូនដែលបានជ្រើសមិនសកម្ម ឬរកមិនឃើញទេ។',
            },
          });
        }

        const providerAwbPattern =
          (providerRes.data as { awb_pattern?: string | null }).awb_pattern ?? null;
        if (!isValidAwbForProviderPattern(tripleCheck.normalizedAwb, providerAwbPattern)) {
          throw new AppError('VALIDATION_FAILED', {
            details: {
              awbNumber: [
                `AWB ${tripleCheck.normalizedAwb} does not match required format (${providerAwbPattern}) for ${providerRes.data.code}.`,
              ],
            },
            messages: {
              en: `AWB number ${tripleCheck.normalizedAwb} does not match the configured format (${providerAwbPattern}) for courier ${providerRes.data.code}.`,
              km: `លេខបាកូដ AWB ${tripleCheck.normalizedAwb} មិនត្រឹមត្រូវតាមទម្រង់កំណត់ (${providerAwbPattern}) សម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូន ${providerRes.data.code} ទេ។`,
            },
          });
        }

        let serverAiConfidence: number | null = null;
        let serverAiRawJson: Record<string, unknown> | null = null;
        if (body.source === 'AI') {
          if (extractionRes.error) {
            if (
              extractionRes.error.code === '42P01' ||
              extractionRes.error.code === 'PGRST205' ||
              extractionRes.error.message?.includes('courier_waybill_extractions')
            ) {
              throw new AppError('CONFIG_MISSING', {
                cause: extractionRes.error,
                messages: {
                  en: 'Database migration 0023_courier_waybill_hardening.sql has not been applied yet.',
                  km: 'មិនទាន់បានដំណើរការ SQL Migration 0023_courier_waybill_hardening.sql នៅឡើយទេ។',
                },
              });
            }
            throw mapPostgresError(extractionRes.error);
          }
          if (!extractionRes.data) {
            throw new AppError('NOT_FOUND', {
              messages: {
                en: 'AI extraction record could not be found.',
                km: 'រកមិនឃើញទិន្នន័យទាញចេញដោយ AI (extractionId) ទេ។',
              },
            });
          }
          if (extractionRes.data.consumed_shipment_id) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'This AI extraction record has already been used to create a shipment.',
                km: 'ទិន្នន័យទាញចេញដោយ AI នេះត្រូវបានប្រើរួចហើយ។',
              },
            });
          }
          if (
            extractionRes.data.expires_at &&
            new Date(String(extractionRes.data.expires_at)).getTime() <= Date.now()
          ) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'This AI extraction record has expired. Please scan the waybill photo again.',
                km: 'ទិន្នន័យទាញចេញដោយ AI នេះបានផុតកំណត់ហើយ។ សូមស្កេនរូបថតប័ណ្ណឡើងវិញ។',
              },
            });
          }
          if (!canManageAll && String(extractionRes.data.created_by) !== actorId) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only create shipments from your own AI waybill extraction record.',
                km: 'អ្នកអាចប្រើប្រាស់បានតែទិន្នន័យ AI extraction ដែលអ្នកបានស្កេនប៉ុណ្ណោះ។',
              },
            });
          }
          serverAiConfidence = Math.min(
            1,
            Math.max(0, Number(extractionRes.data.ai_confidence ?? 0)),
          );
          serverAiRawJson =
            extractionRes.data.ai_raw_json &&
            typeof extractionRes.data.ai_raw_json === 'object' &&
            !Array.isArray(extractionRes.data.ai_raw_json)
              ? (extractionRes.data.ai_raw_json as Record<string, unknown>)
              : {};
        }

        if (dupAwbRes.error) throw mapPostgresError(dupAwbRes.error);
        if (dupAwbRes.data) {
          throw new AppError('CONFLICT_DUPLICATE', {
            messages: {
              en: `An active waybill with AWB ${tripleCheck.normalizedAwb} already exists for this courier.`,
              km: `លេខបាកូដ AWB ${tripleCheck.normalizedAwb} មានក្នុងប្រព័ន្ធរួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។`,
            },
          });
        }

        let linkedSale: Record<string, unknown> | null = null;
        if (saleId) {
          if (saleRes.error) throw mapPostgresError(saleRes.error);
          if (!saleRes.data) {
            throw new AppError('NOT_FOUND', {
              messages: {
                en: 'Target sale invoice could not be found.',
                km: 'រកមិនឃើញវិក្កយបត្រលក់គោលដៅទេ។',
              },
            });
          }
          linkedSale = saleRes.data as Record<string, unknown>;

          const isOwner = Boolean(linkedSale.seller_id && linkedSale.seller_id === actorId);
          if (!isOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only attach courier waybills to your own sales invoices.',
                km: 'អ្នកអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់ដែលអ្នកបានបង្កើតប៉ុណ្ណោះ។',
              },
            });
          }

          assertSaleEligibleForWaybill(linkedSale);

          if (dupSaleRes.error) throw mapPostgresError(dupSaleRes.error);
          if (dupSaleRes.data) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'This invoice already has an active courier waybill attached.',
                km: 'វិក្កយបត្រនេះមានប័ណ្ណដឹកជញ្ជូនភ្ជាប់រួចហើយ។',
              },
            });
          }
        }

        const retailproFx =
          Number(linkedSale?.fx_rate_snapshot ?? 0) > 0
            ? Number(linkedSale?.fx_rate_snapshot)
            : storeSettings.fxRateUsdToKhr;
        const effectiveFx = body.courierFxRate ?? retailproFx;

        const overrideReason = body.overrideCodAmountReason?.trim() || null;
        const codResolution = linkedSale
          ? resolveValidatedSaleCodAmountKhr({
              saleRow: linkedSale,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: body.codAmountKhr,
              canManageAll,
              overrideReason,
            })
          : {
              codAmountKhr: Math.round(body.codAmountKhr ?? 0),
              expectedSaleCodKhr: 0,
              overridden: false,
            };
        const codAmountKhr = codResolution.codAmountKhr;

        const codAmountUsd =
          body.codAmountUsd !== undefined && body.codAmountUsd !== null
            ? round4(body.codAmountUsd)
            : codAmountKhr > 0 && effectiveFx > 0
              ? round4(codAmountKhr / effectiveFx)
              : 0;

        const shipDate = body.shipDate || new Date().toISOString().slice(0, 10);

        const recipientName =
          body.recipientNameWaybill?.trim() ||
          (linkedSale?.customer_name_snapshot ? String(linkedSale.customer_name_snapshot) : '') ||
          null;
        const recipientPhone =
          body.recipientPhoneWaybill?.trim() ||
          (linkedSale?.customer_phone_snapshot ? String(linkedSale.customer_phone_snapshot) : '') ||
          null;
        const recipientAddress =
          body.recipientAddressWaybill?.trim() ||
          (linkedSale?.customer_address_snapshot ? String(linkedSale.customer_address_snapshot) : '') ||
          null;

        const hasBarcodes = Boolean(tripleCheck.normalizedTop || tripleCheck.normalizedBottom);
        const minConfidence = storeSettings.waybillAiMinConfidence ?? 0.7;
        let resolvedReviewStatus: WaybillReviewStatus;
        if (body.source === 'AI') {
          if (
            !hasBarcodes ||
            !tripleCheck.tripleCheckPassed ||
            (serverAiConfidence ?? 0) < minConfidence
          ) {
            resolvedReviewStatus = 'NEEDS_RESCAN';
          } else {
            resolvedReviewStatus = saleId ? 'LINKED' : 'DRAFT_AI';
          }
        } else if (body.source === 'SCAN') {
          if (!hasBarcodes || !tripleCheck.tripleCheckPassed) {
            resolvedReviewStatus = 'NEEDS_RESCAN';
          } else if (body.reviewStatus === 'DRAFT_AI' || body.reviewStatus === 'NEEDS_RESCAN') {
            resolvedReviewStatus = body.reviewStatus;
          } else {
            resolvedReviewStatus = saleId ? 'LINKED' : 'APPROVED';
          }
        } else {
          resolvedReviewStatus = body.reviewStatus ?? (saleId ? 'LINKED' : 'APPROVED');
        }

        const canAutoTransitSale = Boolean(
          linkedSale &&
            storeSettings.autoTransitOnWaybillAttach &&
            String(linkedSale.delivery_status ?? '') === 'PENDING_DISPATCH' &&
            isAllowedCodStatusTransition(
              String(linkedSale.status ?? ''),
              linkedSale.delivery_status ? String(linkedSale.delivery_status) : null,
              'IN_TRANSIT',
            ),
        );

        const rpcPayload: Record<string, unknown> = {
          waybill_sorting_code: body.waybillSortingCode?.trim() || null,
          fb_page_name: body.fbPageName?.trim() || null,
          ship_date: shipDate,
          label_printed_at: body.labelPrintedAt?.trim() || null,
          hub_code: body.hubCode?.trim() || null,
          service_code: body.serviceCode?.trim() || null,
          delivery_branch: body.deliveryBranch?.trim() || null,
          branch_phone: body.branchPhone?.trim() || null,
          recipient_name_waybill: recipientName,
          recipient_phone_waybill: recipientPhone,
          recipient_address_waybill: recipientAddress,
          sender_info_waybill: body.senderInfoWaybill?.trim() || null,
          shipping_fee_payment_type: body.shippingFeePaymentType,
          weight_kg: body.weightKg ?? null,
          delivery_fee_khr: Math.round(body.deliveryFeeKhr),
          cod_amount_khr: codAmountKhr,
          cod_amount_usd: codAmountUsd,
          courier_fx_rate: body.courierFxRate ?? null,
          retailpro_fx_rate_snapshot: retailproFx,
          payout_date: body.payoutDate?.trim() || null,
          source: body.source,
          barcode_top_awb: tripleCheck.normalizedTop,
          barcode_bottom_awb: tripleCheck.normalizedBottom,
          triple_check_passed: tripleCheck.tripleCheckPassed,
          review_status: resolvedReviewStatus,
          notes: body.notes?.trim() || null,
          ai_confidence: serverAiConfidence,
          ai_raw_json: serverAiRawJson,
          waybill_image_file_id: body.waybillImageFileId?.trim() || null,
          can_auto_transit: canAutoTransitSale,
        };

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'attach_courier_waybill_atomic',
          {
            p_shipment_id: null,
            p_shipping_provider_id: body.shippingProviderId,
            p_sale_id: saleId,
            p_update_sale_id: Boolean(saleId),
            p_awb_number: tripleCheck.normalizedAwb,
            p_payload: rpcPayload,
            p_actor_user_id: actorId,
            p_can_manage_all: canManageAll,
            p_default_fx_rate: storeSettings.fxRateUsdToKhr,
            p_override_cod_reason: overrideReason,
            p_can_approve_review: canApproveReview,
            p_extraction_id: body.source === 'AI' ? extractionId : null,
          },
        );

        if (rpcErr) {
          throw mapAttachWaybillRpcError(rpcErr, tripleCheck.normalizedAwb);
        }

        const rpcParsed = (rpcResult ?? {}) as {
          shipmentId?: string;
          saleAutoTransitioned?: boolean;
          saleDeliveryStatus?: string | null;
        };
        const createdShipmentId = rpcParsed.shipmentId ? String(rpcParsed.shipmentId) : null;
        if (!createdShipmentId) {
          throw new AppError('INTERNAL_ERROR');
        }

        const { data: inserted, error: fetchCreatedErr } = await adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS)
          .eq('id', createdShipmentId)
          .single();

        if (fetchCreatedErr || !inserted) {
          throw mapPostgresError(fetchCreatedErr);
        }

        const shipment = mapCourierShipmentRow(inserted as unknown as Record<string, unknown>);

        res.status(201).json({
          ok: true,
          shipment,
          saleAutoTransitioned: Boolean(rpcParsed.saleAutoTransitioned),
          saleDeliveryStatus:
            rpcParsed.saleDeliveryStatus ?? shipment.saleDeliveryStatus ?? null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // --------------------------------------------------------------------------
  // 5. Update Courier Shipment Metadata / Manual Status (Non-Settled Guard)
  // --------------------------------------------------------------------------
  router.patch(
    '/shipments/:id',
    requireAuthAndPermission('cod.waybill.manage'),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        await assertNoActiveModeALock();
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(courierShipmentUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: beforeRow, error: fetchErr } = await adminClient
          .from('courier_shipments')
          .select(
            '*, sales(id, invoice_number, seller_id, status, delivery_status, outstanding_usd, fx_rate_snapshot)',
          )
          .eq('id', id)
          .maybeSingle();

        if (fetchErr) throw mapPostgresError(fetchErr);
        if (!beforeRow) throw new AppError('NOT_FOUND');

        const linkedSale = beforeRow.sales as
          | {
              id?: string;
              seller_id?: string | null;
              status?: string;
              delivery_status?: string | null;
              outstanding_usd?: number | null;
              fx_rate_snapshot?: number | null;
            }
          | null
          | undefined;
        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
        if (linkedSale?.id) {
          const isOwner = Boolean(linkedSale.seller_id && linkedSale.seller_id === actorId);
          if (!isOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only update courier waybills linked to your own sales invoices.',
                km: 'អ្នកអាចកែប្រែប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់របស់អ្នកប៉ុណ្ណោះ។',
              },
            });
          }
        }

        const canApproveReview = canApproveCourierVariance(req.auth!.effectivePermissions);
        const isSettled = beforeRow.reconciliation_status === 'SETTLED';
        if (isSettled && body.reconciliationStatus !== undefined) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot transition out of SETTLED reconciliation status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចផ្លាស់ប្តូរស្ថានភាពផ្ទៀងផ្ទាត់បានទេ។',
            },
          });
        }

        if (isSettled && body.awbNumber !== undefined) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot modify AWB number.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចកែប្រែលេខ AWB បានទេ។',
            },
          });
        }

        const isFinancialFieldChange =
          body.saleId !== undefined ||
          body.codAmountKhr !== undefined ||
          body.codAmountUsd !== undefined ||
          body.courierFxRate !== undefined ||
          body.deliveryFeeKhr !== undefined ||
          body.actualCourierFeeKhr !== undefined ||
          body.payoutDate !== undefined ||
          body.reviewStatus === 'REJECTED';

        if (isSettled && isFinancialFieldChange) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot modify COD, fee, payout date, linked invoice, or active review status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចកែប្រែចំនួនប្រាក់ COD ថ្លៃសេវា ថ្ងៃទូទាត់ វិក្កយបត្រ ឬបោះបង់បានទេ។',
            },
          });
        }

        const hasPayoutBatchLink = Boolean(beforeRow.payout_batch_id);
        if (hasPayoutBatchLink && !isSettled && (isFinancialFieldChange || body.awbNumber !== undefined)) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Shipments linked to a payout batch cannot modify COD, fee, payout date, linked invoice, AWB, or reject status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលភ្ជាប់ជាមួយបញ្ជីទូទាត់រួច មិនអាចកែប្រែទិន្នន័យហិរញ្ញវត្ថុ វិក្កយបត្រ លេខ AWB ឬបោះបង់បានទេ។',
            },
          });
        }

        const currentReviewStatus = String(beforeRow.review_status ?? 'APPROVED');
        if (
          (currentReviewStatus === 'DRAFT_AI' || currentReviewStatus === 'NEEDS_RESCAN') &&
          (body.reviewStatus === 'APPROVED' || body.reviewStatus === 'LINKED') &&
          !canApproveReview
        ) {
          throw new AppError('AUTH_FORBIDDEN', {
            messages: {
              en: 'Approval permission is required to approve a DRAFT_AI or NEEDS_RESCAN waybill.',
              km: 'តម្រូវឱ្យមានសិទ្ធិអនុម័តដើម្បីអនុម័តប័ណ្ណ DRAFT_AI ឬ NEEDS_RESCAN។',
            },
          });
        }

        let normalizedNextAwb: string | undefined;
        if (body.awbNumber !== undefined) {
          normalizedNextAwb = normalizeAwbNumber(body.awbNumber);
          const patchTripleCheck = validateWaybillTripleCheck({
            awbNumber: normalizedNextAwb,
            barcodeTopAwb: beforeRow.barcode_top_awb ? String(beforeRow.barcode_top_awb) : null,
            barcodeBottomAwb: beforeRow.barcode_bottom_awb
              ? String(beforeRow.barcode_bottom_awb)
              : null,
          });
          if (!patchTripleCheck.valid) {
            throw new AppError('WAYBILL_AWB_MISMATCH', {
              details: { awbNumber: [patchTripleCheck.reason] },
            });
          }

          const { data: provRow, error: provErr } = await adminClient
            .from('shipping_providers')
            .select('id, code, awb_pattern')
            .eq('id', String(beforeRow.shipping_provider_id))
            .maybeSingle();
          if (provErr) throw mapPostgresError(provErr);
          const providerAwbPattern =
            (provRow as { awb_pattern?: string | null } | null)?.awb_pattern ?? null;
          if (!isValidAwbForProviderPattern(normalizedNextAwb, providerAwbPattern)) {
            throw new AppError('VALIDATION_FAILED', {
              details: {
                awbNumber: [
                  `AWB ${normalizedNextAwb} does not match configured format (${providerAwbPattern}).`,
                ],
              },
              messages: {
                en: `AWB number ${normalizedNextAwb} does not match the configured format (${providerAwbPattern}) for courier ${provRow?.code ?? ''}.`,
                km: `លេខបាកូដ AWB ${normalizedNextAwb} មិនត្រឹមត្រូវតាមទម្រង់កំណត់ (${providerAwbPattern}) សម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះទេ។`,
              },
            });
          }

          const { data: dupAwb, error: dupAwbErr } = await adminClient
            .from('courier_shipments')
            .select('id')
            .eq('shipping_provider_id', String(beforeRow.shipping_provider_id))
            .eq('awb_number', normalizedNextAwb)
            .neq('review_status', 'REJECTED')
            .neq('id', id)
            .maybeSingle();
          if (dupAwbErr) throw mapPostgresError(dupAwbErr);
          if (dupAwb) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: `An active waybill with AWB ${normalizedNextAwb} already exists for this courier.`,
                km: `លេខបាកូដ AWB ${normalizedNextAwb} មានក្នុងប្រព័ន្ធរួចហើយសម្រាប់ក្រុមហ៊ុនដឹកជញ្ជូននេះ។`,
              },
            });
          }
        }

        if (body.reconciliationStatus !== undefined) {
          const allowedPatchStatuses = new Set([
            'UNRECONCILED',
            'VARIANCE_FLAGGED',
            'DISPUTED',
            'MATCHED',
          ]);
          if (!allowedPatchStatuses.has(body.reconciliationStatus)) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: 'Reconciliation status can only transition between UNRECONCILED, VARIANCE_FLAGGED, DISPUTED, and MATCHED.',
                km: 'ស្ថានភាពផ្ទៀងផ្ទាត់អាចផ្លាស់ប្តូរបានតែរវាង UNRECONCILED, VARIANCE_FLAGGED, DISPUTED និង MATCHED ប៉ុណ្ណោះ។',
              },
            });
          }

          const currentRecon = String(beforeRow.reconciliation_status ?? 'UNRECONCILED');
          const isChangingRecon = body.reconciliationStatus !== currentRecon;
          const isTargetElevated =
            body.reconciliationStatus === 'DISPUTED' ||
            body.reconciliationStatus === 'MATCHED';
          const isLeavingProtectedStatus =
            isChangingRecon &&
            (currentRecon === 'VARIANCE_FLAGGED' ||
              currentRecon === 'DISPUTED' ||
              currentRecon === 'MATCHED');

          if ((isTargetElevated || isLeavingProtectedStatus) && !canApproveReview) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'Permission cod.variance.approve (or settings.manage) is required to set or leave VARIANCE_FLAGGED, DISPUTED, or MATCHED reconciliation status.',
                km: 'តម្រូវឱ្យមានសិទ្ធិ cod.variance.approve (ឬ settings.manage) ដើម្បីកំណត់ ឬចាកចេញពីស្ថានភាព VARIANCE_FLAGGED, DISPUTED ឬ MATCHED។',
              },
            });
          }

          if (
            hasPayoutBatchLink &&
            isChangingRecon &&
            (body.reconciliationStatus === 'UNRECONCILED' ||
              body.reconciliationStatus === 'MATCHED')
          ) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: `Batch-linked ${currentRecon} shipments cannot transition back to ${body.reconciliationStatus}; resolve the payout variance instead.`,
                km: `ប័ណ្ណដឹកជញ្ជូនដែលភ្ជាប់ជាមួយបញ្ជីទូទាត់រួច (${currentRecon}) មិនអាចប្តូរទៅ ${body.reconciliationStatus} ដោយផ្ទាល់បានទេ។ សូមដោះស្រាយភាពខុសគ្នាជាមុនសិន។`,
              },
            });
          }
        }

        const [storeSettings, feeRule] = await Promise.all([
          getActiveStoreSettings(),
          resolveActiveFeeRuleForProvider(String(beforeRow.shipping_provider_id)),
        ]);

        let newlyLinkedSale: Record<string, unknown> | null = null;
        const requestedSaleId =
          body.saleId !== undefined ? (body.saleId?.trim() ? body.saleId.trim() : null) : undefined;

        if (requestedSaleId !== undefined && requestedSaleId !== null) {
          const [{ data: targetSale, error: targetSaleErr }, { data: dupSale, error: dupSaleErr }] =
            await Promise.all([
              adminClient
                .from('sales')
                .select(
                  'id, invoice_number, seller_id, status, delivery_status, outstanding_usd, fx_rate_snapshot, shipping_provider_id, courier_name',
                )
                .eq('id', requestedSaleId)
                .maybeSingle(),
              adminClient
                .from('courier_shipments')
                .select('id, awb_number')
                .eq('sale_id', requestedSaleId)
                .neq('review_status', 'REJECTED')
                .neq('id', id)
                .maybeSingle(),
            ]);

          if (targetSaleErr) throw mapPostgresError(targetSaleErr);
          if (!targetSale) {
            throw new AppError('NOT_FOUND', {
              messages: {
                en: 'Target sale invoice could not be found.',
                km: 'រកមិនឃើញវិក្កយបត្រលក់គោលដៅទេ។',
              },
            });
          }

          const isTargetOwner = Boolean(targetSale.seller_id && targetSale.seller_id === actorId);
          if (!isTargetOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only link courier waybills to your own sales invoices.',
                km: 'អ្នកអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់ដែលអ្នកបានបង្កើតប៉ុណ្ណោះ។',
              },
            });
          }

          assertSaleEligibleForWaybill(targetSale);
          if (dupSaleErr) throw mapPostgresError(dupSaleErr);
          if (dupSale) {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: 'This invoice already has an active courier waybill attached.',
                km: 'វិក្កយបត្រនេះមានប័ណ្ណដឹកជញ្ជូនភ្ជាប់រួចហើយ។',
              },
            });
          }
          newlyLinkedSale = targetSale as Record<string, unknown>;
        }

        const effectiveLinkedSale =
          requestedSaleId === null
            ? null
            : newlyLinkedSale ?? (linkedSale?.id ? linkedSale : null);

        const overrideReason = body.overrideCodAmountReason?.trim() || null;
        const isLinkingNewSale = Boolean(
          requestedSaleId && requestedSaleId !== beforeRow.sale_id,
        );

        let validatedCodAmountKhr: number | undefined =
          body.codAmountKhr !== undefined ? Math.round(body.codAmountKhr) : undefined;

        if (effectiveLinkedSale && String(effectiveLinkedSale.status ?? '') === 'COD') {
          if (body.codAmountKhr !== undefined) {
            const codResolution = resolveValidatedSaleCodAmountKhr({
              saleRow: effectiveLinkedSale,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: body.codAmountKhr,
              canManageAll,
              overrideReason,
            });
            validatedCodAmountKhr = codResolution.codAmountKhr;
          } else if (isLinkingNewSale) {
            const codResolution = resolveValidatedSaleCodAmountKhr({
              saleRow: effectiveLinkedSale,
              defaultFxRate: storeSettings.fxRateUsdToKhr,
              toleranceKhr: feeRule.toleranceKhr ?? 100,
              clientCodAmountKhr: undefined,
              canManageAll,
              overrideReason,
            });
            validatedCodAmountKhr = codResolution.codAmountKhr;
          }
        }

        const patchPayload: Record<string, unknown> = {};
        if (normalizedNextAwb !== undefined) {
          patchPayload.awb_number = normalizedNextAwb;
        }
        if (body.waybillSortingCode !== undefined) {
          patchPayload.waybill_sorting_code = body.waybillSortingCode?.trim() || null;
        }
        if (body.fbPageName !== undefined) {
          patchPayload.fb_page_name = body.fbPageName?.trim() || null;
        }
        if (body.shipDate !== undefined) patchPayload.ship_date = body.shipDate;
        if (body.hubCode !== undefined) patchPayload.hub_code = body.hubCode?.trim() || null;
        if (body.serviceCode !== undefined) {
          patchPayload.service_code = body.serviceCode?.trim() || null;
        }
        if (body.deliveryBranch !== undefined) {
          patchPayload.delivery_branch = body.deliveryBranch?.trim() || null;
        }
        if (body.branchPhone !== undefined) {
          patchPayload.branch_phone = body.branchPhone?.trim() || null;
        }
        if (body.recipientNameWaybill !== undefined) {
          patchPayload.recipient_name_waybill = body.recipientNameWaybill?.trim() || null;
        }
        if (body.recipientPhoneWaybill !== undefined) {
          patchPayload.recipient_phone_waybill = body.recipientPhoneWaybill?.trim() || null;
        }
        if (body.recipientAddressWaybill !== undefined) {
          patchPayload.recipient_address_waybill = body.recipientAddressWaybill?.trim() || null;
        }
        if (body.senderInfoWaybill !== undefined) {
          patchPayload.sender_info_waybill = body.senderInfoWaybill?.trim() || null;
        }
        if (body.shippingFeePaymentType !== undefined) {
          patchPayload.shipping_fee_payment_type = body.shippingFeePaymentType;
        }
        if (body.weightKg !== undefined) patchPayload.weight_kg = body.weightKg;
        if (body.deliveryFeeKhr !== undefined) {
          patchPayload.delivery_fee_khr = Math.round(body.deliveryFeeKhr);
        }
        if (validatedCodAmountKhr !== undefined) {
          patchPayload.cod_amount_khr = validatedCodAmountKhr;
        }
        if (body.codAmountUsd !== undefined) {
          patchPayload.cod_amount_usd = body.codAmountUsd;
        }
        if (body.courierFxRate !== undefined) patchPayload.courier_fx_rate = body.courierFxRate;
        if (body.actualCourierFeeKhr !== undefined) {
          patchPayload.actual_courier_fee_khr = body.actualCourierFeeKhr;
        }
        if (body.payoutDate !== undefined) {
          patchPayload.payout_date = body.payoutDate?.trim() || null;
        }
        if (body.reconciliationStatus !== undefined) {
          patchPayload.reconciliation_status = body.reconciliationStatus;
        }
        if (body.reviewStatus !== undefined) {
          patchPayload.review_status = body.reviewStatus;
        }
        if (body.notes !== undefined) {
          patchPayload.notes = body.notes?.trim() || null;
        }

        const { data: rpcResult, error: rpcErr } = await adminClient.rpc(
          'attach_courier_waybill_atomic',
          {
            p_shipment_id: id,
            p_shipping_provider_id: String(beforeRow.shipping_provider_id),
            p_sale_id: requestedSaleId === undefined ? null : requestedSaleId,
            p_update_sale_id: body.saleId !== undefined,
            p_awb_number: normalizedNextAwb ?? String(beforeRow.awb_number),
            p_payload: patchPayload,
            p_actor_user_id: actorId,
            p_can_manage_all: canManageAll,
            p_default_fx_rate: storeSettings.fxRateUsdToKhr,
            p_override_cod_reason: overrideReason,
            p_can_approve_review: canApproveReview,
            p_extraction_id: null,
          },
        );

        if (rpcErr) {
          throw mapAttachWaybillRpcError(rpcErr, String(beforeRow.awb_number));
        }

        const { data: updatedRow, error: fetchUpdatedErr } = await adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS)
          .eq('id', id)
          .single();

        if (fetchUpdatedErr || !updatedRow) {
          throw mapPostgresError(fetchUpdatedErr);
        }

        const rpcParsed = (rpcResult ?? {}) as {
          saleAutoTransitioned?: boolean;
          saleDeliveryStatus?: string | null;
        };
        const shipment = mapCourierShipmentRow(updatedRow as unknown as Record<string, unknown>);

        res.json({
          ok: true,
          shipment,
          saleAutoTransitioned: Boolean(rpcParsed.saleAutoTransitioned),
          saleDeliveryStatus:
            rpcParsed.saleDeliveryStatus ?? shipment.saleDeliveryStatus ?? null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
