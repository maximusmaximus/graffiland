import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import {
  computeRotatedBoxDimensions,
  extractSculptureRotation,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng,
  parcelLocalYawToWorldYawRad,
  tiltToRadians,
  yawToRadians
} from '../../../shared/sculpturePlacement.mjs';
import { buildVoxelGroup, disposeObject3D } from '../components/VoxelEngine3D.js';
import {
  enforceCrispTexturesAndShading,
  evictFarCustomModelBuffers,
  hasCachedCustomModelBuffer,
  isModelAbortError,
  loadCustomModelObject,
  prefetchCustomModelBuffer,
  registerKtx2Renderer
} from './customModelLoader.js';
import { MODEL_RENDER_CONTINUITY } from './modelRenderContinuity.js';
import { resolveTerrainGroundMeters } from './map3dProjection.js';
import { computeOverviewVisualScale } from './prismDepthFade.js';

/**
 * Neighborhood proximity & closest-3-lands gating for Desktop 3D Map model loading.
 * Only the 3 closest lands to the active viewport center (at neighborhood zoom >= 14.5)
 * mount full 3D models — rendering EVERY model inside those 3 lands with no per-land cap —
 * while lands #4+ stay lightweight glowing perimeters & pins until panned/clicked into focus.
 * When zoomed far out (< 14.5 / evict < 13.5), all heavy 3D models unmount cleanly.
 */
export const DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS = 350;
export const DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS = 460;
export const DESKTOP_MAP_MODEL_MIN_ZOOM = 14.5;
export const DESKTOP_MAP_MODEL_EVICT_ZOOM = 13.5;
export const DESKTOP_MAP_MAX_ACTIVE_LANDS = 3;
export const DESKTOP_MAP_LAND_HYSTERESIS_METERS = 18;
export const DESKTOP_MAP_IN_VIEW_MIN_ZOOM = 9.5;
export const DESKTOP_MAP_MAX_IN_VIEW_ACTIVE_LANDS = 12;
export const MAP_MIN_CLOSEST_RENDERED_MODELS = 5;
export const DESKTOP_MAP_VIEW_PADDING_PX = 40;
export const DESKTOP_MAP_PREFETCH_PADDING_PX = 240;
export const DESKTOP_MAP_PREFETCH_RADIUS_METERS = 650;
export const DESKTOP_MAP_PREFETCH_MAX_MODELS = 3;
export const DESKTOP_MAP_BUFFER_EVICT_RADIUS_METERS = 1800;
export const DESKTOP_MAP_BUFFER_EVICT_MOVE_METERS = 300;
export const DESKTOP_MAP_MAX_HYSTERESIS_EDGE_LANDS = 2;

/**
 * Browser-safe helper computing a padded geographic bounding box (`{ west, south, east, north }`)
 * around the active map center & zoom for fast viewport-first `GET /api/sculptures?bbox=...` paging.
 */
export function computeViewportBboxFromCenter({ lat, lng, zoom = 15, padFactor = 2.2 } = {}) {
  const cLat = Number(lat);
  const cLng = Number(lng);
  if (!Number.isFinite(cLat) || !Number.isFinite(cLng)) return null;
  const z = Number.isFinite(Number(zoom)) ? Math.max(1, Math.min(22, Number(zoom))) : 15;
  const pad = Math.max(1, Math.min(6, Number(padFactor) || 2.2));
  const halfLat = Math.max(0.008, Math.min(85, (180 / Math.pow(2, z)) * 1.4 * pad));
  const cosLat = Math.max(0.2, Math.abs(Math.cos((cLat * Math.PI) / 180)));
  const halfLng = Math.max(0.01, Math.min(179, (halfLat / cosLat) * 1.45));
  const south = Math.max(-85, Number((cLat - halfLat).toFixed(5)));
  const north = Math.min(85, Number((cLat + halfLat).toFixed(5)));
  let west = cLng - halfLng;
  let east = cLng + halfLng;
  if (halfLng >= 179) {
    west = -180;
    east = 180;
  } else {
    if (west < -180) west += 360;
    if (east > 180) east -= 360;
  }
  return {
    west: Number(west.toFixed(5)),
    south,
    east: Number(east.toFixed(5)),
    north
  };
}

function isPointInGeoBounds(lat, lng, south, north, west, east) {
  if (lat < south || lat > north) return false;
  if (west <= east) return lng >= west && lng <= east;
  // Antimeridian-crossing viewport
  return lng >= west || lng <= east;
}

/**
 * Classifies parcels into:
 * - `visibleParcelIds`: actually inside (or closely touching) the active screen viewport frustum.
 * - `prefetchParcelIds`: just outside the screen edge (warm byte-prefetch / micro-pan hysteresis band).
 *
 * Uses true 3D screen-space projection (`projectLngLat`) when available so pitched perspective
 * cameras NEVER load invisible parcels sitting off-screen behind or far beside the trapezoid
 * inside MapLibre's giant axis-aligned `getBounds()` rectangle. Falls back gracefully to
 * tight geographic bounds when `projectLngLat` is unavailable.
 */
export function collectVisibleAndPrefetchParcelIds({
  parcels = [],
  projectLngLat = null,
  bounds = null,
  viewportWidth = 0,
  viewportHeight = 0,
  viewPaddingPx = DESKTOP_MAP_VIEW_PADDING_PX,
  prefetchPaddingPx = DESKTOP_MAP_PREFETCH_PADDING_PX
} = {}) {
  const visibleParcelIds = [];
  const prefetchParcelIds = [];
  if (!Array.isArray(parcels) || parcels.length === 0) {
    return { visibleParcelIds, prefetchParcelIds };
  }

  const w = Number(viewportWidth);
  const h = Number(viewportHeight);
  const canProject = typeof projectLngLat === 'function' && Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0;
  const viewPad = Math.max(0, Number(viewPaddingPx) || 0);
  const prefPad = Math.max(viewPad, Number(prefetchPaddingPx) || viewPad);

  const south = Number(bounds?.south ?? bounds?.getSouth?.());
  const north = Number(bounds?.north ?? bounds?.getNorth?.());
  const west = Number(bounds?.west ?? bounds?.getWest?.());
  const east = Number(bounds?.east ?? bounds?.getEast?.());
  const hasBounds =
    Number.isFinite(south) &&
    Number.isFinite(north) &&
    Number.isFinite(west) &&
    Number.isFinite(east);

  if (canProject) {
    const coarseLatPad = hasBounds ? Math.max(0.002, (north - south) * 0.35) : 0;
    const coarseLngPad = hasBounds && west <= east ? Math.max(0.002, (east - west) * 0.35) : 0;
    const maxSanityX = Math.max(4000, w * 12);
    const maxSanityY = Math.max(4000, h * 12);

    for (const p of parcels) {
      const pid = String(p?.parcelId || '').trim().toUpperCase();
      if (!pid) continue;
      const center = resolveParcelCenterLatLng(p);
      if (!center) continue;

      // Fast O(1) coarse geographic reject before calling projection math on distant cities
      if (
        hasBounds &&
        west <= east &&
        !isPointInGeoBounds(
          center.lat,
          center.lng,
          south - coarseLatPad,
          north + coarseLatPad,
          west - coarseLngPad,
          east + coarseLngPad
        )
      ) {
        continue;
      }

      const sampleCoords = [[center.lng, center.lat]];
      const corners = Array.isArray(p?.volume?.corners) ? p.volume.corners : null;
      if (corners && corners.length >= 4) {
        for (let i = 0; i < Math.min(4, corners.length); i += 1) {
          const c = corners[i];
          if (Array.isArray(c) && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1]))) {
            sampleCoords.push([Number(c[0]), Number(c[1])]);
          }
        }
      }

      let inView = false;
      let inPrefetch = false;
      for (let i = 0; i < sampleCoords.length; i += 1) {
        const pt = projectLngLat(sampleCoords[i][0], sampleCoords[i][1]);
        if (!pt || pt.visible === false) continue;
        const px = Number(pt.x);
        const py = Number(pt.y);
        if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
        // Guard against behind-camera perspective blowup
        if (Math.abs(px) > maxSanityX || Math.abs(py) > maxSanityY) continue;
        if (Number.isFinite(Number(pt.z)) && Number(pt.z) > 1.0) continue;

        if (px >= -viewPad && px <= w + viewPad && py >= -viewPad && py <= h + viewPad) {
          inView = true;
          break;
        }
        if (px >= -prefPad && px <= w + prefPad && py >= -prefPad && py <= h + prefPad) {
          inPrefetch = true;
        }
      }

      if (inView) {
        visibleParcelIds.push(pid);
      } else if (inPrefetch) {
        prefetchParcelIds.push(pid);
      }
    }
    return { visibleParcelIds, prefetchParcelIds };
  }

  if (!hasBounds) {
    return { visibleParcelIds, prefetchParcelIds };
  }
  const latSpan = Math.max(0, north - south);
  const lngSpan = west <= east ? Math.max(0, east - west) : 360 - (west - east);
  const vLatPad = Math.max(0.00025, latSpan * 0.04);
  const vLngPad = Math.max(0.00025, lngSpan * 0.04);
  const pLatPad = Math.max(0.0012, latSpan * 0.22);
  const pLngPad = Math.max(0.0012, lngSpan * 0.22);

  for (const p of parcels) {
    const pid = String(p?.parcelId || '').trim().toUpperCase();
    if (!pid) continue;
    const center = resolveParcelCenterLatLng(p);
    if (!center) continue;
    if (
      isPointInGeoBounds(
        center.lat,
        center.lng,
        south - vLatPad,
        north + vLatPad,
        west - vLngPad,
        east + vLngPad
      )
    ) {
      visibleParcelIds.push(pid);
    } else if (
      isPointInGeoBounds(
        center.lat,
        center.lng,
        south - pLatPad,
        north + pLatPad,
        west - pLngPad,
        east + pLngPad
      )
    ) {
      prefetchParcelIds.push(pid);
    }
  }
  return { visibleParcelIds, prefetchParcelIds };
}

function resolveParcelCenterLatLng(parcel) {
  if (!parcel) return null;
  const volLat = Number(parcel?.volume?.centerLat);
  const volLng = Number(parcel?.volume?.centerLng);
  if (Number.isFinite(volLat) && Number.isFinite(volLng)) {
    return { lat: volLat, lng: volLng };
  }
  const cLat = Number(parcel?.centerLat);
  const cLng = Number(parcel?.centerLng);
  if (Number.isFinite(cLat) && Number.isFinite(cLng)) {
    return { lat: cLat, lng: cLng };
  }
  const b = parcel?.bounds;
  if (b && Number.isFinite(Number(b.south)) && Number.isFinite(Number(b.north))) {
    const lat = (Number(b.south) + Number(b.north)) * 0.5;
    const lng = (Number(b.west) + Number(b.east)) * 0.5;
    if (Number.isFinite(lat) && Number.isFinite(lng)) return { lat, lng };
  }
  return null;
}

/**
 * Pure selector picking at most `maxActiveLands` (default 3) closest lands around the active
 * desktop map viewport center at neighborhood zoom.
 *
 * Rules:
 * - When zoomed far out (`viewZoom < minZoom`, or `< evictZoom` if already active), returns empty
 *   so only lightweight glowing land outlines & pins render until zoomed in.
 * - Any explicitly selected land (or land owning `selectedSculptureId`) within neighborhood range
 *   receives Slot #1, followed by the closest remaining lands up to `maxActiveLands` (3).
 * - Uses small distance hysteresis for already-active lands so micro-pans never thrash GPU mounts.
 */
export function selectDesktopActive3DLands({
  parcels = [],
  sculptures = [],
  viewCenterLat,
  viewCenterLng,
  viewZoom,
  selectedParcelId = '',
  selectedSculptureId = '',
  currentActiveParcelIds = null,
  visibleParcelIds = null,
  prefetchParcelIds = null,
  maxActiveLands = DESKTOP_MAP_MAX_ACTIVE_LANDS,
  maxInViewActiveLands = DESKTOP_MAP_MAX_IN_VIEW_ACTIVE_LANDS,
  inViewModelMinZoom = DESKTOP_MAP_IN_VIEW_MIN_ZOOM,
  loadRadiusMeters = DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
  evictRadiusMeters = DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS,
  minZoom = DESKTOP_MAP_MODEL_MIN_ZOOM,
  evictZoom = DESKTOP_MAP_MODEL_EVICT_ZOOM,
  hysteresisMeters = DESKTOP_MAP_LAND_HYSTERESIS_METERS,
  alwaysIncludeClosestArtworkLand = true
} = {}) {
  const cap = Math.max(1, Math.floor(Number(maxActiveLands) || DESKTOP_MAP_MAX_ACTIVE_LANDS));
  const inViewCap = Math.max(
    cap,
    Math.floor(Number(maxInViewActiveLands) || DESKTOP_MAP_MAX_IN_VIEW_ACTIVE_LANDS)
  );
  const vLat = Number(viewCenterLat);
  const vLng = Number(viewCenterLng);
  const prevSet =
    currentActiveParcelIds instanceof Set
      ? currentActiveParcelIds
      : new Set(
          Array.isArray(currentActiveParcelIds)
            ? currentActiveParcelIds.map((id) => String(id || '').toUpperCase()).filter(Boolean)
            : []
        );
  const visibleSet =
    visibleParcelIds instanceof Set
      ? new Set(Array.from(visibleParcelIds, (id) => String(id || '').trim().toUpperCase()).filter(Boolean))
      : Array.isArray(visibleParcelIds)
        ? new Set(visibleParcelIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean))
        : null;
  const prefetchSet =
    prefetchParcelIds instanceof Set
      ? new Set(Array.from(prefetchParcelIds, (id) => String(id || '').trim().toUpperCase()).filter(Boolean))
      : Array.isArray(prefetchParcelIds)
        ? new Set(prefetchParcelIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean))
        : null;

  if (!Number.isFinite(vLat) || !Number.isFinite(vLng)) {
    return {
      activeParcelIds: new Set(),
      orderedParcelIds: [],
      closestArtworkParcelId: '',
      zoomedOut: true
    };
  }

  const selPidUpper = String(selectedParcelId || '').trim().toUpperCase();
  const selScId = String(selectedSculptureId || '').trim();
  let selectedSculpturePid = '';

  /** @type {Set<string>} */
  const parcelIdsWithArtwork = new Set();
  /** @type {Map<string, { parcelId: string, lat: number, lng: number }>} */
  const landCoordsById = new Map();
  for (const p of parcels || []) {
    const pid = String(p?.parcelId || '').trim().toUpperCase();
    if (!pid) continue;
    const coords = resolveParcelCenterLatLng(p);
    if (coords) {
      landCoordsById.set(pid, { parcelId: pid, lat: coords.lat, lng: coords.lng });
    }
    if (Array.isArray(p?.sculptures) && p.sculptures.some((s) => s && !s.hidden)) {
      parcelIdsWithArtwork.add(pid);
    }
  }

  for (const sc of sculptures || []) {
    if (!sc || sc.hidden) continue;
    const pid = String(sc.parcelId || '').trim().toUpperCase();
    if (selScId && String(sc.id) === selScId && pid) {
      selectedSculpturePid = pid;
    }
    if (pid && !sc.isPendingPreview) {
      parcelIdsWithArtwork.add(pid);
    }
    if (!pid || landCoordsById.has(pid)) continue;
    const sLat = Number(sc.lat);
    const sLng = Number(sc.lng);
    if (Number.isFinite(sLat) && Number.isFinite(sLng)) {
      landCoordsById.set(pid, { parcelId: pid, lat: sLat, lng: sLng });
    }
  }

  const priorityPid = selPidUpper || selectedSculpturePid;

  // Always identify the single closest land to the viewer that has artwork on it
  let closestArtworkEntry = null;
  for (const land of landCoordsById.values()) {
    if (!parcelIdsWithArtwork.has(land.parcelId)) continue;
    const dist = haversineMeters(vLat, vLng, land.lat, land.lng);
    if (!closestArtworkEntry || dist < closestArtworkEntry.distanceMeters) {
      closestArtworkEntry = { parcelId: land.parcelId, distanceMeters: dist };
    }
  }
  const closestArtworkParcelId = closestArtworkEntry?.parcelId || '';

  const z = Number(viewZoom);
  const hasZoom = Number.isFinite(z);
  const hadActive = prevSet.size > 0;
  const isZoomedOut = hasZoom && (hadActive ? z < evictZoom : z < minZoom);

  // When the caller supplies explicit live viewport-visible parcel IDs (MapView3D), STRICTLY
  // load only lands currently inside the viewport frustum (down to city/district zoom >= 9.5).
  // Already-mounted lands sitting just past the screen edge (`prefetchSet` within `evictRadiusMeters`)
  // stay warm via hysteresis (up to 2) so micro-pans across an edge never flicker or re-download,
  // while panning away to an empty region or zooming below `inViewModelMinZoom` evicts to 0!
  if (visibleSet !== null) {
    if (hasZoom && z < Number(inViewModelMinZoom)) {
      return {
        activeParcelIds: new Set(),
        orderedParcelIds: [],
        closestArtworkParcelId,
        zoomedOut: true
      };
    }

    const inViewCandidates = [];
    for (const pid of visibleSet) {
      const land = landCoordsById.get(pid);
      if (!land) continue;
      const dist = haversineMeters(vLat, vLng, land.lat, land.lng);
      const isCurrent = prevSet.has(pid);
      const isPriority = Boolean(priorityPid && pid === priorityPid);
      const hasArtwork = parcelIdsWithArtwork.has(pid);
      inViewCandidates.push({
        parcelId: pid,
        distanceMeters: dist,
        rankDistance: dist - (isCurrent ? hysteresisMeters : 0),
        isPriority,
        hasArtwork
      });
    }
    inViewCandidates.sort((a, b) => {
      if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
      if (a.hasArtwork !== b.hasArtwork) return a.hasArtwork ? -1 : 1;
      if (Math.abs(a.rankDistance - b.rankDistance) > 0.01) {
        return a.rankDistance - b.rankDistance;
      }
      return a.distanceMeters - b.distanceMeters;
    });
    const orderedInView = inViewCandidates.slice(0, inViewCap).map((c) => c.parcelId);
    const activeSet = new Set(orderedInView);

    // Keep up to 2 ALREADY-mounted edge neighbors inside the prefetch hysteresis band warm
    // so nudging the camera slightly across a land border never unmounts & re-parses the mesh.
    if (prefetchSet && prefetchSet.size > 0 && prevSet.size > 0 && activeSet.size < inViewCap) {
      const edgeKeep = [];
      for (const pid of prevSet) {
        if (activeSet.has(pid) || !prefetchSet.has(pid)) continue;
        const land = landCoordsById.get(pid);
        if (!land) continue;
        const dist = haversineMeters(vLat, vLng, land.lat, land.lng);
        if (dist <= evictRadiusMeters) {
          edgeKeep.push({ parcelId: pid, distanceMeters: dist });
        }
      }
      edgeKeep.sort((a, b) => a.distanceMeters - b.distanceMeters);
      const maxEdge = Math.min(DESKTOP_MAP_MAX_HYSTERESIS_EDGE_LANDS, inViewCap - activeSet.size);
      for (let i = 0; i < Math.min(maxEdge, edgeKeep.length); i += 1) {
        activeSet.add(edgeKeep[i].parcelId);
        orderedInView.push(edgeKeep[i].parcelId);
      }
    }

    return {
      activeParcelIds: activeSet,
      orderedParcelIds: orderedInView,
      closestArtworkParcelId,
      zoomedOut: false
    };
  }

  if (isZoomedOut) {
    if (alwaysIncludeClosestArtworkLand && closestArtworkParcelId) {
      return {
        activeParcelIds: new Set([closestArtworkParcelId]),
        orderedParcelIds: [closestArtworkParcelId],
        closestArtworkParcelId,
        zoomedOut: true
      };
    }
    return {
      activeParcelIds: new Set(),
      orderedParcelIds: [],
      closestArtworkParcelId,
      zoomedOut: true
    };
  }

  const candidates = [];

  for (const land of landCoordsById.values()) {
    const dist = haversineMeters(vLat, vLng, land.lat, land.lng);
    const isCurrent = prevSet.has(land.parcelId);
    const isPriority = Boolean(priorityPid && land.parcelId === priorityPid);
    const maxRadius = isCurrent || isPriority ? evictRadiusMeters : loadRadiusMeters;
    if (dist > maxRadius) continue;

    candidates.push({
      parcelId: land.parcelId,
      distanceMeters: dist,
      rankDistance: dist - (isCurrent ? hysteresisMeters : 0),
      isPriority
    });
  }

  candidates.sort((a, b) => {
    if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
    if (Math.abs(a.rankDistance - b.rankDistance) > 0.01) {
      return a.rankDistance - b.rankDistance;
    }
    return a.distanceMeters - b.distanceMeters;
  });

  const orderedParcelIds = candidates.slice(0, cap).map((c) => c.parcelId);
  if (
    alwaysIncludeClosestArtworkLand &&
    closestArtworkParcelId &&
    orderedParcelIds.length === 0
  ) {
    orderedParcelIds.push(closestArtworkParcelId);
  }
  return {
    activeParcelIds: new Set(orderedParcelIds),
    orderedParcelIds,
    closestArtworkParcelId,
    zoomedOut: false
  };
}

/**
 * Pure selector guaranteeing at least the closest `minModels` (default 5) visible 3D sculptures
 * around the active map viewport center are always eligible for rendering, even when spread
 * across 5 separate nearby lands or while zoomed over a busy plaza.
 */
export function selectClosestRenderedSculptures({
  sculptures = [],
  parcels = [],
  viewCenterLat,
  viewCenterLng,
  selectedParcelId = '',
  selectedSculptureId = '',
  visibleParcelIds = null,
  maxDistanceMeters = Number.POSITIVE_INFINITY,
  minModels = MAP_MIN_CLOSEST_RENDERED_MODELS
} = {}) {
  const cap = Math.max(0, Math.floor(Number(minModels) || 0));
  const vLat = Number(viewCenterLat);
  const vLng = Number(viewCenterLng);
  if (cap <= 0 || !Number.isFinite(vLat) || !Number.isFinite(vLng)) {
    return {
      closestSculptureIds: new Set(),
      closestParcelIds: new Set(),
      orderedSculptureIds: [],
      orderedParcelIds: []
    };
  }

  const visibleSet =
    visibleParcelIds instanceof Set
      ? new Set(Array.from(visibleParcelIds, (id) => String(id || '').trim().toUpperCase()).filter(Boolean))
      : Array.isArray(visibleParcelIds)
        ? new Set(visibleParcelIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean))
        : null;
  const maxDist = Number(maxDistanceMeters);
  const hasMaxDist = Number.isFinite(maxDist) && maxDist > 0;

  const parcelCoordsById = new Map();
  for (const p of parcels || []) {
    const pid = String(p?.parcelId || '').trim().toUpperCase();
    if (!pid) continue;
    const coords = resolveParcelCenterLatLng(p);
    if (coords) parcelCoordsById.set(pid, coords);
  }

  const selPidUpper = String(selectedParcelId || '').trim().toUpperCase();
  const selScId = String(selectedSculptureId || '').trim();
  const candidates = [];

  for (const sc of sculptures || []) {
    if (!sc || sc.hidden || !sc.id || sc.isPendingPreview) continue;
    const scId = String(sc.id);
    const pid = String(sc.parcelId || '').trim().toUpperCase();
    const isSelected = Boolean(selScId && scId === selScId);
    // When explicit screen-visible parcels are provided, never pull invisible off-screen lands!
    if (visibleSet !== null && pid && !visibleSet.has(pid)) {
      continue;
    }
    const rawLat = Number(sc.lat);
    const rawLng = Number(sc.lng);
    const fallback = pid ? parcelCoordsById.get(pid) : null;
    const lat = Number.isFinite(rawLat) ? rawLat : fallback?.lat;
    const lng = Number.isFinite(rawLng) ? rawLng : fallback?.lng;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    const dist = haversineMeters(vLat, vLng, lat, lng);
    if (hasMaxDist && !isSelected && dist > maxDist) continue;
    if (visibleSet !== null && !pid && !isSelected && dist > DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS) {
      continue;
    }

    candidates.push({
      scId,
      parcelId: pid,
      distanceMeters: dist,
      isSelected,
      isOnSelectedParcel: Boolean(selPidUpper && pid && pid === selPidUpper)
    });
  }

  candidates.sort((a, b) => {
    if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
    if (a.isOnSelectedParcel !== b.isOnSelectedParcel) return a.isOnSelectedParcel ? -1 : 1;
    if (Math.abs(a.distanceMeters - b.distanceMeters) > 0.01) {
      return a.distanceMeters - b.distanceMeters;
    }
    return a.scId.localeCompare(b.scId);
  });

  const picked = candidates.slice(0, cap);
  const closestSculptureIds = new Set();
  const closestParcelIds = new Set();
  const orderedSculptureIds = [];
  const orderedParcelIds = [];

  for (const item of picked) {
    closestSculptureIds.add(item.scId);
    orderedSculptureIds.push(item.scId);
    if (item.parcelId && !closestParcelIds.has(item.parcelId)) {
      closestParcelIds.add(item.parcelId);
      orderedParcelIds.push(item.parcelId);
    }
  }

  return {
    closestSculptureIds,
    closestParcelIds,
    orderedSculptureIds,
    orderedParcelIds
  };
}

/**
 * Pure predicate determining whether a sculpture's 3D model should be loaded/kept mounted
 * in the Desktop 3D Map Three.js layer given the current map focus center and zoom.
 * @param {{
 *   scLat?: number,
 *   scLng?: number,
 *   viewCenterLat?: number,
 *   viewCenterLng?: number,
 *   viewZoom?: number,
 *   isSelected?: boolean,
 *   isPendingPreview?: boolean,
 *   currentlyLoaded?: boolean,
 *   loadRadiusMeters?: number,
 *   evictRadiusMeters?: number,
 *   minZoom?: number,
 *   evictZoom?: number
 * }} params
 * @returns {boolean}
 */
export function shouldLoadDesktopMapModel({
  scLat,
  scLng,
  viewCenterLat,
  viewCenterLng,
  viewZoom,
  isSelected = false,
  isPendingPreview = false,
  currentlyLoaded = false,
  loadRadiusMeters = DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
  evictRadiusMeters = DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS,
  minZoom = DESKTOP_MAP_MODEL_MIN_ZOOM,
  evictZoom = DESKTOP_MAP_MODEL_EVICT_ZOOM
} = {}) {
  const lat = Number(scLat);
  const lng = Number(scLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (isSelected || isPendingPreview) return true;

  const vLat = Number(viewCenterLat);
  const vLng = Number(viewCenterLng);
  if (!Number.isFinite(vLat) || !Number.isFinite(vLng)) return false;

  const z = Number(viewZoom);
  const hasZoom = Number.isFinite(z);
  const dist = haversineMeters(vLat, vLng, lat, lng);

  if (currentlyLoaded) {
    if (hasZoom && z < evictZoom) return false;
    return dist <= evictRadiusMeters;
  }

  if (hasZoom && z < minZoom) return false;
  return dist <= loadRadiusMeters;
}

const ROTATION_X_90 = new THREE.Matrix4().makeRotationAxis(
  new THREE.Vector3(1, 0, 0),
  Math.PI / 2
);

function readVec3(vec, fallback = { x: 0, y: 0, z: 0 }) {
  return {
    x: Number.isFinite(Number(vec?.x)) ? Number(vec.x) : fallback.x,
    y: Number.isFinite(Number(vec?.y)) ? Number(vec.y) : fallback.y,
    z: Number.isFinite(Number(vec?.z)) ? Number(vec.z) : fallback.z
  };
}

/**
 * Computes exact geographic anchor, altitude, uniform scale, and local grounding offset
 * so both voxel sculptures and custom 3D models (`.glb`, `.gltf`, `.obj`, `.stl`, `.ply`)
 * render at their true 1:1 physical scale (multiplied only by explicit user scale) with
 * zero automatic upscaling or downscaling to fit a land volume.
 */
export function computeSculptureMapTransform(sc, parcelVolume = null, modelBounds = null) {
  const hasVol = Boolean(
    parcelVolume &&
      Number.isFinite(Number(parcelVolume.widthMeters)) &&
      Number.isFinite(Number(parcelVolume.depthMeters)) &&
      Number.isFinite(Number(parcelVolume.heightMeters)) &&
      Number(parcelVolume.widthMeters) > 0 &&
      Number(parcelVolume.depthMeters) > 0 &&
      Number(parcelVolume.heightMeters) > 0
  );

  const rawLat = Number(sc?.lat);
  const rawLng = Number(sc?.lng);
  const lat = Number.isFinite(rawLat)
    ? rawLat
    : hasVol && Number.isFinite(Number(parcelVolume.centerLat))
    ? Number(parcelVolume.centerLat)
    : null;
  const lng = Number.isFinite(rawLng)
    ? rawLng
    : hasVol && Number.isFinite(Number(parcelVolume.centerLng))
    ? Number(parcelVolume.centerLng)
    : null;

  if (lat === null || lng === null) return null;

  let min = { x: -0.5, y: 0, z: -0.5 };
  let max = { x: 0.5, y: 1.4, z: 0.5 };
  let size = { x: 1, y: 1.4, z: 1 };
  let center = { x: 0, y: 0.7, z: 0 };

  if (modelBounds) {
    if (typeof modelBounds.getSize === 'function' && typeof modelBounds.getCenter === 'function') {
      const sVec = new THREE.Vector3();
      const cVec = new THREE.Vector3();
      modelBounds.getSize(sVec);
      modelBounds.getCenter(cVec);
      min = readVec3(modelBounds.min, min);
      max = readVec3(modelBounds.max, max);
      size = readVec3(sVec, size);
      center = readVec3(cVec, center);
    } else {
      min = readVec3(modelBounds.min, min);
      max = readVec3(modelBounds.max, max);
      size = modelBounds.size
        ? readVec3(modelBounds.size, size)
        : {
            x: Math.max(0.05, max.x - min.x),
            y: Math.max(0.05, max.y - min.y),
            z: Math.max(0.05, max.z - min.z)
          };
      center = modelBounds.center
        ? readVec3(modelBounds.center, center)
        : {
            x: (min.x + max.x) / 2,
            y: (min.y + max.y) / 2,
            z: (min.z + max.z) / 2
          };
    }
  }

  const safeSizeX = Math.max(0.01, size.x);
  const safeSizeY = Math.max(0.01, size.y);
  const safeSizeZ = Math.max(0.01, size.z);

  const off = sc?.anchorOffset || {};
  const anchorDx = Number.isFinite(Number(off.dx)) ? Number(off.dx) : 0;
  const anchorDy = Number.isFinite(Number(off.dy)) ? Math.max(0, Number(off.dy)) : 0;
  const anchorDz = Number.isFinite(Number(off.dz)) ? Number(off.dz) : 0;
  const rot = extractSculptureRotation(sc);
  const yawRad = yawToRadians(off.yaw || 0);
  const pitchRad = tiltToRadians(rot.pitch);
  const rollRad = tiltToRadians(rot.roll);
  const userScale = extractSculptureScale(sc);

  const baseAlt = hasVol ? Math.max(0, Number(parcelVolume.baseAltitudeM || 0)) : 0;

  // Never autoscale objects placed into lands: strictly preserve native 1:1 size × explicit userScale
  const scale = Math.max(0.001, Number(userScale.toFixed(5)));
  const yawLocalUnit = computeRotatedBoxDimensions({
    width: safeSizeX,
    height: safeSizeY,
    depth: safeSizeZ,
    yaw: 0,
    pitch: rot.pitch,
    roll: rot.roll,
    scale: 1
  });
  const renderedH = yawLocalUnit.effH * scale;
  let altitudeMeters = baseAlt + anchorDy;

  if (hasVol) {
    const volH = Number(parcelVolume.heightMeters);
    const isObjectFittedParcel =
      Math.abs(userScale - 1) <= 1e-4 &&
      anchorDy === 0 &&
      volH > renderedH &&
      volH <= renderedH * 1.45;
    if (isObjectFittedParcel) {
      altitudeMeters = baseAlt + Math.max(0, (volH - renderedH) / 2);
    } else {
      altitudeMeters = baseAlt + anchorDy;
    }
  }

  const parcelRotationDeg = hasVol ? Number(parcelVolume.rotationDeg || 0) : 0;
  const worldYawRad = parcelLocalYawToWorldYawRad(off.yaw || 0, parcelRotationDeg);
  const worldPos = parcelLocalOffsetToWorldLatLng(lat, lng, anchorDx, anchorDz, parcelRotationDeg);

  return {
    lat,
    lng,
    worldLat: worldPos.lat,
    worldLng: worldPos.lng,
    altitudeMeters: Number(altitudeMeters.toFixed(4)),
    scale,
    anchorDx,
    anchorDz,
    worldDx: worldPos.worldDx,
    worldDz: worldPos.worldDz,
    yawRad,
    worldYawRad,
    pitchRad,
    rollRad,
    parcelRotationDeg,
    centerOffset: {
      x: -center.x,
      y: -min.y,
      z: -center.z
    },
    centroidOffset: {
      x: -center.x,
      y: -center.y,
      z: -center.z
    },
    rotatedLiftY: Number((yawLocalUnit.effH / 2).toFixed(5)),
    renderedSize: {
      x: Number((yawLocalUnit.effW * scale).toFixed(4)),
      y: Number((yawLocalUnit.effH * scale).toFixed(4)),
      z: Number((yawLocalUnit.effD * scale).toFixed(4))
    }
  };
}

function buildSculptureSignature(sc, parcelVolume) {
  const cm = sc?.customModel || {};
  const off = sc?.anchorOffset || {};
  const rot = extractSculptureRotation(sc);
  const voxels = Array.isArray(sc?.voxels) ? sc.voxels : [];
  const firstV = voxels[0];
  const lastV = voxels[voxels.length - 1];
  const voxelSig =
    voxels.length > 0
      ? `${voxels.length}:${firstV?.x ?? 0},${firstV?.y ?? 0},${firstV?.color ?? ''}:${lastV?.x ?? 0},${lastV?.y ?? 0},${lastV?.color ?? ''}`
      : '0';
  const volSig = parcelVolume
    ? `${parcelVolume.widthMeters}:${parcelVolume.depthMeters}:${parcelVolume.heightMeters}:${parcelVolume.baseAltitudeM || 0}:${parcelVolume.rotationDeg || 0}`
    : 'none';
  return [
    sc?.id || '',
    sc?.isPendingPreview ? 'preview' : 'live',
    sc?.currentRev || 1,
    sc?.modelType || 'voxel',
    cm.format || '',
    cm.downloadUrl || cm.proxyUrl || sc?.modelGlbUrl || '',
    cm.inlineBase64 ? `b64:${cm.inlineBase64.length}` : '',
    cm.inlineText ? `txt:${cm.inlineText.length}` : '',
    cm.ipfsCid || '',
    extractSculptureScale(sc),
    cm.rotationY ?? 0,
    sc?.lat ?? '',
    sc?.lng ?? '',
    off.dx ?? 0,
    off.dy ?? 0,
    off.dz ?? 0,
    off.yaw ?? 0,
    rot.pitch,
    rot.roll,
    voxelSig,
    volSig
  ].join('|');
}

function extractMapMatrixArray(options) {
  if (!options) return null;
  if (options.defaultProjectionData?.mainMatrix) {
    return options.defaultProjectionData.mainMatrix;
  }
  if (options.modelViewProjectionMatrix) {
    return options.modelViewProjectionMatrix;
  }
  if (ArrayLikeMatrix(options)) {
    return options;
  }
  return null;
}

function ArrayLikeMatrix(val) {
  return (
    val &&
    typeof val.length === 'number' &&
    val.length === 16 &&
    Number.isFinite(Number(val[0]))
  );
}

/**
 * Shared MapLibre GL 3D Custom Layer powered by Three.js.
 * Renders real, full-resolution, un-pixelated 3D models (`.glb`/`.gltf`/`.obj`/`.stl`/`.ply`
 * and crisp PBR voxel sculptures) directly inside MapLibre maps & isometric previews using
 * the exact same model pipeline as SculptureViewer3D and live Mobile AR.
 */
export function createSculptureThreeLayer({
  id = 'sculptures-three-3d',
  maplibregl,
  resolveUrlFn = (u) => u,
  onStatsChange = null,
  onActiveLandsChange = null,
  maxConcurrentLoads = 3,
  maxAnisotropyCap = 32,
  clearDepthBeforeRender = true,
  overviewVisualBoost = false,
  proximityGating = false,
  minClosestModels = 0,
  maxActiveLands = DESKTOP_MAP_MAX_ACTIVE_LANDS,
  maxInViewActiveLands = DESKTOP_MAP_MAX_IN_VIEW_ACTIVE_LANDS,
  inViewModelMinZoom = DESKTOP_MAP_IN_VIEW_MIN_ZOOM,
  loadRadiusMeters = DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
  evictRadiusMeters = DESKTOP_MAP_MODEL_EVICT_RADIUS_METERS,
  minZoom = DESKTOP_MAP_MODEL_MIN_ZOOM,
  evictZoom = DESKTOP_MAP_MODEL_EVICT_ZOOM,
  prefetchMaxModels = DESKTOP_MAP_PREFETCH_MAX_MODELS,
  prefetchRadiusMeters = DESKTOP_MAP_PREFETCH_RADIUS_METERS,
  bufferEvictRadiusMeters = DESKTOP_MAP_BUFFER_EVICT_RADIUS_METERS
} = {}) {
  let mapInstance = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let envRT = null;
  let pmremGenerator = null;
  let envAttempted = false;
  let maxAnisotropy = Math.min(maxAnisotropyCap, 16);
  let disposed = false;
  let paused = false;
  let inFlightLoads = 0;
  let currentViewport = null;
  let visibleParcelIdsSig = '';
  let prefetchParcelIdsSig = '';
  let lastBufferEvictCoords = null;
  let activeParcelIds = new Set();
  let activeOrderedParcelIds = [];
  let activeVisibleParcelSet = null;
  let closestRenderedSculptureIds = new Set();
  let lastActiveLandsSig = '';
  let evictedCount = 0;
  let abortedCount = 0;
  let prefetchTimer = null;
  let prefetchController = null;
  let prefetchActive = false;
  const loadQueue = [];
  const retryTimers = new Set();
  const loadConcurrency = Math.max(1, Math.floor(Number(maxConcurrentLoads) || 3));
  const maxPrefetch = Math.max(0, Math.floor(Number(prefetchMaxModels) || 0));

  function cancelIdlePrefetch() {
    if (prefetchTimer !== null) {
      clearTimeout(prefetchTimer);
      prefetchTimer = null;
    }
    if (prefetchController) {
      try {
        prefetchController.abort();
      } catch {
        // ignore abort error
      }
      prefetchController = null;
    }
    prefetchActive = false;
  }

  function scheduleIdlePrefetch() {
    if (disposed || paused || !proximityGating || maxPrefetch <= 0) return;
    if (inFlightLoads > 0 || loadQueue.length > 0 || prefetchActive || prefetchTimer !== null) {
      return;
    }
    const vp = currentViewport;
    const prefList = Array.isArray(vp?.prefetchParcelIds) ? vp.prefetchParcelIds : [];
    if (prefList.length === 0 || !Number.isFinite(Number(vp?.lat)) || !Number.isFinite(Number(vp?.lng))) {
      return;
    }
    if (Number.isFinite(Number(vp?.zoom)) && Number(vp.zoom) < Number(inViewModelMinZoom)) {
      return;
    }
    const prefSet = new Set(prefList);
    const vLat = Number(vp.lat);
    const vLng = Number(vp.lng);
    const maxPrefDist = Math.max(100, Number(prefetchRadiusMeters) || DESKTOP_MAP_PREFETCH_RADIUS_METERS);
    const candidates = [];
    for (const sc of pendingInput.sculptures || []) {
      if (!sc || sc.hidden || !sc.id || sc.isPendingPreview) continue;
      const isCustom3d = Boolean(
        (sc.modelType === 'custom-3d' || sc.customModel?.format) && sc.customModel?.format
      );
      if (!isCustom3d) continue;
      const cm = sc.customModel || {};
      if (cm.inlineBase64 || cm.inlineText) continue;
      const pid = String(sc.parcelId || '').trim().toUpperCase();
      if (!pid || !prefSet.has(pid) || activeParcelIds.has(pid)) continue;
      const sLat = Number(sc.lat);
      const sLng = Number(sc.lng);
      if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) continue;
      const dist = haversineMeters(vLat, vLng, sLat, sLng);
      if (dist > maxPrefDist) continue;
      if (hasCachedCustomModelBuffer(sc, resolveUrlFn)) continue;
      candidates.push({ sc, dist });
    }
    if (candidates.length === 0) return;
    candidates.sort((a, b) => a.dist - b.dist);
    const batch = candidates.slice(0, maxPrefetch).map((c) => c.sc);

    prefetchTimer = setTimeout(async () => {
      prefetchTimer = null;
      if (disposed || paused || inFlightLoads > 0 || loadQueue.length > 0) return;
      const ctrl = new AbortController();
      prefetchController = ctrl;
      prefetchActive = true;
      try {
        for (const sc of batch) {
          if (disposed || paused || ctrl.signal.aborted || inFlightLoads > 0 || loadQueue.length > 0) {
            break;
          }
          await prefetchCustomModelBuffer(sc, resolveUrlFn, { signal: ctrl.signal });
        }
      } finally {
        if (prefetchController === ctrl) {
          prefetchController = null;
        }
        prefetchActive = false;
      }
    }, 240);
  }

  function sortLoadQueueByPriority() {
    if (loadQueue.length <= 1) return;
    loadQueue.sort((a, b) => {
      const aTier = Number(a?.priorityTier ?? 3);
      const bTier = Number(b?.priorityTier ?? 3);
      if (aTier !== bTier) return aTier - bTier;
      const aDist = Number.isFinite(a?.distanceMeters) ? a.distanceMeters : Number.POSITIVE_INFINITY;
      const bDist = Number.isFinite(b?.distanceMeters) ? b.distanceMeters : Number.POSITIVE_INFINITY;
      if (Math.abs(aDist - bDist) > 0.01) return aDist - bDist;
      return (a?.seq || 0) - (b?.seq || 0);
    });
  }

  let loadSeq = 0;

  function drainLoadQueue() {
    if (loadQueue.length > 0 && (prefetchActive || prefetchTimer !== null)) {
      cancelIdlePrefetch();
    }
    sortLoadQueueByPriority();
    let startedAny = false;
    while (!disposed && inFlightLoads < loadConcurrency && loadQueue.length > 0) {
      const task = loadQueue.shift();
      if (!task || task.entry.cancelled) continue;
      inFlightLoads += 1;
      startedAny = true;
      const controller = new AbortController();
      task.entry.abortController = controller;
      loadCustomModelObject(task.sc, resolveUrlFn, {
        maxAnisotropy,
        applyCustomScale: false,
        signal: controller.signal
      })
        .then((loaded) => {
          if (!loaded || disposed || task.entry.cancelled || controller.signal.aborted) {
            if (loaded?.object3d) disposeObject3D(loaded.object3d);
            return;
          }
          enforceCrispTexturesAndShading(loaded.object3d, maxAnisotropy);
          mountModelIntoEntry(task.entry, loaded.object3d, loaded.bounds, task.sc, task.parcelVolume);
        })
        .catch((err) => {
          if (disposed || task.entry.cancelled || controller.signal.aborted || isModelAbortError(err)) {
            return;
          }
          // Retry once on transient network/cache failure so direct land previews never stay blank
          const attempt = Number(task.attempt || 0);
          if (attempt < 1) {
            const timer = setTimeout(() => {
              retryTimers.delete(timer);
              if (disposed || task.entry.cancelled) return;
              loadQueue.push({ ...task, attempt: attempt + 1 });
              drainLoadQueue();
            }, 1200);
            retryTimers.add(timer);
          }
        })
        .finally(() => {
          if (task.entry.abortController === controller) {
            task.entry.abortController = null;
          }
          inFlightLoads = Math.max(0, inFlightLoads - 1);
          drainLoadQueue();
          if (!disposed) emitStats();
          if (!disposed && inFlightLoads === 0 && loadQueue.length === 0) {
            scheduleIdlePrefetch();
          }
        });
    }
    if (startedAny && !disposed) {
      emitStats();
    } else if (!disposed && inFlightLoads === 0 && loadQueue.length === 0) {
      scheduleIdlePrefetch();
    }
  }

  function ensureStudioEnvironment(gl) {
    if (envAttempted || disposed || !renderer || !scene || !gl) return;
    envAttempted = true;
    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return;
    // Save WebGL state before PMREM runs offscreen passes so MapLibre's cached GL state stays intact
    const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevViewport = gl.getParameter(gl.VIEWPORT);
    const prevProgram = gl.getParameter(gl.CURRENT_PROGRAM);
    const prevActiveTex = gl.getParameter(gl.ACTIVE_TEXTURE);
    const prevVao =
      typeof gl.VERTEX_ARRAY_BINDING === 'number'
        ? gl.getParameter(gl.VERTEX_ARRAY_BINDING)
        : null;
    try {
      // Reset Three's GL state cache BEFORE PMREM offscreen passes so MapLibre's blend/scissor/VAO state never corrupts IBL generation
      renderer.resetState();
      pmremGenerator = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      envRT = pmremGenerator.fromScene(roomEnv, 0.04);
      roomEnv.dispose();
      scene.environment = envRT.texture;
    } catch {
      // Multi-directional studio lights remain active if PMREM / half-float RT is unavailable on mobile GPU
      if (envRT) {
        try {
          envRT.dispose();
        } catch {
          // ignore
        }
        envRT = null;
      }
      if (pmremGenerator) {
        try {
          pmremGenerator.dispose();
        } catch {
          // ignore
        }
        pmremGenerator = null;
      }
    } finally {
      try {
        renderer.setRenderTarget(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
        if (prevViewport && prevViewport.length === 4) {
          gl.viewport(prevViewport[0], prevViewport[1], prevViewport[2], prevViewport[3]);
        }
        if (typeof gl.bindVertexArray === 'function') {
          gl.bindVertexArray(prevVao || null);
        }
        if (prevProgram !== undefined) {
          gl.useProgram(prevProgram);
        }
        if (typeof prevActiveTex === 'number') {
          gl.activeTexture(prevActiveTex);
        }
        renderer.resetState();
      } catch {
        // ignore GL restore failure during context teardown
      }
    }
  }

  /** @type {Map<string, any>} */
  const entries = new Map();
  let pendingInput = { sculptures: [], parcels: [], selectedSculptureId: '', selectedParcelId: '' };
  let selectedId = '';
  let selectedParcelIdUpper = '';
  let globalOpacity = 1;
  /** @type {Set<string>} */
  let litOpacityParcelIds = new Set();
  let distanceFadeActive = false;
  /** @type {Map<string, number>} */
  let distanceFadeByParcel = new Map();
  /** @type {Map<string, number>} */
  let distanceFadeBySculpture = new Map();

  function resolveEntryDistanceAlpha(entry) {
    if (!distanceFadeActive || !entry) return 1;
    if (entry.id === selectedId || entry.isPendingPreview) return 1;
    const isProtectedClosest = closestRenderedSculptureIds.has(entry.id);
    if (distanceFadeBySculpture.has(entry.id)) {
      const a = Math.max(0, Math.min(1, Number(distanceFadeBySculpture.get(entry.id)) || 0));
      return isProtectedClosest ? Math.max(0.95, a) : a;
    }
    if (entry.parcelId && distanceFadeByParcel.has(entry.parcelId)) {
      const a = Math.max(0, Math.min(1, Number(distanceFadeByParcel.get(entry.parcelId)) || 0));
      return isProtectedClosest ? Math.max(0.95, a) : a;
    }
    return 1;
  }

  function applyGlobalOpacityToRoot(rootObj, alpha) {
    if (!rootObj) return;
    const clamped = Math.max(0.02, Math.min(1, Number(alpha) || 1));
    const isDimmed = clamped < 0.999;
    rootObj.traverse((node) => {
      if (!node?.material) return;
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const mat of mats) {
        if (!mat || typeof mat !== 'object') continue;
        if (!mat.userData) mat.userData = {};
        if (mat.userData.__glOrigOpacity === undefined) {
          mat.userData.__glOrigOpacity = Number.isFinite(Number(mat.opacity)) ? Number(mat.opacity) : 1;
          mat.userData.__glOrigTransparent = Boolean(mat.transparent);
          mat.userData.__glOrigDepthWrite = mat.depthWrite !== false;
        }
        const origOpacity = mat.userData.__glOrigOpacity;
        mat.opacity = Number((origOpacity * clamped).toFixed(4));
        mat.transparent = isDimmed ? true : mat.userData.__glOrigTransparent;
        if (mat.depthWrite !== undefined) {
          mat.depthWrite = isDimmed ? false : mat.userData.__glOrigDepthWrite;
        }
        mat.needsUpdate = true;
      }
    });
  }

  const mapMatrix = new THREE.Matrix4();
  const modelMatrix = new THREE.Matrix4();
  const scaleVec = new THREE.Vector3();

  function emitStats() {
    if (typeof onStatsChange !== 'function') return;
    let loadedCount = 0;
    let customModelCount = 0;
    let voxelModelCount = 0;
    for (const entry of entries.values()) {
      if (entry.loaded) {
        loadedCount += 1;
        if (entry.kind === 'custom-3d') customModelCount += 1;
        else voxelModelCount += 1;
      }
    }
    let queuedActiveCount = 0;
    for (let i = 0; i < loadQueue.length; i += 1) {
      if (loadQueue[i] && !loadQueue[i].entry?.cancelled) {
        queuedActiveCount += 1;
      }
    }
    const loadingCount = disposed ? 0 : Math.max(0, inFlightLoads + queuedActiveCount);
    onStatsChange({
      total: entries.size,
      loadedCount,
      loadingCount,
      isLoading: loadingCount > 0,
      customModelCount,
      voxelModelCount
    });
  }

  function removeEntry(scId) {
    const existing = entries.get(scId);
    if (!existing) return;
    existing.cancelled = true;
    if (existing.abortController) {
      try {
        existing.abortController.abort();
        abortedCount += 1;
      } catch {
        // ignore abort error
      }
      existing.abortController = null;
    }
    // Cancel any unstarted queued download for this sculpture immediately on eviction/pan
    for (let i = loadQueue.length - 1; i >= 0; i -= 1) {
      if (loadQueue[i]?.entry === existing || loadQueue[i]?.entry?.id === scId) {
        loadQueue.splice(i, 1);
      }
    }
    if (existing.container && scene) {
      scene.remove(existing.container);
    }
    if (existing.container) {
      disposeObject3D(existing.container);
      evictedCount += 1;
    }
    entries.delete(scId);
  }

  function createGroundContactShadow(widthM, depthM) {
    const w = Math.max(0.5, Number(widthM) || 1);
    const d = Math.max(0.5, Number(depthM) || 1);
    const geo = new THREE.CircleGeometry(0.5, 32);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x050814,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const disc = new THREE.Mesh(geo, mat);
    disc.rotation.x = -Math.PI / 2;
    disc.scale.set(w * 1.12, d * 1.12, 1);
    disc.position.y = 0.015;
    return disc;
  }

  function createSelectionFrame(widthM, depthM) {
    const w = Math.max(0.6, Number(widthM) || 1);
    const d = Math.max(0.6, Number(depthM) || 1);
    const pad = Math.min(0.65, Math.max(0.08, Math.min(w, d) * 0.04));
    const border = Math.min(0.75, Math.max(0.08, Math.min(w, d) * 0.045));
    const hwIn = w / 2 + pad;
    const hdIn = d / 2 + pad;
    const hwOut = hwIn + border;
    const hdOut = hdIn + border;

    const shape = new THREE.Shape();
    shape.moveTo(-hwOut, -hdOut);
    shape.lineTo(hwOut, -hdOut);
    shape.lineTo(hwOut, hdOut);
    shape.lineTo(-hwOut, hdOut);
    shape.closePath();

    const hole = new THREE.Path();
    hole.moveTo(-hwIn, -hdIn);
    hole.lineTo(-hwIn, hdIn);
    hole.lineTo(hwIn, hdIn);
    hole.lineTo(hwIn, -hdIn);
    hole.closePath();
    shape.holes.push(hole);

    const geo = new THREE.ShapeGeometry(shape);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const frame = new THREE.Mesh(geo, mat);
    frame.rotation.x = -Math.PI / 2;
    frame.position.y = 0.04;
    return frame;
  }

  function mountModelIntoEntry(entry, object3d, bounds, sc, parcelVolume) {
    if (disposed || entry.cancelled || !scene) {
      disposeObject3D(object3d);
      return;
    }
    const transform = computeSculptureMapTransform(sc, parcelVolume, bounds);
    if (!transform) {
      disposeObject3D(object3d);
      return;
    }

    const container = new THREE.Group();
    const pivot = new THREE.Group();

    // Mounted land sculptures are already proximity/land-gated; disable per-mesh frustum culling
    // so Mercator-scale projection precision quirks can never falsely drop a visible model.
    object3d.traverse?.((node) => {
      if (node?.isMesh || node?.isPoints || node?.isLine) {
        node.frustumCulled = false;
      }
    });

    if (transform.pitchRad !== 0 || transform.rollRad !== 0) {
      const rotator = new THREE.Group();
      rotator.rotation.order = 'YXZ';
      object3d.position.set(
        transform.centroidOffset.x,
        transform.centroidOffset.y,
        transform.centroidOffset.z
      );
      rotator.add(object3d);
      rotator.rotation.set(transform.pitchRad, transform.worldYawRad, transform.rollRad);
      rotator.position.set(0, transform.rotatedLiftY, 0);
      pivot.add(rotator);
    } else {
      object3d.position.set(
        transform.centerOffset.x,
        transform.centerOffset.y,
        transform.centerOffset.z
      );
      pivot.add(object3d);
      if (transform.worldYawRad !== 0) {
        pivot.rotation.y = transform.worldYawRad;
      }
    }
    // Subtle ground contact shadow right beneath the model base so it sits unmistakably ON TOP of the land floor
    const groundShadow = createGroundContactShadow(
      transform.renderedSize.x,
      transform.renderedSize.z
    );
    groundShadow.position.set(transform.worldDx, 0.015, transform.worldDz);
    groundShadow.renderOrder = -1;
    if (transform.worldYawRad !== 0) {
      groundShadow.rotation.z = transform.worldYawRad;
    }
    container.add(groundShadow);

    pivot.scale.setScalar(transform.scale);
    pivot.position.set(transform.worldDx, 0, transform.worldDz);
    container.add(pivot);

    const selectionRing = createSelectionFrame(
      transform.renderedSize.x,
      transform.renderedSize.z
    );
    if (sc?.isPendingPreview && selectionRing.material) {
      selectionRing.material.color.setHex(0xff9f1c);
      selectionRing.material.opacity = 0.95;
    }
    selectionRing.position.set(transform.worldDx, 0.04, transform.worldDz);
    if (transform.worldYawRad !== 0) {
      selectionRing.rotation.z = transform.worldYawRad;
    }
    selectionRing.visible = Boolean(sc?.isPendingPreview) || selectedId === entry.id;
    container.add(selectionRing);

    container.visible = false;
    const initDistAlpha = resolveEntryDistanceAlpha(entry);
    entry.distanceAlpha = initDistAlpha;
    const initBaseOpacity =
      entry.parcelIdUpper && litOpacityParcelIds.has(entry.parcelIdUpper) ? 1 : globalOpacity;
    const initEffOpacity = initBaseOpacity * initDistAlpha;
    entry.appliedOpacity = initEffOpacity;
    if (initEffOpacity < 0.999 && initDistAlpha > 0.02) {
      applyGlobalOpacityToRoot(container, initEffOpacity);
    }
    scene.add(container);

    entry.container = container;
    entry.selectionRing = selectionRing;
    entry.transform = transform;
    entry.loaded = true;

    emitStats();
    if (mapInstance && typeof mapInstance.triggerRepaint === 'function') {
      mapInstance.triggerRepaint();
    }
  }

  function readActiveViewport() {
    if (
      currentViewport &&
      Number.isFinite(Number(currentViewport.lat)) &&
      Number.isFinite(Number(currentViewport.lng))
    ) {
      return currentViewport;
    }
    if (mapInstance && typeof mapInstance.getCenter === 'function') {
      try {
        const c = mapInstance.getCenter();
        const z = typeof mapInstance.getZoom === 'function' ? Number(mapInstance.getZoom()) : NaN;
        if (c && Number.isFinite(Number(c.lat)) && Number.isFinite(Number(c.lng))) {
          return { lat: Number(c.lat), lng: Number(c.lng), zoom: z };
        }
      } catch {
        // ignore map query error during teardown
      }
    }
    return null;
  }

  function syncData(input = {}) {
    pendingInput = {
      sculptures: Array.isArray(input.sculptures) ? input.sculptures : [],
      parcels: Array.isArray(input.parcels) ? input.parcels : [],
      selectedSculptureId: String(input.selectedSculptureId || ''),
      selectedParcelId: String(input.selectedParcelId || '')
    };
    selectedId = pendingInput.selectedSculptureId;
    selectedParcelIdUpper = String(pendingInput.selectedParcelId || '').trim().toUpperCase();

    if (!scene || disposed) return;

    const activeViewport = proximityGating ? readActiveViewport() : null;
    const explicitVisibleList = Array.isArray(activeViewport?.visibleParcelIds)
      ? activeViewport.visibleParcelIds
      : null;
    const explicitPrefetchList = Array.isArray(activeViewport?.prefetchParcelIds)
      ? activeViewport.prefetchParcelIds
      : null;
    activeVisibleParcelSet = explicitVisibleList ? new Set(explicitVisibleList) : null;
    const isBelowInViewMinZoom = Boolean(
      explicitVisibleList !== null &&
        Number.isFinite(Number(activeViewport?.zoom)) &&
        Number(activeViewport.zoom) < Number(inViewModelMinZoom)
    );
    const minModelsFloor = Math.max(0, Math.floor(Number(minClosestModels) || 0));
    const closestModelsResult =
      proximityGating && minModelsFloor > 0 && activeViewport && !isBelowInViewMinZoom
        ? selectClosestRenderedSculptures({
            sculptures: pendingInput.sculptures,
            parcels: pendingInput.parcels,
            viewCenterLat: activeViewport.lat,
            viewCenterLng: activeViewport.lng,
            selectedParcelId: selectedParcelIdUpper,
            selectedSculptureId: selectedId,
            visibleParcelIds: explicitVisibleList,
            minModels: minModelsFloor
          })
        : null;
    closestRenderedSculptureIds = closestModelsResult
      ? closestModelsResult.closestSculptureIds
      : new Set();

    let activeLandsResult = null;
    if (proximityGating && maxActiveLands > 0) {
      activeLandsResult = selectDesktopActive3DLands({
        parcels: pendingInput.parcels,
        sculptures: pendingInput.sculptures,
        viewCenterLat: activeViewport?.lat,
        viewCenterLng: activeViewport?.lng,
        viewZoom: activeViewport?.zoom,
        selectedParcelId: selectedParcelIdUpper,
        selectedSculptureId: selectedId,
        currentActiveParcelIds: activeParcelIds,
        visibleParcelIds: explicitVisibleList,
        prefetchParcelIds: explicitPrefetchList,
        maxActiveLands,
        maxInViewActiveLands,
        inViewModelMinZoom,
        loadRadiusMeters,
        evictRadiusMeters,
        minZoom,
        evictZoom
      });
      const mergedActiveSet = new Set(activeLandsResult.activeParcelIds);
      const mergedOrdered = activeLandsResult.orderedParcelIds.slice();
      if (closestModelsResult && closestModelsResult.orderedParcelIds.length > 0) {
        for (const cPid of closestModelsResult.orderedParcelIds) {
          if (!mergedActiveSet.has(cPid)) {
            mergedActiveSet.add(cPid);
            mergedOrdered.push(cPid);
          }
        }
      }
      activeParcelIds = mergedActiveSet;
      activeOrderedParcelIds = mergedOrdered;
      const nextSig = `${activeLandsResult.zoomedOut ? 'out' : 'in'}:${activeOrderedParcelIds.join(',')}`;
      if (nextSig !== lastActiveLandsSig) {
        lastActiveLandsSig = nextSig;
        onActiveLandsChange?.({
          parcelIds: activeOrderedParcelIds.slice(),
          zoomedOut: Boolean(activeLandsResult.zoomedOut)
        });
      }
    }

    const volumeByParcelId = new Map();
    for (const p of pendingInput.parcels) {
      if (p?.parcelId && p?.volume) {
        volumeByParcelId.set(String(p.parcelId).toUpperCase(), p.volume);
      }
    }

    const nextIds = new Set();

    for (const sc of pendingInput.sculptures) {
      if (!sc || sc.hidden || !sc.id) continue;
      const scId = String(sc.id);
      const isCustom3d = Boolean(
        (sc.modelType === 'custom-3d' || sc.customModel?.format) && sc.customModel?.format
      );
      const hasVoxels = Array.isArray(sc.voxels) && sc.voxels.length > 0;
      if (!isCustom3d && !hasVoxels) {
        // Wait for voxel hydration rather than substituting a blocky placeholder
        continue;
      }

      const pid = String(sc.parcelId || '').toUpperCase();
      const parcelVolume = pid ? volumeByParcelId.get(pid) || null : null;

      if (proximityGating) {
        if (!sc.isPendingPreview && !closestRenderedSculptureIds.has(scId)) {
          if (activeLandsResult) {
            if (pid) {
              // Strictly render every model inside active lands (top 3 when zoomed in, #1 closest artwork land when zoomed out)
              if (!activeLandsResult.activeParcelIds.has(pid)) {
                continue;
              }
            } else if (activeLandsResult.zoomedOut) {
              continue;
            } else {
              // Legacy unparceled sculpture fallback when fewer than maxActiveLands are nearby
              const scLat = Number(sc.lat);
              const scLng = Number(sc.lng);
              const withinRange = shouldLoadDesktopMapModel({
                scLat,
                scLng,
                viewCenterLat: activeViewport?.lat,
                viewCenterLng: activeViewport?.lng,
                viewZoom: activeViewport?.zoom,
                isSelected: false,
                isPendingPreview: false,
                currentlyLoaded: entries.has(scId),
                loadRadiusMeters,
                evictRadiusMeters,
                minZoom,
                evictZoom
              });
              if (!withinRange) continue;
            }
          } else {
            const scLat = Number.isFinite(Number(sc.lat))
              ? Number(sc.lat)
              : Number(parcelVolume?.centerLat);
            const scLng = Number.isFinite(Number(sc.lng))
              ? Number(sc.lng)
              : Number(parcelVolume?.centerLng);
            const withinRange = shouldLoadDesktopMapModel({
              scLat,
              scLng,
              viewCenterLat: activeViewport?.lat,
              viewCenterLng: activeViewport?.lng,
              viewZoom: activeViewport?.zoom,
              isSelected: selectedId === scId,
              isPendingPreview: Boolean(sc.isPendingPreview),
              currentlyLoaded: entries.has(scId),
              loadRadiusMeters,
              evictRadiusMeters,
              minZoom,
              evictZoom
            });
            if (!withinRange) {
              continue;
            }
          }
        }
      }

      const sig = buildSculptureSignature(sc, parcelVolume);

      nextIds.add(scId);
      const existing = entries.get(scId);
      if (existing && existing.sig === sig) {
        if (existing.selectionRing) {
          existing.selectionRing.visible = Boolean(sc?.isPendingPreview) || selectedId === scId;
        }
        continue;
      }

      if (existing) {
        removeEntry(scId);
      }

      const parcelFootprintMeters = parcelVolume
        ? Math.max(
            8,
            Number(parcelVolume.widthMeters || 14),
            Number(parcelVolume.depthMeters || 14)
          )
        : 16;
      const pidUpper = String(sc?.parcelId || '').trim().toUpperCase();
      const entry = {
        id: scId,
        parcelId: pidUpper,
        parcelIdUpper: pidUpper,
        parcelFootprintMeters,
        isPendingPreview: Boolean(sc?.isPendingPreview),
        sig,
        kind: isCustom3d ? 'custom-3d' : 'voxel',
        container: null,
        selectionRing: null,
        transform: null,
        distanceAlpha: 1,
        appliedOpacity: 1,
        loaded: false,
        cancelled: false,
        abortController: null
      };
      entries.set(scId, entry);

      if (isCustom3d) {
        const sLat = Number.isFinite(Number(sc.lat))
          ? Number(sc.lat)
          : Number(parcelVolume?.centerLat);
        const sLng = Number.isFinite(Number(sc.lng))
          ? Number(sc.lng)
          : Number(parcelVolume?.centerLng);
        const distanceMeters =
          activeViewport &&
          Number.isFinite(Number(activeViewport.lat)) &&
          Number.isFinite(Number(activeViewport.lng)) &&
          Number.isFinite(sLat) &&
          Number.isFinite(sLng)
            ? haversineMeters(Number(activeViewport.lat), Number(activeViewport.lng), sLat, sLng)
            : Number.POSITIVE_INFINITY;
        const isSel = Boolean(sc?.isPendingPreview || (selectedId && scId === selectedId));
        const isSelParcel = Boolean(selectedParcelIdUpper && pidUpper === selectedParcelIdUpper);
        const isStrictlyVisible = Boolean(
          !activeVisibleParcelSet || (pidUpper && activeVisibleParcelSet.has(pidUpper))
        );
        const priorityTier = isSel ? 0 : isSelParcel ? 1 : isStrictlyVisible ? 2 : 3;
        loadSeq += 1;
        loadQueue.push({
          entry,
          sc,
          parcelVolume,
          priorityTier,
          distanceMeters,
          seq: loadSeq
        });
      } else {
        const voxelGroup = buildVoxelGroup(sc.voxels, { simplifyLod: false });
        const bounds = new THREE.Box3().setFromObject(voxelGroup);
        if (bounds.isEmpty()) {
          disposeObject3D(voxelGroup);
          entries.delete(scId);
          continue;
        }
        mountModelIntoEntry(entry, voxelGroup, bounds, sc, parcelVolume);
      }
    }

    for (const existingId of Array.from(entries.keys())) {
      if (!nextIds.has(existingId)) {
        removeEntry(existingId);
      }
    }

    // Drain AFTER full eviction & queue population so highest-priority visible models win slots first
    if (loadQueue.length > 0) {
      drainLoadQueue();
    } else if (inFlightLoads === 0) {
      scheduleIdlePrefetch();
    }

    // Reclaim far-away cached GLB ArrayBuffers when user navigates to another district/city
    if (
      proximityGating &&
      activeViewport &&
      Number.isFinite(Number(activeViewport.lat)) &&
      Number.isFinite(Number(activeViewport.lng)) &&
      Number(bufferEvictRadiusMeters) > 0
    ) {
      const movedFar =
        !lastBufferEvictCoords ||
        isBelowInViewMinZoom ||
        haversineMeters(
          lastBufferEvictCoords.lat,
          lastBufferEvictCoords.lng,
          Number(activeViewport.lat),
          Number(activeViewport.lng)
        ) >= DESKTOP_MAP_BUFFER_EVICT_MOVE_METERS;
      if (movedFar) {
        lastBufferEvictCoords = {
          lat: Number(activeViewport.lat),
          lng: Number(activeViewport.lng)
        };
        const keepIds = new Set(activeParcelIds);
        if (explicitPrefetchList) {
          for (const pid of explicitPrefetchList) keepIds.add(pid);
        }
        evictFarCustomModelBuffers({
          centerLat: Number(activeViewport.lat),
          centerLng: Number(activeViewport.lng),
          maxDistanceMeters: Number(bufferEvictRadiusMeters),
          keepParcelIds: keepIds
        });
      }
    }

    emitStats();
    if (mapInstance && typeof mapInstance.triggerRepaint === 'function') {
      mapInstance.triggerRepaint();
    }
  }

  return {
    id,
    type: 'custom',
    renderingMode: '3d',

    setData(input) {
      syncData(input);
    },

    setViewport(vp) {
      if (!vp || !Number.isFinite(Number(vp.lat)) || !Number.isFinite(Number(vp.lng))) return;
      const rawVisible = vp.visibleParcelIds;
      const nextVisible =
        rawVisible instanceof Set
          ? Array.from(rawVisible, (id) => String(id || '').trim().toUpperCase()).filter(Boolean)
          : Array.isArray(rawVisible)
            ? rawVisible.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean)
            : null;
      const rawPrefetch = vp.prefetchParcelIds;
      const nextPrefetch =
        rawPrefetch instanceof Set
          ? Array.from(rawPrefetch, (id) => String(id || '').trim().toUpperCase()).filter(Boolean)
          : Array.isArray(rawPrefetch)
            ? rawPrefetch.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean)
            : null;
      const nextVisibleSig = nextVisible ? nextVisible.slice().sort().join(',') : '';
      const nextPrefetchSig = nextPrefetch ? nextPrefetch.slice().sort().join(',') : '';
      const next = {
        lat: Number(vp.lat),
        lng: Number(vp.lng),
        zoom: Number.isFinite(Number(vp.zoom)) ? Number(vp.zoom) : NaN,
        ...(nextVisible !== null
          ? { visibleParcelIds: nextVisible }
          : currentViewport?.visibleParcelIds
            ? { visibleParcelIds: currentViewport.visibleParcelIds }
            : {}),
        ...(nextPrefetch !== null
          ? { prefetchParcelIds: nextPrefetch }
          : currentViewport?.prefetchParcelIds
            ? { prefetchParcelIds: currentViewport.prefetchParcelIds }
            : {})
      };
      const prev = currentViewport;
      const visibleChanged = nextVisible !== null && nextVisibleSig !== visibleParcelIdsSig;
      const prefetchChanged = nextPrefetch !== null && nextPrefetchSig !== prefetchParcelIdsSig;
      if (nextVisible !== null) {
        visibleParcelIdsSig = nextVisibleSig;
      }
      if (nextPrefetch !== null) {
        prefetchParcelIdsSig = nextPrefetchSig;
      }
      currentViewport = next;
      if (!proximityGating || !scene || disposed) return;
      const movedEnough =
        !prev ||
        visibleChanged ||
        haversineMeters(prev.lat, prev.lng, next.lat, next.lng) >= 20 ||
        Math.abs((prev.zoom || 0) - (next.zoom || 0)) >= 0.25;
      if (movedEnough) {
        cancelIdlePrefetch();
        syncData(pendingInput);
      } else if (prefetchChanged && inFlightLoads === 0 && loadQueue.length === 0) {
        cancelIdlePrefetch();
        scheduleIdlePrefetch();
      }
    },

    setGlobalOpacity(alpha = 1, { litParcelIds = null } = {}) {
      const next = Math.max(0.02, Math.min(1, Number(alpha) || 1));
      const nextLitSet = new Set();
      if (litParcelIds) {
        for (const id of litParcelIds) {
          const clean = String(id || '').trim().toUpperCase();
          if (clean) nextLitSet.add(clean);
        }
      }
      const sameLitSet =
        nextLitSet.size === litOpacityParcelIds.size &&
        Array.from(nextLitSet).every((id) => litOpacityParcelIds.has(id));
      if (Math.abs(next - globalOpacity) < 0.001 && sameLitSet) return;
      globalOpacity = next;
      litOpacityParcelIds = nextLitSet;
      for (const entry of entries.values()) {
        if (entry?.container) {
          const distAlpha = resolveEntryDistanceAlpha(entry);
          entry.distanceAlpha = distAlpha;
          const baseAlpha =
            entry.parcelIdUpper && litOpacityParcelIds.has(entry.parcelIdUpper) ? 1 : globalOpacity;
          const eff = baseAlpha * distAlpha;
          entry.appliedOpacity = eff;
          if (distAlpha > 0.02) {
            applyGlobalOpacityToRoot(entry.container, eff);
          }
        }
      }
      if (mapInstance && typeof mapInstance.triggerRepaint === 'function') {
        mapInstance.triggerRepaint();
      }
    },

    setDistanceFadeMaps({ byParcel = null, bySculpture = null, active = false } = {}) {
      distanceFadeActive = Boolean(active);
      distanceFadeByParcel = byParcel instanceof Map ? byParcel : new Map();
      distanceFadeBySculpture = bySculpture instanceof Map ? bySculpture : new Map();
      let changed = false;
      for (const entry of entries.values()) {
        if (!entry?.loaded || !entry?.container) continue;
        const prevDist = entry.distanceAlpha ?? 1;
        const nextDist = resolveEntryDistanceAlpha(entry);
        entry.distanceAlpha = nextDist;
        const prevHidden = prevDist <= 0.02;
        const nextHidden = nextDist <= 0.02;
        if (prevHidden !== nextHidden) {
          changed = true;
        }
        if (!nextHidden) {
          const baseAlpha =
            entry.parcelIdUpper && litOpacityParcelIds.has(entry.parcelIdUpper) ? 1 : globalOpacity;
          const eff = baseAlpha * nextDist;
          if (Math.abs((entry.appliedOpacity ?? 1) - eff) >= 0.03) {
            applyGlobalOpacityToRoot(entry.container, eff);
            entry.appliedOpacity = eff;
            changed = true;
          }
        }
      }
      if (changed && mapInstance && typeof mapInstance.triggerRepaint === 'function') {
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (!disposed) mapInstance?.triggerRepaint?.();
          });
        } else {
          mapInstance.triggerRepaint();
        }
      }
    },

    getTransform(scId) {
      return entries.get(String(scId || ''))?.transform || null;
    },

    getActiveLandIds() {
      return activeOrderedParcelIds.slice();
    },

    getClosestSculptureIds() {
      return Array.from(closestRenderedSculptureIds);
    },

    setPaused(nextPaused) {
      const flag = Boolean(nextPaused);
      if (paused === flag) return;
      paused = flag;
      if (paused) {
        cancelIdlePrefetch();
      } else if (mapInstance && typeof mapInstance.triggerRepaint === 'function') {
        mapInstance.triggerRepaint();
      }
    },

    getStats() {
      let loadedCount = 0;
      for (const e of entries.values()) {
        if (e.loaded) loadedCount += 1;
      }
      return {
        total: entries.size,
        loadedCount,
        activeLandCount: activeOrderedParcelIds.length,
        evictedCount,
        abortedCount,
        prefetchActive
      };
    },

    onAdd(map, gl) {
      mapInstance = map;
      disposed = false;
      envAttempted = false;

      scene = new THREE.Scene();
      camera = new THREE.Camera();

      // Unified cross-device studio lighting matching SculptureViewer3D, NotificationModelPreview3D, and Mobile AR
      scene.add(
        new THREE.HemisphereLight(
          MODEL_RENDER_CONTINUITY.hemiSkyColor,
          MODEL_RENDER_CONTINUITY.hemiGroundColor,
          MODEL_RENDER_CONTINUITY.hemiIntensity
        )
      );

      const keyLight = new THREE.DirectionalLight(
        MODEL_RENDER_CONTINUITY.keyColor,
        MODEL_RENDER_CONTINUITY.keyIntensity
      );
      keyLight.position.set(...MODEL_RENDER_CONTINUITY.keyPosition);
      scene.add(keyLight);

      const fillLight = new THREE.DirectionalLight(
        MODEL_RENDER_CONTINUITY.fillColor,
        MODEL_RENDER_CONTINUITY.fillIntensity
      );
      fillLight.position.set(...MODEL_RENDER_CONTINUITY.fillPosition);
      scene.add(fillLight);

      const rimLight = new THREE.DirectionalLight(
        MODEL_RENDER_CONTINUITY.rimColor,
        MODEL_RENDER_CONTINUITY.rimIntensity
      );
      rimLight.position.set(...MODEL_RENDER_CONTINUITY.rimPosition);
      scene.add(rimLight);

      try {
        const canvas = map.getCanvas();
        renderer = new THREE.WebGLRenderer({
          canvas,
          context: gl,
          antialias: true
        });
        renderer.autoClear = false;
        renderer.outputColorSpace = MODEL_RENDER_CONTINUITY.colorSpace;
        renderer.toneMapping = MODEL_RENDER_CONTINUITY.toneMapping;
        renderer.toneMappingExposure = MODEL_RENDER_CONTINUITY.toneMappingExposure;
        if (canvas?.width > 0 && canvas?.height > 0) {
          renderer.setViewport(0, 0, canvas.width, canvas.height);
        }
        registerKtx2Renderer(renderer);
        maxAnisotropy = Math.min(
          maxAnisotropyCap,
          Math.max(1, renderer.capabilities?.getMaxAnisotropy?.() || 8)
        );
        // Defer PMREMGenerator initialization to the first render() frame so we never
        // mutate MapLibre's WebGL2 state outside MapLibre's custom-layer render guard.
      } catch {
        renderer = null;
      }

      if (pendingInput.sculptures.length > 0) {
        syncData(pendingInput);
      }
    },

    render(gl, options) {
      if (disposed || paused || !renderer || !scene || !camera || !maplibregl?.MercatorCoordinate) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (entries.size === 0) return;
      if (typeof gl?.isContextLost === 'function' && gl.isContextLost()) return;

      const rawMatrix = extractMapMatrixArray(options);
      if (!rawMatrix) return;

      if (!envAttempted) {
        ensureStudioEnvironment(gl);
      }

      mapMatrix.fromArray(rawMatrix);
      renderer.resetState();

      // Always sync Three.js viewport with MapLibre's live backing buffer (critical after resize/split-drag)
      if (gl?.canvas?.width > 0 && gl?.canvas?.height > 0) {
        renderer.setViewport(0, 0, gl.canvas.width, gl.canvas.height);
      }

      // Clear depth buffer once before the 3D sculpture pass so basemap 3D buildings (e.g. Ferry Building)
      // never swallow or occlude sculptures placed on a land, while sculptures still depth-sort with each other.
      if (clearDepthBeforeRender && typeof gl?.clear === 'function') {
        gl.depthMask(true);
        gl.clearDepth(1);
        gl.clear(gl.DEPTH_BUFFER_BIT);
      }

      const freeCam =
        typeof mapInstance?.getFreeCameraOptions === 'function'
          ? mapInstance.getFreeCameraOptions()
          : null;
      const freePos = freeCam?.position;
      const hasValidEye = Boolean(
        freePos &&
          Number.isFinite(Number(freePos.x)) &&
          Number.isFinite(Number(freePos.y)) &&
          Number.isFinite(Number(freePos.z))
      );

      const liveZoom =
        typeof mapInstance?.getZoom === 'function' ? Number(mapInstance.getZoom()) : NaN;

      const canProjectCull =
        activeVisibleParcelSet !== null && typeof mapInstance?.project === 'function';
      const cssW = Number(gl?.canvas?.clientWidth || 0);
      const cssH = Number(gl?.canvas?.clientHeight || 0);

      for (const entry of entries.values()) {
        if (!entry.loaded || !entry.container || !entry.transform) continue;
        if (distanceFadeActive && (entry.distanceAlpha ?? 1) <= 0.02) continue;
        const t = entry.transform;
        // Skip draw calls for edge-hysteresis entries kept warm just off-screen
        if (
          canProjectCull &&
          cssW > 0 &&
          cssH > 0 &&
          entry.parcelIdUpper &&
          !activeVisibleParcelSet.has(entry.parcelIdUpper) &&
          !entry.isPendingPreview &&
          entry.id !== selectedId
        ) {
          try {
            const p = mapInstance.project([t.lng, t.lat]);
            const pad = 260;
            if (p && (p.x < -pad || p.x > cssW + pad || p.y < -pad || p.y > cssH + pad)) {
              continue;
            }
          } catch {
            // render normally if projection fails
          }
        }
        const overviewScale = overviewVisualBoost
          ? computeOverviewVisualScale({
              zoom: liveZoom,
              latitude: t.lat,
              footprintMeters:
                entry.parcelFootprintMeters ||
                Math.max(Number(t.renderedSize?.x || 0), Number(t.renderedSize?.z || 0), 14)
            })
          : 1;
        const groundAlt = resolveTerrainGroundMeters(mapInstance, t.lng, t.lat);
        const merc = maplibregl.MercatorCoordinate.fromLngLat(
          [t.lng, t.lat],
          t.altitudeMeters * overviewScale + groundAlt
        );
        const rawMeterScale = merc.meterInMercatorCoordinateUnits();
        if (!Number.isFinite(rawMeterScale) || rawMeterScale <= 0) continue;
        const meterScale = rawMeterScale * overviewScale;

        scaleVec.set(meterScale, -meterScale, meterScale);
        modelMatrix
          .makeTranslation(merc.x, merc.y, merc.z)
          .scale(scaleVec)
          .multiply(ROTATION_X_90);

        // Decompose true world-space camera pose so metallic PBR specular & RoomEnvironment IBL
        // reflect from the actual isometric eye position while preserving exact MapLibre clip coordinates:
        // (mapMatrix * modelMatrix * camera.matrixWorld) * camera.matrixWorldInverse === mapMatrix * modelMatrix
        let decomposedCamera = false;
        if (hasValidEye) {
          const eyeX = (Number(freePos.x) - merc.x) / meterScale;
          const eyeY = (Number(freePos.z) - merc.z) / meterScale;
          const eyeZ = (Number(freePos.y) - merc.y) / meterScale;
          const tgtX = Number(t.worldDx) || 0;
          const tgtY = Math.max(0.25, (Number(t.renderedSize?.y) || 2) * 0.5);
          const tgtZ = Number(t.worldDz) || 0;
          const distSq = (eyeX - tgtX) ** 2 + (eyeY - tgtY) ** 2 + (eyeZ - tgtZ) ** 2;
          if (Number.isFinite(distSq) && distSq > 1e-3 && distSq < 1e14) {
            const horizSq = (eyeX - tgtX) ** 2 + (eyeZ - tgtZ) ** 2;
            if (horizSq < 1e-4) {
              camera.up.set(0, 0, -1);
            } else {
              camera.up.set(0, 1, 0);
            }
            camera.position.set(eyeX, eyeY, eyeZ);
            camera.lookAt(tgtX, tgtY, tgtZ);
            camera.updateMatrixWorld(true);
            camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
            camera.projectionMatrix
              .copy(mapMatrix)
              .multiply(modelMatrix)
              .multiply(camera.matrixWorld);
            camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
            decomposedCamera = true;
          }
        }
        if (!decomposedCamera) {
          camera.position.set(0, 0, 0);
          camera.quaternion.identity();
          camera.scale.set(1, 1, 1);
          camera.updateMatrixWorld(true);
          camera.matrixWorldInverse.identity();
          camera.projectionMatrix.copy(mapMatrix).multiply(modelMatrix);
          camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        }

        entry.container.visible = true;
        renderer.render(scene, camera);
        entry.container.visible = false;
      }

      // Leave WebGL2 VAO unbound & reset Three's GL state cache so MapLibre's subsequent layers stay pristine
      if (typeof gl?.bindVertexArray === 'function') {
        gl.bindVertexArray(null);
      }
      renderer.resetState();
    },

    onRemove() {
      disposed = true;
      cancelIdlePrefetch();
      envAttempted = false;
      inFlightLoads = 0;
      loadQueue.length = 0;
      for (const timer of retryTimers) {
        clearTimeout(timer);
      }
      retryTimers.clear();
      for (const scId of Array.from(entries.keys())) {
        removeEntry(scId);
      }
      emitStats();
      if (envRT) {
        envRT.dispose();
        envRT = null;
      }
      if (pmremGenerator) {
        pmremGenerator.dispose();
        pmremGenerator = null;
      }
      if (renderer) {
        // Do NOT force-lose MapLibre's shared WebGL context; dispose Three.js caches only
        renderer.dispose();
        renderer = null;
      }
      scene = null;
      camera = null;
      mapInstance = null;
    }
  };
}
