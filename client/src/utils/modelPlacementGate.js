import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { computeParcelEdgeDistanceMeters } from './arLandHelpers.js';
import { formatDistance } from './measurementUnits.js';
import { localizePublishErrorText } from './publishFitFormatting.js';
import {
  describeCameraNeededAction,
  describeLocationNeededAction
} from './permissionMessages.js';
import { buildWalkingSpeedBlockMessage } from './walkingSpeedGuard.js';

function hasValidLocationCoords(location) {
  if (!location || typeof location !== 'object') return false;
  const lat = Number(location.lat);
  const lng = Number(location.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0);
}

function resolveTargetLandEdgeDistanceMeters(targetLand, location) {
  if (!targetLand || typeof targetLand !== 'object') return null;
  if (targetLand.isInside === true) return 0;

  if (Number.isFinite(Number(targetLand.edgeDistanceMetersExact))) {
    return Math.max(0, Number(targetLand.edgeDistanceMetersExact));
  }
  if (Number.isFinite(Number(targetLand.edgeDistanceMeters))) {
    return Math.max(0, Number(targetLand.edgeDistanceMeters));
  }
  if (targetLand.volume && hasValidLocationCoords(location)) {
    const computed = computeParcelEdgeDistanceMeters(
      Number(location.lat),
      Number(location.lng),
      targetLand.volume
    );
    if (Number.isFinite(computed)) return Math.max(0, computed);
  }
  if (Number.isFinite(Number(targetLand.distanceMeters))) {
    return Math.max(0, Number(targetLand.distanceMeters));
  }
  return null;
}

/**
 * Evaluates whether a mobile AR user can currently enter 3D model search & place a model.
 * Prevents users from entering the Search 3D Models sheet only to encounter a disabled Place button,
 * and returns plain-English instructions telling them what they need to do next.
 *
 * @param {{
 *   cameraReady?: boolean,
 *   webxrActive?: boolean,
 *   location?: { lat: number, lng: number } | null,
 *   calibrationReady?: boolean,
 *   calibrationLoss?: { summary?: string } | null,
 *   calibrationReadiness?: { progressPct?: number, subHint?: string } | null,
 *   calibrationBlockReason?: string,
 *   sceneScan?: { optimal?: boolean, coveragePct?: number, scannedCount?: number, targetCount?: number } | null,
 *   originBlocked?: boolean,
 *   originReason?: string,
 *   targetLand?: any,
 *   requireInsideTargetLand?: boolean,
 *   hasDrawnVoxels?: boolean,
 *   movingTooFast?: boolean,
 *   movingSpeedMps?: number | null,
 *   unitSystem?: 'imperial' | 'metric',
 *   userAgent?: string
 * }} [options]
 */
export function evaluateMobileModelPlacementGate({
  cameraReady = false,
  webxrActive = false,
  location = null,
  calibrationReady = false,
  calibrationLoss = null,
  calibrationReadiness = null,
  sceneScan = null,
  originBlocked = false,
  originReason = '',
  targetLand = null,
  requireInsideTargetLand = false,
  hasDrawnVoxels = false,
  movingTooFast = false,
  movingSpeedMps = null,
  unitSystem = 'imperial',
  userAgent
} = {}) {
  if (movingTooFast) {
    return {
      canPlace: false,
      code: 'moving_too_fast',
      title: 'Slow Down to Place Art',
      message: buildWalkingSpeedBlockMessage({
        speedMps: movingSpeedMps,
        unitSystem,
        redirected: false
      }),
      shortHint: 'Slow to a walk to place art',
      actionLabel: 'Open Nearby Map',
      actionType: 'open_nearby_map',
      parcelId: targetLand?.parcelId || ''
    };
  }

  if (hasDrawnVoxels) {
    return {
      canPlace: false,
      code: 'drawing_in_progress',
      title: 'Finish or Clear Your Drawing First',
      message:
        '3D models and drawn art cannot be combined — they must be separate works. Publish, save, or clear your current drawing before placing a 3D model.',
      shortHint: 'Publish or clear drawing first',
      actionLabel: 'Clear Drawing',
      actionType: 'clear_drawing',
      parcelId: targetLand?.parcelId || ''
    };
  }

  const cameraLive = Boolean(cameraReady || webxrActive);
  if (!cameraLive) {
    const action = describeCameraNeededAction({ userAgent });
    return {
      canPlace: false,
      code: 'camera_required',
      title: 'Camera Needed to Place 3D Models',
      message: `Turn on your rear camera before placing 3D models. ${action}`,
      shortHint: 'Allow rear camera first',
      actionLabel: 'Retry Camera',
      actionType: 'retry_camera',
      parcelId: targetLand?.parcelId || ''
    };
  }

  const hasLocation = hasValidLocationCoords(location);
  if (!hasLocation) {
    const action = describeLocationNeededAction({ userAgent });
    return {
      canPlace: false,
      code: 'location_required',
      title: 'GPS Location Needed',
      message: `Wait for your GPS location to lock before placing 3D models on land. ${action}`,
      shortHint: 'Wait for GPS lock first',
      actionLabel: 'Retry GPS',
      actionType: 'retry_location',
      parcelId: targetLand?.parcelId || ''
    };
  }

  if (targetLand && typeof targetLand === 'object') {
    const landName = resolveLandDisplayName(targetLand, { defaultName: 'this land' });
    const parcelId = String(targetLand.parcelId || '');
    const isFrozen = Boolean(
      targetLand.isFrozen || targetLand.frozen || targetLand.settings?.frozen
    );
    if (isFrozen) {
      const isOwned = Boolean(targetLand.isOwned);
      return {
        canPlace: false,
        code: 'land_frozen',
        title: `"${landName}" Is Frozen`,
        message: isOwned
          ? `"${landName}" is frozen, so new 3D models cannot be placed here. Open Land Settings and unfreeze it first, or walk to another open spot.`
          : `"${landName}" is frozen by its owner, so new 3D models cannot be placed here. Walk to an open spot or another land first.`,
        shortHint: `"${landName}" is frozen`,
        actionLabel: isOwned ? 'Open Land Settings' : 'Return to Camera',
        actionType: isOwned ? 'manage_land' : 'none',
        parcelId
      };
    }

    const stewardStatus = String(targetLand.stewardStatus || '').toLowerCase();
    if (stewardStatus === 'expired' || stewardStatus === 'archived') {
      return {
        canPlace: false,
        code: 'land_unavailable',
        title: `"${landName}" Is No Longer Active`,
        message: `"${landName}" is ${stewardStatus} and cannot accept new 3D models. Choose another land or walk to an open spot.`,
        shortHint: `"${landName}" is ${stewardStatus}`,
        actionLabel: 'Return to Camera',
        actionType: 'none',
        parcelId
      };
    }

    if (requireInsideTargetLand || targetLand.isInside === false) {
      const edgeDist = resolveTargetLandEdgeDistanceMeters(targetLand, location);
      if (edgeDist !== null && edgeDist > 1.5) {
        const distLabel = formatDistance(edgeDist, unitSystem);
        return {
          canPlace: false,
          code: 'land_out_of_range',
          title: `Walk Onto "${landName}" First`,
          message: `You are ${distLabel} away from "${landName}". Walk inside its glowing boundary (or tap Find in AR) before placing a 3D model here.`,
          shortHint: `Walk ${distLabel} onto "${landName}"`,
          actionLabel: 'Find in AR',
          actionType: 'find_in_ar',
          parcelId,
          distanceMeters: edgeDist
        };
      }
    }
  }

  if (!calibrationReady) {
    const rawPct =
      calibrationReadiness?.progressPct ??
      sceneScan?.coveragePct ??
      (Number(sceneScan?.targetCount) > 0
        ? Math.round((Number(sceneScan?.scannedCount || 0) / Number(sceneScan.targetCount)) * 100)
        : 0);
    const progressPct = Math.max(0, Math.min(100, Math.round(Number(rawPct) || 0)));
    const lossSummary = String(calibrationLoss?.summary || '')
      .trim()
      .replace(/\.+$/, '');

    let message;
    if (lossSummary) {
      message = `AR tracking paused (${lossSummary}). Hold your phone up and pan slowly left and right until the SPRAY.LAND blocks reach 100%, then tap Search 3D Models again.`;
    } else if (progressPct > 0 && progressPct < 100) {
      message = `Finish calibrating your space first (${progressPct}% done). Slowly pan your phone left and right until the SPRAY.LAND blocks reach 100%, then tap Search 3D Models again.`;
    } else {
      message =
        'Calibrate your space before placing a 3D model. Slowly pan your phone left and right until the SPRAY.LAND blocks reach 100%, then tap Search 3D Models again.';
    }

    return {
      canPlace: false,
      code: 'calibration_required',
      title: 'Calibrate Your Space First',
      message,
      shortHint:
        progressPct > 0 && progressPct < 100
          ? `Finish calibrating (${progressPct}%)`
          : 'Calibrate your space first',
      actionLabel: 'Calibrate in Camera',
      actionType: 'expand_calibration',
      progressPct,
      parcelId: targetLand?.parcelId || ''
    };
  }

  if (originBlocked) {
    const cleanReason = String(originReason || '')
      .trim()
      .replace(/\.+$/, '');
    return {
      canPlace: false,
      code: 'view_blocked',
      title: 'Camera View Is Blocked',
      message: cleanReason
        ? `${cleanReason}. Uncover your rear camera or step back from nearby objects, then try again.`
        : 'Your rear camera view is blocked. Uncover the lens or step back from nearby objects, then try again.',
      shortHint: 'Uncover camera view first',
      actionLabel: 'Return to Camera',
      actionType: 'none',
      parcelId: targetLand?.parcelId || ''
    };
  }

  return {
    canPlace: true,
    code: 'ready',
    title: '',
    message: '',
    shortHint: '',
    actionLabel: '',
    actionType: 'none',
    parcelId: targetLand?.parcelId || ''
  };
}

/**
 * Evaluates whether a desktop user can place 3D models onto a specific land parcel.
 *
 * @param {{
 *   parcel?: any,
 *   user?: any,
 *   isFrozen?: boolean,
 *   isLandOwner?: boolean
 * }} [options]
 */
export function evaluateDesktopLandModelPlacementGate({
  parcel = null,
  user = null,
  isFrozen,
  isLandOwner = false
} = {}) {
  if (!parcel || typeof parcel !== 'object') {
    return {
      canPlace: false,
      code: 'no_land',
      title: 'Select a Land First',
      message: 'Pick an active land on the map before placing a 3D model.',
      actionLabel: '',
      actionType: 'none'
    };
  }

  const landName = resolveLandDisplayName(parcel, { defaultName: 'this land' });
  const stewardStatus = String(parcel.stewardStatus || '').toLowerCase();
  if (stewardStatus === 'expired' || stewardStatus === 'archived') {
    return {
      canPlace: false,
      code: 'land_unavailable',
      title: `"${landName}" Is No Longer Active`,
      message: `"${landName}" is ${stewardStatus} and cannot accept new 3D models. Choose another active land instead.`,
      actionLabel: '',
      actionType: 'none'
    };
  }

  const frozen =
    isFrozen !== undefined
      ? Boolean(isFrozen)
      : Boolean(parcel.isFrozen || parcel.frozen || parcel.settings?.frozen);
  if (frozen) {
    return {
      canPlace: false,
      code: 'land_frozen',
      title: `"${landName}" Is Frozen`,
      message: isLandOwner
        ? `"${landName}" is currently frozen, so new 3D models cannot be placed here. Click "Unfreeze Land" below to allow placements again.`
        : `"${landName}" is frozen by its owner, so new 3D models cannot be placed here right now. Choose another open land instead.`,
      actionLabel: isLandOwner ? 'Unfreeze Land' : '',
      actionType: isLandOwner ? 'unfreeze_land' : 'none'
    };
  }

  if (!user?.id) {
    return {
      canPlace: false,
      code: 'login_required',
      title: 'Sign In to Place 3D Models',
      message: `Sign in with Google to place 3D models on "${landName}" and save them to your account.`,
      actionLabel: 'Sign in with Google',
      actionType: 'login'
    };
  }

  return {
    canPlace: true,
    code: 'ready',
    title: '',
    message: '',
    actionLabel: '',
    actionType: 'none'
  };
}

/**
 * Translates raw network, loader, validation, or server errors into clear plain-English
 * feedback explaining why 3D model placement failed and what the user should do next.
 *
 * @param {any} err
 * @param {{ itemTitle?: string, landName?: string, unitSystem?: 'imperial' | 'metric' | null }} [context]
 */
export function formatModelPlacementError(
  err,
  { itemTitle = '', landName = '', unitSystem = null } = {}
) {
  const cleanTitle = String(itemTitle || '').trim();
  const cleanLand = String(landName || '').trim();
  const itemLabel = cleanTitle ? `"${cleanTitle}"` : 'this 3D model';
  const landLabel = cleanLand ? `"${cleanLand}"` : 'this land';
  const localizeIfRequested = (msg) =>
    unitSystem ? localizePublishErrorText(msg, unitSystem) : msg;

  const status = Number(err?.status || err?.data?.status || 0);
  const raw = String(
    err?.data?.error || err?.message || (typeof err === 'string' ? err : '') || ''
  ).trim();
  const maxSafeScale = Number(err?.data?.maxSafeScale);

  if (/frozen/i.test(raw)) {
    return `${landLabel} is frozen, so new 3D models cannot be placed here. Unfreeze the land first or choose another open land.`;
  }

  if (status === 401 || /\b(unauthorized|not signed in|sign in|login required|session expired)\b/i.test(raw)) {
    return `Sign in with Google first, then try placing ${itemLabel} on ${landLabel} again.`;
  }

  if (
    /anchoroffset|landmark bounds|exceed|out of bounds|outside.*(land|parcel|boundary|volume)|too large for|too big|maxSafeScale|fit inside/i.test(
      raw
    ) ||
    (Number.isFinite(maxSafeScale) && maxSafeScale > 0)
  ) {
    if (Number.isFinite(maxSafeScale) && maxSafeScale > 0) {
      return `${itemLabel} is too large for ${landLabel} at its current size. Reduce the scale to ${maxSafeScale.toFixed(2)}× or smaller (or move it closer to the center) and try again.`;
    }
    return `${itemLabel} extends outside ${landLabel}'s 3D boundary. Lower the scale or move it closer to the center of the land, then try again.`;
  }

  if (/overlap|collid|intersect|another sculpture|occupied/i.test(raw)) {
    return `${itemLabel} overlaps another artwork on ${landLabel}. Move it to an open spot and try again.`;
  }

  if (
    status === 413 ||
    /file too large|payload too large|4\s*mb|triangle|polycount|vertex limit/i.test(raw)
  ) {
    return `${itemLabel} is too complex or too large (limit: 4 MB / 150,000 triangles). Pick a lighter 3D model or compress it before trying again.`;
  }

  if (
    /decode|parse|corrupt|invalid gltf|invalid glb|unsupported.*format|magic|draco|not a supported 3d|empty mesh|no mesh/i.test(
      raw
    )
  ) {
    return `Could not read ${itemLabel}'s 3D geometry. Pick a different model or verify the link points to a valid .GLB, .GLTF, .OBJ, .STL, or .PLY file.`;
  }

  if (status === 429 || /rate limit|too many requests/i.test(raw)) {
    return `Too many placement requests at once. Wait a few seconds and try placing ${itemLabel} again.`;
  }

  if (
    status >= 500 ||
    /failed to fetch|networkerror|load failed|cors|err_network|timeout|timed out|abort|econnrefused|offline/i.test(
      raw
    )
  ) {
    return `Could not download ${itemLabel} because of a network or host error. Check your internet connection and try again, or pick another 3D model.`;
  }

  if (status === 403 || /\b(forbidden|permission denied|not allowed)\b/i.test(raw)) {
    return raw && !/^(forbidden|error|http\s+\d+)/i.test(raw)
      ? localizeIfRequested(raw)
      : `You don't have permission to place ${itemLabel} on ${landLabel}. Try another open land or ask the land owner.`;
  }

  if (
    raw &&
    !/^(TypeError|SyntaxError|ReferenceError|RangeError|Error|DOMException|HTTP\s+\d+):/i.test(raw)
  ) {
    return localizeIfRequested(raw);
  }

  return `Could not place ${itemLabel}${cleanLand ? ` on "${cleanLand}"` : ''}. Check your connection and try again, or pick another 3D model.`;
}

/**
 * Formats a concise, plain-English placement banner summary paired with fuller
 * explanatory details meant to live inside an adjacent `(i)` InfoTip popover.
 * Keeps the main Save panel compact and jargon-free while preserving details on demand.
 *
 * @param {{
 *   livePlacement?: any,
 *   propError?: string,
 *   detailedMessage?: string,
 *   editScale?: number,
 *   maxSafeScale?: number,
 *   artworkDimsLabel?: string,
 *   landDimsLabel?: string
 * }} params
 * @returns {{ summary: string, detailTitle: string, detailText: string }}
 */
export function buildConcisePlacementIssue({
  livePlacement = null,
  propError = '',
  detailedMessage = '',
  editScale = 1,
  maxSafeScale = 0,
  artworkDimsLabel = '',
  landDimsLabel = ''
} = {}) {
  const reason = String(livePlacement?.reason || '').trim().toLowerCase();
  const raw = String(detailedMessage || livePlacement?.message || propError || '').trim();
  const lower = raw.toLowerCase();

  // 1. Oversize / exceeds land bounds
  if (reason === 'exceeds_land_bounds' || /exceeds|too large|too big/i.test(lower)) {
    const scaleNum = Number(editScale || 1);
    const maxNum = Number(livePlacement?.maxScaleForLand || maxSafeScale || 0);
    const detailParts = [];
    if (artworkDimsLabel && landDimsLabel) {
      detailParts.push(
        `At ${scaleNum.toFixed(2)}× (${artworkDimsLabel}), this artwork is larger than the ${landDimsLabel} land space.`
      );
    } else if (raw) {
      detailParts.push(raw);
    }
    if (Number.isFinite(maxNum) && maxNum > 0) {
      detailParts.push(`Largest scale that fits here is ${maxNum.toFixed(2)}×.`);
    }
    return {
      summary: 'Too big to fit this land.',
      detailTitle: 'Why it won’t fit',
      detailText:
        detailParts.join(' ') ||
        'This artwork is larger than the land bounds. Auto Resolve will scale it to fit cleanly.'
    };
  }

  // 2. Overlapping / colliding with another artwork
  if (
    reason === 'collision_out_of_bounds' ||
    reason === 'intersects_existing_item' ||
    reason === 'land_full' ||
    reason === 'no_open_land_space' ||
    /intersect|overlap|collision|crowd|no open space|land_full/i.test(lower)
  ) {
    const quotedNames = Array.from(raw.matchAll(/"([^"]+)"/g))
      .map((m) => String(m[1] || '').trim())
      .filter(Boolean)
      .slice(0, 2);
    const summary =
      quotedNames.length > 0
        ? `Overlaps ${quotedNames.map((n) => `"${n}"`).join(', ')}.`
        : 'Overlaps another artwork here.';
    return {
      summary,
      detailTitle: 'Artwork overlap',
      detailText:
        raw ||
        'Artworks cannot overlap each other or extend past the land edges. Auto Resolve will move or resize it to a clear spot.'
    };
  }

  // 3. Anchor offset / outside parcel landmark bounds (avoid raw |dx|,|dz| <= 20m jargon in banner)
  if (/anchoroffset|landmark bounds|outside/i.test(lower)) {
    return {
      summary: 'Outside this land’s placement area.',
      detailTitle: 'Placement bounds',
      detailText:
        'This artwork’s saved position sits outside the allowed area for this land. Auto Resolve will recenter and fit it cleanly inside the land bounds.'
    };
  }

  return {
    summary: 'Needs adjustment to fit here.',
    detailTitle: 'Placement details',
    detailText:
      raw ||
      'Adjust the artwork’s size or position so it stays cleanly inside this land.'
  };
}
