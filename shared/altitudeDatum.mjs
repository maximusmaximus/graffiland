/**
 * Shared vertical datum & EGM96 geoid undulation helpers for SPRAY.LAND AR elevation.
 *
 * Background:
 * - Android Chrome Geolocation (`Location.getAltitude()`) reports WGS84 ellipsoidal height (h).
 * - iOS Safari / CoreLocation (`CLLocation.altitude`) reports orthometric Mean Sea Level height (H ≈ EGM96).
 * - Terrain DEM APIs (e.g. Open-Meteo elevation) report orthometric MSL height (H ≈ EGM96).
 * - Relationship: H_MSL = h_WGS84 - N(lat, lng), where N is the EGM96 geoid undulation in meters.
 *   (For example in Northern California, N ≈ -30 m, so an Android reading of 36 m equals ~66 m MSL.)
 *
 * This lightweight 15° lat × 15° lng bilinear EGM96 grid removes large cross-platform datum jumps
 * (~25–95 m) with zero external dependencies or network latency across Browser, Node, and Workers.
 */

export const STANDARD_FLOOR_HEIGHT_METERS = 3.2; // ~10.5 ft typical residential/commercial story
export const MIN_MANUAL_FLOOR_OFFSET_METERS = -64; // 20 floors below
export const MAX_MANUAL_FLOOR_OFFSET_METERS = 128; // 40 floors above
export const VERTICAL_RELATION_THRESHOLD_METERS = 1.8; // ~5.9 ft before treating as separate floor

// 13 latitude rows: +90, +75, +60, +45, +30, +15, 0, -15, -30, -45, -60, -75, -90
// 24 longitude cols: -180, -165, -150, -135, -120, -105, -90, -75, -60, -45, -30, -15,
//                      0,  +15,  +30,  +45,  +60,  +75, +90, +105, +120, +135, +150, +165
const EGM96_GRID_15DEG = [
  // +90°
  [14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14, 14],
  // +75°
  [1, 3, 2, -2, -5, -11, -13, -7, 8, 29, 44, 49, 44, 34, 22, 13, 4, -5, -9, -7, -2, 0, 0, -1],
  // +60°
  [6, 13, 14, 2, -16, -29, -42, -41, -14, 21, 50, 62, 46, 29, 17, 7, -7, -22, -29, -26, -16, -2, 11, 14],
  // +45°
  [-4, -2, -10, -21, -21, -15, -31, -33, -24, 14, 44, 52, 47, 42, 31, 10, -17, -34, -40, -34, -18, 12, 27, 13],
  // +30°
  [-11, -12, -14, -30, -37, -18, -26, -34, -40, -17, 16, 36, 33, 25, 16, -4, -31, -48, -32, -30, 0, 29, 32, 6],
  // +15°
  [4, -3, 11, -17, -33, -20, -4, -26, -45, -24, 5, 22, 23, 16, -2, -28, -58, -81, -55, -25, 18, 43, 30, 12],
  // 0°
  [19, 15, 7, -4, -16, -12, 5, 15, -14, -18, 6, 15, 18, 7, -10, -34, -64, -89, -51, 9, 49, 69, 55, 31],
  // -15°
  [37, 22, 7, 2, -6, -9, -2, 25, 16, -10, -4, 9, 15, 19, 8, -11, -33, -44, -21, 20, 46, 61, 61, 48],
  // -30°
  [35, 12, -2, -5, -10, -10, -4, 16, 8, -6, -8, 10, 22, 28, 22, 16, 1, -10, -12, -14, -8, 13, 31, 42],
  // -45°
  [8, -6, -14, -17, -17, -15, -7, 8, 9, 6, 10, 21, 27, 30, 34, 38, 26, 4, -17, -28, -22, -2, 13, 16],
  // -60°
  [-24, -29, -31, -29, -25, -19, -9, 3, 11, 14, 18, 20, 22, 24, 25, 22, 10, -8, -25, -36, -37, -30, -24, -23],
  // -75°
  [-51, -52, -48, -41, -33, -24, -15, -6, 0, 5, 9, 12, 14, 15, 13, 8, -1, -12, -22, -31, -39, -45, -49, -51],
  // -90°
  [-30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30, -30]
];

/**
 * Estimates EGM96 geoid undulation N(lat, lng) in meters using bilinear interpolation.
 * Formula: H_MSL = h_WGS84 - N(lat, lng).
 *
 * @param {number} lat
 * @param {number} lng
 * @returns {number | null}
 */
export function estimateEgm96UndulationMeters(lat, lng) {
  const safeLat = Number(lat);
  const safeLng = Number(lng);
  if (!Number.isFinite(safeLat) || !Number.isFinite(safeLng)) return null;

  const clampedLat = Math.max(-90, Math.min(90, safeLat));
  // Wrap longitude into [-180, 180)
  const wrappedLng = ((((safeLng + 180) % 360) + 360) % 360) - 180;

  const rowF = (90 - clampedLat) / 15;
  const r0 = Math.max(0, Math.min(12, Math.floor(rowF)));
  const r1 = Math.max(0, Math.min(12, r0 + 1));
  const fr = r1 === r0 ? 0 : rowF - r0;

  const colF = (wrappedLng + 180) / 15;
  const c0 = ((Math.floor(colF) % 24) + 24) % 24;
  const c1 = (c0 + 1) % 24;
  const fc = colF - Math.floor(colF);

  const v00 = EGM96_GRID_15DEG[r0][c0];
  const v01 = EGM96_GRID_15DEG[r0][c1];
  const v10 = EGM96_GRID_15DEG[r1][c0];
  const v11 = EGM96_GRID_15DEG[r1][c1];

  const top = v00 + (v01 - v00) * fc;
  const bot = v10 + (v11 - v10) * fc;
  return Number((top + (bot - top) * fr).toFixed(2));
}

/**
 * Normalizes a vertical datum identifier string into canonical form.
 * @param {any} raw
 * @returns {'wgs84' | 'egm96' | 'unknown'}
 */
export function canonicalAltitudeDatum(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase();
  if (!s) return 'unknown';
  if (s === 'wgs84' || s === 'android-wgs84' || s === 'ellipsoidal') return 'wgs84';
  if (
    s === 'egm96' ||
    s === 'msl' ||
    s === 'orthometric' ||
    s === 'ios-msl' ||
    s === 'android-wgs84-corrected' ||
    s === 'terrain-dem' ||
    s === 'manual'
  ) {
    return 'egm96';
  }
  return 'unknown';
}

/**
 * Infers the vertical datum returned by browser `navigator.geolocation` `coords.altitude`.
 * - iOS / iPadOS (and macOS CoreLocation Safari) report orthometric MSL (~EGM96).
 * - Android browsers report WGS84 ellipsoidal height via `Location.getAltitude()`.
 *
 * @param {string} [userAgent]
 * @returns {'wgs84' | 'egm96' | 'unknown'}
 */
export function detectBrowserAltitudeDatum(userAgent = '') {
  const ua = String(
    userAgent || (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '')
  );
  if (!ua) return 'unknown';
  if (/android/i.test(ua)) return 'wgs84';
  if (/iphone|ipad|ipod/i.test(ua)) return 'egm96';
  // iPadOS 13+ desktop UA reports Macintosh + Safari + touch; macOS Safari also uses CoreLocation MSL
  if (/macintosh/i.test(ua) && /safari/i.test(ua) && !/chrome|chromium|firefox|edg/i.test(ua)) {
    return 'egm96';
  }
  return 'unknown';
}

/**
 * Converts a device GPS altitude into an EGM96 / Mean Sea Level (MSL) altitude estimate.
 *
 * @param {{
 *   altitude?: number | null,
 *   lat?: number | null,
 *   lng?: number | null,
 *   datum?: string,
 *   userAgent?: string
 * }} [params]
 * @returns {{
 *   altitudeMslM: number | null,
 *   rawAltitudeM: number | null,
 *   datum: 'wgs84' | 'egm96' | 'unknown',
 *   source: string,
 *   geoidOffsetM: number | null,
 *   normalized: boolean
 * }}
 */
export function normalizeAltitudeToMsl({
  altitude = null,
  lat = null,
  lng = null,
  datum = '',
  userAgent = ''
} = {}) {
  const rawAlt =
    altitude !== null && altitude !== undefined && Number.isFinite(Number(altitude))
      ? Number(altitude)
      : null;
  const resolvedDatum =
    canonicalAltitudeDatum(datum) !== 'unknown'
      ? canonicalAltitudeDatum(datum)
      : detectBrowserAltitudeDatum(userAgent);
  const geoidOffsetM = estimateEgm96UndulationMeters(lat, lng);

  if (rawAlt === null) {
    return {
      altitudeMslM: null,
      rawAltitudeM: null,
      datum: resolvedDatum,
      source: 'unavailable',
      geoidOffsetM,
      normalized: false
    };
  }

  if (resolvedDatum === 'wgs84' && geoidOffsetM !== null) {
    return {
      altitudeMslM: Number((rawAlt - geoidOffsetM).toFixed(2)),
      rawAltitudeM: Number(rawAlt.toFixed(2)),
      datum: 'wgs84',
      source: 'android-wgs84-corrected',
      geoidOffsetM,
      normalized: true
    };
  }

  if (resolvedDatum === 'egm96') {
    const rawStr = String(datum || '').trim().toLowerCase();
    const source =
      rawStr === 'terrain-dem' || rawStr === 'manual' || rawStr === 'android-wgs84-corrected'
        ? rawStr
        : 'ios-msl';
    return {
      altitudeMslM: Number(rawAlt.toFixed(2)),
      rawAltitudeM: Number(rawAlt.toFixed(2)),
      datum: 'egm96',
      source,
      geoidOffsetM,
      normalized: true
    };
  }

  return {
    altitudeMslM: Number(rawAlt.toFixed(2)),
    rawAltitudeM: Number(rawAlt.toFixed(2)),
    datum: 'unknown',
    source: 'device-sensor',
    geoidOffsetM,
    normalized: false
  };
}

/**
 * Formats a relative vertical land offset (`deltaYMeters = landFloor - viewerFloor`) into
 * concise plain-English floor & elevation labels for AR HUD chips and guidance cues.
 *
 * Negative `deltaYMeters` means the land is BELOW the viewer (e.g. viewer is upstairs).
 * Positive `deltaYMeters` means the land is ABOVE the viewer (e.g. viewer is downstairs).
 *
 * @param {number} deltaYMeters
 * @param {'imperial' | 'metric'} [unitSystem]
 * @param {number} [floorHeightMeters]
 */
export function formatVerticalOffsetLabel(
  deltaYMeters = 0,
  unitSystem = 'imperial',
  floorHeightMeters = STANDARD_FLOOR_HEIGHT_METERS
) {
  const dy = Number.isFinite(Number(deltaYMeters)) ? Number(deltaYMeters) : 0;
  const absDy = Math.abs(dy);
  const storyM = Math.max(2.2, Number(floorHeightMeters) || STANDARD_FLOOR_HEIGHT_METERS);
  const distText =
    unitSystem === 'metric'
      ? `${absDy >= 10 ? Math.round(absDy) : Number(absDy.toFixed(1))} m`
      : `${Math.round(absDy * 3.28084)} ft`;

  if (absDy < VERTICAL_RELATION_THRESHOLD_METERS) {
    const hasFineOffset = absDy >= 0.25;
    return {
      relation: 'same',
      floors: 0,
      signedMeters: Number(dy.toFixed(2)),
      distanceText: hasFineOffset ? `${dy > 0 ? '+' : '−'}${distText}` : '0',
      shortBadge: hasFineOffset ? `${dy > 0 ? '↑' : '↓'} ${distText}` : 'Same floor',
      fullBadge: hasFineOffset
        ? `Land ${dy > 0 ? 'up' : 'down'} ${distText}`
        : 'Same floor',
      lookCue: ''
    };
  }

  const floors = Math.max(1, Math.round(absDy / storyM));
  const floorWord = floors === 1 ? 'floor' : 'floors';
  if (dy < 0) {
    return {
      relation: 'below',
      floors,
      signedMeters: Number(dy.toFixed(2)),
      distanceText: `~${distText}`,
      shortBadge: `↓ ${floors}F below`,
      fullBadge: `↓ ${floors} ${floorWord} below · ~${distText}`,
      lookCue: `↓ Look down · ${floors}F below`
    };
  }
  return {
    relation: 'above',
    floors,
    signedMeters: Number(dy.toFixed(2)),
    distanceText: `~${distText}`,
    shortBadge: `↑ ${floors}F above`,
    fullBadge: `↑ ${floors} ${floorWord} above · ~${distText}`,
    lookCue: `↑ Look up · ${floors}F above`
  };
}
