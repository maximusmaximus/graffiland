/**
 * Draft-safe client skew protection for Vite dynamic import chunks (`vite:preloadError`).
 *
 * When a new frontend version deploys while a user has an older tab open, lazy-loaded
 * hashed JS/CSS chunks may no longer exist. This guard reloads cleanly ONCE per cooldown
 * window so the browser picks up the new manifest — while NEVER wiping an active unsaved
 * local AR voxel drawing draft and NEVER causing an infinite reload loop.
 */

export const CHUNK_SKEW_RELOAD_KEY = 'sprayland_chunk_skew_reload_ts';
export const CHUNK_SKEW_COOLDOWN_MS = 60_000;
const LOCAL_DRAFT_STORAGE_KEY = 'graffiland_local_draft';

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
    reloadFn = () => globalThis.window?.location?.reload?.()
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

export function installChunkSkewReloadGuard(targetWindow = globalThis.window) {
  if (!targetWindow || typeof targetWindow.addEventListener !== 'function') {
    return () => {};
  }
  const listener = (event) => {
    handleVitePreloadError(event);
  };
  targetWindow.addEventListener('vite:preloadError', listener);
  return () => targetWindow.removeEventListener('vite:preloadError', listener);
}
