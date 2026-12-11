import { describe, expect, it } from 'vitest';
import {
  buildStuckCodDailySummary,
  buildStuckCodNotificationPayload,
  formatPhnomPenhDateKey,
  formatStuckCodTelegramText,
} from '@/src/lib/utils/stuckCodSummary';

describe('Task 8: Daily Stuck COD Summary pure calculations & formatting', () => {
  it('formats Phnom Penh ICT (UTC+7) date keys across UTC midnight boundaries', () => {
    expect(formatPhnomPenhDateKey(Date.parse('2026-12-11T01:00:00.000Z'))).toBe('2026-12-11');
    expect(formatPhnomPenhDateKey(Date.parse('2026-12-11T16:59:59.000Z'))).toBe('2026-12-11');
    expect(formatPhnomPenhDateKey(Date.parse('2026-12-11T17:00:00.000Z'))).toBe('2026-12-12');
  });

  it('summarizes FAILED, IN_TRANSIT_OVERDUE, and DELIVERED_UNPAID_OVERDUE without double counting or float drift', () => {
    const nowMs = Date.parse('2026-12-11T01:00:00.000Z');
    const daysAgo = (d: number) => new Date(nowMs - d * 86_400_000).toISOString();

    const summary = buildStuckCodDailySummary({
      nowMs,
      inTransitOverdueDays: 7,
      deliveredUnpaidOverdueDays: 5,
      defaultFxRateUsdToKhr: 4100,
      sales: [
        // 1. FAILED >= 7d
        {
          id: 's1',
          invoiceNumber: 'INV-FAIL-10D',
          status: 'COD',
          deliveryStatus: 'FAILED',
          outstandingUsd: 10.1,
          totalKhr: 41410,
          fxRateSnapshot: 4100,
          failedAt: daysAgo(10),
          updatedAt: daysAgo(10),
          createdAt: daysAgo(11),
          writtenOffAt: null,
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
          customerName: 'Dara',
        },
        // 2. IN_TRANSIT >= 7d
        {
          id: 's2',
          invoiceNumber: 'INV-TRANSIT-08D',
          status: 'COD',
          deliveryStatus: 'IN_TRANSIT',
          outstandingUsd: 20.2,
          totalKhr: 82820,
          fxRateSnapshot: 4100,
          failedAt: null,
          updatedAt: daysAgo(8),
          createdAt: daysAgo(8),
          writtenOffAt: null,
          shippingProviderId: 'p-vet',
          providerCode: 'VET',
          providerNameEn: 'Vireak Buntham',
          providerNameKm: 'វីរៈប៊ុនថាំ',
          customerName: 'Sokha',
        },
        // 3. DELIVERED unpaid >= 5d (linked shipment not settled)
        {
          id: 's3',
          invoiceNumber: 'INV-DELIV-06D',
          status: 'COD',
          deliveryStatus: 'DELIVERED',
          outstandingUsd: 0.3,
          totalKhr: 1230,
          fxRateSnapshot: 4100,
          failedAt: null,
          updatedAt: daysAgo(6),
          createdAt: daysAgo(7),
          writtenOffAt: null,
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
          customerName: 'Vanna',
        },
        // Ignored: settled shipment
        {
          id: 's4',
          invoiceNumber: 'INV-SETTLED',
          status: 'COD',
          deliveryStatus: 'DELIVERED',
          outstandingUsd: 50,
          totalKhr: 205000,
          fxRateSnapshot: 4100,
          failedAt: null,
          updatedAt: daysAgo(20),
          createdAt: daysAgo(20),
          writtenOffAt: null,
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
          customerName: 'Settled',
        },
        // Ignored: written off
        {
          id: 's5',
          invoiceNumber: 'INV-WRITTEN-OFF',
          status: 'COD',
          deliveryStatus: 'DELIVERED',
          outstandingUsd: 30,
          totalKhr: 123000,
          fxRateSnapshot: 4100,
          failedAt: null,
          updatedAt: daysAgo(20),
          createdAt: daysAgo(20),
          writtenOffAt: daysAgo(1),
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
          customerName: 'WrittenOff',
        },
        // Ignored: under threshold
        {
          id: 's6',
          invoiceNumber: 'INV-FRESH',
          status: 'COD',
          deliveryStatus: 'IN_TRANSIT',
          outstandingUsd: 15,
          totalKhr: 61500,
          fxRateSnapshot: 4100,
          failedAt: null,
          updatedAt: daysAgo(3),
          createdAt: daysAgo(3),
          writtenOffAt: null,
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
          customerName: 'Fresh',
        },
      ],
      shipments: [
        {
          id: 'sh1',
          saleId: 's1',
          awbNumber: 'J100001',
          reconciliationStatus: 'UNRECONCILED',
          reviewStatus: 'LINKED',
          shipDate: daysAgo(11).slice(0, 10),
          codAmountKhr: 41410,
          codAmountUsd: 10.1,
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
        },
        {
          id: 'sh4',
          saleId: 's4',
          awbNumber: 'J100004',
          reconciliationStatus: 'SETTLED',
          reviewStatus: 'LINKED',
          shipDate: daysAgo(20).slice(0, 10),
          codAmountKhr: 205000,
          codAmountUsd: 50,
          shippingProviderId: 'p-jte',
          providerCode: 'JTE',
          providerNameEn: 'J&T Express',
          providerNameKm: 'J&T Express',
        },
      ],
    });

    expect(summary.dateKey).toBe('2026-12-11');
    expect(summary.totalCount).toBe(3);
    expect(summary.failedCount).toBe(1);
    expect(summary.inTransitOverdueCount).toBe(1);
    expect(summary.deliveredUnpaidOverdueCount).toBe(1);
    expect(summary.maxAgeDays).toBe(10);
    // Exact integer sum: 10.1 + 20.2 + 0.3 = 30.6
    expect(summary.totalAtRiskUsd).toBe(30.6);
    expect(summary.totalAtRiskKhr).toBe(125460);

    expect(summary.topItems.map((i) => i.invoiceNumber)).toEqual([
      'INV-FAIL-10D',
      'INV-TRANSIT-08D',
      'INV-DELIV-06D',
    ]);
    expect(summary.byProvider).toHaveLength(2);
    expect(summary.byProvider[0]?.providerCode).toBe('VET');
    expect(summary.byProvider[0]?.totalUsd).toBe(20.2);
    expect(summary.byProvider[1]?.providerCode).toBe('JTE');
    expect(summary.byProvider[1]?.count).toBe(2);
    expect(summary.byProvider[1]?.totalUsd).toBe(10.4);

    const notif = buildStuckCodNotificationPayload(summary, {
      emailRequested: true,
    });
    expect(notif.notification_type).toBe('COD_STUCK_SUMMARY');
    expect(notif.priority).toBe('CRITICAL');
    expect(notif.dedupe_key).toBe('STUCK_COD_DAILY_SUMMARY:2026-12-11');
    expect(notif.target_permission).toBe('cod.waybill.manage');
    expect(String(notif.title_en)).toContain('3 order(s)');
    expect(String(notif.title_km)).toContain('3 វិក្កយបត្រ');

    const fallbackNotif = buildStuckCodNotificationPayload(summary, {
      emailRequested: false,
      useLegacyTypeFallback: true,
    });
    expect(fallbackNotif.notification_type).toBe('SALES');
    expect(fallbackNotif.delivery_status).toBe('IN_APP_ONLY');

    const tgText = formatStuckCodTelegramText(summary);
    expect(tgText).toContain('RetailPro Daily Stuck COD Summary (2026-12-11)');
    expect(tgText).toContain('INV-FAIL-10D (J100001)');
    expect(tgText).toContain('[VET]');
  });
});
