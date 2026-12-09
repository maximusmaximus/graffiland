import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import { getPublicProfile } from '../shared/profileService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const AVATAR_URL = 'https://api.spray.land/api/media/avatars/bigdog-avatar.png';
const BANNER_URL = 'https://api.spray.land/api/media/banners/bigdog-banner.png';
const PREVIEW_URL = 'https://api.spray.land/api/media/previews/sc-spiral.png';
const OG_PREVIEW_URL = 'https://api.spray.land/api/media/og/sc-crystal.jpg';

let dom;
let React;
let RTL;
let outTmpDir;
let origFetch;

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

function makeProfilePayload({ avatarImage = '', headerImage = '', sculptures = [] } = {}) {
  return {
    isPrivate: false,
    profile: {
      id: 'u-bigdog-1',
      userNumber: 1,
      userNumberLabel: '#0001',
      username: 'bigdog',
      displayName: '@bigdog',
      bio: 'We know who the big dog is here!',
      picture: '',
      avatarImage,
      headerImage,
      profilePublic: true,
      accountType: 'human',
      walletAddress: '0x1111111111111111111111111111111111111111',
      joinedAt: '2026-01-15T00:00:00.000Z'
    },
    stats: {
      landCount: 1,
      sculptureCount: sculptures.length,
      activeListingCount: 0,
      questCount: 0,
      landsVisitedIrl: 5,
      actionCount: 2,
      totalBlocks: 950,
      awakenedLands: 1,
      totalXp: 500
    },
    lands: [],
    sculptures,
    listings: [],
    quests: [],
    actions: [],
    snapshots: [],
    snapshotStatus: { count: 0, maxCount: 24 }
  };
}

describe('Profile 3D object previews and viewport avatar/banner lightbox', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.tmp-profile-prev-lb-'));
    origFetch = globalThis.fetch;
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
    // Deliberately omit IntersectionObserver so mounted picker tiles are treated as visible in jsdom.
    delete globalThis.IntersectionObserver;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL.cleanup();
    globalThis.fetch = origFetch;
  });

  after(() => {
    dom?.window?.close?.();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('profileService includes hosted previewDataUrl/ogPreviewUrl, omits oversized base64 blobs, and prefers cached API proxy for IPFS GLBs', async () => {
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
    const db = createSqliteAdapter(schemaSql);
    try {
      const now = '2026-12-09T01:00:00.000Z';
      db.raw
        .prepare(
          `INSERT INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
           VALUES (?, ?, ?, ?, 1, '0x1111111111111111111111111111111111111111', '{}', ?, ?)`
        )
        .run('u-bigdog-1', 'dog@example.com', 'Big Dog', 'bigdog', now, now);

      const hugeDataUrl = `data:image/png;base64,${'A'.repeat(2600)}`;

      const insertSc = db.raw.prepare(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          parcel_id, place_name, lat, lng, geohash, voxel_count, voxels_json,
          pol_score, pol_json, proof_hash, preview_data_url, og_preview_url,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash,
          royalty_receiver, terms_accepted_version, hidden, created_at
        ) VALUES (
          ?, ?, '', 'u-bigdog-1', 'bigdog', 'dog@example.com', '0x1111111111111111111111111111111111111111',
          'GLAND-TEST1', 'Test Park', 37.7, -122.4, '9q8yyk', ?, '[]',
          100, '{}', '0xproof', ?, ?,
          'QmMeta', 'QmModel', 'QmImg', 'https://gateway.pinata.cloud/ipfs/QmMeta',
          46630, 'Robinhood Chain Testnet', '0xcontract', '1', '0xtx',
          '0x1111111111111111111111111111111111111111', '2026-01', 0, ?
        )`
      );
      insertSc.run('sc-hosted-voxel', 'Spiral', 950, PREVIEW_URL, '', '2026-12-09T03:00:00.000Z');
      insertSc.run('sc-og-glb', 'Crystal', 0, '', OG_PREVIEW_URL, '2026-12-09T02:00:00.000Z');
      insertSc.run('sc-huge-inline', 'Legacy Blob', 40, hugeDataUrl, '', '2026-12-09T01:00:00.000Z');

      db.raw
        .prepare(
          `INSERT INTO sculpture_models (
            sculpture_id, parcel_id, model_format, mime_type, byte_length, model_url, model_cid, gateway_url, scale, rotation_y, updated_at
          ) VALUES (?, 'GLAND-TEST1', 'glb', 'model/gltf-binary', 111380, '', ?, ?, 1, 0, ?)`
        )
        .run(
          'sc-og-glb',
          'QmRUM9uaD4RY1pih434U18igVZW2Ee6CtJmiRNgobqFXTR',
          'https://gateway.pinata.cloud/ipfs/QmRUM9uaD4RY1pih434U18igVZW2Ee6CtJmiRNgobqFXTR',
          now
        );

      const res = await getPublicProfile(db, { identifier: 'bigdog', origin: 'https://spray.land' });
      assert.ok(res && Array.isArray(res.sculptures));
      const byId = new Map(res.sculptures.map((s) => [s.id, s]));

      assert.equal(byId.get('sc-hosted-voxel').previewDataUrl, PREVIEW_URL);
      assert.equal(byId.get('sc-og-glb').ogPreviewUrl, OG_PREVIEW_URL);
      assert.equal(
        byId.get('sc-og-glb').customModel.downloadUrl,
        '/api/sculptures/sc-og-glb/model?cid=QmRUM9uaD4RY1pih'
      );
      assert.equal(
        byId.get('sc-og-glb').customModel.proxyUrl,
        '/api/sculptures/sc-og-glb/model?cid=QmRUM9uaD4RY1pih'
      );
      assert.equal(byId.get('sc-huge-inline').previewDataUrl, '');
    } finally {
      db.raw.close();
    }
  });

  test('ProfileModal 3D object pickers render real hosted previews, ogPreviewUrl fallback, and lazily hydrate uncached voxel geometry', async () => {
    const requestedUrls = [];
    dom.window.fetch = globalThis.fetch = async (url) => {
      const s = String(url);
      requestedUrls.push(s);
      if (s.includes('/api/sculptures/sc-lazy-voxel')) {
        return new Response(
          JSON.stringify({
            sculpture: {
              id: 'sc-lazy-voxel',
              title: 'Lazy Helix',
              modelType: 'voxel',
              voxels: [
                { x: 0, y: 0, z: 0, color: '#00f5d4' },
                { x: 1, y: 1, z: 0, color: '#ff3e7f' },
                { x: 0, y: 2, z: 1, color: '#ffd166' }
              ]
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const payload = makeProfilePayload({
      avatarImage: AVATAR_URL,
      headerImage: BANNER_URL,
      sculptures: [
        {
          id: 'sc-hosted-voxel',
          title: 'It is a spiral',
          modelType: 'voxel',
          voxelCount: 950,
          previewDataUrl: PREVIEW_URL
        },
        {
          id: 'sc-og-glb',
          title: 'RIPEMPIRE',
          modelType: 'custom-3d',
          ogPreviewUrl: OG_PREVIEW_URL,
          customModel: { format: 'glb', downloadUrl: '/api/sculptures/sc-og-glb/model' }
        },
        {
          id: 'sc-lazy-voxel',
          title: 'Lazy Helix',
          modelType: 'voxel',
          voxelCount: 3
        }
      ]
    });

    const { getByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'bigdog',
        user: { id: 'u-bigdog-1', username: 'bigdog' },
        onClose: () => {},
        fetchProfileFn: async () => payload
      })
    );

    await RTL.waitFor(() => assert.ok(getByTestId('profile-edit-btn')));
    RTL.fireEvent.click(getByTestId('profile-edit-btn'));
    await RTL.waitFor(() => assert.ok(getByTestId('profile-avatar-tab-objects')));
    RTL.fireEvent.click(getByTestId('profile-avatar-tab-objects'));

    const spiralThumb = getByTestId('profile-avatar-pick-object-sc-hosted-voxel').querySelector(
      '[data-testid="gallery-sculpture-thumb"]'
    );
    assert.equal(spiralThumb.getAttribute('data-thumb-kind'), 'image');
    assert.equal(spiralThumb.querySelector('img').getAttribute('src'), PREVIEW_URL);
    assert.equal(spiralThumb.getAttribute('data-webgl-deferred'), 'false');

    const glbThumb = getByTestId('profile-avatar-pick-object-sc-og-glb').querySelector(
      '[data-testid="gallery-sculpture-thumb"]'
    );
    assert.equal(glbThumb.getAttribute('data-thumb-kind'), 'image');
    assert.equal(glbThumb.querySelector('img').getAttribute('src'), OG_PREVIEW_URL);

    // Lazy voxel sculpture without previewDataUrl fetches detail once and paints real iso voxel polygons
    await RTL.waitFor(() => {
      const lazyThumb = getByTestId('profile-avatar-pick-object-sc-lazy-voxel').querySelector(
        '[data-testid="gallery-sculpture-thumb"]'
      );
      assert.equal(lazyThumb.getAttribute('data-thumb-kind'), 'voxel-iso');
    });
    assert.equal(
      requestedUrls.filter((u) => u.includes('/api/sculptures/sc-lazy-voxel')).length,
      1,
      'Lazy hydration must fetch voxel detail once and cache it'
    );
    assert.equal(
      requestedUrls.some((u) => u.includes('/api/sculptures/sc-hosted-voxel')),
      false,
      'Cards with hosted previewDataUrl must not trigger redundant detail fetches'
    );

    // Banner object picker reuses the same cached real previews without re-fetching
    RTL.fireEvent.click(getByTestId('profile-header-tab-objects'));
    const headerLazyThumb = getByTestId('profile-header-pick-object-sc-lazy-voxel').querySelector(
      '[data-testid="gallery-sculpture-thumb"]'
    );
    assert.equal(headerLazyThumb.getAttribute('data-thumb-kind'), 'voxel-iso');
    assert.equal(
      requestedUrls.filter((u) => u.includes('/api/sculptures/sc-lazy-voxel')).length,
      1
    );
  });

  test('Clicking profile avatar, sticky mini avatar, or banner opens viewport lightbox and clicking off or Escape closes only the lightbox', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    let profileCloseCount = 0;
    const payload = makeProfilePayload({
      avatarImage: AVATAR_URL,
      headerImage: BANNER_URL
    });

    const { getByTestId, queryByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'bigdog',
        user: null,
        onClose: () => {
          profileCloseCount += 1;
        },
        fetchProfileFn: async () => payload
      })
    );

    await RTL.waitFor(() => assert.ok(getByTestId('profile-avatar-expand-btn')));

    // 1. Hero avatar -> opens lightbox with avatar image
    RTL.fireEvent.click(getByTestId('profile-avatar-expand-btn'));
    assert.equal(getByTestId('profile-media-lightbox').getAttribute('data-media-kind'), 'avatar');
    assert.equal(getByTestId('profile-media-lightbox-img').getAttribute('src'), AVATAR_URL);

    // Clicking the enlarged image itself keeps lightbox open
    RTL.fireEvent.click(getByTestId('profile-media-lightbox-img'));
    assert.ok(getByTestId('profile-media-lightbox'));

    // Clicking outside (backdrop) closes only the lightbox, leaving ProfileModal open
    RTL.fireEvent.click(getByTestId('profile-media-lightbox'));
    assert.equal(queryByTestId('profile-media-lightbox'), null);
    assert.equal(profileCloseCount, 0);

    // 2. Sticky header compact avatar -> opens avatar lightbox
    RTL.fireEvent.click(getByTestId('profile-header-mini-avatar-btn'));
    assert.equal(getByTestId('profile-media-lightbox').getAttribute('data-media-kind'), 'avatar');
    RTL.fireEvent.click(getByTestId('profile-media-lightbox-close'));
    assert.equal(queryByTestId('profile-media-lightbox'), null);
    assert.equal(profileCloseCount, 0);

    // 3. Profile banner -> opens banner lightbox; Escape closes only the lightbox
    RTL.fireEvent.click(getByTestId('profile-banner-expand-btn'));
    assert.equal(getByTestId('profile-media-lightbox').getAttribute('data-media-kind'), 'header');
    assert.equal(getByTestId('profile-media-lightbox-img').getAttribute('src'), BANNER_URL);

    RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
    assert.equal(queryByTestId('profile-media-lightbox'), null);
    assert.equal(profileCloseCount, 0);
  });

  test('Default avatar emblem and gradient banner preset also expand cleanly, while + Add buttons do not trigger the lightbox', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const payload = makeProfilePayload({ avatarImage: '', headerImage: '' });

    const { getByTestId, queryByTestId } = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'bigdog',
        user: { id: 'u-bigdog-1', username: 'bigdog' },
        onClose: () => {},
        fetchProfileFn: async () => payload
      })
    );

    await RTL.waitFor(() => assert.ok(getByTestId('profile-avatar-expand-btn')));

    // Default emblem lightbox
    RTL.fireEvent.click(getByTestId('profile-avatar-expand-btn'));
    assert.ok(getByTestId('profile-media-lightbox-emblem'));
    RTL.fireEvent.click(getByTestId('profile-media-lightbox'));
    assert.equal(queryByTestId('profile-media-lightbox'), null);

    // Default gradient preset banner lightbox
    RTL.fireEvent.click(getByTestId('profile-banner-expand-btn'));
    assert.ok(getByTestId('profile-media-lightbox-preset'));
    RTL.fireEvent.click(getByTestId('profile-media-lightbox'));
    assert.equal(queryByTestId('profile-media-lightbox'), null);

    // Clicking "+ Add Banner" opens edit mode without opening the lightbox
    RTL.fireEvent.click(getByTestId('profile-add-header-btn'));
    assert.equal(queryByTestId('profile-media-lightbox'), null);
    assert.ok(getByTestId('profile-edit-form'));
  });
});
