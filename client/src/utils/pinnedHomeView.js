import {
  DEFAULT_HOME_2D_ZOOM,
  DEFAULT_HOME_3D_ZOOM,
  DEFAULT_HOME_VIEW_DRIFT_METERS,
  getDefaultHomeCameraAngles,
  isSameHomeCameraView,
  normalizePinnedHomeView,
  parseStoredPinnedHomeView,
  pickNewerPinnedHomeView,
  resolveActiveHomeViewState,
  resolveHomeViewTarget,
  serializePinnedHomeView
} from '../../../shared/pinnedHomeView.mjs';

export {
  DEFAULT_HOME_2D_ZOOM,
  DEFAULT_HOME_3D_ZOOM,
  DEFAULT_HOME_VIEW_DRIFT_METERS,
  getDefaultHomeCameraAngles,
  isSameHomeCameraView,
  normalizePinnedHomeView,
  parseStoredPinnedHomeView,
  pickNewerPinnedHomeView,
  resolveActiveHomeViewState,
  resolveHomeViewTarget,
  serializePinnedHomeView
};

export const PINNED_HOME_VIEW_STORAGE_KEY = 'graffiland_pinned_home_view_v1';
export const PINNED_HOME_VIEW_SYNC_EVENT = 'graffiland:pinned-home-view-updated';

function resolveStorage(explicitStorage = null) {
  if (explicitStorage) return explicitStorage;
  if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

function getUserScopedKey(userId = '') {
  const clean = String(userId || '').trim();
  return clean ? `${PINNED_HOME_VIEW_STORAGE_KEY}:${clean}` : '';
}

function readRawStoredRecord({ userId = '', storage = null } = {}) {
  const store = resolveStorage(storage);
  if (!store) return null;
  const userKey = getUserScopedKey(userId);
  const keys = [userKey, PINNED_HOME_VIEW_STORAGE_KEY].filter(Boolean);
  for (const key of keys) {
    try {
      const raw = store.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const normalized = normalizePinnedHomeView(parsed);
      if (normalized) {
        return {
          view: { ...normalized, source: /** @type {'pinned'} */ ('pinned') },
          pendingSync: Boolean(parsed?.pendingSync),
          ownerUserId: typeof parsed?.ownerUserId === 'string' ? parsed.ownerUserId : '',
          fromUserKey: Boolean(userKey && key === userKey)
        };
      }
    } catch {
      // ignore corrupted storage entry
    }
  }
  return null;
}

/**
 * Loads the user's persisted pinned Home view (user-scoped first, then device fallback).
 *
 * @param {{ userId?: string, storage?: Storage | null }} [opts]
 */
export function loadPinnedHomeView({ userId = '', storage = null } = {}) {
  const rec = readRawStoredRecord({ userId, storage });
  return rec ? rec.view : null;
}

/**
 * Writes an already-timestamped pinned Home view into localStorage without regenerating `pinnedAt`.
 *
 * @param {any} view
 * @param {{ userId?: string, storage?: Storage | null, pendingSync?: boolean }} [opts]
 */
export function cachePinnedHomeView(
  view,
  { userId = '', storage = null, pendingSync = false } = {}
) {
  const normalized = normalizePinnedHomeView({
    ...(view || {}),
    source: 'pinned'
  });
  if (!normalized) return null;
  const store = resolveStorage(storage);
  if (store) {
    const cleanUserId = String(userId || '').trim();
    const payload = {
      ...normalized,
      ...(pendingSync ? { pendingSync: true } : {}),
      ...(cleanUserId ? { ownerUserId: cleanUserId } : {})
    };
    const serialized = JSON.stringify(payload);
    try {
      store.setItem(PINNED_HOME_VIEW_STORAGE_KEY, serialized);
      const userKey = getUserScopedKey(userId);
      if (userKey) store.setItem(userKey, serialized);
    } catch {
      // ignore quota errors
    }
  }
  return normalized;
}

/**
 * Persists a newly pinned Home camera view to localStorage (both user-scoped and device-scoped).
 * Marks `pendingSync: true` by default so an offline or pre-login pin uploads once synced.
 *
 * @param {any} view
 * @param {{ userId?: string, storage?: Storage | null, pendingSync?: boolean }} [opts]
 */
export function savePinnedHomeView(
  view,
  { userId = '', storage = null, pendingSync = true } = {}
) {
  return cachePinnedHomeView(
    {
      ...(view || {}),
      source: 'pinned',
      pinnedAt: new Date().toISOString()
    },
    { userId, storage, pendingSync }
  );
}

/**
 * Removes the persisted custom pinned Home view so Home returns to following live GPS.
 *
 * @param {{ userId?: string, storage?: Storage | null }} [opts]
 */
export function clearPinnedHomeView({ userId = '', storage = null } = {}) {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.removeItem(PINNED_HOME_VIEW_STORAGE_KEY);
    const userKey = getUserScopedKey(userId);
    if (userKey) store.removeItem(userKey);
  } catch {
    // ignore storage errors
  }
}

/**
 * Reconciles the authenticated user's server-stored `user.pinnedHomeView` with localStorage:
 * - If server returns a pin: picks server unless a local `pendingSync` pin is strictly newer.
 * - If server returns `null`: uploads a local `pendingSync` pin (created pre-login/offline),
 *   otherwise clears any stale synced local cache so unpinning on another device propagates cleanly.
 * - If `user` is signed out or `user.pinnedHomeView` is `undefined`: returns localStorage as-is.
 *
 * @param {any} user
 * @param {{ storage?: Storage | null }} [opts]
 * @returns {{
 *   view: ReturnType<typeof normalizePinnedHomeView>,
 *   shouldUploadLocal: boolean,
 *   hydratedFromServer: boolean
 * }}
 */
export function reconcilePinnedHomeViewWithUser(user, { storage = null } = {}) {
  const userId = String(user?.id || '').trim();
  const localRec = readRawStoredRecord({ userId, storage });

  if (!userId || !Object.prototype.hasOwnProperty.call(user || {}, 'pinnedHomeView')) {
    return {
      view: localRec ? localRec.view : null,
      shouldUploadLocal: false,
      hydratedFromServer: false
    };
  }

  const remoteView = user.pinnedHomeView
    ? normalizePinnedHomeView({ ...user.pinnedHomeView, source: 'pinned' })
    : null;

  const canUploadLocalPending = Boolean(
    localRec?.pendingSync && (!localRec.ownerUserId || localRec.ownerUserId === userId)
  );

  if (remoteView) {
    if (canUploadLocalPending) {
      const winner = pickNewerPinnedHomeView(localRec.view, remoteView);
      const localWon = Boolean(
        winner &&
          winner.pinnedAt === localRec.view.pinnedAt &&
          !isSameHomeCameraView(localRec.view, remoteView)
      );
      if (localWon) {
        return {
          view: localRec.view,
          shouldUploadLocal: true,
          hydratedFromServer: false
        };
      }
    }
    const changedFromLocal = !localRec || !isSameHomeCameraView(localRec.view, remoteView);
    const cached = cachePinnedHomeView(remoteView, { userId, storage, pendingSync: false });
    return {
      view: cached,
      shouldUploadLocal: false,
      hydratedFromServer: changedFromLocal
    };
  }

  // Server explicitly has no pinned Home view (`null`).
  if (canUploadLocalPending) {
    return {
      view: localRec.view,
      shouldUploadLocal: true,
      hydratedFromServer: false
    };
  }

  // Previously synced local pin was unpinned on another device -> clear stale local cache.
  if (localRec) {
    clearPinnedHomeView({ userId, storage });
  }
  return {
    view: null,
    shouldUploadLocal: false,
    hydratedFromServer: false
  };
}

/**
 * Broadcasts a live pinned Home view change across mounted Desktop / Mobile views in this tab.
 *
 * @param {any} pinnedHomeView
 * @param {any} [user]
 */
export function broadcastPinnedHomeView(pinnedHomeView, user = null) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(
      new CustomEvent(PINNED_HOME_VIEW_SYNC_EVENT, {
        detail: {
          pinnedHomeView: pinnedHomeView
            ? normalizePinnedHomeView({ ...pinnedHomeView, source: 'pinned' })
            : null,
          user: user || null
        }
      })
    );
  } catch {
    // ignore event dispatch errors in restricted runtimes
  }
}
