import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarcodeCanvasDecoder,
  buildCameraConstraintCandidates,
  classifyCameraError,
  computeScannerCropRect,
  DEFAULT_SCANNER_BARCODE_FORMATS,
  isVideoFrameReady,
  type CameraScannerErrorKind,
} from '@/src/lib/utils/barcodeScanner';
import { sortCameraDevicesForScanner } from '@/src/lib/utils/posTerminal';

export interface ScannerCameraDevice {
  id: string;
  label: string;
}

export type CameraScannerStatus =
  | 'IDLE'
  | 'STARTING'
  | 'NEEDS_PLAY'
  | 'ACTIVE'
  | 'ERROR';

interface UseCameraBarcodeScannerOptions {
  active: boolean;
  paused?: boolean;
  bandWidthRatio?: number;
  bandHeightRatio?: number;
  scanIntervalMs?: number;
  onDetected: (decodedText: string) => void | Promise<void>;
}

function configureIosSafeVideoElement(video: HTMLVideoElement): void {
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.setAttribute('muted', 'true');
  video.setAttribute('playsinline', 'true');
  video.setAttribute('webkit-playsinline', 'true');
  video.setAttribute('autoplay', 'true');
}

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already-stopped track errors
    }
  }
}

async function waitForPlaybackAndFrames(
  video: HTMLVideoElement,
  timeoutMs = 3500,
): Promise<'READY' | 'NEEDS_PLAY' | 'TIMEOUT'> {
  configureIosSafeVideoElement(video);

  let playBlocked = false;
  try {
    const playPromise = video.play();
    if (playPromise) {
      await playPromise;
    }
  } catch {
    playBlocked = true;
  }

  if (isVideoFrameReady(video) && !video.paused) {
    return 'READY';
  }
  if (playBlocked && video.paused) {
    return 'NEEDS_PLAY';
  }

  return new Promise<'READY' | 'NEEDS_PLAY' | 'TIMEOUT'>((resolve) => {
    let settled = false;
    let pollId: number | null = null;
    let timerId: number | null = null;

    const finish = (result: 'READY' | 'NEEDS_PLAY' | 'TIMEOUT') => {
      if (settled) return;
      settled = true;
      video.removeEventListener('loadeddata', checkReady);
      video.removeEventListener('canplay', checkReady);
      video.removeEventListener('playing', checkReady);
      video.removeEventListener('resize', checkReady);
      if (pollId !== null) window.clearInterval(pollId);
      if (timerId !== null) window.clearTimeout(timerId);
      resolve(result);
    };

    const checkReady = () => {
      if (isVideoFrameReady(video) && !video.paused) {
        finish('READY');
      }
    };

    video.addEventListener('loadeddata', checkReady);
    video.addEventListener('canplay', checkReady);
    video.addEventListener('playing', checkReady);
    video.addEventListener('resize', checkReady);
    pollId = window.setInterval(checkReady, 80);

    timerId = window.setTimeout(() => {
      if (isVideoFrameReady(video) && !video.paused) {
        finish('READY');
      } else if (video.paused || playBlocked) {
        finish('NEEDS_PLAY');
      } else {
        finish('TIMEOUT');
      }
    }, timeoutMs);
  });
}

export function useCameraBarcodeScanner({
  active,
  paused = false,
  bandWidthRatio = 0.88,
  bandHeightRatio = 0.44,
  scanIntervalMs = 95,
  onDetected,
}: UseCameraBarcodeScannerOptions) {
  const [status, setStatus] = useState<CameraScannerStatus>('IDLE');
  const [errorKind, setErrorKind] = useState<CameraScannerErrorKind | null>(null);
  const [cameraDevices, setCameraDevices] = useState<ScannerCameraDevice[]>([]);
  const [activeCameraId, setActiveCameraId] = useState<string | null>(null);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const decoderRef = useRef<BarcodeCanvasDecoder | null>(null);
  const sessionSeqRef = useRef(0);
  const scanTimerRef = useRef<number | null>(null);
  const scanningFrameRef = useRef(false);
  const frameCounterRef = useRef(0);
  const pausedRef = useRef(paused);
  const onDetectedRef = useRef(onDetected);
  const facingModeRef = useRef(facingMode);

  pausedRef.current = paused;
  onDetectedRef.current = onDetected;
  facingModeRef.current = facingMode;

  const stopScanLoop = useCallback(() => {
    if (scanTimerRef.current !== null) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    scanningFrameRef.current = false;
  }, []);

  const stopStream = useCallback(() => {
    stopScanLoop();
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // ignore
      }
      video.srcObject = null;
    }
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    setTorchSupported(false);
    setTorchOn(false);
  }, [stopScanLoop]);

  const inspectTrackCapabilities = useCallback(async (track: MediaStreamTrack | undefined) => {
    if (!track) {
      setTorchSupported(false);
      setTorchOn(false);
      return;
    }

    try {
      const capabilities =
        typeof track.getCapabilities === 'function'
          ? (track.getCapabilities() as MediaTrackCapabilities & {
              torch?: boolean;
              focusMode?: string[];
            })
          : null;

      if (capabilities && Array.isArray(capabilities.focusMode) && capabilities.focusMode.includes('continuous')) {
        try {
          await track.applyConstraints({
            advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
          });
        } catch {
          // Ignore focusMode unsupported failures
        }
      }

      const hasTorch = Boolean(capabilities?.torch);
      setTorchSupported(hasTorch);
      if (hasTorch && typeof track.getSettings === 'function') {
        const settings = track.getSettings() as MediaTrackSettings & { torch?: boolean };
        setTorchOn(Boolean(settings.torch));
      } else {
        setTorchOn(false);
      }
    } catch {
      setTorchSupported(false);
      setTorchOn(false);
    }
  }, []);

  const refreshCameraDevices = useCallback(
    async (seq: number, currentTrack?: MediaStreamTrack) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (sessionSeqRef.current !== seq) return;
        const videoInputs = devices
          .filter((d) => d.kind === 'videoinput' && d.deviceId)
          .map((d, idx) => ({
            id: d.deviceId,
            label: d.label || `Camera ${idx + 1}`,
          }));
        if (videoInputs.length > 0) {
          const sorted = sortCameraDevicesForScanner(videoInputs);
          setCameraDevices(sorted);
          const runningDeviceId = currentTrack?.getSettings?.().deviceId;
          if (runningDeviceId) {
            setActiveCameraId(runningDeviceId);
          } else if (sorted[0]) {
            setActiveCameraId((prev) => prev ?? sorted[0]!.id);
          }
        }
      } catch {
        // Ignore device enumeration errors; facingMode remains functional
      }
    },
    [],
  );

  const startCamera = useCallback(
    async (target: { cameraId?: string | null; facing?: 'environment' | 'user' } = {}) => {
      const seq = ++sessionSeqRef.current;
      setErrorKind(null);
      setStatus('STARTING');
      stopStream();

      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        setErrorKind('INSECURE_CONTEXT');
        setStatus('ERROR');
        return;
      }

      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setErrorKind('UNSUPPORTED');
        setStatus('ERROR');
        return;
      }

      const desiredFacing = target.facing ?? facingModeRef.current;
      const candidates = buildCameraConstraintCandidates({
        deviceId: target.cameraId,
        facingMode: desiredFacing,
      });

      let acquiredStream: MediaStream | null = null;
      let lastError: unknown = null;

      for (const constraints of candidates) {
        try {
          acquiredStream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          lastError = err;
          if (classifyCameraError(err) === 'PERMISSION_DENIED') {
            break;
          }
        }
      }

      if (sessionSeqRef.current !== seq) {
        stopMediaStream(acquiredStream);
        return;
      }

      if (!acquiredStream) {
        setErrorKind(classifyCameraError(lastError));
        setStatus('ERROR');
        return;
      }

      streamRef.current = acquiredStream;
      const video = videoRef.current;
      if (!video) {
        // Wait one animation frame in case React just mounted the video element
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      }
      const mountedVideo = videoRef.current;
      if (!mountedVideo || sessionSeqRef.current !== seq) {
        stopMediaStream(acquiredStream);
        streamRef.current = null;
        return;
      }

      configureIosSafeVideoElement(mountedVideo);
      mountedVideo.srcObject = acquiredStream;

      const primaryTrack = acquiredStream.getVideoTracks()[0];
      void inspectTrackCapabilities(primaryTrack);
      void refreshCameraDevices(seq, primaryTrack);

      const readiness = await waitForPlaybackAndFrames(mountedVideo, 3500);
      if (sessionSeqRef.current !== seq) {
        stopMediaStream(acquiredStream);
        streamRef.current = null;
        return;
      }

      if (readiness === 'READY') {
        setStatus('ACTIVE');
      } else if (readiness === 'NEEDS_PLAY') {
        setStatus('NEEDS_PLAY');
      } else {
        stopStream();
        setErrorKind('UNKNOWN');
        setStatus('ERROR');
      }
    },
    [inspectTrackCapabilities, refreshCameraDevices, stopStream],
  );

  const resumePlayback = useCallback(async () => {
    const video = videoRef.current;
    if (!video || !streamRef.current) {
      await startCamera({ cameraId: activeCameraId, facing: facingModeRef.current });
      return;
    }

    const seq = sessionSeqRef.current;
    const readiness = await waitForPlaybackAndFrames(video, 2500);
    if (sessionSeqRef.current !== seq) return;

    if (readiness === 'READY') {
      setStatus('ACTIVE');
    } else if (readiness === 'TIMEOUT') {
      await startCamera({ facing: facingModeRef.current });
    }
  }, [activeCameraId, startCamera]);

  const toggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore hardware torch constraint rejections
    }
  }, [torchOn, torchSupported]);

  const switchCamera = useCallback(() => {
    if (cameraDevices.length > 1) {
      const currentIdx = cameraDevices.findIndex((c) => c.id === activeCameraId);
      const nextDevice = cameraDevices[(currentIdx + 1) % cameraDevices.length];
      if (nextDevice) {
        setActiveCameraId(nextDevice.id);
        void startCamera({ cameraId: nextDevice.id });
        return;
      }
    }
    const nextFacing = facingModeRef.current === 'environment' ? 'user' : 'environment';
    setFacingMode(nextFacing);
    setActiveCameraId(null);
    void startCamera({ facing: nextFacing });
  }, [activeCameraId, cameraDevices, startCamera]);

  // Manage camera open/close lifecycle cleanly
  useEffect(() => {
    if (!active) {
      sessionSeqRef.current += 1;
      stopStream();
      setStatus('IDLE');
      setErrorKind(null);
      return;
    }

    void startCamera({ facing: 'environment' });

    return () => {
      sessionSeqRef.current += 1;
      stopStream();
    };
  }, [active, startCamera, stopStream]);

  // Continuous frame decode loop while camera is actively painting frames
  useEffect(() => {
    if (!active || status !== 'ACTIVE') {
      stopScanLoop();
      return;
    }

    let cancelled = false;
    if (!decoderRef.current) {
      decoderRef.current = new BarcodeCanvasDecoder(DEFAULT_SCANNER_BARCODE_FORMATS);
    }
    if (!canvasRef.current && typeof document !== 'undefined') {
      canvasRef.current = document.createElement('canvas');
    }

    const scheduleNext = () => {
      if (cancelled) return;
      scanTimerRef.current = window.setTimeout(() => {
        void tick();
      }, scanIntervalMs);
    };

    const tick = async () => {
      if (cancelled) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const decoder = decoderRef.current;

      if (pausedRef.current || scanningFrameRef.current || !video || !canvas || !decoder) {
        scheduleNext();
        return;
      }

      if (!isVideoFrameReady(video) || video.paused) {
        scheduleNext();
        return;
      }

      scanningFrameRef.current = true;
      try {
        const container = containerRef.current;
        const containerWidth = container?.clientWidth || video.clientWidth || video.videoWidth;
        const containerHeight = container?.clientHeight || video.clientHeight || video.videoHeight;

        const frameIdx = frameCounterRef.current++;
        const isWidePass = frameIdx % 3 === 2;

        const crop = computeScannerCropRect({
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          containerWidth,
          containerHeight,
          bandWidthRatio: isWidePass ? 0.94 : bandWidthRatio,
          bandHeightRatio: isWidePass ? 0.78 : bandHeightRatio,
          maxOutputWidth: 960,
        });

        if (canvas.width !== crop.targetWidth || canvas.height !== crop.targetHeight) {
          canvas.width = crop.targetWidth;
          canvas.height = crop.targetHeight;
        }

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(
            video,
            crop.sx,
            crop.sy,
            crop.sw,
            crop.sh,
            0,
            0,
            crop.targetWidth,
            crop.targetHeight,
          );
          const decoded = await decoder.decodeCanvas(canvas, {
            tryGlobalHistogramFallback: isWidePass,
          });
          if (!cancelled && decoded) {
            await onDetectedRef.current(decoded);
          }
        }
      } catch {
        // Ignore transient per-frame read errors
      } finally {
        scanningFrameRef.current = false;
        scheduleNext();
      }
    };

    scheduleNext();

    return () => {
      cancelled = true;
      stopScanLoop();
    };
  }, [active, bandHeightRatio, bandWidthRatio, scanIntervalMs, status, stopScanLoop]);

  return {
    videoRef,
    containerRef,
    status,
    errorKind,
    facingMode,
    cameraDevices,
    torchSupported,
    torchOn,
    startCamera,
    resumePlayback,
    toggleTorch,
    switchCamera,
  };
}
