import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { listLandsWithCurations } from '../shared/mcp/landMutations.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function openInMemoryD1SchemaDb() {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
  sqlite.exec(schemaSql);
  return {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => {
      const info = sqlite.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0) };
    },
    close: async () => sqlite.close()
  };
}

describe('D1 /api/lands Query Performance & Single-Batch RPC Optimization', () => {
  test('1. listLandsWithCurations uses single batchAll RPC, avoids correlated LEFT JOIN OR subqueries & omits redundant voxels_json/pol_json', async () => {
    const db = openInMemoryD1SchemaDb();
    try {
      const parcelId = 'GLAND-9R1652RR';
      const now = '2026-12-31T20:00:00.000Z';
      await db.run(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        ['u-simp', 'simp@example.com', 'Simp', 'keepitsimp', 7, '0x1111111111111111111111111111111111111111', now, now]
      );
      await db.run(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        ['u-contrib', 'contrib@example.com', 'Contrib', 'chico_artist', 8, '0x2222222222222222222222222222222222222222', now, now]
      );
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          parcelId,
          '9r1652rr',
          39.729223,
          -121.839237,
          'u-simp',
          '0x1111111111111111111111111111111111111111',
          '0x1111111111111111111111111111111111111111',
          1,
          now
        ]
      );
      await db.run(
        `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [parcelId, 'u-simp', '0x1111111111111111111111111111111111111111', 'Eyeball Pumpkin 3', 'Downtown Chico landmark', now]
      );
      await db.run(
        `INSERT INTO land_volumes (
           parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
           z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m, corners_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [parcelId, 39.729223, -121.839237, 14, 14, 18, 1, 0, 0, 196, 3528, '[]', now]
      );
      await db.run(
        `INSERT INTO sculptures (
           id, parcel_id, geohash, lat, lng, altitude, title, description, place_name,
           creator_sub, creator_name, creator_email, recipient_address, voxels_json, voxel_count,
           pol_score, pol_json, proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
           ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash,
           royalty_receiver, terms_accepted_version, hidden, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 95, ?, '0xproof', 'cid-m', 'cid-b', 'cid-i', 'https://ipfs.io/ipfs/cid-m', 46630, 'Robinhood Chain Testnet', '0xcontract', '1', '0xtx', '0x1111111111111111111111111111111111111111', '1.0', 0, ?)`,
        [
          'sc-sebuh-1',
          parcelId,
          '9r1652rr',
          39.729223,
          -121.839237,
          62,
          'SEBUH Monument',
          '80k tri statue',
          'Chico',
          'u-simp',
          '@keepitsimp',
          'simp@example.com',
          '0x1111111111111111111111111111111111111111',
          JSON.stringify([{ x: 0, y: 0, z: 0, color: '#ff00aa' }]),
          JSON.stringify({
            gyroSamples: Array.from({ length: 50 }, () => [1, 2, 3]),
            elevation: {
              anchorAltitudeMslMeters: 64.5,
              altitudeMslSource: 'gps-ellipsoid',
              altitudeAccuracyMeters: 2.1
            }
          }),
          now
        ]
      );
      await db.run(
        `INSERT INTO sculpture_models (sculpture_id, parcel_id, model_format, mime_type, source_type, scale, rotation_y, byte_length, updated_at)
         VALUES (?, ?, 'glb', 'model/gltf-binary', 'upload', 1.2, 0, 1440000, ?)`,
        ['sc-sebuh-1', parcelId, now]
      );
      await db.run(
        `INSERT INTO sculpture_chat_boards (sculpture_id, creator_sub, key_epoch, room_key_commit, created_at, updated_at)
         VALUES (?, ?, 1, 'commit-1', ?, ?)`,
        [parcelId, 'u-simp', now, now]
      );
      await db.run(
        `INSERT INTO sculpture_chat_messages (id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk, iv_b64, ciphertext_b64, aad_json, signature_b64, created_at)
         VALUES (?, ?, 1, ?, 'fp1', '{}', 'def', 'abc', '{}', 'sig1', ?)`,
        ['msg-1', parcelId, 'u-simp', now]
      );
      await db.run(
        `INSERT INTO sculpture_chat_messages (id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk, iv_b64, ciphertext_b64, aad_json, signature_b64, created_at)
         VALUES (?, ?, 1, ?, 'fp2', '{}', 'jkl', 'ghi', '{}', 'sig2', ?)`,
        ['msg-2', 'sc-sebuh-1', 'u-contrib', now]
      );
      await db.run(
        `INSERT INTO land_contributors (id, parcel_id, contributor_sub, added_by_sub, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['lc-1', parcelId, 'u-contrib', 'u-simp', now, now]
      );
      await db.run(
        `INSERT INTO land_view_stats (parcel_id, page_views, in_person_views, last_page_view_at, last_in_person_view_at, updated_at)
         VALUES (?, 12, 3, ?, ?, ?)`,
        [parcelId, now, now, now]
      );

      // Wrap SQLite db with a batchAll spy mimicking Cloudflare D1's single-RPC db.batch()
      let batchCalls = 0;
      let capturedBatchSqls = [];
      let scQueryResultRows = [];
      const d1LikeDb = {
        get: (...args) => db.get(...args),
        all: (...args) => db.all(...args),
        run: (...args) => db.run(...args),
        batchAll: async (queries) => {
          batchCalls += 1;
          capturedBatchSqls = queries.map((q) => (typeof q === 'string' ? q : q.sql));
          const out = [];
          for (const q of queries) {
            const sql = typeof q === 'string' ? q : q.sql;
            const params = typeof q === 'string' ? [] : q.params || [];
            const rows = await db.all(sql, params);
            if (/FROM sculptures s/i.test(sql)) {
              scQueryResultRows = rows;
            }
            out.push(rows);
          }
          return out;
        }
      };

      const parcelsBatched = await listLandsWithCurations(d1LikeDb);
      assert.equal(batchCalls, 1, 'Core land reads must collapse into 1 single D1 batchAll RPC');
      assert.equal(capturedBatchSqls.length, 10, 'Expected 10 flat statements inside single D1 batchAll');
      for (const sql of capturedBatchSqls) {
        assert.doesNotMatch(
          sql,
          /WHERE\s+[a-z]+\.sculpture_id\s*=\s*(?:lp|s)\.parcel_id\s+OR/i,
          'Must not use O(P*S) correlated LEFT JOIN ... OR subqueries'
        );
      }

      // Custom-3D sculptures must NOT transfer voxels_json or raw pol_json over D1 wire
      assert.equal(scQueryResultRows.length, 1);
      assert.equal(scQueryResultRows[0].voxels_json, null);
      assert.equal(scQueryResultRows[0].pol_json, undefined);
      assert.ok(String(scQueryResultRows[0].pol_elevation_json || '').includes('64.5'));

      // Verify full parity between D1 batchAll mode and standard SQLite fallback mode
      const parcelsFallback = await listLandsWithCurations(db);
      assert.equal(parcelsBatched.length, 1);
      assert.equal(parcelsFallback.length, 1);
      const p = parcelsBatched[0];
      assert.equal(p.parcelId, parcelId);
      assert.equal(p.displayName, 'Eyeball Pumpkin 3');
      assert.equal(p.chatInitialized, true);
      assert.equal(p.chatMessageCount, 2, 'Must combine parcel-level and sculpture-level chat messages identically');
      assert.equal(p.pageViews, 12);
      assert.equal(p.inPersonViews, 3);
      assert.deepEqual(p.contributorSubs, ['u-contrib']);
      assert.equal(p.volume.anchorAltitudeMslM, 64.5);
      assert.deepEqual(p, parcelsFallback[0], 'D1 batchAll output must match fallback SQLite output identically');
    } finally {
      await db.close?.();
    }
  });
});
