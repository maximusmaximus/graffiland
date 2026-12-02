import * as THREE from 'three';
import {
  evaluateLandChatAvailability,
  resolveLandChatTarget
} from './landChatHelpers.js';

const _worldCenter = new THREE.Vector3();
const _worldTop = new THREE.Vector3();
const _camLocalCenter = new THREE.Vector3();
const _camLocalTop = new THREE.Vector3();
const _ndcCenter = new THREE.Vector3();
const _ndcTop = new THREE.Vector3();
const _invWorld = new THREE.Matrix4();

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

/**
 * Computes the minimum center Y (`safeTopPx`) for floating AR nearby-land pills so their
 * top edge (`pillY - pillHalfHeightPx`) always stays cleanly underneath the top HUD / current-Land bar.
 *
 * @param {{ hudBottomPx?: number, pillHalfHeightPx?: number, gapPx?: number, fallbackPx?: number }} [opts]
 */
export function computeFloatingLabelSafeTopPx({
  hudBottomPx = 0,
  pillHalfHeightPx = 19,
  gapPx = 12,
  fallbackPx = 148
} = {}) {
  const bottom = Number(hudBottomPx);
  if (!Number.isFinite(bottom) || bottom <= 0) {
    return Math.max(96, Math.ceil(Number(fallbackPx) || 148));
  }
  return Math.max(96, Math.ceil(bottom + pillHalfHeightPx + gapPx));
}

function toVec3Into(pt, out) {
  if (!pt) return false;
  const x = Number(pt.x);
  const y = Number(pt.y);
  const z = Number(pt.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return false;
  out.set(x, y, z);
  return true;
}

/**
 * Determines whether the clickable Chat icon / button should be shown next to
 * a land's floating name label: strictly requires Land Chat to be enabled AND
 * the viewer to be permitted to chat there (open / contributor / whitelisted / holder)
 * while on mobile within chat proximity (near or inside the land).
 *
 * @param {{
 *   land: any,
 *   user?: any,
 *   cameraReady?: boolean,
 *   hasLocation?: boolean,
 *   isDesktop?: boolean,
 *   unitSystem?: string
 * }} params
 */
export function evaluateArFloatingLandChatAccess({
  land = null,
  user = null,
  cameraReady = true,
  hasLocation = true,
  isDesktop = false,
  unitSystem = 'metric'
} = {}) {
  if (!land?.parcelId) {
    return {
      showChatIcon: false,
      canChat: false,
      isInside: false,
      chatTarget: null,
      availability: null
    };
  }
  const availability = evaluateLandChatAvailability({
    land,
    displayName: land.displayName || '',
    isDesktop,
    isSignedIn: Boolean(user),
    userId: user?.id || '',
    user,
    cameraReady,
    hasLocation,
    unitSystem
  });
  const chatTarget = resolveLandChatTarget(land, land.displayName || '');
  const canChat = Boolean(availability.canChat && chatTarget);
  return {
    showChatIcon: canChat,
    canChat,
    isInside: Boolean(land.isInside),
    chatTarget,
    availability
  };
}

/**
 * Projects all rendered 3D AR land prisms onto 2D viewport pixel coordinates so each
 * land's floating name + optional chat button tracks the exact 3D center of that land.
 *
 * - For lands whose 3D center is in front of the camera: positions the floating pill
 *   smoothly above the land's horizontal center with a subtle vertical leader down to
 *   the land center anchor dot (`mode: 'tracking'`).
 * - When the user is physically inside a land (`insideParcel: true`) and turns away
 *   so the 3D center moves behind or off-screen: transitions cleanly to a docked
 *   upper-center button (`mode: 'docked-inside'`) unless `allowDockedInside === false`,
 *   so the user can still tap straight into Land Chat from inside the land.
 * - Resolves vertical pill overlap when multiple nearby lands project close together.
 *
 * @param {{
 *   prismNodes: Array<any>,
 *   nearbyGroupMatrixWorld?: THREE.Matrix4 | null,
 *   camera: THREE.Camera | null,
 *   viewportWidth: number,
 *   viewportHeight: number,
 *   selectedLandId?: string,
 *   allowDockedInside?: boolean,
 *   safeTopPx?: number,
 *   safeBottomPx?: number
 * }} params
 */
export function projectArLandCenterLabels({
  prismNodes = [],
  nearbyGroupMatrixWorld = null,
  camera = null,
  viewportWidth = 0,
  viewportHeight = 0,
  selectedLandId = '',
  allowDockedInside = true,
  safeTopPx = 112,
  safeBottomPx = 188
} = {}) {
  const results = [];
  if (!camera || !Array.isArray(prismNodes) || prismNodes.length === 0) {
    return results;
  }
  const w = Number(viewportWidth) || 0;
  const h = Number(viewportHeight) || 0;
  if (w < 80 || h < 80) return results;

  if (typeof camera.updateMatrixWorld === 'function') {
    camera.updateMatrixWorld();
  }
  if (camera.matrixWorldInverse) {
    _invWorld.copy(camera.matrixWorldInverse);
  } else {
    _invWorld.copy(camera.matrixWorld).invert();
  }

  // Keep every floating nearby-land label strictly underneath the top HUD / current-Land bar.
  const requestedSafeTop = Number(safeTopPx);
  const effectiveSafeTop =
    Number.isFinite(requestedSafeTop) && requestedSafeTop > 0 ? requestedSafeTop : 148;
  const minY = Math.max(64, Math.min(h * 0.55, effectiveSafeTop));
  const maxY = Math.max(minY + 32, h - (Number(safeBottomPx) || 188));
  const edgePadX = Math.min(88, Math.max(54, w * 0.17));

  for (const node of prismNodes) {
    const ud = node?.userData;
    const parcelId = String(ud?.parcelId || '').trim();
    if (!parcelId) continue;
    const hasCenter = toVec3Into(ud.landCenterLocal || ud.centerLocal, _worldCenter);
    if (!hasCenter) continue;
    const hasTop = toVec3Into(ud.topCenterLocal || ud.landCenterLocal || ud.centerLocal, _worldTop);
    if (!hasTop) {
      _worldTop.copy(_worldCenter);
    }

    if (nearbyGroupMatrixWorld) {
      _worldCenter.applyMatrix4(nearbyGroupMatrixWorld);
      _worldTop.applyMatrix4(nearbyGroupMatrixWorld);
    }

    _camLocalCenter.copy(_worldCenter).applyMatrix4(_invWorld);
    _camLocalTop.copy(_worldTop).applyMatrix4(_invWorld);

    const isInside = Boolean(ud.insideParcel || ud.parcel?.isInside);
    const centerInFront = _camLocalCenter.z < -0.15;
    const topInFront = _camLocalTop.z < -0.15;
    const distanceMeters = Number.isFinite(Number(ud.distanceMeters))
      ? Number(ud.distanceMeters)
      : Math.hypot(_camLocalCenter.x, _camLocalCenter.z);

    if (centerInFront || topInFront) {
      const anchorWorld = centerInFront ? _worldCenter : _worldTop;
      _ndcCenter.copy(anchorWorld).project(camera);
      _ndcTop.copy(topInFront ? _worldTop : anchorWorld).project(camera);

      const validNdc =
        Number.isFinite(_ndcCenter.x) &&
        Number.isFinite(_ndcCenter.y) &&
        _ndcCenter.z >= -1.05 &&
        _ndcCenter.z <= 1.05;

      const onScreenMargin = isInside ? 1.15 : 1.04;
      const inBounds =
        validNdc &&
        Math.abs(_ndcCenter.x) <= onScreenMargin &&
        Math.abs(_ndcCenter.y) <= onScreenMargin;

      if (inBounds) {
        const anchorX = ((_ndcCenter.x + 1) * 0.5) * w;
        const anchorY = ((1 - _ndcCenter.y) * 0.5) * h;
        const topY = Number.isFinite(_ndcTop.y) ? ((1 - _ndcTop.y) * 0.5) * h : anchorY;

        const pillX = clamp(anchorX, edgePadX, w - edgePadX);
        const preferredTop = Math.min(anchorY, topY) - 28;
        const pillY = clamp(preferredTop, minY, maxY);
        const clampedAnchorX = clamp(anchorX, 12, w - 12);
        const clampedAnchorY = clamp(anchorY, 12, h - 12);

        results.push({
          parcelId,
          displayName: ud.displayName || ud.parcel?.displayName || 'Land',
          visible: true,
          mode: 'tracking',
          isInside,
          isSelected: Boolean(selectedLandId && selectedLandId === parcelId),
          distanceMeters,
          pillX: Math.round(pillX),
          pillY: Math.round(pillY),
          anchorX: Math.round(clampedAnchorX),
          anchorY: Math.round(clampedAnchorY),
          showLeader: Math.hypot(clampedAnchorX - pillX, clampedAnchorY - (pillY + 18)) >= 12
        });
        continue;
      }
    }

    // Even when inside the land and facing away from its 3D center, keep a docked
    // center button available when allowed so users can always enter Land Chat!
    if (isInside && allowDockedInside) {
      results.push({
        parcelId,
        displayName: ud.displayName || ud.parcel?.displayName || 'Land',
        visible: true,
        mode: 'docked-inside',
        isInside: true,
        isSelected: Boolean(selectedLandId && selectedLandId === parcelId),
        distanceMeters: 0,
        pillX: Math.round(w * 0.5),
        pillY: Math.round(minY),
        anchorX: Math.round(w * 0.5),
        anchorY: Math.round(minY),
        showLeader: false
      });
    }
  }

  // Sort closest / inside lands first so they keep priority placement during collision nudging
  results.sort((a, b) => {
    if (a.isInside !== b.isInside) return a.isInside ? -1 : 1;
    if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
    return a.distanceMeters - b.distanceMeters;
  });

  // Collision-free vertical separation: stack downward first so closer lands stay above farther
  // lands and NO label ever pushes upward into the top current-Land bar.
  const PILL_HALF_W = 86;
  const PILL_H = 40;
  const placed = [];
  for (const item of results) {
    let y = item.pillY;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const hit = placed.find(
        (p) => Math.abs(p.pillX - item.pillX) < PILL_HALF_W * 2 && Math.abs(p.pillY - y) < PILL_H
      );
      if (!hit) break;
      const candidateDown = hit.pillY + PILL_H;
      const candidateUp = hit.pillY - PILL_H;
      if (candidateDown <= maxY) {
        y = candidateDown;
      } else if (candidateUp >= minY) {
        y = candidateUp;
      } else {
        break;
      }
    }
    item.pillY = Math.round(clamp(y, minY, maxY));
    item.showLeader =
      item.mode === 'tracking' &&
      Math.hypot(item.anchorX - item.pillX, item.anchorY - (item.pillY + 18)) >= 12;
    placed.push(item);
  }

  return results;
}
