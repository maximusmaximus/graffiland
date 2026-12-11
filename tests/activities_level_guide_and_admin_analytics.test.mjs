import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parsePlayLocation } from '../shared/activityDemoSpecs.mjs';
import { CUSTOM_LEVEL_EXAMPLE, buildActivityGuideMarkdown } from '../shared/activityGuideDoc.mjs';
import { inspectLandActivitySpace, validateActivityForParcel } from '../shared/activitySpaceService.mjs';
import { createActivityOrPropose } from '../shared/activityBuilderService.mjs';
import { recordCheckpointCrossing } from '../shared/checkpointService.mjs';
import { fireTrigger } from '../shared/triggerService.mjs';
import { awardActivityBadge } from '../shared/activityProgressService.mjs';
import { getAdminActivityAnalytics, getAdminLandActivityDetail } from '../shared/adminActivityAnalytics.mjs';
import { ALLOWED_TELEMETRY_EVENTS } from '../shared/telemetryService.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';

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
async function seedUser(db, { id, username = '' }) {
  seq += 1;
  const now = new Date().toISOString();
  const wallet = `0x${String(seq).padStart(40, 'a')}`;
  await db.run(
    `INSERT OR REPLACE INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, 1, ?, '{}', ?, ?)`,
    [id, `${id}@example.com`, id, username || id, wallet, now, now]
  );
  return { id, sub: id, email: `${id}@example.com`, name: id, username: username || id, walletAddress: wallet };
}

async function seedParcel(
  db,
  { parcelId, ownerSub, customName = '', widthM = 14, depthM = 14, lat = 39.7285, lng = -121.8375, editMode = 'proposal_required', frozen = 0 }
) {
  const now = new Date().toISOString();
  const owner = await seedUser(db, { id: ownerSub });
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
      parcel_id, owner_sub, owner_address, public_edit_mode, freeze_placements, allow_public_triggers, allow_public_links, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 1, ?)`,
    [parcelId, ownerSub, owner.walletAddress, editMode, frozen, now]
  );
  if (customName) {
    await db.run(
      `INSERT OR REPLACE INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [parcelId, ownerSub, owner.walletAddress, customName, now]
    );
  }
  return owner;
}

async function seedSculpture(db, { id, parcelId, owner, title = 'Relic Statue', lat = 39.7285, lng = -121.8375, hidden = 0 }) {
  const now = new Date().toISOString();
  seq += 1;
  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json, proof_hash,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash, royalty_receiver,
      hidden, terms_accepted_version, created_at
    ) VALUES (?, ?, 'prop', ?, ?, ?, ?, ?, ?, ?, '9q9p1', '[]', 120, 80, '{}', ?, 'cidm', 'cid3', 'cidi', 'https://spray.land',
      46630, 'Robinhood Testnet', '0x1111111111111111111111111111111111111111', ?, ?, ?, ?, '1.0', ?)`,
    [id, title, owner.id, owner.name, owner.email, owner.walletAddress, lat, lng, parcelId, `proof_${seq}`, String(seq), `0xtx${seq}`, owner.walletAddress, hidden, now]
  );
}

test('inspectLandActivitySpace returns volume, local piece coords, open spots, governance paths & quotas', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = await seedParcel(db, { parcelId: 'GLAND-SPACE1', ownerSub: 'own-1', customName: 'Courtyard Plaza', widthM: 28, depthM: 28 });
    const guest = await seedUser(db, { id: 'guest-1', username: 'guestbuilder' });
    await seedSculpture(db, { id: 'sc-statue-1', parcelId: 'GLAND-SPACE1', owner, title: 'Bronze Dragon' });
    await seedParcel(db, { parcelId: 'GLAND-FROZ1', ownerSub: 'own-2', frozen: 1, editMode: 'open_direct' });
    await seedParcel(db, { parcelId: 'GLAND-OPEN-SP', ownerSub: 'own-3', editMode: 'open_direct' });

    const ownerView = await inspectLandActivitySpace(db, { parcelId: 'GLAND-SPACE1', user: owner });
    assert.equal(ownerView.displayName, 'Courtyard Plaza');
    assert.equal(ownerView.volume.widthMeters, 28);
    assert.equal(ownerView.volume.floorAreaSqM, 784);
    assert.equal(ownerView.volume.hasOpenFloorSpace, true);
    assert.equal(ownerView.piecesCount, 1);
    assert.equal(ownerView.pieces[0].sculptureId, 'sc-statue-1');
    assert.equal(ownerView.pieces[0].title, 'Bronze Dragon');
    assert.ok(ownerView.suggestedOpenSpots.length >= 1);
    assert.equal(ownerView.recommendedTimersSec.trajectoryBaseline90, 180);
    assert.equal(ownerView.governance.expectedApprovalPath, 'direct_publish');

    // Paired agent on default proposal_required Land routes to landholder approval queue
    const agentView = await inspectLandActivitySpace(db, {
      parcelId: 'GLAND-SPACE1',
      user: owner,
      isAgentRequest: true
    });
    assert.equal(agentView.callerRole, 'ai_agent');
    assert.equal(agentView.governance.expectedApprovalPath, 'proposal_queue_landholder');

    const frozenView = await inspectLandActivitySpace(db, { parcelId: 'GLAND-FROZ1', user: guest, isAgentRequest: true });
    assert.equal(frozenView.governance.expectedApprovalPath, 'blocked_frozen');

    const openView = await inspectLandActivitySpace(db, { parcelId: 'GLAND-OPEN-SP', user: guest, isAgentRequest: true });
    assert.equal(openView.governance.expectedApprovalPath, 'open_direct_with_checkpoint_cap');
    assert.equal(openView.quotas.openDirectExternalBatchCap, 50);
    assert.equal(openView.quotas.callerExternalCheckpointsRemaining, 200);
  } finally {
    db.cleanup();
  }
});

test('validateActivityForParcel verifies sculpture bindings + bounds & createActivityOrPropose enforces open_direct 50/200 cap + frozen check', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = await seedParcel(db, { parcelId: 'GLAND-LVL1', ownerSub: 'own-lvl', widthM: 14, depthM: 14, editMode: 'open_direct' });
    const otherOwner = await seedParcel(db, { parcelId: 'GLAND-OTHER', ownerSub: 'own-other' });
    await seedParcel(db, { parcelId: 'GLAND-FROZ2', ownerSub: 'own-froz', editMode: 'open_direct', frozen: 1 });
    const agentUser = await seedUser(db, { id: 'agent-builder', username: 'levelbot' });

    await seedSculpture(db, { id: 'sc-ok', parcelId: 'GLAND-LVL1', owner });
    await seedSculpture(db, { id: 'sc-wrong-land', parcelId: 'GLAND-OTHER', owner: otherOwner });
    await seedSculpture(db, { id: 'sc-hidden', parcelId: 'GLAND-LVL1', owner, hidden: 1 });

    const validDef = JSON.parse(JSON.stringify(CUSTOM_LEVEL_EXAMPLE).replaceAll('SCULPTURE_ID_FROM_PREFLIGHT', 'sc-ok'));
    const okRes = await validateActivityForParcel(db, { parcelId: 'GLAND-LVL1', definition: validDef });
    assert.equal(okRes.valid, true, `Expected valid custom level, got errors: ${okRes.errors.join('; ')}`);
    assert.equal(okRes.totalInlineCheckpoints, 4);

    // Reject missing, cross-land, hidden sculptures & out-of-bounds checkpoints
    const badMissing = JSON.parse(JSON.stringify(CUSTOM_LEVEL_EXAMPLE).replaceAll('SCULPTURE_ID_FROM_PREFLIGHT', 'sc-nope'));
    assert.equal((await validateActivityForParcel(db, { parcelId: 'GLAND-LVL1', definition: badMissing })).valid, false);

    const badCross = JSON.parse(JSON.stringify(CUSTOM_LEVEL_EXAMPLE).replaceAll('SCULPTURE_ID_FROM_PREFLIGHT', 'sc-wrong-land'));
    assert.equal((await validateActivityForParcel(db, { parcelId: 'GLAND-LVL1', definition: badCross })).valid, false);

    const badHidden = JSON.parse(JSON.stringify(CUSTOM_LEVEL_EXAMPLE).replaceAll('SCULPTURE_ID_FROM_PREFLIGHT', 'sc-hidden'));
    assert.equal((await validateActivityForParcel(db, { parcelId: 'GLAND-LVL1', definition: badHidden })).valid, false);

    const badBounds = JSON.parse(JSON.stringify(validDef));
    badBounds.checkpointGroups[0].checkpoints[0].dx = 42;
    const boundsRes = await validateActivityForParcel(db, { parcelId: 'GLAND-LVL1', definition: badBounds });
    assert.equal(boundsRes.valid, false);
    assert.ok(boundsRes.errors.some((e) => /outside Land width bounds/i.test(e)));

    // proposeOnly: true queues even on open_direct Land for human verification
    const previewProp = await createActivityOrPropose(db, {
      parcelId: 'GLAND-LVL1',
      definition: validDef,
      proposeOnly: true,
      user: agentUser,
      isAgentRequest: true
    });
    assert.equal(previewProp.mode, 'proposed');

    // 51 inline checkpoints on open_direct via create_activity auto-routes to approval queue
    const over50Def = {
      schemaVersion: 'spray-activity-v1',
      templateId: 'custom',
      title: 'Giant 51-Gate Maze',
      category: 'custom',
      difficulty: 'advanced',
      checkpointGroups: [
        {
          name: 'Maze Stage',
          checkpoints: Array.from({ length: 51 }, (_, i) => ({
            label: `M${i + 1}`,
            shape: 'cylinder',
            dx: ((i % 9) - 4) * 1.1,
            dz: (Math.floor(i / 9) - 3) * 1.1,
            radiusM: 0.7
          }))
        }
      ]
    };
    const overRes = await createActivityOrPropose(db, {
      parcelId: 'GLAND-LVL1',
      definition: over50Def,
      user: agentUser,
      isAgentRequest: true
    });
    assert.equal(overRes.mode, 'proposed');
    assert.equal(overRes.routedToQueueReason, 'exceeds_open_direct_batch_cap_50');

    // Direct deploy with 4 inline checkpoints on open_direct succeeds and tracks cumulative count
    const created = await createActivityOrPropose(db, {
      parcelId: 'GLAND-LVL1',
      definition: validDef,
      user: agentUser,
      isAgentRequest: true
    });
    assert.equal(created.mode, 'created');
    assert.equal(created.externalContributionCount, 4);
    assert.equal(created.materialized.triggers.length, 2);
    assert.equal(created.materialized.links.length, 1);
    assert.equal(created.materialized.checkpointGroups.length, 2);

    // Frozen Land blocks external actor with 403
    await assert.rejects(
      () =>
        createActivityOrPropose(db, {
          parcelId: 'GLAND-FROZ2',
          definition: { title: 'Blocked', category: 'custom', triggers: [{ name: 'Tap', triggerType: 'press_tap', actionType: 'notify' }] },
          user: agentUser,
          isAgentRequest: true
        }),
      (err) => err?.statusCode === 403 && err?.extra?.code === 'LAND_PLACEMENTS_FROZEN'
    );
  } finally {
    db.cleanup();
  }
});

test('getAdminActivityAnalytics & getAdminLandActivityDetail report adoption, custom vs template, per-Land usage, /play funnel & events', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = await seedParcel(db, { parcelId: 'GLAND-ADM1', ownerSub: 'own-adm', customName: 'Arcade Corner', editMode: 'open_direct' });
    const player = await seedUser(db, { id: 'player-adm', username: 'arcadefan' });
    const agent = await seedUser(db, { id: 'agent-adm', username: 'architectbot' });
    await seedSculpture(db, { id: 'sc-adm', parcelId: 'GLAND-ADM1', owner });

    const def = JSON.parse(JSON.stringify(CUSTOM_LEVEL_EXAMPLE).replaceAll('SCULPTURE_ID_FROM_PREFLIGHT', 'sc-adm'));
    const created = await createActivityOrPropose(db, {
      parcelId: 'GLAND-ADM1',
      definition: def,
      user: agent,
      isAgentRequest: true
    });
    assert.equal(created.mode, 'created');

    // Fire the public plaque trigger & clear a one-gate checkpoint
    await fireTrigger(db, { triggerId: created.materialized.triggers[0], user: player });
    const mini = await createActivityOrPropose(db, {
      parcelId: 'GLAND-ADM1',
      definition: {
        title: 'Quick Ring',
        templateId: 'land-circuit-run',
        category: 'checkpoint_course',
        difficulty: 'advanced',
        checkpointGroups: [{ name: 'Solo Ring', checkpoints: [{ label: 'R1', shape: 'cylinder', dx: 0, dz: 0, radiusM: 2 }] }]
      },
      user: owner
    });
    await recordCheckpointCrossing(db, {
      groupId: mini.materialized.checkpointGroups[0],
      user: player,
      dx: 0,
      dz: 0,
      detectionSource: 'ar_pose',
      altitudeCalibrated: true
    });
    await awardActivityBadge(db, {
      userSub: player.id,
      activityId: created.activity.id,
      parcelId: 'GLAND-ADM1',
      templateId: 'custom',
      badgeLabel: 'Courtyard Champion',
      verifiedIrl: true
    });

    // Seed zero-PII /play demo telemetry event
    const nowMs = Date.now();
    await db.run(
      `INSERT INTO client_telemetry_events (id, session_id, event_name, from_state, to_state, props_json, ts_ms, created_at)
       VALUES ('te_1', 's1', 'play_demo_event', 'demo_view', 'land-circuit-run', '{}', ?, ?),
              ('te_2', 's1', 'play_demo_event', 'copy_agent_prompt', 'land-circuit-run', '{}', ?, ?)`,
      [nowMs, new Date(nowMs).toISOString(), nowMs, new Date(nowMs).toISOString()]
    );

    const analytics = await getAdminActivityAnalytics(db, { sinceHours: 24 });
    assert.equal(analytics.kpis.activeActivities, 2);
    assert.equal(analytics.kpis.customActivities, 1);
    assert.equal(analytics.kpis.templateActivities, 1);
    assert.equal(analytics.kpis.landsWithAnyFeature, 1);
    assert.equal(analytics.kpis.triggersCount, 2);
    assert.equal(analytics.kpis.totalTriggerFires, 1);
    assert.equal(analytics.kpis.linksCount, 1);
    assert.equal(analytics.kpis.checkpointGroupsCount, 3);
    assert.equal(analytics.kpis.totalCheckpointsCount, 5);
    assert.equal(analytics.kpis.checkpointCompletionsIrl, 1);
    assert.equal(analytics.kpis.badgesEarnedTotal, 1);
    assert.equal(analytics.kpis.playDemoEventsWindow, 2);
    assert.ok(analytics.recentEvents.length >= 3, 'Expected activity_created, trigger_fired & checkpoint_group_completed events');

    const circuitFunnel = analytics.playDemoFunnel.find((f) => f.slug === 'land-circuit-run');
    assert.equal(circuitFunnel.views, 1);
    assert.equal(circuitFunnel.promptCopies, 1);

    // Search & filter checks
    const customOnly = await getAdminActivityAnalytics(db, { feature: 'custom', query: 'arcade' });
    assert.equal(customOnly.lands.total, 1);
    assert.equal(customOnly.lands.items[0].parcelId, 'GLAND-ADM1');
    assert.equal(customOnly.lands.items[0].agentItems > 0, true);
    assert.equal(customOnly.lands.items[0].humanItems > 0, true);

    const emptyFilter = await getAdminActivityAnalytics(db, { feature: 'consensus_keys' });
    assert.equal(emptyFilter.lands.total, 0);

    // Per-Land detail drawer payload
    const detail = await getAdminLandActivityDetail(db, 'GLAND-ADM1');
    assert.equal(detail.parcel.displayName, 'Arcade Corner');
    assert.equal(detail.activities.length, 2);
    assert.equal(detail.checkpointGroups.length, 3);
    assert.equal(detail.triggers.length, 2);
    assert.equal(detail.links.length, 1);
    assert.equal(detail.badgesSummary.length, 1);
    assert.equal(detail.badgesSummary[0].badge_label, 'Courtyard Champion');
  } finally {
    db.cleanup();
  }
});

test('Guide doc stays synced, /play/guide parses, MCP exposes 74 tools & new UI avoids unsafe patterns', () => {
  assert.equal(parsePlayLocation({ pathname: '/play/guide' }).isGuide, true);
  assert.equal(parsePlayLocation({ pathname: '/play/guide/' }).isPlay, true);
  assert.equal(ALLOWED_TELEMETRY_EVENTS.has('play_demo_event'), true);
  assert.equal(MCP_TOOLS.length, 74);
  assert.ok(MCP_TOOLS.some((t) => t.name === 'inspect_land_activity_space'));

  const diskGuide = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ACTIVITY_LEVEL_BUILDER_GUIDE.md'), 'utf8');
  assert.equal(diskGuide.replace(/\r\n/g, '\n'), buildActivityGuideMarkdown().replace(/\r\n/g, '\n'));

  for (const rel of [
    'client/src/components/play/PlayGuideView.jsx',
    'client/src/admin/AdminActivitiesTab.jsx'
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(src.includes('dangerouslySetInnerHTML'), false, `${rel} must not use dangerouslySetInnerHTML`);
    assert.equal(/virtual\s+land/i.test(src), false, `${rel} must not use forbidden wording`);
  }

  const adminSrc = fs.readFileSync(path.join(REPO_ROOT, 'client/src/admin/AdminActivitiesTab.jsx'), 'utf8');
  assert.ok(adminSrc.includes('slice(0, 3)') && adminSrc.includes('slice(-4)'), 'AdminActivitiesTab must format wallet addresses as 0x7...9a2F');
});
