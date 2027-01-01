import { createHash } from 'node:crypto';
import type { DashboardWidgetConfig, DocumentSequenceRecord } from '@/src/types/domain';

export const DEFAULT_DASHBOARD_WIDGETS: DashboardWidgetConfig[] = [
  { id: 'kpi_sales', visible: true, order: 0, cols: 1 },
  { id: 'kpi_profit', visible: true, order: 1, cols: 1 },
  { id: 'kpi_receivables_payables', visible: true, order: 2, cols: 1 },
  { id: 'kpi_courier_cod', visible: true, order: 3, cols: 3 },
  { id: 'alerts_courier_cod', visible: true, order: 4, cols: 3 },
  { id: 'insights_decisions', visible: true, order: 5, cols: 3 },
  { id: 'analytics_business_trends', visible: true, order: 6, cols: 3 },
  { id: 'analytics_by_product', visible: true, order: 7, cols: 2 },
  { id: 'analytics_by_staff', visible: true, order: 8, cols: 1 },
];

export function normalizeDashboardWidgets(
  input: Array<Omit<DashboardWidgetConfig, 'id'> & { id: string }>,
): DashboardWidgetConfig[] {
  const allowedIds = new Set<string>(DEFAULT_DASHBOARD_WIDGETS.map((w) => w.id));
  const seen = new Set<string>();
  const normalized: DashboardWidgetConfig[] = [];

  for (const w of input) {
    if (!allowedIds.has(w.id) || seen.has(w.id)) continue;
    seen.add(w.id);
    normalized.push({
      id: w.id as DashboardWidgetConfig['id'],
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

export interface ReportExportSheetSection {
  title?: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
}

export interface ReportExportImageSpec {
  buffer: Buffer;
  col: number;
  row: number;
  width: number;
  height: number;
}

export interface ReportExportSheetSpec {
  sheetTitle: string;
  reportTitle: string;
  subtitle?: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
  extraSections?: ReportExportSheetSection[];
  images?: ReportExportImageSpec[];
}

function appendTableSection(
  sheet: import('exceljs').Worksheet,
  columns: ReportExportColumn[],
  rows: Array<Record<string, unknown>>,
  enableAutoFilter: boolean,
) {
  if (columns.length === 0) return;
  const headerValues = columns.map((c) => c.header);
  const headerRow = sheet.addRow(headerValues);
  const headerRowIdx = headerRow.number;
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F766E' },
  };

  for (const r of rows) {
    const rowValues = columns.map((col) => {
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

    columns.forEach((col, colIdx) => {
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

  columns.forEach((col, idx) => {
    const column = sheet.getColumn(idx + 1);
    const targetWidth = col.width ?? Math.max(14, Math.min(40, col.header.length + 6));
    column.width = Math.max(column.width ?? 0, targetWidth);
  });

  if (enableAutoFilter && columns.length > 0) {
    sheet.autoFilter = {
      from: { row: headerRowIdx, column: 1 },
      to: { row: headerRowIdx + rows.length, column: columns.length },
    };
  }
}

function appendFormattedSheet(
  workbook: import('exceljs').Workbook,
  spec: ReportExportSheetSpec,
) {
  const safeSheetName = spec.sheetTitle.slice(0, 31).replace(/[*?:\\/[\]]/g, '_');
  const sheet = workbook.addWorksheet(safeSheetName || 'Report');

  sheet.addRow([spec.reportTitle]);
  sheet.getRow(1).font = { bold: true, size: 14 };
  if (spec.subtitle) {
    sheet.addRow([spec.subtitle]);
    sheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF475569' } };
  }
  sheet.addRow([]);

  const hasExtraSections = Boolean(spec.extraSections && spec.extraSections.length > 0);
  if (spec.columns.length > 0) {
    appendTableSection(sheet, spec.columns, spec.rows, !hasExtraSections);
  }

  if (spec.extraSections && spec.extraSections.length > 0) {
    for (const sec of spec.extraSections) {
      sheet.addRow([]);
      if (sec.title) {
        const titleRow = sheet.addRow([sec.title]);
        titleRow.font = { bold: true, size: 12, color: { argb: 'FF0F172A' } };
      }
      appendTableSection(sheet, sec.columns, sec.rows, false);
    }
  }

  if (spec.images && spec.images.length > 0) {
    for (const img of spec.images) {
      const imageId = workbook.addImage({
        buffer: img.buffer as unknown as import('exceljs').Buffer,
        extension: 'png',
      });
      sheet.addImage(imageId, {
        tl: { col: img.col, row: img.row },
        ext: { width: img.width, height: img.height },
      });
    }
  }
}

export async function buildReportWorkbookBuffer(params: {
  sheetTitle: string;
  reportTitle: string;
  subtitle?: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
  extraSections?: ReportExportSheetSection[];
  images?: ReportExportImageSpec[];
  extraSheets?: ReportExportSheetSpec[];
}): Promise<Buffer> {
  const excelModule = await import('exceljs');
  const ExcelJS = excelModule.default ?? excelModule;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RetailPro';
  workbook.created = new Date();

  appendFormattedSheet(workbook, {
    sheetTitle: params.sheetTitle,
    reportTitle: params.reportTitle,
    subtitle: params.subtitle,
    columns: params.columns,
    rows: params.rows,
    ...(params.extraSections ? { extraSections: params.extraSections } : {}),
    ...(params.images ? { images: params.images } : {}),
  });

  if (params.extraSheets && params.extraSheets.length > 0) {
    for (const extra of params.extraSheets) {
      appendFormattedSheet(workbook, extra);
    }
  }

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

export function normalizeMimeType(mimeType: string): string {
  const base = mimeType.trim().toLowerCase().split(';')[0]?.trim() ?? '';
  if (base === 'image/jpg' || base === 'image/pjpeg') return 'image/jpeg';
  if (base === 'image/x-png') return 'image/png';
  return base;
}

export function detectFileMimeFromMagicBytes(bytes: Uint8Array | Buffer): string | null {
  if (!bytes || bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WEBP: "RIFF" .... "WEBP"
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  // GIF: "GIF87a" or "GIF89a"
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif';
  }

  // PDF: "%PDF-" (allowing optional leading UTF-8 BOM / whitespace within first 16 bytes)
  const scanLimit = Math.min(bytes.length - 5, 16);
  for (let i = 0; i <= scanLimit; i += 1) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return 'application/pdf';
    }
  }

  return null;
}

export function validateFileUploadPolicy(params: {
  mimeType: string;
  sizeBytes: number;
  allowedMimeTypes: string[];
  maxFileSizeBytes: number;
}): { ok: boolean; reason?: 'FILE_TYPE_NOT_ALLOWED' | 'FILE_TOO_LARGE' } {
  const mime = normalizeMimeType(params.mimeType);
  const allowed = params.allowedMimeTypes.map((m) => normalizeMimeType(m));
  if (!allowed.includes(mime)) {
    return { ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' };
  }
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0 || params.sizeBytes > params.maxFileSizeBytes) {
    return { ok: false, reason: 'FILE_TOO_LARGE' };
  }
  return { ok: true };
}

export function validateUploadedFileContent(params: {
  buffer: Uint8Array | Buffer;
  declaredMimeType?: string;
  allowedMimeTypes: string[];
  maxFileSizeBytes: number;
}): {
  ok: boolean;
  reason?: 'FILE_TYPE_NOT_ALLOWED' | 'FILE_TOO_LARGE';
  detectedMimeType?: string;
} {
  if (
    !params.buffer ||
    !Number.isFinite(params.buffer.byteLength) ||
    params.buffer.byteLength <= 0 ||
    params.buffer.byteLength > params.maxFileSizeBytes
  ) {
    return { ok: false, reason: 'FILE_TOO_LARGE' };
  }

  const detected = detectFileMimeFromMagicBytes(params.buffer);
  if (!detected) {
    return { ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' };
  }

  const allowed = params.allowedMimeTypes.map((m) => normalizeMimeType(m));
  if (!allowed.includes(detected)) {
    return { ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' };
  }

  const declared = params.declaredMimeType ? normalizeMimeType(params.declaredMimeType) : '';
  if (declared && declared !== 'application/octet-stream' && declared !== detected) {
    return { ok: false, reason: 'FILE_TYPE_NOT_ALLOWED' };
  }

  return { ok: true, detectedMimeType: detected };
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
