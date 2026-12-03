// @ts-check
/**
 * Canonical browser URL slug & document.title synchronization for SPRAY.LAND.
 *
 * Keeps the browser address bar aligned with whatever Land, 3D Sculpture,
 * Profile, or Archive view the user currently has selected — so reloading the
 * page or copying the URL always targets the active selection instead of the
 * first link opened in the session.
 */

import { resolveLandDisplayName, slugifyLandTitle } from '../../../shared/landVolume.mjs';

export const DEFAULT_APP_TITLE = 'SPRAY.LAND — Make 3D Art in the Real World';

const SELECTION_QUERY_KEYS = [
  'parcel',
  'slug',
  'focus',
  'sculpture',
  'u',
  'profile',
  'archive',
  'directions',
  'nav',
  'lat',
  'lng',
  'w',
  'd',
  'h',
  'rot',
  'name'
];

const SHARE_OR_SLUG_PATH_RE = /\/(?:share\/(?:land|sculpture)\/[^/?#]+|p\/[a-z0-9-]+)\/?$/i;

/**
 * Normalizes legacy share/slug entry pathnames (`/share/land/...`, `/share/sculpture/...`, `/p/...`)
 * back to `/` while preserving subpath deployments (e.g. `/graffiland/`).
 *
 * @param {string} [pathname='/']
 * @returns {string}
 */
export function normalizeBaseAppPathname(pathname = '/') {
  const raw = String(pathname || '/').trim() || '/';
  if (SHARE_OR_SLUG_PATH_RE.test(raw)) {
    const stripped = raw.replace(SHARE_OR_SLUG_PATH_RE, '/');
    return stripped || '/';
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}

/**
 * Resolves a human-readable Land label (empty when unnamed).
 *
 * @param {Record<string, any> | null | undefined} parcel
 * @param {string} [fallbackName='']
 * @returns {string}
 */
export function resolveLandLabelForTitle(parcel, fallbackName = '') {
  const candidate = resolveLandDisplayName(parcel || (fallbackName ? { customName: fallbackName } : null), {
    defaultName: ''
  });
  const trimmed = String(candidate || '').trim();
  if (!trimmed) return '';
  if (/^(?:land|unnamed land|unclaimed land|claimed land|your land|new land)$/i.test(trimmed)) {
    return '';
  }
  return trimmed;
}

/**
 * Resolves a clean URL slug for a Land (or empty string if unnamed).
 *
 * @param {Record<string, any> | null | undefined} parcel
 * @param {string} [fallbackName='']
 * @returns {string}
 */
export function resolveLandSlugForUrl(parcel, fallbackName = '') {
  const label = resolveLandLabelForTitle(parcel, fallbackName);
  return label ? slugifyLandTitle(label) : '';
}

/**
 * Builds the canonical relative URL (`pathname + ?search`) and tab title for
 * the active in-app selection.
 *
 * When `kind === 'hold'`, returns `{ url: null, title: '' }` so callers leave
 * the browser URL untouched while an initial deep link is loading.
 *
 * @param {{
 *   kind: 'hold' | 'root' | 'land' | 'sculpture' | 'profile' | 'archive',
 *   parcelId?: string,
 *   parcel?: Record<string, any> | null,
 *   landName?: string,
 *   sculpture?: Record<string, any> | null,
 *   profileHandle?: string,
 *   archiveId?: string,
 *   focus?: boolean,
 *   directions?: boolean,
 *   currentSearch?: string,
 *   currentPathname?: string
 * }} options
 * @returns {{ url: string | null, title: string }}
 */
export function buildSelectionUrlAndTitle({
  kind = 'root',
  parcelId = '',
  parcel = null,
  landName = '',
  sculpture = null,
  profileHandle = '',
  archiveId = '',
  focus = false,
  directions = false,
  currentSearch = '',
  currentPathname = '/'
} = {}) {
  if (kind === 'hold') {
    return { url: null, title: '' };
  }

  const basePath = normalizeBaseAppPathname(currentPathname);
  const params = new URLSearchParams(String(currentSearch || ''));
  for (const key of SELECTION_QUERY_KEYS) {
    params.delete(key);
  }

  let title = DEFAULT_APP_TITLE;

  if (kind === 'sculpture' && sculpture?.id) {
    const scId = String(sculpture.id).trim();
    const scParcelId = String(parcelId || sculpture.parcelId || parcel?.parcelId || '')
      .trim()
      .toUpperCase();
    const fallbackLandName =
      landName || sculpture.landDisplayName || sculpture.parcelName || parcel?.customName || '';
    const landLabel = resolveLandLabelForTitle(parcel, fallbackLandName);
    const landSlug = resolveLandSlugForUrl(parcel, fallbackLandName);
    const scTitle = String(sculpture.title || '').trim();

    params.set('sculpture', scId);
    if (scParcelId) params.set('parcel', scParcelId);
    if (landSlug) params.set('slug', landSlug);

    if (scTitle && landLabel) {
      title = `${scTitle} · ${landLabel} · SPRAY.LAND`;
    } else if (scTitle) {
      title = `${scTitle} · SPRAY.LAND`;
    } else if (landLabel) {
      title = `${landLabel} · SPRAY.LAND`;
    }
  } else if (kind === 'land') {
    const cleanParcelId = String(parcelId || parcel?.parcelId || '')
      .trim()
      .toUpperCase();
    const landLabel = resolveLandLabelForTitle(parcel, landName);
    const landSlug = resolveLandSlugForUrl(parcel, landName);

    if (cleanParcelId) params.set('parcel', cleanParcelId);
    if (landSlug) params.set('slug', landSlug);
    if (focus && (cleanParcelId || landSlug)) params.set('focus', '1');
    if (directions && (cleanParcelId || landSlug)) params.set('directions', '1');

    if (landLabel) {
      title = `${landLabel} · SPRAY.LAND`;
    } else if (cleanParcelId) {
      title = `${cleanParcelId} · SPRAY.LAND`;
    }
  } else if (kind === 'profile' && String(profileHandle || '').trim()) {
    const cleanHandle = String(profileHandle).trim().replace(/^@+/, '');
    if (cleanHandle) {
      params.set('u', cleanHandle);
      title = `@${cleanHandle} · SPRAY.LAND`;
    }
  } else if (kind === 'archive') {
    const cleanArchive = String(archiveId || '').trim();
    params.set('archive', cleanArchive || '1');
    title = 'Land Archive · SPRAY.LAND';
  }

  const qs = params.toString();
  return {
    url: qs ? `${basePath}?${qs}` : basePath,
    title
  };
}

function findParcelById(parcelId, ...collections) {
  const target = String(parcelId || '').trim().toUpperCase();
  if (!target) return null;
  for (const list of collections) {
    if (!Array.isArray(list)) continue;
    for (const p of list) {
      if (p && String(p.parcelId || '').trim().toUpperCase() === target) {
        return p;
      }
    }
  }
  return null;
}

/**
 * Computes the canonical URL & tab title for the current DesktopHub selection.
 */
export function resolveDesktopUrlState({
  selected = null,
  visitedParcel = null,
  selectedLandParcelId = '',
  parcels = [],
  myLandsParcels = [],
  profileHandle = '',
  archiveOpen = false,
  archiveInitialId = '',
  deepSculptureLoading = false,
  focusLandLoading = false,
  currentSearch = '',
  currentPathname = '/'
} = {}) {
  if (visitedParcel?.loading || deepSculptureLoading || focusLandLoading) {
    return buildSelectionUrlAndTitle({ kind: 'hold', currentSearch, currentPathname });
  }

  if (selected?.id) {
    const parcelObj =
      findParcelById(selected.parcelId, parcels, myLandsParcels) ||
      (visitedParcel?.parcel?.parcelId === selected.parcelId ? visitedParcel.parcel : null);
    return buildSelectionUrlAndTitle({
      kind: 'sculpture',
      sculpture: selected,
      parcel: parcelObj,
      parcelId: selected.parcelId || parcelObj?.parcelId || '',
      landName: selected.landDisplayName || selected.parcelName || '',
      currentSearch,
      currentPathname
    });
  }

  if (profileHandle) {
    return buildSelectionUrlAndTitle({
      kind: 'profile',
      profileHandle,
      currentSearch,
      currentPathname
    });
  }

  if (archiveOpen) {
    return buildSelectionUrlAndTitle({
      kind: 'archive',
      archiveId: archiveInitialId,
      currentSearch,
      currentPathname
    });
  }

  if (visitedParcel?.parcel?.parcelId) {
    const liveParcel =
      findParcelById(visitedParcel.parcel.parcelId, parcels, myLandsParcels) || visitedParcel.parcel;
    const mergedParcel =
      liveParcel && liveParcel !== visitedParcel.parcel
        ? { ...visitedParcel.parcel, customName: liveParcel.customName || visitedParcel.parcel.customName }
        : visitedParcel.parcel;
    return buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: mergedParcel,
      parcelId: visitedParcel.parcel.parcelId,
      focus: false,
      currentSearch,
      currentPathname
    });
  }

  if (selectedLandParcelId) {
    const parcelObj = findParcelById(selectedLandParcelId, parcels, myLandsParcels);
    return buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: parcelObj,
      parcelId: selectedLandParcelId,
      focus: true,
      currentSearch,
      currentPathname
    });
  }

  return buildSelectionUrlAndTitle({
    kind: 'root',
    currentSearch,
    currentPathname
  });
}

/**
 * Computes the canonical URL & tab title for the current MobileStudio selection.
 */
export function resolveMobileUrlState({
  mapSelectedSculpture = null,
  deepSculptureLoading = false,
  parcelVisit = null,
  isInteractingWithLand = false,
  activeArLand = null,
  arSelectedLandId = '',
  mapParcels = [],
  nearbyParcels = [],
  myLandsParcels = [],
  profileHandle = '',
  archiveOpen = false,
  archiveInitialId = '',
  currentSearch = '',
  currentPathname = '/'
} = {}) {
  if (deepSculptureLoading || parcelVisit?.loading) {
    return buildSelectionUrlAndTitle({ kind: 'hold', currentSearch, currentPathname });
  }

  if (mapSelectedSculpture?.id) {
    const parcelObj =
      findParcelById(mapSelectedSculpture.parcelId, mapParcels, nearbyParcels, myLandsParcels) ||
      (parcelVisit?.parcel?.parcelId === mapSelectedSculpture.parcelId ? parcelVisit.parcel : null);
    return buildSelectionUrlAndTitle({
      kind: 'sculpture',
      sculpture: mapSelectedSculpture,
      parcel: parcelObj,
      parcelId: mapSelectedSculpture.parcelId || parcelObj?.parcelId || '',
      landName: mapSelectedSculpture.landDisplayName || mapSelectedSculpture.parcelName || '',
      currentSearch,
      currentPathname
    });
  }

  if (profileHandle) {
    return buildSelectionUrlAndTitle({
      kind: 'profile',
      profileHandle,
      currentSearch,
      currentPathname
    });
  }

  if (archiveOpen) {
    return buildSelectionUrlAndTitle({
      kind: 'archive',
      archiveId: archiveInitialId,
      currentSearch,
      currentPathname
    });
  }

  if (parcelVisit?.parcel?.parcelId) {
    const liveParcel =
      findParcelById(parcelVisit.parcel.parcelId, mapParcels, nearbyParcels, myLandsParcels) ||
      parcelVisit.parcel;
    const mergedParcel =
      liveParcel && liveParcel !== parcelVisit.parcel
        ? { ...parcelVisit.parcel, customName: liveParcel.customName || parcelVisit.parcel.customName }
        : parcelVisit.parcel;
    return buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: mergedParcel,
      parcelId: parcelVisit.parcel.parcelId,
      directions: Boolean(parcelVisit.directionsMode),
      focus: false,
      currentSearch,
      currentPathname
    });
  }

  if (isInteractingWithLand) {
    const pid = activeArLand?.parcelId || arSelectedLandId || '';
    if (pid) {
      const parcelObj =
        activeArLand || findParcelById(pid, mapParcels, nearbyParcels, myLandsParcels);
      return buildSelectionUrlAndTitle({
        kind: 'land',
        parcel: parcelObj,
        parcelId: pid,
        focus: false,
        currentSearch,
        currentPathname
      });
    }
  }

  return buildSelectionUrlAndTitle({
    kind: 'root',
    currentSearch,
    currentPathname
  });
}
