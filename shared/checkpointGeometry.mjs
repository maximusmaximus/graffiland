// @ts-check
/**
 * SPRAY.LAND Framework Primitive 2.7 — Pure Spatial Checkpoint Geometry & Segment Intersection Math.
 *
 * Uses exact parcel-local oriented coordinates from `shared/sculpturePlacement.mjs`:
 * - `dx`: parcel-local East / width axis (meters, centered at 0)
 * - `dy`: vertical elevation above Land floor (meters, >= 0)
 * - `dz`: parcel-local South / depth axis (meters, centered at 0)
 * - `yawDeg`: CCW rotation around +Y (degrees, matching Three.js & sculpturePlacement)
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers, Node Express, and Browser AR.
 */
import {
  latLngToParcelLocalMeters,
  parcelLocalOffsetToWorldLatLng
} from './sculpturePlacement.mjs';

export const CHECKPOINT_SHAPES = Object.freeze([
  'cylinder',
  'gate_plane',
  'box',
  'sphere'
]);

const BOUNDS_EPS = 1e-3;
const MIN_GATE_SLAB_HALF = 0.35;

/**
 * Normalizes a numeric angle in degrees to [-180, 180].
 * @param {number} deg
 * @returns {number}
 */
export function normalizeYawDeg(deg = 0) {
  const n = Number(deg || 0);
  if (!Number.isFinite(n)) return 0;
  let wrapped = (((n + 180) % 360) + 360) % 360 - 180;
  if (wrapped === -180 && n > 0) wrapped = 180;
  return Math.round(wrapped * 100) / 100;
}

/**
 * Rotates a parcel-local offset `(relX, relZ)` into checkpoint-local coordinates
 * for a shape rotated CCW by `yawDeg` around +Y (`+X = East`, `+Z = South`).
 * Gate plane spans `lx ∈ [-widthM/2, +widthM/2]` at `lz = 0`; positive forward normal is `+lz`.
 * @param {number} relX
 * @param {number} relZ
 * @param {number} yawDeg
 * @returns {{ lx: number, lz: number }}
 */
export function toCheckpointLocalXZ(relX, relZ, yawDeg = 0) {
  const yawRad = (Number(yawDeg || 0) * Math.PI) / 180;
  if (!yawRad) return { lx: relX, lz: relZ };
  const c = Math.cos(yawRad);
  const s = Math.sin(yawRad);
  return {
    lx: relX * c - relZ * s,
    lz: relX * s + relZ * c
  };
}

/**
 * Converts a geographic `(lat, lng)` + optional altitude offset into parcel-local `{ dx, dy, dz }`.
 * @param {{ lat: number, lng: number, dy?: number, altitudeM?: number | null }} geo
 * @param {{ centerLat: number, centerLng: number, rotationDeg?: number, baseAltitudeM?: number }} parcelVolume
 * @returns {{ dx: number, dy: number, dz: number }}
 */
export function geoToParcelLocalPoint(geo, parcelVolume) {
  const { baseX, baseZ } = latLngToParcelLocalMeters(geo.lat, geo.lng, parcelVolume);
  let dy = Number(geo.dy);
  if (!Number.isFinite(dy)) {
    const alt = Number(geo.altitudeM);
    const baseAlt = Number(parcelVolume?.baseAltitudeM || 0);
    dy = Number.isFinite(alt) ? Math.max(0, alt - baseAlt) : 0;
  }
  return { dx: baseX, dy, dz: baseZ };
}

/**
 * Converts parcel-local `(dx, dz)` into cached world `{ lat, lng }` accounting for parcel rotation.
 * @param {{ dx: number, dz: number }} offset
 * @param {{ centerLat: number, centerLng: number, rotationDeg?: number }} parcelVolume
 * @returns {{ lat: number, lng: number }}
 */
export function checkpointLocalToWorldLatLng(offset, parcelVolume) {
  const cLat = Number(parcelVolume?.centerLat);
  const cLng = Number(parcelVolume?.centerLng);
  if (!Number.isFinite(cLat) || !Number.isFinite(cLng)) {
    return { lat: 0, lng: 0 };
  }
  const res = parcelLocalOffsetToWorldLatLng(
    cLat,
    cLng,
    Number(offset.dx || 0),
    Number(offset.dz || 0),
    Number(parcelVolume?.rotationDeg || 0)
  );
  return {
    lat: Number(res.lat.toFixed(7)),
    lng: Number(res.lng.toFixed(7))
  };
}

/**
 * Extracts normalized shape fields from either camelCase API objects or snake_case DB rows.
 * @param {any} raw
 */
export function normalizeCheckpointGeometry(raw) {
  const shapeRaw = String(raw?.shape || 'cylinder').trim().toLowerCase();
  const shape = CHECKPOINT_SHAPES.includes(shapeRaw) ? shapeRaw : 'cylinder';
  return {
    shape,
    dx: Number(raw?.dx ?? 0),
    dy: Number(raw?.dy ?? 0),
    dz: Number(raw?.dz ?? 0),
    radiusM: Math.max(0.5, Math.min(60, Number(raw?.radiusM ?? raw?.radius_m ?? 2.0) || 2.0)),
    widthM: Math.max(0.5, Math.min(120, Number(raw?.widthM ?? raw?.width_m ?? 2.5) || 2.5)),
    depthM: Math.max(0.2, Math.min(120, Number(raw?.depthM ?? raw?.depth_m ?? 2.5) || 2.5)),
    heightM: Math.max(0.5, Math.min(120, Number(raw?.heightM ?? raw?.height_m ?? 3.0) || 3.0)),
    yawDeg: normalizeYawDeg(raw?.yawDeg ?? raw?.yaw_deg ?? 0),
    oneWay: Boolean(raw?.oneWay ?? raw?.one_way ?? false),
    requireAltitudeMatch: Boolean(raw?.requireAltitudeMatch ?? raw?.require_altitude_match ?? false)
  };
}

/**
 * Validates that a checkpoint's anchor point `(dx, dy, dz)` sits strictly inside the Land's 3D volume.
 * @param {any} checkpoint
 * @param {{ widthMeters?: number, depthMeters?: number, heightMeters?: number }} parcelVolume
 * @returns {{ ok: boolean, error?: string, halfW: number, halfD: number, heightM: number, isFullyEnclosed: boolean }}
 */
export function validateCheckpointInsideParcel(checkpoint, parcelVolume) {
  const widthM = Math.max(1, Number(parcelVolume?.widthMeters || 14));
  const depthM = Math.max(1, Number(parcelVolume?.depthMeters || 14));
  const heightM = Math.max(1, Number(parcelVolume?.heightMeters || 18));
  const halfW = widthM / 2;
  const halfD = depthM / 2;

  const g = normalizeCheckpointGeometry(checkpoint);
  if (!Number.isFinite(g.dx) || !Number.isFinite(g.dy) || !Number.isFinite(g.dz)) {
    return { ok: false, error: 'Checkpoint coordinates (dx, dy, dz) must be finite numbers.', halfW, halfD, heightM, isFullyEnclosed: false };
  }
  if (Math.abs(g.dx) > halfW + BOUNDS_EPS) {
    return {
      ok: false,
      error: `Checkpoint dx (${g.dx}m) is outside Land width bounds [-${halfW.toFixed(1)}m, +${halfW.toFixed(1)}m].`,
      halfW,
      halfD,
      heightM,
      isFullyEnclosed: false
    };
  }
  if (Math.abs(g.dz) > halfD + BOUNDS_EPS) {
    return {
      ok: false,
      error: `Checkpoint dz (${g.dz}m) is outside Land depth bounds [-${halfD.toFixed(1)}m, +${halfD.toFixed(1)}m].`,
      halfW,
      halfD,
      heightM,
      isFullyEnclosed: false
    };
  }
  if (g.dy < -BOUNDS_EPS || g.dy > heightM + BOUNDS_EPS) {
    return {
      ok: false,
      error: `Checkpoint dy (${g.dy}m) is outside Land height bounds [0m, ${heightM.toFixed(1)}m].`,
      halfW,
      halfD,
      heightM,
      isFullyEnclosed: false
    };
  }

  let padX = g.radiusM;
  let padZ = g.radiusM;
  if (g.shape === 'box') {
    const yr = (g.yawDeg * Math.PI) / 180;
    const ac = Math.abs(Math.cos(yr));
    const as = Math.abs(Math.sin(yr));
    padX = (g.widthM * ac + g.depthM * as) / 2;
    padZ = (g.widthM * as + g.depthM * ac) / 2;
  } else if (g.shape === 'gate_plane') {
    const yr = (g.yawDeg * Math.PI) / 180;
    padX = (g.widthM * Math.abs(Math.cos(yr))) / 2;
    padZ = (g.widthM * Math.abs(Math.sin(yr))) / 2;
  }
  const topY = g.shape === 'sphere' ? g.dy + g.radiusM : g.dy + g.heightM;
  const isFullyEnclosed =
    Math.abs(g.dx) + padX <= halfW + BOUNDS_EPS &&
    Math.abs(g.dz) + padZ <= halfD + BOUNDS_EPS &&
    topY <= heightM + BOUNDS_EPS;

  return { ok: true, halfW, halfD, heightM, isFullyEnclosed };
}

/**
 * Computes distance from a parcel-local point to a checkpoint's center.
 * @param {{ dx: number, dy?: number, dz: number }} point
 * @param {any} checkpoint
 * @returns {number}
 */
export function distanceToCheckpointMeters(point, checkpoint) {
  const g = normalizeCheckpointGeometry(checkpoint);
  const rx = Number(point?.dx || 0) - g.dx;
  const rz = Number(point?.dz || 0) - g.dz;
  if (g.requireAltitudeMatch || g.shape === 'sphere') {
    const centerY = g.shape === 'sphere' ? g.dy : g.dy + g.heightM * 0.5;
    const ry = Number(point?.dy || 0) - centerY;
    return Math.hypot(rx, ry, rz);
  }
  return Math.hypot(rx, rz);
}

/**
 * Computes bounded GPS jitter tolerance in meters (`min(accuracy * 0.5, 4m)`).
 * Calibrated AR/WebXR/preview poses use 0 extra GPS jitter tolerance.
 * @param {{ accuracyM?: number, detectionSource?: string }} params
 * @returns {number}
 */
export function computePositionToleranceMeters({ accuracyM = 0, detectionSource = 'gps' } = {}) {
  const src = String(detectionSource || 'gps').toLowerCase();
  if (src === 'ar_pose' || src === 'webxr' || src === 'preview_sim') return 0;
  const acc = Math.max(0, Number(accuracyM || 0));
  if (!Number.isFinite(acc)) return 0;
  return Math.min(acc * 0.5, 4.0);
}

/**
 * Tests whether a single parcel-local point lies inside a checkpoint zone.
 * @param {{ dx: number, dy?: number, dz: number }} point
 * @param {any} checkpoint
 * @param {{ toleranceM?: number }} [opts]
 * @returns {boolean}
 */
export function isPointInCheckpoint(point, checkpoint, { toleranceM = 0 } = {}) {
  if (!point || !Number.isFinite(Number(point.dx)) || !Number.isFinite(Number(point.dz))) {
    return false;
  }
  const g = normalizeCheckpointGeometry(checkpoint);
  const tol = Math.max(0, Number(toleranceM || 0));
  const px = Number(point.dx);
  const py = Number(point.dy ?? g.dy);
  const pz = Number(point.dz);

  const rx = px - g.dx;
  const rz = pz - g.dz;

  if (g.shape === 'sphere') {
    const r = g.radiusM + tol;
    if (g.requireAltitudeMatch) {
      const ry = py - g.dy;
      return rx * rx + ry * ry + rz * rz <= r * r + 1e-9;
    }
    return rx * rx + rz * rz <= r * r + 1e-9;
  }

  if (g.requireAltitudeMatch) {
    if (py < g.dy - tol || py > g.dy + g.heightM + tol) return false;
  }

  if (g.shape === 'cylinder') {
    const r = g.radiusM + tol;
    return rx * rx + rz * rz <= r * r + 1e-9;
  }

  const { lx, lz } = toCheckpointLocalXZ(rx, rz, g.yawDeg);
  if (g.shape === 'box') {
    return Math.abs(lx) <= g.widthM / 2 + tol + 1e-9 && Math.abs(lz) <= g.depthM / 2 + tol + 1e-9;
  }

  // gate_plane thin slab containment
  const slabHalf = Math.max(MIN_GATE_SLAB_HALF, g.depthM * 0.5) + tol;
  return Math.abs(lx) <= g.widthM / 2 + tol + 1e-9 && Math.abs(lz) <= slabHalf + 1e-9;
}

/**
 * Clips a 1D parametric interval `[tMin, tMax]` against `[minB, maxB]` for Liang-Barsky slab intersection.
 * @param {number} p0
 * @param {number} dp
 * @param {number} minB
 * @param {number} maxB
 * @param {{ tMin: number, tMax: number }} state
 * @returns {boolean}
 */
function clipSlab(p0, dp, minB, maxB, state) {
  if (Math.abs(dp) < 1e-9) {
    return p0 >= minB - 1e-9 && p0 <= maxB + 1e-9;
  }
  let t0 = (minB - p0) / dp;
  let t1 = (maxB - p0) / dp;
  if (t0 > t1) {
    const tmp = t0;
    t0 = t1;
    t1 = tmp;
  }
  if (t0 > state.tMin) state.tMin = t0;
  if (t1 < state.tMax) state.tMax = t1;
  return state.tMin <= state.tMax + 1e-9;
}

/**
 * Tests whether line segment `prevPt -> currPt` crosses or enters a checkpoint zone.
 * Prevents fast walking/running from tunneling through small rings or thin `gate_plane` arches.
 *
 * @param {{ dx: number, dy?: number, dz: number } | null | undefined} prevPt
 * @param {{ dx: number, dy?: number, dz: number }} currPt
 * @param {any} checkpoint
 * @param {{ toleranceM?: number }} [opts]
 * @returns {{ crossed: boolean, t: number, wrongDirection: boolean, direction: 'forward' | 'reverse' | 'inside' | 'none', distanceM: number }}
 */
export function doesSegmentCrossCheckpoint(prevPt, currPt, checkpoint, { toleranceM = 0 } = {}) {
  const g = normalizeCheckpointGeometry(checkpoint);
  const tol = Math.max(0, Number(toleranceM || 0));

  if (!currPt || !Number.isFinite(Number(currPt.dx)) || !Number.isFinite(Number(currPt.dz))) {
    return { crossed: false, t: 1, wrongDirection: false, direction: 'none', distanceM: Infinity };
  }

  const bx = Number(currPt.dx);
  const by = Number(currPt.dy ?? g.dy);
  const bz = Number(currPt.dz);

  const hasPrev = Boolean(
    prevPt && Number.isFinite(Number(prevPt.dx)) && Number.isFinite(Number(prevPt.dz))
  );
  if (!hasPrev) {
    if (g.shape === 'gate_plane' && g.oneWay) {
      return {
        crossed: false,
        t: 1,
        wrongDirection: false,
        direction: 'none',
        distanceM: distanceToCheckpointMeters(currPt, g)
      };
    }
    const inside = isPointInCheckpoint(currPt, g, { toleranceM: tol });
    return {
      crossed: inside,
      t: inside ? 1 : 1,
      wrongDirection: false,
      direction: inside ? 'inside' : 'none',
      distanceM: distanceToCheckpointMeters(currPt, g)
    };
  }

  const ax = Number(prevPt.dx);
  const ay = Number(prevPt.dy ?? by);
  const az = Number(prevPt.dz);
  const segDx = bx - ax;
  const segDy = by - ay;
  const segDz = bz - az;

  if (g.shape === 'gate_plane') {
    const aLoc = toCheckpointLocalXZ(ax - g.dx, az - g.dz, g.yawDeg);
    const bLoc = toCheckpointLocalXZ(bx - g.dx, bz - g.dz, g.yawDeg);
    const dLz = bLoc.lz - aLoc.lz;
    const halfW = g.widthM * 0.5 + tol;

    if (Math.abs(dLz) > 1e-9) {
      const t = -aLoc.lz / dLz;
      if (t >= -1e-9 && t <= 1 + 1e-9) {
        const tc = Math.max(0, Math.min(1, t));
        const hitX = aLoc.lx + tc * (bLoc.lx - aLoc.lx);
        const hitY = ay + tc * segDy;
        const altOk = !g.requireAltitudeMatch || (hitY >= g.dy - tol && hitY <= g.dy + g.heightM + tol);
        if (Math.abs(hitX) <= halfW + 1e-9 && altOk) {
          const isForward = dLz > 0;
          if (g.oneWay && !isForward) {
            return {
              crossed: false,
              t: tc,
              wrongDirection: true,
              direction: 'reverse',
              distanceM: Math.abs(hitX)
            };
          }
          return {
            crossed: true,
            t: tc,
            wrongDirection: false,
            direction: isForward ? 'forward' : 'reverse',
            distanceM: 0
          };
        }
      }
    }

    // Two-way gate also accepts slab crossing/entry (e.g. grazing or standing inside the arch band)
    if (!g.oneWay) {
      const slabHalf = Math.max(MIN_GATE_SLAB_HALF, g.depthM * 0.5) + tol;
      const state = { tMin: 0, tMax: 1 };
      const hitX = clipSlab(aLoc.lx, bLoc.lx - aLoc.lx, -halfW, halfW, state);
      const hitZ = hitX && clipSlab(aLoc.lz, dLz, -slabHalf, slabHalf, state);
      const hitY =
        hitZ &&
        (!g.requireAltitudeMatch || clipSlab(ay, segDy, g.dy - tol, g.dy + g.heightM + tol, state));
      if (hitY) {
        const tc = Math.max(0, Math.min(1, state.tMin));
        return { crossed: true, t: tc, wrongDirection: false, direction: 'inside', distanceM: 0 };
      }
    }

    return {
      crossed: false,
      t: 1,
      wrongDirection: false,
      direction: 'none',
      distanceM: distanceToCheckpointMeters(currPt, g)
    };
  }

  if (g.shape === 'box') {
    const aLoc = toCheckpointLocalXZ(ax - g.dx, az - g.dz, g.yawDeg);
    const bLoc = toCheckpointLocalXZ(bx - g.dx, bz - g.dz, g.yawDeg);
    const halfW = g.widthM * 0.5 + tol;
    const halfD = g.depthM * 0.5 + tol;
    const state = { tMin: 0, tMax: 1 };
    const okX = clipSlab(aLoc.lx, bLoc.lx - aLoc.lx, -halfW, halfW, state);
    const okZ = okX && clipSlab(aLoc.lz, bLoc.lz - aLoc.lz, -halfD, halfD, state);
    const okY =
      okZ &&
      (!g.requireAltitudeMatch || clipSlab(ay, segDy, g.dy - tol, g.dy + g.heightM + tol, state));
    if (okY) {
      return {
        crossed: true,
        t: Math.max(0, Math.min(1, state.tMin)),
        wrongDirection: false,
        direction: 'inside',
        distanceM: 0
      };
    }
    return {
      crossed: false,
      t: 1,
      wrongDirection: false,
      direction: 'none',
      distanceM: distanceToCheckpointMeters(currPt, g)
    };
  }

  if (g.shape === 'sphere' && g.requireAltitudeMatch) {
    const r = g.radiusM + tol;
    const fx = ax - g.dx;
    const fy = ay - g.dy;
    const fz = az - g.dz;
    const lenSq = segDx * segDx + segDy * segDy + segDz * segDz;
    const tClosest = lenSq > 1e-12 ? Math.max(0, Math.min(1, -(fx * segDx + fy * segDy + fz * segDz) / lenSq)) : 0;
    const cx = fx + tClosest * segDx;
    const cy = fy + tClosest * segDy;
    const cz = fz + tClosest * segDz;
    const dist = Math.hypot(cx, cy, cz);
    return {
      crossed: dist <= r + 1e-9,
      t: tClosest,
      wrongDirection: false,
      direction: dist <= r + 1e-9 ? 'inside' : 'none',
      distanceM: Math.max(0, dist - r)
    };
  }

  // cylinder (and 2D-fallback sphere when requireAltitudeMatch is false)
  const r = g.radiusM + tol;
  const altState = { tMin: 0, tMax: 1 };
  if (g.shape === 'cylinder' && g.requireAltitudeMatch) {
    if (!clipSlab(ay, segDy, g.dy - tol, g.dy + g.heightM + tol, altState)) {
      return {
        crossed: false,
        t: 1,
        wrongDirection: false,
        direction: 'none',
        distanceM: distanceToCheckpointMeters(currPt, g)
      };
    }
  }
  const fx = ax - g.dx;
  const fz = az - g.dz;
  const lenSq = segDx * segDx + segDz * segDz;
  const rawT = lenSq > 1e-12 ? -(fx * segDx + fz * segDz) / lenSq : altState.tMin;
  const tClosest = Math.max(altState.tMin, Math.min(altState.tMax, rawT));
  const cx = fx + tClosest * segDx;
  const cz = fz + tClosest * segDz;
  const dist = Math.hypot(cx, cz);
  return {
    crossed: dist <= r + 1e-9,
    t: tClosest,
    wrongDirection: false,
    direction: dist <= r + 1e-9 ? 'inside' : 'none',
    distanceM: Math.max(0, dist - r)
  };
}

/**
 * Evaluates a sequence of chronological local points against a list of checkpoints.
 * Returns crossing events ordered accurately along the user's trajectory `(sampleIndex, t)`.
 *
 * @param {Array<{ dx: number, dy?: number, dz: number, accuracyM?: number, detectionSource?: string, dwellMs?: number, sampledAt?: string, passNonce?: string }>} samples
 * @param {Array<any>} checkpoints
 * @param {{ initialPrevPoint?: { dx: number, dy?: number, dz: number } | null }} [opts]
 */
export function evaluateBatchCrossing(samples, checkpoints, { initialPrevPoint = null } = {}) {
  const hits = [];
  const wrongDirections = [];
  if (!Array.isArray(samples) || samples.length === 0 || !Array.isArray(checkpoints) || checkpoints.length === 0) {
    return { hits, wrongDirections };
  }

  let prev = initialPrevPoint || null;
  for (let i = 0; i < samples.length; i += 1) {
    const curr = samples[i];
    const toleranceM = computePositionToleranceMeters({
      accuracyM: curr.accuracyM,
      detectionSource: curr.detectionSource
    });
    const stepHits = [];
    for (const cp of checkpoints) {
      if (cp.enabled === false || cp.enabled === 0) continue;
      const res = doesSegmentCrossCheckpoint(prev, curr, cp, { toleranceM });
      if (res.crossed) {
        stepHits.push({
          checkpoint: cp,
          sampleIndex: i,
          sample: curr,
          t: res.t,
          direction: res.direction,
          toleranceM
        });
      } else if (res.wrongDirection) {
        wrongDirections.push({
          checkpointId: cp.id,
          label: cp.label,
          sampleIndex: i
        });
      }
    }
    stepHits.sort((a, b) => a.t - b.t || Number(a.checkpoint.sortOrder ?? a.checkpoint.sort_order ?? 0) - Number(b.checkpoint.sortOrder ?? b.checkpoint.sort_order ?? 0));
    for (const h of stepHits) hits.push(h);
    prev = curr;
  }

  return { hits, wrongDirections };
}
