/**
 * Client-side browser notification routing & 3-response opt-in helper for SPRAY.LAND.
 * Combines:
 *  1) True background W3C Web Push via Service Worker (`/sw.js`) + PushManager (VAPID P-256)
 *  2) Active-tab foreground forwarding via SW `showNotification` (Android-safe) with `window.Notification` fallback
 *  3) Strict per-notification deduplication + click deep-link routing back into the app
 *  4) Per-user response counter (3 distinct responded notifications before prompting)
 */

export const BROWSER_PUSH_PROMPT_MIN_RESPONSES = 3;

const LOCAL_RESPONSE_STORAGE_PREFIX = 'sprayland.notifResponses.v1:';
const MAX_LOCAL_RESPONSE_IDS = 60;
const SW_SCRIPT_PATH = '/sw.js';

let cachedSwRegPromise = null;
const forwardedTagSet = new Set();

export function getBrowserNotificationPermission() {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
    return 'unsupported';
  }
  return window.Notification.permission || 'default';
}

export function isWebPushSupported() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    typeof window.Notification !== 'undefined' &&
    'serviceWorker' in navigator &&
    typeof navigator.serviceWorker?.register === 'function' &&
    'PushManager' in window
  );
}

/**
 * Detects whether the current visitor is on iPhone/iPad (including iPadOS desktop-mode Safari)
 * in a regular browser tab where Apple requires "Add to Home Screen" (standalone PWA mode)
 * before iOS exposes `Notification` and Web Push (`PushManager`).
 */
export function getIosWebPushContext(overrides = null) {
  const win = typeof window !== 'undefined' ? window : null;
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const ua = String(overrides?.userAgent ?? nav?.userAgent ?? '');
  const platform = String(overrides?.platform ?? nav?.platform ?? '');
  const maxTouchPoints = Number(overrides?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0);

  const isClassicIos = /iPhone|iPad|iPod/i.test(ua);
  const isIpadDesktopMode =
    !isClassicIos &&
    ((platform === 'MacIntel' && maxTouchPoints > 1) ||
      (/Macintosh/i.test(ua) && maxTouchPoints > 1));
  const isIos = isClassicIos || isIpadDesktopMode;
  const deviceLabel = /iPad/i.test(ua) || isIpadDesktopMode ? 'iPad' : 'iPhone';

  const navStandalone =
    overrides?.standalone !== undefined ? Boolean(overrides.standalone) : Boolean(nav?.standalone);
  let mediaStandalone = false;
  try {
    const mm = overrides?.matchMedia ?? win?.matchMedia;
    if (typeof mm === 'function') {
      mediaStandalone = Boolean(mm.call(win, '(display-mode: standalone)')?.matches);
    }
  } catch {
    mediaStandalone = false;
  }
  const isStandalone = navStandalone || mediaStandalone;

  const hasNotification =
    overrides?.hasNotification !== undefined
      ? Boolean(overrides.hasNotification)
      : Boolean(win && typeof win.Notification !== 'undefined');

  let browser = 'other';
  if (isIos) {
    if (
      /FBAN|FBAV|Instagram|Line\/|Twitter|TikTok|BytedanceWebview|Snapchat|LinkedInApp|MicroMessenger|WhatsApp/i.test(
        ua
      )
    ) {
      browser = 'in_app';
    } else if (/CriOS/i.test(ua)) {
      browser = 'chrome';
    } else if (/EdgiOS/i.test(ua)) {
      browser = 'edge';
    } else if (/FxiOS/i.test(ua)) {
      browser = 'firefox';
    } else if (/OPiOS/i.test(ua)) {
      browser = 'opera';
    } else if (/Safari/i.test(ua)) {
      browser = 'safari';
    }
  }

  return {
    isIos,
    deviceLabel,
    isStandalone,
    browser,
    isInAppWebView: browser === 'in_app',
    needsHomeScreenInstall: Boolean(isIos && !isStandalone && !hasNotification)
  };
}

export function getIosHomeScreenGuideCopy(ctx = null) {
  const info = ctx || getIosWebPushContext();
  const device = info.deviceLabel || 'iPhone';

  if (info.isInAppWebView) {
    return {
      title: `Open in Safari to turn on ${device} alerts`,
      subtitle:
        'In-app browsers cannot install notifications directly. Switch to Safari first (takes 10 seconds):',
      steps: [
        'Tap the menu (⋯) or Share button and choose "Open in Safari" — or copy the link below.',
        'In Safari, tap the Share icon (square with ↑ arrow) at the bottom of your screen.',
        'Scroll down, tap "Add to Home Screen", then tap "Add".',
        'Open SPRAY.LAND from your Home Screen icon to enable bell notifications.'
      ],
      footnote:
        'Once opened from your Home Screen icon, your account remembers your 3-alert unlock and lets you turn on Apple push alerts in one tap.',
      showCopyLink: true
    };
  }

  if (info.browser === 'chrome' || info.browser === 'edge' || info.browser === 'firefox') {
    return {
      title: `Add SPRAY.LAND to your ${device} Home Screen`,
      subtitle: 'Apple only delivers push alerts for sites saved to your Home Screen:',
      steps: [
        'Tap the Share icon (square with ↑ arrow) in the address bar.',
        'Scroll down and tap "Add to Home Screen", then tap "Add".',
        'Open SPRAY.LAND from your new Home Screen icon and tap "Turn On Browser Notifications".'
      ],
      footnote:
        'Background push notifications work automatically once you launch SPRAY.LAND from your Home Screen.',
      showCopyLink: false
    };
  }

  return {
    title: `Add SPRAY.LAND to your ${device} Home Screen`,
    subtitle:
      'Apple requires saving SPRAY.LAND to your Home Screen before iOS can forward bell alerts:',
    steps: [
      'Tap Safari’s Share icon (square with ↑ arrow) at the bottom of your screen.',
      'Scroll down and tap "Add to Home Screen" (＋), then tap "Add".',
      'Open SPRAY.LAND from your Home Screen icon and tap "Turn On Browser Notifications".'
    ],
    footnote:
      'After launching from your Home Screen, bell alerts will arrive right on your lock screen — even when the app is closed.',
    showCopyLink: false
  };
}

export function base64UrlToUint8Array(base64Url) {
  const clean = String(base64Url || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  const raw = window.atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function getStorageKey(userId) {
  const clean = String(userId || '').trim();
  return clean ? `${LOCAL_RESPONSE_STORAGE_PREFIX}${clean}` : '';
}

export function readLocalNotifResponseState(userId) {
  const key = getStorageKey(userId);
  const empty = { respondedIds: [], respondedCount: 0, promptStatus: '' };
  if (!key || typeof window === 'undefined' || !window.localStorage) return empty;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    const ids = Array.isArray(parsed?.respondedIds)
      ? parsed.respondedIds.map((v) => String(v || '').trim()).filter(Boolean)
      : [];
    const count = Math.max(Number(parsed?.respondedCount || 0), ids.length);
    const status = ['dismissed', 'accepted'].includes(parsed?.promptStatus)
      ? parsed.promptStatus
      : '';
    return { respondedIds: ids.slice(-MAX_LOCAL_RESPONSE_IDS), respondedCount: count, promptStatus: status };
  } catch {
    return empty;
  }
}

function writeLocalNotifResponseState(userId, state) {
  const key = getStorageKey(userId);
  if (!key || typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        respondedIds: Array.isArray(state?.respondedIds)
          ? state.respondedIds.slice(-MAX_LOCAL_RESPONSE_IDS)
          : [],
        respondedCount: Math.max(0, Number(state?.respondedCount || 0)),
        promptStatus: ['dismissed', 'accepted'].includes(state?.promptStatus)
          ? state.promptStatus
          : ''
      })
    );
  } catch {
    // Ignore storage quota / private-browsing errors
  }
}

export function recordLocalNotifResponse(userId, idsInput) {
  const incoming = (Array.isArray(idsInput) ? idsInput : [idsInput])
    .map((v) => String(v || '').trim().slice(0, 128))
    .filter(Boolean);
  const prev = readLocalNotifResponseState(userId);
  if (incoming.length === 0) {
    return { ...prev, prevCount: prev.respondedCount, added: 0 };
  }
  const set = new Set(prev.respondedIds);
  const nextIds = [...prev.respondedIds];
  let added = 0;
  for (const id of incoming) {
    if (!set.has(id)) {
      set.add(id);
      nextIds.push(id);
      added += 1;
    }
  }
  const nextCount = Math.max(prev.respondedCount + added, nextIds.length);
  const nextState = {
    respondedIds: nextIds.slice(-MAX_LOCAL_RESPONSE_IDS),
    respondedCount: nextCount,
    promptStatus: prev.promptStatus
  };
  if (added > 0) {
    writeLocalNotifResponseState(userId, nextState);
  }
  return {
    ...nextState,
    prevCount: prev.respondedCount,
    added
  };
}

export function setLocalBrowserPushPromptStatus(userId, status) {
  const prev = readLocalNotifResponseState(userId);
  const normalized = ['dismissed', 'accepted'].includes(status) ? status : '';
  const nextState = { ...prev, promptStatus: normalized };
  writeLocalNotifResponseState(userId, nextState);
  return nextState;
}

export function shouldOfferBrowserPushPrompt({
  user,
  respondedCount = 0,
  promptStatus = '',
  browserPushEnabled = false,
  browserPermission = 'default',
  iosNeedsHomeScreenInstall = false
} = {}) {
  if (!user) return false;
  if (browserPushEnabled) return false;
  if (promptStatus === 'dismissed' || promptStatus === 'accepted') return false;
  if (browserPermission === 'denied') return false;
  if (browserPermission === 'unsupported' && !iosNeedsHomeScreenInstall) return false;
  return Number(respondedCount || 0) >= BROWSER_PUSH_PROMPT_MIN_RESPONSES;
}

export async function registerNotificationServiceWorker() {
  if (
    typeof window === 'undefined' ||
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof navigator.serviceWorker?.register !== 'function'
  ) {
    return null;
  }
  if (!cachedSwRegPromise) {
    cachedSwRegPromise = navigator.serviceWorker
      .register(SW_SCRIPT_PATH, { scope: '/' })
      .then(async (reg) => {
        try {
          if (navigator.serviceWorker.ready) {
            return (await navigator.serviceWorker.ready) || reg;
          }
        } catch {
          // Fall back to direct registration handle
        }
        return reg;
      })
      .catch(() => {
        cachedSwRegPromise = null;
        return null;
      });
  }
  return cachedSwRegPromise;
}

export function buildClientNotificationTargetUrl(item) {
  const meta = item?.meta && typeof item.meta === 'object' ? item.meta : {};
  const parcelId = String(item?.parcelId || meta?.parcelId || '').trim();
  const sculptureId = String(item?.sculptureId || meta?.sculptureId || '').trim();
  const actionType = String(item?.actionType || '').trim();

  let relativeUrl = '/?openNotifications=1';
  if (actionType === 'open_sculpture' && sculptureId) {
    relativeUrl = `/?sculpture=${encodeURIComponent(sculptureId)}`;
  } else if (actionType === 'open_ar_land' && parcelId) {
    relativeUrl = `/?parcel=${encodeURIComponent(parcelId)}&view=ar`;
  } else if (actionType === 'open_land_chat' && parcelId) {
    relativeUrl = `/?parcel=${encodeURIComponent(parcelId)}&chat=1`;
  } else if (
    (actionType === 'open_land' ||
      actionType === 'open_land_manage' ||
      actionType === 'open_land_approval' ||
      actionType === 'open_governance_proposal' ||
      actionType === 'open_governance_land') &&
    parcelId
  ) {
    relativeUrl = `/?parcel=${encodeURIComponent(parcelId)}`;
  } else if (sculptureId) {
    relativeUrl = `/?sculpture=${encodeURIComponent(sculptureId)}`;
  } else if (parcelId) {
    relativeUrl = `/?parcel=${encodeURIComponent(parcelId)}`;
  }

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  return {
    relativeUrl,
    url: `${origin}${relativeUrl}`
  };
}

/**
 * Enables full browser notification routing:
 *  1. Requests OS/browser Notification permission (preserving user gesture)
 *  2. Registers `/sw.js` + subscribes `PushManager` with the server VAPID public key (when supported)
 *  3. Saves the PushSubscription AND `browser_push_enabled: true` on the backend
 */
export async function enableBrowserNotificationRouting(apiClient) {
  const currentPerm = getBrowserNotificationPermission();
  if (currentPerm === 'unsupported') {
    return {
      ok: false,
      permission: 'unsupported',
      pushSubscribed: false,
      reason: 'Browser notifications are not supported on this device/browser.'
    };
  }
  if (currentPerm === 'denied') {
    return {
      ok: false,
      permission: 'denied',
      pushSubscribed: false,
      reason: 'Blocked in browser settings — allow notifications for this site to turn them on.'
    };
  }

  let grantedPerm = currentPerm;
  if (currentPerm !== 'granted' && typeof window.Notification?.requestPermission === 'function') {
    try {
      grantedPerm = await window.Notification.requestPermission();
    } catch {
      grantedPerm = 'denied';
    }
  }
  if (grantedPerm !== 'granted') {
    return {
      ok: false,
      permission: grantedPerm,
      pushSubscribed: false,
      reason: 'Permission was not granted — you will still get in-app alerts here.'
    };
  }

  let pushSubscribed = false;
  let subscriptionCount = 0;
  let savedPreferences = null;

  // Step 1: Subscribe to true background W3C Web Push whenever supported
  if (
    isWebPushSupported() &&
    typeof apiClient?.getWebPushConfig === 'function' &&
    typeof apiClient?.subscribeWebPush === 'function'
  ) {
    try {
      const [reg, cfg] = await Promise.all([
        registerNotificationServiceWorker(),
        apiClient.getWebPushConfig().catch(() => null)
      ]);
      const publicKey = String(cfg?.publicKey || '').trim();
      if (reg?.pushManager && publicKey) {
        let sub = await reg.pushManager.getSubscription().catch(() => null);
        if (!sub) {
          sub = await reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: base64UrlToUint8Array(publicKey)
          });
        }
        const subJson = typeof sub?.toJSON === 'function' ? sub.toJSON() : sub;
        if (subJson?.endpoint && subJson?.keys?.p256dh && subJson?.keys?.auth) {
          const subRes = await apiClient.subscribeWebPush(subJson, {
            platform: typeof navigator !== 'undefined' ? String(navigator.platform || '') : ''
          });
          pushSubscribed = true;
          subscriptionCount = Number(subRes?.subscriptionCount || 1);
          if (subRes?.preferences) savedPreferences = subRes.preferences;
        }
      }
    } catch {
      // Non-fatal: still persist preference & use foreground + SW notification forwarding
    }
  }

  // Step 2: Always persist user preference (`browser_push_enabled: true`) via preferences endpoint
  if (typeof apiClient?.updateNotificationPreferences === 'function') {
    const prefRes = await apiClient.updateNotificationPreferences({
      browser_push_enabled: true,
      browser_push_prompt_status: 'accepted'
    });
    if (prefRes?.preferences) savedPreferences = prefRes.preferences;
  }

  return {
    ok: true,
    permission: 'granted',
    pushSubscribed,
    subscriptionCount,
    preferences: savedPreferences
  };
}

/**
 * Unsubscribes this browser's PushSubscription (if active) and disables `browser_push_enabled`.
 */
export async function disableBrowserNotificationRouting(apiClient) {
  let endpoint = '';
  try {
    if (isWebPushSupported()) {
      const reg = await registerNotificationServiceWorker();
      const sub = await reg?.pushManager?.getSubscription?.().catch(() => null);
      if (sub) {
        endpoint = String(sub.endpoint || '');
        await sub.unsubscribe().catch(() => {});
      }
    }
  } catch {
    // Non-fatal unsubscribe error
  }

  if (endpoint && typeof apiClient?.unsubscribeWebPush === 'function') {
    await apiClient.unsubscribeWebPush(endpoint).catch(() => {});
  }

  let savedPreferences = null;
  if (typeof apiClient?.updateNotificationPreferences === 'function') {
    const prefRes = await apiClient.updateNotificationPreferences({
      browser_push_enabled: false
    });
    if (prefRes?.preferences) savedPreferences = prefRes.preferences;
  }

  return { ok: true, preferences: savedPreferences };
}

/**
 * Silently ensures an active PushSubscription is registered on the backend whenever the user
 * already has `browser_push_enabled === true` and browser permission is `'granted'`.
 */
export async function syncExistingPushSubscription(apiClient) {
  if (getBrowserNotificationPermission() !== 'granted') return { synced: false };
  if (
    !isWebPushSupported() ||
    typeof apiClient?.getWebPushConfig !== 'function' ||
    typeof apiClient?.subscribeWebPush !== 'function'
  ) {
    return { synced: false };
  }
  try {
    const [reg, cfg] = await Promise.all([
      registerNotificationServiceWorker(),
      apiClient.getWebPushConfig().catch(() => null)
    ]);
    const publicKey = String(cfg?.publicKey || '').trim();
    if (!reg?.pushManager || !publicKey) return { synced: false };
    let sub = await reg.pushManager.getSubscription().catch(() => null);
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(publicKey)
      });
    }
    const subJson = typeof sub?.toJSON === 'function' ? sub.toJSON() : sub;
    if (subJson?.endpoint && subJson?.keys?.p256dh && subJson?.keys?.auth) {
      await apiClient.subscribeWebPush(subJson, {
        platform: typeof navigator !== 'undefined' ? String(navigator.platform || '') : ''
      });
      return { synced: true };
    }
  } catch {
    // Non-fatal silent sync
  }
  return { synced: false };
}

export function markBrowserNotificationAlreadyDelivered(tagOrId) {
  const key = String(tagOrId || '').trim();
  if (key) forwardedTagSet.add(key);
}

export function clearForwardedBrowserNotificationCache() {
  forwardedTagSet.clear();
  cachedSwRegPromise = null;
}

/**
 * Forwards a single bell notification to the user's browser/OS notification tray.
 * Deduplicates by tag/id, prefers Service Worker `showNotification` (Android Chrome safe),
 * and falls back cleanly to `new window.Notification` with click routing.
 */
export async function forwardBellNotificationToBrowser(
  item,
  { onClick = null, force = false } = {}
) {
  if (getBrowserNotificationPermission() !== 'granted') return false;
  const title = String(item?.title || 'SPRAY.LAND').trim();
  const body = String(item?.message || item?.body || '').trim();
  const tag = String(item?.tag || item?.id || '').trim();
  if (!title) return false;

  if (tag && !force && forwardedTagSet.has(tag)) {
    return false;
  }
  if (tag) forwardedTagSet.add(tag);

  const { relativeUrl, url } = buildClientNotificationTargetUrl(item);
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const parcelId = String(item?.parcelId || '').trim();
  const actions = Array.isArray(item?.actions)
    ? item.actions
        .filter((a) => a && typeof a === 'object' && a.action && a.title)
        .slice(0, 3)
        .map((a) => ({ action: String(a.action).slice(0, 32), title: String(a.title).slice(0, 48) }))
    : [];
  const payloadData = {
    id: String(item?.id || tag || ''),
    tag: tag || undefined,
    url,
    relativeUrl,
    arUrl: String(
      item?.arUrl || (parcelId ? `${origin}/?parcel=${encodeURIComponent(parcelId)}&view=ar` : url)
    ),
    starUrl: String(
      item?.starUrl || (parcelId ? `${origin}/?parcel=${encodeURIComponent(parcelId)}&star=1` : url)
    ),
    title,
    message: body,
    category: String(item?.category || 'land_activity'),
    severity: String(item?.severity || 'info'),
    actionType: String(item?.actionType || ''),
    actionLabel: String(item?.actionLabel || ''),
    parcelId,
    displayName: String(item?.displayName || item?.meta?.displayName || ''),
    sculptureId: String(item?.sculptureId || ''),
    meta: item?.meta && typeof item.meta === 'object' ? item.meta : {}
  };

  // Prefer Service Worker showNotification (works on Android Chrome, desktop Chrome, Safari, Edge, Firefox)
  try {
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      const reg = await registerNotificationServiceWorker();
      if (reg && typeof reg.showNotification === 'function') {
        const swOptions = {
          body,
          icon: '/icon-512.png',
          badge: '/favicon-32.png',
          tag: tag || undefined,
          renotify: false,
          silent: false,
          data: payloadData,
          ...(actions.length > 0 ? { actions } : {})
        };
        try {
          await reg.showNotification(title, swOptions);
        } catch {
          if (actions.length > 0) {
            const fallbackSwOptions = { ...swOptions };
            delete fallbackSwOptions.actions;
            await reg.showNotification(title, fallbackSwOptions);
          } else {
            throw new Error('sw showNotification failed');
          }
        }
        return true;
      }
    }
  } catch {
    // Fall back to window.Notification constructor
  }

  // Fallback for browsers without active SW or unit test environments (JSDOM)
  try {
    const notif = new window.Notification(title, {
      body,
      icon: '/icon-512.png',
      tag: tag || undefined,
      silent: false,
      data: payloadData
    });
    if (notif && typeof onClick === 'function') {
      notif.onclick = () => {
        try {
          if (typeof window.focus === 'function') window.focus();
        } catch {
          // ignore
        }
        try {
          notif.close?.();
        } catch {
          // ignore
        }
        onClick(item);
      };
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Listens for messages sent by `/sw.js` (`SPRAYLAND_PUSH_DELIVERED` for zero-duplicate dedup,
 * and `SPRAYLAND_NOTIFICATION_CLICK` for instant SPA routing without page reload).
 */
export function subscribeServiceWorkerNotificationEvents({
  onPushDelivered = null,
  onNotificationClick = null,
  onNotificationAction = null
} = {}) {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof navigator.serviceWorker?.addEventListener !== 'function'
  ) {
    return () => {};
  }

  const handler = (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'SPRAYLAND_PUSH_DELIVERED') {
      const deliveredId = String(msg.notificationId || msg.tag || '').trim();
      if (deliveredId) {
        markBrowserNotificationAlreadyDelivered(deliveredId);
        onPushDelivered?.(deliveredId);
      }
    } else if (msg.type === 'SPRAYLAND_NOTIFICATION_ACTION' && msg.notification) {
      const action = String(msg.action || 'default').trim();
      if (typeof onNotificationAction === 'function') {
        onNotificationAction(action, msg.notification);
      } else if (action === 'view_ar' || action === 'default') {
        onNotificationClick?.(msg.notification);
      }
    } else if (msg.type === 'SPRAYLAND_NOTIFICATION_CLICK' && msg.notification) {
      onNotificationClick?.(msg.notification);
    }
  };

  navigator.serviceWorker.addEventListener('message', handler);
  return () => {
    navigator.serviceWorker.removeEventListener('message', handler);
  };
}
