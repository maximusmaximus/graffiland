import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PLAY_DEMO_SPECS } from '../shared/activityDemoSpecs.mjs';
import { getActivityTemplate } from '../shared/activityTemplates.mjs';
import { createActivityOrPropose } from '../shared/activityBuilderService.mjs';
import {
  DEFAULT_ARMING_TTL_SEC,
  OPEN_DIRECT_MAX_BATCH_CHECKPOINTS,
  OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS,
  addCheckpointsBatchOrPropose,
  createCheckpointGroupOrPropose,
  evaluateConsensusCheckpointGate,
  getCheckpointLeaderboard,
  recordCheckpointCrossing
} from '../shared/checkpointService.mjs';
import { registerPhysicalKeyObject, submitConsensusAttestation } from '../shared/consensusKeyService.mjs';
import { listUserActivityBadges } from '../shared/activityProgressService.mjs';
import {
  exportCheckpointsToJson,
  generatePresetCheckpoints,
  parseBulkCheckpointsText
} from '../client/src/utils/checkpointPresets.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.join(REPO_ROOT, 'worker', 'schema.sql'), 'utf8');

function createSqliteAdapter() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(SCHEMA_SQL);
  return {
    sqlite,
    cleanup() {
      try {
        sqlite.close();
      } catch {
        // ignore
      }
    },
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params) ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    }
  };
}

let seq = 0;
async function seedUser(db, { id, username = '', profilePublic = 1 }) {
  seq += 1;
  const now = new Date().toISOString();
  const wallet = `0x${String(seq).padStart(40, '2')}`;
  await db.run(
    `INSERT OR REPLACE INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?)`,
    [id, `${id}@example.com`, id, username, profilePublic, wallet, now, now]
  );
  return { id, sub: id, email: `${id}@example.com`, name: id, username, walletAddress: wallet };
}

async function seedParcel(
  db,
  { parcelId, ownerSub, widthM = 14, depthM = 14, lat = 39.7285, lng = -121.8375, editMode = 'proposal_required' }
) {
  const now = new Date().toISOString();
  const owner = await seedUser(db, { id: ownerSub, username: ownerSub.replace(/[^a-z0-9]/gi, ''), profilePublic: 1 });
  await db.run(
    `INSERT INTO land_parcels (
      parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
      latest_claimant_address, sculpture_count, updated_at
    ) VALUES (?, '9q9p1', ?, ?, ?, ?, ?, 1, ?)`,
    [parcelId, lat, lng, ownerSub, owner.walletAddress, owner.walletAddress, now]
  );
  await db.run(
    `INSERT INTO land_volumes (
      parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
    ) VALUES (?, ?, ?, ?, ?, 18, ?)`,
    [parcelId, lat, lng, widthM, depthM, now]
  );
  await db.run(
    `INSERT OR REPLACE INTO land_steward_state (
      parcel_id, steward_sub, steward_address, steward_mode, updated_at
    ) VALUES (?, ?, ?, 'owner', ?)`,
    [parcelId, ownerSub, owner.walletAddress, now]
  ).catch(() => {});
  await db.run(
    `INSERT OR REPLACE INTO land_settings (
      parcel_id, owner_sub, owner_address, public_edit_mode, allow_public_triggers, allow_public_links, updated_at
    ) VALUES (?, ?, ?, ?, 1, 1, ?)`,
    [parcelId, ownerSub, owner.walletAddress, editMode, now]
  );
  return owner;
}

test('PDF 06 Physical Key Relay: 15-min arming TTL, shared team relay, unfunded Relay Verified badge fallback & agent 403 block', async () => {
  assert.equal(DEFAULT_ARMING_TTL_SEC, 900);
  const db = createSqliteAdapter();
  try {
    const owner = await seedParcel(db, { parcelId: 'GLAND-PKR1', ownerSub: 'owner-pkr' });
    const alice = await seedUser(db, { id: 'user-alice', username: 'alice' });
    const bob = await seedUser(db, { id: 'user-bob', username: 'bob' });

    const created = await createCheckpointGroupOrPropose(db, {
      parcelId: 'GLAND-PKR1',
      user: owner,
      input: {
        name: 'Perimeter Gate',
        completionMode: 'all_any_order',
        repeatable: true,
        armingTtlSec: 900,
        sharedTeamRelay: false,
        onCompleteActionType: 'unlock_consensus_key',
        checkpoints: [
          { label: 'North', shape: 'cylinder', dx: 0, dz: -4, radiusM: 1.8 },
          { label: 'East', shape: 'cylinder', dx: 4, dz: 2, radiusM: 1.8 },
          { label: 'West', shape: 'cylinder', dx: -4, dz: 2, radiusM: 1.8 }
        ]
      }
    });
    const groupId = created.group.id;
    assert.equal(created.group.armingTtlSec, 900);
    assert.equal(created.group.sharedTeamRelay, false);

    // AI agent blocked from claiming physical consensus checkpoint group
    await assert.rejects(
      () =>
        recordCheckpointCrossing(db, {
          groupId,
          user: { id: 'user-alice' },
          isAgentRequest: true,
          dx: 0,
          dz: -4,
          detectionSource: 'gps'
        }),
      (err) => err?.statusCode === 403 && err?.extra?.code === 'AGENT_PHYSICAL_CHECKPOINT_FORBIDDEN'
    );

    const keyRes = await registerPhysicalKeyObject(db, {
      parcelId: 'GLAND-PKR1',
      user: owner,
      input: {
        name: 'Brass Key Totem',
        requiredCameras: 2,
        sessionWindowSec: 120,
        outcomeType: 'faucet_reward',
        outcomePayload: { rewardLabel: 'Relay Consensus Faucet Drop', rewardAmountEth: 0.002 },
        requiredCheckpointGroupId: groupId
      }
    });
    const keyId = keyRes.keyObject.id;

    // Complete all 3 rings as Alice & Bob with realistic timestamps inside speed cap
    const t0 = Date.now() - 4000;
    const sweepSamples = [
      { dx: 0, dz: -4, detectionSource: 'ar_pose', sampledAt: new Date(t0).toISOString() },
      { dx: 4, dz: 2, detectionSource: 'ar_pose', sampledAt: new Date(t0 + 1500).toISOString() },
      { dx: -4, dz: 2, detectionSource: 'ar_pose', sampledAt: new Date(t0 + 3000).toISOString() }
    ];
    const aliceSweep = await recordCheckpointCrossing(db, { groupId, user: alice, samples: sweepSamples });
    assert.equal(aliceSweep.completedNow, true);

    const gateFresh = await evaluateConsensusCheckpointGate(db, { groupId, actorSub: alice.id });
    assert.equal(gateFresh.armed, true);
    assert.equal(gateFresh.mode, 'solo');
    assert.ok(gateFresh.remainingArmingSec > 850 && gateFresh.remainingArmingSec <= 900);

    // Backdate Alice's completion to 16 minutes ago -> must fail closed with CONSENSUS_CHECKPOINT_GATE_EXPIRED
    const expiredIso = new Date(Date.now() - 960 * 1000).toISOString();
    await db.run('UPDATE checkpoint_user_progress SET completed_at = ? WHERE group_id = ? AND actor_sub = ?', [
      expiredIso,
      groupId,
      alice.id
    ]);
    await assert.rejects(
      () =>
        submitConsensusAttestation(db, {
          keyObjectId: keyId,
          user: alice,
          lat: 39.7285,
          lng: -121.8375,
          visualDHash: 'a4c9f12e88b0317c',
          cameraFingerprint: 'cam-alice-1',
          viewAngleDeg: 0,
          cameraFrames: 3
        }),
      (err) => err?.statusCode === 403 && err?.extra?.code === 'CONSENSUS_CHECKPOINT_GATE_EXPIRED'
    );

    // Enable sharedTeamRelay on a fresh group: Alice sweeps 2 rings, Bob sweeps 1 ring -> scanner arms!
    const teamGroup = await createCheckpointGroupOrPropose(db, {
      parcelId: 'GLAND-PKR1',
      user: owner,
      input: {
        name: 'Team Perimeter Gate',
        completionMode: 'all_any_order',
        armingTtlSec: 900,
        sharedTeamRelay: true,
        onCompleteActionType: 'unlock_consensus_key',
        checkpoints: [
          { label: 'North', shape: 'cylinder', dx: 0, dz: -4, radiusM: 1.8 },
          { label: 'East', shape: 'cylinder', dx: 4, dz: 2, radiusM: 1.8 },
          { label: 'West', shape: 'cylinder', dx: -4, dz: 2, radiusM: 1.8 }
        ]
      }
    });
    const teamGroupId = teamGroup.group.id;
    await recordCheckpointCrossing(db, { groupId: teamGroupId, user: alice, samples: sweepSamples.slice(0, 2) });
    const beforeBob = await evaluateConsensusCheckpointGate(db, { groupId: teamGroupId, actorSub: alice.id });
    assert.equal(beforeBob.armed, false);
    assert.equal(beforeBob.passedCount, 2);

    await recordCheckpointCrossing(db, { groupId: teamGroupId, user: bob, samples: [sweepSamples[2]] });
    const afterBob = await evaluateConsensusCheckpointGate(db, { groupId: teamGroupId, actorSub: alice.id });
    assert.equal(afterBob.armed, true);
    assert.equal(afterBob.mode, 'shared_team_relay');
    assert.equal(afterBob.teamContributorCount, 2);

    // Register consensus key bound to teamGroupId with unfunded Faucet -> dual scan falls back to Relay Verified badge
    const teamKeyRes = await registerPhysicalKeyObject(db, {
      parcelId: 'GLAND-PKR1',
      user: owner,
      input: {
        name: 'Shared Relay Totem',
        requiredCameras: 2,
        sessionWindowSec: 120,
        outcomeType: 'faucet_reward',
        outcomePayload: { rewardLabel: 'Relay Consensus Faucet Drop', rewardAmountEth: 0.002 },
        requiredCheckpointGroupId: teamGroupId
      }
    });
    const attA = await submitConsensusAttestation(db, {
      keyObjectId: teamKeyRes.keyObject.id,
      user: alice,
      lat: 39.7285,
      lng: -121.8375,
      visualDHash: 'a4c9f12e88b0317c',
      cameraFingerprint: 'cam-alice-team',
      viewAngleDeg: 0,
      cameraFrames: 3
    });
    assert.equal(attA.session.attestationCount, 1);

    const attB = await submitConsensusAttestation(db, {
      keyObjectId: teamKeyRes.keyObject.id,
      sessionId: attA.session.id,
      user: bob,
      lat: 39.7285,
      lng: -121.8375,
      visualDHash: 'a4c9e12e88b1317e',
      cameraFingerprint: 'cam-bob-team',
      viewAngleDeg: 75,
      cameraFrames: 3
    });
    assert.equal(attB.consensusReached, true);
    const faucetOut = attB.session?.outcomeResult?.faucetReward;
    assert.equal(faucetOut?.rewardAmountEth, 0);
    assert.equal(faucetOut?.fallbackApplied, true);
    assert.equal(faucetOut?.fallbackBadge, 'Relay Verified');

    const aliceBadges = await listUserActivityBadges(db, { userSub: alice.id });
    assert.ok(aliceBadges.badges.some((b) => b.badgeLabel === 'Relay Verified'));
  } finally {
    db.cleanup();
  }
});

test('PDF 07 Tactile Gravity Pedestal: 1.8m/0.6m comfort Apex Orb, 2D shadow-ring fallback & footprint-scaled timer on deploy', async () => {
  const tpl = getActivityTemplate('tactile-gravity-pedestal');
  const apex = tpl.checkpointGroups[0].checkpoints[2];
  assert.equal(apex.dy, 1.8);
  assert.equal(apex.radiusM, 0.6);

  const db = createSqliteAdapter();
  try {
    const owner = await seedParcel(db, { parcelId: 'GLAND-WIDE28', ownerSub: 'owner-tgp', widthM: 28, depthM: 28 });
    const runner3d = await seedUser(db, { id: 'runner-3d', username: 'skywalker' });
    const runnerGps = await seedUser(db, { id: 'runner-gps', username: 'groundwalker' });

    const deployed = await createActivityOrPropose(db, {
      parcelId: 'GLAND-WIDE28',
      definition: tpl,
      materializePrimitives: true,
      user: owner
    });
    assert.equal(deployed.mode, 'created');
    const groupId = deployed.materialized.checkpointGroups[0];
    const gRow = await db.get('SELECT reset_window_sec FROM land_checkpoint_groups WHERE id = ?', [groupId]);
    assert.equal(Number(gRow.reset_window_sec), 180, 'Expected 90s baseline to scale to 180s on a 28m Land');

    // Simple 1-sphere altitude gate to verify strict 3D AR vs GPS-only 2D ground shadow-ring fallback
    const orbGrp = await createCheckpointGroupOrPropose(db, {
      parcelId: 'GLAND-WIDE28',
      user: owner,
      input: {
        name: 'Apex Comfort Check',
        allowGps2dShadowFallback: true,
        checkpoints: [{ label: 'Apex Orb', shape: 'sphere', dx: 0, dy: 1.8, dz: 0, radiusM: 0.6, requireAltitudeMatch: true }]
      }
    });
    const orbId = orbGrp.group.id;

    // Calibrated AR at dy=0.1m misses the 1.8m orb
    const missAr = await recordCheckpointCrossing(db, {
      groupId: orbId,
      user: runner3d,
      dx: 0,
      dy: 0.1,
      dz: 0,
      detectionSource: 'ar_pose',
      altitudeCalibrated: true
    });
    assert.equal(missAr.completedNow, false);
    assert.equal(missAr.used2dShadowFallback, false);

    // Calibrated AR at dy=1.8m clears cleanly and ranks on IRL leaderboard
    const hitAr = await recordCheckpointCrossing(db, {
      groupId: orbId,
      user: runner3d,
      dx: 0,
      dy: 1.8,
      dz: 0,
      detectionSource: 'ar_pose',
      altitudeCalibrated: true
    });
    assert.equal(hitAr.completedNow, true);
    assert.equal(hitAr.used2dShadowFallback, false);

    // GPS-only uncalibrated phone at dy=0m clears via 2D shadow ring and is excluded from strict IRL leaderboard
    const hitGpsShadow = await recordCheckpointCrossing(db, {
      groupId: orbId,
      user: runnerGps,
      dx: 0,
      dy: 0,
      dz: 0,
      detectionSource: 'gps',
      altitudeCalibrated: false,
      accuracyM: 6
    });
    assert.equal(hitGpsShadow.completedNow, true);
    assert.equal(hitGpsShadow.used2dShadowFallback, true);

    const lb = await getCheckpointLeaderboard(db, { groupId: orbId });
    assert.equal(lb.entries.length, 1);
    assert.equal(lb.entries[0].displayName, '@skywalker');
  } finally {
    db.cleanup();
  }
});

test('PDF 08 Land Circuit Run: Top-10 IRL leaderboard privacy + sim exclusion & open_direct 50/batch + 200-cumulative cap', async () => {
  assert.equal(OPEN_DIRECT_MAX_BATCH_CHECKPOINTS, 50);
  assert.equal(OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS, 200);
  const tpl08 = getActivityTemplate('land-circuit-run');
  assert.equal(tpl08.checkpointGroups[1].resetWindowSec, 60);
  assert.equal(tpl08.checkpointGroups[1].leaderboardEnabled, true);

  const db = createSqliteAdapter();
  try {
    const owner = await seedParcel(db, { parcelId: 'GLAND-OPEN1', ownerSub: 'owner-open', editMode: 'open_direct', widthM: 30, depthM: 30 });
    await seedParcel(db, { parcelId: 'GLAND-REST1', ownerSub: 'owner-rest', editMode: 'restricted' });
    const pubRunner = await seedUser(db, { id: 'run-pub', username: 'neonstride', profilePublic: 1 });
    const privRunner = await seedUser(db, { id: 'run-priv', username: 'secretuser', profilePublic: 0 });
    const contributor = await seedUser(db, { id: 'ext-builder', username: 'builder' });

    const grpRes = await createCheckpointGroupOrPropose(db, {
      parcelId: 'GLAND-OPEN1',
      user: owner,
      input: {
        name: 'Sprint Finish',
        leaderboardEnabled: true,
        presenceMode: 'allow_remote_preview',
        checkpoints: [{ label: 'Pad', shape: 'cylinder', dx: 0, dz: 0, radiusM: 2.0 }]
      }
    });
    const gid = grpRes.group.id;

    await recordCheckpointCrossing(db, { groupId: gid, user: pubRunner, dx: 0, dz: 0, detectionSource: 'gps', altitudeCalibrated: true });
    await recordCheckpointCrossing(db, { groupId: gid, user: privRunner, dx: 0, dz: 0, detectionSource: 'gps', altitudeCalibrated: true });
    // preview_sim completion must be excluded from leaderboard
    await recordCheckpointCrossing(db, { groupId: gid, user: owner, dx: 0, dz: 0, detectionSource: 'preview_sim' });

    const lb = await getCheckpointLeaderboard(db, { groupId: gid });
    assert.equal(lb.total, 2);
    const names = lb.entries.map((e) => e.displayName);
    assert.ok(names.includes('@neonstride'));
    assert.ok(!names.includes('@secretuser'), 'Private profile handle must be anonymized');
    assert.ok(lb.entries.some((e) => e.anonymized && /^Runner #\d+$/.test(e.displayName)));

    // open_direct external cap: 51 in one request routes to checkpoint proposal queue
    const makeBatch = (n, offset = 0) =>
      Array.from({ length: n }, (_, i) => ({
        label: `Gate ${offset + i + 1}`,
        shape: 'cylinder',
        dx: ((i % 10) - 5) * 1.2,
        dz: (Math.floor(i / 10) - 5) * 1.2,
        radiusM: 0.8
      }));

    const overBatch = await addCheckpointsBatchOrPropose(db, {
      groupId: gid,
      user: contributor,
      isAgentRequest: true,
      checkpoints: makeBatch(51)
    });
    assert.equal(overBatch.mode, 'proposed');
    assert.equal(overBatch.routedToQueueReason, 'exceeds_open_direct_batch_cap_50');

    // 4 x 50 = 200 direct checkpoints allowed for external human/agent on open_direct Land
    for (let b = 0; b < 4; b += 1) {
      const okBatch = await addCheckpointsBatchOrPropose(db, {
        groupId: gid,
        user: contributor,
        checkpoints: makeBatch(50, b * 50)
      });
      assert.equal(okBatch.mode, 'created');
      assert.equal(okBatch.externalContributionCount, (b + 1) * 50);
    }

    // 201st checkpoint auto-routes into checkpoint proposal queue
    const overCumulative = await addCheckpointsBatchOrPropose(db, {
      groupId: gid,
      user: contributor,
      checkpoints: makeBatch(1, 200)
    });
    assert.equal(overCumulative.mode, 'proposed');
    assert.equal(overCumulative.routedToQueueReason, 'exceeds_open_direct_cumulative_cap_200');

    // restricted Land blocks external group creation with 403
    await assert.rejects(
      () =>
        createCheckpointGroupOrPropose(db, {
          parcelId: 'GLAND-REST1',
          user: contributor,
          input: { name: 'Blocked Course', checkpoints: makeBatch(1) }
        }),
      (err) => err?.statusCode === 403 && err?.extra?.code === 'PUBLIC_EDITING_RESTRICTED'
    );
  } finally {
    db.cleanup();
  }
});

test('Preset generators (square/ring/spiral/grid), JSON export round-trip, 8/8 live demos & 0035 schema mirroring', () => {
  const vol = { widthMeters: 14, depthMeters: 14, heightMeters: 18 };
  const sq = generatePresetCheckpoints('square', { parcelVolume: vol });
  assert.equal(sq.length, 4);
  const ring = generatePresetCheckpoints('ring', { count: 12, parcelVolume: vol });
  const spiral = generatePresetCheckpoints('spiral', { count: 24, parcelVolume: vol });
  const grid = generatePresetCheckpoints('grid', { count: 16, parcelVolume: vol });
  assert.equal(ring.length, 12);
  assert.equal(spiral.length, 24);
  assert.equal(grid.length, 16);

  const exportedJson = exportCheckpointsToJson(sq, { groupName: 'Square Relay', parcelId: 'GLAND-SQ1' });
  assert.equal(exportedJson.schemaVersion, 'spray-checkpoints-v1');
  const reparsed = parseBulkCheckpointsText(JSON.stringify(exportedJson), { parcelVolume: vol });
  assert.equal(reparsed.ok, true);
  assert.equal(reparsed.format, 'json');
  assert.equal(reparsed.checkpoints.length, 4);

  // All 8 canonical /play/<slug> demos live
  assert.equal(PLAY_DEMO_SPECS.length, 8);
  assert.equal(PLAY_DEMO_SPECS.every((d) => d.sandboxReady === true), true);

  // Zero dangerouslySetInnerHTML & zero "Virtual Land" in new demo component
  const advSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'client', 'src', 'components', 'play', 'AdvancedCheckpointDemos.jsx'),
    'utf8'
  );
  assert.equal(advSrc.includes('dangerouslySetInnerHTML'), false);
  assert.equal(/virtual\s+land/i.test(advSrc), false);
  assert.equal(/ghost\s+runner/i.test(advSrc), false);

  const pageSrc = fs.readFileSync(
    path.join(REPO_ROOT, 'client', 'src', 'components', 'play', 'PlayDemosPage.jsx'),
    'utf8'
  );
  for (const sym of ['PhysicalKeyRelayDemo', 'TactileGravityPedestalDemo', 'LandCircuitRunDemo']) {
    assert.ok(pageSrc.includes(sym), `PlayDemosPage must wire ${sym}`);
  }

  const modalSrc = fs.readFileSync(path.join(REPO_ROOT, 'client', 'src', 'components', 'CheckpointsModal.jsx'), 'utf8');
  assert.ok(modalSrc.includes('value="square"'), 'CheckpointsModal must include 4-Corner Square preset');
  assert.ok(modalSrc.includes('Export JSON'), 'CheckpointsModal must expose Export JSON');
  assert.ok(modalSrc.includes('Import JSON'), 'CheckpointsModal must expose Import JSON');
  assert.equal(modalSrc.includes('Export GeoJSON'), false, 'CheckpointsModal UI should stay JSON-only');
  assert.equal(modalSrc.includes('Import CSV'), false, 'CheckpointsModal UI should stay JSON-only');

  // 0035 migration mirrored everywhere
  const mig0035 = fs.readFileSync(
    path.join(REPO_ROOT, 'worker', 'migrations', '0035_checkpoint_gate_enhancements.sql'),
    'utf8'
  );
  const schema = fs.readFileSync(path.join(REPO_ROOT, 'worker', 'schema.sql'), 'utf8');
  const serverDb = fs.readFileSync(path.join(REPO_ROOT, 'server', 'db.mjs'), 'utf8');
  const canary = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'cd-canary.yml'), 'utf8');
  for (const tbl of ['checkpoint_group_options', 'checkpoint_circuit_leaderboard', 'checkpoint_external_contributions']) {
    assert.ok(mig0035.includes(tbl));
    assert.ok(schema.includes(tbl));
    assert.ok(serverDb.includes(tbl));
  }
  assert.ok(canary.includes('0023_spatial_checkpoints.sql'));
  assert.ok(canary.includes('0035_checkpoint_gate_enhancements.sql'));
});
