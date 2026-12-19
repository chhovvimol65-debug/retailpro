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

export async function fetchCogsBackfillDiagnostic(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  options?: { page?: unknown; pageSize?: unknown },
) {
  const { page, pageSize, from, to } = parseDiagnosticPagination(
    options?.page,
    options?.pageSize,
  );

  // Fetch all zero-cost sale_items joined with sale & variant details (read-only)
  const zeroSaleItems: Array<Record<string, unknown>> = [];
  const CHUNK_SIZE = 1000;
  for (let offset = 0; offset < 20000; offset += CHUNK_SIZE) {
    const { data, error } = await adminClient
      .from('sale_items')
      .select(
        'id, sale_id, variant_id, location_id, sku_snapshot, product_name_en_snapshot, quantity_pcs, cost_wac_usd_snapshot, sales!inner(id, invoice_number, status, created_at), product_variants!inner(id, sku, current_wac_usd)',
      )
      .eq('cost_wac_usd_snapshot', 0)
      .order('id', { ascending: true })
      .range(offset, offset + CHUNK_SIZE - 1);

    if (error) throw mapPostgresError(error);
    const batch = (data ?? []) as Array<Record<string, unknown>>;
    zeroSaleItems.push(...batch);
    if (batch.length < CHUNK_SIZE) break;
  }

  const eligibleZeroItems = zeroSaleItems.filter((row) => {
    const saleRel = row.sales as
      | { status?: string }
      | Array<{ status?: string }>
      | null
      | undefined;
    const sale = Array.isArray(saleRel) ? saleRel[0] : saleRel;
    return String(sale?.status ?? '') !== 'VOIDED';
  });

  if (eligibleZeroItems.length === 0) {
    return {
      readOnly: true,
      summary: {
        totalZeroCostItems: 0,
        backfillableItemsCount: 0,
        unresolvedZeroCostItemsCount: 0,
        affectedSalesCount: 0,
        totalBackfilledCogsUsd: 0,
        postedLedgerCogsForAffectedSalesUsd: 0,
        netUnpostedLedgerGapUsd: 0,
        mixedItemRiskSalesCount: 0,
        closedPeriodRiskSalesCount: 0,
        divergencePossible: false,
      },
      rows: [] as Array<Record<string, unknown>>,
      pagination: {
        page,
        pageSize,
        totalCount: 0,
        totalPages: 1,
      },
      notes: {
        en: 'No non-voided zero-cost sale items found.',
        km: 'មិនមានធាតុលក់ដែលមានថ្លៃដើមស្មើ ០ (មិនមែនវិក្កយបត្រលុបចោល) ត្រូវបានរកឃើញទេ។',
      },
    };
  }

  const variantIds = Array.from(
    new Set(eligibleZeroItems.map((r) => String(r.variant_id ?? '')).filter(Boolean)),
  );
  const saleIds = Array.from(
    new Set(eligibleZeroItems.map((r) => String(r.sale_id ?? '')).filter(Boolean)),
  );

  // Batch helper for .in() queries
  async function fetchChunks<T>(
    ids: string[],
    runner: (slice: string[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += 200) {
      const slice = ids.slice(i, i + 200);
      if (slice.length === 0) continue;
      const { data, error } = await runner(slice);
      if (error) throw mapPostgresError(error as Parameters<typeof mapPostgresError>[0]);
      if (data) out.push(...data);
    }
    return out;
  }

  const [wacHistRows, inboundMovRows, invBalRows, journalEntriesRows, closedPeriodsRes] =
    await Promise.all([
      fetchChunks<Record<string, unknown>>(variantIds, (ids) =>
        adminClient
          .from('variant_wac_history')
          .select('variant_id, wac_after_usd, created_at')
          .in('variant_id', ids)
          .gt('wac_after_usd', 0)
          .order('created_at', { ascending: false }),
      ),
      fetchChunks<Record<string, unknown>>(variantIds, (ids) =>
        adminClient
          .from('stock_movements')
          .select('variant_id, movement_type, stock_condition, unit_cost_usd_snapshot, created_at')
          .in('variant_id', ids)
          .eq('stock_condition', 'AVAILABLE')
          .in('movement_type', [
            'OPENING_STOCK',
            'PURCHASE_IN',
            'ADJUSTMENT_IN',
            'COUNT_SURPLUS',
            'REPAIR_RECOVER_IN',
            'LOST_RECOVER_IN',
          ])
          .gt('unit_cost_usd_snapshot', 0)
          .order('created_at', { ascending: false }),
      ),
      fetchChunks<Record<string, unknown>>(variantIds, (ids) =>
        adminClient
          .from('inventory_balances')
          .select('variant_id, location_id, quantity_pcs, wac_usd_snapshot, updated_at')
          .in('variant_id', ids)
          .eq('stock_condition', 'AVAILABLE')
          .gt('wac_usd_snapshot', 0)
          .order('quantity_pcs', { ascending: false }),
      ),
      fetchChunks<Record<string, unknown>>(
        saleIds.flatMap((id) => [`SALE:${id}`, `SALE_COGS_BACKFILL:${id}`]),
        (keys) =>
          adminClient
            .from('journal_entries')
            .select('id, dedupe_key, entry_date, reference_number')
            .in('dedupe_key', keys),
      ),
      adminClient
        .from('financial_periods')
        .select('id, start_date, end_date, status')
        .eq('status', 'CLOSED'),
    ]);

  if (closedPeriodsRes.error) {
    throw mapPostgresError(closedPeriodsRes.error);
  }
  const closedPeriods = (closedPeriodsRes.data ?? []) as Array<{
    start_date: string;
    end_date: string;
  }>;

  const jeIds = journalEntriesRows.map((j) => String(j.id ?? '')).filter(Boolean);
  const journalLinesRows = await fetchChunks<Record<string, unknown>>(jeIds, (ids) =>
    adminClient
      .from('journal_lines')
      .select('journal_entry_id, account_code, debit_usd, credit_usd')
      .in('journal_entry_id', ids)
      .eq('account_code', '5010'),
  );

  // Index structures
  const wacHistByVariant = new Map<string, Array<{ wacAfterUsd: number; createdAtMs: number }>>();
  for (const row of wacHistRows) {
    const vid = String(row.variant_id ?? '');
    const list = wacHistByVariant.get(vid) ?? [];
    list.push({
      wacAfterUsd: Number(row.wac_after_usd ?? 0),
      createdAtMs: Date.parse(String(row.created_at ?? '')) || 0,
    });
    wacHistByVariant.set(vid, list);
  }

  const movByVariant = new Map<
    string,
    Array<{ movementType: string; unitCostUsd: number; createdAtMs: number }>
  >();
  for (const row of inboundMovRows) {
    const vid = String(row.variant_id ?? '');
    const list = movByVariant.get(vid) ?? [];
    list.push({
      movementType: String(row.movement_type ?? ''),
      unitCostUsd: Number(row.unit_cost_usd_snapshot ?? 0),
      createdAtMs: Date.parse(String(row.created_at ?? '')) || 0,
    });
    movByVariant.set(vid, list);
  }

  const balByVariant = new Map<
    string,
    Array<{ locationId: string | null; wacUsd: number; qty: number }>
  >();
  for (const row of invBalRows) {
    const vid = String(row.variant_id ?? '');
    const list = balByVariant.get(vid) ?? [];
    list.push({
      locationId: row.location_id ? String(row.location_id) : null,
      wacUsd: Number(row.wac_usd_snapshot ?? 0),
      qty: Number(row.quantity_pcs ?? 0),
    });
    balByVariant.set(vid, list);
  }

  const cogs5010ByJeId = new Map<string, number>();
  for (const jl of journalLinesRows) {
    const jeId = String(jl.journal_entry_id ?? '');
    const net5010Units =
      toUnits4(Number(jl.debit_usd ?? 0)) - toUnits4(Number(jl.credit_usd ?? 0));
    cogs5010ByJeId.set(jeId, (cogs5010ByJeId.get(jeId) ?? 0) + net5010Units);
  }

  const saleJournalBySaleId = new Map<string, { entryId: string; cogs5010Units: number }>();
  const backfillJournalBySaleId = new Map<string, { entryId: string; cogs5010Units: number }>();
  for (const je of journalEntriesRows) {
    const key = String(je.dedupe_key ?? '');
    const jeId = String(je.id ?? '');
    const cogs5010Units = cogs5010ByJeId.get(jeId) ?? 0;
    if (key.startsWith('SALE:')) {
      saleJournalBySaleId.set(key.slice('SALE:'.length), { entryId: jeId, cogs5010Units });
    } else if (key.startsWith('SALE_COGS_BACKFILL:')) {
      backfillJournalBySaleId.set(key.slice('SALE_COGS_BACKFILL:'.length), {
        entryId: jeId,
        cogs5010Units,
      });
    }
  }

  const SALE_INBOUND_TYPES = new Set([
    'OPENING_STOCK',
    'PURCHASE_IN',
    'ADJUSTMENT_IN',
    'COUNT_SURPLUS',
  ]);

  // Simulate migration 0041 step 3a resolved product_variants.current_wac_usd when still 0
  const effectiveVariantWacUnits = new Map<string, number>();
  for (const row of eligibleZeroItems) {
    const varRel = row.product_variants as
      | { id?: string; current_wac_usd?: number }
      | Array<{ id?: string; current_wac_usd?: number }>
      | null
      | undefined;
    const pv = Array.isArray(varRel) ? varRel[0] : varRel;
    const vid = String(row.variant_id ?? '');
    if (effectiveVariantWacUnits.has(vid)) continue;
    const currentUnits = toUnits4(Number(pv?.current_wac_usd ?? 0));
    if (currentUnits > 0) {
      effectiveVariantWacUnits.set(vid, currentUnits);
      continue;
    }
    const latestHist = (wacHistByVariant.get(vid) ?? [])[0];
    if (latestHist && toUnits4(latestHist.wacAfterUsd) > 0) {
      effectiveVariantWacUnits.set(vid, toUnits4(latestHist.wacAfterUsd));
      continue;
    }
    const latestMov = (movByVariant.get(vid) ?? [])[0];
    if (latestMov && toUnits4(latestMov.unitCostUsd) > 0) {
      effectiveVariantWacUnits.set(vid, toUnits4(latestMov.unitCostUsd));
      continue;
    }
    const latestBal = (balByVariant.get(vid) ?? [])[0];
    effectiveVariantWacUnits.set(vid, latestBal ? toUnits4(latestBal.wacUsd) : 0);
  }

  const allDiagnosticRows: Array<Record<string, unknown>> = [];
  let backfillableItemsCount = 0;
  let unresolvedZeroCostItemsCount = 0;
  let totalBackfilledCogsUnits = 0;

  const affectedSaleMeta = new Map<
    string,
    {
      backfilledCogsUnits: number;
      postedLedgerCogsUnits: number;
      mixedItemRisk: boolean;
      closedPeriodRisk: boolean;
    }
  >();

  for (const row of eligibleZeroItems) {
    const saleRel = row.sales as
      | { id?: string; invoice_number?: string; status?: string; created_at?: string }
      | Array<{ id?: string; invoice_number?: string; status?: string; created_at?: string }>
      | null
      | undefined;
    const sale = Array.isArray(saleRel) ? saleRel[0] : saleRel;
    const varRel = row.product_variants as
      | { id?: string; sku?: string; current_wac_usd?: number }
      | Array<{ id?: string; sku?: string; current_wac_usd?: number }>
      | null
      | undefined;
    const pv = Array.isArray(varRel) ? varRel[0] : varRel;

    const saleId = String(row.sale_id ?? '');
    const variantId = String(row.variant_id ?? '');
    const locationId = row.location_id ? String(row.location_id) : null;
    const qty = Number(row.quantity_pcs ?? 0);
    const saleCreatedAt = String(sale?.created_at ?? '');
    const saleCreatedMs = Date.parse(saleCreatedAt) || 0;
    const saleDateIso = saleCreatedAt.slice(0, 10);

    // 0041 step 3c exact resolution order
    let resolvedUnitCostUnits = 0;
    let costSource = 'NONE';

    const histMatch = (wacHistByVariant.get(variantId) ?? []).find(
      (h) => h.createdAtMs <= saleCreatedMs && toUnits4(h.wacAfterUsd) > 0,
    );
    if (histMatch) {
      resolvedUnitCostUnits = toUnits4(histMatch.wacAfterUsd);
      costSource = 'variant_wac_history';
    } else {
      const movMatch = (movByVariant.get(variantId) ?? []).find(
        (m) =>
          SALE_INBOUND_TYPES.has(m.movementType) &&
          m.createdAtMs <= saleCreatedMs &&
          toUnits4(m.unitCostUsd) > 0,
      );
      if (movMatch) {
        resolvedUnitCostUnits = toUnits4(movMatch.unitCostUsd);
        costSource = 'stock_movements';
      } else {
        const balMatch = (balByVariant.get(variantId) ?? []).find(
          (b) => b.locationId === locationId && toUnits4(b.wacUsd) > 0,
        );
        if (balMatch) {
          resolvedUnitCostUnits = toUnits4(balMatch.wacUsd);
          costSource = 'inventory_balances';
        } else {
          const fallbackVarUnits = effectiveVariantWacUnits.get(variantId) ?? 0;
          if (fallbackVarUnits > 0) {
            resolvedUnitCostUnits = fallbackVarUnits;
            costSource = 'product_variants_current_wac';
          }
        }
      }
    }

    const wouldAssignUnitCostUsd = fromUnits4(resolvedUnitCostUnits);
    const wouldAssignCogsUnits = Math.round(qty * resolvedUnitCostUnits);
    const wouldAssignCogsUsd = fromUnits4(wouldAssignCogsUnits);

    if (resolvedUnitCostUnits > 0) {
      backfillableItemsCount += 1;
      totalBackfilledCogsUnits += wouldAssignCogsUnits;
    } else {
      unresolvedZeroCostItemsCount += 1;
    }

    const saleJe = saleJournalBySaleId.get(saleId);
    const backfillJe = backfillJournalBySaleId.get(saleId);
    const hasSaleJournal = Boolean(saleJe);
    const hasBackfillCogsJournal = Boolean(backfillJe);
    const postedLedgerCogsUnits =
      (saleJe?.cogs5010Units ?? 0) + (backfillJe?.cogs5010Units ?? 0);

    const isClosedPeriod = Boolean(
      saleDateIso &&
        closedPeriods.some(
          (fp) => saleDateIso >= String(fp.start_date) && saleDateIso <= String(fp.end_date),
        ),
    );
    const isMixedItemSkippedBySync = Boolean(
      saleJe && saleJe.cogs5010Units > 0 && !backfillJe && resolvedUnitCostUnits > 0,
    );

    let ledgerBackfillRisk: string = 'NONE';
    if (resolvedUnitCostUnits <= 0) {
      ledgerBackfillRisk = 'NO_HISTORICAL_COST_FOUND';
    } else if (isMixedItemSkippedBySync) {
      ledgerBackfillRisk = 'MIXED_ITEM_SKIPPED_BY_SYNC';
    } else if (!hasBackfillCogsJournal && isClosedPeriod) {
      ledgerBackfillRisk = 'CLOSED_PERIOD';
    } else if (!hasBackfillCogsJournal && (!saleJe || saleJe.cogs5010Units === 0)) {
      ledgerBackfillRisk = 'NEEDS_SYNC_POSTINGS';
    }

    const existingSaleMeta = affectedSaleMeta.get(saleId) ?? {
      backfilledCogsUnits: 0,
      postedLedgerCogsUnits,
      mixedItemRisk: false,
      closedPeriodRisk: false,
    };
    existingSaleMeta.backfilledCogsUnits += wouldAssignCogsUnits;
    if (isMixedItemSkippedBySync) existingSaleMeta.mixedItemRisk = true;
    if (isClosedPeriod && !hasBackfillCogsJournal && resolvedUnitCostUnits > 0) {
      existingSaleMeta.closedPeriodRisk = true;
    }
    affectedSaleMeta.set(saleId, existingSaleMeta);

    allDiagnosticRows.push({
      saleItemId: String(row.id),
      saleId,
      invoiceNumber: sale?.invoice_number ? String(sale.invoice_number) : null,
      saleDate: saleCreatedAt,
      saleStatus: sale?.status ? String(sale.status) : null,
      variantId,
      sku: String(row.sku_snapshot ?? pv?.sku ?? ''),
      productNameEn: String(row.product_name_en_snapshot ?? ''),
      quantityPcs: qty,
      currentCostWacUsd: Number(row.cost_wac_usd_snapshot ?? 0),
      wouldAssignUnitCostUsd,
      wouldAssignCogsUsd,
      costResolutionSource: costSource,
      hasSaleJournal,
      hasBackfillCogsJournal,
      hasAnyCogsJournal: hasBackfillCogsJournal || (saleJe?.cogs5010Units ?? 0) > 0,
      postedLedgerCogsUsdForSale: fromUnits4(postedLedgerCogsUnits),
      ledgerBackfillRisk,
    });
  }

  let postedLedgerCogsForAffectedSalesUnits = 0;
  let mixedItemRiskSalesCount = 0;
  let closedPeriodRiskSalesCount = 0;
  for (const meta of affectedSaleMeta.values()) {
    postedLedgerCogsForAffectedSalesUnits += meta.postedLedgerCogsUnits;
    if (meta.mixedItemRisk) mixedItemRiskSalesCount += 1;
    if (meta.closedPeriodRisk) closedPeriodRiskSalesCount += 1;
  }

  const totalBackfilledCogsUsd = fromUnits4(totalBackfilledCogsUnits);
  const postedLedgerCogsForAffectedSalesUsd = fromUnits4(postedLedgerCogsForAffectedSalesUnits);
  const netUnpostedLedgerGapUsd = fromUnits4(
    Math.max(0, totalBackfilledCogsUnits - postedLedgerCogsForAffectedSalesUnits),
  );

  return {
    readOnly: true,
    summary: {
      totalZeroCostItems: eligibleZeroItems.length,
      backfillableItemsCount,
      unresolvedZeroCostItemsCount,
      affectedSalesCount: affectedSaleMeta.size,
      totalBackfilledCogsUsd,
      postedLedgerCogsForAffectedSalesUsd,
      netUnpostedLedgerGapUsd,
      mixedItemRiskSalesCount,
      closedPeriodRiskSalesCount,
      divergencePossible:
        totalBackfilledCogsUnits > 0 || mixedItemRiskSalesCount > 0 || closedPeriodRiskSalesCount > 0,
    },
    rows: allDiagnosticRows.slice(from, to + 1),
    pagination: {
      page,
      pageSize,
      totalCount: allDiagnosticRows.length,
      totalPages: Math.max(1, Math.ceil(allDiagnosticRows.length / pageSize)),
    },
    notes: {
      en: 'Read-only COGS consistency diagnostic comparing historical sale_items (cost=0) that migration 0041 would backfill against posted COGS (5010) journal entries.',
      km: 'របាយការណ៍ត្រួតពិនិត្យភាពស៊ីសង្វាក់ថ្លៃដើម COGS (អានតែប៉ុណ្ណោះ) ដោយប្រៀបធៀបធាតុលក់ដែលមានថ្លៃដើម ០ មុន migration 0041 ជាមួយទិនានុប្បវត្តិគណនេយ្យ 5010។',
    },
  };
}

export async function fetchLegacyStandaloneWaybills(
  adminClient: ReturnType<typeof createServerAdminSupabaseClient>,
  options?: { page?: unknown; pageSize?: unknown },
) {
  const { page, pageSize, from, to } = parseDiagnosticPagination(
    options?.page,
    options?.pageSize,
  );

  const { data, count, error } = await adminClient
    .from('courier_shipments')
    .select(
      'id, awb_number, shipping_provider_id, recipient_name_waybill, recipient_phone_waybill, cod_amount_khr, ship_date, review_status, reconciliation_status, created_at, shipping_providers(id, code, name_en, name_km)',
      { count: 'exact' },
    )
    .is('sale_id', null)
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .range(from, to);

  if (error) {
    if (isCourierSchemaMissingError(error)) {
      return {
        readOnly: true,
        schemaReady: false,
        page,
        pageSize,
        totalCount: 0,
        waybills: [] as Array<Record<string, unknown>>,
        pagination: {
          page,
          pageSize,
          totalCount: 0,
          totalPages: 1,
        },
        notes: {
          en: 'Courier waybill schema is not yet available.',
          km: 'រចនាសម្ព័ន្ធទិន្នន័យប័ណ្ណដឹកជញ្ជូនមិនទាន់មាននៅឡើយទេ។',
        },
      };
    }
    throw mapPostgresError(error);
  }

  const nowMs = Date.now();
  const waybills = (data ?? []).map((raw) => {
    const r = raw as Record<string, unknown>;
    const spRel = r.shipping_providers as
      | { id?: string; code?: string; name_en?: string; name_km?: string }
      | Array<{ id?: string; code?: string; name_en?: string; name_km?: string }>
      | null
      | undefined;
    const sp = Array.isArray(spRel) ? spRel[0] : spRel;

    const createdAt = String(r.created_at ?? '');
    const createdAtMs = Date.parse(createdAt);
    const diffMs = Number.isFinite(createdAtMs) ? Math.max(0, nowMs - createdAtMs) : 0;
    const ageHours = Math.floor(diffMs / 3_600_000);
    const ageDays = Math.floor(diffMs / 86_400_000);
    const reviewStatus = String(r.review_status ?? 'APPROVED');
    const suggestedNextAction: 'REJECT' | 'LINK_TO_COD_INVOICE' =
      reviewStatus === 'REJECTED' || ageDays >= 14 ? 'REJECT' : 'LINK_TO_COD_INVOICE';

    return {
      id: String(r.id),
      awbNumber: String(r.awb_number ?? ''),
      shippingProviderId: String(r.shipping_provider_id ?? ''),
      providerCode: sp?.code ? String(sp.code) : null,
      providerName: sp?.name_en ? String(sp.name_en) : null,
      providerNameKm: sp?.name_km ? String(sp.name_km) : null,
      recipientName: r.recipient_name_waybill ? String(r.recipient_name_waybill) : null,
      recipientPhone: r.recipient_phone_waybill ? String(r.recipient_phone_waybill) : null,
      codAmountKhr: Number(r.cod_amount_khr ?? 0),
      shipDate: r.ship_date ? String(r.ship_date).slice(0, 10) : null,
      ageHours,
      ageDays,
      reviewStatus,
      reconciliationStatus: String(r.reconciliation_status ?? 'UNRECONCILED'),
      createdAt,
      suggestedNextAction,
    };
  });

  const totalCount = count ?? waybills.length;

  return {
    readOnly: true,
    schemaReady: true,
    page,
    pageSize,
    totalCount,
    waybills,
    pagination: {
      page,
      pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
    },
    notes: {
      en: 'Read-only list of legacy standalone courier waybills (sale_id IS NULL) created before migration 0040. Link active waybills to an existing COD invoice or mark stale/rejected records as REJECTED.',
      km: 'បញ្ជីប័ណ្ណដឹកជញ្ជូនចាស់ដែលមិនទាន់ភ្ជាប់វិក្កយបត្រ (sale_id IS NULL) មុន migration 0040 (អានតែប៉ុណ្ណោះ)។ សូមភ្ជាប់ទៅវិក្កយបត្រ COD ដែលមានស្រាប់ ឬសម្គាល់ប័ណ្ណហួសកំណត់ថា REJECTED។',
    },
  };
}


