import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Keyboard,
  RefreshCw,
  ShoppingCart,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { formatMoney } from '@/src/lib/utils/currency';
import {
  extractScannableCodeFromQrPayload,
  sortCameraDevicesForScanner,
} from '@/src/lib/utils/posTerminal';
import type { Locale } from '@/src/types/domain';

export type PosCameraScanOutcome =
  | { status: 'ADDED'; productName: string; sku: string; qty: number }
  | { status: 'PICK_VARIANT'; productName: string }
  | { status: 'NOT_FOUND'; code: string }
  | { status: 'IGNORED' };

interface PosCameraScannerModalProps {
  open: boolean;
  locale: Locale;
  paused?: boolean;
  cartItemCount: number;
  cartTotalUsd: number;
  cartTotalKhr: number;
  onClose: () => void;
  onSwitchToManualInput: () => void;
  onOpenCart?: () => void;
  onCodeScanned: (code: string) => Promise<PosCameraScanOutcome>;
}

interface ScannerCameraDevice {
  id: string;
  label: string;
}

interface Html5QrcodeScannerHandle {
  start: (
    cameraIdOrConfig: string | MediaTrackConstraints,
    configuration: {
      fps?: number;
      qrbox?:
        | number
        | { width: number; height: number }
        | ((viewfinderWidth: number, viewfinderHeight: number) => {
            width: number;
            height: number;
          });
      aspectRatio?: number;
      disableFlip?: boolean;
    },
    qrCodeSuccessCallback: (decodedText: string) => void,
    qrCodeErrorCallback?: (errorMessage: string) => void,
  ) => Promise<null | void>;
  stop: () => Promise<void>;
  clear: () => void;
  scanFile: (imageFile: File, showImage?: boolean) => Promise<string>;
  getRunningTrackCameraCapabilities?: () => {
    torchFeature?: () => {
      isSupported?: () => boolean;
      apply?: (value: boolean) => Promise<void>;
      value?: () => boolean | null;
    };
  };
}

const CAMERA_READER_REGION_ID = 'retailpro-pos-live-camera-reader';
const PHOTO_READER_REGION_ID = 'retailpro-pos-photo-barcode-reader';
const SAME_CODE_COOLDOWN_MS = 1800;

export function PosCameraScannerModal({
  open,
  locale,
  paused = false,
  cartItemCount,
  cartTotalUsd,
  cartTotalKhr,
  onClose,
  onSwitchToManualInput,
  onOpenCart,
  onCodeScanned,
}: PosCameraScannerModalProps) {
  const [cameraState, setCameraState] = useState<'IDLE' | 'STARTING' | 'ACTIVE' | 'ERROR'>('IDLE');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [scanMode, setScanMode] = useState<'CONTINUOUS' | 'SINGLE'>('CONTINUOUS');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraDevices, setCameraDevices] = useState<ScannerCameraDevice[]>([]);
  const [activeCameraId, setActiveCameraId] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [sessionScanCount, setSessionScanCount] = useState(0);
  const [lastFeedback, setLastFeedback] = useState<{
    kind: 'ADDED' | 'PICK_VARIANT' | 'INFO';
    title: string;
    subtitle?: string;
  } | null>(null);

  const scannerRef = useRef<Html5QrcodeScannerHandle | null>(null);
  const sessionSeqRef = useRef(0);
  const pausedRef = useRef(paused);
  const scanModeRef = useRef(scanMode);
  const soundEnabledRef = useRef(soundEnabled);
  const lookupInFlightRef = useRef(false);
  const lastDecodedRef = useRef<{ code: string; atMs: number } | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onCodeScannedRef = useRef(onCodeScanned);
  const onCloseRef = useRef(onClose);

  pausedRef.current = paused;
  scanModeRef.current = scanMode;
  soundEnabledRef.current = soundEnabled;
  onCodeScannedRef.current = onCodeScanned;
  onCloseRef.current = onClose;

  const playBeep = useCallback((kind: 'SUCCESS' | 'WARN') => {
    if (!soundEnabledRef.current || typeof window === 'undefined') return;
    try {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtor();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'SUCCESS' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(kind === 'SUCCESS' ? 1760 : 340, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (kind === 'SUCCESS' ? 0.09 : 0.16));
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (kind === 'SUCCESS' ? 0.095 : 0.17));
    } catch {
      // Ignore Web Audio restrictions
    }
  }, []);

  const stopCameraInstance = useCallback(async () => {
    const active = scannerRef.current;
    scannerRef.current = null;
    setTorchSupported(false);
    setTorchOn(false);
    if (!active) return;
    try {
      await active.stop();
    } catch {
      // Camera may not have been running yet
    }
    try {
      active.clear();
    } catch {
      // Ignore cleanup errors
    }
  }, []);

  const processDecodedText = useCallback(
    async (rawText: string, options: { fromPhoto?: boolean } = {}) => {
      if (pausedRef.current || lookupInFlightRef.current) return;
      const code = extractScannableCodeFromQrPayload(rawText);
      if (!code) return;

      const normalized = code.toLowerCase();
      const now = Date.now();
      if (
        !options.fromPhoto &&
        lastDecodedRef.current &&
        lastDecodedRef.current.code === normalized &&
        now - lastDecodedRef.current.atMs < SAME_CODE_COOLDOWN_MS
      ) {
        return;
      }

      lastDecodedRef.current = { code: normalized, atMs: now };
      lookupInFlightRef.current = true;
      setLookupBusy(true);

      try {
        const outcome = await onCodeScannedRef.current(code);
        if (outcome.status === 'ADDED') {
          playBeep('SUCCESS');
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(40);
          }
          setSessionScanCount((prev) => prev + 1);
          setLastFeedback({
            kind: 'ADDED',
            title: outcome.productName,
            subtitle: `${outcome.sku} · ×${outcome.qty}`,
          });
          if (scanModeRef.current === 'SINGLE') {
            await stopCameraInstance();
            onCloseRef.current();
          }
        } else if (outcome.status === 'PICK_VARIANT') {
          playBeep('SUCCESS');
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(35);
          }
          setLastFeedback({
            kind: 'PICK_VARIANT',
            title: outcome.productName,
            subtitle:
              locale === 'km' ? 'សូមជ្រើសរើសពណ៌ ឬទំហំ' : 'Select variant option',
          });
        } else if (outcome.status === 'NOT_FOUND') {
          playBeep('WARN');
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate([50, 40, 50]);
          }
        }
      } finally {
        lookupInFlightRef.current = false;
        setLookupBusy(false);
      }
    },
    [locale, playBeep, stopCameraInstance],
  );

  const startLiveCamera = useCallback(
    async (target: { cameraId?: string | null; facing?: 'environment' | 'user' } = {}) => {
      const mySeq = ++sessionSeqRef.current;
      setCameraError(null);
      setCameraState('STARTING');
      await stopCameraInstance();

      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        setCameraState('ERROR');
        setCameraError(
          locale === 'km'
            ? 'កាមេរ៉ាតម្រូវឱ្យបើកតាម HTTPS ឬ localhost ទើបអាចដំណើរការបាន។'
            : 'Camera access requires a secure HTTPS or localhost connection.',
        );
        return;
      }

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setCameraState('ERROR');
        setCameraError(
          locale === 'km'
            ? 'កម្មវិធីរុករកនេះមិនគាំទ្រការបើកកាមេរ៉ាផ្ទាល់ទេ។ សូមប្រើស្កេនរូបថត ឬវាយកូដដោយដៃ។'
            : 'Live camera streaming is not supported in this browser. Use photo scan or manual input.',
        );
        return;
      }

      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (sessionSeqRef.current !== mySeq) return;

        const formatsToSupport = [
          Html5QrcodeSupportedFormats.QR_CODE,
          Html5QrcodeSupportedFormats.EAN_13,
          Html5QrcodeSupportedFormats.EAN_8,
          Html5QrcodeSupportedFormats.UPC_A,
          Html5QrcodeSupportedFormats.UPC_E,
          Html5QrcodeSupportedFormats.CODE_128,
          Html5QrcodeSupportedFormats.CODE_39,
          Html5QrcodeSupportedFormats.CODE_93,
          Html5QrcodeSupportedFormats.CODABAR,
          Html5QrcodeSupportedFormats.ITF,
          Html5QrcodeSupportedFormats.DATA_MATRIX,
        ];

        const instance = new Html5Qrcode(CAMERA_READER_REGION_ID, {
          formatsToSupport,
          useBarCodeDetectorIfSupported: true,
          verbose: false,
        }) as unknown as Html5QrcodeScannerHandle;

        if (sessionSeqRef.current !== mySeq) {
          try {
            instance.clear();
          } catch {
            // ignore
          }
          return;
        }

        scannerRef.current = instance;
        const selectedTarget: string | MediaTrackConstraints = target.cameraId
          ? target.cameraId
          : { facingMode: target.facing ?? facingMode };

        await instance.start(
          selectedTarget,
          {
            fps: 12,
            disableFlip: false,
            qrbox: (viewfinderWidth: number, viewfinderHeight: number) => {
              const minEdge = Math.min(viewfinderWidth, viewfinderHeight);
              return {
                width: Math.max(200, Math.min(Math.round(viewfinderWidth * 0.78), 340)),
                height: Math.max(150, Math.min(Math.round(minEdge * 0.56), 240)),
              };
            },
          },
          (decodedText: string) => {
            void processDecodedText(decodedText);
          },
          () => {
            // Ignore per-frame decode misses
          },
        );

        if (sessionSeqRef.current !== mySeq) {
          await stopCameraInstance();
          return;
        }

        setCameraState('ACTIVE');

        // Inspect torch/flash support and available cameras once permission is active
        try {
          const caps = instance.getRunningTrackCameraCapabilities?.();
          const torch = caps?.torchFeature?.();
          if (torch?.isSupported?.()) {
            setTorchSupported(true);
            setTorchOn(Boolean(torch.value?.()));
          } else {
            setTorchSupported(false);
            setTorchOn(false);
          }
        } catch {
          setTorchSupported(false);
        }

        try {
          const devices = await Html5Qrcode.getCameras();
          if (sessionSeqRef.current === mySeq && Array.isArray(devices) && devices.length > 0) {
            const sorted = sortCameraDevicesForScanner(
              devices.map((d) => ({ id: d.id, label: d.label || 'Camera' })),
            );
            setCameraDevices(sorted);
            if (target.cameraId) {
              setActiveCameraId(target.cameraId);
            } else if (!activeCameraId && sorted[0]) {
              setActiveCameraId(sorted[0].id);
            }
          }
        } catch {
          // Non-fatal; facingMode fallback still works
        }
      } catch (err) {
        if (sessionSeqRef.current !== mySeq) return;
        await stopCameraInstance();
        setCameraState('ERROR');
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (/NotAllowedError|Permission/i.test(msg)) {
          setCameraError(
            locale === 'km'
              ? 'សិទ្ធិប្រើប្រាស់កាមេរ៉ាត្រូវបានបដិសេធ។ សូមអនុញ្ញាតសិទ្ធិកាមេរ៉ាក្នុង Browser ឬប្រើស្កេនរូបថត។'
              : 'Camera permission was denied. Allow camera access in browser settings or scan from a photo.',
          );
        } else if (/NotFoundError|Requested device not found/i.test(msg)) {
          setCameraError(
            locale === 'km'
              ? 'រកមិនឃើញកាមេរ៉ានៅលើឧបករណ៍នេះទេ។ សូមប្រើស្កេនរូបថត ឬបញ្ចូលបាកូដដោយដៃ។'
              : 'No camera device detected. Scan from a photo or enter the barcode manually.',
          );
        } else if (/NotReadableError|TrackStartError/i.test(msg)) {
          setCameraError(
            locale === 'km'
              ? 'កាមេរ៉ាកំពុងជាប់ប្រើប្រាស់ដោយកម្មវិធីផ្សេងទៀត។ សូមបិទកម្មវិធីនោះ ហើយសាកល្បងម្តងទៀត។'
              : 'Camera is currently in use by another app. Close it and tap retry.',
          );
        } else {
          setCameraError(
            locale === 'km'
              ? 'មិនអាចបើកកាមេរ៉ាផ្ទាល់បានទេ។ សូមសាកល្បងម្តងទៀត ឬប្រើស្កេនរូបថត។'
              : 'Unable to start live camera. Retry or scan from a photo instead.',
          );
        }
      }
    },
    [activeCameraId, facingMode, locale, processDecodedText, stopCameraInstance],
  );

  useEffect(() => {
    if (!open) {
      sessionSeqRef.current += 1;
      lastDecodedRef.current = null;
      lookupInFlightRef.current = false;
      setLookupBusy(false);
      setCameraState('IDLE');
      setCameraError(null);
      void stopCameraInstance();
      return;
    }

    setSessionScanCount(0);
    setLastFeedback(null);
    lastDecodedRef.current = null;
    void startLiveCamera({ facing: 'environment' });

    return () => {
      sessionSeqRef.current += 1;
      void stopCameraInstance();
    };
    // Only restart lifecycle when `open` changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleToggleTorch = async () => {
    const active = scannerRef.current;
    if (!active || !torchSupported) return;
    try {
      const torch = active.getRunningTrackCameraCapabilities?.().torchFeature?.();
      if (!torch?.isSupported?.() || !torch.apply) return;
      const next = !torchOn;
      await torch.apply(next);
      setTorchOn(next);
    } catch {
      // Ignore hardware torch failure
    }
  };

  const handleSwitchCamera = () => {
    if (cameraDevices.length > 1) {
      const currentIdx = cameraDevices.findIndex((c) => c.id === activeCameraId);
      const nextDevice = cameraDevices[(currentIdx + 1) % cameraDevices.length];
      if (nextDevice) {
        setActiveCameraId(nextDevice.id);
        void startLiveCamera({ cameraId: nextDevice.id });
        return;
      }
    }
    const nextFacing = facingMode === 'environment' ? 'user' : 'environment';
    setFacingMode(nextFacing);
    setActiveCameraId(null);
    void startLiveCamera({ facing: nextFacing });
  };

  const handleScanPhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setCameraError(null);
    setLookupBusy(true);
    let photoScanner: Html5QrcodeScannerHandle | null = null;
    try {
      const { Html5Qrcode } = await import('html5-qrcode');
      photoScanner = new Html5Qrcode(
        PHOTO_READER_REGION_ID,
      ) as unknown as Html5QrcodeScannerHandle;
      const decoded = await photoScanner.scanFile(file, false);
      await processDecodedText(decoded, { fromPhoto: true });
    } catch {
      setLastFeedback({
        kind: 'INFO',
        title:
          locale === 'km'
            ? 'រកមិនឃើញបាកូដ ឬ QR ក្នុងរូបថត'
            : 'No readable barcode or QR found in photo',
        subtitle:
          locale === 'km'
            ? 'សូមថតឱ្យច្បាស់ជិតបាកូដ រួចសាកល្បងម្តងទៀត'
            : 'Capture closer and clearer lighting, then try again',
      });
    } finally {
      if (photoScanner) {
        try {
          photoScanner.clear();
        } catch {
          // ignore cleanup errors
        }
      }
      setLookupBusy(false);
    }
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'km' ? 'ស្កេនបាកូដ និង QR កាមេរ៉ា' : 'Live Camera Barcode & QR Scanner'}
      className="fixed inset-0 z-[55] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center sm:p-4"
    >
      <div className="relative w-full h-full sm:h-auto sm:max-h-[90vh] sm:max-w-xl sm:aspect-[3/4] bg-slate-950 text-white sm:rounded-2xl sm:border sm:border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        {/* Live Camera Video Viewport */}
        <div className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden">
          <div
            id={CAMERA_READER_REGION_ID}
            className="w-full h-full [&_video]:!w-full [&_video]:!h-full [&_video]:!object-cover [&>div]:!border-0 [&>img]:!hidden"
          />

          {/* Aim Reticle Overlay (Pointer-events-none so video stays unobstructed) */}
          {cameraState === 'ACTIVE' && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6">
              <div className="relative w-64 sm:w-72 h-44 sm:h-48 rounded-2xl border border-white/20 bg-transparent shadow-[0_0_0_9999px_rgba(2,6,23,0.38)]">
                {/* Teal Corner Brackets */}
                <span className="absolute -top-0.5 -left-0.5 w-7 h-7 border-t-[3px] border-l-[3px] border-teal-400 rounded-tl-xl" />
                <span className="absolute -top-0.5 -right-0.5 w-7 h-7 border-t-[3px] border-r-[3px] border-teal-400 rounded-tr-xl" />
                <span className="absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-[3px] border-l-[3px] border-teal-400 rounded-bl-xl" />
                <span className="absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-[3px] border-r-[3px] border-teal-400 rounded-br-xl" />
                {/* Subtle Laser Line */}
                <span
                  className={`absolute inset-x-3 top-1/2 -translate-y-1/2 h-0.5 rounded-full bg-teal-400/80 shadow-[0_0_10px_rgba(45,212,191,0.75)] ${
                    paused || lookupBusy ? 'opacity-30' : 'motion-safe:animate-pulse'
                  }`}
                />
              </div>
              <p className="mt-4 px-3 py-1 rounded-lg bg-black/55 text-xs sm:text-sm font-medium text-slate-100 text-center">
                {lookupBusy
                  ? locale === 'km'
                    ? 'កំពុងស្វែងរកទំនិញ...'
                    : 'Looking up item...'
                  : paused
                    ? locale === 'km'
                      ? 'ផ្អាកការស្កេនបណ្តោះអាសន្ន'
                      : 'Scanning paused'
                    : locale === 'km'
                      ? 'ដាក់បាកូដ ឬ QR Code ឱ្យចំប្រអប់'
                      : 'Align barcode or QR code inside the frame'}
              </p>
            </div>
          )}

          {/* Starting Loader Overlay */}
          {cameraState === 'STARTING' && (
            <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center p-6 text-center space-y-3">
              <div className="w-14 h-14 rounded-2xl bg-teal-500/15 border border-teal-400/30 flex items-center justify-center text-teal-300">
                <Camera className="w-7 h-7 motion-safe:animate-pulse" />
              </div>
              <p className="text-sm sm:text-base font-semibold text-white">
                {locale === 'km' ? 'កំពុងបើកកាមេរ៉ា...' : 'Starting camera...'}
              </p>
              <p className="text-xs text-slate-300 max-w-xs">
                {locale === 'km'
                  ? 'សូមចុច «អនុញ្ញាត» (Allow) ប្រសិនបើទូរស័ព្ទស្នើសុំសិទ្ធិប្រើកាមេរ៉ា។'
                  : 'Tap Allow if your browser prompts for camera permission.'}
              </p>
            </div>
          )}

          {/* Camera Unavailable / Permission Error Fallback */}
          {cameraState === 'ERROR' && (
            <div className="absolute inset-0 bg-slate-950/95 flex flex-col items-center justify-center p-6 text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-amber-500/15 border border-amber-400/30 flex items-center justify-center text-amber-300">
                <AlertCircle className="w-7 h-7" />
              </div>
              <div className="space-y-1.5 max-w-sm">
                <h3 className="text-base font-bold text-white">
                  {locale === 'km' ? 'មិនអាចបើកកាមេរ៉ាបានទេ' : 'Camera Unavailable'}
                </h3>
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">{cameraError}</p>
              </div>
              <div className="w-full max-w-xs flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => void startLiveCamera({ facing: facingMode })}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <RefreshCw className="w-4 h-4 shrink-0" />
                  <span>{locale === 'km' ? 'សាកល្បងបើកកាមេរ៉ាម្តងទៀត' : 'Retry Camera'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <ImageUp className="w-4 h-4 shrink-0" />
                  <span>{locale === 'km' ? 'ស្កេនពីរូបថត / កាមេរ៉ា' : 'Scan from Photo'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSwitchToManualInput();
                  }}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-700 hover:bg-slate-900 text-slate-200 text-sm font-medium inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <Keyboard className="w-4 h-4 shrink-0" />
                  <span>{locale === 'km' ? 'បញ្ចូលកូដដោយដៃ' : 'Enter Code Manually'}</span>
                </button>
              </div>
            </div>
          )}

          {/* Top Measured Scrim Header */}
          <div className="absolute top-0 inset-x-0 z-10 bg-gradient-to-b from-black/80 via-black/45 to-transparent pt-safe px-3 py-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold text-white truncate">
                {locale === 'km' ? 'ស្កេនបាកូដ & QR កាមេរ៉ា' : 'Camera Barcode & QR'}
              </h2>
              <p className="text-xs text-slate-300 tabular-nums">
                {locale === 'km'
                  ? `បានស្កេន ${sessionScanCount} ដង`
                  : `${sessionScanCount} scanned`}
                <span aria-hidden="true"> · </span>
                <span>{scanMode === 'CONTINUOUS' ? (locale === 'km' ? 'ស្កេនបន្ត' : 'Continuous') : locale === 'km' ? 'ស្កេនម្តង' : 'Single'}</span>
              </p>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setSoundEnabled((prev) => !prev)}
                aria-label={
                  soundEnabled
                    ? locale === 'km'
                      ? 'បិទសំឡេងស្កេន'
                      : 'Mute scan sound'
                    : locale === 'km'
                      ? 'បើកសំឡេងស្កេន'
                      : 'Enable scan sound'
                }
                title={locale === 'km' ? 'សំឡេងស្កេន' : 'Scan sound'}
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl bg-black/50 hover:bg-black/70 border border-white/15 text-white cursor-pointer transition-colors"
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4 text-slate-400" />}
              </button>

              {torchSupported && (
                <button
                  type="button"
                  onClick={() => void handleToggleTorch()}
                  aria-label={locale === 'km' ? 'បើក/បិទភ្លើងហ្វ្លាស' : 'Toggle flashlight'}
                  title={locale === 'km' ? 'ភ្លើងហ្វ្លាស' : 'Flashlight'}
                  className={`min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl border cursor-pointer transition-colors ${
                    torchOn
                      ? 'bg-amber-500 border-amber-400 text-slate-950'
                      : 'bg-black/50 hover:bg-black/70 border-white/15 text-white'
                  }`}
                >
                  {torchOn ? <Flashlight className="w-4 h-4" /> : <FlashlightOff className="w-4 h-4" />}
                </button>
              )}

              <button
                type="button"
                onClick={handleSwitchCamera}
                aria-label={locale === 'km' ? 'ប្តូរកាមេរ៉ា' : 'Switch camera'}
                title={locale === 'km' ? 'ប្តូរកាមេរ៉ា' : 'Switch camera'}
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl bg-black/50 hover:bg-black/70 border border-white/15 text-white cursor-pointer transition-colors"
              >
                <SwitchCamera className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={onClose}
                aria-label={locale === 'km' ? 'បិទកាមេរ៉ា' : 'Close camera scanner'}
                title={locale === 'km' ? 'បិទ' : 'Close'}
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-xl bg-black/60 hover:bg-rose-600/90 border border-white/20 text-white cursor-pointer transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Bottom Measured Scrim Controls (Thumb Zone) */}
          <div className="absolute bottom-0 inset-x-0 z-10 bg-gradient-to-t from-black/90 via-black/65 to-transparent pb-safe px-3 pt-6 pb-3 space-y-2.5">
            {/* Live Last-Scanned Feedback Strip */}
            {lastFeedback && (
              <div
                className={`rounded-xl px-3 py-2 flex items-center gap-2.5 border ${
                  lastFeedback.kind === 'ADDED'
                    ? 'bg-emerald-950/85 border-emerald-500/45 text-emerald-100'
                    : lastFeedback.kind === 'PICK_VARIANT'
                      ? 'bg-teal-950/85 border-teal-500/45 text-teal-100'
                      : 'bg-amber-950/85 border-amber-500/45 text-amber-100'
                }`}
              >
                {lastFeedback.kind === 'ADDED' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-amber-300 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-xs sm:text-sm font-semibold truncate">{lastFeedback.title}</p>
                  {lastFeedback.subtitle && (
                    <p className="text-xs text-white/80 font-mono tabular-nums truncate">
                      {lastFeedback.subtitle}
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Segmented Mode Switch + Photo Fallback + Cart Summary Action */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                role="group"
                aria-label={locale === 'km' ? 'របៀបស្កេន' : 'Scan mode'}
                className="inline-flex items-center p-1 rounded-xl bg-slate-900/90 border border-white/15"
              >
                <button
                  type="button"
                  onClick={() => setScanMode('CONTINUOUS')}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    scanMode === 'CONTINUOUS'
                      ? 'bg-[#087F75] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {locale === 'km' ? 'ស្កេនបន្ត' : 'Continuous'}
                </button>
                <button
                  type="button"
                  onClick={() => setScanMode('SINGLE')}
                  className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                    scanMode === 'SINGLE'
                      ? 'bg-[#087F75] text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {locale === 'km' ? 'ស្កេនម្តងបិទ' : 'Single'}
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  title={locale === 'km' ? 'ស្កេនពីរូបថត' : 'Scan from photo'}
                  aria-label={locale === 'km' ? 'ស្កេនពីរូបថត' : 'Scan from photo'}
                  className="min-h-[44px] px-3 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <ImageUp className="w-4 h-4 shrink-0" />
                  <span>{locale === 'km' ? 'រូបថត' : 'Photo'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSwitchToManualInput();
                  }}
                  title={locale === 'km' ? 'វាយកូដដោយដៃ' : 'Manual code'}
                  aria-label={locale === 'km' ? 'វាយកូដដោយដៃ' : 'Manual code'}
                  className="min-h-[44px] px-3 rounded-xl bg-slate-900/90 hover:bg-slate-800 border border-white/15 text-xs font-semibold text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer transition-colors"
                >
                  <Keyboard className="w-4 h-4 shrink-0" />
                  <span className="hidden sm:inline">{locale === 'km' ? 'វាយកូដ' : 'Manual'}</span>
                </button>
              </div>
            </div>

            {/* Bottom Done / View Cart CTA */}
            <div className="flex items-center gap-2">
              {onOpenCart && cartItemCount > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenCart();
                  }}
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-sm font-semibold inline-flex items-center justify-between gap-2 cursor-pointer transition-colors shadow-lg"
                >
                  <span className="inline-flex items-center gap-2">
                    <ShoppingCart className="w-4 h-4 shrink-0" />
                    <span>{locale === 'km' ? 'មើលកន្ត្រក' : 'View Cart'}</span>
                  </span>
                  <span className="tabular-nums font-bold">
                    {cartItemCount} {locale === 'km' ? 'មុខ' : 'items'} ·{' '}
                    {formatMoney(cartTotalUsd, 'USD')}
                    <span className="hidden sm:inline text-teal-100 font-medium">
                      {' '}
                      ({formatMoney(cartTotalKhr, 'KHR')})
                    </span>
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-white text-slate-900 hover:bg-slate-100 text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors"
                >
                  <span>{locale === 'km' ? 'រួចរាល់' : 'Done'}</span>
                </button>
              )}
            </div>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(e) => void handleScanPhotoFile(e)}
            className="hidden"
          />
          <div id={PHOTO_READER_REGION_ID} className="hidden" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
