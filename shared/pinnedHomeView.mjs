import { haversineMeters } from './chatPolicy.mjs';

export const DEFAULT_HOME_3D_ZOOM = 16.5;
export const DEFAULT_HOME_2D_ZOOM = 16;
export const DEFAULT_HOME_VIEW_DRIFT_METERS = 360;

const VALID_VIEW_MODES = new Set(['isometric', '3d', '2d']);
const MAX_PINNED_AT_LEN = 40;
const MAX_STORED_JSON_LEN = 512;

export function isFiniteHomeCoord(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return false;
  if (Math.abs(la) < 1e-6 && Math.abs(ln) < 1e-6) return false;
  return true;
}

function normalizeBearingDeg(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  let b = (((n + 180) % 360) + 360) % 360 - 180;
  if (Object.is(b, -0) || Math.abs(b) < 0.05) b = 0;
  return Number(b.toFixed(1));
}

function shortestBearingDeltaDeg(a, b) {
  const diff = Math.abs(normalizeBearingDeg(a) - normalizeBearingDeg(b));
  return diff > 180 ? 360 - diff : diff;
}

function normalizePinnedAt(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().slice(0, MAX_PINNED_AT_LEN);
  if (!trimmed) return '';
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : '';
}

/**
 * Returns default pitch, bearing, and zoom for a map view mode.
 *
 * @param {string} [viewMode]
 */
export function getDefaultHomeCameraAngles(viewMode = 'isometric') {
  const mode = VALID_VIEW_MODES.has(viewMode) ? viewMode : 'isometric';
  if (mode === '2d') {
    return { viewMode: '2d', zoom: DEFAULT_HOME_2D_ZOOM, pitch: 0, bearing: 0 };
  }
  if (mode === '3d') {
    return { viewMode: '3d', zoom: DEFAULT_HOME_3D_ZOOM, pitch: 56, bearing: -35 };
  }
  return { viewMode: 'isometric', zoom: DEFAULT_HOME_3D_ZOOM, pitch: 52, bearing: -45 };
}

/**
 * Validates and normalizes a saved/pinned Home camera view snapshot.
 *
 * @param {any} raw
 * @returns {{
 *   lat: number,
 *   lng: number,
 *   zoom: number,
 *   pitch: number,
 *   bearing: number,
 *   viewMode: 'isometric' | '3d' | '2d',
 *   source: 'pinned' | 'user_location' | 'initial',
 *   pinnedAt: string
 * } | null}
 */
export function normalizePinnedHomeView(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!isFiniteHomeCoord(raw.lat, raw.lng)) return null;
  const viewMode = /** @type {'isometric' | '3d' | '2d'} */ (
    VALID_VIEW_MODES.has(String(raw.viewMode || '')) ? String(raw.viewMode) : 'isometric'
  );
  const defaults = getDefaultHomeCameraAngles(viewMode);
  const rawZoom = raw.zoom !== undefined && raw.zoom !== null ? Number(raw.zoom) : NaN;
  const zoom = Number.isFinite(rawZoom)
    ? Number(Math.max(1, Math.min(22, rawZoom)).toFixed(2))
    : defaults.zoom;
  const rawPitch = raw.pitch !== undefined && raw.pitch !== null ? Number(raw.pitch) : NaN;
  const pitch =
    viewMode === '2d'
      ? 0
      : Number.isFinite(rawPitch)
      ? Number(Math.max(0, Math.min(68, rawPitch)).toFixed(1))
      : defaults.pitch;
  const rawBearing = raw.bearing !== undefined && raw.bearing !== null ? Number(raw.bearing) : NaN;
  const bearing =
    viewMode === '2d'
      ? 0
      : Number.isFinite(rawBearing)
      ? normalizeBearingDeg(rawBearing)
      : defaults.bearing;
  const source =
    raw.source === 'user_location' || raw.source === 'initial' ? raw.source : 'pinned';
  return {
    lat: Number(Number(raw.lat).toFixed(6)),
    lng: Number(Number(raw.lng).toFixed(6)),
    zoom,
    pitch,
    bearing,
    viewMode,
    source,
    pinnedAt: normalizePinnedAt(raw.pinnedAt)
  };
}

/**
 * Parses a stored JSON column (`users.pinned_home_view_json`) into a normalized pinned view or null.
 *
 * @param {any} rawJson
 */
export function parseStoredPinnedHomeView(rawJson) {
  if (!rawJson) return null;
  if (typeof rawJson === 'object') {
    const normalized = normalizePinnedHomeView({ ...rawJson, source: 'pinned' });
    return normalized ? { ...normalized, source: 'pinned' } : null;
  }
  if (typeof rawJson !== 'string') return null;
  const trimmed = rawJson.trim();
  if (!trimmed || trimmed.length > MAX_STORED_JSON_LEN) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const normalized = normalizePinnedHomeView(parsed);
    return normalized ? { ...normalized, source: 'pinned' } : null;
  } catch {
    return null;
  }
}

/**
 * Validates and serializes a user's pinned Home view payload for DB storage.
 * Pass `null` (or empty string `""`) to clear/unpin.
 *
 * @param {any} raw
 * @param {{ nowIso?: string }} [opts]
 * @returns {{ ok: boolean, value: ReturnType<typeof normalizePinnedHomeView>, json: string, error?: string }}
 */
export function serializePinnedHomeView(raw, { nowIso = '' } = {}) {
  if (raw === null || raw === '') {
    return { ok: true, value: null, json: '' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ok: false,
      value: null,
      json: '',
      error: 'Pinned Home view must be a valid camera snapshot object or null.'
    };
  }
  const normalized = normalizePinnedHomeView({
    ...raw,
    source: 'pinned',
    pinnedAt: normalizePinnedAt(raw.pinnedAt) || normalizePinnedAt(nowIso) || new Date().toISOString()
  });
  if (!normalized) {
    return {
      ok: false,
      value: null,
      json: '',
      error: 'Pinned Home view requires valid non-zero latitude and longitude.'
    };
  }
  const canonical = {
    lat: normalized.lat,
    lng: normalized.lng,
    zoom: normalized.zoom,
    pitch: normalized.pitch,
    bearing: normalized.bearing,
    viewMode: normalized.viewMode,
    source: /** @type {'pinned'} */ ('pinned'),
    pinnedAt: normalized.pinnedAt
  };
  return { ok: true, value: canonical, json: JSON.stringify(canonical) };
}

/**
 * Returns true if two camera snapshots represent practically the same view.
 *
 * @param {any} a
 * @param {any} b
 */
export function isSameHomeCameraView(a, b) {
  const na = normalizePinnedHomeView(a);
  const nb = normalizePinnedHomeView(b);
  if (!na || !nb) return false;
  if (na.viewMode !== nb.viewMode) return false;
  const distM = haversineMeters(na.lat, na.lng, nb.lat, nb.lng);
  if (distM > 8) return false;
  if (Math.abs(na.zoom - nb.zoom) > 0.18) return false;
  if (Math.abs(na.pitch - nb.pitch) > 3) return false;
  if (shortestBearingDeltaDeg(na.bearing, nb.bearing) > 4) return false;
  return true;
}

/**
 * Resolves the newer of two normalized pinned Home views using `pinnedAt` (remote wins ties).
 *
 * @param {any} localView
 * @param {any} remoteView
 */
export function pickNewerPinnedHomeView(localView, remoteView) {
  const local = normalizePinnedHomeView(localView);
  const remote = normalizePinnedHomeView(remoteView);
  if (!local && !remote) return null;
  if (!local) return { ...remote, source: 'pinned' };
  if (!remote) return { ...local, source: 'pinned' };
  const localMs = local.pinnedAt ? Date.parse(local.pinnedAt) : 0;
  const remoteMs = remote.pinnedAt ? Date.parse(remote.pinnedAt) : 0;
  if (Number.isFinite(localMs) && Number.isFinite(remoteMs) && localMs > remoteMs) {
    return { ...local, source: 'pinned' };
  }
  return { ...remote, source: 'pinned' };
}

/**
 * Resolves the exact target camera when the user clicks Home:
 * 1. User's explicitly pinned Home view (exact lat/lng/zoom/pitch/bearing/viewMode).
 * 2. User's live GPS location pin (`userLocation`) at clean Home framing.
 * 3. Captured initial home view (`initialHomeView`) when GPS is unavailable.
 * 4. `null` (caller falls back to `computeClosestLandsPerimeterFit`).
 *
 * @param {{
 *   pinnedHomeView?: any,
 *   userLocation?: { lat: number, lng: number } | null,
 *   initialHomeView?: any,
 *   viewMode?: string
 * }} [opts]
 */
export function resolveHomeViewTarget({
  pinnedHomeView = null,
  userLocation = null,
  initialHomeView = null,
  viewMode = 'isometric'
} = {}) {
  const pinned = normalizePinnedHomeView(pinnedHomeView);
  if (pinned && pinned.source === 'pinned') {
    return pinned;
  }
  if (userLocation && isFiniteHomeCoord(userLocation.lat, userLocation.lng)) {
    const defaults = getDefaultHomeCameraAngles(viewMode);
    return {
      lat: Number(Number(userLocation.lat).toFixed(6)),
      lng: Number(Number(userLocation.lng).toFixed(6)),
      zoom: defaults.zoom,
      pitch: defaults.pitch,
      bearing: defaults.bearing,
      viewMode: /** @type {'isometric' | '3d' | '2d'} */ (defaults.viewMode),
      source: 'user_location',
      pinnedAt: ''
    };
  }
  const initial = normalizePinnedHomeView(initialHomeView);
  if (initial) {
    return { ...initial, source: 'initial' };
  }
  return null;
}

/**
 * Resolves whether the map camera is currently showing the user's Home neighborhood view
 * (where lands within 4 city blocks keep thin crisp outlines & visible labels).
 * Also returns the geographic anchor point used to measure the 4-block radius.
 *
 * @param {{
 *   mapCenter?: { lat: number, lng: number } | null,
 *   mapPitch?: number,
 *   pinnedHomeView?: any,
 *   userLocation?: { lat: number, lng: number } | null,
 *   initialHomeView?: any,
 *   selectedParcelId?: string,
 *   drawMode?: boolean,
 *   hasActiveDrafts?: boolean,
 *   maxDriftMeters?: number
 * }} [opts]
 * @returns {{ active: boolean, anchor: { lat: number, lng: number, source: string } | null }}
 */
export function resolveActiveHomeViewState({
  mapCenter = null,
  mapPitch = 0,
  pinnedHomeView = null,
  userLocation = null,
  initialHomeView = null,
  selectedParcelId = '',
  drawMode = false,
  hasActiveDrafts = false,
  maxDriftMeters = DEFAULT_HOME_VIEW_DRIFT_METERS
} = {}) {
  if (Number(mapPitch) < 2 || selectedParcelId || drawMode || hasActiveDrafts) {
    return { active: false, anchor: null };
  }
  const hasCenter = Boolean(mapCenter && isFiniteHomeCoord(mapCenter.lat, mapCenter.lng));
  const limitM = Math.max(85, Number(maxDriftMeters) || DEFAULT_HOME_VIEW_DRIFT_METERS);

  const pinned = normalizePinnedHomeView(pinnedHomeView);
  if (pinned && pinned.source === 'pinned') {
    if (
      !hasCenter ||
      haversineMeters(pinned.lat, pinned.lng, Number(mapCenter.lat), Number(mapCenter.lng)) <= limitM
    ) {
      return { active: true, anchor: { lat: pinned.lat, lng: pinned.lng, source: 'pinned' } };
    }
  }

  if (userLocation && isFiniteHomeCoord(userLocation.lat, userLocation.lng)) {
    const uLat = Number(userLocation.lat);
    const uLng = Number(userLocation.lng);
    if (
      !hasCenter ||
      haversineMeters(uLat, uLng, Number(mapCenter.lat), Number(mapCenter.lng)) <= limitM
    ) {
      return { active: true, anchor: { lat: uLat, lng: uLng, source: 'user_location' } };
    }
  }

  const initial = normalizePinnedHomeView(initialHomeView);
  if (initial) {
    if (
      !hasCenter ||
      haversineMeters(initial.lat, initial.lng, Number(mapCenter.lat), Number(mapCenter.lng)) <= limitM
    ) {
      return { active: true, anchor: { lat: initial.lat, lng: initial.lng, source: 'initial' } };
    }
  }

  return { active: false, anchor: null };
}
