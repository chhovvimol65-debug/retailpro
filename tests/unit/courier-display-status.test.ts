import { describe, expect, it } from 'vitest';
import {
  COURIER_ATTENTION_REASON_META,
  COURIER_DISPLAY_STATUS_META,
  deriveCourierDisplayStatus,
  getCourierAttentionReasonLabel,
  getCourierDisplayLabel,
  getInTransitActionAvailability,
  partitionShipmentsForWeeklyClose,
  type CourierDisplayStatus,
} from '@/src/lib/utils/courierDisplayStatus';
import type { CourierShipmentRecord } from '@/src/types/domain';

describe('B1 — Single Courier Display Status Mapping (Table-Driven)', () => {
  const deliveryStates = [
    null,
    'PENDING_DISPATCH',
    'IN_TRANSIT',
    'DELIVERED',
    'FAILED',
    'RETURNED',
    'COLLECTED',
  ] as const;

  const reviewStates = [
    'DRAFT_AI',
    'NEEDS_RESCAN',
    'APPROVED',
    'LINKED',
    'REJECTED',
  ] as const;

  const reconStates = [
    'UNRECONCILED',
    'MATCHED',
    'VARIANCE_FLAGGED',
    'SETTLED',
    'DISPUTED',
  ] as const;

  const saleStates = ['COD', 'PAID', 'COMPLETED', 'VOIDED', 'VOID_PENDING', null] as const;

  it('maps every combination cleanly into one of the 7 allowed display statuses without throwing', () => {
    const validStatuses = new Set<CourierDisplayStatus>([
      'WAITING_DISPATCH',
      'IN_TRANSIT',
      'DELIVERED_AWAITING_PAYOUT',
      'RECEIVED',
      'PAID',
      'NEEDS_ATTENTION',
      'FAILED_RETURNED',
    ]);

    let combinationCount = 0;
    for (const deliveryStatus of deliveryStates) {
      for (const reviewStatus of reviewStates) {
        for (const reconciliationStatus of reconStates) {
          for (const saleStatus of saleStates) {
            combinationCount += 1;
            const res = deriveCourierDisplayStatus({
              deliveryStatus,
              reviewStatus,
              reconciliationStatus,
              saleStatus,
              saleId: saleStatus ? 'sale-1' : null,
              codAmountKhr: saleStatus === 'COD' ? 48000 : 0,
            });
            expect(validStatuses.has(res.status)).toBe(true);
            expect(res.labelEn.length).toBeGreaterThan(0);
            expect(res.labelKm.length).toBeGreaterThan(0);
            if (res.status === 'NEEDS_ATTENTION') {
              expect(res.reasonCode).not.toBe('NONE');
              expect(res.reasonLabelEn).toBeTruthy();
              expect(res.reasonLabelKm).toBeTruthy();
              expect(res.canSettle).toBe(false);
            } else {
              expect(res.reasonCode).toBe('NONE');
            }
          }
        }
      }
    }
    expect(combinationCount).toBe(
      deliveryStates.length * reviewStates.length * reconStates.length * saleStates.length,
    );
  });

  it.each([
    {
      name: 'COD PENDING_DISPATCH + LINKED + UNRECONCILED -> WAITING_DISPATCH',
      input: {
        deliveryStatus: 'PENDING_DISPATCH',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'WAITING_DISPATCH',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD IN_TRANSIT + LINKED + UNRECONCILED -> IN_TRANSIT',
      input: {
        deliveryStatus: 'IN_TRANSIT',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'IN_TRANSIT',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD DELIVERED + LINKED + UNRECONCILED -> DELIVERED_AWAITING_PAYOUT (settleable)',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'DELIVERED_AWAITING_PAYOUT',
      expectedReason: 'NONE',
      expectedCanSettle: true,
    },
    {
      name: 'COD DELIVERED + LINKED + MATCHED -> DELIVERED_AWAITING_PAYOUT',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'MATCHED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'DELIVERED_AWAITING_PAYOUT',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD COLLECTED + UNRECONCILED -> RECEIVED (distinct from payout-batch PAID)',
      input: {
        deliveryStatus: 'COLLECTED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COMPLETED',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'RECEIVED',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD DELIVERED + receivedAt + UNRECONCILED -> RECEIVED',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
        receivedAt: '2026-12-14T09:30:00Z',
      },
      expectedStatus: 'RECEIVED',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD COLLECTED / SETTLED -> PAID',
      input: {
        deliveryStatus: 'COLLECTED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'SETTLED',
        saleStatus: 'COMPLETED',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'PAID',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'Prepaid PAID DELIVERED -> PAID',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'PAID',
        saleId: 'sale-2',
        codAmountKhr: 0,
      },
      expectedStatus: 'PAID',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'Prepaid PAID IN_TRANSIT -> IN_TRANSIT',
      input: {
        deliveryStatus: 'IN_TRANSIT',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'PAID',
        saleId: 'sale-2',
        codAmountKhr: 0,
      },
      expectedStatus: 'IN_TRANSIT',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD FAILED + LINKED + UNRECONCILED -> FAILED_RETURNED',
      input: {
        deliveryStatus: 'FAILED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'FAILED_RETURNED',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD RETURNED + LINKED + UNRECONCILED -> FAILED_RETURNED',
      input: {
        deliveryStatus: 'RETURNED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'FAILED_RETURNED',
      expectedReason: 'NONE',
      expectedCanSettle: false,
    },
    {
      name: 'COD DELIVERED + DRAFT_AI -> NEEDS_ATTENTION (AI_DRAFT_PENDING)',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'DRAFT_AI',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'AI_DRAFT_PENDING',
      expectedCanSettle: false,
    },
    {
      name: 'COD IN_TRANSIT + NEEDS_RESCAN -> NEEDS_ATTENTION (AI_NEEDS_RESCAN)',
      input: {
        deliveryStatus: 'IN_TRANSIT',
        reviewStatus: 'NEEDS_RESCAN',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'AI_NEEDS_RESCAN',
      expectedCanSettle: false,
    },
    {
      name: 'COD DELIVERED + VARIANCE_FLAGGED -> NEEDS_ATTENTION (COD_VARIANCE_FLAGGED)',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'VARIANCE_FLAGGED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'COD_VARIANCE_FLAGGED',
      expectedCanSettle: false,
    },
    {
      name: 'COD DELIVERED + DISPUTED -> NEEDS_ATTENTION (COD_DISPUTED)',
      input: {
        deliveryStatus: 'DELIVERED',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'DISPUTED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'COD_DISPUTED',
      expectedCanSettle: false,
    },
    {
      name: 'REJECTED waybill -> NEEDS_ATTENTION (WAYBILL_REJECTED)',
      input: {
        deliveryStatus: 'IN_TRANSIT',
        reviewStatus: 'REJECTED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'COD',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'WAYBILL_REJECTED',
      expectedCanSettle: false,
    },
    {
      name: 'VOIDED linked sale -> NEEDS_ATTENTION (SALE_VOIDED)',
      input: {
        deliveryStatus: 'IN_TRANSIT',
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: 'VOIDED',
        saleId: 'sale-1',
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'SALE_VOIDED',
      expectedCanSettle: false,
    },
    {
      name: 'Standalone APPROVED waybill without saleId -> NEEDS_ATTENTION (UNLINKED_WAYBILL)',
      input: {
        deliveryStatus: null,
        reviewStatus: 'APPROVED',
        reconciliationStatus: 'UNRECONCILED',
        saleStatus: null,
        saleId: null,
        codAmountKhr: 48000,
      },
      expectedStatus: 'NEEDS_ATTENTION',
      expectedReason: 'UNLINKED_WAYBILL',
      expectedCanSettle: false,
    },
  ])('$name', ({ input, expectedStatus, expectedReason, expectedCanSettle }) => {
    const res = deriveCourierDisplayStatus(input);
    expect(res.status).toBe(expectedStatus);
    expect(res.reasonCode).toBe(expectedReason);
    expect(res.canSettle).toBe(expectedCanSettle);
  });

  it('provides complete en + km metadata for all statuses and attention reasons', () => {
    for (const meta of Object.values(COURIER_DISPLAY_STATUS_META)) {
      expect(meta.en.trim().length).toBeGreaterThan(0);
      expect(meta.km.trim().length).toBeGreaterThan(0);
    }
    for (const reason of Object.values(COURIER_ATTENTION_REASON_META)) {
      expect(reason.en.trim().length).toBeGreaterThan(0);
      expect(reason.km.trim().length).toBeGreaterThan(0);
    }

    const res = deriveCourierDisplayStatus({
      deliveryStatus: 'IN_TRANSIT',
      reviewStatus: 'NEEDS_RESCAN',
      reconciliationStatus: 'UNRECONCILED',
      saleStatus: 'COD',
      saleId: 'sale-1',
    });
    expect(getCourierDisplayLabel(res, 'en')).toBe('Needs Attention');
    expect(getCourierDisplayLabel(res, 'km')).toBe('ត្រូវការត្រួតពិនិត្យ');
    expect(getCourierAttentionReasonLabel(res, 'en')).toContain('rescan');
    expect(getCourierAttentionReasonLabel(res, 'km')).toContain('បាកូដ');
  });

  it('exposes exact IN_TRANSIT transition actions without inventing new statuses', () => {
    expect(getInTransitActionAvailability('COD', 'IN_TRANSIT')).toEqual({
      canMarkDelivered: true,
      canMarkFailed: true,
      canMarkReturned: true,
    });
    expect(getInTransitActionAvailability('COD', 'COLLECTED')).toEqual({
      canMarkDelivered: false,
      canMarkFailed: false,
      canMarkReturned: false,
    });
    expect(getInTransitActionAvailability('PAID', 'IN_TRANSIT')).toEqual({
      canMarkDelivered: false,
      canMarkFailed: false,
      canMarkReturned: false,
    });
  });

  it('excludes RECEIVED (recipient-received but unsettled) shipments from Weekly Close ready & exception queues', () => {
    const baseShipment: CourierShipmentRecord = {
      id: 'ship-1',
      shippingProviderId: 'prov-1',
      saleId: 'sale-1',
      saleStatus: 'COMPLETED',
      saleDeliveryStatus: 'COLLECTED',
      awbNumber: 'J01438160001',
      waybillSortingCode: null,
      fbPageName: null,
      shipDate: '2026-12-10',
      labelPrintedAt: null,
      hubCode: null,
      serviceCode: null,
      deliveryBranch: null,
      branchPhone: null,
      recipientNameWaybill: 'Sokha',
      recipientPhoneWaybill: '012345678',
      recipientAddressWaybill: 'Phnom Penh',
      senderInfoWaybill: null,
      shippingFeePaymentType: 'PP_CASH',
      weightKg: 1,
      deliveryFeeKhr: 6000,
      codAmountKhr: 48000,
      codAmountUsd: 11.71,
      courierFxRate: 4100,
      retailproFxRateSnapshot: 4100,
      expectedCourierFeeKhr: 500,
      actualCourierFeeKhr: null,
      netPayoutKhr: 47500,
      payoutDate: '2026-12-11',
      source: 'MANUAL',
      barcodeTopAwb: 'J01438160001',
      barcodeBottomAwb: 'J01438160001',
      tripleCheckPassed: true,
      reviewStatus: 'LINKED',
      reconciliationStatus: 'UNRECONCILED',
      receivedAt: '2026-12-11T09:00:00Z',
      receivedBy: 'user-1',
      receivedNote: 'Paid in full',
      notes: null,
      createdBy: 'user-1',
      createdAt: '2026-12-10T09:00:00Z',
      updatedAt: '2026-12-11T09:00:00Z',
    };

    const deliveredReady: CourierShipmentRecord = {
      ...baseShipment,
      id: 'ship-2',
      saleId: 'sale-2',
      saleStatus: 'COD',
      saleDeliveryStatus: 'DELIVERED',
      awbNumber: 'J01438160002',
      payoutDate: null,
      receivedAt: null,
      receivedBy: null,
      receivedNote: null,
    };

    const partitioned = partitionShipmentsForWeeklyClose([baseShipment, deliveredReady]);
    expect(partitioned.readyShipments.map((r) => r.shipment.id)).toEqual(['ship-2']);
    expect(partitioned.exceptionShipments).toHaveLength(0);
  });
});
