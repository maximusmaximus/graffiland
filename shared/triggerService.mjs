// @ts-check
/**
 * SPRAY.LAND Framework Primitive 3.1 — Trigger Service.
 * Supports press_tap, move_drag, proximity_enter, and chat_command triggers,
 * Hidden Triggers unlocked via chat commands or keys, creation signature checks,
 * cooldowns, audit logs, and forward-compatible physics_meta slots.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { ethers } from 'ethers';
import { sanitizeAndValidateText } from './textGuard.mjs';
import { McpServiceError, normalizeParcelId } from './mcp/helpers.mjs';
import { buildTriggerCreationMessage } from './daoTreasuryCrypto.mjs';
import {
  generateFrameworkId,
  haversineDistanceMeters,
  resolveActorLandRole,
  sha256Hex
} from './frameworkPermissions.mjs';

export const TRIGGER_TYPES = Object.freeze([
  'press_tap',
  'move_drag',
  'proximity_enter',
  'chat_command'
]);

export const TRIGGER_UNLOCK_MODES = Object.freeze([
  'none',
  'chat_command',
  'key',
  'physical_key',
  'checkpoint_group'
]);

export const TRIGGER_ACTION_TYPES = Object.freeze([
  'notify',
  'reveal_hidden',
  'open_link',
  'transport',
  'reward',
  'webhook_event',
  'custom'
]);

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function normalizeTriggerType(raw) {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s/-]+/g, '_');
  if (clean === 'press' || clean === 'tap') return 'press_tap';
  if (clean === 'move' || clean === 'drag') return 'move_drag';
  if (clean === 'proximity' || clean === 'enter') return 'proximity_enter';
  if (clean === 'chat' || clean === 'command') return 'chat_command';
  if (TRIGGER_TYPES.includes(clean)) return clean;
  throw new McpServiceError(
    `Invalid triggerType "${raw}". Allowed: ${TRIGGER_TYPES.join(', ')}.`,
    400
  );
}

export function normalizeChatCommand(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return '';
  return clean.startsWith('/') ? clean : `/${clean}`;
}

export function serializeTriggerRow(row, { includeSecretMeta = false } = {}) {
  if (!row) return null;
  const actionPayload = parseJsonSafe(row.action_payload_json, {});
  return {
    id: row.id,
    parcelId: row.parcel_id,
    sculptureId: row.sculpture_id || '',
    targetType: row.target_type || 'land',
    triggerType: row.trigger_type,
    name: row.name,
    description: row.description || '',
    isHidden: Boolean(row.is_hidden),
    unlockMode: row.unlock_mode || 'none',
    unlockHint: row.unlock_hint || '',
    requiredCheckpointGroupId: String(actionPayload.requiredCheckpointGroupId || ''),
    chatCommand: row.is_hidden && !includeSecretMeta ? '' : row.chat_command || '',
    proximityRadiusM: Number(row.proximity_radius_m || 4),
    actionType: row.action_type || 'notify',
    actionPayload,
    physicsMeta: parseJsonSafe(row.physics_meta_json, {}),
    cooldownSec: Number(row.cooldown_sec || 0),
    enabled: Boolean(row.enabled),
    createdBySub: row.created_by_sub || '',
    createdByRole: row.created_by_role || 'landholder',
    creatorSigned: Boolean(row.creator_signature),
    creatorSignerAddress: row.creator_signer_address || '',
    fireCount: Number(row.fire_count || 0),
    lastFiredAt: row.last_fired_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Validates and normalizes trigger creation input (used both for direct creation & proposals).
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, input?: Record<string, any> }} params
 */
export async function validateTriggerInput(db, { parcelId, input = /** @type {Record<string, any>} */ ({}) }) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const triggerType = normalizeTriggerType(input.triggerType ?? input.trigger_type);

  const nameCheck = sanitizeAndValidateText(input.name, {
    fieldLabel: 'Trigger name',
    minLen: 2,
    maxLen: 80,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!nameCheck.ok) {
    throw new McpServiceError(nameCheck.error, 400, {
      policyViolation: Boolean(nameCheck.policyViolation)
    });
  }

  let description = '';
  if (input.description !== undefined && String(input.description || '').trim()) {
    const descCheck = sanitizeAndValidateText(input.description, {
      fieldLabel: 'Trigger description',
      minLen: 1,
      maxLen: 320,
      singleLine: false,
      allowEmpty: true,
      allowUrls: false
    });
    if (!descCheck.ok) {
      throw new McpServiceError(descCheck.error, 400, {
        policyViolation: Boolean(descCheck.policyViolation)
      });
    }
    description = descCheck.value;
  }

  const sculptureId = String(input.sculptureId ?? input.sculpture_id ?? '').trim();
  let targetType = 'land';
  if (sculptureId) {
    const scRow = await db
      .get('SELECT id, parcel_id FROM sculptures WHERE id = ? AND hidden = 0', [sculptureId])
      .catch(() => null);
    if (!scRow || normalizeParcelId(scRow.parcel_id) !== cleanParcelId) {
      throw new McpServiceError(
        `Sculpture ${sculptureId} was not found on Land ${cleanParcelId}.`,
        404
      );
    }
    targetType = 'sculpture';
  }

  const isHidden = Boolean(input.isHidden ?? input.is_hidden ?? false);
  const unlockModeRaw = String(input.unlockMode ?? input.unlock_mode ?? (isHidden ? 'chat_command' : 'none'))
    .trim()
    .toLowerCase();
  if (!TRIGGER_UNLOCK_MODES.includes(unlockModeRaw)) {
    throw new McpServiceError(
      `Invalid unlockMode "${unlockModeRaw}". Allowed: ${TRIGGER_UNLOCK_MODES.join(', ')}.`,
      400
    );
  }

  const chatCommand =
    triggerType === 'chat_command' || unlockModeRaw === 'chat_command'
      ? normalizeChatCommand(input.chatCommand ?? input.chat_command)
      : '';
  if (triggerType === 'chat_command' && !chatCommand) {
    throw new McpServiceError('chat_command triggers require a non-empty chatCommand (e.g. "/open").', 400);
  }

  const unlockSecretRaw = String(input.unlockSecret ?? input.unlock_secret ?? '').trim();
  if (isHidden && unlockModeRaw === 'key' && !unlockSecretRaw) {
    throw new McpServiceError('Hidden key-locked triggers require an unlockSecret.', 400);
  }
  const secretSource =
    unlockSecretRaw || (isHidden && unlockModeRaw === 'chat_command' ? chatCommand : '');
  const unlockSecretHash = secretSource ? await sha256Hex(secretSource.toLowerCase()) : '';

  let unlockHint = '';
  if (input.unlockHint ?? input.unlock_hint) {
    const hintCheck = sanitizeAndValidateText(input.unlockHint ?? input.unlock_hint, {
      fieldLabel: 'Unlock hint',
      minLen: 1,
      maxLen: 140,
      singleLine: true,
      allowEmpty: true,
      allowUrls: false
    });
    if (!hintCheck.ok) {
      throw new McpServiceError(hintCheck.error, 400, {
        policyViolation: Boolean(hintCheck.policyViolation)
      });
    }
    unlockHint = hintCheck.value;
  }

  const actionType = String(input.actionType ?? input.action_type ?? 'notify')
    .trim()
    .toLowerCase();
  if (!TRIGGER_ACTION_TYPES.includes(actionType)) {
    throw new McpServiceError(
      `Invalid actionType "${actionType}". Allowed: ${TRIGGER_ACTION_TYPES.join(', ')}.`,
      400
    );
  }

  const baseActionPayload =
    input.actionPayload && typeof input.actionPayload === 'object'
      ? { ...input.actionPayload }
      : input.action_payload && typeof input.action_payload === 'object'
        ? { ...input.action_payload }
        : {};
  const requiredCheckpointGroupId = String(
    input.requiredCheckpointGroupId ??
      input.required_checkpoint_group_id ??
      baseActionPayload.requiredCheckpointGroupId ??
      ''
  )
    .trim()
    .slice(0, 80);
  if (requiredCheckpointGroupId) {
    baseActionPayload.requiredCheckpointGroupId = requiredCheckpointGroupId;
  }
  const actionPayload = baseActionPayload;
  const actionPayloadJson = JSON.stringify(actionPayload);
  if (actionPayloadJson.length > 8192) {
    throw new McpServiceError('actionPayload exceeds maximum size (8 KB).', 400);
  }

  const physicsMeta =
    input.physicsMeta && typeof input.physicsMeta === 'object'
      ? input.physicsMeta
      : input.physics_meta && typeof input.physics_meta === 'object'
        ? input.physics_meta
        : {};
  const physicsMetaJson = JSON.stringify(physicsMeta);
  if (physicsMetaJson.length > 4096) {
    throw new McpServiceError('physicsMeta exceeds maximum size (4 KB).', 400);
  }

  const proximityRadiusM = Math.min(
    50,
    Math.max(0.5, Number(input.proximityRadiusM ?? input.proximity_radius_m ?? 4))
  );
  const cooldownSec = Math.min(
    86400,
    Math.max(0, Math.floor(Number(input.cooldownSec ?? input.cooldown_sec ?? 0)))
  );

  return {
    parcelId: cleanParcelId,
    sculptureId,
    targetType,
    triggerType,
    name: nameCheck.value,
    description,
    isHidden,
    unlockMode: unlockModeRaw,
    unlockSecretHash,
    unlockHint,
    chatCommand,
    proximityRadiusM,
    actionType,
    actionPayload,
    actionPayloadJson,
    physicsMeta,
    physicsMetaJson,
    cooldownSec
  };
}

/**
 * Verifies an optional EIP-191 creation signature when provided, returning verified signer address.
 */
export function verifyTriggerCreationSignature({
  parcelId,
  sculptureId = '',
  triggerType,
  name,
  actionType,
  signerAddress = '',
  signature = '',
  nonce = ''
}) {
  if (!signature) return { signed: false, signerAddress: signerAddress || '' };
  if (!signerAddress || !ethers.isAddress(signerAddress)) {
    throw new McpServiceError('Valid signerAddress is required when verifying a trigger signature.', 400);
  }
  const canonical = buildTriggerCreationMessage({
    parcelId,
    sculptureId,
    triggerType,
    name,
    actionType,
    signerAddress: ethers.getAddress(signerAddress),
    nonce
  });
  let recovered;
  try {
    recovered = ethers.verifyMessage(canonical, signature);
  } catch {
    throw new McpServiceError('Invalid trigger creation signature.', 400);
  }
  if (recovered.toLowerCase() !== signerAddress.toLowerCase()) {
    throw new McpServiceError('Trigger creation signature does not match signerAddress.', 403);
  }
  return { signed: true, signerAddress: ethers.getAddress(recovered) };
}

/**
 * Inserts a Trigger directly (used for pre-DAO Landholder direct creation or accepted Proposal execution).
 */
export async function insertTriggerRecord(
  db,
  {
    validated,
    createdBySub,
    createdByRole = 'landholder',
    creatorSignature = '',
    creatorSignerAddress = ''
  }
) {
  const id = generateFrameworkId('trg');
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO land_triggers (
      id, parcel_id, sculpture_id, target_type, trigger_type, name, description,
      is_hidden, unlock_mode, unlock_secret_hash, unlock_hint, chat_command,
      proximity_radius_m, action_type, action_payload_json, physics_meta_json,
      cooldown_sec, enabled, created_by_sub, created_by_role, creator_signature,
      creator_signer_address, fire_count, last_fired_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, '', ?, ?)`,
    [
      id,
      validated.parcelId,
      validated.sculptureId,
      validated.targetType,
      validated.triggerType,
      validated.name,
      validated.description,
      validated.isHidden ? 1 : 0,
      validated.unlockMode,
      validated.unlockSecretHash,
      validated.unlockHint,
      validated.chatCommand,
      validated.proximityRadiusM,
      validated.actionType,
      validated.actionPayloadJson,
      validated.physicsMetaJson,
      validated.cooldownSec,
      createdBySub,
      createdByRole,
      creatorSignature,
      creatorSignerAddress,
      now,
      now
    ]
  );

  await recordTriggerAudit(db, {
    triggerId: id,
    parcelId: validated.parcelId,
    eventType: 'created',
    actorSub: createdBySub,
    actorRole: createdByRole,
    actorAddress: creatorSignerAddress,
    detail: {
      triggerType: validated.triggerType,
      actionType: validated.actionType,
      isHidden: validated.isHidden,
      signed: Boolean(creatorSignature)
    }
  });

  const row = await db.get('SELECT * FROM land_triggers WHERE id = ?', [id]);
  return serializeTriggerRow(row, { includeSecretMeta: true });
}

export async function recordTriggerAudit(
  db,
  { triggerId, parcelId, eventType, actorSub = '', actorRole = '', actorAddress = '', detail = {} }
) {
  const id = generateFrameworkId('taud');
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO trigger_audit_log (
      id, trigger_id, parcel_id, event_type, actor_sub, actor_role, actor_address, detail_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      triggerId,
      normalizeParcelId(parcelId),
      eventType,
      actorSub,
      actorRole,
      actorAddress,
      JSON.stringify(detail || {}),
      now
    ]
  );
}

/**
 * Lists triggers on a Land (or Sculpture).
 * Hidden triggers are omitted for ordinary visitors unless unlocked or caller is Landholder / DAO member.
 */
export async function listTriggers(
  db,
  {
    parcelId,
    sculptureId = '',
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    includeHidden = false,
    unlockSecret = ''
  }
) {
  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  const canSeeHidden =
    Boolean(includeHidden) && (roleCtx.isLandholderPreDao || roleCtx.isDaoMember);

  const cleanSculptureId = String(sculptureId || '').trim();
  const rows = cleanSculptureId
    ? await db.all(
        'SELECT * FROM land_triggers WHERE parcel_id = ? AND sculpture_id = ? AND enabled = 1 ORDER BY created_at DESC',
        [roleCtx.parcel.parcelId, cleanSculptureId]
      )
    : await db.all(
        'SELECT * FROM land_triggers WHERE parcel_id = ? AND enabled = 1 ORDER BY created_at DESC',
        [roleCtx.parcel.parcelId]
      );

  const providedHash = unlockSecret
    ? await sha256Hex(String(unlockSecret).trim().toLowerCase())
    : '';

  const hasHiddenRows = (rows || []).some((r) => Boolean(r.is_hidden));
  const completedGroupIds = new Set();
  const checkpointUnlockedTriggerIds = new Set();
  if (hasHiddenRows && !canSeeHidden && roleCtx.actorSub) {
    const cpDone = await db
      .all(
        `SELECT DISTINCT g.id AS group_id, g.on_complete_action_type AS action_type, g.on_complete_target_id AS target_id
         FROM checkpoint_user_progress p
         JOIN land_checkpoint_groups g ON g.id = p.group_id
         WHERE p.parcel_id = ? AND p.actor_sub = ? AND p.status = 'completed' AND g.enabled = 1`,
        [roleCtx.parcel.parcelId, roleCtx.actorSub]
      )
      .catch(() => []);
    for (const r of cpDone || []) {
      if (r.group_id) completedGroupIds.add(String(r.group_id));
      if (
        (r.action_type === 'reveal_hidden_trigger' || r.action_type === 'fire_trigger') &&
        r.target_id
      ) {
        checkpointUnlockedTriggerIds.add(String(r.target_id));
      }
    }
  }

  const triggers = [];
  let hiddenCount = 0;

  for (const row of rows || []) {
    const isHidden = Boolean(row.is_hidden);
    if (isHidden) {
      const unlockedBySecret =
        Boolean(providedHash) &&
        Boolean(row.unlock_secret_hash) &&
        providedHash === row.unlock_secret_hash;
      const ap = parseJsonSafe(row.action_payload_json, {});
      const reqGroupId = String(ap.requiredCheckpointGroupId || '').trim();
      const unlockedByCheckpoint =
        checkpointUnlockedTriggerIds.has(row.id) ||
        Boolean(reqGroupId && completedGroupIds.has(reqGroupId));
      if (!canSeeHidden && !unlockedBySecret && !unlockedByCheckpoint) {
        hiddenCount += 1;
        continue;
      }
      triggers.push({
        ...serializeTriggerRow(row, {
          includeSecretMeta: canSeeHidden || unlockedBySecret || unlockedByCheckpoint
        }),
        unlocked: unlockedBySecret || unlockedByCheckpoint || canSeeHidden
      });
    } else {
      triggers.push(serializeTriggerRow(row, { includeSecretMeta: canSeeHidden }));
    }
  }

  return {
    parcelId: roleCtx.parcel.parcelId,
    role: roleCtx.role,
    triggers,
    hiddenCount,
    totalVisible: triggers.length
  };
}

/**
 * Fires a Trigger (enforcing hidden unlock, chat command matching, proximity radius, cooldowns, and audit logging).
 */
export async function fireTrigger(
  db,
  {
    triggerId,
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    chatCommand = '',
    unlockSecret = '',
    lat = null,
    lng = null,
    eventData = {}
  }
) {
  const row = await db.get('SELECT * FROM land_triggers WHERE id = ?', [String(triggerId || '').trim()]);
  if (!row || !row.enabled) {
    throw new McpServiceError('Trigger not found or disabled.', 404);
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: row.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  // Cooldown guard
  const cooldownSec = Number(row.cooldown_sec || 0);
  if (cooldownSec > 0 && row.last_fired_at) {
    const elapsedMs = Date.now() - Date.parse(row.last_fired_at);
    if (Number.isFinite(elapsedMs) && elapsedMs < cooldownSec * 1000) {
      const retryAfterSec = Math.ceil((cooldownSec * 1000 - elapsedMs) / 1000);
      await recordTriggerAudit(db, {
        triggerId: row.id,
        parcelId: row.parcel_id,
        eventType: 'denied',
        actorSub: roleCtx.actorSub,
        actorRole: roleCtx.role,
        actorAddress: roleCtx.actorAddress,
        detail: { reason: 'cooldown', retryAfterSec }
      });
      throw new McpServiceError(
        `Trigger is cooling down. Retry in ${retryAfterSec}s.`,
        429,
        { code: 'TRIGGER_COOLDOWN', retryAfterSec }
      );
    }
  }

  // Hidden Trigger & Checkpoint Group unlock check
  const rowActionPayload = parseJsonSafe(row.action_payload_json, {});
  const requiredCheckpointGroupId = String(rowActionPayload.requiredCheckpointGroupId || '').trim();
  const isManager = roleCtx.isLandholderPreDao || roleCtx.isDaoMember;

  const checkActorCheckpointUnlock = async () => {
    if (!roleCtx.actorSub) return false;
    if (requiredCheckpointGroupId) {
      const hit = await db
        .get(
          `SELECT id FROM checkpoint_user_progress
           WHERE group_id = ? AND actor_sub = ? AND status = 'completed' LIMIT 1`,
          [requiredCheckpointGroupId, roleCtx.actorSub]
        )
        .catch(() => null);
      if (hit?.id) return true;
    }
    const targetHit = await db
      .get(
        `SELECT p.id FROM checkpoint_user_progress p
         JOIN land_checkpoint_groups g ON g.id = p.group_id
         WHERE p.parcel_id = ? AND p.actor_sub = ? AND p.status = 'completed'
           AND g.enabled = 1 AND g.on_complete_target_id = ?
           AND g.on_complete_action_type IN ('reveal_hidden_trigger', 'fire_trigger')
         LIMIT 1`,
        [row.parcel_id, roleCtx.actorSub, row.id]
      )
      .catch(() => null);
    return Boolean(targetHit?.id);
  };

  let unlocked = !row.is_hidden;
  if (row.is_hidden) {
    const candidate =
      row.unlock_mode === 'chat_command'
        ? normalizeChatCommand(chatCommand || unlockSecret)
        : String(unlockSecret || chatCommand || '').trim();
    const candidateHash = candidate ? await sha256Hex(candidate.toLowerCase()) : '';
    const secretOk = Boolean(row.unlock_secret_hash && candidateHash === row.unlock_secret_hash);
    const checkpointOk = !isManager && !secretOk ? await checkActorCheckpointUnlock() : false;
    if (!isManager && !secretOk && !checkpointOk) {
      await recordTriggerAudit(db, {
        triggerId: row.id,
        parcelId: row.parcel_id,
        eventType: 'denied',
        actorSub: roleCtx.actorSub,
        actorRole: roleCtx.role,
        actorAddress: roleCtx.actorAddress,
        detail: { reason: 'hidden_locked', unlockMode: row.unlock_mode, requiredCheckpointGroupId }
      });
      throw new McpServiceError(
        row.unlock_mode === 'checkpoint_group'
          ? 'Hidden Trigger requires completing its spatial checkpoint course first.'
          : 'Hidden Trigger requires the matching chat command or key.',
        403,
        {
          code: 'TRIGGER_LOCKED',
          unlockMode: row.unlock_mode,
          unlockHint: row.unlock_hint || '',
          requiredCheckpointGroupId
        }
      );
    }
    unlocked = true;
  } else if (row.unlock_mode === 'checkpoint_group' && requiredCheckpointGroupId && !isManager) {
    const checkpointOk = await checkActorCheckpointUnlock();
    if (!checkpointOk) {
      throw new McpServiceError(
        'Trigger requires completing its spatial checkpoint course first.',
        403,
        {
          code: 'TRIGGER_CHECKPOINT_LOCKED',
          requiredCheckpointGroupId,
          unlockHint: row.unlock_hint || ''
        }
      );
    }
  }

  // Chat command match check (for non-hidden chat_command triggers too)
  if (row.trigger_type === 'chat_command' && row.chat_command) {
    const normCmd = normalizeChatCommand(chatCommand || unlockSecret);
    if (normCmd !== row.chat_command) {
      throw new McpServiceError(`Trigger expects chat command "${row.chat_command}".`, 400, {
        code: 'CHAT_COMMAND_MISMATCH'
      });
    }
  }

  // Proximity check (for proximity_enter triggers)
  let distanceMeters = null;
  if (row.trigger_type === 'proximity_enter') {
    if (
      lat === null ||
      lat === undefined ||
      lng === null ||
      lng === undefined ||
      !Number.isFinite(Number(lat)) ||
      !Number.isFinite(Number(lng))
    ) {
      throw new McpServiceError('proximity_enter trigger requires valid lat and lng coordinates.', 400);
    }
    if (roleCtx.parcel.centerLat !== null && roleCtx.parcel.centerLng !== null) {
      distanceMeters = haversineDistanceMeters(
        Number(lat),
        Number(lng),
        roleCtx.parcel.centerLat,
        roleCtx.parcel.centerLng
      );
      const radius = Number(row.proximity_radius_m || 4);
      if (distanceMeters > radius) {
        throw new McpServiceError(
          `Out of trigger proximity range (${distanceMeters.toFixed(1)}m > ${radius}m).`,
          403,
          { code: 'OUT_OF_PROXIMITY', distanceMeters, proximityRadiusM: radius }
        );
      }
    }
  }

  const now = new Date().toISOString();
  await db.run(
    'UPDATE land_triggers SET fire_count = fire_count + 1, last_fired_at = ?, updated_at = ? WHERE id = ?',
    [now, now, row.id]
  );

  // If action reveals hidden links bound to this trigger, look them up
  const revealedLinks = await db
    .all(
      'SELECT id, title, link_type, target_url, target_parcel_id, preview_url, full_res_policy FROM entity_links WHERE unlock_trigger_id = ? AND enabled = 1',
      [row.id]
    )
    .catch(() => []);

  await recordTriggerAudit(db, {
    triggerId: row.id,
    parcelId: row.parcel_id,
    eventType: row.is_hidden ? 'unlocked' : 'fired',
    actorSub: roleCtx.actorSub,
    actorRole: roleCtx.role,
    actorAddress: roleCtx.actorAddress,
    detail: {
      triggerType: row.trigger_type,
      actionType: row.action_type,
      distanceMeters,
      revealedLinkCount: revealedLinks.length,
      eventKeys: Object.keys(eventData || {}).slice(0, 12)
    }
  });

  const updated = await db.get('SELECT * FROM land_triggers WHERE id = ?', [row.id]);
  return {
    fired: true,
    unlocked,
    distanceMeters,
    trigger: serializeTriggerRow(updated, { includeSecretMeta: unlocked }),
    outcome: {
      actionType: row.action_type,
      actionPayload: parseJsonSafe(row.action_payload_json, {}),
      revealedLinks: (revealedLinks || []).map((l) => ({
        id: l.id,
        title: l.title,
        linkType: l.link_type,
        targetUrl: l.target_url || '',
        targetParcelId: l.target_parcel_id || '',
        previewUrl: l.preview_url || '',
        fullResPolicy: l.full_res_policy || 'creator_url'
      }))
    }
  };
}

/**
 * Lists recent audit entries for a Trigger or Land.
 */
export async function listTriggerAuditLog(db, { parcelId, triggerId = '', limit = 50 }) {
  const cleanLimit = Math.min(200, Math.max(1, Number(limit || 50)));
  const rows = triggerId
    ? await db.all(
        'SELECT * FROM trigger_audit_log WHERE trigger_id = ? ORDER BY created_at DESC LIMIT ?',
        [String(triggerId).trim(), cleanLimit]
      )
    : await db.all(
        'SELECT * FROM trigger_audit_log WHERE parcel_id = ? ORDER BY created_at DESC LIMIT ?',
        [normalizeParcelId(parcelId), cleanLimit]
      );
  return (rows || []).map((r) => ({
    id: r.id,
    triggerId: r.trigger_id,
    parcelId: r.parcel_id,
    eventType: r.event_type,
    actorSub: r.actor_sub,
    actorRole: r.actor_role,
    actorAddress: r.actor_address,
    detail: parseJsonSafe(r.detail_json, {}),
    createdAt: r.created_at
  }));
}
