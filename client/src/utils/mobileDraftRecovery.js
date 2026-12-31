/**
 * Local draft persistence & unexpected mobile reload recovery helpers for placed 3D catalog
 * models, voxel art, and in-progress 3D transforms (`artTransform`).
 *
 * Keeps serialized payloads compact and strictly JSON-safe so localStorage / sessionStorage
 * never bloat with oversized inline base64 previews, and accurately distinguishes an
 * unexpected browser tab reload/OOM recovery from opening an old saved draft days later.
 */

export const MOBILE_ACTIVE_SESSION_MARKER_KEY = 'sprayland_mobile_active_session_v1';
export const RELOAD_RECOVERY_MAX_AGE_MS = 15 * 60 * 1000;
const MAX_STORED_PREVIEW_URL_LEN = 60_000;

function finiteNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function sanitizePreviewUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s) || s.startsWith('/')) {
    return s.slice(0, 2048);
  }
  if (/^data:image\//i.test(s) && s.length <= MAX_STORED_PREVIEW_URL_LEN) {
    return s;
  }
  return null;
}

/**
 * Produces a compact, deterministic localStorage-safe snapshot of a placed 3D catalog item.
 */
export function sanitizePlacedCatalogItemForStorage(item) {
  if (!item || typeof item !== 'object') return null;
  const id = String(item.id || '').trim();
  const modelUrl = String(item.modelUrl || item.downloadUrl || '').trim();
  if (!id || !modelUrl) return null;

  const pos = item.pos && typeof item.pos === 'object' ? item.pos : {};
  const baseSize = item.baseSize && typeof item.baseSize === 'object' ? item.baseSize : {};
  return {
    id: id.slice(0, 160),
    rawId: item.rawId != null ? String(item.rawId).slice(0, 160) : undefined,
    source: item.source != null ? String(item.source).slice(0, 64) : undefined,
    sourceName: item.sourceName != null ? String(item.sourceName).slice(0, 80) : undefined,
    title: String(item.title || '3D Model').trim().slice(0, 140),
    modelFormat: String(item.modelFormat || 'glb').trim().toLowerCase().slice(0, 16) || 'glb',
    modelUrl: modelUrl.slice(0, 2048),
    previewImageUrl: sanitizePreviewUrl(item.previewImageUrl),
    scale: Number(clamp(finiteNum(item.scale, 1), 0.05, 25).toFixed(3)),
    rotXDeg: Number(clamp(finiteNum(item.rotXDeg, 0), -180, 180).toFixed(1)),
    rotYDeg: Number((finiteNum(item.rotYDeg, 0) % 360).toFixed(1)),
    rotZDeg: Number(clamp(finiteNum(item.rotZDeg, 0), -180, 180).toFixed(1)),
    pos: {
      x: Number(clamp(finiteNum(pos.x, 0), -50, 50).toFixed(3)),
      y: Number(clamp(finiteNum(pos.y, 0), -20, 50).toFixed(3)),
      z: Number(clamp(finiteNum(pos.z, -1.5), -50, 50).toFixed(3))
    },
    baseSize: {
      width: Number(clamp(finiteNum(baseSize.width, 1), 0.02, 50).toFixed(4)),
      height: Number(clamp(finiteNum(baseSize.height, 1), 0.02, 50).toFixed(4)),
      depth: Number(clamp(finiteNum(baseSize.depth, 1), 0.02, 50).toFixed(4))
    }
  };
}

/**
 * Restores a validated placed 3D catalog item from a persisted local draft snapshot.
 */
export function restorePlacedCatalogItemFromDraft(draft) {
  if (!draft || typeof draft !== 'object' || !draft.placedCatalogItem) return null;
  return sanitizePlacedCatalogItemForStorage(draft.placedCatalogItem);
}

/**
 * Sanitizes an active 3D transform (`artTransform`) for local draft storage.
 * Returns `null` when the transform is effectively identity so idle drafts stay tiny.
 */
export function sanitizeArtTransformForStorage(tr) {
  if (!tr || typeof tr !== 'object') return null;
  const scale = Number(clamp(finiteNum(tr.scale, 1), 0.1, 20).toFixed(3));
  const rotXDeg = Number(clamp(finiteNum(tr.rotXDeg, 0), -180, 180).toFixed(1));
  const rotYDeg = Number((finiteNum(tr.rotYDeg, 0) % 360).toFixed(1));
  const rotZDeg = Number(clamp(finiteNum(tr.rotZDeg, 0), -180, 180).toFixed(1));
  const offsetX = Number(clamp(finiteNum(tr.offsetX, 0), -30, 30).toFixed(3));
  const offsetY = Number(clamp(finiteNum(tr.offsetY, 0), -15, 30).toFixed(3));
  const offsetZ = Number(clamp(finiteNum(tr.offsetZ, 0), -30, 30).toFixed(3));
  const isIdentity =
    Math.abs(scale - 1) < 0.002 &&
    Math.abs(rotXDeg) < 0.05 &&
    Math.abs(rotYDeg) < 0.05 &&
    Math.abs(rotZDeg) < 0.05 &&
    Math.abs(offsetX) < 0.002 &&
    Math.abs(offsetY) < 0.002 &&
    Math.abs(offsetZ) < 0.002;
  if (isIdentity) return null;
  return { scale, rotXDeg, rotYDeg, rotZDeg, offsetX, offsetY, offsetZ };
}

/**
 * Restores a non-default `artTransform` from a persisted local draft snapshot.
 */
export function restoreArtTransformFromDraft(draft) {
  if (!draft || typeof draft !== 'object' || !draft.artTransform) return null;
  return sanitizeArtTransformForStorage(draft.artTransform);
}

/**
 * Records a lightweight sessionStorage heartbeat while a mobile user has active unsaved art
 * or has Publish open, so an unexpected tab refresh / iOS WebKit Jetsam reload can be detected
 * cleanly on the next boot.
 */
export function writeMobileActiveSessionMarker(
  { mode = 'draw', hasVoxels = false, hasPlacedModel = false, ts = Date.now() } = {},
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null
) {
  if (!storage) return false;
  try {
    if (!hasVoxels && !hasPlacedModel) {
      storage.removeItem(MOBILE_ACTIVE_SESSION_MARKER_KEY);
      return true;
    }
    storage.setItem(
      MOBILE_ACTIVE_SESSION_MARKER_KEY,
      JSON.stringify({
        mode: String(mode || 'draw').slice(0, 24),
        hasVoxels: Boolean(hasVoxels),
        hasPlacedModel: Boolean(hasPlacedModel),
        ts: Number(ts) || Date.now()
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function readMobileActiveSessionMarker(
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null
) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(MOBILE_ACTIVE_SESSION_MARKER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function getBrowserNavigationType(
  perf = typeof performance !== 'undefined' ? performance : null
) {
  try {
    const entries = perf?.getEntriesByType?.('navigation');
    if (Array.isArray(entries) && entries[0]?.type) {
      return String(entries[0].type);
    }
  } catch {
    // ignore unsupported PerformanceNavigationTiming
  }
  return 'navigate';
}

/**
 * Determines whether the current boot recovered an active mobile art session after an
 * unexpected page refresh (e.g. iOS Safari WebContent Jetsam reload) and summarizes what
 * was restored for both user feedback and Admin stability telemetry.
 */
export function detectUnexpectedMobileReloadRecovery({
  initialDraft = null,
  sessionMarker = null,
  navigationType = 'navigate',
  nowMs = Date.now()
} = {}) {
  const voxelsCount = Array.isArray(initialDraft?.voxels) ? initialDraft.voxels.length : 0;
  const restoredModel = restorePlacedCatalogItemFromDraft(initialDraft);
  const restoredTransform = restoreArtTransformFromDraft(initialDraft);
  const hasVoxels = voxelsCount > 0;
  const hasPlacedModel = Boolean(restoredModel);

  if (!hasVoxels && !hasPlacedModel) {
    return { recovered: false };
  }

  const markerTs = Number(sessionMarker?.ts || 0);
  const markerAgeMs = markerTs > 0 ? Math.max(0, nowMs - markerTs) : Number.POSITIVE_INFINITY;
  const recentMarker = markerAgeMs <= RELOAD_RECOVERY_MAX_AGE_MS;

  const draftUpdatedTs = initialDraft?.updatedAt ? Date.parse(initialDraft.updatedAt) : 0;
  const draftRecent =
    Number.isFinite(draftUpdatedTs) &&
    draftUpdatedTs > 0 &&
    nowMs - draftUpdatedTs <= RELOAD_RECOVERY_MAX_AGE_MS;

  const isReloadNav = navigationType === 'reload';
  if (!recentMarker && !(isReloadNav && draftRecent)) {
    return { recovered: false };
  }

  const restoredKind =
    hasVoxels && hasPlacedModel ? 'both' : hasPlacedModel ? 'catalog_model' : 'voxels';
  const hadPublishOpen = Boolean(sessionMarker?.mode === 'publish');

  let message = '';
  if (restoredKind === 'both') {
    message = `Restored "${restoredModel.title}" and ${voxelsCount} blocks after page refresh.`;
  } else if (restoredKind === 'catalog_model') {
    message = `Restored your placed 3D model "${restoredModel.title}" after page refresh.`;
  } else {
    message = `Restored your ${voxelsCount}-block drawing after page refresh.`;
  }

  return {
    recovered: true,
    restoredKind,
    voxelCount: voxelsCount,
    hadPlacedModel: hasPlacedModel,
    placedModelTitle: restoredModel?.title || '',
    hadTransform: Boolean(restoredTransform),
    hadPublishOpen,
    navType: String(navigationType || 'navigate'),
    message
  };
}
