import { VOXEL_STEP } from './constants.mjs';
import {
  getVoxelCellStep,
  normalizeBlockScale,
  roundCoord3,
  snapToVoxelLattice
} from './voxelStroke.mjs';

function dot3(a, b) {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross3(a, b) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x
  };
}

function normalize3(v, fallback = { x: 0, y: 1, z: 0 }) {
  const len = Math.hypot(Number(v?.x) || 0, Number(v?.y) || 0, Number(v?.z) || 0);
  if (len < 1e-6) return { ...fallback };
  return {
    x: (Number(v.x) || 0) / len,
    y: (Number(v.y) || 0) / len,
    z: (Number(v.z) || 0) / len
  };
}

const CARDINAL_PLANE_LABELS = Object.freeze({
  top: 'Top Plane',
  bottom: 'Bottom Plane',
  right: 'Right Wall',
  left: 'Left Wall',
  front: 'Front Wall',
  back: 'Back Wall'
});

/**
 * Resolves a human-readable plane label for any outward block face normal (`±X`, `±Y`, `±Z`).
 */
export function describePencilFacePlane(normal, face = '') {
  const key = String(face || '').trim().toLowerCase();
  if (key && CARDINAL_PLANE_LABELS[key]) return CARDINAL_PLANE_LABELS[key];
  const n = normalize3(normal, { x: 0, y: 1, z: 0 });
  if (Math.abs(n.y) >= Math.abs(n.x) && Math.abs(n.y) >= Math.abs(n.z)) {
    return n.y >= 0 ? 'Top Plane' : 'Bottom Plane';
  }
  if (Math.abs(n.x) >= Math.abs(n.z)) {
    return n.x >= 0 ? 'Right Wall' : 'Left Wall';
  }
  return n.z >= 0 ? 'Front Wall' : 'Back Wall';
}

/**
 * Builds a locked Pencil surface anchor flush with an outward face of an existing block so
 * selecting any 6-direction stacking preview immediately transitions drawing onto that plane.
 */
export function buildPencilPlaneAnchorFromFace({
  parentVoxel,
  normal,
  face = '',
  step = VOXEL_STEP,
  depthM = 1.8
} = {}) {
  if (!parentVoxel || !Number.isFinite(Number(parentVoxel.x))) return null;
  const n = normalize3(normal, { x: 0, y: 1, z: 0 });
  const parentScale = normalizeBlockScale(parentVoxel.scale ?? 1);
  const parentHalf = (step * parentScale) * 0.5;
  const clampedDepth = Number(Math.max(0.45, Math.min(12, Number(depthM) || 1.8)).toFixed(2));
  return {
    x: roundCoord3(Number(parentVoxel.x) + n.x * parentHalf),
    y: roundCoord3(Number(parentVoxel.y) + n.y * parentHalf),
    z: roundCoord3(Number(parentVoxel.z) + n.z * parentHalf),
    nx: roundCoord3(n.x),
    ny: roundCoord3(n.y),
    nz: roundCoord3(n.z),
    depthM: clampedDepth,
    label: describePencilFacePlane(n, face),
    face: String(face || ''),
    source: 'voxel',
    sharpnessScore: 1,
    locked: true
  };
}

/**
 * Builds an orthonormal single-plane coordinate frame for Pencil drawing from a locked surface anchor.
 *
 * Every pixel center placed with Pencil lies strictly on the plane:
 *   (P - origin) · normal === 0
 * where `origin` sits half a voxel cell in front of the selected surface plane.
 *
 * Axis-aligned planes (Floor, Table, cardinal Walls/Faces) snap their normal coordinate
 * directly onto the world voxel lattice; arbitrary angled planes build a clean
 * horizontal/vertical 2D basis `(u, v)` flush with the selected surface.
 */
export function buildLockedPlaneFrame(
  anchor,
  { step = VOXEL_STEP, blockScale = 1 } = {}
) {
  if (!anchor || !anchor.locked) return null;
  const ax = Number(anchor.x);
  const ay = Number(anchor.y);
  const az = Number(anchor.z);
  if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) {
    return null;
  }

  const scale = normalizeBlockScale(blockScale);
  const cellStep = getVoxelCellStep(step, scale);
  const normal = normalize3(
    { x: anchor.nx, y: anchor.ny, z: anchor.nz },
    { x: 0, y: 1, z: 0 }
  );

  const rawCenter = {
    x: ax + normal.x * (cellStep * 0.5),
    y: ay + normal.y * (cellStep * 0.5),
    z: az + normal.z * (cellStep * 0.5)
  };

  let origin;
  let u;
  let v;
  let axisAligned = null;

  if (Math.abs(normal.y) > 0.999) {
    axisAligned = 'y';
    origin = {
      x: 0,
      y: snapToVoxelLattice(rawCenter.y, step, scale),
      z: 0
    };
    u = { x: 1, y: 0, z: 0 };
    v = { x: 0, y: 0, z: 1 };
  } else if (Math.abs(normal.x) > 0.999) {
    axisAligned = 'x';
    origin = {
      x: snapToVoxelLattice(rawCenter.x, step, scale),
      y: 0,
      z: 0
    };
    u = { x: 0, y: 0, z: 1 };
    v = { x: 0, y: 1, z: 0 };
  } else if (Math.abs(normal.z) > 0.999) {
    axisAligned = 'z';
    origin = {
      x: 0,
      y: 0,
      z: snapToVoxelLattice(rawCenter.z, step, scale)
    };
    u = { x: 1, y: 0, z: 0 };
    v = { x: 0, y: 1, z: 0 };
  } else {
    const refUp = Math.abs(normal.y) < 0.92 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    u = normalize3(cross3(refUp, normal), { x: 1, y: 0, z: 0 });
    v = normalize3(cross3(normal, u), { x: 0, y: 1, z: 0 });
    origin = {
      x: roundCoord3(rawCenter.x),
      y: roundCoord3(rawCenter.y),
      z: roundCoord3(rawCenter.z)
    };
  }

  return {
    origin,
    normal,
    u,
    v,
    cellStep,
    scale,
    axisAligned,
    label: String(anchor.label || 'Plane'),
    source: String(anchor.source || 'surface')
  };
}

/**
 * Signed perpendicular distance (in meters) from a 3D point to the locked plane's voxel-center plane.
 */
export function signedDistanceToLockedPlane(point, planeFrame) {
  if (!point || !planeFrame) return Infinity;
  const px = Number(point.x);
  const py = Number(point.y);
  const pz = Number(point.z);
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
    return Infinity;
  }
  return dot3(
    {
      x: px - planeFrame.origin.x,
      y: py - planeFrame.origin.y,
      z: pz - planeFrame.origin.z
    },
    planeFrame.normal
  );
}

/**
 * Returns true iff an existing voxel lies on the currently selected locked plane.
 */
export function isVoxelOnLockedPlane(voxel, planeFrame, { toleranceRatio = 0.52 } = {}) {
  if (!voxel || !planeFrame) return false;
  const dist = Math.abs(signedDistanceToLockedPlane(voxel, planeFrame));
  return dist <= planeFrame.cellStep * toleranceRatio + 0.002;
}

/**
 * Projects any 3D point strictly onto the locked plane's 2D `(u, v)` voxel grid.
 */
export function projectPointOntoLockedPlane(point, planeFrame) {
  if (!point || !planeFrame) return null;
  const rel = {
    x: Number(point.x) - planeFrame.origin.x,
    y: Number(point.y) - planeFrame.origin.y,
    z: Number(point.z) - planeFrame.origin.z
  };
  const step = planeFrame.cellStep;
  const uIndex = Math.round(dot3(rel, planeFrame.u) / step);
  const vIndex = Math.round(dot3(rel, planeFrame.v) / step);
  const uCoord = uIndex * step;
  const vCoord = vIndex * step;

  return {
    x: roundCoord3(planeFrame.origin.x + planeFrame.u.x * uCoord + planeFrame.v.x * vCoord),
    y: roundCoord3(planeFrame.origin.y + planeFrame.u.y * uCoord + planeFrame.v.y * vCoord),
    z: roundCoord3(planeFrame.origin.z + planeFrame.u.z * uCoord + planeFrame.v.z * vCoord),
    uIndex,
    vIndex,
    scale: planeFrame.scale
  };
}

/**
 * Intersects a camera/pointer ray with the locked plane and snaps strictly onto its 2D grid.
 * Returns `null` if the ray is nearly parallel to the plane or out of distance bounds
 * (never silently falls back to placing an off-plane mid-air pixel).
 */
export function projectRayOntoLockedPlane({
  rayOrigin,
  rayDir,
  planeFrame,
  minDistance = 0.25,
  maxDistance = 12.0,
  minCosAngle = 0.045
} = {}) {
  if (!rayOrigin || !rayDir || !planeFrame) return null;
  const dir = normalize3(rayDir, { x: 0, y: 0, z: -1 });
  const denom = dot3(planeFrame.normal, dir);
  if (Math.abs(denom) <= minCosAngle) return null;

  const t =
    dot3(
      {
        x: planeFrame.origin.x - Number(rayOrigin.x),
        y: planeFrame.origin.y - Number(rayOrigin.y),
        z: planeFrame.origin.z - Number(rayOrigin.z)
      },
      planeFrame.normal
    ) / denom;

  if (!Number.isFinite(t) || t < minDistance || t > maxDistance) {
    return null;
  }

  const rawPoint = {
    x: Number(rayOrigin.x) + dir.x * t,
    y: Number(rayOrigin.y) + dir.y * t,
    z: Number(rayOrigin.z) + dir.z * t
  };
  const snapped = projectPointOntoLockedPlane(rawPoint, planeFrame);
  if (!snapped) return null;

  return {
    ...snapped,
    distance: t,
    rawPoint
  };
}

/**
 * Finds an existing voxel on `planeFrame` occupying the same cell as `snappedPoint`.
 */
export function findVoxelAtLockedPlaneCell(voxels, snappedPoint, planeFrame) {
  if (!Array.isArray(voxels) || !snappedPoint || !planeFrame) return null;
  const tol = planeFrame.cellStep * 0.35 + 0.002;
  for (const v of voxels) {
    if (!v || !Number.isFinite(Number(v.x))) continue;
    if (!isVoxelOnLockedPlane(v, planeFrame)) continue;
    if (
      Math.abs(Number(v.x) - snappedPoint.x) <= tol &&
      Math.abs(Number(v.y) - snappedPoint.y) <= tol &&
      Math.abs(Number(v.z) - snappedPoint.z) <= tol
    ) {
      return v;
    }
  }
  return null;
}

/**
 * Computes the 4 unoccupied coplanar neighbor slots (`±u`, `±v`) around `centerPoint`
 * strictly on `planeFrame` (never out-of-plane `±normal` faces).
 */
export function computeLockedPlaneNeighborSlots(centerPoint, voxels, planeFrame) {
  if (!centerPoint || !planeFrame) return [];
  const step = planeFrame.cellStep;
  const list = Array.isArray(voxels) ? voxels : [];
  const dirs = [
    { face: 'plane-right', du: 1, dv: 0 },
    { face: 'plane-left', du: -1, dv: 0 },
    { face: 'plane-up', du: 0, dv: 1 },
    { face: 'plane-down', du: 0, dv: -1 }
  ];

  const slots = [];
  for (const d of dirs) {
    const cx = roundCoord3(
      Number(centerPoint.x) + (planeFrame.u.x * d.du + planeFrame.v.x * d.dv) * step
    );
    const cy = roundCoord3(
      Number(centerPoint.y) + (planeFrame.u.y * d.du + planeFrame.v.y * d.dv) * step
    );
    const cz = roundCoord3(
      Number(centerPoint.z) + (planeFrame.u.z * d.du + planeFrame.v.z * d.dv) * step
    );
    const cand = { x: cx, y: cy, z: cz, scale: planeFrame.scale, face: d.face };
    if (!findVoxelAtLockedPlaneCell(list, cand, planeFrame)) {
      slots.push(cand);
    }
  }
  return slots;
}
