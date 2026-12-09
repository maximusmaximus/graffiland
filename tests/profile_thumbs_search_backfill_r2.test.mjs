import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import worker from '../worker/src/index.js';
import { backfillSculptureThumbnailPreview } from '../shared/mcp/landMutations.mjs';
import {
  guessStaticBundleContentType,
  isArchivedBundlePath,
  tryServeArchivedBundle
} from '../worker/src/staticAssets.js';
import {
  archiveDistAssetsToR2,
  collectArchivableAssetFiles
} from '../scripts/archive-site-assets-r2.mjs';
import { createThumbnailBackfillQueue } from '../client/src/utils/thumbnailBackfillQueue.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeSyntheticPngDataUrl(width, height) {
  const buf = Buffer.alloc(8 + 25 + 12);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR chunk (length=13)
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  // IEND chunk (length=0)
  buf.writeUInt32BE(0, 33);
  buf.write('IEND', 37, 'ascii');
  return `data:image/png;base64,${buf.toString('base64')}`;
}

function createSqliteAdapter(schemaSql) {
  const raw = new DatabaseSync(':memory:');
  raw.exec(schemaSql);
  return {
    raw,
    async get(sql, params = []) {
      return raw.prepare(sql).get(...params) || null;
    },
    async all(sql, params = []) {
      return raw.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const info = raw.prepare(sql).run(...params);
      return { changes: info.changes, lastInsertRowid: info.lastInsertRowid };
    }
  };
}

let dom;
let React;
let RTL;
let outTmpDir;

async function loadJsxModule(relPath) {
  const absIn = path.join(ROOT, relPath);
  const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
  const absOut = path.join(outTmpDir, `${safeName}.mjs`);
  await esbuild.build({
    entryPoints: [absIn],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    plugins: [
      {
        name: 'stub-assets-for-jsdom',
        setup(build) {
          build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
          build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
          build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
          build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
            contents: 'export default "";',
            loader: 'js'
          }));
        }
      }
    ],
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    outfile: absOut
  });
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('Profile Sculptures thumbs, picker search, thumbnail R2 backfill & archived Vite chunks', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.tmp-profile-followup-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/?u=bigdog'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    delete globalThis.IntersectionObserver;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL.cleanup();
  });

  after(() => {
    dom?.window?.close?.();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('backfillSculptureThumbnailPreview enforces owner/admin auth, dimension bounds, backfill-only idempotency, and leaves og_preview_url untouched', async () => {
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
    const db = createSqliteAdapter(schemaSql);
    try {
      const now = '2026-12-09T08:00:00.000Z';
      const insertUser = db.raw.prepare(
        `INSERT INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, 1, ?, '{}', ?, ?)`
      );
      insertUser.run('u-owner', 'owner@example.com', 'Owner', 'owner', '0x1111', now, now);
      insertUser.run('u-stranger', 'other@example.com', 'Other', 'other', '0x2222', now, now);

      const existingOg = 'https://api.spray.land/api/media/previews/sc-og-v2-sc-1-abc.jpg';
      db.raw
        .prepare(
          `INSERT INTO sculptures (
            id, title, description, creator_sub, creator_name, creator_email, recipient_address,
            parcel_id, place_name, lat, lng, geohash, voxel_count, voxels_json,
            pol_score, pol_json, proof_hash, preview_data_url, og_preview_url,
            ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
            chain_id, chain_name, contract_address, token_id, tx_hash,
            royalty_receiver, terms_accepted_version, hidden, created_at
          ) VALUES (
            'sc-1', 'RIPEMPIRE', '', 'u-owner', 'owner', 'owner@example.com', '0x1111',
            'GLAND-1', 'Park', 37.7, -122.4, '9q8yyk', 0, '[]',
            100, '{}', '0xproof', '', ?,
            'QmM', 'QmD', 'QmI', 'https://gateway.pinata.cloud/ipfs/QmM',
            46630, 'Robinhood Chain Testnet', '0xc', '1', '0xt',
            '0x1111', '2026-01', 0, ?
          )`
        )
        .run(existingOg, now);

      const validThumb = makeSyntheticPngDataUrl(256, 256);
      const tinyThumb = makeSyntheticPngDataUrl(1, 1);
      const hugeThumb = makeSyntheticPngDataUrl(1200, 630);

      // Unauthenticated -> 401
      await assert.rejects(
        () => backfillSculptureThumbnailPreview(db, { sculptureId: 'sc-1', user: null, previewDataUrl: validThumb }),
        (err) => err?.statusCode === 401
      );

      // Non-owner stranger -> 403
      await assert.rejects(
        () =>
          backfillSculptureThumbnailPreview(db, {
            sculptureId: 'sc-1',
            user: { id: 'u-stranger' },
            previewDataUrl: validThumb
          }),
        (err) => err?.statusCode === 403
      );

      // Dimension bounds enforced (32..512)
      await assert.rejects(
        () =>
          backfillSculptureThumbnailPreview(db, {
            sculptureId: 'sc-1',
            user: { id: 'u-owner' },
            previewDataUrl: tinyThumb
          }),
        (err) => err?.statusCode === 400
      );
      await assert.rejects(
        () =>
          backfillSculptureThumbnailPreview(db, {
            sculptureId: 'sc-1',
            user: { id: 'u-owner' },
            previewDataUrl: hugeThumb
          }),
        (err) => err?.statusCode === 400
      );

      // Owner backfill succeeds, offloads to previews/sc-thumb-sc-1, preserves og_preview_url
      let offloadCalls = 0;
      const r1 = await backfillSculptureThumbnailPreview(db, {
        sculptureId: 'sc-1',
        user: { id: 'u-owner' },
        previewDataUrl: validThumb,
        offloadImageFn: async ({ prefix, id }) => {
          offloadCalls += 1;
          assert.equal(prefix, 'previews');
          assert.equal(id, 'sc-thumb-sc-1');
          return { url: 'https://api.spray.land/api/media/previews/sc-thumb-sc-1-deadbeef.png' };
        }
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.backfilled, true);
      assert.equal(r1.alreadyPopulated, false);
      assert.equal(offloadCalls, 1);

      const stored = db.raw.prepare('SELECT preview_data_url, og_preview_url FROM sculptures WHERE id = ?').get('sc-1');
      assert.equal(stored.preview_data_url, 'https://api.spray.land/api/media/previews/sc-thumb-sc-1-deadbeef.png');
      assert.equal(stored.og_preview_url, existingOg);

      // Second backfill call is a no-op with zero extra R2 offload
      const r2 = await backfillSculptureThumbnailPreview(db, {
        sculptureId: 'sc-1',
        user: { id: 'u-owner' },
        previewDataUrl: makeSyntheticPngDataUrl(128, 128),
        offloadImageFn: async () => {
          offloadCalls += 1;
          return { url: 'https://api.spray.land/api/media/previews/should-not-write.png' };
        }
      });
      assert.equal(r2.alreadyPopulated, true);
      assert.equal(r2.backfilled, false);
      assert.equal(r2.previewDataUrl, 'https://api.spray.land/api/media/previews/sc-thumb-sc-1-deadbeef.png');
      assert.equal(offloadCalls, 1);
    } finally {
      db.raw.close();
    }
  });

  test('createThumbnailBackfillQueue deduplicates, caps per session, invokes onSaved, and halts cleanly on 429', async () => {
    const calls = [];
    const saved = [];
    const queue = createThumbnailBackfillQueue({
      maxPerSession: 3,
      delayMs: 0,
      uploadFn: async (id) => {
        calls.push(id);
        if (id === 'sc-2') {
          const err = new Error('Too many requests');
          err.status = 429;
          throw err;
        }
        return { previewDataUrl: `https://api.spray.land/api/media/previews/sc-thumb-${id}.png` };
      }
    });

    assert.equal(queue.enqueue({ sculptureId: 'sc-bad', previewDataUrl: 'https://not-a-data-url.png' }), false);
    assert.equal(
      queue.enqueue({
        sculptureId: 'sc-1',
        previewDataUrl: 'data:image/png;base64,AAA=',
        onSaved: (url) => saved.push(url)
      }),
      true
    );
    // Duplicate ID ignored
    assert.equal(queue.enqueue({ sculptureId: 'sc-1', previewDataUrl: 'data:image/png;base64,AAA=' }), false);
    assert.equal(queue.enqueue({ sculptureId: 'sc-2', previewDataUrl: 'data:image/png;base64,BBB=' }), true);
    assert.equal(queue.enqueue({ sculptureId: 'sc-3', previewDataUrl: 'data:image/png;base64,CCC=' }), true);
    // Exceeds maxPerSession (3)
    assert.equal(queue.enqueue({ sculptureId: 'sc-4', previewDataUrl: 'data:image/png;base64,DDD=' }), false);

    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(calls, ['sc-1', 'sc-2']);
    assert.deepEqual(saved, ['https://api.spray.land/api/media/previews/sc-thumb-sc-1.png']);
    assert.equal(queue.isHalted(), true);
  });

  test('Worker serves retired content-hashed chunks from SITE_ASSETS_BUCKET on ASSETS 404, supports 304, rejects HTML, and still returns 404 no-store on true misses', async () => {
    assert.equal(isArchivedBundlePath('/assets/DesktopHub-r2-OLD12345.js'), true);
    assert.equal(isArchivedBundlePath('/draco/draco_decoder.wasm'), true);
    assert.equal(isArchivedBundlePath('/assets/unhashed.js'), false);
    assert.equal(isArchivedBundlePath('/assets/../secret-123456.js'), false);
    assert.equal(guessStaticBundleContentType('/assets/x-123456.mjs'), 'text/javascript; charset=utf-8');

    const store = new Map([
      [
        'assets/DesktopHub-r2-OLD12345.js',
        {
          body: 'export const legacy = true;',
          size: 27,
          httpEtag: '"etag-old-hub"',
          httpMetadata: { contentType: 'text/javascript; charset=utf-8' }
        }
      ],
      [
        'assets/poisoned-r2-BAD12345.js',
        {
          body: '<!doctype html>',
          size: 15,
          httpEtag: '"etag-bad"',
          httpMetadata: { contentType: 'text/html' }
        }
      ]
    ]);

    const env = {
      PUBLIC_URL: 'https://spray.land',
      API_ORIGIN: 'https://api.spray.land',
      ASSETS: {
        async fetch() {
          return new Response('', { status: 404 });
        }
      },
      SITE_ASSETS_BUCKET: {
        async get(key) {
          return store.get(key) || null;
        },
        async head(key) {
          const item = store.get(key);
          if (!item) return null;
          return { size: item.size, httpEtag: item.httpEtag, httpMetadata: item.httpMetadata };
        }
      }
    };

    const hit = await worker.fetch(new Request('https://spray.land/assets/DesktopHub-r2-OLD12345.js'), env, {});
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get('X-Asset-Archive'), 'r2-hit');
    assert.match(hit.headers.get('Content-Type'), /text\/javascript/);
    assert.match(hit.headers.get('Cache-Control'), /immutable/);
    assert.equal(await hit.text(), 'export const legacy = true;');

    const headHit = await worker.fetch(
      new Request('https://spray.land/assets/DesktopHub-r2-OLD12345.js', { method: 'HEAD' }),
      env,
      {}
    );
    assert.equal(headHit.status, 200);
    assert.equal(headHit.headers.get('X-Asset-Archive'), 'r2-hit');
    assert.equal(await headHit.text(), '');

    const notMod = await tryServeArchivedBundle(
      env,
      '/assets/DesktopHub-r2-OLD12345.js',
      new Request('https://spray.land/assets/DesktopHub-r2-OLD12345.js', {
        headers: { 'If-None-Match': '"etag-old-hub"' }
      })
    );
    assert.equal(notMod.status, 304);

    // HTML object inside archive bucket is refused and yields strict 404 no-store
    const poisoned = await worker.fetch(
      new Request('https://spray.land/assets/poisoned-r2-BAD12345.js'),
      env,
      {}
    );
    assert.equal(poisoned.status, 404);
    assert.match(poisoned.headers.get('Cache-Control'), /no-store/);
    assert.equal(poisoned.headers.get('X-Asset-Miss'), '1');

    // Truly absent chunk probe still returns 404 no-store
    const miss = await worker.fetch(
      new Request('https://spray.land/assets/__smoke_missing_abc123.js'),
      env,
      {}
    );
    assert.equal(miss.status, 404);
    assert.match(miss.headers.get('Cache-Control'), /no-store/);
    assert.equal(miss.headers.get('X-Asset-Miss'), '1');
  });

  test('archive-site-assets-r2 collects only hashed bundles, retries transient 503, and wires wrangler.toml + cd-canary.yml', async () => {
    const fakeDist = fs.mkdtempSync(path.join(outTmpDir, 'dist-'));
    fs.mkdirSync(path.join(fakeDist, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(fakeDist, 'assets', 'index-r2-ABC12345.js'), 'console.log(1);');
    fs.writeFileSync(path.join(fakeDist, 'assets', 'index-r2-DEF67890.css'), 'body{}');
    fs.writeFileSync(path.join(fakeDist, 'assets', 'notes.txt'), 'skip me');

    const files = collectArchivableAssetFiles(fakeDist);
    assert.deepEqual(
      files.map((f) => f.relKey),
      ['assets/index-r2-ABC12345.js', 'assets/index-r2-DEF67890.css']
    );

    const attempts = new Map();
    const putHeaders = {};
    const summary = await archiveDistAssetsToR2({
      distDir: fakeDist,
      accountId: 'acct-test',
      apiToken: 'tok-test',
      bucket: 'graffiland-site-assets',
      concurrency: 2,
      fetchImpl: async (url, init) => {
        const key = String(url).split('/objects/')[1];
        const count = (attempts.get(key) || 0) + 1;
        attempts.set(key, count);
        putHeaders[key] = init.headers;
        if (key === 'assets/index-r2-ABC12345.js' && count === 1) {
          return new Response('busy', { status: 503 });
        }
        return new Response('{"success":true}', { status: 200 });
      }
    });
    assert.equal(summary.uploaded, 2);
    assert.equal(attempts.get('assets/index-r2-ABC12345.js'), 2);
    assert.equal(putHeaders['assets/index-r2-ABC12345.js']['Content-Type'], 'text/javascript; charset=utf-8');
    assert.match(putHeaders['assets/index-r2-DEF67890.css']['Cache-Control'], /immutable/);

    const wrangler = fs.readFileSync(path.join(ROOT, 'worker/wrangler.toml'), 'utf8');
    assert.match(wrangler, /binding\s*=\s*"SITE_ASSETS_BUCKET"/);
    assert.match(wrangler, /bucket_name\s*=\s*"graffiland-site-assets"/);

    const cd = fs.readFileSync(path.join(ROOT, '.github/workflows/cd-canary.yml'), 'utf8');
    const archiveIdx = cd.indexOf('node scripts/archive-site-assets-r2.mjs');
    const promoteIdx = cd.indexOf('wrangler versions deploy "${NEW_VER}@100"');
    assert.ok(archiveIdx > 0 && promoteIdx > archiveIdx, 'R2 asset archive must run before atomic 100% promotion');
  });

  test('ProfileModal shows 3D thumbnails on Sculptures tab rows and search bar inside My 3D Objects when inventory has 8+ models', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const sculptures = Array.from({ length: 9 }, (_, i) => ({
      id: `sc-${i + 1}`,
      title: i === 0 ? 'RIPEMPIRE' : i === 1 ? 'Spiral Helix' : `Artwork ${i + 1}`,
      parcelId: `GLAND-${i + 1}`,
      parcelName: i === 0 ? 'Downtown Alley' : 'Skyline Deck',
      modelType: i % 2 === 0 ? 'custom-3d' : 'voxel',
      voxelCount: i % 2 === 0 ? 0 : 120,
      previewDataUrl: `https://api.spray.land/api/media/previews/sc-${i + 1}.png`,
      customModel: i % 2 === 0 ? { format: 'glb', downloadUrl: `/api/sculptures/sc-${i + 1}/model` } : null,
      polScore: 50,
      createdAt: '2026-12-09T01:00:00.000Z'
    }));

    const payload = {
      isPrivate: false,
      profile: {
        id: 'u-owner',
        userNumber: 1,
        userNumberLabel: '#0001',
        username: 'bigdog',
        displayName: '@bigdog',
        bio: 'Builder',
        avatarImage: '',
        headerImage: '',
        profilePublic: true,
        accountType: 'human',
        walletAddress: '0x1111111111111111111111111111111111111111',
        joinedAt: '2026-01-15T00:00:00.000Z'
      },
      stats: {
        landCount: 2,
        sculptureCount: sculptures.length,
        activeListingCount: 0,
        questCount: 0,
        landsVisitedIrl: 4,
        actionCount: 2,
        totalBlocks: 480,
        awakenedLands: 1,
        totalXp: 300
      },
      lands: [],
      sculptures,
      listings: [],
      quests: [],
      actions: [],
      snapshots: [],
      snapshotStatus: { count: 0, maxCount: 24 }
    };

    const { getByTestId, getAllByTestId, queryByTestId, getByRole } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'bigdog',
        user: { id: 'u-owner', username: 'bigdog' },
        onClose: () => {},
        fetchProfileFn: async () => payload
      })
    );

    await RTL.waitFor(() => assert.ok(getByTestId('profile-edit-btn')));

    // Switch to Sculptures tab and confirm 52x52 thumbnails render on every row
    const sculpturesTab =
      queryByTestId('profile-tab-sculptures') || getByRole('tab', { name: /Sculptures|Artworks/i });
    RTL.fireEvent.click(sculpturesTab);
    const rowThumbs = getAllByTestId('profile-sculpture-row-thumb');
    assert.equal(rowThumbs.length, 9);
    assert.equal(rowThumbs[0].getAttribute('data-thumb-kind'), 'image');
    assert.equal(
      rowThumbs[0].querySelector('img').getAttribute('src'),
      'https://api.spray.land/api/media/previews/sc-1.png'
    );

    // Open Edit Profile -> My 3D Objects -> verify search filter for 9 items (>= 8)
    RTL.fireEvent.click(getByTestId('profile-edit-btn'));
    RTL.fireEvent.click(getByTestId('profile-avatar-tab-objects'));

    const searchInput = getByTestId('profile-avatar-objects-search');
    RTL.fireEvent.change(searchInput, { target: { value: 'downtown' } });
    assert.equal(getByTestId('profile-avatar-objects-search-count').textContent, '1/9');
    assert.ok(getByTestId('profile-avatar-pick-object-sc-1'));
    assert.equal(queryByTestId('profile-avatar-pick-object-sc-2'), null);

    // Clear restores all 9 cards
    RTL.fireEvent.click(getByTestId('profile-avatar-objects-search-clear'));
    assert.ok(getByTestId('profile-avatar-pick-object-sc-2'));
    assert.equal(queryByTestId('profile-avatar-objects-search-count'), null);
  });
});
