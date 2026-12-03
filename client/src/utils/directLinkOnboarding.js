import { parseParcelParamFromLocation } from '../../../shared/landVolume.mjs';
import { parseProfileParamFromLocation } from '../../../shared/profileRules.mjs';

export const DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS = 30_000;
export const ENGAGEMENT_IDLE_WINDOW_MS = 30_000;

const KNOWN_IN_APP_WEBVIEW_RE =
  /Twitter|XAndroid|TwitterAndroid|Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|TikTok|BytedanceWebview|musical_ly|LinkedInApp|Snapchat|Reddit|Barcelona|Line\/|MicroMessenger|KAKAOTALK|Pinterest|Telegram|Discord|Slack|WhatsApp|GSA\/|WebView|\bwv\b|;\s*wv\)/i;

const IOS_DEVICE_RE = /iPhone|iPad|iPod/i;
const IOS_WKWEBVIEW_BUILD_RE = /AppleWebKit\/[\d.]+.*Mobile\/[0-9A-Z]+/i;
const IOS_NATIVE_BROWSER_RE = /Safari\/|CriOS\/|FxiOS\/|EdgiOS\/|OPiOS\/|DuckDuckGo\/|Brave/i;

/**
 * Returns true when running inside an embedded social / app WebView (e.g. X/Twitter,
 * Instagram, Facebook, TikTok, LinkedIn, Threads, Android WebView, iOS WKWebView)
 * rather than a standalone native browser (Safari, Chrome, Firefox, Edge, Samsung Internet).
 *
 * @param {string} [userAgent]
 * @returns {boolean}
 */
export function isInAppBrowser(userAgent) {
  const ua = String(
    userAgent !== undefined
      ? userAgent
      : typeof navigator !== 'undefined'
      ? navigator.userAgent || ''
      : ''
  ).trim();
  if (!ua) return false;
  if (KNOWN_IN_APP_WEBVIEW_RE.test(ua)) {
    return true;
  }
  if (
    IOS_DEVICE_RE.test(ua) &&
    IOS_WKWEBVIEW_BUILD_RE.test(ua) &&
    !IOS_NATIVE_BROWSER_RE.test(ua)
  ) {
    return true;
  }
  return false;
}

/**
 * Returns true when running in a full standalone/native browser (not an embedded app WebView).
 *
 * @param {string} [userAgent]
 * @returns {boolean}
 */
export function isNativeBrowser(userAgent) {
  return !isInAppBrowser(userAgent);
}

/**
 * Parses whether the current URL is a direct shared link to a Land, a 3D Sculpture/Model,
 * or a Public Profile.
 *
 * @param {string} [search]
 * @param {string} [pathname]
 */
export function parseDirectLinkTarget(search, pathname) {
  const rawSearch =
    search !== undefined
      ? String(search || '')
      : typeof window !== 'undefined'
      ? String(window.location?.search || '')
      : '';
  const rawPathname =
    pathname !== undefined
      ? String(pathname || '')
      : typeof window !== 'undefined'
      ? String(window.location?.pathname || '')
      : '';

  let sculptureId = '';
  let directions = false;
  let focus = false;
  try {
    const sp = new URLSearchParams(rawSearch);
    sculptureId = String(sp.get('sculpture') || '').trim();
    const dirParam = String(sp.get('directions') || sp.get('nav') || '').trim().toLowerCase();
    directions = dirParam === '1' || dirParam === 'true' || dirParam === 'ar';
    const focusParam = String(sp.get('focus') || '').trim().toLowerCase();
    focus = focusParam === '1' || focusParam === 'true' || focusParam === 'map';
  } catch {
    sculptureId = '';
    directions = false;
    focus = false;
  }
  if (!sculptureId) {
    const scPathMatch = rawPathname.match(/\/share\/sculpture\/([^/?#]+)\/?$/i);
    if (scPathMatch) {
      sculptureId = decodeURIComponent(scPathMatch[1]).trim();
    }
  }

  let parsedParcel = parseParcelParamFromLocation(rawSearch, rawPathname);
  if (!parsedParcel.parcelId && !parsedParcel.slug) {
    const landShareMatch = rawPathname.match(/\/share\/land\/([^/?#]+)\/?$/i);
    if (landShareMatch) {
      const token = decodeURIComponent(landShareMatch[1]).trim();
      if (/^GLAND-[0-9A-Z]{6,10}$/i.test(token)) {
        parsedParcel = { parcelId: token.toUpperCase(), slug: '' };
      } else if (token) {
        parsedParcel = { parcelId: '', slug: token.toLowerCase() };
      }
    }
  }

  const profileHandle = parseProfileParamFromLocation(rawSearch) || '';

  const kind = sculptureId
    ? 'sculpture'
    : parsedParcel.parcelId || parsedParcel.slug
    ? 'land'
    : profileHandle
    ? 'profile'
    : null;

  return {
    isDirectLink: Boolean(kind),
    kind,
    parcelId: parsedParcel.parcelId || '',
    slug: parsedParcel.slug || '',
    sculptureId,
    profileHandle,
    directions,
    focus
  };
}

/**
 * Policy for direct-link onboarding:
 *  - NEVER block the initial view of a shared land or 3D model (`showImmediately` is always `false`).
 *  - In embedded in-app browsers (X/Twitter, Instagram, TikTok, etc.), keep the 3D preview clean
 *    and never interrupt with onboarding.
 *  - In native browsers (Safari, Chrome, Firefox, Edge, Desktop) when the visitor is not signed in
 *    and hasn't dismissed onboarding yet, schedule onboarding after 30 seconds of active engagement
 *    with the site or 3D model/land.
 *
 * @param {{
 *   isDirectLink?: boolean,
 *   isLoggedIn?: boolean,
 *   hasSeenIntro?: boolean,
 *   userAgent?: string
 * }} [options]
 */
export function shouldDeferDirectLinkOnboarding({
  isDirectLink = false,
  isLoggedIn = false,
  hasSeenIntro = false,
  userAgent
} = {}) {
  if (!isDirectLink || isLoggedIn || hasSeenIntro) {
    return {
      showImmediately: false,
      scheduleAfterEngagement: false,
      reason: 'not_eligible'
    };
  }
  if (isInAppBrowser(userAgent)) {
    return {
      showImmediately: false,
      scheduleAfterEngagement: false,
      reason: 'in_app_browser'
    };
  }
  return {
    showImmediately: false,
    scheduleAfterEngagement: true,
    reason: 'native_browser_after_30s_engagement'
  };
}

/**
 * Tracks active visible engagement with the site / 3D model / land (pointer, touch, drag,
 * wheel, click, scroll, keyboard) and fires `onComplete()` once the visitor has engaged for
 * `thresholdMs` (default 30,000 ms = 30 seconds).
 *
 * Pauses automatically when the tab is hidden or if the visitor hasn't interacted yet.
 *
 * @param {{
 *   targetWindow?: Window | any,
 *   targetDocument?: Document | any,
 *   thresholdMs?: number,
 *   idleWindowMs?: number,
 *   tickMs?: number,
 *   nowFn?: () => number,
 *   onComplete?: () => void
 * }} [options]
 */
export function createEngagementTimer({
  targetWindow = typeof window !== 'undefined' ? window : null,
  targetDocument = typeof document !== 'undefined' ? document : null,
  thresholdMs = DIRECT_LINK_ONBOARDING_ENGAGEMENT_MS,
  idleWindowMs = ENGAGEMENT_IDLE_WINDOW_MS,
  tickMs = 0,
  nowFn = () => Date.now(),
  onComplete = null
} = {}) {
  const safeThreshold = Math.max(0, Number(thresholdMs) || 0);
  const safeIdle = Math.max(1000, Number(idleWindowMs) || ENGAGEMENT_IDLE_WINDOW_MS);
  const defaultTick =
    safeThreshold > 0 && safeThreshold < 1000 ? Math.max(25, Math.floor(safeThreshold / 4)) : 250;
  const safeTick = Math.max(25, Number(tickMs || defaultTick));

  let running = false;
  let completed = false;
  let engaged = false;
  let engagedMs = 0;
  let lastInteractionAt = 0;
  let lastTickAt = 0;
  let lastMoveRecordAt = 0;
  let intervalId = null;

  const isVisible = () => !targetDocument || targetDocument.visibilityState !== 'hidden';

  const recordEngagement = (isMoveEvent = false) => {
    if (!running || completed || !isVisible()) return;
    const now = nowFn();
    if (isMoveEvent && now - lastMoveRecordAt < 400) return;
    if (isMoveEvent) lastMoveRecordAt = now;
    if (!engaged) {
      engaged = true;
      lastTickAt = now;
    }
    lastInteractionAt = now;
  };

  const onImmediateInteraction = () => recordEngagement(false);
  const onMoveInteraction = () => recordEngagement(true);
  const onVisibilityChange = () => {
    if (!running || completed) return;
    lastTickAt = nowFn();
  };

  const tick = () => {
    if (!running || completed) return;
    const now = nowFn();
    const delta = Math.max(0, Math.min(2000, now - (lastTickAt || now)));
    lastTickAt = now;

    if (!engaged || !isVisible()) return;
    if (now - lastInteractionAt > safeIdle) return;

    engagedMs += delta;
    if (engagedMs >= safeThreshold) {
      completed = true;
      stop();
      onComplete?.();
    }
  };

  const immediateEvents = ['pointerdown', 'touchstart', 'wheel', 'click', 'keydown', 'scroll'];
  const moveEvents = ['pointermove', 'touchmove'];

  function start() {
    if (running || completed) return;
    running = true;
    lastTickAt = nowFn();
    if (targetWindow?.addEventListener) {
      for (const evt of immediateEvents) {
        targetWindow.addEventListener(evt, onImmediateInteraction, {
          passive: true,
          capture: true
        });
      }
      for (const evt of moveEvents) {
        targetWindow.addEventListener(evt, onMoveInteraction, {
          passive: true,
          capture: true
        });
      }
    }
    if (targetDocument?.addEventListener) {
      targetDocument.addEventListener('visibilitychange', onVisibilityChange);
    }
    intervalId = setInterval(tick, safeTick);
  }

  function stop() {
    if (!running && intervalId === null) return;
    running = false;
    if (intervalId !== null) {
      clearInterval(intervalId);
      intervalId = null;
    }
    if (targetWindow?.removeEventListener) {
      for (const evt of immediateEvents) {
        targetWindow.removeEventListener(evt, onImmediateInteraction, { capture: true });
      }
      for (const evt of moveEvents) {
        targetWindow.removeEventListener(evt, onMoveInteraction, { capture: true });
      }
    }
    if (targetDocument?.removeEventListener) {
      targetDocument.removeEventListener('visibilitychange', onVisibilityChange);
    }
  }

  return {
    start,
    stop,
    tick,
    recordEngagement,
    getEngagedMs: () => engagedMs,
    hasEngaged: () => engaged,
    isCompleted: () => completed
  };
}
