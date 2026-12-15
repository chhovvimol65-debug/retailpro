import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import enMessages from '@/messages/en.json';
import kmMessages from '@/messages/km.json';
import {
  buildCourierTrackingWorkbookBuffer,
  classifyPayoutImportRows,
  COURIER_TRACKING_EXCEL_HEADERS,
  COURIER_TRACKING_EXCEL_SUBTITLE,
  COURIER_TRACKING_EXCEL_TITLE,
  computeCourierDashboardAnalytics,
  computeExpectedCourierFeeKhr,
  computeNetPayoutKhr,
  DEFAULT_JT_FEE_RULE,
  evaluatePayoutBatchTolerance,
  formatCourierStatusDisplay,
  formatWeightKgLabel,
  isPayoutPaidStatusText,
  isValidAwbForProviderPattern,
  isValidJtAwbFormat,
  MAX_PAYOUT_IMPORT_FILE_BYTES,
  normalizeAwbNumber,
  normalizeCambodianPhone,
  parseJtPayoutWorkbookBuffer,
  type PayoutReconcileToleranceShipment,
  rankCandidateSalesForWaybill,
  type ShipmentMatchForReconciliation,
  scoreWaybillInvoiceMatch,
  validatePayoutImportWorkbookFile,
  validateWaybillScanImagePayload,
  validateWaybillTripleCheck,
  WAYBILL_SCAN_MAX_BYTES,
} from '@/src/lib/utils/courierShipments';
import {
  courierShipmentCreateSchema,
  courierShipmentUpdateSchema,
} from '@/src/lib/validation/schemas';
import { normalizeExtractedWaybillPayload } from '@/src/modules/sales/waybill-ai';
import type { CourierShipmentRecord } from '@/src/types/domain';

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    keys.push(path);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v as Record<string, unknown>, path));
    }
  }
  return keys.sort();
}

describe('Courier Shipments — AWB Normalization & Triple-Check', () => {
  it('normalizes whitespace and case for scanned and typed AWBs', () => {
    expect(normalizeAwbNumber('  j0143 8165 915 \n')).toBe('J01438165915');
    expect(isValidJtAwbFormat('j01438165915')).toBe(true);
    expect(isValidJtAwbFormat('ABC123')).toBe(false);
  });

  it('passes tripleCheckPassed when primary, top, and bottom AWBs all match', () => {
    const res = validateWaybillTripleCheck({
      awbNumber: ' j01438165915 ',
      barcodeTopAwb: 'J01438165915',
      barcodeBottomAwb: 'j01438165915',
    });
    expect(res).toEqual({
      valid: true,
      tripleCheckPassed: true,
      normalizedAwb: 'J01438165915',
      normalizedTop: 'J01438165915',
      normalizedBottom: 'J01438165915',
      reason: 'OK',
    });
  });

  it('allows manual-only or partial scan with tripleCheckPassed=false, and rejects mismatches', () => {
    const manualOnly = validateWaybillTripleCheck({
      awbNumber: 'J01438165915',
    });
    expect(manualOnly.valid).toBe(true);
    expect(manualOnly.tripleCheckPassed).toBe(false);

    const topMismatch = validateWaybillTripleCheck({
      awbNumber: 'J01438165915',
      barcodeTopAwb: 'J01438165999',
      barcodeBottomAwb: 'J01438165915',
    });
    expect(topMismatch.valid).toBe(false);
    expect(topMismatch.reason).toBe('TOP_AWB_MISMATCH');

    const bottomMismatch = validateWaybillTripleCheck({
      awbNumber: 'J01438165915',
      barcodeTopAwb: 'J01438165915',
      barcodeBottomAwb: 'J01438165000',
    });
    expect(bottomMismatch.valid).toBe(false);
    expect(bottomMismatch.reason).toBe('BOTTOM_AWB_MISMATCH');
  });
});

describe('Courier Shipments — J&T 1% Fee & Net Payout Math', () => {
  it('computes 1% CEIL to nearest 100 KHR matching real J&T reconciliation rows', () => {
    expect(computeExpectedCourierFeeKhr(50_000, DEFAULT_JT_FEE_RULE)).toBe(500);
    expect(computeExpectedCourierFeeKhr(44_000, DEFAULT_JT_FEE_RULE)).toBe(500);
    expect(computeExpectedCourierFeeKhr(54_000, DEFAULT_JT_FEE_RULE)).toBe(600);
    expect(computeExpectedCourierFeeKhr(48_000, DEFAULT_JT_FEE_RULE)).toBe(500);
    expect(computeExpectedCourierFeeKhr(0, DEFAULT_JT_FEE_RULE)).toBe(0);
  });

  it('supports ROUND, FLOOR, minFeeKhr, and maxFeeKhr rules cleanly', () => {
    expect(
      computeExpectedCourierFeeKhr(44_000, {
        feePct: 1,
        roundingStepKhr: 100,
        roundingMode: 'FLOOR',
      }),
    ).toBe(400);

    expect(
      computeExpectedCourierFeeKhr(44_000, {
        feePct: 1,
        roundingStepKhr: 100,
        roundingMode: 'ROUND',
        minFeeKhr: 1000,
      }),
    ).toBe(1000);

    expect(
      computeExpectedCourierFeeKhr(500_000, {
        feePct: 1,
        roundingStepKhr: 100,
        roundingMode: 'CEIL',
        maxFeeKhr: 3000,
      }),
    ).toBe(3000);
  });

  it('computes net payout without subtracting prepaid delivery fees (PP_CASH)', () => {
    // Label sample: PP_CASH = 6200, COD = 48000, fee = 500 => net = 47500
    expect(computeNetPayoutKhr(48_000, 500)).toBe(47_500);
    expect(computeNetPayoutKhr(0, 0)).toBe(0);
    expect(formatWeightKgLabel(1)).toBe('1KG');
    expect(formatWeightKgLabel(1.5)).toBe('1.5KG');
    expect(formatWeightKgLabel(null)).toBe('');
  });
});

describe('Courier Shipments — Bilingual 14-Column Excel Export & i18n Parity', () => {
  it('generates a valid XLSX workbook matching the 14-column J&T reconciliation template', async () => {
    const sampleRows: CourierShipmentRecord[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        shippingProviderId: '22222222-2222-4222-8222-222222222222',
        providerCode: 'JTE',
        saleId: '33333333-3333-4333-8333-333333333333',
        invoiceNumber: 'INV-2026-00010',
        awbNumber: 'J01380134348',
        waybillSortingCode: 'B02-217-803',
        fbPageName: 'RetailPro Page',
        shipDate: '2026-06-29',
        labelPrintedAt: null,
        hubCode: 'KZCDP01',
        serviceCode: 'EZ',
        deliveryBranch: null,
        branchPhone: null,
        recipientNameWaybill: 'B Chan',
        recipientPhoneWaybill: '098899663',
        recipientAddressWaybill: 'Phnom Penh',
        senderInfoWaybill: null,
        shippingFeePaymentType: 'PP_CASH',
        weightKg: 1,
        deliveryFeeKhr: 6200,
        codAmountKhr: 50000,
        codAmountUsd: 12.2,
        courierFxRate: 4100,
        retailproFxRateSnapshot: 4100,
        expectedCourierFeeKhr: 500,
        actualCourierFeeKhr: 500,
        netPayoutKhr: 49500,
        payoutDate: '2026-06-30',
        source: 'SCAN',
        barcodeTopAwb: 'J01380134348',
        barcodeBottomAwb: 'J01380134348',
        tripleCheckPassed: true,
        reviewStatus: 'LINKED',
        reconciliationStatus: 'SETTLED',
        notes: null,
        createdBy: null,
        createdAt: '2026-06-29T08:00:00Z',
        updatedAt: '2026-06-30T10:00:00Z',
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        shippingProviderId: '22222222-2222-4222-8222-222222222222',
        providerCode: 'JTE',
        saleId: null,
        awbNumber: 'J01438165999',
        waybillSortingCode: 'A21-185-203',
        fbPageName: null,
        shipDate: '2026-12-03',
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
        deliveryFeeKhr: 6200,
        codAmountKhr: 0,
        codAmountUsd: 0,
        courierFxRate: null,
        retailproFxRateSnapshot: 4100,
        expectedCourierFeeKhr: 0,
        actualCourierFeeKhr: null,
        netPayoutKhr: 0,
        payoutDate: null,
        source: 'MANUAL',
        barcodeTopAwb: null,
        barcodeBottomAwb: null,
        tripleCheckPassed: false,
        reviewStatus: 'APPROVED',
        reconciliationStatus: 'UNRECONCILED',
        notes: null,
        createdBy: null,
        createdAt: '2026-12-03T09:00:00Z',
        updatedAt: '2026-12-03T09:00:00Z',
      },
    ];

    const buffer = await buildCourierTrackingWorkbookBuffer({ rows: sampleRows });
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

    const sheet = workbook.getWorksheet('COD Tracking');
    expect(sheet).toBeDefined();
    expect(sheet!.getRow(1).getCell(1).value).toBe(COURIER_TRACKING_EXCEL_TITLE);
    expect(sheet!.getRow(2).getCell(1).value).toBe(COURIER_TRACKING_EXCEL_SUBTITLE);

    const headerValues = COURIER_TRACKING_EXCEL_HEADERS.map((_, idx) =>
      sheet!.getRow(3).getCell(idx + 1).value,
    );
    expect(headerValues).toEqual([...COURIER_TRACKING_EXCEL_HEADERS]);

    const paidRow = sheet!.getRow(4);
    expect(paidRow.getCell(4).value).toBe('J01380134348');
    expect(paidRow.getCell(8).value).toBe('1KG');
    expect(paidRow.getCell(9).value).toBe(6200);
    expect(paidRow.getCell(10).value).toBe(50000);
    expect(paidRow.getCell(11).value).toBe(500);
    expect(paidRow.getCell(12).value).toBe(49500);
    expect(paidRow.getCell(12).numFmt).toBe('#,##0 "Riels"');
    expect(paidRow.getCell(14).value).toBe('បង់រួច (Paid)');
    expect((paidRow.getCell(14).fill as { fgColor?: { argb?: string } }).fgColor?.argb).toBe(
      'FFE2EFDA',
    );

    const prepaidRow = sheet!.getRow(5);
    expect(prepaidRow.getCell(10).value).toBe(0);
    expect(prepaidRow.getCell(14).value).toBe('បង់ថ្លៃដឹកមុន (Prepaid)');
    expect(formatCourierStatusDisplay({ reconciliationStatus: 'UNRECONCILED', codAmountKhr: 48000 })).toEqual({
      text: 'រង់ចាំ (Unpaid)',
      isPaid: false,
    });
  });

  it('preserves full deep key parity between messages/en.json and messages/km.json', () => {
    expect(collectKeys(kmMessages as unknown as Record<string, unknown>)).toEqual(
      collectKeys(enMessages as unknown as Record<string, unknown>),
    );
  });
});

describe('Courier Shipments Phase 2 — Phone Normalization, Invoice Auto-Match & AI Normalization', () => {
  it('normalizes Cambodian phone formats to 0-prefixed digits', () => {
    expect(normalizeCambodianPhone('+855 92 741 806')).toBe('092741806');
    expect(normalizeCambodianPhone('85592741806')).toBe('092741806');
    expect(normalizeCambodianPhone('092-741-806')).toBe('092741806');
    expect(normalizeCambodianPhone(null)).toBe('');
  });

  it('ranks candidate invoices by exact phone, COD amount, name overlap, and excludes VOIDED', () => {
    const sales = [
      {
        id: 'sale-voided',
        invoice_number: 'INV-VOID',
        status: 'VOIDED',
        customer_name_snapshot: 'Sok Dara',
        customer_phone_snapshot: '092741806',
        total_usd: 11.71,
        total_khr: 48000,
        created_at: '2026-12-03T09:00:00Z',
      },
      {
        id: 'sale-partial',
        invoice_number: 'INV-PARTIAL',
        status: 'COD',
        customer_name_snapshot: 'Dara',
        customer_phone_snapshot: '012999888',
        total_usd: 11.71,
        total_khr: 48000,
        created_at: '2026-12-03T08:00:00Z',
      },
      {
        id: 'sale-exact',
        invoice_number: 'INV-EXACT',
        status: 'COD',
        delivery_status: 'PENDING_DISPATCH',
        customer_name_snapshot: 'Sok Dara',
        customer_phone_snapshot: '092 741 806',
        total_usd: 11.71,
        total_khr: 48000,
        created_at: '2026-12-03T10:00:00Z',
      },
    ];

    const exactScore = scoreWaybillInvoiceMatch(
      {
        phone: '+855 92 741 806',
        recipientName: 'Sok Dara',
        codAmountKhr: 48000,
        shipDate: '2026-12-03',
      },
      sales[2]!,
    );
    expect(exactScore.score).toBe(100);
    expect(exactScore.matchReasons).toContain('PHONE_EXACT');
    expect(exactScore.matchReasons).toContain('AMOUNT_MATCH');
    expect(exactScore.matchReasons).toContain('NAME_MATCH');

    const ranked = rankCandidateSalesForWaybill(
      {
        phone: '+855 92 741 806',
        recipientName: 'Sok Dara',
        codAmountKhr: 48000,
        shipDate: '2026-12-03',
      },
      sales,
      5,
    );
    expect(ranked.map((r) => r.saleId)).toEqual(['sale-exact', 'sale-partial']);
  });

  it('normalizes AI-extracted J&T waybill JSON, keeps PP_CASH distinct from COD=0, and flags barcode mismatches', () => {
    const draft = normalizeExtractedWaybillPayload({
      awbNumber: ' j01438165915 ',
      barcodeTopAwb: 'J01438165915',
      barcodeBottomAwb: 'J01438165999',
      waybillSortingCode: 'B14-251-004',
      shipDate: '2026-12-03',
      shippingFeePaymentType: 'PP_CASH',
      deliveryFeeKhr: 6200,
      codAmountKhr: 0,
      branchPhone: '023999111',
      recipientPhoneWaybill: '092741806',
      confidence: 1.4,
      warnings: ['Slight glare near corner'],
    });

    expect(draft.awbNumber).toBe('J01438165915');
    expect(draft.shippingFeePaymentType).toBe('PP_CASH');
    expect(draft.deliveryFeeKhr).toBe(6200);
    expect(draft.codAmountKhr).toBe(0);
    expect(draft.branchPhone).toBe('023999111');
    expect(draft.recipientPhoneWaybill).toBe('092741806');
    expect(draft.confidence).toBe(1);
    expect(draft.warnings.length).toBe(2);
    expect(draft.warnings[1]).toContain('differs from bottom barcode');
  });
});

describe('Courier Shipments Phase 3 — J&T Excel Payout Parsing & Variance Classification', () => {
  it('detects paid vs unpaid/prepaid/failed statuses accurately', () => {
    expect(isPayoutPaidStatusText('Paid')).toBe(true);
    expect(isPayoutPaidStatusText('បង់រួច (Paid)')).toBe(true);
    expect(isPayoutPaidStatusText('Settled')).toBe(true);
    expect(isPayoutPaidStatusText('រង់ចាំ (Unpaid)')).toBe(false);
    expect(isPayoutPaidStatusText('Unpaid')).toBe(false);
    expect(isPayoutPaidStatusText('បង់ថ្លៃដឹកមុន (Prepaid)')).toBe(false);
    expect(isPayoutPaidStatusText('Delivery Failed')).toBe(false);
    expect(isPayoutPaidStatusText('Returned')).toBe(false);
  });

  it('parses custom J&T XLSX columns, formatted Riels strings, weights, dates, and skips totals row', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Sheet1');
    sheet.addRow(['J&T Express Payout Statement']);
    sheet.addRow([
      'No',
      'Ship Date',
      'Bill No.',
      'Barcode/AWB',
      'FB Page Name',
      'Recipient',
      'Phone',
      'Weight',
      'Delivery Fee',
      'Original COD',
      'J&T Fee 1%',
      'Net Paid Amount',
      'Payout Date',
      'Status',
    ]);
    sheet.addRow([
      1,
      '29/06/2026',
      'B14-251-004',
      ' j01438165915 ',
      'RetailPro KH',
      'Sokha',
      '092741806',
      '1.5KG',
      '6,200 Riels',
      '44,000 Riels',
      '500 Riels',
      '43,500 Riels',
      '2026-06-30',
      'Paid',
    ]);
    sheet.addRow([
      'Total',
      '',
      '',
      'Total',
      '',
      '',
      '',
      '',
      6200,
      44000,
      500,
      43500,
      '',
      '',
    ]);

    const arrBuf = await wb.xlsx.writeBuffer();
    const parsed = await parseJtPayoutWorkbookBuffer(Buffer.from(arrBuf));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      shipDate: '2026-06-29',
      waybillSortingCode: 'B14-251-004',
      awbNumber: 'J01438165915',
      fbPageName: 'RetailPro KH',
      recipientName: 'Sokha',
      recipientPhone: '092741806',
      weightKg: 1.5,
      deliveryFeeKhr: 6200,
      reportedCodKhr: 44000,
      reportedCourierFeeKhr: 500,
      reportedNetPaidKhr: 43500,
      payoutDate: '2026-06-30',
      isPaidStatus: true,
    });
  });

  it('classifies MATCHED, VARIANCE, ALREADY_SETTLED, UNMATCHED_AWB, NOT_PAID_IN_FILE, DUPLICATE_IN_FILE, and FAILED blocks', async () => {
    const sampleShipments: CourierShipmentRecord[] = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        shippingProviderId: '22222222-2222-4222-8222-222222222222',
        saleId: 's-1',
        invoiceNumber: 'INV-001',
        saleStatus: 'COD',
        saleDeliveryStatus: 'IN_TRANSIT',
        awbNumber: 'J01000000001',
        waybillSortingCode: 'B01',
        fbPageName: 'FB1',
        shipDate: '2026-06-28',
        labelPrintedAt: null,
        hubCode: null,
        serviceCode: null,
        deliveryBranch: null,
        branchPhone: null,
        recipientNameWaybill: 'A',
        recipientPhoneWaybill: '012111111',
        recipientAddressWaybill: null,
        senderInfoWaybill: null,
        shippingFeePaymentType: 'PP_CASH',
        weightKg: 1,
        deliveryFeeKhr: 6200,
        codAmountKhr: 50000,
        codAmountUsd: 12.2,
        courierFxRate: 4100,
        retailproFxRateSnapshot: 4100,
        expectedCourierFeeKhr: 500,
        actualCourierFeeKhr: 500,
        netPayoutKhr: 49500,
        payoutDate: '2026-06-30',
        source: 'MANUAL',
        barcodeTopAwb: null,
        barcodeBottomAwb: null,
        tripleCheckPassed: false,
        reviewStatus: 'LINKED',
        reconciliationStatus: 'SETTLED',
        notes: null,
        createdBy: null,
        createdAt: '2026-06-28T00:00:00Z',
        updatedAt: '2026-06-30T00:00:00Z',
      },
    ];

    const exportBuffer = await buildCourierTrackingWorkbookBuffer({ rows: sampleShipments });
    const roundTrip = await parseJtPayoutWorkbookBuffer(exportBuffer);
    expect(roundTrip).toHaveLength(1);
    expect(roundTrip[0]?.isPaidStatus).toBe(true);

    const shipmentsByAwb = new Map<string, ShipmentMatchForReconciliation>([
      [
        'J01000000001',
        {
          id: 'ship-settled',
          awbNumber: 'J01000000001',
          saleId: 's-1',
          invoiceNumber: 'INV-001',
          saleStatus: 'COMPLETED',
          saleDeliveryStatus: 'COLLECTED',
          codAmountKhr: 50000,
          expectedCourierFeeKhr: 500,
          reconciliationStatus: 'SETTLED',
        },
      ],
      [
        'J01000000002',
        {
          id: 'ship-matched',
          awbNumber: 'J01000000002',
          saleId: 's-2',
          invoiceNumber: 'INV-002',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          codAmountKhr: 44000,
          expectedCourierFeeKhr: 500,
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
      [
        'J01000000003',
        {
          id: 'ship-variance',
          awbNumber: 'J01000000003',
          saleId: 's-3',
          invoiceNumber: 'INV-003',
          saleStatus: 'COD',
          saleDeliveryStatus: 'DELIVERED',
          codAmountKhr: 54000,
          expectedCourierFeeKhr: 600,
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
      [
        'J01000000004',
        {
          id: 'ship-failed',
          awbNumber: 'J01000000004',
          saleId: 's-4',
          invoiceNumber: 'INV-004',
          saleStatus: 'COD',
          saleDeliveryStatus: 'FAILED',
          codAmountKhr: 30000,
          expectedCourierFeeKhr: 300,
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
      [
        'J01000000005',
        {
          id: 'ship-unpaid',
          awbNumber: 'J01000000005',
          saleId: 's-5',
          invoiceNumber: 'INV-005',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          codAmountKhr: 20000,
          expectedCourierFeeKhr: 200,
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
    ]);

    const { rows, summary } = classifyPayoutImportRows({
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      shipmentsByAwb,
      excelRows: [
        {
          rowNumber: 2,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01000000001',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 50000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 49500,
          payoutDate: '2026-06-30',
          reportedStatus: 'Paid',
          isPaidStatus: true,
        },
        {
          rowNumber: 3,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01000000002',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 44000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 43500,
          payoutDate: '2026-06-30',
          reportedStatus: 'Paid',
          isPaidStatus: true,
        },
        {
          rowNumber: 4,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01000000002',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 44000,
          reportedCourierFeeKhr: 500,
          reportedNetPaidKhr: 43500,
          payoutDate: '2026-06-30',
          reportedStatus: 'Paid',
          isPaidStatus: true,
        },
        {
          rowNumber: 5,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01000000003',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 54000,
          reportedCourierFeeKhr: 1000, // fee deviates by 400 KHR (> 100 tol)
          reportedNetPaidKhr: 53000,
          payoutDate: '2026-06-30',
          reportedStatus: 'Paid',
          isPaidStatus: true,
        },
        {
          rowNumber: 6,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01000000004',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 30000,
          reportedCourierFeeKhr: 300,
          reportedNetPaidKhr: 29700,
          payoutDate: '2026-06-30',
          reportedStatus: 'Paid',
          isPaidStatus: true,
        },
        {
          rowNumber: 7,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01000000005',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 20000,
          reportedCourierFeeKhr: 200,
          reportedNetPaidKhr: 19800,
          payoutDate: null,
          reportedStatus: 'Unpaid',
          isPaidStatus: false,
        },
        {
          rowNumber: 8,
          shipDate: '2026-06-28',
          waybillSortingCode: null,
          awbNumber: 'J01999999999',
          fbPageName: null,
          recipientName: null,
          recipientPhone: null,
          weightKg: 1,
          deliveryFeeKhr: 6200,
          reportedCodKhr: 25000,
          reportedCourierFeeKhr: 300,
          reportedNetPaidKhr: 24700,
          payoutDate: '2026-06-30',
          reportedStatus: 'Paid',
          isPaidStatus: true,
        },
      ],
    });

    expect(summary).toEqual({
      totalRows: 7,
      matchedCount: 1,
      varianceCount: 2,
      alreadySettledCount: 1,
      unmatchedCount: 1,
      notPaidCount: 1,
      duplicateCount: 1,
      eligibleCodKhr: 44000,
      eligibleCourierFeeKhr: 500,
      eligibleNetPayoutKhr: 43500,
    });

    expect(rows.find((r) => r.awbNumber === 'J01000000001')?.matchStatus).toBe('ALREADY_SETTLED');
    expect(rows.find((r) => r.awbNumber === 'J01000000002' && r.rowNumber === 3)).toMatchObject({
      matchStatus: 'MATCHED',
      canSettle: true,
      defaultSelected: true,
    });
    expect(rows.find((r) => r.rowNumber === 4)?.matchStatus).toBe('DUPLICATE_IN_FILE');
    expect(rows.find((r) => r.awbNumber === 'J01000000003')).toMatchObject({
      matchStatus: 'VARIANCE',
      canSettle: true,
      defaultSelected: false,
      varianceReasons: ['COURIER_FEE_DEVIATION'],
    });
    expect(rows.find((r) => r.awbNumber === 'J01000000004')).toMatchObject({
      matchStatus: 'VARIANCE',
      canSettle: false,
      defaultSelected: false,
      varianceReasons: ['COD_DELIVERY_FAILED'],
    });
    expect(rows.find((r) => r.awbNumber === 'J01000000005')?.matchStatus).toBe('NOT_PAID_IN_FILE');
    expect(rows.find((r) => r.awbNumber === 'J01999999999')?.matchStatus).toBe('UNMATCHED_AWB');
  });
});

describe('Courier Shipments Phase 4 — Dashboard Courier/COD KPIs & Overdue Alerts', () => {
  it('computes KPI totals, excludes REJECTED/RETURNED/VOIDED receivables, and classifies overdue/exception alerts', () => {
    const nowMs = Date.parse('2026-07-15T12:00:00Z');

    const result = computeCourierDashboardAnalytics({
      nowMs,
      stuckDays: 7,
      payoutBatches: [
        {
          id: 'batch-1',
          totalNetPayoutKhr: 49500,
          totalSettledUsd: 12.07,
          totalShipments: 1,
          payoutDate: '2026-07-12',
        },
      ],
      codSales: [
        // 1) Stuck FAILED without waybill (10 days old)
        {
          id: 'sale-failed-no-awb',
          invoiceNumber: 'INV-2026-0101',
          status: 'COD',
          deliveryStatus: 'FAILED',
          customerName: 'Dara',
          courierName: 'J&T Express',
          outstandingUsd: 15,
          totalKhr: 61500,
          failedAt: '2026-07-05T10:00:00Z',
          updatedAt: '2026-07-05T10:00:00Z',
          createdAt: '2026-07-03T10:00:00Z',
        },
        // 2) Stuck IN_TRANSIT WITH attached waybill (9 days old) -> should NOT double-count as overdue payout
        {
          id: 'sale-transit-linked',
          invoiceNumber: 'INV-2026-0102',
          status: 'COD',
          deliveryStatus: 'IN_TRANSIT',
          customerName: 'Sokha',
          courierName: 'J&T Express',
          outstandingUsd: 10.73,
          totalKhr: 44000,
          updatedAt: '2026-07-06T08:00:00Z',
          createdAt: '2026-07-05T08:00:00Z',
        },
        // 3) Fresh IN_TRANSIT (2 days old) -> NOT stuck at threshold 7
        {
          id: 'sale-fresh',
          invoiceNumber: 'INV-2026-0103',
          status: 'COD',
          deliveryStatus: 'IN_TRANSIT',
          customerName: 'Nita',
          courierName: 'J&T Express',
          outstandingUsd: 5,
          totalKhr: 20500,
          updatedAt: '2026-07-13T08:00:00Z',
          createdAt: '2026-07-13T08:00:00Z',
        },
      ],
      shipments: [
        // Settled COD shipment
        {
          id: 'sh-settled',
          awbNumber: 'J01000000100',
          saleId: 'sale-settled',
          invoiceNumber: 'INV-2026-0100',
          saleStatus: 'PAID',
          saleDeliveryStatus: 'COLLECTED',
          recipientName: 'Vanna',
          courierName: 'J&T Express',
          shipDate: '2026-07-01',
          createdAt: '2026-07-01T08:00:00Z',
          codAmountKhr: 50000,
          deliveryFeeKhr: 6200,
          expectedCourierFeeKhr: 500,
          actualCourierFeeKhr: 500,
          netPayoutKhr: 49500,
          payoutDate: '2026-07-12',
          reviewStatus: 'LINKED',
          reconciliationStatus: 'SETTLED',
        },
        // Linked to stuck IN_TRANSIT sale
        {
          id: 'sh-transit',
          awbNumber: 'J01000000102',
          saleId: 'sale-transit-linked',
          invoiceNumber: 'INV-2026-0102',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          recipientName: 'Sokha',
          courierName: 'J&T Express',
          shipDate: '2026-07-05',
          createdAt: '2026-07-05T08:00:00Z',
          codAmountKhr: 44000,
          deliveryFeeKhr: 6200,
          expectedCourierFeeKhr: 500,
          actualCourierFeeKhr: null,
          netPayoutKhr: 43500,
          payoutDate: null,
          reviewStatus: 'LINKED',
          reconciliationStatus: 'UNRECONCILED',
        },
        // Delivered COD waiting payout >= 7 days + fee variance flagged
        {
          id: 'sh-delivered-overdue',
          awbNumber: 'J01000000104',
          saleId: 'sale-delivered-104',
          invoiceNumber: 'INV-2026-0104',
          saleStatus: 'COD',
          saleDeliveryStatus: 'DELIVERED',
          recipientName: 'Bora',
          courierName: 'J&T Express',
          shipDate: '2026-07-04',
          createdAt: '2026-07-04T08:00:00Z',
          codAmountKhr: 54000,
          deliveryFeeKhr: 6200,
          expectedCourierFeeKhr: 600,
          actualCourierFeeKhr: 800,
          netPayoutKhr: 53200,
          payoutDate: null,
          reviewStatus: 'LINKED',
          reconciliationStatus: 'VARIANCE_FLAGGED',
          varianceReason: 'COURIER_FEE_DEVIATION',
        },
        // Unlinked COD AI draft needing review
        {
          id: 'sh-draft-unlinked',
          awbNumber: 'J01000000105',
          saleId: null,
          invoiceNumber: null,
          saleStatus: null,
          saleDeliveryStatus: null,
          recipientName: 'Pisey',
          courierName: 'J&T Express',
          shipDate: '2026-07-14',
          createdAt: '2026-07-14T08:00:00Z',
          codAmountKhr: 30000,
          deliveryFeeKhr: 6200,
          expectedCourierFeeKhr: 300,
          actualCourierFeeKhr: null,
          netPayoutKhr: 29700,
          payoutDate: null,
          reviewStatus: 'DRAFT_AI',
          reconciliationStatus: 'UNRECONCILED',
        },
        // Prepaid non-COD parcel
        {
          id: 'sh-prepaid',
          awbNumber: 'J01000000106',
          saleId: 'sale-prepaid',
          invoiceNumber: 'INV-2026-0106',
          saleStatus: 'PAID',
          saleDeliveryStatus: 'DELIVERED',
          recipientName: 'Kosal',
          courierName: 'J&T Express',
          shipDate: '2026-07-14',
          createdAt: '2026-07-14T08:00:00Z',
          codAmountKhr: 0,
          deliveryFeeKhr: 6200,
          expectedCourierFeeKhr: 0,
          actualCourierFeeKhr: null,
          netPayoutKhr: 0,
          payoutDate: null,
          reviewStatus: 'LINKED',
          reconciliationStatus: 'UNRECONCILED',
        },
        // Soft-rejected duplicate waybill — must be ignored everywhere
        {
          id: 'sh-rejected',
          awbNumber: 'J01000000999',
          saleId: null,
          invoiceNumber: null,
          saleStatus: null,
          saleDeliveryStatus: null,
          recipientName: 'Noise',
          courierName: 'J&T Express',
          shipDate: '2026-07-01',
          createdAt: '2026-07-01T08:00:00Z',
          codAmountKhr: 99000,
          deliveryFeeKhr: 6200,
          expectedCourierFeeKhr: 1000,
          actualCourierFeeKhr: null,
          netPayoutKhr: 98000,
          payoutDate: null,
          reviewStatus: 'REJECTED',
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
    });

    expect(result.schemaPending).toBe(false);
    expect(result.kpis).toEqual({
      totalShipments: 5,
      codShipmentCount: 4,
      prepaidShipmentCount: 1,
      openCodReceivableKhr: 44000 + 54000 + 30000,
      openCodReceivableCount: 3,
      settledNetPayoutKhr: 49500,
      settledShipmentCount: 1,
      payoutBatchCount: 1,
      batchSettledUsd: 12.07,
      expectedCourierFeeKhr: 500 + 500 + 600 + 300,
      actualCourierFeeKhr: 500 + 800,
      feeVarianceKhr: 200,
      varianceFlaggedCount: 1,
      needsReviewCount: 1,
      unlinkedCodCount: 1,
      stuckCodCount: 2,
      stuckCodAtRiskUsd: 25.73,
      writtenOffCount: 0,
      writtenOffUsd: 0,
      noWaybillCount: 1,
    });

    expect(result.alerts).toMatchObject({
      thresholdDays: 7,
      stuckFailedCount: 1,
      stuckInTransitCount: 1,
      overdueUnreconciledCount: 1,
      varianceCount: 1,
      reviewOrUnlinkedCount: 1,
      totalAlertCount: 5,
      highCount: 2,
      mediumCount: 2,
      lowCount: 1,
    });

    // Highest severity alerts appear first, ordered by descending ageDays
    expect(result.alerts.items[0]).toMatchObject({
      alertType: 'OVERDUE_UNRECONCILED_PAYOUT',
      severity: 'HIGH',
      awbNumber: 'J01000000104',
      ageDays: 11,
    });
    expect(result.alerts.items[1]).toMatchObject({
      alertType: 'STUCK_COD_FAILED',
      severity: 'HIGH',
      invoiceNumber: 'INV-2026-0101',
      ageDays: 10,
    });
    expect(result.alerts.items.some((a) => a.awbNumber === 'J01000000999')).toBe(false);
  });
});

describe('Task 5 — Waybill Trustworthiness, Review Status Gating & Configurable AWB Patterns', () => {
  it('validates AWB against configurable provider regex and allows any AWB when unconfigured (null)', () => {
    expect(isValidAwbForProviderPattern('j01438165915', '^J[0-9]{10,15}$')).toBe(true);
    expect(isValidAwbForProviderPattern('BAD1234', '^J[0-9]{10,15}$')).toBe(false);
    expect(isValidAwbForProviderPattern('CUSTOM-9988', '^CUSTOM-[0-9]{4}$')).toBe(true);
    expect(isValidAwbForProviderPattern('ANY-FREEFORM-AWB-01', null)).toBe(true);
    expect(isValidAwbForProviderPattern('ANY-FREEFORM-AWB-01', '')).toBe(true);
  });

  it('strips/omits client aiConfidence & aiRawJson, requires linked saleId, and enforces AWB pattern in create/update schemas', () => {
    const validSaleId = '55555555-5555-4555-8555-555555555555';
    const validFileId = '99999999-9999-4999-8999-999999999999';
    const parsedCreate = courierShipmentCreateSchema.safeParse({
      shippingProviderId: '77777777-7777-4777-8777-777777777777',
      saleId: validSaleId,
      awbNumber: 'J01438165915',
      awbPattern: '^J[0-9]{10,15}$',
      source: 'AI',
      extractionId: '88888888-8888-4888-8888-888888888888',
      waybillImageFileId: validFileId,
      aiConfidence: 0.99,
      aiRawJson: { spoofed: true },
    });
    expect(parsedCreate.success).toBe(true);
    if (parsedCreate.success) {
      expect('aiConfidence' in parsedCreate.data).toBe(false);
      expect('aiRawJson' in parsedCreate.data).toBe(false);
      expect(parsedCreate.data.saleId).toBe(validSaleId);
      expect(parsedCreate.data.waybillImageFileId).toBe(validFileId);
      expect(parsedCreate.data.extractionId).toBe('88888888-8888-4888-8888-888888888888');
    }

    const missingSaleCreate = courierShipmentCreateSchema.safeParse({
      shippingProviderId: '77777777-7777-4777-8777-777777777777',
      awbNumber: 'J01438165915',
    });
    expect(missingSaleCreate.success).toBe(false);

    const nullSaleCreate = courierShipmentCreateSchema.safeParse({
      shippingProviderId: '77777777-7777-4777-8777-777777777777',
      saleId: null,
      awbNumber: 'J01438165915',
    });
    expect(nullSaleCreate.success).toBe(false);

    const badAwbCreate = courierShipmentCreateSchema.safeParse({
      shippingProviderId: '77777777-7777-4777-8777-777777777777',
      saleId: validSaleId,
      awbNumber: 'INVALID123',
      awbPattern: '^J[0-9]{10,15}$',
    });
    expect(badAwbCreate.success).toBe(false);

    const badAwbUpdate = courierShipmentUpdateSchema.safeParse({
      awbNumber: 'INVALID123',
      awbPattern: '^J[0-9]{10,15}$',
    });
    expect(badAwbUpdate.success).toBe(false);

    const unlinkSaleUpdate = courierShipmentUpdateSchema.safeParse({
      saleId: null,
    });
    expect(unlinkSaleUpdate.success).toBe(false);

    const customProviderUpdate = courierShipmentUpdateSchema.safeParse({
      awbNumber: 'LOCAL-2026-88',
      awbPattern: null,
      waybillImageFileId: validFileId,
    });
    expect(customProviderUpdate.success).toBe(true);
    if (customProviderUpdate.success) {
      expect(customProviderUpdate.data.waybillImageFileId).toBe(validFileId);
    }
  });

  it('blocks DRAFT_AI and NEEDS_RESCAN shipments from payout settlement in classifyPayoutImportRows', () => {
    const shipmentsByAwb = new Map<string, ShipmentMatchForReconciliation>([
      [
        'J01438160101',
        {
          id: 'ship-draft',
          awbNumber: 'J01438160101',
          saleId: 'sale-1',
          invoiceNumber: 'INV-1',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          codAmountKhr: 40000,
          expectedCourierFeeKhr: 400,
          reviewStatus: 'DRAFT_AI',
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
      [
        'J01438160102',
        {
          id: 'ship-rescan',
          awbNumber: 'J01438160102',
          saleId: 'sale-2',
          invoiceNumber: 'INV-2',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          codAmountKhr: 40000,
          expectedCourierFeeKhr: 400,
          reviewStatus: 'NEEDS_RESCAN',
          reconciliationStatus: 'UNRECONCILED',
        },
      ],
    ]);

    const { rows } = classifyPayoutImportRows({
      excelRows: [
        {
          rowNumber: 2,
          shipDate: '2026-12-01',
          waybillSortingCode: null,
          awbNumber: 'J01438160101',
          fbPageName: null,
          recipientName: 'A',
          recipientPhone: '012',
          weightKg: null,
          deliveryFeeKhr: 0,
          reportedCodKhr: 40000,
          reportedCourierFeeKhr: 400,
          reportedNetPaidKhr: 39600,
          reportedStatus: 'Paid',
          isPaidStatus: true,
          payoutDate: '2026-12-03',
        },
        {
          rowNumber: 3,
          shipDate: '2026-12-01',
          waybillSortingCode: null,
          awbNumber: 'J01438160102',
          fbPageName: null,
          recipientName: 'B',
          recipientPhone: '013',
          weightKg: null,
          deliveryFeeKhr: 0,
          reportedCodKhr: 40000,
          reportedCourierFeeKhr: 400,
          reportedNetPaidKhr: 39600,
          reportedStatus: 'Paid',
          isPaidStatus: true,
          payoutDate: '2026-12-03',
        },
      ],
      shipmentsByAwb,
      feeRule: DEFAULT_JT_FEE_RULE,
    });

    expect(rows[0]?.matchStatus).toBe('VARIANCE');
    expect(rows[0]?.varianceReasons).toContain('REVIEW_NOT_APPROVED');
    expect(rows[0]?.canSettle).toBe(false);
    expect(rows[0]?.defaultSelected).toBe(false);

    expect(rows[1]?.matchStatus).toBe('VARIANCE');
    expect(rows[1]?.varianceReasons).toContain('REVIEW_NOT_APPROVED');
    expect(rows[1]?.canSettle).toBe(false);
    expect(rows[1]?.defaultSelected).toBe(false);
  });
});

describe('Audit Fixes 5.1 & 5.3 — Unlinked Waybill, Non-COD, and Batch-Linked Variance Classification', () => {
  it('blocks UNLINKED_WAYBILL (saleId=null), SALE_NOT_COD, and any shipment with payoutBatchId from settlement', () => {
    const shipmentsByAwb = new Map<string, ShipmentMatchForReconciliation>([
      [
        'J01438160201',
        {
          id: 'ship-unlinked',
          awbNumber: 'J01438160201',
          saleId: null,
          invoiceNumber: null,
          saleStatus: null,
          saleDeliveryStatus: null,
          codAmountKhr: 40000,
          expectedCourierFeeKhr: 400,
          reviewStatus: 'APPROVED',
          reconciliationStatus: 'UNRECONCILED',
          payoutBatchId: null,
        },
      ],
      [
        'J01438160202',
        {
          id: 'ship-non-cod',
          awbNumber: 'J01438160202',
          saleId: 'sale-completed',
          invoiceNumber: 'INV-DONE',
          saleStatus: 'COMPLETED',
          saleDeliveryStatus: 'COLLECTED',
          codAmountKhr: 40000,
          expectedCourierFeeKhr: 400,
          reviewStatus: 'LINKED',
          reconciliationStatus: 'UNRECONCILED',
          payoutBatchId: null,
        },
      ],
      [
        'J01438160203',
        {
          id: 'ship-batch-variance',
          awbNumber: 'J01438160203',
          saleId: 'sale-var',
          invoiceNumber: 'INV-VAR',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          codAmountKhr: 40000,
          expectedCourierFeeKhr: 400,
          reviewStatus: 'LINKED',
          reconciliationStatus: 'VARIANCE_FLAGGED',
          payoutBatchId: 'batch-uuid-1',
        },
      ],
      [
        'J01438160204',
        {
          id: 'ship-batch-stale-status',
          awbNumber: 'J01438160204',
          saleId: 'sale-stale',
          invoiceNumber: 'INV-STALE',
          saleStatus: 'COD',
          saleDeliveryStatus: 'IN_TRANSIT',
          codAmountKhr: 40000,
          expectedCourierFeeKhr: 400,
          reviewStatus: 'LINKED',
          reconciliationStatus: 'UNRECONCILED',
          payoutBatchId: 'batch-uuid-2',
        },
      ],
    ]);

    const { rows } = classifyPayoutImportRows({
      feeRule: DEFAULT_JT_FEE_RULE,
      shipmentsByAwb,
      excelRows: [
        {
          rowNumber: 2,
          shipDate: '2026-12-01',
          waybillSortingCode: null,
          awbNumber: 'J01438160201',
          fbPageName: null,
          recipientName: 'A',
          recipientPhone: '012',
          weightKg: null,
          deliveryFeeKhr: 0,
          reportedCodKhr: 40000,
          reportedCourierFeeKhr: 400,
          reportedNetPaidKhr: 39600,
          reportedStatus: 'Paid',
          isPaidStatus: true,
          payoutDate: '2026-12-03',
        },
        {
          rowNumber: 3,
          shipDate: '2026-12-01',
          waybillSortingCode: null,
          awbNumber: 'J01438160202',
          fbPageName: null,
          recipientName: 'B',
          recipientPhone: '013',
          weightKg: null,
          deliveryFeeKhr: 0,
          reportedCodKhr: 40000,
          reportedCourierFeeKhr: 400,
          reportedNetPaidKhr: 39600,
          reportedStatus: 'Paid',
          isPaidStatus: true,
          payoutDate: '2026-12-03',
        },
        {
          rowNumber: 4,
          shipDate: '2026-12-01',
          waybillSortingCode: null,
          awbNumber: 'J01438160203',
          fbPageName: null,
          recipientName: 'C',
          recipientPhone: '014',
          weightKg: null,
          deliveryFeeKhr: 0,
          reportedCodKhr: 30000,
          reportedCourierFeeKhr: 300,
          reportedNetPaidKhr: 29700,
          reportedStatus: 'Paid',
          isPaidStatus: true,
          payoutDate: '2026-12-03',
        },
        {
          rowNumber: 5,
          shipDate: '2026-12-01',
          waybillSortingCode: null,
          awbNumber: 'J01438160204',
          fbPageName: null,
          recipientName: 'D',
          recipientPhone: '015',
          weightKg: null,
          deliveryFeeKhr: 0,
          reportedCodKhr: 40000,
          reportedCourierFeeKhr: 400,
          reportedNetPaidKhr: 39600,
          reportedStatus: 'Paid',
          isPaidStatus: true,
          payoutDate: '2026-12-03',
        },
      ],
    });

    expect(rows[0]).toMatchObject({
      matchStatus: 'VARIANCE',
      canSettle: false,
      defaultSelected: false,
      varianceReasons: ['UNLINKED_WAYBILL'],
    });
    expect(rows[1]).toMatchObject({
      matchStatus: 'VARIANCE',
      canSettle: false,
      defaultSelected: false,
      varianceReasons: ['SALE_NOT_COD'],
    });
    expect(rows[2]).toMatchObject({
      matchStatus: 'ALREADY_SETTLED',
      canSettle: false,
      defaultSelected: false,
      varianceReasons: ['VARIANCE_PENDING_RESOLUTION'],
    });
    expect(rows[3]).toMatchObject({
      matchStatus: 'ALREADY_SETTLED',
      canSettle: false,
      defaultSelected: false,
      varianceReasons: ['ALREADY_SETTLED'],
    });
  });

  it('excludes written-off amounts from settledNetPayoutKhr while reporting writtenOffCount and writtenOffUsd', () => {
    const analytics = computeCourierDashboardAnalytics({
      shipments: [
        {
          id: 'ship-paid-full',
          awbNumber: 'J01438179001',
          saleId: 'sale-paid-full',
          invoiceNumber: 'INV-1',
          saleStatus: 'COMPLETED',
          saleDeliveryStatus: 'COLLECTED',
          salePaidUsd: 12.07,
          saleWrittenOffUsd: 0,
          saleWrittenOffAt: null,
          saleAmountCollectedAt: '2026-12-09T10:00:00Z',
          recipientName: null,
          courierName: 'J&T Express',
          shipDate: '2026-12-08',
          createdAt: '2026-12-08T10:00:00Z',
          codAmountKhr: 50000,
          deliveryFeeKhr: 6000,
          expectedCourierFeeKhr: 500,
          actualCourierFeeKhr: 500,
          netPayoutKhr: 49500,
          payoutDate: '2026-12-09',
          reviewStatus: 'LINKED',
          reconciliationStatus: 'SETTLED',
        },
        {
          id: 'ship-full-writeoff',
          awbNumber: 'J01438179002',
          saleId: 'sale-full-wo',
          invoiceNumber: 'INV-2',
          saleStatus: 'COMPLETED',
          saleDeliveryStatus: 'DELIVERED',
          salePaidUsd: 0,
          saleWrittenOffUsd: 12.2,
          saleWrittenOffAt: '2026-12-09T11:00:00Z',
          saleAmountCollectedAt: null,
          recipientName: null,
          courierName: 'J&T Express',
          shipDate: '2026-12-08',
          createdAt: '2026-12-08T10:00:00Z',
          codAmountKhr: 50000,
          deliveryFeeKhr: 6000,
          expectedCourierFeeKhr: 500,
          actualCourierFeeKhr: 500,
          netPayoutKhr: 49500,
          payoutDate: '2026-12-09',
          reviewStatus: 'LINKED',
          reconciliationStatus: 'SETTLED',
        },
        {
          id: 'ship-partial-writeoff',
          awbNumber: 'J01438179003',
          saleId: 'sale-partial-wo',
          invoiceNumber: 'INV-3',
          saleStatus: 'COMPLETED',
          saleDeliveryStatus: 'DELIVERED',
          salePaidUsd: 7,
          saleWrittenOffUsd: 5,
          saleWrittenOffAt: '2026-12-09T12:00:00Z',
          saleAmountCollectedAt: null,
          recipientName: null,
          courierName: 'J&T Express',
          shipDate: '2026-12-08',
          createdAt: '2026-12-08T10:00:00Z',
          codAmountKhr: 49200,
          deliveryFeeKhr: 6000,
          expectedCourierFeeKhr: 500,
          actualCourierFeeKhr: 500,
          netPayoutKhr: 48700,
          reportedNetPaidKhr: 28200,
          courierFxRate: 4100,
          payoutDate: '2026-12-09',
          reviewStatus: 'LINKED',
          reconciliationStatus: 'SETTLED',
        },
      ],
      codSales: [],
      payoutBatches: [],
      stuckDays: 7,
      schemaPending: false,
    });

    // Full paid (49,500 KHR) + partial collected portion (48,700 - 20,500 = 28,200 KHR) = 77,700 KHR
    expect(analytics.kpis.settledNetPayoutKhr).toBe(77700);
    // Only the 2 shipments with actual collected payouts count as collected-settled
    expect(analytics.kpis.settledShipmentCount).toBe(2);
    expect(analytics.kpis.writtenOffCount).toBe(2);
    expect(analytics.kpis.writtenOffUsd).toBe(17.2);
  });
});

describe('Task 4 — Payout File Validation & Row Cap', () => {
  it('validates .xlsx extension, MIME type, non-empty 3 MB limit, and ZIP PK signature', () => {
    const validZipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

    expect(
      validatePayoutImportWorkbookFile({
        filename: 'jt-payout.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        bytes: validZipBytes,
      }),
    ).toEqual({ ok: true });

    expect(
      validatePayoutImportWorkbookFile({
        filename: 'jt-payout.csv',
        bytes: validZipBytes,
      }),
    ).toMatchObject({ ok: false, errorCode: 'FILE_TYPE_NOT_ALLOWED' });

    expect(
      validatePayoutImportWorkbookFile({
        filename: 'jt-payout.xlsx',
        mimeType: 'text/plain',
        bytes: validZipBytes,
      }),
    ).toMatchObject({ ok: false, errorCode: 'FILE_TYPE_NOT_ALLOWED' });

    expect(
      validatePayoutImportWorkbookFile({
        filename: 'spoofed.xlsx',
        bytes: new TextEncoder().encode('not-a-zip-file'),
      }),
    ).toMatchObject({ ok: false, errorCode: 'FILE_TYPE_NOT_ALLOWED' });

    expect(
      validatePayoutImportWorkbookFile({
        filename: 'empty.xlsx',
        bytes: new Uint8Array(0),
      }),
    ).toMatchObject({ ok: false, errorCode: 'VALIDATION_FAILED' });

    const oversized = new Uint8Array(MAX_PAYOUT_IMPORT_FILE_BYTES + 1);
    oversized.set([0x50, 0x4b, 0x03, 0x04], 0);
    expect(
      validatePayoutImportWorkbookFile({
        filename: 'huge.xlsx',
        bytes: oversized,
      }),
    ).toMatchObject({ ok: false, errorCode: 'FILE_TOO_LARGE' });
  });

  it('caps parsed data rows at maxRows even when blank/TOTAL rows appear in between', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Payout');
    sheet.addRow(['Waybill', 'Receiver Name', 'Receiver Phone', 'COD', 'Fee', 'Net', 'Status']);
    sheet.addRow([]);
    sheet.addRow(['J01000000001', 'A', '012', 40000, 400, 39600, 'Paid']);
    sheet.addRow(['Total', '', '', 40000, 400, 39600, '']);
    sheet.addRow(['J01000000002', 'B', '013', 50000, 500, 49500, 'Paid']);
    sheet.addRow(['J01000000003', 'C', '014', 60000, 600, 59400, 'Paid']);

    const arrBuf = await wb.xlsx.writeBuffer();
    const capped = await parseJtPayoutWorkbookBuffer(Buffer.from(arrBuf), 2);
    expect(capped).toHaveLength(2);
    expect(capped.map((r) => r.awbNumber)).toEqual(['J01000000001', 'J01000000002']);
  });
});

describe('Task 6 — Auto-Settle Within Tolerance Classification & Orchestration Math', () => {
  const shipmentsByAwb = new Map<string, ShipmentMatchForReconciliation>([
    [
      'J01000000601',
      {
        id: 'ship-exact',
        awbNumber: 'J01000000601',
        saleId: 'sale-exact',
        invoiceNumber: 'INV-601',
        saleStatus: 'COD',
        saleDeliveryStatus: 'IN_TRANSIT',
        codAmountKhr: 50000,
        expectedCourierFeeKhr: 500,
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        payoutBatchId: null,
      },
    ],
    [
      'J01000000602',
      {
        id: 'ship-within-50',
        awbNumber: 'J01000000602',
        saleId: 'sale-within-50',
        invoiceNumber: 'INV-602',
        saleStatus: 'COD',
        saleDeliveryStatus: 'DELIVERED',
        codAmountKhr: 44000,
        expectedCourierFeeKhr: 500,
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        payoutBatchId: null,
      },
    ],
    [
      'J01000000603',
      {
        id: 'ship-at-boundary',
        awbNumber: 'J01000000603',
        saleId: 'sale-at-boundary',
        invoiceNumber: 'INV-603',
        saleStatus: 'COD',
        saleDeliveryStatus: 'DELIVERED',
        codAmountKhr: 44000,
        expectedCourierFeeKhr: 500,
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        payoutBatchId: null,
      },
    ],
    [
      'J01000000604',
      {
        id: 'ship-over-boundary',
        awbNumber: 'J01000000604',
        saleId: 'sale-over-boundary',
        invoiceNumber: 'INV-604',
        saleStatus: 'COD',
        saleDeliveryStatus: 'IN_TRANSIT',
        codAmountKhr: 54000,
        expectedCourierFeeKhr: 600,
        reviewStatus: 'LINKED',
        reconciliationStatus: 'UNRECONCILED',
        payoutBatchId: null,
      },
    ],
  ]);

  const excelRows = [
    {
      rowNumber: 2,
      shipDate: '2026-06-28',
      waybillSortingCode: null,
      awbNumber: 'J01000000601',
      fbPageName: null,
      recipientName: 'Exact',
      recipientPhone: null,
      weightKg: 1,
      deliveryFeeKhr: 6000,
      reportedCodKhr: 50000,
      reportedCourierFeeKhr: 500,
      reportedNetPaidKhr: 49500,
      payoutDate: '2026-06-30',
      reportedStatus: 'Paid',
      isPaidStatus: true,
    },
    {
      rowNumber: 3,
      shipDate: '2026-06-28',
      waybillSortingCode: null,
      awbNumber: 'J01000000602',
      fbPageName: null,
      recipientName: 'Within 50',
      recipientPhone: null,
      weightKg: 1,
      deliveryFeeKhr: 6000,
      reportedCodKhr: 43950,
      reportedCourierFeeKhr: 500,
      reportedNetPaidKhr: 43450,
      payoutDate: '2026-06-30',
      reportedStatus: 'Paid',
      isPaidStatus: true,
    },
    {
      rowNumber: 4,
      shipDate: '2026-06-28',
      waybillSortingCode: null,
      awbNumber: 'J01000000603',
      fbPageName: null,
      recipientName: 'Exact Tolerance 100',
      recipientPhone: null,
      weightKg: 1,
      deliveryFeeKhr: 6000,
      reportedCodKhr: 43900,
      reportedCourierFeeKhr: 500,
      reportedNetPaidKhr: 43400,
      payoutDate: '2026-06-30',
      reportedStatus: 'Paid',
      isPaidStatus: true,
    },
    {
      rowNumber: 5,
      shipDate: '2026-06-28',
      waybillSortingCode: null,
      awbNumber: 'J01000000604',
      fbPageName: null,
      recipientName: 'Over Boundary 101',
      recipientPhone: null,
      weightKg: 1,
      deliveryFeeKhr: 6000,
      reportedCodKhr: 53899, // diff = 101 > tolerance 100
      reportedCourierFeeKhr: 600,
      reportedNetPaidKhr: 53299,
      payoutDate: '2026-06-30',
      reportedStatus: 'Paid',
      isPaidStatus: true,
    },
  ];

  it('classifyPayoutImportRows flags within-tolerance diffs as VARIANCE when OFF and selects them as MATCHED when ON, never auto-selecting out-of-tolerance rows', () => {
    const offRes = classifyPayoutImportRows({
      excelRows,
      shipmentsByAwb,
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      autoSettleWithinTolerance: false,
    });

    expect(offRes.summary.autoSettleWithinToleranceEnabled).toBe(false);
    expect(offRes.summary.withinToleranceCount).toBe(2);
    expect(offRes.summary.matchedCount).toBe(1);
    expect(offRes.summary.varianceCount).toBe(3);

    expect(offRes.rows.find((r) => r.awbNumber === 'J01000000601')).toMatchObject({
      matchStatus: 'MATCHED',
      defaultSelected: true,
    });
    expect(offRes.rows.find((r) => r.awbNumber === 'J01000000602')).toMatchObject({
      matchStatus: 'VARIANCE',
      withinTolerance: true,
      defaultSelected: false,
      varianceReasons: ['WITHIN_TOLERANCE_APPROVAL_REQUIRED'],
    });
    expect(offRes.rows.find((r) => r.awbNumber === 'J01000000603')).toMatchObject({
      matchStatus: 'VARIANCE',
      withinTolerance: true,
      defaultSelected: false,
      varianceReasons: ['WITHIN_TOLERANCE_APPROVAL_REQUIRED'],
    });
    expect(offRes.rows.find((r) => r.awbNumber === 'J01000000604')).toMatchObject({
      matchStatus: 'VARIANCE',
      defaultSelected: false,
      varianceReasons: ['COD_AMOUNT_MISMATCH'],
    });

    const onRes = classifyPayoutImportRows({
      excelRows,
      shipmentsByAwb,
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      autoSettleWithinTolerance: true,
    });

    expect(onRes.summary.autoSettleWithinToleranceEnabled).toBe(true);
    expect(onRes.summary.withinToleranceCount).toBe(2);
    expect(onRes.summary.matchedCount).toBe(3);
    expect(onRes.summary.varianceCount).toBe(1);

    expect(onRes.rows.find((r) => r.awbNumber === 'J01000000602')).toMatchObject({
      matchStatus: 'MATCHED',
      withinTolerance: true,
      defaultSelected: true,
      varianceReasons: [],
    });
    expect(onRes.rows.find((r) => r.awbNumber === 'J01000000603')).toMatchObject({
      matchStatus: 'MATCHED',
      withinTolerance: true,
      defaultSelected: true,
      varianceReasons: [],
    });
    expect(onRes.rows.find((r) => r.awbNumber === 'J01000000604')).toMatchObject({
      matchStatus: 'VARIANCE',
      defaultSelected: false,
      varianceReasons: ['COD_AMOUNT_MISMATCH'],
    });
  });

  it('evaluatePayoutBatchTolerance distinguishes exact, exact-boundary, out-of-tolerance, and mixed items', () => {
    const shipmentsById = new Map<string, PayoutReconcileToleranceShipment>([
      [
        's1',
        {
          id: 's1',
          awbNumber: 'J01000000601',
          codAmountKhr: 50000,
          expectedCourierFeeKhr: 500,
          saleId: 'sale-1',
          saleOutstandingUsd: 12.2, // 12.2 * 4100 = 50020 (diff = 20 <= 100)
          saleFxRateSnapshot: 4100,
        },
      ],
      [
        's2',
        {
          id: 's2',
          awbNumber: 'J01000000602',
          codAmountKhr: 44000,
          expectedCourierFeeKhr: 500,
          saleId: 'sale-2',
          saleOutstandingUsd: 10.73,
          saleFxRateSnapshot: 4100,
        },
      ],
    ]);

    const exactEval = evaluatePayoutBatchTolerance({
      items: [
        { shipmentId: 's1', reportedCodKhr: 50000, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 49500 },
      ],
      shipmentsById,
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      defaultFxRate: 4100,
    });
    expect(exactEval.hasWithinToleranceVariance).toBe(false);
    expect(exactEval.hasOutOfToleranceVariance).toBe(false);

    const boundaryEval = evaluatePayoutBatchTolerance({
      items: [
        { shipmentId: 's2', reportedCodKhr: 43900, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43400 },
      ],
      shipmentsById,
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      defaultFxRate: 4100,
    });
    expect(boundaryEval.hasWithinToleranceVariance).toBe(true);
    expect(boundaryEval.hasOutOfToleranceVariance).toBe(false);
    expect(boundaryEval.withinToleranceShipmentIds).toEqual(['s2']);

    const overBoundaryEval = evaluatePayoutBatchTolerance({
      items: [
        { shipmentId: 's2', reportedCodKhr: 43899, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 43399 },
      ],
      shipmentsById,
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      defaultFxRate: 4100,
    });
    expect(overBoundaryEval.hasOutOfToleranceVariance).toBe(true);
    expect(overBoundaryEval.outOfToleranceShipmentIds).toEqual(['s2']);

    const mixedEval = evaluatePayoutBatchTolerance({
      items: [
        { shipmentId: 's1', reportedCodKhr: 49950, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 49450 },
        { shipmentId: 's2', reportedCodKhr: 43000, reportedCourierFeeKhr: 500, reportedNetPaidKhr: 42500 },
      ],
      shipmentsById,
      feeRule: { ...DEFAULT_JT_FEE_RULE, toleranceKhr: 100 },
      defaultFxRate: 4100,
    });
    expect(mixedEval.hasWithinToleranceVariance).toBe(true);
    expect(mixedEval.hasOutOfToleranceVariance).toBe(true);
    expect(mixedEval.withinToleranceShipmentIds).toEqual(['s1']);
    expect(mixedEval.outOfToleranceShipmentIds).toEqual(['s2']);
  });
});

describe('COD Parcel Simplification — Transient Waybill Image Payload Validation', () => {
  it('accepts valid JPEG/PNG/WEBP magic bytes and rejects oversized, spoofed, or disallowed MIME images', () => {
    const jpegBuf = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('test-jpeg')]);
    const pngBuf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('test-png')]);
    const webpBuf = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0x00, 0x00, 0x00]), Buffer.from('WEBP'), Buffer.from('VP8 ')]);

    expect(validateWaybillScanImagePayload(jpegBuf.toString('base64'), 'image/jpeg').byteLength).toBe(
      jpegBuf.byteLength,
    );
    expect(
      validateWaybillScanImagePayload(
        `data:image/png;base64,${pngBuf.toString('base64')}`,
        'image/png',
      ).mimeType,
    ).toBe('image/png');
    expect(validateWaybillScanImagePayload(webpBuf.toString('base64'), 'image/webp').mimeType).toBe(
      'image/webp',
    );

    expect(() =>
      validateWaybillScanImagePayload(jpegBuf.toString('base64'), 'image/gif'),
    ).toThrowError(/FILE_TYPE_NOT_ALLOWED|JPEG, PNG/);

    expect(() =>
      validateWaybillScanImagePayload(
        `data:image/png;base64,${pngBuf.toString('base64')}`,
        'image/jpeg',
      ),
    ).toThrowError(/does not match/);

    expect(() =>
      validateWaybillScanImagePayload(Buffer.from('not-an-image').toString('base64'), 'image/jpeg'),
    ).toThrowError(/valid JPEG, PNG, or WEBP/);

    const oversized = Buffer.alloc(WAYBILL_SCAN_MAX_BYTES + 1, 0);
    oversized[0] = 0xff;
    oversized[1] = 0xd8;
    oversized[2] = 0xff;
    expect(() =>
      validateWaybillScanImagePayload(oversized.toString('base64'), 'image/jpeg'),
    ).toThrowError(/3 MB/);
  });
});

