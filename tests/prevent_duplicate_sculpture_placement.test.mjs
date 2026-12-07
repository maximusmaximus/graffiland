import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { isMissingColumnError, getDbRunChanges } from '../shared/mcp/helpers.mjs';
import {
  applyCreateSculptureOnLand,
  findDuplicateSculptureOnLand,
  validateOrAutoFitMobilePublishOnLand
} from '../shared/mcp/landMutations.mjs';
import {
  SIGNATURE_EXECUTION_STALE_MS,
  compactSignatureRequestsMaintenance,
  enqueueSignatureRequest,
  executeValidatedSignatureRow,
  signRequestByMobile
} from '../shared/mcp/signatureService.mjs';
import { decodeGeohashBounds, encodeGeohash } from '../server/services/pol.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');

function buildMinimalGlbBase64({ width = 0.8, height = 1.2, depth = 0.12, tag = 'sign-a' } = {}) {
  const positions = new Float32Array([
    -width / 2, 0, -depth / 2,
    width / 2, 0, depth / 2,
    0, height, 0
  ]);
  const binRaw = Buffer.from(positions.buffer);
  const binPad = (4 - (binRaw.length % 4)) % 4;
  const binChunk = Buffer.concat([binRaw, Buffer.alloc(binPad, 0)]);

  const gltf = {
    asset: { version: '2.0', generator: `test-${tag}` },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: tag }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    buffers: [{ byteLength: binRaw.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: binRaw.length, target: 34962 }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [-width / 2, 0, -depth / 2],
        max: [width / 2, height, depth / 2]
      }
    ]
  };
  const jsonRaw = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunk = Buffer.concat([jsonRaw, Buffer.alloc(jsonPad, 0x20)]);

  const totalLen = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // 'glTF'
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(totalLen, 8);

  const jsonHdr = Buffer.alloc(8);
  jsonHdr.writeUInt32LE(jsonChunk.length, 0);
  jsonHdr.writeUInt32LE(0x4e4f534a, 4); // 'JSON'

  const binHdr = Buffer.alloc(8);
  binHdr.writeUInt32LE(binChunk.length, 0);
  binHdr.writeUInt32LE(0x004e4942, 4); // 'BIN\0'

  return Buffer.concat([header, jsonHdr, jsonChunk, binHdr, binChunk]).toString('base64');
}

function createTestEnv({ dropAgentNameColumn = false, failAnchorAfterInsert = false } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);

  if (dropAgentNameColumn) {
    sqlite.exec(`
      DROP TABLE sculpture_layers;
      CREATE TABLE sculpture_layers (
        sculpture_id TEXT PRIMARY KEY,
        parcel_id TEXT NOT NULL,
        layer_role TEXT NOT NULL DEFAULT 'artist_work',
        quest_id TEXT DEFAULT '',
        plinth_slot_id TEXT DEFAULT '',
        agent_id TEXT DEFAULT '',
        qual_contributor INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  let anchorFailArmed = failAnchorAfterInsert;
  const db = {
    raw: sqlite,
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      if (anchorFailArmed && /INSERT INTO sculpture_anchors/i.test(sql)) {
        anchorFailArmed = false;
        throw new Error('D1_ERROR: transient write timeout on sculpture_anchors');
      }
      return sqlite.prepare(sql).run(...params);
    }
  };

  const wallet = ethers.Wallet.createRandom();
  const now = new Date().toISOString();
  const ownerUser = {
    id: 'google:owner-dup-test',
    email: 'owner@example.com',
    name: 'Owner Test',
    username: 'ownertest',
    wallet_address: wallet.address,
    custom_payout_address: ''
  };
  sqlite
    .prepare(
      `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, '{}', ?, ?)`
    )
    .run(
      ownerUser.id,
      ownerUser.email,
      ownerUser.name,
      ownerUser.username,
      ownerUser.wallet_address,
      now,
      now
    );

  const lat = 37.7749;
  const lng = -122.4194;
  const geohash = encodeGeohash(lat, lng, 8);
  const parcelId = `GLAND-${geohash.toUpperCase()}`;
  const bounds = decodeGeohashBounds(geohash);

  sqlite
    .prepare(
      `INSERT INTO land_parcels (
         parcel_id, geohash, center_lat, center_lng,
         first_claimant_sub, first_claimant_address, latest_claimant_address,
         sculpture_count, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(parcelId, geohash, bounds.center[0], bounds.center[1], ownerUser.id, wallet.address, wallet.address, now);

  sqlite
    .prepare(
      `INSERT INTO land_volumes (
         parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
         z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m, corners_json, updated_at
       ) VALUES (?, ?, ?, 20, 20, 12, 1, 0, 0, 400, 4800, '[]', ?)`
    )
    .run(parcelId, bounds.center[0], bounds.center[1], now);

  sqlite
    .prepare(
      `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, updated_at)
       VALUES (?, ?, ?, 'Candy Plaza', ?)`
    )
    .run(parcelId, ownerUser.id, wallet.address, now);

  const parcelCtx = {
    parcelId,
    geohash,
    bounds,
    visibleRows: []
  };

  const stagedMap = new Map();
  const stagedBlobStore = {
    map: stagedMap,
    async put(key, value) {
      stagedMap.set(key, value);
    },
    async get(key) {
      return stagedMap.has(key) ? stagedMap.get(key) : null;
    },
    async delete(key) {
      stagedMap.delete(key);
    }
  };

  let mintCalls = 0;
  let pinCalls = 0;
  const makePinFn = ({ modelCachedInR2 = false, delayMs = 0, failOnce = false } = {}) => {
    let shouldFail = failOnce;
    return async ({ customModel, voxels }) => {
      pinCalls += 1;
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      if (shouldFail) {
        shouldFail = false;
        throw new Error('Pinata 503 temporarily unavailable');
      }
      const digest = customModel?.bytes
        ? ethers.keccak256(customModel.bytes).slice(2, 46)
        : ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify(voxels || []))).slice(2, 46);
      const modelCid = `Qm${digest}`;
      return {
        metadataCid: `QmMeta${digest.slice(0, 38)}`,
        modelCid,
        modelUri: `ipfs://${modelCid}`,
        imageCid: `QmImg${digest.slice(0, 39)}`,
        metadataUri: `ipfs://QmMeta${digest.slice(0, 38)}`,
        gatewayUrl: `https://ipfs.example/ipfs/${modelCid}`,
        modelCachedInR2
      };
    };
  };

  const makeMintFn = ({ delayMs = 0 } = {}) => async () => {
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
    mintCalls += 1;
    return {
      chainId: 46630,
      chainName: 'Robinhood Chain Testnet',
      contractAddress: '0x6af29001302db349271dEE90890EdB60268Cf231',
      tokenId: String(300 + mintCalls),
      txHash: ethers.keccak256(ethers.toUtf8Bytes(`mint-tx-${mintCalls}-${Date.now()}`)),
      simulated: true,
      royaltyBps: 500,
      royaltyReceiver: wallet.address
    };
  };

  return {
    sqlite,
    db,
    wallet,
    ownerUser,
    parcelId,
    geohash,
    bounds,
    parcelCtx,
    stagedBlobStore,
    makePinFn,
    makeMintFn,
    getMintCalls: () => mintCalls,
    getPinCalls: () => pinCalls,
    close: () => sqlite.close()
  };
}

describe('Duplicate Sculpture Placement Prevention & Approval Atomicity', () => {
  test('1. isMissingColumnError matches both SELECT/UPDATE ("no such column") and SQLite/D1 INSERT ("has no column named")', () => {
    const insertErr = new Error(
      'D1_ERROR: table sculpture_layers has no column named agent_name: SQLITE_ERROR'
    );
    const selectErr = new Error('SQLITE_ERROR: no such column: u.show_agent_names');
    const uniqueErr = new Error('UNIQUE constraint failed: users.username');

    assert.equal(isMissingColumnError(insertErr), true);
    assert.equal(isMissingColumnError(insertErr, 'agent_name'), true);
    assert.equal(isMissingColumnError(insertErr, 'other_col'), false);

    assert.equal(isMissingColumnError(selectErr), true);
    assert.equal(isMissingColumnError(selectErr, 'show_agent_names'), true);
    assert.equal(isMissingColumnError(selectErr, 'profile_public'), false);

    assert.equal(isMissingColumnError(uniqueErr), false);
    assert.equal(isMissingColumnError(uniqueErr, 'username'), false);

    assert.equal(getDbRunChanges({ changes: 1 }), 1);
    assert.equal(getDbRunChanges({ meta: { changes: 0 } }), 0);
    assert.equal(getDbRunChanges(undefined), null);
  });

  test('2. Missing sculpture_layers.agent_name column falls back cleanly on INSERT without stranding approval as pending', async () => {
    const env = createTestEnv({ dropAgentNameColumn: true });
    try {
      const signB64 = buildMinimalGlbBase64({ tag: 'free-candy-sign' });
      const reqObj = await enqueueSignatureRequest(env.db, {
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        agentName: 'SPRAY.LAND Land3000',
        payload: {
          title: 'Free Candy Sign',
          description: 'Neon metal street sign',
          modelFormat: 'glb',
          modelBase64: signB64
        },
        stagedBlobStore: env.stagedBlobStore
      });

      const out = await signRequestByMobile(env.db, {
        requestId: reqObj.id,
        user: env.ownerUser,
        decryptEmbeddedPrivateKey: async () => env.wallet.privateKey,
        pinSculptureFn: env.makePinFn(),
        mintSculptureFn: env.makeMintFn(),
        stagedBlobStore: env.stagedBlobStore
      });

      assert.equal(out.ok, true);
      assert.equal(out.request.status, 'executed');
      assert.ok(out.request.sculptureId);
      assert.equal(env.getMintCalls(), 1);

      const layerRow = await env.db.get(
        'SELECT sculpture_id, layer_role FROM sculpture_layers WHERE sculpture_id = ?',
        [out.request.sculptureId]
      );
      assert.ok(layerRow, 'Fallback sculpture_layers insert must succeed without agent_name column');

      const countRow = await env.db.get(
        'SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0',
        [env.parcelId]
      );
      assert.equal(countRow.cnt, 1);

      // Re-signing same request must fail with 409 APPROVAL_ALREADY_EXECUTED and zero extra mints
      await assert.rejects(
        () =>
          signRequestByMobile(env.db, {
            requestId: reqObj.id,
            user: env.ownerUser,
            decryptEmbeddedPrivateKey: async () => env.wallet.privateKey,
            pinSculptureFn: env.makePinFn(),
            mintSculptureFn: env.makeMintFn(),
            stagedBlobStore: env.stagedBlobStore
          }),
        (err) => err?.statusCode === 409 && err?.extra?.code === 'APPROVAL_ALREADY_EXECUTED'
      );
      assert.equal(env.getMintCalls(), 1);
    } finally {
      env.close();
    }
  });

  test('3. Late post-insert error after INSERT INTO sculptures finalizes request as executed (never reverts to pending)', async () => {
    const env = createTestEnv({ failAnchorAfterInsert: true });
    try {
      const signB64 = buildMinimalGlbBase64({ tag: 'post-insert-err' });
      const reqObj = await enqueueSignatureRequest(env.db, {
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        payload: {
          title: 'Free Candy Sign',
          description: 'Post-insert recovery test',
          modelFormat: 'glb',
          modelBase64: signB64
        },
        stagedBlobStore: env.stagedBlobStore
      });

      const out = await signRequestByMobile(env.db, {
        requestId: reqObj.id,
        user: env.ownerUser,
        decryptEmbeddedPrivateKey: async () => env.wallet.privateKey,
        pinSculptureFn: env.makePinFn(),
        mintSculptureFn: env.makeMintFn(),
        stagedBlobStore: env.stagedBlobStore
      });

      assert.equal(out.ok, true);
      assert.equal(out.recoveredAfterPostInsertError, true);
      assert.equal(out.request.status, 'executed');
      assert.ok(out.request.sculptureId);
      assert.equal(env.getMintCalls(), 1);
      assert.equal(env.stagedBlobStore.map.size, 0, 'Staged blob must be cleaned up on recovery');

      const dbReq = await env.db.get(
        'SELECT status, sculpture_id FROM land_signature_requests WHERE id = ?',
        [reqObj.id]
      );
      assert.equal(dbReq.status, 'executed');
      assert.equal(dbReq.sculpture_id, out.request.sculptureId);
    } finally {
      env.close();
    }
  });

  test('4. Atomic pending->executing lock prevents concurrent double-mint, releases on pre-mint error, and reclaims stale locks', async () => {
    const env = createTestEnv();
    try {
      const signB64 = buildMinimalGlbBase64({ tag: 'concurrent-lock' });
      const reqObj = await enqueueSignatureRequest(env.db, {
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        payload: {
          title: 'Free Candy Sign',
          description: 'Concurrency test',
          modelFormat: 'glb',
          modelBase64: signB64
        },
        stagedBlobStore: env.stagedBlobStore
      });

      const reqRow = await env.db.get('SELECT * FROM land_signature_requests WHERE id = ?', [
        reqObj.id
      ]);

      // Pre-mint failure must release lock back to pending so retry works cleanly
      await assert.rejects(
        () =>
          executeValidatedSignatureRow(env.db, {
            reqRow,
            ownerUser: env.ownerUser,
            signedBy: 'mobile-wallet',
            signerAddress: env.wallet.address,
            pinSculptureFn: env.makePinFn({ failOnce: true }),
            mintSculptureFn: env.makeMintFn(),
            stagedBlobStore: env.stagedBlobStore
          }),
        /Pinata 503/
      );
      const afterFail = await env.db.get(
        'SELECT status, sculpture_id FROM land_signature_requests WHERE id = ?',
        [reqObj.id]
      );
      assert.equal(afterFail.status, 'pending');
      assert.equal(afterFail.sculpture_id, '');
      assert.equal(env.getMintCalls(), 0);

      // Fire 2 concurrent executions on the SAME pending request — strictly 1 mint allowed
      const pinSlow = env.makePinFn({ delayMs: 40 });
      const mintSlow = env.makeMintFn({ delayMs: 40 });
      const [r1, r2] = await Promise.allSettled([
        executeValidatedSignatureRow(env.db, {
          reqRow: { ...reqRow, status: 'pending' },
          ownerUser: env.ownerUser,
          signedBy: 'mobile-wallet',
          signerAddress: env.wallet.address,
          pinSculptureFn: pinSlow,
          mintSculptureFn: mintSlow,
          stagedBlobStore: env.stagedBlobStore
        }),
        executeValidatedSignatureRow(env.db, {
          reqRow: { ...reqRow, status: 'pending' },
          ownerUser: env.ownerUser,
          signedBy: 'mobile-wallet',
          signerAddress: env.wallet.address,
          pinSculptureFn: pinSlow,
          mintSculptureFn: mintSlow,
          stagedBlobStore: env.stagedBlobStore
        })
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
      const rejected = [r1, r2].filter((r) => r.status === 'rejected');
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason?.statusCode, 409);
      assert.equal(rejected[0].reason?.extra?.code, 'APPROVAL_IN_PROGRESS');
      assert.equal(env.getMintCalls(), 1);

      // Stale `executing` lock (>90s with empty sculpture_id) is reclaimable; maintenance does NOT wipe active `executing` rows
      const req2 = await enqueueSignatureRequest(env.db, {
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        payload: {
          title: 'Fresh Lantern',
          description: 'Stale lock recovery test',
          modelFormat: 'glb',
          modelBase64: buildMinimalGlbBase64({ width: 0.5, height: 0.9, depth: 0.5, tag: 'lantern' })
        },
        stagedBlobStore: env.stagedBlobStore
      });
      await env.db.run(
        "UPDATE land_signature_requests SET status = 'executing', updated_at = ? WHERE id = ?",
        [new Date().toISOString(), req2.id]
      );
      await compactSignatureRequestsMaintenance(env.db, { stagedBlobStore: env.stagedBlobStore });
      assert.equal(
        env.stagedBlobStore.map.has(`sigblob:${req2.id}`),
        true,
        'Maintenance must NOT delete staged blobs for active executing requests'
      );

      // Backdate lock beyond stale threshold -> reclaim succeeds
      const staleIso = new Date(Date.now() - SIGNATURE_EXECUTION_STALE_MS - 5000).toISOString();
      await env.db.run(
        "UPDATE land_signature_requests SET status = 'executing', updated_at = ? WHERE id = ?",
        [staleIso, req2.id]
      );
      const reclaimed = await signRequestByMobile(env.db, {
        requestId: req2.id,
        user: env.ownerUser,
        decryptEmbeddedPrivateKey: async () => env.wallet.privateKey,
        pinSculptureFn: env.makePinFn(),
        mintSculptureFn: env.makeMintFn(),
        stagedBlobStore: env.stagedBlobStore
      });
      assert.equal(reclaimed.ok, true);
      assert.equal(reclaimed.request.status, 'executed');
      assert.equal(env.getMintCalls(), 2);
    } finally {
      env.close();
    }
  });

  test('5. Repeated enqueueSignatureRequest retries for identical GLB (even staged in KV) deduplicate onto 1 pending card', async () => {
    const env = createTestEnv();
    try {
      const signB64 = buildMinimalGlbBase64({ tag: 'free-candy-dedupe' });
      const first = await enqueueSignatureRequest(env.db, {
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        agentName: 'SPRAY.LAND Land3000',
        payload: {
          title: 'Free Candy Sign',
          description: 'First attempt',
          modelFormat: 'glb',
          modelBase64: signB64
        },
        stagedBlobStore: env.stagedBlobStore
      });
      assert.equal(first.deduplicated, undefined);

      // Retry 5 more times (even with slightly tweaked description) -> all collapse onto `first.id`
      for (let i = 0; i < 5; i += 1) {
        const retry = await enqueueSignatureRequest(env.db, {
          ownerUser: env.ownerUser,
          ownerAddress: env.wallet.address,
          action: 'create_sculpture',
          parcelId: env.parcelId,
          agentName: 'SPRAY.LAND Land3000',
          payload: {
            title: 'Free Candy Sign',
            description: `Retry attempt ${i + 2}`,
            modelFormat: 'glb',
            modelBase64: signB64
          },
          stagedBlobStore: env.stagedBlobStore
        });
        assert.equal(retry.id, first.id);
        assert.equal(retry.deduplicated, true);
      }

      const pendingCount = await env.db.get(
        "SELECT COUNT(*) AS cnt FROM land_signature_requests WHERE parcel_id = ? AND status = 'pending'",
        [env.parcelId]
      );
      assert.equal(pendingCount.cnt, 1, 'Must never pile up 6 duplicate pending approval requests');
    } finally {
      env.close();
    }
  });

  test('6. Duplicate 3D model, renamed R2-offloaded CID copy, auto-pocket stacking, voxel duplicates, txHash replay, and stale sibling approvals are all blocked', async () => {
    const env = createTestEnv();
    try {
      const signB64 = buildMinimalGlbBase64({ tag: 'free-candy-r2' });
      const pinR2 = env.makePinFn({ modelCachedInR2: true });
      const mintFn = env.makeMintFn();

      // Place initial "Free Candy Sign" (cached in R2 so inline_b64 is empty in DB)
      const first = await applyCreateSculptureOnLand(env.db, {
        parcelCtx: env.parcelCtx,
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        payload: {
          title: 'Free Candy Sign',
          description: 'Original placement',
          modelFormat: 'glb',
          modelBase64: signB64
        },
        pinSculptureFn: pinR2,
        mintSculptureFn: mintFn
      });
      assert.equal(env.getMintCalls(), 1);
      const firstId = first.sculpture.id;
      const firstTxHash = first.mint.txHash;

      // 6A. Same title + same GLB bytes without explicit coords -> blocked PRE-PIN (auto-pocket NEVER stacks!)
      const pinsBefore = env.getPinCalls();
      await assert.rejects(
        () =>
          applyCreateSculptureOnLand(env.db, {
            parcelCtx: env.parcelCtx,
            ownerUser: env.ownerUser,
            ownerAddress: env.wallet.address,
            payload: {
              title: 'free   candy sign',
              description: 'Retry attempting to auto-pocket beside original',
              modelFormat: 'glb',
              modelBase64: signB64
            },
            pinSculptureFn: pinR2,
            mintSculptureFn: mintFn
          }),
        (err) =>
          err?.statusCode === 409 &&
          err?.extra?.code === 'DUPLICATE_SCULPTURE_ON_LAND' &&
          err?.extra?.existingSculptureId === firstId &&
          err?.extra?.canAutoFit === false
      );
      assert.equal(env.getPinCalls(), pinsBefore, 'Same title+size duplicate must fail pre-pin');
      assert.equal(env.getMintCalls(), 1);

      // 6B. Renamed title + same R2-offloaded GLB bytes -> blocked POST-PIN by ipfs_model_cid BEFORE minting!
      await assert.rejects(
        () =>
          applyCreateSculptureOnLand(env.db, {
            parcelCtx: env.parcelCtx,
            ownerUser: env.ownerUser,
            ownerAddress: env.wallet.address,
            payload: {
              title: 'Totally Different Name',
              description: 'Same GLB bytes with renamed title',
              modelFormat: 'glb',
              modelBase64: signB64
            },
            pinSculptureFn: pinR2,
            mintSculptureFn: mintFn
          }),
        (err) =>
          err?.statusCode === 409 &&
          err?.extra?.code === 'DUPLICATE_SCULPTURE_ON_LAND' &&
          err?.extra?.matchReason === 'ipfs_model_cid' &&
          err?.extra?.existingSculptureId === firstId
      );
      assert.equal(env.getMintCalls(), 1, 'Post-pin CID guard MUST stop before mintSculptureFn');

      // 6C. `allowDuplicate: true` WITHOUT explicit coordinates is STILL rejected (blocks lazy retry stacking)
      await assert.rejects(
        () =>
          applyCreateSculptureOnLand(env.db, {
            parcelCtx: env.parcelCtx,
            ownerUser: env.ownerUser,
            ownerAddress: env.wallet.address,
            payload: {
              title: 'Free Candy Sign',
              description: 'No coordinates provided',
              modelFormat: 'glb',
              modelBase64: signB64,
              allowDuplicate: true
            },
            pinSculptureFn: pinR2,
            mintSculptureFn: mintFn
          }),
        (err) => err?.statusCode === 409 && err?.extra?.code === 'DUPLICATE_SCULPTURE_ON_LAND'
      );
      assert.equal(env.getMintCalls(), 1);

      // 6D. Pre-existing stale pending signature request gets auto-superseded when approved
      const staleReq = await enqueueSignatureRequest(env.db, {
        customRequestId: 'sigreq_legacy_stale_dup',
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        payload: {
          title: 'Free Candy Sign',
          description: 'Stale legacy pending card',
          modelFormat: 'glb',
          modelBase64: signB64
        },
        stagedBlobStore: env.stagedBlobStore
      });
      await assert.rejects(
        () =>
          signRequestByMobile(env.db, {
            requestId: staleReq.id,
            user: env.ownerUser,
            decryptEmbeddedPrivateKey: async () => env.wallet.privateKey,
            pinSculptureFn: pinR2,
            mintSculptureFn: mintFn,
            stagedBlobStore: env.stagedBlobStore
          }),
        (err) =>
          err?.statusCode === 409 &&
          err?.extra?.code === 'DUPLICATE_SCULPTURE_ON_LAND' &&
          err?.extra?.requestSuperseded === true
      );
      const staleAfter = await env.db.get(
        'SELECT status, sculpture_id FROM land_signature_requests WHERE id = ?',
        [staleReq.id]
      );
      assert.equal(staleAfter.status, 'superseded');
      assert.equal(staleAfter.sculpture_id, firstId);
      assert.equal(env.stagedBlobStore.map.has(`sigblob:${staleReq.id}`), false);

      // 6E. Direct mobile publish validator rejects duplicate copy even when autoFit: true
      const rawBytes = new Uint8Array(Buffer.from(signB64, 'base64'));
      const mobileFitRes = await validateOrAutoFitMobilePublishOnLand(env.db, {
        parcelId: env.parcelId,
        geohash: env.geohash,
        bounds: env.bounds,
        landName: 'Candy Plaza',
        title: 'Free Candy Sign',
        lat: env.bounds.center[0],
        lng: env.bounds.center[1],
        customModel: {
          format: 'glb',
          bytes: rawBytes,
          byteLength: rawBytes.length,
          stats: { bbox: { width: 0.8, height: 1.2, depth: 0.12 } }
        },
        autoFit: true
      });
      assert.equal(mobileFitRes.ok, false);
      assert.equal(mobileFitRes.status, 409);
      assert.equal(mobileFitRes.code, 'DUPLICATE_SCULPTURE_ON_LAND');
      assert.equal(mobileFitRes.canAutoFit, false);

      // 6F. Duplicate non-empty txHash is rejected even with a brand-new model & allowDuplicate: true
      const otherB64 = buildMinimalGlbBase64({ width: 1.1, height: 1.5, depth: 0.4, tag: 'other' });
      const dupTx = await findDuplicateSculptureOnLand(env.db, {
        parcelId: env.parcelId,
        title: 'Brand New Statue',
        txHash: firstTxHash,
        allowDuplicate: true,
        hasExplicitPosition: true
      });
      assert.equal(dupTx?.isTxHash, true);
      assert.equal(dupTx?.existingSculptureId, firstId);

      // 6G. Different model succeeds AND executing it supersedes identical pre-existing sibling pending requests
      const sibA = await enqueueSignatureRequest(env.db, {
        customRequestId: 'sigreq_sib_a',
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        payload: {
          title: 'Neon Fountain',
          description: 'Distinct 3D model',
          modelFormat: 'glb',
          modelBase64: otherB64
        },
        stagedBlobStore: env.stagedBlobStore
      });
      const sibB = await enqueueSignatureRequest(env.db, {
        customRequestId: 'sigreq_sib_b',
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        action: 'create_sculpture',
        parcelId: env.parcelId,
        payload: {
          title: 'Neon Fountain',
          description: 'Distinct 3D model sibling',
          modelFormat: 'glb',
          modelBase64: otherB64
        },
        stagedBlobStore: env.stagedBlobStore
      });
      const execA = await signRequestByMobile(env.db, {
        requestId: sibA.id,
        user: env.ownerUser,
        decryptEmbeddedPrivateKey: async () => env.wallet.privateKey,
        pinSculptureFn: pinR2,
        mintSculptureFn: mintFn,
        stagedBlobStore: env.stagedBlobStore
      });
      assert.equal(execA.ok, true);
      assert.equal(env.getMintCalls(), 2);
      const sibBAfter = await env.db.get(
        'SELECT status, sculpture_id FROM land_signature_requests WHERE id = ?',
        [sibB.id]
      );
      assert.equal(sibBAfter.status, 'superseded');
      assert.equal(sibBAfter.sculpture_id, execA.request.sculptureId);

      // 6H. Voxel duplicate with same title is blocked; explicit allowDuplicate + distinct coords succeeds
      const voxels = [
        { x: 0, y: 0.1, z: 0, color: '#00f5d4' },
        { x: 0.2, y: 0.1, z: 0, color: '#ff006e' },
        { x: 0.4, y: 0.1, z: 0, color: '#ffd166' }
      ];
      await applyCreateSculptureOnLand(env.db, {
        parcelCtx: env.parcelCtx,
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        payload: {
          title: 'Pixel Bench',
          description: 'Voxel bench',
          voxels,
          anchorOffset: { dx: 4, dy: 0, dz: 4, yaw: 0 }
        },
        pinSculptureFn: pinR2,
        mintSculptureFn: mintFn
      });
      assert.equal(env.getMintCalls(), 3);

      await assert.rejects(
        () =>
          applyCreateSculptureOnLand(env.db, {
            parcelCtx: env.parcelCtx,
            ownerUser: env.ownerUser,
            ownerAddress: env.wallet.address,
            payload: {
              title: 'pixel bench',
              description: 'Duplicate voxel bench',
              voxels: [...voxels].reverse(),
              anchorOffset: { dx: -4, dy: 0, dz: 4, yaw: 0 }
            },
            pinSculptureFn: pinR2,
            mintSculptureFn: mintFn
          }),
        (err) => err?.statusCode === 409 && err?.extra?.code === 'DUPLICATE_SCULPTURE_ON_LAND'
      );
      assert.equal(env.getMintCalls(), 3);

      const intentionalCopy = await applyCreateSculptureOnLand(env.db, {
        parcelCtx: env.parcelCtx,
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        payload: {
          title: 'Pixel Bench',
          description: 'Intentional second bench at explicit coordinates',
          voxels,
          anchorOffset: { dx: -4, dy: 0, dz: -4, yaw: 0 },
          allowDuplicate: true
        },
        pinSculptureFn: pinR2,
        mintSculptureFn: mintFn
      });
      assert.ok(intentionalCopy.sculpture.id);
      assert.equal(env.getMintCalls(), 4);

      // 6I. Once original "Free Candy Sign" is hidden/removed, placing it again succeeds cleanly
      await env.db.run('UPDATE sculptures SET hidden = 1 WHERE id = ?', [firstId]);
      const replaced = await applyCreateSculptureOnLand(env.db, {
        parcelCtx: env.parcelCtx,
        ownerUser: env.ownerUser,
        ownerAddress: env.wallet.address,
        payload: {
          title: 'Free Candy Sign',
          description: 'Re-placed after removing original',
          modelFormat: 'glb',
          modelBase64: signB64,
          anchorOffset: { dx: 0, dy: 0, dz: 6, yaw: 0 }
        },
        pinSculptureFn: pinR2,
        mintSculptureFn: mintFn
      });
      assert.ok(replaced.sculpture.id);
      assert.notEqual(replaced.sculpture.id, firstId);
      assert.equal(env.getMintCalls(), 5);
    } finally {
      env.close();
    }
  });

  test('7. NotificationCenter suppresses Retry Approval and clears superseded cards on terminal duplicate conflicts', () => {
    const src = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'NotificationCenter.jsx'),
      'utf8'
    );
    assert.ok(src.includes("errCode === 'DUPLICATE_SCULPTURE_ON_LAND'"));
    assert.ok(src.includes("errCode === 'APPROVAL_ALREADY_EXECUTED'"));
    assert.ok(src.includes("errCode === 'DUPLICATE_TX_HASH'"));
    assert.ok(src.includes("itemApprovalErr.code !== 'DUPLICATE_SCULPTURE_ON_LAND'"));
    assert.ok(src.includes("type: 'superseded'"));
  });
});
