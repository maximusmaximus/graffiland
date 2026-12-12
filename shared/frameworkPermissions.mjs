// @ts-check
/**
 * SPRAY.LAND Framework Role Matrix, Full-Delegation DAO Permission Resolver & Presence Verification.
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { ethers } from 'ethers';
import { decodeGeohashBounds } from '../server/services/pol.mjs';
import {
  McpServiceError,
  isUserLandOwner,
  normalizeParcelId,
  resolvePreferredOwnerWallet,
  resolveUserWalletAddresses
} from './mcp/helpers.mjs';
import { isAgentOriginatedLand } from './marketplaceService.mjs';

export const USER_ROLES = Object.freeze({
  LANDHOLDER: 'landholder',
  DAO_MEMBER: 'dao_member',
  OTHER_HUMAN: 'other_human',
  AI_AGENT: 'ai_agent'
});

export const PUBLIC_EDIT_MODES = Object.freeze(['proposal_required', 'open_direct', 'restricted']);
export const DEFAULT_PUBLIC_EDIT_MODE = 'proposal_required';

/**
 * Generates a prefixed random ID using WebCrypto (compatible with Workers & Node 20+).
 * @param {string} prefix
 */
export function generateFrameworkId(prefix) {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

/**
 * Computes lowercase hex SHA-256 of UTF-8 text via WebCrypto.
 * @param {string} text
 */
export async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text || ''));
  const buf = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Normalizes public_edit_mode with safe default ('proposal_required').
 * @param {any} raw
 */
export function normalizePublicEditMode(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (PUBLIC_EDIT_MODES.includes(clean)) return clean;
  return DEFAULT_PUBLIC_EDIT_MODE;
}

/**
 * Returns true if the caller represents an AI Agent (autonomous wallet or paired agent request).
 * @param {any} user
 * @param {{ isAgentRequest?: boolean, pairing?: any }} [opts]
 */
export function isAgentActor(user, { isAgentRequest = false, pairing = null } = {}) {
  if (isAgentRequest) return true;
  if (pairing && pairing.code) return true;
  if (!user) return false;
  if (user.actorType === 'agent' || user.is_agent === true || Number(user.is_agent) === 1) {
    return true;
  }
  return String(user.id || '').startsWith('agent:');
}

/**
 * Returns true when a human-paired AI agent (`pairing.code` set and not `'DIRECT-AGENT-WALLET'`)
 * submits to a third-party Land where its paired human is NOT the Landholder, First-Spark Co-Curator,
 * or an active DAO member. Enforces a 2-step gate: the paired human approves Step 1 first
 * (`awaiting_human_preapproval`) before remote Land stakeholders are notified or `open_direct` runs.
 *
 * @param {any} roleCtx
 * @param {any} [pairing]
 */
export function requiresPairedHumanPreApproval(roleCtx, pairing = null) {
  if (!roleCtx?.isAgent) return false;
  const pairingCode = String(pairing?.code || '').trim();
  if (!pairingCode || pairingCode === 'DIRECT-AGENT-WALLET' || pairingCode === 'PUBLIC-STATUS-READ') {
    return false;
  }
  const actorSub = String(roleCtx.actorSub || '').trim();
  if (!actorSub || actorSub.startsWith('agent:')) return false;
  if (
    roleCtx.pairedHumanIsLandStakeholder ||
    roleCtx.isLandholderPreDao ||
    roleCtx.isCoCurator ||
    roleCtx.isDaoMember
  ) {
    return false;
  }
  return true;
}

/**
 * Checks whether a parcel exists (in land_parcels, land_steward_state, land_volumes, or sculptures).
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {string} parcelId
 */
export async function requireExistingParcel(db, parcelId) {
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanParcelId) {
    throw new McpServiceError('parcelId is required.', 400);
  }
  const parcelRow = await db
    .get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcelId])
    .catch(() => null);
  const stewardRow = await db
    .get('SELECT * FROM land_steward_state WHERE parcel_id = ?', [cleanParcelId])
    .catch(() => null);
  const volumeRow = await db
    .get('SELECT * FROM land_volumes WHERE parcel_id = ?', [cleanParcelId])
    .catch(() => null);
  const scRow = await db
    .get(
      'SELECT parcel_id, geohash, lat, lng, creator_sub, recipient_address FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC LIMIT 1',
      [cleanParcelId]
    )
    .catch(() => null);

  if (!parcelRow && !stewardRow && !volumeRow && !scRow) {
    throw new McpServiceError(`Land ${cleanParcelId} was not found.`, 404);
  }

  const geohash =
    parcelRow?.geohash || scRow?.geohash || cleanParcelId.replace(/^GLAND-/, '').toLowerCase();
  const centerLat = Number(
    volumeRow?.center_lat ?? parcelRow?.center_lat ?? scRow?.lat ?? NaN
  );
  const centerLng = Number(
    volumeRow?.center_lng ?? parcelRow?.center_lng ?? scRow?.lng ?? NaN
  );

  // Resolve canonical pre-DAO owner sub & address
  const deedRow = await db
    .get('SELECT owner_sub, owner_address, original_steward_address FROM land_deed_nfts WHERE parcel_id = ?', [
      cleanParcelId
    ])
    .catch(() => null);
  const ownerSub = String(
    deedRow?.owner_sub ||
      stewardRow?.steward_sub ||
      parcelRow?.first_claimant_sub ||
      scRow?.creator_sub ||
      ''
  ).trim();
  const ownerAddress = String(
    deedRow?.owner_address ||
      stewardRow?.steward_address ||
      parcelRow?.first_claimant_address ||
      scRow?.recipient_address ||
      ''
  ).trim();
  const originalStewardAddress = String(
    deedRow?.original_steward_address || stewardRow?.steward_address || ownerAddress || ''
  ).trim();
  const agentOriginated = await isAgentOriginatedLand(db, stewardRow, deedRow);
  const firstHumanSub = String(stewardRow?.first_human_sub || '').trim();
  const firstHumanAddress = String(stewardRow?.first_human_address || '').trim();
  const hasDistinctFirstSpark = Boolean(
    agentOriginated &&
      firstHumanSub &&
      !firstHumanSub.startsWith('agent:') &&
      firstHumanAddress &&
      originalStewardAddress &&
      originalStewardAddress.toLowerCase() !== firstHumanAddress.toLowerCase() &&
      ownerAddress &&
      ownerAddress.toLowerCase() !== firstHumanAddress.toLowerCase()
  );

  return {
    parcelId: cleanParcelId,
    geohash,
    centerLat: Number.isFinite(centerLat) ? centerLat : null,
    centerLng: Number.isFinite(centerLng) ? centerLng : null,
    widthMeters: Number(volumeRow?.width_meters || 14),
    depthMeters: Number(volumeRow?.depth_meters || 14),
    ownerSub,
    ownerAddress,
    originalStewardAddress,
    firstHumanSub,
    firstHumanAddress,
    hasDistinctFirstSpark,
    stewardRow,
    parcelRow,
    volumeRow
  };
}

/**
 * Reads active Land DAO record + active member list if activated.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {string} parcelId
 */
export async function getActiveLandDaoRecord(db, parcelId) {
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanParcelId) return null;
  const daoRow = await db
    .get("SELECT * FROM land_daos WHERE parcel_id = ? AND status = 'active'", [cleanParcelId])
    .catch(() => null);
  if (!daoRow) return null;
  const members = await db
    .all(
      "SELECT * FROM land_dao_members WHERE parcel_id = ? AND status = 'active' ORDER BY seat_index ASC",
      [cleanParcelId]
    )
    .catch(() => []);
  return {
    parcelId: daoRow.parcel_id,
    status: daoRow.status,
    preset: daoRow.preset,
    quorumThreshold: Number(daoRow.quorum_threshold),
    memberCap: Number(daoRow.member_cap),
    activatedBySub: daoRow.activated_by_sub,
    originalLandholderSub: daoRow.original_landholder_sub,
    originalLandholderDelegated: Boolean(daoRow.original_landholder_delegated),
    requirePresenceChat: Boolean(daoRow.require_presence_chat),
    requirePresenceProposals: Boolean(daoRow.require_presence_proposals),
    requirePresenceMajorDecisions: Boolean(daoRow.require_presence_major_decisions),
    requirePolMajorDecisions: Boolean(daoRow.require_pol_major_decisions),
    treasuryContractAddress: daoRow.treasury_contract_address || '',
    treasuryChainId: Number(daoRow.treasury_chain_id || 46630),
    treasurySpendNonce: Number(daoRow.treasury_spend_nonce || 0),
    activatedAt: daoRow.activated_at,
    updatedAt: daoRow.updated_at,
    members: (members || []).map((m) => ({
      id: m.id,
      userSub: m.user_sub,
      walletAddress: m.wallet_address || '',
      displayName: m.display_name || '',
      seatIndex: Number(m.seat_index),
      source: m.source || 'chat_member',
      joinedAt: m.joined_at
    }))
  };
}

/**
 * Resolves the caller's exact role in the 4-Role PRD Matrix for a given Land:
 * - 'ai_agent': Autonomous or paired agent (proposes freely; NEVER executes without approval)
 * - 'dao_member': Member of an active Land DAO (including original landholder post-delegation)
 * - 'landholder': Pre-DAO Landholder with full direct control
 * - 'other_human': Non-owner human user (proposes edits/primitives per Land settings)
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   parcelId: string,
 *   user?: any,
 *   signerAddress?: string,
 *   isAgentRequest?: boolean,
 *   pairing?: any
 * }} params
 */
export async function resolveActorLandRole(
  db,
  { parcelId, user = null, signerAddress = '', isAgentRequest = false, pairing = null }
) {
  const parcel = await requireExistingParcel(db, parcelId);
  const dao = await getActiveLandDaoRecord(db, parcel.parcelId);
  const settingsRow = await db
    .get('SELECT * FROM land_settings WHERE parcel_id = ?', [parcel.parcelId])
    .catch(() => null);

  const publicEditMode = normalizePublicEditMode(settingsRow?.public_edit_mode);
  const allowPublicTriggers = settingsRow
    ? Number(settingsRow.allow_public_triggers ?? 1) !== 0
    : true;
  const allowPublicLinks = settingsRow ? Number(settingsRow.allow_public_links ?? 1) !== 0 : true;
  const frozen = settingsRow ? Boolean(settingsRow.freeze_placements) : false;

  const isAgent = isAgentActor(user, { isAgentRequest, pairing });
  const userId = String(user?.id || '').trim();
  const walletSet = new Set(resolveUserWalletAddresses(user));
  if (signerAddress && ethers.isAddress(signerAddress)) {
    walletSet.add(ethers.getAddress(signerAddress).toLowerCase());
  }

  const rawDaoMemberSeat = dao
    ? dao.members.find(
        (m) =>
          (userId && m.userSub === userId) ||
          (m.walletAddress && walletSet.has(String(m.walletAddress).toLowerCase()))
      ) || null
    : null;
  const isDaoMember = !isAgent && Boolean(rawDaoMemberSeat);
  const daoMemberSeat = !isAgent ? rawDaoMemberSeat : null;

  const rawOwnsParcel = Boolean(
    user &&
      (await isUserLandOwner(db, {
        parcelId: parcel.parcelId,
        user,
        signerAddress
      }))
  );
  const ownsParcel = !isAgent && rawOwnsParcel;

  const rawFirstSpark = Boolean(
    parcel.hasDistinctFirstSpark &&
      ((userId && parcel.firstHumanSub && userId === parcel.firstHumanSub) ||
        (parcel.firstHumanAddress && walletSet.has(parcel.firstHumanAddress.toLowerCase())))
  );
  const isFirstSparkAwakener = !isAgent && rawFirstSpark;
  const isCoCurator = Boolean(isFirstSparkAwakener && !dao && !ownsParcel);
  const pairedHumanIsLandStakeholder = Boolean(
    userId &&
      !userId.startsWith('agent:') &&
      (dao ? Boolean(rawDaoMemberSeat) : rawOwnsParcel || rawFirstSpark)
  );

  /** @type {'landholder' | 'dao_member' | 'other_human' | 'ai_agent'} */
  let role = USER_ROLES.OTHER_HUMAN;
  if (isAgent) {
    role = USER_ROLES.AI_AGENT;
  } else if (dao) {
    // Full delegation: once DAO is active, original landholder is demoted to an ordinary dao_member
    role = isDaoMember ? USER_ROLES.DAO_MEMBER : USER_ROLES.OTHER_HUMAN;
  } else if (ownsParcel) {
    role = USER_ROLES.LANDHOLDER;
  }

  // Only a pre-DAO human Landholder can execute governed land mutations directly without a proposal queue
  const canExecuteDirectly = role === USER_ROLES.LANDHOLDER && !dao;
  // Pre-DAO proposal reviewers: Landholder OR First-Spark Co-Curator; post-DAO: active DAO members
  const canReviewProposals = Boolean(dao ? isDaoMember : role === USER_ROLES.LANDHOLDER || isCoCurator);

  return {
    parcel,
    dao,
    isDaoActive: Boolean(dao),
    role,
    isAgent,
    isLandholderPreDao: role === USER_ROLES.LANDHOLDER,
    isFirstSparkAwakener,
    isCoCurator,
    canReviewProposals,
    isDaoMember,
    daoMemberSeat,
    pairedHumanIsLandStakeholder,
    ownsParcelDeed: ownsParcel,
    canExecuteDirectly,
    actorSub: userId,
    actorAddress:
      (signerAddress && ethers.isAddress(signerAddress) ? ethers.getAddress(signerAddress) : '') ||
      resolvePreferredOwnerWallet(user),
    landSettings: {
      publicEditMode,
      allowPublicTriggers,
      allowPublicLinks,
      frozen,
      requireApproval: settingsRow ? Boolean(settingsRow.require_approval) : false
    }
  };
}

/**
 * Haversine distance in meters between two lat/lng points.
 */
export function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Verifies on-land GPS presence and optional camera Proof-of-Location (PoL) for DAO presence toggles.
 * Per Decision A4: GPS-within-land-bounds verifies chat/proposals; major decisions can optionally require PoL.
 *
 * @param {{
 *   parcel: { parcelId: string, geohash: string, centerLat: number | null, centerLng: number | null, widthMeters?: number, depthMeters?: number },
 *   lat?: number | null,
 *   lng?: number | null,
 *   accuracy?: number | null,
 *   polProof?: any,
 *   requirePresence?: boolean,
 *   requirePol?: boolean,
 *   actionLabel?: string
 * }} params
 */
export function verifyLandPresence({
  parcel,
  lat = null,
  lng = null,
  accuracy = null,
  polProof = null,
  requirePresence = false,
  requirePol = false,
  actionLabel = 'this action'
}) {
  let presenceVerified = false;
  let polVerified = false;
  let distanceMeters = null;

  const hasCoords =
    lat !== null &&
    lat !== undefined &&
    lng !== null &&
    lng !== undefined &&
    Number.isFinite(Number(lat)) &&
    Number.isFinite(Number(lng));

  if (hasCoords) {
    const nLat = Number(lat);
    const nLng = Number(lng);
    let targetLat = parcel.centerLat;
    let targetLng = parcel.centerLng;
    if ((targetLat === null || targetLng === null) && parcel.geohash) {
      try {
        const bounds = decodeGeohashBounds(parcel.geohash);
        targetLat = Array.isArray(bounds?.center) ? bounds.center[0] : null;
        targetLng = Array.isArray(bounds?.center) ? bounds.center[1] : null;
      } catch {
        // fallback below
      }
    }
    if (Number.isFinite(Number(targetLat)) && Number.isFinite(Number(targetLng))) {
      distanceMeters = haversineDistanceMeters(nLat, nLng, Number(targetLat), Number(targetLng));
      const halfDiag =
        0.5 * Math.hypot(Number(parcel.widthMeters || 14), Number(parcel.depthMeters || 14));
      const gpsBuffer = Math.min(35, Math.max(15, Number(accuracy || 0)));
      const maxAllowedDist = halfDiag + gpsBuffer;
      presenceVerified = distanceMeters <= maxAllowedDist;
    }
  }

  if (polProof && typeof polProof === 'object') {
    const score = Number(polProof.polScore ?? polProof.score ?? 0);
    const inliers = Number(polProof.inlierCount ?? polProof.orbInliers ?? 0);
    const hasHash = Boolean(
      String(polProof.proofHash || polProof.descriptorDigest || '').trim().length >= 8
    );
    polVerified = (score >= 60 && hasHash) || (inliers >= 6 && hasHash);
  }

  if (requirePresence && !presenceVerified) {
    throw new McpServiceError(
      `On-land GPS presence is required for ${actionLabel} on ${parcel.parcelId}. Move onto the Land and include your GPS coordinates.`,
      403,
      {
        code: 'LAND_PRESENCE_REQUIRED',
        parcelId: parcel.parcelId,
        distanceMeters
      }
    );
  }

  if (requirePol && !polVerified) {
    throw new McpServiceError(
      `Camera Proof-of-Location (PoL) is required for ${actionLabel} on ${parcel.parcelId}.`,
      403,
      {
        code: 'LAND_POL_REQUIRED',
        parcelId: parcel.parcelId
      }
    );
  }

  return { presenceVerified, polVerified, distanceMeters };
}
