import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  findClientDuplicateSculptureOnLand,
  formatModelPlacementError
} from '../client/src/utils/modelPlacementGate.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Pre-Upload Duplicate Model Warning & DB Unique Active tx_hash Index', () => {
  test('1. findClientDuplicateSculptureOnLand detects URL (ignoring #hash), CID, and title+format+byteLength matches while ignoring hidden items', () => {
    const existing = [
      {
        id: 'sc-1',
        title: 'Free Candy Sign',
        hidden: false,
        ipfsModelCid: 'QmV3fPQ9DnqaxdjSvq9ugXYV4Ff34x5XpSvdwUE1o4VWsf',
        customModel: {
          format: 'glb',
          modelUrl: 'https://cdn.example.com/models/free-candy.glb',
          modelCid: 'QmV3fPQ9DnqaxdjSvq9ugXYV4Ff34x5XpSvdwUE1o4VWsf',
          byteLength: 90096
        }
      },
      {
        id: 'sc-hidden',
        title: 'Removed Lantern',
        hidden: true,
        ipfsModelCid: 'QmHiddenLanternCid1234567890123456789012345678',
        customModel: {
          format: 'glb',
          modelUrl: 'https://cdn.example.com/models/removed.glb',
          byteLength: 12000
        }
      }
    ];

    const byUrl = findClientDuplicateSculptureOnLand(existing, {
      modelUrl: 'https://cdn.example.com/models/free-candy.glb#preview',
      landName: 'Candy Plaza'
    });
    assert.equal(byUrl?.matchReason, 'model_url');
    assert.equal(byUrl?.existingSculptureId, 'sc-1');
    assert.match(byUrl?.message || '', /already placed on "Candy Plaza"/i);

    const byCid = findClientDuplicateSculptureOnLand(existing, {
      modelCid: 'QmV3fPQ9DnqaxdjSvq9ugXYV4Ff34x5XpSvdwUE1o4VWsf',
      landName: 'Candy Plaza'
    });
    assert.equal(byCid?.matchReason, 'model_cid');
    assert.equal(byCid?.existingSculptureId, 'sc-1');

    const byTitleSize = findClientDuplicateSculptureOnLand(existing, {
      title: '  free   candy sign ',
      modelFormat: 'GLB',
      byteLength: 90096,
      landName: 'Candy Plaza'
    });
    assert.equal(byTitleSize?.matchReason, 'title_and_model_size');
    assert.equal(byTitleSize?.existingSculptureId, 'sc-1');

    // Different byte length -> not flagged by size match
    assert.equal(
      findClientDuplicateSculptureOnLand(existing, {
        title: 'Free Candy Sign',
        modelFormat: 'glb',
        byteLength: 91234
      }),
      null
    );

    // Hidden sculpture is ignored so user can re-place removed models
    assert.equal(
      findClientDuplicateSculptureOnLand(existing, {
        modelUrl: 'https://cdn.example.com/models/removed.glb'
      }),
      null
    );
  });

  test('2. formatModelPlacementError produces clear plain-English copy for duplicate and in-progress codes', () => {
    const dupMsg = formatModelPlacementError(
      { status: 409, data: { code: 'DUPLICATE_SCULPTURE_ON_LAND', existingTitle: 'Free Candy Sign' } },
      { itemTitle: 'Free Candy Sign', landName: 'Candy Plaza' }
    );
    assert.match(dupMsg, /"Free Candy Sign" is already placed on "Candy Plaza"/);

    const txMsg = formatModelPlacementError(
      { status: 409, data: { code: 'DUPLICATE_TX_HASH' } },
      { itemTitle: 'Free Candy Sign', landName: 'Candy Plaza' }
    );
    assert.match(txMsg, /already placed and confirmed/i);

    const busyMsg = formatModelPlacementError(
      { status: 409, data: { code: 'APPROVAL_IN_PROGRESS' } },
      { itemTitle: 'Free Candy Sign', landName: 'Candy Plaza' }
    );
    assert.match(busyMsg, /already being placed/i);
  });

  test('3. Migration 0024 enforces unique lowercase non-empty tx_hash across visible sculptures while allowing empty and hidden rows', () => {
    const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
    const migSql = fs.readFileSync(
      path.join(ROOT, 'worker', 'migrations', '0024_unique_active_sculpture_tx_hash.sql'),
      'utf8'
    );
    const cdSrc = fs.readFileSync(
      path.join(ROOT, '.github', 'workflows', 'cd-canary.yml'),
      'utf8'
    );
    assert.ok(
      cdSrc.includes('worker/migrations/0024_unique_active_sculpture_tx_hash.sql'),
      'cd-canary.yml must execute 0024_unique_active_sculpture_tx_hash.sql'
    );

    const db = new DatabaseSync(':memory:');
    try {
      db.exec(schemaSql);
      // Idempotent re-apply
      db.exec(migSql);
      db.exec(migSql);

      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO users (id, email, name, username, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES ('u1', 'u1@example.com', 'User One', 'userone', '0x1111111111111111111111111111111111111111', '{}', ?, ?)`
      ).run(now, now);

      const insertSculpture = (id, txHash, hidden = 0) =>
        db
          .prepare(
            `INSERT INTO sculptures (
               id, title, description, creator_sub, creator_name, creator_email, recipient_address,
               lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
               ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
               chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
               royalty_bps, royalty_receiver, hidden, hidden_reason, hidden_by,
               terms_accepted_version, created_at
             ) VALUES (?, 'Item', 'Desc item test', 'u1', 'userone', 'u1@example.com', '0x1111111111111111111111111111111111111111',
               37.7, -122.4, 'GLAND-TEST', '9q8yyk8y', '[]', 0, 95, '{}', ?,
               'QmMeta', 'QmModel', 'QmImg', 'https://ipfs.example/ipfs/QmModel',
               46630, 'Testnet', '0x2222', '1', ?, 0, 500, '0x1111', ?, '', '', 'v1', ?)`
          )
          .run(id, `proof-${id}`, txHash, hidden, now);

      const sharedTx = '0xAbCdEf1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
      insertSculpture('sc-a', sharedTx, 0);

      // Duplicate visible tx_hash (different hex casing) MUST fail SQLite UNIQUE constraint
      assert.throws(() => insertSculpture('sc-b', sharedTx.toLowerCase(), 0), /UNIQUE constraint/i);

      // Hidden row with same tx_hash is allowed (soft-delete archive compatibility)
      insertSculpture('sc-hidden', sharedTx.toLowerCase(), 1);

      // Multiple empty tx_hash rows are allowed
      insertSculpture('sc-empty-1', '', 0);
      insertSculpture('sc-empty-2', '', 0);
    } finally {
      db.close();
    }
  });

  test('4. AddLandItemModal & Catalog3DSearchBox wire instant pre-upload duplicate banners and disabled CTAs', () => {
    const addSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'AddLandItemModal.jsx'),
      'utf8'
    );
    const catSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'Catalog3DSearchBox.jsx'),
      'utf8'
    );
    assert.ok(addSrc.includes('findClientDuplicateSculptureOnLand'));
    assert.ok(addSrc.includes('data-testid="model-duplicate-warning"'));
    assert.ok(addSrc.includes('getItemDuplicateWarning='));
    assert.ok(catSrc.includes('data-testid="catalog-duplicate-warning"'));
    assert.ok(catSrc.includes('Already on Land'));
  });
});
