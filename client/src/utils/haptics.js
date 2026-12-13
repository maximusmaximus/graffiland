import { loadArSettings } from './arSettings.js';

export const HAPTIC_PATTERNS = Object.freeze({
  undo: [18],
  redo: [14, 28, 14],
  brushStart: [6],
  reticleLock: [8],
  calTile: [7],
  calLock: [14, 26, 24],
  sidePeek: [10],
  tap: [10],
  success: [16, 30, 22]
});

export function isHapticsEnabled() {
  return loadArSettings().hapticsEnabled !== false;
}

/**
 * Fires a tactile vibration pulse when haptics are enabled in Settings and supported
 * by the device browser (`navigator.vibrate`). Returns true when vibration was triggered.
 *
 * @param {'undo' | 'redo' | 'brushStart' | 'reticleLock' | 'calTile' | 'calLock' | 'sidePeek' | 'tap' | 'success' | number | number[]} [pattern='tap']
 * @param {{ force?: boolean }} [options]
 * @returns {boolean}
 */
export function triggerHaptic(pattern = 'tap', { force = false } = {}) {
  if (!force && !isHapticsEnabled()) return false;
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return false;
  }
  const resolved =
    typeof pattern === 'string'
      ? HAPTIC_PATTERNS[pattern] || HAPTIC_PATTERNS.tap
      : pattern;
  try {
    const res = navigator.vibrate(resolved);
    return res !== false;
  } catch {
    return false;
  }
}
