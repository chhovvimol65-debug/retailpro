import { describe, expect, it } from 'vitest';
import {
  buildExceptionNextAction,
  COURIER_EXCEPTION_REASON_CODES,
  evaluateShipmentForExceptionQueue,
  evaluateUnshippedCodSaleForExceptionQueue,
  hasWaybillBarcodeMismatch,
} from '@/src/lib/utils/courierExceptionQueue';
import { DEFAULT_ROLE_PERMISSIONS } from '@/src/lib/permissions/rbac';
import type { CourierShipmentRecord } from '@/src/types/domain';

const NOW_MS = Date.parse('2026-12-15T12:00:00.000Z');
const DEFAULT_THRESHOLDS = {
  deliveredUnpaidOverdueDays: 7,
  inTransitOverdueDays: 7,
};

function makeShipment(overrides: Partial<CourierShipmentRecord> = {}): CourierShipmentRecord {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    shippingProviderId: '77777777-7777-4777-8777-777777777777',
    providerCode: 'JTE',
    providerNameEn: 'J&T Express',
    providerNameKm: 'J&T Express',
    saleId: '55555555-5555-4555-8555-555555555555',
    invoiceNumber: 'INV-2026-0001',
    saleStatus: 'COD',
    saleDeliveryStatus: 'IN_TRANSIT',
    saleAmountCollectedAt: null,
    salePaidUsd: 0,
    saleWrittenOffAt: null,
    saleWrittenOffUsd: 0,
    awbNumber: 'J855017597101',
    waybillSortingCode: null,
    fbPageName: null,
    shipDate: '2026-12-14',
    labelPrintedAt: null,
    hubCode: null,
    serviceCode: null,
    deliveryBranch: null,
    branchPhone: null,
    recipientNameWaybill: 'Sok Dara',
    recipientPhoneWaybill: '092741806',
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
    payoutDate: null,
    source: 'AI',
    barcodeTopAwb: 'J855017597101',
    barcodeBottomAwb: 'J855017597101',
    tripleCheckPassed: true,
    reviewStatus: 'LINKED',
    reconciliationStatus: 'UNRECONCILED',
    aiConfidence: 0.95,
    aiRawJson: null,
    waybillImageFileId: null,
    extractionId: null,
    payoutBatchId: null,
    varianceReason: null,
    shortageAmountKhr: null,
    reportedCodKhr: null,
    reportedNetPaidKhr: null,
    notes: null,
    createdBy: '11111111-1111-4111-8111-111111111111',
    createdAt: '2026-12-14T08:00:00.000Z',
    updatedAt: '2026-12-14T08:00:00.000Z',
    ...overrides,
  };
}

describe('Courier Exception Queue unit rules', () => {
  const managerCtx = {
    actorProfileId: '11111111-1111-4111-8111-111111111111',
    effectivePermissions: DEFAULT_ROLE_PERMISSIONS.manager,
  };
  const cashierCtx = {
    actorProfileId: '22222222-2222-4222-8222-222222222222',
    effectivePermissions: DEFAULT_ROLE_PERMISSIONS.cashier,
  };
  const warehouseCtx = {
    actorProfileId: '33333333-3333-4333-8333-333333333333',
    effectivePermissions: DEFAULT_ROLE_PERMISSIONS.stock_keeper,
  };

  it('detects barcode mismatches cleanly', () => {
    expect(
      hasWaybillBarcodeMismatch({
        awbNumber: 'J855017597101',
        barcodeTopAwb: 'J855017597101',
        barcodeBottomAwb: 'J855017597999',
        tripleCheckPassed: false,
      }),
    ).toBe(true);

    expect(
      hasWaybillBarcodeMismatch({
        awbNumber: 'J855017597101',
        barcodeTopAwb: 'J855017597101',
        barcodeBottomAwb: 'J855017597101',
        tripleCheckPassed: true,
      }),
    ).toBe(false);
  });

  it('classifies AI_UNSURE, BARCODE_MISMATCH, UNLINKED_WAYBILL, VARIANCE_FLAGGED, COD_DISPUTED, DELIVERED_UNPAID_OVERDUE, and IN_TRANSIT_OVERDUE', () => {
    const aiUnsure = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        reviewStatus: 'DRAFT_AI',
        aiConfidence: 0.55,
      }),
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(aiUnsure?.reasonCode).toBe('AI_UNSURE');
    expect(aiUnsure?.nextAction.code).toBe('APPROVE_AI_WAYBILL');

    const mismatch = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        reviewStatus: 'NEEDS_RESCAN',
        barcodeTopAwb: 'J855017597101',
        barcodeBottomAwb: 'J855017597222',
        tripleCheckPassed: false,
      }),
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: cashierCtx,
      nowMs: NOW_MS,
    });
    expect(mismatch?.reasonCode).toBe('BARCODE_MISMATCH');
    expect(mismatch?.nextAction.code).toBe('RESCAN_WAYBILL');

    const unlinked = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        saleId: null,
        invoiceNumber: null,
        saleStatus: null,
        saleDeliveryStatus: null,
        reviewStatus: 'APPROVED',
      }),
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: warehouseCtx,
      nowMs: NOW_MS,
    });
    expect(unlinked?.reasonCode).toBe('UNLINKED_WAYBILL');
    expect(unlinked?.nextAction.code).toBe('LINK_INVOICE');

    const variance = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        reconciliationStatus: 'VARIANCE_FLAGGED',
        saleDeliveryStatus: 'DELIVERED',
      }),
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(variance?.reasonCode).toBe('VARIANCE_FLAGGED');
    expect(variance?.nextAction.code).toBe('RESOLVE_VARIANCE');

    const disputed = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        reconciliationStatus: 'DISPUTED',
        saleDeliveryStatus: 'DELIVERED',
      }),
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(disputed?.reasonCode).toBe('COD_DISPUTED');
    expect(disputed?.nextAction.code).toBe('RESOLVE_DISPUTE');

    const deliveredUnpaidOverdue = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        saleDeliveryStatus: 'DELIVERED',
        shipDate: '2026-12-05',
      }),
      saleUpdatedAt: '2026-12-06T08:00:00.000Z',
      saleOutstandingUsd: 11.71,
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: cashierCtx,
      nowMs: NOW_MS,
    });
    expect(deliveredUnpaidOverdue?.reasonCode).toBe('DELIVERED_UNPAID_OVERDUE');
    expect(deliveredUnpaidOverdue?.ageDays).toBe(9);
    expect(deliveredUnpaidOverdue?.nextAction.code).toBe('SETTLE_PAYOUT');

    const inTransitOverdue = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({
        saleDeliveryStatus: 'IN_TRANSIT',
        shipDate: '2026-12-04',
      }),
      saleUpdatedAt: '2026-12-04T08:00:00.000Z',
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(inTransitOverdue?.reasonCode).toBe('IN_TRANSIT_OVERDUE');
    expect(inTransitOverdue?.ageDays).toBe(11);
    expect(inTransitOverdue?.nextAction.code).toBe('MARK_DELIVERED');
  });

  it('respects configurable N-day thresholds strictly (> N days) and excludes written-off/settled sales', () => {
    const exactly7Days = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({ saleDeliveryStatus: 'DELIVERED' }),
      saleUpdatedAt: '2026-12-08T12:00:00.000Z',
      saleOutstandingUsd: 11.71,
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(exactly7Days).toBeNull();

    const custom3Days = evaluateShipmentForExceptionQueue({
      shipment: makeShipment({ saleDeliveryStatus: 'DELIVERED' }),
      saleUpdatedAt: '2026-12-08T12:00:00.000Z',
      saleOutstandingUsd: 11.71,
      thresholds: { deliveredUnpaidOverdueDays: 3, inTransitOverdueDays: 3 },
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(custom3Days?.reasonCode).toBe('DELIVERED_UNPAID_OVERDUE');

    const writtenOff = evaluateUnshippedCodSaleForExceptionQueue({
      sale: {
        id: 'sale-wo',
        invoice_number: 'INV-WO',
        status: 'COD',
        delivery_status: 'DELIVERED',
        outstanding_usd: 0,
        written_off_at: '2026-12-10T00:00:00.000Z',
        updated_at: '2026-12-01T00:00:00.000Z',
      },
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(writtenOff).toBeNull();
  });

  it('enforces permission-aware next actions for manager vs cashier vs warehouse', () => {
    expect(COURIER_EXCEPTION_REASON_CODES).toHaveLength(9);
    expect(COURIER_EXCEPTION_REASON_CODES).toContain('COD_NO_WAYBILL');

    // Manager (`cod.variance.approve`) can approve AI & resolve variance/dispute
    expect(buildExceptionNextAction('AI_UNSURE', managerCtx).allowed).toBe(true);
    expect(buildExceptionNextAction('VARIANCE_FLAGGED', managerCtx).allowed).toBe(true);
    expect(buildExceptionNextAction('COD_DISPUTED', managerCtx).allowed).toBe(true);

    // Cashier (`pos.access` + `cod.waybill.manage`, no `cod.variance.approve`)
    expect(buildExceptionNextAction('AI_UNSURE', cashierCtx).allowed).toBe(false);
    expect(buildExceptionNextAction('VARIANCE_FLAGGED', cashierCtx).allowed).toBe(false);
    expect(buildExceptionNextAction('COD_DISPUTED', cashierCtx).allowed).toBe(false);
    expect(buildExceptionNextAction('UNLINKED_WAYBILL', cashierCtx).allowed).toBe(true);
    expect(buildExceptionNextAction('DUPLICATE_AWB_ATTEMPT', cashierCtx).allowed).toBe(true);
    expect(
      buildExceptionNextAction('IN_TRANSIT_OVERDUE', cashierCtx, {
        saleSellerId: cashierCtx.actorProfileId,
      }).allowed,
    ).toBe(true);
    expect(
      buildExceptionNextAction('IN_TRANSIT_OVERDUE', cashierCtx, {
        saleSellerId: '99999999-9999-4999-8999-999999999999',
      }).allowed,
    ).toBe(false);
    expect(
      buildExceptionNextAction('COD_NO_WAYBILL', cashierCtx, {
        saleSellerId: cashierCtx.actorProfileId,
      }).allowed,
    ).toBe(true);
    expect(
      buildExceptionNextAction('COD_NO_WAYBILL', cashierCtx, {
        saleSellerId: '99999999-9999-4999-8999-999999999999',
      }).allowed,
    ).toBe(false);

    // Warehouse (`cod.waybill.manage`, no `pos.access`, no `cod.variance.approve`)
    expect(buildExceptionNextAction('UNLINKED_WAYBILL', warehouseCtx).allowed).toBe(true);
    expect(buildExceptionNextAction('BARCODE_MISMATCH', warehouseCtx).allowed).toBe(true);
    expect(
      buildExceptionNextAction('BARCODE_MISMATCH', warehouseCtx, {
        saleSellerId: cashierCtx.actorProfileId,
      }).allowed,
    ).toBe(false);
    expect(buildExceptionNextAction('AI_UNSURE', warehouseCtx).allowed).toBe(false);
    expect(buildExceptionNextAction('IN_TRANSIT_OVERDUE', warehouseCtx).allowed).toBe(false);
  });

  it('triggers COD_NO_WAYBILL for unshipped COD orders strictly past configurable noWaybillOverdueHours', () => {
    const freshSale = evaluateUnshippedCodSaleForExceptionQueue({
      sale: {
        id: 'sale-no-wb-fresh',
        invoice_number: 'INV-NO-WB-1',
        seller_id: cashierCtx.actorProfileId,
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        outstanding_usd: 15,
        total_khr: 61500,
        created_at: '2026-12-14T12:00:00.000Z', // exactly 24h at NOW_MS
      },
      thresholds: { ...DEFAULT_THRESHOLDS, noWaybillOverdueHours: 24 },
      permCtx: cashierCtx,
      nowMs: NOW_MS,
    });
    expect(freshSale).toBeNull();

    const overdueDefault = evaluateUnshippedCodSaleForExceptionQueue({
      sale: {
        id: 'sale-no-wb-25h',
        invoice_number: 'INV-NO-WB-2',
        seller_id: cashierCtx.actorProfileId,
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        outstanding_usd: 15,
        total_khr: 61500,
        created_at: '2026-12-14T10:30:00.000Z', // 25.5h old
      },
      thresholds: DEFAULT_THRESHOLDS,
      permCtx: cashierCtx,
      nowMs: NOW_MS,
    });
    expect(overdueDefault?.reasonCode).toBe('COD_NO_WAYBILL');
    expect(overdueDefault?.ageHours).toBe(25);
    expect(overdueDefault?.nextAction).toMatchObject({
      code: 'UPLOAD_WAYBILL',
      allowed: true,
    });

    const overdueCustom6h = evaluateUnshippedCodSaleForExceptionQueue({
      sale: {
        id: 'sale-no-wb-8h',
        invoice_number: 'INV-NO-WB-3',
        seller_id: cashierCtx.actorProfileId,
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        outstanding_usd: 20,
        total_khr: 82000,
        created_at: '2026-12-15T04:00:00.000Z', // 8h old
      },
      thresholds: { ...DEFAULT_THRESHOLDS, noWaybillOverdueHours: 6 },
      permCtx: managerCtx,
      nowMs: NOW_MS,
    });
    expect(overdueCustom6h?.reasonCode).toBe('COD_NO_WAYBILL');
    expect(overdueCustom6h?.ageHours).toBe(8);
  });
});
