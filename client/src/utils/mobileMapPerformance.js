import { haversineMeters } from '../../../shared/chatPolicy.mjs';

export const MOBILE_3D_MAP_MAX_PIXEL_RATIO = 1.5;
export const DESKTOP_3D_MAP_MAX_PIXEL_RATIO = 2;
export const SHOWCASE_3D_MAP_MAX_PIXEL_RATIO = 4;
export const MOBILE_3D_MAP_MAX_MODELS_COMPACT = 5;
export const MOBILE_3D_MAP_MAX_MODELS_FULLSCREEN = 6;
export const MOBILE_3D_MAP_MAX_MODELS_OVERVIEW = 10;
export const MOBILE_3D_MAP_MAX_FOCUSED_LAND_MODELS = 24;
export const MOBILE_3D_MAP_MAX_CONCURRENT_LOADS = 2;
export const DESKTOP_3D_MAP_MAX_CONCURRENT_LOADS = 6;
export const MOBILE_3D_MAP_MAX_ANISOTROPY = 4;
export const DESKTOP_3D_MAP_MAX_ANISOTROPY = 16;
export const SHOWCASE_3D_MAP_MAX_ANISOTROPY = 32;

/**
 * Resolves a MapLibre WebGL pixelRatio:
 * - Direct land showcase previews (`highQuality: true`) use the full native browser DPR
 *   (up to 4x, clamped only on explicit WebGL context-loss fallback) for maximum sharpness.
 * - Multi-land mobile browse maps cap DPR to avoid mobile GPU framebuffer OOM.
 */
export function resolveMapLibrePixelRatio({
  isDesktop = false,
  devicePixelRatio = 1,
  lowPowerFallback = false,
  highQuality = false
} = {}) {
  if (lowPowerFallback) return 1;
  const raw = Number(devicePixelRatio);
  const safeDpr = Number.isFinite(raw) && raw > 0 ? raw : 1;
  const cap = highQuality
    ? SHOWCASE_3D_MAP_MAX_PIXEL_RATIO
    : isDesktop
      ? DESKTOP_3D_MAP_MAX_PIXEL_RATIO
      : MOBILE_3D_MAP_MAX_PIXEL_RATIO;
  return Math.max(1, Math.min(safeDpr, cap));
}

function approxDistSq(a, b) {
  const latA = Number(a?.lat);
  const lngA = Number(a?.lng);
  const latB = Number(b?.lat);
  const lngB = Number(b?.lng);
  if (
    !Number.isFinite(latA) ||
    !Number.isFinite(lngA) ||
    !Number.isFinite(latB) ||
    !Number.isFinite(lngB)
  ) {
    return Number.POSITIVE_INFINITY;
  }
  const dLat = latA - latB;
  const dLng = (lngA - lngB) * Math.cos((latB * Math.PI) / 180);
  return dLat * dLat + dLng * dLng;
}

/**
 * Selects which sculptures should mount full Three.js GLB/voxel meshes inside MapLibre's
 * custom WebGL layer. Desktop mounts all visible sculptures; mobile caps simultaneous heavy
 * Three.js models (prioritizing selected sculpture, focused parcel, then closest sculptures)
 * so expanding to Full Screen with 30+ lands never triggers mobile WebGL OOM context loss.
 * Distant sculptures beyond the mobile cap still render via MapLibre's native GPU extrusions.
 */
export const FOCUSED_PARCEL_KEEP_RADIUS_METERS = 500;

export function selectPrioritizedThreeLayerSculptures(
  sculptures = [],
  {
    isDesktop = false,
    isFullExpanded = false,
    showcaseMode = false,
    overviewZoom = false,
    visibleParcelIds = null,
    prefetchParcelIds = null,
    focusedParcelId = '',
    selectedSculptureId = '',
    focusCoords = null,
    maxMobileModels = null,
    includeAllFocusedParcelModels = false
  } = {}
) {
  const visible = (Array.isArray(sculptures) ? sculptures : []).filter(
    (sc) => sc && sc.id && !sc.hidden
  );
  if (showcaseMode) return visible;

  const hasExplicitVisibleList =
    visibleParcelIds instanceof Set || Array.isArray(visibleParcelIds);
  const visibleSet = hasExplicitVisibleList
    ? new Set(
        Array.from(visibleParcelIds, (id) => String(id || '').trim().toUpperCase()).filter(Boolean)
      )
    : null;
  const prefetchSet =
    prefetchParcelIds instanceof Set || Array.isArray(prefetchParcelIds)
      ? new Set(
          Array.from(prefetchParcelIds, (id) => String(id || '').trim().toUpperCase()).filter(
            Boolean
          )
        )
      : null;
  const hasVisibleFilter = Boolean(visibleSet && visibleSet.size > 0);
  const focusedPid = String(focusedParcelId || '').toUpperCase();
  const selId = String(selectedSculptureId || '');
  const fLat = Number(focusCoords?.lat);
  const fLng = Number(focusCoords?.lng);
  const hasFocusCoords = Number.isFinite(fLat) && Number.isFinite(fLng);

  const isWithinLocalFocus = (sc) => {
    if (!hasFocusCoords) return true;
    const sLat = Number(sc?.lat);
    const sLng = Number(sc?.lng);
    if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) return false;
    return haversineMeters(fLat, fLng, sLat, sLng) <= FOCUSED_PARCEL_KEEP_RADIUS_METERS;
  };

  // When an explicit screen-visibility list is supplied, never load or keep far-away
  // off-screen models in GPU memory — on EITHER desktop or mobile!
  const candidatePool = hasExplicitVisibleList
    ? visible.filter((sc) => {
        if (sc.isPendingPreview) return true;
        if (selId && String(sc.id) === selId) return true;
        const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
        if (!pidUpper) return isWithinLocalFocus(sc);
        if (visibleSet.has(pidUpper)) return true;
        if (focusedPid && pidUpper === focusedPid && isWithinLocalFocus(sc)) return true;
        if (prefetchSet && prefetchSet.has(pidUpper) && isWithinLocalFocus(sc)) return true;
        return false;
      })
    : visible;

  if (isDesktop) return candidatePool;

  const cap =
    Number.isFinite(Number(maxMobileModels)) && Number(maxMobileModels) > 0
      ? Math.floor(Number(maxMobileModels))
      : overviewZoom && hasVisibleFilter
        ? MOBILE_3D_MAP_MAX_MODELS_OVERVIEW
        : isFullExpanded
          ? MOBILE_3D_MAP_MAX_MODELS_FULLSCREEN
          : MOBILE_3D_MAP_MAX_MODELS_COMPACT;

  // At city/district overview zoom on mobile, distribute GPU model slots round-robin across
  // all visible lands in view so every visible city land renders real 3D models without OOM.
  if (overviewZoom && hasVisibleFilter) {
    const inViewByParcel = new Map();
    let selectedInView = null;
    for (let idx = 0; idx < candidatePool.length; idx += 1) {
      const sc = candidatePool[idx];
      const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
      if (!pidUpper || !visibleSet.has(pidUpper)) continue;
      if (selId && String(sc.id) === selId) {
        selectedInView = sc;
        continue;
      }
      const distSq = focusCoords ? approxDistSq(sc, focusCoords) : idx;
      if (!inViewByParcel.has(pidUpper)) {
        inViewByParcel.set(pidUpper, {
          pidUpper,
          isFocused: Boolean(focusedPid && pidUpper === focusedPid),
          minDistSq: distSq,
          items: []
        });
      }
      const bucket = inViewByParcel.get(pidUpper);
      if (distSq < bucket.minDistSq) bucket.minDistSq = distSq;
      bucket.items.push(sc);
    }

    const orderedBuckets = Array.from(inViewByParcel.values()).sort((a, b) => {
      if (a.isFocused !== b.isFocused) return a.isFocused ? -1 : 1;
      return a.minDistSq - b.minDistSq;
    });

    if (selectedInView || orderedBuckets.length > 0) {
      const picked = [];
      if (selectedInView) picked.push(selectedInView);
      let round = 0;
      while (picked.length < cap) {
        let addedAny = false;
        for (const bucket of orderedBuckets) {
          if (picked.length >= cap) break;
          if (round < bucket.items.length) {
            picked.push(bucket.items[round]);
            addedAny = true;
          }
        }
        if (!addedAny) break;
        round += 1;
      }
      return picked;
    }
  }

  if (candidatePool.length <= cap) return candidatePool;

  // When viewing a focused Land up close on mobile (e.g. Nearest Lands / Nearby Objects 3D preview),
  // mount EVERY real 3D model on that focused Land (up to the safety ceiling) instead of capping at 5
  // and dropping the 6th+ model off the active Land.
  if (includeAllFocusedParcelModels && !overviewZoom && focusedPid) {
    const focusedCap = Math.max(cap, MOBILE_3D_MAP_MAX_FOCUSED_LAND_MODELS);
    const selectedItems = [];
    const focusedItems = [];
    const otherItems = [];
    for (let idx = 0; idx < candidatePool.length; idx += 1) {
      const sc = candidatePool[idx];
      const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
      const isSelected = Boolean(selId && String(sc.id) === selId);
      const isFocusedParcel = Boolean(!pidUpper || pidUpper === focusedPid);
      const distSq = focusCoords ? approxDistSq(sc, focusCoords) : idx;
      const entry = { sc, distSq, idx };
      if (isSelected) selectedItems.push(entry);
      else if (isFocusedParcel) focusedItems.push(entry);
      else otherItems.push(entry);
    }
    const byDist = (a, b) => (a.distSq !== b.distSq ? a.distSq - b.distSq : a.idx - b.idx);
    focusedItems.sort(byDist);
    otherItems.sort(byDist);

    const picked = [...selectedItems, ...focusedItems].slice(0, focusedCap).map((r) => r.sc);
    if (picked.length < cap) {
      const remainingSlots = cap - picked.length;
      for (const r of otherItems.slice(0, remainingSlots)) {
        picked.push(r.sc);
      }
    }
    if (picked.length > 0) return picked;
  }

  const ranked = candidatePool.map((sc, idx) => {
    const pidUpper = String(sc.parcelId || '').trim().toUpperCase();
    const isSelected = Boolean(selId && String(sc.id) === selId);
    const isInView = Boolean(hasVisibleFilter && pidUpper && visibleSet.has(pidUpper));
    const isFocusedParcel = Boolean(focusedPid && pidUpper === focusedPid);
    const tier = isSelected ? 0 : isFocusedParcel && (isInView || !hasExplicitVisibleList) ? 1 : isInView ? 2 : 3;
    const distSq = focusCoords ? approxDistSq(sc, focusCoords) : idx;
    return { sc, tier, distSq, idx };
  });

  ranked.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.distSq !== b.distSq) return a.distSq - b.distSq;
    return a.idx - b.idx;
  });

  return ranked.slice(0, cap).map((r) => r.sc);
}
