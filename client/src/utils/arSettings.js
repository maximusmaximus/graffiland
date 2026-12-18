import { useCallback, useEffect, useState } from 'react';

export const AR_SETTINGS_STORAGE_KEY = 'sprayland_ar_settings_v1';
export const AR_SETTINGS_CHANGED_EVENT = 'sprayland:ar-settings-changed';

export const DEFAULT_AR_SETTINGS = Object.freeze({
  /** Use 6-DoF ARCore / WebXR tracking for tighter world lock when supported. */
  useWebXr6Dof: true,
  /** Show the Fullscreen Enhanced AR (6-DoF) prompt right after standard calibration completes. */
  autoPreCalibrationPrompt: true,
  /** Play subtle tactile vibration on undo, redo, brush start, and confirmation actions. */
  hapticsEnabled: true,
  /** Opt-in monocular optical-flow walking translation during non-WebXR AR painting (off locks the canvas in place). */
  allowWalkWhilePainting: false,
  /** Share occasional low-res room diagnostic frames during calibration to improve shared-space tracking quality. */
  shareCalibrationDiagnostics: true
});

function normalizeArSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    useWebXr6Dof:
      typeof src.useWebXr6Dof === 'boolean' ? src.useWebXr6Dof : DEFAULT_AR_SETTINGS.useWebXr6Dof,
    autoPreCalibrationPrompt:
      typeof src.autoPreCalibrationPrompt === 'boolean'
        ? src.autoPreCalibrationPrompt
        : DEFAULT_AR_SETTINGS.autoPreCalibrationPrompt,
    hapticsEnabled:
      typeof src.hapticsEnabled === 'boolean'
        ? src.hapticsEnabled
        : DEFAULT_AR_SETTINGS.hapticsEnabled,
    allowWalkWhilePainting:
      typeof src.allowWalkWhilePainting === 'boolean'
        ? src.allowWalkWhilePainting
        : DEFAULT_AR_SETTINGS.allowWalkWhilePainting,
    shareCalibrationDiagnostics:
      typeof src.shareCalibrationDiagnostics === 'boolean'
        ? src.shareCalibrationDiagnostics
        : DEFAULT_AR_SETTINGS.shareCalibrationDiagnostics
  };
}

export function loadArSettings() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { ...DEFAULT_AR_SETTINGS };
    }
    const raw = window.localStorage.getItem(AR_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AR_SETTINGS };
    return normalizeArSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_AR_SETTINGS };
  }
}

export function saveArSettings(patch = {}) {
  const next = normalizeArSettings({
    ...loadArSettings(),
    ...(patch && typeof patch === 'object' ? patch : {})
  });
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(AR_SETTINGS_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(AR_SETTINGS_CHANGED_EVENT, { detail: next }));
    } catch {
      // ignore event dispatch errors
    }
  }
  return next;
}

export function resetArSettings() {
  return saveArSettings(DEFAULT_AR_SETTINGS);
}

/**
 * Determines whether the Fullscreen Enhanced AR (6-DoF ARCore / WebXR) upgrade prompt
 * should appear AFTER standard calibration completes on supported devices.
 *
 * Calibrating FIRST on the standard live `<video>` camera guarantees full brightness/low-light
 * detection, ORB landmark capture, and smooth sector tracking before transferring the hardware
 * camera to WebXR fullscreen passthrough.
 */
export function shouldShowWebXrFullscreenPrompt({
  webxrSupported = false,
  webxrActive = false,
  arSettings = DEFAULT_AR_SETTINGS,
  dismissed = false,
  calibrationReady = false,
  isWelcomeOpen = false
} = {}) {
  const cfg = normalizeArSettings(arSettings);
  if (!webxrSupported) return false;
  if (!cfg.useWebXr6Dof || !cfg.autoPreCalibrationPrompt) return false;
  if (webxrActive) return false;
  if (dismissed) return false;
  if (!calibrationReady) return false;
  if (isWelcomeOpen) return false;
  return true;
}

export const shouldShowWebXrPreCalibrationPrompt = shouldShowWebXrFullscreenPrompt;

/**
 * React hook subscribed to AR tracking & calibration settings across all modals and views.
 */
export function useArSettings() {
  const [settings, setSettings] = useState(() => loadArSettings());

  useEffect(() => {
    const sync = (ev) => {
      if (ev?.detail) {
        setSettings(normalizeArSettings(ev.detail));
      } else {
        setSettings(loadArSettings());
      }
    };
    const onStorage = (ev) => {
      if (!ev || ev.key === AR_SETTINGS_STORAGE_KEY) {
        setSettings(loadArSettings());
      }
    };
    window.addEventListener(AR_SETTINGS_CHANGED_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(AR_SETTINGS_CHANGED_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const updateSettings = useCallback((patch) => {
    const next = saveArSettings(patch);
    setSettings(next);
    return next;
  }, []);

  return {
    settings,
    updateSettings
  };
}
