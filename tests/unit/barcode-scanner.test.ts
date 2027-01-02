import { describe, expect, it } from 'vitest';
import {
  buildCameraConstraintCandidates,
  classifyCameraError,
  computeScannerCropRect,
  DEFAULT_SCANNER_BARCODE_FORMATS,
  isLikelyBarcodeNoise,
  isVideoFrameReady,
} from '@/src/lib/utils/barcodeScanner';
import { playPosScanSound, unlockPosAudio } from '@/src/lib/utils/posAudio';
import { BarcodeFormat } from '@zxing/library';

describe('Live Camera & 1D Barcode Scanner Helpers', () => {
  it('prioritizes 1D retail product barcodes alongside QR and DataMatrix', () => {
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.EAN_13);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.EAN_8);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.UPC_A);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.CODE_128);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.CODE_39);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.ITF);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).toContain(BarcodeFormat.QR_CODE);
    expect(DEFAULT_SCANNER_BARCODE_FORMATS).not.toContain(BarcodeFormat.CODABAR);
  });

  it('filters out 1D bar-edge false-positive noise like "DDD" while preserving real barcodes and SKUs', () => {
    expect(isLikelyBarcodeNoise('DDD')).toBe(true);
    expect(isLikelyBarcodeNoise('AA')).toBe(true);
    expect(isLikelyBarcodeNoise('9')).toBe(true);
    expect(isLikelyBarcodeNoise('---')).toBe(true);
    expect(isLikelyBarcodeNoise('2004227806290')).toBe(false);
    expect(isLikelyBarcodeNoise('BAG-01')).toBe(false);
    expect(isLikelyBarcodeNoise('AB12')).toBe(false);
    expect(isLikelyBarcodeNoise('SKU')).toBe(false);
  });

  it('computes accurate distortion-free crop rectangles for portrait mobile object-cover viewports', () => {
    // Portrait iPhone viewport (390x640) showing a 1280x720 landscape camera feed with object-cover
    const crop = computeScannerCropRect({
      videoWidth: 1280,
      videoHeight: 720,
      containerWidth: 390,
      containerHeight: 640,
      bandWidthRatio: 0.88,
      bandHeightRatio: 0.4,
      maxOutputWidth: 960,
    });

    // Visible portion of 1280x720 inside 390x640 cover is ~439px wide centered around x=640
    expect(crop.sx).toBeGreaterThan(400);
    expect(crop.sx + crop.sw).toBeLessThanOrEqual(1280);
    expect(crop.sy).toBeGreaterThan(100);
    expect(crop.sy + crop.sh).toBeLessThanOrEqual(720);
    expect(crop.sw).toBeGreaterThan(crop.sh);

    // Output canvas aspect ratio must match source crop aspect ratio (no stretching)
    const sourceRatio = crop.sw / crop.sh;
    const outputRatio = crop.targetWidth / crop.targetHeight;
    expect(Math.abs(sourceRatio - outputRatio)).toBeLessThan(0.03);
  });

  it('computes full-sensor centered crop for portrait native streams (720x1280)', () => {
    const crop = computeScannerCropRect({
      videoWidth: 720,
      videoHeight: 1280,
      containerWidth: 390,
      containerHeight: 640,
      bandWidthRatio: 0.88,
      bandHeightRatio: 0.38,
      maxOutputWidth: 960,
    });

    expect(crop.sx).toBeGreaterThanOrEqual(0);
    expect(crop.sy).toBeGreaterThanOrEqual(0);
    expect(crop.sx + crop.sw).toBeLessThanOrEqual(720);
    expect(crop.sy + crop.sh).toBeLessThanOrEqual(1280);
    expect(crop.targetWidth).toBe(crop.sw);
  });

  it('builds progressive getUserMedia constraint fallbacks from exact deviceId/ideal HD to generic video', () => {
    const withDevice = buildCameraConstraintCandidates({
      deviceId: 'rear-main-1',
      facingMode: 'environment',
    });

    expect(withDevice.length).toBeGreaterThanOrEqual(4);
    expect(withDevice[0]).toEqual({
      audio: false,
      video: {
        deviceId: { exact: 'rear-main-1' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    expect(withDevice[withDevice.length - 1]).toEqual({
      audio: false,
      video: true,
    });

    const envOnly = buildCameraConstraintCandidates({ facingMode: 'environment' });
    expect(envOnly[0]).toEqual({
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    });
    expect(envOnly[envOnly.length - 1]).toEqual({ audio: false, video: true });
  });

  it('classifies camera permission, hardware-missing, in-use, and unknown errors accurately', () => {
    expect(classifyCameraError(new DOMException('Permission denied', 'NotAllowedError'))).toBe(
      'PERMISSION_DENIED',
    );
    expect(classifyCameraError(new DOMException('Requested device not found', 'NotFoundError'))).toBe(
      'NOT_FOUND',
    );
    expect(classifyCameraError(new DOMException('Could not start video source', 'NotReadableError'))).toBe(
      'IN_USE',
    );
    expect(classifyCameraError(new Error('OverconstrainedError'))).toBe('UNKNOWN');
  });

  it('validates video frame readiness only when readyState >= 2 and dimensions are non-zero', () => {
    expect(isVideoFrameReady(null)).toBe(false);
    expect(isVideoFrameReady({ readyState: 1, videoWidth: 1280, videoHeight: 720 })).toBe(false);
    expect(isVideoFrameReady({ readyState: 4, videoWidth: 0, videoHeight: 0 })).toBe(false);
    expect(isVideoFrameReady({ readyState: 2, videoWidth: 720, videoHeight: 1280 })).toBe(true);
  });

  it('safely exposes POS Web Audio unlock and scan sound helpers without browser AudioContext errors', () => {
    expect(() => unlockPosAudio()).not.toThrow();
    expect(() => playPosScanSound('SUCCESS', false)).not.toThrow();
    expect(() => playPosScanSound('WARN', true)).not.toThrow();
  });
});
