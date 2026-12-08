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

function rectsOverlap(a, b, pad = 0) {
  if (!a || !b) return false;
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/**
 * Measures live AR HUD controls relative to the viewport host so floating 3D land labels
 * stay cleanly clear of top bars, bottom cards / Done buttons, and side rails (Stack/Review/Snap, Volume).
 *
 * @param {{
 *   hudRoot?: Element | null,
 *   hostRect?: { top: number, left: number, width: number, height: number } | null,
 *   pillHalfHeightPx?: number,
 *   gapPx?: number
 * }} [opts]
 */
export function computeArFloatingHudExclusionZones({
  hudRoot = null,
  hostRect = null,
  pillHalfHeightPx = 19,
  gapPx = 12
} = {}) {
  const fallback = {
    safeTopPx: 148,
    safeBottomPx: 188,
    reservedRects: []
  };
  if (!hudRoot || typeof hudRoot.querySelector !== 'function' || !hostRect) {
    return fallback;
  }

  const hostTop = Number(hostRect.top) || 0;
  const hostLeft = Number(hostRect.left) || 0;
  const hostW = Number(hostRect.width) || 0;
  const hostH = Number(hostRect.height) || 0;
  if (hostW <= 0 || hostH <= 0) return fallback;

  const measureVisibleRect = (selector) => {
    const el = hudRoot.querySelector(selector);
    if (!el || typeof el.getBoundingClientRect !== 'function') return null;
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return {
      el,
      x: r.left - hostLeft,
      y: r.top - hostTop,
      w: r.width,
      h: r.height
    };
  };

  // 1) Top HUD bars (account, notifications, Near/On Land banner, expanded floor stepper & look cue)
  let hudBottomPx = 0;
  for (const sel of [
    '.ar-nearby-land-banner-stack',
    '[data-testid="ar-nearby-land-pill"]',
    '[data-testid="ar-floor-stepper"]',
    '[data-testid="ar-vertical-look-cue"]',
    '.mobile-hud-stack',
    '.mobile-hud-top-stack',
    '.mobile-top-hud-left',
    '.mobile-top-hud-right'
  ]) {
    const r = measureVisibleRect(sel);
    if (!r) continue;
    const bottom = r.y + r.h;
    if (bottom > hudBottomPx) hudBottomPx = bottom;
  }
  const safeTopPx = computeFloatingLabelSafeTopPx({
    hudBottomPx,
    pillHalfHeightPx,
    gapPx,
    fallbackPx: 148
  });

  // 2) Bottom HUD stack (tool carousel, calibration chip, AR select card + overhanging chat FAB, Done dock)
  let highestBottomTopY = hostH - 188 + pillHalfHeightPx + gapPx;
  const bottomSelectors = [
    '.key-carousel',
    '.scene-scan-box:not(.is-centered)',
    '.ar-select-card',
    '.ar-select-chat-fab-wrap',
    '.draw-done-center-dock'
  ];
  for (const sel of bottomSelectors) {
    const r = measureVisibleRect(sel);
    if (!r) continue;
    if (r.y < highestBottomTopY) highestBottomTopY = r.y;
  }
  const computedSafeBottom = Math.ceil(hostH - highestBottomTopY + pillHalfHeightPx + gapPx);
  const safeBottomPx = Math.max(188, Math.min(Math.round(hostH * 0.62), computedSafeBottom));

  // 3) Side & floating interactive controls (right mode switch rail, left volume meter, AR card, Done button)
  const reservedRects = [];
  const obstacleSelectors = [
    '.ar-mode-switch-toggle',
    '.draw-volume-meter',
    '.ar-select-card',
    '.ar-select-chat-fab-wrap',
    '.draw-done-center-dock'
  ];
  for (const sel of obstacleSelectors) {
    const r = measureVisibleRect(sel);
    if (!r) continue;
    reservedRects.push({ x: r.x, y: r.y, w: r.w, h: r.h });
  }

  return { safeTopPx, safeBottomPx, reservedRects };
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
  safeBottomPx = 188,
  reservedRects = []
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
  const obstacles = Array.isArray(reservedRects)
    ? reservedRects.filter(
        (r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0
      )
    : [];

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
    const verticalDeltaY = Number.isFinite(Number(ud.verticalDeltaY))
      ? Number(ud.verticalDeltaY)
      : 0;
    const verticalRelation = ud.isBelowViewer
      ? 'below'
      : ud.isAboveViewer
      ? 'above'
      : 'same';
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
          verticalDeltaY,
          verticalRelation,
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
        verticalDeltaY,
        verticalRelation,
        pillX: Math.round(w * 0.5),
        pillY: Math.round(minY),
        anchorX: Math.round(w * 0.5),
        anchorY: Math.round(minY),
        showLeader: false
      });
    }
  }

  // Sort closest / inside lands first so they keep priority placement during collision nudging;
  // when two lands are vertically stacked at the same spot, order higher floors above lower floors.
  results.sort((a, b) => {
    if (a.isInside !== b.isInside) return a.isInside ? -1 : 1;
    if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
    const distDiff = a.distanceMeters - b.distanceMeters;
    if (Math.abs(distDiff) < 0.75) {
      const vertDiff = (b.verticalDeltaY || 0) - (a.verticalDeltaY || 0);
      if (Math.abs(vertDiff) >= 0.5) return vertDiff;
    }
    return distDiff;
  });

  // Collision-free vertical & side-rail separation:
  // 1) Keep floating pills strictly clear of side HUD rails (e.g. Stack/Review/Snap on the right,
  //    volume meter on the left) by nudging horizontally away from the rail.
  // 2) Stack downward first so closer lands stay above farther lands and NO label ever pushes
  //    upward into the top current-Land bar or downward into bottom cards/Done button.
  const PILL_HALF_W = 104;
  const PILL_HALF_H = 19;
  const PILL_H = 40;
  const OBS_GAP = 10;
  const pillRectAt = (cx, cy) => ({
    x: cx - PILL_HALF_W,
    y: cy - PILL_HALF_H,
    w: PILL_HALF_W * 2,
    h: PILL_HALF_H * 2
  });
  const hitsObstacle = (cx, cy) => {
    if (obstacles.length === 0) return null;
    const r = pillRectAt(cx, cy);
    return obstacles.find((obs) => rectsOverlap(r, obs, OBS_GAP)) || null;
  };
  const hitsPlaced = (cx, cy, placedList) =>
    placedList.find(
      (p) => Math.abs(p.pillX - cx) < PILL_HALF_W * 2 && Math.abs(p.pillY - cy) < PILL_H
    ) || null;

  const placed = [];
  const finalResults = [];
  for (const item of results) {
    let x = item.pillX;
    let y = item.pillY;

    // First clear side HUD obstacles horizontally (e.g. right-edge mode switch rail or left meter)
    for (let hPass = 0; hPass < 3; hPass += 1) {
      const obs = hitsObstacle(x, y);
      if (!obs) break;
      const obsCenterX = obs.x + obs.w * 0.5;
      if (obsCenterX > w * 0.55) {
        const shiftedLeft = obs.x - OBS_GAP - PILL_HALF_W;
        if (shiftedLeft >= edgePadX) {
          x = shiftedLeft;
          continue;
        }
      } else if (obsCenterX < w * 0.45) {
        const shiftedRight = obs.x + obs.w + OBS_GAP + PILL_HALF_W;
        if (shiftedRight <= w - edgePadX) {
          x = shiftedRight;
          continue;
        }
      }
      // Obstacle spans horizontally (e.g. bottom card or Done dock) -> try lifting above it
      const aboveObsY = obs.y - OBS_GAP - PILL_HALF_H;
      if (aboveObsY >= minY) {
        y = aboveObsY;
      } else {
        break;
      }
    }

    // Resolve overlaps against previously placed pills and any remaining obstacles vertically
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const hitP = hitsPlaced(x, y, placed);
      const hitO = hitsObstacle(x, y);
      if (!hitP && !hitO) break;

      if (hitP) {
        const candidateDown = hitP.pillY + PILL_H;
        const candidateUp = hitP.pillY - PILL_H;
        if (candidateDown <= maxY && !hitsObstacle(x, candidateDown)) {
          y = candidateDown;
          continue;
        }
        if (candidateUp >= minY && !hitsObstacle(x, candidateUp)) {
          y = candidateUp;
          continue;
        }
        if (candidateDown <= maxY) {
          y = candidateDown;
        } else if (candidateUp >= minY) {
          y = candidateUp;
        } else {
          break;
        }
      } else if (hitO) {
        const aboveY = hitO.y - OBS_GAP - PILL_HALF_H;
        const belowY = hitO.y + hitO.h + OBS_GAP + PILL_HALF_H;
        if (aboveY >= minY && !hitsPlaced(x, aboveY, placed)) {
          y = aboveY;
        } else if (belowY <= maxY && !hitsPlaced(x, belowY, placed)) {
          y = belowY;
        } else {
          break;
        }
      }
    }

    x = Math.round(clamp(x, edgePadX, w - edgePadX));
    y = Math.round(clamp(y, minY, maxY));

    // If a non-inside label STILL collides with an interactive HUD control after nudging,
    // cleanly suppress it instead of rendering on top of buttons or cards.
    if (obstacles.length > 0 && !item.isInside && hitsObstacle(x, y)) {
      continue;
    }

    item.pillX = x;
    item.pillY = y;
    item.showLeader =
      item.mode === 'tracking' &&
      Math.hypot(item.anchorX - item.pillX, item.anchorY - (item.pillY + 18)) >= 12;
    placed.push(item);
    finalResults.push(item);
  }

  return finalResults;
}
