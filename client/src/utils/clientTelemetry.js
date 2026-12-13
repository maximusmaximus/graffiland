import { resolveApiUrl } from './api.js';
import { forwardEventToPostHog } from './externalObservability.js';

export const TELEMETRY_OPT_OUT_KEY = 'sprayland_telemetry_opt_out';
export const TELEMETRY_ANON_ID_KEY = 'sprayland_telemetry_anon_id';
export const TELEMETRY_APP_VERSION = '2026.11.w1';

const TELEMETRY_MAX_QUEUE = 100;
const TELEMETRY_FLUSH_BATCH_SIZE = 10;
const TELEMETRY_FLUSH_INTERVAL_MS = 10_000;

const CLIENT_FORBIDDEN_KEYS = new Set([
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'email',
  'token',
  'jwt',
  'password',
  'authorization',
  'frame',
  'image',
  'data_url',
  'dataurl',
  'pixels'
]);

function generateId(prefix) {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    }
  } catch {
    // fallback below
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function isTelemetryOptedOut() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(TELEMETRY_OPT_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

export function setTelemetryOptedOut(optedOut) {
  const next = Boolean(optedOut);
  try {
    if (typeof localStorage !== 'undefined') {
      if (next) localStorage.setItem(TELEMETRY_OPT_OUT_KEY, '1');
      else localStorage.removeItem(TELEMETRY_OPT_OUT_KEY);
    }
  } catch {
    // ignore restricted storage
  }
  if (next) {
    defaultCollector.clearQueue();
  }
  try {
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('sprayland-telemetry-pref', { detail: { optedOut: next } }));
    }
  } catch {
    // ignore
  }
  return next;
}

export function getOrCreateTelemetryAnonId() {
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(TELEMETRY_ANON_ID_KEY);
      if (existing && existing.length >= 6) return existing;
      const created = generateId('anon');
      localStorage.setItem(TELEMETRY_ANON_ID_KEY, created);
      return created;
    }
  } catch {
    // fallback below
  }
  return generateId('anon');
}

export function detectClientTelemetryEnv(
  win = typeof window !== 'undefined' ? window : null,
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  const ua = String(nav?.userAgent || '');
  const vw = Math.round(Number(win?.innerWidth || 0));
  const vh = Math.round(Number(win?.innerHeight || 0));

  let osFamily = 'other';
  if (/iPhone|iPad|iPod/i.test(ua)) osFamily = 'ios';
  else if (/Android/i.test(ua)) osFamily = 'android';
  else if (/Windows/i.test(ua)) osFamily = 'windows';
  else if (/Mac OS X|Macintosh/i.test(ua)) osFamily = 'macos';
  else if (/Linux/i.test(ua)) osFamily = 'linux';

  let browserFamily = 'other';
  if (/SamsungBrowser/i.test(ua)) browserFamily = 'samsung';
  else if (/EdgA?|Edge/i.test(ua)) browserFamily = 'edge';
  else if (/Firefox|FxiOS/i.test(ua)) browserFamily = 'firefox';
  else if (/Chrome|CriOS/i.test(ua)) browserFamily = 'chrome';
  else if (/Safari/i.test(ua)) browserFamily = 'safari';

  let deviceClass = 'desktop';
  if (/iPhone|iPod|Android.*Mobile|Windows Phone|Mobile/i.test(ua)) {
    deviceClass = 'mobile';
  } else if (/iPad|Tablet|Android/i.test(ua) || (Number(nav?.maxTouchPoints || 0) > 0 && Math.min(vw, vh) <= 1024 && vw > 0)) {
    deviceClass = 'tablet';
  }

  const hasGyro = Boolean(
    win && ('DeviceOrientationEvent' in win || 'DeviceMotionEvent' in win)
  );
  const hasWebxr = Boolean(nav && 'xr' in nav);

  return {
    device_class: deviceClass,
    os_family: osFamily,
    browser_family: browserFamily,
    viewport_w: vw,
    viewport_h: vh,
    has_gyro: hasGyro,
    has_webxr: hasWebxr
  };
}

function sanitizeClientProps(rawProps) {
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) return {};
  const clean = {};
  for (const [key, val] of Object.entries(rawProps)) {
    const lower = String(key).toLowerCase();
    if (CLIENT_FORBIDDEN_KEYS.has(lower)) continue;
    if (lower === 'geohash' || lower === 'geohash_6') {
      const gh = String(val || '')
        .trim()
        .toLowerCase()
        .slice(0, 6);
      if (gh) clean.geohash_6 = gh;
      continue;
    }
    if (val === undefined || val === null) continue;
    if (typeof val === 'string') {
      if (/^data:image\//i.test(val)) continue;
      clean[key] = val.slice(0, 120);
    } else if (typeof val === 'number') {
      if (Number.isFinite(val)) clean[key] = Math.round(val * 1000) / 1000;
    } else if (typeof val === 'boolean') {
      clean[key] = val;
    }
  }
  return clean;
}

export function createClientTelemetryCollector({
  endpoint = '/api/telemetry/batch',
  maxQueue = TELEMETRY_MAX_QUEUE,
  flushBatchSize = TELEMETRY_FLUSH_BATCH_SIZE,
  flushIntervalMs = TELEMETRY_FLUSH_INTERVAL_MS,
  appVersion = TELEMETRY_APP_VERSION,
  isOptedOutFn = isTelemetryOptedOut,
  fetchFn = null,
  sendBeaconFn = null,
  nowFn = () => Date.now(),
  envFn = detectClientTelemetryEnv
} = {}) {
  const sessionId = generateId('sess');
  let anonId = '';
  /** @type {Array<{ event_name: string, ts_ms: number, props: Record<string, any> }>} */
  const queue = [];
  let flushTimer = null;
  let flushing = false;

  const ensureAnonId = () => {
    if (!anonId) anonId = getOrCreateTelemetryAnonId();
    return anonId;
  };

  const stopTimer = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const scheduleTimer = () => {
    if (flushTimer || queue.length === 0) return;
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flush({ useBeacon: false });
    }, flushIntervalMs);
    if (typeof flushTimer?.unref === 'function') {
      flushTimer.unref();
    }
  };

  const clearQueue = () => {
    queue.length = 0;
    stopTimer();
  };

  const buildEnvelope = (batch) => {
    const env = envFn() || {};
    return {
      schema_version: '1.0.0',
      app_version: appVersion,
      session_id: sessionId,
      anon_id: ensureAnonId(),
      device_class: env.device_class || 'unknown',
      os_family: env.os_family || 'unknown',
      browser_family: env.browser_family || 'unknown',
      sent_at_ms: nowFn(),
      events: batch
    };
  };

  const flush = ({ useBeacon = false } = {}) => {
    if (isOptedOutFn()) {
      clearQueue();
      return Promise.resolve({ sent: 0, skipped: 'opted_out' });
    }
    if (queue.length === 0) {
      stopTimer();
      return Promise.resolve({ sent: 0 });
    }
    if (flushing && !useBeacon) {
      return Promise.resolve({ sent: 0, skipped: 'in_flight' });
    }

    stopTimer();
    const batch = queue.splice(0, Math.min(30, queue.length));
    const url = resolveApiUrl(endpoint);
    const bodyText = JSON.stringify(buildEnvelope(batch));

    if (useBeacon) {
      const beaconImpl =
        typeof sendBeaconFn === 'function'
          ? sendBeaconFn
          : typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
            ? (u, b) => navigator.sendBeacon(u, b)
            : null;
      if (beaconImpl) {
        try {
          const payload =
            typeof Blob !== 'undefined' ? new Blob([bodyText], { type: 'text/plain' }) : bodyText;
          const ok = beaconImpl(url, payload);
          if (ok) {
            if (queue.length > 0) scheduleTimer();
            return Promise.resolve({ sent: batch.length, transport: 'beacon' });
          }
        } catch {
          // fall through to keepalive fetch
        }
      }
    }

    const activeFetch =
      typeof fetchFn === 'function'
        ? fetchFn
        : typeof fetch === 'function'
          ? fetch
          : null;
    if (!activeFetch) {
      return Promise.resolve({ sent: 0, skipped: 'no_transport' });
    }

    flushing = true;
    return Promise.resolve()
      .then(() =>
        activeFetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: bodyText,
          keepalive: true
        })
      )
      .then((res) => ({ sent: batch.length, ok: Boolean(res?.ok ?? true), transport: 'fetch' }))
      .catch(() => ({ sent: 0, ok: false, transport: 'fetch' }))
      .finally(() => {
        flushing = false;
        if (queue.length > 0) {
          scheduleTimer();
        }
      });
  };

  const track = (eventName, props = {}) => {
    if (isOptedOutFn()) return false;
    const name = String(eventName || '').trim().toLowerCase();
    if (!name) return false;

    const env = envFn() || {};
    const sanitized = sanitizeClientProps(props);
    if (!sanitized.device_class && env.device_class) sanitized.device_class = env.device_class;
    if (!sanitized.os_family && env.os_family) sanitized.os_family = env.os_family;
    if (!sanitized.browser_family && env.browser_family) {
      sanitized.browser_family = env.browser_family;
    }

    if (queue.length >= maxQueue) {
      queue.shift();
    }
    queue.push({
      event_name: name,
      ts_ms: nowFn(),
      props: sanitized
    });
    forwardEventToPostHog(name, sanitized, {
      distinctId: getOrCreateTelemetryAnonId(),
      appVersion: TELEMETRY_APP_VERSION
    });

    if (queue.length >= flushBatchSize) {
      flush({ useBeacon: false });
    } else {
      scheduleTimer();
    }
    return true;
  };

  return {
    sessionId,
    track,
    flush,
    clearQueue,
    getQueueLength: () => queue.length,
    getQueueSnapshot: () => queue.slice()
  };
}

const defaultCollector = createClientTelemetryCollector();

let abandonmentProvider = null;

export function registerCalibrationAbandonmentProvider(providerFn) {
  abandonmentProvider = typeof providerFn === 'function' ? providerFn : null;
  return () => {
    if (abandonmentProvider === providerFn) {
      abandonmentProvider = null;
    }
  };
}

export function trackTelemetryEvent(eventName, props = {}) {
  return defaultCollector.track(eventName, props);
}

const GEOHASH_BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/**
 * Encodes a latitude/longitude pair into a privacy-safe 6-character coarse geohash
 * (~600m x 1.2km bucket) for aggregate interference hotspot analytics without ever
 * sending exact GPS coordinates. Returns '' for invalid or (0, 0) coordinates.
 */
export function encodeCoarseGeohash6(lat, lng) {
  const la = Number(lat);
  const ln = Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return '';
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return '';
  if (la === 0 && ln === 0) return '';

  let minLat = -90;
  let maxLat = 90;
  let minLng = -180;
  let maxLng = 180;
  let isEvenBit = true;
  let bit = 0;
  let ch = 0;
  let hash = '';

  while (hash.length < 6) {
    if (isEvenBit) {
      const mid = (minLng + maxLng) / 2;
      if (ln >= mid) {
        ch = (ch << 1) | 1;
        minLng = mid;
      } else {
        ch = ch << 1;
        maxLng = mid;
      }
    } else {
      const mid = (minLat + maxLat) / 2;
      if (la >= mid) {
        ch = (ch << 1) | 1;
        minLat = mid;
      } else {
        ch = ch << 1;
        maxLat = mid;
      }
    }
    isEvenBit = !isEvenBit;
    bit += 1;
    if (bit === 5) {
      hash += GEOHASH_BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }
  return hash;
}

/**
 * Decodes a Base32 geohash (4-12 chars, e.g. coarse 6-char drift hotspot cell) back into its
 * bounding box and center coordinates so Admin tools can jump directly to the hotspot area on
 * the 2D/3D Map. Returns null for malformed or empty geohashes.
 */
export function decodeCoarseGeohash6(rawHash) {
  const clean = String(rawHash || '')
    .trim()
    .toLowerCase();
  if (clean.length < 4 || clean.length > 12) return null;

  let minLat = -90;
  let maxLat = 90;
  let minLng = -180;
  let maxLng = 180;
  let isEvenBit = true;

  for (let i = 0; i < clean.length; i += 1) {
    const idx = GEOHASH_BASE32.indexOf(clean[i]);
    if (idx < 0) return null;
    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (isEvenBit) {
        const mid = (minLng + maxLng) / 2;
        if (idx & mask) minLng = mid;
        else maxLng = mid;
      } else {
        const mid = (minLat + maxLat) / 2;
        if (idx & mask) minLat = mid;
        else maxLat = mid;
      }
      isEvenBit = !isEvenBit;
    }
  }

  const lat = Number(((minLat + maxLat) / 2).toFixed(6));
  const lng = Number(((minLng + maxLng) / 2).toFixed(6));
  return {
    geohash: clean,
    lat,
    lng,
    bounds: {
      minLat: Number(minLat.toFixed(6)),
      maxLat: Number(maxLat.toFixed(6)),
      minLng: Number(minLng.toFixed(6)),
      maxLng: Number(maxLng.toFixed(6))
    }
  };
}

export function flushTelemetry({ useBeacon = false } = {}) {
  return defaultCollector.flush({ useBeacon });
}

export function installTelemetryLifecycleListeners() {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return () => {};
  }

  let abandonedEmitted = false;
  const emitAbandonIfNeeded = () => {
    if (abandonedEmitted || typeof abandonmentProvider !== 'function') return;
    try {
      const payload = abandonmentProvider();
      if (payload && payload.abandoned) {
        abandonedEmitted = true;
        defaultCollector.track('calibration_abandoned', payload.props || {});
      }
    } catch {
      // ignore
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      emitAbandonIfNeeded();
      defaultCollector.flush({ useBeacon: true });
    }
  };

  const onPageHide = () => {
    emitAbandonIfNeeded();
    defaultCollector.flush({ useBeacon: true });
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('pagehide', onPageHide);
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
  };
}
