// @ts-check
/**
 * Opt-in, zero-dependency browser forwarders for PostHog (`/capture/`) and Sentry (`/store/`),
 * gated behind `VITE_POSTHOG_KEY` and `VITE_SENTRY_DSN`.
 *
 * Privacy invariants:
 * - Suppressed completely on `admin.spray.land` / `/admin/*`.
 * - Strictly honors `sprayland_telemetry_opt_out` (`localStorage`).
 * - Cookieless PostHog capture (`$ip: null`, `$process_person_profile: false`), zero autocapture/replay.
 * - Routes every payload through `shared/observabilityScrub.mjs` (`beforeSendPostHogEvent` /
 *   `beforeSendSentryEvent`) to strip GPS lat/lng, fine geohashes (> 6 chars), camera frames,
 *   EIP-191 signatures, wallet addresses, emails, tokens, and query strings.
 */
import {
  beforeSendPostHogEvent,
  beforeSendSentryEvent,
  parseSentryDsn,
  scrubObservabilityString,
  shouldSuppressClientObservability
} from '../../../shared/observabilityScrub.mjs';

const OPT_OUT_KEY = 'sprayland_telemetry_opt_out';
let listenersInstalled = false;
let sentErrorsThisPage = 0;
const MAX_ERRORS_PER_PAGE = 12;

function getEnv(name) {
  try {
    return String(import.meta.env?.[name] || '').trim();
  } catch {
    return '';
  }
}

function isOptedOut() {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(OPT_OUT_KEY) === '1';
  } catch {
    return true;
  }
}

function isAllowedContext() {
  if (typeof window === 'undefined') return false;
  if (isOptedOut()) return false;
  return !shouldSuppressClientObservability(window.location);
}

/**
 * Forwards a single scrubbed custom event to PostHog when `VITE_POSTHOG_KEY` is configured.
 * No-ops silently when unconfigured, opted out, or running inside `admin.spray.land`.
 */
export function forwardEventToPostHog(eventName, props = {}, { distinctId = 'anon', appVersion = '' } = {}) {
  if (!isAllowedContext()) return false;
  const apiKey = getEnv('VITE_POSTHOG_KEY');
  if (!apiKey) return false;
  const host = (getEnv('VITE_POSTHOG_HOST') || 'https://us.posthog.com').replace(/\/+$/, '');
  const payload = beforeSendPostHogEvent(eventName, props, {
    apiKey,
    distinctId,
    appVersion,
    url: window.location.href
  });
  if (!payload) return false;
  try {
    const body = JSON.stringify(payload);
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const ok = navigator.sendBeacon(`${host}/capture/`, new Blob([body], { type: 'text/plain;charset=UTF-8' }));
      if (ok) return true;
    }
    fetch(`${host}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      keepalive: true,
      credentials: 'omit'
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Reports a scrubbed browser exception to Sentry when `VITE_SENTRY_DSN` is configured.
 */
export function captureClientException(err, { tags = {}, extra = {}, appVersion = '', distinctId = '' } = {}) {
  if (!isAllowedContext()) return false;
  if (sentErrorsThisPage >= MAX_ERRORS_PER_PAGE) return false;
  const parsed = parseSentryDsn(getEnv('VITE_SENTRY_DSN'));
  if (!parsed) return false;
  sentErrorsThisPage += 1;

  const event = beforeSendSentryEvent({
    event_id:
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID().replace(/-/g, '')
        : `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`.padEnd(32, '0').slice(0, 32),
    timestamp: Math.floor(Date.now() / 1000),
    level: 'error',
    platform: 'javascript',
    environment: getEnv('MODE') || 'production',
    release: appVersion || undefined,
    request: { url: window.location.href },
    user: distinctId ? { id: distinctId } : undefined,
    tags: { runtime: 'browser', ...tags },
    exception: {
      values: [
        {
          type: err?.name || 'Error',
          value: err?.message || String(err || 'Client exception')
        }
      ]
    },
    extra: {
      ...extra,
      stack_head: scrubObservabilityString(String(err?.stack || ''), 400)
    }
  });
  if (!event) return false;

  try {
    fetch(parsed.storeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=sprayland-web/1.0, sentry_key=${parsed.publicKey}`
      },
      body: JSON.stringify(event),
      keepalive: true,
      credentials: 'omit'
    }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

/** Installs global window `error` and `unhandledrejection` listeners once (outside admin portal). */
export function installExternalObservability({ appVersion = '', getDistinctId = () => 'anon' } = {}) {
  if (listenersInstalled || typeof window === 'undefined') return () => {};
  if (shouldSuppressClientObservability(window.location)) return () => {};
  const hasSentry = Boolean(parseSentryDsn(getEnv('VITE_SENTRY_DSN')));
  const hasPostHog = Boolean(getEnv('VITE_POSTHOG_KEY'));
  if (!hasSentry && !hasPostHog) return () => {};

  listenersInstalled = true;
  const onError = (ev) => {
    captureClientException(ev?.error || new Error(ev?.message || 'Script error'), {
      appVersion,
      distinctId: getDistinctId(),
      tags: { handler: 'window.error' }
    });
  };
  const onRejection = (ev) => {
    const reason = ev?.reason;
    captureClientException(reason instanceof Error ? reason : new Error(String(reason || 'Unhandled rejection')), {
      appVersion,
      distinctId: getDistinctId(),
      tags: { handler: 'unhandledrejection' }
    });
  };
  if (hasSentry) {
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
  }
  return () => {
    if (hasSentry) {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    }
    listenersInstalled = false;
  };
}
