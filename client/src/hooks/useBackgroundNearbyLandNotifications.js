import { useCallback, useEffect, useRef } from 'react';
import { api } from '../utils/api.js';
import {
  forwardBellNotificationToBrowser,
  getBrowserNotificationPermission,
  subscribeServiceWorkerNotificationEvents
} from '../utils/browserNotifications.js';
import {
  buildNearbyLandNotificationPayload,
  buildNearbyLandNotificationTag,
  claimNearbyLandNotificationSlot,
  createViewPresenceTracker,
  dismissMatchingOsNearbyNotifications,
  NEARBY_LAND_NOTIFY_RADIUS_M,
  normalizeNearbyParcelId,
  pickNearbyLandForNotification,
  readHudSeenNearbyLands,
  readNearbyNotifLedger,
  recordHudSeenNearbyLands,
  recordNearbyLandDismissed
} from '../utils/nearbyLandNotifications.js';
import {
  consumePendingStarParcel,
  emitStarredLandsUpdated,
  savePendingStarParcel,
  subscribeStarredLandsUpdated
} from '../utils/starredLands.js';

const BACKGROUND_GEO_POLL_MS = 45 * 1000;

/**
 * Coordinates cross-tab/multi-view active presence tracking, HUD-visible land suppression,
 * background nearby-land notifications with `See AR Land` / `★ Star` / `Dismiss` actions,
 * Service Worker notification action handling, and `/?view=ar` + `/?star=1` deep links.
 */
export function useBackgroundNearbyLandNotifications({
  user = null,
  viewKind = 'mobile',
  location = null,
  locationPermission = 'prompt',
  parcels = [],
  hudVisibleParcelIds = null,
  openViewCount = 1,
  unitSystem = 'imperial',
  enableBackgroundAlerts = false,
  refreshLocation = null,
  onViewArLand = null,
  onRequireSignIn = null,
  onToast = null
} = {}) {
  const trackerRef = useRef(null);
  const starredSetRef = useRef(new Set());
  const userRef = useRef(user);
  userRef.current = user;
  const locationRef = useRef(location);
  locationRef.current = location;
  const parcelsRef = useRef(parcels);
  parcelsRef.current = parcels;
  const hudVisibleRef = useRef(new Set());
  const unitSystemRef = useRef(unitSystem);
  unitSystemRef.current = unitSystem;
  const onViewArLandRef = useRef(onViewArLand);
  onViewArLandRef.current = onViewArLand;
  const onRequireSignInRef = useRef(onRequireSignIn);
  onRequireSignInRef.current = onRequireSignIn;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const refreshLocationRef = useRef(refreshLocation);
  refreshLocationRef.current = refreshLocation;
  const handledUrlParamsRef = useRef(false);

  const hudVisibleKey =
    hudVisibleParcelIds instanceof Set
      ? [...hudVisibleParcelIds].sort().join(',')
      : Array.isArray(hudVisibleParcelIds)
        ? hudVisibleParcelIds.map(normalizeNearbyParcelId).filter(Boolean).sort().join(',')
        : '';

  useEffect(() => {
    const nextSet = new Set(hudVisibleKey ? hudVisibleKey.split(',') : []);
    hudVisibleRef.current = nextSet;
    if (nextSet.size === 0 || typeof document === 'undefined') return;
    if (document.visibilityState === 'visible') {
      recordHudSeenNearbyLands(nextSet);
      dismissMatchingOsNearbyNotifications(nextSet).catch(() => {});
    }
  }, [hudVisibleKey]);

  const starLandFromNotification = useCallback(
    async ({ parcelId = '', displayName = '', source = 'notification' } = {}) => {
      const cleanId = normalizeNearbyParcelId(parcelId);
      if (!cleanId) return { ok: false, reason: 'missing-parcel' };
      const label = String(displayName || '').trim() || cleanId;
      recordNearbyLandDismissed(cleanId);

      if (!userRef.current?.id) {
        savePendingStarParcel({ parcelId: cleanId, displayName: label, source });
        try {
          window.focus?.();
        } catch {
          // ignore
        }
        onRequireSignInRef.current?.();
        onToastRef.current?.(`Sign in to star ${label} to your profile.`);
        return { ok: false, reason: 'auth-required' };
      }

      if (typeof api.starLand !== 'function') {
        return { ok: false, reason: 'unsupported' };
      }

      try {
        const res = await api.starLand(cleanId, { source });
        const nextIds = Array.isArray(res?.parcelIds)
          ? res.parcelIds.map(normalizeNearbyParcelId)
          : [...starredSetRef.current, cleanId];
        starredSetRef.current = new Set(nextIds);
        emitStarredLandsUpdated({
          items: res?.items || null,
          parcelIds: nextIds,
          parcelId: cleanId,
          starred: true
        });
        const resolvedName = res?.item?.displayName || label;
        onToastRef.current?.(`★ Starred ${resolvedName} on your profile.`);
        if (
          typeof document !== 'undefined' &&
          document.visibilityState === 'hidden' &&
          getBrowserNotificationPermission() === 'granted'
        ) {
          forwardBellNotificationToBrowser(
            {
              id: `${buildNearbyLandNotificationTag(cleanId)}:starred`,
              tag: buildNearbyLandNotificationTag(cleanId),
              category: 'nearby_land_starred',
              actionType: 'open_ar_land',
              parcelId: cleanId,
              displayName: resolvedName,
              title: `★ Starred ${resolvedName}`,
              message: 'Bookmarked on your public SPRAY.LAND profile.',
              actions: [{ action: 'view_ar', title: 'See AR Land' }]
            },
            { force: true }
          ).catch(() => {});
        }
        return { ok: true, parcelId: cleanId, item: res?.item || null };
      } catch (err) {
        onToastRef.current?.(err?.message || `Could not star ${label}.`);
        return { ok: false, reason: 'error', error: err };
      }
    },
    []
  );

  const evaluateAndNotifyNearby = useCallback(() => {
    if (!enableBackgroundAlerts) return false;
    if (getBrowserNotificationPermission() !== 'granted') return false;
    const tracker = trackerRef.current;
    if (!tracker) return false;
    const eligibility = tracker.getEligibility();
    if (!eligibility.allowed) return false;

    const match = pickNearbyLandForNotification({
      location: locationRef.current,
      parcels: parcelsRef.current,
      radiusMeters: NEARBY_LAND_NOTIFY_RADIUS_M,
      hudVisibleIds: hudVisibleRef.current,
      hudSeenMap: readHudSeenNearbyLands(),
      ledger: readNearbyNotifLedger(),
      starredParcelIds: starredSetRef.current
    });
    if (!match) return false;
    if (!claimNearbyLandNotificationSlot(match.parcelId, tracker.tabId)) {
      return false;
    }

    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://spray.land';
    const payload = buildNearbyLandNotificationPayload({
      parcel: match.parcel,
      parcelId: match.parcelId,
      displayName: match.displayName,
      distanceMeters: match.distanceMeters,
      isStarred: match.isStarred,
      unitSystem: unitSystemRef.current,
      origin
    });
    if (!payload) return false;

    forwardBellNotificationToBrowser(payload, {
      force: true,
      onClick: () => {
        onViewArLandRef.current?.(match.parcelId, payload);
      }
    }).catch(() => {});
    return true;
  }, [enableBackgroundAlerts]);

  // Register cross-tab/multi-view active presence tracker for both Mobile and Desktop shells
  useEffect(() => {
    const tracker = createViewPresenceTracker({
      viewKind,
      getOpenViewCount: () => openViewCount,
      onStateChange: (elig) => {
        if (elig.allowed) {
          evaluateAndNotifyNearby();
        } else if (
          typeof document !== 'undefined' &&
          document.visibilityState === 'visible' &&
          hudVisibleRef.current.size > 0
        ) {
          recordHudSeenNearbyLands(hudVisibleRef.current);
          dismissMatchingOsNearbyNotifications(hudVisibleRef.current).catch(() => {});
        }
      }
    });
    trackerRef.current = tracker;
    return () => {
      tracker.destroy();
      trackerRef.current = null;
    };
    // openViewCount is synchronized separately below so tab heartbeat stays stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKind, evaluateAndNotifyNearby]);

  useEffect(() => {
    trackerRef.current?.setOpenViewCount(openViewCount);
  }, [openViewCount]);

  // Keep local starred-ID set loaded & synced across tabs/modals
  const userId = user?.id || '';
  useEffect(() => {
    let active = true;
    if (!userId) {
      starredSetRef.current = new Set();
      return () => {
        active = false;
      };
    }
    if (typeof api.getStarredLands === 'function') {
      api
        .getStarredLands()
        .then((res) => {
          if (!active) return;
          const ids = Array.isArray(res?.parcelIds)
            ? res.parcelIds
            : Array.isArray(res?.items)
              ? res.items.map((i) => i?.parcelId)
              : [];
          starredSetRef.current = new Set(ids.map(normalizeNearbyParcelId).filter(Boolean));
        })
        .catch(() => {});
    }
    // Fulfill any star action deferred while prompting the user to sign in
    const pending = consumePendingStarParcel();
    if (pending?.parcelId) {
      starLandFromNotification(pending).catch(() => {});
    }
    return () => {
      active = false;
    };
  }, [userId, starLandFromNotification]);

  useEffect(() => {
    return subscribeStarredLandsUpdated((detail) => {
      if (Array.isArray(detail?.parcelIds)) {
        starredSetRef.current = new Set(detail.parcelIds.map(normalizeNearbyParcelId).filter(Boolean));
      } else if (detail?.parcelId && typeof detail?.starred === 'boolean') {
        const next = new Set(starredSetRef.current);
        if (detail.starred) next.add(normalizeNearbyParcelId(detail.parcelId));
        else next.delete(normalizeNearbyParcelId(detail.parcelId));
        starredSetRef.current = next;
      }
    });
  }, []);

  // Re-evaluate nearby background notification whenever location or nearby parcels update
  const locLat = location?.lat;
  const locLng = location?.lng;
  const parcelCount = Array.isArray(parcels) ? parcels.length : 0;
  useEffect(() => {
    if (!enableBackgroundAlerts || !Number.isFinite(Number(locLat)) || !Number.isFinite(Number(locLng))) {
      return;
    }
    evaluateAndNotifyNearby();
  }, [enableBackgroundAlerts, locLat, locLng, parcelCount, hudVisibleKey, evaluateAndNotifyNearby]);

  // Gentle background geolocation refresh when already granted and tab is hidden
  useEffect(() => {
    if (!enableBackgroundAlerts || locationPermission !== 'granted' || typeof window === 'undefined') {
      return undefined;
    }
    const timer = window.setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return;
      if (getBrowserNotificationPermission() !== 'granted') return;
      const elig = trackerRef.current?.getEligibility();
      if (!elig?.allowed) return;
      refreshLocationRef.current?.({ notifyNearby: true, force: true });
    }, BACKGROUND_GEO_POLL_MS);
    return () => window.clearInterval(timer);
  }, [enableBackgroundAlerts, locationPermission]);

  // Handle Service Worker notification action buttons (`view_ar`, `star`, `dismiss`)
  useEffect(() => {
    return subscribeServiceWorkerNotificationEvents({
      onNotificationAction: (action, notifData) => {
        const parcelId = normalizeNearbyParcelId(notifData?.parcelId || notifData?.meta?.parcelId || '');
        if (!parcelId) return;
        const displayName = String(notifData?.displayName || notifData?.meta?.displayName || '').trim();
        if (action === 'dismiss') {
          recordNearbyLandDismissed(parcelId);
          return;
        }
        if (action === 'star') {
          starLandFromNotification({ parcelId, displayName, source: 'notification' }).catch(() => {});
          return;
        }
        if (action === 'view_ar' || action === 'default') {
          recordHudSeenNearbyLands([parcelId]);
          onViewArLandRef.current?.(parcelId, notifData);
        }
      }
    });
  }, [starLandFromNotification]);

  // Honor cold-start `/?parcel=<id>&star=1` and `/?parcel=<id>&view=ar` notification links once
  useEffect(() => {
    if (handledUrlParamsRef.current || typeof window === 'undefined') return;
    try {
      const params = new URLSearchParams(window.location.search || '');
      const parcelParam = normalizeNearbyParcelId(params.get('parcel') || params.get('land') || '');
      if (!parcelParam) return;
      const wantsStar = params.get('star') === '1';
      const wantsAr = params.get('view') === 'ar';
      if (!wantsStar && !wantsAr) return;
      handledUrlParamsRef.current = true;
      params.delete('star');
      params.delete('view');
      const nextSearch = params.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash || ''}`;
      window.history?.replaceState?.({}, '', nextUrl);
      if (wantsStar) {
        starLandFromNotification({ parcelId: parcelParam, source: 'notification' }).catch(() => {});
      } else if (wantsAr) {
        recordHudSeenNearbyLands([parcelParam]);
        onViewArLandRef.current?.(parcelParam, { parcelId: parcelParam, actionType: 'open_ar_land' });
      }
    } catch {
      // ignore malformed URL
    }
  }, [starLandFromNotification]);

  return {
    starLandFromNotification,
    evaluateAndNotifyNearby
  };
}
