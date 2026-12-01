/**
 * Pure 3D plane/face dragging math for the Desktop 3D Sculpture Editor gizmo.
 * Lets users grab any of the 6 faces of the editing bounding box (top/base horizontal planes
 * or any of the 4 vertical side faces) and drag the model directly in that face's plane
 * without moving/orbiting the camera or scene around the object.
 */

export const GIZMO_BOX_FACES = [
  { id: 'top', axis: 'horizontal', label: 'Top Plane', localNormal: [0, 1, 0] },
  { id: 'bottom', axis: 'horizontal', label: 'Base Plane', localNormal: [0, -1, 0] },
  { id: 'front', axis: 'vertical', label: 'Front Face', localNormal: [0, 0, 1] },
  { id: 'back', axis: 'vertical', label: 'Back Face', localNormal: [0, 0, -1] },
  { id: 'right', axis: 'vertical', label: 'Right Face', localNormal: [1, 0, 0] },
  { id: 'left', axis: 'vertical', label: 'Left Face', localNormal: [-1, 0, 0] }
];

/**
 * The 5 faces that receive a visible red drag ball handle (every face except the bottom face).
 */
export const GIZMO_FACE_BALL_FACES = GIZMO_BOX_FACES.filter((f) => f.id !== 'bottom');

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

function round1(n) {
  return Math.round(Number(n || 0) * 10) / 10;
}

function normalizeDegSigned(deg) {
  let d = ((Number(deg || 0) + 180) % 360 + 360) % 360 - 180;
  if (Object.is(d, -0) || Math.abs(d) < 1e-6) d = 0;
  return round1(d);
}

function normalizeVec3(v, fallback = [1, 0, 0]) {
  const x = Number(v?.[0] ?? 0);
  const y = Number(v?.[1] ?? 0);
  const z = Number(v?.[2] ?? 0);
  const len = Math.hypot(x, y, z);
  if (len < 1e-6) return [...fallback];
  return [x / len, y / len, z / len];
}

function quatFromEulerYXZ(pitchRad, yawRad, rollRad) {
  const c1 = Math.cos(pitchRad / 2);
  const s1 = Math.sin(pitchRad / 2);
  const c2 = Math.cos(yawRad / 2);
  const s2 = Math.sin(yawRad / 2);
  const c3 = Math.cos(rollRad / 2);
  const s3 = Math.sin(rollRad / 2);
  return [
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 - s1 * s2 * c3,
    c1 * c2 * c3 + s1 * s2 * s3
  ];
}

function quatFromAxisAngle(axis, angleRad) {
  const [ax, ay, az] = normalizeVec3(axis, [1, 0, 0]);
  const half = angleRad / 2;
  const s = Math.sin(half);
  return [ax * s, ay * s, az * s, Math.cos(half)];
}

function multiplyQuat(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz
  ];
}

function eulerYXZFromQuat(q) {
  const [qx, qy, qz, qw] = q;
  const m11 = 1 - 2 * (qy * qy + qz * qz);
  const m13 = 2 * (qx * qz + qy * qw);
  const m21 = 2 * (qx * qy + qz * qw);
  const m22 = 1 - 2 * (qx * qx + qz * qz);
  const m23 = 2 * (qy * qz - qx * qw);
  const m31 = 2 * (qx * qz - qy * qw);
  const m33 = 1 - 2 * (qx * qx + qy * qy);

  const clamped = Math.max(-1, Math.min(1, m23));
  const pitchRad = Math.asin(-clamped);
  let yawRad;
  let rollRad;
  if (Math.abs(clamped) < 0.9999999) {
    yawRad = Math.atan2(m13, m33);
    rollRad = Math.atan2(m21, m22);
  } else {
    yawRad = Math.atan2(-m31, m11);
    rollRad = 0;
  }
  return { pitchRad, yawRad, rollRad };
}

/**
 * Determines which horizontal gizmo edge bars are perpendicular to the user's current camera view.
 * Local 'x' bars are the front/back horizontal edges; local 'z' bars are the left/right horizontal edges.
 *
 * Returns world directions for both pairs, the primary perpendicular axis ('x' | 'z'), and a per-axis
 * perpendicularity score in [0, 1] (1 = perfectly perpendicular to camera gaze, 0 = parallel).
 */
export function selectPerpendicularTiltBars(cameraPos, pivotPos, yawRad = 0) {
  const px = Number(pivotPos?.x ?? pivotPos?.[0] ?? 0);
  const pz = Number(pivotPos?.z ?? pivotPos?.[2] ?? 0);
  const cx = Number(cameraPos?.x ?? cameraPos?.[0] ?? px);
  const cz = Number(cameraPos?.z ?? cameraPos?.[2] ?? pz + 4);

  const camViewXZ = normalizeVec3([px - cx, 0, pz - cz], [0, 0, -1]);
  const c = Math.cos(Number(yawRad || 0));
  const s = Math.sin(Number(yawRad || 0));
  // Local +X and +Z rotated around world +Y by yawRad (matches Three.js Object3D.rotation.y)
  const axisXWorld = normalizeVec3([c, 0, -s], [1, 0, 0]);
  const axisZWorld = normalizeVec3([s, 0, c], [0, 0, 1]);

  const alignX = Math.abs(axisXWorld[0] * camViewXZ[0] + axisXWorld[2] * camViewXZ[2]);
  const alignZ = Math.abs(axisZWorld[0] * camViewXZ[0] + axisZWorld[2] * camViewXZ[2]);

  const xPerpScore = Math.max(0, Math.min(1, 1 - alignX));
  const zPerpScore = Math.max(0, Math.min(1, 1 - alignZ));
  const primaryAxis = alignX <= alignZ ? 'x' : 'z';

  return {
    camViewXZ,
    axisXWorld,
    axisZWorld,
    alignX,
    alignZ,
    xPerpScore,
    zPerpScore,
    primaryAxis,
    // Bars remain usable up to diagonal (~55 deg) while strictly parallel side bars dim out
    isXActive: alignX < 0.82 || primaryAxis === 'x',
    isZActive: alignZ < 0.82 || primaryAxis === 'z'
  };
}

/**
 * Computes the next { yaw, pitch, roll } (degrees, Three.js YXZ order) when dragging a horizontal
 * tilt bar up or down from the user's viewing direction.
 *
 * Dragging the closer (front) bar upward lifts the front of the model upward; dragging the farther
 * (back) bar upward lifts the back upward — physically matching the user's cursor from any 360 deg angle.
 */
export function computeTiltRotationFromDrag({
  startYaw = 0,
  startPitch = 0,
  startRoll = 0,
  barAxisWorld = [1, 0, 0],
  barOffsetFromCenter = [0, 0, 1],
  camViewXZ = [0, 0, -1],
  deltaY = 0,
  tiltRadiusMeters = 1
}) {
  const view = normalizeVec3([camViewXZ?.[0] ?? 0, 0, camViewXZ?.[2] ?? -1], [0, 0, -1]);
  // screenRight = view x worldUp(0,1,0) = (-view.z, 0, view.x)
  const screenRight = normalizeVec3([-view[2], 0, view[0]], [1, 0, 0]);
  let rotAxis = normalizeVec3([barAxisWorld?.[0] ?? 1, 0, barAxisWorld?.[2] ?? 0], screenRight);
  if (rotAxis[0] * screenRight[0] + rotAxis[2] * screenRight[2] < 0) {
    rotAxis = [-rotAxis[0], 0, -rotAxis[2]];
  }

  const offX = Number(barOffsetFromCenter?.x ?? barOffsetFromCenter?.[0] ?? 0);
  const offZ = Number(barOffsetFromCenter?.z ?? barOffsetFromCenter?.[2] ?? 0);
  const sideDot = offX * view[0] + offZ * view[2];
  const sideSign = sideDot >= 0 ? 1 : -1;

  const radius = Math.max(0.35, Number(tiltRadiusMeters || 1));
  const deltaAngleRad = Math.atan2(Number(deltaY || 0), radius) * 1.4;
  const thetaRad = sideSign * deltaAngleRad;

  const qStart = quatFromEulerYXZ(
    Number(startPitch || 0) * DEG_TO_RAD,
    Number(startYaw || 0) * DEG_TO_RAD,
    Number(startRoll || 0) * DEG_TO_RAD
  );
  const qDelta = quatFromAxisAngle(rotAxis, thetaRad);
  const qNext = multiplyQuat(qDelta, qStart);
  const { pitchRad, yawRad, rollRad } = eulerYXZFromQuat(qNext);

  return {
    yaw: normalizeDegSigned(yawRad * RAD_TO_DEG),
    pitch: normalizeDegSigned(pitchRad * RAD_TO_DEG),
    roll: normalizeDegSigned(rollRad * RAD_TO_DEG),
    deltaDeg: round1(thetaRad * RAD_TO_DEG)
  };
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * Rotates a box-local outward face normal around world +Y by yawRad (Three.js right-handed Y-up).
 */
export function computeFaceWorldNormal(localNormal = [0, 1, 0], yawRad = 0) {
  const [nx, ny, nz] = localNormal;
  const c = Math.cos(Number(yawRad || 0));
  const s = Math.sin(Number(yawRad || 0));
  const wx = nx * c + nz * s;
  const wy = ny;
  const wz = -nx * s + nz * c;
  const len = Math.hypot(wx, wy, wz) || 1;
  return [wx / len, wy / len, wz / len];
}

/**
 * Returns true if the face outward normal points toward the camera (not back-facing or edge-on).
 */
export function isFaceFacingCamera(worldNormal, hitPoint, cameraPos, minDot = 0.12) {
  if (!worldNormal || !hitPoint || !cameraPos) return false;
  const tx = Number(cameraPos.x ?? cameraPos[0] ?? 0) - Number(hitPoint.x ?? hitPoint[0] ?? 0);
  const ty = Number(cameraPos.y ?? cameraPos[1] ?? 0) - Number(hitPoint.y ?? hitPoint[1] ?? 0);
  const tz = Number(cameraPos.z ?? cameraPos[2] ?? 0) - Number(hitPoint.z ?? hitPoint[2] ?? 0);
  const len = Math.hypot(tx, ty, tz);
  if (len < 1e-6) return false;
  const dot = (worldNormal[0] * tx + worldNormal[1] * ty + worldNormal[2] * tz) / len;
  return dot > minDot;
}

/**
 * Computes the world-space drag plane (normal + coplanar point) for dragging a clicked box face.
 * - Top & bottom faces drag in the horizontal XZ plane at hitPoint.y.
 * - Vertical side faces drag in that face's exact vertical plane (moving along the face + up/down).
 */
export function computeFaceDragPlaneSpec({ face, yawRad = 0, hitPoint, cameraDir = null }) {
  const axis = face?.axis === 'vertical' ? 'vertical' : 'horizontal';
  const pt = [
    Number(hitPoint?.x ?? hitPoint?.[0] ?? 0),
    Number(hitPoint?.y ?? hitPoint?.[1] ?? 0),
    Number(hitPoint?.z ?? hitPoint?.[2] ?? 0)
  ];

  if (axis === 'horizontal') {
    return {
      axis: 'horizontal',
      normal: [0, 1, 0],
      point: pt
    };
  }

  let normal = computeFaceWorldNormal(face?.localNormal || [0, 0, 1], yawRad);
  if (cameraDir) {
    const cx = Number(cameraDir.x ?? cameraDir[0] ?? 0);
    const cy = Number(cameraDir.y ?? cameraDir[1] ?? 0);
    const cz = Number(cameraDir.z ?? cameraDir[2] ?? 0);
    const cLen = Math.hypot(cx, cy, cz) || 1;
    const align = Math.abs((normal[0] * cx + normal[1] * cy + normal[2] * cz) / cLen);
    if (align < 0.16) {
      // Safety fallback for extreme grazing angles: camera-facing vertical plane
      const hLen = Math.hypot(cx, cz);
      if (hLen > 1e-4) {
        normal = [-cx / hLen, 0, -cz / hLen];
      }
    }
  }

  return {
    axis: 'vertical',
    normal,
    point: pt
  };
}

/**
 * Computes the next clamped model transform patch from a face-plane raycast drag step.
 */
export function computeFaceDragTransform({
  axis = 'horizontal',
  startDx = 0,
  startDy = 0,
  startDz = 0,
  startPt,
  hitPoint,
  moveRanges = null,
  maxJumpMeters = 120
}) {
  const sx = Number(startPt?.x ?? startPt?.[0] ?? 0);
  const sy = Number(startPt?.y ?? startPt?.[1] ?? 0);
  const sz = Number(startPt?.z ?? startPt?.[2] ?? 0);
  const hx = Number(hitPoint?.x ?? hitPoint?.[0] ?? sx);
  const hy = Number(hitPoint?.y ?? hitPoint?.[1] ?? sy);
  const hz = Number(hitPoint?.z ?? hitPoint?.[2] ?? sz);

  let deltaX = hx - sx;
  let deltaY = hy - sy;
  let deltaZ = hz - sz;

  const jumpLen = Math.hypot(deltaX, axis === 'vertical' ? deltaY : 0, deltaZ);
  if (jumpLen > maxJumpMeters && jumpLen > 1e-6) {
    const scale = maxJumpMeters / jumpLen;
    deltaX *= scale;
    deltaY *= scale;
    deltaZ *= scale;
  }

  let nextDx = round2(Number(startDx || 0) + deltaX);
  let nextDz = round2(Number(startDz || 0) + deltaZ);
  if (moveRanges) {
    if (Number.isFinite(Number(moveRanges.minDx)) && Number.isFinite(Number(moveRanges.maxDx))) {
      nextDx = Math.max(Number(moveRanges.minDx), Math.min(Number(moveRanges.maxDx), nextDx));
    }
    if (Number.isFinite(Number(moveRanges.minDz)) && Number.isFinite(Number(moveRanges.maxDz))) {
      nextDz = Math.max(Number(moveRanges.minDz), Math.min(Number(moveRanges.maxDz), nextDz));
    }
  }

  if (axis === 'vertical') {
    const maxDy = moveRanges ? Math.max(0.5, Number(moveRanges.maxDy || 12)) : 24;
    const nextDy = Math.max(0, Math.min(maxDy, round2(Math.max(0, Number(startDy || 0)) + deltaY)));
    return { dx: nextDx, dy: nextDy, dz: nextDz };
  }

  return { dx: nextDx, dz: nextDz };
}
