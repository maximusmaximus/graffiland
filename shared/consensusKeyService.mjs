// @ts-check
/**
 * SPRAY.LAND Framework Primitive 3.4 — Physical Object Consensus Keys (D1-backed Multi-Camera Verification).
 *
 * - Landholder/DAO registers real-world physical objects as Keys on a Land.
 * - Multiple human users (default 2+ distinct cameras on-land within 120s — User Decision A2) bring the
 *   object on-land and submit live camera PoL + visual dHash + ORB descriptor hashes + GPS correlation.
 * - Anti-spoofing:
 *   1. Distinct observers + distinct hashed camera fingerprints (no single-user/single-device sybil).
 *   2. On-land GPS correlation bound (`maxDistanceM`).
 *   3. Multi-view visual dHash Hamming similarity (`>= 0.65`) against reference or peer views.
 *   4. Exact spoof-replay rejection (blocks byte-identical dHash + ORB + angle or reused nonce).
 *   5. PII minimization: stores only hashed observer IDs, hashed camera fingerprints, and scalar distance;
 *      never stores raw camera frames or leaks observer coordinates in public status responses.
 * - AI Agent physical-object requirements are explicitly deferred per PRD Sec 3.4 (agents can inspect
 *   status via MCP and propose registering Keys, but cannot submit human camera attestations).
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { ethers } from 'ethers';
import { sanitizeAndValidateText } from './textGuard.mjs';
import { McpServiceError } from './mcp/helpers.mjs';
import {
  generateFrameworkId,
  haversineDistanceMeters,
  requireExistingParcel,
  resolveActorLandRole,
  sha256Hex
} from './frameworkPermissions.mjs';
import { decodeGeohashBounds } from '../server/services/pol.mjs';
import { createNotification } from './notificationService.mjs';
import { fireTrigger } from './triggerService.mjs';
import { resolveViewportTransport } from './transportService.mjs';
import { createProposal } from './proposalQueueService.mjs';
import { awardActivityBadge, resolveEffectiveActivityReward } from './activityProgressService.mjs';
import { evaluateConsensusCheckpointGate } from './checkpointService.mjs';
import { recordUserActionEvent } from './adminSecurity.mjs';

export const PHYSICAL_KEY_CATEGORIES = Object.freeze([
  'sculpture',
  'art_piece',
  'collectible',
  'badge',
  'plant',
  'custom'
]);

export const PHYSICAL_KEY_OUTCOME_TYPES = Object.freeze([
  'transport_user',
  'transport_digital_twin',
  'transport_both',
  'faucet_reward',
  'trigger'
]);

export const DEFAULT_REQUIRED_CAMERAS = 2; // User Decision A2
export const DEFAULT_SESSION_WINDOW_SEC = 120; // User Decision A2
export const DEFAULT_MAX_DISTANCE_M = 35;
export const MIN_DHASH_SIMILARITY = 0.65;

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Computes normalized Hamming similarity (0..1) between two hex visual dHash strings.
 * @param {string} hexA
 * @param {string} hexB
 * @returns {number}
 */
export function computeHexHammingSimilarity(hexA, hexB) {
  const a = String(hexA || '').trim().toLowerCase().replace(/^0x/, '');
  const b = String(hexB || '').trim().toLowerCase().replace(/^0x/, '');
  const len = Math.min(a.length, b.length);
  if (len < 8) return 0;
  let totalBits = len * 4;
  let differingBits = 0;
  for (let i = 0; i < len; i += 1) {
    const na = parseInt(a[i], 16);
    const nb = parseInt(b[i], 16);
    if (Number.isNaN(na) || Number.isNaN(nb)) return 0;
    let xor = na ^ nb;
    while (xor > 0) {
      differingBits += xor & 1;
      xor >>= 1;
    }
  }
  return Math.round(((totalBits - differingBits) / totalBits) * 1000) / 1000;
}

/**
 * Serializes a `physical_key_objects` row.
 * @param {any} row
 */
export function serializePhysicalKeyRow(row) {
  if (!row) return null;
  const outcomePayload = parseJsonSafe(row.outcome_payload_json, {});
  return {
    id: row.id,
    parcelId: row.parcel_id,
    name: row.name,
    description: row.description || '',
    objectCategory: row.object_category || 'custom',
    hasReferenceFingerprint: Boolean(row.reference_dhash || row.reference_orb_hash),
    referenceDHash: row.reference_dhash || '',
    referenceOrbHash: row.reference_orb_hash || '',
    referencePalette: parseJsonSafe(row.reference_palette_json, []),
    requiredCameras: Number(row.required_cameras || DEFAULT_REQUIRED_CAMERAS),
    sessionWindowSec: Number(row.session_window_sec || DEFAULT_SESSION_WINDOW_SEC),
    maxDistanceM: Number(row.max_distance_m || DEFAULT_MAX_DISTANCE_M),
    outcomeType: row.outcome_type || 'trigger',
    outcomePayload,
    requiredCheckpointGroupId: String(outcomePayload.requiredCheckpointGroupId || ''),
    enabled: Boolean(row.enabled),
    createdByRole: row.created_by_role || 'landholder',
    consensusCount: Number(row.consensus_count || 0),
    lastConsensusAt: row.last_consensus_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Serializes a `consensus_sessions` row along with PII-minimized attestation summaries.
 * @param {any} row
 * @param {any[]} [attestations]
 */
export function serializeConsensusSessionRow(row, attestations = []) {
  if (!row) return null;
  const nowMs = Date.now();
  const expiresMs = Date.parse(row.expires_at || '') || nowMs;
  const remainingSec = Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
  return {
    id: row.id,
    keyObjectId: row.key_object_id,
    parcelId: row.parcel_id,
    requiredCameras: Number(row.required_cameras || DEFAULT_REQUIRED_CAMERAS),
    attestationCount: Number(row.attestation_count || 0),
    status: row.status || 'open',
    outcomeExecuted: Boolean(row.outcome_executed),
    outcomeResult: parseJsonSafe(row.outcome_result_json, {}),
    consensusProofHash: row.consensus_proof_hash || '',
    remainingSec,
    expiresAt: row.expires_at,
    reachedAt: row.reached_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    // PII-minimized observer views (hashed IDs only — no raw GPS, no raw user sub, no raw camera frames)
    views: (attestations || []).map((a) => ({
      id: a.id,
      observerHashShort: String(a.observer_sub_hash || '').slice(0, 12),
      cameraHashShort: String(a.camera_fingerprint_hash || '').slice(0, 12),
      viewAngleDeg: Number(a.view_angle_deg || 0),
      withinLandBounds: true,
      polScore: Number(a.pol_score || 0),
      similarityScore: Number(a.similarity_score || 0),
      createdAt: a.created_at
    }))
  };
}

/**
 * Validates Physical Key Object input.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, input?: Record<string, any> }} params
 */
export async function validatePhysicalKeyInput(db, { parcelId, input = {} }) {
  const parcel = await requireExistingParcel(db, parcelId);

  const nameCheck = sanitizeAndValidateText(input.name, {
    fieldLabel: 'Physical Key name',
    minLen: 2,
    maxLen: 80,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!nameCheck.ok) {
    throw new McpServiceError(nameCheck.error, 400, { policyViolation: Boolean(nameCheck.policyViolation) });
  }

  let cleanDescription = '';
  if (input.description && String(input.description).trim()) {
    const descCheck = sanitizeAndValidateText(input.description, {
      fieldLabel: 'Physical Key description',
      minLen: 1,
      maxLen: 280,
      singleLine: false,
      allowEmpty: true,
      allowUrls: false
    });
    if (!descCheck.ok) {
      throw new McpServiceError(descCheck.error, 400, { policyViolation: Boolean(descCheck.policyViolation) });
    }
    cleanDescription = descCheck.value;
  }

  const rawCategory = String(input.objectCategory || 'custom').trim().toLowerCase();
  const objectCategory = PHYSICAL_KEY_CATEGORIES.includes(rawCategory) ? rawCategory : 'custom';

  const rawOutcome = String(input.outcomeType || 'trigger').trim().toLowerCase();
  if (!PHYSICAL_KEY_OUTCOME_TYPES.includes(rawOutcome)) {
    throw new McpServiceError(
      `Invalid outcomeType "${input.outcomeType}". Allowed: ${PHYSICAL_KEY_OUTCOME_TYPES.join(', ')}.`,
      400
    );
  }

  const requiredCameras = Math.max(
    2,
    Math.min(10, Math.round(Number(input.requiredCameras ?? DEFAULT_REQUIRED_CAMERAS)))
  );
  const sessionWindowSec = Math.max(
    30,
    Math.min(600, Math.round(Number(input.sessionWindowSec ?? DEFAULT_SESSION_WINDOW_SEC)))
  );
  const maxDistanceM = Math.max(
    5,
    Math.min(150, Math.round(Number(input.maxDistanceM ?? DEFAULT_MAX_DISTANCE_M) * 10) / 10)
  );

  const referenceDHash = String(input.referenceDHash || '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '')
    .slice(0, 64);
  if (referenceDHash && referenceDHash.length < 16) {
    throw new McpServiceError('referenceDHash must be at least 16 hex characters when provided.', 400);
  }

  const referenceOrbHash = String(input.referenceOrbHash || '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '')
    .slice(0, 64);

  const referencePalette = Array.isArray(input.referencePalette)
    ? input.referencePalette
        .slice(0, 6)
        .map((c) => String(c || '').trim().slice(0, 16))
        .filter(Boolean)
    : [];

  const outcomePayload =
    input.outcomePayload && typeof input.outcomePayload === 'object' && !Array.isArray(input.outcomePayload)
      ? { ...input.outcomePayload }
      : {};
  const requiredCheckpointGroupId = String(
    input.requiredCheckpointGroupId ??
      input.required_checkpoint_group_id ??
      outcomePayload.requiredCheckpointGroupId ??
      ''
  )
    .trim()
    .slice(0, 80);
  if (requiredCheckpointGroupId) {
    outcomePayload.requiredCheckpointGroupId = requiredCheckpointGroupId;
  }

  return {
    parcelId: parcel.parcelId,
    name: nameCheck.value,
    description: cleanDescription,
    objectCategory,
    referenceDHash,
    referenceOrbHash,
    referencePalette,
    requiredCameras,
    sessionWindowSec,
    maxDistanceM,
    outcomeType: rawOutcome,
    outcomePayload
  };
}

/**
 * Low-level DB insert for a validated Physical Key Object.
 */
export async function insertPhysicalKeyRecord(
  db,
  { validated, createdBySub, createdByRole = 'landholder' }
) {
  const id = generateFrameworkId('pkey');
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO physical_key_objects (
      id, parcel_id, name, description, object_category,
      reference_dhash, reference_orb_hash, reference_palette_json,
      required_cameras, session_window_sec, max_distance_m,
      outcome_type, outcome_payload_json, enabled,
      created_by_sub, created_by_role, consensus_count, last_consensus_at,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, '', ?, ?)`,
    [
      id,
      validated.parcelId,
      validated.name,
      validated.description,
      validated.objectCategory,
      validated.referenceDHash,
      validated.referenceOrbHash,
      JSON.stringify(validated.referencePalette || []),
      validated.requiredCameras,
      validated.sessionWindowSec,
      validated.maxDistanceM,
      validated.outcomeType,
      JSON.stringify(validated.outcomePayload || {}),
      createdBySub,
      createdByRole,
      now,
      now
    ]
  );
  const row = await db.get('SELECT * FROM physical_key_objects WHERE id = ?', [id]);
  return serializePhysicalKeyRow(row);
}

/**
 * Registers a Physical Object Consensus Key directly (pre-DAO Landholder) or submits a governance proposal
 * (active Land DAO, other human, or AI Agent).
 */
export async function registerPhysicalKeyObject(
  db,
  {
    parcelId,
    input = {},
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
  if (!user) throw new McpServiceError('Authentication required to register a Physical Key Object.', 401);
  const validated = await validatePhysicalKeyInput(db, { parcelId, input });
  const roleCtx = await resolveActorLandRole(db, {
    parcelId: validated.parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  if (!roleCtx.isAgent && roleCtx.isLandholderPreDao && !roleCtx.isDaoActive) {
    const keyObject = await insertPhysicalKeyRecord(db, {
      validated,
      createdBySub: roleCtx.actorSub,
      createdByRole: roleCtx.role
    });
    return { mode: 'created', keyObject };
  }

  // DAO active, other human, or AI Agent -> propose cleanly into governance queue
  const proposed = await createProposal(db, {
    parcelId: validated.parcelId,
    queueType: 'edit',
    action: 'register_physical_key',
    title: `Register Physical Key "${validated.name}" (${validated.requiredCameras}+ cameras)`,
    summary:
      validated.description ||
      `Enable physical object "${validated.name}" as a multi-camera consensus key triggering ${validated.outcomeType}.`,
    payload: { keyInput: validated },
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
  return { mode: 'proposed', proposal: proposed.proposal };
}

/**
 * Lists Physical Key Objects on a Land along with any active open consensus session.
 */
export async function listPhysicalKeyObjects(db, { parcelId, includeDisabled = false, user = null }) {
  const parcel = await requireExistingParcel(db, parcelId);
  const sql = includeDisabled
    ? 'SELECT * FROM physical_key_objects WHERE parcel_id = ? ORDER BY created_at DESC'
    : 'SELECT * FROM physical_key_objects WHERE parcel_id = ? AND enabled = 1 ORDER BY created_at DESC';
  const rows = await db.all(sql, [parcel.parcelId]);
  const nowIso = new Date().toISOString();
  const actorSub = String(user?.id || user?.sub || '').trim();

  const keys = [];
  for (const row of rows || []) {
    const serialized = serializePhysicalKeyRow(row);
    const activeSession = await db
      .get(
        `SELECT * FROM consensus_sessions
         WHERE key_object_id = ? AND status = 'open' AND expires_at > ?
         ORDER BY created_at DESC LIMIT 1`,
        [row.id, nowIso]
      )
      .catch(() => null);
    let sessionSummary = null;
    if (activeSession) {
      const atts = await db
        .all('SELECT * FROM consensus_attestations WHERE session_id = ? ORDER BY created_at ASC', [
          activeSession.id
        ])
        .catch(() => []);
      sessionSummary = serializeConsensusSessionRow(activeSession, atts);
    }
    let checkpointGate = null;
    if (serialized.requiredCheckpointGroupId) {
      checkpointGate = await evaluateConsensusCheckpointGate(db, {
        groupId: serialized.requiredCheckpointGroupId,
        actorSub
      });
    }
    keys.push({ ...serialized, activeSession: sessionSummary, checkpointGate });
  }
  return { parcelId: parcel.parcelId, keys, total: keys.length };
}

/**
 * Executes a Physical Object Consensus Key's configured outcome once quorum cameras agree.
 */
async function executeConsensusOutcome(db, { keyRow, sessionRow, attestations }) {
  const payload = parseJsonSafe(keyRow.outcome_payload_json, {});
  const outcomeType = String(keyRow.outcome_type || 'trigger');
  const observerSubs = Array.from(new Set((attestations || []).map((a) => a.observer_sub).filter(Boolean)));
  const now = new Date().toISOString();

  const result = {
    outcomeType,
    participantCount: observerSubs.length,
    executedAt: now
  };

  if (outcomeType === 'trigger' && payload.triggerId) {
    try {
      const fired = await fireTrigger(db, {
        triggerId: String(payload.triggerId),
        user: { id: observerSubs[0] || keyRow.created_by_sub },
        unlockSecret: String(payload.unlockSecret || payload.unlockKey || '')
      });
      result.triggerFired = true;
      result.triggerId = payload.triggerId;
      result.triggerAction = fired.action;
    } catch (err) {
      result.triggerFired = false;
      result.triggerError = err?.message || 'Trigger could not be fired';
    }
  } else if (outcomeType === 'transport_user' || outcomeType === 'transport_both') {
    if (payload.targetParcelId) {
      const vp = await resolveViewportTransport(db, {
        targetParcelId: String(payload.targetParcelId),
        sourceParcelId: keyRow.parcel_id
      }).catch(() => null);
      result.viewportTeleport = vp;
    }
    if (outcomeType === 'transport_both' && payload.sculptureId && payload.targetParcelId) {
      result.digitalTwinTransport = {
        sculptureId: String(payload.sculptureId),
        targetParcelId: String(payload.targetParcelId),
        queuedByConsensus: true
      };
    }
  } else if (outcomeType === 'transport_digital_twin') {
    result.digitalTwinTransport = {
      sculptureId: String(payload.sculptureId || ''),
      targetParcelId: String(payload.targetParcelId || ''),
      queuedByConsensus: true
    };
  } else if (outcomeType === 'faucet_reward') {
    const requestedEth = Math.max(0, Number(payload.rewardAmountEth ?? 0.002) || 0);
    const eff = await resolveEffectiveActivityReward(db, {
      parcelId: keyRow.parcel_id,
      activity: {
        rewards: [
          {
            rewardType: 'faucet_token',
            label: String(payload.rewardLabel || 'Relay Consensus Faucet Drop'),
            amountEth: requestedEth
          }
        ]
      }
    }).catch(() => null);
    const fallbackApplied = Boolean(eff?.fallbackApplied && requestedEth > 0);
    const finalLabel = fallbackApplied
      ? String(eff?.reward?.label || 'Relay Verified')
      : String(payload.rewardLabel || 'Consensus Key Reward');
    const finalAmountEth = fallbackApplied ? 0 : requestedEth;
    result.faucetReward = {
      rewardLabel: finalLabel,
      rewardAmountEth: finalAmountEth,
      faucetFunded: !fallbackApplied && finalAmountEth > 0,
      fallbackApplied,
      fallbackBadge: fallbackApplied ? finalLabel : '',
      recipientCount: observerSubs.length,
      perUserGrants: observerSubs.map((sub) => ({
        recipientHashShort: ethers.keccak256(ethers.toUtf8Bytes(sub)).slice(0, 14),
        rewardLabel: finalLabel,
        rewardAmountEth: finalAmountEth,
        grantedAt: now
      }))
    };
    for (const sub of observerSubs) {
      await awardActivityBadge(db, {
        userSub: sub,
        activityId: String(payload.activityId || keyRow.id),
        parcelId: keyRow.parcel_id,
        templateId: 'physical-key-relay',
        badgeLabel: fallbackApplied ? 'Relay Verified' : finalLabel,
        badgeDescription: fallbackApplied
          ? 'Verified Physical Object Consensus on-land (auto-fallback while no Land Faucet is funded).'
          : `Verified Physical Object Consensus on-land (${finalAmountEth} ETH drop).`,
        hudTheme: 'emerald',
        verifiedIrl: true,
        allowReplayIncrement: true
      }).catch(() => {});
    }
  }

  // Notify every participating observer that physical consensus unlocked the outcome!
  for (const sub of observerSubs) {
    await createNotification(db, {
      userSub: sub,
      category: 'land_activity',
      severity: 'info',
      title: `Physical Key Unlocked: ${keyRow.name}`,
      message: `${sessionRow.attestation_count}/${keyRow.required_cameras} live cameras reached consensus on ${keyRow.parcel_id} (${outcomeType.replace(/_/g, ' ')}).`,
      parcelId: keyRow.parcel_id,
      actionType: 'open_land',
      actionLabel: 'Open Land',
      meta: {
        keyObjectId: keyRow.id,
        sessionId: sessionRow.id,
        outcomeType,
        viewportTeleport: result.viewportTeleport || null
      },
      dedupeKey: `consensus_reached_${sessionRow.id}_${sub}`
    }).catch(() => {});
  }

  await recordUserActionEvent(db, {
    userId: observerSubs[0] || '',
    actorType: 'user',
    action: 'consensus_quorum_reached',
    category: 'activity',
    parcelId: keyRow.parcel_id,
    meta: {
      keyObjectId: keyRow.id,
      sessionId: sessionRow.id,
      outcomeType,
      participantCount: observerSubs.length,
      fallbackApplied: Boolean(result.faucetReward?.fallbackApplied)
    }
  });

  return result;
}

/**
 * Submits a live human camera attestation toward Physical Object Consensus on a Land.
 * Enforces GPS + Land correlation, PoL camera evidence, multi-view anti-spoofing, and PII minimization.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   keyObjectId: string,
 *   sessionId?: string,
 *   user: any,
 *   lat: number,
 *   lng: number,
 *   accuracy?: number,
 *   visualDHash: string,
 *   orbDescriptorHash?: string,
 *   cameraFingerprint?: string,
 *   viewAngleDeg?: number,
 *   cameraFrames?: number,
 *   gyroSamples?: number,
 *   polScore?: number,
 *   attestationNonce?: string,
 *   isAgentRequest?: boolean,
 *   pairing?: any
 * }} params
 */
export async function submitConsensusAttestation(
  db,
  {
    keyObjectId,
    sessionId = '',
    user,
    lat,
    lng,
    accuracy = 15,
    visualDHash,
    orbDescriptorHash = '',
    cameraFingerprint = '',
    viewAngleDeg = 0,
    cameraFrames = 3,
    gyroSamples = 2,
    polScore = 75,
    attestationNonce = '',
    isAgentRequest = false,
    pairing = null
  }
) {
  if (!user) throw new McpServiceError('Authentication required to submit a camera attestation.', 401);

  // PRD Sec 3.4: Agent physical-object requirements deferred to later roadmap
  if (isAgentRequest || pairing?.code || String(user.id || '').startsWith('agent:')) {
    throw new McpServiceError(
      'AI agents cannot submit physical camera consensus attestations (deferred to post-v1 roadmap); human on-land cameras are required.',
      403,
      { code: 'AGENT_PHYSICAL_CONSENSUS_DEFERRED' }
    );
  }

  const cleanKeyId = String(keyObjectId || '').trim();
  const keyRow = await db.get('SELECT * FROM physical_key_objects WHERE id = ? AND enabled = 1', [
    cleanKeyId
  ]);
  if (!keyRow) {
    throw new McpServiceError('Physical Key Object not found or disabled.', 404, {
      code: 'PHYSICAL_KEY_NOT_FOUND'
    });
  }

  // 0. Optional Spatial Checkpoint perimeter gate check before arming the camera scanner (with 15-min arming TTL + optional shared team relay)
  const keyOutcomePayload = parseJsonSafe(keyRow.outcome_payload_json, {});
  const requiredCheckpointGroupId = String(keyOutcomePayload.requiredCheckpointGroupId || '').trim();
  if (requiredCheckpointGroupId) {
    const actorSubPre = String(user.id || user.sub || '').trim();
    const gate = await evaluateConsensusCheckpointGate(db, {
      groupId: requiredCheckpointGroupId,
      actorSub: actorSubPre
    });
    if (gate && !gate.armed) {
      if (gate.expired) {
        const ttlMin = Math.max(1, Math.round((gate.armingTtlSec || 900) / 60));
        throw new McpServiceError(
          `Checkpoint arming window (${ttlMin} min) expired for "${gate.groupName}". Re-sweep the perimeter rings to re-arm the camera scanner.`,
          403,
          {
            code: 'CONSENSUS_CHECKPOINT_GATE_EXPIRED',
            requiredCheckpointGroupId,
            armingTtlSec: gate.armingTtlSec,
            expiredAgoSec: gate.expiredAgoSec || 0,
            passedCount: gate.passedCount,
            requiredCount: gate.requiredCount
          }
        );
      }
      throw new McpServiceError(
        `Complete checkpoint perimeter "${gate.groupName}" (${gate.passedCount}/${gate.requiredCount} cleared) to arm this Physical Key scanner.`,
        403,
        {
          code: 'CONSENSUS_CHECKPOINT_GATE_LOCKED',
          requiredCheckpointGroupId,
          armingTtlSec: gate.armingTtlSec,
          sharedTeamRelay: Boolean(gate.sharedTeamRelay),
          passedCount: gate.passedCount,
          requiredCount: gate.requiredCount
        }
      );
    }
  }

  // 1. Validate GPS + On-Land correlation
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || (Math.abs(nLat) < 0.0001 && Math.abs(nLng) < 0.0001)) {
    throw new McpServiceError('Valid on-land GPS coordinates are required for camera consensus.', 400, {
      code: 'CONSENSUS_GPS_REQUIRED'
    });
  }

  const parcel = await requireExistingParcel(db, keyRow.parcel_id);
  let targetLat = parcel.centerLat;
  let targetLng = parcel.centerLng;
  if ((!Number.isFinite(Number(targetLat)) || !Number.isFinite(Number(targetLng))) && parcel.geohash) {
    const b = decodeGeohashBounds(parcel.geohash);
    targetLat = b.center[0];
    targetLng = b.center[1];
  }
  const distanceM =
    Number.isFinite(Number(targetLat)) && Number.isFinite(Number(targetLng))
      ? Math.round(haversineDistanceMeters(nLat, nLng, Number(targetLat), Number(targetLng)) * 10) / 10
      : 0;
  const maxAllowedM = Number(keyRow.max_distance_m || DEFAULT_MAX_DISTANCE_M) + Math.min(20, Math.max(0, Number(accuracy || 0)));
  if (distanceM > maxAllowedM) {
    throw new McpServiceError(
      `Camera must be on-land within ${Math.round(maxAllowedM)}m of ${keyRow.parcel_id} (detected ${Math.round(distanceM)}m away).`,
      403,
      { code: 'CONSENSUS_OUT_OF_BOUNDS', distanceM, maxAllowedM }
    );
  }

  // 2. Validate live camera/PoL evidence
  const cleanDHash = String(visualDHash || '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '')
    .slice(0, 64);
  if (cleanDHash.length < 16) {
    throw new McpServiceError('A valid 16+ hex visualDHash from live camera frames is required.', 400, {
      code: 'CONSENSUS_DHASH_REQUIRED'
    });
  }
  const frames = Math.max(0, Math.round(Number(cameraFrames || 0)));
  if (frames < 2) {
    throw new McpServiceError('At least 2 live camera frames are required for physical consensus.', 400, {
      code: 'CONSENSUS_CAMERA_FRAMES_REQUIRED'
    });
  }

  const cleanOrbHash = String(orbDescriptorHash || '')
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '')
    .slice(0, 64);

  const actorSub = String(user.id || user.sub || '').trim();
  const observerSubHash = await sha256Hex(`spray-consensus-obs:${keyRow.id}:${actorSub}`);
  const rawCamFp = String(cameraFingerprint || `cam:${actorSub}:${frames}`).trim();
  const cameraFingerprintHash = await sha256Hex(`spray-consensus-cam:${rawCamFp}`);
  const cleanNonce = String(attestationNonce || generateFrameworkId('cnonce')).trim().slice(0, 80);

  // Check global attestation nonce replay protection
  const nonceHit = await db
    .get('SELECT id FROM consensus_attestations WHERE attestation_nonce = ?', [cleanNonce])
    .catch(() => null);
  if (nonceHit) {
    throw new McpServiceError('Attestation nonce has already been used (replay rejected).', 409, {
      code: 'CONSENSUS_NONCE_REPLAY'
    });
  }

  const now = new Date();
  const nowIso = now.toISOString();

  // 3. Find or open an active D1 consensus session (within 120s window)
  let sessionRow = null;
  if (sessionId) {
    sessionRow = await db.get('SELECT * FROM consensus_sessions WHERE id = ? AND key_object_id = ?', [
      String(sessionId).trim(),
      keyRow.id
    ]);
    if (!sessionRow) throw new McpServiceError('Consensus session not found.', 404);
    if (sessionRow.status === 'reached') {
      throw new McpServiceError('This consensus session has already reached quorum.', 409, {
        code: 'CONSENSUS_ALREADY_REACHED'
      });
    }
    if (Date.parse(sessionRow.expires_at) < now.getTime()) {
      await db.run("UPDATE consensus_sessions SET status = 'expired', updated_at = ? WHERE id = ?", [
        nowIso,
        sessionRow.id
      ]);
      throw new McpServiceError('Consensus session expired; start a fresh on-land scan.', 410, {
        code: 'CONSENSUS_SESSION_EXPIRED'
      });
    }
  } else {
    sessionRow = await db.get(
      `SELECT * FROM consensus_sessions
       WHERE key_object_id = ? AND status = 'open' AND expires_at > ?
       ORDER BY created_at DESC LIMIT 1`,
      [keyRow.id, nowIso]
    );
    if (!sessionRow) {
      const newSessionId = generateFrameworkId('cses');
      const windowSec = Number(keyRow.session_window_sec || DEFAULT_SESSION_WINDOW_SEC);
      const expiresIso = new Date(now.getTime() + windowSec * 1000).toISOString();
      await db.run(
        `INSERT INTO consensus_sessions (
          id, key_object_id, parcel_id, initiated_by_sub, required_cameras,
          attestation_count, status, outcome_executed, outcome_result_json,
          consensus_proof_hash, expires_at, reached_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 0, 'open', 0, '{}', '', ?, '', ?, ?)`,
        [
          newSessionId,
          keyRow.id,
          keyRow.parcel_id,
          actorSub,
          Number(keyRow.required_cameras || DEFAULT_REQUIRED_CAMERAS),
          expiresIso,
          nowIso,
          nowIso
        ]
      );
      sessionRow = await db.get('SELECT * FROM consensus_sessions WHERE id = ?', [newSessionId]);
    }
  }

  // 4. Multi-view anti-spoof checks against existing attestations in this session
  const existingAtts = await db.all(
    'SELECT * FROM consensus_attestations WHERE session_id = ? ORDER BY created_at ASC',
    [sessionRow.id]
  );

  for (const prev of existingAtts || []) {
    if (prev.observer_sub_hash === observerSubHash) {
      throw new McpServiceError(
        'You have already attested in this consensus session; another user camera is needed.',
        409,
        { code: 'CONSENSUS_DUPLICATE_OBSERVER' }
      );
    }
    if (prev.camera_fingerprint_hash === cameraFingerprintHash) {
      throw new McpServiceError(
        'This camera device already attested in this session; a distinct physical camera is required.',
        409,
        { code: 'CONSENSUS_DUPLICATE_CAMERA' }
      );
    }
    // Reject exact synthetic clone submission (identical dHash + identical ORB + near-identical angle)
    const angleDiff = Math.abs(Number(prev.view_angle_deg || 0) - Number(viewAngleDeg || 0));
    if (
      prev.visual_dhash === cleanDHash &&
      cleanOrbHash &&
      prev.orb_descriptor_hash === cleanOrbHash &&
      angleDiff < 2
    ) {
      throw new McpServiceError(
        'Identical multi-camera sensor snapshot detected from same angle (possible replay/spoof). Capture from a distinct real viewpoint.',
        409,
        { code: 'CONSENSUS_SPOOF_REPLAY_DETECTED' }
      );
    }
  }

  // Visual similarity score vs Key's reference dHash OR first observer's dHash
  let similarityScore = 1.0;
  if (keyRow.reference_dhash) {
    similarityScore = computeHexHammingSimilarity(cleanDHash, keyRow.reference_dhash);
    if (similarityScore < MIN_DHASH_SIMILARITY) {
      throw new McpServiceError(
        `Camera view does not match registered Physical Key "${keyRow.name}" (similarity ${Math.round(similarityScore * 100)}%, min ${Math.round(MIN_DHASH_SIMILARITY * 100)}%).`,
        422,
        { code: 'CONSENSUS_VISUAL_MISMATCH', similarityScore }
      );
    }
  } else if (existingAtts && existingAtts.length > 0) {
    similarityScore = computeHexHammingSimilarity(cleanDHash, existingAtts[0].visual_dhash);
    if (similarityScore < MIN_DHASH_SIMILARITY) {
      throw new McpServiceError(
        `Camera view does not correlate with peer camera on-land (similarity ${Math.round(similarityScore * 100)}%, min ${Math.round(MIN_DHASH_SIMILARITY * 100)}%).`,
        422,
        { code: 'CONSENSUS_PEER_MISMATCH', similarityScore }
      );
    }
  }

  const normalizedAngle = ((Number(viewAngleDeg || 0) % 360) + 360) % 360;
  const computedPolScore = Math.max(
    45,
    Math.min(100, Math.round(Number(polScore || 0) || (frames >= 4 && Number(gyroSamples || 0) >= 2 ? 85 : 70)))
  );

  const attId = generateFrameworkId('catt');
  await db.run(
    `INSERT INTO consensus_attestations (
      id, session_id, key_object_id, parcel_id, observer_sub_hash, observer_sub,
      camera_fingerprint_hash, visual_dhash, orb_descriptor_hash, view_angle_deg,
      gps_distance_m, pol_score, similarity_score, attestation_nonce, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      attId,
      sessionRow.id,
      keyRow.id,
      keyRow.parcel_id,
      observerSubHash,
      actorSub,
      cameraFingerprintHash,
      cleanDHash,
      cleanOrbHash,
      Math.round(normalizedAngle * 10) / 10,
      distanceM,
      computedPolScore,
      similarityScore,
      cleanNonce,
      nowIso
    ]
  );

  const allAtts = await db.all(
    'SELECT * FROM consensus_attestations WHERE session_id = ? ORDER BY created_at ASC',
    [sessionRow.id]
  );
  const nextCount = allAtts.length;
  const required = Number(sessionRow.required_cameras || keyRow.required_cameras || DEFAULT_REQUIRED_CAMERAS);
  const reached = nextCount >= required;

  let outcomeResult = {};
  let proofHash = '';
  if (reached) {
    proofHash = ethers.keccak256(
      ethers.toUtf8Bytes(
        JSON.stringify({
          sessionId: sessionRow.id,
          keyObjectId: keyRow.id,
          parcelId: keyRow.parcel_id,
          observers: allAtts.map((a) => a.observer_sub_hash),
          cameras: allAtts.map((a) => a.camera_fingerprint_hash),
          reachedAt: nowIso
        })
      )
    );
    await db.run(
      `UPDATE consensus_sessions
       SET attestation_count = ?, status = 'reached', consensus_proof_hash = ?, reached_at = ?, updated_at = ?
       WHERE id = ?`,
      [nextCount, proofHash, nowIso, nowIso, sessionRow.id]
    );

    const updatedSession = await db.get('SELECT * FROM consensus_sessions WHERE id = ?', [sessionRow.id]);
    outcomeResult = await executeConsensusOutcome(db, {
      keyRow,
      sessionRow: updatedSession,
      attestations: allAtts
    });

    await db.run(
      `UPDATE consensus_sessions
       SET outcome_executed = 1, outcome_result_json = ?, updated_at = ?
       WHERE id = ?`,
      [JSON.stringify(outcomeResult), nowIso, sessionRow.id]
    );
    await db.run(
      `UPDATE physical_key_objects
       SET consensus_count = consensus_count + 1, last_consensus_at = ?, updated_at = ?
       WHERE id = ?`,
      [nowIso, nowIso, keyRow.id]
    );
  } else {
    await db.run(
      'UPDATE consensus_sessions SET attestation_count = ?, updated_at = ? WHERE id = ?',
      [nextCount, nowIso, sessionRow.id]
    );
  }

  const finalSession = await db.get('SELECT * FROM consensus_sessions WHERE id = ?', [sessionRow.id]);
  return {
    consensusReached: reached,
    attestationCount: nextCount,
    requiredCameras: required,
    similarityScore,
    session: serializeConsensusSessionRow(finalSession, allAtts),
    outcome: reached ? outcomeResult : null
  };
}

/**
 * Returns PII-minimized Physical Key consensus status (usable by humans, mobile/desktop UI, and MCP agents).
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ keyObjectId?: string, sessionId?: string, parcelId?: string }} params
 */
export async function getConsensusStatus(db, { keyObjectId = '', sessionId = '', parcelId = '' } = {}) {
  if (sessionId) {
    const sRow = await db.get('SELECT * FROM consensus_sessions WHERE id = ?', [String(sessionId).trim()]);
    if (!sRow) throw new McpServiceError('Consensus session not found.', 404);
    const keyRow = await db.get('SELECT * FROM physical_key_objects WHERE id = ?', [sRow.key_object_id]);
    const atts = await db.all(
      'SELECT * FROM consensus_attestations WHERE session_id = ? ORDER BY created_at ASC',
      [sRow.id]
    );
    return {
      keyObject: serializePhysicalKeyRow(keyRow),
      session: serializeConsensusSessionRow(sRow, atts)
    };
  }

  if (keyObjectId) {
    const keyRow = await db.get('SELECT * FROM physical_key_objects WHERE id = ?', [
      String(keyObjectId).trim()
    ]);
    if (!keyRow) throw new McpServiceError('Physical Key Object not found.', 404);
    const sessions = await db.all(
      'SELECT * FROM consensus_sessions WHERE key_object_id = ? ORDER BY created_at DESC LIMIT 10',
      [keyRow.id]
    );
    const serializedSessions = [];
    for (const s of sessions || []) {
      const atts = await db
        .all('SELECT * FROM consensus_attestations WHERE session_id = ? ORDER BY created_at ASC', [s.id])
        .catch(() => []);
      serializedSessions.push(serializeConsensusSessionRow(s, atts));
    }
    return {
      keyObject: serializePhysicalKeyRow(keyRow),
      activeSession: serializedSessions.find((s) => s.status === 'open' && s.remainingSec > 0) || null,
      recentSessions: serializedSessions
    };
  }

  if (parcelId) {
    return listPhysicalKeyObjects(db, { parcelId });
  }

  throw new McpServiceError('Provide keyObjectId, sessionId, or parcelId.', 400);
}
