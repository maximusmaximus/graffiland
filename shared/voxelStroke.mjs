import {
  HUMAN_MAX_DRAW_SPAN_METERS,
  MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS,
  VOXEL_STEP
} from './constants.mjs';

export const MIN_BLOCK_SCALE = 0.25;
export const DEFAULT_TOOL_MAX_BLOCK_SCALE = 2;
export const MAX_BLOCK_SCALE = 10;

export function getMaxBlockScaleForTool(tool = 'brush') {
  const clean = String(tool || '').trim().toLowerCase();
  if (clean === 'pencil' || clean === 'pen') {
    return MAX_BLOCK_SCALE;
  }
  return DEFAULT_TOOL_MAX_BLOCK_SCALE;
}

export function normalizeBlockScaleForTool(rawScale = 1, tool = 'brush') {
  return normalizeBlockScale(rawScale, { maxScale: getMaxBlockScaleForTool(tool) });
}

export const BLOCK_SIZE_PRESETS = Object.freeze([
  { id: 's', label: 'S', scale: 0.5, hint: 'Fine · 0.5×' },
  { id: 'm', label: 'M', scale: 1, hint: 'Standard · 1×' },
  { id: 'l', label: 'L', scale: 1.5, hint: 'Large · 1.5×' },
  { id: 'xl', label: 'XL', scale: 2, hint: 'Chunky · 2×' }
]);

export const PENCIL_BLOCK_SIZE_PRESETS = Object.freeze([
  ...BLOCK_SIZE_PRESETS,
  { id: '3x', label: '3×', scale: 3, hint: 'Bold · 3×' },
  { id: '4x', label: '4×', scale: 4, hint: 'Wide · 4×' },
  { id: '6x', label: '6×', scale: 6, hint: 'Mega · 6×' },
  { id: '8x', label: '8×', scale: 8, hint: 'Giant · 8×' },
  { id: '10x', label: '10×', scale: 10, hint: 'Max · 10×' }
]);

export function getBlockSizePresetsForTool(tool = 'brush') {
  const clean = String(tool || '').trim().toLowerCase();
  if (clean === 'pencil' || clean === 'pen') {
    return PENCIL_BLOCK_SIZE_PRESETS;
  }
  return BLOCK_SIZE_PRESETS;
}

export function formatBlockSizeLabel(rawScale = 1) {
  const s = normalizeBlockScale(rawScale);
  const hit = PENCIL_BLOCK_SIZE_PRESETS.find((p) => Math.abs(p.scale - s) < 0.05);
  if (hit) return hit.label;
  const rounded = Number(s.toFixed(1));
  return `${Number.isInteger(rounded) ? rounded : rounded}×`;
}

export const MIN_SPRAYCAN_PX = 1;
export const MAX_SPRAYCAN_PX = 12;
export const DEFAULT_SPRAYCAN_START_PX = 1;
export const DEFAULT_SPRAYCAN_END_PX = 6;
export const DEFAULT_SPRAYCAN_RAMP_METERS = 1.05;
export const SPRAYCAN_VOXEL_SCALE = 0.5;
export const SPRAYCAN_PIXEL_PRESETS = Object.freeze([1, 2, 3, 4, 6, 8, 10, 12]);

/**
 * Normalizes the two Spraycan calligraphy nib pixel sizes and identifies the ordered
 * `(smallPx, bigPx)` pair so every stroke tapers smoothly from small to big.
 */
export function normalizeSpraycanSizes(
  rawStartPx = DEFAULT_SPRAYCAN_START_PX,
  rawEndPx = DEFAULT_SPRAYCAN_END_PX
) {
  const clampPx = (val, fallback) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(MIN_SPRAYCAN_PX, Math.min(MAX_SPRAYCAN_PX, Math.round(n)));
  };
  const startPx = clampPx(rawStartPx, DEFAULT_SPRAYCAN_START_PX);
  const endPx = clampPx(rawEndPx, DEFAULT_SPRAYCAN_END_PX);
  return {
    startPx,
    endPx,
    smallPx: Math.min(startPx, endPx),
    bigPx: Math.max(startPx, endPx)
  };
}

/**
 * Computes the tapered calligraphy width (in nib pixels) at `strokeDistanceM` along a line,
 * smoothly interpolating from the smaller selected pixel size to the larger pixel size.
 */
export function computeSpraycanStrokeWidthPx({
  strokeDistanceM = 0,
  rampDistanceM = DEFAULT_SPRAYCAN_RAMP_METERS,
  startPx = DEFAULT_SPRAYCAN_START_PX,
  endPx = DEFAULT_SPRAYCAN_END_PX
} = {}) {
  const { smallPx, bigPx } = normalizeSpraycanSizes(startPx, endPx);
  const safeRamp = Math.max(0.15, Number(rampDistanceM) || DEFAULT_SPRAYCAN_RAMP_METERS);
  const dist = Math.max(0, Number(strokeDistanceM) || 0);
  const linearT = Math.min(1, dist / safeRamp);
  // Smoothstep curve for graceful calligraphic swell from start size to end size
  const easedT = linearT * linearT * (3 - 2 * linearT);
  return {
    widthPx: Number((smallPx + (bigPx - smallPx) * easedT).toFixed(3)),
    progress: Number(easedT.toFixed(4)),
    smallPx,
    bigPx
  };
}

/**
 * Stamps a calligraphic 3D Spraycan ribbon segment with slight 3D thickness (`thicknessLayers`),
 * tapering smoothly from the smaller selected pixel size at stroke start to the larger size as
 * the stroke extends. Outputs standard face-compatible `{ action: 'add', x, y, z, scale }` voxels.
 */
export function buildCalligraphySpraycanStamp({
  center,
  prevCenter = null,
  startDistanceM = 0,
  rampDistanceM = DEFAULT_SPRAYCAN_RAMP_METERS,
  startPx = DEFAULT_SPRAYCAN_START_PX,
  endPx = DEFAULT_SPRAYCAN_END_PX,
  nibAxis = { x: 0.788, y: 0.616, z: 0 },
  depthAxis = { x: 0, y: 0, z: 1 },
  thicknessLayers = 2,
  step = VOXEL_STEP,
  voxelScale = SPRAYCAN_VOXEL_SCALE,
  maxVoxels = 220
} = {}) {
  if (!center || !Number.isFinite(Number(center.x))) {
    return { path: [], endDistanceM: Math.max(0, Number(startDistanceM) || 0), progress: 0 };
  }
  const vScale = normalizeBlockScale(voxelScale);
  const cellStep = getVoxelCellStep(step, vScale);
  const normVec = (v, fb) => {
    const len = Math.hypot(Number(v?.x) || 0, Number(v?.y) || 0, Number(v?.z) || 0);
    if (len < 1e-6) return fb;
    return {
      x: (Number(v.x) || 0) / len,
      y: (Number(v.y) || 0) / len,
      z: (Number(v.z) || 0) / len
    };
  };
  const nib = normVec(nibAxis, { x: 0.788, y: 0.616, z: 0 });
  const depth = normVec(depthAxis, { x: 0, y: 0, z: 1 });
  const layers = Math.max(1, Math.min(3, Math.round(Number(thicknessLayers) || 2)));
  const budget = Math.max(8, Math.round(Number(maxVoxels) || 220));

  const p0 =
    prevCenter && Number.isFinite(Number(prevCenter.x))
      ? { x: Number(prevCenter.x), y: Number(prevCenter.y), z: Number(prevCenter.z) }
      : { x: Number(center.x), y: Number(center.y), z: Number(center.z) };
  const p1 = { x: Number(center.x), y: Number(center.y), z: Number(center.z) };
  const segLen = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
  const baseDist = Math.max(0, Number(startDistanceM) || 0);
  const samples = Math.max(1, Math.min(28, Math.ceil(segLen / (cellStep * 0.78))));

  const seen = new Set();
  const path = [];
  let lastProgress = 0;

  for (let s = prevCenter ? 1 : 0; s <= samples && path.length < budget; s += 1) {
    const frac = samples > 0 ? s / samples : 1;
    const sx = p0.x + (p1.x - p0.x) * frac;
    const sy = p0.y + (p1.y - p0.y) * frac;
    const sz = p0.z + (p1.z - p0.z) * frac;
    const curDist = baseDist + segLen * frac;
    const taper = computeSpraycanStrokeWidthPx({
      strokeDistanceM: curDist,
      rampDistanceM,
      startPx,
      endPx
    });
    lastProgress = taper.progress;
    const nibCount = Math.max(MIN_SPRAYCAN_PX, Math.min(MAX_SPRAYCAN_PX, Math.round(taper.widthPx)));
    const halfNib = (nibCount - 1) * 0.5;
    const halfDepth = (layers - 1) * 0.5;

    for (let i = 0; i < nibCount && path.length < budget; i += 1) {
      const alongNib = (i - halfNib) * cellStep;
      for (let d = 0; d < layers && path.length < budget; d += 1) {
        const alongDepth = (d - halfDepth) * cellStep;
        const vx = snapToVoxelLattice(sx + nib.x * alongNib + depth.x * alongDepth, step, vScale);
        const vy = snapToVoxelLattice(sy + nib.y * alongNib + depth.y * alongDepth, step, vScale);
        const vz = snapToVoxelLattice(sz + nib.z * alongNib + depth.z * alongDepth, step, vScale);
        const k = coordBucketKey(vx, vy, vz);
        if (seen.has(k)) continue;
        seen.add(k);
        path.push({
          action: 'add',
          x: vx,
          y: vy,
          z: vz,
          scale: vScale
        });
      }
    }
  }

  return {
    path,
    endDistanceM: Number((baseDist + segLen).toFixed(4)),
    progress: lastProgress,
    lastPoint: { x: p1.x, y: p1.y, z: p1.z, scale: vScale }
  };
}

export const STANDARD_COLOR_PRESETS = Object.freeze([
  { name: 'Red', hex: '#ef4444' },
  { name: 'Orange', hex: '#f97316' },
  { name: 'Yellow', hex: '#facc15' },
  { name: 'Green', hex: '#22c55e' },
  { name: 'Cyan', hex: '#00f5d4' },
  { name: 'Sky Blue', hex: '#38bdf8' },
  { name: 'Blue', hex: '#3b82f6' },
  { name: 'Purple', hex: '#8b5cf6' },
  { name: 'Pink', hex: '#ec4899' },
  { name: 'White', hex: '#f8fafc' },
  { name: 'Gray', hex: '#94a3b8' },
  { name: 'Black', hex: '#1e293b' }
]);

export function normalizeBlockScale(rawScale = 1, { maxScale = MAX_BLOCK_SCALE } = {}) {
  const n = Number(rawScale);
  if (!Number.isFinite(n)) return 1;
  const hi = Math.max(MIN_BLOCK_SCALE, Math.min(MAX_BLOCK_SCALE, Number(maxScale) || MAX_BLOCK_SCALE));
  return Math.max(MIN_BLOCK_SCALE, Math.min(hi, Math.round(n * 100) / 100));
}

export function roundCoord3(val) {
  return Math.round(Number(val) * 1000) / 1000;
}

export function getVoxelCellStep(step = VOXEL_STEP, blockScale = 1) {
  return step * normalizeBlockScale(blockScale);
}

export function snapToVoxelLattice(value, step = VOXEL_STEP, blockScale = 1) {
  const cellStep = getVoxelCellStep(step, blockScale);
  return roundCoord3(Math.round(Number(value) / cellStep) * cellStep);
}

export function snapPointToVoxelLattice(point, step = VOXEL_STEP, blockScale = 1) {
  const scale = normalizeBlockScale(blockScale);
  return {
    x: snapToVoxelLattice(point.x, step, scale),
    y: snapToVoxelLattice(point.y, step, scale),
    z: snapToVoxelLattice(point.z, step, scale),
    scale
  };
}

/**
 * Generates a strictly 6-connected (face-adjacent) 3D voxel path from `fromPoint` to `toPoint`
 * using 3D Amanatides-Woo face-stepping traversal.
 *
 * Every consecutive voxel in the returned `path` (starting from `fromPoint`) advances by
 * exactly +/- 1 cell along a SINGLE axis (X, Y, or Z), guaranteeing that lines and curves
 * NEVER break apart or leave diagonal corner-only gaps.
 */
export function buildConnectedVoxelPath(
  fromPoint,
  toPoint,
  { step = VOXEL_STEP, blockScale = 1, maxSteps = 96 } = {}
) {
  const scale = normalizeBlockScale(blockScale);
  const cellStep = getVoxelCellStep(step, scale);
  if (!toPoint || !Number.isFinite(Number(toPoint.x))) {
    return { path: [], lastPoint: fromPoint || null };
  }

  const endIdxX = Math.round(Number(toPoint.x) / cellStep);
  const endIdxY = Math.round(Number(toPoint.y) / cellStep);
  const endIdxZ = Math.round(Number(toPoint.z) / cellStep);

  if (!fromPoint || !Number.isFinite(Number(fromPoint.x))) {
    const first = {
      action: 'add',
      x: roundCoord3(endIdxX * cellStep),
      y: roundCoord3(endIdxY * cellStep),
      z: roundCoord3(endIdxZ * cellStep),
      scale
    };
    return { path: [first], lastPoint: { x: first.x, y: first.y, z: first.z, scale } };
  }

  let curX = Math.round(Number(fromPoint.x) / cellStep);
  let curY = Math.round(Number(fromPoint.y) / cellStep);
  let curZ = Math.round(Number(fromPoint.z) / cellStep);

  const dx = endIdxX - curX;
  const dy = endIdxY - curY;
  const dz = endIdxZ - curZ;
  const totalSteps = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);

  if (totalSteps === 0) {
    return {
      path: [],
      lastPoint: {
        x: roundCoord3(curX * cellStep),
        y: roundCoord3(curY * cellStep),
        z: roundCoord3(curZ * cellStep),
        scale
      }
    };
  }

  const stepX = dx === 0 ? 0 : dx > 0 ? 1 : -1;
  const stepY = dy === 0 ? 0 : dy > 0 ? 1 : -1;
  const stepZ = dz === 0 ? 0 : dz > 0 ? 1 : -1;

  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  const absZ = Math.abs(dz);

  const tDeltaX = absX > 0 ? 1 / absX : Infinity;
  const tDeltaY = absY > 0 ? 1 / absY : Infinity;
  const tDeltaZ = absZ > 0 ? 1 / absZ : Infinity;

  let tMaxX = absX > 0 ? 0.5 / absX : Infinity;
  let tMaxY = absY > 0 ? 0.5 / absY : Infinity;
  let tMaxZ = absZ > 0 ? 0.5 / absZ : Infinity;

  const limit = Math.min(Math.max(1, Number(maxSteps) || 96), totalSteps);
  const path = [];

  for (let i = 0; i < limit; i += 1) {
    // Advance strictly ONE axis per step so every consecutive voxel shares a full face
    if (tMaxX <= tMaxY && tMaxX <= tMaxZ && curX !== endIdxX) {
      curX += stepX;
      tMaxX += tDeltaX;
    } else if (tMaxY <= tMaxX && tMaxY <= tMaxZ && curY !== endIdxY) {
      curY += stepY;
      tMaxY += tDeltaY;
    } else if (curZ !== endIdxZ) {
      curZ += stepZ;
      tMaxZ += tDeltaZ;
    } else if (curX !== endIdxX) {
      curX += stepX;
      tMaxX += tDeltaX;
    } else if (curY !== endIdxY) {
      curY += stepY;
      tMaxY += tDeltaY;
    } else {
      break;
    }

    path.push({
      action: 'add',
      x: roundCoord3(curX * cellStep),
      y: roundCoord3(curY * cellStep),
      z: roundCoord3(curZ * cellStep),
      scale
    });
  }

  const last = path[path.length - 1];
  return {
    path,
    lastPoint: last
      ? { x: last.x, y: last.y, z: last.z, scale }
      : {
          x: roundCoord3(curX * cellStep),
          y: roundCoord3(curY * cellStep),
          z: roundCoord3(curZ * cellStep),
          scale
        }
  };
}

/**
 * Generates a sophisticated, silky 3D curved voxel ribbon using quadratic midpoint spline
 * interpolation across recent stroke control points (`prevAnchor -> prevControl -> targetPoint`),
 * while guaranteeing strict 6-connected face-adjacency and extended line reach (`maxSteps = 256`).
 *
 * Unlike straight point-to-point stepping, sweeping the phone smoothly through 3D space
 * (or walking along a wall/courtyard) produces flowing continuous arcs that extend much further
 * per frame without stalling, stair-stepping, or breaking apart.
 */
export function buildSmoothSplineVoxelPath(
  fromVoxelPoint,
  targetPoint,
  {
    controlPoint = null,
    step = VOXEL_STEP,
    blockScale = 1,
    maxSteps = 256
  } = {}
) {
  const scale = normalizeBlockScale(blockScale);
  const cellStep = getVoxelCellStep(step, scale);
  const totalBudget = Math.max(1, Number(maxSteps) || 256);

  if (!targetPoint || !Number.isFinite(Number(targetPoint.x))) {
    return { path: [], lastPoint: fromVoxelPoint || null };
  }

  if (!fromVoxelPoint || !Number.isFinite(Number(fromVoxelPoint.x))) {
    return buildConnectedVoxelPath(null, targetPoint, {
      step,
      blockScale: scale,
      maxSteps: totalBudget
    });
  }

  // If no curve control point or the bend is nearly straight/short, direct Amanatides-Woo stepping is optimal
  const directDist = Math.hypot(
    Number(targetPoint.x) - Number(fromVoxelPoint.x),
    Number(targetPoint.y) - Number(fromVoxelPoint.y),
    Number(targetPoint.z) - Number(fromVoxelPoint.z)
  );
  if (!controlPoint || !Number.isFinite(Number(controlPoint.x)) || directDist < cellStep * 2.2) {
    return buildConnectedVoxelPath(fromVoxelPoint, targetPoint, {
      step,
      blockScale: scale,
      maxSteps: totalBudget
    });
  }

  // Evaluate quadratic Bezier P0 (from) -> P1 (control) -> P2 (target) at adaptive chord subdivisions
  const p0x = Number(fromVoxelPoint.x);
  const p0y = Number(fromVoxelPoint.y);
  const p0z = Number(fromVoxelPoint.z);
  const p1x = Number(controlPoint.x);
  const p1y = Number(controlPoint.y);
  const p1z = Number(controlPoint.z);
  const p2x = Number(targetPoint.x);
  const p2y = Number(targetPoint.y);
  const p2z = Number(targetPoint.z);

  const chordLen =
    Math.hypot(p1x - p0x, p1y - p0y, p1z - p0z) + Math.hypot(p2x - p1x, p2y - p1y, p2z - p1z);
  const segments = Math.max(2, Math.min(12, Math.ceil(chordLen / (cellStep * 2.5))));

  let cursor = fromVoxelPoint;
  const combined = [];
  let remaining = totalBudget;

  for (let i = 1; i <= segments && remaining > 0; i += 1) {
    const t = i / segments;
    const inv = 1 - t;
    const wp = {
      x: inv * inv * p0x + 2 * inv * t * p1x + t * t * p2x,
      y: inv * inv * p0y + 2 * inv * t * p1y + t * t * p2y,
      z: inv * inv * p0z + 2 * inv * t * p1z + t * t * p2z
    };
    const segRes = buildConnectedVoxelPath(cursor, wp, {
      step,
      blockScale: scale,
      maxSteps: remaining
    });
    if (segRes.path.length > 0) {
      for (const v of segRes.path) combined.push(v);
      remaining -= segRes.path.length;
    }
    cursor = segRes.lastPoint || cursor;
  }

  return {
    path: combined,
    lastPoint: cursor
  };
}

/**
 * Verifies that two voxel positions are strictly face-adjacent (Manhattan distance === 1 cell).
 */
export function areVoxelsFaceConnected(a, b, { step = VOXEL_STEP, blockScale = 1 } = {}) {
  if (!a || !b) return false;
  const cellStep = getVoxelCellStep(step, blockScale);
  const dx = Math.abs(Math.round(Number(a.x) / cellStep) - Math.round(Number(b.x) / cellStep));
  const dy = Math.abs(Math.round(Number(a.y) / cellStep) - Math.round(Number(b.y) / cellStep));
  const dz = Math.abs(Math.round(Number(a.z) / cellStep) - Math.round(Number(b.z) / cellStep));
  return dx + dy + dz === 1;
}

const CARDINAL_FACES = Object.freeze([
  { face: 'top', nx: 0, ny: 1, nz: 0 },
  { face: 'bottom', nx: 0, ny: -1, nz: 0 },
  { face: 'right', nx: 1, ny: 0, nz: 0 },
  { face: 'left', nx: -1, ny: 0, nz: 0 },
  { face: 'front', nx: 0, ny: 0, nz: 1 },
  { face: 'back', nx: 0, ny: 0, nz: -1 }
]);

function coordBucketKey(x, y, z) {
  return `${Math.round(Number(x) * 1000)},${Math.round(Number(y) * 1000)},${Math.round(Number(z) * 1000)}`;
}

/**
 * Computes empty face-adjacent candidate spaces around placed voxels so users can tilt/move
 * their phone up or sideways around existing blocks to select potential stacking slots easily.
 */
export function computeAdjacentCandidateSlots(
  voxels,
  { step = VOXEL_STEP, blockScale = 1, aroundVoxel = null } = {}
) {
  if (!Array.isArray(voxels) || voxels.length === 0) return [];
  const activeScale = normalizeBlockScale(blockScale);
  const occupiedKeys = new Set();
  for (const v of voxels) {
    if (!v || !Number.isFinite(Number(v.x))) continue;
    occupiedKeys.add(coordBucketKey(v.x, v.y, v.z));
  }

  const sourceList = aroundVoxel ? [aroundVoxel] : voxels;
  const seenCandidates = new Set();
  const candidates = [];

  for (const v of sourceList) {
    if (!v || !Number.isFinite(Number(v.x))) continue;
    const vScale = normalizeBlockScale(v.scale ?? 1);
    const stepOut = step * ((vScale + activeScale) * 0.5);
    for (const dir of CARDINAL_FACES) {
      const cx = roundCoord3(Number(v.x) + dir.nx * stepOut);
      const cy = roundCoord3(Number(v.y) + dir.ny * stepOut);
      const cz = roundCoord3(Number(v.z) + dir.nz * stepOut);
      const cKey = coordBucketKey(cx, cy, cz);
      if (occupiedKeys.has(cKey) || seenCandidates.has(cKey)) continue;

      // Reject slots that physically overlap another mixed-scale placed block
      let overlaps = false;
      for (const existing of voxels) {
        if (!existing || !Number.isFinite(Number(existing.x))) continue;
        const minSep = step * ((normalizeBlockScale(existing.scale ?? 1) + activeScale) * 0.42);
        if (
          Math.abs(cx - Number(existing.x)) < minSep &&
          Math.abs(cy - Number(existing.y)) < minSep &&
          Math.abs(cz - Number(existing.z)) < minSep
        ) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;

      seenCandidates.add(cKey);
      candidates.push({
        x: cx,
        y: cy,
        z: cz,
        scale: activeScale,
        face: dir.face,
        nx: dir.nx,
        ny: dir.ny,
        nz: dir.nz,
        parentVoxel: v
      });
    }
  }
  return candidates;
}

/**
 * Selects the closest empty face-adjacent space around placed blocks along a camera/pointer ray,
 * enabling effortless upward/sideways phone movement to pick stacking spaces around existing blocks.
 */
export function findBestAdjacentVoxelSlot({
  rayOrigin,
  rayDir,
  voxels,
  step = VOXEL_STEP,
  blockScale = 1,
  maxDistance = 12
} = {}) {
  if (!rayOrigin || !rayDir || !Array.isArray(voxels) || voxels.length === 0) return null;
  const dirLen = Math.hypot(Number(rayDir.x) || 0, Number(rayDir.y) || 0, Number(rayDir.z) || 0);
  if (dirLen < 1e-6) return null;
  const dx = Number(rayDir.x) / dirLen;
  const dy = Number(rayDir.y) / dirLen;
  const dz = Number(rayDir.z) / dirLen;
  const ox = Number(rayOrigin.x) || 0;
  const oy = Number(rayOrigin.y) || 0;
  const oz = Number(rayOrigin.z) || 0;

  const activeScale = normalizeBlockScale(blockScale);
  const cellStep = getVoxelCellStep(step, activeScale);

  // Pre-filter placed voxels near the ray for O(1) fast candidate generation on large builds
  const relevantVoxels = [];
  for (const v of voxels) {
    if (!v || !Number.isFinite(Number(v.x))) continue;
    const vx = Number(v.x) - ox;
    const vy = Number(v.y) - oy;
    const vz = Number(v.z) - oz;
    const t = vx * dx + vy * dy + vz * dz;
    if (t < 0.05 || t > maxDistance) continue;
    const px = vx - dx * t;
    const py = vy - dy * t;
    const pz = vz - dz * t;
    const perp = Math.hypot(px, py, pz);
    const broadRadius = Math.max(cellStep * 3.6, Math.min(cellStep * 5.5, t * 0.22));
    if (perp <= broadRadius) {
      relevantVoxels.push(v);
    }
  }
  if (relevantVoxels.length === 0) return null;

  // Check occupancy against ALL voxels, generate candidates only from ray-nearby voxels
  const occupiedKeys = new Set();
  for (const v of voxels) {
    if (v && Number.isFinite(Number(v.x))) {
      occupiedKeys.add(coordBucketKey(v.x, v.y, v.z));
    }
  }

  const seenCandidates = new Set();
  let best = null;
  let bestScore = Infinity;

  for (const v of relevantVoxels) {
    const vScale = normalizeBlockScale(v.scale ?? 1);
    const stepOut = step * ((vScale + activeScale) * 0.5);
    for (const dir of CARDINAL_FACES) {
      const cx = roundCoord3(Number(v.x) + dir.nx * stepOut);
      const cy = roundCoord3(Number(v.y) + dir.ny * stepOut);
      const cz = roundCoord3(Number(v.z) + dir.nz * stepOut);
      const cKey = coordBucketKey(cx, cy, cz);
      if (occupiedKeys.has(cKey) || seenCandidates.has(cKey)) continue;
      seenCandidates.add(cKey);

      const vx = cx - ox;
      const vy = cy - oy;
      const vz = cz - oz;
      const t = vx * dx + vy * dy + vz * dz;
      if (t < 0.15 || t > maxDistance) continue;

      const px = vx - dx * t;
      const py = vy - dy * t;
      const pz = vz - dz * t;
      const perpDist = Math.hypot(px, py, pz);
      const captureRadius = Math.max(cellStep * 1.18, Math.min(cellStep * 2.45, t * 0.095));
      if (perpDist > captureRadius) continue;

      // Reject physical overlap with any nearby placed voxel
      let overlaps = false;
      for (const existing of relevantVoxels) {
        const minSep = step * ((normalizeBlockScale(existing.scale ?? 1) + activeScale) * 0.42);
        if (
          Math.abs(cx - Number(existing.x)) < minSep &&
          Math.abs(cy - Number(existing.y)) < minSep &&
          Math.abs(cz - Number(existing.z)) < minSep
        ) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;

      // Primary metric: tight alignment to aim ray; gentle tie-breaker favors front-facing closer slot
      const score = perpDist + t * 0.004;
      if (score < bestScore) {
        bestScore = score;
        best = {
          x: cx,
          y: cy,
          z: cz,
          scale: activeScale,
          face: dir.face,
          nx: dir.nx,
          ny: dir.ny,
          nz: dir.nz,
          parentVoxel: v,
          perpDist,
          rayDistance: t
        };
      }
    }
  }

  if (!best) return null;
  const nearbySlots = computeAdjacentCandidateSlots(voxels, {
    step,
    blockScale: activeScale,
    aroundVoxel: best.parentVoxel
  }).filter((s) => coordBucketKey(s.x, s.y, s.z) !== coordBucketKey(best.x, best.y, best.z));

  return {
    ...best,
    nearbySlots
  };
}

/**
 * Velocity-adaptive exponential smoothing for fluid spray-can 3D brush strokes.
 * Filters small hand tremor during slow curves while staying crisp and responsive on fast arcs.
 * When optional camera context (`cameraPosition`, `prevPitchRad`, `curPitchRad`) is supplied,
 * tilting the phone upward quickly strongly throttles how fast the line extends radially away
 * from the user so strokes never shoot wildly off into the distance.
 */
export function advanceFluidSprayPoint(
  prevPoint,
  rawPoint,
  {
    dtMs = 16.67,
    cellStep = VOXEL_STEP,
    cameraPosition = null,
    prevPitchRad = null,
    curPitchRad = null
  } = {}
) {
  if (!rawPoint || !Number.isFinite(Number(rawPoint.x))) return prevPoint || null;
  const rx = Number(rawPoint.x);
  const ry = Number(rawPoint.y);
  const rz = Number(rawPoint.z);
  if (!prevPoint || !Number.isFinite(Number(prevPoint.x))) {
    return { x: rx, y: ry, z: rz };
  }
  const px = Number(prevPoint.x);
  const py = Number(prevPoint.y);
  const pz = Number(prevPoint.z);
  const safeCell = Math.max(0.01, Number(cellStep) || VOXEL_STEP);
  const safeDtMs = Math.max(4, Math.min(80, Number(dtMs) || 16.67));
  const dtSec = safeDtMs / 1000;

  // Dampen fast upward phone tilts so drawing lines away into the distance happens much slower.
  let targetX = rx;
  let targetY = ry;
  let targetZ = rz;
  let upwardTiltBrake = 0; // [0..1] where 1 = rapid upward tilt

  const hasCam =
    cameraPosition &&
    Number.isFinite(Number(cameraPosition.x)) &&
    Number.isFinite(Number(cameraPosition.y)) &&
    Number.isFinite(Number(cameraPosition.z));

  if (Number.isFinite(Number(prevPitchRad)) && Number.isFinite(Number(curPitchRad))) {
    const upwardPitchDelta = Number(curPitchRad) - Number(prevPitchRad);
    const upwardPitchRate = upwardPitchDelta / dtSec; // rad/s (+ means tilting phone upward)
    if (upwardPitchRate > 0.15) {
      // Smoothly ramp brake from 0 at 0.15 rad/s (~8.5 deg/s) to 1.0 at 1.4 rad/s (~80 deg/s)
      upwardTiltBrake = Math.max(0, Math.min(1, (upwardPitchRate - 0.15) / 1.25));
    }
  }

  if (hasCam) {
    const cx = Number(cameraPosition.x);
    const cy = Number(cameraPosition.y);
    const cz = Number(cameraPosition.z);
    const prevDx = px - cx;
    const prevDy = py - cy;
    const prevDz = pz - cz;
    const prevRadial = Math.hypot(prevDx, prevDy, prevDz);

    const rawDx = rx - cx;
    const rawDy = ry - cy;
    const rawDz = rz - cz;
    const rawRadial = Math.hypot(rawDx, rawDy, rawDz);
    const radialAwayDelta = rawRadial - prevRadial;

    // Detect shooting away into the distance (e.g., tilting up along a floor plane or rapid pitch-up)
    if (radialAwayDelta > 0 && rawRadial > 1e-4) {
      // Even modest upward tilt or large radial jump away from camera gets smoothly throttled
      const radialJumpFactor = Math.max(0, Math.min(1, (radialAwayDelta - safeCell * 1.5) / 0.6));
      const effectiveBrake = Math.max(upwardTiltBrake, radialJumpFactor * (ry > py ? 0.85 : 0.45));
      if (effectiveBrake > 0.05) {
        // Max speed moving away from user: slows down to ~0.38 m/s on fast upward tilts
        const maxAwaySpeedMps = 2.2 - effectiveBrake * 1.82;
        const maxAwayStep = Math.max(safeCell * 0.35, maxAwaySpeedMps * dtSec);
        if (radialAwayDelta > maxAwayStep) {
          const clampedRadial = prevRadial + maxAwayStep;
          const scale = clampedRadial / rawRadial;
          targetX = cx + rawDx * scale;
          targetY = cy + rawDy * scale;
          targetZ = cz + rawDz * scale;
        }
      }
    }
  }

  const dist = Math.hypot(targetX - px, targetY - py, targetZ - pz);

  // Smooth slowly on fine details (~0.36), tighten rapidly up to ~0.86 on fast graffiti sweeps,
  // but gently slow alpha when rapidly tilting upward so lines don't whip far away
  const speedRatio = Math.max(0, Math.min(1, (dist - safeCell * 0.5) / (safeCell * 3.0)));
  let baseAlpha = 0.36 + speedRatio * 0.5;
  if (upwardTiltBrake > 0.05 && targetY >= py - safeCell * 0.25) {
    baseAlpha *= 1 - upwardTiltBrake * 0.72; // slows down to ~28% speed on quick upward flick
  }
  const frameScale = Math.max(0.4, Math.min(3.0, safeDtMs / 16.67));
  const alpha = 1 - Math.pow(1 - Math.max(0.06, Math.min(0.95, baseAlpha)), frameScale);

  return {
    x: px + (targetX - px) * alpha,
    y: py + (targetY - py) * alpha,
    z: pz + (targetZ - pz) * alpha
  };
}

/**
 * Measures the physical horizontal footprint (width X, depth Z, and height Y in meters)
 * of a voxel list, including individual block extents and optional uniform transform scale/rotation.
 */
export function measureVoxelHorizontalFootprint(
  voxels,
  {
    step = VOXEL_STEP,
    scale = 1,
    rotYDeg = 0,
    rotZDeg = 0,
    pivot = null,
    maxSpanMeters = HUMAN_MAX_DRAW_SPAN_METERS
  } = {}
) {
  if (!Array.isArray(voxels) || voxels.length === 0) {
    return {
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      minZ: 0,
      maxZ: 0,
      widthMeters: 0,
      heightMeters: 0,
      depthMeters: 0,
      exceedsLimit: false
    };
  }

  const uniformScale = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  const radY = ((Number(rotYDeg) || 0) * Math.PI) / 180;
  const radZ = ((Number(rotZDeg) || 0) * Math.PI) / 180;
  const cosY = Math.cos(radY);
  const sinY = Math.sin(radY);
  const cosZ = Math.cos(radZ);
  const sinZ = Math.sin(radZ);
  const px = Number(pivot?.x || 0);
  const py = Number(pivot?.y || 0);
  const pz = Number(pivot?.z || 0);

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const v of voxels) {
    const vx = Number(v?.x);
    const vy = Number(v?.y);
    const vz = Number(v?.z);
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) continue;
    const dx = (vx - px) * uniformScale;
    const dy = (vy - py) * uniformScale;
    const dz = (vz - pz) * uniformScale;
    // Euler YXZ with X=0 applies Z rotation first, then Y rotation (exact match to THREE.Euler(0, radY, radZ, 'YXZ'))
    const x1 = dx * cosZ - dy * sinZ;
    const y1 = dx * sinZ + dy * cosZ;
    const rx = px + x1 * cosY + dz * sinY;
    const ry = py + y1;
    const rz = pz - x1 * sinY + dz * cosY;
    const bakedBlockScale = normalizeBlockScale(normalizeBlockScale(v?.scale ?? 1) * uniformScale);
    const half = (step * bakedBlockScale) * 0.5;
    if (rx - half < minX) minX = rx - half;
    if (rx + half > maxX) maxX = rx + half;
    if (ry - half < minY) minY = ry - half;
    if (ry + half > maxY) maxY = ry + half;
    if (rz - half < minZ) minZ = rz - half;
    if (rz + half > maxZ) maxZ = rz + half;
  }

  if (!Number.isFinite(minX)) {
    return {
      minX: 0,
      maxX: 0,
      minY: 0,
      maxY: 0,
      minZ: 0,
      maxZ: 0,
      widthMeters: 0,
      heightMeters: 0,
      depthMeters: 0,
      exceedsLimit: false
    };
  }

  const widthMeters = Math.max(0, Math.round((maxX - minX) * 10000) / 10000);
  const heightMeters = Math.max(0, Math.round((maxY - minY) * 10000) / 10000);
  const depthMeters = Math.max(0, Math.round((maxZ - minZ) * 10000) / 10000);
  const limit = Number(maxSpanMeters) > 0 ? Number(maxSpanMeters) : HUMAN_MAX_DRAW_SPAN_METERS;

  return {
    minX,
    maxX,
    minY,
    maxY,
    minZ,
    maxZ,
    widthMeters,
    heightMeters,
    depthMeters,
    exceedsLimit: widthMeters > limit + 1e-4 || depthMeters > limit + 1e-4
  };
}

/**
 * Computes the maximum uniform transform scale (within [minScale, maxScale]) that keeps
 * a human voxel sculpture strictly inside the 250ft x 250ft (76.2m x 76.2m) drawing footprint.
 */
export function computeMaxHumanDrawScale(
  voxels,
  {
    step = VOXEL_STEP,
    rotYDeg = 0,
    rotZDeg = 0,
    pivot = null,
    maxSpanMeters = HUMAN_MAX_DRAW_SPAN_METERS,
    minScale = 0.25,
    maxScale = 2
  } = {}
) {
  if (!Array.isArray(voxels) || voxels.length === 0) return maxScale;
  const atMax = measureVoxelHorizontalFootprint(voxels, {
    step,
    scale: maxScale,
    rotYDeg,
    rotZDeg,
    pivot,
    maxSpanMeters
  });
  if (!atMax.exceedsLimit) return maxScale;

  let lo = minScale;
  let hi = maxScale;
  for (let i = 0; i < 20; i += 1) {
    const mid = (lo + hi) * 0.5;
    const probe = measureVoxelHorizontalFootprint(voxels, {
      step,
      scale: mid,
      rotYDeg,
      rotZDeg,
      pivot,
      maxSpanMeters
    });
    if (probe.exceedsLimit) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return Math.max(minScale, Math.floor(lo * 1000) / 1000);
}

/**
 * Resolves the active 3D drawing origin used to enforce the 10 ft max line distance:
 * 1) User-set surface origin (`surfaceAnchor`), if present.
 * 2) Device origin captured at the start of the current continuous stroke (`strokeDeviceOrigin`).
 * 3) Live device/camera position (`cameraPosition`).
 */
export function resolveDrawOriginPoint({
  surfaceAnchor = null,
  strokeDeviceOrigin = null,
  cameraPosition = null
} = {}) {
  const toPoint = (raw, source) => {
    if (!raw) return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    const z = Number(raw.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return { x, y, z, source };
  };
  return (
    toPoint(surfaceAnchor, 'surface_anchor') ||
    toPoint(strokeDeviceOrigin, 'device_origin') ||
    toPoint(cameraPosition, 'device_origin') ||
    null
  );
}

export function distanceFromDrawOrigin(point, originPoint) {
  if (!point || !originPoint) return 0;
  const dx = Number(point.x) - Number(originPoint.x);
  const dy = Number(point.y) - Number(originPoint.y);
  const dz = Number(point.z) - Number(originPoint.z);
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) return Infinity;
  return Math.hypot(dx, dy, dz);
}

export function isWithinDrawOriginRadius(
  point,
  originPoint,
  maxRadiusMeters = MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS
) {
  if (!point || !originPoint) return true;
  const limit = Number(maxRadiusMeters) > 0 ? Number(maxRadiusMeters) : MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS;
  return distanceFromDrawOrigin(point, originPoint) <= limit + 1e-4;
}

/**
 * Clamps a 3D point radially back onto the sphere of radius `maxRadiusMeters` around `originPoint`.
 * When `originPoint` lies on a locked surface plane, radial scaling preserves the exact plane.
 */
export function clampPointToDrawOriginRadius(
  point,
  originPoint,
  maxRadiusMeters = MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS
) {
  const limit = Number(maxRadiusMeters) > 0 ? Number(maxRadiusMeters) : MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS;
  if (!point || !originPoint) {
    return {
      x: Number(point?.x) || 0,
      y: Number(point?.y) || 0,
      z: Number(point?.z) || 0,
      clamped: false,
      distanceMeters: 0
    };
  }
  const dx = Number(point.x) - Number(originPoint.x);
  const dy = Number(point.y) - Number(originPoint.y);
  const dz = Number(point.z) - Number(originPoint.z);
  const dist = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(dist) || dist <= limit + 1e-4) {
    return {
      x: Number(point.x),
      y: Number(point.y),
      z: Number(point.z),
      clamped: false,
      distanceMeters: Number.isFinite(dist) ? dist : 0
    };
  }
  const s = limit / dist;
  return {
    x: Number(originPoint.x) + dx * s,
    y: Number(originPoint.y) + dy * s,
    z: Number(originPoint.z) + dz * s,
    clamped: true,
    distanceMeters: dist
  };
}

/**
 * Walks a connected 3D voxel stroke sequentially and stops cleanly at the exact 10 ft radius
 * boundary around `originPoint` so a single line can never extend past `maxRadiusMeters`.
 */
export function filterStrokeByOriginRadius({
  pathPoints = [],
  originPoint = null,
  maxRadiusMeters = MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS
} = {}) {
  const list = Array.isArray(pathPoints) ? pathPoints : [];
  if (!originPoint || list.length === 0) {
    const last = list.length > 0 ? list[list.length - 1] : null;
    return {
      allowed: list,
      lastAllowedPoint: last ? { x: last.x, y: last.y, z: last.z, scale: last.scale } : null,
      limitReached: false
    };
  }

  const limit = Number(maxRadiusMeters) > 0 ? Number(maxRadiusMeters) : MAX_DRAW_DISTANCE_FROM_ORIGIN_METERS;
  const allowed = [];
  let limitReached = false;

  for (const pt of list) {
    if (!pt || !Number.isFinite(Number(pt.x))) continue;
    if (distanceFromDrawOrigin(pt, originPoint) > limit + 1e-4) {
      limitReached = true;
      break;
    }
    allowed.push(pt);
  }

  const last = allowed.length > 0 ? allowed[allowed.length - 1] : null;
  return {
    allowed,
    lastAllowedPoint: last ? { x: last.x, y: last.y, z: last.z, scale: last.scale } : null,
    limitReached
  };
}
