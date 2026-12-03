/**
 * Client-side notification bridge for "drifted off initial Land while making artwork" warnings.
 *
 * CRITICAL GUARANTEE:
 * Dismissing or clearing this notification ONLY hides the notification entry in Inbox —
 * it NEVER modifies, resets, or breaks active drawing strokes, placed 3D models, or land lock state.
 */

const STORE_KEY = '__spraylandDriftWarningStore';
const store =
  (globalThis[STORE_KEY] =
    globalThis[STORE_KEY] || {
      driftNotifsById: new Map(),
      listeners: new Set()
    });

/** @type {Map<string, any>} */
const driftNotifsById = store.driftNotifsById;

/** @type {Set<() => void>} */
const listeners = store.listeners;

function emitChange() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  }
}

export function subscribeDriftWarningNotifications(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getActiveDriftWarningNotifications() {
  return Array.from(driftNotifsById.values()).sort(
    (a, b) => Number(b.updatedAtMs || 0) - Number(a.updatedAtMs || 0)
  );
}

export function upsertDriftWarningNotification({
  parcelId,
  landName = 'Land',
  distanceLabel = '',
  isCatalogModel = false,
  onNavigateToLand = null,
  onMakeOwnLand = null
} = {}) {
  const pid = String(parcelId || '').trim();
  if (!pid) return null;
  const id = `land-drift-warning:${pid}`;
  const existing = driftNotifsById.get(id);
  const artWord = isCatalogModel ? '3D model' : 'artwork';
  const distSuffix = distanceLabel ? ` (${distanceLabel} away)` : '';
  const entry = {
    id,
    parcelId: pid,
    isDriftWarning: true,
    read: false,
    category: 'land_activity',
    severity: 'action',
    title: `⚠️ Drifted off "${landName}"`,
    message: `Your ${artWord} moved outside "${landName}"${distSuffix}. Navigate back to that land or claim your own new land here. Clearing this alert won’t affect what you’re drawing.`,
    actionType: 'land_drift_warning',
    createdAt: existing?.createdAt || new Date().toISOString(),
    updatedAtMs: Date.now(),
    onNavigateToLand: typeof onNavigateToLand === 'function' ? onNavigateToLand : null,
    onMakeOwnLand: typeof onMakeOwnLand === 'function' ? onMakeOwnLand : null,
    meta: {
      parcelId: pid,
      landName,
      distanceLabel,
      isCatalogModel: Boolean(isCatalogModel)
    }
  };
  driftNotifsById.set(id, entry);
  emitChange();
  return entry;
}

/**
 * Removes ONLY the notification card from Inbox — never clears or disrupts active drawing state.
 */
export function dismissDriftWarningNotification(idOrParcelId = '') {
  const raw = String(idOrParcelId || '').trim();
  if (!raw) return false;
  const key = raw.startsWith('land-drift-warning:') ? raw : `land-drift-warning:${raw}`;
  if (driftNotifsById.delete(key)) {
    emitChange();
    return true;
  }
  return false;
}

export function clearAllDriftWarningNotifications() {
  if (driftNotifsById.size === 0) return;
  driftNotifsById.clear();
  emitChange();
}
