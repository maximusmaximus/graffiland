/**
 * Static asset, archived-chunk R2 fallback, and SPA fallback helpers for Cloudflare Workers.
 *
 * `worker/wrangler.toml` sets `not_found_handling = "none"` and `run_worker_first = true` so
 * missing hashed bundles under `/assets/*` and `/draco/*` never receive a soft-404 `index.html`
 * (`200 text/html`) or inherit a wildcard `immutable` header on an asset-layer 404.
 *
 * When a user already has an older tab open across an atomic deploy and lazily requests a retired
 * content-hashed bundle, `tryServeArchivedBundle` transparently serves it from the dedicated
 * `SITE_ASSETS_BUCKET` (`graffiland-site-assets`, 14-day lifecycle TTL) with `X-Asset-Archive: r2-hit`
 * so mid-session interactions never even require a page reload. Truly nonexistent paths still return
 * strict `HTTP 404` with `Cache-Control: no-store, no-cache, must-revalidate`.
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

const ARCHIVED_ASSET_PATH_RE =
  /^\/assets\/[a-zA-Z0-9._-]+-[a-zA-Z0-9_-]{6,}\.(?:m?js|css|wasm|svg|png|jpe?g|webp|woff2?)$/i;
const ARCHIVED_DRACO_PATH_RE = /^\/draco\/[a-zA-Z0-9._-]+\.(?:m?js|wasm)$/i;

const STATIC_BUNDLE_MIME_BY_EXT = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff'
});

export function isImmutableBundlePath(pathname) {
  const p = String(pathname || '');
  return p.startsWith('/assets/') || p.startsWith('/draco/');
}

export function isArchivedBundlePath(pathname) {
  const p = String(pathname || '');
  if (!p || p.includes('..') || p.includes('//') || p.includes('%')) return false;
  return ARCHIVED_ASSET_PATH_RE.test(p) || ARCHIVED_DRACO_PATH_RE.test(p);
}

export function guessStaticBundleContentType(pathname) {
  const p = String(pathname || '').toLowerCase();
  const dot = p.lastIndexOf('.');
  if (dot === -1) return 'application/octet-stream';
  return STATIC_BUNDLE_MIME_BY_EXT[p.slice(dot)] || 'application/octet-stream';
}

export async function tryServeArchivedBundle(env, pathname, request) {
  const bucket = env?.SITE_ASSETS_BUCKET;
  if (!bucket || !isArchivedBundlePath(pathname)) return null;
  const key = String(pathname).replace(/^\/+/, '');
  const isHead = String(request?.method || 'GET').toUpperCase() === 'HEAD';
  const obj = isHead ? await bucket.head(key) : await bucket.get(key);
  if (!obj) return null;

  const storedCt = String(obj.httpMetadata?.contentType || '').trim();
  if (storedCt.toLowerCase().includes('text/html')) {
    return null;
  }

  const headers = new Headers({
    'Content-Type': storedCt || guessStaticBundleContentType(pathname),
    'Cache-Control': IMMUTABLE_ASSET_CACHE_CONTROL,
    'X-Content-Type-Options': 'nosniff',
    'X-Asset-Archive': 'r2-hit'
  });
  if (obj.httpEtag) {
    headers.set('ETag', obj.httpEtag);
    const ifNoneMatch = String(request?.headers?.get?.('If-None-Match') || '').trim();
    if (ifNoneMatch && (ifNoneMatch === obj.httpEtag || ifNoneMatch === `W/${obj.httpEtag}`)) {
      return new Response(null, { status: 304, headers });
    }
  }
  if (Number.isFinite(Number(obj.size)) && Number(obj.size) >= 0) {
    headers.set('Content-Length', String(Number(obj.size)));
  }
  return new Response(isHead ? null : obj.body, { status: 200, headers });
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
