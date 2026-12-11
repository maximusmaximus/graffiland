// @ts-check
/**
 * Unified Land Activity Space & Level-Building Preflight Service (`shared/activitySpaceService.mjs`).
 *
 * Lets both human creators and AI Agents inspect a Land in a single call before composing a
 * custom multi-stage `spray-activity-v1` level:
 * - Oriented 3D Land volume bounds (`dx`, `dy`, `dz`, `widthMeters`, `depthMeters`, `heightMeters`, `rotationDeg`)
 * - Existing visible sculptures / 3D pieces projected into parcel-local meters (ready to bind via `sculptureId`)
 * - Estimated occupied vs. free floor area and suggested open `(dx, dz)` candidate spots
 * - Existing triggers, links, physical keys, checkpoint groups, activities, and pending proposal counts
 * - Governance & verification path (`public_edit_mode`, `freeze_placements`, First-Spark Co-Curator, active Land DAO)
 * - Remaining `open_direct` external checkpoint direct-add allowance (`50`/batch, `200` cumulative)
 *
 * Also exposes `validateActivityForParcel` for dry-running a custom level JSON against real parcel
 * bounds and verifying every referenced `sculptureId` exists on that Land before proposing.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { normalizeParcelId } from './mcp/helpers.mjs';
import { requireExistingParcel, resolveActorLandRole } from './frameworkPermissions.mjs';
import { geoToParcelLocalPoint, validateCheckpointInsideParcel } from './checkpointGeometry.mjs';
import {
  MAX_CHECKPOINTS_PER_BATCH,
  OPEN_DIRECT_MAX_BATCH_CHECKPOINTS,
  OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS,
  extractParcelVolumeMetrics
} from './checkpointService.mjs';
import { computeScaledTimerSec } from './activityDemoSpecs.mjs';
import { validateActivityDefinition } from './activityBuilderService.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

/**
 * Estimates a conservative circular horizontal radius (meters) for an existing piece on a Land
 * from stored model scale or voxel count (explicitly tagged as an estimate in API responses).
 * @param {any} row
 */
function estimatePieceFootprint(row) {
  const modelFormat = String(row?.model_format || '').trim();
  const scale = Number(row?.scale || 0);
  if (modelFormat && Number.isFinite(scale) && scale > 0) {
    const radiusM = round2(Math.max(0.45, Math.min(8, scale * 0.75)));
    return { radiusM, footprintAreaSqM: round2(Math.PI * radiusM * radiusM), method: 'model_scale' };
  }
  const voxels = Math.max(0, Number(row?.voxel_count || 0));
  if (voxels > 0) {
    const radiusM = round2(Math.max(0.4, Math.min(6, Math.cbrt(voxels) * 0.28)));
    return { radiusM, footprintAreaSqM: round2(Math.PI * radiusM * radiusM), method: 'voxel_count_heuristic' };
  }
  return { radiusM: 0.75, footprintAreaSqM: round2(Math.PI * 0.75 * 0.75), method: 'default_pedestal' };
}

/**
 * Finds up to `maxSpots` candidate open parcel-local `(dx, dz)` coordinates spaced cleanly inside
 * the Land boundary and away from estimated piece centers.
 * @param {{ widthMeters: number, depthMeters: number }} vol
 * @param {Array<{ dx: number, dz: number, estimatedRadiusM: number }>} pieces
 * @param {number} [maxSpots]
 */
function findSuggestedOpenSpots(vol, pieces, maxSpots = 6) {
  const marginX = Math.min(1.5, vol.widthMeters * 0.18);
  const marginZ = Math.min(1.5, vol.depthMeters * 0.18);
  const spanX = Math.max(0.5, vol.widthMeters / 2 - marginX);
  const spanZ = Math.max(0.5, vol.depthMeters / 2 - marginZ);
  const gridSteps = 5;
  /** @type {Array<{ dx: number, dz: number, clearanceM: number }>} */
  const candidates = [];

  for (let ix = 0; ix < gridSteps; ix += 1) {
    const ux = (ix / (gridSteps - 1)) * 2 - 1;
    const dx = round2(ux * spanX);
    for (let iz = 0; iz < gridSteps; iz += 1) {
      const uz = (iz / (gridSteps - 1)) * 2 - 1;
      const dz = round2(uz * spanZ);
      let minClearance = Math.min(vol.widthMeters / 2 - Math.abs(dx), vol.depthMeters / 2 - Math.abs(dz));
      for (const p of pieces) {
        const edgeDist = Math.hypot(dx - p.dx, dz - p.dz) - p.estimatedRadiusM;
        if (edgeDist < minClearance) minClearance = edgeDist;
      }
      if (minClearance >= 0.4) {
        candidates.push({ dx, dz, clearanceM: round2(minClearance) });
      }
    }
  }

  candidates.sort((a, b) => b.clearanceM - a.clearanceM);
  /** @type {Array<{ dx: number, dz: number, clearanceM: number }>} */
  const picked = [];
  const minSpacing = Math.max(1.4, Math.min(3.5, Math.min(vol.widthMeters, vol.depthMeters) * 0.22));
  for (const c of candidates) {
    if (picked.length >= maxSpots) break;
    if (picked.every((p) => Math.hypot(c.dx - p.dx, c.dz - p.dz) >= minSpacing)) {
      picked.push(c);
    }
  }
  return picked;
}

/**
 * Inspects a Land's 3D volume, existing interactive pieces, estimated free space, governance/approval
 * stakeholders, and the caller's remaining direct-add quotas.
 *
 * @param {DbAdapter} db
 * @param {{
 *   parcelId: string,
 *   user?: any,
 *   signerAddress?: string,
 *   isAgentRequest?: boolean,
 *   pairing?: any
 * }} params
 */
export async function inspectLandActivitySpace(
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
  const pid = roleCtx.parcel.parcelId;
  const vol = extractParcelVolumeMetrics(roleCtx.parcel);

  const [
    sculptureRows,
    curationRow,
    countsRow,
    pendingProposalsRow,
    contribRow
  ] = await Promise.all([
    db
      .all(
        `SELECT s.id, s.title, s.lat, s.lng, s.altitude, s.voxel_count, s.creator_name, s.created_at,
                sm.model_format, sm.scale,
                sl.layer_role, sl.agent_name
         FROM sculptures s
         LEFT JOIN sculpture_models sm ON sm.sculpture_id = s.id
         LEFT JOIN sculpture_layers sl ON sl.sculpture_id = s.id
         WHERE s.parcel_id = ? AND s.hidden = 0
         ORDER BY s.created_at ASC
         LIMIT 100`,
        [pid]
      )
      .catch(() => []),
    db
      .get('SELECT custom_name, featured_sculpture_id FROM parcel_curations WHERE parcel_id = ?', [pid])
      .catch(() => null),
    Promise.all([
      db.get("SELECT COUNT(*) AS cnt FROM land_activities WHERE parcel_id = ? AND status = 'active'", [pid]).catch(() => ({ cnt: 0 })),
      db.get('SELECT COUNT(*) AS cnt FROM land_triggers WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0 })),
      db.get('SELECT COUNT(*) AS cnt FROM entity_links WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0 })),
      db.get('SELECT COUNT(*) AS cnt FROM physical_key_objects WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0 })),
      db.get('SELECT COUNT(*) AS cnt, COALESCE(SUM(checkpoint_count), 0) AS zones FROM land_checkpoint_groups WHERE parcel_id = ? AND enabled = 1', [pid]).catch(() => ({ cnt: 0, zones: 0 }))
    ]),
    db
      .get("SELECT COUNT(*) AS cnt FROM proposal_queues WHERE parcel_id = ? AND status = 'pending'", [pid])
      .catch(() => ({ cnt: 0 })),
    roleCtx.actorSub
      ? db
          .get(
            'SELECT added_count FROM checkpoint_external_contributions WHERE parcel_id = ? AND actor_sub = ?',
            [pid, roleCtx.actorSub]
          )
          .catch(() => null)
      : Promise.resolve(null)
  ]);

  const [actCnt, trigCnt, linkCnt, keyCnt, cpGrpCnt] = countsRow;

  const pieces = (sculptureRows || []).map((r) => {
    const hasGeo = Number.isFinite(Number(r.lat)) && Number.isFinite(Number(r.lng)) && (Number(r.lat) !== 0 || Number(r.lng) !== 0);
    const local = hasGeo
      ? geoToParcelLocalPoint(
          { lat: Number(r.lat), lng: Number(r.lng), altitudeM: r.altitude ?? undefined },
          vol
        )
      : { dx: 0, dy: 0, dz: 0 };
    const fp = estimatePieceFootprint(r);
    return {
      sculptureId: r.id,
      title: r.title || 'Untitled Piece',
      kind: r.model_format ? `3d_model:${r.model_format}` : 'voxels',
      layerRole: r.layer_role || 'artist_work',
      creatorName: r.agent_name || r.creator_name || '',
      isFeatured: Boolean(curationRow?.featured_sculpture_id && curationRow.featured_sculpture_id === r.id),
      dx: round2(local.dx),
      dy: round2(local.dy),
      dz: round2(local.dz),
      scale: Number(r.scale || 1),
      voxelCount: Number(r.voxel_count || 0),
      estimatedRadiusM: fp.radiusM,
      estimatedFootprintSqM: fp.footprintAreaSqM,
      footprintEstimateMethod: fp.method
    };
  });

  const floorAreaSqM = round2(vol.widthMeters * vol.depthMeters);
  const rawOccupied = pieces.reduce((acc, p) => acc + p.estimatedFootprintSqM, 0);
  const estimatedOccupiedSqM = round2(Math.min(floorAreaSqM, rawOccupied));
  const estimatedFreeFloorSqM = round2(Math.max(0, floorAreaSqM - estimatedOccupiedSqM));
  const occupiedFloorPct = floorAreaSqM > 0 ? round2((estimatedOccupiedSqM / floorAreaSqM) * 100) : 0;
  const suggestedOpenSpots = findSuggestedOpenSpots(vol, pieces, 6);

  const editMode = String(roleCtx.landSettings?.publicEditMode || 'proposal_required');
  const frozen = Boolean(roleCtx.landSettings?.frozen);
  const isExternalActor = !roleCtx.isLandholderPreDao && !roleCtx.isDaoMember;
  const externalUsed = Number(contribRow?.added_count || 0);
  const externalRemaining = Math.max(0, OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS - externalUsed);

  let expectedApprovalPath = 'proposal_queue_landholder';
  let approvalSummary =
    'Submissions queue in the typed proposal queue for the human Landholder to preview and Accept or Reject.';
  if (frozen && isExternalActor) {
    expectedApprovalPath = 'blocked_frozen';
    approvalSummary = 'Land placements are currently frozen by the owner or moderation; external submissions are blocked.';
  } else if (isExternalActor && editMode === 'restricted') {
    expectedApprovalPath = 'blocked_restricted';
    approvalSummary = 'This Land is set to restricted; only the Landholder or active DAO members can add activities.';
  } else if (roleCtx.isDaoActive) {
    expectedApprovalPath = 'proposal_queue_dao_quorum';
    approvalSummary = `Full-delegation Land DAO (${roleCtx.dao.preset}, quorum ${roleCtx.dao.quorumThreshold} of ${roleCtx.dao.members.length}) votes strictly Accept/Reject on all submissions.`;
  } else if (!roleCtx.isAgent && roleCtx.isLandholderPreDao) {
    expectedApprovalPath = 'direct_publish';
    approvalSummary = 'You are the pre-DAO human Landholder; submissions publish immediately (pass proposeOnly: true to stage a draft proposal).';
  } else if (editMode === 'open_direct') {
    expectedApprovalPath = 'open_direct_with_checkpoint_cap';
    approvalSummary = `Open-direct Land: publishes immediately up to ${OPEN_DIRECT_MAX_BATCH_CHECKPOINTS} checkpoints/batch and ${OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS} cumulative (${externalRemaining} remaining for your account); larger batches auto-route to human approval. Pass proposeOnly: true anytime to request human preview first.`;
  } else if (roleCtx.parcel.hasDistinctFirstSpark) {
    expectedApprovalPath = 'proposal_queue_with_co_curator';
    approvalSummary = 'Agent-awakened Land: submissions enter the proposal queue where either the Land Steward or permanent First-Spark Human Co-Curator can Accept or Reject.';
  }

  const footprintSpanM = Math.max(vol.widthMeters, vol.depthMeters);

  return {
    parcelId: pid,
    displayName: String(curationRow?.custom_name || '').trim() || pid,
    callerRole: roleCtx.role,
    isAgent: roleCtx.isAgent,
    volume: {
      ...vol,
      halfWidthM: round2(vol.widthMeters / 2),
      halfDepthM: round2(vol.depthMeters / 2),
      floorAreaSqM,
      estimatedOccupiedSqM,
      estimatedFreeFloorSqM,
      occupiedFloorPct,
      hasOpenFloorSpace: estimatedFreeFloorSqM >= 4 && suggestedOpenSpots.length > 0,
      hasVerticalHeadroom: vol.heightMeters >= 3.0,
      note: 'Spatial triggers, links, and checkpoints are non-blocking AR zones anchored in parcel-local (dx, dy, dz) meters; estimatedOccupiedSqM sums approximate piece footprints from model scale / voxel count.'
    },
    recommendedTimersSec: {
      shortCourseBaseline60: computeScaledTimerSec(footprintSpanM, 60, { minSec: 30, maxSec: 180 }),
      trajectoryBaseline90: computeScaledTimerSec(footprintSpanM, 90, { minSec: 45, maxSec: 300 }),
      circuitBaseline120: computeScaledTimerSec(footprintSpanM, 120, { minSec: 45, maxSec: 360 })
    },
    piecesCount: pieces.length,
    pieces,
    suggestedOpenSpots,
    existingPrimitives: {
      activities: Number(actCnt?.cnt || 0),
      triggers: Number(trigCnt?.cnt || 0),
      links: Number(linkCnt?.cnt || 0),
      physicalKeys: Number(keyCnt?.cnt || 0),
      checkpointGroups: Number(cpGrpCnt?.cnt || 0),
      totalCheckpoints: Number(cpGrpCnt?.zones || 0),
      pendingProposals: Number(pendingProposalsRow?.cnt || 0)
    },
    governance: {
      publicEditMode: editMode,
      frozen,
      allowPublicTriggers: Boolean(roleCtx.landSettings?.allowPublicTriggers),
      allowPublicLinks: Boolean(roleCtx.landSettings?.allowPublicLinks),
      requireSculptureApproval: Boolean(roleCtx.landSettings?.requireApproval),
      hasFirstSparkCoCurator: Boolean(roleCtx.parcel.hasDistinctFirstSpark),
      isDaoActive: Boolean(roleCtx.isDaoActive),
      dao: roleCtx.dao
        ? {
            preset: roleCtx.dao.preset,
            quorumThreshold: roleCtx.dao.quorumThreshold,
            memberCount: roleCtx.dao.members.length,
            memberCap: roleCtx.dao.memberCap,
            requirePresenceProposals: roleCtx.dao.requirePresenceProposals,
            requirePresenceMajorDecisions: roleCtx.dao.requirePresenceMajorDecisions,
            requirePolMajorDecisions: roleCtx.dao.requirePolMajorDecisions
          }
        : null,
      expectedApprovalPath,
      approvalSummary
    },
    quotas: {
      maxTriggersPerActivity: 40,
      maxLinksPerActivity: 20,
      maxTransportsPerActivity: 10,
      maxConsensusKeysPerActivity: 5,
      maxInlineCheckpointsPerGroup: MAX_CHECKPOINTS_PER_BATCH,
      maxCheckpointsPerBatch: MAX_CHECKPOINTS_PER_BATCH,
      totalCheckpointsPerLand: 'unlimited',
      openDirectExternalBatchCap: OPEN_DIRECT_MAX_BATCH_CHECKPOINTS,
      openDirectExternalCumulativeCap: OPEN_DIRECT_MAX_CUMULATIVE_CHECKPOINTS,
      callerExternalCheckpointsUsed: externalUsed,
      callerExternalCheckpointsRemaining: externalRemaining
    }
  };
}

/**
 * Validates a `spray-activity-v1` JSON definition and, when `parcelId` is supplied, also verifies
 * target Land existence, referenced `sculptureId` bindings, cross-Land portal target, vault custom
 * slash-command uniqueness, and inline checkpoint 3D bounds against the parcel's oriented volume.
 *
 * @param {DbAdapter} db
 * @param {{ definition: Record<string, any>, parcelId?: string }} params
 */
export async function validateActivityForParcel(db, { definition, parcelId = '' }) {
  const base = validateActivityDefinition(definition);
  const cleanPid = normalizeParcelId(parcelId);
  if (!cleanPid || !db) {
    return base;
  }

  const errors = [...(base.errors || [])];
  /** @type {string[]} */
  const spaceWarnings = [];
  let parcel;
  try {
    parcel = await requireExistingParcel(db, cleanPid);
  } catch (err) {
    errors.push(err?.message || `Parcel ${cleanPid} not found.`);
    return { ...base, valid: false, errors, parcelId: cleanPid, spaceWarnings };
  }

  const vol = extractParcelVolumeMetrics(parcel);
  const def = base.normalized;
  if (!def) {
    return { ...base, valid: false, errors, parcelId: parcel.parcelId, parcelVolume: vol, spaceWarnings };
  }

  // Verify every referenced sculptureId exists (visible) on this exact Land
  const referencedIds = new Set();
  for (const t of def.triggers || []) {
    if (t.sculptureId) referencedIds.add(String(t.sculptureId).trim());
  }
  for (const l of def.links || []) {
    if (l.sculptureId) referencedIds.add(String(l.sculptureId).trim());
  }
  for (const tr of def.transports || []) {
    if (tr.sculptureId) referencedIds.add(String(tr.sculptureId).trim());
  }
  if (referencedIds.size > 0) {
    const idList = Array.from(referencedIds).slice(0, 50);
    const ph = idList.map(() => '?').join(', ');
    const foundRows = await db
      .all(`SELECT id, parcel_id, hidden FROM sculptures WHERE id IN (${ph})`, idList)
      .catch(() => []);
    const byId = new Map((foundRows || []).map((r) => [String(r.id), r]));
    for (const sid of idList) {
      const match = byId.get(sid);
      if (!match) {
        errors.push(`Referenced sculptureId "${sid}" does not exist.`);
      } else if (normalizeParcelId(match.parcel_id) !== parcel.parcelId) {
        errors.push(`Referenced sculptureId "${sid}" belongs to ${match.parcel_id}, not ${parcel.parcelId}.`);
      } else if (Number(match.hidden || 0) !== 0) {
        errors.push(`Referenced sculptureId "${sid}" is hidden and cannot be targeted.`);
      }
    }
  }

  // Verify live-deploy cross-Land portal & vault guardrails during dry-run
  if (def.templateId === 'cross-land-portal-hop') {
    const destId = normalizeParcelId(
      (def.links || []).find((l) => l.linkType === 'transport')?.targetParcelId ||
        def.transports?.[0]?.targetParcelId ||
        ''
    );
    if (!destId) {
      errors.push('Cross-Land Portal Hop requires a destination targetParcelId.');
    } else if (destId === parcel.parcelId) {
      errors.push('Destination targetParcelId must be a different Land than the origin.');
    } else {
      try {
        await requireExistingParcel(db, destId);
      } catch {
        errors.push(`Destination Land "${destId}" does not exist.`);
      }
    }
  }
  if (def.templateId === 'secret-phrase-vault') {
    const cmdTrig = (def.triggers || []).find((t) => t.triggerType === 'chat_command');
    const cleanCmd = String(cmdTrig?.chatCommand || '').trim().toLowerCase();
    const normCmd = cleanCmd ? (cleanCmd.startsWith('/') ? cleanCmd : `/${cleanCmd}`) : '';
    if (!normCmd || normCmd.length < 2) {
      errors.push('Secret Phrase Vault requires a custom secret /command before deploying live.');
    } else if (normCmd === '/aurora') {
      errors.push('Choose a unique secret /command (do not reuse the public /aurora demo phrase).');
    }
  }

  // Check checkpoint 3D bounds & scaled default timers
  const footprintSpanM = Math.max(vol.widthMeters, vol.depthMeters);
  let totalInlineCheckpoints = 0;
  /** @type {Array<{ groupIndex: number, name: string, baselineSec: number, scaledSec: number }>} */
  const scaledGroupTimers = [];
  for (let gi = 0; gi < (def.checkpointGroups || []).length; gi += 1) {
    const cg = def.checkpointGroups[gi];
    const cps = Array.isArray(cg.checkpoints) ? cg.checkpoints : [];
    totalInlineCheckpoints += cps.length;
    if (cg.resetWindowSec > 0) {
      const scaledSec = cg.disableFootprintTimerScale
        ? cg.resetWindowSec
        : computeScaledTimerSec(footprintSpanM, cg.resetWindowSec, { minSec: 30, maxSec: 600 });
      scaledGroupTimers.push({ groupIndex: gi, name: cg.name, baselineSec: cg.resetWindowSec, scaledSec });
    }
    for (let ci = 0; ci < cps.length; ci += 1) {
      const cp = cps[ci];
      const fit = validateCheckpointInsideParcel(cp, vol);
      if (!fit.ok) {
        errors.push(`checkpointGroups[${gi}].checkpoints[${ci}] ("${cp.label}"): ${fit.error}`);
      } else if (!fit.isFullyEnclosed) {
        spaceWarnings.push(
          `checkpointGroups[${gi}].checkpoints[${ci}] ("${cp.label}") anchor is inside bounds, though its outer halo slightly touches the Land border.`
        );
      }
    }
  }

  if (totalInlineCheckpoints > OPEN_DIRECT_MAX_BATCH_CHECKPOINTS) {
    spaceWarnings.push(
      `Contains ${totalInlineCheckpoints} inline checkpoints (> ${OPEN_DIRECT_MAX_BATCH_CHECKPOINTS}). External actors on open_direct Lands will automatically route into the checkpoint/activity approval queue.`
    );
  }

  const settings = await db
    .get('SELECT public_edit_mode, freeze_placements FROM land_settings WHERE parcel_id = ?', [parcel.parcelId])
    .catch(() => null);
  if (settings && Number(settings.freeze_placements || 0) !== 0) {
    spaceWarnings.push('Land placements are currently frozen (freeze_placements = 1); external submissions will be rejected.');
  }

  return {
    ...base,
    valid: errors.length === 0,
    errors,
    parcelId: parcel.parcelId,
    parcelVolume: vol,
    totalInlineCheckpoints,
    scaledGroupTimers,
    spaceWarnings,
    publicEditMode: String(settings?.public_edit_mode || 'proposal_required')
  };
}
