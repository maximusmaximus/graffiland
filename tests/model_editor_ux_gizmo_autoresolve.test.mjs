import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  GIZMO_BALL_RADIUS_FRACTION,
  GIZMO_BALL_SIDE_FRACTION,
  computeBoxGizmoSizing,
  computeScreenEdgeBallRadius
} from '../client/src/utils/gizmoHandleSizing.js';
import {
  buildPlacementItemFromSculpture,
  computeAutoResolvePlacement,
  resolveSculpturePlacement
} from '../shared/sculpturePlacement.mjs';
import { directOwnerUpdateSculpture } from '../shared/mcp/landMutations.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.resolve(__dirname, '../worker/schema.sql'), 'utf8');

function createInMemoryDbAdapter() {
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

describe('15% Rectangle-Side Gizmo Ball Sizing (All 3D Views)', () => {
  test('1. computeBoxGizmoSizing sizes corner & face balls at 15% of each rectangle side across small, medium, and large models', () => {
    assert.equal(GIZMO_BALL_SIDE_FRACTION, 0.15);
    assert.equal(GIZMO_BALL_RADIUS_FRACTION, 0.075);

    // Small spiral artwork (0.30m x 0.24m x 0.30m) — previously crushed by oversized 0.11m spheres
    const small = computeBoxGizmoSizing({ footW: 0.3, footH: 0.24, footD: 0.3 });
    assert.ok(
      small.cornerDiameter > 0.03 && small.cornerDiameter <= 0.3 * 0.15 + 0.001,
      `Expected small corner diameter <= 15% of 0.30m (0.045m), got ${small.cornerDiameter.toFixed(4)}m`
    );
    assert.ok(
      Math.abs(small.faceBallDiameters.front - 0.24 * 0.15) < 0.001,
      `Expected front face diameter ~0.036m (15% of min(0.30, 0.24)), got ${small.faceBallDiameters.front.toFixed(4)}m`
    );
    assert.ok(
      Math.abs(small.faceBallDiameters.top - 0.3 * 0.15) < 0.001,
      `Expected top face diameter ~0.045m (15% of 0.30m), got ${small.faceBallDiameters.top.toFixed(4)}m`
    );

    // Medium sculpture (2.0m x 1.2m x 1.0m)
    const med = computeBoxGizmoSizing({ footW: 2.0, footH: 1.2, footD: 1.0 });
    assert.ok(Math.abs(med.cornerDiameter - 1.0 * 0.15) < 0.001);
    assert.ok(Math.abs(med.faceBallDiameters.front - 1.2 * 0.15) < 0.001);
    assert.ok(Math.abs(med.faceBallDiameters.right - 1.0 * 0.15) < 0.001);

    // Large sculpture (6.0m x 4.0m x 5.0m)
    const large = computeBoxGizmoSizing({ footW: 6.0, footH: 4.0, footD: 5.0 });
    assert.ok(large.cornerDiameter <= 5.0 * 0.15 + 0.002);
    assert.ok(Math.abs(large.faceBallDiameters.front - 4.0 * 0.15) < 0.002);
  });

  test('2. computeScreenEdgeBallRadius keeps 3D map corner balls at 15% of projected rectangle side', () => {
    const rSmall = computeScreenEdgeBallRadius(40);
    assert.ok(Math.abs(rSmall * 2 - 40 * 0.15) < 0.05);
    const rMed = computeScreenEdgeBallRadius(120);
    assert.ok(Math.abs(rMed * 2 - 120 * 0.15) < 0.05);
    // Capped gracefully for huge zoomed-in screens so balls stay crisp
    const rHuge = computeScreenEdgeBallRadius(500);
    assert.ok(rHuge <= 14);
  });
});

describe('Auto Resolve Placement & Move to Another Land (Unit + SQLite Backend)', () => {
  test('3. computeAutoResolvePlacement resolves same-land intersections AND moves to another eligible Land when current Land is blocked by "First Plant 🌿"', () => {
    // Scenario A: Same Land has plenty of open room -> repositions cleanly inside same Land
    const spaciousVol = {
      parcelId: 'GLAND-SPACIOUS',
      centerLat: 39.73,
      centerLng: -121.84,
      widthMeters: 10,
      depthMeters: 10,
      heightMeters: 8,
      rotationDeg: 0
    };
    const blockerA = buildPlacementItemFromSculpture(
      {
        id: 'sc-plant',
        title: 'First Plant 🌿',
        lat: spaciousVol.centerLat,
        lng: spaciousVol.centerLng,
        baseDimensions: { width: 2, height: 2, depth: 2 },
        anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 }
      },
      spaciousVol
    );
    const targetA = buildPlacementItemFromSculpture(
      {
        id: 'sc-spiral',
        title: 'Spiral',
        lat: spaciousVol.centerLat,
        lng: spaciousVol.centerLng,
        baseDimensions: { width: 1.5, height: 1.5, depth: 1.5 },
        anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 }
      },
      spaciousVol
    );
    const resSame = computeAutoResolvePlacement({
      currentParcel: { parcelId: 'GLAND-SPACIOUS', landName: 'Twin Palms', volume: spaciousVol },
      targetId: 'sc-spiral',
      targetTransform: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0, scale: 1 },
      items: [blockerA, targetA],
      candidateOtherLands: []
    });
    assert.equal(resSame.ok, true);
    assert.equal(resSame.movedLand, false);
    const verifySame = resolveSculpturePlacement({
      parcelVolume: spaciousVol,
      targetId: 'sc-spiral',
      targetTransform: resSame.transform,
      items: [blockerA, targetA]
    });
    assert.equal(verifySame.ok, true, 'Auto-resolved same-land placement must pass strict bounds & collision checks');

    // Scenario B: Current Land is completely packed by "First Plant 🌿" (cannot fit without intersecting or pushing outside bounds!)
    const tightVol = {
      parcelId: 'GLAND-TIGHT',
      centerLat: 39.73885,
      centerLng: -121.84794,
      widthMeters: 3.0,
      depthMeters: 3.0,
      heightMeters: 2.8,
      rotationDeg: 0
    };
    const openOtherVol = {
      parcelId: 'GLAND-OPEN',
      centerLat: 39.739,
      centerLng: -121.848,
      widthMeters: 12.0,
      depthMeters: 12.0,
      heightMeters: 10.0,
      rotationDeg: 0
    };
    const hugePlant = buildPlacementItemFromSculpture(
      {
        id: 'sc-first-plant',
        title: 'First Plant 🌿',
        lat: tightVol.centerLat,
        lng: tightVol.centerLng,
        baseDimensions: { width: 2.85, height: 2.65, depth: 2.85 },
        anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 }
      },
      tightVol
    );
    const spiralTight = buildPlacementItemFromSculpture(
      {
        id: 'sc-spiral-tight',
        title: 'Spiral',
        lat: tightVol.centerLat,
        lng: tightVol.centerLng,
        baseDimensions: { width: 2.2, height: 2.0, depth: 2.2 },
        anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 }
      },
      tightVol
    );
    // Confirm the initial placement produces the exact intersection/bounds error
    const blocked = resolveSculpturePlacement({
      parcelVolume: tightVol,
      targetId: 'sc-spiral-tight',
      targetTransform: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0, scale: 1 },
      items: [hugePlant, spiralTight]
    });
    assert.equal(blocked.ok, false);
    assert.match(blocked.message, /First Plant 🌿/);

    // Auto-resolve should move Spiral to the open alternative Land!
    const resMoved = computeAutoResolvePlacement({
      currentParcel: { parcelId: 'GLAND-TIGHT', landName: 'Twin Palms', volume: tightVol },
      targetId: 'sc-spiral-tight',
      targetTransform: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0, scale: 1 },
      items: [hugePlant, spiralTight],
      candidateOtherLands: [
        {
          parcelId: 'GLAND-OPEN',
          landName: 'Open Meadow',
          volume: openOtherVol,
          existingItems: [],
          distanceMeters: 25
        }
      ]
    });
    assert.equal(resMoved.ok, true);
    assert.equal(resMoved.movedLand, true);
    assert.equal(resMoved.targetParcelId, 'GLAND-OPEN');
    assert.equal(resMoved.targetLandName, 'Open Meadow');
    assert.equal(resMoved.transform.scale, 1);
  });

  test('4. Backend directOwnerUpdateSculpture supports moving a sculpture to another eligible Land via targetParcelId and blocks frozen non-owned lands', async () => {
    const db = createInMemoryDbAdapter();
    try {
      const now = new Date().toISOString();
      const owner = {
        id: 'u-owner-move',
        name: 'BigDog',
        username: 'bigdog',
        walletAddress: '0x1111111111111111111111111111111111111111'
      };
      await db.run(
        `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [owner.id, 'bigdog@example.com', owner.name, owner.username, owner.walletAddress, '{}', now, now]
      );

      // Source parcel (crowded), Destination parcel (owned & open), Frozen other-owner parcel
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES ('GLAND-SRC', '9r1652a', 39.73, -121.84, ?, ?, ?, 2, ?)`,
        [owner.id, owner.walletAddress, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, rotation_deg, base_altitude_m, updated_at)
         VALUES ('GLAND-SRC', 39.73, -121.84, 3.0, 3.0, 3.0, 0, 0, ?)`,
        [now]
      );
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES ('GLAND-DEST', '9r1652b', 39.731, -121.841, ?, ?, ?, 0, ?)`,
        [owner.id, owner.walletAddress, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, rotation_deg, base_altitude_m, updated_at)
         VALUES ('GLAND-DEST', 39.731, -121.841, 14.0, 14.0, 12.0, 0, 0, ?)`,
        [now]
      );
      await db.run(
        `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
         VALUES ('GLAND-DEST', ?, ?, 'Open Meadow', 'Spacious land', ?)`,
        [owner.id, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES ('GLAND-FROZEN', '9r1652c', 39.732, -121.842, 'u-someone-else', '0x2222222222222222222222222222222222222222', '0x2222222222222222222222222222222222222222', 0, ?)`,
        [now]
      );
      await db.run(
        `INSERT INTO land_settings (parcel_id, owner_sub, owner_address, freeze_placements, require_approval, allow_agent_erase, allow_contributor_edits, updated_at)
         VALUES ('GLAND-FROZEN', 'u-someone-else', '0x2222222222222222222222222222222222222222', 1, 0, 0, 0, ?)`,
        [now]
      );

      // Seed target sculpture on GLAND-SRC
      const voxelsJson = JSON.stringify([
        { x: -0.5, y: 0, z: -0.5, color: '#00f5d4' },
        { x: 0.5, y: 1.0, z: 0.5, color: '#ff3e7f' }
      ]);
      await db.run(
        `INSERT INTO sculptures (
           id, title, description, creator_sub, creator_name, creator_email, recipient_address,
           lat, lng, geohash, parcel_id, place_name, voxels_json, voxel_count,
           pol_score, pol_json, proof_hash,
           ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
           chain_id, chain_name, contract_address, token_id, tx_hash,
           royalty_receiver, hidden, terms_accepted_version, created_at
         )
         VALUES (
           'sc-spiral-move', 'Spiral', 'Spinning art', ?, 'BigDog', 'bigdog@example.com', ?,
           39.73, -121.84, '9r1652a', 'GLAND-SRC', 'Twin Palms', ?, 2,
           95, '{}', '0xproof1',
           'bafymeta', 'bafymodel', 'bafyimg', 'https://ipfs.io/ipfs/',
           46630, 'Robinhood Chain Testnet', '0x2222222222222222222222222222222222222222', '7', '0xtx7',
           ?, 0, '2026-01-01', ?
         )`,
        [owner.id, owner.walletAddress, voxelsJson, owner.walletAddress, now]
      );
      await db.run(
        `INSERT INTO sculpture_anchors (sculpture_id, parcel_id, dx, dy, dz, yaw, mesh_stats_json, updated_at)
         VALUES ('sc-spiral-move', 'GLAND-SRC', 0, 0, 0, 0, ?, ?)`,
        [JSON.stringify({ bbox: { width: 1.2, height: 1.2, depth: 1.2 }, transformScale: 1 }), now]
      );

      const pinSculptureFn = async () => ({
        metadataCid: 'bafymeta-updated',
        modelCid: 'bafymodel-updated',
        imageCid: 'bafyimg-updated',
        gatewayUrl: 'https://ipfs.io/ipfs/bafymeta-updated'
      });

      // Frozen land owned by someone else must be rejected
      await assert.rejects(
        () =>
          directOwnerUpdateSculpture(db, {
            sculptureId: 'sc-spiral-move',
            user: owner,
            pinSculptureFn,
            body: {
              targetParcelId: 'GLAND-FROZEN',
              scale: 1,
              anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0, scale: 1 }
            }
          }),
        (err) => (err?.statusCode === 403 || err?.status === 403) && /frozen/i.test(err.message)
      );

      // Move cleanly into GLAND-DEST
      const res = await directOwnerUpdateSculpture(db, {
        sculptureId: 'sc-spiral-move',
        user: owner,
        pinSculptureFn,
        body: {
          targetParcelId: 'GLAND-DEST',
          scale: 1,
          anchorOffset: { dx: 1.2, dy: 0, dz: -0.5, yaw: 15, pitch: 0, roll: 0, scale: 1 }
        }
      });
      assert.ok(res.sculpture);
      assert.equal(res.movedParcel?.fromParcelId, 'GLAND-SRC');
      assert.equal(res.movedParcel?.toParcelId, 'GLAND-DEST');
      assert.equal(res.movedParcel?.toLandName, 'Open Meadow');
      assert.equal(res.sculpture.parcelId, 'GLAND-DEST');

      const scRow = await db.get('SELECT parcel_id, geohash FROM sculptures WHERE id = ?', ['sc-spiral-move']);
      assert.equal(scRow.parcel_id, 'GLAND-DEST');
      assert.equal(scRow.geohash, '9r1652b');
      const anchorRow = await db.get('SELECT parcel_id, dx, dz FROM sculpture_anchors WHERE sculpture_id = ?', ['sc-spiral-move']);
      assert.equal(anchorRow.parcel_id, 'GLAND-DEST');
      assert.equal(anchorRow.dx, 1.2);
      assert.equal(anchorRow.dz, -0.5);
      const srcLand = await db.get('SELECT sculpture_count FROM land_parcels WHERE parcel_id = ?', ['GLAND-SRC']);
      const destLand = await db.get('SELECT sculpture_count FROM land_parcels WHERE parcel_id = ?', ['GLAND-DEST']);
      assert.equal(srcLand.sculpture_count, 1);
      assert.equal(destLand.sculpture_count, 1);
    } finally {
      db.close();
    }
  });
});

describe('SculptureModal Complete Editor UX (All 8 User Requirements)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  const compiledCache = new Map();

  async function loadJsxModule(relPath) {
    if (compiledCache.has(relPath)) return compiledCache.get(relPath);
    const absPath = path.join(ROOT, relPath);
    const outDir = path.join(ROOT, 'node_modules', '.cache', 'test-jsx-model-editor-ux');
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, relPath.replace(/[^a-zA-Z0-9._-]/g, '_') + '.mjs');
    await esbuild.build({
      entryPoints: [absPath],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      jsx: 'automatic',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      define: { 'import.meta.env.VITE_API_BASE': '""' },
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'three', 'leaflet', 'ethers', 'xeroemoji', 'qrcode'],
      plugins: [
        {
          name: 'ignore-css-and-maplibre',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'empty-css', namespace: 'empty-css' }));
            build.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({ contents: '', loader: 'js' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'empty-url', namespace: 'empty-url' }));
            build.onLoad({ filter: /.*/, namespace: 'empty-url' }, () => ({ contents: 'export default "";', loader: 'js' }));
            build.onResolve({ filter: /^maplibre-gl/ }, () => ({ path: 'mock-maplibre', namespace: 'mock-maplibre' }));
            build.onLoad({ filter: /.*/, namespace: 'mock-maplibre' }, () => ({
              contents: 'export default {}; export const Map = class {};',
              loader: 'js'
            }));
          }
        }
      ]
    });
    const mod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
    compiledCache.set(relPath, mod);
    return mod;
  }

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/',
      pretendToBeVisual: true
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.Element = dom.window.Element;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    dom.window.innerWidth = 1280;
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
  });

  test('5. Verifies map (i) info, minimized Metadata/Transfer, hidden Tx, blur auto-save, Save panel above Modify, model click -> Modify, positioning-only errors with Auto Resolve & Save (including move to another Land), bottom-right 2x Undo/Redo/Save, and top-left (i) instructions', async () => {
    const { default: SculptureModal } = await loadJsxModule('client/src/components/SculptureModal.jsx');
    const user = {
      id: 'u-editor-1',
      username: 'bigdog',
      walletAddress: '0x1111111111111111111111111111111111111111'
    };
    const crowdedParcel = {
      parcelId: 'GLAND-TWINPALMS',
      customName: 'Twin Palms',
      description: 'Original patio description',
      ownerSub: user.id,
      lat: 39.73885,
      lng: -121.84794,
      widthMeters: 3.0,
      depthMeters: 3.0,
      heightMeters: 2.8,
      volume: {
        parcelId: 'GLAND-TWINPALMS',
        centerLat: 39.73885,
        centerLng: -121.84794,
        widthMeters: 3.0,
        depthMeters: 3.0,
        heightMeters: 2.8,
        rotationDeg: 0
      },
      frozen: false
    };
    const openOtherParcel = {
      parcelId: 'GLAND-MEADOW',
      customName: 'Open Meadow',
      description: 'Big open land',
      ownerSub: user.id,
      lat: 39.739,
      lng: -121.848,
      widthMeters: 14.0,
      depthMeters: 14.0,
      heightMeters: 12.0,
      volume: {
        parcelId: 'GLAND-MEADOW',
        centerLat: 39.739,
        centerLng: -121.848,
        widthMeters: 14.0,
        depthMeters: 14.0,
        heightMeters: 12.0,
        rotationDeg: 0
      },
      frozen: false
    };
    const firstPlant = {
      id: 'sc-first-plant',
      title: 'First Plant 🌿',
      parcelId: crowdedParcel.parcelId,
      creatorSub: user.id,
      lat: crowdedParcel.lat,
      lng: crowdedParcel.lng,
      baseDimensions: { width: 2.85, height: 2.65, depth: 2.85 },
      anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 },
      scale: 1,
      voxels: [{ x: 0, y: 0, z: 0, color: '#22c55e' }]
    };
    const spiral = {
      id: 'sc-spiral-1',
      title: 'Spiral',
      description: 'Cyan spiral',
      parcelId: crowdedParcel.parcelId,
      parcelName: crowdedParcel.customName,
      creatorSub: user.id,
      creatorUsername: 'bigdog',
      ownerAddress: user.walletAddress,
      recipientAddress: user.walletAddress,
      lat: crowdedParcel.lat,
      lng: crowdedParcel.lng,
      baseDimensions: { width: 2.2, height: 2.0, depth: 2.2 },
      anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 },
      scale: 1,
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
      viewerIsLandOwner: true,
      chain: {
        tokenId: '7',
        txHash: '0xdeadbeef1234',
        contractAddress: '0x2222222222222222222222222222222222222222',
        chainName: 'Robinhood Chain Testnet'
      },
      ipfs: { metadataCid: 'bafymeta1', modelCid: 'bafymodel1' }
    };

    const apiCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String(opts.method || 'GET').toUpperCase();
      const body = opts.body ? JSON.parse(String(opts.body)) : null;
      apiCalls.push({ method, url: u, body });

      if (u.includes(`/api/lands/${crowdedParcel.parcelId}`) && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ parcel: crowdedParcel, sculptures: [firstPlant, spiral] })
        };
      }
      if (u.includes(`/api/lands/${openOtherParcel.parcelId}`) && method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ parcel: openOtherParcel, sculptures: [{ ...spiral, parcelId: openOtherParcel.parcelId }] })
        };
      }
      if (u.includes(`/api/lands/${crowdedParcel.parcelId}/update`) && method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            parcel: { ...crowdedParcel, customName: body.customName, description: body.curationNote, curationNote: body.curationNote }
          })
        };
      }
      if (u.includes(`/api/sculptures/${spiral.id}`) && method === 'PUT') {
        const moved = body.targetParcelId && body.targetParcelId !== crowdedParcel.parcelId;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            sculpture: {
              ...spiral,
              title: body.title ?? spiral.title,
              description: body.description ?? spiral.description,
              parcelId: moved ? body.targetParcelId : spiral.parcelId,
              parcelName: moved ? openOtherParcel.customName : spiral.parcelName,
              scale: body.scale ?? spiral.scale,
              anchorOffset: body.anchorOffset ?? spiral.anchorOffset
            },
            movedParcel: moved
              ? {
                  fromParcelId: crowdedParcel.parcelId,
                  toParcelId: openOtherParcel.parcelId,
                  toLandName: openOtherParcel.customName
                }
              : null
          })
        };
      }
      if (u.includes(`/api/sculptures/${spiral.id}`) && method === 'GET') {
        return { ok: true, status: 200, json: async () => ({ sculpture: spiral }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: spiral,
          user,
          config: { chain: { network: { name: 'Robinhood Chain Testnet', explorerUrl: 'https://explorer.testnet.chain.robinhood.com' } } },
          allParcels: [crowdedParcel, openOtherParcel],
          allSculptures: [firstPlant, spiral],
          onClose: () => {}
        })
      );

      // Wait for crowded placement error ("Cannot fit without intersecting First Plant 🌿...")
      await RTL.waitFor(() => {
        const blocked = view.getByTestId('sculpture-placement-blocked');
        assert.match(blocked.textContent, /First Plant 🌿/);
      });

      // Req 1: Map bottom caption removed; name & GPS hidden in top-right (i)
      assert.equal(view.container.querySelector('.mini-land-map-caption'), null);
      const mapInfoCorner = view.getByTestId('overview-map-info-corner');
      const mapInfoBtn = mapInfoCorner.querySelector('button.info-tip-btn');
      assert.ok(mapInfoBtn);
      RTL.fireEvent.click(mapInfoBtn);
      assert.ok(view.getByTestId('mini-land-map-gps').textContent.includes('39.73885'));
      assert.ok(view.getByRole('tooltip').textContent.includes('Twin Palms'));

      // Req 2: Metadata & Transfer minimized by default; top Tx button hidden
      assert.equal(view.queryByTestId('overview-tx-btn'), null);
      assert.equal(view.getByTestId('sculpture-metadata-panel').getAttribute('data-metadata-open'), 'false');
      assert.equal(view.getByTestId('sculpture-transfer-panel').getAttribute('data-transfer-open'), 'false');

      // Req 3: Clicking off Model Name/Desc saves immediately (identityOnly, NOT blocked by 3D positioning error!)
      const modelNameInput = view.getByTestId('inline-model-name-input');
      RTL.fireEvent.change(modelNameInput, { target: { value: 'Spiral Nova' } });
      await RTL.act(async () => {
        RTL.fireEvent.blur(modelNameInput);
      });
      await RTL.waitFor(() => {
        const identityPut = apiCalls.find(
          (c) => c.method === 'PUT' && c.url.includes(`/api/sculptures/${spiral.id}`) && c.body?.title === 'Spiral Nova'
        );
        assert.ok(identityPut, 'Model name click-off must auto-save even while 3D transform is blocked');
        assert.equal(identityPut.body.anchorOffset, undefined, 'Identity click-off save must only update name/desc');
      });

      // Req 4: Separate Save Artwork Changes panel above Modify (open by default) & clicking model targets Modify
      const savePanel = view.getByTestId('sculpture-save-panel');
      const modifyPanel = view.getByTestId('sculpture-transform-studio');
      assert.equal(savePanel.getAttribute('data-save-panel-open'), 'true');
      assert.ok(savePanel.compareDocumentPosition(modifyPanel) & 4);
      assert.ok(savePanel.contains(view.getByTestId('sculpture-save-transform-btn')));
      assert.ok(!modifyPanel.contains(view.getByTestId('sculpture-save-transform-btn')));
      assert.equal(modifyPanel.getAttribute('data-modify-open'), 'false');
      RTL.fireEvent.click(view.getByTestId('sculpture-viewer-canvas-host'));
      assert.equal(modifyPanel.getAttribute('data-modify-open'), 'true');

      // Req 7 & 8: Bottom-right 2x Undo/Redo/Save icons + top-left (i) instructions (no static bottom-right bar)
      assert.equal(view.queryByTestId('sculpture-gizmo-hud'), null);
      const topLeftInfoBtn = view.getByTestId('sculpture-gizmo-info-tip').querySelector('button.info-tip-btn');
      RTL.fireEvent.click(topLeftInfoBtn);
      assert.ok(view.getByTestId('sculpture-gizmo-instructions').textContent.includes('Face Balls'));
      assert.ok(view.getByTestId('viewer-undo-btn'));
      assert.ok(view.getByTestId('viewer-redo-btn'));
      assert.ok(view.getByTestId('viewer-save-btn'));

      // Req 6: Auto Resolve & Save resolves crowded intersection by moving to Open Meadow and saves!
      assert.ok(view.getByTestId('sculpture-auto-resolve-btn'));
      const autoResolveSaveBtn = view.getByTestId('sculpture-auto-resolve-save-btn');
      await RTL.act(async () => {
        RTL.fireEvent.click(autoResolveSaveBtn);
      });
      await RTL.waitFor(() => {
        const movePut = apiCalls.find(
          (c) => c.method === 'PUT' && c.url.includes(`/api/sculptures/${spiral.id}`) && c.body?.targetParcelId === 'GLAND-MEADOW'
        );
        assert.ok(movePut, 'Auto Resolve & Save must move artwork to Open Meadow when current Land cannot fit');
      });
      // After successful move, positioning error disappears and NO valid placement banner is shown
      await RTL.waitFor(() => {
        assert.equal(view.queryByTestId('sculpture-placement-blocked'), null);
        assert.equal(view.queryByTestId('sculpture-placement-status'), null);
      });
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });
});
