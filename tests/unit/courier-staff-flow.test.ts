import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import enMessages from '@/messages/en.json';
import type { Messages } from '@/src/i18n';
import {
  buildWeeklyCloseBatchPlan,
  getInTransitActionAvailability,
  partitionShipmentsForWeeklyClose,
} from '@/src/lib/utils/courierDisplayStatus';
import { CourierPayoutBatchDetailModal } from '@/src/modules/sales/CourierPayoutBatchDetailModal';
import { CourierPayoutImportModal } from '@/src/modules/sales/CourierPayoutImportModal';
import { CourierVarianceResolveModal } from '@/src/modules/sales/CourierVarianceResolveModal';
import { WaybillAttachModal } from '@/src/modules/sales/WaybillAttachModal';
import type {
  CourierFeeRuleRecord,
  CourierPayoutBatchRecord,
  CourierShipmentRecord,
  CourierVarianceResolutionRecord,
  PaymentMethodRecord,
  ShippingProviderRecord,
} from '@/src/types/domain';

const TEST_MESSAGES: Messages = enMessages;

const TEST_COURIERS: ShippingProviderRecord[] = [
  {
    id: 'sp-jte',
    code: 'JTE',
    nameEn: 'J&T Express',
    nameKm: 'J&T Express',
    phone: null,
    email: null,
    notes: null,
    awbPattern: '^J[0-9]{10,15}$',
    isActive: true,
  },
];

const TEST_FEE_RULES: CourierFeeRuleRecord[] = [
  {
    id: 'rule-1',
    shippingProviderId: 'sp-jte',
    ruleName: 'J&T Standard 1% CEIL 100',
    feePct: 1,
    roundingStepKhr: 100,
    roundingMode: 'CEIL',
    minFeeKhr: 0,
    maxFeeKhr: null,
    toleranceKhr: 100,
    effectiveFrom: '2026-12-01',
    isActive: true,
  },
];

const TEST_PAYMENT_METHODS: PaymentMethodRecord[] = [
  {
    id: 'pm-aba',
    code: 'ABA_KHQR',
    nameEn: 'ABA Bank',
    nameKm: 'ABA Bank',
    methodType: 'BANK_TRANSFER',
    ledgerAccountCode: '1020',
    affectsCashSession: false,
    supportsUsd: true,
    supportsKhr: true,
    isSystem: true,
    isActive: true,
  },
];

function makeShipment(overrides: Partial<CourierShipmentRecord> = {}): CourierShipmentRecord {
  return {
    id: 'sh-1',
    shippingProviderId: 'sp-jte',
    providerCode: 'JTE',
    providerNameEn: 'J&T Express',
    providerNameKm: 'J&T Express',
    saleId: 'sale-1',
    invoiceNumber: 'INV-2026-0001',
    saleStatus: 'COD',
    saleDeliveryStatus: 'DELIVERED',
    saleAmountCollectedAt: null,
    awbNumber: 'J01438165915',
    waybillSortingCode: null,
    fbPageName: null,
    shipDate: '2026-12-05',
    labelPrintedAt: null,
    hubCode: null,
    serviceCode: null,
    deliveryBranch: null,
    branchPhone: null,
    recipientNameWaybill: 'Sokha',
    recipientPhoneWaybill: '092741806',
    recipientAddressWaybill: null,
    senderInfoWaybill: null,
    shippingFeePaymentType: 'PP_CASH',
    weightKg: 1,
    deliveryFeeKhr: 6000,
    codAmountKhr: 50000,
    codAmountUsd: 12.2,
    courierFxRate: null,
    retailproFxRateSnapshot: 4100,
    expectedCourierFeeKhr: 500,
    actualCourierFeeKhr: null,
    netPayoutKhr: 49500,
    payoutDate: null,
    source: 'AI',
    barcodeTopAwb: 'J01438165915',
    barcodeBottomAwb: 'J01438165915',
    tripleCheckPassed: true,
    reviewStatus: 'LINKED',
    reconciliationStatus: 'UNRECONCILED',
    payoutBatchId: null,
    shortageAmountKhr: 0,
    varianceReason: null,
    aiConfidence: 0.94,
    aiRawJson: null,
    waybillImageFileId: null,
    notes: null,
    createdBy: 'u-1',
    createdAt: '2026-12-05T08:00:00Z',
    updatedAt: '2026-12-05T08:00:00Z',
    ...overrides,
  };
}

describe('Phase B Staff Flow — Waybill Attach, Delivery Actions & Weekly Finance Close', () => {
  it('B2 & B5: WaybillAttachModal hides manual COD override and manual review/reconciliation selects for non-admin staff, while keeping them for Admin', () => {
    const messages = TEST_MESSAGES;
    const shipment = makeShipment({
      reviewStatus: 'DRAFT_AI',
      reconciliationStatus: 'UNRECONCILED',
    });
    const codSale = {
      id: 'sale-1',
      invoice_number: 'INV-2026-0001',
      status: 'COD',
      customer_name_snapshot: 'Sokha',
      customer_phone_snapshot: '092741806',
      customer_address_snapshot: null,
      fx_rate_snapshot: 4100,
      total_usd: 12.2,
      total_khr: 50000,
      delivery_status: 'IN_TRANSIT',
    };

    const staffHtml = renderToStaticMarkup(
      React.createElement(WaybillAttachModal, {
        isOpen: true,
        sale: codSale,
        couriers: TEST_COURIERS,
        feeRules: TEST_FEE_RULES,
        initialShipment: shipment,
        accessToken: null,
        locale: 'en',
        messages,
        isAdmin: false,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );

    // Non-admin UI must show single status preview, and MUST NOT expose manual COD override or MATCHED/DISPUTED/REJECTED selects
    expect(staffHtml).toContain(messages.phase5.waybillSingleStatusLabel);
    expect(staffHtml).not.toContain('Reason for overriding invoice COD amount');
    expect(staffHtml).not.toContain('value="MATCHED"');
    expect(staffHtml).not.toContain('value="DISPUTED"');
    expect(staffHtml).not.toContain('value="REJECTED"');

    const adminHtml = renderToStaticMarkup(
      React.createElement(WaybillAttachModal, {
        isOpen: true,
        sale: codSale,
        couriers: TEST_COURIERS,
        feeRules: TEST_FEE_RULES,
        initialShipment: shipment,
        accessToken: null,
        locale: 'en',
        messages,
        isAdmin: true,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );

    expect(adminHtml).toContain('Reason for overriding invoice COD amount');
    expect(adminHtml).toContain('value="MATCHED"');
    expect(adminHtml).toContain('value="DISPUTED"');
  });

  it('B3: IN_TRANSIT delivery actions expose Delivered + Failed/Returned and respect existing transition blocks', () => {
    const inTransit = getInTransitActionAvailability('COD', 'IN_TRANSIT');
    expect(inTransit.canMarkDelivered).toBe(true);
    expect(inTransit.canMarkFailed).toBe(true);
    expect(inTransit.canMarkReturned).toBe(true);

    const returned = getInTransitActionAvailability('COD', 'RETURNED');
    expect(returned.canMarkDelivered).toBe(false);
    expect(returned.canMarkFailed).toBe(false);
    expect(returned.canMarkReturned).toBe(false);

    const voided = getInTransitActionAvailability('VOIDED', 'IN_TRANSIT');
    expect(voided.canMarkDelivered).toBe(false);
    expect(voided.canMarkFailed).toBe(false);
    expect(voided.canMarkReturned).toBe(false);
  });

  it('B4: Weekly Finance Close partitions delivered unpaid parcels cleanly, handles 1-press close within tolerance, and separates out-of-tolerance variance gated by permission + reason', () => {
    const readyA = makeShipment({
      id: 'sh-ready-1',
      awbNumber: 'J01438160001',
      codAmountKhr: 50000,
      expectedCourierFeeKhr: 500,
      netPayoutKhr: 49500,
      saleDeliveryStatus: 'DELIVERED',
      reviewStatus: 'LINKED',
      reconciliationStatus: 'UNRECONCILED',
    });
    const readyB = makeShipment({
      id: 'sh-ready-2',
      awbNumber: 'J01438160002',
      codAmountKhr: 40000,
      expectedCourierFeeKhr: 400,
      netPayoutKhr: 39600,
      saleDeliveryStatus: 'DELIVERED',
      reviewStatus: 'APPROVED',
      reconciliationStatus: 'UNRECONCILED',
    });
    const needsRescan = makeShipment({
      id: 'sh-rescan',
      awbNumber: 'J01438160003',
      saleDeliveryStatus: 'DELIVERED',
      reviewStatus: 'NEEDS_RESCAN',
    });
    const inTransit = makeShipment({
      id: 'sh-transit',
      awbNumber: 'J01438160004',
      saleDeliveryStatus: 'IN_TRANSIT',
      reviewStatus: 'LINKED',
    });
    const alreadySettled = makeShipment({
      id: 'sh-settled',
      awbNumber: 'J01438160005',
      saleDeliveryStatus: 'DELIVERED',
      reconciliationStatus: 'SETTLED',
      payoutBatchId: 'batch-1',
    });

    const partition = partitionShipmentsForWeeklyClose(
      [readyA, readyB, needsRescan, inTransit, alreadySettled],
      {
        feePct: 1,
        roundingStepKhr: 100,
        roundingMode: 'CEIL',
        toleranceKhr: 100,
      },
    );

    expect(partition.readyShipments.map((r) => r.shipment.id)).toEqual([
      'sh-ready-1',
      'sh-ready-2',
    ]);
    expect(partition.exceptionShipments.map((r) => r.shipment.id)).toEqual([
      'sh-rescan',
      'sh-transit',
    ]);

    const selectedIds = new Set(['sh-ready-1', 'sh-ready-2']);

    // 1. Exact / within-tolerance transfer (89,100 KHR expected, courier transferred 89,000 KHR -> diff -100 within tolerance 100)
    const withinPlan = buildWeeklyCloseBatchPlan({
      readyItems: partition.readyShipments,
      selectedIds,
      transferredAmountKhr: 89000,
      toleranceKhr: 100,
      canApproveVariance: false,
      varianceReason: '',
    });
    expect(withinPlan.expectedNetTotalKhr).toBe(89100);
    expect(withinPlan.totalDiffKhr).toBe(-100);
    expect(withinPlan.isOutsideTolerance).toBe(false);
    expect(withinPlan.outsideToleranceItems).toHaveLength(0);
    expect(withinPlan.acknowledgeVariance).toBe(false);
    expect(withinPlan.canSubmit).toBe(true);
    for (const item of withinPlan.itemsPayload) {
      expect(item.reportedNetPaidKhr).toBe(item.reportedCodKhr - item.reportedCourierFeeKhr);
    }

    // 2. Outside tolerance (-2,000 KHR shortage) without variance permission -> blocked
    const deniedPlan = buildWeeklyCloseBatchPlan({
      readyItems: partition.readyShipments,
      selectedIds,
      transferredAmountKhr: 87100,
      toleranceKhr: 100,
      canApproveVariance: false,
      varianceReason: 'Short payout by courier',
    });
    expect(deniedPlan.isOutsideTolerance).toBe(true);
    expect(deniedPlan.outsideToleranceItems).toHaveLength(1);
    expect(deniedPlan.outsideToleranceItems[0]!.shipmentId).toBe('sh-ready-2');
    expect(deniedPlan.outsideToleranceItems[0]!.varianceKhr).toBe(-2000);
    expect(deniedPlan.acknowledgeVariance).toBe(true);
    expect(deniedPlan.canSubmit).toBe(false);
    expect(deniedPlan.blockReasonCode).toBe('PERMISSION_REQUIRED');

    // 3. Outside tolerance with permission but missing reason -> blocked
    const missingReasonPlan = buildWeeklyCloseBatchPlan({
      readyItems: partition.readyShipments,
      selectedIds,
      transferredAmountKhr: 87100,
      toleranceKhr: 100,
      canApproveVariance: true,
      varianceReason: '',
    });
    expect(missingReasonPlan.canSubmit).toBe(false);
    expect(missingReasonPlan.blockReasonCode).toBe('REASON_REQUIRED');

    // 4. Outside tolerance with cod.variance.approve + reason -> allowed with net = cod - fee invariant
    const approvedVariancePlan = buildWeeklyCloseBatchPlan({
      readyItems: partition.readyShipments,
      selectedIds,
      transferredAmountKhr: 87100,
      toleranceKhr: 100,
      canApproveVariance: true,
      varianceReason: 'Deducted extra return fee agreed by manager',
    });
    expect(approvedVariancePlan.canSubmit).toBe(true);
    expect(approvedVariancePlan.acknowledgeVariance).toBe(true);
    const totalPayloadNet = approvedVariancePlan.itemsPayload.reduce(
      (s, i) => s + i.reportedNetPaidKhr,
      0,
    );
    expect(totalPayloadNet).toBe(87100);
  });

  it('B4 & B5: CourierPayoutImportModal renders Weekly Finance Close view with Needs Attention separation and Close Account action', () => {
    const messages = TEST_MESSAGES;
    const html = renderToStaticMarkup(
      React.createElement(CourierPayoutImportModal, {
        open: true,
        accessToken: null,
        locale: 'en',
        messages,
        couriers: TEST_COURIERS,
        paymentMethods: TEST_PAYMENT_METHODS,
        openCashSessions: [],
        feeRules: TEST_FEE_RULES,
        canApproveVariance: false,
        initialMode: 'CLOSE',
        initialShipments: [
          makeShipment({ id: 'sh-deliv', awbNumber: 'J01438160001' }),
          makeShipment({
            id: 'sh-flag',
            awbNumber: 'J01438160002',
            reconciliationStatus: 'VARIANCE_FLAGGED',
          }),
        ],
        onClose: () => undefined,
        onSettled: () => undefined,
      }),
    );

    expect(html).toContain(messages.phase5.financeCloseTab);
    expect(html).toContain(messages.phase5.financeExcelTab);
    expect(html).toContain(messages.phase5.financeTransferredAmountLabel);
    expect(html).toContain(messages.phase5.financeNeedsAttentionTitle);
    expect(html).toContain(messages.phase5.financeCloseAccountBtn);
    expect(html).toContain('J01438160001');
    expect(html).toContain('J01438160002');
  });

  it('C3: WaybillAttachModal allows Manager with canApproveVariance to approve DRAFT_AI/NEEDS_RESCAN waybills while keeping raw Admin controls hidden', () => {
    const messages = TEST_MESSAGES;
    const pendingAiShipment = makeShipment({
      reviewStatus: 'NEEDS_RESCAN',
      reconciliationStatus: 'UNRECONCILED',
    });
    const codSale = {
      id: 'sale-1',
      invoice_number: 'INV-2026-0001',
      status: 'COD',
      customer_name_snapshot: 'Sokha',
      customer_phone_snapshot: '092741806',
      customer_address_snapshot: null,
      fx_rate_snapshot: 4100,
      total_usd: 12.2,
      total_khr: 50000,
      delivery_status: 'IN_TRANSIT',
    };

    const managerHtml = renderToStaticMarkup(
      React.createElement(WaybillAttachModal, {
        isOpen: true,
        sale: codSale,
        couriers: TEST_COURIERS,
        feeRules: TEST_FEE_RULES,
        initialShipment: pendingAiShipment,
        accessToken: null,
        locale: 'en',
        messages,
        isAdmin: false,
        canApproveVariance: true,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );

    const normalizeHtml = (html: string) => html.replace(/&amp;/g, '&');

    expect(normalizeHtml(managerHtml)).toContain(messages.phase5.approveWaybillBtn);
    expect(managerHtml).not.toContain('Reason for overriding invoice COD amount');
    expect(managerHtml).not.toContain('value="MATCHED"');
    expect(managerHtml).not.toContain('value="DISPUTED"');

    const staffHtml = renderToStaticMarkup(
      React.createElement(WaybillAttachModal, {
        isOpen: true,
        sale: codSale,
        couriers: TEST_COURIERS,
        feeRules: TEST_FEE_RULES,
        initialShipment: pendingAiShipment,
        accessToken: null,
        locale: 'en',
        messages,
        isAdmin: false,
        canApproveVariance: false,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );
    expect(normalizeHtml(staffHtml)).not.toContain(messages.phase5.approveWaybillBtn);

    const linkedHtml = renderToStaticMarkup(
      React.createElement(WaybillAttachModal, {
        isOpen: true,
        sale: codSale,
        couriers: TEST_COURIERS,
        feeRules: TEST_FEE_RULES,
        initialShipment: makeShipment({ reviewStatus: 'LINKED' }),
        accessToken: null,
        locale: 'en',
        messages,
        isAdmin: false,
        canApproveVariance: true,
        onClose: () => undefined,
        onSaved: () => undefined,
      }),
    );
    expect(normalizeHtml(linkedHtml)).not.toContain(messages.phase5.approveWaybillBtn);
  });

  it('C1 & C3: CourierVarianceResolveModal and CourierPayoutBatchDetailModal render summary, resolution options, history, and batch parcels', () => {
    const messages = TEST_MESSAGES;
    const flaggedShipment = makeShipment({
      reconciliationStatus: 'VARIANCE_FLAGGED',
      shortageAmountKhr: 5000,
      reportedNetPaidKhr: 44500,
      varianceReason: 'COD_MISMATCH',
    });
    const historyRecord: CourierVarianceResolutionRecord = {
      id: 'res-1',
      idempotencyKey: 'var-1',
      shipmentId: flaggedShipment.id,
      saleId: 'sale-1',
      resolution: 'DISPUTE',
      note: 'Branch checking shortage receipt',
      resolutionDate: '2026-12-09',
      fxRateSnapshot: 4100,
      resolvedAmountKhr: 0,
      resolvedAmountUsd: 0,
      remainingShortageKhr: 5000,
      remainingOutstandingUsd: 1.22,
      previousReconciliationStatus: 'VARIANCE_FLAGGED',
      resultingReconciliationStatus: 'DISPUTED',
      paymentMethodId: null,
      cashSessionId: null,
      paymentId: null,
      journalEntryId: null,
      resolvedBy: 'u-mgr',
      resolvedAt: '2026-12-09T08:00:00Z',
      resolvedByNameEn: 'Finance Manager',
    };

    const resolveHtml = renderToStaticMarkup(
      React.createElement(CourierVarianceResolveModal, {
        open: true,
        shipment: flaggedShipment,
        accessToken: null,
        locale: 'en',
        messages,
        paymentMethods: TEST_PAYMENT_METHODS,
        openCashSessions: [],
        initialHistory: [historyRecord],
        onClose: () => undefined,
        onResolved: () => undefined,
      }),
    );

    expect(resolveHtml).toContain(messages.phase5.resolveVarianceModalTitle);
    expect(resolveHtml).toContain(messages.phase5.resolutionReceivedLater);
    expect(resolveHtml).toContain(messages.phase5.resolutionWriteOff);
    expect(resolveHtml).toContain(messages.phase5.resolutionDispute);
    expect(resolveHtml).toContain('Branch checking shortage receipt');
    expect(resolveHtml).toContain('Finance Manager');
    expect(resolveHtml).toContain('5,000 KHR');

    const batch: CourierPayoutBatchRecord = {
      id: 'batch-1',
      batchNumber: 'CPB-20261209-001',
      shippingProviderId: 'sp-jte',
      payoutDate: '2026-12-09',
      paymentMethodId: 'pm-aba',
      paymentMethodCode: 'ABA_KHQR',
      paymentMethodNameEn: 'ABA Bank',
      cashSessionId: null,
      courierFxRate: 4100,
      sourceFilename: 'weekly-close.xlsx',
      totalShipments: 1,
      totalCodKhr: 50000,
      totalCourierFeeKhr: 500,
      totalNetPayoutKhr: 49500,
      totalSettledUsd: 12.07,
      notes: 'Settled on Tuesday',
      settledBy: 'u-mgr',
      settledAt: '2026-12-09T09:00:00Z',
    };

    const batchHtml = renderToStaticMarkup(
      React.createElement(CourierPayoutBatchDetailModal, {
        open: true,
        batchId: batch.id,
        accessToken: null,
        locale: 'en',
        messages,
        initialBatch: batch,
        initialShipments: [makeShipment({ payoutBatchId: 'batch-1', reconciliationStatus: 'SETTLED' })],
        onClose: () => undefined,
      }),
    );

    expect(batchHtml).toContain(messages.phase5.batchDetailModalTitle);
    expect(batchHtml).toContain('CPB-20261209-001');
    expect(batchHtml).toContain('J01438165915');
    expect(batchHtml).toContain('Settled on Tuesday');
  });
});
