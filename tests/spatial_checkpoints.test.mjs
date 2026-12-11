import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { ethers } from 'ethers';
import {
  checkpointLocalToWorldLatLng,
  doesSegmentCrossCheckpoint,
  geoToParcelLocalPoint,
  isPointInCheckpoint,
  validateCheckpointInsideParcel
} from '../shared/checkpointGeometry.mjs';
import {
  MAX_CHECKPOINTS_PER_BATCH,
  addCheckpointsBatchOrPropose,
  createCheckpointGroupOrPropose,
  deleteCheckpointGroupOrPropose,
  deleteSingleCheckpoint,
  getCheckpointProgress,
  listCheckpointGroups,
  listCheckpoints,
  recordCheckpointCrossing,
  resetCheckpointProgress,
  updateCheckpointGroupOrPropose
} from '../shared/checkpointService.mjs';
import { fireTrigger, insertTriggerRecord, listTriggers, validateTriggerInput } from '../shared/triggerService.mjs';
import { insertLinkRecord, listLinks, validateLinkInput } from '../shared/linkService.mjs';
import { listPhysicalKeyObjects, submitConsensusAttestation } from '../shared/consensusKeyService.mjs';
import { PROPOSAL_QUEUE_TYPES, listProposals, respondToProposal } from '../shared/proposalQueueService.mjs';
import { createActivityOrPropose, validateActivityDefinition } from '../shared/activityBuilderService.mjs';
import { ACTIVITY_TEMPLATES } from '../shared/activityTemplates.mjs';
import { connectMcpPairing, createMcpPairing } from '../shared/mcp/pairingService.mjs';
import { MCP_TOOLS, handleMcpJsonRpc } from '../shared/mcpService.mjs';
import { buildPrimitivesSpecMarkdown } from '../shared/primitivesSpec.mjs';
import {
  computeOrderedGateArcPoints,
  createCheckpointTracker,
  selectSpatialLodCheckpoints
} from '../client/src/utils/arCheckpointTracker.js';
import {
  exportCheckpointsToGeoJson,
  generatePresetCheckpoints,
  parseBulkCheckpointsText
} from '../client/src/utils/checkpointPresets.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

async function createTestEnv({ widthM = 20, depthM = 20, heightM = 18, rotationDeg = 25 } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
  const migSql = fs.readFileSync(
    path.join(ROOT, 'worker', 'migrations', '0023_spatial_checkpoints.sql'),
    'utf8'
  );
  sqlite.exec(schemaSql);
  sqlite.exec(migSql);
  sqlite.exec(migSql); // Idempotency double-apply check

  const db = {
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    }
  };

  const now = new Date().toISOString();
  const ownerWallet = ethers.Wallet.createRandom();
  const playerWallet = ethers.Wallet.createRandom();
  const buddyWallet = ethers.Wallet.createRandom();

  const owner = {
    id: 'user-owner-cp',
    email: 'owner@spray.land',
    name: 'Landholder',
    username: 'landholder',
    wallet_address: ownerWallet.address
  };
  const player = {
    id: 'user-player-cp',
    email: 'player@spray.land',
    name: 'Runner One',
    username: 'runner1',
    wallet_address: playerWallet.address
  };
  const buddy = {
    id: 'user-buddy-cp',
    email: 'buddy@spray.land',
    name: 'Camera Two',
    username: 'cam2',
    wallet_address: buddyWallet.address
  };

  for (const u of [owner, player, buddy]) {
    await db.run(
      `INSERT INTO users (id, email, name, username, picture, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, '', ?, '{}', ?, ?)`,
      [u.id, u.email, u.name, u.username, u.wallet_address, now, now]
    );
  }

  const parcelId = 'GLAND-9Q9J8V2K';
  const centerLat = 37.3382;
  const centerLng = -121.8863;

  await db.run(
    `INSERT INTO land_parcels (
      parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
      latest_claimant_address, sculpture_count, updated_at
    ) VALUES (?, '9q9j8v2k', ?, ?, ?, ?, ?, 1, ?)`,
    [parcelId, centerLat, centerLng, owner.id, owner.wallet_address, owner.wallet_address, now]
  );
  await db.run(
    `INSERT INTO land_steward_state (
      parcel_id, steward_sub, steward_name, steward_address, steward_type, status,
      claimed_at, awakened_at, updated_at
    ) VALUES (?, ?, ?, ?, 'human', 'awakened', ?, ?, ?)`,
    [parcelId, owner.id, owner.name, owner.wallet_address, now, now, now]
  );
  await db.run(
    `INSERT INTO land_volumes (
      parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
      rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    [
      parcelId,
      centerLat,
      centerLng,
      widthM,
      depthM,
      heightM,
      rotationDeg,
      widthM * depthM,
      widthM * depthM * heightM,
      now
    ]
  );

  return { sqlite, db, owner, player, buddy, ownerWallet, parcelId, centerLat, centerLng };
}

test('CP-1: Pure geometry covers all 4 shapes, fast segment crossings, one-way gates, rotation & bounds', () => {
  const volume = {
    centerLat: 37.3382,
    centerLng: -121.8863,
    widthMeters: 14,
    depthMeters: 14,
    heightMeters: 12,
    rotationDeg: 35
  };

  // Round-trip world <-> rotated local coords
  const w = checkpointLocalToWorldLatLng({ dx: 3.5, dz: -2.2 }, volume);
  const back = geoToParcelLocalPoint({ lat: w.lat, lng: w.lng, dy: 1.5 }, volume);
  assert.ok(Math.abs(back.dx - 3.5) < 0.05, `dx mismatch: ${back.dx}`);
  assert.ok(Math.abs(back.dz - -2.2) < 0.05, `dz mismatch: ${back.dz}`);
  assert.equal(back.dy, 1.5);

  // Bounds validation
  assert.equal(validateCheckpointInsideParcel({ dx: 6.5, dy: 0, dz: -6.5 }, volume).ok, true);
  assert.equal(validateCheckpointInsideParcel({ dx: 8.1, dy: 0, dz: 0 }, volume).ok, false);
  assert.equal(validateCheckpointInsideParcel({ dx: 0, dy: 14, dz: 0 }, volume).ok, false);

  // Cylinder fast sprint segment crossing (neither endpoint inside!)
  const cyl = { shape: 'cylinder', dx: 0, dy: 0, dz: 0, radiusM: 1.0, heightM: 3.0 };
  assert.equal(isPointInCheckpoint({ dx: -5, dy: 0, dz: 0 }, cyl), false);
  assert.equal(isPointInCheckpoint({ dx: 5, dy: 0, dz: 0 }, cyl), false);
  assert.equal(
    doesSegmentCrossCheckpoint({ dx: -5, dy: 0, dz: 0.4 }, { dx: 5, dy: 0, dz: 0.4 }, cyl).crossed,
    true
  );
  assert.equal(
    doesSegmentCrossCheckpoint({ dx: -5, dy: 0, dz: 2.0 }, { dx: 5, dy: 0, dz: 2.0 }, cyl).crossed,
    false
  );

  // One-way gate_plane (yaw 0 -> spans dx, forward is +dz)
  const gate = { shape: 'gate_plane', dx: 0, dy: 0, dz: 0, widthM: 3.0, heightM: 3.0, yawDeg: 0, oneWay: true };
  const fwd = doesSegmentCrossCheckpoint({ dx: 0.5, dy: 1, dz: -2 }, { dx: 0.5, dy: 1, dz: 2 }, gate);
  assert.equal(fwd.crossed, true);
  assert.equal(fwd.direction, 'forward');
  const rev = doesSegmentCrossCheckpoint({ dx: 0.5, dy: 1, dz: 2 }, { dx: 0.5, dy: 1, dz: -2 }, gate);
  assert.equal(rev.crossed, false);
  assert.equal(rev.wrongDirection, true);
  const miss = doesSegmentCrossCheckpoint({ dx: 4, dy: 1, dz: -2 }, { dx: 4, dy: 1, dz: 2 }, gate);
  assert.equal(miss.crossed, false);
  assert.equal(miss.wrongDirection, false);

  // Oriented box rotated 45 deg
  const box = { shape: 'box', dx: 2, dy: 0, dz: 2, widthM: 2, depthM: 2, heightM: 3, yawDeg: 45 };
  assert.equal(doesSegmentCrossCheckpoint({ dx: 0, dy: 1, dz: 2 }, { dx: 4, dy: 1, dz: 2 }, box).crossed, true);
  assert.equal(doesSegmentCrossCheckpoint({ dx: -2, dy: 1, dz: 0 }, { dx: -2, dy: 1, dz: 4 }, box).crossed, false);

  // Elevated 3D sphere with requireAltitudeMatch
  const orb = { shape: 'sphere', dx: 0, dy: 3.0, dz: 0, radiusM: 1.0, requireAltitudeMatch: true };
  assert.equal(doesSegmentCrossCheckpoint({ dx: -3, dy: 0.5, dz: 0 }, { dx: 3, dy: 0.5, dz: 0 }, orb).crossed, false);
  assert.equal(doesSegmentCrossCheckpoint({ dx: -3, dy: 3.0, dz: 0 }, { dx: 3, dy: 3.0, dz: 0 }, orb).crossed, true);
});

test('CP-2: Unlimited scale — 500-checkpoint chunked batches, 201 rejection, pagination, spatial filter & LOD <= 19', async () => {
  const { db, owner, parcelId, centerLat, centerLng } = await createTestEnv({ widthM: 60, depthM: 60 });

  const created = await createCheckpointGroupOrPropose(db, {
    parcelId,
    user: owner,
    input: {
      name: 'Mega 500-Gate Marathon',
      completionMode: 'all_ordered',
      onCompleteActionType: 'reward',
      onCompletePayload: { badgeLabel: 'Marathoner' }
    }
  });
  assert.equal(created.mode, 'created');
  const groupId = created.group.id;

  // Reject single batch > 200
  const oversized = Array.from({ length: MAX_CHECKPOINTS_PER_BATCH + 1 }, (_, i) => ({
    label: `Over ${i}`,
    shape: 'cylinder',
    dx: 0,
    dy: 0,
    dz: 0
  }));
  await assert.rejects(
    () => addCheckpointsBatchOrPropose(db, { groupId, checkpoints: oversized, user: owner }),
    (err) => err?.extra?.code === 'CHECKPOINT_BATCH_LIMIT'
  );

  // Append 200 + 200 + 100 = 500 checkpoints
  const makeBatch = (start, count) =>
    Array.from({ length: count }, (_, j) => {
      const idx = start + j;
      const dx = Number((((idx % 25) - 12) * 2).toFixed(2));
      const dz = Number(((Math.floor(idx / 25) - 10) * 2).toFixed(2));
      return { label: `Gate ${idx + 1}`, shape: 'cylinder', dx, dy: 0, dz, radiusM: 1.0 };
    });

  await addCheckpointsBatchOrPropose(db, { groupId, checkpoints: makeBatch(0, 200), user: owner });
  await addCheckpointsBatchOrPropose(db, { groupId, checkpoints: makeBatch(200, 200), user: owner });
  const third = await addCheckpointsBatchOrPropose(db, {
    groupId,
    checkpoints: makeBatch(400, 100),
    user: owner
  });
  assert.equal(third.group.checkpointCount, 500);

  const groupsList = await listCheckpointGroups(db, { parcelId, user: owner });
  assert.equal(groupsList.total, 1);
  assert.equal(groupsList.groups[0].checkpointCount, 500);

  // Paginated reads
  const page1 = await listCheckpoints(db, { groupId, user: owner, offset: 0, limit: 150 });
  assert.equal(page1.total, 500);
  assert.equal(page1.checkpoints.length, 150);
  assert.equal(page1.hasMore, true);

  const page4 = await listCheckpoints(db, { groupId, user: owner, offset: 450, limit: 150 });
  assert.equal(page4.checkpoints.length, 50);
  assert.equal(page4.hasMore, false);

  // Spatial filter near Land center returns tight subset
  const near = await listCheckpoints(db, {
    groupId,
    user: owner,
    offset: 0,
    limit: 200,
    nearLat: centerLat,
    nearLng: centerLng,
    radiusM: 5
  });
  assert.ok(near.checkpoints.length > 0 && near.checkpoints.length < 100);

  // Spatial LOD caps Three.js mounted checkpoints at closest 16 + next 3 ordered
  const allCps = [
    ...page1.checkpoints,
    ...(await listCheckpoints(db, { groupId, user: owner, offset: 150, limit: 200 })).checkpoints,
    ...(await listCheckpoints(db, { groupId, user: owner, offset: 350, limit: 200 })).checkpoints
  ];
  assert.equal(allCps.length, 500);
  const lod = selectSpatialLodCheckpoints(
    allCps,
    { dx: 10, dy: 0, dz: 10 },
    { completionMode: 'all_ordered', visibility: 'visible' }
  );
  assert.ok(lod.length <= 19, `Expected <= 19 LOD checkpoints, got ${lod.length}`);
  assert.equal(lod[0].isNextTarget, true);
  assert.equal(lod[0].sortOrder, 0);
});

test('CP-3: Ordered sequence, dwell hold, visibility next_only, anti-teleport, nonce replay, coarse GPS & atomic reward', async () => {
  const { db, owner, player, parcelId } = await createTestEnv();

  const res = await createCheckpointGroupOrPropose(db, {
    parcelId,
    user: owner,
    input: {
      name: 'Strict 3-Gate Run',
      completionMode: 'all_ordered',
      visibility: 'next_only',
      maxSpeedMps: 10,
      resetWindowSec: 60,
      repeatable: true,
      cooldownSec: 120,
      onCompleteActionType: 'reward',
      onCompletePayload: { badgeLabel: 'Speedster', rewardAmountEth: 0.005 },
      checkpoints: [
        { label: 'G1', shape: 'cylinder', dx: -4, dy: 0, dz: 0, radiusM: 1.5 },
        { label: 'G2', shape: 'gate_plane', dx: 0, dy: 0, dz: 0, widthM: 2.5, yawDeg: 90, oneWay: false },
        { label: 'G3', shape: 'box', dx: 4, dy: 0, dz: 0, widthM: 2.0, depthM: 2.0, dwellMs: 1000 }
      ]
    }
  });
  const groupId = res.group.id;

  // Non-manager sees only 1st unpassed checkpoint under next_only
  const vis1 = await listCheckpoints(db, { groupId, user: player });
  assert.equal(vis1.checkpoints.length, 1);
  assert.equal(vis1.checkpoints[0].label, 'G1');
  assert.equal(vis1.hiddenCount, 2);

  // AI Agent blocked from claiming Faucet reward course
  await assert.rejects(
    () =>
      recordCheckpointCrossing(db, {
        groupId,
        user: { id: 'agent:bot1', actorType: 'agent' },
        isAgentRequest: true,
        dx: -4,
        dz: 0,
        detectionSource: 'gps'
      }),
    (err) => err?.extra?.code === 'AGENT_PHYSICAL_CHECKPOINT_FORBIDDEN'
  );

  // Coarse GPS (>25m) rejected on tight zone (<3m)
  const t0 = Date.now();
  const coarseRes = await recordCheckpointCrossing(db, {
    groupId,
    user: player,
    dx: -4,
    dz: 0,
    accuracyM: 40,
    detectionSource: 'gps',
    sampledAt: new Date(t0).toISOString()
  });
  assert.equal(coarseRes.passedCount, 0);
  assert.equal(coarseRes.rejected[0]?.reason, 'coarse_gps_accuracy');

  // Out-of-order G2 rejected before G1
  const ooo = await recordCheckpointCrossing(db, {
    groupId,
    user: player,
    dx: 0,
    dz: 0,
    accuracyM: 2,
    detectionSource: 'ar_pose',
    sampledAt: new Date(t0 + 2000).toISOString()
  });
  assert.equal(ooo.passedCount, 0);
  assert.equal(ooo.rejected[0]?.reason, 'out_of_order');

  // Pass G1 with explicit nonce
  const p1 = await recordCheckpointCrossing(db, {
    groupId,
    user: player,
    dx: -4,
    dz: 0,
    accuracyM: 1,
    detectionSource: 'ar_pose',
    passNonce: 'unique-nonce-g1',
    sampledAt: new Date(t0 + 4000).toISOString()
  });
  assert.equal(p1.passedCount, 1);
  assert.equal(p1.completedNow, false);

  // Replay exact nonce -> 409 CHECKPOINT_NONCE_REPLAY
  await assert.rejects(
    () =>
      recordCheckpointCrossing(db, {
        groupId,
        user: player,
        dx: 0,
        dz: 0,
        passNonce: 'unique-nonce-g1',
        detectionSource: 'ar_pose',
        sampledAt: new Date(t0 + 6000).toISOString()
      }),
    (err) => err?.extra?.code === 'CHECKPOINT_NONCE_REPLAY'
  );

  // Teleport 40m in 0.1s -> 422 CHECKPOINT_SPEED_EXCEEDED
  await assert.rejects(
    () =>
      recordCheckpointCrossing(db, {
        groupId,
        user: player,
        dx: 36,
        dz: 0,
        accuracyM: 0.5,
        detectionSource: 'ar_pose',
        sampledAt: new Date(t0 + 4100).toISOString()
      }),
    (err) => err?.extra?.code === 'CHECKPOINT_SPEED_EXCEEDED'
  );

  // Pass G2 and hit G3 with insufficient dwell (300ms < 1000ms)
  const p2 = await recordCheckpointCrossing(db, {
    groupId,
    user: player,
    samples: [
      { dx: -1, dz: 0, detectionSource: 'ar_pose', sampledAt: new Date(t0 + 6000).toISOString() },
      { dx: 1, dz: 0, detectionSource: 'ar_pose', sampledAt: new Date(t0 + 8000).toISOString() },
      { dx: 4, dz: 0, dwellMs: 300, detectionSource: 'ar_pose', sampledAt: new Date(t0 + 10000).toISOString() }
    ]
  });
  assert.equal(p2.passedCount, 2);
  assert.ok(p2.rejected.some((r) => r.reason === 'dwell_incomplete'));

  // Finish G3 with full dwell >= 1000ms -> atomic activation!
  const p3 = await recordCheckpointCrossing(db, {
    groupId,
    user: player,
    dx: 4,
    dz: 0,
    dwellMs: 1200,
    detectionSource: 'ar_pose',
    sampledAt: new Date(t0 + 12000).toISOString()
  });
  assert.equal(p3.completedNow, true);
  assert.equal(p3.passedCount, 3);
  // Unfunded Land Faucet honestly falls back to 0 ETH + Relay Verified badge (Round 6 rule)
  assert.equal(p3.activationResult.reward.rewardAmountEth, 0);
  assert.equal(p3.activationResult.reward.fallbackApplied, true);
  assert.equal(p3.activationResult.reward.badgeLabel, 'Relay Verified');
  assert.ok(p3.progress.completionProofHash.length === 64);

  // Immediate repeat blocked by 120s cooldown
  await assert.rejects(
    () =>
      recordCheckpointCrossing(db, {
        groupId,
        user: player,
        dx: -4,
        dz: 0,
        detectionSource: 'ar_pose',
        sampledAt: new Date(t0 + 13000).toISOString()
      }),
    (err) => err?.extra?.code === 'CHECKPOINT_COOLDOWN'
  );

  // Remote preview_sim blocks Faucet ETH payout for Landholder
  const sim = await recordCheckpointCrossing(db, {
    groupId,
    user: owner,
    samples: [
      { dx: -4, dz: 0, detectionSource: 'preview_sim' },
      { dx: 0, dz: 0, detectionSource: 'preview_sim' },
      { dx: 4, dz: 0, dwellMs: 1000, detectionSource: 'preview_sim' }
    ]
  });
  assert.equal(sim.completedNow, true);
  assert.equal(sim.activationResult.reward.rewardAmountEth, 0);
  assert.equal(sim.activationResult.reward.faucetBlockedReason, 'preview_mode_faucet_disabled');
});

test('CP-4: Cross-primitive unlocks (hidden trigger, hidden link, k_of_n, CRUD & reset)', async () => {
  const { db, owner, player, buddy, parcelId } = await createTestEnv();

  // Hidden link + hidden trigger unlocked by checkpoint group
  const vLink = await validateLinkInput(db, {
    parcelId,
    input: { title: 'Secret Vault Link', linkType: 'web', targetUrl: 'https://spray.land/secret', isHidden: true }
  });
  const secretLink = await insertLinkRecord(db, { validated: vLink, createdBySub: owner.id });

  const vTrig = await validateTriggerInput(db, {
    parcelId,
    input: {
      name: 'Secret Gate Trigger',
      triggerType: 'press_tap',
      isHidden: true,
      unlockMode: 'checkpoint_group',
      actionType: 'notify',
      actionPayload: { message: 'Vault opened!' }
    }
  });
  const secretTrig = await insertTriggerRecord(db, { validated: vTrig, createdBySub: owner.id });

  // k_of_n: 2 of 3 clears reveals hidden trigger AND extra hidden link
  const created = await createCheckpointGroupOrPropose(db, {
    parcelId,
    user: owner,
    input: {
      name: 'Pick Any 2',
      completionMode: 'k_of_n',
      requiredCount: 2,
      onCompleteActionType: 'reveal_hidden_trigger',
      onCompleteTargetId: secretTrig.id,
      onCompletePayload: { revealLinkId: secretLink.id },
      checkpoints: [
        { label: 'A', dx: -3, dz: -3, radiusM: 1.5 },
        { label: 'B', dx: 3, dz: -3, radiusM: 1.5 },
        { label: 'C', dx: 0, dz: 3, radiusM: 1.5 }
      ]
    }
  });
  const groupId = created.group.id;

  // Before completion: player cannot see hidden trigger or hidden link, and cannot fire trigger
  assert.equal((await listTriggers(db, { parcelId, user: player })).triggers.length, 0);
  assert.equal((await listLinks(db, { parcelId, user: player })).links.length, 0);
  await assert.rejects(
    () => fireTrigger(db, { triggerId: secretTrig.id, user: player }),
    (err) => err?.extra?.code === 'TRIGGER_LOCKED'
  );

  // Player hits 1 checkpoint -> reset -> hits 2 checkpoints (A & C)
  await recordCheckpointCrossing(db, { groupId, user: player, dx: -3, dz: -3, detectionSource: 'ar_pose' });
  await resetCheckpointProgress(db, { groupId, user: player });
  const done = await recordCheckpointCrossing(db, {
    groupId,
    user: player,
    samples: [
      { dx: -3, dz: -3, detectionSource: 'ar_pose', sampledAt: new Date(Date.now()).toISOString() },
      { dx: 0, dz: 3, detectionSource: 'ar_pose', sampledAt: new Date(Date.now() + 2000).toISOString() }
    ]
  });
  assert.equal(done.completedNow, true);

  // Player sees BOTH hidden trigger & link and can fire trigger; buddy still cannot!
  assert.equal((await listTriggers(db, { parcelId, user: player })).triggers.length, 1);
  assert.equal((await listLinks(db, { parcelId, user: player })).links.length, 1);
  assert.equal((await listTriggers(db, { parcelId, user: buddy })).triggers.length, 0);
  assert.equal((await listLinks(db, { parcelId, user: buddy })).links.length, 0);
  const fired = await fireTrigger(db, { triggerId: secretTrig.id, user: player });
  assert.equal(fired.fired, true);

  // Patch, delete single checkpoint, delete group
  const patched = await updateCheckpointGroupOrPropose(db, {
    groupId,
    user: owner,
    patch: { name: 'Pick Any 2 (Renamed)' }
  });
  assert.equal(patched.group.name, 'Pick Any 2 (Renamed)');
  const delOne = await deleteSingleCheckpoint(db, {
    checkpointId: created.checkpoints[0].id,
    user: owner
  });
  assert.equal(delOne.checkpointCount, 2);
  const delGrp = await deleteCheckpointGroupOrPropose(db, { groupId, user: owner });
  assert.equal(delGrp.deleted, true);
});

test('CP-5: Strict advanced-only template scope + Physical Key Relay gate + Circuit Run stage chaining', async () => {
  assert.ok(ACTIVITY_TEMPLATES.length >= 8);
  for (const tpl of ACTIVITY_TEMPLATES) {
    const check = validateActivityDefinition(tpl);
    assert.equal(check.valid, true, `Template ${tpl.templateId} failed validation: ${check.errors.join('; ')}`);
    if (tpl.difficulty === 'simple' || tpl.difficulty === 'medium') {
      assert.equal(
        Array.isArray(tpl.checkpointGroups) ? tpl.checkpointGroups.length : 0,
        0,
        `Non-advanced template ${tpl.templateId} MUST NOT use checkpoints`
      );
    } else {
      assert.ok(
        Array.isArray(tpl.checkpointGroups) && tpl.checkpointGroups.length >= 1,
        `Advanced template ${tpl.templateId} must define checkpointGroups`
      );
    }
  }

  // Deploy 06 Physical Key Relay on a smaller 10x10m Land (verifies autoScaleToParcel!)
  const { db, owner, player, parcelId, centerLat, centerLng } = await createTestEnv({
    widthM: 10,
    depthM: 10,
    rotationDeg: 0
  });
  const relayTpl = ACTIVITY_TEMPLATES.find((t) => t.templateId === 'physical-key-relay');
  const deployedRelay = await createActivityOrPropose(db, {
    parcelId,
    user: owner,
    definition: relayTpl,
    materializePrimitives: true
  });
  assert.equal(deployedRelay.materialized.checkpointGroups.length, 1);
  assert.equal(deployedRelay.materialized.consensusKeys.length, 1);

  const keyId = deployedRelay.materialized.consensusKeys[0];
  const gateGroupId = deployedRelay.materialized.checkpointGroups[0];

  // Camera attestation BLOCKED until player sweeps 3 perimeter checkpoints!
  await assert.rejects(
    () =>
      submitConsensusAttestation(db, {
        keyObjectId: keyId,
        user: player,
        lat: centerLat,
        lng: centerLng,
        visualDHash: '0123456789abcdef0123456789abcdef',
        cameraFrames: 3
      }),
    (err) => err?.extra?.code === 'CONSENSUS_CHECKPOINT_GATE_LOCKED'
  );

  // Clear all 3 perimeter checkpoints
  const gateCps = (await listCheckpoints(db, { groupId: gateGroupId, user: player })).checkpoints;
  assert.equal(gateCps.length, 3);
  const t0 = Date.now();
  await recordCheckpointCrossing(db, {
    groupId: gateGroupId,
    user: player,
    samples: gateCps.map((cp, i) => ({
      dx: cp.dx,
      dz: cp.dz,
      detectionSource: 'ar_pose',
      sampledAt: new Date(t0 + i * 3000).toISOString()
    }))
  });

  // Key scanner now shows armed === true and accepts attestation!
  const keys = await listPhysicalKeyObjects(db, { parcelId, user: player });
  assert.equal(keys.keys[0].checkpointGate.armed, true);
  const att = await submitConsensusAttestation(db, {
    keyObjectId: keyId,
    user: player,
    lat: centerLat,
    lng: centerLng,
    visualDHash: '0123456789abcdef0123456789abcdef',
    cameraFrames: 3
  });
  assert.equal(att.session.attestationCount, 1);

  // Deploy 08 Land Circuit Run -> Stage 2 locked until Stage 1 finishes!
  const circuitTpl = ACTIVITY_TEMPLATES.find((t) => t.templateId === 'land-circuit-run');
  const deployedCircuit = await createActivityOrPropose(db, {
    parcelId,
    user: owner,
    definition: circuitTpl,
    materializePrimitives: true
  });
  assert.equal(deployedCircuit.materialized.checkpointGroups.length, 2);
  const [stage1Id, stage2Id] = deployedCircuit.materialized.checkpointGroups;
  await assert.rejects(
    () =>
      recordCheckpointCrossing(db, {
        groupId: stage2Id,
        user: player,
        dx: 0,
        dz: 0,
        detectionSource: 'ar_pose'
      }),
    (err) => err?.extra?.code === 'CHECKPOINT_PREREQUISITE_LOCKED'
  );
  // Complete Stage 1 via forward crossings across each one-way arch
  const s1Cps = (await listCheckpoints(db, { groupId: stage1Id, user: owner, includeHidden: true })).checkpoints;
  const s1Samples = [];
  for (const cp of s1Cps) {
    const yr = (cp.yawDeg * Math.PI) / 180;
    const nx = Math.sin(yr);
    const nz = Math.cos(yr);
    s1Samples.push({ dx: cp.dx - nx * 0.7, dz: cp.dz - nz * 0.7, detectionSource: 'preview_sim' });
    s1Samples.push({ dx: cp.dx + nx * 0.7, dz: cp.dz + nz * 0.7, detectionSource: 'preview_sim' });
  }
  const s1Done = await recordCheckpointCrossing(db, {
    groupId: stage1Id,
    user: owner,
    samples: s1Samples
  });
  assert.equal(s1Done.completedNow, true);
  assert.equal(s1Done.activationResult.unlockedCheckpointGroup.id, stage2Id);
});

test('CP-6: Typed checkpoint proposal queue + 5 MCP tools + /primitives.md + Worker/Express parity', async () => {
  assert.ok(PROPOSAL_QUEUE_TYPES.includes('checkpoint'));
  const { db, owner, parcelId } = await createTestEnv();

  // Pair agent
  const createdPair = await createMcpPairing(db, { user: owner, agentName: 'CourseBot' });
  const pairingCode = createdPair?.pairing?.code || createdPair?.code;
  await connectMcpPairing(db, { pairingCode, agentName: 'CourseBot' });

  // Verify 5 MCP tools registered
  const toolNames = new Set(MCP_TOOLS.map((t) => t.name));
  for (const name of [
    'create_checkpoint_group',
    'add_checkpoints_batch',
    'list_checkpoint_groups',
    'list_checkpoints',
    'get_checkpoint_progress'
  ]) {
    assert.ok(toolNames.has(name), `Missing MCP tool ${name}`);
  }

  // Agent calls create_checkpoint_group -> queued in 'checkpoint' proposal queue
  const rpcCreate = await handleMcpJsonRpc(db, {
    pairingCode,
    rpcBody: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'create_checkpoint_group',
        arguments: {
          parcelId,
          name: 'Agent Proposed Loop',
          completionMode: 'all_any_order',
          checkpoints: [{ label: 'Alpha', shape: 'cylinder', dx: 0, dy: 0, dz: 0, radiusM: 2 }]
        }
      }
    }
  });
  const parsedCreate = JSON.parse(rpcCreate.result.content[0].text);
  assert.equal(parsedCreate.mode, 'proposed');
  assert.equal(parsedCreate.proposal.queueType, 'checkpoint');

  const queued = await listProposals(db, { parcelId, queueType: 'checkpoint', status: 'pending' });
  assert.equal(queued.proposals.length, 1);

  // Landholder accepts -> group + checkpoint materialized!
  const accepted = await respondToProposal(db, {
    proposalId: parsedCreate.proposal.id,
    decision: 'accept',
    user: owner
  });
  assert.equal(accepted.proposal.status, 'accepted');
  const groupId = accepted.proposal.executionResult.group.id;

  // Agent proposes batch append -> Landholder accepts -> count becomes 3
  const rpcBatch = await handleMcpJsonRpc(db, {
    pairingCode,
    rpcBody: {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'add_checkpoints_batch',
        arguments: {
          groupId,
          checkpoints: [
            { label: 'Beta', shape: 'box', dx: 3, dy: 0, dz: 0 },
            { label: 'Gamma', shape: 'sphere', dx: -3, dy: 2, dz: 0, requireAltitudeMatch: true }
          ]
        }
      }
    }
  });
  const parsedBatch = JSON.parse(rpcBatch.result.content[0].text);
  assert.equal(parsedBatch.mode, 'proposed');
  await respondToProposal(db, { proposalId: parsedBatch.proposal.id, decision: 'accept', user: owner });

  // Agent inspects via list_checkpoint_groups, list_checkpoints, get_checkpoint_progress
  const rpcList = await handleMcpJsonRpc(db, {
    pairingCode,
    rpcBody: {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_checkpoints', arguments: { groupId, limit: 10 } }
    }
  });
  assert.equal(JSON.parse(rpcList.result.content[0].text).total, 3);

  const prog = await getCheckpointProgress(db, { groupId, user: owner });
  assert.equal(prog.group.checkpointCount, 3);

  // Client AR tracker offline retry queue test
  let attempts = 0;
  const tracker = createCheckpointTracker({
    group: { id: groupId, completionMode: 'all_any_order', visibility: 'visible' },
    checkpoints: [{ id: 'c1', label: 'A', shape: 'cylinder', dx: 0, dy: 0, dz: 0, radiusM: 1.5, sortOrder: 0 }],
    debounceMs: 5000,
    syncFn: async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('offline'), { statusCode: 503 });
      return { progress: { passedCheckpointIds: ['c1'], passedCount: 1, requiredCount: 1 } };
    }
  });
  tracker.pushSample({ dx: -3, dz: 0, detectionSource: 'ar_pose' });
  const hit = tracker.pushSample({ dx: 3, dz: 0, detectionSource: 'ar_pose' });
  assert.equal(hit.newlyCrossed.length, 1);
  await tracker.flush();
  assert.ok(tracker.getState().retryCount > 0, 'Failed 503 sync must preserve offline retry queue');
  await tracker.flush();
  assert.equal(tracker.getState().retryCount, 0, 'Retry queue drains on recovery');
  assert.equal(tracker.getState().serverPassedIds.has('c1'), true);
  tracker.destroy();

  // /primitives.md & Worker/Express/api.js parity
  const spec = buildPrimitivesSpecMarkdown();
  assert.ok(spec.includes('### 2.7 Spatial Checkpoints'));
  const workerSrc = fs.readFileSync(path.join(ROOT, 'worker', 'src', 'index.js'), 'utf8');
  const serverSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.mjs'), 'utf8');
  const apiSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'utils', 'api.js'), 'utf8');
  const routeNeedles = [
    { label: 'checkpoint-groups', re: /checkpoint-groups/ },
    { label: 'checkpoints/batch', re: /checkpoints\\?\/batch/ },
    { label: '/cross', re: /\\?\/cross/ },
    { label: '/reset', re: /\\?\/reset/ },
    { label: '/progress', re: /\\?\/progress/ }
  ];
  for (const { label, re } of routeNeedles) {
    assert.ok(re.test(workerSrc), `Worker missing route needle: ${label}`);
    assert.ok(re.test(serverSrc), `Express missing route needle: ${label}`);
    assert.ok(re.test(apiSrc), `api.js missing route needle: ${label}`);
  }
});

test('CP-7: Ring/Spiral/Grid presets, CSV & GeoJSON bulk import/export, parabolic 3D arc & MobileStudio auto-load wiring', () => {
  const volume = {
    centerLat: 37.3382,
    centerLng: -121.8863,
    widthMeters: 20,
    depthMeters: 20,
    heightMeters: 16,
    rotationDeg: 20
  };

  // Ring, Spiral (3D elevated sphere arc!), and serpentine Grid presets
  const ring = generatePresetCheckpoints('ring', { count: 12, parcelVolume: volume, shape: 'gate_plane', oneWay: true });
  assert.equal(ring.length, 12);
  assert.ok(ring.every((c) => validateCheckpointInsideParcel(c, volume).ok && c.oneWay === true));

  const spiral = generatePresetCheckpoints('spiral', { count: 15, parcelVolume: volume, shape: 'sphere' });
  assert.equal(spiral.length, 15);
  assert.ok(spiral.some((c) => c.dy > 2.0), 'Sphere spiral should gently arc upward in 3D');
  assert.ok(spiral.every((c) => validateCheckpointInsideParcel(c, volume).ok));

  const grid = generatePresetCheckpoints('grid', { count: 9, parcelVolume: volume, shape: 'box' });
  assert.equal(grid.length, 9);
  // Row 1 goes left->right, Row 2 reverses right->left (serpentine)
  assert.ok(grid[2].dx > grid[0].dx);
  assert.ok(grid[3].dx === grid[2].dx && grid[5].dx < grid[3].dx);

  // CSV local + clamping test
  const csv = [
    '# Sample comment line',
    'label,shape,dx,dy,dz,radiusM,dwellMs,oneWay,color',
    '"Start Dock",cylinder,-4,0,3,1.5,0,false,#a78bfa',
    'Apex Orb,sphere,1.3,2.2,-1.1,1.35,0,false,#f472b6',
    'Far Gate,gate_plane,999,0,-3,2,500,true,#00f0ff'
  ].join('\n');
  const csvRes = parseBulkCheckpointsText(csv, { parcelVolume: volume });
  assert.equal(csvRes.ok, true);
  assert.equal(csvRes.format, 'csv');
  assert.equal(csvRes.checkpoints.length, 3);
  assert.equal(csvRes.clampedCount, 1);
  assert.equal(csvRes.checkpoints[2].dx, 10);
  assert.equal(csvRes.checkpoints[2].oneWay, true);
  assert.equal(csvRes.checkpoints[1].requireAltitudeMatch, true);

  // GeoJSON Export -> Re-Import round-trip + LineString parsing
  const exported = exportCheckpointsToGeoJson(csvRes.checkpoints, {
    groupName: 'Roundtrip Test',
    parcelId: 'GLAND-TEST',
    parcelVolume: volume
  });
  assert.equal(exported.type, 'FeatureCollection');
  assert.equal(exported.features.length, 3);
  const reimported = parseBulkCheckpointsText(JSON.stringify(exported), { parcelVolume: volume });
  assert.equal(reimported.ok, true);
  assert.equal(reimported.format, 'geojson');
  assert.equal(reimported.checkpoints.length, 3);
  assert.ok(Math.abs(reimported.checkpoints[0].dx - -4) < 0.05);

  const lineGeo = {
    type: 'Feature',
    properties: { name: 'Tour', shape: 'cylinder' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [volume.centerLng, volume.centerLat, 0],
        [volume.centerLng + 0.00003, volume.centerLat + 0.00002, 1.4]
      ]
    }
  };
  const lineRes = parseBulkCheckpointsText(JSON.stringify(lineGeo), { parcelVolume: volume });
  assert.equal(lineRes.ok, true);
  assert.equal(lineRes.checkpoints.length, 2);
  assert.equal(lineRes.checkpoints[1].dy, 1.4);

  // 3D Parabolic ghost arc between ordered Demo 07 gates rises cleanly above midpoint
  const demo07Cps = ACTIVITY_TEMPLATES.find((t) => t.templateId === 'tactile-gravity-pedestal')
    .checkpointGroups[0].checkpoints.map((c, i) => ({ ...c, id: `g${i + 1}` }));
  const hops = computeOrderedGateArcPoints(demo07Cps, {
    parcelRotationDeg: 0,
    passedIds: new Set(['g1']),
    segmentsPerHop: 12,
    gravityLiftM: 0.72
  });
  assert.equal(hops.length, 3);
  assert.equal(hops[0].isActiveHop, true);
  const apexHop = hops[1]; // Gate 2 -> Gate 3 elevated sphere (1.8m comfort height)
  const midPt = apexHop.points[6];
  assert.ok(midPt.y > apexHop.points[0].y && midPt.y > 1.8, `Expected parabolic lift > 1.8m, got ${midPt.y}`);

  // MobileStudio.jsx auto-loads active Land checkpoint course into ARViewportCanvas
  const mobSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'MobileStudio.jsx'), 'utf8');
  assert.ok(mobSrc.includes('api.listCheckpointGroups(arActiveParcelId'));
  assert.ok(mobSrc.includes('activeCheckpointCourse={arCheckpointCourse}'));
  assert.ok(mobSrc.includes('onCheckpointCourseEvent={handleArCheckpointCourseEvent}'));
});
