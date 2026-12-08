import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import {
  compactSignatureRequestsMaintenance,
  enqueueSignatureRequest,
  handlePairedLandMutationViaMcp,
  listPendingSignaturesForUser,
  rejectSignatureRequest,
  signRequestByMobile
} from '../shared/mcp/signatureService.mjs';
import {
  applyEraseLand,
  directOwnerDeleteSculpture
} from '../shared/mcp/landMutations.mjs';
import {
  notifyPendingLandApproval,
  reconcileStaleUnreadNotifications
} from '../shared/notificationService.mjs';
import {
  formatStaleSignatureClearedMessage,
  isStaleResolvedSignatureError
} from '../client/src/utils/pendingRequestSync.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = fs.readFileSync(path.resolve(__dirname, '../worker/schema.sql'), 'utf8');

function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  return {
    raw: sqlite,
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => {
      const res = sqlite.prepare(sql).run(...params);
      return { changes: Number(res.changes || 0), meta: { changes: Number(res.changes || 0) } };
    }
  };
}

function seedLandAndSculpture(db, {
  ownerSub = 'google:owner-1',
  ownerAddress,
  parcelId = 'GLAND-GCPVHCP5',
  sculptureId = 'fa27b57b-c134-44a6-be00-b71b2d380091',
  title = 'Shiny Bitcoin',
  hidden = 0
}) {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO users (id, email, name, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, '', ?, ?)`
    )
    .run(ownerSub, 'owner@example.com', 'Owner', ownerAddress, now, now);
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO land_parcels (
        parcel_id, geohash, center_lat, center_lng,
        first_claimant_sub, first_claimant_address, latest_claimant_address,
        sculpture_count, updated_at
      ) VALUES (?, 'gcpvhcp5', 51.5, -0.1, ?, ?, ?, 1, ?)`
    )
    .run(parcelId, ownerSub, ownerAddress, ownerAddress, now);
  db.raw
    .prepare(
      `INSERT OR IGNORE INTO sculptures (
        id, title, description, creator_sub, creator_name, creator_email, recipient_address,
        lat, lng, altitude, accuracy, heading, parcel_id, geohash,
        voxels_json, voxel_count, pol_score, pol_json, proof_hash,
        preview_data_url, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
        chain_id, chain_name, contract_address, token_id, tx_hash,
        simulated_chain, royalty_bps, royalty_receiver, terms_accepted_version, hidden, created_at
      ) VALUES (?, ?, 'desc', ?, 'Owner', 'owner@example.com', ?,
        51.5, -0.1, 0, 5, 0, ?, 'gcpvhcp5',
        '[]', 1, 95, '{}', '0x11',
        '', 'cid1', 'cid2', 'cid3', 'https://ipfs.example/1',
        46630, 'Robinhood', '0x0000000000000000000000000000000000000002', '1', '0x22',
        1, 500, ?, 'v1', ?, ?)`
    )
    .run(sculptureId, title, ownerSub, ownerAddress, parcelId, ownerAddress, hidden, now);
}

describe('Stuck delete_sculpture & erase_land signature-request deadlock fixes', () => {
  test('enqueueSignatureRequest & handlePairedLandMutationViaMcp deduplicate active pending delete_sculpture and erase_land requests', async () => {
    const db = createTestDb();
    const wallet = ethers.Wallet.createRandom();
    const ownerUser = { id: 'google:owner-1', wallet_address: wallet.address };
    seedLandAndSculpture(db, { ownerSub: ownerUser.id, ownerAddress: wallet.address });

    const pairing = { code: 'GLP-TEST-9999', agentName: 'cleanup-bot' };
    const first = await handlePairedLandMutationViaMcp(db, {
      pairing,
      ownerUser,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: 'fa27b57b-c134-44a6-be00-b71b2d380091',
      payload: { sculptureId: 'fa27b57b-c134-44a6-be00-b71b2d380091', title: 'Shiny Bitcoin' }
    });
    const second = await handlePairedLandMutationViaMcp(db, {
      pairing,
      ownerUser,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: 'fa27b57b-c134-44a6-be00-b71b2d380091',
      payload: { sculptureId: 'fa27b57b-c134-44a6-be00-b71b2d380091', title: 'Shiny Bitcoin' }
    });

    assert.equal(first.request.id, second.request.id);
    assert.equal(second.deduplicated, true);
    assert.equal(first.request.summaryTitle, 'Delete "Shiny Bitcoin"');

    const rowCnt = await db.get(
      `SELECT COUNT(*) AS cnt FROM land_signature_requests WHERE action = 'delete_sculpture' AND status = 'pending'`
    );
    assert.equal(rowCnt.cnt, 1);

    const notifCnt = await db.get(
      `SELECT COUNT(*) AS cnt FROM user_notifications WHERE user_sub = ? AND action_type = 'open_land_approval'`,
      [ownerUser.id]
    );
    assert.equal(notifCnt.cnt, 1, 'duplicate retry must not spam extra bell notifications');

    // Also deduplicates erase_land per parcel
    const erase1 = await enqueueSignatureRequest(db, {
      pairingCode: pairing.code,
      ownerUser,
      ownerAddress: wallet.address,
      action: 'erase_land',
      parcelId: 'GLAND-GCPVHCP5',
      payload: { reason: 'cleanup' }
    });
    const erase2 = await enqueueSignatureRequest(db, {
      pairingCode: pairing.code,
      ownerUser,
      ownerAddress: wallet.address,
      action: 'erase_land',
      parcelId: 'GLAND-GCPVHCP5',
      payload: { reason: 'cleanup retry' }
    });
    assert.equal(erase1.id, erase2.id);
    assert.equal(erase2.deduplicated, true);
  });

  test('approving one delete_sculpture auto-supersedes sibling pending requests and marks their notifications read', async () => {
    const db = createTestDb();
    const wallet = ethers.Wallet.createRandom();
    const ownerUser = { id: 'google:owner-1', wallet_address: wallet.address };
    const scId = 'fa27b57b-c134-44a6-be00-b71b2d380091';
    seedLandAndSculpture(db, { ownerSub: ownerUser.id, ownerAddress: wallet.address, sculptureId: scId });

    // Seed two duplicate legacy pending delete_sculpture rows via customRequestId
    const req1 = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_del_1',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: scId,
      payload: { sculptureId: scId, title: 'Shiny Bitcoin' }
    });
    const req2 = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_del_2',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: scId,
      payload: { sculptureId: scId, title: 'Shiny Bitcoin' }
    });
    await notifyPendingLandApproval(db, { userSub: ownerUser.id, request: req1 });
    await notifyPendingLandApproval(db, { userSub: ownerUser.id, request: req2 });

    const signRes = await signRequestByMobile(db, {
      requestId: req1.id,
      user: ownerUser,
      decryptEmbeddedPrivateKey: async () => wallet.privateKey
    });
    assert.equal(signRes.ok, true);
    assert.equal(signRes.result.deleted, true);
    assert.deepEqual(signRes.supersededRequestIds, [req2.id]);

    const row2 = await db.get('SELECT status FROM land_signature_requests WHERE id = ?', [req2.id]);
    assert.equal(row2.status, 'superseded');

    const notif2 = await db.get(
      `SELECT read_at FROM user_notifications WHERE dedupe_key = ?`,
      [`sigreq:${req2.id}`]
    );
    assert.ok(notif2?.read_at, 'superseded sibling notification must be marked read');

    // directOwnerDeleteSculpture is also idempotent on already-hidden sculptures (no 404!)
    const directRes = await directOwnerDeleteSculpture(db, { sculptureId: scId, user: ownerUser });
    assert.equal(directRes.deleted, true);
    assert.equal(directRes.alreadyDeleted, true);
  });

  test('approving a legacy pending delete_sculpture for an already-hidden or purged sculpture succeeds idempotently (no 404)', async () => {
    const db = createTestDb();
    const wallet = ethers.Wallet.createRandom();
    const ownerUser = { id: 'google:owner-1', wallet_address: wallet.address };
    const hiddenId = 'fa27b57b-c134-44a6-be00-b71b2d380091';
    seedLandAndSculpture(db, {
      ownerSub: ownerUser.id,
      ownerAddress: wallet.address,
      sculptureId: hiddenId,
      hidden: 1
    });

    const reqHidden = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_already_hidden',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: hiddenId,
      payload: { sculptureId: hiddenId }
    });
    const outHidden = await signRequestByMobile(db, {
      requestId: reqHidden.id,
      user: ownerUser,
      decryptEmbeddedPrivateKey: async () => wallet.privateKey
    });
    assert.equal(outHidden.ok, true);
    assert.equal(outHidden.result.alreadyDeleted, true);

    const reqPurged = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_purged',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: '00000000-0000-0000-0000-000000000099',
      payload: { sculptureId: '00000000-0000-0000-0000-000000000099' }
    });
    const outPurged = await signRequestByMobile(db, {
      requestId: reqPurged.id,
      user: ownerUser,
      decryptEmbeddedPrivateKey: async () => wallet.privateKey
    });
    assert.equal(outPurged.ok, true);
    assert.equal(outPurged.result.alreadyDeleted, true);
  });

  test('applyEraseLand supersedes pending delete_sculpture & duplicate erase_land requests', async () => {
    const db = createTestDb();
    const wallet = ethers.Wallet.createRandom();
    const ownerUser = { id: 'google:owner-1', wallet_address: wallet.address };
    const scId = 'sc-on-erased-land';
    seedLandAndSculpture(db, {
      ownerSub: ownerUser.id,
      ownerAddress: wallet.address,
      parcelId: 'GLAND-DR5RU7YQ',
      sculptureId: scId
    });

    const delReq = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_del_before_erase',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-DR5RU7YQ',
      sculptureId: scId,
      payload: { sculptureId: scId }
    });
    const dupErase = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_erase_dup',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'erase_land',
      parcelId: 'GLAND-DR5RU7YQ',
      payload: { reason: 'dup' }
    });

    const eraseOut = await applyEraseLand(db, {
      parcelCtx: { parcelId: 'GLAND-DR5RU7YQ' },
      ownerAddress: wallet.address,
      reason: 'wipe',
      viaAgent: false
    });
    assert.equal(eraseOut.erased, true);
    assert.ok(eraseOut.supersededRequestIds.includes(delReq.id));
    assert.ok(eraseOut.supersededRequestIds.includes(dupErase.id));

    // Also approving a stale erase_land on an already-erased parcel resolves idempotently
    const lateErase = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_late_erase',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'erase_land',
      parcelId: 'GLAND-DR5RU7YQ',
      payload: { reason: 'late' }
    });
    const lateRes = await signRequestByMobile(db, {
      requestId: lateErase.id,
      user: ownerUser,
      decryptEmbeddedPrivateKey: async () => wallet.privateKey
    });
    assert.equal(lateRes.ok, true);
    assert.equal(lateRes.result.alreadyErased, true);
  });

  test('listPendingSignaturesForUser, reconcileStaleUnreadNotifications, and rejectSignatureRequest clear orphaned & expired rows', async () => {
    const db = createTestDb();
    const wallet = ethers.Wallet.createRandom();
    const ownerUser = { id: 'google:owner-1', wallet_address: wallet.address };
    const hiddenId = 'fa27b57b-c134-44a6-be00-b71b2d380091';
    const liveId = '480d0ca1-5e24-41ea-9aa2-96b5cbe28adc';
    seedLandAndSculpture(db, {
      ownerSub: ownerUser.id,
      ownerAddress: wallet.address,
      sculptureId: hiddenId,
      hidden: 1
    });
    seedLandAndSculpture(db, {
      ownerSub: ownerUser.id,
      ownerAddress: wallet.address,
      parcelId: 'GLAND-WTW3SJQ6',
      sculptureId: liveId,
      hidden: 0
    });

    const orphanReq = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_orphan_del',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: hiddenId,
      payload: { sculptureId: hiddenId }
    });
    const liveReq = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_live_del',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-WTW3SJQ6',
      sculptureId: liveId,
      payload: { sculptureId: liveId, title: 'Shiny Bitcoin' }
    });
    const expiredReq = await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_expired_del',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-WTW3SJQ6',
      sculptureId: liveId,
      payload: { sculptureId: liveId }
    });
    await db.run(
      `UPDATE land_signature_requests SET expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?`,
      [expiredReq.id]
    );
    await notifyPendingLandApproval(db, { userSub: ownerUser.id, request: orphanReq });
    await notifyPendingLandApproval(db, { userSub: ownerUser.id, request: expiredReq });

    // reconcileStaleUnreadNotifications marks both orphaned hidden-sculpture & expired notifications read
    const reconciled = await reconcileStaleUnreadNotifications(db, ownerUser.id);
    assert.ok(reconciled >= 2);

    // listPendingSignaturesForUser auto-supersedes orphan, excludes expired, and returns only liveReq
    const listed = await listPendingSignaturesForUser(db, { user: ownerUser });
    assert.equal(listed.requests.length, 1);
    assert.equal(listed.requests[0].id, liveReq.id);
    assert.equal(listed.totalPendingCount, 1);

    const orphanStatus = await db.get('SELECT status FROM land_signature_requests WHERE id = ?', [
      orphanReq.id
    ]);
    assert.equal(orphanStatus.status, 'superseded');

    // Attempting to sign an expired request persists status='expired' and throws 410 with code
    await assert.rejects(
      () =>
        signRequestByMobile(db, {
          requestId: expiredReq.id,
          user: ownerUser,
          decryptEmbeddedPrivateKey: async () => wallet.privateKey
        }),
      (err) => {
        assert.equal(err?.statusCode, 410);
        assert.equal(err?.extra?.code, 'signature_request_expired');
        assert.equal(isStaleResolvedSignatureError(err), true);
        assert.match(formatStaleSignatureClearedMessage(err), /expired/i);
        return true;
      }
    );
    const expRow = await db.get('SELECT status FROM land_signature_requests WHERE id = ?', [
      expiredReq.id
    ]);
    assert.equal(expRow.status, 'expired');

    // Rejecting an already-expired or already-superseded request succeeds idempotently (dismisses cleanly!)
    const rejExp = await rejectSignatureRequest(db, { requestId: expiredReq.id, user: ownerUser });
    assert.equal(rejExp.ok, true);
    assert.equal(rejExp.alreadyResolved, true);

    const rejSup = await rejectSignatureRequest(db, { requestId: orphanReq.id, user: ownerUser });
    assert.equal(rejSup.ok, true);
    assert.equal(rejSup.alreadyResolved, true);

    // compactSignatureRequestsMaintenance also supersedes hidden-sculpture delete_sculpture rows
    await enqueueSignatureRequest(db, {
      customRequestId: 'sigreq_cron_orphan',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'delete_sculpture',
      parcelId: 'GLAND-GCPVHCP5',
      sculptureId: hiddenId,
      payload: { sculptureId: hiddenId }
    });
    await compactSignatureRequestsMaintenance(db);
    const cronOrphan = await db.get(
      'SELECT status FROM land_signature_requests WHERE id = ?',
      ['sigreq_cron_orphan']
    );
    assert.equal(cronOrphan.status, 'superseded');
  });

  test('isStaleResolvedSignatureError recognizes 410, 409 already-resolved, and 404 missing request but NOT transient/other errors', () => {
    assert.equal(isStaleResolvedSignatureError({ status: 410, message: 'Expired' }), true);
    assert.equal(
      isStaleResolvedSignatureError({
        status: 409,
        message: 'Signature request is already executed.'
      }),
      true
    );
    assert.equal(
      isStaleResolvedSignatureError({
        status: 404,
        message: 'Signature request not found.'
      }),
      true
    );
    assert.equal(
      isStaleResolvedSignatureError({ status: 404, message: 'Sculpture not found.' }),
      false
    );
    assert.equal(isStaleResolvedSignatureError({ status: 500, message: 'Server busy' }), false);
    assert.equal(isStaleResolvedSignatureError({ status: 401, message: 'Sign in required' }), false);
  });
});
