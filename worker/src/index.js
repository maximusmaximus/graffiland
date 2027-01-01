import { ethers } from 'ethers';
import {
  buildMissingAssetResponse,
  buildSpaOgCacheKey,
  HTML_SHELL_CACHE_CONTROL,
  IMMUTABLE_ASSET_CACHE_CONTROL,
  isImmutableBundlePath,
  isStaticAssetPath,
  NO_STORE_MISS_HEADERS,
  SERVICE_WORKER_CACHE_CONTROL,
  shouldRejectStaticAssetResponse,
  tryServeArchivedBundle
} from './staticAssets.js';
import { CID } from 'multiformats/cid';
import * as raw from 'multiformats/codecs/raw';
import { sha256 } from 'multiformats/hashes/sha2';
import { POLICY, ROBINHOOD_NETWORKS, STEWARD_DEFAULTS, TRANSACTION_FEES } from '../../shared/constants.mjs';
import {
  getAllProfileFeatureMilestones,
  getCatalogMetadata,
  getWhatsNewChangelogEntries,
  WHATS_NEW_CATEGORIES
} from '../../shared/featureCatalog.mjs';
import { queryPublicActivityFeed } from '../../shared/activityFeed.mjs';
import {
  createLowNoiseJsonRpcProvider,
  extractTokenIdFromLogs,
  fetchReceiptFromBlockscoutExplorer,
  formatChainRpcError,
  sendMintTxResilient,
  waitForTxReceiptResilient
} from '../../shared/chainRpc.mjs';
import {
  formatAgentProfile,
  getAgentProfile,
  getDualLeaderboards,
  issueAgentAuthChallenge,
  registerOrLoginAgentWallet
} from '../../shared/agentAuthService.mjs';
import {
  awakenParcelByHumanVisit,
  checkLandTitleAvailability,
  claimDormantLand,
  createArtQuest,
  getLandTelemetry,
  listNearbyQuests,
  scoutLands,
  updateLandVolume
} from '../../shared/agentQuestService.mjs';
import {
  checkInToLandInPerson,
  getArchivedLandDetail,
  listArchivedLands,
  reapAndArchiveExpiredLands,
  reapAndArchiveExpiredLandsIfDue
} from '../../shared/landArchiveService.mjs';
import {
  DEFAULT_LANDS_ARCHIVE_REPO,
  loadSinglePublicLandExport,
  renderLandExportMarkdown
} from '../../shared/landArchiveExport.mjs';
import {
  buildPublicStatusSnapshot,
  recordScheduledStatusProbe,
  renderStatusAtomFeed,
  renderStatusBadgeSvg,
  renderStatusMarkdown
} from '../../shared/statusService.mjs';
import {
  buildStatusOgMetadata,
  buildStatusSharePageHtml,
  computeStatusOgContentSig,
  normalizeStatusSection,
  renderStatusOgPng
} from '../../shared/statusOgRenderer.mjs';
import {
  clearUserNotifications,
  deleteNotification,
  getUserMintCapacityStatus,
  listUserNotifications,
  markNotificationsRead,
  notifyLandMinted,
  recordNotificationResponse,
  updateNotificationPreferences
} from '../../shared/notificationService.mjs';
import {
  getOrCreateVapidKeys,
  listUserPushSubscriptions,
  removePushSubscription,
  upsertPushSubscription
} from '../../shared/webPushService.mjs';
import {
  buildLandOgMetadata,
  buildLandSharePageHtml,
  buildRangeAwareResponsePayload,
  buildRegionOgMetadata,
  buildRegionSharePageHtml,
  buildSculptureOgMetadata,
  buildSculptureSharePageHtml,
  canServeStaleRealLandPreview,
  computeLandOgContentSig,
  computeSculptureOgContentSig,
  decodeOgImageDataUrl,
  extractOgPurgeTargets,
  injectOgMetaIntoSpaHtml,
  isReadOnlyMcpToolName,
  normalizeLandOgImageMode,
  renderBrandLogoOgPng,
  renderLandOgPng,
  renderRegionOgPng,
  renderSculptureOgPng
} from '../../shared/landOgImage.mjs';
import {
  buildRegionQueryString,
  loadRegionLandsAndSculpturesFromDb,
  parseRegionFromSearchParams
} from '../../shared/regionShare.mjs';
import { validateProfileImage } from '../../shared/profileRules.mjs';
import {
  createWorkerStagedBlobStore,
  decodeImageDataUrl,
  deleteCalibrationSampleImageFromMedia,
  getCalibrationSampleImageFromMedia,
  getCatalogEmojiGlbFromMedia,
  getIpfsObjectFromMedia,
  getModelBinaryFromMedia,
  offloadDataUrlToR2,
  offloadLegacyD1MediaBatch,
  pruneExpiredStagedBlobs,
  putCalibrationSampleImageToMedia,
  putCatalogEmojiGlbToMedia,
  putIpfsObjectToMedia,
  putModelBinaryToMedia,
  serveR2MediaResponse,
  storeLinkMediaPreviewToR2
} from './mediaStore.js';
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
} from '../../shared/calibrationIntelligenceService.mjs';
import {
  buildObjectFittedLandVolume,
  centerVoxelsHorizontally,
  offsetLatLngByLocalXZ,
  resolveMobilePublishParcel
} from '../../shared/landVolume.mjs';
import { resolveAuthorHandleForStorage } from '../../shared/userDisplay.mjs';
import {
  getTelemetryFunnelSummary,
  ingestTelemetryBatch,
  rollupAndPruneTelemetry
} from '../../shared/telemetryService.mjs';
import {
  resolveGooglePlaceDetails,
  reverseGeocodeLocation,
  searchLocations
} from '../../shared/geocodeService.mjs';
import {
  buildMinimalOwnerProfilePayload,
  checkUsernameAvailability,
  getPublicProfile,
  recordUserTriedFeatures,
  searchPublicAccounts,
  updateUserProfile
} from '../../shared/profileService.mjs';
import {
  deleteUserShareHistory,
  listUserShareHistory,
  upsertUserShareHistory
} from '../../shared/shareHistoryService.mjs';
import {
  listPublicStarredLandsByHandle,
  listUserStarredLands,
  replaceUserStarredLands,
  starUserLand,
  unstarUserLand,
  updateUserStarredLand
} from '../../shared/starredLandsService.mjs';
import {
  createMarketplaceListing,
  executeMarketplacePurchase,
  getEconomySplitsSummary,
  listMarketplaceItems
} from '../../shared/marketplaceService.mjs';
import {
  buildAgentSpec,
  buildLlmsTxt,
  buildWellKnownAgentCard,
  createAgentSession,
  getAgentSession,
  submitAgentSculpture
} from '../../shared/agentService.mjs';
import {
  buildA2AAgentCard,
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
  buildPoppyManifest,
  buildSearchResultsMarkdown,
  buildSitemapXml,
  DEFAULT_CONTENT_SIGNAL,
  listSearchableAgentDocs,
  estimateMarkdownTokens,
  inspectWebBotAuthHeaders,
  verifyWebBotAuthRequest,
  wantsMarkdownResponse,
  WEB_BOT_AUTH_ACCEPT_SIGNATURE,
  webBotAuthRateLimit
} from '../../shared/agentDiscovery.mjs';
import { buildSculptureGlb } from '../../shared/glb.mjs';
import {
  buildContractMetadata,
  buildIpfsMetadata,
  buildSculptureSelectSql,
  buildSpatialBoundingWhere,
  computeVerticalBounds,
  formatMarketplaceTokenMetadata,
  parseSculpturePaginationParams,
  parseSpatialBboxParam,
  serializeSculptureRow
} from '../../shared/sculpture.mjs';
import {
  listSculptureTransfers,
  syncSculptureOwnership,
  transferSculptureNft
} from '../../shared/transferService.mjs';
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
} from '../../shared/landDeedService.mjs';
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
} from '../../shared/cameraSnapshotService.mjs';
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
} from '../../shared/chatService.mjs';
import {
  getOwnerPinSeal,
  getPinnedBatchMeta,
  issueParcelPresenceChallenge,
  saveEncryptedPinBatch,
  unlockPinnedBatchForParcelVisitor
} from '../../shared/pinService.mjs';
import {
  consumeDraftOnPublish,
  deleteUserDraft,
  getUserDraft,
  listUserDrafts,
  saveUserDraft
} from '../../shared/draftService.mjs';
import {
  DEFAULT_MCP_PAIRING_TTL_HOURS,
  MCP_TOOLS,
  addLandChatWhitelistMember,
  addLandContributor,
  compactSignatureRequestsMaintenance,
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
  getSignatureRequest,
  getSignatureRequestPreviewModel,
  handleMcpJsonRpc,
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
} from '../../shared/mcpService.mjs';
import { buildViewerDedupKey, recordLandView } from '../../shared/landViewService.mjs';
import {
  dismissLandDaoEligibilityPrompt,
  getLandDaoEligibilityPreview,
  listDaoEligibleLandsForUser,
  syncUserDaoEligibilityNotifications
} from '../../shared/daoService.mjs';
import {
  issueDaoActivationChallenge,
  resolveTurnstileConfig,
  verifyDaoActivationCaptcha
} from '../../shared/daoCaptcha.mjs';
import { resolveActorLandRole } from '../../shared/frameworkPermissions.mjs';
import {
  b64ToModelBytes,
  CUSTOM_MODEL_MAX_BYTES,
  extractCustomModelInput,
  fetchModelBytesFromGateways,
  FORMAT_MIME_TYPES,
  modelBytesToB64,
  validate3dModelUrl,
  validateAnchorOffset
} from '../../shared/model3d.mjs';
import {
  buildCatalogEmojiGlb,
  hydrateCatalogUsageCounts,
  listUserCreatedCatalogModels,
  loadUsageCountsMapForSearch,
  resolveCatalogItemReference,
  search3dAssetCatalog
} from '../../shared/catalogSearchService.mjs';
import {
  checkAndConsumeRelayerQuota,
  fetchParcelLandmarkAnchor,
  refundRelayerQuota,
  saveParcelLandmarkAnchor,
  seedLandSecurityPolicy,
  updateLandSecurityPolicy
} from '../../shared/landmarkService.mjs';
import {
  deleteUserPasskey,
  issuePasskeyAssertionOptions,
  issuePasskeyRegistrationOptions,
  listUserPasskeys,
  verifyAndConsumePasskeyAssertionChallenge,
  verifyAndStorePasskeyRegistration
} from '../../shared/passkeyService.mjs';
import {
  checkRateLimit,
  getOperationalHealthReport,
  logStructured,
  recordOpsEvent
} from '../../shared/monitoringService.mjs';
import {
  computeEffectiveIsAdminFlag,
  createAdminStepUpSession,
  flushUserActionEventsToBasin,
  hasAdminPermission,
  hashClientIp,
  listAdminAuditLog,
  pruneOldUserActionEvents,
  recordAdminAuditEvent,
  recordUserActionEvent,
  resolveUserAdminRoles,
  revokeAdminStepUpSession,
  rowsToSafeCsv,
  scrubForbiddenAdminFields,
  verifyAdminAuditChain,
  verifyAdminStepUpToken,
  verifyCloudflareAccessJwt
} from '../../shared/adminSecurity.mjs';
import {
  adminAddLandContributor,
  adminCancelSignatureRequest,
  adminRemoveLandContributor,
  adminSetLandFreeze,
  getAdminOverviewStats,
  getAdminUser360,
  grantAdminRole,
  listAdminLandContributors,
  listAdminRolesAndAssignments,
  listAdminSignatureQueue,
  listSchemaTableInventory,
  listUserActionEvents,
  revokeAdminRole,
  searchAdminAgents,
  searchAdminLands,
  searchAdminUsers
} from '../../shared/adminService.mjs';
import {
  ADMIN_OPS_MCP_TOOLS,
  handleAdminOpsMcpJsonRpc
} from '../../shared/adminMcpService.mjs';
import {
  adminClearAbuseActor,
  adminMuteAbuseActor,
  buildPublishArtFingerprint,
  checkOrRecordMediaUploadDedupe,
  enforceAbuseGuard,
  listAdminAbuseReport,
  pruneExpiredAbuseRecords,
  recordPolicyViolationStrike,
  releaseAbuseGuardOnFailure
} from '../../shared/abuseGuard.mjs';
import {
  abortPublishIdempotency,
  beginPublishIdempotency,
  completePublishIdempotency,
  extractPublishIdempotencyKey,
  IDEMPOTENCY_REPLAY_HEADER,
  pruneExpiredPublishIdempotencyKeys
} from '../../shared/publishIdempotency.mjs';
import {
  buildPropertyOwnerPrompt,
  normalizePairingCode
} from '../../shared/landSignatureMessage.mjs';
import { verifyPayoutLinkSignature } from '../../shared/payoutLinkMessage.mjs';
import { validatePublishPayload } from '../../server/services/moderation.mjs';
import {
  assessTravelFeasibility,
  haversineMeters,
  verifyAndEnrichLocation
} from '../../server/services/pol.mjs';
import {
  decryptWalletPrivateKey,
  encryptWalletPrivateKey,
  signJwt,
  verifyJwt
} from './crypto.js';

export function isTransientD1OverloadError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  // Never waste backoff retries on deterministic SQLite query/schema/constraint errors
  if (
    msg.includes('sqlite_error') ||
    msg.includes('sqlite_constraint') ||
    msg.includes('no such column') ||
    msg.includes('no such table') ||
    msg.includes('syntax error') ||
    msg.includes('too many terms in compound select') ||
    msg.includes('has no column named') ||
    msg.includes('datatype mismatch')
  ) {
    return false;
  }
  return (
    msg.includes('d1 db is overloaded') ||
    msg.includes('too many resources consumed') ||
    msg.includes('d1_reset_do') ||
    msg.includes('d1_error') ||
    msg.includes('sqlite_busy') ||
    msg.includes('sqlite_locked') ||
    msg.includes('database is locked') ||
    msg.includes('network connection lost') ||
    msg.includes('query timeout') ||
    msg.includes('timed out') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('reset because its code was updated')
  );
}

function createFriendlyD1BusyError(cause) {
  const err = new Error('Briefly busy — syncing updates automatically.');
  err.statusCode = 503;
  err.extra = { code: 'DB_BUSY', retryable: true };
  err.cause = cause;
  return err;
}

async function runD1WithBackoff(fn, { maxRetries = 2, baseDelayMs = 180 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransientD1OverloadError(err)) throw err;
      if (attempt >= maxRetries) {
        throw createFriendlyD1BusyError(err);
      }
      const jitter = Math.floor(Math.random() * 120);
      const delay = baseDelayMs * Math.pow(2.2, attempt) + jitter;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

function createResilientD1Adapter(
  db,
  pushCtx = null,
  { readRetries = 3, readBaseDelayMs = 160, writeRetries = 3, writeBaseDelayMs = 180 } = {}
) {
  return {
    _rawDb: db,
    _pushCtx: pushCtx,
    get: (sql, params = []) =>
      runD1WithBackoff(() => db.prepare(sql).bind(...params).first(), {
        maxRetries: readRetries,
        baseDelayMs: readBaseDelayMs
      }),
    all: async (sql, params = []) => {
      const res = await runD1WithBackoff(() => db.prepare(sql).bind(...params).all(), {
        maxRetries: readRetries,
        baseDelayMs: readBaseDelayMs
      });
      return res.results || [];
    },
    batchAll: async (queries = []) => {
      if (!Array.isArray(queries) || queries.length === 0) return [];
      const stmts = queries.map((q) => {
        const sql = typeof q === 'string' ? q : q.sql;
        const params = typeof q === 'string' ? [] : q.params || [];
        return db.prepare(sql).bind(...params);
      });
      const results = await runD1WithBackoff(() => db.batch(stmts), {
        maxRetries: readRetries,
        baseDelayMs: readBaseDelayMs
      });
      return (results || []).map((r) => r?.results || []);
    },
    run: (sql, params = []) =>
      runD1WithBackoff(() => db.prepare(sql).bind(...params).run(), {
        maxRetries: writeRetries,
        baseDelayMs: writeBaseDelayMs
      })
  };
}

const NFT_ABI = [
  'function mintSculpture(address recipient, string calldata metadataURI, bytes32 landParcelId, bytes32 proofOfLocationHash, int32 latE6, int32 lngE6) external returns (uint256)',
  'function updateTokenURI(uint256 tokenId, string calldata newURI) external',
  'event MetadataUpdate(uint256 indexed _tokenId)',
  'event SculptureMinted(uint256 indexed tokenId, address indexed recipient, bytes32 indexed landParcelId, bytes32 proofOfLocationHash, string tokenURI, int32 latE6, int32 lngE6)'
];

const PRODUCTION_WEB_ORIGINS = [
  'https://maximusmaximus.github.io',
  'https://spray.land',
  'https://www.spray.land',
  'https://new.spray.land',
  'https://admin.spray.land'
];

function resolveTrustedWebAuthnOrigins(request, cfg) {
  const trusted = new Set(PRODUCTION_WEB_ORIGINS);
  let publicHost = 'localhost';
  try {
    const pu = new URL(String(cfg?.publicUrl || ''));
    if (pu.origin) trusted.add(pu.origin);
    publicHost = pu.hostname.toLowerCase();
  } catch {
    // ignore invalid publicUrl
  }
  const isLocalPublic =
    publicHost === 'localhost' || publicHost === '127.0.0.1' || publicHost.endsWith('.local');
  const reqOrigin = String(request?.headers?.get?.('Origin') || '').trim();
  if (reqOrigin && isLocalPublic) {
    try {
      const ro = new URL(reqOrigin);
      const h = ro.hostname.toLowerCase();
      if (h === 'localhost' || h === '127.0.0.1' || h.endsWith('.local')) {
        trusted.add(ro.origin);
      }
    } catch {
      // ignore invalid Origin
    }
  }
  return [...trusted];
}

function resolveWorkerRpId(request, fallbackUrl, cfg = null) {
  const originHeader = String(request?.headers?.get?.('Origin') || '').trim();
  const trusted = cfg ? resolveTrustedWebAuthnOrigins(request, cfg) : [];
  if (originHeader && (trusted.length === 0 || trusted.includes(originHeader))) {
    try {
      const originHost = new URL(originHeader).hostname.toLowerCase();
      if (originHost) return originHost;
    } catch {
      // ignore invalid origin
    }
  }
  if (cfg?.publicUrl) {
    try {
      const pubHost = new URL(String(cfg.publicUrl)).hostname.toLowerCase();
      if (pubHost) return pubHost;
    } catch {
      // ignore invalid publicUrl
    }
  }
  return (fallbackUrl?.hostname || 'localhost').toLowerCase();
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Accept, Authorization, X-Admin-Step-Up, Cf-Access-Jwt-Assertion, CF-Access-Client-Id, CF-Access-Client-Secret, X-Graffiland-Pairing-Code, X-Abuse-Pow-Token, X-Abuse-Pow-Nonce, X-Idempotency-Key, Idempotency-Key, Signature, Signature-Input, Signature-Agent',
    'Access-Control-Expose-Headers':
      'Retry-After, Link, Content-Signal, x-markdown-tokens, WWW-Authenticate, Accept-Signature, X-Idempotency-Replayed, ETag, X-Lands-Cache',
    'Access-Control-Max-Age': '86400'
  };
}

function jsonResponse(data, status = 200, request, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...corsHeaders(request),
    ...extraHeaders
  };
  if (status === 401 && request?.url && !headers['WWW-Authenticate']) {
    try {
      const origin = new URL(request.url).origin;
      headers['WWW-Authenticate'] =
        `Bearer realm="SPRAY.LAND", resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
    } catch {
      // ignore invalid request URL
    }
  }
  return new Response(JSON.stringify(data), {
    status,
    headers
  });
}

function buildWebBotAuthHeaders(request, verdict = null) {
  const webBotAuth = inspectWebBotAuthHeaders(request?.headers);
  if (!webBotAuth.present) return {};
  return {
    'X-Web-Bot-Auth-Received': webBotAuth.agent || 'rfc9421',
    ...(verdict
      ? { 'X-Web-Bot-Auth': verdict.verified ? 'verified' : `unverified; reason=${verdict.reason}` }
      : {})
  };
}

function buildDiscoveryBaseHeaders(
  request,
  origin,
  contentSignal = DEFAULT_CONTENT_SIGNAL,
  apiOrigin = origin,
  webBotAuthVerdict = null
) {
  return {
    Link: buildDiscoveryLinkHeader({ publicOrigin: origin, apiOrigin }),
    'Content-Signal': contentSignal,
    'Accept-Signature': WEB_BOT_AUTH_ACCEPT_SIGNATURE,
    ...buildWebBotAuthHeaders(request, webBotAuthVerdict),
    ...corsHeaders(request)
  };
}

/**
 * Hostnames that serve only the JSON API (workers.dev, api.*). Every other hostname routed to
 * this Worker (spray.land, www.spray.land) is a frontend host served from Workers Static Assets.
 */
function isApiOnlyHost(hostname, env) {
  const host = String(hostname || '').toLowerCase();
  const extra = String(env?.API_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return (
    host.endsWith('.workers.dev') ||
    host.startsWith('api.') ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    extra.includes(host)
  );
}

function isFrontendHost(hostname, env) {
  return Boolean(env?.ASSETS || env?.FRONTEND_ORIGIN) && !isApiOnlyHost(hostname, env);
}

function applyFrontendDiscoveryHeaders(headers, { publicOrigin, apiOrigin, contentSignal }) {
  headers.set('Link', buildDiscoveryLinkHeader({ publicOrigin, apiOrigin }));
  headers.set('Content-Signal', contentSignal);
  headers.set('Accept-Signature', WEB_BOT_AUTH_ACCEPT_SIGNATURE);
  const existingVary = headers.get('Vary') || '';
  if (!existingVary.toLowerCase().includes('accept')) {
    headers.set('Vary', existingVary ? `${existingVary}, Accept` : 'Accept');
  }
}

function makeGetOrHeadResponse(body, { status = 200, headers = {}, method = 'GET' } = {}) {
  return new Response(method === 'HEAD' ? null : body, { status, headers });
}

function getRuntimeConfig(env) {
  const netKey = String(env.ROBINHOOD_NETWORK || 'testnet').toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';
  const baseNet = ROBINHOOD_NETWORKS[netKey];
  const network = {
    ...baseNet,
    rpcUrl:
      netKey === 'mainnet'
        ? env.ROBINHOOD_MAINNET_RPC || baseNet.rpcUrl
        : env.ROBINHOOD_TESTNET_RPC || baseNet.rpcUrl
  };
  const resaleFeeBps = Number(env.ROBINHOOD_RESALE_FEE_BPS || 500);
  // Fail closed: never ship hardcoded default admin emails in Worker runtime config.
  // Existing production operators are preserved via `admin_role_assignments` (migration 0027).
  const adminEmails = String(env.ADMIN_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const cfAccessTeamDomain = String(env.CF_ACCESS_TEAM_DOMAIN || '').trim();
  const cfAccessAud = String(env.CF_ACCESS_AUD || '').trim();
  const cfAccessConfigured = Boolean(cfAccessTeamDomain && cfAccessAud);
  const adminMcpServiceClientIds = String(env.ADMIN_MCP_SERVICE_CLIENT_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const basinPipelineEndpoint = String(env.BASIN_PIPELINE_ENDPOINT || '').trim();
  const basinPipelineToken = String(env.BASIN_PIPELINE_TOKEN || '').trim();

  let relayerAddress = '';
  if (env.ROBINHOOD_RELAYER_PRIVATE_KEY) {
    try {
      relayerAddress = new ethers.Wallet(env.ROBINHOOD_RELAYER_PRIVATE_KEY).address;
    } catch {
      relayerAddress = '';
    }
  }

  return {
    network,
    resaleFeeBps,
    resaleFeePercent: resaleFeeBps / 100,
    contractAddress: env.ROBINHOOD_CONTRACT_ADDRESS || '0x0000000000000000000000000000000000466300',
    liveChainReady: Boolean(env.ROBINHOOD_CONTRACT_ADDRESS && env.ROBINHOOD_RELAYER_PRIVATE_KEY),
    relayerAddress,
    royaltyReceiver:
      env.ROBINHOOD_ROYALTY_RECEIVER ||
      relayerAddress ||
      '0x000000000000000000000000000000000000dEaD',
    adminEmails,
    cfAccessTeamDomain,
    cfAccessAud,
    cfAccessConfigured,
    adminMcpServiceClientIds,
    basinPipelineEndpoint,
    basinPipelineToken,
    basinConfigured: Boolean(basinPipelineEndpoint),
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    // Opt-in only: a missing var must never enable passwordless dev logins.
    allowDevGoogleAuth: env.ALLOW_DEV_GOOGLE_AUTH === 'true',
    publicUrl: env.PUBLIC_URL || 'https://spray.land',
    ipfsGateway: env.IPFS_GATEWAY || 'https://gateway.pinata.cloud/ipfs',
    sessionSecret: env.SESSION_SECRET || 'graffiland-worker-dev-session-secret',
    walletEncryptionKey: env.WALLET_ENCRYPTION_KEY || 'graffiland-worker-dev-wallet-key',
    pinMasterKek:
      env.PIN_MASTER_KEK || env.WALLET_ENCRYPTION_KEY || 'graffiland-worker-dev-pin-kek',
    relayerDailyQuota: Number(env.RELAYER_DAILY_QUOTA || 250),
    missingSecrets: ['SESSION_SECRET', 'WALLET_ENCRYPTION_KEY'].filter((k) => {
      const val = String(env[k] || '').trim();
      return !val || val.startsWith('graffiland-worker-dev-');
    }),
    isLocalDev: isLocalDevUrl(env.PUBLIC_URL)
  };
}

function isLocalDevUrl(publicUrl) {
  try {
    const host = new URL(String(publicUrl || '')).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local');
  } catch {
    return false;
  }
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'anon';
}

const SAFE_PREVIEW_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const MAX_PREVIEW_DATA_URL_CHARS = 450000;
// Content types the KV IPFS gateway may serve inline; anything else is a download.
// SVG is allowed because the gateway sends CSP sandbox + default-src 'none' (no script).
const SAFE_GATEWAY_MIME = new Set([
  'image/svg+xml',
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'application/json',
  'model/gltf-binary',
  'model/gltf+json',
  'model/obj',
  'model/stl',
  'application/x-ply',
  'application/octet-stream'
]);

function sanitizeUser(row) {
  if (!row) return null;
  const username = String(row.username || '').trim();
  const isAgent = String(row.id || '').startsWith('agent:');
  const avatarImage = String(row.avatar_image || '');
  const headerImage = String(row.header_image || '');
  const userNumber = Number(row.user_number || 0);
  return {
    id: row.id,
    email: row.email,
    name: username ? `@${username}` : isAgent ? row.name || 'AI Agent' : 'Creator',
    username,
    bio: String(row.bio || ''),
    needsUsernameOnboarding: !username && !isAgent,
    picture: avatarImage || '',
    avatarImage,
    headerImage,
    profilePublic:
      row.profile_public === undefined || row.profile_public === null
        ? true
        : Number(row.profile_public) !== 0,
    showAgentNames: Number(row.show_agent_names || 0) === 1,
    showActivitiesMenu: Number(row.show_activities_menu || 0) === 1,
    showGovernanceMenu: Number(row.show_governance_menu || 0) === 1,
    userNumber,
    walletAddress: row.wallet_address,
    customPayoutAddress: row.custom_payout_address || '',
    activeMintRecipient: row.custom_payout_address || row.wallet_address,
    isAdmin: Boolean(row.is_admin),
    createdAt: row.created_at
  };
}

async function getAuthUser(request, env, cfg) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;
  // Isolate JWT verification so ONLY genuinely invalid/expired tokens map to null (HTTP 401).
  // Transient D1 overloads / DO resets during deploys must retry and surface HTTP 503 DB_BUSY,
  // never a bogus "Google sign-in required" error to an already signed-in user.
  let decoded;
  try {
    decoded = await verifyJwt(token, cfg.sessionSecret);
  } catch {
    return null;
  }
  if (!decoded?.sub) return null;
  try {
    const userRow = await runD1WithBackoff(
      () => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(decoded.sub).first(),
      { maxRetries: 3, baseDelayMs: 120 }
    );
    if (!userRow) return null;
    if (
      userRow.custom_payout_address &&
      String(userRow.custom_payout_address).toLowerCase() !==
        String(userRow.wallet_address || '').toLowerCase()
    ) {
      const proof = await runD1WithBackoff(
        () =>
          env.DB.prepare(
            'SELECT user_id FROM payout_address_proofs WHERE user_id = ? AND LOWER(address) = ?'
          )
            .bind(userRow.id, String(userRow.custom_payout_address).toLowerCase())
            .first(),
        { maxRetries: 2, baseDelayMs: 100 }
      ).catch(() => null);
      if (!proof) userRow.custom_payout_address = '';
    }
    if (decoded.actorType === 'agent' || String(userRow.id).startsWith('agent:')) {
      const agentRow = await runD1WithBackoff(
        () =>
          env.DB.prepare('SELECT * FROM agent_accounts WHERE agent_id = ?')
            .bind(userRow.id)
            .first(),
        { maxRetries: 3, baseDelayMs: 120 }
      );
      if (agentRow) {
        const slotRow = await runD1WithBackoff(
          () =>
            env.DB.prepare(
              `SELECT COUNT(*) AS cnt FROM land_steward_state WHERE steward_sub = ? AND status = 'dormant'`
            )
              .bind(agentRow.agent_id)
              .first(),
          { maxRetries: 2, baseDelayMs: 100 }
        ).catch(() => ({ cnt: 0 }));
        return {
          ...userRow,
          sessionIssuedAt: Number(decoded.iat || 0),
          actorType: 'agent',
          agent: formatAgentProfile(agentRow, {
            activeDormantSlots: Number(slotRow?.cnt || 0)
          })
        };
      }
    }
    return { ...userRow, sessionIssuedAt: Number(decoded.iat || 0) };
  } catch (err) {
    if (err?.statusCode === 503) throw err;
    logStructured('warn', 'auth_user_db_lookup_failed', {
      sub: String(decoded.sub || '').slice(0, 64),
      error: err?.message || String(err)
    });
    throw createFriendlyD1BusyError(err);
  }
}

async function verifyGooglePayload(body, cfg) {
  if (cfg.googleClientId && body?.credential) {
    const res = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(body.credential)}`
    );
    if (!res.ok) throw new Error('Invalid Google ID token');
    const info = await res.json();
    if (info.aud !== cfg.googleClientId) throw new Error('Google token audience mismatch');
    if (info.email_verified !== 'true' && info.email_verified !== true) {
      throw new Error('Google email not verified');
    }
    return {
      sub: `google:${info.sub}`,
      email: String(info.email).toLowerCase(),
      name: String(info.name || '').trim() || 'Creator',
      picture: info.picture || ''
    };
  }

  if (cfg.allowDevGoogleAuth && body?.devProfile) {
    const email = String(body.devProfile.email || '').trim().toLowerCase();
    const name = String(body.devProfile.name || '').trim() || 'Creator';
    if (!email || !email.includes('@')) throw new Error('Valid email is required');
    return {
      sub: `dev-google:${email}`,
      email,
      name,
      picture: body.devProfile.picture || ''
    };
  }

  throw new Error('Google authentication required');
}

function decodePreviewDataUrl(previewDataUrl) {
  if (
    typeof previewDataUrl === 'string' &&
    previewDataUrl.startsWith('data:image/') &&
    previewDataUrl.length <= MAX_PREVIEW_DATA_URL_CHARS
  ) {
    const idx = previewDataUrl.indexOf(',');
    const header = idx !== -1 ? previewDataUrl.slice(0, idx) : '';
    const mime = (header.match(/data:([^;]+)/)?.[1] || '').toLowerCase();
    // Raster only: an attacker-supplied image/svg+xml preview would be served from the API
    // origin as an active document.
    if (idx !== -1 && SAFE_PREVIEW_MIME.has(mime) && /;base64$/i.test(header)) {
      try {
        const b64 = previewDataUrl.slice(idx + 1);
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return { bytes, mime };
      } catch {
        // Fall back to safe placeholder SVG when client supplies malformed base64.
      }
    }
  }
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512"><rect width="512" height="512" fill="#0d0f1a"/><text x="256" y="256" fill="#00f5d4" font-family="monospace" font-size="28" text-anchor="middle">SPRAY.LAND 3D</text></svg>';
  return { bytes: new TextEncoder().encode(svg), mime: 'image/svg+xml' };
}

async function computeCid(bytes) {
  const hash = await sha256.digest(bytes);
  return CID.create(1, raw.code, hash).toString();
}

async function pinToKv(bytes, contentType, origin, env) {
  const cid = await computeCid(bytes);
  if (env.MEDIA_BUCKET) {
    await putIpfsObjectToMedia(env, { cid, bytes, contentType });
    return {
      cid,
      uri: `ipfs://${cid}`,
      gatewayUrl: `${origin}/ipfs/${cid}`,
      provider: 'cloudflare-r2'
    };
  }
  let b64 = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    b64 += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  await env.IPFS_KV.put(`cid:${cid}`, btoa(b64), {
    metadata: { contentType }
  });
  return {
    cid,
    uri: `ipfs://${cid}`,
    gatewayUrl: `${origin}/ipfs/${cid}`,
    provider: 'cloudflare-cid'
  };
}

async function pinToPinataFile(bytes, fileName, mimeType, env, cfg) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: mimeType }), fileName);
  form.append('pinataMetadata', JSON.stringify({ name: fileName }));
  const res = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.PINATA_JWT}` },
    body: form
  });
  if (!res.ok) throw new Error(`Pinata error: ${res.status}`);
  const data = await res.json();
  return {
    cid: data.IpfsHash,
    uri: `ipfs://${data.IpfsHash}`,
    gatewayUrl: `${cfg.ipfsGateway}/${data.IpfsHash}`,
    provider: 'pinata'
  };
}

async function pinToPinataJson(obj, name, env, cfg) {
  const res = await fetch('https://api.pinata.cloud/pinning/pinJSONToIPFS', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.PINATA_JWT}`
    },
    body: JSON.stringify({ pinataMetadata: { name }, pinataContent: obj })
  });
  if (!res.ok) throw new Error(`Pinata JSON error: ${res.status}`);
  const data = await res.json();
  return {
    cid: data.IpfsHash,
    uri: `ipfs://${data.IpfsHash}`,
    gatewayUrl: `${cfg.ipfsGateway}/${data.IpfsHash}`,
    provider: 'pinata'
  };
}

async function pinSculptureBundle(params, requestOrigin, env, cfg) {
  const preview = decodePreviewDataUrl(params.previewDataUrl);
  const customModel = params.customModel || null;
  const hasCustomBytes = Boolean(customModel?.bytes && customModel.bytes.length > 0);
  const modelExt = hasCustomBytes ? customModel.ext || 'glb' : 'glb';
  const modelMime = hasCustomBytes
    ? customModel.mimeType || 'model/gltf-binary'
    : 'model/gltf-binary';
  const glbBytes = hasCustomBytes
    ? customModel.bytes
    : buildSculptureGlb(params.voxels, {
        id: params.sculptureId,
        title: params.title,
        parcelId: params.locationBundle.parcelId,
        geohash: params.locationBundle.geohash
      });

  let imagePin;
  let modelPin;
  let modelCachedInR2 = false;
  if (env.PINATA_JWT) {
    imagePin = await pinToPinataFile(
      preview.bytes,
      `${params.sculptureId}-preview.png`,
      preview.mime,
      env,
      cfg
    );
    modelPin = await pinToPinataFile(
      glbBytes,
      `${params.sculptureId}-model.${modelExt}`,
      modelMime,
      env,
      cfg
    );
    // Mirror custom 3D model binaries (up to 4 MB) directly into R2 (raw binary, zero base64 bloat)
    // with KV fallback when MEDIA_BUCKET is not bound.
    if (hasCustomBytes && modelPin?.cid && glbBytes.length <= CUSTOM_MODEL_MAX_BYTES) {
      if (env.MEDIA_BUCKET) {
        modelCachedInR2 = await putModelBinaryToMedia(env, {
          cid: modelPin.cid,
          bytes: glbBytes,
          contentType: modelMime
        }).catch(() => false);
      } else if (env.IPFS_KV) {
        await env.IPFS_KV.put(`cid:${modelPin.cid}`, modelBytesToB64(glbBytes), {
          metadata: { contentType: modelMime }
        }).catch(() => {});
      }
    }
  } else {
    imagePin = await pinToKv(preview.bytes, preview.mime, requestOrigin, env);
    modelPin = await pinToKv(glbBytes, modelMime, requestOrigin, env);
    if (hasCustomBytes && modelPin?.cid && env.MEDIA_BUCKET && glbBytes.length <= CUSTOM_MODEL_MAX_BYTES) {
      modelCachedInR2 = await putModelBinaryToMedia(env, {
        cid: modelPin.cid,
        bytes: glbBytes,
        contentType: modelMime
      }).catch(() => false);
    }
  }

  let previewMediaUrl = '';
  if (env.MEDIA_BUCKET && params.previewDataUrl && String(params.previewDataUrl).startsWith('data:image/')) {
    const offloaded = await offloadDataUrlToR2(env, {
      dataUrl: params.previewDataUrl,
      prefix: 'previews',
      id: `sc-${params.sculptureId}`,
      origin: requestOrigin
    }).catch(() => ({ offloaded: false, url: '' }));
    if (offloaded.offloaded && offloaded.url) {
      previewMediaUrl = offloaded.url;
    }
  }

  const publicIpfsAvailable = Boolean(env.PINATA_JWT);
  const metadata = buildIpfsMetadata({
    sculptureId: params.sculptureId,
    title: params.title,
    description: params.description,
    imageUri: publicIpfsAvailable ? imagePin.uri : imagePin.gatewayUrl,
    modelUri: publicIpfsAvailable ? modelPin.uri : modelPin.gatewayUrl,
    modelMimeType: modelMime,
    modelFormat: modelExt,
    publicUrl: cfg.publicUrl,
    voxels: params.voxels,
    locationBundle: params.locationBundle,
    creatorAddress: params.creatorAddress,
    royaltyBps: cfg.resaleFeeBps,
    royaltyReceiver: cfg.royaltyReceiver
  });

  let metadataPin;
  if (env.PINATA_JWT) {
    metadataPin = await pinToPinataJson(metadata, `${params.sculptureId}-metadata.json`, env, cfg);
  } else {
    metadataPin = await pinToKv(
      new TextEncoder().encode(JSON.stringify(metadata, null, 2)),
      'application/json',
      requestOrigin,
      env
    );
  }

  return {
    provider: metadataPin.provider,
    metadataCid: metadataPin.cid,
    metadataUri: metadataPin.uri,
    gatewayUrl: metadataPin.gatewayUrl,
    modelCid: modelPin.cid,
    modelUri: modelPin.uri,
    imageCid: imagePin.cid,
    imageUri: imagePin.uri,
    modelCachedInR2,
    previewMediaUrl,
    metadata
  };
}

async function mintOnChainOrSimulate({
  recipientAddress,
  metadataUri,
  parcelBytes32,
  proofHash,
  lat,
  lng,
  selfPaidGas = false,
  agentTxHash = ''
}, env, cfg) {
  const latE6 = Math.round(lat * 1e6);
  const lngE6 = Math.round(lng * 1e6);

  if (selfPaidGas) {
    const chainTxRequest = {
      method: 'mintAgentStage',
      contractAddress: cfg.contractAddress,
      chainId: cfg.network.chainId,
      network: cfg.network.name,
      from: recipientAddress,
      args: [metadataUri, parcelBytes32, proofHash, latE6, lngE6]
    };
    if (cfg.liveChainReady && agentTxHash && /^0x[0-9a-fA-F]{64}$/.test(agentTxHash)) {
      const iface = new ethers.Interface(NFT_ABI);
      let receipt = null;
      let tokenId = '0';
      let receiptFrom = '';
      try {
        const provider = createLowNoiseJsonRpcProvider(cfg.network.rpcUrl, cfg.network.chainId);
        receipt = await provider.getTransactionReceipt(agentTxHash);
        if (receipt) {
          receiptFrom = String(receipt.from || '');
          tokenId = extractTokenIdFromLogs(receipt.logs || [], iface);
        }
      } catch {
        receipt = null;
      }
      if (!receipt && cfg.network.explorerUrl) {
        const expReceipt = await fetchReceiptFromBlockscoutExplorer({
          explorerUrl: cfg.network.explorerUrl,
          txHash: agentTxHash,
          contractInterface: iface
        });
        if (expReceipt?.confirmed && !expReceipt.reverted) {
          receipt = { status: 1, hash: expReceipt.hash || agentTxHash };
          receiptFrom = String(expReceipt.from || '');
          tokenId = expReceipt.tokenId || '0';
        }
      }
      if (!receipt || receipt.status !== 1) {
        throw new Error(`Agent self-paid gas tx ${agentTxHash} was not confirmed on chain.`);
      }
      if (receiptFrom && receiptFrom.toLowerCase() !== String(recipientAddress || '').toLowerCase()) {
        throw new Error(`Agent self-paid gas tx ${agentTxHash} was not sent from agent wallet ${recipientAddress}.`);
      }
      return {
        simulated: false,
        gasSponsored: false,
        gasPaidBy: 'agent',
        chainId: cfg.network.chainId,
        chainName: cfg.network.name,
        contractAddress: cfg.contractAddress,
        tokenId,
        txHash: receipt.hash,
        explorerTxUrl: `${cfg.network.explorerUrl}/tx/${receipt.hash}`,
        royaltyBps: cfg.resaleFeeBps,
        royaltyReceiver: cfg.royaltyReceiver,
        gasSponsoredBy: recipientAddress,
        chainTxRequest
      };
    }

    const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM sculptures').first();
    const nextTokenId = String(Number(countRow?.c || 0) + 1);
    const txHash =
      agentTxHash && /^0x[0-9a-fA-F]{64}$/.test(agentTxHash)
        ? agentTxHash
        : ethers.keccak256(
            ethers.toUtf8Bytes(`agent-self-gas:${recipientAddress}|${metadataUri}|${proofHash}|${Date.now()}`)
          );
    return {
      simulated: true,
      gasSponsored: false,
      gasPaidBy: 'agent',
      chainId: cfg.network.chainId,
      chainName: `${cfg.network.name} (Agent Self-Paid Gas)`,
      contractAddress: cfg.contractAddress,
      tokenId: nextTokenId,
      txHash,
      explorerTxUrl: `${cfg.network.explorerUrl}/tx/${txHash}`,
      royaltyBps: cfg.resaleFeeBps,
      royaltyReceiver: cfg.royaltyReceiver,
      gasSponsoredBy: `Agent Wallet (${recipientAddress})`,
      chainTxRequest
    };
  }

  if (cfg.liveChainReady) {
    const minted = await sendMintTxResilient({
      rpcUrl: cfg.network.rpcUrl,
      chainId: cfg.network.chainId,
      networkName: cfg.network.name,
      explorerUrl: cfg.network.explorerUrl,
      privateKey: env.ROBINHOOD_RELAYER_PRIVATE_KEY,
      contractAddress: cfg.contractAddress,
      abi: NFT_ABI,
      args: [recipientAddress, metadataUri, parcelBytes32, proofHash, latE6, lngE6]
    });
    return {
      simulated: false,
      chainId: cfg.network.chainId,
      chainName: cfg.network.name,
      contractAddress: cfg.contractAddress,
      tokenId: minted.tokenId,
      txHash: minted.txHash,
      explorerTxUrl: `${cfg.network.explorerUrl}/tx/${minted.txHash}`,
      royaltyBps: cfg.resaleFeeBps,
      royaltyReceiver: cfg.royaltyReceiver,
      gasSponsoredBy: minted.relayerAddress || cfg.relayerAddress,
      ...(minted.receiptPending ? { receiptPending: true } : {})
    };
  }

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS c FROM sculptures').first();
  const nextTokenId = String(Number(countRow?.c || 0) + 1);
  const txHash = ethers.keccak256(
    ethers.toUtf8Bytes(`${recipientAddress}|${metadataUri}|${proofHash}|${Date.now()}`)
  );

  return {
    simulated: true,
    chainId: cfg.network.chainId,
    chainName: `${cfg.network.name} (Simulated Relayer)`,
    contractAddress: cfg.contractAddress,
    tokenId: nextTokenId,
    txHash,
    explorerTxUrl: `${cfg.network.explorerUrl}/tx/${txHash}`,
    royaltyBps: cfg.resaleFeeBps,
    royaltyReceiver: cfg.royaltyReceiver,
    gasSponsoredBy: 'Platform Relayer (Simulated)'
  };
}

async function emitWorkerMetadataUpdate(
  { tokenId, metadataUri, selfPaidGas = false, agentTxHash = '' },
  env,
  cfg
) {
  if (selfPaidGas) {
    const cleanHash = /^0x[0-9a-fA-F]{64}$/.test(String(agentTxHash || '').trim())
      ? String(agentTxHash).trim()
      : '';
    return {
      simulated: !cfg.liveChainReady || !cleanHash,
      erc4906Emitted: Boolean(cleanHash),
      txHash: cleanHash,
      gasSponsored: false,
      gasPaidBy: 'agent',
      chainTxRequest: cleanHash
        ? null
        : {
            method: 'updateTokenURI',
            network: cfg.network.name,
            chainId: cfg.network.chainId,
            contractAddress: cfg.contractAddress,
            args: [String(tokenId || '0'), metadataUri]
          }
    };
  }
  if (cfg.liveChainReady && tokenId && /^\d+$/.test(String(tokenId))) {
    try {
      const provider = createLowNoiseJsonRpcProvider(cfg.network.rpcUrl, cfg.network.chainId);
      const relayer = new ethers.Wallet(env.ROBINHOOD_RELAYER_PRIVATE_KEY, provider);
      const contract = new ethers.Contract(cfg.contractAddress, NFT_ABI, relayer);
      const tx = await contract.updateTokenURI(BigInt(tokenId), metadataUri);
      const receipt = await waitForTxReceiptResilient({
        provider,
        txHash: tx.hash,
        explorerUrl: cfg.network.explorerUrl,
        contractInterface: contract.interface,
        maxWaitMs: 8000
      });
      return { simulated: false, erc4906Emitted: true, txHash: receipt.hash || tx.hash };
    } catch {
      // Older deployed contract instances without updateTokenURI still serve dynamic metadata
    }
  }
  return {
    simulated: true,
    erc4906Emitted: true,
    txHash: ethers.keccak256(
      ethers.toUtf8Bytes(`erc4906:${cfg.contractAddress}:${tokenId}:${metadataUri}:${Date.now()}`)
    )
  };
}

export class PairCoordinator {
  constructor(state) {
    this.state = state;
    this.rooms = new Map();
    this.mcpSubscribers = new Map();
  }

  generateCode() {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
    return this.rooms.has(code) ? this.generateCode() : code;
  }

  sendJson(ws, data) {
    try {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(data));
      }
    } catch {
      // ignore closed socket
    }
  }

  async fetch(request) {
    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === '/notify' && request.method === 'POST') {
      const event = await request.json().catch(() => null);
      const code = normalizePairingCode(event?.pairingCode || '');
      const subs = code ? this.mcpSubscribers.get(code) : null;
      if (subs) {
        for (const ws of subs) {
          this.sendJson(ws, event);
        }
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('WebSocket upgrade required', { status: 426 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const PAIR_CODE_RE = /^[A-Z2-9]{6}$/;
    const ROOM_PERSIST_TTL_MS = 30 * 60 * 1000;
    let meta = { role: null, code: null, mcpCode: null };

    server.addEventListener('message', async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ping') {
        this.sendJson(server, { type: 'pong', ts: Date.now() });
        return;
      }

      if (msg.type === 'subscribe_mcp') {
        const mCode = normalizePairingCode(msg.pairingCode || '');
        if (mCode) {
          if (meta.mcpCode && this.mcpSubscribers.has(meta.mcpCode)) {
            this.mcpSubscribers.get(meta.mcpCode).delete(server);
          }
          meta.mcpCode = mCode;
          if (!this.mcpSubscribers.has(mCode)) this.mcpSubscribers.set(mCode, new Set());
          this.mcpSubscribers.get(mCode).add(server);
          this.state.storage?.put?.(`mcp:${mCode}`, { updatedAt: Date.now() }).catch(() => {});
          this.sendJson(server, { type: 'mcp_subscribed', pairingCode: mCode });
        }
        return;
      }

      if (msg.type === 'end_pair') {
        const targetCode = String(msg.code || meta.code || '').trim().toUpperCase();
        const existing = targetCode ? this.rooms.get(targetCode) : null;
        if (existing && (!existing.desktopWs || existing.desktopWs === server)) {
          if (existing.mobileWs && existing.mobileWs.readyState === 1) {
            this.sendJson(existing.mobileWs, {
              type: 'pair_ended',
              reason: 'Desktop started a new pairing session.'
            });
          }
          this.rooms.delete(targetCode);
          this.state.storage?.delete?.(`room:${targetCode}`).catch(() => {});
          if (meta.code === targetCode) {
            meta = { ...meta, role: null, code: null };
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
          const existing = this.rooms.get(preferred);
          if (!existing) {
            code = preferred;
          } else if (
            !existing.desktopWs ||
            existing.desktopWs.readyState !== 1 ||
            existing.desktopWs === server
          ) {
            code = preferred;
            room = existing;
            reclaimed = true;
          }
        }

        if (!code) {
          code = this.generateCode();
        }

        const now = Date.now();
        if (room) {
          room.desktopWs = server;
          room.desktopDisconnectedAt = 0;
          room.lastActiveAt = now;
        } else {
          room = {
            code,
            desktopWs: server,
            mobileWs: null,
            createdAt: now,
            lastActiveAt: now,
            desktopDisconnectedAt: 0
          };
          this.rooms.set(code, room);
        }

        meta = { ...meta, role: 'desktop', code };
        this.state.storage
          ?.put?.(`room:${code}`, { code, createdAt: now, expiresAt: now + ROOM_PERSIST_TTL_MS })
          .catch(() => {});
        this.sendJson(server, { type: 'pair_created', code, reclaimed });

        if (room.mobileWs && room.mobileWs.readyState === 1) {
          this.sendJson(server, { type: 'pair_connected', code, role: 'desktop', reconnected: true });
          this.sendJson(room.mobileWs, {
            type: 'pair_connected',
            code,
            role: 'mobile',
            reconnected: true
          });
        }
        return;
      }

      if (msg.type === 'join_pair') {
        const code = String(msg.code || '').trim().toUpperCase();
        let room = this.rooms.get(code);
        if (!room && PAIR_CODE_RE.test(code)) {
          const stored = await this.state.storage?.get?.(`room:${code}`).catch(() => null);
          if (stored && Number(stored.expiresAt || 0) > Date.now()) {
            room = {
              code,
              desktopWs: null,
              mobileWs: null,
              createdAt: Number(stored.createdAt || Date.now()),
              lastActiveAt: Date.now(),
              desktopDisconnectedAt: Date.now()
            };
            this.rooms.set(code, room);
          }
        }
        if (!room) {
          this.sendJson(server, { type: 'pair_error', error: 'Invalid or expired pairing code.' });
          return;
        }
        const now = Date.now();
        room.mobileWs = server;
        room.lastActiveAt = now;
        meta = { ...meta, role: 'mobile', code };
        this.state.storage
          ?.put?.(`room:${code}`, { code, createdAt: room.createdAt || now, expiresAt: now + ROOM_PERSIST_TTL_MS })
          .catch(() => {});
        const desktopOpen = Boolean(room.desktopWs && room.desktopWs.readyState === 1);
        this.sendJson(server, {
          type: 'pair_connected',
          code,
          role: 'mobile',
          desktopPending: !desktopOpen
        });
        if (desktopOpen) {
          this.sendJson(room.desktopWs, { type: 'pair_connected', code, role: 'desktop' });
        }
        return;
      }

      const room = meta.code ? this.rooms.get(meta.code) : null;
      if (!room) return;
      room.lastActiveAt = Date.now();
      if (meta.role === 'mobile') {
        this.sendJson(room.desktopWs, msg);
      } else if (meta.role === 'desktop') {
        this.sendJson(room.mobileWs, msg);
      }
    });

    server.addEventListener('close', () => {
      if (meta.mcpCode && this.mcpSubscribers.has(meta.mcpCode)) {
        this.mcpSubscribers.get(meta.mcpCode).delete(server);
      }
      if (!meta.code || !this.rooms.has(meta.code)) return;
      const room = this.rooms.get(meta.code);
      if (meta.role === 'desktop' && room.desktopWs === server) {
        room.desktopWs = null;
        room.desktopDisconnectedAt = Date.now();
        if (room.mobileWs && room.mobileWs.readyState === 1) {
          this.sendJson(room.mobileWs, { type: 'desktop_reconnecting', code: meta.code });
        }
        // Keep room code reserved in storage for 30 min so closing modal or network blips seamlessly reclaim it
        const now = Date.now();
        this.state.storage
          ?.put?.(`room:${meta.code}`, {
            code: meta.code,
            createdAt: room.createdAt || now,
            expiresAt: now + ROOM_PERSIST_TTL_MS
          })
          .catch(() => {});
      } else if (meta.role === 'mobile' && room.mobileWs === server) {
        room.mobileWs = null;
        this.sendJson(room.desktopWs, { type: 'mobile_disconnected', code: meta.code });
      }
    });

    return new Response(null, { status: 101, webSocket: client });
  }
}

const LANDS_LIST_CACHE_KEY = 'https://cache.spray.land/__internal__/api/lands/v1';
const LANDS_LIST_FRESH_MS = 8_000;
const LANDS_LIST_SWR_MAX_MS = 25_000;
const LANDS_LIST_EDGE_MAX_AGE_SEC = 25;
const LANDS_REAP_INTERVAL_MS = 120_000;
const LANDS_LIST_RESPONSE_CACHE_CONTROL =
  'public, max-age=0, s-maxage=8, stale-while-revalidate=20, must-revalidate';

const _landsCacheByDb = new WeakMap();

function getLandsCacheState(env) {
  const key = env?.DB;
  if (!key || typeof key !== 'object') return null;
  let state = _landsCacheByDb.get(key);
  if (!state) {
    state = {
      bodyText: '',
      etag: '',
      cachedAt: 0,
      lastInvalidatedAt: 0,
      inFlight: null
    };
    _landsCacheByDb.set(key, state);
  }
  return state;
}

function computeFastWeakEtag(bodyText) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bodyText.length; i++) {
    hash ^= bodyText.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `W/"lands-${bodyText.length}-${(hash >>> 0).toString(16)}"`;
}

export function shouldInvalidateLandsCacheForMutation(method, pathname) {
  const m = String(method || '').toUpperCase();
  if (m !== 'POST' && m !== 'PUT' && m !== 'PATCH' && m !== 'DELETE') return false;
  const p = String(pathname || '');
  if (!p.startsWith('/api/')) return false;
  // /api/mcp handles read-only vs mutating JSON-RPC tools explicitly in its handler
  if (p === '/api/mcp') return false;
  // High-frequency or non-land-list endpoints must NOT churn the edge cache
  if (
    p.startsWith('/api/telemetry') ||
    p.startsWith('/api/analytics') ||
    p.startsWith('/api/client-errors') ||
    p.startsWith('/api/presence') ||
    p.startsWith('/api/notifications') ||
    p.startsWith('/api/auth/') ||
    p.startsWith('/api/calibration') ||
    p.startsWith('/api/transport/viewport') ||
    p.startsWith('/api/wallet/') ||
    p.startsWith('/api/drafts') ||
    p.startsWith('/api/abuse') ||
    p.startsWith('/api/waitlist') ||
    p === '/api/agents/challenge' ||
    p === '/api/models/validate-url' ||
    p === '/api/engagement/entity' ||
    p === '/api/profile/tried-features' ||
    p === '/api/profile/share-history' ||
    p === '/api/profile/starred-lands' ||
    p === '/api/activities/validate' ||
    /^\/api\/activities\/[^/]+\/play$/.test(p) ||
    /^\/api\/lands\/[^/]+\/(?:view|star)$/.test(p)
  ) {
    return false;
  }
  return (
    p.startsWith('/api/lands') ||
    p.startsWith('/api/parcels') ||
    p.startsWith('/api/sculptures') ||
    p.startsWith('/api/publish') ||
    p.startsWith('/api/mint') ||
    p.startsWith('/api/marketplace') ||
    p.startsWith('/api/proposals') ||
    p.startsWith('/api/signatures') ||
    p.startsWith('/api/quests') ||
    p.startsWith('/api/admin') ||
    p.startsWith('/api/agent/') ||
    p === '/api/profile' ||
    p === '/api/agents/register'
  );
}

function invalidateLandsListCache(env, ctx) {
  const nowMs = Date.now();
  const state = getLandsCacheState(env);
  if (state) {
    state.lastInvalidatedAt = nowMs;
    state.bodyText = '';
    state.etag = '';
    state.cachedAt = 0;
    state.inFlight = null;
  }
  try {
    const edgeCache = typeof caches !== 'undefined' && caches?.default ? caches.default : null;
    if (!edgeCache) return;
    const delPromise = edgeCache
      .delete(new Request(LANDS_LIST_CACHE_KEY, { method: 'GET' }))
      .catch(() => false);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(delPromise);
    }
  } catch {
    // ignore edge cache purge errors
  }
}

function buildLandsListHttpResponse(bodyText, { cacheStatus, etag, request }) {
  const baseHeaders = {
    'Cache-Control': LANDS_LIST_RESPONSE_CACHE_CONTROL,
    'X-Lands-Cache': cacheStatus,
    ...corsHeaders(request)
  };
  if (etag) baseHeaders.ETag = etag;
  const ifNoneMatch = String(request?.headers?.get?.('If-None-Match') || '').trim();
  if (etag && ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch === '*')) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }
  return new Response(bodyText, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...baseHeaders
    }
  });
}

async function refreshLandsListCache(env, ctx, d1Adapter) {
  const state = getLandsCacheState(env);
  if (state?.inFlight) {
    return state.inFlight;
  }
  const startedAt = Date.now();
  const refreshPromise = (async () => {
    const parcels = await listLandsWithCurations(d1Adapter, { skipReap: true });
    const bodyText = JSON.stringify({ parcels });
    const etag = computeFastWeakEtag(bodyText);
    const cachedAt = Date.now();
    // Only populate cache if no write invalidated the feed while this read was in flight
    const invalidatedMidFlight = Boolean(state && state.lastInvalidatedAt > startedAt);
    if (state && !invalidatedMidFlight) {
      state.bodyText = bodyText;
      state.etag = etag;
      state.cachedAt = cachedAt;
    }
    if (!invalidatedMidFlight) {
      try {
        const edgeCache = typeof caches !== 'undefined' && caches?.default ? caches.default : null;
        if (edgeCache) {
          const putPromise = edgeCache
            .put(
              new Request(LANDS_LIST_CACHE_KEY, { method: 'GET' }),
              new Response(bodyText, {
                status: 200,
                headers: {
                  'Content-Type': 'application/json; charset=utf-8',
                  'Cache-Control': `public, max-age=${LANDS_LIST_EDGE_MAX_AGE_SEC}`,
                  'X-Lands-Cached-At': String(cachedAt),
                  ETag: etag
                }
              })
            )
            .catch(() => {});
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(putPromise);
          }
        }
      } catch {
        // ignore edge cache write errors
      }
    }
    // Non-blocking throttled expired-land cleanup (runs at most once per 2 min per isolate;
    // never adds latency or D1 reads to the GET /api/lands critical path)
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(
        reapAndArchiveExpiredLandsIfDue(d1Adapter, { minIntervalMs: LANDS_REAP_INTERVAL_MS })
          .then((res) => {
            if (res?.archivedCount > 0) {
              invalidateLandsListCache(env, ctx);
            }
          })
          .catch(() => {})
      );
    }
    return { bodyText, etag, cachedAt };
  })();

  if (state) {
    state.inFlight = refreshPromise;
  }
  try {
    return await refreshPromise;
  } finally {
    if (state && state.inFlight === refreshPromise) {
      state.inFlight = null;
    }
  }
}

async function serveCachedLandsList(request, env, ctx, d1Adapter, url) {
  const bypass =
    url.searchParams.get('fresh') === '1' ||
    url.searchParams.get('nocache') === '1' ||
    /\bno-cache\b|\bno-store\b/i.test(String(request.headers.get('Cache-Control') || ''));

  const state = getLandsCacheState(env);
  const nowMs = Date.now();

  if (!bypass) {
    let hitBody = '';
    let hitEtag = '';
    let hitCachedAt = 0;

    // 1) Prefer Cloudflare PoP-wide edge cache (shared across isolates in the same colo)
    try {
      const edgeCache = typeof caches !== 'undefined' && caches?.default ? caches.default : null;
      if (edgeCache) {
        const edgeRes = await edgeCache.match(new Request(LANDS_LIST_CACHE_KEY, { method: 'GET' }));
        if (edgeRes && edgeRes.ok) {
          const ts = Number(edgeRes.headers.get('X-Lands-Cached-At') || 0);
          if (ts > 0 && (!state || ts >= state.lastInvalidatedAt)) {
            hitBody = await edgeRes.text();
            hitEtag = edgeRes.headers.get('ETag') || computeFastWeakEtag(hitBody);
            hitCachedAt = ts;
          }
        }
      }
    } catch {
      // fall back to isolate state / D1
    }

    // 2) Fallback to per-DB isolate cache if edge cache was unavailable or missed
    if (
      !hitBody &&
      state?.bodyText &&
      state.cachedAt > 0 &&
      state.cachedAt >= state.lastInvalidatedAt
    ) {
      hitBody = state.bodyText;
      hitEtag = state.etag;
      hitCachedAt = state.cachedAt;
    }

    if (hitBody && hitCachedAt > 0) {
      const ageMs = Math.max(0, nowMs - hitCachedAt);
      if (ageMs <= LANDS_LIST_FRESH_MS) {
        return buildLandsListHttpResponse(hitBody, {
          cacheStatus: 'HIT',
          etag: hitEtag,
          request
        });
      }
      if (ageMs <= LANDS_LIST_SWR_MAX_MS) {
        const bgRefresh = refreshLandsListCache(env, ctx, d1Adapter).catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(bgRefresh);
        }
        return buildLandsListHttpResponse(hitBody, {
          cacheStatus: 'STALE',
          etag: hitEtag,
          request
        });
      }
    }
  }

  const fresh = await refreshLandsListCache(env, ctx, d1Adapter);
  return buildLandsListHttpResponse(fresh.bodyText, {
    cacheStatus: bypass ? 'BYPASS' : 'MISS',
    etag: fresh.etag,
    request
  });
}

async function handleWorkerFetch(request, env, ctx) {
    try {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const cfg = getRuntimeConfig(env);
    const frontendHost = isFrontendHost(url.hostname, env);

    // Canonical apex: www.spray.land -> https://spray.land (same path + query)
    if (frontendHost && url.hostname.toLowerCase().startsWith('www.')) {
      const target = new URL(request.url);
      target.hostname = url.hostname.slice(4);
      target.protocol = 'https:';
      return new Response(null, {
        status: 301,
        headers: { Location: target.toString(), 'Cache-Control': 'public, max-age=3600' }
      });
    }

    // Let the GitHub Pages fallback origin keep renewing its TLS certificate (HTTP-01 challenges).
    if (frontendHost && pathname.startsWith('/.well-known/acme-challenge/')) {
      return fetch(request);
    }

    const isReadMethod = request.method === 'GET' || request.method === 'HEAD';

    // Zero-DB fast path for content-hashed static bundles (/assets/*, /draco/*).
    // wrangler.toml runs the Worker first so Cloudflare cannot attach a wildcard `immutable`
    // header onto an unmatched asset-layer 404; only real 200/206/304 non-HTML files are immutable.
    if (isReadMethod && isImmutableBundlePath(pathname)) {
      if (!frontendHost || !env?.ASSETS) {
        return jsonResponse({ error: 'Not found' }, 404, request, NO_STORE_MISS_HEADERS);
      }
      const bundleRes = await env.ASSETS.fetch(request);
      if (shouldRejectStaticAssetResponse(pathname, bundleRes)) {
        const archivedRes = await tryServeArchivedBundle(env, pathname, request).catch(() => null);
        if (archivedRes) return archivedRes;
        return buildMissingAssetResponse(pathname, request, corsHeaders(request));
      }
      const bundleHeaders = new Headers(bundleRes.headers);
      if (bundleRes.status === 200 || bundleRes.status === 206 || bundleRes.status === 304) {
        bundleHeaders.set('Cache-Control', IMMUTABLE_ASSET_CACHE_CONTROL);
        bundleHeaders.set('X-Content-Type-Options', 'nosniff');
      }
      return new Response(request.method === 'HEAD' ? null : bundleRes.body, {
        status: bundleRes.status,
        statusText: bundleRes.statusText,
        headers: bundleHeaders
      });
    }

    // Never sign sessions or encrypt custodial keys with the public dev fallbacks in a deployed
    // Worker: anyone could forge JWTs for any account.
    if (
      cfg.missingSecrets.length > 0 &&
      !cfg.isLocalDev &&
      pathname.startsWith('/api/') &&
      pathname !== '/api/health' &&
      pathname !== '/api/config'
    ) {
      logStructured('error', 'worker_missing_secrets', { missing: cfg.missingSecrets });
      return jsonResponse({ error: 'Service misconfigured. Please try again later.' }, 503, request);
    }

    // Agent Readiness Discovery, Manifests, Sitemap & Markdown Negotiation (GET + HEAD)
    const contentSignal = String(env.CONTENT_SIGNAL || DEFAULT_CONTENT_SIGNAL).trim();
    const discoveryOrigin = url.origin;
    const discoveryApiOrigin = String(env.API_ORIGIN || url.origin).replace(/\/+$/, '');

    // RFC 9421 Web Bot Auth: only signed requests pay for verification (JWKS cached in KV).
    let webBotAuthVerdict = null;
    if (inspectWebBotAuthHeaders(request.headers).present) {
      webBotAuthVerdict = await verifyWebBotAuthRequest(request, { kv: env?.IPFS_KV }).catch(() => ({
        present: true,
        verified: false,
        agent: '',
        reason: 'verification_error'
      }));
    }
    const discoveryHeaders = () =>
      buildDiscoveryBaseHeaders(request, discoveryOrigin, contentSignal, discoveryApiOrigin, webBotAuthVerdict);

    if (isReadMethod && pathname === '/robots.txt') {
      const body = buildRobotsTxt({ publicOrigin: discoveryOrigin, contentSignal });
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/sitemap.xml') {
      let parcels = [];
      let sculptures = [];
      let profiles = [];
      if (env?.DB) {
        try {
          // allSettled: one missing table/column must not blank the whole live sitemap.
          const [pRes, sRes, uRes] = await Promise.allSettled([
            env.DB.prepare(
              'SELECT parcel_id, updated_at FROM land_parcels ORDER BY updated_at DESC LIMIT 1000'
            ).all(),
            env.DB.prepare(
              'SELECT id, created_at FROM sculptures WHERE hidden = 0 ORDER BY created_at DESC LIMIT 1000'
            ).all(),
            env.DB.prepare(
              "SELECT username, created_at FROM users WHERE username IS NOT NULL AND username != '' AND COALESCE(profile_public, 1) != 0 ORDER BY created_at DESC LIMIT 500"
            ).all()
          ]);
          parcels = pRes.status === 'fulfilled' ? pRes.value?.results || [] : [];
          sculptures = sRes.status === 'fulfilled' ? sRes.value?.results || [] : [];
          profiles = uRes.status === 'fulfilled' ? uRes.value?.results || [] : [];
        } catch {
          // Serve core sitemap even if optional D1 tables aren't present in unit mocks
        }
      }
      const xml = buildSitemapXml({
        publicOrigin: discoveryOrigin,
        parcels,
        sculptures,
        profiles
      });
      return makeGetOrHeadResponse(xml, {
        method: request.method,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, max-age=900',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/llms.txt') {
      const body = buildLlmsTxt(discoveryApiOrigin);
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'x-markdown-tokens': String(estimateMarkdownTokens(body)),
          'Cache-Control': 'public, max-age=900',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/llms-full.txt') {
      const body = buildLlmsFullTxt({
        publicOrigin: discoveryOrigin,
        apiOrigin: discoveryApiOrigin
      });
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'x-markdown-tokens': String(estimateMarkdownTokens(body)),
          'Cache-Control': 'public, max-age=900',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/auth.md') {
      const body = buildAuthMd({
        publicOrigin: discoveryOrigin,
        apiOrigin: discoveryApiOrigin
      });
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'x-markdown-tokens': String(estimateMarkdownTokens(body)),
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/primitives.md') {
      const body = buildPrimitivesSpecMarkdown({
        publicOrigin: discoveryOrigin,
        apiOrigin: discoveryApiOrigin
      });
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'x-markdown-tokens': String(estimateMarkdownTokens(body)),
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/opensearch.xml') {
      const xml = buildOpenSearchXml({
        publicOrigin: discoveryOrigin,
        apiOrigin: discoveryApiOrigin
      });
      return makeGetOrHeadResponse(xml, {
        method: request.method,
        headers: {
          'Content-Type': 'application/opensearchdescription+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/openapi.json') {
      const body = JSON.stringify(
        buildOpenApiSpec({ publicOrigin: discoveryOrigin, apiOrigin: discoveryApiOrigin }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/openapi+json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/api-catalog') {
      const body = JSON.stringify(
        buildApiCatalogLinkset({ publicOrigin: discoveryOrigin, apiOrigin: discoveryApiOrigin }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type':
            'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/mcp/server-card.json') {
      const body = JSON.stringify(
        buildMcpServerCard({ publicOrigin: discoveryOrigin, apiOrigin: discoveryApiOrigin }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=900',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/agent-card.json') {
      const body = JSON.stringify(
        buildA2AAgentCard({ publicOrigin: discoveryOrigin, apiOrigin: discoveryApiOrigin }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=900',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/agent.json') {
      const body = JSON.stringify(buildWellKnownAgentCard(discoveryApiOrigin));
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=900',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/agent-skills/index.json') {
      const idx = await buildAgentSkillsIndex({
        publicOrigin: discoveryOrigin,
        apiOrigin: discoveryApiOrigin
      });
      return makeGetOrHeadResponse(JSON.stringify(idx, null, 2), {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    const agentSkillMatch = pathname.match(/^\/\.well-known\/agent-skills\/([a-z0-9-]+)\/SKILL\.md$/);
    if (isReadMethod && agentSkillMatch) {
      const md = buildAgentSkillMarkdown(agentSkillMatch[1], {
        publicOrigin: discoveryOrigin,
        apiOrigin: discoveryApiOrigin
      });
      if (!md) return jsonResponse({ error: 'Skill not found' }, 404, request);
      return makeGetOrHeadResponse(md, {
        method: request.method,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'x-markdown-tokens': String(estimateMarkdownTokens(md)),
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/ai-catalog.json') {
      const body = JSON.stringify(
        buildAiCatalogManifest({ publicOrigin: discoveryOrigin, apiOrigin: discoveryApiOrigin }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (
      isReadMethod &&
      (pathname === '/.well-known/oauth-protected-resource' ||
        pathname.startsWith('/.well-known/oauth-protected-resource/'))
    ) {
      const body = JSON.stringify(
        buildOAuthProtectedResourceMetadata({
          publicOrigin: discoveryOrigin,
          apiOrigin: discoveryApiOrigin,
          resourceOrigin: discoveryOrigin
        }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    if (isReadMethod && pathname === '/.well-known/oauth-authorization-server') {
      const body = JSON.stringify(
        buildOAuthAuthorizationServerMetadata({
          publicOrigin: discoveryOrigin,
          apiOrigin: discoveryApiOrigin
        }),
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    // Search for Agents: GET /.well-known/search?q={query} -> Markdown results across lands,
    // published artworks, public profiles and agent docs.
    if (isReadMethod && pathname === '/.well-known/search') {
      const q = String(url.searchParams.get('q') || url.searchParams.get('query') || '')
        .trim()
        .slice(0, 120);
      const searchHeaders = {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Accept-Query': 'q',
        Vary: 'Accept',
        'Cache-Control': 'public, max-age=60',
        ...discoveryHeaders()
      };
      if (!q) {
        const body = `# Search results for: ""\n\nProvide a query: ${discoveryOrigin}/.well-known/search?q={query}\n`;
        return makeGetOrHeadResponse(body, { status: 400, method: request.method, headers: searchHeaders });
      }
      const needle = q.toLowerCase();
      const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      let lands = [];
      let sculptures = [];
      let profiles = [];
      if (env?.DB) {
        try {
          const [lRes, sRes, uRes] = await Promise.all([
            env.DB.prepare(
              "SELECT lp.parcel_id, pc.custom_name FROM land_parcels lp LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id WHERE LOWER(COALESCE(pc.custom_name, '')) LIKE ? ESCAPE '\\' OR LOWER(lp.parcel_id) LIKE ? ESCAPE '\\' ORDER BY lp.updated_at DESC LIMIT 10"
            )
              .bind(like, like)
              .all(),
            env.DB.prepare(
              "SELECT id, title, description, place_name FROM sculptures WHERE hidden = 0 AND (LOWER(title) LIKE ? ESCAPE '\\' OR LOWER(description) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(place_name, '')) LIKE ? ESCAPE '\\') ORDER BY created_at DESC LIMIT 10"
            )
              .bind(like, like, like)
              .all(),
            env.DB.prepare(
              "SELECT username FROM users WHERE username != '' AND COALESCE(profile_public, 1) != 0 AND LOWER(username) LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 10"
            )
              .bind(like.replace(/^%@/, '%'))
              .all()
          ]);
          lands = (lRes?.results || []).map((r) => ({
            parcelId: r.parcel_id,
            customName: r.custom_name || ''
          }));
          sculptures = (sRes?.results || []).map((r) => ({
            id: r.id,
            title: r.title,
            description: r.description,
            placeName: r.place_name
          }));
          profiles = (uRes?.results || []).map((r) => ({ username: r.username }));
        } catch (err) {
          logStructured('warn', 'agent_search_failed', { error: err?.message || String(err) });
          return makeGetOrHeadResponse(`# Search results for: "${q.replace(/"/g, ' ')}"\n\nSearch is temporarily unavailable. Retry shortly.\n`, {
            status: 503,
            method: request.method,
            headers: { ...searchHeaders, 'Retry-After': '30', 'Cache-Control': 'no-store' }
          });
        }
      }
      const docs = listSearchableAgentDocs({ publicOrigin: discoveryOrigin })
        .filter((d) => `${d.title} ${d.description}`.toLowerCase().includes(needle))
        .slice(0, 10);
      const md = buildSearchResultsMarkdown({
        publicOrigin: discoveryOrigin,
        query: q,
        lands,
        sculptures,
        profiles,
        docs
      });
      return makeGetOrHeadResponse(md, {
        method: request.method,
        headers: { ...searchHeaders, 'x-markdown-tokens': String(estimateMarkdownTokens(md)) }
      });
    }

    if (isReadMethod && pathname === '/.well-known/poppy.json') {
      const body = JSON.stringify(buildPoppyManifest({ publicOrigin: discoveryOrigin }), null, 2);
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          ...discoveryHeaders()
        }
      });
    }

    // Markdown Content Negotiation (Accept: text/markdown or ?format=md) on root & entity links
    if (
      isReadMethod &&
      pathname === '/' &&
      wantsMarkdownResponse(request.headers.get('Accept'), url.searchParams.get('format'))
    ) {
      const parcelParam = (
        url.searchParams.get('parcel') ||
        url.searchParams.get('land') ||
        url.searchParams.get('p') ||
        url.searchParams.get('l') ||
        ''
      ).trim();
      const sculptureParam = (url.searchParams.get('sculpture') || url.searchParams.get('s') || '').trim();
      const userParam = (url.searchParams.get('u') || '').trim();
      let md = '';

      if (parcelParam && env?.DB) {
        try {
          const pRow = await env.DB.prepare(
            "SELECT lp.*, pc.custom_name, pc.curation_note FROM land_parcels lp LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id WHERE UPPER(lp.parcel_id) = UPPER(?) OR LOWER(REPLACE(TRIM(COALESCE(pc.custom_name, '')), ' ', '-')) = LOWER(?) LIMIT 1"
          )
            .bind(parcelParam, parcelParam.replace(/\s+/g, '-'))
            .first();
          if (pRow) {
            const scRes = await env.DB.prepare(
              'SELECT id, title, voxel_count, parcel_id FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at DESC LIMIT 40'
            )
              .bind(pRow.parcel_id)
              .all();
            let vol = null;
            try {
              vol = pRow.volume_json ? JSON.parse(pRow.volume_json) : null;
            } catch {
              vol = null;
            }
            md = buildLandMarkdown({
              publicOrigin: discoveryOrigin,
              apiOrigin: discoveryApiOrigin,
              parcel: {
                parcelId: pRow.parcel_id,
                customName: pRow.custom_name || '',
                description: pRow.curation_note || '',
                lat: pRow.center_lat,
                lng: pRow.center_lng,
                volume: vol
              },
              sculptures: (scRes?.results || []).map((r) => ({
                id: r.id,
                title: r.title,
                voxelCount: r.voxel_count
              }))
            });
          }
        } catch {
          // fall back to home markdown
        }
      } else if (sculptureParam && env?.DB) {
        try {
          const sRow = await env.DB.prepare(
            'SELECT id, title, description, parcel_id, model_format, voxel_count, creator_name FROM sculptures WHERE id = ? AND hidden = 0 LIMIT 1'
          )
            .bind(sculptureParam)
            .first();
          if (sRow) {
            md = buildSculptureMarkdown({
              publicOrigin: discoveryOrigin,
              apiOrigin: discoveryApiOrigin,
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
          // fall back to home markdown
        }
      } else if (userParam && env?.DB) {
        try {
          const prof = await getPublicProfile(createResilientD1Adapter(env.DB), userParam);
          if (prof) {
            md = buildProfileMarkdown({
              publicOrigin: discoveryOrigin,
              apiOrigin: discoveryApiOrigin,
              profile: prof
            });
          }
        } catch {
          // fall back to home markdown
        }
      }

      if (!md) {
        let stats = null;
        let featuredLands = [];
        if (env?.DB) {
          try {
            const [lc, sc, topLands] = await Promise.all([
              env.DB.prepare('SELECT COUNT(*) AS cnt FROM land_parcels').first(),
              env.DB.prepare('SELECT COUNT(*) AS cnt FROM sculptures WHERE hidden = 0').first(),
              env.DB.prepare(
                'SELECT lp.parcel_id, lp.sculpture_count, pc.custom_name FROM land_parcels lp LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id ORDER BY lp.updated_at DESC LIMIT 10'
              ).all()
            ]);
            stats = { landCount: lc?.cnt || 0, sculptureCount: sc?.cnt || 0 };
            featuredLands = (topLands?.results || []).map((r) => ({
              parcelId: r.parcel_id,
              customName: r.custom_name || '',
              sculptureCount: Number(r.sculpture_count || 0)
            }));
          } catch {
            // optional stats
          }
        }
        md = buildHomeMarkdown({
          publicOrigin: discoveryOrigin,
          apiOrigin: discoveryApiOrigin,
          stats,
          featuredLands
        });
      }

      return makeGetOrHeadResponse(md, {
        method: request.method,
        headers: {
          'Content-Type': 'text/markdown; charset=utf-8',
          'x-markdown-tokens': String(estimateMarkdownTokens(md)),
          Vary: 'Accept',
          'Cache-Control': 'public, max-age=120',
          ...discoveryHeaders()
        }
      });
    }

    // Root index for API-only hosts (api.spray.land, workers.dev); frontend hosts serve the SPA
    if (isReadMethod && pathname === '/' && !frontendHost) {
      const body = JSON.stringify(
        {
          name: 'SPRAY.LAND Protocol Edge API',
          homepage: cfg.publicUrl || 'https://spray.land',
          agentReady: true,
          discovery: buildAiCatalogManifest({
            publicOrigin: discoveryOrigin,
            apiOrigin: discoveryApiOrigin
          }).resources
        },
        null,
        2
      );
      return makeGetOrHeadResponse(body, {
        method: request.method,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Vary: 'Accept',
          'Cache-Control': 'public, max-age=300',
          ...discoveryHeaders()
        }
      });
    }

    // WebSocket Pairing Gateway
    if (pathname === '/ws') {
      const id = env.PAIR_COORDINATOR.idFromName('global-hub');
      const stub = env.PAIR_COORDINATOR.get(id);
      return stub.fetch(request);
    }

    if (pathname === '/api/changelog' && (request.method === 'GET' || request.method === 'HEAD')) {
      const payload = {
        ok: true,
        url: 'https://new.spray.land',
        meta: getCatalogMetadata(),
        categories: WHATS_NEW_CATEGORIES,
        milestones: getAllProfileFeatureMilestones(),
        entries: getWhatsNewChangelogEntries()
      };
      return jsonResponse(payload, 200, request, {
        'Cache-Control': 'public, max-age=120'
      });
    }

    if (pathname === '/api/health') {
      try {
        await env.DB.prepare('SELECT 1 AS ok').first();
        return jsonResponse(
          { ok: true, db: 'connected', service: 'graffiland-worker', timestamp: new Date().toISOString() },
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ ok: false, error: err?.message || 'D1 check failed' }, 500, request);
      }
    }

    // Public Status Portal share crawler HTML & live 1200x630 PNG OG banners
    // Intercepts both `/share/status/*` and `/status/og/*.png` so `spray.land/status/` share cards
    // always reflect live D1 land/artwork counts, while falling through cleanly to static ASSETS on outage.
    const statusSharePngMatch = pathname.match(/^\/share\/status(?:\/([a-z]+))?\.png$/i);
    const statusShareHtmlMatch = !statusSharePngMatch && pathname.match(/^\/share\/status(?:\/([a-z]+))?\/?$/i);
    const statusStaticOgSectionMatch = pathname.match(
      /^\/status\/og\/(overview|network|models|features|stats|lands|backups)\.png$/i
    );
    const statusStaticOgModelMatch =
      !statusStaticOgSectionMatch && pathname.match(/^\/status\/og\/model-([a-z0-9-]+)\.png$/i);
    const isStaticStatusOgPng = Boolean(statusStaticOgSectionMatch || statusStaticOgModelMatch);
    if (
      isReadMethod &&
      (statusSharePngMatch || statusShareHtmlMatch || (isStaticStatusOgPng && env?.DB))
    ) {
      try {
        const isPng = Boolean(statusSharePngMatch || isStaticStatusOgPng);
        const sec = statusStaticOgModelMatch
          ? 'models'
          : normalizeStatusSection(
              statusStaticOgSectionMatch?.[1] ||
                statusSharePngMatch?.[1] ||
                statusShareHtmlMatch?.[1] ||
                'overview'
            );
        const sourceId = statusStaticOgModelMatch
          ? String(statusStaticOgModelMatch[1] || '').trim().toLowerCase()
          : String(url.searchParams.get('source') || '').trim().toLowerCase();
        const featureId = isStaticStatusOgPng
          ? ''
          : String(url.searchParams.get('feature') || '').trim().toLowerCase();
        const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
        const ogCacheKey = new Request(
          `${url.origin}/__internal_status_og_cache/v2?sec=${encodeURIComponent(sec)}&src=${encodeURIComponent(sourceId)}&feat=${encodeURIComponent(featureId)}&kind=${isPng ? 'png' : 'html'}`,
          { method: 'GET' }
        );
        if (edgeCache && url.searchParams.get('fresh') !== '1') {
          const hit = await edgeCache.match(ogCacheKey).catch(() => null);
          if (hit) return hit;
        }
        const snap = await buildPublicStatusSnapshot(createResilientD1Adapter(env.DB), {
          r2Bucket: env.MEDIA_BUCKET || null,
          publicOrigin: cfg.publicUrl || 'https://spray.land',
          apiOrigin: cfg.apiOrigin || 'https://api.spray.land',
          chainNetwork: cfg.network?.name || String(env.ROBINHOOD_NETWORK || 'testnet'),
          ipfsProvider: env.PINATA_JWT ? 'pinata' : 'local-cid'
        });
        const unknownStaticModel =
          Boolean(statusStaticOgModelMatch) &&
          !(snap.models?.sources || []).some((s) => String(s?.id || '').toLowerCase() === sourceId);
        if (!unknownStaticModel) {
          let outResp;
          if (isPng) {
            const itemKey = sec === 'models' ? sourceId : sec === 'features' ? featureId : '';
            const sig = computeStatusOgContentSig(snap, sec, itemKey);
            const png = await renderStatusOgPng(snap, {
              section: sec,
              sourceId,
              featureId,
              publicOrigin: cfg.publicUrl || 'https://spray.land',
              apiOrigin: cfg.apiOrigin || 'https://api.spray.land'
            });
            outResp = new Response(png, {
              status: 200,
              headers: {
                'content-type': 'image/png',
                'access-control-allow-origin': '*',
                'cache-control': 'public, max-age=120, stale-while-revalidate=600',
                'x-content-type-options': 'nosniff',
                'x-og-content-sig': sig,
                'x-og-source': 'live-status-d1'
              }
            });
          } else {
            const meta = buildStatusOgMetadata(snap, {
              section: sec,
              sourceId,
              featureId,
              publicOrigin: cfg.publicUrl || 'https://spray.land',
              apiOrigin: cfg.apiOrigin || 'https://api.spray.land'
            });
            outResp = new Response(buildStatusSharePageHtml(meta), {
              status: 200,
              headers: {
                'content-type': 'text/html; charset=utf-8',
                'cache-control': 'public, max-age=120, stale-while-revalidate=600'
              }
            });
          }
          if (edgeCache && outResp.status === 200) {
            ctx?.waitUntil?.(edgeCache.put(ogCacheKey, outResp.clone()).catch(() => {}));
          }
          return outResp;
        }
      } catch (err) {
        if (!isStaticStatusOgPng) {
          return jsonResponse({ error: err?.message || 'Status OG banner unavailable' }, 500, request);
        }
        // Outage-safe: fall through to pre-rendered static `/status/og/*.png` inside env.ASSETS
      }
    }

    // Public Status Portal API, Atom feed, SVG badges & LLM Markdown negotiation (zero-PII, cached 60s)
    const statusApiMatch = pathname.match(/^\/api\/public\/status(?:\/([a-z]+))?\/?$/i);
    const statusMdPageMatch = pathname.match(/^\/status(?:\/(network|models|features|stats|lands|backups))?\/?$/i);
    const isStatusFeed = pathname === '/status/feed.xml' || pathname === '/api/public/status/feed.xml';
    const statusBadgeMatch = pathname.match(
      /^\/(?:api\/public\/)?status\/badge(?:-(uptime|lands|artworks|models|backup))?\.svg$/i
    );
    const isStatusBadge = Boolean(statusBadgeMatch);
    const isStaticStatusBadgePath = isStatusBadge && pathname.startsWith('/status/');
    const badgeMetric = isStatusBadge
      ? String(statusBadgeMatch?.[1] || url.searchParams.get('metric') || 'status').toLowerCase()
      : String(url.searchParams.get('metric') || '').toLowerCase();
    const wantStatusPageMd =
      statusMdPageMatch &&
      isReadMethod &&
      wantsMarkdownResponse(request.headers.get('Accept') || '', url.searchParams.get('format') || '');

    if (
      isReadMethod &&
      (statusApiMatch ||
        isStatusFeed ||
        (isStatusBadge && (!isStaticStatusBadgePath || env?.DB)) ||
        wantStatusPageMd)
    ) {
      try {
        const sectionRaw = String(
          statusApiMatch?.[1] || statusMdPageMatch?.[1] || 'overview'
        ).toLowerCase();
        const allowedSections = new Set([
          'overview',
          'network',
          'models',
          'features',
          'stats',
          'lands',
          'backups',
          'history'
        ]);
        if (statusApiMatch?.[1] && !allowedSections.has(sectionRaw)) {
          return jsonResponse({ error: `Unknown status section "${sectionRaw}"` }, 404, request);
        }

        const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
        const cacheKey = new Request(
          `${url.origin}/__internal_status_cache/v1?sec=${sectionRaw}&feed=${isStatusFeed ? 1 : 0}&badge=${isStatusBadge ? 1 : 0}&metric=${encodeURIComponent(badgeMetric)}&md=${wantStatusPageMd || wantsMarkdownResponse(request.headers.get('Accept') || '', url.searchParams.get('format') || '') ? 1 : 0}`,
          { method: 'GET' }
        );
        if (edgeCache && url.searchParams.get('fresh') !== '1') {
          const hit = await edgeCache.match(cacheKey).catch(() => null);
          if (hit) return hit;
        }

        const snap = await buildPublicStatusSnapshot(createResilientD1Adapter(env.DB), {
          r2Bucket: env.MEDIA_BUCKET || null,
          publicOrigin: cfg.publicUrl || 'https://spray.land',
          apiOrigin: cfg.apiOrigin || 'https://api.spray.land',
          chainNetwork: cfg.network?.name || String(env.ROBINHOOD_NETWORK || 'testnet'),
          ipfsProvider: env.PINATA_JWT ? 'pinata' : 'local-cid'
        });

        let outResp;
        const linkHdr = buildDiscoveryLinkHeader({
          publicOrigin: cfg.publicUrl || 'https://spray.land',
          apiOrigin: cfg.apiOrigin || 'https://api.spray.land'
        });

        if (isStatusFeed) {
          outResp = new Response(renderStatusAtomFeed(snap), {
            status: 200,
            headers: {
              'content-type': 'application/atom+xml; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=120, stale-while-revalidate=600',
              link: linkHdr
            }
          });
        } else if (isStatusBadge) {
          let badgeOpts = {
            label: 'SPRAY.LAND',
            value: snap.overview.overallStatus,
            tone:
              snap.overview.overallStatus === 'outage'
                ? 'outage'
                : snap.overview.overallStatus === 'degraded'
                ? 'warn'
                : 'ok'
          };
          if (badgeMetric === 'uptime') {
            badgeOpts = { label: 'uptime 90d', value: `${snap.overview.uptime90dPct}%`, tone: 'ok' };
          } else if (badgeMetric === 'lands') {
            badgeOpts = { label: 'virtual lands', value: `${snap.stats.lands}`, tone: 'ok' };
          } else if (badgeMetric === 'artworks') {
            badgeOpts = { label: '3D artworks', value: `${snap.stats.activeSculptures}`, tone: 'pink' };
          } else if (badgeMetric === 'models') {
            badgeOpts = {
              label: '3D models',
              value: `${snap.models.totalAssetsIndexed.toLocaleString('en-US')}`,
              tone: 'ok'
            };
          } else if (badgeMetric === 'backup') {
            const bkHealth = String(snap.backups?.health || 'ready');
            badgeOpts = {
              label: 'DR backup',
              value: bkHealth === 'healthy' ? 'verified' : bkHealth.replace(/_/g, ' '),
              tone: bkHealth === 'healthy' ? 'ok' : 'warn'
            };
          }
          outResp = new Response(renderStatusBadgeSvg(badgeOpts), {
            status: 200,
            headers: {
              'content-type': 'image/svg+xml; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=120, stale-while-revalidate=600',
              'x-content-type-options': 'nosniff',
              'x-status-source': 'live-status-d1'
            }
          });
        } else if (
          wantStatusPageMd ||
          wantsMarkdownResponse(request.headers.get('Accept') || '', url.searchParams.get('format') || '')
        ) {
          const md = renderStatusMarkdown(snap, sectionRaw === 'history' ? 'network' : sectionRaw);
          outResp = new Response(md, {
            status: 200,
            headers: {
              'content-type': 'text/markdown; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
              'x-markdown-tokens': String(estimateMarkdownTokens(md)),
              'content-signal': 'search=yes, ai-input=yes, ai-train=no',
              link: linkHdr,
              vary: 'Accept'
            }
          });
        } else {
          const sectionPayload =
            sectionRaw === 'overview'
              ? snap
              : sectionRaw === 'lands'
              ? { schemaVersion: snap.schemaVersion, generatedAt: snap.generatedAt, landsArchive: snap.landsArchive }
              : sectionRaw === 'history'
              ? {
                  schemaVersion: snap.schemaVersion,
                  generatedAt: snap.generatedAt,
                  uptime90dPct: snap.overview.uptime90dPct,
                  uptimeDays90: snap.network.uptimeDays90,
                  latencySeries: snap.network.latencySeries,
                  weeklyGrowth: snap.stats.weeklyGrowth
                }
              : {
                  schemaVersion: snap.schemaVersion,
                  generatedAt: snap.generatedAt,
                  overview: snap.overview,
                  [sectionRaw]: snap[sectionRaw]
                };
          outResp = new Response(`${JSON.stringify(sectionPayload)}\n`, {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300',
              'content-signal': 'search=yes, ai-input=yes, ai-train=no',
              link: linkHdr,
              vary: 'Accept'
            }
          });
        }

        if (edgeCache && outResp.status === 200) {
          ctx?.waitUntil?.(edgeCache.put(cacheKey, outResp.clone()).catch(() => {}));
        }
        return outResp;
      } catch (err) {
        if (!isStaticStatusBadgePath) {
          return jsonResponse({ error: err?.message || 'Status snapshot unavailable' }, 500, request);
        }
        // Outage-safe: fall through to pre-rendered static `/status/badge*.svg` inside env.ASSETS
      }
    }

    if (pathname === '/api/activity' && request.method === 'GET') {
      try {
        const limit = Math.max(1, Math.min(40, Number(url.searchParams.get('limit')) || 25));
        const actions = await queryPublicActivityFeed(createResilientD1Adapter(env.DB), { limit });
        return jsonResponse(
          { ok: true, actions, fetchedAt: new Date().toISOString() },
          200,
          request,
          { 'Cache-Control': 'public, max-age=10' }
        );
      } catch (err) {
        return jsonResponse(
          { ok: false, actions: [], error: err?.message || 'Activity feed failed' },
          500,
          request
        );
      }
    }

    if (pathname === '/api/config') {
      const rawCountry = String(
        request.cf?.country || request.headers.get('cf-ipcountry') || ''
      )
        .trim()
        .toUpperCase();
      const visitorCountry =
        /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX' && rawCountry !== 'T1'
          ? rawCountry
          : null;
      return jsonResponse(
        {
          googleClientId: cfg.googleClientId || null,
          allowDevGoogleAuth: cfg.allowDevGoogleAuth,
          policy: POLICY,
          feeBreakdown: TRANSACTION_FEES,
          stewardDefaults: STEWARD_DEFAULTS,
          chain: {
            network: cfg.network,
            contractAddress: cfg.contractAddress,
            liveReady: cfg.liveChainReady,
            relayerAddress: cfg.relayerAddress,
            royaltyReceiver: cfg.royaltyReceiver,
            resaleFeeBps: cfg.resaleFeeBps,
            resaleFeePercent: cfg.resaleFeePercent
          },
          ipfsProvider: env.PINATA_JWT ? 'pinata' : 'cloudflare-cid',
          googleMapsSearchEnabled: Boolean(String(env.GOOGLE_MAPS_API_KEY || '').trim()),
          turnstileSiteKey: resolveTurnstileConfig(env).enabled
            ? resolveTurnstileConfig(env).siteKey
            : '',
          daoTreasuryConfigured: Boolean(String(env?.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '').trim()),
          visitorCountry
        },
        200,
        request
      );
    }

    // EIP-7572 / OpenSea Collection Metadata
    if (pathname === '/api/contract/metadata.json' && request.method === 'GET') {
      return jsonResponse(
        buildContractMetadata({
          publicUrl: cfg.publicUrl,
          apiOrigin: url.origin,
          royaltyBps: cfg.resaleFeeBps,
          royaltyReceiver: cfg.royaltyReceiver,
          contractAddress: cfg.contractAddress,
          chain: cfg.network
        }),
        200,
        request
      );
    }

    // ERC-721 Token ID Metadata endpoint
    const tokenMetaMatch = pathname.match(/^\/api\/tokens\/([^/]+)\.json$/);
    if (tokenMetaMatch && request.method === 'GET') {
      const tokenId = decodeURIComponent(tokenMetaMatch[1]);
      const row = await env.DB.prepare(
        'SELECT * FROM sculptures WHERE token_id = ? AND hidden = 0 ORDER BY created_at DESC LIMIT 1'
      )
        .bind(tokenId)
        .first();
      if (!row) return jsonResponse({ error: 'Token not found' }, 404, request);
      return jsonResponse(
        formatMarketplaceTokenMetadata(row, { apiOrigin: url.origin, publicUrl: cfg.publicUrl }),
        200,
        request
      );
    }

    const d1Adapter = createResilientD1Adapter(env.DB, {
      env,
      publicOrigin: cfg.publicUrl || 'https://spray.land',
      waitUntil: (p) => ctx?.waitUntil?.(p)
    });
    d1Adapter.readModelBytesByCid = async (cid) => {
      if (!cid) return null;
      if (env.MEDIA_BUCKET) {
        const r2Model = await getModelBinaryFromMedia(env, cid).catch(() => null);
        if (r2Model?.bytes && r2Model.bytes.length > 0) return r2Model.bytes;
      }
      if (env.IPFS_KV) {
        const { value } = await env.IPFS_KV.getWithMetadata(`cid:${cid}`).catch(() => ({ value: null }));
        if (value) return b64ToModelBytes(value);
      }
      return null;
    };
    d1Adapter.readCatalogEmojiGlb = async (emojiId) => {
      if (!emojiId || !env.MEDIA_BUCKET) return null;
      const r2Emoji = await getCatalogEmojiGlbFromMedia(env, emojiId).catch(() => null);
      return r2Emoji?.bytes && r2Emoji.bytes.length > 0 ? r2Emoji.bytes : null;
    };
    d1Adapter.writeCatalogEmojiGlb = (emojiId, bytes) => {
      if (!emojiId || !env.MEDIA_BUCKET || !(bytes instanceof Uint8Array) || bytes.length === 0) {
        return;
      }
      const p = putCatalogEmojiGlbToMedia(env, { emojiId, bytes }).catch(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(p);
      }
    };
    const stagedBlobStore = createWorkerStagedBlobStore(env);
    const abuseSecret = String(env.ABUSE_GUARD_SECRET || cfg.sessionSecret || '');
    const abusePowDifficultyOverride = Number(env.ABUSE_POW_DIFFICULTY_OVERRIDE || 0);

    const guardWorkerWrite = (scope, opts = {}) =>
      enforceAbuseGuard(d1Adapter, {
        scope,
        user: opts.user || null,
        req: request,
        resourceKey: opts.resourceKey || '',
        duplicatePayload: opts.duplicatePayload || null,
        secret: abuseSecret,
        env,
        powDifficultyOverride: abusePowDifficultyOverride
      });

    const workerErrorResponse = (err, fallbackMsg = 'Request failed', defaultStatus = 400) => {
      if (err?.statusCode === 503 || isTransientD1OverloadError(err)) {
        const busyErr = err?.statusCode === 503 ? err : createFriendlyD1BusyError(err);
        return jsonResponse(
          {
            error: busyErr.message || 'Briefly busy — syncing updates automatically.',
            ...(busyErr?.extra || { code: 'DB_BUSY', retryable: true })
          },
          503,
          request,
          { 'Retry-After': '2' }
        );
      }
      const retryAfter = Number(err?.retryAfterSec || err?.extra?.retryAfterSec || 0);
      const extraHeaders = retryAfter > 0 ? { 'Retry-After': String(Math.ceil(retryAfter)) } : {};
      return jsonResponse(
        { error: err?.message || fallbackMsg, ...(err?.extra || {}) },
        err?.statusCode || defaultStatus,
        request,
        extraHeaders
      );
    };

    const workerWriteError = async (err, fallbackMsg = 'Request failed', { user = null, scope = 'api' } = {}) => {
      if (err?.statusCode === 503 || isTransientD1OverloadError(err)) {
        return workerErrorResponse(err, fallbackMsg, 503);
      }
      if (err?.extra?.policyViolation) {
        await recordPolicyViolationStrike(d1Adapter, {
          user,
          req: request,
          scope,
          reason: err.message || fallbackMsg,
          secret: abuseSecret,
          env
        }).catch(() => {});
      }
      return workerErrorResponse(err, fallbackMsg, 400);
    };

    // Agent Sculpture Handoff Spec & Location-Anchored Session Routes
    if (pathname === '/api/agent/spec' && request.method === 'GET') {
      return jsonResponse(buildAgentSpec(url.origin), 200, request);
    }

    if (pathname === '/api/agent/sessions' && request.method === 'POST') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        await guardWorkerWrite('auth_anon', { user: caller });
        const body = await request.json().catch(() => ({}));
        const out = await createAgentSession(d1Adapter, {
          callerUser: caller,
          location: body?.location,
          apiOrigin: url.origin
        });
        return jsonResponse(out, 201, request);
      } catch (err) {
        return workerWriteError(err, 'Failed to create agent session', { scope: 'auth_anon' });
      }
    }

    const agentSubmitMatch = pathname.match(/^\/api\/agent\/sessions\/([^/]+)\/sculpture$/);
    if (agentSubmitMatch && request.method === 'POST') {
      try {
        await guardWorkerWrite('auth_anon', { user: null });
        const code = decodeURIComponent(agentSubmitMatch[1]);
        const body = await request.json().catch(() => ({}));
        const out = await submitAgentSculpture(d1Adapter, {
          code,
          body,
          apiOrigin: url.origin
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Failed to stage agent sculpture', { scope: 'auth_anon' });
      }
    }

    const agentGetMatch = pathname.match(/^\/api\/agent\/sessions\/([^/]+)$/);
    if (agentGetMatch && request.method === 'GET') {
      try {
        const code = decodeURIComponent(agentGetMatch[1]);
        const out = await getAgentSession(d1Adapter, { code, apiOrigin: url.origin });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Failed to fetch agent session' },
          err?.statusCode || 400,
          request
        );
      }
    }

    // Google Login
    if (pathname === '/api/auth/google' && request.method === 'POST') {
      try {
        try {
          await guardWorkerWrite('auth_anon', { user: null });
        } catch (guardErr) {
          // Never block brand-new account creation or sign-in due to transient D1 write
          // contention from concurrent 3D placements; still enforce real 429/428/403 limits.
          if (!(guardErr?.statusCode === 503 || isTransientD1OverloadError(guardErr))) {
            throw guardErr;
          }
        }
        const body = await request.json().catch(() => ({}));
        const profile = await verifyGooglePayload(body, cfg);
        const now = new Date().toISOString();
        const isAdmin = await computeEffectiveIsAdminFlag(
          d1Adapter,
          profile.sub,
          profile.email,
          cfg.adminEmails
        ).catch(() => (cfg.adminEmails.includes(String(profile.email || '').toLowerCase()) ? 1 : 0));

        const authDb = createResilientD1Adapter(env.DB, d1Adapter._pushCtx, {
          readRetries: 4,
          readBaseDelayMs: 110,
          writeRetries: 4,
          writeBaseDelayMs: 130
        });
        let userRow = await authDb.get('SELECT * FROM users WHERE id = ?', [profile.sub]);
        if (userRow) {
          let userNumber = Number(userRow.user_number || 0);
          if (userNumber <= 0) {
            const maxRow = await authDb.get('SELECT COALESCE(MAX(user_number), 0) AS max_num FROM users');
            userNumber = Number(maxRow?.max_num || 0) + 1;
          }
          await authDb.run(
            'UPDATE users SET email = ?, name = ?, picture = ?, user_number = ?, is_admin = ?, last_login_at = ? WHERE id = ?',
            [profile.email, profile.name, profile.picture, userNumber, isAdmin, now, profile.sub]
          );
          userRow = {
            ...userRow,
            email: profile.email,
            name: profile.name,
            picture: profile.picture,
            user_number: userNumber,
            is_admin: isAdmin,
            last_login_at: now
          };
        } else {
          const wallet = ethers.Wallet.createRandom();
          const encryptedJson = await encryptWalletPrivateKey(wallet.privateKey, cfg.walletEncryptionKey);
          const maxRow = await authDb.get('SELECT COALESCE(MAX(user_number), 0) AS max_num FROM users');
          const nextUserNumber = Number(maxRow?.max_num || 0) + 1;
          await authDb.run(
            `INSERT INTO users (
              id, email, name, picture, user_number, wallet_address, encrypted_wallet_json,
              custom_payout_address, is_admin, created_at, last_login_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)`,
            [
              profile.sub,
              profile.email,
              profile.name,
              profile.picture,
              nextUserNumber,
              wallet.address,
              encryptedJson,
              isAdmin,
              now,
              now
            ]
          );
          userRow = {
            id: profile.sub,
            email: profile.email,
            name: profile.name,
            username: '',
            bio: '',
            picture: profile.picture,
            avatar_image: '',
            header_image: '',
            profile_public: 1,
            show_agent_names: 0,
            show_activities_menu: 0,
            show_governance_menu: 0,
            user_number: nextUserNumber,
            wallet_address: wallet.address,
            encrypted_wallet_json: encryptedJson,
            custom_payout_address: '',
            is_admin: isAdmin,
            created_at: now,
            last_login_at: now
          };
        }
        const token = await signJwt(
          { sub: userRow.id, email: userRow.email, isAdmin: Boolean(userRow.is_admin) },
          cfg.sessionSecret
        );
        ctx?.waitUntil?.(
          recordUserActionEvent(d1Adapter, {
            userId: userRow.id,
            actorLabel: userRow.username ? `@${userRow.username}` : userRow.name || 'Creator',
            actorType: 'user',
            action: 'auth.google_login',
            category: 'auth',
            status: 'ok',
            country: String(request.cf?.country || ''),
            cfColo: String(request.cf?.colo || '')
          })
        );
        return jsonResponse({ token, user: sanitizeUser(userRow) }, 200, request);
      } catch (err) {
        if (err?.statusCode === 429 || err?.statusCode === 428) {
          return workerWriteError(err, 'Too many sign-in attempts', { scope: 'auth_anon' });
        }
        if (err?.statusCode === 503 || isTransientD1OverloadError(err)) {
          return workerErrorResponse(err, 'Sign-in briefly busy', 503);
        }
        return jsonResponse({ error: err.message || 'Google login failed' }, 401, request);
      }
    }

    if (pathname === '/api/auth/me' && request.method === 'GET') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const rbac = await resolveUserAdminRoles(d1Adapter, user, cfg).catch(() => null);
        const sanitized = sanitizeUser(user);
        if (rbac) {
          sanitized.isAdmin = Boolean(sanitized.isAdmin || rbac.isAdmin);
          if (rbac.roles.length > 0) sanitized.adminRoles = rbac.roles;
        }
        return jsonResponse({ user: sanitized }, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to verify session', 503);
      }
    }

    // User Profiles: username availability validation, profile update (username + bio), and public profiles
    if (pathname === '/api/profile/check-username' && request.method === 'GET') {
      try {
        // Extract excludeUserId directly from the signed JWT in memory — ZERO extra D1 queries!
        let excludeUserId = '';
        const authHdr = request.headers.get('Authorization') || '';
        const bearer = authHdr.startsWith('Bearer ') ? authHdr.slice(7).trim() : '';
        if (bearer) {
          const decoded = await verifyJwt(bearer, cfg.sessionSecret).catch(() => null);
          if (decoded?.sub) excludeUserId = String(decoded.sub);
        }
        const checkDb = createResilientD1Adapter(env.DB, d1Adapter._pushCtx, {
          readRetries: 4,
          readBaseDelayMs: 90,
          writeRetries: 1,
          writeBaseDelayMs: 90
        });
        const result = await checkUsernameAvailability(checkDb, {
          username: String(url.searchParams.get('username') || ''),
          excludeUserId
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Username check failed', 400);
      }
    }

    if (pathname === '/api/profile/me' && request.method === 'GET') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const reqOrigin = request.headers.get('Origin') || url.origin;
        const fastProfileDb = createResilientD1Adapter(env.DB, d1Adapter._pushCtx, {
          readRetries: 1,
          readBaseDelayMs: 80,
          writeRetries: 1,
          writeBaseDelayMs: 80
        });
        const [pub, mintStatus] = await Promise.all([
          getPublicProfile(fastProfileDb, {
            identifier: user.id,
            origin: reqOrigin,
            pathname: '/',
            viewerUserId: user.id
          }).catch((pubErr) => {
            if (pubErr?.statusCode === 503 || isTransientD1OverloadError(pubErr)) {
              return buildMinimalOwnerProfilePayload(user, { origin: reqOrigin, pathname: '/' });
            }
            throw pubErr;
          }),
          getUserMintCapacityStatus(fastProfileDb, user.id).catch(() => null)
        ]);
        return jsonResponse({ user: sanitizeUser(user), ...pub, mintStatus }, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to load profile', 400);
      }
    }

    if (pathname === '/api/profile/tried-features' && request.method === 'POST') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const body = await request.json().catch(() => ({}));
        const result = await recordUserTriedFeatures(d1Adapter, {
          userSub: user.id,
          featureId: typeof body?.featureId === 'string' ? body.featureId : '',
          featureIds: Array.isArray(body?.featureIds) ? body.featureIds : [],
          source: typeof body?.source === 'string' ? body.source : 'whats_new'
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to save tried features', 400);
      }
    }

    if (pathname === '/api/profile/share-history' && request.method === 'GET') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const items = await listUserShareHistory(d1Adapter, user.id);
        return jsonResponse({ ok: true, items }, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to load share history', 400);
      }
    }

    if (pathname === '/api/profile/share-history' && request.method === 'POST') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const body = await request.json().catch(() => ({}));
        const result = await upsertUserShareHistory(d1Adapter, {
          userSub: user.id,
          item: body?.item && typeof body.item === 'object' ? body.item : null,
          items: Array.isArray(body?.items) ? body.items : []
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to sync share history', 400);
      }
    }

    if (pathname === '/api/profile/share-history' && request.method === 'DELETE') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const id = url.searchParams.get('id') || '';
        const result = await deleteUserShareHistory(d1Adapter, {
          userSub: user.id,
          id
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to clear share history', 400);
      }
    }

    if (pathname === '/api/profiles/search' && request.method === 'GET') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const result = await searchPublicAccounts(d1Adapter, {
          query: String(url.searchParams.get('q') || ''),
          parcelId: String(url.searchParams.get('parcelId') || ''),
          excludeUserId: url.searchParams.get('includeSelf') === '1' ? '' : user.id,
          limit: Number(url.searchParams.get('limit') || 12)
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Could not search public accounts', 400);
      }
    }

    const publicStarredMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/starred-lands$/);
    if (publicStarredMatch && request.method === 'GET') {
      try {
        const viewer = await getAuthUser(request, env, cfg).catch(() => null);
        const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land');
        const result = await listPublicStarredLandsByHandle(d1Adapter, {
          identifier: decodeURIComponent(publicStarredMatch[1] || ''),
          viewerUserId: viewer?.id || '',
          origin: publicOrigin
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to load starred lands', 400);
      }
    }

    if (pathname === '/api/profile/starred-lands' && request.method === 'GET') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land');
        const items = await listUserStarredLands(d1Adapter, user.id, { origin: publicOrigin });
        return jsonResponse(
          { ok: true, items, parcelIds: items.map((i) => i.parcelId), count: items.length },
          200,
          request
        );
      } catch (err) {
        return workerErrorResponse(err, 'Failed to load starred lands', 400);
      }
    }

    if (pathname === '/api/profile/starred-lands' && request.method === 'POST') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        await guardWorkerWrite('profile_update', { user });
        const body = await request.json().catch(() => ({}));
        const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land');
        const result = await starUserLand(d1Adapter, {
          userSub: user.id,
          parcelId: body?.parcelId || body?.parcel_id || '',
          note: body?.note,
          source: body?.source || 'ui',
          origin: publicOrigin
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to star land', 400);
      }
    }

    if (pathname === '/api/profile/starred-lands' && request.method === 'PUT') {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        await guardWorkerWrite('profile_update', { user });
        const body = await request.json().catch(() => ({}));
        const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land');
        const result = await replaceUserStarredLands(d1Adapter, {
          userSub: user.id,
          items: body?.items,
          source: body?.source || 'ui',
          origin: publicOrigin
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to update starred lands', 400);
      }
    }

    const starredItemMatch =
      pathname.match(/^\/api\/profile\/starred-lands\/([^/]+)$/) ||
      pathname.match(/^\/api\/lands\/([^/]+)\/star$/);
    if (
      (starredItemMatch && ['POST', 'PATCH', 'DELETE'].includes(request.method)) ||
      (pathname === '/api/profile/starred-lands' && request.method === 'DELETE')
    ) {
      try {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        await guardWorkerWrite('profile_update', { user });
        const parcelId = starredItemMatch
          ? decodeURIComponent(starredItemMatch[1] || '')
          : url.searchParams.get('parcelId') || '';
        const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land');
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          const result = await starUserLand(d1Adapter, {
            userSub: user.id,
            parcelId,
            note: body?.note,
            source: body?.source || 'ui',
            origin: publicOrigin
          });
          return jsonResponse(result, 200, request);
        }
        if (request.method === 'PATCH') {
          const body = await request.json().catch(() => ({}));
          const result = await updateUserStarredLand(d1Adapter, {
            userSub: user.id,
            parcelId,
            note: body?.note ?? '',
            origin: publicOrigin
          });
          return jsonResponse(result, 200, request);
        }
        const result = await unstarUserLand(d1Adapter, {
          userSub: user.id,
          parcelId,
          origin: publicOrigin
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Failed to update starred land', 400);
      }
    }

    if (pathname === '/api/profile' && (request.method === 'PATCH' || request.method === 'POST')) {
      let user = null;
      try {
        user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        try {
          await guardWorkerWrite('profile_update', { user });
        } catch (guardErr) {
          // Never block a signed-in user's own profile update due to transient D1 write contention
          // from concurrent land updates; still enforce all real 429/428/403 abuse limits.
          if (!(guardErr?.statusCode === 503 || isTransientD1OverloadError(guardErr))) {
            throw guardErr;
          }
        }
        const body = await request.json().catch(() => ({}));
        let nextAvatar = body?.avatarImage;
        let nextHeader = body?.headerImage;
        const hasInlineAvatar =
          typeof nextAvatar === 'string' && nextAvatar.trim().startsWith('data:image/');
        const hasInlineHeader =
          typeof nextHeader === 'string' && nextHeader.trim().startsWith('data:image/');
        if (hasInlineAvatar || hasInlineHeader) {
          try {
            await guardWorkerWrite('media_upload', { user });
          } catch (mediaGuardErr) {
            if (!(mediaGuardErr?.statusCode === 503 || isTransientD1OverloadError(mediaGuardErr))) {
              throw mediaGuardErr;
            }
          }
        }
        if (env.MEDIA_BUCKET && hasInlineAvatar) {
          const chk = validateProfileImage(nextAvatar, { kind: 'avatar' });
          if (chk.ok) {
            const dedupe = await checkOrRecordMediaUploadDedupe(d1Adapter, {
              actorKey: `user:${user.id}`,
              scope: 'avatar',
              content: chk.value
            }).catch(() => ({ deduplicated: false, storageUrl: '', contentSha256: '' }));
            if (dedupe.deduplicated && dedupe.storageUrl) {
              nextAvatar = dedupe.storageUrl;
            } else {
              const off = await offloadDataUrlToR2(env, {
                dataUrl: chk.value,
                prefix: 'profiles',
                id: `av-${user.id}`,
                origin: url.origin
              }).catch(() => ({ offloaded: false }));
              if (off.offloaded && off.url) {
                nextAvatar = off.url;
                if (dedupe.contentSha256) {
                  await d1Adapter
                    .run(
                      'UPDATE media_upload_hashes SET storage_url = ? WHERE actor_key = ? AND scope = ? AND content_sha256 = ?',
                      [off.url, `user:${user.id}`, 'avatar', dedupe.contentSha256]
                    )
                    .catch(() => {});
                }
              }
            }
          }
        }
        if (env.MEDIA_BUCKET && hasInlineHeader) {
          const chk = validateProfileImage(nextHeader, { kind: 'header' });
          if (chk.ok) {
            const dedupe = await checkOrRecordMediaUploadDedupe(d1Adapter, {
              actorKey: `user:${user.id}`,
              scope: 'header',
              content: chk.value
            }).catch(() => ({ deduplicated: false, storageUrl: '', contentSha256: '' }));
            if (dedupe.deduplicated && dedupe.storageUrl) {
              nextHeader = dedupe.storageUrl;
            } else {
              const off = await offloadDataUrlToR2(env, {
                dataUrl: chk.value,
                prefix: 'profiles',
                id: `hdr-${user.id}`,
                origin: url.origin
              }).catch(() => ({ offloaded: false }));
              if (off.offloaded && off.url) {
                nextHeader = off.url;
                if (dedupe.contentSha256) {
                  await d1Adapter
                    .run(
                      'UPDATE media_upload_hashes SET storage_url = ? WHERE actor_key = ? AND scope = ? AND content_sha256 = ?',
                      [off.url, `user:${user.id}`, 'header', dedupe.contentSha256]
                    )
                    .catch(() => {});
                }
              }
            }
          }
        }
        const updated = await updateUserProfile(d1Adapter, {
          user,
          username: body?.username,
          bio: body?.bio,
          avatarImage: nextAvatar,
          headerImage: nextHeader,
          profilePublic:
            typeof body?.profilePublic === 'boolean' ? body.profilePublic : undefined,
          showAgentNames:
            typeof body?.showAgentNames === 'boolean' ? body.showAgentNames : undefined,
          showActivitiesMenu:
            typeof body?.showActivitiesMenu === 'boolean' ? body.showActivitiesMenu : undefined,
          showGovernanceMenu:
            typeof body?.showGovernanceMenu === 'boolean' ? body.showGovernanceMenu : undefined,
          env
        });
        const reqOrigin = request.headers.get('Origin') || url.origin;
        const fastProfileDb = createResilientD1Adapter(env.DB, d1Adapter._pushCtx, {
          readRetries: 1,
          readBaseDelayMs: 80,
          writeRetries: 1,
          writeBaseDelayMs: 80
        });
        const [pub, mintStatus] = await Promise.all([
          getPublicProfile(fastProfileDb, {
            identifier: updated.id,
            origin: reqOrigin,
            pathname: '/',
            viewerUserId: updated.id
          }).catch(() =>
            buildMinimalOwnerProfilePayload(updated, { origin: reqOrigin, pathname: '/' })
          ),
          getUserMintCapacityStatus(fastProfileDb, updated.id).catch(() => null)
        ]);
        return jsonResponse({ user: sanitizeUser(updated), ...pub, mintStatus }, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Failed to save profile', { user, scope: 'profile_update' });
      }
    }

    const publicProfileMatch = pathname.match(/^\/api\/profiles\/([^/]+)$/);
    if (publicProfileMatch && request.method === 'GET') {
      try {
        const viewer = await getAuthUser(request, env, cfg).catch(() => null);
        const handle = decodeURIComponent(publicProfileMatch[1]);
        const pub = await getPublicProfile(d1Adapter, {
          identifier: handle,
          origin: request.headers.get('Origin') || url.origin,
          pathname: '/',
          viewerUserId: viewer?.id || ''
        });
        return jsonResponse(pub, 200, request);
      } catch (err) {
        return workerErrorResponse(err, 'Profile not found', 404);
      }
    }

    // Cloud Saved Drafts (Auto-Saved & Named WIP Sculptures)
    if (pathname === '/api/drafts') {
      let user = null;
      try {
        user = await getAuthUser(request, env, cfg);
        if (request.method === 'GET') {
          return jsonResponse(await listUserDrafts(d1Adapter, { user }), 200, request);
        }
        if (request.method === 'POST') {
          if (user) {
            await guardWorkerWrite('draft_save', { user });
          }
          const body = await request.json().catch(() => ({}));
          let nextBody = body;
          if (
            env.MEDIA_BUCKET &&
            typeof body?.previewDataUrl === 'string' &&
            body.previewDataUrl.startsWith('data:image/')
          ) {
            const off = await offloadDataUrlToR2(env, {
              dataUrl: body.previewDataUrl,
              prefix: 'previews',
              id: `draft-${body.id || user.id}`,
              origin: url.origin
            }).catch(() => ({ offloaded: false }));
            if (off.offloaded && off.url) {
              nextBody = { ...body, previewDataUrl: off.url };
            }
          }
          return jsonResponse(await saveUserDraft(d1Adapter, { user, body: nextBody }), 200, request);
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return workerWriteError(err, 'Draft request failed', { user, scope: 'draft_save' });
      }
    }

    const draftMatch = pathname.match(/^\/api\/drafts\/([^/]+)$/);
    if (draftMatch) {
      try {
        const draftId = decodeURIComponent(draftMatch[1]);
        const user = await getAuthUser(request, env, cfg);
        if (request.method === 'GET') {
          return jsonResponse(await getUserDraft(d1Adapter, { draftId, user }), 200, request);
        }
        if (request.method === 'DELETE') {
          return jsonResponse(await deleteUserDraft(d1Adapter, { draftId, user }), 200, request);
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Draft request failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/wallet/payout' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      const body = await request.json().catch(() => ({}));
      const raw = String(body?.address || '').trim();
      if (raw && !ethers.isAddress(raw)) {
        return jsonResponse({ error: 'Invalid EVM wallet address.' }, 400, request);
      }
      const normalized = raw ? ethers.getAddress(raw) : '';
      const isEmbedded =
        normalized && String(user.wallet_address || '').toLowerCase() === normalized.toLowerCase();
      if (normalized && !isEmbedded) {
        // The payout address doubles as an ownership identity (land + sculpture checks), so
        // require proof of control and refuse addresses already linked to another account.
        let verifiedProof;
        try {
          verifiedProof = verifyPayoutLinkSignature({
            userId: user.id,
            address: normalized,
            issuedAt: body?.issuedAt,
            signature: body?.signature
          });
        } catch (err) {
          return jsonResponse({ error: err.message }, err?.statusCode || 400, request);
        }
        const taken = await env.DB.prepare(
          'SELECT id FROM users WHERE id != ? AND (LOWER(wallet_address) = ? OR LOWER(custom_payout_address) = ?) LIMIT 1'
        )
          .bind(user.id, normalized.toLowerCase(), normalized.toLowerCase())
          .first();
        if (taken) {
          return jsonResponse(
            { error: 'That wallet address is already linked to another SPRAY.LAND account.' },
            409,
            request
          );
        }
        await env.DB.prepare(
          `INSERT INTO payout_address_proofs (user_id, address, message, signature, verified_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             address = excluded.address,
             message = excluded.message,
             signature = excluded.signature,
             verified_at = excluded.verified_at`
        )
          .bind(
            user.id,
            normalized,
            verifiedProof.message,
            String(body?.signature || '').trim(),
            new Date().toISOString()
          )
          .run();
      } else {
        await env.DB.prepare('DELETE FROM payout_address_proofs WHERE user_id = ?')
          .bind(user.id)
          .run();
      }
      await env.DB.prepare('UPDATE users SET custom_payout_address = ? WHERE id = ?')
        .bind(normalized, user.id)
        .run();
      const updated = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.id).first();
      return jsonResponse({ user: sanitizeUser(updated) }, 200, request);
    }

    if (pathname === '/api/wallet/export' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      return jsonResponse(
        {
          error: 'Hardware Passkey verification is required to export your embedded wallet key.',
          code: 'PASSKEY_REQUIRED'
        },
        403,
        request
      );
    }

    if (pathname === '/api/wallet/export/challenge' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        await checkRateLimit(d1Adapter, {
          scope: 'wallet_export',
          key: user.id,
          windowSec: 300,
          maxRequests: 30
        });
        const options = await issuePasskeyAssertionOptions(d1Adapter, {
          user,
          purpose: 'wallet_export',
          rpId: resolveWorkerRpId(request, url, cfg)
        });
        return jsonResponse(options, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Passkey challenge failed', ...(err?.extra || {}) },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/wallet/export' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        await checkRateLimit(d1Adapter, {
          scope: 'wallet_export',
          key: user.id,
          windowSec: 300,
          maxRequests: 30
        });
        const body = await request.json().catch(() => ({}));
        const allowedOrigins = resolveTrustedWebAuthnOrigins(request, cfg);
        await verifyAndConsumePasskeyAssertionChallenge(d1Adapter, {
          user,
          challenge: body?.challenge,
          assertion: body?.assertion,
          purpose: 'wallet_export',
          expectedRpId: resolveWorkerRpId(request, url, cfg),
          allowedOrigins
        });
        const privateKey = await decryptWalletPrivateKey(
          user.encrypted_wallet_json,
          cfg.walletEncryptionKey
        );
        return new Response(JSON.stringify({ walletAddress: user.wallet_address, privateKey }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            ...corsHeaders(request)
          }
        });
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Failed to export embedded wallet', ...(err?.extra || {}) },
          err?.statusCode || 500,
          request
        );
      }
    }

    const WORKER_SCULPTURE_SELECT_SQL = buildSculptureSelectSql({ includeVoxels: true });
    const WORKER_SCULPTURE_SELECT_FALLBACK_SQL = buildSculptureSelectSql({
      includeVoxels: true,
      includeExtendedAttribution: false
    });
    const getWorkerSculptureRow = async (whereSql, ...bindParams) => {
      try {
        return await env.DB.prepare(`${WORKER_SCULPTURE_SELECT_SQL} WHERE ${whereSql}`)
          .bind(...bindParams)
          .first();
      } catch (err) {
        if (!/no such column/i.test(String(err?.message || ''))) throw err;
        return await env.DB.prepare(`${WORKER_SCULPTURE_SELECT_FALLBACK_SQL} WHERE ${whereSql}`)
          .bind(...bindParams)
          .first();
      }
    };

    // List public sculptures (supports optional `bbox=west,south,east,north`, `limit`, `offset`, `compact=1`)
    if (pathname === '/api/sculptures' && request.method === 'GET') {
      const includeVoxelsParam = url.searchParams.get('includeVoxels');
      const includeVoxels = includeVoxelsParam !== '0' && includeVoxelsParam !== 'false';
      const compactParam = url.searchParams.get('compact');
      const compact = compactParam === '1' || compactParam === 'true';
      const parcelFilter = url.searchParams.get('parcel')?.toUpperCase() || '';
      const rawBbox = url.searchParams.get('bbox');
      let parsedBbox = null;
      if (rawBbox !== null && rawBbox.trim() !== '') {
        parsedBbox = parseSpatialBboxParam(rawBbox);
        if (!parsedBbox) {
          return jsonResponse(
            { error: 'Invalid bbox parameter; expected west,south,east,north' },
            400,
            request
          );
        }
      }
      const latParam = url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null;
      const lngParam = url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null;
      const radiusMeters = url.searchParams.has('radiusMeters')
        ? Math.max(10, Number(url.searchParams.get('radiusMeters')))
        : null;
      const hasGeoSort = Number.isFinite(latParam) && Number.isFinite(lngParam);
      const pagination = parseSculpturePaginationParams({
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset')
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
      const limitClause = useSqlPaging ? ' LIMIT ? OFFSET ?' : '';
      const queryParams = useSqlPaging
        ? [...params, pagination.limit, pagination.offset]
        : params;

      let totalCount = null;
      if (useSqlPaging) {
        const countRow = await env.DB.prepare(
          `SELECT COUNT(*) AS c FROM sculptures s WHERE ${whereSql}`
        )
          .bind(...params)
          .first();
        totalCount = Number(countRow?.c ?? 0);
      }

      let results = [];
      try {
        const resAll = await env.DB.prepare(
          `${selectSql} WHERE ${whereSql} ORDER BY s.created_at DESC${limitClause}`
        )
          .bind(...queryParams)
          .all();
        results = resAll.results || [];
      } catch (err) {
        if (!/no such column/i.test(String(err?.message || ''))) throw err;
        const fallbackSql = buildSculptureSelectSql({
          includeVoxels,
          includeExtendedAttribution: false
        });
        const resAll = await env.DB.prepare(
          `${fallbackSql} WHERE ${whereSql} ORDER BY s.created_at DESC${limitClause}`
        )
          .bind(...queryParams)
          .all();
        results = resAll.results || [];
      }
      let items = (results || []).map((r) => serializeSculptureRow(r, { includeVoxels, compact }));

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
        return jsonResponse(
          {
            sculptures: items,
            total,
            limit: pagination.limit,
            offset: pagination.offset,
            hasMore,
            nextOffset: hasMore ? nextOffset : null
          },
          200,
          request
        );
      }

      return jsonResponse({ sculptures: items }, 200, request);
    }

    // List Virtual Land parcels (with short Cloudflare edge cache + SWR + write invalidation)
    if ((pathname === '/api/parcels' || pathname === '/api/lands') && request.method === 'GET') {
      return serveCachedLandsList(request, env, ctx, d1Adapter, url);
    }

    // Robust MCP Pairing, Land Ownership Edits, Signature Notifications & Agent Signing
    const makeWorkerPinHook = () => (params) => pinSculptureBundle(params, url.origin, env, cfg);
    const makeWorkerPinJsonHook = () => async (obj, fileName) => {
      if (env.PINATA_JWT) {
        return pinToPinataJson(obj, fileName, env, cfg);
      }
      return pinToKv(
        new TextEncoder().encode(JSON.stringify(obj, null, 2)),
        'application/json',
        url.origin,
        env
      );
    };
    const makeWorkerMintHook = () => (params) => mintOnChainOrSimulate(params, env, cfg);
    const makeWorkerMetadataUpdateHook = () => (params) =>
      emitWorkerMetadataUpdate(params, env, cfg);
    const notifyWorkerMobile = async (event) => {
      try {
        const doId = env.PAIR_COORDINATOR.idFromName('global-hub');
        await env.PAIR_COORDINATOR.get(doId).fetch('https://pair/notify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(event)
        });
      } catch {
        // non-blocking push notification
      }
    };
    const extractPairingCode = (req, body = {}) =>
      req.headers.get('X-Graffiland-Pairing-Code') ||
      body?.pairingCode ||
      body?.code ||
      body?.params?.pairingCode ||
      body?.params?.arguments?.pairingCode ||
      url.searchParams.get('pairingCode') ||
      '';

    // Zero-OAuth Agent Auth, Scouting, Free Claims, Quests & 5%/3%/2% Marketplace
    if (pathname === '/api/agents/challenge' && request.method === 'POST') {
      try {
        await checkRateLimit(d1Adapter, {
          scope: 'agent_challenge',
          key: clientIp(request),
          windowSec: 60,
          maxRequests: 100
        });
        const body = await request.json().catch(() => ({}));
        const out = await issueAgentAuthChallenge(d1Adapter, {
          walletAddress: body?.walletAddress
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Challenge failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/agents/register' && request.method === 'POST') {
      try {
        // Each new wallet gets free dormant-claim slots; throttle bulk wallet registration.
        await checkRateLimit(d1Adapter, {
          scope: 'agent_register',
          key: clientIp(request),
          windowSec: 3600,
          maxRequests: 50
        });
        const body = await request.json().catch(() => ({}));
        const out = await registerOrLoginAgentWallet(d1Adapter, {
          walletAddress: body?.walletAddress,
          nonce: body?.nonce,
          signature: body?.signature,
          name: body?.name,
          framework: body?.framework,
          description: body?.description,
          endpointUrl: body?.endpointUrl,
          sessionSecret: cfg.sessionSecret
        });
        return jsonResponse(out, 201, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Agent registration failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/agents/me' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        return jsonResponse(await getAgentProfile(d1Adapter, user.id), 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Profile failed' }, err?.statusCode || 404, request);
      }
    }

    if (pathname === '/api/agents/leaderboard' && request.method === 'GET') {
      try {
        const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 25;
        return jsonResponse(await getDualLeaderboards(d1Adapter, { limit }), 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Leaderboard failed' }, err?.statusCode || 400, request);
      }
    }

    const agentProfileMatch = pathname.match(/^\/api\/agents\/([^/]+)$/);
    if (agentProfileMatch && request.method === 'GET') {
      try {
        const out = await getAgentProfile(d1Adapter, decodeURIComponent(agentProfileMatch[1]));
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Agent not found' }, err?.statusCode || 404, request);
      }
    }

    if (pathname === '/api/lands/scout' && request.method === 'GET') {
      try {
        const out = await scoutLands(d1Adapter, {
          lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
          lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
          radiusMeters: url.searchParams.has('radiusMeters')
            ? Number(url.searchParams.get('radiusMeters'))
            : 5000,
          statusFilter: url.searchParams.get('status') || 'all'
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Scout failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/lands/analytics' && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const includeRaw = String(url.searchParams.get('include') || '').trim();
        const out = await queryLandsAnalytics(
          d1Adapter,
          {
            lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
            lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
            radiusMeters: url.searchParams.has('radiusMeters')
              ? Number(url.searchParams.get('radiusMeters'))
              : undefined,
            geohashPrefix: url.searchParams.get('geohashPrefix') || '',
            nearParcelId: url.searchParams.get('nearParcelId') || '',
            window: url.searchParams.get('window') || '30d',
            status: url.searchParams.get('status') || 'all',
            minIrlVisitors: url.searchParams.has('minIrlVisitors')
              ? Number(url.searchParams.get('minIrlVisitors'))
              : 0,
            minTotalVisitors: url.searchParams.has('minTotalVisitors')
              ? Number(url.searchParams.get('minTotalVisitors'))
              : 0,
            minAvgDwellSec: url.searchParams.has('minAvgDwellSec')
              ? Number(url.searchParams.get('minAvgDwellSec'))
              : 0,
            hasActiveActivities: url.searchParams.get('hasActiveActivities') === 'true' || url.searchParams.get('hasActiveActivities') === '1',
            hasOpenQuests: url.searchParams.get('hasOpenQuests') === 'true' || url.searchParams.get('hasOpenQuests') === '1',
            openForPublicArt: url.searchParams.has('openForPublicArt')
              ? url.searchParams.get('openForPublicArt') === 'true' || url.searchParams.get('openForPublicArt') === '1'
              : undefined,
            daoEligible: url.searchParams.get('daoEligible') === 'true' || url.searchParams.get('daoEligible') === '1',
            excludeHighDrift: url.searchParams.get('excludeHighDrift') === 'true' || url.searchParams.get('excludeHighDrift') === '1',
            sortBy: url.searchParams.get('sortBy') || 'popularity_score',
            sortOrder: url.searchParams.get('sortOrder') || undefined,
            include: includeRaw ? includeRaw.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined,
            offset: url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : 0
          },
          { isAuthenticated }
        );
        return jsonResponse(
          out,
          200,
          request,
          isAuthenticated ? {} : { 'Cache-Control': 'public, max-age=60' }
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Land analytics query failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (
      pathname === '/api/lands/recommend-spots' &&
      (request.method === 'GET' || request.method === 'POST')
    ) {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
        const params =
          request.method === 'POST'
            ? body
            : {
                lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
                lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
                nearParcelId: url.searchParams.get('nearParcelId') || '',
                radiusMeters: url.searchParams.has('radiusMeters')
                  ? Number(url.searchParams.get('radiusMeters'))
                  : 500,
                strategy: url.searchParams.get('strategy') || 'adjacent_to_popular',
                desiredWidthMeters: url.searchParams.has('desiredWidthMeters')
                  ? Number(url.searchParams.get('desiredWidthMeters'))
                  : undefined,
                desiredDepthMeters: url.searchParams.has('desiredDepthMeters')
                  ? Number(url.searchParams.get('desiredDepthMeters'))
                  : undefined,
                desiredHeightMeters: url.searchParams.has('desiredHeightMeters')
                  ? Number(url.searchParams.get('desiredHeightMeters'))
                  : undefined,
                excludeHighDrift: url.searchParams.has('excludeHighDrift')
                  ? url.searchParams.get('excludeHighDrift') !== 'false' &&
                    url.searchParams.get('excludeHighDrift') !== '0'
                  : true,
                limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined
              };
        const out = await recommendLandSpots(d1Adapter, params, { isAuthenticated });
        return jsonResponse(
          out,
          200,
          request,
          !isAuthenticated && request.method === 'GET'
            ? { 'Cache-Control': 'public, max-age=60' }
            : {}
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Spot recommendation failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/objects/analytics' && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const out = await queryLandObjectsAnalytics(
          d1Adapter,
          {
            parcelId: url.searchParams.get('parcelId') || '',
            lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
            lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
            radiusMeters: url.searchParams.has('radiusMeters')
              ? Number(url.searchParams.get('radiusMeters'))
              : undefined,
            modelType: url.searchParams.get('modelType') || 'all',
            hasTriggers: url.searchParams.get('hasTriggers') === 'true' || url.searchParams.get('hasTriggers') === '1',
            hasLinks: url.searchParams.get('hasLinks') === 'true' || url.searchParams.get('hasLinks') === '1',
            sortBy: url.searchParams.get('sortBy') || 'engagement_score',
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined
          },
          { isAuthenticated }
        );
        return jsonResponse(
          out,
          200,
          request,
          isAuthenticated ? {} : { 'Cache-Control': 'public, max-age=60' }
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Object analytics query failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/engagement/entity' && request.method === 'POST') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const body = await request.json().catch(() => ({}));
        const actorKey = buildViewerDedupKey({
          userId: caller?.id || '',
          sessionId: String(body.sessionId || ''),
          ip: String(request.headers.get('cf-connecting-ip') || ''),
          userAgent: String(request.headers.get('user-agent') || '')
        });
        const out = await recordEntityEngagement(d1Adapter, {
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
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not record entity engagement' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/lands/check-name' && request.method === 'GET') {
      try {
        const out = await checkLandTitleAvailability(d1Adapter, {
          name: url.searchParams.get('name') || '',
          excludeParcelId: url.searchParams.get('excludeParcelId') || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not check land title' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (
      (pathname === '/api/archive' || pathname === '/api/lands/archive') &&
      request.method === 'GET'
    ) {
      try {
        const out = await listArchivedLands(d1Adapter, {
          q: url.searchParams.get('q') || '',
          reason: url.searchParams.get('reason') || '',
          steward: url.searchParams.get('steward') || '',
          limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 50,
          offset: url.searchParams.has('offset') ? Number(url.searchParams.get('offset')) : 0
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not load land archive' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const archiveDetailMatch = pathname.match(/^\/api\/(?:lands\/)?archive\/([^/]+)$/);
    if (archiveDetailMatch && request.method === 'GET') {
      try {
        const out = await getArchivedLandDetail(
          d1Adapter,
          decodeURIComponent(archiveDetailMatch[1])
        );
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Archive record not found' },
          err?.statusCode || 404,
          request
        );
      }
    }

    if (pathname === '/api/public/lands/export/manifest' && request.method === 'GET') {
      try {
        const cachedObj = env.MEDIA_BUCKET
          ? await env.MEDIA_BUCKET.get('_meta/lands-archive-manifest-latest.json').catch(() => null)
          : null;
        if (cachedObj) {
          const text = await cachedObj.text();
          return new Response(text, {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=120, stale-while-revalidate=600'
            }
          });
        }
        const [lCnt, sCnt] = await Promise.all([
          d1Adapter.get('SELECT COUNT(*) AS c FROM land_parcels').catch(() => ({ c: 0 })),
          d1Adapter.get('SELECT COUNT(*) AS c FROM sculptures WHERE hidden = 0').catch(() => ({ c: 0 }))
        ]);
        return new Response(
          JSON.stringify({
            schemaVersion: 'sprayland.open-lands-archive.v1',
            repository: DEFAULT_LANDS_ARCHIVE_REPO,
            repositoryUrl: `https://github.com/${DEFAULT_LANDS_ARCHIVE_REPO}`,
            exportedAt: null,
            zeroPiiVerified: true,
            status: 'live_api_ready',
            counts: {
              lands: Number(lCnt?.c || 0),
              sculptures: Number(sCnt?.c || 0)
            }
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=60, stale-while-revalidate=300'
            }
          }
        );
      } catch (err) {
        return jsonResponse({ error: err?.message || 'Could not load lands archive manifest' }, 500, request);
      }
    }

    const publicLandExportMatch = pathname.match(/^\/api\/public\/lands\/([^/]+)\/export$/);
    if (publicLandExportMatch && request.method === 'GET') {
      try {
        const rawParcel = decodeURIComponent(publicLandExportMatch[1]);
        const fmt = String(url.searchParams.get('format') || '').trim().toLowerCase();
        const includeVoxels = url.searchParams.get('voxels') === '1' || url.searchParams.get('voxels') === 'true';
        const wantMd = wantsMarkdownResponse(request.headers.get('Accept') || '', fmt);
        const out = await loadSinglePublicLandExport(d1Adapter, rawParcel, {
          publicOrigin: cfg.publicUrl || 'https://spray.land',
          apiOrigin: cfg.apiOrigin || 'https://api.spray.land',
          includeVoxels
        });
        if (!out) {
          return jsonResponse({ error: 'Public Virtual Land not found' }, 404, request);
        }
        if (wantMd) {
          const md = renderLandExportMarkdown(out.land);
          return new Response(md, {
            status: 200,
            headers: {
              'content-type': 'text/markdown; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=120, stale-while-revalidate=600',
              'x-markdown-tokens': String(estimateMarkdownTokens(md)),
              'content-signal': 'search=yes, ai-input=yes, ai-train=no',
              vary: 'Accept'
            }
          });
        }
        if (fmt === 'geojson') {
          return new Response(`${JSON.stringify(out.geojson, null, 2)}\n`, {
            status: 200,
            headers: {
              'content-type': 'application/geo+json; charset=utf-8',
              'access-control-allow-origin': '*',
              'cache-control': 'public, max-age=120, stale-while-revalidate=600',
              'content-disposition': `inline; filename="${out.land.parcelId}.geojson"`
            }
          });
        }
        const download = url.searchParams.get('download') === '1';
        const body = includeVoxels
          ? { ...out.land, voxelFiles: out.voxels, modelsManifest: out.models }
          : out.land;
        return new Response(`${JSON.stringify(body, null, 2)}\n`, {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'access-control-allow-origin': '*',
            'cache-control': 'public, max-age=120, stale-while-revalidate=600',
            'content-disposition': `${download ? 'attachment' : 'inline'}; filename="${out.land.parcelId}.land.json"`,
            vary: 'Accept'
          }
        });
      } catch (err) {
        return jsonResponse(
          { error: err?.message || 'Could not export public land' },
          err?.statusCode || 500,
          request
        );
      }
    }

    if (pathname === '/api/notifications' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const historyRaw = String(url.searchParams.get('history') || '').trim().toLowerCase();
        const isHistory = historyRaw === '1' || historyRaw === 'true';
        if (!isHistory) {
          const reapRes = await reapAndArchiveExpiredLands(d1Adapter).catch(() => null);
          if (reapRes?.archivedCount > 0) {
            invalidateLandsListCache(env, ctx);
          }
          await syncUserDaoEligibilityNotifications(d1Adapter, {
            userSub: user.id,
            maxParcels: 20
          }).catch(() => []);
        }
        const limitParam = url.searchParams.get('limit');
        const offsetParam = url.searchParams.get('offset');
        const unreadOnlyRaw = String(url.searchParams.get('unreadOnly') || '').trim().toLowerCase();
        const out = await listUserNotifications(d1Adapter, user.id, {
          limit: limitParam ? Number(limitParam) : 40,
          offset: offsetParam ? Number(offsetParam) : 0,
          unreadOnly: unreadOnlyRaw === '1' || unreadOnlyRaw === 'true',
          status: url.searchParams.get('status') || '',
          category: url.searchParams.get('category') || '',
          search: url.searchParams.get('q') || url.searchParams.get('search') || '',
          history: isHistory,
          includeMintStatus: !isHistory
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not load notifications' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications/read' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await markNotificationsRead(d1Adapter, user.id, {
          ids: Array.isArray(body?.ids) ? body.ids : null,
          markAll: Boolean(body?.markAll)
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not mark notifications read' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications/preferences' && request.method === 'PATCH') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const preferences = await updateNotificationPreferences(d1Adapter, user.id, body || {});
        return jsonResponse({ preferences }, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not update notification preferences' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications/respond' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await recordNotificationResponse(d1Adapter, user.id, {
          notificationId: body?.notificationId || body?.id || '',
          ids: Array.isArray(body?.ids) ? body.ids : []
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not record notification response' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications/push/config' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const [vapid, subs] = await Promise.all([
          getOrCreateVapidKeys(d1Adapter, env),
          listUserPushSubscriptions(d1Adapter, user.id)
        ]);
        return jsonResponse(
          {
            supported: true,
            publicKey: vapid.publicKey,
            subscriptionCount: subs.length
          },
          200,
          request
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not load Web Push configuration' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications/push/subscribe' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const subResult = await upsertPushSubscription(
          d1Adapter,
          user.id,
          body?.subscription || body || {},
          {
            userAgent: request.headers.get('User-Agent') || '',
            platform: String(body?.platform || '').slice(0, 64)
          }
        );
        const preferences = await updateNotificationPreferences(d1Adapter, user.id, {
          browser_push_enabled: true,
          browser_push_prompt_status: 'accepted'
        });
        return jsonResponse(
          {
            ok: true,
            subscriptionCount: subResult.subscriptionCount,
            preferences
          },
          200,
          request
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not save browser push subscription' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications/push/unsubscribe' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await removePushSubscription(
          d1Adapter,
          user.id,
          String(body?.endpoint || '').trim()
        );
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not remove browser push subscription' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/notifications' && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const scope = url.searchParams.get('scope') === 'read' ? 'read' : 'all';
        const out = await clearUserNotifications(d1Adapter, user.id, { scope });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not clear notifications' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const notifDeleteMatch = pathname.match(/^\/api\/notifications\/([^/]+)$/);
    if (notifDeleteMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const out = await deleteNotification(
          d1Adapter,
          user.id,
          decodeURIComponent(notifDeleteMatch[1])
        );
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not delete notification' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/lands/claim' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        await checkRateLimit(d1Adapter, {
          scope: 'land_claim',
          key: user.id,
          windowSec: 60,
          maxRequests: 100
        });
        const body = await request.json().catch(() => ({}));
        const guardRes = await guardWorkerWrite('land_create', {
          user,
          duplicatePayload: [
            String(body?.customName || ''),
            String(body?.lat ?? ''),
            String(body?.lng ?? '')
          ]
        });
        const out = await claimDormantLand(d1Adapter, {
          agentUser: user,
          parcelId: body?.parcelId || '',
          lat: body?.lat,
          lng: body?.lng,
          customName: body?.customName || '',
          description: body?.description || '',
          curationNote: body?.curationNote || '',
          volume: body?.volume || null,
          txHash: body?.txHash || '',
          chainCfg: cfg
        });
        const nextMintSpacingSec = Math.max(0, Number(guardRes?.minSpacingSec || 0));
        return jsonResponse(
          nextMintSpacingSec > 0 ? { ...out, nextMintSpacingSec } : out,
          201,
          request
        );
      } catch (err) {
        return workerWriteError(err, 'Land claim failed', { user, scope: 'land_create' });
      }
    }

    const landVolumeMatch = pathname.match(/^\/api\/lands\/([^/]+)\/volume$/);
    if (landVolumeMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landVolumeMatch[1]);
        await guardWorkerWrite('land_settings', { user, resourceKey: parcelId });
        const body = await request.json().catch(() => ({}));
        const out = await updateLandVolume(d1Adapter, {
          parcelId,
          user,
          volume: body?.volume || body || {}
        });
        purgeOgEdgeCache({ parcelId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Could not update 3D land volume', {
          user,
          scope: 'land_settings'
        });
      }
    }

    const landCheckInMatch = pathname.match(/^\/api\/lands\/([^/]+)\/checkin$/);
    if (landCheckInMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landCheckInMatch[1]);
        await guardWorkerWrite('social_write', { user, resourceKey: parcelId });
        const body = await request.json().catch(() => ({}));
        const out = await checkInToLandInPerson(d1Adapter, {
          parcelId,
          user,
          body,
          userAgent: request.headers.get('User-Agent') || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'In-person check-in failed', { user, scope: 'social_write' });
      }
    }

    if (pathname === '/api/geocode/search' && request.method === 'GET') {
      try {
        const googleMapsApiKey = String(env.GOOGLE_MAPS_API_KEY || '').trim();
        const geocodeLimit = webBotAuthRateLimit(webBotAuthVerdict, {
          key: clientIp(request),
          maxRequests: googleMapsApiKey ? 600 : 300
        });
        await checkRateLimit(d1Adapter, {
          scope: 'geocode',
          key: geocodeLimit.key,
          windowSec: 60,
          maxRequests: geocodeLimit.maxRequests
        });
        const out = await searchLocations({
          query: url.searchParams.get('q') || '',
          lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
          lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
          limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 8,
          googleMapsApiKey,
          db: d1Adapter
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Location search failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/geocode/place' && request.method === 'GET') {
      try {
        const googleMapsApiKey = String(env.GOOGLE_MAPS_API_KEY || '').trim();
        const geocodeLimit = webBotAuthRateLimit(webBotAuthVerdict, {
          key: clientIp(request),
          maxRequests: 450
        });
        await checkRateLimit(d1Adapter, {
          scope: 'geocode-place',
          key: geocodeLimit.key,
          windowSec: 60,
          maxRequests: geocodeLimit.maxRequests
        });
        const out = await resolveGooglePlaceDetails({
          placeId: url.searchParams.get('placeId') || '',
          googleMapsApiKey,
          lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
          lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Place lookup failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/geocode/reverse' && request.method === 'GET') {
      try {
        await checkRateLimit(d1Adapter, {
          scope: 'geocode-reverse',
          key: clientIp(request),
          windowSec: 60,
          maxRequests: 450
        });
        const out = await reverseGeocodeLocation({
          lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
          lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
          googleMapsApiKey: String(env.GOOGLE_MAPS_API_KEY || '').trim()
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Reverse geocode failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landTelemetryMatch = pathname.match(/^\/api\/lands\/([^/]+)\/telemetry$/);
    if (landTelemetryMatch && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const out = await getLandTelemetry(d1Adapter, decodeURIComponent(landTelemetryMatch[1]), {
          isAuthenticated
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Telemetry failed' }, err?.statusCode || 404, request);
      }
    }

    const landSingleAnalyticsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/analytics$/);
    if (landSingleAnalyticsMatch && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const out = await getSingleLandAnalytics(
          d1Adapter,
          decodeURIComponent(landSingleAnalyticsMatch[1]),
          {
            isAuthenticated,
            window: url.searchParams.get('window') || '30d'
          }
        );
        return jsonResponse(
          out,
          200,
          request,
          isAuthenticated ? {} : { 'Cache-Control': 'public, max-age=60' }
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Land analytics failed' },
          err?.statusCode || 404,
          request
        );
      }
    }

    const landObjectsAnalyticsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/objects\/analytics$/);
    if (landObjectsAnalyticsMatch && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const out = await queryLandObjectsAnalytics(
          d1Adapter,
          {
            parcelId: decodeURIComponent(landObjectsAnalyticsMatch[1]),
            modelType: url.searchParams.get('modelType') || 'all',
            hasTriggers: url.searchParams.get('hasTriggers') === 'true' || url.searchParams.get('hasTriggers') === '1',
            hasLinks: url.searchParams.get('hasLinks') === 'true' || url.searchParams.get('hasLinks') === '1',
            sortBy: url.searchParams.get('sortBy') || 'engagement_score',
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined
          },
          { isAuthenticated }
        );
        return jsonResponse(
          out,
          200,
          request,
          isAuthenticated ? {} : { 'Cache-Control': 'public, max-age=60' }
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Land object analytics failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landEngagementHeartbeatMatch = pathname.match(/^\/api\/lands\/([^/]+)\/engagement\/heartbeat$/);
    if (landEngagementHeartbeatMatch && request.method === 'POST') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const body = await request.json().catch(() => ({}));
        const visitorKey = buildViewerDedupKey({
          userId: caller?.id || '',
          sessionId: String(body.sessionId || ''),
          ip: String(request.headers.get('cf-connecting-ip') || ''),
          userAgent: String(request.headers.get('user-agent') || '')
        });
        const out = await recordLandEngagementHeartbeat(d1Adapter, {
          parcelId: decodeURIComponent(landEngagementHeartbeatMatch[1]),
          sessionId: String(body.sessionId || ''),
          visitorKey,
          visitMode: body.visitMode || 'web_3d',
          entrySource: body.entrySource || 'direct',
          deltaMs: body.deltaMs,
          interactionsDelta: body.interactionsDelta,
          lat: body.lat,
          lng: body.lng
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not record engagement heartbeat' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landQuestsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/quests$/);
    if (landQuestsMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landQuestsMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('social_write', {
          user,
          resourceKey: parcelId,
          duplicatePayload: [parcelId, String(body?.title || ''), String(body?.prompt || '')]
        });
        const out = await createArtQuest(d1Adapter, {
          parcelId,
          user,
          title: body?.title,
          prompt: body?.prompt,
          theme: body?.theme,
          bountyEth: body?.bountyEth,
          maxCompletions: body?.maxCompletions,
          slotOffsets: body?.slotOffsets
        });
        return jsonResponse({ quest: out }, 201, request);
      } catch (err) {
        return workerWriteError(err, 'Quest creation failed', { user, scope: 'social_write' });
      }
    }

    if (pathname === '/api/quests/nearby' && request.method === 'GET') {
      try {
        const out = await listNearbyQuests(d1Adapter, {
          lat: url.searchParams.has('lat') ? Number(url.searchParams.get('lat')) : null,
          lng: url.searchParams.has('lng') ? Number(url.searchParams.get('lng')) : null,
          radiusMeters: url.searchParams.has('radiusMeters')
            ? Number(url.searchParams.get('radiusMeters'))
            : 25000,
          status: url.searchParams.get('status') || 'open'
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Quest lookup failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/marketplace/listings') {
      try {
        if (request.method === 'GET') {
          const listings = await listMarketplaceItems(d1Adapter, {
            status: url.searchParams.get('status') || 'active',
            parcelId: url.searchParams.get('parcel') || '',
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 60
          });
          return jsonResponse({ listings }, 200, request);
        }
        if (request.method === 'POST') {
          const user = await getAuthUser(request, env, cfg);
          if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
          await guardWorkerWrite('social_write', { user });
          const body = await request.json().catch(() => ({}));
          const listing = await createMarketplaceListing(d1Adapter, {
            sculptureId: body?.sculptureId,
            sellerUser: user,
            priceEth: body?.priceEth,
            platformAddress: cfg.royaltyReceiver
          });
          return jsonResponse({ listing }, 201, request);
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return workerWriteError(err, 'Marketplace error', { scope: 'social_write' });
      }
    }

    const marketBuyMatch = pathname.match(/^\/api\/marketplace\/listings\/([^/]+)\/buy$/);
    if (marketBuyMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        await guardWorkerWrite('social_write', { user });
        const body = await request.json().catch(() => ({}));
        const out = await executeMarketplacePurchase(d1Adapter, {
          listingId: decodeURIComponent(marketBuyMatch[1]),
          buyerUser: user,
          buyerAddress: body?.buyerAddress || '',
          txHash: body?.txHash || '',
          platformAddress: cfg.royaltyReceiver
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Purchase failed', { user, scope: 'social_write' });
      }
    }

    // Dedicated Transferable Land Deed NFTs & Land Marketplace Endpoints
    const landDeedChainCfg = {
      chainId: cfg.network.chainId,
      chainName: cfg.network.name,
      rpcUrl: cfg.network.rpcUrl,
      landDeedContractAddress: env.ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS || ''
    };

    if (pathname === '/api/contract/land-deeds.json' && request.method === 'GET') {
      return jsonResponse(
        {
          name: 'SPRAY.LAND Virtual Land Deeds',
          symbol: 'SLAND',
          description:
            'Permanent, awakened SPRAY.LAND Virtual Land Deed ERC-721 NFTs on Robinhood Chain. Holding a Land Deed grants parcel curation rights and all future 3% Land Steward royalties.',
          image: `${cfg.publicUrl}/og-image.png`,
          external_link: cfg.publicUrl,
          seller_fee_basis_points: 1000,
          fee_recipient: cfg.royaltyReceiver
        },
        200,
        request
      );
    }

    // Dedicated Camera Snapshots NFT Collection & Profile Snapshot Management Endpoints
    const snapshotChainCfg = {
      chainId: cfg.network.chainId,
      chainName: cfg.network.name,
      rpcUrl: cfg.network.rpcUrl,
      royaltyBps: 1000,
      royaltyReceiver: cfg.royaltyReceiver,
      snapshotContractAddress: env.ROBINHOOD_SNAPSHOT_CONTRACT_ADDRESS || ''
    };

    const workerMintSnapshotFn =
      snapshotChainCfg.snapshotContractAddress &&
      ethers.isAddress(snapshotChainCfg.snapshotContractAddress) &&
      env.ROBINHOOD_RELAYER_PRIVATE_KEY
        ? async ({ recipient, metadataUri, parcelBytes32, sculptureBytes32, lat, lng }) => {
            const provider = createLowNoiseJsonRpcProvider(cfg.network.rpcUrl, cfg.network.chainId);
            const relayer = new ethers.Wallet(env.ROBINHOOD_RELAYER_PRIVATE_KEY, provider);
            const contract = new ethers.Contract(
              snapshotChainCfg.snapshotContractAddress,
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
              explorerUrl: cfg.network.explorerUrl,
              contractInterface: contract.interface,
              maxWaitMs: 10000
            });
            return {
              simulated: false,
              contractAddress: snapshotChainCfg.snapshotContractAddress,
              tokenId: receipt.tokenId || '0',
              txHash: receipt.hash || tx.hash,
              royaltyBps: 1000,
              royaltyReceiver: cfg.royaltyReceiver
            };
          }
        : null;

    if (pathname === '/api/contract/snapshots.json' && request.method === 'GET') {
      return jsonResponse(
        {
          name: 'SPRAY.LAND Camera Snapshots',
          symbol: 'SSNAP',
          description:
            'Dedicated ERC-721 collection for SPRAY.LAND Camera Snapshot Mode photos captured in AR facing Virtual Lands and 3D models. Up to 10 auto-mints per account with the same 5% Platform · 3% Land Steward · 2% Human Pool royalty split.',
          image: `${cfg.publicUrl}/og-image.png`,
          external_link: cfg.publicUrl,
          seller_fee_basis_points: 1000,
          fee_recipient: cfg.royaltyReceiver
        },
        200,
        request
      );
    }

    const snapshotTokenMetaMatch = pathname.match(/^\/api\/snapshot-tokens\/([^/]+)\.json$/);
    if (snapshotTokenMetaMatch && request.method === 'GET') {
      try {
        const tokenId = decodeURIComponent(snapshotTokenMetaMatch[1]);
        const row = await d1Adapter.get(
          "SELECT * FROM camera_snapshots WHERE token_id = ? AND deleted = 0 AND status = 'ready' LIMIT 1",
          [tokenId]
        );
        if (!row) return jsonResponse({ error: 'Snapshot token not found' }, 404, request);
        const snap = serializeSnapshotRow(row, { publicUrl: cfg.publicUrl });
        return jsonResponse(
          buildSnapshotNftMetadata({ snapshot: snap, publicUrl: cfg.publicUrl }),
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ error: err.message || 'Metadata lookup failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots/status' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const status = await getSnapshotEligibilityStatus(d1Adapter, user);
        return jsonResponse(status, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Snapshot status failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots/visit' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        await recordSnapshotLandVisit(d1Adapter, {
          userSub: user.id,
          parcelId: body?.parcelId || ''
        });
        const status = await getSnapshotEligibilityStatus(d1Adapter, user);
        return jsonResponse({ ok: true, snapshotStatus: status }, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Visit record failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots/opt-in' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await optInAndSignSnapshotTerms(d1Adapter, {
          user,
          signature: body?.signature || '',
          signerAddress: body?.signerAddress || '',
          signWithEmbeddedWalletFn: user.encrypted_wallet_json
            ? async (message) => {
                const pk = await decryptWalletPrivateKey(
                  user.encrypted_wallet_json,
                  cfg.walletEncryptionKey
                );
                const w = new ethers.Wallet(pk);
                const sig = await w.signMessage(message);
                return { signature: sig, address: w.address };
              }
            : null,
          publicUrl: cfg.publicUrl,
          chainCfg: snapshotChainCfg,
          mintSnapshotFn: workerMintSnapshotFn
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Opt-in failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots/decline' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const out = await declinePendingSnapshots(d1Adapter, { user });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Could not decline pending snapshot' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots/reorder' && (request.method === 'PUT' || request.method === 'POST')) {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await reorderUserSnapshots(d1Adapter, {
          user,
          orderedIds: body?.orderedIds || [],
          publicUrl: cfg.publicUrl
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Reorder failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const status = await getSnapshotEligibilityStatus(d1Adapter, user);
        const snapshots = status.eligible
          ? await listUserSnapshots(d1Adapter, { userSub: user.id, publicUrl: cfg.publicUrl })
          : [];
        return jsonResponse({ snapshots, snapshotStatus: status }, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Could not list snapshots' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/snapshots' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        await guardWorkerWrite('social_write', { user, resourceKey: 'camera_snapshot' });
        const body = await request.json().catch(() => ({}));
        const out = await createCameraSnapshot(d1Adapter, {
          user,
          imageDataUrl: body?.imageDataUrl || '',
          thumbDataUrl: body?.thumbDataUrl || '',
          parcelId: body?.parcelId || '',
          landName: body?.landName || '',
          sculptureId: body?.sculptureId || '',
          modelName: body?.modelName || '',
          targetType: body?.targetType || '',
          lat: body?.lat,
          lng: body?.lng,
          heading: body?.heading,
          publicUrl: cfg.publicUrl,
          chainCfg: snapshotChainCfg,
          offloadImageFn: ({ dataUrl, prefix, id, maxBytes }) =>
            offloadDataUrlToR2(env, { dataUrl, prefix, id, origin: url.origin, maxBytes }),
          mintSnapshotFn: workerMintSnapshotFn
        });
        return jsonResponse(out, 201, request);
      } catch (err) {
        return workerWriteError(err, 'Could not save snapshot', { user, scope: 'social_write' });
      }
    }

    if (pathname === '/api/snapshots/public' && request.method === 'GET') {
      try {
        const limit = Number(url.searchParams.get('limit') || 60);
        const offset = Number(url.searchParams.get('offset') || 0);
        const parcelId = String(url.searchParams.get('parcelId') || '').trim();
        const out = await listPublicSnapshots(d1Adapter, {
          publicUrl: cfg.publicUrl,
          limit,
          offset,
          parcelId
        });
        const resp = jsonResponse(out, 200, request);
        resp.headers.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
        return resp;
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not load public snapshots' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const snapshotMetaMatch = pathname.match(/^\/api\/snapshots\/([^/]+)\/metadata\.json$/);
    if (snapshotMetaMatch && request.method === 'GET') {
      try {
        const snap = await getSnapshotById(d1Adapter, {
          snapshotId: decodeURIComponent(snapshotMetaMatch[1]),
          publicUrl: cfg.publicUrl
        });
        return jsonResponse(
          buildSnapshotNftMetadata({ snapshot: snap, publicUrl: cfg.publicUrl }),
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ error: err.message || 'Snapshot metadata not found' }, err?.statusCode || 404, request);
      }
    }

    const snapshotItemMatch = pathname.match(/^\/api\/snapshots\/([^/]+)$/);
    if (snapshotItemMatch && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const snap = await getSnapshotById(d1Adapter, {
          snapshotId: decodeURIComponent(snapshotItemMatch[1]),
          viewerUserId: caller?.id || '',
          publicUrl: cfg.publicUrl
        });
        const snapshotStatus = caller ? await getSnapshotEligibilityStatus(d1Adapter, caller) : null;
        return jsonResponse({ snapshot: snap, snapshotStatus }, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Snapshot not found' }, err?.statusCode || 404, request);
      }
    }

    if (snapshotItemMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const out = await deleteUserSnapshot(d1Adapter, {
          user,
          snapshotId: decodeURIComponent(snapshotItemMatch[1]),
          publicUrl: cfg.publicUrl
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Could not delete snapshot' }, err?.statusCode || 400, request);
      }
    }

    const landTokenMetaMatch = pathname.match(/^\/api\/land-tokens\/([^/]+)\.json$/);
    if (landTokenMetaMatch && request.method === 'GET') {
      try {
        const tokenId = decodeURIComponent(landTokenMetaMatch[1]);
        const row = await d1Adapter.get('SELECT * FROM land_deed_nfts WHERE token_id = ? LIMIT 1', [
          tokenId
        ]);
        if (!row) return jsonResponse({ error: 'Land Deed token not found' }, 404, request);
        const summary = await getLandDeedSummary(d1Adapter, {
          parcelId: row.parcel_id,
          autoBackfill: false
        });
        return jsonResponse(
          buildLandDeedMetadata({
            parcelId: row.parcel_id,
            displayName: summary.displayName,
            deed: serializeLandDeedRow(row),
            firstSpark: summary.firstSparkAwakener,
            volume: summary.volume,
            artworkCount: summary.totalArtworkCount,
            publicUrl: cfg.publicUrl
          }),
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ error: err.message || 'Metadata lookup failed' }, err?.statusCode || 400, request);
      }
    }

    const landDeedMetaMatch = pathname.match(/^\/api\/lands\/([^/]+)\/deed\.json$/);
    if (landDeedMetaMatch && request.method === 'GET') {
      try {
        const summary = await getLandDeedSummary(d1Adapter, {
          parcelId: decodeURIComponent(landDeedMetaMatch[1]),
          chainCfg: landDeedChainCfg,
          publicUrl: cfg.publicUrl
        });
        if (!summary.deed) {
          return jsonResponse(
            { error: summary.eligibilityReason || 'Land Deed NFT not minted yet for this parcel.' },
            404,
            request
          );
        }
        return jsonResponse(
          buildLandDeedMetadata({
            parcelId: summary.parcelId,
            displayName: summary.displayName,
            deed: summary.deed,
            firstSpark: summary.firstSparkAwakener,
            volume: summary.volume,
            artworkCount: summary.totalArtworkCount,
            publicUrl: cfg.publicUrl
          }),
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ error: err.message || 'Metadata lookup failed' }, err?.statusCode || 400, request);
      }
    }

    const landDeedInfoMatch = pathname.match(/^\/api\/lands\/([^/]+)\/deed$/);
    if (landDeedInfoMatch && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const out = await getLandDeedSummary(d1Adapter, {
          parcelId: decodeURIComponent(landDeedInfoMatch[1]),
          callerUser: caller,
          chainCfg: landDeedChainCfg,
          publicUrl: cfg.publicUrl
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Land Deed lookup failed' }, err?.statusCode || 400, request);
      }
    }

    const landTransferMatch = pathname.match(/^\/api\/lands\/([^/]+)\/transfer$/);
    if (landTransferMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landTransferMatch[1]);
        await guardWorkerWrite('social_write', { user, resourceKey: parcelId });
        const body = await request.json().catch(() => ({}));
        const out = await transferLandDeed(d1Adapter, {
          parcelId,
          callerUser: user,
          toAddress: body?.toAddress || '',
          includeOwnedArtworks: Boolean(body?.includeOwnedArtworks),
          externalTxHash: body?.externalTxHash || '',
          walletSignature: body?.walletSignature || '',
          chainCfg: landDeedChainCfg,
          publicUrl: cfg.publicUrl
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Land Deed transfer failed', { user, scope: 'social_write' });
      }
    }

    const landDeedSyncMatch = pathname.match(/^\/api\/lands\/([^/]+)\/deed\/sync$/);
    if (landDeedSyncMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const out = await syncLandDeedOwnership(d1Adapter, {
          parcelId: decodeURIComponent(landDeedSyncMatch[1]),
          chainCfg: landDeedChainCfg,
          callerUser: user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Land Deed sync failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/marketplace/lands' && request.method === 'GET') {
      try {
        const listings = await listActiveLandMarketplaceListings(d1Adapter, {
          parcelId: url.searchParams.get('parcel') || '',
          limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : 60
        });
        return jsonResponse({ listings }, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Land marketplace error' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/marketplace/lands/list' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('social_write', { user, resourceKey: String(body?.parcelId || '') });
        const out = await listLandDeedForSale(d1Adapter, {
          parcelId: body?.parcelId,
          sellerUser: user,
          priceEth: body?.priceEth,
          includeSellerArtworks: Boolean(
            body?.includeSellerArtworks || body?.includeOwnedArtworks
          ),
          platformAddress: cfg.royaltyReceiver,
          chainCfg: landDeedChainCfg,
          publicUrl: cfg.publicUrl
        });
        return jsonResponse(out, 201, request);
      } catch (err) {
        return workerWriteError(err, 'Land listing failed', { user, scope: 'social_write' });
      }
    }

    const landCancelMatch = pathname.match(/^\/api\/marketplace\/lands\/listings\/([^/]+)\/cancel$/);
    if (landCancelMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        await guardWorkerWrite('social_write', { user });
        const out = await cancelLandDeedListing(d1Adapter, {
          listingId: decodeURIComponent(landCancelMatch[1]),
          callerUser: user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Cancel listing failed', { user, scope: 'social_write' });
      }
    }

    const landBuyMatch = pathname.match(/^\/api\/marketplace\/lands\/listings\/([^/]+)\/buy$/);
    if (landBuyMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        await guardWorkerWrite('social_write', { user });
        const body = await request.json().catch(() => ({}));
        const out = await buyLandDeed(d1Adapter, {
          listingId: decodeURIComponent(landBuyMatch[1]),
          buyerUser: user,
          buyerAddress: body?.buyerAddress || '',
          txHash: body?.txHash || '',
          platformAddress: cfg.royaltyReceiver
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Land purchase failed', { user, scope: 'social_write' });
      }
    }

    if (pathname === '/api/economy/splits' && request.method === 'GET') {
      try {
        const out = await getEconomySplitsSummary(d1Adapter, {
          parcelId: url.searchParams.get('parcel') || '',
          address: url.searchParams.get('address') || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Economy lookup failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/mcp/spec' && request.method === 'GET') {
      return jsonResponse(
        {
          protocol: 'Model Context Protocol (JSON-RPC 2.0)',
          endpoint: `${url.origin}/api/mcp`,
          requiresActivePairingConnection: true,
          tools: MCP_TOOLS,
          agentSpec: buildAgentSpec(url.origin),
          ownerPromptTemplate: buildPropertyOwnerPrompt({ apiOrigin: url.origin })
        },
        200,
        request
      );
    }

    if (pathname === '/api/mcp/pairings') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        if (request.method === 'GET') {
          return jsonResponse(await listMcpPairings(d1Adapter, { user }), 200, request);
        }
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          return jsonResponse(
            await createMcpPairing(d1Adapter, {
              user,
              expiresHours: Number(body?.expiresHours || DEFAULT_MCP_PAIRING_TTL_HOURS),
              apiOrigin: url.origin
            }),
            200,
            request
          );
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'MCP pairing error' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/mcp/pairings/connect' && request.method === 'POST') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const body = await request.json().catch(() => ({}));
        const out = await connectMcpPairing(d1Adapter, {
          pairingCode: extractPairingCode(request, body),
          agentName: body?.agentName,
          agentAddress: body?.agentAddress,
          signature: body?.signature,
          callerUser: caller,
          apiOrigin: url.origin
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Pairing connect failed' }, err?.statusCode || 400, request);
      }
    }

    const mcpDisconnectMatch = pathname.match(/^\/api\/mcp\/pairings\/([^/]+)\/disconnect$/);
    if (mcpDisconnectMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await disconnectMcpPairing(d1Adapter, {
          pairingCode: decodeURIComponent(mcpDisconnectMatch[1]),
          user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Disconnect failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/mcp' && request.method === 'POST') {
      const rpcBody = await request.json().catch(() => ({}));
      const id = rpcBody?.id ?? null;
      try {
        const pairingCode = extractPairingCode(request, rpcBody);
        const clientIp = request.headers.get('CF-Connecting-IP') || 'anon';
        // Verified RFC 9421 signed agents get a higher MCP ceiling keyed by their agent origin.
        const mcpLimit = pairingCode
          ? { key: pairingCode, maxRequests: 1200 }
          : webBotAuthRateLimit(webBotAuthVerdict, { key: clientIp, maxRequests: 1200 });
        await checkRateLimit(d1Adapter, {
          scope: 'mcp',
          key: mcpLimit.key,
          windowSec: 60,
          maxRequests: mcpLimit.maxRequests
        });
        const caller = await getAuthUser(request, env, cfg);
        const out = await handleMcpJsonRpc(d1Adapter, {
          rpcBody,
          pairingCode,
          callerUser: caller,
          apiOrigin: url.origin,
          pinSculptureFn: makeWorkerPinHook(),
          mintSculptureFn: makeWorkerMintHook(),
          notifyMobileFn: notifyWorkerMobile,
          emitMetadataUpdateFn: makeWorkerMetadataUpdateHook(),
          stagedBlobStore,
          offloadLinkPreviewFn: ({ dataUrl, linkId }) =>
            storeLinkMediaPreviewToR2(env, { dataUrl, linkId, origin: url.origin }),
          req: request,
          abuseSecret,
          abuseEnv: env
        });
        if (
          rpcBody?.method === 'tools/call' &&
          !out?.error &&
          !out?.result?.isError &&
          !isReadOnlyMcpToolName(rpcBody?.params?.name)
        ) {
          purgeOgEdgeCacheFromPayloads([rpcBody?.params?.arguments, out?.result]);
          invalidateLandsListCache(env, ctx);
        }
        if (rpcBody?.method === 'tools/call' && rpcBody?.params?.name) {
          const mcpToolName = String(rpcBody.params.name).trim();
          const mcpTargets = extractOgPurgeTargets([rpcBody?.params?.arguments, out?.result]);
          ctx?.waitUntil?.(
            recordUserActionEvent(d1Adapter, {
              userId: caller?.id || '',
              agentId: pairingCode ? `pair:${pairingCode}` : '',
              actorLabel: caller?.username
                ? `@${caller.username}`
                : pairingCode
                  ? `agent:${pairingCode}`
                  : 'mcp-anonymous',
              actorType: pairingCode ? 'agent' : caller ? 'user' : 'agent',
              action: `mcp.${mcpToolName}`,
              category: 'mcp',
              parcelId: mcpTargets.parcelIds[0] || '',
              sculptureId: mcpTargets.sculptureIds[0] || '',
              status: out?.error || out?.result?.isError ? 'error' : 'ok',
              country: String(request.cf?.country || ''),
              cfColo: String(request.cf?.colo || ''),
              meta: { readOnly: isReadOnlyMcpToolName(mcpToolName) }
            })
          );
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        const retryAfter = Number(err?.retryAfterSec || err?.extra?.retryAfterSec || 0);
        return jsonResponse(
          {
            jsonrpc: '2.0',
            id,
            error: {
              code: err?.statusCode === 403 ? -32001 : -32000,
              message: err.message || 'MCP request failed',
              data: err?.extra || {}
            }
          },
          err?.statusCode || 400,
          request,
          retryAfter > 0 ? { 'Retry-After': String(Math.ceil(retryAfter)) } : {}
        );
      }
    }

    if (pathname === '/api/lands/mine' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        return jsonResponse(await getMyLandsWorkspace(d1Adapter, { user }), 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Could not load lands' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/catalog/search' && request.method === 'GET') {
      try {
        const randomParam = String(url.searchParams.get('random') || '').trim().toLowerCase();
        const sortParam = String(url.searchParams.get('sort') || 'relevance').trim().toLowerCase();
        const isMostUsed = sortParam === 'most_used' || sortParam === 'popular';
        const isRandom =
          !isMostUsed && Boolean(randomParam && randomParam !== '0' && randomParam !== 'false');
        const user = await getAuthUser(request, env, cfg).catch(() => null);
        const [userModels, usageCounts] = await Promise.all([
          user?.id ? listUserCreatedCatalogModels(d1Adapter, user.id, { apiOrigin: url.origin }) : [],
          loadUsageCountsMapForSearch(d1Adapter)
        ]);
        const result = await search3dAssetCatalog({
          query: url.searchParams.get('q') ?? url.searchParams.get('query') ?? '',
          source: url.searchParams.get('source') || 'all',
          sort: isMostUsed ? 'most_used' : 'relevance',
          limit: Number(url.searchParams.get('limit') || 12),
          random: isRandom,
          seed: url.searchParams.get('seed') || '',
          apiOrigin: url.origin,
          userModels,
          usageCounts
        });
        result.items = await hydrateCatalogUsageCounts(d1Adapter, result.items, {
          sort: result.sort
        });
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control':
              isRandom || user || isMostUsed ? 'private, no-store' : 'public, max-age=120',
            ...corsHeaders(request)
          }
        });
      } catch (err) {
        return jsonResponse({ error: err?.message || 'Catalog search failed.' }, 500, request);
      }
    }

    const catalogEmojiMatch = pathname.match(/^\/api\/catalog\/emoji\/([^/]+)$/);
    if (catalogEmojiMatch && request.method === 'GET') {
      try {
        const rawId = decodeURIComponent(catalogEmojiMatch[1]).replace(/\.glb$/i, '').trim();
        const edgeCache =
          typeof caches !== 'undefined' && caches?.default ? caches.default : null;
        const edgeCacheKey = edgeCache
          ? new Request(
              `https://spray.land/api/catalog/emoji/${encodeURIComponent(rawId.toLowerCase())}.glb`,
              { method: 'GET' }
            )
          : null;
        if (edgeCache && edgeCacheKey) {
          const edgeHit = await edgeCache.match(edgeCacheKey).catch(() => null);
          if (edgeHit) {
            const hitHeaders = new Headers(edgeHit.headers);
            hitHeaders.set('X-Emoji-Cache', 'edge');
            for (const [hk, hv] of Object.entries(corsHeaders(request))) {
              hitHeaders.set(hk, hv);
            }
            return new Response(edgeHit.body, {
              status: edgeHit.status,
              headers: hitHeaders
            });
          }
        }
        const built = await buildCatalogEmojiGlb(rawId, {
          readCachedGlb: d1Adapter.readCatalogEmojiGlb,
          writeCachedGlb: d1Adapter.writeCatalogEmojiGlb
        });
        const emojiResp = new Response(built.bytes, {
          status: 200,
          headers: {
            'Content-Type': 'model/gltf-binary',
            'Cache-Control': 'public, max-age=604800, s-maxage=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
            'X-Emoji-Cache': built.cacheHit || 'origin',
            ...corsHeaders(request)
          }
        });
        if (edgeCache && edgeCacheKey) {
          const edgePut = edgeCache.put(edgeCacheKey, emojiResp.clone()).catch(() => {});
          if (ctx && typeof ctx.waitUntil === 'function') {
            ctx.waitUntil(edgePut);
          }
        }
        return emojiResp;
      } catch (err) {
        return jsonResponse({ error: err?.message || 'Could not generate 3D emoji model.' }, 400, request);
      }
    }

    if (pathname === '/api/models/validate-url' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Authentication required' }, 401, request);
      try {
        await checkRateLimit(d1Adapter, {
          scope: 'model_url',
          key: user.id,
          windowSec: 60,
          maxRequests: 100
        });
      } catch (err) {
        return jsonResponse({ error: err.message }, err?.statusCode || 429, request);
      }
      const body = await request.json().catch(() => ({}));
      const catalogItemId = String(body?.catalogItemId || '').trim();
      const catItem = catalogItemId
        ? resolveCatalogItemReference({ catalogItemId, apiOrigin: url.origin })
        : null;
      if (catalogItemId && !catItem) {
        return jsonResponse(
          { valid: false, error: `Invalid catalogItemId "${catalogItemId}".` },
          400,
          request
        );
      }
      const modelUrl = String(body?.modelUrl || body?.url || catItem?.modelUrl || '').trim();
      const formatHint = String(body?.modelFormat || body?.format || catItem?.modelFormat || '').trim();
      const parcelId = String(body?.parcelId || '').trim();
      const modelScale = Number(body?.modelScale ?? body?.scale ?? 1);
      const anchorOffset = body?.anchorOffset && typeof body.anchorOffset === 'object' ? body.anchorOffset : {};
      const checked = await validate3dModelUrl(modelUrl, {
        formatHint,
        db: d1Adapter,
        gatewayBase: cfg.ipfsGateway
      });
      let landFit = null;
      if (checked.valid && parcelId) {
        landFit = await inspectParcelFitForModel(d1Adapter, {
          parcelId,
          bbox: checked.stats?.bbox || null,
          modelScale: Number.isFinite(modelScale) && modelScale > 0 ? modelScale : 1,
          anchorOffset
        });
      }
      return jsonResponse(
        {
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
        },
        checked.valid ? 200 : 400,
        request
      );
    }

    const ogUtf8Encoder = new TextEncoder();

    function buildRangeAwareWorkerResponse({
      bytes,
      contentType,
      extraHeaders = {}
    }) {
      const payload = buildRangeAwareResponsePayload({
        bytes,
        rangeHeader: request.headers.get('Range') || ''
      });
      const outHeaders = new Headers(extraHeaders);
      outHeaders.delete('Content-Encoding');
      outHeaders.delete('Content-Range');
      outHeaders.set('Content-Type', contentType);
      outHeaders.set('Content-Length', String(payload.contentLength));
      outHeaders.set('Accept-Ranges', 'bytes');
      outHeaders.set('Content-Disposition', 'inline');
      if (payload.contentRange) {
        outHeaders.set('Content-Range', payload.contentRange);
      }
      return new Response(
        request.method === 'HEAD' || payload.status === 416 ? null : payload.body,
        {
          status: payload.status,
          headers: outHeaders
        }
      );
    }

    async function matchOgEdgeCache(cacheKeyUrl) {
      try {
        const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
        if (!edgeCache) return null;
        const hit = await edgeCache.match(new Request(cacheKeyUrl, { method: 'GET' }));
        if (!hit || !hit.ok) return null;
        const buf = await hit.arrayBuffer();
        return {
          bytes: new Uint8Array(buf),
          contentType: hit.headers.get('Content-Type') || 'application/octet-stream',
          cacheControl: hit.headers.get('Cache-Control') || '',
          ogSource: hit.headers.get('X-OG-Source') || '',
          ogContentSig: hit.headers.get('X-OG-Content-Sig') || ''
        };
      } catch {
        return null;
      }
    }

    function storeOgEdgeCache(
      cacheKeyUrl,
      { bytes, contentType, cacheControl, ogSource = '', ogContentSig = '' }
    ) {
      try {
        const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
        if (!edgeCache || !bytes?.byteLength) return;
        const putHeaders = new Headers({
          'Content-Type': contentType,
          'Content-Length': String(bytes.byteLength),
          'Cache-Control': cacheControl || 'public, max-age=60, s-maxage=120',
          'Accept-Ranges': 'bytes',
          'Content-Disposition': 'inline'
        });
        if (ogSource) putHeaders.set('X-OG-Source', ogSource);
        if (ogContentSig) putHeaders.set('X-OG-Content-Sig', ogContentSig);
        const putPromise = edgeCache
          .put(
            new Request(cacheKeyUrl, { method: 'GET' }),
            new Response(bytes, { status: 200, headers: putHeaders })
          )
          .catch(() => {});
        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(putPromise);
        }
      } catch {
        // ignore cache write failures on unsupported runtimes
      }
    }

    function purgeOgEdgeCache({ parcelId = '', sculptureId = '', parcelIds = [], sculptureIds = [] } = {}) {
      try {
        const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
        if (!edgeCache) return;
        const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, '');
        const deletes = [];
        const pidSet = new Set();
        const addPid = (raw) => {
          const clean = String(raw || '').trim().toUpperCase();
          if (clean) pidSet.add(clean);
        };
        addPid(parcelId);
        if (Array.isArray(parcelIds)) for (const p of parcelIds) addPid(p);
        for (const rawPid of pidSet) {
          const cleanPid = encodeURIComponent(rawPid);
          deletes.push(
            edgeCache.delete(new Request(`${url.origin}/share/land/${cleanPid}`, { method: 'GET' })),
            edgeCache.delete(new Request(`${url.origin}/api/og/land/${cleanPid}.png`, { method: 'GET' })),
            edgeCache.delete(new Request(`${publicOrigin}/__og_spa__/parcel/${cleanPid}`, { method: 'GET' }))
          );
        }
        const sidSet = new Set();
        const addSid = (raw) => {
          const clean = String(raw || '').trim();
          if (clean) sidSet.add(clean);
        };
        addSid(sculptureId);
        if (Array.isArray(sculptureIds)) for (const s of sculptureIds) addSid(s);
        for (const rawSid of sidSet) {
          const cleanSid = encodeURIComponent(rawSid);
          deletes.push(
            edgeCache.delete(new Request(`${url.origin}/share/sculpture/${cleanSid}`, { method: 'GET' })),
            edgeCache.delete(new Request(`${url.origin}/api/og/sculpture/${cleanSid}.png`, { method: 'GET' })),
            edgeCache.delete(new Request(`${publicOrigin}/__og_spa__/sculpture/${cleanSid}`, { method: 'GET' }))
          );
        }
        if (deletes.length === 0) return;
        invalidateLandsListCache(env, ctx);
        const purge = Promise.allSettled(deletes);
        if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(purge);
      } catch {
        // ignore edge cache purge errors
      }
    }

    function purgeOgEdgeCacheFromPayloads(sources = []) {
      const { parcelIds, sculptureIds } = extractOgPurgeTargets(sources);
      if (parcelIds.length > 0 || sculptureIds.length > 0) {
        purgeOgEdgeCache({ parcelIds, sculptureIds });
      }
    }

    async function loadFastSculptureForOg(rawId) {
      if (!env?.DB || !rawId) {
        return {
          sculptureObj: { id: rawId, title: '3D Artwork', voxels: [] },
          parcelObj: null
        };
      }
      const row = await env.DB.prepare(
        `SELECT s.id, s.title, s.description, s.parcel_id, s.place_name,
                s.voxel_count, s.preview_data_url, s.og_preview_url, s.created_at,
                m.model_format AS custom_model_format,
                COALESCE(a.current_rev, 1) AS current_rev,
                COALESCE(pc.custom_name, '') AS parcel_custom_name,
                COALESCE(pc.updated_at, '') AS parcel_updated_at
         FROM sculptures s
         LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
         LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
         LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
         WHERE s.id = ? AND s.hidden = 0
         LIMIT 1`
      )
        .bind(rawId)
        .first()
        .catch(() => null);
      if (!row) {
        return {
          sculptureObj: { id: rawId, title: '3D Artwork', voxels: [] },
          parcelObj: null
        };
      }
      const sculptureObj = {
        id: row.id,
        title: row.title || '3D Artwork',
        description: row.description || '',
        parcelId: row.parcel_id || '',
        parcelName: row.parcel_custom_name || '',
        placeName: row.place_name || '',
        modelType: row.custom_model_format ? 'custom-3d' : 'voxel',
        voxelCount: Number(row.voxel_count || 0),
        voxels: [],
        previewDataUrl: row.preview_data_url || '',
        ogPreviewUrl: row.og_preview_url || '',
        currentRev: Number(row.current_rev || 1),
        createdAt: row.created_at || '',
        updatedAt: row.parcel_updated_at || row.created_at || ''
      };
      const parcelObj = row.parcel_id
        ? {
            parcelId: row.parcel_id,
            customName: row.parcel_custom_name || '',
            placeName: row.place_name || '',
            updatedAt: row.parcel_updated_at || ''
          }
        : null;
      return { sculptureObj, parcelObj };
    }

    async function readStoredOgImageBytes(storedUrl) {
      const raw = String(storedUrl || '').trim();
      if (!raw) return null;
      if (raw.startsWith('data:image/')) {
        return decodeOgImageDataUrl(raw);
      }
      const mediaMatch = raw.match(/\/api\/media\/((?:previews|profiles)\/[a-zA-Z0-9/_.-]{3,200})$/);
      if (mediaMatch && env?.MEDIA_BUCKET) {
        const key = mediaMatch[1];
        if (!key.includes('..')) {
          const obj = await env.MEDIA_BUCKET.get(key).catch(() => null);
          if (obj) {
            const buf = await obj.arrayBuffer();
            const mime = String(obj.httpMetadata?.contentType || 'image/png').toLowerCase();
            return { bytes: new Uint8Array(buf), mime };
          }
        }
      }
      return null;
    }

    const landOgMatch = pathname.match(/^\/api\/og\/land\/([^/]+?)(?:\.png)?$/i);
    if (landOgMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const rawId = decodeURIComponent(landOgMatch[1] || '').trim();
      const slugHint = String(url.searchParams.get('slug') || '').replace(/-/g, ' ').trim();
      const hasVersion = Boolean(url.searchParams.get('v'));
      const cacheKeyUrl = `${url.origin}${pathname}${hasVersion ? `?v=${encodeURIComponent(url.searchParams.get('v'))}` : ''}`;
      const cached = await matchOgEdgeCache(cacheKeyUrl);
      if (cached) {
        return buildRangeAwareWorkerResponse({
          bytes: cached.bytes,
          contentType: cached.contentType,
          extraHeaders: {
            'Cache-Control':
              cached.cacheControl ||
              (hasVersion
                ? 'public, max-age=300, s-maxage=600'
                : 'public, max-age=60, must-revalidate'),
            'X-Content-Type-Options': 'nosniff',
            'X-OG-Source': cached.ogSource || 'edge-cache',
            'X-OG-Content-Sig': cached.ogContentSig || '',
            'X-OG-Cache': 'HIT',
            ...corsHeaders(request)
          }
        });
      }
      let detail = null;
      try {
        detail = await getPublicParcelDetail(d1Adapter, { parcelOrSlug: rawId });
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
        const stored = await readStoredOgImageBytes(customUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'custom-owner';
        } else {
          outBytes = await renderBrandLogoOgPng();
          ogSource = 'brand-logo-fallback';
        }
      } else if (ogMode === 'auto' && autoUrl && autoSig && autoSig === liveSig) {
        const stored = await readStoredOgImageBytes(autoUrl);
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
        // Prefer the previously captured real 3D mesh render over a generic diamond beacon
        // (only when visible artwork count matches and >=1 custom-3D mesh has no inline voxels).
        const stored = await readStoredOgImageBytes(autoUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'auto-3d-stale-mesh';
        }
      }

      if (!outBytes) {
        // Opportunistically fetch R2 PNG thumbnails for custom-3d sculptures lacking voxels
        const previewImagesById = {};
        if (ogMode !== 'logo' && env?.MEDIA_BUCKET && parcelSculptures.length > 0) {
          const thumbCandidates = parcelSculptures
            .filter(
              (s) =>
                s &&
                !s.hidden &&
                s.id &&
                !(Array.isArray(s.voxels) && s.voxels.length > 0) &&
                ((s.previewDataUrl && !String(s.previewDataUrl).startsWith('data:')) ||
                  (s.ogPreviewUrl && !String(s.ogPreviewUrl).startsWith('data:')))
            )
            .slice(0, 5);
          if (thumbCandidates.length > 0) {
            await Promise.allSettled(
              thumbCandidates.map(async (s) => {
                const candidates = [s.previewDataUrl, s.ogPreviewUrl].filter(
                  (u) => u && !String(u).startsWith('data:')
                );
                for (const candidateUrl of candidates) {
                  const stored = await readStoredOgImageBytes(candidateUrl);
                  if (
                    stored?.bytes?.length &&
                    (stored.mime === 'image/png' || stored.mime === 'image/jpeg' || stored.mime === 'image/jpg')
                  ) {
                    previewImagesById[s.id] = stored.bytes;
                    break;
                  }
                }
              })
            );
          }
        }
        outBytes = await renderLandOgPng({
          parcel: parcelObj,
          sculptures: parcelSculptures,
          mode: ogMode === 'logo' ? 'logo' : 'auto',
          previewImagesById
        });
        ogSource = ogMode === 'logo' ? 'brand-logo' : 'dynamic-isometric';
      }

      const cacheControl =
        ogSource === 'dynamic-isometric' || ogSource === 'auto-3d-stale-mesh'
          ? 'public, max-age=30, s-maxage=45, must-revalidate'
          : hasVersion
            ? 'public, max-age=300, s-maxage=900'
            : 'public, max-age=60, must-revalidate';
      storeOgEdgeCache(cacheKeyUrl, {
        bytes: outBytes,
        contentType: outMime,
        cacheControl,
        ogSource,
        ogContentSig: liveSig
      });
      return buildRangeAwareWorkerResponse({
        bytes: outBytes,
        contentType: outMime,
        extraHeaders: {
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
          'X-OG-Source': ogSource,
          'X-OG-Content-Sig': liveSig,
          'X-OG-Cache': 'MISS',
          ...corsHeaders(request)
        }
      });
    }

    if (
      /^\/api\/og\/region(?:\.png)?$/i.test(pathname) &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const regionSpec = parseRegionFromSearchParams(url.searchParams);
      if (!regionSpec) {
        return jsonResponse(
          { error: 'Valid region name and coordinates or bbox are required' },
          400,
          request
        );
      }
      const shareVer = String(url.searchParams.get('v') || '').trim();
      const canonicalQs = buildRegionQueryString(regionSpec, { version: shareVer });
      const cacheKeyUrl = `${url.origin}/api/og/region.png?${canonicalQs}`;
      const cached = await matchOgEdgeCache(cacheKeyUrl);
      if (cached) {
        return buildRangeAwareWorkerResponse({
          bytes: cached.bytes,
          contentType: 'image/png',
          extraHeaders: {
            'Cache-Control': shareVer
              ? 'public, max-age=300, s-maxage=600'
              : 'public, max-age=60, s-maxage=60, must-revalidate',
            'X-Content-Type-Options': 'nosniff',
            'X-OG-Source': 'dynamic-region-isometric',
            'X-OG-Cache': 'HIT',
            ...corsHeaders(request)
          }
        });
      }
      const loaded = await loadRegionLandsAndSculpturesFromDb(d1Adapter, regionSpec, {
        includeGeometry: true,
        maxLands: 8,
        maxObjectsPerLand: 3
      });
      // Read up to 8 stored R2/inline PNG & JPEG 3D previews in parallel (1 hero preview per land prism)
      const previewImagesById = {};
      const landPreviewImagesById = {};
      const featuredLands = (loaded.matched?.lands || []).slice(0, 8);
      if (featuredLands.length > 0) {
        const isSupportedRaster = (mime = '') => {
          const m = String(mime || '').toLowerCase();
          return m === 'image/png' || m === 'image/jpeg' || m === 'image/jpg';
        };
        await Promise.allSettled(
          featuredLands.map(async (landEntry) => {
            const keyObjs = (landEntry.keyObjects || []).slice(0, 2);
            const hasInlineVoxelHero = keyObjs.some(
              (o) => Array.isArray(o?.voxels) && o.voxels.length > 0
            );
            if (hasInlineVoxelHero) return;
            for (const obj of keyObjs) {
              if (!obj?.id) continue;
              const urls = [obj.previewDataUrl, obj.ogPreviewUrl].filter(Boolean);
              let foundObjThumb = false;
              for (const u of urls) {
                const stored = await readStoredOgImageBytes(u);
                if (stored?.bytes?.length && isSupportedRaster(stored.mime)) {
                  previewImagesById[obj.id] = stored.bytes;
                  foundObjThumb = true;
                  break;
                }
              }
              if (foundObjThumb) return;
            }
            const p = landEntry.parcel || {};
            const pMode = normalizeLandOgImageMode(p.ogImageMode);
            if (pMode === 'logo') return;
            const landUrls =
              pMode === 'custom'
                ? [p.ogCustomImageUrl]
                : [p.ogPreviewImageUrl];
            for (const u of landUrls.filter(Boolean)) {
              const stored = await readStoredOgImageBytes(u);
              if (stored?.bytes?.length && isSupportedRaster(stored.mime)) {
                landPreviewImagesById[landEntry.parcelId] = stored.bytes;
                return;
              }
            }
          })
        );
      }
      const publicOrigin = String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, '');
      const meta = buildRegionOgMetadata({
        region: regionSpec,
        matched: loaded.matched,
        apiOrigin: url.origin,
        publicUrl: publicOrigin
      });
      const outBytes = await renderRegionOgPng({
        region: regionSpec,
        matched: loaded.matched,
        previewImagesById,
        landPreviewImagesById
      });
      const thumbCount =
        Object.keys(previewImagesById).length + Object.keys(landPreviewImagesById).length;
      const cacheControl = shareVer
        ? 'public, max-age=300, s-maxage=600'
        : 'public, max-age=60, s-maxage=60, must-revalidate';
      storeOgEdgeCache(cacheKeyUrl, {
        bytes: outBytes,
        contentType: 'image/png',
        cacheControl
      });
      return buildRangeAwareWorkerResponse({
        bytes: outBytes,
        contentType: 'image/png',
        extraHeaders: {
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
          'X-OG-Source': 'dynamic-region-isometric',
          'X-OG-Content-Sig': meta?.contentSig || '',
          'X-OG-Region-Lands': String(loaded.matched?.totalLands ?? 0),
          'X-OG-Region-Thumbs': String(thumbCount),
          'X-OG-Cache': 'MISS',
          ...corsHeaders(request)
        }
      });
    }

    if (
      /^\/share\/region$/i.test(pathname) &&
      (request.method === 'GET' || request.method === 'HEAD')
    ) {
      const regionSpec = parseRegionFromSearchParams(url.searchParams);
      if (!regionSpec) {
        return new Response('Valid region name and coordinates or bbox are required', {
          status: 400,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      }
      const shareVer = String(url.searchParams.get('v') || '').trim();
      const canonicalQs = buildRegionQueryString(regionSpec, { version: shareVer });
      const cacheKeyUrl = `${url.origin}/share/region?${canonicalQs}`;
      const cached = await matchOgEdgeCache(cacheKeyUrl);
      if (cached) {
        return buildRangeAwareWorkerResponse({
          bytes: cached.bytes,
          contentType: 'text/html; charset=utf-8',
          extraHeaders: {
            'Cache-Control': 'public, max-age=30, s-maxage=30, must-revalidate',
            'X-OG-Cache': 'HIT'
          }
        });
      }
      const loaded = await loadRegionLandsAndSculpturesFromDb(d1Adapter, regionSpec, {
        includeGeometry: false,
        maxLands: 12,
        maxObjectsPerLand: 4
      });
      const html = buildRegionSharePageHtml({
        region: regionSpec,
        matched: loaded.matched,
        apiOrigin: url.origin,
        publicUrl: String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, '')
      });
      const htmlBytes = ogUtf8Encoder.encode(html);
      storeOgEdgeCache(cacheKeyUrl, {
        bytes: htmlBytes,
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'public, max-age=30, s-maxage=30, must-revalidate'
      });
      return buildRangeAwareWorkerResponse({
        bytes: htmlBytes,
        contentType: 'text/html; charset=utf-8',
        extraHeaders: {
          'Cache-Control': 'public, max-age=30, s-maxage=30, must-revalidate',
          'X-OG-Cache': 'MISS'
        }
      });
    }

    const landShareMatch = pathname.match(/^\/share\/land\/([^/]+)$/i);
    if (landShareMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const rawId = decodeURIComponent(landShareMatch[1] || '').trim();
      const slugHint = String(url.searchParams.get('slug') || '').replace(/-/g, ' ').trim();
      const shareVer = String(url.searchParams.get('v') || '').trim();
      const cacheKeyUrl = `${url.origin}${pathname}${shareVer ? `?v=${encodeURIComponent(shareVer)}` : ''}`;
      const cached = await matchOgEdgeCache(cacheKeyUrl);
      if (cached) {
        return buildRangeAwareWorkerResponse({
          bytes: cached.bytes,
          contentType: 'text/html; charset=utf-8',
          extraHeaders: {
            'Cache-Control': 'public, max-age=30, s-maxage=30, must-revalidate',
            'X-OG-Cache': 'HIT'
          }
        });
      }
      let detail = null;
      try {
        detail = await getPublicParcelDetail(d1Adapter, { parcelOrSlug: rawId });
      } catch {
        detail = { parcel: { parcelId: rawId, customName: slugHint }, sculptures: [] };
      }
      const html = buildLandSharePageHtml({
        parcelId: rawId,
        parcel: detail?.parcel || { parcelId: rawId, customName: slugHint },
        sculptures: detail?.sculptures || [],
        apiOrigin: url.origin,
        publicUrl: String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, '')
      });
      const htmlBytes = ogUtf8Encoder.encode(html);
      storeOgEdgeCache(cacheKeyUrl, {
        bytes: htmlBytes,
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'public, max-age=30, s-maxage=30, must-revalidate'
      });
      return buildRangeAwareWorkerResponse({
        bytes: htmlBytes,
        contentType: 'text/html; charset=utf-8',
        extraHeaders: {
          'Cache-Control': 'public, max-age=30, s-maxage=30, must-revalidate',
          'X-OG-Cache': 'MISS'
        }
      });
    }

    const sculptureOgMatch = pathname.match(/^\/api\/og\/sculpture\/([^/]+?)(?:\.png)?$/i);
    if (sculptureOgMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const rawId = decodeURIComponent(sculptureOgMatch[1] || '').trim();
      const hasVersion = Boolean(url.searchParams.get('v'));
      const cacheKeyUrl = `${url.origin}${pathname}${hasVersion ? `?v=${encodeURIComponent(url.searchParams.get('v'))}` : ''}`;
      const cached = await matchOgEdgeCache(cacheKeyUrl);
      if (cached) {
        return buildRangeAwareWorkerResponse({
          bytes: cached.bytes,
          contentType: cached.contentType,
          extraHeaders: {
            'Cache-Control':
              cached.cacheControl ||
              (hasVersion
                ? 'public, max-age=300, s-maxage=600'
                : 'public, max-age=60, must-revalidate'),
            'X-Content-Type-Options': 'nosniff',
            'X-OG-Source': cached.ogSource || 'edge-cache',
            'X-OG-Content-Sig': cached.ogContentSig || '',
            'X-OG-Cache': 'HIT',
            ...corsHeaders(request)
          }
        });
      }
      const { sculptureObj, parcelObj } = await loadFastSculptureForOg(rawId);
      const liveSig = computeSculptureOgContentSig({
        sculpture: sculptureObj,
        parcel: parcelObj
      });
      let outBytes = null;
      let outMime = 'image/png';
      let ogSource = 'dynamic-sculpture';

      if (sculptureObj?.ogPreviewUrl) {
        const stored = await readStoredOgImageBytes(sculptureObj.ogPreviewUrl);
        if (stored?.bytes?.length) {
          outBytes = stored.bytes;
          outMime = stored.mime || 'image/png';
          ogSource = 'sculpture-3d-og';
        }
      }
      if (!outBytes) {
        let previewImageBytes = null;
        if (
          sculptureObj?.previewDataUrl &&
          !String(sculptureObj.previewDataUrl).startsWith('data:') &&
          sculptureObj.voxelCount === 0
        ) {
          const thumbStored = await readStoredOgImageBytes(sculptureObj.previewDataUrl).catch(() => null);
          if (thumbStored?.bytes?.length && thumbStored.mime === 'image/png') {
            previewImageBytes = thumbStored.bytes;
          }
        }
        if (!previewImageBytes && sculptureObj.voxelCount > 0 && env?.DB) {
          const voxRow = await env.DB.prepare('SELECT voxels_json FROM sculptures WHERE id = ? LIMIT 1')
            .bind(rawId)
            .first()
            .catch(() => null);
          if (voxRow?.voxels_json) {
            try {
              sculptureObj.voxels = JSON.parse(voxRow.voxels_json);
            } catch {
              sculptureObj.voxels = [];
            }
          }
        }
        outBytes = await renderSculptureOgPng({
          sculpture: sculptureObj,
          parcel: parcelObj,
          previewImageBytes
        });
      }
      const cacheControl =
        ogSource === 'dynamic-sculpture'
          ? 'public, max-age=30, s-maxage=45, must-revalidate'
          : hasVersion
            ? 'public, max-age=300, s-maxage=900'
            : 'public, max-age=60, must-revalidate';
      storeOgEdgeCache(cacheKeyUrl, {
        bytes: outBytes,
        contentType: outMime,
        cacheControl,
        ogSource,
        ogContentSig: liveSig
      });
      return buildRangeAwareWorkerResponse({
        bytes: outBytes,
        contentType: outMime,
        extraHeaders: {
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
          'X-OG-Source': ogSource,
          'X-OG-Content-Sig': liveSig,
          'X-OG-Cache': 'MISS',
          ...corsHeaders(request)
        }
      });
    }

    const sculptureShareMatch = pathname.match(/^\/share\/sculpture\/([^/]+)$/i);
    if (sculptureShareMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const rawId = decodeURIComponent(sculptureShareMatch[1] || '').trim();
      const shareVer = String(url.searchParams.get('v') || '').trim();
      const cacheKeyUrl = `${url.origin}${pathname}${shareVer ? `?v=${encodeURIComponent(shareVer)}` : ''}`;
      const cached = await matchOgEdgeCache(cacheKeyUrl);
      if (cached) {
        return buildRangeAwareWorkerResponse({
          bytes: cached.bytes,
          contentType: 'text/html; charset=utf-8',
          extraHeaders: {
            'Cache-Control': 'public, max-age=30, s-maxage=30, must-revalidate',
            'X-OG-Cache': 'HIT'
          }
        });
      }
      const { sculptureObj, parcelObj } = await loadFastSculptureForOg(rawId);
      const html = buildSculptureSharePageHtml({
        sculptureId: rawId,
        sculpture: sculptureObj,
        parcel: parcelObj,
        apiOrigin: url.origin,
        publicUrl: String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, '')
      });
      const htmlBytes = ogUtf8Encoder.encode(html);
      storeOgEdgeCache(cacheKeyUrl, {
        bytes: htmlBytes,
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'public, max-age=30, s-maxage=30, must-revalidate'
      });
      return buildRangeAwareWorkerResponse({
        bytes: htmlBytes,
        contentType: 'text/html; charset=utf-8',
        extraHeaders: {
          'Cache-Control': 'public, max-age=30, s-maxage=30, must-revalidate',
          'X-OG-Cache': 'MISS'
        }
      });
    }

    const landDetailMatch = pathname.match(/^\/api\/lands\/([^/]+)$/);
    if (
      landDetailMatch &&
      request.method === 'GET' &&
      !['scout', 'mine', 'claim'].includes(landDetailMatch[1].toLowerCase())
    ) {
      try {
        const out = await getPublicParcelDetail(d1Adapter, {
          parcelOrSlug: decodeURIComponent(landDetailMatch[1])
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Virtual Land not found' },
          err?.statusCode || 404,
          request
        );
      }
    }

    const landViewMatch = pathname.match(/^\/api\/lands\/([^/]+)\/view$/);
    if (landViewMatch && request.method === 'POST') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const body = await request.json().catch(() => ({}));
        const viewerKey = buildViewerDedupKey({
          userId: caller?.id || '',
          sessionId: String(body.sessionId || ''),
          ip: String(request.headers.get('cf-connecting-ip') || ''),
          userAgent: String(request.headers.get('user-agent') || '')
        });
        const out = await recordLandView(d1Adapter, {
          parcelId: decodeURIComponent(landViewMatch[1]),
          viewType: body.viewType === 'in_person' ? 'in_person' : 'page',
          viewerKey,
          lat: body.lat,
          lng: body.lng
        });
        if (caller?.id) {
          await recordSnapshotLandVisit(d1Adapter, {
            userSub: caller.id,
            parcelId: decodeURIComponent(landViewMatch[1])
          }).catch(() => null);
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not record land view' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landSettingsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/settings$/);
    if (landSettingsMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landSettingsMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('land_settings', {
          user,
          resourceKey: parcelId,
          duplicatePayload: [
            parcelId,
            String(body?.chatName ?? body?.chat_name ?? ''),
            String(body?.chatAccessMode ?? body?.chat_access_mode ?? '')
          ]
        });
        const out = await updateLandSettings(d1Adapter, {
          parcelId,
          user,
          body
        });
        purgeOgEdgeCache({ parcelId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Settings update failed', { user, scope: 'land_settings' });
      }
    }

    const landOgSettingsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/og-settings$/);
    if (landOgSettingsMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landOgSettingsMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('media_upload', { user, resourceKey: parcelId });
        if (typeof body?.customImageDataUrl === 'string' && body.customImageDataUrl) {
          await checkOrRecordMediaUploadDedupe(d1Adapter, {
            actorKey: `user:${user.id}`,
            scope: 'land_og',
            content: body.customImageDataUrl
          });
        } else if (body?.backfillOnly && typeof body?.autoPreviewDataUrl === 'string' && body.autoPreviewDataUrl) {
          await checkOrRecordMediaUploadDedupe(d1Adapter, {
            actorKey: `user:${user.id}`,
            scope: 'land_og_backfill',
            content: body.autoPreviewDataUrl
          });
        }
        const out = await updateLandOgSettings(d1Adapter, {
          parcelId,
          user,
          body,
          offloadImageFn: ({ dataUrl, prefix, id }) =>
            offloadDataUrlToR2(env, { dataUrl, prefix, id, origin: url.origin })
        });
        purgeOgEdgeCache({ parcelId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'OG preview settings update failed', {
          user,
          scope: 'media_upload'
        });
      }
    }

    const sculptureOgUploadMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/og-preview$/);
    if (sculptureOgUploadMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const sculptureId = decodeURIComponent(sculptureOgUploadMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('media_upload', { user, resourceKey: sculptureId });
        if (typeof body?.previewDataUrl === 'string' && body.previewDataUrl) {
          await checkOrRecordMediaUploadDedupe(d1Adapter, {
            actorKey: `user:${user.id}`,
            scope: 'sculpture_og',
            content: body.previewDataUrl
          });
        }
        const out = await updateSculptureOgPreview(d1Adapter, {
          sculptureId,
          user,
          previewDataUrl: body?.previewDataUrl || '',
          backfillOnly: Boolean(body?.backfillOnly),
          offloadImageFn: ({ dataUrl, prefix, id }) =>
            offloadDataUrlToR2(env, { dataUrl, prefix, id, origin: url.origin })
        });
        purgeOgEdgeCache({ sculptureId, parcelId: out?.parcelId || '' });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Sculpture OG preview upload failed', {
          user,
          scope: 'media_upload'
        });
      }
    }

    const sculptureThumbBackfillMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/thumbnail-preview$/);
    if (sculptureThumbBackfillMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const sculptureId = decodeURIComponent(sculptureThumbBackfillMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('media_upload', { user, resourceKey: sculptureId });
        const out = await backfillSculptureThumbnailPreview(d1Adapter, {
          sculptureId,
          user,
          previewDataUrl: body?.previewDataUrl || '',
          offloadImageFn: ({ dataUrl, prefix, id, maxBytes }) =>
            offloadDataUrlToR2(env, { dataUrl, prefix, id, origin: url.origin, maxBytes })
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Sculpture thumbnail preview backfill failed', {
          user,
          scope: 'media_upload'
        });
      }
    }

    // --- SPRAY.LAND Framework PR1 Routes: Triggers, Links, Proposal Queues & Land DAO Governance ---

    const landTriggersAuditMatch = pathname.match(/^\/api\/lands\/([^/]+)\/triggers\/audit$/);
    if (landTriggersAuditMatch && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landTriggersAuditMatch[1]);
        const out = await listTriggerAuditLog(d1Adapter, {
          parcelId,
          triggerId: url.searchParams.get('triggerId') || '',
          limit: Number(url.searchParams.get('limit') || 50)
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to read trigger audit log' }, err?.statusCode || 400, request);
      }
    }

    const landTriggersMatch = pathname.match(/^\/api\/lands\/([^/]+)\/triggers$/);
    if (landTriggersMatch) {
      const parcelId = decodeURIComponent(landTriggersMatch[1]);
      if (request.method === 'GET') {
        try {
          const user = await getAuthUser(request, env, cfg);
          const out = await listTriggers(d1Adapter, {
            parcelId,
            sculptureId: url.searchParams.get('sculptureId') || '',
            user,
            includeHidden: url.searchParams.get('includeHidden') === '1',
            unlockSecret: url.searchParams.get('unlockSecret') || ''
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse({ error: err.message || 'Failed to list triggers' }, err?.statusCode || 400, request);
        }
      }
      if (request.method === 'POST') {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        try {
          const body = await request.json().catch(() => ({}));
          await guardWorkerWrite('trigger_create', { user, resourceKey: parcelId });
          const out = await createTriggerOrPropose(d1Adapter, {
            parcelId,
            input: body,
            user,
            signerAddress: body?.signerAddress || '',
            signature: body?.signature || '',
            nonce: body?.nonce || '',
            asProposal: Boolean(body?.asProposal),
            lat: body?.lat,
            lng: body?.lng,
            accuracy: body?.accuracy,
            notifyMobileFn: notifyWorkerMobile
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return workerWriteError(err, 'Trigger creation failed', { user, scope: 'trigger_create' });
        }
      }
    }

    const fireTriggerMatch = pathname.match(/^\/api\/triggers\/([^/]+)\/fire$/);
    if (fireTriggerMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      try {
        const triggerId = decodeURIComponent(fireTriggerMatch[1]);
        const body = await request.json().catch(() => ({}));
        if (user) {
          await guardWorkerWrite('trigger_fire', { user, resourceKey: triggerId });
        }
        const out = await fireTrigger(d1Adapter, {
          triggerId,
          user,
          chatCommand: body?.chatCommand || '',
          unlockSecret: body?.unlockSecret || '',
          lat: body?.lat,
          lng: body?.lng,
          eventData: body?.eventData || {}
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Trigger execution failed', { user, scope: 'trigger_fire' });
      }
    }

    const landLinksMatch = pathname.match(/^\/api\/lands\/([^/]+)\/links$/);
    if (landLinksMatch) {
      const parcelId = decodeURIComponent(landLinksMatch[1]);
      if (request.method === 'GET') {
        try {
          const user = await getAuthUser(request, env, cfg);
          const out = await listLinks(d1Adapter, {
            parcelId,
            sculptureId: url.searchParams.get('sculptureId') || '',
            user,
            includeHidden: url.searchParams.get('includeHidden') === '1',
            unlockedTriggerIds: (url.searchParams.get('unlockedTriggerIds') || '')
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse({ error: err.message || 'Failed to list links' }, err?.statusCode || 400, request);
        }
      }
      if (request.method === 'POST') {
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        try {
          const body = await request.json().catch(() => ({}));
          await guardWorkerWrite('link_create', { user, resourceKey: parcelId });
          const out = await createLinkOrPropose(d1Adapter, {
            parcelId,
            input: body,
            user,
            signerAddress: body?.signerAddress || '',
            signature: body?.signature || '',
            asProposal: Boolean(body?.asProposal),
            lat: body?.lat,
            lng: body?.lng,
            accuracy: body?.accuracy,
            offloadPreviewFn: ({ dataUrl, linkId }) =>
              storeLinkMediaPreviewToR2(env, { dataUrl, linkId, origin: url.origin }),
            notifyMobileFn: notifyWorkerMobile
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return workerWriteError(err, 'Link creation failed', { user, scope: 'link_create' });
        }
      }
    }

    const deleteLinkMatch = pathname.match(/^\/api\/links\/([^/]+)$/);
    if (deleteLinkMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const linkId = decodeURIComponent(deleteLinkMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('link_create', { user, resourceKey: linkId });
        const out = await deleteLinkOrPropose(d1Adapter, {
          linkId,
          user,
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Link removal failed', { user, scope: 'link_create' });
      }
    }

    if (pathname === '/api/proposals' && request.method === 'GET') {
      try {
        const authUser = await getAuthUser(request, env, cfg);
        const parcelId = String(url.searchParams.get('parcelId') || '').trim();
        const rawParcelIds = String(url.searchParams.get('parcelIds') || '').trim();
        const governedOnly = url.searchParams.get('governedOnly') === '1';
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
            const gov = await listGovernedLandsForUser(d1Adapter, { user: authUser });
            parcelIds = (gov?.lands || []).map((l) => l.parcelId).filter(Boolean);
          }
        }
        const out = await listProposals(d1Adapter, {
          parcelId,
          parcelIds,
          queueType: url.searchParams.get('queueType') || '',
          status: url.searchParams.get('status') || '',
          proposerSub: url.searchParams.get('mine') === '1' ? authUser?.id || '' : '',
          limit: Number(url.searchParams.get('limit') || 50)
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to list proposals' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/proposals' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('proposal_create', { user, resourceKey: String(body?.parcelId || '') });
        const out = await createProposal(d1Adapter, {
          parcelId: body?.parcelId,
          sculptureId: body?.sculptureId || '',
          queueType: body?.queueType,
          action: body?.action,
          title: body?.title,
          summary: body?.summary || '',
          payload: body?.payload || {},
          user,
          signerAddress: body?.signerAddress || '',
          proposerSignature: body?.signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Proposal creation failed', { user, scope: 'proposal_create' });
      }
    }

    const landProposalsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/proposals$/);
    if (landProposalsMatch && request.method === 'GET') {
      try {
        const parcelId = decodeURIComponent(landProposalsMatch[1]);
        const out = await listProposals(d1Adapter, {
          parcelId,
          queueType: url.searchParams.get('queueType') || '',
          status: url.searchParams.get('status') || '',
          limit: Number(url.searchParams.get('limit') || 50)
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to list land proposals' }, err?.statusCode || 400, request);
      }
    }

    const proposalRespondMatch = pathname.match(/^\/api\/proposals\/([^/]+)\/respond$/);
    if (proposalRespondMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const proposalId = decodeURIComponent(proposalRespondMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('proposal_respond', { user, resourceKey: proposalId });
        const out = await respondToProposal(d1Adapter, {
          proposalId,
          decision: body?.decision,
          note: body?.note || '',
          featurePersistencePolicy: body?.featurePersistencePolicy || '',
          user,
          signerAddress: body?.signerAddress || '',
          signature: body?.signature || '',
          treasuryEip712Signature: body?.treasuryEip712Signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          offloadPreviewFn: ({ dataUrl, linkId }) =>
            storeLinkMediaPreviewToR2(env, { dataUrl, linkId, origin: url.origin }),
          notifyMobileFn: notifyWorkerMobile
        });
        if (String(body?.decision || '').trim().toLowerCase() === 'approve') {
          purgeOgEdgeCacheFromPayloads([out]);
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Proposal decision failed', { user, scope: 'proposal_respond' });
      }
    }

    const proposalDetailMatch = pathname.match(/^\/api\/proposals\/([^/]+)$/);
    if (proposalDetailMatch && request.method === 'GET') {
      try {
        const proposalId = decodeURIComponent(proposalDetailMatch[1]);
        const out = await getProposalStatus(d1Adapter, { proposalId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Proposal not found' }, err?.statusCode || 404, request);
      }
    }

    if (pathname === '/api/governance/lands' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await listGovernedLandsForUser(d1Adapter, { user });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to load governed lands' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/dao/eligible-lands' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await listDaoEligibleLandsForUser(d1Adapter, {
          user,
          onChainConfigured: Boolean(String(env?.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '').trim())
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Failed to load eligible DAO lands' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landDaoEligMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/eligibility$/);
    if (landDaoEligMatch && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landDaoEligMatch[1]);
        const out = await getLandDaoEligibilityPreview(d1Adapter, {
          parcelId,
          user,
          onChainConfigured: Boolean(String(env?.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '').trim())
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Failed to load DAO eligibility preview' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landDaoDismissMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/eligibility\/dismiss$/);
    if (landDaoDismissMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landDaoDismissMatch[1]);
        const body = await request.json().catch(() => ({}));
        const out = await dismissLandDaoEligibilityPrompt(d1Adapter, {
          parcelId,
          user,
          mode: body?.mode || 'reject',
          threshold: Number(body?.threshold || 0),
          waitTargetThreshold: Number(body?.waitTargetThreshold || 0),
          notificationId: String(body?.notificationId || '')
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Could not dismiss DAO eligibility prompt' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landDaoChallengeMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/challenge$/);
    if (landDaoChallengeMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landDaoChallengeMatch[1]);
        const roleCtx = await resolveActorLandRole(d1Adapter, { parcelId, user });
        if (roleCtx.isAgent || !roleCtx.isLandholderPreDao) {
          return jsonResponse(
            { error: 'Only the human Landholder can request a DAO activation challenge.' },
            403,
            request
          );
        }
        if (roleCtx.isDaoActive) {
          return jsonResponse({ error: 'This Land already has an active DAO.' }, 409, request);
        }
        const tsCfg = resolveTurnstileConfig(env);
        const challenge = await issueDaoActivationChallenge(d1Adapter, {
          parcelId: roleCtx.parcel.parcelId,
          userSub: user.id,
          turnstileSiteKey: tsCfg.siteKey,
          turnstileRequired: tsCfg.enabled
        });
        return jsonResponse(challenge, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Failed to issue verification challenge' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landDaoActivateMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/activate$/);
    if (landDaoActivateMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landDaoActivateMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('dao_activate', { user, resourceKey: parcelId });
        const roleCtx = await resolveActorLandRole(d1Adapter, { parcelId, user });
        if (roleCtx.isAgent || !roleCtx.isLandholderPreDao) {
          return jsonResponse(
            { error: `Only the current human Landholder can activate a Land DAO.` },
            403,
            request
          );
        }
        const curRow = await d1Adapter
          .get('SELECT custom_name FROM parcel_curations WHERE parcel_id = ?', [roleCtx.parcel.parcelId])
          .catch(() => null);
        const tsCfg = resolveTurnstileConfig(env);
        const remoteIp = String(
          request.headers.get('cf-connecting-ip') ||
            request.headers.get('x-forwarded-for')?.split(',')[0] ||
            ''
        ).trim();
        await verifyDaoActivationCaptcha(d1Adapter, {
          parcelId: roleCtx.parcel.parcelId,
          userSub: user.id,
          challengeId: body?.challengeId || '',
          selectedTileIds: body?.selectedTileIds || [],
          mathAnswer: body?.mathAnswer ?? '',
          powNonce: body?.powNonce ?? '',
          confirmPhrase: body?.confirmPhrase || '',
          landDisplayName: String(curRow?.custom_name || '').trim(),
          turnstileToken: body?.turnstileToken || body?.['cf-turnstile-response'] || '',
          turnstileSecret: tsCfg.enabled ? tsCfg.secret : '',
          turnstileHostnames: tsCfg.hostnames,
          remoteIp
        });
        const out = await activateLandDao(d1Adapter, {
          parcelId,
          preset: body?.preset || '3-of-5',
          requirePresenceChat: Boolean(body?.requirePresenceChat),
          requirePresenceProposals: Boolean(body?.requirePresenceProposals),
          requirePresenceMajorDecisions: Boolean(body?.requirePresenceMajorDecisions),
          requirePolMajorDecisions: Boolean(body?.requirePolMajorDecisions),
          finalCustomName:
            body?.finalCustomName !== undefined
              ? body.finalCustomName
              : body?.customName !== undefined
              ? body.customName
              : undefined,
          finalDescription:
            body?.finalDescription !== undefined
              ? body.finalDescription
              : body?.description !== undefined
              ? body.description
              : body?.curationNote !== undefined
              ? body.curationNote
              : undefined,
          treasuryContractAddress:
            body?.treasuryContractAddress || env?.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '',
          treasuryChainId: body?.treasuryChainId,
          user,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Land DAO activation failed', { user, scope: 'dao_activate' });
      }
    }

    const landDaoVoteMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/proposals\/([^/]+)\/vote$/);
    if (landDaoVoteMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const proposalId = decodeURIComponent(landDaoVoteMatch[2]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('dao_vote', { user, resourceKey: proposalId });
        const out = await voteDaoProposal(d1Adapter, {
          proposalId,
          decision: body?.decision,
          note: body?.note || '',
          featurePersistencePolicy: body?.featurePersistencePolicy || '',
          user,
          signerAddress: body?.signerAddress || '',
          signature: body?.signature || '',
          treasuryEip712Signature: body?.treasuryEip712Signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          offloadPreviewFn: ({ dataUrl, linkId }) =>
            storeLinkMediaPreviewToR2(env, { dataUrl, linkId, origin: url.origin }),
          notifyMobileFn: notifyWorkerMobile
        });
        if (String(body?.decision || '').trim().toLowerCase() === 'approve') {
          purgeOgEdgeCacheFromPayloads([out]);
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'DAO vote failed', { user, scope: 'dao_vote' });
      }
    }

    const landDaoProposalsMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/proposals$/);
    if (landDaoProposalsMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landDaoProposalsMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('proposal_create', { user, resourceKey: parcelId });
        const out = await createDaoProposal(d1Adapter, {
          parcelId,
          queueType: body?.queueType || 'dao_config',
          action: body?.action || 'update_dao_config',
          title: body?.title,
          summary: body?.summary || '',
          payload: body?.payload || {},
          sculptureId: body?.sculptureId || '',
          user,
          signerAddress: body?.signerAddress || '',
          proposerSignature: body?.signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'DAO proposal failed', { user, scope: 'proposal_create' });
      }
    }

    const landDaoTreasuryDepositMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao\/treasury\/deposits$/);
    if (landDaoTreasuryDepositMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landDaoTreasuryDepositMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('social_write', { user, resourceKey: parcelId });
        const out = await recordTreasuryDeposit(d1Adapter, {
          parcelId,
          tokenSymbol: body?.tokenSymbol || 'ETH',
          tokenAddress: body?.tokenAddress || '',
          amountWei: body?.amountWei,
          fromAddress: body?.fromAddress || '',
          txHash: body?.txHash || '',
          user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Treasury deposit record failed', { user, scope: 'social_write' });
      }
    }

    const landDaoTreasuryBundleMatch = pathname.match(
      /^\/api\/lands\/([^/]+)\/dao\/treasury\/proposals\/([^/]+)\/bundle$/
    );
    if (landDaoTreasuryBundleMatch && request.method === 'GET') {
      try {
        const parcelId = decodeURIComponent(landDaoTreasuryBundleMatch[1]);
        const proposalId = decodeURIComponent(landDaoTreasuryBundleMatch[2]);
        const out = await getTreasurySpendExecutionBundle(d1Adapter, { parcelId, proposalId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Treasury bundle not found' }, err?.statusCode || 404, request);
      }
    }

    const landDaoMatch = pathname.match(/^\/api\/lands\/([^/]+)\/dao$/);
    if (landDaoMatch && request.method === 'GET') {
      try {
        const parcelId = decodeURIComponent(landDaoMatch[1]);
        const user = await getAuthUser(request, env, cfg);
        const out = await getLandDao(d1Adapter, { parcelId, user });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to inspect Land DAO' }, err?.statusCode || 400, request);
      }
    }

    // ─── PR3: Transport (Viewport & Cross-Land Entity Movement) ───
    if (pathname === '/api/transport/viewport' && request.method === 'POST') {
      try {
        const user = await getAuthUser(request, env, cfg);
        const body = await request.json().catch(() => ({}));
        const out = await resolveViewportTransport(d1Adapter, {
          targetParcelId: body?.targetParcelId || '',
          linkId: body?.linkId || '',
          sourceParcelId: body?.sourceParcelId || '',
          user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Viewport transport failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/transport/propose' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('transport_propose', { user, resourceKey: body?.sculptureId || body?.targetParcelId || '' });
        const out = await proposeEntityTransport(d1Adapter, {
          sculptureId: body?.sculptureId,
          targetParcelId: body?.targetParcelId,
          linkId: body?.linkId || '',
          featurePersistencePolicy: body?.featurePersistencePolicy || '',
          targetAnchor: body?.targetAnchor || {},
          autoFit: body?.autoFit !== false,
          executeImmediatelyIfAuthorized: body?.executeImmediatelyIfAuthorized !== false,
          reason: body?.reason || '',
          user,
          signerAddress: body?.signerAddress || '',
          proposerSignature: body?.signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Transport proposal failed', { user, scope: 'transport_propose' });
      }
    }

    const transportExecMatch = pathname.match(/^\/api\/transport\/([^/]+)\/execute$/);
    if (transportExecMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const transportId = decodeURIComponent(transportExecMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('transport_execute', { user, resourceKey: transportId });
        const out = await executeTransportRequest(d1Adapter, {
          transportId,
          replayNonce: body?.replayNonce || '',
          featurePersistencePolicy: body?.featurePersistencePolicy || '',
          user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Transport execution failed', { user, scope: 'transport_execute' });
      }
    }

    if (pathname === '/api/transport' && request.method === 'GET') {
      try {
        const out = await listTransportRequests(d1Adapter, {
          parcelId: url.searchParams.get('parcelId') || '',
          sculptureId: url.searchParams.get('sculptureId') || '',
          status: url.searchParams.get('status') || '',
          limit: Number(url.searchParams.get('limit') || 50)
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to list transports' }, err?.statusCode || 400, request);
      }
    }

    // ─── PR3: Physical Object Consensus Keys (D1 Multi-Camera Sessions) ───
    const landConsensusKeysMatch = pathname.match(/^\/api\/lands\/([^/]+)\/consensus-keys$/);
    if (landConsensusKeysMatch && request.method === 'GET') {
      try {
        const parcelId = decodeURIComponent(landConsensusKeysMatch[1]);
        const out = await listPhysicalKeyObjects(d1Adapter, {
          parcelId,
          includeDisabled: url.searchParams.get('includeDisabled') === '1'
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to list Physical Keys' }, err?.statusCode || 400, request);
      }
    }

    if (landConsensusKeysMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landConsensusKeysMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('proposal_create', { user, resourceKey: parcelId });
        const out = await registerPhysicalKeyObject(d1Adapter, {
          parcelId,
          input: body,
          user,
          signerAddress: body?.signerAddress || '',
          proposerSignature: body?.signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Physical Key registration failed', { user, scope: 'proposal_create' });
      }
    }

    const consensusAttestMatch = pathname.match(/^\/api\/consensus-keys\/([^/]+)\/attest$/);
    if (consensusAttestMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const keyObjectId = decodeURIComponent(consensusAttestMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('consensus_attest', { user, resourceKey: keyObjectId });
        const out = await submitConsensusAttestation(d1Adapter, {
          keyObjectId,
          sessionId: body?.sessionId || '',
          user,
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          visualDHash: body?.visualDHash,
          orbDescriptorHash: body?.orbDescriptorHash || '',
          cameraFingerprint: body?.cameraFingerprint || '',
          viewAngleDeg: body?.viewAngleDeg,
          cameraFrames: body?.cameraFrames,
          gyroSamples: body?.gyroSamples,
          polScore: body?.polScore,
          attestationNonce: body?.attestationNonce || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Camera consensus attestation failed', { user, scope: 'consensus_attest' });
      }
    }

    if (pathname === '/api/consensus-keys/status' && request.method === 'GET') {
      try {
        const out = await getConsensusStatus(d1Adapter, {
          keyObjectId: url.searchParams.get('keyObjectId') || '',
          sessionId: url.searchParams.get('sessionId') || '',
          parcelId: url.searchParams.get('parcelId') || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Consensus status lookup failed' }, err?.statusCode || 400, request);
      }
    }

    // ─── PR3/PR4: Declarative Activity Builder & Seed Gallery Templates ───
    if (pathname === '/api/activities/analytics' && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const pairingCode = String(request.headers.get('x-graffiland-pairing-code') || '').trim();
        const isAuthenticated = await resolveAnalyticsAuthTier(d1Adapter, {
          callerUser: caller,
          pairingCode
        });
        const out = await queryActivityAnalytics(
          d1Adapter,
          {
            parcelId: url.searchParams.get('parcelId') || '',
            category: url.searchParams.get('category') || '',
            limit: url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined
          },
          { isAuthenticated }
        );
        return jsonResponse(
          out,
          200,
          request,
          isAuthenticated ? {} : { 'Cache-Control': 'public, max-age=60' }
        );
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Activity analytics query failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/activities/templates' && request.method === 'GET') {
      const out = listActivityTemplates({
        category: url.searchParams.get('category') || '',
        difficulty: url.searchParams.get('difficulty') || ''
      });
      return jsonResponse(out, 200, request);
    }

    if (pathname === '/api/activities/validate' && request.method === 'POST') {
      try {
        const body = await request.json().catch(() => ({}));
        const out = validateActivityDefinition(body?.definition || body);
        return jsonResponse(out, out.valid ? 200 : 400, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Activity validation failed' }, 400, request);
      }
    }

    const landActivitiesMatch = pathname.match(/^\/api\/lands\/([^/]+)\/activities$/);
    if (landActivitiesMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landActivitiesMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('activity_create', { user, resourceKey: parcelId });
        const out = await createActivityOrPropose(d1Adapter, {
          parcelId,
          definition: body?.definition || body,
          materializePrimitives: body?.materializePrimitives !== false,
          proposeOnly: Boolean(body?.proposeOnly),
          user,
          signerAddress: body?.signerAddress || '',
          proposerSignature: body?.signature || '',
          lat: body?.lat,
          lng: body?.lng,
          accuracy: body?.accuracy,
          polProof: body?.polProof || null,
          notifyMobileFn: notifyWorkerMobile
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Activity creation failed', { user, scope: 'activity_create' });
      }
    }

    const activityPlayMatch = pathname.match(/^\/api\/activities\/([^/]+)\/play$/);
    if (activityPlayMatch && request.method === 'POST') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const activityId = decodeURIComponent(activityPlayMatch[1]);
        const body = await request.json().catch(() => ({}));
        const actorKey = buildViewerDedupKey({
          userId: caller?.id || '',
          sessionId: String(body.sessionId || ''),
          ip: String(request.headers.get('cf-connecting-ip') || ''),
          userAgent: String(request.headers.get('user-agent') || '')
        });
        const out = await recordActivityProgress(d1Adapter, {
          activityId,
          completed: Boolean(body?.completed),
          durationSec: body?.durationSec,
          dropOffStep: body?.dropOffStep ?? null,
          actorKey
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to record activity play' }, err?.statusCode || 400, request);
      }
    }

    const activityDetailMatch = pathname.match(/^\/api\/activities\/([^/]+)$/);
    if (activityDetailMatch && request.method === 'GET') {
      try {
        const activityId = decodeURIComponent(activityDetailMatch[1]);
        const out = await getActivityById(d1Adapter, { activityId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Activity not found' }, err?.statusCode || 404, request);
      }
    }

    if (activityDetailMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const activityId = decodeURIComponent(activityDetailMatch[1]);
        const out = await deleteActivity(d1Adapter, { activityId, user });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Failed to undo activity' },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/activities' && request.method === 'GET') {
      try {
        const out = await listActivities(d1Adapter, {
          parcelId: url.searchParams.get('parcelId') || '',
          category: url.searchParams.get('category') || '',
          status: url.searchParams.get('status') || 'active',
          limit: Number(url.searchParams.get('limit') || 50)
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to list activities' }, err?.statusCode || 400, request);
      }
    }

    const landContribMatch = pathname.match(/^\/api\/lands\/([^/]+)\/contributors$/);
    if (landContribMatch) {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      const parcelId = decodeURIComponent(landContribMatch[1]);
      try {
        if (request.method === 'GET') {
          return jsonResponse(
            await listLandContributorsAndEligible(d1Adapter, { parcelId, user }),
            200,
            request
          );
        }
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          await guardWorkerWrite('social_write', {
            user,
            resourceKey: parcelId,
            duplicatePayload: [
              parcelId,
              'add_contributor',
              String(
                body?.contributorUserId ||
                  body?.userId ||
                  body?.contributorSub ||
                  body?.username ||
                  body?.identifier ||
                  body?.email ||
                  body?.walletAddress ||
                  ''
              )
            ]
          });
          const out = await addLandContributor(d1Adapter, { parcelId, user, body });
          if (out?.ok && !out.alreadyContributor && out.contributor?.contributorSub) {
            ctx?.waitUntil?.(
              recordUserActionEvent(d1Adapter, {
                userId: user.id,
                actorLabel: user.username ? `@${user.username}` : user.name || 'Creator',
                actorType: 'user',
                action: 'land.contributor_add',
                category: 'land',
                parcelId: out.parcelId || parcelId,
                status: 'ok',
                country: String(request.cf?.country || ''),
                cfColo: String(request.cf?.colo || ''),
                meta: {
                  contributorSub: out.contributor.contributorSub,
                  contributorHandle: out.contributor.name || '',
                  notified: Boolean(out.notified)
                }
              })
            );
          }
          return jsonResponse(out, 200, request);
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return workerWriteError(err, 'Contributor request failed', { user, scope: 'social_write' });
      }
    }

    const landContribDelMatch = pathname.match(/^\/api\/lands\/([^/]+)\/contributors\/([^/]+)$/);
    if (landContribDelMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landContribDelMatch[1]);
        const targetSub = decodeURIComponent(landContribDelMatch[2]);
        await guardWorkerWrite('social_write', { user, resourceKey: parcelId });
        const out = await removeLandContributor(d1Adapter, {
          parcelId,
          contributorSub: targetSub,
          user
        });
        ctx?.waitUntil?.(
          recordUserActionEvent(d1Adapter, {
            userId: user.id,
            actorLabel: user.username ? `@${user.username}` : user.name || 'Creator',
            actorType: 'user',
            action: 'land.contributor_remove',
            category: 'land',
            parcelId: out.parcelId || parcelId,
            status: 'ok',
            country: String(request.cf?.country || ''),
            cfColo: String(request.cf?.colo || ''),
            meta: {
              contributorSub: targetSub,
              contributorHandle: out.removedContributor?.name || ''
            }
          })
        );
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Remove contributor failed', { user, scope: 'social_write' });
      }
    }

    const landChatWhitelistMatch = pathname.match(/^\/api\/lands\/([^/]+)\/chat-whitelist$/);
    if (landChatWhitelistMatch) {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      const parcelId = decodeURIComponent(landChatWhitelistMatch[1]);
      try {
        if (request.method === 'GET') {
          return jsonResponse(
            await listLandChatWhitelist(d1Adapter, { parcelId, user }),
            200,
            request
          );
        }
        if (request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          await guardWorkerWrite('social_write', {
            user,
            resourceKey: parcelId,
            duplicatePayload: [
              parcelId,
              'add_whitelist',
              String(body?.userSub || body?.identifier || body?.walletAddress || '')
            ]
          });
          return jsonResponse(
            await addLandChatWhitelistMember(d1Adapter, { parcelId, user, body }),
            200,
            request
          );
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return workerWriteError(err, 'Chat whitelist request failed', {
          user,
          scope: 'social_write'
        });
      }
    }

    const landChatWhitelistDelMatch = pathname.match(
      /^\/api\/lands\/([^/]+)\/chat-whitelist\/([^/]+)$/
    );
    if (landChatWhitelistDelMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landChatWhitelistDelMatch[1]);
        await guardWorkerWrite('social_write', { user, resourceKey: parcelId });
        const out = await removeLandChatWhitelistMember(d1Adapter, {
          parcelId,
          userSub: decodeURIComponent(landChatWhitelistDelMatch[2]),
          user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Remove whitelist member failed', {
          user,
          scope: 'social_write'
        });
      }
    }

    const landEraseMatch = pathname.match(/^\/api\/lands\/([^/]+)\/erase$/);
    if (landEraseMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landEraseMatch[1]);
        await guardWorkerWrite('social_write', { user, resourceKey: parcelId });
        const body = await request.json().catch(() => ({}));
        const out = await directOwnerEraseLand(d1Adapter, {
          parcelId,
          user,
          body
        });
        purgeOgEdgeCache({ parcelId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Erase land failed', { user, scope: 'social_write' });
      }
    }

    const landUpdateMatch = pathname.match(/^\/api\/lands\/([^/]+)\/update$/);
    if (landUpdateMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const parcelId = decodeURIComponent(landUpdateMatch[1]);
        const body = await request.json().catch(() => ({}));
        await guardWorkerWrite('land_settings', {
          user,
          resourceKey: parcelId,
          duplicatePayload: [
            parcelId,
            String(body?.customName ?? body?.name ?? body?.title ?? ''),
            String(body?.description ?? body?.curationNote ?? '')
          ]
        });
        const out = await directOwnerUpdateParcel(d1Adapter, {
          parcelId,
          user,
          body
        });
        purgeOgEdgeCache({ parcelId });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Land update failed', { user, scope: 'land_settings' });
      }
    }

    const landCreateMatch = pathname.match(/^\/api\/lands\/([^/]+)\/sculptures$/);
    if (landCreateMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      let quotaConsumed = false;
      let publishGuardResult = null;
      let createSucceeded = false;
      try {
        const parcelId = decodeURIComponent(landCreateMatch[1]);
        const body = await request.json().catch(() => ({}));
        await checkRateLimit(d1Adapter, {
          scope: 'land_create',
          key: user.id,
          windowSec: 60,
          maxRequests: 300
        });
        publishGuardResult = await guardWorkerWrite('publish', {
          user,
          resourceKey: parcelId,
          duplicatePayload: [
            String(body?.title || ''),
            String(body?.description || ''),
            parcelId,
            buildPublishArtFingerprint({
              voxels: body?.voxels,
              catalogItemId: body?.catalogItemId,
              modelUrl: body?.modelUrl || body?.customModel?.modelUrl
            })
          ]
        });
        const qRes = await checkAndConsumeRelayerQuota(d1Adapter, {
          userId: user.id,
          isAdmin: Boolean(user.is_admin),
          dailyQuota: cfg.relayerDailyQuota
        });
        quotaConsumed = Boolean(qRes?.consumed);
        const out = await directOwnerCreateSculptureOnLand(d1Adapter, {
          parcelId,
          user,
          body,
          pinSculptureFn: makeWorkerPinHook(),
          mintSculptureFn: makeWorkerMintHook(),
          notifyMobileFn: notifyWorkerMobile,
          stagedBlobStore
        });
        if (out?.requiresOwnerApproval && quotaConsumed) {
          await refundRelayerQuota(d1Adapter, { userId: user.id });
          quotaConsumed = false;
        }
        createSucceeded = true;
        if (!out?.requiresOwnerApproval) {
          purgeOgEdgeCache({
            parcelId,
            sculptureId: out?.sculpture?.id || out?.id || ''
          });
        }
        return jsonResponse(out, out?.requiresOwnerApproval ? 202 : 200, request);
      } catch (err) {
        if (quotaConsumed) await refundRelayerQuota(d1Adapter, { userId: user.id });
        return workerWriteError(err, 'Create sculpture on land failed', { user, scope: 'publish' });
      } finally {
        if (!createSucceeded && publishGuardResult) {
          await releaseAbuseGuardOnFailure(d1Adapter, publishGuardResult);
        }
      }
    }

    const landLandmarkMatch = pathname.match(/^\/api\/lands\/([^/]+)\/landmark-pack$/);
    if (landLandmarkMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const decodedPid = decodeURIComponent(landLandmarkMatch[1]);
        const out = await saveParcelLandmarkAnchor(d1Adapter, {
          parcelId: decodedPid,
          user,
          body,
          userAgent: request.headers.get('User-Agent') || '',
          pinJsonFn: makeWorkerPinJsonHook()
        });
        if (out?.ok) {
          await syncSpatialCalibrationFromAnchorSave(d1Adapter, {
            parcelId: out.parcelId || decodedPid,
            geohash: body?.geohash || '',
            user,
            keyframes: Array.isArray(body?.keyframes) ? body.keyframes : []
          }).catch(() => {});
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Landmark pack save failed' }, err?.statusCode || 400, request);
      }
    }

    const landCalContributeMatch = pathname.match(/^\/api\/lands\/([^/]+)\/calibration\/contribute$/);
    if (landCalContributeMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      try {
        const body = await request.json().catch(() => ({}));
        const rawPid = decodeURIComponent(landCalContributeMatch[1]);
        const lowerPid = rawPid.toLowerCase();
        const isPreMintTarget = !rawPid || lowerPid === 'nearby' || lowerPid.startsWith('geo:');
        const parcelId = lowerPid === 'nearby' ? '' : rawPid;
        let guestKey = '';
        if (!user) {
          if (!isPreMintTarget) {
            return jsonResponse({ error: 'Google sign-in required' }, 401, request);
          }
          const clientIp =
            request.headers.get('CF-Connecting-IP') ||
            String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
            'anon';
          const guestSid = String(body?.guestSessionId || '').trim().slice(0, 48);
          guestKey = `${clientIp}:${guestSid || 'mobile'}`;
          await checkRateLimit(d1Adapter, {
            scope: 'guest_cal_contribute',
            key: guestKey,
            windowSec: 3600,
            maxRequests: 6
          });
        }
        const out = await contributeCollaborativeCalibration(d1Adapter, {
          parcelId,
          user,
          body: user ? body : { ...body, diagnosticSample: null },
          userAgent: request.headers.get('User-Agent') || '',
          allowGuestPreMint: !user && isPreMintTarget,
          guestKey,
          storeSampleImageFn: user ? (opts) => putCalibrationSampleImageToMedia(env, opts) : null,
          deleteSampleImageFn: (key) => deleteCalibrationSampleImageFromMedia(env, key),
          pinJsonFn: user ? makeWorkerPinJsonHook() : null
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Collaborative calibration contribution failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landCalDriftMatch = pathname.match(/^\/api\/lands\/([^/]+)\/calibration\/drift$/);
    if (landCalDriftMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      try {
        const body = await request.json().catch(() => ({}));
        const rawPid = decodeURIComponent(landCalDriftMatch[1]);
        const lowerPid = rawPid.toLowerCase();
        const isPreMintTarget = !rawPid || lowerPid === 'nearby' || lowerPid.startsWith('geo:');
        const parcelId = lowerPid === 'nearby' ? '' : rawPid;
        let guestKey = '';
        if (!user) {
          if (!isPreMintTarget) {
            return jsonResponse({ error: 'Google sign-in required' }, 401, request);
          }
          const clientIp =
            request.headers.get('CF-Connecting-IP') ||
            String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
            'anon';
          const guestSid = String(body?.guestSessionId || '').trim().slice(0, 48);
          guestKey = `${clientIp}:${guestSid || 'mobile'}`;
          await checkRateLimit(d1Adapter, {
            scope: 'guest_cal_drift',
            key: guestKey,
            windowSec: 3600,
            maxRequests: 12
          });
        }
        const out = await recordCalibrationDriftReport(d1Adapter, {
          parcelId,
          user,
          body,
          userAgent: request.headers.get('User-Agent') || '',
          allowGuestPreMint: !user && isPreMintTarget,
          guestKey
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Calibration drift report failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const landLandmarkFetchMatch = pathname.match(/^\/api\/lands\/([^/]+)\/landmark-pack\/fetch$/);
    if (landLandmarkFetchMatch && request.method === 'POST') {
      try {
        const body = await request.json().catch(() => ({}));
        const out = await fetchParcelLandmarkAnchor(d1Adapter, {
          parcelId: decodeURIComponent(landLandmarkFetchMatch[1]),
          body,
          userAgent: request.headers.get('User-Agent') || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Landmark pack fetch failed' }, err?.statusCode || 400, request);
      }
    }

    const landSecurityMatch = pathname.match(/^\/api\/lands\/([^/]+)\/security$/);
    if (landSecurityMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await updateLandSecurityPolicy(d1Adapter, {
          parcelId: decodeURIComponent(landSecurityMatch[1]),
          user,
          body
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Security policy update failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/passkeys/status' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      return jsonResponse({ passkeys: await listUserPasskeys(d1Adapter, user.id) }, 200, request);
    }

    if (pathname === '/api/passkeys/register/options' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const opts = await issuePasskeyRegistrationOptions(user, {
          db: d1Adapter,
          rpId: resolveWorkerRpId(request, url, cfg)
        });
        return jsonResponse(opts, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Passkey registration options failed', ...(err?.extra || {}) },
          err?.statusCode || 400,
          request
        );
      }
    }

    if (pathname === '/api/passkeys/register/verify' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const allowedOrigins = resolveTrustedWebAuthnOrigins(request, cfg);
        const out = await verifyAndStorePasskeyRegistration(d1Adapter, {
          user,
          body,
          rpId: resolveWorkerRpId(request, url, cfg),
          allowedOrigins
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Passkey registration failed', ...(err?.extra || {}) },
          err?.statusCode || 400,
          request
        );
      }
    }

    const pkDelMatch = pathname.match(/^\/api\/passkeys\/([^/]+)$/);
    if (pkDelMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await deleteUserPasskey(d1Adapter, {
          userId: user.id,
          passkeyId: decodeURIComponent(pkDelMatch[1]),
          user
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Passkey removal failed', ...(err?.extra || {}) },
          err?.statusCode || 400,
          request
        );
      }
    }

    const ownerVisMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/visibility$/);
    if (ownerVisMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const sculptureId = decodeURIComponent(ownerVisMatch[1]);
        await guardWorkerWrite('social_write', { user, resourceKey: sculptureId });
        const body = await request.json().catch(() => ({}));
        const out = await directOwnerSetSculptureVisibility(d1Adapter, {
          sculptureId,
          user,
          hidden: Boolean(body?.hidden),
          reason: body?.reason || ''
        });
        purgeOgEdgeCache({ sculptureId, parcelId: out?.parcelId || out?.sculpture?.parcelId || '' });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Visibility update failed', { user, scope: 'social_write' });
      }
    }

    const editMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/edit$/);
    if (editMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const sculptureId = decodeURIComponent(editMatch[1]);
        await guardWorkerWrite('social_write', { user, resourceKey: sculptureId });
        const body = await request.json().catch(() => ({}));
        const out = await directOwnerUpdateSculpture(d1Adapter, {
          sculptureId,
          user,
          body,
          pinSculptureFn: makeWorkerPinHook(),
          emitMetadataUpdateFn: makeWorkerMetadataUpdateHook()
        });
        purgeOgEdgeCache({ sculptureId, parcelId: out?.parcelId || out?.sculpture?.parcelId || '' });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Update sculpture failed', { user, scope: 'social_write' });
      }
    }

    const revListMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/revisions$/);
    if (revListMatch && request.method === 'GET') {
      try {
        const out = await listSculptureRevisions(d1Adapter, {
          sculptureId: decodeURIComponent(revListMatch[1])
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Revision list failed' }, err?.statusCode || 400, request);
      }
    }

    const revRollbackMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/revisions\/(\d+)\/rollback$/);
    if (revRollbackMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await directOwnerRollbackRevision(d1Adapter, {
          sculptureId: decodeURIComponent(revRollbackMatch[1]),
          revNum: Number(revRollbackMatch[2]),
          user,
          emitMetadataUpdateFn: makeWorkerMetadataUpdateHook()
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Revision rollback failed' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/signatures/pending' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const includeHistory = url.searchParams.get('includeHistory') === '1';
        return jsonResponse(
          await listPendingSignaturesForUser(d1Adapter, { user, includeHistory }),
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to load signatures' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/signatures/history' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const limit = Number(url.searchParams.get('limit') || 40);
        return jsonResponse(
          await listSignatureHistoryForUser(d1Adapter, { user, limit }),
          200,
          request
        );
      } catch (err) {
        return jsonResponse({ error: err.message || 'Failed to load signature history' }, err?.statusCode || 400, request);
      }
    }

    if (pathname === '/api/signatures/requests' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        await guardWorkerWrite('social_write', { user });
        const body = await request.json().catch(() => ({}));
        const ua = request.headers.get('User-Agent') || '';
        const isMobile =
          Boolean(body?.deviceProfile?.isMobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
        const out = await createPublishSignatureRequestForMobile(d1Adapter, {
          user,
          body,
          pairingCode: extractPairingCode(request, body),
          isMobileRequest: isMobile,
          apiOrigin: url.origin,
          stagedBlobStore
        });
        return jsonResponse(out, 201, request);
      } catch (err) {
        return workerWriteError(err, 'Failed to stage signature request', {
          user,
          scope: 'social_write'
        });
      }
    }

    const sigActionMatch = pathname.match(
      /^\/api\/signatures\/requests\/([^/]+)\/(mobile-sign|agent-sign|reject)$/
    );
    if (sigActionMatch && request.method === 'POST') {
      const reqId = decodeURIComponent(sigActionMatch[1]);
      const action = sigActionMatch[2];
      const body = await request.json().catch(() => ({}));
      try {
        if (action === 'mobile-sign') {
          const user = await getAuthUser(request, env, cfg);
          if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
          const out = await signRequestByMobile(d1Adapter, {
            requestId: reqId,
            user,
            signature: body?.signature || '',
            autoFitScale: Boolean(body?.autoFitScale),
            overrideScale: body?.overrideScale ?? null,
            targetParcelId: String(body?.targetParcelId || '').trim(),
            decryptEmbeddedPrivateKey: async (u) =>
              decryptWalletPrivateKey(u.encrypted_wallet_json, cfg.walletEncryptionKey),
            pinSculptureFn: makeWorkerPinHook(),
            mintSculptureFn: makeWorkerMintHook(),
            emitMetadataUpdateFn: makeWorkerMetadataUpdateHook(),
            stagedBlobStore
          });
          purgeOgEdgeCacheFromPayloads([out]);
          ctx?.waitUntil?.(
            recordUserActionEvent(d1Adapter, {
              userId: user.id,
              actorLabel: user.username ? `@${user.username}` : user.name || 'Creator',
              actorType: 'user',
              action: 'approval.mobile_sign',
              category: 'approval',
              parcelId: String(out?.request?.parcelId || out?.parcelId || ''),
              sculptureId: String(out?.sculpture?.id || out?.request?.sculptureId || ''),
              status: 'ok',
              country: String(request.cf?.country || ''),
              cfColo: String(request.cf?.colo || ''),
              meta: { requestId: reqId }
            })
          );
          return jsonResponse(out, 200, request);
        }
        if (action === 'agent-sign') {
          const agentPairCode = extractPairingCode(request, body);
          const out = await signRequestByAgent(d1Adapter, {
            requestId: reqId,
            pairingCode: agentPairCode,
            signature: body?.signature || '',
            txHash: body?.txHash || '',
            agentName: body?.agentName || '',
            pinSculptureFn: makeWorkerPinHook(),
            mintSculptureFn: makeWorkerMintHook(),
            emitMetadataUpdateFn: makeWorkerMetadataUpdateHook(),
            stagedBlobStore
          });
          purgeOgEdgeCacheFromPayloads([out]);
          ctx?.waitUntil?.(
            recordUserActionEvent(d1Adapter, {
              agentId: agentPairCode ? `pair:${agentPairCode}` : '',
              actorLabel: body?.agentName || (agentPairCode ? `agent:${agentPairCode}` : 'agent'),
              actorType: 'agent',
              action: 'approval.agent_sign',
              category: 'approval',
              parcelId: String(out?.request?.parcelId || out?.parcelId || ''),
              sculptureId: String(out?.sculpture?.id || out?.request?.sculptureId || ''),
              status: 'ok',
              country: String(request.cf?.country || ''),
              cfColo: String(request.cf?.colo || ''),
              meta: { requestId: reqId }
            })
          );
          return jsonResponse(out, 200, request);
        }
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        return jsonResponse(
          await rejectSignatureRequest(d1Adapter, { requestId: reqId, user, stagedBlobStore }),
          200,
          request
        );
      } catch (err) {
        const safeErr =
          err?.statusCode === 503 || isTransientD1OverloadError(err)
            ? err?.statusCode === 503
              ? err
              : createFriendlyD1BusyError(err)
            : formatChainRpcError(err, cfg.network.name);
        return jsonResponse(
          { error: safeErr.message || 'Signature action failed', ...(safeErr?.extra || {}) },
          safeErr?.statusCode || 400,
          request
        );
      }
    }

    const sigPreviewMatch = pathname.match(/^\/api\/signatures\/requests\/([^/]+)\/preview-model$/);
    if (sigPreviewMatch && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await getSignatureRequestPreviewModel(d1Adapter, {
          requestId: decodeURIComponent(sigPreviewMatch[1]),
          user,
          stagedBlobStore
        });
        return new Response(out.bytes, {
          status: 200,
          headers: {
            'Content-Type': out.mimeType || 'model/gltf-binary',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=300',
            ...corsHeaders(request)
          }
        });
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Preview model unavailable' },
          err?.statusCode || 400,
          request
        );
      }
    }

    const sigGetMatch = pathname.match(/^\/api\/signatures\/requests\/([^/]+)$/);
    if (sigGetMatch && request.method === 'GET') {
      try {
        const caller = await getAuthUser(request, env, cfg);
        const out = await getSignatureRequest(d1Adapter, {
          requestId: decodeURIComponent(sigGetMatch[1]),
          user: caller,
          pairingCode: extractPairingCode(request, {})
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Signature fetch failed' }, err?.statusCode || 400, request);
      }
    }

    // Publish Sculpture
    if (pathname === '/api/sculptures/publish' && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);

      let quotaConsumed = false;
      let publishGuardResult = null;
      let idempHandle = null;
      let publishSucceeded = false;
      try {
        const body = await request.json().catch(() => ({}));
        const idempotencyKey = extractPublishIdempotencyKey(request, body);
        if (idempotencyKey) {
          const idemp = await beginPublishIdempotency(d1Adapter, {
            userSub: user.id,
            idempotencyKey
          });
          if (idemp.replay) {
            return jsonResponse(idemp.payload, idemp.status || 201, request, {
              [IDEMPOTENCY_REPLAY_HEADER]: 'true'
            });
          }
          if (idemp.inProgress) {
            return jsonResponse(
              {
                error:
                  'Your publish is already in progress — please wait a few seconds and retry if it does not finish.',
                code: 'PUBLISH_IN_PROGRESS',
                retryAfterSec: idemp.retryAfterSec || 4
              },
              409,
              request,
              { 'Retry-After': String(idemp.retryAfterSec || 4) }
            );
          }
          if (idemp.reserved) {
            idempHandle = idemp;
          }
        }

        const ua = request.headers.get('User-Agent') || '';
        const looksMobile =
          Boolean(body?.deviceProfile?.isMobile) || /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
        if (!looksMobile) {
          return jsonResponse(
            { error: 'Publishing sculptures requires a mobile device with camera, gyroscope, and GPS.' },
            403,
            request
          );
        }

        const validation = validatePublishPayload(body);
        if (!validation.ok) {
          if (validation.policyViolation) {
            await recordPolicyViolationStrike(d1Adapter, {
              user,
              req: request,
              scope: 'publish',
              reason: validation.policyReason || validation.errors[0] || 'Publish policy violation',
              secret: abuseSecret,
              env
            });
          }
          return jsonResponse(
            { error: validation.errors.join(' '), errors: validation.errors },
            400,
            request
          );
        }

        const anchorCheck = validateAnchorOffset(body?.anchorOffset || {});
        if (anchorCheck.error) {
          return jsonResponse({ error: anchorCheck.error }, 400, request);
        }

        let resolvedCustomModel = null;
        if (validation.hasCustomModel) {
          const modelExtract = extractCustomModelInput(body || {});
          if (modelExtract.error) {
            return jsonResponse({ error: modelExtract.error }, 400, request);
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
                db: d1Adapter,
                gatewayBase: cfg.ipfsGateway
              });
              if (!urlCheck.valid || !urlCheck.customModel) {
                return jsonResponse(
                  { error: urlCheck.error || 'Could not load placed 3D catalog model.' },
                  400,
                  request
                );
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

        await checkRateLimit(d1Adapter, {
          scope: 'publish',
          key: user.id,
          windowSec: 60,
          maxRequests: 300
        });
        publishGuardResult = await guardWorkerWrite('publish', {
          user,
          duplicatePayload: [
            validation.title,
            validation.description,
            String(body?.targetParcelId || ''),
            body?.preferNewLand ? 'new' : '',
            buildPublishArtFingerprint({
              voxels: validation.cleanVoxels,
              customModel: resolvedCustomModel,
              catalogItemId: body?.catalogItemId,
              modelUrl: body?.modelUrl
            })
          ]
        });

        const verticalBounds = computeVerticalBounds(validation.cleanVoxels);
        const locationBundle = await verifyAndEnrichLocation(
          {
            ...(body?.location || {}),
            userAgent: body?.location?.userAgent || request.headers.get('user-agent') || '',
            sculptureVerticalMinM: verticalBounds.minY,
            sculptureVerticalMaxM: verticalBounds.maxY
          },
          body?.proofOfLocation,
          user.id
        );
        if (!locationBundle.verified) {
          return jsonResponse(
            {
              error: `Proof of Location check failed (score ${locationBundle.score}/100${locationBundle.evidenceIssues?.length ? `: ${locationBundle.evidenceIssues.join('; ')}` : ''}). Enable GPS, live camera, and move your phone gently while sculpting.`,
              proofOfLocation: locationBundle
            },
            422,
            request
          );
        }

        // Only compare against previous IRL mobile PoL publishes (exclude remote MCP / owner land placements).
        const previousPublish = await env.DB.prepare(
          `SELECT lat, lng, created_at
           FROM sculptures
           WHERE creator_sub = ?
             AND pol_json NOT LIKE '%"propertyAuthorized":true%'
           ORDER BY created_at DESC
           LIMIT 1`
        )
          .bind(user.id)
          .first();
        const travel = assessTravelFeasibility(
          previousPublish
            ? { lat: previousPublish.lat, lng: previousPublish.lng, at: previousPublish.created_at }
            : null,
          { lat: locationBundle.lat, lng: locationBundle.lng }
        );
        if (!travel.ok) {
          return jsonResponse(
            {
              error: `Location jump too fast since your last publish (${Math.round(travel.distanceM / 1000)} km). Publish again from your current location later.`,
              travel
            },
            422,
            request
          );
        }

        // Horizontally center newly drawn voxel clouds on their local origin (0, 0)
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

        const resolvedTarget = await resolveMobilePublishParcel(d1Adapter, {
          lat: publishedLat,
          lng: publishedLng,
          userLat: locationBundle.lat,
          userLng: locationBundle.lng,
          defaultParcelId: locationBundle.parcelId,
          defaultGeohash: locationBundle.geohash,
          requestedParcelId: body?.targetParcelId || '',
          preferNewLand: Boolean(body?.preferNewLand),
          fittedVolume: provisionalFittedVol
        });

        if (resolvedTarget.blockedOverlap) {
          const overlapCode =
            resolvedTarget.reason === 'new_land_overlaps_existing'
              ? 'new_land_overlaps_existing'
              : 'footprint_overlap';
          return jsonResponse(
            {
              error: `Cannot mint a new land overlapping "${resolvedTarget.conflictingLandName}". Move inside "${resolvedTarget.conflictingLandName}" to add art to it, or step outside its boundary.`,
              code: overlapCode,
              conflictingParcelId: resolvedTarget.conflictingParcelId,
              conflictingLandName: resolvedTarget.conflictingLandName,
              overlapClearanceMeters: resolvedTarget.overlapClearanceMeters ?? null
            },
            409,
            request
          );
        }

        const effectiveParcelId = resolvedTarget.parcelId || locationBundle.parcelId;
        const effectiveGeohash = resolvedTarget.geohash || locationBundle.geohash;
        const effectiveParcelBytes32 =
          effectiveParcelId === locationBundle.parcelId
            ? locationBundle.parcelBytes32
            : ethers.keccak256(ethers.toUtf8Bytes(effectiveParcelId));
        const effectiveParcelBounds = resolvedTarget.parcelBounds || locationBundle.parcelBounds;

        const targetLandSettings = await getLandSettingsInternal(d1Adapter, effectiveParcelId);
        if (targetLandSettings.frozen) {
          const frozenLabel = resolvedTarget.displayName || effectiveParcelId;
          return jsonResponse(
            {
              error: `Virtual Land "${frozenLabel}" is frozen by its owner — no new sculptures can be placed here.`
            },
            403,
            request
          );
        }

        let effectiveAnchorOffset = anchorCheck.offset;
        let autoFitApplied = null;
        if (resolvedTarget.matchedExisting) {
          const fitRes = await validateOrAutoFitMobilePublishOnLand(d1Adapter, {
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
            autoFit: Boolean(body?.autoFit || body?.autoFitScale)
          });
          if (!fitRes.ok) {
            return jsonResponse(
              {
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
              },
              fitRes.status || 409,
              request
            );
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
          await guardWorkerWrite('land_create', { user, resourceKey: effectiveParcelId });
        }

        const qRes = await checkAndConsumeRelayerQuota(d1Adapter, {
          userId: user.id,
          isAdmin: Boolean(user.is_admin),
          dailyQuota: cfg.relayerDailyQuota
        });
        quotaConsumed = Boolean(qRes?.consumed);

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
        const recipientAddress =
          user.custom_payout_address && ethers.isAddress(user.custom_payout_address)
            ? ethers.getAddress(user.custom_payout_address)
            : ethers.getAddress(user.wallet_address);

        let ipfsResult;
        let mintResult;
        try {
          ipfsResult = await pinSculptureBundle(
            {
              sculptureId,
              title: validation.title,
              description: validation.description,
              voxels: publishedVoxels,
              customModel: resolvedCustomModel,
              previewDataUrl: body?.previewDataUrl || '',
              locationBundle: publishedLocationBundle,
              creatorAddress: recipientAddress
            },
            url.origin,
            env,
            cfg
          );

          mintResult = await mintOnChainOrSimulate(
            {
              recipientAddress,
              metadataUri: ipfsResult.metadataUri,
              parcelBytes32: effectiveParcelBytes32,
              proofHash: locationBundle.proofHash,
              lat: publishedLat,
              lng: publishedLng
            },
            env,
            cfg
          );
        } catch (err) {
          if (quotaConsumed) {
            await refundRelayerQuota(d1Adapter, { userId: user.id });
            quotaConsumed = false;
          }
          await recordOpsEvent(d1Adapter, {
            category: /pinata|ipfs/i.test(err?.message || '') ? 'pinata' : 'relayer_mint',
            status: 'error',
            actorId: user.id,
            parcelId: effectiveParcelId,
            detail: err?.message || 'Worker publish pipeline failure'
          }).catch(() => {});
          throw err;
        }

        await recordOpsEvent(d1Adapter, {
          category: 'relayer_mint',
          status: 'ok',
          actorId: user.id,
          parcelId: effectiveParcelId,
          detail: `Minted ${sculptureId} (${mintResult.simulated ? 'sim' : 'live'})`
        }).catch(() => {});
        logStructured('info', 'worker_sculpture_published', {
          sculptureId,
          parcelId: effectiveParcelId,
          addedToExistingLand: Boolean(resolvedTarget.matchedExisting),
          simulated: Boolean(mintResult.simulated)
        });

        const now = new Date().toISOString();
        await env.DB.prepare(`
          INSERT INTO sculptures (
            id, title, description, creator_sub, creator_name, creator_email, recipient_address,
            lat, lng, altitude, accuracy, heading, parcel_id, geohash, place_name, country, timezone,
            voxels_json, voxel_count, pol_score, pol_json, proof_hash, preview_data_url,
            ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
            chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
            royalty_bps, royalty_receiver, hidden, hidden_reason, hidden_by,
            terms_accepted_version, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?)
        `)
          .bind(
            sculptureId,
            validation.title,
            validation.description,
            user.id,
            resolveAuthorHandleForStorage(user, 'Creator'),
            user.email,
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
            ipfsResult.previewMediaUrl || String(body?.previewDataUrl || '').slice(0, 450000),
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
          )
          .run();

        const existingParcel = await env.DB.prepare(
          'SELECT * FROM land_parcels WHERE parcel_id = ?'
        )
          .bind(effectiveParcelId)
          .first();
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
          await env.DB.prepare(
            'UPDATE land_parcels SET sculpture_count = sculpture_count + 1, updated_at = ? WHERE parcel_id = ?'
          )
            .bind(now, effectiveParcelId)
            .run();
        } else {
          await env.DB.prepare(
            `INSERT INTO land_parcels (
              parcel_id, geohash, center_lat, center_lng,
              first_claimant_sub, first_claimant_address, latest_claimant_address,
              sculpture_count, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
            .bind(
              effectiveParcelId,
              effectiveGeohash,
              parcelCenterLat,
              parcelCenterLng,
              user.id,
              recipientAddress,
              recipientAddress,
              now
            )
            .run();

          await seedLandSecurityPolicy(d1Adapter, {
            parcelId: effectiveParcelId,
            ownerSub: user.id,
            originSource: 'mobile_ar',
            lat: parcelCenterLat,
            lng: parcelCenterLng,
            geoInfo: locationBundle.geoInfo || null,
            skipRemoteLookup: true
          }).catch(() => null);
        }

        await recordLandView(d1Adapter, {
          parcelId: effectiveParcelId,
          viewType: 'in_person',
          viewerKey: buildViewerDedupKey({ userId: user.id }),
          verifiedInPerson: true,
          notifyOwner: false
        }).catch(() => null);
        await recordSnapshotArtCreated(d1Adapter, {
          userSub: user.id,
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
            await env.DB.prepare(
              `INSERT OR IGNORE INTO land_volumes (
                parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
                z_scale, rotation_deg, base_altitude_m, anchor_altitude_msl_m, altitude_accuracy_m,
                altitude_source, footprint_area_sqm, volume_cubic_m, corners_json, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
              .bind(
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
              )
              .run();
          } catch {
            await env.DB.prepare(
              `INSERT OR IGNORE INTO land_volumes (
                parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
                z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m,
                corners_json, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
              .bind(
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
              )
              .run();
          }
        }

        if (resolvedCustomModel) {
          await upsertSculptureModelRow(d1Adapter, {
            sculptureId,
            parcelId: effectiveParcelId,
            customModel: resolvedCustomModel,
            ipfsResult,
            catalogItemId: String(body?.catalogItemId || resolvedCustomModel.catalogItemId || '')
          });
        }

        await upsertAnchorAndRevision(d1Adapter, {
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
          editorUser: user,
          editorRole: 'owner',
          modelType: resolvedCustomModel ? 'custom-3d' : 'voxel',
          voxels: publishedVoxels,
          title: validation.title,
          description: validation.description,
          ipfsMetadataCid: ipfsResult.metadataCid,
          ipfsModelCid: ipfsResult.modelCid,
          ipfsImageCid: ipfsResult.imageCid,
          changeSummary: autoFitApplied
            ? 'Initial mobile publish (auto-fitted to open spot)'
            : 'Initial mobile publish'
        });

        const awakening = await awakenParcelByHumanVisit(d1Adapter, {
          parcelId: effectiveParcelId,
          sculptureId,
          artistUser: user,
          artistAddress: recipientAddress,
          voxelCount: publishedVoxels.length,
          isCustomModel: Boolean(resolvedCustomModel),
          questId: body?.questId || '',
          plinthSlotId: body?.plinthSlotId || '',
          platformAddress: cfg.royaltyReceiver
        });

        if (body?.draftId) {
          await consumeDraftOnPublish(d1Adapter, { draftId: body.draftId, user });
        }
        await supersedeDuplicatePendingPublishes(d1Adapter, {
          ownerSub: user.id,
          ownerAddress: recipientAddress,
          parcelId: effectiveParcelId,
          title: validation.title,
          voxelCount: publishedVoxels.length,
          draftId: body?.draftId || '',
          proofHash: locationBundle.proofHash || '',
          lat: publishedLat,
          lng: publishedLng,
          nowIso: now
        }).catch(() => []);

        let landDeed = awakening?.landDeed || null;
        if (!landDeed) {
          try {
            const deedRes = await ensureLandDeedMinted(d1Adapter, {
              parcelId: effectiveParcelId,
              ownerSub: attachingToExistingLand ? '' : user.id,
              ownerAddress: attachingToExistingLand ? '' : recipientAddress,
              trigger: attachingToExistingLand ? 'awakened' : 'mobile_ar_mint',
              chainCfg: landDeedChainCfg,
              publicUrl: cfg.publicUrl
            });
            landDeed = deedRes?.deed || null;
          } catch {
            // non-fatal
          }
        }

        if (!attachingToExistingLand && user?.id) {
          await notifyLandMinted(d1Adapter, {
            userSub: user.id,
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

        const saved = await getWorkerSculptureRow('s.id = ?', sculptureId);
        const parcelCountRow = await env.DB.prepare(
          'SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0'
        )
          .bind(effectiveParcelId)
          .first();
        const parcelSculptureCount = Math.max(1, Number(parcelCountRow?.cnt || 1));
        const serializedSculpture = serializeSculptureRow(saved, { includeVoxels: true });
        const ownerRow = resolvedTarget.parcelRow || existingParcel || null;
        const isLandOwner = !attachingToExistingLand
          ? true
          : Boolean(
              ownerRow &&
                ((ownerRow.steward_sub && String(ownerRow.steward_sub) === String(user.id)) ||
                  (ownerRow.first_claimant_sub &&
                    String(ownerRow.first_claimant_sub) === String(user.id)) ||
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
          await completePublishIdempotency(d1Adapter, idempHandle, {
            sculptureId,
            status: 201,
            payload: responsePayload
          });
        }
        publishSucceeded = true;
        purgeOgEdgeCache({ parcelId: effectiveParcelId, sculptureId });
        return jsonResponse(responsePayload, 201, request);
      } catch (err) {
        if (err?.statusCode === 429 || err?.statusCode === 428) {
          return workerWriteError(err, 'Publish temporarily throttled', { user, scope: 'publish' });
        }
        const safeErr = formatChainRpcError(err, cfg.network.name);
        return jsonResponse(
          { error: safeErr.message || 'Publish failed', ...(safeErr?.extra || {}) },
          safeErr?.statusCode || 400,
          request
        );
      } finally {
        if (!publishSucceeded) {
          if (publishGuardResult) {
            await releaseAbuseGuardOnFailure(d1Adapter, publishGuardResult);
          }
          if (idempHandle) {
            await abortPublishIdempotency(d1Adapter, idempHandle);
          }
        }
      }
    }

    // Client sensor & micro-funnel batched telemetry ingestion (privacy-safe, rate-limited)
    if (pathname === '/api/telemetry/batch' && request.method === 'POST') {
      try {
        const rawText = await request.text();
        if (rawText.length > 96 * 1024) {
          return jsonResponse({ error: 'Telemetry payload too large' }, 413, request);
        }
        const body = rawText ? JSON.parse(rawText) : {};
        const clientIp =
          request.headers.get('cf-connecting-ip') ||
          request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
          'anon';
        const out = await ingestTelemetryBatch(d1Adapter, body, {
          actorKey: `${clientIp}:${String(body?.session_id || '').slice(0, 32)}`
        });
        return jsonResponse({ ok: true, ...out }, 202, request);
      } catch (err) {
        const status = err?.statusCode || (err instanceof SyntaxError ? 400 : 500);
        return jsonResponse(
          { error: err?.message || 'Could not ingest telemetry batch' },
          status,
          request
        );
      }
    }

    // =========================================================================
    // God-Mode Admin Portal & Read-Only Ops MCP (Cloudflare Access + RBAC + Passkey Step-Up + Hash-Chained Audit)
    // =========================================================================
    const isAnyAdminApi = pathname === '/api/admin' || pathname.startsWith('/api/admin/');
    if (isAnyAdminApi) {
      const adminRuntimeMeta = {
        basinConfigured: cfg.basinConfigured,
        cfAccessConfigured: cfg.cfAccessConfigured,
        opsMcpConfigured: cfg.cfAccessConfigured,
        r2Enabled: Boolean(env.MEDIA_BUCKET),
        chainNetwork: cfg.network?.name || String(env.ROBINHOOD_NETWORK || 'testnet'),
        envAdminCount: cfg.adminEmails.length
      };
      const adminCfColo = String(request.cf?.colo || '');
      const computeAdminIpHash = () =>
        hashClientIp(clientIp, String(cfg.sessionSecret || 'sprayland').slice(0, 16));

      /**
       * Unified Zero-Trust + RBAC + Passkey Step-Up guard for `/api/admin/*` and `/api/admin/v2/*`.
       * @param {string} [requiredPermission]
       * @param {{ requireStepUp?: boolean }} [opts]
       */
      const requireAdminRequest = async (requiredPermission = 'admin:read', { requireStepUp = false } = {}) => {
        let cfAccess = null;
        if (cfg.cfAccessConfigured) {
          const assertionJwt = String(request.headers.get('Cf-Access-Jwt-Assertion') || '').trim();
          cfAccess = await verifyCloudflareAccessJwt(assertionJwt, {
            teamDomain: cfg.cfAccessTeamDomain,
            audience: cfg.cfAccessAud
          });
          if (!cfAccess.valid) {
            return {
              errorResponse: jsonResponse(
                {
                  error: 'Cloudflare Access authentication required for admin portal.',
                  code: 'CF_ACCESS_REQUIRED',
                  reason: cfAccess.reason
                },
                401,
                request
              )
            };
          }
          if (cfAccess.isServiceToken) {
            return {
              errorResponse: jsonResponse(
                {
                  error: 'Service tokens may only access the read-only /api/admin/mcp endpoint.',
                  code: 'SERVICE_TOKEN_MCP_ONLY'
                },
                403,
                request
              )
            };
          }
        }

        let user = await getAuthUser(request, env, cfg);
        let accessMode = cfAccess ? 'cf_access+session' : 'session';
        if (cfAccess?.valid && cfAccess.email) {
          if (user && String(user.email || '').trim().toLowerCase() !== cfAccess.email) {
            return {
              errorResponse: jsonResponse(
                {
                  error: 'Session email does not match verified Cloudflare Access identity.',
                  code: 'IDENTITY_MISMATCH'
                },
                403,
                request
              )
            };
          }
          if (!user) {
            user = await env.DB.prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
              .bind(cfAccess.email)
              .first();
            accessMode = 'cf_access_jwt';
          }
        }

        if (!user) {
          return {
            errorResponse: jsonResponse({ error: 'Google sign-in required' }, 401, request)
          };
        }

        const rbac = await resolveUserAdminRoles(d1Adapter, user, cfg);
        if (!rbac.isAdmin) {
          return {
            errorResponse: jsonResponse({ error: 'Admin access required' }, 403, request)
          };
        }
        if (requiredPermission && !hasAdminPermission(rbac.permissions, requiredPermission)) {
          return {
            errorResponse: jsonResponse(
              {
                error: `Insufficient admin permission (requires ${requiredPermission}).`,
                code: 'INSUFFICIENT_ROLE',
                required: requiredPermission,
                roles: rbac.roles
              },
              403,
              request
            )
          };
        }

        const stepUpHeader = String(request.headers.get('X-Admin-Step-Up') || '').trim();
        const stepUp = stepUpHeader
          ? await verifyAdminStepUpToken(d1Adapter, { userId: user.id, token: stepUpHeader })
          : { valid: false, reason: 'missing_step_up' };

        if (requireStepUp && !stepUp.valid) {
          const pks = await listUserPasskeys(d1Adapter, user.id).catch(() => []);
          return {
            errorResponse: jsonResponse(
              {
                error:
                  pks.length > 0
                    ? 'Hardware Passkey step-up verification required for this sensitive action.'
                    : 'Register a hardware Passkey on your account first to perform step-up admin actions.',
                code: 'STEP_UP_REQUIRED',
                reason: stepUp.reason,
                hasPasskey: pks.length > 0
              },
              428,
              request
            )
          };
        }

        const ipHash = await computeAdminIpHash();
        return { user, rbac, cfAccess, stepUp, accessMode, ipHash, cfColo: adminCfColo };
      };

      const logAdminAudit = (adm, entry) =>
        recordAdminAuditEvent(d1Adapter, {
          actorUserId: adm.user.id,
          actorEmail: adm.user.email || '',
          actorType: 'human',
          actorRole: adm.rbac.primaryRole || 'admin',
          accessMode: adm.accessMode,
          stepUpId: adm.stepUp?.valid ? adm.stepUp.id : '',
          ipHash: adm.ipHash,
          cfColo: adm.cfColo,
          ...entry
        }).catch(() => null);

      const resolveAdminStepUpRpId = async (userId) => {
        const originHost = resolveWorkerRpId(request, url, cfg);
        const pks = await listUserPasskeys(d1Adapter, userId).catch(() => []);
        if (pks.some((p) => p.rpId === originHost)) return originHost;
        if (originHost.endsWith('.spray.land') && pks.some((p) => p.rpId === 'spray.land')) {
          return 'spray.land';
        }
        return pks[0]?.rpId || (originHost === 'admin.spray.land' ? 'spray.land' : originHost);
      };

      // Strictly READ-ONLY Ops MCP JSON-RPC 2.0 endpoint (requires Cloudflare Access Service Token or admin Access JWT)
      if (pathname === '/api/admin/mcp' && request.method === 'POST') {
        if (!cfg.cfAccessConfigured) {
          return jsonResponse(
            {
              error:
                'Ops MCP is disabled until Cloudflare Access is configured (set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD).',
              code: 'CF_ACCESS_NOT_CONFIGURED'
            },
            503,
            request
          );
        }
        const assertionJwt = String(request.headers.get('Cf-Access-Jwt-Assertion') || '').trim();
        const cfAccess = await verifyCloudflareAccessJwt(assertionJwt, {
          teamDomain: cfg.cfAccessTeamDomain,
          audience: cfg.cfAccessAud
        });
        if (!cfAccess.valid) {
          return jsonResponse(
            {
              error: 'Valid Cloudflare Access assertion (Service Token or SSO) required for Ops MCP.',
              code: 'CF_ACCESS_REQUIRED',
              reason: cfAccess.reason
            },
            401,
            request
          );
        }
        const ipHash = await computeAdminIpHash();
        let authCtx;
        if (cfAccess.isServiceToken) {
          const clientIdHdr = String(request.headers.get('CF-Access-Client-Id') || '').trim();
          const tokenId = cfAccess.commonName || clientIdHdr;
          if (
            cfg.adminMcpServiceClientIds.length > 0 &&
            !cfg.adminMcpServiceClientIds.includes(cfAccess.commonName) &&
            (!clientIdHdr || !cfg.adminMcpServiceClientIds.includes(clientIdHdr))
          ) {
            return jsonResponse(
              {
                error: 'Cloudflare Access Service Token is not in ADMIN_MCP_SERVICE_CLIENT_IDS allowlist.',
                code: 'SERVICE_TOKEN_FORBIDDEN'
              },
              403,
              request
            );
          }
          authCtx = {
            actorId: `service:${tokenId || 'unknown'}`,
            actorEmail: cfAccess.email || tokenId || 'service-token',
            actorType: 'service_token',
            actorRole: 'analyst_readonly',
            accessMode: 'cf_access_service_token',
            ipHash,
            cfColo: adminCfColo,
            runtime: adminRuntimeMeta
          };
        } else {
          const userRow = cfAccess.email
            ? await env.DB.prepare('SELECT * FROM users WHERE LOWER(email) = ? LIMIT 1')
                .bind(cfAccess.email)
                .first()
            : null;
          if (!userRow) {
            return jsonResponse({ error: 'Admin account not found for Access identity.' }, 403, request);
          }
          const rbac = await resolveUserAdminRoles(d1Adapter, userRow, cfg);
          if (!rbac.isAdmin || !hasAdminPermission(rbac.permissions, 'admin:ops_mcp:read')) {
            return jsonResponse(
              { error: 'Insufficient role for Ops MCP (requires admin:ops_mcp:read).' },
              403,
              request
            );
          }
          authCtx = {
            actorId: userRow.id,
            actorEmail: userRow.email || cfAccess.email,
            actorType: 'human',
            actorRole: rbac.primaryRole,
            accessMode: 'cf_access_jwt',
            ipHash,
            cfColo: adminCfColo,
            runtime: adminRuntimeMeta
          };
        }
        const rpcBody = await request.json().catch(() => null);
        const rpcOut = await handleAdminOpsMcpJsonRpc(d1Adapter, rpcBody, authCtx);
        return jsonResponse(rpcOut, 200, request);
      }

      if (pathname === '/api/admin/v2/me' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const passkeys = await listUserPasskeys(d1Adapter, adm.user.id).catch(() => []);
        return jsonResponse(
          {
            user: sanitizeUser(adm.user),
            rbac: {
              roles: adm.rbac.roles,
              primaryRole: adm.rbac.primaryRole,
              permissions: adm.rbac.permissions,
              assignments: adm.rbac.assignments,
              inEnvAllowlist: Boolean(adm.rbac.inEnvAllowlist)
            },
            security: {
              accessMode: adm.accessMode,
              cfAccessConfigured: cfg.cfAccessConfigured,
              cfAccessVerified: Boolean(adm.cfAccess?.valid),
              cfAccessEmail: adm.cfAccess?.email || '',
              passkeyCount: passkeys.length,
              stepUpActive: Boolean(adm.stepUp?.valid),
              stepUpExpiresAt: adm.stepUp?.valid ? adm.stepUp.expiresAt : '',
              stepUpRemainingSec: adm.stepUp?.valid ? adm.stepUp.remainingSec : 0
            },
            runtime: adminRuntimeMeta,
            opsMcpTools: ADMIN_OPS_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description }))
          },
          200,
          request
        );
      }

      if (pathname === '/api/admin/v2/auth/step-up/options' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const rpId = await resolveAdminStepUpRpId(adm.user.id);
          const options = await issuePasskeyAssertionOptions(d1Adapter, {
            user: adm.user,
            purpose: 'admin_step_up',
            rpId,
            ttlMs: 3 * 60 * 1000
          });
          return jsonResponse({ ok: true, options }, 200, request);
        } catch (err) {
          return jsonResponse(
            {
              error: err?.message || 'Could not start Passkey step-up challenge.',
              code: err?.extra?.code || 'PASSKEY_REQUIRED'
            },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/auth/step-up/verify' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const body = await request.json().catch(() => ({}));
          const rpId = await resolveAdminStepUpRpId(adm.user.id);
          const verified = await verifyAndConsumePasskeyAssertionChallenge(d1Adapter, {
            user: adm.user,
            challenge: String(body?.challenge || ''),
            assertion: body?.assertion || body,
            purpose: 'admin_step_up',
            expectedRpId: rpId,
            allowedOrigins: resolveTrustedWebAuthnOrigins(request, cfg)
          });
          const session = await createAdminStepUpSession(d1Adapter, {
            userId: adm.user.id,
            credentialId: verified?.credentialId || String(body?.assertion?.credentialId || ''),
            scope: 'elevated'
          });
          await logAdminAudit(adm, {
            stepUpId: session.id,
            action: 'admin:step_up_elevate',
            targetType: 'session',
            targetId: session.id,
            meta: { ttlSec: session.ttlSec, rpId }
          });
          return jsonResponse({ ok: true, stepUp: session }, 200, request);
        } catch (err) {
          await logAdminAudit(adm, {
            action: 'admin:step_up_elevate',
            targetType: 'session',
            status: 'error',
            meta: { error: err?.message || 'verification failed' }
          });
          return jsonResponse(
            { error: err?.message || 'Passkey step-up verification failed.' },
            err?.statusCode || 403,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/auth/step-up/revoke' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const token = String(request.headers.get('X-Admin-Step-Up') || '').trim();
        const out = await revokeAdminStepUpSession(d1Adapter, { userId: adm.user.id, token });
        if (out.revoked) {
          await logAdminAudit(adm, {
            action: 'admin:step_up_revoke',
            targetType: 'session',
            targetId: adm.stepUp?.id || ''
          });
        }
        return jsonResponse({ ok: true, ...out }, 200, request);
      }

      if (pathname === '/api/admin/v2/overview' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const [overview, health, clientTelemetry, calibrationOverview] = await Promise.all([
          getAdminOverviewStats(d1Adapter, adminRuntimeMeta),
          getOperationalHealthReport(d1Adapter, {
            chain: { network: cfg.network, contractAddress: cfg.contractAddress, liveReady: cfg.liveChainReady },
            ipfsProvider: env.PINATA_JWT ? 'pinata' : env.MEDIA_BUCKET ? 'cloudflare-r2' : 'cloudflare-cid'
          }).catch(() => null),
          getTelemetryFunnelSummary(d1Adapter, { days: 14 }).catch(() => null),
          getAdminCalibrationOverview(d1Adapter, { topLimit: 8 }).catch(() => null)
        ]);
        return jsonResponse(
          scrubForbiddenAdminFields({ ...overview, health, clientTelemetry, calibrationOverview }),
          200,
          request
        );
      }

      if (pathname === '/api/admin/v2/users' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:users:read_redacted');
        if (adm.errorResponse) return adm.errorResponse;
        const canSeeFull = hasAdminPermission(adm.rbac.permissions, 'admin:users:read');
        const redactPii = !canSeeFull || url.searchParams.get('redact') === '1';
        const out = await searchAdminUsers(d1Adapter, {
          query: String(url.searchParams.get('q') || ''),
          filter: String(url.searchParams.get('filter') || 'all'),
          limit: Number(url.searchParams.get('limit') || 40),
          offset: Number(url.searchParams.get('offset') || 0),
          redactPii
        });
        return jsonResponse(scrubForbiddenAdminFields(out), 200, request);
      }

      const adminUserMatch = pathname.match(/^\/api\/admin\/v2\/users\/([^/]+)$/);
      if (adminUserMatch && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:users:read_redacted');
        if (adm.errorResponse) return adm.errorResponse;
        const targetUserId = decodeURIComponent(adminUserMatch[1]);
        const canSeeFull = hasAdminPermission(adm.rbac.permissions, 'admin:users:read');
        const redactPii = !canSeeFull || url.searchParams.get('redact') === '1';
        const dossier = await getAdminUser360(d1Adapter, targetUserId, { redactPii, cfg });
        if (!dossier) return jsonResponse({ error: 'User not found' }, 404, request);
        if (!redactPii) {
          ctx?.waitUntil?.(
            logAdminAudit(adm, {
              action: 'user:view_360',
              targetType: 'user',
              targetId: targetUserId,
              rowCount: 1
            })
          );
        }
        return jsonResponse(dossier, 200, request);
      }

      if (pathname === '/api/admin/v2/lands' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:lands:read');
        if (adm.errorResponse) return adm.errorResponse;
        const out = await searchAdminLands(d1Adapter, {
          query: String(url.searchParams.get('q') || ''),
          filter: String(url.searchParams.get('filter') || 'all'),
          limit: Number(url.searchParams.get('limit') || 40),
          offset: Number(url.searchParams.get('offset') || 0)
        });
        return jsonResponse(out, 200, request);
      }

      const landFreezeMatch = pathname.match(/^\/api\/admin\/v2\/lands\/([^/]+)\/freeze$/);
      if (landFreezeMatch && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:lands:write');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const parcelId = decodeURIComponent(landFreezeMatch[1]);
          const body = await request.json().catch(() => ({}));
          const reason = String(body?.reason || '').trim().slice(0, 240);
          const out = await adminSetLandFreeze(d1Adapter, {
            parcelId,
            frozen: Boolean(body?.frozen)
          });
          purgeOgEdgeCache({ parcelId: out.parcelId });
          await logAdminAudit(adm, {
            action: out.frozen ? 'land:freeze' : 'land:unfreeze',
            targetType: 'land',
            targetId: out.parcelId,
            reason,
            before: { frozen: out.beforeFrozen },
            after: { frozen: out.frozen }
          });
          return jsonResponse({ ok: true, ...out }, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err?.message || 'Could not update land freeze state' },
            err?.statusCode || 400,
            request
          );
        }
      }

      const landPurgeOgMatch = pathname.match(/^\/api\/admin\/v2\/lands\/([^/]+)\/purge-og$/);
      if (landPurgeOgMatch && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:lands:write');
        if (adm.errorResponse) return adm.errorResponse;
        const parcelId = decodeURIComponent(landPurgeOgMatch[1]).trim().toUpperCase();
        purgeOgEdgeCache({ parcelId });
        await logAdminAudit(adm, {
          action: 'land:purge_og_cache',
          targetType: 'land',
          targetId: parcelId
        });
        return jsonResponse({ ok: true, parcelId, purgedAt: new Date().toISOString() }, 200, request);
      }

      const adminLandContribMatch = pathname.match(/^\/api\/admin\/v2\/lands\/([^/]+)\/contributors$/);
      if (adminLandContribMatch) {
        const parcelId = decodeURIComponent(adminLandContribMatch[1]);
        if (request.method === 'GET') {
          const adm = await requireAdminRequest('admin:lands:read');
          if (adm.errorResponse) return adm.errorResponse;
          try {
            const out = await listAdminLandContributors(d1Adapter, { parcelId, adminUser: adm.user });
            return jsonResponse(out, 200, request);
          } catch (err) {
            return jsonResponse(
              { error: err?.message || 'Could not load land contributors' },
              err?.statusCode || 400,
              request
            );
          }
        }
        if (request.method === 'POST') {
          const adm = await requireAdminRequest('admin:lands:write');
          if (adm.errorResponse) return adm.errorResponse;
          try {
            const body = await request.json().catch(() => ({}));
            const reason = String(body?.reason || '').trim().slice(0, 240);
            const out = await adminAddLandContributor(d1Adapter, {
              parcelId,
              adminUser: adm.user,
              body
            });
            await logAdminAudit(adm, {
              action: 'land:contributor_add',
              targetType: 'land',
              targetId: out.parcelId || parcelId,
              reason: reason || 'Added contributor via Admin Console',
              after: {
                contributorSub: out.contributor?.contributorSub || '',
                contributorHandle: out.contributor?.name || '',
                alreadyContributor: Boolean(out.alreadyContributor),
                notified: Boolean(out.notified)
              }
            });
            if (!out.alreadyContributor && out.contributor?.contributorSub) {
              ctx?.waitUntil?.(
                recordUserActionEvent(d1Adapter, {
                  userId: adm.user.id,
                  actorLabel: adm.user.email || adm.user.username || 'Admin',
                  actorType: 'admin',
                  action: 'land.contributor_add',
                  category: 'land',
                  parcelId: out.parcelId || parcelId,
                  status: 'ok',
                  country: String(request.cf?.country || ''),
                  cfColo: String(request.cf?.colo || ''),
                  meta: {
                    contributorSub: out.contributor.contributorSub,
                    contributorHandle: out.contributor.name || '',
                    notified: Boolean(out.notified),
                    viaAdmin: true
                  }
                })
              );
            }
            return jsonResponse(out, 200, request);
          } catch (err) {
            return jsonResponse(
              { error: err?.message || 'Could not add land contributor' },
              err?.statusCode || 400,
              request
            );
          }
        }
      }

      const adminLandContribDelMatch = pathname.match(
        /^\/api\/admin\/v2\/lands\/([^/]+)\/contributors\/([^/]+)$/
      );
      if (adminLandContribDelMatch && request.method === 'DELETE') {
        const adm = await requireAdminRequest('admin:lands:write');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const parcelId = decodeURIComponent(adminLandContribDelMatch[1]);
          const contributorSub = decodeURIComponent(adminLandContribDelMatch[2]);
          const reason = String(url.searchParams.get('reason') || '').trim().slice(0, 240);
          const out = await adminRemoveLandContributor(d1Adapter, {
            parcelId,
            contributorSub,
            adminUser: adm.user
          });
          await logAdminAudit(adm, {
            action: 'land:contributor_remove',
            targetType: 'land',
            targetId: out.parcelId || parcelId,
            reason: reason || 'Removed contributor via Admin Console',
            before: {
              contributorSub,
              contributorHandle: out.removedContributor?.name || ''
            }
          });
          ctx?.waitUntil?.(
            recordUserActionEvent(d1Adapter, {
              userId: adm.user.id,
              actorLabel: adm.user.email || adm.user.username || 'Admin',
              actorType: 'admin',
              action: 'land.contributor_remove',
              category: 'land',
              parcelId: out.parcelId || parcelId,
              status: 'ok',
              country: String(request.cf?.country || ''),
              cfColo: String(request.cf?.colo || ''),
              meta: {
                contributorSub,
                contributorHandle: out.removedContributor?.name || '',
                viaAdmin: true
              }
            })
          );
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err?.message || 'Could not remove land contributor' },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/queue/signatures' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:lands:read');
        if (adm.errorResponse) return adm.errorResponse;
        const out = await listAdminSignatureQueue(d1Adapter, {
          status: String(url.searchParams.get('status') || 'pending'),
          parcelId: String(url.searchParams.get('parcelId') || ''),
          limit: Number(url.searchParams.get('limit') || 80)
        });
        return jsonResponse(out, 200, request);
      }

      const cancelSigMatch = pathname.match(/^\/api\/admin\/v2\/queue\/signatures\/([^/]+)\/cancel$/);
      if (cancelSigMatch && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:queue:rescue');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const requestId = decodeURIComponent(cancelSigMatch[1]);
          const body = await request.json().catch(() => ({}));
          const out = await adminCancelSignatureRequest(d1Adapter, {
            requestId,
            reason: String(body?.reason || ''),
            adminEmail: adm.user.email || ''
          });
          if (out.parcelId) purgeOgEdgeCache({ parcelId: out.parcelId });
          await logAdminAudit(adm, {
            action: 'queue:cancel_signature_request',
            targetType: 'signature_request',
            targetId: out.id,
            reason: out.reason || String(body?.reason || ''),
            before: { status: out.beforeStatus || out.status },
            after: { status: out.status, parcelId: out.parcelId, sculptureId: out.sculptureId || '' }
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err?.message || 'Could not cancel signature request' },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/agents' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:agents:read');
        if (adm.errorResponse) return adm.errorResponse;
        const canSeeFull = hasAdminPermission(adm.rbac.permissions, 'admin:users:read');
        const out = await searchAdminAgents(d1Adapter, {
          query: String(url.searchParams.get('q') || ''),
          limit: Number(url.searchParams.get('limit') || 50),
          redactPii: !canSeeFull
        });
        return jsonResponse(scrubForbiddenAdminFields(out), 200, request);
      }

      if (pathname === '/api/admin/v2/actions' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:actions:read');
        if (adm.errorResponse) return adm.errorResponse;
        const out = await listUserActionEvents(d1Adapter, {
          limit: Number(url.searchParams.get('limit') || 80),
          offset: Number(url.searchParams.get('offset') || 0),
          category: String(url.searchParams.get('category') || ''),
          action: String(url.searchParams.get('action') || ''),
          userId: String(url.searchParams.get('userId') || ''),
          parcelId: String(url.searchParams.get('parcelId') || ''),
          status: String(url.searchParams.get('status') || ''),
          actorType: String(url.searchParams.get('actorType') || ''),
          sinceHours: Number(url.searchParams.get('sinceHours') || 0)
        });
        if (url.searchParams.get('format') === 'csv') {
          const csv = rowsToSafeCsv(out.events, [
            'createdAt',
            'category',
            'action',
            'status',
            'actorType',
            'actorLabel',
            'userId',
            'agentId',
            'parcelId',
            'sculptureId',
            'country',
            'cfColo',
            'geohash6',
            'latencyMs',
            'meta'
          ]);
          await logAdminAudit(adm, {
            action: 'export:user_actions_csv',
            targetType: 'user_action_events',
            rowCount: out.events.length
          });
          return new Response(csv, {
            status: 200,
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="sprayland-actions-${Date.now()}.csv"`,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              ...corsHeaders(request)
            }
          });
        }
        return jsonResponse(out, 200, request);
      }

      if (pathname === '/api/admin/v2/actions/flush-basin' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:media:offload');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const res = await flushUserActionEventsToBasin(d1Adapter, {
            basinEndpoint: cfg.basinPipelineEndpoint,
            basinToken: cfg.basinPipelineToken,
            batchSize: 500
          });
          await logAdminAudit(adm, {
            action: 'basin:manual_flush',
            targetType: 'user_action_events',
            rowCount: Number(res.exported || 0),
            meta: res
          });
          return jsonResponse({ ok: true, ...res }, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err?.message || 'Basin pipeline flush failed' },
            502,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/schema' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:schema:read');
        if (adm.errorResponse) return adm.errorResponse;
        const includeCounts = url.searchParams.get('counts') !== '0';
        const out = await listSchemaTableInventory(d1Adapter, { includeRowCounts: includeCounts });
        return jsonResponse(out, 200, request);
      }

      if (pathname === '/api/admin/v2/rbac' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:audit:read');
        if (adm.errorResponse) return adm.errorResponse;
        const out = await listAdminRolesAndAssignments(d1Adapter);
        return jsonResponse(out, 200, request);
      }

      if (pathname === '/api/admin/v2/rbac/grant' && request.method === 'POST') {
        const adm = await requireAdminRequest('*', { requireStepUp: true });
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const body = await request.json().catch(() => ({}));
          const out = await grantAdminRole(d1Adapter, {
            targetIdentifier: String(body?.targetIdentifier || ''),
            roleSlug: String(body?.roleSlug || ''),
            grantedBy: adm.user.email || adm.user.id,
            reason: String(body?.reason || ''),
            expiresInHours: Number(body?.expiresInHours || 0)
          });
          await logAdminAudit(adm, {
            action: 'rbac:grant_role',
            targetType: 'user',
            targetId: out.userId,
            reason: out.reason,
            after: out
          });
          return jsonResponse({ ok: true, assignment: out }, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err?.message || 'Could not grant admin role' },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/rbac/revoke' && request.method === 'POST') {
        const adm = await requireAdminRequest('*', { requireStepUp: true });
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const body = await request.json().catch(() => ({}));
          const out = await revokeAdminRole(d1Adapter, {
            assignmentId: String(body?.assignmentId || ''),
            revokedBy: adm.user.email || adm.user.id,
            reason: String(body?.reason || ''),
            envAdminEmails: cfg.adminEmails
          });
          await logAdminAudit(adm, {
            action: 'rbac:revoke_role',
            targetType: 'admin_role_assignment',
            targetId: out.id,
            reason: out.reason || '',
            after: out
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err?.message || 'Could not revoke admin role' },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/v2/audit/verify' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:audit:read');
        if (adm.errorResponse) return adm.errorResponse;
        const integrity = await verifyAdminAuditChain(d1Adapter, {
          limit: Number(url.searchParams.get('limit') || 500)
        });
        return jsonResponse({ ok: integrity.ok, integrity }, 200, request);
      }

      if (pathname === '/api/admin/v2/audit' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:audit:read');
        if (adm.errorResponse) return adm.errorResponse;
        const out = await listAdminAuditLog(d1Adapter, {
          limit: Number(url.searchParams.get('limit') || 60),
          offset: Number(url.searchParams.get('offset') || 0),
          action: String(url.searchParams.get('action') || ''),
          actor: String(url.searchParams.get('actor') || ''),
          targetType: String(url.searchParams.get('targetType') || ''),
          targetId: String(url.searchParams.get('targetId') || '')
        });
        if (url.searchParams.get('format') === 'csv') {
          const csv = rowsToSafeCsv(out.entries, [
            'seq',
            'createdAt',
            'actorEmail',
            'actorType',
            'actorRole',
            'accessMode',
            'stepUpId',
            'action',
            'targetType',
            'targetId',
            'status',
            'reason',
            'rowCount',
            'cfColo',
            'ipHash',
            'prevHash',
            'entryHash'
          ]);
          return new Response(csv, {
            status: 200,
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="sprayland-admin-audit-${Date.now()}.csv"`,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              ...corsHeaders(request)
            }
          });
        }
        return jsonResponse(out, 200, request);
      }

      if (pathname === '/api/admin/v2/calibration/locations' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const out = await listAdminCalibrationLocations(d1Adapter, {
          query: String(url.searchParams.get('q') || ''),
          filter: String(url.searchParams.get('filter') || 'all'),
          sort: String(url.searchParams.get('sort') || 'recent'),
          limit: Number(url.searchParams.get('limit') || 60),
          offset: Number(url.searchParams.get('offset') || 0)
        });
        if (url.searchParams.get('format') === 'csv') {
          const csv = rowsToSafeCsv(out.locations, [
            'locationKey',
            'locationScope',
            'parcelId',
            'displayName',
            'areaLabel',
            'sceneKind',
            'uniqueContributorsCount',
            'recursiveUpdatesCount',
            'acceptedContributionsCount',
            'rejectedContributionsCount',
            'initialQualityScore',
            'currentQualityScore',
            'qualityDelta',
            'cornerCount',
            'floorAngleDeg',
            'floorPlaneConfidence',
            'avgInliers',
            'avgReprojErrPx',
            'avgLockMs',
            'avgGpsAccuracyM',
            'avgYawDriftDegPerMin',
            'maxYawDriftDegPerMin',
            'driftReportsCount',
            'relocalizationsTotal',
            'trackingLossesTotal',
            'avgSessionStableSec',
            'webxrPct',
            'interferencePct',
            'sampleImageCount',
            'lastUpdatedAt'
          ]);
          ctx?.waitUntil?.(
            logAdminAudit(adm, {
              action: 'calibration:export_csv',
              targetType: 'calibration',
              rowCount: out.locations.length
            })
          );
          return new Response(csv, {
            status: 200,
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': `attachment; filename="sprayland-ar-calibration-${Date.now()}.csv"`,
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              ...corsHeaders(request)
            }
          });
        }
        return jsonResponse(scrubForbiddenAdminFields(out), 200, request);
      }

      const adminCalLocMatch = pathname.match(/^\/api\/admin\/v2\/calibration\/locations\/([^/]+)$/);
      if (adminCalLocMatch && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const detail = await getAdminCalibrationLocationDetail(
          d1Adapter,
          decodeURIComponent(adminCalLocMatch[1])
        );
        if (!detail) return jsonResponse({ error: 'Calibration location not found' }, 404, request);
        return jsonResponse(scrubForbiddenAdminFields(detail), 200, request);
      }

      const adminCalLocResetMatch = pathname.match(
        /^\/api\/admin\/v2\/calibration\/locations\/([^/]+)\/reset$/
      );
      if (adminCalLocResetMatch && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:moderate');
        if (adm.errorResponse) return adm.errorResponse;
        const locationKey = decodeURIComponent(adminCalLocResetMatch[1]);
        const body = await request.json().catch(() => ({}));
        const out = await resetAdminCalibrationLocation(d1Adapter, locationKey, {
          deleteSampleImageFn: (key) => deleteCalibrationSampleImageFromMedia(env, key),
          clearParcelAnchorPack: body?.clearParcelAnchorPack !== false
        });
        if (!out.reset) return jsonResponse({ error: out.error || 'Not found' }, 404, request);
        await logAdminAudit(adm, {
          action: 'calibration:reset_location',
          targetType: 'calibration_location',
          targetId: out.locationKey,
          meta: {
            parcelId: out.parcelId,
            clearedSamples: out.clearedSamples,
            clearedContributions: out.clearedContributions,
            clearedDriftReports: out.clearedDriftReports,
            clearedAnchorPack: out.clearedAnchorPack,
            reason: String(body?.reason || '').slice(0, 160)
          }
        });
        return jsonResponse(out, 200, request);
      }

      const adminCalSampleImgMatch = pathname.match(
        /^\/api\/admin\/v2\/calibration\/samples\/([^/]+)\/image$/
      );
      if (adminCalSampleImgMatch && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const sampleId = decodeURIComponent(adminCalSampleImgMatch[1]);
        const sample = await getAdminCalibrationSampleRecord(d1Adapter, sampleId);
        if (!sample) return jsonResponse({ error: 'Diagnostic sample not found' }, 404, request);
        if (sample.r2_key) {
          const obj = await getCalibrationSampleImageFromMedia(env, sample.r2_key);
          if (obj?.bytes) {
            return new Response(obj.bytes, {
              status: 200,
              headers: {
                'Content-Type': obj.contentType || sample.mime_type || 'image/jpeg',
                'Cache-Control': 'private, max-age=300',
                'X-Content-Type-Options': 'nosniff',
                ...corsHeaders(request)
              }
            });
          }
        }
        if (sample.thumbnail_data_url) {
          const decoded = decodeImageDataUrl(sample.thumbnail_data_url, { maxBytes: 240 * 1024 });
          if (decoded?.bytes) {
            return new Response(decoded.bytes, {
              status: 200,
              headers: {
                'Content-Type': decoded.mime || 'image/jpeg',
                'Cache-Control': 'private, max-age=300',
                'X-Content-Type-Options': 'nosniff',
                ...corsHeaders(request)
              }
            });
          }
        }
        return jsonResponse({ error: 'Diagnostic sample image bytes unavailable' }, 404, request);
      }

      const adminCalSampleDelMatch = pathname.match(/^\/api\/admin\/v2\/calibration\/samples\/([^/]+)$/);
      if (adminCalSampleDelMatch && request.method === 'DELETE') {
        const adm = await requireAdminRequest('admin:moderate');
        if (adm.errorResponse) return adm.errorResponse;
        const sampleId = decodeURIComponent(adminCalSampleDelMatch[1]);
        const out = await deleteAdminCalibrationSample(d1Adapter, sampleId, {
          deleteSampleImageFn: (key) => deleteCalibrationSampleImageFromMedia(env, key)
        });
        if (!out.deleted) return jsonResponse({ error: out.error || 'Not found' }, 404, request);
        await logAdminAudit(adm, {
          action: 'calibration:delete_sample',
          targetType: 'calibration_sample',
          targetId: sampleId,
          meta: { locationKey: out.locationKey }
        });
        return jsonResponse(out, 200, request);
      }

      // ---- Legacy /api/admin/* endpoints (upgraded to unified RBAC + Cloudflare Access + Audit Log) ----
      if (pathname === '/api/admin/metrics' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const [report, clientTelemetry, calibrationOverview] = await Promise.all([
          getOperationalHealthReport(d1Adapter, {
            chain: { network: cfg.network, contractAddress: cfg.contractAddress, liveReady: cfg.liveChainReady },
            ipfsProvider: env.PINATA_JWT ? 'pinata' : env.MEDIA_BUCKET ? 'cloudflare-r2' : 'cloudflare-cid'
          }),
          getTelemetryFunnelSummary(d1Adapter, { days: 14 }).catch(() => null),
          getAdminCalibrationOverview(d1Adapter, { topLimit: 8 }).catch(() => null)
        ]);
        return jsonResponse(
          { ...report, r2MediaEnabled: Boolean(env.MEDIA_BUCKET), clientTelemetry, calibrationOverview },
          200,
          request
        );
      }

      if (pathname === '/api/admin/abuse' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const report = await listAdminAbuseReport(d1Adapter);
        return jsonResponse(report, 200, request);
      }

      if (pathname === '/api/admin/abuse/clear' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:moderate:clear');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const body = await request.json().catch(() => ({}));
          const note = body?.note || 'Cleared by administrator';
          const out = await adminClearAbuseActor(d1Adapter, {
            actorKey: body?.actorKey,
            adminUser: adm.user,
            note
          });
          await logAdminAudit(adm, {
            action: 'moderation:abuse_clear',
            targetType: 'actor',
            targetId: String(body?.actorKey || ''),
            reason: String(note)
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err.message || 'Could not clear actor strikes' },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/abuse/mute' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:moderate');
        if (adm.errorResponse) return adm.errorResponse;
        try {
          const body = await request.json().catch(() => ({}));
          const note = body?.note || 'Placed in cooling box by administrator';
          const durationHours = Number(body?.durationHours || 24);
          const out = await adminMuteAbuseActor(d1Adapter, {
            actorKey: body?.actorKey,
            adminUser: adm.user,
            durationHours,
            suppressTicker: body?.suppressTicker !== false,
            addStrikes: Number(body?.addStrikes || 5),
            note
          });
          await logAdminAudit(adm, {
            action: 'moderation:abuse_mute',
            targetType: 'actor',
            targetId: String(body?.actorKey || ''),
            reason: String(note),
            after: { durationHours, suppressTicker: body?.suppressTicker !== false }
          });
          return jsonResponse(out, 200, request);
        } catch (err) {
          return jsonResponse(
            { error: err.message || 'Could not mute actor' },
            err?.statusCode || 400,
            request
          );
        }
      }

      if (pathname === '/api/admin/media/offload-batch' && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:media:offload');
        if (adm.errorResponse) return adm.errorResponse;
        const body = await request.json().catch(() => ({}));
        const maxRows = Math.max(1, Math.min(50, Number(body?.maxRows || 25)));
        const [offload, pruned] = await Promise.all([
          offloadLegacyD1MediaBatch(d1Adapter, env, { origin: url.origin, maxRows }),
          pruneExpiredStagedBlobs(env, { maxDeletes: 100 })
        ]);
        await logAdminAudit(adm, {
          action: 'media:offload_batch',
          targetType: 'r2_media',
          meta: { maxRows, offload, pruned }
        });
        return jsonResponse({ ok: true, r2MediaEnabled: Boolean(env.MEDIA_BUCKET), offload, pruned }, 200, request);
      }

      if (pathname === '/api/admin/sculptures' && request.method === 'GET') {
        const adm = await requireAdminRequest('admin:read');
        if (adm.errorResponse) return adm.errorResponse;
        const { results } = await env.DB.prepare('SELECT * FROM sculptures ORDER BY created_at DESC').all();
        return jsonResponse(
          {
            sculptures: (results || []).map((r) =>
              serializeSculptureRow(r, { includeAdminFields: true, includeVoxels: true })
            )
          },
          200,
          request
        );
      }

      const visMatch = pathname.match(/^\/api\/admin\/sculptures\/([^/]+)\/visibility$/);
      if (visMatch && request.method === 'POST') {
        const adm = await requireAdminRequest('admin:moderate');
        if (adm.errorResponse) return adm.errorResponse;
        const id = decodeURIComponent(visMatch[1]);
        const existing = await env.DB.prepare('SELECT * FROM sculptures WHERE id = ?').bind(id).first();
        if (!existing) return jsonResponse({ error: 'Sculpture not found' }, 404, request);
        const body = await request.json().catch(() => ({}));
        const hidden = body?.hidden ? 1 : 0;
        const reason = String(body?.reason || '').trim().slice(0, 160);
        await env.DB.prepare(
          'UPDATE sculptures SET hidden = ?, hidden_reason = ?, hidden_by = ? WHERE id = ?'
        )
          .bind(hidden, hidden ? reason || 'Moderated by admin' : '', hidden ? adm.user.email : '', id)
          .run();
        purgeOgEdgeCache({ parcelId: existing.parcel_id || '', sculptureId: id });
        await logAdminAudit(adm, {
          action: hidden ? 'moderation:sculpture_hide' : 'moderation:sculpture_unhide',
          targetType: 'sculpture',
          targetId: id,
          reason: hidden ? reason || 'Moderated by admin' : 'Restored visible',
          before: { hidden: Number(existing.hidden || 0) === 1, parcelId: existing.parcel_id || '' },
          after: { hidden: Boolean(hidden), parcelId: existing.parcel_id || '' }
        });
        const updated = await env.DB.prepare('SELECT * FROM sculptures WHERE id = ?').bind(id).first();
        return jsonResponse(
          {
            sculpture: serializeSculptureRow(updated, { includeAdminFields: true, includeVoxels: true })
          },
          200,
          request
        );
      }

      return jsonResponse({ error: 'Unknown admin endpoint' }, 404, request);
    }

    // Server-Blind Location-Locked E2EE Sculpture Chat Routes
    const chatDb = {
      get: (sql, params = []) => env.DB.prepare(sql).bind(...params).first(),
      all: async (sql, params = []) => {
        const res = await env.DB.prepare(sql).bind(...params).all();
        return res.results || [];
      },
      run: (sql, params = []) => env.DB.prepare(sql).bind(...params).run()
    };

    if (pathname === '/api/chat/key-backup') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        if (request.method === 'GET') {
          const out = await getUserChatKeyBackup(chatDb, { user });
          return jsonResponse(out, 200, request);
        }
        if (request.method === 'PUT' || request.method === 'POST') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: `key-backup:${user.id}` });
          const body = await request.json().catch(() => ({}));
          const out = await saveUserChatKeyBackup(chatDb, { user, body });
          return jsonResponse(out, 200, request);
        }
        if (request.method === 'DELETE') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: `key-backup:${user.id}` });
          const out = await deleteUserChatKeyBackup(chatDb, { user });
          return jsonResponse(out, 200, request);
        }
        return jsonResponse({ error: 'Method not allowed' }, 405, request);
      } catch (err) {
        return workerWriteError(err, 'Chat key backup request failed', {
          user,
          scope: 'chat_admin'
        });
      }
    }

    if (pathname === '/api/chat/pending-grants' && request.method === 'GET') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const out = await listPendingGrantsForGrantor(chatDb, { user });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Chat request failed' }, err?.statusCode || 400, request);
      }
    }

    // Land-first chat endpoints (/api/lands/:parcelId/chat/*) + legacy /api/sculptures/:id/chat/* aliases
    const chatMatch = pathname.match(
      /^\/api\/(?:lands|sculptures)\/([^/]+)\/chat\/(init|clue|enter|request-grant|claim-grant|pending-grants|grants|messages)$/
    );
    if (chatMatch) {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      const sculptureId = decodeURIComponent(chatMatch[1]);
      const action = chatMatch[2];
      const userAgent = request.headers.get('User-Agent') || '';

      try {
        if (action === 'pending-grants' && request.method === 'GET') {
          const out = await listPendingGrantsForGrantor(chatDb, { user, sculptureId });
          return jsonResponse(out, 200, request);
        }
        if (request.method !== 'POST') {
          return jsonResponse({ error: 'Method not allowed' }, 405, request);
        }
        const body = await request.json().catch(() => ({}));
        let out;
        if (action === 'init') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: sculptureId });
          out = await initChatBoard(chatDb, { sculptureId, user, body, userAgent });
        } else if (action === 'clue') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: sculptureId });
          out = await updateBoardClue(chatDb, { sculptureId, user, body, userAgent });
        } else if (action === 'enter') {
          out = await enterChatBoard(chatDb, { sculptureId, user, body, userAgent });
        } else if (action === 'request-grant') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: sculptureId });
          out = await requestChatGrant(chatDb, { sculptureId, user, body, userAgent });
        } else if (action === 'claim-grant') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: sculptureId });
          out = await claimClueUnlockedGrant(chatDb, { sculptureId, user, body, userAgent });
        } else if (action === 'grants') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: sculptureId });
          out = await submitPeerGrant(chatDb, { sculptureId, user, body });
        } else if (action === 'messages') {
          await guardWorkerWrite('chat_message', {
            user,
            resourceKey: sculptureId,
            duplicatePayload: [sculptureId, String(body?.ciphertextB64 || '').slice(0, 128)]
          });
          out = await postEncryptedChatMessage(chatDb, { sculptureId, user, body, userAgent });
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Chat request failed', {
          user,
          scope: action === 'messages' ? 'chat_message' : 'chat_admin'
        });
      }
    }

    // Encrypted IPFS Pinned Messages (Land Holder Updateable, Non-Spoofable Physical Parcel Unlock)
    const pinMatch = pathname.match(
      /^\/api\/sculptures\/([^/]+)\/pins\/(meta|owner-seal|batch|challenge|unlock)$/
    );
    if (pinMatch) {
      const sculptureId = decodeURIComponent(pinMatch[1]);
      const action = pinMatch[2];
      const userAgent = request.headers.get('User-Agent') || '';
      const readWorkerIpfsJson = async (cid) => {
        try {
          const r2Obj = await getIpfsObjectFromMedia(env, cid);
          if (r2Obj) {
            const buf = await r2Obj.arrayBuffer();
            return JSON.parse(new TextDecoder().decode(new Uint8Array(buf)));
          }
          if (!env.IPFS_KV) return null;
          const { value } = await env.IPFS_KV.getWithMetadata(`cid:${cid}`);
          if (!value) return null;
          const bin = atob(value);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          return JSON.parse(new TextDecoder().decode(bytes));
        } catch {
          return null;
        }
      };
      const pinWorkerJson = async (obj, fileName) => {
        if (env.PINATA_JWT) {
          return pinToPinataJson(obj, fileName, env, cfg);
        }
        return pinToKv(
          new TextEncoder().encode(JSON.stringify(obj, null, 2)),
          'application/json',
          url.origin,
          env
        );
      };

      try {
        if (action === 'meta' && request.method === 'GET') {
          return jsonResponse(await getPinnedBatchMeta(d1Adapter, { sculptureId }), 200, request);
        }
        if (request.method !== 'POST') {
          return jsonResponse({ error: 'Method not allowed' }, 405, request);
        }
        const user = await getAuthUser(request, env, cfg);
        if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
        // Only pin batch writes consume chat_admin budget; read/unlock handshakes (owner-seal, challenge, unlock) do not.
        if (action === 'batch') {
          await guardWorkerWrite('chat_admin', { user, resourceKey: sculptureId });
        }
        const body = await request.json().catch(() => ({}));
        let out;
        if (action === 'owner-seal') {
          out = await getOwnerPinSeal(d1Adapter, {
            sculptureId,
            user,
            readIpfsJsonFn: readWorkerIpfsJson,
            pinMasterKek: cfg.pinMasterKek
          });
        } else if (action === 'batch') {
          out = await saveEncryptedPinBatch(d1Adapter, {
            sculptureId,
            user,
            body,
            pinJsonFn: pinWorkerJson
          });
        } else if (action === 'challenge') {
          out = await issueParcelPresenceChallenge(d1Adapter, {
            sculptureId,
            user,
            body,
            userAgent
          });
        } else if (action === 'unlock') {
          out = await unlockPinnedBatchForParcelVisitor(d1Adapter, {
            sculptureId,
            user,
            body,
            userAgent,
            readIpfsJsonFn: readWorkerIpfsJson,
            pinMasterKek: cfg.pinMasterKek,
            expectedRpId: resolveWorkerRpId(request, url)
          });
        }
        return jsonResponse(out, 200, request);
      } catch (err) {
        return workerWriteError(err, 'Pinned IPFS message request failed', { scope: 'chat_admin' });
      }
    }

    // Sculpture 3D Model / GLB Export & ERC-721 Marketplace Metadata
    const glbMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/model(?:\.glb)?$/);
    if (glbMatch && request.method === 'GET') {
      const id = decodeURIComponent(glbMatch[1]);
      const row = await env.DB.prepare('SELECT * FROM sculptures WHERE id = ?').bind(id).first();
      if (!row) return jsonResponse({ error: 'Sculpture not found' }, 404, request);
      const caller = await getAuthUser(request, env, cfg);
      if (row.hidden && !caller?.is_admin) {
        return jsonResponse({ error: 'Sculpture not available' }, 404, request);
      }
      const custom = await env.DB.prepare('SELECT * FROM sculpture_models WHERE sculpture_id = ?')
        .bind(id)
        .first();
      if (custom) {
        let modelBytes = null;
        let modelSource = '';
        const cid = custom.model_cid || row.ipfs_model_cid || '';
        const fmt = String(custom.model_format || 'glb').toLowerCase();
        const resolvedMime =
          custom.mime_type || FORMAT_MIME_TYPES[fmt] || 'application/octet-stream';

        if (cid && env.MEDIA_BUCKET) {
          const r2Model = await getModelBinaryFromMedia(env, cid).catch(() => null);
          if (r2Model?.bytes && r2Model.bytes.length > 0) {
            modelBytes = r2Model.bytes;
            modelSource = 'r2-cache';
          }
        }
        if (!modelBytes && custom.inline_b64) {
          modelBytes = b64ToModelBytes(custom.inline_b64);
          modelSource = 'db-inline';
          if (cid && env.MEDIA_BUCKET && modelBytes.length <= CUSTOM_MODEL_MAX_BYTES) {
            const r2Backfill = putModelBinaryToMedia(env, {
              cid,
              bytes: modelBytes,
              contentType: resolvedMime
            }).catch(() => {});
            if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(r2Backfill);
          }
        }
        if (!modelBytes && cid && env.IPFS_KV) {
          const { value } = await env.IPFS_KV.getWithMetadata(`cid:${cid}`);
          if (value) {
            modelBytes = b64ToModelBytes(value);
            modelSource = 'kv-cache';
            if (env.MEDIA_BUCKET && modelBytes.length <= CUSTOM_MODEL_MAX_BYTES) {
              const r2Backfill = putModelBinaryToMedia(env, {
                cid,
                bytes: modelBytes,
                contentType: resolvedMime
              }).catch(() => {});
              if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(r2Backfill);
            }
          }
        }
        if (!modelBytes && (cid || custom.model_url)) {
          const fetched = await fetchModelBytesFromGateways({
            cid,
            gatewayBase: cfg.ipfsGateway,
            gatewayUrl: custom.gateway_url || '',
            externalUrl: custom.model_url || '',
            format: fmt,
            maxBytes: CUSTOM_MODEL_MAX_BYTES,
            readCatalogEmojiGlb: d1Adapter.readCatalogEmojiGlb,
            writeCatalogEmojiGlb: d1Adapter.writeCatalogEmojiGlb
          });
          if (fetched?.bytes && fetched.bytes.length > 0) {
            modelBytes = fetched.bytes;
            modelSource = 'ipfs-gateway';
            // Backfill edge R2 (preferred) or KV cache so subsequent loads are instant and never hit gateway rate limits
            if (cid && fetched.bytes.length <= CUSTOM_MODEL_MAX_BYTES) {
              const cacheWrite = env.MEDIA_BUCKET
                ? putModelBinaryToMedia(env, {
                    cid,
                    bytes: fetched.bytes,
                    contentType: resolvedMime
                  }).catch(() => {})
                : env.IPFS_KV
                  ? env.IPFS_KV.put(
                      `cid:${cid}`,
                      modelBytesToB64(fetched.bytes),
                      { metadata: { contentType: resolvedMime } }
                    ).catch(() => {})
                  : Promise.resolve();
              if (ctx && typeof ctx.waitUntil === 'function') {
                ctx.waitUntil(cacheWrite);
              } else {
                await cacheWrite;
              }
            }
          }
        }
        if (modelBytes) {
          return new Response(modelBytes, {
            status: 200,
            headers: {
              'Content-Type': resolvedMime,
              'Content-Disposition': `inline; filename="graffiland-${row.id}.${fmt}"`,
              'Cache-Control': 'public, max-age=86400',
              'X-Model-Source': modelSource,
              ...corsHeaders(request)
            }
          });
        }
        if (custom.model_url) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: custom.model_url,
              'Cache-Control': 'no-store',
              ...corsHeaders(request)
            }
          });
        }
        if (cid && /^[a-zA-Z0-9_-]{16,128}$/.test(cid)) {
          const gwBase = String(cfg.ipfsGateway || 'https://gateway.pinata.cloud/ipfs').replace(
            /\/+$/,
            ''
          );
          return new Response(null, {
            status: 302,
            headers: {
              Location: `${gwBase}/${cid}`,
              'Cache-Control': 'no-store',
              'X-Model-Source': 'ipfs-redirect',
              ...corsHeaders(request)
            }
          });
        }
        // NEVER silently fall through to a 1-voxel placeholder box for a custom 3D model!
        return new Response(
          JSON.stringify({
            error: `3D .${fmt.toUpperCase()} model asset is temporarily unreachable from IPFS.`,
            cid
          }),
          {
            status: 502,
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-store',
              ...corsHeaders(request)
            }
          }
        );
      }
      const voxels = JSON.parse(row.voxels_json || '[]');
      const glb = buildSculptureGlb(voxels, {
        id: row.id,
        title: row.title,
        parcelId: row.parcel_id,
        geohash: row.geohash
      });
      return new Response(glb, {
        status: 200,
        headers: {
          'Content-Type': 'model/gltf-binary',
          'Content-Disposition': `inline; filename="graffiland-${row.id}.glb"`,
          'Cache-Control': 'public, max-age=86400',
          ...corsHeaders(request)
        }
      });
    }

    const metaMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/metadata\.json$/);
    if (metaMatch && request.method === 'GET') {
      const id = decodeURIComponent(metaMatch[1]);
      const row = await getWorkerSculptureRow('s.id = ?', id);
      if (!row) return jsonResponse({ error: 'Sculpture not found' }, 404, request);
      const caller = await getAuthUser(request, env, cfg);
      if (row.hidden && !caller?.is_admin) {
        return jsonResponse({ error: 'Sculpture not available' }, 404, request);
      }
      return jsonResponse(
        formatMarketplaceTokenMetadata(row, { apiOrigin: url.origin, publicUrl: cfg.publicUrl }),
        200,
        request
      );
    }

    const transferMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/transfer$/);
    if (transferMatch && request.method === 'POST') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      const id = decodeURIComponent(transferMatch[1]);
      const body = await request.json().catch(() => ({}));
      try {
        const result = await transferSculptureNft(chatDb, {
          sculptureId: id,
          callerUser: user,
          toAddress: body?.toAddress,
          txHash: body?.txHash,
          signature: body?.signature,
          decryptEmbeddedPrivateKey: async (u) =>
            decryptWalletPrivateKey(u.encrypted_wallet_json, cfg.walletEncryptionKey),
          chainCfg: cfg
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Transfer failed', ...(err?.extra || {}) },
          err?.statusCode || 400,
          request
        );
      }
    }

    const syncMatch = pathname.match(/^\/api\/sculptures\/([^/]+)\/sync-ownership$/);
    if (syncMatch && request.method === 'POST') {
      const id = decodeURIComponent(syncMatch[1]);
      const caller = await getAuthUser(request, env, cfg);
      try {
        const result = await syncSculptureOwnership(chatDb, {
          sculptureId: id,
          chainCfg: cfg,
          callerUser: caller
        });
        return jsonResponse(result, 200, request);
      } catch (err) {
        return jsonResponse(
          { error: err.message || 'Ownership sync failed' },
          err?.statusCode || 400,
          request
        );
      }
    }

    // Single sculpture GET / PUT / DELETE
    const scMatch = pathname.match(/^\/api\/sculptures\/([^/]+)$/);
    if (scMatch && request.method === 'PUT') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const body = await request.json().catch(() => ({}));
        const out = await directOwnerUpdateSculpture(d1Adapter, {
          sculptureId: decodeURIComponent(scMatch[1]),
          user,
          body,
          pinSculptureFn: makeWorkerPinHook(),
          emitMetadataUpdateFn: makeWorkerMetadataUpdateHook()
        });
        purgeOgEdgeCache({
          sculptureId: decodeURIComponent(scMatch[1]),
          parcelId: out?.parcelId || out?.sculpture?.parcelId || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Update failed' }, err?.statusCode || 400, request);
      }
    }

    if (scMatch && request.method === 'DELETE') {
      const user = await getAuthUser(request, env, cfg);
      if (!user) return jsonResponse({ error: 'Google sign-in required' }, 401, request);
      try {
        const deletedId = decodeURIComponent(scMatch[1]);
        const out = await directOwnerDeleteSculpture(d1Adapter, {
          sculptureId: deletedId,
          user
        });
        purgeOgEdgeCache({
          sculptureId: deletedId,
          parcelId: out?.parcelId || out?.sculpture?.parcelId || ''
        });
        return jsonResponse(out, 200, request);
      } catch (err) {
        return jsonResponse({ error: err.message || 'Delete failed' }, err?.statusCode || 400, request);
      }
    }

    if (scMatch && request.method === 'GET') {
      const id = decodeURIComponent(scMatch[1]);
      const row = await getWorkerSculptureRow('s.id = ?', id);
      if (!row) return jsonResponse({ error: 'Sculpture not found' }, 404, request);
      const caller = await getAuthUser(request, env, cfg);
      const viewerIsLandOwner = caller
        ? await isUserLandOwner(d1Adapter, { parcelId: row.parcel_id, user: caller })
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
        return jsonResponse({ error: 'Sculpture not available' }, 404, request);
      }
      const transfers = await listSculptureTransfers(chatDb, id);
      const viewerCanContribute = caller
        ? await isUserParcelContributor(d1Adapter, { parcelId: row.parcel_id, user: caller })
        : false;
      const landSettings = await getLandSettingsInternal(d1Adapter, row.parcel_id);
      return jsonResponse(
        {
          sculpture: serializeSculptureRow(row, {
            includeAdminFields: Boolean(caller?.is_admin),
            includeVoxels: true,
            transfers,
            viewerCanContribute,
            viewerIsLandOwner,
            parcelFrozen: landSettings.frozen
          })
        },
        200,
        request
      );
    }

    // Public R2 Media CDN proxy (previews/, profiles/, models/ only; staged/ & snapshots/ strictly blocked)
    const mediaMatch = pathname.match(/^\/api\/media\/(.+)$/);
    if (mediaMatch && (request.method === 'GET' || request.method === 'HEAD')) {
      const mediaKey = decodeURIComponent(mediaMatch[1]);
      return serveR2MediaResponse(env, mediaKey, request, corsHeaders);
    }

    // R2-first + KV-fallback IPFS CID gateway
    const ipfsMatch = pathname.match(/^\/ipfs\/([a-zA-Z0-9_-]{10,128})$/);
    if (ipfsMatch && request.method === 'GET') {
      const cid = ipfsMatch[1];
      const r2Obj = await getIpfsObjectFromMedia(env, cid).catch(() => null);
      if (r2Obj) {
        const storedType = String(r2Obj.contentType || '').toLowerCase();
        return new Response(r2Obj.body, {
          status: 200,
          headers: {
            'Content-Type': SAFE_GATEWAY_MIME.has(storedType) ? storedType : 'application/octet-stream',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'X-Ipfs-Source': 'r2',
            ...corsHeaders(request)
          }
        });
      }
      if (!env.IPFS_KV) return jsonResponse({ error: 'CID not found' }, 404, request);
      const { value, metadata } = await env.IPFS_KV.getWithMetadata(`cid:${cid}`);
      if (!value) return jsonResponse({ error: 'CID not found' }, 404, request);
      const bin = atob(value);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const storedType = String(metadata?.contentType || '').toLowerCase();
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': SAFE_GATEWAY_MIME.has(storedType) ? storedType : 'application/octet-stream',
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Ipfs-Source': 'kv',
          ...corsHeaders(request)
        }
      });
    }

    // Frontend hostnames (spray.land, admin.spray.land, new.spray.land): serve from Workers Static Assets.
    if (frontendHost && isReadMethod && !pathname.startsWith('/api/') && !pathname.startsWith('/ipfs/')) {
      if (env?.ASSETS) {
        try {
          const isAdminHost =
            url.hostname.toLowerCase() === 'admin.spray.land' ||
            url.hostname.toLowerCase().startsWith('admin.');
          const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');
          const isStaticBundlePath =
            pathname.startsWith('/assets/') ||
            pathname.startsWith('/favicon') ||
            pathname === '/apple-touch-icon.png';

          // Serve isolated dist/admin/index.html on admin.spray.land (and hardened headers on /admin*)
          if ((isAdminHost && !isStaticBundlePath) || isAdminPath) {
            if (cfg.cfAccessConfigured) {
              const assertionJwt = String(request.headers.get('Cf-Access-Jwt-Assertion') || '').trim();
              const cfAccess = await verifyCloudflareAccessJwt(assertionJwt, {
                teamDomain: cfg.cfAccessTeamDomain,
                audience: cfg.cfAccessAud
              });
              if (!cfAccess.valid) {
                return new Response('Cloudflare Access authentication required.', {
                  status: 401,
                  headers: {
                    'Content-Type': 'text/plain; charset=utf-8',
                    'Cache-Control': 'no-store',
                    'X-Robots-Tag': 'noindex, nofollow, noarchive',
                    'X-Frame-Options': 'DENY'
                  }
                });
              }
            }
            const adminAssetUrl = new URL('/admin/index.html', url.origin);
            const adminRes = await env.ASSETS.fetch(
              new Request(adminAssetUrl.toString(), {
                method: request.method === 'HEAD' ? 'HEAD' : 'GET',
                headers: { Accept: 'text/html,application/xhtml+xml' }
              })
            );
            const adminHeaders = new Headers(adminRes.headers);
            adminHeaders.set('Content-Type', 'text/html; charset=utf-8');
            adminHeaders.set('Cache-Control', 'no-store, max-age=0');
            adminHeaders.set('CDN-Cache-Control', 'no-store');
            adminHeaders.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
            adminHeaders.set('X-Frame-Options', 'DENY');
            adminHeaders.set('X-Content-Type-Options', 'nosniff');
            adminHeaders.set('Referrer-Policy', 'no-referrer');
            adminHeaders.set('Content-Signal', 'search=no, ai-input=no, ai-train=no');
            adminHeaders.set(
              'Content-Security-Policy',
              "default-src 'self'; script-src 'self' https://accounts.google.com https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https:; connect-src 'self' https://api.spray.land https://spray.land https://admin.spray.land https://accounts.google.com https://cloudflareinsights.com; frame-src https://accounts.google.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
            );
            return new Response(request.method === 'HEAD' ? null : adminRes.body, {
              status: adminRes.status,
              headers: adminHeaders
            });
          }

          let assetRes = await env.ASSETS.fetch(request);
          const staticAssetRequest = isStaticAssetPath(pathname);
          // Never answer missing static assets (/assets/*, /draco/*, /.well-known/*, *.js, *.css,
          // *.json, ...) with a soft-404 HTML page or an immutable cache header.
          if (staticAssetRequest) {
            if (shouldRejectStaticAssetResponse(pathname, assetRes)) {
              return buildMissingAssetResponse(pathname, request, corsHeaders(request));
            }
          } else if (assetRes.status === 404) {
            // Explicit SPA fallback because wrangler.toml uses `not_found_handling = "none"`.
            // Fetch "/" (not "/index.html") to avoid html_handling="auto-trailing-slash" 307s.
            assetRes = await env.ASSETS.fetch(
              new Request(new URL('/', url.origin).toString(), {
                method: request.method === 'HEAD' ? 'HEAD' : 'GET',
                headers: { Accept: 'text/html,application/xhtml+xml' }
              })
            );
          }
          const headers = new Headers(assetRes.headers);
          const isHtml = (headers.get('Content-Type') || '').toLowerCase().includes('text/html');
          if (isHtml) {
            applyFrontendDiscoveryHeaders(headers, {
              publicOrigin: url.origin,
              apiOrigin: discoveryApiOrigin,
              contentSignal
            });
            headers.set('Cache-Control', HTML_SHELL_CACHE_CONTROL);
            headers.set('CDN-Cache-Control', 'no-store');
          } else if (pathname === '/sw.js') {
            headers.set('Content-Type', 'application/javascript; charset=utf-8');
            headers.set('Cache-Control', SERVICE_WORKER_CACHE_CONTROL);
            headers.set('CDN-Cache-Control', 'no-store');
            headers.set('Service-Worker-Allowed', '/');
          } else if (
            isImmutableBundlePath(pathname) &&
            assetRes.status === 200 &&
            !headers.has('Cache-Control')
          ) {
            headers.set('Cache-Control', IMMUTABLE_ASSET_CACHE_CONTROL);
            headers.set('X-Content-Type-Options', 'nosniff');
          }
          for (const [k, v] of Object.entries(buildWebBotAuthHeaders(request, webBotAuthVerdict))) {
            headers.set(k, v);
          }
          const isWhatsNewReq =
            url.hostname.toLowerCase().startsWith('new.') ||
            pathname === '/new' ||
            pathname === '/new/' ||
            pathname === '/whats-new' ||
            pathname === '/whats-new/';
          if (isHtml && isWhatsNewReq) {
            let fullHtmlRes = assetRes;
            if (request.method === 'HEAD' || request.headers.has('Range') || assetRes.status === 206) {
              fullHtmlRes = await env.ASSETS.fetch(
                new Request(new URL('/', url.origin).toString(), {
                  method: 'GET',
                  headers: { Accept: 'text/html,application/xhtml+xml' }
                })
              );
            }
            const rawHtml = await fullHtmlRes.text();
            const milestonesCount = getAllProfileFeatureMilestones().length;
            const rewritten = injectOgMetaIntoSpaHtml(rawHtml, {
              ogTitle: "What's New on SPRAY.LAND ✨",
              ogDescription: `Explore all ${milestonesCount} interactive features, Land DAOs, voting, games, camera snapshots, and recent updates — explained simply with visual previews.`,
              ogImageUrl: `${String(cfg.publicUrl || 'https://spray.land').replace(/\/+$/, '')}/og-image.png`,
              ogImageAlt: "What's New on SPRAY.LAND — visual guide to latest 3D AR, governance, and interactive features",
              targetAppUrl: 'https://new.spray.land/',
              sharePageUrl: 'https://new.spray.land/'
            });
            headers.delete('Content-Encoding');
            headers.delete('Content-Length');
            headers.delete('Content-Range');
            headers.delete('ETag');
            headers.set('Content-Type', 'text/html; charset=utf-8');
            return new Response(request.method === 'HEAD' ? null : rewritten, {
              status: 200,
              headers
            });
          }
          const isDaoGuideReq =
            pathname === '/dao' ||
            pathname === '/dao/' ||
            pathname === '/dao-guide' ||
            pathname === '/dao-guide/';
          if (isHtml && isDaoGuideReq) {
            let fullHtmlRes = assetRes;
            if (request.method === 'HEAD' || request.headers.has('Range') || assetRes.status === 206) {
              fullHtmlRes = await env.ASSETS.fetch(
                new Request(new URL('/', url.origin).toString(), {
                  method: 'GET',
                  headers: { Accept: 'text/html,application/xhtml+xml' }
                })
              );
            }
            const rawHtml = await fullHtmlRes.text();
            const basePublic = String(cfg.publicUrl || 'https://spray.land').replace(/\/+$/, '');
            const rewritten = injectOgMetaIntoSpaHtml(rawHtml, {
              ogTitle: 'Land DAOs on SPRAY.LAND 🏛️',
              ogDescription:
                'Turn your AR Land into a permanent, community-governed on-chain DAO with founding Custodians, quorum voting, shared treasury, and IRL presence rules.',
              ogImageUrl: `${basePublic}/og-image.png`,
              ogImageAlt: 'SPRAY.LAND Land DAO Guide — community governance, founding Custodians, and on-chain delegation',
              targetAppUrl: `${basePublic}/dao`,
              sharePageUrl: `${basePublic}/dao`
            });
            headers.delete('Content-Encoding');
            headers.delete('Content-Length');
            headers.delete('Content-Range');
            headers.delete('ETag');
            headers.set('Content-Type', 'text/html; charset=utf-8');
            return new Response(request.method === 'HEAD' ? null : rewritten, {
              status: 200,
              headers
            });
          }
          // Inject dynamic object/land OG meta tags directly into spray.land/?sculpture=... and
          // spray.land/?parcel=... responses so Signal, X, iMessage & crawlers always get rich
          // previews with alt tags and descriptions even for direct app URLs!
          if (isHtml && env?.DB) {
            const pathScMatch = pathname.match(/^\/sculpture\/([^/]+)$/i);
            const qSculpture = String(
              url.searchParams.get('sculpture') ||
                url.searchParams.get('s') ||
                (pathScMatch ? decodeURIComponent(pathScMatch[1]) : '')
            ).trim();
            const pathLandMatch = pathname.match(/^\/(?:land|p|l)\/([^/]+)$/i);
            const qParcel = String(
              url.searchParams.get('parcel') ||
                url.searchParams.get('land') ||
                url.searchParams.get('p') ||
                url.searchParams.get('l') ||
                (pathLandMatch ? decodeURIComponent(pathLandMatch[1]) : '')
            ).trim();
            const qRegion = !qSculpture && !qParcel ? parseRegionFromSearchParams(url.searchParams) : null;
            if (qSculpture || qParcel || qRegion) {
              const spaCacheKeyUrl = buildSpaOgCacheKey(
                url.origin,
                qSculpture ? 'sculpture' : qParcel ? 'parcel' : 'region',
                qSculpture || qParcel || buildRegionQueryString(qRegion),
                assetRes.headers.get('ETag') || ''
              );
              headers.delete('Content-Encoding');
              headers.delete('Content-Length');
              headers.delete('Content-Range');
              headers.delete('ETag');
              headers.set('Content-Type', 'text/html; charset=utf-8');
              const extraHeaders = {};
              headers.forEach((v, k) => {
                extraHeaders[k] = v;
              });
              const cachedSpa = await matchOgEdgeCache(spaCacheKeyUrl);
              if (cachedSpa) {
                return buildRangeAwareWorkerResponse({
                  bytes: cachedSpa.bytes,
                  contentType: 'text/html; charset=utf-8',
                  extraHeaders: {
                    ...extraHeaders,
                    'X-OG-Cache': 'HIT'
                  }
                });
              }
              let dynamicOgMeta = null;
              if (qSculpture) {
                const { sculptureObj, parcelObj } = await loadFastSculptureForOg(qSculpture);
                dynamicOgMeta = buildSculptureOgMetadata({
                  sculptureId: qSculpture,
                  sculpture: sculptureObj,
                  parcel: parcelObj,
                  apiOrigin: discoveryApiOrigin,
                  publicUrl: url.origin
                });
              } else if (qParcel) {
                let detail = null;
                try {
                  detail = await getPublicParcelDetail(d1Adapter, { parcelOrSlug: qParcel });
                } catch {
                  detail = { parcel: { parcelId: qParcel }, sculptures: [] };
                }
                dynamicOgMeta = buildLandOgMetadata({
                  parcelId: qParcel,
                  parcel: detail?.parcel || { parcelId: qParcel },
                  sculptures: detail?.sculptures || [],
                  apiOrigin: discoveryApiOrigin,
                  publicUrl: url.origin
                });
              } else if (qRegion) {
                const loaded = await loadRegionLandsAndSculpturesFromDb(d1Adapter, qRegion, {
                  includeGeometry: false,
                  maxLands: 12,
                  maxObjectsPerLand: 4
                });
                dynamicOgMeta = buildRegionOgMetadata({
                  region: qRegion,
                  matched: loaded.matched,
                  apiOrigin: discoveryApiOrigin,
                  publicUrl: url.origin
                });
              }
              if (dynamicOgMeta) {
                let fullHtmlRes = assetRes;
                if (
                  request.method === 'HEAD' ||
                  request.headers.has('Range') ||
                  assetRes.status === 206
                ) {
                  fullHtmlRes = await env.ASSETS.fetch(
                    new Request(new URL('/', url.origin).toString(), {
                      method: 'GET',
                      headers: { Accept: 'text/html,application/xhtml+xml' }
                    })
                  );
                }
                const rawHtml = await fullHtmlRes.text();
                const rewritten = injectOgMetaIntoSpaHtml(rawHtml, dynamicOgMeta);
                const rewrittenBytes = ogUtf8Encoder.encode(rewritten);
                storeOgEdgeCache(spaCacheKeyUrl, {
                  bytes: rewrittenBytes,
                  contentType: 'text/html; charset=utf-8',
                  cacheControl: 'public, max-age=0, s-maxage=60'
                });
                return buildRangeAwareWorkerResponse({
                  bytes: rewrittenBytes,
                  contentType: 'text/html; charset=utf-8',
                  extraHeaders: {
                    ...extraHeaders,
                    'X-OG-Cache': 'MISS'
                  }
                });
              }
            }
          }
          return new Response(request.method === 'HEAD' ? null : assetRes.body, {
            status: assetRes.status,
            statusText: assetRes.statusText,
            headers
          });
        } catch (err) {
          logStructured('error', 'frontend_assets_failed', { error: err?.message || String(err) });
        }
      }

      // Optional reverse-proxy fallback (e.g., spray.land/* -> GitHub Pages) when no assets are bound.
      if (env?.FRONTEND_ORIGIN) {
        try {
          const upstreamBase = String(env.FRONTEND_ORIGIN).replace(/\/+$/, '');
          const upstreamUrl = `${upstreamBase}${pathname}${url.search}`;
          const upstreamRes = await fetch(upstreamUrl, {
            method: request.method,
            headers: {
              Accept: request.headers.get('Accept') || '*/*',
              'User-Agent': request.headers.get('User-Agent') || 'sprayland-edge'
            },
            redirect: 'follow'
          });
          const proxiedHeaders = new Headers(upstreamRes.headers);
          const isHtml = (proxiedHeaders.get('Content-Type') || '').toLowerCase().includes('text/html');
          if (isHtml || pathname === '/') {
            applyFrontendDiscoveryHeaders(proxiedHeaders, {
              publicOrigin: url.origin,
              apiOrigin: discoveryApiOrigin,
              contentSignal
            });
          }
          return new Response(request.method === 'HEAD' ? null : upstreamRes.body, {
            status: upstreamRes.status,
            headers: proxiedHeaders
          });
        } catch {
          // fall through to 404 JSON if upstream fetch fails
        }
      }
    }

    return jsonResponse(
      { error: 'Not found' },
      404,
      request,
      isStaticAssetPath(pathname) ? NO_STORE_MISS_HEADERS : {}
    );
    } catch (err) {
      if (err?.statusCode === 503 || isTransientD1OverloadError(err)) {
        const busyErr = err?.statusCode === 503 ? err : createFriendlyD1BusyError(err);
        return jsonResponse(
          {
            error: busyErr.message || 'Briefly busy — syncing updates automatically.',
            ...(busyErr?.extra || { code: 'DB_BUSY', retryable: true })
          },
          503,
          request,
          { 'Retry-After': '2' }
        );
      }
      throw err;
    }
}

export default {
  async fetch(request, env, ctx) {
    const res = await handleWorkerFetch(request, env, ctx);
    try {
      if (res && res.status >= 200 && res.status < 300) {
        const reqPath = new URL(request.url).pathname;
        if (shouldInvalidateLandsCacheForMutation(request.method, reqPath)) {
          invalidateLandsListCache(env, ctx);
        }
      }
    } catch {
      // never fail a successful response due to cache invalidation
    }
    return res;
  },

  async scheduled(_event, env, ctx) {
    if (!env?.DB) return;
    const d1Adapter = createResilientD1Adapter(env.DB, {
      env,
      publicOrigin: String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, ''),
      waitUntil: (p) => ctx?.waitUntil?.(p)
    });
    const stagedBlobStore = createWorkerStagedBlobStore(env);
    const reapRes = await reapAndArchiveExpiredLands(d1Adapter).catch(() => null);
    if (reapRes?.archivedCount > 0) {
      invalidateLandsListCache(env, ctx);
    }
    await rollupAndPruneTelemetry(d1Adapter, { retentionDays: 14 }).catch(() => {});
    const basinEndpoint = String(env.BASIN_PIPELINE_ENDPOINT || '').trim();
    if (basinEndpoint) {
      await flushUserActionEventsToBasin(d1Adapter, {
        basinEndpoint,
        basinToken: String(env.BASIN_PIPELINE_TOKEN || '').trim(),
        batchSize: 500
      }).catch(() => {});
    }
    await pruneOldUserActionEvents(d1Adapter, {
      retentionDays: 30,
      basinConfigured: Boolean(basinEndpoint)
    }).catch(() => {});
    await pruneExpiredAbuseRecords(d1Adapter).catch(() => {});
    await pruneExpiredPublishIdempotencyKeys(d1Adapter).catch(() => {});
    await compactSignatureRequestsMaintenance(d1Adapter, { stagedBlobStore }).catch(() => {});
    await recordScheduledStatusProbe(d1Adapter, {
      publicOrigin: String(env.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, ''),
      chainRpcUrl: String(env.ROBINHOOD_TESTNET_RPC || ''),
      probeExternalModels: true
    }).catch(() => {});
    await pruneExpiredStagedBlobs(env, { maxDeletes: 100 }).catch(() => {});
    const workerOrigin = String(
      env.WORKER_ORIGIN || 'https://graffiland-api.maxinfeld-artshow.workers.dev'
    ).replace(/\/+$/, '');
    await offloadLegacyD1MediaBatch(d1Adapter, env, { origin: workerOrigin, maxRows: 12 }).catch(
      () => {}
    );
  }
};
