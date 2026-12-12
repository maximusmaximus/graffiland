/**
 * Phase 2 Visual ORB Approach Scale-Lock.
 *
 * When a mobile user walks toward a land during a prolonged GPS dropout (>= 3s stale)
 * or active GPS multipath interference, real-world landmarks grow smoothly in apparent
 * pixel scale (`estimatedScale > 1`) in `OrbLandmarkTracker.matchLiveFrame`.
 *
 * Using pinhole camera geometry (`D = D_0 / s`, forward approach `delta = D_0 * (1 - 1/s)`),
 * this tracker derives a bounded, EMA-smoothed visual forward pull so the land & 3D art
 * continue approaching smoothly even when GPS stalls for 10+ seconds, then decays gently
 * back to 0 once fresh accurate GPS returns.
 */

export const ORB_SCALE_MIN_INLIERS = 10;
export const ORB_SCALE_MAX_REPROJ_ERR_PX = 4.8;
export const ORB_SCALE_MIN_GPS_STALE_MS = 3000;
export const ORB_SCALE_MATCH_TTL_MS = 4500;
export const ORB_SCALE_MAX_PULL_METERS = 12;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function createOrbApproachScaleTracker() {
  return {
    activeParcelId: '',
    baselineScale: null,
    smoothedScaleRatio: 1,
    visualForwardPullMeters: 0,
    lastMatchTs: 0,
    lastStepTs: 0,
    locked: false
  };
}

export function resetOrbApproachScaleTracker(tracker) {
  const st = tracker || createOrbApproachScaleTracker();
  st.activeParcelId = '';
  st.baselineScale = null;
  st.smoothedScaleRatio = 1;
  st.visualForwardPullMeters = 0;
  st.lastMatchTs = 0;
  st.lastStepTs = 0;
  st.locked = false;
  return st;
}

/**
 * Ingests a live `OrbLandmarkTracker.matchLiveFrame` result and updates the visual
 * approach scale-lock estimate when GPS is stale or under interference.
 */
export function stepOrbApproachScaleLock(
  tracker,
  {
    parcelId = '',
    estimatedScale = 1,
    inlierCount = 0,
    reprojectionErrorPx = 999,
    anchorDistanceMeters = 18,
    gpsStaleMs = 0,
    gpsInterference = false,
    isWalking = false,
    nowMs = Date.now()
  } = {}
) {
  const st = tracker || createOrbApproachScaleTracker();
  const pid = String(parcelId || '').trim();
  const scale = Number(estimatedScale);
  const inliers = Number(inlierCount) || 0;
  const reproj = Number(reprojectionErrorPx);
  const gpsDegraded = Boolean(gpsInterference) || Number(gpsStaleMs || 0) >= ORB_SCALE_MIN_GPS_STALE_MS;

  if (pid && st.activeParcelId && pid !== st.activeParcelId) {
    resetOrbApproachScaleTracker(st);
  }
  if (pid) st.activeParcelId = pid;

  const validMatch =
    Number.isFinite(scale) &&
    scale >= 0.55 &&
    scale <= 2.6 &&
    inliers >= ORB_SCALE_MIN_INLIERS &&
    Number.isFinite(reproj) &&
    reproj <= ORB_SCALE_MAX_REPROJ_ERR_PX;

  const dtSec = st.lastStepTs > 0 ? clamp((nowMs - st.lastStepTs) / 1000, 0.02, 2.0) : 0.4;
  st.lastStepTs = nowMs;

  if (!validMatch) {
    if (st.lastMatchTs > 0 && nowMs - st.lastMatchTs > ORB_SCALE_MATCH_TTL_MS) {
      const decay = Math.exp(-dtSec / 1.4);
      st.visualForwardPullMeters *= decay;
      st.smoothedScaleRatio = 1 + (st.smoothedScaleRatio - 1) * decay;
      if (Math.abs(st.visualForwardPullMeters) < 0.05) {
        st.visualForwardPullMeters = 0;
        st.smoothedScaleRatio = 1;
        st.locked = false;
      }
    }
    return {
      locked: st.locked,
      parcelId: st.activeParcelId,
      scaleRatio: Number(st.smoothedScaleRatio.toFixed(3)),
      visualForwardPullMeters: Number(st.visualForwardPullMeters.toFixed(2))
    };
  }

  st.lastMatchTs = nowMs;

  // While GPS is fresh and clean, continuously track the baseline landmark scale so that
  // the instant GPS drops out or hits multipath, we measure relative growth from that spot.
  if (!gpsDegraded) {
    st.baselineScale =
      st.baselineScale === null ? scale : st.baselineScale * 0.72 + scale * 0.28;
    const decay = Math.exp(-dtSec / 1.2);
    st.visualForwardPullMeters *= decay;
    st.smoothedScaleRatio = 1 + (st.smoothedScaleRatio - 1) * decay;
    if (Math.abs(st.visualForwardPullMeters) < 0.05) {
      st.visualForwardPullMeters = 0;
      st.smoothedScaleRatio = 1;
      st.locked = false;
    }
    return {
      locked: st.locked,
      parcelId: st.activeParcelId,
      scaleRatio: Number(st.smoothedScaleRatio.toFixed(3)),
      visualForwardPullMeters: Number(st.visualForwardPullMeters.toFixed(2))
    };
  }

  if (st.baselineScale === null || st.baselineScale <= 0.2) {
    st.baselineScale = scale;
  }

  const rawRatio = clamp(scale / st.baselineScale, 0.85, 2.1);
  st.smoothedScaleRatio = st.smoothedScaleRatio * 0.65 + rawRatio * 0.35;

  const safeAnchorDist = clamp(Number(anchorDistanceMeters) || 16, 4, 80);
  if (st.smoothedScaleRatio > 1.03 && (isWalking || st.smoothedScaleRatio > 1.06)) {
    // Pinhole scale-to-depth: apparent scale growth `s` corresponds to forward delta D0 * (1 - 1/s)
    const rawPull = safeAnchorDist * (1 - 1 / st.smoothedScaleRatio);
    const clampedPull = clamp(rawPull, 0, Math.min(ORB_SCALE_MAX_PULL_METERS, safeAnchorDist * 0.65));
    st.visualForwardPullMeters = st.visualForwardPullMeters * 0.6 + clampedPull * 0.4;
    st.locked = st.visualForwardPullMeters >= 0.2;
  } else {
    st.visualForwardPullMeters *= Math.exp(-dtSec / 1.6);
    if (st.visualForwardPullMeters < 0.08) {
      st.visualForwardPullMeters = 0;
      st.locked = false;
    }
  }

  return {
    locked: st.locked,
    parcelId: st.activeParcelId,
    scaleRatio: Number(st.smoothedScaleRatio.toFixed(3)),
    visualForwardPullMeters: Number(st.visualForwardPullMeters.toFixed(2))
  };
}
