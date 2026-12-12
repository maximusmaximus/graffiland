import { buildAgentSpec } from './agentService.mjs';
import { getAgentProfile } from './agentAuthService.mjs';
import { enforceAbuseGuard, recordPolicyViolationStrike } from './abuseGuard.mjs';
import {
  claimClueUnlockedGrant,
  enterChatBoard,
  initChatBoard,
  postEncryptedChatMessage,
  requestChatGrant
} from './chatService.mjs';
import {
  batchBuildLand,
  claimDormantLand,
  createArtQuest,
  getLandTelemetry,
  scoutLands
} from './agentQuestService.mjs';
import { listArchivedLands } from './landArchiveService.mjs';
import { buildPublicStatusSnapshot } from './statusService.mjs';
import {
  buyLandDeed,
  getLandDeedSummary,
  listLandDeedForSale,
  transferLandDeed
} from './landDeedService.mjs';
import { getLandSecurityPolicy } from './landmarkService.mjs';
import { generateVoxelPrefab } from './proceduralSculpt.mjs';
import { sanitizeVoxels, validatePublishPayload } from '../server/services/moderation.mjs';
import { serializeSculptureRow } from './sculpture.mjs';
import { extractCustomModelInput, validate3dModelUrl } from './model3d.mjs';
import {
  hydrateCatalogUsageCounts,
  listUserCreatedCatalogModels,
  loadUsageCountsMapForSearch,
  resolveCatalogItemReference,
  search3dAssetCatalog
} from './catalogSearchService.mjs';
import { buildParcelShareUrl, slugifyLandTitle } from './landVolume.mjs';
import { buildPublicProfileUrl } from './profileRules.mjs';
import { getPublicProfile, updateUserProfile } from './profileService.mjs';
import {
  McpServiceError,
  checkParcelOwnership,
  checkSculptureEditPermission,
  checkSculptureOrLandOwnership,
  checkSculptureOwnership,
  isUserLandOwner,
  isUserParcelContributor,
  normalizeParcelId,
  resolveParcelPlacementAccess,
  resolvePreferredOwnerWallet,
  resolveUserWalletAddresses,
  upsertAnchorAndRevision,
  validateEditableTitleAndDescription
} from './mcp/helpers.mjs';
import { MCP_TOOLS } from './mcp/toolSchemas.mjs';
import {
  DEFAULT_MCP_PAIRING_TTL_HOURS,
  connectMcpPairing,
  createMcpPairing,
  disconnectMcpPairing,
  listMcpPairings,
  requireActiveMcpPairing
} from './mcp/pairingService.mjs';
import {
  listUserStarredLands,
  starUserLand,
  unstarUserLand,
  updateUserStarredLand
} from './starredLandsService.mjs';
import {
  evaluateOnLandPresence,
  evaluateParcelChatCommand,
  getUserActivityProgress,
  listUserActivityBadges,
  recordUserActivityInteraction,
  resolveEffectiveActivityReward
} from './activityProgressService.mjs';
import { PLAY_DEMO_SPECS } from './activityDemoSpecs.mjs';
import {
  addLandChatWhitelistMember,
  addLandContributor,
  applyCreateSculptureOnLand,
  directOwnerDeleteSculpture,
  directOwnerEraseLand,
  directOwnerRollbackRevision,
  directOwnerSetSculptureVisibility,
  directOwnerUpdateParcel,
  directOwnerUpdateSculpture,
  findAlreadyPublishedDuplicateSculpture,
  getLandSettingsInternal,
  getMyLandsWorkspace,
  getPublicParcelDetail,
  inspectParcelFitForModel,
  listLandChatWhitelist,
  listLandContributorsAndEligible,
  listLandsWithCurations,
  listOwnerLandsAndSculptures,
  listSculptureRevisions,
  preflightCreateSculptureOnLand,
  preflightUpdateSculpture,
  removeLandChatWhitelistMember,
  removeLandContributor,
  supersedeDuplicatePendingPublishes,
  updateLandOgSettings,
  updateLandSettings,
  updateSculptureOgPreview,
  backfillSculptureThumbnailPreview,
  upsertSculptureModelRow,
  validateOrAutoFitMobilePublishOnLand
} from './mcp/landMutations.mjs';
import {
  compactSignaturePayload,
  compactSignatureRequestsMaintenance,
  compactSignatureResult,
  createPublishSignatureRequestForMobile,
  enqueueGuestProposalForLandOwner,
  enqueueSignatureRequest,
  getSignatureRequest,
  getSignatureRequestPreviewModel,
  handlePairedLandMutationViaMcp,
  listPendingSignaturesForUser,
  listSignatureHistoryForUser,
  rejectSignatureRequest,
  signRequestByAgent,
  signRequestByMobile
} from './mcp/signatureService.mjs';
import { fireTrigger, listTriggerAuditLog, listTriggers } from './triggerService.mjs';
import { listLinks } from './linkService.mjs';
import {
  createLinkOrPropose,
  createProposal,
  createTriggerOrPropose,
  deleteLinkOrPropose,
  getProposalStatus,
  listProposals,
  respondToProposal
} from './proposalQueueService.mjs';
import {
  activateLandDao,
  createDaoProposal,
  getLandDao,
  getTreasurySpendExecutionBundle,
  listGovernedLandsForUser,
  recordTreasuryDeposit,
  voteDaoProposal
} from './daoService.mjs';
import {
  executeTransportRequest,
  listTransportRequests,
  proposeEntityTransport,
  resolveViewportTransport
} from './transportService.mjs';
import {
  getConsensusStatus,
  listPhysicalKeyObjects,
  registerPhysicalKeyObject,
  submitConsensusAttestation
} from './consensusKeyService.mjs';
import {
  createActivityOrPropose,
  deleteActivity,
  getActivityById,
  listActivities,
  recordActivityProgress,
  validateActivityDefinition
} from './activityBuilderService.mjs';
import { inspectLandActivitySpace, validateActivityForParcel } from './activitySpaceService.mjs';
import { getActivityTemplate, listActivityTemplates } from './activityTemplates.mjs';
import {
  addCheckpointsBatchOrPropose,
  createCheckpointGroupOrPropose,
  deleteCheckpointGroupOrPropose,
  deleteSingleCheckpoint,
  getCheckpointLeaderboard,
  getCheckpointProgress,
  listCheckpointGroups,
  listCheckpoints,
  recordCheckpointCrossing,
  resetCheckpointProgress,
  updateCheckpointGroupOrPropose
} from './checkpointService.mjs';

export async function directOwnerCreateSculptureOnLand(
  db,
  {
    parcelId,
    user,
    body,
    pinSculptureFn,
    mintSculptureFn,
    notifyMobileFn = null,
    stagedBlobStore = null
  }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const access = await resolveParcelPlacementAccess(db, { parcelId, user });
  if (access.mode === 'guest_requires_owner_approval') {
    await preflightCreateSculptureOnLand(db, {
      parcelCtx: access.parcelCtx,
      payload: body || {}
    });
    return enqueueGuestProposalForLandOwner(db, {
      parcelCtx: access.parcelCtx,
      landOwnerUser: access.landOwnerUser,
      landOwnerAddress: access.landOwnerAddress,
      proposerUser: user,
      payload: body || {},
      agentName: '',
      notifyMobileFn,
      stagedBlobStore
    });
  }
  const ownerAddress = resolvePreferredOwnerWallet(user);
  return applyCreateSculptureOnLand(db, {
    parcelCtx: access.parcelCtx,
    ownerUser: user,
    ownerAddress,
    payload: body || {},
    pinSculptureFn,
    mintSculptureFn,
    proofSeed: `direct:${user.id}`,
    isLandOwner: access.isOwner
  });
}

export {
  DEFAULT_MCP_PAIRING_TTL_HOURS,
  MCP_TOOLS,
  McpServiceError,
  addLandChatWhitelistMember,
  addLandContributor,
  checkParcelOwnership,
  checkSculptureEditPermission,
  checkSculptureOrLandOwnership,
  checkSculptureOwnership,
  compactSignaturePayload,
  compactSignatureRequestsMaintenance,
  compactSignatureResult,
  connectMcpPairing,
  createMcpPairing,
  createPublishSignatureRequestForMobile,
  directOwnerDeleteSculpture,
  directOwnerEraseLand,
  directOwnerRollbackRevision,
  directOwnerSetSculptureVisibility,
  directOwnerUpdateParcel,
  directOwnerUpdateSculpture,
  disconnectMcpPairing,
  enqueueGuestProposalForLandOwner,
  getLandSettingsInternal,
  getMyLandsWorkspace,
  getPublicParcelDetail,
  getSignatureRequest,
  getSignatureRequestPreviewModel,
  inspectParcelFitForModel,
  isUserLandOwner,
  isUserParcelContributor,
  listLandChatWhitelist,
  listLandContributorsAndEligible,
  listLandsWithCurations,
  listMcpPairings,
  listPendingSignaturesForUser,
  listSculptureRevisions,
  listSignatureHistoryForUser,
  rejectSignatureRequest,
  removeLandChatWhitelistMember,
  removeLandContributor,
  requireActiveMcpPairing,
  resolveParcelPlacementAccess,
  resolvePreferredOwnerWallet,
  resolveUserWalletAddresses,
  signRequestByAgent,
  signRequestByMobile,
  findAlreadyPublishedDuplicateSculpture,
  supersedeDuplicatePendingPublishes,
  updateLandOgSettings,
  updateLandSettings,
  updateSculptureOgPreview,
  backfillSculptureThumbnailPreview,
  upsertAnchorAndRevision,
  upsertSculptureModelRow,
  validateOrAutoFitMobilePublishOnLand,
  // Framework PR1 exports
  activateLandDao,
  createDaoProposal,
  createLinkOrPropose,
  createProposal,
  createTriggerOrPropose,
  deleteLinkOrPropose,
  fireTrigger,
  getLandDao,
  getProposalStatus,
  getTreasurySpendExecutionBundle,
  listGovernedLandsForUser,
  listLinks,
  listProposals,
  listTriggerAuditLog,
  listTriggers,
  recordTreasuryDeposit,
  respondToProposal,
  voteDaoProposal,
  resolveViewportTransport,
  proposeEntityTransport,
  executeTransportRequest,
  listTransportRequests,
  registerPhysicalKeyObject,
  listPhysicalKeyObjects,
  submitConsensusAttestation,
  getConsensusStatus,
  validateActivityDefinition,
  createActivityOrPropose,
  deleteActivity,
  listActivities,
  getActivityById,
  recordActivityProgress,
  listActivityTemplates,
  getActivityTemplate,
  createCheckpointGroupOrPropose,
  updateCheckpointGroupOrPropose,
  deleteCheckpointGroupOrPropose,
  addCheckpointsBatchOrPropose,
  deleteSingleCheckpoint,
  listCheckpointGroups,
  listCheckpoints,
  getCheckpointLeaderboard,
  getCheckpointProgress,
  recordCheckpointCrossing,
  resetCheckpointProgress,
  inspectLandActivitySpace,
  validateActivityForParcel
};

export async function handleMcpJsonRpc(
  db,
  {
    rpcBody,
    pairingCode,
    callerUser = null,
    apiOrigin = '',
    pinSculptureFn,
    mintSculptureFn,
    notifyMobileFn,
    emitMetadataUpdateFn = null,
    stagedBlobStore = null,
    offloadLinkPreviewFn = null,
    req = null,
    abuseSecret = '',
    abuseEnv = null
  }
) {
  const id = rpcBody?.id ?? null;
  const method = String(rpcBody?.method || '');
  const params = rpcBody?.params || {};
  const effectiveCode =
    pairingCode || params?.pairingCode || params?.arguments?.pairingCode || '';

  const PUBLIC_STATUS_TOOLS = new Set([
    'get_network_status',
    'get_model_catalog_status',
    'get_feature_status',
    'get_global_stats'
  ]);
  const isAnonymousPublicStatusCall =
    !effectiveCode &&
    !callerUser &&
    method === 'tools/call' &&
    PUBLIC_STATUS_TOOLS.has(String(params?.name || ''));

  let pairing;
  let ownerUser;
  if (isAnonymousPublicStatusCall) {
    ownerUser = null;
    pairing = {
      code: 'PUBLIC-STATUS-READ',
      ownerAddress: '',
      mcpActive: true,
      keyConnected: false,
      agentName: 'Anonymous Status Reader',
      agentAddress: ''
    };
  } else if (!effectiveCode && callerUser?.actorType === 'agent') {
    ownerUser = callerUser;
    pairing = {
      code: 'DIRECT-AGENT-WALLET',
      ownerAddress: callerUser.wallet_address,
      mcpActive: true,
      keyConnected: true,
      agentName: callerUser.name || 'Autonomous Steward',
      agentAddress: callerUser.wallet_address
    };
  } else {
    const active = await requireActiveMcpPairing(db, {
      pairingCode: effectiveCode,
      callerUser
    });
    pairing = active.pairing;
    ownerUser = active.ownerUser;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'graffiland-mcp', version: '1.0.0' },
        capabilities: { tools: {} },
        pairing: {
          code: pairing.code,
          ownerAddress: pairing.ownerAddress,
          mcpActive: true,
          keyConnected: pairing.keyConnected
        }
      }
    };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '');
    const args = params?.arguments || {};

    // Layer 2: Paired & autonomous MCP writes share the owner's abuse budget & cooldowns
    const MCP_TOOL_ABUSE_SCOPE = {
      claim_land: 'land_create',
      put_sculpture_on_land: 'publish',
      load_3d_model_on_land: 'publish',
      batch_build_land: 'publish',
      update_land_parcel: 'land_settings',
      update_land_volume: 'land_settings',
      update_land_settings: 'land_settings',
      update_profile: 'profile_update',
      star_land: 'profile_update',
      update_starred_land: 'profile_update',
      unstar_land: 'profile_update',
      update_land_sculpture: 'social_write',
      delete_land_sculpture: 'social_write',
      set_sculpture_visibility: 'social_write',
      manage_land_chat_whitelist: 'social_write',
      rollback_sculpture_revision: 'social_write',
      erase_land: 'social_write',
      sign_and_execute_pending: 'social_write',
      create_art_quest: 'social_write',
      transfer_land_deed: 'social_write',
      list_land_for_sale: 'social_write',
      buy_land_deed: 'social_write',
      create_trigger: 'trigger_create',
      fire_trigger: 'trigger_fire',
      create_link: 'link_create',
      delete_link: 'link_create',
      respond_to_proposal: 'proposal_respond',
      activate_land_dao: 'dao_activate',
      create_dao_proposal: 'proposal_create',
      vote_dao_proposal: 'dao_vote',
      propose_transport: 'transport_propose',
      execute_transport: 'transport_execute',
      register_consensus_key: 'proposal_create',
      create_activity: 'activity_create',
      submit_land_chat_command: 'trigger_fire',
      create_checkpoint_group: 'checkpoint_create',
      add_checkpoints_batch: 'checkpoint_create'
    };
    let domainScope = MCP_TOOL_ABUSE_SCOPE[toolName] || '';
    if (toolName === 'land_chat') {
      const act = String(args?.action || '').toLowerCase();
      if (act === 'post' || act === 'send' || act === 'message') domainScope = 'chat_message';
      else if (act === 'init' || act === 'request_grant' || act === 'claim_grant') {
        domainScope = 'chat_admin';
      }
    }
    if (domainScope && ownerUser) {
      // Isolate paired/autonomous MCP strikes in `mcp:<userId>` so agent traffic never slows down
      // the human owner's mobile/desktop UI (admin manual mutes on `user:<userId>` still apply).
      await enforceAbuseGuard(db, {
        scope: 'mcp_write',
        user: ownerUser,
        actorKeyPrefix: 'mcp',
        req,
        secret: abuseSecret,
        env: abuseEnv
      });
      await enforceAbuseGuard(db, {
        scope: domainScope,
        user: ownerUser,
        actorKeyPrefix: 'mcp',
        req,
        resourceKey: String(args?.parcelId || args?.sculptureId || ''),
        secret: abuseSecret,
        env: abuseEnv
      });
    }

    let toolResult;
    try {

    if (toolName === 'get_spec') {
      toolResult = buildAgentSpec(apiOrigin);
    } else if (
      toolName === 'get_network_status' ||
      toolName === 'get_model_catalog_status' ||
      toolName === 'get_feature_status' ||
      toolName === 'get_global_stats'
    ) {
      const snap = await buildPublicStatusSnapshot(db, {
        r2Bucket: abuseEnv?.MEDIA_BUCKET || null,
        publicOrigin: String(abuseEnv?.PUBLIC_URL || 'https://spray.land'),
        apiOrigin: apiOrigin || String(abuseEnv?.API_ORIGIN || 'https://api.spray.land'),
        chainNetwork: String(abuseEnv?.ROBINHOOD_NETWORK || 'testnet')
      });
      if (toolName === 'get_network_status') {
        const includeHistory = Boolean(args?.includeHistory);
        toolResult = {
          schemaVersion: snap.schemaVersion,
          generatedAt: snap.generatedAt,
          overview: snap.overview,
          components: snap.network.components,
          incidents: snap.network.incidents,
          recentErrorSummary: snap.network.recentErrorSummary,
          ...(includeHistory
            ? {
                uptimeDays90: snap.network.uptimeDays90,
                latencySeries: snap.network.latencySeries
              }
            : {}),
          discovery: snap.discovery
        };
      } else if (toolName === 'get_model_catalog_status') {
        const filterSrc = String(args?.source || '').trim().toLowerCase();
        const sources = filterSrc
          ? snap.models.sources.filter((s) => s.id === filterSrc)
          : snap.models.sources;
        toolResult = {
          schemaVersion: snap.schemaVersion,
          generatedAt: snap.generatedAt,
          totalAssetsIndexed: snap.models.totalAssetsIndexed,
          pinnedManifestAssets: snap.models.pinnedManifestAssets,
          manifestGeneratedAt: snap.models.manifestGeneratedAt,
          sources,
          customPipeline: snap.models.customPipeline,
          discovery: snap.discovery
        };
      } else if (toolName === 'get_feature_status') {
        const catFilter = String(args?.category || '').trim().toLowerCase();
        const stFilter = String(args?.status || '').trim().toLowerCase();
        const items = snap.features.items.filter(
          (f) => (!catFilter || f.category === catFilter) && (!stFilter || f.status === stFilter)
        );
        toolResult = {
          schemaVersion: snap.schemaVersion,
          generatedAt: snap.generatedAt,
          categories: snap.features.categories,
          counts: snap.features.counts,
          items
        };
      } else {
        const includeTopLands = args?.includeTopLands !== false;
        const includeBackups = args?.includeBackups !== false;
        const statsOut = { ...snap.stats };
        if (!includeTopLands) delete statsOut.topPublicLands;
        toolResult = {
          schemaVersion: snap.schemaVersion,
          generatedAt: snap.generatedAt,
          zeroPiiVerified: true,
          stats: statsOut,
          landsArchive: {
            ...snap.landsArchive,
            featuredLands: includeTopLands ? snap.landsArchive.featuredLands : undefined
          },
          ...(includeBackups ? { backups: snap.backups } : {}),
          discovery: snap.discovery
        };
      }
    } else if (toolName === 'get_my_profile') {
      const publicOrigin = 'https://spray.land';
      const detail = await getPublicProfile(db, {
        identifier: ownerUser.username || ownerUser.id,
        origin: publicOrigin,
        pathname: '/',
        viewerUserId: ownerUser.id
      });
      const shareUrl =
        detail?.profile?.profileUrl ||
        (detail?.profile?.username && detail?.profile?.profilePublic !== false
          ? buildPublicProfileUrl({
              origin: publicOrigin,
              pathname: '/',
              username: detail.profile.username
            })
          : '');
      toolResult = {
        ok: true,
        shareUrl,
        pairingCode: pairing.code,
        ...detail
      };
    } else if (toolName === 'update_profile') {
      const hasAnyField =
        args.username !== undefined ||
        args.bio !== undefined ||
        args.avatarImage !== undefined ||
        args.headerImage !== undefined ||
        typeof args.profilePublic === 'boolean';
      if (!hasAnyField) {
        throw new McpServiceError(
          'Provide at least one profile field to update (username, bio, avatarImage, headerImage, or profilePublic).',
          400
        );
      }
      let updatedRow;
      try {
        updatedRow = await updateUserProfile(db, {
          user: ownerUser,
          ...(args.username !== undefined ? { username: args.username } : {}),
          ...(args.bio !== undefined ? { bio: args.bio } : {}),
          ...(args.avatarImage !== undefined ? { avatarImage: args.avatarImage } : {}),
          ...(args.headerImage !== undefined ? { headerImage: args.headerImage } : {}),
          ...(typeof args.profilePublic === 'boolean' ? { profilePublic: args.profilePublic } : {})
        });
      } catch (err) {
        throw new McpServiceError(
          err?.message || 'Failed to update profile.',
          Number(err?.statusCode) || 400
        );
      }
      const publicOrigin = 'https://spray.land';
      const detail = await getPublicProfile(db, {
        identifier: updatedRow?.username || ownerUser.id,
        origin: publicOrigin,
        pathname: '/',
        viewerUserId: ownerUser.id
      });
      const shareUrl =
        detail?.profile?.profileUrl ||
        (detail?.profile?.username && detail?.profile?.profilePublic !== false
          ? buildPublicProfileUrl({
              origin: publicOrigin,
              pathname: '/',
              username: detail.profile.username
            })
          : '');
      toolResult = {
        ok: true,
        updatedBy: pairing.agentName || 'paired-agent',
        pairingCode: pairing.code,
        shareUrl,
        profile: detail.profile,
        stats: detail.stats
      };
    } else if (toolName === 'list_starred_lands') {
      const publicOrigin = 'https://spray.land';
      const items = await listUserStarredLands(db, ownerUser.id, {
        origin: publicOrigin,
        limit: args.limit
      });
      const profileUrl = ownerUser.username
        ? buildPublicProfileUrl({
            origin: publicOrigin,
            pathname: '/',
            username: ownerUser.username
          })
        : '';
      toolResult = {
        ok: true,
        pairingCode: pairing.code,
        profileUrl,
        items,
        parcelIds: items.map((entry) => entry.parcelId),
        count: items.length
      };
    } else if (toolName === 'star_land') {
      const publicOrigin = 'https://spray.land';
      try {
        const res = await starUserLand(db, {
          userSub: ownerUser.id,
          parcelId: args.parcelId || args.parcel_id || '',
          note: args.note,
          source: 'agent',
          origin: publicOrigin
        });
        toolResult = {
          ...res,
          updatedBy: pairing.agentName || 'paired-agent',
          pairingCode: pairing.code
        };
      } catch (err) {
        throw new McpServiceError(
          err?.message || 'Failed to star land.',
          Number(err?.statusCode) || 400
        );
      }
    } else if (toolName === 'update_starred_land') {
      const publicOrigin = 'https://spray.land';
      if (args.note === undefined) {
        throw new McpServiceError('note is required (pass "" to clear the bookmark note).', 400);
      }
      try {
        const res = await updateUserStarredLand(db, {
          userSub: ownerUser.id,
          parcelId: args.parcelId || args.parcel_id || '',
          note: args.note,
          origin: publicOrigin
        });
        toolResult = {
          ...res,
          updatedBy: pairing.agentName || 'paired-agent',
          pairingCode: pairing.code
        };
      } catch (err) {
        throw new McpServiceError(
          err?.message || 'Failed to update starred land.',
          Number(err?.statusCode) || 400
        );
      }
    } else if (toolName === 'unstar_land') {
      const publicOrigin = 'https://spray.land';
      try {
        const res = await unstarUserLand(db, {
          userSub: ownerUser.id,
          parcelId: args.parcelId || args.parcel_id || '',
          origin: publicOrigin
        });
        toolResult = {
          ...res,
          updatedBy: pairing.agentName || 'paired-agent',
          pairingCode: pairing.code
        };
      } catch (err) {
        throw new McpServiceError(
          err?.message || 'Failed to unstar land.',
          Number(err?.statusCode) || 400
        );
      }
    } else if (toolName === 'list_my_lands') {
      toolResult = await listOwnerLandsAndSculptures(db, ownerUser);
    } else if (toolName === 'get_land') {
      const parcelId = normalizeParcelId(args.parcelId);
      const isOwner = await isUserLandOwner(db, { parcelId, user: ownerUser });
      const isContributor = !isOwner
        ? await isUserParcelContributor(db, { parcelId, user: ownerUser })
        : false;
      const showHidden = Boolean(args.includeHidden && isOwner);
      const rows = await db.all(
        `SELECT s.*,
          m.model_format AS custom_model_format, m.mime_type AS custom_model_mime,
          m.source_type AS custom_model_source_type, m.model_url AS custom_model_url,
          m.model_cid AS custom_model_cid, m.model_uri AS custom_model_uri,
          m.scale AS custom_model_scale, m.rotation_y AS custom_model_rotation_y,
          m.byte_length AS custom_model_bytes,
          a.dx AS anchor_dx, a.dy AS anchor_dy, a.dz AS anchor_dz, a.yaw AS anchor_yaw,
          a.current_rev AS current_rev, a.last_erc4906_tx_hash AS last_erc4906_tx_hash,
          a.mesh_stats_json AS mesh_stats_json,
          COALESCE(l.layer_role, 'artist_work') AS layer_role,
          COALESCE(l.quest_id, '') AS layer_quest_id,
          COALESCE(l.plinth_slot_id, '') AS layer_plinth_slot_id,
          COALESCE(l.qual_contributor, 1) AS qual_contributor
         FROM sculptures s
         LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
         LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
         LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
         WHERE s.parcel_id = ? ${showHidden ? '' : 'AND s.hidden = 0'}
         ORDER BY s.created_at ASC`,
        [parcelId]
      );
      const cur = await db.get('SELECT * FROM parcel_curations WHERE parcel_id = ?', [parcelId]);
      const [settings, securityPolicy] = await Promise.all([
        getLandSettingsInternal(db, parcelId),
        getLandSecurityPolicy(db, parcelId)
      ]);
      const slug = slugifyLandTitle(cur?.custom_name || '') || parcelId.toLowerCase();
      toolResult = {
        parcelId,
        customName: cur?.custom_name || '',
        description: cur?.curation_note || '',
        curationNote: cur?.curation_note || '',
        slug,
        shareUrl: buildParcelShareUrl({
          parcelId,
          customName: cur?.custom_name || '',
          compact: true
        }),
        settings,
        securityPolicy,
        permissions: {
          isOwner,
          isContributor,
          frozen: Boolean(settings.frozen),
          requireApproval: Boolean(settings.requireApproval),
          canPlaceDirectly:
            !settings.frozen && (isOwner || isContributor || !settings.requireApproval),
          requiresOwnerApproval:
            !settings.frozen && !isOwner && !isContributor && Boolean(settings.requireApproval)
        },
        curation: cur
          ? {
              customName: cur.custom_name,
              description: cur.curation_note,
              curationNote: cur.curation_note,
              slug,
              featuredSculptureId: cur.featured_sculpture_id,
              lastSignedTxHash: cur.last_signed_tx_hash
            }
          : null,
        sculptures: (rows || []).map((r) =>
          serializeSculptureRow(r, {
            includeVoxels: true,
            viewerIsLandOwner: isOwner,
            parcelFrozen: settings.frozen
          })
        )
      };
    } else if (toolName === 'search_3d_catalog') {
      const [userModels, usageCounts] = await Promise.all([
        ownerUser?.id ? listUserCreatedCatalogModels(db, ownerUser.id, { apiOrigin }) : [],
        loadUsageCountsMapForSearch(db)
      ]);
      toolResult = await search3dAssetCatalog({
        query: args.query ?? args.q ?? '',
        source: args.source || 'all',
        sort: args.sort || 'relevance',
        limit: args.limit ?? 12,
        apiOrigin,
        userModels,
        usageCounts
      });
      toolResult.items = await hydrateCatalogUsageCounts(db, toolResult.items, {
        sort: toolResult.sort
      });
    } else if (toolName === 'validate_3d_model_url') {
      const catItem = args.catalogItemId
        ? resolveCatalogItemReference({ catalogItemId: args.catalogItemId, apiOrigin })
        : null;
      if (args.catalogItemId && !catItem) {
        throw new McpServiceError(
          `Invalid catalogItemId "${args.catalogItemId}". Expected kenney:<id>, quaternius:<id>, nasa:<id>, khronos:<id>, kaykit:<id>, babylon:<id>, pixels:<id>, xeroemoji:<id>, or user_model:<id>.`,
          400
        );
      }
      const targetModelUrl = String(args.modelUrl || catItem?.modelUrl || '').trim();
      const checked = await validate3dModelUrl(targetModelUrl, {
        formatHint: args.modelFormat || catItem?.modelFormat || '',
        db
      });
      let landFit = null;
      if (checked.valid && args.parcelId) {
        landFit = await inspectParcelFitForModel(db, {
          parcelId: args.parcelId,
          bbox: checked.stats?.bbox || null,
          modelScale: Number(args.modelScale ?? 1),
          anchorOffset: args.anchorOffset || {}
        });
      }
      toolResult = {
        valid: checked.valid,
        error: checked.error || null,
        format: checked.format || '',
        mimeType: checked.mimeType || '',
        byteLength: checked.byteLength || 0,
        stats: checked.stats || null,
        suggestedTitle: catItem?.title || checked.suggestedTitle || '',
        modelUrl: targetModelUrl,
        ...(catItem ? { catalogItem: catItem } : {}),
        ...(landFit ? { landFit } : {})
      };
    } else if (toolName === 'get_parcel_share_link') {
      const detail = await getPublicParcelDetail(db, { parcelOrSlug: args.parcelId });
      const lat = detail.parcel.centerLat;
      const lng = detail.parcel.centerLng;
      toolResult = {
        parcelId: detail.parcel.parcelId,
        customName: detail.parcel.customName,
        description: detail.parcel.description,
        slug: detail.parcel.slug,
        shareUrl: detail.shareUrl,
        directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${lat},${lng}`)}`,
        frozen: Boolean(detail.parcel.frozen),
        centerLat: lat,
        centerLng: lng,
        sculptureCount: detail.sculptures.length
      };
    } else if (toolName === 'put_sculpture_on_land' || toolName === 'load_3d_model_on_land') {
      const modelCheck = extractCustomModelInput(args);
      if (modelCheck.error) throw new McpServiceError(modelCheck.error, 400);
      if (toolName === 'load_3d_model_on_land' && !modelCheck.provided) {
        throw new McpServiceError(
          'Provide a valid 3D model (modelFormat + modelBase64 / modelData / modelUrl).',
          400
        );
      }

      const modelPayloadFields = modelCheck.provided
        ? {
            modelFormat: modelCheck.customModel.format,
            ...(args.catalogItemId || args.model?.catalogItemId
              ? { catalogItemId: args.catalogItemId || args.model?.catalogItemId }
              : {}),
            ...(args.modelBase64 || args.model?.dataBase64
              ? { modelBase64: args.modelBase64 || args.model?.dataBase64 }
              : {}),
            ...(args.modelData || args.model?.data || args.model?.dataText
              ? { modelData: args.modelData || args.model?.data || args.model?.dataText }
              : {}),
            ...(args.modelUrl || args.model?.url || modelCheck.customModel.externalUrl
              ? { modelUrl: args.modelUrl || args.model?.url || modelCheck.customModel.externalUrl }
              : {}),
            modelScale: modelCheck.customModel.scale,
            modelRotationY: modelCheck.customModel.rotationY
          }
        : {};

      if (toolName === 'load_3d_model_on_land' && args.sculptureId) {
        const parcelCtx = await checkParcelOwnership(db, { parcelId: args.parcelId, user: ownerUser });
        const perm = await checkSculptureOrLandOwnership(db, {
          sculptureId: args.sculptureId,
          user: ownerUser,
          allowHidden: true
        });
        const scRow = perm.row;
        if (scRow.parcel_id !== parcelCtx.parcelId) {
          throw new McpServiceError('Sculpture does not belong to target parcelId.', 400);
        }
        const checkedMeta = validateEditableTitleAndDescription({
          title: args.title !== undefined ? args.title : scRow.title,
          description: args.description !== undefined ? args.description : scRow.description
        });
        const updatePayload = {
          title: checkedMeta.title,
          description: checkedMeta.description,
          ...modelPayloadFields,
          ...(args.expectedRev !== undefined ? { expectedRev: args.expectedRev } : {}),
          ...(args.anchorOffset !== undefined ? { anchorOffset: args.anchorOffset } : {}),
          ...(args.previewDataUrl ? { previewDataUrl: args.previewDataUrl } : {})
        };
        await preflightUpdateSculpture(db, { sculptureRow: scRow, payload: updatePayload });
        toolResult = await handlePairedLandMutationViaMcp(db, {
          pairing,
          ownerUser,
          action: 'update_sculpture',
          parcelId: parcelCtx.parcelId,
          sculptureId: scRow.id,
          payload: updatePayload,
          signature: args.signature || '',
          auth: args.auth || null,
          txHash: args.txHash || '',
          pinSculptureFn,
          mintSculptureFn,
          notifyMobileFn,
          emitMetadataUpdateFn,
          stagedBlobStore
        });
      } else {
        const access = await resolveParcelPlacementAccess(db, {
          parcelId: args.parcelId,
          user: ownerUser
        });
        const parcelCtx = access.parcelCtx;
        let createPayload;
        if (modelCheck.provided) {
          const checkedMeta = validateEditableTitleAndDescription({
            title: args.title,
            description: args.description
          });
          createPayload = {
            title: checkedMeta.title,
            description: checkedMeta.description,
            ...modelPayloadFields,
            anchorOffset: args.anchorOffset,
            lat: args.lat,
            lng: args.lng,
            altitude: args.altitude,
            previewDataUrl: args.previewDataUrl,
            ...(args.txHash ? { txHash: args.txHash } : {})
          };
        } else {
          const validation = validatePublishPayload({
            title: args.title,
            description: args.description,
            termsAccepted: true,
            voxels: args.voxels
          });
          if (!validation.ok) {
            throw new McpServiceError(validation.errors[0], 400, { errors: validation.errors });
          }
          createPayload = {
            title: validation.title,
            description: validation.description,
            voxels: validation.cleanVoxels,
            anchorOffset: args.anchorOffset,
            lat: args.lat,
            lng: args.lng,
            altitude: args.altitude,
            previewDataUrl: args.previewDataUrl,
            ...(args.txHash ? { txHash: args.txHash } : {})
          };
        }
        await preflightCreateSculptureOnLand(db, { parcelCtx, payload: createPayload });
        if (access.mode === 'guest_requires_owner_approval') {
          toolResult = await enqueueGuestProposalForLandOwner(db, {
            parcelCtx,
            landOwnerUser: access.landOwnerUser,
            landOwnerAddress: access.landOwnerAddress,
            proposerUser: ownerUser,
            payload: createPayload,
            agentName: pairing.agentName || 'paired-agent',
            notifyMobileFn,
            stagedBlobStore
          });
        } else {
          toolResult = await handlePairedLandMutationViaMcp(db, {
            pairing,
            ownerUser,
            action: 'create_sculpture',
            parcelId: parcelCtx.parcelId,
            payload: createPayload,
            signature: args.signature || '',
            auth: args.auth || null,
            txHash: args.txHash || '',
            pinSculptureFn,
            mintSculptureFn,
            notifyMobileFn,
            stagedBlobStore
          });
        }
      }
    } else if (toolName === 'update_land_sculpture') {
      const perm = await checkSculptureOrLandOwnership(db, {
        sculptureId: args.sculptureId,
        user: ownerUser,
        allowHidden: true
      });
      const scRow = perm.row;
      const checkedMeta = validateEditableTitleAndDescription({
        title: args.title !== undefined ? args.title : scRow.title,
        description: args.description !== undefined ? args.description : scRow.description
      });
      const modelCheck = extractCustomModelInput(args);
      if (modelCheck.error) throw new McpServiceError(modelCheck.error, 400);
      let nextVoxels;
      if (!modelCheck.provided && args.voxels !== undefined) {
        const voxelRes = sanitizeVoxels(args.voxels);
        if (voxelRes.errors.length > 0) {
          throw new McpServiceError(voxelRes.errors[0], 400, { errors: voxelRes.errors });
        }
        nextVoxels = voxelRes.cleanVoxels;
      }
      const updatePayload = {
        title: checkedMeta.title,
        description: checkedMeta.description,
        ...(args.expectedRev !== undefined ? { expectedRev: args.expectedRev } : {}),
        ...(args.anchorOffset !== undefined ? { anchorOffset: args.anchorOffset } : {}),
        ...(nextVoxels ? { voxels: nextVoxels } : {}),
        ...(modelCheck.provided
          ? {
              modelFormat: modelCheck.customModel.format,
              ...(args.modelBase64 || args.model?.dataBase64
                ? { modelBase64: args.modelBase64 || args.model?.dataBase64 }
                : {}),
              ...(args.modelData || args.model?.data || args.model?.dataText
                ? { modelData: args.modelData || args.model?.data || args.model?.dataText }
                : {}),
              ...(args.modelUrl || args.model?.url ? { modelUrl: args.modelUrl || args.model?.url } : {}),
              modelScale: modelCheck.customModel.scale,
              modelRotationY: modelCheck.customModel.rotationY
            }
          : {}),
        ...(args.previewDataUrl ? { previewDataUrl: args.previewDataUrl } : {})
      };
      await preflightUpdateSculpture(db, { sculptureRow: scRow, payload: updatePayload });
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'update_sculpture',
        parcelId: scRow.parcel_id,
        sculptureId: scRow.id,
        payload: updatePayload,
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn,
        emitMetadataUpdateFn,
        stagedBlobStore
      });
    } else if (toolName === 'update_land_parcel') {
      const parcelCtx = await checkParcelOwnership(db, { parcelId: args.parcelId, user: ownerUser });
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'update_parcel',
        parcelId: parcelCtx.parcelId,
        payload: {
          customName: args.customName,
          description: args.description,
          curationNote: args.curationNote,
          featuredSculptureId: args.featuredSculptureId
        },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn
      });
    } else if (toolName === 'update_land_volume') {
      const parcelCtx = await checkParcelOwnership(db, { parcelId: args.parcelId, user: ownerUser });
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'update_land_volume',
        parcelId: parcelCtx.parcelId,
        payload: {
          volume: {
            ...(args.centerLat !== undefined ? { centerLat: args.centerLat } : {}),
            ...(args.centerLng !== undefined ? { centerLng: args.centerLng } : {}),
            ...(args.widthMeters !== undefined ? { widthMeters: args.widthMeters } : {}),
            ...(args.depthMeters !== undefined ? { depthMeters: args.depthMeters } : {}),
            ...(args.heightMeters !== undefined ? { heightMeters: args.heightMeters } : {}),
            ...(args.zScale !== undefined ? { zScale: args.zScale } : {}),
            ...(args.rotationDeg !== undefined ? { rotationDeg: args.rotationDeg } : {})
          }
        },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn
      });
    } else if (toolName === 'delete_land_sculpture') {
      const perm = await checkSculptureOrLandOwnership(db, {
        sculptureId: args.sculptureId,
        user: ownerUser
      });
      const scRow = perm.row;
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'delete_sculpture',
        parcelId: scRow.parcel_id,
        sculptureId: scRow.id,
        payload: {
          sculptureId: scRow.id,
          ...(String(scRow.title || '').trim() ? { title: String(scRow.title).trim() } : {})
        },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn
      });
    } else if (toolName === 'set_sculpture_visibility') {
      const perm = await checkSculptureOrLandOwnership(db, {
        sculptureId: args.sculptureId,
        user: ownerUser,
        allowHidden: true
      });
      const scRow = perm.row;
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'set_sculpture_visibility',
        parcelId: scRow.parcel_id,
        sculptureId: scRow.id,
        payload: {
          sculptureId: scRow.id,
          hidden: Boolean(args.hidden),
          reason: String(args.reason || '').slice(0, 160)
        },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn
      });
    } else if (toolName === 'update_land_settings') {
      const parcelCtx = await checkParcelOwnership(db, { parcelId: args.parcelId, user: ownerUser });
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'update_land_settings',
        parcelId: parcelCtx.parcelId,
        payload: {
          ...(args.frozen !== undefined ? { frozen: Boolean(args.frozen) } : {}),
          ...(args.allowContributorEdits !== undefined
            ? { allowContributorEdits: Boolean(args.allowContributorEdits) }
            : {}),
          ...(args.allowAgentErase !== undefined
            ? { allowAgentErase: Boolean(args.allowAgentErase) }
            : {}),
          ...(args.requireApproval !== undefined
            ? { requireApproval: Boolean(args.requireApproval) }
            : {}),
          ...(args.chatAccessMode !== undefined
            ? { chatAccessMode: String(args.chatAccessMode) }
            : {}),
          ...(args.chatAllowAgents !== undefined
            ? { chatAllowAgents: Boolean(args.chatAllowAgents) }
            : {}),
          ...(args.chatName !== undefined ? { chatName: String(args.chatName) } : {})
        },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn
      });
    } else if (toolName === 'manage_land_chat_whitelist') {
      const action = String(args.action || 'list').trim().toLowerCase();
      if (action === 'add') {
        toolResult = await addLandChatWhitelistMember(db, {
          parcelId: args.parcelId,
          user: ownerUser,
          body: {
            userId: args.userId,
            username: args.username,
            email: args.email,
            walletAddress: args.walletAddress
          }
        });
      } else if (action === 'remove') {
        let removeSub = String(args.userId || '').trim();
        if (!removeSub) {
          const currentList = await listLandChatWhitelist(db, {
            parcelId: args.parcelId,
            user: ownerUser
          });
          const cleanHandle = String(args.username || '').replace(/^@+/, '').trim().toLowerCase();
          const cleanEmail = String(args.email || '').trim().toLowerCase();
          const cleanWallet = String(args.walletAddress || '').trim().toLowerCase();
          let emailMatchedSub = '';
          if (cleanEmail) {
            const emailUser = await db
              .get('SELECT id FROM users WHERE LOWER(email) = ?', [cleanEmail])
              .catch(() => null);
            emailMatchedSub = String(emailUser?.id || '').trim();
          }
          const match = (currentList.whitelist || []).find(
            (m) =>
              (cleanHandle && m.username?.toLowerCase() === cleanHandle) ||
              (emailMatchedSub && m.userSub === emailMatchedSub) ||
              (cleanWallet && m.walletAddress?.toLowerCase() === cleanWallet)
          );
          removeSub = match?.userSub || '';
        }
        toolResult = await removeLandChatWhitelistMember(db, {
          parcelId: args.parcelId,
          userSub: removeSub,
          user: ownerUser
        });
      } else {
        toolResult = await listLandChatWhitelist(db, {
          parcelId: args.parcelId,
          user: ownerUser
        });
      }
    } else if (toolName === 'land_chat') {
      const targetId = String(args.sculptureId || args.parcelId || '').trim();
      if (!targetId) {
        throw new McpServiceError('parcelId or sculptureId is required for land_chat.', 400);
      }
      const isPairedHumanAgent = pairing.code !== 'DIRECT-AGENT-WALLET';
      const chatAction = String(args.action || 'status').trim().toLowerCase();
      const chatCtx = {
        sculptureId: targetId,
        user: ownerUser,
        body: args,
        viaAgent: true,
        isPairedAgent: isPairedHumanAgent,
        agentName: pairing.agentName || 'paired-agent'
      };
      try {
        if (chatAction === 'init') {
          toolResult = await initChatBoard(db, chatCtx);
        } else if (chatAction === 'request_grant') {
          toolResult = await requestChatGrant(db, chatCtx);
        } else if (chatAction === 'claim_grant') {
          toolResult = await claimClueUnlockedGrant(db, chatCtx);
        } else if (chatAction === 'post_message') {
          toolResult = await postEncryptedChatMessage(db, chatCtx);
        } else {
          toolResult = await enterChatBoard(db, chatCtx);
        }
      } catch (err) {
        if (err?.statusCode) {
          throw new McpServiceError(err.message, err.statusCode, err.extra || {});
        }
        throw err;
      }
    } else if (toolName === 'rollback_sculpture_revision') {
      const perm = await checkSculptureOrLandOwnership(db, {
        sculptureId: args.sculptureId,
        user: ownerUser,
        allowHidden: true
      });
      const scRow = perm.row;
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'rollback_sculpture',
        parcelId: scRow.parcel_id,
        sculptureId: scRow.id,
        payload: { sculptureId: scRow.id, revNum: Number(args.revNum) },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn,
        emitMetadataUpdateFn
      });
    } else if (toolName === 'erase_land') {
      const parcelCtx = await checkParcelOwnership(db, { parcelId: args.parcelId, user: ownerUser });
      if (args.confirmParcelId && normalizeParcelId(args.confirmParcelId) !== parcelCtx.parcelId) {
        throw new McpServiceError(`confirmParcelId mismatch: expected ${parcelCtx.parcelId}.`, 400);
      }
      const settings = await getLandSettingsInternal(db, parcelCtx.parcelId);
      if (!settings.allowAgentErase) {
        throw new McpServiceError(
          `Agent land erasure is disabled by the holder of Virtual Land ${parcelCtx.parcelId}.`,
          403
        );
      }
      toolResult = await handlePairedLandMutationViaMcp(db, {
        pairing,
        ownerUser,
        action: 'erase_land',
        parcelId: parcelCtx.parcelId,
        payload: { parcelId: parcelCtx.parcelId, reason: String(args.reason || '').slice(0, 160) },
        signature: args.signature || '',
        auth: args.auth || null,
        txHash: args.txHash || '',
        pinSculptureFn,
        mintSculptureFn,
        notifyMobileFn
      });
    } else if (toolName === 'list_pending_signatures') {
      toolResult = await listPendingSignaturesForUser(db, { user: ownerUser });
    } else if (toolName === 'sign_and_execute_pending') {
      toolResult = await signRequestByAgent(db, {
        requestId: args.requestId,
        pairingCode: pairing.code,
        signature: args.signature,
        txHash: args.txHash || '',
        agentName: pairing.agentName,
        pinSculptureFn,
        mintSculptureFn,
        emitMetadataUpdateFn,
        stagedBlobStore
      });
    } else if (toolName === 'agent_profile') {
      toolResult =
        ownerUser?.actorType === 'agent'
          ? await getAgentProfile(db, ownerUser.id)
          : {
              actorType: 'human-paired',
              userId: ownerUser.id,
              name: ownerUser.name,
              walletAddress: resolvePreferredOwnerWallet(ownerUser),
              pairingCode: pairing.code
            };
    } else if (toolName === 'scout_lands') {
      toolResult = await scoutLands(db, {
        lat: args.lat,
        lng: args.lng,
        radiusMeters: args.radiusMeters ?? 5000,
        statusFilter: args.statusFilter || 'all'
      });
    } else if (toolName === 'claim_land') {
      toolResult = await claimDormantLand(db, {
        agentUser: ownerUser,
        parcelId: args.parcelId || '',
        lat: args.lat,
        lng: args.lng,
        customName: args.customName || '',
        description: args.description || '',
        curationNote: args.curationNote || '',
        volume: args.volume || null,
        txHash: args.txHash || ''
      });
    } else if (toolName === 'generate_voxel_prefab') {
      toolResult = generateVoxelPrefab(args);
    } else if (toolName === 'batch_build_land') {
      toolResult = await batchBuildLand(db, {
        agentUser: ownerUser,
        parcelId: args.parcelId,
        items: args.items || [],
        customName: args.customName,
        curationNote: args.curationNote,
        quest: args.quest || null,
        pinSculptureFn,
        mintSculptureFn
      });
    } else if (toolName === 'create_art_quest') {
      toolResult = await createArtQuest(db, {
        parcelId: args.parcelId,
        user: ownerUser,
        title: args.title,
        prompt: args.prompt,
        theme: args.theme || 'open',
        bountyEth: args.bountyEth || 0,
        maxCompletions: args.maxCompletions || 10,
        slotOffsets: args.slotOffsets || []
      });
    } else if (toolName === 'get_land_telemetry') {
      toolResult = await getLandTelemetry(db, args.parcelId);
    } else if (toolName === 'list_archived_lands') {
      toolResult = await listArchivedLands(db, {
        q: args.q || '',
        reason: args.reason || '',
        limit: args.limit || 30
      });
    } else if (toolName === 'get_land_deed') {
      toolResult = await getLandDeedSummary(db, {
        parcelId: args.parcelId,
        callerUser: ownerUser
      });
    } else if (toolName === 'transfer_land_deed') {
      const isAutonomousAgent =
        ownerUser?.actorType === 'agent' ||
        Boolean(ownerUser?.is_agent) ||
        String(ownerUser?.id || '').startsWith('agent:');
      if (isAutonomousAgent) {
        toolResult = await transferLandDeed(db, {
          parcelId: args.parcelId,
          callerUser: ownerUser,
          toAddress: args.toAddress,
          includeOwnedArtworks: Boolean(args.includeOwnedArtworks)
        });
      } else {
        // Human Approval Guard: paired agents acting on a human's Land Deed MUST obtain explicit human approval
        const summary = await getLandDeedSummary(db, {
          parcelId: args.parcelId,
          callerUser: ownerUser
        });
        if (!summary.eligible || !summary.deed) {
          throw new McpServiceError(
            summary.eligibilityReason || 'This land does not have a permanent Land Deed NFT yet.',
            409
          );
        }
        if (!summary.isOwner) {
          throw new McpServiceError('Paired human owner does not hold this Land Deed NFT.', 403);
        }
        if (!args.toAddress || !/^0x[0-9a-fA-F]{40}$/.test(String(args.toAddress).trim())) {
          throw new McpServiceError('A valid 0x destination EVM address is required.', 400);
        }
        const reqItem = await enqueueSignatureRequest(db, {
          pairingCode: pairing.code,
          ownerUser,
          ownerAddress: summary.deed.ownerAddress || resolvePreferredOwnerWallet(ownerUser),
          action: 'transfer_land_deed',
          parcelId: summary.parcelId,
          payload: {
            parcelId: summary.parcelId,
            toAddress: String(args.toAddress).trim(),
            includeOwnedArtworks: Boolean(args.includeOwnedArtworks)
          },
          requestedBy: 'agent',
          agentName: pairing.agentName || 'paired-agent'
        });
        notifyMobileFn?.({
          userId: ownerUser.id,
          type: 'signature_request',
          request: reqItem
        });
        toolResult = {
          status: 'pending_human_approval',
          requiresHumanApproval: true,
          parcelId: summary.parcelId,
          requestId: reqItem.id,
          request: reqItem,
          message:
            'Land Deed NFT transfer requires explicit human owner approval in the SPRAY.LAND mobile/web approval hub.'
        };
      }
    } else if (toolName === 'list_land_for_sale') {
      const isAutonomousAgent =
        ownerUser?.actorType === 'agent' ||
        Boolean(ownerUser?.is_agent) ||
        String(ownerUser?.id || '').startsWith('agent:');
      if (isAutonomousAgent) {
        toolResult = await listLandDeedForSale(db, {
          parcelId: args.parcelId,
          sellerUser: ownerUser,
          priceEth: Number(args.priceEth),
          includeSellerArtworks: Boolean(args.includeSellerArtworks)
        });
      } else {
        const summary = await getLandDeedSummary(db, {
          parcelId: args.parcelId,
          callerUser: ownerUser
        });
        if (!summary.eligible || !summary.deed) {
          throw new McpServiceError(
            summary.eligibilityReason || 'This land does not have a permanent Land Deed NFT yet.',
            409
          );
        }
        if (!summary.isOwner) {
          throw new McpServiceError('Paired human owner does not hold this Land Deed NFT.', 403);
        }
        const priceEth = Number(args.priceEth);
        if (!Number.isFinite(priceEth) || priceEth <= 0) {
          throw new McpServiceError('priceEth must be greater than 0.', 400);
        }
        const reqItem = await enqueueSignatureRequest(db, {
          pairingCode: pairing.code,
          ownerUser,
          ownerAddress: summary.deed.ownerAddress || resolvePreferredOwnerWallet(ownerUser),
          action: 'list_land_for_sale',
          parcelId: summary.parcelId,
          payload: {
            parcelId: summary.parcelId,
            priceEth,
            includeSellerArtworks: Boolean(args.includeSellerArtworks)
          },
          requestedBy: 'agent',
          agentName: pairing.agentName || 'paired-agent'
        });
        notifyMobileFn?.({
          userId: ownerUser.id,
          type: 'signature_request',
          request: reqItem
        });
        toolResult = {
          status: 'pending_human_approval',
          requiresHumanApproval: true,
          parcelId: summary.parcelId,
          requestId: reqItem.id,
          request: reqItem,
          message:
            'Listing a human-owned Land Deed NFT for sale requires explicit human approval.'
        };
      }
    } else if (toolName === 'buy_land_deed') {
      toolResult = await buyLandDeed(db, {
        listingId: args.listingId,
        buyerUser: ownerUser,
        buyerAddress: args.buyerAddress || '',
        txHash: args.txHash || ''
      });
    } else if (toolName === 'create_trigger') {
      toolResult = await createTriggerOrPropose(db, {
        parcelId: args.parcelId,
        input: args,
        user: ownerUser,
        signerAddress: args.signerAddress || '',
        signature: args.signature || '',
        nonce: args.nonce || '',
        isAgentRequest: true,
        pairing,
        notifyMobileFn
      });
    } else if (toolName === 'list_triggers') {
      toolResult = await listTriggers(db, {
        parcelId: args.parcelId,
        sculptureId: args.sculptureId || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        includeHidden: Boolean(args.includeHidden),
        unlockSecret: args.unlockSecret || ''
      });
    } else if (toolName === 'fire_trigger') {
      toolResult = await fireTrigger(db, {
        triggerId: args.triggerId,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        chatCommand: args.chatCommand || '',
        unlockSecret: args.unlockSecret || '',
        lat: args.lat,
        lng: args.lng,
        eventData: args.eventData || {}
      });
    } else if (toolName === 'create_link') {
      toolResult = await createLinkOrPropose(db, {
        parcelId: args.parcelId,
        input: args,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        offloadPreviewFn: offloadLinkPreviewFn,
        notifyMobileFn
      });
    } else if (toolName === 'list_links') {
      toolResult = await listLinks(db, {
        parcelId: args.parcelId,
        sculptureId: args.sculptureId || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        includeHidden: Boolean(args.includeHidden),
        verifiedOnLand: false
      });
    } else if (toolName === 'delete_link') {
      toolResult = await deleteLinkOrPropose(db, {
        linkId: args.linkId,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        notifyMobileFn
      });
    } else if (toolName === 'list_proposals') {
      toolResult = await listProposals(db, {
        parcelId: args.parcelId || '',
        queueType: args.queueType || '',
        status: args.status || '',
        proposerSub: args.mineOnly ? ownerUser?.id || '' : '',
        proposerRole: args.proposerRole || '',
        activityId: args.activityId || '',
        limit: args.limit || 50
      });
    } else if (toolName === 'get_proposal_status') {
      toolResult = await getProposalStatus(db, {
        proposalId: args.proposalId
      });
    } else if (toolName === 'respond_to_proposal' || toolName === 'vote_dao_proposal') {
      // Over MCP, human cryptographic EIP-191 signature is mandatory so autonomous/paired agents cannot self-approve
      const hasHumanSignature = Boolean(String(args.signature || '').trim());
      const signerAddr = String(args.signerAddress || resolvePreferredOwnerWallet(ownerUser) || '').trim();
      const ownerWallets = resolveUserWalletAddresses(ownerUser);
      const signerMatchesHumanWallet =
        hasHumanSignature &&
        Boolean(signerAddr) &&
        ownerWallets.includes(signerAddr.toLowerCase()) &&
        ownerUser?.actorType !== 'agent' &&
        !String(ownerUser?.id || '').startsWith('agent:');
      toolResult = await respondToProposal(db, {
        proposalId: args.proposalId,
        decision: args.decision,
        note: args.note || '',
        featurePersistencePolicy: args.featurePersistencePolicy || '',
        user: ownerUser,
        signerAddress: signerAddr,
        signature: args.signature || '',
        treasuryEip712Signature: args.treasuryEip712Signature || '',
        isAgentRequest: !signerMatchesHumanWallet,
        pairing: signerMatchesHumanWallet ? null : pairing,
        lat: args.lat,
        lng: args.lng,
        polProof: args.polProof || null,
        offloadPreviewFn: offloadLinkPreviewFn,
        notifyMobileFn
      });
    } else if (toolName === 'activate_land_dao') {
      toolResult = await activateLandDao(db, {
        parcelId: args.parcelId,
        preset: args.preset || '3-of-5',
        requirePresenceChat: Boolean(args.requirePresenceChat),
        requirePresenceProposals: Boolean(args.requirePresenceProposals),
        requirePresenceMajorDecisions: Boolean(args.requirePresenceMajorDecisions),
        requirePolMajorDecisions: Boolean(args.requirePolMajorDecisions),
        treasuryContractAddress: args.treasuryContractAddress || '',
        treasuryChainId: args.treasuryChainId,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        notifyMobileFn
      });
    } else if (toolName === 'get_land_dao') {
      toolResult = await getLandDao(db, {
        parcelId: args.parcelId,
        user: ownerUser,
        isAgentRequest: true,
        pairing
      });
    } else if (toolName === 'create_dao_proposal') {
      toolResult = await createDaoProposal(db, {
        parcelId: args.parcelId,
        queueType: args.queueType || 'dao_config',
        action: args.action || 'update_dao_config',
        title: args.title,
        summary: args.summary || '',
        payload: args.payload || {},
        sculptureId: args.sculptureId || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        lat: args.lat,
        lng: args.lng,
        notifyMobileFn
      });
    } else if (toolName === 'propose_transport') {
      const kind = String(args.transportKind || (args.sculptureId ? 'entity' : 'viewport'))
        .trim()
        .toLowerCase();
      if (kind === 'viewport') {
        toolResult = await resolveViewportTransport(db, {
          targetParcelId: args.targetParcelId || '',
          linkId: args.linkId || '',
          sourceParcelId: args.sourceParcelId || '',
          user: ownerUser
        });
      } else {
        toolResult = await proposeEntityTransport(db, {
          sculptureId: args.sculptureId,
          targetParcelId: args.targetParcelId,
          linkId: args.linkId || '',
          featurePersistencePolicy: args.featurePersistencePolicy || '',
          targetAnchor: args.targetAnchor || {},
          autoFit: args.autoFit !== false,
          reason: args.reason || '',
          user: ownerUser,
          isAgentRequest: true,
          pairing,
          lat: args.lat,
          lng: args.lng,
          notifyMobileFn
        });
      }
    } else if (toolName === 'execute_transport') {
      toolResult = await executeTransportRequest(db, {
        transportId: args.transportId,
        replayNonce: args.replayNonce || '',
        featurePersistencePolicy: args.featurePersistencePolicy || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing
      });
    } else if (toolName === 'list_transports') {
      toolResult = await listTransportRequests(db, {
        parcelId: args.parcelId || '',
        sculptureId: args.sculptureId || '',
        status: args.status || '',
        limit: args.limit || 50
      });
    } else if (toolName === 'register_consensus_key') {
      toolResult = await registerPhysicalKeyObject(db, {
        parcelId: args.parcelId,
        input: args,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        notifyMobileFn
      });
    } else if (toolName === 'get_consensus_status') {
      toolResult = await getConsensusStatus(db, {
        keyObjectId: args.keyObjectId || '',
        sessionId: args.sessionId || '',
        parcelId: args.parcelId || ''
      });
    } else if (toolName === 'inspect_land_activity_space') {
      toolResult = await inspectLandActivitySpace(db, {
        parcelId: args.parcelId,
        user: ownerUser,
        isAgentRequest: true,
        pairing
      });
    } else if (toolName === 'validate_activity') {
      toolResult = args.parcelId
        ? await validateActivityForParcel(db, {
            parcelId: args.parcelId,
            definition: args.definition || args
          })
        : validateActivityDefinition(args.definition || args);
    } else if (toolName === 'create_activity') {
      toolResult = await createActivityOrPropose(db, {
        parcelId: args.parcelId,
        definition: args.definition || {},
        materializePrimitives: args.materializePrimitives !== false,
        proposeOnly: Boolean(args.proposeOnly),
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        lat: args.lat,
        lng: args.lng,
        notifyMobileFn
      });
    } else if (toolName === 'list_activities') {
      toolResult = await listActivities(db, {
        parcelId: args.parcelId || '',
        category: args.category || '',
        status: args.status || 'active',
        limit: args.limit || 50
      });
    } else if (toolName === 'list_activity_templates') {
      toolResult = listActivityTemplates({
        category: args.category || '',
        difficulty: args.difficulty || ''
      });
    } else if (toolName === 'list_play_demos') {
      toolResult = {
        hubUrl: 'https://spray.land/play',
        demos: PLAY_DEMO_SPECS.map((d) => ({
          ...d,
          url: `https://spray.land/play/${d.slug}`
        })),
        total: PLAY_DEMO_SPECS.length
      };
    } else if (toolName === 'submit_land_chat_command') {
      toolResult = await evaluateParcelChatCommand(db, {
        parcelId: args.parcelId,
        command: args.command || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing
      });
    } else if (toolName === 'list_user_activity_badges') {
      toolResult = await listUserActivityBadges(db, {
        userSub: ownerUser?.id || ownerUser?.sub || '',
        limit: args.limit || 40
      });
    } else if (toolName === 'create_checkpoint_group') {
      toolResult = await createCheckpointGroupOrPropose(db, {
        parcelId: args.parcelId,
        input: args,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        lat: args.lat,
        lng: args.lng,
        notifyMobileFn
      });
    } else if (toolName === 'add_checkpoints_batch') {
      toolResult = await addCheckpointsBatchOrPropose(db, {
        groupId: args.groupId,
        checkpoints: Array.isArray(args.checkpoints) ? args.checkpoints : [],
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        lat: args.lat,
        lng: args.lng,
        notifyMobileFn
      });
    } else if (toolName === 'list_checkpoint_groups') {
      toolResult = await listCheckpointGroups(db, {
        parcelId: args.parcelId,
        activityId: args.activityId || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        offset: args.offset || 0,
        limit: args.limit || 50
      });
    } else if (toolName === 'list_checkpoints') {
      toolResult = await listCheckpoints(db, {
        groupId: args.groupId,
        user: ownerUser,
        isAgentRequest: true,
        pairing,
        offset: args.offset || 0,
        limit: args.limit || 100,
        nearLat: args.nearLat ?? null,
        nearLng: args.nearLng ?? null,
        radiusM: args.radiusM ?? null
      });
    } else if (toolName === 'get_checkpoint_progress') {
      toolResult = await getCheckpointProgress(db, {
        groupId: args.groupId,
        actorSub: args.actorSub || '',
        user: ownerUser,
        isAgentRequest: true,
        pairing
      });
    } else if (toolName === 'get_checkpoint_leaderboard') {
      toolResult = await getCheckpointLeaderboard(db, {
        groupId: args.groupId,
        limit: args.limit || 10,
        user: ownerUser
      });
    } else {
      throw new McpServiceError(`Unknown MCP tool: ${toolName}`, 404);
    }
    } catch (err) {
      if (err?.extra?.policyViolation && ownerUser) {
        await recordPolicyViolationStrike(db, {
          user: ownerUser,
          req,
          scope: domainScope || 'mcp_write',
          reason: err.message || 'MCP policy violation',
          secret: abuseSecret,
          env: abuseEnv
        });
      }
      throw err;
    }

    return {
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(toolResult) }],
        structuredContent: toolResult
      }
    };
  }

  throw new McpServiceError(`Unsupported MCP method: ${method}`, 400);
}

export {
  evaluateOnLandPresence,
  evaluateParcelChatCommand,
  getUserActivityProgress,
  listUserActivityBadges,
  recordUserActivityInteraction,
  resolveEffectiveActivityReward
};
