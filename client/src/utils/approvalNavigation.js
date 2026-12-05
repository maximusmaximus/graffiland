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
