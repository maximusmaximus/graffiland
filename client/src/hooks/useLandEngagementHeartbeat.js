import { useEffect, useRef } from 'react';
import { api } from '../utils/api.js';

const HEARTBEAT_INTERVAL_MS = 15000;
const MAX_CLIENT_SESSION_MS = 30 * 60 * 1000;

function createVisitSessionId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 32);
    }
  } catch {
    // Fallback below
  }
  return `vs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Visibility-gated dwell-time & visit heartbeat hook for Virtual Lands.
 * Sends an initial visit session start, ticks every 15s while the tab is visible
 * (pausing when backgrounded, capped at 30 min per session), and flushes final
 * dwell time via sendBeacon on tab hide / pagehide / unmount.
 */
export function useLandEngagementHeartbeat({
  parcelId = '',
  enabled = true,
  visitMode = 'web_3d',
  entrySource = 'direct',
  lat = null,
  lng = null
} = {}) {
  const latestRef = useRef({ visitMode, entrySource, lat, lng });
  latestRef.current = { visitMode, entrySource, lat, lng };

  useEffect(() => {
    if (!enabled || !parcelId || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }

    const sessionId = createVisitSessionId();
    let visibleSinceMs = document.visibilityState === 'visible' ? Date.now() : null;
    let totalSentMs = 0;

    const sendPulse = (deltaMs, { useBeacon = false, allowZero = false } = {}) => {
      const clampedDelta = Math.max(0, Math.min(20000, Math.round(Number(deltaMs || 0))));
      if (!allowZero && clampedDelta < 1000) return;
      if (totalSentMs >= MAX_CLIENT_SESSION_MS && !allowZero) return;
      const effectiveDelta = Math.min(clampedDelta, Math.max(0, MAX_CLIENT_SESSION_MS - totalSentMs));
      totalSentMs += effectiveDelta;
      const cur = latestRef.current;
      api
        .recordLandEngagementHeartbeat(parcelId, {
          sessionId,
          visitMode: cur.visitMode,
          entrySource: cur.entrySource,
          deltaMs: effectiveDelta,
          lat: cur.lat,
          lng: cur.lng,
          useBeacon
        })
        .catch(() => {});
    };

    // Register session start immediately
    sendPulse(0, { allowZero: true });

    const flushVisibleElapsed = ({ useBeacon = false } = {}) => {
      if (visibleSinceMs === null) return;
      const now = Date.now();
      const elapsed = now - visibleSinceMs;
      visibleSinceMs = document.visibilityState === 'visible' ? now : null;
      if (elapsed >= 1000) {
        sendPulse(elapsed, { useBeacon });
      }
    };

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        visibleSinceMs = null;
        return;
      }
      flushVisibleElapsed({ useBeacon: false });
    }, HEARTBEAT_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushVisibleElapsed({ useBeacon: true });
        visibleSinceMs = null;
      } else {
        visibleSinceMs = Date.now();
      }
    };

    const handlePageHide = () => {
      flushVisibleElapsed({ useBeacon: true });
      visibleSinceMs = null;
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      flushVisibleElapsed({ useBeacon: true });
    };
  }, [enabled, parcelId]);
}
