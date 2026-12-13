// @ts-check
/**
 * Per-user Activity progress, Profile Badge shelf, server-verified Hidden Link unlocks,
 * unfunded ETH reward honesty checks, and ephemeral Land Chat slash-command evaluation.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node SQLite.
 */
import { McpServiceError, normalizeParcelId } from './mcp/helpers.mjs';
import {
  generateFrameworkId,
  haversineDistanceMeters,
  resolveActorLandRole,
  sha256Hex
} from './frameworkPermissions.mjs';
import { normalizeChatCommand, recordTriggerAudit } from './triggerService.mjs';

export const MAX_PENDING_PROPOSALS_PER_JAM_ACTOR = 3;
export const DEFAULT_ON_LAND_TOLERANCE_M = 35;

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function timingSafeEqualStr(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Evaluates whether caller coordinates verify physical presence inside the parcel (with soft
 * GPS drift cushion capped at 20m so urban accuracy jitter does not permanently dead-end).
 * AI agents always evaluate to `verifiedIrl: false`.
 */
export function evaluateOnLandPresence({
  parcel,
  isAgent = false,
  lat = null,
  lng = null,
  accuracy = null,
  maxDistanceM = DEFAULT_ON_LAND_TOLERANCE_M
}) {
  if (isAgent) {
    return { verifiedIrl: false, distanceMeters: null, reason: 'agent_cannot_verify_irl' };
  }
  if (
    lat === null ||
    lat === undefined ||
    lng === null ||
    lng === undefined ||
    !Number.isFinite(Number(lat)) ||
    !Number.isFinite(Number(lng))
  ) {
    return { verifiedIrl: false, distanceMeters: null, reason: 'missing_coordinates' };
  }
  if (parcel?.centerLat === null || parcel?.centerLat === undefined || parcel?.centerLng === null || parcel?.centerLng === undefined) {
    return { verifiedIrl: false, distanceMeters: null, reason: 'parcel_missing_center' };
  }
  const dist = haversineDistanceMeters(Number(lat), Number(lng), Number(parcel.centerLat), Number(parcel.centerLng));
  const acc = Number(accuracy);
  const driftCushion = Number.isFinite(acc) && acc > 12 ? Math.min(20, Math.round((acc - 12) * 0.5)) : 0;
  const effectiveRadius = Math.max(4, Number(maxDistanceM || DEFAULT_ON_LAND_TOLERANCE_M)) + driftCushion;
  return {
    verifiedIrl: dist <= effectiveRadius,
    distanceMeters: Number(dist.toFixed(2)),
    effectiveRadiusM: effectiveRadius,
    driftCushionM: driftCushion,
    gpsDriftWarning: Number.isFinite(acc) && acc > 12,
    reason: dist <= effectiveRadius ? 'ok' : 'out_of_range'
  };
}

/**
 * Persists a server-verified per-user Hidden Link unlock so subsequent `listLinks` calls
 * return the unsealed Link strictly to the earning player.
 */
export async function recordUserLinkUnlock(
  db,
  { linkId, parcelId, userSub, unlockTriggerId = '', activityId = '' }
) {
  const cleanLink = String(linkId || '').trim();
  const cleanSub = String(userSub || '').trim();
  if (!cleanLink || !cleanSub) return { saved: false };
  const id = generateFrameworkId('lulk');
  const now = new Date().toISOString();
  try {
    await db.run(
      `INSERT INTO entity_link_user_unlocks (
        id, link_id, parcel_id, user_sub, unlock_trigger_id, activity_id, unlocked_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(link_id, user_sub) DO UPDATE SET unlocked_at = excluded.unlocked_at`,
      [id, cleanLink, normalizeParcelId(parcelId), cleanSub, String(unlockTriggerId || ''), String(activityId || ''), now]
    );
    return { saved: true, linkId: cleanLink };
  } catch {
    return { saved: false };
  }
}

/**
 * Returns the set of Hidden Link IDs explicitly unlocked by `userSub` on `parcelId`.
 */
export async function getUnlockedLinkIdsForUser(db, { parcelId, userSub }) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return [];
  try {
    const rows = await db.all(
      'SELECT link_id FROM entity_link_user_unlocks WHERE parcel_id = ? AND user_sub = ?',
      [normalizeParcelId(parcelId), cleanSub]
    );
    return (rows || []).map((r) => String(r.link_id || '')).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Awards (or increments the replay counter of) a persistent Profile Activity Badge.
 * Strictly refuses non-IRL awards (`verifiedIrl !== true`).
 */
export async function awardActivityBadge(
  db,
  {
    userSub,
    activityId,
    parcelId,
    templateId = '',
    badgeLabel,
    badgeDescription = '',
    hudTheme = 'neon',
    verifiedIrl = false,
    allowReplayIncrement = true
  }
) {
  const cleanSub = String(userSub || '').trim();
  const cleanAct = String(activityId || '').trim();
  const cleanLabel = String(badgeLabel || '').trim().slice(0, 80);
  if (!cleanSub || !cleanAct || !cleanLabel) {
    return { awarded: false, reason: 'missing_fields', badge: null };
  }
  if (!verifiedIrl) {
    return { awarded: false, reason: 'irl_presence_required', badge: null };
  }
  const now = new Date().toISOString();
  const existing = await db
    .get(
      'SELECT * FROM activity_user_badges WHERE user_sub = ? AND activity_id = ? AND badge_label = ?',
      [cleanSub, cleanAct, cleanLabel]
    )
    .catch(() => null);

  if (existing) {
    if (allowReplayIncrement) {
      await db.run(
        'UPDATE activity_user_badges SET award_count = award_count + 1, last_earned_at = ? WHERE id = ?',
        [now, existing.id]
      );
    }
    const row = await db.get('SELECT * FROM activity_user_badges WHERE id = ?', [existing.id]);
    return { awarded: true, firstTime: false, badge: serializeBadgeRow(row) };
  }

  const id = generateFrameworkId('bdg');
  await db.run(
    `INSERT INTO activity_user_badges (
      id, user_sub, activity_id, parcel_id, template_id, badge_label,
      badge_description, hud_theme, award_count, verified_irl, first_earned_at, last_earned_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
    [
      id,
      cleanSub,
      cleanAct,
      normalizeParcelId(parcelId),
      String(templateId || '').slice(0, 64),
      cleanLabel,
      String(badgeDescription || '').slice(0, 240),
      String(hudTheme || 'neon').slice(0, 24),
      now,
      now
    ]
  );
  const row = await db.get('SELECT * FROM activity_user_badges WHERE id = ?', [id]);
  return { awarded: true, firstTime: true, badge: serializeBadgeRow(row) };
}

export function serializeBadgeRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    userSub: row.user_sub,
    activityId: row.activity_id,
    parcelId: row.parcel_id,
    templateId: row.template_id || '',
    badgeLabel: row.badge_label,
    badgeDescription: row.badge_description || '',
    hudTheme: row.hud_theme || 'neon',
    awardCount: Number(row.award_count || 1),
    verifiedIrl: Number(row.verified_irl || 0) === 1,
    firstEarnedAt: row.first_earned_at || '',
    lastEarnedAt: row.last_earned_at || ''
  };
}

/**
 * Lists persistent Activity Badges earned by `userSub` (shown on `ProfileModal` badge shelf).
 */
export async function listUserActivityBadges(db, { userSub, limit = 40 }) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { badges: [], total: 0 };
  const cap = Math.min(100, Math.max(1, Number(limit || 40)));
  try {
    const rows = await db.all(
      `SELECT b.*, COALESCE(a.title, '') AS activity_title, COALESCE(pc.custom_name, '') AS land_name
       FROM activity_user_badges b
       LEFT JOIN land_activities a ON a.id = b.activity_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = b.parcel_id
       WHERE b.user_sub = ?
       ORDER BY b.last_earned_at DESC
       LIMIT ?`,
      [cleanSub, cap]
    );
    const badges = (rows || []).map((r) => ({
      ...serializeBadgeRow(r),
      activityTitle: r.activity_title || '',
      landName: r.land_name || ''
    }));
    return { badges, total: badges.length };
  } catch {
    try {
      const rows = await db.all(
        'SELECT * FROM activity_user_badges WHERE user_sub = ? ORDER BY last_earned_at DESC LIMIT ?',
        [cleanSub, cap]
      );
      const badges = (rows || []).map(serializeBadgeRow);
      return { badges, total: badges.length };
    } catch {
      return { badges: [], total: 0 };
    }
  }
}

/**
 * Applies the unfunded ETH reward honesty standard (Rounds 5 & 6):
 * - On Build Jam without an active funded DAO Treasury contract, falls back to the `Featured Builder` badge.
 * - On Physical Key Relay without an explicit funded Faucet, falls back to the `Relay Verified` badge.
 */
export async function resolveEffectiveActivityReward(db, { parcelId, activity }) {
  const def = activity?.definition || activity || {};
  const rewards = Array.isArray(def.rewards) ? def.rewards : [];
  const primary = rewards[0] || null;
  if (!primary) return { reward: null, fallbackApplied: false, reason: '' };

  if (primary.rewardType === 'treasury_grant') {
    const daoRow = await db
      .get(
        `SELECT status, treasury_contract_address
         FROM land_daos
         WHERE parcel_id = ? AND status = 'active'
         LIMIT 1`,
        [normalizeParcelId(parcelId)]
      )
      .catch(() => null);
    const hasFundedTreasury = Boolean(
      daoRow &&
        String(daoRow.treasury_contract_address || '').trim() &&
        !/^0x0{40}$/i.test(String(daoRow.treasury_contract_address || '').trim())
    );
    if (!hasFundedTreasury) {
      return {
        reward: {
          rewardType: 'badge',
          label: 'Featured Builder',
          amountEth: 0,
          description: 'Profile badge awarded when your Build Jam remix is accepted (auto-fallback while no DAO Treasury is active).'
        },
        fallbackApplied: true,
        reason: 'no_active_dao_treasury'
      };
    }
  }

  if (primary.rewardType === 'faucet_token') {
    const faucetRow = await db
      .get(
        'SELECT balance_wei, enabled FROM land_faucets WHERE parcel_id = ? LIMIT 1',
        [normalizeParcelId(parcelId)]
      )
      .catch(() => null);
    const funded = Boolean(faucetRow && Number(faucetRow.enabled || 0) === 1 && BigInt(String(faucetRow.balance_wei || '0')) > 0n);
    if (!funded) {
      return {
        reward: {
          rewardType: 'badge',
          label: 'Relay Verified',
          amountEth: 0,
          description: 'Profile badge awarded upon completing IRL multi-camera relay verification (auto-fallback while Faucet is unfunded).'
        },
        fallbackApplied: true,
        reason: 'faucet_unfunded'
      };
    }
  }

  return { reward: primary, fallbackApplied: false, reason: '' };
}

/**
 * Loads a signed-in user's saved progress for an activity.
 */
export async function getUserActivityProgress(db, { activityId, userSub }) {
  const cleanAct = String(activityId || '').trim();
  const cleanSub = String(userSub || '').trim();
  if (!cleanAct || !cleanSub) return null;
  const row = await db
    .get('SELECT * FROM activity_user_progress WHERE activity_id = ? AND user_sub = ?', [cleanAct, cleanSub])
    .catch(() => null);
  if (!row) return null;
  const state = parseJsonSafe(row.state_json, {});
  return {
    activityId: row.activity_id,
    parcelId: row.parcel_id,
    userSub: row.user_sub,
    collectedTriggerIds: Array.isArray(state.collectedTriggerIds) ? state.collectedTriggerIds : [],
    unlockedLinkIds: Array.isArray(state.unlockedLinkIds) ? state.unlockedLinkIds : [],
    completedSteps: Array.isArray(state.completedSteps) ? state.completedSteps : [],
    completed: Number(row.completed || 0) === 1,
    playCount: Number(row.play_count || 0),
    completionCount: Number(row.completion_count || 0),
    replayCount: Number(row.replay_count || 0),
    lastPlayedAt: row.last_played_at || '',
    completedAt: row.completed_at || ''
  };
}

/**
 * Links a proposal row to a parent Build Jam `activityId` and enforces the optional end date
 * and the cap of 3 pending proposals per user/agent per Build Jam.
 */
export async function enforceAndLinkJamProposal(db, { proposalId, activityId, parcelId, proposerSub }) {
  const cleanAct = String(activityId || '').trim();
  if (!cleanAct) return { linked: false };
  const actRow = await db.get('SELECT id, parcel_id, status, definition_json FROM land_activities WHERE id = ?', [cleanAct]);
  if (!actRow || normalizeParcelId(actRow.parcel_id) !== normalizeParcelId(parcelId)) {
    throw new McpServiceError(`Activity ${cleanAct} was not found on Land ${parcelId}.`, 404, {
      code: 'ACTIVITY_NOT_FOUND'
    });
  }
  if (actRow.status !== 'active') {
    throw new McpServiceError('This Build Jam is no longer accepting submissions.', 409, {
      code: 'BUILD_JAM_CLOSED'
    });
  }
  const def = parseJsonSafe(actRow.definition_json, {});
  const endsAt = String(def?.options?.endsAt || def?.endsAt || '').trim();
  if (endsAt && Number.isFinite(Date.parse(endsAt)) && Date.now() > Date.parse(endsAt)) {
    throw new McpServiceError('This Build Jam submission window has ended.', 409, {
      code: 'BUILD_JAM_ENDED',
      endsAt
    });
  }
  const pendingRow = await db
    .get(
      `SELECT COUNT(*) AS cnt
       FROM activity_proposal_links apl
       INNER JOIN proposal_queues pq ON pq.id = apl.proposal_id
       WHERE apl.activity_id = ? AND apl.proposer_sub = ? AND pq.status = 'pending'`,
      [cleanAct, String(proposerSub || '')]
    )
    .catch(() => ({ cnt: 0 }));
  const pendingCount = Number(pendingRow?.cnt || 0);
  if (pendingCount >= MAX_PENDING_PROPOSALS_PER_JAM_ACTOR) {
    throw new McpServiceError(
      `Limit reached: at most ${MAX_PENDING_PROPOSALS_PER_JAM_ACTOR} pending entries per user or agent in a Build Jam.`,
      429,
      { code: 'BUILD_JAM_PENDING_LIMIT', limit: MAX_PENDING_PROPOSALS_PER_JAM_ACTOR, pendingCount }
    );
  }
  if (proposalId) {
    await db.run(
      `INSERT OR IGNORE INTO activity_proposal_links (proposal_id, activity_id, parcel_id, proposer_sub, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [proposalId, cleanAct, normalizeParcelId(parcelId), String(proposerSub || ''), new Date().toISOString()]
    );
    return { linked: true, activityId: cleanAct, pendingCount: pendingCount + 1 };
  }
  return { linked: false, activityId: cleanAct, pendingCount };
}

/**
 * Records a user's progress on a live Activity:
 * - Supports Block Collector's dynamic deduplicated `X/N` stamp set + optional sequential ordering.
 * - Supports creator `replayablePerVisit` resets.
 * - Strictly gates real badge awards on verified IRL presence (owner/DAO `testMode: true` simulates without awarding).
 */
export async function recordUserActivityInteraction(
  db,
  {
    activityId,
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    triggerId = '',
    stepOrder = null,
    completed = false,
    resetVisit = false,
    testMode = false,
    lat = null,
    lng = null,
    accuracy = null
  }
) {
  const cleanId = String(activityId || '').trim();
  const row = await db.get('SELECT * FROM land_activities WHERE id = ?', [cleanId]);
  if (!row) throw new McpServiceError('Activity not found.', 404);

  const def = parseJsonSafe(row.definition_json, {});
  const options = def.options && typeof def.options === 'object' ? def.options : {};
  const replayablePerVisit = Boolean(options.replayablePerVisit);
  const requireSequentialStamps = Boolean(options.requireSequentialStamps);
  const materializedTriggerIds = Array.isArray(def?.materialized?.triggers)
    ? def.materialized.triggers.map((id) => String(id))
    : [];

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: row.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const canUseTestMode = Boolean(testMode) && !roleCtx.isAgent && (roleCtx.isLandholderPreDao || roleCtx.isDaoMember);
  const presence = evaluateOnLandPresence({
    parcel: roleCtx.parcel,
    isAgent: roleCtx.isAgent,
    lat,
    lng,
    accuracy
  });

  const userSub = roleCtx.actorSub || '';
  if (!userSub) {
    // Guests track detailed per-step state in localStorage; still report presence check cleanly.
    return {
      activityId: cleanId,
      guest: true,
      verifiedIrl: presence.verifiedIrl,
      distanceMeters: presence.distanceMeters,
      gpsDriftWarning: Boolean(presence.gpsDriftWarning),
      badgeAwarded: null
    };
  }

  const now = new Date().toISOString();
  const existingRow = await db.get(
    'SELECT * FROM activity_user_progress WHERE activity_id = ? AND user_sub = ?',
    [cleanId, userSub]
  );
  const prevState = parseJsonSafe(existingRow?.state_json, {});
  let collected = Array.isArray(prevState.collectedTriggerIds)
    ? Array.from(new Set(prevState.collectedTriggerIds.map(String)))
    : [];
  const unlockedLinkIds = Array.isArray(prevState.unlockedLinkIds)
    ? Array.from(new Set(prevState.unlockedLinkIds.map(String)))
    : [];
  let completedSteps = Array.isArray(prevState.completedSteps)
    ? Array.from(new Set(prevState.completedSteps.map(Number).filter(Number.isFinite)))
    : [];

  if (resetVisit) {
    if (!replayablePerVisit && !canUseTestMode) {
      throw new McpServiceError('This Activity is not configured as replayable per visit.', 409, {
        code: 'ACTIVITY_NOT_REPLAYABLE'
      });
    }
    collected = [];
    completedSteps = [];
  }

  let duplicateStamp = false;
  let dynamicMessage = '';
  const cleanTrig = String(triggerId || '').trim();
  const isCollection = row.category === 'collection' || row.template_id === 'block-collector';

  if (cleanTrig && isCollection) {
    if (!presence.verifiedIrl && !canUseTestMode) {
      throw new McpServiceError(
        'Step onto this Land IRL to collect live stamps (owners may enable Test Mode to preview).',
        403,
        { code: 'ON_LAND_PRESENCE_REQUIRED', distanceMeters: presence.distanceMeters }
      );
    }
    const stampPool = materializedTriggerIds.length > 0 ? materializedTriggerIds : [cleanTrig];
    const targetIdx = stampPool.indexOf(cleanTrig);
    if (requireSequentialStamps && targetIdx > 0) {
      const missingEarlier = stampPool.slice(0, targetIdx).find((prevId) => !collected.includes(prevId));
      if (missingEarlier) {
        throw new McpServiceError(
          `Sequential stamp order is enabled. Collect stamp #${stampPool.indexOf(missingEarlier) + 1} first.`,
          409,
          { code: 'STAMP_OUT_OF_ORDER', nextExpectedTriggerId: missingEarlier }
        );
      }
    }
    if (collected.includes(cleanTrig)) {
      duplicateStamp = true;
    } else if (!canUseTestMode) {
      collected.push(cleanTrig);
    }
    const totalStamps = Math.max(stampPool.length, Array.isArray(def.triggers) ? def.triggers.length : 0, collected.length);
    const effectiveCount = canUseTestMode && !collected.includes(cleanTrig) ? collected.length + 1 : collected.length;
    dynamicMessage =
      effectiveCount >= totalStamps
        ? `${effectiveCount}/${totalStamps} complete! All stamps collected.`
        : `${effectiveCount}/${totalStamps} stamps collected!`;
  }

  if (Number.isFinite(Number(stepOrder)) && Number(stepOrder) > 0 && !canUseTestMode) {
    const sNum = Math.floor(Number(stepOrder));
    if (!completedSteps.includes(sNum)) completedSteps.push(sNum);
  }

  const totalStamps = isCollection
    ? Math.max(materializedTriggerIds.length, Array.isArray(def.triggers) ? def.triggers.length : 0)
    : 0;
  const reachedAllStamps = isCollection && totalStamps > 0 && collected.length >= totalStamps;
  const nowCompleted = !resetVisit && (Boolean(completed) || reachedAllStamps);

  if (canUseTestMode) {
    return {
      activityId: cleanId,
      testMode: true,
      verifiedIrl: false,
      duplicateStamp,
      dynamicMessage: dynamicMessage || 'Owner Test Mode simulated (no live badge or counter written).',
      collectedCount: cleanTrig && isCollection && !collected.includes(cleanTrig) ? collected.length + 1 : collected.length,
      totalStamps,
      completed: nowCompleted,
      badgeAwarded: null
    };
  }

  const prevCompleted = Number(existingRow?.completed || 0) === 1;
  const nextCompletionCount = Number(existingRow?.completion_count || 0) + (nowCompleted && (!prevCompleted || replayablePerVisit) && !duplicateStamp ? 1 : 0);
  const nextReplayCount = Number(existingRow?.replay_count || 0) + (nowCompleted && prevCompleted && replayablePerVisit && !duplicateStamp ? 1 : 0);
  const nextPlayCount = Number(existingRow?.play_count || 0) + 1;
  const nextCompletedFlag = resetVisit ? 0 : nowCompleted || prevCompleted ? 1 : 0;
  const nextCompletedAt = nowCompleted ? now : existingRow?.completed_at || '';

  const stateJson = JSON.stringify({
    collectedTriggerIds: collected,
    unlockedLinkIds,
    completedSteps
  });

  if (existingRow) {
    await db.run(
      `UPDATE activity_user_progress
       SET state_json = ?, completed = ?, play_count = ?, completion_count = ?,
           replay_count = ?, last_played_at = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`,
      [stateJson, nextCompletedFlag, nextPlayCount, nextCompletionCount, nextReplayCount, now, nextCompletedAt, now, existingRow.id]
    );
  } else {
    await db.run(
      `INSERT INTO activity_user_progress (
        id, activity_id, parcel_id, user_sub, state_json, completed, play_count,
        completion_count, replay_count, last_played_at, completed_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        generateFrameworkId('aprg'),
        cleanId,
        row.parcel_id,
        userSub,
        stateJson,
        nextCompletedFlag,
        nextPlayCount,
        nextCompletionCount,
        nextReplayCount,
        now,
        nextCompletedAt,
        now,
        now
      ]
    );
  }

  if (!duplicateStamp) {
    await db.run(
      `UPDATE land_activities
       SET play_count = play_count + 1,
           completion_count = completion_count + ?,
           updated_at = ?
       WHERE id = ?`,
      [nowCompleted && (!prevCompleted || replayablePerVisit) ? 1 : 0, now, cleanId]
    );
  }

  let badgeResult = null;
  if (nowCompleted && (!duplicateStamp || !prevCompleted)) {
    const effective = await resolveEffectiveActivityReward(db, { parcelId: row.parcel_id, activity: { definition: def } });
    const reward = effective.reward;
    if (reward && (reward.rewardType === 'badge' || row.template_id === 'secret-phrase-vault')) {
      badgeResult = await awardActivityBadge(db, {
        userSub,
        activityId: cleanId,
        parcelId: row.parcel_id,
        templateId: row.template_id || '',
        badgeLabel: reward.label || row.title,
        badgeDescription: reward.description || '',
        hudTheme: def?.interfaceHints?.hudTheme || 'neon',
        verifiedIrl: presence.verifiedIrl,
        allowReplayIncrement: replayablePerVisit
      });
    }
  }

  return {
    activityId: cleanId,
    testMode: false,
    verifiedIrl: presence.verifiedIrl,
    distanceMeters: presence.distanceMeters,
    gpsDriftWarning: Boolean(presence.gpsDriftWarning),
    duplicateStamp,
    dynamicMessage,
    collectedTriggerIds: collected,
    collectedCount: collected.length,
    totalStamps,
    completed: nextCompletedFlag === 1,
    completionCount: nextCompletionCount,
    replayCount: nextReplayCount,
    replayablePerVisit,
    badgeAwarded: badgeResult?.awarded ? badgeResult.badge : null,
    badgeSkippedReason: badgeResult && !badgeResult.awarded ? badgeResult.reason : ''
  };
}

/**
 * Evaluates a private/ephemeral slash command (e.g. `/aurora`) against a parcel's
 * `chat_command` triggers without broadcasting the secret phrase into Land Chat.
 * Respects `chat_access_mode` and DAO `requirePresenceChat`, never leaks the expected
 * command on misses, scrubs `on_land_unlock` full-res URLs when remote, and persists
 * server-verified per-user link unlocks + optional `Vault Keyholder` IRL badge.
 */
export async function evaluateParcelChatCommand(
  db,
  {
    parcelId,
    command,
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    lat = null,
    lng = null,
    accuracy = null,
    testMode = false
  }
) {
  const normCmd = normalizeChatCommand(command);
  if (!normCmd || normCmd.length < 2 || normCmd.length > 64) {
    throw new McpServiceError('Enter a slash command starting with "/" (e.g., /clue).', 400);
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const cleanParcelId = roleCtx.parcel.parcelId;
  const isManager = !roleCtx.isAgent && (roleCtx.isLandholderPreDao || roleCtx.isDaoMember);
  const canUseTestMode = Boolean(testMode) && isManager;

  // Honor parcel chat_access_mode (open | contributors | whitelist) when configured
  const chatAccessMode = String(roleCtx.landSettings?.chatAccessMode || 'open').toLowerCase();
  if (!isManager && chatAccessMode !== 'open') {
    if (!roleCtx.actorSub) {
      throw new McpServiceError('Sign in required to use slash commands on this Land.', 401);
    }
    if (chatAccessMode === 'whitelist') {
      const wl = await db
        .get(
          'SELECT 1 AS ok FROM land_chat_whitelist WHERE parcel_id = ? AND user_sub = ? LIMIT 1',
          [cleanParcelId, roleCtx.actorSub]
        )
        .catch(() => null);
      if (!wl) {
        throw new McpServiceError('Land Chat slash commands are limited to whitelisted members on this Land.', 403, {
          code: 'CHAT_ACCESS_DENIED'
        });
      }
    } else if (chatAccessMode === 'contributors') {
      const contrib = await db
        .get(
          'SELECT 1 AS ok FROM sculptures WHERE parcel_id = ? AND owner_sub = ? AND hidden = 0 LIMIT 1',
          [cleanParcelId, roleCtx.actorSub]
        )
        .catch(() => null);
      if (!contrib) {
        throw new McpServiceError('Land Chat slash commands are limited to Land contributors.', 403, {
          code: 'CHAT_ACCESS_DENIED'
        });
      }
    }
  }

  const presence = evaluateOnLandPresence({
    parcel: roleCtx.parcel,
    isAgent: roleCtx.isAgent,
    lat,
    lng,
    accuracy
  });

  if (roleCtx.dao?.requirePresenceChat && !isManager && !roleCtx.isAgent && !presence.verifiedIrl) {
    throw new McpServiceError('On-land GPS presence is required to use Land Chat commands on this DAO Land.', 403, {
      code: 'CHAT_PRESENCE_REQUIRED',
      distanceMeters: presence.distanceMeters
    });
  }

  const rows =
    (await db.all(
      "SELECT * FROM land_triggers WHERE parcel_id = ? AND enabled = 1 AND trigger_type = 'chat_command'",
      [cleanParcelId]
    )) || [];

  const candidateHash = await sha256Hex(normCmd.toLowerCase());
  let matchedRow = null;
  let firstHint = '';
  for (const r of rows) {
    if (!firstHint && r.unlock_hint) firstHint = String(r.unlock_hint);
    const storedHash = r.unlock_secret_hash
      ? String(r.unlock_secret_hash)
      : r.chat_command
        ? await sha256Hex(normalizeChatCommand(r.chat_command).toLowerCase())
        : '';
    if (storedHash && timingSafeEqualStr(candidateHash, storedHash)) {
      matchedRow = r;
      break;
    }
  }

  if (!matchedRow) {
    // Neutral private whisper — never reveals exact expected phrase or whether a vault exists
    return {
      matched: false,
      ephemeral: true,
      parcelId: cleanParcelId,
      message: firstHint ? `Nothing stirred — hint: ${firstHint}` : 'Nothing stirred — try another phrase.',
      hint: firstHint,
      revealedLinks: [],
      announcePublicToast: false,
      publicToastText: '',
      badgeAwarded: null
    };
  }

  const now = new Date().toISOString();
  if (!canUseTestMode) {
    await db.run(
      'UPDATE land_triggers SET fire_count = fire_count + 1, last_fired_at = ?, updated_at = ? WHERE id = ?',
      [now, now, matchedRow.id]
    );
  }

  const linkedRows =
    (await db.all(
      'SELECT * FROM entity_links WHERE unlock_trigger_id = ? AND enabled = 1',
      [matchedRow.id]
    )) || [];

  const canSeeFullRes = presence.verifiedIrl || canUseTestMode || isManager;
  const revealedLinks = [];
  for (const l of linkedRows) {
    if (roleCtx.actorSub && !canUseTestMode) {
      await recordUserLinkUnlock(db, {
        linkId: l.id,
        parcelId: cleanParcelId,
        userSub: roleCtx.actorSub,
        unlockTriggerId: matchedRow.id
      });
    }
    const isOnLandGated = String(l.full_res_policy || '') === 'on_land_unlock' && !canSeeFullRes;
    revealedLinks.push({
      id: l.id,
      title: l.title,
      description: l.description || '',
      linkType: l.link_type,
      previewUrl: l.preview_url || '',
      fullResPolicy: l.full_res_policy || 'creator_url',
      fullResLocked: isOnLandGated,
      targetUrl: isOnLandGated ? '' : l.target_url || '',
      fullResUrl: isOnLandGated ? '' : l.full_res_url || l.target_url || ''
    });
  }

  const actionPayload = parseJsonSafe(matchedRow.action_payload_json, {});
  const announcePublicToast = actionPayload.announceUnlockToast !== false && !canUseTestMode;
  const actorLabel = user?.username ? `@${user.username}` : user?.name ? String(user.name).split(' ')[0] : 'An explorer';

  // Award Vault Keyholder badge when earned IRL by a signed-in human on an associated vault activity
  let badgeAwarded = null;
  if (roleCtx.actorSub && presence.verifiedIrl && !canUseTestMode) {
    const actRows =
      (await db
        .all(
          "SELECT id, title, template_id, definition_json FROM land_activities WHERE parcel_id = ? AND status = 'active' LIMIT 25",
          [cleanParcelId]
        )
        .catch(() => [])) || [];
    const parentAct = actRows.find((a) => {
      const d = parseJsonSafe(a.definition_json, {});
      return Array.isArray(d?.materialized?.triggers) && d.materialized.triggers.includes(matchedRow.id);
    });
    if (parentAct) {
      const bRes = await awardActivityBadge(db, {
        userSub: roleCtx.actorSub,
        activityId: parentAct.id,
        parcelId: cleanParcelId,
        templateId: parentAct.template_id || 'secret-phrase-vault',
        badgeLabel: 'Vault Keyholder',
        badgeDescription: 'Unsealed a Secret Phrase Vault IRL via ephemeral Land Chat command.',
        hudTheme: 'magenta',
        verifiedIrl: true
      });
      if (bRes.awarded) badgeAwarded = bRes.badge;
    }
  }

  await recordTriggerAudit(db, {
    triggerId: matchedRow.id,
    parcelId: cleanParcelId,
    eventType: canUseTestMode ? 'test_unlocked' : 'unlocked',
    actorSub: roleCtx.actorSub,
    actorRole: roleCtx.role,
    actorAddress: roleCtx.actorAddress,
    detail: { via: 'ephemeral_chat_command', verifiedIrl: presence.verifiedIrl, revealedLinkCount: revealedLinks.length }
  });

  return {
    matched: true,
    ephemeral: true,
    testMode: canUseTestMode,
    parcelId: cleanParcelId,
    unlockedTriggerId: matchedRow.id,
    triggerName: matchedRow.name,
    verifiedIrl: presence.verifiedIrl,
    distanceMeters: presence.distanceMeters,
    message: String(actionPayload.message || 'Vault unsealed! Hidden link revealed.'),
    revealedLinks,
    announcePublicToast,
    publicToastText: announcePublicToast ? `${actorLabel} unsealed a hidden vault!` : '',
    badgeAwarded
  };
}
