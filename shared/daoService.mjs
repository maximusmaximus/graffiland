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
import { resolveLandDisplayName } from './landVolume.mjs';
import { createNotification } from './notificationService.mjs';
import {
  DEFAULT_TREASURY_CHAIN_ID,
  NATIVE_TOKEN_ADDRESS,
  parcelIdToBytes32,
  proposalIdToBytes32,
  sortQuorumSignaturesAscending
} from './daoTreasuryCrypto.mjs';
import {
  generateFrameworkId,
  getActiveLandDaoRecord,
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
 * Discovers the chronological first N distinct human Land Chat members on a parcel.
 * Always seats the activating Landholder as an ordinary member (seat #1, delegated)
 * followed by the earliest distinct human chat participants (from sculpture_chat_messages,
 * sculpture_chat_grants, and land_chat_whitelist).
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, landholderUser: any, memberCap: number }} params
 */
export async function resolveFirstNChatMembers(db, { parcelId, landholderUser, memberCap }) {
  const cleanParcelId = normalizeParcelId(parcelId);

  // Gather chronological human chat activity across Land chat board and any sculptures on the Land
  const participantRows = await db
    .all(
      `SELECT user_sub, MIN(first_seen_at) AS first_seen_at
       FROM (
         SELECT m.sender_sub AS user_sub, m.created_at AS first_seen_at
         FROM sculpture_chat_messages m
         LEFT JOIN sculptures s ON s.id = m.sculpture_id
         WHERE m.sculpture_id = ? OR (s.parcel_id = ? AND s.hidden = 0)
         UNION ALL
         SELECT g.requester_sub AS user_sub, g.created_at AS first_seen_at
         FROM sculpture_chat_grants g
         LEFT JOIN sculptures s ON s.id = g.sculpture_id
         WHERE g.status = 'granted' AND (g.sculpture_id = ? OR (s.parcel_id = ? AND s.hidden = 0))
         UNION ALL
         SELECT w.user_sub AS user_sub, w.created_at AS first_seen_at
         FROM land_chat_whitelist w
         WHERE w.parcel_id = ?
       )
       WHERE user_sub != '' AND user_sub NOT LIKE 'agent:%'
       GROUP BY user_sub
       ORDER BY first_seen_at ASC, user_sub ASC`,
      [cleanParcelId, cleanParcelId, cleanParcelId, cleanParcelId, cleanParcelId]
    )
    .catch(() => []);

  const orderedSubs = [];
  const seen = new Set();

  // Original landholder becomes ordinary seat #1 upon full delegation (if human)
  const holderSub = String(landholderUser?.id || '').trim();
  if (holderSub && !holderSub.startsWith('agent:')) {
    orderedSubs.push({ userSub: holderSub, source: 'landholder_delegated' });
    seen.add(holderSub);
  }

  // Guaranteed Founding DAO Seat for the First-Spark human who awakened an agent-claimed land
  const [stewardRow, deedRow] = await Promise.all([
    db
      .get('SELECT first_human_sub, steward_sub, steward_type FROM land_steward_state WHERE parcel_id = ?', [
        cleanParcelId
      ])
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
    orderedSubs.length < memberCap
  ) {
    orderedSubs.push({ userSub: firstSparkSub, source: 'first_spark_awakener' });
    seen.add(firstSparkSub);
  }

  for (const r of participantRows || []) {
    const sub = String(r.user_sub || '').trim();
    if (!sub || seen.has(sub) || sub.startsWith('agent:')) continue;
    orderedSubs.push({ userSub: sub, source: 'chat_member' });
    seen.add(sub);
    if (orderedSubs.length >= memberCap) break;
  }

  const hydrated = [];
  for (let i = 0; i < orderedSubs.length; i += 1) {
    const item = orderedSubs[i];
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
      displayName: String(uRow?.username || uRow?.name || item.userSub).trim().slice(0, 80),
      seatIndex: i + 1,
      source: item.source
    });
  }

  return hydrated;
}

/**
 * Activates a structural Land DAO on a Land (pre-DAO Landholder only).
 * Full delegation: original Landholder becomes an ordinary DAO member.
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

  const presetCfg = resolveDaoPreset(preset);
  const candidates = await resolveFirstNChatMembers(db, {
    parcelId: roleCtx.parcel.parcelId,
    landholderUser: user,
    memberCap: presetCfg.memberCap
  });

  if (candidates.length < presetCfg.memberCap) {
    const needed = presetCfg.memberCap - candidates.length;
    throw new McpServiceError(
      `Cannot activate ${presetCfg.preset} DAO yet: found ${candidates.length} distinct Land Chat member(s), need ${presetCfg.memberCap} (${needed} more human chat member(s) required).`,
      409,
      {
        code: 'INSUFFICIENT_CHAT_MEMBERS',
        foundCount: candidates.length,
        requiredCount: presetCfg.memberCap,
        neededCount: needed
      }
    );
  }

  const cleanTreasuryAddr =
    treasuryContractAddress && ethers.isAddress(treasuryContractAddress)
      ? ethers.getAddress(treasuryContractAddress)
      : '';
  const chainId = Number(treasuryChainId || DEFAULT_TREASURY_CHAIN_ID);
  const now = new Date().toISOString();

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
      roleCtx.parcel.parcelId,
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
      [
        memId,
        roleCtx.parcel.parcelId,
        m.userSub,
        m.walletAddress,
        m.displayName,
        m.seatIndex,
        m.source,
        now
      ]
    );
  }

  const dao = await getActiveLandDaoRecord(db, roleCtx.parcel.parcelId);

  // Notify every new DAO member across surfaces
  for (const m of candidates) {
    await createNotification(db, {
      userSub: m.userSub,
      category: 'governance_proposals',
      severity: 'info',
      title: `Land DAO activated (${presetCfg.preset})`,
      message: `You are seat #${m.seatIndex} in the ${presetCfg.preset} Land DAO on ${roleCtx.parcel.parcelId}. All settings, Triggers, Links, and treasury spending are now governed by quorum.`,
      parcelId: roleCtx.parcel.parcelId,
      actionType: 'open_governance_land',
      actionLabel: 'Open Governance',
      meta: {
        parcelId: roleCtx.parcel.parcelId,
        preset: presetCfg.preset,
        seatIndex: m.seatIndex,
        surfaces: ['chat', 'in_app', 'paired_agent']
      }
    }).catch(() => {});
    notifyMobileFn?.({
      userId: m.userSub,
      type: 'dao_activated',
      parcelId: roleCtx.parcel.parcelId,
      preset: presetCfg.preset,
      seatIndex: m.seatIndex
    });
  }

  return {
    activated: true,
    fullDelegationApplied: true,
    dao,
    onChainActivationCalldata: {
      contractName: 'GraffilandLandTreasury',
      method: 'activateLandDao',
      contractAddress: cleanTreasuryAddr,
      chainId,
      args: {
        parcelIdBytes32: parcelIdToBytes32(roleCtx.parcel.parcelId),
        members: candidates.map((m) => m.walletAddress).filter(Boolean),
        threshold: presetCfg.threshold
      }
    }
  };
}

/**
 * Computes Land DAO treasury balances grouped by token from `land_dao_treasury_ledger`.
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
    const key = String(r.token_address || NATIVE_TOKEN_ADDRESS).toLowerCase();
    if (!byToken.has(key)) {
      byToken.set(key, {
        tokenSymbol: r.token_symbol || 'ETH',
        tokenAddress: r.token_address || NATIVE_TOKEN_ADDRESS,
        balanceWei: 0n,
        depositedWei: 0n,
        spentWei: 0n
      });
    }
    const agg = byToken.get(key);
    const val = BigInt(String(r.amount_wei || '0'));
    if (r.entry_type === 'deposit') {
      agg.balanceWei += val;
      agg.depositedWei += val;
    } else if (r.entry_type === 'spend_queued' || r.entry_type === 'spend_executed') {
      agg.balanceWei -= val;
      agg.spentWei += val;
    }
  }

  const balances = Array.from(byToken.values()).map((b) => ({
    tokenSymbol: b.tokenSymbol,
    tokenAddress: b.tokenAddress,
    balanceWei: b.balanceWei.toString(),
    balanceDisplay: ethers.formatEther(b.balanceWei < 0n ? 0n : b.balanceWei),
    depositedWei: b.depositedWei.toString(),
    spentWei: b.spentWei.toString()
  }));

  return {
    balances,
    recentEntries: (rows || []).slice(0, 25).map((r) => ({
      id: r.id,
      entryType: r.entry_type,
      tokenSymbol: r.token_symbol,
      tokenAddress: r.token_address,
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
    }))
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

  // Also preview eligible chat members count if DAO is not yet active
  let eligibleChatMemberCount = 0;
  if (!roleCtx.isDaoActive && user) {
    const preview = await resolveFirstNChatMembers(db, {
      parcelId: roleCtx.parcel.parcelId,
      landholderUser: user,
      memberCap: 11
    });
    eligibleChatMemberCount = preview.length;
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
 */
export async function recordTreasuryDeposit(
  db,
  {
    parcelId,
    tokenSymbol = 'ETH',
    tokenAddress = NATIVE_TOKEN_ADDRESS,
    amountWei,
    fromAddress = '',
    txHash = '',
    user
  }
) {
  if (!user) throw new McpServiceError('Authentication required.', 401);
  const roleCtx = await resolveActorLandRole(db, { parcelId, user });
  const dao = roleCtx.dao;
  let amountBig;
  try {
    amountBig = BigInt(String(amountWei || '0').trim());
  } catch {
    throw new McpServiceError('amountWei must be a valid integer wei string.', 400);
  }
  if (amountBig <= 0n) {
    throw new McpServiceError('Deposit amountWei must be greater than 0.', 400);
  }
  const cleanToken =
    tokenAddress && ethers.isAddress(tokenAddress)
      ? ethers.getAddress(tokenAddress)
      : NATIVE_TOKEN_ADDRESS;
  const cleanFrom =
    fromAddress && ethers.isAddress(fromAddress)
      ? ethers.getAddress(fromAddress)
      : roleCtx.actorAddress || '';
  const id = generateFrameworkId('tdep');
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO land_dao_treasury_ledger (
      id, parcel_id, entry_type, token_symbol, token_address, amount_wei, amount_display,
      from_address, to_address, proposal_id, vault_address, chain_id, tx_hash, status,
      created_by_sub, created_at
    ) VALUES (?, ?, 'deposit', ?, ?, ?, ?, ?, ?, '', ?, ?, ?, 'confirmed', ?, ?)`,
    [
      id,
      roleCtx.parcel.parcelId,
      String(tokenSymbol || (cleanToken === NATIVE_TOKEN_ADDRESS ? 'ETH' : 'TOKEN')).slice(0, 16),
      cleanToken,
      amountBig.toString(),
      ethers.formatEther(amountBig),
      cleanFrom,
      dao?.treasuryContractAddress || '',
      dao?.treasuryContractAddress || '',
      Number(dao?.treasuryChainId || DEFAULT_TREASURY_CHAIN_ID),
      String(txHash || '').trim().slice(0, 120),
      roleCtx.actorSub,
      now
    ]
  );

  const summary = await getLandDaoTreasurySummary(db, roleCtx.parcel.parcelId);
  return { recorded: true, entryId: id, parcelId: roleCtx.parcel.parcelId, treasury: summary };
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
    typedData: payload.eip712TypedData || null,
    callArgs: {
      parcelIdBytes32: parcelIdToBytes32(cleanParcelId),
      proposalIdBytes32: proposalIdToBytes32(cleanProposalId),
      token: payload.tokenAddress || NATIVE_TOKEN_ADDRESS,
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
