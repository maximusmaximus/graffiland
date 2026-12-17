/**
 * Resolves MapLibre's active Mercator->clip projection matrix across both
 * MapLibre GL v6 (`map._camera.projectedCamera.mercatorMatrix`) and v5 (`map.transform.mercatorMatrix`).
 */
function resolveMercatorMatrix(map) {
  const projectedCamera = map?._camera?.projectedCamera || null;
  return (
    projectedCamera?.mercatorMatrix ||
    projectedCamera?.mercator?.mercatorMatrix ||
    map?.transform?.mercatorMatrix ||
    null
  );
}

/**
 * Queries active MapLibre 3D terrain elevation (in exaggerated meters) at [lng, lat]
 * so glowing 3D land wireframes and Three.js sculptures sit flush on top of terrain hills/valleys
 * rather than sinking underground when `setTerrain` is enabled.
 */
export function resolveTerrainGroundMeters(map, lng, lat) {
  if (!map || typeof map.queryTerrainElevation !== 'function') return 0;
  try {
    if (typeof map.getTerrain === 'function' && !map.getTerrain()) return 0;
    const elev = map.queryTerrainElevation([Number(lng), Number(lat)], { exaggerated: true });
    if (typeof elev === 'number' && Number.isFinite(elev)) return elev;
    const camElev = Number(map?._camera?.projectedCamera?.elevation ?? map?.transform?.elevation ?? 0);
    return Number.isFinite(camElev) ? camElev : 0;
  } catch {
    return 0;
  }
}

/**
 * Projects a 3D [lng, lat, altitudeMeters] coordinate onto screen CSS pixel coordinates
 * matching MapLibre GL's current camera transform, strictly culling points behind the camera.
 *
 * IMPORTANT (MapLibre GL v6 terrain):
 * `projectedCamera.pixelMatrix3D` already includes MapLibre's `-camera.elevation` terrain
 * offset (matching `locationToScreenPoint` & custom-layer `defaultProjectionData.mainMatrix`),
 * whereas `projectedCamera.mercatorMatrix` is captured BEFORE `translate(0, 0, -elevation)`.
 * We therefore prefer `pixelMatrix3D` first, and subtract `cameraElevation` when falling back
 * to `mercatorMatrix` so 3D land wireframes & floating labels sit 100% flush on the ground
 * footprint at any terrain elevation (never floating +elevation meters in the sky).
 */
export function projectLngLatAltToScreen(map, maplibregl, lng, lat, altitudeMeters = 0) {
  if (!map || !Number.isFinite(Number(lng)) || !Number.isFinite(Number(lat))) {
    return { x: 0, y: 0, depth: 0, visible: false };
  }
  const relAlt = Number(altitudeMeters || 0);
  const groundAlt = resolveTerrainGroundMeters(map, lng, lat);
  const alt = relAlt + groundAlt;
  const canvas = map.getCanvas?.();
  const width = canvas?.clientWidth || canvas?.width || 0;
  const height = canvas?.clientHeight || canvas?.height || 0;

  const projectedCamera = map._camera?.projectedCamera || null;
  const MC = maplibregl?.MercatorCoordinate;

  // Primary 3D projection: MapLibre v6 terrain-aware pixelMatrix3D (includes -camera.elevation)
  const pixelMatrix3D =
    projectedCamera?.pixelMatrix3D || projectedCamera?.mercator?.pixelMatrix3D || null;
  const worldSize = Number(projectedCamera?.worldSize || projectedCamera?.mercator?.worldSize || 0);
  if (
    pixelMatrix3D &&
    worldSize > 0 &&
    MC &&
    typeof MC.fromLngLat === 'function' &&
    width > 0 &&
    height > 0
  ) {
    try {
      const mc = MC.fromLngLat([Number(lng), Number(lat)], 0);
      const px = mc.x * worldSize;
      const py = mc.y * worldSize;
      const ox = pixelMatrix3D[0] * px + pixelMatrix3D[4] * py + pixelMatrix3D[8] * alt + pixelMatrix3D[12];
      const oy = pixelMatrix3D[1] * px + pixelMatrix3D[5] * py + pixelMatrix3D[9] * alt + pixelMatrix3D[13];
      const ow = pixelMatrix3D[3] * px + pixelMatrix3D[7] * py + pixelMatrix3D[11] * alt + pixelMatrix3D[15];
      if (!Number.isFinite(ow) || ow <= 0.0001) {
        return { x: 0, y: 0, depth: Number.isFinite(ow) ? ow : 0, visible: false };
      }
      const sx = ox / ow;
      const sy = oy / ow;
      if (
        !Number.isFinite(sx) ||
        !Number.isFinite(sy) ||
        Math.abs(sx) > width * 10 ||
        Math.abs(sy) > height * 10
      ) {
        return { x: 0, y: 0, depth: ow, visible: false };
      }
      return { x: sx, y: sy, depth: ow, visible: true };
    } catch {
      // fall through to mercatorMatrix fallback
    }
  }

  // Secondary 3D projection: mercatorMatrix (subtract camera.elevation because mercatorMatrix omits -elevation)
  const matrix = resolveMercatorMatrix(map);
  if (matrix && MC && typeof MC.fromLngLat === 'function' && width > 0 && height > 0) {
    const rawCamElev = Number(projectedCamera?.elevation ?? map?.transform?.elevation ?? 0);
    const cameraElev =
      Number.isFinite(rawCamElev) &&
      (typeof map.getTerrain !== 'function' || Boolean(map.getTerrain()))
        ? rawCamElev
        : 0;
    const mercatorAlt = alt - cameraElev;
    let mc = null;
    try {
      mc = MC.fromLngLat([Number(lng), Number(lat)], mercatorAlt);
    } catch {
      mc = null;
    }
    if (mc) {
      const x = mc.x;
      const y = mc.y;
      const z = mc.z || 0;
      const cx = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
      const cy = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
      const cw = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
      // Strictly cull coordinates behind the camera (never fall back to 2D map.project!)
      if (!Number.isFinite(cw) || cw <= 0.0001) {
        return { x: 0, y: 0, depth: Number.isFinite(cw) ? cw : 0, visible: false };
      }
      const ndcX = cx / cw;
      const ndcY = cy / cw;
      // Guard against extreme near-plane singularity explosions
      if (
        !Number.isFinite(ndcX) ||
        !Number.isFinite(ndcY) ||
        Math.abs(ndcX) > 12 ||
        Math.abs(ndcY) > 12
      ) {
        return { x: 0, y: 0, depth: cw, visible: false };
      }
      return {
        x: (ndcX + 1) * 0.5 * width,
        y: (1 - ndcY) * 0.5 * height,
        depth: cw,
        visible: true
      };
    }
  }

  try {
    const pt = map.project([Number(lng), Number(lat)]);
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return { x: 0, y: 0, depth: 0, visible: false };
    }
    if (
      width > 0 &&
      height > 0 &&
      (pt.x < -width * 1.1 || pt.x > width * 2.1 || pt.y < -height * 1.1 || pt.y > height * 2.1)
    ) {
      return { x: 0, y: 0, depth: 0, visible: false };
    }
    const pitchDeg = Number(map.getPitch?.() || 0);
    const fallbackDepth = pitchDeg > 1 ? -pt.y : 0;
    if (relAlt === 0) {
      return { x: pt.x, y: pt.y, depth: fallbackDepth, visible: true };
    }
    const pitchRad = (pitchDeg * Math.PI) / 180;
    const zoom = map.getZoom?.() || 14;
    const cosLat = Math.max(0.1, Math.cos((Number(lat) * Math.PI) / 180));
    const metersPerPixel = (40075016.686 * cosLat) / (512 * Math.pow(2, zoom));
    const pxLift = (relAlt / Math.max(0.01, metersPerPixel)) * Math.sin(pitchRad);
    return { x: pt.x, y: pt.y - pxLift, depth: fallbackDepth, visible: true };
  } catch {
    return { x: 0, y: 0, depth: 0, visible: false };
  }
}

/**
 * Projects a 3D land prism's bottom 4 corners, top 4 corners, and top center to 2D canvas points.
 * Returns null if any corner is behind the camera or if the entire prism lies off-screen.
 */
export function computePrismScreenGeometry(map, maplibregl, volume) {
  if (!volume || !Array.isArray(volume.corners) || volume.corners.length < 4) return null;
  const baseAlt = Number(volume.baseAltitudeM || 0);
  const topAlt = baseAlt + Number(volume.heightMeters || 18);

  const bottom = volume.corners.slice(0, 4).map(([lng, lat]) => ({
    ...projectLngLatAltToScreen(map, maplibregl, lng, lat, baseAlt),
    lng: Number(lng),
    lat: Number(lat),
    alt: baseAlt
  }));
  const top = volume.corners.slice(0, 4).map(([lng, lat]) => ({
    ...projectLngLatAltToScreen(map, maplibregl, lng, lat, topAlt),
    lng: Number(lng),
    lat: Number(lat),
    alt: topAlt
  }));
  const topCenter = projectLngLatAltToScreen(
    map,
    maplibregl,
    volume.centerLng,
    volume.centerLat,
    topAlt
  );

  if (bottom.some((p) => !p.visible) || top.some((p) => !p.visible) || !topCenter.visible) {
    return null;
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let depthSum = 0;
  const allPts = [...bottom, ...top];
  for (const p of allPts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    depthSum += Number(p.depth || 0);
  }

  const canvas = map?.getCanvas?.();
  const w = canvas?.clientWidth || canvas?.width || 0;
  const h = canvas?.clientHeight || canvas?.height || 0;
  if (w > 0 && h > 0) {
    const padX = w * 0.45;
    const padY = h * 0.45;
    if (maxX < -padX || minX > w + padX || maxY < -padY || minY > h + padY) {
      return null;
    }
  }

  return {
    bottom,
    top,
    topCenter,
    avgDepth: depthSum / allPts.length,
    screenBounds: { minX, minY, maxX, maxY }
  };
}

/**
 * Projects a single 3D [lng, lat, altitudeMeters] point into pre-divide homogeneous screen
 * coordinates `{ ox, oy, ow, mode }` so edges crossing the camera near-plane (`ow <= eps`)
 * can be clipped cleanly in 3D before perspective division.
 */
function projectLngLatAltHomogeneous(map, maplibregl, lng, lat, altitudeMeters = 0) {
  if (!map || !Number.isFinite(Number(lng)) || !Number.isFinite(Number(lat))) {
    return null;
  }
  const relAlt = Number(altitudeMeters || 0);
  const groundAlt = resolveTerrainGroundMeters(map, lng, lat);
  const alt = relAlt + groundAlt;
  const canvas = map.getCanvas?.();
  const width = canvas?.clientWidth || canvas?.width || 0;
  const height = canvas?.clientHeight || canvas?.height || 0;
  if (width <= 0 || height <= 0) return null;

  const projectedCamera = map._camera?.projectedCamera || null;
  const MC = maplibregl?.MercatorCoordinate;

  const pixelMatrix3D =
    projectedCamera?.pixelMatrix3D || projectedCamera?.mercator?.pixelMatrix3D || null;
  const worldSize = Number(projectedCamera?.worldSize || projectedCamera?.mercator?.worldSize || 0);
  if (pixelMatrix3D && worldSize > 0 && MC && typeof MC.fromLngLat === 'function') {
    try {
      const mc = MC.fromLngLat([Number(lng), Number(lat)], 0);
      const px = mc.x * worldSize;
      const py = mc.y * worldSize;
      const ox =
        pixelMatrix3D[0] * px + pixelMatrix3D[4] * py + pixelMatrix3D[8] * alt + pixelMatrix3D[12];
      const oy =
        pixelMatrix3D[1] * px + pixelMatrix3D[5] * py + pixelMatrix3D[9] * alt + pixelMatrix3D[13];
      const ow =
        pixelMatrix3D[3] * px + pixelMatrix3D[7] * py + pixelMatrix3D[11] * alt + pixelMatrix3D[15];
      if (Number.isFinite(ox) && Number.isFinite(oy) && Number.isFinite(ow)) {
        return { ox, oy, ow, mode: 'pixel', width, height };
      }
    } catch {
      // fall through
    }
  }

  const matrix = resolveMercatorMatrix(map);
  if (matrix && MC && typeof MC.fromLngLat === 'function') {
    const rawCamElev = Number(projectedCamera?.elevation ?? map?.transform?.elevation ?? 0);
    const cameraElev =
      Number.isFinite(rawCamElev) &&
      (typeof map.getTerrain !== 'function' || Boolean(map.getTerrain()))
        ? rawCamElev
        : 0;
    const mercatorAlt = alt - cameraElev;
    try {
      const mc = MC.fromLngLat([Number(lng), Number(lat)], mercatorAlt);
      if (mc) {
        const x = mc.x;
        const y = mc.y;
        const z = mc.z || 0;
        const cx = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
        const cy = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
        const cw = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
        if (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cw)) {
          return { ox: cx, oy: cy, ow: cw, mode: 'ndc', width, height };
        }
      }
    } catch {
      // fall through
    }
  }

  const pt = projectLngLatAltToScreen(map, maplibregl, lng, lat, relAlt);
  if (pt.visible) {
    return { ox: pt.x, oy: pt.y, ow: 1, mode: 'pixel', width, height };
  }
  return null;
}

/**
 * Clips a 2D line segment (x0, y0) -> (x1, y1) against a rectangular bounding box using
 * Liang-Barsky so extreme off-screen vertices never cause Canvas2D blowups.
 */
function clipSegment2D(ax, ay, bx, by, minX, minY, maxX, maxY) {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [ax - minX, maxX - ax, ay - minY, maxY - ay];
  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  if (t1 < t0) return null;
  return {
    a: { x: ax + t0 * dx, y: ay + t0 * dy },
    b: { x: ax + t1 * dx, y: ay + t1 * dy }
  };
}

/**
 * Projects a 3D prism's 12 edges with exact homogeneous near-plane clipping (`ow > eps`) so
 * large or adjacent unminted draft lands KEEP crisp visible wireframe lines even when one or
 * more corners pass behind the camera plane (where `computePrismScreenGeometry` returns null).
 */
export function projectClippedPrismEdges(map, maplibregl, volume) {
  if (!volume || !Array.isArray(volume.corners) || volume.corners.length < 4) return null;
  const baseAlt = Number(volume.baseAltitudeM || 0);
  const topAlt = baseAlt + Number(volume.heightMeters || 18);

  const bottomH = volume.corners
    .slice(0, 4)
    .map(([lng, lat]) => projectLngLatAltHomogeneous(map, maplibregl, lng, lat, baseAlt));
  const topH = volume.corners
    .slice(0, 4)
    .map(([lng, lat]) => projectLngLatAltHomogeneous(map, maplibregl, lng, lat, topAlt));

  const sample = bottomH.find(Boolean) || topH.find(Boolean);
  if (!sample) return null;
  const { width, height } = sample;
  const padX = Math.max(160, width * 0.45);
  const padY = Math.max(160, height * 0.45);
  const minX = -padX;
  const minY = -padY;
  const maxX = width + padX;
  const maxY = height + padY;
  const NEAR_EPS = 0.002;

  const toScreen = (hPt) => {
    if (hPt.mode === 'ndc') {
      return {
        x: (hPt.ox / hPt.ow + 1) * 0.5 * width,
        y: (1 - hPt.oy / hPt.ow) * 0.5 * height
      };
    }
    return { x: hPt.ox / hPt.ow, y: hPt.oy / hPt.ow };
  };

  const rawDefs = [];
  for (let i = 0; i < 4; i += 1) {
    const next = (i + 1) % 4;
    rawDefs.push({ hA: bottomH[i], hB: bottomH[next], kind: 'bottom' });
    rawDefs.push({ hA: topH[i], hB: topH[next], kind: 'top' });
    rawDefs.push({ hA: bottomH[i], hB: topH[i], kind: 'vertical' });
  }

  const edges = [];
  let sumX = 0;
  let sumY = 0;
  let topMinY = Infinity;
  let anchorCount = 0;

  for (const def of rawDefs) {
    const { hA, hB, kind } = def;
    if (!hA || !hB) continue;
    const inA = hA.ow > NEAR_EPS;
    const inB = hB.ow > NEAR_EPS;
    if (!inA && !inB) continue;

    let pA = hA;
    let pB = hB;
    if (!inA || !inB) {
      const denom = hB.ow - hA.ow;
      if (Math.abs(denom) < 1e-9) continue;
      const t = (NEAR_EPS - hA.ow) / denom;
      if (!Number.isFinite(t) || t < 0 || t > 1) continue;
      const clippedH = {
        ox: hA.ox + t * (hB.ox - hA.ox),
        oy: hA.oy + t * (hB.oy - hA.oy),
        ow: NEAR_EPS,
        mode: hA.mode,
        width,
        height
      };
      if (!inA) pA = clippedH;
      else pB = clippedH;
    }

    const sA = toScreen(pA);
    const sB = toScreen(pB);
    if (!Number.isFinite(sA.x) || !Number.isFinite(sA.y) || !Number.isFinite(sB.x) || !Number.isFinite(sB.y)) {
      continue;
    }
    const clipped2D = clipSegment2D(sA.x, sA.y, sB.x, sB.y, minX, minY, maxX, maxY);
    if (!clipped2D) continue;
    edges.push({ a: clipped2D.a, b: clipped2D.b, kind });

    // Accumulate a clean on-screen label anchor along visible top/vertical edges
    const clampX0 = Math.max(24, Math.min(width - 24, clipped2D.a.x));
    const clampY0 = Math.max(24, Math.min(height - 24, clipped2D.a.y));
    const clampX1 = Math.max(24, Math.min(width - 24, clipped2D.b.x));
    const clampY1 = Math.max(24, Math.min(height - 24, clipped2D.b.y));
    if (kind === 'top' || kind === 'vertical') {
      sumX += (clampX0 + clampX1) * 0.5;
      sumY += Math.min(clampY0, clampY1);
      topMinY = Math.min(topMinY, clampY0, clampY1);
      anchorCount += 1;
    }
  }

  if (edges.length === 0) return null;

  let labelAnchor = null;
  if (anchorCount > 0) {
    labelAnchor = {
      x: sumX / anchorCount,
      y: Number.isFinite(topMinY) ? topMinY : sumY / anchorCount
    };
  } else {
    const first = edges[0];
    labelAnchor = {
      x: Math.max(24, Math.min(width - 24, (first.a.x + first.b.x) * 0.5)),
      y: Math.max(24, Math.min(height - 24, Math.min(first.a.y, first.b.y)))
    };
  }

  return { edges, labelAnchor };
}

/**
 * Ray-casting point-in-polygon check on 2D screen coordinates for selecting 3D prisms.
 */
export function pointInPolygon2D(px, py, pts) {
  if (!Array.isArray(pts) || pts.length < 3) return false;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i].x;
    const yi = pts[i].y;
    const xj = pts[j].x;
    const yj = pts[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distPtToSegment2D(px, py, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return Math.hypot(px - a.x, py - a.y);
  const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq));
  return Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy));
}

/**
 * Hit-tests a screen point against a projected 3D minted land prism (all 12 wireframe
 * boundary edges + bottom floor + top roof + 4 side walls).
 */
export function hitTestMintedParcelPrism(px, py, geom, edgeTolerancePx = 10) {
  if (!geom || !Array.isArray(geom.bottom) || !Array.isArray(geom.top)) {
    return null;
  }
  if (geom.bottom.length < 4 || geom.top.length < 4) return null;

  let minEdgeDist = Infinity;
  for (let i = 0; i < 4; i++) {
    const next = (i + 1) % 4;
    const dBot = distPtToSegment2D(px, py, geom.bottom[i], geom.bottom[next]);
    const dTop = distPtToSegment2D(px, py, geom.top[i], geom.top[next]);
    const dVert = distPtToSegment2D(px, py, geom.bottom[i], geom.top[i]);
    if (dBot < minEdgeDist) minEdgeDist = dBot;
    if (dTop < minEdgeDist) minEdgeDist = dTop;
    if (dVert < minEdgeDist) minEdgeDist = dVert;
  }

  let inside = pointInPolygon2D(px, py, geom.bottom) || pointInPolygon2D(px, py, geom.top);
  if (!inside) {
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) % 4;
      const sideQuad = [geom.bottom[i], geom.bottom[next], geom.top[next], geom.top[i]];
      if (pointInPolygon2D(px, py, sideQuad)) {
        inside = true;
        break;
      }
    }
  }

  if (!inside && minEdgeDist > edgeTolerancePx) return null;
  const cx =
    (geom.bottom[0].x + geom.bottom[1].x + geom.bottom[2].x + geom.bottom[3].x +
      geom.top[0].x + geom.top[1].x + geom.top[2].x + geom.top[3].x) / 8;
  const cy =
    (geom.bottom[0].y + geom.bottom[1].y + geom.bottom[2].y + geom.bottom[3].y +
      geom.top[0].y + geom.top[1].y + geom.top[2].y + geom.top[3].y) / 8;
  return {
    hit: true,
    onBoundary: minEdgeDist <= edgeTolerancePx,
    edgeDist: minEdgeDist,
    centerDist: Math.hypot(px - cx, py - cy)
  };
}
