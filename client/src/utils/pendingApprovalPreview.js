import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  latLngToParcelLocalMeters,
  parcelLocalOffsetToWorldLatLng
} from '../../../shared/sculpturePlacement.mjs';
import { isRealGeoCoord, parseGeoNumber } from './approvalNavigation.js';
import { resolveLandCoords } from './landMapHelpers.js';

const PENDING_SCULPTURE_ACTIONS = new Set([
  'create_sculpture',
  'publish_sculpture',
  'update_sculpture'
]);

const KNOWN_3D_FORMATS = new Set(['glb', 'gltf', 'obj', 'stl', 'ply']);

export function isPendingSculptureAction(action = '') {
  return PENDING_SCULPTURE_ACTIONS.has(String(action || '').trim());
}

function inferModelFormatFromPayload(payload = {}) {
  const direct = String(payload?.modelFormat || payload?.model?.format || '')
    .trim()
    .toLowerCase()
    .replace(/^\./, '');
  if (KNOWN_3D_FORMATS.has(direct)) return direct;

  const urlRaw = String(payload?.modelUrl || payload?.model?.url || '').trim();
  if (urlRaw) {
    const cleanPath = urlRaw.split(/[?#]/)[0];
    const ext = cleanPath.includes('.') ? cleanPath.split('.').pop().toLowerCase() : '';
    if (KNOWN_3D_FORMATS.has(ext)) return ext;
    return 'glb';
  }
  return '';
}

function normalizeAnchorOffset(rawOffset = null, fallbackOffset = null) {
  const base = fallbackOffset && typeof fallbackOffset === 'object' ? fallbackOffset : {};
  const src = rawOffset && typeof rawOffset === 'object' ? rawOffset : {};
  const pick = (k) => {
    if (src[k] !== undefined && Number.isFinite(Number(src[k]))) return Number(src[k]);
    if (base[k] !== undefined && Number.isFinite(Number(base[k]))) return Number(base[k]);
    return 0;
  };
  return {
    dx: pick('dx'),
    dy: Math.max(0, pick('dy')),
    dz: pick('dz'),
    yaw: pick('yaw'),
    pitch: pick('pitch'),
    roll: pick('roll')
  };
}

function roundLocal3(n) {
  return Math.round(Number(n) * 1000) / 1000;
}

function getParcelVolumeForPreview(parcel) {
  const vol = parcel?.volume;
  if (!vol || typeof vol !== 'object') return null;
  const centerLat = parseGeoNumber(vol.centerLat ?? parcel?.centerLat);
  const centerLng = parseGeoNumber(vol.centerLng ?? parcel?.centerLng);
  const widthMeters = Number(vol.widthMeters);
  const depthMeters = Number(vol.depthMeters);
  if (
    !isRealGeoCoord(centerLat, centerLng) ||
    !Number.isFinite(widthMeters) ||
    widthMeters <= 0 ||
    !Number.isFinite(depthMeters) ||
    depthMeters <= 0
  ) {
    return null;
  }
  const heightMeters = Number(vol.heightMeters);
  return {
    centerLat,
    centerLng,
    widthMeters,
    depthMeters,
    heightMeters: Number.isFinite(heightMeters) && heightMeters > 0 ? heightMeters : null,
    rotationDeg: Number.isFinite(Number(vol.rotationDeg)) ? Number(vol.rotationDeg) : 0
  };
}

/**
 * Checks whether a pending preview targeting `parcel` is permitted to be anchored inside
 * that parcel's boundary (owner, steward, collaborator, listed contributor, or open
 * non-frozen land). Explicit `isPermitted` overrides automatic inference.
 */
export function isUserPermittedPreviewOnParcel(
  req,
  parcel,
  { currentUser = null, isPermitted = undefined, allowDefaultWhenTargeted = true } = {}
) {
  if (!parcel || typeof parcel !== 'object') return false;
  if (typeof isPermitted === 'boolean') return isPermitted;
  if (typeof req?.canPlaceOnParcel === 'boolean') return req.canPlaceOnParcel;

  const isFrozen = Boolean(parcel.frozen ?? parcel.isFrozen ?? parcel.settings?.frozen);
  if (parcel.isOwned === true) return true;

  const normSub = (v) => String(v || '').trim().toLowerCase();
  const ownerSubs = new Set(
    [parcel.ownerSub, parcel.stewardSub, parcel.firstHumanSub, parcel.collaboratorSub]
      .map(normSub)
      .filter(Boolean)
  );
  const contributorSubs = new Set(
    (Array.isArray(parcel.contributorSubs) ? parcel.contributorSubs : [])
      .map(normSub)
      .filter(Boolean)
  );
  const actorSubs = [
    currentUser?.id,
    currentUser?.sub,
    req?.requesterSub,
    req?.ownerSub,
    req?.userSub
  ]
    .map(normSub)
    .filter(Boolean);

  const isOwnerOrSteward = actorSubs.some((s) => ownerSubs.has(s));
  if (isOwnerOrSteward) return true;
  if (isFrozen) return false;

  const isContributor = actorSubs.some((s) => contributorSubs.has(s));
  if (isContributor) return true;

  const requireApproval = Boolean(
    parcel.requireApproval ?? parcel.settings?.requireApproval ?? false
  );
  if (requireApproval && currentUser && actorSubs.length > 0) {
    return false;
  }

  return Boolean(allowDefaultWhenTargeted);
}

/**
 * Resolves the world anchor `(lat, lng)` and parcel-local `anchorOffset` for a pending
 * sculpture preview. When targeting a parcel where placement is permitted:
 *   1. Rebases `anchorOffset` from the payload's original reference coordinate (or geohash
 *      `bounds.center` fallback when the offset was computed relative to the geohash cell
 *      center rather than `volume.centerLat/centerLng`) so the preview never suffers a
 *      double-offset outside the pink wireframe box.
 *   2. Clamps the resulting parcel-local `(dx, dy, dz)` inside the parcel's interior bounds
 *      so permitted previews always appear cleanly inside the selected land.
 */
export function resolvePreviewPlacementInParcel({
  payload = {},
  existing = null,
  matchedParcel = null,
  rawOffset = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 },
  isPermitted = true
} = {}) {
  const parcelCoords = matchedParcel ? resolveLandCoords(matchedParcel) : null;
  const locBundle =
    payload?.locationBundle && typeof payload.locationBundle === 'object'
      ? payload.locationBundle
      : null;
  const payloadHasCoords = isRealGeoCoord(payload?.lat, payload?.lng);
  const bundleHasCoords = isRealGeoCoord(locBundle?.lat, locBundle?.lng);
  const existingHasCoords = isRealGeoCoord(existing?.lat, existing?.lng);

  const vol = matchedParcel && isPermitted ? getParcelVolumeForPreview(matchedParcel) : null;
  if (vol) {
    const halfW = vol.widthMeters * 0.5;
    const halfD = vol.depthMeters * 0.5;
    const marginX = Math.min(0.45, halfW * 0.12);
    const marginZ = Math.min(0.45, halfD * 0.12);
    const maxDx = Math.max(0, halfW - marginX);
    const maxDz = Math.max(0, halfD - marginZ);
    const isInsideVol = (lx, lz) => Math.abs(lx) <= halfW && Math.abs(lz) <= halfD;

    const rawDx = Number(rawOffset.dx || 0);
    const rawDz = Number(rawOffset.dz || 0);
    const rawDy = Math.max(0, Number(rawOffset.dy || 0));

    let localX = rawDx;
    let localZ = rawDz;
    let rebased = false;

    const sourceRef = payloadHasCoords
      ? { lat: parseGeoNumber(payload.lat), lng: parseGeoNumber(payload.lng) }
      : bundleHasCoords
        ? { lat: parseGeoNumber(locBundle.lat), lng: parseGeoNumber(locBundle.lng) }
        : existingHasCoords
          ? { lat: parseGeoNumber(existing.lat), lng: parseGeoNumber(existing.lng) }
          : null;

    if (
      sourceRef &&
      (Math.abs(sourceRef.lat - vol.centerLat) > 1e-7 ||
        Math.abs(sourceRef.lng - vol.centerLng) > 1e-7)
    ) {
      const intendedWorld = parcelLocalOffsetToWorldLatLng(
        sourceRef.lat,
        sourceRef.lng,
        rawDx,
        rawDz,
        vol.rotationDeg
      );
      const local = latLngToParcelLocalMeters(intendedWorld.lat, intendedWorld.lng, vol);
      localX = local.baseX;
      localZ = local.baseZ;
      rebased = true;
    } else if (!isInsideVol(rawDx, rawDz)) {
      const boundsCenterLat = parseGeoNumber(matchedParcel?.bounds?.center?.[0]);
      const boundsCenterLng = parseGeoNumber(matchedParcel?.bounds?.center?.[1]);
      if (isRealGeoCoord(boundsCenterLat, boundsCenterLng)) {
        const fromBoundsWorld = parcelLocalOffsetToWorldLatLng(
          boundsCenterLat,
          boundsCenterLng,
          rawDx,
          rawDz,
          vol.rotationDeg
        );
        const fromBoundsLocal = latLngToParcelLocalMeters(
          fromBoundsWorld.lat,
          fromBoundsWorld.lng,
          vol
        );
        if (isInsideVol(fromBoundsLocal.baseX, fromBoundsLocal.baseZ)) {
          localX = fromBoundsLocal.baseX;
          localZ = fromBoundsLocal.baseZ;
          rebased = true;
        }
      }
    }

    const clampedDx = roundLocal3(Math.max(-maxDx, Math.min(maxDx, localX)));
    const clampedDz = roundLocal3(Math.max(-maxDz, Math.min(maxDz, localZ)));
    const clampedDy =
      vol.heightMeters !== null
        ? roundLocal3(Math.max(0, Math.min(Math.max(0, vol.heightMeters - 0.25), rawDy)))
        : roundLocal3(rawDy);
    const clamped =
      Math.abs(clampedDx - localX) > 0.005 ||
      Math.abs(clampedDz - localZ) > 0.005 ||
      Math.abs(clampedDy - rawDy) > 0.005;

    return {
      rawLat: vol.centerLat,
      rawLng: vol.centerLng,
      anchorOffset: {
        ...rawOffset,
        dx: clampedDx,
        dy: clampedDy,
        dz: clampedDz
      },
      rebasedToParcelCenter: rebased,
      clampedToParcelBounds: clamped
    };
  }

  const coordPairs = isPermitted
    ? [
        [parcelCoords?.lat, parcelCoords?.lng],
        [payload?.lat, payload?.lng],
        [locBundle?.lat, locBundle?.lng],
        [existing?.lat, existing?.lng]
      ]
    : [
        [payload?.lat, payload?.lng],
        [locBundle?.lat, locBundle?.lng],
        [existing?.lat, existing?.lng]
      ];
  let rawLat = null;
  let rawLng = null;
  for (const [candLat, candLng] of coordPairs) {
    if (isRealGeoCoord(candLat, candLng)) {
      rawLat = parseGeoNumber(candLat);
      rawLng = parseGeoNumber(candLng);
      break;
    }
  }
  return {
    rawLat,
    rawLng,
    anchorOffset: rawOffset,
    rebasedToParcelCenter: false,
    clampedToParcelBounds: false
  };
}

/**
 * Converts a pending signature request (create_sculpture / publish_sculpture / update_sculpture)
 * into a temporary SPRAY.LAND sculpture preview object so 3D/2D maps, land showcases,
 * and the 3D Sculpture Viewer can render the live preview with an unmistakable "Preview" label
 * before the land holder approves & mints it.
 */
export function buildPendingPreviewSculpture(
  req,
  {
    parcels = [],
    existingSculptures = [],
    allowFallbackCoords = false,
    currentUser = null,
    isPermitted = undefined
  } = {}
) {
  if (!req || req.status !== 'pending' || !isPendingSculptureAction(req.action)) {
    return null;
  }

  const payload = req.payload && typeof req.payload === 'object' ? req.payload : {};
  const existing = req.sculptureId
    ? (existingSculptures || []).find((s) => s && s.id === req.sculptureId) || null
    : null;
  const pidUpper = String(
    req.parcelId ||
      payload.parcelId ||
      payload.targetParcelId ||
      payload.landId ||
      existing?.parcelId ||
      ''
  )
    .trim()
    .toUpperCase();
  const matchedParcel = pidUpper
    ? (parcels || []).find((p) => String(p?.parcelId || '').trim().toUpperCase() === pidUpper) || null
    : null;

  const rawVoxels = Array.isArray(payload.voxels)
    ? payload.voxels
    : Array.isArray(payload.cleanVoxels)
      ? payload.cleanVoxels
      : null;

  const inlineBase64 = String(payload.modelBase64 || payload.model?.dataBase64 || '').trim();
  const inlineText = String(
    payload.modelData || payload.model?.data || payload.model?.dataText || ''
  );
  const modelUrl = String(payload.modelUrl || payload.model?.url || '').trim();
  const inferredFormat = inferModelFormatFromPayload(payload);
  const hasAttachedModel = Boolean(payload.hasAttachedModel || payload.model?.hasAttachedModel);
  const payloadHasCustomModel = Boolean(
    inferredFormat || inlineBase64 || inlineText.trim() || modelUrl || hasAttachedModel
  );

  let modelType = 'voxel';
  let voxels = [];
  let customModel = null;

  if (payloadHasCustomModel) {
    const scaleNum = Number(payload.modelScale ?? payload.model?.scale ?? existing?.customModel?.scale ?? 1);
    const rotYNum = Number(
      payload.modelRotationY ?? payload.model?.rotationY ?? existing?.customModel?.rotationY ?? 0
    );
    modelType = 'custom-3d';
    customModel = {
      format: inferredFormat || 'glb',
      downloadUrl: modelUrl,
      proxyUrl: `/api/signatures/requests/${encodeURIComponent(req.id)}/preview-model`,
      inlineBase64,
      inlineText: inlineText.trim() ? inlineText : '',
      scale: Number.isFinite(scaleNum) && scaleNum > 0 ? scaleNum : 1,
      rotationY: Number.isFinite(rotYNum) ? rotYNum : 0
    };
  } else if (rawVoxels && rawVoxels.length > 0) {
    modelType = 'voxel';
    voxels = rawVoxels;
  } else if (req.action === 'update_sculpture' && existing) {
    modelType = existing.modelType || (existing.customModel?.format ? 'custom-3d' : 'voxel');
    voxels = Array.isArray(existing.voxels) ? existing.voxels : [];
    if (existing.customModel) {
      const nextScale = Number(payload.modelScale ?? existing.customModel.scale ?? 1);
      customModel = {
        ...existing.customModel,
        scale: Number.isFinite(nextScale) && nextScale > 0 ? nextScale : 1
      };
    }
  } else {
    return null;
  }

  const rawOffset = normalizeAnchorOffset(payload.anchorOffset, existing?.anchorOffset);
  const permittedOnParcel = matchedParcel
    ? isUserPermittedPreviewOnParcel(req, matchedParcel, { currentUser, isPermitted })
    : true;
  const placement = resolvePreviewPlacementInParcel({
    payload,
    existing,
    matchedParcel,
    rawOffset,
    isPermitted: permittedOnParcel
  });
  const rawLat = placement.rawLat;
  const rawLng = placement.rawLng;

  const hasValidCoords = rawLat !== null && rawLng !== null;
  if (!hasValidCoords && !allowFallbackCoords) {
    return null;
  }
  const lat = hasValidCoords ? rawLat : 0;
  const lng = hasValidCoords ? rawLng : 0;

  const landDisplayName = resolveLandDisplayName(
    {
      customName:
        matchedParcel?.customName || req.parcelName || req.landDisplayName || existing?.parcelName || '',
      displayName: matchedParcel?.displayName || req.landDisplayName || ''
    },
    { defaultName: 'Land' }
  );

  const rawTitle = String(
    payload.title ||
      existing?.title ||
      String(req.summaryTitle || '')
        .replace(/^(Place|Update|Publish)\s+"/i, '')
        .replace(/"$/, '') ||
      'Pending Artwork'
  ).trim();

  const scaleVal =
    modelType === 'custom-3d'
      ? customModel?.scale || 1
      : Number.isFinite(Number(payload.modelScale)) && Number(payload.modelScale) > 0
        ? Number(payload.modelScale)
        : 1;

  return {
    id: `pending-preview:${req.id}`,
    isPendingPreview: true,
    pendingRequestId: req.id,
    pendingRequest: req,
    pendingAction: req.action,
    pendingAgentName: String(req.agentName || 'Paired Agent').trim(),
    pendingExpiresAt: req.expiresAt || '',
    parcelId: matchedParcel?.parcelId || req.parcelId || existing?.parcelId || '',
    parcelName: matchedParcel?.customName || req.parcelName || '',
    landDisplayName,
    title: rawTitle,
    description: String(payload.description || req.summaryDescription || existing?.description || '').trim(),
    lat,
    lng,
    hasValidCoords,
    coordsFallback: !hasValidCoords,
    altitude: Number.isFinite(Number(payload.altitude)) ? Number(payload.altitude) : 0,
    modelType,
    voxels,
    voxelCount: voxels.length,
    customModel,
    scale: scaleVal,
    anchorOffset: placement.anchorOffset,
    previewPermittedOnParcel: permittedOnParcel,
    previewRebasedToParcelCenter: placement.rebasedToParcelCenter,
    previewClampedToParcelBounds: placement.clampedToParcelBounds,
    previewDataUrl: String(payload.previewDataUrl || '').trim(),
    createdAt: req.createdAt || new Date().toISOString()
  };
}

export function buildPendingPreviewSculptures(
  pendingRequests = [],
  { parcels = [], existingSculptures = [], currentUser = null, isPermitted = undefined } = {}
) {
  if (!Array.isArray(pendingRequests) || pendingRequests.length === 0) return [];
  const out = [];
  const seenReqIds = new Set();
  for (const req of pendingRequests) {
    if (!req?.id || seenReqIds.has(req.id)) continue;
    const preview = buildPendingPreviewSculpture(req, {
      parcels,
      existingSculptures,
      currentUser,
      isPermitted
    });
    if (preview) {
      seenReqIds.add(req.id);
      out.push(preview);
    }
  }
  return out;
}
