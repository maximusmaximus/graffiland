import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  buildSpatialBoundingWhere,
  buildViewportBboxFromCenter,
  parseSculpturePaginationParams,
  parseSpatialBboxParam,
  SCULPTURES_MAX_PAGE_LIMIT,
  serializeSculptureRow
} from '../shared/sculpture.mjs';
import { normalizeChainNetworkLabel } from '../shared/statusService.mjs';
import {
  createPriorityModelLoadQueue,
  FALLBACK_WHITE_TEXTURE_DATA_URL,
  resolveSafeGltfResourceUrl
} from '../client/src/utils/customModelLoader.js';
import { computeViewportBboxFromCenter } from '../client/src/utils/map3dSculptureLayer.js';
import workerEntry from '../worker/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');

function createSqliteD1Mock(db) {
  const wrapStmt = (sql, bound = []) => ({
    bind(...args) {
      return wrapStmt(sql, args);
    },
    async first() {
      const row = db.prepare(sql).get(...bound);
      return row === undefined ? null : row;
    },
    async all() {
      const results = db.prepare(sql).all(...bound);
      return { results, success: true };
    },
    async run() {
      const info = db.prepare(sql).run(...bound);
      return { success: true, meta: { changes: info.changes } };
    }
  });
  return {
    prepare(sql) {
      return wrapStmt(sql);
    }
  };
}

function seedSculpture(db, { id, parcelId, title, lat, lng, createdAt }) {
  db.prepare(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash,
      simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
    ) VALUES (
      ?, ?, 'Sample artwork', 'google:test-1', 'Tester', 'tester@example.com',
      '0x000000000000000000000000000000000000dEaD',
      ?, ?, ?, '9q8yyk8y', '[{"x":0,"y":0,"z":0,"color":"#00f5d4"}]', 1, 95,
      '{"score":95,"checks":{"gps":true,"motion":true,"camera":true,"notes":"verbose proof data payload"}}',
      '0xabcdef1234567890', 'bafyMetaCid123', 'bafyModelCid123', 'bafyImgCid123', 'https://ipfs.example/ipfs/',
      46630, 'Robinhood Chain Testnet', '0x0000000000000000000000000000000000000002', '1', '0x9999',
      1, 500, '0x000000000000000000000000000000000000dEaD', 'v1', 0, ?
    )`
  ).run(id, title, lat, lng, parcelId, createdAt);
}

describe('Bbox Paging, Compact Serialization, AR Load Concurrency & Live Probe Fixes', () => {
  test('1. parseSpatialBboxParam, parseSculpturePaginationParams, buildSpatialBoundingWhere & viewport bbox helpers handle normal, antimeridian & invalid inputs', () => {
    const sf = parseSpatialBboxParam('-122.52,37.70,-122.35,37.82');
    assert.deepEqual(sf, { west: -122.52, south: 37.7, east: -122.35, north: 37.82 });

    const anti = parseSpatialBboxParam('170,-20,-170,20');
    assert.deepEqual(anti, { west: 170, south: -20, east: -170, north: 20 });

    assert.equal(parseSpatialBboxParam('bad,bbox'), null);
    assert.equal(parseSpatialBboxParam('-122,38,-121,37'), null); // south > north
    assert.equal(parseSpatialBboxParam('-200,37,-121,38'), null); // west < -180
    assert.equal(parseSpatialBboxParam('-122,-95,-121,38'), null); // south < -90
    assert.equal(parseSpatialBboxParam(''), null);

    const sqlNormal = buildSpatialBoundingWhere({ bbox: sf });
    assert.match(sqlNormal.whereSql, /s\.lat BETWEEN \? AND \?/);
    assert.match(sqlNormal.whereSql, /s\.lng BETWEEN \? AND \?/);
    assert.deepEqual(sqlNormal.params, [37.7, 37.82, -122.52, -122.35]);

    const sqlAnti = buildSpatialBoundingWhere({ bbox: anti });
    assert.match(sqlAnti.whereSql, /\(s\.lng >= \? OR s\.lng <= \?\)/);
    assert.deepEqual(sqlAnti.params, [-20, 20, 170, -170]);

    assert.deepEqual(parseSculpturePaginationParams({}), {
      hasPagination: false,
      limit: null,
      offset: 0
    });
    assert.deepEqual(parseSculpturePaginationParams({ limit: '9999', offset: '-10' }), {
      hasPagination: true,
      limit: SCULPTURES_MAX_PAGE_LIMIT,
      offset: 0
    });
    assert.deepEqual(parseSculpturePaginationParams({ limit: '50', offset: '100' }), {
      hasPagination: true,
      limit: 50,
      offset: 100
    });

    const vpServer = buildViewportBboxFromCenter({ lat: 37.78, lng: -122.41, zoom: 16 });
    const vpClient = computeViewportBboxFromCenter({ lat: 37.78, lng: -122.41, zoom: 16 });
    assert.deepEqual(vpClient, vpServer);
    assert.ok(vpClient.south < 37.78 && vpClient.north > 37.78);
    assert.ok(vpClient.west < -122.41 && vpClient.east > -122.41);
  });

  test('2. Worker GET /api/sculptures supports bbox filtering (incl. antimeridian), limit/offset pagination, compact=1 shrinking & 400 on bad bbox', async () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(SCHEMA_SQL);
      db.prepare(
        `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES ('google:test-1', 'tester@example.com', 'Tester', 'tester', '0x000000000000000000000000000000000000dEaD', '{}', '2026-12-08T00:00:00Z', '2026-12-08T00:00:00Z')`
      ).run();
      seedSculpture(db, {
        id: 'sc-sf-1',
        parcelId: 'GLAND-SF1',
        title: 'SF Cube 1',
        lat: 37.78,
        lng: -122.41,
        createdAt: '2026-12-08T01:00:00Z'
      });
      seedSculpture(db, {
        id: 'sc-sf-2',
        parcelId: 'GLAND-SF2',
        title: 'SF Cube 2',
        lat: 37.79,
        lng: -122.4,
        createdAt: '2026-12-08T02:00:00Z'
      });
      seedSculpture(db, {
        id: 'sc-sf-3',
        parcelId: 'GLAND-SF3',
        title: 'SF Cube 3',
        lat: 37.77,
        lng: -122.42,
        createdAt: '2026-12-08T03:00:00Z'
      });
      seedSculpture(db, {
        id: 'sc-nyc',
        parcelId: 'GLAND-NYC',
        title: 'NYC Spire',
        lat: 40.71,
        lng: -74.0,
        createdAt: '2026-12-08T04:00:00Z'
      });
      seedSculpture(db, {
        id: 'sc-fiji-e',
        parcelId: 'GLAND-FJ1',
        title: 'Fiji East',
        lat: -18.1,
        lng: 178.4,
        createdAt: '2026-12-08T05:00:00Z'
      });
      seedSculpture(db, {
        id: 'sc-fiji-w',
        parcelId: 'GLAND-FJ2',
        title: 'Fiji West',
        lat: -17.9,
        lng: -178.5,
        createdAt: '2026-12-08T06:00:00Z'
      });

      const env = {
        DB: createSqliteD1Mock(db),
        SESSION_SECRET: 'unit-test-session-placeholder-value',
        WALLET_ENCRYPTION_KEY: 'unit-test-wallet-placeholder-value',
        ROBINHOOD_NETWORK: 'testnet'
      };
      const ctx = { waitUntil() {} };

      // Invalid bbox returns 400
      const badRes = await workerEntry.fetch(
        new Request('https://api.spray.land/api/sculptures?bbox=not-a-bbox'),
        env,
        ctx
      );
      assert.equal(badRes.status, 400);

      // SF bbox returns only the 3 SF sculptures
      const sfRes = await workerEntry.fetch(
        new Request(
          'https://api.spray.land/api/sculptures?bbox=-122.5,37.7,-122.3,37.85&includeVoxels=0'
        ),
        env,
        ctx
      );
      assert.equal(sfRes.status, 200);
      const sfData = await sfRes.json();
      assert.deepEqual(
        sfData.sculptures.map((s) => s.id).sort(),
        ['sc-sf-1', 'sc-sf-2', 'sc-sf-3']
      );

      // Antimeridian bbox across Fiji returns strictly Fiji East + Fiji West
      const fijiRes = await workerEntry.fetch(
        new Request('https://api.spray.land/api/sculptures?bbox=175,-20,-175,-15&includeVoxels=0'),
        env,
        ctx
      );
      const fijiData = await fijiRes.json();
      assert.deepEqual(
        fijiData.sculptures.map((s) => s.id).sort(),
        ['sc-fiji-e', 'sc-fiji-w']
      );

      // Pagination across SF bbox (limit=2, offset=0 -> offset=2)
      const p1 = await (
        await workerEntry.fetch(
          new Request(
            'https://api.spray.land/api/sculptures?bbox=-122.5,37.7,-122.3,37.85&limit=2&offset=0&includeVoxels=0'
          ),
          env,
          ctx
        )
      ).json();
      assert.equal(p1.total, 3);
      assert.equal(p1.limit, 2);
      assert.equal(p1.offset, 0);
      assert.equal(p1.hasMore, true);
      assert.equal(p1.nextOffset, 2);
      assert.equal(p1.sculptures.length, 2);

      const p2 = await (
        await workerEntry.fetch(
          new Request(
            'https://api.spray.land/api/sculptures?bbox=-122.5,37.7,-122.3,37.85&limit=2&offset=2&includeVoxels=0'
          ),
          env,
          ctx
        )
      ).json();
      assert.equal(p2.total, 3);
      assert.equal(p2.hasMore, false);
      assert.equal(p2.nextOffset, null);
      assert.equal(p2.sculptures.length, 1);

      // compact=1 produces a measurably smaller payload while preserving required map/card fields
      const fullText = await (
        await workerEntry.fetch(
          new Request('https://api.spray.land/api/sculptures?includeVoxels=0'),
          env,
          ctx
        )
      ).text();
      const compactText = await (
        await workerEntry.fetch(
          new Request('https://api.spray.land/api/sculptures?includeVoxels=0&compact=1'),
          env,
          ctx
        )
      ).text();
      assert.ok(
        compactText.length < fullText.length,
        `Expected compact (${compactText.length}) < full (${fullText.length})`
      );
      const compactItem = JSON.parse(compactText).sculptures[0];
      assert.equal(compactItem.proofOfLocation, undefined);
      assert.equal(compactItem.parcelBounds, undefined);
      assert.equal(compactItem.ipfs.modelCid, 'bafyModelCid123');
      assert.ok(compactItem.id && compactItem.parcelId && Number.isFinite(compactItem.lat));

      // Backwards-compatible default row still includes proofOfLocation
      const row = db.prepare('SELECT * FROM sculptures WHERE id = ?').get('sc-sf-1');
      const fullSerialized = serializeSculptureRow(row, { includeVoxels: false });
      assert.equal(fullSerialized.proofOfLocation.score, 95);
    } finally {
      db.close();
    }
  });

  test('3. createPriorityModelLoadQueue strictly caps concurrent Mobile AR loads, prioritizes selected/closest, and supports cancel', async () => {
    const queue = createPriorityModelLoadQueue({ concurrency: 3 });
    let active = 0;
    let peakActive = 0;
    const started = [];
    const resolvers = new Map();

    const addTask = (key, priorityTier, distanceMeters) => {
      queue.enqueue({
        key,
        priorityTier,
        distanceMeters,
        run: () =>
          new Promise((resolve) => {
            active += 1;
            if (active > peakActive) peakActive = active;
            started.push(key);
            resolvers.set(key, () => {
              active -= 1;
              resolve();
            });
          })
      });
    };

    // Enqueue 3 initial tasks (fills all 3 slots) + 4 queued tasks in unsorted order
    addTask('init-1', 1, 10);
    addTask('init-2', 1, 12);
    addTask('init-3', 1, 14);
    addTask('far', 1, 80);
    addTask('cancel-me', 0, 1);
    addTask('near', 1, 20);
    addTask('selected', 0, 50);

    await Promise.resolve();
    assert.equal(peakActive, 3);
    assert.equal(queue.getStats().activeCount, 3);
    assert.equal(queue.getStats().queuedCount, 4);

    // Cancelling an unstarted queued task prevents it from ever starting
    assert.equal(queue.cancel('cancel-me'), true);
    assert.equal(queue.getStats().queuedCount, 3);

    // Finish slot #1 -> Tier 0 'selected' must start ahead of closer Tier 1 'near'
    resolvers.get('init-1')();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(started[3], 'selected');
    assert.equal(peakActive, 3);

    // Finish slot #2 -> 'near' (20m) starts before 'far' (80m)
    resolvers.get('init-2')();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(started[4], 'near');
    assert.equal(started.includes('cancel-me'), false);
    assert.equal(peakActive, 3);

    // Finish remaining tasks cleanly
    for (const key of ['init-3', 'selected', 'near']) resolvers.get(key)?.();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(started[5], 'far');
    resolvers.get('far')?.();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(queue.getStats().activeCount, 0);
    assert.equal(queue.getStats().queuedCount, 0);
    queue.dispose();

    const arSrc = fs.readFileSync(path.join(ROOT, 'client/src/hooks/useARPreview.js'), 'utf8');
    assert.match(arSrc, /export const AR_MAX_CONCURRENT_MODEL_LOADS = 3;/);
    assert.match(arSrc, /createPriorityModelLoadQueue/);
  });

  test('4. resolveSafeGltfResourceUrl replaces unresolvable relative external raster textures with 1x1 white PNG without altering embedded or valid remote URLs', () => {
    const scBase = 'https://api.spray.land/api/sculptures/ef17cdae-9a32-4b5a-8d73-c2d727d07e59/';
    assert.equal(
      resolveSafeGltfResourceUrl('Textures/colormap.png', scBase),
      FALLBACK_WHITE_TEXTURE_DATA_URL
    );
    assert.equal(
      resolveSafeGltfResourceUrl(`${scBase}Textures/colormap.png`, scBase),
      FALLBACK_WHITE_TEXTURE_DATA_URL
    );
    assert.equal(
      resolveSafeGltfResourceUrl('albedo.jpg', 'https://gateway.pinata.cloud/ipfs/QmbhKKZhB4nHAptf/'),
      FALLBACK_WHITE_TEXTURE_DATA_URL
    );
    assert.equal(resolveSafeGltfResourceUrl('Textures/colormap.png', ''), FALLBACK_WHITE_TEXTURE_DATA_URL);

    // Embedded data:, blob:, KTX2, external CDN images, and multi-file asset dirs stay untouched
    assert.equal(resolveSafeGltfResourceUrl('data:image/png;base64,AAA', scBase), 'data:image/png;base64,AAA');
    assert.equal(resolveSafeGltfResourceUrl('blob:https://spray.land/1234', scBase), 'blob:https://spray.land/1234');
    assert.equal(resolveSafeGltfResourceUrl('Textures/env.ktx2', scBase), 'Textures/env.ktx2');
    assert.equal(
      resolveSafeGltfResourceUrl('https://cdn.example.com/assets/wood.png', scBase),
      'https://cdn.example.com/assets/wood.png'
    );
    assert.equal(
      resolveSafeGltfResourceUrl('Textures/colormap.png', 'https://cdn.example.com/packs/kenney/'),
      'Textures/colormap.png'
    );
  });

  test('5. normalizeChainNetworkLabel prevents "[object Object]" and AdminPortalApp sets autocomplete on bearer token input', () => {
    assert.equal(
      normalizeChainNetworkLabel({ name: 'Robinhood Chain Testnet', chainId: 46630 }),
      'Robinhood Chain Testnet'
    );
    assert.equal(normalizeChainNetworkLabel({ chainId: 46630 }), 'chain-46630');
    assert.equal(normalizeChainNetworkLabel('[object Object]'), 'testnet');
    assert.equal(normalizeChainNetworkLabel('mainnet'), 'mainnet');
    assert.equal(normalizeChainNetworkLabel(null), 'testnet');

    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.equal(
      /chainNetwork:\s*cfg\.network\s*\|\|/.test(workerSrc),
      false,
      'worker/src/index.js must pass cfg.network?.name instead of raw object cfg.network'
    );

    const adminSrc = fs.readFileSync(path.join(ROOT, 'client/src/admin/AdminPortalApp.jsx'), 'utf8');
    assert.match(adminSrc, /autoComplete="new-password"/);
    assert.match(adminSrc, /spellCheck=\{false\}/);
  });
});
