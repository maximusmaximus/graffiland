import { pointInPolygon2D, projectLngLatAltToScreen } from './map3dProjection.js';

/**
 * Opacity multiplier for portions of a 3D land wireframe that pass inside a building
 * volume or behind a 3D building wall/roof from the camera's viewpoint (20% visibility fade).
 */
export const BUILDING_WIREFRAME_OCCLUDED_ALPHA = 0.2;
export const BUILDING_WIREFRAME_OCCLUDED_MIN_ALPHA = 0.1;

const MAX_PROJECTED_BUILDINGS = 140;

export function pointInGeoRing(lng, lat, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = Number(ring[i]?.[0]);
    const yi = Number(ring[i]?.[1]);
    const xj = Number(ring[j]?.[0]);
    const yj = Number(ring[j]?.[1]);
    if (!Number.isFinite(xi) || !Number.isFinite(yi) || !Number.isFinite(xj) || !Number.isFinite(yj)) {
      continue;
    }
    const intersect =
      yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInGeoPolygon(lng, lat, outerRing, holeRings = null) {
  if (!pointInGeoRing(lng, lat, outerRing)) return false;
  if (Array.isArray(holeRings) && holeRings.length > 0) {
    for (const hole of holeRings) {
      if (pointInGeoRing(lng, lat, hole)) return false;
    }
  }
  return true;
}

function evalTriangleDepthIfInside(px, py, a, b, c) {
  const v0x = c.x - a.x;
  const v0y = c.y - a.y;
  const v1x = b.x - a.x;
  const v1y = b.y - a.y;
  const denom = v1x * v0y - v0x * v1y;
  if (Math.abs(denom) < 1e-5) return null;
  const v2x = px - a.x;
  const v2y = py - a.y;
  const u = (v2x * v0y - v0x * v2y) / denom;
  const v = (v1x * v2y - v2x * v1y) / denom;
  const eps = -0.002;
  if (u < eps || v < eps || u + v > 1.002) return null;
  const dA = Number(a.depth);
  const dB = Number(b.depth);
  const dC = Number(c.depth);
  if (!Number.isFinite(dA) || !Number.isFinite(dB) || !Number.isFinite(dC)) return null;
  return dA + u * (dB - dA) + v * (dC - dA);
}

function buildPlanarDepthEvaluator(pts) {
  if (!Array.isArray(pts) || pts.length === 0) return () => NaN;
  let sumDepth = 0;
  let validCount = 0;
  for (const p of pts) {
    if (Number.isFinite(Number(p?.depth))) {
      sumDepth += Number(p.depth);
      validCount += 1;
    }
  }
  const fallbackDepth = validCount > 0 ? sumDepth / validCount : NaN;
  if (pts.length < 3) return () => fallbackDepth;

  // Pick 3 vertices forming the largest screen triangle to fit the planar roof depth field
  const p0 = pts[0];
  let bestP1 = null;
  let bestP2 = null;
  let bestArea = 1e-3;
  const limit = Math.min(pts.length, 24);
  for (let i = 1; i < limit - 1; i += 1) {
    const a = pts[i];
    const ax = a.x - p0.x;
    const ay = a.y - p0.y;
    for (let j = i + 1; j < limit; j += 1) {
      const b = pts[j];
      const area = Math.abs(ax * (b.y - p0.y) - ay * (b.x - p0.x));
      if (area > bestArea) {
        bestArea = area;
        bestP1 = a;
        bestP2 = b;
      }
    }
  }
  if (!bestP1 || !bestP2) return () => fallbackDepth;

  const v1x = bestP1.x - p0.x;
  const v1y = bestP1.y - p0.y;
  const v0x = bestP2.x - p0.x;
  const v0y = bestP2.y - p0.y;
  const denom = v1x * v0y - v0x * v1y;
  if (Math.abs(denom) < 1e-5) return () => fallbackDepth;

  const d0 = Number(p0.depth);
  const d1 = Number(bestP1.depth);
  const d2 = Number(bestP2.depth);
  if (!Number.isFinite(d0) || !Number.isFinite(d1) || !Number.isFinite(d2)) {
    return () => fallbackDepth;
  }

  return (px, py) => {
    const v2x = px - p0.x;
    const v2y = py - p0.y;
    const u = (v2x * v0y - v0x * v2y) / denom;
    const v = (v1x * v2y - v2x * v1y) / denom;
    return d0 + u * (d1 - d0) + v * (d2 - d0);
  };
}

function stripClosingVertex(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return [];
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (
    ring.length >= 4 &&
    first &&
    last &&
    Math.abs(Number(first[0]) - Number(last[0])) < 1e-9 &&
    Math.abs(Number(first[1]) - Number(last[1])) < 1e-9
  ) {
    return ring.slice(0, -1);
  }
  return ring;
}

/**
 * Pure builder converting rendered MapLibre 3D building GeoJSON features into lightweight
 * screen-projected 3D building occluders (footprint + roof + side wall quads with planar depth).
 */
export function buildProjectedBuildingOccludersFromFeatures(
  features,
  projectPt,
  { viewportWidth = 0, viewportHeight = 0, maxBuildings = MAX_PROJECTED_BUILDINGS } = {}
) {
  if (!Array.isArray(features) || features.length === 0 || typeof projectPt !== 'function') {
    return [];
  }

  const occluders = [];
  const seenKeys = new Set();
  const cap = Math.max(1, Math.floor(Number(maxBuildings) || MAX_PROJECTED_BUILDINGS));

  for (const feat of features) {
    if (occluders.length >= cap) break;
    const geom = feat?.geometry;
    if (!geom || !geom.coordinates) continue;
    const props = feat.properties || {};
    const minHeight = Math.max(0, Number(props.render_min_height) || 0);
    const rawHeight = Number(props.render_height);
    const maxHeight = Number.isFinite(rawHeight)
      ? Math.max(minHeight + 0.5, rawHeight)
      : Math.max(minHeight + 6, 6);

    const polygons =
      geom.type === 'Polygon'
        ? [geom.coordinates]
        : geom.type === 'MultiPolygon'
          ? geom.coordinates
          : [];

    for (const poly of polygons) {
      if (occluders.length >= cap) break;
      if (!Array.isArray(poly) || poly.length === 0) continue;
      const outerRing = stripClosingVertex(poly[0]);
      if (outerRing.length < 3) continue;

      let geoMinLng = Infinity;
      let geoMaxLng = -Infinity;
      let geoMinLat = Infinity;
      let geoMaxLat = -Infinity;
      for (const coord of outerRing) {
        const lng = Number(coord?.[0]);
        const lat = Number(coord?.[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
        if (lng < geoMinLng) geoMinLng = lng;
        if (lng > geoMaxLng) geoMaxLng = lng;
        if (lat < geoMinLat) geoMinLat = lat;
        if (lat > geoMaxLat) geoMaxLat = lat;
      }
      if (!Number.isFinite(geoMinLng)) continue;

      // Deduplicate repeated tile features while keeping distinct split tile parts
      const dedupKey = `${Math.round(geoMinLng * 1e5)},${Math.round(geoMinLat * 1e5)},${Math.round(geoMaxLng * 1e5)},${Math.round(geoMaxLat * 1e5)},${Math.round(maxHeight)}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      const basePts = [];
      const roofPts = [];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let roofMinX = Infinity;
      let roofMinY = Infinity;
      let roofMaxX = -Infinity;
      let roofMaxY = -Infinity;
      let allVisible = true;

      for (const coord of outerRing) {
        const lng = Number(coord?.[0]);
        const lat = Number(coord?.[1]);
        if (!Number.isFinite(lng) || !Number.isFinite(lat)) {
          allVisible = false;
          break;
        }
        const bp = projectPt(lng, lat, minHeight);
        const rp = projectPt(lng, lat, maxHeight);
        if (!bp?.visible || !rp?.visible) {
          allVisible = false;
          break;
        }
        basePts.push(bp);
        roofPts.push(rp);

        if (bp.x < minX) minX = bp.x;
        if (bp.y < minY) minY = bp.y;
        if (bp.x > maxX) maxX = bp.x;
        if (bp.y > maxY) maxY = bp.y;

        if (rp.x < minX) minX = rp.x;
        if (rp.y < minY) minY = rp.y;
        if (rp.x > maxX) maxX = rp.x;
        if (rp.y > maxY) maxY = rp.y;

        if (rp.x < roofMinX) roofMinX = rp.x;
        if (rp.y < roofMinY) roofMinY = rp.y;
        if (rp.x > roofMaxX) roofMaxX = rp.x;
        if (rp.y > roofMaxY) roofMaxY = rp.y;
      }

      if (!allVisible || basePts.length < 3) continue;
      if (maxX - minX < 2 && maxY - minY < 2) continue;
      if (
        viewportWidth > 0 &&
        viewportHeight > 0 &&
        (maxX < -40 || minX > viewportWidth + 40 || maxY < -40 || minY > viewportHeight + 40)
      ) {
        continue;
      }

      const walls = [];
      for (let i = 0; i < basePts.length; i += 1) {
        const next = (i + 1) % basePts.length;
        const b0 = basePts[i];
        const b1 = basePts[next];
        const t1 = roofPts[next];
        const t0 = roofPts[i];
        const wMinX = Math.min(b0.x, b1.x, t1.x, t0.x);
        const wMaxX = Math.max(b0.x, b1.x, t1.x, t0.x);
        const wMinY = Math.min(b0.y, b1.y, t1.y, t0.y);
        const wMaxY = Math.max(b0.y, b1.y, t1.y, t0.y);
        if (wMaxX - wMinX < 1.2 && wMaxY - wMinY < 1.2) continue;
        walls.push({
          b0,
          b1,
          t1,
          t0,
          minX: wMinX,
          minY: wMinY,
          maxX: wMaxX,
          maxY: wMaxY
        });
      }

      const holeRings =
        poly.length > 1
          ? poly.slice(1).map(stripClosingVertex).filter((r) => r.length >= 3)
          : null;

      occluders.push({
        minHeight,
        maxHeight,
        outerRing,
        holeRings,
        geoMinLng,
        geoMaxLng,
        geoMinLat,
        geoMaxLat,
        minX,
        minY,
        maxX,
        maxY,
        roof: {
          pts: roofPts,
          minX: roofMinX,
          minY: roofMinY,
          maxX: roofMaxX,
          maxY: roofMaxY,
          evalDepth: buildPlanarDepthEvaluator(roofPts)
        },
        walls
      });
    }
  }

  return occluders;
}

/**
 * Queries currently rendered `building-3d` features from MapLibre GL and projects them
 * into 3D building occluders for wireframe fading. Safely returns `[]` when buildings are
 * disabled, zoomed out below building minzoom, or running in non-WebGL test harnesses.
 */
export function collectProjectedBuildingOccluders(
  map,
  maplibregl,
  { showBuildings = true, viewportWidth = 0, viewportHeight = 0, maxBuildings = MAX_PROJECTED_BUILDINGS } = {}
) {
  if (!showBuildings || !map || typeof map.queryRenderedFeatures !== 'function') return [];
  try {
    if (typeof map.getLayer === 'function' && !map.getLayer('building-3d')) return [];
    if (typeof map.getZoom === 'function' && Number(map.getZoom()) < 14) return [];
    const features = map.queryRenderedFeatures({ layers: ['building-3d'] });
    if (!Array.isArray(features) || features.length === 0) return [];
    return buildProjectedBuildingOccludersFromFeatures(
      features,
      (lng, lat, alt) => projectLngLatAltToScreen(map, maplibregl, lng, lat, alt),
      { viewportWidth, viewportHeight, maxBuildings }
    );
  } catch {
    return [];
  }
}

/**
 * Returns true if a 3D wireframe sample point `{ x, y, depth, lng, lat, alt }` lies
 * physically inside any 3D building volume OR visually behind any building wall/roof
 * from the active camera viewpoint.
 */
export function isPointOccludedByBuilding(pt, buildings) {
  if (!pt || !Array.isArray(buildings) || buildings.length === 0) return false;
  const px = Number(pt.x);
  const py = Number(pt.y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;

  const hasGeo =
    Number.isFinite(Number(pt.lng)) &&
    Number.isFinite(Number(pt.lat)) &&
    Number.isFinite(Number(pt.alt));
  const lng = hasGeo ? Number(pt.lng) : NaN;
  const lat = hasGeo ? Number(pt.lat) : NaN;
  const alt = hasGeo ? Number(pt.alt) : NaN;
  const ptDepth = Number(pt.depth);
  const hasDepth = Number.isFinite(ptDepth);

  for (const b of buildings) {
    if (px < b.minX || px > b.maxX || py < b.minY || py > b.maxY) continue;

    // 1) Physical intersection inside the building's extruded 3D volume
    if (
      hasGeo &&
      alt >= b.minHeight - 0.15 &&
      alt <= b.maxHeight + 0.15 &&
      lng >= b.geoMinLng &&
      lng <= b.geoMaxLng &&
      lat >= b.geoMinLat &&
      lat <= b.geoMaxLat &&
      pointInGeoPolygon(lng, lat, b.outerRing, b.holeRings)
    ) {
      return true;
    }

    // 2) Visual camera-ray occlusion behind a 3D building wall or roof
    if (!hasDepth) continue;
    let minFaceDepth = Infinity;

    const roof = b.roof;
    if (
      roof &&
      px >= roof.minX &&
      px <= roof.maxX &&
      py >= roof.minY &&
      py <= roof.maxY &&
      pointInPolygon2D(px, py, roof.pts)
    ) {
      const rd = roof.evalDepth(px, py);
      if (Number.isFinite(rd) && rd < minFaceDepth) {
        minFaceDepth = rd;
      }
    }

    for (const w of b.walls || []) {
      if (px < w.minX || px > w.maxX || py < w.minY || py > w.maxY) continue;
      const d1 = evalTriangleDepthIfInside(px, py, w.b0, w.b1, w.t1);
      if (d1 !== null && d1 < minFaceDepth) {
        minFaceDepth = d1;
        continue;
      }
      const d2 = evalTriangleDepthIfInside(px, py, w.b0, w.t1, w.t0);
      if (d2 !== null && d2 < minFaceDepth) {
        minFaceDepth = d2;
      }
    }

    if (Number.isFinite(minFaceDepth)) {
      const eps = Math.abs(minFaceDepth) * 0.0008 + 1e-4;
      if (ptDepth > minFaceDepth + eps) {
        return true;
      }
    }
  }

  return false;
}

function lerpEdgePoint(a, b, t) {
  const pt = {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    depth: Number(a.depth || 0) + (Number(b.depth || 0) - Number(a.depth || 0)) * t
  };
  if (
    Number.isFinite(Number(a.lng)) &&
    Number.isFinite(Number(b.lng)) &&
    Number.isFinite(Number(a.lat)) &&
    Number.isFinite(Number(b.lat))
  ) {
    pt.lng = Number(a.lng) + (Number(b.lng) - Number(a.lng)) * t;
    pt.lat = Number(a.lat) + (Number(b.lat) - Number(a.lat)) * t;
    const aAlt = Number.isFinite(Number(a.alt)) ? Number(a.alt) : 0;
    const bAlt = Number.isFinite(Number(b.alt)) ? Number(b.alt) : 0;
    pt.alt = aAlt + (bAlt - aAlt) * t;
  }
  return pt;
}

/**
 * Splits a 3D land wireframe edge `a -> b` into contiguous exposed vs. building-occluded
 * sub-segments `[{ t0, t1, occluded }]`, using fast screen-AABB culling and binary boundary
 * refinement so the 20% fade kicks in accurately right at building walls.
 */
export function segmentEdgeByBuildingOcclusion(a, b, buildings, { stepPx = 5, maxSteps = 40 } = {}) {
  if (!a || !b || !Array.isArray(buildings) || buildings.length === 0) {
    return [{ t0: 0, t1: 1, occluded: false }];
  }

  const eMinX = Math.min(a.x, b.x);
  const eMaxX = Math.max(a.x, b.x);
  const eMinY = Math.min(a.y, b.y);
  const eMaxY = Math.max(a.y, b.y);

  const candidates = [];
  for (const bldg of buildings) {
    if (eMaxX < bldg.minX || eMinX > bldg.maxX || eMaxY < bldg.minY || eMinY > bldg.maxY) {
      continue;
    }
    candidates.push(bldg);
  }

  if (candidates.length === 0) {
    return [{ t0: 0, t1: 1, occluded: false }];
  }

  const lenPx = Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(8, Math.min(maxSteps, Math.ceil(lenPx / Math.max(2, stepPx))));

  const testT = (t) => isPointOccludedByBuilding(lerpEdgePoint(a, b, t), candidates);

  let prevT = 0;
  let prevOcc = testT(0);
  const runs = [];
  let runStart = 0;

  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const occ = testT(t);
    if (occ !== prevOcc) {
      // Binary-refine exact wall/roof crossing point to sub-pixel precision
      let lo = prevT;
      let hi = t;
      for (let iter = 0; iter < 4; iter += 1) {
        const mid = (lo + hi) * 0.5;
        if (testT(mid) === prevOcc) lo = mid;
        else hi = mid;
      }
      const splitT = (lo + hi) * 0.5;
      if (splitT > runStart + 1e-4) {
        runs.push({ t0: runStart, t1: splitT, occluded: prevOcc });
      }
      runStart = splitT;
      prevOcc = occ;
    }
    prevT = t;
  }

  if (1 > runStart + 1e-4) {
    runs.push({ t0: runStart, t1: 1, occluded: prevOcc });
  }
  return runs.length > 0 ? runs : [{ t0: 0, t1: 1, occluded: false }];
}
