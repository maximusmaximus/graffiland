import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  auditPublicArchiveZeroPii,
  buildOpenLandsArchiveDataset,
  computeFootprintPolygonRing,
  loadSinglePublicLandExport,
  renderLandExportMarkdown
} from '../shared/landArchiveExport.mjs';
import { runExportLandsArchive } from '../scripts/export-lands-archive.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.join(REPO_ROOT, 'worker/schema.sql'), 'utf8');

function seedAdversarialDb(sqlitePath) {
  const db = new DatabaseSync(sqlitePath);
  db.exec(SCHEMA_SQL);
  const now = '2026-12-08T04:00:00.000Z';

  // Public user with show_agent_names = 0
  db.prepare(
    `INSERT INTO users (id, email, name, username, profile_public, show_agent_names, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, 1, 0, ?, ?, ?, ?)`
  ).run(
    'google:104375616585043575848',
    'secret-owner@example.com',
    'Alice Builder',
    'alice',
    '0x000000000000000000000000000000000000dEaD',
    '{"iv":"123","cipher":"DO_NOT_LEAK_WALLET"}',
    now,
    now
  );

  // Private user with profile_public = 0
  db.prepare(
    `INSERT INTO users (id, email, name, username, profile_public, show_agent_names, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`
  ).run(
    'google:999888777666555',
    'hidden-user@example.com',
    'Bob Private',
    'bobsecret',
    '0x000000000000000000000000000000000000bEEF',
    '{"cipher":"DO_NOT_LEAK_BOB"}',
    now,
    now
  );

  db.prepare(
    `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
     VALUES ('GLAND-OPEN0001', '9q8yyk8y', 37.7749, -122.4194, 'google:104375616585043575848', '0x000000000000000000000000000000000000dEaD', '0x000000000000000000000000000000000000dEaD', 2, ?)`
  ).run(now);

  db.prepare(
    `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, rotation_deg, updated_at)
     VALUES ('GLAND-OPEN0001', 37.7749, -122.4194, 20, 16, 18, 30, ?)`
  ).run(now);

  // Agent steward where owner has show_agent_names = 0 -> SecretAgentBot99 MUST NOT leak!
  db.prepare(
    `INSERT INTO land_steward_state (parcel_id, steward_sub, steward_address, steward_name, steward_type, status, claimed_at, had_human_interaction, updated_at)
     VALUES ('GLAND-OPEN0001', 'google:104375616585043575848', '0x000000000000000000000000000000000000dEaD', 'SecretAgentBot99', 'agent', 'awakened', ?, 1, ?)`
  ).run(now, now);

  db.prepare(
    `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
     VALUES ('GLAND-OPEN0001', 'google:104375616585043575848', '0x000000000000000000000000000000000000dEaD', 'Neon Plaza', 'Open archive showcase', ?)`
  ).run(now);

  // Visible custom GLB artwork by public user
  db.prepare(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, place_name, country, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash,
      simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
    ) VALUES (
      'sc-pub-glb', 'Cyber Crane', 'Public GLB', 'google:104375616585043575848', 'Alice Builder', 'secret-owner@example.com',
      '0x000000000000000000000000000000000000dEaD', 37.7749, -122.4194, 'GLAND-OPEN0001', '9q8yyk8y', 'San Francisco', 'US',
      '[]', 1, 95, '{}', '0xaa', 'bafyMeta', 'bafyModel', 'bafyImg', 'https://ipfs.example/m',
      46630, 'Robinhood', '0x0000000000000000000000000000000000000002', '10', '0xtx10',
      0, 500, '0x000000000000000000000000000000000000dEaD', 'v1', 0, ?
    )`
  ).run(now);
  db.prepare(
    `INSERT INTO sculpture_models (sculpture_id, parcel_id, model_format, mime_type, source_type, model_url, model_cid, byte_length, scale, rotation_y, updated_at)
     VALUES ('sc-pub-glb', 'GLAND-OPEN0001', 'glb', 'model/gltf-binary', 'r2', 'https://api.spray.land/api/media/models/crane.glb', 'bafyModel', 42000, 1.5, 45, ?)`
  ).run(now);

  // Visible voxel artwork by PRIVATE user (profile_public = 0) -> handle/name MUST be anonymized!
  db.prepare(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, place_name, country, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash,
      simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
    ) VALUES (
      'sc-priv-vox', 'Anonymous Cube', 'Voxel art', 'google:999888777666555', 'Bob Private', 'hidden-user@example.com',
      '0x000000000000000000000000000000000000bEEF', 37.7750, -122.4193, 'GLAND-OPEN0001', '9q8yyk8y', 'San Francisco', 'US',
      '[[0,0,0,"#00f5d4"],[1,0,0,"#ff3e7f"]]', 2, 91, '{}', '0xbb', 'bafyMeta2', 'bafyModel2', 'bafyImg2', 'https://ipfs.example/m2',
      46630, 'Robinhood', '0x0000000000000000000000000000000000000002', '11', '0xtx11',
      0, 500, '0x000000000000000000000000000000000000bEEF', 'v1', 0, ?
    )`
  ).run(now);

  // Soft-deleted sculpture (hidden = 1) -> MUST NEVER appear!
  db.prepare(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash,
      simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
    ) VALUES (
      'sc-deleted', 'DELETED_SECRET_ART', 'Should never export', 'google:104375616585043575848', 'Alice Builder', 'secret-owner@example.com',
      '0x000000000000000000000000000000000000dEaD', 37.7749, -122.4194, 'GLAND-OPEN0001', '9q8yyk8y',
      '[]', 1, 90, '{}', '0xcc', 'bafyDel', 'bafyDel', 'bafyDel', 'https://ipfs.example/d',
      46630, 'Robinhood', '0x0000000000000000000000000000000000000002', '12', '0xtx12',
      0, 500, '0x000000000000000000000000000000000000dEaD', 'v1', 1, ?
    )`
  ).run(now);

  // Public trigger (with unlock_secret_hash that MUST be stripped) + hidden trigger (MUST be omitted)
  db.prepare(
    `INSERT INTO land_triggers (id, parcel_id, trigger_type, name, is_hidden, unlock_mode, unlock_secret_hash, unlock_hint, enabled, created_by_sub, created_at, updated_at)
     VALUES ('tr-pub', 'GLAND-OPEN0001', 'proximity', 'Welcome Chime', 0, 'passphrase', 'SUPER_SECRET_HASH_VALUE', 'Say hi', 1, 'google:104375616585043575848', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO land_triggers (id, parcel_id, trigger_type, name, is_hidden, enabled, created_by_sub, created_at, updated_at)
     VALUES ('tr-hid', 'GLAND-OPEN0001', 'proximity', 'HIDDEN_EASTER_EGG', 1, 1, 'google:104375616585043575848', ?, ?)`
  ).run(now, now);

  // Public + hidden entity link
  db.prepare(
    `INSERT INTO entity_links (id, parcel_id, title, target_url, is_hidden, enabled, created_by_sub, created_at, updated_at)
     VALUES ('lk-pub', 'GLAND-OPEN0001', 'Official Portal', 'https://spray.land', 0, 1, 'google:104375616585043575848', ?, ?)`
  ).run(now, now);
  db.prepare(
    `INSERT INTO entity_links (id, parcel_id, title, target_url, is_hidden, enabled, created_by_sub, created_at, updated_at)
     VALUES ('lk-hid', 'GLAND-OPEN0001', 'HIDDEN_SECRET_LINK', 'https://example.invalid', 1, 1, 'google:104375616585043575848', ?, ?)`
  ).run(now, now);

  db.close();
}

describe('Open-Data Virtual Lands Archive & Zero-PII Gate', () => {
  test('computeFootprintPolygonRing generates closed RFC 7946 5-point ring', () => {
    const ring = computeFootprintPolygonRing({
      centerLat: 37.7749,
      centerLng: -122.4194,
      widthMeters: 20,
      depthMeters: 14,
      rotationDeg: 25
    });
    assert.ok(Array.isArray(ring));
    assert.equal(ring.length, 5);
    assert.deepEqual(ring[0], ring[4]);
  });

  test('auditPublicArchiveZeroPii fails closed on leaked emails, OAuth subs, JWTs, or private keys', () => {
    assert.equal(auditPublicArchiveZeroPii({ name: 'Neon Plaza', count: 3 }).ok, true);
    assert.equal(auditPublicArchiveZeroPii({ note: 'user' + '@' + 'domain.com' }).ok, false);
    assert.equal(auditPublicArchiveZeroPii({ actor: 'google:' + '12345678901' }).ok, false);
    assert.equal(auditPublicArchiveZeroPii({ unlock_secret_hash: 'abc' }).ok, false);
    assert.equal(auditPublicArchiveZeroPii({ encrypted_wallet_json: '{}' }).ok, false);
    const fakeJwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjMifQ', 'c2lnbmF0dXJlMTIzNDU'].join('.');
    assert.equal(auditPublicArchiveZeroPii({ tok: fakeJwt }).ok, false);
  });

  test('full disk export strips ALL PII, hidden sculptures/links/triggers, secret hashes & respects privacy flags', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-lands-export-'));
    try {
      const dbPath = path.join(work, 'test.sqlite');
      const outDir = path.join(work, 'archive');
      seedAdversarialDb(dbPath);

      const ds = await runExportLandsArchive({ sqlite: dbPath, outDir });
      assert.equal(ds.manifest.counts.lands, 1);
      assert.equal(ds.manifest.counts.sculptures, 2);
      assert.equal(ds.manifest.counts.voxelFiles, 1);
      assert.equal(ds.manifest.counts.customR2MediaObjects, 1);
      assert.equal(ds.customR2MediaRefs[0].r2Key, 'models/crane.glb');

      // Inspect every generated file on disk for forbidden leaks
      const forbiddenTokens = [
        'secret-owner@example.com',
        'hidden-user@example.com',
        'DO_NOT_LEAK_WALLET',
        'DO_NOT_LEAK_BOB',
        'google:104375616585043575848',
        'google:999888777666555',
        'bobsecret',
        'Bob Private',
        'SecretAgentBot99',
        'DELETED_SECRET_ART',
        'SUPER_SECRET_HASH_VALUE',
        'HIDDEN_EASTER_EGG',
        'HIDDEN_SECRET_LINK'
      ];

      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(p);
          else {
            const text = fs.readFileSync(p, 'utf8');
            for (const tok of forbiddenTokens) {
              assert.equal(text.includes(tok), false, `Forbidden token "${tok}" leaked into ${p}`);
            }
          }
        }
      };
      walk(outDir);

      // Verify GeoJSON, NDJSON, voxel file, land bundle, schema & examples exist
      const geo = JSON.parse(fs.readFileSync(path.join(outDir, 'catalog/lands.geojson'), 'utf8'));
      assert.equal(geo.type, 'FeatureCollection');
      assert.equal(geo.features.length, 1);
      assert.equal(geo.features[0].geometry.type, 'Polygon');
      assert.deepEqual(geo.features[0].geometry.coordinates[0][0], geo.features[0].geometry.coordinates[0][4]);

      const ndjsonLines = fs
        .readFileSync(path.join(outDir, 'catalog/sculptures.ndjson'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      assert.equal(ndjsonLines.length, 2);
      const privArtwork = ndjsonLines.find((s) => s.sculptureId === 'sc-priv-vox');
      assert.equal(privArtwork.artistHandle, '');
      assert.equal(privArtwork.artistLabel, 'Community Creator');

      const land = JSON.parse(fs.readFileSync(path.join(outDir, 'lands/GLAND-OPEN0001/land.json'), 'utf8'));
      assert.equal(land.steward.displayLabel, '@alice');
      assert.equal(land.steward.aiAssisted, true);
      assert.equal(land.triggers.length, 1);
      assert.equal(land.triggers[0].name, 'Welcome Chime');
      assert.equal(land.links.length, 1);
      assert.ok(fs.existsSync(path.join(outDir, 'lands/GLAND-OPEN0001/voxels/sc-priv-vox.json')));
      assert.ok(fs.existsSync(path.join(outDir, 'schemas/land-archive.v1.schema.json')));
      assert.ok(fs.existsSync(path.join(outDir, 'examples/threejs-viewer/index.html')));

      // Content digest is deterministic across different export timestamps
      const ds2 = await buildOpenLandsArchiveDataset({
        capturedAt: '2026-12-09T12:00:00.000Z',
        parcels: [],
        sculptures: []
      });
      const ds3 = await buildOpenLandsArchiveDataset({
        capturedAt: '2026-12-10T18:30:00.000Z',
        parcels: [],
        sculptures: []
      });
      assert.equal(ds2.manifest.contentSha256, ds3.manifest.contentSha256);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });

  test('loadSinglePublicLandExport & renderLandExportMarkdown support on-demand API output', async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-single-export-'));
    try {
      const dbPath = path.join(work, 'single.sqlite');
      seedAdversarialDb(dbPath);
      const sqlite = new DatabaseSync(dbPath, { readOnly: true });
      const adapter = {
        get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
        all: async (sql, params = []) => sqlite.prepare(sql).all(...params) || []
      };
      const out = await loadSinglePublicLandExport(adapter, 'gland-open0001', { includeVoxels: true });
      sqlite.close();

      assert.ok(out);
      assert.equal(out.land.parcelId, 'GLAND-OPEN0001');
      assert.equal(out.land.sculptures.length, 2);
      assert.equal(out.geojson.features.length, 1);

      const md = renderLandExportMarkdown(out.land);
      assert.ok(md.includes('# Neon Plaza (`GLAND-OPEN0001`)'));
      assert.ok(md.includes('Cyber Crane'));
      assert.equal(md.includes('DELETED_SECRET_ART'), false);
      assert.equal(md.includes('secret-owner@example.com'), false);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
});
