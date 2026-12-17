import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  formatDimensionTriple,
  formatDistance,
  formatLandDimensionsWithUnits
} from './measurementUnits.js';

/**
 * Resolve the geographic center coordinates for a land parcel record.
 * @param {any} parcel
 * @returns {{ lat: number, lng: number } | null}
 */
export function resolveLandCoords(parcel) {
  if (!parcel || typeof parcel !== 'object') return null;

  const candidates = [
    [parcel.volume?.centerLat, parcel.volume?.centerLng],
    [parcel.centerLat, parcel.centerLng],
    [parcel.bounds?.center?.[0], parcel.bounds?.center?.[1]]
  ];

  for (const [rawLat, rawLng] of candidates) {
    if (rawLat === null || rawLat === undefined || rawLat === '') continue;
    if (rawLng === null || rawLng === undefined || rawLng === '') continue;
    const lat = Number(rawLat);
    const lng = Number(rawLng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { lat, lng };
    }
  }

  if (Array.isArray(parcel.bounds?.sw) && Array.isArray(parcel.bounds?.ne)) {
    const swLat = Number(parcel.bounds.sw[0]);
    const swLng = Number(parcel.bounds.sw[1]);
    const neLat = Number(parcel.bounds.ne[0]);
    const neLng = Number(parcel.bounds.ne[1]);
    if (
      Number.isFinite(swLat) &&
      Number.isFinite(swLng) &&
      Number.isFinite(neLat) &&
      Number.isFinite(neLng)
    ) {
      return { lat: (swLat + neLat) / 2, lng: (swLng + neLng) / 2 };
    }
  }

  return null;
}

/**
 * Build a Google Maps directions/location URL for a land coordinate.
 * @param {number | string | null | undefined} lat
 * @param {number | string | null | undefined} lng
 * @returns {string}
 */
export function buildGoogleMapsLandUrl(lat, lng) {
  if (lat === null || lat === undefined || lat === '') return '';
  if (lng === null || lng === undefined || lng === '') return '';
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return '';
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
    `${nLat.toFixed(6)},${nLng.toFixed(6)}`
  )}`;
}

/**
 * Format a distance in meters for compact mobile pills in the target unit system.
 * @param {number | null | undefined} meters
 * @param {'imperial' | 'metric'} [unitSystem='metric']
 * @returns {string}
 */
export function formatDistanceMeters(meters, unitSystem = 'metric') {
  return formatDistance(meters, unitSystem);
}

/**
 * Format how much time remains before a land lease expires (or permanent status).
 * @param {any} parcel
 * @param {number} [nowMs]
 * @returns {{
 *   state: 'expired' | 'expiring-soon' | 'expiring' | 'dormant' | 'permanent',
 *   urgent: boolean,
 *   badgeText: string,
 *   detailText: string,
 *   remainingMs: number | null,
 *   expiresAtText: string
 * }}
 */
export function formatLandExpiration(parcel, nowMs = Date.now()) {
  const status = String(parcel?.stewardStatus || '').toLowerCase();
  const rawLeaseExpires = parcel?.leaseExpiresAt || parcel?.lease_expires_at || '';
  const rawInactivityExpires =
    parcel?.inactivityExpiresAt || parcel?.inactivity_expires_at || '';
  const parsedLease = rawLeaseExpires ? Date.parse(String(rawLeaseExpires)) : NaN;
  const parsedInactivity = rawInactivityExpires ? Date.parse(String(rawInactivityExpires)) : NaN;

  const isLeaseBound =
    status === 'dormant' ||
    status === 'expired' ||
    (status !== 'awakened' && Number.isFinite(parsedLease));

  const formatDurationBadge = (diffMs) => {
    const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const mins = totalMinutes % 60;
    if (days >= 1) {
      return hours > 0 ? `${days}d ${hours}h left` : `${days}d left`;
    }
    if (hours >= 1) {
      return mins > 0 ? `${hours}h ${mins}m left` : `${hours}h left`;
    }
    return `${mins}m left`;
  };

  if (isLeaseBound && Number.isFinite(parsedLease)) {
    const diffMs = parsedLease - nowMs;
    const expiresAtText = new Date(parsedLease).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });

    if (diffMs <= 0 || status === 'expired') {
      return {
        state: 'expired',
        urgent: true,
        badgeText: 'Expired',
        detailText: `72h agent window expired ${expiresAtText} — archived & open to reclaim`,
        remainingMs: 0,
        expiresAtText
      };
    }

    const badgeText = formatDurationBadge(diffMs);
    const urgent = diffMs <= 24 * 60 * 60 * 1000;
    return {
      state: urgent ? 'expiring-soon' : 'expiring',
      urgent,
      badgeText,
      detailText: `72h agent limit — expires ${expiresAtText} unless a human visits in person on Mobile AR (add art to permanently own, or check in; archived & recycled if unvisited)`,
      remainingMs: diffMs,
      expiresAtText
    };
  }

  if (status === 'dormant') {
    return {
      state: 'dormant',
      urgent: false,
      badgeText: '72h agent window',
      detailText:
        'Awaiting a verified in-person human visit on Mobile AR within 72h (archived & recycled if unvisited)',
      remainingMs: null,
      expiresAtText: ''
    };
  }

  if (Number.isFinite(parsedInactivity)) {
    const diffMs = parsedInactivity - nowMs;
    const expiresAtText = new Date(parsedInactivity).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });

    if (diffMs <= 0 || status === 'archived') {
      return {
        state: 'expired',
        urgent: true,
        badgeText: 'Archived',
        detailText: `28-day window elapsed ${expiresAtText} — archived & open to reclaim`,
        remainingMs: 0,
        expiresAtText
      };
    }

    const badgeText = formatDurationBadge(diffMs);
    const urgent = diffMs <= 3 * 60 * 60 * 1000 || diffMs <= 24 * 60 * 60 * 1000;
    const neverVisitedInPerson =
      parcel?.hadHumanInteraction === false || Number(parcel?.had_human_interaction) === 0;
    return {
      state: urgent ? 'expiring-soon' : 'expiring',
      urgent,
      badgeText,
      detailText: neverVisitedInPerson
        ? `Land created first — a human must visit in person on Mobile AR and add art before ${expiresAtText} to fully mint & permanently own it (archived & recycled if unvisited)`
        : `28-day activity window — add art in person on Mobile AR to permanently own (no timer), or visit on-site before ${expiresAtText} to extend`,
      remainingMs: diffMs,
      expiresAtText
    };
  }

  return {
    state: 'permanent',
    urgent: false,
    badgeText: 'Permanent',
    detailText: 'Permanently owned — minted with in-person human art (no expiry)',
    remainingMs: null,
    expiresAtText: ''
  };
}

/**
 * Returns true when a land parcel is on a temporary countdown (72h agent lease,
 * 28-day map-made-first window, dormant awaiting first visit, or expired) and
 * still needs in-person human art to become permanent.
 * @param {any} land
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isLandExpiringOrNeedsHumanArt(land, nowMs = Date.now()) {
  if (!land || typeof land !== 'object') return false;
  const state = land.expiration?.state || formatLandExpiration(land, nowMs).state;
  return (
    state === 'expiring' ||
    state === 'expiring-soon' ||
    state === 'expired' ||
    state === 'dormant'
  );
}

/**
 * Canonical color palette distinguishing Permanent lands (human IRL artwork minted)
 * from temporary lands that still need a human to put IRL AR artwork on them.
 */
export const LAND_LIFECYCLE_COLORS = {
  permanent: {
    status: 'permanent',
    label: 'Permanent Land',
    outerColor: '#ff1f8f',
    innerColor: '#ffd6ec',
    borderColor: '#ff1f8f',
    textColor: '#ffe0f0',
    fillRgba: 'rgba(255, 31, 143, 0.16)',
    hex: 0xff1f8f,
    dashed: false
  },
  needsHumanArt: {
    status: 'needs-human-art',
    label: 'Needs Human Art',
    outerColor: '#ff9f1c',
    innerColor: '#ffedd5',
    borderColor: '#ffb703',
    textColor: '#fff1d6',
    fillRgba: 'rgba(255, 159, 28, 0.18)',
    hex: 0xff9f1c,
    dashed: true
  },
  frozen: {
    status: 'frozen',
    label: 'Frozen Land',
    outerColor: '#7dd3fc',
    innerColor: '#e0f2fe',
    borderColor: '#7dd3fc',
    textColor: '#e0f2fe',
    fillRgba: 'rgba(125, 211, 252, 0.18)',
    hex: 0x7dd3fc,
    dashed: false
  }
};

/**
 * Resolve the visual color theme for a Land parcel across 3D map, 2D map,
 * isometric previews, neighbor pointers, and Mobile AR prisms.
 * - Permanent lands (no expiry timer, IRL human art minted) -> Neon Pink (#ff1f8f)
 * - Lands needing human IRL artwork (72h agent or 28d countdown) -> Solar Amber (#ff9f1c)
 * - Frozen lands -> Ice Blue (#7dd3fc)
 * @param {any} parcel
 * @param {{ nowMs?: number, isSelected?: boolean }} [options]
 */
export function resolveLandColorTheme(parcel, { nowMs = Date.now(), isSelected = false } = {}) {
  const isFrozen = Boolean(parcel?.frozen || parcel?.settings?.frozen);
  const expiration = formatLandExpiration(parcel, nowMs);
  const isPermanent = expiration.state === 'permanent';
  const needsHumanArt = !isPermanent;

  const base = isFrozen
    ? LAND_LIFECYCLE_COLORS.frozen
    : needsHumanArt
    ? LAND_LIFECYCLE_COLORS.needsHumanArt
    : LAND_LIFECYCLE_COLORS.permanent;

  return {
    ...base,
    isFrozen,
    isPermanent,
    needsHumanArt,
    expiration,
    outerColor: isSelected ? '#ffd166' : base.outerColor,
    innerColor: isSelected ? '#fff3c4' : base.innerColor,
    baseOuterColor: base.outerColor,
    baseInnerColor: base.innerColor
  };
}

/**
 * Resolves the effective selected minted parcel ID (uppercase) from both `selectedParcelId`
 * and `selectedDraftId` (when selecting an owned land via `owned:<parcelId>`).
 * Returns `''` while an active unminted draft plot is selected so the draft keeps priority.
 */
export function resolveEffectiveSelectedParcelId({
  selectedParcelId = '',
  selectedDraftId = ''
} = {}) {
  const draftStr = String(selectedDraftId || '').trim();
  if (draftStr) {
    if (draftStr.startsWith('owned:')) {
      return draftStr.slice(6).trim().toUpperCase();
    }
    // User explicitly selected an unminted draft plot -> do not steal highlight with an old parcel
    return '';
  }
  return String(selectedParcelId || '').trim().toUpperCase();
}

/**
 * Determines whether a minted land should remain fully lit up (100% opacity, luminous glow,
 * crisp readable label) even while the Mint Land sidebar tab is open:
 * - Always lit when NOT in Mint Land view.
 * - While actively drawing (`drawMode`) or dragging a draft gizmo (`isDraftInteracting`),
 *   existing lands dim to `dimOpacity` (0.25) so the draft plot stands out clearly.
 * - Otherwise, a selected / just-minted land (`isSelectedParcel`) OR a single land viewed
 *   solo on screen with no active drafts (`isSoloInView && !hasActiveDrafts`) stays 100% lit.
 */
export function resolveMintViewLandHighlight({
  isMintLandView = false,
  drawMode = false,
  isDraftInteracting = false,
  hasActiveDrafts = false,
  isSelectedParcel = false,
  isSoloInView = false,
  dimOpacity = 0.25
} = {}) {
  if (!isMintLandView) {
    return { isLit: true, opacity: 1 };
  }
  if (drawMode || isDraftInteracting) {
    return { isLit: false, opacity: dimOpacity };
  }
  if (isSelectedParcel || (isSoloInView && !hasActiveDrafts)) {
    return { isLit: true, opacity: 1 };
  }
  return { isLit: false, opacity: dimOpacity };
}

/**
 * Guarantees that visible lands on screen NEVER fade to zero (losing their boundary or label)
 * in three critical situations:
 * 1. In Mint Land mode (`isMintLandView`), every occupied land in the viewport keeps full
 *    boundary fade (`landAlpha: 1`) and a visible label (`labelAlpha >= 0.92`) so users
 *    drawing or placing new lands can clearly see every no-overlap boundary across the map.
 * 2. Whenever a parcel hosts an actively rendered closest-N 3D model (`hasRenderedModel`),
 *    its boundary and land label stay clearly visible (`>= 0.92`) so a 3D model is never
 *    orphaned on screen without its land boundary and label.
 * 3. At neighborhood/city overview zoom (`mapZoom < 16.0`), visible lands stay >= 0.95.
 */
export function resolveVisibleParcelFadeOverride({
  rawDistFade = null,
  isInViewport = false,
  isMintLandView = false,
  hasRenderedModel = false,
  mapZoom = 17
} = {}) {
  const base = rawDistFade || {
    landAlpha: 1,
    labelAlpha: 1,
    labelScale: 1,
    labelBlurPx: 0,
    isFocused: true
  };
  if (!isInViewport) return base;
  if (isMintLandView) {
    return {
      ...base,
      landAlpha: 1,
      labelAlpha: Math.max(Number(base.labelAlpha) || 0, 0.92),
      labelScale: Math.max(Number(base.labelScale) || 0, 0.94),
      labelBlurPx: 0,
      isFocused: true
    };
  }
  if (hasRenderedModel) {
    return {
      ...base,
      landAlpha: Math.max(Number(base.landAlpha) || 0, 0.92),
      labelAlpha: Math.max(Number(base.labelAlpha) || 0, 0.92),
      labelScale: Math.max(Number(base.labelScale) || 0, 0.94),
      labelBlurPx: 0,
      isFocused: true
    };
  }
  if (Number(mapZoom) < 16.0) {
    return {
      ...base,
      landAlpha: Math.max(Number(base.landAlpha) || 0, 0.95),
      labelAlpha: Math.max(Number(base.labelAlpha) || 0, 0.95),
      isFocused: true
    };
  }
  return base;
}

/**
 * Resolve a soft, much lighter 2D outline style for neighboring lands so users can
 * clearly see nearby parcel footprints without competing visually with the focused land.
 * @param {any} parcel
 * @param {{ isLightMap?: boolean, isExpanded?: boolean, nowMs?: number }} [opts]
 */
export function resolveNeighborLand2dStyle(
  parcel,
  { isLightMap = false, isExpanded = false, nowMs = Date.now() } = {}
) {
  const theme = resolveLandColorTheme(parcel, { nowMs });
  let color;
  if (isLightMap) {
    color = theme.isFrozen ? '#60a5fa' : theme.needsHumanArt ? '#eab308' : '#e879b0';
  } else {
    color = theme.isFrozen ? '#bae6fd' : theme.needsHumanArt ? '#fde6b3' : '#f9b8db';
  }
  return {
    color,
    fillColor: color,
    opacity: isExpanded ? 0.65 : isLightMap ? 0.48 : 0.45,
    weight: isExpanded ? 1.8 : 1.5,
    dashArray: theme.dashed ? '5 4' : undefined,
    fillOpacity: isExpanded ? 0.09 : isLightMap ? 0.06 : 0.045
  };
}

/**
 * Format 3D parcel volume dimensions into a crisp single-line summary.
 * @param {any} parcel
 * @param {'imperial' | 'metric'} [unitSystem='metric']
 * @returns {string}
 */
export function formatLandDimensions(parcel, unitSystem = 'metric') {
  return formatLandDimensionsWithUnits(parcel, unitSystem);
}

/**
 * Format compact W×D×H dimensions without area for dense inline card headers.
 * @param {any} parcel
 * @param {'imperial' | 'metric'} [unitSystem='metric']
 * @returns {string}
 */
export function formatCompactLandSize(parcel, unitSystem = 'metric') {
  const vol = parcel?.volume;
  if (!vol) return '';
  return formatDimensionTriple(vol.widthMeters, vol.depthMeters, vol.heightMeters, unitSystem);
}

/**
 * Format a sculpture's asset format / size metadata for compact cards.
 * @param {any} sculpture
 * @returns {string}
 */
export function formatSculptureAssetMeta(sculpture) {
  if (!sculpture) return '';
  if (sculpture.modelType === 'custom-3d') {
    const fmt = String(sculpture.customModel?.format || '3D').toUpperCase();
    const tris = Number(sculpture.customModel?.triangleCount || 0);
    return tris > 0 ? `${fmt} 3D · ${tris.toLocaleString()} tris` : `${fmt} 3D Model`;
  }
  const count = Number(sculpture.voxelCount || 0);
  return `${count} block${count === 1 ? '' : 's'}`;
}

/**
 * Format a compact short date label for sculpture metadata.
 * @param {string | number | null | undefined} iso
 * @returns {string}
 */
export function formatShortDate(iso) {
  if (!iso) return '';
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return '';
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const ONE_MINUTE_MS = 60 * 1000;
const ONE_HOUR_MS = 60 * ONE_MINUTE_MS;
const ONE_DAY_MS = 24 * ONE_HOUR_MS;
const ONE_WEEK_MS = 7 * ONE_DAY_MS;
const NEW_ART_GRACE_MS = 5 * ONE_MINUTE_MS;

/**
 * Safely parse ISO-8601, SQLite UTC (`YYYY-MM-DD HH:MM:SS`), or epoch timestamp into ms.
 * @param {string | number | Date | null | undefined} value
 * @returns {number | null}
 */
export function parseTimestampMs(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Heuristic: treat 10-digit unix seconds as seconds -> ms
    return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n < 1e11 ? Math.round(n * 1000) : Math.round(n);
  }
  // Normalize SQLite "YYYY-MM-DD HH:MM:SS" to UTC ISO
  const normalized =
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(raw)
      ? `${raw.replace(' ', 'T')}Z`
      : raw;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Format a compact human-readable relative age (`Just now`, `5m ago`, `3h ago`, `2d ago`, `3w ago`, or `Nov 18`).
 * @param {number | string | null | undefined} timestamp
 * @param {number} [nowMs]
 * @returns {string}
 */
export function formatCompactRelativeTime(timestamp, nowMs = Date.now()) {
  const ms = typeof timestamp === 'number' ? parseTimestampMs(timestamp) : parseTimestampMs(timestamp);
  if (ms === null) return '';
  const diffMs = Math.max(0, Number(nowMs || Date.now()) - ms);
  if (diffMs < 45 * 1000) return 'Just now';
  if (diffMs < ONE_HOUR_MS) {
    return `${Math.max(1, Math.floor(diffMs / ONE_MINUTE_MS))}m ago`;
  }
  if (diffMs < ONE_DAY_MS) {
    return `${Math.max(1, Math.floor(diffMs / ONE_HOUR_MS))}h ago`;
  }
  if (diffMs < 14 * ONE_DAY_MS) {
    return `${Math.max(1, Math.floor(diffMs / ONE_DAY_MS))}d ago`;
  }
  if (diffMs < 60 * ONE_DAY_MS) {
    return `${Math.max(2, Math.floor(diffMs / ONE_WEEK_MS))}w ago`;
  }
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Resolve the most recent activity timestamp (ms) for a sculpture.
 * @param {any} sculpture
 * @returns {number | null}
 */
export function resolveSculptureActivityMs(sculpture) {
  if (!sculpture || typeof sculpture !== 'object') return null;
  const candidates = [
    parseTimestampMs(sculpture.updatedAt),
    parseTimestampMs(sculpture.createdAt),
    parseTimestampMs(sculpture.mintedAt),
    parseTimestampMs(sculpture.placedAt)
  ].filter((t) => t !== null);
  return candidates.length > 0 ? Math.max(...candidates) : null;
}

/**
 * Resolve recency metadata for a land parcel combining its creation/update timestamps
 * with its newest nested artwork timestamp.
 * @param {any} parcel
 * @param {any[]} [sculptures]
 * @param {number} [nowMs]
 */
export function resolveLandActivityMeta(parcel, sculptures = [], nowMs = Date.now()) {
  const createdCandidates = [
    parseTimestampMs(parcel?.mintedAt),
    parseTimestampMs(parcel?.createdAt)
  ].filter((t) => t !== null);
  const createdMs = createdCandidates.length > 0 ? Math.min(...createdCandidates) : null;

  const updatedCandidates = [
    parseTimestampMs(parcel?.latestAt),
    parseTimestampMs(parcel?.lastActivityAt),
    parseTimestampMs(parcel?.updatedAt),
    parseTimestampMs(parcel?.awakenedAt)
  ].filter((t) => t !== null);
  const updatedMs = updatedCandidates.length > 0 ? Math.max(...updatedCandidates) : null;

  let latestSculpture = null;
  let latestSculptureMs = null;
  for (const sc of sculptures || []) {
    const scMs = resolveSculptureActivityMs(sc);
    if (scMs !== null && (latestSculptureMs === null || scMs > latestSculptureMs)) {
      latestSculptureMs = scMs;
      latestSculpture = sc;
    }
  }

  const allMs = [createdMs, updatedMs, latestSculptureMs].filter((t) => t !== null);
  const recentActivityMs = allMs.length > 0 ? Math.max(...allMs) : null;

  let recentActivityKind = '';
  let recentActivitySummary = '';
  if (recentActivityMs !== null) {
    if (
      latestSculptureMs !== null &&
      latestSculptureMs >= recentActivityMs - 1000 &&
      (createdMs === null || latestSculptureMs > createdMs + NEW_ART_GRACE_MS)
    ) {
      recentActivityKind = 'new-art';
      recentActivitySummary = 'New art';
    } else if (createdMs !== null && recentActivityMs <= createdMs + NEW_ART_GRACE_MS) {
      recentActivityKind = 'new-land';
      recentActivitySummary = 'Minted';
    } else {
      recentActivityKind = 'updated';
      recentActivitySummary = 'Updated';
    }
  }

  const ageMs = recentActivityMs !== null ? Math.max(0, Number(nowMs || Date.now()) - recentActivityMs) : null;
  return {
    createdMs,
    latestSculptureMs,
    latestSculptureId: latestSculpture?.id || '',
    latestSculptureTitle: String(latestSculpture?.title || '').trim(),
    recentActivityMs,
    recentActivityKind,
    recentActivitySummary,
    recentActivityLabel: formatCompactRelativeTime(recentActivityMs, nowMs),
    isActiveToday: ageMs !== null && ageMs <= ONE_DAY_MS,
    isActiveThisWeek: ageMs !== null && ageMs <= ONE_WEEK_MS
  };
}

/**
 * Group sculptures under their respective lands, compute distances from user GPS,
 * attach expiration & recency metadata and Google Maps links, and return nearest/all/recent views.
 * @param {{
 *   parcels?: any[],
 *   sculptures?: any[],
 *   location?: { lat: number, lng: number } | null,
 *   filterMode?: 'nearby' | 'all' | 'recent',
 *   radiusMeters?: number,
 *   nowMs?: number,
 *   unitSystem?: 'imperial' | 'metric'
 * }} options
 */
export function groupNearestLandsWithSculptures({
  parcels = [],
  sculptures = [],
  location = null,
  filterMode = 'nearby',
  radiusMeters = 5000,
  nowMs = Date.now(),
  unitSystem = 'metric'
} = {}) {
  const hasLocation =
    Boolean(location) &&
    Number.isFinite(Number(location?.lat)) &&
    Number.isFinite(Number(location?.lng));
  const userLat = hasLocation ? Number(location.lat) : 0;
  const userLng = hasLocation ? Number(location.lng) : 0;

  /** @type {Map<string, any[]>} */
  const sculpturesByParcel = new Map();
  for (const sc of sculptures || []) {
    if (!sc) continue;
    const pid = String(sc.parcelId || '').trim() || `UNASSIGNED-${sc.id || '0'}`;
    const scLat = Number(sc.lat);
    const scLng = Number(sc.lng);
    const distanceMeters =
      hasLocation && Number.isFinite(scLat) && Number.isFinite(scLng)
        ? Math.round(haversineMeters(userLat, userLng, scLat, scLng))
        : null;
    const recentActivityMs = resolveSculptureActivityMs(sc);
    const enriched = {
      ...sc,
      distanceMeters,
      recentActivityMs,
      recentActivityLabel: formatCompactRelativeTime(recentActivityMs, nowMs)
    };
    const bucket = sculpturesByParcel.get(pid);
    if (bucket) {
      bucket.push(enriched);
    } else {
      sculpturesByParcel.set(pid, [enriched]);
    }
  }

  /** @type {Map<string, any>} */
  const landMap = new Map();
  for (const p of parcels || []) {
    if (!p?.parcelId) continue;
    landMap.set(p.parcelId, p);
  }

  // Ensure any sculpture whose parcelId isn't present in `parcels` still surfaces cleanly
  for (const [pid, list] of sculpturesByParcel.entries()) {
    if (landMap.has(pid) || list.length === 0) continue;
    const first = list[0];
    landMap.set(pid, {
      parcelId: pid,
      bounds: first.parcelBounds || null,
      centerLat: Number.isFinite(Number(first.lat)) ? Number(first.lat) : null,
      centerLng: Number.isFinite(Number(first.lng)) ? Number(first.lng) : null,
      sculptureCount: list.length,
      stewardName: first.creatorName || '',
      stewardType: 'human',
      stewardStatus: 'awakened',
      latestAt: first.createdAt || ''
    });
  }

  /** @type {any[]} */
  const allLands = [];
  for (const [pid, rawParcel] of landMap.entries()) {
    const coords = resolveLandCoords(rawParcel);
    const rawList = sculpturesByParcel.get(pid) || [];

    // Sort nested sculptures: featured first, then artist works before steward stages, then newest
    const featuredId = rawParcel.featuredSculptureId || '';
    const sortedSculptures = [...rawList].sort((a, b) => {
      const aFeat = a.id && a.id === featuredId ? 1 : 0;
      const bFeat = b.id && b.id === featuredId ? 1 : 0;
      if (aFeat !== bFeat) return bFeat - aFeat;
      const aStage = a.layerRole === 'steward_stage' ? 1 : 0;
      const bStage = b.layerRole === 'steward_stage' ? 1 : 0;
      if (aStage !== bStage) return aStage - bStage;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });

    const distanceMeters =
      hasLocation && coords
        ? Math.round(haversineMeters(userLat, userLng, coords.lat, coords.lng))
        : null;

    const expiration = formatLandExpiration(rawParcel, nowMs);
    const isFrozen = Boolean(rawParcel.frozen || rawParcel.settings?.frozen);
    const firstSc = sortedSculptures[0] || null;
    const displayName = resolveLandDisplayName({
      customName: rawParcel.customName || firstSc?.parcelName || '',
      displayName: rawParcel.displayName || firstSc?.landDisplayName || '',
      firstSculptureTitle: firstSc?.title || '',
      placeName: firstSc?.placeName || ''
    });
    const description = String(rawParcel.description || rawParcel.curationNote || '').trim();
    const googleMapsUrl = coords ? buildGoogleMapsLandUrl(coords.lat, coords.lng) : '';
    const activityMeta = resolveLandActivityMeta(rawParcel, sortedSculptures, nowMs);

    allLands.push({
      ...rawParcel,
      parcelId: pid,
      displayName,
      description,
      centerLat: coords ? coords.lat : null,
      centerLng: coords ? coords.lng : null,
      distanceMeters,
      distanceLabel: formatDistanceMeters(distanceMeters, unitSystem),
      googleMapsUrl,
      expiration,
      dimensionsLabel: formatLandDimensions(rawParcel, unitSystem),
      compactDimensionsLabel: formatCompactLandSize(rawParcel, unitSystem),
      isFrozen,
      ...activityMeta,
      sculptures: sortedSculptures,
      sculptureCount: sortedSculptures.length > 0
        ? sortedSculptures.length
        : Number(rawParcel.sculptureCount || 0)
    });
  }

  allLands.sort((a, b) => {
    if (hasLocation) {
      const da = a.distanceMeters ?? Number.POSITIVE_INFINITY;
      const db = b.distanceMeters ?? Number.POSITIVE_INFINITY;
      if (da !== db) return da - db;
    }
    if (b.sculptures.length !== a.sculptures.length) {
      return b.sculptures.length - a.sculptures.length;
    }
    return String(b.latestAt || '').localeCompare(String(a.latestAt || ''));
  });

  const recentLands = [...allLands]
    .map((land) => {
      if (filterMode !== 'recent' || land.sculptures.length <= 1) return land;
      const newestFirstSculptures = [...land.sculptures].sort((a, b) => {
        const ta = a.recentActivityMs ?? Number.NEGATIVE_INFINITY;
        const tb = b.recentActivityMs ?? Number.NEGATIVE_INFINITY;
        if (tb !== ta) return tb - ta;
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
      return { ...land, sculptures: newestFirstSculptures };
    })
    .sort((a, b) => {
      const ta = a.recentActivityMs ?? Number.NEGATIVE_INFINITY;
      const tb = b.recentActivityMs ?? Number.NEGATIVE_INFINITY;
      if (tb !== ta) return tb - ta;
      if (hasLocation) {
        const da = a.distanceMeters ?? Number.POSITIVE_INFINITY;
        const db = b.distanceMeters ?? Number.POSITIVE_INFINITY;
        if (da !== db) return da - db;
      }
      if (b.sculptures.length !== a.sculptures.length) {
        return b.sculptures.length - a.sculptures.length;
      }
      return String(a.parcelId || '').localeCompare(String(b.parcelId || ''));
    });

  const recentTodayCount = recentLands.filter((land) => land.isActiveToday).length;
  const recentWeekCount = recentLands.filter((land) => land.isActiveThisWeek).length;

  const nearbyLands = hasLocation
    ? allLands.filter((land) => land.distanceMeters !== null && land.distanceMeters <= radiusMeters)
    : allLands;

  const autoFallbackToAll =
    filterMode === 'nearby' && hasLocation && nearbyLands.length === 0 && allLands.length > 0;

  const displayedLands =
    filterMode === 'recent'
      ? recentLands
      : filterMode === 'nearby' && hasLocation && !autoFallbackToAll
      ? nearbyLands
      : allLands;

  const displayedSculptures = displayedLands.flatMap((land) => land.sculptures);
  if (filterMode === 'recent' && displayedSculptures.length > 1) {
    displayedSculptures.sort((a, b) => {
      const ta = a.recentActivityMs ?? Number.NEGATIVE_INFINITY;
      const tb = b.recentActivityMs ?? Number.NEGATIVE_INFINITY;
      if (tb !== ta) return tb - ta;
      return (a.distanceMeters ?? Number.POSITIVE_INFINITY) - (b.distanceMeters ?? Number.POSITIVE_INFINITY);
    });
  }
  const expiringCount = displayedLands.filter((land) =>
    isLandExpiringOrNeedsHumanArt(land, nowMs)
  ).length;

  return {
    allLands,
    nearbyLands,
    recentLands,
    recentTodayCount,
    recentWeekCount,
    displayedLands,
    displayedSculptures,
    autoFallbackToAll,
    expiringCount
  };
}

/**
 * Extract all corner points `{ lat, lng }` describing a land parcel's real perimeter.
 * Uses oriented `volume.corners` first, then `bounds.sw`/`bounds.ne`, then a small
 * ~12 m fallback footprint around the parcel center so single-point lands still frame cleanly.
 * @param {any} parcel
 * @returns {Array<{ lat: number, lng: number }>}
 */
export function extractParcelPerimeterPoints(parcel) {
  if (!parcel || typeof parcel !== 'object') return [];

  const corners = Array.isArray(parcel.volume?.corners) ? parcel.volume.corners : [];
  if (corners.length >= 3) {
    const pts = [];
    for (const pair of corners) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const lng = Number(pair[0]);
      const lat = Number(pair[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) {
        pts.push({ lat, lng });
      }
    }
    if (pts.length >= 3) return pts;
  }

  if (Array.isArray(parcel.bounds?.sw) && Array.isArray(parcel.bounds?.ne)) {
    const swLat = Number(parcel.bounds.sw[0]);
    const swLng = Number(parcel.bounds.sw[1]);
    const neLat = Number(parcel.bounds.ne[0]);
    const neLng = Number(parcel.bounds.ne[1]);
    if (
      Number.isFinite(swLat) &&
      Number.isFinite(swLng) &&
      Number.isFinite(neLat) &&
      Number.isFinite(neLng)
    ) {
      return [
        { lat: swLat, lng: swLng },
        { lat: swLat, lng: neLng },
        { lat: neLat, lng: neLng },
        { lat: neLat, lng: swLng }
      ];
    }
  }

  const center = resolveLandCoords(parcel);
  if (!center) return [];
  const dLat = 12 / 111320;
  const cosLat = Math.max(0.2, Math.cos((center.lat * Math.PI) / 180));
  const dLng = 12 / (111320 * cosLat);
  return [
    { lat: center.lat - dLat, lng: center.lng - dLng },
    { lat: center.lat - dLat, lng: center.lng + dLng },
    { lat: center.lat + dLat, lng: center.lng + dLng },
    { lat: center.lat + dLat, lng: center.lng - dLng }
  ];
}

/**
 * Format a clean, concise label for a land parcel on map views.
 * @param {any} parcel
 * @param {number | null} [rankIndex]
 * @param {{ maxLength?: number }} [options]
 * @returns {string}
 */
export function formatSimpleLandLabel(parcel, rankIndex = null, { maxLength = 20 } = {}) {
  const cap = Math.max(8, Number(maxLength) || 20);
  let base = resolveLandDisplayName(parcel, { defaultName: 'Land' });
  if (base.length > cap) {
    base = `${base.slice(0, cap - 1).trimEnd()}…`;
  }
  if (typeof rankIndex === 'number' && Number.isFinite(rankIndex) && rankIndex >= 0) {
    return `#${rankIndex + 1} ${base}`;
  }
  return base;
}

/**
 * Select the closest available lands cluster and compute the tight combined bounding box
 * across ALL of their perimeter corners so map views zoom in edge-to-edge on the lands.
 * @param {{
 *   parcels?: any[],
 *   sculptures?: any[],
 *   location?: { lat: number, lng: number } | null,
 *   maxClusterSpanMeters?: number,
 *   maxLands?: number
 * }} [options]
 */
export function computeClosestLandsPerimeterFit({
  parcels = [],
  sculptures = [],
  location = null,
  maxClusterSpanMeters = 2500,
  maxLands = 12
} = {}) {
  const hasLocation =
    Boolean(location) &&
    Number.isFinite(Number(location?.lat)) &&
    Number.isFinite(Number(location?.lng));
  const userLat = hasLocation ? Number(location.lat) : 0;
  const userLng = hasLocation ? Number(location.lng) : 0;

  /** @type {Map<string, any>} */
  const landMap = new Map();
  for (const p of parcels || []) {
    if (!p?.parcelId) continue;
    landMap.set(p.parcelId, p);
  }
  for (const sc of sculptures || []) {
    if (!sc?.parcelId || landMap.has(sc.parcelId)) continue;
    if (sc.parcelBounds || (Number.isFinite(Number(sc.lat)) && Number.isFinite(Number(sc.lng)))) {
      landMap.set(sc.parcelId, {
        parcelId: sc.parcelId,
        bounds: sc.parcelBounds || null,
        centerLat: Number.isFinite(Number(sc.lat)) ? Number(sc.lat) : null,
        centerLng: Number.isFinite(Number(sc.lng)) ? Number(sc.lng) : null
      });
    }
  }

  /** @type {Array<{ parcel: any, center: { lat: number, lng: number }, perimeter: Array<{ lat: number, lng: number }>, distanceFromUser: number | null }>} */
  const candidates = [];
  for (const parcel of landMap.values()) {
    const center = resolveLandCoords(parcel);
    const perimeter = extractParcelPerimeterPoints(parcel);
    if (!center || perimeter.length === 0) continue;
    const distanceFromUser = hasLocation
      ? haversineMeters(userLat, userLng, center.lat, center.lng)
      : null;
    candidates.push({ parcel, center, perimeter, distanceFromUser });
  }

  if (candidates.length === 0) {
    return {
      clusterLands: [],
      perimeterPoints: [],
      boundsLatLng: null,
      boundsLngLat: null,
      center: null
    };
  }

  if (hasLocation) {
    candidates.sort(
      (a, b) =>
        (a.distanceFromUser ?? Number.POSITIVE_INFINITY) -
        (b.distanceFromUser ?? Number.POSITIVE_INFINITY)
    );
  }

  const anchor = candidates[0];
  const cluster = [];
  for (const item of candidates) {
    if (cluster.length >= maxLands) break;
    const spanFromAnchor = haversineMeters(
      anchor.center.lat,
      anchor.center.lng,
      item.center.lat,
      item.center.lng
    );
    if (spanFromAnchor <= maxClusterSpanMeters) {
      cluster.push(item);
    }
  }
  if (cluster.length === 0) {
    cluster.push(anchor);
  }

  const clusterIds = new Set(cluster.map((c) => c.parcel.parcelId));
  /** @type {Array<{ lat: number, lng: number }>} */
  const perimeterPoints = [];
  for (const item of cluster) {
    for (const pt of item.perimeter) {
      perimeterPoints.push(pt);
    }
  }
  for (const sc of sculptures || []) {
    if (
      sc?.parcelId &&
      clusterIds.has(sc.parcelId) &&
      Number.isFinite(Number(sc.lat)) &&
      Number.isFinite(Number(sc.lng))
    ) {
      perimeterPoints.push({ lat: Number(sc.lat), lng: Number(sc.lng) });
    }
  }

  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let minLng = Number.POSITIVE_INFINITY;
  let maxLng = Number.NEGATIVE_INFINITY;
  for (const pt of perimeterPoints) {
    if (pt.lat < minLat) minLat = pt.lat;
    if (pt.lat > maxLat) maxLat = pt.lat;
    if (pt.lng < minLng) minLng = pt.lng;
    if (pt.lng > maxLng) maxLng = pt.lng;
  }

  return {
    clusterLands: cluster.map((c) => c.parcel),
    perimeterPoints,
    boundsLatLng: [
      [minLat, minLng],
      [maxLat, maxLng]
    ],
    boundsLngLat: [
      [minLng, minLat],
      [maxLng, maxLat]
    ],
    center: {
      lat: (minLat + maxLat) / 2,
      lng: (minLng + maxLng) / 2
    }
  };
}

/**
 * Determines whether a land parcel belongs to the currently authenticated user.
 * Checks explicit owned parcel IDs (from `/api/lands/mine`), account IDs (`ownerSub`,
 * `stewardSub`, `claimedBy`), and linked wallet addresses (case-insensitive).
 * Always returns `false` when no user is signed in.
 * @param {any} land
 * @param {{ user?: any, ownedParcelIds?: string[] }} [options]
 * @returns {boolean}
 */
export function isLandOwnedByUser(land, { user = null, ownedParcelIds = [] } = {}) {
  if (!user?.id || !land?.parcelId) return false;

  const uid = String(user.id).trim();
  const userWallets = new Set(
    [user.walletAddress, user.customPayoutAddress, user.activeMintRecipient]
      .filter(Boolean)
      .map((a) => String(a).trim().toLowerCase())
  );

  // When a permanent Land Deed NFT exists, the deed holder is the canonical owner.
  const deed = land.landDeed;
  if (deed && (deed.ownerSub || deed.ownerAddress)) {
    const deedSub = String(deed.ownerSub || '').trim();
    if (deedSub && deedSub === uid) {
      return true;
    }
    const deedAddr = String(deed.ownerAddress || '').trim().toLowerCase();
    if (deedAddr && userWallets.has(deedAddr)) {
      return true;
    }
    return false;
  }

  const pid = String(land.parcelId).trim().toUpperCase();
  if (
    Array.isArray(ownedParcelIds) &&
    ownedParcelIds.some((id) => String(id || '').trim().toUpperCase() === pid)
  ) {
    return true;
  }

  const ownerSubs = [land.ownerSub, land.stewardSub, land.claimedBy]
    .filter(Boolean)
    .map((v) => String(v).trim());
  if (ownerSubs.includes(uid)) {
    return true;
  }

  if (userWallets.size > 0) {
    const landWallets = [land.firstClaimantAddress, land.ownerAddress, land.stewardAddress]
      .filter(Boolean)
      .map((a) => String(a).trim().toLowerCase());
    if (landWallets.some((w) => userWallets.has(w))) {
      return true;
    }
  }

  return false;
}

/**
 * Determines whether a land parcel is open for public item adding (not frozen,
 * not requiring owner approval, and not expired/archived).
 * @param {any} parcel
 * @returns {boolean}
 */
export function isLandPubliclyAddable(parcel) {
  if (!parcel || typeof parcel !== 'object') return false;
  const isFrozen = Boolean(parcel.frozen || parcel.settings?.frozen);
  const requiresApproval = Boolean(parcel.requireApproval || parcel.settings?.requireApproval);
  const status = String(parcel.stewardStatus || '').toLowerCase();
  if (status === 'expired' || status === 'archived') return false;
  return !isFrozen && !requiresApproval;
}

/**
 * Determines whether a sculpture belongs to (or is owned/moderatable by) the currently
 * authenticated user — either as creator, NFT wallet owner, or owner of its host land.
 * Always returns `false` for unauthenticated visitors or pending previews.
 * @param {any} sculpture
 * @param {{ user?: any, ownedParcelIds?: string[] }} [options]
 * @returns {boolean}
 */
export function isSculptureOwnedByUser(sculpture, { user = null, ownedParcelIds = [] } = {}) {
  if (!user?.id || !sculpture || typeof sculpture !== 'object' || sculpture.isPendingPreview) {
    return false;
  }
  const uid = String(user.id).trim();
  if (sculpture.creatorSub && String(sculpture.creatorSub).trim() === uid) {
    return true;
  }
  const ownerAddr = String(sculpture.recipientAddress || sculpture.ownerAddress || '')
    .trim()
    .toLowerCase();
  if (ownerAddr) {
    const userWallets = [user.walletAddress, user.customPayoutAddress, user.activeMintRecipient]
      .filter(Boolean)
      .map((a) => String(a).trim().toLowerCase());
    if (userWallets.includes(ownerAddr)) {
      return true;
    }
  }
  if (sculpture.viewerIsLandOwner === true) {
    return true;
  }
  const pid = String(sculpture.parcelId || '').trim().toUpperCase();
  if (
    pid &&
    Array.isArray(ownedParcelIds) &&
    ownedParcelIds.some((id) => String(id || '').trim().toUpperCase() === pid)
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true when a genuine user-initiated map move (drag/pan) leaves the active
 * "Nearest" radius so the UI should seamlessly switch the filter to "All" without
 * snapping the camera back to the origin.
 *
 * @param {{
 *   filterMode?: string,
 *   viewport?: { lat?: number, lng?: number, userInitiated?: boolean } | null,
 *   userLocation?: { lat?: number, lng?: number } | null,
 *   anchorLocation?: { lat?: number, lng?: number } | null,
 *   radiusMeters?: number
 * }} [options]
 * @returns {boolean}
 */
export function shouldAutoSwitchNearbyToAll({
  filterMode = 'nearby',
  viewport = null,
  userLocation = null,
  anchorLocation = null,
  radiusMeters = 5000
} = {}) {
  if (filterMode !== 'nearby') return false;
  if (!viewport || viewport.userInitiated !== true) return false;
  const vLat = Number(viewport.lat);
  const vLng = Number(viewport.lng);
  if (!Number.isFinite(vLat) || !Number.isFinite(vLng)) return false;

  const refLoc =
    userLocation &&
    Number.isFinite(Number(userLocation.lat)) &&
    Number.isFinite(Number(userLocation.lng))
      ? userLocation
      : anchorLocation &&
        Number.isFinite(Number(anchorLocation.lat)) &&
        Number.isFinite(Number(anchorLocation.lng))
      ? anchorLocation
      : null;
  if (!refLoc) return false;

  const safeRadius =
    Number.isFinite(Number(radiusMeters)) && Number(radiusMeters) > 0
      ? Number(radiusMeters)
      : 5000;
  const distMeters = haversineMeters(Number(refLoc.lat), Number(refLoc.lng), vLat, vLng);
  return Number.isFinite(distMeters) && distMeters > safeRadius;
}
