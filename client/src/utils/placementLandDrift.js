import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { computeParcelEdgeDistanceMeters } from './arLandHelpers.js';

/**
 * Resolves the updated publish form title & description whenever a user selects
 * or changes a 3D model. Switching to a different model ALWAYS clears the stale
 * description and refreshes the title with the newly selected model's title so
 * previous model text (e.g. "Cactus Tall") never leaks onto a new model (e.g. "Crystal2").
 *
 * @param {{
 *   prevModel?: { id?: string, rawId?: string, modelUrl?: string, title?: string } | null,
 *   nextModel?: { id?: string, rawId?: string, modelUrl?: string, title?: string } | null,
 *   currentTitle?: string,
 *   currentDescription?: string,
 *   maxTitleLength?: number
 * }} params
 */
export function resolveNextModelFormMetadata({
  prevModel = null,
  nextModel = null,
  currentTitle = '',
  currentDescription = '',
  maxTitleLength = 48
} = {}) {
  const cleanMax = Math.max(1, Number(maxTitleLength) || 48);
  if (!nextModel) {
    return {
      changed: Boolean(prevModel),
      title: prevModel ? '' : String(currentTitle || ''),
      description: prevModel ? '' : String(currentDescription || '')
    };
  }

  const prevKey = prevModel
    ? `${prevModel.id || ''}|${prevModel.modelUrl || ''}|${prevModel.title || ''}`
    : '';
  const nextKey = `${nextModel.id || ''}|${nextModel.modelUrl || ''}|${nextModel.title || ''}`;
  const isDifferentModel = !prevModel || prevKey !== nextKey;

  const refreshedTitle = String(nextModel.title || '')
    .trim()
    .slice(0, cleanMax);

  if (isDifferentModel) {
    return {
      changed: true,
      title: refreshedTitle,
      description: ''
    };
  }

  return {
    changed: false,
    title: String(currentTitle || '').trim() ? String(currentTitle) : refreshedTitle,
    description: String(currentDescription || '')
  };
}

/**
 * Computes distance in meters from `location` to a land parcel's edge or center.
 */
export function computeDistanceToLandMeters(land, location) {
  if (!land || !location) return null;
  const lat = Number(location.lat);
  const lng = Number(location.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  if (land.volume) {
    const edge = computeParcelEdgeDistanceMeters(lat, lng, land.volume);
    if (Number.isFinite(edge)) return Math.max(0, edge);
  }
  const cLat = Number(land.centerLat ?? land.lat ?? land.volume?.centerLat);
  const cLng = Number(land.centerLng ?? land.lng ?? land.volume?.centerLng);
  if (Number.isFinite(cLat) && Number.isFinite(cLng)) {
    const d = haversineMeters(lat, lng, cLat, cLng);
    if (Number.isFinite(d)) return Math.max(0, d);
  }
  return null;
}

/**
 * Evaluates whether the user has moved away from (or drifted outside of) the initial Land
 * where they placed their sculpture or 3D model.
 *
 * - Returns `{ departed: true }` when they have active staged art, started inside `initialLand`,
 *   have not yet confirmed placing outside `initialLand`, and are no longer inside `initialLand`.
 * - Returns `{ returnedToInitialLand: true }` when they step back inside `initialLand`.
 *
 * @param {{
 *   initialLand?: any,
 *   currentInsideLand?: any,
 *   location?: { lat: number, lng: number } | null,
 *   hasActiveArt?: boolean,
 *   outsideLandApprovedParcelId?: string
 * }} params
 */
export function evaluateInitialLandDeparture({
  initialLand = null,
  currentInsideLand = null,
  location = null,
  hasActiveArt = false,
  outsideLandApprovedParcelId = ''
} = {}) {
  const initialId = String(initialLand?.parcelId || '').trim();
  if (!hasActiveArt || !initialId) {
    return {
      departed: false,
      returnedToInitialLand: false,
      initialLand: null,
      landName: '',
      distanceMeters: null
    };
  }

  const landName = resolveLandDisplayName(initialLand, { defaultName: 'Land' });
  const currentId = String(currentInsideLand?.parcelId || '').trim();
  if (currentId && currentId === initialId) {
    return {
      departed: false,
      returnedToInitialLand: true,
      initialLand,
      landName,
      distanceMeters: 0
    };
  }

  if (outsideLandApprovedParcelId && outsideLandApprovedParcelId === initialId) {
    return {
      departed: false,
      returnedToInitialLand: false,
      initialLand,
      landName,
      distanceMeters: computeDistanceToLandMeters(initialLand, location)
    };
  }

  const distanceMeters = computeDistanceToLandMeters(initialLand, location);
  return {
    departed: true,
    returnedToInitialLand: false,
    initialLand,
    landName,
    distanceMeters
  };
}

function normalizeSignedDeg(deg) {
  let d = Number(deg) || 0;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * GPS + compass fallback directional guidance back to a target Land so dashed return arrows
 * always point accurately toward the land even if the land floated off-screen or > 300 ft away.
 *
 * @param {{
 *   targetLand?: any,
 *   location?: { lat: number, lng: number } | null,
 *   trueHeadingDeg?: number | null
 * }} params
 */
export function computeCompassReturnGuidance({
  targetLand = null,
  location = null,
  trueHeadingDeg = null
} = {}) {
  if (!targetLand) return null;
  const displayName = resolveLandDisplayName(targetLand, { defaultName: 'Land' });
  const lat1 = Number(location?.lat);
  const lng1 = Number(location?.lng);
  const lat2 = Number(
    targetLand.centerLat ?? targetLand.lat ?? targetLand.volume?.centerLat
  );
  const lng2 = Number(
    targetLand.centerLng ?? targetLand.lng ?? targetLand.volume?.centerLng
  );
  const distanceMeters = computeDistanceToLandMeters(targetLand, location);

  if (
    !Number.isFinite(lat1) ||
    !Number.isFinite(lng1) ||
    !Number.isFinite(lat2) ||
    !Number.isFinite(lng2)
  ) {
    return {
      parcelId: targetLand.parcelId || '',
      displayName,
      inView: false,
      isInside: false,
      edge: 'top',
      angleDeg: -90,
      yawDeg: 0,
      turnDegrees: 0,
      distanceMeters: distanceMeters ?? 0,
      instruction: `Walk back toward ${displayName}`
    };
  }

  const dLatM = (lat2 - lat1) * 111320;
  const cosLat = Math.max(0.08, Math.cos(((lat1 + lat2) * 0.5 * Math.PI) / 180));
  const dLngM = (lng2 - lng1) * 111320 * cosLat;
  // Bearing clockwise from True North (0° = North, 90° = East)
  const bearingDeg = ((Math.atan2(dLngM, dLatM) * 180) / Math.PI + 360) % 360;
  const heading = Number.isFinite(Number(trueHeadingDeg)) ? Number(trueHeadingDeg) : 0;
  const relYaw = Math.round(normalizeSignedDeg(bearingDeg - heading));
  const absYaw = Math.abs(relYaw);

  if (absYaw <= 26) {
    return {
      parcelId: targetLand.parcelId || '',
      displayName,
      inView: true,
      isInside: false,
      edge: 'top',
      angleDeg: -90,
      yawDeg: relYaw,
      turnDegrees: absYaw,
      distanceMeters: distanceMeters ?? Math.hypot(dLatM, dLngM),
      instruction: `Walk straight toward ${displayName}`
    };
  }

  const edge = relYaw >= 0 ? 'right' : 'left';
  let instruction = edge === 'right' ? `Turn right toward ${displayName}` : `Turn left toward ${displayName}`;
  if (absYaw >= 125) {
    instruction = edge === 'right' ? `Turn around right to ${displayName}` : `Turn around left to ${displayName}`;
  }

  return {
    parcelId: targetLand.parcelId || '',
    displayName,
    inView: false,
    isInside: false,
    edge,
    angleDeg: edge === 'right' ? 0 : 180,
    yawDeg: relYaw,
    turnDegrees: absYaw,
    distanceMeters: distanceMeters ?? Math.hypot(dLatM, dLngM),
    instruction
  };
}
