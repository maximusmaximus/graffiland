import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { resolveLandChatTarget } from './landChatHelpers.js';

export const PENDING_CHAT_AFTER_CALIBRATION_TTL_MS = 5 * 60 * 1000;

/**
 * Returns true when an error/lock resolution action came from a user attempting
 * to enter Land Chat and now needs AR camera / space calibration first.
 *
 * @param {any} action
 * @returns {boolean}
 */
export function isChatCalibrationResolutionAction(action = {}) {
  if (!action || typeof action !== 'object') return false;
  const actionType = String(action.actionType || '').trim();
  if (actionType !== 'enable_camera' && actionType !== 'open_calibration') {
    return false;
  }
  const hasTarget = Boolean(
    String(action.parcelId || action.land?.parcelId || action.chatTarget?.parcelId || '').trim() ||
      action.chatTarget ||
      action.land
  );
  if (!hasTarget) return false;
  return Boolean(
    action.returnToChat === true ||
      action.openChatAfterCalibration === true ||
      action.source === 'chat' ||
      action.chatTarget
  );
}

/**
 * Builds a normalized pending post-calibration chat redirect entry so MobileStudio
 * remembers the exact Land / Sculpture chat the user tried to enter and forwards
 * them straight into it as soon as calibration finishes.
 *
 * @param {any} action
 * @param {{
 *   currentlyCalibrated?: boolean,
 *   requireCalibration?: boolean,
 *   requireFreshCalibration?: boolean,
 *   nowMs?: number
 * }} [options]
 */
export function buildPendingChatAfterCalibration(
  action = {},
  {
    currentlyCalibrated = false,
    requireCalibration = true,
    requireFreshCalibration = false,
    nowMs = Date.now()
  } = {}
) {
  if (!action || typeof action !== 'object') return null;
  const land = action.land && typeof action.land === 'object' ? action.land : null;
  const chatTarget =
    action.chatTarget && typeof action.chatTarget === 'object'
      ? action.chatTarget
      : land
      ? resolveLandChatTarget(land, land.displayName || '')
      : null;
  const parcelId = String(
    action.parcelId || land?.parcelId || chatTarget?.parcelId || ''
  ).trim();
  if (!parcelId && !land && !chatTarget) return null;

  const displayName = resolveLandDisplayName(
    {
      customName: String(
        land?.customName ||
          chatTarget?.parcelName ||
          chatTarget?.customName ||
          ''
      ).trim(),
      displayName: String(
        land?.displayName || chatTarget?.landDisplayName || ''
      ).trim(),
      firstSculptureTitle: String(
        chatTarget?.title || land?.sculptures?.[0]?.title || ''
      ).trim()
    },
    { defaultName: 'this land' }
  );

  const rawRayDist = action.rayHitDistanceM;
  const rayHitDistanceM =
    rawRayDist !== null && rawRayDist !== undefined && Number.isFinite(Number(rawRayDist))
      ? Number(rawRayDist)
      : null;

  return {
    parcelId,
    land,
    chatTarget,
    displayName,
    rayHitDistanceM,
    pinPreviewData: action.pinPreviewData || null,
    requireCalibration: Boolean(requireCalibration),
    requireFreshCalibration: Boolean(requireFreshCalibration),
    sawUncalibrated: !currentlyCalibrated,
    createdAtMs: Number(nowMs || Date.now())
  };
}

/**
 * Marks a pending redirect as having observed the uncalibrated/recalibrating phase
 * (used when recalibration is explicitly triggered from an already-calibrated state).
 *
 * @param {any} pending
 * @param {{ calibrationReady?: boolean, calibrationState?: string }} state
 */
export function markPendingChatCalibrationProgress(
  pending,
  { calibrationReady = false, calibrationState = '' } = {}
) {
  if (!pending || pending.sawUncalibrated) return pending;
  if (!calibrationReady || (calibrationState && calibrationState !== 'calibrated')) {
    return {
      ...pending,
      sawUncalibrated: true
    };
  }
  return pending;
}

/**
 * Evaluates whether the pending chat redirect should forward now, keep waiting
 * for camera/GPS/calibration, or expire.
 *
 * @param {any} pending
 * @param {{
 *   calibrationReady?: boolean,
 *   calibrationState?: string,
 *   cameraReady?: boolean,
 *   webxrActive?: boolean,
 *   hasLocation?: boolean,
 *   hasBlockingOverlay?: boolean,
 *   isWelcomeOpen?: boolean,
 *   nowMs?: number,
 *   maxAgeMs?: number
 * }} [ctx]
 * @returns {{ action: 'none' | 'expire' | 'wait' | 'forward', reason: string }}
 */
export function shouldForwardPendingChatAfterCalibration(
  pending,
  {
    calibrationReady = false,
    calibrationState = '',
    cameraReady = false,
    webxrActive = false,
    hasLocation = false,
    hasBlockingOverlay = false,
    isWelcomeOpen = false,
    nowMs = Date.now(),
    maxAgeMs = PENDING_CHAT_AFTER_CALIBRATION_TTL_MS
  } = {}
) {
  if (!pending) {
    return { action: 'none', reason: 'empty' };
  }
  const ageMs = Number(nowMs || Date.now()) - Number(pending.createdAtMs || 0);
  if (Number.isFinite(ageMs) && ageMs > maxAgeMs) {
    return { action: 'expire', reason: 'expired' };
  }
  if (isWelcomeOpen || hasBlockingOverlay) {
    return { action: 'wait', reason: 'overlay_open' };
  }
  const isCameraLive = Boolean(cameraReady || webxrActive);
  if (!isCameraLive) {
    return { action: 'wait', reason: 'waiting_camera' };
  }
  if (!hasLocation) {
    return { action: 'wait', reason: 'waiting_location' };
  }
  if (pending.requireFreshCalibration && !pending.sawUncalibrated) {
    return { action: 'wait', reason: 'waiting_recalibration_start' };
  }
  if (
    pending.requireCalibration &&
    (!calibrationReady || (calibrationState && calibrationState !== 'calibrated'))
  ) {
    return { action: 'wait', reason: 'waiting_calibration' };
  }
  return { action: 'forward', reason: 'ready' };
}

/**
 * Resolves the freshest available Land object and canonical chat target for a
 * pending post-calibration chat entry so proximity and chat settings are current.
 *
 * @param {any} pending
 * @param {{
 *   immediateCameraLands?: any[],
 *   visibleCameraLands?: any[],
 *   allLandsSorted?: any[],
 *   nearbyParcels?: any[],
 *   mapParcels?: any[]
 * }} [collections]
 */
export function resolvePendingChatLaunchTarget(
  pending,
  {
    immediateCameraLands = [],
    visibleCameraLands = [],
    allLandsSorted = [],
    nearbyParcels = [],
    mapParcels = []
  } = {}
) {
  if (!pending) {
    return {
      parcelId: '',
      land: null,
      chatTarget: null,
      displayName: 'this land',
      rayHitDistanceM: null,
      pinPreviewData: null
    };
  }
  const pid = String(pending.parcelId || '').trim();
  const findById = (arr) =>
    pid && Array.isArray(arr) ? arr.find((item) => item?.parcelId === pid) || null : null;

  const freshLand =
    findById(immediateCameraLands) ||
    findById(visibleCameraLands) ||
    findById(allLandsSorted) ||
    findById(nearbyParcels) ||
    findById(mapParcels) ||
    null;

  const mergedLand =
    freshLand && pending.land
      ? {
          ...pending.land,
          ...freshLand,
          sculptures:
            Array.isArray(freshLand.sculptures) && freshLand.sculptures.length > 0
              ? freshLand.sculptures
              : pending.land.sculptures
        }
      : freshLand || pending.land || null;

  const displayName =
    resolveLandDisplayName(
      {
        customName: String(mergedLand?.customName || pending.chatTarget?.parcelName || '').trim(),
        displayName: String(mergedLand?.displayName || pending.displayName || '').trim(),
        firstSculptureTitle: String(
          pending.chatTarget?.title || mergedLand?.sculptures?.[0]?.title || ''
        ).trim()
      },
      { defaultName: pending.displayName || 'this land' }
    ) || 'this land';

  const chatTarget =
    pending.chatTarget ||
    (mergedLand ? resolveLandChatTarget(mergedLand, displayName) : null);

  return {
    parcelId: pid || mergedLand?.parcelId || chatTarget?.parcelId || '',
    land: mergedLand,
    chatTarget,
    displayName,
    rayHitDistanceM: pending.rayHitDistanceM ?? null,
    pinPreviewData: pending.pinPreviewData || null
  };
}
