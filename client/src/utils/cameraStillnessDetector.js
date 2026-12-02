import * as THREE from 'three';

export const SNAPSHOT_STILLNESS_HOLD_MS = 2000;
export const SNAPSHOT_STILLNESS_MAX_ANGLE_DEG = 2.6;
export const SNAPSHOT_STILLNESS_MAX_MOVE_METERS = 0.14;
export const SNAPSHOT_CAPTURE_COOLDOWN_MS = 4500;

/**
 * Computes the shortest angular distance in degrees between two unit quaternions.
 */
export function computeQuaternionAngleDeg(qA, qB) {
  if (!qA || !qB) return 180;
  const dot = Math.abs(
    Number(qA.x || 0) * Number(qB.x || 0) +
      Number(qA.y || 0) * Number(qB.y || 0) +
      Number(qA.z || 0) * Number(qB.z || 0) +
      Number(qA.w || 1) * Number(qB.w || 1)
  );
  const clamped = Math.min(1, Math.max(-1, dot));
  return (2 * Math.acos(clamped) * 180) / Math.PI;
}

function computeVec3Distance(pA, pB) {
  if (!pA || !pB) return 0;
  const dx = Number(pA.x || 0) - Number(pB.x || 0);
  const dy = Number(pA.y || 0) - Number(pB.y || 0);
  const dz = Number(pA.z || 0) - Number(pB.z || 0);
  return Math.hypot(dx, dy, dz);
}

function cloneQuat(q) {
  return {
    x: Number(q?.x || 0),
    y: Number(q?.y || 0),
    z: Number(q?.z || 0),
    w: Number(q?.w ?? 1)
  };
}

function clonePos(p) {
  return {
    x: Number(p?.x || 0),
    y: Number(p?.y || 0),
    z: Number(p?.z || 0)
  };
}

/**
 * Creates a fresh 2-second stillness detector state machine for Camera Snapshot Mode.
 */
export function createCameraStillnessTracker({
  holdDurationMs = SNAPSHOT_STILLNESS_HOLD_MS,
  maxAngleDeg = SNAPSHOT_STILLNESS_MAX_ANGLE_DEG,
  maxMoveMeters = SNAPSHOT_STILLNESS_MAX_MOVE_METERS,
  cooldownMs = SNAPSHOT_CAPTURE_COOLDOWN_MS
} = {}) {
  return {
    holdDurationMs,
    maxAngleDeg,
    maxMoveMeters,
    cooldownMs,
    anchorQuat: null,
    anchorPos: null,
    anchorAtMs: 0,
    anchorTargetKey: '',
    cooldownUntilMs: 0,
    lastTargetKey: ''
  };
}

export function resetCameraStillnessTracker(tracker) {
  if (!tracker) return;
  tracker.anchorQuat = null;
  tracker.anchorPos = null;
  tracker.anchorAtMs = 0;
  tracker.anchorTargetKey = '';
}

function getTargetKey(target) {
  if (!target) return '';
  return `${target.targetType || 'land'}:${target.parcelId || ''}:${target.sculptureId || ''}`;
}

/**
 * Advances the 2-second phone-stillness detector by one frame.
 * Captures ONLY when:
 *   1) Camera Snapshot Mode is enabled (`enabled === true`)
 *   2) Camera is facing a visible Land or 3D Model (`facingTarget !== null`)
 *   3) Phone orientation stays within `maxAngleDeg` AND translation stays within `maxMoveMeters`
 *      continuously for `holdDurationMs` (2000ms) without moving!
 */
export function stepCameraStillnessTracker(
  tracker,
  { nowMs = Date.now(), quaternion = null, position = null, facingTarget = null, enabled = true } = {}
) {
  if (!tracker || !enabled || !quaternion) {
    resetCameraStillnessTracker(tracker);
    return {
      state: 'idle',
      progress: 0,
      elapsedMs: 0,
      remainingMs: tracker?.holdDurationMs || SNAPSHOT_STILLNESS_HOLD_MS,
      shouldCapture: false,
      target: null
    };
  }

  if (!facingTarget) {
    resetCameraStillnessTracker(tracker);
    tracker.lastTargetKey = '';
    return {
      state: 'aim',
      progress: 0,
      elapsedMs: 0,
      remainingMs: tracker.holdDurationMs,
      shouldCapture: false,
      target: null
    };
  }

  const targetKey = getTargetKey(facingTarget);
  if (nowMs < tracker.cooldownUntilMs) {
    // Allow faster re-capture if user deliberately turned to a different land/model
    if (tracker.lastTargetKey && targetKey !== tracker.lastTargetKey) {
      tracker.cooldownUntilMs = 0;
    } else {
      resetCameraStillnessTracker(tracker);
      return {
        state: 'cooldown',
        progress: 0,
        elapsedMs: 0,
        remainingMs: Math.max(0, tracker.cooldownUntilMs - nowMs),
        shouldCapture: false,
        target: facingTarget
      };
    }
  }

  if (!tracker.anchorQuat || !tracker.anchorAtMs) {
    tracker.anchorQuat = cloneQuat(quaternion);
    tracker.anchorPos = clonePos(position);
    tracker.anchorAtMs = nowMs;
    tracker.anchorTargetKey = targetKey;
    return {
      state: 'holding',
      progress: 0,
      elapsedMs: 0,
      remainingMs: tracker.holdDurationMs,
      shouldCapture: false,
      target: facingTarget
    };
  }

  const angleDeg = computeQuaternionAngleDeg(tracker.anchorQuat, quaternion);
  const moveMeters = computeVec3Distance(tracker.anchorPos, position);

  if (angleDeg > tracker.maxAngleDeg || moveMeters > tracker.maxMoveMeters) {
    tracker.anchorQuat = cloneQuat(quaternion);
    tracker.anchorPos = clonePos(position);
    tracker.anchorAtMs = nowMs;
    tracker.anchorTargetKey = targetKey;
    return {
      state: 'moving',
      progress: 0,
      elapsedMs: 0,
      remainingMs: tracker.holdDurationMs,
      shouldCapture: false,
      target: facingTarget
    };
  }

  const elapsedMs = Math.max(0, nowMs - tracker.anchorAtMs);
  const progress = Math.min(1, elapsedMs / Math.max(1, tracker.holdDurationMs));
  const remainingMs = Math.max(0, tracker.holdDurationMs - elapsedMs);

  if (elapsedMs >= tracker.holdDurationMs) {
    tracker.cooldownUntilMs = nowMs + tracker.cooldownMs;
    tracker.lastTargetKey = targetKey;
    resetCameraStillnessTracker(tracker);
    return {
      state: 'captured',
      progress: 1,
      elapsedMs: tracker.holdDurationMs,
      remainingMs: 0,
      shouldCapture: true,
      target: facingTarget
    };
  }

  return {
    state: 'holding',
    progress,
    elapsedMs,
    remainingMs,
    shouldCapture: false,
    target: facingTarget
  };
}

const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _worldPos = new THREE.Vector3();
const _proj = new THREE.Vector3();
const _SAMPLE_RAYS = [
  [0, 0],
  [0.14, 0],
  [-0.14, 0],
  [0, 0.14],
  [0, -0.14]
];

/**
 * Inspects the live Three.js AR scene (`nearbyGroup` + optional `draftGroup`) to determine
 * whether the camera is currently facing a visible Land or 3D Model, returning rich metadata
 * (`parcelId`, `landName`, `sculptureId`, `modelName`, `targetType`) for NFT snapshot capture.
 */
export function detectFacingLandOrModel({
  camera = null,
  nearbyGroup = null,
  draftGroup = null,
  targetedSculpture = null,
  nearbyCameraLand = null
} = {}) {
  if (!camera) return null;

  // 1. Direct center-cross raycast against rendered 3D models in nearbyGroup
  if (nearbyGroup?.children?.length) {
    nearbyGroup.updateMatrixWorld?.(true);
    for (const [rx, ry] of _SAMPLE_RAYS) {
      _ndc.set(rx, ry);
      _raycaster.setFromCamera(_ndc, camera);
      const hits = _raycaster.intersectObjects(nearbyGroup.children, true);
      const hit = hits.find((h) => h.object?.userData?.sculpture);
      if (hit?.object?.userData?.sculpture) {
        const sc = hit.object.userData.sculpture;
        return {
          targetType: 'model',
          parcelId: String(sc.parcelId || sc.parcel_id || nearbyCameraLand?.parcelId || '')
            .trim()
            .toUpperCase(),
          landName:
            String(sc.parcelName || sc.landDisplayName || nearbyCameraLand?.displayName || 'Land').trim() ||
            'Land',
          sculptureId: String(sc.id || ''),
          modelName: String(sc.title || '3D Model').trim() || '3D Model',
          distanceMeters: Number.isFinite(hit.distance) ? hit.distance : null
        };
      }
    }

    // 2. Projection check for any visible sculpture cleanly inside the central camera frame
    let bestSculpture = null;
    let bestScScore = Infinity;
    let bestLand = null;
    let bestLandScore = Infinity;

    for (const child of nearbyGroup.children) {
      if (!child?.visible) continue;
      const ud = child.userData || {};

      if (ud.sculptureId && ud.sculpture) {
        child.getWorldPosition(_worldPos);
        _proj.copy(_worldPos).project(camera);
        if (_proj.z >= -1 && _proj.z <= 1 && Math.abs(_proj.x) <= 0.68 && Math.abs(_proj.y) <= 0.68) {
          const score = Math.hypot(_proj.x, _proj.y);
          if (score < bestScScore) {
            bestScScore = score;
            bestSculpture = { child, ud };
          }
        }
      } else if (ud.isParcelPerimeter && ud.centerLocal) {
        _worldPos.copy(ud.centerLocal).applyMatrix4(nearbyGroup.matrixWorld);
        _proj.copy(_worldPos).project(camera);
        let inFrame =
          _proj.z >= -1 && _proj.z <= 1 && Math.abs(_proj.x) <= 0.78 && Math.abs(_proj.y) <= 0.78;
        let score = Math.hypot(_proj.x, _proj.y);

        // Also check perimeter corners in case user is standing inside or close to a large land
        if (!inFrame && Array.isArray(ud.cornersLocal)) {
          for (const pt of ud.cornersLocal) {
            _worldPos.copy(pt).applyMatrix4(nearbyGroup.matrixWorld);
            _proj.copy(_worldPos).project(camera);
            if (_proj.z >= -1 && _proj.z <= 1 && Math.abs(_proj.x) <= 0.85 && Math.abs(_proj.y) <= 0.85) {
              inFrame = true;
              score = Math.min(score, Math.hypot(_proj.x, _proj.y));
            }
          }
        }
        if (inFrame && score < bestLandScore) {
          bestLandScore = score;
          bestLand = { child, ud };
        }
      }
    }

    if (bestSculpture) {
      const sc = bestSculpture.ud.sculpture;
      return {
        targetType: 'model',
        parcelId: String(sc.parcelId || sc.parcel_id || nearbyCameraLand?.parcelId || '')
          .trim()
          .toUpperCase(),
        landName:
          String(sc.parcelName || sc.landDisplayName || nearbyCameraLand?.displayName || 'Land').trim() ||
          'Land',
        sculptureId: String(sc.id || ''),
        modelName: String(sc.title || '3D Model').trim() || '3D Model',
        distanceMeters: Number.isFinite(bestSculpture.ud.distanceMeters)
          ? Number(bestSculpture.ud.distanceMeters)
          : null
      };
    }

    if (bestLand) {
      const ud = bestLand.ud;
      return {
        targetType: 'land',
        parcelId: String(ud.parcelId || '').trim().toUpperCase(),
        landName: String(ud.displayName || 'Land').trim() || 'Land',
        sculptureId: '',
        modelName: '',
        distanceMeters: Number.isFinite(ud.distanceMeters) ? Number(ud.distanceMeters) : null
      };
    }
  }

  // 3. Active AR targeted sculpture fallback
  if (targetedSculpture?.sculpture) {
    const sc = targetedSculpture.sculpture;
    return {
      targetType: 'model',
      parcelId: String(sc.parcelId || sc.parcel_id || nearbyCameraLand?.parcelId || '')
        .trim()
        .toUpperCase(),
      landName:
        String(sc.parcelName || sc.landDisplayName || nearbyCameraLand?.displayName || 'Land').trim() ||
        'Land',
      sculptureId: String(sc.id || ''),
      modelName: String(sc.title || '3D Model').trim() || '3D Model',
      distanceMeters: Number.isFinite(targetedSculpture.distanceM)
        ? Number(targetedSculpture.distanceM)
        : null
    };
  }

  // 4. Active in-progress 3D voxel draft directly in camera frame
  if (draftGroup?.visible && draftGroup.children?.length > 0) {
    const box = new THREE.Box3().setFromObject(draftGroup);
    if (!box.isEmpty()) {
      box.getCenter(_worldPos);
      _proj.copy(_worldPos).project(camera);
      if (_proj.z >= -1 && _proj.z <= 1 && Math.abs(_proj.x) <= 0.72 && Math.abs(_proj.y) <= 0.72) {
        return {
          targetType: 'model',
          parcelId: String(nearbyCameraLand?.parcelId || '').trim().toUpperCase(),
          landName: String(nearbyCameraLand?.displayName || 'Land').trim() || 'Land',
          sculptureId: '',
          modelName: 'AR Artwork',
          distanceMeters: camera.position.distanceTo(_worldPos)
        };
      }
    }
  }

  // 5. Inside an active land parcel fallback
  if (nearbyCameraLand?.isInside && nearbyCameraLand?.parcelId) {
    return {
      targetType: 'land',
      parcelId: String(nearbyCameraLand.parcelId || '').trim().toUpperCase(),
      landName: String(nearbyCameraLand.displayName || 'Land').trim() || 'Land',
      sculptureId: '',
      modelName: '',
      distanceMeters: 0
    };
  }

  return null;
}
