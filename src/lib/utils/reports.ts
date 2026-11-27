import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import type { DashboardWidgetConfig, DocumentSequenceRecord } from '@/src/types/domain';

export const DEFAULT_DASHBOARD_WIDGETS: DashboardWidgetConfig[] = [
  { id: 'kpi_sales', visible: true, order: 0, cols: 1 },
  { id: 'kpi_profit', visible: true, order: 1, cols: 1 },
  { id: 'kpi_receivables_payables', visible: true, order: 2, cols: 1 },
  { id: 'analytics_by_period', visible: true, order: 3, cols: 3 },
  { id: 'analytics_by_product', visible: true, order: 4, cols: 2 },
  { id: 'analytics_by_staff', visible: true, order: 5, cols: 1 },
];

export function normalizeDashboardWidgets(
  input: DashboardWidgetConfig[],
): DashboardWidgetConfig[] {
  const seen = new Set<string>();
  const normalized: DashboardWidgetConfig[] = [];

  for (const w of input) {
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    normalized.push({
      id: w.id,
      visible: Boolean(w.visible),
      order: Number.isFinite(w.order) ? w.order : normalized.length,
      cols: w.cols === 1 || w.cols === 2 || w.cols === 3 ? w.cols : 1,
    });
  }

  for (const fallback of DEFAULT_DASHBOARD_WIDGETS) {
    if (!seen.has(fallback.id)) {
      normalized.push({ ...fallback, order: normalized.length });
    }
  }

  return normalized
    .sort((a, b) => a.order - b.order)
    .map((w, idx) => ({ ...w, order: idx }));
}

export interface ReportExportColumn {
  key: string;
  header: string;
  width?: number;
  format?: 'text' | 'currency_usd' | 'currency_khr' | 'integer' | 'percent' | 'date';
}

export async function buildReportWorkbookBuffer(params: {
  sheetTitle: string;
  reportTitle: string;
  subtitle?: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RetailPro';
  workbook.created = new Date();

  const safeSheetName = params.sheetTitle.slice(0, 31).replace(/[*?:\\/[\]]/g, '_');
  const sheet = workbook.addWorksheet(safeSheetName || 'Report');

  sheet.addRow([params.reportTitle]);
  sheet.getRow(1).font = { bold: true, size: 14 };
  if (params.subtitle) {
    sheet.addRow([params.subtitle]);
    sheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF475569' } };
  }
  sheet.addRow([]);

  const headerRowIdx = params.subtitle ? 4 : 3;
  const headerValues = params.columns.map((c) => c.header);
  const headerRow = sheet.addRow(headerValues);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F766E' },
  };

  for (const r of params.rows) {
    const rowValues = params.columns.map((col) => {
      const val = r[col.key];
      if (val === null || val === undefined) return '';
      if (col.format === 'date' && typeof val === 'string' && val.length >= 10) {
        const dt = new Date(val);
        return Number.isNaN(dt.getTime()) ? val : dt;
      }
      if (
        col.format === 'currency_usd' ||
        col.format === 'currency_khr' ||
        col.format === 'integer' ||
        col.format === 'percent'
      ) {
        const num = Number(val);
        return Number.isFinite(num) ? num : 0;
      }
      return String(val);
    });
    const addedRow = sheet.addRow(rowValues);

    params.columns.forEach((col, colIdx) => {
      const cell = addedRow.getCell(colIdx + 1);
      if (col.format === 'currency_usd') {
        cell.numFmt = '$#,##0.00';
      } else if (col.format === 'currency_khr') {
        cell.numFmt = '#,##0 "KHR"';
      } else if (col.format === 'integer') {
        cell.numFmt = '#,##0';
      } else if (col.format === 'percent') {
        cell.numFmt = '0.00"%"';
      } else if (col.format === 'date') {
        cell.numFmt = 'yyyy-mm-dd';
      }
    });
  }

  params.columns.forEach((col, idx) => {
    const column = sheet.getColumn(idx + 1);
    column.width = col.width ?? Math.max(14, Math.min(40, col.header.length + 6));
  });

  if (params.columns.length > 0) {
    sheet.autoFilter = {
      from: { row: headerRowIdx, column: 1 },
      to: { row: headerRowIdx + params.rows.length, column: params.columns.length },
    };
  }

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

export function validateFileUploadPolicy(params: {
  mimeType: string;
  sizeBytes: number;
  allowedMimeTypes: string[];
  maxFileSizeBytes: number;
}): { ok: boolean; reason?: 'FILE_TYPE_NOT_ALLOWED' | 'FILE_TOO_LARGE' } {
  const mime = params.mimeType.trim().toLowerCase();
  const allowed = params.allowedMimeTypes.map((m) => m.trim().toLowerCase());
  if (!allowed.includes(mime)) {
    return { ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0 || params.sizeBytes > params.maxFileSizeBytes) {
    return { ok: false, reason: 'FILE_TOO_LARGE' };
  }
  return { ok: true };
}

export function sanitizeStorageFilename(filename: string): string {
  const cleaned = filename
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '.');
  return cleaned.slice(0, 120) || 'file';
}

export function computeSha256Hex(payload: unknown): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}

export function validateBackupForRestore(params: {
  status: string;
  checksumSha256: string;
  schemaVersion: string;
  snapshotPayload: unknown;
}): { ok: boolean; reason?: string } {
  if (params.status !== 'COMPLETED' || !params.snapshotPayload) {
    return { ok: false, reason: 'Backup snapshot is incomplete or missing payload.' };
  }
  if (!params.schemaVersion.startsWith('phase-')) {
    return { ok: false, reason: 'Incompatible backup schema version.' };
  }
  const actualChecksum = computeSha256Hex(params.snapshotPayload);
  if (actualChecksum !== params.checksumSha256) {
    return { ok: false, reason: 'Checksum mismatch: backup snapshot failed integrity verification.' };
  }
  return { ok: true };
}

export function formatDocumentSequencePreview(seq: Pick<
  DocumentSequenceRecord,
  'prefix' | 'sequenceYear' | 'startingNumber' | 'currentNumber' | 'digitLength'
>): string {
  const nextNum = Math.max(seq.startingNumber, seq.currentNumber + 1);
  return `${seq.prefix}-${seq.sequenceYear}-${String(nextNum).padStart(seq.digitLength, '0')}`;
}
