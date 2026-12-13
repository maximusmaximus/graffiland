// @ts-check
/**
 * Shared privacy-by-design scrubbing and lightweight ingest helpers for optional
 * PostHog and Sentry telemetry on SPRAY.LAND (browser client + Cloudflare Worker).
 *
 * Zero Node-only imports so `client/src` and `worker/src` enforce the exact same
 * `beforeSend` redaction contract (no raw GPS lat/lng, geohashes truncated to 6 chars,
 * no camera canvas data URLs, no EIP-191 signatures, wallets, emails, JWTs, or cookies).
 */

const FORBIDDEN_KEYS = new Set([
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'email',
  'from_address',
  'to_address',
  'token',
  'jwt',
  'password',
  'password_hash',
  'secret',
  'secret_hash',
  'authorization',
  'auth',
  'cookie',
  'cookies',
  'ip',
  'ip_address',
  'serial',
  'device_serial',
  'frame',
  'image',
  'data_url',
  'dataurl',
  'pixels',
  'raw_frame',
  'signature',
  'mnemonic',
  'seed',
  'seed_phrase',
  'wallet_private_key',
  'private_key',
  'encrypted_wallet_json',
  'cf-access-jwt-assertion',
  'cf-access-client-secret',
  'x-admin-step-up'
]);

const BASE32_GEOHASH_RE = /^[0-9b-hjkmnp-z]+$/;
const EMAIL_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const WALLET_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g;
const SIG_RE = /\b0x[a-fA-F0-9]{128,132}\b/g;
const COORD_RE =
  /\b-?(?:[1-8]?\d(?:\.\d{3,})|90(?:\.0{3,}))\s*,\s*-?(?:1[0-7]\d(?:\.\d{3,})|[1-9]?\d(?:\.\d{3,})|180(?:\.0{3,}))\b/g;
const FINE_GEOHASH_INLINE_RE = /\b(geohash[_a-z0-9]*\s*[:=]\s*['"]?)([0-9b-hjkmnp-z]{6})[0-9b-hjkmnp-z]{1,6}\b/gi;

/** @param {string} raw */
export function scrubObservabilityString(raw, maxLen = 240) {
  const s = String(raw ?? '');
  if (!s) return '';
  if (/^data:image\//i.test(s.trim())) return '[image-redacted]';
  return s
    .replace(SIG_RE, '[sig-redacted]')
    .replace(JWT_RE, '[jwt-redacted]')
    .replace(WALLET_RE, '[wallet-redacted]')
    .replace(EMAIL_RE, '[email-redacted]')
    .replace(COORD_RE, '[coords-redacted]')
    .replace(FINE_GEOHASH_INLINE_RE, '$1$2')
    .slice(0, maxLen);
}

/** Strips query params and URL fragments so invite tokens/magic links never leave the device. */
export function sanitizeObservabilityUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    return `${parsed.origin}${scrubObservabilityString(parsed.pathname, 180)}`;
  } catch {
    return scrubObservabilityString(s.split(/[?#]/)[0], 180);
  }
}

/** Suppresses third-party beacons entirely on admin.spray.land and /admin routes. */
export function shouldSuppressClientObservability(loc) {
  if (!loc) return true;
  const host = String(loc.hostname || '').toLowerCase();
  const path = String(loc.pathname || '').toLowerCase();
  if (host === 'admin.spray.land' || host.startsWith('admin.')) return true;
  if (path === '/admin' || path.startsWith('/admin/')) return true;
  return false;
}

/**
 * Recursively strips forbidden PII, coordinate, wallet, signature, and image keys.
 * @param {any} input
 * @param {{ maxDepth?: number, maxKeys?: number, maxStrLen?: number }} [opts]
 */
export function scrubObservabilityProps(input, { maxDepth = 5, maxKeys = 28, maxStrLen = 200 } = {}) {
  const seen = new WeakSet();
  /** @param {any} val @param {number} depth */
  function walk(val, depth) {
    if (val === null || val === undefined) return val;
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (typeof val === 'string') return scrubObservabilityString(val, maxStrLen);
    if (typeof val !== 'object') return undefined;
    if (depth > maxDepth || seen.has(val)) return '[truncated]';
    seen.add(val);
    if (Array.isArray(val)) {
      return val.slice(0, 20).map((item) => walk(item, depth + 1));
    }
    /** @type {Record<string, any>} */
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(val)) {
      if (count >= maxKeys) break;
      const lower = String(k || '').trim().toLowerCase();
      if (!lower || FORBIDDEN_KEYS.has(lower)) continue;
      if (
        lower.includes('private_key') ||
        lower.includes('secret') ||
        lower.includes('password') ||
        lower.includes('token') ||
        lower.includes('wallet_json')
      ) {
        continue;
      }
      if (lower === 'geohash' || lower === 'geohash_6') {
        const gh = String(v ?? '').trim().toLowerCase().slice(0, 6);
        if (gh && BASE32_GEOHASH_RE.test(gh)) {
          out.geohash_6 = gh;
          count += 1;
        }
        continue;
      }
      const cleaned = walk(v, depth + 1);
      if (cleaned !== undefined) {
        out[k.slice(0, 48)] = cleaned;
        count += 1;
      }
    }
    return out;
  }
  const result = walk(input, 0);
  return result && typeof result === 'object' && !Array.isArray(result) ? result : {};
}

/**
 * Parses a standard Sentry DSN (`https://<key>@<host>/<projectId>`) without external dependencies.
 * @param {string} dsn
 */
export function parseSentryDsn(dsn) {
  const raw = String(dsn || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const publicKey = u.username;
    const parts = u.pathname.split('/').filter(Boolean);
    const projectId = parts.pop() || '';
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    const prefix = parts.length > 0 ? `/${parts.join('/')}` : '';
    return {
      origin: u.origin,
      publicKey,
      projectId,
      storeUrl: `${u.origin}${prefix}/api/${projectId}/store/`
    };
  } catch {
    return null;
  }
}

/**
 * `beforeSend` scrubber for Sentry event envelopes (both client and Worker).
 * @param {Record<string, any>} event
 */
export function beforeSendSentryEvent(event) {
  if (!event || typeof event !== 'object') return null;
  const copy = { ...event };
  if (copy.request && typeof copy.request === 'object') {
    const nextReq = {
      method: String(copy.request.method || 'GET').slice(0, 12),
      url: sanitizeObservabilityUrl(copy.request.url)
    };
    if (copy.request.headers && typeof copy.request.headers === 'object') {
      nextReq.headers = scrubObservabilityProps(copy.request.headers, { maxDepth: 1, maxKeys: 12 });
    }
    copy.request = nextReq;
  }
  if (copy.user && typeof copy.user === 'object') {
    copy.user = copy.user.id ? { id: scrubObservabilityString(String(copy.user.id), 64) } : undefined;
  }
  if (typeof copy.message === 'string') {
    copy.message = scrubObservabilityString(copy.message, 400);
  }
  if (copy.exception?.values && Array.isArray(copy.exception.values)) {
    copy.exception = {
      values: copy.exception.values.slice(0, 5).map((ex) => ({
        ...ex,
        type: scrubObservabilityString(ex?.type || 'Error', 80),
        value: scrubObservabilityString(ex?.value || '', 400)
      }))
    };
  }
  if (copy.tags) copy.tags = scrubObservabilityProps(copy.tags, { maxDepth: 1, maxKeys: 20, maxStrLen: 80 });
  if (copy.extra) copy.extra = scrubObservabilityProps(copy.extra, { maxDepth: 3, maxKeys: 20, maxStrLen: 200 });
  if (Array.isArray(copy.breadcrumbs)) {
    copy.breadcrumbs = copy.breadcrumbs.slice(-15).map((b) => ({
      type: String(b?.type || 'default').slice(0, 24),
      category: String(b?.category || '').slice(0, 40),
      message: scrubObservabilityString(b?.message || '', 160),
      data: b?.data ? scrubObservabilityProps(b.data, { maxDepth: 1, maxKeys: 8, maxStrLen: 100 }) : undefined,
      timestamp: b?.timestamp
    }));
  }
  return copy;
}

/**
 * `beforeSend` builder for cookieless, person-profile-free PostHog `/capture/` events.
 */
export function beforeSendPostHogEvent(
  eventName,
  rawProps = {},
  { apiKey = '', distinctId = 'anon', appVersion = '', url = '' } = {}
) {
  const cleanName = String(eventName || '').trim().replace(/[^a-zA-Z0-9_.:$-]/g, '_').slice(0, 64);
  if (!cleanName || !apiKey) return null;
  const props = scrubObservabilityProps(rawProps, { maxDepth: 3, maxKeys: 28, maxStrLen: 180 });
  const cleanUrl = sanitizeObservabilityUrl(url);
  return {
    api_key: apiKey,
    event: cleanName,
    distinct_id: scrubObservabilityString(distinctId || 'anon', 64) || 'anon',
    properties: {
      ...props,
      ...(cleanUrl ? { $current_url: cleanUrl } : {}),
      ...(appVersion ? { app_version: String(appVersion).slice(0, 32) } : {}),
      $ip: null,
      $process_person_profile: false
    },
    timestamp: new Date().toISOString()
  };
}

/**
 * Best-effort Sentry exception reporting for unhandled Cloudflare Worker errors.
 * Strict no-op when `env.SENTRY_DSN` is not configured.
 */
export async function reportWorkerExceptionToSentry(
  env,
  err,
  { method = 'GET', url = '', cfColo = '', release = '', fetchImpl = globalThis.fetch } = {}
) {
  const parsed = parseSentryDsn(env?.SENTRY_DSN || '');
  if (!parsed || typeof fetchImpl !== 'function') return { sent: false, reason: 'not_configured' };
  const rawEvent = {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    timestamp: Math.floor(Date.now() / 1000),
    level: 'error',
    platform: 'javascript',
    environment: String(env?.SENTRY_ENVIRONMENT || env?.ROBINHOOD_NETWORK || 'production').slice(0, 32),
    release: String(release || env?.APP_RELEASE_SHA || '').slice(0, 64) || undefined,
    server_name: 'graffiland-api',
    request: { method, url },
    tags: { runtime: 'cloudflare-worker', ...(cfColo ? { cf_colo: cfColo } : {}) },
    exception: {
      values: [
        {
          type: err?.name || 'Error',
          value: err?.message || String(err || 'Unhandled worker exception')
        }
      ]
    },
    extra: {
      code: err?.code || '',
      stack_head: scrubObservabilityString(String(err?.stack || ''), 400)
    }
  };
  const scrubbed = beforeSendSentryEvent(rawEvent);
  if (!scrubbed) return { sent: false, reason: 'dropped_by_scrubber' };
  try {
    const res = await fetchImpl(parsed.storeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=sprayland-worker/1.0, sentry_key=${parsed.publicKey}`
      },
      body: JSON.stringify(scrubbed),
      ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? { signal: AbortSignal.timeout(2500) }
        : {})
    });
    return { sent: res.ok, status: res.status };
  } catch {
    return { sent: false, reason: 'network_error' };
  }
}
