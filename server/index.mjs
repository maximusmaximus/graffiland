import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { ethers } from 'ethers';
import { WebSocketServer } from 'ws';
import { CONFIG, POLICY, ROOT_DIR } from './config.mjs';
import {
  buildA2AAgentCard,
  buildPoppyManifest,
  buildAgentSkillMarkdown,
  buildAgentSkillsIndex,
  buildAiCatalogManifest,
  buildApiCatalogLinkset,
  buildAuthMd,
  buildDiscoveryLinkHeader,
  buildHomeMarkdown,
  buildLandMarkdown,
  buildLlmsFullTxt,
  buildMcpServerCard,
  buildOAuthAuthorizationServerMetadata,
  buildOAuthProtectedResourceMetadata,
  buildOpenApiSpec,
  buildOpenSearchXml,
  buildPrimitivesSpecMarkdown,
  buildProfileMarkdown,
  buildRobotsTxt,
  buildSculptureMarkdown,
  buildSitemapXml,
  DEFAULT_CONTENT_SIGNAL,
  estimateMarkdownTokens,
  inspectWebBotAuthHeaders,
  wantsMarkdownResponse,
  WEB_BOT_AUTH_ACCEPT_SIGNATURE
} from '../shared/agentDiscovery.mjs';
import { verifyPayoutLinkSignature } from '../shared/payoutLinkMessage.mjs';
import { queryPublicActivityFeed } from '../shared/activityFeed.mjs';
import { STEWARD_DEFAULTS, TRANSACTION_FEES } from '../shared/constants.mjs';
import {
  getAllProfileFeatureMilestones,
  getCatalogMetadata,
  getWhatsNewChangelogEntries,
  WHATS_NEW_CATEGORIES
} from '../shared/featureCatalog.mjs';
import {
  getAgentProfile,
  getDualLeaderboards,
  issueAgentAuthChallenge,
  registerOrLoginAgentWallet
} from '../shared/agentAuthService.mjs';
import {
  awakenParcelByHumanVisit,
  checkLandTitleAvailability,
  claimDormantLand,
  createArtQuest,
  getLandTelemetry,
  listNearbyQuests,
  scoutLands,
  updateLandVolume
} from '../shared/agentQuestService.mjs';
import {
  checkInToLandInPerson,
  getArchivedLandDetail,
  listArchivedLands,
  reapAndArchiveExpiredLands
} from '../shared/landArchiveService.mjs';
import {
  clearUserNotifications,
  deleteNotification,
  getUserMintCapacityStatus,
  listUserNotifications,
  markNotificationsRead,
  notifyLandMinted,
  recordNotificationResponse,
  updateNotificationPreferences
} from '../shared/notificationService.mjs';
import {
  getOrCreateVapidKeys,
  listUserPushSubscriptions,
  removePushSubscription,
  upsertPushSubscription
} from '../shared/webPushService.mjs';
import {
  buildLandSharePageHtml,
  buildRangeAwareResponsePayload,
  buildRegionOgMetadata,
  buildRegionSharePageHtml,
  buildSculptureSharePageHtml,
  canServeStaleRealLandPreview,
  computeLandOgContentSig,
  computeSculptureOgContentSig,
  decodeOgImageDataUrl,
  normalizeLandOgImageMode,
  renderBrandLogoOgPng,
  renderLandOgPng,
  renderRegionOgPng,
  renderSculptureOgPng
} from '../shared/landOgImage.mjs';
import {
  loadRegionLandsAndSculpturesFromDb,
  parseRegionFromSearchParams
} from '../shared/regionShare.mjs';
import {
  buildObjectFittedLandVolume,
  centerVoxelsHorizontally,
  offsetLatLngByLocalXZ,
  resolveMobilePublishParcel
} from '../shared/landVolume.mjs';
import { resolveAuthorHandleForStorage } from '../shared/userDisplay.mjs';
import {
  getTelemetryFunnelSummary,
  ingestTelemetryBatch
} from '../shared/telemetryService.mjs';
import {
  resolveGooglePlaceDetails,
  reverseGeocodeLocation,
  searchLocations
} from '../shared/geocodeService.mjs';
import {
  checkUsernameAvailability,
  getPublicProfile,
  recordUserTriedFeatures,
  searchPublicAccounts,
  updateUserProfile
} from '../shared/profileService.mjs';
import {
  deleteUserShareHistory,
  listUserShareHistory,
  upsertUserShareHistory
} from '../shared/shareHistoryService.mjs';
import {
  listPublicStarredLandsByHandle,
  listUserStarredLands,
  replaceUserStarredLands,
  starUserLand,
  unstarUserLand,
  updateUserStarredLand
} from '../shared/starredLandsService.mjs';
import {
  createMarketplaceListing,
  executeMarketplacePurchase,
  getEconomySplitsSummary,
  listMarketplaceItems
} from '../shared/marketplaceService.mjs';
import { getDb } from './db.mjs';
import {
  getAuthUserFromRequest,
  issueSessionToken,
  requireAdmin,
  requireAuth,
  sanitizeUser,
  upsertGoogleUser,
  verifyGoogleSignIn
} from './services/auth.mjs';
import {
  emitMetadataUpdateOnChain,
  getChainStatus,
  mintOnRobinhoodChain
} from './services/blockchain.mjs';
import {
  cacheLocalIpfsCid,
  pinJsonDocumentToIpfs,
  pinSculptureToIpfs,
  readLocalIpfsCid
} from './services/ipfs.mjs';
import { validatePublishPayload } from './services/moderation.mjs';
import {
  assessTravelFeasibility,
  haversineMeters,
  verifyAndEnrichLocation
} from './services/pol.mjs';
import {
  buildAgentSpec,
  buildLlmsTxt,
  buildWellKnownAgentCard,
  createAgentSession,
  getAgentSession,
  submitAgentSculpture
} from '../shared/agentService.mjs';
import { buildSculptureGlb } from '../shared/glb.mjs';
import {
  buildContractMetadata,
  buildSculptureSelectSql,
  buildSpatialBoundingWhere,
  computeVerticalBounds,
  formatMarketplaceTokenMetadata,
  parseSculpturePaginationParams,
  parseSpatialBboxParam,
  serializeSculptureRow
} from '../shared/sculpture.mjs';
import {
  listSculptureTransfers,
  syncSculptureOwnership,
  transferSculptureNft
} from '../shared/transferService.mjs';
import {
  buildLandDeedMetadata,
  buyLandDeed,
  cancelLandDeedListing,
  ensureLandDeedMinted,
  getLandDeedSummary,
  listActiveLandMarketplaceListings,
  listLandDeedForSale,
  serializeLandDeedRow,
  syncLandDeedOwnership,
  transferLandDeed
} from '../shared/landDeedService.mjs';
import {
  buildSnapshotNftMetadata,
  createCameraSnapshot,
  declinePendingSnapshots,
  deleteUserSnapshot,
  getSnapshotById,
  getSnapshotEligibilityStatus,
  listPublicSnapshots,
  listUserSnapshots,
  optInAndSignSnapshotTerms,
  recordSnapshotArtCreated,
  recordSnapshotLandVisit,
  reorderUserSnapshots,
  serializeSnapshotRow,
  SNAPSHOT_NFT_ABI
} from '../shared/cameraSnapshotService.mjs';
import {
  createLowNoiseJsonRpcProvider,
  waitForTxReceiptResilient
} from '../shared/chainRpc.mjs';
import {
  claimClueUnlockedGrant,
  deleteUserChatKeyBackup,
  enterChatBoard,
  getUserChatKeyBackup,
  initChatBoard,
  listPendingGrantsForGrantor,
  postEncryptedChatMessage,
  requestChatGrant,
  saveUserChatKeyBackup,
  submitPeerGrant,
  updateBoardClue
} from '../shared/chatService.mjs';
import {
  getOwnerPinSeal,
  getPinnedBatchMeta,
  issueParcelPresenceChallenge,
  saveEncryptedPinBatch,
  unlockPinnedBatchForParcelVisitor
} from '../shared/pinService.mjs';
import {
  consumeDraftOnPublish,
  deleteUserDraft,
  getUserDraft,
  listUserDrafts,
  saveUserDraft
} from '../shared/draftService.mjs';
import {
  DEFAULT_MCP_PAIRING_TTL_HOURS,
  MCP_TOOLS,
  addLandChatWhitelistMember,
  addLandContributor,
  connectMcpPairing,
  createMcpPairing,
  createPublishSignatureRequestForMobile,
  directOwnerCreateSculptureOnLand,
  directOwnerDeleteSculpture,
  directOwnerEraseLand,
  directOwnerRollbackRevision,
  directOwnerSetSculptureVisibility,
  directOwnerUpdateParcel,
  directOwnerUpdateSculpture,
  disconnectMcpPairing,
  getLandSettingsInternal,
  getMyLandsWorkspace,
  getPublicParcelDetail,
  inspectParcelFitForModel,
  getSignatureRequest,
  getSignatureRequestPreviewModel,
  handleMcpJsonRpc,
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
  signRequestByAgent,
  signRequestByMobile,
  supersedeDuplicatePendingPublishes,
  updateLandOgSettings,
  updateLandSettings,
  updateSculptureOgPreview,
  backfillSculptureThumbnailPreview,
  upsertAnchorAndRevision,
  upsertSculptureModelRow,
  validateOrAutoFitMobilePublishOnLand,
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
  recordLandEngagementHeartbeat,
  recordEntityEngagement,
  getSingleLandAnalytics,
  queryLandsAnalytics,
  recommendLandSpots,
  queryLandObjectsAnalytics,
  queryActivityAnalytics,
  resolveAnalyticsAuthTier
} from '../shared/mcpService.mjs';
import {
  b64ToModelBytes,
  CUSTOM_MODEL_MAX_BYTES,
  extractCustomModelInput,
  fetchModelBytesFromGateways,
  FORMAT_MIME_TYPES,
  validate3dModelUrl,
  validateAnchorOffset
} from '../shared/model3d.mjs';
import {
  buildCatalogEmojiGlb,
  hydrateCatalogUsageCounts,
  listUserCreatedCatalogModels,
  loadUsageCountsMapForSearch,
  resolveCatalogItemReference,
  search3dAssetCatalog
} from '../shared/catalogSearchService.mjs';
import { buildViewerDedupKey, recordLandView } from '../shared/landViewService.mjs';
import {
  dismissLandDaoEligibilityPrompt,
  getLandDaoEligibilityPreview,
  listDaoEligibleLandsForUser,
  syncUserDaoEligibilityNotifications
} from '../shared/daoService.mjs';
import {
  issueDaoActivationChallenge,
  resolveTurnstileConfig,
  verifyDaoActivationCaptcha
} from '../shared/daoCaptcha.mjs';
import { resolveActorLandRole } from '../shared/frameworkPermissions.mjs';
import {
  checkAndConsumeRelayerQuota,
  fetchParcelLandmarkAnchor,
  refundRelayerQuota,
  saveParcelLandmarkAnchor,
  seedLandSecurityPolicy,
  updateLandSecurityPolicy
} from '../shared/landmarkService.mjs';
import {
  contributeCollaborativeCalibration,
  deleteAdminCalibrationSample,
  getAdminCalibrationLocationDetail,
  getAdminCalibrationOverview,
  getAdminCalibrationSampleRecord,
  listAdminCalibrationLocations,
  recordCalibrationDriftReport,
  resetAdminCalibrationLocation,
  syncSpatialCalibrationFromAnchorSave
} from '../shared/calibrationIntelligenceService.mjs';
import {
  deleteUserPasskey,
  issuePasskeyAssertionOptions,
  issuePasskeyRegistrationOptions,
  listUserPasskeys,
  verifyAndConsumePasskeyAssertionChallenge,
  verifyAndStorePasskeyRegistration
} from '../shared/passkeyService.mjs';
import {
  checkRateLimit,
  getOperationalHealthReport,
  logStructured,
  recordOpsEvent
} from '../shared/monitoringService.mjs';
import {
  adminClearAbuseActor,
  adminMuteAbuseActor,
  buildPublishArtFingerprint,
  checkOrRecordMediaUploadDedupe,
  enforceAbuseGuard,
  listAdminAbuseReport,
  recordPolicyViolationStrike,
  releaseAbuseGuardOnFailure
} from '../shared/abuseGuard.mjs';
import {
  abortPublishIdempotency,
  beginPublishIdempotency,
  completePublishIdempotency,
  extractPublishIdempotencyKey,
  IDEMPOTENCY_REPLAY_HEADER
} from '../shared/publishIdempotency.mjs';
import {
  buildPropertyOwnerPrompt,
  normalizePairingCode
} from '../shared/landSignatureMessage.mjs';
import { decryptPrivateKey, resolveRecipientAddress } from './services/wallet.mjs';

export function createAppServer(serverOptions = {}) {
  const effectiveRelayerDailyQuota =
    Number.isFinite(Number(serverOptions?.relayerDailyQuota))
      ? Number(serverOptions.relayerDailyQuota)
      : CONFIG.relayerDailyQuota;
  const effectivePublishRateLimit =
    Number.isFinite(Number(serverOptions?.publishRateLimit))
      ? Number(serverOptions.publishRateLimit)
      : 300;
  const effectiveMcpRateLimit =
    Number.isFinite(Number(serverOptions?.mcpRateLimit))
      ? Number(serverOptions.mcpRateLimit)
      : 1200;
  const abuseStrictOverride =
    typeof serverOptions?.strictAbuseGuard === 'boolean' ? serverOptions.strictAbuseGuard : undefined;
  const abuseSecret = process.env.ABUSE_GUARD_SECRET || CONFIG.sessionSecret;
  const abusePowDifficultyOverride = Number(serverOptions?.powDifficultyOverride || 0);
  const db = getDb();
  const app = express();

  function getTrustedWebAuthnOrigins(req) {
    const trusted = new Set();
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost')
      .split(',')[0]
      .trim();
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
      .split(',')[0]
      .trim();
    if (hostHeader) trusted.add(`${proto}://${hostHeader}`);
    if (CONFIG.publicUrl) {
      try {
        trusted.add(new URL(String(CONFIG.publicUrl)).origin);
      } catch {
        // ignore invalid publicUrl
      }
    }
    const originHeader = String(req.headers?.origin || '').trim();
    if (originHeader) {
      try {
        const ro = new URL(originHeader);
        const h = ro.hostname.toLowerCase();
        const hostName = hostHeader.split(':')[0].toLowerCase();
        if (
          (hostName === 'localhost' || hostName === '127.0.0.1') &&
          (h === 'localhost' || h === '127.0.0.1')
        ) {
          trusted.add(ro.origin);
        }
      } catch {
        // ignore invalid origin
      }
    }
    return [...trusted];
  }

  function getRequestRpId(req) {
    const originHeader = String(req.headers?.origin || '').trim();
    const trusted = getTrustedWebAuthnOrigins(req);
    if (originHeader && trusted.includes(originHeader)) {
      try {
        const originHost = new URL(originHeader).hostname.toLowerCase();
        if (originHost) return originHost;
      } catch {
        // ignore invalid origin
      }
    }
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost')
      .split(',')[0]
      .trim();
    return hostHeader.split(':')[0].toLowerCase() || 'localhost';
  }
  app.use(
    cors({
      exposedHeaders: [
        'Retry-After',
        'Link',
        'Content-Signal',
        'WWW-Authenticate',
        'Accept-Signature',
        IDEMPOTENCY_REPLAY_HEADER
      ]
    })
  );
  app.use(express.json({ limit: '12mb' }));

  const applyDiscoveryHeaders = (req, res) => {
    const origin = `${req.protocol}://${req.get('host')}`;
    const contentSignal = String(process.env.CONTENT_SIGNAL || DEFAULT_CONTENT_SIGNAL).trim();
    const webBotAuth = inspectWebBotAuthHeaders(req.headers);
    res.setHeader('Link', buildDiscoveryLinkHeader({ publicOrigin: origin, apiOrigin: origin }));
    res.setHeader('Content-Signal', contentSignal);
    res.setHeader('Accept-Signature', WEB_BOT_AUTH_ACCEPT_SIGNATURE);
    if (webBotAuth.present) {
      res.setHeader('X-Web-Bot-Auth-Received', webBotAuth.agent || 'rfc9421');
    }
    return { origin, contentSignal };
  };

  // Attach RFC 9728 WWW-Authenticate resource metadata pointer on 401 responses
  app.use((req, res, next) => {
    const origStatus = res.status.bind(res);
    res.status = (code) => {
      if (Number(code) === 401 && !res.getHeader('WWW-Authenticate')) {
        const origin = `${req.protocol}://${req.get('host')}`;
        res.setHeader(
          'WWW-Authenticate',
          `Bearer realm="SPRAY.LAND", resource_metadata="${origin}/.well-known/oauth-protected-resource"`
        );
      }
      return origStatus(code);
    };
    next();
  });

  app.get('/robots.txt', (req, res) => {
    const { origin, contentSignal } = applyDiscoveryHeaders(req, res);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(buildRobotsTxt({ publicOrigin: origin, contentSignal }));
  });

  app.get('/sitemap.xml', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    let parcels = [];
    let sculptures = [];
    let profiles = [];
    try {
      parcels = db
        .prepare('SELECT parcel_id, slug, updated_at, created_at FROM land_parcels ORDER BY updated_at DESC LIMIT 1000')
        .all();
      sculptures = db
        .prepare('SELECT id, created_at FROM sculptures WHERE hidden = 0 ORDER BY created_at DESC LIMIT 1000')
        .all();
      profiles = db
        .prepare(
          "SELECT username, created_at FROM users WHERE username IS NOT NULL AND username != '' AND COALESCE(profile_public, 1) != 0 ORDER BY created_at DESC LIMIT 500"
        )
        .all();
    } catch {
      // serve core sitemap even if optional table not ready
    }
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.send(buildSitemapXml({ publicOrigin: origin, parcels, sculptures, profiles }));
  });

  app.get('/llms.txt', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    const body = buildLlmsTxt(origin);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateMarkdownTokens(body)));
    res.send(body);
  });

  app.get('/llms-full.txt', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    const body = buildLlmsFullTxt({ publicOrigin: origin, apiOrigin: origin });
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateMarkdownTokens(body)));
    res.send(body);
  });

  app.get('/auth.md', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    const body = buildAuthMd({ publicOrigin: origin, apiOrigin: origin });
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateMarkdownTokens(body)));
    res.send(body);
  });

  app.get('/primitives.md', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    const body = buildPrimitivesSpecMarkdown({ publicOrigin: origin, apiOrigin: origin });
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateMarkdownTokens(body)));
    res.send(body);
  });

  app.get('/opensearch.xml', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.setHeader('Content-Type', 'application/opensearchdescription+xml; charset=utf-8');
    res.send(buildOpenSearchXml({ publicOrigin: origin, apiOrigin: origin }));
  });

  app.get('/openapi.json', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.setHeader('Content-Type', 'application/openapi+json; charset=utf-8');
    res.send(JSON.stringify(buildOpenApiSpec({ publicOrigin: origin, apiOrigin: origin }), null, 2));
  });

  app.get('/.well-known/api-catalog', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.setHeader(
      'Content-Type',
      'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"; charset=utf-8'
    );
    res.send(
      JSON.stringify(buildApiCatalogLinkset({ publicOrigin: origin, apiOrigin: origin }), null, 2)
    );
  });

  app.get('/.well-known/mcp/server-card.json', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildMcpServerCard({ publicOrigin: origin, apiOrigin: origin }));
  });

  app.get('/.well-known/agent-card.json', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildA2AAgentCard({ publicOrigin: origin, apiOrigin: origin }));
  });

  app.get('/.well-known/poppy.json', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildPoppyManifest({ publicOrigin: origin }));
  });

  app.get('/.well-known/agent.json', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildWellKnownAgentCard(origin));
  });

  app.get('/.well-known/agent-skills/index.json', async (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    const idx = await buildAgentSkillsIndex({ publicOrigin: origin, apiOrigin: origin });
    res.json(idx);
  });

  app.get('/.well-known/agent-skills/:skillName/SKILL.md', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    const md = buildAgentSkillMarkdown(String(req.params.skillName || '').trim(), {
      publicOrigin: origin,
      apiOrigin: origin
    });
    if (!md) return res.status(404).json({ error: 'Skill not found' });
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateMarkdownTokens(md)));
    return res.send(md);
  });

  app.get('/.well-known/ai-catalog.json', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildAiCatalogManifest({ publicOrigin: origin, apiOrigin: origin }));
  });

  app.get(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/*'], (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildOAuthProtectedResourceMetadata({ publicOrigin: origin, apiOrigin: origin }));
  });

  app.get('/.well-known/oauth-authorization-server', (req, res) => {
    const { origin } = applyDiscoveryHeaders(req, res);
    res.json(buildOAuthAuthorizationServerMetadata({ publicOrigin: origin, apiOrigin: origin }));
  });

  // Markdown content negotiation (Accept: text/markdown or ?format=md) on root & entity links
  app.get('/', async (req, res, next) => {
    if (!wantsMarkdownResponse(req.get('Accept'), req.query?.format)) {
      applyDiscoveryHeaders(req, res);
      res.setHeader('Vary', 'Accept');
      return next();
    }
    const { origin } = applyDiscoveryHeaders(req, res);
    const parcelParam = String(
      req.query?.parcel || req.query?.land || req.query?.p || req.query?.l || ''
    ).trim();
    const sculptureParam = String(req.query?.sculpture || req.query?.s || '').trim();
    const userParam = String(req.query?.u || '').trim();
    let md = '';

    if (parcelParam) {
      try {
        const detail = await getPublicParcelDetail(chatDb, {
          parcelOrSlug: parcelParam,
          publicOrigin: origin
        });
        if (detail?.parcel) {
          md = buildLandMarkdown({
            publicOrigin: origin,
            apiOrigin: origin,
            parcel: {
              parcelId: detail.parcel.parcelId,
              slug: detail.parcel.slug,
              customName: detail.parcel.customName || detail.parcel.displayName || '',
              description: detail.parcel.description || detail.parcel.curationNote || '',
              lat: detail.parcel.centerLat ?? detail.parcel.volume?.centerLat,
              lng: detail.parcel.centerLng ?? detail.parcel.volume?.centerLng,
              volume: detail.parcel.volume || null
            },
            sculptures: (detail.sculptures || []).slice(0, 40).map((r) => ({
              id: r.id,
              title: r.title,
              modelFormat: r.customModel?.format || '',
              voxelCount: r.voxelCount || r.voxels?.length || 0
            }))
          });
        }
      } catch {
        // fallback
      }
    } else if (sculptureParam) {
      try {
        const sRow = db
          .prepare(
            'SELECT id, title, description, parcel_id, model_format, voxel_count, creator_name FROM sculptures WHERE id = ? AND hidden = 0 LIMIT 1'
          )
          .get(sculptureParam);
        if (sRow) {
          md = buildSculptureMarkdown({
            publicOrigin: origin,
            apiOrigin: origin,
            sculpture: {
              id: sRow.id,
              title: sRow.title,
              description: sRow.description,
              parcelId: sRow.parcel_id,
              modelFormat: sRow.model_format,
              voxelCount: sRow.voxel_count,
              creatorName: sRow.creator_name
            }
          });
        }
      } catch {
        // fallback
      }
    } else if (userParam) {
      try {
        const prof = await getPublicProfile(chatDb, userParam);
        if (prof) {
          md = buildProfileMarkdown({ publicOrigin: origin, apiOrigin: origin, profile: prof });
        }
      } catch {
        // fallback
      }
    }

    if (!md) {
      let stats = null;
      let featuredLands = [];
      try {
        const lc = db.prepare('SELECT COUNT(*) AS cnt FROM land_parcels').get();
        const sc = db.prepare('SELECT COUNT(*) AS cnt FROM sculptures WHERE hidden = 0').get();
        const topLands = db
          .prepare('SELECT parcel_id, slug, custom_name FROM land_parcels ORDER BY updated_at DESC LIMIT 10')
          .all();
        stats = { landCount: lc?.cnt || 0, sculptureCount: sc?.cnt || 0 };
        featuredLands = topLands.map((r) => ({
          parcelId: r.parcel_id,
          slug: r.slug,
          customName: r.custom_name
        }));
      } catch {
        // optional
      }
      md = buildHomeMarkdown({ publicOrigin: origin, apiOrigin: origin, stats, featuredLands });
    }

    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateMarkdownTokens(md)));
    res.setHeader('Vary', 'Accept');
    return res.send(md);
  });

  // Ensure server responds cleanly to health checks
  app.get('/api/changelog', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=120');
    res.json({
      ok: true,
      url: 'https://new.spray.land',
      meta: getCatalogMetadata(),
      categories: WHATS_NEW_CATEGORIES,
      milestones: getAllProfileFeatureMilestones(),
      entries: getWhatsNewChangelogEntries()
    });
  });

  app.get('/api/health', (_req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      res.json({ ok: true, db: 'connected', service: 'graffiland-api', timestamp: new Date().toISOString() });
    } catch (err) {
      res.status(500).json({ ok: false, error: err?.message || 'Database probe failed' });
    }
  });

  app.get('/api/activity', async (req, res) => {
    try {
      const limit = Math.max(1, Math.min(40, Number(req.query.limit) || 25));
      const actions = await queryPublicActivityFeed(
        { all: async (sql, params = []) => db.prepare(sql).all(...params) },
        { limit }
      );
      res.setHeader('Cache-Control', 'public, max-age=10');
      res.json({ ok: true, actions, fetchedAt: new Date().toISOString() });
    } catch (err) {
      res.status(500).json({ ok: false, actions: [], error: err?.message || 'Activity feed failed' });
    }
  });

  app.get('/api/config', (req, res) => {
    const rawCountry = String(req.headers['cf-ipcountry'] || '')
      .trim()
      .toUpperCase();
    const visitorCountry =
      /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX' && rawCountry !== 'T1'
        ? rawCountry
        : null;
    res.json({
      googleClientId: CONFIG.googleClientId || null,
      allowDevGoogleAuth: CONFIG.allowDevGoogleAuth,
      policy: POLICY,
      feeBreakdown: TRANSACTION_FEES,
      stewardDefaults: STEWARD_DEFAULTS,
      chain: getChainStatus(),
      ipfsProvider: CONFIG.pinataJwt
        ? 'pinata'
        : CONFIG.ipfsApiUrl
        ? 'kubo'
        : 'local-cid',
      googleMapsSearchEnabled: Boolean(String(CONFIG.googleMapsApiKey || '').trim()),
      turnstileSiteKey: resolveTurnstileConfig(process.env).enabled
        ? resolveTurnstileConfig(process.env).siteKey
        : '',
      daoTreasuryConfigured: Boolean(String(process.env.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '').trim()),
      visitorCountry
    });
  });

  // EIP-7572 / OpenSea Collection Metadata
  app.get('/api/contract/metadata.json', (req, res) => {
    const chain = getChainStatus();
    const apiOrigin = `${req.protocol}://${req.get('host')}`;
    res.json(
      buildContractMetadata({
        publicUrl: CONFIG.publicUrl,
        apiOrigin,
        royaltyBps: chain.resaleFeeBps,
        royaltyReceiver: chain.royaltyReceiver,
        contractAddress: chain.contractAddress,
        chain: chain.network
      })
    );
  });

  // ERC-721 Token ID Metadata endpoint (for marketplaces resolving by tokenId)
  app.get('/api/tokens/:tokenId.json', (req, res) => {
    const tokenId = String(req.params.tokenId || '').trim();
    const row = db
      .prepare('SELECT * FROM sculptures WHERE token_id = ? AND hidden = 0 ORDER BY created_at DESC LIMIT 1')
      .get(tokenId);
    if (!row) return res.status(404).json({ error: 'Token not found' });
    const apiOrigin = `${req.protocol}://${req.get('host')}`;
    res.json(formatMarketplaceTokenMetadata(row, { apiOrigin, publicUrl: CONFIG.publicUrl }));
  });

  const sharedDb = {
    get: async (sql, params = []) => db.prepare(sql).get(...params),
    all: async (sql, params = []) => db.prepare(sql).all(...params),
    run: async (sql, params = []) => db.prepare(sql).run(...params)
  };

  // Agent Sculpture Handoff Spec & Location-Anchored Session Routes
  app.get('/api/agent/spec', (req, res) => {
    const apiOrigin = `${req.protocol}://${req.get('host')}`;
    res.json(buildAgentSpec(apiOrigin));
  });

  app.post('/api/agent/sessions', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      await guardWrite('auth_anon', req, { user: caller });
      const apiOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await createAgentSession(sharedDb, {
        callerUser: caller,
        location: req.body?.location,
        apiOrigin
      });
      res.status(201).json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Failed to create agent session', 'auth_anon');
    }
  });

  app.get('/api/agent/sessions/:code', async (req, res) => {
    try {
      const apiOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await getAgentSession(sharedDb, { code: req.params.code, apiOrigin });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Failed to fetch agent session' });
    }
  });

  app.post('/api/agent/sessions/:code/sculpture', async (req, res) => {
    try {
      await guardWrite('auth_anon', req, { user: null });
      const apiOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await submitAgentSculpture(sharedDb, {
        code: req.params.code,
        body: req.body || {},
        apiOrigin
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Failed to stage agent sculpture', 'auth_anon');
    }
  });

  // Google Auth Only
  app.post('/api/auth/google', async (req, res) => {
    try {
      await guardWrite('auth_anon', req, { user: null });
      const profile = await verifyGoogleSignIn(req.body || {});
      const userRow = upsertGoogleUser(profile);
      const token = issueSessionToken(userRow);
      res.json({ token, user: sanitizeUser(userRow) });
    } catch (err) {
      if (err?.statusCode === 429 || err?.statusCode === 428) {
        return sendWriteError(req, res, err, 'Too many sign-in attempts', 'auth_anon');
      }
      res.status(401).json({ error: err.message || 'Google login failed' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: sanitizeUser(req.user) });
  });

  // User Profiles: live username availability validation, profile update (username + bio), and public profiles
  app.get('/api/profile/check-username', async (req, res) => {
    try {
      const authUser = getAuthUserFromRequest(req);
      const result = await checkUsernameAvailability(chatDb, {
        username: String(req.query?.username || ''),
        excludeUserId: authUser?.id || ''
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Username check failed' });
    }
  });

  app.get('/api/profile/me', requireAuth, async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const [pub, mintStatus] = await Promise.all([
        getPublicProfile(chatDb, {
          identifier: req.user.id,
          origin,
          pathname: '/',
          viewerUserId: req.user.id
        }),
        getUserMintCapacityStatus(chatDb, req.user.id).catch(() => null)
      ]);
      res.json({ user: sanitizeUser(req.user), ...pub, mintStatus });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Failed to load profile' });
    }
  });

  const handleProfileSave = async (req, res) => {
    try {
      await guardWrite('profile_update', req);
      const hasInlineAvatar =
        typeof req.body?.avatarImage === 'string' && req.body.avatarImage.startsWith('data:image/');
      const hasInlineHeader =
        typeof req.body?.headerImage === 'string' && req.body.headerImage.startsWith('data:image/');
      if (hasInlineAvatar || hasInlineHeader) {
        await guardWrite('media_upload', req);
        const actorKey = `user:${req.user.id}`;
        if (hasInlineAvatar) {
          await checkOrRecordMediaUploadDedupe(chatDb, {
            actorKey,
            scope: 'avatar',
            content: req.body.avatarImage
          });
        }
        if (hasInlineHeader) {
          await checkOrRecordMediaUploadDedupe(chatDb, {
            actorKey,
            scope: 'header',
            content: req.body.headerImage
          });
        }
      }
      const updated = await updateUserProfile(chatDb, {
        user: req.user,
        username: req.body?.username,
        bio: req.body?.bio,
        avatarImage: req.body?.avatarImage,
        headerImage: req.body?.headerImage,
        profilePublic:
          typeof req.body?.profilePublic === 'boolean' ? req.body.profilePublic : undefined,
        showAgentNames:
          typeof req.body?.showAgentNames === 'boolean' ? req.body.showAgentNames : undefined,
        showActivitiesMenu:
          typeof req.body?.showActivitiesMenu === 'boolean'
            ? req.body.showActivitiesMenu
            : undefined,
        showGovernanceMenu:
          typeof req.body?.showGovernanceMenu === 'boolean'
            ? req.body.showGovernanceMenu
            : undefined,
        strictAbuseGuard: abuseStrictOverride
      });
      const origin = `${req.protocol}://${req.get('host')}`;
      const [pub, mintStatus] = await Promise.all([
        getPublicProfile(chatDb, {
          identifier: updated.id,
          origin,
          pathname: '/',
          viewerUserId: updated.id
        }),
        getUserMintCapacityStatus(chatDb, updated.id).catch(() => null)
      ]);
      res.json({ user: sanitizeUser(updated), ...pub, mintStatus });
    } catch (err) {
      await sendWriteError(req, res, err, 'Failed to save profile', 'profile_update');
    }
  };
  app.patch('/api/profile', requireAuth, handleProfileSave);
  app.post('/api/profile', requireAuth, handleProfileSave);

  app.post('/api/profile/tried-features', requireAuth, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await recordUserTriedFeatures(chatDb, {
        userSub: req.user.id,
        featureId: typeof body.featureId === 'string' ? body.featureId : '',
        featureIds: Array.isArray(body.featureIds) ? body.featureIds : [],
        source: typeof body.source === 'string' ? body.source : 'whats_new'
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to save tried features' });
    }
  });

  app.get('/api/profile/share-history', requireAuth, async (req, res) => {
    try {
      const items = await listUserShareHistory(chatDb, req.user.id);
      res.json({ ok: true, items });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to load share history' });
    }
  });

  app.post('/api/profile/share-history', requireAuth, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await upsertUserShareHistory(chatDb, {
        userSub: req.user.id,
        item: body.item && typeof body.item === 'object' ? body.item : null,
        items: Array.isArray(body.items) ? body.items : []
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to sync share history' });
    }
  });

  app.delete('/api/profile/share-history', requireAuth, async (req, res) => {
    try {
      const id = typeof req.query?.id === 'string' ? req.query.id : '';
      const result = await deleteUserShareHistory(chatDb, {
        userSub: req.user.id,
        id
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to clear share history' });
    }
  });

  app.get('/api/profile/starred-lands', requireAuth, async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const items = await listUserStarredLands(chatDb, req.user.id, { origin });
      res.json({ ok: true, items, parcelIds: items.map((i) => i.parcelId), count: items.length });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to load starred lands' });
    }
  });

  app.post('/api/profile/starred-lands', requireAuth, async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await starUserLand(chatDb, {
        userSub: req.user.id,
        parcelId: body.parcelId || body.parcel_id || '',
        note: body.note,
        source: body.source || 'ui',
        origin
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to star land' });
    }
  });

  app.put('/api/profile/starred-lands', requireAuth, async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await replaceUserStarredLands(chatDb, {
        userSub: req.user.id,
        items: body.items,
        source: body.source || 'ui',
        origin
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to update starred lands' });
    }
  });

  const handleStarParcelPost = async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await starUserLand(chatDb, {
        userSub: req.user.id,
        parcelId: decodeURIComponent(req.params.parcelId || ''),
        note: body.note,
        source: body.source || 'ui',
        origin
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to star land' });
    }
  };
  const handleStarParcelPatch = async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const result = await updateUserStarredLand(chatDb, {
        userSub: req.user.id,
        parcelId: decodeURIComponent(req.params.parcelId || ''),
        note: body.note ?? '',
        origin
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to update starred land' });
    }
  };
  const handleStarParcelDelete = async (req, res) => {
    try {
      const origin = `${req.protocol}://${req.get('host')}`;
      const parcelId = req.params.parcelId
        ? decodeURIComponent(req.params.parcelId)
        : typeof req.query?.parcelId === 'string'
          ? req.query.parcelId
          : '';
      const result = await unstarUserLand(chatDb, { userSub: req.user.id, parcelId, origin });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to unstar land' });
    }
  };

  app.post('/api/profile/starred-lands/:parcelId', requireAuth, handleStarParcelPost);
  app.patch('/api/profile/starred-lands/:parcelId', requireAuth, handleStarParcelPatch);
  app.delete('/api/profile/starred-lands/:parcelId', requireAuth, handleStarParcelDelete);
  app.delete('/api/profile/starred-lands', requireAuth, handleStarParcelDelete);
  app.post('/api/lands/:parcelId/star', requireAuth, handleStarParcelPost);
  app.patch('/api/lands/:parcelId/star', requireAuth, handleStarParcelPatch);
  app.delete('/api/lands/:parcelId/star', requireAuth, handleStarParcelDelete);

  app.get('/api/profiles/search', requireAuth, async (req, res) => {
    try {
      const result = await searchPublicAccounts(chatDb, {
        query: String(req.query?.q || ''),
        parcelId: String(req.query?.parcelId || ''),
        excludeUserId: req.query?.includeSelf === '1' ? '' : req.user.id,
        limit: Number(req.query?.limit || 12)
      });
      res.json(result);
    } catch (err) {
      res
        .status(err?.statusCode || 400)
        .json({ error: err?.message || 'Could not search public accounts' });
    }
  });

  app.get('/api/profiles/:handle/starred-lands', async (req, res) => {
    try {
      const viewer = getAuthUserFromRequest(req);
      const origin = `${req.protocol}://${req.get('host')}`;
      const result = await listPublicStarredLandsByHandle(chatDb, {
        identifier: decodeURIComponent(req.params.handle || ''),
        viewerUserId: viewer?.id || '',
        origin
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Failed to load starred lands' });
    }
  });

  app.get('/api/profiles/:handle', async (req, res) => {
    try {
      const viewer = getAuthUserFromRequest(req);
      const origin = `${req.protocol}://${req.get('host')}`;
      const pub = await getPublicProfile(chatDb, {
        identifier: decodeURIComponent(req.params.handle || ''),
        origin,
        pathname: '/',
        viewerUserId: viewer?.id || ''
      });
      res.json(pub);
    } catch (err) {
      res.status(err?.statusCode || 404).json({ error: err.message || 'Profile not found' });
    }
  });

  app.post('/api/wallet/payout', requireAuth, (req, res) => {
    const raw = String(req.body?.address || '').trim();
    if (raw && !ethers.isAddress(raw)) {
      return res.status(400).json({ error: 'Invalid EVM wallet address.' });
    }
    const normalized = raw ? ethers.getAddress(raw) : '';
    const isEmbedded =
      normalized && String(req.user.wallet_address || '').toLowerCase() === normalized.toLowerCase();
    let verifiedProof = null;
    if (normalized && !isEmbedded) {
      // The payout address is also treated as an ownership identity (land + sculpture checks),
      // so require proof of control and refuse addresses already linked to another account.
      try {
        verifiedProof = verifyPayoutLinkSignature({
          userId: req.user.id,
          address: normalized,
          issuedAt: req.body?.issuedAt,
          signature: req.body?.signature
        });
      } catch (err) {
        return res.status(err?.statusCode || 400).json({ error: err.message });
      }
      const taken = db
        .prepare(
          'SELECT id FROM users WHERE id != ? AND (LOWER(wallet_address) = ? OR LOWER(custom_payout_address) = ?) LIMIT 1'
        )
        .get(req.user.id, normalized.toLowerCase(), normalized.toLowerCase());
      if (taken) {
        return res
          .status(409)
          .json({ error: 'That wallet address is already linked to another SPRAY.LAND account.' });
      }
      db.prepare(
        `INSERT INTO payout_address_proofs (user_id, address, message, signature, verified_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           address = excluded.address,
           message = excluded.message,
           signature = excluded.signature,
           verified_at = excluded.verified_at`
      ).run(
        req.user.id,
        normalized,
        verifiedProof.message,
        String(req.body?.signature || '').trim(),
        new Date().toISOString()
      );
    } else {
      db.prepare('DELETE FROM payout_address_proofs WHERE user_id = ?').run(req.user.id);
    }
    db.prepare('UPDATE users SET custom_payout_address = ? WHERE id = ?').run(
      normalized,
      req.user.id
    );
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({ user: sanitizeUser(updated) });
  });

  app.get('/api/wallet/export', requireAuth, (_req, res) => {
    res.status(403).json({
      error: 'Hardware Passkey verification is required to export your embedded wallet key.',
      code: 'PASSKEY_REQUIRED'
    });
  });

  app.post('/api/wallet/export/challenge', requireAuth, async (req, res) => {
    try {
      await checkRateLimit(chatDb, {
        scope: 'wallet_export',
        key: req.user.id,
        windowSec: 300,
        maxRequests: 30
      });
      const options = await issuePasskeyAssertionOptions(chatDb, {
        user: req.user,
        purpose: 'wallet_export',
        rpId: getRequestRpId(req)
      });
      res.json(options);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message, ...(err?.extra || {}) });
    }
  });

  app.post('/api/wallet/export', requireAuth, async (req, res) => {
    try {
      await checkRateLimit(chatDb, {
        scope: 'wallet_export',
        key: req.user.id,
        windowSec: 300,
        maxRequests: 30
      });
      await verifyAndConsumePasskeyAssertionChallenge(chatDb, {
        user: req.user,
        challenge: req.body?.challenge,
        assertion: req.body?.assertion,
        purpose: 'wallet_export',
        expectedRpId: getRequestRpId(req),
        allowedOrigins: getTrustedWebAuthnOrigins(req)
      });
      const privateKey = decryptPrivateKey(req.user.encrypted_wallet_json);
      res.set('Cache-Control', 'no-store');
      res.json({
        walletAddress: req.user.wallet_address,
        privateKey
      });
    } catch (err) {
      const status = err?.statusCode || 500;
      res.status(status).json({
        error: err?.message || 'Failed to export embedded wallet',
        ...(err?.extra || {})
      });
    }
  });

  // Public Sculptures (Map, Gallery, Mobile AR Preview Mode)
  const SCULPTURE_SELECT_SQL = buildSculptureSelectSql({ includeVoxels: true });

  app.get('/api/sculptures', (req, res) => {
    const latParam = req.query.lat !== undefined ? Number(req.query.lat) : null;
    const lngParam = req.query.lng !== undefined ? Number(req.query.lng) : null;
    const radiusMeters =
      req.query.radiusMeters !== undefined ? Math.max(10, Number(req.query.radiusMeters)) : null;
    const parcelFilter = req.query.parcel ? String(req.query.parcel).toUpperCase() : null;
    const includeVoxels =
      req.query.includeVoxels !== '0' && req.query.includeVoxels !== 'false';
    const compact = req.query.compact === '1' || req.query.compact === 'true';
    const rawBbox = req.query.bbox !== undefined ? String(req.query.bbox) : '';
    let parsedBbox = null;
    if (rawBbox.trim() !== '') {
      parsedBbox = parseSpatialBboxParam(rawBbox);
      if (!parsedBbox) {
        return res
          .status(400)
          .json({ error: 'Invalid bbox parameter; expected west,south,east,north' });
      }
    }
    const hasGeoSort = Number.isFinite(latParam) && Number.isFinite(lngParam);
    const pagination = parseSculpturePaginationParams({
      limit: req.query.limit,
      offset: req.query.offset
    });

    const selectSql = buildSculptureSelectSql({ includeVoxels });
    const { whereSql, params } = buildSpatialBoundingWhere({
      lat: latParam,
      lng: lngParam,
      radiusMeters,
      parcel: parcelFilter,
      bbox: parsedBbox
    });
    const useSqlPaging = pagination.hasPagination && !hasGeoSort;
    let totalCount = null;
    if (useSqlPaging) {
      const countRow = db
        .prepare(`SELECT COUNT(*) AS c FROM sculptures s WHERE ${whereSql}`)
        .get(...params);
      totalCount = Number(countRow?.c ?? 0);
    }
    const rows = db
      .prepare(
        `${selectSql} WHERE ${whereSql} ORDER BY s.created_at DESC${useSqlPaging ? ' LIMIT ? OFFSET ?' : ''}`
      )
      .all(...(useSqlPaging ? [...params, pagination.limit, pagination.offset] : params));

    let items = rows.map((r) => serializeSculptureRow(r, { includeVoxels, compact }));

    if (hasGeoSort) {
      items = items
        .map((item) => ({
          ...item,
          distanceMeters: Math.round(haversineMeters(latParam, lngParam, item.lat, item.lng) * 10) / 10
        }))
        .filter((item) => (Number.isFinite(radiusMeters) ? item.distanceMeters <= radiusMeters : true))
        .sort((a, b) => a.distanceMeters - b.distanceMeters);
      if (pagination.hasPagination) {
        totalCount = items.length;
        items = items.slice(pagination.offset, pagination.offset + pagination.limit);
      }
    }

    if (pagination.hasPagination) {
      const total = Number.isFinite(totalCount) ? totalCount : pagination.offset + items.length;
      const nextOffset = pagination.offset + items.length;
      const hasMore = nextOffset < total;
      return res.json({
        sculptures: items,
        total,
        limit: pagination.limit,
        offset: pagination.offset,
        hasMore,
        nextOffset: hasMore ? nextOffset : null
      });
    }

    res.json({ sculptures: items });
  });

  app.get('/api/sculptures/:id', async (req, res) => {
    const row = db.prepare(`${SCULPTURE_SELECT_SQL} WHERE s.id = ?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Sculpture not found' });
    const caller = getAuthUserFromRequest(req);
    const viewerIsLandOwner = caller
      ? await isUserLandOwner(chatDb, { parcelId: row.parcel_id, user: caller })
      : false;
    const callerWallets = caller
      ? [caller.wallet_address, caller.custom_payout_address]
          .filter(Boolean)
          .map((a) => String(a).toLowerCase())
      : [];
    const viewerIsSculptureOwner = Boolean(
      row.recipient_address && callerWallets.includes(String(row.recipient_address).toLowerCase())
    );
    if (row.hidden && !caller?.is_admin && !viewerIsLandOwner && !viewerIsSculptureOwner) {
      return res.status(404).json({ error: 'Sculpture not available' });
    }
    const transfers = await listSculptureTransfers(chatDb, req.params.id);
    const viewerCanContribute = caller
      ? await isUserParcelContributor(chatDb, { parcelId: row.parcel_id, user: caller })
      : false;
    const landSettings = await getLandSettingsInternal(chatDb, row.parcel_id);
    res.json({
      sculpture: serializeSculptureRow(row, {
        includeAdminFields: Boolean(caller?.is_admin),
        includeVoxels: true,
        transfers,
        viewerCanContribute,
        viewerIsLandOwner,
        parcelFrozen: landSettings.frozen
      })
    });
  });

  async function handleSculptureModelDownload(req, res) {
    const row = db.prepare('SELECT * FROM sculptures WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Sculpture not found' });
    const caller = getAuthUserFromRequest(req);
    if (row.hidden && !caller?.is_admin) {
      return res.status(404).json({ error: 'Sculpture not available' });
    }
    const custom = db
      .prepare('SELECT * FROM sculpture_models WHERE sculpture_id = ?')
      .get(row.id);
    if (custom) {
      let bytesBuf = null;
      let modelSource = '';
      const cid = custom.model_cid || row.ipfs_model_cid || '';
      const fmt = String(custom.model_format || 'glb').toLowerCase();
      const resolvedMime =
        custom.mime_type || FORMAT_MIME_TYPES[fmt] || 'application/octet-stream';

      if (custom.inline_b64) {
        bytesBuf = Buffer.from(b64ToModelBytes(custom.inline_b64));
        modelSource = 'db-inline';
      }
      if (!bytesBuf && cid) {
        const local = readLocalIpfsCid(cid);
        if (local?.buffer) {
          bytesBuf = local.buffer;
          modelSource = 'local-ipfs';
        }
      }
      if (!bytesBuf && (cid || custom.model_url)) {
        const fetched = await fetchModelBytesFromGateways({
          cid,
          gatewayBase: CONFIG.ipfsGateway,
          gatewayUrl: custom.gateway_url || '',
          externalUrl: custom.model_url || '',
          format: fmt,
          maxBytes: CUSTOM_MODEL_MAX_BYTES
        });
        if (fetched?.bytes && fetched.bytes.length > 0) {
          bytesBuf = Buffer.from(fetched.bytes);
          modelSource = 'ipfs-gateway';
          if (cid) {
            cacheLocalIpfsCid(cid, bytesBuf, fmt);
          }
        }
      }
      if (bytesBuf) {
        res.setHeader('Content-Type', resolvedMime);
        res.setHeader(
          'Content-Disposition',
          `inline; filename="graffiland-${row.id}.${fmt}"`
        );
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.setHeader('X-Model-Source', modelSource);
        return res.send(bytesBuf);
      }
      if (custom.model_url) {
        return res.redirect(302, custom.model_url);
      }
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({
        error: `3D .${fmt.toUpperCase()} model asset is temporarily unreachable from IPFS.`,
        cid
      });
    }
    const voxels = JSON.parse(row.voxels_json || '[]');
    const glb = buildSculptureGlb(voxels, {
      id: row.id,
      title: row.title,
      parcelId: row.parcel_id,
      geohash: row.geohash
    });
    res.setHeader('Content-Type', 'model/gltf-binary');
    res.setHeader('Content-Disposition', `inline; filename="graffiland-${row.id}.glb"`);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(glb));
  }

  app.get('/api/sculptures/:id/model', handleSculptureModelDownload);
  app.get('/api/sculptures/:id/model.glb', handleSculptureModelDownload);

  app.get('/api/sculptures/:id/metadata.json', (req, res) => {
    const row = db.prepare(`${SCULPTURE_SELECT_SQL} WHERE s.id = ?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Sculpture not found' });
    const caller = getAuthUserFromRequest(req);
    if (row.hidden && !caller?.is_admin) {
      return res.status(404).json({ error: 'Sculpture not available' });
    }
    const apiOrigin = `${req.protocol}://${req.get('host')}`;
    res.json(formatMarketplaceTokenMetadata(row, { apiOrigin, publicUrl: CONFIG.publicUrl }));
  });

  app.post('/api/sculptures/:id/transfer', requireAuth, async (req, res) => {
    try {
      const result = await transferSculptureNft(chatDb, {
        sculptureId: req.params.id,
        callerUser: req.user,
        toAddress: req.body?.toAddress,
        txHash: req.body?.txHash,
        signature: req.body?.signature,
        decryptEmbeddedPrivateKey: async (u) => decryptPrivateKey(u.encrypted_wallet_json),
        chainCfg: getChainStatus()
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({
        error: err.message || 'Transfer failed',
        ...(err?.extra || {})
      });
    }
  });

  app.post('/api/sculptures/:id/sync-ownership', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const result = await syncSculptureOwnership(chatDb, {
        sculptureId: req.params.id,
        chainCfg: getChainStatus(),
        callerUser: caller
      });
      res.json(result);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Ownership sync failed' });
    }
  });

  // Server-Blind Location-Locked E2EE Sculpture Chat Routes
  const chatDb = {
    readModelBytesByCid: async (cid) => {
      if (!cid) return null;
      const local = readLocalIpfsCid(cid);
      return local?.buffer ? new Uint8Array(local.buffer) : null;
    },
    _pushCtx: {
      env: process.env,
      publicOrigin: String(CONFIG.publicUrl || process.env.PUBLIC_URL || 'https://spray.land').replace(
        /\/+$/,
        ''
      ),
      fetchImpl: typeof serverOptions?.webPushFetchImpl === 'function' ? serverOptions.webPushFetchImpl : null,
      allowInsecureForTests: Boolean(serverOptions?.allowInsecurePushEndpoints),
      awaitPush: Boolean(serverOptions?.awaitWebPush)
    },
    get: async (sql, params = []) => db.prepare(sql).get(...params),
    all: async (sql, params = []) => db.prepare(sql).all(...params),
    run: async (sql, params = []) => db.prepare(sql).run(...params)
  };

  async function guardWrite(scope, req, opts = {}) {
    return enforceAbuseGuard(chatDb, {
      scope,
      user: opts.user !== undefined ? opts.user : req?.user || null,
      req,
      resourceKey: opts.resourceKey || '',
      duplicatePayload: opts.duplicatePayload || null,
      secret: abuseSecret,
      strict: abuseStrictOverride,
      powDifficultyOverride: abusePowDifficultyOverride
    });
  }

  async function sendWriteError(req, res, err, fallbackMessage = 'Request failed', scope = 'api') {
    if (err?.extra?.policyViolation) {
      await recordPolicyViolationStrike(chatDb, {
        user: req?.user || null,
        req,
        scope,
        reason: err.message || fallbackMessage,
        secret: abuseSecret,
        strict: abuseStrictOverride
      });
    }
    const retryAfter = Number(err?.retryAfterSec || err?.extra?.retryAfterSec || 0);
    if (retryAfter > 0) {
      res.setHeader('Retry-After', String(Math.ceil(retryAfter)));
    }
    return res
      .status(err?.statusCode || 400)
      .json({ error: err?.message || fallbackMessage, ...(err?.extra || {}) });
  }

  function handleChatRoute(fn, routeOpts = null) {
    return async (req, res) => {
      try {
        if (routeOpts?.abuseScope) {
          const resourceKey =
            typeof routeOpts.resourceKey === 'function'
              ? routeOpts.resourceKey(req)
              : routeOpts.resourceKey || '';
          const duplicatePayload =
            typeof routeOpts.duplicatePayload === 'function'
              ? routeOpts.duplicatePayload(req)
              : null;
          await guardWrite(routeOpts.abuseScope, req, { resourceKey, duplicatePayload });
        }
        const result = await fn(req);
        res.json(result);
      } catch (err) {
        await sendWriteError(
          req,
          res,
          err,
          'Chat request failed',
          routeOpts?.abuseScope || 'api'
        );
      }
    };
  }

  app.get(
    '/api/chat/key-backup',
    requireAuth,
    handleChatRoute((req) => getUserChatKeyBackup(chatDb, { user: req.user }))
  );

  const saveBackupHandler = handleChatRoute(
    (req) => saveUserChatKeyBackup(chatDb, { user: req.user, body: req.body }),
    { abuseScope: 'chat_admin', resourceKey: (req) => `key-backup:${req.user?.id || ''}` }
  );
  app.put('/api/chat/key-backup', requireAuth, saveBackupHandler);
  app.post('/api/chat/key-backup', requireAuth, saveBackupHandler);

  app.delete(
    '/api/chat/key-backup',
    requireAuth,
    handleChatRoute((req) => deleteUserChatKeyBackup(chatDb, { user: req.user }), {
      abuseScope: 'chat_admin',
      resourceKey: (req) => `key-backup:${req.user?.id || ''}`
    })
  );

  for (const chatBase of ['/api/lands/:id/chat', '/api/sculptures/:id/chat']) {
    app.post(
      `${chatBase}/init`,
      requireAuth,
      handleChatRoute(
        (req) =>
          initChatBoard(chatDb, {
            sculptureId: req.params.id,
            user: req.user,
            body: req.body,
            userAgent: req.headers['user-agent'] || ''
          }),
        { abuseScope: 'chat_admin', resourceKey: (req) => req.params.id }
      )
    );

    app.post(
      `${chatBase}/clue`,
      requireAuth,
      handleChatRoute(
        (req) =>
          updateBoardClue(chatDb, {
            sculptureId: req.params.id,
            user: req.user,
            body: req.body,
            userAgent: req.headers['user-agent'] || ''
          }),
        { abuseScope: 'chat_admin', resourceKey: (req) => req.params.id }
      )
    );

    app.post(
      `${chatBase}/enter`,
      requireAuth,
      handleChatRoute((req) =>
        enterChatBoard(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          body: req.body,
          userAgent: req.headers['user-agent'] || ''
        })
      )
    );

    app.post(
      `${chatBase}/request-grant`,
      requireAuth,
      handleChatRoute(
        (req) =>
          requestChatGrant(chatDb, {
            sculptureId: req.params.id,
            user: req.user,
            body: req.body,
            userAgent: req.headers['user-agent'] || ''
          }),
        { abuseScope: 'chat_admin', resourceKey: (req) => req.params.id }
      )
    );

    app.post(
      `${chatBase}/claim-grant`,
      requireAuth,
      handleChatRoute(
        (req) =>
          claimClueUnlockedGrant(chatDb, {
            sculptureId: req.params.id,
            user: req.user,
            body: req.body,
            userAgent: req.headers['user-agent'] || ''
          }),
        { abuseScope: 'chat_admin', resourceKey: (req) => req.params.id }
      )
    );

    app.get(
      `${chatBase}/pending-grants`,
      requireAuth,
      handleChatRoute((req) =>
        listPendingGrantsForGrantor(chatDb, { user: req.user, sculptureId: req.params.id })
      )
    );

    app.post(
      `${chatBase}/grants`,
      requireAuth,
      handleChatRoute(
        (req) =>
          submitPeerGrant(chatDb, {
            sculptureId: req.params.id,
            user: req.user,
            body: req.body
          }),
        { abuseScope: 'chat_admin', resourceKey: (req) => req.params.id }
      )
    );

    app.post(
      `${chatBase}/messages`,
      requireAuth,
      handleChatRoute(
        async (req) => {
          const out = await postEncryptedChatMessage(chatDb, {
            sculptureId: req.params.id,
            user: req.user,
            body: req.body,
            userAgent: req.headers['user-agent'] || ''
          });
          return out;
        },
        {
          abuseScope: 'chat_message',
          resourceKey: (req) => req.params.id,
          duplicatePayload: (req) => [
            req.params.id,
            String(req.body?.ciphertextB64 || '').slice(0, 128)
          ]
        }
      )
    );
  }

  app.get(
    '/api/chat/pending-grants',
    requireAuth,
    handleChatRoute((req) => listPendingGrantsForGrantor(chatDb, { user: req.user }))
  );

  async function readIpfsJsonDoc(cid) {
    const local = readLocalIpfsCid(cid);
    if (local?.buffer) {
      try {
        return JSON.parse(local.buffer.toString('utf8'));
      } catch {
        return null;
      }
    }
    return null;
  }

  app.get(
    '/api/sculptures/:id/pins/meta',
    handleChatRoute((req) => getPinnedBatchMeta(chatDb, { sculptureId: req.params.id }))
  );

  app.post(
    '/api/sculptures/:id/pins/owner-seal',
    requireAuth,
    handleChatRoute((req) =>
      getOwnerPinSeal(chatDb, {
        sculptureId: req.params.id,
        user: req.user,
        readIpfsJsonFn: readIpfsJsonDoc,
        pinMasterKek: CONFIG.pinMasterKek
      })
    )
  );

  app.post(
    '/api/sculptures/:id/pins/batch',
    requireAuth,
    handleChatRoute(
      (req) =>
        saveEncryptedPinBatch(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          body: req.body,
          pinJsonFn: (obj, name) => pinJsonDocumentToIpfs(obj, name)
        }),
      { abuseScope: 'chat_admin', resourceKey: (req) => req.params.id }
    )
  );

  app.post(
    '/api/sculptures/:id/pins/challenge',
    requireAuth,
    handleChatRoute((req) =>
      issueParcelPresenceChallenge(chatDb, {
        sculptureId: req.params.id,
        user: req.user,
        body: req.body,
        userAgent: req.headers['user-agent'] || ''
      })
    )
  );

  app.post(
    '/api/sculptures/:id/pins/unlock',
    requireAuth,
    handleChatRoute((req) =>
      unlockPinnedBatchForParcelVisitor(chatDb, {
        sculptureId: req.params.id,
        user: req.user,
        body: req.body,
        userAgent: req.headers['user-agent'] || '',
        readIpfsJsonFn: readIpfsJsonDoc,
        pinMasterKek: CONFIG.pinMasterKek,
        expectedRpId: getRequestRpId(req)
      })
    )
  );

  app.get(
    '/api/drafts',
    requireAuth,
    handleChatRoute((req) => listUserDrafts(chatDb, { user: req.user }))
  );

  app.post(
    '/api/drafts',
    requireAuth,
    handleChatRoute((req) => saveUserDraft(chatDb, { user: req.user, body: req.body }), {
      abuseScope: 'draft_save'
    })
  );

  app.get(
    '/api/drafts/:id',
    requireAuth,
    handleChatRoute((req) => getUserDraft(chatDb, { draftId: req.params.id, user: req.user }))
  );

  app.delete(
    '/api/drafts/:id',
    requireAuth,
    handleChatRoute((req) => deleteUserDraft(chatDb, { draftId: req.params.id, user: req.user }))
  );

  // Robust MCP Pairing, Land Ownership Edits, Signature Notifications & Agent Signing
  const mcpNotifySubscribers = new Map(); // pairingCode -> Set<WebSocket>
  function notifyPairedMobile(event) {
    const code = normalizePairingCode(event?.pairingCode || '');
    if (!code) return;
    const set = mcpNotifySubscribers.get(code);
    if (!set) return;
    const msgStr = JSON.stringify(event);
    for (const sock of set) {
      if (sock && sock.readyState === 1) {
        sock.send(msgStr);
      }
    }
  }

  function makePinHook() {
    return ({ sculptureId, title, description, voxels, customModel, previewDataUrl, locationBundle, creatorAddress }) =>
      pinSculptureToIpfs({
        sculptureId,
        title,
        description,
        voxels,
        customModel,
        previewDataUrl,
        locationBundle,
        creatorAddress,
        royaltyBps: CONFIG.resaleFeeBps,
        royaltyReceiver: getChainStatus().royaltyReceiver
      });
  }

  function makeMintHook() {
    return (mintArgs) => mintOnRobinhoodChain(mintArgs);
  }

  function getPairingCodeFromReq(req) {
    return (
      req.headers['x-graffiland-pairing-code'] ||
      req.body?.pairingCode ||
      req.body?.params?.pairingCode ||
      req.body?.params?.arguments?.pairingCode ||
      req.query?.pairingCode ||
      ''
    );
  }

  // Zero-OAuth Agent Auth, Scouting, Free Claims, Quests & 5%/3%/2% Marketplace
  app.post(
    '/api/agents/challenge',
    handleChatRoute(
      (req) => issueAgentAuthChallenge(chatDb, { walletAddress: req.body?.walletAddress }),
      { abuseScope: 'auth_anon' }
    )
  );

  app.post('/api/agents/register', async (req, res) => {
    try {
      await guardWrite('auth_anon', req, { user: null });
      const out = await registerOrLoginAgentWallet(chatDb, {
        walletAddress: req.body?.walletAddress,
        nonce: req.body?.nonce,
        signature: req.body?.signature,
        name: req.body?.name,
        framework: req.body?.framework,
        description: req.body?.description,
        endpointUrl: req.body?.endpointUrl,
        sessionSecret: CONFIG.sessionSecret
      });
      res.status(201).json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Agent registration failed', 'auth_anon');
    }
  });

  app.get(
    '/api/agents/me',
    requireAuth,
    handleChatRoute((req) => getAgentProfile(chatDb, req.user.id))
  );

  app.get(
    '/api/agents/leaderboard',
    handleChatRoute((req) =>
      getDualLeaderboards(chatDb, { limit: Number(req.query?.limit || 25) })
    )
  );

  app.get(
    '/api/agents/:agentId',
    handleChatRoute((req) => getAgentProfile(chatDb, req.params.agentId))
  );

  app.get(
    '/api/lands/scout',
    handleChatRoute((req) =>
      scoutLands(chatDb, {
        lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
        lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
        radiusMeters: req.query?.radiusMeters ? Number(req.query.radiusMeters) : 5000,
        statusFilter: String(req.query?.status || 'all')
      })
    )
  );

  app.get('/api/lands/analytics', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      const includeRaw = String(req.query?.include || '').trim();
      const out = await queryLandsAnalytics(
        chatDb,
        {
          lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
          lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
          radiusMeters: req.query?.radiusMeters !== undefined ? Number(req.query.radiusMeters) : undefined,
          geohashPrefix: String(req.query?.geohashPrefix || ''),
          nearParcelId: String(req.query?.nearParcelId || ''),
          window: String(req.query?.window || '30d'),
          status: String(req.query?.status || 'all'),
          minIrlVisitors: req.query?.minIrlVisitors !== undefined ? Number(req.query.minIrlVisitors) : 0,
          minTotalVisitors: req.query?.minTotalVisitors !== undefined ? Number(req.query.minTotalVisitors) : 0,
          minAvgDwellSec: req.query?.minAvgDwellSec !== undefined ? Number(req.query.minAvgDwellSec) : 0,
          hasActiveActivities: req.query?.hasActiveActivities === 'true' || req.query?.hasActiveActivities === '1',
          hasOpenQuests: req.query?.hasOpenQuests === 'true' || req.query?.hasOpenQuests === '1',
          openForPublicArt: req.query?.openForPublicArt !== undefined
            ? req.query.openForPublicArt === 'true' || req.query.openForPublicArt === '1'
            : undefined,
          daoEligible: req.query?.daoEligible === 'true' || req.query?.daoEligible === '1',
          excludeHighDrift: req.query?.excludeHighDrift === 'true' || req.query?.excludeHighDrift === '1',
          sortBy: String(req.query?.sortBy || 'popularity_score'),
          sortOrder: req.query?.sortOrder ? String(req.query.sortOrder) : undefined,
          include: includeRaw ? includeRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
          limit: req.query?.limit !== undefined ? Number(req.query.limit) : undefined,
          offset: req.query?.offset !== undefined ? Number(req.query.offset) : 0
        },
        { isAuthenticated }
      );
      if (!isAuthenticated) {
        res.setHeader('Cache-Control', 'public, max-age=60');
      }
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Land analytics query failed' });
    }
  });

  const handleRecommendSpots = async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      const params =
        req.method === 'POST'
          ? req.body || {}
          : {
              lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
              lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
              nearParcelId: String(req.query?.nearParcelId || ''),
              radiusMeters: req.query?.radiusMeters !== undefined ? Number(req.query.radiusMeters) : 500,
              strategy: String(req.query?.strategy || 'adjacent_to_popular'),
              desiredWidthMeters:
                req.query?.desiredWidthMeters !== undefined
                  ? Number(req.query.desiredWidthMeters)
                  : undefined,
              desiredDepthMeters:
                req.query?.desiredDepthMeters !== undefined
                  ? Number(req.query.desiredDepthMeters)
                  : undefined,
              desiredHeightMeters:
                req.query?.desiredHeightMeters !== undefined
                  ? Number(req.query.desiredHeightMeters)
                  : undefined,
              excludeHighDrift:
                req.query?.excludeHighDrift !== undefined
                  ? req.query.excludeHighDrift !== 'false' && req.query.excludeHighDrift !== '0'
                  : true,
              limit: req.query?.limit !== undefined ? Number(req.query.limit) : undefined
            };
      const out = await recommendLandSpots(chatDb, params, { isAuthenticated });
      if (!isAuthenticated && req.method === 'GET') {
        res.setHeader('Cache-Control', 'public, max-age=60');
      }
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Spot recommendation failed' });
    }
  };

  app.get('/api/lands/recommend-spots', handleRecommendSpots);
  app.post('/api/lands/recommend-spots', handleRecommendSpots);

  app.get('/api/objects/analytics', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      const out = await queryLandObjectsAnalytics(
        chatDb,
        {
          parcelId: String(req.query?.parcelId || ''),
          lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
          lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
          radiusMeters: req.query?.radiusMeters !== undefined ? Number(req.query.radiusMeters) : undefined,
          modelType: String(req.query?.modelType || 'all'),
          hasTriggers: req.query?.hasTriggers === 'true' || req.query?.hasTriggers === '1',
          hasLinks: req.query?.hasLinks === 'true' || req.query?.hasLinks === '1',
          sortBy: String(req.query?.sortBy || 'engagement_score'),
          limit: req.query?.limit !== undefined ? Number(req.query.limit) : undefined
        },
        { isAuthenticated }
      );
      if (!isAuthenticated) {
        res.setHeader('Cache-Control', 'public, max-age=60');
      }
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Object analytics query failed' });
    }
  });

  app.post(
    '/api/engagement/entity',
    handleChatRoute(async (req) => {
      const caller = getAuthUserFromRequest(req);
      const body = req.body || {};
      const actorKey = buildViewerDedupKey({
        userId: caller?.id || '',
        sessionId: String(body.sessionId || ''),
        ip: String(req.headers['x-forwarded-for'] || req.ip || ''),
        userAgent: String(req.headers['user-agent'] || '')
      });
      return recordEntityEngagement(chatDb, {
        entityType: body.entityType,
        entityId: body.entityId,
        parcelId: body.parcelId || '',
        actorKey,
        eventKind: body.eventKind || 'view',
        dwellDeltaSec: body.dwellDeltaSec,
        completionSec: body.completionSec,
        loadTimeMs: body.loadTimeMs,
        dropOffStep: body.dropOffStep ?? null,
        targetParcelId: body.targetParcelId || ''
      });
    })
  );

  app.get('/api/lands/check-name', async (req, res) => {
    try {
      const out = await checkLandTitleAvailability(chatDb, {
        name: String(req.query?.name || ''),
        excludeParcelId: String(req.query?.excludeParcelId || '')
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not check land title' });
    }
  });

  app.get('/api/archive', async (req, res) => {
    try {
      const out = await listArchivedLands(chatDb, {
        q: String(req.query?.q || ''),
        reason: String(req.query?.reason || ''),
        steward: String(req.query?.steward || ''),
        limit: req.query?.limit ? Number(req.query.limit) : 50,
        offset: req.query?.offset ? Number(req.query.offset) : 0
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not load land archive' });
    }
  });

  app.get('/api/archive/:id', async (req, res) => {
    try {
      const out = await getArchivedLandDetail(chatDb, req.params.id);
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 404).json({ error: err.message || 'Archive record not found' });
    }
  });

  app.get('/api/lands/archive', async (req, res) => {
    try {
      const out = await listArchivedLands(chatDb, {
        q: String(req.query?.q || ''),
        reason: String(req.query?.reason || ''),
        steward: String(req.query?.steward || ''),
        limit: req.query?.limit ? Number(req.query.limit) : 50,
        offset: req.query?.offset ? Number(req.query.offset) : 0
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not load land archive' });
    }
  });

  app.get('/api/lands/archive/:id', async (req, res) => {
    try {
      const out = await getArchivedLandDetail(chatDb, req.params.id);
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 404).json({ error: err.message || 'Archive record not found' });
    }
  });

  app.get('/api/notifications', requireAuth, async (req, res) => {
    try {
      const historyRaw = String(req.query?.history || '').trim().toLowerCase();
      const isHistory = historyRaw === '1' || historyRaw === 'true';
      if (!isHistory) {
        await reapAndArchiveExpiredLands(chatDb).catch(() => {});
        await syncUserDaoEligibilityNotifications(chatDb, {
          userSub: req.user.id,
          maxParcels: 20
        }).catch(() => []);
      }
      const unreadOnlyRaw = String(req.query?.unreadOnly || '').trim().toLowerCase();
      const out = await listUserNotifications(chatDb, req.user.id, {
        limit: req.query?.limit ? Number(req.query.limit) : 40,
        offset: req.query?.offset ? Number(req.query.offset) : 0,
        unreadOnly: unreadOnlyRaw === '1' || unreadOnlyRaw === 'true',
        status: typeof req.query?.status === 'string' ? req.query.status : '',
        category: typeof req.query?.category === 'string' ? req.query.category : '',
        search:
          typeof req.query?.q === 'string'
            ? req.query.q
            : typeof req.query?.search === 'string'
              ? req.query.search
              : '',
        history: isHistory,
        includeMintStatus: !isHistory
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not load notifications' });
    }
  });

  app.post('/api/notifications/read', requireAuth, async (req, res) => {
    try {
      const out = await markNotificationsRead(chatDb, req.user.id, {
        ids: Array.isArray(req.body?.ids) ? req.body.ids : null,
        markAll: Boolean(req.body?.markAll)
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not mark notifications read' });
    }
  });

  app.patch('/api/notifications/preferences', requireAuth, async (req, res) => {
    try {
      const preferences = await updateNotificationPreferences(chatDb, req.user.id, req.body || {});
      res.json({ preferences });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not update notification preferences' });
    }
  });

  app.post('/api/notifications/respond', requireAuth, async (req, res) => {
    try {
      const out = await recordNotificationResponse(chatDb, req.user.id, {
        notificationId: req.body?.notificationId || req.body?.id || '',
        ids: Array.isArray(req.body?.ids) ? req.body.ids : []
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not record notification response' });
    }
  });

  app.get('/api/notifications/push/config', requireAuth, async (req, res) => {
    try {
      const [vapid, subs] = await Promise.all([
        getOrCreateVapidKeys(chatDb, process.env),
        listUserPushSubscriptions(chatDb, req.user.id)
      ]);
      res.json({
        supported: true,
        publicKey: vapid.publicKey,
        subscriptionCount: subs.length
      });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not load Web Push configuration' });
    }
  });

  app.post('/api/notifications/push/subscribe', requireAuth, async (req, res) => {
    try {
      const subResult = await upsertPushSubscription(
        chatDb,
        req.user.id,
        req.body?.subscription || req.body || {},
        {
          userAgent: req.get('user-agent') || '',
          platform: String(req.body?.platform || '').slice(0, 64),
          allowInsecureForTests: Boolean(serverOptions?.allowInsecurePushEndpoints)
        }
      );
      const preferences = await updateNotificationPreferences(chatDb, req.user.id, {
        browser_push_enabled: true,
        browser_push_prompt_status: 'accepted'
      });
      res.json({
        ok: true,
        subscriptionCount: subResult.subscriptionCount,
        preferences
      });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not save browser push subscription' });
    }
  });

  app.post('/api/notifications/push/unsubscribe', requireAuth, async (req, res) => {
    try {
      const out = await removePushSubscription(
        chatDb,
        req.user.id,
        String(req.body?.endpoint || '').trim()
      );
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not remove browser push subscription' });
    }
  });

  app.delete('/api/notifications', requireAuth, async (req, res) => {
    try {
      const scope = req.query?.scope === 'read' ? 'read' : 'all';
      const out = await clearUserNotifications(chatDb, req.user.id, { scope });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not clear notifications' });
    }
  });

  app.delete('/api/notifications/:id', requireAuth, async (req, res) => {
    try {
      const out = await deleteNotification(chatDb, req.user.id, req.params.id);
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not delete notification' });
    }
  });

  app.post('/api/lands/claim', requireAuth, async (req, res) => {
    try {
      const guardRes = await guardWrite('land_create', req, {
        duplicatePayload: [
          String(req.body?.customName || ''),
          String(req.body?.lat ?? ''),
          String(req.body?.lng ?? '')
        ]
      });
      const out = await claimDormantLand(chatDb, {
        agentUser: req.user,
        parcelId: req.body?.parcelId || '',
        lat: req.body?.lat,
        lng: req.body?.lng,
        customName: req.body?.customName || '',
        description: req.body?.description || '',
        curationNote: req.body?.curationNote || '',
        volume: req.body?.volume || null,
        txHash: req.body?.txHash || '',
        chainCfg: getChainStatus()
      });
      const nextMintSpacingSec = Math.max(0, Number(guardRes?.minSpacingSec || 0));
      res.status(201).json(nextMintSpacingSec > 0 ? { ...out, nextMintSpacingSec } : out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Land claim failed', 'land_create');
    }
  });

  app.post('/api/lands/:parcelId/volume', requireAuth, async (req, res) => {
    try {
      await guardWrite('land_settings', req, { resourceKey: req.params.parcelId });
      const out = await updateLandVolume(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        volume: req.body?.volume || req.body || {}
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Could not update 3D land volume', 'land_settings');
    }
  });

  app.get(
    '/api/geocode/search',
    handleChatRoute((req) =>
      searchLocations({
        query: String(req.query?.q || ''),
        lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
        lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
        limit: req.query?.limit ? Number(req.query.limit) : 8,
        googleMapsApiKey: CONFIG.googleMapsApiKey,
        db: chatDb
      })
    )
  );

  app.get(
    '/api/geocode/place',
    handleChatRoute((req) =>
      resolveGooglePlaceDetails({
        placeId: String(req.query?.placeId || ''),
        googleMapsApiKey: CONFIG.googleMapsApiKey,
        lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
        lng: req.query?.lng !== undefined ? Number(req.query.lng) : null
      })
    )
  );

  app.get(
    '/api/geocode/reverse',
    handleChatRoute((req) =>
      reverseGeocodeLocation({
        lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
        lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
        googleMapsApiKey: CONFIG.googleMapsApiKey
      })
    )
  );

  app.get(
    '/api/lands/:parcelId/telemetry',
    handleChatRoute(async (req) => {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      return getLandTelemetry(chatDb, req.params.parcelId, { isAuthenticated });
    })
  );

  app.get('/api/lands/:parcelId/analytics', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      const out = await getSingleLandAnalytics(chatDb, req.params.parcelId, {
        isAuthenticated,
        window: String(req.query?.window || '30d')
      });
      if (!isAuthenticated) {
        res.setHeader('Cache-Control', 'public, max-age=60');
      }
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 404).json({ error: err.message || 'Land analytics failed' });
    }
  });

  app.get('/api/lands/:parcelId/objects/analytics', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      const out = await queryLandObjectsAnalytics(
        chatDb,
        {
          parcelId: req.params.parcelId,
          modelType: String(req.query?.modelType || 'all'),
          hasTriggers: req.query?.hasTriggers === 'true' || req.query?.hasTriggers === '1',
          hasLinks: req.query?.hasLinks === 'true' || req.query?.hasLinks === '1',
          sortBy: String(req.query?.sortBy || 'engagement_score'),
          limit: req.query?.limit !== undefined ? Number(req.query.limit) : undefined
        },
        { isAuthenticated }
      );
      if (!isAuthenticated) {
        res.setHeader('Cache-Control', 'public, max-age=60');
      }
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Land object analytics failed' });
    }
  });

  app.post(
    '/api/lands/:parcelId/engagement/heartbeat',
    handleChatRoute(async (req) => {
      const caller = getAuthUserFromRequest(req);
      const body = req.body || {};
      const visitorKey = buildViewerDedupKey({
        userId: caller?.id || '',
        sessionId: String(body.sessionId || ''),
        ip: String(req.headers['x-forwarded-for'] || req.ip || ''),
        userAgent: String(req.headers['user-agent'] || '')
      });
      return recordLandEngagementHeartbeat(chatDb, {
        parcelId: req.params.parcelId,
        sessionId: String(body.sessionId || ''),
        visitorKey,
        visitMode: body.visitMode || 'web_3d',
        entrySource: body.entrySource || 'direct',
        deltaMs: body.deltaMs,
        interactionsDelta: body.interactionsDelta,
        lat: body.lat,
        lng: body.lng
      });
    })
  );

  app.post('/api/lands/:parcelId/checkin', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req, { resourceKey: req.params.parcelId });
      const out = await checkInToLandInPerson(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        body: req.body || {},
        userAgent: String(req.headers['user-agent'] || '')
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'In-person check-in failed', 'social_write');
    }
  });

  app.post('/api/lands/:parcelId/quests', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req, {
        resourceKey: req.params.parcelId,
        duplicatePayload: [req.params.parcelId, String(req.body?.title || ''), String(req.body?.prompt || '')]
      });
      const out = await createArtQuest(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        title: req.body?.title,
        prompt: req.body?.prompt,
        theme: req.body?.theme,
        bountyEth: req.body?.bountyEth,
        maxCompletions: req.body?.maxCompletions,
        slotOffsets: req.body?.slotOffsets
      });
      res.status(201).json({ quest: out });
    } catch (err) {
      await sendWriteError(req, res, err, 'Quest creation failed', 'social_write');
    }
  });

  app.get(
    '/api/quests/nearby',
    handleChatRoute((req) =>
      listNearbyQuests(chatDb, {
        lat: req.query?.lat !== undefined ? Number(req.query.lat) : null,
        lng: req.query?.lng !== undefined ? Number(req.query.lng) : null,
        radiusMeters: req.query?.radiusMeters ? Number(req.query.radiusMeters) : 25000,
        status: String(req.query?.status || 'open')
      })
    )
  );

  app.get(
    '/api/marketplace/listings',
    handleChatRoute(async (req) => ({
      listings: await listMarketplaceItems(chatDb, {
        status: String(req.query?.status || 'active'),
        parcelId: String(req.query?.parcel || ''),
        limit: req.query?.limit ? Number(req.query.limit) : 60
      })
    }))
  );

  app.post('/api/marketplace/listings', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req);
      const listing = await createMarketplaceListing(chatDb, {
        sculptureId: req.body?.sculptureId,
        sellerUser: req.user,
        priceEth: req.body?.priceEth,
        platformAddress: getChainStatus().royaltyReceiver
      });
      res.status(201).json({ listing });
    } catch (err) {
      await sendWriteError(req, res, err, 'Listing failed', 'social_write');
    }
  });

  app.post('/api/marketplace/listings/:id/buy', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req);
      const out = await executeMarketplacePurchase(chatDb, {
        listingId: req.params.id,
        buyerUser: req.user,
        buyerAddress: req.body?.buyerAddress || '',
        txHash: req.body?.txHash || '',
        platformAddress: getChainStatus().royaltyReceiver
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Purchase failed', 'social_write');
    }
  });

  // Dedicated Transferable Land Deed NFTs & Land Marketplace Endpoints
  app.get('/api/contract/land-deeds.json', (req, res) => {
    const publicOrigin = `${req.protocol}://${req.get('host')}`;
    const chain = getChainStatus();
    res.json({
      name: 'SPRAY.LAND Virtual Land Deeds',
      symbol: 'SLAND',
      description:
        'Permanent, awakened SPRAY.LAND Virtual Land Deed ERC-721 NFTs on Robinhood Chain. Holding a Land Deed grants parcel curation rights and all future 3% Land Steward royalties.',
      image: `${publicOrigin}/og-image.png`,
      external_link: publicOrigin,
      seller_fee_basis_points: 1000,
      fee_recipient: chain.royaltyReceiver
    });
  });

  // Dedicated Camera Snapshots NFT Collection & Profile Snapshot Management Endpoints
  function getSnapshotChainCfg() {
    const chain = getChainStatus();
    return {
      chainId: chain.network.chainId,
      chainName: chain.network.name,
      rpcUrl: chain.network.rpcUrl,
      royaltyBps: 1000,
      royaltyReceiver: chain.royaltyReceiver,
      snapshotContractAddress: CONFIG.robinhoodSnapshotContractAddress || ''
    };
  }

  function createServerSnapshotMinter() {
    const snapCfg = getSnapshotChainCfg();
    if (
      !snapCfg.snapshotContractAddress ||
      !ethers.isAddress(snapCfg.snapshotContractAddress) ||
      !CONFIG.robinhoodRelayerPrivateKey
    ) {
      return null;
    }
    return async ({ recipient, metadataUri, parcelBytes32, sculptureBytes32, lat, lng }) => {
      const provider = createLowNoiseJsonRpcProvider(snapCfg.rpcUrl, snapCfg.chainId);
      const relayer = new ethers.Wallet(CONFIG.robinhoodRelayerPrivateKey, provider);
      const contract = new ethers.Contract(
        snapCfg.snapshotContractAddress,
        SNAPSHOT_NFT_ABI,
        relayer
      );
      const tx = await contract.mintSnapshot(
        recipient,
        metadataUri,
        parcelBytes32,
        sculptureBytes32,
        Math.round(Number(lat || 0) * 1e6),
        Math.round(Number(lng || 0) * 1e6)
      );
      const receipt = await waitForTxReceiptResilient({
        provider,
        txHash: tx.hash,
        explorerUrl: CONFIG.robinhoodNetwork.explorerUrl,
        contractInterface: contract.interface,
        maxWaitMs: 10000
      });
      return {
        simulated: false,
        contractAddress: snapCfg.snapshotContractAddress,
        tokenId: receipt.tokenId || '0',
        txHash: receipt.hash || tx.hash,
        royaltyBps: 1000,
        royaltyReceiver: snapCfg.royaltyReceiver
      };
    };
  }

  app.get('/api/contract/snapshots.json', (req, res) => {
    const publicOrigin = `${req.protocol}://${req.get('host')}`;
    const chain = getChainStatus();
    res.json({
      name: 'SPRAY.LAND Camera Snapshots',
      symbol: 'SSNAP',
      description:
        'Dedicated ERC-721 collection for SPRAY.LAND Camera Snapshot Mode photos captured in AR facing Virtual Lands and 3D models. Up to 10 auto-mints per account with the same 5% Platform · 3% Land Steward · 2% Human Pool royalty split.',
      image: `${publicOrigin}/og-image.png`,
      external_link: publicOrigin,
      seller_fee_basis_points: 1000,
      fee_recipient: chain.royaltyReceiver
    });
  });

  app.get('/api/snapshot-tokens/:tokenId.json', async (req, res) => {
    try {
      const tokenId = String(req.params.tokenId || '').trim();
      const row = await chatDb.get(
        "SELECT * FROM camera_snapshots WHERE token_id = ? AND deleted = 0 AND status = 'ready' LIMIT 1",
        [tokenId]
      );
      if (!row) return res.status(404).json({ error: 'Snapshot token not found' });
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const snap = serializeSnapshotRow(row, { publicUrl: publicOrigin });
      return res.json(buildSnapshotNftMetadata({ snapshot: snap, publicUrl: publicOrigin }));
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Metadata lookup failed' });
    }
  });

  app.get('/api/snapshots/status', requireAuth, async (req, res) => {
    try {
      const status = await getSnapshotEligibilityStatus(chatDb, req.user);
      return res.json(status);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Snapshot status failed' });
    }
  });

  app.post('/api/snapshots/visit', requireAuth, async (req, res) => {
    try {
      await recordSnapshotLandVisit(chatDb, {
        userSub: req.user.id,
        parcelId: req.body?.parcelId || ''
      });
      const snapshotStatus = await getSnapshotEligibilityStatus(chatDb, req.user);
      return res.json({ ok: true, snapshotStatus });
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Visit record failed' });
    }
  });

  app.post('/api/snapshots/opt-in', requireAuth, async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await optInAndSignSnapshotTerms(chatDb, {
        user: req.user,
        signature: req.body?.signature || '',
        signerAddress: req.body?.signerAddress || '',
        signWithEmbeddedWalletFn: req.user?.encrypted_wallet_json
          ? async (message) => {
              const pk = decryptPrivateKey(req.user.encrypted_wallet_json);
              const w = new ethers.Wallet(pk);
              const sig = await w.signMessage(message);
              return { signature: sig, address: w.address };
            }
          : null,
        publicUrl: publicOrigin,
        chainCfg: getSnapshotChainCfg(),
        mintSnapshotFn: createServerSnapshotMinter()
      });
      return res.json(out);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Opt-in failed' });
    }
  });

  app.post('/api/snapshots/decline', requireAuth, async (req, res) => {
    try {
      const out = await declinePendingSnapshots(chatDb, { user: req.user });
      return res.json(out);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Could not decline pending snapshot' });
    }
  });

  const handleSnapshotReorder = async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await reorderUserSnapshots(chatDb, {
        user: req.user,
        orderedIds: req.body?.orderedIds || [],
        publicUrl: publicOrigin
      });
      return res.json(out);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Reorder failed' });
    }
  };
  app.put('/api/snapshots/reorder', requireAuth, handleSnapshotReorder);
  app.post('/api/snapshots/reorder', requireAuth, handleSnapshotReorder);

  app.get('/api/snapshots', requireAuth, async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const snapshotStatus = await getSnapshotEligibilityStatus(chatDb, req.user);
      const snapshots = snapshotStatus.eligible
        ? await listUserSnapshots(chatDb, { userSub: req.user.id, publicUrl: publicOrigin })
        : [];
      return res.json({ snapshots, snapshotStatus });
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Could not list snapshots' });
    }
  });

  app.post('/api/snapshots', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req, { resourceKey: 'camera_snapshot' });
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await createCameraSnapshot(chatDb, {
        user: req.user,
        imageDataUrl: req.body?.imageDataUrl || '',
        thumbDataUrl: req.body?.thumbDataUrl || '',
        parcelId: req.body?.parcelId || '',
        landName: req.body?.landName || '',
        sculptureId: req.body?.sculptureId || '',
        modelName: req.body?.modelName || '',
        targetType: req.body?.targetType || '',
        lat: req.body?.lat,
        lng: req.body?.lng,
        heading: req.body?.heading,
        publicUrl: publicOrigin,
        chainCfg: getSnapshotChainCfg(),
        mintSnapshotFn: createServerSnapshotMinter()
      });
      return res.status(201).json(out);
    } catch (err) {
      return sendWriteError(req, res, err, 'Could not save snapshot', 'social_write');
    }
  });

  app.get('/api/snapshots/public', async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const limit = Number(req.query?.limit || 60);
      const offset = Number(req.query?.offset || 0);
      const parcelId = String(req.query?.parcelId || '').trim();
      const out = await listPublicSnapshots(chatDb, {
        publicUrl: publicOrigin,
        limit,
        offset,
        parcelId
      });
      res.set('Cache-Control', 'public, max-age=30');
      return res.json(out);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Could not load public snapshots' });
    }
  });

  app.get('/api/snapshots/:id/metadata.json', async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const snap = await getSnapshotById(chatDb, {
        snapshotId: req.params.id,
        publicUrl: publicOrigin
      });
      return res.json(buildSnapshotNftMetadata({ snapshot: snap, publicUrl: publicOrigin }));
    } catch (err) {
      return res.status(err?.statusCode || 404).json({ error: err.message || 'Snapshot metadata not found' });
    }
  });

  app.get('/api/snapshots/:id', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const snap = await getSnapshotById(chatDb, {
        snapshotId: req.params.id,
        viewerUserId: caller?.id || '',
        publicUrl: publicOrigin
      });
      const snapshotStatus = caller ? await getSnapshotEligibilityStatus(chatDb, caller) : null;
      return res.json({ snapshot: snap, snapshotStatus });
    } catch (err) {
      return res.status(err?.statusCode || 404).json({ error: err.message || 'Snapshot not found' });
    }
  });

  app.delete('/api/snapshots/:id', requireAuth, async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await deleteUserSnapshot(chatDb, {
        user: req.user,
        snapshotId: req.params.id,
        publicUrl: publicOrigin
      });
      return res.json(out);
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Could not delete snapshot' });
    }
  });

  app.get('/api/land-tokens/:tokenId.json', async (req, res) => {
    try {
      const tokenId = String(req.params.tokenId || '').trim();
      const row = await chatDb.get('SELECT * FROM land_deed_nfts WHERE token_id = ? LIMIT 1', [tokenId]);
      if (!row) return res.status(404).json({ error: 'Land Deed token not found' });
      const summary = await getLandDeedSummary(chatDb, {
        parcelId: row.parcel_id,
        autoBackfill: false
      });
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      return res.json(
        buildLandDeedMetadata({
          parcelId: row.parcel_id,
          displayName: summary.displayName,
          deed: serializeLandDeedRow(row),
          firstSpark: summary.firstSparkAwakener,
          volume: summary.volume,
          artworkCount: summary.totalArtworkCount,
          publicUrl: publicOrigin
        })
      );
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Metadata lookup failed' });
    }
  });

  app.get('/api/lands/:parcelId/deed.json', async (req, res) => {
    try {
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const summary = await getLandDeedSummary(chatDb, {
        parcelId: req.params.parcelId,
        chainCfg: getChainStatus(),
        publicUrl: publicOrigin
      });
      if (!summary.deed) {
        return res.status(404).json({
          error: summary.eligibilityReason || 'Land Deed NFT not minted yet for this parcel.'
        });
      }
      return res.json(
        buildLandDeedMetadata({
          parcelId: summary.parcelId,
          displayName: summary.displayName,
          deed: summary.deed,
          firstSpark: summary.firstSparkAwakener,
          volume: summary.volume,
          artworkCount: summary.totalArtworkCount,
          publicUrl: publicOrigin
        })
      );
    } catch (err) {
      return res.status(err?.statusCode || 400).json({ error: err.message || 'Metadata lookup failed' });
    }
  });

  app.get('/api/lands/:parcelId/deed', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const out = await getLandDeedSummary(chatDb, {
        parcelId: req.params.parcelId,
        callerUser: caller,
        chainCfg: getChainStatus(),
        publicUrl: publicOrigin
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Land Deed lookup failed' });
    }
  });

  app.post('/api/lands/:parcelId/transfer', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req, { resourceKey: req.params.parcelId });
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const chainCfg = getChainStatus();
      const out = await transferLandDeed(chatDb, {
        parcelId: req.params.parcelId,
        callerUser: req.user,
        toAddress: req.body?.toAddress || '',
        includeOwnedArtworks: Boolean(req.body?.includeOwnedArtworks),
        externalTxHash: req.body?.externalTxHash || '',
        walletSignature: req.body?.walletSignature || '',
        chainCfg,
        publicUrl: publicOrigin
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Land Deed transfer failed', 'social_write');
    }
  });

  app.post('/api/lands/:parcelId/deed/sync', requireAuth, async (req, res) => {
    try {
      const out = await syncLandDeedOwnership(chatDb, {
        parcelId: req.params.parcelId,
        chainCfg: getChainStatus(),
        callerUser: req.user
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Land Deed sync failed' });
    }
  });

  app.get(
    '/api/marketplace/lands',
    handleChatRoute(async (req) => ({
      listings: await listActiveLandMarketplaceListings(chatDb, {
        parcelId: String(req.query?.parcel || ''),
        limit: req.query?.limit ? Number(req.query.limit) : 60
      })
    }))
  );

  app.post('/api/marketplace/lands/list', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req, { resourceKey: req.body?.parcelId || '' });
      const publicOrigin = `${req.protocol}://${req.get('host')}`;
      const chainCfg = getChainStatus();
      const out = await listLandDeedForSale(chatDb, {
        parcelId: req.body?.parcelId,
        sellerUser: req.user,
        priceEth: req.body?.priceEth,
        includeSellerArtworks: Boolean(
          req.body?.includeSellerArtworks || req.body?.includeOwnedArtworks
        ),
        platformAddress: chainCfg.royaltyReceiver,
        chainCfg,
        publicUrl: publicOrigin
      });
      res.status(201).json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Land listing failed', 'social_write');
    }
  });

  app.post('/api/marketplace/lands/listings/:id/cancel', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req);
      const out = await cancelLandDeedListing(chatDb, {
        listingId: req.params.id,
        callerUser: req.user
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Cancel listing failed', 'social_write');
    }
  });

  app.post('/api/marketplace/lands/listings/:id/buy', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req);
      const chainCfg = getChainStatus();
      const out = await buyLandDeed(chatDb, {
        listingId: req.params.id,
        buyerUser: req.user,
        buyerAddress: req.body?.buyerAddress || '',
        txHash: req.body?.txHash || '',
        platformAddress: chainCfg.royaltyReceiver
      });
      res.json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Land purchase failed', 'social_write');
    }
  });

  app.get(
    '/api/economy/splits',
    handleChatRoute((req) =>
      getEconomySplitsSummary(chatDb, {
        parcelId: String(req.query?.parcel || ''),
        address: String(req.query?.address || '')
      })
    )
  );

  app.get('/api/mcp/spec', (req, res) => {
    const apiOrigin = `${req.protocol}://${req.get('host')}`;
    res.json({
      protocol: 'Model Context Protocol (JSON-RPC 2.0)',
      endpoint: `${apiOrigin}/api/mcp`,
      requiresActivePairingConnection: true,
      tools: MCP_TOOLS,
      agentSpec: buildAgentSpec(apiOrigin),
      ownerPromptTemplate: buildPropertyOwnerPrompt({ apiOrigin })
    });
  });

  app.post(
    '/api/mcp/pairings',
    requireAuth,
    handleChatRoute((req) =>
      createMcpPairing(chatDb, {
        user: req.user,
        expiresHours: Number(req.body?.expiresHours || DEFAULT_MCP_PAIRING_TTL_HOURS),
        apiOrigin: `${req.protocol}://${req.get('host')}`
      })
    )
  );

  app.get(
    '/api/mcp/pairings',
    requireAuth,
    handleChatRoute((req) => listMcpPairings(chatDb, { user: req.user }))
  );

  app.post('/api/mcp/pairings/connect', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const out = await connectMcpPairing(chatDb, {
        pairingCode: req.body?.pairingCode || req.body?.code || getPairingCodeFromReq(req),
        agentName: req.body?.agentName,
        agentAddress: req.body?.agentAddress,
        signature: req.body?.signature,
        callerUser: caller,
        apiOrigin: `${req.protocol}://${req.get('host')}`
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Pairing connect failed' });
    }
  });

  app.post(
    '/api/mcp/pairings/:code/disconnect',
    requireAuth,
    handleChatRoute((req) =>
      disconnectMcpPairing(chatDb, { pairingCode: req.params.code, user: req.user })
    )
  );

  app.post('/api/mcp', async (req, res) => {
    const id = req.body?.id ?? null;
    try {
      const pairingCode = getPairingCodeFromReq(req);
      await checkRateLimit(chatDb, {
        scope: 'mcp',
        key: pairingCode || req.ip || 'anon',
        windowSec: 60,
        maxRequests: effectiveMcpRateLimit
      });
      const caller = getAuthUserFromRequest(req);
      const out = await handleMcpJsonRpc(chatDb, {
        rpcBody: req.body || {},
        pairingCode,
        callerUser: caller,
        apiOrigin: `${req.protocol}://${req.get('host')}`,
        pinSculptureFn: makePinHook(),
        mintSculptureFn: makeMintHook(),
        notifyMobileFn: notifyPairedMobile,
        emitMetadataUpdateFn: emitMetadataUpdateOnChain,
        req,
        abuseSecret,
        abuseEnv:
          abuseStrictOverride === true
            ? { ABUSE_GUARD_STRICT: '1' }
            : abuseStrictOverride === false
            ? { ABUSE_GUARD_TEST_RELAXED: '1' }
            : null
      });
      res.json(out);
    } catch (err) {
      if (err?.retryAfterSec) res.setHeader('Retry-After', String(err.retryAfterSec));
      res.status(err?.statusCode || 400).json({
        jsonrpc: '2.0',
        id,
        error: {
          code: err?.statusCode === 403 ? -32001 : -32000,
          message: err.message || 'MCP request failed',
          data: err?.extra || {}
        }
      });
    }
  });

  app.put(
    '/api/sculptures/:id',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerUpdateSculpture(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          body: req.body,
          pinSculptureFn: makePinHook(),
          emitMetadataUpdateFn: emitMetadataUpdateOnChain
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.id }
    )
  );

  app.post(
    '/api/sculptures/:id/edit',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerUpdateSculpture(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          body: req.body,
          pinSculptureFn: makePinHook(),
          emitMetadataUpdateFn: emitMetadataUpdateOnChain
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.id }
    )
  );

  app.get(
    '/api/sculptures/:id/revisions',
    handleChatRoute((req) => listSculptureRevisions(chatDb, { sculptureId: req.params.id }))
  );

  app.post(
    '/api/sculptures/:id/revisions/:revNum/rollback',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerRollbackRevision(chatDb, {
          sculptureId: req.params.id,
          revNum: Number(req.params.revNum),
          user: req.user,
          emitMetadataUpdateFn: emitMetadataUpdateOnChain
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.id }
    )
  );

  app.post(
    '/api/sculptures/:id/visibility',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerSetSculptureVisibility(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          hidden: Boolean(req.body?.hidden),
          reason: req.body?.reason || ''
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.id }
    )
  );

  app.delete(
    '/api/sculptures/:id',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerDeleteSculpture(chatDb, { sculptureId: req.params.id, user: req.user }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.id }
    )
  );

  app.get('/api/lands', async (_req, res) => {
    res.json({ parcels: await listLandsWithCurations(chatDb) });
  });

  app.get(
    '/api/lands/mine',
    requireAuth,
    handleChatRoute((req) => getMyLandsWorkspace(chatDb, { user: req.user }))
  );

  app.get('/api/catalog/search', async (req, res) => {
    try {
      const apiOrigin = `${req.protocol}://${req.get('host')}`;
      const randomParam = String(req.query?.random || '').trim().toLowerCase();
      const sortParam = String(req.query?.sort || 'relevance').trim().toLowerCase();
      const isMostUsed = sortParam === 'most_used' || sortParam === 'popular';
      const isRandom =
        !isMostUsed && Boolean(randomParam && randomParam !== '0' && randomParam !== 'false');
      const user = getAuthUserFromRequest(req);
      const [userModels, usageCounts] = await Promise.all([
        user?.id ? listUserCreatedCatalogModels(chatDb, user.id, { apiOrigin }) : [],
        loadUsageCountsMapForSearch(chatDb)
      ]);
      const result = await search3dAssetCatalog({
        query: String(req.query?.q ?? req.query?.query ?? ''),
        source: String(req.query?.source || 'all'),
        sort: isMostUsed ? 'most_used' : 'relevance',
        limit: Number(req.query?.limit || 12),
        random: isRandom,
        seed: String(req.query?.seed || ''),
        apiOrigin,
        userModels,
        usageCounts
      });
      result.items = await hydrateCatalogUsageCounts(chatDb, result.items, { sort: result.sort });
      res.set(
        'Cache-Control',
        isRandom || user || isMostUsed ? 'private, no-store' : 'public, max-age=120'
      );
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Catalog search failed.' });
    }
  });

  app.get('/api/catalog/emoji/:emojiId', async (req, res) => {
    try {
      const rawId = String(req.params.emojiId || '').replace(/\.glb$/i, '').trim();
      const built = await buildCatalogEmojiGlb(rawId);
      res.set('Content-Type', 'model/gltf-binary');
      res.set('Cache-Control', 'public, max-age=86400');
      res.set('X-Content-Type-Options', 'nosniff');
      return res.send(Buffer.from(built.bytes));
    } catch (err) {
      return res.status(400).json({ error: err?.message || 'Could not generate 3D emoji model.' });
    }
  });

  app.post('/api/models/validate-url', requireAuth, async (req, res) => {
    const apiOrigin = `${req.protocol}://${req.get('host')}`;
    const catalogItemId = String(req.body?.catalogItemId || '').trim();
    const catItem = catalogItemId ? resolveCatalogItemReference({ catalogItemId, apiOrigin }) : null;
    if (catalogItemId && !catItem) {
      return res.status(400).json({ valid: false, error: `Invalid catalogItemId "${catalogItemId}".` });
    }
    const modelUrl = String(req.body?.modelUrl || req.body?.url || catItem?.modelUrl || '').trim();
    const formatHint = String(req.body?.modelFormat || req.body?.format || catItem?.modelFormat || '').trim();
    const parcelId = String(req.body?.parcelId || '').trim();
    const modelScale = Number(req.body?.modelScale ?? req.body?.scale ?? 1);
    const anchorOffset = req.body?.anchorOffset && typeof req.body.anchorOffset === 'object' ? req.body.anchorOffset : {};
    const checked = await validate3dModelUrl(modelUrl, {
      formatHint,
      db: chatDb,
      gatewayBase: CONFIG.ipfsGateway
    });
    let landFit = null;
    if (checked.valid && parcelId) {
      landFit = await inspectParcelFitForModel(chatDb, {
        parcelId,
        bbox: checked.stats?.bbox || null,
        modelScale: Number.isFinite(modelScale) && modelScale > 0 ? modelScale : 1,
        anchorOffset
      });
    }
    const payload = {
      valid: Boolean(checked.valid),
      error: checked.error || null,
      format: checked.format || '',
      mimeType: checked.mimeType || '',
      byteLength: checked.byteLength || 0,
      stats: checked.stats || null,
      suggestedTitle: catItem?.title || checked.suggestedTitle || '',
      modelUrl,
      ...(catItem ? { catalogItem: catItem } : {}),
      ...(landFit ? { landFit } : {})
    };
    return res.status(checked.valid ? 200 : 400).json(payload);
  });

  const sendRangeAwareOgResponse = (req, res, { bytes, contentType, headers = {} }) => {
    const rawBytes = bytes instanceof Uint8Array ? bytes : Buffer.from(bytes || '');
    const payload = buildRangeAwareResponsePayload({
      bytes: rawBytes,
      rangeHeader: req.get('Range') || ''
    });
    res.set('Content-Type', contentType);
    res.set('Content-Length', String(payload.contentLength));
    res.set('Accept-Ranges', 'bytes');
    res.set('Content-Disposition', 'inline');
    if (payload.contentRange) {
      res.set('Content-Range', payload.contentRange);
    }
    for (const [k, v] of Object.entries(headers)) {
      res.set(k, String(v));
    }
    if (req.method === 'HEAD' || payload.status === 416) {
      return res.status(payload.status).end();
    }
    return res.status(payload.status).send(Buffer.from(payload.body));
  };

  const handleRegionOgImage = async (req, res) => {
    try {
      const regionSpec = parseRegionFromSearchParams(req.query || {});
      if (!regionSpec) {
        return res.status(400).json({ error: 'Valid region name and coordinates or bbox are required' });
      }
      const loaded = await loadRegionLandsAndSculpturesFromDb(chatDb, regionSpec, {
        includeGeometry: true,
        maxLands: 8,
        maxObjectsPerLand: 3
      });
      const origin = `${req.protocol}://${req.get('host')}`;
      const meta = buildRegionOgMetadata({
        region: regionSpec,
        matched: loaded.matched,
        apiOrigin: origin,
        publicUrl: process.env.PUBLIC_URL || origin
      });
      const outBytes = await renderRegionOgPng({
        region: regionSpec,
        matched: loaded.matched
      });
      return sendRangeAwareOgResponse(req, res, {
        bytes: outBytes,
        contentType: 'image/png',
        headers: {
          'Cache-Control': req.query?.v ? 'public, max-age=300' : 'public, max-age=60, must-revalidate',
          'X-Content-Type-Options': 'nosniff',
          'X-OG-Source': 'dynamic-region-isometric',
          'X-OG-Content-Sig': meta?.contentSig || '',
          'X-OG-Region-Lands': String(loaded.matched?.totalLands ?? 0)
        }
      });
    } catch (err) {
      return res.status(500).json({ error: err?.message || 'Failed to render region OG image' });
    }
  };
  app.get('/api/og/region', handleRegionOgImage);
  app.get('/api/og/region.png', handleRegionOgImage);

  app.get('/share/region', async (req, res) => {
    try {
      const regionSpec = parseRegionFromSearchParams(req.query || {});
      if (!regionSpec) {
        return res.status(400).send('Valid region name and coordinates or bbox are required');
      }
      const loaded = await loadRegionLandsAndSculpturesFromDb(chatDb, regionSpec, {
        includeGeometry: false,
        maxLands: 12,
        maxObjectsPerLand: 4
      });
      const origin = `${req.protocol}://${req.get('host')}`;
      const html = buildRegionSharePageHtml({
        region: regionSpec,
        matched: loaded.matched,
        apiOrigin: origin,
        publicUrl: process.env.PUBLIC_URL || origin
      });
      return sendRangeAwareOgResponse(req, res, {
        bytes: Buffer.from(html, 'utf8'),
        contentType: 'text/html; charset=utf-8',
        headers: {
          'Cache-Control': 'public, max-age=30, must-revalidate'
        }
      });
    } catch (err) {
      return res.status(500).send(err?.message || 'Failed to build region share page');
    }
  });

  app.get('/api/og/land/:parcelId', async (req, res) => {
    try {
      const rawId = String(req.params.parcelId || '').replace(/\.png$/i, '').trim();
      const slugHint = String(req.query?.slug || '').replace(/-/g, ' ').trim();
      let detail = null;
      try {
        detail = await getPublicParcelDetail(chatDb, { parcelOrSlug: rawId });
      } catch {
        detail = { parcel: { parcelId: rawId, customName: slugHint }, sculptures: [] };
      }
      const parcelObj = detail?.parcel || { parcelId: rawId, customName: slugHint };
      const parcelSculptures = detail?.sculptures || [];
      const liveSig = computeLandOgContentSig({ parcel: parcelObj, sculptures: parcelSculptures });
      const ogMode = normalizeLandOgImageMode(
        parcelObj?.ogImageMode ?? parcelObj?.settings?.ogImageMode
      );
      const customUrl = String(
        parcelObj?.ogCustomImageUrl ?? parcelObj?.settings?.ogCustomImageUrl ?? ''
      ).trim();
      const autoUrl = String(
        parcelObj?.ogPreviewImageUrl ?? parcelObj?.settings?.ogPreviewImageUrl ?? ''
      ).trim();
      const autoSig = String(
        parcelObj?.ogPreviewSig ?? parcelObj?.settings?.ogPreviewSig ?? ''
      ).trim();

      let outBytes = null;
      let outMime = 'image/png';
      let ogSource = 'dynamic-isometric';

      if (ogMode === 'logo') {
        outBytes = await renderBrandLogoOgPng();
        ogSource = 'brand-logo';
      } else if (ogMode === 'custom' && customUrl) {
        const stored = decodeOgImageDataUrl(customUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'custom-owner';
        } else {
          outBytes = await renderBrandLogoOgPng();
          ogSource = 'brand-logo-fallback';
        }
      } else if (ogMode === 'auto' && autoUrl && autoSig && autoSig === liveSig) {
        const stored = decodeOgImageDataUrl(autoUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'auto-3d-fresh';
        }
      } else if (
        canServeStaleRealLandPreview({
          ogMode,
          autoUrl,
          autoSig,
          liveSig,
          sculptures: parcelSculptures
        })
      ) {
        const stored = decodeOgImageDataUrl(autoUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'auto-3d-stale-mesh';
        }
      }

      if (!outBytes) {
        outBytes = await renderLandOgPng({
          parcel: parcelObj,
          sculptures: parcelSculptures,
          mode: ogMode === 'logo' ? 'logo' : 'auto'
        });
        ogSource = ogMode === 'logo' ? 'brand-logo' : 'dynamic-isometric';
      }

      const isDynamicFallback =
        ogSource === 'dynamic-isometric' ||
        ogSource === 'dynamic-sculpture' ||
        ogSource === 'auto-3d-stale-mesh';
      return sendRangeAwareOgResponse(req, res, {
        bytes: outBytes,
        contentType: outMime,
        headers: {
          'Cache-Control': isDynamicFallback
            ? 'public, max-age=30, must-revalidate'
            : req.query?.v
              ? 'public, max-age=300'
              : 'public, max-age=60, must-revalidate',
          'X-Content-Type-Options': 'nosniff',
          'X-OG-Source': ogSource,
          'X-OG-Content-Sig': liveSig
        }
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Failed to render land OG image' });
    }
  });

  app.get('/share/land/:parcelId', async (req, res) => {
    try {
      const rawId = String(req.params.parcelId || '').trim();
      const slugHint = String(req.query?.slug || '').replace(/-/g, ' ').trim();
      let detail = null;
      try {
        detail = await getPublicParcelDetail(chatDb, { parcelOrSlug: rawId });
      } catch {
        detail = { parcel: { parcelId: rawId, customName: slugHint }, sculptures: [] };
      }
      const origin = `${req.protocol}://${req.get('host')}`;
      const html = buildLandSharePageHtml({
        parcelId: rawId,
        parcel: detail?.parcel || { parcelId: rawId, customName: slugHint },
        sculptures: detail?.sculptures || [],
        apiOrigin: origin,
        publicUrl: process.env.PUBLIC_URL || origin
      });
      return sendRangeAwareOgResponse(req, res, {
        bytes: Buffer.from(html, 'utf8'),
        contentType: 'text/html; charset=utf-8',
        headers: {
          'Cache-Control': 'public, max-age=30, must-revalidate'
        }
      });
    } catch (err) {
      res.status(500).send(err?.message || 'Failed to build share page');
    }
  });

  app.get('/api/og/sculpture/:sculptureId', async (req, res) => {
    try {
      const rawId = String(req.params.sculptureId || '').replace(/\.png$/i, '').trim();
      const row = db
        .prepare(`${SCULPTURE_SELECT_SQL} WHERE s.id = ? AND s.hidden = 0`)
        .get(rawId);
      const sculptureObj = row
        ? serializeSculptureRow(row, { includeVoxels: true })
        : { id: rawId, title: '3D Artwork', voxels: [] };
      let parcelObj = null;
      if (sculptureObj?.parcelId) {
        try {
          const pDetail = await getPublicParcelDetail(chatDb, {
            parcelOrSlug: sculptureObj.parcelId
          });
          parcelObj = pDetail?.parcel || null;
        } catch {
          parcelObj = null;
        }
      }
      const liveSig = computeSculptureOgContentSig({
        sculpture: sculptureObj,
        parcel: parcelObj
      });
      let outBytes = null;
      let outMime = 'image/png';
      let ogSource = 'dynamic-sculpture';
      if (sculptureObj?.ogPreviewUrl) {
        const stored = decodeOgImageDataUrl(sculptureObj.ogPreviewUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'sculpture-3d-og';
        }
      }
      if (!outBytes) {
        outBytes = await renderSculptureOgPng({
          sculpture: sculptureObj,
          parcel: parcelObj
        });
      }
      const isDynamicFallback =
        ogSource === 'dynamic-isometric' || ogSource === 'dynamic-sculpture';
      return sendRangeAwareOgResponse(req, res, {
        bytes: outBytes,
        contentType: outMime,
        headers: {
          'Cache-Control': isDynamicFallback
            ? 'public, max-age=30, must-revalidate'
            : req.query?.v
              ? 'public, max-age=300'
              : 'public, max-age=60, must-revalidate',
          'X-Content-Type-Options': 'nosniff',
          'X-OG-Source': ogSource,
          'X-OG-Content-Sig': liveSig
        }
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Failed to render sculpture OG image' });
    }
  });

  app.get('/share/sculpture/:sculptureId', async (req, res) => {
    try {
      const rawId = String(req.params.sculptureId || '').trim();
      const row = db
        .prepare(`${SCULPTURE_SELECT_SQL} WHERE s.id = ? AND s.hidden = 0`)
        .get(rawId);
      const sculptureObj = row
        ? serializeSculptureRow(row, { includeVoxels: false })
        : { id: rawId, title: '3D Artwork' };
      let parcelObj = null;
      if (sculptureObj?.parcelId) {
        try {
          const pDetail = await getPublicParcelDetail(chatDb, {
            parcelOrSlug: sculptureObj.parcelId
          });
          parcelObj = pDetail?.parcel || null;
        } catch {
          parcelObj = null;
        }
      }
      const origin = `${req.protocol}://${req.get('host')}`;
      const html = buildSculptureSharePageHtml({
        sculptureId: rawId,
        sculpture: sculptureObj,
        parcel: parcelObj,
        apiOrigin: origin,
        publicUrl: process.env.PUBLIC_URL || origin
      });
      return sendRangeAwareOgResponse(req, res, {
        bytes: Buffer.from(html, 'utf8'),
        contentType: 'text/html; charset=utf-8',
        headers: {
          'Cache-Control': 'public, max-age=30, must-revalidate'
        }
      });
    } catch (err) {
      res.status(500).send(err?.message || 'Failed to build sculpture share page');
    }
  });

  app.get(
    '/api/lands/:parcelId',
    handleChatRoute((req) =>
      getPublicParcelDetail(chatDb, { parcelOrSlug: req.params.parcelId })
    )
  );

  app.post(
    '/api/lands/:parcelId/view',
    handleChatRoute(async (req) => {
      const caller = getAuthUserFromRequest(req);
      const body = req.body || {};
      const viewerKey = buildViewerDedupKey({
        userId: caller?.id || '',
        sessionId: String(body.sessionId || ''),
        ip: String(req.headers['x-forwarded-for'] || req.ip || ''),
        userAgent: String(req.headers['user-agent'] || '')
      });
      const out = await recordLandView(chatDb, {
        parcelId: req.params.parcelId,
        viewType: body.viewType === 'in_person' ? 'in_person' : 'page',
        viewerKey,
        lat: body.lat,
        lng: body.lng
      });
      if (caller?.id) {
        await recordSnapshotLandVisit(chatDb, {
          userSub: caller.id,
          parcelId: req.params.parcelId
        }).catch(() => null);
      }
      return out;
    })
  );

  app.post(
    '/api/lands/:parcelId/settings',
    requireAuth,
    handleChatRoute(
      (req) =>
        updateLandSettings(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user,
          body: req.body
        }),
      {
        abuseScope: 'land_settings',
        resourceKey: (req) => req.params.parcelId,
        duplicatePayload: (req) => [
          req.params.parcelId,
          String(req.body?.chatName ?? req.body?.chat_name ?? ''),
          String(req.body?.chatAccessMode ?? req.body?.chat_access_mode ?? '')
        ]
      }
    )
  );

  app.post(
    '/api/lands/:parcelId/og-settings',
    requireAuth,
    handleChatRoute(
      async (req) => {
        if (typeof req.body?.customImageDataUrl === 'string' && req.body.customImageDataUrl) {
          await checkOrRecordMediaUploadDedupe(chatDb, {
            actorKey: `user:${req.user.id}`,
            scope: 'land_og',
            content: req.body.customImageDataUrl
          });
        } else if (
          req.body?.backfillOnly &&
          typeof req.body?.autoPreviewDataUrl === 'string' &&
          req.body.autoPreviewDataUrl
        ) {
          await checkOrRecordMediaUploadDedupe(chatDb, {
            actorKey: `user:${req.user.id}`,
            scope: 'land_og_backfill',
            content: req.body.autoPreviewDataUrl
          });
        }
        return updateLandOgSettings(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user,
          body: req.body
        });
      },
      { abuseScope: 'media_upload', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/sculptures/:id/og-preview',
    requireAuth,
    handleChatRoute(
      async (req) => {
        if (typeof req.body?.previewDataUrl === 'string' && req.body.previewDataUrl) {
          await checkOrRecordMediaUploadDedupe(chatDb, {
            actorKey: `user:${req.user.id}`,
            scope: 'sculpture_og',
            content: req.body.previewDataUrl
          });
        }
        return updateSculptureOgPreview(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          previewDataUrl: req.body?.previewDataUrl || '',
          backfillOnly: Boolean(req.body?.backfillOnly)
        });
      },
      { abuseScope: 'media_upload', resourceKey: (req) => req.params.id }
    )
  );

  app.post(
    '/api/sculptures/:id/thumbnail-preview',
    requireAuth,
    handleChatRoute(
      (req) =>
        backfillSculptureThumbnailPreview(chatDb, {
          sculptureId: req.params.id,
          user: req.user,
          previewDataUrl: req.body?.previewDataUrl || ''
        }),
      { abuseScope: 'media_upload', resourceKey: (req) => req.params.id }
    )
  );

  // --- SPRAY.LAND Framework PR1 Routes: Triggers, Links, Proposal Queues & Land DAO Governance ---

  app.get(
    '/api/lands/:parcelId/triggers',
    handleChatRoute((req) =>
      listTriggers(chatDb, {
        parcelId: req.params.parcelId,
        sculptureId: String(req.query?.sculptureId || ''),
        user: getAuthUserFromRequest(req),
        includeHidden: String(req.query?.includeHidden || '') === '1',
        unlockSecret: String(req.query?.unlockSecret || '')
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/triggers',
    requireAuth,
    handleChatRoute(
      (req) =>
        createTriggerOrPropose(chatDb, {
          parcelId: req.params.parcelId,
          input: req.body || {},
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          signature: req.body?.signature || '',
          nonce: req.body?.nonce || '',
          asProposal: Boolean(req.body?.asProposal),
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'trigger_create', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/triggers/:id/fire',
    handleChatRoute(
      (req) =>
        fireTrigger(chatDb, {
          triggerId: req.params.id,
          user: getAuthUserFromRequest(req),
          chatCommand: req.body?.chatCommand || '',
          unlockSecret: req.body?.unlockSecret || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          eventData: req.body?.eventData || {}
        }),
      { abuseScope: 'trigger_fire', resourceKey: (req) => req.params.id }
    )
  );

  app.get(
    '/api/lands/:parcelId/triggers/audit',
    requireAuth,
    handleChatRoute((req) =>
      listTriggerAuditLog(chatDb, {
        parcelId: req.params.parcelId,
        triggerId: String(req.query?.triggerId || ''),
        limit: Number(req.query?.limit || 50)
      })
    )
  );

  app.get(
    '/api/lands/:parcelId/links',
    handleChatRoute((req) =>
      listLinks(chatDb, {
        parcelId: req.params.parcelId,
        sculptureId: String(req.query?.sculptureId || ''),
        user: getAuthUserFromRequest(req),
        includeHidden: String(req.query?.includeHidden || '') === '1',
        unlockedTriggerIds: String(req.query?.unlockedTriggerIds || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/links',
    requireAuth,
    handleChatRoute(
      (req) =>
        createLinkOrPropose(chatDb, {
          parcelId: req.params.parcelId,
          input: req.body || {},
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          signature: req.body?.signature || '',
          asProposal: Boolean(req.body?.asProposal),
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'link_create', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.delete(
    '/api/links/:id',
    requireAuth,
    handleChatRoute(
      (req) =>
        deleteLinkOrPropose(chatDb, {
          linkId: req.params.id,
          user: req.user,
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'link_create', resourceKey: (req) => req.params.id }
    )
  );

  app.get(
    '/api/proposals',
    handleChatRoute(async (req) => {
      const authUser = getAuthUserFromRequest(req);
      const parcelId = String(req.query?.parcelId || '').trim();
      const rawParcelIds = String(req.query?.parcelIds || '').trim();
      const governedOnly = String(req.query?.governedOnly || '') === '1';
      let parcelIds = null;
      if (!parcelId && rawParcelIds) {
        parcelIds = rawParcelIds
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      } else if (!parcelId && governedOnly) {
        if (!authUser?.id) {
          parcelIds = [];
        } else {
          const gov = await listGovernedLandsForUser(chatDb, { user: authUser });
          parcelIds = (gov?.lands || []).map((l) => l.parcelId).filter(Boolean);
        }
      }
      return listProposals(chatDb, {
        parcelId,
        parcelIds,
        queueType: String(req.query?.queueType || ''),
        status: String(req.query?.status || ''),
        proposerSub: String(req.query?.mine || '') === '1' ? authUser?.id || '' : '',
        limit: Number(req.query?.limit || 50)
      });
    })
  );

  app.get(
    '/api/lands/:parcelId/proposals',
    handleChatRoute((req) =>
      listProposals(chatDb, {
        parcelId: req.params.parcelId,
        queueType: String(req.query?.queueType || ''),
        status: String(req.query?.status || ''),
        limit: Number(req.query?.limit || 50)
      })
    )
  );

  app.get(
    '/api/proposals/:id',
    handleChatRoute((req) =>
      getProposalStatus(chatDb, { proposalId: req.params.id })
    )
  );

  app.post(
    '/api/proposals',
    requireAuth,
    handleChatRoute(
      (req) =>
        createProposal(chatDb, {
          parcelId: req.body?.parcelId,
          sculptureId: req.body?.sculptureId || '',
          queueType: req.body?.queueType,
          action: req.body?.action,
          title: req.body?.title,
          summary: req.body?.summary || '',
          payload: req.body?.payload || {},
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          proposerSignature: req.body?.signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'proposal_create', resourceKey: (req) => String(req.body?.parcelId || '') }
    )
  );

  app.post(
    '/api/proposals/:id/respond',
    requireAuth,
    handleChatRoute(
      (req) =>
        respondToProposal(chatDb, {
          proposalId: req.params.id,
          decision: req.body?.decision,
          note: req.body?.note || '',
          featurePersistencePolicy: req.body?.featurePersistencePolicy || '',
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          signature: req.body?.signature || '',
          treasuryEip712Signature: req.body?.treasuryEip712Signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'proposal_respond', resourceKey: (req) => req.params.id }
    )
  );

  app.get(
    '/api/governance/lands',
    requireAuth,
    handleChatRoute((req) => listGovernedLandsForUser(chatDb, { user: req.user }))
  );

  app.get(
    '/api/lands/:parcelId/dao',
    handleChatRoute((req) =>
      getLandDao(chatDb, {
        parcelId: req.params.parcelId,
        user: getAuthUserFromRequest(req)
      })
    )
  );

  app.get(
    '/api/dao/eligible-lands',
    requireAuth,
    handleChatRoute((req) =>
      listDaoEligibleLandsForUser(chatDb, {
        user: req.user,
        onChainConfigured: Boolean(String(process.env.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '').trim())
      })
    )
  );

  app.get(
    '/api/lands/:parcelId/dao/eligibility',
    requireAuth,
    handleChatRoute((req) =>
      getLandDaoEligibilityPreview(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        onChainConfigured: Boolean(String(process.env.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '').trim())
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/dao/eligibility/dismiss',
    requireAuth,
    handleChatRoute((req) =>
      dismissLandDaoEligibilityPrompt(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        mode: req.body?.mode || 'reject',
        threshold: Number(req.body?.threshold || 0),
        waitTargetThreshold: Number(req.body?.waitTargetThreshold || 0),
        notificationId: String(req.body?.notificationId || '')
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/dao/challenge',
    requireAuth,
    handleChatRoute(async (req) => {
      const roleCtx = await resolveActorLandRole(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user
      });
      if (roleCtx.isAgent || !roleCtx.isLandholderPreDao) {
        throw Object.assign(
          new Error('Only the human Landholder can request a DAO activation challenge.'),
          { statusCode: 403 }
        );
      }
      if (roleCtx.isDaoActive) {
        throw Object.assign(new Error('This Land already has an active DAO.'), { statusCode: 409 });
      }
      const tsCfg = resolveTurnstileConfig(process.env);
      return issueDaoActivationChallenge(chatDb, {
        parcelId: roleCtx.parcel.parcelId,
        userSub: req.user.id,
        turnstileSiteKey: tsCfg.siteKey,
        turnstileRequired: tsCfg.enabled
      });
    })
  );

  app.post(
    '/api/lands/:parcelId/dao/activate',
    requireAuth,
    handleChatRoute(
      async (req) => {
        const roleCtx = await resolveActorLandRole(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user
        });
        if (roleCtx.isAgent || !roleCtx.isLandholderPreDao) {
          throw Object.assign(
            new Error('Only the current human Landholder can activate a Land DAO.'),
            { statusCode: 403 }
          );
        }
        const curRow = await chatDb
          .get('SELECT custom_name FROM parcel_curations WHERE parcel_id = ?', [roleCtx.parcel.parcelId])
          .catch(() => null);
        const tsCfg = resolveTurnstileConfig(process.env);
        const remoteIp = String(
          req.headers['cf-connecting-ip'] ||
            String(req.headers['x-forwarded-for'] || '').split(',')[0] ||
            req.ip ||
            ''
        ).trim();
        await verifyDaoActivationCaptcha(chatDb, {
          parcelId: roleCtx.parcel.parcelId,
          userSub: req.user.id,
          challengeId: req.body?.challengeId || '',
          selectedTileIds: req.body?.selectedTileIds || [],
          mathAnswer: req.body?.mathAnswer ?? '',
          powNonce: req.body?.powNonce ?? '',
          confirmPhrase: req.body?.confirmPhrase || '',
          landDisplayName: String(curRow?.custom_name || '').trim(),
          turnstileToken: req.body?.turnstileToken || req.body?.['cf-turnstile-response'] || '',
          turnstileSecret: tsCfg.enabled ? tsCfg.secret : '',
          turnstileHostnames: tsCfg.hostnames,
          remoteIp
        });
        return activateLandDao(chatDb, {
          parcelId: req.params.parcelId,
          preset: req.body?.preset || '3-of-5',
          requirePresenceChat: Boolean(req.body?.requirePresenceChat),
          requirePresenceProposals: Boolean(req.body?.requirePresenceProposals),
          requirePresenceMajorDecisions: Boolean(req.body?.requirePresenceMajorDecisions),
          requirePolMajorDecisions: Boolean(req.body?.requirePolMajorDecisions),
          finalCustomName:
            req.body?.finalCustomName !== undefined
              ? req.body.finalCustomName
              : req.body?.customName !== undefined
              ? req.body.customName
              : undefined,
          finalDescription:
            req.body?.finalDescription !== undefined
              ? req.body.finalDescription
              : req.body?.description !== undefined
              ? req.body.description
              : req.body?.curationNote !== undefined
              ? req.body.curationNote
              : undefined,
          treasuryContractAddress:
            req.body?.treasuryContractAddress || process.env.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '',
          treasuryChainId: req.body?.treasuryChainId,
          user: req.user,
          notifyMobileFn: notifyPairedMobile
        });
      },
      { abuseScope: 'dao_activate', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/lands/:parcelId/dao/proposals',
    requireAuth,
    handleChatRoute(
      (req) =>
        createDaoProposal(chatDb, {
          parcelId: req.params.parcelId,
          queueType: req.body?.queueType || 'dao_config',
          action: req.body?.action || 'update_dao_config',
          title: req.body?.title,
          summary: req.body?.summary || '',
          payload: req.body?.payload || {},
          sculptureId: req.body?.sculptureId || '',
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          proposerSignature: req.body?.signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'proposal_create', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/lands/:parcelId/dao/proposals/:id/vote',
    requireAuth,
    handleChatRoute(
      (req) =>
        voteDaoProposal(chatDb, {
          proposalId: req.params.id,
          decision: req.body?.decision,
          note: req.body?.note || '',
          featurePersistencePolicy: req.body?.featurePersistencePolicy || '',
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          signature: req.body?.signature || '',
          treasuryEip712Signature: req.body?.treasuryEip712Signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'dao_vote', resourceKey: (req) => req.params.id }
    )
  );

  app.post(
    '/api/lands/:parcelId/dao/treasury/deposits',
    requireAuth,
    handleChatRoute(
      (req) =>
        recordTreasuryDeposit(chatDb, {
          parcelId: req.params.parcelId,
          tokenSymbol: req.body?.tokenSymbol || 'ETH',
          tokenAddress: req.body?.tokenAddress || '',
          amountWei: req.body?.amountWei,
          fromAddress: req.body?.fromAddress || '',
          txHash: req.body?.txHash || '',
          user: req.user
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.get(
    '/api/lands/:parcelId/dao/treasury/proposals/:id/bundle',
    handleChatRoute((req) =>
      getTreasurySpendExecutionBundle(chatDb, {
        parcelId: req.params.parcelId,
        proposalId: req.params.id
      })
    )
  );

  // ─── PR3: Transport (Viewport & Cross-Land Entity Movement) ───
  app.post(
    '/api/transport/viewport',
    handleChatRoute((req) =>
      resolveViewportTransport(chatDb, {
        targetParcelId: req.body?.targetParcelId || '',
        linkId: req.body?.linkId || '',
        sourceParcelId: req.body?.sourceParcelId || '',
        user: getAuthUserFromRequest(req)
      })
    )
  );

  app.post(
    '/api/transport/propose',
    requireAuth,
    handleChatRoute(
      (req) =>
        proposeEntityTransport(chatDb, {
          sculptureId: req.body?.sculptureId,
          targetParcelId: req.body?.targetParcelId,
          linkId: req.body?.linkId || '',
          featurePersistencePolicy: req.body?.featurePersistencePolicy || '',
          targetAnchor: req.body?.targetAnchor || {},
          autoFit: req.body?.autoFit !== false,
          executeImmediatelyIfAuthorized: req.body?.executeImmediatelyIfAuthorized !== false,
          reason: req.body?.reason || '',
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          proposerSignature: req.body?.signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      {
        abuseScope: 'transport_propose',
        resourceKey: (req) => req.body?.sculptureId || req.body?.targetParcelId || ''
      }
    )
  );

  app.post(
    '/api/transport/:id/execute',
    requireAuth,
    handleChatRoute(
      (req) =>
        executeTransportRequest(chatDb, {
          transportId: req.params.id,
          replayNonce: req.body?.replayNonce || '',
          featurePersistencePolicy: req.body?.featurePersistencePolicy || '',
          user: req.user
        }),
      { abuseScope: 'transport_execute', resourceKey: (req) => req.params.id }
    )
  );

  app.get(
    '/api/transport',
    handleChatRoute((req) =>
      listTransportRequests(chatDb, {
        parcelId: String(req.query?.parcelId || ''),
        sculptureId: String(req.query?.sculptureId || ''),
        status: String(req.query?.status || ''),
        limit: Number(req.query?.limit || 50)
      })
    )
  );

  // ─── PR3: Physical Object Consensus Keys (D1 Multi-Camera Sessions) ───
  app.get(
    '/api/lands/:parcelId/consensus-keys',
    handleChatRoute((req) =>
      listPhysicalKeyObjects(chatDb, {
        parcelId: req.params.parcelId,
        includeDisabled: req.query?.includeDisabled === '1'
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/consensus-keys',
    requireAuth,
    handleChatRoute(
      (req) =>
        registerPhysicalKeyObject(chatDb, {
          parcelId: req.params.parcelId,
          input: req.body || {},
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          proposerSignature: req.body?.signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'proposal_create', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/consensus-keys/:id/attest',
    requireAuth,
    handleChatRoute(
      (req) =>
        submitConsensusAttestation(chatDb, {
          keyObjectId: req.params.id,
          sessionId: req.body?.sessionId || '',
          user: req.user,
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          visualDHash: req.body?.visualDHash,
          orbDescriptorHash: req.body?.orbDescriptorHash || '',
          cameraFingerprint: req.body?.cameraFingerprint || '',
          viewAngleDeg: req.body?.viewAngleDeg,
          cameraFrames: req.body?.cameraFrames,
          gyroSamples: req.body?.gyroSamples,
          polScore: req.body?.polScore,
          attestationNonce: req.body?.attestationNonce || ''
        }),
      { abuseScope: 'consensus_attest', resourceKey: (req) => req.params.id }
    )
  );

  app.get(
    '/api/consensus-keys/status',
    handleChatRoute((req) =>
      getConsensusStatus(chatDb, {
        keyObjectId: String(req.query?.keyObjectId || ''),
        sessionId: String(req.query?.sessionId || ''),
        parcelId: String(req.query?.parcelId || '')
      })
    )
  );

  // ─── PR3/PR4: Declarative Activity Builder & Seed Gallery Templates ───
  app.get('/api/activities/analytics', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const pairingCode = String(req.headers['x-graffiland-pairing-code'] || '').trim();
      const isAuthenticated = await resolveAnalyticsAuthTier(chatDb, {
        callerUser: caller,
        pairingCode
      });
      const out = await queryActivityAnalytics(
        chatDb,
        {
          parcelId: String(req.query?.parcelId || ''),
          category: String(req.query?.category || ''),
          limit: req.query?.limit !== undefined ? Number(req.query.limit) : undefined
        },
        { isAuthenticated }
      );
      if (!isAuthenticated) {
        res.setHeader('Cache-Control', 'public, max-age=60');
      }
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Activity analytics query failed' });
    }
  });

  app.get('/api/activities/templates', (req, res) => {
    const out = listActivityTemplates({
      category: String(req.query?.category || ''),
      difficulty: String(req.query?.difficulty || '')
    });
    res.json(out);
  });

  app.post('/api/activities/validate', (req, res) => {
    const out = validateActivityDefinition(req.body?.definition || req.body || {});
    res.status(out.valid ? 200 : 400).json(out);
  });

  app.get(
    '/api/activities',
    handleChatRoute((req) =>
      listActivities(chatDb, {
        parcelId: String(req.query?.parcelId || ''),
        category: String(req.query?.category || ''),
        status: String(req.query?.status || 'active'),
        limit: Number(req.query?.limit || 50)
      })
    )
  );

  app.get(
    '/api/activities/:id',
    handleChatRoute((req) => getActivityById(chatDb, { activityId: req.params.id }))
  );

  app.post(
    '/api/lands/:parcelId/activities',
    requireAuth,
    handleChatRoute(
      (req) =>
        createActivityOrPropose(chatDb, {
          parcelId: req.params.parcelId,
          definition: req.body?.definition || req.body || {},
          materializePrimitives: req.body?.materializePrimitives !== false,
          proposeOnly: Boolean(req.body?.proposeOnly),
          user: req.user,
          signerAddress: req.body?.signerAddress || '',
          proposerSignature: req.body?.signature || '',
          lat: req.body?.lat,
          lng: req.body?.lng,
          accuracy: req.body?.accuracy,
          polProof: req.body?.polProof || null,
          notifyMobileFn: notifyPairedMobile
        }),
      { abuseScope: 'activity_create', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/activities/:id/play',
    handleChatRoute((req) => {
      const caller = getAuthUserFromRequest(req);
      const body = req.body || {};
      const actorKey = buildViewerDedupKey({
        userId: caller?.id || '',
        sessionId: String(body.sessionId || ''),
        ip: String(req.headers['x-forwarded-for'] || req.ip || ''),
        userAgent: String(req.headers['user-agent'] || '')
      });
      return recordActivityProgress(chatDb, {
        activityId: req.params.id,
        completed: Boolean(body.completed),
        durationSec: body.durationSec,
        dropOffStep: body.dropOffStep ?? null,
        actorKey
      });
    })
  );

  app.delete(
    '/api/activities/:id',
    requireAuth,
    handleChatRoute((req) =>
      deleteActivity(chatDb, {
        activityId: req.params.id,
        user: req.user
      })
    )
  );

  app.get(
    '/api/lands/:parcelId/contributors',
    requireAuth,
    handleChatRoute((req) =>
      listLandContributorsAndEligible(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/contributors',
    requireAuth,
    handleChatRoute(
      (req) =>
        addLandContributor(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user,
          body: req.body
        }),
      {
        abuseScope: 'social_write',
        resourceKey: (req) => req.params.parcelId,
        duplicatePayload: (req) => [
          req.params.parcelId,
          'add_contributor',
          String(
            req.body?.contributorUserId ||
              req.body?.userId ||
              req.body?.contributorSub ||
              req.body?.username ||
              req.body?.identifier ||
              req.body?.email ||
              req.body?.walletAddress ||
              ''
          )
        ]
      }
    )
  );

  app.delete(
    '/api/lands/:parcelId/contributors/:contributorSub',
    requireAuth,
    handleChatRoute(
      (req) =>
        removeLandContributor(chatDb, {
          parcelId: req.params.parcelId,
          contributorSub: req.params.contributorSub,
          user: req.user
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.get(
    '/api/lands/:parcelId/chat-whitelist',
    requireAuth,
    handleChatRoute((req) =>
      listLandChatWhitelist(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/chat-whitelist',
    requireAuth,
    handleChatRoute(
      (req) =>
        addLandChatWhitelistMember(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user,
          body: req.body
        }),
      {
        abuseScope: 'social_write',
        resourceKey: (req) => req.params.parcelId,
        duplicatePayload: (req) => [
          req.params.parcelId,
          'add_whitelist',
          String(req.body?.userSub || req.body?.identifier || req.body?.walletAddress || '')
        ]
      }
    )
  );

  app.delete(
    '/api/lands/:parcelId/chat-whitelist/:userSub',
    requireAuth,
    handleChatRoute(
      (req) =>
        removeLandChatWhitelistMember(chatDb, {
          parcelId: req.params.parcelId,
          userSub: req.params.userSub,
          user: req.user
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/lands/:parcelId/erase',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerEraseLand(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user,
          body: req.body
        }),
      { abuseScope: 'social_write', resourceKey: (req) => req.params.parcelId }
    )
  );

  app.post(
    '/api/lands/:parcelId/update',
    requireAuth,
    handleChatRoute(
      (req) =>
        directOwnerUpdateParcel(chatDb, {
          parcelId: req.params.parcelId,
          user: req.user,
          body: req.body
        }),
      {
        abuseScope: 'land_settings',
        resourceKey: (req) => req.params.parcelId,
        duplicatePayload: (req) => [
          req.params.parcelId,
          String(req.body?.customName ?? req.body?.name ?? req.body?.title ?? ''),
          String(req.body?.description ?? req.body?.curationNote ?? '')
        ]
      }
    )
  );

  app.post(
    '/api/lands/:parcelId/sculptures',
    requireAuth,
    handleChatRoute(
      async (req) => {
        await checkRateLimit(chatDb, {
          scope: 'land_create',
          key: req.user.id,
          windowSec: 60,
          maxRequests: effectivePublishRateLimit
        });
        const publishGuardResult = await guardWrite('publish', req, {
          resourceKey: req.params.parcelId,
          duplicatePayload: [
            String(req.body?.title || ''),
            String(req.body?.description || ''),
            req.params.parcelId,
            buildPublishArtFingerprint({
              voxels: req.body?.voxels,
              catalogItemId: req.body?.catalogItemId,
              modelUrl: req.body?.modelUrl || req.body?.customModel?.modelUrl
            })
          ]
        });
        const quotaRes = await checkAndConsumeRelayerQuota(chatDb, {
          userId: req.user.id,
          isAdmin: Boolean(req.user.is_admin),
          dailyQuota: effectiveRelayerDailyQuota
        });
        let createSucceeded = false;
        try {
          const out = await directOwnerCreateSculptureOnLand(chatDb, {
            parcelId: req.params.parcelId,
            user: req.user,
            body: req.body,
            pinSculptureFn: makePinHook(),
            mintSculptureFn: makeMintHook(),
            notifyMobileFn: notifyPairedMobile
          });
          if (out?.requiresOwnerApproval && quotaRes?.consumed) {
            await refundRelayerQuota(chatDb, { userId: req.user.id });
          }
          createSucceeded = true;
          return out;
        } catch (err) {
          if (quotaRes?.consumed) {
            await refundRelayerQuota(chatDb, { userId: req.user.id });
          }
          throw err;
        } finally {
          if (!createSucceeded && publishGuardResult) {
            await releaseAbuseGuardOnFailure(chatDb, publishGuardResult);
          }
        }
      },
      { abuseScope: null }
    )
  );

  app.post(
    '/api/lands/:parcelId/landmark-pack',
    requireAuth,
    handleChatRoute(async (req) => {
      const out = await saveParcelLandmarkAnchor(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        body: req.body,
        userAgent: req.headers['user-agent'] || '',
        pinJsonFn: (obj, name) => pinJsonDocumentToIpfs(obj, name)
      });
      if (out?.ok) {
        await syncSpatialCalibrationFromAnchorSave(chatDb, {
          parcelId: out.parcelId || req.params.parcelId,
          geohash: req.body?.geohash || '',
          user: req.user,
          keyframes: Array.isArray(req.body?.keyframes) ? req.body.keyframes : []
        }).catch(() => {});
      }
      return out;
    })
  );

  app.post(
    '/api/lands/:parcelId/calibration/contribute',
    handleChatRoute(async (req) => {
      const user = getAuthUserFromRequest(req);
      const rawPid = String(req.params.parcelId || '').trim();
      const lowerPid = rawPid.toLowerCase();
      const isPreMintTarget = !rawPid || lowerPid === 'nearby' || lowerPid.startsWith('geo:');
      const parcelId = lowerPid === 'nearby' ? '' : rawPid;
      let guestKey = '';
      if (!user) {
        if (!isPreMintTarget) {
          const err = new Error('Google sign-in required.');
          err.statusCode = 401;
          throw err;
        }
        const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'anon')
          .split(',')[0]
          .trim();
        const guestSid = String(req.body?.guestSessionId || '').trim().slice(0, 48);
        guestKey = `${clientIp}:${guestSid || 'mobile'}`;
        await checkRateLimit(chatDb, {
          scope: 'guest_cal_contribute',
          key: guestKey,
          windowSec: 3600,
          maxRequests: 6
        });
      }
      return contributeCollaborativeCalibration(chatDb, {
        parcelId,
        user,
        body: user ? req.body : { ...(req.body || {}), diagnosticSample: null },
        userAgent: req.headers['user-agent'] || '',
        allowGuestPreMint: !user && isPreMintTarget,
        guestKey,
        pinJsonFn: user ? (obj, name) => pinJsonDocumentToIpfs(obj, name) : null
      });
    })
  );

  app.post(
    '/api/lands/:parcelId/calibration/drift',
    handleChatRoute(async (req) => {
      const user = getAuthUserFromRequest(req);
      const rawPid = String(req.params.parcelId || '').trim();
      const lowerPid = rawPid.toLowerCase();
      const isPreMintTarget = !rawPid || lowerPid === 'nearby' || lowerPid.startsWith('geo:');
      const parcelId = lowerPid === 'nearby' ? '' : rawPid;
      let guestKey = '';
      if (!user) {
        if (!isPreMintTarget) {
          const err = new Error('Google sign-in required.');
          err.statusCode = 401;
          throw err;
        }
        const clientIp = String(req.headers['x-forwarded-for'] || req.ip || 'anon')
          .split(',')[0]
          .trim();
        const guestSid = String(req.body?.guestSessionId || '').trim().slice(0, 48);
        guestKey = `${clientIp}:${guestSid || 'mobile'}`;
        await checkRateLimit(chatDb, {
          scope: 'guest_cal_drift',
          key: guestKey,
          windowSec: 3600,
          maxRequests: 12
        });
      }
      return recordCalibrationDriftReport(chatDb, {
        parcelId,
        user,
        body: req.body,
        userAgent: req.headers['user-agent'] || '',
        allowGuestPreMint: !user && isPreMintTarget,
        guestKey
      });
    })
  );

  app.post(
    '/api/lands/:parcelId/landmark-pack/fetch',
    handleChatRoute((req) =>
      fetchParcelLandmarkAnchor(chatDb, {
        parcelId: req.params.parcelId,
        body: req.body,
        userAgent: req.headers['user-agent'] || ''
      })
    )
  );

  app.post(
    '/api/lands/:parcelId/security',
    requireAuth,
    handleChatRoute((req) =>
      updateLandSecurityPolicy(chatDb, {
        parcelId: req.params.parcelId,
        user: req.user,
        body: req.body
      })
    )
  );

  app.get(
    '/api/passkeys/status',
    requireAuth,
    handleChatRoute(async (req) => ({
      passkeys: await listUserPasskeys(chatDb, req.user.id)
    }))
  );

  app.post(
    '/api/passkeys/register/options',
    requireAuth,
    handleChatRoute((req) =>
      issuePasskeyRegistrationOptions(req.user, { db: chatDb, rpId: getRequestRpId(req) })
    )
  );

  app.post(
    '/api/passkeys/register/verify',
    requireAuth,
    handleChatRoute((req) =>
      verifyAndStorePasskeyRegistration(chatDb, {
        user: req.user,
        body: req.body,
        rpId: getRequestRpId(req),
        allowedOrigins: getTrustedWebAuthnOrigins(req)
      })
    )
  );

  app.delete(
    '/api/passkeys/:id',
    requireAuth,
    handleChatRoute((req) =>
      deleteUserPasskey(chatDb, { userId: req.user.id, passkeyId: req.params.id, user: req.user })
    )
  );

  app.get(
    '/api/signatures/pending',
    requireAuth,
    handleChatRoute((req) =>
      listPendingSignaturesForUser(chatDb, {
        user: req.user,
        includeHistory: String(req.query?.includeHistory || '') === '1'
      })
    )
  );

  app.get(
    '/api/signatures/history',
    requireAuth,
    handleChatRoute((req) =>
      listSignatureHistoryForUser(chatDb, {
        user: req.user,
        limit: Number(req.query?.limit || 40)
      })
    )
  );

  app.post('/api/signatures/requests', requireAuth, async (req, res) => {
    try {
      await guardWrite('social_write', req);
      const ua = String(req.headers['user-agent'] || '');
      const isMobile =
        Boolean(req.body?.deviceProfile?.isMobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
      const out = await createPublishSignatureRequestForMobile(chatDb, {
        user: req.user,
        body: req.body || {},
        pairingCode: getPairingCodeFromReq(req),
        isMobileRequest: isMobile,
        apiOrigin: `${req.protocol}://${req.get('host')}`
      });
      res.status(201).json(out);
    } catch (err) {
      await sendWriteError(req, res, err, 'Failed to create signature request', 'social_write');
    }
  });

  app.get('/api/signatures/requests/:id/preview-model', requireAuth, async (req, res) => {
    try {
      const out = await getSignatureRequestPreviewModel(chatDb, {
        requestId: req.params.id,
        user: req.user
      });
      res.setHeader('Content-Type', out.mimeType || 'model/gltf-binary');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(Buffer.from(out.bytes));
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Preview model unavailable' });
    }
  });

  app.get('/api/signatures/requests/:id', async (req, res) => {
    try {
      const caller = getAuthUserFromRequest(req);
      const out = await getSignatureRequest(chatDb, {
        requestId: req.params.id,
        user: caller,
        pairingCode: getPairingCodeFromReq(req)
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Signature status error' });
    }
  });

  app.post(
    '/api/signatures/requests/:id/mobile-sign',
    requireAuth,
    handleChatRoute((req) =>
      signRequestByMobile(chatDb, {
        requestId: req.params.id,
        user: req.user,
        signature: req.body?.signature || '',
        autoFitScale: Boolean(req.body?.autoFitScale),
        overrideScale: req.body?.overrideScale ?? null,
        targetParcelId: String(req.body?.targetParcelId || '').trim(),
        decryptEmbeddedPrivateKey: async (u) => decryptPrivateKey(u.encrypted_wallet_json),
        pinSculptureFn: makePinHook(),
        mintSculptureFn: makeMintHook(),
        emitMetadataUpdateFn: emitMetadataUpdateOnChain
      })
    )
  );

  app.post('/api/signatures/requests/:id/agent-sign', async (req, res) => {
    try {
      const out = await signRequestByAgent(chatDb, {
        requestId: req.params.id,
        pairingCode: getPairingCodeFromReq(req),
        signature: req.body?.signature || '',
        txHash: req.body?.txHash || '',
        agentName: req.body?.agentName || '',
        pinSculptureFn: makePinHook(),
        mintSculptureFn: makeMintHook(),
        emitMetadataUpdateFn: emitMetadataUpdateOnChain
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Agent signature failed' });
    }
  });

  app.post(
    '/api/signatures/requests/:id/reject',
    requireAuth,
    handleChatRoute((req) => rejectSignatureRequest(chatDb, { requestId: req.params.id, user: req.user }))
  );

  app.get('/api/parcels', async (_req, res) => {
    res.json({ parcels: await listLandsWithCurations(chatDb) });
  });

  // Publish & Mint Sculpture (Mobile-created + PoL + IPFS + Robinhood Chain)
  app.post('/api/sculptures/publish', requireAuth, async (req, res) => {
    let publishGuardResult = null;
    let idempHandle = null;
    let publishSucceeded = false;
    try {
      const idempotencyKey = extractPublishIdempotencyKey(req, req.body);
      if (idempotencyKey) {
        const idemp = await beginPublishIdempotency(chatDb, {
          userSub: req.user.id,
          idempotencyKey
        });
        if (idemp.replay) {
          res.setHeader(IDEMPOTENCY_REPLAY_HEADER, 'true');
          return res.status(idemp.status || 201).json(idemp.payload);
        }
        if (idemp.inProgress) {
          res.setHeader('Retry-After', String(idemp.retryAfterSec || 4));
          return res.status(409).json({
            error:
              'Your publish is already in progress — please wait a few seconds and retry if it does not finish.',
            code: 'PUBLISH_IN_PROGRESS',
            retryAfterSec: idemp.retryAfterSec || 4
          });
        }
        if (idemp.reserved) {
          idempHandle = idemp;
        }
      }

      const ua = String(req.headers['user-agent'] || '');
      const deviceProfile = req.body?.deviceProfile || {};
      const looksMobile =
        Boolean(deviceProfile.isMobile) ||
        /Android|iPhone|iPad|iPod|Mobile/i.test(ua);

      if (!looksMobile) {
        return res.status(403).json({
          error: 'Publishing sculptures requires a mobile device with camera, gyroscope, and GPS.'
        });
      }

      const validation = validatePublishPayload(req.body);
      if (!validation.ok) {
        if (validation.policyViolation) {
          await recordPolicyViolationStrike(chatDb, {
            user: req.user,
            req,
            scope: 'publish',
            reason: validation.policyReason || validation.errors[0] || 'Publish policy violation',
            secret: abuseSecret,
            strict: abuseStrictOverride
          });
        }
        return res.status(400).json({ error: validation.errors.join(' '), errors: validation.errors });
      }

      const anchorCheck = validateAnchorOffset(req.body?.anchorOffset || {});
      if (anchorCheck.error) {
        return res.status(400).json({ error: anchorCheck.error });
      }

      let resolvedCustomModel = null;
      if (validation.hasCustomModel) {
        const modelExtract = extractCustomModelInput(req.body || {});
        if (modelExtract.error) {
          return res.status(400).json({ error: modelExtract.error });
        }
        if (modelExtract.provided && modelExtract.customModel) {
          if (modelExtract.customModel.bytes?.length) {
            resolvedCustomModel = modelExtract.customModel;
          } else if (modelExtract.customModel.externalUrl) {
            const urlCheck = await validate3dModelUrl(modelExtract.customModel.externalUrl, {
              formatHint:
                modelExtract.customModel.format && modelExtract.customModel.format !== 'auto'
                  ? modelExtract.customModel.format
                  : '',
              db: chatDb,
              gatewayBase: CONFIG.ipfsGateway
            });
            if (!urlCheck.valid || !urlCheck.customModel) {
              return res
                .status(400)
                .json({ error: urlCheck.error || 'Could not load placed 3D catalog model.' });
            }
            resolvedCustomModel = {
              ...urlCheck.customModel,
              scale: modelExtract.customModel.scale,
              rotationY: modelExtract.customModel.rotationY,
              ...(modelExtract.customModel.catalogItemId || urlCheck.customModel.catalogItemId
                ? {
                    catalogItemId:
                      modelExtract.customModel.catalogItemId || urlCheck.customModel.catalogItemId
                  }
                : {})
            };
          }
        }
      }

      await checkRateLimit(chatDb, {
        scope: 'publish',
        key: req.user.id || req.ip || 'anon',
        windowSec: 60,
        maxRequests: effectivePublishRateLimit
      });
      publishGuardResult = await guardWrite('publish', req, {
        duplicatePayload: [
          validation.title,
          validation.description,
          String(req.body?.targetParcelId || ''),
          req.body?.preferNewLand ? 'new' : '',
          buildPublishArtFingerprint({
            voxels: validation.cleanVoxels,
            customModel: resolvedCustomModel,
            catalogItemId: req.body?.catalogItemId,
            modelUrl: req.body?.modelUrl
          })
        ]
      });

      const verticalBounds = computeVerticalBounds(validation.cleanVoxels);
      const locationBundle = await verifyAndEnrichLocation(
        {
          ...(req.body?.location || {}),
          userAgent: req.body?.location?.userAgent || req.headers['user-agent'] || '',
          sculptureVerticalMinM: verticalBounds.minY,
          sculptureVerticalMaxM: verticalBounds.maxY
        },
        req.body?.proofOfLocation,
        req.user.id
      );

      if (!locationBundle.verified) {
        return res.status(422).json({
          error: `Proof of Location check failed (score ${locationBundle.score}/100${locationBundle.evidenceIssues?.length ? `: ${locationBundle.evidenceIssues.join('; ')}` : ''}). Enable GPS, live camera, and move your phone gently while sculpting.`,
          proofOfLocation: locationBundle
        });
      }

      // Only compare against previous IRL mobile PoL publishes (exclude remote MCP / owner land placements).
      const previousPublish = db
        .prepare(
          `SELECT lat, lng, created_at
           FROM sculptures
           WHERE creator_sub = ?
             AND pol_json NOT LIKE '%"propertyAuthorized":true%'
           ORDER BY created_at DESC
           LIMIT 1`
        )
        .get(req.user.id);
      const travel = assessTravelFeasibility(
        previousPublish
          ? { lat: previousPublish.lat, lng: previousPublish.lng, at: previousPublish.created_at }
          : null,
        { lat: locationBundle.lat, lng: locationBundle.lng }
      );
      if (!travel.ok) {
        return res.status(422).json({
          error: `Location jump too fast since your last publish (${Math.round(travel.distanceM / 1000)} km). Publish again from your current location later.`,
          travel
        });
      }

      // Horizontally center newly drawn voxel clouds on their own local origin (0, 0)
      // and shift (lat, lng) by the centroid offset so the art ALWAYS fits dead-center inside its land.
      const centeredVoxelCloud = centerVoxelsHorizontally(validation.cleanVoxels);
      let publishedVoxels = centeredVoxelCloud.voxels;
      const shiftedGeo =
        centeredVoxelCloud.shiftX !== 0 || centeredVoxelCloud.shiftZ !== 0
          ? offsetLatLngByLocalXZ(
              locationBundle.lat,
              locationBundle.lng,
              centeredVoxelCloud.shiftX,
              centeredVoxelCloud.shiftZ
            )
          : { lat: locationBundle.lat, lng: locationBundle.lng };
      let publishedLat = Number.isFinite(shiftedGeo.lat) ? shiftedGeo.lat : locationBundle.lat;
      let publishedLng = Number.isFinite(shiftedGeo.lng) ? shiftedGeo.lng : locationBundle.lng;

      const provisionalFittedVol = buildObjectFittedLandVolume({
        parcelId: locationBundle.parcelId,
        geohash: locationBundle.geohash,
        lat: publishedLat,
        lng: publishedLng,
        voxels: publishedVoxels,
        modelBbox: resolvedCustomModel?.stats?.bbox || null,
        scale: resolvedCustomModel ? resolvedCustomModel.scale || 1 : 1,
        anchorOffset: anchorCheck.offset,
        paddingFraction: 0.1
      });

      const resolvedTarget = await resolveMobilePublishParcel(chatDb, {
        lat: publishedLat,
        lng: publishedLng,
        userLat: locationBundle.lat,
        userLng: locationBundle.lng,
        defaultParcelId: locationBundle.parcelId,
        defaultGeohash: locationBundle.geohash,
        requestedParcelId: req.body?.targetParcelId || '',
        preferNewLand: Boolean(req.body?.preferNewLand),
        fittedVolume: provisionalFittedVol
      });

      if (resolvedTarget.blockedOverlap) {
        const overlapCode =
          resolvedTarget.reason === 'new_land_overlaps_existing'
            ? 'new_land_overlaps_existing'
            : 'footprint_overlap';
        return res.status(409).json({
          error: `Cannot mint a new land overlapping "${resolvedTarget.conflictingLandName}". Move inside "${resolvedTarget.conflictingLandName}" to add art to it, or step outside its boundary.`,
          code: overlapCode,
          conflictingParcelId: resolvedTarget.conflictingParcelId,
          conflictingLandName: resolvedTarget.conflictingLandName,
          overlapClearanceMeters: resolvedTarget.overlapClearanceMeters ?? null
        });
      }

      const effectiveParcelId = resolvedTarget.parcelId || locationBundle.parcelId;
      const effectiveGeohash = resolvedTarget.geohash || locationBundle.geohash;
      const effectiveParcelBytes32 =
        effectiveParcelId === locationBundle.parcelId
          ? locationBundle.parcelBytes32
          : ethers.keccak256(ethers.toUtf8Bytes(effectiveParcelId));
      const effectiveParcelBounds = resolvedTarget.parcelBounds || locationBundle.parcelBounds;

      const targetLandSettings = await getLandSettingsInternal(chatDb, effectiveParcelId);
      if (targetLandSettings.frozen) {
        const frozenLabel = resolvedTarget.displayName || effectiveParcelId;
        return res.status(403).json({
          error: `Virtual Land "${frozenLabel}" is frozen by its owner — no new sculptures can be placed here.`
        });
      }

      let effectiveAnchorOffset = anchorCheck.offset;
      let autoFitApplied = null;
      if (resolvedTarget.matchedExisting) {
        const fitRes = await validateOrAutoFitMobilePublishOnLand(chatDb, {
          parcelId: effectiveParcelId,
          geohash: effectiveGeohash,
          bounds: effectiveParcelBounds,
          landName: resolvedTarget.displayName || '',
          title: validation.title,
          lat: publishedLat,
          lng: publishedLng,
          voxels: publishedVoxels,
          customModel: resolvedCustomModel,
          anchorOffset: effectiveAnchorOffset,
          autoFit: Boolean(req.body?.autoFit || req.body?.autoFitScale)
        });
        if (!fitRes.ok) {
          return res.status(fitRes.status || 409).json({
            error: fitRes.error,
            code: fitRes.code,
            parcelId: fitRes.parcelId || effectiveParcelId,
            landName: fitRes.landName || resolvedTarget.displayName || '',
            canAutoFit: fitRes.canAutoFit,
            autoFitPlacement: fitRes.autoFitPlacement,
            maxSafeScale: fitRes.maxSafeScale,
            suggestedScale: fitRes.suggestedScale,
            collidingItems: fitRes.collidingItems,
            collidingIds: fitRes.collidingIds,
            pieceDimensions: fitRes.pieceDimensions || null,
            parcelDimensions: fitRes.parcelDimensions
          });
        }
        if (fitRes.autoFitted) {
          publishedLat = fitRes.lat;
          publishedLng = fitRes.lng;
          publishedVoxels = fitRes.voxels;
          effectiveAnchorOffset = fitRes.anchorOffset;
          resolvedCustomModel = fitRes.customModel;
          autoFitApplied = fitRes.autoFitPlacement;
        }
      }

      if (!resolvedTarget.matchedExisting) {
        await guardWrite('land_create', req, { resourceKey: effectiveParcelId });
      }

      const quotaRes = await checkAndConsumeRelayerQuota(chatDb, {
        userId: req.user.id,
        isAdmin: Boolean(req.user.is_admin),
        dailyQuota: effectiveRelayerDailyQuota
      });

      const publishedLocationBundle = {
        ...locationBundle,
        lat: publishedLat,
        lng: publishedLng,
        parcelId: effectiveParcelId,
        geohash: effectiveGeohash,
        parcelBytes32: effectiveParcelBytes32,
        parcelBounds: effectiveParcelBounds
      };

      const sculptureId = crypto.randomUUID();
      const recipientAddress = resolveRecipientAddress(req.user);

      let ipfsResult;
      let mintResult;
      try {
        ipfsResult = await pinSculptureToIpfs({
          sculptureId,
          title: validation.title,
          description: validation.description,
          voxels: publishedVoxels,
          customModel: resolvedCustomModel,
          previewDataUrl: req.body?.previewDataUrl || '',
          locationBundle: publishedLocationBundle,
          creatorAddress: recipientAddress,
          royaltyBps: CONFIG.resaleFeeBps,
          royaltyReceiver: getChainStatus().royaltyReceiver
        });

        mintResult = await mintOnRobinhoodChain({
          recipientAddress,
          metadataUri: ipfsResult.metadataUri,
          parcelBytes32: effectiveParcelBytes32,
          proofHash: locationBundle.proofHash,
          lat: publishedLat,
          lng: publishedLng
        });
      } catch (err) {
        if (quotaRes?.consumed) {
          await refundRelayerQuota(chatDb, { userId: req.user.id });
        }
        await recordOpsEvent(chatDb, {
          category: /pinata|ipfs/i.test(err?.message || '') ? 'pinata' : 'relayer_mint',
          status: 'error',
          actorId: req.user.id,
          parcelId: effectiveParcelId,
          detail: err?.message || 'Publish pipeline failure'
        }).catch(() => {});
        throw err;
      }

      await recordOpsEvent(chatDb, {
        category: 'relayer_mint',
        status: 'ok',
        actorId: req.user.id,
        parcelId: effectiveParcelId,
        detail: `Minted ${sculptureId} (${mintResult.simulated ? 'sim' : 'live'})`
      }).catch(() => {});
      logStructured('info', 'sculpture_published', {
        sculptureId,
        parcelId: effectiveParcelId,
        addedToExistingLand: Boolean(resolvedTarget.matchedExisting),
        simulated: Boolean(mintResult.simulated)
      });

      const now = new Date().toISOString();

      db.prepare(`
        INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, altitude, accuracy, heading, parcel_id, geohash, place_name, country, timezone,
          voxels_json, voxel_count, pol_score, pol_json, proof_hash, preview_data_url,
          ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
          royalty_bps, royalty_receiver, hidden, hidden_reason, hidden_by,
          terms_accepted_version, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?)
      `).run(
        sculptureId,
        validation.title,
        validation.description,
        req.user.id,
        resolveAuthorHandleForStorage(req.user, 'Creator'),
        req.user.email,
        recipientAddress,
        publishedLat,
        publishedLng,
        locationBundle.altitude,
        locationBundle.accuracy,
        locationBundle.heading,
        effectiveParcelId,
        effectiveGeohash,
        locationBundle.geoInfo.placeName,
        locationBundle.geoInfo.country,
        locationBundle.timezone,
        JSON.stringify(publishedVoxels),
        publishedVoxels.length,
        locationBundle.score,
        JSON.stringify(locationBundle.proofBundle),
        locationBundle.proofHash,
        String(req.body?.previewDataUrl || '').slice(0, 450000),
        ipfsResult.metadataCid,
        ipfsResult.modelCid,
        ipfsResult.imageCid,
        ipfsResult.gatewayUrl,
        mintResult.chainId,
        mintResult.chainName,
        mintResult.contractAddress,
        mintResult.tokenId,
        mintResult.txHash,
        mintResult.simulated ? 1 : 0,
        mintResult.royaltyBps,
        mintResult.royaltyReceiver,
        POLICY.termsVersion,
        now
      );

      const existingParcel = db
        .prepare('SELECT * FROM land_parcels WHERE parcel_id = ?')
        .get(effectiveParcelId);
      const attachingToExistingLand = Boolean(existingParcel || resolvedTarget.matchedExisting);
      const fittedVol = attachingToExistingLand
        ? null
        : effectiveParcelId !== provisionalFittedVol.parcelId
        ? { ...provisionalFittedVol, parcelId: effectiveParcelId }
        : provisionalFittedVol;
      const parcelCenterLat =
        fittedVol?.centerLat ??
        resolvedTarget.volume?.centerLat ??
        effectiveParcelBounds?.center?.[0] ??
        publishedLat;
      const parcelCenterLng =
        fittedVol?.centerLng ??
        resolvedTarget.volume?.centerLng ??
        effectiveParcelBounds?.center?.[1] ??
        publishedLng;

      if (attachingToExistingLand) {
        db.prepare(`
          UPDATE land_parcels
          SET sculpture_count = sculpture_count + 1, updated_at = ?
          WHERE parcel_id = ?
        `).run(now, effectiveParcelId);
      } else {
        db.prepare(`
          INSERT INTO land_parcels (
            parcel_id, geohash, center_lat, center_lng,
            first_claimant_sub, first_claimant_address, latest_claimant_address,
            sculpture_count, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
        `).run(
          effectiveParcelId,
          effectiveGeohash,
          parcelCenterLat,
          parcelCenterLng,
          req.user.id,
          recipientAddress,
          recipientAddress,
          now
        );

        await seedLandSecurityPolicy(chatDb, {
          parcelId: effectiveParcelId,
          ownerSub: req.user.id,
          originSource: 'mobile_ar',
          lat: parcelCenterLat,
          lng: parcelCenterLng,
          geoInfo: locationBundle.geoInfo || null,
          skipRemoteLookup: true
        }).catch(() => null);
      }

      await recordLandView(chatDb, {
        parcelId: effectiveParcelId,
        viewType: 'in_person',
        viewerKey: buildViewerDedupKey({ userId: req.user.id }),
        verifiedInPerson: true,
        notifyOwner: false
      }).catch(() => null);
      await recordSnapshotArtCreated(chatDb, {
        userSub: req.user.id,
        parcelId: effectiveParcelId
      }).catch(() => null);

      if (fittedVol) {
        const volAnchorAltMsl =
          locationBundle?.elevation?.anchorAltitudeMslMeters !== null &&
          locationBundle?.elevation?.anchorAltitudeMslMeters !== undefined &&
          Number.isFinite(Number(locationBundle.elevation.anchorAltitudeMslMeters))
            ? Number(locationBundle.elevation.anchorAltitudeMslMeters)
            : null;
        const volAltAcc =
          locationBundle?.elevation?.altitudeAccuracyMeters !== null &&
          locationBundle?.elevation?.altitudeAccuracyMeters !== undefined &&
          Number.isFinite(Number(locationBundle.elevation.altitudeAccuracyMeters))
            ? Number(locationBundle.elevation.altitudeAccuracyMeters)
            : null;
        const volAltSource = String(locationBundle?.elevation?.altitudeMslSource || '');
        try {
          db.prepare(`
            INSERT OR IGNORE INTO land_volumes (
              parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
              z_scale, rotation_deg, base_altitude_m, anchor_altitude_msl_m, altitude_accuracy_m,
              altitude_source, footprint_area_sqm, volume_cubic_m, corners_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            fittedVol.parcelId,
            fittedVol.centerLat,
            fittedVol.centerLng,
            fittedVol.widthMeters,
            fittedVol.depthMeters,
            fittedVol.heightMeters,
            fittedVol.zScale,
            fittedVol.rotationDeg,
            fittedVol.baseAltitudeM,
            volAnchorAltMsl,
            volAltAcc,
            volAltSource,
            fittedVol.footprintAreaSqM,
            fittedVol.volumeCubicM,
            JSON.stringify(fittedVol.corners || []),
            now
          );
        } catch {
          db.prepare(`
            INSERT OR IGNORE INTO land_volumes (
              parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
              z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m,
              corners_json, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            fittedVol.parcelId,
            fittedVol.centerLat,
            fittedVol.centerLng,
            fittedVol.widthMeters,
            fittedVol.depthMeters,
            fittedVol.heightMeters,
            fittedVol.zScale,
            fittedVol.rotationDeg,
            fittedVol.baseAltitudeM,
            fittedVol.footprintAreaSqM,
            fittedVol.volumeCubicM,
            JSON.stringify(fittedVol.corners || []),
            now
          );
        }
      }

      if (resolvedCustomModel) {
        await upsertSculptureModelRow(chatDb, {
          sculptureId,
          parcelId: effectiveParcelId,
          customModel: resolvedCustomModel,
          ipfsResult,
          catalogItemId: String(req.body?.catalogItemId || resolvedCustomModel.catalogItemId || '')
        });
      }

      await upsertAnchorAndRevision(chatDb, {
        sculptureId,
        parcelId: effectiveParcelId,
        revNum: 1,
        anchorOffset: resolvedCustomModel
          ? { ...effectiveAnchorOffset, scale: resolvedCustomModel.scale || 1 }
          : effectiveAnchorOffset,
        erc4906TxHash: mintResult.txHash || '',
        meshStats: resolvedCustomModel
          ? {
              ...(resolvedCustomModel.stats || {}),
              transformScale: resolvedCustomModel.scale || 1
            }
          : null,
        editorUser: req.user,
        editorRole: 'owner',
        modelType: resolvedCustomModel ? 'custom-3d' : 'voxel',
        voxels: publishedVoxels,
        title: validation.title,
        description: validation.description,
        ipfsMetadataCid: ipfsResult.metadataCid,
        ipfsModelCid: ipfsResult.modelCid,
        ipfsImageCid: ipfsResult.imageCid,
        changeSummary: autoFitApplied ? 'Initial mobile publish (auto-fitted to open spot)' : 'Initial mobile publish'
      });

      const awakening = await awakenParcelByHumanVisit(chatDb, {
        parcelId: effectiveParcelId,
        sculptureId,
        artistUser: req.user,
        artistAddress: recipientAddress,
        voxelCount: publishedVoxels.length,
        isCustomModel: Boolean(resolvedCustomModel),
        questId: req.body?.questId || '',
        plinthSlotId: req.body?.plinthSlotId || '',
        platformAddress: getChainStatus().royaltyReceiver
      });

      if (req.body?.draftId) {
        await consumeDraftOnPublish(chatDb, { draftId: req.body.draftId, user: req.user });
      }
      await supersedeDuplicatePendingPublishes(chatDb, {
        ownerSub: req.user.id,
        ownerAddress: recipientAddress,
        parcelId: effectiveParcelId,
        title: validation.title,
        voxelCount: publishedVoxels.length,
        draftId: req.body?.draftId || '',
        proofHash: locationBundle.proofHash || '',
        lat: publishedLat,
        lng: publishedLng,
        nowIso: now
      }).catch(() => []);

      let landDeed = awakening?.landDeed || null;
      if (!landDeed) {
        try {
          const deedRes = await ensureLandDeedMinted(chatDb, {
            parcelId: effectiveParcelId,
            ownerSub: attachingToExistingLand ? '' : req.user.id,
            ownerAddress: attachingToExistingLand ? '' : recipientAddress,
            trigger: attachingToExistingLand ? 'awakened' : 'mobile_ar_mint',
            chainCfg: getChainStatus()
          });
          landDeed = deedRes?.deed || null;
        } catch {
          // non-fatal
        }
      }

      if (!attachingToExistingLand && req.user?.id) {
        await notifyLandMinted(chatDb, {
          userSub: req.user.id,
          parcelId: effectiveParcelId,
          landTitle:
            resolvedTarget.displayName ||
            validation.title ||
            locationBundle.geoInfo?.placeName ||
            'Land',
          txHash: landDeed?.txHash || mintResult?.txHash || '',
          volume: fittedVol || resolvedTarget.volume || null,
          source: 'mobile_ar'
        }).catch(() => null);
      }

      const saved = db.prepare(`${SCULPTURE_SELECT_SQL} WHERE s.id = ?`).get(sculptureId);
      const parcelCountRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0')
        .get(effectiveParcelId);
      const parcelSculptureCount = Math.max(1, Number(parcelCountRow?.cnt || 1));
      const serializedSculpture = serializeSculptureRow(saved, { includeVoxels: true });
      const ownerRow = resolvedTarget.parcelRow || existingParcel || null;
      const isLandOwner = !attachingToExistingLand
        ? true
        : Boolean(
            ownerRow &&
              ((ownerRow.steward_sub && String(ownerRow.steward_sub) === String(req.user.id)) ||
                (ownerRow.first_claimant_sub &&
                  String(ownerRow.first_claimant_sub) === String(req.user.id)) ||
                (ownerRow.steward_address &&
                  String(ownerRow.steward_address).toLowerCase() === recipientAddress.toLowerCase()) ||
                (ownerRow.first_claimant_address &&
                  String(ownerRow.first_claimant_address).toLowerCase() === recipientAddress.toLowerCase()))
          );
      const responsePayload = {
        sculpture: serializedSculpture,
        mint: mintResult,
        ipfs: ipfsResult,
        awakening,
        landDeed,
        ownership: {
          sculptureNft: {
            standard: 'ERC-721',
            contractAddress: mintResult?.contractAddress || '',
            tokenId: mintResult?.tokenId ?? null,
            mintedTo: recipientAddress,
            custody: 'artist_100_percent',
            sellerNetPercent: 90,
            gasSponsoredByPlatform: true,
            parityWithApiPlacements: true
          },
          landDeed: {
            tokenId: landDeed?.tokenId || '',
            ownerAddress: landDeed?.ownerAddress || '',
            ownedByArtist: isLandOwner
          },
          firstSparkStake: awakening?.firstSparkRights || null
        },
        addedToExistingLand: attachingToExistingLand,
        mintedNewLand: !attachingToExistingLand,
        isLandOwner,
        parcelSculptureCount,
        landDisplayName: resolvedTarget.displayName || serializedSculpture.landDisplayName || '',
        ...(autoFitApplied ? { autoFitApplied } : {})
      };
      if (idempHandle) {
        await completePublishIdempotency(chatDb, idempHandle, {
          sculptureId,
          status: 201,
          payload: responsePayload
        });
      }
      publishSucceeded = true;
      res.status(201).json(responsePayload);
    } catch (err) {
      console.error('Publish failed:', err);
      res.status(err?.statusCode || 400);
      if (err?.retryAfterSec) res.setHeader('Retry-After', String(err.retryAfterSec));
      res.json({ error: err.message || 'Failed to publish sculpture', ...(err?.extra || {}) });
    } finally {
      if (!publishSucceeded) {
        if (publishGuardResult) {
          await releaseAbuseGuardOnFailure(chatDb, publishGuardResult);
        }
        if (idempHandle) {
          await abortPublishIdempotency(chatDb, idempHandle);
        }
      }
    }
  });

  // Client sensor & micro-funnel batched telemetry ingestion (accepts JSON + sendBeacon text/plain)
  app.post(
    '/api/telemetry/batch',
    express.text({ type: 'text/plain', limit: '96kb' }),
    async (req, res) => {
      try {
        const body =
          typeof req.body === 'string'
            ? req.body
              ? JSON.parse(req.body)
              : {}
            : req.body && typeof req.body === 'object'
              ? req.body
              : {};
        const clientIp =
          String(req.headers['x-forwarded-for'] || req.ip || 'anon')
            .split(',')[0]
            .trim() || 'anon';
        const out = await ingestTelemetryBatch(chatDb, body, {
          actorKey: `${clientIp}:${String(body?.session_id || '').slice(0, 32)}`
        });
        res.status(202).json({ ok: true, ...out });
      } catch (err) {
        const status = err?.statusCode || (err instanceof SyntaxError ? 400 : 500);
        res.status(status).json({ error: err?.message || 'Could not ingest telemetry batch' });
      }
    }
  );

  // Admin Moderation & Operational Metrics Endpoints
  app.get('/api/admin/metrics', requireAdmin, async (_req, res) => {
    try {
      const [report, clientTelemetry, calibrationOverview] = await Promise.all([
        getOperationalHealthReport(chatDb, {
          chain: getChainStatus(),
          ipfsProvider: CONFIG.pinataJwt ? 'pinata' : CONFIG.ipfsApiUrl ? 'kubo' : 'local-cid'
        }),
        getTelemetryFunnelSummary(chatDb, { days: 14 }).catch(() => null),
        getAdminCalibrationOverview(chatDb, { topLimit: 8 }).catch(() => null)
      ]);
      res.json({ ...report, clientTelemetry, calibrationOverview });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not compute metrics' });
    }
  });

  app.get('/api/admin/v2/calibration/locations', requireAdmin, async (req, res) => {
    try {
      const out = await listAdminCalibrationLocations(chatDb, {
        query: String(req.query?.q || ''),
        filter: String(req.query?.filter || 'all'),
        sort: String(req.query?.sort || 'recent'),
        limit: Number(req.query?.limit || 60),
        offset: Number(req.query?.offset || 0)
      });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not list calibration locations' });
    }
  });

  app.get('/api/admin/v2/calibration/locations/:locationKey', requireAdmin, async (req, res) => {
    try {
      const detail = await getAdminCalibrationLocationDetail(chatDb, req.params.locationKey);
      if (!detail) return res.status(404).json({ error: 'Calibration location not found' });
      res.json(detail);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not load calibration location detail' });
    }
  });

  app.post('/api/admin/v2/calibration/locations/:locationKey/reset', requireAdmin, async (req, res) => {
    try {
      const out = await resetAdminCalibrationLocation(chatDb, req.params.locationKey, {
        clearParcelAnchorPack: req.body?.clearParcelAnchorPack !== false
      });
      if (!out.reset) return res.status(404).json({ error: out.error || 'Not found' });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not reset calibration location baseline' });
    }
  });

  app.get('/api/admin/v2/calibration/samples/:sampleId/image', requireAdmin, async (req, res) => {
    try {
      const sample = await getAdminCalibrationSampleRecord(chatDb, req.params.sampleId);
      if (!sample || !sample.thumbnail_data_url) {
        return res.status(404).json({ error: 'Diagnostic sample image not found' });
      }
      const match = String(sample.thumbnail_data_url).match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!match) return res.status(404).json({ error: 'Invalid diagnostic sample image encoding' });
      const buf = Buffer.from(match[2], 'base64');
      res.setHeader('Content-Type', match[1]);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buf);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not load diagnostic sample image' });
    }
  });

  app.delete('/api/admin/v2/calibration/samples/:sampleId', requireAdmin, async (req, res) => {
    try {
      const out = await deleteAdminCalibrationSample(chatDb, req.params.sampleId);
      if (!out.deleted) return res.status(404).json({ error: out.error || 'Not found' });
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not delete diagnostic sample' });
    }
  });

  app.get('/api/admin/abuse', requireAdmin, async (_req, res) => {
    try {
      const report = await listAdminAbuseReport(chatDb);
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Could not load abuse report' });
    }
  });

  app.post('/api/admin/abuse/clear', requireAdmin, async (req, res) => {
    try {
      const out = await adminClearAbuseActor(chatDb, {
        actorKey: req.body?.actorKey,
        adminUser: req.user,
        note: req.body?.note || 'Cleared by administrator'
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not clear actor strikes' });
    }
  });

  app.post('/api/admin/abuse/mute', requireAdmin, async (req, res) => {
    try {
      const out = await adminMuteAbuseActor(chatDb, {
        actorKey: req.body?.actorKey,
        adminUser: req.user,
        durationHours: Number(req.body?.durationHours || 24),
        suppressTicker: req.body?.suppressTicker !== false,
        addStrikes: Number(req.body?.addStrikes || 5),
        note: req.body?.note || 'Placed in cooling box by administrator'
      });
      res.json(out);
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err.message || 'Could not mute actor' });
    }
  });
  app.get('/api/admin/sculptures', requireAdmin, (_req, res) => {
    const rows = db.prepare('SELECT * FROM sculptures ORDER BY created_at DESC').all();
    res.json({
      sculptures: rows.map((r) =>
        serializeSculptureRow(r, { includeAdminFields: true, includeVoxels: true })
      )
    });
  });

  app.post('/api/admin/sculptures/:id/visibility', requireAdmin, (req, res) => {
    const row = db.prepare('SELECT * FROM sculptures WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Sculpture not found' });

    const hidden = req.body?.hidden ? 1 : 0;
    const reason = String(req.body?.reason || '').trim().slice(0, 160);
    db.prepare('UPDATE sculptures SET hidden = ?, hidden_reason = ?, hidden_by = ? WHERE id = ?').run(
      hidden,
      hidden ? reason || 'Moderated by admin' : '',
      hidden ? req.user.email : '',
      req.params.id
    );

    const updated = db.prepare('SELECT * FROM sculptures WHERE id = ?').get(req.params.id);
    res.json({
      sculpture: serializeSculptureRow(updated, { includeAdminFields: true, includeVoxels: true })
    });
  });

  // Local IPFS CID gateway
  app.get('/ipfs/:cid', (req, res) => {
    const result = readLocalIpfsCid(req.params.cid);
    if (!result) return res.status(404).json({ error: 'CID not found locally' });
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(result.buffer);
  });

  // Serve production client build if present when running in production / --prod mode
  const distDir = path.join(ROOT_DIR, 'dist');
  const serveDist =
    process.env.NODE_ENV === 'production' || process.argv.includes('--prod');
  if (serveDist && fs.existsSync(distDir)) {
    app.get('/sw.js', (_req, res, next) => {
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return next();
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Service-Worker-Allowed', '/');
      res.sendFile(swPath);
    });
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // HTTP + WebSocket Pairing Server
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const pairRooms = new Map();

  function generatePairCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return pairRooms.has(code) ? generatePairCode() : code;
  }

  function safeSend(ws, payload) {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  }

  const PAIR_CODE_RE = /^[A-Z2-9]{6}$/;
  const DESKTOP_RECONNECT_GRACE_MS = 120_000;
  const IDLE_PAIR_ROOM_TTL_MS = 30 * 60 * 1000;

  function clearRoomCleanupTimer(room) {
    if (room?.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }
  }

  wss.on('connection', (ws) => {
    ws.meta = { role: null, code: null, mcpCode: null };

    ws.on('message', (rawMsg) => {
      let msg;
      try {
        msg = JSON.parse(rawMsg.toString('utf8'));
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        safeSend(ws, { type: 'pong', ts: Date.now() });
        return;
      }

      if (msg.type === 'subscribe_mcp') {
        const mCode = normalizePairingCode(msg.pairingCode || '');
        if (mCode) {
          if (ws.meta.mcpCode && mcpNotifySubscribers.has(ws.meta.mcpCode)) {
            mcpNotifySubscribers.get(ws.meta.mcpCode).delete(ws);
          }
          ws.meta.mcpCode = mCode;
          if (!mcpNotifySubscribers.has(mCode)) mcpNotifySubscribers.set(mCode, new Set());
          mcpNotifySubscribers.get(mCode).add(ws);
          safeSend(ws, { type: 'mcp_subscribed', pairingCode: mCode });
        }
        return;
      }

      if (msg.type === 'end_pair') {
        const targetCode = String(msg.code || ws.meta?.code || '').trim().toUpperCase();
        const existing = targetCode ? pairRooms.get(targetCode) : null;
        if (existing && (!existing.desktopWs || existing.desktopWs === ws)) {
          clearRoomCleanupTimer(existing);
          if (existing.mobileWs && existing.mobileWs.readyState === 1) {
            safeSend(existing.mobileWs, {
              type: 'pair_ended',
              reason: 'Desktop started a new pairing session.'
            });
          }
          pairRooms.delete(targetCode);
          if (ws.meta.code === targetCode) {
            ws.meta = { ...ws.meta, role: null, code: null };
          }
        }
        return;
      }

      if (msg.type === 'create_pair') {
        const preferred = String(msg.preferredCode || '').trim().toUpperCase();
        let code = '';
        let reclaimed = false;
        let room = null;

        if (PAIR_CODE_RE.test(preferred)) {
          const existing = pairRooms.get(preferred);
          if (!existing) {
            code = preferred;
          } else if (!existing.desktopWs || existing.desktopWs.readyState !== 1 || existing.desktopWs === ws) {
            code = preferred;
            room = existing;
            reclaimed = true;
          }
        }

        if (!code) {
          code = generatePairCode();
        }

        if (room) {
          clearRoomCleanupTimer(room);
          room.desktopWs = ws;
          room.desktopDisconnectedAt = 0;
          room.lastActiveAt = Date.now();
        } else {
          room = {
            code,
            desktopWs: ws,
            mobileWs: null,
            createdAt: Date.now(),
            lastActiveAt: Date.now(),
            desktopDisconnectedAt: 0,
            cleanupTimer: null
          };
          pairRooms.set(code, room);
        }

        ws.meta = { ...ws.meta, role: 'desktop', code };
        safeSend(ws, { type: 'pair_created', code, reclaimed });

        if (room.mobileWs && room.mobileWs.readyState === 1) {
          safeSend(ws, { type: 'pair_connected', code, role: 'desktop', reconnected: true });
          safeSend(room.mobileWs, { type: 'pair_connected', code, role: 'mobile', reconnected: true });
        }
        return;
      }

      if (msg.type === 'join_pair') {
        const code = String(msg.code || '').trim().toUpperCase();
        const room = pairRooms.get(code);
        if (!room) {
          safeSend(ws, { type: 'pair_error', error: 'Invalid or expired pairing code.' });
          return;
        }
        clearRoomCleanupTimer(room);
        room.mobileWs = ws;
        room.lastActiveAt = Date.now();
        ws.meta = { ...ws.meta, role: 'mobile', code };
        const desktopOpen = Boolean(room.desktopWs && room.desktopWs.readyState === 1);
        safeSend(ws, { type: 'pair_connected', code, role: 'mobile', desktopPending: !desktopOpen });
        if (desktopOpen) {
          safeSend(room.desktopWs, { type: 'pair_connected', code, role: 'desktop' });
        }
        return;
      }

      const code = ws.meta?.code;
      const room = code ? pairRooms.get(code) : null;
      if (!room) return;
      room.lastActiveAt = Date.now();

      if (ws.meta.role === 'mobile') {
        // Relay live gyro, brush cursor, voxel ops, and mode state to paired desktop
        safeSend(room.desktopWs, msg);
      } else if (ws.meta.role === 'desktop') {
        // Relay desktop remote brush/view commands back to mobile
        safeSend(room.mobileWs, msg);
      }
    });

    ws.on('close', () => {
      if (ws.meta.mcpCode && mcpNotifySubscribers.has(ws.meta.mcpCode)) {
        mcpNotifySubscribers.get(ws.meta.mcpCode).delete(ws);
      }
      const code = ws.meta?.code;
      if (!code || !pairRooms.has(code)) return;
      const room = pairRooms.get(code);
      if (ws.meta.role === 'desktop' && room.desktopWs === ws) {
        room.desktopWs = null;
        room.desktopDisconnectedAt = Date.now();
        clearRoomCleanupTimer(room);
        const hasMobile = Boolean(room.mobileWs && room.mobileWs.readyState === 1);
        if (hasMobile) {
          safeSend(room.mobileWs, { type: 'desktop_reconnecting', code });
        }
        const ttlMs = hasMobile ? DESKTOP_RECONNECT_GRACE_MS : IDLE_PAIR_ROOM_TTL_MS;
        const timer = setTimeout(() => {
          const cur = pairRooms.get(code);
          if (!cur || (cur.desktopWs && cur.desktopWs.readyState === 1)) return;
          if (cur.mobileWs && cur.mobileWs.readyState === 1) {
            safeSend(cur.mobileWs, { type: 'pair_ended', reason: 'Desktop pairing timed out.' });
          }
          pairRooms.delete(code);
        }, ttlMs);
        timer.unref?.();
        room.cleanupTimer = timer;
      } else if (ws.meta.role === 'mobile' && room.mobileWs === ws) {
        room.mobileWs = null;
        safeSend(room.desktopWs, { type: 'mobile_disconnected', code });
      }
    });
  });

  return { app, server, wss, pairRooms };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { server } = createAppServer();
  server.listen(CONFIG.port, '0.0.0.0', () => {
    console.log(`SPRAY.LAND API & WS server listening on http://0.0.0.0:${CONFIG.port}`);
  });
}
