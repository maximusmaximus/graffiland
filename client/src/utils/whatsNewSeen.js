import { getLatestWhatsNewReleaseId } from '../../../shared/featureCatalog.mjs';

export const WHATS_NEW_SEEN_STORAGE_KEY = 'graffiland_whats_new_last_seen_id_v1';
export const WHATS_NEW_SEEN_EVENT = 'graffiland:whats-new-seen';

function cleanId(raw) {
  return String(raw || '').trim();
}

/**
 * Returns the last What's New changelog entry ID the user acknowledged in this browser.
 * @returns {string}
 */
export function getSeenWhatsNewReleaseId() {
  try {
    if (typeof localStorage === 'undefined') return '';
    return cleanId(localStorage.getItem(WHATS_NEW_SEEN_STORAGE_KEY));
  } catch {
    return '';
  }
}

/**
 * Returns true only when there is a valid latest release ID that differs from the
 * last release ID the user has already opened/seen.
 * @param {string} [latestReleaseId]
 * @returns {boolean}
 */
export function hasUnseenWhatsNewRelease(latestReleaseId = getLatestWhatsNewReleaseId()) {
  const latest = cleanId(latestReleaseId);
  if (!latest) return false;
  return getSeenWhatsNewReleaseId() !== latest;
}

/**
 * Marks the latest (or given) What's New release ID as seen in localStorage and
 * notifies all mounted header buttons in the current tab immediately.
 * @param {string} [releaseId]
 * @returns {string}
 */
export function markWhatsNewReleaseSeen(releaseId = getLatestWhatsNewReleaseId()) {
  const id = cleanId(releaseId);
  if (!id) return '';
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WHATS_NEW_SEEN_STORAGE_KEY, id);
    }
  } catch {
    // ignore storage quota / private-mode restrictions
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const CustomEvt = window.CustomEvent || globalThis.CustomEvent;
      if (typeof CustomEvt === 'function') {
        window.dispatchEvent(new CustomEvt(WHATS_NEW_SEEN_EVENT, { detail: { releaseId: id } }));
      }
    }
  } catch {
    // ignore
  }
  return id;
}

/**
 * Subscribes to same-tab and cross-tab What's New seen-state updates.
 * @param {() => void} listener
 * @returns {() => void}
 */
export function subscribeWhatsNewSeen(listener) {
  if (typeof window === 'undefined' || typeof listener !== 'function') {
    return () => {};
  }
  const onSameTab = () => listener();
  const onStorage = (evt) => {
    if (!evt || evt.key === null || evt.key === WHATS_NEW_SEEN_STORAGE_KEY) {
      listener();
    }
  };
  window.addEventListener(WHATS_NEW_SEEN_EVENT, onSameTab);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(WHATS_NEW_SEEN_EVENT, onSameTab);
    window.removeEventListener('storage', onStorage);
  };
}
