import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { logger } from '@/src/lib/logging/logger';
import { fetchAllPaginated } from '@/src/lib/supabase/query-helpers';
import { createServerAdminSupabaseClient } from '@/src/lib/supabase/server';
import {
  buildStuckCodDailySummary,
  buildStuckCodNotificationPayload,
  formatStuckCodTelegramText,
  type StuckCodDailySummary,
  type StuckCodSummarySaleInput,
  type StuckCodSummaryShipmentInput,
} from '@/src/lib/utils/stuckCodSummary';
import { getActiveStoreSettings, mapPostgresError } from '@/src/modules/inventory/shared';
import { isMissingCourierSchemaError } from '@/src/modules/sales/shipments-shared';

function isMissingColumnErr(
  error: { code?: string; message?: string } | null | undefined,
  col: string,
): boolean {
  if (!error) return false;
  return (
    error.code === '42703' ||
    error.code === 'PGRST204' ||
    (error.message ?? '').includes(col)
  );
}

function isInvalidNotificationTypeEnumErr(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  const msg = (error.message ?? '').toLowerCase();
  return (
    error.code === '22P02' &&
    (msg.includes('notification_type') || msg.includes('cod_stuck_summary'))
  );
}

export function verifyCronSecretToken(bearerToken: string | null): boolean {
  const configured = process.env.CRON_SECRET?.trim();
  if (!configured || !bearerToken) return false;
  const expectedHash = crypto.createHash('sha256').update(configured).digest();
  const providedHash = crypto.createHash('sha256').update(bearerToken).digest();
  return crypto.timingSafeEqual(expectedHash, providedHash);
}

export interface StuckCodDigestRunResult {
  ok: true;
  skipped: boolean;
  notificationCreated: boolean;
  notificationId: string | null;
  deliveryStatus: 'SKIPPED' | 'IN_APP_ONLY' | 'PENDING' | 'SENT' | 'FAILED';
  externalDelivery: {
    emailWebhook: 'skipped' | 'sent' | 'failed';
    telegram: 'skipped' | 'sent' | 'failed';
  };
  summary: StuckCodDailySummary;
}

export async function runStuckCodDailyDigest(params?: {
  adminClient?: SupabaseClient;
  emailRequested?: boolean;
  dispatchExternal?: boolean;
  nowMs?: number;
}): Promise<StuckCodDigestRunResult> {
  const adminClient = params?.adminClient ?? createServerAdminSupabaseClient();
  const nowMs = params?.nowMs ?? Date.now();
  const storeSettings = await getActiveStoreSettings();

  const salesRows = await fetchAllPaginated<Record<string, unknown>>(
    async (from, to) => {
      const primary = await adminClient
        .from('sales')
        .select(
          'id, invoice_number, status, delivery_status, outstanding_usd, total_khr, fx_rate_snapshot, failed_at, updated_at, created_at, written_off_at, shipping_provider_id, customer_name_snapshot, shipping_providers(id, code, name_en, name_km)',
        )
        .eq('status', 'COD')
        .in('delivery_status', ['FAILED', 'IN_TRANSIT', 'DELIVERED'])
        .order('created_at', { ascending: true })
        .range(from, to);

      if (primary.error && isMissingColumnErr(primary.error, 'written_off_at')) {
        const fallback = await adminClient
          .from('sales')
          .select(
            'id, invoice_number, status, delivery_status, outstanding_usd, total_khr, fx_rate_snapshot, failed_at, updated_at, created_at, shipping_provider_id, customer_name_snapshot, shipping_providers(id, code, name_en, name_km)',
          )
          .eq('status', 'COD')
          .in('delivery_status', ['FAILED', 'IN_TRANSIT', 'DELIVERED'])
          .order('created_at', { ascending: true })
          .range(from, to);
        if (fallback.error) throw mapPostgresError(fallback.error);
        return {
          data: (fallback.data ?? []) as unknown as Array<Record<string, unknown>>,
          error: null,
        };
      }
      if (primary.error) throw mapPostgresError(primary.error);
      return {
        data: (primary.data ?? []) as unknown as Array<Record<string, unknown>>,
        error: null,
      };
    },
    { pageSize: 1000, maxRows: 5000 },
  );

  const shipmentRows = await fetchAllPaginated<Record<string, unknown>>(
    async (from, to) => {
      const res = await adminClient
        .from('courier_shipments')
        .select(
          'id, sale_id, awb_number, reconciliation_status, review_status, ship_date, cod_amount_khr, cod_amount_usd, shipping_provider_id, shipping_providers(id, code, name_en, name_km)',
        )
        .neq('review_status', 'REJECTED')
        .not('sale_id', 'is', null)
        .order('created_at', { ascending: true })
        .range(from, to);
      if (res.error && isMissingCourierSchemaError(res.error)) {
        return { data: [], error: null };
      }
      if (res.error) throw mapPostgresError(res.error);
      return {
        data: (res.data ?? []) as unknown as Array<Record<string, unknown>>,
        error: null,
      };
    },
    { pageSize: 1000, maxRows: 5000 },
  );

  const sales: StuckCodSummarySaleInput[] = salesRows.map((row) => {
    const sp = row.shipping_providers as
      | { code?: string | null; name_en?: string | null; name_km?: string | null }
      | null
      | undefined;
    return {
      id: String(row.id),
      invoiceNumber: String(row.invoice_number ?? ''),
      status: String(row.status ?? ''),
      deliveryStatus: row.delivery_status ? String(row.delivery_status) : null,
      outstandingUsd: Number(row.outstanding_usd ?? 0),
      totalKhr: Number(row.total_khr ?? 0),
      fxRateSnapshot: Number(row.fx_rate_snapshot ?? 0),
      failedAt: row.failed_at ? String(row.failed_at) : null,
      updatedAt: row.updated_at ? String(row.updated_at) : null,
      createdAt: row.created_at ? String(row.created_at) : null,
      writtenOffAt: row.written_off_at ? String(row.written_off_at) : null,
      shippingProviderId: row.shipping_provider_id ? String(row.shipping_provider_id) : null,
      providerCode: sp?.code ? String(sp.code) : null,
      providerNameEn: sp?.name_en ? String(sp.name_en) : null,
      providerNameKm: sp?.name_km ? String(sp.name_km) : null,
      customerName: row.customer_name_snapshot ? String(row.customer_name_snapshot) : null,
    };
  });

  const shipments: StuckCodSummaryShipmentInput[] = shipmentRows.map((row) => {
    const sp = row.shipping_providers as
      | { code?: string | null; name_en?: string | null; name_km?: string | null }
      | null
      | undefined;
    return {
      id: String(row.id),
      saleId: row.sale_id ? String(row.sale_id) : null,
      awbNumber: row.awb_number ? String(row.awb_number) : null,
      reconciliationStatus: String(row.reconciliation_status ?? 'UNRECONCILED'),
      reviewStatus: String(row.review_status ?? 'MANUAL'),
      shipDate: row.ship_date ? String(row.ship_date) : null,
      codAmountKhr: Number(row.cod_amount_khr ?? 0),
      codAmountUsd: Number(row.cod_amount_usd ?? 0),
      shippingProviderId: row.shipping_provider_id ? String(row.shipping_provider_id) : null,
      providerCode: sp?.code ? String(sp.code) : null,
      providerNameEn: sp?.name_en ? String(sp.name_en) : null,
      providerNameKm: sp?.name_km ? String(sp.name_km) : null,
    };
  });

  const summary = buildStuckCodDailySummary({
    sales,
    shipments,
    inTransitOverdueDays: storeSettings.codInTransitOverdueDays ?? 7,
    deliveredUnpaidOverdueDays: storeSettings.codDeliveredUnpaidOverdueDays ?? 7,
    defaultFxRateUsdToKhr: storeSettings.fxRateUsdToKhr ?? 4100,
    nowMs,
  });

  if (summary.totalCount === 0) {
    return {
      ok: true,
      skipped: true,
      notificationCreated: false,
      notificationId: null,
      deliveryStatus: 'SKIPPED',
      externalDelivery: { emailWebhook: 'skipped', telegram: 'skipped' },
      summary,
    };
  }

  const webhookUrl = process.env.NOTIFICATION_EMAIL_WEBHOOK_URL?.trim() || '';
  const telegramToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || '';
  const telegramChatId = process.env.TELEGRAM_CHAT_ID?.trim() || '';
  const hasExternalChannels = Boolean(webhookUrl || (telegramToken && telegramChatId));
  const emailRequested = Boolean(params?.emailRequested || (params?.dispatchExternal && webhookUrl));

  let payload = buildStuckCodNotificationPayload(summary, {
    emailRequested,
    useLegacyTypeFallback: false,
  });

  let upsertRes = await adminClient
    .from('notifications')
    .upsert(payload, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    .select('id, delivery_status')
    .maybeSingle();

  if (upsertRes.error && isInvalidNotificationTypeEnumErr(upsertRes.error)) {
    logger.warn('notifications', 'cod_stuck_summary_enum_fallback', {
      reason: 'Migration 0034 not applied yet; falling back to SALES notification_type',
    });
    payload = buildStuckCodNotificationPayload(summary, {
      emailRequested,
      useLegacyTypeFallback: true,
    });
    upsertRes = await adminClient
      .from('notifications')
      .upsert(payload, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      .select('id, delivery_status')
      .maybeSingle();
  }

  if (upsertRes.error) throw mapPostgresError(upsertRes.error);

  const createdRow = upsertRes.data as { id?: string; delivery_status?: string } | null;
  const notificationCreated = Boolean(createdRow?.id);
  const notificationId = createdRow?.id ? String(createdRow.id) : null;
  let finalDeliveryStatus: StuckCodDigestRunResult['deliveryStatus'] = emailRequested
    ? 'PENDING'
    : 'IN_APP_ONLY';

  const externalDelivery: StuckCodDigestRunResult['externalDelivery'] = {
    emailWebhook: 'skipped',
    telegram: 'skipped',
  };

  if (params?.dispatchExternal && notificationCreated && hasExternalChannels) {
    const errors: string[] = [];

    if (webhookUrl) {
      try {
        const resp = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(8000),
          body: JSON.stringify({
            notificationId,
            event: 'COD_STUCK_DAILY_SUMMARY',
            priority: payload.priority,
            titleEn: payload.title_en,
            titleKm: payload.title_km,
            bodyEn: payload.body_en,
            bodyKm: payload.body_km,
            summary,
          }),
        });
        if (resp.ok) {
          externalDelivery.emailWebhook = 'sent';
        } else {
          externalDelivery.emailWebhook = 'failed';
          errors.push(`Webhook HTTP ${resp.status}`);
        }
      } catch (err) {
        externalDelivery.emailWebhook = 'failed';
        errors.push(err instanceof Error ? err.message : 'Webhook dispatch failed');
      }
    }

    if (telegramToken && telegramChatId) {
      try {
        const tgResp = await fetch(
          `https://api.telegram.org/bot${telegramToken}/sendMessage`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(8000),
            body: JSON.stringify({
              chat_id: telegramChatId,
              text: formatStuckCodTelegramText(summary),
            }),
          },
        );
        if (tgResp.ok) {
          externalDelivery.telegram = 'sent';
        } else {
          externalDelivery.telegram = 'failed';
          errors.push(`Telegram HTTP ${tgResp.status}`);
        }
      } catch (err) {
        externalDelivery.telegram = 'failed';
        errors.push(err instanceof Error ? err.message : 'Telegram dispatch failed');
      }
    }

    if (notificationId && webhookUrl) {
      finalDeliveryStatus = errors.length === 0 ? 'SENT' : 'FAILED';
      await adminClient
        .from('notifications')
        .update({
          email_requested: true,
          delivery_status: finalDeliveryStatus,
          last_error: errors.length > 0 ? errors.join('; ').slice(0, 500) : null,
        })
        .eq('id', notificationId);
    } else if (externalDelivery.telegram === 'sent' && errors.length === 0) {
      finalDeliveryStatus = 'SENT';
    } else if (errors.length > 0) {
      finalDeliveryStatus = 'FAILED';
    }
  }

  return {
    ok: true,
    skipped: false,
    notificationCreated,
    notificationId,
    deliveryStatus: finalDeliveryStatus,
    externalDelivery,
    summary,
  };
}
