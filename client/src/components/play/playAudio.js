/**
 * Optional lightweight Web Audio chime synthesizer & safe haptic vibration helper
 * shared across `/play/<slug>` live demos and in-app activity views.
 * Always honors the user's mute toggle and `prefers-reduced-motion`.
 */

const MUTE_STORAGE_KEY = 'sprayland_activity_sound_muted';

export function getActivitySoundMuted() {
  try {
    return window.localStorage.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setActivitySoundMuted(muted) {
  try {
    window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function triggerActivityFeedback(kind = 'tap', { muted = false } = {}) {
  const reduced = prefersReducedMotion();
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && !reduced) {
      if (kind === 'success') navigator.vibrate([18, 40, 28]);
      else if (kind === 'stamp') navigator.vibrate(20);
      else if (kind === 'warn') navigator.vibrate([25, 30, 25]);
      else navigator.vibrate(14);
    }
  } catch {
    // ignore unsupported vibration APIs
  }

  if (muted || reduced) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes =
      kind === 'success'
        ? [523.25, 659.25, 783.99]
        : kind === 'stamp'
          ? [587.33, 880]
          : kind === 'warn'
            ? [260, 220]
            : [660];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'warn' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.065);
      gain.gain.setValueAtTime(0.0001, now + idx * 0.065);
      gain.gain.exponentialRampToValueAtTime(0.06, now + idx * 0.065 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.065 + 0.19);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.065);
      osc.stop(now + idx * 0.065 + 0.21);
    });
    window.setTimeout(() => {
      ctx.close().catch(() => {});
    }, 550);
  } catch {
    // autoplay blocked or Web Audio unavailable
  }
}
