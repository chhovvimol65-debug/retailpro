/**
 * RetailPro Barcode Utilities
 * - Deterministic EAN-13 internal barcode generation & check-digit validation
 * - Zero-dependency Code128-B vector bar encoder & SVG generator for thermal printing
 */

// Code 128 bar width patterns (indices 0..106)
const CODE128_PATTERNS: readonly string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_CODE_B = 104;
const STOP_CODE = 106;

export function computeEan13CheckDigit(twelveDigits: string): string {
  if (!/^\d{12}$/.test(twelveDigits)) {
    throw new Error('EAN-13 base must contain exactly 12 numeric digits');
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(twelveDigits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const mod = sum % 10;
  return String((10 - mod) % 10);
}

export function isValidBarcodeFormat(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length < 4 || trimmed.length > 48) {
    return false;
  }
  // If strictly 13 digits, validate EAN-13 check digit
  if (/^\d{13}$/.test(trimmed)) {
    return computeEan13CheckDigit(trimmed.slice(0, 12)) === trimmed[12];
  }
  // Allow standard Code128 printable ASCII (alphanumeric, -, _, ., /)
  return /^[A-Za-z0-9\-_.\/]+$/.test(trimmed);
}

export function buildInternalEan13Barcode(seedDigits?: string): string {
  const randomNine =
    seedDigits && /^\d{9}$/.test(seedDigits)
      ? seedDigits
      : String(Math.floor(100_000_000 + Math.random() * 899_999_999));
  // GS1 internal in-store prefix '200' + 9 digits + check digit
  const base12 = `200${randomNine}`;
  return `${base12}${computeEan13CheckDigit(base12)}`;
}

export interface Code128Encoding {
  value: string;
  checksum: number;
  widthUnits: number;
  bars: Array<{ x: number; width: number }>;
}

export function encodeCode128B(value: string): Code128Encoding {
  const sanitized = value.trim();
  if (!sanitized) {
    throw new Error('Barcode value cannot be empty');
  }

  const codes: number[] = [START_CODE_B];
  let weightedSum = START_CODE_B;

  for (let i = 0; i < sanitized.length; i++) {
    const charCode = sanitized.charCodeAt(i);
    if (charCode < 32 || charCode > 126) {
      throw new Error(`Unsupported Code128-B ASCII character: ${sanitized[i]}`);
    }
    const symbolCode = charCode - 32;
    codes.push(symbolCode);
    weightedSum += symbolCode * (i + 1);
  }

  const checksum = weightedSum % 103;
  codes.push(checksum, STOP_CODE);

  const bars: Array<{ x: number; width: number }> = [];
  let cursor = 0;

  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    if (!pattern) continue;
    for (let idx = 0; idx < pattern.length; idx++) {
      const width = Number(pattern[idx]);
      if (idx % 2 === 0) {
        bars.push({ x: cursor, width });
      }
      cursor += width;
    }
  }

  return {
    value: sanitized,
    checksum,
    widthUnits: cursor,
    bars,
  };
}
