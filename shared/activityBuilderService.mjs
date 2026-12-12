// @ts-check
/**
 * SPRAY.LAND Framework Layer 4 — Declarative Activity / Game / Experience Builder Core.
 *
 * Composes core primitives (Triggers, Links, Transport, Physical Object Consensus Keys, Rewards)
 * plus typed `physicsMeta` and `handInteraction` schema hooks (User Decision A3) into portable,
 * swappable-Interface JSON definitions (`spray-activity-v1`) usable by both humans and AI Agents.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { sanitizeAndValidateText } from './textGuard.mjs';
import { computeScaledTimerSec } from './activityDemoSpecs.mjs';
import {
  McpServiceError,
  hashPayloadCanonical,
  normalizeParcelId
} from './mcp/helpers.mjs';
import {
  generateFrameworkId,
  requireExistingParcel,
  requiresPairedHumanPreApproval,
  resolveActorLandRole
} from './frameworkPermissions.mjs';
import {
  TRIGGER_TYPES,
  TRIGGER_ACTION_TYPES,
  insertTriggerRecord,
  validateTriggerInput
} from './triggerService.mjs';
import {
  LINK_TYPES,
  LINK_DIRECTIONS,
  LINK_FULL_RES_POLICIES,
  insertLinkRecord,
  validateLinkInput
} from './linkService.mjs';
import {
  DEFAULT_FEATURE_PERSISTENCE_POLICY,
  FEATURE_PERSISTENCE_POLICIES,
  TRANSPORT_KINDS
} from './transportService.mjs';
import {
  DEFAULT_REQUIRED_CAMERAS,
  PHYSICAL_KEY_OUTCOME_TYPES,
  insertPhysicalKeyRecord,
  validatePhysicalKeyInput
} from './consensusKeyService.mjs';
import { createProposal } from './proposalQueueService.mjs';
import {
  CHECKPOINT_ACTION_TYPES,
  CHECKPOINT_COMPLETION_MODES,
  CHECKPOINT_PRESENCE_MODES,
  CHECKPOINT_SHAPES,
  CHECKPOINT_VISIBILITIES,
  MAX_CHECKPOINTS_PER_BATCH,
  OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS,
  checkAndTrackExternalOpenDirectAllowance,
  extractParcelVolumeMetrics,
  insertCheckpointGroupRecord,
  recordExternalOpenDirectContribution,
  validateCheckpointGroupInput,
  validateSingleCheckpointInput
} from './checkpointService.mjs';
import { recordUserActionEvent } from './adminSecurity.mjs';

export const ACTIVITY_SCHEMA_VERSION = 'spray-activity-v1';

export const ACTIVITY_CATEGORIES = Object.freeze([
  'discovery',
  'collection',
  'transport',
  'chat_unlock',
  'collaborative_build',
  'consensus_key',
  'physics_blueprint',
  'checkpoint_course',
  'custom'
]);

export const ACTIVITY_DIFFICULTIES = Object.freeze(['simple', 'medium', 'advanced']);

export const HAND_INTERACTION_MODES = Object.freeze([
  'none',
  'tap_impulse',
  'grab',
  'push',
  'gesture_wave',
  'pinch_scale'
]);

export const ACTIVITY_REWARD_TYPES = Object.freeze([
  'badge',
  'faucet_token',
  'unlock_hidden',
  'treasury_grant',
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

function slugifyTitle(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * Normalizes typed hand/physics hooks (User Decision A3: typed schema hooks for current & post-v1 WebXR).
 * @param {any} rawPhysics
 * @param {any} rawHand
 */
export function normalizePhysicsAndHandHooks(rawPhysics = {}, rawHand = {}) {
  const p = rawPhysics && typeof rawPhysics === 'object' ? rawPhysics : {};
  const h = rawHand && typeof rawHand === 'object' ? rawHand : {};
  const rawMode = String(h.interactionMode || p.interactionMode || 'none').trim().toLowerCase();
  const interactionMode = HAND_INTERACTION_MODES.includes(rawMode) ? rawMode : 'none';

  return {
    physicsMeta: {
      gravityEnabled: Boolean(p.gravityEnabled),
      massKg: Math.max(0, Math.min(10000, Number(p.massKg ?? 1) || 0)),
      restitution: Math.max(0, Math.min(1, Number(p.restitution ?? 0.35) || 0)),
      snapSurface: String(p.snapSurface || 'ground').slice(0, 32),
      collisionMode: ['box', 'sphere', 'none'].includes(String(p.collisionMode || '').toLowerCase())
        ? String(p.collisionMode).toLowerCase()
        : 'box',
      notes: String(p.notes || '').slice(0, 240)
    },
    handInteraction: {
      interactionMode,
      twoHanded: Boolean(h.twoHanded),
      hapticPulseMs: Math.max(0, Math.min(200, Math.round(Number(h.hapticPulseMs ?? 20) || 0))),
      webxrTarget: 'post-v1',
      fallbackInput: String(h.fallbackInput || 'tap_or_drag').slice(0, 40)
    }
  };
}

/**
 * Validates a declarative `spray-activity-v1` JSON definition without writing to the database.
 * Usable both standalone (`validate_activity` MCP tool / visual builder live check) and before creation.
 *
 * @param {Record<string, any>} rawDef
 */
export function validateActivityDefinition(rawDef = {}) {
  const errors = [];
  if (!rawDef || typeof rawDef !== 'object' || Array.isArray(rawDef)) {
    return {
      valid: false,
      errors: ['Activity definition must be a JSON object.'],
      normalized: null,
      stats: null,
      definitionHash: ''
    };
  }

  const titleCheck = sanitizeAndValidateText(rawDef.title, {
    fieldLabel: 'Activity title',
    minLen: 2,
    maxLen: 90,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!titleCheck.ok) errors.push(titleCheck.error);

  let cleanDescription = '';
  if (rawDef.description && String(rawDef.description).trim()) {
    const descCheck = sanitizeAndValidateText(rawDef.description, {
      fieldLabel: 'Activity description',
      minLen: 1,
      maxLen: 500,
      singleLine: false,
      allowEmpty: true,
      allowUrls: false
    });
    if (!descCheck.ok) errors.push(descCheck.error);
    else cleanDescription = descCheck.value;
  }

  const rawCategory = String(rawDef.category || 'discovery').trim().toLowerCase();
  const category = ACTIVITY_CATEGORIES.includes(rawCategory) ? rawCategory : 'custom';

  const rawDifficulty = String(rawDef.difficulty || 'simple').trim().toLowerCase();
  const difficulty = ACTIVITY_DIFFICULTIES.includes(rawDifficulty) ? rawDifficulty : 'simple';

  // Validate triggers[]
  const rawTriggers = Array.isArray(rawDef.triggers) ? rawDef.triggers : [];
  if (rawTriggers.length > 40) errors.push('An Activity may define at most 40 triggers.');
  const triggers = [];
  for (let i = 0; i < Math.min(40, rawTriggers.length); i += 1) {
    const t = rawTriggers[i] || {};
    const tType = String(t.triggerType || 'press_tap').trim().toLowerCase();
    if (!TRIGGER_TYPES.includes(tType)) {
      errors.push(`triggers[${i}].triggerType "${t.triggerType}" is invalid.`);
    }
    const aType = String(t.actionType || 'notify').trim().toLowerCase();
    if (!TRIGGER_ACTION_TYPES.includes(aType)) {
      errors.push(`triggers[${i}].actionType "${t.actionType}" is invalid.`);
    }
    const tName = String(t.name || `Trigger ${i + 1}`).trim().slice(0, 80);
    if (tName.length < 2) errors.push(`triggers[${i}].name must be at least 2 characters.`);
    const offsetN = Number(t.offsetNorthM ?? 0);
    const offsetE = Number(t.offsetEastM ?? 0);
    triggers.push({
      name: tName,
      description: String(t.description || '').slice(0, 240),
      triggerType: TRIGGER_TYPES.includes(tType) ? tType : 'press_tap',
      targetType: String(t.targetType || 'land') === 'sculpture' ? 'sculpture' : 'land',
      sculptureId: String(t.sculptureId || '').trim(),
      isHidden: Boolean(t.isHidden),
      unlockMode: String(t.unlockMode || (t.isHidden ? 'chat_command' : 'none')),
      unlockSecret: String(t.unlockSecret || '').slice(0, 64),
      unlockHint: String(t.unlockHint || '').slice(0, 140),
      chatCommand: String(t.chatCommand || '').slice(0, 64),
      proximityRadiusM: Math.max(0.5, Math.min(50, Number(t.proximityRadiusM ?? 6) || 6)),
      offsetNorthM: Number.isFinite(offsetN) ? Math.max(-50, Math.min(50, Number(offsetN.toFixed(2)))) : 0,
      offsetEastM: Number.isFinite(offsetE) ? Math.max(-50, Math.min(50, Number(offsetE.toFixed(2)))) : 0,
      ...(t.surfaceAttachment && typeof t.surfaceAttachment === 'object' ? { surfaceAttachment: t.surfaceAttachment } : {}),
      actionType: TRIGGER_ACTION_TYPES.includes(aType) ? aType : 'notify',
      actionPayload: t.actionPayload && typeof t.actionPayload === 'object' ? t.actionPayload : {},
      physicsMeta: t.physicsMeta && typeof t.physicsMeta === 'object' ? t.physicsMeta : {}
    });
  }

  // Validate links[]
  const rawLinks = Array.isArray(rawDef.links) ? rawDef.links : [];
  if (rawLinks.length > 20) errors.push('An Activity may define at most 20 links.');
  const links = [];
  for (let i = 0; i < Math.min(20, rawLinks.length); i += 1) {
    const l = rawLinks[i] || {};
    const lType = String(l.linkType || 'web').trim().toLowerCase();
    if (!LINK_TYPES.includes(lType)) {
      errors.push(`links[${i}].linkType "${l.linkType}" is invalid.`);
    }
    const dir = String(l.direction || 'bidirectional').trim().toLowerCase();
    const policy = String(l.fullResPolicy || 'creator_url').trim().toLowerCase();
    links.push({
      title: String(l.title || `Link ${i + 1}`).trim().slice(0, 80),
      description: String(l.description || '').slice(0, 240),
      linkType: LINK_TYPES.includes(lType) ? lType : 'web',
      direction: LINK_DIRECTIONS.includes(dir) ? dir : 'bidirectional',
      entityType: String(l.entityType || 'land') === 'sculpture' ? 'sculpture' : 'land',
      sculptureId: String(l.sculptureId || '').trim(),
      targetUrl: String(l.targetUrl || '').trim().slice(0, 500),
      targetParcelId: String(l.targetParcelId || '').trim().toUpperCase(),
      isHidden: Boolean(l.isHidden),
      ...(Number.isInteger(Number(l.unlockTriggerIndex)) && Number(l.unlockTriggerIndex) >= 0
        ? { unlockTriggerIndex: Number(l.unlockTriggerIndex) }
        : {}),
      fullResPolicy: LINK_FULL_RES_POLICIES.includes(policy) ? policy : 'creator_url',
      fullResUrl: String(l.fullResUrl || '').trim().slice(0, 500),
      surfaceAttachment: l.surfaceAttachment && typeof l.surfaceAttachment === 'object' ? l.surfaceAttachment : {}
    });
  }

  // Validate transports[]
  const rawTransports = Array.isArray(rawDef.transports) ? rawDef.transports : [];
  if (rawTransports.length > 10) errors.push('An Activity may define at most 10 transports.');
  const transports = [];
  for (let i = 0; i < Math.min(10, rawTransports.length); i += 1) {
    const tr = rawTransports[i] || {};
    const kind = String(tr.transportKind || 'viewport').trim().toLowerCase();
    if (!TRANSPORT_KINDS.includes(kind)) {
      errors.push(`transports[${i}].transportKind "${tr.transportKind}" must be viewport or entity.`);
    }
    const persistence = String(tr.featurePersistencePolicy || DEFAULT_FEATURE_PERSISTENCE_POLICY)
      .trim()
      .toLowerCase();
    transports.push({
      label: String(tr.label || `Transport ${i + 1}`).trim().slice(0, 80),
      transportKind: TRANSPORT_KINDS.includes(kind) ? kind : 'viewport',
      targetParcelId: String(tr.targetParcelId || '').trim().toUpperCase(),
      sculptureId: String(tr.sculptureId || '').trim(),
      featurePersistencePolicy: FEATURE_PERSISTENCE_POLICIES.includes(persistence)
        ? persistence
        : DEFAULT_FEATURE_PERSISTENCE_POLICY
    });
  }

  // Validate consensusKeys[]
  const rawKeys = Array.isArray(rawDef.consensusKeys) ? rawDef.consensusKeys : [];
  if (rawKeys.length > 5) errors.push('An Activity may define at most 5 physical consensus keys.');
  const consensusKeys = [];
  for (let i = 0; i < Math.min(5, rawKeys.length); i += 1) {
    const ck = rawKeys[i] || {};
    const oType = String(ck.outcomeType || 'trigger').trim().toLowerCase();
    if (!PHYSICAL_KEY_OUTCOME_TYPES.includes(oType)) {
      errors.push(`consensusKeys[${i}].outcomeType "${ck.outcomeType}" is invalid.`);
    }
    consensusKeys.push({
      name: String(ck.name || `Physical Key ${i + 1}`).trim().slice(0, 80),
      description: String(ck.description || '').slice(0, 240),
      objectCategory: String(ck.objectCategory || 'custom').trim().toLowerCase(),
      requiredCameras: Math.max(2, Math.min(10, Math.round(Number(ck.requiredCameras ?? DEFAULT_REQUIRED_CAMERAS)))),
      sessionWindowSec: Math.max(30, Math.min(600, Math.round(Number(ck.sessionWindowSec ?? 120)))),
      outcomeType: PHYSICAL_KEY_OUTCOME_TYPES.includes(oType) ? oType : 'trigger',
      outcomePayload: ck.outcomePayload && typeof ck.outcomePayload === 'object' ? ck.outcomePayload : {}
    });
  }

  // Validate optional checkpointGroups[] (unlimited total via batch endpoint; up to 200 inline per group)
  const rawCpGroups = Array.isArray(rawDef.checkpointGroups) ? rawDef.checkpointGroups : [];
  const checkpointGroups = [];
  let totalInlineCheckpoints = 0;
  for (let i = 0; i < rawCpGroups.length; i += 1) {
    const cg = rawCpGroups[i] || {};
    const cMode = String(cg.completionMode || 'all_any_order').trim().toLowerCase();
    if (!CHECKPOINT_COMPLETION_MODES.includes(cMode)) {
      errors.push(`checkpointGroups[${i}].completionMode "${cg.completionMode}" is invalid.`);
    }
    const vis = String(cg.visibility || 'visible').trim().toLowerCase();
    if (!CHECKPOINT_VISIBILITIES.includes(vis)) {
      errors.push(`checkpointGroups[${i}].visibility "${cg.visibility}" is invalid.`);
    }
    const pMode = String(cg.presenceMode || 'gps_or_ar').trim().toLowerCase();
    if (!CHECKPOINT_PRESENCE_MODES.includes(pMode)) {
      errors.push(`checkpointGroups[${i}].presenceMode "${cg.presenceMode}" is invalid.`);
    }
    const aType = String(cg.onCompleteActionType || 'notify').trim().toLowerCase();
    if (!CHECKPOINT_ACTION_TYPES.includes(aType)) {
      errors.push(
        `checkpointGroups[${i}].onCompleteActionType "${cg.onCompleteActionType}" is invalid.`
      );
    }
    const rawCps = Array.isArray(cg.checkpoints) ? cg.checkpoints : [];
    if (rawCps.length > MAX_CHECKPOINTS_PER_BATCH) {
      errors.push(
        `checkpointGroups[${i}].checkpoints has ${rawCps.length} inline items (max ${MAX_CHECKPOINTS_PER_BATCH} inline; append unlimited more via POST /api/checkpoint-groups/:groupId/checkpoints/batch).`
      );
    }
    const normCps = rawCps.slice(0, MAX_CHECKPOINTS_PER_BATCH).map((cp, ci) => {
      const shp = String(cp?.shape || 'cylinder').trim().toLowerCase();
      if (!CHECKPOINT_SHAPES.includes(shp)) {
        errors.push(`checkpointGroups[${i}].checkpoints[${ci}].shape "${cp?.shape}" is invalid.`);
      }
      return {
        sortOrder: Math.max(0, Math.floor(Number(cp?.sortOrder ?? ci))),
        label: String(cp?.label || `Checkpoint ${ci + 1}`).trim().slice(0, 64),
        hint: String(cp?.hint || '').trim().slice(0, 160),
        color: String(cp?.color || '#00f0ff').trim().slice(0, 16),
        shape: CHECKPOINT_SHAPES.includes(shp) ? shp : 'cylinder',
        dx: Number(cp?.dx ?? 0) || 0,
        dy: Number(cp?.dy ?? 0) || 0,
        dz: Number(cp?.dz ?? 0) || 0,
        radiusM: Math.max(0.5, Math.min(60, Number(cp?.radiusM ?? 2.0) || 2.0)),
        widthM: Math.max(0.5, Math.min(120, Number(cp?.widthM ?? 2.5) || 2.5)),
        depthM: Math.max(0.2, Math.min(120, Number(cp?.depthM ?? (shp === 'gate_plane' ? 0.5 : 2.5)) || 2.5)),
        heightM: Math.max(0.5, Math.min(120, Number(cp?.heightM ?? 3.0) || 3.0)),
        yawDeg: Number(cp?.yawDeg ?? 0) || 0,
        oneWay: Boolean(cp?.oneWay),
        dwellMs: Math.max(0, Math.min(60000, Math.floor(Number(cp?.dwellMs ?? 0) || 0))),
        requireAltitudeMatch: Boolean(cp?.requireAltitudeMatch),
        onPassMessage: String(cp?.onPassMessage || '').trim().slice(0, 160),
        onPassHapticMs: Math.max(0, Math.min(200, Math.floor(Number(cp?.onPassHapticMs ?? 22))))
      };
    });
    totalInlineCheckpoints += normCps.length;
    const reqCount = Math.max(0, Math.floor(Number(cg.requiredCount ?? 0) || 0));
    if (cMode === 'k_of_n' && reqCount < 1) {
      errors.push(`checkpointGroups[${i}] with completionMode "k_of_n" requires requiredCount >= 1.`);
    }
    checkpointGroups.push({
      name: String(cg.name || `Checkpoint Course ${i + 1}`).trim().slice(0, 80),
      description: String(cg.description || '').slice(0, 360),
      completionMode: CHECKPOINT_COMPLETION_MODES.includes(cMode) ? cMode : 'all_any_order',
      requiredCount: reqCount,
      resetWindowSec: Math.max(0, Math.min(86400 * 7, Math.floor(Number(cg.resetWindowSec ?? 0) || 0))),
      repeatable: Boolean(cg.repeatable),
      cooldownSec: Math.max(0, Math.min(86400, Math.floor(Number(cg.cooldownSec ?? 0) || 0))),
      visibility: CHECKPOINT_VISIBILITIES.includes(vis) ? vis : 'visible',
      presenceMode: CHECKPOINT_PRESENCE_MODES.includes(pMode) ? pMode : 'gps_or_ar',
      maxSpeedMps: Math.max(0, Math.min(50, Number(cg.maxSpeedMps ?? 15.0))),
      ...(cg.armingTtlSec !== undefined ? { armingTtlSec: Math.max(60, Math.min(86400, Math.floor(Number(cg.armingTtlSec) || 900))) } : {}),
      ...(cg.sharedTeamRelay !== undefined ? { sharedTeamRelay: Boolean(cg.sharedTeamRelay) } : {}),
      ...(cg.leaderboardEnabled !== undefined ? { leaderboardEnabled: Boolean(cg.leaderboardEnabled) } : {}),
      ...(cg.allowGps2dShadowFallback !== undefined ? { allowGps2dShadowFallback: Boolean(cg.allowGps2dShadowFallback) } : {}),
      ...(cg.disableFootprintTimerScale !== undefined ? { disableFootprintTimerScale: Boolean(cg.disableFootprintTimerScale) } : {}),
      onCompleteActionType: CHECKPOINT_ACTION_TYPES.includes(aType) ? aType : 'notify',
      onCompleteTargetId: String(cg.onCompleteTargetId || '').trim().slice(0, 128),
      onCompletePayload:
        cg.onCompletePayload && typeof cg.onCompletePayload === 'object' ? cg.onCompletePayload : {},
      targetTriggerIndex:
        cg.targetTriggerIndex !== undefined && cg.targetTriggerIndex !== null
          ? Number(cg.targetTriggerIndex)
          : null,
      targetLinkIndex:
        cg.targetLinkIndex !== undefined && cg.targetLinkIndex !== null
          ? Number(cg.targetLinkIndex)
          : null,
      targetConsensusKeyIndex:
        cg.targetConsensusKeyIndex !== undefined && cg.targetConsensusKeyIndex !== null
          ? Number(cg.targetConsensusKeyIndex)
          : null,
      targetCheckpointGroupIndex:
        cg.targetCheckpointGroupIndex !== undefined && cg.targetCheckpointGroupIndex !== null
          ? Number(cg.targetCheckpointGroupIndex)
          : null,
      prerequisiteGroupIndex:
        cg.prerequisiteGroupIndex !== undefined && cg.prerequisiteGroupIndex !== null
          ? Number(cg.prerequisiteGroupIndex)
          : null,
      revealLinkIndex:
        cg.revealLinkIndex !== undefined && cg.revealLinkIndex !== null
          ? Number(cg.revealLinkIndex)
          : null,
      gateConsensusKey: Boolean(cg.gateConsensusKey),
      checkpoints: normCps
    });
  }

  // Validate rewards[]
  const rawRewards = Array.isArray(rawDef.rewards) ? rawDef.rewards : [];
  const rewards = rawRewards.slice(0, 10).map((r, i) => {
    const rt = String(r?.rewardType || 'badge').trim().toLowerCase();
    return {
      rewardType: ACTIVITY_REWARD_TYPES.includes(rt) ? rt : 'custom',
      label: String(r?.label || `Reward ${i + 1}`).trim().slice(0, 80),
      amountEth: Math.max(0, Number(r?.amountEth || 0) || 0),
      description: String(r?.description || '').slice(0, 200)
    };
  });

  // Validate steps[]
  const rawSteps = Array.isArray(rawDef.steps) ? rawDef.steps : [];
  const steps = rawSteps.slice(0, 15).map((s, i) => ({
    order: i + 1,
    title: String(typeof s === 'string' ? s : s?.title || `Step ${i + 1}`).trim().slice(0, 100),
    instruction: String(typeof s === 'string' ? s : s?.instruction || '').trim().slice(0, 280),
    primitiveRef: String(s?.primitiveRef || '').trim().slice(0, 64)
  }));

  if (
    triggers.length === 0 &&
    links.length === 0 &&
    transports.length === 0 &&
    consensusKeys.length === 0 &&
    checkpointGroups.length === 0 &&
    steps.length === 0
  ) {
    errors.push(
      'Activity must include at least one primitive (trigger, link, transport, consensusKey, checkpointGroup) or player step.'
    );
  }

  const { physicsMeta, handInteraction } = normalizePhysicsAndHandHooks(
    rawDef.physicsMeta,
    rawDef.handInteraction
  );

  const interfaceHints =
    rawDef.interfaceHints && typeof rawDef.interfaceHints === 'object' && !Array.isArray(rawDef.interfaceHints)
      ? {
          arOverlayMode: String(rawDef.interfaceHints.arOverlayMode || 'standard').slice(0, 40),
          hudTheme: String(rawDef.interfaceHints.hudTheme || 'neon').slice(0, 40),
          swappableInterfaceContract: 'spray-primitives-v1'
        }
      : {
          arOverlayMode: 'standard',
          hudTheme: 'neon',
          swappableInterfaceContract: 'spray-primitives-v1'
        };

  const rawOpts = rawDef.options && typeof rawDef.options === 'object' ? rawDef.options : {};
  const endsAtRaw = String(rawOpts.endsAt || '').trim().slice(0, 40);
  const options = {
    replayablePerVisit: Boolean(rawOpts.replayablePerVisit),
    requireSequentialStamps: Boolean(rawOpts.requireSequentialStamps),
    clampCrownAboveMeters: Math.max(0, Math.min(200, Number(rawOpts.clampCrownAboveMeters ?? 10) || 10)),
    announceUnlockToast: rawOpts.announceUnlockToast !== false,
    jamTheme: String(rawOpts.jamTheme || '').trim().slice(0, 120),
    endsAt: endsAtRaw && Number.isFinite(Date.parse(endsAtRaw)) ? new Date(endsAtRaw).toISOString() : '',
    maxPendingPerActor: Math.max(1, Math.min(10, Math.floor(Number(rawOpts.maxPendingPerActor ?? 3) || 3))),
    fallbackBadgeLabel: String(rawOpts.fallbackBadgeLabel || '').trim().slice(0, 64),
    requiresTargetParcel: Boolean(rawOpts.requiresTargetParcel),
    requiresCustomSecretCommand: Boolean(rawOpts.requiresCustomSecretCommand)
  };

  const normalized = {
    schemaVersion: ACTIVITY_SCHEMA_VERSION,
    templateId: String(rawDef.templateId || '').trim().slice(0, 64),
    title: titleCheck.ok ? titleCheck.value : String(rawDef.title || '').trim(),
    description: cleanDescription,
    category,
    difficulty,
    triggers,
    links,
    transports,
    consensusKeys,
    options,
    ...(checkpointGroups.length > 0 ? { checkpointGroups } : {}),
    rewards,
    steps,
    physicsMeta,
    handInteraction,
    interfaceHints
  };

  const definitionHash = hashPayloadCanonical(normalized);
  const stats = {
    triggersCount: triggers.length,
    linksCount: links.length,
    transportsCount: transports.length,
    consensusKeysCount: consensusKeys.length,
    checkpointGroupsCount: checkpointGroups.length,
    checkpointsCount: totalInlineCheckpoints,
    rewardsCount: rewards.length,
    stepsCount: steps.length,
    hasPhysicsHooks: physicsMeta.gravityEnabled || handInteraction.interactionMode !== 'none'
  };

  return {
    valid: errors.length === 0,
    errors,
    normalized,
    stats,
    definitionHash
  };
}

/**
 * Serializes a `land_activities` row.
 * @param {any} row
 */
export function serializeActivityRow(row) {
  if (!row) return null;
  const definition = parseJsonSafe(row.definition_json, {});
  return {
    id: row.id,
    parcelId: row.parcel_id,
    slug: row.slug || '',
    title: row.title,
    description: row.description || '',
    category: row.category || 'discovery',
    difficulty: row.difficulty || 'simple',
    templateId: row.template_id || '',
    schemaVersion: row.schema_version || ACTIVITY_SCHEMA_VERSION,
    definition,
    definitionHash: row.definition_hash || '',
    status: row.status || 'active',
    playCount: Number(row.play_count || 0),
    completionCount: Number(row.completion_count || 0),
    createdBySub: row.created_by_sub,
    createdByRole: row.created_by_role || 'landholder',
    proposalId: row.proposal_id || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Persists a validated Activity into `land_activities` and optionally materializes its
 * declarative Triggers, Links, and Physical Consensus Keys directly onto the Land.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   parcelId: string,
 *   definition: Record<string, any>,
 *   createdBySub: string,
 *   createdByRole?: string,
 *   proposalId?: string,
 *   materializePrimitives?: boolean
 * }} params
 */
export async function insertAndMaterializeActivity(
  db,
  {
    parcelId,
    definition,
    createdBySub,
    createdByRole = 'landholder',
    proposalId = '',
    materializePrimitives = true
  }
) {
  const parcel = await requireExistingParcel(db, parcelId);
  const check = validateActivityDefinition(definition);
  if (!check.valid || !check.normalized) {
    throw new McpServiceError(`Invalid Activity definition: ${check.errors.join(' ')}`, 400, {
      code: 'INVALID_ACTIVITY_DEFINITION',
      errors: check.errors
    });
  }

  const id = generateFrameworkId('act');
  const def = check.normalized;
  const materialized = {
    triggers: [],
    links: [],
    consensusKeys: [],
    checkpointGroups: []
  };
  /** @type {string[]} */
  const materializationWarnings = [];

  if (materializePrimitives) {
    const triggerIdsByIndex = [];
    let firstRevealTriggerId = '';
    for (let ti = 0; ti < def.triggers.length; ti += 1) {
      const trig = def.triggers[ti];
      try {
        const vTrig = await validateTriggerInput(db, {
          parcelId: parcel.parcelId,
          input: {
            ...trig,
            physicsMeta: { ...def.physicsMeta, ...(trig.physicsMeta || {}) }
          }
        });
        const createdTrig = await insertTriggerRecord(db, {
          validated: vTrig,
          createdBySub,
          createdByRole
        });
        materialized.triggers.push(createdTrig.id);
        triggerIdsByIndex[ti] = createdTrig.id;
        if (!firstRevealTriggerId && vTrig.actionType === 'reveal_hidden') {
          firstRevealTriggerId = createdTrig.id;
        }
      } catch (err) {
        triggerIdsByIndex[ti] = '';
        materializationWarnings.push(`Trigger "${trig.name}": ${err?.message || 'skipped during materialization'}`);
      }
    }

    for (const lnk of def.links) {
      try {
        let resolvedUnlockTriggerId = String(lnk.unlockTriggerId || '').trim();
        if (lnk.isHidden && !resolvedUnlockTriggerId) {
          if (Number.isInteger(lnk.unlockTriggerIndex) && triggerIdsByIndex[lnk.unlockTriggerIndex]) {
            resolvedUnlockTriggerId = triggerIdsByIndex[lnk.unlockTriggerIndex];
          } else if (firstRevealTriggerId) {
            resolvedUnlockTriggerId = firstRevealTriggerId;
          }
        }
        const effectiveDirection =
          lnk.linkType === 'transport' &&
          lnk.direction === 'bidirectional' &&
          lnk.targetParcelId &&
          normalizeParcelId(lnk.targetParcelId) !== parcel.parcelId
            ? 'send'
            : lnk.direction;
        const vLink = await validateLinkInput(db, {
          parcelId: parcel.parcelId,
          input: {
            ...lnk,
            direction: effectiveDirection,
            unlockTriggerId: resolvedUnlockTriggerId
          }
        });
        const createdLink = await insertLinkRecord(db, {
          validated: vLink,
          createdBySub,
          createdByRole
        });
        materialized.links.push(createdLink.id);
      } catch (err) {
        materializationWarnings.push(`Link "${lnk.title}": ${err?.message || 'skipped during materialization'}`);
      }
    }

    for (const ck of def.consensusKeys) {
      try {
        const vKey = await validatePhysicalKeyInput(db, {
          parcelId: parcel.parcelId,
          input: ck
        });
        const createdKey = await insertPhysicalKeyRecord(db, {
          validated: vKey,
          createdBySub,
          createdByRole
        });
        materialized.consensusKeys.push(createdKey.id);
      } catch {
        // Keep resilient
      }
    }

    const defCpGroups = Array.isArray(def.checkpointGroups) ? def.checkpointGroups : [];
    if (defCpGroups.length > 0) {
      const parcelVol = extractParcelVolumeMetrics(parcel);
      /** @type {Array<{ groupId: string, defGroup: any }>} */
      const createdGroups = [];
      for (const cg of defCpGroups) {
        try {
          let resolvedTargetId = String(cg.onCompleteTargetId || '');
          if (cg.targetTriggerIndex !== null && materialized.triggers[cg.targetTriggerIndex]) {
            resolvedTargetId = materialized.triggers[cg.targetTriggerIndex];
          } else if (cg.targetLinkIndex !== null && materialized.links[cg.targetLinkIndex]) {
            resolvedTargetId = materialized.links[cg.targetLinkIndex];
          } else if (
            cg.targetConsensusKeyIndex !== null &&
            materialized.consensusKeys[cg.targetConsensusKeyIndex]
          ) {
            resolvedTargetId = materialized.consensusKeys[cg.targetConsensusKeyIndex];
          }
          const resolvedPayload = { ...(cg.onCompletePayload || {}) };
          if (cg.revealLinkIndex !== null && materialized.links[cg.revealLinkIndex]) {
            resolvedPayload.revealLinkId = materialized.links[cg.revealLinkIndex];
          }
          const scaledCheckpoints = (cg.checkpoints || []).map((cp, ci) =>
            validateSingleCheckpointInput(cp, {
              parcelVolume: parcelVol,
              defaultOrder: ci,
              autoScaleToParcel: true
            })
          );
          const footprintSpanM = Math.max(Number(parcelVol.widthMeters || 14), Number(parcelVol.depthMeters || 14));
          const scaledResetSec =
            cg.resetWindowSec > 0 && !cg.disableFootprintTimerScale
              ? computeScaledTimerSec(footprintSpanM, cg.resetWindowSec, { minSec: 30, maxSec: 600 })
              : cg.resetWindowSec;
          const vGroup = await validateCheckpointGroupInput(db, {
            parcelId: parcel.parcelId,
            input: {
              ...cg,
              resetWindowSec: scaledResetSec,
              activityId: id,
              onCompleteTargetId: resolvedTargetId,
              onCompletePayload: resolvedPayload,
              checkpoints: []
            }
          });
          vGroup.checkpoints = scaledCheckpoints;
          const res = await insertCheckpointGroupRecord(db, {
            validated: vGroup,
            createdBySub,
            createdByRole,
            creationSource: 'activity_materialized',
            proposalId
          });
          materialized.checkpointGroups.push(res.group.id);
          createdGroups.push({ groupId: res.group.id, defGroup: cg });

          // If this checkpoint gate arms a materialized Physical Consensus Key, bind it back
          if (
            cg.onCompleteActionType === 'unlock_consensus_key' &&
            cg.gateConsensusKey &&
            resolvedTargetId
          ) {
            const pkRow = await db
              .get('SELECT outcome_payload_json FROM physical_key_objects WHERE id = ?', [
                resolvedTargetId
              ])
              .catch(() => null);
            if (pkRow) {
              const pkPayload = parseJsonSafe(pkRow.outcome_payload_json, {});
              pkPayload.requiredCheckpointGroupId = res.group.id;
              await db.run(
                'UPDATE physical_key_objects SET outcome_payload_json = ?, updated_at = ? WHERE id = ?',
                [JSON.stringify(pkPayload), new Date().toISOString(), resolvedTargetId]
              );
            }
          }
        } catch {
          // Keep resilient for draft/blueprint checkpoint groups
        }
      }

      // Second pass: wire cross-group chaining (targetCheckpointGroupIndex & prerequisiteGroupIndex)
      const wireNow = new Date().toISOString();
      for (const entry of createdGroups) {
        const { groupId, defGroup } = entry;
        const tIdx = defGroup.targetCheckpointGroupIndex;
        const pIdx = defGroup.prerequisiteGroupIndex;
        if (tIdx !== null && materialized.checkpointGroups[tIdx]) {
          await db.run(
            'UPDATE land_checkpoint_groups SET on_complete_target_id = ?, updated_at = ? WHERE id = ?',
            [materialized.checkpointGroups[tIdx], wireNow, groupId]
          );
        }
        if (pIdx !== null && materialized.checkpointGroups[pIdx]) {
          await db.run(
            'UPDATE land_checkpoint_groups SET required_prerequisite_group_id = ?, updated_at = ? WHERE id = ?',
            [materialized.checkpointGroups[pIdx], wireNow, groupId]
          );
        }
      }
    }
  }

  const now = new Date().toISOString();
  const slug = slugifyTitle(def.title) || id;
  const scrubbedDef = {
    ...def,
    triggers: def.triggers.map((t) => (t.isHidden ? { ...t, chatCommand: '', unlockSecret: '' } : t)),
    links: def.links.map((l) => (l.isHidden ? { ...l, targetUrl: '', fullResUrl: '' } : l)),
    materialized
  };

  await db.run(
    `INSERT INTO land_activities (
      id, parcel_id, slug, title, description, category, difficulty,
      template_id, schema_version, definition_json, definition_hash,
      status, play_count, completion_count, created_by_sub, created_by_role,
      proposal_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 0, 0, ?, ?, ?, ?, ?)`,
    [
      id,
      parcel.parcelId,
      slug,
      def.title,
      def.description,
      def.category,
      def.difficulty,
      def.templateId,
      def.schemaVersion,
      JSON.stringify(scrubbedDef),
      check.definitionHash,
      createdBySub,
      createdByRole,
      proposalId,
      now,
      now
    ]
  );

  const row = await db.get('SELECT * FROM land_activities WHERE id = ?', [id]);
  const serialized = serializeActivityRow(row);
  await recordUserActionEvent(db, {
    userId: String(createdBySub || ''),
    actorType: String(createdByRole || '') === 'ai_agent' ? 'agent' : 'user',
    action: 'activity_created',
    category: 'activity',
    parcelId: parcel.parcelId,
    meta: {
      activityId: serialized?.id || id,
      templateId: def.templateId || 'custom',
      category: def.category,
      difficulty: def.difficulty,
      createdByRole,
      ...(proposalId ? { proposalId } : {}),
      triggersCount: materialized.triggers.length,
      linksCount: materialized.links.length,
      checkpointGroupsCount: materialized.checkpointGroups.length
    }
  });
  return {
    activity: serialized,
    materialized,
    materializationWarnings
  };
}

/**
 * Creates a declarative Activity directly (pre-DAO Landholder) or submits it to the `'activity'`
 * proposal queue (AI Agents, other humans, or active Land DAOs).
 */
export async function createActivityOrPropose(
  db,
  {
    parcelId,
    definition,
    materializePrimitives = true,
    proposeOnly = false,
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
  if (!user) throw new McpServiceError('Authentication required to create or propose an Activity.', 401);
  const parcel = await requireExistingParcel(db, parcelId);
  const check = validateActivityDefinition(definition);
  if (!check.valid || !check.normalized) {
    throw new McpServiceError(`Invalid Activity definition: ${check.errors.join(' ')}`, 400, {
      code: 'INVALID_ACTIVITY_DEFINITION',
      errors: check.errors
    });
  }

  const roleCtx = await resolveActorLandRole(db, {
    parcelId: parcel.parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  // Strict live-deploy template guardrails (PDFs 03 & 04)
  if (check.normalized.templateId === 'cross-land-portal-hop') {
    const destId = normalizeParcelId(
      check.normalized.links.find((l) => l.linkType === 'transport')?.targetParcelId ||
        check.normalized.transports[0]?.targetParcelId ||
        ''
    );
    if (!destId) {
      throw new McpServiceError(
        'Cross-Land Portal Hop requires selecting a real destination targetParcelId.',
        400,
        { code: 'TARGET_PARCEL_REQUIRED' }
      );
    }
    if (destId === parcel.parcelId) {
      throw new McpServiceError('Destination targetParcelId must be a different Land than the origin.', 400, {
        code: 'SELF_PORTAL_FORBIDDEN'
      });
    }
    await requireExistingParcel(db, destId);
  }

  if (check.normalized.templateId === 'secret-phrase-vault') {
    const cmdTrig = check.normalized.triggers.find((t) => t.triggerType === 'chat_command');
    const cleanCmd = String(cmdTrig?.chatCommand || '')
      .trim()
      .toLowerCase();
    const normCmd = cleanCmd ? (cleanCmd.startsWith('/') ? cleanCmd : `/${cleanCmd}`) : '';
    if (!normCmd || normCmd.length < 2) {
      throw new McpServiceError(
        'Secret Phrase Vault requires a custom secret /command before deploying to a live Land.',
        400,
        { code: 'CUSTOM_SECRET_REQUIRED' }
      );
    }
    if (normCmd === '/aurora') {
      throw new McpServiceError(
        'Choose a unique secret /command for live deploys (do not reuse the public /aurora demo phrase).',
        400,
        { code: 'DEMO_SECRET_NOT_ALLOWED_LIVE' }
      );
    }
  }

  // Cross-Land parity rule (Round 1 Q2): honor Land public_edit_mode & freeze equally for humans & AI agents
  const editMode = String(roleCtx.landSettings?.publicEditMode || 'proposal_required');
  const isExternalActor = !roleCtx.isLandholderPreDao && !roleCtx.isDaoMember;
  if (isExternalActor && roleCtx.landSettings?.frozen) {
    throw new McpServiceError(
      `Adding activities is paused because Land ${parcel.parcelId} placements are frozen.`,
      403,
      { code: 'LAND_PLACEMENTS_FROZEN' }
    );
  }
  if (isExternalActor && editMode === 'restricted') {
    throw new McpServiceError(
      `Adding activities is restricted on Land ${parcel.parcelId}.`,
      403,
      { code: 'PUBLIC_EDITING_RESTRICTED' }
    );
  }

  const isDirectOwner = !roleCtx.isAgent && roleCtx.isLandholderPreDao && !roleCtx.isDaoActive;
  const needsPairedHumanPreApproval = requiresPairedHumanPreApproval(roleCtx, pairing);
  const totalInlineCheckpoints = (check.normalized.checkpointGroups || []).reduce(
    (sum, g) => sum + (Array.isArray(g.checkpoints) ? g.checkpoints.length : 0),
    0
  );
  /** @type {string} */
  let routedToQueueReason = '';
  /** @type {number | undefined} */
  let externalContributionCount;
  let nextExternalCpCount = -1;

  let canPublishDirectly =
    !needsPairedHumanPreApproval &&
    !proposeOnly &&
    !roleCtx.isDaoActive &&
    (isDirectOwner || editMode === 'open_direct');
  if (canPublishDirectly && !isDirectOwner && editMode === 'open_direct' && totalInlineCheckpoints > 0) {
    const allowance = await checkAndTrackExternalOpenDirectAllowance(db, {
      parcelId: parcel.parcelId,
      actorSub: roleCtx.actorSub,
      batchCount: totalInlineCheckpoints
    });
    if (allowance.allowed) {
      nextExternalCpCount = Number(allowance.nextCount || 0);
      externalContributionCount = nextExternalCpCount;
    } else {
      canPublishDirectly = false;
      routedToQueueReason = allowance.reason;
      externalContributionCount = allowance.priorCount;
    }
  }

  // Scrub raw hidden secrets before saving into definition_json stored in land_activities
  const sanitizedDefForStorage = {
    ...check.normalized,
    triggers: check.normalized.triggers.map((t) =>
      t.isHidden ? { ...t, chatCommand: '', unlockSecret: '' } : t
    ),
    links: check.normalized.links.map((l) =>
      l.isHidden ? { ...l, targetUrl: '', fullResUrl: '' } : l
    )
  };

  if (canPublishDirectly) {
    const res = await insertAndMaterializeActivity(db, {
      parcelId: parcel.parcelId,
      definition: check.normalized,
      createdBySub: roleCtx.actorSub,
      createdByRole: roleCtx.role,
      materializePrimitives
    });
    // Replace stored definition_json plaintext secrets after materialization hashed/saved primitives
    await db
      .run('UPDATE land_activities SET definition_json = ? WHERE id = ?', [
        JSON.stringify({ ...sanitizedDefForStorage, materialized: res.materialized }),
        res.activity.id
      ])
      .catch(() => {});

    // For consensual cross-Land bidirectional portal activities, request Land B's return leg
    let returnPortalStatus = '';
    let returnProposalId = '';
    const bidiPortal = check.normalized.links.find(
      (l) =>
        l.linkType === 'transport' &&
        l.direction === 'bidirectional' &&
        l.targetParcelId &&
        normalizeParcelId(l.targetParcelId) !== parcel.parcelId
    );
    if (bidiPortal) {
      const targetId = normalizeParcelId(bidiPortal.targetParcelId);
      try {
        const targetRole = await resolveActorLandRole(db, {
          parcelId: targetId,
          user,
          signerAddress,
          isAgentRequest,
          pairing
        });
        if (targetRole.landSettings?.publicEditMode === 'restricted') {
          returnPortalStatus = 'one_way_only_target_restricted';
        } else if (
          !targetRole.isDaoActive &&
          ((!targetRole.isAgent && targetRole.isLandholderPreDao) ||
            targetRole.landSettings?.publicEditMode === 'open_direct')
        ) {
          const retValid = await validateLinkInput(db, {
            parcelId: targetId,
            input: {
              title: `Return Portal: ${parcel.parcelId}`,
              linkType: 'transport',
              direction: 'bidirectional',
              targetParcelId: parcel.parcelId,
              surfaceAttachment: bidiPortal.surfaceAttachment
            }
          });
          await insertLinkRecord(db, {
            validated: retValid,
            createdBySub: roleCtx.actorSub,
            createdByRole: targetRole.role
          });
          if (res.materialized.links[0]) {
            await db.run("UPDATE entity_links SET direction = 'bidirectional' WHERE id = ?", [res.materialized.links[0]]);
          }
          returnPortalStatus = 'active';
        } else {
          const retProp = await createProposal(db, {
            parcelId: targetId,
            queueType: 'link',
            action: 'create_link',
            title: `Return Portal from ${parcel.parcelId}`,
            summary: `${parcel.parcelId} launched "${check.normalized.title}" with a one-way portal here and requests a return leg.`,
            payload: {
              linkInput: {
                title: `Return Portal: ${parcel.parcelId}`,
                linkType: 'transport',
                direction: 'bidirectional',
                targetParcelId: parcel.parcelId,
                surfaceAttachment: bidiPortal.surfaceAttachment
              },
              pairedOutgoingLinkId: res.materialized.links[0] || ''
            },
            user,
            signerAddress,
            proposerSignature,
            isAgentRequest,
            pairing,
            lat,
            lng,
            accuracy,
            notifyMobileFn
          });
          returnPortalStatus = 'pending_target_approval';
          returnProposalId = retProp.proposal?.id || '';
        }
      } catch {
        returnPortalStatus = 'one_way_only';
      }
    }

    if (nextExternalCpCount >= 0) {
      await recordExternalOpenDirectContribution(db, {
        parcelId: parcel.parcelId,
        actorSub: roleCtx.actorSub,
        nextCount: nextExternalCpCount
      });
    }

    const cleanRow = await db.get('SELECT * FROM land_activities WHERE id = ?', [res.activity.id]);
    return {
      mode: 'created',
      activity: serializeActivityRow(cleanRow || res.activity),
      materialized: res.materialized,
      ...(res.materializationWarnings?.length ? { materializationWarnings: res.materializationWarnings } : {}),
      ...(externalContributionCount !== undefined
        ? { externalContributionCount, externalDirectCap: OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS }
        : {}),
      ...(returnPortalStatus ? { returnPortalStatus, returnProposalId } : {}),
      stats: check.stats
    };
  }

  const proposed = await createProposal(db, {
    parcelId: parcel.parcelId,
    queueType: 'activity',
    action: 'publish_activity',
    title: `Activity: ${check.normalized.title}`,
    summary:
      check.normalized.description ||
      `${check.normalized.category} (${check.normalized.difficulty}) — ${check.stats.triggersCount} triggers, ${check.stats.linksCount} links, ${check.stats.transportsCount} transports, ${check.stats.consensusKeysCount} physical keys.`,
    payload: {
      definition: check.normalized,
      materializePrimitives: Boolean(materializePrimitives),
      stats: check.stats
    },
    user,
    signerAddress,
    proposerSignature,
    isAgentRequest,
    pairing,
    forceQueueAfterPreapproval: Boolean(proposeOnly || routedToQueueReason),
    lat,
    lng,
    accuracy,
    polProof,
    notifyMobileFn
  });

  await recordUserActionEvent(db, {
    userId: roleCtx.actorSub,
    agentId: roleCtx.isAgent ? String(pairing?.code || roleCtx.actorSub) : '',
    actorLabel: String(pairing?.agentName || user?.username || user?.name || ''),
    actorType: roleCtx.isAgent ? 'agent' : 'user',
    action: 'activity_proposed',
    category: 'activity',
    parcelId: parcel.parcelId,
    meta: {
      proposalId: proposed.proposal?.id || '',
      templateId: check.normalized.templateId || 'custom',
      category: check.normalized.category,
      difficulty: check.normalized.difficulty,
      proposerRole: roleCtx.role,
      awaitingPairedHumanPreApproval: Boolean(proposed.awaitingPairedHumanPreApproval),
      routedToQueueReason,
      totalInlineCheckpoints
    }
  });

  return {
    mode: proposed.awaitingPairedHumanPreApproval ? 'awaiting_human_preapproval' : 'proposed',
    ...(proposed.awaitingPairedHumanPreApproval ? { awaitingPairedHumanPreApproval: true } : {}),
    ...(routedToQueueReason
      ? {
          routedToQueueReason,
          externalContributionCount,
          externalDirectCap: OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS
        }
      : {}),
    proposal: proposed.proposal,
    stats: check.stats
  };
}

/**
 * Lists Activities across a Land or globally (filterable by category & status).
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId?: string, category?: string, status?: string, limit?: number }} [params]
 */
export async function listActivities(
  db,
  { parcelId = '', category = '', status = 'active', limit = 50 } = {}
) {
  const where = [];
  const params = [];
  if (parcelId) {
    where.push('parcel_id = ?');
    params.push(normalizeParcelId(parcelId));
  }
  if (category) {
    where.push('category = ?');
    params.push(String(category).trim().toLowerCase());
  }
  if (status && status !== 'all') {
    where.push('status = ?');
    params.push(String(status).trim().toLowerCase());
  }
  const cleanLimit = Math.min(100, Math.max(1, Number(limit || 50)));
  const sql = `SELECT * FROM land_activities ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
  params.push(cleanLimit);
  const rows = await db.all(sql, params);
  return {
    activities: (rows || []).map(serializeActivityRow),
    total: (rows || []).length
  };
}

/**
 * Gets a single Activity by ID.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ activityId: string }} params
 */
export async function getActivityById(db, { activityId }) {
  const cleanId = String(activityId || '').trim();
  if (!cleanId) throw new McpServiceError('activityId is required.', 400);
  const row = await db.get('SELECT * FROM land_activities WHERE id = ?', [cleanId]);
  if (!row) throw new McpServiceError('Activity not found.', 404);
  return { activity: serializeActivityRow(row) };
}

/**
 * Records a human play / completion counter increment for an Activity.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ activityId: string, completed?: boolean }} params
 */
export async function recordActivityProgress(db, { activityId, completed = false }) {
  const cleanId = String(activityId || '').trim();
  const row = await db.get('SELECT * FROM land_activities WHERE id = ?', [cleanId]);
  if (!row) throw new McpServiceError('Activity not found.', 404);
  const now = new Date().toISOString();
  await db.run(
    `UPDATE land_activities
     SET play_count = play_count + 1,
         completion_count = completion_count + ?,
         updated_at = ?
     WHERE id = ?`,
    [completed ? 1 : 0, now, cleanId]
  );
  const updated = await db.get('SELECT * FROM land_activities WHERE id = ?', [cleanId]);
  return { activity: serializeActivityRow(updated) };
}

/**
 * Undoes / deletes a deployed Activity and cleans up any materialized primitives
 * (triggers, surface links, physical consensus keys) that were created with it.
 * Permitted for the activity creator, the land owner/steward, or an admin.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ activityId: string, user: any }} params
 */
export async function deleteActivity(db, { activityId, user }) {
  if (!user) {
    throw new McpServiceError('Authentication required to undo or remove an Activity.', 401);
  }
  const cleanId = String(activityId || '').trim();
  if (!cleanId) {
    throw new McpServiceError('activityId is required.', 400);
  }
  const row = await db.get('SELECT * FROM land_activities WHERE id = ?', [cleanId]);
  if (!row) {
    throw new McpServiceError('Activity not found.', 404);
  }

  const actorSub = String(user.id || user.sub || '').trim();
  let permitted = Boolean(user.isAdmin || (actorSub && row.created_by_sub === actorSub));
  if (!permitted && row.parcel_id) {
    try {
      const roleCtx = await resolveActorLandRole(db, {
        parcelId: row.parcel_id,
        user
      });
      if (roleCtx.isLandholderPreDao || roleCtx.role === 'landholder') {
        permitted = true;
      }
    } catch {
      // non-fatal; keep permitted = false
    }
  }
  if (!permitted) {
    throw new McpServiceError('Only the creator or land owner can undo this Activity.', 403);
  }

  let def = {};
  try {
    def = row.definition_json ? JSON.parse(row.definition_json) : {};
  } catch {
    def = {};
  }
  const mat = def && typeof def.materialized === 'object' && def.materialized ? def.materialized : {};
  const triggerIds = Array.isArray(mat.triggers) ? mat.triggers : [];
  const linkIds = Array.isArray(mat.links) ? mat.links : [];
  const keyIds = Array.isArray(mat.consensusKeys) ? mat.consensusKeys : [];

  const removedPrimitives = { triggers: 0, links: 0, consensusKeys: 0 };

  for (const tid of triggerIds) {
    const cleanTid = String(tid || '').trim();
    if (!cleanTid) continue;
    try {
      await db.run('DELETE FROM land_triggers WHERE id = ? AND parcel_id = ?', [
        cleanTid,
        row.parcel_id
      ]);
      removedPrimitives.triggers += 1;
    } catch {
      // continue cleanup
    }
  }

  for (const lid of linkIds) {
    const cleanLid = String(lid || '').trim();
    if (!cleanLid) continue;
    try {
      await db.run('DELETE FROM entity_links WHERE id = ? AND parcel_id = ?', [
        cleanLid,
        row.parcel_id
      ]);
      removedPrimitives.links += 1;
    } catch {
      // continue cleanup
    }
  }

  for (const kid of keyIds) {
    const cleanKid = String(kid || '').trim();
    if (!cleanKid) continue;
    try {
      await db.run('DELETE FROM physical_key_objects WHERE id = ? AND parcel_id = ?', [
        cleanKid,
        row.parcel_id
      ]);
      removedPrimitives.consensusKeys += 1;
    } catch {
      // continue cleanup
    }
  }

  await db.run('DELETE FROM land_activities WHERE id = ?', [cleanId]);

  return {
    ok: true,
    deletedActivityId: cleanId,
    parcelId: row.parcel_id,
    title: row.title || 'Activity',
    removedPrimitives
  };
}
