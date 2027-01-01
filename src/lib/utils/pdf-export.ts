import { formatMoney } from '@/src/lib/utils/currency';
import {
  formatReportSummaryLabel,
  formatReportSummaryValue,
  getReportSummaryTone,
} from '@/src/lib/utils/reportSummary';
import type { ReportExportColumn } from '@/src/lib/utils/reports';
import type {
  BusinessDecisionInsight,
  BusinessIntelligenceSnapshot,
  Locale,
  ReportAnalyticsPayload,
  ReportTypeKey,
} from '@/src/types/domain';

export interface PdfReportInput {
  reportType: ReportTypeKey;
  titleEn: string;
  titleKm: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
  summary: Record<string, unknown>;
  analytics?: ReportAnalyticsPayload;
  exportedAt?: string;
}

export interface PdfExecutiveSummaryInput {
  locale: Locale;
  periodLabel: string;
  exportedAt: string;
  kpis: {
    totalSalesUsd: number | null;
    invoiceCount: number | null;
    cogsUsd?: number | null;
    grossProfitUsd: number | null;
    operatingExpensesUsd: number | null;
    netProfitUsd?: number | null;
    customerReceivablesUsd: number | null;
    inventoryValuationUsd: number | null;
  };
  businessSummary:
    | BusinessIntelligenceSnapshot
    | {
        ratios: BusinessIntelligenceSnapshot['ratios'];
        cashFlowSummary: BusinessIntelligenceSnapshot['cashFlowSummary'];
        aging: BusinessIntelligenceSnapshot['aging'];
        expenseBreakdown: BusinessIntelligenceSnapshot['expenseBreakdown'];
        slowMovingStock: Array<
          Omit<
            BusinessIntelligenceSnapshot['slowMovingStock'][number],
            'lastSaleDate' | 'valuationUsd'
          > & {
            lastSaleDate?: string | null;
            valuationUsd: number | null;
          }
        >;
        pnlSeries: BusinessIntelligenceSnapshot['pnlSeries'];
      };
  decisionInsights: BusinessDecisionInsight[];
  topProducts: Array<{ nameEn: string; nameKm: string; qtyPcs: number; revenueUsd: number }>;
  topStaff: Array<{ name: string; orders: number; salesUsd: number }>;
}

export interface PdfJpegPage {
  jpegBytes: Uint8Array;
  widthPx: number;
  heightPx: number;
  pageWidthPt: number;
  pageHeightPt: number;
}

/**
 * Builds a valid multi-page PDF 1.4 document embedding high-DPI JPEG page images.
 * Pure TypeScript with zero native or external binary dependencies.
 */
export function buildPdfFromJpegPages(pages: PdfJpegPage[]): Uint8Array {
  if (pages.length === 0) {
    throw new Error('Cannot build PDF with zero pages.');
  }

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0]; // object 0 is always free
  let byteLength = 0;

  const pushBytes = (bytes: Uint8Array) => {
    chunks.push(bytes);
    byteLength += bytes.byteLength;
  };

  const pushStr = (text: string) => {
    pushBytes(encoder.encode(text));
  };

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object allocation:
  // 1 = Catalog, 2 = Pages
  // For page i (0..N-1):
  //   pageObj = 3 + i * 3
  //   imgObj  = 3 + i * 3 + 1
  //   cntObj  = 3 + i * 3 + 2
  const pageObjIds = pages.map((_, idx) => 3 + idx * 3);

  offsets[1] = byteLength;
  pushStr('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets[2] = byteLength;
  pushStr(
    `2 0 obj\n<< /Type /Pages /Count ${pages.length} /Kids [${pageObjIds
      .map((id) => `${id} 0 R`)
      .join(' ')}] >>\nendobj\n`,
  );

  for (let i = 0; i < pages.length; i += 1) {
    const p = pages[i]!;
    const pageId = 3 + i * 3;
    const imgId = pageId + 1;
    const cntId = pageId + 2;
    const wPt = p.pageWidthPt.toFixed(2);
    const hPt = p.pageHeightPt.toFixed(2);

    offsets[pageId] = byteLength;
    pushStr(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${wPt} ${hPt}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`,
    );

    offsets[imgId] = byteLength;
    pushStr(
      `${imgId} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.widthPx} /Height ${p.heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.byteLength} >>\nstream\n`,
    );
    pushBytes(p.jpegBytes);
    pushStr('\nendstream\nendobj\n');

    const contentStream = `q\n${wPt} 0 0 ${hPt} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = encoder.encode(contentStream);
    offsets[cntId] = byteLength;
    pushStr(`${cntId} 0 obj\n<< /Length ${contentBytes.byteLength} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr('\nendstream\nendobj\n');
  }

  const totalObjects = 3 + pages.length * 3;
  const xrefOffset = byteLength;
  pushStr(`xref\n0 ${totalObjects}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id < totalObjects; id += 1) {
    const off = offsets[id] ?? 0;
    pushStr(`${String(off).padStart(10, '0')} 00000 n \n`);
  }

  pushStr(
    `trailer\n<< /Size ${totalObjects} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  const output = new Uint8Array(byteLength);
  let cursor = 0;
  for (const chunk of chunks) {
    output.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return output;
}

const PDF_FONT_STACK = '"Plus Jakarta Sans", "Noto Sans Khmer", system-ui, sans-serif';
const PDF_MONO_STACK = '"JetBrains Mono", "Plus Jakarta Sans", "Noto Sans Khmer", monospace';

function splitGraphemes(text: string, locale: Locale): string[] {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    try {
      const seg = new Intl.Segmenter(locale === 'km' ? 'km' : 'en', {
        granularity: 'grapheme',
      });
      return Array.from(seg.segment(text), (s) => s.segment);
    } catch {
      // Fallback below
    }
  }
  return Array.from(text);
}

function wrapTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  locale: Locale,
  maxLines = 4,
): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return ['—'];
  if (ctx.measureText(clean).width <= maxWidth) return [clean];

  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushWrappedToken = (token: string) => {
    const graphemes = splitGraphemes(token, locale);
    let chunk = '';
    for (const g of graphemes) {
      const next = chunk + g;
      if (chunk && ctx.measureText(next).width > maxWidth) {
        lines.push(chunk);
        chunk = g;
      } else {
        chunk = next;
      }
    }
    if (chunk) {
      current = chunk;
    }
  };

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = '';
    }
    if (ctx.measureText(word).width <= maxWidth) {
      current = word;
    } else {
      pushWrappedToken(word);
    }
  }

  if (current) lines.push(current);

  if (lines.length > maxLines) {
    const clipped = lines.slice(0, maxLines);
    const last = clipped[maxLines - 1] ?? '';
    const gLast = splitGraphemes(last, locale);
    while (gLast.length > 1 && ctx.measureText(`${gLast.join('')}…`).width > maxWidth) {
      gLast.pop();
    }
    clipped[maxLines - 1] = `${gLast.join('')}…`;
    return clipped;
  }

  return lines;
}

function formatReportCellValue(col: ReportExportColumn, val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (col.format === 'currency_usd') return formatMoney(Number(val), 'USD');
  if (col.format === 'currency_khr') return formatMoney(Number(val), 'KHR');
  if (col.format === 'percent') return `${Number(val).toFixed(2)}%`;
  if (col.format === 'integer') return Number(val).toLocaleString();
  return String(val);
}

function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface CanvasPageContext {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  widthPt: number;
  heightPt: number;
  scale: number;
  margin: number;
  contentW: number;
  cursorY: number;
}

function createA4PageContext(
  orientation: 'portrait' | 'landscape',
  scale = 2,
): CanvasPageContext {
  const widthPt = orientation === 'portrait' ? 595.28 : 841.89;
  const heightPt = orientation === 'portrait' ? 841.89 : 595.28;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(widthPt * scale);
  canvas.height = Math.round(heightPt * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context is unavailable for PDF generation.');
  }
  ctx.scale(scale, scale);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, widthPt, heightPt);
  const margin = orientation === 'portrait' ? 30 : 28;
  return {
    canvas,
    ctx,
    widthPt,
    heightPt,
    scale,
    margin,
    contentW: widthPt - margin * 2,
    cursorY: margin,
  };
}

function drawPageHeader(
  page: CanvasPageContext,
  params: {
    brand: string;
    title: string;
    subtitle: string;
    metaRight: string;
    locale: Locale;
    isContinuation?: boolean;
  },
) {
  const { ctx, margin, contentW } = page;
  let y = margin;

  ctx.fillStyle = '#0F766E';
  ctx.font = `700 9px ${PDF_FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillText(params.brand, margin, y + 8);

  ctx.fillStyle = '#64748B';
  ctx.font = `500 8px ${PDF_MONO_STACK}`;
  ctx.textAlign = 'right';
  ctx.fillText(params.metaRight, margin + contentW, y + 8);

  y += 16;

  ctx.fillStyle = '#0F172A';
  ctx.font = `700 ${params.isContinuation ? 11 : 14}px ${PDF_FONT_STACK}`;
  ctx.textAlign = 'left';
  const titleLines = wrapTextToWidth(
    ctx,
    params.isContinuation
      ? `${params.title} (${params.locale === 'km' ? 'តពីទំព័រមុន' : 'Continued'})`
      : params.title,
    contentW,
    params.locale,
    2,
  );
  for (const line of titleLines) {
    ctx.fillText(line, margin, y + 11);
    y += 15;
  }

  if (!params.isContinuation && params.subtitle) {
    ctx.fillStyle = '#475569';
    ctx.font = `400 8.5px ${PDF_FONT_STACK}`;
    const subLines = wrapTextToWidth(ctx, params.subtitle, contentW, params.locale, 2);
    for (const line of subLines) {
      ctx.fillText(line, margin, y + 8);
      y += 12;
    }
  }

  y += 4;
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.moveTo(margin, y);
  ctx.lineTo(margin + contentW, y);
  ctx.stroke();

  page.cursorY = y + 10;
}

function finalizePageFooters(pages: CanvasPageContext[], locale: Locale): PdfJpegPage[] {
  const total = pages.length;
  return pages.map((p, idx) => {
    const { ctx, margin, contentW, heightPt } = p;
    const footerY = heightPt - 18;
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(margin, footerY - 8);
    ctx.lineTo(margin + contentW, footerY - 8);
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = `400 7.5px ${PDF_FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.fillText(
      locale === 'km'
        ? 'ប្រព័ន្ធគ្រប់គ្រងហាង និងគណនេយ្យ RetailPro'
        : 'RetailPro Financial & Operational Reporting',
      margin,
      footerY,
    );

    ctx.textAlign = 'right';
    ctx.font = `600 7.5px ${PDF_MONO_STACK}`;
    ctx.fillText(
      locale === 'km' ? `ទំព័រ ${idx + 1} / ${total}` : `Page ${idx + 1} of ${total}`,
      margin + contentW,
      footerY,
    );

    const jpegDataUrl = p.canvas.toDataURL('image/jpeg', 0.92);
    return {
      jpegBytes: dataUrlToUint8Array(jpegDataUrl),
      widthPx: p.canvas.width,
      heightPx: p.canvas.height,
      pageWidthPt: p.widthPt,
      pageHeightPt: p.heightPt,
    };
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawCanvasChartCard(
  page: CanvasPageContext,
  analytics: ReportAnalyticsPayload,
  title: string,
  locale: Locale,
) {
  const { ctx, margin, contentW } = page;
  const cardH = 148;
  const y0 = page.cursorY;

  ctx.fillStyle = '#F8FAFC';
  ctx.strokeStyle = '#E2E8F0';
  ctx.lineWidth = 0.8;
  drawRoundedRect(ctx, margin, y0, contentW, cardH, 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#0F172A';
  ctx.font = `700 9px ${PDF_FONT_STACK}`;
  ctx.textAlign = 'left';
  ctx.fillText(title, margin + 10, y0 + 15);

  if (analytics.chartKind === 'ranking') {
    const items = analytics.ranking.slice(0, 6);
    if (items.length === 0) {
      ctx.fillStyle = '#64748B';
      ctx.font = `400 8px ${PDF_FONT_STACK}`;
      ctx.fillText(
        locale === 'km' ? 'មិនមានទិន្នន័យក្រាហ្វិកទេ។' : 'No ranking chart data.',
        margin + 10,
        y0 + 38,
      );
      page.cursorY = y0 + cardH + 10;
      return;
    }
    const maxV = Math.max(0.01, ...items.map((it) => Math.max(0, it.valueUsd)));
    const rowStep = 18;
    const labelW = Math.min(180, contentW * 0.34);
    const valW = 68;
    const barWMax = Math.max(60, contentW - labelW - valW - 28);

    items.forEach((it, idx) => {
      const ry = y0 + 30 + idx * rowStep;
      ctx.fillStyle = '#334155';
      ctx.font = `500 7.5px ${PDF_FONT_STACK}`;
      ctx.textAlign = 'left';
      const lbl = `#${idx + 1} ${locale === 'km' ? it.labelKm : it.labelEn}`;
      const [clipped] = wrapTextToWidth(ctx, lbl, labelW - 6, locale, 1);
      ctx.fillText(clipped ?? lbl, margin + 10, ry + 7);

      const barX = margin + 10 + labelW;
      ctx.fillStyle = '#E2E8F0';
      drawRoundedRect(ctx, barX, ry, barWMax, 8, 3);
      ctx.fill();

      const fillW = Math.max(4, Math.min(barWMax, (Math.max(0, it.valueUsd) / maxV) * barWMax));
      ctx.fillStyle = '#087F75';
      drawRoundedRect(ctx, barX, ry, fillW, 8, 3);
      ctx.fill();

      ctx.fillStyle = '#0F172A';
      ctx.font = `600 7.5px ${PDF_MONO_STACK}`;
      ctx.textAlign = 'right';
      ctx.fillText(formatMoney(it.valueUsd, 'USD'), margin + contentW - 10, ry + 7);
    });
    page.cursorY = y0 + cardH + 10;
    return;
  }

  // Time series bar / line visualization
  const pts = analytics.series.slice(-18);
  if (pts.length === 0) {
    ctx.fillStyle = '#64748B';
    ctx.font = `400 8px ${PDF_FONT_STACK}`;
    ctx.fillText(
      locale === 'km' ? 'មិនមានទិន្នន័យក្រាហ្វិកទេ។' : 'No time-series chart data.',
      margin + 10,
      y0 + 38,
    );
    page.cursorY = y0 + cardH + 10;
    return;
  }

  // Legend top right
  const labels = analytics.seriesLabels;
  ctx.font = `500 7.5px ${PDF_FONT_STACK}`;
  ctx.textAlign = 'right';
  const legendItems = [
    { label: locale === 'km' ? labels.primaryKm : labels.primaryEn, color: '#087F75' },
    ...(labels.secondaryEn
      ? [{ label: (locale === 'km' ? labels.secondaryKm : labels.secondaryEn) ?? '', color: '#D97706' }]
      : []),
    ...(labels.tertiaryEn
      ? [{ label: (locale === 'km' ? labels.tertiaryKm : labels.tertiaryEn) ?? '', color: '#16A34A' }]
      : []),
  ];
  let legX = margin + contentW - 10;
  for (let i = legendItems.length - 1; i >= 0; i -= 1) {
    const leg = legendItems[i]!;
    const tw = ctx.measureText(leg.label).width;
    ctx.fillStyle = '#334155';
    ctx.fillText(leg.label, legX, y0 + 15);
    ctx.fillStyle = leg.color;
    ctx.fillRect(legX - tw - 10, y0 + 9, 7, 5);
    legX -= tw + 20;
  }

  const plotL = margin + 48;
  const plotR = margin + contentW - 12;
  const plotT = y0 + 26;
  const plotB = y0 + cardH - 22;
  const plotW = plotR - plotL;
  const plotH = plotB - plotT;

  let maxV = 0;
  let minV = 0;
  for (const pt of pts) {
    for (const v of [pt.primaryUsd, pt.secondaryUsd ?? 0, pt.tertiaryUsd ?? 0]) {
      if (v > maxV) maxV = v;
      if (v < minV) minV = v;
    }
  }
  if (maxV === 0 && minV === 0) maxV = 100;
  maxV = maxV > 0 ? maxV * 1.1 : 0;
  minV = minV < 0 ? minV * 1.1 : 0;
  const span = Math.max(1e-6, maxV - minV);
  const toY = (v: number) => plotT + plotH - ((v - minV) / span) * plotH;
  const zeroY = toY(0);

  for (let step = 0; step <= 3; step += 1) {
    const tv = minV + (span * step) / 3;
    const gy = toY(tv);
    ctx.strokeStyle = Math.abs(tv) < 0.01 ? '#94A3B8' : '#E2E8F0';
    ctx.lineWidth = 0.6;
    ctx.beginPath();
    ctx.moveTo(plotL, gy);
    ctx.lineTo(plotR, gy);
    ctx.stroke();

    ctx.fillStyle = '#64748B';
    ctx.font = `400 7px ${PDF_MONO_STACK}`;
    ctx.textAlign = 'right';
    const shortVal =
      Math.abs(tv) >= 1000 ? `$${(tv / 1000).toFixed(1)}k` : `$${Math.round(tv)}`;
    ctx.fillText(shortVal, plotL - 5, gy + 2.5);
  }

  const stepX = plotW / pts.length;
  const labelEvery = pts.length <= 10 ? 1 : pts.length <= 16 ? 2 : 3;
  const seriesCount = 1 + (labels.secondaryEn ? 1 : 0) + (labels.tertiaryEn ? 1 : 0);

  pts.forEach((pt, idx) => {
    const barGroupW = Math.max(4, stepX * 0.72);
    const singleW = Math.max(2, (barGroupW - (seriesCount - 1) * 1.5) / seriesCount);
    const groupStartX = plotL + idx * stepX + (stepX - barGroupW) / 2;

    const vals: Array<{ val: number; color: string }> = [{ val: pt.primaryUsd, color: '#087F75' }];
    if (labels.secondaryEn) vals.push({ val: pt.secondaryUsd ?? 0, color: '#D97706' });
    if (labels.tertiaryEn) vals.push({ val: pt.tertiaryUsd ?? 0, color: '#16A34A' });

    vals.forEach((s, sIdx) => {
      const yV = toY(s.val);
      const topY = Math.min(yV, zeroY);
      const barH = Math.max(s.val === 0 ? 0 : 1.5, Math.abs(zeroY - yV));
      ctx.fillStyle = s.color;
      ctx.fillRect(groupStartX + sIdx * (singleW + 1.5), topY, singleW, barH);
    });

    if (idx % labelEvery === 0 || idx === pts.length - 1) {
      ctx.fillStyle = '#475569';
      ctx.font = `400 6.8px ${PDF_FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.fillText(
        locale === 'km' ? pt.labelKm : pt.labelEn,
        plotL + idx * stepX + stepX / 2,
        plotB + 12,
      );
    }
  });

  page.cursorY = y0 + cardH + 10;
}

function computeTableColumnWidths(
  columns: ReportExportColumn[],
  totalWidth: number,
): number[] {
  const weights = columns.map((col) => {
    if (col.width && col.width > 0) return col.width;
    if (col.format === 'currency_usd' || col.format === 'currency_khr') return 16;
    if (col.format === 'integer' || col.format === 'percent') return 11;
    if (col.format === 'date') return 13;
    return Math.max(14, Math.min(28, col.header.length + 4));
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  return weights.map((w) => (w / totalWeight) * totalWidth);
}

function renderPaginatedTable(params: {
  pages: CanvasPageContext[];
  orientation: 'portrait' | 'landscape';
  headerMeta: {
    brand: string;
    title: string;
    subtitle: string;
    metaRight: string;
    locale: Locale;
  };
  sectionTitle?: string;
  columns: ReportExportColumn[];
  rows: Array<Record<string, unknown>>;
}) {
  const { pages, orientation, headerMeta, columns, rows } = params;
  if (columns.length === 0) return;

  let page = pages[pages.length - 1]!;
  const bottomLimit = page.heightPt - 34;
  const colWidths = computeTableColumnWidths(columns, page.contentW);
  const compactFont =
    columns.length >= 9 ? 6.7 : columns.length >= 7 ? 7.2 : 7.8;

  const ensureSpace = (neededH: number, drawHeaderAgain: boolean) => {
    if (page.cursorY + neededH <= bottomLimit) return;
    page = createA4PageContext(orientation);
    pages.push(page);
    drawPageHeader(page, { ...headerMeta, isContinuation: true });
    if (drawHeaderAgain) {
      drawTableHeader();
    }
  };

  const drawTableHeader = () => {
    const { ctx, margin, contentW } = page;
    ctx.font = `700 ${compactFont}px ${PDF_FONT_STACK}`;
    const headerLinesPerCol = columns.map((col, idx) =>
      wrapTextToWidth(ctx, col.header, colWidths[idx]! - 6, headerMeta.locale, 2),
    );
    const maxHeaderLines = Math.max(1, ...headerLinesPerCol.map((l) => l.length));
    const headerH = maxHeaderLines * (compactFont + 2.5) + 8;

    if (page.cursorY + headerH + 20 > bottomLimit) {
      page = createA4PageContext(orientation);
      pages.push(page);
      drawPageHeader(page, { ...headerMeta, isContinuation: true });
    }

    ctx.fillStyle = '#0F766E';
    ctx.fillRect(margin, page.cursorY, contentW, headerH);

    let colX = margin;
    columns.forEach((col, idx) => {
      const cw = colWidths[idx]!;
      const isRight = col.format && col.format !== 'text' && col.format !== 'date';
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `700 ${compactFont}px ${PDF_FONT_STACK}`;
      ctx.textAlign = isRight ? 'right' : 'left';
      const lines = headerLinesPerCol[idx] ?? [col.header];
      lines.forEach((ln, lIdx) => {
        ctx.fillText(
          ln,
          isRight ? colX + cw - 4 : colX + 4,
          page.cursorY + 5 + (lIdx + 1) * (compactFont + 1.5),
        );
      });
      colX += cw;
    });
    page.cursorY += headerH;
  };

  if (params.sectionTitle) {
    ensureSpace(36, false);
    page.ctx.fillStyle = '#0F172A';
    page.ctx.font = `700 9.5px ${PDF_FONT_STACK}`;
    page.ctx.textAlign = 'left';
    page.ctx.fillText(params.sectionTitle, page.margin, page.cursorY + 9);
    page.cursorY += 15;
  }

  drawTableHeader();

  if (rows.length === 0) {
    ensureSpace(24, true);
    const { ctx, margin, contentW } = page;
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(margin, page.cursorY, contentW, 22);
    ctx.strokeStyle = '#E2E8F0';
    ctx.strokeRect(margin, page.cursorY, contentW, 22);
    ctx.fillStyle = '#64748B';
    ctx.font = `400 8px ${PDF_FONT_STACK}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      headerMeta.locale === 'km'
        ? 'មិនមានទិន្នន័យត្រូវគ្នានឹងតម្រងទេ។'
        : 'No rows matched the selected filters.',
      margin + contentW / 2,
      page.cursorY + 14,
    );
    page.cursorY += 28;
    return;
  }

  rows.forEach((row, rIdx) => {
    const { ctx } = page;
    const cellLines = columns.map((col, cIdx) => {
      const isNum = col.format && col.format !== 'text' && col.format !== 'date';
      ctx.font = `400 ${compactFont}px ${isNum ? PDF_MONO_STACK : PDF_FONT_STACK}`;
      const raw = formatReportCellValue(col, row[col.key]);
      return wrapTextToWidth(ctx, raw, colWidths[cIdx]! - 7, headerMeta.locale, 4);
    });
    const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
    const rowH = maxLines * (compactFont + 2.6) + 7;

    ensureSpace(rowH, true);

    const { ctx: activeCtx, margin, contentW } = page;
    activeCtx.fillStyle = rIdx % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
    activeCtx.fillRect(margin, page.cursorY, contentW, rowH);
    activeCtx.strokeStyle = '#E2E8F0';
    activeCtx.lineWidth = 0.5;
    activeCtx.beginPath();
    activeCtx.moveTo(margin, page.cursorY + rowH);
    activeCtx.lineTo(margin + contentW, page.cursorY + rowH);
    activeCtx.stroke();

    let colX = margin;
    columns.forEach((col, cIdx) => {
      const cw = colWidths[cIdx]!;
      const isRight = col.format && col.format !== 'text' && col.format !== 'date';
      activeCtx.fillStyle = '#0F172A';
      activeCtx.font = `${isRight ? '600' : '400'} ${compactFont}px ${
        isRight ? PDF_MONO_STACK : PDF_FONT_STACK
      }`;
      activeCtx.textAlign = isRight ? 'right' : 'left';
      const lines = cellLines[cIdx] ?? ['—'];
      lines.forEach((ln, lIdx) => {
        activeCtx.fillText(
          ln,
          isRight ? colX + cw - 4 : colX + 4,
          page.cursorY + 4 + (lIdx + 1) * (compactFont + 1.8),
        );
      });
      colX += cw;
    });

    page.cursorY += rowH;
  });

  page.cursorY += 10;
}

export async function generateReportPdfBytes(params: {
  report: PdfReportInput;
  locale: Locale;
  orientation: 'portrait' | 'landscape';
  periodLabel: string;
}): Promise<Uint8Array> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready.catch(() => undefined);
  }

  const { report, locale, orientation, periodLabel } = params;
  const title = locale === 'km' ? report.titleKm : report.titleEn;
  const subtitle =
    locale === 'km'
      ? `រយៈពេល៖ ${periodLabel} · ទម្រង់៖ A4 ${orientation === 'portrait' ? 'បញ្ឈរ' : 'ផ្ដេក'} · សរុប ${report.rows.length} ជួរ`
      : `Period: ${periodLabel} · Format: A4 ${orientation.toUpperCase()} · ${report.rows.length} rows`;
  const generatedText = report.exportedAt
    ? new Date(report.exportedAt).toLocaleString()
    : new Date().toLocaleString();
  const headerMeta = {
    brand: 'RETAILPRO FINANCIAL REPORT',
    title,
    subtitle,
    metaRight: `${locale === 'km' ? 'បង្កើតនៅ' : 'Generated'}: ${generatedText}`,
    locale,
  };

  const firstPage = createA4PageContext(orientation);
  const pages: CanvasPageContext[] = [firstPage];
  drawPageHeader(firstPage, headerMeta);

  // 1. Summary KPI Cards (up to 8 entries)
  const summaryEntries = Object.entries(report.summary ?? {}).slice(0, 8);
  if (summaryEntries.length > 0) {
    const colsPerRow = orientation === 'landscape' ? 4 : 4;
    const gap = 8;
    const cardW = (firstPage.contentW - gap * (colsPerRow - 1)) / colsPerRow;
    const cardH = 34;

    summaryEntries.forEach(([key, val], idx) => {
      const r = Math.floor(idx / colsPerRow);
      const c = idx % colsPerRow;
      const x = firstPage.margin + c * (cardW + gap);
      const y = firstPage.cursorY + r * (cardH + gap);
      const tone = getReportSummaryTone(key, val);

      firstPage.ctx.fillStyle = '#F8FAFC';
      firstPage.ctx.strokeStyle = '#E2E8F0';
      firstPage.ctx.lineWidth = 0.7;
      drawRoundedRect(firstPage.ctx, x, y, cardW, cardH, 5);
      firstPage.ctx.fill();
      firstPage.ctx.stroke();

      firstPage.ctx.fillStyle = '#64748B';
      firstPage.ctx.font = `500 7px ${PDF_FONT_STACK}`;
      firstPage.ctx.textAlign = 'left';
      const [labelLine] = wrapTextToWidth(
        firstPage.ctx,
        formatReportSummaryLabel(key, locale),
        cardW - 12,
        locale,
        1,
      );
      firstPage.ctx.fillText(labelLine ?? key, x + 6, y + 12);

      firstPage.ctx.fillStyle =
        tone === 'positive'
          ? '#047857'
          : tone === 'negative'
            ? '#BE123C'
            : tone === 'warning'
              ? '#B45309'
              : '#0F172A';
      firstPage.ctx.font = `700 9.5px ${PDF_MONO_STACK}`;
      firstPage.ctx.fillText(formatReportSummaryValue(key, val), x + 6, y + 26);
    });

    const totalRows = Math.ceil(summaryEntries.length / colsPerRow);
    firstPage.cursorY += totalRows * (cardH + gap) + 4;
  }

  // 2. Chart visual
  if (report.analytics && (report.analytics.series.length > 0 || report.analytics.ranking.length > 0)) {
    drawCanvasChartCard(
      firstPage,
      report.analytics,
      locale === 'km' ? `ក្រាហ្វិកវិភាគ — ${report.titleKm}` : `Trend Chart — ${report.titleEn}`,
      locale,
    );
  }

  // 3. Comparison table if present
  if (report.analytics && report.analytics.comparisonRows.length > 0) {
    const compCols: ReportExportColumn[] = [
      { key: 'metric', header: locale === 'km' ? 'មាត្រដ្ឋាន' : 'Metric', width: 32 },
      { key: 'current', header: locale === 'km' ? 'គ្រាបច្ចុប្បន្ន' : 'Current', format: 'text', width: 20 },
      { key: 'previous', header: locale === 'km' ? 'គ្រាប្រៀបធៀប' : 'Compare', format: 'text', width: 20 },
      { key: 'delta', header: locale === 'km' ? 'គម្លាត (%)' : 'Delta (%)', format: 'text', width: 22 },
    ];
    const fmtComp = (v: number, fmt: 'currency_usd' | 'integer' | 'percent') =>
      fmt === 'currency_usd'
        ? formatMoney(v, 'USD')
        : fmt === 'percent'
          ? `${v.toFixed(2)}%`
          : Math.round(v).toLocaleString();
    const compRows = report.analytics.comparisonRows.map((cr) => ({
      metric: locale === 'km' ? cr.labelKm : cr.labelEn,
      current: fmtComp(cr.currentValue, cr.format),
      previous: fmtComp(cr.previousValue, cr.format),
      delta: `${cr.deltaValue >= 0 ? '+' : ''}${fmtComp(cr.deltaValue, cr.format)} (${
        cr.deltaPct === null ? 'New' : `${cr.deltaPct >= 0 ? '+' : ''}${cr.deltaPct.toFixed(1)}%`
      })`,
    }));

    renderPaginatedTable({
      pages,
      orientation,
      headerMeta,
      sectionTitle:
        locale === 'km'
          ? `តារាងប្រៀបធៀបរយៈពេល (${report.analytics.period.from}..${report.analytics.period.to})`
          : `Period Comparison (${report.analytics.period.from}..${report.analytics.period.to})`,
      columns: compCols,
      rows: compRows,
    });
  }

  // 4. Full Data Rows Table
  renderPaginatedTable({
    pages,
    orientation,
    headerMeta,
    sectionTitle:
      locale === 'km'
        ? `តារាងទិន្នន័យលម្អិត (${report.rows.length} ជួរ)`
        : `Detailed Report Rows (${report.rows.length} rows)`,
    columns: report.columns,
    rows: report.rows,
  });

  const pdfPages = finalizePageFooters(pages, locale);
  return buildPdfFromJpegPages(pdfPages);
}

export async function generateExecutiveSummaryPdfBytes(
  input: PdfExecutiveSummaryInput,
  orientation: 'portrait' | 'landscape' = 'landscape',
): Promise<Uint8Array> {
  if (typeof document !== 'undefined' && 'fonts' in document) {
    await document.fonts.ready.catch(() => undefined);
  }

  const { locale, periodLabel, kpis, businessSummary, decisionInsights, topProducts, topStaff } = input;
  const headerMeta = {
    brand: 'RETAILPRO EXECUTIVE BRIEFING',
    title:
      locale === 'km'
        ? 'របាយការណ៍សង្ខេបប្រតិបត្តិ និងការវិភាគអាជីវកម្ម'
        : 'Executive Business Intelligence & Financial Summary',
    subtitle:
      locale === 'km'
        ? `រយៈពេល៖ ${periodLabel} · រូបិយប័ណ្ណគោល៖ USD`
        : `Period: ${periodLabel} · Base Currency: USD`,
    metaRight: `${locale === 'km' ? 'បង្កើតនៅ' : 'Generated'}: ${new Date(input.exportedAt).toLocaleString()}`,
    locale,
  };

  const firstPage = createA4PageContext(orientation);
  const pages: CanvasPageContext[] = [firstPage];
  drawPageHeader(firstPage, headerMeta);

  const r = businessSummary.ratios;
  const cf = businessSummary.cashFlowSummary;
  const kpiCards = [
    {
      label: locale === 'km' ? 'ចំណូលលក់សរុប' : 'Total Sales',
      value: formatMoney(kpis.totalSalesUsd ?? 0, 'USD'),
      color: '#0F172A',
    },
    {
      label: locale === 'km' ? 'ប្រាក់ចំណេញដុល' : 'Gross Profit',
      value: `${formatMoney(kpis.grossProfitUsd ?? 0, 'USD')} (${r.grossMarginPct.toFixed(1)}%)`,
      color: '#047857',
    },
    {
      label: locale === 'km' ? 'ប្រាក់ចំណេញសុទ្ធ' : 'Net Profit',
      value: `${formatMoney(kpis.netProfitUsd ?? 0, 'USD')} (${r.netMarginPct.toFixed(1)}%)`,
      color: (kpis.netProfitUsd ?? 0) >= 0 ? '#047857' : '#BE123C',
    },
    {
      label: locale === 'km' ? 'សាច់ប្រាក់ & ធនាគារ' : 'Closing Cash & Bank',
      value: formatMoney(cf.closingTotalUsd, 'USD'),
      color: '#0F766E',
    },
    {
      label: locale === 'km' ? 'បំណុលអតិថិជន' : 'Customer Receivables',
      value: formatMoney(kpis.customerReceivablesUsd ?? 0, 'USD'),
      color: '#B45309',
    },
    {
      label: locale === 'km' ? 'តម្លៃស្តុក (ឃ្លាំងធំ)' : 'Inventory Value',
      value: formatMoney(kpis.inventoryValuationUsd ?? 0, 'USD'),
      color: '#0F172A',
    },
    {
      label: locale === 'km' ? 'ស្តុកកកស្ទះ (>=60ថ្ងៃ)' : 'Slow Stock (>=60d)',
      value: `${r.slowMovingStockCount} SKUs · ${formatMoney(r.slowMovingStockValueUsd, 'USD')}`,
      color: r.slowMovingStockCount > 0 ? '#B45309' : '#0F172A',
    },
    {
      label: locale === 'km' ? 'គណនី COD 1030' : 'COD Clearing 1030',
      value: formatMoney(cf.codClearing1030Usd, 'USD'),
      color: '#0F172A',
    },
  ];

  const gap = 8;
  const cardW = (firstPage.contentW - gap * 3) / 4;
  const cardH = 34;
  kpiCards.forEach((card, idx) => {
    const rowIdx = Math.floor(idx / 4);
    const colIdx = idx % 4;
    const x = firstPage.margin + colIdx * (cardW + gap);
    const y = firstPage.cursorY + rowIdx * (cardH + gap);

    firstPage.ctx.fillStyle = '#F8FAFC';
    firstPage.ctx.strokeStyle = '#E2E8F0';
    firstPage.ctx.lineWidth = 0.7;
    drawRoundedRect(firstPage.ctx, x, y, cardW, cardH, 5);
    firstPage.ctx.fill();
    firstPage.ctx.stroke();

    firstPage.ctx.fillStyle = '#64748B';
    firstPage.ctx.font = `500 7px ${PDF_FONT_STACK}`;
    firstPage.ctx.textAlign = 'left';
    firstPage.ctx.fillText(card.label, x + 6, y + 12);

    firstPage.ctx.fillStyle = card.color;
    firstPage.ctx.font = `700 9px ${PDF_MONO_STACK}`;
    firstPage.ctx.fillText(card.value, x + 6, y + 26);
  });
  firstPage.cursorY += 2 * (cardH + gap) + 6;

  // Insights Table
  if (decisionInsights.length > 0) {
    renderPaginatedTable({
      pages,
      orientation,
      headerMeta,
      sectionTitle:
        locale === 'km' ? 'ការណែនាំសម្រេចចិត្តអាជីវកម្ម' : 'Automated Decision Insights',
      columns: [
        { key: 'severity', header: locale === 'km' ? 'កម្រិត' : 'Severity', width: 10 },
        { key: 'title', header: locale === 'km' ? 'ប្រធានបទ' : 'Insight', width: 24 },
        { key: 'finding', header: locale === 'km' ? 'ការរកឃើញ' : 'Finding', width: 34 },
        { key: 'action', header: locale === 'km' ? 'សកម្មភាពណែនាំ' : 'Recommended Action', width: 32 },
      ],
      rows: decisionInsights.map((ins) => ({
        severity: ins.severity,
        title: `${locale === 'km' ? ins.titleKm : ins.titleEn} (${ins.metricValue})`,
        finding: locale === 'km' ? ins.findingKm : ins.findingEn,
        action: locale === 'km' ? ins.actionKm : ins.actionEn,
      })),
    });
  }

  // Top Products
  if (topProducts.length > 0) {
    renderPaginatedTable({
      pages,
      orientation,
      headerMeta,
      sectionTitle: locale === 'km' ? 'ផលិតផលលក់ដាច់កំពូល' : 'Top Selling Products',
      columns: [
        { key: 'product', header: locale === 'km' ? 'ផលិតផល' : 'Product', width: 55 },
        { key: 'qty', header: locale === 'km' ? 'ចំនួន' : 'Qty', format: 'integer', width: 20 },
        { key: 'revenue', header: locale === 'km' ? 'ចំណូល (USD)' : 'Revenue (USD)', format: 'currency_usd', width: 25 },
      ],
      rows: topProducts.map((p) => ({
        product: locale === 'km' ? p.nameKm : p.nameEn,
        qty: p.qtyPcs,
        revenue: p.revenueUsd,
      })),
    });
  }

  // Staff Performance
  if (topStaff.length > 0) {
    renderPaginatedTable({
      pages,
      orientation,
      headerMeta,
      sectionTitle: locale === 'km' ? 'ការលក់តាមបុគ្គលិក' : 'Performance by Staff',
      columns: [
        { key: 'staff', header: locale === 'km' ? 'បុគ្គលិក' : 'Staff Member', width: 55 },
        { key: 'orders', header: locale === 'km' ? 'វិក្កយបត្រ' : 'Orders', format: 'integer', width: 20 },
        { key: 'sales', header: locale === 'km' ? 'សរុប (USD)' : 'Total Sales (USD)', format: 'currency_usd', width: 25 },
      ],
      rows: topStaff.map((s) => ({
        staff: s.name,
        orders: s.orders,
        sales: s.salesUsd,
      })),
    });
  }

  const pdfPages = finalizePageFooters(pages, locale);
  return buildPdfFromJpegPages(pdfPages);
}

export function triggerPdfBlobDownload(pdfBytes: Uint8Array, filename: string) {
  const safeCopy = new Uint8Array(pdfBytes.byteLength);
  safeCopy.set(pdfBytes);
  const blob = new Blob([safeCopy.buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
