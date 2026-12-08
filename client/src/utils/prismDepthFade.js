import * as THREE from 'three';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  BUILDING_WIREFRAME_OCCLUDED_ALPHA,
  BUILDING_WIREFRAME_OCCLUDED_MIN_ALPHA,
  segmentEdgeByBuildingOcclusion
} from './buildingWireframeFade.js';

export const DEFAULT_BOUNDARY_NEAR_ALPHA = 1.0;
export const DEFAULT_BOUNDARY_FAR_ALPHA = 0.32; // ~68% fade at farthest corner (unmistakable even on light map tiles)
export const MIN_FAR_BOUNDARY_FADE_FRACTION = 0.25;
export const CLOSEUP_NEAR_MIN_ALPHA = 0.04;

export const DEFAULT_3D_DISTANCE_FADE = {
  // Tight, synchronized 3D perspective depth band so land shapes & labels fade out fast together
  landNearRatio: 0.96,
  landFarRatio: 1.42,
  labelNearRatio: 0.96,
  labelFarRatio: 1.38,
  // Real-world 1-city-block distance falloff from the person (or foreground focus):
  // 0..85m (~1st block) stays clearly lit up; fades out FAST across 85m..155m (~1.6 blocks)
  blockFullMeters: 85,
  blockFadeEndMeters: 155,
  // Steep falloff exponent so shapes & labels clear out rapidly past the first block
  fadeExponent: 1.85,
  minVisibleLandAlpha: 0.02,
  minVisibleLabelAlpha: 0.05,
  minInteractiveLabelAlpha: 0.22
};

// Home-view 4-city-block perimeter where lands keep crisp thin outlines & visible labels
export const CITY_BLOCK_METERS = DEFAULT_3D_DISTANCE_FADE.blockFullMeters; // 85m per city block
export const HOME_VIEW_THIN_OUTLINE_BLOCKS = 4;
export const HOME_VIEW_THIN_OUTLINE_MAX_METERS =
  CITY_BLOCK_METERS * HOME_VIEW_THIN_OUTLINE_BLOCKS; // 340m (~4 blocks)
export const HOME_VIEW_THIN_OUTLINE_FADE_OUT_METERS = 395; // soft feather just past 4 blocks
export const HOME_VIEW_THIN_OUTLINE_LINE_WIDTH = 1.0;
export const HOME_VIEW_THIN_OUTLINE_FLOOR_WIDTH = 1.1;
export const HOME_VIEW_THIN_OUTLINE_MAX_ALPHA = 0.64;
export const HOME_VIEW_THIN_OUTLINE_MIN_ALPHA = 0.44;
export const HOME_VIEW_THIN_OUTLINE_LABEL_MAX_ALPHA = 0.88;
export const HOME_VIEW_THIN_OUTLINE_LABEL_MIN_ALPHA = 0.76;

export const OVERVIEW_VISUAL_BOOST_MAX_ZOOM = 15.5;
export const OVERVIEW_VISUAL_BOOST_TARGET_PX = 38;
export const OVERVIEW_VISUAL_BOOST_MAX_SCALE = 14;

/**
 * Computes zoom-aware 3D fade radii so street-level 3D views (zoom >= 16.5) preserve the
 * tight 1-city-block focus (85m..155m), while neighborhood/district/city zoom levels
 * (zoom < 16.5) expand smoothly with the live viewport ground span so every land, model,
 * and label currently in view stays clearly visible instead of fading to zero.
 */
export function resolveZoomAware3DFadeBounds({
  zoom = 17,
  viewportWidth = 1024,
  viewportHeight = 768,
  centerLat = 0
} = {}) {
  const z = Number(zoom);
  if (!Number.isFinite(z) || z >= 16.5) {
    return {
      blockFullMeters: DEFAULT_3D_DISTANCE_FADE.blockFullMeters,
      blockFadeEndMeters: DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters,
      isOverviewZoom: false
    };
  }
  const lat = Number.isFinite(Number(centerLat)) ? Number(centerLat) : 0;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const metersPerPx = (78271.51696 * cosLat) / Math.pow(2, Math.max(1, z));
  const vw = Math.max(320, Number(viewportWidth) || 1024);
  const vh = Math.max(240, Number(viewportHeight) || 768);
  const halfDiagMeters = Math.hypot(vw, vh) * 0.55 * metersPerPx;
  const blend = Math.max(0, Math.min(1, (16.5 - z) / 1.5));
  const blockFullMeters = Math.round(
    DEFAULT_3D_DISTANCE_FADE.blockFullMeters +
      (Math.max(DEFAULT_3D_DISTANCE_FADE.blockFullMeters, halfDiagMeters * 1.15) -
        DEFAULT_3D_DISTANCE_FADE.blockFullMeters) *
        blend
  );
  const blockFadeEndMeters = Math.round(
    Math.max(
      blockFullMeters + 70,
      DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters +
        (Math.max(DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters, halfDiagMeters * 1.6) -
          DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters) *
          blend
    )
  );
  return {
    blockFullMeters,
    blockFadeEndMeters,
    isOverviewZoom: z < OVERVIEW_VISUAL_BOOST_MAX_ZOOM
  };
}

/**
 * Computes a coordinated overview visual scale multiplier shared by BOTH glowing 3D land
 * wireframes and their Three.js 3D models on the World Explorer map when zoomed out to
 * district/city levels (zoom < 15.5). Smoothly converges to exact 1.0x real-world 1:1
 * physical meters at street/neighborhood zoom (>= 15.5).
 */
export function computeOverviewVisualScale({
  zoom = 17,
  latitude = 0,
  footprintMeters = 16
} = {}) {
  const z = Number(zoom);
  if (!Number.isFinite(z) || z >= OVERVIEW_VISUAL_BOOST_MAX_ZOOM) return 1;
  const lat = Number.isFinite(Number(latitude)) ? Number(latitude) : 0;
  const cosLat = Math.max(0.15, Math.cos((lat * Math.PI) / 180));
  const metersPerPx = (78271.51696 * cosLat) / Math.pow(2, Math.max(8, z));
  const refSpanM = Math.max(8, Number(footprintMeters) || 16);
  const naturalPx = refSpanM / Math.max(0.01, metersPerPx);
  if (naturalPx >= OVERVIEW_VISUAL_BOOST_TARGET_PX) return 1;
  const blend = Math.max(0, Math.min(1, (OVERVIEW_VISUAL_BOOST_MAX_ZOOM - z) / 1.5));
  const desiredScale = Math.min(
    OVERVIEW_VISUAL_BOOST_MAX_SCALE,
    OVERVIEW_VISUAL_BOOST_TARGET_PX / Math.max(0.5, naturalPx)
  );
  return Number((1 + (desiredScale - 1) * blend).toFixed(3));
}

/**
 * Visually scales a land volume's prism corners & height around its exact geographic center
 * by `overviewScale` so zoomed-out city/district views display crisp, unmistakable 3D land
 * prisms aligned 1:1 with overview-scaled 3D models inside them.
 */
export function scaleVolumeForOverview(volume, overviewScale = 1) {
  const s = Number(overviewScale);
  if (!volume || !Number.isFinite(s) || s <= 1.01) return volume;
  const cLng = Number(volume.centerLng);
  const cLat = Number(volume.centerLat);
  if (!Number.isFinite(cLng) || !Number.isFinite(cLat)) return volume;
  const corners = Array.isArray(volume.corners)
    ? volume.corners.map(([lng, lat]) => [
        cLng + (Number(lng) - cLng) * s,
        cLat + (Number(lat) - cLat) * s
      ])
    : volume.corners;
  return {
    ...volume,
    corners,
    widthMeters: Number(volume.widthMeters || 14) * s,
    depthMeters: Number(volume.depthMeters || 14) * s,
    heightMeters: Number(volume.heightMeters || 18) * s
  };
}

function isFiniteLatLng(pt) {
  return Boolean(
    pt &&
      Number.isFinite(Number(pt.lat)) &&
      Number.isFinite(Number(pt.lng))
  );
}

function isScreenPtNearViewport(pt, vw, vh, padFraction = 0.25) {
  if (!pt || !pt.visible || vw <= 0 || vh <= 0) return false;
  const x = Number(pt.x);
  const y = Number(pt.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const padX = vw * padFraction;
  const padY = vh * padFraction;
  return x >= -padX && x <= vw + padX && y >= -padY && y <= vh + padY;
}

/**
 * Resolves the geographic focus origin ("the person" or foreground focal block) used for
 * 1-block distance fading on 3D maps:
 * 1. If a parcel is explicitly selected AND differs significantly from the person (>120m)
 *    or the person has no GPS, anchor around that selected Land so clicking a distant Land
 *    cleanly lights up its immediate block.
 * 2. Otherwise, if the person's GPS (`userLocation`) is on-screen or within ~180m of the
 *    active foreground focus, anchor strictly on the person so only the 1st block from them
 *    is clearly lit up.
 * 3. Otherwise (no GPS or user panned far across town), anchor on the foreground ground point
 *    in front of the viewer (`foregroundGroundPoint`), falling back to `mapCenter`.
 */
export function resolveMapFadeFocusOrigin({
  userLocation = null,
  userScreenPt = null,
  selectedParcelCoords = null,
  selectedParcelScreenPt = null,
  mapCenter = null,
  foregroundGroundPoint = null,
  viewportWidth = 0,
  viewportHeight = 0,
  maxUserAnchorDriftMeters = 180
} = {}) {
  const hasUser = isFiniteLatLng(userLocation);
  const hasSelected = isFiniteLatLng(selectedParcelCoords);
  const hasFg = isFiniteLatLng(foregroundGroundPoint);
  const hasCenter = isFiniteLatLng(mapCenter);
  const fallbackAnchor = hasFg ? foregroundGroundPoint : hasCenter ? mapCenter : null;

  if (hasSelected) {
    const selOnScreen =
      !viewportWidth ||
      !viewportHeight ||
      !selectedParcelScreenPt ||
      isScreenPtNearViewport(selectedParcelScreenPt, viewportWidth, viewportHeight, 0.35);
    const farFromUser =
      !hasUser ||
      haversineMeters(
        Number(userLocation.lat),
        Number(userLocation.lng),
        Number(selectedParcelCoords.lat),
        Number(selectedParcelCoords.lng)
      ) > 120;
    if (selOnScreen && farFromUser) {
      return {
        lat: Number(selectedParcelCoords.lat),
        lng: Number(selectedParcelCoords.lng),
        source: 'selected'
      };
    }
  }

  if (hasUser) {
    const userOnScreen =
      userScreenPt &&
      isScreenPtNearViewport(userScreenPt, viewportWidth, viewportHeight, 0.25);
    const refPt = fallbackAnchor;
    const nearViewport =
      !refPt ||
      haversineMeters(
        Number(userLocation.lat),
        Number(userLocation.lng),
        Number(refPt.lat),
        Number(refPt.lng)
      ) <= Number(maxUserAnchorDriftMeters || 180);
    if (userOnScreen || nearViewport) {
      return {
        lat: Number(userLocation.lat),
        lng: Number(userLocation.lng),
        source: 'user'
      };
    }
  }

  if (hasFg) {
    return {
      lat: Number(foregroundGroundPoint.lat),
      lng: Number(foregroundGroundPoint.lng),
      source: 'foreground'
    };
  }
  if (hasCenter) {
    return {
      lat: Number(mapCenter.lat),
      lng: Number(mapCenter.lng),
      source: 'center'
    };
  }
  return null;
}

/**
 * Computes fast, synchronized 3D distance fade for a land shape (3D wireframe + glowing floor +
 * 3D art) AND its floating label in a pitched 3D map view (`pitchDeg >= 2`).
 *
 * - Close / first-block lands (within `blockFullMeters` of the person/focus origin, or explicitly
 *   selected) stay at full `1.0` brightness for both the land shape and its label.
 * - Beyond the first block, BOTH land shapes and labels fade out rapidly together using a steep
 *   power falloff (`fadeExponent`), clearing blocks 2+ quickly so only the first block from the
 *   person is clearly lit up and the map stays completely uncluttered.
 * - In flat 2D mode (`pitchDeg < 2`), returns full `1.0` opacity with no 3D perspective fade.
 */
export function compute3DLandDistanceFade({
  avgDepth = 0,
  focusDepth = 0,
  pitchDeg = 0,
  distanceMeters = null,
  screenCenterX = null,
  screenCenterY = null,
  viewportWidth = 0,
  viewportHeight = 0,
  isSelected = false,
  landNearRatio = DEFAULT_3D_DISTANCE_FADE.landNearRatio,
  landFarRatio = DEFAULT_3D_DISTANCE_FADE.landFarRatio,
  labelNearRatio = DEFAULT_3D_DISTANCE_FADE.labelNearRatio,
  labelFarRatio = DEFAULT_3D_DISTANCE_FADE.labelFarRatio,
  blockFullMeters = DEFAULT_3D_DISTANCE_FADE.blockFullMeters,
  blockFadeEndMeters = DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters,
  fadeExponent = DEFAULT_3D_DISTANCE_FADE.fadeExponent
} = {}) {
  if (isSelected || Number(pitchDeg) < 2) {
    return {
      landAlpha: 1,
      labelAlpha: 1,
      labelScale: 1,
      labelBlurPx: 0,
      isFocused: true,
      depthRatio: 1,
      effectiveDistance: 1
    };
  }

  const exp = Math.max(1, Number(fadeExponent) || DEFAULT_3D_DISTANCE_FADE.fadeExponent);
  const d = Number(avgDepth);
  const f = Number(focusDepth);
  const hasValidDepth = Number.isFinite(d) && d > 0 && Number.isFinite(f) && f > 0;
  const depthRatio = hasValidDepth ? d / f : 1;

  // At shallow 3D tilt (<45°), add gentle screen-radial distance assist so far edge lands also fade
  const clampedPitch = Math.max(0, Math.min(85, Number(pitchDeg) || 0));
  const lowPitchWeight = Math.max(0, Math.min(1, (45 - Math.min(45, clampedPitch)) / 35));
  let radialProxy = 1;
  if (
    (lowPitchWeight > 0 || !hasValidDepth) &&
    Number(viewportWidth) > 0 &&
    Number(viewportHeight) > 0 &&
    Number.isFinite(Number(screenCenterX)) &&
    Number.isFinite(Number(screenCenterY))
  ) {
    const rx = (Number(screenCenterX) - Number(viewportWidth) * 0.5) / (Number(viewportWidth) * 0.5);
    const ry = (Number(screenCenterY) - Number(viewportHeight) * 0.58) / (Number(viewportHeight) * 0.58);
    radialProxy = 0.85 + Math.hypot(rx, ry) * 0.85;
  }

  const effectiveDistance = hasValidDepth
    ? Math.max(depthRatio, depthRatio * (1 - lowPitchWeight) + radialProxy * lowPitchWeight)
    : radialProxy;

  const hasGeoDist =
    distanceMeters !== null &&
    distanceMeters !== undefined &&
    Number.isFinite(Number(distanceMeters)) &&
    Number(distanceMeters) >= 0;

  let landAlpha;
  let labelAlpha;

  if (hasGeoDist) {
    const distM = Math.max(0, Number(distanceMeters));
    const fullM = Math.max(1, Number(blockFullMeters) || DEFAULT_3D_DISTANCE_FADE.blockFullMeters);
    const endM = Math.max(
      fullM + 5,
      Number(blockFadeEndMeters) || DEFAULT_3D_DISTANCE_FADE.blockFadeEndMeters
    );
    const labelEndM = Math.max(fullM + 5, endM - 5);

    const landGeoT = Math.max(0, Math.min(1, (distM - fullM) / Math.max(1e-4, endM - fullM)));
    const labelGeoT = Math.max(0, Math.min(1, (distM - fullM) / Math.max(1e-4, labelEndM - fullM)));

    landAlpha = Number(Math.pow(1 - landGeoT, exp).toFixed(4));
    labelAlpha = Number(Math.pow(1 - labelGeoT, exp).toFixed(4));
  } else {
    const landSpan = Math.max(1e-4, Number(landFarRatio) - Number(landNearRatio));
    const landT = Math.max(0, Math.min(1, (effectiveDistance - Number(landNearRatio)) / landSpan));
    landAlpha = Number(Math.pow(1 - landT, exp).toFixed(4));

    const labelSpan = Math.max(1e-4, Number(labelFarRatio) - Number(labelNearRatio));
    const labelT = Math.max(0, Math.min(1, (effectiveDistance - Number(labelNearRatio)) / labelSpan));
    labelAlpha = Number(Math.pow(1 - labelT, exp).toFixed(4));
  }

  const labelScale = Number((0.9 + 0.1 * labelAlpha).toFixed(4));
  const labelBlurPx = labelAlpha >= 0.85 ? 0 : Number(((1 - labelAlpha) * 1.4).toFixed(2));
  const isFocused = labelAlpha >= 0.72;

  return {
    landAlpha,
    labelAlpha,
    labelScale,
    labelBlurPx,
    isFocused,
    depthRatio: Number(depthRatio.toFixed(4)),
    effectiveDistance: Number(effectiveDistance.toFixed(4))
  };
}

/**
 * Enhances a base 3D distance fade result for the user's Home view so every land within
 * 4 city blocks (`<= 340m`, soft feather to `395m`) ALWAYS keeps a crisp, thin 3D outline
 * AND a legible floating label without turning distant blocks into heavy glowing blurs.
 *
 * - Block 0..1 (`<= 85m`): stays at normal full glowing outline (`isThinOutline: false`).
 * - Blocks 1..4 (`85m..340m`): guarantees a thin hairline outline (`lineWidth: 1.0`,
 *   `outlineAlpha` tapering gently `0.64 -> 0.44`, subtle glow) + visible label (`0.88 -> 0.76`),
 *   while leaving `landAlpha` (heavy floor fill/glow & model fade) intact.
 * - Past 4 blocks (`340m..395m`): feathers smoothly back to `baseFade` (`0` at horizon).
 *
 * @param {{
 *   baseFade: { landAlpha?: number, labelAlpha?: number, labelScale?: number, labelBlurPx?: number, isFocused?: boolean },
 *   homeDistanceMeters?: number | null,
 *   pitchDeg?: number,
 *   isSelected?: boolean,
 *   isHomeView?: boolean,
 *   blockFullMeters?: number,
 *   maxBlocksMeters?: number,
 *   fadeOutMeters?: number
 * }} opts
 */
export function computeHomeView4BlockOutlineState({
  baseFade = {},
  homeDistanceMeters = null,
  pitchDeg = 0,
  isSelected = false,
  isHomeView = false,
  blockFullMeters = CITY_BLOCK_METERS,
  maxBlocksMeters = HOME_VIEW_THIN_OUTLINE_MAX_METERS,
  fadeOutMeters = HOME_VIEW_THIN_OUTLINE_FADE_OUT_METERS
} = {}) {
  const baseLandAlpha = Number.isFinite(Number(baseFade?.landAlpha))
    ? Number(baseFade.landAlpha)
    : 1;
  const baseLabelAlpha = Number.isFinite(Number(baseFade?.labelAlpha))
    ? Number(baseFade.labelAlpha)
    : 1;

  if (
    !isHomeView ||
    isSelected ||
    Number(pitchDeg) < 2 ||
    homeDistanceMeters === null ||
    homeDistanceMeters === undefined ||
    !Number.isFinite(Number(homeDistanceMeters)) ||
    Number(homeDistanceMeters) < 0
  ) {
    return {
      outlineAlpha: baseLandAlpha,
      labelAlpha: baseLabelAlpha,
      isThinOutline: false,
      within4Blocks: false,
      lineWidth: 1.8,
      glowBlur: 10 * baseLandAlpha
    };
  }

  const distM = Math.max(0, Number(homeDistanceMeters));
  const fullM = Math.max(1, Number(blockFullMeters) || CITY_BLOCK_METERS);
  const maxM = Math.max(fullM + 10, Number(maxBlocksMeters) || HOME_VIEW_THIN_OUTLINE_MAX_METERS);
  const endM = Math.max(maxM + 10, Number(fadeOutMeters) || HOME_VIEW_THIN_OUTLINE_FADE_OUT_METERS);

  if (distM <= fullM) {
    return {
      outlineAlpha: Math.max(baseLandAlpha, 1),
      labelAlpha: Math.max(baseLabelAlpha, 1),
      isThinOutline: false,
      within4Blocks: true,
      lineWidth: 1.8,
      glowBlur: 10
    };
  }

  if (distM <= maxM) {
    const t = Math.max(0, Math.min(1, (distM - fullM) / Math.max(1, maxM - fullM)));
    const targetOutline =
      HOME_VIEW_THIN_OUTLINE_MAX_ALPHA -
      t * (HOME_VIEW_THIN_OUTLINE_MAX_ALPHA - HOME_VIEW_THIN_OUTLINE_MIN_ALPHA);
    const targetLabel =
      HOME_VIEW_THIN_OUTLINE_LABEL_MAX_ALPHA -
      t * (HOME_VIEW_THIN_OUTLINE_LABEL_MAX_ALPHA - HOME_VIEW_THIN_OUTLINE_LABEL_MIN_ALPHA);
    const isThin = baseLandAlpha < 0.72;
    return {
      outlineAlpha: Number(Math.max(baseLandAlpha, targetOutline).toFixed(4)),
      labelAlpha: Number(Math.max(baseLabelAlpha, targetLabel).toFixed(4)),
      isThinOutline: isThin,
      within4Blocks: true,
      lineWidth: isThin ? HOME_VIEW_THIN_OUTLINE_LINE_WIDTH : 1.55,
      glowBlur: isThin ? 1.8 : 7 * baseLandAlpha
    };
  }

  if (distM < endM) {
    const ft = Math.max(0, Math.min(1, (distM - maxM) / Math.max(1, endM - maxM)));
    const feather = Math.pow(1 - ft, 1.6);
    const featheredOutline = HOME_VIEW_THIN_OUTLINE_MIN_ALPHA * feather;
    const featheredLabel = HOME_VIEW_THIN_OUTLINE_LABEL_MIN_ALPHA * feather;
    const isThin = baseLandAlpha < featheredOutline && featheredOutline > DEFAULT_3D_DISTANCE_FADE.minVisibleLandAlpha;
    return {
      outlineAlpha: Number(Math.max(baseLandAlpha, featheredOutline).toFixed(4)),
      labelAlpha: Number(Math.max(baseLabelAlpha, featheredLabel).toFixed(4)),
      isThinOutline: isThin,
      within4Blocks: false,
      lineWidth: isThin ? HOME_VIEW_THIN_OUTLINE_LINE_WIDTH : 1.8,
      glowBlur: isThin ? 1.2 * feather : 10 * baseLandAlpha
    };
  }

  return {
    outlineAlpha: baseLandAlpha,
    labelAlpha: baseLabelAlpha,
    isThinOutline: false,
    within4Blocks: false,
    lineWidth: 1.8,
    glowBlur: 10 * baseLandAlpha
  };
}

/**
 * Evaluates whether a screen-projected 8-corner 3D land prism is fully contained inside the
 * active viewport. When the user zooms in close in 3D review mode so the prism extends past
 * the viewport bounds (`isContained === false`), computes a smooth `nearFadeStrength` (0..1)
 * used to fade out the closest foreground boundary lines so art on the land stays unobstructed.
 */
export function computePrismViewportContainment(bottom, top, viewportWidth = 0, viewportHeight = 0) {
  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  if (
    vw <= 0 ||
    vh <= 0 ||
    !Array.isArray(bottom) ||
    bottom.length < 4 ||
    !Array.isArray(top) ||
    top.length < 4
  ) {
    return {
      hasViewport: false,
      isContained: true,
      overflowCornerCount: 0,
      spanRatio: 0,
      nearFadeStrength: 0
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let overflowCornerCount = 0;
  const pad = 2;

  for (let i = 0; i < 4; i++) {
    for (const pt of [bottom[i], top[i]]) {
      const x = Number(pt?.x);
      const y = Number(pt?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x < pad || x > vw - pad || y < pad || y > vh - pad) {
        overflowCornerCount += 1;
      }
    }
  }

  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return {
      hasViewport: true,
      isContained: true,
      overflowCornerCount: 0,
      spanRatio: 0,
      nearFadeStrength: 0
    };
  }

  const isContained = overflowCornerCount === 0;
  const spanX = (maxX - minX) / vw;
  const spanY = (maxY - minY) / vh;
  const spanRatio = Math.max(spanX, spanY);
  const spansFullAxis = (minX < 0 && maxX > vw) || (minY < 0 && maxY > vh);
  const overlapsViewport = maxX > 0 && minX < vw && maxY > 0 && minY < vh;

  if (isContained || !overlapsViewport) {
    return {
      hasViewport: true,
      isContained,
      overflowCornerCount,
      spanRatio: Number(spanRatio.toFixed(4)),
      nearFadeStrength: 0
    };
  }

  // Only engage close-up near-line fade when the uncontained prism actually represents
  // zooming close to inspect a land (not a tiny distant parcel clipped at a map corner).
  const isCloseUp =
    spansFullAxis || spanRatio >= 0.42 || (overflowCornerCount >= 3 && spanRatio >= 0.32);
  if (!isCloseUp) {
    return {
      hasViewport: true,
      isContained: false,
      overflowCornerCount,
      spanRatio: Number(spanRatio.toFixed(4)),
      nearFadeStrength: 0
    };
  }

  const spanRamp = Math.max(0, Math.min(1, (spanRatio - 0.32) / 0.56));
  const cornerRamp = Math.max(0, Math.min(1, overflowCornerCount / 4));
  const rawStrength = spansFullAxis ? Math.max(0.82, spanRamp) : Math.max(spanRamp, cornerRamp * 0.72);
  const nearFadeStrength = Number(Math.max(0, Math.min(1, rawStrength)).toFixed(4));

  return {
    hasViewport: true,
    isContained: false,
    overflowCornerCount,
    spanRatio: Number(spanRatio.toFixed(4)),
    nearFadeStrength
  };
}

/**
 * Applies close-up foreground line suppression to a column alpha based on normalized depth
 * `t` (0 = closest to user, 1 = farthest away) and `nearFadeStrength` (0..1).
 */
export function applyCloseUpNearLineFade(baseAlpha, depthT, nearFadeStrength = 0) {
  const s = Math.max(0, Math.min(1, Number(nearFadeStrength) || 0));
  if (s <= 1e-4) return Number(baseAlpha.toFixed(4));
  const t = Math.max(0, Math.min(1, Number(depthT) || 0));
  // Strongest fade strictly on lines closest to user (t = 0); far back boundary (t = 1) stays gently visible
  const nearWeight = Math.pow(1 - t, 1.35);
  const closeTarget =
    baseAlpha * (1 - nearWeight * 0.94) + CLOSEUP_NEAR_MIN_ALPHA * nearWeight * 0.35;
  const blended = baseAlpha * (1 - s) + closeTarget * s;
  return Number(Math.max(0.02, Math.min(1, blended)).toFixed(4));
}

/**
 * Parses common hex (#rgb, #rrggbb) or rgb()/rgba() CSS colors into { r, g, b, a }.
 */
export function parseCssColorRgba(color) {
  const raw = String(color || '').trim();
  const rgbaMatch = raw.match(
    /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i
  );
  if (rgbaMatch) {
    return {
      r: Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1])))),
      g: Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2])))),
      b: Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3])))),
      a: rgbaMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbaMatch[4]))) : 1
    };
  }

  let hex = raw.replace(/^#/, '');
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (/^[0-9a-f]{6}$/i.test(hex)) {
    return {
      r: parseInt(hex.slice(0, 2), 16),
      g: parseInt(hex.slice(2, 4), 16),
      b: parseInt(hex.slice(4, 6), 16),
      a: 1
    };
  }
  return { r: 0, g: 245, b: 212, a: 1 };
}

/**
 * Scales a CSS color's alpha channel by `alphaFactor` (0..1) and returns an rgba() string.
 */
export function colorWithAlpha(color, alphaFactor = 1) {
  const { r, g, b, a } = parseCssColorRgba(color);
  const outA = Math.max(0, Math.min(1, a * Number(alphaFactor)));
  return `rgba(${r}, ${g}, ${b}, ${outA.toFixed(3)})`;
}

/**
 * Computes normalized camera-depth fade alphas for a projected 4-corner 3D prism.
 * Corners closest to the user get `nearAlpha` (clear), while corners on the opposite
 * side of the figure away from the user fade by at least 25% (default 58%, down to `farAlpha`).
 *
 * Uses each vertical column's horizontal ground-plane camera depth (`bottom[i].depth` or `-bottom[i].y`)
 * so tall figures never invert near-vs-far face clarity.
 */
export function computePrismCornerFadeAlphas(
  bottom,
  top,
  {
    nearAlpha = DEFAULT_BOUNDARY_NEAR_ALPHA,
    farAlpha = DEFAULT_BOUNDARY_FAR_ALPHA,
    minFadeFraction = MIN_FAR_BOUNDARY_FADE_FRACTION,
    viewportWidth = 0,
    viewportHeight = 0,
    fadeNearWhenUncontained = true
  } = {}
) {
  if (!Array.isArray(bottom) || bottom.length < 4 || !Array.isArray(top) || top.length < 4) {
    return {
      columnAlphas: [1, 1, 1, 1],
      columnDepthT: [0, 0, 0, 0],
      edges: [],
      nearFadeStrength: 0,
      containment: { hasViewport: false, isContained: true, overflowCornerCount: 0, spanRatio: 0, nearFadeStrength: 0 }
    };
  }

  const clampedNear = Math.max(0.1, Math.min(1, Number(nearAlpha)));
  const maxAllowedFar = clampedNear * (1 - Math.max(MIN_FAR_BOUNDARY_FADE_FRACTION, Number(minFadeFraction) || 0.25));
  const clampedFar = Math.max(0.08, Math.min(maxAllowedFar, Number(farAlpha)));

  const containment = fadeNearWhenUncontained
    ? computePrismViewportContainment(bottom, top, viewportWidth, viewportHeight)
    : { hasViewport: false, isContained: true, overflowCornerCount: 0, spanRatio: 0, nearFadeStrength: 0 };
  const nearFadeStrength = containment.nearFadeStrength || 0;

  // Extract monotonic camera depth per corner column (larger = farther away from user/camera)
  const hasExplicitDepth = bottom.every((p) => Number.isFinite(Number(p?.depth)) && Number(p.depth) !== 0);
  const rawDepths = bottom.slice(0, 4).map((p) =>
    hasExplicitDepth ? Number(p.depth) : -Number(p?.y || 0)
  );
  const minD = Math.min(...rawDepths);
  const maxD = Math.max(...rawDepths);
  const span = maxD - minD;

  // Flat top-down (zero pitch -> negligible depth span) keeps uniform clarity
  const columnDepthT =
    span > 1e-6 ? rawDepths.map((d) => Math.max(0, Math.min(1, (d - minD) / span))) : [0, 0, 0, 0];

  const columnAlphas = columnDepthT.map((t) => {
    const baseAlpha = clampedNear - (clampedNear - clampedFar) * t;
    return applyCloseUpNearLineFade(baseAlpha, t, nearFadeStrength);
  });

  // Build all 12 edges (4 bottom, 4 top, 4 vertical) and sort strictly back-to-front
  const edges = [];
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    edges.push({
      kind: 'bottom',
      index: i,
      a: bottom[i],
      b: bottom[next],
      alphaA: columnAlphas[i],
      alphaB: columnAlphas[next],
      depthT: (columnDepthT[i] + columnDepthT[next]) * 0.5,
      avgAlpha: (columnAlphas[i] + columnAlphas[next]) * 0.5
    });
    edges.push({
      kind: 'top',
      index: i,
      a: top[i],
      b: top[next],
      alphaA: columnAlphas[i],
      alphaB: columnAlphas[next],
      depthT: (columnDepthT[i] + columnDepthT[next]) * 0.5,
      avgAlpha: (columnAlphas[i] + columnAlphas[next]) * 0.5
    });
    edges.push({
      kind: 'vertical',
      index: i,
      a: bottom[i],
      b: top[i],
      alphaA: columnAlphas[i],
      alphaB: columnAlphas[i],
      depthT: columnDepthT[i],
      avgAlpha: columnAlphas[i]
    });
  }

  // Painter's order: draw farthest (highest depthT) first so crisp front edges draw cleanly on top
  const kindOrder = { bottom: 0, vertical: 1, top: 2 };
  edges.sort((e1, e2) => {
    const d = e2.depthT - e1.depthT;
    if (Math.abs(d) > 1e-6) return d;
    return (kindOrder[e1.kind] ?? 0) - (kindOrder[e2.kind] ?? 0);
  });

  return { columnAlphas, columnDepthT, edges, containment, nearFadeStrength };
}

function polygonSignedArea2D(pts) {
  if (!Array.isArray(pts) || pts.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += Number(a.x) * Number(b.y) - Number(b.x) * Number(a.y);
  }
  return sum * 0.5;
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Classifies exact 3D exterior visibility vs interior/back-face occlusion for a screen-projected
 * 4-corner upright prism viewed from above (top face front-facing, bottom face back-facing).
 * Uses screen-space outward winding of each side wall relative to the top face, normalized by
 * each wall's projected pixel area so it is invariant to zoom, height, and CW/CCW winding.
 */
export function computePrismVisibility(bottom, top) {
  const defaultVisible = {
    is3DProjected: false,
    sideVisibility: [1, 1, 1, 1],
    bottomEdgeVisibility: [1, 1, 1, 1],
    bottomEdgeVisible: [true, true, true, true],
    columnVisibility: [1, 1, 1, 1],
    columnVisible: [true, true, true, true]
  };
  if (!Array.isArray(bottom) || bottom.length < 4 || !Array.isArray(top) || top.length < 4) {
    return defaultVisible;
  }

  let maxVerticalPx = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(top[i].x - bottom[i].x, top[i].y - bottom[i].y);
    if (d > maxVerticalPx) maxVerticalPx = d;
  }
  const topArea = polygonSignedArea2D(top.slice(0, 4));
  // Flat 2D top-down view (negligible vertical extrusion on screen): no 3D overhang occlusion
  if (maxVerticalPx < 3 || Math.abs(topArea) < 1) {
    return defaultVisible;
  }

  const topSign = Math.sign(topArea);
  const sideVisibility = [];
  const bottomEdgeVisible = [];

  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    // Outward-oriented side quad consistent with the top face reverses shared edge top[i]->top[next]
    const sideArea = polygonSignedArea2D([top[next], top[i], bottom[i], bottom[next]]);
    const edgeLen = Math.hypot(top[next].x - top[i].x, top[next].y - top[i].y);
    const vertLen =
      0.5 *
      (Math.hypot(top[i].x - bottom[i].x, top[i].y - bottom[i].y) +
        Math.hypot(top[next].x - bottom[next].x, top[next].y - bottom[next].y));
    const sideNorm = (sideArea * topSign) / Math.max(1, edgeLen * vertLen);
    const vis = Number(smoothstep(-0.08, 0.12, sideNorm).toFixed(4));
    sideVisibility.push(vis);
    bottomEdgeVisible.push(vis >= 0.45);
  }

  const columnVisibility = [];
  const columnVisible = [];
  for (let i = 0; i < 4; i++) {
    const prev = (i + 3) % 4;
    const colVis = Number(Math.max(sideVisibility[prev], sideVisibility[i]).toFixed(4));
    columnVisibility.push(colVis);
    columnVisible.push(colVis >= 0.45);
  }

  return {
    is3DProjected: true,
    sideVisibility,
    bottomEdgeVisibility: [...sideVisibility],
    bottomEdgeVisible,
    columnVisibility,
    columnVisible
  };
}

/**
 * Computes depth-faded, occlusion-aware visual styles and strict back-to-front painter ordering
 * for all interactive 3D land prism gizmo handles (bottom edge bars, bottom corner balls,
 * vertical rotation bars, top rim bars, and top corner balls).
 *
 * Ensures bottom bars & bottom corners (especially occluded back-bottom bars passing behind/inside
 * the translucent cube volume) fade softly beneath the crisp top rim so they never appear on top.
 */
export function computeGizmoDepthProfile(bottom, top, { activeHandle = '' } = {}) {
  const fade = computePrismCornerFadeAlphas(bottom, top, {
    nearAlpha: DEFAULT_BOUNDARY_NEAR_ALPHA,
    farAlpha: DEFAULT_BOUNDARY_FAR_ALPHA
  });
  const visibility = computePrismVisibility(bottom, top);
  const activeKey = String(activeHandle || '');
  const isHeightGroupActive = activeKey === 'height' || activeKey.startsWith('top-bar-');

  const bottomBars = [];
  const topBars = [];
  const verticalBars = [];
  const bottomCorners = [];
  const topCorners = [];

  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    const edgeDepthT = (fade.columnDepthT[i] + fade.columnDepthT[next]) * 0.5;
    const edgeVis = visibility.bottomEdgeVisibility[i];
    const isBottomOccluded = visibility.is3DProjected && edgeVis < 0.45;
    const isBottomActive = activeKey === `edge-${i}`;

    if (isBottomActive) {
      bottomBars.push({
        index: i,
        next,
        depthT: edgeDepthT,
        visibility: edgeVis,
        isOccluded: isBottomOccluded,
        isActive: true,
        alpha: 1,
        width: 6.2,
        haloAlpha: 0.9,
        coreAlpha: 1,
        coreWidth: 1.6,
        glowBlur: 16
      });
    } else if (visibility.is3DProjected) {
      const depthFactor = 1 - 0.18 * edgeDepthT;
      const alpha = Number(((0.2 + 0.4 * edgeVis) * depthFactor).toFixed(4));
      bottomBars.push({
        index: i,
        next,
        depthT: edgeDepthT,
        visibility: edgeVis,
        isOccluded: isBottomOccluded,
        isActive: false,
        alpha,
        width: Number((2.6 + 1.0 * edgeVis).toFixed(3)),
        haloAlpha: Number((0.06 + 0.36 * edgeVis * edgeVis).toFixed(4)),
        coreAlpha: Number((0.08 + 0.38 * edgeVis).toFixed(4)),
        coreWidth: Number((0.9 + 0.3 * edgeVis).toFixed(3)),
        glowBlur: Number((1.5 + 3.5 * edgeVis).toFixed(2))
      });
    } else {
      bottomBars.push({
        index: i,
        next,
        depthT: edgeDepthT,
        visibility: 1,
        isOccluded: false,
        isActive: false,
        alpha: 0.88,
        width: 4.4,
        haloAlpha: 0.82,
        coreAlpha: 0.88,
        coreWidth: 1.4,
        glowBlur: 9
      });
    }

    if (isHeightGroupActive) {
      topBars.push({
        index: i,
        next,
        depthT: edgeDepthT,
        visibility: 1,
        isOccluded: false,
        isActive: true,
        alpha: 1,
        width: 6,
        haloAlpha: 0.92,
        coreAlpha: 1,
        coreWidth: 1.7,
        glowBlur: 16
      });
    } else {
      const alpha = Number((1 - 0.16 * edgeDepthT).toFixed(4));
      topBars.push({
        index: i,
        next,
        depthT: edgeDepthT,
        visibility: 1,
        isOccluded: false,
        isActive: false,
        alpha,
        width: Number((4.6 - 0.35 * edgeDepthT).toFixed(3)),
        haloAlpha: Number((0.88 * alpha).toFixed(4)),
        coreAlpha: Number((0.96 * alpha).toFixed(4)),
        coreWidth: 1.6,
        glowBlur: Number((10.5 * alpha).toFixed(2))
      });
    }

    const colDepthT = fade.columnDepthT[i];
    const colVis = visibility.columnVisibility[i];
    const isColOccluded = visibility.is3DProjected && colVis < 0.45;
    const isVertActive = activeKey === `vbar-${i}`;

    if (isVertActive) {
      verticalBars.push({
        index: i,
        depthT: colDepthT,
        visibility: colVis,
        isOccluded: isColOccluded,
        isActive: true,
        alpha: 1,
        width: 5.8,
        haloAlpha: 0.9,
        coreAlpha: 1,
        glowBlur: 18
      });
    } else if (visibility.is3DProjected) {
      const depthFactor = 1 - 0.14 * colDepthT;
      const alpha = Number(((0.36 + 0.62 * colVis) * depthFactor).toFixed(4));
      verticalBars.push({
        index: i,
        depthT: colDepthT,
        visibility: colVis,
        isOccluded: isColOccluded,
        isActive: false,
        alpha,
        width: Number((3.1 + 1.1 * colVis).toFixed(3)),
        haloAlpha: Number((0.16 + 0.68 * colVis * colVis).toFixed(4)),
        coreAlpha: Number((0.28 + 0.68 * colVis).toFixed(4)),
        glowBlur: Number((3 + 6 * colVis).toFixed(2))
      });
    } else {
      verticalBars.push({
        index: i,
        depthT: colDepthT,
        visibility: 1,
        isOccluded: false,
        isActive: false,
        alpha: 0.72,
        width: 3.8,
        haloAlpha: 0.5,
        coreAlpha: 0.72,
        glowBlur: 5
      });
    }

    const isCornerActive = activeKey === `corner-${i}`;
    if (isCornerActive) {
      bottomCorners.push({
        index: i,
        depthT: colDepthT,
        visibility: colVis,
        isOccluded: isColOccluded,
        isActive: true,
        alpha: 1,
        radius: 7.4,
        haloAlpha: 0.92,
        glintAlpha: 1,
        glowBlur: 18
      });
      topCorners.push({
        index: i,
        depthT: colDepthT,
        visibility: 1,
        isOccluded: false,
        isActive: true,
        alpha: 1,
        radius: 7.8,
        haloAlpha: 0.94,
        glintAlpha: 1,
        glowBlur: 18
      });
    } else {
      if (visibility.is3DProjected) {
        const depthFactor = 1 - 0.16 * colDepthT;
        const bAlpha = Number(((0.24 + 0.44 * colVis) * depthFactor).toFixed(4));
        bottomCorners.push({
          index: i,
          depthT: colDepthT,
          visibility: colVis,
          isOccluded: isColOccluded,
          isActive: false,
          alpha: bAlpha,
          radius: Number((3.8 + 1.0 * colVis).toFixed(3)),
          haloAlpha: Number((0.08 + 0.42 * colVis * colVis).toFixed(4)),
          glintAlpha: Number((0.14 + 0.48 * colVis).toFixed(4)),
          glowBlur: Number((2 + 5 * colVis).toFixed(2))
        });
      } else {
        bottomCorners.push({
          index: i,
          depthT: colDepthT,
          visibility: 1,
          isOccluded: false,
          isActive: false,
          alpha: 0.9,
          radius: 5.5,
          haloAlpha: 0.85,
          glintAlpha: 0.92,
          glowBlur: 10
        });
      }
      const tAlpha = Number((1 - 0.14 * colDepthT).toFixed(4));
      topCorners.push({
        index: i,
        depthT: colDepthT,
        visibility: 1,
        isOccluded: false,
        isActive: false,
        alpha: tAlpha,
        radius: Number((5.8 - 0.4 * colDepthT).toFixed(3)),
        haloAlpha: Number((0.92 * tAlpha).toFixed(4)),
        glintAlpha: Number((0.96 * tAlpha).toFixed(4)),
        glowBlur: Number((12 * tAlpha).toFixed(2))
      });
    }
  }

  const sortBackToFront = (a, b) => {
    if (a.visibility !== b.visibility) return a.visibility - b.visibility;
    return b.depthT - a.depthT;
  };
  bottomBars.sort(sortBackToFront);
  bottomCorners.sort(sortBackToFront);
  verticalBars.sort(sortBackToFront);
  topBars.sort((a, b) => b.depthT - a.depthT);
  topCorners.sort((a, b) => b.depthT - a.depthT);

  return {
    fade,
    visibility,
    isHeightGroupActive,
    bottomBars,
    bottomCorners,
    verticalBars,
    topBars,
    topCorners
  };
}

function makeEdgeStroke(ctx, a, b, baseColor, alphaA, alphaB) {
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  if (Math.abs(alphaA - alphaB) > 0.03 && len > 1 && typeof ctx.createLinearGradient === 'function') {
    const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    grad.addColorStop(0, colorWithAlpha(baseColor, alphaA));
    grad.addColorStop(1, colorWithAlpha(baseColor, alphaB));
    return grad;
  }
  return colorWithAlpha(baseColor, (alphaA + alphaB) * 0.5);
}

/**
 * Computes per-column fade weights & opacity multipliers for the vertical corner bar closest
 * to the camera so the front vertical pillar softly gets out of the way of 3D models inside
 * the Land boundary without popping while orbiting.
 *
 * - At a 3/4 isometric angle, the single closest front corner slicing through the middle of the
 *   prism fades smoothly down to `closestVerticalAlpha` (default 0.18).
 * - Side silhouette pillars (`depthT >= depthCutoff` or on extreme outer left/right borders in a
 *   head-on view) remain crisp so the Land boundary stays clearly framed.
 * - In flat top-down views (negligible depth span or zero vertical height), returns no fade.
 */
export function computeClosestVerticalBarFade(
  bottom,
  top,
  columnDepthT,
  { closestVerticalAlpha = 0.18, depthCutoff = 0.44 } = {}
) {
  const neutral = {
    multipliers: [1, 1, 1, 1],
    fadeWeights: [0, 0, 0, 0],
    closestIndex: -1
  };
  if (
    !Array.isArray(bottom) ||
    bottom.length < 4 ||
    !Array.isArray(top) ||
    top.length < 4 ||
    !Array.isArray(columnDepthT) ||
    columnDepthT.length < 4
  ) {
    return neutral;
  }
  const minT = Math.min(...columnDepthT.slice(0, 4));
  const maxT = Math.max(...columnDepthT.slice(0, 4));
  if (!Number.isFinite(minT) || !Number.isFinite(maxT) || maxT - minT < 1e-4) {
    return neutral;
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let maxVertLen = 0;
  for (let i = 0; i < 4; i += 1) {
    const bx = Number(bottom[i]?.x);
    const by = Number(bottom[i]?.y);
    const tx = Number(top[i]?.x);
    const ty = Number(top[i]?.y);
    if (Number.isFinite(bx)) {
      if (bx < minX) minX = bx;
      if (bx > maxX) maxX = bx;
    }
    if (Number.isFinite(tx)) {
      if (tx < minX) minX = tx;
      if (tx > maxX) maxX = tx;
    }
    if (Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(tx) && Number.isFinite(ty)) {
      const len = Math.hypot(tx - bx, ty - by);
      if (len > maxVertLen) maxVertLen = len;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX) || maxX - minX < 4 || maxVertLen < 2) {
    return neutral;
  }

  const midX = (minX + maxX) * 0.5;
  const halfW = Math.max(2, (maxX - minX) * 0.5);
  const targetAlpha = Math.max(0.05, Math.min(0.85, Number(closestVerticalAlpha) || 0.18));
  const cutoff = Math.max(0.15, Math.min(0.75, Number(depthCutoff) || 0.44));

  const multipliers = [];
  const fadeWeights = [];
  let closestIndex = 0;
  let lowestDepthT = Infinity;

  for (let i = 0; i < 4; i += 1) {
    const t = Math.max(0, Math.min(1, Number(columnDepthT[i]) || 0));
    if (t < lowestDepthT) {
      lowestDepthT = t;
      closestIndex = i;
    }
    const frontness = t >= cutoff ? 0 : Math.pow(1 - t / cutoff, 0.85);
    const edgeMidX = ((Number(bottom[i]?.x) || midX) + (Number(top[i]?.x) || midX)) * 0.5;
    const normOffset = Math.min(1, Math.abs(edgeMidX - midX) / halfW);
    // Keep any front corner crossing inside the central 62% of the prism width fully faded,
    // tapering smoothly toward the outer left/right silhouette edges during head-on views.
    const interiorWeight =
      normOffset <= 0.62 ? 1 : Math.max(0.15, 1 - ((normOffset - 0.62) / 0.38) * 0.85);
    const weight = Math.max(0, Math.min(1, frontness * interiorWeight));
    fadeWeights.push(Number(weight.toFixed(4)));
    multipliers.push(Number((1 - (1 - targetAlpha) * weight).toFixed(4)));
  }

  return { multipliers, fadeWeights, closestIndex };
}

function pointToRectDistancePx(px, py, rect) {
  const rx0 = Number(rect?.x);
  const ry0 = Number(rect?.y);
  const rw = Number(rect?.w);
  const rh = Number(rect?.h);
  if (!Number.isFinite(rx0) || !Number.isFinite(ry0) || !Number.isFinite(rw) || !Number.isFinite(rh) || rw <= 0 || rh <= 0) {
    return Infinity;
  }
  const rx1 = rx0 + rw;
  const ry1 = ry0 + rh;
  const dx = px < rx0 ? rx0 - px : px > rx1 ? px - rx1 : 0;
  const dy = py < ry0 ? ry0 - py : py > ry1 ? py - ry1 : 0;
  return Math.hypot(dx, dy);
}

/**
 * Computes per-corner alpha multipliers for the prism's top diamond rim so the closest
 * front top corner smoothly softens ONLY when a tall 3D model's projected screen bounds
 * pass behind or very near that front corner joint. Short/grounded models keep a crisp
 * 100% top rim.
 */
export function computeFrontTopCornerFade(
  top,
  closestVertFade,
  modelScreenRects = null,
  { frontTopCornerAlpha = 0.36, padPx = 8, featherPx = 18 } = {}
) {
  const neutral = {
    cornerMultipliers: [1, 1, 1, 1],
    overlapWeight: 0,
    cornerIndex: -1
  };
  if (
    !Array.isArray(top) ||
    top.length < 4 ||
    !closestVertFade ||
    !Array.isArray(closestVertFade.fadeWeights) ||
    !Array.isArray(modelScreenRects) ||
    modelScreenRects.length === 0
  ) {
    return neutral;
  }
  const ci = Number(closestVertFade.closestIndex);
  if (!Number.isInteger(ci) || ci < 0 || ci > 3) return neutral;
  const fw = Math.max(0, Math.min(1, Number(closestVertFade.fadeWeights[ci]) || 0));
  if (fw <= 0.15) return neutral;

  const pCorner = top[ci];
  const pPrev = top[(ci + 3) % 4];
  const pNext = top[(ci + 1) % 4];
  if (
    !Number.isFinite(Number(pCorner?.x)) ||
    !Number.isFinite(Number(pCorner?.y)) ||
    !Number.isFinite(Number(pPrev?.x)) ||
    !Number.isFinite(Number(pPrev?.y)) ||
    !Number.isFinite(Number(pNext?.x)) ||
    !Number.isFinite(Number(pNext?.y))
  ) {
    return neutral;
  }

  // Sample the front top corner vertex and inner near-half along both incident top rim edges
  const samples = [
    { x: Number(pCorner.x), y: Number(pCorner.y) },
    { x: (Number(pCorner.x) * 3 + Number(pPrev.x)) * 0.25, y: (Number(pCorner.y) * 3 + Number(pPrev.y)) * 0.25 },
    { x: (Number(pCorner.x) + Number(pPrev.x)) * 0.5, y: (Number(pCorner.y) + Number(pPrev.y)) * 0.5 },
    { x: (Number(pCorner.x) * 3 + Number(pNext.x)) * 0.25, y: (Number(pCorner.y) * 3 + Number(pNext.y)) * 0.25 },
    { x: (Number(pCorner.x) + Number(pNext.x)) * 0.5, y: (Number(pCorner.y) + Number(pNext.y)) * 0.5 }
  ];

  let minDist = Infinity;
  for (const rect of modelScreenRects) {
    for (const s of samples) {
      const d = pointToRectDistancePx(s.x, s.y, rect);
      if (d < minDist) minDist = d;
      if (minDist === 0) break;
    }
    if (minDist === 0) break;
  }
  const safePad = Math.max(0, Number(padPx) || 0);
  const safeFeather = Math.max(1, Number(featherPx) || 18);
  if (!Number.isFinite(minDist) || minDist >= safePad + safeFeather) {
    return neutral;
  }

  const rawOverlap =
    minDist <= safePad ? 1 : Math.max(0, 1 - (minDist - safePad) / safeFeather);
  const overlapWeight = Number((rawOverlap * fw).toFixed(4));
  const targetAlpha = Math.max(0.15, Math.min(0.92, Number(frontTopCornerAlpha) || 0.36));
  const cornerMultipliers = [1, 1, 1, 1];
  cornerMultipliers[ci] = Number((1 - (1 - targetAlpha) * overlapWeight).toFixed(4));

  return {
    cornerMultipliers,
    overlapWeight,
    cornerIndex: ci
  };
}

/**
 * Draws a 3D prism wireframe on Canvas2D with smooth camera-depth fading so the boundary
 * lines closest to the user are crisp and lines on the opposite side of the figure are
 * faded by at least 25% (default 58% at the farthest corner).
 */
export function drawDepthFadedPrismEdges(
  ctx,
  geom,
  {
    outerColor,
    innerColor,
    lineWidth = 2.1,
    glowBlur = 12,
    dashed = false,
    darkHalo = true,
    nearAlpha = DEFAULT_BOUNDARY_NEAR_ALPHA,
    farAlpha = DEFAULT_BOUNDARY_FAR_ALPHA,
    includeBottomEdges = true,
    fadeOccludedBottom = true,
    fadeClosestVerticalEdge = false,
    closestVerticalAlpha = 0.18,
    modelScreenRects = null,
    frontTopCornerAlpha = 0.36,
    viewportWidth = 0,
    viewportHeight = 0,
    fadeNearWhenUncontained = true,
    buildingOccluders = null,
    buildingOccludedAlpha = BUILDING_WIREFRAME_OCCLUDED_ALPHA
  }
) {
  if (!ctx || !geom?.bottom || !geom?.top) return null;
  const fade = computePrismCornerFadeAlphas(geom.bottom, geom.top, {
    nearAlpha,
    farAlpha,
    viewportWidth,
    viewportHeight,
    fadeNearWhenUncontained
  });
  const closeFadeStrength = fade.nearFadeStrength || 0;
  const visibility = fadeOccludedBottom ? computePrismVisibility(geom.bottom, geom.top) : null;
  const closestVertFade = fadeClosestVerticalEdge
    ? computeClosestVerticalBarFade(geom.bottom, geom.top, fade.columnDepthT, {
        closestVerticalAlpha
      })
    : null;
  const frontTopCornerFade =
    closestVertFade && Array.isArray(modelScreenRects) && modelScreenRects.length > 0
      ? computeFrontTopCornerFade(geom.top, closestVertFade, modelScreenRects, {
          frontTopCornerAlpha
        })
      : null;
  const rawEdges = includeBottomEdges
    ? fade.edges
    : fade.edges.filter((edge) => edge.kind !== 'bottom');

  const styledEdges = rawEdges.map((edge) => {
    let alphaMul = 1;
    let alphaMulA = 1;
    let alphaMulB = 1;
    let tier = 2; // 0 = occluded bottom/back, 1 = visible bottom/vertical, 2 = top rim
    let frontVertFadeWeight = 0;
    let frontTopSoftenWeight = 0;
    if (visibility?.is3DProjected) {
      if (edge.kind === 'bottom') {
        const vis = visibility.bottomEdgeVisibility[edge.index] ?? 1;
        alphaMul = 0.34 + 0.42 * vis;
        tier = vis < 0.45 ? 0 : 1;
      } else if (edge.kind === 'vertical') {
        const vis = visibility.columnVisibility[edge.index] ?? 1;
        alphaMul = 0.5 + 0.5 * vis;
        tier = vis < 0.45 ? 0.5 : 1.5;
      } else {
        alphaMul = 1;
        tier = 2;
      }
    }
    if (closestVertFade && edge.kind === 'vertical') {
      const cMul = closestVertFade.multipliers[edge.index] ?? 1;
      frontVertFadeWeight = closestVertFade.fadeWeights[edge.index] ?? 0;
      alphaMul *= cMul;
      if (frontVertFadeWeight > 0.3) {
        // Draw softly underneath the outer side pillars & crisp top/bottom rim joints
        tier = Math.min(tier, 0.4);
      }
    }
    if (frontTopCornerFade && frontTopCornerFade.overlapWeight > 0 && edge.kind === 'top') {
      const nextIdx = (edge.index + 1) % 4;
      alphaMulA = frontTopCornerFade.cornerMultipliers[edge.index] ?? 1;
      alphaMulB = frontTopCornerFade.cornerMultipliers[nextIdx] ?? 1;
      if (alphaMulA < 0.999 || alphaMulB < 0.999) {
        frontTopSoftenWeight = frontTopCornerFade.overlapWeight;
      }
    }
    const effAlphaA = edge.alphaA * alphaMul * alphaMulA;
    const effAlphaB = edge.alphaB * alphaMul * alphaMulB;
    return {
      ...edge,
      effAlphaA,
      effAlphaB,
      effAvgAlpha: (effAlphaA + effAlphaB) * 0.5,
      frontVertFadeWeight,
      frontTopSoftenWeight,
      tier
    };
  });

  // Draw occluded floor & back lines first, visible floor/walls next, and top rim strictly last
  styledEdges.sort((e1, e2) => {
    if (e1.tier !== e2.tier) return e1.tier - e2.tier;
    return e2.depthT - e1.depthT;
  });

  const hasBuildingOccluders = Array.isArray(buildingOccluders) && buildingOccluders.length > 0;
  const occludedFadeFactor = Math.max(
    0.05,
    Math.min(1, Number(buildingOccludedAlpha) || BUILDING_WIREFRAME_OCCLUDED_ALPHA)
  );

  // Pre-segment edges against 3D building walls once per edge (shared across halo/outer/inner passes)
  const edgesWithSegments = styledEdges.map((edge) => {
    if (!hasBuildingOccluders) {
      return { ...edge, segments: [{ t0: 0, t1: 1, occluded: false }] };
    }
    const runs = segmentEdgeByBuildingOcclusion(edge.a, edge.b, buildingOccluders);
    return { ...edge, segments: runs };
  });

  const strokeTierPasses = (tierEdges) => {
    if (!tierEdges.length) return;
    const drawPass = ({
      color,
      width,
      blur,
      alphaScale = 1,
      alphaExponent = 1,
      scaleWidthByDepth = false,
      skipWhenOccluded = false
    }) => {
      ctx.save();
      if (dashed) ctx.setLineDash([5, 4]);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      for (const edge of tierEdges) {
        const fvWeight = Number(edge.frontVertFadeWeight || 0);
        const ftWeight = Number(edge.frontTopSoftenWeight || 0);
        if (skipWhenOccluded && fvWeight > 0.35) {
          // Omit heavy dark halo behind the faded front vertical bar so no dark seam cuts through models
          continue;
        }
        const aABase = Math.pow(edge.effAlphaA, alphaExponent) * alphaScale;
        const aBBase = Math.pow(edge.effAlphaB, alphaExponent) * alphaScale;
        if (closeFadeStrength > 0.15 && Math.max(aABase, aBBase) < 0.03) {
          continue;
        }
        const avgBase = Math.pow(edge.effAvgAlpha, alphaExponent);
        const depthWeight = 0.72 + 0.28 * edge.effAvgAlpha;
        const closeBlurDamp =
          closeFadeStrength > 0 ? 1 - closeFadeStrength * 0.55 * (1 - edge.depthT) : 1;
        const frontVertBlurDamp = fvWeight > 0 ? 1 - fvWeight * 0.82 : 1;
        const frontTopBlurDamp = ftWeight > 0 ? 1 - ftWeight * 0.52 : 1;
        const blurDamp = closeBlurDamp * frontVertBlurDamp * frontTopBlurDamp;
        const frontVertWidthScale = fvWeight > 0 ? 1 - fvWeight * 0.28 : 1;
        const baseLineWidth = scaleWidthByDepth
          ? Math.max(0.75, width * depthWeight * frontVertWidthScale)
          : Math.max(0.75, width * frontVertWidthScale);

        for (const seg of edge.segments) {
          if (seg.occluded && skipWhenOccluded) continue;
          const p0 =
            seg.t0 <= 0.0001
              ? edge.a
              : {
                  x: edge.a.x + (edge.b.x - edge.a.x) * seg.t0,
                  y: edge.a.y + (edge.b.y - edge.a.y) * seg.t0
                };
          const p1 =
            seg.t1 >= 0.9999
              ? edge.b
              : {
                  x: edge.a.x + (edge.b.x - edge.a.x) * seg.t1,
                  y: edge.a.y + (edge.b.y - edge.a.y) * seg.t1
                };
          let segAlphaA = aABase + (aBBase - aABase) * seg.t0;
          let segAlphaB = aABase + (aBBase - aABase) * seg.t1;
          let segBlur = blur > 0 ? blur * avgBase * blurDamp : 0;
          let segShadowAlpha = avgBase * blurDamp;
          if (seg.occluded) {
            const minOccl = BUILDING_WIREFRAME_OCCLUDED_MIN_ALPHA * alphaScale;
            segAlphaA = segAlphaA >= 0.25 ? Math.max(minOccl, segAlphaA * occludedFadeFactor) : segAlphaA * occludedFadeFactor;
            segAlphaB = segAlphaB >= 0.25 ? Math.max(minOccl, segAlphaB * occludedFadeFactor) : segAlphaB * occludedFadeFactor;
            segBlur = segBlur * 0.25;
            segShadowAlpha = segShadowAlpha * occludedFadeFactor;
          }
          ctx.strokeStyle = makeEdgeStroke(ctx, p0, p1, color, segAlphaA, segAlphaB);
          ctx.lineWidth = seg.occluded ? Math.max(0.8, baseLineWidth * 0.85) : baseLineWidth;
          ctx.shadowColor = segBlur > 0 ? colorWithAlpha(outerColor, segShadowAlpha) : 'transparent';
          ctx.shadowBlur = segBlur;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
      }
      ctx.restore();
    };

    if (darkHalo && !dashed) {
      drawPass({
        color: 'rgba(4, 10, 20, 0.72)',
        width: lineWidth + 2.8,
        blur: 2,
        alphaScale: 1,
        alphaExponent: 2.1,
        scaleWidthByDepth: true,
        skipWhenOccluded: true
      });
    }
    drawPass({
      color: outerColor,
      width: lineWidth + 1.1,
      blur: glowBlur,
      alphaScale: 1,
      alphaExponent: 1.15,
      scaleWidthByDepth: true
    });
    drawPass({
      color: innerColor,
      width: Math.max(1, lineWidth - 0.5),
      blur: 0,
      alphaScale: 0.94,
      alphaExponent: 1.25,
      scaleWidthByDepth: true
    });
  };

  // Group into back/bottom, front/vertical, and top tiers so top rim cleanly masks occluded floor lines
  const backTier = edgesWithSegments.filter((e) => e.tier < 1);
  const midTier = edgesWithSegments.filter((e) => e.tier >= 1 && e.tier < 2);
  const topTier = edgesWithSegments.filter((e) => e.tier >= 2);
  strokeTierPasses(backTier);
  strokeTierPasses(midTier);
  strokeTierPasses(topTier);

  return fade;
}

/* ================= THREE.JS DEPTH-FADED 3D BOUNDARY WIREFRAMES ================= */

const DEPTH_FADE_VERT_SHADER = `
attribute float aAlpha;
varying float vAlpha;
void main() {
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const DEPTH_FADE_FRAG_SHADER = `
uniform vec3 uColor;
uniform float uOpacityScale;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(uColor, clamp(vAlpha * uOpacityScale, 0.0, 1.0));
}
`;

/**
 * Pure math helper computing per-column camera-depth fade alphas for 4 world-space
 * horizontal corners (bottom[0..3]) relative to `cameraPos`.
 * Uses horizontal XZ projection along the camera-to-center viewing axis so tall figures
 * fade strictly front-to-back across the figure away from the user.
 */
export function computeThreeCornersDepthAlphas(
  worldBottomCorners,
  cameraPos,
  {
    nearOpacity = 0.98,
    farOpacity = 0.4,
    minFadeFraction = MIN_FAR_BOUNDARY_FADE_FRACTION,
    nearFadeStrength = 0
  } = {}
) {
  if (!Array.isArray(worldBottomCorners) || worldBottomCorners.length < 4 || !cameraPos) {
    return [nearOpacity, nearOpacity, nearOpacity, nearOpacity];
  }

  const clampedNear = Math.max(0.1, Math.min(1, Number(nearOpacity)));
  const maxAllowedFar =
    clampedNear * (1 - Math.max(MIN_FAR_BOUNDARY_FADE_FRACTION, Number(minFadeFraction) || 0.25));
  const clampedFar = Math.max(0.08, Math.min(maxAllowedFar, Number(farOpacity)));

  let cx = 0;
  let cz = 0;
  for (let i = 0; i < 4; i++) {
    cx += Number(worldBottomCorners[i].x || 0);
    cz += Number(worldBottomCorners[i].z || 0);
  }
  cx *= 0.25;
  cz *= 0.25;

  // Direction from camera horizontally toward the figure center (increasing along this vector = farther away!)
  let fx = cx - Number(cameraPos.x || 0);
  let fz = cz - Number(cameraPos.z || 0);
  const fLen = Math.hypot(fx, fz);

  let rawDepths;
  if (fLen > 0.05) {
    fx /= fLen;
    fz /= fLen;
    rawDepths = worldBottomCorners.slice(0, 4).map((pt) => {
      const dx = Number(pt.x || 0) - cx;
      const dz = Number(pt.z || 0) - cz;
      return dx * fx + dz * fz;
    });
  } else {
    // User standing dead-center inside the prism: fall back to Euclidean XZ distance from camera
    rawDepths = worldBottomCorners.slice(0, 4).map((pt) =>
      Math.hypot(Number(pt.x || 0) - Number(cameraPos.x || 0), Number(pt.z || 0) - Number(cameraPos.z || 0))
    );
  }

  const minD = Math.min(...rawDepths);
  const maxD = Math.max(...rawDepths);
  const span = maxD - minD;
  if (span <= 1e-5) {
    return [clampedNear, clampedNear, clampedNear, clampedNear];
  }

  return rawDepths.map((d) => {
    const t = Math.max(0, Math.min(1, (d - minD) / span));
    const baseAlpha = clampedNear - (clampedNear - clampedFar) * t;
    return applyCloseUpNearLineFade(baseAlpha, t, nearFadeStrength);
  });
}

// 12 edges of a 4-column prism: each pair is [columnA, isTopA, columnB, isTopB]
const PRISM_EDGE_PAIRS = [
  // 4 bottom perimeter edges
  [0, 0, 1, 0],
  [1, 0, 2, 0],
  [2, 0, 3, 0],
  [3, 0, 0, 0],
  // 4 top perimeter edges
  [0, 1, 1, 1],
  [1, 1, 2, 1],
  [2, 1, 3, 1],
  [3, 1, 0, 1],
  // 4 vertical corner pillars
  [0, 0, 0, 1],
  [1, 0, 1, 1],
  [2, 0, 2, 1],
  [3, 0, 3, 1]
];

/**
 * Builds a Three.js `LineSegments` boundary prism with per-vertex `aAlpha` shader support
 * so near boundary lines stay crisp and far boundary lines smoothly fade away from the camera.
 */
export function createDepthFadedThreePrismWireframe(
  bottomCorners,
  topCorners,
  colorHex = 0x00f5d4,
  { nearOpacity = 0.98, farOpacity = 0.4, opacityScale = 1 } = {}
) {
  const positions = new Float32Array(PRISM_EDGE_PAIRS.length * 2 * 3);
  const alphas = new Float32Array(PRISM_EDGE_PAIRS.length * 2);

  let pIdx = 0;
  let aIdx = 0;
  for (const [colA, topA, colB, topB] of PRISM_EDGE_PAIRS) {
    const ptA = topA ? topCorners[colA] : bottomCorners[colA];
    const ptB = topB ? topCorners[colB] : bottomCorners[colB];
    positions[pIdx++] = ptA.x;
    positions[pIdx++] = ptA.y;
    positions[pIdx++] = ptA.z;
    positions[pIdx++] = ptB.x;
    positions[pIdx++] = ptB.y;
    positions[pIdx++] = ptB.z;
    alphas[aIdx++] = nearOpacity;
    alphas[aIdx++] = nearOpacity;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uOpacityScale: { value: opacityScale }
    },
    vertexShader: DEPTH_FADE_VERT_SHADER,
    fragmentShader: DEPTH_FADE_FRAG_SHADER,
    transparent: true,
    depthWrite: false
  });

  const line = new THREE.LineSegments(geo, mat);
  line.userData.depthFadePrism = {
    localBottom: bottomCorners.slice(0, 4).map((p) => new THREE.Vector3(p.x, p.y, p.z)),
    localTop: topCorners.slice(0, 4).map((p) => new THREE.Vector3(p.x, p.y, p.z)),
    nearOpacity,
    farOpacity
  };
  return line;
}

/**
 * Convenience builder for a centered width × height × depth Three.js box boundary
 * with base at y = 0 and top at y = height.
 */
export function createDepthFadedThreeBoxWireframe(
  width,
  height,
  depth,
  colorHex = 0x00f5d4,
  options = {}
) {
  const hw = Number(width) * 0.5;
  const hd = Number(depth) * 0.5;
  const h = Number(height);
  const bottom = [
    new THREE.Vector3(-hw, 0, -hd),
    new THREE.Vector3(hw, 0, -hd),
    new THREE.Vector3(hw, 0, hd),
    new THREE.Vector3(-hw, 0, hd)
  ];
  const top = [
    new THREE.Vector3(-hw, h, -hd),
    new THREE.Vector3(hw, h, -hd),
    new THREE.Vector3(hw, h, hd),
    new THREE.Vector3(-hw, h, hd)
  ];
  return createDepthFadedThreePrismWireframe(bottom, top, colorHex, options);
}

const _tmpWorldCorner = new THREE.Vector3();
const _tmpNdc = new THREE.Vector3();
const _tmpWorldCorners = [
  new THREE.Vector3(),
  new THREE.Vector3(),
  new THREE.Vector3(),
  new THREE.Vector3()
];
const _tmpWorldTopCorners = [
  new THREE.Vector3(),
  new THREE.Vector3(),
  new THREE.Vector3(),
  new THREE.Vector3()
];

/**
 * Evaluates whether an 8-corner Three.js prism is contained inside `camera`'s viewport frustum.
 * Returns `{ isContained, nearFadeStrength, overflowCornerCount, spanRatio }` with zero heap
 * allocations when called per frame.
 */
export function computeThreePrismViewportNearFade(worldBottom, worldTop, camera) {
  if (
    !camera ||
    !Array.isArray(worldBottom) ||
    worldBottom.length < 4 ||
    !Array.isArray(worldTop) ||
    worldTop.length < 4
  ) {
    return { isContained: true, nearFadeStrength: 0, overflowCornerCount: 0, spanRatio: 0 };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let overflowCornerCount = 0;
  let behindCameraCount = 0;

  for (let i = 0; i < 4; i++) {
    for (const pt of [worldBottom[i], worldTop[i]]) {
      _tmpNdc.copy(pt).applyMatrix4(camera.matrixWorldInverse);
      // In Three.js camera space, points in front of the camera have negative Z
      if (_tmpNdc.z >= -0.05) {
        behindCameraCount += 1;
        overflowCornerCount += 1;
        continue;
      }
      _tmpNdc.copy(pt).project(camera);
      const x = _tmpNdc.x;
      const y = _tmpNdc.y;
      const z = _tmpNdc.z;
      if (Number.isFinite(x) && Number.isFinite(y)) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (x < -0.98 || x > 0.98 || y < -0.98 || y > 0.98 || z < -1 || z > 1) {
        overflowCornerCount += 1;
      }
    }
  }

  const isContained = overflowCornerCount === 0;
  if (isContained) {
    return { isContained: true, nearFadeStrength: 0, overflowCornerCount: 0, spanRatio: 0 };
  }

  if (behindCameraCount >= 8) {
    return { isContained: false, nearFadeStrength: 0, overflowCornerCount, spanRatio: 0 };
  }

  const hasSpan = Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minY) && Number.isFinite(maxY);
  const spanRatio = hasSpan ? Math.max((maxX - minX) * 0.5, (maxY - minY) * 0.5) : 0;
  const spansFullAxis = hasSpan && ((minX < -0.98 && maxX > 0.98) || (minY < -0.98 && maxY > 0.98));
  const overlapsFrustum =
    behindCameraCount > 0 || (hasSpan && maxX > -1 && minX < 1 && maxY > -1 && minY < 1);

  if (!overlapsFrustum) {
    return {
      isContained: false,
      nearFadeStrength: 0,
      overflowCornerCount,
      spanRatio: Number(spanRatio.toFixed(4))
    };
  }

  const isCloseUp =
    behindCameraCount > 0 ||
    spansFullAxis ||
    spanRatio >= 0.48 ||
    (overflowCornerCount >= 3 && spanRatio >= 0.34);
  if (!isCloseUp) {
    return {
      isContained: false,
      nearFadeStrength: 0,
      overflowCornerCount,
      spanRatio: Number(spanRatio.toFixed(4))
    };
  }

  const spanRamp = Math.max(0, Math.min(1, (spanRatio - 0.35) / 0.55));
  const behindRamp = behindCameraCount > 0 ? Math.min(1, 0.72 + behindCameraCount * 0.14) : 0;
  const cornerRamp = Math.max(0, Math.min(1, overflowCornerCount / 4));
  const rawStrength = spansFullAxis
    ? Math.max(0.84, spanRamp, behindRamp)
    : Math.max(spanRamp, behindRamp, cornerRamp * 0.72);
  const nearFadeStrength = Number(Math.max(0, Math.min(1, rawStrength)).toFixed(4));

  return {
    isContained: false,
    nearFadeStrength,
    overflowCornerCount,
    spanRatio: Number(spanRatio.toFixed(4))
  };
}

/**
 * Updates per-vertex `aAlpha` on a depth-faded Three.js wireframe (or recursively across a group)
 * relative to the active camera's world position. When `camera` is provided and
 * `fadeNearWhenUncontained` is enabled, smoothly fades out lines closest to the camera whenever
 * the prism isn't fully contained inside the viewport. Zero per-frame heap allocations!
 */
export function updateThreeWireframeDepthFade(
  rootObj,
  cameraWorldPos,
  { camera = null, fadeNearWhenUncontained = true } = {}
) {
  if (!rootObj || !cameraWorldPos) return;
  rootObj.traverse((obj) => {
    const cfg = obj?.userData?.depthFadePrism;
    if (!cfg || !obj.geometry?.attributes?.aAlpha) return;
    obj.updateMatrixWorld(false);
    const matW = obj.matrixWorld;
    for (let i = 0; i < 4; i++) {
      _tmpWorldCorner.copy(cfg.localBottom[i]).applyMatrix4(matW);
      _tmpWorldCorners[i].copy(_tmpWorldCorner);
      if (cfg.localTop?.[i]) {
        _tmpWorldCorner.copy(cfg.localTop[i]).applyMatrix4(matW);
        _tmpWorldTopCorners[i].copy(_tmpWorldCorner);
      } else {
        _tmpWorldTopCorners[i].copy(_tmpWorldCorners[i]);
      }
    }
    let nearFadeStrength = 0;
    if (camera && fadeNearWhenUncontained) {
      nearFadeStrength = computeThreePrismViewportNearFade(
        _tmpWorldCorners,
        _tmpWorldTopCorners,
        camera
      ).nearFadeStrength;
    }
    const colAlphas = computeThreeCornersDepthAlphas(_tmpWorldCorners, cameraWorldPos, {
      nearOpacity: cfg.nearOpacity,
      farOpacity: cfg.farOpacity,
      nearFadeStrength
    });
    const attr = obj.geometry.attributes.aAlpha;
    const arr = attr.array;
    let idx = 0;
    for (const [colA, , colB] of PRISM_EDGE_PAIRS) {
      arr[idx++] = colAlphas[colA];
      arr[idx++] = colAlphas[colB];
    }
    attr.needsUpdate = true;
  });
}
