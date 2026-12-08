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
  supersededRequestIds = [],
  result = null
} = {}) {
  const cleanId = String(requestId || '').trim();
  if (!cleanId || typeof window === 'undefined') return false;
  try {
    const normalizedOutcome = outcome === 'approved' ? 'approved' : 'rejected';
    window.dispatchEvent(
      new window.CustomEvent(PENDING_REQUEST_RESOLVED_EVENT, {
        detail: {
          requestId: cleanId,
          outcome: normalizedOutcome,
          parcelId: String(parcelId || '').trim(),
          sculptureId: String(sculptureId || '').trim(),
          notificationId: String(notificationId || '').trim(),
          result: result || null
        }
      })
    );
    const extras = Array.isArray(supersededRequestIds)
      ? supersededRequestIds
      : Array.isArray(result?.supersededRequestIds)
      ? result.supersededRequestIds
      : Array.isArray(result?.result?.supersededRequestIds)
      ? result.result.supersededRequestIds
      : [];
    for (const rawExtra of extras) {
      const extraId = String(rawExtra || '').trim();
      if (!extraId || extraId === cleanId) continue;
      window.dispatchEvent(
        new window.CustomEvent(PENDING_REQUEST_RESOLVED_EVENT, {
          detail: {
            requestId: extraId,
            outcome: 'rejected',
            parcelId: String(parcelId || '').trim(),
            sculptureId: String(sculptureId || '').trim(),
            notificationId: '',
            result: null
          }
        })
      );
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns `true` when an approve/reject API error means the signature request is no longer
 * pending (already expired, already executed/rejected/superseded, or deleted) so UI surfaces
 * should dismiss the stale card instead of trapping the user behind a Retry loop.
 */
export function isStaleResolvedSignatureError(err) {
  if (!err) return false;
  const status = Number(err?.status || err?.statusCode || err?.data?.status || 0);
  const code = String(err?.data?.code || err?.code || '').trim().toLowerCase();
  const msg = String(err?.data?.error || err?.message || '').trim().toLowerCase();
  if (
    code === 'signature_request_expired' ||
    code === 'signature_request_already_resolved'
  ) {
    return true;
  }
  if (status === 410) return true;
  if (status === 404 && /signature request not found/.test(msg)) return true;
  if (
    status === 409 &&
    /signature request is already (executed|rejected|expired|superseded|approved)/.test(msg)
  ) {
    return true;
  }
  return (
    /signature request has expired/.test(msg) ||
    /signature request is already (executed|rejected|expired|superseded|approved)/.test(msg)
  );
}

export function formatStaleSignatureClearedMessage(err) {
  const code = String(err?.data?.code || err?.code || '').trim().toLowerCase();
  const reqStatus = String(err?.data?.requestStatus || '').trim().toLowerCase();
  const msg = String(err?.data?.error || err?.message || '').trim().toLowerCase();
  if (code === 'signature_request_expired' || reqStatus === 'expired' || /expired/.test(msg)) {
    return 'Request already expired — cleared from your inbox.';
  }
  if (reqStatus === 'executed' || /already executed/.test(msg)) {
    return 'Request was already approved — cleared from your inbox.';
  }
  if (reqStatus === 'superseded' || /already superseded/.test(msg)) {
    return 'Duplicate request already handled — cleared from your inbox.';
  }
  if (reqStatus === 'rejected' || /already rejected/.test(msg)) {
    return 'Request was already rejected — cleared from your inbox.';
  }
  return 'Request is no longer pending — cleared from your inbox.';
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
