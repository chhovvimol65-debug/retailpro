import type { BarcodeFormat, MultiFormatReader } from '@zxing/library';

// Numeric enum values matching @zxing/library BarcodeFormat so the 455KB ZXing bundle
// is never statically pulled in until camera/photo decoding actually starts.
const ZXING_FORMAT = {
  CODABAR: 1 as BarcodeFormat,
  CODE_39: 2 as BarcodeFormat,
  CODE_93: 3 as BarcodeFormat,
  CODE_128: 4 as BarcodeFormat,
  DATA_MATRIX: 5 as BarcodeFormat,
  EAN_8: 6 as BarcodeFormat,
  EAN_13: 7 as BarcodeFormat,
  ITF: 8 as BarcodeFormat,
  QR_CODE: 11 as BarcodeFormat,
  UPC_A: 14 as BarcodeFormat,
  UPC_E: 15 as BarcodeFormat,
} as const;

export const DEFAULT_SCANNER_BARCODE_FORMATS: readonly BarcodeFormat[] = [
  ZXING_FORMAT.EAN_13,
  ZXING_FORMAT.EAN_8,
  ZXING_FORMAT.UPC_A,
  ZXING_FORMAT.UPC_E,
  ZXING_FORMAT.CODE_128,
  ZXING_FORMAT.CODE_39,
  ZXING_FORMAT.CODE_93,
  ZXING_FORMAT.ITF,
  ZXING_FORMAT.QR_CODE,
  ZXING_FORMAT.DATA_MATRIX,
];

const NATIVE_DETECTOR_FORMAT_MAP: ReadonlyArray<[BarcodeFormat, string]> = [
  [ZXING_FORMAT.EAN_13, 'ean_13'],
  [ZXING_FORMAT.EAN_8, 'ean_8'],
  [ZXING_FORMAT.UPC_A, 'upc_a'],
  [ZXING_FORMAT.UPC_E, 'upc_e'],
  [ZXING_FORMAT.CODE_128, 'code_128'],
  [ZXING_FORMAT.CODE_39, 'code_39'],
  [ZXING_FORMAT.CODE_93, 'code_93'],
  [ZXING_FORMAT.ITF, 'itf'],
  [ZXING_FORMAT.CODABAR, 'codabar'],
  [ZXING_FORMAT.QR_CODE, 'qr_code'],
  [ZXING_FORMAT.DATA_MATRIX, 'data_matrix'],
];

type ZxingModule = typeof import('@zxing/library');
let zxingModulePromise: Promise<ZxingModule> | null = null;

async function loadZxing(): Promise<ZxingModule> {
  if (!zxingModulePromise) {
    zxingModulePromise = import('@zxing/library');
  }
  return zxingModulePromise;
}

interface NativeBarcodeDetectorResult {
  rawValue?: string;
}

interface NativeBarcodeDetectorInstance {
  detect: (
    source: HTMLCanvasElement | HTMLVideoElement | ImageBitmap,
  ) => Promise<NativeBarcodeDetectorResult[]>;
}

interface NativeBarcodeDetectorConstructor {
  new (options?: { formats?: string[] }): NativeBarcodeDetectorInstance;
  getSupportedFormats?: () => Promise<string[]>;
}

export type CameraScannerErrorKind =
  | 'INSECURE_CONTEXT'
  | 'UNSUPPORTED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'IN_USE'
  | 'UNKNOWN';

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  targetWidth: number;
  targetHeight: number;
}

/**
 * Computes exact source-frame crop coordinates matching an `object-cover` video element
 * so 1D barcodes centered in the visible reticle are sampled at native aspect ratio
 * without distortion or vertical/horizontal clipping mismatch.
 */
export function computeScannerCropRect(params: {
  videoWidth: number;
  videoHeight: number;
  containerWidth: number;
  containerHeight: number;
  bandWidthRatio?: number;
  bandHeightRatio?: number;
  maxOutputWidth?: number;
}): CropRect {
  const videoWidth = Math.max(1, Math.round(params.videoWidth));
  const videoHeight = Math.max(1, Math.round(params.videoHeight));
  const containerWidth = Math.max(1, params.containerWidth || videoWidth);
  const containerHeight = Math.max(1, params.containerHeight || videoHeight);
  const bandWidthRatio = Math.min(1, Math.max(0.2, params.bandWidthRatio ?? 0.88));
  const bandHeightRatio = Math.min(1, Math.max(0.15, params.bandHeightRatio ?? 0.45));
  const maxOutputWidth = Math.max(320, Math.round(params.maxOutputWidth ?? 960));

  // Scale applied by CSS `object-cover`
  const coverScale = Math.max(containerWidth / videoWidth, containerHeight / videoHeight);
  const visibleVideoWidth = Math.min(videoWidth, containerWidth / coverScale);
  const visibleVideoHeight = Math.min(videoHeight, containerHeight / coverScale);
  const visibleOffsetX = (videoWidth - visibleVideoWidth) / 2;
  const visibleOffsetY = (videoHeight - visibleVideoHeight) / 2;

  const sw = Math.max(64, Math.min(videoWidth, Math.round(visibleVideoWidth * bandWidthRatio)));
  const sh = Math.max(48, Math.min(videoHeight, Math.round(visibleVideoHeight * bandHeightRatio)));
  const sx = Math.max(0, Math.min(videoWidth - sw, Math.round(visibleOffsetX + (visibleVideoWidth - sw) / 2)));
  const sy = Math.max(0, Math.min(videoHeight - sh, Math.round(visibleOffsetY + (visibleVideoHeight - sh) / 2)));

  const targetWidth = Math.min(maxOutputWidth, sw);
  const targetHeight = Math.max(48, Math.round((targetWidth * sh) / sw));

  return { sx, sy, sw, sh, targetWidth, targetHeight };
}

/**
 * Generates progressive `MediaStreamConstraints` candidates so mobile browsers
 * never fail completely if a high-resolution or exact facing constraint is rejected.
 */
export function buildCameraConstraintCandidates(target: {
  deviceId?: string | null;
  facingMode?: 'environment' | 'user';
}): MediaStreamConstraints[] {
  const candidates: MediaStreamConstraints[] = [];

  if (target.deviceId) {
    candidates.push({
      audio: false,
      video: {
        deviceId: { exact: target.deviceId },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    candidates.push({
      audio: false,
      video: {
        deviceId: { exact: target.deviceId },
      },
    });
  }

  const facing = target.facingMode ?? 'environment';
  candidates.push({
    audio: false,
    video: {
      facingMode: { ideal: facing },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  });
  candidates.push({
    audio: false,
    video: {
      facingMode: facing,
    },
  });
  candidates.push({
    audio: false,
    video: true,
  });

  return candidates;
}

export function classifyCameraError(error: unknown): CameraScannerErrorKind {
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name ?? '')
      : '';
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const combined = `${name} ${msg}`;

  if (/NotAllowedError|PermissionDenied|Permission/i.test(combined)) {
    return 'PERMISSION_DENIED';
  }
  if (/NotFoundError|DevicesNotFound|Requested device not found/i.test(combined)) {
    return 'NOT_FOUND';
  }
  if (/NotReadableError|TrackStartError|Device in use/i.test(combined)) {
    return 'IN_USE';
  }
  return 'UNKNOWN';
}

export function isVideoFrameReady(video: Pick<HTMLVideoElement, 'readyState' | 'videoWidth' | 'videoHeight'> | null): boolean {
  if (!video) return false;
  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
}

/**
 * Rejects classic 1D false-positive edge reads (such as Codabar/Code39 bar noise
 * producing "DDD", "AA", or punctuation-only fragments) while preserving real SKUs and barcodes.
 */
export function isLikelyBarcodeNoise(rawCode: string): boolean {
  const code = rawCode.trim();
  if (code.length < 2) return true;
  if (!/[A-Za-z0-9]/.test(code)) return true;
  // Reject 2-3 character repeating identical letters like "AA", "DDD", "CCC"
  if (code.length <= 3 && /^([A-Za-z])\1{1,2}$/.test(code)) return true;
  return false;
}

/**
 * Reusable dual-engine barcode decoder combining native `BarcodeDetector` (when available)
 * and `@zxing/library` `MultiFormatReader` configured with `TRY_HARDER` for 1D product barcodes.
 */
export class BarcodeCanvasDecoder {
  private readonly formats: BarcodeFormat[];
  private readerPromise: Promise<{ reader: MultiFormatReader; zxing: ZxingModule }> | null = null;
  private nativeDetectorPromise: Promise<NativeBarcodeDetectorInstance | null> | null = null;

  constructor(formats: readonly BarcodeFormat[] = DEFAULT_SCANNER_BARCODE_FORMATS) {
    this.formats = [...formats];
  }

  private async getZxingReader(): Promise<{ reader: MultiFormatReader; zxing: ZxingModule }> {
    if (!this.readerPromise) {
      this.readerPromise = loadZxing().then((zxing) => {
        const reader = new zxing.MultiFormatReader();
        const hints = new Map<number, unknown>();
        hints.set(zxing.DecodeHintType.POSSIBLE_FORMATS, this.formats);
        hints.set(zxing.DecodeHintType.TRY_HARDER, true);
        reader.setHints(hints);
        return { reader, zxing };
      });
    }
    return this.readerPromise;
  }

  private async getNativeDetector(): Promise<NativeBarcodeDetectorInstance | null> {
    if (this.nativeDetectorPromise) return this.nativeDetectorPromise;
    this.nativeDetectorPromise = (async () => {
      if (typeof window === 'undefined') return null;
      const ctor = (
        window as unknown as { BarcodeDetector?: NativeBarcodeDetectorConstructor }
      ).BarcodeDetector;
      if (!ctor) return null;

      try {
        const wanted = new Set(this.formats);
        const requestedNativeFormats = NATIVE_DETECTOR_FORMAT_MAP.filter(([fmt]) =>
          wanted.has(fmt),
        ).map(([, nativeName]) => nativeName);

        if (typeof ctor.getSupportedFormats === 'function') {
          const supported = await ctor.getSupportedFormats();
          const supportedSet = new Set(supported);
          const filtered = requestedNativeFormats.filter((fmt) => supportedSet.has(fmt));
          if (filtered.length === 0) return null;
          return new ctor({ formats: filtered });
        }

        return new ctor({ formats: requestedNativeFormats });
      } catch {
        return null;
      }
    })();
    return this.nativeDetectorPromise;
  }

  async decodeWithZxing(canvas: HTMLCanvasElement, useGlobalHistogram = false): Promise<string | null> {
    const { reader, zxing } = await this.getZxingReader();
    try {
      const luminance = new zxing.HTMLCanvasElementLuminanceSource(canvas);
      const binarizer = useGlobalHistogram
        ? new zxing.GlobalHistogramBinarizer(luminance)
        : new zxing.HybridBinarizer(luminance);
      const bitmap = new zxing.BinaryBitmap(binarizer);
      const result = reader.decodeWithState(bitmap);
      const text = result?.getText()?.trim();
      return text || null;
    } catch {
      return null;
    } finally {
      reader.reset();
    }
  }

  async decodeCanvas(
    canvas: HTMLCanvasElement,
    options: { tryGlobalHistogramFallback?: boolean } = {},
  ): Promise<string | null> {
    const detector = await this.getNativeDetector();
    if (detector) {
      try {
        const detected = await detector.detect(canvas);
        const firstValue = detected.find(
          (entry) => typeof entry.rawValue === 'string' && entry.rawValue.trim().length > 0,
        )?.rawValue;
        if (firstValue) return firstValue.trim();
      } catch {
        // Fallback smoothly to ZXing
      }
    }

    const hybridMatch = await this.decodeWithZxing(canvas, false);
    if (hybridMatch) return hybridMatch;

    if (options.tryGlobalHistogramFallback) {
      return this.decodeWithZxing(canvas, true);
    }
    return null;
  }
}

async function drawImageSourceToCanvas(
  file: File,
  maxEdgePx = 1400,
): Promise<HTMLCanvasElement> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed to load image for barcode scan'));
      el.src = objectUrl;
    });

    const naturalW = Math.max(1, img.naturalWidth || img.width);
    const naturalH = Math.max(1, img.naturalHeight || img.height);
    const scale = Math.min(1, maxEdgePx / Math.max(naturalW, naturalH));
    const width = Math.max(1, Math.round(naturalW * scale));
    const height = Math.max(1, Math.round(naturalH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas context unavailable');
    ctx.drawImage(img, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function rotateCanvas90(source: HTMLCanvasElement): HTMLCanvasElement {
  const rotated = document.createElement('canvas');
  rotated.width = source.height;
  rotated.height = source.width;
  const ctx = rotated.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.translate(rotated.width / 2, rotated.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(source, -source.width / 2, -source.height / 2);
  }
  return rotated;
}

/**
 * Decodes 1D barcodes and QR codes from an uploaded/captured photo file,
 * automatically retrying with GlobalHistogramBinarizer and 90-degree rotation
 * so vertical barcodes in portrait photos also decode cleanly.
 */
export async function decodeBarcodeFromFile(
  file: File,
  formats: readonly BarcodeFormat[] = DEFAULT_SCANNER_BARCODE_FORMATS,
): Promise<string> {
  const decoder = new BarcodeCanvasDecoder(formats);
  const canvas = await drawImageSourceToCanvas(file, 1400);

  const upright = await decoder.decodeCanvas(canvas, { tryGlobalHistogramFallback: true });
  if (upright) return upright;

  const rotatedCanvas = rotateCanvas90(canvas);
  const rotatedMatch = await decoder.decodeCanvas(rotatedCanvas, {
    tryGlobalHistogramFallback: true,
  });
  if (rotatedMatch) return rotatedMatch;

  throw new Error('No barcode or QR code detected in photo');
}

