import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Flashlight,
  FlashlightOff,
  ImageUp,
  Keyboard,
  Play,
  RefreshCw,
  ShoppingCart,
  SwitchCamera,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCameraBarcodeScanner } from '@/src/lib/hooks/useCameraBarcodeScanner';
import {
  decodeBarcodeFromFile,
  type CameraScannerErrorKind,
} from '@/src/lib/utils/barcodeScanner';
import { formatMoney } from '@/src/lib/utils/currency';
import { extractScannableCodeFromQrPayload } from '@/src/lib/utils/posTerminal';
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

const SAME_CODE_COOLDOWN_MS = 1800;

function getCameraErrorMessage(kind: CameraScannerErrorKind | null, locale: Locale): string {
  switch (kind) {
    case 'INSECURE_CONTEXT':
      return locale === 'km'
        ? 'កាមេរ៉ាតម្រូវឱ្យបើកតាម HTTPS ឬ localhost ទើបអាចដំណើរការបាន។'
        : 'Camera access requires a secure HTTPS or localhost connection.';
    case 'UNSUPPORTED':
      return locale === 'km'
        ? 'កម្មវិធីរុករកនេះមិនគាំទ្រការបើកកាមេរ៉ាផ្ទាល់ទេ។ សូមប្រើស្កេនរូបថត ឬវាយកូដដោយដៃ។'
        : 'Live camera streaming is not supported in this browser. Use photo scan or manual input.';
    case 'PERMISSION_DENIED':
      return locale === 'km'
        ? 'សិទ្ធិប្រើប្រាស់កាមេរ៉ាត្រូវបានបដិសេធ។ សូមអនុញ្ញាតសិទ្ធិកាមេរ៉ាក្នុង Browser ឬប្រើស្កេនរូបថត។'
        : 'Camera permission was denied. Allow camera access in browser settings or scan from a photo.';
    case 'NOT_FOUND':
      return locale === 'km'
        ? 'រកមិនឃើញកាមេរ៉ានៅលើឧបករណ៍នេះទេ។ សូមប្រើស្កេនរូបថត ឬបញ្ចូលបាកូដដោយដៃ។'
        : 'No camera device detected. Scan from a photo or enter the barcode manually.';
    case 'IN_USE':
      return locale === 'km'
        ? 'កាមេរ៉ាកំពុងជាប់ប្រើប្រាស់ដោយកម្មវិធីផ្សេងទៀត។ សូមបិទកម្មវិធីនោះ ហើយសាកល្បងម្តងទៀត។'
        : 'Camera is currently in use by another app. Close it and tap retry.';
    default:
      return locale === 'km'
        ? 'មិនអាចបើកកាមេរ៉ាផ្ទាល់បានទេ។ សូមសាកល្បងម្តងទៀត ឬប្រើស្កេនរូបថត។'
        : 'Unable to start live camera. Retry or scan from a photo instead.';
  }
}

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
  const [scanMode, setScanMode] = useState<'CONTINUOUS' | 'SINGLE'>('CONTINUOUS');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [sessionScanCount, setSessionScanCount] = useState(0);
  const [lastFeedback, setLastFeedback] = useState<{
    kind: 'ADDED' | 'PICK_VARIANT' | 'INFO';
    title: string;
    subtitle?: string;
  } | null>(null);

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
      gain.gain.exponentialRampToValueAtTime(
        0.001,
        ctx.currentTime + (kind === 'SUCCESS' ? 0.09 : 0.16),
      );
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (kind === 'SUCCESS' ? 0.095 : 0.17));
    } catch {
      // Ignore Web Audio restrictions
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
    [locale, playBeep],
  );

  const {
    videoRef,
    containerRef,
    status: cameraState,
    errorKind,
    facingMode,
    torchSupported,
    torchOn,
    startCamera,
    resumePlayback,
    toggleTorch,
    switchCamera,
  } = useCameraBarcodeScanner({
    active: open,
    paused: paused || lookupBusy,
    bandWidthRatio: 0.88,
    bandHeightRatio: 0.38,
    scanIntervalMs: 90,
    onDetected: (decodedText) => processDecodedText(decodedText),
  });

  useEffect(() => {
    if (!open) {
      lastDecodedRef.current = null;
      lookupInFlightRef.current = false;
      setLookupBusy(false);
      return;
    }
    setSessionScanCount(0);
    setLastFeedback(null);
    lastDecodedRef.current = null;
  }, [open]);

  const handleScanPhotoFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLookupBusy(true);
    try {
      const decoded = await decodeBarcodeFromFile(file);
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
      setLookupBusy(false);
    }
  };

  if (!open) return null;

  const cameraError = cameraState === 'ERROR' ? getCameraErrorMessage(errorKind, locale) : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={locale === 'km' ? 'ស្កេនបាកូដ និង QR កាមេរ៉ា' : 'Live Camera Barcode & QR Scanner'}
      className="fixed inset-0 z-[55] bg-slate-950/92 flex items-center justify-center sm:p-4"
    >
      <div className="relative w-full h-full sm:h-auto sm:max-h-[90vh] sm:max-w-xl sm:aspect-[3/4] bg-black text-white sm:rounded-2xl sm:border sm:border-slate-800 shadow-2xl overflow-hidden flex flex-col">
        {/* Live Camera Video Viewport (Direct React <video> for reliable iOS Safari/Chrome playback) */}
        <div
          ref={containerRef}
          className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden"
        >
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-cover"
          />

          {/* 1D Barcode & QR Aim Reticle Overlay */}
          {cameraState === 'ACTIVE' && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-5">
              <div className="relative w-[88%] max-w-[340px] h-36 sm:h-40 rounded-2xl border border-white/25 bg-transparent shadow-[0_0_0_9999px_rgba(2,6,23,0.42)]">
                {/* Teal Corner Brackets */}
                <span className="absolute -top-0.5 -left-0.5 w-7 h-7 border-t-[3px] border-l-[3px] border-teal-400 rounded-tl-xl" />
                <span className="absolute -top-0.5 -right-0.5 w-7 h-7 border-t-[3px] border-r-[3px] border-teal-400 rounded-tr-xl" />
                <span className="absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-[3px] border-l-[3px] border-teal-400 rounded-bl-xl" />
                <span className="absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-[3px] border-r-[3px] border-teal-400 rounded-br-xl" />
                {/* Horizontal Laser Scan Line */}
                <span
                  className={`absolute inset-x-3 top-1/2 -translate-y-1/2 h-0.5 rounded-full bg-teal-400/90 shadow-[0_0_10px_rgba(45,212,191,0.85)] ${
                    paused || lookupBusy ? 'opacity-30' : 'motion-safe:animate-pulse'
                  }`}
                />
              </div>
              <p className="mt-4 px-3 py-1 rounded-lg bg-black/65 text-xs sm:text-sm font-medium text-slate-100 text-center">
                {lookupBusy
                  ? locale === 'km'
                    ? 'កំពុងស្វែងរកទំនិញ...'
                    : 'Looking up item...'
                  : paused
                    ? locale === 'km'
                      ? 'ផ្អាកការស្កេនបណ្តោះអាសន្ន'
                      : 'Scanning paused'
                    : locale === 'km'
                      ? 'ដាក់បាកូដផលិតផលឱ្យចំបន្ទាត់ក្នុងប្រអប់'
                      : 'Align product barcode horizontally inside the frame'}
              </p>
            </div>
          )}

          {/* iOS WebKit Autoplay Recovery Prompt (Prevents black screen if browser stalls playback) */}
          {cameraState === 'NEEDS_PLAY' && (
            <div className="absolute inset-0 bg-slate-950/90 flex flex-col items-center justify-center p-6 text-center space-y-4">
              <div className="w-14 h-14 rounded-2xl bg-teal-500/20 border border-teal-400/40 flex items-center justify-center text-teal-300">
                <Play className="w-7 h-7 ml-0.5" />
              </div>
              <div className="space-y-1.5 max-w-xs">
                <p className="text-sm sm:text-base font-semibold text-white">
                  {locale === 'km' ? 'ចុចដើម្បីបើករូបភាពកាមេរ៉ា' : 'Tap to Activate Camera Video'}
                </p>
                <p className="text-xs text-slate-300">
                  {locale === 'km'
                    ? 'កម្មវិធីរុករកលើទូរស័ព្ទទាមទារការចុចបញ្ជាក់ដើម្បីបង្ហាញកាមេរ៉ាផ្ទាល់។'
                    : 'Your mobile browser requires a direct tap to start rendering the live camera feed.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void resumePlayback()}
                className="min-h-[46px] px-5 py-2.5 rounded-xl bg-[#087F75] hover:bg-[#06685F] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer transition-colors shadow-lg"
              >
                <Camera className="w-4 h-4" />
                <span>{locale === 'km' ? 'បើករូបភាពកាមេរ៉ា' : 'Start Video Preview'}</span>
              </button>
            </div>
          )}

          {/* Starting Loader Overlay */}
          {cameraState === 'STARTING' && (
            <div className="absolute inset-0 bg-slate-950/92 flex flex-col items-center justify-center p-6 text-center space-y-3">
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
            <div className="absolute inset-0 bg-slate-950/96 flex flex-col items-center justify-center p-6 text-center space-y-4">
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
                  onClick={() => void startCamera({ facing: facingMode })}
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
                <span>
                  {scanMode === 'CONTINUOUS'
                    ? locale === 'km'
                      ? 'ស្កេនបន្ត'
                      : 'Continuous'
                    : locale === 'km'
                      ? 'ស្កេនម្តង'
                      : 'Single'}
                </span>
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
                  onClick={() => void toggleTorch()}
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
                onClick={switchCamera}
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

            {/* Segmented Mode Switch + Photo Fallback + Manual Code */}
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
        </div>
      </div>
    </div>
  );
}
