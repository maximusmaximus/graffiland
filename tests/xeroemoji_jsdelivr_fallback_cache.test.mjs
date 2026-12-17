import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  expandCatalogAssetFetchUrls,
  resolveGithubRawToJsDelivrUrl,
  resolveJsDelivrGithubFallbackUrl
} from '../shared/catalogAssetUrls.mjs';
import {
  buildCatalogEmojiGlb,
  buildXeroEmojiAssetUrls,
  resetCatalogCacheForTests,
  search3dAssetCatalog
} from '../shared/catalogSearchService.mjs';
import { buildEmojiGlbFromPngBytes } from '../shared/glb.mjs';
import {
  fetchModelBytesFromGateways,
  validate3dModelUrl,
  validateModelBytesByFormat
} from '../shared/model3d.mjs';
import {
  getCatalogEmojiGlbFromMedia,
  putCatalogEmojiGlbToMedia
} from '../worker/src/mediaStore.js';

// Minimal valid 1x1 PNG bytes for deterministic offline emoji GLB tests
const TINY_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);

function createMockR2Bucket() {
  const store = new Map();
  return {
    store,
    async put(key, value, opts = {}) {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
      store.set(key, {
        bytes,
        httpMetadata: opts.httpMetadata || {},
        customMetadata: opts.customMetadata || {},
        httpEtag: `"mock-${key}-${bytes.length}"`
      });
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        httpEtag: entry.httpEtag,
        async arrayBuffer() {
          return entry.bytes.buffer.slice(
            entry.bytes.byteOffset,
            entry.bytes.byteOffset + entry.bytes.byteLength
          );
        }
      };
    }
  };
}

describe('Catalog URL mirror helpers (jsDelivr <-> raw.githubusercontent.com)', () => {
  test('maps pinned & unpinned jsDelivr GitHub URLs to raw.githubusercontent.com and back', () => {
    const kenneyJsd =
      'https://cdn.jsdelivr.net/gh/maximusmaximus/kenney@369503b5a7302e0dc7d466248e5e6c5a740e8d58/3d/blaster/blaster-a.glb';
    const kenneyRaw =
      'https://raw.githubusercontent.com/maximusmaximus/kenney/369503b5a7302e0dc7d466248e5e6c5a740e8d58/3d/blaster/blaster-a.glb';

    assert.equal(resolveJsDelivrGithubFallbackUrl(kenneyJsd), kenneyRaw);
    assert.equal(resolveGithubRawToJsDelivrUrl(kenneyRaw), kenneyJsd);
    assert.equal(
      resolveJsDelivrGithubFallbackUrl('https://cdn.jsdelivr.net/gh/nasa/NASA-3D-Resources/3D%20Models/Apollo.glb'),
      'https://raw.githubusercontent.com/nasa/NASA-3D-Resources/main/3D%20Models/Apollo.glb'
    );
    assert.equal(resolveJsDelivrGithubFallbackUrl('https://example.com/model.glb'), '');

    const expandedFromJsd = expandCatalogAssetFetchUrls(kenneyJsd);
    assert.deepEqual(expandedFromJsd, [
      kenneyJsd,
      kenneyRaw,
      'https://fastly.jsdelivr.net/gh/maximusmaximus/kenney@369503b5a7302e0dc7d466248e5e6c5a740e8d58/3d/blaster/blaster-a.glb'
    ]);

    const expandedFromRaw = expandCatalogAssetFetchUrls(kenneyRaw);
    assert.deepEqual(expandedFromRaw, [
      kenneyRaw,
      kenneyJsd,
      'https://fastly.jsdelivr.net/gh/maximusmaximus/kenney@369503b5a7302e0dc7d466248e5e6c5a740e8d58/3d/blaster/blaster-a.glb'
    ]);

    assert.deepEqual(expandCatalogAssetFetchUrls('https://huggingface.co/model.glb'), [
      'https://huggingface.co/model.glb'
    ]);
  });
});

describe('XeroEmoji primary GitHub raw, multi-origin fallback & R2/memory caching', () => {
  test('search3dAssetCatalog serves GitHub raw SVG previews & buildCatalogEmojiGlb falls back cleanly across mirrors', async () => {
    resetCatalogCacheForTests();
    const emojiRes = await search3dAssetCatalog({
      query: 'hear no evil',
      source: 'xeroemoji',
      limit: 5,
      apiOrigin: 'https://spray.land',
      fetchImpl: async () => new Response('offline', { status: 503 })
    });
    const monkey = emojiRes.items.find((it) => it.rawId === '1f649');
    assert.ok(monkey, 'Expected Hear No Evil Monkey (1f649)');
    assert.equal(
      monkey.previewImageUrl,
      'https://raw.githubusercontent.com/maximusmaximus/xeroemoji/v1.0.2/svg/1f649.svg'
    );

    const pngUrls = buildXeroEmojiAssetUrls('1f649', 'png');
    assert.equal(pngUrls[0], 'https://raw.githubusercontent.com/maximusmaximus/xeroemoji/v1.0.2/png/1f649.png');
    assert.equal(pngUrls[1], 'https://cdn.jsdelivr.net/gh/maximusmaximus/xeroemoji@v1.0.2/png/1f649.png');
    assert.equal(pngUrls[2], 'https://fastly.jsdelivr.net/gh/maximusmaximus/xeroemoji@v1.0.2/png/1f649.png');

    // Simulate raw.githubusercontent.com transient 503 + cdn.jsdelivr.net 50MB cap 403 -> succeeds via fastly mirror!
    const triedUrls = [];
    const built = await buildCatalogEmojiGlb('1f649', {
      useMemoryCache: false,
      fetchImpl: async (url) => {
        const u = String(url);
        triedUrls.push(u);
        if (u.startsWith('https://raw.githubusercontent.com/')) {
          return new Response('Upstream busy', { status: 503 });
        }
        if (u.startsWith('https://cdn.jsdelivr.net/')) {
          return new Response(
            'Package size exceeded the configured limit of 50 MB. Try https://github.com/maximusmaximus/xeroemoji/tree/v1.0.2/png/1f649.png instead.',
            { status: 403 }
          );
        }
        if (u.startsWith('https://fastly.jsdelivr.net/')) {
          return new Response(TINY_PNG_BYTES, {
            status: 200,
            headers: { 'Content-Type': 'image/png' }
          });
        }
        return new Response('Not found', { status: 404 });
      }
    });

    assert.equal(triedUrls.length, 3);
    assert.equal(built.emojiId, '1f649');
    assert.equal(built.cacheHit, 'origin');
    assert.equal(validateModelBytesByFormat('glb', built.bytes), null);
  });

  test('R2 MEDIA_BUCKET caches generated XeroEmoji GLBs so repeat validations & builds hit R2/memory with 0 upstream fetches', async () => {
    resetCatalogCacheForTests();
    const r2 = createMockR2Bucket();
    const env = { MEDIA_BUCKET: r2 };

    let upstreamFetches = 0;
    const mockFetch = async (url) => {
      upstreamFetches += 1;
      assert.match(String(url), /^https:\/\/raw\.githubusercontent\.com\/maximusmaximus\/xeroemoji\/v1\.0\.2\/png\/1f9a5\.png$/);
      return new Response(TINY_PNG_BYTES, {
        status: 200,
        headers: { 'Content-Type': 'image/png' }
      });
    };

    const readCachedGlb = async (id) => {
      const hit = await getCatalogEmojiGlbFromMedia(env, id);
      return hit?.bytes || null;
    };
    const writeCachedGlb = async (id, bytes) => {
      await putCatalogEmojiGlbToMedia(env, { emojiId: id, bytes });
    };

    // Cold build -> fetches GitHub raw PNG once and persists GLB to R2
    const first = await buildCatalogEmojiGlb('1f9a5', {
      fetchImpl: mockFetch,
      readCachedGlb,
      writeCachedGlb,
      useMemoryCache: true
    });
    assert.equal(first.cacheHit, 'origin');
    assert.equal(upstreamFetches, 1);
    assert.ok(r2.store.has('catalog-emoji/v1.0.2/1f9a5.glb'));

    // Warm isolate hit -> served from memory cache with 0 upstream fetches
    const memSecond = await buildCatalogEmojiGlb('1f9a5', {
      fetchImpl: mockFetch,
      readCachedGlb,
      writeCachedGlb,
      useMemoryCache: true
    });
    assert.equal(memSecond.cacheHit, 'memory');
    assert.equal(upstreamFetches, 1);

    // Cold isolate (memory cleared) -> served from R2 cache with 0 upstream fetches!
    resetCatalogCacheForTests();
    const r2Third = await buildCatalogEmojiGlb('1f9a5', {
      fetchImpl: mockFetch,
      readCachedGlb,
      writeCachedGlb,
      useMemoryCache: true
    });
    assert.equal(r2Third.cacheHit, 'r2');
    assert.equal(upstreamFetches, 1);
    assert.deepEqual(r2Third.bytes, first.bytes);

    // validate3dModelUrl also uses db.readCatalogEmojiGlb cleanly
    resetCatalogCacheForTests();
    const validated = await validate3dModelUrl('/api/catalog/emoji/1f9a5.glb', {
      db: {
        readCatalogEmojiGlb: readCachedGlb,
        writeCatalogEmojiGlb: writeCachedGlb
      },
      fetchImpl: async () => {
        throw new Error('Should not hit upstream network when R2 has cached emoji GLB');
      }
    });
    assert.equal(validated.valid, true);
    assert.equal(validated.format, 'glb');
    assert.equal(validated.resolvedUrl, '/api/catalog/emoji/1f9a5.glb');
  });
});

describe('3D Catalog jsDelivr 403 -> GitHub raw automatic fallback (validate3dModelUrl & fetchModelBytesFromGateways)', () => {
  test('validate3dModelUrl and fetchModelBytesFromGateways recover from jsDelivr 50MB 403 via raw.githubusercontent.com', async () => {
    const sampleGlb = buildEmojiGlbFromPngBytes(TINY_PNG_BYTES, {
      emojiId: 'test-kenney',
      title: 'Blaster A'
    });
    const kenneyJsdUrl =
      'https://cdn.jsdelivr.net/gh/maximusmaximus/kenney@369503b5a7302e0dc7d466248e5e6c5a740e8d58/3d/blaster/blaster-a.glb';
    const kenneyRawUrl =
      'https://raw.githubusercontent.com/maximusmaximus/kenney/369503b5a7302e0dc7d466248e5e6c5a740e8d58/3d/blaster/blaster-a.glb';

    const visitedValidate = [];
    const mockFetchValidate = async (url) => {
      const u = String(url);
      visitedValidate.push(u);
      if (u === kenneyJsdUrl) {
        return new Response('Package size exceeded the configured limit of 50 MB.', { status: 403 });
      }
      if (u === kenneyRawUrl) {
        return new Response(sampleGlb, {
          status: 200,
          headers: { 'Content-Type': 'model/gltf-binary' }
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const res = await validate3dModelUrl(kenneyJsdUrl, {
      formatHint: 'glb',
      fetchImpl: mockFetchValidate
    });
    assert.equal(res.valid, true, `Expected fallback validation to succeed, got: ${res.error}`);
    assert.equal(res.format, 'glb');
    assert.deepEqual(visitedValidate, [kenneyJsdUrl, kenneyRawUrl]);

    const visitedGateway = [];
    const gw = await fetchModelBytesFromGateways({
      externalUrl: kenneyJsdUrl,
      format: 'glb',
      fetchImpl: async (url) => {
        const u = String(url);
        visitedGateway.push(u);
        if (u === kenneyJsdUrl) {
          return new Response('Package size exceeded the configured limit of 50 MB.', { status: 403 });
        }
        if (u === kenneyRawUrl) {
          return new Response(sampleGlb, {
            status: 200,
            headers: { 'Content-Type': 'model/gltf-binary' }
          });
        }
        return new Response('Not found', { status: 404 });
      }
    });
    assert.ok(gw?.bytes instanceof Uint8Array && gw.bytes.length === sampleGlb.length);
    assert.equal(gw.sourceUrl, kenneyRawUrl);
    assert.deepEqual(visitedGateway, [kenneyJsdUrl, kenneyRawUrl]);
  });
});
