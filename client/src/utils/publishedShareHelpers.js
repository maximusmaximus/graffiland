import { buildParcelShareUrl, resolveLandDisplayName } from '../../../shared/landVolume.mjs';

/**
 * Resolves the canonical share URL and metadata for a newly published artwork's QR codes
 * (both the Barcode QR popup and the Instagram Story QR code).
 *
 * Product rule:
 *  - First model on the Land (`parcelSculptureCount <= 1` or newly minted Land) -> links to the Land view.
 *  - Second (or later) model on the Land -> links to the Model view (`?sculpture=...`).
 *
 * @param {any} mintReceipt
 * @param {{ origin?: string, pathname?: string }} [options]
 */
export function resolvePublishedShareTarget(mintReceipt, { origin, pathname } = {}) {
  const sc = mintReceipt?.sculpture || {};
  const parcelId = String(sc.parcelId || mintReceipt?.parcelId || '').trim().toUpperCase();
  const sculptureId = String(sc.id || '').trim();
  const modelTitle = String(sc.title || mintReceipt?.title || 'Untitled Art').trim() || 'Untitled Art';

  const landName = resolveLandDisplayName(
    {
      customName: sc.parcelName || '',
      displayName: mintReceipt?.landDisplayName || sc.landDisplayName || '',
      firstSculptureTitle: modelTitle
    },
    { fallback: 'Land' }
  );

  const resolvedOrigin =
    origin ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land');
  const resolvedPath =
    pathname ||
    (typeof window !== 'undefined' && window.location?.pathname
      ? window.location.pathname
      : '/');

  const rawCount = Number(mintReceipt?.parcelSculptureCount);
  let isFirstModelOnLand;
  if (Number.isFinite(rawCount) && rawCount > 0) {
    isFirstModelOnLand = rawCount <= 1;
  } else if (mintReceipt?.mintedNewLand === true) {
    isFirstModelOnLand = true;
  } else {
    isFirstModelOnLand = !mintReceipt?.addedToExistingLand;
  }

  const landShareUrl = parcelId
    ? buildParcelShareUrl({
        origin: resolvedOrigin,
        pathname: resolvedPath,
        parcelId,
        customName: landName,
        compact: true
      })
    : '';

  let modelShareUrl = '';
  if (sculptureId) {
    const cleanOrigin = String(resolvedOrigin || 'https://spray.land').replace(/\/$/, '');
    const cleanPath = String(resolvedPath || '/').startsWith('/') ? resolvedPath : `/${resolvedPath}`;
    try {
      const u = new URL(`${cleanOrigin}${cleanPath}`);
      u.search = '';
      u.hash = '';
      u.searchParams.set('sculpture', sculptureId);
      modelShareUrl = u.toString();
    } catch {
      modelShareUrl = `${cleanOrigin}/?sculpture=${encodeURIComponent(sculptureId)}`;
    }
  }

  const shareTargetType = isFirstModelOnLand && landShareUrl ? 'land' : 'model';
  const shareUrl =
    shareTargetType === 'land'
      ? landShareUrl
      : modelShareUrl || landShareUrl || resolvedOrigin;

  return {
    isFirstModelOnLand,
    shareTargetType,
    shareUrl,
    landShareUrl,
    modelShareUrl,
    parcelId,
    sculptureId,
    landName,
    modelTitle
  };
}

/**
 * Builds the Land + sculptures payload used to render the Land with the user's freshly
 * published 3D model inside the Instagram Story preview card.
 *
 * @param {{ mintReceipt?: any, activeTargetLand?: any, previewSourceVoxels?: any[], placedCatalogItem?: any }} [options]
 */
export function buildPublishedStoryLandPayload({
  mintReceipt = null,
  activeTargetLand = null,
  previewSourceVoxels = [],
  placedCatalogItem = null
} = {}) {
  const sc = mintReceipt?.sculpture || null;
  const target = resolvePublishedShareTarget(mintReceipt);

  const hydratedSculpture = sc
    ? {
        ...sc,
        title: sc.title || target.modelTitle,
        voxels:
          Array.isArray(sc.voxels) && sc.voxels.length > 0
            ? sc.voxels
            : Array.isArray(previewSourceVoxels)
            ? previewSourceVoxels
            : [],
        customModel:
          sc.customModel ||
          (placedCatalogItem
            ? {
                format: placedCatalogItem.modelFormat || 'glb',
                downloadUrl: placedCatalogItem.modelUrl || placedCatalogItem.downloadUrl || '',
                scale: Number(placedCatalogItem.scale || 1)
              }
            : null)
      }
    : null;

  const baseVolume = activeTargetLand?.volume || {
    widthMeters: 12,
    depthMeters: 12,
    heightMeters: 8
  };

  const existingSculptures = Array.isArray(activeTargetLand?.sculptures)
    ? activeTargetLand.sculptures.filter((item) => item && !item.hidden)
    : [];

  const mergedSculptures = hydratedSculpture
    ? [
        hydratedSculpture,
        ...existingSculptures.filter((item) => item.id !== hydratedSculpture.id)
      ]
    : existingSculptures;

  const land = {
    ...(activeTargetLand || {}),
    parcelId: target.parcelId || activeTargetLand?.parcelId || 'LAND',
    customName: target.landName,
    displayName: target.landName,
    volume: baseVolume,
    hadHumanInteraction: true,
    stewardStatus: activeTargetLand?.stewardStatus || 'permanent',
    sculptures: mergedSculptures
  };

  return {
    land,
    sculptures: mergedSculptures
  };
}
