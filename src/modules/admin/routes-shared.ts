import { fromUnits4, toUnits4 } from '@/src/lib/utils/currency';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import { mapPostgresError } from '@/src/modules/inventory/shared';

export function mapNotificationRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    recipientUserId: (row.recipient_user_id as string | null) ?? null,
    targetPermission: (row.target_permission as string | null) ?? null,
    notificationType: String(row.notification_type),
    priority: String(row.priority),
    groupKey: String(row.group_key),
    titleEn: String(row.title_en),
    titleKm: String(row.title_km),
    bodyEn: String(row.body_en),
    bodyKm: String(row.body_km),
    entityType: (row.entity_type as string | null) ?? null,
    entityId: (row.entity_id as string | null) ?? null,
    actionStatus: String(row.action_status ?? 'NONE'),
    actionedBy: (row.actioned_by as string | null) ?? null,
    actionedAt: (row.actioned_at as string | null) ?? null,
    emailRequested: Boolean(row.email_requested),
    deliveryStatus: String(row.delivery_status ?? 'IN_APP_ONLY'),
    retryCount: Number(row.retry_count ?? 0),
    lastError: (row.last_error as string | null) ?? null,
    isRead: Boolean(row.is_read),
    readAt: (row.read_at as string | null) ?? null,
    isArchived: Boolean(row.is_archived),
    createdAt: String(row.created_at),
  };
}

export function parseStaleVarianceDays(rawValue: unknown, fallback = 14): number {
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed) || parsed < 1) {
    return fallback;
  }
  return Math.min(365, Math.trunc(parsed));
}

export function parseDiagnosticPagination(
  pageRaw: unknown,
  pageSizeRaw: unknown,
): { page: number; pageSize: number; from: number; to: number } {
  const parsedPage = Number(pageRaw);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.trunc(parsedPage) : 1;

  const parsedSize = Number(pageSizeRaw);
  const pageSize =
    Number.isFinite(parsedSize) && parsedSize >= 1
      ? Math.min(200, Math.trunc(parsedSize))
      : 25;

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  return { page, pageSize, from, to };
}

export async function readConfiguredStaleVarianceDays(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
): Promise<number> {
  try {
    const { data, error } = await adminClient
      .from('system_settings')
      .select('courier_stale_variance_days')
      .eq('id', 1)
      .maybeSingle();
    if (error || !data) {
      return 14;
    }
    const raw = (data as { courier_stale_variance_days?: unknown }).courier_stale_variance_days;
    return parseStaleVarianceDays(raw, 14);
  } catch {
    return 14;
  }
}

function isCourierSchemaMissingError(error: {
  code?: string | null;
  message?: string | null;
}): boolean {
  const msg = error.message ?? '';
  return (
    error.code === '42P01' ||
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    error.code === 'PGRST205' ||
    msg.includes('courier_shipments') ||
    msg.includes('courier_payout_batches') ||
    msg.includes('payout_batch_id') ||
    msg.includes('variance_reason') ||
    msg.includes('shortage_amount_khr')
  );
}

export async function fetchCourierSettlementAnomalies(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  staleVarianceDaysInput = 14,
  options?: { page?: unknown; pageSize?: unknown },
) {
  const staleVarianceDays = parseStaleVarianceDays(staleVarianceDaysInput, 14);
  const staleVarianceCutoffAt = new Date(
    Date.now() - staleVarianceDays * 86_400_000,
  ).toISOString();
  const { page, pageSize, from, to } = parseDiagnosticPagination(
    options?.page,
    options?.pageSize,
  );

  // 1. Shipments with reconciliation_status = 'SETTLED' AND payout_batch_id IS NULL
  const { data, count, error } = await adminClient
    .from('courier_shipments')
    .select(
      'id, awb_number, shipping_provider_id, sale_id, cod_amount_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, payout_date, reconciliation_status, payout_batch_id, created_at, updated_at, sales(invoice_number, status, outstanding_usd)',
      { count: 'exact' },
    )
    .eq('reconciliation_status', 'SETTLED')
    .is('payout_batch_id', null)
    .order('updated_at', { ascending: false })
    .range(from, to);

  if (error) {
    if (isCourierSchemaMissingError(error)) {
      return {
        schemaReady: false,
        count: 0,
        rows: [] as Array<Record<string, unknown>>,
        staleVarianceDays,
        staleVarianceCutoffAt,
        staleVarianceCount: 0,
        staleVarianceRows: [] as Array<Record<string, unknown>>,
        batchPaymentMismatchCount: 0,
        batchPaymentMismatchRows: [] as Array<Record<string, unknown>>,
        settledCodOpenArCount: 0,
        settledCodOpenArRows: [] as Array<Record<string, unknown>>,
        totalAnomalies: 0,
        pagination: {
          page,
          pageSize,
          orphanedSettled: { totalCount: 0, totalPages: 1 },
          staleVariance: { totalCount: 0, totalPages: 1 },
          batchPaymentMismatch: { totalCount: 0, totalPages: 1 },
          settledCodOpenAr: { totalCount: 0, totalPages: 1 },
        },
      };
    }
    throw mapPostgresError(error);
  }

  // 2. Shipments in VARIANCE_FLAGGED / DISPUTED older than N days
  const {
    data: staleData,
    count: staleCount,
    error: staleError,
  } = await adminClient
    .from('courier_shipments')
    .select(
      'id, awb_number, shipping_provider_id, sale_id, cod_amount_khr, expected_courier_fee_khr, actual_courier_fee_khr, net_payout_khr, reported_cod_khr, reported_net_paid_khr, variance_reason, shortage_amount_khr, payout_date, reconciliation_status, payout_batch_id, created_at, updated_at, sales(invoice_number, status, outstanding_usd)',
      { count: 'exact' },
    )
    .in('reconciliation_status', ['VARIANCE_FLAGGED', 'DISPUTED'])
    .lt('updated_at', staleVarianceCutoffAt)
    .order('updated_at', { ascending: true })
    .range(from, to);

  if (staleError && !isCourierSchemaMissingError(staleError)) {
    throw mapPostgresError(staleError);
  }

  // 3. Payout batches whose total_settled_usd does not equal sum of their POSTED payments
  const batchRows: Array<Record<string, unknown>> = [];
  const seenBatchIds = new Set<string>();
  let batchSchemaMissing = false;
  const BATCH_CHUNK_SIZE = 1000;

  for (let chunkOffset = 0; chunkOffset < 5000; chunkOffset += BATCH_CHUNK_SIZE) {
    const { data: chunkData, error: batchError } = await adminClient
      .from('courier_payout_batches')
      .select(
        'id, batch_number, idempotency_key, shipping_provider_id, payout_date, source_filename, total_shipments, total_cod_khr, total_courier_fee_khr, total_net_payout_khr, total_settled_usd, payment_ids, settled_at, created_at, shipping_providers(code, name_en, name_km)',
      )
      .order('payout_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(chunkOffset, chunkOffset + BATCH_CHUNK_SIZE - 1);

    if (batchError) {
      if (isCourierSchemaMissingError(batchError)) {
        batchSchemaMissing = true;
        break;
      }
      throw mapPostgresError(batchError);
    }

    const chunk = (chunkData ?? []) as Array<Record<string, unknown>>;
    let newItemsInChunk = 0;
    for (const row of chunk) {
      const id = String(row.id ?? '');
      if (!id || seenBatchIds.has(id)) continue;
      seenBatchIds.add(id);
      batchRows.push(row);
      newItemsInChunk += 1;
    }

    if (chunk.length < BATCH_CHUNK_SIZE || newItemsInChunk === 0) {
      break;
    }
  }

  const allBatchMismatches: Array<Record<string, unknown>> = [];
  if (!batchSchemaMissing && batchRows.length > 0) {
    const paymentIdSet = new Set<string>();
    const legacyIdempotencyKeys: string[] = [];

    for (const batch of batchRows) {
      const rawPaymentIds = Array.isArray(batch.payment_ids)
        ? (batch.payment_ids as unknown[])
            .map((pid) => String(pid ?? '').trim())
            .filter(Boolean)
        : [];
      if (rawPaymentIds.length > 0) {
        for (const pid of rawPaymentIds) {
          paymentIdSet.add(pid);
        }
      } else if (typeof batch.idempotency_key === 'string' && batch.idempotency_key.trim()) {
        legacyIdempotencyKeys.push(batch.idempotency_key.trim());
      }
    }

    type PaymentLite = {
      id: string;
      idempotency_key: string | null;
      status: string;
      total_amount_usd: number;
    };
    const paymentsById = new Map<string, PaymentLite>();
    const paymentsByLegacyPrefix = new Map<string, PaymentLite[]>();

    const allPaymentIds = Array.from(paymentIdSet);
    const PAY_CHUNK = 200;
    for (let i = 0; i < allPaymentIds.length; i += PAY_CHUNK) {
      const slice = allPaymentIds.slice(i, i + PAY_CHUNK);
      const { data: payData, error: payErr } = await adminClient
        .from('payments')
        .select('id, idempotency_key, status, total_amount_usd')
        .in('id', slice);
      if (payErr) throw mapPostgresError(payErr);
      for (const rawPay of payData ?? []) {
        const p = rawPay as Record<string, unknown>;
        const payRow: PaymentLite = {
          id: String(p.id),
          idempotency_key: p.idempotency_key ? String(p.idempotency_key) : null,
          status: String(p.status ?? 'POSTED'),
          total_amount_usd: Number(p.total_amount_usd ?? 0),
        };
        paymentsById.set(payRow.id, payRow);
      }
    }

    if (legacyIdempotencyKeys.length > 0) {
      for (const keyPrefix of legacyIdempotencyKeys) {
        const { data: legPayData, error: legPayErr } = await adminClient
          .from('payments')
          .select('id, idempotency_key, status, total_amount_usd')
          .eq('payment_scope', 'CUSTOMER_RECEIPT')
          .like('idempotency_key', `${keyPrefix}:cust:%`);
        if (legPayErr) throw mapPostgresError(legPayErr);
        const list: PaymentLite[] = [];
        for (const rawPay of legPayData ?? []) {
          const p = rawPay as Record<string, unknown>;
          const payRow: PaymentLite = {
            id: String(p.id),
            idempotency_key: p.idempotency_key ? String(p.idempotency_key) : null,
            status: String(p.status ?? 'POSTED'),
            total_amount_usd: Number(p.total_amount_usd ?? 0),
          };
          paymentsById.set(payRow.id, payRow);
          list.push(payRow);
        }
        paymentsByLegacyPrefix.set(keyPrefix, list);
      }
    }

    for (const batch of batchRows) {
      const rawPaymentIds = Array.isArray(batch.payment_ids)
        ? Array.from(
            new Set(
              (batch.payment_ids as unknown[])
                .map((pid) => String(pid ?? '').trim())
                .filter(Boolean),
            ),
          )
        : [];
      const legacyKey =
        typeof batch.idempotency_key === 'string' ? batch.idempotency_key.trim() : '';

      const linkedPayments: PaymentLite[] =
        rawPaymentIds.length > 0
          ? rawPaymentIds
              .map((pid) => paymentsById.get(pid))
              .filter((p): p is PaymentLite => Boolean(p))
          : legacyKey
            ? (paymentsByLegacyPrefix.get(legacyKey) ?? [])
            : [];

      const postedPayments = linkedPayments.filter((p) => p.status === 'POSTED');
      let sumPaymentsUnits4 = 0;
      for (const p of postedPayments) {
        sumPaymentsUnits4 += toUnits4(Number(p.total_amount_usd ?? 0));
      }

      const batchSettledUnits4 = toUnits4(Number(batch.total_settled_usd ?? 0));
      const varianceUnits4 = batchSettledUnits4 - sumPaymentsUnits4;

      if (Math.abs(varianceUnits4) > 0) {
        const providerRel = batch.shipping_providers as
          | { code?: string; name_en?: string; name_km?: string }
          | Array<{ code?: string; name_en?: string; name_km?: string }>
          | null
          | undefined;
        const provider = Array.isArray(providerRel) ? providerRel[0] : providerRel;

        allBatchMismatches.push({
          batchId: String(batch.id),
          batchNumber: String(batch.batch_number ?? ''),
          shippingProviderId: String(batch.shipping_provider_id ?? ''),
          providerCode: provider?.code ? String(provider.code) : null,
          providerName: provider?.name_en ? String(provider.name_en) : null,
          payoutDate: batch.payout_date ? String(batch.payout_date).slice(0, 10) : null,
          sourceFilename: batch.source_filename ? String(batch.source_filename) : null,
          totalShipments: Number(batch.total_shipments ?? 0),
          totalNetPayoutKhr: Number(batch.total_net_payout_khr ?? 0),
          totalSettledUsd: fromUnits4(batchSettledUnits4),
          paymentsSumUsd: fromUnits4(sumPaymentsUnits4),
          varianceUsd: fromUnits4(varianceUnits4),
          expectedPaymentCount: rawPaymentIds.length,
          postedPaymentCount: postedPayments.length,
          paymentIds: rawPaymentIds,
          settledAt: String(batch.settled_at ?? batch.created_at ?? ''),
        });
      }
    }
  }

  // 4. COD sales with outstanding_usd > 0 whose linked shipment is SETTLED
  const {
    data: openArData,
    count: openArCount,
    error: openArError,
  } = await adminClient
    .from('courier_shipments')
    .select(
      'id, awb_number, shipping_provider_id, sale_id, cod_amount_khr, net_payout_khr, payout_date, reconciliation_status, payout_batch_id, created_at, updated_at, sales!inner(id, invoice_number, status, delivery_status, total_usd, paid_usd, outstanding_usd, written_off_usd)',
      { count: 'exact' },
    )
    .eq('reconciliation_status', 'SETTLED')
    .eq('sales.status', 'COD')
    .gt('sales.outstanding_usd', 0)
    .order('updated_at', { ascending: false })
    .range(from, to);

  if (openArError && !isCourierSchemaMissingError(openArError)) {
    throw mapPostgresError(openArError);
  }

  const rows = (data ?? []).map((raw) => {
    const r = raw as Record<string, unknown>;
    const saleRel = r.sales as
      | { invoice_number?: string; status?: string; outstanding_usd?: number }
      | Array<{ invoice_number?: string; status?: string; outstanding_usd?: number }>
      | null
      | undefined;
    const sale = Array.isArray(saleRel) ? saleRel[0] : saleRel;
    return {
      id: String(r.id),
      awbNumber: String(r.awb_number ?? ''),
      shippingProviderId: String(r.shipping_provider_id ?? ''),
      saleId: r.sale_id ? String(r.sale_id) : null,
      invoiceNumber: sale?.invoice_number ?? null,
      saleStatus: sale?.status ?? null,
      saleOutstandingUsd:
        sale?.outstanding_usd !== undefined && sale?.outstanding_usd !== null
          ? Number(sale.outstanding_usd)
          : null,
      codAmountKhr: Number(r.cod_amount_khr ?? 0),
      expectedCourierFeeKhr: Number(r.expected_courier_fee_khr ?? 0),
      actualCourierFeeKhr:
        r.actual_courier_fee_khr !== null && r.actual_courier_fee_khr !== undefined
          ? Number(r.actual_courier_fee_khr)
          : null,
      netPayoutKhr: Number(r.net_payout_khr ?? 0),
      payoutDate: r.payout_date ? String(r.payout_date).slice(0, 10) : null,
      reconciliationStatus: String(r.reconciliation_status ?? 'SETTLED'),
      payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
      createdAt: String(r.created_at ?? ''),
      updatedAt: String(r.updated_at ?? ''),
    };
  });

  const nowMs = Date.now();
  const staleVarianceRows = staleError
    ? []
    : (staleData ?? []).map((raw) => {
        const r = raw as Record<string, unknown>;
        const saleRel = r.sales as
          | { invoice_number?: string; status?: string; outstanding_usd?: number }
          | Array<{ invoice_number?: string; status?: string; outstanding_usd?: number }>
          | null
          | undefined;
        const sale = Array.isArray(saleRel) ? saleRel[0] : saleRel;
        const updatedAtStr = String(r.updated_at ?? r.created_at ?? '');
        const updatedAtMs = Date.parse(updatedAtStr);
        const ageDays = Number.isFinite(updatedAtMs)
          ? Math.max(0, Math.floor((nowMs - updatedAtMs) / 86_400_000))
          : 0;
        return {
          id: String(r.id),
          awbNumber: String(r.awb_number ?? ''),
          shippingProviderId: String(r.shipping_provider_id ?? ''),
          saleId: r.sale_id ? String(r.sale_id) : null,
          invoiceNumber: sale?.invoice_number ?? null,
          saleStatus: sale?.status ?? null,
          saleOutstandingUsd:
            sale?.outstanding_usd !== undefined && sale?.outstanding_usd !== null
              ? Number(sale.outstanding_usd)
              : null,
          codAmountKhr: Number(r.cod_amount_khr ?? 0),
          reportedCodKhr:
            r.reported_cod_khr !== null && r.reported_cod_khr !== undefined
              ? Number(r.reported_cod_khr)
              : null,
          reportedNetPaidKhr:
            r.reported_net_paid_khr !== null && r.reported_net_paid_khr !== undefined
              ? Number(r.reported_net_paid_khr)
              : null,
          shortageAmountKhr:
            r.shortage_amount_khr !== null && r.shortage_amount_khr !== undefined
              ? Number(r.shortage_amount_khr)
              : null,
          varianceReason: r.variance_reason ? String(r.variance_reason) : null,
          payoutDate: r.payout_date ? String(r.payout_date).slice(0, 10) : null,
          reconciliationStatus: String(r.reconciliation_status ?? 'VARIANCE_FLAGGED'),
          payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
          ageDays,
          createdAt: String(r.created_at ?? ''),
          updatedAt: updatedAtStr,
        };
      });

  const settledCodOpenArRows = openArError
    ? []
    : (openArData ?? []).map((raw) => {
        const r = raw as Record<string, unknown>;
        const saleRel = r.sales as
          | {
              id?: string;
              invoice_number?: string;
              status?: string;
              delivery_status?: string;
              total_usd?: number;
              paid_usd?: number;
              outstanding_usd?: number;
              written_off_usd?: number;
            }
          | Array<{
              id?: string;
              invoice_number?: string;
              status?: string;
              delivery_status?: string;
              total_usd?: number;
              paid_usd?: number;
              outstanding_usd?: number;
              written_off_usd?: number;
            }>
          | null
          | undefined;
        const sale = Array.isArray(saleRel) ? saleRel[0] : saleRel;
        return {
          shipmentId: String(r.id),
          awbNumber: String(r.awb_number ?? ''),
          shippingProviderId: String(r.shipping_provider_id ?? ''),
          saleId: String(sale?.id ?? r.sale_id ?? ''),
          invoiceNumber: sale?.invoice_number ?? null,
          saleStatus: sale?.status ?? 'COD',
          deliveryStatus: sale?.delivery_status ?? null,
          totalUsd: Number(sale?.total_usd ?? 0),
          paidUsd: Number(sale?.paid_usd ?? 0),
          outstandingUsd: Number(sale?.outstanding_usd ?? 0),
          writtenOffUsd: Number(sale?.written_off_usd ?? 0),
          codAmountKhr: Number(r.cod_amount_khr ?? 0),
          netPayoutKhr: Number(r.net_payout_khr ?? 0),
          reconciliationStatus: String(r.reconciliation_status ?? 'SETTLED'),
          payoutBatchId: r.payout_batch_id ? String(r.payout_batch_id) : null,
          payoutDate: r.payout_date ? String(r.payout_date).slice(0, 10) : null,
          updatedAt: String(r.updated_at ?? ''),
        };
      });

  const orphanedCount = count ?? rows.length;
  const resolvedStaleVarianceCount = staleError
    ? 0
    : (staleCount ?? staleVarianceRows.length);
  const batchPaymentMismatchCount = allBatchMismatches.length;
  const batchPaymentMismatchRows = allBatchMismatches.slice(from, from + pageSize);
  const settledCodOpenArCount = openArError
    ? 0
    : (openArCount ?? settledCodOpenArRows.length);

  return {
    schemaReady: true,
    count: orphanedCount,
    rows,
    staleVarianceDays,
    staleVarianceCutoffAt,
    staleVarianceCount: resolvedStaleVarianceCount,
    staleVarianceRows,
    batchPaymentMismatchCount,
    batchPaymentMismatchRows,
    settledCodOpenArCount,
    settledCodOpenArRows,
    totalAnomalies:
      orphanedCount +
      resolvedStaleVarianceCount +
      batchPaymentMismatchCount +
      settledCodOpenArCount,
    pagination: {
      page,
      pageSize,
      orphanedSettled: {
        totalCount: orphanedCount,
        totalPages: Math.max(1, Math.ceil(orphanedCount / pageSize)),
      },
      staleVariance: {
        totalCount: resolvedStaleVarianceCount,
        totalPages: Math.max(1, Math.ceil(resolvedStaleVarianceCount / pageSize)),
      },
      batchPaymentMismatch: {
        totalCount: batchPaymentMismatchCount,
        totalPages: Math.max(1, Math.ceil(batchPaymentMismatchCount / pageSize)),
      },
      settledCodOpenAr: {
        totalCount: settledCodOpenArCount,
        totalPages: Math.max(1, Math.ceil(settledCodOpenArCount / pageSize)),
      },
    },
  };
}
