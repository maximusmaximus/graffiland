import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { resolveApiUrl } from './api.js';

const SAFE_THUMB_RE = /^(https?:\/\/|\/|data:image\/(?!svg))/i;

export const LAND_WORKSPACE_FILTERS = Object.freeze([
  'all',
  'pending',
  'has_art',
  'empty',
  'frozen'
]);

export const LAND_WORKSPACE_SORTS = Object.freeze([
  'name_asc',
  'art_desc',
  'pending_desc',
  'recent_desc'
]);

export const LAND_DETAIL_TABS = Object.freeze([
  'overview',
  'items',
  'people',
  'more'
]);

export function createDefaultOpenExtras() {
  return {
    sharePreview: false,
    security: false,
    primitives: false,
    dao: false,
    deed: false,
    erase: false
  };
}

export function normalizeParcelKey(id = '') {
  return String(id || '').trim().toUpperCase();
}

export function getParcelPendingCount(parcel, pendingCountByParcelKey = null) {
  if (!pendingCountByParcelKey || typeof pendingCountByParcelKey.get !== 'function') return 0;
  const key = normalizeParcelKey(parcel?.parcelId);
  if (!key) return 0;
  return Math.max(0, Number(pendingCountByParcelKey.get(key) || 0));
}

export function getParcelArtCount(parcel) {
  const declared = Number(parcel?.sculptureCount || 0);
  const loaded = Array.isArray(parcel?.sculptures) ? parcel.sculptures.length : 0;
  return Math.max(Number.isFinite(declared) ? declared : 0, loaded);
}

export function isParcelFrozen(parcel) {
  return Boolean(parcel?.frozen || parcel?.settings?.frozen);
}

export function isParcelApprovalRequired(parcel) {
  return Boolean(parcel?.requireApproval || parcel?.settings?.requireApproval);
}

export function getParcelTimestamp(parcel) {
  const raw =
    parcel?.latestAt ||
    parcel?.updatedAt ||
    parcel?.ogPreviewUpdatedAt ||
    parcel?.awakenedAt ||
    parcel?.createdAt ||
    '';
  if (!raw) return 0;
  const parsed = Date.parse(String(raw));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Returns a safe raster thumbnail URL for a land parcel when a real 3D preview
 * or custom card image exists; returns empty string for logo mode or SVG fallbacks.
 */
export function getParcelPreviewThumb(parcel) {
  if (!parcel) return '';
  const mode = String(parcel.ogImageMode || parcel.settings?.ogImageMode || 'auto').toLowerCase();
  if (mode === 'logo') return '';
  const rawCustom = String(
    parcel.ogCustomImageUrl || parcel.settings?.ogCustomImageUrl || ''
  ).trim();
  const rawAuto = String(
    parcel.ogPreviewImageUrl || parcel.settings?.ogPreviewImageUrl || ''
  ).trim();
  const chosen = mode === 'custom' ? rawCustom || rawAuto : rawAuto || rawCustom;
  if (!chosen || !SAFE_THUMB_RE.test(chosen)) return '';
  if (/\.svg(\?|$)/i.test(chosen) || /^data:image\/svg/i.test(chosen)) return '';
  return chosen.startsWith('/') ? resolveApiUrl(chosen) : chosen;
}

export function getLandShortStatus(parcel, pendingCount = 0) {
  if (pendingCount > 0) {
    return {
      key: 'pending',
      label: `${pendingCount} pending`,
      tone: 'gold',
      emoji: '⏳'
    };
  }
  if (isParcelFrozen(parcel)) {
    return {
      key: 'frozen',
      label: 'Frozen',
      tone: 'ice',
      emoji: '❄️'
    };
  }
  if (isParcelApprovalRequired(parcel)) {
    return {
      key: 'approval',
      label: 'Approval',
      tone: 'violet',
      emoji: '🛡️'
    };
  }
  return {
    key: 'open',
    label: 'Open',
    tone: 'teal',
    emoji: '🌐'
  };
}

export function computeLandPortfolioSummary(parcels = [], pendingCountByParcelKey = null) {
  const list = Array.isArray(parcels) ? parcels : [];
  let totalArt = 0;
  let pendingLands = 0;
  let pendingItems = 0;
  let withArt = 0;
  let empty = 0;
  let frozen = 0;
  let approvalRequired = 0;

  for (const parcel of list) {
    const art = getParcelArtCount(parcel);
    totalArt += art;
    if (art > 0) withArt += 1;
    else empty += 1;
    const pending = getParcelPendingCount(parcel, pendingCountByParcelKey);
    if (pending > 0) {
      pendingLands += 1;
      pendingItems += pending;
    }
    if (isParcelFrozen(parcel)) frozen += 1;
    if (isParcelApprovalRequired(parcel)) approvalRequired += 1;
  }

  return {
    total: list.length,
    totalArt,
    pendingLands,
    pendingItems,
    withArt,
    empty,
    frozen,
    approvalRequired
  };
}

function compareByDisplayName(a, b) {
  const nameA = resolveLandDisplayName(a, { defaultName: 'Land' });
  const nameB = resolveLandDisplayName(b, { defaultName: 'Land' });
  const byName = nameA.localeCompare(nameB, undefined, {
    numeric: true,
    sensitivity: 'base'
  });
  if (byName !== 0) return byName;
  return String(a?.parcelId || '').localeCompare(String(b?.parcelId || ''));
}

export function filterAndSortManagedLands(
  parcels = [],
  { query = '', filter = 'all', sort = 'name_asc', pendingCountByParcelKey = null } = {}
) {
  const list = Array.isArray(parcels) ? parcels : [];
  const q = String(query || '').trim().toLowerCase();
  const safeFilter = LAND_WORKSPACE_FILTERS.includes(filter) ? filter : 'all';
  const safeSort = LAND_WORKSPACE_SORTS.includes(sort) ? sort : 'name_asc';

  const filtered = list.filter((parcel) => {
    const art = getParcelArtCount(parcel);
    const pending = getParcelPendingCount(parcel, pendingCountByParcelKey);
    if (safeFilter === 'pending' && pending <= 0) return false;
    if (safeFilter === 'has_art' && art <= 0) return false;
    if (safeFilter === 'empty' && art > 0) return false;
    if (safeFilter === 'frozen' && !isParcelFrozen(parcel)) return false;

    if (!q) return true;
    const displayName = resolveLandDisplayName(parcel, { defaultName: 'Land' }).toLowerCase();
    const customName = String(parcel?.customName || '').toLowerCase();
    const parcelId = String(parcel?.parcelId || '').toLowerCase();
    const slug = String(parcel?.slug || '').toLowerCase();
    const desc = String(parcel?.description || parcel?.curationNote || '').toLowerCase();
    return (
      displayName.includes(q) ||
      customName.includes(q) ||
      parcelId.includes(q) ||
      slug.includes(q) ||
      desc.includes(q)
    );
  });

  return filtered.sort((a, b) => {
    if (safeSort === 'art_desc') {
      const diff = getParcelArtCount(b) - getParcelArtCount(a);
      if (diff !== 0) return diff;
    } else if (safeSort === 'pending_desc') {
      const diff =
        getParcelPendingCount(b, pendingCountByParcelKey) -
        getParcelPendingCount(a, pendingCountByParcelKey);
      if (diff !== 0) return diff;
    } else if (safeSort === 'recent_desc') {
      const diff = getParcelTimestamp(b) - getParcelTimestamp(a);
      if (diff !== 0) return diff;
    }
    return compareByDisplayName(a, b);
  });
}
