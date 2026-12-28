let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtor();
  }
  return sharedAudioCtx;
}

/**
 * Unlocks Web Audio on iOS Safari / Chrome iOS inside a user tap/click gesture
 * so subsequent async barcode detections can play audible scanner beeps.
 */
export function unlockPosAudio(): void {
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }
    const buffer = ctx.createBuffer(1, 1, 22050);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(0);
  } catch {
    // Ignore browser audio policy restrictions
  }
}

/**
 * Plays a crisp retail scanner beep ('SUCCESS') or warning tone ('WARN').
 */
export function playPosScanSound(kind: 'SUCCESS' | 'WARN', enabled = true): void {
  if (!enabled) return;
  try {
    const ctx = getSharedAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const now = ctx.currentTime;
    const playTone = (
      freq: number,
      startOffsetSec: number,
      durationSec: number,
      type: OscillatorType,
      peakGain: number,
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffsetSec);
      gain.gain.setValueAtTime(0.001, now + startOffsetSec);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffsetSec + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffsetSec + durationSec);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffsetSec);
      osc.stop(now + startOffsetSec + durationSec + 0.01);
    };

    if (kind === 'SUCCESS') {
      playTone(1320, 0, 0.065, 'triangle', 0.14);
      playTone(1760, 0.065, 0.095, 'triangle', 0.16);
    } else {
      playTone(360, 0, 0.09, 'sine', 0.14);
      playTone(240, 0.095, 0.14, 'sine', 0.14);
    }
  } catch {
    // Ignore Web Audio errors on restricted devices
  }
}
