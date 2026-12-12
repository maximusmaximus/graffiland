/**
 * Walking-speed safety guard for IRL AR art placement.
 *
 * Blocks drawing, staging 3D models, and publishing when the user is moving
 * faster than walking speed (> 2.5 m/s ≈ 5.6 mph ≈ 9.0 km/h), posts a live
 * client-side Notification Center alert (mirroring `driftWarningNotif.js` so
 * both signed-in and signed-out users see it without losing draft artwork),
 * and hands off to the Nearby Map view.
 */

import { haversineMeters } from '../../../shared/chatPolicy.mjs';

export const MAX_WALKING_SPEED_MPS = 2.5; // ~5.6 mph / 9.0 km/h (above brisk walking)
export const WALKING_SPEED_RESUME_MPS = 1.9; // ~4.3 mph / 6.8 km/h hysteresis clear threshold
export const SPEED_IMMEDIATE_LOCK_MPS = 4.5; // ~10.1 mph / 16.2 km/h immediate lock on accurate GPS Doppler fix
export const SPEED_CONFIRM_SAMPLES = 2;
export const SPEED_CLEAR_SAMPLES = 2;
export const SPEED_SAMPLE_WINDOW_MS = 10000;
export const SPEED_STALE_MS = 15000;
export const SPEED_NOTIFY_COOLDOWN_MS = 30000;
export const SPEED_MAX_DOPPLER_ACCURACY_M = 65;
export const SPEED_MAX_IMMEDIATE_ACCURACY_M = 45;
export const SPEED_MAX_DISPLACEMENT_ACCURACY_M = 35;
export const SPEED_MAX_PLAUSIBLE_MPS = 120;
export const SPEED_MIN_DISPLACEMENT_DT_SEC = 1.0;
export const SPEED_MAX_DISPLACEMENT_DT_SEC = 12.0;
export const SPEED_MIN_DISPLACEMENT_METERS = 8.0;

export const MPS_TO_MPH = 2.2369362921;
export const MPS_TO_KMH = 3.6;

export const WALKING_SPEED_NOTIF_ID = 'walking-speed-guard:active';
export const VEHICLE_AR_EXIT_NOTIF_ID = 'vehicle-ar-mode:exited-stopped';

function toFiniteNonNegative(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function toFiniteCoord(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return null;
  if (la === 0 && ln === 0) return null;
  return { lat: la, lng: ln };
}

/**
 * Formats a speed in m/s using the user's measurement unit system (`imperial` -> mph, `metric` -> km/h).
 */
export function formatSpeedLabel(speedMps, unitSystem = 'imperial') {
  const mps = toFiniteNonNegative(speedMps);
  if (mps === null) return '';
  if (unitSystem === 'metric') {
    const kmh = mps * MPS_TO_KMH;
    const rounded = kmh >= 10 ? String(Math.round(kmh)) : kmh.toFixed(1).replace(/\.0$/, '');
    return `${rounded} km/h`;
  }
  const mph = mps * MPS_TO_MPH;
  const rounded = mph >= 10 ? String(Math.round(mph)) : mph.toFixed(1).replace(/\.0$/, '');
  return `${rounded} mph`;
}

export function buildWalkingSpeedBlockMessage({
  speedMps = null,
  unitSystem = 'imperial',
  redirected = true,
  vehicleArAvailable = true
} = {}) {
  const speedText = formatSpeedLabel(speedMps, unitSystem);
  const limitText = formatSpeedLabel(MAX_WALKING_SPEED_MPS, unitSystem);
  const currentClause = speedText ? ` (${speedText}, limit ${limitText})` : ` (above ${limitText})`;
  const vehicleClause = vehicleArAvailable
    ? ' Switch to Live Vehicle AR mode to spot nearby lands in HD, or browse Nearby Map.'
    : '';
  if (redirected) {
    return `You’re in a moving vehicle / faster than walking speed${currentClause}, so art placement is paused.${vehicleClause}`;
  }
  return `You’re moving faster than walking speed${currentClause}. Slow down to a walk to place art — or switch to Live Vehicle AR mode to view nearby lands in HD.`;
}

export function createWalkingSpeedTracker() {
  return {
    isTooFast: false,
    speedMps: 0,
    speedSource: 'none',
    consecutiveFast: 0,
    consecutiveSlow: 0,
    lastFastAtMs: 0,
    lastSampleAtMs: 0,
    lastSlowAtMs: 0,
    prevFix: null
  };
}

function resolveSampleSpeed(tracker, sample, nowMs) {
  if (!sample || typeof sample !== 'object') {
    return { speedMps: null, speedSource: 'none', accuracy: null, coord: null };
  }
  const rawAcc = toFiniteNonNegative(sample.accuracy);
  const accuracy = rawAcc !== null && rawAcc > 0 ? rawAcc : 15;
  const coord = toFiniteCoord(sample.lat ?? sample.latitude, sample.lng ?? sample.longitude);
  const hasExplicitRawSpeed = Object.prototype.hasOwnProperty.call(sample, 'rawSpeed');
  const rawSpeed = hasExplicitRawSpeed ? toFiniteNonNegative(sample.rawSpeed) : null;
  const filteredSpeed = toFiniteNonNegative(sample.speed);

  // 1) Prefer hardware GPS Doppler speed when available and accuracy is trustworthy.
  if (
    rawSpeed !== null &&
    rawSpeed <= SPEED_MAX_PLAUSIBLE_MPS &&
    accuracy <= SPEED_MAX_DOPPLER_ACCURACY_M
  ) {
    return { speedMps: rawSpeed, speedSource: 'gps', accuracy, coord };
  }

  // 2) Derive speed from well-separated, accurate GPS fixes, rejecting multipath jitter.
  if (coord && tracker.prevFix && accuracy <= SPEED_MAX_DISPLACEMENT_ACCURACY_M) {
    const dtSec = (nowMs - tracker.prevFix.ts) / 1000;
    if (dtSec >= SPEED_MIN_DISPLACEMENT_DT_SEC && dtSec <= SPEED_MAX_DISPLACEMENT_DT_SEC) {
      const distM = haversineMeters(tracker.prevFix.lat, tracker.prevFix.lng, coord.lat, coord.lng);
      const jitterFloorM = Math.max(
        SPEED_MIN_DISPLACEMENT_METERS,
        (tracker.prevFix.accuracy + accuracy) * 0.6
      );
      if (distM < jitterFloorM) {
        return { speedMps: 0, speedSource: 'displacement', accuracy, coord };
      }
      const implied = distM / dtSec;
      if (implied <= SPEED_MAX_PLAUSIBLE_MPS) {
        return { speedMps: implied, speedSource: 'displacement', accuracy, coord };
      }
      return { speedMps: null, speedSource: 'rejected_spike', accuracy, coord };
    }
  }

  // 3) Fallback to Kalman/filtered speed only when rawSpeed was not explicitly null (or first fix without pair).
  if (
    !hasExplicitRawSpeed &&
    filteredSpeed !== null &&
    filteredSpeed <= SPEED_MAX_PLAUSIBLE_MPS &&
    accuracy <= SPEED_MAX_IMMEDIATE_ACCURACY_M
  ) {
    return { speedMps: filteredSpeed, speedSource: 'filtered', accuracy, coord };
  }

  return { speedMps: null, speedSource: 'none', accuracy, coord };
}

/**
 * Steps the anti-jitter walking-speed state machine with the latest location sample.
 */
export function stepWalkingSpeedTracker(tracker, sample, nowMs = Date.now()) {
  const st = tracker || createWalkingSpeedTracker();
  const prevBlocked = Boolean(st.isTooFast);
  const { speedMps, speedSource, accuracy, coord } = resolveSampleSpeed(st, sample, nowMs);

  // Update reference GPS fix for displacement checks only when sufficiently accurate.
  if (coord && accuracy !== null && accuracy <= SPEED_MAX_DISPLACEMENT_ACCURACY_M) {
    if (!st.prevFix || nowMs - st.prevFix.ts >= SPEED_MIN_DISPLACEMENT_DT_SEC * 1000) {
      st.prevFix = { lat: coord.lat, lng: coord.lng, accuracy, ts: nowMs };
    }
  }

  if (speedMps === null) {
    return evaluateStaleWalkingSpeed(st, nowMs);
  }

  if (st.lastSampleAtMs > 0 && nowMs - st.lastSampleAtMs > SPEED_SAMPLE_WINDOW_MS) {
    st.consecutiveFast = 0;
    st.consecutiveSlow = 0;
  }

  st.lastSampleAtMs = nowMs;
  st.speedMps = Number(speedMps.toFixed(2));
  st.speedSource = speedSource;

  const isImmediateMotorized =
    speedSource === 'gps' &&
    accuracy !== null &&
    accuracy <= SPEED_MAX_IMMEDIATE_ACCURACY_M &&
    speedMps >= SPEED_IMMEDIATE_LOCK_MPS;

  if (speedMps > MAX_WALKING_SPEED_MPS) {
    st.consecutiveFast = isImmediateMotorized
      ? Math.max(SPEED_CONFIRM_SAMPLES, st.consecutiveFast + 1)
      : st.consecutiveFast + 1;
    st.consecutiveSlow = 0;
    st.lastFastAtMs = nowMs;
    if (st.consecutiveFast >= SPEED_CONFIRM_SAMPLES) {
      st.isTooFast = true;
    }
  } else if (speedMps <= WALKING_SPEED_RESUME_MPS) {
    st.consecutiveSlow += 1;
    st.consecutiveFast = 0;
    const prevSlowTs = st.lastSlowAtMs;
    st.lastSlowAtMs = nowMs;
    const clearlyStopped = speedMps <= 0.6 && prevSlowTs > 0 && nowMs - prevSlowTs >= 2500;
    if (st.consecutiveSlow >= SPEED_CLEAR_SAMPLES || clearlyStopped) {
      st.isTooFast = false;
    }
  } else {
    // Hysteresis deadband (between 1.9 and 2.5 m/s): hold current state without resetting abruptly.
    if (st.isTooFast) {
      st.lastFastAtMs = nowMs;
    }
  }

  return {
    isTooFast: st.isTooFast,
    speedMps: st.speedMps,
    speedSource: st.speedSource,
    justExceeded: !prevBlocked && st.isTooFast,
    justCleared: prevBlocked && !st.isTooFast,
    lastFastAtMs: st.lastFastAtMs,
    consecutiveFast: st.consecutiveFast,
    consecutiveSlow: st.consecutiveSlow
  };
}

/**
 * Automatically releases the walking-speed lock if GPS stops reporting fast movement
 * for longer than `SPEED_STALE_MS` (e.g. stepping indoors after exiting a vehicle).
 */
export function evaluateStaleWalkingSpeed(tracker, nowMs = Date.now()) {
  const st = tracker || createWalkingSpeedTracker();
  const prevBlocked = Boolean(st.isTooFast);
  if (st.isTooFast && st.lastFastAtMs > 0 && nowMs - st.lastFastAtMs >= SPEED_STALE_MS) {
    st.isTooFast = false;
    st.consecutiveFast = 0;
    st.consecutiveSlow = 0;
    st.speedMps = 0;
    st.speedSource = 'stale_cleared';
  }
  return {
    isTooFast: st.isTooFast,
    speedMps: st.speedMps,
    speedSource: st.speedSource,
    justExceeded: false,
    justCleared: prevBlocked && !st.isTooFast,
    lastFastAtMs: st.lastFastAtMs,
    consecutiveFast: st.consecutiveFast,
    consecutiveSlow: st.consecutiveSlow
  };
}

// ---------------------------------------------------------------------------
// Shared client-side Notification Center store (same singleton bridge pattern
// as `client/src/utils/driftWarningNotif.js`). Dismissing/clearing hides only
// the alert item — it never wipes in-progress artwork or resets land state.
// ---------------------------------------------------------------------------

const STORE_KEY = '__spraylandWalkingSpeedNotifStore';
const store =
  (globalThis[STORE_KEY] =
    globalThis[STORE_KEY] || {
      notifsById: new Map(),
      listeners: new Set()
    });

/** @type {Map<string, any>} */
const notifsById = store.notifsById;

/** @type {Set<() => void>} */
const listeners = store.listeners;

function emitChange() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeSpeedGuardNotifications(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getActiveSpeedGuardNotifications() {
  return Array.from(notifsById.values()).sort(
    (a, b) => Number(b.updatedAtMs || 0) - Number(a.updatedAtMs || 0)
  );
}

export function upsertSpeedGuardNotification({
  speedMps = null,
  unitSystem = 'imperial',
  redirected = true,
  message = '',
  vehicleArActive = false,
  onOpenNearbyMap = null,
  onEnterVehicleAr = null,
  onExitVehicleAr = null
} = {}) {
  const id = WALKING_SPEED_NOTIF_ID;
  const existing = notifsById.get(id);
  const nowMs = Date.now();
  const speedLabel = formatSpeedLabel(speedMps, unitSystem);
  const resolvedMessage =
    String(message || '').trim() ||
    buildWalkingSpeedBlockMessage({ speedMps, unitSystem, redirected });
  const entry = {
    id,
    isSpeedGuard: true,
    read: false,
    category: 'land_activity',
    severity: 'warning',
    title: vehicleArActive
      ? speedLabel
        ? `Live Vehicle AR Active (${speedLabel})`
        : 'Live Vehicle AR Active'
      : speedLabel
      ? `Moving vehicle · Slow down to place art (${speedLabel})`
      : 'Moving vehicle · Slow down to place art',
    message: vehicleArActive
      ? 'Viewing nearby lands in HD while art creation is paused. Tap Exit Vehicle Mode anytime or wait 10 min after stopping.'
      : resolvedMessage,
    actionType: 'walking_speed_guard',
    actionLabel: vehicleArActive ? 'Exit Vehicle Mode' : 'Live Vehicle AR',
    createdAt: existing?.createdAt || new Date(nowMs).toISOString(),
    updatedAtMs: nowMs,
    vehicleArActive: Boolean(vehicleArActive),
    onOpenNearbyMap: typeof onOpenNearbyMap === 'function' ? onOpenNearbyMap : existing?.onOpenNearbyMap || null,
    onEnterVehicleAr:
      typeof onEnterVehicleAr === 'function' ? onEnterVehicleAr : existing?.onEnterVehicleAr || null,
    onExitVehicleAr:
      typeof onExitVehicleAr === 'function' ? onExitVehicleAr : existing?.onExitVehicleAr || null,
    meta: {
      speedMps: toFiniteNonNegative(speedMps),
      speedLabel,
      maxWalkingSpeedMps: MAX_WALKING_SPEED_MPS,
      unitSystem,
      vehicleArActive: Boolean(vehicleArActive)
    }
  };
  notifsById.set(id, entry);
  emitChange();
  return entry;
}

export function upsertVehicleArExitedNotification({
  message = '',
  stoppedMinutes = 10,
  onOpenNearbyMap = null
} = {}) {
  const id = VEHICLE_AR_EXIT_NOTIF_ID;
  const existing = notifsById.get(id);
  const nowMs = Date.now();
  const mins = Math.max(1, Math.round(Number(stoppedMinutes) || 10));
  const resolvedMessage =
    String(message || '').trim() ||
    `You’ve been stopped for over ${mins} minutes — you have exited Live Vehicle AR mode and returned to standard AR view.`;
  const entry = {
    id,
    isSpeedGuard: true,
    isVehicleArExited: true,
    read: false,
    category: 'land_activity',
    severity: 'info',
    title: 'Exited Live Vehicle AR Mode',
    message: resolvedMessage,
    actionType: 'vehicle_ar_exited',
    actionLabel: 'Nearby Map',
    createdAt: existing?.createdAt || new Date(nowMs).toISOString(),
    updatedAtMs: nowMs,
    onOpenNearbyMap: typeof onOpenNearbyMap === 'function' ? onOpenNearbyMap : existing?.onOpenNearbyMap || null,
    meta: {
      stoppedMinutes: mins
    }
  };
  notifsById.set(id, entry);
  emitChange();
  return entry;
}

export function dismissSpeedGuardNotification(id = WALKING_SPEED_NOTIF_ID) {
  const key = String(id || WALKING_SPEED_NOTIF_ID).trim() || WALKING_SPEED_NOTIF_ID;
  if (notifsById.delete(key)) {
    emitChange();
    return true;
  }
  return false;
}

export function clearAllSpeedGuardNotifications() {
  if (notifsById.size === 0) return;
  notifsById.clear();
  emitChange();
}
