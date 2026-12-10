/**
 * Background nearby-land browser notification engine with strict anti-spam guards:
 *  1. Fires ONLY while the app is running in the background (never while on the main foreground view).
 *  2. Suppresses alerts whenever another tab/window of SPRAY.LAND is visible/focused, OR when the
 *     user is actively using more than one view/tab (or multiple open desktop workspace panels).
 *  3. Suppresses any land currently visible in the user's HUD (or shown there within the last 5 min),
 *     and filters matching nearby-land alerts out of the in-app notification inbox & closes stale OS tags.
 *  4. Shares cooldown, dismissal, and atomic single-winner claim state across tabs via localStorage.
 *  5. Builds rich notification payloads exposing three actions: See AR Land, Star (bookmark), Dismiss.
 */

import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { formatDistance } from './measurementUnits.js';

export const NEARBY_LAND_NOTIFY_RADIUS_M = 85;
export const NEARBY_LAND_COOLDOWN_MS = 45 * 60 * 1000; // 45 minutes
export const NEARBY_LAND_DISMISS_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours
export const NEARBY_LAND_HUD_SEEN_SUPPRESS_MS = 5 * 60 * 1000; // 5 minutes
export const VIEW_HEARTBEAT_INTERVAL_MS = 5000;
export const VIEW_STALE_MS = 18000;
export const MULTI_VIEW_ACTIVE_WINDOW_MS = 2 * 60 * 1000;

const ACTIVE_VIEWS_STORAGE_KEY = 'sprayland.activeViews.v1';
const ACTIVE_VIEWS_CHANNEL_NAME = 'sprayland.activeViews.v1';
const NEARBY_LEDGER_STORAGE_KEY = 'sprayland.nearbyNotifLedger.v1';
const HUD_SEEN_STORAGE_KEY = 'sprayland.nearbyHudSeen.v1';
const MAX_STORED_ENTRIES = 120;
const EARTH_RADIUS_M = 6371000;

export function normalizeNearbyParcelId(raw = '') {
  return String(raw || '').trim().toUpperCase();
}

export function buildNearbyLandNotificationTag(parcelId = '') {
  const clean = normalizeNearbyParcelId(parcelId);
  return clean ? `sprayland-nearby-${clean}` : '';
}

export function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const a1 = Number(lat1);
  const o1 = Number(lng1);
  const a2 = Number(lat2);
  const o2 = Number(lng2);
  if (![a1, o1, a2, o2].every(Number.isFinite)) return Infinity;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(a2 - a1);
  const dLng = toRad(o2 - o1);
  const sinLat = Math.sin(dLat * 0.5);
  const sinLng = Math.sin(dLng * 0.5);
  const h = sinLat * sinLat + Math.cos(toRad(a1)) * Math.cos(toRad(a2)) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function computeNearbyLandDistanceMeters(location, parcel) {
  if (!parcel || typeof parcel !== 'object') return Infinity;
  if (parcel.isInside) return 0;
  const direct = Number(parcel.distanceMeters);
  if (Number.isFinite(direct) && direct >= 0) return direct;
  const lat = Number(parcel.centerLat ?? parcel.lat);
  const lng = Number(parcel.centerLng ?? parcel.lng);
  if (!location || !Number.isFinite(lat) || !Number.isFinite(lng)) return Infinity;
  const centerDist = haversineDistanceMeters(location.lat, location.lng, lat, lng);
  if (!Number.isFinite(centerDist)) return Infinity;
  const w = Number(parcel.volume?.widthMeters ?? parcel.widthMeters ?? 0);
  const d = Number(parcel.volume?.depthMeters ?? parcel.depthMeters ?? 0);
  const halfFootprint = w > 0 || d > 0 ? Math.min(40, Math.hypot(w, d) * 0.5) : 0;
  return Math.max(0, centerDist - halfFootprint);
}

/**
 * Pure check deciding whether the current view is allowed to dispatch a background
 * nearby-land OS notification based on visibility, peer tabs/windows, and open views.
 *
 * @param {{
 *   currentTabId?: string,
 *   isCurrentVisible?: boolean,
 *   isCurrentFocused?: boolean,
 *   currentOpenViewCount?: number,
 *   currentActiveAt?: number,
 *   peerViews?: Array<{ id?: string, visible?: boolean, focused?: boolean, openViewCount?: number, activeAt?: number, updatedAt?: number }>,
 *   nowMs?: number
 * }} params
 * @returns {{ allowed: boolean, reason: string, aliveViewCount: number, recentlyActiveCount: number }}
 */
export function evaluateNearbyNotificationEligibility({
  currentTabId = '',
  isCurrentVisible = false,
  isCurrentFocused = false,
  currentOpenViewCount = 1,
  currentActiveAt = 0,
  peerViews = [],
  nowMs = Date.now()
} = {}) {
  const selfId = String(currentTabId || '');
  const alivePeers = (Array.isArray(peerViews) ? peerViews : []).filter(
    (v) =>
      v &&
      String(v.id || '') !== selfId &&
      Number.isFinite(Number(v.updatedAt)) &&
      nowMs - Number(v.updatedAt) <= VIEW_STALE_MS
  );
  const aliveViewCount = 1 + alivePeers.length;
  const selfRecentlyActive =
    Number(currentActiveAt || 0) > 0 && nowMs - Number(currentActiveAt) <= MULTI_VIEW_ACTIVE_WINDOW_MS;
  const activePeerCount = alivePeers.filter(
    (v) =>
      v.visible ||
      v.focused ||
      (Number(v.activeAt || 0) > 0 && nowMs - Number(v.activeAt) <= MULTI_VIEW_ACTIVE_WINDOW_MS)
  ).length;
  const recentlyActiveCount = (selfRecentlyActive || isCurrentVisible || isCurrentFocused ? 1 : 0) + activePeerCount;

  if (isCurrentVisible || isCurrentFocused) {
    return { allowed: false, reason: 'foreground-main-view', aliveViewCount, recentlyActiveCount };
  }
  if (alivePeers.some((v) => Boolean(v.visible || v.focused))) {
    return { allowed: false, reason: 'another-view-visible', aliveViewCount, recentlyActiveCount };
  }
  if (aliveViewCount >= 2 && recentlyActiveCount >= 2) {
    return { allowed: false, reason: 'multi-view-active', aliveViewCount, recentlyActiveCount };
  }
  if (Number(currentOpenViewCount || 1) >= 2 && selfRecentlyActive) {
    return { allowed: false, reason: 'multi-panel-active', aliveViewCount, recentlyActiveCount };
  }
  if (
    alivePeers.some(
      (v) =>
        Number(v.openViewCount || 1) >= 2 &&
        Number(v.activeAt || 0) > 0 &&
        nowMs - Number(v.activeAt) <= MULTI_VIEW_ACTIVE_WINDOW_MS
    )
  ) {
    return { allowed: false, reason: 'multi-panel-active', aliveViewCount, recentlyActiveCount };
  }

  return { allowed: true, reason: 'background-single-view', aliveViewCount, recentlyActiveCount };
}

/**
 * Collects uppercase parcel IDs currently rendered in the AR/map HUD so notifications
 * never duplicate lands the user is already seeing on screen.
 */
export function collectHudVisibleParcelIds({
  primaryCameraLand = null,
  activeInsideLand = null,
  immediateCameraLands = [],
  visibleCameraLands = [],
  arViewSession = null,
  visitingParcel = null,
  extraParcelIds = []
} = {}) {
  const out = new Set();
  const add = (candidate) => {
    const id = normalizeNearbyParcelId(
      typeof candidate === 'string'
        ? candidate
        : candidate?.parcelId || candidate?.parcel?.parcelId || ''
    );
    if (id) out.add(id);
  };
  add(primaryCameraLand);
  add(activeInsideLand);
  add(arViewSession?.parcel || arViewSession);
  add(visitingParcel);
  for (const item of Array.isArray(immediateCameraLands) ? immediateCameraLands : []) {
    add(item);
  }
  for (const item of Array.isArray(visibleCameraLands) ? visibleCameraLands : []) {
    add(item);
  }
  for (const id of Array.isArray(extraParcelIds) ? extraParcelIds : []) {
    add(id);
  }
  return out;
}

export function isParcelSuppressedByHud(
  parcelId,
  { hudVisibleIds = null, hudSeenMap = null, nowMs = Date.now() } = {}
) {
  const clean = normalizeNearbyParcelId(parcelId);
  if (!clean) return false;
  if (hudVisibleIds instanceof Set) {
    if (hudVisibleIds.has(clean)) return true;
  } else if (Array.isArray(hudVisibleIds)) {
    if (hudVisibleIds.some((id) => normalizeNearbyParcelId(id) === clean)) return true;
  }
  const seenAt = Number(hudSeenMap?.[clean] || 0);
  if (seenAt > 0 && nowMs - seenAt <= NEARBY_LAND_HUD_SEEN_SUPPRESS_MS) {
    return true;
  }
  return false;
}

/**
 * Selects the single closest nearby land eligible for a background notification.
 */
export function pickNearbyLandForNotification({
  location = null,
  parcels = [],
  radiusMeters = NEARBY_LAND_NOTIFY_RADIUS_M,
  hudVisibleIds = null,
  hudSeenMap = null,
  ledger = null,
  starredParcelIds = null,
  nowMs = Date.now()
} = {}) {
  if (!location || !Number.isFinite(Number(location.lat)) || !Number.isFinite(Number(location.lng))) {
    return null;
  }
  const list = Array.isArray(parcels) ? parcels : [];
  if (list.length === 0) return null;
  const maxRadius = Math.max(10, Number(radiusMeters) || NEARBY_LAND_NOTIFY_RADIUS_M);
  const starredSet = new Set(
    (starredParcelIds instanceof Set
      ? [...starredParcelIds]
      : Array.isArray(starredParcelIds)
        ? starredParcelIds
        : []
    ).map(normalizeNearbyParcelId)
  );

  let best = null;
  const seenParcels = new Set();
  for (const parcel of list) {
    const parcelId = normalizeNearbyParcelId(parcel?.parcelId);
    if (!parcelId || seenParcels.has(parcelId)) continue;
    seenParcels.add(parcelId);
    if (parcel.allowPublicAr === false || parcel.hidden) continue;

    const distanceMeters = computeNearbyLandDistanceMeters(location, parcel);
    if (!Number.isFinite(distanceMeters) || distanceMeters > maxRadius) continue;

    if (isParcelSuppressedByHud(parcelId, { hudVisibleIds, hudSeenMap, nowMs })) {
      continue;
    }

    const entry = ledger?.[parcelId];
    if (entry && typeof entry === 'object') {
      const dismissedAt = Number(entry.dismissedAt || 0);
      if (dismissedAt > 0 && nowMs - dismissedAt < NEARBY_LAND_DISMISS_COOLDOWN_MS) {
        continue;
      }
      const notifiedAt = Number(entry.notifiedAt || 0);
      if (notifiedAt > 0 && nowMs - notifiedAt < NEARBY_LAND_COOLDOWN_MS) {
        continue;
      }
    }

    if (!best || distanceMeters < best.distanceMeters) {
      best = {
        parcel,
        parcelId,
        displayName: resolveLandDisplayName(parcel, { defaultName: parcelId }),
        distanceMeters: Math.round(distanceMeters),
        isStarred: starredSet.has(parcelId)
      };
    }
  }
  return best;
}

/**
 * Builds the browser/Service Worker notification item for a nearby land with the three
 * explicit actions: See AR Land (`view_ar`), Star (`star`), and Dismiss (`dismiss`).
 */
export function buildNearbyLandNotificationPayload({
  parcel,
  parcelId: parcelIdOverride = '',
  displayName: displayNameOverride = '',
  distanceMeters = 0,
  isStarred = false,
  unitSystem = 'imperial',
  origin = 'https://spray.land'
} = {}) {
  const parcelId = normalizeNearbyParcelId(parcelIdOverride || parcel?.parcelId);
  if (!parcelId) return null;
  const cleanOrigin = String(origin || 'https://spray.land').replace(/\/+$/, '');
  const displayName =
    String(displayNameOverride || '').trim() ||
    resolveLandDisplayName(parcel || { parcelId }, { defaultName: parcelId });
  const distM = Math.max(0, Math.round(Number(distanceMeters) || 0));
  const distText =
    distM <= 5 ? 'right here' : `${formatDistance(distM, unitSystem, { compact: true })} away`;
  const artCount = Math.max(0, Number(parcel?.sculptureCount ?? parcel?.sculptures?.length ?? 0));
  const artClause =
    artCount > 0 ? ` · ${artCount} 3D artwork${artCount === 1 ? '' : 's'}` : '';
  const tag = buildNearbyLandNotificationTag(parcelId);
  const relativeUrl = `/?parcel=${encodeURIComponent(parcelId)}&view=ar`;
  const starRelativeUrl = `/?parcel=${encodeURIComponent(parcelId)}&star=1`;

  return {
    id: `${tag}:${Date.now()}`,
    tag,
    category: 'nearby_land',
    severity: 'info',
    actionType: 'open_ar_land',
    actionLabel: 'See AR Land',
    parcelId,
    displayName,
    title: `Near ${displayName}`,
    message: `You’re ${distText}${artClause}. See it in AR, star to bookmark, or dismiss.`,
    relativeUrl,
    url: `${cleanOrigin}${relativeUrl}`,
    arUrl: `${cleanOrigin}${relativeUrl}`,
    starUrl: `${cleanOrigin}${starRelativeUrl}`,
    actions: [
      { action: 'view_ar', title: 'See AR Land' },
      { action: 'star', title: isStarred ? '★ Starred' : '★ Star' },
      { action: 'dismiss', title: 'Dismiss' }
    ],
    meta: {
      parcelId,
      displayName,
      distanceMeters: distM,
      sculptureCount: artCount,
      isStarred: Boolean(isStarred)
    }
  };
}

/**
 * Filters out proximity/nearby-land notifications for any parcel the user already sees in the HUD.
 */
export function filterHudVisibleNearbyNotifications(items = [], hudVisibleParcelIds = null) {
  const list = Array.isArray(items) ? items : [];
  if (!hudVisibleParcelIds) return list;
  const visibleSet =
    hudVisibleParcelIds instanceof Set
      ? hudVisibleParcelIds
      : new Set(
          (Array.isArray(hudVisibleParcelIds) ? hudVisibleParcelIds : []).map(
            normalizeNearbyParcelId
          )
        );
  if (visibleSet.size === 0) return list;
  return list.filter((item) => {
    if (!item || typeof item !== 'object') return false;
    const isNearby =
      item.category === 'nearby_land' ||
      item.actionType === 'open_ar_land' ||
      item.meta?.isNearbyLandAlert === true;
    if (!isNearby) return true;
    const pid = normalizeNearbyParcelId(item.parcelId || item.meta?.parcelId || '');
    return !pid || !visibleSet.has(pid);
  });
}

function readJsonStorage(key, fallback = {}) {
  if (typeof window === 'undefined' || !window.localStorage) return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  if (typeof window === 'undefined' || !window.localStorage) return false;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function pruneMapByTimestamp(mapObj, getTs, maxAgeMs, nowMs) {
  const entries = Object.entries(mapObj || {}).filter(([, val]) => {
    const ts = Number(getTs(val) || 0);
    return ts > 0 && nowMs - ts <= maxAgeMs;
  });
  entries.sort((a, b) => Number(getTs(b[1]) || 0) - Number(getTs(a[1]) || 0));
  return Object.fromEntries(entries.slice(0, MAX_STORED_ENTRIES));
}

export function readHudSeenNearbyLands(nowMs = Date.now()) {
  const raw = readJsonStorage(HUD_SEEN_STORAGE_KEY, {});
  return pruneMapByTimestamp(raw, (ts) => ts, NEARBY_LAND_HUD_SEEN_SUPPRESS_MS, nowMs);
}

export function recordHudSeenNearbyLands(parcelIds, nowMs = Date.now()) {
  const ids = (parcelIds instanceof Set ? [...parcelIds] : Array.isArray(parcelIds) ? parcelIds : [parcelIds])
    .map(normalizeNearbyParcelId)
    .filter(Boolean);
  if (ids.length === 0) return readHudSeenNearbyLands(nowMs);
  const next = readHudSeenNearbyLands(nowMs);
  for (const id of ids) {
    next[id] = nowMs;
  }
  writeJsonStorage(HUD_SEEN_STORAGE_KEY, next);
  return next;
}

export function readNearbyNotifLedger(nowMs = Date.now()) {
  const raw = readJsonStorage(NEARBY_LEDGER_STORAGE_KEY, {});
  const maxAge = Math.max(NEARBY_LAND_COOLDOWN_MS, NEARBY_LAND_DISMISS_COOLDOWN_MS);
  return pruneMapByTimestamp(
    raw,
    (entry) => Math.max(Number(entry?.notifiedAt || 0), Number(entry?.dismissedAt || 0)),
    maxAge,
    nowMs
  );
}

export function recordNearbyLandDismissed(parcelId, nowMs = Date.now()) {
  const clean = normalizeNearbyParcelId(parcelId);
  if (!clean) return;
  const ledger = readNearbyNotifLedger(nowMs);
  const prev = ledger[clean] && typeof ledger[clean] === 'object' ? ledger[clean] : {};
  ledger[clean] = { ...prev, dismissedAt: nowMs };
  writeJsonStorage(NEARBY_LEDGER_STORAGE_KEY, ledger);
}

/**
 * Claims an exclusive cross-tab cooldown slot before issuing an OS nearby-land notification
 * so two background tabs receiving the same GPS update cannot double-fire.
 */
export function claimNearbyLandNotificationSlot(parcelId, tabId = 'tab', nowMs = Date.now()) {
  const clean = normalizeNearbyParcelId(parcelId);
  const owner = String(tabId || 'tab');
  if (!clean) return false;
  const ledger = readNearbyNotifLedger(nowMs);
  const prev = ledger[clean] && typeof ledger[clean] === 'object' ? ledger[clean] : null;
  if (prev) {
    if (Number(prev.dismissedAt || 0) > 0 && nowMs - Number(prev.dismissedAt) < NEARBY_LAND_DISMISS_COOLDOWN_MS) {
      return false;
    }
    if (Number(prev.notifiedAt || 0) > 0 && nowMs - Number(prev.notifiedAt) < NEARBY_LAND_COOLDOWN_MS) {
      return false;
    }
  }
  const nonce = `${owner}:${nowMs}:${Math.random().toString(36).slice(2, 7)}`;
  ledger[clean] = { ...(prev || {}), notifiedAt: nowMs, claimNonce: nonce };
  if (!writeJsonStorage(NEARBY_LEDGER_STORAGE_KEY, ledger)) {
    return true; // Private browsing without localStorage: rely on SW tag dedup
  }
  const verify = readJsonStorage(NEARBY_LEDGER_STORAGE_KEY, {});
  return verify?.[clean]?.claimNonce === nonce;
}

/**
 * Closes any lingering OS tray nearby-land notification for lands now shown in the HUD.
 */
export async function dismissMatchingOsNearbyNotifications(parcelIds) {
  if (
    typeof navigator === 'undefined' ||
    !('serviceWorker' in navigator) ||
    typeof navigator.serviceWorker?.getRegistration !== 'function'
  ) {
    return 0;
  }
  const ids = (parcelIds instanceof Set ? [...parcelIds] : Array.isArray(parcelIds) ? parcelIds : [parcelIds])
    .map(normalizeNearbyParcelId)
    .filter(Boolean);
  if (ids.length === 0) return 0;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg || typeof reg.getNotifications !== 'function') return 0;
    let closed = 0;
    for (const id of ids) {
      const tag = buildNearbyLandNotificationTag(id);
      const active = await reg.getNotifications({ tag }).catch(() => []);
      for (const notif of active || []) {
        try {
          notif.close();
          closed += 1;
        } catch {
          // ignore
        }
      }
    }
    return closed;
  } catch {
    return 0;
  }
}

/**
 * Maintains cross-tab/cross-window active-view heartbeats using `BroadcastChannel`
 * (when available) + `localStorage` so every tab knows whether any view is foreground
 * or whether the user is actively using multiple views simultaneously.
 */
export function createViewPresenceTracker({
  viewKind = 'mobile',
  getOpenViewCount = () => 1,
  onStateChange = null
} = {}) {
  const tabId = `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      tabId,
      setOpenViewCount: () => {},
      getEligibility: () => ({ allowed: false, reason: 'no-window', aliveViewCount: 0, recentlyActiveCount: 0 }),
      destroy: () => {}
    };
  }

  let openViewCount = Math.max(1, Number(getOpenViewCount?.() || 1));
  let lastActiveAt =
    document.visibilityState === 'visible' || document.hasFocus?.() ? Date.now() : 0;
  let lastActivityWriteAt = 0;
  const peerMap = new Map();
  let channel = null;

  const isVisible = () => document.visibilityState === 'visible';
  const isFocused = () => {
    try {
      return Boolean(document.hasFocus?.()) && isVisible();
    } catch {
      return isVisible();
    }
  };

  const buildSelfRecord = (nowMs = Date.now()) => ({
    id: tabId,
    viewKind: String(viewKind || 'mobile'),
    visible: isVisible(),
    focused: isFocused(),
    openViewCount: Math.max(1, Number(openViewCount || 1)),
    activeAt: lastActiveAt,
    updatedAt: nowMs
  });

  const syncStorage = (removing = false) => {
    const nowMs = Date.now();
    const stored = readJsonStorage(ACTIVE_VIEWS_STORAGE_KEY, {});
    const pruned = pruneMapByTimestamp(stored, (v) => v?.updatedAt, VIEW_STALE_MS, nowMs);
    if (removing) {
      delete pruned[tabId];
    } else {
      pruned[tabId] = buildSelfRecord(nowMs);
    }
    writeJsonStorage(ACTIVE_VIEWS_STORAGE_KEY, pruned);
    peerMap.clear();
    for (const [id, rec] of Object.entries(pruned)) {
      if (id !== tabId && rec && typeof rec === 'object') {
        peerMap.set(id, rec);
      }
    }
    if (channel) {
      try {
        channel.postMessage(
          removing ? { type: 'bye', id: tabId } : { type: 'heartbeat', record: pruned[tabId] }
        );
      } catch {
        // Ignore closed channel
      }
    }
  };

  const readAllPeers = (nowMs = Date.now()) => {
    const stored = readJsonStorage(ACTIVE_VIEWS_STORAGE_KEY, {});
    const merged = new Map();
    for (const [id, rec] of Object.entries(stored)) {
      if (id !== tabId && rec && nowMs - Number(rec.updatedAt || 0) <= VIEW_STALE_MS) {
        merged.set(id, rec);
      }
    }
    for (const [id, rec] of peerMap.entries()) {
      if (id !== tabId && rec && nowMs - Number(rec.updatedAt || 0) <= VIEW_STALE_MS) {
        const prev = merged.get(id);
        if (!prev || Number(rec.updatedAt || 0) >= Number(prev.updatedAt || 0)) {
          merged.set(id, rec);
        }
      }
    }
    return [...merged.values()];
  };

  const getEligibility = (nowMs = Date.now()) =>
    evaluateNearbyNotificationEligibility({
      currentTabId: tabId,
      isCurrentVisible: isVisible(),
      isCurrentFocused: isFocused(),
      currentOpenViewCount: openViewCount,
      currentActiveAt: lastActiveAt,
      peerViews: readAllPeers(nowMs),
      nowMs
    });

  const markActive = (forceWrite = false) => {
    const nowMs = Date.now();
    lastActiveAt = nowMs;
    if (forceWrite || nowMs - lastActivityWriteAt >= 2500) {
      lastActivityWriteAt = nowMs;
      syncStorage(false);
      onStateChange?.(getEligibility(nowMs));
    }
  };

  const handleVisibility = () => {
    const nowMs = Date.now();
    if (isVisible()) {
      lastActiveAt = nowMs;
      lastActivityWriteAt = nowMs;
    }
    syncStorage(false);
    onStateChange?.(getEligibility(nowMs));
  };

  const handleFocus = () => markActive(true);
  const handleBlur = () => {
    syncStorage(false);
    onStateChange?.(getEligibility(Date.now()));
  };
  const handleUserActivity = () => {
    if (isVisible()) markActive(false);
  };
  const handleStorage = (event) => {
    if (event.key !== ACTIVE_VIEWS_STORAGE_KEY) return;
    onStateChange?.(getEligibility(Date.now()));
  };
  const handleUnload = () => {
    syncStorage(true);
  };

  if (typeof window.BroadcastChannel === 'function') {
    try {
      channel = new window.BroadcastChannel(ACTIVE_VIEWS_CHANNEL_NAME);
      channel.onmessage = (event) => {
        const msg = event?.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'bye' && msg.id) {
          peerMap.delete(String(msg.id));
          onStateChange?.(getEligibility(Date.now()));
        } else if (msg.type === 'heartbeat' && msg.record?.id && msg.record.id !== tabId) {
          peerMap.set(String(msg.record.id), msg.record);
          onStateChange?.(getEligibility(Date.now()));
        }
      };
    } catch {
      channel = null;
    }
  }

  syncStorage(false);
  const timer = window.setInterval(() => syncStorage(false), VIEW_HEARTBEAT_INTERVAL_MS);

  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('focus', handleFocus, { passive: true });
  window.addEventListener('blur', handleBlur, { passive: true });
  window.addEventListener('pointerdown', handleUserActivity, { passive: true });
  window.addEventListener('keydown', handleUserActivity, { passive: true });
  window.addEventListener('touchstart', handleUserActivity, { passive: true });
  window.addEventListener('storage', handleStorage);
  window.addEventListener('pagehide', handleUnload);
  window.addEventListener('beforeunload', handleUnload);

  return {
    tabId,
    setOpenViewCount: (count) => {
      const next = Math.max(1, Number(count) || 1);
      if (next === openViewCount) return;
      openViewCount = next;
      if (isVisible()) lastActiveAt = Date.now();
      syncStorage(false);
    },
    getEligibility,
    destroy: () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('pointerdown', handleUserActivity);
      window.removeEventListener('keydown', handleUserActivity);
      window.removeEventListener('touchstart', handleUserActivity);
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('pagehide', handleUnload);
      window.removeEventListener('beforeunload', handleUnload);
      syncStorage(true);
      try {
        channel?.close?.();
      } catch {
        // ignore
      }
    }
  };
}
