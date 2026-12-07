/**
 * Cross-view synchronization for pending land/artwork signature requests.
 *
 * When a user approves or rejects a pending request from ANY surface
 * (floating PREVIEW label, PlotVisitView, LandManagementModal, MapView3D,
 * MobileMapSheet, SculptureModal, or NotificationCenter), dispatching
 * `notifyPendingRequestResolved` immediately removes the preview and clears
 * its bell notification across every mounted view without waiting on polls.
 */

export const PENDING_REQUEST_RESOLVED_EVENT = 'sprayland:pending-request-resolved';

/**
 * Delay (ms) before displaying the animated pending loader on a reject button.
 * Fast rejections (< 220ms) disappear cleanly without a distracting spinner flash;
 * slower rejections (>= 220ms) show the pending icon until the server responds.
 */
export const PENDING_REQUEST_SLOW_MS = 220;

export function notifyPendingRequestResolved({
  requestId = '',
  outcome = 'rejected',
  parcelId = '',
  sculptureId = '',
  notificationId = '',
  result = null
} = {}) {
  const cleanId = String(requestId || '').trim();
  if (!cleanId || typeof window === 'undefined') return false;
  try {
    window.dispatchEvent(
      new window.CustomEvent(PENDING_REQUEST_RESOLVED_EVENT, {
        detail: {
          requestId: cleanId,
          outcome: outcome === 'approved' ? 'approved' : 'rejected',
          parcelId: String(parcelId || '').trim(),
          sculptureId: String(sculptureId || '').trim(),
          notificationId: String(notificationId || '').trim(),
          result: result || null
        }
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function subscribePendingRequestResolved(listener) {
  if (typeof window === 'undefined' || typeof listener !== 'function') {
    return () => {};
  }
  const handler = (ev) => {
    const detail = ev?.detail;
    const requestId = String(detail?.requestId || '').trim();
    if (!requestId) return;
    listener({
      requestId,
      outcome: detail?.outcome === 'approved' ? 'approved' : 'rejected',
      parcelId: String(detail?.parcelId || '').trim(),
      sculptureId: String(detail?.sculptureId || '').trim(),
      notificationId: String(detail?.notificationId || '').trim(),
      result: detail?.result || null
    });
  };
  window.addEventListener(PENDING_REQUEST_RESOLVED_EVENT, handler);
  return () => {
    window.removeEventListener(PENDING_REQUEST_RESOLVED_EVENT, handler);
  };
}

/**
 * Starts a timer that invokes `onSlow()` only if an action takes at least `delayMs`.
 * Returns a safe idempotent `cancel()` callback for `finally` blocks.
 */
export function startSlowPendingTimer(onSlow, delayMs = PENDING_REQUEST_SLOW_MS) {
  if (typeof onSlow !== 'function') return () => {};
  const waitMs = Math.max(0, Number(delayMs) || 0);
  let active = true;
  const timerId = setTimeout(() => {
    if (!active) return;
    active = false;
    onSlow();
  }, waitMs);
  return () => {
    if (!active) return;
    active = false;
    clearTimeout(timerId);
  };
}
