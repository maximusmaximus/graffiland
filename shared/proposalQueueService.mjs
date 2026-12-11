// @ts-check
/**
 * SPRAY.LAND Framework Primitive 3.6 — Typed Proposal Queues, Signed Accept/Reject Decisions
 * & Multi-Surface Governance Notifications (Chat + Context-Aware In-App + Paired Agents).
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { ethers } from 'ethers';
import { sanitizeAndValidateText } from './textGuard.mjs';
import {
  McpServiceError,
  hashPayloadCanonical,
  normalizeParcelId
} from './mcp/helpers.mjs';
import { createNotification } from './notificationService.mjs';
import {
  NATIVE_TOKEN_ADDRESS,
  buildProposalDecisionMessage,
  buildTreasurySpendTypedData,
  recoverTreasurySpendSigner
} from './daoTreasuryCrypto.mjs';
import {
  USER_ROLES,
  generateFrameworkId,
  normalizePublicEditMode,
  requireExistingParcel,
  requiresPairedHumanPreApproval,
  resolveActorLandRole,
  verifyLandPresence
} from './frameworkPermissions.mjs';
import {
  insertTriggerRecord,
  validateTriggerInput,
  verifyTriggerCreationSignature
} from './triggerService.mjs';
import {
  disableLinkRecord,
  insertLinkRecord,
  validateLinkInput
} from './linkService.mjs';
import { applyTransportConsentDecision } from './transportService.mjs';
import {
  insertPhysicalKeyRecord,
  validatePhysicalKeyInput
} from './consensusKeyService.mjs';
import { insertAndMaterializeActivity } from './activityBuilderService.mjs';
import { enforceAndLinkJamProposal } from './activityProgressService.mjs';
import {
  checkAndTrackExternalOpenDirectAllowance,
  disableCheckpointGroupRecord,
  extractParcelVolumeMetrics,
  insertCheckpointGroupRecord,
  insertCheckpointsBatchRecords,
  recordExternalOpenDirectContribution,
  updateCheckpointGroupRecord,
  validateCheckpointGroupInput,
  validateSingleCheckpointInput
} from './checkpointService.mjs';

export const PROPOSAL_QUEUE_TYPES = Object.freeze([
  'edit',
  'trigger',
  'link',
  'transport',
  'dao_config',
  'dao_treasury',
  'activity',
  'checkpoint'
]);

export const MAJOR_DECISION_QUEUES = new Set(['dao_config', 'dao_treasury']);
export const DEFAULT_PROPOSAL_TTL_HOURS = 168; // 7 days

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function serializeProposalRow(row, votes = []) {
  if (!row) return null;
  const payload = parseJsonSafe(row.payload_json, {});
  const proposerRole = row.proposer_role || USER_ROLES.OTHER_HUMAN;
  return {
    id: row.id,
    parcelId: row.parcel_id,
    landDisplayName: String(row.land_display_name || '').trim(),
    sculptureId: row.sculpture_id || '',
    activityId: String(payload?.activityId || row.activity_id || '').trim(),
    isAgentProposal: proposerRole === USER_ROLES.AI_AGENT || Boolean(row.pairing_code),
    queueType: row.queue_type,
    action: row.action,
    title: row.title,
    summary: row.summary || '',
    payload,
    payloadHash: row.payload_hash || '',
    proposerSub: row.proposer_sub,
    proposerRole: row.proposer_role || USER_ROLES.OTHER_HUMAN,
    proposerName: row.proposer_name || '',
    proposerAddress: row.proposer_address || '',
    proposerSigned: Boolean(row.proposer_signature),
    pairingCode: row.pairing_code || '',
    governanceMode: row.governance_mode || 'landholder',
    requiredApprovals: Number(row.required_approvals || 1),
    acceptCount: Number(row.accept_count || 0),
    rejectCount: Number(row.reject_count || 0),
    requiresPresence: Boolean(row.requires_presence),
    requiresPol: Boolean(row.requires_pol),
    status: row.status || 'pending',
    awaitingPairedHumanPreApproval: row.status === 'awaiting_human_preapproval',
    decisionBySub: row.decision_by_sub || '',
    decisionSignerAddress: row.decision_signer_address || '',
    decisionSigned: Boolean(row.decision_signature),
    decisionNote: row.decision_note || '',
    executionResult: parseJsonSafe(row.execution_result_json, {}),
    votes: (votes || []).map((v) => ({
      id: v.id,
      voterSub: v.voter_sub,
      voterAddress: v.voter_address || '',
      decision: v.decision,
      signed: Boolean(v.signature),
      hasTreasuryEip712Signature: Boolean(v.treasury_eip712_signature),
      presenceVerified: Boolean(v.presence_verified),
      polVerified: Boolean(v.pol_verified),
      createdAt: v.created_at
    })),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at || '',
    expiresAt: row.expires_at
  };
}

export async function recordProposalAudit(
  db,
  {
    proposalId,
    parcelId,
    eventType,
    actorSub = '',
    actorRole = '',
    actorAddress = '',
    signature = '',
    detail = {}
  }
) {
  const id = generateFrameworkId('paud');
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO proposal_audit_log (
      id, proposal_id, parcel_id, event_type, actor_sub, actor_role, actor_address, signature, detail_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      proposalId,
      normalizeParcelId(parcelId),
      eventType,
      actorSub,
      actorRole,
      actorAddress,
      signature,
      JSON.stringify(detail || {}),
      now
    ]
  );
}

/**
 * Fans out proposal alerts to all required surfaces:
 * 1) Context-aware In-App Notifications (`user_notifications`)
 * 2) Paired Agent / Mobile live push (`notifyMobileFn`)
 * 3) Chat surface alert payload (`meta.chatAlert`)
 */
async function dispatchGovernanceNotifications(
  db,
  {
    recipientSubs = [],
    parcelId,
    sculptureId = '',
    proposal,
    eventLabel,
    title,
    message,
    notifyMobileFn = null
  }
) {
  const uniqueSubs = Array.from(
    new Set((recipientSubs || []).map((s) => String(s || '').trim()).filter(Boolean))
  );
  const delivered = [];
  for (const userSub of uniqueSubs) {
    const notif = await createNotification(db, {
      userSub,
      category: 'governance_proposals',
      severity: proposal.queueType === 'dao_treasury' ? 'warning' : 'info',
      title,
      message,
      parcelId,
      sculptureId,
      actionType: 'open_governance_proposal',
      actionLabel: 'Review proposal',
      meta: {
        proposalId: proposal.id,
        queueType: proposal.queueType,
        action: proposal.action,
        status: proposal.status,
        governanceMode: proposal.governanceMode,
        surfaces: ['chat', 'in_app', 'paired_agent'],
        chatAlert: {
          parcelId,
          proposalId: proposal.id,
          queueType: proposal.queueType,
          eventLabel,
          summary: message
        }
      }
    }).catch(() => null);
    if (notif) delivered.push(userSub);
    notifyMobileFn?.({
      userId: userSub,
      type: 'governance_proposal',
      event: eventLabel,
      parcelId,
      proposalId: proposal.id,
      queueType: proposal.queueType,
      status: proposal.status,
      proposal
    });
  }
  return delivered;
}

/**
 * Enqueues a typed proposal into `proposal_queues` and sends multi-surface notifications.
 */
export async function createProposal(
  db,
  {
    parcelId,
    sculptureId = '',
    activityId = '',
    queueType,
    action,
    title,
    summary = '',
    payload = {},
    user,
    signerAddress = '',
    proposerSignature = '',
    isAgentRequest = false,
    pairing = null,
    forceQueueAfterPreapproval = false,
    lat = null,
    lng = null,
    accuracy = null,
    polProof = null,
    ttlHours = DEFAULT_PROPOSAL_TTL_HOURS,
    notifyMobileFn = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required to submit a proposal.', 401);

  const cleanQueue = String(queueType || '').trim().toLowerCase();
  if (!PROPOSAL_QUEUE_TYPES.includes(cleanQueue)) {
    throw new McpServiceError(
      `Invalid queueType "${queueType}". Allowed: ${PROPOSAL_QUEUE_TYPES.join(', ')}.`,
      400
    );
  }
  const cleanAction = String(action || '').trim().toLowerCase();
  if (!cleanAction) {
    throw new McpServiceError('Proposal action is required.', 400);
  }

  const titleCheck = sanitizeAndValidateText(title, {
    fieldLabel: 'Proposal title',
    minLen: 2,
    maxLen: 120,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!titleCheck.ok) {
    throw new McpServiceError(titleCheck.error, 400, {
      policyViolation: Boolean(titleCheck.policyViolation)
    });
  }

  let cleanSummary = '';
  if (summary && String(summary).trim()) {
    const sumCheck = sanitizeAndValidateText(summary, {
      fieldLabel: 'Proposal summary',
      minLen: 1,
      maxLen: 400,
      singleLine: false,
      allowEmpty: true,
      allowUrls: false
    });
    if (!sumCheck.ok) {
      throw new McpServiceError(sumCheck.error, 400, {
        policyViolation: Boolean(sumCheck.policyViolation)
      });
    }
    cleanSummary = sumCheck.value;
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  // DAO-only queues: only active DAO members can propose dao_config or dao_treasury
  if (MAJOR_DECISION_QUEUES.has(cleanQueue)) {
    if (!roleCtx.isDaoActive) {
      throw new McpServiceError(
        `Land ${roleCtx.parcel.parcelId} does not have an active Land DAO yet.`,
        409
      );
    }
    if (roleCtx.role !== USER_ROLES.DAO_MEMBER && roleCtx.role !== USER_ROLES.AI_AGENT) {
      throw new McpServiceError(
        `Only DAO members (or paired agents proposing for review) can create ${cleanQueue} proposals.`,
        403
      );
    }
  } else if (
    roleCtx.role === USER_ROLES.OTHER_HUMAN ||
    (roleCtx.role === USER_ROLES.AI_AGENT && !roleCtx.isLandholderPreDao && !roleCtx.isDaoMember)
  ) {
    // Public editing is open by default ('proposal_required'); restricted locks external humans & agents equally
    if (roleCtx.landSettings.publicEditMode === 'restricted') {
      throw new McpServiceError(
        `Public proposals are currently restricted on Land ${roleCtx.parcel.parcelId}.`,
        403,
        { code: 'PUBLIC_EDITING_RESTRICTED' }
      );
    }
    if (cleanQueue === 'trigger' && !roleCtx.landSettings.allowPublicTriggers) {
      throw new McpServiceError('Public Trigger proposals are disabled on this Land.', 403);
    }
    if (cleanQueue === 'link' && !roleCtx.landSettings.allowPublicLinks) {
      throw new McpServiceError('Public Link proposals are disabled on this Land.', 403);
    }
  }

  // Enforce DAO proposal presence toggle when active (for human proposers)
  const dao = roleCtx.dao;
  if (dao && dao.requirePresenceProposals && !roleCtx.isAgent) {
    verifyLandPresence({
      parcel: roleCtx.parcel,
      lat,
      lng,
      accuracy,
      polProof,
      requirePresence: true,
      requirePol: false,
      actionLabel: 'creating a proposal'
    });
  }

  const id = generateFrameworkId('prop');
  const now = new Date();
  const createdAt = now.toISOString();
  const safeTtlHours = Math.min(720, Math.max(1, Number(ttlHours || DEFAULT_PROPOSAL_TTL_HOURS)));
  const expiresAt = new Date(now.getTime() + safeTtlHours * 3600 * 1000).toISOString();

  // Enrich dao_treasury spend proposals with canonical EIP-712 typed data matching GraffilandLandTreasury.sol
  const finalPayload = payload && typeof payload === 'object' ? { ...payload } : {};
  const cleanActivityId = String(activityId || finalPayload.activityId || '').trim();
  if (cleanActivityId) {
    // Validate parent Build Jam is active, within end date, and submitter has < 3 pending entries
    await enforceAndLinkJamProposal(db, {
      proposalId: '',
      activityId: cleanActivityId,
      parcelId: roleCtx.parcel.parcelId,
      proposerSub: roleCtx.actorSub
    });
    finalPayload.activityId = cleanActivityId;
  }
  if (cleanQueue === 'dao_treasury' && cleanAction === 'treasury_spend') {
    const recipient = String(finalPayload.recipient || '').trim();
    if (!recipient || !ethers.isAddress(recipient)) {
      throw new McpServiceError('Treasury spend proposal requires a valid 0x recipient address.', 400);
    }
    const amountWeiRaw = String(finalPayload.amountWei ?? '0').trim();
    let amountWeiBig;
    try {
      amountWeiBig = BigInt(amountWeiRaw);
    } catch {
      throw new McpServiceError('amountWei must be a valid integer wei string.', 400);
    }
    if (amountWeiBig <= 0n) {
      throw new McpServiceError('Treasury spend amountWei must be greater than 0.', 400);
    }
    const tokenAddress =
      finalPayload.tokenAddress && ethers.isAddress(finalPayload.tokenAddress)
        ? ethers.getAddress(finalPayload.tokenAddress)
        : NATIVE_TOKEN_ADDRESS;
    const deadlineSec = Math.floor(Date.parse(expiresAt) / 1000);
    const spendNonce = Number(dao?.treasurySpendNonce || 0);
    const typedData = buildTreasurySpendTypedData({
      parcelId: roleCtx.parcel.parcelId,
      proposalId: id,
      tokenAddress,
      recipient,
      amountWei: amountWeiBig.toString(),
      deadlineSec,
      nonce: spendNonce,
      chainId: dao?.treasuryChainId || 46630,
      verifyingContract: dao?.treasuryContractAddress || ethers.ZeroAddress
    });
    finalPayload.recipient = ethers.getAddress(recipient);
    finalPayload.tokenAddress = tokenAddress;
    finalPayload.tokenSymbol = String(finalPayload.tokenSymbol || (tokenAddress === NATIVE_TOKEN_ADDRESS ? 'ETH' : 'TOKEN')).slice(0, 16);
    finalPayload.amountWei = amountWeiBig.toString();
    finalPayload.deadlineSec = deadlineSec;
    finalPayload.nonce = spendNonce;
    finalPayload.eip712TypedData = typedData;
  }

  const needsPairedHumanPreApproval = requiresPairedHumanPreApproval(roleCtx, pairing);
  if (needsPairedHumanPreApproval) {
    finalPayload._preapprovalMeta = {
      pairedHumanSub: roleCtx.actorSub,
      agentName: String(pairing?.agentName || '').trim(),
      pairingCode: String(pairing?.code || '').trim(),
      targetEditMode: String(roleCtx.landSettings?.publicEditMode || 'proposal_required'),
      canAutoExecuteOpenDirect:
        !forceQueueAfterPreapproval &&
        !roleCtx.isDaoActive &&
        String(roleCtx.landSettings?.publicEditMode || '') === 'open_direct'
    };
  }

  const payloadJson = JSON.stringify(finalPayload);
  if (payloadJson.length > 32768) {
    throw new McpServiceError('Proposal payload exceeds 32 KB limit.', 400);
  }
  const payloadHash = hashPayloadCanonical(finalPayload);

  const governanceMode = dao ? 'dao' : 'landholder';
  const requiredApprovals = dao ? dao.quorumThreshold : 1;
  const requiresPresence = Boolean(
    dao && MAJOR_DECISION_QUEUES.has(cleanQueue) && dao.requirePresenceMajorDecisions
  );
  const requiresPol = Boolean(
    dao && MAJOR_DECISION_QUEUES.has(cleanQueue) && dao.requirePolMajorDecisions
  );
  const initialStatus = needsPairedHumanPreApproval ? 'awaiting_human_preapproval' : 'pending';

  await db.run(
    `INSERT INTO proposal_queues (
      id, parcel_id, sculpture_id, queue_type, action, title, summary,
      payload_json, payload_hash, proposer_sub, proposer_role, proposer_name,
      proposer_address, proposer_signature, pairing_code, governance_mode,
      required_approvals, accept_count, reject_count, requires_presence, requires_pol,
      status, decision_by_sub, decision_signer_address, decision_signature,
      decision_note, execution_result_json, created_at, updated_at, resolved_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, '', '', '', '', '{}', ?, ?, '', ?)`,
    [
      id,
      roleCtx.parcel.parcelId,
      String(sculptureId || '').trim(),
      cleanQueue,
      cleanAction,
      titleCheck.value,
      cleanSummary,
      payloadJson,
      payloadHash,
      roleCtx.actorSub,
      roleCtx.role,
      String(user?.username || user?.name || '').trim().slice(0, 80),
      roleCtx.actorAddress,
      String(proposerSignature || '').trim(),
      String(pairing?.code || '').trim(),
      governanceMode,
      requiredApprovals,
      requiresPresence ? 1 : 0,
      requiresPol ? 1 : 0,
      initialStatus,
      createdAt,
      createdAt,
      expiresAt
    ]
  );

  if (cleanActivityId) {
    await enforceAndLinkJamProposal(db, {
      proposalId: id,
      activityId: cleanActivityId,
      parcelId: roleCtx.parcel.parcelId,
      proposerSub: roleCtx.actorSub
    }).catch(() => {});
  }

  await recordProposalAudit(db, {
    proposalId: id,
    parcelId: roleCtx.parcel.parcelId,
    eventType: needsPairedHumanPreApproval ? 'created_awaiting_human_preapproval' : 'created',
    actorSub: roleCtx.actorSub,
    actorRole: roleCtx.role,
    actorAddress: roleCtx.actorAddress,
    signature: String(proposerSignature || ''),
    detail: {
      queueType: cleanQueue,
      action: cleanAction,
      governanceMode,
      requiredApprovals,
      activityId: cleanActivityId,
      awaitingPairedHumanPreApproval: needsPairedHumanPreApproval
    }
  });

  const row = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [id]);
  const proposal = serializeProposalRow(row, []);

  if (needsPairedHumanPreApproval) {
    // Step 1 of 2: notify ONLY the paired human — do NOT alert third-party Land stakeholders yet!
    const notifiedUsers = await dispatchGovernanceNotifications(db, {
      recipientSubs: [roleCtx.actorSub],
      parcelId: roleCtx.parcel.parcelId,
      sculptureId: String(sculptureId || '').trim(),
      proposal,
      eventLabel: 'proposal_preapproval_required',
      title: `Approve agent proposal before sending: ${titleCheck.value}`,
      message: `${pairing?.agentName || 'Your paired AI agent'} wants to propose "${titleCheck.value}" on third-party Land ${roleCtx.parcel.parcelId}. Approve to forward it, or Reject to cancel.`,
      notifyMobileFn
    });
    return {
      status: 'awaiting_human_preapproval',
      requiresApproval: true,
      awaitingPairedHumanPreApproval: true,
      proposal,
      notifiedUsers
    };
  }

  // Notify Landholder + First-Spark Co-Curator (pre-DAO) or ALL DAO members (post-DAO) across In-App, Paired Agents, and Chat metadata
  const preDaoRecipients = [];
  if (roleCtx.parcel.ownerSub) preDaoRecipients.push(roleCtx.parcel.ownerSub);
  if (roleCtx.parcel.hasDistinctFirstSpark && roleCtx.parcel.firstHumanSub) {
    preDaoRecipients.push(roleCtx.parcel.firstHumanSub);
  }
  const recipients = dao ? dao.members.map((m) => m.userSub) : preDaoRecipients;
  const notifiedUsers = await dispatchGovernanceNotifications(db, {
    recipientSubs: recipients,
    parcelId: roleCtx.parcel.parcelId,
    sculptureId: String(sculptureId || '').trim(),
    proposal,
    eventLabel: 'proposal_created',
    title: `New ${cleanQueue.replace('_', ' ')} proposal: ${titleCheck.value}`,
    message:
      cleanSummary ||
      `${proposal.proposerName || proposal.proposerRole} proposed "${titleCheck.value}" on ${roleCtx.parcel.parcelId}. Accept or Reject.`,
    notifyMobileFn
  });

  return {
    status: 'pending_approval',
    requiresApproval: true,
    proposal,
    notifiedUsers
  };
}

/**
 * Unified Trigger creation entry point respecting the 4-Role Matrix:
 * - Pre-DAO Landholder: executes directly (with verified creation signature if provided).
 * - DAO Member / Other Human / AI Agent: routes into the typed `trigger` proposal queue.
 */
export async function createTriggerOrPropose(
  db,
  {
    parcelId,
    input = {},
    user,
    signerAddress = '',
    signature = '',
    nonce = '',
    isAgentRequest = false,
    pairing = null,
    asProposal = false,
    lat = null,
    lng = null,
    accuracy = null,
    notifyMobileFn = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required to create a Trigger.', 401);
  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const validated = await validateTriggerInput(db, { parcelId: roleCtx.parcel.parcelId, input });

  const sigCheck = verifyTriggerCreationSignature({
    parcelId: validated.parcelId,
    sculptureId: validated.sculptureId,
    triggerType: validated.triggerType,
    name: validated.name,
    actionType: validated.actionType,
    signerAddress: signerAddress || roleCtx.actorAddress,
    signature,
    nonce
  });

  const canDirect =
    !asProposal &&
    (roleCtx.canExecuteDirectly ||
      (!roleCtx.isDaoActive &&
        !roleCtx.isAgent &&
        roleCtx.landSettings.publicEditMode === 'open_direct' &&
        roleCtx.landSettings.allowPublicTriggers));

  if (canDirect) {
    const trigger = await insertTriggerRecord(db, {
      validated,
      createdBySub: roleCtx.actorSub,
      createdByRole: roleCtx.role,
      creatorSignature: sigCheck.signed ? signature : '',
      creatorSignerAddress: sigCheck.signerAddress || roleCtx.actorAddress
    });
    return { status: 'created', executedDirectly: true, trigger };
  }

  return createProposal(db, {
    parcelId: validated.parcelId,
    sculptureId: validated.sculptureId,
    queueType: 'trigger',
    action: 'create_trigger',
    title: `Add Trigger: ${validated.name}`,
    summary:
      validated.description ||
      `Create ${validated.triggerType} trigger (${validated.actionType}) on ${validated.parcelId}.`,
    payload: {
      triggerInput: {
        ...input,
        name: validated.name,
        description: validated.description,
        triggerType: validated.triggerType,
        sculptureId: validated.sculptureId,
        isHidden: validated.isHidden,
        unlockMode: validated.unlockMode,
        chatCommand: validated.chatCommand,
        unlockHint: validated.unlockHint,
        proximityRadiusM: validated.proximityRadiusM,
        actionType: validated.actionType,
        actionPayload: validated.actionPayload,
        physicsMeta: validated.physicsMeta,
        cooldownSec: validated.cooldownSec
      },
      // Persist pre-hashed secret so plaintext never sits in proposal_queues
      unlockSecretHash: validated.unlockSecretHash
    },
    user,
    signerAddress: sigCheck.signerAddress || roleCtx.actorAddress,
    proposerSignature: sigCheck.signed ? signature : '',
    isAgentRequest,
    pairing,
    lat,
    lng,
    accuracy,
    notifyMobileFn
  });
}

/**
 * Unified Link creation entry point respecting the 4-Role Matrix and R2 preview offload.
 */
export async function createLinkOrPropose(
  db,
  {
    parcelId,
    input = {},
    user,
    signerAddress = '',
    signature = '',
    isAgentRequest = false,
    pairing = null,
    asProposal = false,
    lat = null,
    lng = null,
    accuracy = null,
    offloadPreviewFn = null,
    notifyMobileFn = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required to create a Link.', 401);
  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const validated = await validateLinkInput(db, { parcelId: roleCtx.parcel.parcelId, input });

  const canDirect =
    !asProposal &&
    (roleCtx.canExecuteDirectly ||
      (!roleCtx.isDaoActive &&
        !roleCtx.isAgent &&
        roleCtx.landSettings.publicEditMode === 'open_direct' &&
        roleCtx.landSettings.allowPublicLinks));

  if (canDirect) {
    // Consensual cross-Land bidirectional portal rule (PDF 03 Round 3):
    // Outgoing leg A -> B activates immediately as 'send'; return leg B -> A opens immediately only
    // when caller can directly edit Land B (or Land B is pre-DAO open_direct with allowPublicLinks),
    // otherwise it is queued for Land B's approval (or stays one-way if Land B is restricted).
    const isCrossLandBidiPortal =
      validated.linkType === 'transport' &&
      validated.direction === 'bidirectional' &&
      validated.targetParcelId &&
      validated.targetParcelId !== validated.parcelId;

    if (isCrossLandBidiPortal) {
      let targetRoleCtx = null;
      try {
        targetRoleCtx = await resolveActorLandRole(db, {
          parcelId: validated.targetParcelId,
          user,
          signerAddress,
          isAgentRequest,
          pairing
        });
      } catch {
        targetRoleCtx = null;
      }
      const canDirectTarget = Boolean(
        targetRoleCtx &&
          (targetRoleCtx.canExecuteDirectly ||
            (!targetRoleCtx.isDaoActive &&
              targetRoleCtx.landSettings.publicEditMode === 'open_direct' &&
              targetRoleCtx.landSettings.allowPublicLinks))
      );
      const outgoingLink = await insertLinkRecord(db, {
        validated: { ...validated, direction: canDirectTarget ? 'bidirectional' : 'send' },
        createdBySub: roleCtx.actorSub,
        createdByRole: roleCtx.role,
        creatorSignature: signature,
        offloadPreviewFn
      });
      if (canDirectTarget && targetRoleCtx) {
        const returnValidated = await validateLinkInput(db, {
          parcelId: validated.targetParcelId,
          input: {
            title: `Return Portal: ${validated.parcelId}`,
            description: `Return portal paired with ${validated.parcelId}.`,
            linkType: 'transport',
            direction: 'bidirectional',
            targetParcelId: validated.parcelId,
            surfaceAttachment: validated.surfaceAttachment
          }
        });
        const returnLink = await insertLinkRecord(db, {
          validated: returnValidated,
          createdBySub: roleCtx.actorSub,
          createdByRole: targetRoleCtx.role,
          creatorSignature: signature
        });
        return {
          status: 'created',
          executedDirectly: true,
          link: outgoingLink,
          returnPortalStatus: 'active',
          returnLink
        };
      }
      if (targetRoleCtx && targetRoleCtx.landSettings.publicEditMode !== 'restricted') {
        const returnProposal = await createProposal(db, {
          parcelId: validated.targetParcelId,
          queueType: 'link',
          action: 'create_link',
          title: `Return Portal from ${validated.parcelId}`,
          summary: `${validated.parcelId} linked a one-way portal here and requests a matching return portal.`,
          payload: {
            linkInput: {
              title: `Return Portal: ${validated.parcelId}`,
              description: `Consensual return portal back to ${validated.parcelId}.`,
              linkType: 'transport',
              direction: 'bidirectional',
              targetParcelId: validated.parcelId,
              surfaceAttachment: validated.surfaceAttachment
            },
            pairedOutgoingLinkId: outgoingLink.id
          },
          user,
          signerAddress: signerAddress || roleCtx.actorAddress,
          proposerSignature: signature,
          isAgentRequest,
          pairing,
          lat,
          lng,
          accuracy,
          notifyMobileFn
        });
        return {
          status: 'created',
          executedDirectly: true,
          link: outgoingLink,
          returnPortalStatus: 'pending_target_approval',
          returnProposalId: returnProposal.proposal?.id || ''
        };
      }
      return {
        status: 'created',
        executedDirectly: true,
        link: outgoingLink,
        returnPortalStatus: 'one_way_only_target_restricted'
      };
    }

    const link = await insertLinkRecord(db, {
      validated,
      createdBySub: roleCtx.actorSub,
      createdByRole: roleCtx.role,
      creatorSignature: signature,
      offloadPreviewFn
    });
    return { status: 'created', executedDirectly: true, link };
  }

  return createProposal(db, {
    parcelId: validated.parcelId,
    sculptureId: validated.sculptureId,
    queueType: 'link',
    action: 'create_link',
    title: `Add Link: ${validated.title}`,
    summary:
      validated.description ||
      `Attach ${validated.linkType} (${validated.direction}) Link to ${validated.entityType} on ${validated.parcelId}.`,
    payload: {
      linkInput: {
        ...input,
        title: validated.title,
        description: validated.description,
        sculptureId: validated.sculptureId,
        linkType: validated.linkType,
        direction: validated.direction,
        targetUrl: validated.targetUrl,
        targetParcelId: validated.targetParcelId,
        targetSculptureId: validated.targetSculptureId,
        surfaceAttachment: validated.surfaceAttachment,
        isHidden: validated.isHidden,
        unlockTriggerId: validated.unlockTriggerId,
        mediaMimeType: validated.mediaMimeType,
        previewWidth: validated.previewWidth,
        previewHeight: validated.previewHeight,
        fullResPolicy: validated.fullResPolicy,
        fullResUrl: validated.fullResUrl
      }
    },
    user,
    signerAddress: signerAddress || roleCtx.actorAddress,
    proposerSignature: signature,
    isAgentRequest,
    pairing,
    lat,
    lng,
    accuracy,
    notifyMobileFn
  });
}

/**
 * Unified Link deletion entry point (pre-DAO Landholder deletes directly; DAO/Agents propose).
 */
export async function deleteLinkOrPropose(
  db,
  {
    linkId,
    user,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    lat = null,
    lng = null,
    accuracy = null,
    notifyMobileFn = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required to delete a Link.', 401);
  const existing = await db.get('SELECT * FROM entity_links WHERE id = ? AND enabled = 1', [
    String(linkId || '').trim()
  ]);
  if (!existing) throw new McpServiceError('Link not found.', 404);

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: existing.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  if (roleCtx.canExecuteDirectly) {
    return disableLinkRecord(db, { linkId: existing.id });
  }

  return createProposal(db, {
    parcelId: existing.parcel_id,
    sculptureId: existing.sculpture_id || '',
    queueType: 'link',
    action: 'delete_link',
    title: `Remove Link: ${existing.title}`,
    summary: `Disable Link ${existing.id} ("${existing.title}") on ${existing.parcel_id}.`,
    payload: { linkId: existing.id },
    user,
    signerAddress: signerAddress || roleCtx.actorAddress,
    isAgentRequest,
    pairing,
    lat,
    lng,
    accuracy,
    notifyMobileFn
  });
}

/**
 * Lists proposals filtered by parcel, parcel list, separate queueType, status, or proposer.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   parcelId?: string,
 *   parcelIds?: string[] | null,
 *   queueType?: string,
 *   status?: string,
 *   proposerSub?: string,
 *   proposerRole?: string,
 *   activityId?: string,
 *   includePreapprovalForSub?: string,
 *   limit?: number
 * }} [opts]
 */
export async function listProposals(
  db,
  {
    parcelId = '',
    parcelIds = null,
    queueType = '',
    status = '',
    proposerSub = '',
    proposerRole = '',
    activityId = '',
    includePreapprovalForSub = '',
    limit = 50
  } = {}
) {
  const baseWhere = [];
  const baseParams = [];
  const cleanStatus = String(status || '').trim().toLowerCase();
  const cleanPreapprovalSub = String(includePreapprovalForSub || '').trim();

  if (parcelId) {
    baseWhere.push('pq.parcel_id = ?');
    baseParams.push(normalizeParcelId(parcelId));
  }
  if (queueType) {
    const cleanQueue = String(queueType).trim().toLowerCase();
    if (!PROPOSAL_QUEUE_TYPES.includes(cleanQueue)) {
      throw new McpServiceError(`Invalid queueType "${queueType}".`, 400);
    }
    baseWhere.push('pq.queue_type = ?');
    baseParams.push(cleanQueue);
  }
  if (cleanStatus) {
    baseWhere.push('pq.status = ?');
    baseParams.push(cleanStatus);
  } else if (!proposerSub) {
    // Keep unapproved third-party paired-agent drafts hidden from remote Landholders
    baseWhere.push("pq.status != 'awaiting_human_preapproval'");
  }
  if (proposerSub) {
    baseWhere.push('pq.proposer_sub = ?');
    baseParams.push(String(proposerSub).trim());
  }
  if (proposerRole) {
    const cleanRole = String(proposerRole).trim().toLowerCase();
    if (cleanRole === 'ai_agent' || cleanRole === 'agent') {
      baseWhere.push("(pq.proposer_role = 'ai_agent' OR pq.pairing_code != '')");
    } else if (cleanRole === 'human') {
      baseWhere.push("(pq.proposer_role != 'ai_agent' AND pq.pairing_code = '')");
    }
  }
  if (activityId) {
    baseWhere.push(
      'EXISTS (SELECT 1 FROM activity_proposal_links apl WHERE apl.proposal_id = pq.id AND apl.activity_id = ?)'
    );
    baseParams.push(String(activityId).trim());
  }

  const cleanLimit = Math.min(200, Math.max(1, Number(limit || 50)));

  const queuesSummary = {};
  for (const qt of PROPOSAL_QUEUE_TYPES) {
    queuesSummary[qt] = {
      pending: 0,
      awaiting_human_preapproval: 0,
      accepted: 0,
      rejected: 0,
      expired: 0
    };
  }

  /** @param {string[]} whereClauses @param {any[]} queryParams */
  const queryProposalRows = async (whereClauses, queryParams) => {
    const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const joinedSql = `SELECT pq.*, COALESCE(pc.custom_name, '') AS land_display_name
      FROM proposal_queues pq
      LEFT JOIN parcel_curations pc ON pc.parcel_id = pq.parcel_id
      ${whereSql}
      ORDER BY pq.created_at DESC
      LIMIT ?`;
    try {
      return (await db.all(joinedSql, [...queryParams, cleanLimit])) || [];
    } catch {
      const plainWhere = whereClauses.map((clause) => clause.replace(/\bpq\./g, ''));
      const plainSql = `SELECT * FROM proposal_queues ${
        plainWhere.length ? `WHERE ${plainWhere.join(' AND ')}` : ''
      } ORDER BY created_at DESC LIMIT ?`;
      return (await db.all(plainSql, [...queryParams, cleanLimit])) || [];
    }
  };

  let rows = [];
  const seenRowIds = new Set();
  if (!parcelId && Array.isArray(parcelIds)) {
    const cleanIds = Array.from(
      new Set(parcelIds.map((id) => normalizeParcelId(id)).filter(Boolean))
    );
    if (cleanIds.length > 0) {
      // Chunk into batches of 50 to stay comfortably under D1's SQL bind-parameter limit
      const CHUNK_SIZE = 50;
      for (let i = 0; i < cleanIds.length; i += CHUNK_SIZE) {
        const chunk = cleanIds.slice(i, i + CHUNK_SIZE);
        const placeholders = chunk.map(() => '?').join(', ');
        const chunkRows = await queryProposalRows(
          [...baseWhere, `pq.parcel_id IN (${placeholders})`],
          [...baseParams, ...chunk]
        );
        for (const row of chunkRows) {
          if (!row?.id || seenRowIds.has(row.id)) continue;
          seenRowIds.add(row.id);
          rows.push(row);
        }
      }
    }
  } else {
    const fetched = await queryProposalRows(baseWhere, baseParams);
    for (const row of fetched) {
      if (!row?.id || seenRowIds.has(row.id)) continue;
      seenRowIds.add(row.id);
      rows.push(row);
    }
  }

  // Merge paired human's own third-party pre-approval drafts (even if they govern 0 Lands!)
  if (
    cleanPreapprovalSub &&
    (!cleanStatus || cleanStatus === 'awaiting_human_preapproval')
  ) {
    const preWhere = ['pq.proposer_sub = ?', "pq.status = 'awaiting_human_preapproval'"];
    const preParams = [cleanPreapprovalSub];
    if (parcelId) {
      preWhere.push('pq.parcel_id = ?');
      preParams.push(normalizeParcelId(parcelId));
    }
    if (queueType) {
      preWhere.push('pq.queue_type = ?');
      preParams.push(String(queueType).trim().toLowerCase());
    }
    const preRows = await queryProposalRows(preWhere, preParams);
    for (const row of preRows) {
      if (!row?.id || seenRowIds.has(row.id)) continue;
      seenRowIds.add(row.id);
      rows.push(row);
    }
  }

  rows.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  if (rows.length > cleanLimit) {
    rows = rows.slice(0, cleanLimit);
  }

  const proposals = [];

  for (const row of rows || []) {
    const votes = await db
      .all('SELECT * FROM land_dao_votes WHERE proposal_id = ? ORDER BY created_at ASC', [row.id])
      .catch(() => []);
    const serialized = serializeProposalRow(row, votes);
    proposals.push(serialized);
    if (queuesSummary[row.queue_type] && queuesSummary[row.queue_type][row.status] !== undefined) {
      queuesSummary[row.queue_type][row.status] += 1;
    }
  }

  return {
    proposals,
    total: proposals.length,
    queuesSummary
  };
}

/**
 * Gets full status, vote tally, and audit trail for a single proposal (agent & human status tool).
 */
export async function getProposalStatus(db, { proposalId }) {
  const cleanId = String(proposalId || '').trim();
  if (!cleanId) throw new McpServiceError('proposalId is required.', 400);

  const row = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
  if (!row) throw new McpServiceError('Proposal not found.', 404);

  const votes = await db
    .all('SELECT * FROM land_dao_votes WHERE proposal_id = ? ORDER BY created_at ASC', [cleanId])
    .catch(() => []);
  const audit = await db
    .all('SELECT * FROM proposal_audit_log WHERE proposal_id = ? ORDER BY created_at DESC LIMIT 30', [
      cleanId
    ])
    .catch(() => []);

  return {
    proposal: serializeProposalRow(row, votes),
    audit: (audit || []).map((a) => ({
      id: a.id,
      eventType: a.event_type,
      actorSub: a.actor_sub,
      actorRole: a.actor_role,
      actorAddress: a.actor_address,
      signed: Boolean(a.signature),
      detail: parseJsonSafe(a.detail_json, {}),
      createdAt: a.created_at
    }))
  };
}

/**
 * Executes an accepted proposal's payload against its target primitive or DAO ledger.
 */
async function executeAcceptedProposal(
  db,
  row,
  { offloadPreviewFn = null, featurePersistencePolicy = '' } = {}
) {
  const payload = parseJsonSafe(row.payload_json, {});
  const action = String(row.action || '').toLowerCase();

  if (action === 'create_trigger') {
    const triggerInput = payload.triggerInput || payload;
    const validated = await validateTriggerInput(db, {
      parcelId: row.parcel_id,
      input: triggerInput
    });
    if (payload.unlockSecretHash && !validated.unlockSecretHash) {
      validated.unlockSecretHash = String(payload.unlockSecretHash);
    }
    const trigger = await insertTriggerRecord(db, {
      validated,
      createdBySub: row.proposer_sub,
      createdByRole: row.proposer_role,
      creatorSignature: row.proposer_signature || '',
      creatorSignerAddress: row.proposer_address || ''
    });
    return { executed: true, action, trigger };
  }

  if (action === 'create_link') {
    const linkInput = payload.linkInput || payload;
    const validated = await validateLinkInput(db, {
      parcelId: row.parcel_id,
      input: linkInput
    });
    const link = await insertLinkRecord(db, {
      validated,
      createdBySub: row.proposer_sub,
      createdByRole: row.proposer_role,
      creatorSignature: row.proposer_signature || '',
      offloadPreviewFn
    });
    if (payload?.pairedOutgoingLinkId) {
      await db
        .run(
          "UPDATE entity_links SET direction = 'bidirectional', updated_at = ? WHERE id = ? AND link_type = 'transport' AND enabled = 1",
          [new Date().toISOString(), String(payload.pairedOutgoingLinkId).trim()]
        )
        .catch(() => {});
    }
    return { executed: true, action, link };
  }

  if (action === 'delete_link') {
    const res = await disableLinkRecord(db, { linkId: payload.linkId });
    return { executed: true, action, ...res };
  }

  if (action === 'update_dao_config' || action === 'update_land_settings') {
    const now = new Date().toISOString();
    // Apply DAO presence toggles if supplied
    const daoRow = await db.get('SELECT * FROM land_daos WHERE parcel_id = ?', [row.parcel_id]);
    if (daoRow) {
      const nextPresenceChat =
        payload.requirePresenceChat !== undefined
          ? payload.requirePresenceChat
            ? 1
            : 0
          : daoRow.require_presence_chat;
      const nextPresenceProposals =
        payload.requirePresenceProposals !== undefined
          ? payload.requirePresenceProposals
            ? 1
            : 0
          : daoRow.require_presence_proposals;
      const nextPresenceMajor =
        payload.requirePresenceMajorDecisions !== undefined
          ? payload.requirePresenceMajorDecisions
            ? 1
            : 0
          : daoRow.require_presence_major_decisions;
      const nextPolMajor =
        payload.requirePolMajorDecisions !== undefined
          ? payload.requirePolMajorDecisions
            ? 1
            : 0
          : daoRow.require_pol_major_decisions;
      const nextTreasuryContract =
        payload.treasuryContractAddress && ethers.isAddress(payload.treasuryContractAddress)
          ? ethers.getAddress(payload.treasuryContractAddress)
          : daoRow.treasury_contract_address;
      await db.run(
        `UPDATE land_daos
         SET require_presence_chat = ?,
             require_presence_proposals = ?,
             require_presence_major_decisions = ?,
             require_pol_major_decisions = ?,
             treasury_contract_address = ?,
             updated_at = ?
         WHERE parcel_id = ?`,
        [
          nextPresenceChat,
          nextPresenceProposals,
          nextPresenceMajor,
          nextPolMajor,
          nextTreasuryContract,
          now,
          row.parcel_id
        ]
      );
    }

    // Apply public_edit_mode / land_settings fields if supplied
    const existingSettings = await db.get('SELECT * FROM land_settings WHERE parcel_id = ?', [
      row.parcel_id
    ]);
    const publicEditMode =
      payload.publicEditMode !== undefined
        ? normalizePublicEditMode(payload.publicEditMode)
        : normalizePublicEditMode(existingSettings?.public_edit_mode);
    const allowPublicTriggers =
      payload.allowPublicTriggers !== undefined
        ? payload.allowPublicTriggers
          ? 1
          : 0
        : Number(existingSettings?.allow_public_triggers ?? 1);
    const allowPublicLinks =
      payload.allowPublicLinks !== undefined
        ? payload.allowPublicLinks
          ? 1
          : 0
        : Number(existingSettings?.allow_public_links ?? 1);
    const freezePlacements =
      payload.frozen !== undefined
        ? payload.frozen
          ? 1
          : 0
        : Number(existingSettings?.freeze_placements ?? 0);

    await db.run(
      `INSERT INTO land_settings (
        parcel_id, owner_sub, owner_address, public_edit_mode, allow_public_triggers,
        allow_public_links, freeze_placements, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(parcel_id) DO UPDATE SET
        public_edit_mode = excluded.public_edit_mode,
        allow_public_triggers = excluded.allow_public_triggers,
        allow_public_links = excluded.allow_public_links,
        freeze_placements = excluded.freeze_placements,
        updated_at = excluded.updated_at`,
      [
        row.parcel_id,
        existingSettings?.owner_sub || row.proposer_sub,
        existingSettings?.owner_address || row.proposer_address || '',
        publicEditMode,
        allowPublicTriggers,
        allowPublicLinks,
        freezePlacements,
        now
      ]
    );
    return {
      executed: true,
      action,
      publicEditMode,
      allowPublicTriggers: Boolean(allowPublicTriggers),
      allowPublicLinks: Boolean(allowPublicLinks),
      frozen: Boolean(freezePlacements)
    };
  }

  if (action === 'treasury_spend') {
    const now = new Date().toISOString();
    const daoRow = await db.get('SELECT * FROM land_daos WHERE parcel_id = ?', [row.parcel_id]);
    const tokenAddr = String(payload.tokenAddress || NATIVE_TOKEN_ADDRESS);
    const amountWei = BigInt(String(payload.amountWei || '0'));

    // Compute available confirmed balance for this token to prevent treasury drain
    const ledgerRows = await db.all(
      'SELECT entry_type, amount_wei FROM land_dao_treasury_ledger WHERE parcel_id = ? AND LOWER(token_address) = LOWER(?)',
      [row.parcel_id, tokenAddr]
    );
    let balance = 0n;
    for (const lr of ledgerRows || []) {
      const v = BigInt(String(lr.amount_wei || '0'));
      if (lr.entry_type === 'deposit') balance += v;
      else if (lr.entry_type === 'spend_queued' || lr.entry_type === 'spend_executed') balance -= v;
    }
    if (balance < amountWei) {
      throw new McpServiceError(
        `Insufficient DAO treasury balance for ${payload.tokenSymbol || 'ETH'} (available: ${balance.toString()} wei, requested: ${amountWei.toString()} wei).`,
        409,
        { code: 'INSUFFICIENT_TREASURY_BALANCE' }
      );
    }

    const entryId = generateFrameworkId('tled');
    await db.run(
      `INSERT INTO land_dao_treasury_ledger (
        id, parcel_id, entry_type, token_symbol, token_address, amount_wei, amount_display,
        from_address, to_address, proposal_id, vault_address, chain_id, tx_hash, status,
        created_by_sub, created_at
      ) VALUES (?, ?, 'spend_queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'pending_onchain', ?, ?)`,
      [
        entryId,
        row.parcel_id,
        String(payload.tokenSymbol || 'ETH'),
        tokenAddr,
        amountWei.toString(),
        ethers.formatEther(amountWei),
        daoRow?.treasury_contract_address || '',
        String(payload.recipient || ''),
        row.id,
        daoRow?.treasury_contract_address || '',
        Number(daoRow?.treasury_chain_id || 46630),
        row.proposer_sub,
        now
      ]
    );

    await db.run(
      'UPDATE land_daos SET treasury_spend_nonce = treasury_spend_nonce + 1, updated_at = ? WHERE parcel_id = ?',
      [now, row.parcel_id]
    );

    return {
      executed: true,
      action,
      ledgerEntryId: entryId,
      readyForOnChainExecution: true,
      vaultAddress: daoRow?.treasury_contract_address || '',
      chainId: Number(daoRow?.treasury_chain_id || 46630),
      recipient: payload.recipient,
      tokenAddress: tokenAddr,
      amountWei: amountWei.toString()
    };
  }

  if (action === 'approve_transport_outbound' || action === 'approve_transport_inbound') {
    const direction = action === 'approve_transport_outbound' ? 'outbound' : 'inbound';
    const res = await applyTransportConsentDecision(db, {
      transportId: String(payload.transportId || ''),
      direction,
      decision: 'accept',
      featurePersistencePolicy:
        direction === 'inbound'
          ? featurePersistencePolicy || payload.featurePersistencePolicy || ''
          : ''
    });
    return { executed: true, action, ...res };
  }

  if (action === 'register_physical_key') {
    const keyInput = payload.keyInput || payload;
    const validated = await validatePhysicalKeyInput(db, {
      parcelId: row.parcel_id,
      input: keyInput
    });
    const keyObject = await insertPhysicalKeyRecord(db, {
      validated,
      createdBySub: row.proposer_sub,
      createdByRole: row.proposer_role
    });
    return { executed: true, action, keyObject };
  }

  if (action === 'publish_activity') {
    const res = await insertAndMaterializeActivity(db, {
      parcelId: row.parcel_id,
      definition: payload.definition || payload,
      createdBySub: row.proposer_sub,
      createdByRole: row.proposer_role,
      proposalId: row.id,
      materializePrimitives: payload.materializePrimitives !== false
    });
    return { executed: true, action, ...res };
  }

  if (action === 'create_checkpoint_group') {
    const groupInput = payload.groupInput || payload;
    const validated = await validateCheckpointGroupInput(db, {
      parcelId: row.parcel_id,
      input: groupInput
    });
    const res = await insertCheckpointGroupRecord(db, {
      validated,
      createdBySub: row.proposer_sub,
      createdByRole: row.proposer_role,
      creationSource: 'proposal_approved',
      proposalId: row.id
    });
    return { executed: true, action, group: res.group, checkpoints: res.checkpoints };
  }

  if (action === 'add_checkpoints_batch') {
    const cleanGroupId = String(payload.groupId || '').trim();
    const parcel = await requireExistingParcel(db, row.parcel_id);
    const volume = extractParcelVolumeMetrics(parcel);
    const maxOrderRow = await db.get(
      'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM land_checkpoints WHERE group_id = ? AND enabled = 1',
      [cleanGroupId]
    );
    const startOrder = Number(maxOrderRow?.max_order ?? -1) + 1;
    const rawCps = Array.isArray(payload.checkpoints) ? payload.checkpoints : [];
    const validatedCheckpoints = rawCps.map((cp, idx) =>
      validateSingleCheckpointInput(cp, { parcelVolume: volume, defaultOrder: startOrder + idx })
    );
    const added = await insertCheckpointsBatchRecords(db, {
      groupId: cleanGroupId,
      parcelId: row.parcel_id,
      validatedCheckpoints
    });
    return { executed: true, action, groupId: cleanGroupId, addedCount: added.length, checkpoints: added };
  }

  if (action === 'update_checkpoint_group') {
    const group = await updateCheckpointGroupRecord(db, {
      groupId: String(payload.groupId || ''),
      patch: payload.patch || {}
    });
    return { executed: true, action, group };
  }

  if (action === 'delete_checkpoint_group') {
    const res = await disableCheckpointGroupRecord(db, {
      groupId: String(payload.groupId || '')
    });
    return { executed: true, action, ...res };
  }

  // Forward-compatible execution hook for custom edit proposals
  return { executed: true, action, acceptedPayload: payload };
}

/**
 * Propagates rejection state to multi-party primitives (e.g. Transport requests).
 */
async function onRejectedProposal(db, row) {
  const payload = parseJsonSafe(row.payload_json, {});
  const action = String(row.action || '').toLowerCase();
  if (action === 'approve_transport_outbound' || action === 'approve_transport_inbound') {
    const direction = action === 'approve_transport_outbound' ? 'outbound' : 'inbound';
    return applyTransportConsentDecision(db, {
      transportId: String(payload.transportId || ''),
      direction,
      decision: 'reject'
    });
  }
  return {};
}

/**
 * Responds to a pending proposal: STRICTLY Accept or Reject only (PRD Sec 3.6).
 * - Agents CANNOT approve/reject proposals.
 * - Pre-DAO Landholder decision immediately resolves the proposal.
 * - Active Land DAO records member vote and resolves once quorum is reached or mathematically impossible.
 */
export async function respondToProposal(
  db,
  {
    proposalId,
    decision,
    note = '',
    featurePersistencePolicy = '',
    user,
    signerAddress = '',
    signature = '',
    treasuryEip712Signature = '',
    isAgentRequest = false,
    pairing = null,
    lat = null,
    lng = null,
    accuracy = null,
    polProof = null,
    offloadPreviewFn = null,
    notifyMobileFn = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required to respond to a proposal.', 401);

  const cleanDecision = String(decision || '').trim().toLowerCase();
  if (cleanDecision !== 'accept' && cleanDecision !== 'reject') {
    throw new McpServiceError('Proposal decision must be strictly "accept" or "reject".', 400);
  }

  const cleanId = String(proposalId || '').trim();
  const row = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
  if (!row) throw new McpServiceError('Proposal not found.', 404);

  if (row.status !== 'pending' && row.status !== 'awaiting_human_preapproval') {
    throw new McpServiceError(`Proposal is already ${row.status}.`, 409, {
      code: 'PROPOSAL_ALREADY_RESOLVED',
      status: row.status
    });
  }

  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
    const nowIso = new Date().toISOString();
    await db.run(
      "UPDATE proposal_queues SET status = 'expired', updated_at = ?, resolved_at = ? WHERE id = ?",
      [nowIso, nowIso, cleanId]
    );
    throw new McpServiceError('Proposal has expired.', 410, { code: 'PROPOSAL_EXPIRED' });
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: row.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  // PRD Sec 2: AI Agents cannot execute or approve without human approval
  if (roleCtx.isAgent) {
    throw new McpServiceError(
      'AI agents cannot accept or reject proposals; human Landholder or DAO member approval is required.',
      403,
      { code: 'AGENT_APPROVAL_FORBIDDEN' }
    );
  }

  // Verify optional EIP-191 decision signature
  let verifiedSigner = roleCtx.actorAddress;
  if (signature) {
    const candidateSigner = signerAddress || roleCtx.actorAddress;
    if (!candidateSigner || !ethers.isAddress(candidateSigner)) {
      throw new McpServiceError('Valid signerAddress is required for signed proposal responses.', 400);
    }
    const canonical = buildProposalDecisionMessage({
      proposalId: cleanId,
      parcelId: row.parcel_id,
      decision: cleanDecision,
      signerAddress: ethers.getAddress(candidateSigner)
    });
    let recovered;
    try {
      recovered = ethers.verifyMessage(canonical, signature);
    } catch {
      throw new McpServiceError('Invalid proposal decision signature.', 400);
    }
    if (recovered.toLowerCase() !== candidateSigner.toLowerCase()) {
      throw new McpServiceError('Proposal decision signature does not match signerAddress.', 403);
    }
    verifiedSigner = ethers.getAddress(recovered);
  }

  let cleanNote = '';
  if (note && String(note).trim()) {
    const noteCheck = sanitizeAndValidateText(note, {
      fieldLabel: 'Decision note',
      minLen: 1,
      maxLen: 240,
      singleLine: true,
      allowEmpty: true,
      allowUrls: false
    });
    if (!noteCheck.ok) {
      throw new McpServiceError(noteCheck.error, 400, {
        policyViolation: Boolean(noteCheck.policyViolation)
      });
    }
    cleanNote = noteCheck.value;
  }

  const now = new Date().toISOString();

  // Case 0: Step 1 of 2 — Paired human pre-approval before forwarding an agent's proposal to a third-party Land
  if (row.status === 'awaiting_human_preapproval') {
    if (String(roleCtx.actorSub || '') !== String(row.proposer_sub || '')) {
      throw new McpServiceError(
        'This third-party proposal is awaiting sign-off from the submitting agent’s paired human before Land stakeholders can review it.',
        403,
        { code: 'PAIRED_HUMAN_PREAPPROVAL_REQUIRED' }
      );
    }

    if (cleanDecision === 'reject') {
      await db.run(
        `UPDATE proposal_queues
         SET reject_count = 1,
             status = 'rejected',
             decision_by_sub = ?,
             decision_signer_address = ?,
             decision_signature = ?,
             decision_note = ?,
             updated_at = ?,
             resolved_at = ?
         WHERE id = ?`,
        [roleCtx.actorSub, verifiedSigner, String(signature || ''), cleanNote, now, now, cleanId]
      );
      await recordProposalAudit(db, {
        proposalId: cleanId,
        parcelId: row.parcel_id,
        eventType: 'paired_human_preapproval_rejected',
        actorSub: roleCtx.actorSub,
        actorRole: 'paired_human',
        actorAddress: verifiedSigner,
        signature: String(signature || ''),
        detail: { decision: 'reject', note: cleanNote }
      });
      const updatedRow = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
      return {
        status: 'rejected',
        quorumMet: false,
        preApprovedByPairedHuman: false,
        decision: 'reject',
        proposal: serializeProposalRow(updatedRow, [])
      };
    }

    // Re-check target Land's current permissions before forwarding or running open_direct
    if (roleCtx.landSettings?.frozen) {
      throw new McpServiceError(
        `Land ${row.parcel_id} placements are currently frozen.`,
        403,
        { code: 'LAND_PLACEMENTS_FROZEN' }
      );
    }
    if (roleCtx.landSettings?.publicEditMode === 'restricted') {
      throw new McpServiceError(
        `Public proposals are currently restricted on Land ${row.parcel_id}.`,
        403,
        { code: 'PUBLIC_EDITING_RESTRICTED' }
      );
    }

    const payload = parseJsonSafe(row.payload_json, {});
    const preMeta = payload?._preapprovalMeta && typeof payload._preapprovalMeta === 'object'
      ? payload._preapprovalMeta
      : {};
    const canTryOpenDirect =
      Boolean(preMeta.canAutoExecuteOpenDirect) &&
      !roleCtx.isDaoActive &&
      roleCtx.landSettings?.publicEditMode === 'open_direct';

    if (canTryOpenDirect) {
      const action = String(row.action || '').toLowerCase();
      let cpBatchCount = 0;
      if (action === 'publish_activity') {
        const groups = Array.isArray(payload?.definition?.checkpointGroups)
          ? payload.definition.checkpointGroups
          : [];
        cpBatchCount = groups.reduce(
          (sum, g) => sum + (Array.isArray(g?.checkpoints) ? g.checkpoints.length : 0),
          0
        );
      } else if (action === 'create_checkpoint_group') {
        cpBatchCount = Array.isArray(payload?.groupInput?.checkpoints)
          ? payload.groupInput.checkpoints.length
          : 0;
      } else if (action === 'add_checkpoints_batch') {
        cpBatchCount = Array.isArray(payload?.checkpoints) ? payload.checkpoints.length : 0;
      }

      let openDirectAllowed = true;
      let nextContribCount = -1;
      if (cpBatchCount > 0) {
        const allowance = await checkAndTrackExternalOpenDirectAllowance(db, {
          parcelId: row.parcel_id,
          actorSub: row.proposer_sub,
          batchCount: cpBatchCount
        });
        openDirectAllowed = allowance.allowed;
        if (allowance.allowed) nextContribCount = Number(allowance.nextCount || 0);
      }

      if (openDirectAllowed) {
        const executionResult = await executeAcceptedProposal(db, row, {
          offloadPreviewFn,
          featurePersistencePolicy
        });
        if (nextContribCount >= 0) {
          await recordExternalOpenDirectContribution(db, {
            parcelId: row.parcel_id,
            actorSub: row.proposer_sub,
            nextCount: nextContribCount
          });
        }
        await db.run(
          `UPDATE proposal_queues
           SET accept_count = 1,
               status = 'accepted',
               decision_by_sub = ?,
               decision_signer_address = ?,
               decision_signature = ?,
               decision_note = ?,
               execution_result_json = ?,
               updated_at = ?,
               resolved_at = ?
           WHERE id = ?`,
          [
            roleCtx.actorSub,
            verifiedSigner,
            String(signature || ''),
            cleanNote,
            JSON.stringify(executionResult),
            now,
            now,
            cleanId
          ]
        );
        await recordProposalAudit(db, {
          proposalId: cleanId,
          parcelId: row.parcel_id,
          eventType: 'paired_human_preapproved_and_executed',
          actorSub: roleCtx.actorSub,
          actorRole: 'paired_human',
          actorAddress: verifiedSigner,
          signature: String(signature || ''),
          detail: { decision: 'accept', executedOpenDirect: true, note: cleanNote }
        });
        const updatedRow = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
        const serialized = serializeProposalRow(updatedRow, []);
        const notifyTargets = [roleCtx.parcel.ownerSub].filter(Boolean);
        await dispatchGovernanceNotifications(db, {
          recipientSubs: notifyTargets,
          parcelId: row.parcel_id,
          sculptureId: row.sculpture_id || '',
          proposal: serialized,
          eventLabel: 'proposal_accepted',
          title: `Open-direct update applied: ${row.title}`,
          message: `A paired human approved their agent's "${row.title}" update on open-direct Land ${row.parcel_id}.`,
          notifyMobileFn
        });
        return {
          status: 'accepted',
          quorumMet: true,
          preApprovedByPairedHuman: true,
          executedOpenDirect: true,
          decision: 'accept',
          proposal: serialized
        };
      }
    }

    // Forward to Step 2: remote Landholder / First-Spark Co-Curator / active Land DAO
    await db.run(
      `UPDATE proposal_queues
       SET status = 'pending',
           decision_note = CASE WHEN ? != '' THEN ? ELSE decision_note END,
           updated_at = ?
       WHERE id = ?`,
      [cleanNote, cleanNote, now, cleanId]
    );
    await recordProposalAudit(db, {
      proposalId: cleanId,
      parcelId: row.parcel_id,
      eventType: 'paired_human_preapproved',
      actorSub: roleCtx.actorSub,
      actorRole: 'paired_human',
      actorAddress: verifiedSigner,
      signature: String(signature || ''),
      detail: { decision: 'accept', forwardedToStakeholders: true, note: cleanNote }
    });
    const updatedRow = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
    const serialized = serializeProposalRow(updatedRow, []);

    const preDaoRecipients = [];
    if (roleCtx.parcel.ownerSub) preDaoRecipients.push(roleCtx.parcel.ownerSub);
    if (roleCtx.parcel.hasDistinctFirstSpark && roleCtx.parcel.firstHumanSub) {
      preDaoRecipients.push(roleCtx.parcel.firstHumanSub);
    }
    const recipients = roleCtx.dao ? roleCtx.dao.members.map((m) => m.userSub) : preDaoRecipients;
    const notifiedUsers = await dispatchGovernanceNotifications(db, {
      recipientSubs: recipients,
      parcelId: row.parcel_id,
      sculptureId: row.sculpture_id || '',
      proposal: serialized,
      eventLabel: 'proposal_created',
      title: `New ${String(row.queue_type || '').replace('_', ' ')} proposal: ${row.title}`,
      message:
        row.summary ||
        `${serialized.proposerName || serialized.proposerRole} proposed "${row.title}" on ${row.parcel_id} (pre-approved by paired human). Accept or Reject.`,
      notifyMobileFn
    });

    return {
      status: 'pending',
      quorumMet: false,
      preApprovedByPairedHuman: true,
      forwardedToStakeholders: true,
      decision: 'accept',
      proposal: serialized,
      notifiedUsers
    };
  }

  // Case 1: Active Land DAO governance (quorum voting)
  if (roleCtx.isDaoActive && roleCtx.dao) {
    if (!roleCtx.isDaoMember) {
      throw new McpServiceError(
        `Only active DAO members on ${row.parcel_id} can vote on proposals (full delegation active).`,
        403,
        { code: 'DAO_MEMBER_REQUIRED' }
      );
    }

    const existingVote = await db.get(
      'SELECT id FROM land_dao_votes WHERE proposal_id = ? AND voter_sub = ?',
      [cleanId, roleCtx.actorSub]
    );
    if (existingVote) {
      throw new McpServiceError('You have already voted on this proposal.', 409, {
        code: 'DUPLICATE_DAO_VOTE'
      });
    }

    // Presence / PoL verification for major decisions (Decision A4)
    const presence = verifyLandPresence({
      parcel: roleCtx.parcel,
      lat,
      lng,
      accuracy,
      polProof,
      requirePresence: Boolean(row.requires_presence),
      requirePol: Boolean(row.requires_pol),
      actionLabel: `voting on ${row.queue_type} proposal`
    });

    // Optional EIP-712 SpendProposal signature verification for on-chain GraffilandLandTreasury execution
    let verifiedTreasurySig = '';
    if (treasuryEip712Signature && row.queue_type === 'dao_treasury' && cleanDecision === 'accept') {
      const payload = parseJsonSafe(row.payload_json, {});
      if (!payload.eip712TypedData) {
        throw new McpServiceError('Proposal is missing EIP-712 treasury typed data.', 400);
      }
      let recoveredEip712;
      try {
        recoveredEip712 = recoverTreasurySpendSigner(payload.eip712TypedData, treasuryEip712Signature);
      } catch {
        throw new McpServiceError('Invalid EIP-712 treasury spend signature.', 400);
      }
      const memberAddr = String(roleCtx.daoMemberSeat?.walletAddress || verifiedSigner || '').toLowerCase();
      if (memberAddr && recoveredEip712.toLowerCase() !== memberAddr) {
        throw new McpServiceError(
          'EIP-712 treasury signature signer does not match this DAO member wallet.',
          403
        );
      }
      verifiedTreasurySig = String(treasuryEip712Signature).trim();
    }

    const voteId = generateFrameworkId('dvote');
    await db.run(
      `INSERT INTO land_dao_votes (
        id, proposal_id, parcel_id, voter_sub, voter_address, decision, signature,
        treasury_eip712_signature, presence_verified, pol_verified, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        voteId,
        cleanId,
        row.parcel_id,
        roleCtx.actorSub,
        verifiedSigner,
        cleanDecision,
        String(signature || ''),
        verifiedTreasurySig,
        presence.presenceVerified ? 1 : 0,
        presence.polVerified ? 1 : 0,
        now
      ]
    );

    const voteCounts = await db.all(
      'SELECT decision, COUNT(*) AS cnt FROM land_dao_votes WHERE proposal_id = ? GROUP BY decision',
      [cleanId]
    );
    let acceptCount = 0;
    let rejectCount = 0;
    for (const vc of voteCounts || []) {
      if (vc.decision === 'accept') acceptCount = Number(vc.cnt || 0);
      if (vc.decision === 'reject') rejectCount = Number(vc.cnt || 0);
    }

    const threshold = roleCtx.dao.quorumThreshold;
    const memberCap = roleCtx.dao.memberCap;
    const maxPossibleRejectsBeforeImpossible = memberCap - threshold;

    let nextStatus = 'pending';
    let executionResult = {};
    let resolvedAt = '';

    if (acceptCount >= threshold) {
      executionResult = await executeAcceptedProposal(db, row, {
        offloadPreviewFn,
        featurePersistencePolicy
      });
      nextStatus = 'accepted';
      resolvedAt = now;
    } else if (rejectCount > maxPossibleRejectsBeforeImpossible) {
      executionResult = await onRejectedProposal(db, row);
      nextStatus = 'rejected';
      resolvedAt = now;
    }

    await db.run(
      `UPDATE proposal_queues
       SET accept_count = ?,
           reject_count = ?,
           status = ?,
           decision_by_sub = CASE WHEN ? != 'pending' THEN ? ELSE decision_by_sub END,
           decision_signer_address = CASE WHEN ? != 'pending' THEN ? ELSE decision_signer_address END,
           decision_signature = CASE WHEN ? != 'pending' THEN ? ELSE decision_signature END,
           decision_note = CASE WHEN ? != '' THEN ? ELSE decision_note END,
           execution_result_json = CASE WHEN ? != 'pending' THEN ? ELSE execution_result_json END,
           updated_at = ?,
           resolved_at = CASE WHEN ? != 'pending' THEN ? ELSE resolved_at END
       WHERE id = ?`,
      [
        acceptCount,
        rejectCount,
        nextStatus,
        nextStatus,
        roleCtx.actorSub,
        nextStatus,
        verifiedSigner,
        nextStatus,
        String(signature || ''),
        cleanNote,
        cleanNote,
        nextStatus,
        JSON.stringify(executionResult),
        now,
        nextStatus,
        resolvedAt,
        cleanId
      ]
    );

    await recordProposalAudit(db, {
      proposalId: cleanId,
      parcelId: row.parcel_id,
      eventType: nextStatus === 'pending' ? `dao_vote_${cleanDecision}` : `dao_resolved_${nextStatus}`,
      actorSub: roleCtx.actorSub,
      actorRole: roleCtx.role,
      actorAddress: verifiedSigner,
      signature: String(signature || ''),
      detail: {
        decision: cleanDecision,
        acceptCount,
        rejectCount,
        threshold,
        memberCap,
        presenceVerified: presence.presenceVerified,
        polVerified: presence.polVerified
      }
    });

    const updatedRow = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
    const allVotes = await db.all(
      'SELECT * FROM land_dao_votes WHERE proposal_id = ? ORDER BY created_at ASC',
      [cleanId]
    );
    const serialized = serializeProposalRow(updatedRow, allVotes);

    if (nextStatus !== 'pending') {
      const notifyTargets = [
        row.proposer_sub,
        ...roleCtx.dao.members.map((m) => m.userSub)
      ];
      await dispatchGovernanceNotifications(db, {
        recipientSubs: notifyTargets,
        parcelId: row.parcel_id,
        sculptureId: row.sculpture_id || '',
        proposal: serialized,
        eventLabel: `proposal_${nextStatus}`,
        title: `DAO proposal ${nextStatus}: ${row.title}`,
        message: `Land DAO on ${row.parcel_id} reached ${acceptCount}/${threshold} accepts (${rejectCount} rejects) — "${row.title}" is now ${nextStatus}.`,
        notifyMobileFn
      });
    }

    return {
      status: nextStatus,
      quorumMet: nextStatus === 'accepted',
      voteRecorded: cleanDecision,
      acceptCount,
      rejectCount,
      requiredApprovals: threshold,
      proposal: serialized
    };
  }

  // Case 2: Pre-DAO Landholder OR First-Spark Co-Curator approval
  if (!roleCtx.isLandholderPreDao && !roleCtx.isCoCurator) {
    throw new McpServiceError(
      `Only the Landholder or First-Spark Co-Curator of ${row.parcel_id} can accept or reject proposals.`,
      403,
      { code: 'LANDHOLDER_REQUIRED' }
    );
  }

  let executionResult = {};
  const nextStatus = cleanDecision === 'accept' ? 'accepted' : 'rejected';
  if (cleanDecision === 'accept') {
    executionResult = await executeAcceptedProposal(db, row, {
      offloadPreviewFn,
      featurePersistencePolicy
    });
  } else {
    executionResult = await onRejectedProposal(db, row);
  }

  await db.run(
    `UPDATE proposal_queues
     SET accept_count = ?,
         reject_count = ?,
         status = ?,
         decision_by_sub = ?,
         decision_signer_address = ?,
         decision_signature = ?,
         decision_note = ?,
         execution_result_json = ?,
         updated_at = ?,
         resolved_at = ?
     WHERE id = ?`,
    [
      cleanDecision === 'accept' ? 1 : 0,
      cleanDecision === 'reject' ? 1 : 0,
      nextStatus,
      roleCtx.actorSub,
      verifiedSigner,
      String(signature || ''),
      cleanNote,
      JSON.stringify(executionResult),
      now,
      now,
      cleanId
    ]
  );

  const actorDecisionLabel = roleCtx.isCoCurator ? 'co_curator' : 'landholder';
  await recordProposalAudit(db, {
    proposalId: cleanId,
    parcelId: row.parcel_id,
    eventType: `${actorDecisionLabel}_${nextStatus}`,
    actorSub: roleCtx.actorSub,
    actorRole: roleCtx.isCoCurator ? 'co_curator' : roleCtx.role,
    actorAddress: verifiedSigner,
    signature: String(signature || ''),
    detail: { decision: cleanDecision, note: cleanNote, isCoCurator: Boolean(roleCtx.isCoCurator) }
  });

  const updatedRow = await db.get('SELECT * FROM proposal_queues WHERE id = ?', [cleanId]);
  const serialized = serializeProposalRow(updatedRow, []);

  const decisionRecipients = [row.proposer_sub];
  if (roleCtx.isCoCurator && roleCtx.parcel.ownerSub) {
    decisionRecipients.push(roleCtx.parcel.ownerSub);
  } else if (roleCtx.parcel.hasDistinctFirstSpark && roleCtx.parcel.firstHumanSub) {
    decisionRecipients.push(roleCtx.parcel.firstHumanSub);
  }

  await dispatchGovernanceNotifications(db, {
    recipientSubs: decisionRecipients,
    parcelId: row.parcel_id,
    sculptureId: row.sculpture_id || '',
    proposal: serialized,
    eventLabel: `proposal_${nextStatus}`,
    title: `Proposal ${nextStatus}: ${row.title}`,
    message: `${roleCtx.isCoCurator ? 'First-Spark Co-Curator' : 'Landholder'} ${nextStatus} proposal "${row.title}" on ${row.parcel_id}.`,
    notifyMobileFn
  });

  return {
    status: nextStatus,
    quorumMet: nextStatus === 'accepted',
    decision: cleanDecision,
    proposal: serialized
  };
}
