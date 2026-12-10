import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { ethers } from 'ethers';

import {
  buildPlinthSurfaceAnchor,
  resolveLockedBrushPlanePoint,
  shouldRunMonocularDrawVio
} from '../client/src/utils/arPaintAnchorLock.js';
import {
  DEFAULT_AR_SETTINGS,
  loadArSettings,
  saveArSettings
} from '../client/src/utils/arSettings.js';
import { buildLockedPlaneFrame } from '../shared/pencilPlane.mjs';
import {
  findAlreadyPublishedDuplicateSculpture,
  isMatchingDuplicatePublishPayload,
  supersedeDuplicatePendingPublishes
} from '../shared/mcp/landMutations.mjs';
import {
  enqueueSignatureRequest,
  listPendingSignaturesForUser,
  signRequestByMobile
} from '../shared/mcp/signatureService.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function wrapSqliteAsAsyncDb(sqliteDb) {
  const norm = (params) => params.map((v) => (v === undefined ? null : v));
  return {
    get: async (sql, params = []) => sqliteDb.prepare(sql).get(...norm(params)) ?? null,
    all: async (sql, params = []) => sqliteDb.prepare(sql).all(...norm(params)),
    run: async (sql, params = []) => {
      const info = sqliteDb.prepare(sql).run(...norm(params));
      return { changes: info.changes, lastInsertRowid: info.lastInsertRowid };
    }
  };
}

describe('Paint-lock follow-ups: duplicate publish alerts, plinth anchor shape & walk-while-painting toggle', () => {
  let tmpDbDir = '';
  let sqliteDb = null;
  let db = null;
  let tmpBuildDir = '';
  let dom = null;
  let RTL = null;
  let cleanup = null;

  before(async () => {
    tmpDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-dup-pub-'));
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDbDir, 'test.sqlite');
    const { getDb } = await import('../server/db.mjs');
    sqliteDb = getDb();
    db = wrapSqliteAsAsyncDb(sqliteDb);

    const nmTmpRoot = path.join(ROOT, 'node_modules');
    tmpBuildDir = fs.mkdtempSync(path.join(nmTmpRoot, '.tmp-paint-lock-followups-'));
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.HTMLElement = dom.window.HTMLElement;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    try {
      sqliteDb?.close();
    } catch {
      // ignore close error
    }
    if (tmpDbDir) fs.rmSync(tmpDbDir, { recursive: true, force: true });
    if (tmpBuildDir) fs.rmSync(tmpBuildDir, { recursive: true, force: true });
  });

  async function loadJsxModule(relPath) {
    const outFile = path.join(tmpBuildDir, `${path.basename(relPath, '.jsx')}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react/jsx-runtime', 'three']
    });
    return import(`file://${outFile.replace(/\\/g, '/')}?t=${Date.now()}`);
  }

  test('isMatchingDuplicatePublishPayload matches same draftId, proofHash, or nearby same-title/voxel-count artwork without false positives', () => {
    const basePayload = {
      title: 'Club doing it',
      draftId: 'draft-club-1',
      cleanVoxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0.05, y: 0, z: 0, color: '#ec4899' }
      ],
      locationBundle: {
        parcelId: 'GLAND-9Q8YYX1U',
        proofHash: '0xproofclub1',
        lat: 39.7285,
        lng: -121.8375
      }
    };

    assert.equal(
      isMatchingDuplicatePublishPayload(basePayload, { draftId: 'draft-club-1', title: 'Renamed' }),
      true
    );
    assert.equal(
      isMatchingDuplicatePublishPayload(basePayload, { proofHash: '0xproofclub1', title: 'Other' }),
      true
    );
    assert.equal(
      isMatchingDuplicatePublishPayload(basePayload, {
        title: '  club   doing it ',
        voxelCount: 2,
        lat: 39.72852,
        lng: -121.83749,
        parcelId: 'GLAND-DIFFERENT'
      }),
      true
    );
    // Distinct title at the exact same location must NOT match
    assert.equal(
      isMatchingDuplicatePublishPayload(basePayload, {
        title: 'Fresh Tag 2',
        voxelCount: 2,
        lat: 39.7285,
        lng: -121.8375,
        parcelId: 'GLAND-9Q8YYX1U'
      }),
      false
    );
    // Same title far away (> 25 m) on a different parcel must NOT match
    assert.equal(
      isMatchingDuplicatePublishPayload(basePayload, {
        title: 'Club doing it',
        voxelCount: 2,
        lat: 39.732,
        lng: -121.8375,
        parcelId: 'GLAND-FARAWAY'
      }),
      false
    );
  });

  test('supersedeDuplicatePendingPublishes and listPendingSignaturesForUser auto-clear duplicate pending publish alerts while keeping distinct requests pending', async () => {
    const wallet = ethers.Wallet.createRandom();
    const ownerUser = {
      id: 'user-dup-owner',
      email: 'owner@example.com',
      name: 'BigDog',
      wallet_address: wallet.address,
      walletAddress: wallet.address
    };
    const now = new Date().toISOString();

    sqliteDb
      .prepare(
        `INSERT INTO users (id, email, name, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, 'BigDog', ?, '{}', ?, ?)`
      )
      .run(ownerUser.id, ownerUser.email, wallet.address, now, now);

    sqliteDb
      .prepare(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
          royalty_bps, royalty_receiver, hidden, terms_accepted_version, created_at
        ) VALUES (?, ?, '', ?, 'BigDog', ?, ?, ?, ?, ?, '9q8yyx1u', '[]', 2, 95, '{}', '0xproof-live-1',
          'cid-m', 'cid-g', 'cid-i', 'https://ipfs.example/cid-m',
          46630, 'Robinhood Chain Testnet', '0x0000000000000000000000000000000000000001', '1', '0xtx1', 1,
          500, ?, 0, '1.0', ?)`
      )
      .run(
        'sc-club-live',
        'Club doing it',
        ownerUser.id,
        ownerUser.email,
        wallet.address,
        39.7285,
        -121.8375,
        'GLAND-9Q8YYX1U',
        wallet.address,
        now
      );

    const dupReq = await enqueueSignatureRequest(db, {
      pairingCode: 'PAIR-1',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'publish_sculpture',
      parcelId: 'GLAND-9Q8YYX99',
      payload: {
        title: 'Club doing it',
        description: '',
        cleanVoxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4' },
          { x: 0.05, y: 0, z: 0, color: '#ec4899' }
        ],
        locationBundle: {
          parcelId: 'GLAND-9Q8YYX99',
          geohash: '9q8yyx99',
          lat: 39.72851,
          lng: -121.8375,
          proofHash: '0xproof-retry-2'
        }
      }
    });

    const distinctReq = await enqueueSignatureRequest(db, {
      pairingCode: 'PAIR-1',
      ownerUser,
      ownerAddress: wallet.address,
      action: 'publish_sculpture',
      parcelId: 'GLAND-9Q8YYX88',
      payload: {
        title: 'Brand New Mural',
        description: '',
        cleanVoxels: [
          { x: 0, y: 0, z: 0, color: '#ffbe0b' },
          { x: 0.05, y: 0, z: 0, color: '#ffbe0b' },
          { x: 0.1, y: 0, z: 0, color: '#ffbe0b' }
        ],
        locationBundle: {
          parcelId: 'GLAND-9Q8YYX88',
          geohash: '9q8yyx88',
          lat: 39.72851,
          lng: -121.8375,
          proofHash: '0xproof-new-3'
        }
      }
    });

    sqliteDb
      .prepare(
        `INSERT INTO user_notifications (id, user_sub, category, title, message, dedupe_key, created_at)
         VALUES (?, ?, 'approval', 'Approval needed', 'dup', ?, ?)`
      )
      .run('notif-dup-1', ownerUser.id, `sigreq:${dupReq.id}`, now);

    // Direct match helper finds the live sculpture
    const found = await findAlreadyPublishedDuplicateSculpture(db, {
      ownerSub: ownerUser.id,
      ownerAddress: wallet.address,
      payload: dupReq.payload
    });
    assert.equal(found?.id, 'sc-club-live');

    // Listing pending requests auto-supersedes the duplicate and marks its notification read
    const pendingRes = await listPendingSignaturesForUser(db, {
      user: ownerUser,
      includeHistory: true
    });
    const pendingIds = (pendingRes.requests || []).map((r) => r.id);
    assert.equal(pendingIds.includes(dupReq.id), false);
    assert.equal(pendingIds.includes(distinctReq.id), true);

    const dupRow = sqliteDb
      .prepare('SELECT status FROM land_signature_requests WHERE id = ?')
      .get(dupReq.id);
    assert.equal(dupRow?.status, 'superseded');
    const dupNotif = sqliteDb
      .prepare('SELECT read_at FROM user_notifications WHERE id = ?')
      .get('notif-dup-1');
    assert.ok(dupNotif?.read_at, 'duplicate approval notification should be marked read');

    // Direct supersede helper clears sibling publish requests upon direct POST /api/sculptures
    const superseded = await supersedeDuplicatePendingPublishes(db, {
      ownerSub: ownerUser.id,
      ownerAddress: wallet.address,
      parcelId: 'GLAND-9Q8YYX88',
      title: 'Brand New Mural',
      voxelCount: 3,
      proofHash: '0xproof-new-3',
      lat: 39.72851,
      lng: -121.8375
    });
    assert.deepEqual(superseded, [distinctReq.id]);
  });

  test('signRequestByMobile targetParcelId blocks guest bypass on approval-required lands and blocks stale external signatures', async () => {
    const guestWallet = ethers.Wallet.createRandom();
    const ownerWallet = ethers.Wallet.createRandom();
    const guestUser = {
      id: 'user-guest-retarget',
      email: 'guest@example.com',
      name: 'Guest',
      wallet_address: guestWallet.address,
      walletAddress: guestWallet.address
    };
    const now = new Date().toISOString();

    sqliteDb
      .prepare(
        `INSERT INTO land_parcels (
          parcel_id, geohash, center_lat, center_lng, first_claimant_sub,
          first_claimant_address, latest_claimant_address, sculpture_count, updated_at
        ) VALUES ('GLAND-LOCKED1', '9q8yyx1u', 39.7285, -121.8375, 'other-owner', ?, ?, 1, ?)`
      )
      .run(ownerWallet.address, ownerWallet.address, now);
    sqliteDb
      .prepare(
        `INSERT INTO land_settings (
          parcel_id, owner_sub, owner_address, require_approval, freeze_placements,
          allow_contributor_edits, updated_at
        ) VALUES ('GLAND-LOCKED1', 'other-owner', ?, 1, 0, 0, ?)`
      )
      .run(ownerWallet.address, now);

    const reqObj = await enqueueSignatureRequest(db, {
      pairingCode: 'PAIR-2',
      ownerUser: guestUser,
      ownerAddress: guestWallet.address,
      action: 'publish_sculpture',
      parcelId: 'GLAND-ORIG1',
      payload: {
        title: 'Guest Piece',
        description: '',
        cleanVoxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        locationBundle: {
          parcelId: 'GLAND-ORIG1',
          geohash: '9q8yyx1u',
          lat: 39.7285,
          lng: -121.8375,
          proofHash: '0xguest-proof'
        }
      }
    });

    await assert.rejects(
      () =>
        signRequestByMobile(db, {
          requestId: reqObj.id,
          user: guestUser,
          signature: '0xstale-sig',
          targetParcelId: 'GLAND-LOCKED1',
          decryptEmbeddedPrivateKey: async () => guestWallet.privateKey,
          pinSculptureFn: async () => ({}),
          mintSculptureFn: async () => ({})
        }),
      (err) => Number(err?.statusCode) === 400
    );

    await assert.rejects(
      () =>
        signRequestByMobile(db, {
          requestId: reqObj.id,
          user: guestUser,
          targetParcelId: 'GLAND-LOCKED1',
          decryptEmbeddedPrivateKey: async () => guestWallet.privateKey,
          pinSculptureFn: async () => ({}),
          mintSculptureFn: async () => ({})
        }),
      (err) => Number(err?.statusCode) === 403 && err?.extra?.code === 'owner_approval_required'
    );

    // Owner re-targeting their own pending publish_sculpture onto their existing parcel succeeds
    sqliteDb
      .prepare(
        `INSERT INTO users (id, email, name, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES ('other-owner', 'landowner@example.com', 'Owner', ?, '{}', ?, ?)`
      )
      .run(ownerWallet.address, now, now);
    const ownerUser = {
      id: 'other-owner',
      email: 'landowner@example.com',
      name: 'Owner',
      wallet_address: ownerWallet.address,
      walletAddress: ownerWallet.address
    };
    const ownerReq = await enqueueSignatureRequest(db, {
      pairingCode: 'PAIR-3',
      ownerUser,
      ownerAddress: ownerWallet.address,
      action: 'publish_sculpture',
      parcelId: 'GLAND-ORIG2',
      payload: {
        title: 'Owner Second Piece',
        description: '',
        preferNewLand: true,
        cleanVoxels: [{ x: 0.2, y: 0.1, z: 0.2, color: '#ec4899' }],
        locationBundle: {
          parcelId: 'GLAND-ORIG2',
          geohash: '9q8yyx1u',
          lat: 39.7285,
          lng: -121.8375,
          score: 95,
          proofHash: '0xowner-proof-2'
        }
      }
    });
    const retargetRes = await signRequestByMobile(db, {
      requestId: ownerReq.id,
      user: ownerUser,
      targetParcelId: 'GLAND-LOCKED1',
      decryptEmbeddedPrivateKey: async () => ownerWallet.privateKey,
      pinSculptureFn: async () => ({
        metadataCid: 'cid-m2',
        modelCid: 'cid-g2',
        imageCid: 'cid-i2',
        gatewayUrl: 'https://ipfs.example/cid-m2',
        metadataUri: 'ipfs://cid-m2'
      }),
      mintSculptureFn: async () => ({
        chainId: 46630,
        chainName: 'Robinhood Chain Testnet',
        contractAddress: '0x0000000000000000000000000000000000000001',
        tokenId: '2',
        txHash: '0xtx2',
        simulated: true,
        royaltyBps: 500,
        royaltyReceiver: ownerWallet.address
      })
    });
    assert.equal(retargetRes.ok, true);
    assert.equal(retargetRes.result?.sculpture?.parcelId, 'GLAND-LOCKED1');
    const executedRow = sqliteDb
      .prepare('SELECT status, parcel_id FROM land_signature_requests WHERE id = ?')
      .get(ownerReq.id);
    assert.equal(executedRow?.status, 'executed');
    assert.equal(executedRow?.parcel_id, 'GLAND-LOCKED1');
  });

  test('buildPlinthSurfaceAnchor emits flat finite locked-plane coordinates consumed by Pencil and Brush math', () => {
    const anchor = buildPlinthSurfaceAnchor({
      dx: 1.4,
      dy: -0.6,
      dz: -2.1,
      label: 'Neon Plinth #2'
    });
    assert.deepEqual(anchor, {
      x: 1.4,
      y: -0.6,
      z: -2.1,
      nx: 0,
      ny: 1,
      nz: 0,
      depthM: 1.5,
      label: 'Neon Plinth #2',
      source: 'plinth',
      sharpnessScore: 1,
      locked: true
    });
    assert.equal('point' in anchor, false);
    assert.equal('normal' in anchor, false);

    const frame = buildLockedPlaneFrame(anchor, { step: 0.05, blockScale: 1 });
    assert.ok(frame, 'locked plane frame must construct cleanly from plinth anchor');
    assert.equal(frame.axisAligned, 'y');

    const hit = resolveLockedBrushPlanePoint({
      origin: { x: 1.4, y: 0.4, z: -0.9 },
      dir: { x: 0, y: -0.7, z: -0.714 },
      anchor
    });
    assert.ok(Number.isFinite(hit.x) && Number.isFinite(hit.y) && Number.isFinite(hit.z));
    assert.equal(hit.onExactPlane, true);
  });

  test('Walk While Painting defaults to OFF, gates non-WebXR monocular VIO, and toggles cleanly in ArTrackingSettings', async () => {
    globalThis.localStorage.clear();
    assert.equal(DEFAULT_AR_SETTINGS.allowWalkWhilePainting, false);
    assert.equal(loadArSettings().allowWalkWhilePainting, false);

    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'draw',
        isViewingMode: false,
        isPainting: true,
        hasPlacedVoxels: true,
        isActivelyWalking: false,
        allowWalkWhilePainting: false
      }),
      false
    );
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'draw',
        isViewingMode: false,
        isPainting: true,
        hasPlacedVoxels: true,
        isActivelyWalking: false,
        allowWalkWhilePainting: true
      }),
      true
    );
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'preview',
        isViewingMode: true,
        isPainting: false,
        hasPlacedVoxels: false,
        isActivelyWalking: true,
        allowWalkWhilePainting: true
      }),
      false
    );

    const { default: ArTrackingSettings } = await loadJsxModule(
      'client/src/components/ArTrackingSettings.jsx'
    );
    const view = RTL.render(React.createElement(ArTrackingSettings, { webxrSupported: false }));
    const card = view.getByTestId('ar-tracking-settings');
    const toggle = view.getByTestId('setting-toggle-walk-while-painting');

    assert.equal(card.getAttribute('data-walk-paint-enabled'), 'false');
    assert.equal(toggle.getAttribute('aria-checked'), 'false');

    RTL.fireEvent.click(toggle);
    assert.equal(card.getAttribute('data-walk-paint-enabled'), 'true');
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.equal(loadArSettings().allowWalkWhilePainting, true);

    saveArSettings({ allowWalkWhilePainting: false });
    cleanup();
  });

  test('client and server source files wire duplicate clearance, re-target buttons, plinth helper, and walk toggle', () => {
    const notifSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/NotificationCenter.jsx'),
      'utf8'
    );
    const dropdownSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobilePairApprovalDropdown.jsx'),
      'utf8'
    );
    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    const canvasSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server/index.mjs'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');

    assert.match(notifSrc, /notif-retarget-approve-btn/);
    assert.match(notifSrc, /Already published — cleared duplicate alert/);
    assert.match(dropdownSrc, /mobile-retarget-approve-btn/);
    assert.match(mobileSrc, /buildPlinthSurfaceAnchor\(slot\)/);
    assert.match(mobileSrc, /allowWalkWhilePainting=\{Boolean\(arSettings\.allowWalkWhilePainting\)\}/);
    assert.match(canvasSrc, /allowWalkWhilePaintingRef/);
    assert.match(serverSrc, /supersedeDuplicatePendingPublishes\(/);
    assert.match(workerSrc, /supersedeDuplicatePendingPublishes\(/);
  });
});
