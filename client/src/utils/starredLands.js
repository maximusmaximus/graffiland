/**
 * Client-side event sync & pending-star intent helper for bookmarked ("Starred") lands.
 * Keeps ProfileModal, NotificationCenter, MobileStudio, and DesktopHub consistent
 * immediately after starring, editing a note, or unstarring from any surface or OS notification.
 */

export const STARRED_LANDS_UPDATED_EVENT = 'sprayland:starred-lands-updated';
const PENDING_STAR_STORAGE_KEY = 'sprayland.pendingStarParcel.v1';
const PENDING_STAR_TTL_MS = 15 * 60 * 1000;

export function emitStarredLandsUpdated(payload = {}) {
  if (typeof window === 'undefined') return;
  const items = Array.isArray(payload?.items) ? payload.items : null;
  const parcelIds = Array.isArray(payload?.parcelIds)
    ? payload.parcelIds
    : items
      ? items.map((entry) => String(entry?.parcelId || '').trim().toUpperCase()).filter(Boolean)
      : null;
  try {
    window.dispatchEvent(
      new window.CustomEvent(STARRED_LANDS_UPDATED_EVENT, {
        detail: {
          items,
          parcelIds,
          parcelId: String(payload?.parcelId || '').trim().toUpperCase(),
          starred: typeof payload?.starred === 'boolean' ? payload.starred : undefined
        }
      })
    );
  } catch {
    // Non-fatal in synthetic environments
  }
}

export function subscribeStarredLandsUpdated(handler) {
  if (typeof window === 'undefined' || typeof handler !== 'function') {
    return () => {};
  }
  const listener = (event) => {
    handler(event?.detail || {});
  };
  window.addEventListener(STARRED_LANDS_UPDATED_EVENT, listener);
  return () => {
    window.removeEventListener(STARRED_LANDS_UPDATED_EVENT, listener);
  };
}

export function savePendingStarParcel({ parcelId = '', displayName = '', source = 'notification' } = {}) {
  const cleanId = String(parcelId || '').trim().toUpperCase();
  if (!cleanId || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      PENDING_STAR_STORAGE_KEY,
      JSON.stringify({
        parcelId: cleanId,
        displayName: String(displayName || '').trim().slice(0, 100),
        source: String(source || 'notification').trim(),
        savedAt: Date.now()
      })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function consumePendingStarParcel(nowMs = Date.now()) {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(PENDING_STAR_STORAGE_KEY);
    if (!raw) return null;
    window.localStorage.removeItem(PENDING_STAR_STORAGE_KEY);
    const parsed = JSON.parse(raw);
    const parcelId = String(parsed?.parcelId || '').trim().toUpperCase();
    const savedAt = Number(parsed?.savedAt || 0);
    if (!parcelId || !savedAt || nowMs - savedAt > PENDING_STAR_TTL_MS) {
      return null;
    }
    return {
      parcelId,
      displayName: String(parsed?.displayName || '').trim(),
      source: String(parsed?.source || 'notification').trim()
    };
  } catch {
    return null;
  }
}
