import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-deed-reissue-'));
process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'deed-reissue.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ADMIN_EMAILS = 'admin@sland.test';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
process.env.ROBINHOOD_ROYALTY_RECEIVER = '0x000000000000000000000000000000000000dEaD';

const { createAppServer } = await import('../server/index.mjs');
const {
  buildLandDeedMetadata,
  ensureLandDeedMinted,
  reissueLandDeed
} = await import('../shared/landDeedService.mjs');
const {
  computeOrientedFootprintLngLat,
  ensureLandVolumeFitsSculptures,
  footprintsOverlap,
  validateAndNormalizeLandVolume
} = await import('../shared/landVolume.mjs');
const { ERC721_LAND_DEED_ABI } = await import('../shared/transferMessage.mjs');
const { extractTokenIdFromLogs } = await import('../shared/chainRpc.mjs');

let server;
let baseUrl;
let adminAccount;
let ownerAccount;

async function apiJson(route, options = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function registerHuman(email, name) {
  const res = await apiJson('/api/auth/google', {
    method: 'POST',
    body: JSON.stringify({ devProfile: { email, name } })
  });
  assert.equal(res.status, 200);
  return {
    token: res.body.token,
    user: res.body.user,
    walletAddress: res.body.user.walletAddress
  };
}

function makePolPayload(lat, lng) {
  const now = Date.now();
  return {
    gpsSamples: [
      { lat, lng, t: now - 4000 },
      { lat: lat + 0.00001, lng: lng + 0.00001, t: now - 1000 }
    ],
    gyroSamples: 24,
    cameraFrames: 12,
    opticalFlowCorrelation: 0.92,
    horizonLuminance: 140,
    ambientPalette: ['#00f5d4', '#1a2b4c', '#ffd166'],
    visualDHash: 'a1b2c3d4e5f60718',
    cameraFacingMode: 'environment',
    cameraResolution: '3840x2160',
    sculptDurationMs: 10000,
    sceneCoveragePct: 100,
    scannedSectors: 10,
    placementPrecisionMeters: 0.1
  };
}

function makeSqliteAdapter(sqliteDb) {
  return {
    async exec(sql) {
      sqliteDb.exec(sql);
    },
    async run(sql, params = []) {
      return sqliteDb.prepare(sql).run(...params);
    },
    async get(sql, params = []) {
      return sqliteDb.prepare(sql).get(...params) || null;
    },
    async all(sql, params = []) {
      return sqliteDb.prepare(sql).all(...params);
    }
  };
}

describe('Land Deed Reissue, Overlap Guard & Stibblez Repair', () => {
  before(async () => {
    const { server: srv } = createAppServer({ publishRateLimit: 200, mcpRateLimit: 400 });
    server = srv;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
    adminAccount = await registerHuman('admin@sland.test', 'Admin Operator');
    ownerAccount = await registerHuman('stibblez@sland.test', 'Stibblez Owner');
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    try {
      fs.rmSync(testTmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows sqlite lock
    }
  });

  test('1. Compiled GraffilandLandDeed ABI exposes reissueLandDeed & extractTokenIdFromLogs decodes it', async () => {
    const artifactPath = path.join(ROOT, 'contracts', 'build', 'GraffilandLandDeed.json');
    if (!fs.existsSync(artifactPath)) {
      const { compileAllContracts } = await import('../contracts/compile.mjs');
      compileAllContracts();
    }
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));
    const fns = new Set(artifact.abi.filter((x) => x.type === 'function').map((x) => x.name));
    const events = new Set(artifact.abi.filter((x) => x.type === 'event').map((x) => x.name));

    assert.ok(fns.has('reissueLandDeed'), 'GraffilandLandDeed.json must include reissueLandDeed');
    assert.ok(events.has('LandDeedReissued'), 'GraffilandLandDeed.json must include LandDeedReissued');

    const iface = new ethers.Interface(ERC721_LAND_DEED_ABI);
    const parcelBytes32 = ethers.keccak256(ethers.toUtf8Bytes('GLAND-9R1652QM'));
    const encoded = iface.encodeEventLog(iface.getEvent('LandDeedReissued'), [
      4n,
      19n,
      parcelBytes32,
      '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2'
    ]);
    const extracted = extractTokenIdFromLogs([{ topics: encoded.topics, data: encoded.data }], iface);
    assert.equal(extracted, '19');
  });

  test('2. buildLandDeedMetadata reports depthMeters for Length (m) instead of 0', () => {
    const meta = buildLandDeedMetadata({
      parcelId: 'GLAND-9R1652QM',
      displayName: 'Stibblez Land',
      deed: {
        tokenId: '1',
        ownerAddress: '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2',
        contractAddress: '0x1111111111111111111111111111111111111111',
        chainId: 46630
      },
      volume: { widthMeters: 14, depthMeters: 14, heightMeters: 16 },
      artworkCount: 5
    });
    const lengthAttr = meta.attributes.find((a) => a.trait_type === 'Length (m)');
    assert.ok(lengthAttr);
    assert.equal(lengthAttr.value, 14);
  });

  test('3. ensureLandVolumeFitsSculptures refuses horizontal expansion into a neighboring parcel', () => {
    const targetVol = validateAndNormalizeLandVolume({
      parcelId: 'GLAND-9R1652QM',
      geohash: '9r1652qm',
      centerLat: 39.72901,
      centerLng: -121.84067,
      widthMeters: 14,
      depthMeters: 14,
      heightMeters: 16,
      rotationDeg: 0
    }).volume;
    const neighborVol = {
      parcelId: 'GLAND-9R1652QN',
      geohash: '9r1652qn',
      centerLat: 39.728984,
      centerLng: -121.840867,
      widthMeters: 3.88,
      depthMeters: 3.2,
      heightMeters: 3,
      rotationDeg: 331.1,
      corners: computeOrientedFootprintLngLat({
        lat: 39.728984,
        lng: -121.840867,
        widthMeters: 3.88,
        depthMeters: 3.2,
        rotationDeg: 331.1
      }).corners
    };

    assert.equal(footprintsOverlap(targetVol, neighborVol, 0.15), false);

    // Oversized 45m voxel sculpture that would otherwise inflate into neighborVol
    const giantSculpture = {
      lat: 39.72901,
      lng: -121.84067,
      scale: 1,
      voxels: [
        { x: -22.5, y: 0, z: -14.5, scale: 1 },
        { x: 22.5, y: 9.0, z: 14.5, scale: 1 }
      ]
    };

    const guarded = ensureLandVolumeFitsSculptures(targetVol, [giantSculpture], {
      paddingFraction: 0.1,
      neighborVolumes: [neighborVol]
    });
    assert.equal(guarded.widthMeters, 14);
    assert.equal(guarded.depthMeters, 14);
    assert.equal(footprintsOverlap(guarded, neighborVol, 0.15), false);

    // Without any blocking neighbor, legacy auto-fit still works normally
    const unguarded = ensureLandVolumeFitsSculptures(targetVol, [giantSculpture], {
      paddingFraction: 0.1,
      neighborVolumes: []
    });
    assert.ok(unguarded.widthMeters > 45);
  });

  test('4. reissueLandDeed cleanly forgets simulated deed #4, attaches live on-chain NFT, and rolls back safely on mint failure', async () => {
    const memDb = new DatabaseSync(':memory:');
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
    memDb.exec(schemaSql);
    const db = makeSqliteAdapter(memDb);

    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO land_parcels (
        parcel_id, geohash, center_lat, center_lng,
        first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at
      ) VALUES ('GLAND-9R1652QM', '9r1652qm', 39.72901, -121.84067, 'google:115502120845489108867',
        '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', 5, ?)`,
      [now]
    );
    await db.run(
      `INSERT INTO land_steward_state (
        parcel_id, steward_sub, steward_address, steward_name, steward_type, status,
        claimed_at, lease_expires_at, awakened_at, had_human_interaction, updated_at
      ) VALUES ('GLAND-9R1652QM', 'google:115502120845489108867', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2',
        '@dukenukem', 'human', 'awakened', ?, '', ?, 1, ?)`,
      [now, now, now]
    );
    await db.run(
      `INSERT INTO land_deed_nfts (
        parcel_id, token_id, contract_address, chain_id, chain_name,
        owner_sub, owner_address, original_steward_address,
        tx_hash, metadata_uri, simulated, mint_trigger, minted_at, updated_at
      ) VALUES ('GLAND-9R1652QM', '4', '0x0000000000000000000000000000000051A9DEED', 46630, 'Robinhood Chain Testnet',
        'google:115502120845489108867', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2',
        '0x345849c19292028c78abb28107d3f34b30680169b7a619897d427b2dc38a690b',
        'https://spray.land/api/lands/GLAND-9R1652QM/deed.json', 1, 'human_art_permanent', ?, ?)`,
      [now, now]
    );
    await db.run(
      `INSERT INTO land_deed_transfers (
        id, parcel_id, token_id, from_address, to_address, tx_hash, simulated, method, transferred_by_sub, created_at
      ) VALUES ('old-tx', 'GLAND-9R1652QM', '4', '0x0000000000000000000000000000000000000001',
        '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '0x1234', 1, 'simulated', 'google:1', ?)`,
      [now]
    );

    // Failed live mint must NOT delete existing deed row
    await assert.rejects(
      reissueLandDeed(db, {
        parcelId: 'GLAND-9R1652QM',
        mintLandDeedFn: async () => {
          throw new Error('RPC temporarily offline');
        }
      }),
      /RPC temporarily offline/
    );
    const stillOld = await db.get('SELECT * FROM land_deed_nfts WHERE parcel_id = ?', ['GLAND-9R1652QM']);
    assert.equal(stillOld.token_id, '4');

    // Successful live mint replaces #4 with real on-chain #1 and forgets old transfers
    const liveContract = '0x2222222222222222222222222222222222222222';
    const liveTxHash = '0x' + 'ab'.repeat(32);
    const res = await reissueLandDeed(db, {
      parcelId: 'GLAND-9R1652QM',
      chainCfg: { chainId: 46630, chainName: 'Robinhood Chain Testnet', landDeedContractAddress: liveContract },
      forgetPrevious: true,
      requireLiveChain: true,
      mintLandDeedFn: async (args) => {
        assert.equal(args.reissue, true);
        assert.equal(args.previousTokenId, '4');
        assert.equal(args.recipient, '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2');
        return { simulated: false, contractAddress: liveContract, tokenId: '1', txHash: liveTxHash };
      }
    });

    assert.equal(res.reissued, true);
    assert.equal(res.forgottenPrevious, true);
    assert.equal(res.previousDeed.tokenId, '4');
    assert.equal(res.deed.tokenId, '1');
    assert.equal(res.deed.simulated, false);
    assert.equal(res.deed.contractAddress, liveContract);
    assert.equal(res.deed.txHash, liveTxHash);

    const remainingTransfers = await db.all('SELECT * FROM land_deed_transfers WHERE parcel_id = ?', ['GLAND-9R1652QM']);
    assert.equal(remainingTransfers.length, 0);

    // Ensure idempotent ensureLandDeedMinted keeps the new live #1 intact
    const idemp = await ensureLandDeedMinted(db, { parcelId: 'GLAND-9R1652QM' });
    assert.equal(idemp.alreadyMinted, true);
    assert.equal(idemp.deed.tokenId, '1');
    assert.equal(idemp.deed.simulated, false);
    memDb.close();
  });

  test('5. HTTP POST /api/admin/lands/:parcelId/deed/reissue requires admin and cleanly replaces deed', async () => {
    const lat = 39.7311;
    const lng = -121.8422;
    const pub = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerAccount.token}`,
        'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
      },
      body: JSON.stringify({
        title: 'Compact Deed Check',
        description: 'Permanent mobile AR artwork to verify admin deed reissue route.',
        termsAccepted: true,
        voxels: [
          { x: 0, y: 0.1, z: 0, color: '#00f5d4', material: 'neon', scale: 1 },
          { x: 0.06, y: 0.15, z: 0, color: '#00f5d4', material: 'neon', scale: 1 },
          { x: 0.12, y: 0.2, z: 0, color: '#00f5d4', material: 'neon', scale: 1 },
          { x: 0.18, y: 0.25, z: 0, color: '#00f5d4', material: 'neon', scale: 1 }
        ],
        location: { lat, lng, accuracy: 5, altitude: 10 },
        proofOfLocation: makePolPayload(lat, lng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(pub.status, 201, `publish failed: ${JSON.stringify(pub.body)}`);
    const parcelId = pub.body.sculpture.parcelId;
    const beforeDeed = await apiJson(`/api/lands/${encodeURIComponent(parcelId)}/deed`);
    assert.equal(beforeDeed.status, 200);
    const oldTokenId = beforeDeed.body.deed.tokenId;

    // Non-admin must receive 403
    const forbidden = await apiJson(`/api/admin/lands/${encodeURIComponent(parcelId)}/deed/reissue`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ownerAccount.token}` },
      body: JSON.stringify({ forgetPrevious: true })
    });
    assert.equal(forbidden.status, 403);

    // Admin reissue succeeds and mints a fresh non-colliding tokenId
    const reissued = await apiJson(`/api/admin/lands/${encodeURIComponent(parcelId)}/deed/reissue`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminAccount.token}` },
      body: JSON.stringify({ forgetPrevious: true })
    });
    assert.equal(reissued.status, 200, `admin reissue failed: ${JSON.stringify(reissued.body)}`);
    assert.equal(reissued.body.reissued, true);
    assert.equal(reissued.body.forgottenPrevious, true);
    assert.equal(reissued.body.previousDeed.tokenId, oldTokenId);
    assert.notEqual(reissued.body.deed.tokenId, oldTokenId);

    // Live deed.json reflects valid non-zero Length (m)
    const metaRes = await apiJson(`/api/lands/${encodeURIComponent(parcelId)}/deed.json`);
    assert.equal(metaRes.status, 200);
    const lenAttr = metaRes.body.attributes.find((a) => a.trait_type === 'Length (m)');
    assert.ok(lenAttr && lenAttr.value > 0, `expected non-zero Length (m), got ${JSON.stringify(lenAttr)}`);
  });

  test('6. scripts/fix-stibblez-land.sql executes cleanly on schema.sql, shrinks GLAND-9R1652QM to 14x14x16 with zero overlaps, and forgets simulated deed #4', () => {
    const memDb = new DatabaseSync(':memory:');
    memDb.exec(fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8'));
    const now = new Date().toISOString();

    // Seed Stibblez Land + 3 affected sculptures + simulated deed #4
    memDb.prepare(
      `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
       VALUES ('GLAND-9R1652QM', '9r1652qm', 39.729052, -121.840711, 'google:115502120845489108867', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', 5, ?)`
    ).run(now);
    memDb.prepare(
      `INSERT INTO land_volumes (parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m, corners_json, updated_at)
       VALUES ('GLAND-9R1652QM', 39.729052, -121.840711, 54.31, 35.65, 11.12, 0.618, 310.3, 0, 1936.15, 21529.99, '[]', ?)`
    ).run(now);
    memDb.prepare(
      `INSERT INTO users (id, email, name, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES ('google:115502120845489108867', 'duke@test', 'Duke', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '{}', ?, ?)`
    ).run(now, now);
    for (const [id, title, lat, lng, dx, dy, dz] of [
      ['a1610478-3388-4319-bf23-4f0c37c8f680', 'Stibblez', 39.7290301, -121.8406825, -2.458, 0, -2.492],
      ['404b5d4a-fc33-4102-8a5c-1a8c9b2e6128', 'Turkey Day 2026 Coffee', 39.7289647, -121.840441, 17.464, 0, -13.916],
      ['549dec6c-71ac-4e51-946d-ed3d1e08e6cf', 'SEBUH — Colossal Monument | INFSOL', 39.7288799, -121.8406105, 0, 9.271, -2.395]
    ]) {
      memDb.prepare(
        `INSERT INTO sculptures (id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash, royalty_receiver, terms_accepted_version, created_at)
         VALUES (?, ?, 'desc', 'google:115502120845489108867', '@dukenukem', 'duke@test', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2',
          ?, ?, 'GLAND-9R1652QM', '9r1652qm', '[]', 0, 95, '{}', '0x01', 'cid1', 'cid2', 'cid3', 'https://ipfs',
          46630, 'Robinhood Chain Testnet', '0x6af29001302db349271dEE90890EdB60268Cf231', '49', '0xtx', '0x00', 'v5', ?)`
      ).run(id, title, lat, lng, now);
      memDb.prepare(
        `INSERT INTO sculpture_anchors (sculpture_id, parcel_id, dx, dy, dz, yaw, mesh_stats_json, updated_at)
         VALUES (?, 'GLAND-9R1652QM', ?, ?, ?, 0, '{"bbox":{"width":0.37,"height":0.31,"depth":0.26}}', ?)`
      ).run(id, dx, dy, dz, now);
    }
    memDb.prepare(
      `INSERT INTO land_deed_nfts (parcel_id, token_id, contract_address, chain_id, chain_name, owner_sub, owner_address, original_steward_address, tx_hash, metadata_uri, simulated, mint_trigger, minted_at, updated_at)
       VALUES ('GLAND-9R1652QM', '4', '0x0000000000000000000000000000000051A9DEED', 46630, 'Robinhood Chain Testnet', 'google:115502120845489108867', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '0x2C2b7C18eeDBFD26494E0BC39EdFD12561a8e0c2', '0xold', 'https://spray.land/api/lands/GLAND-9R1652QM/deed.json', 1, 'human_art_permanent', ?, ?)`
    ).run(now, now);

    // Execute repair SQL twice to prove idempotency
    const repairSql = fs.readFileSync(path.join(ROOT, 'scripts', 'fix-stibblez-land.sql'), 'utf8');
    memDb.exec(repairSql);
    memDb.exec(repairSql);

    const volRow = memDb.prepare("SELECT * FROM land_volumes WHERE parcel_id = 'GLAND-9R1652QM'").get();
    assert.equal(volRow.width_meters, 14);
    assert.equal(volRow.depth_meters, 14);
    assert.equal(volRow.height_meters, 16);
    assert.equal(volRow.rotation_deg, 0);

    const stibblezAnchor = memDb.prepare("SELECT * FROM sculpture_anchors WHERE sculpture_id = 'a1610478-3388-4319-bf23-4f0c37c8f680'").get();
    assert.equal(JSON.parse(stibblezAnchor.mesh_stats_json).transformScale, 0.2);

    const turkeyAnchor = memDb.prepare("SELECT * FROM sculpture_anchors WHERE sculpture_id = '404b5d4a-fc33-4102-8a5c-1a8c9b2e6128'").get();
    assert.equal(turkeyAnchor.dx, 3.5);
    assert.equal(turkeyAnchor.dz, -3.5);
    assert.equal(JSON.parse(turkeyAnchor.mesh_stats_json).bbox.width, 0.37);

    const deedAfter = memDb.prepare("SELECT * FROM land_deed_nfts WHERE parcel_id = 'GLAND-9R1652QM'").get();
    assert.equal(deedAfter, undefined, 'Simulated deed #4 must be deleted/forgotten');

    // Verify zero overlap with all 3 real production neighbors
    const fixedVol = {
      parcelId: 'GLAND-9R1652QM',
      centerLat: volRow.center_lat,
      centerLng: volRow.center_lng,
      widthMeters: volRow.width_meters,
      depthMeters: volRow.depth_meters,
      heightMeters: volRow.height_meters,
      rotationDeg: volRow.rotation_deg,
      corners: JSON.parse(volRow.corners_json)
    };
    const makeNeighbor = (parcelId, centerLat, centerLng, widthMeters, depthMeters, heightMeters, rotationDeg) => ({
      parcelId,
      centerLat,
      centerLng,
      widthMeters,
      depthMeters,
      heightMeters,
      rotationDeg,
      corners: computeOrientedFootprintLngLat({
        lat: centerLat,
        lng: centerLng,
        widthMeters,
        depthMeters,
        rotationDeg
      }).corners
    });
    const prodNeighbors = [
      makeNeighbor('GLAND-9R1652QN', 39.728984, -121.840867, 3.88, 3.2, 3, 331.1),
      makeNeighbor('GLAND-9R1652QK', 39.72873, -121.840577, 2.4, 1.08, 1.39, 0),
      makeNeighbor('GLAND-9R1652QT', 39.729006, -121.840279, 8.28, 13.2, 3.03, 0)
    ];
    for (const nb of prodNeighbors) {
      assert.equal(footprintsOverlap(fixedVol, nb, 0.15), false, `Must not overlap ${nb.parcelId}`);
    }
    memDb.close();
  });
});
