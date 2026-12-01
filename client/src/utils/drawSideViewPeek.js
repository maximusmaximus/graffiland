/**
 * Pure math helpers for Two-Finger Side-View Orbit Peek while drawing/painting in AR.
 *
 * Gesture:
 *  - Finger 1 holds the Draw / Spray button.
 *  - Finger 2 touches anywhere on screen and slides left/right:
 *      * Camera feed dims so the artist can inspect the 3D form cleanly.
 *      * Drawn model rotates around its centroid pivot horizontally to expose side/back views.
 *  - When Finger 2 lifts:
 *      * Model springs swiftly back to yaw=0 (exact real-world AR pose in its setting).
 *      * Camera feed returns to full brightness.
 */

export const MAX_SIDE_PEEK_YAW_RAD = Math.PI; // +-180 deg full side/back inspection

/**
 * Converts a horizontal drag delta in pixels into a bounded orbit yaw angle in radians.
 * Sliding ~45% of screen width rotates ~90 deg into a crisp side view.
 *
 * @param {number} deltaX
 * @param {number} [viewportWidth=390]
 * @returns {number}
 */
export function computeSidePeekYawRad(deltaX, viewportWidth = 390) {
  const dx = Number(deltaX) || 0;
  const width = Math.max(240, Number(viewportWidth) || 390);
  const rawRad = (dx / width) * Math.PI * 1.15;
  return Math.max(-MAX_SIDE_PEEK_YAW_RAD, Math.min(MAX_SIDE_PEEK_YAW_RAD, rawRad));
}

/**
 * Advances the smooth snap-back animation when the second finger releases, shooting the
 * model swiftly back to yaw=0 in its real-world AR setting (~180ms settle).
 *
 * @param {number} currentYawRad
 * @param {number} [dtMs=16.67]
 * @returns {{ yawRad: number, settled: boolean }}
 */
export function stepSidePeekSnapBack(currentYawRad, dtMs = 16.67) {
  const yaw = Number(currentYawRad) || 0;
  if (Math.abs(yaw) < 0.004) {
    return { yawRad: 0, settled: true };
  }
  const dtSec = Math.max(0.004, Math.min(0.08, (Number(dtMs) || 16.67) / 1000));
  // Fast crisp spring-like decay (half-life ~38ms -> settles cleanly within ~180ms)
  const decay = Math.exp(-18 * dtSec);
  const nextYaw = yaw * decay;
  if (Math.abs(nextYaw) < 0.004) {
    return { yawRad: 0, settled: true };
  }
  return { yawRad: nextYaw, settled: false };
}

/**
 * Computes the group position & Y rotation needed to orbit a Three.js draftGroup cleanly
 * around its 3D centroid pivot `(px, py, pz)` by `yawRad`.
 *
 * For any voxel `v`, rotated world pos is: `pivot + RotY(yaw) * (v - pivot) = (pivot - RotY(yaw) * pivot) + RotY(yaw) * v`.
 * So setting `group.rotation.set(0, yawRad, 0)` and `group.position.set(posX, posY, posZ)`
 * pivots cleanly around `pivot` with zero drift!
 *
 * @param {{ x?: number, y?: number, z?: number } | null} pivot
 * @param {number} yawRad
 */
export function computeSidePeekTransformAroundPivot(pivot, yawRad) {
  const yaw = Number(yawRad) || 0;
  const px = Number(pivot?.x) || 0;
  const pz = Number(pivot?.z) || 0;
  if (Math.abs(yaw) < 1e-6) {
    return { posX: 0, posY: 0, posZ: 0, rotY: 0 };
  }
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);
  // Three.js RotY(yaw) maps (x, y, z) -> (x*cosY + z*sinY, y, -x*sinY + z*cosY)
  const rotPx = px * cosY + pz * sinY;
  const rotPz = -px * sinY + pz * cosY;
  return {
    posX: px - rotPx,
    posY: 0,
    posZ: pz - rotPz,
    rotY: yaw
  };
}
