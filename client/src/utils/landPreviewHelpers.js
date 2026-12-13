import { decodeGeohashBounds } from '../../../server/services/pol.mjs';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';
import {
  buildDefaultVolumeFromBounds,
  computeOrientedFootprintLngLat,
  normalizeRotationDeg,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import {
  extractSculptureBaseDimensions,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng
} from '../../../shared/sculpturePlacement.mjs';
import {
  buildGoogleMapsLandUrl,
  formatDistanceMeters,
  formatLandExpiration,
  resolveLandCoords
} from './landMapHelpers.js';
import {
  FEET_PER_METER,
  formatArea,
  formatDimensionTriple,
  formatVolume,
  normalizeUnitSystem
} from './measurementUnits.js';

const METERS_PER_DEG_LAT = 111320;
const EARTH_CIRCUMFERENCE_M = 40075016.686;
const CARDINAL_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const SCALE_STEPS_M = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000];
const SCALE_STEPS_FT = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 1320, 2640, 5280, 10560, 26400];

function metersPerDegLngAtLat(lat) {
  return METERS_PER_DEG_LAT * Math.max(0.08, Math.cos((Number(lat) * Math.PI) / 180));
}

export function normalizeSignedBearing(deg = 0) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return 0;
  let wrapped = ((n % 360) + 360) % 360;
  if (wrapped > 180) wrapped -= 360;
  return Number(wrapped.toFixed(1));
}

/**
 * Defensively resolves a complete 3D parcel volume (with 4 oriented corners + closed ring)
 * from any parcel payload (volume, bounds, center coords, or GLAND-<geohash> parcelId).
 * @param {any} parcel
 */
export function resolveParcelVolume(parcel) {
  if (!parcel || typeof parcel !== 'object') return null;

  const pid = String(parcel.parcelId || '').trim().toUpperCase();
  const rawGeohash = String(
    parcel.geohash ||
      parcel.volume?.geohash ||
      (pid.startsWith('GLAND-') ? pid.slice(6) : '')
  )
    .trim()
    .toLowerCase();

  const vol = parcel.volume;
  if (
    vol &&
    Number.isFinite(Number(vol.centerLat)) &&
    Number.isFinite(Number(vol.centerLng))
  ) {
    const centerLat = Number(vol.centerLat);
    const centerLng = Number(vol.centerLng);
    const widthMeters = Math.max(
      0.5,
      Number(vol.widthMeters || LAND_VOLUME_LIMITS.defaultWidthMeters)
    );
    const depthMeters = Math.max(
      0.5,
      Number(vol.depthMeters || LAND_VOLUME_LIMITS.defaultDepthMeters)
    );
    const heightMeters = Math.max(
      0.5,
      Number(vol.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters)
    );
    const baseAltitudeM = Math.max(0, Number(vol.baseAltitudeM || 0));
    const rotationDeg = normalizeRotationDeg(vol.rotationDeg || 0);

    const hasValidCorners =
      Array.isArray(vol.corners) &&
      vol.corners.length >= 4 &&
      vol.corners.slice(0, 4).every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length >= 2 &&
          Number.isFinite(Number(pair[0])) &&
          Number.isFinite(Number(pair[1]))
      );

    const footprint = hasValidCorners
      ? {
          corners: vol.corners.slice(0, 4).map(([lng, lat]) => [Number(lng), Number(lat)]),
          ring: [
            ...vol.corners.slice(0, 4).map(([lng, lat]) => [Number(lng), Number(lat)]),
            [Number(vol.corners[0][0]), Number(vol.corners[0][1])]
          ]
        }
      : computeOrientedFootprintLngLat({
          lat: centerLat,
          lng: centerLng,
          widthMeters,
          depthMeters,
          rotationDeg
        });

    const footprintAreaSqM = Number.isFinite(Number(vol.footprintAreaSqM))
      ? Number(vol.footprintAreaSqM)
      : Number((widthMeters * depthMeters).toFixed(2));
    const volumeCubicM = Number.isFinite(Number(vol.volumeCubicM))
      ? Number(vol.volumeCubicM)
      : Number((footprintAreaSqM * heightMeters).toFixed(2));

    return {
      parcelId: pid || vol.parcelId || `GLAND-${rawGeohash.toUpperCase()}`,
      geohash: rawGeohash,
      centerLat,
      centerLng,
      widthMeters,
      depthMeters,
      heightMeters,
      baseAltitudeM,
      rotationDeg,
      footprintAreaSqM,
      volumeCubicM,
      corners: footprint.corners,
      ring: footprint.ring
    };
  }

  if (parcel.bounds) {
    const built = buildDefaultVolumeFromBounds(parcel.bounds, pid, rawGeohash);
    if (built) return built;
  }

  const coords = resolveLandCoords(parcel);
  if (coords) {
    const widthMeters = LAND_VOLUME_LIMITS.defaultWidthMeters;
    const depthMeters = LAND_VOLUME_LIMITS.defaultDepthMeters;
    const heightMeters = LAND_VOLUME_LIMITS.defaultHeightMeters;
    const { corners, ring } = computeOrientedFootprintLngLat({
      lat: coords.lat,
      lng: coords.lng,
      widthMeters,
      depthMeters,
      rotationDeg: 0
    });
    const footprintAreaSqM = Number((widthMeters * depthMeters).toFixed(2));
    return {
      parcelId: pid || `GLAND-${rawGeohash.toUpperCase()}`,
      geohash: rawGeohash,
      centerLat: coords.lat,
      centerLng: coords.lng,
      widthMeters,
      depthMeters,
      heightMeters,
      baseAltitudeM: 0,
      rotationDeg: 0,
      footprintAreaSqM,
      volumeCubicM: Number((footprintAreaSqM * heightMeters).toFixed(2)),
      corners,
      ring
    };
  }

  if (/^[0-9a-z]{5,10}$/i.test(rawGeohash)) {
    try {
      const decoded = decodeGeohashBounds(rawGeohash);
      if (decoded) {
        return buildDefaultVolumeFromBounds(decoded, pid, rawGeohash);
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Computes exact MapLibre camera framing (center, zoom, pitch, bearing, padding)
 * so a 3D land parcel's full oriented footprint AND vertical Z-height fit crisply
 * inside an isometric (or context / top-down) viewport with surrounding street context.
 * @param {ReturnType<typeof resolveParcelVolume>} volume
 * @param {{
 *   viewportWidth?: number,
 *   viewportHeight?: number,
 *   viewMode?: 'isometric' | 'context' | 'topdown',
 *   bearingOffsetDeg?: number
 * }} [options]
 */
export function computeIsometricCameraFit(
  volume,
  {
    viewportWidth = 600,
    viewportHeight = 270,
    viewMode = 'isometric',
    bearingOffsetDeg = 0,
    maxZoom = null,
    topInsetPx = null,
    bottomInsetPx = null,
    fillRatioX = null,
    fillRatioY = null
  } = {}
) {
  if (!volume || !Number.isFinite(volume.centerLat) || !Number.isFinite(volume.centerLng)) {
    return null;
  }

  const vw = Math.max(200, Number(viewportWidth) || 600);
  const vh = Math.max(150, Number(viewportHeight) || 270);
  const isTopDown = viewMode === 'topdown';
  const isContext = viewMode === 'context';

  // True architectural isometric tilt is atan(sqrt(2)) ≈ 54.74°, aligned 45° off parcel axis
  const pitch = isTopDown ? 0 : isContext ? 46 : 55;
  const bearing = isTopDown
    ? 0
    : normalizeSignedBearing((Number(volume.rotationDeg) || 0) - 45 + Number(bearingOffsetDeg || 0));

  const pitchRad = (pitch * Math.PI) / 180;
  const bearingRad = (bearing * Math.PI) / 180;
  const cosB = Math.cos(bearingRad);
  const sinB = Math.sin(bearingRad);
  const mPerDegLng = metersPerDegLngAtLat(volume.centerLat);

  // Project all 4 footprint corners onto camera-aligned screen ground axes (u = right, v = forward)
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const [cLng, cLat] of volume.corners || []) {
    const eastM = (Number(cLng) - volume.centerLng) * mPerDegLng;
    const northM = (Number(cLat) - volume.centerLat) * METERS_PER_DEG_LAT;
    const u = eastM * cosB - northM * sinB;
    const v = eastM * sinB + northM * cosB;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const spanU = Math.max(1.0, Number.isFinite(maxU - minU) ? maxU - minU : volume.widthMeters);
  const spanV = Math.max(1.0, Number.isFinite(maxV - minV) ? maxV - minV : volume.depthMeters);
  const heightM = Math.max(0, Number(volume.heightMeters || 0));

  // Total vertical screen span at center depth = ground foreshortening + vertical extrusion lift
  const projectedHeightM =
    spanV * Math.cos(pitchRad) + heightM * Math.sin(pitchRad);

  const cosLat = Math.max(0.1, Math.cos((volume.centerLat * Math.PI) / 180));
  const metersPerPxAtZ0 = (EARTH_CIRCUMFERENCE_M * cosLat) / 512;

  const hasCustomInsets =
    (topInsetPx !== null && topInsetPx !== undefined && Number.isFinite(Number(topInsetPx))) ||
    (bottomInsetPx !== null && bottomInsetPx !== undefined && Number.isFinite(Number(bottomInsetPx)));
  const effTopReserve = hasCustomInsets
    ? Math.max(18, Math.min(Math.floor(vh * 0.42), Number(topInsetPx ?? 22)))
    : isTopDown
      ? 18
      : 22;
  const effBottomReserve = hasCustomInsets
    ? Math.max(18, Math.min(Math.floor(vh * 0.28), Number(bottomInsetPx ?? 22)))
    : isTopDown
      ? 18
      : 22;

  // Target comfortable architectural framing so the entire 3D prism + surrounding streets fit cleanly
  const fillX =
    fillRatioX !== null && fillRatioX !== undefined && Number.isFinite(Number(fillRatioX))
      ? Math.max(0.35, Math.min(0.92, Number(fillRatioX)))
      : isTopDown
        ? 0.54
        : hasCustomInsets
          ? 0.62
          : 0.56;
  const fillY =
    fillRatioY !== null && fillRatioY !== undefined && Number.isFinite(Number(fillRatioY))
      ? Math.max(0.35, Math.min(0.92, Number(fillRatioY)))
      : isTopDown
        ? 0.58
        : hasCustomInsets
          ? 0.68
          : 0.56;
  const usableW = Math.max(120, vw - 36);
  const usableH = Math.max(
    90,
    hasCustomInsets ? vh - effTopReserve - effBottomReserve : vh - 44
  );

  const targetMetersPerPx = Math.max(
    spanU / (usableW * fillX),
    Math.max(1.0, projectedHeightM) / (usableH * fillY)
  );

  const minMetersPerPxFloor =
    maxZoom !== null && maxZoom !== undefined && Number(maxZoom) > 21 ? 0.0015 : 0.006;
  const rawIsoZoom = Math.log2(metersPerPxAtZ0 / Math.max(minMetersPerPxFloor, targetMetersPerPx));
  // Keep small 2-8m lands framed with visible surrounding streets & buildings on mobile screens
  // instead of over-zooming into an empty tile pocket at z21+. Users can still pinch-zoom closer.
  // Allow zooming out down to z10.5 so tall 250m lands never clip their top boundary off-screen.
  const maxAutoIsoZoom =
    maxZoom !== null && maxZoom !== undefined && Number.isFinite(Number(maxZoom))
      ? Number(maxZoom)
      : vw <= 520
        ? 19.6
        : 20.4;
  const clampedIsoZoom = Math.max(10.5, Math.min(maxAutoIsoZoom, rawIsoZoom));
  const zoom = isContext
    ? Math.max(9.5, Math.min(16.8, clampedIsoZoom - 2.35))
    : clampedIsoZoom;

  // Shift ground anchor slightly downward by half the extruded prism screen height so the 3D cube
  // centers optically inside the open preview frame (strictly below the top HUD & floating land label)
  const actualMetersPerPx = metersPerPxAtZ0 / Math.pow(2, zoom);
  const halfHeightLiftPx =
    isTopDown || isContext
      ? 0
      : Math.round(((heightM * Math.sin(pitchRad)) / Math.max(0.05, actualMetersPerPx)) * 0.5);

  const maxTopPad = Math.floor(vh * (hasCustomInsets ? 0.48 : 0.36));
  const padTop = isTopDown
    ? effTopReserve
    : Math.min(maxTopPad, effTopReserve + Math.max(0, halfHeightLiftPx));
  const padBottom = effBottomReserve;

  return {
    center: [volume.centerLng, volume.centerLat],
    zoom: Number(zoom.toFixed(2)),
    pitch,
    bearing,
    padding: {
      top: padTop,
      bottom: padBottom,
      left: 18,
      right: 18
    },
    metersPerPixel: Number(actualMetersPerPx.toFixed(4))
  };
}

/**
 * Tight architectural 3D framing for first-load and "Fit" single-Land visit views (`PlotVisitView` /
 * showcase mode). Fills most of the open stage between the top header/toolbar/land-label stack and
 * the bottom dock + pinned nearby arrows, expanding gently for on-parcel models without ever zooming
 * out for distant neighboring lands.
 */
export function computeShowcaseLandCameraFit(
  volume,
  {
    viewportWidth = 390,
    viewportHeight = 720,
    bearingOffsetDeg = 0,
    topInsetPx = null,
    bottomInsetPx = null,
    isMobile = true,
    fillRatioX = null,
    fillRatioY = null,
    maxZoom = 23.4,
    minZoom = 10.5,
    sculptures = null,
    getLiveTransform = null,
    fitToModels = false
  } = {}
) {
  if (!volume || !Number.isFinite(volume.centerLat) || !Number.isFinite(volume.centerLng)) {
    return null;
  }

  const vw = Math.max(200, Number(viewportWidth) || 390);
  const vh = Math.max(180, Number(viewportHeight) || 720);
  const pitch = 55;
  const pitchRad = (pitch * Math.PI) / 180;
  const bearing = normalizeSignedBearing(
    (Number(volume.rotationDeg) || 0) - 45 + Number(bearingOffsetDeg || 0)
  );
  const bearingRad = (bearing * Math.PI) / 180;
  const cosB = Math.cos(bearingRad);
  const sinB = Math.sin(bearingRad);
  const originLat = Number(volume.centerLat);
  const originLng = Number(volume.centerLng);
  const mPerDegLng = metersPerDegLngAtLat(originLat);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const baseCorners =
    Array.isArray(volume.corners) && volume.corners.length > 0
      ? volume.corners
      : [[originLng, originLat]];
  for (const [rawLng, rawLat] of baseCorners) {
    const eastM = (Number(rawLng) - originLng) * mPerDegLng;
    const northM = (Number(rawLat) - originLat) * METERS_PER_DEG_LAT;
    const u = eastM * cosB - northM * sinB;
    const v = eastM * sinB + northM * cosB;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const landSpanU = Math.max(0.8, Number.isFinite(maxU - minU) ? maxU - minU : Number(volume.widthMeters || 2));
  const landSpanV = Math.max(0.8, Number.isFinite(maxV - minV) ? maxV - minV : Number(volume.depthMeters || 2));
  const baseAltM = Math.max(0, Number(volume.baseAltitudeM || 0));
  let effTopHeightM = Math.max(0.5, Number(volume.heightMeters || 0));

  // Gently include on-parcel sculptures whose bounds protrude slightly above/around the nominal box,
  // ignoring distant GPS outliers (> 1.45x land diagonal) so the land cube always dominates the view.
  const maxOutlierRadiusM = Math.max(6, Math.hypot(landSpanU, landSpanV) * 1.45);
  const parcelIdUpper = String(volume.parcelId || '').trim().toUpperCase();
  const volRotDeg = Number(volume.rotationDeg || 0);

  let fittedToModels = false;
  let fittedModelCount = 0;
  let modelBaseLiftM = baseAltM;

  if (fitToModels && Array.isArray(sculptures) && sculptures.length > 0) {
    let mMinU = Infinity;
    let mMaxU = -Infinity;
    let mMinV = Infinity;
    let mMaxV = -Infinity;
    let mMinBaseAlt = Infinity;
    let mMaxTopAlt = -Infinity;

    for (const sc of sculptures) {
      if (!sc || sc.hidden) continue;
      const scPid = String(sc.parcelId || '').trim().toUpperCase();
      if (parcelIdUpper && scPid && scPid !== parcelIdUpper) continue;
      const rawLive =
        (typeof getLiveTransform === 'function' && sc.id ? getLiveTransform(sc.id) : null) ||
        sc.liveTransform ||
        null;
      const liveTransform =
        rawLive ||
        (sc.renderedSize &&
        (Number(sc.renderedSize.x) > 0 || Number(sc.renderedSize.y) > 0 || Number(sc.renderedSize.z) > 0)
          ? {
              lat: Number.isFinite(Number(sc.lat)) ? Number(sc.lat) : originLat,
              lng: Number.isFinite(Number(sc.lng)) ? Number(sc.lng) : originLng,
              anchorDx: Number(sc.anchorOffset?.dx || 0),
              anchorDz: Number(sc.anchorOffset?.dz || 0),
              parcelRotationDeg: volRotDeg,
              altitudeMeters: baseAltM + Math.max(0, Number(sc.anchorOffset?.dy || 0)),
              renderedSize: sc.renderedSize
            }
          : null);
      const target = resolveSculptureWorldTarget(sc, volume, liveTransform);
      if (!target) continue;
      const eastM = (target.lng - originLng) * mPerDegLng;
      const northM = (target.lat - originLat) * METERS_PER_DEG_LAT;
      if (!Number.isFinite(eastM) || !Number.isFinite(northM)) continue;
      if (Math.hypot(eastM, northM) > maxOutlierRadiusM) continue;

      const clampedW = Math.min(maxOutlierRadiusM, Math.max(0.5, Number(target.widthMeters || 1)));
      const clampedD = Math.min(maxOutlierRadiusM, Math.max(0.5, Number(target.depthMeters || 1)));
      const clampedH = Math.min(
        Math.max(effTopHeightM * 1.5, 40),
        Math.max(0.5, Number(target.heightMeters || 1))
      );
      const hw = clampedW * 0.5;
      const hd = clampedD * 0.5;
      const localCorners = [
        [-hw, -hd],
        [hw, -hd],
        [hw, hd],
        [-hw, hd]
      ];
      for (const [dx, dz] of localCorners) {
        const cornerPos = parcelLocalOffsetToWorldLatLng(
          target.lat,
          target.lng,
          dx,
          dz,
          Number(target.rotationDeg ?? volRotDeg)
        );
        const cEastM = (cornerPos.lng - originLng) * mPerDegLng;
        const cNorthM = (cornerPos.lat - originLat) * METERS_PER_DEG_LAT;
        const u = cEastM * cosB - cNorthM * sinB;
        const v = cEastM * sinB + cNorthM * cosB;
        if (u < mMinU) mMinU = u;
        if (u > mMaxU) mMaxU = u;
        if (v < mMinV) mMinV = v;
        if (v > mMaxV) mMaxV = v;
      }
      const scBase = Math.max(0, Number(target.baseAltitudeM || baseAltM));
      const scTop = scBase + clampedH;
      if (scBase < mMinBaseAlt) mMinBaseAlt = scBase;
      if (scTop > mMaxTopAlt) mMaxTopAlt = scTop;
      fittedModelCount += 1;
    }

    if (fittedModelCount > 0 && Number.isFinite(mMinU) && Number.isFinite(mMaxU)) {
      fittedToModels = true;
      const rawSpanU = Math.max(0.5, mMaxU - mMinU);
      const rawSpanV = Math.max(0.5, mMaxV - mMinV);
      const isSingle = fittedModelCount === 1;
      const padFactor = isSingle ? 1.36 : 1.18;
      const minFloorM = isSingle ? 1.35 : 1.8;
      const targetSpanU = Math.max(minFloorM, rawSpanU * padFactor);
      const targetSpanV = Math.max(minFloorM, rawSpanV * padFactor);
      const midModelU = (mMinU + mMaxU) * 0.5;
      const midModelV = (mMinV + mMaxV) * 0.5;
      minU = midModelU - targetSpanU * 0.5;
      maxU = midModelU + targetSpanU * 0.5;
      minV = midModelV - targetSpanV * 0.5;
      maxV = midModelV + targetSpanV * 0.5;
      modelBaseLiftM = Number.isFinite(mMinBaseAlt) ? mMinBaseAlt : baseAltM;
      const rawModelHeightM = Math.max(0.5, (Number.isFinite(mMaxTopAlt) ? mMaxTopAlt : modelBaseLiftM + 1) - modelBaseLiftM);
      effTopHeightM = Math.max(isSingle ? 0.85 : 0.9, rawModelHeightM * (isSingle ? 1.22 : 1.14));
    }
  }

  if (!fittedToModels && Array.isArray(sculptures) && sculptures.length > 0) {
    for (const sc of sculptures) {
      if (!sc || sc.hidden) continue;
      const scPid = String(sc.parcelId || '').trim().toUpperCase();
      if (parcelIdUpper && scPid && scPid !== parcelIdUpper) continue;
      const liveTransform =
        (typeof getLiveTransform === 'function' && sc.id ? getLiveTransform(sc.id) : null) ||
        sc.liveTransform ||
        null;
      const dxM = Number(sc.anchorOffset?.dx || 0);
      const dzM = Number(sc.anchorOffset?.dz || 0);
      const dyM =
        liveTransform && Number.isFinite(Number(liveTransform.altitudeMeters))
          ? Math.max(0, Number(liveTransform.altitudeMeters) - baseAltM)
          : Math.max(0, Number(sc.anchorOffset?.dy || 0));
      const scPos =
        liveTransform &&
        Number.isFinite(Number(liveTransform.worldLat)) &&
        Number.isFinite(Number(liveTransform.worldLng))
          ? { lat: Number(liveTransform.worldLat), lng: Number(liveTransform.worldLng) }
          : Number.isFinite(Number(sc.lat)) && Number.isFinite(Number(sc.lng))
            ? parcelLocalOffsetToWorldLatLng(
                Number(sc.lat),
                Number(sc.lng),
                dxM,
                dzM,
                volRotDeg
              )
            : parcelLocalOffsetToWorldLatLng(
                originLat,
                originLng,
                dxM,
                dzM,
                volRotDeg
              );
      const eastM = (scPos.lng - originLng) * mPerDegLng;
      const northM = (scPos.lat - originLat) * METERS_PER_DEG_LAT;
      if (!Number.isFinite(eastM) || !Number.isFinite(northM)) continue;
      if (Math.hypot(eastM, northM) > maxOutlierRadiusM) continue;
      const scScale = Math.max(0.25, Math.min(25, Number(sc.scale || 1)));
      const liveW = Number(liveTransform?.renderedSize?.x || sc.renderedSize?.x || 0);
      const liveH = Number(liveTransform?.renderedSize?.y || sc.renderedSize?.y || 0);
      const liveD = Number(liveTransform?.renderedSize?.z || sc.renderedSize?.z || 0);
      const estSpanM = Math.min(
        maxOutlierRadiusM * 0.5,
        Math.max(
          0,
          liveW > 0 ? liveW * 0.5 : 0,
          liveD > 0 ? liveD * 0.5 : 0,
          Number(sc.dimensions?.width || sc.boundingSize?.x || 0) * scScale * 0.5,
          Number(sc.dimensions?.depth || sc.boundingSize?.z || 0) * scScale * 0.5
        )
      );
      const estHeightM = Math.min(
        Math.max(effTopHeightM * 1.5, 40),
        Math.max(
          0,
          liveH > 0 ? liveH : 0,
          Number(sc.dimensions?.height || sc.boundingSize?.y || 0) * scScale
        )
      );
      const u = eastM * cosB - northM * sinB;
      const v = eastM * sinB + northM * cosB;
      if (u - estSpanM < minU) minU = u - estSpanM;
      if (u + estSpanM > maxU) maxU = u + estSpanM;
      if (v - estSpanM < minV) minV = v - estSpanM;
      if (v + estSpanM > maxV) maxV = v + estSpanM;
      if (dyM + estHeightM > effTopHeightM) {
        effTopHeightM = dyM + estHeightM;
      }
    }
  }

  const spanU = Math.max(0.8, Number.isFinite(maxU - minU) ? maxU - minU : landSpanU);
  const spanV = Math.max(0.8, Number.isFinite(maxV - minV) ? maxV - minV : landSpanV);
  const totalHeightM = (fittedToModels ? modelBaseLiftM : baseAltM) + effTopHeightM;
  const projectedHeightM = spanV * Math.cos(pitchRad) + effTopHeightM * Math.sin(pitchRad);

  const midU = Number.isFinite(minU) && Number.isFinite(maxU) ? (minU + maxU) / 2 : 0;
  const midV = Number.isFinite(minV) && Number.isFinite(maxV) ? (minV + maxV) / 2 : 0;
  const centerEastM = midU * cosB + midV * sinB;
  const centerNorthM = -midU * sinB + midV * cosB;
  const centerLat = originLat + centerNorthM / METERS_PER_DEG_LAT;
  const centerLng = originLng + centerEastM / mPerDegLng;

  const defaultTopInset = isMobile
    ? vh >= 520
      ? Math.min(232, Math.round(vh * 0.29))
      : Math.min(130, Math.round(vh * 0.34))
    : Math.min(132, Math.round(vh * 0.22));
  const defaultBottomInset = isMobile
    ? vh >= 520
      ? Math.min(118, Math.round(vh * 0.16))
      : Math.min(62, Math.round(vh * 0.18))
    : Math.min(72, Math.round(vh * 0.14));

  const effTopReserve =
    topInsetPx !== null && topInsetPx !== undefined && Number.isFinite(Number(topInsetPx))
      ? Math.max(24, Math.min(Math.floor(vh * 0.44), Math.round(Number(topInsetPx))))
      : defaultTopInset;
  const effBottomReserve =
    bottomInsetPx !== null && bottomInsetPx !== undefined && Number.isFinite(Number(bottomInsetPx))
      ? Math.max(20, Math.min(Math.floor(vh * 0.28), Math.round(Number(bottomInsetPx))))
      : defaultBottomInset;

  const sideMargin = isMobile ? 12 : 24;
  const usableW = Math.max(140, vw - sideMargin * 2);
  const usableH = Math.max(110, vh - effTopReserve - effBottomReserve);

  const safeFillX =
    fillRatioX !== null && fillRatioX !== undefined && Number.isFinite(Number(fillRatioX))
      ? Math.max(0.5, Math.min(0.92, Number(fillRatioX)))
      : fittedToModels
        ? isMobile
          ? 0.78
          : 0.74
        : isMobile
          ? 0.84
          : 0.78;
  const safeFillY =
    fillRatioY !== null && fillRatioY !== undefined && Number.isFinite(Number(fillRatioY))
      ? Math.max(0.5, Math.min(0.92, Number(fillRatioY)))
      : fittedToModels
        ? isMobile
          ? 0.76
          : 0.72
        : isMobile
          ? 0.82
          : 0.78;

  const cosLat = Math.max(0.1, Math.cos((centerLat * Math.PI) / 180));
  const metersPerPxAtZ0 = (EARTH_CIRCUMFERENCE_M * cosLat) / 512;

  const targetMetersPerPx = Math.max(
    spanU / (usableW * safeFillX),
    Math.max(0.8, projectedHeightM) / (usableH * safeFillY)
  );
  const rawZoom = Math.log2(metersPerPxAtZ0 / Math.max(0.0012, targetMetersPerPx));
  const zoom = Math.max(Number(minZoom) || 10.5, Math.min(Number(maxZoom) || 23.4, rawZoom));
  const actualMetersPerPx = metersPerPxAtZ0 / Math.pow(2, zoom);

  // Shift ground anchor downward by half the extruded prism vertical lift so the full 3D cube
  // centers optically inside the open vertical band [effTopReserve, vh - effBottomReserve].
  const halfHeightLiftPx = Math.round(
    ((totalHeightM * Math.sin(pitchRad)) / Math.max(0.002, actualMetersPerPx)) * 0.5
  );
  const maxCombinedPad = Math.floor(vh * 0.74);
  const desiredTopPad = effTopReserve + Math.max(0, halfHeightLiftPx);
  const padBottom = Math.min(Math.floor(vh * 0.28), effBottomReserve);
  const padTop = Math.max(
    effTopReserve,
    Math.min(Math.floor(vh * 0.56), Math.max(effTopReserve, maxCombinedPad - padBottom), desiredTopPad)
  );

  const projectedWidthPx = spanU / actualMetersPerPx;
  const projectedHeightPx = projectedHeightM / actualMetersPerPx;

  return {
    center: [centerLng, centerLat],
    zoom: Number(zoom.toFixed(2)),
    pitch,
    bearing,
    padding: {
      top: padTop,
      bottom: padBottom,
      left: sideMargin,
      right: sideMargin
    },
    metersPerPixel: Number(actualMetersPerPx.toFixed(4)),
    projectedWidthPx: Number(projectedWidthPx.toFixed(1)),
    projectedHeightPx: Number(projectedHeightPx.toFixed(1)),
    viewportWidthFill: Number((projectedWidthPx / vw).toFixed(3)),
    viewportHeightFill: Number((projectedHeightPx / usableH).toFixed(3)),
    fittedToModels,
    fittedModelCount
  };
}

/**
 * Convenience wrapper for showcase Land open views: frames active on-parcel models tightly to fill
 * the viewport (1 model fills like a hero showcase; multiple models frame their combined cluster),
 * falling back seamlessly to the full Land prism when the land has 0 models.
 */
export function computeShowcaseModelsCameraFit(volume, options = {}) {
  return computeShowcaseLandCameraFit(volume, {
    ...options,
    fitToModels: true
  });
}

/**
 * Decides whether a single-Land showcase view should perform its one-shot automatic camera refit
 * after async 3D sculpture bounds finish hydrating/loading on first visit.
 * Never overrides user drag/zoom gestures, runs at most once per parcel, and skips tiny no-op
 * deltas so already-fitted lands experience zero visual jitter.
 */
export function shouldAutoRefitAfterModelBoundsLoad({
  showcaseMode = false,
  mapReady = false,
  parcelId = '',
  alreadyRefittedParcelId = '',
  userMoved = false,
  userDragged = false,
  threeLoadingCount = 0,
  hydratingModelsCount = 0,
  loadedThree3dCount = 0,
  hasVisibleModels = false,
  currentZoom = null,
  nextZoom = null,
  currentCenter = null,
  nextCenter = null,
  minZoomDelta = 0.08,
  minCenterDeltaDeg = 0.000004
} = {}) {
  const pid = String(parcelId || '').trim().toUpperCase();
  if (!showcaseMode || !mapReady || !pid) {
    return { ready: false, shouldRefit: false, markDone: false };
  }
  const donePid = String(alreadyRefittedParcelId || '').trim().toUpperCase();
  if (donePid === pid) {
    return { ready: false, shouldRefit: false, markDone: false };
  }
  if (userMoved || userDragged) {
    return { ready: true, shouldRefit: false, markDone: true };
  }
  if (Number(threeLoadingCount) > 0 || Number(hydratingModelsCount) > 0) {
    return { ready: false, shouldRefit: false, markDone: false };
  }
  if (!hasVisibleModels || Number(loadedThree3dCount) <= 0) {
    return { ready: false, shouldRefit: false, markDone: false };
  }
  const zoomChanged =
    Number.isFinite(Number(currentZoom)) && Number.isFinite(Number(nextZoom))
      ? Math.abs(Number(nextZoom) - Number(currentZoom)) >= minZoomDelta
      : true;
  const centerChanged =
    Array.isArray(currentCenter) &&
    Array.isArray(nextCenter) &&
    currentCenter.length >= 2 &&
    nextCenter.length >= 2 &&
    Number.isFinite(Number(currentCenter[0])) &&
    Number.isFinite(Number(currentCenter[1])) &&
    Number.isFinite(Number(nextCenter[0])) &&
    Number.isFinite(Number(nextCenter[1]))
      ? Math.hypot(
          Number(nextCenter[0]) - Number(currentCenter[0]),
          Number(nextCenter[1]) - Number(currentCenter[1])
        ) >= minCenterDeltaDeg
      : false;
  return {
    ready: true,
    shouldRefit: zoomChanged || centerChanged,
    markDone: true
  };
}

function normalizeExpandedGroupEntry(item) {
  if (!item || typeof item !== 'object') return null;
  const vol =
    item.volume &&
    Array.isArray(item.volume.corners) &&
    item.volume.corners.length >= 4 &&
    Number.isFinite(Number(item.volume.centerLat)) &&
    Number.isFinite(Number(item.volume.centerLng))
      ? item.volume
      : resolveParcelVolume(item.parcel || item);
  if (!vol || !Number.isFinite(Number(vol.centerLat)) || !Number.isFinite(Number(vol.centerLng))) {
    return null;
  }
  const parcelId = String(
    item.parcel?.parcelId || item.parcelId || vol.parcelId || ''
  )
    .trim()
    .toUpperCase();
  const diagM = Math.max(
    2,
    Math.hypot(Number(vol.widthMeters || 4), Number(vol.depthMeters || 4))
  );
  return {
    item,
    parcelId,
    volume: vol,
    centerLat: Number(vol.centerLat),
    centerLng: Number(vol.centerLng),
    diagM,
    radiusM: diagM * 0.5
  };
}

/**
 * Selects the targeted land plus ONLY immediately adjacent/nearby lands that belong
 * to the same tight local group, excluding distant lands (e.g. 0.3-0.5 mi across town)
 * so expanding the mobile map never zooms out to city scale.
 */
export function selectNearbyExpandedLandGroup(
  targetEntryOrParcel,
  entriesOrParcels = [],
  {
    maxLands = 8,
    maxEdgeGapMeters = null,
    maxClusterSpanMeters = null,
    maxAbsoluteSpanMeters = 180
  } = {}
) {
  const normalizedAll = [];
  const seenIds = new Set();
  for (const raw of entriesOrParcels || []) {
    const norm = normalizeExpandedGroupEntry(raw);
    if (!norm) continue;
    const key = norm.parcelId || `${norm.centerLat.toFixed(6)},${norm.centerLng.toFixed(6)}`;
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    normalizedAll.push(norm);
  }

  let anchor = normalizeExpandedGroupEntry(targetEntryOrParcel);
  if (anchor && anchor.parcelId) {
    const matching = normalizedAll.find((n) => n.parcelId === anchor.parcelId);
    if (matching) anchor = matching;
  }
  if (!anchor) {
    anchor = normalizedAll[0] || null;
  }
  if (!anchor) return [];

  const targetDiagM = Math.max(4, anchor.diagM);
  const edgeThresholdM =
    maxEdgeGapMeters !== null &&
    maxEdgeGapMeters !== undefined &&
    Number.isFinite(Number(maxEdgeGapMeters)) &&
    Number(maxEdgeGapMeters) >= 0
      ? Number(maxEdgeGapMeters)
      : Math.max(18, Math.min(45, targetDiagM * 1.6));
  const spanLimitM =
    maxClusterSpanMeters !== null &&
    maxClusterSpanMeters !== undefined &&
    Number.isFinite(Number(maxClusterSpanMeters)) &&
    Number(maxClusterSpanMeters) > 0
      ? Number(maxClusterSpanMeters)
      : Math.min(maxAbsoluteSpanMeters, Math.max(24, targetDiagM * 4.8));

  const edgeGap = (a, b) =>
    Math.max(
      0,
      haversineMeters(a.centerLat, a.centerLng, b.centerLat, b.centerLng) -
        a.radiusM -
        b.radiusM
    );

  const mPerDegLng = metersPerDegLngAtLat(anchor.centerLat);
  const computeGroupMaxAxisSpan = (group) => {
    let minE = Infinity;
    let maxE = -Infinity;
    let minN = Infinity;
    let maxN = -Infinity;
    for (const member of group) {
      const corners =
        Array.isArray(member.volume.corners) && member.volume.corners.length > 0
          ? member.volume.corners
          : [[member.centerLng, member.centerLat]];
      for (const [cLng, cLat] of corners) {
        const e = (Number(cLng) - anchor.centerLng) * mPerDegLng;
        const n = (Number(cLat) - anchor.centerLat) * METERS_PER_DEG_LAT;
        if (e < minE) minE = e;
        if (e > maxE) maxE = e;
        if (n < minN) minN = n;
        if (n > maxN) maxN = n;
      }
    }
    if (!Number.isFinite(minE) || !Number.isFinite(minN)) return 0;
    return Math.max(maxE - minE, maxN - minN);
  };

  const selected = [anchor];
  const anchorKey =
    anchor.parcelId || `${anchor.centerLat.toFixed(6)},${anchor.centerLng.toFixed(6)}`;
  const remaining = normalizedAll.filter((n) => {
    const key = n.parcelId || `${n.centerLat.toFixed(6)},${n.centerLng.toFixed(6)}`;
    return key !== anchorKey;
  });

  while (selected.length < maxLands && remaining.length > 0) {
    let bestIdx = -1;
    let bestGap = Infinity;
    let bestAnchorDist = Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let minGap = Infinity;
      for (const member of selected) {
        const g = edgeGap(member, cand);
        if (g < minGap) minGap = g;
      }
      const distFromAnchor = haversineMeters(
        anchor.centerLat,
        anchor.centerLng,
        cand.centerLat,
        cand.centerLng
      );
      if (
        minGap < bestGap - 1e-6 ||
        (Math.abs(minGap - bestGap) <= 1e-6 && distFromAnchor < bestAnchorDist)
      ) {
        bestGap = minGap;
        bestAnchorDist = distFromAnchor;
        bestIdx = i;
      }
    }
    if (bestIdx === -1 || bestGap > edgeThresholdM) break;

    const [cand] = remaining.splice(bestIdx, 1);
    if (computeGroupMaxAxisSpan([...selected, cand]) <= spanLimitM) {
      selected.push(cand);
    }
  }

  return selected.map((entry) => entry.item);
}

/**
 * Computes a tight 3D isometric camera fit for the expanded mobile map view,
 * framing either the targeted land or its immediately adjacent nearby land group
 * so the land(s) fill 80-90% of the mobile viewport.
 */
export function computeExpandedMobileMapFit({
  targetEntry = null,
  entries = [],
  viewportWidth = 390,
  viewportHeight = 600,
  bearingOffsetDeg = 0,
  targetFillRatio = 0.85,
  maxZoom = 22.4,
  minZoom = 10.5,
  includeNearbyGroup = true
} = {}) {
  const groupItems = includeNearbyGroup
    ? selectNearbyExpandedLandGroup(targetEntry, entries)
    : targetEntry
      ? [targetEntry]
      : [];
  const normalizedGroup = groupItems.map(normalizeExpandedGroupEntry).filter(Boolean);
  if (normalizedGroup.length === 0) return null;

  const anchorVol = normalizedGroup[0].volume;
  const vw = Math.max(200, Number(viewportWidth) || 390);
  const vh = Math.max(200, Number(viewportHeight) || 600);
  const pitch = 55;
  const pitchRad = (pitch * Math.PI) / 180;
  const bearing = normalizeSignedBearing(
    (Number(anchorVol.rotationDeg) || 0) - 45 + Number(bearingOffsetDeg || 0)
  );
  const bearingRad = (bearing * Math.PI) / 180;
  const cosB = Math.cos(bearingRad);
  const sinB = Math.sin(bearingRad);

  const originLat = Number(anchorVol.centerLat);
  const originLng = Number(anchorVol.centerLng);
  const mPerDegLng = metersPerDegLngAtLat(originLat);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let maxTotalHeightM = 0;

  for (const entry of normalizedGroup) {
    const vol = entry.volume;
    const totalH = Math.max(0, Number(vol.baseAltitudeM || 0)) + Math.max(0, Number(vol.heightMeters || 0));
    if (totalH > maxTotalHeightM) maxTotalHeightM = totalH;
    const corners =
      Array.isArray(vol.corners) && vol.corners.length > 0
        ? vol.corners
        : [[vol.centerLng, vol.centerLat]];
    for (const [rawLng, rawLat] of corners) {
      const cLng = Number(rawLng);
      const cLat = Number(rawLat);
      if (!Number.isFinite(cLng) || !Number.isFinite(cLat)) continue;
      if (cLat < minLat) minLat = cLat;
      if (cLat > maxLat) maxLat = cLat;
      if (cLng < minLng) minLng = cLng;
      if (cLng > maxLng) maxLng = cLng;
      const eastM = (cLng - originLng) * mPerDegLng;
      const northM = (cLat - originLat) * METERS_PER_DEG_LAT;
      const u = eastM * cosB - northM * sinB;
      const v = eastM * sinB + northM * cosB;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
  }

  const spanU = Math.max(1.0, Number.isFinite(maxU - minU) ? maxU - minU : anchorVol.widthMeters);
  const spanV = Math.max(1.0, Number.isFinite(maxV - minV) ? maxV - minV : anchorVol.depthMeters);
  const midU = Number.isFinite(minU) && Number.isFinite(maxU) ? (minU + maxU) / 2 : 0;
  const midV = Number.isFinite(minV) && Number.isFinite(maxV) ? (minV + maxV) / 2 : 0;

  const centerEastM = midU * cosB + midV * sinB;
  const centerNorthM = -midU * sinB + midV * cosB;
  const centerLat = originLat + centerNorthM / METERS_PER_DEG_LAT;
  const centerLng = originLng + centerEastM / mPerDegLng;

  const projectedHeightM =
    spanV * Math.cos(pitchRad) + maxTotalHeightM * Math.sin(pitchRad);

  const cosLat = Math.max(0.1, Math.cos((centerLat * Math.PI) / 180));
  const metersPerPxAtZ0 = (EARTH_CIRCUMFERENCE_M * cosLat) / 512;

  const fill = Math.max(0.8, Math.min(0.9, Number(targetFillRatio) || 0.85));
  const usableW = vw;
  const usableH = Math.max(160, vh - 80);

  const targetMetersPerPx = Math.max(
    spanU / (usableW * fill),
    Math.max(1.0, projectedHeightM) / (usableH * fill)
  );
  const rawZoom = Math.log2(metersPerPxAtZ0 / Math.max(0.004, targetMetersPerPx));
  const zoom = Math.max(minZoom, Math.min(maxZoom, rawZoom));
  const actualMetersPerPx = metersPerPxAtZ0 / Math.pow(2, zoom);

  const halfHeightLiftPx = Math.round(
    ((maxTotalHeightM * Math.sin(pitchRad)) / Math.max(0.01, actualMetersPerPx)) * 0.5
  );
  const padTop = Math.min(Math.floor(vh * 0.36), Math.max(66, 36 + Math.max(0, halfHeightLiftPx)));
  const padBottom = 38;

  const projectedWidthPx = spanU / actualMetersPerPx;
  const projectedHeightPx = projectedHeightM / actualMetersPerPx;

  return {
    center: [centerLng, centerLat],
    zoom: Number(zoom.toFixed(2)),
    pitch,
    bearing,
    padding: {
      top: padTop,
      bottom: padBottom,
      left: 10,
      right: 10
    },
    metersPerPixel: Number(actualMetersPerPx.toFixed(4)),
    groupItems: normalizedGroup.map((n) => n.item),
    groupVolumes: normalizedGroup.map((n) => n.volume),
    boundsLngLat: [
      [minLng, minLat],
      [maxLng, maxLat]
    ],
    boundsLatLng: [
      [minLat, minLng],
      [maxLat, maxLng]
    ],
    projectedWidthPx: Number(projectedWidthPx.toFixed(1)),
    projectedHeightPx: Number(projectedHeightPx.toFixed(1)),
    viewportWidthFill: Number((projectedWidthPx / usableW).toFixed(3)),
    viewportHeightFill: Number((projectedHeightPx / usableH).toFixed(3))
  };
}

/**
 * Resolves the exact world coordinates (lat, lng) and 3D bounding size of a sculpture/object
 * placed inside a Land parcel, honoring live Three.js transform or parcel anchorOffset.
 */
export function resolveSculptureWorldTarget(sculpture, volume = null, liveTransform = null) {
  if (!sculpture && !liveTransform) return null;

  const volLat = Number(volume?.centerLat);
  const volLng = Number(volume?.centerLng);
  const volRotDeg = Number(volume?.rotationDeg || 0);
  const baseAlt = Number(volume?.baseAltitudeM || 0);

  let lat = NaN;
  let lng = NaN;
  let widthM = 0;
  let depthM = 0;
  let heightM = 0;
  let baseLiftM = baseAlt;

  const isFiniteCoord = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const hasLiveWorld = Boolean(
    liveTransform && isFiniteCoord(liveTransform.worldLat) && isFiniteCoord(liveTransform.worldLng)
  );
  const hasLiveBase = Boolean(
    liveTransform && isFiniteCoord(liveTransform.lat) && isFiniteCoord(liveTransform.lng)
  );

  if (hasLiveWorld || hasLiveBase) {
    if (hasLiveWorld) {
      lat = Number(liveTransform.worldLat);
      lng = Number(liveTransform.worldLng);
    } else {
      const wPos = parcelLocalOffsetToWorldLatLng(
        Number(liveTransform.lat),
        Number(liveTransform.lng),
        Number(liveTransform.anchorDx || 0),
        Number(liveTransform.anchorDz || 0),
        Number(liveTransform.parcelRotationDeg ?? volRotDeg)
      );
      lat = wPos.lat;
      lng = wPos.lng;
    }
    const fallbackScale = sculpture ? extractSculptureScale(sculpture) : 1;
    const fallbackDims = sculpture ? extractSculptureBaseDimensions(sculpture) : null;
    widthM = Math.max(
      0.5,
      Number(liveTransform.renderedSize?.x || 0) ||
        Number(sculpture?.dimensions?.width || fallbackDims?.width || 1.2) * fallbackScale
    );
    heightM = Math.max(
      0.5,
      Number(liveTransform.renderedSize?.y || 0) ||
        Number(sculpture?.dimensions?.height || fallbackDims?.height || 1.2) * fallbackScale
    );
    depthM = Math.max(
      0.5,
      Number(liveTransform.renderedSize?.z || 0) ||
        Number(sculpture?.dimensions?.depth || fallbackDims?.depth || 1.2) * fallbackScale
    );
    baseLiftM = isFiniteCoord(liveTransform.altitudeMeters)
      ? Number(liveTransform.altitudeMeters)
      : baseAlt;
  } else if (sculpture) {
    const rawLat = Number(sculpture.lat);
    const rawLng = Number(sculpture.lng);
    const originLat = Number.isFinite(rawLat) ? rawLat : volLat;
    const originLng = Number.isFinite(rawLng) ? rawLng : volLng;
    if (Number.isFinite(originLat) && Number.isFinite(originLng)) {
      const dxM = Number(sculpture.anchorOffset?.dx || 0);
      const dyM = Math.max(0, Number(sculpture.anchorOffset?.dy || 0));
      const dzM = Number(sculpture.anchorOffset?.dz || 0);
      const wPos = parcelLocalOffsetToWorldLatLng(originLat, originLng, dxM, dzM, volRotDeg);
      lat = wPos.lat;
      lng = wPos.lng;
      baseLiftM = baseAlt + dyM;
    }
    const userScale = extractSculptureScale(sculpture);
    const baseDims = extractSculptureBaseDimensions(sculpture);
    widthM = Math.max(
      0.5,
      Number(liveTransform?.renderedSize?.x || 0) ||
        Number(sculpture.dimensions?.width || baseDims.width || 1.2) * userScale
    );
    depthM = Math.max(
      0.5,
      Number(liveTransform?.renderedSize?.z || 0) ||
        Number(sculpture.dimensions?.depth || baseDims.depth || 1.2) * userScale
    );
    heightM = Math.max(
      0.5,
      Number(liveTransform?.renderedSize?.y || 0) ||
        Number(sculpture.dimensions?.height || baseDims.height || 1.2) * userScale
    );
  }

  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  return {
    lat,
    lng,
    widthMeters: widthM,
    depthMeters: depthM,
    heightMeters: heightM,
    baseAltitudeM: baseLiftM,
    rotationDeg: volRotDeg
  };
}

/**
 * Computes exact isometric camera framing centered squarely on a single 3D sculpture/object
 * (with comfortable framing margin so the full object + its base stay crisply centered).
 */
export function computeSculptureIsometricCameraFit(
  sculpture,
  volume = null,
  {
    viewportWidth = 600,
    viewportHeight = 320,
    bearingOffsetDeg = 0,
    liveTransform = null,
    showcaseMode = false,
    topInsetPx = null,
    bottomInsetPx = null,
    isMobile = null,
    maxZoom = null
  } = {}
) {
  const target = resolveSculptureWorldTarget(sculpture, volume, liveTransform);
  if (!target) return null;

  const vw = Math.max(200, Number(viewportWidth) || 600);
  const vh = Math.max(180, Number(viewportHeight) || 320);

  const explicitMaxZoom =
    maxZoom !== null && maxZoom !== undefined && Number.isFinite(Number(maxZoom)) && Number(maxZoom) > 0
      ? Number(maxZoom)
      : null;

  if (showcaseMode || topInsetPx !== null || bottomInsetPx !== null) {
    const baseVolume =
      volume && Number.isFinite(Number(volume.centerLat)) && Number.isFinite(Number(volume.centerLng))
        ? volume
        : (() => {
            const fallbackSpan = Math.max(4, target.widthMeters * 2, target.depthMeters * 2);
            const { corners, ring } = computeOrientedFootprintLngLat({
              lat: target.lat,
              lng: target.lng,
              widthMeters: fallbackSpan,
              depthMeters: fallbackSpan,
              rotationDeg: target.rotationDeg
            });
            return {
              parcelId: sculpture?.parcelId || '',
              geohash: sculpture?.geohash || '',
              centerLat: target.lat,
              centerLng: target.lng,
              widthMeters: fallbackSpan,
              depthMeters: fallbackSpan,
              heightMeters: Math.max(2, target.heightMeters),
              baseAltitudeM: target.baseAltitudeM,
              rotationDeg: target.rotationDeg,
              corners,
              ring
            };
          })();
    const fit = computeShowcaseLandCameraFit(baseVolume, {
      viewportWidth: vw,
      viewportHeight: vh,
      bearingOffsetDeg,
      topInsetPx,
      bottomInsetPx,
      isMobile: typeof isMobile === 'boolean' ? isMobile : vw < 520,
      maxZoom: explicitMaxZoom ?? 23.4,
      sculptures: [sculpture],
      getLiveTransform: liveTransform ? () => liveTransform : null,
      fitToModels: true
    });
    if (fit && fit.fittedToModels) return fit;
  }

  // Frame comfortably around the object (floor minimum 3.2m so tiny objects don't over-zoom into blank tiles)
  const frameW = Math.max(3.2, target.widthMeters * 1.45);
  const frameD = Math.max(3.2, target.depthMeters * 1.45);
  const frameH = Math.max(2.0, target.heightMeters * 1.25);
  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: target.lat,
    lng: target.lng,
    widthMeters: frameW,
    depthMeters: frameD,
    rotationDeg: target.rotationDeg
  });

  const objVolume = {
    parcelId: sculpture?.parcelId || volume?.parcelId || '',
    geohash: sculpture?.geohash || volume?.geohash || '',
    centerLat: target.lat,
    centerLng: target.lng,
    widthMeters: frameW,
    depthMeters: frameD,
    heightMeters: frameH,
    baseAltitudeM: target.baseAltitudeM,
    rotationDeg: target.rotationDeg,
    corners,
    ring
  };

  return computeIsometricCameraFit(objVolume, {
    viewportWidth: vw,
    viewportHeight: vh,
    viewMode: 'isometric',
    bearingOffsetDeg,
    maxZoom: explicitMaxZoom ?? (vw <= 520 ? 20.6 : 21.4)
  });
}

/**
 * Computes a zoom & vertical framing target for an active 3D draft land in MapView3D so the
 * ENTIRE 3D volume — floor, vertical walls, top rectangle, and elevated ↕ height handle —
 * stays comfortably visible and draggable inside the viewport without clipping at the top.
 */
export function computeDraft3DAutoFit(
  draft,
  {
    viewportWidth = 840,
    viewportHeight = 540,
    pitchDeg = 52,
    bearingDeg = -45,
    topClearancePx = 96,
    bottomClearancePx = 56,
    sideClearancePx = 48,
    minZoom = 3,
    maxZoom = 18.2
  } = {}
) {
  const centerLat = Number(draft?.centerLat ?? draft?.lat);
  const centerLng = Number(draft?.centerLng ?? draft?.lng);
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng)) return null;

  const vw = Math.max(240, Number(viewportWidth) || 840);
  const vh = Math.max(200, Number(viewportHeight) || 540);
  const pitch = Math.max(0, Math.min(68, Number(pitchDeg) || 0));
  const bearing = Number.isFinite(Number(bearingDeg)) ? Number(bearingDeg) : 0;
  const pitchRad = (pitch * Math.PI) / 180;
  const bearingRad = (bearing * Math.PI) / 180;
  const cosB = Math.cos(bearingRad);
  const sinB = Math.sin(bearingRad);

  const widthM = Math.max(2, Number(draft?.widthMeters || 14));
  const depthM = Math.max(2, Number(draft?.depthMeters || 14));
  const baseAltM = Math.max(0, Number(draft?.baseAltitudeM || 0));
  const heightM = Math.max(2, Number(draft?.heightMeters || 18));
  const totalTopAltM = baseAltM + heightM;

  let spanU = widthM;
  let spanV = depthM;
  if (Array.isArray(draft?.corners) && draft.corners.length >= 4) {
    const mPerDegLng = metersPerDegLngAtLat(centerLat);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (const [cLng, cLat] of draft.corners.slice(0, 4)) {
      const eastM = (Number(cLng) - centerLng) * mPerDegLng;
      const northM = (Number(cLat) - centerLat) * METERS_PER_DEG_LAT;
      const u = eastM * cosB - northM * sinB;
      const v = eastM * sinB + northM * cosB;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    if (Number.isFinite(maxU - minU) && Number.isFinite(maxV - minV)) {
      spanU = Math.max(2, maxU - minU);
      spanV = Math.max(2, maxV - minV);
    }
  } else {
    const rotRad = ((Number(draft?.rotationDeg || 0) - bearing) * Math.PI) / 180;
    const cR = Math.abs(Math.cos(rotRad));
    const sR = Math.abs(Math.sin(rotRad));
    spanU = Math.max(2, widthM * cR + depthM * sR);
    spanV = Math.max(2, widthM * sR + depthM * cR);
  }

  // Include slight perspective foreshortening margin (1.18x) on vertical altitude so tall 150-250m
  // prisms never approach the camera near-plane or clip their top rectangle above the viewport.
  const verticalLiftM = totalTopAltM * Math.sin(pitchRad) * 1.18;
  const projectedHeightM = spanV * Math.cos(pitchRad) + verticalLiftM;

  const cosLat = Math.max(0.1, Math.cos((centerLat * Math.PI) / 180));
  const metersPerPxAtZ0 = (EARTH_CIRCUMFERENCE_M * cosLat) / 512;

  const usableW = Math.max(140, vw - sideClearancePx * 2);
  const usableH = Math.max(120, vh - topClearancePx - bottomClearancePx);
  const fillX = 0.68;
  const fillY = 0.64;

  const targetMetersPerPx = Math.max(
    spanU / (usableW * fillX),
    Math.max(1, projectedHeightM) / (usableH * fillY)
  );

  const rawZoom = Math.log2(metersPerPxAtZ0 / Math.max(0.01, targetMetersPerPx));
  const zoom = Number(Math.max(minZoom, Math.min(maxZoom, rawZoom)).toFixed(2));
  const actualMetersPerPx = metersPerPxAtZ0 / Math.pow(2, zoom);

  // Shift ground anchor slightly downward so tall extruded volumes sit optically centered below top HUD
  const halfLiftPx =
    pitch < 4
      ? 0
      : Math.round(((totalTopAltM * Math.sin(pitchRad)) / Math.max(0.05, actualMetersPerPx)) * 0.42);
  const maxTopPad = Math.floor(vh * 0.38);
  const padTop = pitch < 4 ? 24 : Math.min(maxTopPad, Math.max(28, 20 + halfLiftPx));

  return {
    center: [centerLng, centerLat],
    zoom,
    pitch,
    bearing,
    padding: {
      top: padTop,
      bottom: 24,
      left: 20,
      right: 20
    },
    metersPerPixel: Number(actualMetersPerPx.toFixed(4))
  };
}

/**
 * Computes a clean cartographic scale bar (metric or imperial) for a given latitude and MapLibre zoom level.
 * @param {number} lat
 * @param {number} zoom
 * @param {number} [maxWidthPx]
 * @param {'imperial' | 'metric'} [unitSystem='metric']
 */
export function computeScaleBarForZoom(lat, zoom, maxWidthPx = 92, unitSystem = 'metric') {
  const isImp = normalizeUnitSystem(unitSystem) === 'imperial';
  const nLat = Number(lat);
  const nZoom = Number(zoom);
  if (!Number.isFinite(nLat) || !Number.isFinite(nZoom)) {
    return isImp
      ? { meters: 15.24, widthPx: 64, label: '50 ft' }
      : { meters: 20, widthPx: 64, label: '20 m' };
  }
  const cosLat = Math.max(0.1, Math.cos((nLat * Math.PI) / 180));
  const metersPerPx = (EARTH_CIRCUMFERENCE_M * cosLat) / (512 * Math.pow(2, nZoom));
  const maxMeters = metersPerPx * Math.max(40, maxWidthPx);

  if (isImp) {
    const maxFeet = maxMeters * FEET_PER_METER;
    let chosenFt = SCALE_STEPS_FT[0];
    for (const step of SCALE_STEPS_FT) {
      if (step <= maxFeet) {
        chosenFt = step;
      } else {
        break;
      }
    }
    const chosenMeters = chosenFt / FEET_PER_METER;
    const widthPx = Math.max(
      28,
      Math.min(maxWidthPx, Math.round(chosenMeters / Math.max(0.001, metersPerPx)))
    );
    let label = `${chosenFt} ft`;
    if (chosenFt === 1320) label = '0.25 mi';
    else if (chosenFt === 2640) label = '0.5 mi';
    else if (chosenFt >= 5280) label = `${chosenFt / 5280} mi`;
    return { meters: Number(chosenMeters.toFixed(2)), widthPx, label };
  }

  let chosen = SCALE_STEPS_M[0];
  for (const step of SCALE_STEPS_M) {
    if (step <= maxMeters) {
      chosen = step;
    } else {
      break;
    }
  }
  const widthPx = Math.max(28, Math.min(maxWidthPx, Math.round(chosen / Math.max(0.001, metersPerPx))));
  const label = chosen >= 1000 ? `${chosen / 1000} km` : `${chosen} m`;
  return { meters: chosen, widthPx, label };
}

/**
 * Formats coordinates into human-readable cardinal degrees (e.g. "37.77493° N, 122.41942° W").
 */
export function formatCardinalCoords(lat, lng) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return '';
  const latDir = nLat >= 0 ? 'N' : 'S';
  const lngDir = nLng >= 0 ? 'E' : 'W';
  return `${Math.abs(nLat).toFixed(5)}° ${latDir}, ${Math.abs(nLng).toFixed(5)}° ${lngDir}`;
}

/**
 * Maps a compass bearing in degrees to an 8-point cardinal label.
 */
export function formatBearingCardinal(bearingDeg = 0) {
  const wrapped = (((Number(bearingDeg) || 0) % 360) + 360) % 360;
  const idx = Math.round(wrapped / 45) % 8;
  return { label: CARDINAL_DIRS[idx], degrees: Math.round(wrapped) };
}

/**
 * Computes compass bearing (0° = North, 90° = East) from point A to point B.
 */
export function computeBearingBetween(fromLat, fromLng, toLat, toLng) {
  const lat1 = (Number(fromLat) * Math.PI) / 180;
  const lat2 = (Number(toLat) * Math.PI) / 180;
  const dLng = ((Number(toLng) - Number(fromLng)) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  const deg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return formatBearingCardinal(deg);
}

/**
 * Builds structured geographic metadata & spatial context cues for a parcel inside Land Management.
 */
export function buildParcelGeoSummary(
  parcel,
  { allParcels = [], userLocation = null, placeContext = null, unitSystem = 'metric' } = {}
) {
  const volume = resolveParcelVolume(parcel);
  if (!volume) return null;

  const cardinalCoords = formatCardinalCoords(volume.centerLat, volume.centerLng);
  const rawCoords = `${volume.centerLat.toFixed(6)}, ${volume.centerLng.toFixed(6)}`;
  const googleMapsUrl = buildGoogleMapsLandUrl(volume.centerLat, volume.centerLng);

  const rawArea = Number.isFinite(Number(volume.footprintAreaSqM))
    ? Number(volume.footprintAreaSqM)
    : volume.widthMeters * volume.depthMeters;
  const rawVolM3 = Number.isFinite(Number(volume.volumeCubicM))
    ? Number(volume.volumeCubicM)
    : rawArea * volume.heightMeters;
  const rot = Math.round(volume.rotationDeg || 0);
  const tripleStr = formatDimensionTriple(
    volume.widthMeters,
    volume.depthMeters,
    volume.heightMeters,
    unitSystem
  );
  const areaStr = formatArea(rawArea, unitSystem);
  const volStr = formatVolume(rawVolM3, unitSystem);
  const dimensionsLabel = areaStr ? `${tripleStr} · ${areaStr}` : tripleStr;
  const volumeLabel = `${volStr}${rot ? ` · ${rot}° rot` : ''}`;

  let distanceFromUserLabel = '';
  if (
    userLocation &&
    Number.isFinite(Number(userLocation.lat)) &&
    Number.isFinite(Number(userLocation.lng))
  ) {
    const distM = haversineMeters(
      Number(userLocation.lat),
      Number(userLocation.lng),
      volume.centerLat,
      volume.centerLng
    );
    const dir = computeBearingBetween(
      Number(userLocation.lat),
      Number(userLocation.lng),
      volume.centerLat,
      volume.centerLng
    );
    distanceFromUserLabel =
      distM < 30
        ? 'At your location'
        : `${formatDistanceMeters(distM, unitSystem)} ${dir.label} of you`;
  }

  let nearestOwnedLand = null;
  for (const other of allParcels || []) {
    if (!other || other.parcelId === parcel?.parcelId) continue;
    const otherVol = resolveParcelVolume(other);
    if (!otherVol) continue;
    const distM = haversineMeters(
      volume.centerLat,
      volume.centerLng,
      otherVol.centerLat,
      otherVol.centerLng
    );
    if (!nearestOwnedLand || distM < nearestOwnedLand.distanceMeters) {
      // Bearing FROM other land TO this land, so "<dist> <dir> of <otherName>" is geographically accurate
      const dir = computeBearingBetween(
        otherVol.centerLat,
        otherVol.centerLng,
        volume.centerLat,
        volume.centerLng
      );
      nearestOwnedLand = {
        parcelId: other.parcelId,
        name: resolveLandDisplayName(other),
        distanceMeters: distM,
        distanceLabel: formatDistanceMeters(distM, unitSystem),
        cardinal: dir.label
      };
    }
  }

  const placePrimary =
    String(placeContext?.shortLabel || '').trim() ||
    [placeContext?.street, placeContext?.neighborhood, placeContext?.city, placeContext?.region]
      .filter(Boolean)
      .join(', ') ||
    '';

  const expiration = formatLandExpiration(parcel);

  return {
    volume,
    cardinalCoords,
    rawCoords,
    geohash: (volume.geohash || '').toUpperCase(),
    dimensionsLabel,
    volumeLabel,
    rotationDeg: rot,
    googleMapsUrl,
    distanceFromUserLabel,
    nearestOwnedLand,
    placePrimary,
    expiration
  };
}

/**
 * Resolves the authoritative oriented land boundary polygon (Leaflet [lat, lng] corners),
 * SW/NE extent, center, and world-offset sculpture pin for the "Location & Land" mini-map.
 * Always prefers the actual parcel volume footprint over legacy geohash parcelBounds.
 */
export function resolveMiniMapLandBoundary({
  parcelDetail = null,
  allParcels = [],
  sculpture = null
} = {}) {
  const pidUpper = String(parcelDetail?.parcelId || sculpture?.parcelId || '').trim().toUpperCase();
  const matchedFromList = pidUpper
    ? (allParcels || []).find(
        (p) => p?.parcelId && String(p.parcelId).trim().toUpperCase() === pidUpper
      ) || null
    : null;

  const volumeCandidates = [
    parcelDetail,
    matchedFromList,
    sculpture?.parcelVolume
      ? { parcelId: pidUpper, geohash: sculpture?.geohash, volume: sculpture.parcelVolume }
      : null,
    sculpture?.volume
      ? { parcelId: pidUpper, geohash: sculpture?.geohash, volume: sculpture.volume }
      : null
  ].filter(Boolean);

  let resolvedVol = null;
  for (const cand of volumeCandidates) {
    const vol = resolveParcelVolume(cand);
    if (vol && Array.isArray(vol.corners) && vol.corners.length >= 4) {
      resolvedVol = vol;
      break;
    }
  }

  let latLngCorners = [];
  let sw = null;
  let ne = null;
  let center = null;
  let rotationDeg = 0;
  let hasVolumeBoundary = false;

  if (resolvedVol) {
    latLngCorners = resolvedVol.corners
      .slice(0, 4)
      .map(([lng, lat]) => [Number(lat), Number(lng)])
      .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng));
    if (latLngCorners.length >= 4) {
      const lats = latLngCorners.map((p) => p[0]);
      const lngs = latLngCorners.map((p) => p[1]);
      sw = [Math.min(...lats), Math.min(...lngs)];
      ne = [Math.max(...lats), Math.max(...lngs)];
      center = [Number(resolvedVol.centerLat), Number(resolvedVol.centerLng)];
      rotationDeg = Number(resolvedVol.rotationDeg || 0);
      hasVolumeBoundary = true;
    }
  }

  if (!hasVolumeBoundary) {
    const rawBounds = parcelDetail?.bounds || matchedFromList?.bounds || sculpture?.parcelBounds;
    if (
      rawBounds?.sw &&
      rawBounds?.ne &&
      Number.isFinite(Number(rawBounds.sw[0])) &&
      Number.isFinite(Number(rawBounds.sw[1])) &&
      Number.isFinite(Number(rawBounds.ne[0])) &&
      Number.isFinite(Number(rawBounds.ne[1]))
    ) {
      const swLat = Number(rawBounds.sw[0]);
      const swLng = Number(rawBounds.sw[1]);
      const neLat = Number(rawBounds.ne[0]);
      const neLng = Number(rawBounds.ne[1]);
      sw = [Math.min(swLat, neLat), Math.min(swLng, neLng)];
      ne = [Math.max(swLat, neLat), Math.max(swLng, neLng)];
      latLngCorners = [
        [sw[0], sw[1]],
        [sw[0], ne[1]],
        [ne[0], ne[1]],
        [ne[0], sw[1]]
      ];
      center = [(sw[0] + ne[0]) / 2, (sw[1] + ne[1]) / 2];
    }
  }

  let pinLatLng = null;
  const scLat = Number(sculpture?.lat);
  const scLng = Number(sculpture?.lng);
  if (Number.isFinite(scLat) && Number.isFinite(scLng)) {
    const dx = Number(sculpture?.anchorOffset?.dx || 0);
    const dz = Number(sculpture?.anchorOffset?.dz || 0);
    const wPos =
      Math.abs(dx) > 1e-6 || Math.abs(dz) > 1e-6
        ? parcelLocalOffsetToWorldLatLng(scLat, scLng, dx, dz, rotationDeg)
        : { lat: scLat, lng: scLng };
    pinLatLng = [Number(wPos.lat), Number(wPos.lng)];
    if (!center) center = pinLatLng;
  }

  const signature = [
    hasVolumeBoundary ? 'v' : 'b',
    latLngCorners.map(([lat, lng]) => `${lat.toFixed(6)},${lng.toFixed(6)}`).join(';'),
    pinLatLng ? `${pinLatLng[0].toFixed(6)},${pinLatLng[1].toFixed(6)}` : ''
  ].join('|');

  return {
    latLngCorners,
    sw,
    ne,
    center,
    rotationDeg,
    pinLatLng,
    hasVolumeBoundary,
    signature
  };
}
