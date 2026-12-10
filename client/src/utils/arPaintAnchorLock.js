export const MIN_STABLE_SURFACE_LOCK_DEPTH_M = 0.5;
export const MAX_STABLE_SURFACE_LOCK_DEPTH_M = 3.6;
export const MAX_LOCKED_BRUSH_PLANE_DIST_M = 4.2;
export const DEFAULT_STROKE_BREAK_JUMP_M = 1.25;

/**
 * Clamps auto-detected painting surface depth to a comfortable physical reach so
 * shallow floor/ledge taps cannot silently push reachMeters out to 5–12 m.
 */
export function clampStableSurfaceDepth(rawDepthM, fallback = 1.8) {
  const safeFallback = Number.isFinite(Number(fallback)) ? Number(fallback) : 1.8;
  const n = Number(rawDepthM);
  const candidate = Number.isFinite(n) && n > 0 ? n : safeFallback;
  const clamped = Math.max(
    MIN_STABLE_SURFACE_LOCK_DEPTH_M,
    Math.min(MAX_STABLE_SURFACE_LOCK_DEPTH_M, candidate)
  );
  return Math.round(clamped * 100) / 100;
}

/**
 * Determines whether monocular optical-flow VIO should translate the non-WebXR camera
 * during `renderFrame`. Once the user is actively holding a draw tool, standing still,
 * or has already placed voxels for the current artwork, monocular VIO stays paused so
 * rotational parallax / accelerometer noise cannot slide or rescale the painting area.
 */
export function shouldRunMonocularDrawVio({
  mode,
  isViewingMode = false,
  isPainting = false,
  hasPlacedVoxels = false,
  isActivelyWalking = false,
  allowWalkWhilePainting = false
} = {}) {
  if (isViewingMode || mode !== 'draw') return false;
  if (allowWalkWhilePainting) return true;
  return Boolean(!isPainting && !hasPlacedVoxels && isActivelyWalking);
}

/**
 * Converts an AI quest plinth slot (`{ dx, dy, dz, label, depthM }`) into the flat
 * locked surfaceAnchor format consumed by `useVoxelBrush`, `buildLockedPlaneFrame`, and
 * `resolveLockedBrushPlanePoint`.
 */
export function buildPlinthSurfaceAnchor(slot) {
  return {
    x: Number(slot?.dx) || 0,
    y: Number(slot?.dy) || 0,
    z: Number(slot?.dz) || 0,
    nx: 0,
    ny: 1,
    nz: 0,
    depthM: clampStableSurfaceDepth(slot?.depthM ?? 1.5, 1.5),
    label: String(slot?.label || 'AI Plinth'),
    source: 'plinth',
    sharpnessScore: 1,
    locked: true
  };
}

/**
 * Smoothly intersects a brush/spraycan ray with a locked surface plane.
 *
 * Inside the natural painting reach cone (`0.35 m .. softStart`), the returned point lies
 * flush on the locked plane offset outward by half a voxel cell. Approaching shallow grazing
 * angles toward the horizon, distance asymptotically saturates at `maxPlaneDist` (<= 4.2 m)
 * with C¹ continuity across the horizon so the brush tip neither shoots 9–12 m across the
 * floor nor snaps abruptly back toward the camera.
 */
export function resolveLockedBrushPlanePoint({
  origin,
  dir,
  anchor,
  reachMeters = 1.8,
  cellStep = 0.05
} = {}) {
  const ox = Number(origin?.x) || 0;
  const oy = Number(origin?.y) || 0;
  const oz = Number(origin?.z) || 0;

  const rawDx = Number(dir?.x) || 0;
  const rawDy = Number(dir?.y) || 0;
  const rawDz = Number(dir?.z) || -1;
  const dLen = Math.hypot(rawDx, rawDy, rawDz) || 1;
  const dx = rawDx / dLen;
  const dy = rawDy / dLen;
  const dz = rawDz / dLen;

  const rawNx = Number(anchor?.nx) || 0;
  const rawNy = Number(anchor?.ny) || 1;
  const rawNz = Number(anchor?.nz) || 0;
  const nLen = Math.hypot(rawNx, rawNy, rawNz) || 1;
  const nx = rawNx / nLen;
  const ny = rawNy / nLen;
  const nz = rawNz / nLen;

  const ax = Number(anchor?.x) || 0;
  const ay = Number(anchor?.y) || 0;
  const az = Number(anchor?.z) || 0;

  const safeCell = Number.isFinite(Number(cellStep)) && Number(cellStep) > 0 ? Number(cellStep) : 0.05;
  const baseDepth = clampStableSurfaceDepth(anchor?.depthM || reachMeters, 1.8);
  const rawExplicitReach = Number(reachMeters);
  const hasExtendedExplicitReach =
    Number.isFinite(rawExplicitReach) && rawExplicitReach > MAX_STABLE_SURFACE_LOCK_DEPTH_M;
  const maxPlaneDist = hasExtendedExplicitReach
    ? Math.min(12.0, rawExplicitReach)
    : Math.min(MAX_LOCKED_BRUSH_PLANE_DIST_M, Math.max(baseDepth * 1.45, baseDepth + 0.9));
  const softStart = hasExtendedExplicitReach
    ? Math.max(baseDepth + 0.25, maxPlaneDist * 0.82)
    : Math.min(maxPlaneDist - 0.35, Math.max(baseDepth * 1.15, baseDepth + 0.25));
  const span = Math.max(0.2, maxPlaneDist - softStart);

  const numer = (ax - ox) * nx + (ay - oy) * ny + (az - oz) * nz;
  const denom = nx * dx + ny * dy + nz * dz;

  let tEff = maxPlaneDist;
  let planeWeight = 0;

  if (Math.abs(numer) < 0.05) {
    tEff = baseDepth;
    planeWeight = 0;
  } else if (Math.abs(denom) > 1e-5) {
    const tRaw = numer / denom;
    if (Number.isFinite(tRaw) && tRaw > 0) {
      if (tRaw < 0.35) {
        tEff = 0.35;
        planeWeight = 1;
      } else if (tRaw <= softStart) {
        tEff = tRaw;
        planeWeight = 1;
      } else {
        const excess = tRaw - softStart;
        tEff = softStart + (span * excess) / (excess + span);
        planeWeight = span / (excess + span);
      }
    }
  }

  const offset = safeCell * 0.5 * planeWeight;
  return {
    x: ox + dx * tEff + nx * offset,
    y: oy + dy * tEff + ny * offset,
    z: oz + dz * tEff + nz * offset,
    distance: tEff,
    maxPlaneDist,
    onExactPlane: planeWeight >= 0.999
  };
}

/**
 * Returns true when consecutive continuous-stroke targets jump farther than plausible hand
 * motion in a single frame (e.g., compass recalibration, tab resume, or XR relocalization),
 * signaling the painter to break the segment rather than bridging a straight streak across space.
 */
export function shouldBreakStrokeSegment(
  prevPoint,
  nextPoint,
  { maxJumpMeters = DEFAULT_STROKE_BREAK_JUMP_M } = {}
) {
  if (!prevPoint || !nextPoint) return false;
  const px = Number(prevPoint.x);
  const py = Number(prevPoint.y);
  const pz = Number(prevPoint.z);
  const nx = Number(nextPoint.x);
  const ny = Number(nextPoint.y);
  const nz = Number(nextPoint.z);
  if (
    !Number.isFinite(px) ||
    !Number.isFinite(py) ||
    !Number.isFinite(pz) ||
    !Number.isFinite(nx) ||
    !Number.isFinite(ny) ||
    !Number.isFinite(nz)
  ) {
    return true;
  }
  const limit =
    Number.isFinite(Number(maxJumpMeters)) && Number(maxJumpMeters) > 0
      ? Number(maxJumpMeters)
      : DEFAULT_STROKE_BREAK_JUMP_M;
  return Math.hypot(nx - px, ny - py, nz - pz) > limit;
}

/**
 * Keeps an already-locked painting surface anchor pinned during in-progress Brush, Spraycan,
 * or Stack sessions so accidental brief taps cannot silently move the grid/depth mid-piece.
 * Users can still unlock via the center lock button to intentionally pick a new plane.
 */
export function shouldPreserveLockedSurfaceOnTap({
  tool = 'brush',
  hasLockedAnchor = false,
  hasPlacedVoxels = false
} = {}) {
  return Boolean(
    hasLockedAnchor &&
      hasPlacedVoxels &&
      (tool === 'brush' || tool === 'spraycan' || tool === 'stack')
  );
}

/**
 * Computes the reference ground grid position when no explicit surfaceAnchor is active.
 * Once the initial artwork contains at least one voxel, the grid remains anchored to the
 * latched initial XZ coordinate rather than hopping with camera translation.
 */
export function resolveLockedGridPosition({
  anchor = null,
  placedVoxels = null,
  cameraPosition = null,
  fallbackY = -0.805,
  latchedPos = null
} = {}) {
  if (anchor) return null;
  if (Array.isArray(placedVoxels) && placedVoxels.length > 0) {
    if (
      latchedPos &&
      Number.isFinite(Number(latchedPos.x)) &&
      Number.isFinite(Number(latchedPos.z))
    ) {
      return {
        x: Number(latchedPos.x),
        y: Number.isFinite(Number(latchedPos.y)) ? Number(latchedPos.y) : fallbackY,
        z: Number(latchedPos.z)
      };
    }
    const first = placedVoxels[0];
    return {
      x: Math.round(Number(first?.x) || 0),
      y: fallbackY,
      z: Math.round(Number(first?.z) || 0)
    };
  }
  return {
    x: Math.round(Number(cameraPosition?.x) || 0),
    y: fallbackY,
    z: Math.round(Number(cameraPosition?.z) || 0)
  };
}

/**
 * Snapshots the creator's initial True-North heading and forward painting reach when the first
 * voxel of an artwork is placed.
 */
export function captureInitialArtPose({
  liveHeadingDeg = null,
  surfaceDepthM = null,
  reachMeters = 1.8
} = {}) {
  const hasHeading =
    liveHeadingDeg !== null &&
    liveHeadingDeg !== undefined &&
    Number.isFinite(Number(liveHeadingDeg));
  const hasSurface =
    surfaceDepthM !== null &&
    surfaceDepthM !== undefined &&
    Number.isFinite(Number(surfaceDepthM)) &&
    Number(surfaceDepthM) > 0;
  const forwardReachM = hasHeading
    ? hasSurface
      ? Math.min(3.5, Math.max(0.5, Number(surfaceDepthM)))
      : Math.min(3.0, Math.max(0.5, Number(reachMeters) || 1.8))
    : 0;
  return {
    trueHeadingDeg: hasHeading ? Number(liveHeadingDeg) : null,
    forwardReachM: Math.round(forwardReachM * 1000) / 1000
  };
}

/**
 * Resolves the publish-time heading and forward offset, favoring the pose captured when the
 * initial artwork voxel was placed so turning or lowering the phone to tap Publish does not
 * move the artwork's real-world placement.
 */
export function resolveInitialPublishPose({
  initialPose = null,
  liveHeadingDeg = null,
  surfaceDepthM = null,
  reachMeters = 1.8
} = {}) {
  if (
    initialPose &&
    initialPose.trueHeadingDeg !== null &&
    initialPose.trueHeadingDeg !== undefined &&
    Number.isFinite(Number(initialPose.trueHeadingDeg))
  ) {
    return {
      trueHeadingDeg: Number(initialPose.trueHeadingDeg),
      forwardReachM: Number.isFinite(Number(initialPose.forwardReachM))
        ? Math.min(3.5, Math.max(0, Number(initialPose.forwardReachM)))
        : 0
    };
  }
  return captureInitialArtPose({ liveHeadingDeg, surfaceDepthM, reachMeters });
}
