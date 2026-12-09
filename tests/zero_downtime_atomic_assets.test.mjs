import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import worker from '../worker/src/index.js';
import {
  buildMissingAssetResponse,
  buildSpaOgCacheKey,
  isImmutableBundlePath,
  isStaticAssetPath,
  shouldRejectStaticAssetResponse
} from '../worker/src/staticAssets.js';
import {
  extractAssetPathsFromHtml,
  validateAssetResponse,
  validateMissingAssetResponse
} from '../scripts/smoke-check-prod.mjs';
import {
  buildCacheBustedReloadUrl,
  CHUNK_SKEW_COOLDOWN_MS,
  CHUNK_SKEW_QUERY_PARAM,
  CHUNK_SKEW_RELOAD_KEY,
  installChunkSkewReloadGuard,
  isChunkSkewError,
  stripCacheBustReloadParam
} from '../client/src/utils/chunkSkewGuard.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function makeNoneModeEnv({ soft404Assets = false, indexEtag = '"v1-shell-etag"' } = {}) {
  const fetchedPaths = [];
  return {
    fetchedPaths,
    env: {
      PUBLIC_URL: 'https://spray.land',
      API_ORIGIN: 'https://api.spray.land',
      ASSETS: {
        async fetch(req) {
          const u = new URL(req.url);
          fetchedPaths.push(u.pathname);
          if (u.pathname === '/' || u.pathname === '/status/') {
            return new Response(
              '<!doctype html><html><head></head><body><div id="root"></div><script type="module" src="/assets/index-LIVE1234.js"></script></body></html>',
              {
                status: 200,
                headers: {
                  'Content-Type': 'text/html; charset=utf-8',
                  ETag: indexEtag
                }
              }
            );
          }
          if (u.pathname === '/assets/index-LIVE1234.js') {
            return new Response('export const ok = true;', {
              status: 200,
              headers: { 'Content-Type': 'text/javascript; charset=utf-8' }
            });
          }
          if (u.pathname === '/sw.js') {
            return new Response('// push worker', {
              status: 200,
              headers: { 'Content-Type': 'application/javascript' }
            });
          }
          if (soft404Assets) {
            return new Response('<!doctype html><div id="root"></div>', {
              status: 200,
              headers: {
                'Content-Type': 'text/html',
                'Cache-Control': 'public, max-age=31536000, immutable'
              }
            });
          }
          return new Response('', { status: 404 });
        }
      }
    }
  };
}

describe('Zero-downtime atomic asset routing and anti-cache-poisoning', () => {
  test('staticAssets helpers classify bundle paths, reject 404/HTML soft-404s, and version OG SPA keys by ETag', () => {
    assert.equal(isImmutableBundlePath('/assets/index-abc123.js'), true);
    assert.equal(isImmutableBundlePath('/draco/draco_decoder.wasm'), true);
    assert.equal(isImmutableBundlePath('/dao'), false);

    assert.equal(isStaticAssetPath('/assets/anything'), true);
    assert.equal(isStaticAssetPath('/draco/decoder.js'), true);
    assert.equal(isStaticAssetPath('/.well-known/missing'), true);
    assert.equal(isStaticAssetPath('/favicon.svg'), true);
    assert.equal(isStaticAssetPath('/index.html'), false);
    assert.equal(isStaticAssetPath('/land/GLAND-DR5RU7V0'), false);
    assert.equal(isStaticAssetPath('/dao'), false);

    assert.equal(
      shouldRejectStaticAssetResponse('/assets/old.js', new Response('', { status: 404 })),
      true
    );
    assert.equal(
      shouldRejectStaticAssetResponse(
        '/assets/old.js',
        new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html' } })
      ),
      true
    );
    assert.equal(
      shouldRejectStaticAssetResponse(
        '/assets/live.js',
        new Response('console.log(1)', { status: 200, headers: { 'Content-Type': 'text/javascript' } })
      ),
      false
    );
    assert.equal(
      shouldRejectStaticAssetResponse('/assets/live.js', new Response(null, { status: 304 })),
      false
    );

    const k1 = buildSpaOgCacheKey('https://spray.land/', 'parcel', 'GLAND-DR5RU7V0', 'W/"hash-aaa"');
    const k2 = buildSpaOgCacheKey('https://spray.land/', 'parcel', 'GLAND-DR5RU7V0', 'W/"hash-bbb"');
    assert.notEqual(k1, k2);
    assert.match(k1, /^https:\/\/spray\.land\/__og_spa__\/parcel\/GLAND-DR5RU7V0\?v=hash-aaa$/);

    const headMiss = buildMissingAssetResponse(
      '/assets/gone.js',
      new Request('https://spray.land/assets/gone.js', { method: 'HEAD' })
    );
    assert.equal(headMiss.status, 404);
    assert.equal(headMiss.body, null);
    assert.match(headMiss.headers.get('Cache-Control'), /no-store/);
  });

  test('Worker serves strict 404 no-store for missing static assets and explicit "/" shell for SPA deep links', async () => {
    const { env, fetchedPaths } = makeNoneModeEnv();

    for (const missingPath of [
      '/assets/retired-hash-1234.js',
      '/assets/retired-hash-1234.css',
      '/draco/missing_decoder.wasm'
    ]) {
      const res = await worker.fetch(new Request(`https://spray.land${missingPath}`), env, {});
      assert.equal(res.status, 404, missingPath);
      const ct = res.headers.get('Content-Type') || '';
      const cc = res.headers.get('Cache-Control') || '';
      assert.doesNotMatch(ct, /text\/html/i, missingPath);
      assert.match(cc, /no-store/i, missingPath);
      assert.doesNotMatch(cc, /immutable|31536000/i, missingPath);
      assert.equal(res.headers.get('CDN-Cache-Control'), 'no-store', missingPath);
      assert.equal(res.headers.get('X-Asset-Miss'), '1', missingPath);
    }

    const headMiss = await worker.fetch(
      new Request('https://spray.land/assets/retired-hash-1234.js', { method: 'HEAD' }),
      env,
      {}
    );
    assert.equal(headMiss.status, 404);
    assert.equal(await headMiss.text(), '');

    // API host also returns non-cacheable 404 JSON for missing /assets/* paths
    const apiMiss = await worker.fetch(
      new Request('https://api.spray.land/assets/retired-hash-1234.js'),
      env,
      {}
    );
    assert.equal(apiMiss.status, 404);
    assert.match(apiMiss.headers.get('Content-Type'), /application\/json/);
    assert.match(apiMiss.headers.get('Cache-Control'), /no-store/);
    assert.equal(apiMiss.headers.get('CDN-Cache-Control'), 'no-store');

    // Valid existing bundle passes through with immutable caching
    const liveAsset = await worker.fetch(
      new Request('https://spray.land/assets/index-LIVE1234.js'),
      env,
      {}
    );
    assert.equal(liveAsset.status, 200);
    assert.match(liveAsset.headers.get('Content-Type'), /text\/javascript/);
    assert.match(liveAsset.headers.get('Cache-Control'), /immutable/);

    // Soft-404 defense-in-depth: HTML returned under /assets/* is converted to 404 no-store
    const soft = makeNoneModeEnv({ soft404Assets: true });
    const blockedSoft404 = await worker.fetch(
      new Request('https://spray.land/assets/poisoned-hash.js'),
      soft.env,
      {}
    );
    assert.equal(blockedSoft404.status, 404);
    assert.doesNotMatch(blockedSoft404.headers.get('Cache-Control'), /immutable/);
    assert.match(blockedSoft404.headers.get('Cache-Control'), /no-store/);

    // Extensionless SPA routes fall back to "/" (never "/index.html", avoiding 307 trailing-slash redirects)
    fetchedPaths.length = 0;
    const daoRes = await worker.fetch(new Request('https://spray.land/dao'), env, {});
    assert.equal(daoRes.status, 200);
    assert.match(daoRes.headers.get('Content-Type'), /text\/html/);
    assert.equal(daoRes.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
    assert.equal(daoRes.headers.get('CDN-Cache-Control'), 'no-store');
    assert.deepEqual(fetchedPaths.slice(0, 2), ['/dao', '/']);

    const swRes = await worker.fetch(new Request('https://spray.land/sw.js'), env, {});
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get('Cache-Control'), /no-store/);
    assert.equal(swRes.headers.get('CDN-Cache-Control'), 'no-store');
  });

  test('smoke-check-prod validators extract Vite assets and reject poisoned HTML or cacheable 404 probes', () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <script type="module" crossorigin src="/assets/index-ABC123.js"></script>
          <link rel="modulepreload" crossorigin href="/assets/react-vendor-DEF456.js">
          <link rel="stylesheet" crossorigin href="/assets/index-GHI789.css?v=1">
          <link rel="icon" href="/favicon.svg">
        </head>
      </html>
    `;
    assert.deepEqual(extractAssetPathsFromHtml(html), [
      '/assets/index-ABC123.js',
      '/assets/react-vendor-DEF456.js',
      '/assets/index-GHI789.css'
    ]);

    assert.doesNotThrow(() =>
      validateAssetResponse('/assets/index-ABC123.js', {
        status: 200,
        contentType: 'text/javascript; charset=utf-8',
        cacheControl: 'public, max-age=31536000, immutable',
        bodyPrefix: 'import "./react-vendor-DEF456.js";',
        requireImmutable: true
      })
    );
    assert.throws(
      () =>
        validateAssetResponse('/assets/index-ABC123.js', {
          status: 200,
          contentType: 'text/javascript; charset=utf-8',
          cacheControl: 'public, max-age=0',
          bodyPrefix: 'import "./react-vendor-DEF456.js";',
          requireImmutable: true
        }),
      /immutable/
    );
    assert.throws(
      () =>
        validateAssetResponse('/assets/index-ABC123.js', {
          status: 200,
          contentType: 'text/html',
          bodyPrefix: '<!doctype html><html>'
        }),
      /HTML instead of asset bundle/
    );
    assert.throws(
      () =>
        validateAssetResponse('/assets/index-GHI789.css', {
          status: 200,
          contentType: 'text/plain',
          bodyPrefix: 'body{}'
        }),
      /text\/css/
    );

    assert.doesNotThrow(() =>
      validateMissingAssetResponse('/assets/__missing.js', {
        status: 404,
        contentType: 'text/plain; charset=utf-8',
        cacheControl: 'no-store, no-cache, must-revalidate'
      })
    );
    assert.throws(
      () =>
        validateMissingAssetResponse('/assets/__missing.js', {
          status: 200,
          contentType: 'text/html',
          cacheControl: 'public, max-age=31536000, immutable'
        }),
      /expected HTTP 404/
    );
    assert.throws(
      () =>
        validateMissingAssetResponse('/assets/__missing.js', {
          status: 404,
          contentType: 'text/plain',
          cacheControl: 'public, max-age=31536000, immutable'
        }),
      /immutable/
    );
    assert.throws(
      () =>
        validateMissingAssetResponse('/assets/__missing.js', {
          status: 404,
          contentType: 'text/plain',
          cacheControl: 'public, max-age=60'
        }),
      /no-store/
    );
  });

  test('chunkSkewGuard handles dynamic-import unhandledrejection, cache-busts URL, strips _v on boot, and honors cooldown', () => {
    assert.equal(isChunkSkewError(new TypeError('Failed to fetch dynamically imported module: https://spray.land/assets/x.js')), true);
    assert.equal(isChunkSkewError(new Error('Importing a module script failed.')), true);
    assert.equal(isChunkSkewError(new Error('Expected a JavaScript-or-Wasm module script')), true);
    assert.equal(isChunkSkewError(new Error('Network request timed out on /api/lands')), false);

    const busted = buildCacheBustedReloadUrl('https://spray.land/land/GLAND-1?tab=art#top', 12345);
    assert.equal(busted, `https://spray.land/land/GLAND-1?tab=art&${CHUNK_SKEW_QUERY_PARAM}=12345#top`);

    let replacedUrl = null;
    const stripped = stripCacheBustReloadParam({
      location: { href: busted },
      history: {
        state: { ok: true },
        replaceState: (_state, _title, nextUrl) => {
          replacedUrl = nextUrl;
        }
      }
    });
    assert.equal(stripped, true);
    assert.equal(replacedUrl, '/land/GLAND-1?tab=art#top');

    const listeners = new Map();
    const fakeWindow = {
      location: { href: 'https://spray.land/' },
      history: { state: null, replaceState() {} },
      addEventListener: (type, fn) => listeners.set(type, fn),
      removeEventListener: (type) => listeners.delete(type)
    };
    const memSession = new Map();
    const sessionStorageImpl = {
      getItem: (k) => (memSession.has(k) ? memSession.get(k) : null),
      setItem: (k, v) => memSession.set(k, String(v))
    };
    const localStorageImpl = { getItem: () => null };
    let reloads = 0;

    const cleanup = installChunkSkewReloadGuard(fakeWindow, {
      now: 500_000,
      sessionStorageImpl,
      localStorageImpl,
      reloadFn: () => {
        reloads += 1;
      }
    });

    // Unrelated rejection must NOT reload
    listeners.get('unhandledrejection')({ reason: new Error('Regular API 500') });
    assert.equal(reloads, 0);

    // Dynamic import rejection reloads once and records timestamp
    let prevented = 0;
    listeners.get('unhandledrejection')({
      reason: new TypeError('Failed to fetch dynamically imported module: /assets/DesktopHub-old.js'),
      preventDefault: () => {
        prevented += 1;
      }
    });
    assert.equal(reloads, 1);
    assert.equal(prevented, 1);
    assert.equal(memSession.get(CHUNK_SKEW_RELOAD_KEY), '500000');

    // Second failure within cooldown does not loop
    listeners.get('unhandledrejection')({
      reason: new Error('Unable to preload CSS for /assets/DesktopHub-old.css')
    });
    assert.equal(reloads, 1);
    assert.ok(CHUNK_SKEW_COOLDOWN_MS >= 30_000);

    cleanup();
    assert.equal(listeners.size, 0);
  });

  test('wrangler.toml, build-pages.mjs, cd-canary.yml, and index.html enforce atomic zero-downtime deploys', () => {
    const wrangler = readRepo('worker/wrangler.toml');
    const wranglerActive = wrangler
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');
    assert.match(wranglerActive, /not_found_handling\s*=\s*"none"/);
    assert.doesNotMatch(wranglerActive, /not_found_handling\s*=\s*"single-page-application"/);
    assert.match(wranglerActive, /run_worker_first\s*=\s*true/);
    assert.doesNotMatch(wranglerActive, /!\/assets\/\*/);

    const buildPages = readRepo('scripts/build-pages.mjs');
    assert.match(buildPages, /extractAssetPathsFromHtml/);
    assert.match(buildPages, /CDN-Cache-Control:\s*no-store/);
    assert.match(buildPages, /references missing file/);
    assert.doesNotMatch(buildPages, /'\s+Cache-Control:\s*public,\s*max-age=31536000,\s*immutable'/);

    const cd = readRepo('.github/workflows/cd-canary.yml');
    assert.match(cd, /0029_public_snapshot_gallery_index\.sql/);
    assert.match(cd, /wrangler versions deploy "\$\{NEW_VER\}@100"/);
    assert.match(cd, /wrangler versions deploy "\$\{PREV_VER\}@100"/);
    assert.doesNotMatch(cd, /@10"\s+"\$\{PREV_VER\}@90"/);
    assert.doesNotMatch(cd, /@50"\s+"\$\{PREV_VER\}@50"/);
    assert.match(cd, /smoke-check-prod\.mjs --url https:\/\/spray\.land --api https:\/\/api\.spray\.land/);

    const indexHtml = readRepo('client/index.html');
    assert.match(indexHtml, /sprayland_chunk_skew_reload_ts/);
    assert.match(indexHtml, /sprayland-boot-reload-btn/);

    const viteConfig = readRepo('vite.config.js');
    assert.match(viteConfig, /entryFileNames:\s*'assets\/\[name\]-r2-\[hash\]\.js'/);
    assert.match(viteConfig, /chunkFileNames:\s*'assets\/\[name\]-r2-\[hash\]\.js'/);
    assert.match(viteConfig, /assetFileNames:\s*'assets\/\[name\]-r2-\[hash\]\[extname\]'/);
  });
});
