import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  AR_MAX_VISIBLE_DISTANCE_FEET,
  AR_MAX_VISIBLE_DISTANCE_METERS
} from '../../../shared/constants.mjs';
import { buildParcelShareUrl } from '../../../shared/landVolume.mjs';
import {
  computeParcelEdgeDistanceMeters,
  isWithinArCameraVisibilityRange
} from './arLandHelpers.js';
import { buildGoogleMapsLandUrl, resolveLandCoords } from './landMapHelpers.js';
import { resolveParcelVolume } from './landPreviewHelpers.js';
import { METERS_PER_MILE } from './measurementUnits.js';

export { AR_MAX_VISIBLE_DISTANCE_FEET, AR_MAX_VISIBLE_DISTANCE_METERS };

export const DIRECTIONS_MAX_DISTANCE_MILES = 10;
export const DIRECTIONS_MAX_DISTANCE_METERS = DIRECTIONS_MAX_DISTANCE_MILES * METERS_PER_MILE;

/**
 * Returns true only when the user's known distance to a land/object is within
 * the 10-mile (16,093.44 m) directions radius.
 * @param {number | null | undefined} distanceMeters
 * @param {number} [maxMeters]
 * @returns {boolean}
 */
export function isWithinDirectionsRange(
  distanceMeters,
  maxMeters = DIRECTIONS_MAX_DISTANCE_METERS
) {
  if (distanceMeters === null || distanceMeters === undefined || distanceMeters === '') {
    return false;
  }
  const d = Number(distanceMeters);
  const limit = Number(maxMeters);
  return Number.isFinite(d) && d >= 0 && Number.isFinite(limit) && d <= limit;
}

/**
 * Builds the scannable QR code URL for opening a Land directly in
 * mobile directions mode (`?parcel=...&slug=...&directions=1`).
 * When scanned on a phone:
 *  - Within viewing distance (< 300 ft / 91.44 m): launches mobile AR on-screen arrows directly to the land.
 *  - Farther away (>= 300 ft): opens the land view with a central lower "Get Directions" Google Maps button.
 *
 * @param {any} parcel
 * @param {{ origin?: string, pathname?: string }} [options]
 * @returns {string}
 */
export function buildLandDirectionsQrUrl(parcel, { origin, pathname } = {}) {
  const parcelId = String(parcel?.parcelId || '').trim().toUpperCase();
  if (!parcelId) return '';
  const resolvedOrigin =
    origin ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land');
  const resolvedPath =
    pathname ||
    (typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : '/');

  const baseUrl = buildParcelShareUrl({
    origin: resolvedOrigin,
    pathname: resolvedPath,
    parcelId,
    customName: parcel?.customName || '',
    compact: true
  });
  try {
    const u = new URL(baseUrl);
    u.searchParams.set('directions', '1');
    return u.toString();
  } catch {
    return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}directions=1`;
  }
}

/**
 * Evaluates whether a mobile visitor is within AR viewing distance (< 300 ft / 91.44 m)
 * of a land parcel or far away (needing Google Maps directions).
 *
 * @param {{
 *   parcel?: any,
 *   userLocation?: { lat?: number, lng?: number } | null,
 *   maxViewingDistanceMeters?: number
 * }} [options]
 */
export function evaluateMobileLandDirectionsAccess({
  parcel = null,
  userLocation = null,
  maxViewingDistanceMeters = AR_MAX_VISIBLE_DISTANCE_METERS,
  maxDirectionsDistanceMeters = DIRECTIONS_MAX_DISTANCE_METERS
} = {}) {
  const coords = parcel ? resolveLandCoords(parcel) : null;
  const googleMapsUrl = coords ? buildGoogleMapsLandUrl(coords.lat, coords.lng) : '';

  if (
    !parcel ||
    !userLocation ||
    !Number.isFinite(Number(userLocation.lat)) ||
    !Number.isFinite(Number(userLocation.lng))
  ) {
    return {
      status: 'unknown',
      withinViewingDistance: false,
      withinDirectionsRange: false,
      isFar: false,
      edgeDistanceMeters: null,
      googleMapsUrl
    };
  }

  const uLat = Number(userLocation.lat);
  const uLng = Number(userLocation.lng);
  const vol = resolveParcelVolume(parcel);

  let edgeDistanceMeters = Number.POSITIVE_INFINITY;
  if (vol) {
    edgeDistanceMeters = computeParcelEdgeDistanceMeters(uLat, uLng, vol);
  }
  if (!Number.isFinite(edgeDistanceMeters) && coords) {
    edgeDistanceMeters = haversineMeters(uLat, uLng, coords.lat, coords.lng);
  }

  if (!Number.isFinite(edgeDistanceMeters)) {
    return {
      status: 'unknown',
      withinViewingDistance: false,
      withinDirectionsRange: false,
      isFar: false,
      edgeDistanceMeters: null,
      googleMapsUrl
    };
  }

  const withinViewingDistance = isWithinArCameraVisibilityRange(
    edgeDistanceMeters,
    maxViewingDistanceMeters
  );
  const withinDirectionsRange = isWithinDirectionsRange(
    edgeDistanceMeters,
    maxDirectionsDistanceMeters
  );

  return {
    status: withinViewingDistance ? 'within_viewing_distance' : 'far',
    withinViewingDistance,
    withinDirectionsRange,
    isFar: !withinViewingDistance,
    edgeDistanceMeters: Number(edgeDistanceMeters.toFixed(2)),
    googleMapsUrl
  };
}
