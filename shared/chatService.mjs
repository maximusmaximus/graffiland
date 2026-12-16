import {
  CHAT_CLUE_PROMPT_MAX,
  CHAT_MSG_MAX_CIPHERTEXT_LEN,
  ChatHttpError,
  DEFAULT_LAND_CHAT_ACCESS_MODE,
  looksMobileRequest,
  normalizeLandChatAccessMode,
  normalizeLandChatAllowAgents,
  normalizeLandChatName,
  verifyCameraSightProof
} from './chatPolicy.mjs';
import { recordInPersonHumanInteraction } from './landArchiveService.mjs';
import { normalizeParcelId } from './mcp/helpers.mjs';
import { notifyLandChatMessage } from './notificationService.mjs';
import { formatPinBatchMeta, getPinnedBatchMeta, isUserLandHolder } from './pinService.mjs';
import { sanitizeAndValidateText } from './textGuard.mjs';

function sanitizePublicEcJwk(raw) {
  const jwk = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!jwk || typeof jwk !== 'object' || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.x || !jwk.y) {
    throw new ChatHttpError(400, 'Invalid P-256 public JWK.');
  }
  // Explicitly drop private key parameters (`d`, `key_ops`, etc.) if ever passed
  return {
    kty: 'EC',
    crv: 'P-256',
    x: String(jwk.x),
    y: String(jwk.y)
  };
}

function sanitizeFingerprint(fp) {
  const clean = String(fp || '').trim();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(clean)) {
    throw new ChatHttpError(400, 'Invalid public key fingerprint.');
  }
  return clean;
}

function sanitizeWrappedKeyEnvelope(raw) {
  const env = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (
    !env ||
    typeof env !== 'object' ||
    env.alg !== 'ECDH-P256-HKDF-SHA256-AES256GCM' ||
    !env.iv ||
    !env.ciphertext ||
    !env.ephPubJwk
  ) {
    throw new ChatHttpError(400, 'Invalid ECDH key-wrap envelope.');
  }
  return {
    alg: 'ECDH-P256-HKDF-SHA256-AES256GCM',
    iv: String(env.iv),
    ciphertext: String(env.ciphertext),
    ephPubJwk: sanitizePublicEcJwk(env.ephPubJwk)
  };
}

function sanitizeClueInput(body) {
  if (body?.clueAnswer !== undefined || body?.answer !== undefined) {
    throw new ChatHttpError(
      400,
      'Clue answers must never leave your device; wrap the room key client-side via PBKDF2.'
    );
  }
  const rawClue = String(body?.cluePrompt || '').trim();
  let cluePrompt = '';
  if (rawClue) {
    const clueCheck = sanitizeAndValidateText(rawClue, {
      fieldLabel: 'Clue prompt',
      minLen: 1,
      maxLen: CHAT_CLUE_PROMPT_MAX,
      singleLine: true,
      allowEmpty: true,
      allowUrls: false
    });
    if (!clueCheck.ok) {
      throw new ChatHttpError(400, clueCheck.error, {
        policyViolation: Boolean(clueCheck.policyViolation)
      });
    }
    cluePrompt = clueCheck.value;
  }
  let clueWrappedJson = '';
  if (cluePrompt) {
    const raw = body?.clueWrappedJson;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.alg !== 'PBKDF2-SHA256-AES256GCM' ||
      !parsed.iv ||
      !parsed.ciphertext
    ) {
      throw new ChatHttpError(400, 'Valid client-side PBKDF2 wrapped key blob is required with cluePrompt.');
    }
    clueWrappedJson = JSON.stringify({
      alg: 'PBKDF2-SHA256-AES256GCM',
      iterations: Number(parsed.iterations) || 210000,
      iv: String(parsed.iv),
      ciphertext: String(parsed.ciphertext)
    });
  }
  return { cluePrompt, clueWrappedJson };
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function formatGrantRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    sculptureId: row.sculpture_id,
    keyEpoch: Number(row.key_epoch),
    requesterSub: row.requester_sub,
    requesterName: row.requester_name,
    requesterPubFp: row.requester_pub_fp,
    requesterEcdhPubJwk: JSON.parse(row.requester_ecdh_pub_jwk),
    requesterSignPubJwk: JSON.parse(row.requester_sign_pub_jwk),
    sightProof: JSON.parse(row.sight_proof_json || '{}'),
    sightScore: Number(row.sight_score),
    sightDistanceM: Number(row.sight_distance_m),
    status: row.status,
    grantorSub: row.grantor_sub || '',
    grantorEcdhPubJwk: row.grantor_ecdh_pub_jwk ? JSON.parse(row.grantor_ecdh_pub_jwk) : null,
    grantorSignPubJwk: row.grantor_sign_pub_jwk ? JSON.parse(row.grantor_sign_pub_jwk) : null,
    wrappedKeyJson: row.wrapped_key_json ? JSON.parse(row.wrapped_key_json) : null,
    grantSig: row.grant_sig || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function sanitizeBoardRow(board) {
  return {
    sculptureId: board.sculpture_id,
    creatorSub: board.creator_sub,
    keyEpoch: Number(board.key_epoch),
    roomKeyCommit: board.room_key_commit,
    hasClue: Boolean(board.clue_prompt && board.clue_wrapped_json),
    cluePrompt: board.clue_prompt || '',
    clueWrappedJson: board.clue_wrapped_json ? JSON.parse(board.clue_wrapped_json) : null,
    autoGrantPol: Boolean(board.auto_grant_pol),
    createdAt: board.created_at,
    updatedAt: board.updated_at
  };
}

function formatMessageRow(row) {
  return {
    id: row.id,
    sculptureId: row.sculpture_id,
    keyEpoch: Number(row.key_epoch),
    senderSub: row.sender_sub,
    senderUsername: String(row.sender_username || '').trim(),
    senderAvatar: String(row.sender_avatar || '').trim(),
    senderPubFp: row.sender_pub_fp,
    senderSignPubJwk: JSON.parse(row.sender_sign_pub_jwk),
    ivB64: row.iv_b64,
    ciphertextB64: row.ciphertext_b64,
    aadJson: row.aad_json,
    signatureB64: row.signature_b64,
    createdAt: row.created_at
  };
}

/**
 * Enforces one shared encrypted chat room per Virtual Land (`parcel_id`).
 * Resolves any sculpture ID (or parcel ID for an empty land) to the single canonical
 * board belonging to that parcel AND collects all legacy/sibling board IDs on that
 * parcel (including boards originally anchored to sculptures that were later hidden)
 * so previous Land Chat messages never disappear.
 */
async function resolveLandChatContext(db, requestedId, { allowHiddenTarget = false } = {}) {
  const cleanId = String(requestedId || '').trim();
  if (!cleanId) {
    throw new ChatHttpError(404, 'Land or sculpture not found');
  }

  let target = await db.get('SELECT * FROM sculptures WHERE id = ? AND hidden = 0', [cleanId]);

  // If the requested ID is a hidden sculpture that hosts an existing Land chat board
  // (or allowHiddenTarget is requested for background grant lookup), resolve to a live
  // visible sculpture or parcel target on the SAME Land so chat stays 100% usable.
  if (!target && !/^GLAND-/i.test(cleanId)) {
    const hiddenRow = await db
      .get('SELECT * FROM sculptures WHERE id = ?', [cleanId])
      .catch(() => null);
    if (hiddenRow?.parcel_id) {
      const hasBoard = allowHiddenTarget
        ? true
        : Boolean(
            await db
              .get('SELECT sculpture_id FROM sculpture_chat_boards WHERE sculpture_id = ? LIMIT 1', [
                cleanId
              ])
              .catch(() => null)
          );
      if (hasBoard) {
        const cleanParcel = normalizeParcelId(hiddenRow.parcel_id);
        target = await db
          .get(
            'SELECT * FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC LIMIT 1',
            [cleanParcel]
          )
          .catch(() => null);
        if (!target) {
          const [vol, lp, st, pc] = await Promise.all([
            db.get('SELECT * FROM land_volumes WHERE parcel_id = ?', [cleanParcel]).catch(() => null),
            db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcel]).catch(() => null),
            db
              .get('SELECT * FROM land_steward_state WHERE parcel_id = ?', [cleanParcel])
              .catch(() => null),
            db
              .get('SELECT * FROM parcel_curations WHERE parcel_id = ?', [cleanParcel])
              .catch(() => null)
          ]);
          if (vol || lp || st || pc) {
            target = {
              id: cleanParcel,
              parcel_id: cleanParcel,
              geohash:
                vol?.geohash ||
                lp?.geohash ||
                hiddenRow.geohash ||
                cleanParcel.replace(/^GLAND-/i, '').toLowerCase(),
              lat: Number(vol?.center_lat ?? lp?.center_lat ?? hiddenRow.lat ?? 0),
              lng: Number(vol?.center_lng ?? lp?.center_lng ?? hiddenRow.lng ?? 0),
              altitude: hiddenRow.altitude ?? null,
              creator_sub:
                st?.steward_sub ||
                pc?.owner_sub ||
                lp?.first_claimant_sub ||
                hiddenRow.creator_sub ||
                '',
              title: pc?.custom_name || hiddenRow.title || cleanParcel,
              isParcelOnly: true,
              hidden: 0
            };
          } else if (allowHiddenTarget) {
            target = hiddenRow;
          }
        }
      }
    }
  }

  if (!target && /^GLAND-/i.test(cleanId)) {
    const cleanParcel = normalizeParcelId(cleanId);
    target = await db
      .get(
        'SELECT * FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC LIMIT 1',
        [cleanParcel]
      )
      .catch(() => null);

    if (!target) {
      const [vol, lp, st, pc] = await Promise.all([
        db.get('SELECT * FROM land_volumes WHERE parcel_id = ?', [cleanParcel]).catch(() => null),
        db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcel]).catch(() => null),
        db
          .get('SELECT * FROM land_steward_state WHERE parcel_id = ?', [cleanParcel])
          .catch(() => null),
        db
          .get('SELECT * FROM parcel_curations WHERE parcel_id = ?', [cleanParcel])
          .catch(() => null)
      ]);
      if (vol || lp || st || pc) {
        target = {
          id: cleanParcel,
          parcel_id: cleanParcel,
          geohash: vol?.geohash || lp?.geohash || cleanParcel.replace(/^GLAND-/i, '').toLowerCase(),
          lat: Number(vol?.center_lat ?? lp?.center_lat ?? 0),
          lng: Number(vol?.center_lng ?? lp?.center_lng ?? 0),
          creator_sub: st?.steward_sub || pc?.owner_sub || lp?.first_claimant_sub || '',
          title: pc?.custom_name || cleanParcel,
          isParcelOnly: true
        };
      }
    }
  }

  if (!target) {
    throw new ChatHttpError(404, 'Sculpture not found');
  }

  const parcelId = String(target.parcel_id || '').trim();
  if (!parcelId) {
    throw new ChatHttpError(
      400,
      'Chat is only available on Virtual Lands, not on individual objects.'
    );
  }

  let boardRows = await db
    .all(
      `SELECT b.*,
              (SELECT COUNT(*) FROM sculpture_chat_messages m WHERE m.sculpture_id = b.sculpture_id) AS msg_count,
              COALESCE((SELECT MAX(m.created_at) FROM sculpture_chat_messages m WHERE m.sculpture_id = b.sculpture_id), '') AS last_msg_at,
              CASE
                WHEN b.sculpture_id = ? THEN 0
                WHEN s.id IS NOT NULL AND s.hidden = 0 THEN 1
                ELSE 2
              END AS visibility_rank
       FROM sculpture_chat_boards b
       LEFT JOIN sculptures s ON s.id = b.sculpture_id
       WHERE b.sculpture_id = ?
          OR b.sculpture_id = ?
          OR s.parcel_id = ?
       ORDER BY
         CASE WHEN (SELECT COUNT(*) FROM sculpture_chat_messages m WHERE m.sculpture_id = b.sculpture_id) > 0 THEN 0 ELSE 1 END,
         COALESCE((SELECT MAX(m.created_at) FROM sculpture_chat_messages m WHERE m.sculpture_id = b.sculpture_id), '') DESC,
         visibility_rank ASC,
         CASE WHEN b.sculpture_id = ? THEN 0 ELSE 1 END,
         b.created_at ASC`,
      [parcelId, target.id, parcelId, parcelId, target.id]
    )
    .catch(() => []);

  if (!Array.isArray(boardRows) || boardRows.length === 0) {
    const fallbackBoard = await db
      .get(
        `SELECT b.*
         FROM sculpture_chat_boards b
         LEFT JOIN sculptures s ON s.id = b.sculpture_id
         WHERE b.sculpture_id = ?
            OR b.sculpture_id = ?
            OR s.parcel_id = ?
         ORDER BY
           CASE
             WHEN b.sculpture_id = ? THEN 0
             WHEN b.sculpture_id = ? THEN 1
             ELSE 2
           END,
           b.created_at ASC
         LIMIT 1`,
        [target.id, parcelId, parcelId, target.id, parcelId]
      )
      .catch(() => null);
    boardRows = fallbackBoard ? [fallbackBoard] : [];
  }

  const board = boardRows[0] || null;
  const isLandScopedRequest = /^GLAND-/i.test(cleanId);
  const boardId = board ? board.sculpture_id : isLandScopedRequest ? parcelId : target.id;
  const relatedBoardIds = Array.from(
    new Set([boardId, parcelId, ...boardRows.map((row) => row?.sculpture_id)].filter(Boolean))
  );

  return {
    target,
    parcelId,
    board,
    boardId,
    allBoards: boardRows,
    relatedBoardIds
  };
}

/**
 * Evaluates per-land chat access permissions for a user (human or paired agentic user).
 *
 * Modes (`land_settings.chat_access_mode`):
 * - `'open'` (default): Everyone on site (signed-in Google account, <= 75m on mobile AR,
 *   or via paired agent when `chat_allow_agents` is enabled).
 * - `'contributors'`: Land holder + anyone who has contributed visible art to this land,
 *   is an added Land Contributor, or is on the Land Chat Whitelist.
 * - `'whitelist'`: Land holder + only users explicitly on the Land Chat Whitelist.
 * - `'off'`: Land Chat is disabled on this land for everyone.
 *
 * Agentic flag (`land_settings.chat_allow_agents`, default `1` / `true`):
 * - When enabled (`true`), paired agentic users can chat on this land subject to the
 *   active access mode above (`open`, `contributors`, or `whitelist`).
 * - When disabled (`false`), all agentic callers are blocked while humans remain governed
 *   by `chat_access_mode`.
 */
export async function evaluateUserLandChatPermission(
  db,
  { parcelId, sculpture = null, user, viaAgent = false, isPairedAgent = false }
) {
  const cleanParcelId = normalizeParcelId(parcelId || sculpture?.parcel_id || '');
  const settingsRow = cleanParcelId
    ? await db
        .get(
          'SELECT chat_access_mode, chat_allow_agents, chat_name FROM land_settings WHERE parcel_id = ?',
          [cleanParcelId]
        )
        .catch(() =>
          db
            .get(
              'SELECT chat_access_mode, chat_allow_agents FROM land_settings WHERE parcel_id = ?',
              [cleanParcelId]
            )
            .catch(() =>
              db
                .get('SELECT chat_access_mode FROM land_settings WHERE parcel_id = ?', [
                  cleanParcelId
                ])
                .catch(() => null)
            )
        )
    : null;
  const chatAccessMode = normalizeLandChatAccessMode(
    settingsRow?.chat_access_mode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
  );
  const chatAllowAgents = normalizeLandChatAllowAgents(settingsRow?.chat_allow_agents);
  const chatName = normalizeLandChatName(settingsRow?.chat_name);
  const isAutonomousWalletAgent =
    !isPairedAgent &&
    (user?.actorType === 'agent' || String(user?.id || '').startsWith('agent:'));
  const isAgentActor = Boolean(viaAgent || isPairedAgent || user?.viaAgent || isAutonomousWalletAgent);
  const isLandHolder = user
    ? await isUserLandHolder(db, { sculpture, user }).catch(() => false)
    : false;

  if (chatAccessMode === 'off') {
    return {
      allowed: false,
      code: 'chat_disabled',
      chatAccessMode: 'off',
      chatAllowAgents,
      chatName,
      isLandHolder,
      role: isLandHolder ? 'land_holder' : 'visitor',
      reason: 'Land Chat has been turned off by the land holder on this land.'
    };
  }

  if (!user?.id) {
    return {
      allowed: false,
      code: 'signed_out',
      chatAccessMode,
      chatAllowAgents,
      chatName,
      isLandHolder: false,
      role: 'visitor',
      reason: 'Sign in with your Google account to join Land Chat.'
    };
  }

  if (isAgentActor && !chatAllowAgents) {
    return {
      allowed: false,
      code: 'chat_agents_disabled',
      chatAccessMode,
      chatAllowAgents: false,
      chatName,
      isLandHolder,
      role: isLandHolder ? 'land_holder' : 'agent',
      reason: 'Paired agentic users are disabled for Land Chat on this land by the land holder.'
    };
  }

  if (isLandHolder) {
    return {
      allowed: true,
      code: 'land_holder',
      chatAccessMode,
      chatAllowAgents,
      chatName,
      isLandHolder: true,
      role: isAgentActor ? 'paired_agent' : 'land_holder',
      reason: ''
    };
  }

  const whitelistRow = cleanParcelId
    ? await db
        .get(
          'SELECT 1 AS ok FROM land_chat_whitelist WHERE parcel_id = ? AND user_sub = ? LIMIT 1',
          [cleanParcelId, user.id]
        )
        .catch(() => null)
    : null;
  const isWhitelisted = Boolean(whitelistRow?.ok);

  if (chatAccessMode === 'whitelist') {
    if (isWhitelisted) {
      return {
        allowed: true,
        code: 'whitelisted',
        chatAccessMode: 'whitelist',
        chatAllowAgents,
        chatName,
        isLandHolder: false,
        role: isAgentActor ? 'paired_agent' : 'whitelisted',
        reason: ''
      };
    }
    return {
      allowed: false,
      code: 'chat_whitelist_only',
      chatAccessMode: 'whitelist',
      chatAllowAgents,
      chatName,
      isLandHolder: false,
      role: 'visitor',
      reason:
        'Land Chat on this land is whitelist-only — ask the land holder to add you to the chat whitelist.'
    };
  }

  if (chatAccessMode === 'open') {
    if (isAutonomousWalletAgent) {
      return {
        allowed: false,
        code: 'google_login_required',
        chatAccessMode: 'open',
        chatAllowAgents,
        chatName,
        isLandHolder: false,
        role: 'agent',
        reason:
          'Land Chat on this land requires a Google-signed-in account (or a paired AI agent linked to a Google account).'
      };
    }
    return {
      allowed: true,
      code: 'open',
      chatAccessMode: 'open',
      chatAllowAgents,
      chatName,
      isLandHolder: false,
      role: isAgentActor ? 'paired_agent' : isWhitelisted ? 'whitelisted' : 'visitor',
      reason: ''
    };
  }

  // 'contributors' — any artwork contributor, added contributor, or whitelisted user
  if (isWhitelisted) {
    return {
      allowed: true,
      code: 'whitelisted',
      chatAccessMode: 'contributors',
      chatAllowAgents,
      chatName,
      isLandHolder: false,
      role: isAgentActor ? 'paired_agent' : 'whitelisted',
      reason: ''
    };
  }

  const [artContribRow, addedContribRow] = cleanParcelId
    ? await Promise.all([
        db
          .get(
            'SELECT 1 AS ok FROM sculptures WHERE parcel_id = ? AND creator_sub = ? AND hidden = 0 LIMIT 1',
            [cleanParcelId, user.id]
          )
          .catch(() => null),
        db
          .get(
            'SELECT 1 AS ok FROM land_contributors WHERE parcel_id = ? AND contributor_sub = ? LIMIT 1',
            [cleanParcelId, user.id]
          )
          .catch(() => null)
      ])
    : [null, null];

  if (artContribRow?.ok || addedContribRow?.ok || sculpture?.creator_sub === user.id) {
    return {
      allowed: true,
      code: 'contributor',
      chatAccessMode: 'contributors',
      chatAllowAgents,
      chatName,
      isLandHolder: false,
      role: isAgentActor ? 'paired_agent' : 'contributor',
      reason: ''
    };
  }

  return {
    allowed: false,
    code: 'chat_contributors_only',
    chatAccessMode: 'contributors',
    chatAllowAgents,
    chatName,
    isLandHolder: false,
    role: 'visitor',
    reason:
      'Land Chat on this land is restricted to the land holder and contributors. Add artwork to this land (or ask the land holder to whitelist you) to unlock chat.'
  };
}

async function assertUserCanAccessLandChat(
  db,
  { parcelId, sculpture, user, viaAgent = false, isPairedAgent = false }
) {
  const perm = await evaluateUserLandChatPermission(db, {
    parcelId,
    sculpture,
    user,
    viaAgent,
    isPairedAgent
  });
  if (!perm.allowed) {
    throw new ChatHttpError(403, perm.reason, {
      code: perm.code,
      chatAccessMode: perm.chatAccessMode,
      chatAllowAgents: perm.chatAllowAgents
    });
  }
  return perm;
}

function buildPairedAgentSightSummary(agentName = 'paired-agent') {
  const now = new Date().toISOString();
  return {
    ok: true,
    distanceMeters: 0,
    altDeltaMeters: 0,
    sightScore: 100,
    proofSummary: {
      selectionMethod: 'paired-mcp-agent',
      agentName: String(agentName || 'paired-agent').slice(0, 64),
      distanceMeters: 0,
      selectedAt: now
    }
  };
}

export async function initChatBoard(
  db,
  { sculptureId, user, body, userAgent = '', viaAgent = false, isPairedAgent = false }
) {
  const { target: sculpture, parcelId, board: existing, boardId } = await resolveLandChatContext(
    db,
    sculptureId
  );

  if (!isPairedAgent && !looksMobileRequest(body?.deviceProfile, userAgent)) {
    throw new ChatHttpError(403, 'Initializing an AR chat board requires a mobile device.');
  }

  const chatPerm = await assertUserCanAccessLandChat(db, {
    parcelId,
    sculpture,
    user,
    viaAgent,
    isPairedAgent
  });

  const canRotateEpoch = Boolean(
    existing &&
      body?.forceResetEpoch === true &&
      (chatPerm.isLandHolder || existing.creator_sub === user.id)
  );

  if (existing && body?.forceResetEpoch === true && !canRotateEpoch) {
    throw new ChatHttpError(403, 'Only the land holder or chat creator can reset the chat encryption epoch.');
  }

  if (existing && !canRotateEpoch) {
    return {
      initialized: true,
      boardId: existing.sculpture_id,
      board: sanitizeBoardRow(existing),
      chatAccessMode: chatPerm.chatAccessMode,
      chatAllowAgents: chatPerm.chatAllowAgents,
      chatName: chatPerm.chatName || ''
    };
  }

  // Only the sculpture/land creator can initialize right after minting, OR an in-person camera viewer (or paired agent when enabled)
  const landHolder = chatPerm.isLandHolder;
  if (!isPairedAgent && sculpture.creator_sub !== user.id && !landHolder) {
    verifyCameraSightProof({
      sightProof: body?.sightProof,
      deviceProfile: body?.deviceProfile,
      userAgent,
      sculpture
    });
  }

  const ownerEcdhPubJwk = sanitizePublicEcJwk(body?.ownerEcdhPubJwk);
  const ownerSignPubJwk = sanitizePublicEcJwk(body?.ownerSignPubJwk);
  const ownerPubFp = sanitizeFingerprint(body?.ownerPubFp);
  const selfEnvelope = sanitizeWrappedKeyEnvelope(body?.selfGrantEnvelope);
  const grantSig = String(body?.selfGrantSig || '').trim();
  const roomKeyCommit = String(body?.roomKeyCommit || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(roomKeyCommit)) {
    throw new ChatHttpError(400, 'Valid SHA-256 roomKeyCommit is required.');
  }
  if (!grantSig) {
    throw new ChatHttpError(400, 'Valid selfGrantSig ECDSA signature is required.');
  }

  const { cluePrompt, clueWrappedJson } = sanitizeClueInput(body);
  const now = new Date().toISOString();

  if (canRotateEpoch) {
    const nextEpoch = Math.max(2, Number(existing.key_epoch || 1) + 1);
    await db.run(
      `UPDATE sculpture_chat_boards
       SET key_epoch = ?, room_key_commit = ?, clue_prompt = ?, clue_wrapped_json = ?, updated_at = ?
       WHERE sculpture_id = ?`,
      [nextEpoch, roomKeyCommit.toLowerCase(), cluePrompt, clueWrappedJson, now, boardId]
    );
  } else {
    await db.run(
      `INSERT OR IGNORE INTO sculpture_chat_boards (
        sculpture_id, creator_sub, key_epoch, room_key_commit, clue_prompt, clue_wrapped_json,
        auto_grant_pol, created_at, updated_at
      ) VALUES (?, ?, 1, ?, ?, ?, 1, ?, ?)`,
      [boardId, user.id, roomKeyCommit.toLowerCase(), cluePrompt, clueWrappedJson, now, now]
    );
  }

  const board = await db.get('SELECT * FROM sculpture_chat_boards WHERE sculpture_id = ?', [boardId]);

  // Register founder/holder's self-grant row for the newly created/rotated epoch
  if (board && (board.creator_sub === user.id || canRotateEpoch)) {
    await db.run(
      `INSERT OR IGNORE INTO sculpture_chat_grants (
        id, sculpture_id, key_epoch, requester_sub, requester_name,
        requester_ecdh_pub_jwk, requester_sign_pub_jwk, requester_pub_fp,
        sight_proof_json, sight_score, sight_distance_m, status,
        grantor_sub, grantor_ecdh_pub_jwk, grantor_sign_pub_jwk, wrapped_key_json, grant_sig,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'granted', ?, ?, ?, ?, ?, ?, ?)`,
      [
        crypto.randomUUID(),
        boardId,
        Number(board.key_epoch),
        user.id,
        user.name,
        JSON.stringify(ownerEcdhPubJwk),
        JSON.stringify(ownerSignPubJwk),
        ownerPubFp,
        JSON.stringify({ selectionMethod: 'creator-init', selectedAt: now }),
        100,
        0,
        user.id,
        JSON.stringify(ownerEcdhPubJwk),
        JSON.stringify(ownerSignPubJwk),
        JSON.stringify(selfEnvelope),
        grantSig,
        now,
        now
      ]
    );
  }

  return {
    initialized: true,
    boardId,
    board: sanitizeBoardRow(board),
    chatAccessMode: chatPerm.chatAccessMode,
    chatAllowAgents: chatPerm.chatAllowAgents,
    chatName: chatPerm.chatName || ''
  };
}

export async function updateBoardClue(db, { sculptureId, user, body, userAgent = '' }) {
  const { target: sculpture, board, boardId } = await resolveLandChatContext(db, sculptureId);
  if (!board) throw new ChatHttpError(404, 'Land chat board not initialized');
  const landHolder = await isUserLandHolder(db, { sculpture, user });
  if (board.creator_sub !== user.id && !landHolder) {
    throw new ChatHttpError(403, 'Only the land holder or chat creator can configure the on-site clue.');
  }
  if (!looksMobileRequest(body?.deviceProfile, userAgent)) {
    throw new ChatHttpError(403, 'Clue configuration requires mobile studio access.');
  }

  const { cluePrompt, clueWrappedJson } = sanitizeClueInput(body);
  const now = new Date().toISOString();
  await db.run(
    'UPDATE sculpture_chat_boards SET clue_prompt = ?, clue_wrapped_json = ?, updated_at = ? WHERE sculpture_id = ?',
    [cluePrompt, clueWrappedJson, now, boardId]
  );

  const updated = await db.get('SELECT * FROM sculpture_chat_boards WHERE sculpture_id = ?', [boardId]);
  return { boardId, board: sanitizeBoardRow(updated) };
}

export async function enterChatBoard(
  db,
  {
    sculptureId,
    user,
    body,
    userAgent = '',
    viaAgent = false,
    isPairedAgent = false,
    agentName = ''
  }
) {
  const {
    target: sculpture,
    parcelId,
    board,
    boardId,
    allBoards,
    relatedBoardIds
  } = await resolveLandChatContext(db, sculptureId);
  const sight = isPairedAgent
    ? buildPairedAgentSightSummary(agentName)
    : verifyCameraSightProof({
        sightProof: body?.sightProof,
        deviceProfile: body?.deviceProfile,
        userAgent,
        sculpture
      });
  const chatPerm = await assertUserCanAccessLandChat(db, {
    parcelId,
    sculpture,
    user,
    viaAgent,
    isPairedAgent
  });

  if (!isPairedAgent && sculpture?.parcel_id) {
    await recordInPersonHumanInteraction(db, {
      parcelId: sculpture.parcel_id,
      user,
      interactionType: 'ar_chat',
      awakenDormant: true
    }).catch(() => {});
  }

  const isLandHolder = chatPerm.isLandHolder;
  const pinMetaResult = sculpture.isParcelOnly
    ? { meta: formatPinBatchMeta(null, sculpture.parcel_id) }
    : await getPinnedBatchMeta(db, { sculptureId: sculpture.id }).catch(() => ({
        meta: formatPinBatchMeta(null, sculpture.parcel_id)
      }));

  const hasKeyBackupRow = await db
    .get('SELECT 1 AS ok FROM user_chat_key_backups WHERE user_id = ? LIMIT 1', [user.id])
    .catch(() => null);
  const hasKeyBackup = Boolean(hasKeyBackupRow?.ok);

  if (!board) {
    return {
      initialized: false,
      boardId,
      relatedBoardIds: relatedBoardIds || [boardId],
      boards: [],
      parcelId,
      isLandHolder,
      chatAccessMode: chatPerm.chatAccessMode,
      chatAllowAgents: chatPerm.chatAllowAgents,
      chatName: chatPerm.chatName || '',
      viewerChatRole: chatPerm.role,
      pinMeta: pinMetaResult.meta,
      sight,
      board: null,
      myGrant: null,
      myGrants: [],
      hasKeyBackup,
      pendingRequestsCount: 0,
      totalMessageCount: 0,
      hasMoreOlder: false,
      oldestCursor: null,
      messages: []
    };
  }

  const boardIds = relatedBoardIds && relatedBoardIds.length > 0 ? relatedBoardIds : [boardId];
  const boardPlaceholders = boardIds.map(() => '?').join(', ');

  const pubFp = body?.requesterPubFp ? sanitizeFingerprint(body.requesterPubFp) : '';
  let myGrantRow = null;
  let otherDeviceHasGrant = false;
  if (pubFp) {
    myGrantRow = await db.get(
      `SELECT * FROM sculpture_chat_grants
       WHERE sculpture_id = ? AND key_epoch = ? AND requester_pub_fp = ?`,
      [boardId, Number(board.key_epoch), pubFp]
    );
    if (!myGrantRow) {
      // Never return an incompatible grant envelope wrapped for a DIFFERENT device's ECDH keypair:
      // unwrapping a different fingerprint's envelope always fails ECDSA verification!
      const otherDevRow = await db.get(
        `SELECT id FROM sculpture_chat_grants
         WHERE sculpture_id = ? AND key_epoch = ? AND requester_sub = ? AND status = 'granted'
         LIMIT 1`,
        [boardId, Number(board.key_epoch), user.id]
      );
      otherDeviceHasGrant = Boolean(otherDevRow?.id);
    }
  } else {
    myGrantRow = await db.get(
      `SELECT * FROM sculpture_chat_grants
       WHERE sculpture_id = ? AND key_epoch = ? AND requester_sub = ?
       ORDER BY CASE WHEN status = 'granted' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1`,
      [boardId, Number(board.key_epoch), user.id]
    );
  }

  // Return all granted envelopes belonging to this device across every legacy board & prior epoch
  // on the same Land so previously posted history remains decryptable across splits & rotations.
  const myGrantRows = pubFp
    ? await db
        .all(
          `SELECT * FROM sculpture_chat_grants
           WHERE sculpture_id IN (${boardPlaceholders})
             AND requester_pub_fp = ?
             AND status = 'granted'
           ORDER BY updated_at DESC`,
          [...boardIds, pubFp]
        )
        .catch(() => (myGrantRow?.status === 'granted' ? [myGrantRow] : []))
    : await db
        .all(
          `SELECT * FROM sculpture_chat_grants
           WHERE sculpture_id IN (${boardPlaceholders})
             AND requester_sub = ?
             AND status = 'granted'
           ORDER BY updated_at DESC`,
          [...boardIds, user.id]
        )
        .catch(() => (myGrantRow?.status === 'granted' ? [myGrantRow] : []));

  let pendingRequestsCount = 0;
  if (myGrantRow?.status === 'granted' || (myGrantRows && myGrantRows.length > 0)) {
    const countRow = await db
      .get(
        `SELECT COUNT(*) AS c FROM sculpture_chat_grants g
         WHERE g.sculpture_id IN (${boardPlaceholders})
           AND g.status = 'pending'
           AND EXISTS (
             SELECT 1 FROM sculpture_chat_grants m
             WHERE m.sculpture_id = g.sculpture_id
               AND m.key_epoch = g.key_epoch
               AND m.requester_sub = ?
               AND m.status = 'granted'
           )`,
        [...boardIds, user.id]
      )
      .catch(() => ({ c: 0 }));
    pendingRequestsCount = Number(countRow?.c || 0);
  }

  // Fetch up to `pageLimit` (default 200) messages across ALL boards & epochs on this Land,
  // supporting cursor pagination (`beforeCreatedAt`, `beforeId`) so busy Lands with 200+ posts
  // can seamlessly load older history while always showing the newest posts first.
  const rawLimit = Number(body?.limit);
  const pageLimit =
    Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(200, Math.floor(rawLimit)) : 200;
  const fetchLimit = pageLimit + 1;
  const beforeCreatedAt = String(body?.beforeCreatedAt || '').trim();
  const beforeId = String(body?.beforeId || '').trim();

  let cursorWhere = '';
  const cursorParams = [];
  if (beforeCreatedAt) {
    if (beforeId) {
      cursorWhere = 'AND (m.created_at < ? OR (m.created_at = ? AND m.id < ?))';
      cursorParams.push(beforeCreatedAt, beforeCreatedAt, beforeId);
    } else {
      cursorWhere = 'AND m.created_at < ?';
      cursorParams.push(beforeCreatedAt);
    }
  }

  const latestMsgRows = await db
    .all(
      `SELECT m.*,
              COALESCE(u.username, '') AS sender_username,
              COALESCE(u.avatar_image, '') AS sender_avatar
       FROM sculpture_chat_messages m
       LEFT JOIN users u ON u.id = m.sender_sub
       WHERE m.sculpture_id IN (${boardPlaceholders})
         ${cursorWhere}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ?`,
      [...boardIds, ...cursorParams, fetchLimit]
    )
    .catch(() =>
      db.all(
        `SELECT m.*,
                COALESCE(u.username, '') AS sender_username,
                COALESCE(u.avatar_image, '') AS sender_avatar
         FROM sculpture_chat_messages m
         LEFT JOIN users u ON u.id = m.sender_sub
         WHERE m.sculpture_id IN (${boardPlaceholders})
           ${cursorWhere}
         ORDER BY m.created_at DESC
         LIMIT ?`,
        [...boardIds, ...cursorParams, fetchLimit]
      )
    );

  const hasMoreOlder = (latestMsgRows || []).length > pageLimit;
  const pageRows = hasMoreOlder ? latestMsgRows.slice(0, pageLimit) : latestMsgRows || [];
  const orderedMessages = pageRows.slice().reverse().map(formatMessageRow);
  const oldestCursor =
    orderedMessages.length > 0
      ? {
          createdAt: orderedMessages[0].createdAt,
          id: orderedMessages[0].id
        }
      : null;

  const totalCountRow = await db
    .get(
      `SELECT COUNT(*) AS c FROM sculpture_chat_messages
       WHERE sculpture_id IN (${boardPlaceholders})`,
      boardIds
    )
    .catch(() => null);
  const totalMessageCount = totalCountRow
    ? Number(totalCountRow.c || 0)
    : orderedMessages.length;

  return {
    initialized: true,
    boardId,
    relatedBoardIds: boardIds,
    boards: (allBoards && allBoards.length > 0 ? allBoards : [board]).map(sanitizeBoardRow),
    parcelId,
    isLandHolder,
    chatAccessMode: chatPerm.chatAccessMode,
    chatAllowAgents: chatPerm.chatAllowAgents,
    chatName: chatPerm.chatName || '',
    viewerChatRole: chatPerm.role,
    pinMeta: pinMetaResult.meta,
    sight,
    board: sanitizeBoardRow(board),
    myGrant: formatGrantRow(myGrantRow),
    myGrants: (myGrantRows || []).map(formatGrantRow).filter(Boolean),
    hasKeyBackup,
    otherDeviceHasGrant,
    pendingRequestsCount,
    totalMessageCount,
    hasMoreOlder,
    oldestCursor,
    messages: orderedMessages
  };
}

export async function requestChatGrant(
  db,
  {
    sculptureId,
    user,
    body,
    userAgent = '',
    viaAgent = false,
    isPairedAgent = false,
    agentName = ''
  }
) {
  const { target: sculpture, parcelId, board, boardId } = await resolveLandChatContext(
    db,
    sculptureId
  );
  const sight = isPairedAgent
    ? buildPairedAgentSightSummary(agentName)
    : verifyCameraSightProof({
        sightProof: body?.sightProof,
        deviceProfile: body?.deviceProfile,
        userAgent,
        sculpture
      });
  await assertUserCanAccessLandChat(db, {
    parcelId,
    sculpture,
    user,
    viaAgent,
    isPairedAgent
  });

  if (!isPairedAgent && sculpture?.parcel_id) {
    await recordInPersonHumanInteraction(db, {
      parcelId: sculpture.parcel_id,
      user,
      interactionType: 'ar_chat',
      awakenDormant: true
    }).catch(() => {});
  }

  if (!board) throw new ChatHttpError(404, 'Land chat board is not initialized yet.');

  const ecdhPubJwk = sanitizePublicEcJwk(body?.requesterEcdhPubJwk);
  const signPubJwk = sanitizePublicEcJwk(body?.requesterSignPubJwk);
  const pubFp = sanitizeFingerprint(body?.requesterPubFp);
  const keyEpoch = Number(board.key_epoch);

  const existing = await db.get(
    `SELECT * FROM sculpture_chat_grants
     WHERE sculpture_id = ? AND key_epoch = ? AND requester_pub_fp = ?`,
    [boardId, keyEpoch, pubFp]
  );

  const now = new Date().toISOString();
  if (existing && existing.status === 'granted') {
    return { boardId, grant: formatGrantRow(existing), sight };
  }

  if (existing) {
    await db.run(
      `UPDATE sculpture_chat_grants
       SET sight_proof_json = ?, sight_score = ?, sight_distance_m = ?, updated_at = ?
       WHERE id = ?`,
      [JSON.stringify(sight.proofSummary), sight.sightScore, sight.distanceMeters, now, existing.id]
    );
    const updated = await db.get('SELECT * FROM sculpture_chat_grants WHERE id = ?', [existing.id]);
    return { boardId, grant: formatGrantRow(updated), sight };
  }

  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO sculpture_chat_grants (
      id, sculpture_id, key_epoch, requester_sub, requester_name,
      requester_ecdh_pub_jwk, requester_sign_pub_jwk, requester_pub_fp,
      sight_proof_json, sight_score, sight_distance_m, status,
      grantor_sub, grantor_ecdh_pub_jwk, grantor_sign_pub_jwk, wrapped_key_json, grant_sig,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', '', '', '', '', ?, ?)`,
    [
      id,
      boardId,
      keyEpoch,
      user.id,
      user.name,
      JSON.stringify(ecdhPubJwk),
      JSON.stringify(signPubJwk),
      pubFp,
      JSON.stringify(sight.proofSummary),
      sight.sightScore,
      sight.distanceMeters,
      now,
      now
    ]
  );

  const created = await db.get('SELECT * FROM sculpture_chat_grants WHERE id = ?', [id]);
  return { boardId, grant: formatGrantRow(created), sight };
}

/**
 * Called by a viewer who unlocked K_room locally using the On-Site Visual Clue.
 * Verifies cryptographic possession of K_room via double-hashed proofToken
 * (without ever revealing K_room or the clue answer) before promoting the viewer
 * to an admitted member/peer grantor.
 */
export async function claimClueUnlockedGrant(
  db,
  {
    sculptureId,
    user,
    body,
    userAgent = '',
    viaAgent = false,
    isPairedAgent = false,
    agentName = ''
  }
) {
  const { target: sculpture, parcelId, board, boardId } = await resolveLandChatContext(
    db,
    sculptureId
  );
  const sight = isPairedAgent
    ? buildPairedAgentSightSummary(agentName)
    : verifyCameraSightProof({
        sightProof: body?.sightProof,
        deviceProfile: body?.deviceProfile,
        userAgent,
        sculpture
      });
  await assertUserCanAccessLandChat(db, {
    parcelId,
    sculpture,
    user,
    viaAgent,
    isPairedAgent
  });

  if (!isPairedAgent && sculpture?.parcel_id) {
    await recordInPersonHumanInteraction(db, {
      parcelId: sculpture.parcel_id,
      user,
      interactionType: 'ar_chat',
      awakenDormant: true
    }).catch(() => {});
  }

  if (!board) throw new ChatHttpError(404, 'Chat board not initialized');

  const proofToken = String(body?.roomProofToken || '').trim();
  if (!proofToken) throw new ChatHttpError(400, 'roomProofToken is required.');

  const digest = await sha256Hex(proofToken);
  if (digest !== board.room_key_commit) {
    throw new ChatHttpError(403, 'Room possession proof does not match board commitment.');
  }

  const ecdhPubJwk = sanitizePublicEcJwk(body?.requesterEcdhPubJwk);
  const signPubJwk = sanitizePublicEcJwk(body?.requesterSignPubJwk);
  const pubFp = sanitizeFingerprint(body?.requesterPubFp);
  const selfEnvelope = sanitizeWrappedKeyEnvelope(body?.selfGrantEnvelope);
  const grantSig = String(body?.selfGrantSig || '').trim();
  if (!grantSig) throw new ChatHttpError(400, 'selfGrantSig is required.');

  const keyEpoch = Number(board.key_epoch);
  const now = new Date().toISOString();

  const existing = await db.get(
    `SELECT * FROM sculpture_chat_grants
     WHERE sculpture_id = ? AND key_epoch = ? AND requester_pub_fp = ?`,
    [boardId, keyEpoch, pubFp]
  );

  if (existing) {
    await db.run(
      `UPDATE sculpture_chat_grants
       SET status = 'granted', grantor_sub = ?, grantor_ecdh_pub_jwk = ?, grantor_sign_pub_jwk = ?,
           wrapped_key_json = ?, grant_sig = ?, sight_proof_json = ?, sight_score = ?,
           sight_distance_m = ?, updated_at = ?
       WHERE id = ?`,
      [
        user.id,
        JSON.stringify(ecdhPubJwk),
        JSON.stringify(signPubJwk),
        JSON.stringify(selfEnvelope),
        grantSig,
        JSON.stringify(sight.proofSummary),
        sight.sightScore,
        sight.distanceMeters,
        now,
        existing.id
      ]
    );
    const updated = await db.get('SELECT * FROM sculpture_chat_grants WHERE id = ?', [existing.id]);
    return { boardId, grant: formatGrantRow(updated) };
  }

  const id = crypto.randomUUID();
  await db.run(
    `INSERT INTO sculpture_chat_grants (
      id, sculpture_id, key_epoch, requester_sub, requester_name,
      requester_ecdh_pub_jwk, requester_sign_pub_jwk, requester_pub_fp,
      sight_proof_json, sight_score, sight_distance_m, status,
      grantor_sub, grantor_ecdh_pub_jwk, grantor_sign_pub_jwk, wrapped_key_json, grant_sig,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'granted', ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      boardId,
      keyEpoch,
      user.id,
      user.name,
      JSON.stringify(ecdhPubJwk),
      JSON.stringify(signPubJwk),
      pubFp,
      JSON.stringify(sight.proofSummary),
      sight.sightScore,
      sight.distanceMeters,
      user.id,
      JSON.stringify(ecdhPubJwk),
      JSON.stringify(signPubJwk),
      JSON.stringify(selfEnvelope),
      grantSig,
      now,
      now
    ]
  );

  const created = await db.get('SELECT * FROM sculpture_chat_grants WHERE id = ?', [id]);
  return { boardId, grant: formatGrantRow(created) };
}

export async function listPendingGrantsForGrantor(db, { user, sculptureId = null }) {
  let targetBoardIds = null;
  if (sculptureId) {
    const ctx = await resolveLandChatContext(db, sculptureId, { allowHiddenTarget: true }).catch(
      () => null
    );
    targetBoardIds =
      ctx?.relatedBoardIds && ctx.relatedBoardIds.length > 0
        ? ctx.relatedBoardIds
        : [ctx?.boardId || sculptureId];
  }
  const rows = targetBoardIds
    ? await db.all(
        `SELECT g.* FROM sculpture_chat_grants g
         WHERE g.sculpture_id IN (${targetBoardIds.map(() => '?').join(', ')})
           AND g.status = 'pending'
           AND EXISTS (
             SELECT 1 FROM sculpture_chat_grants m
             WHERE m.sculpture_id = g.sculpture_id
               AND m.key_epoch = g.key_epoch
               AND m.requester_sub = ?
               AND m.status = 'granted'
           )
         ORDER BY g.updated_at DESC LIMIT 30`,
        [...targetBoardIds, user.id]
      )
    : await db.all(
        `SELECT g.* FROM sculpture_chat_grants g
         WHERE g.status = 'pending'
           AND EXISTS (
             SELECT 1 FROM sculpture_chat_grants m
             WHERE m.sculpture_id = g.sculpture_id
               AND m.key_epoch = g.key_epoch
               AND m.requester_sub = ?
               AND m.status = 'granted'
           )
         ORDER BY g.updated_at DESC LIMIT 40`,
        [user.id]
      );

  const allowedGrants = [];
  for (const row of rows || []) {
    const ctx = await resolveLandChatContext(db, row.sculpture_id, {
      allowHiddenTarget: true
    }).catch(() => null);
    if (!ctx) continue;
    const perm = await evaluateUserLandChatPermission(db, {
      parcelId: ctx.parcelId,
      sculpture: ctx.target,
      user: { id: row.requester_sub }
    });
    if (perm.allowed) {
      allowedGrants.push(formatGrantRow(row));
    }
  }
  return { grants: allowedGrants };
}

export async function submitPeerGrant(db, { sculptureId, user, body }) {
  const {
    target: sculpture,
    parcelId,
    board,
    boardId,
    relatedBoardIds
  } = await resolveLandChatContext(db, sculptureId, { allowHiddenTarget: true });
  if (!board) throw new ChatHttpError(404, 'Land chat board not found.');

  const boardIds = relatedBoardIds && relatedBoardIds.length > 0 ? relatedBoardIds : [boardId];
  const boardPlaceholders = boardIds.map(() => '?').join(', ');

  const targetGrantId = String(body?.targetGrantId || '').trim();
  const target = await db.get(
    `SELECT * FROM sculpture_chat_grants
     WHERE id = ? AND sculpture_id IN (${boardPlaceholders})`,
    [targetGrantId, ...boardIds]
  );
  if (!target) throw new ChatHttpError(404, 'Target key request not found.');

  const targetBoardId = target.sculpture_id;
  const targetKeyEpoch = Number(target.key_epoch);
  const callerMember = await db.get(
    `SELECT * FROM sculpture_chat_grants
     WHERE sculpture_id = ? AND key_epoch = ? AND requester_sub = ? AND status = 'granted'
     LIMIT 1`,
    [targetBoardId, targetKeyEpoch, user.id]
  );
  if (!callerMember) {
    throw new ChatHttpError(403, 'Only admitted keyholders can wrap the room key for new viewers.');
  }

  // Verify the recipient is permitted under the parcel's current Land Chat access policy
  await assertUserCanAccessLandChat(db, {
    parcelId,
    sculpture,
    user: { id: target.requester_sub }
  });

  const wrappedKeyJson = sanitizeWrappedKeyEnvelope(body?.wrappedKeyJson);
  const grantorEcdhPubJwk = sanitizePublicEcJwk(body?.grantorEcdhPubJwk);
  const grantorSignPubJwk = sanitizePublicEcJwk(body?.grantorSignPubJwk);
  const grantSig = String(body?.grantSig || '').trim();
  if (!grantSig) throw new ChatHttpError(400, 'ECDSA grantSig is required.');

  const now = new Date().toISOString();
  await db.run(
    `UPDATE sculpture_chat_grants
     SET status = 'granted', grantor_sub = ?, grantor_ecdh_pub_jwk = ?, grantor_sign_pub_jwk = ?,
         wrapped_key_json = ?, grant_sig = ?, updated_at = ?
     WHERE id = ?`,
    [
      user.id,
      JSON.stringify(grantorEcdhPubJwk),
      JSON.stringify(grantorSignPubJwk),
      JSON.stringify(wrappedKeyJson),
      grantSig,
      now,
      targetGrantId
    ]
  );

  const updated = await db.get('SELECT * FROM sculpture_chat_grants WHERE id = ?', [targetGrantId]);
  return { boardId: targetBoardId, grant: formatGrantRow(updated) };
}

export async function postEncryptedChatMessage(
  db,
  { sculptureId, user, body, userAgent = '', viaAgent = false, isPairedAgent = false }
) {
  // Enforce strict zero-plaintext contract
  if (
    body?.text !== undefined ||
    body?.message !== undefined ||
    body?.body !== undefined ||
    body?.plaintext !== undefined
  ) {
    throw new ChatHttpError(
      400,
      'Plaintext chat messages are rejected; encrypt messages client-side with AES-256-GCM.'
    );
  }

  const { target: sculpture, parcelId, board, boardId } = await resolveLandChatContext(
    db,
    sculptureId
  );
  if (!isPairedAgent) {
    verifyCameraSightProof({
      sightProof: body?.sightProof,
      deviceProfile: body?.deviceProfile,
      userAgent,
      sculpture
    });
  }
  await assertUserCanAccessLandChat(db, {
    parcelId,
    sculpture,
    user,
    viaAgent,
    isPairedAgent
  });

  if (!board) throw new ChatHttpError(404, 'Land chat board is not initialized.');

  const keyEpoch = Number(board.key_epoch);
  const member = await db.get(
    `SELECT * FROM sculpture_chat_grants
     WHERE sculpture_id = ? AND key_epoch = ? AND requester_sub = ? AND status = 'granted'
     LIMIT 1`,
    [boardId, keyEpoch, user.id]
  );
  if (!member) {
    throw new ChatHttpError(403, 'Unlock the encrypted room key before posting.');
  }

  const id = String(body?.id || crypto.randomUUID()).trim().slice(0, 64);
  const senderPubFp = sanitizeFingerprint(body?.senderPubFp);
  const senderSignPubJwk = sanitizePublicEcJwk(body?.senderSignPubJwk);
  const ivB64 = String(body?.ivB64 || '').trim();
  const ciphertextB64 = String(body?.ciphertextB64 || '').trim();
  const aadJson = String(body?.aadJson || '').trim();
  const signatureB64 = String(body?.signatureB64 || '').trim();

  if (!ivB64 || !ciphertextB64 || !aadJson || !signatureB64) {
    throw new ChatHttpError(400, 'ivB64, ciphertextB64, aadJson, and signatureB64 are required.');
  }
  if (ciphertextB64.length > CHAT_MSG_MAX_CIPHERTEXT_LEN) {
    throw new ChatHttpError(400, 'Encrypted message exceeds maximum ciphertext size.');
  }

  let parsedAad;
  try {
    parsedAad = JSON.parse(aadJson);
  } catch {
    throw new ChatHttpError(400, 'aadJson must be valid JSON.');
  }
  if (
    parsedAad?.sculptureId !== boardId ||
    Number(parsedAad?.keyEpoch) !== keyEpoch ||
    parsedAad?.senderSub !== user.id ||
    parsedAad?.senderPubFp !== senderPubFp
  ) {
    throw new ChatHttpError(400, 'AAD metadata mismatch.');
  }

  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO sculpture_chat_messages (
      id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
      iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      boardId,
      keyEpoch,
      user.id,
      senderPubFp,
      JSON.stringify(senderSignPubJwk),
      ivB64,
      ciphertextB64,
      aadJson,
      signatureB64,
      now
    ]
  );

  const saved = await db.get(
    `SELECT m.*,
            COALESCE(u.username, '') AS sender_username,
            COALESCE(u.avatar_image, '') AS sender_avatar
     FROM sculpture_chat_messages m
     LEFT JOIN users u ON u.id = m.sender_sub
     WHERE m.id = ?`,
    [id]
  );
  if (!isPairedAgent && sculpture?.parcel_id) {
    await recordInPersonHumanInteraction(db, {
      parcelId: sculpture.parcel_id,
      user,
      interactionType: 'ar_chat',
      awakenDormant: true
    }).catch(() => {});
  }
  if (parcelId && user?.id) {
    await notifyLandChatMessage(db, {
      parcelId,
      sculptureId: boardId,
      senderSub: user.id,
      senderName: saved?.sender_username ? `@${saved.sender_username}` : user.username ? `@${user.username}` : ''
    }).catch(() => null);
  }
  return { boardId, message: formatMessageRow(saved) };
}

const CHAT_KEY_BACKUP_MAX_CIPHERTEXT_LEN = 256000;
const CHAT_KEY_BACKUP_FORBIDDEN_FIELDS = [
  'pin',
  'passphrase',
  'recoveryPin',
  'password',
  'ecdhPrivateJwk',
  'signPrivateJwk',
  'roomKey',
  'roomKeys',
  'plaintext',
  'identity',
  'identities',
  'vaultPayload'
];

function formatChatKeyBackupRow(row) {
  if (!row) return null;
  return {
    version: Number(row.version || 1),
    wrapMethod: row.wrap_method === 'passkey-prf' ? 'passkey-prf' : 'pin-pbkdf2',
    saltB64: row.salt_b64,
    iterations: Number(row.iterations || 210000),
    prfCredentialId: row.prf_credential_id || '',
    ivB64: row.iv_b64,
    ciphertextB64: row.ciphertext_b64,
    aadJson: row.aad_json,
    pubFingerprint: row.pub_fingerprint || '',
    keyCount: Number(row.key_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export async function getUserChatKeyBackup(db, { user }) {
  if (!user?.id) {
    throw new ChatHttpError(401, 'Sign in to access your encrypted Land Chat key backup.');
  }
  const [row, passkeyRows] = await Promise.all([
    db
      .get('SELECT * FROM user_chat_key_backups WHERE user_id = ?', [user.id])
      .catch(() => null),
    db
      .all('SELECT credential_id FROM user_passkeys WHERE user_id = ? ORDER BY created_at DESC', [
        user.id
      ])
      .catch(() => [])
  ]);
  const backup = formatChatKeyBackupRow(row);
  return {
    hasBackup: Boolean(backup),
    backup,
    passkeyCredentialIds: (passkeyRows || []).map((r) => r.credential_id).filter(Boolean)
  };
}

export async function saveUserChatKeyBackup(db, { user, body }) {
  if (!user?.id) {
    throw new ChatHttpError(401, 'Sign in to save your encrypted Land Chat key backup.');
  }
  for (const forbidden of CHAT_KEY_BACKUP_FORBIDDEN_FIELDS) {
    if (body && body[forbidden] !== undefined) {
      throw new ChatHttpError(
        400,
        'Server refuses plaintext PINs, passphrases, or private keys. Encrypt your chat key backup client-side before uploading.'
      );
    }
  }

  const version = Number(body?.version || 1);
  if (version !== 1) {
    throw new ChatHttpError(400, 'Unsupported chat key backup version.');
  }
  const wrapMethod = String(body?.wrapMethod || '').trim();
  if (wrapMethod !== 'pin-pbkdf2' && wrapMethod !== 'passkey-prf') {
    throw new ChatHttpError(400, 'wrapMethod must be "pin-pbkdf2" or "passkey-prf".');
  }

  const saltB64 = String(body?.saltB64 || '').trim();
  const ivB64 = String(body?.ivB64 || '').trim();
  const ciphertextB64 = String(body?.ciphertextB64 || '').trim();
  const aadJson = String(body?.aadJson || '').trim();
  if (!saltB64 || !ivB64 || !ciphertextB64 || !aadJson) {
    throw new ChatHttpError(400, 'saltB64, ivB64, ciphertextB64, and aadJson are required.');
  }
  if (ciphertextB64.length > CHAT_KEY_BACKUP_MAX_CIPHERTEXT_LEN) {
    throw new ChatHttpError(400, 'Encrypted chat key backup exceeds maximum size limit.');
  }
  if (saltB64.length > 128 || ivB64.length > 64) {
    throw new ChatHttpError(400, 'Invalid saltB64 or ivB64 length.');
  }

  const iterations =
    wrapMethod === 'pin-pbkdf2' ? Math.floor(Number(body?.iterations || 0)) : 0;
  if (wrapMethod === 'pin-pbkdf2' && (iterations < 100000 || iterations > 2000000)) {
    throw new ChatHttpError(400, 'PBKDF2 iterations must be between 100,000 and 2,000,000.');
  }

  let parsedAad;
  try {
    parsedAad = JSON.parse(aadJson);
  } catch {
    throw new ChatHttpError(400, 'aadJson must be valid JSON.');
  }
  if (
    parsedAad?.userId !== user.id ||
    Number(parsedAad?.version) !== 1 ||
    parsedAad?.wrapMethod !== wrapMethod
  ) {
    throw new ChatHttpError(400, 'Backup AAD account binding mismatch.');
  }

  const pubFingerprint = body?.pubFingerprint ? sanitizeFingerprint(body.pubFingerprint) : '';
  const prfCredentialId =
    wrapMethod === 'passkey-prf' ? String(body?.prfCredentialId || '').trim().slice(0, 512) : '';
  const keyCount = Math.max(0, Math.min(5000, Math.floor(Number(body?.keyCount || 0))));
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO user_chat_key_backups (
      user_id, version, wrap_method, salt_b64, iterations, prf_credential_id,
      iv_b64, ciphertext_b64, aad_json, pub_fingerprint, key_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      version = excluded.version,
      wrap_method = excluded.wrap_method,
      salt_b64 = excluded.salt_b64,
      iterations = excluded.iterations,
      prf_credential_id = excluded.prf_credential_id,
      iv_b64 = excluded.iv_b64,
      ciphertext_b64 = excluded.ciphertext_b64,
      aad_json = excluded.aad_json,
      pub_fingerprint = excluded.pub_fingerprint,
      key_count = excluded.key_count,
      updated_at = excluded.updated_at`,
    [
      user.id,
      version,
      wrapMethod,
      saltB64,
      iterations,
      prfCredentialId,
      ivB64,
      ciphertextB64,
      aadJson,
      pubFingerprint,
      keyCount,
      now,
      now
    ]
  );

  const saved = await db.get('SELECT * FROM user_chat_key_backups WHERE user_id = ?', [user.id]);
  return {
    ok: true,
    hasBackup: Boolean(saved),
    backup: formatChatKeyBackupRow(saved)
  };
}

export async function deleteUserChatKeyBackup(db, { user }) {
  if (!user?.id) {
    throw new ChatHttpError(401, 'Sign in to remove your Land Chat key backup.');
  }
  await db.run('DELETE FROM user_chat_key_backups WHERE user_id = ?', [user.id]);
  return { ok: true, hasBackup: false, backup: null };
}
