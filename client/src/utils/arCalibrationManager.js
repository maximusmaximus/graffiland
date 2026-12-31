import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { formatDistance, resolveUnitSystem } from './measurementUnits.js';

export const CALIBRATION_MIN_SECTORS = 7;
export const CALIBRATION_WEBXR_MIN_SECTORS = 4;
export const CALIBRATION_FALLBACK_SECTORS = 9;
export const CALIBRATION_YAW_HALF_DEG = 32;
export const CALIBRATION_PITCH_HALF_DEG = 14;
export const CALIBRATION_MIN_ORB_KEYFRAMES = 2;
export const CALIBRATION_MIN_CAMERA_FRAMES = 4;
export const CALIBRATION_QUICK_LOCK_MIN_SECTORS = 1;
export const CALIBRATION_QUICK_LOCK_MIN_FRAMES = 5;
export const CALIBRATION_QUICK_LOCK_MIN_ORB_FEATURES = 18;
export const CALIBRATION_QUICK_LOCK_MIN_CONTRAST = 10;
export const CALIBRATION_QUICK_LOCK_MAX_GPS_ACC_M = 20;
export const CALIBRATION_QUICK_LOCK_HOLD_MS = 2000;
export const CALIBRATION_SHARED_SPACE_HOLD_MS = 1100;
export const CALIBRATION_SHARED_SPACE_MAX_GPS_ACC_M = 55;
export const CALIBRATION_SHARED_SPACE_MIN_STRUCTURAL_SCORE = 0.56;
export const CALIBRATION_RELOCK_GRACE_MS = 2400;
export const CALIBRATION_RELOCATE_MIN_METERS = 15;
export const CALIBRATION_RELOCATE_MAX_METERS = 35;
export const CALIBRATION_SINGLE_HIGH_ACC_RELOCATE_METERS = 28;
export const CALIBRATION_RELOCATE_CONFIRMED_FIXES = 2;
export const CALIBRATION_CAMERA_LOST_MS = 2500;
export const CALIBRATION_OCCLUDED_LOST_MS = 2800;
export const CALIBRATION_SENSOR_STALL_MS = 3200;
export const CALIBRATION_MAG_INTERFERENCE_MS = 4500;
export const CALIBRATION_ORB_FALLBACK_WAIT_MS = 4500;
export const CALIBRATION_ORB_RELOCK_MIN_INLIERS = 6;
export const CALIBRATION_ORB_RELOCK_MAX_REPROJ_PX = 12;
export const CALIBRATION_DARK_LUMA_HARD = 18;
export const CALIBRATION_DARK_LUMA_SOFT = 28;
export const CALIBRATION_DARK_CONTRAST_MAX = 4.2;
export const CALIBRATION_MIN_DARK_FRAMES = 4;
export const CALIBRATION_TOO_DARK_TRIGGER_MS = 2400;
export const CALIBRATION_BRIGHT_RECOVER_MS = 1400;
export const CALIBRATION_STUCK_HINT_MS = 7000;
export const CALIBRATION_STUCK_TRIGGER_MS = 14000;
export const CALIBRATION_STUCK_DENIED_TRIGGER_MS = 9000;

function finiteNum(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Maps a scan-relative yaw angle (`relYawDeg` relative to initial `anchorYawDeg`)
 * into one of three horizontal ORB keyframe buckets so multi-angle visual anchors
 * capture reliably regardless of which compass direction (N/E/S/W) the user faces.
 */
export function resolveRelativeOrbBucket(relYawDeg = 0) {
  const rel = finiteNum(relYawDeg) ?? 0;
  if (rel <= -9) return 'left';
  if (rel >= 9) return 'right';
  return 'center';
}

/**
 * Computes an accuracy-aware physical relocation threshold (meters) so indoor/urban
 * multipath GPS jitter never causes false calibration drops.
 */
export function computeRelocationThresholdMeters(accA = 10, accB = 10) {
  const a = Math.max(3, finiteNum(accA) ?? 10);
  const b = Math.max(3, finiteNum(accB) ?? 10);
  const worst = Math.max(a, b);
  return Math.max(
    CALIBRATION_RELOCATE_MIN_METERS,
    Math.min(CALIBRATION_RELOCATE_MAX_METERS, Math.round(worst * 2.0 * 10) / 10)
  );
}

/**
 * Evaluates whether a local session ORB match is strong enough to silently relock
 * tracking without interrupting the user.
 */
export function isSessionOrbRelockMatch(orbResult) {
  if (!orbResult) return false;
  const inliers = finiteNum(orbResult.inlierCount) ?? 0;
  const reproj = finiteNum(orbResult.reprojectionErrorPx) ?? 999;
  return (
    inliers >= CALIBRATION_ORB_RELOCK_MIN_INLIERS &&
    reproj <= CALIBRATION_ORB_RELOCK_MAX_REPROJ_PX
  );
}

/**
 * Returns concise, actionable copy for the front-and-center calibration card when
 * calibration is lost.
 */
export function buildCalibrationLossDetails(code, meta = {}) {
  const distM = finiteNum(meta.distanceMeters);
  switch (code) {
    case 'relocated':
      return {
        code: 'relocated',
        movedSubstantially: true,
        canStartFresh: true,
        title: 'Location Changed',
        summary:
          distM !== null
            ? `You moved ~${formatDistance(distM, meta.unitSystem || resolveUnitSystem().unitSystem)} — look around slowly to line up this new spot.`
            : 'You moved to a new spot — look around slowly to line things up.',
        actionHint: 'Move your phone slowly around this spot to recalibrate.'
      };
    case 'camera_lost':
      return {
        code: 'camera_lost',
        movedSubstantially: false,
        canStartFresh: false,
        title: 'Camera Paused',
        summary: 'Your camera paused — tap Resume Camera to jump back in.',
        actionHint: 'Allow camera access or tap Resume Camera.'
      };
    case 'camera_occluded':
      return {
        code: 'camera_occluded',
        movedSubstantially: false,
        canStartFresh: false,
        title: 'Camera View Blocked',
        summary: 'Uncover the back camera and point it at a lit area.',
        actionHint: 'Point your back camera toward a lit surface.'
      };
    case 'sensor_stalled':
      return {
        code: 'sensor_stalled',
        movedSubstantially: false,
        canStartFresh: false,
        title: 'Tracking Paused',
        summary: 'Phone movement paused — look slowly left and right to reconnect.',
        actionHint: 'Hold your phone upright and move it smoothly left & right.'
      };
    case 'magnetic_interference':
      return {
        code: 'magnetic_interference',
        movedSubstantially: false,
        canStartFresh: false,
        title: 'Compass Interference',
        summary: 'Nearby metal is affecting your compass — wave your phone in a figure-8.',
        actionHint: 'Step slightly away from metal and wave your phone in a figure-8.'
      };
    case 'webxr_lost':
      return {
        code: 'webxr_lost',
        movedSubstantially: false,
        canStartFresh: false,
        title: 'Tracking Reset',
        summary: 'Your view reset — do a quick look around to line things back up.',
        actionHint: 'Look slowly around the area to finish lining up.'
      };
    default:
      return {
        code: String(code || 'manual'),
        movedSubstantially: false,
        canStartFresh: false,
        title: 'Line Up Your Space',
        summary: 'Move your phone slowly around you to line up your view.',
        actionHint: 'Look left, right, and slightly up or down.'
      };
  }
}

/**
 * Evaluates whether the live camera scene is too dark (or covered) for reliable AR calibration
 * and item positioning. Uses full-frame `meanLuminance` when available, falling back to
 * `horizonLuminance` for compatibility.
 */
export function isCameraSceneTooDark({
  cameraReady = false,
  cameraFrames = 0,
  meanLuminance = null,
  horizonLuminance = 128,
  sceneContrast = 0,
  webxrActive = false
} = {}) {
  const frames = Math.max(0, finiteNum(cameraFrames) ?? 0);
  // In WebXR immersive-ar, ARCore owns the hardware rear camera exclusively (<video> frames = 0).
  if (webxrActive && frames < 2) {
    return {
      tooDark: false,
      lensOccluded: false,
      effectiveLuminance: 128
    };
  }
  const contrast = Math.max(0, finiteNum(sceneContrast) ?? 0);
  const effectiveLuminance = Math.max(
    0,
    finiteNum(meanLuminance) ?? finiteNum(horizonLuminance) ?? 128
  );
  const lensOccluded = Boolean(
    cameraReady && frames >= 2 && contrast < 0.45 && effectiveLuminance < 10
  );
  const tooDark = Boolean(
    cameraReady &&
      frames >= 2 &&
      (lensOccluded ||
        effectiveLuminance < CALIBRATION_DARK_LUMA_HARD ||
        (effectiveLuminance < CALIBRATION_DARK_LUMA_SOFT &&
          contrast < CALIBRATION_DARK_CONTRAST_MAX))
  );
  return {
    tooDark,
    lensOccluded,
    effectiveLuminance
  };
}

/**
 * Evaluates Balanced Smart Calibration readiness (Visual + Motion lock to unlock
 * drawing; GPS refines asynchronously and is enforced at Publish time).
 *
 * Works consistently across iOS Safari, Android Chrome, Samsung Internet, Firefox Mobile,
 * and WebXR-capable Android devices.
 */
export function evaluateCalibrationReadiness({
  cameraReady = false,
  cameraFrames = 0,
  sceneContrast = 0,
  horizonLuminance = 128,
  meanLuminance = null,
  needsGyroTap = false,
  motionPermission = 'unknown',
  orientationInitialized = false,
  gyroSamples = 0,
  gyroFallbackActive = false,
  webxrActive = false,
  scannedCount = 0,
  orbKeyframes = 0,
  orbFeatures = 0,
  orbWorkerSupported = true,
  elapsedScanningMs = 0,
  gpsAccuracyM = null,
  hasLocation = false,
  magneticInterference = false,
  sweepHint = 'Pan phone slowly around your space',
  hasSharedCalibrationPrior = false,
  sharedStructuralScore = 0,
  sharedOrbInliers = 0
} = {}) {
  const frames = Math.max(0, finiteNum(cameraFrames) ?? 0);
  const contrast = Math.max(0, finiteNum(sceneContrast) ?? 0);
  const sectors = Math.max(0, finiteNum(scannedCount) ?? 0);
  const orbCount = Math.max(0, finiteNum(orbKeyframes) ?? 0);
  const orbFeatCount = Math.max(0, finiteNum(orbFeatures) ?? 0);
  const elapsedMs = Math.max(0, finiteNum(elapsedScanningMs) ?? 0);
  const gpsAcc = finiteNum(gpsAccuracyM);

  const effectiveCameraReady = Boolean(cameraReady || webxrActive);
  const lightCheck = isCameraSceneTooDark({
    cameraReady: effectiveCameraReady,
    cameraFrames: frames,
    meanLuminance,
    horizonLuminance,
    sceneContrast,
    webxrActive
  });
  const lensOccluded = lightCheck.lensOccluded;
  const cameraTooDark = lightCheck.tooDark;
  const cameraOk = Boolean(
    webxrActive ||
      (cameraReady && frames >= CALIBRATION_MIN_CAMERA_FRAMES && !lensOccluded && !cameraTooDark)
  );

  const motionDenied = motionPermission === 'denied';
  // On iOS/permission-gated browsers, granting Motion access is mandatory. On devices with sensors,
  // wait for first reading. On sensorless desktops/tablets (gyroFallbackActive after probe, never when denied),
  // allow sweep once sectors advance via touch drag.
  const motionOk = Boolean(
    !needsGyroTap &&
      !motionDenied &&
      (webxrActive ||
        orientationInitialized ||
        gyroSamples > 0 ||
        (gyroFallbackActive && sectors >= 2))
  );

  const sweepTarget = webxrActive ? CALIBRATION_WEBXR_MIN_SECTORS : CALIBRATION_MIN_SECTORS;
  const orbTarget = webxrActive ? 1 : CALIBRATION_MIN_ORB_KEYFRAMES;

  // Prevent soft-locks on completely blank walls or environments without Web Workers (e.g. legacy WebViews/jsdom).
  // In WebXR immersive-ar, ARCore 6-DoF SLAM natively tracks visual-inertial landmarks on the hardware camera.
  const orbFallbackEligible = Boolean(
    !orbWorkerSupported || elapsedMs >= CALIBRATION_ORB_FALLBACK_WAIT_MS
  );
  const orbOk = Boolean(
    webxrActive ||
      orbCount >= orbTarget ||
      (orbFallbackEligible &&
        sectors >= CALIBRATION_FALLBACK_SECTORS &&
        frames >= CALIBRATION_MIN_CAMERA_FRAMES)
  );
  const sweepOk = sectors >= sweepTarget;

  // Stationary Quick-Lock boost: when the user holds steady on a well-lit, textured scene
  // with strong visual landmarks + reliable GPS and clean compass/motion, unlock smoothly
  // without forcing them to tilt through 7 full sectors.
  const quickLockSignalsStrong = Boolean(
    !webxrActive &&
      cameraReady &&
      !lensOccluded &&
      !cameraTooDark &&
      motionOk &&
      !magneticInterference &&
      hasLocation &&
      gpsAcc !== null &&
      gpsAcc <= CALIBRATION_QUICK_LOCK_MAX_GPS_ACC_M &&
      contrast >= CALIBRATION_QUICK_LOCK_MIN_CONTRAST &&
      orbCount >= 1 &&
      orbFeatCount >= CALIBRATION_QUICK_LOCK_MIN_ORB_FEATURES &&
      sectors >= CALIBRATION_QUICK_LOCK_MIN_SECTORS
  );
  const quickLockEligible = Boolean(
    quickLockSignalsStrong &&
      cameraOk &&
      frames >= CALIBRATION_QUICK_LOCK_MIN_FRAMES &&
      elapsedMs >= CALIBRATION_QUICK_LOCK_HOLD_MS
  );

  // Shared-Space Collaborative Lock: when prior visitors in this exact room/space have
  // already calibrated reusable room corners, floor angles, or ORB landmarks, allow a faster
  // lock even under coarse indoor GPS (<= 55m) once the live frame matches that room geometry.
  const sharedMatchStrong = Boolean(
    hasSharedCalibrationPrior &&
      (Number(sharedOrbInliers || 0) >= 5 ||
        Number(sharedStructuralScore || 0) >= CALIBRATION_SHARED_SPACE_MIN_STRUCTURAL_SCORE)
  );
  const sharedSpaceLockEligible = Boolean(
    !webxrActive &&
      sharedMatchStrong &&
      cameraOk &&
      motionOk &&
      frames >= CALIBRATION_MIN_CAMERA_FRAMES &&
      elapsedMs >= CALIBRATION_SHARED_SPACE_HOLD_MS &&
      (gpsAcc === null || gpsAcc <= CALIBRATION_SHARED_SPACE_MAX_GPS_ACC_M)
  );

  const standardSufficient = Boolean(cameraOk && motionOk && sweepOk && orbOk);
  const sufficient = Boolean(standardSufficient || quickLockEligible || sharedSpaceLockEligible);
  const sharedSpaceLocked = Boolean(sharedSpaceLockEligible && !standardSufficient && !quickLockEligible);
  const quickLocked = Boolean((quickLockEligible || sharedSpaceLockEligible) && !standardSufficient);
  const quickLockBuilding = Boolean(
    !sufficient && (quickLockSignalsStrong || (sharedMatchStrong && cameraReady && motionOk)) && frames >= 2
  );

  // Weighted progress bar (0..100%) so the user always sees smooth forward feedback
  const camWeight = effectiveCameraReady ? (lensOccluded || cameraTooDark ? 0.05 : 0.15) : 0;
  const motionWeight = motionOk ? 0.15 : 0;
  const sweepFrac = Math.min(1, sectors / Math.max(1, sweepTarget));
  const orbFrac = orbOk ? 1 : Math.min(1, orbCount / Math.max(1, orbTarget));
  const rawPct = Math.round(
    (camWeight + motionWeight + sweepFrac * 0.52 + orbFrac * 0.18) * 100
  );
  let progressPct = sufficient ? 100 : Math.max(0, Math.min(99, rawPct));
  if (quickLockBuilding) {
    const timeFrac = Math.min(1, elapsedMs / Math.max(1, CALIBRATION_QUICK_LOCK_HOLD_MS));
    const frameFrac = Math.min(1, frames / Math.max(1, CALIBRATION_QUICK_LOCK_MIN_FRAMES));
    const holdFrac = Math.min(timeFrac, frameFrac);
    const quickPct = Math.round(35 + holdFrac * 61);
    progressPct = Math.max(progressPct, Math.min(96, quickPct));
  }

  let blockingStep = 'ready';
  let headline = 'Ready to Spray!';
  let subHint = sharedSpaceLocked
    ? 'Room corners & shared calibration matched — start drawing in 3D!'
    : quickLocked
      ? 'Strong view locked in — start drawing in 3D!'
      : 'Your space is lined up — start drawing in 3D!';

  if (!effectiveCameraReady) {
    blockingStep = 'camera';
    headline = 'Camera Needed';
    subHint = 'Allow camera access so we can line up your surroundings.';
  } else if (lensOccluded || cameraTooDark) {
    blockingStep = 'occluded';
    headline = 'Night View Detected';
    subHint =
      'Too dark to calibrate new land — place objects on existing lands now, or retry when well lit in daytime.';
  } else if (motionDenied) {
    blockingStep = 'motion';
    headline = 'Motion Access Blocked';
    subHint =
      'Enable Motion Sensors in your browser site settings, then tap Retry Motion — or skip to the 3D Map.';
  } else if (needsGyroTap) {
    blockingStep = 'motion';
    headline = 'Allow Motion Access';
    subHint = 'Tap Allow Motion Access above so your phone can follow how you aim.';
  } else if (!motionOk && gyroFallbackActive) {
    blockingStep = 'motion';
    headline = 'Swipe Screen to Scan';
    subHint =
      'No motion sensor detected — drag left, right, and up/down on the camera view to finish setup.';
  } else if (!motionOk) {
    blockingStep = 'motion';
    headline = 'Waking Up Tracking…';
    subHint = 'Hold your phone upright and gently tilt it side to side.';
  } else if (!sufficient && !sweepOk) {
    blockingStep = 'sweep';
    headline = 'Gentle Tilt to Set Up';
    const cleanSweepHint =
      sweepHint && !/allow camera access/i.test(String(sweepHint))
        ? sweepHint
        : 'Gently tilt your phone in a small circle to fill the logo.';
    subHint = cleanSweepHint;
  } else if (!sufficient && !orbOk) {
    blockingStep = 'orb';
    headline = 'Almost Ready';
    subHint = 'Hold steady and aim at something with detail (like a wall, sign, or floor).';
  }

  return {
    sufficient,
    quickLocked,
    sharedSpaceLocked,
    quickLockBuilding,
    progressPct,
    blockingStep,
    headline,
    subHint,
    sweepTarget,
    orbTarget,
    lensOccluded,
    cameraTooDark,
    effectiveLuminance: lightCheck.effectiveLuminance,
    checks: {
      camera: cameraOk,
      motion: motionOk,
      sweep: sweepOk,
      orb: orbOk,
      quickLock: quickLockEligible,
      sharedSpaceLock: sharedSpaceLockEligible,
      gps: Boolean(hasLocation),
      gpsAccuracyM: gpsAcc,
      magneticInterference: Boolean(magneticInterference)
    }
  };
}

function calibrationStepRank(step) {
  switch (step) {
    case 'camera':
      return 0;
    case 'occluded':
      return 1;
    case 'motion':
      return 2;
    case 'sweep':
      return 3;
    case 'orb':
      return 4;
    case 'ready':
      return 5;
    default:
      return 0;
  }
}

export function createCalibrationProgressMonitorState() {
  return {
    darkSinceMs: 0,
    brightSinceMs: 0,
    stuckSinceMs: 0,
    lastProgressPct: -1,
    lastScannedCount: -1,
    lastOrbKeyframes: -1,
    lastBlockingStep: '',
    tooDarkTriggered: false,
    stuckTriggered: false
  };
}

/**
 * Monitors active AR calibration for two real-world blockers:
 * 1) Sustained too-dark camera view -> dismisses the mapping view and alerts the user
 *    that full AR placement items require brighter lighting (clicking off routes to Nearby Lands).
 * 2) Calibration stalled/stuck at any point without forward progress -> redirects the user
 *    to the Nearby Objects view so they are never trapped on the calibration card.
 */
export function stepCalibrationProgressMonitor(
  monitorState,
  {
    nowMs = Date.now(),
    isCalibrating = true,
    isPaused = false,
    cameraReady = false,
    cameraFrames = 0,
    cameraTooDark = false,
    lensOccluded = false,
    blockingStep = 'camera',
    progressPct = 0,
    scannedCount = 0,
    orbKeyframes = 0,
    cameraPermission = 'prompt',
    motionPermission = 'prompt',
    dismissedReason = ''
  } = {}
) {
  const st = monitorState || createCalibrationProgressMonitorState();

  if (!isCalibrating) {
    st.darkSinceMs = 0;
    st.brightSinceMs = 0;
    st.stuckSinceMs = 0;
    st.tooDarkTriggered = false;
    st.stuckTriggered = false;
    return {
      action: 'none',
      darkElapsedMs: 0,
      stuckElapsedMs: 0,
      showStuckHint: false,
      brightRecovered: false
    };
  }

  // When an overlay, walkthrough, map, or tab hide pauses calibration, never accumulate stall time
  if (isPaused) {
    st.darkSinceMs = 0;
    st.brightSinceMs = 0;
    st.stuckSinceMs = 0;
    return {
      action: 'none',
      darkElapsedMs: 0,
      stuckElapsedMs: 0,
      showStuckHint: false,
      brightRecovered: false
    };
  }

  const frames = Math.max(0, finiteNum(cameraFrames) ?? 0);
  const pct = Math.max(0, finiteNum(progressPct) ?? 0);
  const sectors = Math.max(0, finiteNum(scannedCount) ?? 0);
  const orbs = Math.max(0, finiteNum(orbKeyframes) ?? 0);
  const isDarkNow = Boolean(
    cameraReady && frames >= CALIBRATION_MIN_DARK_FRAMES && (cameraTooDark || lensOccluded)
  );

  // If calibration was previously dismissed due to darkness, watch for well-lit recovery
  if (dismissedReason === 'too_dark') {
    st.stuckSinceMs = 0;
    if (cameraReady && frames >= 2 && !cameraTooDark && !lensOccluded) {
      if (!st.brightSinceMs) st.brightSinceMs = nowMs;
      if (nowMs - st.brightSinceMs >= CALIBRATION_BRIGHT_RECOVER_MS) {
        st.brightSinceMs = 0;
        st.darkSinceMs = 0;
        st.tooDarkTriggered = false;
        st.stuckTriggered = false;
        return {
          action: 'bright_recovered',
          darkElapsedMs: 0,
          stuckElapsedMs: 0,
          showStuckHint: false,
          brightRecovered: true
        };
      }
    } else {
      st.brightSinceMs = 0;
    }
    return {
      action: 'none',
      darkElapsedMs: 0,
      stuckElapsedMs: 0,
      showStuckHint: false,
      brightRecovered: false
    };
  }

  if (dismissedReason === 'stuck') {
    st.darkSinceMs = 0;
    st.stuckSinceMs = 0;
    return {
      action: 'none',
      darkElapsedMs: 0,
      stuckElapsedMs: 0,
      showStuckHint: false,
      brightRecovered: false
    };
  }

  // 1) Sustained too-dark camera detection during calibration
  if (isDarkNow) {
    st.brightSinceMs = 0;
    if (!st.darkSinceMs) st.darkSinceMs = nowMs;
    const darkElapsedMs = Math.max(0, nowMs - st.darkSinceMs);
    if (!st.tooDarkTriggered && darkElapsedMs >= CALIBRATION_TOO_DARK_TRIGGER_MS) {
      st.tooDarkTriggered = true;
      return {
        action: 'too_dark',
        darkElapsedMs,
        stuckElapsedMs: 0,
        showStuckHint: false,
        brightRecovered: false
      };
    }
    return {
      action: 'none',
      darkElapsedMs,
      stuckElapsedMs: 0,
      showStuckHint: false,
      brightRecovered: false
    };
  }
  st.darkSinceMs = 0;

  // 2) Stuck-at-point detector during active calibration
  const prevRank = calibrationStepRank(st.lastBlockingStep);
  const curRank = calibrationStepRank(blockingStep);
  const hasAdvanced =
    st.stuckSinceMs === 0 ||
    pct > st.lastProgressPct ||
    sectors > st.lastScannedCount ||
    orbs > st.lastOrbKeyframes ||
    curRank > prevRank;

  if (hasAdvanced) {
    st.lastProgressPct = Math.max(st.lastProgressPct, pct);
    st.lastScannedCount = Math.max(st.lastScannedCount, sectors);
    st.lastOrbKeyframes = Math.max(st.lastOrbKeyframes, orbs);
    st.lastBlockingStep = blockingStep;
    st.stuckSinceMs = nowMs;
    return {
      action: 'none',
      darkElapsedMs: 0,
      stuckElapsedMs: 0,
      showStuckHint: false,
      brightRecovered: false
    };
  }

  const stuckElapsedMs = Math.max(0, nowMs - st.stuckSinceMs);
  const triggerMs =
    cameraPermission === 'denied' || motionPermission === 'denied'
      ? CALIBRATION_STUCK_DENIED_TRIGGER_MS
      : CALIBRATION_STUCK_TRIGGER_MS;
  const showStuckHint = stuckElapsedMs >= CALIBRATION_STUCK_HINT_MS;

  if (!st.stuckTriggered && stuckElapsedMs >= triggerMs) {
    st.stuckTriggered = true;
    return {
      action: 'stuck',
      darkElapsedMs: 0,
      stuckElapsedMs,
      blockingStep,
      progressPct: pct,
      showStuckHint: true,
      brightRecovered: false
    };
  }

  return {
    action: 'none',
    darkElapsedMs: 0,
    stuckElapsedMs,
    showStuckHint,
    brightRecovered: false
  };
}

export function createCalibrationHealthState() {
  return {
    cameraDownSinceMs: 0,
    occludedSinceMs: 0,
    sensorStallSinceMs: 0,
    magInterferenceSinceMs: 0,
    relocatedStreak: 0,
    lastGpsFixTs: 0,
    relocalizingSinceMs: 0,
    relocalizingReason: '',
    relocalizingMeta: null
  };
}

/**
 * Continuous hysteresis monitor evaluated while `calibrationState` is `'calibrated'` or `'relocalizing'`.
 *
 * Crucially:
 * - Turning/tilting the phone in place NEVER loses calibration.
 * - Opening/closing overlays (Map, Publish, Chat, Profile) NEVER loses calibration by itself.
 * - Single GPS multipath jumps or brief <4.5s magnetic blips NEVER lose calibration.
 * - When a possible disruption occurs and session ORB keyframes exist, enters `'relocalizing'`
 *   first so off-thread visual matching can silently relock within ~2.4s before interrupting the user.
 */
export function stepCalibrationHealthMonitor(
  healthState,
  {
    nowMs = Date.now(),
    isVisible = true,
    cameraReady = true,
    cameraRecovering = false,
    sceneContrast = 12,
    horizonLuminance = 120,
    hasOrientationHardware = true,
    lastOrientationEventTs = 0,
    webxrActive = false,
    magneticInterference = false,
    gyroHeadingHoldActive = false,
    hasUnsavedDraft = false,
    anchorLocation = null,
    currentLocation = null,
    currentLocationTs = 0,
    hasSessionOrbKeyframes = false,
    orbRelockMatched = false,
    backgroundWalkCalibration = false
  } = {}
) {
  const st = healthState || createCalibrationHealthState();

  // If currently in silent relocalization window and ORB matched -> instantly heal!
  if (st.relocalizingSinceMs > 0 && orbRelockMatched) {
    st.relocalizingSinceMs = 0;
    st.relocalizingReason = '';
    st.relocalizingMeta = null;
    st.relocatedStreak = 0;
    st.magInterferenceSinceMs = 0;
    return { status: 'calibrated', silentRelocked: true, loss: null };
  }

  if (!isVisible) {
    return {
      status: st.relocalizingSinceMs > 0 ? 'relocalizing' : 'calibrated',
      silentRelocked: false,
      loss: null
    };
  }

  // 1) Camera stream dead (sustained beyond auto-recovery grace)
  if (!cameraReady && !cameraRecovering) {
    if (!st.cameraDownSinceMs) st.cameraDownSinceMs = nowMs;
    if (nowMs - st.cameraDownSinceMs >= CALIBRATION_CAMERA_LOST_MS) {
      return {
        status: 'lost',
        silentRelocked: false,
        loss: buildCalibrationLossDetails('camera_lost')
      };
    }
  } else {
    st.cameraDownSinceMs = 0;
  }

  // 2) Lens covered / pitch black for sustained period
  if (cameraReady && sceneContrast < 0.45 && horizonLuminance < 10) {
    if (!st.occludedSinceMs) st.occludedSinceMs = nowMs;
    if (nowMs - st.occludedSinceMs >= CALIBRATION_OCCLUDED_LOST_MS) {
      return {
        status: 'lost',
        silentRelocked: false,
        loss: buildCalibrationLossDetails('camera_occluded')
      };
    }
  } else {
    st.occludedSinceMs = 0;
  }

  // 3) Motion/orientation stream stalled on a gyro-capable device
  if (
    hasOrientationHardware &&
    !webxrActive &&
    lastOrientationEventTs > 0 &&
    nowMs - lastOrientationEventTs >= CALIBRATION_SENSOR_STALL_MS
  ) {
    if (!st.sensorStallSinceMs) st.sensorStallSinceMs = nowMs;
    if (nowMs - st.sensorStallSinceMs >= 600) {
      return {
        status: 'lost',
        silentRelocked: false,
        loss: buildCalibrationLossDetails('sensor_stalled')
      };
    }
  } else {
    st.sensorStallSinceMs = 0;
  }

  // 4) Sustained magnetic interference (ignore brief spikes < 4.5s)
  // When CoreMotion / relative gyro heading hold is actively keeping 3D orientation steady
  // (e.g. iOS "Holding steady · Compass interference" near metal/cars downtown) OR when the user
  // already has in-progress art on canvas, keep tracking calibrated with the non-blocking compass
  // pill instead of nuking calibration to 'lost' and hiding Draw/Done tools every 4.5 seconds!
  if (!webxrActive && magneticInterference) {
    if (gyroHeadingHoldActive || hasUnsavedDraft) {
      st.magInterferenceSinceMs = 0;
      if (st.relocalizingReason === 'magnetic_interference') {
        st.relocalizingSinceMs = 0;
        st.relocalizingReason = '';
        st.relocalizingMeta = null;
      }
      return {
        status: 'calibrated',
        silentRelocked: false,
        gyroHoldProtected: true,
        loss: null
      };
    }
    if (!st.magInterferenceSinceMs) st.magInterferenceSinceMs = nowMs;
    if (nowMs - st.magInterferenceSinceMs >= CALIBRATION_MAG_INTERFERENCE_MS) {
      if (hasSessionOrbKeyframes && !st.relocalizingSinceMs) {
        st.relocalizingSinceMs = nowMs;
        st.relocalizingReason = 'magnetic_interference';
        st.relocalizingMeta = {};
        return { status: 'relocalizing', silentRelocked: false, loss: null };
      }
      if (!st.relocalizingSinceMs || nowMs - st.relocalizingSinceMs >= CALIBRATION_RELOCK_GRACE_MS) {
        return {
          status: 'lost',
          silentRelocked: false,
          loss: buildCalibrationLossDetails('magnetic_interference')
        };
      }
    }
  } else {
    st.magInterferenceSinceMs = 0;
  }

  // 5) Confirmed physical GPS relocation (accuracy-aware + multi-fix hysteresis)
  const aLat = finiteNum(anchorLocation?.lat);
  const aLng = finiteNum(anchorLocation?.lng);
  const cLat = finiteNum(currentLocation?.lat);
  const cLng = finiteNum(currentLocation?.lng);
  if (aLat !== null && aLng !== null && cLat !== null && cLng !== null) {
    const distM = haversineMeters(aLat, aLng, cLat, cLng);
    const curAcc = finiteNum(currentLocation?.accuracy) ?? 12;
    const ancAcc = finiteNum(anchorLocation?.accuracy) ?? 12;
    const thresholdM = computeRelocationThresholdMeters(ancAcc, curAcc);

    const isFreshFix = currentLocationTs <= 0 || currentLocationTs !== st.lastGpsFixTs;
    if (isFreshFix) {
      st.lastGpsFixTs = currentLocationTs || nowMs;
      const singleHighAccMove =
        curAcc <= 10 && distM >= CALIBRATION_SINGLE_HIGH_ACC_RELOCATE_METERS;
      if (singleHighAccMove) {
        st.relocatedStreak = CALIBRATION_RELOCATE_CONFIRMED_FIXES;
      } else if (distM >= thresholdM) {
        st.relocatedStreak += 1;
      } else {
        st.relocatedStreak = 0;
      }
    }

    if (st.relocatedStreak >= CALIBRATION_RELOCATE_CONFIRMED_FIXES) {
      // While actively walking toward a land with the camera open OR carrying in-progress art
      // (so the user can walk back to their land or tap "Place Outside Instead" & finish/publish),
      // seamlessly re-anchor behind the scenes instead of blocking Done/Publish with a Calibration Reset card.
      if (backgroundWalkCalibration || hasUnsavedDraft) {
        st.relocatedStreak = 0;
        st.relocalizingSinceMs = 0;
        st.relocalizingReason = '';
        st.relocalizingMeta = null;
        return {
          status: 'calibrated',
          silentRelocked: false,
          backgroundWalkRefresh: true,
          distanceMeters: distM,
          loss: null
        };
      }
      if (hasSessionOrbKeyframes && !st.relocalizingSinceMs) {
        st.relocalizingSinceMs = nowMs;
        st.relocalizingReason = 'relocated';
        st.relocalizingMeta = { distanceMeters: distM };
        return { status: 'relocalizing', silentRelocked: false, loss: null };
      }
      if (!st.relocalizingSinceMs || nowMs - st.relocalizingSinceMs >= CALIBRATION_RELOCK_GRACE_MS) {
        return {
          status: 'lost',
          silentRelocked: false,
          loss: buildCalibrationLossDetails('relocated', { distanceMeters: distM })
        };
      }
    }
  }

  // 6) Active silent relocalization grace timer expiration
  if (st.relocalizingSinceMs > 0) {
    if (nowMs - st.relocalizingSinceMs >= CALIBRATION_RELOCK_GRACE_MS) {
      const code = st.relocalizingReason || 'relocated';
      const meta = st.relocalizingMeta || {};
      st.relocalizingSinceMs = 0;
      st.relocalizingReason = '';
      st.relocalizingMeta = null;
      if (backgroundWalkCalibration && code === 'relocated') {
        st.relocatedStreak = 0;
        return {
          status: 'calibrated',
          silentRelocked: false,
          backgroundWalkRefresh: true,
          distanceMeters: finiteNum(meta.distanceMeters) ?? 0,
          loss: null
        };
      }
      return {
        status: 'lost',
        silentRelocked: false,
        loss: buildCalibrationLossDetails(code, meta)
      };
    }
    return { status: 'relocalizing', silentRelocked: false, loss: null };
  }

  return { status: 'calibrated', silentRelocked: false, loss: null };
}

/**
 * Returns true if an existing land parcel is active and open to placing 3D objects
 * during night view (when camera calibration is unavailable for creating new land).
 */
export function isLandAvailableForNightPlacement(land) {
  if (!land || !land.parcelId) return false;
  if (land.frozen || land.settings?.frozen) return false;
  if (land.expired || land.archived) return false;
  const status = String(land.status || '').toLowerCase();
  if (status === 'archived' || status === 'expired') return false;
  return true;
}

/**
 * Decides the night-view action when darkness is detected before calibration:
 * - If the user is currently standing inside an active existing land -> automatically
 *   direct them into the place model view for that land (`place_model`).
 * - Otherwise -> inform them of night view and offer the 2D map showing available lands
 *   as the main button (`prompt_2d_map`).
 */
export function resolveNightViewCalibrationAction({
  activeInsideLand = null,
  fallbackLands = []
} = {}) {
  if (
    activeInsideLand &&
    activeInsideLand.isInside !== false &&
    isLandAvailableForNightPlacement(activeInsideLand)
  ) {
    return { action: 'place_model', land: activeInsideLand };
  }
  for (const land of fallbackLands || []) {
    if (land?.isInside && isLandAvailableForNightPlacement(land)) {
      return { action: 'place_model', land };
    }
  }
  return { action: 'prompt_2d_map', land: null };
}
