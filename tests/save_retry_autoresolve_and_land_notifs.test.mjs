import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import { validateAnchorOffset } from '../shared/model3d.mjs';
import {
  latLngToParcelLocalMeters,
  parcelLocalOffsetToWorldLatLng
} from '../shared/sculpturePlacement.mjs';
import {
  directOwnerUpdateSculpture,
  preflightCreateSculptureOnLand
} from '../shared/mcp/landMutations.mjs';
import {
  listUserNotifications,
  notifyAfterSculpturePublished,
  notifyLandChatMessage,
  notifyLandSnapshotCaptured
} from '../shared/notificationService.mjs';
import { starUserLand } from '../shared/starredLandsService.mjs';
import { recordLandView, buildViewerDedupKey } from '../shared/landViewService.mjs';
import { insertTriggerRecord, fireTrigger, validateTriggerInput } from '../shared/triggerService.mjs';
import { decodeGeohashBounds, encodeGeohash } from '../server/services/pol.mjs';
import { buildConcisePlacementIssue } from '../client/src/utils/modelPlacementGate.js';
import {
  api,
  configureDbBusyRetryDelaysForTest,
  FRIENDLY_DB_BUSY_FALLBACK_NOTICE
} from '../client/src/utils/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.resolve(__dirname, '../worker/schema.sql'), 'utf8');

function createInMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  return {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => {
      const res = sqlite.prepare(sql).run(...params);
      return { changes: Number(res?.changes || 0), lastInsertRowid: res?.lastInsertRowid };
    },
    close: () => sqlite.close()
  };
}

function installDomEnv() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://spray.land/'
  });
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    localStorage: globalThis.localStorage,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    Element: globalThis.Element,
    Event: globalThis.Event,
    CustomEvent: globalThis.CustomEvent,
    MouseEvent: globalThis.MouseEvent,
    PointerEvent: globalThis.PointerEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    ResizeObserver: globalThis.ResizeObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame
  };
  Object.defineProperty(globalThis, 'window', { value: dom.window, configurable: true });
  Object.defineProperty(globalThis, 'document', { value: dom.window.document, configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: dom.window.localStorage, configurable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: dom.window.HTMLElement, configurable: true });
  Object.defineProperty(globalThis, 'Node', { value: dom.window.Node, configurable: true });
  Object.defineProperty(globalThis, 'Element', { value: dom.window.Element, configurable: true });
  Object.defineProperty(globalThis, 'Event', { value: dom.window.Event, configurable: true });
  Object.defineProperty(globalThis, 'CustomEvent', { value: dom.window.CustomEvent, configurable: true });
  Object.defineProperty(globalThis, 'MouseEvent', { value: dom.window.MouseEvent, configurable: true });
  Object.defineProperty(globalThis, 'PointerEvent', {
    value: dom.window.MouseEvent,
    configurable: true
  });
  Object.defineProperty(globalThis, 'KeyboardEvent', { value: dom.window.KeyboardEvent, configurable: true });
  Object.defineProperty(globalThis, 'ResizeObserver', {
    value: class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    configurable: true
  });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb) => setTimeout(() => cb(Date.now()), 0),
    configurable: true
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: (id) => clearTimeout(id),
    configurable: true
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return () => {
    dom.window.close();
    for (const [k, v] of Object.entries(prev)) {
      Object.defineProperty(globalThis, k, { value: v, configurable: true });
    }
  };
}

let cachedModalBundle = null;
async function loadSculptureModalBundle() {
  if (cachedModalBundle) return cachedModalBundle;
  const outDir = path.join(ROOT, 'node_modules', '.cache', 'test-save-retry-autoresolve');
  fs.mkdirSync(outDir, { recursive: true });
  const entryFile = path.join(outDir, 'entry.js');
  const outfile = path.join(outDir, 'SculptureModalBundle.mjs');
  fs.writeFileSync(
    entryFile,
    `export { default as SculptureModal } from ${JSON.stringify(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx')
    )};\nexport { configureDbBusyRetryDelaysForTest } from ${JSON.stringify(
      path.join(ROOT, 'client/src/utils/api.js')
    )};\n`,
    'utf8'
  );
  await esbuild.build({
    entryPoints: [entryFile],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    outfile,
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
    external: ['react', 'react-dom', 'react-dom/client', 'leaflet', 'ethers', 'xeroemoji', 'three'],
    plugins: [
      {
        name: 'stub-heavy-3d-and-css',
        setup(build) {
          build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'css-stub' }));
          build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({ contents: '', loader: 'js' }));
          build.onResolve({ filter: /SculptureViewer3D\.jsx$|LandIsometricPreview\.jsx$|ShareHubModal\.jsx$/ }, (args) => ({
            path: args.path,
            namespace: 'component-stub'
          }));
          build.onLoad({ filter: /.*/, namespace: 'component-stub' }, () => ({
            contents: `
              import React from 'react';
              export default function StubViewer(props) {
                return React.createElement('div', {
                  'data-testid': 'stub-sculpture-viewer',
                  'data-saving': props.savingArtwork ? 'true' : 'false'
                });
              }
            `,
            loader: 'js'
          }));
          build.onResolve({ filter: /sculptureThumbnailRenderer\.js$|ogShareComposer\.js$/ }, (args) => ({
            path: args.path,
            namespace: 'thumb-stub'
          }));
          build.onLoad({ filter: /.*/, namespace: 'thumb-stub' }, () => ({
            contents: `
              export const hasLive3dThumbnailGeometry = () => false;
              export const renderSculptureOgSnapshot = async () => '';
              export const renderSculptureThumbnail = async () => '';
              export const composeCenteredLogoOgPng = async () => '';
              export const projectVoxelsToIsoCubes = () => [];
              export const resolveDirectPreviewUrl = () => '';
            `,
            loader: 'js'
          }));
        }
      }
    ]
  });
  const mod = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
  cachedModalBundle = mod;
  return cachedModalBundle;
}

describe('1. Silent DB_BUSY auto-retry with SprayCanPendingLoader animation', () => {
  test('api.updateSculpture silently retries transient 503 DB_BUSY without error or notification, and falls back calmly if exhausted', async () => {
    const cleanup = installDomEnv();
    const origFetch = globalThis.fetch;
    configureDbBusyRetryDelaysForTest([10, 10, 10]);
    try {
      let attempts = 0;
      globalThis.fetch = async () => {
        attempts += 1;
        if (attempts <= 2) {
          return new Response(
            JSON.stringify({
              error:
                'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.',
              code: 'DB_BUSY',
              retryable: true
            }),
            { status: 503, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({ sculpture: { id: 'sc-1', title: 'Bottle B Green' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };

      const res = await api.updateSculpture('sc-1', { title: 'Bottle B Green' });
      assert.equal(attempts, 3, 'Should silently retry twice on DB_BUSY and succeed on attempt 3');
      assert.equal(res.sculpture.id, 'sc-1');

      // Exhausted retries -> concise calm fallback (no raw database jargon)
      let failAttempts = 0;
      globalThis.fetch = async () => {
        failAttempts += 1;
        return new Response(
          JSON.stringify({
            error:
              'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.',
            code: 'DB_BUSY',
            retryable: true
          }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      };
      await assert.rejects(
        () => api.updateSculpture('sc-1', { title: 'Bottle B Green' }),
        (err) => {
          assert.equal(err.message, FRIENDLY_DB_BUSY_FALLBACK_NOTICE);
          assert.equal(err.isTemporaryRetryable, true);
          return true;
        }
      );
      assert.equal(failAttempts, 4, 'Initial attempt + 3 configured silent retries');
    } finally {
      configureDbBusyRetryDelaysForTest(null);
      globalThis.fetch = origFetch;
      cleanup();
    }
  });
});

describe('2. Bottle B Green off-origin anchorOffset self-heal, Auto Resolve, and concise error with (i) InfoTip', () => {
  test('validateAnchorOffset accepts parcel-local coordinates when baseOffset compensates for drifted origin', () => {
    const vol = { widthMeters: 3.66, depthMeters: 5.18, heightMeters: 1.0 };
    // Without baseOffset: raw dx=25.61m exceeds 20m limit
    const rejected = validateAnchorOffset({ dx: 25.61, dy: 0, dz: 21.51 }, { parcelVolume: vol });
    assert.ok(rejected.error, 'Raw >20m without baseOffset should still reject');

    // With baseOffset = (-25.61, -21.51): parcel-local position is (0, 0), strictly inside land!
    const accepted = validateAnchorOffset(
      { dx: 25.61, dy: 0, dz: 21.51, yaw: -124, scale: 0.544 },
      { parcelVolume: vol, baseOffset: { baseX: -25.61, baseZ: -21.51 } }
    );
    assert.equal(accepted.error, null);
    assert.equal(accepted.offset.dx, 25.61);
    assert.equal(accepted.offset.dz, 21.51);
  });

  test('Backend directOwnerUpdateSculpture saves off-origin Bottle B Green cleanly and self-heals lat/lng & dx/dz to parcel center', async () => {
    const db = createInMemoryDb();
    try {
      const now = new Date().toISOString();
      const owner = {
        id: 'u-henderson-owner',
        name: 'BigDog',
        username: 'bigdog',
        walletAddress: '0x1111111111111111111111111111111111111111'
      };
      await db.run(
        `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
        [owner.id, 'bigdog@example.com', owner.name, owner.username, owner.walletAddress, now, now]
      );

      // Parcel volume at Henderson NV (12ft x 17ft x 3.3ft = 3.66m x 5.18m x 1.0m)
      const volCenterLat = 36.0565;
      const volCenterLng = -115.0525;
      const drifted = parcelLocalOffsetToWorldLatLng(volCenterLat, volCenterLng, -25.61, -21.51, 0);
      const geohash = encodeGeohash(drifted.lat, drifted.lng, 8);
      const parcelId = `GLAND-${geohash.toUpperCase()}`;

      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
        [parcelId, geohash, drifted.lat, drifted.lng, owner.id, owner.walletAddress, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, rotation_deg, base_altitude_m, updated_at)
         VALUES (?, ?, ?, 3.66, 5.18, 1.0, 0, 0, ?)`,
        [parcelId, volCenterLat, volCenterLng, now]
      );
      await db.run(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, parcel_id, geohash, place_name, country, timezone, voxels_json, voxel_count,
          pol_score, pol_json, proof_hash,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash,
          royalty_receiver, hidden, terms_accepted_version, created_at
        ) VALUES (
          'sc-bottle', 'Bottle B Green', 'Green bottle model', ?, '@bigdog', 'bigdog@example.com', ?,
          ?, ?, ?, ?, 'Henderson, Nevada', 'US', 'UTC', '[]', 0,
          100, '{}', 'hash-bottle',
          'bafymeta', 'bafymodel', 'bafyimg', 'https://ipfs.io/ipfs/',
          46630, 'Robinhood Chain Testnet', '0x2222222222222222222222222222222222222222', '11', '0xtx11',
          ?, 0, '2026-01-01', ?
        )`,
        [owner.id, owner.walletAddress, drifted.lat, drifted.lng, parcelId, geohash, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO sculpture_models (sculpture_id, parcel_id, model_format, mime_type, source_type, model_url, byte_length, scale, rotation_y, updated_at)
         VALUES ('sc-bottle', ?, 'glb', 'model/gltf-binary', 'url', 'https://example.com/bottle.glb', 1024, 0.544, 0, ?)`,
        [parcelId, now]
      );
      await db.run(
        `INSERT INTO sculpture_anchors (sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, mesh_stats_json, updated_at)
         VALUES ('sc-bottle', ?, 25.61, 0, 21.51, -124, 1, ?, ?)`,
        [parcelId, JSON.stringify({ bbox: { width: 0.78, height: 0.9, depth: 0.78 }, transformScale: 0.544 }), now]
      );

      // Verify exact pre-fix world spot before saving
      const worldBefore = parcelLocalOffsetToWorldLatLng(drifted.lat, drifted.lng, 25.61, 21.51, 0);

      const saved = await directOwnerUpdateSculpture(db, {
        sculptureId: 'sc-bottle',
        user: owner,
        body: {
          title: 'Bottle B Green',
          description: 'Green bottle model',
          scale: 0.544,
          anchorOffset: { dx: 25.61, dy: 0, dz: 21.51, yaw: -124, pitch: 0, roll: 0, scale: 0.544 }
        }
      });

      assert.ok(saved.sculpture, 'Bottle B Green update must succeed instead of failing anchorOffset bounds');
      assert.ok(
        Math.abs(saved.sculpture.anchorOffset.dx) < 0.05 &&
          Math.abs(saved.sculpture.anchorOffset.dz) < 0.05,
        `Expected self-healed dx/dz near 0, got (${saved.sculpture.anchorOffset.dx}, ${saved.sculpture.anchorOffset.dz})`
      );
      const worldAfter = parcelLocalOffsetToWorldLatLng(
        saved.sculpture.lat,
        saved.sculpture.lng,
        saved.sculpture.anchorOffset.dx,
        saved.sculpture.anchorOffset.dz,
        0
      );
      assert.ok(
        Math.abs(worldAfter.lat - worldBefore.lat) < 1e-5 &&
          Math.abs(worldAfter.lng - worldBefore.lng) < 1e-5,
        'Re-anchoring must preserve the exact 3D world position'
      );

      // Also verify placing a NEW item on this shifted-geohash parcel anchors directly to land_volumes center!
      const preflight = await preflightCreateSculptureOnLand(db, {
        parcelCtx: {
          parcelId,
          geohash,
          bounds: decodeGeohashBounds(geohash)
        },
        payload: {
          title: 'Fresh Companion Art',
          description: 'New voxel sculpture on shifted parcel',
          voxels: [
            { x: 0, y: 0.05, z: 0, color: '#00f5d4' },
            { x: 0.05, y: 0.05, z: 0, color: '#ff006e' },
            { x: 0, y: 0.1, z: 0, color: '#ffd166' }
          ],
          autoFit: true
        }
      });
      const newBase = latLngToParcelLocalMeters(preflight.lat, preflight.lng, {
        centerLat: volCenterLat,
        centerLng: volCenterLng,
        rotationDeg: 0
      });
      assert.ok(
        Math.abs(newBase.baseX) < 0.05 && Math.abs(newBase.baseZ) < 0.05,
        'Newly created artwork must anchor to parcelVolume center instead of a 25m-away geohash center'
      );
      assert.ok(
        Math.abs(preflight.anchorOffset.dx) < 3 && Math.abs(preflight.anchorOffset.dz) < 3,
        'Newly created artwork must have small parcel-local anchorOffset'
      );
    } finally {
      db.close();
    }
  });

  test('buildConcisePlacementIssue keeps main copy short & plain-English while moving technical details into InfoTip', () => {
    const anchorIssue = buildConcisePlacementIssue({
      propError: 'anchorOffset out of parcel landmark bounds (|dx|,|dz| <= 20m, -5m <= dy <= 30m).'
    });
    assert.ok(!anchorIssue.summary.includes('|dx|'), 'Summary must hide raw |dx|,|dz| math');
    assert.ok(anchorIssue.summary.length < 55, 'Summary must be short');
    assert.ok(anchorIssue.detailText.length > 20, 'InfoTip detail must explain clearly');

    const oversizeIssue = buildConcisePlacementIssue({
      livePlacement: { reason: 'exceeds_land_bounds', maxScaleForLand: 1.13 },
      editScale: 4.5,
      artworkDimsLabel: '12×14×12ft',
      landDimsLabel: '12×17×3.3ft'
    });
    assert.equal(oversizeIssue.summary, 'Too big to fit this land.');
    assert.match(oversizeIssue.detailText, /1\.13×/);
  });

  test('SculptureModal UI shows concise error with (i) InfoTip, animates SprayCanPendingLoader across silent DB_BUSY retries, and saves cleanly', async () => {
    const cleanup = installDomEnv();
    const origFetch = globalThis.fetch;
    let resetBundleDelays = () => {};
    try {
      const React = (await import('react')).default;
      const RTL = await import('@testing-library/react');
      const {
        SculptureModal,
        configureDbBusyRetryDelaysForTest: configureBundleRetryDelays
      } = await loadSculptureModalBundle();
      configureBundleRetryDelays([25, 25]);
      resetBundleDelays = () => configureBundleRetryDelays(null);

      let putAttempts = 0;
      const parcel = {
        parcelId: 'GLAND-BOTTLE1',
        customName: 'Henderson Lot',
        ownerSub: 'u-owner',
        volume: {
          centerLat: 36.0565,
          centerLng: -115.0525,
          widthMeters: 3.66,
          depthMeters: 5.18,
          heightMeters: 1.0,
          rotationDeg: 0
        }
      };
      const bottle = {
        id: 'sc-bottle-ui',
        title: 'Bottle B Green',
        description: 'Green bottle',
        creatorSub: 'u-owner',
        parcelId: 'GLAND-BOTTLE1',
        lat: 36.0565,
        lng: -115.0525,
        modelType: 'custom-3d',
        customModel: { format: 'glb', scale: 4.0 },
        scale: 4.0,
        meshStats: { bbox: { width: 0.78, height: 0.9, depth: 0.78 }, transformScale: 4.0 },
        anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: -124, scale: 4.0 },
        voxels: [],
        voxelCount: 0
      };

      globalThis.fetch = async (url, opts = {}) => {
        const u = String(url);
        if (u.includes('/api/lands/GLAND-BOTTLE1') && (!opts.method || opts.method === 'GET')) {
          return new Response(JSON.stringify({ parcel, sculptures: [bottle] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (u.includes('/api/sculptures/sc-bottle-ui') && opts.method === 'PUT') {
          putAttempts += 1;
          if (putAttempts === 1) {
            return new Response(
              JSON.stringify({
                error:
                  'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.',
                code: 'DB_BUSY',
                retryable: true
              }),
              { status: 503, headers: { 'Content-Type': 'application/json' } }
            );
          }
          const body = JSON.parse(opts.body || '{}');
          return new Response(
            JSON.stringify({
              sculpture: {
                ...bottle,
                scale: body.scale,
                anchorOffset: body.anchorOffset
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/api/sculptures/sc-bottle-ui')) {
          return new Response(JSON.stringify({ sculpture: bottle }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: bottle,
          user: { id: 'u-owner', username: 'bigdog', walletAddress: '0x1111111111111111111111111111111111111111' },
          allParcels: [parcel],
          allSculptures: [bottle],
          onClose: () => {}
        })
      );

      // 1) Concise error banner + (i) InfoTip right next to it
      await RTL.waitFor(() => {
        const summary = view.getByTestId('sculpture-placement-summary');
        assert.match(summary.textContent, /Too big to fit this land/i);
        assert.ok(!summary.textContent.includes('exceeds the'), 'Verbose dimensions should live inside (i), not the banner');
      });
      const infoTipWrap = view.getByTestId('sculpture-placement-info-tip');
      const infoBtn = infoTipWrap.querySelector('button.info-tip-btn');
      assert.ok(infoBtn, 'Placement error must render an (i) InfoTip button');
      RTL.fireEvent.click(infoBtn);
      await RTL.waitFor(() => {
        const body = view.getByTestId('sculpture-placement-info-body');
        assert.match(body.textContent, /Auto Resolve/i);
      });

      // 2) Tap Auto Resolve & Save -> hits 503 DB_BUSY first, shows SprayCanPendingLoader without error flash, retries silently & succeeds!
      const autoResolveSaveBtn = view.getByTestId('sculpture-auto-resolve-save-btn');
      let sawSprayLoader = false;
      await RTL.act(async () => {
        RTL.fireEvent.click(autoResolveSaveBtn);
        await new Promise((r) => setTimeout(r, 8));
        if (view.queryByTestId('sculpture-save-spray-loader')) {
          sawSprayLoader = true;
        }
      });

      await RTL.waitFor(() => {
        assert.equal(putAttempts, 2, 'Should have silently retried once after DB_BUSY');
        assert.equal(view.queryByTestId('sculpture-placement-blocked'), null);
        assert.ok(
          !view.container.textContent.includes('Database is briefly busy'),
          'Must NEVER flash the raw Database is briefly busy error while retrying'
        );
      });
      assert.equal(sawSprayLoader, true, 'SprayCanPendingLoader animation must appear while waiting on retry');
    } finally {
      resetBundleDelays();
      globalThis.fetch = origFetch;
      cleanup();
    }
  });
});

describe('3. Land interaction notifications reach the Land Owner (including Deed owner) and never self-notify', () => {
  test('Art placement, artwork edit, Land Chat, Trigger fire, Star, Snapshot, and IRL Visit all notify owner and skip self-actions', async () => {
    const db = createInMemoryDb();
    try {
      const now = new Date().toISOString();
      const owner = {
        id: 'u-land-owner',
        username: 'landowner',
        walletAddress: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      };
      const visitor = {
        id: 'u-visitor-bob',
        username: 'bob',
        walletAddress: '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
      };
      for (const u of [owner, visitor]) {
        await db.run(
          `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
           VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`,
          [u.id, `${u.username}@example.com`, u.username, u.username, u.walletAddress, now, now]
        );
      }

      const parcelId = 'GLAND-NOTIF1';
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES (?, '9q8yyk8a', 37.775, -122.419, 'u-old-creator', '0xcccccccccccccccccccccccccccccccccccccccc', ?, 1, ?)`,
        [parcelId, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, rotation_deg, base_altitude_m, updated_at)
         VALUES (?, 37.775, -122.419, 10, 10, 10, 0, 0, ?)`,
        [parcelId, now]
      );
      await db.run(
        `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
         VALUES (?, ?, ?, 'Neon Plaza', 'Open art plaza', ?)`,
        [parcelId, owner.id, owner.walletAddress, now]
      );
      // Deed owner takes priority (simulates purchased/transferred Land Deed NFT)
      await db.run(
        `INSERT INTO land_deed_nfts (parcel_id, token_id, contract_address, owner_sub, owner_address, tx_hash, minted_at, updated_at)
         VALUES (?, '42', '0xdddddddddddddddddddddddddddddddddddddddd', ?, ?, '0xtx', ?, ?)`,
        [parcelId, owner.id, owner.walletAddress, now, now]
      );
      await db.run(
        `INSERT INTO land_contributors (id, parcel_id, contributor_sub, contributor_name, added_by_sub, can_edit_sculptures, created_at, updated_at)
         VALUES ('lc-1', ?, ?, '@bob', ?, 1, ?, ?)`,
        [parcelId, visitor.id, owner.id, now, now]
      );
      await db.run(
        `INSERT INTO land_settings (parcel_id, owner_sub, owner_address, freeze_placements, require_approval, allow_agent_erase, allow_contributor_edits, updated_at)
         VALUES (?, ?, ?, 0, 0, 0, 1, ?)`,
        [parcelId, owner.id, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, parcel_id, geohash, place_name, country, timezone, voxels_json, voxel_count,
          pol_score, pol_json, proof_hash,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash,
          royalty_receiver, hidden, terms_accepted_version, created_at
        ) VALUES (
          'sc-plaza-1', 'Neon Tower', 'Original art', ?, '@landowner', 'landowner@example.com', ?,
          37.775, -122.419, ?, '9q8yyk8a', 'SF', 'US', 'UTC', ?, 1,
          100, '{}', 'hash-1',
          'bafymeta', 'bafymodel', 'bafyimg', 'https://ipfs.io/ipfs/',
          46630, 'Robinhood Chain Testnet', '0x2222222222222222222222222222222222222222', '12', '0xtx12',
          ?, 0, '2026-01-01', ?
        )`,
        [owner.id, owner.walletAddress, parcelId, JSON.stringify([{ x: 0, y: 0.05, z: 0, color: '#00f5d4' }]), owner.walletAddress, now]
      );

      // 1) New sculpture placed on land -> notifies owner
      await notifyAfterSculpturePublished(db, {
        parcelId,
        sculptureId: 'sc-plaza-new',
        sculptureTitle: 'Glow Cat',
        creatorSub: visitor.id,
        creatorName: '@bob'
      });

      // 2) Contributor updates artwork on land -> notifies owner
      await directOwnerUpdateSculpture(db, {
        sculptureId: 'sc-plaza-1',
        user: visitor,
        body: { title: 'Neon Tower v2', description: 'Refined lighting' }
      });

      // 3) Land Chat message -> notifies owner (zero plaintext)
      await notifyLandChatMessage(db, {
        parcelId,
        sculptureId: 'sc-plaza-1',
        senderSub: visitor.id,
        senderName: '@bob'
      });

      // 4) Trigger fired on land -> notifies owner
      const validatedTrig = await validateTriggerInput(db, {
        parcelId,
        input: {
          name: 'Secret Portal',
          triggerType: 'press_tap',
          actionType: 'notify',
          cooldownSec: 0
        }
      });
      const trig = await insertTriggerRecord(db, {
        validated: validatedTrig,
        createdBySub: owner.id,
        createdByRole: 'landholder',
        creatorSignerAddress: owner.walletAddress
      });
      await fireTrigger(db, { triggerId: trig.id, user: visitor });

      // 5) Land starred -> notifies owner once (repeat star deduped!)
      await starUserLand(db, { userSub: visitor.id, parcelId });
      await starUserLand(db, { userSub: visitor.id, parcelId, note: 'Love this spot' });

      // 6) Camera snapshot taken on land -> notifies owner
      await notifyLandSnapshotCaptured(db, {
        parcelId,
        sculptureId: 'sc-plaza-1',
        snapshotId: 'snap-123',
        actorSub: visitor.id,
        actorName: '@bob'
      });

      // 7) IRL in-person visit -> notifies owner (and notifyOwner: false suppresses duplicate during publish)
      await recordLandView(db, {
        parcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ userId: visitor.id }),
        verifiedInPerson: true
      });

      // Self-actions by owner MUST NOT self-notify
      await starUserLand(db, { userSub: owner.id, parcelId });
      await notifyLandChatMessage(db, { parcelId, senderSub: owner.id, senderName: '@landowner' });
      await fireTrigger(db, { triggerId: trig.id, user: owner });

      const ownerInbox = await listUserNotifications(db, owner.id, { limit: 30, history: true });
      const titles = ownerInbox.notifications.map((n) => n.title);
      const eventTypes = ownerInbox.notifications.map((n) => n.meta?.eventType || n.category);

      assert.ok(titles.some((t) => t.includes('Glow Cat')), 'Owner must be notified when new art is placed');
      assert.ok(titles.some((t) => t.includes('Neon Tower v2')), 'Owner must be notified when contributor edits art');
      assert.ok(titles.some((t) => /Land Chat/i.test(t)), 'Owner must be notified on Land Chat message');
      assert.ok(titles.some((t) => t.includes('Secret Portal')), 'Owner must be notified when trigger fires');
      assert.equal(
        eventTypes.filter((e) => e === 'land_starred').length,
        1,
        'Owner must be notified exactly once when a user stars their land'
      );
      assert.ok(eventTypes.includes('land_snapshot'), 'Owner must be notified when snapshot is taken on land');
      assert.ok(eventTypes.includes('land_irl_visit'), 'Owner must be notified on IRL check-in/visit');
      assert.ok(
        !ownerInbox.notifications.some((n) => n.meta?.actorSub === owner.id),
        'Owner must NEVER receive self-notifications for their own actions'
      );
    } finally {
      db.close();
    }
  });
});
