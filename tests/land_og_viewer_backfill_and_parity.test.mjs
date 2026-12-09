import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import {
  buildLandOgMetadata,
  canServeStaleRealLandPreview,
  computeLandOgContentSig,
  extractOgSigArtworkCount,
  hasCustomMeshWithoutVoxels,
  parseOgImageDimensions,
  renderBrandLogoOgPng
} from '../shared/landOgImage.mjs';
import { applyShareUrlVersion, normalizeShareHubPayload, recordSharedItem } from '../client/src/utils/shareHistory.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-og-backfill-'));
process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'og-backfill.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

const { createAppServer } = await import('../server/index.mjs');

const TINY_1X1_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=';

// Minimal valid 1200x630 PNG header builder for unit parsing tests
function makeFakePngHeader(width, height) {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const v = new DataView(b.buffer);
  v.setUint32(16, width, false);
  v.setUint32(20, height, false);
  return b;
}

describe('Land OG viewer backfill, stale custom-3D fallback & share parity', () => {
  let server;
  let baseUrl;
  let valid1200PngDataUrl;
  let valid1200PngDataUrlAlt;
  let bundleDir;

  before(async () => {
    const started = await createAppServer();
    server = started.server;
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    const pngBytes = await renderBrandLogoOgPng();
    valid1200PngDataUrl = `data:image/png;base64,${Buffer.from(pngBytes).toString('base64')}`;
    // Flip an innocuous trailing comment byte? Append valid PNG byte padding after IEND keeps header valid & unique content hash for dedupe
    const altBytes = new Uint8Array(pngBytes.length + 4);
    altBytes.set(pngBytes, 0);
    altBytes.set([0x00, 0x00, 0x00, 0x01], pngBytes.length);
    valid1200PngDataUrlAlt = `data:image/png;base64,${Buffer.from(altBytes).toString('base64')}`;
    bundleDir = fs.mkdtempSync(path.join(ROOT, '.tmp-og-composer-test-'));
  });

  after(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    for (const dir of [tmpDir, bundleDir]) {
      if (dir && fs.existsSync(dir)) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore sqlite file lock on Windows teardown
        }
      }
    }
  });

  test('stale real-preview helper keeps same-count custom-3D mesh renders and rejects auto-0, count changes, and pure-voxel lands', () => {
    assert.equal(extractOgSigArtworkCount('auto-1-cd25926d'), 1);
    assert.equal(extractOgSigArtworkCount('v2-auto-19-5b29fa6a'), 19);
    assert.equal(extractOgSigArtworkCount('auto-0-0c143e36'), 0);
    assert.equal(extractOgSigArtworkCount('custom-1-abc'), null);

    const meshSc = [{ id: 'sc-amethyst', title: 'Amethyst', modelType: 'custom-3d', voxelCount: 0 }];
    const voxelSc = [{ id: 'sc-vox', title: 'Blocks', modelType: 'voxel', voxelCount: 2, voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }] }];

    assert.equal(hasCustomMeshWithoutVoxels(meshSc), true);
    assert.equal(hasCustomMeshWithoutVoxels(voxelSc), false);

    // Amethyst case: v1 auto-1 -> v2 auto-1 with custom GLB model => preserve real captured 3D render
    assert.equal(
      canServeStaleRealLandPreview({
        ogMode: 'auto',
        autoUrl: 'https://api.spray.land/api/media/previews/land-og-auto-GLAND-DR5RU7V0-8b2b57f2273f.jpg',
        autoSig: 'auto-1-cd25926d',
        liveSig: 'v2-auto-1-8dc3aa84',
        sculptures: meshSc
      }),
      true
    );

    // Never serve stale empty auto-0 capture for a populated land
    assert.equal(
      canServeStaleRealLandPreview({
        ogMode: 'auto',
        autoUrl: 'https://api.spray.land/api/media/previews/empty.jpg',
        autoSig: 'auto-0-0c143e36',
        liveSig: 'v2-auto-1-8dc3aa84',
        sculptures: meshSc
      }),
      false
    );

    // Never hide newly added artwork when count changes 1 -> 2
    assert.equal(
      canServeStaleRealLandPreview({
        ogMode: 'auto',
        autoUrl: 'https://api.spray.land/api/media/previews/one.jpg',
        autoSig: 'v2-auto-1-11111111',
        liveSig: 'v2-auto-2-22222222',
        sculptures: [...meshSc, { id: 'sc-2', modelType: 'custom-3d', voxelCount: 0 }]
      }),
      false
    );

    // Pure voxel lands regenerate pixel-accurate voxels dynamically
    assert.equal(
      canServeStaleRealLandPreview({
        ogMode: 'auto',
        autoUrl: 'https://api.spray.land/api/media/previews/vox.jpg',
        autoSig: 'auto-1-11111111',
        liveSig: 'v2-auto-1-22222222',
        sculptures: voxelSc
      }),
      false
    );

    // Respects owner's logo-off & custom modes
    assert.equal(
      canServeStaleRealLandPreview({
        ogMode: 'logo',
        autoUrl: 'https://api.spray.land/api/media/previews/one.jpg',
        autoSig: 'auto-1-11111111',
        liveSig: 'v2-auto-1-22222222',
        sculptures: meshSc
      }),
      false
    );

    // Dimension header checks
    assert.deepEqual(parseOgImageDimensions(makeFakePngHeader(1200, 630), 'image/png'), {
      width: 1200,
      height: 630
    });
    assert.deepEqual(
      parseOgImageDimensions(new Uint8Array(Buffer.from(TINY_1X1_PNG_B64, 'base64')), 'image/png'),
      { width: 1, height: 1 }
    );
    assert.equal(parseOgImageDimensions(new Uint8Array([1, 2, 3]), 'image/png'), null);

    // buildLandOgMetadata emits truthful image/jpeg MIME for same-count stale custom-3D .jpg
    const amethystMeta = buildLandOgMetadata({
      parcel: {
        parcelId: 'GLAND-DR5RU7V0',
        customName: 'Amethyst',
        ogImageMode: 'auto',
        ogPreviewImageUrl: 'https://api.spray.land/api/media/previews/land-og-auto-GLAND-DR5RU7V0-8b2b57f2273f.jpg',
        ogPreviewSig: 'auto-1-cd25926d'
      },
      sculptures: meshSc
    });
    assert.equal(amethystMeta.ogImageMime, 'image/jpeg');
  });

  test('Express API enforces strict backfillOnly safeguards and lets signed-in viewers upgrade stale auto previews without altering ownership', async () => {
    const login = async (email, name) => {
      const res = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email, name } })
      });
      assert.equal(res.status, 200);
      return res.json();
    };
    const owner = await login('amethyst-owner@spray.land', 'Harrison');
    const viewer1 = await login('amethyst-viewer1@spray.land', 'MaxViewer');
    const viewer2 = await login('amethyst-viewer2@spray.land', 'SecondViewer');

    const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${owner.token}`
      },
      body: JSON.stringify({
        customName: 'Amethyst Crystal Lot',
        lat: 40.7512,
        lng: -73.9911,
        volume: { widthMeters: 20, depthMeters: 18, heightMeters: 24 }
      })
    });
    assert.ok(claimRes.ok, `Expected claim ok, got ${claimRes.status}`);
    const claimData = await claimRes.json();
    const parcelId = claimData.parcelId || claimData.parcel?.parcelId;
    assert.ok(parcelId);

    const detailRes = await fetch(`${baseUrl}/api/lands/${encodeURIComponent(parcelId)}`);
    assert.equal(detailRes.status, 200);
    const detail = await detailRes.json();
    const liveSig = computeLandOgContentSig({
      parcel: detail.parcel,
      sculptures: detail.sculptures || []
    });
    const postOg = (token, body) =>
      fetch(`${baseUrl}/api/lands/${encodeURIComponent(parcelId)}/og-settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(body)
      });

    // 1) Non-owner WITHOUT backfillOnly is rejected (403)
    const noFlag = await postOg(viewer1.token, {
      autoPreviewDataUrl: valid1200PngDataUrl,
      contentSig: liveSig
    });
    assert.equal(noFlag.status, 403);

    // 2) Non-owner WITH backfillOnly cannot touch ogImageMode / previewEnabled (403)
    const modeTamper = await postOg(viewer1.token, {
      autoPreviewDataUrl: valid1200PngDataUrl,
      contentSig: liveSig,
      ogImageMode: 'logo',
      backfillOnly: true
    });
    assert.equal(modeTamper.status, 403);

    // 3) Non-owner WITH stale/wrong contentSig is rejected (409)
    const wrongSig = await postOg(viewer1.token, {
      autoPreviewDataUrl: valid1200PngDataUrl,
      contentSig: 'v2-auto-0-deadbeef',
      backfillOnly: true
    });
    assert.equal(wrongSig.status, 409);

    // 4) Non-owner WITH non-1200x630 dimensions is rejected (400)
    const tinyImg = await postOg(viewer1.token, {
      autoPreviewDataUrl: `data:image/png;base64,${TINY_1X1_PNG_B64}`,
      contentSig: liveSig,
      backfillOnly: true
    });
    assert.equal(tinyImg.status, 400);

    // 5) Signed-in viewer WITH valid 1200x630 PNG + exact liveSig + backfillOnly succeeds once
    const okBackfill = await postOg(viewer1.token, {
      autoPreviewDataUrl: valid1200PngDataUrl,
      contentSig: liveSig,
      backfillOnly: true
    });
    assert.equal(okBackfill.status, 200);
    const okJson = await okBackfill.json();
    assert.equal(okJson.backfilled, true);
    assert.equal(okJson.settings.ogImageMode, 'auto');
    assert.equal(okJson.settings.ogPreviewSig, liveSig);

    // OG endpoint immediately serves the freshly backfilled raster preview
    const ogRes = await fetch(`${baseUrl}/api/og/land/${encodeURIComponent(parcelId)}.png?v=${encodeURIComponent(liveSig)}`);
    assert.equal(ogRes.status, 200);
    assert.equal(ogRes.headers.get('x-og-source'), 'auto-3d-fresh');

    // 6) Second non-owner CANNOT overwrite an already-fresh capture (403)
    const overwrite = await postOg(viewer2.token, {
      autoPreviewDataUrl: valid1200PngDataUrlAlt,
      contentSig: liveSig,
      backfillOnly: true
    });
    assert.equal(overwrite.status, 403);

    // 7) Original owner STILL retains full ownership and can toggle logo mode (locking out future backfill)
    const logoRes = await postOg(owner.token, { previewEnabled: false });
    assert.equal(logoRes.status, 200);
    const blockedOnLogo = await postOg(viewer2.token, {
      autoPreviewDataUrl: valid1200PngDataUrlAlt,
      contentSig: liveSig,
      backfillOnly: true
    });
    assert.equal(blockedOnLogo.status, 403);
  });

  test('syncLandOgPreviewIfStale gates viewer backfill on isComplete, attaches backfillOnly, deduplicates, and shareHistory avoids storing data URLs', async () => {
    const outFile = path.join(bundleDir, 'ogShareComposer.mjs');
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'client/src/utils/ogShareComposer.js')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-assets',
          setup(build) {
            build.onResolve({ filter: /\.(svg|png|css)$/ }, () => ({ path: 'stub', namespace: 'stub' }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default "";', loader: 'js' }));
          }
        }
      ],
      outfile: outFile
    });
    const mod = await import(`${pathToFileURL(outFile).href}?v=${Date.now()}`);
    mod.clearLandOgSyncCacheForTests();

    const parcel = {
      parcelId: 'GLAND-DR5RU7V0',
      customName: 'Amethyst',
      sculptureCount: 1,
      ogImageMode: 'auto',
      ogPreviewImageUrl: 'https://api.spray.land/api/media/previews/old.jpg',
      ogPreviewSig: 'auto-1-cd25926d'
    };
    const sculptures = [{ id: 'sc-1', title: 'Amethyst', modelType: 'custom-3d', voxelCount: 0, currentRev: 1 }];
    const calls = [];
    const fakeApi = {
      async updateLandOgSettings(pid, payload) {
        calls.push({ pid, payload });
        return {
          ok: true,
          backfilled: true,
          settings: {
            ogImageMode: 'auto',
            ogPreviewImageUrl: 'https://api.spray.land/api/media/previews/new-v2.png',
            ogPreviewSig: payload.contentSig,
            ogPreviewUpdatedAt: '2026-12-09T06:35:00Z'
          }
        };
      }
    };

    // Partial GLB load (isComplete: false) MUST NOT backfill as non-owner viewer
    const partialOut = await mod.syncLandOgPreviewIfStale({
      parcel,
      sculptures,
      isLandOwner: false,
      allowBackfill: true,
      apiClient: fakeApi,
      renderShotFn: async () => ({
        isRealWebgl: true,
        dataUrl: 'data:image/png;base64,AA==',
        expectedArtworkCount: 1,
        mountedArtworkCount: 1,
        isComplete: false
      }),
      composeFn: async () => valid1200PngDataUrl
    });
    assert.equal(partialOut, null);
    assert.equal(calls.length, 0);

    // Concurrent complete WebGL renders deduplicate into ONE backfillOnly upload and cache result
    const [r1, r2] = await Promise.all([
      mod.syncLandOgPreviewIfStale({
        parcel,
        sculptures,
        isLandOwner: false,
        allowBackfill: true,
        apiClient: fakeApi,
        renderShotFn: async () => {
          await new Promise((r) => setTimeout(r, 20));
          return {
            isRealWebgl: true,
            dataUrl: 'data:image/png;base64,AA==',
            expectedArtworkCount: 1,
            mountedArtworkCount: 1,
            isComplete: true
          };
        },
        composeFn: async () => valid1200PngDataUrl
      }),
      mod.syncLandOgPreviewIfStale({
        parcel,
        sculptures,
        isLandOwner: false,
        allowBackfill: true,
        apiClient: fakeApi,
        renderShotFn: async () => ({
          isRealWebgl: true,
          dataUrl: 'data:image/png;base64,BB==',
          expectedArtworkCount: 1,
          mountedArtworkCount: 1,
          isComplete: true
        }),
        composeFn: async () => valid1200PngDataUrlAlt
      })
    ]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].payload.backfillOnly, true);
    assert.equal(r1.liveSig, r2.liveSig);
    assert.ok(mod.getCachedLandOgComposition('GLAND-DR5RU7V0', r1.liveSig));

    // Share URL version helper & payload preservation
    assert.equal(
      applyShareUrlVersion('https://api.spray.land/share/land/GLAND-DR5RU7V0?slug=amethyst', 'abcd1234'),
      'https://api.spray.land/share/land/GLAND-DR5RU7V0?slug=amethyst&v=abcd1234'
    );
    assert.equal(
      applyShareUrlVersion('https://api.spray.land/share/land/GLAND-DR5RU7V0?v=old00000', 'new99999'),
      'https://api.spray.land/share/land/GLAND-DR5RU7V0?v=new99999'
    );
    const norm = normalizeShareHubPayload({ kind: 'land', parcelId: 'GLAND-DR5RU7V0', parcel, sculptures });
    assert.equal(norm.parcel.parcelId, 'GLAND-DR5RU7V0');
    assert.equal(norm.sculptures.length, 1);

    // recordSharedItem must drop raw data: URLs instead of bloating localStorage
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };
    const recorded = recordSharedItem(
      { ...norm, previewImageUrl: 'data:image/png;base64,HUGE' },
      'x'
    );
    assert.equal(recorded[0].previewImageUrl, '');
  });
});
