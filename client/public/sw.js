/* global self, clients */
// SPRAY.LAND Service Worker — handles background W3C Web Push & active-tab notification routing.

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

function buildNotificationOptions(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const id = String(data.id || data.tag || '');
  const tag = String(data.tag || id || `sprayland-${Date.now()}`);
  const relativeUrl = String(data.relativeUrl || '/?openNotifications=1');
  const url = String(data.url || relativeUrl);

  return {
    title: String(data.title || 'SPRAY.LAND'),
    options: {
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
        category: String(data.category || 'land_activity'),
        severity: String(data.severity || 'info'),
        actionType: String(data.actionType || ''),
        actionLabel: String(data.actionLabel || ''),
        parcelId: String(data.parcelId || ''),
        sculptureId: String(data.sculptureId || ''),
        title: String(data.title || 'SPRAY.LAND'),
        message: String(data.body || data.message || ''),
        meta: data.meta && typeof data.meta === 'object' ? data.meta : {}
      }
    }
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
      // Inform any open SPRAY.LAND tabs so foreground polling never shows a duplicate popup.
      try {
        const openClients = await clients.matchAll({
          type: 'window',
          includeUncontrolled: true
        });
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
      await self.registration.showNotification(title, options);
    })()
  );
});

self.addEventListener('message', (event) => {
  const msg = event?.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'SHOW_NOTIFICATION' && msg.notification) {
    const { title, options } = buildNotificationOptions(msg.notification);
    event.waitUntil(self.registration.showNotification(title, options));
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification?.data && typeof event.notification.data === 'object'
    ? event.notification.data
    : {};
  const relativeUrl = String(data.relativeUrl || '/?openNotifications=1');
  const targetUrl = String(data.url || new URL(relativeUrl, self.location.origin).href);

  event.waitUntil(
    (async () => {
      const windowClients = await clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      const sameOriginClient =
        windowClients.find((c) => {
          try {
            return new URL(c.url).origin === self.location.origin && c.focused;
          } catch {
            return false;
          }
        }) ||
        windowClients.find((c) => {
          try {
            return new URL(c.url).origin === self.location.origin;
          } catch {
            return false;
          }
        });

      if (sameOriginClient) {
        if (typeof sameOriginClient.focus === 'function') {
          await sameOriginClient.focus().catch(() => {});
        }
        sameOriginClient.postMessage({
          type: 'SPRAYLAND_NOTIFICATION_CLICK',
          notification: data
        });
        return;
      }

      if (typeof clients.openWindow === 'function') {
        await clients.openWindow(targetUrl);
      }
    })()
  );
});
