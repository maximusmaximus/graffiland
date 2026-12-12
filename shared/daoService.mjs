// @ts-check
/**
 * SPRAY.LAND Framework Primitive 3.5 — Structural Land DAO Governance Service.
 * - Activated in Land advanced settings by pre-DAO Landholder.
 * - First N distinct Land Chat members become the DAO (presets: 3-of-5, 5-of-9, 6-of-11).
 * - Full delegation: original Landholder becomes an ordinary DAO member (1 vote, no override).
 * - Separate presence toggles for chat, proposals, and major decisions (+ optional camera PoL).
 * - Own Robinhood Chain treasury (contracts/GraffilandLandTreasury.sol + D1 ledger mirror).
 * - Generates sorted EIP-712 quorum bundles ready for on-chain GraffilandLandTreasury.executeSpend().
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { ethers } from 'ethers';
import { McpServiceError, normalizeParcelId } from './mcp/helpers.mjs';
import { isAgentOriginatedLand } from './marketplaceService.mjs';
import {
  resolveLandDisplayName,
  slugifyLandTitle,
  validateLandTitle
} from './landVolume.mjs';
import { sanitizeAndValidateText } from './textGuard.mjs';
import { createNotification } from './notificationService.mjs';
import {
  DEFAULT_TREASURY_CHAIN_ID,
  NATIVE_TOKEN_ADDRESS,
  parcelIdToBytes32,
  proposalIdToBytes32,
  sortQuorumSignaturesAscending
} from './daoTreasuryCrypto.mjs';
import {
  fetchErc20TokenMetadata,
  verifyTreasuryDepositOnChain
} from './chainRpc.mjs';
import {
  generateFrameworkId,
  getActiveLandDaoRecord,
  requireExistingParcel,
  resolveActorLandRole
} from './frameworkPermissions.mjs';
import {
  createProposal,
  listProposals,
  respondToProposal
} from './proposalQueueService.mjs';

export const DAO_QUORUM_PRESETS = Object.freeze({
  '3-of-5': Object.freeze({ preset: '3-of-5', threshold: 3, memberCap: 5 }),
  '5-of-9': Object.freeze({ preset: '5-of-9', threshold: 5, memberCap: 9 }),
  '6-of-11': Object.freeze({ preset: '6-of-11', threshold: 6, memberCap: 11 })
});

/**
 * Consecutive unique eligible-human thresholds that trigger Land DAO readiness
 * notifications (preset tiers 5 -> 9 -> 11, then community milestones 20 -> 35 -> 50).
 */
export const DAO_ELIGIBILITY_THRESHOLDS = Object.freeze([5, 9, 11, 20, 35, 50]);
export const DAO_MIN_ELIGIBLE_USERS = 5;
export const DAO_MAX_VISITOR_NOTIFS_PER_ACTIVATION = 500;

export function resolveDaoPreset(raw) {
  const clean = String(raw || '3-of-5').trim().toLowerCase();
  const cfg = DAO_QUORUM_PRESETS[clean];
  if (!cfg) {
    throw new McpServiceError(
      `Invalid DAO preset "${raw}". Allowed presets: ${Object.keys(DAO_QUORUM_PRESETS).join(', ')}.`,
      400
    );
  }
  return cfg;
}

/**
 * Computes threshold and preset readiness summary from a Land's unique eligible human count.
 * @param {number} rawCount
 */
export function computeDaoThresholdProgress(rawCount) {
  const eligibleCount = Math.max(0, Math.floor(Number(rawCount) || 0));
  let currentThreshold = 0;
  let nextThreshold = null;
  for (const t of DAO_ELIGIBILITY_THRESHOLDS) {
    if (eligibleCount >= t) currentThreshold = t;
    else {
      nextThreshold = t;
      break;
    }
  }
  const presetList = Object.values(DAO_QUORUM_PRESETS);
  const reachedPresets = presetList.filter((p) => eligibleCount >= p.memberCap);
  const nextPreset = presetList.find((p) => eligibleCount < p.memberCap) || null;
  const highestReachedPreset =
    reachedPresets.length > 0 ? reachedPresets[reachedPresets.length - 1] : null;
  return {
    eligibleCount,
    minRequired: DAO_MIN_ELIGIBLE_USERS,
    isEligible: eligibleCount >= DAO_MIN_ELIGIBLE_USERS,
    currentThreshold,
    nextThreshold,
    reachedPresets,
    highestReachedPreset,
    nextPreset,
    thresholds: [...DAO_ELIGIBILITY_THRESHOLDS]
  };
}

let _eligibilityCheckedDbs = new WeakSet();

/**
 * Ensures `land_dao_eligibility_state` exists (idempotent on D1 and Node SQLite).
 * @param {import('./types.d.ts').DbAdapter} db
 */
export async function ensureDaoEligibilityTable(db) {
  if (!db || _eligibilityCheckedDbs.has(db)) return;
  try {
    await db.run(
      `CREATE TABLE IF NOT EXISTS land_dao_eligibility_state (
        parcel_id TEXT PRIMARY KEY,
        last_eligible_count INTEGER NOT NULL DEFAULT 0,
        last_notified_threshold INTEGER NOT NULL DEFAULT 0,
        dismissed_threshold INTEGER NOT NULL DEFAULT 0,
        wait_target_threshold INTEGER NOT NULL DEFAULT 0,
        last_notified_at TEXT NOT NULL DEFAULT '',
        dismissed_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      )`
    );
    _eligibilityCheckedDbs.add(db);
  } catch {
    // Fallback gracefully on pre-migrated / read-only DBs
  }
}

/**
 * Discovers distinct eligible signed-in humans on a Land in earliest chronological order
 * (Hybrid eligibility: Landholder seat #1 + First-Spark awakener on agent-claimed lands +
 * earliest verified in-person AR/GPS visitors, art contributors, and Land Chat members).
 *
 * Anonymous fingerprints (`s:...`, `g:...`) and AI agents (`agent:...`) are excluded.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   parcelId: string,
 *   landholderUser?: any,
 *   landholderSub?: string,
 *   limit?: number | null,
 *   hydrateLimit?: number | null
 * }} params
 */
export async function resolveEligibleDaoParticipants(
  db,
  { parcelId, landholderUser = null, landholderSub = '', limit = null, hydrateLimit = null }
) {
  const cleanParcelId = normalizeParcelId(parcelId);

  // Separate resilient queries so lightweight test/legacy schemas without optional tables never fail
  const [chatMsgRows, chatGrantRows, whitelistRows, irlViewRows, sculptureRows, contributorRows] =
    await Promise.all([
      db
        .all(
          `SELECT m.sender_sub AS user_sub, MIN(m.created_at) AS first_seen_at
           FROM sculpture_chat_messages m
           LEFT JOIN sculptures s ON s.id = m.sculpture_id
           WHERE (m.sculpture_id = ? OR (s.parcel_id = ? AND s.hidden = 0))
             AND m.sender_sub != '' AND m.sender_sub NOT LIKE 'agent:%'
           GROUP BY m.sender_sub`,
          [cleanParcelId, cleanParcelId]
        )
        .catch(() => []),
      db
        .all(
          `SELECT g.requester_sub AS user_sub, MIN(g.created_at) AS first_seen_at
           FROM sculpture_chat_grants g
           LEFT JOIN sculptures s ON s.id = g.sculpture_id
           WHERE g.status = 'granted'
             AND (g.sculpture_id = ? OR (s.parcel_id = ? AND s.hidden = 0))
             AND g.requester_sub != '' AND g.requester_sub NOT LIKE 'agent:%'
           GROUP BY g.requester_sub`,
          [cleanParcelId, cleanParcelId]
        )
        .catch(() => []),
      db
        .all(
          `SELECT w.user_sub AS user_sub, MIN(w.created_at) AS first_seen_at
           FROM land_chat_whitelist w
           WHERE w.parcel_id = ?
             AND w.user_sub != '' AND w.user_sub NOT LIKE 'agent:%'
           GROUP BY w.user_sub`,
          [cleanParcelId]
        )
        .catch(() => []),
      db
        .all(
          `SELECT SUBSTR(viewer_key, 3) AS user_sub, MIN(last_counted_at) AS first_seen_at
           FROM land_view_events
           WHERE parcel_id = ? AND view_type = 'in_person' AND viewer_key LIKE 'u:%'
           GROUP BY viewer_key`,
          [cleanParcelId]
        )
        .catch(() => []),
      db
        .all(
          `SELECT creator_sub AS user_sub, MIN(created_at) AS first_seen_at
           FROM sculptures
           WHERE parcel_id = ? AND hidden = 0
             AND creator_sub != '' AND creator_sub NOT LIKE 'agent:%'
           GROUP BY creator_sub`,
          [cleanParcelId]
        )
        .catch(() => []),
      db
        .all(
          `SELECT contributor_sub AS user_sub, MIN(created_at) AS first_seen_at
           FROM land_contributors
           WHERE parcel_id = ?
             AND contributor_sub != '' AND contributor_sub NOT LIKE 'agent:%'
           GROUP BY contributor_sub`,
          [cleanParcelId]
        )
        .catch(() => [])
    ]);

  /** @type {Map<string, { userSub: string, firstSeenAt: string, source: string, sources: Set<string> }>} */
  const earliestBySub = new Map();
  const ingestRows = (rows, source) => {
    for (const r of rows || []) {
      const sub = String(r?.user_sub || '').trim();
      if (!sub || sub.startsWith('agent:')) continue;
      const seenAt = String(r?.first_seen_at || '');
      const existing = earliestBySub.get(sub);
      if (!existing) {
        earliestBySub.set(sub, {
          userSub: sub,
          firstSeenAt: seenAt,
          source,
          sources: new Set([source])
        });
      } else {
        existing.sources.add(source);
        if (seenAt && (!existing.firstSeenAt || seenAt < existing.firstSeenAt)) {
          existing.firstSeenAt = seenAt;
          existing.source = source;
        }
      }
    }
  };

  ingestRows(chatMsgRows, 'chat_member');
  ingestRows(chatGrantRows, 'chat_member');
  ingestRows(whitelistRows, 'chat_member');
  ingestRows(irlViewRows, 'in_person_visit');
  ingestRows(sculptureRows, 'art_contributor');
  ingestRows(contributorRows, 'art_contributor');

  const sortedParticipants = Array.from(earliestBySub.values()).sort((a, b) => {
    if (a.firstSeenAt !== b.firstSeenAt) {
      if (!a.firstSeenAt) return 1;
      if (!b.firstSeenAt) return -1;
      return a.firstSeenAt.localeCompare(b.firstSeenAt);
    }
    return a.userSub.localeCompare(b.userSub);
  });

  const maxItems =
    limit !== null && limit !== undefined && Number.isFinite(Number(limit)) && Number(limit) > 0
      ? Math.floor(Number(limit))
      : Infinity;

  /** @type {Array<{ userSub: string, source: string, sources: string[], firstSeenAt: string }>} */
  const orderedSubs = [];
  const seen = new Set();

  // Original landholder becomes ordinary seat #1 upon full delegation (if human)
  const holderSub = String(landholderUser?.id || landholderSub || '').trim();
  if (holderSub && !holderSub.startsWith('agent:') && orderedSubs.length < maxItems) {
    const existingInfo = earliestBySub.get(holderSub);
    orderedSubs.push({
      userSub: holderSub,
      source: 'landholder_delegated',
      sources: existingInfo
        ? ['landholder_delegated', ...Array.from(existingInfo.sources)]
        : ['landholder_delegated'],
      firstSeenAt: existingInfo?.firstSeenAt || ''
    });
    seen.add(holderSub);
  }

  // Guaranteed Founding DAO Seat for the First-Spark human who awakened an agent-claimed land
  const [stewardRow, deedRow] = await Promise.all([
    db
      .get(
        'SELECT first_human_sub, steward_sub, steward_type FROM land_steward_state WHERE parcel_id = ?',
        [cleanParcelId]
      )
      .catch(() => null),
    db
      .get('SELECT original_steward_address FROM land_deed_nfts WHERE parcel_id = ?', [cleanParcelId])
      .catch(() => null)
  ]);
  const agentOriginated = await isAgentOriginatedLand(db, stewardRow, deedRow);
  const firstSparkSub = String(stewardRow?.first_human_sub || '').trim();
  if (
    agentOriginated &&
    firstSparkSub &&
    !firstSparkSub.startsWith('agent:') &&
    !seen.has(firstSparkSub) &&
    orderedSubs.length < maxItems
  ) {
    const existingInfo = earliestBySub.get(firstSparkSub);
    orderedSubs.push({
      userSub: firstSparkSub,
      source: 'first_spark_awakener',
      sources: existingInfo
        ? ['first_spark_awakener', ...Array.from(existingInfo.sources)]
        : ['first_spark_awakener'],
      firstSeenAt: existingInfo?.firstSeenAt || ''
    });
    seen.add(firstSparkSub);
  }

  for (const entry of sortedParticipants) {
    if (seen.has(entry.userSub)) continue;
    orderedSubs.push({
      userSub: entry.userSub,
      source: entry.source,
      sources: Array.from(entry.sources),
      firstSeenAt: entry.firstSeenAt
    });
    seen.add(entry.userSub);
    if (orderedSubs.length >= maxItems) break;
  }

  const maxHydrate =
    hydrateLimit !== null &&
    hydrateLimit !== undefined &&
    Number.isFinite(Number(hydrateLimit)) &&
    Number(hydrateLimit) >= 0
      ? Math.floor(Number(hydrateLimit))
      : orderedSubs.length;

  const hydrated = [];
  for (let i = 0; i < orderedSubs.length; i += 1) {
    const item = orderedSubs[i];
    if (i >= maxHydrate) {
      hydrated.push({
        userSub: item.userSub,
        walletAddress: '',
        hasWallet: false,
        displayName: item.userSub.slice(0, 80),
        seatIndex: i + 1,
        source: item.source,
        sources: item.sources,
        firstSeenAt: item.firstSeenAt
      });
      continue;
    }
    const uRow = await db
      .get(
        'SELECT id, name, username, wallet_address, custom_payout_address FROM users WHERE id = ?',
        [item.userSub]
      )
      .catch(() => null);
    const walletAddress =
      (uRow?.custom_payout_address && ethers.isAddress(uRow.custom_payout_address)
        ? ethers.getAddress(uRow.custom_payout_address)
        : uRow?.wallet_address && ethers.isAddress(uRow.wallet_address)
          ? ethers.getAddress(uRow.wallet_address)
          : '') ||
      (item.userSub === holderSub && landholderUser?.wallet_address
        ? ethers.getAddress(landholderUser.wallet_address)
        : '');
    hydrated.push({
      userSub: item.userSub,
      walletAddress,
      hasWallet: Boolean(walletAddress),
      displayName: String(uRow?.username || uRow?.name || item.userSub).trim().slice(0, 80),
      seatIndex: i + 1,
      source: item.source,
      sources: item.sources,
      firstSeenAt: item.firstSeenAt
    });
  }

  return hydrated;
}

/**
 * Backward-compatible alias returning the earliest N eligible human DAO candidates
 * (Landholder seat #1 + First-Spark awakener on agent lands + earliest verified IRL
 * visitors, art contributors, and Land Chat members).
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, landholderUser: any, memberCap: number }} params
 */
export async function resolveFirstNChatMembers(db, { parcelId, landholderUser, memberCap }) {
  return resolveEligibleDaoParticipants(db, {
    parcelId,
    landholderUser,
    limit: memberCap,
    hydrateLimit: memberCap
  });
}

/**
 * Reads land display metadata, active marketplace listing status, and pending proposal count.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {string} parcelId
 */
async function loadLandConversionContext(db, parcelId) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const [curationRow, listingRow, pendingRow, settingsRow] = await Promise.all([
    db
      .get(
        'SELECT custom_name, curation_note, previous_slugs_json FROM parcel_curations WHERE parcel_id = ?',
        [cleanParcelId]
      )
      .catch(() =>
        db
          .get('SELECT custom_name, curation_note FROM parcel_curations WHERE parcel_id = ?', [
            cleanParcelId
          ])
          .catch(() => null)
      ),
    db
      .get(
        "SELECT id, price_eth, status FROM land_marketplace_listings WHERE parcel_id = ? AND status = 'active' LIMIT 1",
        [cleanParcelId]
      )
      .catch(() => null),
    db
      .get(
        "SELECT COUNT(*) AS cnt FROM proposal_queues WHERE parcel_id = ? AND status = 'pending'",
        [cleanParcelId]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get('SELECT frozen FROM land_settings WHERE parcel_id = ?', [cleanParcelId])
      .catch(() => null)
  ]);
  const customName = String(curationRow?.custom_name || '').trim();
  const curationNote = String(curationRow?.curation_note || '').trim();
  const displayName = resolveLandDisplayName({ customName, parcelId: cleanParcelId });
  return {
    customName,
    curationNote,
    previousSlugsJson: String(curationRow?.previous_slugs_json || '[]'),
    displayName,
    hasActiveMarketplaceListing: Boolean(listingRow?.id),
    activeListingId: String(listingRow?.id || ''),
    activeListingPriceEth: listingRow?.price_eth !== undefined ? Number(listingRow.price_eth) : null,
    pendingProposalsCount: Number(pendingRow?.cnt || 0),
    isFrozen: Number(settingsRow?.frozen || 0) === 1
  };
}

/**
 * Checks whether a parcel crossed a new DAO eligibility threshold (5, 9, 11, 20, 35, 50)
 * and idempotently notifies its human Landholder once per consecutive milestone.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, nowMs?: number, notifyMobileFn?: Function | null }} params
 */
export async function syncLandDaoEligibilityNotification(
  db,
  { parcelId, nowMs = Date.now(), notifyMobileFn = null }
) {
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanParcelId) return { notified: false, reason: 'invalid_parcel' };

  const activeDao = await getActiveLandDaoRecord(db, cleanParcelId);
  if (activeDao) return { notified: false, reason: 'dao_already_active' };

  let parcelCtx = null;
  try {
    parcelCtx = await requireExistingParcel(db, cleanParcelId);
  } catch {
    return { notified: false, reason: 'parcel_not_found' };
  }
  const ownerSub = String(parcelCtx?.ownerSub || '').trim();
  if (!ownerSub || ownerSub.startsWith('agent:')) {
    return { notified: false, reason: 'non_human_owner' };
  }

  await ensureDaoEligibilityTable(db);
  const participants = await resolveEligibleDaoParticipants(db, {
    parcelId: cleanParcelId,
    landholderSub: ownerSub,
    hydrateLimit: 0
  });
  const progress = computeDaoThresholdProgress(participants.length);
  const nowIso = new Date(nowMs).toISOString();

  const existing = await db
    .get('SELECT * FROM land_dao_eligibility_state WHERE parcel_id = ?', [cleanParcelId])
    .catch(() => null);

  const prevNotified = Number(existing?.last_notified_threshold || 0);
  const prevDismissed = Number(existing?.dismissed_threshold || 0);
  const waitTarget = Number(existing?.wait_target_threshold || 0);

  if (!progress.isEligible || progress.currentThreshold <= 0) {
    await db
      .run(
        `INSERT INTO land_dao_eligibility_state (
           parcel_id, last_eligible_count, last_notified_threshold, dismissed_threshold,
           wait_target_threshold, last_notified_at, dismissed_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(parcel_id) DO UPDATE SET
           last_eligible_count = excluded.last_eligible_count,
           updated_at = excluded.updated_at`,
        [
          cleanParcelId,
          progress.eligibleCount,
          prevNotified,
          prevDismissed,
          waitTarget,
          String(existing?.last_notified_at || ''),
          String(existing?.dismissed_at || ''),
          nowIso
        ]
      )
      .catch(() => {});
    return { notified: false, reason: 'below_threshold', ...progress };
  }

  const alreadyHandledThreshold = Math.max(prevNotified, prevDismissed);
  const waitingForHigher = waitTarget > 0 && progress.currentThreshold < waitTarget;
  if (progress.currentThreshold <= alreadyHandledThreshold || waitingForHigher) {
    await db
      .run(
        `UPDATE land_dao_eligibility_state
         SET last_eligible_count = ?, updated_at = ?
         WHERE parcel_id = ?`,
        [progress.eligibleCount, nowIso, cleanParcelId]
      )
      .catch(() => {});
    return {
      notified: false,
      reason: waitingForHigher ? 'waiting_for_target_threshold' : 'already_notified_or_dismissed',
      waitTargetThreshold: waitTarget,
      ...progress
    };
  }

  const landMeta = await loadLandConversionContext(db, cleanParcelId);
  const landName = landMeta.displayName;
  const threshold = progress.currentThreshold;
  const presetLabel = progress.highestReachedPreset?.preset || '3-of-5';
  const isFirstMilestone = prevNotified === 0 && prevDismissed === 0;
  const title = isFirstMilestone
    ? `🏛️ "${landName}" can now become a DAO!`
    : `🏛️ "${landName}" reached ${threshold} eligible users!`;
  const nextHint = progress.nextThreshold
    ? ` Next milestone reminder: ${progress.nextThreshold} users.`
    : '';
  const message = isFirstMilestone
    ? `${progress.eligibleCount} verified humans have joined "${landName}" — enough to delegate it to a permanent ${presetLabel} community DAO with founding Custodians.`
    : `${progress.eligibleCount} verified humans now participate on "${landName}" (unlocked up to ${presetLabel} Custodians). Convert now or wait for more Custodians.${nextHint}`;

  const notif = await createNotification(db, {
    userSub: ownerSub,
    category: 'governance_proposals',
    severity: 'success',
    title,
    message,
    parcelId: cleanParcelId,
    actionType: 'dao_eligibility_prompt',
    actionLabel: 'Convert to DAO',
    dedupeKey: `dao_eligible:${cleanParcelId}:t${threshold}`,
    meta: {
      parcelId: cleanParcelId,
      landTitle: landName,
      threshold,
      eligibleCount: progress.eligibleCount,
      nextThreshold: progress.nextThreshold,
      recommendedPreset: presetLabel,
      reachedPresets: progress.reachedPresets.map((p) => p.preset),
      previousThreshold: alreadyHandledThreshold
    }
  }).catch(() => null);

  const nextWaitTarget = waitTarget > 0 && progress.currentThreshold >= waitTarget ? 0 : waitTarget;
  await db
    .run(
      `INSERT INTO land_dao_eligibility_state (
         parcel_id, last_eligible_count, last_notified_threshold, dismissed_threshold,
         wait_target_threshold, last_notified_at, dismissed_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(parcel_id) DO UPDATE SET
         last_eligible_count = excluded.last_eligible_count,
         last_notified_threshold = excluded.last_notified_threshold,
         wait_target_threshold = excluded.wait_target_threshold,
         last_notified_at = excluded.last_notified_at,
         updated_at = excluded.updated_at`,
      [
        cleanParcelId,
        progress.eligibleCount,
        threshold,
        prevDismissed,
        nextWaitTarget,
        nowIso,
        String(existing?.dismissed_at || ''),
        nowIso
      ]
    )
    .catch(() => {});

  if (notif) {
    notifyMobileFn?.({
      userId: ownerSub,
      type: 'dao_eligibility_reached',
      parcelId: cleanParcelId,
      threshold,
      eligibleCount: progress.eligibleCount,
      preset: presetLabel
    });
  }

  return {
    notified: Boolean(notif),
    notification: notif,
    threshold,
    ...progress
  };
}

/**
 * Syncs DAO eligibility notifications across up to `maxParcels` non-DAO owned lands for a user.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ userSub: string, maxParcels?: number }} params
 */
export async function syncUserDaoEligibilityNotifications(db, { userSub, maxParcels = 25 }) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub || cleanSub.startsWith('agent:')) return [];
  const cap = Math.max(1, Math.min(100, Math.floor(Number(maxParcels) || 25)));

  const ownedRows = await db
    .all(
      `SELECT DISTINCT p.parcel_id
       FROM (
         SELECT parcel_id FROM land_deed_nfts WHERE owner_sub = ?
         UNION
         SELECT parcel_id FROM land_steward_state WHERE steward_sub = ? AND status IN ('dormant', 'awakened')
         UNION
         SELECT parcel_id FROM land_parcels WHERE first_claimant_sub = ?
       ) p
       WHERE p.parcel_id NOT IN (SELECT parcel_id FROM land_daos WHERE status = 'active')
       LIMIT ?`,
      [cleanSub, cleanSub, cleanSub, cap]
    )
    .catch(() => []);

  const created = [];
  for (const row of ownedRows || []) {
    if (!row?.parcel_id) continue;
    const res = await syncLandDaoEligibilityNotification(db, { parcelId: row.parcel_id }).catch(
      () => null
    );
    if (res?.notified && res.notification) created.push(res.notification);
  }
  return created;
}

/**
 * Dismisses a Land DAO eligibility notification (`reject` or `wait` for a higher threshold)
 * while scheduling future notifications at the next consecutive threshold.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   parcelId: string,
 *   user: any,
 *   mode?: 'reject' | 'wait' | 'dismiss',
 *   threshold?: number,
 *   waitTargetThreshold?: number,
 *   notificationId?: string,
 *   nowMs?: number
 * }} params
 */
export async function dismissLandDaoEligibilityPrompt(
  db,
  {
    parcelId,
    user,
    mode = 'reject',
    threshold = 0,
    waitTargetThreshold = 0,
    notificationId = '',
    nowMs = Date.now()
  }
) {
  if (!user?.id) throw new McpServiceError('Google sign-in required.', 401);
  const roleCtx = await resolveActorLandRole(db, { parcelId, user });
  if (roleCtx.isAgent) {
    throw new McpServiceError('Only the human Landholder can dismiss DAO prompts.', 403);
  }
  if (!roleCtx.isLandholderPreDao && !roleCtx.isDaoActive) {
    throw new McpServiceError('Only the current Landholder can dismiss this DAO prompt.', 403);
  }

  const pid = roleCtx.parcel.parcelId;
  await ensureDaoEligibilityTable(db);
  const participants = await resolveEligibleDaoParticipants(db, {
    parcelId: pid,
    landholderUser: user,
    hydrateLimit: 0
  });
  const progress = computeDaoThresholdProgress(participants.length);
  const existing = await db
    .get('SELECT * FROM land_dao_eligibility_state WHERE parcel_id = ?', [pid])
    .catch(() => null);

  const reqThreshold = Math.max(0, Math.floor(Number(threshold) || 0));
  const effectiveDismissed = Math.max(
    Number(existing?.dismissed_threshold || 0),
    Number(existing?.last_notified_threshold || 0),
    progress.currentThreshold,
    reqThreshold
  );

  const cleanMode = mode === 'wait' ? 'wait' : mode === 'dismiss' ? 'dismiss' : 'reject';
  const defaultNext =
    DAO_ELIGIBILITY_THRESHOLDS.find((t) => t > effectiveDismissed) || null;
  let resolvedWaitTarget = 0;
  if (cleanMode === 'wait') {
    const reqWait = Math.floor(Number(waitTargetThreshold) || 0);
    if (reqWait > effectiveDismissed && DAO_ELIGIBILITY_THRESHOLDS.includes(reqWait)) {
      resolvedWaitTarget = reqWait;
    } else if (defaultNext) {
      resolvedWaitTarget = defaultNext;
    }
  }

  const nowIso = new Date(nowMs).toISOString();
  await db.run(
    `INSERT INTO land_dao_eligibility_state (
       parcel_id, last_eligible_count, last_notified_threshold, dismissed_threshold,
       wait_target_threshold, last_notified_at, dismissed_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(parcel_id) DO UPDATE SET
       last_eligible_count = excluded.last_eligible_count,
       dismissed_threshold = excluded.dismissed_threshold,
       wait_target_threshold = excluded.wait_target_threshold,
       dismissed_at = excluded.dismissed_at,
       updated_at = excluded.updated_at`,
    [
      pid,
      progress.eligibleCount,
      Math.max(Number(existing?.last_notified_threshold || 0), effectiveDismissed),
      effectiveDismissed,
      resolvedWaitTarget,
      String(existing?.last_notified_at || ''),
      nowIso,
      nowIso
    ]
  );

  // Mark matching DAO eligibility notifications as read for this landholder
  await db
    .run(
      `UPDATE user_notifications
       SET read_at = ?
       WHERE user_sub = ? AND parcel_id = ? AND action_type = 'dao_eligibility_prompt' AND read_at = ''`,
      [nowIso, String(user.id), pid]
    )
    .catch(() => {});
  if (notificationId) {
    await db
      .run(
        `UPDATE user_notifications
         SET read_at = ?
         WHERE id = ? AND user_sub = ? AND read_at = ''`,
        [nowIso, String(notificationId), String(user.id)]
      )
      .catch(() => {});
  }

  const nextReminderThreshold = resolvedWaitTarget || defaultNext;
  return {
    ok: true,
    parcelId: pid,
    mode: cleanMode,
    eligibleCount: progress.eligibleCount,
    dismissedThreshold: effectiveDismissed,
    waitTargetThreshold: resolvedWaitTarget,
    nextThreshold: nextReminderThreshold
  };
}

/**
 * Returns rich eligibility preview data for the multi-step DAO conversion wizard.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, user: any, onChainConfigured?: boolean }} params
 */
export async function getLandDaoEligibilityPreview(
  db,
  { parcelId, user, onChainConfigured = false }
) {
  if (!user?.id) throw new McpServiceError('Google sign-in required.', 401);
  const roleCtx = await resolveActorLandRole(db, { parcelId, user });
  const pid = roleCtx.parcel.parcelId;

  await ensureDaoEligibilityTable(db);
  const [participants, landMeta, stateRow] = await Promise.all([
    resolveEligibleDaoParticipants(db, {
      parcelId: pid,
      landholderUser: roleCtx.isLandholderPreDao ? user : null,
      landholderSub: roleCtx.parcel.ownerSub,
      hydrateLimit: 11
    }),
    loadLandConversionContext(db, pid),
    db
      .get('SELECT * FROM land_dao_eligibility_state WHERE parcel_id = ?', [pid])
      .catch(() => null)
  ]);

  const progress = computeDaoThresholdProgress(participants.length);
  const custodianPreview = participants.slice(0, 11);

  return {
    parcelId: pid,
    displayName: landMeta.displayName,
    customName: landMeta.customName,
    curationNote: landMeta.curationNote,
    active: roleCtx.isDaoActive,
    canActivateDao: roleCtx.isLandholderPreDao && !roleCtx.isDaoActive,
    isFrozen: landMeta.isFrozen,
    hasActiveMarketplaceListing: landMeta.hasActiveMarketplaceListing,
    activeListingId: landMeta.activeListingId,
    activeListingPriceEth: landMeta.activeListingPriceEth,
    pendingProposalsCount: landMeta.pendingProposalsCount,
    onChainConfigured: Boolean(onChainConfigured),
    ...progress,
    presets: Object.values(DAO_QUORUM_PRESETS).map((p) => ({
      ...p,
      reached: progress.eligibleCount >= p.memberCap,
      needed: Math.max(0, p.memberCap - progress.eligibleCount)
    })),
    waitOptions: DAO_ELIGIBILITY_THRESHOLDS.filter((t) => t > progress.currentThreshold),
    custodianPreview,
    nonSeatedVisitorCount: Math.max(0, participants.length - (progress.highestReachedPreset?.memberCap || 5)),
    landSettings: roleCtx.landSettings,
    eligibilityState: {
      lastNotifiedThreshold: Number(stateRow?.last_notified_threshold || 0),
      dismissedThreshold: Number(stateRow?.dismissed_threshold || 0),
      waitTargetThreshold: Number(stateRow?.wait_target_threshold || 0)
    }
  };
}

/**
 * Lists all owned lands partitioned into eligible (>= 5 unique verified humans),
 * almost-eligible (< 5), and already-active DAOs for the signed-in user (`/dao` guide page).
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ user: any, onChainConfigured?: boolean }} params
 */
export async function listDaoEligibleLandsForUser(db, { user, onChainConfigured = false }) {
  if (!user?.id) throw new McpServiceError('Google sign-in required.', 401);
  const userId = String(user.id).trim();

  const [ownedRows, activeDaoRows] = await Promise.all([
    db
      .all(
        `SELECT DISTINCT p.parcel_id
         FROM (
           SELECT parcel_id FROM land_deed_nfts WHERE owner_sub = ?
           UNION
           SELECT parcel_id FROM land_steward_state WHERE steward_sub = ? AND status IN ('dormant', 'awakened')
           UNION
           SELECT parcel_id FROM land_parcels WHERE first_claimant_sub = ?
         ) p`,
        [userId, userId, userId]
      )
      .catch(() => []),
    db
      .all(
        `SELECT d.parcel_id, d.preset, d.quorum_threshold, d.member_cap, d.activated_at, m.seat_index,
                COALESCE(pc.custom_name, '') AS custom_name,
                COALESCE(pc.curation_note, '') AS curation_note
         FROM land_dao_members m
         INNER JOIN land_daos d ON d.parcel_id = m.parcel_id AND d.status = 'active'
         LEFT JOIN parcel_curations pc ON pc.parcel_id = d.parcel_id
         WHERE m.user_sub = ? AND m.status = 'active'
         ORDER BY d.activated_at DESC`,
        [userId]
      )
      .catch(() => [])
  ]);

  const activeDaoSet = new Set((activeDaoRows || []).map((r) => r.parcel_id));
  const activeDaoLands = (activeDaoRows || []).map((r) => ({
    parcelId: r.parcel_id,
    displayName: resolveLandDisplayName({ customName: r.custom_name || '', parcelId: r.parcel_id }),
    customName: r.custom_name || '',
    curationNote: r.curation_note || '',
    preset: r.preset,
    quorumThreshold: Number(r.quorum_threshold),
    memberCap: Number(r.member_cap),
    seatIndex: Number(r.seat_index),
    activatedAt: r.activated_at
  }));

  const eligibleLands = [];
  const almostEligibleLands = [];

  for (const row of ownedRows || []) {
    const pid = normalizeParcelId(row?.parcel_id);
    if (!pid || activeDaoSet.has(pid)) continue;
    const activeRec = await getActiveLandDaoRecord(db, pid);
    if (activeRec) continue;

    // Verify caller is still canonical pre-DAO owner (e.g. deed wasn't sold)
    let roleCtx = null;
    try {
      roleCtx = await resolveActorLandRole(db, { parcelId: pid, user });
    } catch {
      continue;
    }
    if (!roleCtx.isLandholderPreDao || roleCtx.isDaoActive) continue;

    const [participants, landMeta] = await Promise.all([
      resolveEligibleDaoParticipants(db, {
        parcelId: pid,
        landholderUser: user,
        hydrateLimit: 11
      }),
      loadLandConversionContext(db, pid)
    ]);
    const progress = computeDaoThresholdProgress(participants.length);
    const entry = {
      parcelId: pid,
      displayName: landMeta.displayName,
      customName: landMeta.customName,
      curationNote: landMeta.curationNote,
      isFrozen: landMeta.isFrozen,
      hasActiveMarketplaceListing: landMeta.hasActiveMarketplaceListing,
      activeListingPriceEth: landMeta.activeListingPriceEth,
      pendingProposalsCount: landMeta.pendingProposalsCount,
      eligibleCount: progress.eligibleCount,
      minRequired: DAO_MIN_ELIGIBLE_USERS,
      neededForMinimum: Math.max(0, DAO_MIN_ELIGIBLE_USERS - progress.eligibleCount),
      currentThreshold: progress.currentThreshold,
      nextThreshold: progress.nextThreshold,
      reachedPresets: progress.reachedPresets.map((p) => p.preset),
      recommendedPreset: progress.highestReachedPreset?.preset || '3-of-5',
      custodianPreview: participants.slice(0, 5),
      onChainConfigured: Boolean(onChainConfigured)
    };
    if (progress.isEligible) {
      eligibleLands.push(entry);
    } else {
      almostEligibleLands.push(entry);
    }
  }

  eligibleLands.sort(
    (a, b) =>
      b.eligibleCount - a.eligibleCount || a.displayName.localeCompare(b.displayName)
  );
  almostEligibleLands.sort(
    (a, b) =>
      b.eligibleCount - a.eligibleCount || a.displayName.localeCompare(b.displayName)
  );

  return {
    eligibleLands,
    almostEligibleLands,
    activeDaoLands,
    summary: {
      eligibleCount: eligibleLands.length,
      almostEligibleCount: almostEligibleLands.length,
      activeDaoCount: activeDaoLands.length,
      minUsersPerDao: DAO_MIN_ELIGIBLE_USERS,
      thresholds: [...DAO_ELIGIBILITY_THRESHOLDS]
    }
  };
}

/**
 * Activates a structural Land DAO on a Land (pre-DAO Landholder only).
 * Full delegation: original Landholder becomes an ordinary Custodian (seat #1).
 * Irreversible: applies optional final name/description before locking direct edits,
 * notifies all founding Custodians (seats #1..N) AND all other signed-in eligible visitors.
 */
export async function activateLandDao(
  db,
  {
    parcelId,
    preset = '3-of-5',
    requirePresenceChat = false,
    requirePresenceProposals = false,
    requirePresenceMajorDecisions = false,
    requirePolMajorDecisions = false,
    treasuryContractAddress = '',
    treasuryChainId = DEFAULT_TREASURY_CHAIN_ID,
    finalCustomName = undefined,
    finalDescription = undefined,
    onChainBroadcastFn = null,
    user,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    notifyMobileFn = null
  }
) {
  if (!user) throw new McpServiceError('Google sign-in required to activate a Land DAO.', 401);

  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  if (roleCtx.isAgent) {
    throw new McpServiceError(
      'AI agents cannot directly activate a Land DAO; the human Landholder must activate full delegation.',
      403,
      { code: 'AGENT_DAO_ACTIVATION_FORBIDDEN' }
    );
  }
  if (roleCtx.isDaoActive) {
    throw new McpServiceError(`Land ${roleCtx.parcel.parcelId} already has an active DAO.`, 409, {
      code: 'DAO_ALREADY_ACTIVE'
    });
  }
  if (!roleCtx.isLandholderPreDao) {
    throw new McpServiceError(
      `Only the current Landholder of ${roleCtx.parcel.parcelId} can activate a Land DAO.`,
      403,
      { code: 'LANDHOLDER_REQUIRED' }
    );
  }

  const pid = roleCtx.parcel.parcelId;
  const landMeta = await loadLandConversionContext(db, pid);

  if (landMeta.hasActiveMarketplaceListing) {
    throw new McpServiceError(
      `Cancel the active marketplace listing on "${landMeta.displayName}" before converting it to a permanent Land DAO.`,
      409,
      { code: 'MARKETPLACE_LISTING_ACTIVE', listingId: landMeta.activeListingId }
    );
  }

  const presetCfg = resolveDaoPreset(preset);
  const allParticipants = await resolveEligibleDaoParticipants(db, {
    parcelId: pid,
    landholderUser: user,
    hydrateLimit: presetCfg.memberCap
  });
  const candidates = allParticipants.slice(0, presetCfg.memberCap);

  if (candidates.length < presetCfg.memberCap) {
    const needed = presetCfg.memberCap - candidates.length;
    throw new McpServiceError(
      `Cannot activate ${presetCfg.preset} DAO yet: found ${candidates.length} distinct eligible human user(s), need ${presetCfg.memberCap} (${needed} more required).`,
      409,
      {
        code: 'INSUFFICIENT_CHAT_MEMBERS',
        foundCount: candidates.length,
        requiredCount: presetCfg.memberCap,
        neededCount: needed
      }
    );
  }

  // Optional atomic final Land name & description edit strictly BEFORE locking under DAO quorum
  let resolvedName = landMeta.customName;
  let resolvedDesc = landMeta.curationNote;
  const wantsNameUpdate = finalCustomName !== undefined && finalCustomName !== null;
  const wantsDescUpdate = finalDescription !== undefined && finalDescription !== null;
  const now = new Date().toISOString();

  if (wantsNameUpdate || wantsDescUpdate) {
    if (wantsNameUpdate) {
      const rawName = String(finalCustomName).trim();
      if (rawName) {
        const titleCheck = validateLandTitle(rawName);
        if (!titleCheck.ok) {
          throw new McpServiceError(titleCheck.error || 'Invalid Land name.', 400);
        }
        resolvedName = String(titleCheck.normalized || rawName).trim();
      } else {
        resolvedName = '';
      }
    }
    if (wantsDescUpdate) {
      const rawDesc = String(finalDescription).trim();
      if (rawDesc) {
        const noteCheck = sanitizeAndValidateText(rawDesc, {
          fieldLabel: 'Land description',
          minLen: 0,
          maxLen: 240,
          singleLine: false,
          allowEmpty: true,
          allowUrls: false
        });
        if (!noteCheck.ok) {
          throw new McpServiceError(noteCheck.error || 'Invalid Land description.', 400);
        }
        resolvedDesc = noteCheck.value;
      } else {
        resolvedDesc = '';
      }
    }

    let prevSlugs = [];
    try {
      const parsed = JSON.parse(landMeta.previousSlugsJson || '[]');
      if (Array.isArray(parsed)) prevSlugs = parsed;
    } catch {
      prevSlugs = [];
    }
    const oldSlug = landMeta.customName ? slugifyLandTitle(landMeta.customName) : '';
    const newSlug = resolvedName ? slugifyLandTitle(resolvedName) : '';
    if (oldSlug && oldSlug !== newSlug && !prevSlugs.includes(oldSlug)) {
      prevSlugs = [...prevSlugs.slice(-9), oldSlug];
    }

    const ownerAddr = String(roleCtx.parcel.ownerAddress || user?.wallet_address || '').trim();
    try {
      await db.run(
        `INSERT INTO parcel_curations (
           parcel_id, owner_sub, owner_address, custom_name, curation_note, previous_slugs_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(parcel_id) DO UPDATE SET
           custom_name = excluded.custom_name,
           curation_note = excluded.curation_note,
           previous_slugs_json = excluded.previous_slugs_json,
           updated_at = excluded.updated_at`,
        [pid, roleCtx.actorSub, ownerAddr, resolvedName, resolvedDesc, JSON.stringify(prevSlugs), now]
      );
    } catch {
      await db.run(
        `INSERT INTO parcel_curations (
           parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(parcel_id) DO UPDATE SET
           custom_name = excluded.custom_name,
           curation_note = excluded.curation_note,
           updated_at = excluded.updated_at`,
        [pid, roleCtx.actorSub, ownerAddr, resolvedName, resolvedDesc, now]
      );
    }
  }

  const finalDisplayName = resolveLandDisplayName({ customName: resolvedName, parcelId: pid });

  const cleanTreasuryAddr =
    treasuryContractAddress && ethers.isAddress(treasuryContractAddress)
      ? ethers.getAddress(treasuryContractAddress)
      : '';
  const chainId = Number(treasuryChainId || DEFAULT_TREASURY_CHAIN_ID);

  await db.run(
    `INSERT INTO land_daos (
      parcel_id, status, preset, quorum_threshold, member_cap, activated_by_sub,
      original_landholder_sub, original_landholder_delegated,
      require_presence_chat, require_presence_proposals,
      require_presence_major_decisions, require_pol_major_decisions,
      treasury_contract_address, treasury_chain_id, treasury_spend_nonce,
      activated_at, updated_at
    ) VALUES (?, 'active', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [
      pid,
      presetCfg.preset,
      presetCfg.threshold,
      presetCfg.memberCap,
      roleCtx.actorSub,
      roleCtx.actorSub,
      requirePresenceChat ? 1 : 0,
      requirePresenceProposals ? 1 : 0,
      requirePresenceMajorDecisions ? 1 : 0,
      requirePolMajorDecisions ? 1 : 0,
      cleanTreasuryAddr,
      chainId,
      now,
      now
    ]
  );

  for (const m of candidates) {
    const memId = generateFrameworkId('dmem');
    await db.run(
      `INSERT INTO land_dao_members (
        id, parcel_id, user_sub, wallet_address, display_name, seat_index, source, status, joined_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      [memId, pid, m.userSub, m.walletAddress, m.displayName, m.seatIndex, m.source, now]
    );
  }

  // Mark any open DAO eligibility prompt notifications for this parcel as read
  await db
    .run(
      `UPDATE user_notifications
       SET read_at = ?
       WHERE parcel_id = ? AND action_type = 'dao_eligibility_prompt' AND read_at = ''`,
      [now, pid]
    )
    .catch(() => {});

  const dao = await getActiveLandDaoRecord(db, pid);

  const onChainActivationCalldata = {
    contractName: 'GraffilandLandTreasury',
    method: 'activateLandDao',
    contractAddress: cleanTreasuryAddr,
    chainId,
    args: {
      parcelIdBytes32: parcelIdToBytes32(pid),
      members: candidates.map((m) => m.walletAddress).filter(Boolean),
      threshold: presetCfg.threshold
    }
  };

  let onChainStatus = 'queued_calldata';
  let onChainTxHash = '';
  if (cleanTreasuryAddr && typeof onChainBroadcastFn === 'function') {
    try {
      const txOut = await onChainBroadcastFn(onChainActivationCalldata);
      if (txOut?.txHash) {
        onChainStatus = 'anchored';
        onChainTxHash = String(txOut.txHash);
      }
    } catch {
      onChainStatus = 'queued_calldata';
    }
  }

  // 1) Notify every founding Custodian (seats #1..N)
  let custodiansNotifiedCount = 0;
  const custodianSubSet = new Set();
  for (const m of candidates) {
    custodianSubSet.add(m.userSub);
    const isActivatingHolder = m.userSub === roleCtx.actorSub;
    const notif = await createNotification(db, {
      userSub: m.userSub,
      category: 'governance_proposals',
      severity: 'success',
      title: isActivatingHolder
        ? `🏛️ "${finalDisplayName}" is now a ${presetCfg.preset} DAO!`
        : `👑 You're Custodian #${m.seatIndex} of "${finalDisplayName}" DAO!`,
      message: isActivatingHolder
        ? `Irreversible delegation complete. You now hold Custodian seat #${m.seatIndex} (${presetCfg.preset} quorum) on "${finalDisplayName}". All ${candidates.length} founding Custodians and participating visitors have been notified.`
        : `You were selected as founding Custodian #${m.seatIndex} in the ${presetCfg.preset} Land DAO on "${finalDisplayName}". You can now vote on proposals, Land settings, Triggers, Links, and treasury actions!`,
      parcelId: pid,
      actionType: 'open_governance_land',
      actionLabel: 'Open Governance',
      dedupeKey: `dao_custodian:${pid}:${m.userSub}`,
      meta: {
        parcelId: pid,
        landTitle: finalDisplayName,
        preset: presetCfg.preset,
        seatIndex: m.seatIndex,
        isCustodian: true,
        onChainStatus,
        onChainTxHash,
        surfaces: ['chat', 'in_app', 'paired_agent']
      }
    }).catch(() => null);
    if (notif) custodiansNotifiedCount += 1;
    notifyMobileFn?.({
      userId: m.userSub,
      type: 'dao_activated',
      parcelId: pid,
      preset: presetCfg.preset,
      seatIndex: m.seatIndex,
      isCustodian: true
    });
  }

  // 2) Notify all other signed-in eligible visitors (IRL visits, art contributors, chat members)
  const nonSeatedVisitors = allParticipants
    .filter((p) => p?.userSub && !custodianSubSet.has(p.userSub))
    .slice(0, DAO_MAX_VISITOR_NOTIFS_PER_ACTIVATION);

  let visitorsNotifiedCount = 0;
  for (const v of nonSeatedVisitors) {
    const vNotif = await createNotification(db, {
      userSub: v.userSub,
      category: 'governance_proposals',
      severity: 'info',
      title: `🏛️ "${finalDisplayName}" became a community DAO!`,
      message: `A land you visited ("${finalDisplayName}") is now permanently governed by a ${presetCfg.preset} DAO (${candidates.length} founding Custodians). You can still visit, chat, and submit proposals for the community to vote on!`,
      parcelId: pid,
      actionType: 'open_governance_land',
      actionLabel: 'View DAO',
      dedupeKey: `dao_converted:${pid}:${v.userSub}`,
      meta: {
        parcelId: pid,
        landTitle: finalDisplayName,
        preset: presetCfg.preset,
        isCustodian: false,
        onChainStatus,
        surfaces: ['in_app']
      }
    }).catch(() => null);
    if (vNotif) visitorsNotifiedCount += 1;
  }

  return {
    activated: true,
    fullDelegationApplied: true,
    irreversible: true,
    dao,
    finalLandName: finalDisplayName,
    finalCustomName: resolvedName,
    finalDescription: resolvedDesc,
    custodiansNotifiedCount,
    visitorsNotifiedCount,
    totalEligibleVisitorsCount: allParticipants.length,
    onChainStatus,
    onChainTxHash,
    onChainActivationCalldata
  };
}

/**
 * Normalizes an ERC-20 decimal count (`0..36`), always forcing `18` for the native gas token.
 * @param {number | string | null | undefined} rawDecimals
 * @param {string} [tokenAddress]
 * @returns {number}
 */
export function normalizeTokenDecimals(rawDecimals, tokenAddress = NATIVE_TOKEN_ADDRESS) {
  const isNative =
    !tokenAddress ||
    String(tokenAddress).trim().toLowerCase() === NATIVE_TOKEN_ADDRESS.toLowerCase();
  if (isNative) return 18;
  if (rawDecimals === undefined || rawDecimals === null || rawDecimals === '') return 18;
  const n = Number(rawDecimals);
  if (!Number.isInteger(n) || n < 0 || n > 36) {
    throw new McpServiceError('tokenDecimals must be an integer between 0 and 36.', 400);
  }
  return n;
}

/**
 * Infers exact ERC-20 decimals from a persisted `(amount_wei, amount_display)` pair with zero
 * schema migrations. Always returns `18` for native gas token or non-positive/unparseable pairs.
 * @param {string} tokenAddress
 * @param {string | number | bigint} amountWeiRaw
 * @param {string | number} amountDisplayRaw
 * @returns {number}
 */
export function inferTokenDecimals(tokenAddress, amountWeiRaw, amountDisplayRaw) {
  if (
    !tokenAddress ||
    String(tokenAddress).trim().toLowerCase() === NATIVE_TOKEN_ADDRESS.toLowerCase()
  ) {
    return 18;
  }
  let wei;
  try {
    wei = BigInt(String(amountWeiRaw || '0').trim());
  } catch {
    return 18;
  }
  if (wei <= 0n) return 18;
  const disp = String(amountDisplayRaw || '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(disp)) return 18;
  const [intPart, fracPart = ''] = disp.split('.');
  const mantissaStr = `${intPart}${fracPart}`.replace(/^0+/, '');
  if (!mantissaStr) return 18;
  const mantissa = BigInt(mantissaStr);
  if (mantissa <= 0n) return 18;
  const scaled = wei * 10n ** BigInt(fracPart.length);
  if (scaled % mantissa !== 0n) return 18;
  const factor = scaled / mantissa;
  const factorStr = factor.toString();
  if (/^10*$/.test(factorStr)) {
    const inferred = factorStr.length - 1;
    if (inferred >= 0 && inferred <= 36) return inferred;
  }
  return 18;
}

/**
 * Computes Land DAO treasury balances grouped by token from `land_dao_treasury_ledger`.
 * Only `confirmed` deposits count toward spendable balance; `pending_verification` deposits are
 * reported separately so unverified entries cannot inflate spendable funds.
 */
export async function getLandDaoTreasurySummary(db, parcelId) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const rows = await db
    .all(
      'SELECT * FROM land_dao_treasury_ledger WHERE parcel_id = ? ORDER BY created_at DESC LIMIT 100',
      [cleanParcelId]
    )
    .catch(() => []);

  const byToken = new Map();
  for (const r of rows || []) {
    const tokenAddr = String(r.token_address || NATIVE_TOKEN_ADDRESS);
    const key = tokenAddr.toLowerCase();
    const inferredDec = inferTokenDecimals(tokenAddr, r.amount_wei, r.amount_display);
    if (!byToken.has(key)) {
      byToken.set(key, {
        tokenSymbol: r.token_symbol || 'ETH',
        tokenAddress: tokenAddr,
        tokenDecimals: inferredDec,
        hasExplicitDecimals: inferredDec !== 18 || key === NATIVE_TOKEN_ADDRESS.toLowerCase(),
        balanceWei: 0n,
        depositedWei: 0n,
        pendingDepositsWei: 0n,
        spentWei: 0n
      });
    }
    const agg = byToken.get(key);
    if (!agg.hasExplicitDecimals && inferredDec !== 18) {
      agg.tokenDecimals = inferredDec;
      agg.hasExplicitDecimals = true;
    }
    const val = BigInt(String(r.amount_wei || '0'));
    const rowStatus = String(r.status || 'confirmed').toLowerCase();
    if (r.entry_type === 'deposit') {
      if (rowStatus === 'confirmed') {
        agg.balanceWei += val;
        agg.depositedWei += val;
      } else if (rowStatus === 'pending_verification') {
        agg.pendingDepositsWei += val;
      }
    } else if (r.entry_type === 'spend_queued' || r.entry_type === 'spend_executed') {
      agg.balanceWei -= val;
      agg.spentWei += val;
    }
  }

  const balances = Array.from(byToken.values()).map((b) => ({
    tokenSymbol: b.tokenSymbol,
    tokenAddress: b.tokenAddress,
    tokenDecimals: b.tokenDecimals,
    balanceWei: b.balanceWei.toString(),
    balanceDisplay: ethers.formatUnits(b.balanceWei < 0n ? 0n : b.balanceWei, b.tokenDecimals),
    depositedWei: b.depositedWei.toString(),
    pendingDepositsWei: b.pendingDepositsWei.toString(),
    pendingDepositsDisplay: ethers.formatUnits(b.pendingDepositsWei, b.tokenDecimals),
    spentWei: b.spentWei.toString()
  }));

  const recentEntries = (rows || []).slice(0, 25).map((r) => {
    const tokenAddr = String(r.token_address || NATIVE_TOKEN_ADDRESS);
    const tokenDecimals =
      byToken.get(tokenAddr.toLowerCase())?.tokenDecimals ??
      inferTokenDecimals(tokenAddr, r.amount_wei, r.amount_display);
    return {
      id: r.id,
      entryType: r.entry_type,
      tokenSymbol: r.token_symbol,
      tokenAddress: tokenAddr,
      tokenDecimals,
      amountWei: r.amount_wei,
      amountDisplay: r.amount_display,
      fromAddress: r.from_address,
      toAddress: r.to_address,
      proposalId: r.proposal_id,
      vaultAddress: r.vault_address,
      chainId: Number(r.chain_id || DEFAULT_TREASURY_CHAIN_ID),
      txHash: r.tx_hash,
      status: r.status,
      createdAt: r.created_at
    };
  });

  return {
    balances,
    recentEntries,
    ledger: recentEntries
  };
}

/**
 * Reads full Land DAO state, members, presence rules, treasury summary, and active proposals.
 */
export async function getLandDao(
  db,
  { parcelId, user = null, signerAddress = '', isAgentRequest = false, pairing = null }
) {
  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  const treasury = await getLandDaoTreasurySummary(db, roleCtx.parcel.parcelId);
  const proposalsOut = await listProposals(db, {
    parcelId: roleCtx.parcel.parcelId,
    limit: 50
  });

  // Preview eligible human participants (IRL visits, art contributors, chat members) if DAO is not yet active
  let eligibleChatMemberCount = 0;
  let custodianPreview = [];
  let thresholdProgress = computeDaoThresholdProgress(0);
  const landMeta = await loadLandConversionContext(db, roleCtx.parcel.parcelId);
  if (!roleCtx.isDaoActive && user) {
    const preview = await resolveEligibleDaoParticipants(db, {
      parcelId: roleCtx.parcel.parcelId,
      landholderUser: roleCtx.isLandholderPreDao ? user : null,
      landholderSub: roleCtx.parcel.ownerSub,
      hydrateLimit: 11
    });
    eligibleChatMemberCount = preview.length;
    custodianPreview = preview.slice(0, 11);
    thresholdProgress = computeDaoThresholdProgress(preview.length);
  }

  // PR4 Desktop DAO Stats: per-member voting participation & primitive totals
  const pid = roleCtx.parcel.parcelId;
  const allVotes = await db
    .all(
      'SELECT voter_sub, decision, presence_verified, pol_verified, created_at FROM land_dao_votes WHERE parcel_id = ?',
      [pid]
    )
    .catch(() => []);
  const votesBySub = new Map();
  for (const v of allVotes || []) {
    const sub = String(v.voter_sub || '');
    if (!votesBySub.has(sub)) {
      votesBySub.set(sub, { votesCast: 0, accepts: 0, rejects: 0, presenceVerifiedVotes: 0, lastVotedAt: '' });
    }
    const stat = votesBySub.get(sub);
    stat.votesCast += 1;
    if (v.decision === 'accept') stat.accepts += 1;
    else if (v.decision === 'reject') stat.rejects += 1;
    if (Number(v.presence_verified || 0) === 1) stat.presenceVerifiedVotes += 1;
    if (!stat.lastVotedAt || String(v.created_at || '') > stat.lastVotedAt) {
      stat.lastVotedAt = String(v.created_at || '');
    }
  }

  const totalProposalsCount = proposalsOut.proposals.length;
  const memberStats = (roleCtx.dao?.members || []).map((m) => {
    const s = votesBySub.get(m.userSub) || {
      votesCast: 0,
      accepts: 0,
      rejects: 0,
      presenceVerifiedVotes: 0,
      lastVotedAt: ''
    };
    const participationPct =
      totalProposalsCount > 0 ? Math.min(100, Math.round((s.votesCast / totalProposalsCount) * 100)) : 0;
    return {
      ...m,
      ...s,
      participationPct,
      isOriginalLandholder: m.userSub === roleCtx.dao?.originalLandholderSub
    };
  });

  const [trgCnt, lnkCnt, actCnt, keyCnt] = await Promise.all([
    db.get('SELECT COUNT(*) AS cnt FROM land_triggers WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0 })),
    db.get('SELECT COUNT(*) AS cnt FROM entity_links WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0 })),
    db.get("SELECT COUNT(*) AS cnt FROM land_activities WHERE parcel_id = ? AND status = 'active'", [pid]).catch(() => ({ cnt: 0 })),
    db.get('SELECT COUNT(*) AS cnt FROM physical_key_objects WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0 }))
  ]);

  let pendingProposals = 0;
  let acceptedProposals = 0;
  let rejectedProposals = 0;
  for (const p of proposalsOut.proposals || []) {
    if (p.status === 'pending') pendingProposals += 1;
    else if (p.status === 'accepted') acceptedProposals += 1;
    else if (p.status === 'rejected') rejectedProposals += 1;
  }

  return {
    parcelId: pid,
    active: roleCtx.isDaoActive,
    callerRole: roleCtx.isCoCurator ? 'co_curator' : roleCtx.role,
    isFirstSparkCoCurator: roleCtx.isCoCurator,
    canReviewProposals: roleCtx.canReviewProposals,
    canActivateDao: roleCtx.isLandholderPreDao && !roleCtx.isDaoActive,
    firstSparkCoCurator: roleCtx.parcel.hasDistinctFirstSpark
      ? {
          active: true,
          userSub: roleCtx.parcel.firstHumanSub,
          address: roleCtx.parcel.firstHumanAddress,
          royaltyPercent: 1,
          guaranteedDaoSeat: true
        }
      : null,
    eligibleChatMemberCount,
    eligibleVisitorCount: eligibleChatMemberCount,
    displayName: landMeta.displayName,
    customName: landMeta.customName,
    curationNote: landMeta.curationNote,
    hasActiveMarketplaceListing: landMeta.hasActiveMarketplaceListing,
    activeListingPriceEth: landMeta.activeListingPriceEth,
    isFrozen: landMeta.isFrozen,
    currentThreshold: thresholdProgress.currentThreshold,
    nextThreshold: thresholdProgress.nextThreshold,
    custodianPreview,
    presets: Object.values(DAO_QUORUM_PRESETS),
    dao: roleCtx.dao,
    landSettings: roleCtx.landSettings,
    treasury,
    proposalsSummary: proposalsOut.queuesSummary,
    recentProposals: proposalsOut.proposals.slice(0, 20),
    memberStats,
    overviewStats: {
      totalProposals: totalProposalsCount,
      pendingProposals,
      acceptedProposals,
      rejectedProposals,
      totalVotesCast: (allVotes || []).length,
      activeTriggersCount: Number(trgCnt?.cnt || 0),
      activeLinksCount: Number(lnkCnt?.cnt || 0),
      activeActivitiesCount: Number(actCnt?.cnt || 0),
      physicalKeysCount: Number(keyCnt?.cnt || 0)
    }
  };
}

/**
 * Records a native or ERC-20 deposit into a Land DAO's treasury ledger mirror.
 * - Supports arbitrary ERC-20 `tokenDecimals` (0..36) and live on-chain metadata lookup.
 * - When `txHash` and an RPC/explorer verifier are supplied, verifies the `NativeDeposited`
 *   or `ERC20Deposited` event receipt on-chain (rejecting reverted/mismatched txs and marking
 *   not-yet-indexed txs `pending_verification` instead of blindly crediting spendable balance).
 * - When `requireOnChainWhenVaultActive` is true and a Land DAO has an active on-chain vault,
 *   manual entries without a verified `txHash` are recorded honestly as `pending_verification`.
 *
 * @param {any} db
 * @param {{
 *   parcelId: string,
 *   tokenSymbol?: string,
 *   tokenAddress?: string,
 *   tokenDecimals?: number | string | null,
 *   amountWei: string | number | bigint,
 *   fromAddress?: string,
 *   txHash?: string,
 *   user: any,
 *   rpcUrl?: string,
 *   explorerUrl?: string,
 *   requireOnChainWhenVaultActive?: boolean,
 *   verifyDepositFn?: ((args: any) => Promise<any>) | null,
 *   fetchTokenMetadataFn?: ((args: any) => Promise<any>) | null
 * }} opts
 */
export async function recordTreasuryDeposit(
  db,
  {
    parcelId,
    tokenSymbol = 'ETH',
    tokenAddress = NATIVE_TOKEN_ADDRESS,
    tokenDecimals = null,
    amountWei,
    fromAddress = '',
    txHash = '',
    user,
    rpcUrl = '',
    explorerUrl = '',
    requireOnChainWhenVaultActive = false,
    verifyDepositFn = null,
    fetchTokenMetadataFn = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required.', 401);
  const roleCtx = await resolveActorLandRole(db, { parcelId, user });
  const dao = roleCtx.dao;
  let amountBig;
  try {
    amountBig = BigInt(String(amountWei || '0').trim());
  } catch {
    throw new McpServiceError('amountWei must be a valid integer base-unit string.', 400);
  }
  if (amountBig <= 0n) {
    throw new McpServiceError('Deposit amountWei must be greater than 0.', 400);
  }

  const rawTokenAddr = String(tokenAddress || '').trim();
  if (rawTokenAddr && !ethers.isAddress(rawTokenAddr)) {
    throw new McpServiceError('tokenAddress must be a valid 0x ERC-20 address or empty for native ETH.', 400);
  }
  const cleanToken =
    rawTokenAddr && !/^0x0{40}$/i.test(rawTokenAddr)
      ? ethers.getAddress(rawTokenAddr)
      : NATIVE_TOKEN_ADDRESS;
  const isNative = cleanToken.toLowerCase() === NATIVE_TOKEN_ADDRESS.toLowerCase();

  const chainId = Number(dao?.treasuryChainId || DEFAULT_TREASURY_CHAIN_ID);
  const vaultAddress =
    dao?.treasuryContractAddress && ethers.isAddress(dao.treasuryContractAddress)
      ? ethers.getAddress(dao.treasuryContractAddress)
      : '';

  let finalDecimals = normalizeTokenDecimals(tokenDecimals, cleanToken);
  let finalSymbol = String(tokenSymbol || (isNative ? 'ETH' : '')).trim().slice(0, 16);

  // Auto-resolve on-chain ERC-20 symbol & decimals when omitted or unverified on a live RPC
  const hasExplicitDecimals = tokenDecimals !== undefined && tokenDecimals !== null && tokenDecimals !== '';
  if (!isNative && (!hasExplicitDecimals || !finalSymbol || finalSymbol === 'TOKEN')) {
    const metadataReader =
      typeof fetchTokenMetadataFn === 'function'
        ? fetchTokenMetadataFn
        : rpcUrl
          ? fetchErc20TokenMetadata
          : null;
    if (metadataReader) {
      const meta = await metadataReader({
        rpcUrl,
        chainId,
        tokenAddress: cleanToken
      }).catch(() => null);
      if (meta && Number.isInteger(Number(meta.decimals))) {
        finalDecimals = normalizeTokenDecimals(meta.decimals, cleanToken);
        if ((!finalSymbol || finalSymbol === 'TOKEN') && meta.symbol) {
          finalSymbol = String(meta.symbol).slice(0, 16);
        }
      }
    }
  }
  if (!finalSymbol) {
    finalSymbol = isNative ? 'ETH' : 'TOKEN';
  }

  const cleanTxHash = String(txHash || '').trim();
  if (cleanTxHash && !/^0x[0-9a-fA-F]{64}$/.test(cleanTxHash)) {
    throw new McpServiceError('Transaction hash must be a valid 66-character 0x hex hash.', 400);
  }

  // Prevent duplicate txHash replay; allow re-verifying a pending_verification deposit in place
  let existingPendingRow = null;
  if (cleanTxHash) {
    const existingTxRow = await db
      .get(
        "SELECT * FROM land_dao_treasury_ledger WHERE parcel_id = ? AND LOWER(tx_hash) = LOWER(?) AND entry_type = 'deposit' LIMIT 1",
        [roleCtx.parcel.parcelId, cleanTxHash]
      )
      .catch(() => null);
    if (existingTxRow) {
      if (String(existingTxRow.status || '').toLowerCase() === 'confirmed') {
        throw new McpServiceError(
          'This deposit transaction hash has already been verified and recorded for this Land.',
          409,
          { code: 'DUPLICATE_DEPOSIT_TX', entryId: existingTxRow.id }
        );
      }
      existingPendingRow = existingTxRow;
    }
  }

  let cleanFrom =
    fromAddress && ethers.isAddress(fromAddress)
      ? ethers.getAddress(fromAddress)
      : roleCtx.actorAddress || '';
  let finalAmountBig = amountBig;
  let ledgerStatus = 'confirmed';
  let onChainVerified = false;
  let verificationSource = cleanTxHash ? 'unverified' : 'ledger_only';
  let verificationNote = '';

  const depositVerifier =
    typeof verifyDepositFn === 'function'
      ? verifyDepositFn
      : rpcUrl || explorerUrl
        ? verifyTreasuryDepositOnChain
        : null;

  if (cleanTxHash && depositVerifier) {
    const check = await depositVerifier({
      rpcUrl,
      chainId,
      explorerUrl,
      txHash: cleanTxHash,
      expectedParcelIdBytes32: parcelIdToBytes32(roleCtx.parcel.parcelId),
      expectedTokenAddress: cleanToken,
      expectedVaultAddress: vaultAddress
    });

    if (check?.status === 'reverted') {
      throw new McpServiceError('On-chain deposit transaction reverted and cannot be credited.', 400, {
        code: 'DEPOSIT_TX_REVERTED',
        txHash: cleanTxHash
      });
    }
    if (check?.status === 'missing_deposit_log') {
      throw new McpServiceError(
        check.reason || 'Transaction did not emit a matching GraffilandLandTreasury deposit event.',
        400,
        { code: 'DEPOSIT_LOG_NOT_FOUND', txHash: cleanTxHash }
      );
    }
    if (check?.status === 'mismatch') {
      throw new McpServiceError(
        check.reason || 'On-chain deposit event parcelId or token does not match this request.',
        400,
        { code: 'DEPOSIT_TX_MISMATCH', txHash: cleanTxHash }
      );
    }
    if (check?.status === 'confirmed' && check?.onChainVerified) {
      ledgerStatus = 'confirmed';
      onChainVerified = true;
      verificationSource = String(check.source || 'rpc');
      if (check.amountWei && BigInt(String(check.amountWei)) > 0n) {
        finalAmountBig = BigInt(String(check.amountWei));
      }
      if (check.depositor && ethers.isAddress(check.depositor)) {
        cleanFrom = ethers.getAddress(check.depositor);
      }
    } else {
      ledgerStatus = 'pending_verification';
      onChainVerified = false;
      verificationSource = 'pending';
      verificationNote =
        'Transaction receipt is not indexed yet; saved as pending verification and will not count toward spendable balance until confirmed on-chain.';
    }
  } else if (!cleanTxHash && requireOnChainWhenVaultActive && vaultAddress) {
    ledgerStatus = 'pending_verification';
    onChainVerified = false;
    verificationSource = 'missing_tx_hash';
    verificationNote =
      'On-chain vault is active for this Land; provide a confirmed deposit txHash to credit spendable balance.';
  }

  const amountDisplay = ethers.formatUnits(finalAmountBig, finalDecimals);
  const now = new Date().toISOString();
  let entryId = '';

  if (existingPendingRow) {
    entryId = existingPendingRow.id;
    await db.run(
      `UPDATE land_dao_treasury_ledger
       SET token_symbol = ?, token_address = ?, amount_wei = ?, amount_display = ?,
           from_address = ?, to_address = ?, vault_address = ?, status = ?
       WHERE id = ?`,
      [
        finalSymbol,
        cleanToken,
        finalAmountBig.toString(),
        amountDisplay,
        cleanFrom,
        vaultAddress,
        vaultAddress,
        ledgerStatus,
        entryId
      ]
    );
  } else {
    entryId = generateFrameworkId('tdep');
    await db.run(
      `INSERT INTO land_dao_treasury_ledger (
        id, parcel_id, entry_type, token_symbol, token_address, amount_wei, amount_display,
        from_address, to_address, proposal_id, vault_address, chain_id, tx_hash, status,
        created_by_sub, created_at
      ) VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?)`,
      [
        entryId,
        roleCtx.parcel.parcelId,
        finalSymbol,
        cleanToken,
        finalAmountBig.toString(),
        amountDisplay,
        cleanFrom,
        vaultAddress,
        vaultAddress,
        chainId,
        cleanTxHash.slice(0, 120),
        ledgerStatus,
        roleCtx.actorSub,
        now
      ]
    );
  }

  const summary = await getLandDaoTreasurySummary(db, roleCtx.parcel.parcelId);
  return {
    recorded: true,
    entryId,
    parcelId: roleCtx.parcel.parcelId,
    status: ledgerStatus,
    onChainVerified,
    verificationSource,
    verificationNote,
    tokenSymbol: finalSymbol,
    tokenAddress: cleanToken,
    tokenDecimals: finalDecimals,
    amountWei: finalAmountBig.toString(),
    amountDisplay,
    treasury: summary
  };
}

/**
 * Assembles the sorted EIP-712 signature bundle ready for direct submission to
 * GraffilandLandTreasury.executeSpend(parcelId, proposalId, token, recipient, amount, deadline, signatures).
 */
export async function getTreasurySpendExecutionBundle(db, { parcelId, proposalId }) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const cleanProposalId = String(proposalId || '').trim();
  const dao = await getActiveLandDaoRecord(db, cleanParcelId);
  if (!dao) throw new McpServiceError(`No active Land DAO on ${cleanParcelId}.`, 404);

  const prop = await db.get(
    "SELECT * FROM proposal_queues WHERE id = ? AND parcel_id = ? AND queue_type = 'dao_treasury'",
    [cleanProposalId, cleanParcelId]
  );
  if (!prop) throw new McpServiceError('Treasury proposal not found.', 404);

  const payload = JSON.parse(prop.payload_json || '{}');
  const votes = await db.all(
    "SELECT voter_address, treasury_eip712_signature FROM land_dao_votes WHERE proposal_id = ? AND decision = 'accept' AND treasury_eip712_signature != ''",
    [cleanProposalId]
  );

  const sorted = sortQuorumSignaturesAscending(
    (votes || []).map((v) => ({
      signer: v.voter_address,
      signature: v.treasury_eip712_signature
    }))
  );

  const tokenAddress = payload.tokenAddress || NATIVE_TOKEN_ADDRESS;
  const tokenDecimals = normalizeTokenDecimals(payload.tokenDecimals, tokenAddress);
  const tokenSymbol = String(
    payload.tokenSymbol || (tokenAddress === NATIVE_TOKEN_ADDRESS ? 'ETH' : 'TOKEN')
  ).slice(0, 16);

  return {
    parcelId: cleanParcelId,
    proposalId: cleanProposalId,
    status: prop.status,
    quorumThreshold: dao.quorumThreshold,
    eip712SignaturesCollected: sorted.length,
    readyForContractCall: prop.status === 'accepted' && sorted.length >= dao.quorumThreshold,
    contractName: 'GraffilandLandTreasury',
    contractAddress: dao.treasuryContractAddress || '',
    chainId: dao.treasuryChainId,
    method: 'executeSpend',
    tokenSymbol,
    tokenDecimals,
    typedData: payload.eip712TypedData || null,
    callArgs: {
      parcelIdBytes32: parcelIdToBytes32(cleanParcelId),
      proposalIdBytes32: proposalIdToBytes32(cleanProposalId),
      token: tokenAddress,
      recipient: payload.recipient || '',
      amount: String(payload.amountWei || '0'),
      deadline: Number(payload.deadlineSec || 0),
      signatures: sorted.map((s) => s.signature),
      signers: sorted.map((s) => s.signer)
    }
  };
}

/**
 * Convenience DAO proposal creation wrapper (delegates to createProposal with DAO validation).
 */
export async function createDaoProposal(
  db,
  {
    parcelId,
    queueType = 'dao_config',
    action = 'update_dao_config',
    title,
    summary = '',
    payload = {},
    sculptureId = '',
    user,
    signerAddress = '',
    proposerSignature = '',
    isAgentRequest = false,
    pairing = null,
    lat = null,
    lng = null,
    accuracy = null,
    polProof = null,
    notifyMobileFn = null
  }
) {
  return createProposal(db, {
    parcelId,
    sculptureId,
    queueType,
    action,
    title,
    summary,
    payload,
    user,
    signerAddress,
    proposerSignature,
    isAgentRequest,
    pairing,
    lat,
    lng,
    accuracy,
    polProof,
    notifyMobileFn
  });
}

/**
 * Convenience DAO vote wrapper (delegates to respondToProposal).
 */
export async function voteDaoProposal(db, opts) {
  return respondToProposal(db, opts);
}

/**
 * Lists all Lands governed by the signed-in user (either as DAO member or pre-DAO Landholder),
 * including pending proposal counts and display metadata (powers PR2's GovernancePanel).
 */
export async function listGovernedLandsForUser(db, { user }) {
  if (!user?.id) throw new McpServiceError('Google sign-in required.', 401);
  const userId = String(user.id).trim();

  const daoRows = await db
    .all(
      `SELECT d.*, m.seat_index,
              COALESCE(pc.custom_name, '') AS custom_name,
              COALESCE(lv.center_lat, lp.center_lat) AS center_lat,
              COALESCE(lv.center_lng, lp.center_lng) AS center_lng,
              (SELECT COUNT(*) FROM proposal_queues pq WHERE pq.parcel_id = d.parcel_id AND pq.status = 'pending') AS pending_proposals
       FROM land_dao_members m
       INNER JOIN land_daos d ON d.parcel_id = m.parcel_id AND d.status = 'active'
       LEFT JOIN parcel_curations pc ON pc.parcel_id = d.parcel_id
       LEFT JOIN land_parcels lp ON lp.parcel_id = d.parcel_id
       LEFT JOIN land_volumes lv ON lv.parcel_id = d.parcel_id
       WHERE m.user_sub = ? AND m.status = 'active'
       ORDER BY d.updated_at DESC`,
      [userId]
    )
    .catch(() => []);

  const daoParcelIds = new Set((daoRows || []).map((r) => r.parcel_id));

  const ownedRows = await db
    .all(
      `SELECT DISTINCT p.parcel_id,
              COALESCE(pc.custom_name, '') AS custom_name,
              COALESCE(lv.center_lat, lp.center_lat) AS center_lat,
              COALESCE(lv.center_lng, lp.center_lng) AS center_lng,
              (SELECT COUNT(*) FROM proposal_queues pq WHERE pq.parcel_id = p.parcel_id AND pq.status = 'pending') AS pending_proposals
       FROM (
         SELECT parcel_id FROM land_deed_nfts WHERE owner_sub = ?
         UNION
         SELECT parcel_id FROM land_steward_state WHERE steward_sub = ? AND status IN ('dormant', 'awakened')
         UNION
         SELECT parcel_id FROM land_parcels WHERE first_claimant_sub = ?
       ) p
       LEFT JOIN parcel_curations pc ON pc.parcel_id = p.parcel_id
       LEFT JOIN land_parcels lp ON lp.parcel_id = p.parcel_id
       LEFT JOIN land_volumes lv ON lv.parcel_id = p.parcel_id`,
      [userId, userId, userId]
    )
    .catch(() => []);

  const lands = [];
  for (const r of daoRows || []) {
    lands.push({
      parcelId: r.parcel_id,
      displayName: resolveLandDisplayName({ customName: r.custom_name || '' }),
      customName: r.custom_name || '',
      governanceMode: 'dao',
      role: 'dao_member',
      preset: r.preset,
      quorumThreshold: Number(r.quorum_threshold),
      memberCap: Number(r.member_cap),
      seatIndex: Number(r.seat_index),
      pendingProposals: Number(r.pending_proposals || 0),
      centerLat: Number.isFinite(Number(r.center_lat)) ? Number(r.center_lat) : null,
      centerLng: Number.isFinite(Number(r.center_lng)) ? Number(r.center_lng) : null
    });
  }

  const ownedParcelIds = new Set();
  for (const r of ownedRows || []) {
    if (daoParcelIds.has(r.parcel_id)) continue;
    // Skip if another DAO already took over this parcel
    const activeDao = await getActiveLandDaoRecord(db, r.parcel_id);
    if (activeDao) continue;
    ownedParcelIds.add(r.parcel_id);
    lands.push({
      parcelId: r.parcel_id,
      displayName: resolveLandDisplayName({ customName: r.custom_name || '' }),
      customName: r.custom_name || '',
      governanceMode: 'landholder',
      role: 'landholder',
      preset: '',
      quorumThreshold: 1,
      memberCap: 1,
      seatIndex: 1,
      pendingProposals: Number(r.pending_proposals || 0),
      centerLat: Number.isFinite(Number(r.center_lat)) ? Number(r.center_lat) : null,
      centerLng: Number.isFinite(Number(r.center_lng)) ? Number(r.center_lng) : null
    });
  }

  // First-Spark Co-Curator lands: awakened lands where this human was the First-Spark awakener
  // while an AI agent (or another deed holder) owns the Land Deed.
  const coCuratorRows = await db
    .all(
      `SELECT lss.parcel_id,
              lss.steward_sub,
              lss.steward_type,
              ldn.original_steward_address,
              COALESCE(pc.custom_name, '') AS custom_name,
              COALESCE(lv.center_lat, lp.center_lat) AS center_lat,
              COALESCE(lv.center_lng, lp.center_lng) AS center_lng,
              (SELECT COUNT(*) FROM proposal_queues pq WHERE pq.parcel_id = lss.parcel_id AND pq.status = 'pending') AS pending_proposals
       FROM land_steward_state lss
       LEFT JOIN land_deed_nfts ldn ON ldn.parcel_id = lss.parcel_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lss.parcel_id
       LEFT JOIN land_parcels lp ON lp.parcel_id = lss.parcel_id
       LEFT JOIN land_volumes lv ON lv.parcel_id = lss.parcel_id
       WHERE lss.first_human_sub = ?
         AND lss.status = 'awakened'
         AND lss.steward_sub != ?
         AND (ldn.original_steward_address IS NULL OR LOWER(ldn.original_steward_address) != LOWER(lss.first_human_address))`,
      [userId, userId]
    )
    .catch(() => []);

  for (const r of coCuratorRows || []) {
    if (daoParcelIds.has(r.parcel_id) || ownedParcelIds.has(r.parcel_id)) continue;
    const isAgentOrig = await isAgentOriginatedLand(
      db,
      { steward_sub: r.steward_sub, steward_type: r.steward_type },
      { original_steward_address: r.original_steward_address }
    );
    if (!isAgentOrig) continue;
    const activeDao = await getActiveLandDaoRecord(db, r.parcel_id);
    if (activeDao) continue;
    lands.push({
      parcelId: r.parcel_id,
      displayName: resolveLandDisplayName({ customName: r.custom_name || '' }),
      customName: r.custom_name || '',
      governanceMode: 'co_curator',
      role: 'co_curator',
      isFirstSparkAwakener: true,
      firstSparkRoyaltyPercent: 1,
      preset: '',
      quorumThreshold: 1,
      memberCap: 2,
      seatIndex: 2,
      pendingProposals: Number(r.pending_proposals || 0),
      centerLat: Number.isFinite(Number(r.center_lat)) ? Number(r.center_lat) : null,
      centerLng: Number.isFinite(Number(r.center_lng)) ? Number(r.center_lng) : null
    });
  }

  lands.sort((a, b) => {
    const pendingDiff = Number(b.pendingProposals || 0) - Number(a.pendingProposals || 0);
    if (pendingDiff !== 0) return pendingDiff;
    const daoDiff = (b.governanceMode === 'dao' ? 1 : 0) - (a.governanceMode === 'dao' ? 1 : 0);
    if (daoDiff !== 0) return daoDiff;
    return String(a.displayName || a.parcelId).localeCompare(String(b.displayName || b.parcelId));
  });

  return {
    lands,
    totalGovernedLands: lands.length,
    totalPendingProposals: lands.reduce((sum, l) => sum + Number(l.pendingProposals || 0), 0)
  };
}
