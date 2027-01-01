import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  getPublicParcelDetail,
  listLandsWithCurations
} from '../shared/mcp/landMutations.mjs';
import {
  reapAndArchiveExpiredLands,
  reapAndArchiveExpiredLandsIfDue,
  resetReapThrottleForTest
} from '../shared/landArchiveService.mjs';
import worker, {
  isTransientD1OverloadError,
  shouldInvalidateLandsCacheForMutation
} from '../worker/src/index.js';
import { signJwt } from '../worker/src/crypto.js';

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
      assert.equal(capturedBatchSqls.length, 11, 'Expected 11 flat statements inside single D1 batchAll');
      for (const sql of capturedBatchSqls) {
        const unionCount = (sql.match(/\bUNION\s+ALL\b/gi) || []).length;
        assert.ok(
          unionCount + 1 <= 5,
          `Cloudflare D1 enforces SQLITE_MAX_COMPOUND_SELECT=5; got ${unionCount + 1} terms in: ${sql.slice(0, 120)}`
        );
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

  test('2. getPublicParcelDetail queries ONLY the target parcel (zero full-DB scans), supports slugs & previousSlugs, and matches listLandsWithCurations identically', async () => {
    const db = openInMemoryD1SchemaDb();
    try {
      const now = '2026-12-31T21:00:00.000Z';
      const targetPid = 'GLAND-9R1652RR';
      const agentWallet = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const agentSub = `agent:${agentWallet}`;

      await db.run(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, show_agent_names, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', 1, ?, ?)`,
        ['u-human-owner', 'owner@example.com', 'Owner', 'chico_boss', 12, '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', now, now]
      );
      await db.run(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        [agentSub, 'agent@example.com', 'Bot', '', 13, agentWallet, now, now]
      );
      await db.run(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
        ['u-contrib-2', 'c2@example.com', 'Contrib', 'mural_maker', 14, '0xcccccccccccccccccccccccccccccccccccccccc', now, now]
      );
      await db.run(
        `INSERT INTO agent_accounts (agent_id, wallet_lower, wallet_address, name, framework, description, created_at, last_seen_at)
         VALUES (?, ?, ?, 'SprayBot', 'openclaw', 'Street art bot', ?, ?)`,
        [agentSub, agentWallet.toLowerCase(), agentWallet, now, now]
      );
      await db.run(
        `INSERT INTO mcp_pairings (code, owner_sub, owner_address, agent_address, agent_name, status, challenge_nonce, expires_at, last_active_at, created_at)
         VALUES ('PAIR01', 'u-human-owner', '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ?, 'SprayBot', 'connected', 'nonce-1', '2027-01-01T00:00:00.000Z', ?, ?)`,
        [agentWallet, now, now]
      );

      // Seed 14 unrelated parcels across the DB to verify single-parcel query skips them completely
      for (let i = 0; i < 14; i++) {
        const gh = `9q8yy${String.fromCharCode(97 + (i % 10))}${String.fromCharCode(97 + Math.floor(i / 10))}a`;
        const pid = `GLAND-${gh.toUpperCase()}`;
        await db.run(
          `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
           VALUES (?, ?, 37.77, -122.41, 'u-human-owner', '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 0, ?)`,
          [pid, gh, now]
        );
      }

      // Seed rich target parcel with agent steward + paired human + contributor + chat + pins + views + quest + historical slug
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES (?, '9r1652rr', 39.729223, -121.839237, ?, ?, ?, 1, ?)`,
        [targetPid, agentSub, agentWallet, agentWallet, now]
      );
      await db.run(
        `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_address, steward_name, steward_type, status, claimed_at, updated_at)
         VALUES (?, ?, ?, 'SprayBot', 'agent', 'awakened', ?, ?)`,
        [targetPid, agentSub, agentWallet, now, now]
      );
      await db.run(
        `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, previous_slugs_json, updated_at)
         VALUES (?, ?, ?, 'Eyeball Pumpkin 3', 'Chico landmark', ?, ?)`,
        [targetPid, agentSub, agentWallet, JSON.stringify(['old-pumpkin-patch']), now]
      );
      await db.run(
        `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m, corners_json, updated_at)
         VALUES (?, 39.729223, -121.839237, 14, 14, 18, 1, 0, 0, 196, 3528, '[]', ?)`,
        [targetPid, now]
      );
      await db.run(
        `INSERT INTO land_settings (parcel_id, owner_sub, owner_address, freeze_placements, require_approval, allow_agent_erase, allow_contributor_edits, chat_access_mode, chat_name, updated_at)
         VALUES (?, ?, ?, 0, 1, 1, 1, 'public', 'Pumpkin Lounge', ?)`,
        [targetPid, agentSub, agentWallet, now]
      );
      await db.run(
        `INSERT INTO sculptures (
           id, parcel_id, geohash, lat, lng, altitude, title, description, place_name,
           creator_sub, creator_name, creator_email, recipient_address, voxels_json, voxel_count,
           pol_score, pol_json, proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
           ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash,
           royalty_receiver, terms_accepted_version, hidden, created_at
         ) VALUES (?, ?, '9r1652rr', 39.729223, -121.839237, 62, 'SEBUH Monument', 'Statue', 'Chico', ?, 'SprayBot', 'agent@example.com', ?, ?, 1, 95, ?, '0xproof', 'cid-m', 'cid-b', 'cid-i', 'https://ipfs.io/ipfs/cid-m', 46630, 'Robinhood Chain Testnet', '0xcontract', '1', '0xtx', ?, '1.0', 0, ?)`,
        [
          'sc-target-1',
          targetPid,
          agentSub,
          agentWallet,
          JSON.stringify([{ x: 0, y: 0, z: 0, color: '#ff00aa' }]),
          JSON.stringify({ elevation: { anchorAltitudeMslMeters: 64.5, altitudeMslSource: 'gps-ellipsoid' } }),
          agentWallet,
          now
        ]
      );
      await db.run(
        `INSERT INTO sculpture_models (sculpture_id, parcel_id, model_format, mime_type, source_type, scale, rotation_y, byte_length, updated_at)
         VALUES ('sc-target-1', ?, 'glb', 'model/gltf-binary', 'upload', 1.2, 0, 1440000, ?)`,
        [targetPid, now]
      );
      await db.run(
        `INSERT INTO sculpture_chat_boards (sculpture_id, creator_sub, key_epoch, room_key_commit, created_at, updated_at)
         VALUES (?, ?, 1, 'commit-1', ?, ?)`,
        [targetPid, agentSub, now, now]
      );
      await db.run(
        `INSERT INTO sculpture_chat_messages (id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk, iv_b64, ciphertext_b64, aad_json, signature_b64, created_at)
         VALUES ('m-p', ?, 1, 'u-human-owner', 'fp1', '{}', 'iv', 'ct', '{}', 'sig', ?),
                ('m-s', 'sc-target-1', 1, 'u-contrib-2', 'fp2', '{}', 'iv', 'ct', '{}', 'sig', ?)`,
        [targetPid, now, now]
      );
      await db.run(
        `INSERT INTO land_contributors (id, parcel_id, contributor_sub, added_by_sub, created_at, updated_at)
         VALUES ('lc-2', ?, 'u-contrib-2', 'u-human-owner', ?, ?)`,
        [targetPid, now, now]
      );
      await db.run(
        `INSERT INTO land_view_stats (parcel_id, page_views, in_person_views, last_page_view_at, last_in_person_view_at, updated_at)
         VALUES (?, 42, 9, ?, ?, ?)`,
        [targetPid, now, now, now]
      );
      await db.run(
        `INSERT INTO land_quests (id, parcel_id, steward_sub, title, prompt, theme, bounty_eth, max_completions, completions_count, slot_offsets_json, status, created_at, updated_at)
         VALUES ('q-1', ?, 'u-human-owner', 'Paint a mural', 'Add color', 'neon', 0.01, 5, 0, '[]', 'open', ?, ?)`,
        [targetPid, now, now]
      );

      // Spy on ALL queries executed by getPublicParcelDetail in D1 batchAll mode
      const executedSqls = [];
      let batchCalls = 0;
      const d1Spy = {
        get: async (sql, params = []) => {
          executedSqls.push(sql);
          return db.get(sql, params);
        },
        all: async (sql, params = []) => {
          executedSqls.push(sql);
          return db.all(sql, params);
        },
        run: (...args) => db.run(...args),
        batchAll: async (queries) => {
          batchCalls += 1;
          const out = [];
          for (const q of queries) {
            const sql = typeof q === 'string' ? q : q.sql;
            const params = typeof q === 'string' ? [] : q.params || [];
            executedSqls.push(sql);
            out.push(await db.all(sql, params));
          }
          return out;
        }
      };

      const detail = await getPublicParcelDetail(d1Spy, { parcelOrSlug: targetPid });
      assert.equal(batchCalls, 2, 'Canonical single-parcel lookup must execute in 2 scoped batchAll RPCs (parcel bundle + targeted users)');
      assert.equal(detail.parcel.parcelId, targetPid);
      assert.equal(detail.sculptures.length, 1);
      assert.equal(detail.parcel.openQuests.length, 1);
      assert.equal(detail.parcel.chatMessageCount, 2);
      assert.equal(detail.parcel.pageViews, 42);
      assert.equal(detail.parcel.inPersonViews, 9);
      assert.equal(detail.parcel.collaboratorUsername, 'chico_boss');
      assert.equal(detail.parcel.agentName, 'SprayBot');

      // Every executed SQL statement MUST be filtered with WHERE and stay <=5 UNION ALL terms (Cloudflare D1 limit)
      for (const sql of executedSqls) {
        assert.match(sql, /\bWHERE\b/i, `Single-parcel query must be scoped with WHERE: ${sql.slice(0, 120)}`);
        const unionCount = (sql.match(/\bUNION\s+ALL\b/gi) || []).length;
        assert.ok(
          unionCount + 1 <= 5,
          `Cloudflare D1 enforces SQLITE_MAX_COMPOUND_SELECT=5; got ${unionCount + 1} terms in: ${sql.slice(0, 120)}`
        );
      }

      // Deterministic D1 SQLite errors must NEVER trigger transient backoff retries
      assert.equal(
        isTransientD1OverloadError(new Error('D1_ERROR: too many terms in compound SELECT: SQLITE_ERROR')),
        false
      );
      assert.equal(
        isTransientD1OverloadError(new Error('D1_ERROR: no such column: foo: SQLITE_ERROR')),
        false
      );
      assert.equal(
        isTransientD1OverloadError(new Error('D1_ERROR: UNIQUE constraint failed: SQLITE_CONSTRAINT')),
        false
      );
      assert.equal(
        isTransientD1OverloadError(new Error('D1_ERROR: D1 DB is overloaded')),
        true
      );

      // Regression guard against SQLite planner picking idx_sculptures_hidden (full visible table scan!)
      const scSingleSql = executedSqls.find((s) => /FROM sculptures s[\s\S]*WHERE s\.parcel_id = \?/i.test(s));
      assert.ok(scSingleSql, 'Expected single-parcel sculptures query');
      const scPlanRows = await db.all(`EXPLAIN QUERY PLAN ${scSingleSql}`, [targetPid]);
      const scPlanText = scPlanRows.map((r) => r.detail).join('\n');
      assert.match(
        scPlanText,
        /idx_sculptures_parcel_hidden/i,
        `Single-parcel sculptures query must seek composite idx_sculptures_parcel_hidden, got:\n${scPlanText}`
      );
      assert.doesNotMatch(
        scPlanText,
        /USING INDEX idx_sculptures_hidden\b/i,
        `Must NEVER fall back to full-table idx_sculptures_hidden scan:\n${scPlanText}`
      );
      const deedSingleSql = executedSqls.find((s) => /FROM land_deed_nfts d[\s\S]*WHERE d\.parcel_id = \?/i.test(s));
      assert.ok(deedSingleSql, 'Expected single-parcel deed join query');
      const deedPlanText = (await db.all(`EXPLAIN QUERY PLAN ${deedSingleSql}`, [targetPid]))
        .map((r) => r.detail)
        .join('\n');
      assert.doesNotMatch(
        deedPlanText,
        /\bSCAN aa\b/i,
        `Deed join must seek agent_accounts.wallet_lower index instead of scanning aa:\n${deedPlanText}`
      );

      // 100% field-by-field parity with listLandsWithCurations
      const allLands = await listLandsWithCurations(db, { skipReap: true });
      const listed = allLands.find((p) => p.parcelId === targetPid);
      assert.ok(listed);
      const singleParcelCore = { ...detail.parcel };
      delete singleParcelCore.shareUrl;
      delete singleParcelCore.openQuests;
      assert.deepEqual(
        singleParcelCore,
        listed,
        'Single-parcel fast lookup must match listLandsWithCurations output field-for-field'
      );

      // Current slug & historical previousSlug resolution work identically
      const bySlug = await getPublicParcelDetail(db, { parcelOrSlug: 'eyeball-pumpkin-3' });
      assert.equal(bySlug.parcel.parcelId, targetPid);
      const byPrevSlug = await getPublicParcelDetail(db, { parcelOrSlug: 'old-pumpkin-patch' });
      assert.equal(byPrevSlug.parcel.parcelId, targetPid);

      // Nonexistent land returns clean 404
      await assert.rejects(
        () => getPublicParcelDetail(db, { parcelOrSlug: 'GLAND-DOESNOTEXIST' }),
        (err) => err?.statusCode === 404
      );
    } finally {
      await db.close?.();
    }
  });

  test('3. reapAndArchiveExpiredLands uses 1 combined steward scan and reapAndArchiveExpiredLandsIfDue throttles repeat read sweeps', async () => {
    const db = openInMemoryD1SchemaDb();
    try {
      let reapSweepCount = 0;
      let totalStewardReadCount = 0;
      const countedDb = {
        _rawDb: db,
        get: (sql, params = []) => db.get(sql, params),
        all: (sql, params = []) => {
          if (/FROM land_steward_state/i.test(sql) && /lease_expires_at|inactivity_expires_at/i.test(sql)) {
            totalStewardReadCount += 1;
            if (/lease_expires_at <= \?[\s\S]*inactivity_expires_at <= \?/i.test(sql)) {
              reapSweepCount += 1;
            }
          }
          return db.all(sql, params);
        },
        run: (sql, params = []) => db.run(sql, params)
      };

      resetReapThrottleForTest(countedDb);

      // First throttled call executes 1 combined expiry sweep on land_steward_state (instead of 2 separate scans)
      const first = await reapAndArchiveExpiredLandsIfDue(countedDb, { minIntervalMs: 60_000 });
      assert.equal(first.skipped, false);
      assert.equal(reapSweepCount, 1, 'Combined reap sweep must scan land_steward_state once for both 72h & 28d expiry');
      const readsAfterFirst = totalStewardReadCount;
      assert.ok(readsAfterFirst >= 1);

      // Second call within throttle window skips completely -> 0 extra queries!
      const second = await reapAndArchiveExpiredLandsIfDue(countedDb, { minIntervalMs: 60_000 });
      assert.equal(second.skipped, true);
      assert.equal(second.throttled, true);
      assert.equal(totalStewardReadCount, readsAfterFirst, 'Throttled second call must run 0 extra land_steward_state queries');

      // listLandsWithCurations with skipReap: true runs 0 reap queries
      await listLandsWithCurations(countedDb, { skipReap: true });
      assert.equal(totalStewardReadCount, readsAfterFirst);

      // Explicit reapAndArchiveExpiredLands (cron / admin / archive) ALWAYS runs unconditionally
      await reapAndArchiveExpiredLands(countedDb);
      assert.equal(reapSweepCount, 2);
      assert.ok(totalStewardReadCount > readsAfterFirst);
    } finally {
      resetReapThrottleForTest(db);
      await db.close?.();
    }
  });

  test('4. Worker GET /api/lands uses edge cache (HIT, ETag 304, SWR STALE, CORS isolation, ?fresh=1 bypass) and auto-invalidates on mutations', async () => {
    const db = openInMemoryD1SchemaDb();
    const origCaches = globalThis.caches;
    const edgeStore = new Map();
    let edgeDeleteCalls = 0;

    globalThis.caches = {
      default: {
        match: async (req) => {
          const key = typeof req === 'string' ? req : req.url;
          const stored = edgeStore.get(key);
          return stored ? stored.clone() : undefined;
        },
        put: async (req, res) => {
          const key = typeof req === 'string' ? req : req.url;
          edgeStore.set(key, res.clone());
        },
        delete: async (req) => {
          edgeDeleteCalls += 1;
          const key = typeof req === 'string' ? req : req.url;
          return edgeStore.delete(key);
        }
      }
    };

    try {
      const now = '2026-12-31T21:30:00.000Z';
      const secret = 'test-session-secret-lands-edge-cache-12345';
      await db.run(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES ('u-cache-1', 'cache@example.com', 'Cache User', 'cache_artist', 1, '0x1111111111111111111111111111111111111111', '{}', ?, ?)`,
        [now, now]
      );
      await db.run(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES ('GLAND-9R1652RR', '9r1652rr', 39.729223, -121.839237, 'u-cache-1', '0x1111111111111111111111111111111111111111', '0x1111111111111111111111111111111111111111', 0, ?)`,
        [now]
      );
      await db.run(
        `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
         VALUES ('GLAND-9R1652RR', 'u-cache-1', '0x1111111111111111111111111111111111111111', 'Before Edit', '', ?)`,
        [now]
      );

      let d1BatchCount = 0;
      const makeStmt = (sql, params = []) => ({
        bind: (...p) => makeStmt(sql, p),
        first: async () => db.get(sql, params),
        all: async () => ({ results: await db.all(sql, params) }),
        run: async () => ({ meta: await db.run(sql, params) }),
        _sql: sql,
        _params: params
      });
      const fakeD1 = {
        prepare: (sql) => makeStmt(sql, []),
        batch: async (stmts) => {
          d1BatchCount += 1;
          const results = [];
          for (const st of stmts) {
            results.push({ results: await db.all(st._sql, st._params) });
          }
          return results;
        }
      };

      const env = {
        DB: fakeD1,
        SESSION_SECRET: secret,
        WALLET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        PUBLIC_URL: 'https://spray.land'
      };
      const pendingBg = [];
      const ctx = { waitUntil: (p) => pendingBg.push(Promise.resolve(p)) };

      // 1) First request: MISS -> queries D1 once, populates edge cache
      const r1 = await worker.fetch(
        new Request('https://api.spray.land/api/lands', {
          headers: { Origin: 'https://spray.land' }
        }),
        env,
        ctx
      );
      await Promise.all(pendingBg.splice(0));
      assert.equal(r1.status, 200);
      assert.equal(r1.headers.get('X-Lands-Cache'), 'MISS');
      assert.equal(r1.headers.get('Access-Control-Allow-Origin'), 'https://spray.land');
      assert.match(r1.headers.get('Cache-Control') || '', /max-age=0.*s-maxage=8.*stale-while-revalidate=20/);
      const etag = r1.headers.get('ETag');
      assert.ok(etag && etag.startsWith('W/"lands-'));
      assert.equal(d1BatchCount, 1);
      const body1 = await r1.json();
      assert.equal(body1.parcels[0].displayName, 'Before Edit');

      // 2) Second request via /api/parcels from different Origin: HIT with 0 D1 queries & isolated CORS!
      const r2 = await worker.fetch(
        new Request('https://spray.land/api/parcels', {
          headers: { Origin: 'https://admin.spray.land' }
        }),
        env,
        ctx
      );
      assert.equal(r2.status, 200);
      assert.equal(r2.headers.get('X-Lands-Cache'), 'HIT');
      assert.equal(r2.headers.get('Access-Control-Allow-Origin'), 'https://admin.spray.land');
      assert.equal(d1BatchCount, 1, 'Edge cache HIT must execute 0 D1 queries');

      // 3) Conditional ETag request returns 304 Not Modified with 0 D1 queries
      const r304 = await worker.fetch(
        new Request('https://api.spray.land/api/lands', {
          headers: { Origin: 'https://spray.land', 'If-None-Match': etag }
        }),
        env,
        ctx
      );
      assert.equal(r304.status, 304);
      assert.equal(r304.headers.get('X-Lands-Cache'), 'HIT');
      assert.equal(d1BatchCount, 1);

      // 4) Simulate STALE SWR window (12s old) -> immediate STALE response + background refresh via waitUntil
      const cacheKey = [...edgeStore.keys()][0];
      const existingCached = edgeStore.get(cacheKey);
      const staleText = await existingCached.clone().text();
      const staleHeaders = new Headers(existingCached.headers);
      staleHeaders.set('X-Lands-Cached-At', String(Date.now() - 12_000));
      edgeStore.set(cacheKey, new Response(staleText, { status: 200, headers: staleHeaders }));

      const rStale = await worker.fetch(
        new Request('https://api.spray.land/api/lands', {
          headers: { Origin: 'https://spray.land' }
        }),
        env,
        ctx
      );
      assert.equal(rStale.status, 200);
      assert.equal(rStale.headers.get('X-Lands-Cache'), 'STALE');
      assert.ok(pendingBg.length > 0, 'STALE SWR hit must schedule background revalidation via waitUntil');
      await Promise.all(pendingBg.splice(0));
      assert.equal(d1BatchCount, 2, 'Background SWR refresh should have run 1 D1 batch');

      // 5) ?fresh=1 bypasses edge cache cleanly
      const rBypass = await worker.fetch(
        new Request('https://api.spray.land/api/lands?fresh=1', {
          headers: { Origin: 'https://spray.land' }
        }),
        env,
        ctx
      );
      await Promise.all(pendingBg.splice(0));
      assert.equal(rBypass.status, 200);
      assert.equal(rBypass.headers.get('X-Lands-Cache'), 'BYPASS');
      assert.equal(d1BatchCount, 3);

      // 6) Verify mutation classifier (invalidates on land/sculpture/profile writes, ignores high-freq telemetry/view/star)
      assert.equal(shouldInvalidateLandsCacheForMutation('POST', '/api/lands/claim'), true);
      assert.equal(shouldInvalidateLandsCacheForMutation('POST', '/api/publish'), true);
      assert.equal(shouldInvalidateLandsCacheForMutation('PATCH', '/api/profile'), true);
      assert.equal(shouldInvalidateLandsCacheForMutation('POST', '/api/lands/GLAND-1/settings'), true);
      assert.equal(shouldInvalidateLandsCacheForMutation('DELETE', '/api/sculptures/sc-1'), true);
      assert.equal(shouldInvalidateLandsCacheForMutation('POST', '/api/telemetry/client'), false);
      assert.equal(shouldInvalidateLandsCacheForMutation('POST', '/api/lands/GLAND-1/view'), false);
      assert.equal(shouldInvalidateLandsCacheForMutation('POST', '/api/lands/GLAND-1/star'), false);
      assert.equal(shouldInvalidateLandsCacheForMutation('GET', '/api/lands'), false);

      // 7) Live write (PATCH /api/profile username rename) automatically invalidates edge cache so next read is fresh!
      const token = await signJwt({ sub: 'u-cache-1' }, secret);
      const patchRes = await worker.fetch(
        new Request('https://api.spray.land/api/profile', {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            Origin: 'https://spray.land'
          },
          body: JSON.stringify({ username: 'fresh_artist', bio: 'Updated bio' })
        }),
        env,
        ctx
      );
      await Promise.all(pendingBg.splice(0));
      assert.equal(patchRes.status, 200);
      assert.ok(edgeDeleteCalls >= 1, 'Successful mutating write must delete edge cache entry');

      const rAfterWrite = await worker.fetch(
        new Request('https://api.spray.land/api/lands', {
          headers: { Origin: 'https://spray.land' }
        }),
        env,
        ctx
      );
      await Promise.all(pendingBg.splice(0));
      assert.equal(rAfterWrite.status, 200);
      assert.equal(rAfterWrite.headers.get('X-Lands-Cache'), 'MISS');
      const bodyAfter = await rAfterWrite.json();
      assert.equal(bodyAfter.parcels[0].stewardUsername, 'fresh_artist');
    } finally {
      globalThis.caches = origCaches;
      await db.close?.();
    }
  });
});
