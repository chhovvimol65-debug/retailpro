import { AppError } from '@/src/lib/errors/app-error';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { deriveCourierDisplayStatus } from '@/src/lib/utils/courierDisplayStatus';
import {
  type CandidateSaleInputRow,
  type CourierFeeRuleParams,
  DEFAULT_JT_FEE_RULE,
  rankCandidateSalesForWaybill,
} from '@/src/lib/utils/courierShipments';
import { mapPostgresError } from '@/src/modules/inventory/shared';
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

export const SHIPMENT_SELECT_FIELDS_BASE =
  '*, shipping_providers(id, code, name_en, name_km), sales(id, invoice_number, status, delivery_status, amount_collected_at, paid_usd, outstanding_usd, total_usd, fx_rate_snapshot, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, written_off_at, written_off_usd)';

export const SHIPMENT_SELECT_FIELDS =
  '*, shipping_providers(id, code, name_en, name_km), sales(id, invoice_number, status, delivery_status, amount_collected_at, paid_usd, outstanding_usd, total_usd, fx_rate_snapshot, courier_name, customer_name_snapshot, customer_phone_snapshot, customer_address_snapshot, recipient_fb_name_snapshot, written_off_at, written_off_usd)';

export function sanitizeShipmentSearchTerm(raw: string): string {
  return raw
    .trim()
    .replace(/[,()*\\]/g, ' ')
    .replace(/[%_]/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 80)
    .trim();
}

export function mapFeeRuleRow(row: Record<string, unknown>): CourierFeeRuleRecord {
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

export function mapCourierShipmentRow(
  row: Record<string, unknown>,
  receiverNames?: ReadonlyMap<string, string>,
): CourierShipmentRecord {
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
        paid_usd?: number | string | null;
        outstanding_usd?: number | string | null;
        total_usd?: number | string | null;
        fx_rate_snapshot?: number | string | null;
        courier_name?: string | null;
        customer_name_snapshot?: string | null;
        customer_phone_snapshot?: string | null;
        customer_address_snapshot?: string | null;
        recipient_fb_name_snapshot?: string | null;
        written_off_at?: string | null;
        written_off_usd?: number | string | null;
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
    salePaidUsd:
      sale?.paid_usd === null || sale?.paid_usd === undefined ? null : Number(sale.paid_usd),
    saleOutstandingUsd:
      sale?.outstanding_usd === null || sale?.outstanding_usd === undefined
        ? null
        : Number(sale.outstanding_usd),
    saleTotalUsd:
      sale?.total_usd === null || sale?.total_usd === undefined ? null : Number(sale.total_usd),
    saleFxRateSnapshot:
      sale?.fx_rate_snapshot === null || sale?.fx_rate_snapshot === undefined
        ? null
        : Number(sale.fx_rate_snapshot),
    saleCourierName: sale?.courier_name ?? null,
    saleCustomerName: sale?.customer_name_snapshot ?? null,
    saleCustomerPhone: sale?.customer_phone_snapshot ?? null,
    saleCustomerAddress: sale?.customer_address_snapshot ?? null,
    saleRecipientFbName: sale?.recipient_fb_name_snapshot ?? null,
    saleWrittenOffAt: sale?.written_off_at ?? null,
    saleWrittenOffUsd:
      sale?.written_off_usd === null || sale?.written_off_usd === undefined
        ? null
        : Number(sale.written_off_usd),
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
    recipientFbName: row.recipient_fb_name ? String(row.recipient_fb_name) : null,
    senderInfoWaybill: row.sender_info_waybill ? String(row.sender_info_waybill) : null,
    senderPhoneWaybill: row.sender_phone_waybill ? String(row.sender_phone_waybill) : null,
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
    receivedAt: row.received_at ? String(row.received_at) : null,
    receivedBy: row.received_by ? String(row.received_by) : null,
    receivedByName:
      row.received_by && typeof row.received_by === 'string'
        ? receiverNames?.get(row.received_by) ?? null
        : null,
    receivedNote: row.received_note ? String(row.received_note) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
  };
}

export async function resolveShipmentReceiverNames(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  rows: Array<Record<string, unknown>>,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const ids = Array.from(
    new Set(
      rows
        .map((r) => (typeof r.received_by === 'string' ? r.received_by.trim() : ''))
        .filter((id) => id.length > 0),
    ),
  );
  if (ids.length === 0) return map;
  try {
    const { data, error } = await adminClient
      .from('user_profiles')
      .select('id, full_name_en, full_name_km, username')
      .in('id', ids);
    if (!error && Array.isArray(data)) {
      for (const u of data) {
        const uid = typeof u.id === 'string' ? u.id : '';
        if (!uid) continue;
        const display =
          (typeof u.full_name_en === 'string' && u.full_name_en.trim()) ||
          (typeof u.full_name_km === 'string' && u.full_name_km.trim()) ||
          (typeof u.username === 'string' && u.username.trim()) ||
          uid;
        map.set(uid, display);
      }
    }
  } catch {
    // Non-fatal enrichment lookup
  }
  return map;
}

export function isMissingReceivedAuditColumnError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    (error.code === '42703' || error.code === 'PGRST204') &&
    (msg.includes('received_at') || msg.includes('received_by') || msg.includes('received_note'))
  );
}

export async function resolveActiveFeeRuleForProvider(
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

export function isMissingCourierSchemaError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === '42P01' ||
    error.code === 'PGRST205' ||
    Boolean(error.message?.includes('courier_shipments')) ||
    Boolean(error.message?.includes('courier_fee_rules'))
  );
}

export function isMissingPayoutBatchSchemaError(error: { code?: string; message?: string } | null): boolean {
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

export function isMissingPayoutFileHashColumnError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    msg.includes('source_file_sha256') ||
    msg.includes('payout_batch_max_rows')
  );
}

export function isMissingAutoSettleToleranceColumnError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    msg.includes('auto_settled_within_tolerance') ||
    msg.includes('payout_auto_settle_within_tolerance')
  );
}

export function isMissingSenderPhoneColumnError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    (error.code === '42703' || error.code === 'PGRST204') &&
    msg.includes('sender_phone_waybill')
  );
}

export function isMissingRecipientFbColumnError(
  error: { code?: string; message?: string } | null,
): boolean {
  if (!error) return false;
  const msg = error.message ?? '';
  return (
    (error.code === '42703' || error.code === 'PGRST204') &&
    (msg.includes('recipient_fb_name') || msg.includes('recipient_fb_name_snapshot'))
  );
}

export function mapPayoutBatchRow(row: Record<string, unknown>): CourierPayoutBatchRecord {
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
    sourceFileSha256: row.source_file_sha256 ? String(row.source_file_sha256) : null,
    autoSettledWithinTolerance: Boolean(row.auto_settled_within_tolerance),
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

export interface ResolvedExtractProvider {
  id: string;
  code: string;
  name_en: string;
  name_km: string;
  awb_pattern: string | null;
}

export async function resolveProviderForExtract(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  requestedProviderId?: string,
  requestedProviderCode?: string,
): Promise<ResolvedExtractProvider | null> {
  if (requestedProviderId) {
    const { data } = await adminClient
      .from('shipping_providers')
      .select('id, code, name_en, name_km, awb_pattern')
      .eq('id', requestedProviderId)
      .eq('is_active', true)
      .maybeSingle();
    if (data?.id) {
      return {
        id: String(data.id),
        code: String(data.code ?? 'JTE').toUpperCase(),
        name_en: String(data.name_en ?? ''),
        name_km: String(data.name_km ?? ''),
        awb_pattern: data.awb_pattern ? String(data.awb_pattern) : null,
      };
    }
  }
  if (requestedProviderCode) {
    const normalizedCode = requestedProviderCode.trim().toUpperCase();
    if (normalizedCode) {
      const { data } = await adminClient
        .from('shipping_providers')
        .select('id, code, name_en, name_km, awb_pattern')
        .eq('code', normalizedCode)
        .eq('is_active', true)
        .maybeSingle();
      if (data?.id) {
        return {
          id: String(data.id),
          code: String(data.code ?? normalizedCode).toUpperCase(),
          name_en: String(data.name_en ?? ''),
          name_km: String(data.name_km ?? ''),
          awb_pattern: data.awb_pattern ? String(data.awb_pattern) : null,
        };
      }
    }
  }
  const { data: jte } = await adminClient
    .from('shipping_providers')
    .select('id, code, name_en, name_km, awb_pattern')
    .eq('code', 'JTE')
    .eq('is_active', true)
    .maybeSingle();
  if (jte?.id) {
    return {
      id: String(jte.id),
      code: String(jte.code ?? 'JTE').toUpperCase(),
      name_en: String(jte.name_en ?? ''),
      name_km: String(jte.name_km ?? ''),
      awb_pattern: jte.awb_pattern ? String(jte.awb_pattern) : null,
    };
  }

  const { data: anyProvider } = await adminClient
    .from('shipping_providers')
    .select('id, code, name_en, name_km, awb_pattern')
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  return anyProvider?.id
    ? {
        id: String(anyProvider.id),
        code: String(anyProvider.code ?? '').toUpperCase(),
        name_en: String(anyProvider.name_en ?? ''),
        name_km: String(anyProvider.name_km ?? ''),
        awb_pattern: anyProvider.awb_pattern ? String(anyProvider.awb_pattern) : null,
      }
    : null;
}

export async function resolveProviderIdForExtract(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  requestedProviderId?: string,
  requestedProviderCode?: string,
): Promise<string | null> {
  const provider = await resolveProviderForExtract(
    adminClient,
    requestedProviderId,
    requestedProviderCode,
  );
  return provider?.id ?? null;
}

export async function findCandidateSalesForWaybill(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  actorProfileId: string,
  canManageAll: boolean,
  criteria: {
    search?: string | null;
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

  const searchTerm = criteria.search?.trim().toLowerCase() ?? '';
  const searchDigits = searchTerm.replace(/\D+/g, '');

  const candidateRows = ((salesRows ?? []) as unknown as Array<CandidateSaleInputRow & { seller_id?: string | null }>)
    .filter((row) => {
      if (
        linkedSaleIds.has(String(row.id)) ||
        row.status !== 'COD' ||
        row.delivery_status === 'FAILED' ||
        row.delivery_status === 'RETURNED'
      ) {
        return false;
      }
      if (!searchTerm) return true;
      const inv = String(row.invoice_number ?? '').toLowerCase();
      const cname = String(row.customer_name_snapshot ?? '').toLowerCase();
      const cphone = String(row.customer_phone_snapshot ?? '').toLowerCase();
      const cphoneDigits = cphone.replace(/\D+/g, '');
      return (
        inv.includes(searchTerm) ||
        cname.includes(searchTerm) ||
        cphone.includes(searchTerm) ||
        (searchDigits.length >= 3 && cphoneDigits.includes(searchDigits))
      );
    });

  return rankCandidateSalesForWaybill(criteria, candidateRows, searchTerm ? 15 : 5);
}

export function assertSaleEligibleForWaybill(saleRow: {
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

export async function assertValidWaybillImageFileId(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  params: {
    fileId: string;
    actorId: string;
    canManageAll: boolean;
    currentShipmentId?: string | null;
  },
): Promise<void> {
  const { fileId, actorId, canManageAll, currentShipmentId } = params;
  const { data: fileRow, error: fileErr } = await adminClient
    .from('file_metadata')
    .select('id, entity_type, uploaded_by, deleted_at')
    .eq('id', fileId)
    .maybeSingle();

  if (fileErr) throw mapPostgresError(fileErr);
  if (!fileRow) {
    throw new AppError('VALIDATION_FAILED', {
      details: { waybillImageFileId: ['Waybill image file could not be found.'] },
      messages: {
        en: 'The selected waybill image file could not be found.',
        km: 'រកមិនឃើញឯកសាររូបភាពប័ណ្ណដឹកជញ្ជូនដែលបានជ្រើសរើសទេ។',
      },
    });
  }

  if (fileRow.deleted_at) {
    throw new AppError('VALIDATION_FAILED', {
      details: { waybillImageFileId: ['Waybill image file has been deleted.'] },
      messages: {
        en: 'The selected waybill image file has already been deleted.',
        km: 'ឯកសាររូបភាពប័ណ្ណដឹកជញ្ជូនដែលបានជ្រើសត្រូវបានលុបចោលរួចហើយ។',
      },
    });
  }

  if (String(fileRow.entity_type ?? '') !== 'COURIER_WAYBILL') {
    throw new AppError('VALIDATION_FAILED', {
      details: { waybillImageFileId: ['Attached file must belong to COURIER_WAYBILL entity_type.'] },
      messages: {
        en: 'Attached file is not a courier waybill photo (COURIER_WAYBILL).',
        km: 'ឯកសារដែលភ្ជាប់មិនមែនជារូបភាពប័ណ្ណដឹកជញ្ជូន (COURIER_WAYBILL) ទេ។',
      },
    });
  }

  if (!canManageAll && String(fileRow.uploaded_by ?? '') !== actorId) {
    throw new AppError('AUTH_FORBIDDEN', {
      messages: {
        en: 'You may only attach waybill photos that you uploaded.',
        km: 'អ្នកអាចភ្ជាប់បានតែរូបភាពប័ណ្ណដឹកជញ្ជូនដែលអ្នកបានផ្ទុកឡើងប៉ុណ្ណោះ។',
      },
    });
  }

  let dupQuery = adminClient
    .from('courier_shipments')
    .select('id')
    .eq('waybill_image_file_id', fileId);

  if (currentShipmentId) {
    dupQuery = dupQuery.neq('id', currentShipmentId);
  }

  const { data: dupShipment, error: dupErr } = await dupQuery.limit(1).maybeSingle();
  if (dupErr && !isMissingCourierSchemaError(dupErr)) {
    throw mapPostgresError(dupErr);
  }
  if (dupShipment) {
    throw new AppError('CONFLICT_DUPLICATE', {
      details: {
        waybillImageFileId: ['This waybill image file is already attached to another shipment.'],
      },
      messages: {
        en: 'This waybill photo is already linked to another courier shipment.',
        km: 'រូបភាពប័ណ្ណដឹកជញ្ជូននេះត្រូវបានភ្ជាប់ជាមួយការដឹកជញ្ជូនផ្សេងរួចហើយ។',
      },
    });
  }
}

export function resolveValidatedSaleCodAmountKhr(params: {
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

export function mapAttachWaybillRpcError(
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
    const isFileDup = msg.toLowerCase().includes('waybill image file');
    const isSaleDup =
      msg.toLowerCase().includes('invoice') ||
      msg.includes('idx_courier_shipments_sale_active');
    return new AppError('CONFLICT_DUPLICATE', {
      cause: rpcErr,
      messages: isFileDup
        ? {
            en: 'This waybill photo is already linked to another courier shipment.',
            km: 'រូបភាពប័ណ្ណដឹកជញ្ជូននេះត្រូវបានភ្ជាប់ជាមួយការដឹកជញ្ជូនផ្សេងរួចហើយ។',
          }
        : isSaleDup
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
    const isWaybillImageOwner = msg.toLowerCase().includes('waybill images you uploaded');
    return new AppError('AUTH_FORBIDDEN', {
      cause: rpcErr,
      messages: isWaybillImageOwner
        ? {
            en: 'You may only attach waybill photos that you uploaded.',
            km: 'អ្នកអាចភ្ជាប់បានតែរូបភាពប័ណ្ណដឹកជញ្ជូនដែលអ្នកបានផ្ទុកឡើងប៉ុណ្ណោះ។',
          }
        : isCodOverride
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
    const isMissingLinkedSale = cleanEn?.toLowerCase().includes('linked cod invoice is required');
    const isUnlinkBlocked = cleanEn?.toLowerCase().includes('cannot be unlinked');
    return new AppError('VALIDATION_FAILED', {
      cause: rpcErr,
      messages: {
        en: cleanEn ?? 'Courier waybill validation failed.',
        km: isMissingLinkedSale
          ? 'ត្រូវតែជ្រើសរើសវិក្កយបត្រ COD ដើម្បីភ្ជាប់ជាមួយប័ណ្ណដឹកជញ្ជូនជានិច្ច។'
          : isUnlinkBlocked
            ? 'ប័ណ្ណដឹកជញ្ជូនត្រូវតែភ្ជាប់ជាមួយវិក្កយបត្រ COD ជានិច្ច ហើយមិនអាចផ្តាច់ចេញបានទេ។'
            : isOverrideReason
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

export function createFilteredShipmentsQuery(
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
  options?: {
    countExact?: boolean;
    includeSenderPhoneSearch?: boolean;
    includeRecipientFbSearch?: boolean;
  },
) {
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
    filters.displayStatus === 'FAILED_RETURNED' ||
    filters.displayStatus === 'RECEIVED'
  ) {
    q = q
      .neq('reconciliation_status', 'SETTLED')
      .in('review_status', ['APPROVED', 'LINKED']);
  }
  if (filters.search) {
    const term = sanitizeShipmentSearchTerm(filters.search);
    if (term) {
      const searchFields = [
        `awb_number.ilike.%${term}%`,
        `waybill_sorting_code.ilike.%${term}%`,
        `fb_page_name.ilike.%${term}%`,
        `recipient_name_waybill.ilike.%${term}%`,
        `recipient_phone_waybill.ilike.%${term}%`,
      ];
      if (options?.includeSenderPhoneSearch !== false) {
        searchFields.push(`sender_phone_waybill.ilike.%${term}%`);
      }
      if (options?.includeRecipientFbSearch !== false) {
        searchFields.push(`recipient_fb_name.ilike.%${term}%`);
      }
      q = q.or(searchFields.join(','));
    }
  }
  return q;
}

export function matchesDerivedDisplayStatus(
  row: Record<string, unknown>,
  targetDisplayStatus: string,
): boolean {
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
    receivedAt: row.received_at ? String(row.received_at) : null,
  });
  return derived.status === targetDisplayStatus;
}
