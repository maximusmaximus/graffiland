import { useEffect, useState } from 'react';

const KEY_MENU_PREFS_STORAGE_PREFIX = 'sprayland_key_menu_prefs_v1:';
export const KEY_MENU_PREFS_EVENT = 'sprayland-key-menu-prefs';

export const DEFAULT_KEY_MENU_PREFS = Object.freeze({
  showActivitiesMenu: false,
  showGovernanceMenu: false
});

function storageKeyForUser(userId = '') {
  const clean = String(userId || '').trim();
  return `${KEY_MENU_PREFS_STORAGE_PREFIX}${clean || 'guest'}`;
}

export function readStoredKeyMenuPrefs(userId = '') {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ...DEFAULT_KEY_MENU_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(storageKeyForUser(userId));
    if (!raw) return { ...DEFAULT_KEY_MENU_PREFS };
    const parsed = JSON.parse(raw);
    return {
      showActivitiesMenu: Boolean(parsed?.showActivitiesMenu),
      showGovernanceMenu: Boolean(parsed?.showGovernanceMenu)
    };
  } catch {
    return { ...DEFAULT_KEY_MENU_PREFS };
  }
}

export function writeStoredKeyMenuPrefs(userId = '', nextPrefs = {}) {
  const prev = readStoredKeyMenuPrefs(userId);
  const merged = {
    showActivitiesMenu:
      typeof nextPrefs.showActivitiesMenu === 'boolean'
        ? nextPrefs.showActivitiesMenu
        : prev.showActivitiesMenu,
    showGovernanceMenu:
      typeof nextPrefs.showGovernanceMenu === 'boolean'
        ? nextPrefs.showGovernanceMenu
        : prev.showGovernanceMenu
  };
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(storageKeyForUser(userId), JSON.stringify(merged));
    } catch {
      // ignore storage quota / private mode restrictions
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent(KEY_MENU_PREFS_EVENT, {
        detail: { userId: String(userId || '').trim(), ...merged }
      })
    );
  }
  return merged;
}

/**
 * Resolves effective per-user key menu visibility for Activities and Governance.
 * Both default to `false` (hidden) unless explicitly enabled by that user in Settings.
 */
export function resolveKeyMenuPrefs(user = null) {
  const userId = String(user?.id || '').trim();
  if (userId) {
    return {
      showActivitiesMenu: Boolean(user?.showActivitiesMenu),
      showGovernanceMenu: Boolean(user?.showGovernanceMenu)
    };
  }
  return readStoredKeyMenuPrefs('');
}

export function useKeyMenuPrefs(user = null) {
  const userId = String(user?.id || '').trim();
  const userActivities = user?.showActivitiesMenu;
  const userGovernance = user?.showGovernanceMenu;

  const [prefs, setPrefs] = useState(() => resolveKeyMenuPrefs(user));

  useEffect(() => {
    setPrefs(resolveKeyMenuPrefs(userId ? { id: userId, showActivitiesMenu: userActivities, showGovernanceMenu: userGovernance } : null));
  }, [userId, userActivities, userGovernance]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onProfileSettings = (ev) => {
      const detail = ev?.detail || {};
      setPrefs((prev) => {
        const nextAct =
          typeof detail.showActivitiesMenu === 'boolean'
            ? detail.showActivitiesMenu
            : typeof detail.user?.showActivitiesMenu === 'boolean'
              ? detail.user.showActivitiesMenu
              : prev.showActivitiesMenu;
        const nextGov =
          typeof detail.showGovernanceMenu === 'boolean'
            ? detail.showGovernanceMenu
            : typeof detail.user?.showGovernanceMenu === 'boolean'
              ? detail.user.showGovernanceMenu
              : prev.showGovernanceMenu;
        if (nextAct === prev.showActivitiesMenu && nextGov === prev.showGovernanceMenu) {
          return prev;
        }
        return { showActivitiesMenu: nextAct, showGovernanceMenu: nextGov };
      });
    };
    const onLocalMenuPrefs = (ev) => {
      const detail = ev?.detail || {};
      const evUserId = String(detail.userId || '').trim();
      if (evUserId !== userId) return;
      setPrefs({
        showActivitiesMenu: Boolean(detail.showActivitiesMenu),
        showGovernanceMenu: Boolean(detail.showGovernanceMenu)
      });
    };
    window.addEventListener('graffiland:profile-settings-updated', onProfileSettings);
    window.addEventListener(KEY_MENU_PREFS_EVENT, onLocalMenuPrefs);
    return () => {
      window.removeEventListener('graffiland:profile-settings-updated', onProfileSettings);
      window.removeEventListener(KEY_MENU_PREFS_EVENT, onLocalMenuPrefs);
    };
  }, [userId]);

  return prefs;
}
