import { deflateSync } from 'node:zlib';
import type {
  AgingBucketsSummary,
  CashFlowTrendBucket,
  ExpenseCategoryBreakdownItem,
  PnlTrendBucket,
  SlowMovingStockItem,
  TopProductPerformanceItem,
} from '@/src/types/domain';

// Minimal 5x7 crisp bitmap font (ASCII printable subset) for server-side pure-TS PNG chart labels.
const FONT_5X7: Record<string, string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  a: ['00000', '00000', '01110', '00001', '01111', '10001', '01111'],
  b: ['10000', '10000', '10110', '11001', '10001', '10001', '11110'],
  c: ['00000', '00000', '01110', '10000', '10000', '10001', '01110'],
  d: ['00001', '00001', '01101', '10011', '10001', '10001', '01111'],
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01110'],
  f: ['00110', '01001', '01000', '11100', '01000', '01000', '01000'],
  g: ['00000', '01111', '10001', '10001', '01111', '00001', '01110'],
  h: ['10000', '10000', '10110', '11001', '10001', '10001', '10001'],
  i: ['00100', '00000', '01100', '00100', '00100', '00100', '01110'],
  j: ['00010', '00000', '00110', '00010', '00010', '10010', '01100'],
  k: ['10000', '10000', '10010', '10100', '11000', '10100', '10010'],
  l: ['01100', '00100', '00100', '00100', '00100', '00100', '01110'],
  m: ['00000', '00000', '11010', '10101', '10101', '10001', '10001'],
  n: ['00000', '00000', '10110', '11001', '10001', '10001', '10001'],
  o: ['00000', '00000', '01110', '10001', '10001', '10001', '01110'],
  p: ['00000', '00000', '11110', '10001', '11110', '10000', '10000'],
  q: ['00000', '00000', '01101', '10011', '01111', '00001', '00001'],
  r: ['00000', '00000', '10110', '11001', '10000', '10000', '10000'],
  s: ['00000', '00000', '01111', '10000', '01110', '00001', '11110'],
  t: ['01000', '01000', '11100', '01000', '01000', '01001', '00110'],
  u: ['00000', '00000', '10001', '10001', '10001', '10011', '01101'],
  v: ['00000', '00000', '10001', '10001', '10001', '01010', '00100'],
  w: ['00000', '00000', '10001', '10001', '10101', '10101', '01010'],
  x: ['00000', '00000', '10001', '01010', '00100', '01010', '10001'],
  y: ['00000', '00000', '10001', '10001', '01111', '00001', '01110'],
  z: ['00000', '00000', '11111', '00010', '00100', '01000', '11111'],
  '$': ['00100', '01111', '10100', '01110', '00101', '11110', '00100'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00000', '00110', '01100'],
  ':': ['00000', '01100', '01100', '00000', '01100', '01100', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '&': ['01100', '10010', '10100', '01000', '10101', '10010', '01101'],
  '>': ['10000', '01000', '00100', '00010', '00100', '01000', '10000'],
  '<': ['00001', '00010', '00100', '01000', '00100', '00010', '00001'],
  '#': ['01010', '11111', '01010', '01010', '11111', '01010', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
};

type Rgb = readonly [number, number, number];

const PALETTE = {
  bg: [255, 255, 255] as Rgb,
  headerBg: [248, 250, 252] as Rgb,
  border: [226, 232, 240] as Rgb,
  grid: [241, 245, 249] as Rgb,
  axis: [148, 163, 184] as Rgb,
  ink: [15, 23, 42] as Rgb,
  muted: [100, 116, 139] as Rgb,
  teal: [15, 118, 110] as Rgb,
  tealLight: [20, 184, 166] as Rgb,
  green: [22, 163, 74] as Rgb,
  amber: [217, 119, 6] as Rgb,
  red: [220, 38, 38] as Rgb,
  slate: [100, 116, 139] as Rgb,
  indigo: [79, 70, 229] as Rgb,
  sky: [2, 132, 199] as Rgb,
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = (CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([lenBuf, combined, crcBuf]);
}

class Canvas2D {
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;

  constructor(width: number, height: number, bg: Rgb = PALETTE.bg) {
    this.width = width;
    this.height = height;
    this.rgba = new Uint8Array(width * height * 4);
    this.fillRect(0, 0, width, height, bg);
  }

  blendPixel(x: number, y: number, color: Rgb, alpha = 1) {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height || alpha <= 0) return;
    const idx = (iy * this.width + ix) * 4;
    if (alpha >= 1) {
      this.rgba[idx] = color[0];
      this.rgba[idx + 1] = color[1];
      this.rgba[idx + 2] = color[2];
      this.rgba[idx + 3] = 255;
      return;
    }
    const inv = 1 - alpha;
    this.rgba[idx] = Math.round(this.rgba[idx]! * inv + color[0] * alpha);
    this.rgba[idx + 1] = Math.round(this.rgba[idx + 1]! * inv + color[1] * alpha);
    this.rgba[idx + 2] = Math.round(this.rgba[idx + 2]! * inv + color[2] * alpha);
    this.rgba[idx + 3] = 255;
  }

  fillRect(x: number, y: number, w: number, h: number, color: Rgb, alpha = 1) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.width, Math.ceil(x + w));
    const y1 = Math.min(this.height, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        this.blendPixel(px, py, color, alpha);
      }
    }
  }

  strokeRect(x: number, y: number, w: number, h: number, color: Rgb, thickness = 1) {
    this.fillRect(x, y, w, thickness, color);
    this.fillRect(x, y + h - thickness, w, thickness, color);
    this.fillRect(x, y, thickness, h, color);
    this.fillRect(x + w - thickness, y, thickness, h, color);
  }

  drawLine(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    color: Rgb,
    thickness = 1.6,
    dashed = false,
  ) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.01) return;
    const steps = Math.max(1, Math.ceil(dist * 1.5));
    const half = thickness / 2;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const along = t * dist;
      if (dashed && Math.floor(along / 5) % 2 === 1) continue;
      const px = x0 + dx * t;
      const py = y0 + dy * t;
      const minX = Math.floor(px - half - 0.5);
      const maxX = Math.ceil(px + half + 0.5);
      const minY = Math.floor(py - half - 0.5);
      const maxY = Math.ceil(py + half + 0.5);
      for (let iy = minY; iy <= maxY; iy += 1) {
        for (let ix = minX; ix <= maxX; ix += 1) {
          const d = Math.hypot(ix - px, iy - py);
          if (d <= half + 0.6) {
            const cov = Math.max(0, Math.min(1, half + 0.6 - d));
            this.blendPixel(ix, iy, color, cov);
          }
        }
      }
    }
  }

  fillCircle(cx: number, cy: number, radius: number, color: Rgb) {
    const minX = Math.floor(cx - radius - 1);
    const maxX = Math.ceil(cx + radius + 1);
    const minY = Math.floor(cy - radius - 1);
    const maxY = Math.ceil(cy + radius + 1);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const d = Math.hypot(x - cx, y - cy);
        if (d <= radius + 0.6) {
          this.blendPixel(x, y, color, Math.min(1, radius + 0.6 - d));
        }
      }
    }
  }

  measureText(text: string, scale = 1.6): number {
    if (!text) return 0;
    return text.length * 6 * scale;
  }

  drawText(
    text: string,
    x: number,
    y: number,
    color: Rgb,
    scale = 1.6,
    align: 'left' | 'right' | 'center' = 'left',
  ) {
    const clean = toAsciiLabel(text);
    const totalW = this.measureText(clean, scale);
    let startX = x;
    if (align === 'right') startX = x - totalW;
    else if (align === 'center') startX = x - totalW / 2;

    const pxStep = Math.max(1, Math.round(scale));
    let cursor = Math.round(startX);
    const baseY = Math.round(y);
    for (let i = 0; i < clean.length; i += 1) {
      const glyph = FONT_5X7[clean[i]!] ?? FONT_5X7[' ']!;
      for (let row = 0; row < 7; row += 1) {
        const rowBits = glyph[row]!;
        for (let col = 0; col < 5; col += 1) {
          if (rowBits[col] === '1') {
            this.fillRect(
              cursor + col * scale,
              baseY + row * scale,
              pxStep,
              pxStep,
              color,
            );
          }
        }
      }
      cursor += Math.round(6 * scale);
    }
  }

  toPngBuffer(): Buffer {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(this.width, 0);
    ihdr.writeUInt32BE(this.height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = this.width * 4;
    const raw = Buffer.alloc(this.height * (stride + 1));
    for (let y = 0; y < this.height; y += 1) {
      const rowOffset = y * (stride + 1);
      raw[rowOffset] = 0; // filter type None
      raw.set(this.rgba.subarray(y * stride, (y + 1) * stride), rowOffset + 1);
    }
    const idat = deflateSync(raw, { level: 6 });

    return Buffer.concat([
      signature,
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
  }
}

function toAsciiLabel(input: string): string {
  return String(input ?? '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(input: string, maxChars: number): string {
  const clean = toAsciiLabel(input);
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 2))}..`;
}

function formatAxisUsd(val: number): string {
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  return `${sign}$${abs.toFixed(0)}`;
}

function drawCardFrame(
  canvas: Canvas2D,
  title: string,
  subtitle: string,
): { headerBottom: number } {
  canvas.fillRect(0, 0, canvas.width, 54, PALETTE.headerBg);
  canvas.strokeRect(0, 0, canvas.width, canvas.height, PALETTE.border, 1);
  canvas.drawLine(0, 54, canvas.width, 54, PALETTE.border, 1);
  canvas.drawText(title, 18, 12, PALETTE.ink, 2);
  canvas.drawText(subtitle, 18, 34, PALETTE.muted, 1.35);
  return { headerBottom: 54 };
}

export function isValidPngBuffer(buf: Buffer): boolean {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return false;
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[i] !== sig[i]) return false;
  }
  return buf.subarray(12, 16).toString('ascii') === 'IHDR';
}

export function renderPnlTrendChartPng(params: {
  series: PnlTrendBucket[];
  periodLabel: string;
  hasPrevious: boolean;
}): Buffer {
  const width = 880;
  const height = 350;
  const c = new Canvas2D(width, height);
  drawCardFrame(
    c,
    'REVENUE, COGS & NET PROFIT TREND',
    truncateText(params.periodLabel, 90),
  );

  // Legend
  const legendItems: Array<{ label: string; color: Rgb; dashed?: boolean }> = [
    { label: 'Net Revenue', color: PALETTE.teal },
    { label: 'COGS', color: PALETTE.amber },
    { label: 'Net Profit', color: PALETTE.green },
    ...(params.hasPrevious ? [{ label: 'Prev Period Rev', color: PALETTE.slate, dashed: true }] : []),
  ];
  let lx = 20;
  for (const item of legendItems) {
    if (item.dashed) {
      c.drawLine(lx, 72, lx + 16, 72, item.color, 2, true);
    } else {
      c.fillRect(lx, 67, 14, 10, item.color);
    }
    c.drawText(item.label, lx + 20, 67, PALETTE.ink, 1.35);
    lx += c.measureText(item.label, 1.35) + 40;
  }

  const pts = params.series.slice(-18);
  if (pts.length === 0) {
    c.drawText('No P&L data available for selected period', width / 2, 195, PALETTE.muted, 1.8, 'center');
    return c.toPngBuffer();
  }

  const padL = 78;
  const padR = 24;
  const padT = 92;
  const padB = 40;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let minV = 0;
  let maxV = 0;
  for (const p of pts) {
    const vals = [p.netRevenueUsd, p.cogsUsd, p.netProfitUsd, p.previous?.netRevenueUsd ?? 0];
    for (const v of vals) {
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  if (maxV === 0 && minV === 0) maxV = 100;
  else {
    maxV = maxV > 0 ? maxV * 1.15 : 0;
    minV = minV < 0 ? minV * 1.15 : 0;
  }
  const span = Math.max(1, maxV - minV);
  const toY = (v: number) => padT + plotH - ((v - minV) / span) * plotH;
  const zeroY = toY(0);

  for (let i = 0; i <= 4; i += 1) {
    const tick = minV + (span * i) / 4;
    const y = toY(tick);
    const isZero = Math.abs(tick) < 0.01;
    c.drawLine(padL, y, width - padR, y, isZero ? PALETTE.axis : PALETTE.grid, 1, !isZero);
    c.drawText(formatAxisUsd(tick), padL - 8, y - 5, PALETTE.muted, 1.35, 'right');
  }

  const stepX = plotW / pts.length;
  const prevLinePts: Array<{ x: number; y: number }> = [];
  const labelStride = pts.length <= 10 ? 1 : pts.length <= 16 ? 2 : 3;

  pts.forEach((pt, idx) => {
    const groupX = padL + idx * stepX;
    const innerPad = Math.max(4, stepX * 0.16);
    const barGap = 3;
    const barW = Math.max(4, (stepX - innerPad * 2 - barGap * 2) / 3);

    const bars = [
      { v: pt.netRevenueUsd, col: PALETTE.teal },
      { v: pt.cogsUsd, col: PALETTE.amber },
      { v: pt.netProfitUsd, col: pt.netProfitUsd >= 0 ? PALETTE.green : PALETTE.red },
    ];
    bars.forEach((b, bIdx) => {
      const yv = toY(b.v);
      const bx = groupX + innerPad + bIdx * (barW + barGap);
      const by = Math.min(yv, zeroY);
      const bh = Math.max(b.v === 0 ? 0 : 2, Math.abs(zeroY - yv));
      if (bh > 0) c.fillRect(bx, by, barW, bh, b.col);
    });

    if (params.hasPrevious && pt.previous) {
      prevLinePts.push({
        x: groupX + stepX / 2,
        y: toY(pt.previous.netRevenueUsd),
      });
    }

    if (idx % labelStride === 0 || idx === pts.length - 1) {
      c.drawText(
        truncateText(pt.labelEn || pt.bucketKey, 8),
        groupX + stepX / 2,
        height - 24,
        PALETTE.muted,
        1.3,
        'center',
      );
    }
  });

  if (prevLinePts.length > 1) {
    for (let i = 1; i < prevLinePts.length; i += 1) {
      c.drawLine(
        prevLinePts[i - 1]!.x,
        prevLinePts[i - 1]!.y,
        prevLinePts[i]!.x,
        prevLinePts[i]!.y,
        PALETTE.slate,
        2.2,
        true,
      );
    }
    for (const p of prevLinePts) {
      c.fillCircle(p.x, p.y, 3.2, PALETTE.slate);
    }
  }

  return c.toPngBuffer();
}

export function renderCashFlowTrendChartPng(params: {
  buckets: CashFlowTrendBucket[];
  openingUsd: number;
  closingUsd: number;
  codClearingUsd: number;
}): Buffer {
  const width = 880;
  const height = 350;
  const c = new Canvas2D(width, height);
  drawCardFrame(
    c,
    'CASH FLOW BOOK & LIQUIDITY TREND (1010 + 1020)',
    `Opening $${params.openingUsd.toFixed(2)} -> Closing $${params.closingUsd.toFixed(2)} | Non-Cash 1030 COD: $${params.codClearingUsd.toFixed(2)}`,
  );

  const legend = [
    { label: 'Cash Inflow', color: PALETTE.green, line: false },
    { label: 'Cash Outflow', color: PALETTE.red, line: false },
    { label: 'Closing Cash Balance', color: PALETTE.indigo, line: true },
  ];
  let lx = 20;
  for (const item of legend) {
    if (item.line) {
      c.drawLine(lx, 72, lx + 16, 72, item.color, 2.5, false);
    } else {
      c.fillRect(lx, 67, 14, 10, item.color);
    }
    c.drawText(item.label, lx + 20, 67, PALETTE.ink, 1.35);
    lx += c.measureText(item.label, 1.35) + 40;
  }

  const pts = params.buckets.slice(-18);
  if (pts.length === 0) {
    c.drawText('No cash movements recorded in this window', width / 2, 195, PALETTE.muted, 1.8, 'center');
    return c.toPngBuffer();
  }

  const padL = 78;
  const padR = 24;
  const padT = 92;
  const padB = 40;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let minV = 0;
  let maxV = 0;
  for (const p of pts) {
    for (const v of [p.cashInUsd, p.cashOutUsd, p.closingBalanceUsd]) {
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }
  if (maxV === 0 && minV === 0) maxV = 100;
  else {
    maxV = maxV > 0 ? maxV * 1.15 : 0;
    minV = minV < 0 ? minV * 1.15 : 0;
  }
  const span = Math.max(1, maxV - minV);
  const toY = (v: number) => padT + plotH - ((v - minV) / span) * plotH;
  const zeroY = toY(0);

  for (let i = 0; i <= 4; i += 1) {
    const tick = minV + (span * i) / 4;
    const y = toY(tick);
    c.drawLine(padL, y, width - padR, y, Math.abs(tick) < 0.01 ? PALETTE.axis : PALETTE.grid, 1, Math.abs(tick) >= 0.01);
    c.drawText(formatAxisUsd(tick), padL - 8, y - 5, PALETTE.muted, 1.35, 'right');
  }

  const stepX = plotW / pts.length;
  const balanceLine: Array<{ x: number; y: number }> = [];
  const labelStride = pts.length <= 10 ? 1 : pts.length <= 16 ? 2 : 3;

  pts.forEach((pt, idx) => {
    const groupX = padL + idx * stepX;
    const innerPad = Math.max(4, stepX * 0.2);
    const barGap = 4;
    const barW = Math.max(5, (stepX - innerPad * 2 - barGap) / 2);

    const yIn = toY(pt.cashInUsd);
    const hIn = Math.max(pt.cashInUsd === 0 ? 0 : 2, Math.abs(zeroY - yIn));
    if (hIn > 0) c.fillRect(groupX + innerPad, Math.min(yIn, zeroY), barW, hIn, PALETTE.green);

    const yOut = toY(pt.cashOutUsd);
    const hOut = Math.max(pt.cashOutUsd === 0 ? 0 : 2, Math.abs(zeroY - yOut));
    if (hOut > 0) c.fillRect(groupX + innerPad + barW + barGap, Math.min(yOut, zeroY), barW, hOut, PALETTE.red);

    balanceLine.push({ x: groupX + stepX / 2, y: toY(pt.closingBalanceUsd) });

    if (idx % labelStride === 0 || idx === pts.length - 1) {
      c.drawText(
        truncateText(pt.labelEn || pt.bucketKey, 8),
        groupX + stepX / 2,
        height - 24,
        PALETTE.muted,
        1.3,
        'center',
      );
    }
  });

  if (balanceLine.length > 1) {
    for (let i = 1; i < balanceLine.length; i += 1) {
      c.drawLine(
        balanceLine[i - 1]!.x,
        balanceLine[i - 1]!.y,
        balanceLine[i]!.x,
        balanceLine[i]!.y,
        PALETTE.indigo,
        2.4,
      );
    }
  }
  for (const bp of balanceLine) {
    c.fillCircle(bp.x, bp.y, 3.4, PALETTE.indigo);
  }

  return c.toPngBuffer();
}

export function renderProductsAndSlowStockPng(params: {
  topProducts: TopProductPerformanceItem[];
  slowStock: SlowMovingStockItem[];
  slowTotalValueUsd: number;
}): Buffer {
  const width = 880;
  const height = 340;
  const c = new Canvas2D(width, height);
  drawCardFrame(
    c,
    'TOP REVENUE PRODUCTS & SLOW-MOVING STOCK (>=60 DAYS IDLE)',
    `Top Performers (Left) vs Capital Locked in Slow Stock $${params.slowTotalValueUsd.toFixed(2)} (Right)`,
  );

  // Split divider
  const midX = 445;
  c.drawLine(midX, 62, midX, height - 16, PALETTE.border, 1);

  c.drawText('TOP PRODUCTS BY REVENUE', 20, 66, PALETTE.teal, 1.45);
  const topList = params.topProducts.slice(0, 7);
  if (topList.length === 0) {
    c.drawText('No product sales in period', 20, 120, PALETTE.muted, 1.4);
  } else {
    const maxRev = Math.max(0.01, ...topList.map((t) => t.revenueUsd));
    topList.forEach((p, idx) => {
      const y = 92 + idx * 33;
      const label = truncateText(`${idx + 1}. ${p.nameEn || p.sku}`, 22);
      c.drawText(label, 20, y, PALETTE.ink, 1.3);
      const valText = `$${p.revenueUsd.toFixed(0)}${p.marginPct !== null ? ` (${p.marginPct.toFixed(0)}%)` : ''}`;
      c.drawText(valText, midX - 18, y, PALETTE.ink, 1.3, 'right');

      const barW = Math.max(6, ((p.revenueUsd / maxRev) * (midX - 42)));
      c.fillRect(20, y + 14, midX - 40, 8, PALETTE.grid);
      c.fillRect(20, y + 14, barW, 8, PALETTE.teal);
    });
  }

  c.drawText('SLOW-MOVING STOCK (>=60D)', midX + 20, 66, PALETTE.amber, 1.45);
  const slowList = params.slowStock.slice(0, 7);
  if (slowList.length === 0) {
    c.drawText('Healthy stock turnover: 0 slow SKUs', midX + 20, 120, PALETTE.green, 1.4);
  } else {
    const maxVal = Math.max(0.01, ...slowList.map((s) => s.valuationUsd));
    slowList.forEach((s, idx) => {
      const y = 92 + idx * 33;
      const label = truncateText(`${s.sku || s.productNameEn}`, 20);
      c.drawText(label, midX + 20, y, PALETTE.ink, 1.3);
      const valText = `$${s.valuationUsd.toFixed(0)} (${s.daysSinceLastSale}d)`;
      c.drawText(valText, width - 20, y, PALETTE.red, 1.3, 'right');

      const barW = Math.max(6, ((s.valuationUsd / maxVal) * (width - midX - 42)));
      c.fillRect(midX + 20, y + 14, width - midX - 40, 8, PALETTE.grid);
      c.fillRect(midX + 20, y + 14, barW, 8, PALETTE.amber);
    });
  }

  return c.toPngBuffer();
}

export function renderExpensesAndRiskMixPng(params: {
  expenses: ExpenseCategoryBreakdownItem[];
  aging: AgingBucketsSummary;
  codOpenUsd: number;
  codOverdueUsd: number;
}): Buffer {
  const width = 880;
  const height = 340;
  const c = new Canvas2D(width, height);
  drawCardFrame(
    c,
    'OPERATING EXPENSE MIX & RECEIVABLES / COD RISK',
    `AR Total $${params.aging.totalReceivablesUsd.toFixed(2)} | AP $${params.aging.supplierPayablesUsd.toFixed(2)} | COD Overdue $${params.codOverdueUsd.toFixed(2)}`,
  );

  const midX = 455;
  c.drawLine(midX, 62, midX, height - 16, PALETTE.border, 1);

  c.drawText('EXPENSE CATEGORIES SHARE', 20, 66, PALETTE.red, 1.45);
  const expList = params.expenses.slice(0, 7);
  if (expList.length === 0) {
    c.drawText('No operating or shipping expenses', 20, 120, PALETTE.muted, 1.4);
  } else {
    const maxExp = Math.max(0.01, ...expList.map((e) => Math.max(0, e.amountUsd)));
    expList.forEach((ex, idx) => {
      const y = 92 + idx * 33;
      const label = truncateText(ex.nameEn || ex.categoryCode, 22);
      c.drawText(label, 20, y, PALETTE.ink, 1.3);
      c.drawText(`$${ex.amountUsd.toFixed(0)} (${ex.sharePct.toFixed(1)}%)`, midX - 18, y, PALETTE.ink, 1.3, 'right');

      const clampedAmt = Math.max(0, ex.amountUsd);
      const barW = clampedAmt > 0 ? Math.max(6, (clampedAmt / maxExp) * (midX - 42)) : 0;
      c.fillRect(20, y + 14, midX - 40, 8, PALETTE.grid);
      if (barW > 0) c.fillRect(20, y + 14, barW, 8, idx === 0 ? PALETTE.red : PALETTE.amber);
    });
  }

  c.drawText('RECEIVABLES AGING & COD EXPOSURE', midX + 20, 66, PALETTE.sky, 1.45);
  const riskBars = [
    { label: 'AR 0-30 Days (Current)', val: Math.max(0, params.aging.current0To30Usd), col: PALETTE.teal },
    { label: 'AR 31-60 Days (Watch)', val: Math.max(0, params.aging.overdue31To60Usd), col: PALETTE.amber },
    { label: 'AR 61+ Days (Overdue)', val: Math.max(0, params.aging.overdue61PlusUsd), col: PALETTE.red },
    { label: '1030 Open COD Clearing', val: Math.max(0, params.codOpenUsd), col: PALETTE.sky },
    { label: 'Stuck/Overdue COD Risk', val: Math.max(0, params.codOverdueUsd), col: PALETTE.red },
    { label: 'Supplier Payables (AP)', val: Math.max(0, params.aging.supplierPayablesUsd), col: PALETTE.indigo },
  ];
  const maxRisk = Math.max(0.01, ...riskBars.map((r) => r.val));
  riskBars.forEach((r, idx) => {
    const y = 94 + idx * 38;
    c.drawText(r.label, midX + 20, y, PALETTE.ink, 1.3);
    c.drawText(`$${r.val.toFixed(2)}`, width - 20, y, PALETTE.ink, 1.3, 'right');
    const barW = Math.max(r.val > 0 ? 6 : 0, (r.val / maxRisk) * (width - midX - 42));
    c.fillRect(midX + 20, y + 14, width - midX - 40, 9, PALETTE.grid);
    if (barW > 0) c.fillRect(midX + 20, y + 14, barW, 9, r.col);
  });

  return c.toPngBuffer();
}
