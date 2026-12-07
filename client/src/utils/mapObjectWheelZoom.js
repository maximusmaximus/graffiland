import {
  extractSculptureBaseDimensions,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng
} from '../../../shared/sculpturePlacement.mjs';
import { zoomMapLibreByDelta } from './desktopMapPinchZoom.js';
import { projectLngLatAltToScreen } from './map3dProjection.js';

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/**
 * Normalizes a DOM WheelEvent into a smooth MapLibre zoom-level delta.
 * - Negative deltaY (scroll up / pinch out) -> positive zoomDelta (zoom IN).
 * - Positive deltaY (scroll down / pinch in) -> negative zoomDelta (zoom OUT).
 */
export function wheelEventToMapZoomDelta(
  ev,
  { wheelDivisor = 200, pinchDivisor = 100, maxStep = 1.25 } = {}
) {
  const rawY = Number(ev?.deltaY ?? 0);
  if (!Number.isFinite(rawY) || rawY === 0) return 0;
  const mode = Number(ev?.deltaMode ?? 0);
  const pixelY = mode === 1 ? rawY * 40 : mode === 2 ? rawY * 800 : rawY;
  const divisor = ev?.ctrlKey ? pinchDivisor : wheelDivisor;
  const safeDivisor = divisor > 0 ? divisor : 200;
  return clamp(-pixelY / safeDivisor, -maxStep, maxStep);
}

/**
 * Estimates the 3D altitude (in meters above ground) targeted on a vertical object span.
 * - When `cursorY` is supplied along a projected `[topY, botY]` span, interpolates linearly
 *   so pointing at the top, middle, or base of a tall 3D object anchors right where the user points.
 * - When `cursorY` is omitted (e.g. hovering an offset floating label pill), defaults to midpoint.
 */
export function interpolateTargetAltitude({
  cursorY = NaN,
  topY = NaN,
  botY = NaN,
  baseAlt = 0,
  topAlt = 0,
  defaultFraction = 0.5
} = {}) {
  const safeBase = Number.isFinite(Number(baseAlt)) ? Number(baseAlt) : 0;
  const safeTop = Number.isFinite(Number(topAlt)) ? Math.max(safeBase, Number(topAlt)) : safeBase;
  const heightSpan = safeTop - safeBase;
  if (heightSpan <= 0.01) return safeBase;

  if (
    Number.isFinite(cursorY) &&
    Number.isFinite(topY) &&
    Number.isFinite(botY) &&
    Math.abs(botY - topY) >= 4
  ) {
    const t = clamp((botY - cursorY) / (botY - topY), 0, 1);
    return safeBase + t * heightSpan;
  }
  return safeBase + heightSpan * clamp(defaultFraction, 0, 1);
}

/**
 * Resolves a sculpture's world-space horizontal coordinates and vertical altitude span
 * `[baseAlt, topAlt]` (taking live Three.js transforms, parcel-local offsets, parcel rotation,
 * and overview scaling into account).
 */
export function resolveSculptureWorldSpan(
  sc,
  { liveTransform = null, parentVol = null, overviewScale = 1 } = {}
) {
  if (!sc) return null;
  const scale = Number.isFinite(Number(overviewScale)) && Number(overviewScale) > 0
    ? Number(overviewScale)
    : 1;
  const parcelRotDeg = Number(parentVol?.rotationDeg || 0);

  if (
    liveTransform &&
    Number.isFinite(Number(liveTransform.lat)) &&
    Number.isFinite(Number(liveTransform.lng))
  ) {
    let lat;
    let lng;
    if (
      scale <= 1.01 &&
      Number.isFinite(Number(liveTransform.worldLat)) &&
      Number.isFinite(Number(liveTransform.worldLng))
    ) {
      lat = Number(liveTransform.worldLat);
      lng = Number(liveTransform.worldLng);
    } else {
      const wPos = parcelLocalOffsetToWorldLatLng(
        Number(liveTransform.lat),
        Number(liveTransform.lng),
        Number(liveTransform.anchorDx || 0) * scale,
        Number(liveTransform.anchorDz || 0) * scale,
        Number(liveTransform.parcelRotationDeg ?? parcelRotDeg)
      );
      lat = wPos.lat;
      lng = wPos.lng;
    }
    const baseAlt = Math.max(0, Number(liveTransform.altitudeMeters || 0) * scale);
    const renderedH = Math.max(0.4, Number(liveTransform.renderedSize?.y || 1.5));
    const topAlt = baseAlt + renderedH * scale;
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { lng, lat, baseAlt, topAlt };
    }
  }

  const rawLat = Number(sc.lat ?? parentVol?.centerLat);
  const rawLng = Number(sc.lng ?? parentVol?.centerLng);
  if (!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) return null;
  const dxM = Number(sc.anchorOffset?.dx || 0) * scale;
  const dyM = Math.max(0, Number(sc.anchorOffset?.dy || 0));
  const dzM = Number(sc.anchorOffset?.dz || 0) * scale;
  const wPos = parcelLocalOffsetToWorldLatLng(rawLat, rawLng, dxM, dzM, parcelRotDeg);
  const baseDims = extractSculptureBaseDimensions(sc);
  const userScale = extractSculptureScale(sc);
  const pBaseAlt = Number(parentVol?.baseAltitudeM || 0);
  const baseAlt = Math.max(0, (pBaseAlt + dyM) * scale);
  const topAlt = baseAlt + Math.max(0.4, baseDims.height * userScale) * scale;
  return { lng: wPos.lng, lat: wPos.lat, baseAlt, topAlt };
}

/**
 * Screen-space hit-test over a list of 3D sculptures, returning the closest (frontmost)
 * hit object's world anchor `{ lng, lat, altitudeMeters, sculpture }` interpolated at `py`.
 */
export function hitTestSculptureWorldAnchorAtScreenPt(
  map,
  maplibregl,
  sculptures,
  px,
  py,
  {
    getTransform = null,
    getParentContext = null,
    project3D = projectLngLatAltToScreen
  } = {}
) {
  if (!map || !Array.isArray(sculptures) || sculptures.length === 0) return null;
  let best = null;
  let bestDepth = Infinity;

  for (const sc of sculptures) {
    if (!sc?.id || sc.hidden) continue;
    const scId = String(sc.id);
    const parentCtx = typeof getParentContext === 'function' ? getParentContext(sc) : null;
    const span = resolveSculptureWorldSpan(sc, {
      liveTransform: typeof getTransform === 'function' ? getTransform(scId) : null,
      parentVol: parentCtx?.vol || null,
      overviewScale: parentCtx?.overviewScale ?? 1
    });
    if (!span) continue;
    const pBot = project3D(map, maplibregl, span.lng, span.lat, span.baseAlt);
    const pTop = project3D(map, maplibregl, span.lng, span.lat, span.topAlt);
    if (!pTop?.visible && !pBot?.visible) continue;
    const topX = pTop?.visible ? pTop.x : pBot.x;
    const topY = pTop?.visible ? pTop.y : pBot.y - 24;
    const botX = pBot?.visible ? pBot.x : pTop.x;
    const botY = pBot?.visible ? pBot.y : pTop.y + 24;
    if (!Number.isFinite(topX) || !Number.isFinite(topY) || !Number.isFinite(botX) || !Number.isFinite(botY)) {
      continue;
    }
    const spanY = Math.abs(botY - topY);
    const halfW = clamp(spanY * 0.48 + 14, 18, 76);
    const minX = Math.min(topX, botX) - halfW;
    const maxX = Math.max(topX, botX) + halfW;
    const minY = Math.min(topY, botY) - 12;
    const maxY = Math.max(topY, botY) + 12;
    if (px < minX || px > maxX || py < minY || py > maxY) continue;
    const depth = Number(pTop?.visible ? pTop.depth : pBot.depth) || 0;
    if (depth < bestDepth) {
      bestDepth = depth;
      best = {
        kind: 'sculpture',
        id: scId,
        sculpture: sc,
        lng: span.lng,
        lat: span.lat,
        altitudeMeters: interpolateTargetAltitude({
          cursorY: py,
          topY,
          botY,
          baseAlt: span.baseAlt,
          topAlt: span.topAlt
        })
      };
    }
  }
  return best;
}

/**
 * Resolves the world anchor for a 3D land volume (draft or minted), interpolating the targeted
 * altitude along its projected vertical axis when `cursorY` is supplied.
 */
export function resolveVolumeWorldAnchor(
  map,
  maplibregl,
  vol,
  { cursorY = NaN, project3D = projectLngLatAltToScreen, kind = 'parcel', id = '' } = {}
) {
  if (!vol) return null;
  const lng = Number(vol.centerLng ?? vol.lng);
  const lat = Number(vol.centerLat ?? vol.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const baseAlt = Math.max(0, Number(vol.baseAltitudeM || 0));
  const heightM = Math.max(0, Number(vol.heightMeters || 0));
  const topAlt = baseAlt + heightM;

  let topY = NaN;
  let botY = NaN;
  if (map && heightM > 0.05 && Number.isFinite(cursorY) && typeof project3D === 'function') {
    const pBot = project3D(map, maplibregl, lng, lat, baseAlt);
    const pTop = project3D(map, maplibregl, lng, lat, topAlt);
    if (pBot?.visible && pTop?.visible) {
      botY = pBot.y;
      topY = pTop.y;
    }
  }
  return {
    kind,
    id: String(id || vol.parcelId || vol.id || ''),
    lng,
    lat,
    altitudeMeters: interpolateTargetAltitude({
      cursorY,
      topY,
      botY,
      baseAlt,
      topAlt
    })
  };
}

/**
 * Returns true if `target` sits inside an internally scrollable container (such as search results
 * or a pending-preview picker list) within `boundaryEl`, so wheel scrolling that list stays native.
 */
export function isInsideScrollableOverlay(target, boundaryEl, win = typeof window !== 'undefined' ? window : null) {
  let node = target;
  while (node && node !== boundaryEl) {
    if (node.nodeType === 1) {
      const sh = Number(node.scrollHeight || 0);
      const ch = Number(node.clientHeight || 0);
      if (sh > ch + 2) {
        let overflowY = '';
        if (typeof win?.getComputedStyle === 'function') {
          try {
            overflowY = String(win.getComputedStyle(node)?.overflowY || '').toLowerCase();
          } catch {
            overflowY = '';
          }
        }
        if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
          return true;
        }
      }
    }
    node = node.parentElement || null;
  }
  return false;
}

/**
 * Zooms a MapLibre GL map by `zoomDelta` anchored strictly relative to a 3D world point
 * `(lng, lat, altitudeMeters)` so both ground-level and elevated 3D objects/lands stay pinned
 * on screen instead of drifting away onto the ground plane behind them on pitched 3D maps.
 *
 * When the target point is off-screen or behind the camera, falls back smoothly to zooming around
 * the cursor `(clientX, clientY)` via `zoomMapLibreByDelta`.
 */
export function zoomMapLibreAroundWorldPoint(
  map,
  maplibregl,
  {
    zoomDelta,
    lng,
    lat,
    altitudeMeters = 0,
    clientX = NaN,
    clientY = NaN,
    onUserZoom = null,
    project3D = projectLngLatAltToScreen
  } = {}
) {
  if (!map || !Number.isFinite(zoomDelta) || Math.abs(zoomDelta) < 1e-4) return false;
  const numLng = Number(lng);
  const numLat = Number(lat);
  if (!Number.isFinite(numLng) || !Number.isFinite(numLat)) {
    return zoomMapLibreByDelta(map, zoomDelta, clientX, clientY, onUserZoom);
  }

  const curZoom = Number(map.getZoom?.());
  if (!Number.isFinite(curZoom)) return false;
  const rawMin = Number(map.getMinZoom?.());
  const rawMax = Number(map.getMaxZoom?.());
  const minZoom = Number.isFinite(rawMin) ? rawMin : 1;
  const maxZoom = Number.isFinite(rawMax) ? rawMax : 22.5;
  const nextZoom = clamp(curZoom + zoomDelta, minZoom, maxZoom);
  if (Math.abs(nextZoom - curZoom) < 1e-4) {
    return true;
  }

  const canvas = map.getCanvas?.();
  const container = typeof map.getContainer === 'function' ? map.getContainer() : null;
  const rect =
    typeof container?.getBoundingClientRect === 'function'
      ? container.getBoundingClientRect()
      : null;
  const vw = Number(canvas?.clientWidth || rect?.width || canvas?.width || 0);
  const vh = Number(canvas?.clientHeight || rect?.height || canvas?.height || 0);
  const safeAlt = Math.max(0, Number.isFinite(Number(altitudeMeters)) ? Number(altitudeMeters) : 0);
  const pitch = Number(map.getPitch?.() ?? 0);
  const needsAltitudeCompensation = safeAlt > 0.05 && (!Number.isFinite(pitch) || pitch >= 1.5);

  const margin = 80;
  let beforePt = null;
  if (needsAltitudeCompensation && typeof project3D === 'function') {
    const projected = project3D(map, maplibregl, numLng, numLat, safeAlt);
    if (
      projected?.visible &&
      Number.isFinite(projected.x) &&
      Number.isFinite(projected.y) &&
      (vw <= 0 || (projected.x >= -margin && projected.x <= vw + margin)) &&
      (vh <= 0 || (projected.y >= -margin && projected.y <= vh + margin))
    ) {
      beforePt = { x: projected.x, y: projected.y };
    }
  } else if (typeof map.project === 'function') {
    try {
      const groundPt = map.project([numLng, numLat]);
      if (
        groundPt &&
        Number.isFinite(groundPt.x) &&
        Number.isFinite(groundPt.y) &&
        (vw <= 0 || (groundPt.x >= -margin && groundPt.x <= vw + margin)) &&
        (vh <= 0 || (groundPt.y >= -margin && groundPt.y <= vh + margin))
      ) {
        beforePt = { x: groundPt.x, y: groundPt.y };
      }
    } catch {
      beforePt = null;
    }
  }

  // If the targeted label's world point is completely off-screen, zoom smoothly around the cursor
  if (!beforePt && (vw > 0 || vh > 0)) {
    return zoomMapLibreByDelta(map, zoomDelta, clientX, clientY, onUserZoom);
  }

  try {
    if (typeof map.zoomTo === 'function') {
      map.zoomTo(nextZoom, { around: [numLng, numLat], duration: 0, animate: false });
    } else if (typeof map.jumpTo === 'function') {
      map.jumpTo({ zoom: nextZoom, around: [numLng, numLat] });
    } else if (typeof map.setZoom === 'function') {
      map.setZoom(nextZoom);
    } else {
      return false;
    }

    // Compensate for elevated 3D object perspective drift so the exact targeted 3D altitude
    // stays locked at the same screen coordinate during both zoom-in and zoom-out.
    if (
      needsAltitudeCompensation &&
      beforePt &&
      typeof project3D === 'function' &&
      typeof map.panBy === 'function'
    ) {
      const maxShift = vw > 0 && vh > 0 ? Math.max(vw, vh) * 1.5 : 2400;
      let prevDist = Infinity;
      for (let pass = 0; pass < 3; pass += 1) {
        const afterPt = project3D(map, maplibregl, numLng, numLat, safeAlt);
        if (!afterPt?.visible || !Number.isFinite(afterPt.x) || !Number.isFinite(afterPt.y)) {
          break;
        }
        const dx = afterPt.x - beforePt.x;
        const dy = afterPt.y - beforePt.y;
        const dist = Math.hypot(dx, dy);
        if (!Number.isFinite(dist) || dist <= 0.25 || dist >= maxShift || dist >= prevDist * 0.92) {
          break;
        }
        prevDist = dist;
        map.panBy([dx, dy], { duration: 0, animate: false });
      }
    }

    onUserZoom?.(nextZoom);
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a capture-phase DOM `wheel` listener for a MapLibre map stage.
 * - Leaves empty-ground wheel events untouched so MapLibre's native `scrollZoom` handles inertia.
 * - Intercepts wheel events targeting any 3D object, 3D land prism, or floating object/land label
 *   pill (even in sibling overlay layers outside `mapHostEl`) and zooms strictly relative to that
 *   object's 3D world coordinates on the map.
 * - Leaves scrollable overlay lists and non-map HUD controls untouched.
 */
export function createMapObjectWheelHandler({
  getMap,
  getMapLibre,
  getStageEl,
  getMapHostEl,
  resolveTarget,
  ignoreSelector = '',
  onUserZoom = null,
  onAfterZoom = null,
  project3D = projectLngLatAltToScreen,
  win = typeof window !== 'undefined' ? window : null
}) {
  return function handleMapObjectWheel(ev) {
    if (!ev || ev.defaultPrevented) return;
    const map = getMap?.();
    const stageEl = getStageEl?.();
    const hostEl = getMapHostEl?.() || stageEl;
    if (!map || !hostEl) return;

    const targetEl = ev.target && ev.target.nodeType === 1 ? ev.target : null;
    if (ignoreSelector && targetEl && typeof targetEl.closest === 'function') {
      if (targetEl.closest(ignoreSelector)) return;
    }
    if (targetEl && isInsideScrollableOverlay(targetEl, stageEl || hostEl, win)) {
      return;
    }

    const zoomDelta = wheelEventToMapZoomDelta(ev);
    if (zoomDelta === 0) return;

    const rect =
      typeof hostEl.getBoundingClientRect === 'function' ? hostEl.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const px = Number(ev.clientX) - rect.left;
    const py = Number(ev.clientY) - rect.top;
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;

    const resolved = resolveTarget?.({ ev, targetEl, px, py, rect, map }) || null;
    if (resolved && Number.isFinite(Number(resolved.lng)) && Number.isFinite(Number(resolved.lat))) {
      ev.preventDefault();
      ev.stopPropagation();
      const zoomed = zoomMapLibreAroundWorldPoint(map, getMapLibre?.(), {
        zoomDelta,
        lng: Number(resolved.lng),
        lat: Number(resolved.lat),
        altitudeMeters: Number(resolved.altitudeMeters || 0),
        clientX: Number(ev.clientX),
        clientY: Number(ev.clientY),
        onUserZoom,
        project3D
      });
      if (zoomed) onAfterZoom?.(resolved);
      return;
    }

    // If the cursor is over a non-scrollable sibling overlay inside the map stage (e.g. a floating
    // badge/marker outside mapHostEl), forward the wheel directly to MapLibre around the cursor so
    // wheel zooming never goes dead over map overlays.
    if (
      targetEl &&
      typeof hostEl.contains === 'function' &&
      !hostEl.contains(targetEl) &&
      px >= 0 &&
      px <= rect.width &&
      py >= 0 &&
      py <= rect.height
    ) {
      ev.preventDefault();
      ev.stopPropagation();
      const zoomed = zoomMapLibreByDelta(
        map,
        zoomDelta,
        Number(ev.clientX),
        Number(ev.clientY),
        onUserZoom
      );
      if (zoomed) onAfterZoom?.(null);
    }
  };
}
