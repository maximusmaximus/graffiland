export const MODEL_SPLIT_STORAGE_KEY = 'sprayland_sculpture_model_split_ratio_v1';
// Top MODEL panel defaults to 58% vs 42% bottom LAND (~38% larger than bottom, ~1/3rd taller than before)
export const DEFAULT_MODEL_SPLIT_RATIO = 0.58;
export const MIN_MODEL_SPLIT_RATIO = 0.25;
export const MAX_MODEL_SPLIT_RATIO = 0.8;
export const MODEL_SPLIT_KEYBOARD_STEP = 0.04;

export function clampModelSplitRatio(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_MODEL_SPLIT_RATIO;
  return Math.min(MAX_MODEL_SPLIT_RATIO, Math.max(MIN_MODEL_SPLIT_RATIO, Math.round(num * 1000) / 1000));
}

export function computeModelSplitFromPointerY({ clientY, containerTop, containerHeight }) {
  const h = Number(containerHeight);
  if (!Number.isFinite(h) || h <= 0) return DEFAULT_MODEL_SPLIT_RATIO;
  const rel = (Number(clientY) - Number(containerTop)) / h;
  return clampModelSplitRatio(rel);
}

export function loadSavedModelSplitRatio() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return DEFAULT_MODEL_SPLIT_RATIO;
    }
    const raw = window.localStorage.getItem(MODEL_SPLIT_STORAGE_KEY);
    if (raw == null || raw === '') return DEFAULT_MODEL_SPLIT_RATIO;
    return clampModelSplitRatio(Number(raw));
  } catch {
    return DEFAULT_MODEL_SPLIT_RATIO;
  }
}

export function saveModelSplitRatio(ratio) {
  const clamped = clampModelSplitRatio(ratio);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(MODEL_SPLIT_STORAGE_KEY, String(clamped));
    }
  } catch {
    // Ignore storage quota or private-mode failures
  }
  return clamped;
}
