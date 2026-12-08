import { encodeGeohash } from '../../../server/services/pol.mjs';
import {
  PUBLISH_EDGE_LAND_MAX_DISTANCE_M,
  PUBLISH_SAME_GEOHASH_EDGE_MAX_DISTANCE_M,
  PUBLISH_STRICT_INSIDE_MAX_DISTANCE_M,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import {
  FEET_PER_METER,
  formatShortLength,
  localizeMetricDimensionsInText,
  normalizeUnitSystem
} from './measurementUnits.js';

const METRIC_TRIPLE_RE =
  /(\d+(?:\.\d+)?)\s*[×x]\s*(\d+(?:\.\d+)?)\s*[×x]\s*(\d+(?:\.\d+)?)\s*m(?![A-Za-z²³\d])/g;

const STANDALONE_METERS_RE =
  /(?<![A-Za-z'’.\d×x])(\d+(?:\.\d+)?)\s*m(?![A-Za-z²³\d])/g;

function normalizeParcelKey(value) {
  return String(value || '').trim().toUpperCase();
}

function readEdgeDistanceMeters(land, { assumeZeroWhenInside = false } = {}) {
  if (!land || typeof land !== 'object') return Number.POSITIVE_INFINITY;
  const exact = land.edgeDistanceMetersExact;
  if (exact !== null && exact !== undefined && exact !== '' && Number.isFinite(Number(exact))) {
    return Math.max(0, Number(exact));
  }
  const rounded = land.edgeDistanceMeters;
  if (rounded !== null && rounded !== undefined && rounded !== '' && Number.isFinite(Number(rounded))) {
    return Math.max(0, Number(rounded));
  }
  if (assumeZeroWhenInside && land.isInside) return 0;
  return Number.POSITIVE_INFINITY;
}

function formatTrimmedNumber(value, decimals = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '';
  if (Math.abs(num) >= 100) return String(Math.round(num));
  const fixed = num.toFixed(decimals);
  return fixed.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1');
}

/**
 * Formats a W×H×D dimension triple in the user's active unit system (`ft` or `m`)
 * with clean trimmed decimals (e.g. `3.9×9.8×18.4 ft` or `1.2×3×5.6 m`).
 */
export function formatCleanDimensionTriple(dims, unitSystem = 'metric') {
  if (!dims || typeof dims !== 'object') return '';
  const wM = Number(dims.widthMeters);
  const hM = Number(dims.heightMeters);
  const dM = Number(dims.depthMeters);
  if (!Number.isFinite(wM) || !Number.isFinite(hM) || !Number.isFinite(dM)) return '';
  if (wM <= 0 || hM <= 0 || dM <= 0) return '';
  const isImp = normalizeUnitSystem(unitSystem) === 'imperial';
  const mult = isImp ? FEET_PER_METER : 1;
  const unit = isImp ? 'ft' : 'm';
  return `${formatTrimmedNumber(wM * mult)}×${formatTrimmedNumber(hM * mult)}×${formatTrimmedNumber(
    dM * mult
  )} ${unit}`;
}

/**
 * Formats a short edge proximity distance badge in the user's region/settings unit
 * (e.g. `5 ft away` or `1.5 m away`).
 */
export function formatEdgeDistanceLabel(meters, unitSystem = 'metric') {
  const val = Number(meters);
  if (!Number.isFinite(val) || val < 0) return '';
  const isImp = normalizeUnitSystem(unitSystem) === 'imperial';
  if (isImp) {
    const ft = val * FEET_PER_METER;
    if (ft < 1) return 'at edge';
    if (ft < 10) return `${formatTrimmedNumber(ft, ft < 3 ? 1 : 0)} ft away`;
    return `${Math.round(ft)} ft away`;
  }
  if (val < 0.4) return 'at edge';
  return `${formatTrimmedNumber(val, val < 10 ? 1 : 0)} m away`;
}

/**
 * Formats a uniform scale factor for clean display (e.g. `0.357` -> `0.36`, `0.65` -> `0.65`).
 */
export function formatScaleFactor(scale) {
  const s = Number(scale);
  if (!Number.isFinite(s) || s <= 0) return '';
  const decimals = s < 0.01 ? 3 : 2;
  return formatTrimmedNumber(s, decimals);
}

/**
 * Formats a uniform scale factor with intuitive percentage (e.g. `0.357` -> `36% (0.36×)`).
 */
export function formatScalePercentLabel(scale) {
  const s = Number(scale);
  if (!Number.isFinite(s) || s <= 0) return '';
  const pct = Math.max(1, Math.round(s * 100));
  const factor = formatScaleFactor(s);
  return `${pct}% (${factor}×)`;
}

/**
 * Converts embedded metric dimension triples (e.g. `1.2×3×5.6m`) and standalone meter
 * measurements inside publish error messages into the user's preferred unit system.
 */
export function localizePublishErrorText(text, unitSystem = 'metric') {
  const raw = String(text ?? '').trim();
  if (!raw) return '';
  const sys = normalizeUnitSystem(unitSystem);
  let out = localizeMetricDimensionsInText(raw, sys, { compact: false });
  if (sys === 'imperial') {
    out = out.replace(STANDALONE_METERS_RE, (match, numRaw) => {
      const m = Number(numRaw);
      if (!Number.isFinite(m) || m < 0) return match;
      const ft = m * FEET_PER_METER;
      return `${formatTrimmedNumber(ft, ft >= 10 ? 0 : 1)} ft`;
    });
  }
  return out;
}

/**
 * Classifies whether the user is strictly inside an existing Land (`<= 0.35m`),
 * standing near the edge of one or more Lands (`0.35m–6.0m`, or same 8-char geohash
 * within `12.0m`, or referenced by a server conflict), or in open space.
 */
export function resolvePublishEdgeLandState({
  activeInsideLand = null,
  immediateCameraLands = [],
  visibleCameraLands = [],
  location = null,
  outsideLandApprovedParcelId = '',
  preferredDrawLandId = '',
  serverConflictLand = null
} = {}) {
  const preferredKey = normalizeParcelKey(preferredDrawLandId);
  const approvedOutsideKey = normalizeParcelKey(outsideLandApprovedParcelId);
  const conflictKey = normalizeParcelKey(serverConflictLand?.parcelId);

  const uLat = Number(location?.lat);
  const uLng = Number(location?.lng);
  const userGeohash8 =
    Number.isFinite(uLat) && Number.isFinite(uLng)
      ? String(encodeGeohash(uLat, uLng, 8) || '').trim().toLowerCase()
      : '';
  const userDefaultParcelKey = userGeohash8 ? `GLAND-${userGeohash8.toUpperCase()}` : '';

  const dedup = new Map();
  const ingest = (rawLand, { isActiveInside = false, isConflict = false } = {}) => {
    const key = normalizeParcelKey(rawLand?.parcelId);
    if (!key) return;
    const dist = readEdgeDistanceMeters(rawLand, { assumeZeroWhenInside: isActiveInside });
    const prev = dedup.get(key);
    if (!prev) {
      dedup.set(key, {
        land: rawLand,
        parcelKey: key,
        edgeDistM: dist,
        isActiveInside,
        isConflict
      });
      return;
    }
    dedup.set(key, {
      land: prev.isConflict && !isConflict ? rawLand : prev.land,
      parcelKey: key,
      edgeDistM: Math.min(prev.edgeDistM, dist),
      isActiveInside: prev.isActiveInside || isActiveInside,
      isConflict: prev.isConflict || isConflict
    });
  };

  if (activeInsideLand) ingest(activeInsideLand, { isActiveInside: true });
  for (const l of Array.isArray(immediateCameraLands) ? immediateCameraLands : []) {
    ingest(l);
  }
  for (const l of Array.isArray(visibleCameraLands) ? visibleCameraLands : []) {
    ingest(l);
  }
  if (serverConflictLand?.parcelId) {
    ingest(serverConflictLand, { isConflict: true });
  }

  const allEntries = Array.from(dedup.values());

  // 1. Strictly contained inside an existing land (<= 0.35m) — no edge toggle, never new land.
  const strictEntries = allEntries.filter(
    (e) => e.edgeDistM <= PUBLISH_STRICT_INSIDE_MAX_DISTANCE_M
  );
  if (strictEntries.length > 0) {
    strictEntries.sort((a, b) => {
      const aPref = preferredKey && a.parcelKey === preferredKey;
      const bPref = preferredKey && b.parcelKey === preferredKey;
      if (aPref !== bPref) return aPref ? -1 : 1;
      if (a.edgeDistM !== b.edgeDistM) return a.edgeDistM - b.edgeDistM;
      return a.isActiveInside === b.isActiveInside ? 0 : a.isActiveInside ? -1 : 1;
    });
    const strictLand = strictEntries[0].land;
    return {
      isStrictlyInside: true,
      strictLand,
      edgeLands: [],
      defaultMode: 'existing',
      defaultEdgeParcelId: strictLand.parcelId || ''
    };
  }

  // 2. Standing near the edge of one or more existing lands (0.35m–6m, same 8-char geohash
  //    within 12m, or a land just returned by a 409 conflict).
  const edgeEntries = allEntries.filter((e) => {
    if (e.isConflict) return true;
    if (e.edgeDistM <= PUBLISH_EDGE_LAND_MAX_DISTANCE_M) return true;
    if (userGeohash8 && e.edgeDistM <= PUBLISH_SAME_GEOHASH_EDGE_MAX_DISTANCE_M) {
      const landGh = String(e.land?.geohash || '').trim().toLowerCase();
      if (
        (landGh && landGh.slice(0, 8) === userGeohash8) ||
        e.parcelKey === userDefaultParcelKey
      ) {
        return true;
      }
    }
    return false;
  });

  if (edgeEntries.length > 0) {
    edgeEntries.sort((a, b) => {
      if (Math.abs(a.edgeDistM - b.edgeDistM) <= 1.0) {
        const aPref = preferredKey && a.parcelKey === preferredKey;
        const bPref = preferredKey && b.parcelKey === preferredKey;
        if (aPref !== bPref) return aPref ? -1 : 1;
      }
      if (Number.isFinite(a.edgeDistM) && Number.isFinite(b.edgeDistM) && a.edgeDistM !== b.edgeDistM) {
        return a.edgeDistM - b.edgeDistM;
      }
      if (Number.isFinite(a.edgeDistM) !== Number.isFinite(b.edgeDistM)) {
        return Number.isFinite(a.edgeDistM) ? -1 : 1;
      }
      const aConf = conflictKey && a.parcelKey === conflictKey;
      const bConf = conflictKey && b.parcelKey === conflictKey;
      if (aConf !== bConf) return aConf ? -1 : 1;
      return 0;
    });

    const edgeLands = edgeEntries.map((e) => ({
      ...e.land,
      parcelId: e.land.parcelId || e.parcelKey,
      displayName: resolveLandDisplayName(e.land, { fallback: 'Nearby Land' }),
      edgeDistanceMetersExact: Number.isFinite(e.edgeDistM)
        ? Number(e.edgeDistM.toFixed(2))
        : null
    }));

    const preferredEdge = preferredKey
      ? edgeLands.find((l) => normalizeParcelKey(l.parcelId) === preferredKey)
      : null;
    const defaultEdge = preferredEdge || edgeLands[0];
    const defaultEdgeKey = normalizeParcelKey(defaultEdge?.parcelId);
    const allFrozen = edgeLands.every((l) => Boolean(l?.isFrozen));
    const defaultMode =
      allFrozen || (approvedOutsideKey && approvedOutsideKey === defaultEdgeKey)
        ? 'new'
        : 'existing';

    return {
      isStrictlyInside: false,
      strictLand: null,
      edgeLands,
      defaultMode,
      defaultEdgeParcelId: defaultEdge?.parcelId || ''
    };
  }

  // 3. Open space — minting a brand-new Land.
  return {
    isStrictlyInside: false,
    strictLand: null,
    edgeLands: [],
    defaultMode: 'new',
    defaultEdgeParcelId: ''
  };
}

function extractLegacyMetricTriples(rawText) {
  const text = String(rawText || '');
  const matches = [];
  for (const m of text.matchAll(METRIC_TRIPLE_RE)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const c = Number(m[3]);
    if (Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(c)) {
      matches.push([a, b, c]);
    }
  }
  return matches;
}

function extractQuotedLandName(rawText) {
  const text = String(rawText || '');
  const forMatch = text.match(/(?:for|boundary of|artwork on|inside)\s+"([^"]{1,80})"/i);
  if (forMatch?.[1]) return forMatch[1].trim();
  return '';
}

function extractQuotedColliderName(rawText) {
  const text = String(rawText || '');
  const hitMatch = text.match(/Cannot place inside\s+"([^"]{1,80})"/i);
  if (hitMatch?.[1]) return hitMatch[1].trim();
  return '';
}

/**
 * Formats an existing-land sizing/placement conflict into short, plain-English,
 * present-tense copy using the user's active measurement units (`ft` or `m`).
 */
export function formatPublishFitWarning({
  publishFitIssue = null,
  publishError = '',
  targetLandName = '',
  unitSystem = 'metric',
  isEdgeMode = false
} = {}) {
  const sys = normalizeUnitSystem(unitSystem);
  const rawMessage = String(publishFitIssue?.message || publishError || '').trim();
  const code = String(publishFitIssue?.code || '').trim();
  const resolvedLandName = String(
    publishFitIssue?.landName || targetLandName || extractQuotedLandName(rawMessage) || ''
  ).trim();
  const landLabel = resolvedLandName ? `"${resolvedLandName}"` : 'this Land';

  let pieceDims = publishFitIssue?.pieceDimensions || null;
  let landDims = publishFitIssue?.parcelDimensions || null;

  if ((!pieceDims || !landDims) && rawMessage) {
    const triples = extractLegacyMetricTriples(rawMessage);
    if (!pieceDims && triples.length >= 1) {
      // Legacy server error emits piece as W×H×D
      pieceDims = {
        widthMeters: triples[0][0],
        heightMeters: triples[0][1],
        depthMeters: triples[0][2]
      };
    }
    if (!landDims && triples.length >= 2) {
      // Legacy server error emits land volume as W×D×H — normalize to W×H×D
      landDims = {
        widthMeters: triples[1][0],
        depthMeters: triples[1][1],
        heightMeters: triples[1][2]
      };
    }
  }

  const pieceStr = formatCleanDimensionTriple(pieceDims, sys);
  const landStr = formatCleanDimensionTriple(landDims, sys);
  const dimsLine =
    pieceStr && landStr
      ? `Your art: ${pieceStr} · Land fits: ${landStr}`
      : pieceStr
      ? `Your art: ${pieceStr}`
      : landStr
      ? `Land fits: ${landStr}`
      : '';

  let headline = '';
  if (code === 'exceeds_land_bounds' || /too large for/i.test(rawMessage)) {
    headline = `Too big for ${landLabel}`;
  } else if (code === 'outside_land_bounds' || /extends outside the boundary/i.test(rawMessage)) {
    headline = `Outside ${landLabel}'s edge`;
  } else if (code === 'intersects_existing_item' || /overlaps existing artwork|Cannot place inside/i.test(rawMessage)) {
    const colliderTitle =
      String(publishFitIssue?.collidingItems?.[0]?.title || '').trim() ||
      extractQuotedColliderName(rawMessage);
    headline = colliderTitle
      ? `Overlaps "${colliderTitle}" on ${landLabel}`
      : `Overlaps existing art on ${landLabel}`;
  } else {
    headline = localizePublishErrorText(rawMessage, sys) || `Doesn't fit on ${landLabel}`;
  }

  const plan = publishFitIssue?.autoFitPlacement || null;
  const canAutoFit = Boolean(publishFitIssue?.canAutoFit);
  const isScaled = Boolean(plan?.scaled && Number(plan?.scale) > 0);
  const isMoved = Boolean(plan?.moved);
  const scaleLabel = isScaled ? formatScalePercentLabel(plan.scale) : '';
  const edgeSuffix = isEdgeMode ? ', or switch to Mint New Land above.' : '.';

  let hint = '';
  if (canAutoFit) {
    if (isScaled && isMoved) {
      hint = `We can resize it to ${scaleLabel} and place it in an open spot${edgeSuffix}`;
    } else if (isScaled) {
      hint = `We can resize it to ${scaleLabel} so it fits inside ${landLabel}${edgeSuffix}`;
    } else {
      hint = `We can move it to an open spot inside ${landLabel} without touching other art${edgeSuffix}`;
    }
  } else if (code === 'exceeds_land_bounds' || /too large for/i.test(rawMessage)) {
    hint = isEdgeMode
      ? 'Make it smaller in AR, or switch to Mint New Land above.'
      : `Make it smaller in AR so it fits inside ${landLabel}.`;
  } else if (code === 'outside_land_bounds') {
    hint = isEdgeMode
      ? `Move it inside ${landLabel}, or switch to Mint New Land above.`
      : `Move it inside ${landLabel} before publishing.`;
  } else {
    hint = isEdgeMode
      ? 'Move it to a clear spot, or switch to Mint New Land above.'
      : 'Move it to a clear spot inside the Land.';
  }

  return {
    headline,
    dimsLine,
    hint,
    landName: resolvedLandName
  };
}

/**
 * Formats a `new_land_overlaps_existing` conflict when the user wants to mint a
 * brand-new Land too close to an existing Land boundary, in the user's preferred units.
 */
export function formatPublishOverlapWarning({
  publishOverlapIssue = null,
  unitSystem = 'metric'
} = {}) {
  if (!publishOverlapIssue) return null;
  const sys = normalizeUnitSystem(unitSystem);
  const name = String(publishOverlapIssue.conflictingLandName || '').trim() || 'the nearby Land';
  const rawClearance = Number(publishOverlapIssue.overlapClearanceMeters);
  const hasClearance = Number.isFinite(rawClearance) && rawClearance > 0;
  const clearanceLabel = hasClearance
    ? formatShortLength(rawClearance, sys, {
        decimals: sys === 'imperial' ? 0 : 1,
        compact: false
      })
    : '';
  return {
    landName: name,
    parcelId: String(publishOverlapIssue.conflictingParcelId || '').trim(),
    headline: `Too close to "${name}" for a new Land`,
    hint: clearanceLabel
      ? `Step back about ${clearanceLabel} to mint your own Land, or add this art to "${name}".`
      : `Step a little further outside its border, or add this art to "${name}".`
  };
}
