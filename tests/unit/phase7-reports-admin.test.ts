import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { buildPdfFromJpegPages } from '@/src/lib/utils/pdf-export';
import {
  buildReportWorkbookBuffer,
  computeSha256Hex,
  DEFAULT_DASHBOARD_WIDGETS,
  detectFileMimeFromMagicBytes,
  formatDocumentSequencePreview,
  normalizeDashboardWidgets,
  sanitizeStorageFilename,
  validateBackupForRestore,
  validateFileUploadPolicy,
} from '@/src/lib/utils/reports';
import {
  formatReportSummaryLabel,
  formatReportSummaryValue,
  getReportSummaryTone,
} from '@/src/lib/utils/reportSummary';

describe('RetailPro Phase 7 — Dashboard, ExcelJS Export, File Policy, Backups & Document Sequences', () => {
  it('normalizes dashboard widgets, deduplicates IDs, and fills missing defaults', () => {
    const normalized = normalizeDashboardWidgets([
      { id: 'analytics_by_period' as never, visible: true, order: 0, cols: 2 }, // deprecated stripped
      { id: 'analytics_by_staff', visible: false, order: 1, cols: 2 },
      { id: 'analytics_by_staff', visible: true, order: 9, cols: 1 }, // duplicate ignored
      { id: 'kpi_sales', visible: true, order: 2, cols: 3 },
    ]);

    expect(normalized).toHaveLength(DEFAULT_DASHBOARD_WIDGETS.length);
    expect(normalized.some((w) => (w.id as string) === 'analytics_by_period')).toBe(false);
    expect(normalized[0]?.id).toBe('analytics_by_staff');
    expect(normalized[0]?.visible).toBe(false);
    expect(normalized[0]?.cols).toBe(2);
    expect(normalized[1]?.id).toBe('kpi_sales');
    expect(normalized[1]?.cols).toBe(3);
    expect(normalized.map((w) => w.order)).toEqual(
      DEFAULT_DASHBOARD_WIDGETS.map((_, idx) => idx),
    );
    expect(normalized.some((w) => w.id === 'kpi_courier_cod')).toBe(true);
    expect(normalized.some((w) => w.id === 'alerts_courier_cod')).toBe(true);
  });

  it('builds a valid multi-page PDF 1.4 binary with A4 MediaBox and application/pdf magic signature', () => {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdfBytes = buildPdfFromJpegPages([
      {
        jpegBytes: fakeJpeg,
        widthPx: 1240,
        heightPx: 1754,
        pageWidthPt: 595.28,
        pageHeightPt: 841.89,
      },
      {
        jpegBytes: fakeJpeg,
        widthPx: 1754,
        heightPx: 1240,
        pageWidthPt: 841.89,
        pageHeightPt: 595.28,
      },
    ]);

    expect(detectFileMimeFromMagicBytes(pdfBytes)).toBe('application/pdf');
    const text = new TextDecoder('latin1').decode(pdfBytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Type /Pages /Count 2');
    expect(text).toContain('/MediaBox [0 0 595.28 841.89]');
    expect(text).toContain('/MediaBox [0 0 841.89 595.28]');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('builds a real styled XLSX workbook buffer with currency, integer, and date formats', async () => {
    const buffer = await buildReportWorkbookBuffer({
      sheetTitle: 'Sales Report',
      reportTitle: 'RetailPro — របាយការណ៍លក់ (Sales Report)',
      subtitle: '2026-11-01 to 2026-11-27',
      columns: [
        { key: 'date', header: 'Date', format: 'date', width: 14 },
        { key: 'invoiceNumber', header: 'Invoice #', width: 18 },
        { key: 'totalUsd', header: 'Total (USD)', format: 'currency_usd', width: 15 },
        { key: 'totalKhr', header: 'Total (KHR)', format: 'currency_khr', width: 18 },
        { key: 'qty', header: 'Qty', format: 'integer', width: 10 },
      ],
      rows: [
        {
          date: '2026-11-26',
          invoiceNumber: 'INV-2026-0001',
          totalUsd: 125.5,
          totalKhr: 514550,
          qty: 3,
        },
      ],
    });

    expect(buffer.byteLength).toBeGreaterThan(2000);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = wb.getWorksheet('Sales Report');
    expect(sheet).toBeDefined();
    expect(sheet?.getRow(1).getCell(1).value).toContain('RetailPro');
    expect(sheet?.getRow(4).getCell(2).value).toBe('Invoice #');
    expect(sheet?.getRow(5).getCell(2).value).toBe('INV-2026-0001');
    expect(sheet?.getRow(5).getCell(3).numFmt).toBe('$#,##0.00');
    expect(sheet?.getRow(5).getCell(4).numFmt).toBe('#,##0 "KHR"');
  });

  it('enforces server file upload MIME/size rules and sanitizes filenames', () => {
    const allowed = ['image/jpeg', 'image/png', 'application/pdf'];
    expect(
      validateFileUploadPolicy({
        mimeType: 'application/pdf',
        sizeBytes: 1024 * 500,
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5_242_880,
      }),
    ).toEqual({ ok: true });

    expect(
      validateFileUploadPolicy({
        mimeType: 'application/x-msdownload',
        sizeBytes: 1024,
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5_242_880,
      }),
    ).toEqual({ ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' });

    expect(
      validateFileUploadPolicy({
        mimeType: 'image/png',
        sizeBytes: 6_000_000,
        allowedMimeTypes: allowed,
        maxFileSizeBytes: 5_242_880,
      }),
    ).toEqual({ ok: false, reason: 'FILE_TOO_LARGE' });

    expect(sanitizeStorageFilename('../../evil script?.png')).toBe('._._evil_script_.png');
  });

  it('verifies backup SHA-256 checksum & schema compatibility before restore and formats document sequence previews', () => {
    const payload = { schemaVersion: 'phase-7', system_settings: [{ id: 1 }] };
    const checksum = computeSha256Hex(payload);

    expect(
      validateBackupForRestore({
        status: 'COMPLETED',
        checksumSha256: checksum,
        schemaVersion: 'phase-7',
        snapshotPayload: payload,
      }),
    ).toEqual({ ok: true });

    const tampered = validateBackupForRestore({
      status: 'COMPLETED',
      checksumSha256: checksum,
      schemaVersion: 'phase-7',
      snapshotPayload: { schemaVersion: 'phase-7', system_settings: [{ id: 2 }] },
    });
    expect(tampered.ok).toBe(false);

    expect(
      formatDocumentSequencePreview({
        prefix: 'INV',
        sequenceYear: 2026,
        startingNumber: 1,
        currentNumber: 41,
        digitLength: 4,
      }),
    ).toBe('INV-2026-0042');
  });

  it('formats bilingual report summary labels, values, and semantic KPI tones cleanly', () => {
    expect(formatReportSummaryLabel('netProfitUsd', 'en')).toBe('Net Profit');
    expect(formatReportSummaryLabel('netProfitUsd', 'km')).toBe('ប្រាក់ចំណេញសុទ្ធ');
    expect(formatReportSummaryLabel('customMetricUsd', 'en')).toBe('Custom Metric (USD)');

    expect(formatReportSummaryValue('netProfitUsd', 1234.5)).toBe('$1,234.50');
    expect(formatReportSummaryValue('grossMarginPct', 34.567)).toBe('34.57%');
    expect(formatReportSummaryValue('invoiceCount', 42)).toBe('42');
    expect(formatReportSummaryValue('totalAmountKhr', 410000)).toBe('410,000 ៛');

    expect(getReportSummaryTone('netProfitUsd', -15)).toBe('negative');
    expect(getReportSummaryTone('netProfitUsd', 250)).toBe('positive');
    expect(getReportSummaryTone('lowStockCount', 0)).toBe('neutral');
    expect(getReportSummaryTone('lowStockCount', 4)).toBe('warning');
    expect(getReportSummaryTone('outOfStockCount', 2)).toBe('negative');
  });
});
