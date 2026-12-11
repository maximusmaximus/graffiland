import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  PLAY_DEMO_SPECS,
  buildAgentDeployPrompt,
  buildCliDeployCommand,
  computeScaledTimerSec,
  getPlayDemoSpec,
  parsePlayLocation
} from '../shared/activityDemoSpecs.mjs';
import { getActivityTemplate } from '../shared/activityTemplates.mjs';
import { createActivityOrPropose, getActivityById } from '../shared/activityBuilderService.mjs';
import { fireTrigger } from '../shared/triggerService.mjs';
import { listLinks } from '../shared/linkService.mjs';
import {
  evaluateParcelChatCommand,
  listUserActivityBadges,
  recordUserActivityInteraction,
  resolveEffectiveActivityReward
} from '../shared/activityProgressService.mjs';
import { createProposal, listProposals, respondToProposal } from '../shared/proposalQueueService.mjs';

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

let scSeq = 0;
async function seedParcel(db, { parcelId, ownerSub, lat = 39.7285, lng = -121.8375, editMode = 'proposal_required' }) {
  const now = new Date().toISOString();
  scSeq += 1;
  const wallet = `0x${String(scSeq).padStart(40, '1')}`;
  await db.run(
    `INSERT OR IGNORE INTO users (id, email, name, username, wallet_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [ownerSub, `${ownerSub}@example.com`, ownerSub, ownerSub.replace(/[^a-z0-9]/gi, '').slice(0, 18), wallet, now]
  );
  await db.run(
    `INSERT INTO land_parcels (
      parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address,
      latest_claimant_address, sculpture_count, updated_at
    ) VALUES (?, '9q9p1', ?, ?, ?, ?, ?, 1, ?)`,
    [parcelId, lat, lng, ownerSub, wallet, wallet, now]
  );
  await db.run(
    `INSERT INTO land_volumes (
      parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, updated_at
    ) VALUES (?, ?, ?, 14, 14, 18, ?)`,
    [parcelId, lat, lng, now]
  );
  await db.run(
    `INSERT OR REPLACE INTO land_steward_state (
      parcel_id, steward_sub, steward_address, steward_mode, updated_at
    ) VALUES (?, ?, ?, 'owner', ?)`,
    [parcelId, ownerSub, wallet, now]
  ).catch(() => {});
  await db.run(
    `INSERT OR REPLACE INTO land_settings (
      parcel_id, owner_sub, owner_address, public_edit_mode, allow_public_triggers, allow_public_links, updated_at
    ) VALUES (?, ?, ?, ?, 1, 1, ?)`,
    [parcelId, ownerSub, wallet, editMode, now]
  );
}

test('PLAY_DEMO_SPECS exposes all 8 canonical /play/<slug> routes, scaled timers, and agent prompt helpers', () => {
  assert.equal(PLAY_DEMO_SPECS.length, 8);
  assert.deepEqual(
    PLAY_DEMO_SPECS.filter((d) => d.sandboxReady).map((d) => d.num),
    ['01', '02', '03', '04', '05', '06', '07', '08']
  );
  assert.deepEqual(
    PLAY_DEMO_SPECS.filter((d) => d.requiresCheckpointsEngine).map((d) => d.num),
    ['06', '07', '08']
  );
  assert.equal(parsePlayLocation({ pathname: '/play' }).isHub, true);
  assert.equal(parsePlayLocation({ pathname: '/play/hidden-signal-hunt/' }).spec?.num, '01');
  assert.equal(parsePlayLocation({ pathname: '/play/unknown-game' }).spec, null);
  assert.equal(parsePlayLocation({ pathname: '/dao' }).isPlay, false);

  assert.equal(computeScaledTimerSec(14, 90), 90);
  assert.equal(computeScaledTimerSec(28, 90), 180);
  assert.equal(computeScaledTimerSec(2, 90), 45);
  assert.equal(computeScaledTimerSec(100, 90), 300);

  const spec04 = getPlayDemoSpec('secret-phrase-vault');
  const prompt = buildAgentDeployPrompt({ spec: spec04, parcelId: 'GLAND-DEMO1' });
  assert.match(prompt, /create_activity/);
  assert.match(prompt, /GLAND-DEMO1/);
  assert.match(prompt, /never attempt to self-approve/i);
  assert.match(buildCliDeployCommand({ spec: spec04, parcelId: 'GLAND-DEMO1' }), /--template secret-phrase-vault/);
});

test('PDF 01 Hidden Signal Hunt: 6m default, custom N/E offset pin, GPS drift cushion, agent block & server-side hidden link unlock', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = { id: 'owner_01', username: 'owner01' };
    const visitor = { id: 'visitor_01', username: 'visitor01' };
    await seedParcel(db, { parcelId: 'GLAND-HUNT01', ownerSub: owner.id, lat: 39.7285, lng: -121.8375 });

    const tpl = JSON.parse(JSON.stringify(getActivityTemplate('hidden-signal-hunt')));
    const proxTpl = tpl.triggers.find((t) => t.triggerType === 'proximity_enter');
    assert.equal(proxTpl.proximityRadiusM, 6);
    assert.equal(proxTpl.offsetNorthM, 3);
    proxTpl.offsetNorthM = 12;
    proxTpl.proximityRadiusM = 6;
    tpl.links[0].targetUrl = 'https://example.com/secret-zine';

    const created = await createActivityOrPropose(db, {
      parcelId: 'GLAND-HUNT01',
      definition: tpl,
      user: owner
    });
    assert.equal(created.mode, 'created');
    const proxId = created.materialized.triggers[1];

    // Stored activity definition scrubs hidden targetUrl
    assert.equal(created.activity.definition.links[0].targetUrl, '');

    // Before unlock, visitor cannot see hidden Link
    const before = await listLinks(db, { parcelId: 'GLAND-HUNT01', user: visitor });
    assert.equal(before.links.length, 0);
    assert.equal(before.hiddenCount, 1);

    // AI agent cannot satisfy live GPS proximity trigger
    await assert.rejects(
      () => fireTrigger(db, { triggerId: proxId, user: visitor, isAgentRequest: true, lat: 39.728608, lng: -121.8375 }),
      (err) => err?.extra?.code === 'AGENT_PROXIMITY_FORBIDDEN'
    );

    // At Land center (12m south of pin), strict accuracy fails (12m > 6m)
    await assert.rejects(
      () => fireTrigger(db, { triggerId: proxId, user: visitor, lat: 39.7285, lng: -121.8375, accuracy: 5 }),
      (err) => err?.extra?.code === 'OUT_OF_PROXIMITY'
    );

    // Standing right on the shifted 12m North pin unlocks and persists server-side for visitor only
    const shiftedLat = 39.7285 + 12 / 111320;
    const fired = await fireTrigger(db, { triggerId: proxId, user: visitor, lat: shiftedLat, lng: -121.8375, accuracy: 18 });
    assert.equal(fired.fired, true);
    assert.equal(fired.gpsDriftWarning, true);
    assert.equal(fired.outcome.revealedLinks.length, 1);
    assert.equal(fired.outcome.revealedLinks[0].targetUrl, 'https://example.com/secret-zine');

    const afterVisitor = await listLinks(db, { parcelId: 'GLAND-HUNT01', user: visitor });
    assert.equal(afterVisitor.links.length, 1);
    const afterStranger = await listLinks(db, { parcelId: 'GLAND-HUNT01', user: { id: 'stranger_01' } });
    assert.equal(afterStranger.links.length, 0);

    // Owner testMode fires remotely without throwing OUT_OF_PROXIMITY
    const sim = await fireTrigger(db, { triggerId: proxId, user: owner, testMode: true });
    assert.equal(sim.testMode, true);
  } finally {
    db.cleanup();
  }
});

test('PDF 02 Block Collector: amber theme, face-anchored N stamps, deduplication, sequential toggle & IRL Profile badge shelf', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = { id: 'owner_02', username: 'owner02' };
    const player = { id: 'player_02', username: 'player02' };
    await seedParcel(db, { parcelId: 'GLAND-STAMP02', ownerSub: owner.id, lat: 39.7285, lng: -121.8375 });

    const tpl = JSON.parse(JSON.stringify(getActivityTemplate('block-collector')));
    assert.equal(tpl.interfaceHints.hudTheme, 'amber');
    assert.equal(tpl.triggers[0].surfaceAttachment.face, 'north');
    assert.equal(tpl.triggers[2].surfaceAttachment.face, 'top');
    tpl.options.requireSequentialStamps = true;
    tpl.options.replayablePerVisit = true;
    tpl.triggers.push({
      name: 'Stamp #4 — West Alley',
      triggerType: 'press_tap',
      targetType: 'land',
      surfaceAttachment: { face: 'west', shapeAnchor: 'land' },
      actionType: 'notify',
      actionPayload: { message: 'West Alley Stamp collected!' }
    });

    const created = await createActivityOrPropose(db, { parcelId: 'GLAND-STAMP02', definition: tpl, user: owner });
    const actId = created.activity.id;
    const tIds = created.materialized.triggers;
    assert.equal(tIds.length, 4);

    // Remote player blocked from collecting live stamp
    await assert.rejects(
      () => recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[0], lat: 40.0, lng: -121.0 }),
      (err) => err?.extra?.code === 'ON_LAND_PRESENCE_REQUIRED'
    );

    // Sequential mode rejects tapping Stamp #3 first
    await assert.rejects(
      () => recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[2], lat: 39.7285, lng: -121.8375 }),
      (err) => err?.extra?.code === 'STAMP_OUT_OF_ORDER'
    );

    // Collect 1 → 1 (duplicate deduplicated) → 2 → 3 → 4 IRL
    const s1 = await recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[0], lat: 39.7285, lng: -121.8375 });
    assert.equal(s1.collectedCount, 1);
    assert.equal(s1.totalStamps, 4);
    const s1Dup = await recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[0], lat: 39.7285, lng: -121.8375 });
    assert.equal(s1Dup.duplicateStamp, true);
    assert.equal(s1Dup.collectedCount, 1);
    await recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[1], lat: 39.7285, lng: -121.8375 });
    await recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[2], lat: 39.7285, lng: -121.8375 });
    const s4 = await recordUserActivityInteraction(db, { activityId: actId, user: player, triggerId: tIds[3], lat: 39.7285, lng: -121.8375 });
    assert.equal(s4.completed, true);
    assert.equal(s4.badgeAwarded?.badgeLabel, 'Block Collector');

    // Owner testMode never awards a real badge
    const ownerSim = await recordUserActivityInteraction(db, { activityId: actId, user: owner, triggerId: tIds[0], testMode: true });
    assert.equal(ownerSim.testMode, true);
    assert.equal(ownerSim.badgeAwarded, null);

    const shelf = await listUserActivityBadges(db, { userSub: player.id });
    assert.equal(shelf.total, 1);
    assert.equal(shelf.badges[0].awardCount, 1);
  } finally {
    db.cleanup();
  }
});

test('PDF 03 Portal Hop requires real destination parcel and enforces consensual cross-Land return leg', async () => {
  const db = createSqliteAdapter();
  try {
    const ownerA = { id: 'owner_a', username: 'ownera' };
    const ownerB = { id: 'owner_b', username: 'ownerb' };
    await seedParcel(db, { parcelId: 'GLAND-PORTA03', ownerSub: ownerA.id });
    await seedParcel(db, { parcelId: 'GLAND-PORTB03', ownerSub: ownerB.id });

    const baseTpl = JSON.parse(JSON.stringify(getActivityTemplate('cross-land-portal-hop')));
    assert.equal(baseTpl.links[0].targetParcelId, '');

    await assert.rejects(
      () => createActivityOrPropose(db, { parcelId: 'GLAND-PORTA03', definition: baseTpl, user: ownerA }),
      (err) => err?.extra?.code === 'TARGET_PARCEL_REQUIRED'
    );

    baseTpl.links[0].targetParcelId = 'GLAND-PORTA03';
    await assert.rejects(
      () => createActivityOrPropose(db, { parcelId: 'GLAND-PORTA03', definition: baseTpl, user: ownerA }),
      (err) => err?.extra?.code === 'SELF_PORTAL_FORBIDDEN'
    );

    baseTpl.links[0].targetParcelId = 'GLAND-PORTB03';
    baseTpl.transports[0].targetParcelId = 'GLAND-PORTB03';
    const created = await createActivityOrPropose(db, { parcelId: 'GLAND-PORTA03', definition: baseTpl, user: ownerA });
    assert.equal(created.mode, 'created');
    assert.equal(created.returnPortalStatus, 'pending_target_approval');
    assert.ok(created.returnProposalId);

    const linkBefore = await db.get('SELECT direction FROM entity_links WHERE id = ?', [created.materialized.links[0]]);
    assert.equal(linkBefore.direction, 'send');

    // AI agent cannot accept Land B's return-leg proposal
    await assert.rejects(
      () => respondToProposal(db, { proposalId: created.returnProposalId, decision: 'accept', user: ownerB, isAgentRequest: true }),
      (err) => err?.extra?.code === 'AGENT_APPROVAL_FORBIDDEN'
    );

    // Human Land B owner accepts -> upgrades outgoing A -> B link to bidirectional
    await respondToProposal(db, { proposalId: created.returnProposalId, decision: 'accept', user: ownerB });
    const linkAfter = await db.get('SELECT direction FROM entity_links WHERE id = ?', [created.materialized.links[0]]);
    assert.equal(linkAfter.direction, 'bidirectional');
  } finally {
    db.cleanup();
  }
});

test('PDF 04 Secret Phrase Vault: no /aurora spoiler, custom phrase required, mismatch redacted, ephemeral whisper & on_land_unlock scrub', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = { id: 'owner_04', username: 'owner04' };
    const explorer = { id: 'explorer_04', username: 'kai' };
    await seedParcel(db, { parcelId: 'GLAND-VAULT04', ownerSub: owner.id, lat: 39.7285, lng: -121.8375 });

    const tpl = JSON.parse(JSON.stringify(getActivityTemplate('secret-phrase-vault')));
    assert.equal(tpl.interfaceHints.hudTheme, 'magenta');
    assert.equal(/\/aurora/i.test(JSON.stringify(tpl)), false);

    // Reject blank secret and public demo phrase /aurora
    await assert.rejects(
      () => createActivityOrPropose(db, { parcelId: 'GLAND-VAULT04', definition: tpl, user: owner }),
      (err) => err?.extra?.code === 'CUSTOM_SECRET_REQUIRED'
    );
    tpl.triggers[1].chatCommand = '/aurora';
    await assert.rejects(
      () => createActivityOrPropose(db, { parcelId: 'GLAND-VAULT04', definition: tpl, user: owner }),
      (err) => err?.extra?.code === 'DEMO_SECRET_NOT_ALLOWED_LIVE'
    );

    tpl.triggers[1].chatCommand = '/StarLight';
    tpl.triggers[1].unlockHint = 'Shines after midnight';
    tpl.links[0].targetUrl = 'https://example.com/fullres-scan.tif';
    const created = await createActivityOrPropose(db, { parcelId: 'GLAND-VAULT04', definition: tpl, user: owner });
    const stored = await getActivityById(db, { activityId: created.activity.id });
    assert.equal(stored.activity.definition.triggers[1].chatCommand, '');

    // fireTrigger mismatch never leaks /starlight
    await assert.rejects(
      () => fireTrigger(db, { triggerId: created.materialized.triggers[1], user: owner, chatCommand: '/nope' }),
      (err) => !/starlight/i.test(err.message)
    );

    // Ephemeral wrong guess returns neutral hint without phrase
    const miss = await evaluateParcelChatCommand(db, { parcelId: 'GLAND-VAULT04', command: '/wrong', user: explorer });
    assert.equal(miss.matched, false);
    assert.equal(miss.ephemeral, true);
    assert.match(miss.message, /Shines after midnight/);
    assert.equal(/starlight/i.test(miss.message), false);

    // Remote match is ephemeral, unlocks link, scrubs fullResUrl (on_land_unlock), omits phrase from public toast
    const hitRemote = await evaluateParcelChatCommand(db, { parcelId: 'GLAND-VAULT04', command: '  /starlight ', user: explorer, lat: 40.5, lng: -120.5 });
    assert.equal(hitRemote.matched, true);
    assert.equal(hitRemote.ephemeral, true);
    assert.equal(hitRemote.revealedLinks[0].fullResLocked, true);
    assert.equal(hitRemote.revealedLinks[0].targetUrl, '');
    assert.equal(/starlight/i.test(hitRemote.publicToastText), false);
    assert.equal(hitRemote.badgeAwarded, null);

    // On-land IRL match releases fullResUrl and awards Vault Keyholder badge
    const hitIrl = await evaluateParcelChatCommand(db, { parcelId: 'GLAND-VAULT04', command: '/STARLIGHT', user: explorer, lat: 39.7285, lng: -121.8375 });
    assert.equal(hitIrl.revealedLinks[0].fullResLocked, false);
    assert.equal(hitIrl.revealedLinks[0].targetUrl, 'https://example.com/fullres-scan.tif');
    assert.equal(hitIrl.badgeAwarded?.badgeLabel, 'Vault Keyholder');
  } finally {
    db.cleanup();
  }
});

test('PDF 05 Build Jam & Cross-Land edit mode parity: non-DAO badge fallback, 3-pending cap, agent filter, open_direct vs restricted', async () => {
  const db = createSqliteAdapter();
  try {
    const owner = { id: 'owner_05', username: 'owner05' };
    const guest = { id: 'guest_05', username: 'guest05' };
    await seedParcel(db, { parcelId: 'GLAND-JAM05', ownerSub: owner.id, editMode: 'proposal_required' });
    await seedParcel(db, { parcelId: 'GLAND-OPEN05', ownerSub: owner.id, editMode: 'open_direct' });
    await seedParcel(db, { parcelId: 'GLAND-LOCK05', ownerSub: owner.id, editMode: 'restricted' });

    const jamTpl = JSON.parse(JSON.stringify(getActivityTemplate('neighborhood-build-jam')));
    const createdJam = await createActivityOrPropose(db, { parcelId: 'GLAND-JAM05', definition: jamTpl, user: owner });
    const actId = createdJam.activity.id;

    // Non-DAO honest reward fallback to Featured Builder badge
    const effReward = await resolveEffectiveActivityReward(db, { parcelId: 'GLAND-JAM05', activity: createdJam.activity });
    assert.equal(effReward.fallbackApplied, true);
    assert.equal(effReward.reward.label, 'Featured Builder');

    // Submit 3 pending entries linked to activityId (as paired agent); 4th hits 429 cap
    for (let i = 1; i <= 3; i += 1) {
      await createProposal(db, {
        parcelId: 'GLAND-JAM05',
        activityId: actId,
        queueType: 'edit',
        action: 'update_metadata',
        title: `Remix Entry ${i}`,
        user: guest,
        isAgentRequest: true
      });
    }
    await assert.rejects(
      () =>
        createProposal(db, {
          parcelId: 'GLAND-JAM05',
          activityId: actId,
          queueType: 'edit',
          action: 'update_metadata',
          title: 'Remix Entry 4',
          user: guest,
          isAgentRequest: true
        }),
      (err) => err?.extra?.code === 'BUILD_JAM_PENDING_LIMIT'
    );

    const agentFiltered = await listProposals(db, { parcelId: 'GLAND-JAM05', activityId: actId, proposerRole: 'ai_agent' });
    assert.equal(agentFiltered.proposals.length, 3);
    assert.equal(agentFiltered.proposals[0].isAgentProposal, true);

    // Cross-Land parity on open_direct vs restricted for external humans & AI agents
    const huntTpl = JSON.parse(JSON.stringify(getActivityTemplate('hidden-signal-hunt')));
    await assert.rejects(
      () => createActivityOrPropose(db, { parcelId: 'GLAND-LOCK05', definition: huntTpl, user: guest, isAgentRequest: true }),
      (err) => err?.extra?.code === 'PUBLIC_EDITING_RESTRICTED'
    );
    const openAgent = await createActivityOrPropose(db, { parcelId: 'GLAND-OPEN05', definition: huntTpl, user: guest, isAgentRequest: true });
    assert.equal(openAgent.mode, 'created');
  } finally {
    db.cleanup();
  }
});

test('Static security & wiring checks for /play demos, Worker, GovernancePanel, ProfileModal & migration 0034', () => {
  const workerSrc = fs.readFileSync(path.join(REPO_ROOT, 'worker', 'src', 'index.js'), 'utf8');
  assert.equal(/url\.searchParams\.get\('unlockedTriggerIds'\)/.test(workerSrc), false);
  assert.match(workerSrc, /parsePlayLocation/);
  assert.match(workerSrc, /\/api\/activities\/demos/);
  assert.match(workerSrc, /evaluateParcelChatCommand/);
  assert.match(workerSrc, /chat\\\/command/);

  for (const rel of [
    'client/src/components/play/PlayDemosPage.jsx',
    'client/src/components/play/SimpleAndMediumDemos.jsx',
    'client/src/components/play/PlayDeployDrawer.jsx'
  ]) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(/dangerouslySetInnerHTML/.test(src), false, `${rel} must not use dangerouslySetInnerHTML`);
  }

  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'client', 'src', 'App.jsx'), 'utf8');
  assert.match(appSrc, /isPlayDemoLocation/);
  assert.match(appSrc, /PlayDemosPage/);

  const govSrc = fs.readFileSync(path.join(REPO_ROOT, 'client', 'src', 'components', 'GovernancePanel.jsx'), 'utf8');
  assert.match(govSrc, /key: 'ai_agent'/);

  const profSrc = fs.readFileSync(path.join(REPO_ROOT, 'client', 'src', 'components', 'ProfileModal.jsx'), 'utf8');
  assert.match(profSrc, /ProfileActivityBadgesShelf/);

  for (const rel of ['worker/schema.sql', 'server/db.mjs']) {
    const s = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(s, /CREATE TABLE IF NOT EXISTS activity_user_progress/);
    assert.match(s, /CREATE TABLE IF NOT EXISTS activity_user_badges/);
    assert.match(s, /CREATE TABLE IF NOT EXISTS entity_link_user_unlocks/);
    assert.match(s, /CREATE TABLE IF NOT EXISTS activity_proposal_links/);
  }
  const cd = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'cd-canary.yml'), 'utf8');
  assert.match(cd, /0034_activity_progress_and_badges\.sql/);
});
