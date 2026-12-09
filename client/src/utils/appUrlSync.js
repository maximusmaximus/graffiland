// @ts-check
/**
 * Canonical browser URL & document.title synchronization for SPRAY.LAND.
 *
 * Keeps the browser address bar aligned with whatever Land, 3D Object/Sculpture,
 * Profile, or Archive view the user currently has targeted — so copying the URL
 * from the address bar or reloading always links directly to the active target.
 */

import { BRAND_APP_TITLE } from '../../../shared/constants.mjs';
import { resolveLandDisplayName, slugifyLandTitle } from '../../../shared/landVolume.mjs';

export const DEFAULT_APP_TITLE = BRAND_APP_TITLE;

const SELECTION_QUERY_KEYS = [
  'parcel',
  'land',
  'p',
  'l',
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

const SHARE_OR_SLUG_PATH_RE = /\/(?:share\/(?:land|sculpture)\/[^/?#]+|(?:p|l|land)\/[^/?#]+)\/?$/i;

/**
 * Normalizes legacy share/slug entry pathnames (`/share/land/...`, `/share/sculpture/...`,
 * `/land/...`, `/p/...`, `/l/...`) back to `/` while preserving subpath deployments.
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
 * Resolves a human-readable Land label (empty when unnamed or generic).
 *
 * @param {Record<string, any> | null | undefined} parcel
 * @param {string} [fallbackName='']
 * @returns {string}
 */
export function resolveLandLabelForTitle(parcel, fallbackName = '') {
  const candidate = resolveLandDisplayName(
    parcel || (fallbackName ? { customName: fallbackName } : null),
    { defaultName: '' }
  );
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
 * the active in-app target.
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
 *   directions?: boolean,
 *   currentSearch?: string,
 *   currentPathname?: string
 * }} [options]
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
  directions = false,
  currentSearch = '',
  currentPathname = '/'
} = {}) {
  if (kind === 'hold') {
    return { url: null, title: '' };
  }

  const basePath = normalizeBaseAppPathname(currentPathname);
  const prevParams = new URLSearchParams(String(currentSearch || ''));
  const params = new URLSearchParams(String(currentSearch || ''));
  for (const key of SELECTION_QUERY_KEYS) {
    params.delete(key);
  }

  let title = DEFAULT_APP_TITLE;

  const isRealSculpture = Boolean(
    kind === 'sculpture' && sculpture?.id && !sculpture?.isPendingPreview
  );

  if (isRealSculpture) {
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
  } else if (kind === 'land' || (kind === 'sculpture' && sculpture?.isPendingPreview)) {
    const cleanParcelId = String(
      parcelId || parcel?.parcelId || sculpture?.parcelId || ''
    )
      .trim()
      .toUpperCase();
    const fallbackLandName =
      landName || sculpture?.landDisplayName || sculpture?.parcelName || '';
    const landLabel = resolveLandLabelForTitle(parcel, fallbackLandName);
    const landSlug = resolveLandSlugForUrl(parcel, fallbackLandName);

    const prevLandToken = String(prevParams.get('land') || '')
      .trim()
      .toUpperCase();
    const preserveLandKey = Boolean(
      cleanParcelId &&
        prevParams.has('land') &&
        !prevParams.has('parcel') &&
        prevLandToken === cleanParcelId
    );

    if (cleanParcelId) {
      params.set(preserveLandKey ? 'land' : 'parcel', cleanParcelId);
    }
    if (landSlug) params.set('slug', landSlug);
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

function findLandNameFromSculptures(parcelId, ...sculptureCollections) {
  const target = String(parcelId || '').trim().toUpperCase();
  if (!target) return '';
  for (const list of sculptureCollections) {
    if (!Array.isArray(list)) continue;
    for (const sc of list) {
      if (sc && String(sc.parcelId || '').trim().toUpperCase() === target) {
        const candidate = String(sc.landDisplayName || sc.parcelName || '').trim();
        if (candidate) return candidate;
      }
    }
  }
  return '';
}

function mergeLiveParcel(parcel, ...collections) {
  if (!parcel?.parcelId) return parcel || null;
  const live = findParcelById(parcel.parcelId, ...collections);
  if (!live || live === parcel) return parcel;
  return {
    ...parcel,
    customName: live.customName || parcel.customName
  };
}

/**
 * Computes the canonical URL & tab title for the current DesktopHub target.
 *
 * @param {{
 *   selected?: Record<string, any> | null,
 *   visitedParcel?: Record<string, any> | null,
 *   plotActiveTarget?: { kind?: string, parcel?: Record<string, any> | null, sculpture?: Record<string, any> | null } | null,
 *   selectedLandParcelId?: string,
 *   parcels?: any[],
 *   myLandsParcels?: any[],
 *   sculptures?: any[],
 *   profileHandle?: string,
 *   archiveOpen?: boolean,
 *   archiveInitialId?: string,
 *   deepSculptureLoading?: boolean,
 *   currentSearch?: string,
 *   currentPathname?: string
 * }} [options]
 */
export function resolveDesktopUrlState({
  selected = null,
  visitedParcel = null,
  plotActiveTarget = null,
  selectedLandParcelId = '',
  parcels = [],
  myLandsParcels = [],
  sculptures = [],
  profileHandle = '',
  archiveOpen = false,
  archiveInitialId = '',
  deepSculptureLoading = false,
  currentSearch = '',
  currentPathname = '/'
} = {}) {
  if (visitedParcel?.loading || deepSculptureLoading) {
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
    const mergedParcel = mergeLiveParcel(visitedParcel.parcel, parcels, myLandsParcels);
    if (
      plotActiveTarget?.kind === 'artwork' &&
      plotActiveTarget.sculpture?.id &&
      !plotActiveTarget.sculpture.isPendingPreview
    ) {
      return buildSelectionUrlAndTitle({
        kind: 'sculpture',
        sculpture: plotActiveTarget.sculpture,
        parcel: mergedParcel,
        parcelId: visitedParcel.parcel.parcelId,
        landName:
          plotActiveTarget.sculpture.landDisplayName ||
          plotActiveTarget.sculpture.parcelName ||
          mergedParcel?.customName ||
          '',
        currentSearch,
        currentPathname
      });
    }
    return buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: mergedParcel,
      parcelId: visitedParcel.parcel.parcelId,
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
      landName: parcelObj ? '' : findLandNameFromSculptures(selectedLandParcelId, sculptures),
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
 * Computes the canonical URL & tab title for the current MobileStudio target.
 *
 * @param {{
 *   mapSelectedSculpture?: Record<string, any> | null,
 *   deepSculptureLoading?: boolean,
 *   parcelVisit?: Record<string, any> | null,
 *   plotActiveTarget?: { kind?: string, parcel?: Record<string, any> | null, sculpture?: Record<string, any> | null } | null,
 *   mapOpen?: boolean,
 *   activeMapLand?: Record<string, any> | null,
 *   mapSelectedParcelId?: string,
 *   arTargetedSculpture?: { sculpture?: Record<string, any> | null } | null,
 *   isInteractingWithLand?: boolean,
 *   activeArLand?: Record<string, any> | null,
 *   arSelectedLandId?: string,
 *   mapParcels?: any[],
 *   nearbyParcels?: any[],
 *   myLandsParcels?: any[],
 *   profileHandle?: string,
 *   archiveOpen?: boolean,
 *   archiveInitialId?: string,
 *   currentSearch?: string,
 *   currentPathname?: string
 * }} [options]
 */
export function resolveMobileUrlState({
  mapSelectedSculpture = null,
  deepSculptureLoading = false,
  parcelVisit = null,
  plotActiveTarget = null,
  mapOpen = false,
  activeMapLand = null,
  mapSelectedParcelId = '',
  arTargetedSculpture = null,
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
    const mergedParcel = mergeLiveParcel(
      parcelVisit.parcel,
      mapParcels,
      nearbyParcels,
      myLandsParcels
    );
    if (
      plotActiveTarget?.kind === 'artwork' &&
      plotActiveTarget.sculpture?.id &&
      !plotActiveTarget.sculpture.isPendingPreview
    ) {
      return buildSelectionUrlAndTitle({
        kind: 'sculpture',
        sculpture: plotActiveTarget.sculpture,
        parcel: mergedParcel,
        parcelId: parcelVisit.parcel.parcelId,
        landName:
          plotActiveTarget.sculpture.landDisplayName ||
          plotActiveTarget.sculpture.parcelName ||
          mergedParcel?.customName ||
          '',
        currentSearch,
        currentPathname
      });
    }
    return buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: mergedParcel,
      parcelId: parcelVisit.parcel.parcelId,
      directions: Boolean(parcelVisit.directionsMode),
      currentSearch,
      currentPathname
    });
  }

  if (mapOpen) {
    const mapPid = activeMapLand?.parcelId || mapSelectedParcelId || '';
    if (mapPid) {
      const parcelObj =
        mergeLiveParcel(activeMapLand, mapParcels, nearbyParcels, myLandsParcels) ||
        findParcelById(mapPid, mapParcels, nearbyParcels, myLandsParcels);
      return buildSelectionUrlAndTitle({
        kind: 'land',
        parcel: parcelObj,
        parcelId: mapPid,
        currentSearch,
        currentPathname
      });
    }
  }

  if (arTargetedSculpture?.sculpture?.id && !arTargetedSculpture.sculpture.isPendingPreview) {
    const sc = arTargetedSculpture.sculpture;
    const parcelObj =
      findParcelById(sc.parcelId, mapParcels, nearbyParcels, myLandsParcels) ||
      (activeArLand?.parcelId === sc.parcelId ? activeArLand : null);
    return buildSelectionUrlAndTitle({
      kind: 'sculpture',
      sculpture: sc,
      parcel: parcelObj,
      parcelId: sc.parcelId || parcelObj?.parcelId || '',
      landName: sc.landDisplayName || sc.parcelName || '',
      currentSearch,
      currentPathname
    });
  }

  if (isInteractingWithLand) {
    const pid = activeArLand?.parcelId || arSelectedLandId || '';
    if (pid) {
      const parcelObj =
        mergeLiveParcel(activeArLand, mapParcels, nearbyParcels, myLandsParcels) ||
        findParcelById(pid, mapParcels, nearbyParcels, myLandsParcels);
      return buildSelectionUrlAndTitle({
        kind: 'land',
        parcel: parcelObj,
        parcelId: pid,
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
