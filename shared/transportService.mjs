// @ts-check
/**
 * SPRAY.LAND Framework Primitive 3.3 — Transport (Viewport Movement & Cross-Land Entity Movement).
 *
 * - Viewport movement: teleport camera/AR viewport to a linked or target Land (simple Link + permission sufficient).
 * - Entity movement: move a 3D Object across Lands with:
 *   1. Size/cavity validation via `shared/sculpturePlacement.mjs` (`evaluateModelFitInParcel` + auto-fit).
 *   2. Multi-party consent verification (source + target Landholder/DAO approval; AI agents ALWAYS propose).
 *   3. Feature persistence choice controlled by receiving Landholder/DAO (`keep_all` default per User Decision A1,
 *      `keep_links_only`, or `strip_all`).
 *   4. Single-use cryptographic `replayNonce` replay protection.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { decodeGeohashBounds } from '../server/services/pol.mjs';
import {
  McpServiceError,
  normalizeParcelId
} from './mcp/helpers.mjs';
import {
  buildPlacementItemFromSculpture,
  evaluateModelFitInParcel,
  extractSculptureBaseDimensions,
  extractSculptureRotation,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng,
  resolveParcelVolumeForPlacement
} from './sculpturePlacement.mjs';
import {
  generateFrameworkId,
  requireExistingParcel,
  resolveActorLandRole
} from './frameworkPermissions.mjs';
import { createNotification } from './notificationService.mjs';
import { createProposal } from './proposalQueueService.mjs';

export const TRANSPORT_KINDS = Object.freeze(['viewport', 'entity']);
export const FEATURE_PERSISTENCE_POLICIES = Object.freeze([
  'keep_all',
  'keep_links_only',
  'strip_all'
]);
export const DEFAULT_FEATURE_PERSISTENCE_POLICY = 'keep_all'; // User Decision A1
export const DEFAULT_TRANSPORT_TTL_HOURS = 168; // 7 days

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Normalizes feature persistence policy (defaults to `keep_all` per User Decision A1).
 * @param {any} raw
 * @returns {'keep_all' | 'keep_links_only' | 'strip_all'}
 */
export function normalizeFeaturePersistencePolicy(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'keep_all' || clean === 'keep_links_only' || clean === 'strip_all') {
    return clean;
  }
  return DEFAULT_FEATURE_PERSISTENCE_POLICY;
}

/**
 * Serializes a `transport_requests` row.
 * @param {any} row
 */
export function serializeTransportRow(row) {
  if (!row) return null;
  const executionResult = parseJsonSafe(row.execution_result_json, {});
  return {
    id: row.id,
    transportKind: row.transport_kind || 'entity',
    sourceParcelId: row.source_parcel_id,
    targetParcelId: row.target_parcel_id,
    sculptureId: row.sculpture_id || '',
    linkId: row.link_id || '',
    requestedBySub: row.requested_by_sub,
    requestedByRole: row.requested_by_role || 'other_human',
    requestedByAddress: row.requested_by_address || '',
    featurePersistencePolicy: normalizeFeaturePersistencePolicy(row.feature_persistence_policy),
    resolvedPersistencePolicy: row.resolved_persistence_policy
      ? normalizeFeaturePersistencePolicy(row.resolved_persistence_policy)
      : '',
    targetAnchor: parseJsonSafe(row.target_anchor_json, {}),
    sizeValidation: parseJsonSafe(row.size_validation_json, {}),
    sourceConsentStatus: row.source_consent_status || 'pending',
    sourceProposalId: row.source_proposal_id || '',
    targetConsentStatus: row.target_consent_status || 'pending',
    targetProposalId: row.target_proposal_id || '',
    replayNonce: row.replay_nonce || '',
    nonceConsumed: Boolean(row.nonce_consumed_at),
    status: row.status || 'pending',
    executionResult,
    strippedFeaturesSnapshot: executionResult?.strippedFeaturesSnapshot || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    executedAt: row.executed_at || '',
    expiresAt: row.expires_at
  };
}

/**
 * Loads parcel volume and existing non-hidden sculptures for size/cavity placement validation.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {string} parcelId
 * @param {string} [excludeSculptureId]
 */
async function loadParcelVolumeAndItems(db, parcelId, excludeSculptureId = '') {
  const parcel = await requireExistingParcel(db, parcelId);
  const volRow = await db
    .get('SELECT * FROM land_volumes WHERE parcel_id = ?', [parcel.parcelId])
    .catch(() => null);

  let bounds = null;
  if (parcel.geohash) {
    try {
      bounds = decodeGeohashBounds(parcel.geohash);
    } catch {
      bounds = null;
    }
  }
  const centerLat = Number.isFinite(Number(volRow?.center_lat))
    ? Number(volRow.center_lat)
    : Number.isFinite(Number(parcel.centerLat))
    ? Number(parcel.centerLat)
    : bounds?.center?.[0] ?? 0;
  const centerLng = Number.isFinite(Number(volRow?.center_lng))
    ? Number(volRow.center_lng)
    : Number.isFinite(Number(parcel.centerLng))
    ? Number(parcel.centerLng)
    : bounds?.center?.[1] ?? 0;

  const parcelVolume = resolveParcelVolumeForPlacement({
    volume: {
      centerLat,
      centerLng,
      widthMeters: Number(volRow?.width_meters || parcel.widthMeters || 14),
      depthMeters: Number(volRow?.depth_meters || parcel.depthMeters || 14),
      heightMeters: Number(volRow?.height_meters || parcel.heightMeters || 18),
      rotationDeg: Number(volRow?.rotation_deg || 0)
    },
    bounds: bounds || undefined,
    lat: centerLat,
    lng: centerLng
  });

  const scRows = await db
    .all(
      `SELECT s.id, s.title, s.lat, s.lng, s.voxels_json,
              a.dx, a.dy, a.dz, a.yaw, a.mesh_stats_json,
              m.model_format, m.scale AS model_scale
       FROM sculptures s
       LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
       LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
       WHERE s.parcel_id = ? AND s.hidden = 0`,
      [parcel.parcelId]
    )
    .catch(() => []);

  const existingItems = [];
  for (const r of scRows || []) {
    if (excludeSculptureId && r.id === excludeSculptureId) continue;
    const meshStats = parseJsonSafe(r.mesh_stats_json, {});
    const scObj = {
      id: r.id,
      title: r.title || r.id,
      lat: Number(r.lat),
      lng: Number(r.lng),
      modelType: r.model_format ? 'custom-3d' : 'voxel',
      voxels: parseJsonSafe(r.voxels_json, []),
      customModel: r.model_format ? { format: r.model_format, scale: Number(r.model_scale || 1) } : null,
      anchorOffset: {
        dx: Number(r.dx || 0),
        dy: Number(r.dy || 0),
        dz: Number(r.dz || 0),
        yaw: Number(r.yaw || 0),
        pitch: Number(meshStats.transformPitch || 0),
        roll: Number(meshStats.transformRoll || 0),
        scale: Number(meshStats.transformScale || r.model_scale || 1)
      },
      meshStats
    };
    existingItems.push(buildPlacementItemFromSculpture(scObj, parcelVolume));
  }

  return { parcel, parcelVolume, centerLat, centerLng, existingItems };
}

/**
 * Loads a single sculpture joined with its `sculpture_anchors` and `sculpture_models` rows.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {string} sculptureId
 */
async function loadSculptureWithTransform(db, sculptureId) {
  const row = await db
    .get(
      `SELECT s.*, a.dx, a.dy, a.dz, a.yaw, a.mesh_stats_json, a.current_rev,
              m.model_format, m.scale AS model_scale
       FROM sculptures s
       LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
       LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
       WHERE s.id = ? AND s.hidden = 0`,
      [sculptureId]
    )
    .catch(() => null);
  if (!row) return null;
  const meshStats = parseJsonSafe(row.mesh_stats_json, {});
  return {
    row,
    meshStats,
    scObj: {
      id: row.id,
      title: row.title || row.id,
      modelType: row.model_format ? 'custom-3d' : 'voxel',
      voxels: parseJsonSafe(row.voxels_json, []),
      customModel: row.model_format ? { format: row.model_format, scale: Number(row.model_scale || 1) } : null,
      anchorOffset: {
        dx: Number(row.dx || 0),
        dy: Number(row.dy || 0),
        dz: Number(row.dz || 0),
        yaw: Number(row.yaw || 0),
        pitch: Number(meshStats.transformPitch || 0),
        roll: Number(meshStats.transformRoll || 0),
        scale: Number(meshStats.transformScale || row.model_scale || 1)
      },
      meshStats
    }
  };
}

/**
 * Resolves a Viewport Transport destination (teleporting a human/viewer camera to a target Land).
 * Simple Link + permission sufficient — no mandatory Game sequence (PRD Sec 3.3).
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   targetParcelId?: string,
 *   linkId?: string,
 *   sourceParcelId?: string,
 *   user?: any
 * }} params
 */
export async function resolveViewportTransport(
  db,
  { targetParcelId = '', linkId = '', sourceParcelId = '', user = null } = {}
) {
  let cleanTargetParcelId = normalizeParcelId(targetParcelId);
  let linkRow = null;

  if (linkId) {
    linkRow = await db
      .get('SELECT * FROM entity_links WHERE id = ? AND enabled = 1', [String(linkId).trim()])
      .catch(() => null);
    if (!linkRow) {
      throw new McpServiceError('Transport Link not found or disabled.', 404, {
        code: 'TRANSPORT_LINK_NOT_FOUND'
      });
    }
    if (linkRow.direction === 'pull' && sourceParcelId && linkRow.parcel_id === normalizeParcelId(sourceParcelId)) {
      throw new McpServiceError(
        'This Link is configured as pull-only and cannot send viewports outbound.',
        403,
        { code: 'LINK_DIRECTION_FORBIDDEN' }
      );
    }
    if (!cleanTargetParcelId) {
      cleanTargetParcelId = normalizeParcelId(linkRow.target_parcel_id || linkRow.parcel_id);
    }
  }

  if (!cleanTargetParcelId) {
    throw new McpServiceError('targetParcelId or a Land-pointing linkId is required for viewport transport.', 400);
  }

  const targetParcel = await requireExistingParcel(db, cleanTargetParcelId);
  const curation = await db
    .get('SELECT custom_name FROM parcel_curations WHERE parcel_id = ?', [targetParcel.parcelId])
    .catch(() => null);

  let lat = targetParcel.centerLat;
  let lng = targetParcel.centerLng;
  if ((!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) && targetParcel.geohash) {
    try {
      const b = decodeGeohashBounds(targetParcel.geohash);
      lat = b.center[0];
      lng = b.center[1];
    } catch {
      // keep existing
    }
  }

  const transportTicketNonce = generateFrameworkId('vtp');
  return {
    transportKind: 'viewport',
    ticketNonce: transportTicketNonce,
    sourceParcelId: normalizeParcelId(sourceParcelId || linkRow?.parcel_id || ''),
    targetParcelId: targetParcel.parcelId,
    geohash: targetParcel.geohash || '',
    displayName: curation?.custom_name || targetParcel.parcelId,
    lat: Number(lat || 0),
    lng: Number(lng || 0),
    linkId: linkRow?.id || '',
    viewerSub: user?.id || user?.sub || '',
    arrivalAnchor: { dx: 0, dy: 0, dz: 0, yaw: 0 },
    resolvedAt: new Date().toISOString()
  };
}

/**
 * Proposes (or immediately prepares when same pre-DAO Landholder owns both Lands) an Entity Transport
 * moving a 3D Object (`sculptureId`) from its current Land to `targetParcelId`.
 *
 * - Validates size/cavity fit in target Land via `evaluateModelFitInParcel`.
 * - Verifies multi-party consent across source and target Lands (creating typed `transport` proposals
 *   whenever consent is needed, and ALWAYS requiring human approval for AI agents).
 * - Preserves Triggers & Links by default (`keep_all`) unless target Landholder/DAO opts to strip.
 * - Attaches a single-use cryptographic `replayNonce`.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   sculptureId: string,
 *   targetParcelId: string,
 *   linkId?: string,
 *   featurePersistencePolicy?: string,
 *   targetAnchor?: Record<string, any>,
 *   autoFit?: boolean,
 *   executeImmediatelyIfAuthorized?: boolean,
 *   reason?: string,
 *   user: any,
 *   signerAddress?: string,
 *   proposerSignature?: string,
 *   isAgentRequest?: boolean,
 *   pairing?: any,
 *   lat?: number | null,
 *   lng?: number | null,
 *   accuracy?: number | null,
 *   polProof?: any,
 *   notifyMobileFn?: Function | null
 * }} params
 */
export async function proposeEntityTransport(
  db,
  {
    sculptureId,
    targetParcelId,
    linkId = '',
    featurePersistencePolicy = DEFAULT_FEATURE_PERSISTENCE_POLICY,
    targetAnchor = {},
    autoFit = true,
    executeImmediatelyIfAuthorized = true,
    reason = '',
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
  if (!user) throw new McpServiceError('Authentication required to propose Transport.', 401);

  const cleanSculptureId = String(sculptureId || '').trim();
  const cleanTargetParcelId = normalizeParcelId(targetParcelId);
  if (!cleanSculptureId) throw new McpServiceError('sculptureId is required for entity Transport.', 400);
  if (!cleanTargetParcelId) throw new McpServiceError('targetParcelId is required for entity Transport.', 400);

  const loadedSc = await loadSculptureWithTransform(db, cleanSculptureId);
  if (!loadedSc) {
    throw new McpServiceError(`Object "${cleanSculptureId}" was not found.`, 404, {
      code: 'SCULPTURE_NOT_FOUND'
    });
  }
  const scRow = loadedSc.row;

  const sourceParcelId = normalizeParcelId(scRow.parcel_id);
  if (sourceParcelId === cleanTargetParcelId) {
    throw new McpServiceError('Source and destination Lands must be different for Transport.', 400, {
      code: 'TRANSPORT_SAME_LAND'
    });
  }

  // Optional simple Link check (PRD Sec 3.3: simple Link + permission sufficient)
  let cleanLinkId = '';
  if (linkId) {
    const linkRow = await db.get('SELECT * FROM entity_links WHERE id = ? AND enabled = 1', [
      String(linkId).trim()
    ]);
    if (!linkRow) {
      throw new McpServiceError('Specified Link not found or disabled.', 404, {
        code: 'TRANSPORT_LINK_NOT_FOUND'
      });
    }
    const validEndpoints =
      (linkRow.parcel_id === sourceParcelId && (!linkRow.target_parcel_id || linkRow.target_parcel_id === cleanTargetParcelId)) ||
      (linkRow.parcel_id === cleanTargetParcelId && (!linkRow.target_parcel_id || linkRow.target_parcel_id === sourceParcelId));
    if (!validEndpoints) {
      throw new McpServiceError('Link does not connect the source and destination Lands.', 400, {
        code: 'TRANSPORT_LINK_MISMATCH'
      });
    }
    cleanLinkId = linkRow.id;
  }

  // Verify destination Land settings (freeze_placements blocks inbound moves)
  const targetSettings = await db
    .get('SELECT * FROM land_settings WHERE parcel_id = ?', [cleanTargetParcelId])
    .catch(() => null);
  if (Number(targetSettings?.freeze_placements || 0) === 1) {
    throw new McpServiceError(`Destination Land ${cleanTargetParcelId} has placements frozen.`, 403, {
      code: 'TARGET_LAND_FROZEN'
    });
  }

  // Size & cavity validation in destination Land (PRD Sec 3.3)
  const { parcelVolume, existingItems } = await loadParcelVolumeAndItems(
    db,
    cleanTargetParcelId,
    cleanSculptureId
  );

  const scObj = loadedSc.scObj;
  const baseDims = extractSculptureBaseDimensions(scObj);
  const currentScale = extractSculptureScale(scObj);
  const currentRot = extractSculptureRotation(scObj);

  const requestedScale =
    Number.isFinite(Number(targetAnchor?.scale)) && Number(targetAnchor.scale) > 0
      ? Number(targetAnchor.scale)
      : currentScale;
  const requestedAnchor = {
    dx: Number.isFinite(Number(targetAnchor?.dx)) ? Number(targetAnchor.dx) : 0,
    dy: Math.max(0, Number.isFinite(Number(targetAnchor?.dy)) ? Number(targetAnchor.dy) : 0),
    dz: Number.isFinite(Number(targetAnchor?.dz)) ? Number(targetAnchor.dz) : 0,
    yaw: Number.isFinite(Number(targetAnchor?.yaw)) ? Number(targetAnchor.yaw) : currentRot.yaw,
    pitch: Number.isFinite(Number(targetAnchor?.pitch)) ? Number(targetAnchor.pitch) : currentRot.pitch,
    roll: Number.isFinite(Number(targetAnchor?.roll)) ? Number(targetAnchor.roll) : currentRot.roll
  };

  const fit = evaluateModelFitInParcel({
    parcelVolume,
    bbox: baseDims,
    modelScale: requestedScale,
    anchorOffset: requestedAnchor,
    existingItems
  });

  let finalAnchor = { ...requestedAnchor, scale: requestedScale };
  let cavityAdjusted = false;
  if (!fit.fits) {
    if (autoFit && fit.autoFitPlacement && fit.autoFitPlacement.ok) {
      finalAnchor = {
        dx: Number(fit.autoFitPlacement.dx || 0),
        dy: Math.max(0, Number(fit.autoFitPlacement.dy || 0)),
        dz: Number(fit.autoFitPlacement.dz || 0),
        yaw: Number(fit.autoFitPlacement.yaw ?? requestedAnchor.yaw),
        pitch: Number(fit.autoFitPlacement.pitch ?? requestedAnchor.pitch),
        roll: Number(fit.autoFitPlacement.roll ?? requestedAnchor.roll),
        scale: Number(fit.autoFitPlacement.scale || requestedScale)
      };
      cavityAdjusted = true;
    } else {
      throw new McpServiceError(
        fit.message ||
          `Object "${scRow.title}" cannot fit inside destination Land ${cleanTargetParcelId} without overlapping existing art or exceeding bounds.`,
        409,
        {
          code: 'TRANSPORT_CAVITY_FIT_FAILED',
          sizeValidation: {
            fits: false,
            parcelDimensions: fit.parcelDimensions,
            scaledDimensions: fit.scaledDimensions,
            maxSafeScale: fit.maxSafeScale,
            suggestedScale: fit.suggestedScale
          }
        }
      );
    }
  }

  const sizeValidation = {
    fits: true,
    cavityAdjusted,
    parcelDimensions: fit.parcelDimensions,
    scaledDimensions: fit.scaledDimensions,
    requestedScale,
    appliedScale: finalAnchor.scale,
    maxSafeScale: fit.maxSafeScale
  };

  // Count attached Triggers & Links so the Landholder/DAO approval notification is explicit
  const trigCountRow = await db
    .get('SELECT COUNT(*) AS cnt FROM land_triggers WHERE sculpture_id = ? AND enabled = 1', [
      cleanSculptureId
    ])
    .catch(() => ({ cnt: 0 }));
  const linkCountRow = await db
    .get('SELECT COUNT(*) AS cnt FROM entity_links WHERE sculpture_id = ? AND enabled = 1', [
      cleanSculptureId
    ])
    .catch(() => ({ cnt: 0 }));
  const attachedTriggersCount = Number(trigCountRow?.cnt || 0);
  const attachedLinksCount = Number(linkCountRow?.cnt || 0);

  // Resolve actor roles on BOTH source and target Lands
  const sourceRole = await resolveActorLandRole(db, {
    parcelId: sourceParcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const targetRole = await resolveActorLandRole(db, {
    parcelId: cleanTargetParcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });

  // PRD Sec 2 & 3.3: Agents propose freely; humans accept/reject.
  const sourceDirectAuthorized =
    !sourceRole.isAgent &&
    sourceRole.isLandholderPreDao &&
    !sourceRole.isDaoActive;
  const targetDirectAuthorized =
    !targetRole.isAgent &&
    targetRole.isLandholderPreDao &&
    !targetRole.isDaoActive;

  // Check if destination Land is restricted (non-owners cannot even propose if target is restricted?
  // Note: PRD Sec 3.3 says "Agents propose freely; humans accept/reject." Let createProposal enforce
  // public_edit_mode while allowing proposals unless explicitly blocked.)
  const persistencePolicy = normalizeFeaturePersistencePolicy(featurePersistencePolicy);
  const transportId = generateFrameworkId('trn');
  const replayNonce = generateFrameworkId('tnonce');
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + DEFAULT_TRANSPORT_TTL_HOURS * 3600 * 1000).toISOString();

  let sourceConsentStatus = sourceDirectAuthorized ? 'approved' : 'pending';
  let targetConsentStatus = targetDirectAuthorized ? 'approved' : 'pending';
  let sourceProposalId = '';
  let targetProposalId = '';

  const initialStatus =
    sourceConsentStatus === 'approved' && targetConsentStatus === 'approved' ? 'ready' : 'pending';

  await db.run(
    `INSERT INTO transport_requests (
      id, transport_kind, source_parcel_id, target_parcel_id, sculpture_id, link_id,
      requested_by_sub, requested_by_role, requested_by_address,
      feature_persistence_policy, resolved_persistence_policy,
      target_anchor_json, size_validation_json,
      source_consent_status, source_proposal_id,
      target_consent_status, target_proposal_id,
      replay_nonce, nonce_consumed_at, status, execution_result_json,
      created_at, updated_at, executed_at, expires_at
    ) VALUES (?, 'entity', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, '', ?, '', ?, '{}', ?, ?, '', ?)`,
    [
      transportId,
      sourceParcelId,
      cleanTargetParcelId,
      cleanSculptureId,
      cleanLinkId,
      sourceRole.actorSub,
      sourceRole.role,
      sourceRole.actorAddress,
      persistencePolicy,
      targetDirectAuthorized ? persistencePolicy : '',
      JSON.stringify(finalAnchor),
      JSON.stringify(sizeValidation),
      sourceConsentStatus,
      targetConsentStatus,
      replayNonce,
      initialStatus,
      now,
      now,
      expiresAt
    ]
  );

  // Create multi-party consent proposals where needed
  if (sourceConsentStatus === 'pending') {
    const srcProp = await createProposal(db, {
      parcelId: sourceParcelId,
      sculptureId: cleanSculptureId,
      queueType: 'transport',
      action: 'approve_transport_outbound',
      title: `Move "${scRow.title || cleanSculptureId}" out to ${cleanTargetParcelId}`,
      summary:
        reason ||
        `Outbound Transport of "${scRow.title || cleanSculptureId}" (${attachedTriggersCount} triggers, ${attachedLinksCount} links) to ${cleanTargetParcelId}.`,
      payload: {
        transportId,
        direction: 'outbound',
        sculptureId: cleanSculptureId,
        sculptureTitle: scRow.title || cleanSculptureId,
        sourceParcelId,
        targetParcelId: cleanTargetParcelId,
        linkId: cleanLinkId,
        attachedTriggersCount,
        attachedLinksCount,
        featurePersistencePolicy: persistencePolicy,
        replayNonce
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
    sourceProposalId = srcProp.proposal.id;
    await db.run('UPDATE transport_requests SET source_proposal_id = ?, updated_at = ? WHERE id = ?', [
      sourceProposalId,
      now,
      transportId
    ]);
  }

  if (targetConsentStatus === 'pending') {
    const tgtProp = await createProposal(db, {
      parcelId: cleanTargetParcelId,
      sculptureId: cleanSculptureId,
      queueType: 'transport',
      action: 'approve_transport_inbound',
      title: `Receive "${scRow.title || cleanSculptureId}" from ${sourceParcelId}`,
      summary:
        reason ||
        `Inbound Transport of "${scRow.title || cleanSculptureId}" with ${attachedTriggersCount} trigger(s) & ${attachedLinksCount} link(s). Default policy: keep all features unless you choose strip_all or keep_links_only.`,
      payload: {
        transportId,
        direction: 'inbound',
        sculptureId: cleanSculptureId,
        sculptureTitle: scRow.title || cleanSculptureId,
        sourceParcelId,
        targetParcelId: cleanTargetParcelId,
        linkId: cleanLinkId,
        attachedTriggersCount,
        attachedLinksCount,
        featurePersistencePolicy: persistencePolicy,
        allowedPersistencePolicies: FEATURE_PERSISTENCE_POLICIES,
        sizeValidation,
        replayNonce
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
    targetProposalId = tgtProp.proposal.id;
    await db.run('UPDATE transport_requests SET target_proposal_id = ?, updated_at = ? WHERE id = ?', [
      targetProposalId,
      now,
      transportId
    ]);
  }

  // If the same pre-DAO Landholder owns BOTH lands and wants immediate execution, run it now!
  if (initialStatus === 'ready' && executeImmediatelyIfAuthorized) {
    const execRes = await executeTransportRequest(db, {
      transportId,
      replayNonce,
      featurePersistencePolicy: persistencePolicy,
      user,
      isAgentRequest,
      pairing
    });
    return {
      mode: 'executed',
      transport: execRes.transport,
      execution: execRes.execution
    };
  }

  const savedRow = await db.get('SELECT * FROM transport_requests WHERE id = ?', [transportId]);
  return {
    mode: initialStatus === 'ready' ? 'ready' : 'proposed',
    transport: serializeTransportRow(savedRow),
    sourceProposalId,
    targetProposalId
  };
}

/**
 * Executes an approved (`ready`) Entity Transport once both source & target consents are satisfied,
 * atomically consuming `replayNonce` so the move can NEVER be replayed (PRD Sec 3.3).
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   transportId: string,
 *   replayNonce?: string,
 *   featurePersistencePolicy?: string,
 *   user?: any,
 *   isAgentRequest?: boolean,
 *   pairing?: any,
 *   internalSystemApproval?: boolean
 * }} params
 */
export async function executeTransportRequest(
  db,
  {
    transportId,
    replayNonce = '',
    featurePersistencePolicy = '',
    user = null,
    isAgentRequest = false,
    pairing = null,
    internalSystemApproval = false
  }
) {
  const cleanId = String(transportId || '').trim();
  if (!cleanId) throw new McpServiceError('transportId is required.', 400);

  const row = await db.get('SELECT * FROM transport_requests WHERE id = ?', [cleanId]);
  if (!row) throw new McpServiceError('Transport request not found.', 404);

  if (row.nonce_consumed_at || row.status === 'executed') {
    throw new McpServiceError(
      'Transport replay nonce has already been consumed; this Transport cannot be replayed.',
      409,
      { code: 'TRANSPORT_NONCE_REPLAYED', transportId: cleanId }
    );
  }

  if (row.status === 'rejected') {
    throw new McpServiceError('Transport request was rejected and cannot be executed.', 409, {
      code: 'TRANSPORT_REJECTED'
    });
  }

  if (row.expires_at && Date.parse(row.expires_at) < Date.now()) {
    const nowIso = new Date().toISOString();
    await db.run("UPDATE transport_requests SET status = 'expired', updated_at = ? WHERE id = ?", [
      nowIso,
      cleanId
    ]);
    throw new McpServiceError('Transport request has expired.', 410, { code: 'TRANSPORT_EXPIRED' });
  }

  if (replayNonce && String(replayNonce).trim() !== String(row.replay_nonce)) {
    throw new McpServiceError('Invalid replayNonce for this Transport request.', 403, {
      code: 'TRANSPORT_NONCE_INVALID'
    });
  }

  // Enforce multi-party consent before any state mutation
  if (row.source_consent_status !== 'approved' || row.target_consent_status !== 'approved') {
    throw new McpServiceError(
      `Multi-party consent incomplete (source: ${row.source_consent_status}, target: ${row.target_consent_status}).`,
      403,
      {
        code: 'TRANSPORT_CONSENT_INCOMPLETE',
        sourceConsentStatus: row.source_consent_status,
        targetConsentStatus: row.target_consent_status
      }
    );
  }

  if (!internalSystemApproval && isAgentRequest) {
    // Agents may trigger execution ONLY if both humans/DAOs already approved and a valid replayNonce is supplied
    if (!replayNonce) {
      throw new McpServiceError(
        'Agents must present the approved replayNonce to execute a consented Transport.',
        403,
        { code: 'TRANSPORT_NONCE_REQUIRED' }
      );
    }
  } else if (!internalSystemApproval && !user) {
    throw new McpServiceError('Authentication required to execute Transport.', 401);
  }

  const loadedSc = await loadSculptureWithTransform(db, row.sculpture_id);
  if (!loadedSc) {
    throw new McpServiceError('Target Object no longer exists or is hidden.', 404, {
      code: 'SCULPTURE_NOT_FOUND'
    });
  }
  const scRow = loadedSc.row;

  // Re-verify live size/cavity fit right before atomic move
  const { parcel: targetParcel, parcelVolume, centerLat, centerLng, existingItems } =
    await loadParcelVolumeAndItems(db, row.target_parcel_id, row.sculpture_id);
  const scObj = loadedSc.scObj;
  const baseDims = extractSculptureBaseDimensions(scObj);
  const storedAnchor = parseJsonSafe(row.target_anchor_json, {});
  let appliedAnchor = {
    dx: Number(storedAnchor.dx || 0),
    dy: Math.max(0, Number(storedAnchor.dy || 0)),
    dz: Number(storedAnchor.dz || 0),
    yaw: Number(storedAnchor.yaw || 0),
    pitch: Number(storedAnchor.pitch || 0),
    roll: Number(storedAnchor.roll || 0),
    scale: Number(storedAnchor.scale || extractSculptureScale(scObj))
  };

  const liveFit = evaluateModelFitInParcel({
    parcelVolume,
    bbox: baseDims,
    modelScale: appliedAnchor.scale,
    anchorOffset: appliedAnchor,
    existingItems
  });
  if (!liveFit.fits) {
    if (liveFit.autoFitPlacement?.ok) {
      appliedAnchor = {
        dx: Number(liveFit.autoFitPlacement.dx || 0),
        dy: Math.max(0, Number(liveFit.autoFitPlacement.dy || 0)),
        dz: Number(liveFit.autoFitPlacement.dz || 0),
        yaw: Number(liveFit.autoFitPlacement.yaw ?? appliedAnchor.yaw),
        pitch: Number(liveFit.autoFitPlacement.pitch ?? appliedAnchor.pitch),
        roll: Number(liveFit.autoFitPlacement.roll ?? appliedAnchor.roll),
        scale: Number(liveFit.autoFitPlacement.scale || appliedAnchor.scale)
      };
    } else {
      throw new McpServiceError(
        'Destination Land cavity is no longer large enough for this Object.',
        409,
        { code: 'TRANSPORT_CAVITY_FIT_FAILED' }
      );
    }
  }

  const now = new Date().toISOString();

  // Atomically consume single-use replayNonce (guards against concurrent double-execute race)
  const consumeRes = await db.run(
    `UPDATE transport_requests
     SET nonce_consumed_at = ?, updated_at = ?
     WHERE id = ? AND nonce_consumed_at = '' AND status IN ('pending', 'ready')`,
    [now, now, cleanId]
  );
  if (Number(consumeRes?.changes ?? 1) === 0) {
    throw new McpServiceError('Transport replay nonce was already consumed.', 409, {
      code: 'TRANSPORT_NONCE_REPLAYED'
    });
  }

  const worldPos = parcelLocalOffsetToWorldLatLng(
    centerLat,
    centerLng,
    appliedAnchor.dx,
    appliedAnchor.dz,
    parcelVolume.rotationDeg || 0
  );
  const nextLat = Number.isFinite(Number(worldPos?.lat)) ? Number(worldPos.lat) : centerLat;
  const nextLng = Number.isFinite(Number(worldPos?.lng)) ? Number(worldPos.lng) : centerLng;

  const nextMeshStats = {
    ...(loadedSc.meshStats || {}),
    transformScale: appliedAnchor.scale,
    transformPitch: appliedAnchor.pitch,
    transformRoll: appliedAnchor.roll
  };

  // Move sculpture to target Land across canonical sculptures + sculpture_anchors + sculpture_models tables
  await db.run(
    'UPDATE sculptures SET parcel_id = ?, geohash = ?, lat = ?, lng = ? WHERE id = ?',
    [
      targetParcel.parcelId,
      targetParcel.geohash || scRow.geohash || '',
      nextLat,
      nextLng,
      row.sculpture_id
    ]
  );

  await db.run(
    `INSERT INTO sculpture_anchors (
      sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, mesh_stats_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sculpture_id) DO UPDATE SET
      parcel_id = excluded.parcel_id,
      dx = excluded.dx,
      dy = excluded.dy,
      dz = excluded.dz,
      yaw = excluded.yaw,
      mesh_stats_json = excluded.mesh_stats_json,
      updated_at = excluded.updated_at`,
    [
      row.sculpture_id,
      targetParcel.parcelId,
      appliedAnchor.dx,
      appliedAnchor.dy,
      appliedAnchor.dz,
      appliedAnchor.yaw,
      Number(scRow.current_rev || 1),
      JSON.stringify(nextMeshStats),
      now
    ]
  );

  await db
    .run('UPDATE sculpture_models SET parcel_id = ?, scale = ?, updated_at = ? WHERE sculpture_id = ?', [
      targetParcel.parcelId,
      appliedAnchor.scale,
      now,
      row.sculpture_id
    ])
    .catch(() => {});

  // Apply feature persistence policy chosen by receiving Landholder/DAO (default: keep_all)
  const resolvedPolicy = normalizeFeaturePersistencePolicy(
    featurePersistencePolicy || row.resolved_persistence_policy || row.feature_persistence_policy
  );

  let triggersKept = 0;
  let triggersStripped = 0;
  let linksKept = 0;
  let linksStripped = 0;
  let strippedFeaturesSnapshot = null;

  const captureRedactedTriggers = async () => {
    const rows =
      (await db
        .all('SELECT * FROM land_triggers WHERE sculpture_id = ? AND enabled = 1', [row.sculpture_id])
        .catch(() => [])) || [];
    return rows.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description || '',
      triggerType: t.trigger_type,
      isHidden: Boolean(t.is_hidden),
      unlockMode: t.unlock_mode || 'none',
      unlockHint: t.unlock_hint || '',
      proximityRadiusM: Number(t.proximity_radius_m || 6),
      actionType: t.action_type,
      actionPayload: parseJsonSafe(t.action_payload_json, {}),
      physicsMeta: parseJsonSafe(t.physics_meta_json, {}),
      cooldownSec: Number(t.cooldown_sec || 0)
    }));
  };

  const captureRedactedLinks = async () => {
    const rows =
      (await db
        .all('SELECT * FROM entity_links WHERE sculpture_id = ? AND enabled = 1', [row.sculpture_id])
        .catch(() => [])) || [];
    return rows.map((l) => ({
      id: l.id,
      title: l.title,
      description: l.description || '',
      linkType: l.link_type,
      direction: l.direction,
      targetUrl: l.is_hidden ? '' : l.target_url || '',
      targetParcelId: l.target_parcel_id || '',
      surfaceAttachment: parseJsonSafe(l.surface_attachment_json, {}),
      isHidden: Boolean(l.is_hidden),
      fullResPolicy: l.full_res_policy || 'creator_url'
    }));
  };

  if (resolvedPolicy === 'keep_all') {
    const trRes = await db.run(
      'UPDATE land_triggers SET parcel_id = ?, updated_at = ? WHERE sculpture_id = ? AND enabled = 1',
      [targetParcel.parcelId, now, row.sculpture_id]
    );
    const lnRes = await db.run(
      'UPDATE entity_links SET parcel_id = ?, updated_at = ? WHERE sculpture_id = ? AND enabled = 1',
      [targetParcel.parcelId, now, row.sculpture_id]
    );
    triggersKept = Number(trRes?.changes || 0);
    linksKept = Number(lnRes?.changes || 0);
  } else if (resolvedPolicy === 'keep_links_only') {
    const archivedTriggers = await captureRedactedTriggers();
    const trRes = await db.run(
      'UPDATE land_triggers SET enabled = 0, updated_at = ? WHERE sculpture_id = ? AND enabled = 1',
      [now, row.sculpture_id]
    );
    const lnRes = await db.run(
      'UPDATE entity_links SET parcel_id = ?, updated_at = ? WHERE sculpture_id = ? AND enabled = 1',
      [targetParcel.parcelId, now, row.sculpture_id]
    );
    triggersStripped = Number(trRes?.changes || 0);
    linksKept = Number(lnRes?.changes || 0);
    if (archivedTriggers.length > 0) {
      strippedFeaturesSnapshot = {
        readOnly: true,
        capturedAt: now,
        policy: resolvedPolicy,
        fromParcelId: row.source_parcel_id,
        toParcelId: targetParcel.parcelId,
        sculptureId: row.sculpture_id,
        triggers: archivedTriggers,
        links: []
      };
    }
  } else {
    // strip_all — archive read-only JSON snapshot before disabling so sender can restore later
    const [archivedTriggers, archivedLinks] = await Promise.all([
      captureRedactedTriggers(),
      captureRedactedLinks()
    ]);
    const trRes = await db.run(
      'UPDATE land_triggers SET enabled = 0, updated_at = ? WHERE sculpture_id = ? AND enabled = 1',
      [now, row.sculpture_id]
    );
    const lnRes = await db.run(
      'UPDATE entity_links SET enabled = 0, updated_at = ? WHERE sculpture_id = ? AND enabled = 1',
      [now, row.sculpture_id]
    );
    triggersStripped = Number(trRes?.changes || 0);
    linksStripped = Number(lnRes?.changes || 0);
    if (archivedTriggers.length > 0 || archivedLinks.length > 0) {
      strippedFeaturesSnapshot = {
        readOnly: true,
        capturedAt: now,
        policy: resolvedPolicy,
        fromParcelId: row.source_parcel_id,
        toParcelId: targetParcel.parcelId,
        sculptureId: row.sculpture_id,
        triggers: archivedTriggers,
        links: archivedLinks
      };
    }
  }

  const execution = {
    sculptureId: row.sculpture_id,
    fromParcelId: row.source_parcel_id,
    toParcelId: targetParcel.parcelId,
    resolvedPersistencePolicy: resolvedPolicy,
    triggersKept,
    triggersStripped,
    linksKept,
    linksStripped,
    strippedFeaturesSnapshot,
    appliedAnchor,
    lat: nextLat,
    lng: nextLng,
    executedBySub: user?.id || user?.sub || 'system',
    executedByPairing: pairing?.code || '',
    executedAt: now
  };

  await db.run(
    `UPDATE transport_requests
     SET status = 'executed',
         resolved_persistence_policy = ?,
         target_anchor_json = ?,
         execution_result_json = ?,
         executed_at = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      resolvedPolicy,
      JSON.stringify(appliedAnchor),
      JSON.stringify(execution),
      now,
      now,
      cleanId
    ]
  );

  // Notify requester that the Transport executed
  if (row.requested_by_sub) {
    await createNotification(db, {
      userSub: row.requested_by_sub,
      category: 'governance_proposals',
      severity: 'info',
      title: `Transport complete: ${scRow.title || row.sculpture_id}`,
      message: `Moved from ${row.source_parcel_id} to ${targetParcel.parcelId} (${resolvedPolicy.replace(/_/g, ' ')}).`,
      parcelId: targetParcel.parcelId,
      sculptureId: row.sculpture_id,
      actionType: 'open_land',
      actionLabel: 'View destination Land',
      meta: { transportId: cleanId, resolvedPersistencePolicy: resolvedPolicy },
      dedupeKey: `transport_exec_${cleanId}`
    }).catch(() => {});
  }

  const finalRow = await db.get('SELECT * FROM transport_requests WHERE id = ?', [cleanId]);
  return {
    transport: serializeTransportRow(finalRow),
    execution
  };
}

/**
 * Called by `proposalQueueService.mjs` whenever an outbound or inbound Transport proposal is accepted or rejected.
 * Automatically executes the Transport as soon as BOTH source & target consents are approved!
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   transportId: string,
 *   direction: 'outbound' | 'inbound',
 *   decision: 'accept' | 'reject',
 *   featurePersistencePolicy?: string
 * }} params
 */
export async function applyTransportConsentDecision(
  db,
  { transportId, direction, decision, featurePersistencePolicy = '' }
) {
  const cleanId = String(transportId || '').trim();
  if (!cleanId) return { updated: false };

  const row = await db.get('SELECT * FROM transport_requests WHERE id = ?', [cleanId]);
  if (!row) return { updated: false };
  if (row.status === 'executed' || row.status === 'rejected') {
    return { updated: false, transport: serializeTransportRow(row) };
  }

  const now = new Date().toISOString();
  if (decision === 'reject') {
    const col = direction === 'outbound' ? 'source_consent_status' : 'target_consent_status';
    await db.run(
      `UPDATE transport_requests SET ${col} = 'rejected', status = 'rejected', updated_at = ? WHERE id = ?`,
      [now, cleanId]
    );
    const rejectedRow = await db.get('SELECT * FROM transport_requests WHERE id = ?', [cleanId]);
    return { updated: true, status: 'rejected', transport: serializeTransportRow(rejectedRow) };
  }

  const nextSource = direction === 'outbound' ? 'approved' : row.source_consent_status;
  const nextTarget = direction === 'inbound' ? 'approved' : row.target_consent_status;
  const nextResolvedPolicy =
    direction === 'inbound'
      ? normalizeFeaturePersistencePolicy(featurePersistencePolicy || row.feature_persistence_policy)
      : row.resolved_persistence_policy;

  const readyNow = nextSource === 'approved' && nextTarget === 'approved';
  await db.run(
    `UPDATE transport_requests
     SET source_consent_status = ?,
         target_consent_status = ?,
         resolved_persistence_policy = ?,
         status = ?,
         updated_at = ?
     WHERE id = ?`,
    [nextSource, nextTarget, nextResolvedPolicy, readyNow ? 'ready' : 'pending', now, cleanId]
  );

  if (readyNow) {
    const execRes = await executeTransportRequest(db, {
      transportId: cleanId,
      replayNonce: row.replay_nonce,
      featurePersistencePolicy: nextResolvedPolicy || row.feature_persistence_policy,
      internalSystemApproval: true
    });
    return {
      updated: true,
      executed: true,
      status: 'executed',
      transport: execRes.transport,
      execution: execRes.execution
    };
  }

  const updatedRow = await db.get('SELECT * FROM transport_requests WHERE id = ?', [cleanId]);
  return {
    updated: true,
    executed: false,
    status: 'pending',
    transport: serializeTransportRow(updatedRow)
  };
}

/**
 * Lists Transport requests involving a Land (source or target) or Object.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId?: string, sculptureId?: string, status?: string, limit?: number }} [params]
 */
export async function listTransportRequests(
  db,
  { parcelId = '', sculptureId = '', status = '', limit = 50 } = {}
) {
  const where = [];
  const params = [];
  if (parcelId) {
    const cleanP = normalizeParcelId(parcelId);
    where.push('(source_parcel_id = ? OR target_parcel_id = ?)');
    params.push(cleanP, cleanP);
  }
  if (sculptureId) {
    where.push('sculpture_id = ?');
    params.push(String(sculptureId).trim());
  }
  if (status) {
    where.push('status = ?');
    params.push(String(status).trim().toLowerCase());
  }
  const cleanLimit = Math.min(100, Math.max(1, Number(limit || 50)));
  const sql = `SELECT * FROM transport_requests ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
  params.push(cleanLimit);
  const rows = await db.all(sql, params);
  return {
    transports: (rows || []).map(serializeTransportRow),
    total: (rows || []).length
  };
}
