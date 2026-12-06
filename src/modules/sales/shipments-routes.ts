import crypto from 'node:crypto';
import { Router, type NextFunction, type Response } from 'express';
import { AppError } from '@/src/lib/errors/app-error';
import { createRateLimiter, extractClientIp } from '@/src/lib/http/rate-limit';
import { assertOwnedOpenCashSession } from '@/src/lib/permissions/cash-session-guard';
import { canManageAllCodOrders } from '@/src/lib/permissions/rbac';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { round4, roundUsd } from '@/src/lib/utils/currency';
import {
  buildCourierTrackingWorkbookBuffer,
  classifyPayoutImportRows,
  type CandidateSaleInputRow,
  computeExpectedCourierFeeKhr,
  computeNetPayoutKhr,
  DEFAULT_JT_FEE_RULE,
  parseJtPayoutWorkbookBuffer,
  rankCandidateSalesForWaybill,
  type ShipmentMatchForReconciliation,
  validateWaybillTripleCheck,
  type CourierFeeRuleParams,
} from '@/src/lib/utils/courierShipments';
import {
  courierPayoutBatchesQuerySchema,
  courierReconcileBatchSchema,
  courierShipmentCreateSchema,
  courierShipmentsQuerySchema,
  courierShipmentUpdateSchema,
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
    payoutBatchId: row.payout_batch_id ? String(row.payout_batch_id) : null,
    varianceReason: row.variance_reason ? String(row.variance_reason) : null,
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
    .filter((row) => !linkedSaleIds.has(String(row.id)));

  return rankCandidateSalesForWaybill(criteria, candidateRows, 5);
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
        const providerId = await resolveProviderIdForExtract(
          adminClient,
          body.shippingProviderId?.trim() || undefined,
        );
        const feeRule = providerId
          ? await resolveActiveFeeRuleForProvider(providerId)
          : DEFAULT_JT_FEE_RULE;

        const expectedCourierFeeKhr = computeExpectedCourierFeeKhr(draft.codAmountKhr, feeRule);
        const netPayoutKhr = computeNetPayoutKhr(draft.codAmountKhr, expectedCourierFeeKhr);

        const actorId = req.auth!.profile.id;
        const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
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
          recordId: draft.awbNumber || 'extract-waybill',
          afterValue: {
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

  // --------------------------------------------------------------------------
  // 2. List & Filter Courier Shipments (Phase 1 Tracking Report)
  // --------------------------------------------------------------------------
  router.get(
    '/shipments',
    requireAuthAndPermission(['pos.access', 'cod.waybill.manage', 'reports.view']),
    async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      try {
        const filters = parseWithAppError(courierShipmentsQuerySchema, req.query);
        const adminClient = createServerAdminSupabaseClient();

        let dataQuery = adminClient
          .from('courier_shipments')
          .select(SHIPMENT_SELECT_FIELDS, { count: 'exact' });
        let summaryQuery = adminClient
          .from('courier_shipments')
          .select(
            'cod_amount_khr, delivery_fee_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, reconciliation_status',
          );

        if (filters.from) {
          dataQuery = dataQuery.gte('ship_date', filters.from);
          summaryQuery = summaryQuery.gte('ship_date', filters.from);
        }
        if (filters.to) {
          dataQuery = dataQuery.lte('ship_date', filters.to);
          summaryQuery = summaryQuery.lte('ship_date', filters.to);
        }
        if (filters.shippingProviderId) {
          dataQuery = dataQuery.eq('shipping_provider_id', filters.shippingProviderId);
          summaryQuery = summaryQuery.eq('shipping_provider_id', filters.shippingProviderId);
        }
        if (filters.paymentFilter === 'COD') {
          dataQuery = dataQuery.gt('cod_amount_khr', 0);
          summaryQuery = summaryQuery.gt('cod_amount_khr', 0);
        } else if (filters.paymentFilter === 'NON_COD') {
          dataQuery = dataQuery.eq('cod_amount_khr', 0);
          summaryQuery = summaryQuery.eq('cod_amount_khr', 0);
        }
        if (filters.reviewStatus === 'ALL') {
          dataQuery = dataQuery.neq('review_status', 'REJECTED');
          summaryQuery = summaryQuery.neq('review_status', 'REJECTED');
        } else {
          dataQuery = dataQuery.eq('review_status', filters.reviewStatus);
          summaryQuery = summaryQuery.eq('review_status', filters.reviewStatus);
        }
        if (filters.reconciliationStatus !== 'ALL') {
          dataQuery = dataQuery.eq('reconciliation_status', filters.reconciliationStatus);
          summaryQuery = summaryQuery.eq('reconciliation_status', filters.reconciliationStatus);
        }
        if (filters.search) {
          const term = sanitizeShipmentSearchTerm(filters.search);
          if (term) {
            const orExpr = `awb_number.ilike.%${term}%,waybill_sorting_code.ilike.%${term}%,fb_page_name.ilike.%${term}%,recipient_name_waybill.ilike.%${term}%,recipient_phone_waybill.ilike.%${term}%`;
            dataQuery = dataQuery.or(orExpr);
            summaryQuery = summaryQuery.or(orExpr);
          }
        }

        const offset = (filters.page - 1) * filters.pageSize;
        const [{ data, count, error }, { data: summaryRows, error: sumErr }] = await Promise.all([
          dataQuery
            .order('ship_date', { ascending: false })
            .order('created_at', { ascending: false })
            .range(offset, offset + filters.pageSize - 1),
          summaryQuery.limit(2000),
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
        const summary = {
          totalShipments: 0,
          codShipments: 0,
          nonCodShipments: 0,
          totalDeliveryFeeKhr: 0,
          totalCodKhr: 0,
          totalCourierFeeKhr: 0,
          totalNetPayoutKhr: 0,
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
        }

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

        let query = adminClient.from('courier_shipments').select(SHIPMENT_SELECT_FIELDS);
        if (filters.from) query = query.gte('ship_date', filters.from);
        if (filters.to) query = query.lte('ship_date', filters.to);
        if (filters.shippingProviderId) {
          query = query.eq('shipping_provider_id', filters.shippingProviderId);
        }
        if (filters.paymentFilter === 'COD') {
          query = query.gt('cod_amount_khr', 0);
        } else if (filters.paymentFilter === 'NON_COD') {
          query = query.eq('cod_amount_khr', 0);
        }
        if (filters.reviewStatus === 'ALL') {
          query = query.neq('review_status', 'REJECTED');
        } else {
          query = query.eq('review_status', filters.reviewStatus);
        }
        if (filters.reconciliationStatus !== 'ALL') {
          query = query.eq('reconciliation_status', filters.reconciliationStatus);
        }
        if (filters.search) {
          const term = sanitizeShipmentSearchTerm(filters.search);
          if (term) {
            query = query.or(
              `awb_number.ilike.%${term}%,waybill_sorting_code.ilike.%${term}%,fb_page_name.ilike.%${term}%,recipient_name_waybill.ilike.%${term}%,recipient_phone_waybill.ilike.%${term}%`,
            );
          }
        }

        const { data, error } = await query
          .order('ship_date', { ascending: true })
          .order('created_at', { ascending: true })
          .limit(5000);

        if (error) throw mapPostgresError(error);

        const rows = (data ?? []).map((row) =>
          mapCourierShipmentRow(row as unknown as Record<string, unknown>),
        );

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
              'id, shipping_provider_id, awb_number, sale_id, cod_amount_khr, expected_courier_fee_khr, reconciliation_status, sales(id, invoice_number, status, delivery_status)',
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
              reconciliationStatus: String(r.reconciliation_status ?? 'UNRECONCILED'),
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

        // Deduplicate shipment IDs in payload
        const shipmentIdSet = new Set<string>();
        for (const item of body.items) {
          if (shipmentIdSet.has(item.shipmentId)) {
            throw new AppError('VALIDATION_FAILED', {
              details: { items: ['Duplicate shipmentId found in payout batch payload.'] },
            });
          }
          shipmentIdSet.add(item.shipmentId);
        }

        // Check idempotent replay first
        const { data: existingBatch, error: existingBatchErr } = await adminClient
          .from('courier_payout_batches')
          .select(
            '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
          )
          .eq('idempotency_key', body.idempotencyKey)
          .maybeSingle();

        if (existingBatchErr) {
          if (isMissingPayoutBatchSchemaError(existingBatchErr)) {
            throw new AppError('CONFIG_MISSING', {
              messages: {
                en: 'Database migration 0022_courier_payout_batches_phase3.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0022_courier_payout_batches_phase3.sql នៅឡើយទេ។',
              },
            });
          }
          throw mapPostgresError(existingBatchErr);
        }

        if (existingBatch) {
          const mappedExisting = mapPayoutBatchRow(
            existingBatch as unknown as Record<string, unknown>,
          );
          res.json({
            ok: true,
            idempotentReplay: true,
            batch: mappedExisting,
            settledCount: mappedExisting.totalShipments,
            paymentIds: [],
          });
          return;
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
          });
        }

        const cashSessionId = body.cashSessionId?.trim() ? body.cashSessionId.trim() : null;
        await assertOwnedOpenCashSession({
          adminClient,
          cashSessionId,
          actorUserId: actorId,
          requireCashSession: Boolean(methodRow.affects_cash_session),
        });

        const shipmentIds = Array.from(shipmentIdSet);
        const [storeSettings, { data: fetchedShipments, error: shipFetchErr }] = await Promise.all([
          getActiveStoreSettings(),
          adminClient
            .from('courier_shipments')
            .select(
              'id, shipping_provider_id, awb_number, sale_id, cod_amount_khr, expected_courier_fee_khr, reconciliation_status, review_status, sales(id, invoice_number, seller_id, customer_id, status, delivery_status, outstanding_usd, total_usd, total_khr, fx_rate_snapshot)',
            )
            .in('id', shipmentIds),
        ]);

        if (shipFetchErr) throw mapPostgresError(shipFetchErr);

        const shipmentById = new Map<string, Record<string, unknown>>();
        for (const row of fetchedShipments ?? []) {
          shipmentById.set(String((row as { id: string }).id), row as Record<string, unknown>);
        }

        if (shipmentById.size !== shipmentIds.length) {
          throw new AppError('NOT_FOUND', {
            messages: {
              en: 'One or more selected courier shipments were not found.',
              km: 'រកមិនឃើញប័ណ្ណដឹកជញ្ជូនមួយ ឬច្រើនដែលបានជ្រើសរើសទេ។',
            },
          });
        }

        type LinkedSaleRow = {
          id: string;
          invoice_number: string;
          seller_id: string | null;
          customer_id: string | null;
          status: string;
          delivery_status: string | null;
          outstanding_usd: number;
        };

        type CustomerBucket = {
          customerId: string | null;
          totalUsd: number;
          allocations: Array<{ saleId: string; allocatedUsd: number; invoiceNumber: string }>;
        };

        const customerBuckets = new Map<string, CustomerBucket>();
        let totalCodKhr = 0;
        let totalCourierFeeKhr = 0;
        let totalNetPayoutKhr = 0;

        for (const item of body.items) {
          const row = shipmentById.get(item.shipmentId)!;
          if (row.review_status === 'REJECTED') {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: `Shipment ${String(row.awb_number)} is rejected and cannot be settled.`,
                km: `ប័ណ្ណដឹកជញ្ជូន ${String(row.awb_number)} ត្រូវបានបោះបង់ ហើយមិនអាចទូទាត់បានទេ។`,
              },
            });
          }
          if (row.reconciliation_status === 'SETTLED') {
            throw new AppError('CONFLICT_DUPLICATE', {
              messages: {
                en: `Shipment ${String(row.awb_number)} is already settled.`,
                km: `ប័ណ្ណដឹកជញ្ជូន ${String(row.awb_number)} ត្រូវបានទូទាត់រួចហើយ។`,
              },
            });
          }
          if (requestedProviderId && String(row.shipping_provider_id) !== providerId) {
            throw new AppError('VALIDATION_FAILED', {
              messages: {
                en: `Shipment ${String(row.awb_number)} belongs to a different shipping provider.`,
                km: `ប័ណ្ណដឹកជញ្ជូន ${String(row.awb_number)} ជារបស់ក្រុមហ៊ុនដឹកជញ្ជូនផ្សេង។`,
              },
            });
          }

          const linkedSale = row.sales as LinkedSaleRow | null | undefined;
          if (linkedSale?.id) {
            const isOwner = Boolean(linkedSale.seller_id && linkedSale.seller_id === actorId);
            if (!isOwner && !canManageAll) {
              throw new AppError('AUTH_FORBIDDEN', {
                messages: {
                  en: `You may only settle shipments linked to your own sales invoices (${linkedSale.invoice_number}).`,
                  km: `អ្នកអាចទូទាត់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់របស់អ្នកប៉ុណ្ណោះ (${linkedSale.invoice_number})។`,
                },
              });
            }

            if (linkedSale.status === 'VOIDED' || linkedSale.status === 'VOID_PENDING') {
              throw new AppError('SALE_ALREADY_VOIDED');
            }

            if (linkedSale.delivery_status === 'FAILED' || linkedSale.delivery_status === 'RETURNED') {
              throw new AppError('VALIDATION_FAILED', {
                messages: {
                  en: `COD invoice ${linkedSale.invoice_number} is marked ${linkedSale.delivery_status} and cannot be settled in a payout batch.`,
                  km: `វិក្កយបត្រ COD ${linkedSale.invoice_number} មានស្ថានភាព ${linkedSale.delivery_status} ហើយមិនអាចទូទាត់ក្នុងបញ្ជីផ្ទៀងផ្ទាត់បានទេ។`,
                },
              });
            }

            const outstandingUsd = round4(Number(linkedSale.outstanding_usd ?? 0));
            const eligibleForCustomerReceipt =
              outstandingUsd > 0.005 &&
              (Boolean(linkedSale.customer_id) || linkedSale.status === 'COD');

            if (eligibleForCustomerReceipt) {
              const custKey = linkedSale.customer_id ? String(linkedSale.customer_id) : 'walkin';
              const existingBucket = customerBuckets.get(custKey) ?? {
                customerId: linkedSale.customer_id ? String(linkedSale.customer_id) : null,
                totalUsd: 0,
                allocations: [],
              };
              existingBucket.totalUsd = round4(existingBucket.totalUsd + outstandingUsd);
              existingBucket.allocations.push({
                saleId: String(linkedSale.id),
                allocatedUsd: outstandingUsd,
                invoiceNumber: linkedSale.invoice_number,
              });
              customerBuckets.set(custKey, existingBucket);
            }
          }

          totalCodKhr += Math.round(item.reportedCodKhr);
          totalCourierFeeKhr += Math.round(item.reportedCourierFeeKhr);
          totalNetPayoutKhr += Math.round(item.reportedNetPaidKhr);
        }

        const effectiveFx =
          body.courierFxRate && body.courierFxRate > 0
            ? body.courierFxRate
            : storeSettings.fxRateUsdToKhr > 0
              ? storeSettings.fxRateUsdToKhr
              : 4100;

        // 1. Settle open COD invoices grouped by customer_id via create_unified_payment_atomic
        const paymentIds: string[] = [];
        let totalSettledUsd = 0;
        const currentYear = new Date().getUTCFullYear();

        for (const [custKey, bucket] of customerBuckets.entries()) {
          if (bucket.totalUsd <= 0.005 || bucket.allocations.length === 0) continue;

          const { data: docNumData, error: docNumErr } = await adminClient.rpc(
            'generate_next_document_number',
            {
              p_document_type: 'CUSTOMER_PAYMENT',
              p_year: currentYear,
            },
          );
          if (docNumErr || !docNumData) {
            throw mapPostgresError(docNumErr);
          }

          const paymentNumber = String(docNumData);
          const tenderCurrency =
            methodRow.supports_usd === false && methodRow.supports_khr ? 'KHR' : 'USD';
          const tenderOriginal =
            tenderCurrency === 'KHR' ? Math.round(bucket.totalUsd * effectiveFx) : bucket.totalUsd;

          const noteText =
            body.notes?.trim() ||
            `J&T COD payout settlement (${body.payoutDate}) — ${bucket.allocations
              .map((a) => a.invoiceNumber)
              .slice(0, 5)
              .join(', ')}`;

          const { data: paymentId, error: payErr } = await adminClient.rpc(
            'create_unified_payment_atomic',
            {
              p_payment_number: paymentNumber,
              p_idempotency_key: `${body.idempotencyKey}:cust:${custKey}`,
              p_payment_direction: 'INBOUND',
              p_payment_scope: 'CUSTOMER_RECEIPT',
              p_customer_id: bucket.customerId,
              p_supplier_id: null,
              p_cash_session_id: cashSessionId,
              p_payment_date: body.payoutDate,
              p_currency_code: tenderCurrency,
              p_fx_rate_snapshot: effectiveFx,
              p_notes: noteText,
              p_tenders: [
                {
                  paymentMethodId: methodRow.id,
                  currencyCode: tenderCurrency,
                  amountOriginal: tenderOriginal,
                  amountUsd: bucket.totalUsd,
                  referenceNo: body.sourceFilename?.trim() || '',
                  notes: noteText,
                },
              ],
              p_allocations: bucket.allocations.map((a) => ({
                saleId: a.saleId,
                allocatedUsd: a.allocatedUsd,
              })),
              p_actor_user_id: actorId,
            },
          );

          if (payErr) throw mapPostgresError(payErr);
          if (paymentId) paymentIds.push(String(paymentId));
          totalSettledUsd = roundUsd(totalSettledUsd + bucket.totalUsd);
        }

        // 2. Create immutable courier payout batch header
        const batchNumber = `CPB-${body.payoutDate.replace(/-/g, '')}-${crypto
          .randomUUID()
          .slice(0, 6)
          .toUpperCase()}`;

        const { data: batchRow, error: batchInsErr } = await adminClient
          .from('courier_payout_batches')
          .insert({
            batch_number: batchNumber,
            idempotency_key: body.idempotencyKey,
            shipping_provider_id: providerId,
            payout_date: body.payoutDate,
            payment_method_id: methodRow.id,
            cash_session_id: cashSessionId,
            courier_fx_rate: body.courierFxRate ?? null,
            source_filename: body.sourceFilename?.trim() || null,
            total_shipments: body.items.length,
            total_cod_khr: totalCodKhr,
            total_courier_fee_khr: totalCourierFeeKhr,
            total_net_payout_khr: totalNetPayoutKhr,
            total_settled_usd: roundUsd(totalSettledUsd),
            notes: body.notes?.trim() || null,
            settled_by: actorId,
            settled_at: new Date().toISOString(),
          })
          .select(
            '*, shipping_providers(id, code, name_en, name_km), payment_methods(id, code, name_en, name_km)',
          )
          .single();

        if (batchInsErr) {
          if (isMissingPayoutBatchSchemaError(batchInsErr)) {
            throw new AppError('CONFIG_MISSING', {
              messages: {
                en: 'Database migration 0022_courier_payout_batches_phase3.sql has not been applied yet.',
                km: 'មិនទាន់បានដំណើរការ SQL Migration 0022_courier_payout_batches_phase3.sql នៅឡើយទេ។',
              },
            });
          }
          throw mapPostgresError(batchInsErr);
        }

        const mappedBatch = mapPayoutBatchRow(batchRow as unknown as Record<string, unknown>);
        const nowIso = new Date().toISOString();

        // 3. Update each courier shipment with reconciled payout & variance metadata
        await Promise.all(
          body.items.map(async (item) => {
            const updateFields: Record<string, unknown> = {
              reconciliation_status: 'SETTLED',
              actual_courier_fee_khr: Math.round(item.reportedCourierFeeKhr),
              net_payout_khr: Math.round(item.reportedNetPaidKhr),
              payout_date: body.payoutDate,
              payout_batch_id: mappedBatch.id,
              reported_cod_khr: Math.round(item.reportedCodKhr),
              reported_net_paid_khr: Math.round(item.reportedNetPaidKhr),
              variance_reason:
                item.varianceReasons && item.varianceReasons.length > 0
                  ? item.varianceReasons.join(', ')
                  : null,
              updated_at: nowIso,
            };
            if (body.courierFxRate && body.courierFxRate > 0) {
              updateFields.courier_fx_rate = body.courierFxRate;
            }
            const { error: shipUpdErr } = await adminClient
              .from('courier_shipments')
              .update(updateFields)
              .eq('id', item.shipmentId);
            if (shipUpdErr) throw mapPostgresError(shipUpdErr);
          }),
        );

        // 4. Optional Shipping Expense Journal Entry (DR 6030 / CR payment method account)
        const feeUsd = roundUsd(totalCourierFeeKhr / effectiveFx);
        const creditAccountCode = String(methodRow.ledger_account_code || '1020');
        if (feeUsd >= 0.01) {
          const { data: ledgerRows } = await adminClient
            .from('ledger_accounts')
            .select('code')
            .in('code', ['6030', creditAccountCode])
            .eq('is_active', true);

          const activeCodes = new Set(
            (ledgerRows ?? []).map((r) => String((r as { code: string }).code)),
          );
          if (activeCodes.has('6030') && activeCodes.has(creditAccountCode)) {
            await adminClient.rpc('post_balanced_journal_entry', {
              p_source_type: 'SHIPPING_COST',
              p_dedupe_key: `COURIER_PAYOUT_FEE:${mappedBatch.id}`,
              p_entry_date: body.payoutDate,
              p_reference_number: mappedBatch.batchNumber,
              p_description: `Courier COD fee deduction (${mappedBatch.batchNumber})`,
              p_original_currency: 'KHR',
              p_fx_rate_snapshot: effectiveFx,
              p_lines: [
                {
                  accountCode: '6030',
                  debitUsd: feeUsd,
                  creditUsd: 0,
                  memo: `Courier fee (${totalCourierFeeKhr} KHR)`,
                },
                {
                  accountCode: creditAccountCode,
                  debitUsd: 0,
                  creditUsd: feeUsd,
                  memo: `Net settlement deduction (${mappedBatch.batchNumber})`,
                },
              ],
              p_actor_user_id: actorId,
              p_refs: {},
            });
          }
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
            totalCodKhr: mappedBatch.totalCodKhr,
            totalCourierFeeKhr: mappedBatch.totalCourierFeeKhr,
            totalNetPayoutKhr: mappedBatch.totalNetPayoutKhr,
            totalSettledUsd: mappedBatch.totalSettledUsd,
            paymentIds,
          },
          metadata: {
            event: 'COURIER_PAYOUT_BATCH_SETTLED',
            sourceFilename: body.sourceFilename?.trim() || null,
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        res.status(201).json({
          ok: true,
          batch: mappedBatch,
          settledCount: body.items.length,
          paymentIds,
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
        const saleId = body.saleId?.trim() ? body.saleId.trim() : null;

        const [providerRes, storeSettings, feeRule, dupAwbRes, saleRes, dupSaleRes] =
          await Promise.all([
            adminClient
              .from('shipping_providers')
              .select('id, code, name_en, name_km, is_active')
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
                    'id, invoice_number, seller_id, status, delivery_status, shipping_provider_id, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, fx_rate_snapshot',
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

          if (linkedSale.status === 'VOIDED') {
            throw new AppError('SALE_ALREADY_VOIDED');
          }

          const actorId = req.auth!.profile.id;
          const isOwner = Boolean(linkedSale.seller_id && linkedSale.seller_id === actorId);
          const canManageAll = canManageAllCodOrders(req.auth!.effectivePermissions);
          if (!isOwner && !canManageAll) {
            throw new AppError('AUTH_FORBIDDEN', {
              messages: {
                en: 'You may only attach courier waybills to your own sales invoices.',
                km: 'អ្នកអាចភ្ជាប់ប័ណ្ណដឹកជញ្ជូនបានតែវិក្កយបត្រលក់ដែលអ្នកបានបង្កើតប៉ុណ្ណោះ។',
              },
            });
          }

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
        const codAmountKhr = Math.round(body.codAmountKhr);
        const codAmountUsd =
          body.codAmountUsd !== undefined && body.codAmountUsd !== null
            ? round4(body.codAmountUsd)
            : codAmountKhr > 0 && effectiveFx > 0
              ? round4(codAmountKhr / effectiveFx)
              : 0;

        const expectedCourierFeeKhr = computeExpectedCourierFeeKhr(codAmountKhr, feeRule);
        const netPayoutKhr = computeNetPayoutKhr(codAmountKhr, expectedCourierFeeKhr);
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

        const resolvedReviewStatus: WaybillReviewStatus =
          body.reviewStatus ?? (saleId ? 'LINKED' : 'APPROVED');

        const baseInsertPayload: Record<string, unknown> = {
          shipping_provider_id: body.shippingProviderId,
          sale_id: saleId,
          awb_number: tripleCheck.normalizedAwb,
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
          expected_courier_fee_khr: expectedCourierFeeKhr,
          net_payout_khr: netPayoutKhr,
          payout_date: body.payoutDate?.trim() || null,
          source: body.source,
          barcode_top_awb: tripleCheck.normalizedTop,
          barcode_bottom_awb: tripleCheck.normalizedBottom,
          triple_check_passed: tripleCheck.tripleCheckPassed,
          review_status: resolvedReviewStatus,
          reconciliation_status: body.reconciliationStatus ?? 'UNRECONCILED',
          notes: body.notes?.trim() || null,
          reviewed_by: req.auth!.profile.id,
          reviewed_at: new Date().toISOString(),
          created_by: req.auth!.profile.id,
        };

        const aiInsertFields: Record<string, unknown> = {
          ai_confidence: body.aiConfidence ?? null,
          ai_raw_json: body.aiRawJson ?? null,
          waybill_image_file_id: body.waybillImageFileId?.trim() || null,
        };

        let { data: inserted, error: insErr } = await adminClient
          .from('courier_shipments')
          .insert({
            ...baseInsertPayload,
            ...aiInsertFields,
          })
          .select(SHIPMENT_SELECT_FIELDS)
          .single();

        if (insErr && isMissingPhase2AiColumnError(insErr)) {
          ({ data: inserted, error: insErr } = await adminClient
            .from('courier_shipments')
            .insert(baseInsertPayload)
            .select(SHIPMENT_SELECT_FIELDS)
            .single());
        }

        if (insErr) throw mapPostgresError(insErr);

        // Optionally fill missing courier metadata on linked sale without changing financial amounts
        if (linkedSale && !linkedSale.shipping_provider_id) {
          await adminClient
            .from('sales')
            .update({
              shipping_provider_id: body.shippingProviderId,
              courier_name: linkedSale.courier_name || providerRes.data.name_en,
              updated_at: new Date().toISOString(),
            })
            .eq('id', saleId);
        }

        const shipment = mapCourierShipmentRow(inserted as unknown as Record<string, unknown>);

        await writePhase3Audit({
          actorUserId: req.auth!.userId,
          action: 'CREATE',
          module: 'sales',
          recordId: shipment.id,
          afterValue: {
            awbNumber: shipment.awbNumber,
            saleId: shipment.saleId,
            invoiceNumber: shipment.invoiceNumber,
            shippingFeePaymentType: shipment.shippingFeePaymentType,
            deliveryFeeKhr: shipment.deliveryFeeKhr,
            codAmountKhr: shipment.codAmountKhr,
            expectedCourierFeeKhr: shipment.expectedCourierFeeKhr,
            netPayoutKhr: shipment.netPayoutKhr,
            tripleCheckPassed: shipment.tripleCheckPassed,
            source: shipment.source,
          },
          metadata: {
            event: 'WAYBILL_ATTACHED',
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        res.status(201).json({ ok: true, shipment });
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
        const id = requireUuid(req.params.id);
        const body = parseWithAppError(courierShipmentUpdateSchema, req.body);
        const adminClient = createServerAdminSupabaseClient();

        const { data: beforeRow, error: fetchErr } = await adminClient
          .from('courier_shipments')
          .select('*, sales(id, invoice_number, seller_id, status, delivery_status)')
          .eq('id', id)
          .maybeSingle();

        if (fetchErr) throw mapPostgresError(fetchErr);
        if (!beforeRow) throw new AppError('NOT_FOUND');

        const linkedSale = beforeRow.sales as
          | { id?: string; seller_id?: string | null; status?: string }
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

        const isSettled = beforeRow.reconciliation_status === 'SETTLED';
        const isFinancialFieldChange =
          body.saleId !== undefined ||
          body.codAmountKhr !== undefined ||
          body.deliveryFeeKhr !== undefined ||
          body.actualCourierFeeKhr !== undefined ||
          body.reviewStatus === 'REJECTED';

        if (isSettled && isFinancialFieldChange) {
          throw new AppError('VALIDATION_FAILED', {
            messages: {
              en: 'Settled shipments cannot modify COD, fee, linked invoice, or active review status.',
              km: 'ប័ណ្ណដឹកជញ្ជូនដែលបានទូទាត់រួច (SETTLED) មិនអាចកែប្រែចំនួនប្រាក់ COD វិក្កយបត្រ ឬបោះបង់បានទេ។',
            },
          });
        }

        let newlyLinkedSale: Record<string, unknown> | null = null;
        if (body.saleId !== undefined) {
          const requestedSaleId = body.saleId?.trim() ? body.saleId.trim() : null;
          if (requestedSaleId) {
            const [{ data: targetSale, error: targetSaleErr }, { data: dupSale, error: dupSaleErr }] =
              await Promise.all([
                adminClient
                  .from('sales')
                  .select(
                    'id, invoice_number, seller_id, status, delivery_status, shipping_provider_id, courier_name',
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
            if (targetSale.status === 'VOIDED') {
              throw new AppError('SALE_ALREADY_VOIDED');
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
        }

        const feeRule = await resolveActiveFeeRuleForProvider(String(beforeRow.shipping_provider_id));
        const nextCodKhr =
          body.codAmountKhr !== undefined
            ? Math.round(body.codAmountKhr)
            : Number(beforeRow.cod_amount_khr ?? 0);
        const nextExpectedFeeKhr = computeExpectedCourierFeeKhr(nextCodKhr, feeRule);
        const nextActualFeeKhr =
          body.actualCourierFeeKhr !== undefined
            ? body.actualCourierFeeKhr
            : beforeRow.actual_courier_fee_khr === null ||
                beforeRow.actual_courier_fee_khr === undefined
              ? null
              : Number(beforeRow.actual_courier_fee_khr);
        const effectiveFee = nextActualFeeKhr ?? nextExpectedFeeKhr;
        const nextNetPayoutKhr = computeNetPayoutKhr(nextCodKhr, effectiveFee);

        const nextFx =
          body.courierFxRate !== undefined
            ? body.courierFxRate
            : beforeRow.courier_fx_rate
              ? Number(beforeRow.courier_fx_rate)
              : Number(beforeRow.retailpro_fx_rate_snapshot ?? 4100);
        const nextCodUsd =
          body.codAmountUsd !== undefined
            ? body.codAmountUsd
            : body.codAmountKhr !== undefined
              ? nextCodKhr > 0 && nextFx && nextFx > 0
                ? round4(nextCodKhr / nextFx)
                : 0
              : undefined;

        const updatePayload: Record<string, unknown> = {
          expected_courier_fee_khr: nextExpectedFeeKhr,
          net_payout_khr: nextNetPayoutKhr,
          updated_at: new Date().toISOString(),
        };

        if (body.waybillSortingCode !== undefined) {
          updatePayload.waybill_sorting_code = body.waybillSortingCode?.trim() || null;
        }
        if (body.fbPageName !== undefined) {
          updatePayload.fb_page_name = body.fbPageName?.trim() || null;
        }
        if (body.shipDate !== undefined) updatePayload.ship_date = body.shipDate;
        if (body.hubCode !== undefined) updatePayload.hub_code = body.hubCode?.trim() || null;
        if (body.serviceCode !== undefined) {
          updatePayload.service_code = body.serviceCode?.trim() || null;
        }
        if (body.deliveryBranch !== undefined) {
          updatePayload.delivery_branch = body.deliveryBranch?.trim() || null;
        }
        if (body.branchPhone !== undefined) {
          updatePayload.branch_phone = body.branchPhone?.trim() || null;
        }
        if (body.recipientNameWaybill !== undefined) {
          updatePayload.recipient_name_waybill = body.recipientNameWaybill?.trim() || null;
        }
        if (body.recipientPhoneWaybill !== undefined) {
          updatePayload.recipient_phone_waybill = body.recipientPhoneWaybill?.trim() || null;
        }
        if (body.recipientAddressWaybill !== undefined) {
          updatePayload.recipient_address_waybill = body.recipientAddressWaybill?.trim() || null;
        }
        if (body.senderInfoWaybill !== undefined) {
          updatePayload.sender_info_waybill = body.senderInfoWaybill?.trim() || null;
        }
        if (body.shippingFeePaymentType !== undefined) {
          updatePayload.shipping_fee_payment_type = body.shippingFeePaymentType;
        }
        if (body.weightKg !== undefined) updatePayload.weight_kg = body.weightKg;
        if (body.deliveryFeeKhr !== undefined) {
          updatePayload.delivery_fee_khr = Math.round(body.deliveryFeeKhr);
        }
        if (body.codAmountKhr !== undefined) updatePayload.cod_amount_khr = nextCodKhr;
        if (nextCodUsd !== undefined) updatePayload.cod_amount_usd = nextCodUsd;
        if (body.courierFxRate !== undefined) updatePayload.courier_fx_rate = body.courierFxRate;
        if (body.actualCourierFeeKhr !== undefined) {
          updatePayload.actual_courier_fee_khr = body.actualCourierFeeKhr;
        }
        if (body.payoutDate !== undefined) {
          updatePayload.payout_date = body.payoutDate?.trim() || null;
        }
        if (body.reconciliationStatus !== undefined) {
          updatePayload.reconciliation_status = body.reconciliationStatus;
        }
        if (body.saleId !== undefined) {
          const nextSaleId = body.saleId?.trim() ? body.saleId.trim() : null;
          updatePayload.sale_id = nextSaleId;
          if (body.reviewStatus === undefined) {
            if (nextSaleId) {
              updatePayload.review_status = 'LINKED';
            } else if (beforeRow.review_status === 'LINKED') {
              updatePayload.review_status = 'APPROVED';
            }
            updatePayload.reviewed_by = actorId;
            updatePayload.reviewed_at = new Date().toISOString();
          }
        }
        if (body.reviewStatus !== undefined) {
          updatePayload.review_status = body.reviewStatus;
          updatePayload.reviewed_by = actorId;
          updatePayload.reviewed_at = new Date().toISOString();
        }
        if (body.notes !== undefined) {
          updatePayload.notes = body.notes?.trim() || null;
        }

        const { data: updatedRow, error: upErr } = await adminClient
          .from('courier_shipments')
          .update(updatePayload)
          .eq('id', id)
          .select(SHIPMENT_SELECT_FIELDS)
          .single();

        if (upErr) throw mapPostgresError(upErr);

        if (newlyLinkedSale && !newlyLinkedSale.shipping_provider_id) {
          const sp = (updatedRow as Record<string, unknown>).shipping_providers as
            | { name_en?: string }
            | null
            | undefined;
          await adminClient
            .from('sales')
            .update({
              shipping_provider_id: beforeRow.shipping_provider_id,
              courier_name: newlyLinkedSale.courier_name || sp?.name_en || null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', String(newlyLinkedSale.id));
        }

        const shipment = mapCourierShipmentRow(updatedRow as unknown as Record<string, unknown>);

        await writePhase3Audit({
          actorUserId: actorId,
          action: 'UPDATE',
          module: 'sales',
          recordId: id,
          beforeValue: {
            awbNumber: beforeRow.awb_number,
            fbPageName: beforeRow.fb_page_name,
            codAmountKhr: beforeRow.cod_amount_khr,
            deliveryFeeKhr: beforeRow.delivery_fee_khr,
            reconciliationStatus: beforeRow.reconciliation_status,
            reviewStatus: beforeRow.review_status,
            payoutDate: beforeRow.payout_date,
          },
          afterValue: {
            awbNumber: shipment.awbNumber,
            fbPageName: shipment.fbPageName,
            codAmountKhr: shipment.codAmountKhr,
            deliveryFeeKhr: shipment.deliveryFeeKhr,
            reconciliationStatus: shipment.reconciliationStatus,
            reviewStatus: shipment.reviewStatus,
            payoutDate: shipment.payoutDate,
          },
          metadata: {
            event:
              body.reviewStatus === 'REJECTED' ? 'WAYBILL_REJECTED' : 'WAYBILL_UPDATED',
            actorEmail: req.auth!.profile.email ?? req.auth!.profile.username,
          },
        });

        res.json({ ok: true, shipment });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
