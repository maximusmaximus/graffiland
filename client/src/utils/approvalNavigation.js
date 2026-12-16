import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';

/**
 * Parses a single latitude or longitude candidate without coercing null/empty strings to 0.
 * @param {any} value
 * @returns {number | null}
 */
export function parseGeoNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Returns true when (lat, lng) represents a real geographic coordinate rather than
 * missing/empty values or the (0, 0) Null Island fallback sentinel.
 * @param {any} lat
 * @param {any} lng
 * @returns {boolean}
 */
export function isRealGeoCoord(lat, lng) {
  const nLat = parseGeoNumber(lat);
  const nLng = parseGeoNumber(lng);
  if (nLat === null || nLng === null) return false;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return false;
  if (Math.abs(nLat) < 1e-6 && Math.abs(nLng) < 1e-6) return false;
  return true;
}

/**
 * Cleans an approval/model title from a signature request or API response.
 * @param {string} raw
 * @returns {string}
 */
export function cleanApprovedModelTitle(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return 'Model';
  return (
    s
      .replace(/^✍️\s*Approval needed:\s*/i, '')
      .replace(/^(Place|Update|Publish)\s+"/i, '')
      .replace(/"$/, '')
      .trim() || 'Model'
  );
}

/**
 * Extracts normalized land, sculpture, and user-facing confirmation messaging from
 * any model/land approval response across Desktop, Mobile, Preview Modal, and Notifications.
 *
 * @param {{
 *   signRes?: any,
 *   reqItem?: any,
 *   parcelId?: string,
 *   title?: string,
 *   landTitle?: string,
 *   sculptureId?: string,
 *   parcels?: Array<any>,
 *   myParcels?: Array<any>,
 *   getLiveLandName?: ((parcelOrId: any, fallback?: string) => string) | null
 * }} params
 */
export function extractApprovalLandOutcome({
  signRes = null,
  reqItem = null,
  parcelId = '',
  title = '',
  landTitle = '',
  sculptureId = '',
  parcels = [],
  myParcels = [],
  getLiveLandName = null
} = {}) {
  const approvedSculpture = signRes?.result?.sculpture || null;
  const resultParcel = signRes?.result?.parcel || null;
  const reqObj = signRes?.request || reqItem || null;

  const targetParcelId = String(
    approvedSculpture?.parcelId ||
      resultParcel?.parcelId ||
      reqObj?.parcelId ||
      parcelId ||
      ''
  ).trim();
  const targetPidUpper = targetParcelId.toUpperCase();

  const matchedLocalParcel = targetPidUpper
    ? (parcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === targetPidUpper) ||
      (myParcels || []).find((p) => String(p?.parcelId || '').toUpperCase() === targetPidUpper) ||
      null
    : null;

  const resolvedParcel = resultParcel
    ? { ...(matchedLocalParcel || {}), ...resultParcel }
    : matchedLocalParcel || (targetParcelId ? { parcelId: targetParcelId } : null);

  const rawLandFallback = String(
    landTitle ||
      resultParcel?.customName ||
      resultParcel?.displayName ||
      reqObj?.landDisplayName ||
      reqObj?.parcelName ||
      matchedLocalParcel?.customName ||
      matchedLocalParcel?.displayName ||
      'your land'
  ).trim();

  const resolvedLandTitle =
    typeof getLiveLandName === 'function'
      ? getLiveLandName(resolvedParcel || targetParcelId, rawLandFallback || 'your land')
      : resolveLandDisplayName(resolvedParcel || { customName: rawLandFallback }, {
          defaultName: rawLandFallback || 'your land'
        });

  const rawModelTitle =
    approvedSculpture?.title ||
    reqObj?.payload?.title ||
    title ||
    reqObj?.summaryTitle ||
    'Model';
  const modelTitle = cleanApprovedModelTitle(rawModelTitle);
  const quotedModel = modelTitle.includes('"') ? modelTitle : `"${modelTitle}"`;
  const fitSuffix = signRes?.autoFittedScale
    ? ` (auto-fitted to ${signRes.autoFittedScale}×)`
    : '';
  const resolvedSculptureId = String(
    approvedSculpture?.id || sculptureId || reqObj?.sculptureId || ''
  ).trim();

  const message = `Approved ${quotedModel}${fitSuffix} — now live on "${resolvedLandTitle}".`;

  return {
    parcelId: targetParcelId,
    parcel: resolvedParcel,
    sculpture: approvedSculpture,
    sculptureId: resolvedSculptureId,
    modelTitle,
    landTitle: resolvedLandTitle,
    fitSuffix,
    toastTitle: 'Model Approved & Live',
    toastMessage: message,
    notice: targetParcelId
      ? {
          id: `approved:${reqObj?.id || resolvedSculptureId || targetParcelId}:${Date.now()}`,
          parcelId: targetParcelId,
          title: modelTitle,
          landTitle: resolvedLandTitle,
          sculptureId: resolvedSculptureId,
          fitSuffix,
          message,
          ts: Date.now()
        }
      : null
  };
}

/**
 * Optimistically merges an approved sculpture into a land's sculpture list without duplicates.
 * @param {Array<any>} existingList
 * @param {any} approvedSculpture
 * @returns {Array<any>}
 */
export function mergeApprovedSculptureIntoList(existingList = [], approvedSculpture = null) {
  const base = Array.isArray(existingList) ? existingList : [];
  if (!approvedSculpture?.id) return base;
  const idx = base.findIndex((item) => item?.id === approvedSculpture.id);
  if (idx >= 0) {
    const next = [...base];
    next[idx] = { ...next[idx], ...approvedSculpture };
    return next;
  }
  return [approvedSculpture, ...base];
}

/**
 * Determines whether the desktop user is currently inside a full-screen view
 * (e.g., expanded Land showcase, expanded Manage Land, expanded Notifications,
 * expanded Sculpture/Profile/Sidebar window, or minimized-sidebar full-screen map).
 *
 * @param {{
 *   desktopWinState?: any,
 *   openWindows?: Array<{ id: string, defaultExpanded?: boolean, blocksMap?: boolean }>,
 *   isWindowMinimizedFn?: (state: any, id: string) => boolean,
 *   isWindowExpandedFn?: (state: any, id: string, defaultExpanded?: boolean) => boolean,
 *   sidebarMinimized?: boolean
 * }} params
 * @returns {boolean}
 */
export function isDesktopInFullscreenView({
  desktopWinState = null,
  openWindows = [],
  isWindowMinimizedFn = null,
  isWindowExpandedFn = null,
  sidebarMinimized = false
} = {}) {
  const isMin = (id) =>
    typeof isWindowMinimizedFn === 'function' ? Boolean(isWindowMinimizedFn(desktopWinState, id)) : false;
  const isExp = (id, defExp = false) =>
    typeof isWindowExpandedFn === 'function'
      ? Boolean(isWindowExpandedFn(desktopWinState, id, defExp))
      : Boolean(defExp);

  const visibleWindows = (Array.isArray(openWindows) ? openWindows : []).filter(
    (w) => w?.id && !isMin(w.id)
  );
  if (visibleWindows.some((w) => isExp(w.id, Boolean(w.defaultExpanded)))) {
    return true;
  }

  // Full-screen main 3D desktop map when the Browse sidebar is docked/minimized
  // and no non-expanded floating modal is blocking the map.
  if (sidebarMinimized && !visibleWindows.some((w) => w.blocksMap)) {
    return true;
  }
  return false;
}

/**
 * Decides whether approving an item on Desktop should immediately move the full-screen
 * view to the approved Land and focus directly on the approved item on that Land.
 *
 * Rule: Move to that land and focus the approved item when:
 *  - The approval succeeded (`type === 'approved'`) and navigation isn't skipped,
 *  - There is only one thing to approve (not a multi-item batch, and 0 pending approvals remain),
 *  - The desktop user is currently in a full-screen view.
 *
 * @param {{
 *   type?: string,
 *   isBatch?: boolean,
 *   batchCount?: number,
 *   remainingPendingCount?: number | null,
 *   inFullscreenView?: boolean,
 *   skipLandNavigate?: boolean
 * }} params
 * @returns {{ shouldMoveToLandAndItem: boolean, shouldCloseNotifications: boolean }}
 */
export function shouldFocusApprovedItemOnDesktop({
  type = '',
  isBatch = false,
  batchCount = 0,
  remainingPendingCount = null,
  inFullscreenView = false,
  skipLandNavigate = false
} = {}) {
  const isApproved = type === 'approved';
  const remaining =
    remainingPendingCount === null || remainingPendingCount === undefined
      ? null
      : Math.max(0, Number(remainingPendingCount));
  const isSingleApproval =
    isApproved &&
    (!isBatch || Number(batchCount || 0) <= 1) &&
    remaining === 0;
  return {
    shouldMoveToLandAndItem: Boolean(!skipLandNavigate && isSingleApproval && inFullscreenView),
    shouldCloseNotifications: Boolean(isApproved && remaining === 0)
  };
}
