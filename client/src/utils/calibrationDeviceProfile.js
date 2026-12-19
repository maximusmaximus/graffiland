import { estimateCameraVerticalFovDeg } from './arSensorFusion.js';

const GEOHASH_BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/**
 * Pure Base32 geohash encoder matching `server/services/pol.mjs` so mobile clients can
 * bucket pre-mint calibration rooms to 7-character geohash cells (~150m x 150m).
 */
export function encodeGeohashClient(lat, lng, precision = 7) {
  const latNum = Number(lat);
  const lngNum = Number(lng);
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return '';
  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  let isEven = true;
  let bit = 0;
  let ch = 0;
  let hash = '';
  const targetLen = Math.max(1, Math.min(12, Math.round(Number(precision) || 7)));

  while (hash.length < targetLen) {
    if (isEven) {
      const mid = (lngMin + lngMax) / 2;
      if (lngNum >= mid) {
        ch = (ch << 1) | 1;
        lngMin = mid;
      } else {
        ch = ch << 1;
        lngMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (latNum >= mid) {
        ch = (ch << 1) | 1;
        latMin = mid;
      } else {
        ch = ch << 1;
        latMax = mid;
      }
    }
    isEven = !isEven;
    bit += 1;
    if (bit === 5) {
      hash += GEOHASH_BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

/**
 * Extracts coarse, privacy-safe OS, browser, and device model hints from a User-Agent string.
 */
export function parseClientDeviceHints(userAgent = '') {
  const s = String(userAgent || '');
  let os = '';
  let browser = '';
  let modelHint = '';

  const iosMatch = s.match(/(?:iPhone|iPad|iPod)[^)]*OS\s+(\d+)[_.](\d+)/i);
  const androidMatch = s.match(/Android\s+(\d+(?:\.\d+)?)/i);
  if (iosMatch) {
    os = /iPad/i.test(s) ? `iPadOS ${iosMatch[1]}` : `iOS ${iosMatch[1]}`;
    modelHint = /iPad/i.test(s) ? 'iPad' : 'iPhone';
  } else if (androidMatch) {
    os = `Android ${androidMatch[1]}`;
    const modelM = s.match(/Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build\/|[;)])/i);
    if (modelM && modelM[1]) {
      const candidate = modelM[1].trim();
      if (candidate && candidate.toLowerCase() !== 'k' && candidate.length <= 42) {
        modelHint = candidate;
      }
    }
  } else if (/Mobile/i.test(s)) {
    os = 'Mobile';
  }

  if (/SamsungBrowser/i.test(s)) browser = 'Samsung Internet';
  else if (/CriOS|Chrome/i.test(s) && !/Edg/i.test(s)) browser = 'Chrome';
  else if (/FxiOS|Firefox/i.test(s)) browser = 'Firefox';
  else if (/EdgA|EdgiOS|Edg/i.test(s)) browser = 'Edge';
  else if (/Safari/i.test(s)) browser = 'Safari';

  return { os, browser, modelHint };
}

/**
 * Collects a privacy-safe hardware, camera FOV, and sensor capability profile for AR calibration
 * contributions and post-lock drift telemetry.
 */
export function collectCalibrationDeviceProfile({
  videoEl = null,
  sensorQuality = null,
  webxrSupported = false,
  webxrActive = false,
  webxrDeclined = false,
  cameraPitchDeg = null,
  cameraRollDeg = null,
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 390,
  viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 844,
  windowObj = typeof window !== 'undefined' ? window : null
} = {}) {
  const hints = parseClientDeviceHints(userAgent);
  const videoTrack =
    videoEl?.srcObject && typeof videoEl.srcObject.getVideoTracks === 'function'
      ? videoEl.srcObject.getVideoTracks()[0] || null
      : null;
  const trackSettings =
    videoTrack && typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() || {} : {};
  const videoWidth = Number(trackSettings.width || videoEl?.videoWidth || 0) || null;
  const videoHeight = Number(trackSettings.height || videoEl?.videoHeight || 0) || null;
  const cameraFacingMode = String(trackSettings.facingMode || '').trim().slice(0, 24);
  const cameraFovDeg = estimateCameraVerticalFovDeg({
    videoTrack,
    videoWidth: videoWidth || 0,
    videoHeight: videoHeight || 0,
    viewportWidth,
    viewportHeight
  });

  const sq = sensorQuality && typeof sensorQuality === 'object' ? sensorQuality : {};
  const relativeOrientation = Boolean(
    sq.relativeSensorActive ||
      sq.relSource === 'relative-sensor' ||
      sq.relSource === 'relative-euler' ||
      (windowObj && typeof windowObj.RelativeOrientationSensor === 'function')
  );
  const absoluteOrientation = Boolean(
    sq.source === 'absolute-sensor' ||
      sq.source === 'deviceorientationabsolute' ||
      (windowObj && typeof windowObj.AbsoluteOrientationSensor === 'function')
  );
  const webkitCompass = Boolean(
    sq.source === 'ios-compass-fused' ||
      /iPhone|iPad|iPod/i.test(String(userAgent || ''))
  );
  const deviceMotion = Boolean(
    windowObj && 'DeviceMotionEvent' in windowObj
  );

  const sensorTag = webxrActive
    ? 'WebXR'
    : webxrSupported
      ? 'WebXR-Capable'
      : relativeOrientation
        ? 'RelOrient'
        : webkitCompass
          ? 'WebKitCompass'
          : 'Gyro';

  const summaryParts = [
    hints.os || 'Mobile',
    hints.browser || '',
    hints.modelHint || '',
    Number.isFinite(Number(cameraFovDeg)) ? `FOV ${Math.round(cameraFovDeg)}°` : '',
    sensorTag
  ].filter(Boolean);

  return {
    isMobile: true,
    os: hints.os,
    browser: hints.browser,
    modelHint: hints.modelHint,
    cameraFovDeg,
    ...(videoWidth ? { cameraWidth: Math.round(videoWidth) } : {}),
    ...(videoHeight ? { cameraHeight: Math.round(videoHeight) } : {}),
    ...(cameraFacingMode ? { cameraFacingMode } : {}),
    ...(Number.isFinite(Number(cameraPitchDeg)) ? { cameraPitchDeg: Number(cameraPitchDeg) } : {}),
    ...(Number.isFinite(Number(cameraRollDeg)) ? { cameraRollDeg: Number(cameraRollDeg) } : {}),
    sensorQuality: String(sq.confidenceLabel || (sq.magneticInterference ? 'Interference' : '')).slice(0, 24),
    sensors: {
      webxrSupported: Boolean(webxrSupported),
      webxrActive: Boolean(webxrActive),
      webxrDeclined: Boolean(webxrDeclined),
      relativeOrientation,
      absoluteOrientation,
      webkitCompass,
      deviceMotion
    },
    deviceSummary: summaryParts.join(' · ').slice(0, 140)
  };
}

const GUEST_CAL_SESSION_STORAGE_KEY = 'sprayland_guest_cal_sid_v1';

/**
 * Returns an ephemeral per-tab guest session identifier (stored only in sessionStorage,
 * zero PII) so signed-out mobile sessions can rate-limit pre-mint room geometry & drift
 * contributions cleanly.
 */
export function getOrCreateGuestCalibrationSessionId() {
  if (typeof window === 'undefined') return '';
  try {
    let existing = window.sessionStorage?.getItem(GUEST_CAL_SESSION_STORAGE_KEY) || '';
    if (!existing) {
      existing =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '').slice(0, 20)
          : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage?.setItem(GUEST_CAL_SESSION_STORAGE_KEY, existing);
    }
    return existing;
  } catch {
    return '';
  }
}

export const DRIFT_RELOCK_YAW_DEG_PER_MIN_THRESHOLD = 6.0;
export const DRIFT_RELOCK_MAX_YAW_STEP_DEG_THRESHOLD = 10.0;
export const DRIFT_RELOCK_LOSS_COUNT_THRESHOLD = 2;
export const DRIFT_RELOCK_RELOC_COUNT_THRESHOLD = 3;
export const DRIFT_RELOCK_SNOOZE_MS = 120_000;

/**
 * Evaluates whether a subtle 1-tap "Re-lock Room" pill should appear for the mobile AR user
 * based on live post-lock drift & relocalization stability. Suppresses during calibration,
 * active WebXR 6-DoF lock, or within the 2-minute dismiss snooze window.
 */
export function evaluateDriftRelockPrompt(
  snapshot,
  {
    calibrationReady = false,
    webxrActive = false,
    dismissedAtMs = 0,
    nowMs = Date.now()
  } = {}
) {
  if (!calibrationReady || webxrActive || !snapshot) {
    return { shouldPrompt: false, reason: '', label: '' };
  }
  if (dismissedAtMs > 0 && nowMs - dismissedAtMs < DRIFT_RELOCK_SNOOZE_MS) {
    return { shouldPrompt: false, reason: '', label: '' };
  }

  const lossCount = Number(snapshot.trackingLossCount || 0);
  const relocCount = Number(snapshot.relocalizationCount || 0);
  const yawDrift = Number(snapshot.yawDriftDegPerMin || 0);
  const maxStep = Number(snapshot.maxYawStepDeg || 0);
  const elapsedSec = Number(snapshot.elapsedSec || 0);

  if (lossCount >= DRIFT_RELOCK_LOSS_COUNT_THRESHOLD) {
    return {
      shouldPrompt: true,
      reason: 'tracking_drops',
      label: 'Room lock slipped',
      yawDriftDegPerMin: yawDrift,
      trackingLossCount: lossCount,
      relocalizationCount: relocCount
    };
  }
  if (relocCount >= DRIFT_RELOCK_RELOC_COUNT_THRESHOLD) {
    return {
      shouldPrompt: true,
      reason: 'repeated_relocs',
      label: 'Room view shifted',
      yawDriftDegPerMin: yawDrift,
      trackingLossCount: lossCount,
      relocalizationCount: relocCount
    };
  }
  if (
    elapsedSec >= 15 &&
    (yawDrift >= DRIFT_RELOCK_YAW_DEG_PER_MIN_THRESHOLD ||
      maxStep >= DRIFT_RELOCK_MAX_YAW_STEP_DEG_THRESHOLD)
  ) {
    return {
      shouldPrompt: true,
      reason: 'yaw_drift',
      label: 'Tracking drifted slightly',
      yawDriftDegPerMin: yawDrift,
      trackingLossCount: lossCount,
      relocalizationCount: relocCount
    };
  }
  return { shouldPrompt: false, reason: '', label: '' };
}

/**
 * Tracks post-lock AR tracking drift & relocalization stability inside a room/parcel without
 * mistaking intentional user head turns for drift. Measures ORB yaw-correction deltas,
 * residual pose errors, reprojection error, magnetic interference edges, and tracking loss/reloc
 * state transitions.
 */
export function createCalibrationDriftTracker() {
  const state = {
    locationKey: '',
    startedAtMs: 0,
    lastSampleAtMs: 0,
    lastOrbYawDeg: null,
    totalDriftDeg: 0,
    maxYawStepDeg: 0,
    maxOrbCorrectionDeg: 0,
    reprojSum: 0,
    reprojCount: 0,
    relocalizationCount: 0,
    trackingLossCount: 0,
    interferenceEventsCount: 0,
    wasInterference: false,
    stableMs: 0,
    calibrationState: 'calibrated',
    cameraPitchDeg: null,
    cameraRollDeg: null,
    trackingSource: '',
    sampleCount: 0
  };

  function reset(locationKey = '', nowMs = Date.now()) {
    state.locationKey = String(locationKey || '');
    state.startedAtMs = nowMs;
    state.lastSampleAtMs = nowMs;
    state.lastOrbYawDeg = null;
    state.totalDriftDeg = 0;
    state.maxYawStepDeg = 0;
    state.maxOrbCorrectionDeg = 0;
    state.reprojSum = 0;
    state.reprojCount = 0;
    state.relocalizationCount = 0;
    state.trackingLossCount = 0;
    state.interferenceEventsCount = 0;
    state.wasInterference = false;
    state.stableMs = 0;
    state.cameraPitchDeg = null;
    state.cameraRollDeg = null;
    state.trackingSource = '';
    state.sampleCount = 0;
  }

  function recordStateTransition(nextCalibrationState = '', nowMs = Date.now()) {
    const clean = String(nextCalibrationState || '').trim().toLowerCase();
    if (!clean || clean === state.calibrationState) return;
    if (state.startedAtMs > 0 && state.lastSampleAtMs > 0) {
      const dt = Math.max(0, Math.min(10000, nowMs - state.lastSampleAtMs));
      if (state.calibrationState === 'calibrated') {
        state.stableMs += dt;
      }
      state.lastSampleAtMs = nowMs;
    }
    if (clean === 'relocalizing') {
      state.relocalizationCount += 1;
    } else if (clean === 'lost') {
      state.trackingLossCount += 1;
    }
    state.calibrationState = clean;
  }

  function recordSample({
    locationKey = '',
    nowMs = Date.now(),
    orbYawCorrectionRad = 0,
    rawOrbResidualDeg = null,
    reprojErrPx = null,
    magneticInterference = false,
    cameraPitchDeg = null,
    cameraRollDeg = null,
    trackingSource = ''
  } = {}) {
    const cleanLoc = String(locationKey || '').trim();
    if (!cleanLoc) return;
    if (state.locationKey !== cleanLoc || state.startedAtMs <= 0) {
      reset(cleanLoc, nowMs);
    }

    const dt = Math.max(0, Math.min(10000, nowMs - state.lastSampleAtMs));
    if (state.calibrationState === 'calibrated') {
      state.stableMs += dt;
    }
    state.lastSampleAtMs = nowMs;
    state.sampleCount += 1;

    const orbYawDeg = Number.isFinite(Number(orbYawCorrectionRad))
      ? (Number(orbYawCorrectionRad) * 180) / Math.PI
      : 0;
    const absOrbCorr = Math.abs(orbYawDeg);
    if (absOrbCorr > state.maxOrbCorrectionDeg) {
      state.maxOrbCorrectionDeg = absOrbCorr;
    }

    if (state.lastOrbYawDeg !== null) {
      const stepDeg = Math.abs(orbYawDeg - state.lastOrbYawDeg);
      if (stepDeg > 0.05) {
        state.totalDriftDeg += stepDeg;
        if (stepDeg > state.maxYawStepDeg) state.maxYawStepDeg = stepDeg;
      }
    }
    state.lastOrbYawDeg = orbYawDeg;

    if (rawOrbResidualDeg !== null && rawOrbResidualDeg !== undefined && Number.isFinite(Number(rawOrbResidualDeg))) {
      const absRes = Math.abs(Number(rawOrbResidualDeg));
      if (absRes > state.maxYawStepDeg) state.maxYawStepDeg = absRes;
    }

    if (reprojErrPx !== null && reprojErrPx !== undefined && Number.isFinite(Number(reprojErrPx)) && Number(reprojErrPx) > 0) {
      state.reprojSum += Number(reprojErrPx);
      state.reprojCount += 1;
    }

    const isInterf = Boolean(magneticInterference);
    if (isInterf && !state.wasInterference) {
      state.interferenceEventsCount += 1;
    }
    state.wasInterference = isInterf;

    if (Number.isFinite(Number(cameraPitchDeg))) {
      state.cameraPitchDeg = Number(Number(cameraPitchDeg).toFixed(1));
    }
    if (Number.isFinite(Number(cameraRollDeg))) {
      state.cameraRollDeg = Number(Number(cameraRollDeg).toFixed(1));
    }
    if (trackingSource) {
      state.trackingSource = String(trackingSource).slice(0, 40);
    }
  }

  function buildReport({ nowMs = Date.now(), minElapsedSec = 30 } = {}) {
    if (!state.locationKey || state.startedAtMs <= 0 || state.sampleCount <= 0) return null;
    const elapsedSec = Math.max(0, (nowMs - state.startedAtMs) / 1000);
    if (elapsedSec < minElapsedSec) return null;
    const dtTail = Math.max(0, Math.min(10000, nowMs - state.lastSampleAtMs));
    const totalStableSec = Math.min(
      elapsedSec,
      (state.stableMs + (state.calibrationState === 'calibrated' ? dtTail : 0)) / 1000
    );
    const yawDriftDegPerMin = Math.min(
      180,
      Number(((state.totalDriftDeg / Math.max(elapsedSec, 1)) * 60).toFixed(2))
    );
    const avgReprojErrPx =
      state.reprojCount > 0 ? Number((state.reprojSum / state.reprojCount).toFixed(2)) : null;

    return {
      locationKey: state.locationKey,
      elapsedSec: Number(elapsedSec.toFixed(1)),
      stableSec: Number(totalStableSec.toFixed(1)),
      yawDriftDegPerMin,
      maxYawStepDeg: Number(Math.min(180, state.maxYawStepDeg).toFixed(2)),
      orbCorrectionDeg: Number(Math.min(180, state.maxOrbCorrectionDeg).toFixed(2)),
      avgReprojErrPx,
      relocalizationCount: state.relocalizationCount,
      trackingLossCount: state.trackingLossCount,
      interferenceEventsCount: state.interferenceEventsCount,
      cameraPitchDeg: state.cameraPitchDeg,
      cameraRollDeg: state.cameraRollDeg,
      trackingSource: state.trackingSource
    };
  }

  function getLiveSnapshot(nowMs = Date.now()) {
    if (!state.locationKey || state.startedAtMs <= 0) return null;
    const elapsedSec = Math.max(0, (nowMs - state.startedAtMs) / 1000);
    const yawDriftDegPerMin =
      elapsedSec >= 5
        ? Math.min(180, Number(((state.totalDriftDeg / Math.max(elapsedSec, 1)) * 60).toFixed(2)))
        : 0;
    return {
      locationKey: state.locationKey,
      elapsedSec: Number(elapsedSec.toFixed(1)),
      yawDriftDegPerMin,
      maxYawStepDeg: Number(Math.min(180, state.maxYawStepDeg).toFixed(2)),
      orbCorrectionDeg: Number(Math.min(180, state.maxOrbCorrectionDeg).toFixed(2)),
      relocalizationCount: state.relocalizationCount,
      trackingLossCount: state.trackingLossCount,
      interferenceEventsCount: state.interferenceEventsCount
    };
  }

  return {
    reset,
    recordStateTransition,
    recordSample,
    buildReport,
    getLiveSnapshot,
    getLocationKey: () => state.locationKey
  };
}
