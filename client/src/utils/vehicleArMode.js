/**
 * Live Vehicle AR Mode state machine, closest-model targeting, and 10-minute stop auto-exit.
 *
 * Allows passengers moving faster than walking speed to switch into a clean, HD AR viewer
 * (with art creation strictly disabled, 400m / ~0.25mi road-speed lookahead, existing
 * directional arrows pointing to where the closest model/land will appear, and only
 * bottom-right Map + Camera screenshot buttons). Automatically exits and notifies the user
 * once the vehicle has remained stopped continuously for more than 10 minutes.
 */

import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { WALKING_SPEED_RESUME_MPS } from './walkingSpeedGuard.js';

export const VEHICLE_AR_LOOKAHEAD_METERS = 400; // ~0.25 mi (~15-20s warning at 45 mph)
export const VEHICLE_AR_REFRESH_COOLDOWN_MS = 3000; // 3s live nearby land/map refresh while moving
export const VEHICLE_AR_STOP_EXIT_MS = 10 * 60 * 1000; // 10 minutes continuous stop auto-exit
export const VEHICLE_AR_STOPPED_MAX_SPEED_MPS = WALKING_SPEED_RESUME_MPS; // 1.9 m/s (~4.3 mph)
export const VEHICLE_AR_STOPPED_MAX_DRIFT_M = 25; // ignore <= 25m parked GPS wander
export const VEHICLE_AR_PASSENGER_SESSION_KEY = 'sprayland_vehicle_ar_passenger_confirmed_v1';

function toFiniteCoord(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return null;
  if (la === 0 && ln === 0) return null;
  return { lat: la, lng: ln };
}

export function createVehicleArStopTracker() {
  return {
    active: false,
    enteredAtMs: 0,
    stoppedSinceMs: null,
    stoppedAnchor: null,
    lastMovingAtMs: 0
  };
}

export function activateVehicleArStopTracker(tracker, nowMs = Date.now()) {
  const st = tracker || createVehicleArStopTracker();
  st.active = true;
  st.enteredAtMs = nowMs;
  st.stoppedSinceMs = null;
  st.stoppedAnchor = null;
  st.lastMovingAtMs = nowMs;
  return st;
}

export function resetVehicleArStopTracker(tracker) {
  const st = tracker || createVehicleArStopTracker();
  st.active = false;
  st.enteredAtMs = 0;
  st.stoppedSinceMs = null;
  st.stoppedAnchor = null;
  st.lastMovingAtMs = 0;
  return st;
}

/**
 * Updates the continuous stopped-duration tracker whenever a GPS fix arrives while
 * Live Vehicle AR Mode is active. Resets the 10-minute timer as soon as the vehicle
 * moves again (> 1.9 m/s or > 25m from parked anchor).
 */
export function stepVehicleArStopTracker(
  tracker,
  { speedMps = null, lat = null, lng = null, isTooFast = false, nowMs = Date.now() } = {}
) {
  const st = tracker || createVehicleArStopTracker();
  if (!st.active) {
    return {
      active: false,
      isStopped: false,
      stoppedElapsedMs: 0,
      remainingMs: VEHICLE_AR_STOP_EXIT_MS,
      shouldAutoExit: false
    };
  }

  const parsedSpeed =
    speedMps !== null && speedMps !== undefined && Number.isFinite(Number(speedMps))
      ? Math.max(0, Number(speedMps))
      : null;
  const coord = toFiniteCoord(lat, lng);

  let movedFromParkedAnchor = false;
  if (coord && st.stoppedAnchor) {
    const driftM = haversineMeters(st.stoppedAnchor.lat, st.stoppedAnchor.lng, coord.lat, coord.lng);
    if (driftM > VEHICLE_AR_STOPPED_MAX_DRIFT_M) {
      movedFromParkedAnchor = true;
    }
  }

  const isMoving =
    Boolean(isTooFast) ||
    movedFromParkedAnchor ||
    (parsedSpeed !== null && parsedSpeed > VEHICLE_AR_STOPPED_MAX_SPEED_MPS);

  if (isMoving) {
    st.stoppedSinceMs = null;
    st.stoppedAnchor = null;
    st.lastMovingAtMs = nowMs;
    return {
      active: true,
      isStopped: false,
      stoppedElapsedMs: 0,
      remainingMs: VEHICLE_AR_STOP_EXIT_MS,
      shouldAutoExit: false
    };
  }

  if (st.stoppedSinceMs === null) {
    st.stoppedSinceMs = nowMs;
    st.stoppedAnchor = coord ? { ...coord } : null;
  } else if (!st.stoppedAnchor && coord) {
    st.stoppedAnchor = { ...coord };
  }

  const stoppedElapsedMs = Math.max(0, nowMs - st.stoppedSinceMs);
  const remainingMs = Math.max(0, VEHICLE_AR_STOP_EXIT_MS - stoppedElapsedMs);
  return {
    active: true,
    isStopped: true,
    stoppedElapsedMs,
    remainingMs,
    shouldAutoExit: stoppedElapsedMs >= VEHICLE_AR_STOP_EXIT_MS
  };
}

/**
 * Interval heartbeat check so a parked vehicle still exits Live Vehicle AR Mode after
 * > 10 minutes even if GPS stops emitting updates (e.g. parked indoors / screen stationary).
 */
export function evaluateVehicleArStopTimer(tracker, nowMs = Date.now()) {
  const st = tracker || createVehicleArStopTracker();
  if (!st.active) {
    return {
      active: false,
      isStopped: false,
      stoppedElapsedMs: 0,
      remainingMs: VEHICLE_AR_STOP_EXIT_MS,
      shouldAutoExit: false
    };
  }
  const refStoppedAt =
    st.stoppedSinceMs !== null
      ? st.stoppedSinceMs
      : st.lastMovingAtMs > 0 && nowMs - st.lastMovingAtMs >= 30000
      ? st.lastMovingAtMs
      : null;

  if (refStoppedAt === null) {
    return {
      active: true,
      isStopped: false,
      stoppedElapsedMs: 0,
      remainingMs: VEHICLE_AR_STOP_EXIT_MS,
      shouldAutoExit: false
    };
  }

  const stoppedElapsedMs = Math.max(0, nowMs - refStoppedAt);
  const remainingMs = Math.max(0, VEHICLE_AR_STOP_EXIT_MS - stoppedElapsedMs);
  return {
    active: true,
    isStopped: true,
    stoppedElapsedMs,
    remainingMs,
    shouldAutoExit: stoppedElapsedMs >= VEHICLE_AR_STOP_EXIT_MS
  };
}

export function buildVehicleArExitMessage({ stoppedMinutes = 10 } = {}) {
  const mins = Math.max(1, Math.round(Number(stoppedMinutes) || 10));
  return `You’ve been stopped for over ${mins} minutes — you have exited Live Vehicle AR mode and returned to standard AR view.`;
}

/**
 * Selects the closest nearby land (and nearest 3D model on it) within the Live Vehicle AR
 * lookahead radius so the existing directional arrows continuously point to where the
 * closest upcoming model will appear.
 */
export function selectClosestVehicleArTarget({
  visibleLands = [],
  nearbyParcels = [],
  nearbySculptures = [],
  location = null,
  preferredParcelId = '',
  maxDistanceMeters = VEHICLE_AR_LOOKAHEAD_METERS
} = {}) {
  const cleanPref = String(preferredParcelId || '').trim();
  const userCoord = toFiniteCoord(location?.lat, location?.lng);

  const sculpturesByParcel = new Map();
  for (const sc of nearbySculptures || []) {
    if (!sc || sc.hidden || !sc.parcelId) continue;
    const pid = String(sc.parcelId).trim();
    if (!pid) continue;
    if (!sculpturesByParcel.has(pid)) sculpturesByParcel.set(pid, []);
    sculpturesByParcel.get(pid).push(sc);
  }

  const candidates = [];
  const seen = new Set();
  const ingest = (raw) => {
    if (!raw?.parcelId) return;
    const pid = String(raw.parcelId).trim();
    if (!pid || seen.has(pid)) return;
    seen.add(pid);

    const coord = toFiniteCoord(
      raw.lat ?? raw.centerLat ?? raw.latitude,
      raw.lng ?? raw.centerLng ?? raw.longitude
    );
    let distM = Number(raw.edgeDistanceMeters ?? raw.distanceMeters);
    if (!Number.isFinite(distM)) {
      distM = userCoord && coord ? haversineMeters(userCoord.lat, userCoord.lng, coord.lat, coord.lng) : Infinity;
    }
    if (!Number.isFinite(distM) || distM > maxDistanceMeters) return;

    const parcelSculptures = [
      ...(Array.isArray(raw.sculptures) ? raw.sculptures : []),
      ...(sculpturesByParcel.get(pid) || [])
    ].filter((sc) => sc && !sc.hidden);

    // Find closest model on this land so the guidance pill names the exact approaching model
    let closestModel = null;
    let closestModelDist = Infinity;
    for (const sc of parcelSculptures) {
      const scCoord = toFiniteCoord(sc.lat, sc.lng);
      const scDist =
        userCoord && scCoord
          ? haversineMeters(userCoord.lat, userCoord.lng, scCoord.lat, scCoord.lng)
          : distM;
      if (scDist < closestModelDist) {
        closestModelDist = scDist;
        closestModel = sc;
      }
    }

    const landName = raw.displayName || raw.name || pid;
    const modelName = String(closestModel?.title || closestModel?.name || '').trim();
    candidates.push({
      ...raw,
      parcelId: pid,
      lat: coord?.lat ?? raw.lat,
      lng: coord?.lng ?? raw.lng,
      displayName: modelName ? `${modelName} · ${landName}` : landName,
      landDisplayName: landName,
      closestModelName: modelName,
      closestModelId: closestModel?.id || '',
      hasModels: parcelSculptures.length > 0,
      distanceMeters: Math.round(distM * 10) / 10,
      edgeDistanceMeters: Math.round(distM * 10) / 10,
      outOfArRange: false
    });
  };

  for (const l of visibleLands || []) ingest(l);
  for (const p of nearbyParcels || []) ingest(p);

  if (candidates.length === 0) return null;

  if (cleanPref) {
    const preferred = candidates.find((c) => c.parcelId === cleanPref);
    if (preferred) return preferred;
  }

  candidates.sort((a, b) => {
    // Prefer lands with 3D art when within 45m of the closest empty land
    if (a.hasModels !== b.hasModels && Math.abs(a.distanceMeters - b.distanceMeters) <= 45) {
      return a.hasModels ? -1 : 1;
    }
    return a.distanceMeters - b.distanceMeters;
  });

  return candidates[0];
}

/**
 * Spec-compliant Screen Wake Lock API controller for Live Vehicle AR Mode.
 * Keeps a passenger's mobile display awake while viewing HD AR landmarks without
 * touching the screen, automatically re-acquiring on `visibilitychange` when
 * returning to the foreground and releasing cleanly on exit or unmount.
 */
export function createScreenWakeLockController({
  nav = typeof navigator !== 'undefined' ? navigator : null,
  doc = typeof document !== 'undefined' ? document : null,
  onStateChange = null
} = {}) {
  const supported = Boolean(nav?.wakeLock && typeof nav.wakeLock.request === 'function');
  let wanted = false;
  let disposed = false;
  let sentinel = null;
  let pendingAcquire = null;
  let visibilityBound = false;

  const emitState = () => {
    try {
      onStateChange?.({
        supported,
        wanted,
        active: Boolean(sentinel && !sentinel.released)
      });
    } catch {
      // ignore observer errors
    }
  };

  const handleSentinelRelease = () => {
    sentinel = null;
    emitState();
  };

  const detachSentinelListeners = (target) => {
    if (target && typeof target.removeEventListener === 'function') {
      try {
        target.removeEventListener('release', handleSentinelRelease);
      } catch {
        // ignore
      }
    }
  };

  const requestLock = async () => {
    if (!supported || disposed || !wanted) return false;
    if (sentinel && !sentinel.released) return true;
    if (doc && doc.visibilityState === 'hidden') return false;
    if (pendingAcquire) return pendingAcquire;

    pendingAcquire = (async () => {
      try {
        const nextSentinel = await nav.wakeLock.request('screen');
        if (!nextSentinel) return false;
        if (disposed || !wanted) {
          try {
            await nextSentinel.release?.();
          } catch {
            // ignore already-released sentinel
          }
          return false;
        }
        sentinel = nextSentinel;
        if (typeof nextSentinel.addEventListener === 'function') {
          nextSentinel.addEventListener('release', handleSentinelRelease);
        }
        emitState();
        return true;
      } catch {
        emitState();
        return false;
      } finally {
        pendingAcquire = null;
      }
    })();

    return pendingAcquire;
  };

  const handleVisibilityChange = () => {
    if (!disposed && wanted && doc?.visibilityState === 'visible') {
      void requestLock();
    }
  };

  const bindVisibility = () => {
    if (visibilityBound || !doc || typeof doc.addEventListener !== 'function') return;
    doc.addEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = true;
  };

  const unbindVisibility = () => {
    if (!visibilityBound || !doc || typeof doc.removeEventListener !== 'function') return;
    doc.removeEventListener('visibilitychange', handleVisibilityChange);
    visibilityBound = false;
  };

  return {
    supported,
    getState() {
      return {
        supported,
        wanted,
        active: Boolean(sentinel && !sentinel.released)
      };
    },
    async acquire() {
      if (!supported || disposed) return false;
      wanted = true;
      bindVisibility();
      return requestLock();
    },
    async release() {
      wanted = false;
      unbindVisibility();
      const current = sentinel;
      sentinel = null;
      if (current) {
        detachSentinelListeners(current);
        try {
          if (!current.released && typeof current.release === 'function') {
            await current.release();
          }
        } catch {
          // ignore release errors on already-inactive sentinels
        }
      }
      emitState();
    },
    async dispose() {
      disposed = true;
      await this.release();
    }
  };
}
