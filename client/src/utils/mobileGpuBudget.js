/**
 * Mobile & iOS WebKit GPU / WebGL memory budgeting helpers.
 *
 * iOS Safari / WebKit enforces a strict per-tab WebContent Jetsam ceiling (~350-500 MB)
 * and a hard active WebGL context limit (~8). Keeping DPR, MSAA, shadow-map resolution,
 * simultaneous mounted GLB models, and secondary WebGL viewers bounded prevents blank-screen
 * crashes ("This website was reloaded because a problem occurred") during AR + Publish.
 */

/**
 * Detects iPhone, iPad (including desktop-UA iPadOS touch devices), or iPod Touch running WebKit.
 * Every browser on iOS/iPadOS uses WebKit and shares the same Jetsam WebContent memory cap.
 */
export function isIosMobileWebKit(nav = typeof navigator !== 'undefined' ? navigator : null) {
  if (!nav || typeof nav !== 'object') return false;
  const ua = String(nav.userAgent || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  const platform = String(nav.platform || '');
  const maxTouchPoints = Number(nav.maxTouchPoints || 0);
  if (/MacIntel/i.test(platform) && maxTouchPoints > 1) return true;
  return false;
}

/**
 * Detects constrained mobile GPU environments (iOS WebKit, Android mobile browsers, or narrow mobile viewports).
 */
export function isConstrainedMobileGpu(
  nav = typeof navigator !== 'undefined' ? navigator : null,
  win = typeof window !== 'undefined' ? window : null
) {
  if (isIosMobileWebKit(nav)) return true;
  const ua = String(nav?.userAgent || '');
  if (/Android|Mobile|Silk|Kindle|Opera Mini|IEMobile/i.test(ua)) return true;
  const innerW = Number(win?.innerWidth || 0);
  const maxTouch = Number(nav?.maxTouchPoints || 0);
  if (innerW > 0 && innerW <= 900 && maxTouch > 0) return true;
  return false;
}

/**
 * Computes safe Three.js WebGLRenderer memory settings for AR viewports & 3D modal viewers.
 *
 * @param {{
 *   role?: 'ar-viewport' | 'sculpture-viewer',
 *   isIos?: boolean,
 *   isMobile?: boolean,
 *   devicePixelRatio?: number
 * }} [opts]
 */
export function resolveWebGlRendererBudget({
  role = 'ar-viewport',
  isIos = isIosMobileWebKit(),
  isMobile = isConstrainedMobileGpu(),
  devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
} = {}) {
  const rawDpr = Number.isFinite(Number(devicePixelRatio)) && Number(devicePixelRatio) > 0
    ? Number(devicePixelRatio)
    : 1;

  if (isIos) {
    return {
      pixelRatio: Math.min(rawDpr, 1.5),
      antialias: rawDpr < 2,
      preserveDrawingBuffer: false,
      shadowMapSize: 512,
      maxAnisotropy: 4,
      forceContextLossOnUnmount: role === 'sculpture-viewer'
    };
  }

  if (isMobile) {
    return {
      pixelRatio: Math.min(rawDpr, 1.75),
      antialias: rawDpr < 2.25,
      preserveDrawingBuffer: role === 'ar-viewport',
      shadowMapSize: 512,
      maxAnisotropy: 4,
      forceContextLossOnUnmount: role === 'sculpture-viewer'
    };
  }

  return {
    pixelRatio: Math.min(rawDpr, 2),
    antialias: true,
    preserveDrawingBuffer: role === 'ar-viewport',
    shadowMapSize: 1024,
    maxAnisotropy: 8,
    forceContextLossOnUnmount: false
  };
}

/**
 * Computes safe mobile AR active custom-3D GLB model count, buffer cache size, and shadow-cast
 * triangle/vertex limits so dense plazas with multiple 80k-tri monuments cannot exhaust iOS VRAM.
 */
export function resolveMobileArCustomModelBudget({
  isIos = isIosMobileWebKit(),
  isMobile = isConstrainedMobileGpu(),
  vehicleArMode = false
} = {}) {
  if (isIos) {
    return {
      maxActiveCustomModels: vehicleArMode ? 8 : 6,
      maxBufferCacheBytes: 12 * 1024 * 1024,
      maxBufferCacheEntries: 8,
      maxShadowCastVertices: 10000,
      disposeCustomModelsOnPublish: true
    };
  }

  if (isMobile) {
    return {
      maxActiveCustomModels: vehicleArMode ? 12 : 10,
      maxBufferCacheBytes: 20 * 1024 * 1024,
      maxBufferCacheEntries: 14,
      maxShadowCastVertices: 15000,
      disposeCustomModelsOnPublish: true
    };
  }

  return {
    maxActiveCustomModels: Number.POSITIVE_INFINITY,
    maxBufferCacheBytes: 32 * 1024 * 1024,
    maxBufferCacheEntries: 24,
    maxShadowCastVertices: Number.POSITIVE_INFINITY,
    disposeCustomModelsOnPublish: false
  };
}

/**
 * Returns true when PublishSculptureModal should skip mounting a SECOND live WebGLRenderer
 * (`SculptureViewer3D`) while the Mobile AR camera WebGL canvas is already mounted underneath.
 * Using the isolated AR snapshot + zero-WebGL interactive isometric SVG turntable prevents
 * iOS Safari WebContent OOM crashes & page reloads when tapping Done / Publish.
 */
export function shouldAvoidSecondWebGlInPublishModal({
  isMobile = false,
  isIos = isIosMobileWebKit(),
  hasIsolatedSnapshot = false,
  hasVoxels = false,
  hasPlacedCatalogItem = false
} = {}) {
  if (!isMobile && !isIos) return false;
  return Boolean(hasIsolatedSnapshot || hasVoxels || hasPlacedCatalogItem);
}

/**
 * Selects which in-range custom-3D sculpture IDs receive active GPU mesh slots when a dense area
 * exceeds the device's mobile custom-model budget. Always prioritizes the currently selected land,
 * then the land the user is standing inside, then nearest sculptures by distance.
 *
 * @param {Array<{ id: string, isOnSelectedLand?: boolean, isOnInsideLand?: boolean, distanceMeters?: number }>} candidates
 * @param {number} maxCount
 * @returns {Set<string>}
 */
export function selectActiveCustomModelIds(candidates = [], maxCount = Number.POSITIVE_INFINITY) {
  const list = Array.isArray(candidates) ? candidates.filter((c) => c && c.id) : [];
  if (!Number.isFinite(maxCount) || list.length <= maxCount) {
    return new Set(list.map((c) => String(c.id)));
  }
  const limit = Math.max(1, Math.floor(maxCount));
  const sorted = [...list].sort((a, b) => {
    const aSel = a.isOnSelectedLand ? 0 : 1;
    const bSel = b.isOnSelectedLand ? 0 : 1;
    if (aSel !== bSel) return aSel - bSel;
    const aIn = a.isOnInsideLand ? 0 : 1;
    const bIn = b.isOnInsideLand ? 0 : 1;
    if (aIn !== bIn) return aIn - bIn;
    const aDist = Number.isFinite(Number(a.distanceMeters)) ? Number(a.distanceMeters) : Number.POSITIVE_INFINITY;
    const bDist = Number.isFinite(Number(b.distanceMeters)) ? Number(b.distanceMeters) : Number.POSITIVE_INFINITY;
    return aDist - bDist;
  });
  const allowed = new Set();
  for (const item of sorted) {
    // Always include every model on the actively inspected/selected land so a selected land never looks incomplete
    if (item.isOnSelectedLand || allowed.size < limit) {
      allowed.add(String(item.id));
    }
  }
  return allowed;
}

export const SELECTED_LAND_LOAD_MAX_MS = 8000;

/**
 * Determines whether the centered "Loading land art..." overlay for `arSelectedLandId`
 * should stay `'loading'` or immediately transition to `'ready'`.
 *
 * Prevents the permanent stuck-loader race condition where `api.getLandDetail()` completes
 * after the land's custom-3D GLB models were ALREADY loaded in `arSculptureEntriesRef`
 * (or where a land has no unloaded in-range custom-3D models).
 *
 * @param {{
 *   arSelectedLandId?: string,
 *   apiDone?: boolean,
 *   sculptures?: Array<any>,
 *   loadedEntriesMap?: Map<string, { loaded?: boolean, isCustom3d?: boolean }> | null
 * }} [params]
 * @returns {'idle' | 'loading' | 'ready'}
 */
export function resolveSelectedLandLoadStatus({
  arSelectedLandId = '',
  apiDone = false,
  sculptures = [],
  loadedEntriesMap = null
} = {}) {
  const cleanId = String(arSelectedLandId || '').trim();
  if (!cleanId) return 'idle';
  if (!apiDone) return 'loading';

  const list = Array.isArray(sculptures) ? sculptures : [];
  for (const sc of list) {
    if (!sc?.id) continue;
    const isCustom3d = Boolean(sc.modelType === 'custom-3d' && sc.customModel?.format);
    if (!isCustom3d) continue;
    const entry = loadedEntriesMap?.get?.(String(sc.id));
    if (!entry || entry.loaded !== true) {
      return 'loading';
    }
  }
  return 'ready';
}
