/**
 * Schedules a 30-second follow-up notification whenever an action encounters a brief
 * busy/temporary error so users never see technical jargon and get a 1-tap "Retry Now"
 * notification when the retry window opens.
 */

export const DEFAULT_RETRY_REMINDER_DELAY_MS = 30000;

const STORE_KEY = '__spraylandRetryReminderStore';
const store =
  (globalThis[STORE_KEY] =
    globalThis[STORE_KEY] || {
      scheduledByKey: new Map(),
      activeNotifsById: new Map(),
      listeners: new Set()
    });

/** @type {Map<string, { id: string, key: string, timerId: any, fireAtMs: number, entry: any }>} */
const scheduledByKey = store.scheduledByKey;

/** @type {Map<string, any>} */
const activeNotifsById = store.activeNotifsById;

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

export function subscribeRetryNotifications(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getActiveRetryNotifications() {
  return Array.from(activeNotifsById.values()).sort(
    (a, b) => Number(b.readyAtMs || 0) - Number(a.readyAtMs || 0)
  );
}

export function getScheduledRetryReminderCount() {
  return scheduledByKey.size;
}

export function cancelRetryNotification(key = '') {
  const cleanKey = String(key || '').trim();
  if (!cleanKey) return false;
  let changed = false;
  const pending = scheduledByKey.get(cleanKey);
  if (pending) {
    try {
      clearTimeout(pending.timerId);
    } catch {
      // ignore
    }
    scheduledByKey.delete(cleanKey);
    changed = true;
  }
  const activeId = `retry-reminder:${cleanKey}`;
  if (activeNotifsById.delete(activeId)) {
    changed = true;
  }
  if (changed) emitChange();
  return changed;
}

export function dismissRetryNotification(id = '') {
  const cleanId = String(id || '').trim();
  if (!cleanId) return false;
  if (activeNotifsById.delete(cleanId)) {
    emitChange();
    return true;
  }
  return false;
}

/**
 * Schedules a retry notification that becomes live in Inbox after `delayMs` (default 30s).
 * Deduplicates by `key` so repeated taps reset the timer instead of spamming duplicates.
 */
export function scheduleRetryNotification({
  key,
  actionTitle = 'your action',
  actionLabel = 'Retry Now',
  message = '',
  delayMs = DEFAULT_RETRY_REMINDER_DELAY_MS,
  onRetry = null,
  parcelId = '',
  requestId = ''
} = {}) {
  const cleanKey = String(key || requestId || actionTitle || 'action').trim();
  if (!cleanKey) return null;

  // Replace any prior pending timer or stale ready card for the same key
  const existing = scheduledByKey.get(cleanKey);
  if (existing) {
    try {
      clearTimeout(existing.timerId);
    } catch {
      // ignore
    }
    scheduledByKey.delete(cleanKey);
  }
  const id = `retry-reminder:${cleanKey}`;
  activeNotifsById.delete(id);

  const safeDelay = Math.max(0, Number.isFinite(Number(delayMs)) ? Number(delayMs) : DEFAULT_RETRY_REMINDER_DELAY_MS);
  const fireAtMs = Date.now() + safeDelay;
  const cleanTitle = String(actionTitle || 'your action').trim();
  const cleanMessage =
    String(message || '').trim() ||
    `Ready to try "${cleanTitle}" again. Tap Retry Now below.`;

  const baseEntry = {
    id,
    key: cleanKey,
    isRetryReminder: true,
    read: false,
    category: 'land_activity',
    severity: 'action',
    title: `🔄 Try again: ${cleanTitle}`,
    message: cleanMessage,
    parcelId: String(parcelId || ''),
    actionType: 'retry_scheduled_action',
    actionLabel: String(actionLabel || 'Retry Now'),
    onRetry: typeof onRetry === 'function' ? onRetry : null,
    meta: {
      retryKey: cleanKey,
      requestId: String(requestId || ''),
      delayMs: safeDelay
    }
  };

  const timerId = setTimeout(() => {
    scheduledByKey.delete(cleanKey);
    const nowIso = new Date().toISOString();
    activeNotifsById.set(id, {
      ...baseEntry,
      readyAtMs: Date.now(),
      createdAt: nowIso
    });
    emitChange();
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      try {
        window.dispatchEvent(
          new window.CustomEvent('sprayland:retry-reminder-ready', {
            detail: { id, key: cleanKey, title: baseEntry.title }
          })
        );
      } catch {
        // ignore
      }
    }
  }, safeDelay);

  if (typeof timerId?.unref === 'function') {
    timerId.unref();
  }

  scheduledByKey.set(cleanKey, { id, key: cleanKey, timerId, fireAtMs, entry: baseEntry });
  emitChange();
  return { id, key: cleanKey, fireAtMs };
}

export async function triggerRetryNotificationAction(id = '') {
  const cleanId = String(id || '').trim();
  const entry = activeNotifsById.get(cleanId);
  if (!entry) return false;
  activeNotifsById.delete(cleanId);
  emitChange();
  if (typeof entry.onRetry === 'function') {
    await entry.onRetry();
    return true;
  }
  return false;
}

export function clearAllActiveRetryNotifications() {
  if (activeNotifsById.size === 0) return;
  activeNotifsById.clear();
  emitChange();
}

export function resetRetryRemindersForTest() {
  for (const item of scheduledByKey.values()) {
    try {
      clearTimeout(item.timerId);
    } catch {
      // ignore
    }
  }
  scheduledByKey.clear();
  activeNotifsById.clear();
  emitChange();
}
