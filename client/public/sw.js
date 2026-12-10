/* global self, clients */
// SPRAY.LAND Service Worker — handles background W3C Web Push & active-tab notification routing.

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function sanitizeActions(rawActions) {
  if (!Array.isArray(rawActions)) return [];
  const out = [];
  for (const item of rawActions) {
    if (!item || typeof item !== 'object') continue;
    const action = String(item.action || '').trim().slice(0, 32);
    const title = String(item.title || '').trim().slice(0, 48);
    if (!action || !title) continue;
    out.push({ action, title });
    if (out.length >= 3) break;
  }
  return out;
}

async function showNotificationSafe(title, options) {
  try {
    await self.registration.showNotification(title, options);
  } catch (err) {
    if (options && Array.isArray(options.actions) && options.actions.length > 0) {
      const fallbackOptions = { ...options };
      delete fallbackOptions.actions;
      await self.registration.showNotification(title, fallbackOptions);
      return;
    }
    throw err;
  }
}

function buildNotificationOptions(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const id = String(data.id || data.tag || '');
  const tag = String(data.tag || id || `sprayland-${Date.now()}`);
  const parcelId = String(data.parcelId || '');
  const relativeUrl = String(data.relativeUrl || '/?openNotifications=1');
  const url = String(data.url || relativeUrl);
  const arUrl = String(
    data.arUrl || (parcelId ? `/?parcel=${encodeURIComponent(parcelId)}&view=ar` : relativeUrl)
  );
  const starUrl = String(
    data.starUrl || (parcelId ? `/?parcel=${encodeURIComponent(parcelId)}&star=1` : relativeUrl)
  );
  const actions = sanitizeActions(data.actions);

  const options = {
    body: String(data.body || data.message || ''),
    icon: String(data.icon || '/icon-512.png'),
    badge: String(data.badge || '/favicon-32.png'),
    tag,
    renotify: false,
    silent: false,
    data: {
      id,
      tag,
      url,
      relativeUrl,
      arUrl,
      starUrl,
      category: String(data.category || 'land_activity'),
      severity: String(data.severity || 'info'),
      actionType: String(data.actionType || ''),
      actionLabel: String(data.actionLabel || ''),
      parcelId,
      displayName: String(data.displayName || data.meta?.displayName || ''),
      sculptureId: String(data.sculptureId || ''),
      title: String(data.title || 'SPRAY.LAND'),
      message: String(data.body || data.message || ''),
      meta: data.meta && typeof data.meta === 'object' ? data.meta : {}
    }
  };
  if (actions.length > 0) {
    options.actions = actions;
  }
  return {
    title: String(data.title || 'SPRAY.LAND'),
    options
  };
}

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    try {
      const txt = event.data ? event.data.text() : '';
      payload = { title: 'SPRAY.LAND', body: txt };
    } catch {
      payload = { title: 'SPRAY.LAND', body: 'You have a new notification.' };
    }
  }

  const { title, options } = buildNotificationOptions(payload);
  event.waitUntil(
    (async () => {
      let suppressNearby = false;
      // Inform any open SPRAY.LAND tabs so foreground polling never shows a duplicate popup.
      try {
        const openClients = await clients.matchAll({
          type: 'window',
          includeUncontrolled: true
        });
        const sameOriginClients = openClients.filter((c) => {
          try {
            return new URL(c.url).origin === self.location.origin;
          } catch {
            return false;
          }
        });
        if (options.data.category === 'nearby_land') {
          const anyVisible = sameOriginClients.some(
            (c) => c.visibilityState === 'visible' || c.focused
          );
          if (anyVisible || sameOriginClients.length >= 2) {
            suppressNearby = true;
          }
        }
        for (const client of openClients) {
          client.postMessage({
            type: 'SPRAYLAND_PUSH_DELIVERED',
            notificationId: options.data.id || options.tag,
            tag: options.tag
          });
        }
      } catch {
        // Non-fatal client broadcast failure
      }
      if (!suppressNearby) {
        await showNotificationSafe(title, options);
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  const msg = event?.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'SHOW_NOTIFICATION' && msg.notification) {
    const { title, options } = buildNotificationOptions(msg.notification);
    event.waitUntil(showNotificationSafe(title, options));
  }
});

async function getSameOriginWindowClients() {
  const windowClients = await clients.matchAll({
    type: 'window',
    includeUncontrolled: true
  });
  return windowClients.filter((c) => {
    try {
      return new URL(c.url).origin === self.location.origin;
    } catch {
      return false;
    }
  });
}

self.addEventListener('notificationclose', (event) => {
  const data =
    event.notification?.data && typeof event.notification.data === 'object'
      ? event.notification.data
      : {};
  if (data.category !== 'nearby_land' || !data.parcelId) return;
  event.waitUntil(
    (async () => {
      const sameOrigin = await getSameOriginWindowClients();
      for (const client of sameOrigin) {
        client.postMessage({
          type: 'SPRAYLAND_NOTIFICATION_ACTION',
          action: 'dismiss',
          notification: data
        });
      }
    })()
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const action = String(event.action || '').trim();
  const data =
    event.notification?.data && typeof event.notification.data === 'object'
      ? event.notification.data
      : {};
  const relativeUrl = String(data.relativeUrl || '/?openNotifications=1');
  const resolveHref = (raw) => {
    try {
      return new URL(String(raw || relativeUrl), self.location.origin).href;
    } catch {
      return new URL(relativeUrl, self.location.origin).href;
    }
  };

  event.waitUntil(
    (async () => {
      const sameOriginClients = await getSameOriginWindowClients();
      const primaryClient = sameOriginClients.find((c) => c.focused) || sameOriginClients[0] || null;

      if (action === 'dismiss') {
        for (const client of sameOriginClients) {
          client.postMessage({
            type: 'SPRAYLAND_NOTIFICATION_ACTION',
            action: 'dismiss',
            notification: data
          });
        }
        return;
      }

      if (action === 'star') {
        if (primaryClient) {
          primaryClient.postMessage({
            type: 'SPRAYLAND_NOTIFICATION_ACTION',
            action: 'star',
            notification: data
          });
          return;
        }
        if (typeof clients.openWindow === 'function') {
          await clients.openWindow(resolveHref(data.starUrl));
        }
        return;
      }

      if (primaryClient) {
        if (typeof primaryClient.focus === 'function') {
          await primaryClient.focus().catch(() => {});
        }
        if (action === 'view_ar' || data.category === 'nearby_land') {
          primaryClient.postMessage({
            type: 'SPRAYLAND_NOTIFICATION_ACTION',
            action: 'view_ar',
            notification: data
          });
        } else {
          primaryClient.postMessage({
            type: 'SPRAYLAND_NOTIFICATION_CLICK',
            notification: data
          });
        }
        return;
      }

      if (typeof clients.openWindow === 'function') {
        const dest = action === 'view_ar' ? resolveHref(data.arUrl) : resolveHref(data.url || relativeUrl);
        await clients.openWindow(dest);
      }
    })()
  );
});
