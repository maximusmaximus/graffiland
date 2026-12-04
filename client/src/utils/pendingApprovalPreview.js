import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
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

/**
 * Converts a pending signature request (create_sculpture / publish_sculpture / update_sculpture)
 * into a temporary SPRAY.LAND sculpture preview object so 3D/2D maps, land showcases,
 * and the 3D Sculpture Viewer can render the live preview with an unmistakable "Preview" label
 * before the land holder approves & mints it.
 */
export function buildPendingPreviewSculpture(
  req,
  { parcels = [], existingSculptures = [], allowFallbackCoords = false } = {}
) {
  if (!req || req.status !== 'pending' || !isPendingSculptureAction(req.action)) {
    return null;
  }

  const payload = req.payload && typeof req.payload === 'object' ? req.payload : {};
  const pidUpper = String(req.parcelId || payload.parcelId || '').toUpperCase();
  const matchedParcel = pidUpper
    ? (parcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === pidUpper) || null
    : null;
  const existing = req.sculptureId
    ? (existingSculptures || []).find((s) => s && s.id === req.sculptureId) || null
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

  const parcelCoords = matchedParcel ? resolveLandCoords(matchedParcel) : null;
  const locBundle = payload.locationBundle && typeof payload.locationBundle === 'object'
    ? payload.locationBundle
    : null;
  const latCandidates = [
    parcelCoords?.lat,
    payload.lat,
    locBundle?.lat,
    existing?.lat
  ];
  const lngCandidates = [
    parcelCoords?.lng,
    payload.lng,
    locBundle?.lng,
    existing?.lng
  ];
  const rawLat = latCandidates.map(Number).find((v) => Number.isFinite(v));
  const rawLng = lngCandidates.map(Number).find((v) => Number.isFinite(v));

  if ((!Number.isFinite(rawLat) || !Number.isFinite(rawLng)) && !allowFallbackCoords) {
    return null;
  }
  const lat = Number.isFinite(rawLat) ? rawLat : 0;
  const lng = Number.isFinite(rawLng) ? rawLng : 0;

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
    altitude: Number.isFinite(Number(payload.altitude)) ? Number(payload.altitude) : 0,
    modelType,
    voxels,
    voxelCount: voxels.length,
    customModel,
    scale: scaleVal,
    anchorOffset: normalizeAnchorOffset(payload.anchorOffset, existing?.anchorOffset),
    previewDataUrl: String(payload.previewDataUrl || '').trim(),
    createdAt: req.createdAt || new Date().toISOString()
  };
}

export function buildPendingPreviewSculptures(
  pendingRequests = [],
  { parcels = [], existingSculptures = [], allowFallbackCoords = false } = {}
) {
  if (!Array.isArray(pendingRequests) || pendingRequests.length === 0) return [];
  const out = [];
  const seenReqIds = new Set();
  for (const req of pendingRequests) {
    if (!req?.id || seenReqIds.has(req.id)) continue;
    const preview = buildPendingPreviewSculpture(req, {
      parcels,
      existingSculptures,
      allowFallbackCoords
    });
    if (preview) {
      seenReqIds.add(req.id);
      out.push(preview);
    }
  }
  return out;
}

/**
 * Builds the full ordered approval preview queue across all pending sculpture requests,
 * including requests whose land is not currently loaded in the active map viewport.
 */
export function buildPendingPreviewQueue(
  pendingRequests = [],
  { parcels = [], existingSculptures = [] } = {}
) {
  return buildPendingPreviewSculptures(pendingRequests, {
    parcels,
    existingSculptures,
    allowFallbackCoords: true
  });
}

function attachReturnToNotificationsFlag(preview, returnToNotificationsOnClose = false) {
  if (!preview) return null;
  if (!returnToNotificationsOnClose) return preview;
  return {
    ...preview,
    returnToNotificationsOnClose: true
  };
}

/**
 * Computes the user's current position inside the pending approval preview queue
 * (e.g. item 1 of 5) so the Preview modal can render a compact queue counter & stepper.
 */
export function getPendingPreviewQueuePosition(
  pendingRequests = [],
  currentRequestId = '',
  { parcels = [], existingSculptures = [] } = {}
) {
  const queue = buildPendingPreviewQueue(pendingRequests, { parcels, existingSculptures });
  const total = queue.length;
  if (!total) {
    return {
      index: -1,
      currentNumber: 0,
      total: 0,
      hasPrev: false,
      hasNext: false,
      prevTitle: '',
      nextTitle: ''
    };
  }
  const cleanId = String(currentRequestId || '').trim();
  const idx = cleanId ? queue.findIndex((p) => p.pendingRequestId === cleanId) : -1;
  if (idx < 0) {
    return {
      index: -1,
      currentNumber: 1,
      total,
      hasPrev: total > 1,
      hasNext: total > 1,
      prevTitle: queue[total - 1]?.title || '',
      nextTitle: queue[0]?.title || ''
    };
  }
  const prevIdx = (idx - 1 + total) % total;
  const nextIdx = (idx + 1) % total;
  return {
    index: idx,
    currentNumber: idx + 1,
    total,
    hasPrev: total > 1,
    hasNext: total > 1,
    prevTitle: queue[prevIdx]?.title || '',
    nextTitle: queue[nextIdx]?.title || ''
  };
}

/**
 * Steps backward (-1) or forward (+1) through the pending approval preview queue
 * with wrap-around so users can skip or inspect other pending items without closing the modal.
 */
export function stepPendingPreviewQueue({
  pendingRequests = [],
  currentRequestId = '',
  direction = 1,
  parcels = [],
  existingSculptures = [],
  returnToNotificationsOnClose = false
} = {}) {
  const queue = buildPendingPreviewQueue(pendingRequests, { parcels, existingSculptures });
  if (queue.length <= 1) return null;
  const cleanId = String(currentRequestId || '').trim();
  const idx = queue.findIndex((p) => p.pendingRequestId === cleanId);
  const delta = direction < 0 ? -1 : 1;
  const targetIdx = idx >= 0 ? (idx + delta + queue.length) % queue.length : 0;
  return attachReturnToNotificationsFlag(queue[targetIdx], returnToNotificationsOnClose);
}

/**
 * Determines what the approval UI should display next immediately after approving or rejecting
 * `currentRequestId`, so users with multiple pending items automatically advance to the next
 * item to approve without being kicked back out to the map or notification bell.
 */
export function resolvePendingApprovalAdvance({
  pendingRequests = [],
  currentRequestId = '',
  parcels = [],
  existingSculptures = [],
  returnToNotificationsOnClose = false
} = {}) {
  const cleanId = String(currentRequestId || '').trim();
  const activePending = [];
  const seen = new Set();
  for (const r of Array.isArray(pendingRequests) ? pendingRequests : []) {
    if (!r?.id || seen.has(r.id) || r.status !== 'pending') continue;
    seen.add(r.id);
    activePending.push(r);
  }

  const currentQueue = buildPendingPreviewQueue(activePending, { parcels, existingSculptures });
  const currentIdx = cleanId
    ? currentQueue.findIndex((p) => p.pendingRequestId === cleanId)
    : -1;

  const remainingRequests = cleanId
    ? activePending.filter((r) => r.id !== cleanId)
    : activePending;
  const remainingPreviews = buildPendingPreviewQueue(remainingRequests, {
    parcels,
    existingSculptures
  });

  if (remainingPreviews.length > 0) {
    const nextIdx =
      currentIdx >= 0 ? currentIdx % remainingPreviews.length : 0;
    return {
      nextPreview: attachReturnToNotificationsFlag(
        remainingPreviews[nextIdx],
        returnToNotificationsOnClose
      ),
      nextHydrateRequest: null,
      nextNonPreviewRequest: null,
      remainingPreviewCount: remainingPreviews.length,
      remainingTotalCount: remainingRequests.length
    };
  }

  if (remainingRequests.length > 0) {
    const nextHydrateRequest =
      remainingRequests.find((r) => isPendingSculptureAction(r.action)) || null;
    const nextNonPreviewRequest =
      remainingRequests.find((r) => !isPendingSculptureAction(r.action)) || null;
    return {
      nextPreview: null,
      nextHydrateRequest,
      nextNonPreviewRequest,
      remainingPreviewCount: 0,
      remainingTotalCount: remainingRequests.length
    };
  }

  return {
    nextPreview: null,
    nextHydrateRequest: null,
    nextNonPreviewRequest: null,
    remainingPreviewCount: 0,
    remainingTotalCount: 0
  };
}
