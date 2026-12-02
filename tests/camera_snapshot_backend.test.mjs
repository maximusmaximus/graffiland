import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import { compileAllContracts } from '../contracts/compile.mjs';
import {
  buildSnapshotNftMetadata,
  buildSnapshotTermsMessage,
  createCameraSnapshot,
  declinePendingSnapshots,
  deleteUserSnapshot,
  getSnapshotById,
  getSnapshotEligibilityStatus,
  listUserSnapshots,
  optInAndSignSnapshotTerms,
  recordSnapshotArtCreated,
  recordSnapshotLandVisit,
  reorderUserSnapshots
} from '../shared/cameraSnapshotService.mjs';
import { CAMERA_SNAPSHOT_POLICY, TRANSACTION_FEES } from '../shared/constants.mjs';
import { listUserNotifications } from '../shared/notificationService.mjs';
import { getPublicProfile } from '../shared/profileService.mjs';
import { offloadDataUrlToR2, serveR2MediaResponse } from '../worker/src/mediaStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function createSqliteAdapter() {
  const raw = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
  const migSql = fs.readFileSync(
    path.join(ROOT, 'worker', 'migrations', '0016_camera_snapshots.sql'),
    'utf8'
  );
  raw.exec(schemaSql);
  raw.exec(migSql);
  // Apply migration a second time to verify strict idempotency
  raw.exec(migSql);

  const adapter = {
    raw,
    async get(sql, params = []) {
      return raw.prepare(sql).get(...params) || null;
    },
    async all(sql, params = []) {
      return raw.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const info = raw.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0) };
    }
  };
  return adapter;
}

function seedUser(db, { id, username, walletAddress, profilePublic = 1 }) {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT INTO users (
        id, email, name, username, bio, profile_public, user_number,
        wallet_address, encrypted_wallet_json, is_admin, created_at, last_login_at
      ) VALUES (?, ?, ?, ?, '', ?, ?, ?, '{}', 0, ?, ?)`
    )
    .run(
      id,
      `${username}@example.test`,
      username,
      username,
      profilePublic,
      Math.floor(Math.random() * 90000) + 100,
      walletAddress,
      now,
      now
    );
}

describe('Camera Snapshot NFT Collection, Eligibility Gate, Opt-In Flow & Auto-Mint Cap', () => {
  test('GraffilandSnapshotNFT compiles as a separate ERC-721 collection with identical 5%/3%/2% royalties & 10-mint cap', () => {
    const artifacts = compileAllContracts();
    const snap = artifacts.GraffilandSnapshotNFT;
    assert.ok(snap?.bytecode?.startsWith('0x60'), 'GraffilandSnapshotNFT bytecode missing');
    const abiNames = new Set(snap.abi.map((x) => x.name).filter(Boolean));
    for (const member of [
      'RESALE_FEE_BPS',
      'AGENT_STEWARD_FEE_BPS',
      'HUMAN_CONTRIBUTOR_FEE_BPS',
      'TOTAL_TX_FEE_BPS',
      'maxAutoMintsPerAccount',
      'autoMintCount',
      'remainingAutoMints',
      'mintSnapshot',
      'setRoyaltyRouter',
      'contractURI',
      'SnapshotMinted'
    ]) {
      assert.ok(abiNames.has(member), `GraffilandSnapshotNFT missing ABI member ${member}`);
    }
    assert.equal(CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount, 10);
    assert.equal(CAMERA_SNAPSHOT_POLICY.collectionName, 'SPRAY.LAND Camera Snapshots');
    assert.equal(CAMERA_SNAPSHOT_POLICY.collectionSymbol, 'SSNAP');
    assert.equal(TRANSACTION_FEES.totalBps, 1000);
  });

  test('Eligibility strictly stays hidden/blocked until user has BOTH visited a land AND made art on a land', async () => {
    const db = createSqliteAdapter();
    try {
      const wallet = ethers.Wallet.createRandom();
      const user = { id: 'u-elig-1', username: 'street_artist', walletAddress: wallet.address };
      seedUser(db, { id: user.id, username: user.username, walletAddress: wallet.address });

      // 1. Fresh user: neither visited nor created art -> ineligible
      const s0 = await getSnapshotEligibilityStatus(db, user);
      assert.equal(s0.eligible, false);
      assert.equal(s0.hasVisitedLand, false);
      assert.equal(s0.hasMadeArtOnLand, false);
      await assert.rejects(
        () => createCameraSnapshot(db, { user, imageDataUrl: TINY_PNG_DATA_URL, landName: 'Plaza' }),
        (err) => err?.statusCode === 403 && err?.extra?.code === 'SNAPSHOT_NOT_ELIGIBLE'
      );

      // 2. Visited land only (no art yet) -> still ineligible
      await recordSnapshotLandVisit(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });
      const s1 = await getSnapshotEligibilityStatus(db, user);
      assert.equal(s1.hasVisitedLand, true);
      assert.equal(s1.hasMadeArtOnLand, false);
      assert.equal(s1.eligible, false);

      // 3. Made art on land ONLY (separate user without visit) -> still ineligible
      const wallet2 = ethers.Wallet.createRandom();
      const user2 = { id: 'u-elig-2', username: 'art_only', walletAddress: wallet2.address };
      seedUser(db, { id: user2.id, username: user2.username, walletAddress: wallet2.address });
      await recordSnapshotArtCreated(db, { userSub: user2.id, parcelId: 'GLAND-9Q8YYK8Q' });
      const s2 = await getSnapshotEligibilityStatus(db, user2);
      assert.equal(s2.hasVisitedLand, false);
      assert.equal(s2.hasMadeArtOnLand, true);
      assert.equal(s2.eligible, false);

      // 4. First user now creates art on land -> eligible unlocks!
      await recordSnapshotArtCreated(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });
      const s3 = await getSnapshotEligibilityStatus(db, user);
      assert.equal(s3.hasVisitedLand, true);
      assert.equal(s3.hasMadeArtOnLand, true);
      assert.equal(s3.eligible, true);
      assert.equal(s3.optedIn, false);
      assert.equal(s3.maxAutoMints, 10);
      assert.equal(s3.remainingAutoMints, 10);
    } finally {
      db.raw.close();
    }
  });

  test('First snapshot triggers public-ledger opt-in notification; signing terms auto-mints NFT & emits Ready notification', async () => {
    const db = createSqliteAdapter();
    try {
      const wallet = ethers.Wallet.createRandom();
      const user = { id: 'u-optin-1', username: 'neon_painter', walletAddress: wallet.address };
      seedUser(db, { id: user.id, username: user.username, walletAddress: wallet.address });
      await recordSnapshotLandVisit(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });
      await recordSnapshotArtCreated(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });

      // First capture before opting in
      const cap1 = await createCameraSnapshot(db, {
        user,
        imageDataUrl: TINY_PNG_DATA_URL,
        parcelId: 'GLAND-9Q8YYK8Q',
        landName: 'Mission Mural Wall',
        sculptureId: 'sc-dragon-1',
        modelName: 'Neon Dragon',
        targetType: 'model',
        lat: 37.7599,
        lng: -122.4148,
        publicUrl: 'https://spray.land'
      });

      assert.equal(cap1.status, 'pending_opt_in');
      assert.equal(cap1.requiresOptIn, true);
      assert.equal(cap1.snapshot.nft.autoMinted, false);
      assert.equal(cap1.notification?.actionType, 'sign_snapshot_terms');
      assert.match(cap1.notification.message, /publicly visible|public ledger/i);
      // QR / share URL MUST always point directly to the Land where the screenshot was taken (even for model shots)
      assert.equal(
        cap1.snapshot.shareUrl,
        'https://spray.land/?parcel=GLAND-9Q8YYK8Q&slug=mission-mural-wall'
      );
      assert.equal(
        cap1.snapshot.landUrl,
        'https://spray.land/?parcel=GLAND-9Q8YYK8Q&slug=mission-mural-wall'
      );

      // Pending snapshot is NOT listed in ready profile snapshots yet
      const readyBefore = await listUserSnapshots(db, { userSub: user.id });
      assert.equal(readyBefore.length, 0);

      // User signs the canonical terms message in Notifications
      const canonical = buildSnapshotTermsMessage({
        userSub: user.id,
        username: user.username,
        walletAddress: wallet.address
      });
      const sig = await wallet.signMessage(canonical);

      const opted = await optInAndSignSnapshotTerms(db, {
        user,
        signature: sig,
        signerAddress: wallet.address,
        publicUrl: 'https://spray.land'
      });

      assert.equal(opted.optedIn, true);
      assert.equal(opted.termsSignerAddress, ethers.getAddress(wallet.address));
      assert.equal(opted.finalizedSnapshots.length, 1);
      assert.equal(opted.primarySnapshot.status, 'ready');
      assert.equal(opted.primarySnapshot.nft.autoMinted, true);
      assert.equal(opted.primarySnapshot.nft.tokenId, '1');
      assert.equal(opted.primarySnapshot.nft.collectionName, 'SPRAY.LAND Camera Snapshots');
      assert.equal(opted.primarySnapshot.nft.collectionSymbol, 'SSNAP');
      assert.equal(opted.primarySnapshot.nft.royaltyBps, 1000);
      assert.equal(opted.snapshotStatus.autoMintCount, 1);
      assert.equal(opted.snapshotStatus.remainingAutoMints, 9);

      // Second notification ("Your SPRAY.LAND screenshot is ready!") was emitted & opt-in alert marked read
      assert.equal(opted.notification?.actionType, 'open_snapshot');
      assert.equal(opted.notification?.meta?.snapshotId, opted.primarySnapshot.id);
      assert.match(opted.notification.title, /screenshot is ready/i);

      const notifs = await listUserNotifications(db, user.id);
      const optInNotif = notifs.notifications.find((n) => n.actionType === 'sign_snapshot_terms');
      const readyNotif = notifs.notifications.find((n) => n.actionType === 'open_snapshot');
      assert.equal(optInNotif?.read, true);
      assert.equal(readyNotif?.read, false);

      // Metadata JSON contains simple relevant fields including land name, model name, and @username
      const meta = buildSnapshotNftMetadata({
        snapshot: opted.primarySnapshot,
        publicUrl: 'https://spray.land'
      });
      assert.equal(meta.properties.landName, 'Mission Mural Wall');
      assert.equal(meta.properties.modelName, 'Neon Dragon');
      assert.equal(meta.properties.username, 'neon_painter');
      assert.equal(meta.collection.name, 'SPRAY.LAND Camera Snapshots');
      assert.equal(meta.collection.symbol, 'SSNAP');
      assert.ok(meta.attributes.some((a) => a.trait_type === 'Creator' && a.value === '@neon_painter'));
      assert.ok(meta.attributes.some((a) => a.trait_type === 'Land Name' && a.value === 'Mission Mural Wall'));
      assert.ok(meta.attributes.some((a) => a.trait_type === 'Model Name' && a.value === 'Neon Dragon'));

      // Even if a client omits parcelId when capturing a 3D model, backend resolves parcel_id from DB so QR still links to that Land
      const nowIso = new Date().toISOString();
      db.raw
        .prepare(
          `INSERT INTO sculptures (
            id, title, description, creator_sub, creator_name, creator_email, recipient_address,
            lat, lng, parcel_id, geohash, place_name, voxels_json, voxel_count,
            pol_score, pol_json, proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
            ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash,
            royalty_receiver, terms_accepted_version, created_at
          ) VALUES (?, ?, '', ?, ?, '', ?, 37.76, -122.41, ?, '9q8yyk8z', ?, '[]', 1, 90, '{}', '0x1', 'cidm', 'cidg', 'cidi', 'https://ipfs.io', 46630, 'Robinhood', '0x0', '1', '0x2', ?, 'v1', ?)`
        )
        .run(
          'sc-inferred-1',
          'Sky Phoenix',
          user.id,
          user.username,
          wallet.address,
          'GLAND-9Q8YYK8Z',
          'Bay Plaza',
          wallet.address,
          nowIso
        );
      const capInferred = await createCameraSnapshot(db, {
        user,
        imageDataUrl: TINY_PNG_DATA_URL,
        parcelId: '',
        landName: '',
        sculptureId: 'sc-inferred-1',
        modelName: '',
        targetType: 'model',
        publicUrl: 'https://spray.land'
      });
      assert.equal(capInferred.snapshot.parcelId, 'GLAND-9Q8YYK8Z');
      assert.equal(
        capInferred.snapshot.shareUrl,
        'https://spray.land/?parcel=GLAND-9Q8YYK8Z&slug=sky-phoenix-land'
      );
      assert.equal(capInferred.snapshot.landUrl, capInferred.snapshot.shareUrl);
    } finally {
      db.raw.close();
    }
  });

  test('Enforces 10 auto-mints per account, supports reordering & deletion, and respects profile visibility', async () => {
    const db = createSqliteAdapter();
    try {
      const wallet = ethers.Wallet.createRandom();
      const user = { id: 'u-cap-1', username: 'pro_snapper', walletAddress: wallet.address };
      const otherWallet = ethers.Wallet.createRandom();
      const otherUser = { id: 'u-cap-2', username: 'other_user', walletAddress: otherWallet.address };
      seedUser(db, { id: user.id, username: user.username, walletAddress: wallet.address });
      seedUser(db, { id: otherUser.id, username: otherUser.username, walletAddress: otherWallet.address });

      await recordSnapshotLandVisit(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });
      await recordSnapshotArtCreated(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });
      await optInAndSignSnapshotTerms(db, { user, publicUrl: 'https://spray.land' });

      const ids = [];
      for (let i = 1; i <= 11; i += 1) {
        const res = await createCameraSnapshot(db, {
          user,
          imageDataUrl: TINY_PNG_DATA_URL,
          parcelId: 'GLAND-9Q8YYK8Q',
          landName: `Wall #${i}`,
          modelName: `Piece #${i}`,
          publicUrl: 'https://spray.land'
        });
        assert.equal(res.status, 'ready');
        if (i <= 10) {
          assert.equal(res.snapshot.nft.autoMinted, true, `Snapshot ${i} should auto-mint`);
          assert.equal(res.snapshot.nft.tokenId, String(i));
        } else {
          assert.equal(res.snapshot.nft.autoMinted, false, '11th snapshot must NOT exceed 10 auto-mint cap');
          assert.equal(res.snapshot.nft.tokenId, '');
        }
        ids.push(res.snapshot.id);
      }

      const st = await getSnapshotEligibilityStatus(db, user);
      assert.equal(st.autoMintCount, 10);
      assert.equal(st.remainingAutoMints, 0);

      // Reorder first three snapshots to a custom sequence
      const reordered = await reorderUserSnapshots(db, {
        user,
        orderedIds: [ids[2], ids[0], ids[1]],
        publicUrl: 'https://spray.land'
      });
      assert.equal(reordered.snapshots[0].id, ids[2]);
      assert.equal(reordered.snapshots[1].id, ids[0]);
      assert.equal(reordered.snapshots[2].id, ids[1]);

      // Another user cannot delete this user's snapshot
      await assert.rejects(
        () => deleteUserSnapshot(db, { user: otherUser, snapshotId: ids[0] }),
        (err) => err?.statusCode === 403
      );

      // Owner deletes snapshot #0 -> removed from profile, but auto_mint_count stays 10
      const delRes = await deleteUserSnapshot(db, {
        user,
        snapshotId: ids[0],
        publicUrl: 'https://spray.land'
      });
      assert.equal(delRes.deleted, true);
      assert.equal(delRes.snapshots.length, 10);
      assert.equal(delRes.snapshotStatus.autoMintCount, 10);
      assert.equal(delRes.snapshotStatus.remainingAutoMints, 0);

      // Profile payload includes snapshots for eligible owner and public visitors
      const myProfile = await getPublicProfile(db, {
        identifier: user.username,
        viewerUserId: user.id,
        origin: 'https://spray.land'
      });
      assert.equal(myProfile.snapshots.length, 10);
      assert.equal(myProfile.snapshotStatus.eligible, true);

      const single = await getSnapshotById(db, {
        snapshotId: ids[1],
        viewerUserId: otherUser.id,
        publicUrl: 'https://spray.land'
      });
      assert.equal(single.id, ids[1]);
    } finally {
      db.raw.close();
    }
  });

  test('Declining pending snapshot removes staged item cleanly & R2 camera-shots/ prefix stays isolated from private snapshots/', async () => {
    const db = createSqliteAdapter();
    try {
      const wallet = ethers.Wallet.createRandom();
      const user = { id: 'u-dec-1', username: 'decliner', walletAddress: wallet.address };
      seedUser(db, { id: user.id, username: user.username, walletAddress: wallet.address });
      await recordSnapshotLandVisit(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });
      await recordSnapshotArtCreated(db, { userSub: user.id, parcelId: 'GLAND-9Q8YYK8Q' });

      await createCameraSnapshot(db, {
        user,
        imageDataUrl: TINY_PNG_DATA_URL,
        landName: 'Test Plaza'
      });
      const declined = await declinePendingSnapshots(db, { user });
      assert.equal(declined.declined, true);
      assert.equal(declined.removedCount, 1);
      assert.equal(declined.snapshotStatus.pendingSnapshotCount, 0);

      // R2 media prefix check: camera-shots/ is public; private snapshots/ stays 403
      const store = new Map();
      const env = {
        MEDIA_BUCKET: {
          async put(key, val, opts) {
            store.set(key, { body: val, httpMetadata: opts?.httpMetadata || {}, etag: 'e1' });
          },
          async get(key) {
            return store.get(key) || null;
          }
        }
      };
      const off = await offloadDataUrlToR2(env, {
        dataUrl: TINY_PNG_DATA_URL,
        prefix: 'camera-shots',
        id: 'snap-test',
        origin: 'https://api.spray.land'
      });
      assert.equal(off.offloaded, true);
      assert.ok(off.key.startsWith('camera-shots/'));

      const okRes = await serveR2MediaResponse(env, off.key, { method: 'GET', headers: new Headers() });
      assert.equal(okRes.status, 200);

      const privRes = await serveR2MediaResponse(
        env,
        'snapshots/testnet-db-dump.json',
        { method: 'GET', headers: new Headers() }
      );
      assert.equal(privRes.status, 403);
    } finally {
      db.raw.close();
    }
  });
});
