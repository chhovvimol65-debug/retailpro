import { computeExceptionAgeDays } from '@/src/lib/utils/courierExceptionQueue';
import { fromUnits4, roundKhr, toUnits4 } from '@/src/lib/utils/currency';
import { isCodOrderStuck } from '@/src/lib/utils/posTerminal';
import type { CodDeliveryStatus } from '@/src/types/domain';

export type StuckCodCategory =
  | 'FAILED'
  | 'IN_TRANSIT_OVERDUE'
  | 'DELIVERED_UNPAID_OVERDUE';

export interface StuckCodSummarySaleInput {
  id: string;
  invoiceNumber: string;
  status: string;
  deliveryStatus: CodDeliveryStatus | string | null;
  outstandingUsd: number;
  totalKhr: number;
  fxRateSnapshot: number;
  failedAt: string | null;
  updatedAt: string | null;
  createdAt: string | null;
  writtenOffAt: string | null;
  shippingProviderId: string | null;
  providerCode: string | null;
  providerNameEn: string | null;
  providerNameKm: string | null;
  customerName: string | null;
}

export interface StuckCodSummaryShipmentInput {
  id: string;
  saleId: string | null;
  awbNumber: string | null;
  reconciliationStatus: string;
  reviewStatus: string;
  shipDate: string | null;
  codAmountKhr: number;
  codAmountUsd: number;
  shippingProviderId: string | null;
  providerCode: string | null;
  providerNameEn: string | null;
  providerNameKm: string | null;
}

export interface StuckCodSummaryItem {
  saleId: string;
  shipmentId: string | null;
  invoiceNumber: string;
  awbNumber: string | null;
  category: StuckCodCategory;
  ageDays: number;
  amountUsd: number;
  amountKhr: number;
  providerCode: string | null;
  providerNameEn: string | null;
  providerNameKm: string | null;
  customerName: string | null;
}

export interface StuckCodProviderBreakdown {
  providerKey: string;
  providerCode: string | null;
  providerNameEn: string;
  providerNameKm: string;
  count: number;
  totalUsd: number;
  totalKhr: number;
}

export interface StuckCodDailySummary {
  dateKey: string;
  thresholds: {
    inTransitOverdueDays: number;
    deliveredUnpaidOverdueDays: number;
  };
  totalCount: number;
  failedCount: number;
  inTransitOverdueCount: number;
  deliveredUnpaidOverdueCount: number;
  maxAgeDays: number;
  totalAtRiskUsd: number;
  totalAtRiskKhr: number;
  byProvider: StuckCodProviderBreakdown[];
  topItems: StuckCodSummaryItem[];
}

const ICT_OFFSET_MS = 7 * 60 * 60 * 1000;

export function formatPhnomPenhDateKey(nowMs = Date.now()): string {
  const ictDate = new Date(nowMs + ICT_OFFSET_MS);
  const year = ictDate.getUTCFullYear();
  const month = String(ictDate.getUTCMonth() + 1).padStart(2, '0');
  const day = String(ictDate.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function buildStuckCodDailySummary(params: {
  sales: readonly StuckCodSummarySaleInput[];
  shipments: readonly StuckCodSummaryShipmentInput[];
  inTransitOverdueDays?: number;
  deliveredUnpaidOverdueDays?: number;
  defaultFxRateUsdToKhr?: number;
  topLimit?: number;
  nowMs?: number;
}): StuckCodDailySummary {
  const nowMs = params.nowMs ?? Date.now();
  const inTransitOverdueDays = Math.max(
    1,
    Math.min(365, Math.floor(params.inTransitOverdueDays ?? 7)),
  );
  const deliveredUnpaidOverdueDays = Math.max(
    1,
    Math.min(365, Math.floor(params.deliveredUnpaidOverdueDays ?? 7)),
  );
  const defaultFx =
    params.defaultFxRateUsdToKhr && params.defaultFxRateUsdToKhr > 0
      ? params.defaultFxRateUsdToKhr
      : 4100;
  const topLimit = Math.max(1, Math.min(20, Math.floor(params.topLimit ?? 5)));

  const shipmentBySaleId = new Map<string, StuckCodSummaryShipmentInput>();
  for (const s of params.shipments) {
    if (!s.saleId || s.reviewStatus === 'REJECTED') continue;
    if (!shipmentBySaleId.has(s.saleId)) {
      shipmentBySaleId.set(s.saleId, s);
    }
  }

  const items: StuckCodSummaryItem[] = [];
  const providerAgg = new Map<
    string,
    {
      providerKey: string;
      providerCode: string | null;
      providerNameEn: string;
      providerNameKm: string;
      count: number;
      units4: number;
      khr: number;
    }
  >();

  let failedCount = 0;
  let inTransitOverdueCount = 0;
  let deliveredUnpaidOverdueCount = 0;
  let totalUnits4 = 0;
  let totalKhr = 0;
  let maxAgeDays = 0;

  for (const sale of params.sales) {
    if (sale.status !== 'COD' || sale.writtenOffAt) continue;

    const linkedShipment = shipmentBySaleId.get(sale.id) ?? null;
    if (linkedShipment && linkedShipment.reconciliationStatus === 'SETTLED') {
      continue;
    }

    let category: StuckCodCategory | null = null;
    let ageDays = 0;

    if (sale.deliveryStatus === 'FAILED' || sale.deliveryStatus === 'IN_TRANSIT') {
      const stuckEval = isCodOrderStuck(
        {
          status: sale.status,
          delivery_status: sale.deliveryStatus,
          failed_at: sale.failedAt,
          updated_at: sale.updatedAt,
          created_at: sale.createdAt,
        },
        inTransitOverdueDays,
        nowMs,
      );
      if (stuckEval.stuck) {
        category = sale.deliveryStatus === 'FAILED' ? 'FAILED' : 'IN_TRANSIT_OVERDUE';
        ageDays = stuckEval.ageDays;
      }
    } else if (sale.deliveryStatus === 'DELIVERED') {
      const outstandingUnits4 = toUnits4(Math.max(0, Number(sale.outstandingUsd ?? 0)));
      if (outstandingUnits4 > 50) {
        const refTs =
          sale.updatedAt || linkedShipment?.shipDate || sale.createdAt || null;
        const age = computeExceptionAgeDays(refTs, nowMs);
        if (age.elapsedMs >= deliveredUnpaidOverdueDays * 86_400_000) {
          category = 'DELIVERED_UNPAID_OVERDUE';
          ageDays = age.ageDays;
        }
      }
    }

    if (!category) continue;

    if (category === 'FAILED') failedCount += 1;
    else if (category === 'IN_TRANSIT_OVERDUE') inTransitOverdueCount += 1;
    else deliveredUnpaidOverdueCount += 1;

    maxAgeDays = Math.max(maxAgeDays, ageDays);

    const fx = sale.fxRateSnapshot > 0 ? sale.fxRateSnapshot : defaultFx;
    const outstandingUnits4 = Math.max(0, toUnits4(Number(sale.outstandingUsd ?? 0)));
    const fallbackUsdUnits4 =
      outstandingUnits4 > 0
        ? outstandingUnits4
        : linkedShipment && linkedShipment.codAmountUsd > 0
          ? toUnits4(linkedShipment.codAmountUsd)
          : toUnits4((linkedShipment?.codAmountKhr ?? sale.totalKhr) / fx);
    const amountUsd = fromUnits4(fallbackUsdUnits4);

    const rawKhr =
      linkedShipment && linkedShipment.codAmountKhr > 0
        ? linkedShipment.codAmountKhr
        : sale.totalKhr > 0
          ? sale.totalKhr
          : Math.round(amountUsd * fx);
    const amountKhr = Math.max(0, roundKhr(rawKhr));

    totalUnits4 += fallbackUsdUnits4;
    totalKhr += amountKhr;

    const providerCode = linkedShipment?.providerCode ?? sale.providerCode ?? null;
    const providerNameEn =
      linkedShipment?.providerNameEn ?? sale.providerNameEn ?? 'Unassigned Courier';
    const providerNameKm =
      linkedShipment?.providerNameKm ?? sale.providerNameKm ?? 'មិនទាន់កំណត់អ្នកដឹក';
    const providerKey =
      linkedShipment?.shippingProviderId ?? sale.shippingProviderId ?? 'UNASSIGNED';

    const existingAgg = providerAgg.get(providerKey);
    if (existingAgg) {
      existingAgg.count += 1;
      existingAgg.units4 += fallbackUsdUnits4;
      existingAgg.khr += amountKhr;
    } else {
      providerAgg.set(providerKey, {
        providerKey,
        providerCode,
        providerNameEn,
        providerNameKm,
        count: 1,
        units4: fallbackUsdUnits4,
        khr: amountKhr,
      });
    }

    items.push({
      saleId: sale.id,
      shipmentId: linkedShipment?.id ?? null,
      invoiceNumber: sale.invoiceNumber,
      awbNumber: linkedShipment?.awbNumber ?? null,
      category,
      ageDays,
      amountUsd,
      amountKhr,
      providerCode,
      providerNameEn,
      providerNameKm,
      customerName: sale.customerName,
    });
  }

  items.sort((a, b) => {
    if (b.ageDays !== a.ageDays) return b.ageDays - a.ageDays;
    if (b.amountUsd !== a.amountUsd) return b.amountUsd - a.amountUsd;
    return a.invoiceNumber.localeCompare(b.invoiceNumber);
  });

  const byProvider: StuckCodProviderBreakdown[] = Array.from(providerAgg.values())
    .map((p) => ({
      providerKey: p.providerKey,
      providerCode: p.providerCode,
      providerNameEn: p.providerNameEn,
      providerNameKm: p.providerNameKm,
      count: p.count,
      totalUsd: fromUnits4(p.units4),
      totalKhr: roundKhr(p.khr),
    }))
    .sort((a, b) => {
      if (b.totalUsd !== a.totalUsd) return b.totalUsd - a.totalUsd;
      if (b.count !== a.count) return b.count - a.count;
      return a.providerNameEn.localeCompare(b.providerNameEn);
    });

  return {
    dateKey: formatPhnomPenhDateKey(nowMs),
    thresholds: {
      inTransitOverdueDays,
      deliveredUnpaidOverdueDays,
    },
    totalCount: items.length,
    failedCount,
    inTransitOverdueCount,
    deliveredUnpaidOverdueCount,
    maxAgeDays,
    totalAtRiskUsd: fromUnits4(totalUnits4),
    totalAtRiskKhr: roundKhr(totalKhr),
    byProvider,
    topItems: items.slice(0, topLimit),
  };
}

export function buildStuckCodNotificationPayload(
  summary: StuckCodDailySummary,
  options: { emailRequested: boolean; useLegacyTypeFallback?: boolean },
): Record<string, unknown> {
  const priority =
    summary.failedCount > 0 || summary.maxAgeDays >= 14 ? 'CRITICAL' : 'HIGH';
  const usdStr = summary.totalAtRiskUsd.toFixed(2);
  const khrStr = summary.totalAtRiskKhr.toLocaleString('en-US');

  const topListEn = summary.topItems
    .slice(0, 3)
    .map(
      (it) =>
        `${it.invoiceNumber}${it.awbNumber ? ` (${it.awbNumber})` : ''}: ${it.ageDays}d · $${it.amountUsd.toFixed(2)}`,
    )
    .join('; ');
  const topListKm = summary.topItems
    .slice(0, 3)
    .map(
      (it) =>
        `${it.invoiceNumber}${it.awbNumber ? ` (${it.awbNumber})` : ''}: ${it.ageDays}ថ្ងៃ · $${it.amountUsd.toFixed(2)}`,
    )
    .join('; ');

  const titleEn = `Daily Stuck COD Summary (${summary.dateKey}): ${summary.totalCount} order(s) — $${usdStr}`;
  const titleKm = `សង្ខេប COD ជាប់គាំងប្រចាំថ្ងៃ (${summary.dateKey})៖ ${summary.totalCount} វិក្កយបត្រ — $${usdStr}`;

  const bodyEn =
    `Failed: ${summary.failedCount}, In-Transit >= ${summary.thresholds.inTransitOverdueDays}d: ${summary.inTransitOverdueCount}, ` +
    `Delivered Unpaid >= ${summary.thresholds.deliveredUnpaidOverdueDays}d: ${summary.deliveredUnpaidOverdueCount}. ` +
    `Total at risk: $${usdStr} (${khrStr} KHR).` +
    (topListEn ? ` Top: ${topListEn}.` : '');

  const bodyKm =
    `បរាជ័យ៖ ${summary.failedCount}, កំពុងដឹក >= ${summary.thresholds.inTransitOverdueDays}ថ្ងៃ៖ ${summary.inTransitOverdueCount}, ` +
    `ដឹកដល់មិនទាន់បង់ >= ${summary.thresholds.deliveredUnpaidOverdueDays}ថ្ងៃ៖ ${summary.deliveredUnpaidOverdueCount}។ ` +
    `ទឹកប្រាក់ហានិភ័យសរុប៖ $${usdStr} (${khrStr} ៛)។` +
    (topListKm ? ` ករណីយូរជាងគេ៖ ${topListKm}។` : '');

  return {
    target_permission: 'cod.waybill.manage',
    notification_type: options.useLegacyTypeFallback ? 'SALES' : 'COD_STUCK_SUMMARY',
    priority,
    group_key: 'COURIER_COD',
    dedupe_key: `STUCK_COD_DAILY_SUMMARY:${summary.dateKey}`,
    title_en: titleEn,
    title_km: titleKm,
    body_en: bodyEn,
    body_km: bodyKm,
    entity_type: 'COD_SUMMARY',
    entity_id: null,
    action_status: 'NONE',
    email_requested: options.emailRequested,
    delivery_status: options.emailRequested ? 'PENDING' : 'IN_APP_ONLY',
  };
}

export function formatStuckCodTelegramText(summary: StuckCodDailySummary): string {
  const providerLines = summary.byProvider
    .slice(0, 5)
    .map(
      (p) =>
        `• ${p.providerCode ? `[${p.providerCode}] ` : ''}${p.providerNameEn}: ${p.count} ($${p.totalUsd.toFixed(2)})`,
    )
    .join('\n');

  const topLines = summary.topItems
    .slice(0, 5)
    .map(
      (it) =>
        `• ${it.invoiceNumber}${it.awbNumber ? ` (${it.awbNumber})` : ''} — ${it.category}, ${it.ageDays}d, $${it.amountUsd.toFixed(2)}`,
    )
    .join('\n');

  return [
    `RetailPro Daily Stuck COD Summary (${summary.dateKey})`,
    `Total: ${summary.totalCount} | At Risk: $${summary.totalAtRiskUsd.toFixed(2)} (${summary.totalAtRiskKhr.toLocaleString('en-US')} KHR)`,
    `Failed: ${summary.failedCount} | In-Transit >= ${summary.thresholds.inTransitOverdueDays}d: ${summary.inTransitOverdueCount} | Delivered Unpaid >= ${summary.thresholds.deliveredUnpaidOverdueDays}d: ${summary.deliveredUnpaidOverdueCount}`,
    providerLines ? `\nBy Courier:\n${providerLines}` : '',
    topLines ? `\nTop Overdue:\n${topLines}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
