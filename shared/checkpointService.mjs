// @ts-check
/**
 * SPRAY.LAND Framework Primitive 2.7 — Spatial Checkpoints & Gate Service.
 *
 * Lets any Landholder, contributor (via typed `'checkpoint'` proposal queue), or AI Agent
 * create unlimited spatial checkpoint courses & zones inside a Land's 3D boundary.
 * When a user's device passes through all required checkpoints, atomically activates the
 * configured target feature (`fire_trigger`, `reveal_hidden_link`, `reveal_hidden_trigger`,
 * `open_link`, `unlock_consensus_key`, `transport_viewport`, `unlock_checkpoint_group`,
 * `reward`, `notify`, `webhook_event`, `custom`).
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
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
import {
  CHECKPOINT_SHAPES,
  checkpointLocalToWorldLatLng,
  evaluateBatchCrossing,
  geoToParcelLocalPoint,
  normalizeYawDeg,
  validateCheckpointInsideParcel
} from './checkpointGeometry.mjs';

export { CHECKPOINT_SHAPES };

export const CHECKPOINT_COMPLETION_MODES = Object.freeze([
  'all_any_order',
  'all_ordered',
  'k_of_n'
]);

export const CHECKPOINT_VISIBILITIES = Object.freeze([
  'visible',
  'next_only',
  'hidden'
]);

export const CHECKPOINT_PRESENCE_MODES = Object.freeze([
  'gps_or_ar',
  'ar_calibrated_strict',
  'allow_remote_preview'
]);

export const CHECKPOINT_ACTION_TYPES = Object.freeze([
  'fire_trigger',
  'reveal_hidden_link',
  'reveal_hidden_trigger',
  'open_link',
  'unlock_consensus_key',
  'transport_viewport',
  'unlock_checkpoint_group',
  'reward',
  'notify',
  'webhook_event',
  'custom'
]);

export const CHECKPOINT_DETECTION_SOURCES = Object.freeze([
  'gps',
  'ar_pose',
  'webxr',
  'segment_cross',
  'preview_sim'
]);

/** Max checkpoints inserted in a single HTTP/MCP request (repeat calls indefinitely for unlimited scale). */
export const MAX_CHECKPOINTS_PER_BATCH = 200;
/** Max GPS accuracy (meters) accepted for tight zones (< 3m radius/width) without calibrated AR pose. */
export const MAX_COARSE_GPS_ACCURACY_M = 25;
/** Max samples processed in a single `/cross` sync request. */
export const MAX_CROSS_SAMPLES_PER_REQUEST = 50;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Resolves full parcel 3D volume metrics (including rotation & height) from a `requireExistingParcel` result.
 * @param {any} parcel
 */
export function extractParcelVolumeMetrics(parcel) {
  let centerLat = parcel?.centerLat;
  let centerLng = parcel?.centerLng;
  if ((!Number.isFinite(Number(centerLat)) || !Number.isFinite(Number(centerLng))) && parcel?.geohash) {
    const b = decodeGeohashBounds(parcel.geohash);
    centerLat = b.center[0];
    centerLng = b.center[1];
  }
  const vol = parcel?.volumeRow || {};
  return {
    centerLat: Number.isFinite(Number(centerLat)) ? Number(centerLat) : 0,
    centerLng: Number.isFinite(Number(centerLng)) ? Number(centerLng) : 0,
    widthMeters: Math.max(2, Number(vol.width_meters ?? parcel?.widthMeters ?? 14)),
    depthMeters: Math.max(2, Number(vol.depth_meters ?? parcel?.depthMeters ?? 14)),
    heightMeters: Math.max(2, Number(vol.height_meters ?? parcel?.heightMeters ?? 18)),
    rotationDeg: Number(vol.rotation_deg ?? parcel?.rotationDeg ?? 0),
    baseAltitudeM: Number(vol.base_altitude_m ?? 0)
  };
}

/**
 * Serializes a `land_checkpoint_groups` row.
 * @param {any} row
 */
export function serializeCheckpointGroupRow(row) {
  if (!row) return null;
  const checkpointCount = Number(row.checkpoint_count || 0);
  const rawReq = Number(row.required_count || 0);
  const effectiveRequiredCount =
    row.completion_mode === 'k_of_n' && rawReq > 0
      ? Math.min(rawReq, Math.max(1, checkpointCount || rawReq))
      : checkpointCount;
  return {
    id: row.id,
    parcelId: row.parcel_id,
    activityId: row.activity_id || '',
    name: row.name,
    description: row.description || '',
    completionMode: row.completion_mode || 'all_any_order',
    requiredCount: rawReq,
    effectiveRequiredCount,
    resetWindowSec: Number(row.reset_window_sec || 0),
    repeatable: Boolean(row.repeatable),
    cooldownSec: Number(row.cooldown_sec || 0),
    visibility: row.visibility || 'visible',
    presenceMode: row.presence_mode || 'gps_or_ar',
    maxSpeedMps: Number(row.max_speed_mps ?? 15.0),
    requiredPrerequisiteGroupId: row.required_prerequisite_group_id || '',
    onCompleteActionType: row.on_complete_action_type || 'notify',
    onCompleteTargetId: row.on_complete_target_id || '',
    onCompletePayload: parseJsonSafe(row.on_complete_payload_json, {}),
    checkpointCount,
    completionCount: Number(row.completion_count || 0),
    enabled: Boolean(row.enabled),
    createdBySub: row.created_by_sub || '',
    createdByRole: row.created_by_role || 'landholder',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Serializes a `land_checkpoints` row.
 * @param {any} row
 */
export function serializeCheckpointRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    groupId: row.group_id,
    parcelId: row.parcel_id,
    sortOrder: Number(row.sort_order || 0),
    label: row.label,
    hint: row.hint || '',
    color: row.color || '#00f0ff',
    shape: row.shape || 'cylinder',
    dx: Number(row.dx || 0),
    dy: Number(row.dy || 0),
    dz: Number(row.dz || 0),
    radiusM: Number(row.radius_m || 2.0),
    widthM: Number(row.width_m || 2.5),
    depthM: Number(row.depth_m || 2.5),
    heightM: Number(row.height_m || 3.0),
    yawDeg: Number(row.yaw_deg || 0),
    oneWay: Boolean(row.one_way),
    dwellMs: Number(row.dwell_ms || 0),
    requireAltitudeMatch: Boolean(row.require_altitude_match),
    cachedLat: Number(row.cached_lat || 0),
    cachedLng: Number(row.cached_lng || 0),
    onPassMessage: row.on_pass_message || '',
    onPassHapticMs: Number(row.on_pass_haptic_ms ?? 22),
    passCount: Number(row.pass_count || 0),
    enabled: Boolean(row.enabled),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Serializes a `checkpoint_user_progress` row plus passed checkpoint IDs.
 * @param {any} row
 * @param {string[]} [passedCheckpointIds]
 */
export function serializeProgressRow(row, passedCheckpointIds = []) {
  if (!row) return null;
  const nowMs = Date.now();
  const expiresMs = row.expires_at ? Date.parse(row.expires_at) : 0;
  const remainingSec = expiresMs > 0 ? Math.max(0, Math.ceil((expiresMs - nowMs) / 1000)) : null;
  return {
    id: row.id,
    groupId: row.group_id,
    parcelId: row.parcel_id,
    actorSub: row.actor_sub,
    runNumber: Number(row.run_number || 1),
    passedCount: Number(row.passed_count || 0),
    requiredCount: Number(row.required_count || 0),
    status: row.status || 'in_progress',
    startedAt: row.started_at,
    expiresAt: row.expires_at || '',
    remainingSec,
    completedAt: row.completed_at || '',
    activationExecuted: Boolean(row.activation_executed),
    activationResult: parseJsonSafe(row.activation_result_json, {}),
    completionProofHash: row.completion_proof_hash || '',
    passedCheckpointIds,
    updatedAt: row.updated_at
  };
}

/**
 * Validates and normalizes checkpoint group creation/update input.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, input?: Record<string, any> }} params
 */
export async function validateCheckpointGroupInput(db, { parcelId, input = {} }) {
  const parcel = await requireExistingParcel(db, parcelId);

  const nameCheck = sanitizeAndValidateText(input.name, {
    fieldLabel: 'Checkpoint group name',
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
      fieldLabel: 'Checkpoint group description',
      minLen: 1,
      maxLen: 360,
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

  const completionMode = String(input.completionMode ?? input.completion_mode ?? 'all_any_order')
    .trim()
    .toLowerCase();
  if (!CHECKPOINT_COMPLETION_MODES.includes(completionMode)) {
    throw new McpServiceError(
      `Invalid completionMode "${completionMode}". Allowed: ${CHECKPOINT_COMPLETION_MODES.join(', ')}.`,
      400
    );
  }

  const requiredCount = Math.max(
    0,
    Math.floor(Number(input.requiredCount ?? input.required_count ?? 0) || 0)
  );
  if (completionMode === 'k_of_n' && requiredCount < 1) {
    throw new McpServiceError('completionMode "k_of_n" requires requiredCount >= 1.', 400);
  }

  const resetWindowSec = Math.max(
    0,
    Math.min(86400 * 7, Math.floor(Number(input.resetWindowSec ?? input.reset_window_sec ?? 0) || 0))
  );
  const repeatable = Boolean(input.repeatable ?? false);
  const cooldownSec = Math.max(
    0,
    Math.min(86400, Math.floor(Number(input.cooldownSec ?? input.cooldown_sec ?? 0) || 0))
  );

  const visibility = String(input.visibility ?? 'visible').trim().toLowerCase();
  if (!CHECKPOINT_VISIBILITIES.includes(visibility)) {
    throw new McpServiceError(
      `Invalid visibility "${visibility}". Allowed: ${CHECKPOINT_VISIBILITIES.join(', ')}.`,
      400
    );
  }

  const presenceMode = String(input.presenceMode ?? input.presence_mode ?? 'gps_or_ar')
    .trim()
    .toLowerCase();
  if (!CHECKPOINT_PRESENCE_MODES.includes(presenceMode)) {
    throw new McpServiceError(
      `Invalid presenceMode "${presenceMode}". Allowed: ${CHECKPOINT_PRESENCE_MODES.join(', ')}.`,
      400
    );
  }

  const rawSpeed = input.maxSpeedMps ?? input.max_speed_mps;
  const maxSpeedMps =
    rawSpeed === undefined || rawSpeed === null || rawSpeed === ''
      ? 15.0
      : Math.max(0, Math.min(50, Math.round(Number(rawSpeed) * 10) / 10));
  if (!Number.isFinite(maxSpeedMps)) {
    throw new McpServiceError('maxSpeedMps must be a valid number between 0 and 50.', 400);
  }

  const onCompleteActionType = String(
    input.onCompleteActionType ?? input.on_complete_action_type ?? 'notify'
  )
    .trim()
    .toLowerCase();
  if (!CHECKPOINT_ACTION_TYPES.includes(onCompleteActionType)) {
    throw new McpServiceError(
      `Invalid onCompleteActionType "${onCompleteActionType}". Allowed: ${CHECKPOINT_ACTION_TYPES.join(', ')}.`,
      400
    );
  }

  const onCompleteTargetId = String(
    input.onCompleteTargetId ?? input.on_complete_target_id ?? ''
  )
    .trim()
    .slice(0, 128);

  const onCompletePayload =
    input.onCompletePayload && typeof input.onCompletePayload === 'object' && !Array.isArray(input.onCompletePayload)
      ? input.onCompletePayload
      : input.on_complete_payload && typeof input.on_complete_payload === 'object' && !Array.isArray(input.on_complete_payload)
        ? input.on_complete_payload
        : {};
  const onCompletePayloadJson = JSON.stringify(onCompletePayload);
  if (onCompletePayloadJson.length > 8192) {
    throw new McpServiceError('onCompletePayload exceeds maximum size (8 KB).', 400);
  }

  const requiredPrerequisiteGroupId = String(
    input.requiredPrerequisiteGroupId ?? input.required_prerequisite_group_id ?? ''
  )
    .trim()
    .slice(0, 80);

  const activityId = String(input.activityId ?? input.activity_id ?? '').trim().slice(0, 80);

  const volume = extractParcelVolumeMetrics(parcel);
  const rawInlineCheckpoints = Array.isArray(input.checkpoints) ? input.checkpoints : [];
  if (rawInlineCheckpoints.length > MAX_CHECKPOINTS_PER_BATCH) {
    throw new McpServiceError(
      `At most ${MAX_CHECKPOINTS_PER_BATCH} checkpoints may be sent in a single request. Call POST /api/checkpoint-groups/:groupId/checkpoints/batch repeatedly to add unlimited checkpoints.`,
      400,
      { code: 'CHECKPOINT_BATCH_LIMIT', maxPerBatch: MAX_CHECKPOINTS_PER_BATCH }
    );
  }
  const checkpoints = rawInlineCheckpoints.map((cp, idx) =>
    validateSingleCheckpointInput(cp, { parcelVolume: volume, defaultOrder: idx })
  );

  return {
    parcelId: parcel.parcelId,
    parcelVolume: volume,
    activityId,
    name: nameCheck.value,
    description,
    completionMode,
    requiredCount,
    resetWindowSec,
    repeatable,
    cooldownSec,
    visibility,
    presenceMode,
    maxSpeedMps,
    requiredPrerequisiteGroupId,
    onCompleteActionType,
    onCompleteTargetId,
    onCompletePayload,
    onCompletePayloadJson,
    checkpoints
  };
}

/**
 * Validates and normalizes a single spatial checkpoint against its Land volume.
 * @param {Record<string, any>} raw
 * @param {{ parcelVolume: ReturnType<typeof extractParcelVolumeMetrics>, defaultOrder?: number, autoScaleToParcel?: boolean }} opts
 */
export function validateSingleCheckpointInput(
  raw,
  { parcelVolume, defaultOrder = 0, autoScaleToParcel = false }
) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const labelCheck = sanitizeAndValidateText(src.label || `Checkpoint ${defaultOrder + 1}`, {
    fieldLabel: 'Checkpoint label',
    minLen: 1,
    maxLen: 64,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!labelCheck.ok) {
    throw new McpServiceError(labelCheck.error, 400, {
      policyViolation: Boolean(labelCheck.policyViolation)
    });
  }

  let hint = '';
  if (src.hint && String(src.hint).trim()) {
    const hintCheck = sanitizeAndValidateText(src.hint, {
      fieldLabel: 'Checkpoint hint',
      minLen: 1,
      maxLen: 160,
      singleLine: true,
      allowEmpty: true,
      allowUrls: false
    });
    if (!hintCheck.ok) {
      throw new McpServiceError(hintCheck.error, 400, {
        policyViolation: Boolean(hintCheck.policyViolation)
      });
    }
    hint = hintCheck.value;
  }

  let onPassMessage = '';
  if ((src.onPassMessage ?? src.on_pass_message) && String(src.onPassMessage ?? src.on_pass_message).trim()) {
    const msgCheck = sanitizeAndValidateText(src.onPassMessage ?? src.on_pass_message, {
      fieldLabel: 'Checkpoint pass message',
      minLen: 1,
      maxLen: 160,
      singleLine: true,
      allowEmpty: true,
      allowUrls: false
    });
    if (!msgCheck.ok) {
      throw new McpServiceError(msgCheck.error, 400, {
        policyViolation: Boolean(msgCheck.policyViolation)
      });
    }
    onPassMessage = msgCheck.value;
  }

  const shape = String(src.shape || 'cylinder').trim().toLowerCase();
  if (!CHECKPOINT_SHAPES.includes(shape)) {
    throw new McpServiceError(
      `Invalid checkpoint shape "${shape}". Allowed: ${CHECKPOINT_SHAPES.join(', ')}.`,
      400
    );
  }

  const rawColor = String(src.color || '#00f0ff').trim();
  const color = HEX_COLOR_RE.test(rawColor) ? rawColor.toLowerCase() : '#00f0ff';

  let dx = Number(src.dx ?? 0);
  let dy = Number(src.dy ?? 0);
  let dz = Number(src.dz ?? 0);

  if (
    src.lat !== undefined &&
    src.lng !== undefined &&
    src.dx === undefined &&
    src.dz === undefined &&
    Number.isFinite(Number(src.lat)) &&
    Number.isFinite(Number(src.lng))
  ) {
    const loc = geoToParcelLocalPoint({ lat: Number(src.lat), lng: Number(src.lng), dy: src.dy }, parcelVolume);
    dx = loc.dx;
    dz = loc.dz;
    dy = Number.isFinite(Number(src.dy)) ? Number(src.dy) : 0;
  }

  if (autoScaleToParcel && parcelVolume) {
    const maxAbsX = Math.max(0.5, parcelVolume.widthMeters / 2 - 0.5);
    const maxAbsZ = Math.max(0.5, parcelVolume.depthMeters / 2 - 0.5);
    const maxY = Math.max(0.5, parcelVolume.heightMeters - 0.5);
    dx = Math.max(-maxAbsX, Math.min(maxAbsX, dx));
    dz = Math.max(-maxAbsZ, Math.min(maxAbsZ, dz));
    dy = Math.max(0, Math.min(maxY, dy));
  }

  dx = Math.round(dx * 1000) / 1000;
  dy = Math.round(dy * 1000) / 1000;
  dz = Math.round(dz * 1000) / 1000;

  const radiusM = Math.round(Math.max(0.5, Math.min(60, Number(src.radiusM ?? src.radius_m ?? 2.0) || 2.0)) * 100) / 100;
  const widthM = Math.round(Math.max(0.5, Math.min(120, Number(src.widthM ?? src.width_m ?? 2.5) || 2.5)) * 100) / 100;
  const depthM = Math.round(Math.max(0.2, Math.min(120, Number(src.depthM ?? src.depth_m ?? (shape === 'gate_plane' ? 0.5 : 2.5)) || 2.5)) * 100) / 100;
  const heightM = Math.round(Math.max(0.5, Math.min(120, Number(src.heightM ?? src.height_m ?? 3.0) || 3.0)) * 100) / 100;
  const yawDeg = normalizeYawDeg(src.yawDeg ?? src.yaw_deg ?? 0);
  const oneWay = Boolean(src.oneWay ?? src.one_way ?? false);
  const dwellMs = Math.max(0, Math.min(60000, Math.floor(Number(src.dwellMs ?? src.dwell_ms ?? 0) || 0)));
  const requireAltitudeMatch = Boolean(src.requireAltitudeMatch ?? src.require_altitude_match ?? false);
  const onPassHapticMs = Math.max(0, Math.min(200, Math.floor(Number(src.onPassHapticMs ?? src.on_pass_haptic_ms ?? 22))));
  const sortOrder = Math.max(0, Math.floor(Number(src.sortOrder ?? src.sort_order ?? defaultOrder)));

  const boundsCheck = validateCheckpointInsideParcel(
    { shape, dx, dy, dz, radiusM, widthM, depthM, heightM, yawDeg },
    parcelVolume
  );
  if (!boundsCheck.ok) {
    throw new McpServiceError(boundsCheck.error || 'Checkpoint is outside Land bounds.', 400, {
      code: 'CHECKPOINT_OUT_OF_LAND_BOUNDS'
    });
  }

  const world = checkpointLocalToWorldLatLng({ dx, dz }, parcelVolume);

  return {
    sortOrder,
    label: labelCheck.value,
    hint,
    color,
    shape,
    dx,
    dy,
    dz,
    radiusM,
    widthM,
    depthM,
    heightM,
    yawDeg,
    oneWay,
    dwellMs,
    requireAltitudeMatch,
    cachedLat: world.lat,
    cachedLng: world.lng,
    onPassMessage,
    onPassHapticMs
  };
}

/**
 * Low-level DB insert for a validated checkpoint group and optional inline checkpoints.
 */
export async function insertCheckpointGroupRecord(
  db,
  { validated, createdBySub, createdByRole = 'landholder' }
) {
  const groupId = generateFrameworkId('cpg');
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO land_checkpoint_groups (
      id, parcel_id, activity_id, name, description,
      completion_mode, required_count, reset_window_sec, repeatable, cooldown_sec,
      visibility, presence_mode, max_speed_mps, required_prerequisite_group_id,
      on_complete_action_type, on_complete_target_id, on_complete_payload_json,
      checkpoint_count, completion_count, enabled,
      created_by_sub, created_by_role, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 1, ?, ?, ?, ?)`,
    [
      groupId,
      validated.parcelId,
      validated.activityId || '',
      validated.name,
      validated.description || '',
      validated.completionMode,
      validated.requiredCount,
      validated.resetWindowSec,
      validated.repeatable ? 1 : 0,
      validated.cooldownSec,
      validated.visibility,
      validated.presenceMode,
      validated.maxSpeedMps,
      validated.requiredPrerequisiteGroupId || '',
      validated.onCompleteActionType,
      validated.onCompleteTargetId || '',
      validated.onCompletePayloadJson || '{}',
      createdBySub,
      createdByRole,
      now,
      now
    ]
  );

  let insertedCheckpoints = [];
  if (Array.isArray(validated.checkpoints) && validated.checkpoints.length > 0) {
    insertedCheckpoints = await insertCheckpointsBatchRecords(db, {
      groupId,
      parcelId: validated.parcelId,
      validatedCheckpoints: validated.checkpoints
    });
  }

  const row = await db.get('SELECT * FROM land_checkpoint_groups WHERE id = ?', [groupId]);
  return {
    group: serializeCheckpointGroupRow(row),
    checkpoints: insertedCheckpoints
  };
}

/**
 * Inserts validated checkpoint rows in bulk (chunked multi-row statements for fast D1 & SQLite throughput)
 * and updates `land_checkpoint_groups.checkpoint_count` atomically.
 * Zero total cap per group — callers can call repeatedly with up to 200 rows per request.
 */
export async function insertCheckpointsBatchRecords(
  db,
  { groupId, parcelId, validatedCheckpoints = [] }
) {
  if (!validatedCheckpoints.length) return [];
  const now = new Date().toISOString();
  const createdIds = [];

  // 25 bound params per row -> 3 rows per multi-row INSERT = 75 params (safely under D1's 100 bind-param limit)
  const ROWS_PER_STMT = 3;
  for (let i = 0; i < validatedCheckpoints.length; i += ROWS_PER_STMT) {
    const chunk = validatedCheckpoints.slice(i, i + ROWS_PER_STMT);
    const placeholders = [];
    const params = [];
    for (const cp of chunk) {
      const id = generateFrameworkId('chk');
      createdIds.push(id);
      placeholders.push(
        '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?)'
      );
      params.push(
        id,
        groupId,
        parcelId,
        cp.sortOrder,
        cp.label,
        cp.hint,
        cp.color,
        cp.shape,
        cp.dx,
        cp.dy,
        cp.dz,
        cp.radiusM,
        cp.widthM,
        cp.depthM,
        cp.heightM,
        cp.yawDeg,
        cp.oneWay ? 1 : 0,
        cp.dwellMs,
        cp.requireAltitudeMatch ? 1 : 0,
        cp.cachedLat,
        cp.cachedLng,
        cp.onPassMessage,
        cp.onPassHapticMs,
        now,
        now
      );
    }
    await db.run(
      `INSERT INTO land_checkpoints (
        id, group_id, parcel_id, sort_order, label, hint, color, shape,
        dx, dy, dz, radius_m, width_m, depth_m, height_m, yaw_deg,
        one_way, dwell_ms, require_altitude_match, cached_lat, cached_lng,
        on_pass_message, on_pass_haptic_ms, pass_count, enabled, created_at, updated_at
      ) VALUES ${placeholders.join(', ')}`,
      params
    );
  }

  const countRow = await db.get(
    'SELECT COUNT(*) AS cnt FROM land_checkpoints WHERE group_id = ? AND enabled = 1',
    [groupId]
  );
  const totalCount = Number(countRow?.cnt || 0);
  await db.run(
    'UPDATE land_checkpoint_groups SET checkpoint_count = ?, updated_at = ? WHERE id = ?',
    [totalCount, now, groupId]
  );

  // Read back newly inserted checkpoints in chunks of 50 to avoid D1 bind limits
  const rows = [];
  for (let i = 0; i < createdIds.length; i += 50) {
    const idChunk = createdIds.slice(i, i + 50);
    const ph = idChunk.map(() => '?').join(', ');
    const fetched = await db.all(
      `SELECT * FROM land_checkpoints WHERE id IN (${ph}) ORDER BY sort_order ASC, created_at ASC`,
      idChunk
    );
    for (const r of fetched || []) rows.push(serializeCheckpointRow(r));
  }
  rows.sort((a, b) => a.sortOrder - b.sortOrder);
  return rows;
}

/**
 * Soft-disables a checkpoint group (used directly by pre-DAO Landholder or executed proposal).
 */
export async function disableCheckpointGroupRecord(db, { groupId }) {
  const cleanId = String(groupId || '').trim();
  const existing = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanId]
  );
  if (!existing) {
    throw new McpServiceError('Checkpoint group not found.', 404);
  }
  const now = new Date().toISOString();
  await db.run('UPDATE land_checkpoint_groups SET enabled = 0, updated_at = ? WHERE id = ?', [
    now,
    cleanId
  ]);
  return { deleted: true, groupId: cleanId, parcelId: existing.parcel_id };
}

/**
 * Updates editable rule fields on a checkpoint group.
 */
export async function updateCheckpointGroupRecord(
  db,
  { groupId, patch = /** @type {Record<string, any>} */ ({}) }
) {
  const cleanId = String(groupId || '').trim();
  const existing = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanId]
  );
  if (!existing) {
    throw new McpServiceError('Checkpoint group not found.', 404);
  }
  const merged = {
    name: patch.name !== undefined ? patch.name : existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    completionMode:
      patch.completionMode ?? patch.completion_mode ?? existing.completion_mode,
    requiredCount:
      patch.requiredCount ?? patch.required_count ?? existing.required_count,
    resetWindowSec:
      patch.resetWindowSec ?? patch.reset_window_sec ?? existing.reset_window_sec,
    repeatable:
      patch.repeatable !== undefined ? patch.repeatable : Boolean(existing.repeatable),
    cooldownSec: patch.cooldownSec ?? patch.cooldown_sec ?? existing.cooldown_sec,
    visibility: patch.visibility ?? existing.visibility,
    presenceMode: patch.presenceMode ?? patch.presence_mode ?? existing.presence_mode,
    maxSpeedMps: patch.maxSpeedMps ?? patch.max_speed_mps ?? existing.max_speed_mps,
    requiredPrerequisiteGroupId:
      patch.requiredPrerequisiteGroupId ??
      patch.required_prerequisite_group_id ??
      existing.required_prerequisite_group_id,
    onCompleteActionType:
      patch.onCompleteActionType ??
      patch.on_complete_action_type ??
      existing.on_complete_action_type,
    onCompleteTargetId:
      patch.onCompleteTargetId ??
      patch.on_complete_target_id ??
      existing.on_complete_target_id,
    onCompletePayload:
      patch.onCompletePayload ??
      patch.on_complete_payload ??
      parseJsonSafe(existing.on_complete_payload_json, {}),
    activityId: existing.activity_id
  };

  const validated = await validateCheckpointGroupInput(db, {
    parcelId: existing.parcel_id,
    input: merged
  });
  const now = new Date().toISOString();
  await db.run(
    `UPDATE land_checkpoint_groups
     SET name = ?, description = ?, completion_mode = ?, required_count = ?,
         reset_window_sec = ?, repeatable = ?, cooldown_sec = ?, visibility = ?,
         presence_mode = ?, max_speed_mps = ?, required_prerequisite_group_id = ?,
         on_complete_action_type = ?, on_complete_target_id = ?, on_complete_payload_json = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      validated.name,
      validated.description,
      validated.completionMode,
      validated.requiredCount,
      validated.resetWindowSec,
      validated.repeatable ? 1 : 0,
      validated.cooldownSec,
      validated.visibility,
      validated.presenceMode,
      validated.maxSpeedMps,
      validated.requiredPrerequisiteGroupId,
      validated.onCompleteActionType,
      validated.onCompleteTargetId,
      validated.onCompletePayloadJson,
      now,
      cleanId
    ]
  );
  const updated = await db.get('SELECT * FROM land_checkpoint_groups WHERE id = ?', [cleanId]);
  return serializeCheckpointGroupRow(updated);
}

/**
 * Creates a checkpoint group directly (pre-DAO Landholder) or submits a typed `'checkpoint'`
 * governance proposal (active Land DAO, other human, or AI Agent).
 */
export async function createCheckpointGroupOrPropose(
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
  if (!user) {
    throw new McpServiceError('Authentication required to create a checkpoint group.', 401);
  }
  const validated = await validateCheckpointGroupInput(db, { parcelId, input });
  const roleCtx = await resolveActorLandRole(db, {
    parcelId: validated.parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  if (!roleCtx.isAgent && roleCtx.isLandholderPreDao && !roleCtx.isDaoActive) {
    const res = await insertCheckpointGroupRecord(db, {
      validated,
      createdBySub: roleCtx.actorSub,
      createdByRole: roleCtx.role
    });
    return { mode: 'created', group: res.group, checkpoints: res.checkpoints };
  }

  const proposed = await createProposal(db, {
    parcelId: validated.parcelId,
    queueType: 'checkpoint',
    action: 'create_checkpoint_group',
    title: `Checkpoints: ${validated.name} (${validated.checkpoints.length} zones)`,
    summary:
      validated.description ||
      `${validated.completionMode} course activating ${validated.onCompleteActionType}.`,
    payload: {
      groupInput: {
        ...input,
        name: validated.name,
        description: validated.description,
        completionMode: validated.completionMode,
        requiredCount: validated.requiredCount,
        resetWindowSec: validated.resetWindowSec,
        repeatable: validated.repeatable,
        cooldownSec: validated.cooldownSec,
        visibility: validated.visibility,
        presenceMode: validated.presenceMode,
        maxSpeedMps: validated.maxSpeedMps,
        requiredPrerequisiteGroupId: validated.requiredPrerequisiteGroupId,
        onCompleteActionType: validated.onCompleteActionType,
        onCompleteTargetId: validated.onCompleteTargetId,
        onCompletePayload: validated.onCompletePayload,
        activityId: validated.activityId,
        checkpoints: validated.checkpoints
      }
    },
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
 * Appends up to `200` checkpoints per call to an existing group (repeatable indefinitely).
 * Pre-DAO Landholder inserts immediately; DAO/other human/AI Agent queues a `'checkpoint'` proposal.
 */
export async function addCheckpointsBatchOrPropose(
  db,
  {
    groupId,
    checkpoints = [],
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
  if (!user) {
    throw new McpServiceError('Authentication required to add checkpoints.', 401);
  }
  const cleanGroupId = String(groupId || '').trim();
  const groupRow = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanGroupId]
  );
  if (!groupRow) {
    throw new McpServiceError('Checkpoint group not found or disabled.', 404);
  }
  if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
    throw new McpServiceError('checkpoints must be a non-empty array.', 400);
  }
  if (checkpoints.length > MAX_CHECKPOINTS_PER_BATCH) {
    throw new McpServiceError(
      `Batch size ${checkpoints.length} exceeds ${MAX_CHECKPOINTS_PER_BATCH} per request. Split into multiple calls for unlimited checkpoints.`,
      400,
      { code: 'CHECKPOINT_BATCH_LIMIT', maxPerBatch: MAX_CHECKPOINTS_PER_BATCH }
    );
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: groupRow.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const volume = extractParcelVolumeMetrics(roleCtx.parcel);
  const maxOrderRow = await db.get(
    'SELECT COALESCE(MAX(sort_order), -1) AS max_order FROM land_checkpoints WHERE group_id = ? AND enabled = 1',
    [cleanGroupId]
  );
  const startOrder = Number(maxOrderRow?.max_order ?? -1) + 1;
  const validatedCheckpoints = checkpoints.map((cp, idx) =>
    validateSingleCheckpointInput(cp, {
      parcelVolume: volume,
      defaultOrder: startOrder + idx
    })
  );

  if (!roleCtx.isAgent && roleCtx.isLandholderPreDao && !roleCtx.isDaoActive) {
    const added = await insertCheckpointsBatchRecords(db, {
      groupId: cleanGroupId,
      parcelId: groupRow.parcel_id,
      validatedCheckpoints
    });
    const updatedGroup = await db.get('SELECT * FROM land_checkpoint_groups WHERE id = ?', [
      cleanGroupId
    ]);
    return {
      mode: 'created',
      group: serializeCheckpointGroupRow(updatedGroup),
      addedCount: added.length,
      checkpoints: added
    };
  }

  const proposed = await createProposal(db, {
    parcelId: groupRow.parcel_id,
    queueType: 'checkpoint',
    action: 'add_checkpoints_batch',
    title: `Add ${validatedCheckpoints.length} checkpoint(s) to "${groupRow.name}"`,
    summary: `Append ${validatedCheckpoints.length} spatial checkpoint zone(s) to course ${groupRow.id}.`,
    payload: {
      groupId: cleanGroupId,
      checkpoints: validatedCheckpoints
    },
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
 * Updates or proposes an update to a checkpoint group.
 */
export async function updateCheckpointGroupOrPropose(
  db,
  {
    groupId,
    patch = {},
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
  if (!user) throw new McpServiceError('Authentication required.', 401);
  const cleanId = String(groupId || '').trim();
  const existing = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanId]
  );
  if (!existing) throw new McpServiceError('Checkpoint group not found.', 404);

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: existing.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  if (!roleCtx.isAgent && roleCtx.isLandholderPreDao && !roleCtx.isDaoActive) {
    const group = await updateCheckpointGroupRecord(db, { groupId: cleanId, patch });
    return { mode: 'updated', group };
  }

  const proposed = await createProposal(db, {
    parcelId: existing.parcel_id,
    queueType: 'checkpoint',
    action: 'update_checkpoint_group',
    title: `Update checkpoints "${existing.name}"`,
    summary: `Update checkpoint course rules or activation target on ${existing.parcel_id}.`,
    payload: { groupId: cleanId, patch },
    user,
    signerAddress,
    isAgentRequest,
    pairing,
    lat,
    lng,
    accuracy,
    notifyMobileFn
  });
  return { mode: 'proposed', proposal: proposed.proposal };
}

/**
 * Deletes (soft-disables) or proposes deletion of a checkpoint group.
 */
export async function deleteCheckpointGroupOrPropose(
  db,
  {
    groupId,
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
  if (!user) throw new McpServiceError('Authentication required.', 401);
  const cleanId = String(groupId || '').trim();
  const existing = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanId]
  );
  if (!existing) throw new McpServiceError('Checkpoint group not found.', 404);

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: existing.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  if (!roleCtx.isAgent && roleCtx.isLandholderPreDao && !roleCtx.isDaoActive) {
    const res = await disableCheckpointGroupRecord(db, { groupId: cleanId });
    return { mode: 'deleted', ...res };
  }

  const proposed = await createProposal(db, {
    parcelId: existing.parcel_id,
    queueType: 'checkpoint',
    action: 'delete_checkpoint_group',
    title: `Disable checkpoints "${existing.name}"`,
    summary: `Disable checkpoint group ${existing.id} on ${existing.parcel_id}.`,
    payload: { groupId: cleanId },
    user,
    signerAddress,
    isAgentRequest,
    pairing,
    lat,
    lng,
    accuracy,
    notifyMobileFn
  });
  return { mode: 'proposed', proposal: proposed.proposal };
}

/**
 * Soft-disables a single checkpoint inside a group (pre-DAO Landholder only).
 */
export async function deleteSingleCheckpoint(
  db,
  { checkpointId, user, signerAddress = '', isAgentRequest = false, pairing = null }
) {
  if (!user) throw new McpServiceError('Authentication required.', 401);
  const cleanId = String(checkpointId || '').trim();
  const cpRow = await db.get(
    'SELECT * FROM land_checkpoints WHERE id = ? AND enabled = 1',
    [cleanId]
  );
  if (!cpRow) throw new McpServiceError('Checkpoint not found.', 404);

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: cpRow.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  if (roleCtx.isAgent || !roleCtx.isLandholderPreDao || roleCtx.isDaoActive) {
    throw new McpServiceError(
      'Only the pre-DAO Landholder can delete an individual checkpoint directly.',
      403
    );
  }
  const now = new Date().toISOString();
  await db.run('UPDATE land_checkpoints SET enabled = 0, updated_at = ? WHERE id = ?', [
    now,
    cleanId
  ]);
  const countRow = await db.get(
    'SELECT COUNT(*) AS cnt FROM land_checkpoints WHERE group_id = ? AND enabled = 1',
    [cpRow.group_id]
  );
  await db.run(
    'UPDATE land_checkpoint_groups SET checkpoint_count = ?, updated_at = ? WHERE id = ?',
    [Number(countRow?.cnt || 0), now, cpRow.group_id]
  );
  return { deleted: true, checkpointId: cleanId, groupId: cpRow.group_id, checkpointCount: Number(countRow?.cnt || 0) };
}

/**
 * Checks whether a user has completed a specific checkpoint group on any run.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ groupId: string, actorSub: string }} params
 * @returns {Promise<boolean>}
 */
export async function hasActorCompletedCheckpointGroup(db, { groupId, actorSub }) {
  const gId = String(groupId || '').trim();
  const sub = String(actorSub || '').trim();
  if (!gId || !sub) return false;
  const row = await db
    .get(
      `SELECT id FROM checkpoint_user_progress
       WHERE group_id = ? AND actor_sub = ? AND status = 'completed'
       LIMIT 1`,
      [gId, sub]
    )
    .catch(() => null);
  return Boolean(row?.id);
}

/**
 * Lists all enabled checkpoint groups on a Land, enriched with the caller's latest progress if signed in.
 */
export async function listCheckpointGroups(
  db,
  {
    parcelId,
    activityId = '',
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    includeHidden = false,
    offset = 0,
    limit = 50
  }
) {
  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const canManage = roleCtx.isLandholderPreDao || roleCtx.isDaoMember;
  const cleanOffset = Math.max(0, Math.floor(Number(offset || 0)));
  const cleanLimit = Math.max(1, Math.min(200, Math.floor(Number(limit || 50))));
  const cleanActId = String(activityId || '').trim();

  const where = ['parcel_id = ?', 'enabled = 1'];
  const params = [roleCtx.parcel.parcelId];
  if (cleanActId) {
    where.push('activity_id = ?');
    params.push(cleanActId);
  }
  const whereSql = where.join(' AND ');
  const totalRow = await db.get(
    `SELECT COUNT(*) AS cnt FROM land_checkpoint_groups WHERE ${whereSql}`,
    params
  );
  const rows = await db.all(
    `SELECT * FROM land_checkpoint_groups WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, cleanLimit, cleanOffset]
  );

  const actorSub = roleCtx.actorSub || '';
  const groups = [];
  for (const row of rows || []) {
    const serialized = serializeCheckpointGroupRow(row);
    let myProgress = null;
    if (actorSub) {
      const pRow = await db
        .get(
          `SELECT * FROM checkpoint_user_progress
           WHERE group_id = ? AND actor_sub = ?
           ORDER BY run_number DESC LIMIT 1`,
          [row.id, actorSub]
        )
        .catch(() => null);
      if (pRow) {
        myProgress = serializeProgressRow(pRow);
      }
    }
    let prerequisiteMet = true;
    if (serialized.requiredPrerequisiteGroupId) {
      prerequisiteMet = actorSub
        ? await hasActorCompletedCheckpointGroup(db, {
            groupId: serialized.requiredPrerequisiteGroupId,
            actorSub
          })
        : false;
    }
    // Hide strictly invisible tripwire groups' detailed payloads from non-managers until completed
    const isCompleted = myProgress?.status === 'completed';
    if (serialized.visibility === 'hidden' && !canManage && !includeHidden && !isCompleted) {
      groups.push({
        ...serialized,
        onCompletePayload: {},
        myProgress,
        prerequisiteMet
      });
    } else {
      groups.push({ ...serialized, myProgress, prerequisiteMet });
    }
  }

  return {
    parcelId: roleCtx.parcel.parcelId,
    parcelVolume: extractParcelVolumeMetrics(roleCtx.parcel),
    role: roleCtx.role,
    canManage,
    groups,
    total: Number(totalRow?.cnt || groups.length),
    offset: cleanOffset,
    limit: cleanLimit
  };
}

/**
 * Paginated read of checkpoints inside a group, with optional `nearLat/nearLng/radiusM` spatial filter.
 * Honors `visibility = 'next_only'` and `'hidden'` for non-manager callers.
 */
export async function listCheckpoints(
  db,
  {
    groupId,
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    includeHidden = false,
    offset = 0,
    limit = 100,
    nearLat = null,
    nearLng = null,
    radiusM = null
  }
) {
  const cleanGroupId = String(groupId || '').trim();
  const groupRow = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanGroupId]
  );
  if (!groupRow) {
    throw new McpServiceError('Checkpoint group not found or disabled.', 404);
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: groupRow.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const canManage = Boolean(includeHidden) && (roleCtx.isLandholderPreDao || roleCtx.isDaoMember);
  const cleanOffset = Math.max(0, Math.floor(Number(offset || 0)));
  const cleanLimit = Math.max(1, Math.min(200, Math.floor(Number(limit || 100))));

  const where = ['group_id = ?', 'enabled = 1'];
  const params = /** @type {any[]} */ ([cleanGroupId]);

  const hasSpatial =
    nearLat !== null &&
    nearLat !== '' &&
    nearLat !== undefined &&
    nearLng !== null &&
    nearLng !== '' &&
    nearLng !== undefined &&
    radiusM !== null &&
    radiusM !== '' &&
    radiusM !== undefined &&
    Number.isFinite(Number(nearLat)) &&
    Number.isFinite(Number(nearLng)) &&
    Number(radiusM) > 0;

  if (hasSpatial) {
    const nLat = Number(nearLat);
    const nLng = Number(nearLng);
    const rad = Math.min(500, Math.max(1, Number(radiusM)));
    const dLat = rad / 111320;
    const dLng = rad / (111320 * Math.max(0.15, Math.cos((nLat * Math.PI) / 180)));
    where.push('cached_lat BETWEEN ? AND ?');
    where.push('cached_lng BETWEEN ? AND ?');
    params.push(nLat - dLat, nLat + dLat, nLng - dLng, nLng + dLng);
  }

  const whereSql = where.join(' AND ');
  const totalRow = await db.get(
    `SELECT COUNT(*) AS cnt FROM land_checkpoints WHERE ${whereSql}`,
    params
  );

  // Fetch caller's active/latest passed checkpoints
  let passedIds = new Set();
  if (roleCtx.actorSub) {
    const pRow = await db
      .get(
        `SELECT id, status FROM checkpoint_user_progress
         WHERE group_id = ? AND actor_sub = ?
         ORDER BY run_number DESC LIMIT 1`,
        [cleanGroupId, roleCtx.actorSub]
      )
      .catch(() => null);
    if (pRow && pRow.status !== 'expired') {
      const pRows = await db
        .all('SELECT checkpoint_id FROM checkpoint_passes WHERE progress_id = ?', [pRow.id])
        .catch(() => []);
      passedIds = new Set((pRows || []).map((r) => r.checkpoint_id));
    }
  }

  const rows = await db.all(
    `SELECT * FROM land_checkpoints WHERE ${whereSql} ORDER BY sort_order ASC, created_at ASC LIMIT ? OFFSET ?`,
    [...params, cleanLimit, cleanOffset]
  );

  let serialized = (rows || []).map((r) => ({
    ...serializeCheckpointRow(r),
    passed: passedIds.has(r.id)
  }));

  if (hasSpatial) {
    const nLat = Number(nearLat);
    const nLng = Number(nearLng);
    const rad = Math.min(500, Math.max(1, Number(radiusM)));
    serialized = serialized.filter(
      (cp) => haversineDistanceMeters(nLat, nLng, cp.cachedLat, cp.cachedLng) <= rad + cp.radiusM
    );
  }

  // Visibility filtering for non-managers
  let hiddenCount = 0;
  if (!canManage && groupRow.visibility === 'hidden') {
    const visibleOnly = serialized.filter((cp) => cp.passed);
    hiddenCount = serialized.length - visibleOnly.length;
    serialized = visibleOnly;
  } else if (!canManage && groupRow.visibility === 'next_only') {
    let sawNext = false;
    const filtered = [];
    for (const cp of serialized) {
      if (cp.passed) {
        filtered.push(cp);
      } else if (!sawNext) {
        sawNext = true;
        filtered.push({ ...cp, isNextTarget: true });
      } else {
        hiddenCount += 1;
      }
    }
    serialized = filtered;
  }

  return {
    group: serializeCheckpointGroupRow(groupRow),
    parcelVolume: extractParcelVolumeMetrics(roleCtx.parcel),
    checkpoints: serialized,
    hiddenCount,
    total: Number(totalRow?.cnt || serialized.length),
    offset: cleanOffset,
    limit: cleanLimit,
    hasMore: cleanOffset + (rows || []).length < Number(totalRow?.cnt || 0)
  };
}

/**
 * Returns caller's (or specified actor's, for managers) progress on a checkpoint group.
 */
export async function getCheckpointProgress(
  db,
  { groupId, user = null, actorSub = '', signerAddress = '', isAgentRequest = false, pairing = null }
) {
  const cleanGroupId = String(groupId || '').trim();
  const groupRow = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanGroupId]
  );
  if (!groupRow) {
    throw new McpServiceError('Checkpoint group not found or disabled.', 404);
  }
  const roleCtx = await resolveActorLandRole(db, {
    parcelId: groupRow.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const canInspectOthers = roleCtx.isLandholderPreDao || roleCtx.isDaoMember;
  const targetSub =
    actorSub && canInspectOthers ? String(actorSub).trim() : roleCtx.actorSub || '';

  let progress = null;
  let passedCheckpointIds = [];
  if (targetSub) {
    const pRow = await db
      .get(
        `SELECT * FROM checkpoint_user_progress
         WHERE group_id = ? AND actor_sub = ?
         ORDER BY run_number DESC LIMIT 1`,
        [cleanGroupId, targetSub]
      )
      .catch(() => null);
    if (pRow) {
      // Auto-mark expired if timed window elapsed while in_progress
      if (
        pRow.status === 'in_progress' &&
        pRow.expires_at &&
        Date.parse(pRow.expires_at) < Date.now()
      ) {
        const nowIso = new Date().toISOString();
        await db.run(
          "UPDATE checkpoint_user_progress SET status = 'expired', updated_at = ? WHERE id = ?",
          [nowIso, pRow.id]
        );
        pRow.status = 'expired';
      }
      const passRows = await db
        .all(
          'SELECT checkpoint_id FROM checkpoint_passes WHERE progress_id = ? ORDER BY crossed_at ASC',
          [pRow.id]
        )
        .catch(() => []);
      passedCheckpointIds = (passRows || []).map((r) => r.checkpoint_id);
      progress = serializeProgressRow(pRow, passedCheckpointIds);
    }
  }

  return {
    group: serializeCheckpointGroupRow(groupRow),
    progress,
    passedCheckpointIds,
    completedCount: Number(groupRow.completion_count || 0)
  };
}

/**
 * Resets a caller's active/expired run on a checkpoint group (or starts fresh run if repeatable).
 */
export async function resetCheckpointProgress(
  db,
  { groupId, user, isAgentRequest = false, pairing = null }
) {
  if (!user) throw new McpServiceError('Authentication required.', 401);
  const cleanGroupId = String(groupId || '').trim();
  const groupRow = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanGroupId]
  );
  if (!groupRow) throw new McpServiceError('Checkpoint group not found.', 404);

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: groupRow.parcel_id,
    user,
    isAgentRequest,
    pairing
  });
  const latest = await db.get(
    `SELECT * FROM checkpoint_user_progress
     WHERE group_id = ? AND actor_sub = ?
     ORDER BY run_number DESC LIMIT 1`,
    [cleanGroupId, roleCtx.actorSub]
  );
  if (!latest) {
    return { reset: true, groupId: cleanGroupId, runNumber: 0 };
  }
  const nowIso = new Date().toISOString();
  if (latest.status === 'in_progress') {
    await db.run(
      "UPDATE checkpoint_user_progress SET status = 'expired', updated_at = ? WHERE id = ?",
      [nowIso, latest.id]
    );
    return { reset: true, groupId: cleanGroupId, previousRunNumber: Number(latest.run_number) };
  }
  if (latest.status === 'completed' && !groupRow.repeatable) {
    throw new McpServiceError('This checkpoint course is one-time only and already completed.', 409, {
      code: 'CHECKPOINT_NOT_REPEATABLE'
    });
  }
  return { reset: true, groupId: cleanGroupId, previousRunNumber: Number(latest.run_number) };
}

/**
 * Atomically executes a checkpoint group's `on_complete_action_type` feature activation once per completed run.
 */
async function executeCheckpointActivation(
  db,
  { groupRow, progressRow, actorSub, user, isPreviewSim = false }
) {
  const actionType = String(groupRow.on_complete_action_type || 'notify');
  const targetId = String(groupRow.on_complete_target_id || '').trim();
  const payload = parseJsonSafe(groupRow.on_complete_payload_json, {});
  const nowIso = new Date().toISOString();

  /** @type {Record<string, any>} */
  const result = {
    actionType,
    targetId,
    executedAt: nowIso,
    previewSimulated: Boolean(isPreviewSim),
    message: String(payload.message || `All checkpoints cleared for "${groupRow.name}"!`)
  };

  if (actionType === 'fire_trigger' && targetId) {
    try {
      const fired = await fireTrigger(db, {
        triggerId: targetId,
        user: user || { id: actorSub },
        unlockSecret: String(payload.unlockSecret || ''),
        eventData: { source: 'checkpoint_group', groupId: groupRow.id, progressId: progressRow.id }
      });
      result.triggerFired = true;
      result.trigger = fired.trigger;
      result.outcome = fired.outcome;
    } catch (err) {
      result.triggerFired = false;
      result.triggerError = err?.message || 'Failed to fire target trigger.';
    }
  } else if (actionType === 'reveal_hidden_link') {
    const linkRow = targetId
      ? await db
          .get('SELECT * FROM entity_links WHERE id = ? AND enabled = 1', [targetId])
          .catch(() => null)
      : null;
    result.revealedLink = linkRow
      ? {
          id: linkRow.id,
          title: linkRow.title,
          linkType: linkRow.link_type,
          targetUrl: linkRow.target_url || '',
          targetParcelId: linkRow.target_parcel_id || '',
          previewUrl: linkRow.preview_url || '',
          fullResPolicy: linkRow.full_res_policy || 'creator_url'
        }
      : null;
  } else if (actionType === 'reveal_hidden_trigger') {
    const trigRow = targetId
      ? await db
          .get('SELECT id, name, trigger_type, action_type, description FROM land_triggers WHERE id = ? AND enabled = 1', [
            targetId
          ])
          .catch(() => null)
      : null;
    result.revealedTrigger = trigRow
      ? {
          id: trigRow.id,
          name: trigRow.name,
          triggerType: trigRow.trigger_type,
          actionType: trigRow.action_type,
          description: trigRow.description || ''
        }
      : null;
  } else if (actionType === 'open_link') {
    result.url = String(payload.url || payload.targetUrl || '');
    result.linkId = targetId;
  } else if (actionType === 'unlock_consensus_key') {
    const keyRow = targetId
      ? await db
          .get('SELECT id, name, required_cameras, session_window_sec, outcome_type FROM physical_key_objects WHERE id = ? AND enabled = 1', [
            targetId
          ])
          .catch(() => null)
      : null;
    result.armedConsensusKey = keyRow
      ? {
          id: keyRow.id,
          name: keyRow.name,
          requiredCameras: Number(keyRow.required_cameras || 2),
          sessionWindowSec: Number(keyRow.session_window_sec || 120),
          outcomeType: keyRow.outcome_type
        }
      : { id: targetId, armed: true };
  } else if (actionType === 'transport_viewport') {
    const destParcelId = targetId || String(payload.targetParcelId || '');
    if (destParcelId) {
      result.viewportTeleport = await resolveViewportTransport(db, {
        targetParcelId: destParcelId,
        sourceParcelId: groupRow.parcel_id
      }).catch(() => ({ targetParcelId: destParcelId }));
    }
  } else if (actionType === 'unlock_checkpoint_group') {
    const nextGroup = targetId
      ? await db
          .get('SELECT id, name, checkpoint_count, completion_mode FROM land_checkpoint_groups WHERE id = ? AND enabled = 1', [
            targetId
          ])
          .catch(() => null)
      : null;
    result.unlockedCheckpointGroup = nextGroup
      ? {
          id: nextGroup.id,
          name: nextGroup.name,
          checkpointCount: Number(nextGroup.checkpoint_count || 0),
          completionMode: nextGroup.completion_mode
        }
      : { id: targetId, unlocked: true };
  } else if (actionType === 'reward') {
    const requestedEth = Math.max(0, Number(payload.rewardAmountEth || 0) || 0);
    // Remote preview simulator is strictly blocked from issuing Faucet ETH rewards
    const grantFaucet = !isPreviewSim && groupRow.presence_mode !== 'allow_remote_preview' && requestedEth > 0;
    result.reward = {
      badgeLabel: String(payload.badgeLabel || payload.rewardLabel || `${groupRow.name} Finisher`),
      rewardAmountEth: grantFaucet ? requestedEth : 0,
      faucetBlockedReason:
        !grantFaucet && requestedEth > 0 ? 'preview_mode_faucet_disabled' : '',
      grantedAt: nowIso
    };
  } else if (actionType === 'webhook_event') {
    result.webhookEvent = {
      eventName: String(payload.eventName || 'checkpoint_group_completed'),
      groupId: groupRow.id,
      parcelId: groupRow.parcel_id,
      queuedAt: nowIso
    };
  } else if (actionType === 'custom') {
    result.customPayload = payload;
  }

  // Also reveal any additional hidden link explicitly bound via `payload.revealLinkId`
  if (payload.revealLinkId && actionType !== 'reveal_hidden_link') {
    const extraLink = await db
      .get('SELECT id, title, link_type, target_url, preview_url FROM entity_links WHERE id = ? AND enabled = 1', [
        String(payload.revealLinkId)
      ])
      .catch(() => null);
    if (extraLink) result.extraRevealedLink = extraLink;
  }

  if (!isPreviewSim && actorSub) {
    await createNotification(db, {
      userSub: actorSub,
      category: 'land_activity',
      severity: 'info',
      title: `Checkpoints Cleared: ${groupRow.name}`,
      message: result.message,
      parcelId: groupRow.parcel_id,
      actionType: 'open_land',
      actionLabel: 'Open Land',
      meta: {
        groupId: groupRow.id,
        progressId: progressRow.id,
        actionType,
        targetId
      },
      dedupeKey: `checkpoint_complete_${progressRow.id}`
    }).catch(() => {});
  }

  return result;
}

/**
 * Verifies one or more device pose/GPS samples against a checkpoint group, records newly passed
 * checkpoints (with line-segment crossing, replay-nonce protection, sequence/dwell/window/speed guards),
 * and atomically activates the target feature once `passed_count >= required_count`.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   groupId: string,
 *   user: any,
 *   samples?: Array<Record<string, any>>,
 *   lat?: number,
 *   lng?: number,
 *   dx?: number,
 *   dy?: number,
 *   dz?: number,
 *   prevLat?: number,
 *   prevLng?: number,
 *   prevDx?: number,
 *   prevDy?: number,
 *   prevDz?: number,
 *   accuracyM?: number,
 *   dwellMs?: number,
 *   detectionSource?: string,
 *   passNonce?: string,
 *   sampledAt?: string,
 *   isAgentRequest?: boolean,
 *   pairing?: any,
 *   signerAddress?: string
 * }} params
 */
export async function recordCheckpointCrossing(
  db,
  {
    groupId,
    user,
    samples = undefined,
    lat = undefined,
    lng = undefined,
    dx = undefined,
    dy = undefined,
    dz = undefined,
    prevLat = undefined,
    prevLng = undefined,
    prevDx = undefined,
    prevDy = undefined,
    prevDz = undefined,
    accuracyM = 5,
    dwellMs = 0,
    detectionSource = 'gps',
    passNonce = '',
    sampledAt = '',
    isAgentRequest = false,
    pairing = null,
    signerAddress = ''
  }
) {
  if (!user) {
    throw new McpServiceError('Authentication required to record checkpoint crossings.', 401);
  }

  const cleanGroupId = String(groupId || '').trim();
  const groupRow = await db.get(
    'SELECT * FROM land_checkpoint_groups WHERE id = ? AND enabled = 1',
    [cleanGroupId]
  );
  if (!groupRow) {
    throw new McpServiceError('Checkpoint group not found or disabled.', 404, {
      code: 'CHECKPOINT_GROUP_NOT_FOUND'
    });
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: groupRow.parcel_id,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  const payloadMeta = parseJsonSafe(groupRow.on_complete_payload_json, {});
  const isFaucetReward =
    groupRow.on_complete_action_type === 'reward' && Number(payloadMeta.rewardAmountEth || 0) > 0;
  if (roleCtx.isAgent && (isFaucetReward || groupRow.on_complete_action_type === 'unlock_consensus_key')) {
    throw new McpServiceError(
      'AI agent tokens cannot claim human physical-device checkpoint Faucet or Physical Consensus Key rewards.',
      403,
      { code: 'AGENT_PHYSICAL_CHECKPOINT_FORBIDDEN' }
    );
  }

  // Prerequisite stage-chaining guard
  if (groupRow.required_prerequisite_group_id) {
    const prereqDone = await hasActorCompletedCheckpointGroup(db, {
      groupId: groupRow.required_prerequisite_group_id,
      actorSub: roleCtx.actorSub
    });
    if (!prereqDone) {
      throw new McpServiceError(
        `Complete prerequisite checkpoint group ${groupRow.required_prerequisite_group_id} first.`,
        403,
        {
          code: 'CHECKPOINT_PREREQUISITE_LOCKED',
          requiredPrerequisiteGroupId: groupRow.required_prerequisite_group_id
        }
      );
    }
  }

  const volume = extractParcelVolumeMetrics(roleCtx.parcel);
  const rawSamples =
    Array.isArray(samples) && samples.length > 0
      ? samples
      : [
          {
            lat,
            lng,
            dx,
            dy,
            dz,
            accuracyM,
            dwellMs,
            detectionSource,
            passNonce,
            sampledAt
          }
        ];

  if (rawSamples.length > MAX_CROSS_SAMPLES_PER_REQUEST) {
    throw new McpServiceError(
      `At most ${MAX_CROSS_SAMPLES_PER_REQUEST} samples are allowed per crossing request.`,
      400
    );
  }

  const isManager = roleCtx.isLandholderPreDao || roleCtx.isDaoMember;
  let anyPreviewSim = false;

  /** @param {Record<string, any>} s */
  const normalizePoint = (s) => {
    const srcRaw = String(s.detectionSource ?? s.detection_source ?? detectionSource ?? 'gps')
      .trim()
      .toLowerCase();
    const src = CHECKPOINT_DETECTION_SOURCES.includes(srcRaw) ? srcRaw : 'gps';

    if (src === 'preview_sim') {
      if (!isManager && groupRow.presence_mode !== 'allow_remote_preview') {
        throw new McpServiceError(
          'preview_sim test walk is restricted to Landholders/DAO managers or allow_remote_preview groups.',
          403,
          { code: 'CHECKPOINT_PREVIEW_FORBIDDEN' }
        );
      }
      anyPreviewSim = true;
    }

    if (
      groupRow.presence_mode === 'ar_calibrated_strict' &&
      src !== 'ar_pose' &&
      src !== 'webxr' &&
      !(src === 'preview_sim' && isManager)
    ) {
      throw new McpServiceError(
        'This checkpoint group requires a calibrated AR or WebXR pose (`ar_calibrated_strict`).',
        403,
        { code: 'CHECKPOINT_STRICT_AR_REQUIRED' }
      );
    }

    let local;
    if (
      s.dx !== undefined &&
      s.dx !== null &&
      s.dz !== undefined &&
      s.dz !== null &&
      Number.isFinite(Number(s.dx)) &&
      Number.isFinite(Number(s.dz))
    ) {
      local = {
        dx: Number(s.dx),
        dy: Number.isFinite(Number(s.dy)) ? Number(s.dy) : 0,
        dz: Number(s.dz)
      };
    } else if (
      s.lat !== undefined &&
      s.lat !== null &&
      s.lng !== undefined &&
      s.lng !== null &&
      Number.isFinite(Number(s.lat)) &&
      Number.isFinite(Number(s.lng))
    ) {
      local = geoToParcelLocalPoint(
        { lat: Number(s.lat), lng: Number(s.lng), dy: s.dy, altitudeM: s.altitudeM },
        volume
      );
    } else {
      throw new McpServiceError(
        'Each crossing sample requires either (dx, dz) local meters or (lat, lng) coordinates.',
        400
      );
    }

    const acc = Math.max(0, Number(s.accuracyM ?? s.accuracy ?? accuracyM ?? 0) || 0);
    const dwell = Math.max(0, Math.floor(Number(s.dwellMs ?? s.dwell_ms ?? dwellMs ?? 0) || 0));
    const tsIso = s.sampledAt && Number.isFinite(Date.parse(s.sampledAt))
      ? new Date(Date.parse(s.sampledAt)).toISOString()
      : new Date().toISOString();
    const nonce = String(s.passNonce ?? s.pass_nonce ?? '').trim().slice(0, 96);

    return {
      dx: local.dx,
      dy: local.dy,
      dz: local.dz,
      accuracyM: acc,
      dwellMs: dwell,
      detectionSource: src,
      sampledAt: tsIso,
      passNonce: nonce
    };
  };

  const normalizedSamples = rawSamples.map(normalizePoint);

  // Explicit initial previous point (optional)
  let explicitPrev = null;
  if (
    prevDx !== undefined &&
    prevDz !== undefined &&
    Number.isFinite(Number(prevDx)) &&
    Number.isFinite(Number(prevDz))
  ) {
    explicitPrev = {
      dx: Number(prevDx),
      dy: Number.isFinite(Number(prevDy)) ? Number(prevDy) : normalizedSamples[0].dy,
      dz: Number(prevDz)
    };
  } else if (
    prevLat !== undefined &&
    prevLng !== undefined &&
    Number.isFinite(Number(prevLat)) &&
    Number.isFinite(Number(prevLng))
  ) {
    explicitPrev = geoToParcelLocalPoint({ lat: Number(prevLat), lng: Number(prevLng) }, volume);
  }

  // Ensure explicit nonces aren't replayed before mutating state
  for (const s of normalizedSamples) {
    if (s.passNonce) {
      const replay = await db
        .get('SELECT id FROM checkpoint_passes WHERE pass_nonce = ?', [s.passNonce])
        .catch(() => null);
      if (replay) {
        throw new McpServiceError('Checkpoint passNonce has already been used (replay rejected).', 409, {
          code: 'CHECKPOINT_NONCE_REPLAY'
        });
      }
    }
  }

  // Load enabled checkpoints for this group
  const cpRows = await db.all(
    'SELECT * FROM land_checkpoints WHERE group_id = ? AND enabled = 1 ORDER BY sort_order ASC, created_at ASC',
    [cleanGroupId]
  );
  if (!cpRows || cpRows.length === 0) {
    throw new McpServiceError('Checkpoint group has no enabled checkpoints yet.', 400, {
      code: 'CHECKPOINT_GROUP_EMPTY'
    });
  }

  const requiredCount =
    groupRow.completion_mode === 'k_of_n' && Number(groupRow.required_count || 0) > 0
      ? Math.min(Number(groupRow.required_count), cpRows.length)
      : cpRows.length;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  // Resolve or initialize the caller's active progress run
  let progressRow = await db.get(
    `SELECT * FROM checkpoint_user_progress
     WHERE group_id = ? AND actor_sub = ?
     ORDER BY run_number DESC LIMIT 1`,
    [cleanGroupId, roleCtx.actorSub]
  );

  let runExpired = false;
  if (progressRow && progressRow.status === 'in_progress' && progressRow.expires_at) {
    if (Date.parse(progressRow.expires_at) < nowMs) {
      await db.run(
        "UPDATE checkpoint_user_progress SET status = 'expired', updated_at = ? WHERE id = ?",
        [nowIso, progressRow.id]
      );
      progressRow.status = 'expired';
      runExpired = true;
    }
  }

  if (progressRow && progressRow.status === 'completed') {
    if (!groupRow.repeatable) {
      const existingPasses = await db.all(
        'SELECT checkpoint_id FROM checkpoint_passes WHERE progress_id = ? ORDER BY crossed_at ASC',
        [progressRow.id]
      );
      return {
        alreadyCompleted: true,
        completedNow: false,
        newlyPassed: [],
        rejected: [],
        progress: serializeProgressRow(
          progressRow,
          (existingPasses || []).map((r) => r.checkpoint_id)
        ),
        activationResult: parseJsonSafe(progressRow.activation_result_json, {})
      };
    }
    const cdSec = Number(groupRow.cooldown_sec || 0);
    if (cdSec > 0 && progressRow.completed_at) {
      const elapsedMs = nowMs - Date.parse(progressRow.completed_at);
      if (Number.isFinite(elapsedMs) && elapsedMs < cdSec * 1000) {
        const retryAfterSec = Math.ceil((cdSec * 1000 - elapsedMs) / 1000);
        throw new McpServiceError(
          `Course is cooling down before the next repeat run (${retryAfterSec}s remaining).`,
          429,
          { code: 'CHECKPOINT_COOLDOWN', retryAfterSec }
        );
      }
    }
  }

  if (!progressRow || progressRow.status !== 'in_progress') {
    const nextRun = progressRow ? Number(progressRow.run_number || 0) + 1 : 1;
    const progressId = generateFrameworkId('cpr');
    const resetSec = Number(groupRow.reset_window_sec || 0);
    const expiresAt = resetSec > 0 ? new Date(nowMs + resetSec * 1000).toISOString() : '';
    await db.run(
      `INSERT INTO checkpoint_user_progress (
        id, group_id, parcel_id, actor_sub, run_number,
        passed_count, required_count, status, started_at, expires_at,
        completed_at, last_dx, last_dy, last_dz, last_sample_at,
        activation_executed, activation_result_json, completion_proof_hash, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, 'in_progress', ?, ?, '', NULL, NULL, NULL, '', 0, '{}', '', ?)`,
      [
        progressId,
        cleanGroupId,
        groupRow.parcel_id,
        roleCtx.actorSub,
        nextRun,
        requiredCount,
        nowIso,
        expiresAt,
        nowIso
      ]
    );
    progressRow = await db.get('SELECT * FROM checkpoint_user_progress WHERE id = ?', [progressId]);
  } else if (Number(progressRow.required_count) !== requiredCount) {
    await db.run(
      'UPDATE checkpoint_user_progress SET required_count = ?, updated_at = ? WHERE id = ?',
      [requiredCount, nowIso, progressRow.id]
    );
    progressRow.required_count = requiredCount;
  }

  // Anti-teleport speed check between stored previous sample and incoming samples
  const maxSpeedMps = Number(groupRow.max_speed_mps ?? 15.0);
  if (maxSpeedMps > 0 && !anyPreviewSim) {
    let refX = progressRow.last_dx;
    let refZ = progressRow.last_dz;
    let refMs = progressRow.last_sample_at ? Date.parse(progressRow.last_sample_at) : 0;

    for (const s of normalizedSamples) {
      const sMs = Date.parse(s.sampledAt) || nowMs;
      if (refX !== null && refX !== undefined && refZ !== null && refZ !== undefined && refMs > 0) {
        const dtSec = Math.max(0.05, (sMs - refMs) / 1000);
        const distM = Math.hypot(s.dx - Number(refX), s.dz - Number(refZ));
        const allowedJump = maxSpeedMps * dtSec + Math.min(s.accuracyM, 8) + 2.0;
        if (distM > allowedJump) {
          throw new McpServiceError(
            `Movement speed sanity check failed (${(distM / dtSec).toFixed(1)} m/s exceeds ${maxSpeedMps} m/s limit).`,
            422,
            {
              code: 'CHECKPOINT_SPEED_EXCEEDED',
              distanceM: Math.round(distM * 10) / 10,
              dtSec: Math.round(dtSec * 100) / 100,
              maxSpeedMps
            }
          );
        }
      }
      refX = s.dx;
      refZ = s.dz;
      refMs = sMs;
    }
  }

  const initialPrevPoint =
    explicitPrev ||
    (progressRow.last_dx !== null &&
    progressRow.last_dx !== undefined &&
    progressRow.last_dz !== null &&
    progressRow.last_dz !== undefined
      ? {
          dx: Number(progressRow.last_dx),
          dy: Number(progressRow.last_dy ?? 0),
          dz: Number(progressRow.last_dz)
        }
      : null);

  // Evaluate pure geometry segment intersections
  const { hits, wrongDirections } = evaluateBatchCrossing(normalizedSamples, cpRows, {
    initialPrevPoint
  });

  const existingPassRows = await db.all(
    'SELECT checkpoint_id FROM checkpoint_passes WHERE progress_id = ? ORDER BY crossed_at ASC',
    [progressRow.id]
  );
  const passedSet = new Set((existingPassRows || []).map((r) => r.checkpoint_id));
  const orderedIds = cpRows.map((c) => c.id);

  const newlyPassed = [];
  /** @type {Array<Record<string, any>>} */
  const rejected = wrongDirections.map((w) => ({
    checkpointId: w.checkpointId,
    label: w.label,
    reason: 'wrong_direction'
  }));
  const usedNoncesThisCall = new Set();

  for (const hit of hits) {
    const cp = hit.checkpoint;
    if (passedSet.has(cp.id)) continue;

    const sample = hit.sample;
    const isCalibrated =
      sample.detectionSource === 'ar_pose' ||
      sample.detectionSource === 'webxr' ||
      sample.detectionSource === 'preview_sim';

    // Reject coarse GPS readings (> 25m accuracy) on tight checkpoints (< 3m span) unless calibrated AR
    const zoneSpan =
      cp.shape === 'cylinder' || cp.shape === 'sphere'
        ? Number(cp.radius_m || 2)
        : Math.min(Number(cp.width_m || 2.5), Number(cp.depth_m || 2.5));
    if (!isCalibrated && zoneSpan < 3.0 && sample.accuracyM > MAX_COARSE_GPS_ACCURACY_M) {
      rejected.push({
        checkpointId: cp.id,
        label: cp.label,
        reason: 'coarse_gps_accuracy',
        accuracyM: sample.accuracyM,
        maxAllowedAccuracyM: MAX_COARSE_GPS_ACCURACY_M
      });
      continue;
    }

    // Enforce dwell hold duration if configured
    const reqDwell = Number(cp.dwell_ms || 0);
    if (reqDwell > 0 && sample.dwellMs < reqDwell) {
      rejected.push({
        checkpointId: cp.id,
        label: cp.label,
        reason: 'dwell_incomplete',
        dwellMs: sample.dwellMs,
        requiredDwellMs: reqDwell
      });
      continue;
    }

    // Enforce strict sequential order for `all_ordered`
    if (groupRow.completion_mode === 'all_ordered') {
      const nextExpectedId = orderedIds.find((id) => !passedSet.has(id));
      if (cp.id !== nextExpectedId) {
        rejected.push({
          checkpointId: cp.id,
          label: cp.label,
          reason: 'out_of_order',
          expectedCheckpointId: nextExpectedId || ''
        });
        continue;
      }
    }

    // Build unique pass_nonce (append checkpoint id if one sample crosses multiple gates at once)
    let passNonceFinal = sample.passNonce
      ? usedNoncesThisCall.has(sample.passNonce)
        ? `${sample.passNonce}:${cp.id}`
        : sample.passNonce
      : generateFrameworkId('cpn');
    usedNoncesThisCall.add(sample.passNonce || passNonceFinal);

    const passId = generateFrameworkId('cpa');
    const sourceTag =
      initialPrevPoint || hit.sampleIndex > 0
        ? sample.detectionSource === 'gps'
          ? 'segment_cross'
          : sample.detectionSource
        : sample.detectionSource;

    try {
      await db.run(
        `INSERT INTO checkpoint_passes (
          id, progress_id, group_id, checkpoint_id, parcel_id, actor_sub,
          pass_nonce, detection_source, accuracy_m, dwell_ms, crossed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          passId,
          progressRow.id,
          cleanGroupId,
          cp.id,
          groupRow.parcel_id,
          roleCtx.actorSub,
          passNonceFinal,
          sourceTag,
          sample.accuracyM,
          sample.dwellMs,
          sample.sampledAt
        ]
      );
    } catch {
      // Unique constraint race (duplicate checkpoint pass or nonce) — skip safely
      continue;
    }

    passedSet.add(cp.id);
    await db.run('UPDATE land_checkpoints SET pass_count = pass_count + 1, updated_at = ? WHERE id = ?', [
      nowIso,
      cp.id
    ]);
    newlyPassed.push({
      id: cp.id,
      label: cp.label,
      sortOrder: Number(cp.sort_order || 0),
      shape: cp.shape,
      onPassMessage: cp.on_pass_message || `Passed ${cp.label}!`,
      onPassHapticMs: Number(cp.on_pass_haptic_ms ?? 22),
      detectionSource: sourceTag,
      crossedAt: sample.sampledAt
    });
  }

  // Persist last seen *trusted* position (never anchor future segments on coarse uncalibrated GPS > 25m)
  const trustedSamples = normalizedSamples.filter((s) => {
    const cal =
      s.detectionSource === 'ar_pose' ||
      s.detectionSource === 'webxr' ||
      s.detectionSource === 'preview_sim';
    return cal || s.accuracyM <= MAX_COARSE_GPS_ACCURACY_M;
  });
  const lastTrusted = trustedSamples.length > 0 ? trustedSamples[trustedSamples.length - 1] : null;
  const passedCount = passedSet.size;
  if (lastTrusted) {
    await db.run(
      `UPDATE checkpoint_user_progress
       SET passed_count = ?, last_dx = ?, last_dy = ?, last_dz = ?, last_sample_at = ?, updated_at = ?
       WHERE id = ?`,
      [
        passedCount,
        lastTrusted.dx,
        lastTrusted.dy,
        lastTrusted.dz,
        lastTrusted.sampledAt,
        nowIso,
        progressRow.id
      ]
    );
  } else {
    await db.run(
      'UPDATE checkpoint_user_progress SET passed_count = ?, updated_at = ? WHERE id = ?',
      [passedCount, nowIso, progressRow.id]
    );
  }

  // Atomic gate completion check (`activation_executed = 0 -> 1` prevents double-firing rewards!)
  let completedNow = false;
  let activationResult = null;
  if (passedCount >= requiredCount) {
    const proofHash = await sha256Hex(
      `spray-checkpoint-complete:${cleanGroupId}:${progressRow.id}:${roleCtx.actorSub}:${Array.from(passedSet).sort().join(',')}:${nowIso}`
    );
    const claimRes = await db.run(
      `UPDATE checkpoint_user_progress
       SET status = 'completed',
           completed_at = ?,
           activation_executed = 1,
           completion_proof_hash = ?,
           updated_at = ?
       WHERE id = ? AND activation_executed = 0`,
      [nowIso, proofHash, nowIso, progressRow.id]
    );
    const changes = Number(claimRes?.changes ?? claimRes?.meta?.changes ?? 1);
    if (changes > 0) {
      completedNow = true;
      activationResult = await executeCheckpointActivation(db, {
        groupRow,
        progressRow,
        actorSub: roleCtx.actorSub,
        user,
        isPreviewSim: anyPreviewSim
      });
      await db.run(
        'UPDATE checkpoint_user_progress SET activation_result_json = ?, updated_at = ? WHERE id = ?',
        [JSON.stringify(activationResult || {}), nowIso, progressRow.id]
      );
      await db.run(
        'UPDATE land_checkpoint_groups SET completion_count = completion_count + 1, updated_at = ? WHERE id = ?',
        [nowIso, cleanGroupId]
      );
    }
  }

  const finalProgressRow = await db.get('SELECT * FROM checkpoint_user_progress WHERE id = ?', [
    progressRow.id
  ]);
  const nextCheckpointRow = cpRows.find((c) => !passedSet.has(c.id)) || null;

  return {
    alreadyCompleted: false,
    runExpiredAndRestarted: runExpired,
    completedNow,
    newlyPassed,
    rejected,
    passedCount,
    requiredCount,
    nextCheckpoint: nextCheckpointRow ? serializeCheckpointRow(nextCheckpointRow) : null,
    progress: serializeProgressRow(finalProgressRow, Array.from(passedSet)),
    activationResult:
      activationResult || parseJsonSafe(finalProgressRow?.activation_result_json, {})
  };
}
