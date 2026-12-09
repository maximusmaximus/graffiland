/**
 * Static asset & SPA fallback helpers for Cloudflare Workers Static Assets.
 *
 * `worker/wrangler.toml` sets `not_found_handling = "none"` so missing hashed bundles
 * under `/assets/*` and `/draco/*` never receive a soft-404 `index.html` (`200 text/html`)
 * stamped with `Cache-Control: public, max-age=31536000, immutable`. Existing bundles match
 * directly at the edge without invoking the Worker; misses fall through here and receive
 * a strict `404` with `no-store`.
 */

export const NO_STORE_MISS_HEADERS = Object.freeze({
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  'CDN-Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Asset-Miss': '1'
});

export const IMMUTABLE_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';
export const HTML_SHELL_CACHE_CONTROL = 'public, max-age=0, must-revalidate';
export const SERVICE_WORKER_CACHE_CONTROL = 'no-cache, no-store, must-revalidate';

export function isImmutableBundlePath(pathname) {
  const p = String(pathname || '');
  return p.startsWith('/assets/') || p.startsWith('/draco/');
}

export function isStaticAssetPath(pathname) {
  const p = String(pathname || '');
  if (isImmutableBundlePath(p) || p.startsWith('/.well-known/')) {
    return true;
  }
  const lastSegment = p.split('/').pop() || '';
  return /\.[a-z0-9]+$/i.test(lastSegment) && !/\.html?$/i.test(lastSegment);
}

export function shouldRejectStaticAssetResponse(pathname, response) {
  if (!isStaticAssetPath(pathname) || !response) return false;
  if (response.status === 404) return true;
  if (response.status >= 400 && isImmutableBundlePath(pathname)) return true;
  const contentType = String(response.headers?.get?.('Content-Type') || '').toLowerCase();
  if (contentType.includes('text/html')) return true;
  return false;
}

export function buildMissingAssetResponse(pathname, request, extraJsonHeaders = {}) {
  const p = String(pathname || '');
  const isHead = String(request?.method || 'GET').toUpperCase() === 'HEAD';
  if (p.startsWith('/.well-known/') || /\.json$/i.test(p)) {
    return new Response(isHead ? null : JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...extraJsonHeaders,
        ...NO_STORE_MISS_HEADERS
      }
    });
  }
  return new Response(isHead ? null : 'Asset not found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      ...NO_STORE_MISS_HEADERS
    }
  });
}

/**
 * Version the per-parcel / per-sculpture rewritten SPA HTML edge cache key by the underlying
 * `index.html` ETag so a deploy immediately invalidates cached shells referencing retired
 * hashed `/assets/index-*.js` entry bundles.
 */
export function buildSpaOgCacheKey(origin, kind, id, assetEtag = '') {
  const cleanOrigin = String(origin || 'https://spray.land').replace(/\/+$/, '');
  const safeKind = kind === 'sculpture' ? 'sculpture' : 'parcel';
  const normalizedEtag = String(assetEtag || '')
    .trim()
    .replace(/^W\//i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, 64);
  const versionSuffix = normalizedEtag ? `?v=${encodeURIComponent(normalizedEtag)}` : '';
  return `${cleanOrigin}/__og_spa__/${safeKind}/${encodeURIComponent(String(id || ''))}${versionSuffix}`;
}
