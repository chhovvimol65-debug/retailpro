import { AppError } from '@/src/lib/errors/app-error';
import { fromUnits4, round4, toUnits4 } from '@/src/lib/utils/currency';
import { isCodOrderStuck } from '@/src/lib/utils/posTerminal';
import type {
  CodDeliveryStatus,
  CourierDashboardAlertsSummary,
  CourierDashboardKpis,
  CourierOverdueAlertItem,
  CourierOverdueAlertSeverity,
  CourierShipmentRecord,
  DashboardCourierCodAnalytics,
  PayoutImportPreviewRow,
  PayoutImportPreviewSummary,
  ShipmentReconciliationStatus,
  TripleCheckResult,
  WaybillCandidateSale,
  WaybillMatchReason,
  WaybillReviewStatus,
} from '@/src/types/domain';

export interface CourierFeeRuleParams {
  feePct: number;
  roundingStepKhr: number;
  roundingMode: 'CEIL' | 'ROUND' | 'FLOOR';
  minFeeKhr?: number;
  maxFeeKhr?: number | null;
  toleranceKhr?: number;
}

export const DEFAULT_JT_FEE_RULE: CourierFeeRuleParams = {
  feePct: 1,
  roundingStepKhr: 100,
  roundingMode: 'CEIL',
  minFeeKhr: 0,
  maxFeeKhr: null,
};

/**
 * Normalizes a scanned or typed courier AWB / barcode string.
 * Removes whitespace/newlines and uppercases characters (e.g. " j01438165915 " -> "J01438165915").
 */
export function normalizeAwbNumber(raw: string): string {
  return raw.trim().replace(/\s+/g, '').toUpperCase();
}

/**
 * Checks whether an AWB matches J&T Express Cambodia's standard thermal barcode pattern
 * (e.g. J + 11 digits, allowing J + 10..15 digits for regional variants).
 */
export function isValidJtAwbFormat(awb: string): boolean {
  const norm = normalizeAwbNumber(awb);
  return /^J\d{10,15}$/.test(norm);
}

/**
 * Validates an AWB against a shipping provider's configurable regex pattern.
 * When no pattern is configured (`null` / empty), any non-empty normalized AWB passes.
 */
export function isValidAwbForProviderPattern(
  awb: string,
  awbPattern?: string | null,
): boolean {
  const norm = normalizeAwbNumber(awb);
  if (!norm) return false;
  const trimmedPattern = awbPattern?.trim();
  if (!trimmedPattern) return true;
  if (trimmedPattern === '^J[0-9]{10,15}$' || trimmedPattern === '^J\\d{10,15}$') {
    return isValidJtAwbFormat(norm);
  }
  try {
    return new RegExp(trimmedPattern).test(norm);
  } catch {
    return true;
  }
}

export const WAYBILL_SCAN_MAX_BYTES = 3 * 1024 * 1024;
export const WAYBILL_SCAN_ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export type WaybillScanMimeType = (typeof WAYBILL_SCAN_ALLOWED_MIME_TYPES)[number];

/**
 * Validates a transient base64 image payload before Gemini waybill extraction (no DB/Storage persistence):
 * - Enforces allowed image MIME (`image/jpeg`, `image/png`, `image/webp`) and consistent data URI prefix if present.
 * - Enforces maximum decoded byte size (3 MB so base64 fits inside Vercel 4.5 MB / Express 4500kb JSON budget).
 * - Checks decoded magic bytes match the declared image MIME type.
 */
export function validateWaybillScanImagePayload(
  rawBase64: string,
  mimeType: string,
): { cleanBase64: string; mimeType: WaybillScanMimeType; byteLength: number } {
  if (
    !WAYBILL_SCAN_ALLOWED_MIME_TYPES.includes(mimeType as WaybillScanMimeType)
  ) {
    throw new AppError('FILE_TYPE_NOT_ALLOWED', {
      messages: {
        en: 'Only JPEG, PNG, and WEBP waybill images are supported for scanning.',
        km: 'គាំទ្រតែរូបថតប័ណ្ណដឹកជញ្ជូនប្រភេទ JPEG, PNG និង WEBP ប៉ុណ្ណោះសម្រាប់ការស្កេន។',
      },
    });
  }

  const trimmed = rawBase64.trim();
  let cleanBase64 = trimmed;
  const dataUriMatch = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(trimmed);
  if (dataUriMatch) {
    const declaredUriMime = dataUriMatch[1]!.trim().toLowerCase();
    if (declaredUriMime !== mimeType) {
      throw new AppError('FILE_TYPE_NOT_ALLOWED', {
        messages: {
          en: 'Image data header does not match declared MIME type.',
          km: 'ប្រភេទទិន្នន័យរូបថតមិនត្រូវគ្នាជាមួយប្រភេទឯកសារដែលបានជ្រើសទេ។',
        },
      });
    }
    cleanBase64 = dataUriMatch[2]!;
  }

  cleanBase64 = cleanBase64.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleanBase64)) {
    throw new AppError('VALIDATION_FAILED', {
      messages: {
        en: 'Invalid base64 image payload for waybill scan.',
        km: 'ទម្រង់ទិន្នន័យរូបថត (base64) សម្រាប់ស្កេនប័ណ្ណមិនត្រឹមត្រូវទេ។',
      },
    });
  }

  const decoded = Buffer.from(cleanBase64, 'base64');
  if (decoded.byteLength <= 0) {
    throw new AppError('VALIDATION_FAILED', {
      messages: {
        en: 'Waybill image payload is empty.',
        km: 'ទិន្នន័យរូបថតប័ណ្ណដឹកជញ្ជូនទទេ។',
      },
    });
  }
  if (decoded.byteLength > WAYBILL_SCAN_MAX_BYTES) {
    throw new AppError('FILE_TOO_LARGE', {
      messages: {
        en: 'Waybill image exceeds the 3 MB maximum size for scanning.',
        km: 'ទំហំរូបថតប័ណ្ណដឹកជញ្ជូនលើសពីដែនកំណត់អតិបរមា 3 MB សម្រាប់ស្កេន។',
      },
    });
  }

  const matchesMagic = (() => {
    if (mimeType === 'image/jpeg') {
      return decoded.byteLength >= 3 && decoded[0] === 0xff && decoded[1] === 0xd8 && decoded[2] === 0xff;
    }
    if (mimeType === 'image/png') {
      return (
        decoded.byteLength >= 8 &&
        decoded[0] === 0x89 &&
        decoded[1] === 0x50 &&
        decoded[2] === 0x4e &&
        decoded[3] === 0x47
      );
    }
    if (mimeType === 'image/webp') {
      return (
        decoded.byteLength >= 12 &&
        decoded.subarray(0, 4).toString('ascii') === 'RIFF' &&
        decoded.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    }
    return false;
  })();

  if (!matchesMagic) {
    throw new AppError('FILE_TYPE_NOT_ALLOWED', {
      messages: {
        en: 'Waybill image bytes do not match a valid JPEG, PNG, or WEBP file.',
        km: 'ទិន្នន័យរូបថតមិនមែនជាឯកសារ JPEG, PNG ឬ WEBP ត្រឹមត្រូវទេ។',
      },
    });
  }

  return {
    cleanBase64,
    mimeType: mimeType as WaybillScanMimeType,
    byteLength: decoded.byteLength,
  };
}

/**
 * Validates dual-barcode scan + manual entry ("triple-check"):
 * - Every supplied top/bottom barcode must match the primary `awbNumber`.
 * - `tripleCheckPassed` is true when `awbNumber`, `barcodeTopAwb`, and `barcodeBottomAwb`
 *   are all present and identical after normalization.
 */
export function validateWaybillTripleCheck(input: {
  awbNumber: string;
  barcodeTopAwb?: string | null;
  barcodeBottomAwb?: string | null;
}): TripleCheckResult {
  const normalizedAwb = normalizeAwbNumber(input.awbNumber);
  const normalizedTop = input.barcodeTopAwb?.trim()
    ? normalizeAwbNumber(input.barcodeTopAwb)
    : null;
  const normalizedBottom = input.barcodeBottomAwb?.trim()
    ? normalizeAwbNumber(input.barcodeBottomAwb)
    : null;

  if (normalizedTop && normalizedTop !== normalizedAwb) {
    return {
      valid: false,
      tripleCheckPassed: false,
      normalizedAwb,
      normalizedTop,
      normalizedBottom,
      reason: 'TOP_AWB_MISMATCH',
    };
  }

  if (normalizedBottom && normalizedBottom !== normalizedAwb) {
    return {
      valid: false,
      tripleCheckPassed: false,
      normalizedAwb,
      normalizedTop,
      normalizedBottom,
      reason: 'BOTTOM_AWB_MISMATCH',
    };
  }

  if (normalizedTop && normalizedBottom && normalizedTop !== normalizedBottom) {
    return {
      valid: false,
      tripleCheckPassed: false,
      normalizedAwb,
      normalizedTop,
      normalizedBottom,
      reason: 'TOP_BOTTOM_MISMATCH',
    };
  }

  const tripleCheckPassed = Boolean(
    normalizedAwb &&
      normalizedTop &&
      normalizedBottom &&
      normalizedAwb === normalizedTop &&
      normalizedTop === normalizedBottom,
  );

  return {
    valid: true,
    tripleCheckPassed,
    normalizedAwb,
    normalizedTop,
    normalizedBottom,
    reason: 'OK',
  };
}

/**
 * Computes expected courier COD fee in KHR using the configured percentage & rounding rule.
 * Example (J&T 1% CEIL 100 KHR):
 * - 50,000 KHR -> 500 KHR
 * - 44,000 KHR -> 500 KHR (440 rounded up to nearest 100)
 * - 54,000 KHR -> 600 KHR (540 rounded up to nearest 100)
 * - 0 KHR (Non-COD prepaid) -> 0 KHR
 */
export function computeExpectedCourierFeeKhr(
  codAmountKhr: number,
  rule: CourierFeeRuleParams = DEFAULT_JT_FEE_RULE,
): number {
  const cod = Number.isFinite(codAmountKhr) ? Math.max(0, codAmountKhr) : 0;
  if (cod <= 0) {
    return 0;
  }

  const pct = Number.isFinite(rule.feePct) ? Math.max(0, rule.feePct) : 0;
  const rawFee = (cod * pct) / 100;
  if (rawFee <= 0) {
    return 0;
  }

  const step = Number.isFinite(rule.roundingStepKhr) && rule.roundingStepKhr > 0
    ? rule.roundingStepKhr
    : 100;

  let rounded: number;
  if (rule.roundingMode === 'FLOOR') {
    rounded = Math.floor(rawFee / step + 1e-9) * step;
  } else if (rule.roundingMode === 'ROUND') {
    rounded = Math.round(rawFee / step) * step;
  } else {
    // Subtract tiny epsilon so exact multiples (e.g. 50000 * 1% = 500) do not ceil to 600
    rounded = Math.ceil(rawFee / step - 1e-9) * step;
  }

  if (typeof rule.minFeeKhr === 'number' && Number.isFinite(rule.minFeeKhr) && rule.minFeeKhr > 0) {
    rounded = Math.max(rounded, rule.minFeeKhr);
  }
  if (typeof rule.maxFeeKhr === 'number' && Number.isFinite(rule.maxFeeKhr) && rule.maxFeeKhr >= 0) {
    rounded = Math.min(rounded, rule.maxFeeKhr);
  }

  return Math.max(0, Math.round(rounded));
}

/**
 * Computes net courier payout: Original COD minus Courier Fee.
 * Prepaid delivery fees (PP_CASH) are NOT subtracted from COD payout.
 */
export function computeNetPayoutKhr(codAmountKhr: number, feeKhr: number): number {
  const cod = Number.isFinite(codAmountKhr) ? Math.max(0, codAmountKhr) : 0;
  const fee = Number.isFinite(feeKhr) ? Math.max(0, feeKhr) : 0;
  return Math.max(0, Math.round(cod - fee));
}

export function formatWeightKgLabel(weightKg: number | null | undefined): string {
  if (weightKg === null || weightKg === undefined || !Number.isFinite(weightKg) || weightKg <= 0) {
    return '';
  }
  const clean = Number.isInteger(weightKg) ? String(weightKg) : String(Number(weightKg.toFixed(3)));
  return `${clean}KG`;
}

export function formatCourierStatusDisplay(row: {
  reconciliationStatus: string;
  saleDeliveryStatus?: string | null;
  codAmountKhr: number;
}): { text: string; isPaid: boolean } {
  if (row.reconciliationStatus === 'SETTLED' || row.saleDeliveryStatus === 'COLLECTED') {
    return { text: 'បង់រួច (Paid)', isPaid: true };
  }
  if (row.saleDeliveryStatus === 'RETURNED') {
    return { text: 'ត្រឡប់វិញ (Returned)', isPaid: false };
  }
  if (row.saleDeliveryStatus === 'FAILED') {
    return { text: 'បរាជ័យ (Failed)', isPaid: false };
  }
  if (row.codAmountKhr <= 0) {
    return { text: 'បង់ថ្លៃដឹកមុន (Prepaid)', isPaid: false };
  }
  return { text: 'រង់ចាំ (Unpaid)', isPaid: false };
}

export const COURIER_TRACKING_EXCEL_HEADERS = [
  'ល.រ\n(No.)',
  'កាលបរិច្ឆេទផ្ញើ\n(Ship Date)',
  'លេខប័ណ្ណផ្ញើ\n(Bill No.)',
  'លេខបាកូដ\n(Barcode/AWB)',
  'ឈ្មោះ FB',
  'អ្នកទទួល\n(Recipient)',
  'លេខទូរសព្ទ\n(Phone)',
  'ទម្ងន់\n(Weight)',
  'តម្លៃសេវាផ្ញើ\n(Delivery Fee)',
  'ប្រាក់ COD ដើម\n(Original COD)',
  'សេវាដក ១%\n(J&T Fee 1%)',
  'ប្រាក់ទទួលបានជាក់ស្តែង\n(Net Paid Amount)',
  'ថ្ងៃទទួលបានប្រាក់\n(Payout Date)',
  'ស្ថានភាព\n(Status)',
] as const;

export const COURIER_TRACKING_EXCEL_TITLE =
  'តារាងតាមដាន និងផ្ទៀងផ្ទាត់ការទូទាត់ប្រាក់ COD (J&T Express)';
export const COURIER_TRACKING_EXCEL_SUBTITLE =
  'COD Shipping Tracking & Payment Reconciliation Report';

/**
 * Builds the bilingual 14-column XLSX workbook matching the J&T Express reconciliation template.
 */
export async function buildCourierTrackingWorkbookBuffer(params: {
  rows: CourierShipmentRecord[];
  title?: string;
  subtitle?: string;
}): Promise<Buffer> {
  const excelModule = await import('exceljs');
  const ExcelJS = excelModule.default ?? excelModule;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'RetailPro';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('COD Tracking', {
    views: [{ state: 'frozen', ySplit: 3 }],
  });

  // Row 1: Khmer + Brand Title
  const titleRow = sheet.addRow([params.title ?? COURIER_TRACKING_EXCEL_TITLE]);
  sheet.mergeCells('A1:N1');
  titleRow.height = 28;
  titleRow.getCell(1).font = {
    name: 'Noto Sans Khmer',
    bold: true,
    size: 15,
    color: { argb: 'FF1F3864' },
  };
  titleRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };

  // Row 2: English Subtitle
  const subRow = sheet.addRow([params.subtitle ?? COURIER_TRACKING_EXCEL_SUBTITLE]);
  sheet.mergeCells('A2:N2');
  subRow.height = 20;
  subRow.getCell(1).font = {
    italic: true,
    size: 10,
    color: { argb: 'FF475569' },
  };
  subRow.getCell(1).alignment = { vertical: 'middle', horizontal: 'center' };

  // Row 3: 14-Column Navy Header
  const headerRow = sheet.addRow([...COURIER_TRACKING_EXCEL_HEADERS]);
  headerRow.height = 36;
  headerRow.eachCell((cell) => {
    cell.font = {
      name: 'Noto Sans Khmer',
      bold: true,
      size: 10,
      color: { argb: 'FFFFFFFF' },
    };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1F3864' },
    };
    cell.alignment = {
      vertical: 'middle',
      horizontal: 'center',
      wrapText: true,
    };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF1F3864' } },
      bottom: { style: 'thin', color: { argb: 'FF1F3864' } },
      left: { style: 'thin', color: { argb: 'FF334E7B' } },
      right: { style: 'thin', color: { argb: 'FF334E7B' } },
    };
  });

  // Data Rows
  params.rows.forEach((item, index) => {
    const effectiveFee =
      item.actualCourierFeeKhr !== null && item.actualCourierFeeKhr !== undefined
        ? item.actualCourierFeeKhr
        : item.expectedCourierFeeKhr;
    const effectiveNet = computeNetPayoutKhr(item.codAmountKhr, effectiveFee);
    const statusDisplay = formatCourierStatusDisplay({
      reconciliationStatus: item.reconciliationStatus,
      saleDeliveryStatus: item.saleDeliveryStatus,
      codAmountKhr: item.codAmountKhr,
    });

    const row = sheet.addRow([
      index + 1,
      item.shipDate,
      item.waybillSortingCode ?? '',
      item.awbNumber,
      item.fbPageName ?? '',
      item.recipientNameWaybill ?? '',
      item.recipientPhoneWaybill ?? '',
      formatWeightKgLabel(item.weightKg),
      Math.round(item.deliveryFeeKhr),
      Math.round(item.codAmountKhr),
      Math.round(effectiveFee),
      Math.round(effectiveNet),
      item.payoutDate ?? '',
      statusDisplay.text,
    ]);
    row.height = 22;

    const isEven = index % 2 === 1;
    row.eachCell((cell, colNumber) => {
      cell.font = {
        name: 'Noto Sans Khmer',
        size: 10,
        color: { argb: 'FF1E293B' },
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFD9E1F2' } },
        bottom: { style: 'thin', color: { argb: 'FFD9E1F2' } },
        left: { style: 'thin', color: { argb: 'FFD9E1F2' } },
        right: { style: 'thin', color: { argb: 'FFD9E1F2' } },
      };

      if (colNumber >= 9 && colNumber <= 12) {
        cell.numFmt = '#,##0 "Riels"';
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else if (colNumber === 1 || colNumber === 2 || colNumber === 8 || colNumber === 13) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else if (colNumber === 14) {
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }

      if (colNumber === 14 && statusDisplay.isPaid) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFE2EFDA' },
        };
        cell.font = {
          name: 'Noto Sans Khmer',
          bold: true,
          size: 10,
          color: { argb: 'FF166534' },
        };
      } else if (isEven) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      }
    });
  });

  const columnWidths = [8, 15, 16, 18, 18, 22, 15, 10, 18, 18, 16, 22, 16, 20];
  columnWidths.forEach((width, idx) => {
    sheet.getColumn(idx + 1).width = width;
  });

  sheet.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: 3 + params.rows.length, column: 14 },
  };

  const out = await workbook.xlsx.writeBuffer();
  return Buffer.from(out);
}

/**
 * Normalizes Cambodian phone numbers for matching across waybills and POS customer snapshots.
 * Examples:
 * - "+855 92 741 806" -> "092741806"
 * - "85592741806"     -> "092741806"
 * - "092-741-806"     -> "092741806"
 */
export function normalizeCambodianPhone(raw: string | null | undefined): string {
  if (!raw) return '';
  let digits = raw.replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.startsWith('855') && digits.length >= 10) {
    digits = `0${digits.slice(3)}`;
  }
  return digits;
}

export interface CandidateSaleInputRow {
  id: string;
  invoice_number: string;
  status: string;
  delivery_status?: string | null;
  customer_name_snapshot?: string | null;
  customer_phone_snapshot?: string | null;
  total_usd: number;
  total_khr: number;
  created_at: string;
}

function normalizeMatchText(raw: string | null | undefined): string {
  return (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u1780-\u17ff\s]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Scores how likely a sales invoice matches an extracted waybill.
 * Weighted signals (max 100):
 * - Exact normalized Cambodian phone: +55 (suffix 6+ digits partial: +35)
 * - Exact / close COD total KHR (within 1,000 KHR or 3%): +25
 * - Customer name overlap / containment: +15
 * - Date proximity (<= 3 days from shipDate): +10 (<= 7 days: +5)
 * - COD order priority bonus when COD amount > 0: +5
 */
export function scoreWaybillInvoiceMatch(
  criteria: {
    phone?: string | null;
    recipientName?: string | null;
    codAmountKhr?: number | null;
    shipDate?: string | null;
  },
  sale: CandidateSaleInputRow,
): WaybillCandidateSale {
  let score = 0;
  const reasons: WaybillMatchReason[] = [];

  const normCriteriaPhone = normalizeCambodianPhone(criteria.phone);
  const normSalePhone = normalizeCambodianPhone(sale.customer_phone_snapshot);
  if (normCriteriaPhone.length >= 7 && normSalePhone.length >= 7) {
    if (normCriteriaPhone === normSalePhone) {
      score += 55;
      reasons.push('PHONE_EXACT');
    } else if (
      normCriteriaPhone.slice(-6) === normSalePhone.slice(-6) ||
      normCriteriaPhone.includes(normSalePhone) ||
      normSalePhone.includes(normCriteriaPhone)
    ) {
      score += 35;
      reasons.push('PHONE_PARTIAL');
    }
  }

  const targetCod = Math.max(0, Number(criteria.codAmountKhr ?? 0));
  const saleKhr = Math.max(0, Number(sale.total_khr ?? 0));
  if (targetCod > 0 && saleKhr > 0) {
    const diff = Math.abs(targetCod - saleKhr);
    if (diff <= 1000 || diff / Math.max(targetCod, saleKhr) <= 0.03) {
      score += 25;
      reasons.push('AMOUNT_MATCH');
    }
  }

  const critName = normalizeMatchText(criteria.recipientName);
  const saleName = normalizeMatchText(sale.customer_name_snapshot);
  if (critName.length >= 2 && saleName.length >= 2) {
    if (critName === saleName || critName.includes(saleName) || saleName.includes(critName)) {
      score += 15;
      reasons.push('NAME_MATCH');
    } else {
      const critTokens = new Set(critName.split(' ').filter((t) => t.length >= 2));
      const saleTokens = saleName.split(' ').filter((t) => t.length >= 2);
      const overlap = saleTokens.some((t) => critTokens.has(t));
      if (overlap) {
        score += 10;
        reasons.push('NAME_MATCH');
      }
    }
  }

  const shipMs = criteria.shipDate ? Date.parse(`${criteria.shipDate}T00:00:00Z`) : NaN;
  const createdMs = Date.parse(sale.created_at);
  if (Number.isFinite(shipMs) && Number.isFinite(createdMs)) {
    const diffDays = Math.abs(shipMs - createdMs) / 86_400_000;
    if (diffDays <= 3) {
      score += 10;
      reasons.push('DATE_RECENT');
    } else if (diffDays <= 7) {
      score += 5;
      reasons.push('DATE_RECENT');
    }
  }

  if (targetCod > 0 && sale.status === 'COD') {
    score += 5;
  }

  return {
    saleId: sale.id,
    invoiceNumber: sale.invoice_number,
    status: sale.status,
    deliveryStatus: (sale.delivery_status as CodDeliveryStatus | null) ?? null,
    customerName: sale.customer_name_snapshot ?? '',
    customerPhone: sale.customer_phone_snapshot ?? null,
    totalUsd: Number(sale.total_usd ?? 0),
    totalKhr: Number(sale.total_khr ?? 0),
    createdAt: sale.created_at,
    score: Math.min(100, score),
    matchReasons: reasons,
  };
}

export function rankCandidateSalesForWaybill(
  criteria: {
    phone?: string | null;
    recipientName?: string | null;
    codAmountKhr?: number | null;
    shipDate?: string | null;
  },
  sales: CandidateSaleInputRow[],
  limit = 5,
): WaybillCandidateSale[] {
  const scored = sales
    .filter((s) => s.status !== 'VOIDED')
    .map((sale) => scoreWaybillInvoiceMatch(criteria, sale));

  const hasSearchCriteria = Boolean(
    normalizeCambodianPhone(criteria.phone).length >= 6 ||
      normalizeMatchText(criteria.recipientName).length >= 2 ||
      Number(criteria.codAmountKhr ?? 0) > 0,
  );

  const filtered = hasSearchCriteria
    ? scored.filter((c) => c.score >= 15 || c.status === 'COD')
    : scored;

  filtered.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });

  return filtered.slice(0, Math.max(1, limit));
}

export interface ParsedPayoutExcelRow {
  rowNumber: number;
  shipDate: string | null;
  waybillSortingCode: string | null;
  awbNumber: string;
  fbPageName: string | null;
  recipientName: string | null;
  recipientPhone: string | null;
  weightKg: number | null;
  deliveryFeeKhr: number;
  reportedCodKhr: number;
  reportedCourierFeeKhr: number;
  reportedNetPaidKhr: number;
  payoutDate: string | null;
  reportedStatus: string;
  isPaidStatus: boolean;
}

function extractExcelCellRaw(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('result' in obj && obj.result !== undefined) {
      return extractExcelCellRaw(obj.result);
    }
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => (part && typeof part === 'object' ? String((part as { text?: unknown }).text ?? '') : ''))
        .join('');
    }
    if ('text' in obj && obj.text !== undefined) {
      return String(obj.text);
    }
  }
  return String(value);
}

function extractExcelCellString(value: unknown): string {
  const raw = extractExcelCellRaw(value);
  if (raw === null || raw === undefined) return '';
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  return String(raw).trim();
}

function parseExcelKhrAmount(value: unknown): number {
  const raw = extractExcelCellRaw(value);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.max(0, Math.round(raw));
  }
  const str = extractExcelCellString(raw);
  if (!str) return 0;
  const cleaned = str.replace(/riels?|khr|,|\s/gi, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0;
}

function parseExcelWeightKg(value: unknown): number | null {
  const raw = extractExcelCellRaw(value);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 0 ? Number(raw.toFixed(3)) : null;
  }
  const str = extractExcelCellString(raw);
  if (!str) return null;
  const cleaned = str.replace(/kg|g|\s|,/gi, '');
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed >= 0 ? Number(parsed.toFixed(3)) : null;
}

function parseExcelDateIso(value: unknown): string | null {
  const raw = extractExcelCellRaw(value);
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    // Excel serial date (epoch 1899-12-30)
    const ms = Math.round((raw - 25569) * 86_400_000);
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      return dt.toISOString().slice(0, 10);
    }
  }
  const str = extractExcelCellString(raw);
  if (!str) return null;
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]!.padStart(2, '0')}-${isoMatch[3]!.padStart(2, '0')}`;
  }
  const dmyMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    return `${dmyMatch[3]}-${dmyMatch[2]!.padStart(2, '0')}-${dmyMatch[1]!.padStart(2, '0')}`;
  }
  return null;
}

export function isPayoutPaidStatusText(statusRaw: string | null | undefined): boolean {
  const norm = (statusRaw ?? '').trim().toLowerCase();
  if (!norm) return false;
  if (norm.includes('unpaid') || norm.includes('រង់ចាំ') || norm.includes('prepaid')) return false;
  if (norm.includes('fail') || norm.includes('បរាជ័យ') || norm.includes('return') || norm.includes('ត្រឡប់')) {
    return false;
  }
  return (
    norm.includes('paid') ||
    norm.includes('បង់រួច') ||
    norm.includes('settled') ||
    norm.includes('collected') ||
    norm.includes('completed') ||
    norm.includes('ទូទាត់រួច')
  );
}

type PayoutColumnKey =
  | 'shipDate'
  | 'billNo'
  | 'awb'
  | 'fbPage'
  | 'recipient'
  | 'phone'
  | 'weight'
  | 'deliveryFee'
  | 'originalCod'
  | 'courierFee'
  | 'netPaid'
  | 'payoutDate'
  | 'status';

function detectPayoutColumnKey(headerRaw: string): PayoutColumnKey | null {
  const h = headerRaw.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!h) return null;
  if (h.includes('barcode') || h.includes('awb') || h.includes('លេខបាកូដ') || h.includes('waybill')) {
    return 'awb';
  }
  if (h.includes('ship date') || h.includes('កាលបរិច្ឆេទផ្ញើ')) return 'shipDate';
  if (h.includes('bill no') || h.includes('sorting') || h.includes('លេខប័ណ្ណ')) return 'billNo';
  if (h.includes('fb') || h.includes('facebook') || h.includes('page')) return 'fbPage';
  if (h.includes('recipient') || h.includes('អ្នកទទួល')) return 'recipient';
  if (h.includes('phone') || h.includes('ទូរសព្ទ') || h.includes('ទូរស័ព្ទ')) return 'phone';
  if (h.includes('weight') || h.includes('ទម្ងន់')) return 'weight';
  if (h.includes('delivery fee') || h.includes('សេវាផ្ញើ')) return 'deliveryFee';
  if (h.includes('original cod') || h.includes('ប្រាក់ cod') || (h.includes('cod') && !h.includes('fee'))) {
    return 'originalCod';
  }
  if (h.includes('fee 1%') || h.includes('j&t fee') || h.includes('courier fee') || h.includes('សេវាដក')) {
    return 'courierFee';
  }
  if (h.includes('net paid') || h.includes('ទទួលបានជាក់ស្តែង')) return 'netPaid';
  if (h.includes('payout date') || h.includes('ថ្ងៃទទួលបានប្រាក់')) return 'payoutDate';
  if (h.includes('status') || h.includes('ស្ថានភាព')) return 'status';
  return null;
}

export const MAX_PAYOUT_IMPORT_FILE_BYTES = 3 * 1024 * 1024;

const ALLOWED_XLSX_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/octet-stream',
]);

/**
 * Validates that a courier payout import file is a non-empty .xlsx ZIP container
 * within the allowed size budget (default 3 MB so base64 fits inside the 4 MB JSON limit).
 */
export function validatePayoutImportWorkbookFile(params: {
  filename: string;
  mimeType?: string | null;
  bytes: Uint8Array;
  maxBytes?: number;
}):
  | { ok: true }
  | {
      ok: false;
      errorCode: 'FILE_TYPE_NOT_ALLOWED' | 'FILE_TOO_LARGE' | 'VALIDATION_FAILED';
      en: string;
      km: string;
    } {
  const maxBytes = params.maxBytes ?? MAX_PAYOUT_IMPORT_FILE_BYTES;
  const trimmedName = (params.filename ?? '').trim().toLowerCase();
  if (!trimmedName.endsWith('.xlsx')) {
    return {
      ok: false,
      errorCode: 'FILE_TYPE_NOT_ALLOWED',
      en: 'Only Excel (.xlsx) payout reports are allowed.',
      km: 'អនុញ្ញាតឱ្យផ្ទុកឡើងតែឯកសារ Excel (.xlsx) ប៉ុណ្ណោះ។',
    };
  }

  const normalizedMime = (params.mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (normalizedMime && !ALLOWED_XLSX_MIME_TYPES.has(normalizedMime)) {
    return {
      ok: false,
      errorCode: 'FILE_TYPE_NOT_ALLOWED',
      en: `Unsupported MIME type "${normalizedMime}". Please upload a valid .xlsx Excel file.`,
      km: `ប្រភេទឯកសារ (${normalizedMime}) មិនត្រូវបានអនុញ្ញាតទេ។ សូមផ្ទុកឡើងឯកសារ .xlsx ត្រឹមត្រូវ។`,
    };
  }

  if (!params.bytes || params.bytes.byteLength === 0) {
    return {
      ok: false,
      errorCode: 'VALIDATION_FAILED',
      en: 'Uploaded Excel file is empty (0 bytes).',
      km: 'ឯកសារ Excel ដែលបានផ្ទុកឡើងគឺទទេ (0 bytes)។',
    };
  }

  if (params.bytes.byteLength > maxBytes) {
    const maxMb = (maxBytes / (1024 * 1024)).toFixed(0);
    return {
      ok: false,
      errorCode: 'FILE_TOO_LARGE',
      en: `Uploaded Excel file exceeds the ${maxMb} MB maximum size limit.`,
      km: `ឯកសារ Excel ដែលបានផ្ទុកឡើងមានទំហំធំជាងដែនកំណត់ ${maxMb} MB ។`,
    };
  }

  // .xlsx files are ZIP archives starting with PK\x03\x04 (or PK\x05\x06 for empty zip)
  const hasPkHeader =
    params.bytes.byteLength >= 4 &&
    params.bytes[0] === 0x50 &&
    params.bytes[1] === 0x4b &&
    ((params.bytes[2] === 0x03 && params.bytes[3] === 0x04) ||
      (params.bytes[2] === 0x05 && params.bytes[3] === 0x06));

  if (!hasPkHeader) {
    return {
      ok: false,
      errorCode: 'FILE_TYPE_NOT_ALLOWED',
      en: 'Uploaded file is not a valid .xlsx Excel workbook (invalid ZIP signature).',
      km: 'ឯកសារដែលបានផ្ទុកឡើងមិនមែនជាឯកសារ Excel (.xlsx) ត្រឹមត្រូវទេ។',
    };
  }

  return { ok: true };
}

/**
 * Parses a J&T Express Cambodia 14-column Excel (.xlsx) payout/tracking report.
 * Supports both RetailPro bilingual headers and J&T English/Khmer header variations.
 */
export async function parseJtPayoutWorkbookBuffer(
  buffer: Buffer,
  maxRows = 2000,
): Promise<ParsedPayoutExcelRow[]> {
  const excelModule = await import('exceljs');
  const ExcelJS = excelModule.default ?? excelModule;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const sheet = workbook.worksheets[0];
  if (!sheet) {
    return [];
  }

  let headerRowIdx = -1;
  const colMap = new Map<PayoutColumnKey, number>();

  const maxHeaderScan = Math.min(20, sheet.rowCount || 20);
  for (let r = 1; r <= maxHeaderScan; r++) {
    const row = sheet.getRow(r);
    const candidateMap = new Map<PayoutColumnKey, number>();
    row.eachCell((cell, colNumber) => {
      const label = extractExcelCellString(cell.value);
      const key = detectPayoutColumnKey(label);
      if (key && !candidateMap.has(key)) {
        candidateMap.set(key, colNumber);
      }
    });
    if (candidateMap.has('awb') && candidateMap.size >= 3) {
      headerRowIdx = r;
      candidateMap.forEach((col, key) => colMap.set(key, col));
      break;
    }
  }

  if (headerRowIdx === -1 || !colMap.has('awb')) {
    return [];
  }

  const parsedRows: ParsedPayoutExcelRow[] = [];
  const safeMaxRows = Math.max(1, Math.floor(maxRows));
  const rowLimit = Math.min(sheet.rowCount, headerRowIdx + Math.max(safeMaxRows * 2, safeMaxRows + 50));

  for (let r = headerRowIdx + 1; r <= rowLimit; r++) {
    const row = sheet.getRow(r);
    const getCell = (key: PayoutColumnKey): unknown => {
      const col = colMap.get(key);
      return col ? row.getCell(col).value : null;
    };

    const rawAwb = extractExcelCellString(getCell('awb'));
    const awbNumber = rawAwb ? normalizeAwbNumber(rawAwb) : '';
    if (!awbNumber || awbNumber === 'TOTAL' || awbNumber === 'សរុប') {
      continue;
    }

    const reportedStatus = colMap.has('status') ? extractExcelCellString(getCell('status')) : '';
    const reportedCodKhr = colMap.has('originalCod')
      ? parseExcelKhrAmount(getCell('originalCod'))
      : 0;
    const reportedCourierFeeKhr = colMap.has('courierFee')
      ? parseExcelKhrAmount(getCell('courierFee'))
      : 0;
    const reportedNetPaidKhr = colMap.has('netPaid')
      ? parseExcelKhrAmount(getCell('netPaid'))
      : computeNetPayoutKhr(reportedCodKhr, reportedCourierFeeKhr);
    const deliveryFeeKhr = colMap.has('deliveryFee')
      ? parseExcelKhrAmount(getCell('deliveryFee'))
      : 0;

    parsedRows.push({
      rowNumber: r,
      shipDate: colMap.has('shipDate') ? parseExcelDateIso(getCell('shipDate')) : null,
      waybillSortingCode: colMap.has('billNo')
        ? extractExcelCellString(getCell('billNo')) || null
        : null,
      awbNumber,
      fbPageName: colMap.has('fbPage') ? extractExcelCellString(getCell('fbPage')) || null : null,
      recipientName: colMap.has('recipient')
        ? extractExcelCellString(getCell('recipient')) || null
        : null,
      recipientPhone: colMap.has('phone') ? extractExcelCellString(getCell('phone')) || null : null,
      weightKg: colMap.has('weight') ? parseExcelWeightKg(getCell('weight')) : null,
      deliveryFeeKhr,
      reportedCodKhr,
      reportedCourierFeeKhr,
      reportedNetPaidKhr,
      payoutDate: colMap.has('payoutDate') ? parseExcelDateIso(getCell('payoutDate')) : null,
      reportedStatus: reportedStatus || (reportedCodKhr > 0 ? 'Paid' : 'Prepaid'),
      isPaidStatus: reportedStatus
        ? isPayoutPaidStatusText(reportedStatus)
        : reportedCodKhr > 0 && reportedNetPaidKhr > 0,
    });

    if (parsedRows.length >= safeMaxRows) {
      break;
    }
  }

  return parsedRows;
}

export interface ShipmentMatchForReconciliation {
  id: string;
  awbNumber: string;
  saleId: string | null;
  invoiceNumber: string | null;
  saleStatus: string | null;
  saleDeliveryStatus: CodDeliveryStatus | null;
  codAmountKhr: number;
  expectedCourierFeeKhr: number;
  reviewStatus?: string | null;
  reconciliationStatus: string;
  payoutBatchId?: string | null;
}

/**
 * Compares parsed J&T Excel rows against system CourierShipment records and configurable fee rules.
 */
export function classifyPayoutImportRows(params: {
  excelRows: ParsedPayoutExcelRow[];
  shipmentsByAwb: Map<string, ShipmentMatchForReconciliation>;
  feeRule: CourierFeeRuleParams;
  autoSettleWithinTolerance?: boolean;
}): {
  rows: PayoutImportPreviewRow[];
  summary: PayoutImportPreviewSummary;
} {
  const toleranceKhr = Math.max(0, Number(params.feeRule.toleranceKhr ?? 100));
  const autoSettleWithinTolerance = Boolean(params.autoSettleWithinTolerance ?? false);
  const trackToleranceSummary = params.autoSettleWithinTolerance !== undefined;
  const seenAwbs = new Set<string>();
  const rows: PayoutImportPreviewRow[] = [];

  const summary: PayoutImportPreviewSummary = {
    totalRows: params.excelRows.length,
    matchedCount: 0,
    varianceCount: 0,
    alreadySettledCount: 0,
    unmatchedCount: 0,
    notPaidCount: 0,
    duplicateCount: 0,
    eligibleCodKhr: 0,
    eligibleCourierFeeKhr: 0,
    eligibleNetPayoutKhr: 0,
    ...(trackToleranceSummary
      ? {
          withinToleranceCount: 0,
          autoSettleWithinToleranceEnabled: autoSettleWithinTolerance,
        }
      : {}),
  };

  for (const row of params.excelRows) {
    if (seenAwbs.has(row.awbNumber)) {
      summary.duplicateCount += 1;
      rows.push({
        ...row,
        matchStatus: 'DUPLICATE_IN_FILE',
        shipmentId: null,
        saleId: null,
        invoiceNumber: null,
        saleStatus: null,
        saleDeliveryStatus: null,
        systemCodKhr: null,
        systemExpectedFeeKhr: null,
        systemNetPayoutKhr: null,
        codDiffKhr: 0,
        feeDiffKhr: 0,
        netDiffKhr: 0,
        varianceReasons: ['DUPLICATE_AWB_IN_FILE'],
        canSettle: false,
        defaultSelected: false,
      });
      continue;
    }
    seenAwbs.add(row.awbNumber);

    const matched = params.shipmentsByAwb.get(row.awbNumber);
    if (!matched) {
      summary.unmatchedCount += 1;
      rows.push({
        ...row,
        matchStatus: 'UNMATCHED_AWB',
        shipmentId: null,
        saleId: null,
        invoiceNumber: null,
        saleStatus: null,
        saleDeliveryStatus: null,
        systemCodKhr: null,
        systemExpectedFeeKhr: null,
        systemNetPayoutKhr: null,
        codDiffKhr: 0,
        feeDiffKhr: 0,
        netDiffKhr: 0,
        varianceReasons: ['AWB_NOT_FOUND_IN_SYSTEM'],
        canSettle: false,
        defaultSelected: false,
      });
      continue;
    }

    const systemExpectedFee =
      matched.expectedCourierFeeKhr > 0
        ? matched.expectedCourierFeeKhr
        : computeExpectedCourierFeeKhr(matched.codAmountKhr, params.feeRule);
    const systemNet = computeNetPayoutKhr(matched.codAmountKhr, systemExpectedFee);
    const codDiffKhr = Math.round(row.reportedCodKhr - matched.codAmountKhr);
    const feeDiffKhr = Math.round(row.reportedCourierFeeKhr - systemExpectedFee);
    const netDiffKhr = Math.round(row.reportedNetPaidKhr - systemNet);

    if (matched.reconciliationStatus === 'SETTLED') {
      summary.alreadySettledCount += 1;
      rows.push({
        ...row,
        matchStatus: 'ALREADY_SETTLED',
        shipmentId: matched.id,
        saleId: matched.saleId,
        invoiceNumber: matched.invoiceNumber,
        saleStatus: matched.saleStatus,
        saleDeliveryStatus: matched.saleDeliveryStatus,
        systemCodKhr: matched.codAmountKhr,
        systemExpectedFeeKhr: systemExpectedFee,
        systemNetPayoutKhr: systemNet,
        codDiffKhr,
        feeDiffKhr,
        netDiffKhr,
        varianceReasons: ['ALREADY_SETTLED'],
        canSettle: false,
        defaultSelected: false,
      });
      continue;
    }

    if (matched.payoutBatchId) {
      summary.alreadySettledCount += 1;
      rows.push({
        ...row,
        matchStatus: 'ALREADY_SETTLED',
        shipmentId: matched.id,
        saleId: matched.saleId,
        invoiceNumber: matched.invoiceNumber,
        saleStatus: matched.saleStatus,
        saleDeliveryStatus: matched.saleDeliveryStatus,
        systemCodKhr: matched.codAmountKhr,
        systemExpectedFeeKhr: systemExpectedFee,
        systemNetPayoutKhr: systemNet,
        codDiffKhr,
        feeDiffKhr,
        netDiffKhr,
        varianceReasons: [
          matched.reconciliationStatus === 'VARIANCE_FLAGGED' ||
          matched.reconciliationStatus === 'DISPUTED'
            ? 'VARIANCE_PENDING_RESOLUTION'
            : 'ALREADY_SETTLED',
        ],
        canSettle: false,
        defaultSelected: false,
      });
      continue;
    }

    if (!row.isPaidStatus) {
      summary.notPaidCount += 1;
      rows.push({
        ...row,
        matchStatus: 'NOT_PAID_IN_FILE',
        shipmentId: matched.id,
        saleId: matched.saleId,
        invoiceNumber: matched.invoiceNumber,
        saleStatus: matched.saleStatus,
        saleDeliveryStatus: matched.saleDeliveryStatus,
        systemCodKhr: matched.codAmountKhr,
        systemExpectedFeeKhr: systemExpectedFee,
        systemNetPayoutKhr: systemNet,
        codDiffKhr,
        feeDiffKhr,
        netDiffKhr,
        varianceReasons: ['STATUS_NOT_PAID'],
        canSettle: false,
        defaultSelected: false,
      });
      continue;
    }

    const varianceReasons: string[] = [];
    let blockedBySaleState = false;

    if (!matched.saleId) {
      varianceReasons.push('UNLINKED_WAYBILL');
      blockedBySaleState = true;
    } else if (matched.saleStatus && matched.saleStatus !== 'COD') {
      if (matched.saleStatus === 'VOIDED' || matched.saleStatus === 'VOID_PENDING') {
        varianceReasons.push('SALE_VOIDED');
      } else {
        varianceReasons.push('SALE_NOT_COD');
      }
      blockedBySaleState = true;
    }

    if (matched.reviewStatus === 'DRAFT_AI' || matched.reviewStatus === 'NEEDS_RESCAN') {
      varianceReasons.push('REVIEW_NOT_APPROVED');
      blockedBySaleState = true;
    }
    if (
      (matched.saleStatus === 'VOIDED' || matched.saleStatus === 'VOID_PENDING') &&
      !varianceReasons.includes('SALE_VOIDED')
    ) {
      varianceReasons.push('SALE_VOIDED');
      blockedBySaleState = true;
    }
    if (matched.saleDeliveryStatus === 'FAILED') {
      varianceReasons.push('COD_DELIVERY_FAILED');
      blockedBySaleState = true;
    }
    if (matched.saleDeliveryStatus === 'RETURNED') {
      varianceReasons.push('COD_DELIVERY_RETURNED');
      blockedBySaleState = true;
    }
    if (Math.abs(codDiffKhr) > toleranceKhr) {
      varianceReasons.push('COD_AMOUNT_MISMATCH');
    }
    const expectedFeeForReportedCod = computeExpectedCourierFeeKhr(
      row.reportedCodKhr,
      params.feeRule,
    );
    if (
      Math.abs(row.reportedCourierFeeKhr - expectedFeeForReportedCod) > toleranceKhr ||
      (Math.abs(codDiffKhr) <= toleranceKhr && Math.abs(feeDiffKhr) > toleranceKhr)
    ) {
      varianceReasons.push('COURIER_FEE_DEVIATION');
    }
    const impliedNet = computeNetPayoutKhr(row.reportedCodKhr, row.reportedCourierFeeKhr);
    if (Math.abs(row.reportedNetPaidKhr - impliedNet) > toleranceKhr) {
      varianceReasons.push('NET_MATH_MISMATCH');
    }

    const hasOutOfToleranceDiff = Math.abs(netDiffKhr) > toleranceKhr || varianceReasons.length > 0;
    const maxLineDiff = Math.max(
      Math.abs(codDiffKhr),
      Math.abs(row.reportedCourierFeeKhr - expectedFeeForReportedCod),
      Math.abs(feeDiffKhr),
      Math.abs(netDiffKhr),
      Math.abs(row.reportedNetPaidKhr - impliedNet),
    );
    const isWithinToleranceDiff = !blockedBySaleState && !hasOutOfToleranceDiff && maxLineDiff > 0;

    if (isWithinToleranceDiff && !autoSettleWithinTolerance) {
      varianceReasons.push('WITHIN_TOLERANCE_APPROVAL_REQUIRED');
    }

    const isVariance = varianceReasons.length > 0;
    const canSettle = !blockedBySaleState;

    if (isWithinToleranceDiff && trackToleranceSummary) {
      summary.withinToleranceCount = (summary.withinToleranceCount ?? 0) + 1;
    }

    if (isVariance) {
      summary.varianceCount += 1;
    } else {
      summary.matchedCount += 1;
      summary.eligibleCodKhr += Math.round(row.reportedCodKhr);
      summary.eligibleCourierFeeKhr += Math.round(row.reportedCourierFeeKhr);
      summary.eligibleNetPayoutKhr += Math.round(row.reportedNetPaidKhr);
    }

    rows.push({
      ...row,
      matchStatus: isVariance ? 'VARIANCE' : 'MATCHED',
      shipmentId: matched.id,
      saleId: matched.saleId,
      invoiceNumber: matched.invoiceNumber,
      saleStatus: matched.saleStatus,
      saleDeliveryStatus: matched.saleDeliveryStatus,
      systemCodKhr: matched.codAmountKhr,
      systemExpectedFeeKhr: systemExpectedFee,
      systemNetPayoutKhr: systemNet,
      codDiffKhr,
      feeDiffKhr,
      netDiffKhr,
      varianceReasons,
      canSettle,
      defaultSelected: !isVariance && canSettle,
      ...(isWithinToleranceDiff ? { withinTolerance: true } : {}),
    });
  }

  return { rows, summary };
}

export interface PayoutReconcileToleranceShipment {
  id: string;
  awbNumber: string;
  codAmountKhr: number;
  expectedCourierFeeKhr: number;
  saleId: string | null;
  saleOutstandingUsd: number;
  saleFxRateSnapshot: number | null;
}

export interface PayoutBatchToleranceEvaluation {
  toleranceKhr: number;
  hasWithinToleranceVariance: boolean;
  hasOutOfToleranceVariance: boolean;
  withinToleranceShipmentIds: string[];
  outOfToleranceShipmentIds: string[];
  missingShipmentIds: string[];
}

/**
 * Evaluates reconcile-batch line items against system shipment values and active
 * courier_fee_rules.tolerance_khr so route orchestration can enforce the
 * configurable payout_auto_settle_within_tolerance setting without changing DB rules.
 */
export function evaluatePayoutBatchTolerance(params: {
  items: ReadonlyArray<{
    shipmentId: string;
    reportedCodKhr: number;
    reportedCourierFeeKhr: number;
    reportedNetPaidKhr: number;
  }>;
  shipmentsById: ReadonlyMap<string, PayoutReconcileToleranceShipment>;
  feeRule: CourierFeeRuleParams;
  defaultFxRate: number;
}): PayoutBatchToleranceEvaluation {
  const toleranceKhr = Math.max(0, Math.round(Number(params.feeRule.toleranceKhr ?? 100)));
  const fallbackFx = params.defaultFxRate > 0 ? params.defaultFxRate : 4100;
  const withinToleranceShipmentIds: string[] = [];
  const outOfToleranceShipmentIds: string[] = [];
  const missingShipmentIds: string[] = [];

  for (const item of params.items) {
    const ship = params.shipmentsById.get(item.shipmentId);
    if (!ship) {
      missingShipmentIds.push(item.shipmentId);
      continue;
    }

    const reportedCod = Math.round(Number(item.reportedCodKhr ?? 0));
    const reportedFee = Math.round(Number(item.reportedCourierFeeKhr ?? 0));
    const reportedNet = Math.round(Number(item.reportedNetPaidKhr ?? 0));
    const impliedNet = Math.max(0, reportedCod - reportedFee);
    const netMathDiff = Math.abs(reportedNet - impliedNet);

    const systemCod = Math.round(Number(ship.codAmountKhr ?? 0));
    const systemExpectedFee =
      ship.expectedCourierFeeKhr > 0
        ? Math.round(ship.expectedCourierFeeKhr)
        : computeExpectedCourierFeeKhr(systemCod, params.feeRule);
    const expectedFeeForReportedCod = computeExpectedCourierFeeKhr(reportedCod, params.feeRule);

    const hasSale = Boolean(ship.saleId);
    const saleFx =
      hasSale && ship.saleFxRateSnapshot && ship.saleFxRateSnapshot > 0
        ? Math.round(ship.saleFxRateSnapshot * 100) / 100
        : fallbackFx;
    const invoiceOutstandingKhr = hasSale
      ? Math.round(Math.max(0, Number(ship.saleOutstandingUsd ?? 0)) * saleFx)
      : systemCod;
    const invoiceDiff = hasSale ? Math.abs(systemCod - invoiceOutstandingKhr) : 0;

    const targetCod =
      hasSale && invoiceDiff > toleranceKhr
        ? Math.max(systemCod, invoiceOutstandingKhr)
        : systemCod;
    const targetExpectedFee =
      targetCod === systemCod
        ? systemExpectedFee
        : computeExpectedCourierFeeKhr(targetCod, params.feeRule);
    const targetNet = Math.max(0, targetCod - targetExpectedFee);

    const codDiff = Math.abs(reportedCod - systemCod);
    const reportedCodFeeDiff = Math.abs(reportedFee - expectedFeeForReportedCod);
    const feeDiff = Math.abs(reportedFee - systemExpectedFee);
    const netDiff = Math.abs(reportedNet - targetNet);

    const isOutOfTolerance =
      netMathDiff > toleranceKhr ||
      codDiff > toleranceKhr ||
      reportedCodFeeDiff > toleranceKhr ||
      (codDiff <= toleranceKhr && feeDiff > toleranceKhr) ||
      (hasSale && invoiceDiff > toleranceKhr) ||
      netDiff > toleranceKhr;

    if (isOutOfTolerance) {
      outOfToleranceShipmentIds.push(ship.id);
      continue;
    }

    const maxPayoutLineDiff = Math.max(
      netMathDiff,
      codDiff,
      reportedCodFeeDiff,
      feeDiff,
      netDiff,
    );
    if (maxPayoutLineDiff > 0) {
      withinToleranceShipmentIds.push(ship.id);
    }
  }

  return {
    toleranceKhr,
    hasWithinToleranceVariance: withinToleranceShipmentIds.length > 0,
    hasOutOfToleranceVariance: outOfToleranceShipmentIds.length > 0,
    withinToleranceShipmentIds,
    outOfToleranceShipmentIds,
    missingShipmentIds,
  };
}

export interface CourierDashboardShipmentInput {
  id: string;
  awbNumber: string;
  saleId: string | null;
  invoiceNumber: string | null;
  saleStatus: string | null;
  saleDeliveryStatus: CodDeliveryStatus | string | null;
  recipientName: string | null;
  courierName: string | null;
  shipDate: string;
  createdAt: string;
  updatedAt?: string | null;
  codAmountKhr: number;
  deliveryFeeKhr: number;
  expectedCourierFeeKhr: number;
  actualCourierFeeKhr: number | null;
  netPayoutKhr: number;
  payoutDate: string | null;
  reviewStatus: WaybillReviewStatus | string;
  reconciliationStatus: ShipmentReconciliationStatus | string;
  varianceReason?: string | null;
  payoutBatchId?: string | null;
  reportedNetPaidKhr?: number | null;
  shortageAmountKhr?: number | null;
  courierFxRate?: number | null;
  retailproFxRateSnapshot?: number | null;
  salePaidUsd?: number | null;
  saleWrittenOffUsd?: number | null;
  saleWrittenOffAt?: string | null;
  saleAmountCollectedAt?: string | null;
}

export interface CourierDashboardSaleInput {
  id: string;
  invoiceNumber: string;
  status: string;
  deliveryStatus: CodDeliveryStatus | string | null;
  customerName: string | null;
  courierName: string | null;
  outstandingUsd: number;
  totalKhr: number;
  failedAt?: string | null;
  updatedAt?: string | null;
  createdAt: string;
}

export interface CourierDashboardPayoutBatchInput {
  id: string;
  totalNetPayoutKhr: number;
  totalSettledUsd: number;
  totalShipments: number;
  payoutDate: string;
}

export function emptyCourierDashboardAnalytics(
  thresholdDays = 7,
  schemaPending = false,
): DashboardCourierCodAnalytics {
  const safeThreshold = Math.max(0, Number.isFinite(thresholdDays) ? Math.floor(thresholdDays) : 7);
  const kpis: CourierDashboardKpis = {
    totalShipments: 0,
    codShipmentCount: 0,
    prepaidShipmentCount: 0,
    openCodReceivableKhr: 0,
    openCodReceivableCount: 0,
    settledNetPayoutKhr: 0,
    settledShipmentCount: 0,
    payoutBatchCount: 0,
    batchSettledUsd: 0,
    expectedCourierFeeKhr: 0,
    actualCourierFeeKhr: 0,
    feeVarianceKhr: 0,
    varianceFlaggedCount: 0,
    needsReviewCount: 0,
    unlinkedCodCount: 0,
    stuckCodCount: 0,
    stuckCodAtRiskUsd: 0,
    writtenOffCount: 0,
    writtenOffUsd: 0,
  };
  const alerts: CourierDashboardAlertsSummary = {
    thresholdDays: safeThreshold,
    totalAlertCount: 0,
    highCount: 0,
    mediumCount: 0,
    lowCount: 0,
    stuckFailedCount: 0,
    stuckInTransitCount: 0,
    overdueUnreconciledCount: 0,
    varianceCount: 0,
    reviewOrUnlinkedCount: 0,
    items: [],
  };
  return { schemaPending, kpis, alerts };
}

function computeElapsedDays(refTs: string | null | undefined, nowMs: number): number {
  if (!refTs) return 0;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(refTs) ? `${refTs}T00:00:00Z` : refTs;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 0;
  return Math.floor(Math.max(0, nowMs - ms) / 86_400_000);
}

const ALERT_SEVERITY_WEIGHT: Record<CourierOverdueAlertSeverity, number> = {
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

/**
 * Pure aggregator for Phase 4 Dashboard Courier / COD Reconciliation KPIs & Overdue Alerts.
 * Combines waybill tracking rows (`courier_shipments`), payout batches (`courier_payout_batches`),
 * and open COD invoices (`sales`) so stuck COD orders are surfaced even before a waybill is attached.
 */
export function computeCourierDashboardAnalytics(params: {
  shipments: CourierDashboardShipmentInput[];
  codSales: CourierDashboardSaleInput[];
  payoutBatches: CourierDashboardPayoutBatchInput[];
  stuckDays?: number;
  nowMs?: number;
  alertLimit?: number;
  schemaPending?: boolean;
}): DashboardCourierCodAnalytics {
  const safeThreshold = Math.max(
    0,
    Math.min(3650, Number.isFinite(params.stuckDays) ? Math.floor(params.stuckDays!) : 7),
  );
  const nowMs = typeof params.nowMs === 'number' && Number.isFinite(params.nowMs) ? params.nowMs : Date.now();
  const alertLimit = Math.max(1, Math.min(100, params.alertLimit ?? 20));

  const activeShipments = params.shipments.filter((s) => s.reviewStatus !== 'REJECTED');
  const shipmentBySaleId = new Map<string, CourierDashboardShipmentInput>();
  for (const sh of activeShipments) {
    if (sh.saleId && !shipmentBySaleId.has(sh.saleId)) {
      shipmentBySaleId.set(sh.saleId, sh);
    }
  }

  let codShipmentCount = 0;
  let prepaidShipmentCount = 0;
  let openCodReceivableKhr = 0;
  let openCodReceivableCount = 0;
  let settledNetPayoutKhr = 0;
  let settledShipmentCount = 0;
  let expectedCourierFeeKhr = 0;
  let actualCourierFeeKhr = 0;
  let feeVarianceKhr = 0;
  let varianceFlaggedCount = 0;
  let needsReviewCount = 0;
  let unlinkedCodCount = 0;
  let writtenOffCount = 0;
  let writtenOffUnits4 = 0;

  for (const s of activeShipments) {
    const codKhr = Math.max(0, Math.round(Number(s.codAmountKhr ?? 0)));
    const expectedFee = Math.max(0, Math.round(Number(s.expectedCourierFeeKhr ?? 0)));
    const hasActualFee =
      s.actualCourierFeeKhr !== null &&
      s.actualCourierFeeKhr !== undefined &&
      Number.isFinite(Number(s.actualCourierFeeKhr));
    const actualFee = hasActualFee ? Math.max(0, Math.round(Number(s.actualCourierFeeKhr))) : null;

    if (codKhr > 0) {
      codShipmentCount += 1;
      expectedCourierFeeKhr += expectedFee;
    } else {
      prepaidShipmentCount += 1;
    }

    if (actualFee !== null) {
      actualCourierFeeKhr += actualFee;
      feeVarianceKhr += actualFee - expectedFee;
    }

    const isSettled = s.reconciliationStatus === 'SETTLED';
    const isVoidOrReturned =
      s.saleStatus === 'VOIDED' ||
      s.saleStatus === 'VOID_PENDING' ||
      s.saleDeliveryStatus === 'RETURNED';

    if (codKhr > 0 && !isSettled && !isVoidOrReturned) {
      openCodReceivableKhr += codKhr;
      openCodReceivableCount += 1;
    }

    const writtenOffUsd = Math.max(0, Number(s.saleWrittenOffUsd ?? 0));
    const hasWriteOff = writtenOffUsd > 0.005 || Boolean(s.saleWrittenOffAt);
    if (hasWriteOff) {
      writtenOffCount += 1;
      writtenOffUnits4 += toUnits4(writtenOffUsd);
    }

    if (codKhr > 0 && isSettled) {
      const rawNet =
        s.netPayoutKhr > 0
          ? Math.round(s.netPayoutKhr)
          : computeNetPayoutKhr(codKhr, actualFee ?? expectedFee);

      let collectedNet = rawNet;
      if (hasWriteOff) {
        const fx =
          s.courierFxRate && s.courierFxRate > 0
            ? s.courierFxRate
            : s.retailproFxRateSnapshot && s.retailproFxRateSnapshot > 0
              ? s.retailproFxRateSnapshot
              : 4100;
        if (
          s.salePaidUsd !== null &&
          s.salePaidUsd !== undefined &&
          Number(s.salePaidUsd) <= 0.005 &&
          Number(s.reportedNetPaidKhr ?? 0) <= 0
        ) {
          collectedNet = 0;
        } else if (writtenOffUsd > 0.005) {
          const writtenOffKhr = Math.round(writtenOffUsd * fx);
          collectedNet = Math.max(0, rawNet - writtenOffKhr);
        } else if (s.reportedNetPaidKhr !== null && s.reportedNetPaidKhr !== undefined) {
          collectedNet = Math.max(0, Math.round(s.reportedNetPaidKhr));
        } else {
          collectedNet = 0;
        }
      }

      if (collectedNet > 0) {
        settledNetPayoutKhr += collectedNet;
        settledShipmentCount += 1;
      }
    }

    if (s.reconciliationStatus === 'VARIANCE_FLAGGED' || s.reconciliationStatus === 'DISPUTED') {
      varianceFlaggedCount += 1;
    }
    if (s.reviewStatus === 'DRAFT_AI' || s.reviewStatus === 'NEEDS_RESCAN') {
      needsReviewCount += 1;
    }
    if (!s.saleId && codKhr > 0) {
      unlinkedCodCount += 1;
    }
  }

  let stuckCodCount = 0;
  let stuckCodAtRiskUnits4 = 0;
  let stuckFailedCount = 0;
  let stuckInTransitCount = 0;
  let overdueUnreconciledCount = 0;
  let varianceCount = 0;
  let reviewOrUnlinkedCount = 0;

  const stuckCoveredShipmentIds = new Set<string>();
  const rawAlerts: CourierOverdueAlertItem[] = [];

  // 1. Stuck COD orders (FAILED or IN_TRANSIT >= stuckDays)
  for (const sale of params.codSales) {
    const stuckEval = isCodOrderStuck(
      {
        status: sale.status,
        delivery_status: sale.deliveryStatus,
        failed_at: sale.failedAt,
        updated_at: sale.updatedAt,
        created_at: sale.createdAt,
      },
      safeThreshold,
      nowMs,
    );
    if (!stuckEval.stuck) continue;

    stuckCodCount += 1;
    stuckCodAtRiskUnits4 += Math.max(0, toUnits4(Number(sale.outstandingUsd ?? 0)));

    const linkedShipment = shipmentBySaleId.get(sale.id) ?? null;
    if (linkedShipment) {
      stuckCoveredShipmentIds.add(linkedShipment.id);
    }

    const isFailed = sale.deliveryStatus === 'FAILED';
    if (isFailed) {
      stuckFailedCount += 1;
    } else {
      stuckInTransitCount += 1;
    }

    const severity: CourierOverdueAlertSeverity =
      isFailed || stuckEval.ageDays >= Math.max(14, safeThreshold * 2) ? 'HIGH' : 'MEDIUM';

    rawAlerts.push({
      alertKey: `stuck:${sale.id}`,
      alertType: isFailed ? 'STUCK_COD_FAILED' : 'STUCK_COD_IN_TRANSIT',
      severity,
      saleId: sale.id,
      shipmentId: linkedShipment?.id ?? null,
      invoiceNumber: sale.invoiceNumber,
      awbNumber: linkedShipment?.awbNumber ?? null,
      customerOrRecipient:
        sale.customerName?.trim() || linkedShipment?.recipientName?.trim() || 'Walk-in',
      courierName: sale.courierName ?? linkedShipment?.courierName ?? null,
      deliveryStatus: sale.deliveryStatus ?? null,
      reconciliationStatus: linkedShipment?.reconciliationStatus ?? null,
      reviewStatus: linkedShipment?.reviewStatus ?? null,
      varianceReason: linkedShipment?.varianceReason ?? null,
      ageDays: stuckEval.ageDays,
      amountKhr: Math.round(linkedShipment?.codAmountKhr ?? sale.totalKhr ?? 0),
      amountUsd: round4(Number(sale.outstandingUsd ?? 0)),
      referenceDate: stuckEval.referenceTimestamp ? stuckEval.referenceTimestamp.slice(0, 10) : null,
    });
  }

  // 2. Overdue Unreconciled COD Shipments (DELIVERED or standalone COD >= stuckDays without settlement)
  for (const s of activeShipments) {
    const codKhr = Math.max(0, Math.round(Number(s.codAmountKhr ?? 0)));
    const isVoidOrReturned =
      s.saleStatus === 'VOIDED' ||
      s.saleStatus === 'VOID_PENDING' ||
      s.saleDeliveryStatus === 'RETURNED';
    const refDate = s.shipDate || s.createdAt.slice(0, 10);
    const ageDays = computeElapsedDays(s.shipDate || s.createdAt, nowMs);

    if (
      !stuckCoveredShipmentIds.has(s.id) &&
      codKhr > 0 &&
      s.reconciliationStatus !== 'SETTLED' &&
      !isVoidOrReturned &&
      (s.saleDeliveryStatus === 'DELIVERED' || !s.saleId) &&
      ageDays >= safeThreshold
    ) {
      overdueUnreconciledCount += 1;
      rawAlerts.push({
        alertKey: `overdue:${s.id}`,
        alertType: 'OVERDUE_UNRECONCILED_PAYOUT',
        severity: 'HIGH',
        saleId: s.saleId,
        shipmentId: s.id,
        invoiceNumber: s.invoiceNumber,
        awbNumber: s.awbNumber,
        customerOrRecipient: s.recipientName?.trim() || '—',
        courierName: s.courierName,
        deliveryStatus: s.saleDeliveryStatus,
        reconciliationStatus: s.reconciliationStatus,
        reviewStatus: s.reviewStatus,
        varianceReason: s.varianceReason ?? null,
        ageDays,
        amountKhr: codKhr,
        amountUsd: 0,
        referenceDate: refDate,
      });
    }

    // 3. Variance / Disputed Payouts
    if (s.reconciliationStatus === 'VARIANCE_FLAGGED' || s.reconciliationStatus === 'DISPUTED') {
      varianceCount += 1;
      rawAlerts.push({
        alertKey: `variance:${s.id}`,
        alertType: 'PAYOUT_VARIANCE',
        severity: s.reconciliationStatus === 'DISPUTED' ? 'HIGH' : 'MEDIUM',
        saleId: s.saleId,
        shipmentId: s.id,
        invoiceNumber: s.invoiceNumber,
        awbNumber: s.awbNumber,
        customerOrRecipient: s.recipientName?.trim() || '—',
        courierName: s.courierName,
        deliveryStatus: s.saleDeliveryStatus,
        reconciliationStatus: s.reconciliationStatus,
        reviewStatus: s.reviewStatus,
        varianceReason: s.varianceReason ?? null,
        ageDays,
        amountKhr: codKhr,
        amountUsd: 0,
        referenceDate: refDate,
      });
    }

    // 4. Waybill Needs Rescan / AI Draft / Unlinked COD
    if (s.reviewStatus === 'NEEDS_RESCAN' || s.reviewStatus === 'DRAFT_AI' || (!s.saleId && codKhr > 0)) {
      reviewOrUnlinkedCount += 1;
      const alertType =
        s.reviewStatus === 'NEEDS_RESCAN'
          ? 'NEEDS_RESCAN'
          : s.reviewStatus === 'DRAFT_AI'
            ? 'DRAFT_AI_REVIEW'
            : 'UNLINKED_COD_WAYBILL';
      rawAlerts.push({
        alertKey: `review:${s.id}`,
        alertType,
        severity: s.reviewStatus === 'NEEDS_RESCAN' ? 'MEDIUM' : 'LOW',
        saleId: s.saleId,
        shipmentId: s.id,
        invoiceNumber: s.invoiceNumber,
        awbNumber: s.awbNumber,
        customerOrRecipient: s.recipientName?.trim() || '—',
        courierName: s.courierName,
        deliveryStatus: s.saleDeliveryStatus,
        reconciliationStatus: s.reconciliationStatus,
        reviewStatus: s.reviewStatus,
        varianceReason: s.varianceReason ?? null,
        ageDays,
        amountKhr: codKhr,
        amountUsd: 0,
        referenceDate: refDate,
      });
    }
  }

  rawAlerts.sort((a, b) => {
    const sevDiff = ALERT_SEVERITY_WEIGHT[b.severity] - ALERT_SEVERITY_WEIGHT[a.severity];
    if (sevDiff !== 0) return sevDiff;
    if (b.ageDays !== a.ageDays) return b.ageDays - a.ageDays;
    if (b.amountKhr !== a.amountKhr) return b.amountKhr - a.amountKhr;
    return (b.amountUsd ?? 0) - (a.amountUsd ?? 0);
  });

  const highCount = rawAlerts.filter((a) => a.severity === 'HIGH').length;
  const mediumCount = rawAlerts.filter((a) => a.severity === 'MEDIUM').length;
  const lowCount = rawAlerts.filter((a) => a.severity === 'LOW').length;

  return {
    schemaPending: Boolean(params.schemaPending),
    kpis: {
      totalShipments: activeShipments.length,
      codShipmentCount,
      prepaidShipmentCount,
      openCodReceivableKhr,
      openCodReceivableCount,
      settledNetPayoutKhr,
      settledShipmentCount,
      payoutBatchCount: params.payoutBatches.length,
      batchSettledUsd: fromUnits4(
        params.payoutBatches.reduce((sum, b) => sum + toUnits4(Number(b.totalSettledUsd ?? 0)), 0),
      ),
      expectedCourierFeeKhr,
      actualCourierFeeKhr,
      feeVarianceKhr,
      varianceFlaggedCount,
      needsReviewCount,
      unlinkedCodCount,
      stuckCodCount,
      stuckCodAtRiskUsd: fromUnits4(stuckCodAtRiskUnits4),
      writtenOffCount,
      writtenOffUsd: fromUnits4(writtenOffUnits4),
      noWaybillCount: params.codSales.filter(
        (sale) =>
          sale.status === 'COD' &&
          sale.deliveryStatus !== 'FAILED' &&
          sale.deliveryStatus !== 'RETURNED' &&
          sale.deliveryStatus !== 'COLLECTED' &&
          !shipmentBySaleId.has(sale.id),
      ).length,
    },
    alerts: {
      thresholdDays: safeThreshold,
      totalAlertCount: rawAlerts.length,
      highCount,
      mediumCount,
      lowCount,
      stuckFailedCount,
      stuckInTransitCount,
      overdueUnreconciledCount,
      varianceCount,
      reviewOrUnlinkedCount,
      items: rawAlerts.slice(0, alertLimit),
    },
  };
}



