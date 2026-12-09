/**
 * Draft-safe client skew protection for Vite dynamic import chunks (`vite:preloadError`
 * and rejected dynamic-import module promises).
 *
 * When a new frontend version deploys while a user has an older tab open, lazy-loaded
 * hashed JS/CSS chunks may no longer exist. This guard performs a cache-busted reload
 * cleanly ONCE per cooldown window so the browser picks up the fresh HTML manifest —
 * while NEVER wiping an active unsaved local AR voxel drawing draft and NEVER causing
 * an infinite reload loop.
 */

export const CHUNK_SKEW_RELOAD_KEY = 'sprayland_chunk_skew_reload_ts';
export const CHUNK_SKEW_COOLDOWN_MS = 60_000;
export const CHUNK_SKEW_QUERY_PARAM = '_v';
const LOCAL_DRAFT_STORAGE_KEY = 'graffiland_local_draft';

const CHUNK_SKEW_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /expected a javascript-or-wasm module script/i,
  /failed to load module script/i,
  /chunkloaderror/i
];

export function isChunkSkewError(reason) {
  if (!reason) return false;
  const name = typeof reason === 'object' ? String(reason.name || '') : '';
  const message =
    typeof reason === 'string'
      ? reason
      : typeof reason === 'object'
        ? String(reason.message || '')
        : '';
  const combined = `${name} ${message}`.trim();
  if (!combined) return false;
  return CHUNK_SKEW_ERROR_PATTERNS.some((pattern) => pattern.test(combined));
}

export function buildCacheBustedReloadUrl(href, now = Date.now()) {
  const parsed = new URL(String(href));
  parsed.searchParams.set(CHUNK_SKEW_QUERY_PARAM, String(now));
  return parsed.toString();
}

export function stripCacheBustReloadParam(targetWindow = globalThis.window) {
  try {
    const href = targetWindow?.location?.href;
    if (!href || typeof targetWindow?.history?.replaceState !== 'function') return false;
    const parsed = new URL(href);
    if (!parsed.searchParams.has(CHUNK_SKEW_QUERY_PARAM)) return false;
    parsed.searchParams.delete(CHUNK_SKEW_QUERY_PARAM);
    targetWindow.history.replaceState(
      targetWindow.history.state,
      '',
      `${parsed.pathname}${parsed.search}${parsed.hash}`
    );
    return true;
  } catch {
    return false;
  }
}

function defaultCacheBustReload(now) {
  const loc = globalThis.window?.location;
  if (!loc) return;
  try {
    if (typeof loc.replace === 'function' && loc.href) {
      loc.replace(buildCacheBustedReloadUrl(loc.href, now));
      return;
    }
  } catch {
    // fall through to standard reload
  }
  loc.reload?.();
}

export function hasActiveUnsavedLocalDraft(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== 'function') return false;
  try {
    const raw = storage.getItem(LOCAL_DRAFT_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.voxels) && parsed.voxels.length > 0;
  } catch {
    return false;
  }
}

export function handleVitePreloadError(
  event,
  {
    now = Date.now(),
    sessionStorageImpl = globalThis.sessionStorage,
    localStorageImpl = globalThis.localStorage,
    reloadFn = () => defaultCacheBustReload(now)
  } = {}
) {
  if (hasActiveUnsavedLocalDraft(localStorageImpl)) {
    // Preserve in-progress AR drawing — do not discard unsaved strokes via forced reload
    return { action: 'skipped_unsaved_draft' };
  }

  let lastReloadTs = 0;
  try {
    lastReloadTs = Number(sessionStorageImpl?.getItem?.(CHUNK_SKEW_RELOAD_KEY) || 0);
  } catch {
    lastReloadTs = 0;
  }

  if (Number.isFinite(lastReloadTs) && lastReloadTs > 0 && now - lastReloadTs < CHUNK_SKEW_COOLDOWN_MS) {
    return { action: 'skipped_cooldown' };
  }

  try {
    sessionStorageImpl?.setItem?.(CHUNK_SKEW_RELOAD_KEY, String(now));
  } catch {
    // ignore private browsing storage quota errors
  }

  event?.preventDefault?.();
  reloadFn?.();
  return { action: 'reloaded' };
}

export function installChunkSkewReloadGuard(targetWindow = globalThis.window, options = {}) {
  if (!targetWindow || typeof targetWindow.addEventListener !== 'function') {
    return () => {};
  }
  stripCacheBustReloadParam(targetWindow);
  const preloadListener = (event) => {
    handleVitePreloadError(event, options);
  };
  const rejectionListener = (event) => {
    if (!isChunkSkewError(event?.reason)) return;
    handleVitePreloadError(event, options);
  };
  targetWindow.addEventListener('vite:preloadError', preloadListener);
  targetWindow.addEventListener('unhandledrejection', rejectionListener);
  return () => {
    targetWindow.removeEventListener('vite:preloadError', preloadListener);
    targetWindow.removeEventListener('unhandledrejection', rejectionListener);
  };
}
