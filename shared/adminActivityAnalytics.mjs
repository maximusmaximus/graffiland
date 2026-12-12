// @ts-check
/**
 * Admin Dashboard Analytics for Interactive Activities, Custom Levels, Spatial Checkpoints,
 * Triggers, Surface/Hidden Links, Cross-Land Transports, Physical Consensus Keys, Badges,
 * Proposal Queues, and zero-PII `/play` demo telemetry (`shared/adminActivityAnalytics.mjs`).
 *
 * Strictly read-only, zero new D1 migrations required, zero secrets/raw GPS/emails returned.
 */
import { normalizeParcelId } from './mcp/helpers.mjs';
import { ACTIVITY_TEMPLATES } from './activityTemplates.mjs';
import { PLAY_DEMO_SPECS } from './activityDemoSpecs.mjs';
import { extractParcelVolumeMetrics } from './checkpointService.mjs';
import { scrubForbiddenAdminFields } from './adminSecurity.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

const TEMPLATE_META = new Map(ACTIVITY_TEMPLATES.map((t) => [t.templateId, t]));

/** @param {DbAdapter} db @param {string} sql @param {any[]} [params] */
async function safeAll(db, sql, params = []) {
  try {
    return (await db.all(sql, params)) || [];
  } catch {
    return [];
  }
}

/** @param {DbAdapter} db @param {string} sql @param {any[]} [params] */
async function safeGet(db, sql, params = []) {
  try {
    return (await db.get(sql, params)) || null;
  } catch {
    return null;
  }
}

function isAgentRole(role, sub = '') {
  return String(role || '').toLowerCase() === 'ai_agent' || String(sub || '').startsWith('agent:');
}

function maxIso(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  return sb > sa ? sb : sa;
}

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Returns aggregate usage analytics for all interactive SPRAY.LAND primitives and a searchable,
 * filterable per-Land breakdown of where those features are deployed and played.
 *
 * @param {DbAdapter} db
 * @param {{
 *   query?: string,
 *   feature?: string,
 *   templateId?: string,
 *   creatorRole?: string,
 *   sinceHours?: number,
 *   limit?: number,
 *   offset?: number
 * }} [opts]
 */
export async function getAdminActivityAnalytics(
  db,
  {
    query = '',
    feature = 'all',
    templateId = 'all',
    creatorRole = 'all',
    sinceHours = 168,
    limit = 60,
    offset = 0
  } = {}
) {
  const nowIso = new Date().toISOString();
  const cleanHours = Math.max(1, Math.min(24 * 365, Math.floor(Number(sinceHours) || 168)));
  const sinceMs = Date.now() - cleanHours * 3_600_000;
  const safeLimit = Math.max(1, Math.min(200, Math.floor(Number(limit) || 60)));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));

  const [
    activityRows,
    triggerRows,
    linkRows,
    transportRows,
    keyRows,
    cpGroupRows,
    cpProgressAgg,
    cpPassTotalRow,
    badgeAggRows,
    badgeTotalRow,
    leaderboardAggRows,
    proposalAggRows,
    distinctPlayersRow,
    recentEventRows,
    eventWindowCountRow,
    playDemoRows
  ] = await Promise.all([
    safeAll(
      db,
      `SELECT id, parcel_id, title, category, difficulty, template_id, status,
              play_count, completion_count, created_by_sub, created_by_role, created_at, updated_at
       FROM land_activities
       WHERE status != 'deleted'`
    ),
    safeAll(
      db,
      `SELECT id, parcel_id, trigger_type, is_hidden, fire_count, created_by_sub, created_by_role, updated_at
       FROM land_triggers
       WHERE enabled = 1`
    ),
    safeAll(
      db,
      `SELECT id, parcel_id, link_type, is_hidden, created_by_sub, created_by_role, updated_at
       FROM entity_links
       WHERE enabled = 1`
    ),
    safeAll(
      db,
      `SELECT id, source_parcel_id, target_parcel_id, status, requested_by_sub, requested_by_role, updated_at
       FROM transport_requests`
    ),
    safeAll(
      db,
      `SELECT id, parcel_id, consensus_count, created_by_sub, created_by_role, updated_at
       FROM physical_key_objects
       WHERE enabled = 1`
    ),
    safeAll(
      db,
      `SELECT id, parcel_id, activity_id, checkpoint_count, completion_count, created_by_sub, created_by_role, updated_at
       FROM land_checkpoint_groups
       WHERE enabled = 1`
    ),
    safeAll(
      db,
      `SELECT p.parcel_id,
              SUM(CASE WHEN p.activation_result_json LIKE '%"previewSimulated":true%' THEN 1 ELSE 0 END) AS sim_cnt,
              SUM(CASE WHEN p.activation_result_json NOT LIKE '%"previewSimulated":true%' THEN 1 ELSE 0 END) AS irl_cnt
       FROM checkpoint_user_progress p
       WHERE p.status = 'completed'
       GROUP BY p.parcel_id`
    ),
    safeGet(db, 'SELECT COUNT(*) AS cnt FROM checkpoint_passes'),
    safeAll(
      db,
      `SELECT parcel_id, COUNT(*) AS earners, COALESCE(SUM(award_count), 0) AS awards, MAX(last_earned_at) AS last_at
       FROM activity_user_badges
       GROUP BY parcel_id`
    ),
    safeGet(
      db,
      'SELECT COUNT(DISTINCT user_sub) AS distinct_users, COALESCE(SUM(award_count), 0) AS total_awards FROM activity_user_badges'
    ),
    safeAll(
      db,
      `SELECT parcel_id, COUNT(*) AS cnt, MAX(updated_at) AS last_at
       FROM checkpoint_circuit_leaderboard
       WHERE verified_irl = 1
       GROUP BY parcel_id`
    ),
    safeAll(
      db,
      `SELECT queue_type,
              SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending_cnt,
              SUM(CASE WHEN status = 'awaiting_human_preapproval' THEN 1 ELSE 0 END) AS preapproval_cnt,
              SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted_cnt,
              SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected_cnt,
              SUM(CASE WHEN proposer_role = 'ai_agent' OR proposer_sub LIKE 'agent:%' THEN 1 ELSE 0 END) AS agent_cnt,
              SUM(CASE WHEN proposer_role != 'ai_agent' AND proposer_sub NOT LIKE 'agent:%' THEN 1 ELSE 0 END) AS human_cnt
       FROM proposal_queues
       GROUP BY queue_type`
    ),
    safeGet(db, 'SELECT COUNT(DISTINCT user_sub) AS cnt FROM activity_user_progress'),
    safeAll(
      db,
      `SELECT id, ts_ms, user_id, agent_id, actor_label, actor_type, action, category,
              parcel_id, sculpture_id, status, meta_json, created_at
       FROM user_action_events
       WHERE category = 'activity' AND ts_ms >= ?
       ORDER BY ts_ms DESC
       LIMIT 50`,
      [sinceMs]
    ),
    safeGet(
      db,
      "SELECT COUNT(*) AS cnt FROM user_action_events WHERE category = 'activity' AND ts_ms >= ?",
      [sinceMs]
    ),
    safeAll(
      db,
      `SELECT from_state AS action, to_state AS slug, COUNT(*) AS cnt
       FROM client_telemetry_events
       WHERE event_name = 'play_demo_event' AND ts_ms >= ?
       GROUP BY from_state, to_state`,
      [sinceMs]
    )
  ]);

  /** @type {Map<string, any>} */
  const landMap = new Map();
  const ensureLand = (rawPid) => {
    const pid = normalizeParcelId(rawPid);
    if (!pid) return null;
    if (!landMap.has(pid)) {
      landMap.set(pid, {
        parcelId: pid,
        displayName: pid,
        publicEditMode: 'proposal_required',
        frozen: false,
        isDaoActive: false,
        daoPreset: '',
        sculpturesCount: 0,
        widthMeters: 14,
        depthMeters: 14,
        heightMeters: 18,
        activitiesCount: 0,
        customActivitiesCount: 0,
        activityPlays: 0,
        activityCompletions: 0,
        templateIds: new Set(),
        triggersCount: 0,
        hiddenTriggersCount: 0,
        triggerFires: 0,
        linksCount: 0,
        hiddenLinksCount: 0,
        transportLinksCount: 0,
        transportsCount: 0,
        physicalKeysCount: 0,
        consensusQuorums: 0,
        checkpointGroupsCount: 0,
        totalCheckpoints: 0,
        checkpointCompletionsIrl: 0,
        checkpointCompletionsSim: 0,
        badgesAwarded: 0,
        leaderboardEntries: 0,
        pendingProposals: 0,
        humanItems: 0,
        agentItems: 0,
        lastActivityAt: ''
      });
    }
    return landMap.get(pid);
  };

  /** @type {Map<string, any>} */
  const tplBuckets = new Map();
  for (const tpl of ACTIVITY_TEMPLATES) {
    tplBuckets.set(tpl.templateId, {
      templateId: tpl.templateId,
      title: tpl.title,
      difficulty: tpl.difficulty,
      activeCount: 0,
      lands: new Set(),
      totalPlays: 0,
      totalCompletions: 0,
      humanCreated: 0,
      agentCreated: 0
    });
  }
  tplBuckets.set('custom', {
    templateId: 'custom',
    title: 'Custom Levels (Non-Template)',
    difficulty: 'custom',
    activeCount: 0,
    lands: new Set(),
    totalPlays: 0,
    totalCompletions: 0,
    humanCreated: 0,
    agentCreated: 0
  });

  const featureLands = {
    activities: new Set(),
    custom: new Set(),
    checkpoints: new Set(),
    triggers: new Set(),
    links: new Set(),
    transports: new Set(),
    consensus_keys: new Set(),
    badges: new Set(),
    leaderboard: new Set()
  };

  const roleCounts = {
    activities: { h: 0, a: 0 },
    custom: { h: 0, a: 0 },
    checkpoints: { h: 0, a: 0 },
    triggers: { h: 0, a: 0 },
    links: { h: 0, a: 0 },
    transports: { h: 0, a: 0 },
    consensus_keys: { h: 0, a: 0 }
  };

  let activeActivities = 0;
  let customActivities = 0;
  let totalActivityPlays = 0;
  let totalActivityCompletions = 0;

  for (const r of activityRows) {
    if (String(r.status || 'active') !== 'active') continue;
    const land = ensureLand(r.parcel_id);
    if (!land) continue;
    activeActivities += 1;
    const rawTpl = String(r.template_id || '').trim().toLowerCase();
    const bucketKey = TEMPLATE_META.has(rawTpl) ? rawTpl : 'custom';
    const isCustom = bucketKey === 'custom';
    if (isCustom) customActivities += 1;
    const plays = Number(r.play_count || 0);
    const comps = Number(r.completion_count || 0);
    totalActivityPlays += plays;
    totalActivityCompletions += comps;

    const agent = isAgentRole(r.created_by_role, r.created_by_sub);
    roleCounts.activities[agent ? 'a' : 'h'] += 1;
    if (isCustom) roleCounts.custom[agent ? 'a' : 'h'] += 1;

    featureLands.activities.add(land.parcelId);
    if (isCustom) featureLands.custom.add(land.parcelId);

    const b = tplBuckets.get(bucketKey);
    b.activeCount += 1;
    b.lands.add(land.parcelId);
    b.totalPlays += plays;
    b.totalCompletions += comps;
    if (agent) b.agentCreated += 1;
    else b.humanCreated += 1;

    land.activitiesCount += 1;
    if (isCustom) land.customActivitiesCount += 1;
    land.activityPlays += plays;
    land.activityCompletions += comps;
    land.templateIds.add(bucketKey);
    if (agent) land.agentItems += 1;
    else land.humanItems += 1;
    land.lastActivityAt = maxIso(land.lastActivityAt, r.updated_at || r.created_at);
  }

  let hiddenTriggersCount = 0;
  let totalTriggerFires = 0;
  for (const r of triggerRows) {
    const land = ensureLand(r.parcel_id);
    if (!land) continue;
    const hidden = Number(r.is_hidden || 0) !== 0;
    const fires = Number(r.fire_count || 0);
    if (hidden) hiddenTriggersCount += 1;
    totalTriggerFires += fires;
    const agent = isAgentRole(r.created_by_role, r.created_by_sub);
    roleCounts.triggers[agent ? 'a' : 'h'] += 1;
    featureLands.triggers.add(land.parcelId);
    land.triggersCount += 1;
    if (hidden) land.hiddenTriggersCount += 1;
    land.triggerFires += fires;
    if (agent) land.agentItems += 1;
    else land.humanItems += 1;
    land.lastActivityAt = maxIso(land.lastActivityAt, r.updated_at);
  }

  let hiddenLinksCount = 0;
  let transportLinksCount = 0;
  for (const r of linkRows) {
    const land = ensureLand(r.parcel_id);
    if (!land) continue;
    const hidden = Number(r.is_hidden || 0) !== 0;
    const isTr = String(r.link_type || '') === 'transport';
    if (hidden) hiddenLinksCount += 1;
    if (isTr) transportLinksCount += 1;
    const agent = isAgentRole(r.created_by_role, r.created_by_sub);
    roleCounts.links[agent ? 'a' : 'h'] += 1;
    featureLands.links.add(land.parcelId);
    land.linksCount += 1;
    if (hidden) land.hiddenLinksCount += 1;
    if (isTr) land.transportLinksCount += 1;
    if (agent) land.agentItems += 1;
    else land.humanItems += 1;
    land.lastActivityAt = maxIso(land.lastActivityAt, r.updated_at);
  }

  let transportsPending = 0;
  let transportsExecuted = 0;
  for (const r of transportRows) {
    const st = String(r.status || '').toLowerCase();
    if (st === 'pending') transportsPending += 1;
    else if (st === 'executed') transportsExecuted += 1;
    const agent = isAgentRole(r.requested_by_role, r.requested_by_sub);
    roleCounts.transports[agent ? 'a' : 'h'] += 1;
    const src = ensureLand(r.source_parcel_id);
    if (src) {
      featureLands.transports.add(src.parcelId);
      src.transportsCount += 1;
      if (agent) src.agentItems += 1;
      else src.humanItems += 1;
      src.lastActivityAt = maxIso(src.lastActivityAt, r.updated_at);
    }
    const dst = normalizeParcelId(r.target_parcel_id);
    if (dst && dst !== src?.parcelId) {
      const dstLand = ensureLand(dst);
      if (dstLand) {
        featureLands.transports.add(dstLand.parcelId);
        dstLand.transportsCount += 1;
        dstLand.lastActivityAt = maxIso(dstLand.lastActivityAt, r.updated_at);
      }
    }
  }

  let consensusQuorumsReached = 0;
  for (const r of keyRows) {
    const land = ensureLand(r.parcel_id);
    if (!land) continue;
    const cc = Number(r.consensus_count || 0);
    consensusQuorumsReached += cc;
    const agent = isAgentRole(r.created_by_role, r.created_by_sub);
    roleCounts.consensus_keys[agent ? 'a' : 'h'] += 1;
    featureLands.consensus_keys.add(land.parcelId);
    land.physicalKeysCount += 1;
    land.consensusQuorums += cc;
    if (agent) land.agentItems += 1;
    else land.humanItems += 1;
    land.lastActivityAt = maxIso(land.lastActivityAt, r.updated_at);
  }

  let totalCheckpointsCount = 0;
  for (const r of cpGroupRows) {
    const land = ensureLand(r.parcel_id);
    if (!land) continue;
    const zc = Number(r.checkpoint_count || 0);
    totalCheckpointsCount += zc;
    const agent = isAgentRole(r.created_by_role, r.created_by_sub);
    roleCounts.checkpoints[agent ? 'a' : 'h'] += 1;
    featureLands.checkpoints.add(land.parcelId);
    land.checkpointGroupsCount += 1;
    land.totalCheckpoints += zc;
    if (agent) land.agentItems += 1;
    else land.humanItems += 1;
    land.lastActivityAt = maxIso(land.lastActivityAt, r.updated_at);
  }

  let checkpointCompletionsIrl = 0;
  let checkpointCompletionsSim = 0;
  for (const r of cpProgressAgg) {
    const land = ensureLand(r.parcel_id);
    const irl = Number(r.irl_cnt || 0);
    const sim = Number(r.sim_cnt || 0);
    checkpointCompletionsIrl += irl;
    checkpointCompletionsSim += sim;
    if (land) {
      land.checkpointCompletionsIrl += irl;
      land.checkpointCompletionsSim += sim;
    }
  }

  for (const r of badgeAggRows) {
    const land = ensureLand(r.parcel_id);
    if (!land) continue;
    featureLands.badges.add(land.parcelId);
    land.badgesAwarded += Number(r.awards || 0);
    land.lastActivityAt = maxIso(land.lastActivityAt, r.last_at);
  }

  let leaderboardEntriesTotal = 0;
  for (const r of leaderboardAggRows) {
    const cnt = Number(r.cnt || 0);
    leaderboardEntriesTotal += cnt;
    const land = ensureLand(r.parcel_id);
    if (land) {
      featureLands.leaderboard.add(land.parcelId);
      land.leaderboardEntries += cnt;
      land.lastActivityAt = maxIso(land.lastActivityAt, r.last_at);
    }
  }

  // Enrich active Lands with display name, volume, settings, DAO status, sculpture count & pending proposals
  const allPids = Array.from(landMap.keys());
  for (let i = 0; i < allPids.length; i += 40) {
    const chunk = allPids.slice(i, i + 40);
    const ph = chunk.map(() => '?').join(', ');
    const [curRows, volRows, setRows, daoRows, scRows, propRows] = await Promise.all([
      safeAll(db, `SELECT parcel_id, custom_name FROM parcel_curations WHERE parcel_id IN (${ph})`, chunk),
      safeAll(db, `SELECT parcel_id, width_meters, depth_meters, height_meters FROM land_volumes WHERE parcel_id IN (${ph})`, chunk),
      safeAll(db, `SELECT parcel_id, public_edit_mode, freeze_placements FROM land_settings WHERE parcel_id IN (${ph})`, chunk),
      safeAll(db, `SELECT parcel_id, preset, status FROM land_daos WHERE parcel_id IN (${ph}) AND status = 'active'`, chunk),
      safeAll(db, `SELECT parcel_id, COUNT(*) AS cnt FROM sculptures WHERE parcel_id IN (${ph}) AND hidden = 0 GROUP BY parcel_id`, chunk),
      safeAll(db, `SELECT parcel_id, COUNT(*) AS cnt FROM proposal_queues WHERE parcel_id IN (${ph}) AND status = 'pending' GROUP BY parcel_id`, chunk)
    ]);
    for (const r of curRows) {
      const l = landMap.get(normalizeParcelId(r.parcel_id));
      if (l && String(r.custom_name || '').trim()) l.displayName = String(r.custom_name).trim();
    }
    for (const r of volRows) {
      const l = landMap.get(normalizeParcelId(r.parcel_id));
      if (l) {
        l.widthMeters = Math.round(Number(r.width_meters || 14) * 10) / 10;
        l.depthMeters = Math.round(Number(r.depth_meters || 14) * 10) / 10;
        l.heightMeters = Math.round(Number(r.height_meters || 18) * 10) / 10;
      }
    }
    for (const r of setRows) {
      const l = landMap.get(normalizeParcelId(r.parcel_id));
      if (l) {
        l.publicEditMode = String(r.public_edit_mode || 'proposal_required');
        l.frozen = Number(r.freeze_placements || 0) !== 0;
      }
    }
    for (const r of daoRows) {
      const l = landMap.get(normalizeParcelId(r.parcel_id));
      if (l) {
        l.isDaoActive = true;
        l.daoPreset = String(r.preset || '');
      }
    }
    for (const r of scRows) {
      const l = landMap.get(normalizeParcelId(r.parcel_id));
      if (l) l.sculpturesCount = Number(r.cnt || 0);
    }
    for (const r of propRows) {
      const l = landMap.get(normalizeParcelId(r.parcel_id));
      if (l) l.pendingProposals = Number(r.cnt || 0);
    }
  }

  const qLower = String(query || '').trim().toLowerCase();
  const featFilter = String(feature || 'all').trim().toLowerCase();
  const tplFilter = String(templateId || 'all').trim().toLowerCase();
  const roleFilter = String(creatorRole || 'all').trim().toLowerCase();

  let landList = Array.from(landMap.values()).map((l) => {
    const totalFeatureItems =
      l.activitiesCount +
      l.triggersCount +
      l.linksCount +
      l.transportsCount +
      l.physicalKeysCount +
      l.checkpointGroupsCount;
    const totalEngagement =
      l.activityPlays +
      l.activityCompletions +
      l.triggerFires +
      l.checkpointCompletionsIrl +
      l.consensusQuorums +
      l.badgesAwarded;
    return {
      ...l,
      templateIds: Array.from(l.templateIds).sort(),
      totalFeatureItems,
      totalEngagement
    };
  });

  if (qLower) {
    landList = landList.filter(
      (l) => l.parcelId.toLowerCase().includes(qLower) || l.displayName.toLowerCase().includes(qLower)
    );
  }
  if (featFilter && featFilter !== 'all') {
    landList = landList.filter((l) => {
      if (featFilter === 'activities') return l.activitiesCount > 0;
      if (featFilter === 'custom') return l.customActivitiesCount > 0;
      if (featFilter === 'checkpoints') return l.checkpointGroupsCount > 0;
      if (featFilter === 'triggers') return l.triggersCount > 0;
      if (featFilter === 'links') return l.linksCount > 0;
      if (featFilter === 'transports') return l.transportsCount > 0 || l.transportLinksCount > 0;
      if (featFilter === 'consensus_keys') return l.physicalKeysCount > 0;
      if (featFilter === 'badges') return l.badgesAwarded > 0;
      if (featFilter === 'leaderboard') return l.leaderboardEntries > 0;
      if (featFilter === 'agent_built') return l.agentItems > 0;
      if (featFilter === 'dao') return l.isDaoActive;
      return true;
    });
  }
  if (tplFilter && tplFilter !== 'all') {
    landList = landList.filter((l) => l.templateIds.includes(tplFilter));
  }
  if (roleFilter === 'agent') {
    landList = landList.filter((l) => l.agentItems > 0);
  } else if (roleFilter === 'human') {
    landList = landList.filter((l) => l.humanItems > 0);
  }

  landList.sort(
    (a, b) =>
      b.totalFeatureItems - a.totalFeatureItems ||
      b.totalEngagement - a.totalEngagement ||
      String(b.lastActivityAt).localeCompare(String(a.lastActivityAt))
  );

  const proposalsByQueue = proposalAggRows.map((r) => ({
    queueType: String(r.queue_type || 'edit'),
    pending: Number(r.pending_cnt || 0),
    awaitingPreapproval: Number(r.preapproval_cnt || 0),
    accepted: Number(r.accepted_cnt || 0),
    rejected: Number(r.rejected_cnt || 0),
    agentSubmitted: Number(r.agent_cnt || 0),
    humanSubmitted: Number(r.human_cnt || 0)
  }));
  const pendingProposalsTotal = proposalsByQueue.reduce((s, r) => s + r.pending, 0);
  const awaitingPreapprovalTotal = proposalsByQueue.reduce((s, r) => s + r.awaitingPreapproval, 0);

  /** @type {Map<string, any>} */
  const demoMap = new Map([
    ['hub', { slug: 'hub', title: '/play Showcase Hub', views: 0, promptCopies: 0, deployOpens: 0, total: 0 }],
    ['guide', { slug: 'guide', title: '/play/guide Playbook', views: 0, promptCopies: 0, deployOpens: 0, total: 0 }]
  ]);
  for (const s of PLAY_DEMO_SPECS) {
    demoMap.set(s.slug, { slug: s.slug, title: `${s.num}. ${s.title}`, views: 0, promptCopies: 0, deployOpens: 0, total: 0 });
  }
  let playDemoEventsWindow = 0;
  for (const r of playDemoRows) {
    const cnt = Number(r.cnt || 0);
    playDemoEventsWindow += cnt;
    const slug = String(r.slug || 'hub');
    const act = String(r.action || 'demo_view');
    if (!demoMap.has(slug)) {
      demoMap.set(slug, { slug, title: slug, views: 0, promptCopies: 0, deployOpens: 0, total: 0 });
    }
    const entry = demoMap.get(slug);
    entry.total += cnt;
    if (act === 'copy_agent_prompt') entry.promptCopies += cnt;
    else if (act === 'open_deploy_drawer') entry.deployOpens += cnt;
    else entry.views += cnt;
  }

  const badgesEarnedTotal = Number(badgeTotalRow?.total_awards || 0);
  const byFeature = [
    {
      id: 'activities',
      label: 'Activities (All Active)',
      itemCount: activeActivities,
      usageMetricLabel: 'Plays / Clears',
      usageCount: totalActivityPlays + totalActivityCompletions,
      distinctLands: featureLands.activities.size,
      humanCreated: roleCounts.activities.h,
      agentCreated: roleCounts.activities.a
    },
    {
      id: 'custom',
      label: 'Custom Levels (Non-Template)',
      itemCount: customActivities,
      usageMetricLabel: 'Active Custom',
      usageCount: customActivities,
      distinctLands: featureLands.custom.size,
      humanCreated: roleCounts.custom.h,
      agentCreated: roleCounts.custom.a
    },
    {
      id: 'checkpoints',
      label: 'Spatial Checkpoint Groups',
      itemCount: cpGroupRows.length,
      usageMetricLabel: 'IRL Clears',
      usageCount: checkpointCompletionsIrl,
      secondaryMeta: `${totalCheckpointsCount} zones · ${Number(cpPassTotalRow?.cnt || 0)} passes`,
      distinctLands: featureLands.checkpoints.size,
      humanCreated: roleCounts.checkpoints.h,
      agentCreated: roleCounts.checkpoints.a
    },
    {
      id: 'triggers',
      label: 'Triggers (Tap / Move / Prox / Chat)',
      itemCount: triggerRows.length,
      usageMetricLabel: 'Total Fires',
      usageCount: totalTriggerFires,
      secondaryMeta: `${hiddenTriggersCount} hidden`,
      distinctLands: featureLands.triggers.size,
      humanCreated: roleCounts.triggers.h,
      agentCreated: roleCounts.triggers.a
    },
    {
      id: 'links',
      label: 'Surface, Media & Portal Links',
      itemCount: linkRows.length,
      usageMetricLabel: 'Hidden / Portal',
      usageCount: hiddenLinksCount + transportLinksCount,
      secondaryMeta: `${hiddenLinksCount} hidden · ${transportLinksCount} portals`,
      distinctLands: featureLands.links.size,
      humanCreated: roleCounts.links.h,
      agentCreated: roleCounts.links.a
    },
    {
      id: 'transports',
      label: 'Cross-Land Transport Requests',
      itemCount: transportRows.length,
      usageMetricLabel: 'Executed',
      usageCount: transportsExecuted,
      secondaryMeta: `${transportsPending} pending`,
      distinctLands: featureLands.transports.size,
      humanCreated: roleCounts.transports.h,
      agentCreated: roleCounts.transports.a
    },
    {
      id: 'consensus_keys',
      label: 'Physical Object Consensus Keys',
      itemCount: keyRows.length,
      usageMetricLabel: 'Quorums Reached',
      usageCount: consensusQuorumsReached,
      distinctLands: featureLands.consensus_keys.size,
      humanCreated: roleCounts.consensus_keys.h,
      agentCreated: roleCounts.consensus_keys.a
    },
    {
      id: 'badges',
      label: 'Persistent IRL Activity Badges',
      itemCount: badgesEarnedTotal,
      usageMetricLabel: 'Distinct Earners',
      usageCount: Number(badgeTotalRow?.distinct_users || 0),
      distinctLands: featureLands.badges.size,
      humanCreated: badgesEarnedTotal,
      agentCreated: 0
    },
    {
      id: 'leaderboard',
      label: 'IRL Circuit Leaderboard Entries',
      itemCount: leaderboardEntriesTotal,
      usageMetricLabel: 'Verified PBs',
      usageCount: leaderboardEntriesTotal,
      distinctLands: featureLands.leaderboard.size,
      humanCreated: leaderboardEntriesTotal,
      agentCreated: 0
    }
  ];

  const byTemplate = Array.from(tplBuckets.values()).map((b) => ({
    templateId: b.templateId,
    title: b.title,
    difficulty: b.difficulty,
    activeCount: b.activeCount,
    distinctLands: b.lands.size,
    totalPlays: b.totalPlays,
    totalCompletions: b.totalCompletions,
    humanCreated: b.humanCreated,
    agentCreated: b.agentCreated
  }));

  const recentEvents = recentEventRows.map((e) => {
    let meta = {};
    try {
      meta = JSON.parse(e.meta_json || '{}');
    } catch {
      meta = {};
    }
    return {
      id: e.id,
      action: e.action,
      actorType: e.actor_type || 'user',
      actorLabel: e.actor_label || (e.actor_type === 'agent' ? e.agent_id : '') || String(e.user_id || '').slice(0, 12),
      parcelId: e.parcel_id || '',
      sculptureId: e.sculpture_id || '',
      status: e.status || 'ok',
      meta,
      createdAt: e.created_at
    };
  });

  return scrubForbiddenAdminFields({
    generatedAt: nowIso,
    sinceHours: cleanHours,
    kpis: {
      activeActivities,
      customActivities,
      templateActivities: activeActivities - customActivities,
      totalActivityPlays,
      totalActivityCompletions,
      distinctActivityPlayers: Number(distinctPlayersRow?.cnt || 0),
      landsWithAnyFeature: landMap.size,
      triggersCount: triggerRows.length,
      hiddenTriggersCount,
      totalTriggerFires,
      linksCount: linkRows.length,
      hiddenLinksCount,
      transportLinksCount,
      transportsTotal: transportRows.length,
      transportsPending,
      transportsExecuted,
      physicalKeysCount: keyRows.length,
      consensusQuorumsReached,
      checkpointGroupsCount: cpGroupRows.length,
      totalCheckpointsCount,
      checkpointPassesTotal: Number(cpPassTotalRow?.cnt || 0),
      checkpointCompletionsIrl,
      checkpointCompletionsSim,
      badgesEarnedTotal,
      badgesDistinctUsers: Number(badgeTotalRow?.distinct_users || 0),
      leaderboardEntriesTotal,
      pendingProposalsTotal,
      awaitingPreapprovalTotal,
      actionEventsWindow: Number(eventWindowCountRow?.cnt || recentEvents.length),
      playDemoEventsWindow
    },
    byFeature,
    byTemplate,
    proposalsByQueue,
    playDemoFunnel: Array.from(demoMap.values()),
    lands: {
      total: landList.length,
      limit: safeLimit,
      offset: safeOffset,
      items: landList.slice(safeOffset, safeOffset + safeLimit)
    },
    recentEvents
  });
}

/**
 * Returns the full inventory of activities, checkpoint groups, triggers, links, transports,
 * physical consensus keys, earned badge rollups, and recent proposals for one Land.
 * @param {DbAdapter} db
 * @param {string} parcelId
 */
export async function getAdminLandActivityDetail(db, parcelId) {
  const pid = normalizeParcelId(parcelId);
  if (!pid) return null;

  const parcelRow = await safeGet(db, 'SELECT * FROM land_parcels WHERE parcel_id = ?', [pid]);
  if (!parcelRow) return null;

  const [
    volRow,
    curRow,
    setRow,
    daoRow,
    scCntRow,
    activities,
    checkpointGroups,
    triggers,
    links,
    transports,
    physicalKeys,
    badgesSummary,
    recentProposals,
    recentEvents
  ] = await Promise.all([
    safeGet(db, 'SELECT * FROM land_volumes WHERE parcel_id = ?', [pid]),
    safeGet(db, 'SELECT custom_name FROM parcel_curations WHERE parcel_id = ?', [pid]),
    safeGet(db, 'SELECT owner_address, public_edit_mode, freeze_placements FROM land_settings WHERE parcel_id = ?', [pid]),
    safeGet(db, "SELECT preset, quorum_threshold, member_cap FROM land_daos WHERE parcel_id = ? AND status = 'active'", [pid]),
    safeGet(db, 'SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0', [pid]),
    safeAll(
      db,
      `SELECT id, title, category, difficulty, template_id, status, play_count, completion_count, created_by_role, created_at, updated_at
       FROM land_activities WHERE parcel_id = ? AND status != 'deleted' ORDER BY created_at DESC LIMIT 80`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT g.id, g.activity_id, g.name, g.completion_mode, g.visibility, g.reset_window_sec,
              g.checkpoint_count, g.completion_count, g.on_complete_action_type, g.created_by_role, g.updated_at,
              o.arming_ttl_sec, o.shared_team_relay, o.leaderboard_enabled,
              (SELECT COUNT(*) FROM checkpoint_circuit_leaderboard l WHERE l.group_id = g.id AND l.verified_irl = 1) AS lb_count
       FROM land_checkpoint_groups g
       LEFT JOIN checkpoint_group_options o ON o.group_id = g.id
       WHERE g.parcel_id = ? AND g.enabled = 1
       ORDER BY g.created_at DESC LIMIT 80`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT id, name, trigger_type, target_type, sculpture_id, is_hidden, action_type, fire_count, last_fired_at, created_by_role
       FROM land_triggers WHERE parcel_id = ? AND enabled = 1 ORDER BY created_at DESC LIMIT 100`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT id, title, link_type, direction, entity_type, sculpture_id, target_parcel_id, is_hidden, full_res_policy, created_by_role
       FROM entity_links WHERE parcel_id = ? AND enabled = 1 ORDER BY created_at DESC LIMIT 100`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT id, transport_kind, source_parcel_id, target_parcel_id, sculpture_id, feature_persistence_policy, status, requested_by_role, updated_at
       FROM transport_requests WHERE source_parcel_id = ? OR target_parcel_id = ? ORDER BY created_at DESC LIMIT 50`,
      [pid, pid]
    ),
    safeAll(
      db,
      `SELECT id, name, object_category, required_cameras, session_window_sec, outcome_type, consensus_count, last_consensus_at, created_by_role
       FROM physical_key_objects WHERE parcel_id = ? AND enabled = 1 ORDER BY created_at DESC LIMIT 40`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT badge_label, template_id, COUNT(*) AS earners, COALESCE(SUM(award_count), 0) AS total_awards, MAX(last_earned_at) AS last_earned_at
       FROM activity_user_badges WHERE parcel_id = ? GROUP BY badge_label, template_id ORDER BY total_awards DESC LIMIT 40`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT id, queue_type, action, title, proposer_role, status, accept_count, reject_count, required_approvals, created_at
       FROM proposal_queues WHERE parcel_id = ? ORDER BY created_at DESC LIMIT 40`,
      [pid]
    ),
    safeAll(
      db,
      `SELECT id, action, actor_type, actor_label, status, created_at
       FROM user_action_events WHERE parcel_id = ? AND category = 'activity' ORDER BY ts_ms DESC LIMIT 30`,
      [pid]
    )
  ]);

  const vol = extractParcelVolumeMetrics({ ...parcelRow, volumeRow: volRow });
  return scrubForbiddenAdminFields({
    parcel: {
      parcelId: pid,
      displayName: String(curRow?.custom_name || '').trim() || pid,
      ownerAddress: String(setRow?.owner_address || parcelRow.latest_claimant_address || parcelRow.first_claimant_address || ''),
      publicEditMode: String(setRow?.public_edit_mode || 'proposal_required'),
      frozen: Boolean(setRow && Number(setRow.freeze_placements || 0) !== 0),
      sculpturesCount: Number(scCntRow?.cnt || 0),
      volume: { widthMeters: vol.widthMeters, depthMeters: vol.depthMeters, heightMeters: vol.heightMeters },
      isDaoActive: Boolean(daoRow),
      dao: daoRow
        ? { preset: daoRow.preset, quorumThreshold: Number(daoRow.quorum_threshold || 0), memberCap: Number(daoRow.member_cap || 0) }
        : null
    },
    activities,
    checkpointGroups,
    triggers,
    links,
    transports,
    physicalKeys,
    badgesSummary,
    recentProposals,
    recentEvents
  });
}

/**
 * Lists third-party paired-agent proposals currently paused at Step 1 (`awaiting_human_preapproval`)
 * so admins can audit stale or abandoned drafts without exposing secrets.
 *
 * @param {DbAdapter} db
 * @param {{
 *   query?: string,
 *   parcelId?: string,
 *   staleHours?: number,
 *   expiredOnly?: boolean,
 *   limit?: number
 * }} [opts]
 */
export async function listAdminPreapprovalProposals(
  db,
  { query = '', parcelId = '', staleHours = 0, expiredOnly = false, limit = 100 } = {}
) {
  const cleanLimit = Math.max(1, Math.min(200, Math.floor(Number(limit || 100))));
  const cleanStaleHours = Math.max(0, Number(staleHours || 0) || 0);
  const cleanParcel = normalizeParcelId(parcelId);
  const qLower = String(query || '').trim().toLowerCase();
  const nowMs = Date.now();

  const where = ["pq.status = 'awaiting_human_preapproval'"];
  const params = [];
  if (cleanParcel) {
    where.push('pq.parcel_id = ?');
    params.push(cleanParcel);
  }

  const rows = await safeAll(
    db,
    `SELECT pq.id, pq.parcel_id, pq.queue_type, pq.action, pq.title, pq.summary,
            pq.payload_json, pq.proposer_sub, pq.proposer_name, pq.proposer_address,
            pq.pairing_code, pq.governance_mode, pq.created_at, pq.updated_at, pq.expires_at,
            COALESCE(pc.custom_name, '') AS land_display_name,
            COALESCE(u.username, '') AS live_username
     FROM proposal_queues pq
     LEFT JOIN parcel_curations pc ON pc.parcel_id = pq.parcel_id
     LEFT JOIN users u ON u.id = pq.proposer_sub
     WHERE ${where.join(' AND ')}
     ORDER BY pq.created_at ASC
     LIMIT 300`,
    params
  );

  let stale24h = 0;
  let stale72h = 0;
  let expiredCount = 0;

  const enriched = rows.map((r) => {
    const createdMs = Date.parse(r.created_at || '') || nowMs;
    const expiresMs = r.expires_at ? Date.parse(r.expires_at) : 0;
    const ageHours = Math.max(0, Math.round(((nowMs - createdMs) / 3600000) * 10) / 10);
    const isExpired = Boolean(expiresMs > 0 && expiresMs < nowMs);
    const isStale24h = ageHours >= 24;
    const isStale72h = ageHours >= 72;
    if (isStale24h) stale24h += 1;
    if (isStale72h) stale72h += 1;
    if (isExpired) expiredCount += 1;

    const payload = parseJsonSafe(r.payload_json, {});
    const preMeta =
      payload?._preapprovalMeta && typeof payload._preapprovalMeta === 'object'
        ? payload._preapprovalMeta
        : {};
    return {
      id: r.id,
      parcelId: r.parcel_id,
      landDisplayName: String(r.land_display_name || '').trim() || r.parcel_id,
      queueType: String(r.queue_type || 'edit'),
      action: String(r.action || ''),
      title: String(r.title || ''),
      summary: String(r.summary || ''),
      proposerSub: String(r.proposer_sub || ''),
      proposerName: String(r.live_username || r.proposer_name || '').trim() || 'Paired Human',
      proposerAddress: String(r.proposer_address || '').trim(),
      pairingCode: String(r.pairing_code || preMeta.pairingCode || '').trim(),
      agentName: String(preMeta.agentName || '').trim() || 'Paired AI Agent',
      targetEditMode: String(preMeta.targetEditMode || 'proposal_required'),
      governanceMode: String(r.governance_mode || 'landholder'),
      createdAt: r.created_at || '',
      expiresAt: r.expires_at || '',
      ageHours,
      isStale24h,
      isStale72h,
      isExpired
    };
  });

  let filtered = enriched;
  if (qLower) {
    filtered = filtered.filter(
      (item) =>
        item.id.toLowerCase().includes(qLower) ||
        item.parcelId.toLowerCase().includes(qLower) ||
        item.landDisplayName.toLowerCase().includes(qLower) ||
        item.title.toLowerCase().includes(qLower) ||
        item.proposerName.toLowerCase().includes(qLower) ||
        item.agentName.toLowerCase().includes(qLower) ||
        item.pairingCode.toLowerCase().includes(qLower)
    );
  }
  if (expiredOnly) {
    filtered = filtered.filter((item) => item.isExpired);
  } else if (cleanStaleHours > 0) {
    filtered = filtered.filter((item) => item.ageHours >= cleanStaleHours);
  }

  return scrubForbiddenAdminFields({
    generatedAt: new Date(nowMs).toISOString(),
    counts: {
      total: enriched.length,
      stale24h,
      stale72h,
      expired: expiredCount
    },
    filteredTotal: filtered.length,
    items: filtered.slice(0, cleanLimit)
  });
}

/**
 * Cancels one or more stale/expired `awaiting_human_preapproval` drafts (strictly never touches
 * live `pending`, `accepted`, or `rejected` stakeholder proposals) and appends `proposal_audit_log`.
 *
 * @param {DbAdapter} db
 * @param {{
 *   proposalIds?: string[],
 *   staleOlderThanHours?: number,
 *   includeExpiredOnly?: boolean,
 *   reason?: string,
 *   actorSub?: string
 * }} params
 */
export async function adminCancelPreapprovalProposals(
  db,
  {
    proposalIds = [],
    staleOlderThanHours = 0,
    includeExpiredOnly = false,
    reason = '',
    actorSub = 'admin'
  } = {}
) {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cleanReason =
    String(reason || '').trim().slice(0, 220) || 'Cancelled stale pre-approval draft by admin';
  const cleanIds = Array.from(
    new Set((Array.isArray(proposalIds) ? proposalIds : []).map((id) => String(id || '').trim()).filter(Boolean))
  ).slice(0, 100);
  const cleanStaleHours = Math.max(0, Number(staleOlderThanHours || 0) || 0);

  /** @type {any[]} */
  let targets = [];
  if (cleanIds.length > 0) {
    const ph = cleanIds.map(() => '?').join(', ');
    targets = await safeAll(
      db,
      `SELECT id, parcel_id, title, created_at, expires_at
       FROM proposal_queues
       WHERE status = 'awaiting_human_preapproval' AND id IN (${ph})`,
      cleanIds
    );
  } else if (includeExpiredOnly) {
    const allDrafts = await safeAll(
      db,
      `SELECT id, parcel_id, title, created_at, expires_at
       FROM proposal_queues
       WHERE status = 'awaiting_human_preapproval'`
    );
    targets = allDrafts.filter((r) => r.expires_at && Date.parse(r.expires_at) < nowMs);
  } else if (cleanStaleHours > 0) {
    const cutoffMs = nowMs - cleanStaleHours * 3600000;
    const allDrafts = await safeAll(
      db,
      `SELECT id, parcel_id, title, created_at, expires_at
       FROM proposal_queues
       WHERE status = 'awaiting_human_preapproval'`
    );
    targets = allDrafts.filter((r) => {
      const cMs = Date.parse(r.created_at || '');
      return Number.isFinite(cMs) && cMs <= cutoffMs;
    });
  }

  const cancelledIds = [];
  for (const row of targets) {
    await db.run(
      `UPDATE proposal_queues
       SET status = 'rejected',
           reject_count = 1,
           decision_by_sub = ?,
           decision_note = ?,
           updated_at = ?,
           resolved_at = ?
       WHERE id = ? AND status = 'awaiting_human_preapproval'`,
      [String(actorSub || 'admin'), cleanReason, nowIso, nowIso, row.id]
    );
    const auditId = `paud_${Math.random().toString(16).slice(2, 14)}${Date.now().toString(16).slice(-6)}`;
    await db
      .run(
        `INSERT INTO proposal_audit_log (
          id, proposal_id, parcel_id, event_type, actor_sub, actor_role, actor_address, signature, detail_json, created_at
        ) VALUES (?, ?, ?, 'admin_preapproval_cancelled', ?, 'admin', '', '', ?, ?)`,
        [
          auditId,
          row.id,
          row.parcel_id,
          String(actorSub || 'admin'),
          JSON.stringify({ reason: cleanReason, staleOlderThanHours: cleanStaleHours, includeExpiredOnly }),
          nowIso
        ]
      )
      .catch(() => {});
    cancelledIds.push(row.id);
  }

  return {
    cancelledCount: cancelledIds.length,
    cancelledIds,
    reason: cleanReason,
    cancelledAt: nowIso
  };
}
