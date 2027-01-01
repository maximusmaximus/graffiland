import { ethers } from 'ethers';
import { normalizeAltitudeToMsl } from '../altitudeDatum.mjs';
import {
  DEFAULT_LAND_CHAT_ACCESS_MODE,
  haversineMeters,
  normalizeLandChatAccessMode,
  normalizeLandChatAllowAgents,
  normalizeLandChatName,
  validateLandChatName
} from '../chatPolicy.mjs';
import { sanitizeAndValidateText } from '../textGuard.mjs';
import {
  computeLandOgContentSig,
  decodeOgImageDataUrl,
  DEFAULT_LAND_OG_IMAGE_MODE,
  normalizeLandOgImageMode,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  parseOgImageDimensions
} from '../landOgImage.mjs';
import {
  HUMAN_MAX_DRAW_SPAN_FEET,
  HUMAN_MAX_DRAW_SPAN_METERS,
  POLICY,
  TRANSACTION_FEES
} from '../constants.mjs';
import {
  buildDefaultVolumeFromBounds,
  buildMultiObjectFittedLandVolume,
  buildObjectFittedLandVolume,
  buildParcelShareUrl,
  computeOrientedFootprintLngLat,
  ensureLandVolumeFitsSculptures,
  resolveLandDisplayName,
  resolveMobilePublishParcel,
  slugifyLandTitle,
  validateLandTitle
} from '../landVolume.mjs';
import {
  resolveActorAttribution,
  resolveAuthorHandleForStorage,
  resolvePublicUserHandle,
  resolveSafeUserAvatar,
  sanitizeAgentDisplayName
} from '../userDisplay.mjs';
import {
  getUserMintCapacityStatus,
  notifyAfterSculpturePublished,
  notifyLandArtworkUpdated,
  notifyLandContributorAdded,
  notifyLandMinted
} from '../notificationService.mjs';
import { reapAndArchiveExpiredLandsIfDue } from '../landArchiveService.mjs';
import { getLandViewCountsMap } from '../landViewService.mjs';
import {
  evaluateLandDeedEligibility,
  serializeLandDeedRow,
  serializeLandListingRow
} from '../landDeedService.mjs';
import { isAgentOriginatedLand } from '../marketplaceService.mjs';
import { consumeDraftOnPublish } from '../draftService.mjs';
import { sanitizeVoxels, validatePublishPayload } from '../../server/services/moderation.mjs';
import { decodeGeohashBounds, encodeGeohash } from '../../server/services/pol.mjs';
import { computeVerticalBounds, serializeSculptureRow } from '../sculpture.mjs';
import {
  b64ToModelBytes,
  extractCustomModelInput,
  INLINE_MODEL_DB_MAX_BYTES,
  modelBytesToB64,
  validate3dModelUrl,
  validateAnchorOffset
} from '../model3d.mjs';
import { incrementCatalogModelUsage } from '../catalogSearchService.mjs';
import {
  buildPlacementItemFromSculpture,
  checkStrictNonAffectingPlacement,
  computeMaxFeasibleScale,
  computeRotatedBoxDimensions,
  evaluateModelFitInParcel,
  extractSculptureBaseDimensions,
  extractSculptureScale,
  findAutoFitPlacementInParcel,
  latLngToParcelLocalMeters,
  normalizeBaseDimensions,
  parcelLocalOffsetToWorldLatLng,
  resolveParcelVolumeForPlacement,
  resolveSculpturePlacement,
  scaleVoxelsUniformly,
  tiltToDegrees
} from '../sculpturePlacement.mjs';
import {
  formatLandSecurityPolicy,
  seedLandSecurityPolicy
} from '../landmarkService.mjs';
import {
  getActiveLandDaoRecord,
  normalizePublicEditMode
} from '../frameworkPermissions.mjs';
import {
  McpServiceError,
  checkParcelOwnership,
  checkSculptureEditPermission,
  checkSculptureOrLandOwnership,
  fetchSculptureWithModelRow,
  getLatestParcelDisplayName,
  normalizeParcelId,
  resolvePreferredOwnerWallet,
  resolveUserWalletAddresses,
  upsertAnchorAndRevision,
  validateEditableTitleAndDescription
} from './helpers.mjs';

function finiteAltitudeOrNull(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function resolveVolumeAnchorAltitude(vr, scRows = []) {
  const storedMsl = finiteAltitudeOrNull(vr?.anchor_altitude_msl_m);
  if (storedMsl !== null) {
    return {
      anchorAltitudeMslM: storedMsl,
      altitudeAccuracyM: finiteAltitudeOrNull(vr?.altitude_accuracy_m),
      altitudeSource: String(vr?.altitude_source || '')
    };
  }
  const rows = Array.isArray(scRows) ? scRows : [];
  let terrainFallback = null;
  // Prefer earliest verified in-person human sculpture before remote/agent entries
  const ordered = [...rows].sort((a, b) => {
    const aAgent = String(a?.creator_sub || '').startsWith('agent:') ? 1 : 0;
    const bAgent = String(b?.creator_sub || '').startsWith('agent:') ? 1 : 0;
    if (aAgent !== bAgent) return aAgent - bAgent;
    return String(a?.created_at || '').localeCompare(String(b?.created_at || ''));
  });
  for (const row of ordered) {
    let elev = null;
    if (row?.pol_elevation_json) {
      try {
        elev =
          typeof row.pol_elevation_json === 'string'
            ? JSON.parse(row.pol_elevation_json)
            : row.pol_elevation_json;
      } catch {
        elev = null;
      }
    } else if (row?.pol_json) {
      try {
        const pol = typeof row.pol_json === 'string' ? JSON.parse(row.pol_json) : row.pol_json;
        elev = pol?.elevation || null;
      } catch {
        elev = null;
      }
    }
    if (!elev) continue;
    const msl = finiteAltitudeOrNull(elev.anchorAltitudeMslMeters);
    const mslSrc = String(elev.altitudeMslSource || '').trim();
    if (msl !== null && mslSrc && mslSrc !== 'unavailable' && mslSrc !== 'terrain-dem') {
      return {
        anchorAltitudeMslM: msl,
        altitudeAccuracyM: finiteAltitudeOrNull(elev.altitudeAccuracyMeters),
        altitudeSource: mslSrc
      };
    }
    const devAlt = finiteAltitudeOrNull(elev.deviceAltitudeMeters);
    const datum = String(elev.altitudeDatum || '').trim();
    if (devAlt !== null && datum && datum !== 'unknown') {
      const norm = normalizeAltitudeToMsl({
        altitude: devAlt,
        lat: row.lat,
        lng: row.lng,
        datum
      });
      if (norm.normalized && norm.altitudeMslM !== null) {
        return {
          anchorAltitudeMslM: norm.altitudeMslM,
          altitudeAccuracyM: finiteAltitudeOrNull(elev.altitudeAccuracyMeters),
          altitudeSource: norm.source
        };
      }
    }
    if (!terrainFallback) {
      const dem = finiteAltitudeOrNull(elev.terrainElevationMeters);
      if (dem !== null) {
        terrainFallback = {
          anchorAltitudeMslM: dem,
          altitudeAccuracyM: null,
          altitudeSource: 'terrain-dem'
        };
      }
    }
  }
  return (
    terrainFallback || {
      anchorAltitudeMslM: null,
      altitudeAccuracyM: null,
      altitudeSource: ''
    }
  );
}

function indexUsersAndPairings(rawUserRows = [], mcpPairingRows = []) {
  const sortedPairings = [...(mcpPairingRows || [])].sort((a, b) => {
    const aConn = a.status === 'connected' ? 0 : 1;
    const bConn = b.status === 'connected' ? 0 : 1;
    if (aConn !== bConn) return aConn - bConn;
    return String(b.last_active_at || '').localeCompare(String(a.last_active_at || ''));
  });
  const pairingOwnerByWallet = new Map();
  const pairingNameByWallet = new Map();
  for (const mp of sortedPairings) {
    const ownerSub = String(mp.owner_sub || '').trim();
    const agentName = String(mp.agent_name || '').trim();
    const aAddr = String(mp.agent_address || '').trim().toLowerCase();
    const oAddr = String(mp.owner_address || '').trim().toLowerCase();
    if (ownerSub && !ownerSub.startsWith('agent:')) {
      if (aAddr && !pairingOwnerByWallet.has(aAddr)) pairingOwnerByWallet.set(aAddr, ownerSub);
      if (oAddr && !pairingOwnerByWallet.has(oAddr)) pairingOwnerByWallet.set(oAddr, ownerSub);
    }
    if (agentName) {
      if (aAddr && !pairingNameByWallet.has(aAddr)) pairingNameByWallet.set(aAddr, agentName);
      if (oAddr && !pairingNameByWallet.has(oAddr)) pairingNameByWallet.set(oAddr, agentName);
    }
  }
  const humanByWalletMap = new Map();
  const userInfoMap = new Map();
  for (const u of rawUserRows || []) {
    const uid = String(u.id || '');
    const walletLower = uid.startsWith('agent:') ? uid.slice(6).toLowerCase() : '';
    const info = {
      id: uid,
      username: String(u.username || '').trim(),
      avatarImage: resolveSafeUserAvatar(u.avatar_image || ''),
      userNumber: Number(u.user_number || 0),
      email: String(u.email || ''),
      showAgentNames: Number(u.show_agent_names || 0) === 1,
      pairedOwnerSub: walletLower ? pairingOwnerByWallet.get(walletLower) || '' : '',
      pairedAgentName: walletLower ? pairingNameByWallet.get(walletLower) || '' : '',
      registeredAgentName: String(u.registered_agent_name || '').trim()
    };
    userInfoMap.set(u.id, info);
    if (!info.id.startsWith('agent:')) {
      const w1 = String(u.wallet_address || '').trim().toLowerCase();
      const w2 = String(u.custom_payout_address || '').trim().toLowerCase();
      if (w1 && !humanByWalletMap.has(w1)) humanByWalletMap.set(w1, info);
      if (w2 && !humanByWalletMap.has(w2)) humanByWalletMap.set(w2, info);
    }
  }
  const resolvePairedOwnerInfo = (sub) => {
    const s = String(sub || '').trim();
    if (!s.startsWith('agent:')) return null;
    const direct = userInfoMap.get(s);
    if (direct?.pairedOwnerSub) {
      return userInfoMap.get(direct.pairedOwnerSub) || null;
    }
    const walletLower = s.slice(6).toLowerCase();
    return walletLower ? humanByWalletMap.get(walletLower) || null : null;
  };
  return { userInfoMap, resolvePairedOwnerInfo };
}

function buildDeedAndListingMaps(landDeedJoinRows = []) {
  const deedMap = new Map();
  const activeLandListingMap = new Map();
  for (const row of landDeedJoinRows || []) {
    if (!row?.parcel_id) continue;
    if (!deedMap.has(row.parcel_id)) {
      deedMap.set(row.parcel_id, row);
    }
    if (row.listing_id && !activeLandListingMap.has(row.parcel_id)) {
      activeLandListingMap.set(row.parcel_id, {
        id: row.listing_id,
        parcel_id: row.parcel_id,
        token_id: row.token_id,
        seller_sub: row.listing_seller_sub,
        seller_name: row.listing_seller_name,
        seller_address: row.listing_seller_address,
        price_eth: row.listing_price_eth,
        price_wei: row.listing_price_wei,
        include_seller_artworks: row.listing_include_seller_artworks,
        bundled_sculpture_ids_json: row.listing_bundled_sculpture_ids_json,
        status: row.listing_status || 'active',
        created_at: row.listing_created_at,
        updated_at: row.listing_updated_at
      });
    }
  }
  return { deedMap, activeLandListingMap };
}

function assembleLandParcelRecord({
  parcelId,
  sc = null,
  lp = null,
  st = null,
  cur = null,
  vr = null,
  settings = null,
  parcelScRows = [],
  deedRow = null,
  activeLandListingRow = null,
  openQuestCount = 0,
  chatBoardCount = 0,
  chatMsgCount = 0,
  pinBatchCount = 0,
  contributorCsv = '',
  whitelistCsv = '',
  viewCounts = null,
  userInfoMap,
  resolvePairedOwnerInfo
}) {
  const geohash = sc?.geohash || lp?.geohash || parcelId.replace(/^GLAND-/, '').toLowerCase();
  const bounds = decodeGeohashBounds(geohash);
  const first = parcelScRows.length > 0 ? parcelScRows[0] : null;
  let parsedCorners = [];
  if (vr?.corners_json) {
    try {
      parsedCorners = JSON.parse(vr.corners_json);
    } catch {
      parsedCorners = [];
    }
  }
  let fittedFallbackVolume = null;
  if (sc && !vr && parcelScRows.length > 0) {
    fittedFallbackVolume = buildMultiObjectFittedLandVolume({
      parcelId,
      geohash,
      sculptures: parcelScRows,
      paddingFraction: 0.1
    });
  }

  const resolvedVolAlt = resolveVolumeAnchorAltitude(vr, parcelScRows);
  const rawVolume = vr
    ? {
        parcelId,
        geohash,
        centerLat: Number(vr.center_lat),
        centerLng: Number(vr.center_lng),
        widthMeters: Number(vr.width_meters),
        depthMeters: Number(vr.depth_meters),
        heightMeters: Number(vr.height_meters),
        zScale: Number(vr.z_scale),
        rotationDeg: Number(vr.rotation_deg),
        baseAltitudeM: Number(vr.base_altitude_m || 0),
        ...resolvedVolAlt,
        footprintAreaSqM: Number(vr.footprint_area_sqm),
        volumeCubicM: Number(vr.volume_cubic_m),
        corners:
          parsedCorners.length >= 4
            ? parsedCorners
            : computeOrientedFootprintLngLat({
                lat: Number(vr.center_lat),
                lng: Number(vr.center_lng),
                widthMeters: Number(vr.width_meters),
                depthMeters: Number(vr.depth_meters),
                rotationDeg: Number(vr.rotation_deg)
              }).corners,
        ring:
          parsedCorners.length >= 4
            ? [...parsedCorners.slice(0, 4), parsedCorners[0]]
            : computeOrientedFootprintLngLat({
                lat: Number(vr.center_lat),
                lng: Number(vr.center_lng),
                widthMeters: Number(vr.width_meters),
                depthMeters: Number(vr.depth_meters),
                rotationDeg: Number(vr.rotation_deg)
              }).ring
      }
    : {
        ...(fittedFallbackVolume || buildDefaultVolumeFromBounds(bounds, parcelId, geohash)),
        ...resolvedVolAlt
      };

  const volume =
    parcelScRows.length > 0
      ? ensureLandVolumeFitsSculptures(rawVolume, parcelScRows, { paddingFraction: 0.1 })
      : rawVolume;

  const stewardStatus = st?.status || 'awakened';
  const humanArtCount = parcelScRows.filter(
    (r) => !String(r.creator_sub || '').startsWith('agent:')
  ).length;
  const deedEligibility = evaluateLandDeedEligibility({
    stewardRow: st || null,
    parcelRow: lp || null,
    humanSculptureCount: humanArtCount
  });
  const ownerSub =
    deedRow?.owner_sub || st?.steward_sub || first?.creator_sub || lp?.first_claimant_sub || '';
  const stewardType =
    st?.steward_type || (String(ownerSub).startsWith('agent:') ? 'agent' : 'human');
  const ownerInfo = userInfoMap.get(ownerSub) || null;
  const pairedOwnerInfo = resolvePairedOwnerInfo(ownerSub);
  const firstSub = first?.creator_sub || lp?.first_claimant_sub || ownerSub;
  const firstInfo = userInfoMap.get(firstSub) || ownerInfo;
  const firstPairedInfo = resolvePairedOwnerInfo(firstSub);
  const stewardEmails = [ownerInfo?.email || '', pairedOwnerInfo?.email || ''].filter(Boolean);
  const stewardAgentCandidate =
    sanitizeAgentDisplayName(ownerInfo?.pairedAgentName || '', stewardEmails) ||
    sanitizeAgentDisplayName(ownerInfo?.registeredAgentName || '', stewardEmails) ||
    (stewardType === 'agent' || String(ownerSub).startsWith('agent:')
      ? sanitizeAgentDisplayName(st?.steward_name || '', stewardEmails)
      : '');
  const stewardAttr = resolveActorAttribution(
    {
      id: ownerSub,
      username: ownerInfo?.username || '',
      avatarImage: ownerInfo?.avatarImage || '',
      userNumber: ownerInfo?.userNumber || 0,
      email: ownerInfo?.email || '',
      stewardName: st?.steward_name || first?.creator_name || '',
      stewardType,
      isAiPlaced: stewardType === 'agent' || String(ownerSub).startsWith('agent:'),
      pairedOwnerSub: pairedOwnerInfo?.id || '',
      pairedOwnerUsername: pairedOwnerInfo?.username || '',
      pairedOwnerAvatar: pairedOwnerInfo?.avatarImage || '',
      pairedOwnerUserNumber: pairedOwnerInfo?.userNumber || 0,
      pairedOwnerEmail: pairedOwnerInfo?.email || '',
      agentName: stewardAgentCandidate,
      showAgentNames: pairedOwnerInfo
        ? Boolean(pairedOwnerInfo.showAgentNames)
        : Boolean(ownerInfo?.showAgentNames)
    },
    { fallback: stewardType === 'agent' ? 'AI Steward' : 'Land Holder', includeAt: true }
  );
  const safeStewardName = stewardAttr.displayHandle;
  const firstIsAgent = String(firstSub || '').startsWith('agent:');
  const firstEmails = [firstInfo?.email || '', firstPairedInfo?.email || ''].filter(Boolean);
  const firstAttr = resolveActorAttribution(
    {
      id: firstSub,
      username: firstInfo?.username || '',
      avatarImage: firstInfo?.avatarImage || '',
      userNumber: firstInfo?.userNumber || 0,
      email: firstInfo?.email || '',
      creatorName: first?.creator_name || st?.steward_name || '',
      isAiPlaced: firstIsAgent,
      pairedOwnerSub: firstPairedInfo?.id || '',
      pairedOwnerUsername: firstPairedInfo?.username || '',
      pairedOwnerAvatar: firstPairedInfo?.avatarImage || '',
      pairedOwnerUserNumber: firstPairedInfo?.userNumber || 0,
      pairedOwnerEmail: firstPairedInfo?.email || '',
      agentName: firstIsAgent
        ? sanitizeAgentDisplayName(
            firstInfo?.pairedAgentName || firstInfo?.registeredAgentName || first?.creator_name || '',
            firstEmails
          )
        : '',
      showAgentNames: firstPairedInfo
        ? Boolean(firstPairedInfo.showAgentNames)
        : Boolean(firstInfo?.showAgentNames)
    },
    { fallback: 'Land Holder', includeAt: true }
  );
  const safeFirstClaimantName = firstAttr.displayHandle;

  const origStewardLower = String(
    deedRow?.original_steward_address || st?.steward_address || ''
  ).toLowerCase();
  const firstHumanAddrLower = String(st?.first_human_address || '').toLowerCase();
  const isAgentOriginated = Boolean(
    st?.steward_type === 'agent' ||
      String(st?.steward_sub || '').startsWith('agent:') ||
      Boolean(deedRow?.original_steward_agent_id)
  );
  const hasDistinctFirstSpark = Boolean(
    isAgentOriginated &&
      st?.first_human_sub &&
      !String(st.first_human_sub).startsWith('agent:') &&
      firstHumanAddrLower &&
      origStewardLower &&
      origStewardLower !== firstHumanAddrLower &&
      String(deedRow?.owner_address || st?.steward_address || '').toLowerCase() !==
        firstHumanAddrLower
  );

  const contributorSubsList = [
    ...new Set(
      String(contributorCsv || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  ];

  return {
    parcelId,
    geohash,
    bounds,
    volume,
    centerLat: volume?.centerLat ?? bounds.center[0],
    centerLng: volume?.centerLng ?? bounds.center[1],
    sculptureCount: Number(sc?.visible_count ?? lp?.sculpture_count ?? 0),
    firstClaimantAddress: first?.recipient_address || lp?.first_claimant_address || '',
    firstClaimantName: safeFirstClaimantName,
    firstClaimantUsername: firstAttr.primaryUsername,
    firstClaimantAvatar: firstAttr.avatar,
    ownerSub,
    stewardSub: ownerSub,
    stewardName: safeStewardName,
    stewardUsername: stewardAttr.primaryUsername,
    stewardAvatar: stewardAttr.avatar,
    isAiPlaced: stewardAttr.isAiPlaced,
    collaboratorSub: stewardAttr.primarySub,
    collaboratorUsername: stewardAttr.primaryUsername,
    collaboratorHandle: stewardAttr.primaryHandle,
    collaboratorNote: stewardAttr.collaboratorNote,
    showAgentName: stewardAttr.showAgentName,
    agentName: stewardAttr.agentName,
    stewardType,
    stewardStatus,
    firstSparkBoost: stewardStatus === 'dormant',
    leaseExpiresAt: st?.lease_expires_at || '',
    inactivityExpiresAt: st?.inactivity_expires_at || '',
    lastHumanInteractionAt: st?.last_human_interaction_at || '',
    lastHumanInteractionType: st?.last_human_interaction_type || '',
    hadHumanInteraction: Number(st?.had_human_interaction || 0) === 1,
    awakenedAt: st?.awakened_at || '',
    firstHumanSub: st?.first_human_sub || '',
    firstHumanAddress: st?.first_human_address || '',
    hasDistinctFirstSpark,
    firstSparkRoyaltyBps: hasDistinctFirstSpark ? TRANSACTION_FEES.firstSparkAwakenerBps : 0,
    stewardRoyaltyBps: hasDistinctFirstSpark
      ? TRANSACTION_FEES.awakenedAgentStewardBps
      : TRANSACTION_FEES.agentStewardBps,
    humanContributorCount: Number(st?.human_contributor_count || 0),
    openQuestCount: Number(openQuestCount || 0),
    totalVolumeEth: Number(st?.total_tx_volume_eth || 0),
    agentRoyaltiesEth: Number(st?.agent_royalties_eth || 0),
    humanRoyaltiesEth: Number(st?.human_royalties_eth || 0),
    customName: cur?.custom_name || '',
    displayName: resolveLandDisplayName({
      customName: cur?.custom_name || '',
      firstSculptureTitle: first?.title || '',
      placeName: first?.place_name || ''
    }),
    description: cur?.curation_note || '',
    curationNote: cur?.curation_note || '',
    slug: slugifyLandTitle(cur?.custom_name || '') || parcelId.toLowerCase(),
    previousSlugs: (() => {
      try {
        const arr = JSON.parse(cur?.previous_slugs_json || '[]');
        return Array.isArray(arr)
          ? arr.map((s) => slugifyLandTitle(String(s || ''))).filter(Boolean)
          : [];
      } catch {
        return [];
      }
    })(),
    featuredSculptureId: cur?.featured_sculpture_id || '',
    lastSignedTxHash: cur?.last_signed_tx_hash || '',
    frozen: Boolean(settings?.freeze_placements),
    requireApproval: Boolean(settings?.require_approval),
    chatAccessMode: normalizeLandChatAccessMode(
      settings?.chat_access_mode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
    ),
    chatAllowAgents: normalizeLandChatAllowAgents(settings?.chat_allow_agents),
    chatName: normalizeLandChatName(settings?.chat_name),
    ogImageMode: normalizeLandOgImageMode(
      settings?.og_image_mode ?? DEFAULT_LAND_OG_IMAGE_MODE
    ),
    ogCustomImageUrl: String(settings?.og_custom_image_url || ''),
    ogPreviewImageUrl: String(settings?.og_preview_image_url || ''),
    ogPreviewSig: String(settings?.og_preview_sig || ''),
    ogPreviewUpdatedAt: String(settings?.og_preview_updated_at || ''),
    ogContentSig: computeLandOgContentSig({
      parcel: {
        parcelId,
        customName: cur?.custom_name || '',
        displayName: resolveLandDisplayName({
          customName: cur?.custom_name || '',
          firstSculptureTitle: first?.title || '',
          placeName: first?.place_name || ''
        }),
        volume,
        frozen: Boolean(settings?.freeze_placements),
        ogImageMode: normalizeLandOgImageMode(
          settings?.og_image_mode ?? DEFAULT_LAND_OG_IMAGE_MODE
        ),
        ogCustomImageUrl: String(settings?.og_custom_image_url || '')
      },
      sculptures: parcelScRows.map((r) => {
        let scale = Number(r.custom_model_scale ?? 1);
        if (r.mesh_stats_json) {
          try {
            const ms = JSON.parse(r.mesh_stats_json);
            if (ms && Number.isFinite(Number(ms.transformScale)) && Number(ms.transformScale) > 0) {
              scale = Number(ms.transformScale);
            }
          } catch {
            // ignore malformed stats
          }
        }
        return {
          id: r.id || '',
          currentRev: Number(r.current_rev || 1),
          modelType: r.custom_model_format ? 'custom-3d' : 'voxel',
          anchorOffset: {
            dx: Number(r.anchor_dx || 0),
            dy: Number(r.anchor_dy || 0),
            dz: Number(r.anchor_dz || 0),
            yaw: Number(r.anchor_yaw || 0),
            scale
          },
          createdAt: r.created_at || ''
        };
      })
    }),
    settings: {
      allowAgentErase: settings ? Boolean(settings.allow_agent_erase) : true,
      allowContributorEdits: settings ? Boolean(settings.allow_contributor_edits) : true,
      requireApproval: Boolean(settings?.require_approval),
      frozen: Boolean(settings?.freeze_placements),
      chatAccessMode: normalizeLandChatAccessMode(
        settings?.chat_access_mode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
      ),
      chatAllowAgents: normalizeLandChatAllowAgents(settings?.chat_allow_agents),
      chatName: normalizeLandChatName(settings?.chat_name),
      ogImageMode: normalizeLandOgImageMode(
        settings?.og_image_mode ?? DEFAULT_LAND_OG_IMAGE_MODE
      ),
      ogCustomImageUrl: String(settings?.og_custom_image_url || ''),
      ogPreviewImageUrl: String(settings?.og_preview_image_url || ''),
      ogPreviewSig: String(settings?.og_preview_sig || ''),
      ogPreviewUpdatedAt: String(settings?.og_preview_updated_at || '')
    },
    contributorSubs: contributorSubsList,
    contributors: contributorSubsList.map((sub) => {
      const info = userInfoMap.get(sub);
      const username = String(info?.username || '').trim();
      return {
        id: sub,
        contributorSub: sub,
        username,
        avatarImage: resolveSafeUserAvatar(info?.avatarImage || ''),
        name: resolvePublicUserHandle(
          { id: sub, username, userNumber: info?.userNumber || 0 },
          { fallback: 'Artist', includeAt: true }
        ),
        isAgent: String(sub).startsWith('agent:')
      };
    }),
    chatWhitelistSubs: [
      ...new Set(
        String(whitelistCsv || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      )
    ],
    pageViews: viewCounts?.pageViews || 0,
    inPersonViews: viewCounts?.inPersonViews || 0,
    chatInitialized: Boolean(chatBoardCount),
    chatMessageCount: Math.max(0, Number(chatMsgCount || 0)),
    chatPinCount: Math.max(0, Number(pinBatchCount || 0)),
    landDeed: serializeLandDeedRow(deedRow),
    landDeedEligible: Boolean(deedRow || deedEligibility.eligible),
    landDeedStatus: deedRow ? 'minted' : deedEligibility.status,
    activeLandListing: serializeLandListingRow(activeLandListingRow),
    createdAt: sc?.first_at || st?.created_at || lp?.updated_at || '',
    latestAt: sc?.latest_at || lp?.updated_at || st?.updated_at || ''
  };
}

export async function listLandsWithCurations(
  db,
  { skipReap = false, reapThrottleMs = 60_000 } = {}
) {
  if (!skipReap) {
    await reapAndArchiveExpiredLandsIfDue(db, { minIntervalMs: reapThrottleMs }).catch(() => {});
  }

  // Execute flat, single-pass aggregate queries in a single D1 batch RPC when supported
  // (falling back to concurrent per-query reads with schema guards on legacy/test DBs).
  // Eliminates correlated per-parcel LEFT JOIN ... OR subqueries and bulk voxels_json/pol_json
  // reads so /api/lands stays sub-second and avoids D1 7429 overload bursts.
  const coreBatchQueries = [
    'SELECT * FROM land_parcels ORDER BY updated_at DESC',
    // Split into <=4-term UNION ALL batches to stay strictly within Cloudflare D1's SQLITE_MAX_COMPOUND_SELECT=5 cap
    `SELECT 'board' AS kind, COALESCE(bs.parcel_id, b.sculpture_id) AS parcel_id, CAST(COUNT(*) AS TEXT) AS val
     FROM sculpture_chat_boards b
     LEFT JOIN sculptures bs ON bs.id = b.sculpture_id
     GROUP BY COALESCE(bs.parcel_id, b.sculpture_id)
     UNION ALL
     SELECT 'msg' AS kind, COALESCE(ms.parcel_id, m.sculpture_id) AS parcel_id, CAST(COUNT(*) AS TEXT) AS val
     FROM sculpture_chat_messages m
     LEFT JOIN sculptures ms ON ms.id = m.sculpture_id
     GROUP BY COALESCE(ms.parcel_id, m.sculpture_id)
     UNION ALL
     SELECT 'pin' AS kind, COALESCE(ps.parcel_id, pb.sculpture_id) AS parcel_id, CAST(COALESCE(SUM(pb.pin_count), 0) AS TEXT) AS val
     FROM sculpture_pin_batches pb
     LEFT JOIN sculptures ps ON ps.id = pb.sculpture_id
     WHERE ps.id IS NULL OR ps.hidden = 0
     GROUP BY COALESCE(ps.parcel_id, pb.sculpture_id)
     UNION ALL
     SELECT 'quest' AS kind, parcel_id, CAST(COUNT(*) AS TEXT) AS val
     FROM land_quests
     WHERE status = 'open'
     GROUP BY parcel_id`,
    `SELECT 'contrib' AS kind, parcel_id, GROUP_CONCAT(contributor_sub) AS val
     FROM land_contributors
     GROUP BY parcel_id
     UNION ALL
     SELECT 'whitelist' AS kind, parcel_id, GROUP_CONCAT(user_sub) AS val
     FROM land_chat_whitelist
     GROUP BY parcel_id
     UNION ALL
     SELECT 'views' AS kind, parcel_id, CAST(COALESCE(page_views, 0) AS TEXT) || ':' || CAST(COALESCE(in_person_views, 0) AS TEXT) AS val
     FROM land_view_stats`,
    'SELECT * FROM land_steward_state',
    'SELECT * FROM parcel_curations',
    'SELECT * FROM land_volumes',
    'SELECT * FROM land_settings',
    `SELECT u.id, u.username, u.avatar_image, u.user_number, u.email,
            u.wallet_address, u.custom_payout_address,
            COALESCE(u.show_agent_names, 0) AS show_agent_names,
            COALESCE(aa.name, '') AS registered_agent_name
     FROM users u
     LEFT JOIN agent_accounts aa ON aa.agent_id = u.id`,
    `SELECT owner_sub, agent_address, owner_address, agent_name, status, last_active_at
     FROM mcp_pairings`,
    `SELECT d.*,
            aa.agent_id AS original_steward_agent_id,
            l.id AS listing_id,
            l.seller_sub AS listing_seller_sub,
            l.seller_name AS listing_seller_name,
            l.seller_address AS listing_seller_address,
            l.price_eth AS listing_price_eth,
            l.price_wei AS listing_price_wei,
            l.include_seller_artworks AS listing_include_seller_artworks,
            l.bundled_sculpture_ids_json AS listing_bundled_sculpture_ids_json,
            l.status AS listing_status,
            l.created_at AS listing_created_at,
            l.updated_at AS listing_updated_at
     FROM land_deed_nfts d
     LEFT JOIN agent_accounts aa
       ON aa.wallet_lower = LOWER(d.original_steward_address)
     LEFT JOIN land_marketplace_listings l
       ON l.parcel_id = d.parcel_id AND l.status = 'active'`,
    `SELECT s.id, s.parcel_id, s.geohash, s.lat, s.lng, s.altitude,
            CASE WHEN lv.anchor_altitude_msl_m IS NULL THEN json_extract(s.pol_json, '$.elevation') ELSE NULL END AS pol_elevation_json,
            CASE WHEN (a.mesh_stats_json IS NULL OR a.mesh_stats_json = '') AND m.model_format IS NULL THEN s.voxels_json ELSE NULL END AS voxels_json,
            s.recipient_address, s.creator_name, s.creator_sub, s.title, s.place_name, s.created_at,
            a.dx AS anchor_dx, a.dy AS anchor_dy, a.dz AS anchor_dz, a.yaw AS anchor_yaw,
            a.current_rev AS current_rev,
            a.mesh_stats_json AS mesh_stats_json,
            m.model_format AS custom_model_format,
            m.scale AS custom_model_scale
     FROM sculptures s
     LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
     LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
     LEFT JOIN land_volumes lv ON lv.parcel_id = s.parcel_id
     WHERE s.hidden = 0
     ORDER BY s.created_at ASC`
  ];

  let batched = null;
  if (typeof db.batchAll === 'function') {
    batched = await db.batchAll(coreBatchQueries).catch(() => null);
  }

  let lpRows;
  let parcelChatQuestUnionRows;
  let parcelAccessViewUnionRows;
  let stewardRows;
  let curations;
  let volumeRows;
  let settingRows;
  let rawUserRows;
  let mcpPairingRows;
  let landDeedJoinRows;
  let allVisibleScRows;

  if (Array.isArray(batched) && batched.length === coreBatchQueries.length) {
    [
      lpRows,
      parcelChatQuestUnionRows,
      parcelAccessViewUnionRows,
      stewardRows,
      curations,
      volumeRows,
      settingRows,
      rawUserRows,
      mcpPairingRows,
      landDeedJoinRows,
      allVisibleScRows
    ] = batched;
  } else {
    const isSchemaError = (err) => /no such (?:column|table)/i.test(String(err?.message || err || ''));
    [
      lpRows,
      parcelChatQuestUnionRows,
      parcelAccessViewUnionRows,
      stewardRows,
      curations,
      volumeRows,
      settingRows,
      rawUserRows,
      mcpPairingRows,
      landDeedJoinRows,
      allVisibleScRows
    ] = await Promise.all([
      db.all(coreBatchQueries[0]),
      db.all(coreBatchQueries[1]).catch(() => []),
      db.all(coreBatchQueries[2]).catch(() => []),
      db.all(coreBatchQueries[3]),
      db.all(coreBatchQueries[4]),
      db.all(coreBatchQueries[5]).catch(() => []),
      db.all(coreBatchQueries[6]).catch(() => []),
      db.all(coreBatchQueries[7]).catch((err) => {
        if (!isSchemaError(err)) return [];
        return db
          .all(
            `SELECT id, username, avatar_image, user_number, email, wallet_address, custom_payout_address
             FROM users`
          )
          .catch(() => []);
      }),
      db.all(coreBatchQueries[8]).catch(() => []),
      db.all(coreBatchQueries[9]).catch(() => []),
      db.all(coreBatchQueries[10]).catch((err) => {
        if (!isSchemaError(err)) throw err;
        return db.all(
          `SELECT s.id, s.parcel_id, s.geohash, s.lat, s.lng,
                  CASE WHEN (a.mesh_stats_json IS NULL OR a.mesh_stats_json = '') AND m.model_format IS NULL THEN s.voxels_json ELSE NULL END AS voxels_json,
                  s.recipient_address, s.creator_name, s.creator_sub, s.title, s.place_name, s.created_at,
                  a.dx AS anchor_dx, a.dy AS anchor_dy, a.dz AS anchor_dz, a.yaw AS anchor_yaw,
                  a.current_rev AS current_rev,
                  a.mesh_stats_json AS mesh_stats_json,
                  m.model_format AS custom_model_format,
                  m.scale AS custom_model_scale
           FROM sculptures s
           LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
           LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
           WHERE s.hidden = 0
           ORDER BY s.created_at ASC`
        );
      })
    ]);
  }
  const parcelMetaUnionRows = [
    ...(parcelChatQuestUnionRows || []),
    ...(parcelAccessViewUnionRows || [])
  ];

  const chatBoardMap = new Map();
  const chatMsgMap = new Map();
  const pinBatchMap = new Map();
  const contributorCsvMap = new Map();
  const whitelistCsvMap = new Map();
  const questCounts = [];
  const viewCountsMap = new Map();
  for (const row of parcelMetaUnionRows || []) {
    const pid = String(row?.parcel_id || '');
    if (!pid) continue;
    if (row.kind === 'board') chatBoardMap.set(pid, Number(row.val || 0));
    else if (row.kind === 'msg') chatMsgMap.set(pid, Number(row.val || 0));
    else if (row.kind === 'pin') pinBatchMap.set(pid, Number(row.val || 0));
    else if (row.kind === 'contrib') contributorCsvMap.set(pid, String(row.val || ''));
    else if (row.kind === 'whitelist') whitelistCsvMap.set(pid, String(row.val || ''));
    else if (row.kind === 'quest') questCounts.push({ parcel_id: pid, cnt: Number(row.val || 0) });
    else if (row.kind === 'views') {
      const [pvStr, ipvStr] = String(row.val || '0:0').split(':');
      viewCountsMap.set(pid.toUpperCase(), {
        pageViews: Math.max(0, Number(pvStr || 0)),
        inPersonViews: Math.max(0, Number(ipvStr || 0))
      });
    }
  }

  // Pre-index MCP pairings & users in O(P + U) instead of correlated subqueries per user
  const { userInfoMap, resolvePairedOwnerInfo } = indexUsersAndPairings(rawUserRows, mcpPairingRows);
  const scByParcelMap = new Map();
  const scMap = new Map();
  for (const row of allVisibleScRows || []) {
    const pid = row?.parcel_id;
    if (!pid) continue;
    let bucket = scByParcelMap.get(pid);
    if (!bucket) {
      bucket = [];
      scByParcelMap.set(pid, bucket);
    }
    bucket.push(row);
    const rowCreated = String(row.created_at || '');
    const agg = scMap.get(pid);
    if (!agg) {
      scMap.set(pid, {
        parcel_id: pid,
        geohash: row.geohash || '',
        visible_count: 1,
        first_at: rowCreated,
        latest_at: rowCreated
      });
    } else {
      agg.visible_count += 1;
      if (!agg.geohash && row.geohash) agg.geohash = row.geohash;
      if (rowCreated && (!agg.first_at || rowCreated < agg.first_at)) agg.first_at = rowCreated;
      if (rowCreated && (!agg.latest_at || rowCreated > agg.latest_at)) agg.latest_at = rowCreated;
    }
  }

  const lpMap = new Map((lpRows || []).map((r) => [r.parcel_id, r]));
  const stewardMap = new Map((stewardRows || []).map((r) => [r.parcel_id, r]));
  const questMap = new Map((questCounts || []).map((r) => [r.parcel_id, Number(r.cnt || 0)]));
  const curationMap = new Map((curations || []).map((c) => [c.parcel_id, c]));
  const volumeMap = new Map((volumeRows || []).map((v) => [v.parcel_id, v]));
  const settingsMap = new Map((settingRows || []).map((s) => [s.parcel_id, s]));
  const { deedMap, activeLandListingMap } = buildDeedAndListingMaps(landDeedJoinRows);

  const allParcelIds = new Set([...scMap.keys(), ...lpMap.keys()]);
  const parcels = [];

  for (const parcelId of allParcelIds) {
    const sc = scMap.get(parcelId) || null;
    parcels.push(
      assembleLandParcelRecord({
        parcelId,
        sc,
        lp: lpMap.get(parcelId) || null,
        st: stewardMap.get(parcelId) || null,
        cur: curationMap.get(parcelId) || null,
        vr: volumeMap.get(parcelId) || null,
        settings: settingsMap.get(parcelId) || null,
        parcelScRows: sc ? scByParcelMap.get(parcelId) || [] : [],
        deedRow: deedMap.get(parcelId) || null,
        activeLandListingRow: activeLandListingMap.get(parcelId) || null,
        openQuestCount: questMap.get(parcelId) || 0,
        chatBoardCount: chatBoardMap.get(parcelId) || 0,
        chatMsgCount: chatMsgMap.get(parcelId) || 0,
        pinBatchCount: pinBatchMap.get(parcelId) || 0,
        contributorCsv: contributorCsvMap.get(parcelId) || '',
        whitelistCsv: whitelistCsvMap.get(parcelId) || '',
        viewCounts: viewCountsMap.get(String(parcelId).toUpperCase()) || null,
        userInfoMap,
        resolvePairedOwnerInfo
      })
    );
  }

  parcels.sort((a, b) => (b.sculptureCount - a.sculptureCount) || (b.latestAt || '').localeCompare(a.latestAt || ''));
  return parcels;
}

async function loadParcelVolumeAndSiblings(db, { parcelId, geohash = '', bounds = null }) {
  const cleanId = normalizeParcelId(parcelId);
  const vr = await db
    .get('SELECT * FROM land_volumes WHERE parcel_id = ?', [cleanId])
    .catch(() => null);
  const fallbackGeo = geohash || cleanId.replace(/^GLAND-/, '').toLowerCase();
  const fallbackBounds = bounds || (fallbackGeo ? decodeGeohashBounds(fallbackGeo) : null);

  let parcelVolume = null;
  if (vr) {
    parcelVolume = resolveParcelVolumeForPlacement({
      volume: {
        parcelId: cleanId,
        geohash: fallbackGeo,
        centerLat: Number(vr.center_lat),
        centerLng: Number(vr.center_lng),
        widthMeters: Number(vr.width_meters),
        depthMeters: Number(vr.depth_meters),
        heightMeters: Number(vr.height_meters),
        rotationDeg: Number(vr.rotation_deg || 0),
        baseAltitudeM: Number(vr.base_altitude_m || 0)
      }
    });
  } else if (fallbackBounds) {
    parcelVolume = resolveParcelVolumeForPlacement({
      volume: buildDefaultVolumeFromBounds(fallbackBounds, cleanId, fallbackGeo)
    });
  } else {
    parcelVolume = resolveParcelVolumeForPlacement({});
  }

  const siblingRows = await db
    .all(
      `SELECT s.id, s.title, s.lat, s.lng, s.voxels_json, s.voxel_count,
        m.model_format AS custom_model_format, m.scale AS custom_model_scale,
        a.dx AS anchor_dx, a.dy AS anchor_dy, a.dz AS anchor_dz, a.yaw AS anchor_yaw,
        a.mesh_stats_json AS mesh_stats_json
       FROM sculptures s
       LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
       LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
       WHERE s.parcel_id = ? AND s.hidden = 0`,
      [cleanId]
    )
    .catch(() => []);

  const existingItems = (siblingRows || []).map((row) => {
    const parsedStats = (() => {
      try {
        const p = JSON.parse(row.mesh_stats_json || '{}');
        return p && typeof p === 'object' ? p : {};
      } catch {
        return {};
      }
    })();
    return buildPlacementItemFromSculpture(
      {
        id: row.id,
        title: row.title,
        lat: row.lat,
        lng: row.lng,
        modelType: row.custom_model_format ? 'custom-3d' : 'voxel',
        customModel: row.custom_model_format
          ? { format: row.custom_model_format, scale: Number(row.custom_model_scale || 1) }
          : null,
        voxels: JSON.parse(row.voxels_json || '[]'),
        voxelCount: Number(row.voxel_count || 0),
        meshStats: parsedStats,
        anchorOffset: {
          dx: Number(row.anchor_dx || 0),
          dy: Number(row.anchor_dy || 0),
          dz: Number(row.anchor_dz || 0),
          yaw: Number(row.anchor_yaw || 0),
          pitch: tiltToDegrees(parsedStats?.transformPitch || 0),
          roll: tiltToDegrees(parsedStats?.transformRoll || 0)
        }
      },
      parcelVolume
    );
  });

  return { parcelVolume, siblingRows: siblingRows || [], existingItems };
}

export async function inspectParcelFitForModel(
  db,
  { parcelId, bbox, modelScale = 1, anchorOffset = {} }
) {
  const cleanId = normalizeParcelId(parcelId);
  if (!cleanId) return null;
  const { parcelVolume, existingItems } = await loadParcelVolumeAndSiblings(db, {
    parcelId: cleanId
  });
  return evaluateModelFitInParcel({
    parcelVolume,
    bbox,
    modelScale,
    anchorOffset,
    existingItems
  });
}

/**
 * Strictly verifies that an in-person mobile publish (drawn voxel art OR 3D model)
 * stays inside the target existing Virtual Land's bounds and does NOT intersect or
 * affect any existing model/artwork on that land.
 *
 * When the placement does not fit:
 *  - Computes an auto-fit + open-spot plan via `findAutoFitPlacementInParcel` (leaving
 *    all existing sculptures completely untouched).
 *  - If `autoFit` is true and a valid spot exists, applies the non-affecting transform
 *    (and scales voxels or model scale if needed) and returns `{ ok: true, autoFitted: true, ... }`.
 *  - Otherwise returns `{ ok: false, status: 409, code, error, canAutoFit, autoFitPlacement, ... }`
 *    so the client can offer a one-tap "Auto-Fit & Move to Open Spot" action.
 */
export async function validateOrAutoFitMobilePublishOnLand(
  db,
  {
    parcelId,
    geohash = '',
    bounds = null,
    landName = '',
    title = '3D Artwork',
    lat,
    lng,
    voxels = [],
    customModel = null,
    anchorOffset = /** @type {any} */ ({}),
    autoFit = false
  }
) {
  const cleanId = normalizeParcelId(parcelId);
  const { parcelVolume, existingItems } = await loadParcelVolumeAndSiblings(db, {
    parcelId: cleanId,
    geohash,
    bounds
  });

  const cleanAnchor = {
    dx: Number.isFinite(Number(anchorOffset?.dx)) ? Number(anchorOffset.dx) : 0,
    dy: Number.isFinite(Number(anchorOffset?.dy)) ? Math.max(0, Number(anchorOffset.dy)) : 0,
    dz: Number.isFinite(Number(anchorOffset?.dz)) ? Number(anchorOffset.dz) : 0,
    yaw: Number.isFinite(Number(anchorOffset?.yaw)) ? Number(anchorOffset.yaw) : 0,
    pitch: tiltToDegrees(anchorOffset?.pitch || 0),
    roll: tiltToDegrees(anchorOffset?.roll || 0),
    ...(anchorOffset?.scale !== undefined ? { scale: Number(anchorOffset.scale) } : {})
  };

  const targetScale = customModel
    ? extractSculptureScale({
        scale: customModel.scale ?? cleanAnchor.scale ?? 1
      })
    : 1;

  const candidateDims = customModel
    ? normalizeBaseDimensions(customModel.stats?.bbox) || { width: 1.4, height: 1.4, depth: 1.4 }
    : extractSculptureBaseDimensions({ voxels });

  const candidateItem = buildPlacementItemFromSculpture(
    {
      id: '__mobile_publish_candidate__',
      title,
      lat,
      lng,
      modelType: customModel ? 'custom-3d' : 'voxel',
      customModel: customModel ? { format: customModel.format, scale: targetScale } : null,
      voxels,
      voxelCount: Array.isArray(voxels) ? voxels.length : 0,
      meshStats: customModel?.stats || {},
      anchorOffset: { ...cleanAnchor, scale: targetScale }
    },
    parcelVolume,
    candidateDims
  );

  const strictCheck = checkStrictNonAffectingPlacement({
    parcelVolume,
    candidate: candidateItem,
    existingItems,
    landName
  });

  if (strictCheck.ok) {
    return {
      ok: true,
      autoFitted: false,
      autoFitPlacement: null,
      lat,
      lng,
      voxels,
      anchorOffset: customModel ? { ...cleanAnchor, scale: targetScale } : cleanAnchor,
      customModel: customModel ? { ...customModel, scale: targetScale } : null,
      parcelVolume
    };
  }

  const autoFitPlan = findAutoFitPlacementInParcel({
    parcelVolume,
    candidate: candidateItem,
    existingItems,
    allowScaleDown: true,
    landName
  });

  if (autoFit && autoFitPlan.ok) {
    const nextLat = Number(parcelVolume.centerLat);
    const nextLng = Number(parcelVolume.centerLng);
    let nextVoxels = voxels;
    let nextCustomModel = customModel ? { ...customModel, scale: autoFitPlan.scale } : null;
    const nextAnchorOffset = {
      ...cleanAnchor,
      dx: autoFitPlan.localX,
      dy: autoFitPlan.dy,
      dz: autoFitPlan.localZ,
      yaw: autoFitPlan.yaw,
      pitch: autoFitPlan.pitch,
      roll: autoFitPlan.roll,
      ...(nextCustomModel ? { scale: autoFitPlan.scale } : {})
    };

    if (!nextCustomModel && autoFitPlan.scaled && Array.isArray(voxels) && voxels.length > 0) {
      nextVoxels = scaleVoxelsUniformly(voxels, autoFitPlan.scale);
    }

    return {
      ok: true,
      autoFitted: true,
      autoFitPlacement: autoFitPlan,
      lat: Number.isFinite(nextLat) ? nextLat : lat,
      lng: Number.isFinite(nextLng) ? nextLng : lng,
      voxels: nextVoxels,
      anchorOffset: nextAnchorOffset,
      customModel: nextCustomModel,
      parcelVolume
    };
  }

  const maxSafeScale = autoFitPlan.ok ? autoFitPlan.scale : strictCheck.maxScaleForLand;
  const pieceDimensions = strictCheck.box
    ? {
        widthMeters: Number(Number(strictCheck.box.effW || 0).toFixed(3)),
        heightMeters: Number(Number(strictCheck.box.effH || 0).toFixed(3)),
        depthMeters: Number(Number(strictCheck.box.effD || 0).toFixed(3))
      }
    : null;
  return {
    ok: false,
    status: 409,
    code: strictCheck.reason,
    error: strictCheck.message,
    parcelId: cleanId,
    landName: String(landName || '').trim(),
    canAutoFit: Boolean(autoFitPlan.ok),
    autoFitPlacement: autoFitPlan.ok ? autoFitPlan : null,
    maxSafeScale,
    suggestedScale: maxSafeScale,
    collidingItems: strictCheck.collidingItems || [],
    collidingIds: strictCheck.collidingIds || [],
    pieceDimensions,
    parcelDimensions: {
      widthMeters: Number(parcelVolume.widthMeters),
      depthMeters: Number(parcelVolume.depthMeters),
      heightMeters: Number(parcelVolume.heightMeters)
    },
    parcelVolume
  };
}

async function resolveCustomModelBytes(db, customModel) {
  if (!customModel || customModel.bytes) return customModel;
  const formatHint = customModel.format && customModel.format !== 'auto' ? customModel.format : '';
  const checked = await validate3dModelUrl(customModel.externalUrl, { formatHint, db });
  if (!checked.valid || !checked.customModel) {
    throw new McpServiceError(
      checked.error || `Could not download or validate 3D model URL (${customModel.externalUrl}).`,
      400
    );
  }
  return {
    ...checked.customModel,
    scale: customModel.scale ?? checked.customModel.scale,
    rotationY: customModel.rotationY ?? checked.customModel.rotationY,
    externalUrl: checked.customModel.externalUrl || customModel.externalUrl,
    ...(customModel.catalogItemId || checked.customModel.catalogItemId
      ? { catalogItemId: customModel.catalogItemId || checked.customModel.catalogItemId }
      : {})
  };
}

export async function upsertSculptureModelRow(
  db,
  { sculptureId, parcelId, customModel, ipfsResult, catalogItemId = '' }
) {
  const now = new Date().toISOString();
  const existing = await db
    .get('SELECT sculpture_id FROM sculpture_models WHERE sculpture_id = ?', [sculptureId])
    .catch(() => null);
  const inlineB64 =
    !ipfsResult?.modelCachedInR2 &&
    customModel.bytes &&
    customModel.bytes.length <= INLINE_MODEL_DB_MAX_BYTES
      ? modelBytesToB64(customModel.bytes)
      : '';
  await db.run(
    `INSERT INTO sculpture_models (
      sculpture_id, parcel_id, model_format, mime_type, source_type, model_url,
      model_cid, model_uri, gateway_url, inline_b64, byte_length, scale, rotation_y, updated_at
    ) VALUES (?, ?, ?, ?, 'ipfs', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sculpture_id) DO UPDATE SET
      parcel_id = excluded.parcel_id,
      model_format = excluded.model_format,
      mime_type = excluded.mime_type,
      source_type = excluded.source_type,
      model_url = excluded.model_url,
      model_cid = excluded.model_cid,
      model_uri = excluded.model_uri,
      gateway_url = excluded.gateway_url,
      inline_b64 = excluded.inline_b64,
      byte_length = excluded.byte_length,
      scale = excluded.scale,
      rotation_y = excluded.rotation_y,
      updated_at = excluded.updated_at`,
    [
      sculptureId,
      parcelId,
      customModel.format,
      customModel.mimeType,
      customModel.externalUrl || '',
      ipfsResult?.modelCid || '',
      ipfsResult?.modelUri || '',
      ipfsResult?.gatewayUrl || '',
      inlineB64,
      customModel.byteLength || customModel.bytes?.length || 0,
      Number(customModel.scale ?? 1),
      Number(customModel.rotationY ?? 0),
      now
    ]
  );
  if (!existing) {
    await incrementCatalogModelUsage(db, {
      catalogItemId: catalogItemId || customModel.catalogItemId || '',
      modelUrl: customModel.externalUrl || ''
    }).catch(() => {});
  }
}

export async function getLandSettingsInternal(db, parcelId) {
  const cleanId = normalizeParcelId(parcelId);
  const row = await db.get('SELECT * FROM land_settings WHERE parcel_id = ?', [cleanId]);
  return {
    parcelId: cleanId,
    allowAgentErase: row ? Boolean(row.allow_agent_erase) : true,
    allowContributorEdits: row ? Boolean(row.allow_contributor_edits) : true,
    requireApproval: row ? Boolean(row.require_approval) : false,
    frozen: row ? Boolean(row.freeze_placements) : false,
    chatAccessMode: normalizeLandChatAccessMode(
      row?.chat_access_mode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
    ),
    chatAllowAgents: normalizeLandChatAllowAgents(row?.chat_allow_agents),
    chatName: normalizeLandChatName(row?.chat_name),
    ogImageMode: normalizeLandOgImageMode(row?.og_image_mode ?? DEFAULT_LAND_OG_IMAGE_MODE),
    ogCustomImageUrl: String(row?.og_custom_image_url || ''),
    ogPreviewImageUrl: String(row?.og_preview_image_url || ''),
    ogPreviewSig: String(row?.og_preview_sig || ''),
    ogPreviewUpdatedAt: String(row?.og_preview_updated_at || ''),
    publicEditMode: normalizePublicEditMode(row?.public_edit_mode),
    allowPublicTriggers: row ? Number(row.allow_public_triggers ?? 1) !== 0 : true,
    allowPublicLinks: row ? Number(row.allow_public_links ?? 1) !== 0 : true,
    updatedAt: row?.updated_at || ''
  };
}

function formatChatWhitelistRow(row) {
  const username = String(row.user_username || row.username || '').trim();
  const avatarImage = resolveSafeUserAvatar(row.user_avatar || row.avatar_image || '');
  return {
    id: row.id,
    parcelId: row.parcel_id,
    userSub: row.user_sub,
    username,
    avatarImage,
    name: resolvePublicUserHandle(
      {
        id: row.user_sub,
        username,
        name: row.user_name || '',
        userNumber: Number(row.user_number || 0)
      },
      { fallback: 'Artist', includeAt: true }
    ),
    walletAddress: row.wallet_address || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatContributorRow(row) {
  const username = String(row.contributor_username || '').trim();
  const avatarImage = resolveSafeUserAvatar(row.contributor_avatar || '');
  return {
    id: row.id,
    parcelId: row.parcel_id,
    contributorSub: row.contributor_sub,
    username,
    avatarImage,
    name: resolvePublicUserHandle(
      { id: row.contributor_sub, username, name: row.contributor_name },
      { fallback: 'Artist', includeAt: true }
    ),
    walletAddress: row.contributor_address || '',
    canEditSculptures: Boolean(row.can_edit_sculptures),
    addedBySub: row.added_by_sub || '',
    isAgent: String(row.contributor_sub || '').startsWith('agent:'),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function resolveUserAccountByIdentifier(db, body = {}) {
  const targetUserId = String(body?.contributorUserId || body?.userId || body?.userSub || '').trim();
  const rawQuery = String(body?.identifier || body?.handle || body?.username || '').trim();
  let targetUsername = rawQuery.replace(/^@+/, '').trim().toLowerCase();
  let targetEmail = String(body?.email || '').trim().toLowerCase();
  let targetAddress = String(body?.walletAddress || '').trim().toLowerCase();

  // Support smart single-input parsing (e.g. '@alice', 'alice@example.com', or '0x...')
  if (!targetEmail && rawQuery.includes('@') && rawQuery.indexOf('@') > 0) {
    targetEmail = rawQuery.toLowerCase();
    targetUsername = '';
  } else if (!targetAddress && /^0x[a-f0-9]{40}$/i.test(rawQuery)) {
    targetAddress = rawQuery.toLowerCase();
    targetUsername = '';
  }
  if (targetEmail && targetEmail.startsWith('@') && !targetEmail.slice(1).includes('@')) {
    targetUsername = targetEmail.slice(1).trim().toLowerCase();
    targetEmail = '';
  }

  if (!targetUserId && !targetUsername && !targetEmail && !targetAddress) {
    return { candidate: null, missingInput: true };
  }

  let candidate = null;
  if (targetUserId) {
    candidate = await db.get('SELECT * FROM users WHERE id = ?', [targetUserId]);
  } else if (targetUsername) {
    candidate = await db.get('SELECT * FROM users WHERE LOWER(username) = ?', [targetUsername]);
  } else if (targetEmail) {
    candidate = await db.get('SELECT * FROM users WHERE LOWER(email) = ?', [targetEmail]);
  } else if (targetAddress) {
    candidate = await db.get(
      'SELECT * FROM users WHERE LOWER(wallet_address) = ? OR LOWER(custom_payout_address) = ?',
      [targetAddress, targetAddress]
    );
  }
  return { candidate: candidate || null, missingInput: false };
}

async function findEligibleParcelVisitors(db, { parcelId, ownerSub = '' }) {
  const cleanId = normalizeParcelId(parcelId);
  const rows = await db.all(
    `SELECT DISTINCT u.id AS userId, u.username, u.avatar_image AS avatarImage,
            u.user_number AS userNumber, u.wallet_address AS walletAddress,
            u.custom_payout_address AS customPayoutAddress,
            EXISTS (
              SELECT 1 FROM sculptures sc
              WHERE sc.parcel_id = ? AND sc.creator_sub = u.id AND sc.hidden = 0
            ) AS isArtContributor
     FROM users u
     WHERE u.id != ?
       AND (
         EXISTS (
           SELECT 1 FROM sculptures sc
           WHERE sc.parcel_id = ? AND sc.creator_sub = u.id AND sc.hidden = 0
         )
         OR EXISTS (
           SELECT 1 FROM sculpture_chat_grants g
           LEFT JOIN sculptures s ON s.id = g.sculpture_id
           WHERE (g.sculpture_id = ? OR s.parcel_id = ?) AND g.requester_sub = u.id AND g.status = 'granted'
         )
         OR EXISTS (
           SELECT 1 FROM sculpture_chat_messages m
           LEFT JOIN sculptures s ON s.id = m.sculpture_id
           WHERE (m.sculpture_id = ? OR s.parcel_id = ?) AND m.sender_sub = u.id
         )
         OR EXISTS (
           SELECT 1 FROM parcel_presence_challenges p
           WHERE p.parcel_id = ? AND p.user_id = u.id AND p.consumed = 1
         )
       )
     ORDER BY isArtContributor DESC, u.username ASC, u.created_at ASC`,
    [cleanId, ownerSub, cleanId, cleanId, cleanId, cleanId, cleanId, cleanId]
  );
  return (rows || []).map((r) => {
    const username = String(r.username || '').trim();
    return {
      userId: r.userId,
      username,
      avatarImage: resolveSafeUserAvatar(r.avatarImage || ''),
      name: resolvePublicUserHandle(
        { id: r.userId, username, userNumber: r.userNumber },
        { fallback: 'Visitor', includeAt: true }
      ),
      walletAddress: r.customPayoutAddress || r.walletAddress || '',
      isArtContributor: Boolean(r.isArtContributor)
    };
  });
}

async function findEligibleParcelVisitorsMap(db, { parcelIds = [], ownerSub = '' }) {
  const cleanIds = [...new Set((parcelIds || []).map(normalizeParcelId).filter(Boolean))];
  const out = new Map(cleanIds.map((pid) => [pid, []]));
  if (cleanIds.length === 0) return out;
  const placeholders = cleanIds.map(() => '?').join(', ');

  const pairs = new Map(cleanIds.map((pid) => [pid, new Map()]));
  const addPair = (pid, uid, isArt = false) => {
    const cleanPid = normalizeParcelId(pid);
    if (!uid || uid === ownerSub || !pairs.has(cleanPid)) return;
    const prev = pairs.get(cleanPid).get(uid) || false;
    pairs.get(cleanPid).set(uid, prev || Boolean(isArt));
  };

  // Single combined UNION query keeps D1 query budget O(1) and includes art contributors + IRL visitors
  const unionRows = await db
    .all(
      `SELECT parcel_id, creator_sub AS uid, 1 AS is_art
       FROM sculptures
       WHERE hidden = 0 AND parcel_id IN (${placeholders})
       UNION
       SELECT COALESCE(s.parcel_id, g.sculpture_id) AS parcel_id, g.requester_sub AS uid, 0 AS is_art
       FROM sculpture_chat_grants g
       LEFT JOIN sculptures s ON s.id = g.sculpture_id
       WHERE g.status = 'granted'
         AND (g.sculpture_id IN (${placeholders}) OR s.parcel_id IN (${placeholders}))
       UNION
       SELECT COALESCE(s.parcel_id, m.sculpture_id) AS parcel_id, m.sender_sub AS uid, 0 AS is_art
       FROM sculpture_chat_messages m
       LEFT JOIN sculptures s ON s.id = m.sculpture_id
       WHERE m.sculpture_id IN (${placeholders}) OR s.parcel_id IN (${placeholders})
       UNION
       SELECT parcel_id, user_id AS uid, 0 AS is_art
       FROM parcel_presence_challenges
       WHERE consumed = 1 AND parcel_id IN (${placeholders})`,
      [...cleanIds, ...cleanIds, ...cleanIds, ...cleanIds, ...cleanIds, ...cleanIds]
    )
    .catch(() => []);

  const allUserIds = new Set();
  for (const r of unionRows || []) {
    if (r?.parcel_id && r?.uid && r.uid !== ownerSub) {
      addPair(r.parcel_id, r.uid, Boolean(r.is_art));
      if (pairs.has(normalizeParcelId(r.parcel_id))) allUserIds.add(r.uid);
    }
  }
  if (allUserIds.size === 0) return out;

  const uidList = [...allUserIds];
  const userRows = await db
    .all(
      `SELECT id AS userId, username, avatar_image AS avatarImage,
              user_number AS userNumber, wallet_address AS walletAddress,
              custom_payout_address AS customPayoutAddress, created_at
       FROM users
       WHERE id IN (${uidList.map(() => '?').join(', ')})
       ORDER BY username ASC, created_at ASC`,
      uidList
    )
    .catch(() => []);

  const formattedUsers = (userRows || []).map((r) => {
    const username = String(r.username || '').trim();
    return {
      userId: r.userId,
      username,
      avatarImage: resolveSafeUserAvatar(r.avatarImage || ''),
      name: resolvePublicUserHandle(
        { id: r.userId, username, userNumber: r.userNumber },
        { fallback: 'Visitor', includeAt: true }
      ),
      walletAddress: r.customPayoutAddress || r.walletAddress || ''
    };
  });

  for (const pid of cleanIds) {
    const allowedMap = pairs.get(pid);
    if (!allowedMap || allowedMap.size === 0) continue;
    out.set(
      pid,
      formattedUsers
        .filter((u) => allowedMap.has(u.userId))
        .map((u) => ({ ...u, isArtContributor: Boolean(allowedMap.get(u.userId)) }))
        .sort((a, b) => Number(b.isArtContributor) - Number(a.isArtContributor))
    );
  }
  return out;
}

export async function listOwnerLandsAndSculptures(
  db,
  ownerUser,
  { skipReap = false, reapThrottleMs = 60_000 } = {}
) {
  if (!skipReap) {
    await reapAndArchiveExpiredLandsIfDue(db, { minIntervalMs: reapThrottleMs }).catch(() => {});
  }
  const wallets = new Set(resolveUserWalletAddresses(ownerUser));
  const ownerId = ownerUser?.id ? String(ownerUser.id) : '';
  const allRows = await db.all(
    `SELECT s.*,
      COALESCE(pc.custom_name, '') AS parcel_custom_name,
      m.model_format AS custom_model_format,
      m.mime_type AS custom_model_mime,
      m.source_type AS custom_model_source_type,
      m.model_url AS custom_model_url,
      m.model_cid AS custom_model_cid,
      m.model_uri AS custom_model_uri,
      m.scale AS custom_model_scale,
      m.rotation_y AS custom_model_rotation_y,
      m.byte_length AS custom_model_bytes,
      a.dx AS anchor_dx,
      a.dy AS anchor_dy,
      a.dz AS anchor_dz,
      a.yaw AS anchor_yaw,
      a.current_rev AS current_rev,
      a.last_erc4906_tx_hash AS last_erc4906_tx_hash,
      a.mesh_stats_json AS mesh_stats_json,
      COALESCE(l.layer_role, 'artist_work') AS layer_role,
      COALESCE(l.quest_id, '') AS layer_quest_id,
      COALESCE(l.plinth_slot_id, '') AS layer_plinth_slot_id,
      COALESCE(l.qual_contributor, 1) AS qual_contributor,
      COALESCE(cu.username, '') AS creator_username,
      COALESCE(cu.avatar_image, '') AS creator_avatar,
      COALESCE(cu.user_number, 0) AS creator_user_number
     FROM sculptures s
     LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
     LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
     LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
     LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
     LEFT JOIN users cu ON cu.id = s.creator_sub
     ORDER BY s.created_at DESC`
  );
  const ownedSculptures = (allRows || []).filter(
    (r) => !r.hidden && wallets.has(String(r.recipient_address || '').toLowerCase())
  );

  // Determine true land ownership without falsely claiming parcels where the user only placed guest art
  const lpRows = await db.all('SELECT * FROM land_parcels').catch(() => []);
  const lpMap = new Map((lpRows || []).map((r) => [r.parcel_id, r]));
  const stewardRows = await db.all('SELECT * FROM land_steward_state').catch(() => []);
  const stewardMap = new Map((stewardRows || []).map((st) => [st.parcel_id, st]));
  // Single combined query for permanent Land Deed NFTs + active marketplace listings (keeps D1 O(1) <= 18)
  const deedJoinRows = await db
    .all(
      `SELECT d.*,
              l.id AS listing_id,
              l.seller_sub AS listing_seller_sub,
              l.seller_name AS listing_seller_name,
              l.seller_address AS listing_seller_address,
              l.price_eth AS listing_price_eth,
              l.price_wei AS listing_price_wei,
              l.include_seller_artworks AS listing_include_seller_artworks,
              l.bundled_sculpture_ids_json AS listing_bundled_sculpture_ids_json,
              l.status AS listing_status,
              l.created_at AS listing_created_at,
              l.updated_at AS listing_updated_at
       FROM land_deed_nfts d
       LEFT JOIN land_marketplace_listings l
         ON l.parcel_id = d.parcel_id AND l.status = 'active'`
    )
    .catch(() => []);
  const deedMap = new Map();
  const activeLandListingMap = new Map();
  for (const row of deedJoinRows || []) {
    if (!row?.parcel_id) continue;
    if (!deedMap.has(row.parcel_id)) {
      deedMap.set(row.parcel_id, row);
    }
    if (row.listing_id && !activeLandListingMap.has(row.parcel_id)) {
      activeLandListingMap.set(row.parcel_id, {
        id: row.listing_id,
        parcel_id: row.parcel_id,
        token_id: row.token_id,
        seller_sub: row.listing_seller_sub,
        seller_name: row.listing_seller_name,
        seller_address: row.listing_seller_address,
        price_eth: row.listing_price_eth,
        price_wei: row.listing_price_wei,
        include_seller_artworks: row.listing_include_seller_artworks,
        bundled_sculpture_ids_json: row.listing_bundled_sculpture_ids_json,
        status: row.listing_status || 'active',
        created_at: row.listing_created_at,
        updated_at: row.listing_updated_at
      });
    }
  }

  const ownedParcelSet = new Set();
  for (const deed of deedMap.values()) {
    if (
      (ownerId && deed.owner_sub === ownerId) ||
      wallets.has(String(deed.owner_address || '').toLowerCase())
    ) {
      ownedParcelSet.add(deed.parcel_id);
    }
  }
  for (const lp of lpRows || []) {
    if (deedMap.has(lp.parcel_id)) continue;
    if (
      (ownerId && lp.first_claimant_sub === ownerId) ||
      wallets.has(String(lp.first_claimant_address || '').toLowerCase())
    ) {
      ownedParcelSet.add(lp.parcel_id);
    }
  }
  for (const st of stewardRows || []) {
    if (deedMap.has(st.parcel_id)) continue;
    if (st.status === 'archived' || st.status === 'expired') continue;
    if (
      (ownerId && st.steward_sub === ownerId) ||
      wallets.has(String(st.steward_address || '').toLowerCase())
    ) {
      ownedParcelSet.add(st.parcel_id);
    }
  }
  // Legacy fallback: if a parcel has no land_parcels/steward/deed record, credit ownership to its first visible sculpture
  const firstVisibleByParcel = new Map();
  for (let i = (allRows || []).length - 1; i >= 0; i--) {
    const r = allRows[i];
    if (r && !r.hidden && r.parcel_id && !firstVisibleByParcel.has(r.parcel_id)) {
      firstVisibleByParcel.set(r.parcel_id, r);
    }
  }
  for (const [pid, firstSc] of firstVisibleByParcel.entries()) {
    if (deedMap.has(pid) || lpMap.has(pid) || stewardMap.has(pid)) continue;
    if (wallets.has(String(firstSc.recipient_address || '').toLowerCase())) {
      ownedParcelSet.add(pid);
    }
  }

  const curations = await db.all('SELECT * FROM parcel_curations');
  const curationMap = new Map((curations || []).map((c) => [c.parcel_id, c]));
  const volumeRows = await db.all('SELECT * FROM land_volumes').catch(() => []);
  const volumeMap = new Map((volumeRows || []).map((v) => [v.parcel_id, v]));
  const viewCountsMap = await getLandViewCountsMap(db);

  // Bulk-load per-parcel metadata once to eliminate 5*N queries inside the owned-parcel loop
  const ownedParcelIds = [...ownedParcelSet];
  const ownedPlaceholders = ownedParcelIds.map(() => '?').join(', ');
  const [
    settingsRows,
    allContribRows,
    allChatWhitelistRows,
    allSecPolicyRows,
    allLandmarkRows,
    eligibleVisitorsMap
  ] =
    ownedParcelIds.length > 0
      ? await Promise.all([
          db
            .all(
              `SELECT * FROM land_settings WHERE parcel_id IN (${ownedPlaceholders})`,
              ownedParcelIds
            )
            .catch(() => []),
          db
            .all(
              `SELECT lc.*, COALESCE(u.username, '') AS contributor_username, COALESCE(u.avatar_image, '') AS contributor_avatar
               FROM land_contributors lc
               LEFT JOIN users u ON u.id = lc.contributor_sub
               WHERE lc.parcel_id IN (${ownedPlaceholders})
               ORDER BY lc.created_at DESC`,
              ownedParcelIds
            )
            .catch(() => []),
          db
            .all(
              `SELECT w.*, COALESCE(u.username, w.username, '') AS user_username,
                      COALESCE(u.avatar_image, '') AS user_avatar,
                      COALESCE(u.name, '') AS user_name,
                      COALESCE(u.user_number, 0) AS user_number
               FROM land_chat_whitelist w
               LEFT JOIN users u ON u.id = w.user_sub
               WHERE w.parcel_id IN (${ownedPlaceholders})
               ORDER BY w.created_at DESC`,
              ownedParcelIds
            )
            .catch(() => []),
          db
            .all(
              `SELECT * FROM land_security_policies WHERE parcel_id IN (${ownedPlaceholders})`,
              ownedParcelIds
            )
            .catch(() => []),
          db
            .all(
              `SELECT parcel_id, descriptor_digest, keyframe_count, feature_count, anchor_cid, anchor_pack_json, updated_at
               FROM parcel_landmark_anchors
               WHERE parcel_id IN (${ownedPlaceholders})`,
              ownedParcelIds
            )
            .catch(() => []),
          findEligibleParcelVisitorsMap(db, {
            parcelIds: ownedParcelIds,
            ownerSub: ownerUser.id
          })
        ])
      : [[], [], [], [], [], new Map()];

  const settingsByParcel = new Map((settingsRows || []).map((r) => [r.parcel_id, r]));
  const contribsByParcel = new Map();
  for (const r of allContribRows || []) {
    if (!r?.parcel_id) continue;
    let bucket = contribsByParcel.get(r.parcel_id);
    if (!bucket) {
      bucket = [];
      contribsByParcel.set(r.parcel_id, bucket);
    }
    bucket.push(r);
  }
  const chatWhitelistByParcel = new Map();
  for (const r of allChatWhitelistRows || []) {
    if (!r?.parcel_id) continue;
    let bucket = chatWhitelistByParcel.get(r.parcel_id);
    if (!bucket) {
      bucket = [];
      chatWhitelistByParcel.set(r.parcel_id, bucket);
    }
    bucket.push(r);
  }
  const secPolicyByParcel = new Map((allSecPolicyRows || []).map((r) => [r.parcel_id, r]));
  const landmarkByParcel = new Map((allLandmarkRows || []).map((r) => [r.parcel_id, r]));

  const sculpturesByParcel = new Map();
  for (const s of allRows || []) {
    if (!s?.parcel_id) continue;
    const normPid = normalizeParcelId(s.parcel_id);
    if (!normPid) continue;
    let bucket = sculpturesByParcel.get(normPid);
    if (!bucket) {
      bucket = [];
      sculpturesByParcel.set(normPid, bucket);
    }
    bucket.push(s);
  }

  const parcels = [];
  for (const pid of ownedParcelIds) {
    const onLand = sculpturesByParcel.get(normalizeParcelId(pid)) || [];
    const lp = lpMap.get(pid);
    const st = stewardMap.get(pid);
    const cur = curationMap.get(pid);
    const sRow = settingsByParcel.get(pid);
    const settings = {
      parcelId: normalizeParcelId(pid),
      allowAgentErase: sRow ? Boolean(sRow.allow_agent_erase) : true,
      allowContributorEdits: sRow ? Boolean(sRow.allow_contributor_edits) : true,
      requireApproval: sRow ? Boolean(sRow.require_approval) : false,
      frozen: sRow ? Boolean(sRow.freeze_placements) : false,
      chatAccessMode: normalizeLandChatAccessMode(
        sRow?.chat_access_mode ?? DEFAULT_LAND_CHAT_ACCESS_MODE
      ),
      chatAllowAgents: normalizeLandChatAllowAgents(sRow?.chat_allow_agents),
      chatName: normalizeLandChatName(sRow?.chat_name),
      ogImageMode: normalizeLandOgImageMode(
        sRow?.og_image_mode ?? DEFAULT_LAND_OG_IMAGE_MODE
      ),
      ogCustomImageUrl: String(sRow?.og_custom_image_url || ''),
      ogPreviewImageUrl: String(sRow?.og_preview_image_url || ''),
      ogPreviewSig: String(sRow?.og_preview_sig || ''),
      ogPreviewUpdatedAt: String(sRow?.og_preview_updated_at || ''),
      updatedAt: sRow?.updated_at || ''
    };
    const contribRows = contribsByParcel.get(pid) || [];
    const chatWhitelistRows = chatWhitelistByParcel.get(pid) || [];
    const eligibleVisitors = eligibleVisitorsMap.get(normalizeParcelId(pid)) || [];
    const spRow = secPolicyByParcel.get(pid);
    const landmarkAnchor = landmarkByParcel.get(pid) || null;
    const securityPolicy = formatLandSecurityPolicy(pid, spRow, landmarkAnchor);
    const geohash = onLand[0]?.geohash || lp?.geohash || pid.replace(/^GLAND-/, '').toLowerCase();
    const bounds = geohash ? decodeGeohashBounds(geohash) : null;
    const vr = volumeMap.get(pid);
    let parsedCorners = [];
    if (vr?.corners_json) {
      try {
        parsedCorners = JSON.parse(vr.corners_json);
      } catch {
        parsedCorners = [];
      }
    }
    const fallbackFootprint = vr
      ? computeOrientedFootprintLngLat({
          lat: Number(vr.center_lat),
          lng: Number(vr.center_lng),
          widthMeters: Number(vr.width_meters),
          depthMeters: Number(vr.depth_meters),
          rotationDeg: Number(vr.rotation_deg)
        })
      : null;
    const resolvedCorners =
      parsedCorners.length >= 4 ? parsedCorners.slice(0, 4) : fallbackFootprint?.corners || [];
    const visibleOnLand = onLand.filter((r) => !r.hidden);
    const fittedOwnerFallback =
      !vr && visibleOnLand.length > 0
        ? buildMultiObjectFittedLandVolume({
            parcelId: pid,
            geohash,
            sculptures: visibleOnLand,
            paddingFraction: 0.1
          })
        : null;
    const resolvedOwnerVolAlt = resolveVolumeAnchorAltitude(vr, visibleOnLand);
    const fallbackOwnerVol =
      fittedOwnerFallback || (bounds ? buildDefaultVolumeFromBounds(bounds, pid, geohash) : null);
    const rawOwnerVolume = vr
      ? {
          parcelId: pid,
          geohash,
          centerLat: Number(vr.center_lat),
          centerLng: Number(vr.center_lng),
          widthMeters: Number(vr.width_meters),
          depthMeters: Number(vr.depth_meters),
          heightMeters: Number(vr.height_meters),
          zScale: Number(vr.z_scale),
          rotationDeg: Number(vr.rotation_deg),
          baseAltitudeM: Number(vr.base_altitude_m || 0),
          ...resolvedOwnerVolAlt,
          footprintAreaSqM: Number(vr.footprint_area_sqm),
          volumeCubicM: Number(vr.volume_cubic_m),
          corners: resolvedCorners,
          ring:
            resolvedCorners.length >= 4
              ? [...resolvedCorners, resolvedCorners[0]]
              : fallbackFootprint?.ring || []
        }
      : fallbackOwnerVol
      ? { ...fallbackOwnerVol, ...resolvedOwnerVolAlt }
      : null;

    const volume =
      rawOwnerVolume && visibleOnLand.length > 0
        ? ensureLandVolumeFitsSculptures(rawOwnerVolume, visibleOnLand, { paddingFraction: 0.1 })
        : rawOwnerVolume;

    const visibleCount = visibleOnLand.length;
    const deedRow = deedMap.get(pid) || null;
    const activeLandListingRow = activeLandListingMap.get(pid) || null;
    const humanArtCount = visibleOnLand.filter(
      (r) => !String(r.creator_sub || '').startsWith('agent:')
    ).length;
    const deedEligibility = evaluateLandDeedEligibility({
      stewardRow: st || null,
      parcelRow: lp || null,
      humanSculptureCount: humanArtCount
    });
    const ownerOwnedArtworksCount = visibleOnLand.filter((r) =>
      wallets.has(String(r.recipient_address || '').toLowerCase())
    ).length;
    parcels.push({
      parcelId: pid,
      geohash,
      bounds,
      volume,
      centerLat: volume?.centerLat ?? bounds?.center?.[0] ?? null,
      centerLng: volume?.centerLng ?? bounds?.center?.[1] ?? null,
      stewardStatus: st?.status || 'awakened',
      landDeed: serializeLandDeedRow(deedRow),
      landDeedEligible: Boolean(deedRow || deedEligibility.eligible),
      landDeedStatus: deedRow ? 'minted' : deedEligibility.status,
      landDeedEligibilityReason: deedRow ? '' : deedEligibility.reason,
      activeLandListing: serializeLandListingRow(activeLandListingRow),
      ownerOwnedArtworkCount: ownerOwnedArtworksCount,
      leaseExpiresAt: st?.lease_expires_at || '',
      inactivityExpiresAt: st?.inactivity_expires_at || '',
      lastHumanInteractionAt: st?.last_human_interaction_at || '',
      lastHumanInteractionType: st?.last_human_interaction_type || '',
      hadHumanInteraction: Number(st?.had_human_interaction || 0) === 1,
      awakenedAt: st?.awakened_at || '',
      customName: cur?.custom_name || '',
      displayName: resolveLandDisplayName({
        customName: cur?.custom_name || '',
        firstSculptureTitle: visibleOnLand[0]?.title || onLand[0]?.title || '',
        placeName: visibleOnLand[0]?.place_name || onLand[0]?.place_name || ''
      }),
      description: cur?.curation_note || '',
      curationNote: cur?.curation_note || '',
      slug: slugifyLandTitle(cur?.custom_name || '') || pid.toLowerCase(),
      shareUrl: buildParcelShareUrl({ parcelId: pid, customName: cur?.custom_name || '', compact: true }),
      featuredSculptureId: cur?.featured_sculpture_id || '',
      lastSignedTxHash: cur?.last_signed_tx_hash || '',
      frozen: Boolean(settings.frozen),
      requireApproval: Boolean(settings.requireApproval),
      chatAccessMode: settings.chatAccessMode,
      chatAllowAgents: Boolean(settings.chatAllowAgents),
      chatName: settings.chatName || '',
      ogImageMode: settings.ogImageMode,
      ogCustomImageUrl: settings.ogCustomImageUrl,
      ogPreviewImageUrl: settings.ogPreviewImageUrl,
      ogPreviewSig: settings.ogPreviewSig,
      ogPreviewUpdatedAt: settings.ogPreviewUpdatedAt,
      ogContentSig: computeLandOgContentSig({
        parcel: {
          parcelId: pid,
          customName: cur?.custom_name || '',
          displayName: resolveLandDisplayName({
            customName: cur?.custom_name || '',
            firstSculptureTitle: visibleOnLand[0]?.title || onLand[0]?.title || '',
            placeName: visibleOnLand[0]?.place_name || onLand[0]?.place_name || ''
          }),
          volume,
          frozen: Boolean(settings.frozen),
          ogImageMode: settings.ogImageMode,
          ogCustomImageUrl: settings.ogCustomImageUrl
        },
        sculptures: visibleOnLand.map((r) =>
          serializeSculptureRow(r, {
            includeVoxels: false,
            viewerIsLandOwner: true,
            parcelFrozen: settings.frozen
          })
        )
      }),
      settings,
      securityPolicy,
      landmarkAnchor: landmarkAnchor
        ? {
            hasLandmark: true,
            keyframeCount: Number(landmarkAnchor.keyframe_count || 0),
            featureCount: Number(landmarkAnchor.feature_count || 0),
            descriptorDigest: landmarkAnchor.descriptor_digest,
            anchorCid: landmarkAnchor.anchor_cid || '',
            lightingSlots: securityPolicy.lightingSlots || [],
            updatedAt: landmarkAnchor.updated_at
          }
        : { hasLandmark: false, keyframeCount: 0, featureCount: 0, lightingSlots: [] },
      contributors: (contribRows || []).map(formatContributorRow),
      chatWhitelist: (chatWhitelistRows || []).map(formatChatWhitelistRow),
      eligibleVisitors,
      sculptureCount: visibleCount,
      hiddenSculptureCount: onLand.length - visibleCount,
      pageViews: viewCountsMap.get(pid)?.pageViews || 0,
      inPersonViews: viewCountsMap.get(pid)?.inPersonViews || 0,
      createdAt: onLand[onLand.length - 1]?.created_at || st?.created_at || lp?.updated_at || '',
      sculptures: onLand.map((r) =>
        serializeSculptureRow(r, {
          includeVoxels: true,
          viewerIsLandOwner: true,
          parcelFrozen: settings.frozen
        })
      )
    });
  }

  return {
    ownerAddress: resolvePreferredOwnerWallet(ownerUser),
    parcelCount: parcels.length,
    sculptureCount: ownedSculptures.length,
    parcels
  };
}

export async function preflightUpdateSculpture(db, { sculptureRow, payload, editorUser = null }) {
  const existingAnchor = await db.get(
    'SELECT * FROM sculpture_anchors WHERE sculpture_id = ?',
    [sculptureRow.id]
  );
  const currentRev = Number(existingAnchor?.current_rev || 1);
  if (payload.expectedRev !== undefined && payload.expectedRev !== null) {
    const exp = Number(payload.expectedRev);
    if (Number.isFinite(exp) && exp !== currentRev) {
      throw new McpServiceError(
        `Revision conflict: sculpture is already at v${currentRev} (you edited from v${exp}). Refresh revisions before saving.`,
        409,
        { currentRev, expectedRev: exp }
      );
    }
  }

  const existingMeshStats = (() => {
    try {
      const parsed = JSON.parse(existingAnchor?.mesh_stats_json || '{}');
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  })();

  const existingModelForScale = await db.get(
    'SELECT scale FROM sculpture_models WHERE sculpture_id = ?',
    [sculptureRow.id]
  );

  // Optional move to another Land (`payload.targetParcelId`) when auto-resolving crowded/intersecting land
  const currentParcelId = normalizeParcelId(sculptureRow.parcel_id || '');
  const requestedTargetParcelId = normalizeParcelId(
    payload?.targetParcelId || payload?.moveToParcelId || ''
  );
  const movingToNewParcel = Boolean(
    requestedTargetParcelId && requestedTargetParcelId !== currentParcelId
  );
  const effectiveParcelId = movingToNewParcel ? requestedTargetParcelId : currentParcelId;
  let effectiveGeohash = sculptureRow.geohash || '';
  let effectiveLat = Number(sculptureRow.lat);
  let effectiveLng = Number(sculptureRow.lng);
  let effectivePlaceName = sculptureRow.place_name || '';
  let movedToLandName = '';

  if (movingToNewParcel) {
    const destParcelRow = await db
      .get('SELECT * FROM land_parcels WHERE parcel_id = ?', [effectiveParcelId])
      .catch(() => null);
    if (!destParcelRow) {
      throw new McpServiceError(`Target Land "${effectiveParcelId}" not found.`, 404);
    }
    const destSteward = await db
      .get('SELECT status FROM land_steward_state WHERE parcel_id = ?', [effectiveParcelId])
      .catch(() => null);
    if (destSteward?.status === 'expired' || destSteward?.status === 'archived') {
      throw new McpServiceError('Target Land is archived and cannot receive artworks.', 409);
    }
    const destSettings = await getLandSettingsInternal(db, effectiveParcelId);
    let editorOwnsDest = false;
    if (editorUser) {
      try {
        await checkParcelOwnership(db, { parcelId: effectiveParcelId, user: editorUser });
        editorOwnsDest = true;
      } catch {
        editorOwnsDest = false;
      }
    }
    if (destSettings.frozen && !editorOwnsDest) {
      const destLabel = await getLatestParcelDisplayName(db, effectiveParcelId);
      throw new McpServiceError(
        `Land "${destLabel}" is frozen by its owner — cannot move artwork there.`,
        403
      );
    }
    if (destSettings.requireApproval && !editorOwnsDest) {
      const destLabel = await getLatestParcelDisplayName(db, effectiveParcelId);
      throw new McpServiceError(
        `Land "${destLabel}" requires owner approval to place artworks.`,
        403
      );
    }
    effectiveGeohash = String(destParcelRow.geohash || '').trim().toLowerCase() || effectiveGeohash;
    effectiveLat = Number(destParcelRow.center_lat);
    effectiveLng = Number(destParcelRow.center_lng);
    movedToLandName = await getLatestParcelDisplayName(db, effectiveParcelId);
    effectivePlaceName = movedToLandName || effectiveParcelId;
  }

  // Load parcel 3D volume so anchorOffset validation and collision-push math respect real land bounds
  let parcelVolume = null;
  if (effectiveParcelId) {
    const vr = await db
      .get('SELECT * FROM land_volumes WHERE parcel_id = ?', [effectiveParcelId])
      .catch(() => null);
    if (vr) {
      parcelVolume = {
        parcelId: effectiveParcelId,
        geohash: effectiveGeohash || '',
        centerLat: Number(vr.center_lat),
        centerLng: Number(vr.center_lng),
        widthMeters: Number(vr.width_meters),
        depthMeters: Number(vr.depth_meters),
        heightMeters: Number(vr.height_meters),
        rotationDeg: Number(vr.rotation_deg || 0),
        baseAltitudeM: Number(vr.base_altitude_m || 0)
      };
      if (movingToNewParcel) {
        effectiveLat = Number(vr.center_lat);
        effectiveLng = Number(vr.center_lng);
      }
    } else {
      parcelVolume = resolveParcelVolumeForPlacement({
        sculpture: {
          parcelId: effectiveParcelId,
          geohash: effectiveGeohash,
          lat: effectiveLat,
          lng: effectiveLng
        }
      });
    }
  }

  let anchorOffset = {
    dx: Number(existingAnchor?.dx || 0),
    dy: Number(existingAnchor?.dy || 0),
    dz: Number(existingAnchor?.dz || 0),
    yaw: Number(existingAnchor?.yaw || 0),
    pitch: tiltToDegrees(existingMeshStats?.transformPitch || 0),
    roll: tiltToDegrees(existingMeshStats?.transformRoll || 0)
  };
  let targetScale = extractSculptureScale({
    meshStats: existingMeshStats,
    customModel: existingModelForScale ? { scale: existingModelForScale.scale } : null
  });
  const requestedBaseDims = normalizeBaseDimensions(payload.baseDimensions);

  const rawRequestedScale =
    payload.scale !== undefined
      ? payload.scale
      : payload.anchorOffset?.scale !== undefined
      ? payload.anchorOffset.scale
      : payload.modelScale !== undefined
      ? payload.modelScale
      : undefined;

  const baseOffset =
    !movingToNewParcel && parcelVolume
      ? latLngToParcelLocalMeters(effectiveLat, effectiveLng, parcelVolume)
      : { baseX: 0, baseZ: 0 };

  if (payload.anchorOffset !== undefined) {
    const offRes = validateAnchorOffset(
      {
        ...payload.anchorOffset,
        ...(rawRequestedScale !== undefined ? { scale: rawRequestedScale } : {})
      },
      { parcelVolume, baseOffset }
    );
    if (offRes.error) throw new McpServiceError(offRes.error, 400);
    anchorOffset = {
      dx: offRes.offset.dx,
      dy: offRes.offset.dy,
      dz: offRes.offset.dz,
      yaw: offRes.offset.yaw,
      pitch: offRes.offset.pitch !== undefined ? offRes.offset.pitch : anchorOffset.pitch,
      roll: offRes.offset.roll !== undefined ? offRes.offset.roll : anchorOffset.roll
    };
    if (offRes.offset.scale !== undefined) {
      targetScale = offRes.offset.scale;
    }
  } else if (rawRequestedScale !== undefined) {
    const offRes = validateAnchorOffset(
      { ...anchorOffset, scale: rawRequestedScale },
      { parcelVolume, baseOffset }
    );
    if (offRes.error) throw new McpServiceError(offRes.error, 400);
    targetScale = offRes.offset.scale;
  }

  const transformProvided =
    payload.anchorOffset !== undefined ||
    rawRequestedScale !== undefined ||
    Boolean(requestedBaseDims);

  const nextTitle = payload.title !== undefined ? payload.title : sculptureRow.title;
  const nextDescription =
    payload.description !== undefined ? payload.description : sculptureRow.description;
  const { title, description } = validateEditableTitleAndDescription({
    title: nextTitle,
    description: nextDescription
  });

  const modelExtract = extractCustomModelInput(payload);
  if (modelExtract.error) {
    throw new McpServiceError(modelExtract.error, 400);
  }
  const hasPayloadVoxels = Array.isArray(payload.voxels) && payload.voxels.length > 0;
  if (modelExtract.provided && hasPayloadVoxels) {
    throw new McpServiceError(
      '3D models and drawn artwork cannot be combined — they must be published as separate works.',
      400,
      { code: 'separate_works_required' }
    );
  }

  let cleanVoxels = JSON.parse(sculptureRow.voxels_json || '[]');
  let activeCustomModel = null;
  let existingModelSnapshot = null;
  let shouldClearExistingModel = false;

  if (modelExtract.provided) {
    activeCustomModel = await resolveCustomModelBytes(db, modelExtract.customModel);
    cleanVoxels = [];
  } else if (payload.voxels !== undefined) {
    const voxelCheck = sanitizeVoxels(payload.voxels);
    if (voxelCheck.errors.length > 0) {
      throw new McpServiceError(voxelCheck.errors[0], 400, { errors: voxelCheck.errors });
    }
    cleanVoxels = voxelCheck.cleanVoxels;
    shouldClearExistingModel = true;
  } else {
    const existingModelRow = await db.get(
      'SELECT * FROM sculpture_models WHERE sculpture_id = ?',
      [sculptureRow.id]
    );
    if (existingModelRow) {
      existingModelSnapshot = existingModelRow;
      activeCustomModel = {
        format: existingModelRow.model_format,
        mimeType: existingModelRow.mime_type,
        ext: existingModelRow.model_format,
        bytes: existingModelRow.inline_b64 ? b64ToModelBytes(existingModelRow.inline_b64) : null,
        byteLength: Number(existingModelRow.byte_length || 0),
        externalUrl: existingModelRow.model_url || '',
        scale: targetScale,
        rotationY: Number(existingModelRow.rotation_y || 0)
      };
    }
  }

  if (modelExtract.provided && activeCustomModel && !activeCustomModel.stats?.bbox) {
    throw new McpServiceError(
      'Could not measure 3D model bounding box dimensions — ensure POSITION bounds or valid vertices are present so land-boundary fit can be verified.',
      400
    );
  }

  if (activeCustomModel && rawRequestedScale !== undefined) {
    activeCustomModel.scale = targetScale;
  }

  // Enforce land bounds + non-intersecting collision-push against other placed artworks on this parcel
  let pushedSiblings = [];
  let resolvedPlacement = null;
  if (
    (transformProvided || movingToNewParcel || modelExtract.provided || payload.voxels !== undefined) &&
    effectiveParcelId &&
    parcelVolume
  ) {
    const siblingRows = await db
      .all(
        `SELECT s.id, s.title, s.lat, s.lng, s.voxels_json, s.voxel_count,
          m.model_format AS custom_model_format, m.scale AS custom_model_scale,
          a.dx AS anchor_dx, a.dy AS anchor_dy, a.dz AS anchor_dz, a.yaw AS anchor_yaw,
          a.mesh_stats_json AS mesh_stats_json
         FROM sculptures s
         LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
         LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
         WHERE s.parcel_id = ? AND s.hidden = 0`,
        [effectiveParcelId]
      )
      .catch(() => []);

    const effectiveTargetDims =
      requestedBaseDims ||
      normalizeBaseDimensions(activeCustomModel?.stats?.bbox) ||
      (!modelExtract.provided ? normalizeBaseDimensions(existingMeshStats?.bbox) : null) ||
      null;

    const placementItems = (siblingRows || []).map((row) => {
      const parsedStats = (() => {
        try {
          const p = JSON.parse(row.mesh_stats_json || '{}');
          return p && typeof p === 'object' ? p : {};
        } catch {
          return {};
        }
      })();
      const isTarget = row.id === sculptureRow.id;
      const scObj = {
        id: row.id,
        title: isTarget ? title : row.title,
        lat: row.lat,
        lng: row.lng,
        modelType: (isTarget ? Boolean(activeCustomModel) : Boolean(row.custom_model_format))
          ? 'custom-3d'
          : 'voxel',
        customModel:
          isTarget && activeCustomModel
            ? { format: activeCustomModel.format, scale: targetScale }
            : row.custom_model_format
            ? { format: row.custom_model_format, scale: Number(row.custom_model_scale || 1) }
            : null,
        voxels: isTarget ? cleanVoxels : JSON.parse(row.voxels_json || '[]'),
        voxelCount: isTarget ? cleanVoxels.length : Number(row.voxel_count || 0),
        meshStats: parsedStats,
        anchorOffset: {
          dx: Number(row.anchor_dx || 0),
          dy: Number(row.anchor_dy || 0),
          dz: Number(row.anchor_dz || 0),
          yaw: Number(row.anchor_yaw || 0),
          pitch: tiltToDegrees(parsedStats?.transformPitch || 0),
          roll: tiltToDegrees(parsedStats?.transformRoll || 0)
        }
      };
      return buildPlacementItemFromSculpture(
        scObj,
        parcelVolume,
        isTarget ? effectiveTargetDims : null
      );
    });

    if (!placementItems.some((it) => it.id === sculptureRow.id)) {
      placementItems.push(
        buildPlacementItemFromSculpture(
          {
            id: sculptureRow.id,
            title,
            lat: movingToNewParcel ? parcelVolume.centerLat : sculptureRow.lat,
            lng: movingToNewParcel ? parcelVolume.centerLng : sculptureRow.lng,
            modelType: activeCustomModel ? 'custom-3d' : 'voxel',
            customModel: activeCustomModel
              ? { format: activeCustomModel.format, scale: targetScale }
              : null,
            voxels: cleanVoxels,
            voxelCount: cleanVoxels.length,
            meshStats: existingMeshStats,
            anchorOffset
          },
          parcelVolume,
          effectiveTargetDims
        )
      );
    }

    if (!activeCustomModel) {
      const targetItem = placementItems.find((it) => it.id === sculptureRow.id);
      const baseW = Number(targetItem?.baseWidth || effectiveTargetDims?.width || 0);
      const baseH = Number(targetItem?.baseHeight || effectiveTargetDims?.height || 0);
      const baseD = Number(targetItem?.baseDepth || effectiveTargetDims?.depth || 0);
      const unitRot = computeRotatedBoxDimensions({
        width: baseW || 0.05,
        height: baseH || 0.05,
        depth: baseD || 0.05,
        yaw: anchorOffset.yaw,
        pitch: anchorOffset.pitch,
        roll: anchorOffset.roll,
        scale: 1
      });
      const scaledW = unitRot.effW * targetScale;
      const scaledD = unitRot.effD * targetScale;
      if (
        scaledW > HUMAN_MAX_DRAW_SPAN_METERS + 1e-3 ||
        scaledD > HUMAN_MAX_DRAW_SPAN_METERS + 1e-3
      ) {
        const effW = Math.max(0.01, unitRot.effW);
        const effD = Math.max(0.01, unitRot.effD);
        const maxHumanScale =
          Math.floor(
            Math.min(HUMAN_MAX_DRAW_SPAN_METERS / effW, HUMAN_MAX_DRAW_SPAN_METERS / effD) * 1000
          ) / 1000;
        throw new McpServiceError(
          `Human voxel sculptures cannot exceed ${HUMAN_MAX_DRAW_SPAN_FEET}ft x ${HUMAN_MAX_DRAW_SPAN_FEET}ft (${HUMAN_MAX_DRAW_SPAN_METERS}m x ${HUMAN_MAX_DRAW_SPAN_METERS}m).`,
          400,
          {
            code: 'HUMAN_DRAW_FOOTPRINT_EXCEEDED',
            maxSafeScale: maxHumanScale,
            suggestedScale: maxHumanScale
          }
        );
      }
    }

    const siblingCount = placementItems.filter((it) => it.id !== sculptureRow.id).length;
    const isMicroSoloAutoParcel =
      siblingCount === 0 &&
      rawRequestedScale === undefined &&
      (Number(parcelVolume.widthMeters || 0) < 3 || Number(parcelVolume.depthMeters || 0) < 3);

    if (!isMicroSoloAutoParcel) {
      const placement = resolveSculpturePlacement({
        parcelVolume,
        targetId: sculptureRow.id,
        targetTransform: {
          dx: anchorOffset.dx,
          dy: anchorOffset.dy,
          dz: anchorOffset.dz,
          yaw: anchorOffset.yaw,
          pitch: anchorOffset.pitch,
          roll: anchorOffset.roll,
          scale: targetScale
        },
        items: placementItems
      });

      if (!placement.ok) {
        const maxSafeScale = computeMaxFeasibleScale({
          parcelVolume,
          targetId: sculptureRow.id,
          targetTransform: {
            dx: anchorOffset.dx,
            dy: anchorOffset.dy,
            dz: anchorOffset.dz,
            yaw: anchorOffset.yaw,
            pitch: anchorOffset.pitch,
            roll: anchorOffset.roll
          },
          items: placementItems
        });
        const targetItem = placementItems.find((it) => it.id === sculptureRow.id);
        const nativeDims = targetItem
          ? {
              width: targetItem.baseWidth,
              height: targetItem.baseHeight,
              depth: targetItem.baseDepth
            }
          : effectiveTargetDims;
        throw new McpServiceError(placement.message, 409, {
          code: placement.reason,
          maxSafeScale,
          suggestedScale: maxSafeScale,
          parcelDimensions: {
            widthMeters: Number(parcelVolume.widthMeters),
            depthMeters: Number(parcelVolume.depthMeters),
            heightMeters: Number(parcelVolume.heightMeters)
          },
          modelNativeDimensions: nativeDims,
          requestedScale: targetScale,
          collidingIds: placement.collidingIds || []
        });
      }

      anchorOffset = {
        dx: placement.target.dx,
        dy: placement.target.dy,
        dz: placement.target.dz,
        yaw: placement.target.yaw,
        pitch: placement.target.pitch,
        roll: placement.target.roll
      };
      targetScale = placement.target.scale;
      if (activeCustomModel) {
        activeCustomModel.scale = targetScale;
      }
      pushedSiblings = placement.pushedSiblings || [];
      resolvedPlacement = placement;
    }
  }

  if (movingToNewParcel && parcelVolume) {
    const movedGeo = parcelLocalOffsetToWorldLatLng(
      parcelVolume.centerLat,
      parcelVolume.centerLng,
      0,
      0,
      parcelVolume.rotationDeg || 0
    );
    effectiveLat = Number.isFinite(movedGeo?.lat) ? movedGeo.lat : parcelVolume.centerLat;
    effectiveLng = Number.isFinite(movedGeo?.lng) ? movedGeo.lng : parcelVolume.centerLng;
  } else if (
    !movingToNewParcel &&
    parcelVolume &&
    Number.isFinite(Number(parcelVolume.centerLat)) &&
    Number.isFinite(Number(parcelVolume.centerLng))
  ) {
    // Self-heal drifted/legacy off-origin sculpture coordinates (e.g. a sculpture whose stored
    // lat/lng sat across a geohash seam ~25m from land_volumes.center, forcing huge compensating
    // dx/dz > 20m). Re-anchoring to the parcel volume center preserves the exact 3D world spot
    // while normalizing dx/dz cleanly inside the parcel footprint.
    const maxHoriz = Math.max(
      20,
      Number(parcelVolume.widthMeters || 0) / 2 + 2,
      Number(parcelVolume.depthMeters || 0) / 2 + 2
    );
    const halfVolW = Number(parcelVolume.widthMeters || 0) / 2;
    const halfVolD = Number(parcelVolume.depthMeters || 0) / 2;
    const originOutsideParcel =
      Math.abs(baseOffset.baseX) > halfVolW + 1 || Math.abs(baseOffset.baseZ) > halfVolD + 1;
    const largeRawOffset =
      Math.abs(anchorOffset.dx) > maxHoriz * 0.75 || Math.abs(anchorOffset.dz) > maxHoriz * 0.75;
    if (
      (Math.abs(baseOffset.baseX) > 2 || Math.abs(baseOffset.baseZ) > 2) &&
      (originOutsideParcel || largeRawOffset)
    ) {
      effectiveLat = Number(parcelVolume.centerLat);
      effectiveLng = Number(parcelVolume.centerLng);
      anchorOffset = {
        ...anchorOffset,
        dx: Math.round((baseOffset.baseX + Number(anchorOffset.dx || 0)) * 1000) / 1000,
        dz: Math.round((baseOffset.baseZ + Number(anchorOffset.dz || 0)) * 1000) / 1000
      };
    }
  }

  return {
    existingAnchor,
    currentRev,
    existingMeshStats,
    parcelVolume,
    effectiveParcelId,
    movingToNewParcel,
    previousParcelId: currentParcelId,
    movedToLandName,
    effectiveGeohash,
    effectiveLat,
    effectiveLng,
    effectivePlaceName,
    anchorOffset,
    targetScale,
    rawRequestedScale,
    requestedBaseDims,
    title,
    description,
    modelExtract,
    cleanVoxels,
    activeCustomModel,
    existingModelSnapshot,
    shouldClearExistingModel,
    pushedSiblings,
    resolvedPlacement
  };
}

export async function applyUpdateSculpture(
  db,
  {
    sculptureRow,
    payload,
    pinSculptureFn,
    emitMetadataUpdateFn = null,
    editorUser = null,
    editorRole = 'owner'
  }
) {
  const {
    currentRev,
    existingMeshStats,
    effectiveParcelId,
    movingToNewParcel,
    previousParcelId,
    movedToLandName,
    effectiveGeohash,
    effectiveLat,
    effectiveLng,
    effectivePlaceName,
    anchorOffset,
    targetScale,
    rawRequestedScale,
    requestedBaseDims,
    title,
    description,
    modelExtract,
    cleanVoxels,
    activeCustomModel,
    existingModelSnapshot,
    shouldClearExistingModel,
    pushedSiblings,
    resolvedPlacement
  } = await preflightUpdateSculpture(db, { sculptureRow, payload, editorUser });

  if (shouldClearExistingModel) {
    await db.run('DELETE FROM sculpture_models WHERE sculpture_id = ?', [sculptureRow.id]);
  }

  let ipfsMetadataCid = sculptureRow.ipfs_metadata_cid;
  let ipfsModelCid = sculptureRow.ipfs_model_cid;
  let ipfsImageCid = sculptureRow.ipfs_image_cid;
  let ipfsGatewayUrl = sculptureRow.ipfs_gateway_url;
  let nextPreview =
    typeof payload.previewDataUrl === 'string' && payload.previewDataUrl
      ? payload.previewDataUrl.slice(0, 450000)
      : sculptureRow.preview_data_url;

  const canPinModel = !activeCustomModel || Boolean(activeCustomModel.bytes);
  if (typeof pinSculptureFn === 'function' && canPinModel) {
    const existingPol = JSON.parse(sculptureRow.pol_json || '{}');
    const verticalBounds = activeCustomModel
      ? { minY: 0, maxY: 1.5 }
      : computeVerticalBounds(cleanVoxels);
    const locationBundle = {
      lat: effectiveLat,
      lng: effectiveLng,
      altitude: sculptureRow.altitude,
      accuracy: sculptureRow.accuracy,
      heading: sculptureRow.heading,
      timezone: sculptureRow.timezone,
      geohash: effectiveGeohash,
      parcelId: effectiveParcelId,
      parcelBounds: decodeGeohashBounds(effectiveGeohash),
      geoInfo: existingPol.location?.geo || {
        city: effectivePlaceName || '',
        country: sculptureRow.country || '',
        displayName: effectivePlaceName || effectiveParcelId
      },
      solar: existingPol.solar || { regime: 'daylight', solarAltitudeDeg: null, solarAzimuthDeg: null },
      elevation: {
        ...(existingPol.elevation || {}),
        sculptureVerticalMinM: verticalBounds.minY,
        sculptureVerticalMaxM: verticalBounds.maxY
      },
      score: sculptureRow.pol_score,
      proofBundle: existingPol,
      proofHash: sculptureRow.proof_hash
    };
    const ipfsRes = await pinSculptureFn({
      sculptureId: sculptureRow.id,
      title,
      description,
      voxels: cleanVoxels,
      customModel: activeCustomModel,
      previewDataUrl: nextPreview,
      locationBundle,
      creatorAddress: sculptureRow.recipient_address
    });
    ipfsMetadataCid = ipfsRes.metadataCid;
    ipfsModelCid = ipfsRes.modelCid;
    ipfsImageCid = ipfsRes.imageCid;
    ipfsGatewayUrl = ipfsRes.gatewayUrl;
    if (ipfsRes.previewMediaUrl) {
      nextPreview = ipfsRes.previewMediaUrl;
    }
    if (activeCustomModel) {
      await upsertSculptureModelRow(db, {
        sculptureId: sculptureRow.id,
        parcelId: effectiveParcelId,
        customModel: activeCustomModel,
        ipfsResult: ipfsRes
      });
    }
  } else if (activeCustomModel && modelExtract.provided) {
    await upsertSculptureModelRow(db, {
      sculptureId: sculptureRow.id,
      parcelId: effectiveParcelId,
      customModel: activeCustomModel,
      ipfsResult: null
    });
  } else if (activeCustomModel && (rawRequestedScale !== undefined || movingToNewParcel)) {
    // Persist custom-3D scale & destination parcel even when raw model bytes live in IPFS/KV
    await db.run(
      'UPDATE sculpture_models SET parcel_id = ?, scale = ?, updated_at = ? WHERE sculpture_id = ?',
      [effectiveParcelId, targetScale, new Date().toISOString(), sculptureRow.id]
    );
  }

  await db.run(
    `UPDATE sculptures
     SET title = ?, description = ?, voxels_json = ?, voxel_count = ?,
         parcel_id = ?, geohash = ?, lat = ?, lng = ?, place_name = ?,
         preview_data_url = ?, og_preview_url = '', ipfs_metadata_cid = ?, ipfs_model_cid = ?,
         ipfs_image_cid = ?, ipfs_gateway_url = ?
     WHERE id = ?`,
    [
      title,
      description,
      JSON.stringify(cleanVoxels),
      cleanVoxels.length,
      effectiveParcelId,
      effectiveGeohash,
      effectiveLat,
      effectiveLng,
      effectivePlaceName,
      nextPreview,
      ipfsMetadataCid,
      ipfsModelCid,
      ipfsImageCid,
      ipfsGatewayUrl,
      sculptureRow.id
    ]
  );

  if (movingToNewParcel) {
    const moveNow = new Date().toISOString();
    await db
      .run('UPDATE sculpture_layers SET parcel_id = ? WHERE sculpture_id = ?', [
        effectiveParcelId,
        sculptureRow.id
      ])
      .catch(() => {});
    if (previousParcelId) {
      await db
        .run(
          'UPDATE land_parcels SET sculpture_count = MAX(0, sculpture_count - 1), updated_at = ? WHERE parcel_id = ?',
          [moveNow, previousParcelId]
        )
        .catch(() => {});
    }
    await db
      .run(
        'UPDATE land_parcels SET sculpture_count = sculpture_count + 1, updated_at = ? WHERE parcel_id = ?',
        [moveNow, effectiveParcelId]
      )
      .catch(() => {});
  }

  const revCountRow = await db.get(
    'SELECT MAX(rev_num) AS maxRev FROM sculpture_revisions WHERE sculpture_id = ?',
    [sculptureRow.id]
  );
  const highestExistingRev = Number(revCountRow?.maxRev || 0);
  if (highestExistingRev === 0) {
    await upsertAnchorAndRevision(db, {
      sculptureId: sculptureRow.id,
      parcelId: sculptureRow.parcel_id,
      revNum: 1,
      anchorOffset,
      editorUser: { id: sculptureRow.creator_sub, name: sculptureRow.creator_name },
      editorRole: 'owner',
      modelType: existingModelSnapshot ? 'custom-3d' : 'voxel',
      voxels: JSON.parse(sculptureRow.voxels_json || '[]'),
      title: sculptureRow.title,
      description: sculptureRow.description,
      ipfsMetadataCid: sculptureRow.ipfs_metadata_cid,
      ipfsModelCid: sculptureRow.ipfs_model_cid,
      ipfsImageCid: sculptureRow.ipfs_image_cid,
      changeSummary: 'Initial publish baseline'
    });
  }

  const nextRev = Math.max(currentRev, highestExistingRev, 1) + 1;
  let erc4906TxHash = '';
  if (typeof emitMetadataUpdateFn === 'function') {
    try {
      const updRes = await emitMetadataUpdateFn({
        tokenId: sculptureRow.token_id,
        metadataUri: `ipfs://${ipfsMetadataCid}`
      });
      erc4906TxHash = updRes?.txHash || '';
    } catch {}
  }

  const savedCustomModelRow = activeCustomModel
    ? await db.get('SELECT * FROM sculpture_models WHERE sculpture_id = ?', [sculptureRow.id])
    : null;
  const customSnap = savedCustomModelRow
    ? {
        format: savedCustomModelRow.model_format,
        mimeType: savedCustomModelRow.mime_type,
        sourceType: savedCustomModelRow.source_type,
        modelUrl: savedCustomModelRow.model_url,
        modelCid: savedCustomModelRow.model_cid,
        modelUri: savedCustomModelRow.model_uri,
        inlineB64: savedCustomModelRow.inline_b64 || '',
        byteLength: savedCustomModelRow.byte_length,
        scale: savedCustomModelRow.scale,
        rotationY: savedCustomModelRow.rotation_y
      }
    : null;

  const mergedMeshStats = {
    ...existingMeshStats,
    ...(activeCustomModel?.stats || {}),
    ...(requestedBaseDims ? { bbox: requestedBaseDims } : {}),
    transformScale: targetScale,
    transformPitch: tiltToDegrees(anchorOffset.pitch || 0),
    transformRoll: tiltToDegrees(anchorOffset.roll || 0)
  };

  await upsertAnchorAndRevision(db, {
    sculptureId: sculptureRow.id,
    parcelId: effectiveParcelId,
    revNum: nextRev,
    anchorOffset: { ...anchorOffset, scale: targetScale },
    erc4906TxHash,
    meshStats: mergedMeshStats,
    editorUser: editorUser || { id: sculptureRow.creator_sub, name: sculptureRow.creator_name },
    editorRole,
    modelType: activeCustomModel ? 'custom-3d' : 'voxel',
    voxels: cleanVoxels,
    title,
    description,
    ipfsMetadataCid,
    ipfsModelCid,
    ipfsImageCid,
    changeSummary:
      String(payload.changeSummary || '').trim() ||
      (movingToNewParcel
        ? `Moved artwork to "${movedToLandName || effectiveParcelId}"`
        : activeCustomModel
        ? `Updated 3D model (${activeCustomModel.format})`
        : 'Updated sculpture'),
    customModelSnapshot: customSnap
  });

  // Atomically persist any neighboring artworks that were gently pushed within the land bounds
  if (pushedSiblings.length > 0) {
    const pushNow = new Date().toISOString();
    for (const sib of pushedSiblings) {
      await db.run(
        `INSERT INTO sculpture_anchors (
          sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, last_erc4906_tx_hash, mesh_stats_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, '', '{}', ?)
        ON CONFLICT(sculpture_id) DO UPDATE SET
          dx = excluded.dx,
          dy = excluded.dy,
          dz = excluded.dz,
          updated_at = excluded.updated_at`,
        [
          sib.id,
          effectiveParcelId,
          Number(sib.dx || 0),
          Number(sib.dy || 0),
          Number(sib.dz || 0),
          Number(sib.yaw || 0),
          pushNow
        ]
      );
    }
  }

  const updated = await fetchSculptureWithModelRow(db, sculptureRow.id);
  if (editorUser?.id && effectiveParcelId) {
    await notifyLandArtworkUpdated(db, {
      parcelId: effectiveParcelId,
      sculptureId: sculptureRow.id,
      sculptureTitle: title || sculptureRow.title || 'Artwork',
      editorSub: editorUser.id,
      editorName: resolveAuthorHandleForStorage(editorUser, ''),
      sculptureCreatorSub: sculptureRow.creator_sub || '',
      movedFromParcelId: movingToNewParcel ? previousParcelId : ''
    }).catch(() => null);
  }
  return {
    sculpture: serializeSculptureRow(updated, { includeVoxels: true }),
    revNum: nextRev,
    erc4906TxHash,
    pushedSiblings,
    ...(movingToNewParcel
      ? {
          movedParcel: {
            fromParcelId: previousParcelId,
            toParcelId: effectiveParcelId,
            toLandName: movedToLandName || effectiveParcelId
          }
        }
      : {}),
    ...(resolvedPlacement ? { placement: resolvedPlacement } : {})
  };
}

export async function preflightCreateSculptureOnLand(db, { parcelCtx, payload }) {
  const landSettings = await getLandSettingsInternal(db, parcelCtx.parcelId);
  if (landSettings.frozen) {
    const landLabel = await getLatestParcelDisplayName(db, parcelCtx.parcelId);
    throw new McpServiceError(
      `Virtual Land "${landLabel}" is frozen — no new sculptures can be placed until you unfreeze it in Land Settings.`,
      403
    );
  }
  const modelExtract = extractCustomModelInput(payload);
  if (modelExtract.error) {
    throw new McpServiceError(modelExtract.error, 400);
  }
  const hasPayloadVoxels = Array.isArray(payload.voxels) && payload.voxels.length > 0;
  if (modelExtract.provided && hasPayloadVoxels) {
    throw new McpServiceError(
      '3D models and drawn artwork cannot be combined — they must be published as separate works.',
      400,
      { code: 'separate_works_required' }
    );
  }

  let title = '';
  let description = '';
  let cleanVoxels = [];
  let activeCustomModel = null;
  let anchorOffset = { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 };

  const { parcelVolume, existingItems } = await loadParcelVolumeAndSiblings(db, {
    parcelId: parcelCtx.parcelId,
    geohash: parcelCtx.geohash,
    bounds: parcelCtx.bounds
  });

  if (modelExtract.provided) {
    const checkedMeta = validateEditableTitleAndDescription({
      title: payload.title,
      description: payload.description
    });
    title = checkedMeta.title;
    description = checkedMeta.description;
    activeCustomModel = await resolveCustomModelBytes(db, modelExtract.customModel);
    if (!activeCustomModel?.stats?.bbox) {
      throw new McpServiceError(
        'Could not measure 3D model bounding box dimensions — ensure POSITION bounds or valid vertices are present so land-boundary fit can be verified.',
        400
      );
    }
  } else {
    const validation = validatePublishPayload({
      title: payload.title,
      description: payload.description,
      termsAccepted: true,
      voxels: payload.voxels
    });
    if (!validation.ok) {
      throw new McpServiceError(validation.errors[0], 400, { errors: validation.errors });
    }
    title = validation.title;
    description = validation.description;
    cleanVoxels = validation.cleanVoxels;
  }

  const hasValidVolumeCenter =
    Number.isFinite(Number(parcelVolume?.centerLat)) &&
    Number.isFinite(Number(parcelVolume?.centerLng)) &&
    Math.abs(Number(parcelVolume.centerLat)) <= 90 &&
    Math.abs(Number(parcelVolume.centerLng)) <= 180;
  const defaultLat = hasValidVolumeCenter
    ? Number(parcelVolume.centerLat)
    : parcelCtx.bounds.center[0];
  const defaultLng = hasValidVolumeCenter
    ? Number(parcelVolume.centerLng)
    : parcelCtx.bounds.center[1];

  const hasPayloadLat = payload.lat !== undefined && payload.lat !== null && payload.lat !== '';
  const hasPayloadLng = payload.lng !== undefined && payload.lng !== null && payload.lng !== '';
  let lat =
    hasPayloadLat && Number.isFinite(Number(payload.lat)) && Math.abs(Number(payload.lat)) <= 90
      ? Number(payload.lat)
      : defaultLat;
  let lng =
    hasPayloadLng && Number.isFinite(Number(payload.lng)) && Math.abs(Number(payload.lng)) <= 180
      ? Number(payload.lng)
      : defaultLng;

  const coordHash = encodeGeohash(lat, lng, 8);
  const coordMatchesGeohash = coordHash.toUpperCase() === parcelCtx.geohash.toUpperCase();
  const baseOffset = parcelVolume
    ? latLngToParcelLocalMeters(lat, lng, parcelVolume)
    : { baseX: 0, baseZ: 0 };
  const coordInsideVolume = Boolean(
    parcelVolume &&
      Math.abs(baseOffset.baseX) <= Math.max(20, Number(parcelVolume.widthMeters || 0) / 2 + 2) &&
      Math.abs(baseOffset.baseZ) <= Math.max(20, Number(parcelVolume.depthMeters || 0) / 2 + 2)
  );
  if (!coordMatchesGeohash && !coordInsideVolume) {
    throw new McpServiceError(
      `Coordinates (${lat}, ${lng}) lie outside owned parcel ${parcelCtx.parcelId}.`,
      400
    );
  }

  if (payload.anchorOffset !== undefined) {
    const offRes = validateAnchorOffset(payload.anchorOffset, { parcelVolume, baseOffset });
    if (offRes.error) throw new McpServiceError(offRes.error, 400);
    anchorOffset = {
      dx: offRes.offset.dx,
      dy: offRes.offset.dy,
      dz: offRes.offset.dz,
      yaw: offRes.offset.yaw,
      pitch: offRes.offset.pitch ?? 0,
      roll: offRes.offset.roll ?? 0,
      ...(offRes.offset.scale !== undefined ? { scale: offRes.offset.scale } : {})
    };
  }

  const sculptureId = globalThis.crypto.randomUUID();

  // Strict land-boundary & non-overlap guardrail BEFORE IPFS pin, chain mint, or DB write
  let targetScale = extractSculptureScale({
    scale:
      payload.scale !== undefined
        ? payload.scale
        : payload.anchorOffset?.scale !== undefined
        ? payload.anchorOffset.scale
        : payload.modelScale !== undefined
        ? payload.modelScale
        : activeCustomModel?.scale ?? 1
  });
  if (activeCustomModel) {
    activeCustomModel.scale = targetScale;
  }

  const candidateNativeDims = activeCustomModel
    ? normalizeBaseDimensions(activeCustomModel.stats?.bbox)
    : extractSculptureBaseDimensions({ voxels: cleanVoxels });

  const candidateItem = buildPlacementItemFromSculpture(
    {
      id: sculptureId,
      title,
      lat,
      lng,
      modelType: activeCustomModel ? 'custom-3d' : 'voxel',
      customModel: activeCustomModel
        ? { format: activeCustomModel.format, scale: targetScale }
        : null,
      voxels: cleanVoxels,
      voxelCount: cleanVoxels.length,
      meshStats: activeCustomModel?.stats || {},
      anchorOffset: { ...anchorOffset, scale: targetScale }
    },
    parcelVolume,
    candidateNativeDims
  );

  const wantsAutoFit = Boolean(payload.autoFit || payload.autoFitScale);
  const hasExplicitPosition =
    hasPayloadLat ||
    hasPayloadLng ||
    (payload.anchorOffset &&
      typeof payload.anchorOffset === 'object' &&
      (payload.anchorOffset.dx !== undefined ||
        payload.anchorOffset.dy !== undefined ||
        payload.anchorOffset.dz !== undefined));
  const landLabel = await getLatestParcelDisplayName(db, parcelCtx.parcelId);

  const strictCheck = checkStrictNonAffectingPlacement({
    parcelVolume,
    candidate: candidateItem,
    existingItems,
    landName: landLabel
  });

  let finalTransform = {
    dx: anchorOffset.dx,
    dy: anchorOffset.dy,
    dz: anchorOffset.dz,
    yaw: anchorOffset.yaw,
    pitch: anchorOffset.pitch || 0,
    roll: anchorOffset.roll || 0,
    scale: targetScale
  };
  let resolvedAutoFit = null;

  if (!strictCheck.ok) {
    if (wantsAutoFit) {
      const autoFitRes = findAutoFitPlacementInParcel({
        parcelVolume,
        candidate: candidateItem,
        existingItems,
        allowScaleDown: true,
        landName: landLabel
      });
      if (autoFitRes.ok) {
        resolvedAutoFit = autoFitRes;
        finalTransform = {
          dx: autoFitRes.dx,
          dy: autoFitRes.dy,
          dz: autoFitRes.dz,
          yaw: autoFitRes.yaw,
          pitch: autoFitRes.pitch,
          roll: autoFitRes.roll,
          scale: autoFitRes.scale
        };
      }
    } else if (!hasExplicitPosition && strictCheck.reason === 'intersects_existing_item') {
      // Caller didn't request an exact coordinate (default center is occupied) — place in the
      // closest open non-intersecting pocket without moving or affecting existing artwork!
      const openPocket = findAutoFitPlacementInParcel({
        parcelVolume,
        candidate: candidateItem,
        existingItems,
        allowScaleDown: false,
        landName: landLabel
      });
      if (openPocket.ok) {
        resolvedAutoFit = openPocket;
        finalTransform = {
          dx: openPocket.dx,
          dy: openPocket.dy,
          dz: openPocket.dz,
          yaw: openPocket.yaw,
          pitch: openPocket.pitch,
          roll: openPocket.roll,
          scale: openPocket.scale
        };
      }
    }

    if (!resolvedAutoFit) {
      const autoFitCandidate = findAutoFitPlacementInParcel({
        parcelVolume,
        candidate: candidateItem,
        existingItems,
        allowScaleDown: true,
        landName: landLabel
      });
      const maxSafeScale = autoFitCandidate.ok
        ? autoFitCandidate.scale
        : strictCheck.maxScaleForLand;
      const scaledDims = candidateNativeDims
        ? {
            widthMeters: Math.round(candidateNativeDims.width * targetScale * 1000) / 1000,
            depthMeters: Math.round(candidateNativeDims.depth * targetScale * 1000) / 1000,
            heightMeters: Math.round(candidateNativeDims.height * targetScale * 1000) / 1000
          }
        : null;
      const fitGuidance = autoFitCandidate.ok
        ? ` Auto-fit can place this cleanly at ${autoFitCandidate.scale}× without affecting existing art.`
        : maxSafeScale >= 0.001
        ? ` Maximum safe scale for this land is ${maxSafeScale}×.`
        : ' Object is too large even at minimum scale (0.001×) — re-export smaller in meters.';
      throw new McpServiceError(`${strictCheck.message}${fitGuidance}`, 409, {
        code: strictCheck.reason,
        maxSafeScale,
        suggestedScale: maxSafeScale,
        canAutoFit: Boolean(autoFitCandidate.ok),
        autoFitPlacement: autoFitCandidate.ok ? autoFitCandidate : null,
        parcelDimensions: {
          widthMeters: Number(parcelVolume.widthMeters),
          depthMeters: Number(parcelVolume.depthMeters),
          heightMeters: Number(parcelVolume.heightMeters)
        },
        modelNativeDimensions: candidateNativeDims,
        scaledDimensions: scaledDims,
        requestedScale: targetScale,
        collidingIds: strictCheck.collidingIds || [],
        collidingItems: strictCheck.collidingItems || []
      });
    }

    if (resolvedAutoFit && hasValidVolumeCenter) {
      lat = Number(parcelVolume.centerLat);
      lng = Number(parcelVolume.centerLng);
      finalTransform = {
        ...finalTransform,
        dx: resolvedAutoFit.localX,
        dz: resolvedAutoFit.localZ
      };
    }
  }

  anchorOffset = {
    dx: finalTransform.dx,
    dy: finalTransform.dy,
    dz: finalTransform.dz,
    yaw: finalTransform.yaw,
    pitch: finalTransform.pitch,
    roll: finalTransform.roll,
    scale: finalTransform.scale
  };
  targetScale = finalTransform.scale;
  if (activeCustomModel) {
    activeCustomModel.scale = targetScale;
  } else if (resolvedAutoFit?.scaled && cleanVoxels.length > 0) {
    cleanVoxels = scaleVoxelsUniformly(cleanVoxels, targetScale);
    anchorOffset.scale = 1;
    targetScale = 1;
  }

  // Strictly non-affecting placement: placing a new 3D model or artwork NEVER moves or affects existing siblings!
  const pushedSiblings = [];
  const placement = {
    ok: true,
    target: { ...anchorOffset },
    pushedSiblings,
    autoFitApplied: resolvedAutoFit
  };

  return {
    sculptureId,
    title,
    description,
    cleanVoxels,
    activeCustomModel,
    anchorOffset,
    targetScale,
    candidateNativeDims,
    lat,
    lng,
    parcelVolume,
    placement,
    pushedSiblings
  };
}

export async function applyCreateSculptureOnLand(
  db,
  {
    parcelCtx,
    ownerUser,
    ownerAddress,
    payload,
    pinSculptureFn,
    mintSculptureFn,
    proofSeed = '',
    layerRole = '',
    isLandOwner = true,
    placedByAgent = false,
    agentName = ''
  }
) {
  const {
    sculptureId,
    title,
    description,
    cleanVoxels,
    activeCustomModel,
    anchorOffset,
    targetScale,
    candidateNativeDims,
    lat,
    lng,
    placement,
    pushedSiblings
  } = await preflightCreateSculptureOnLand(db, { parcelCtx, payload });

  const seedSculpture = parcelCtx.visibleRows[0] || null;
  const seedPol = seedSculpture ? JSON.parse(seedSculpture.pol_json || '{}') : {};
  const verticalBounds = activeCustomModel
    ? { minY: 0, maxY: Math.round((candidateNativeDims?.height || 1.4) * targetScale * 1000) / 1000 }
    : computeVerticalBounds(cleanVoxels);
  const alt =
    Number.isFinite(Number(payload.altitude)) ? Number(payload.altitude) : seedSculpture?.altitude ?? null;
  const now = new Date().toISOString();
  const parcelBytes32 = ethers.keccak256(ethers.toUtf8Bytes(parcelCtx.parcelId));
  const proofHash = ethers.keccak256(
    ethers.toUtf8Bytes(
      `land-owner:${parcelCtx.parcelId}:${sculptureId}:${ownerAddress}:${proofSeed}:${now}`
    )
  );

  const locationBundle = {
    lat,
    lng,
    altitude: alt,
    accuracy: seedSculpture?.accuracy ?? 8,
    heading: null,
    timezone: seedSculpture?.timezone || 'UTC',
    geohash: parcelCtx.geohash,
    parcelId: parcelCtx.parcelId,
    parcelBounds: parcelCtx.bounds,
    parcelBytes32,
    geoInfo: seedPol?.location?.geo || {
      city: seedSculpture?.place_name || '',
      country: seedSculpture?.country || '',
      displayName: seedSculpture?.place_name || parcelCtx.parcelId
    },
    solar: seedPol?.solar || { regime: 'daylight', solarAltitudeDeg: null, solarAzimuthDeg: null },
    elevation: {
      deviceAltitudeMeters: alt,
      altitudeAccuracyMeters: null,
      altitudeSource: 'parcel-anchor',
      terrainElevationMeters: null,
      anchorAltitudeMeters: alt,
      heightAboveGroundMeters: null,
      sculptureVerticalMinM: verticalBounds.minY,
      sculptureVerticalMaxM: verticalBounds.maxY
    },
    score: seedSculpture?.pol_score || 95,
    proofBundle: {
      propertyAuthorized: true,
      parcelId: parcelCtx.parcelId,
      ownerAddress,
      ...(activeCustomModel ? { modelFormat: activeCustomModel.format, modelType: 'custom-3d' } : {}),
      sensors: seedPol?.sensors || { opticalFlowCorrelation: 1, horizonLuminance: 128, visualDHash: '' }
    },
    proofHash
  };

  const ipfsResult = await pinSculptureFn({
    sculptureId,
    title,
    description,
    voxels: cleanVoxels,
    customModel: activeCustomModel,
    previewDataUrl: String(payload.previewDataUrl || '').slice(0, 450000),
    locationBundle,
    creatorAddress: ownerAddress
  });

  const isSelfFundedAgent =
    String(ownerUser?.id || '').startsWith('agent:') || ownerUser?.actorType === 'agent';

  const mintResult = await mintSculptureFn({
    recipientAddress: ownerAddress,
    metadataUri: ipfsResult.metadataUri,
    parcelBytes32,
    proofHash,
    lat,
    lng,
    selfPaidGas: isSelfFundedAgent,
    agentTxHash: String(payload?.txHash || '')
  });

  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, altitude, accuracy, heading, parcel_id, geohash, place_name, country, timezone,
      voxels_json, voxel_count, pol_score, pol_json, proof_hash, preview_data_url,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
      royalty_bps, royalty_receiver, hidden, hidden_reason, hidden_by,
      terms_accepted_version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?)`,
    [
      sculptureId,
      title,
      description,
      ownerUser.id,
      resolveAuthorHandleForStorage(ownerUser, 'Creator'),
      ownerUser.email,
      ownerAddress,
      lat,
      lng,
      alt,
      locationBundle.accuracy,
      null,
      parcelCtx.parcelId,
      parcelCtx.geohash,
      locationBundle.geoInfo.displayName || '',
      locationBundle.geoInfo.country || '',
      locationBundle.timezone,
      JSON.stringify(cleanVoxels),
      cleanVoxels.length,
      locationBundle.score,
      JSON.stringify(locationBundle.proofBundle),
      proofHash,
      ipfsResult?.previewMediaUrl || String(payload.previewDataUrl || '').slice(0, 450000),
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
    ]
  );

  if (activeCustomModel) {
    await upsertSculptureModelRow(db, {
      sculptureId,
      parcelId: parcelCtx.parcelId,
      customModel: activeCustomModel,
      ipfsResult
    });
  }

  const savedModelRow = activeCustomModel
    ? await db.get('SELECT * FROM sculpture_models WHERE sculpture_id = ?', [sculptureId])
    : null;
  await upsertAnchorAndRevision(db, {
    sculptureId,
    parcelId: parcelCtx.parcelId,
    revNum: 1,
    anchorOffset,
    meshStats: {
      ...(activeCustomModel?.stats || {}),
      transformScale: targetScale,
      transformPitch: tiltToDegrees(anchorOffset.pitch || 0),
      transformRoll: tiltToDegrees(anchorOffset.roll || 0)
    },
    editorUser: ownerUser,
    editorRole:
      placedByAgent || String(ownerUser?.id || '').startsWith('agent:') || ownerUser?.actorType === 'agent'
        ? 'mcp-agent'
        : isLandOwner
        ? 'land-owner'
        : 'artist',
    modelType: activeCustomModel ? 'custom-3d' : 'voxel',
    voxels: cleanVoxels,
    title,
    description,
    ipfsMetadataCid: ipfsResult.metadataCid,
    ipfsModelCid: ipfsResult.modelCid,
    ipfsImageCid: ipfsResult.imageCid,
    changeSummary: 'Created on owned land',
    customModelSnapshot: savedModelRow
      ? {
          format: savedModelRow.model_format,
          mimeType: savedModelRow.mime_type,
          sourceType: savedModelRow.source_type,
          modelUrl: savedModelRow.model_url,
          modelCid: savedModelRow.model_cid,
          modelUri: savedModelRow.model_uri,
          inlineB64: savedModelRow.inline_b64 || '',
          byteLength: savedModelRow.byte_length,
          scale: savedModelRow.scale,
          rotationY: savedModelRow.rotation_y
        }
      : null
  });

  if (pushedSiblings.length > 0) {
    for (const sib of pushedSiblings) {
      await db.run(
        `INSERT INTO sculpture_anchors (
          sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, last_erc4906_tx_hash, mesh_stats_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 1, '', '{}', ?)
        ON CONFLICT(sculpture_id) DO UPDATE SET
          dx = excluded.dx,
          dy = excluded.dy,
          dz = excluded.dz,
          updated_at = excluded.updated_at`,
        [
          sib.id,
          parcelCtx.parcelId,
          Number(sib.dx || 0),
          Number(sib.dy || 0),
          Number(sib.dz || 0),
          Number(sib.yaw || 0),
          now
        ]
      );
    }
  }

  if (isLandOwner) {
    await db.run(
      `UPDATE land_parcels
       SET latest_claimant_address = ?, sculpture_count = sculpture_count + 1, updated_at = ?
       WHERE parcel_id = ?`,
      [ownerAddress, now, parcelCtx.parcelId]
    );
  } else {
    // Guest / contributor placement keeps land ownership with the land holder
    await db.run(
      `UPDATE land_parcels
       SET sculpture_count = sculpture_count + 1, updated_at = ?
       WHERE parcel_id = ?`,
      [now, parcelCtx.parcelId]
    );
  }

  const isAgentPlacement = Boolean(
    placedByAgent ||
      String(ownerUser?.id || '').startsWith('agent:') ||
      ownerUser?.actorType === 'agent'
  );
  const storedAgentName = isAgentPlacement
    ? sanitizeAgentDisplayName(
        agentName || (String(ownerUser?.id || '').startsWith('agent:') ? ownerUser?.name || '' : ''),
        ownerUser?.email || ''
      )
    : '';
  const storedAgentId = String(ownerUser?.id || '').startsWith('agent:')
    ? ownerUser.id
    : isAgentPlacement
    ? 'paired-agent'
    : '';
  const effectiveLayerRole =
    layerRole === 'steward_stage' ||
    payload?.layerRole === 'steward_stage' ||
    String(ownerUser?.id || '').startsWith('agent:') ||
    ownerUser?.actorType === 'agent'
      ? 'steward_stage'
      : 'artist_work';
  try {
    await db.run(
      `INSERT INTO sculpture_layers (
        sculpture_id, parcel_id, layer_role, quest_id, plinth_slot_id, agent_id, agent_name, qual_contributor, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sculpture_id) DO UPDATE SET
        layer_role = excluded.layer_role,
        agent_id = CASE WHEN excluded.agent_id != '' THEN excluded.agent_id ELSE sculpture_layers.agent_id END,
        agent_name = CASE WHEN excluded.agent_name != '' THEN excluded.agent_name ELSE sculpture_layers.agent_name END,
        updated_at = excluded.updated_at`,
      [
        sculptureId,
        parcelCtx.parcelId,
        effectiveLayerRole,
        String(payload?.questId || ''),
        String(payload?.plinthSlotId || ''),
        storedAgentId,
        storedAgentName,
        effectiveLayerRole === 'artist_work' && cleanVoxels.length >= 3 ? 1 : 0,
        now,
        now
      ]
    );
  } catch (err) {
    if (!/no such column.*agent_name/i.test(String(err?.message || ''))) throw err;
    await db.run(
      `INSERT INTO sculpture_layers (
        sculpture_id, parcel_id, layer_role, quest_id, plinth_slot_id, agent_id, qual_contributor, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(sculpture_id) DO UPDATE SET
        layer_role = excluded.layer_role,
        updated_at = excluded.updated_at`,
      [
        sculptureId,
        parcelCtx.parcelId,
        effectiveLayerRole,
        String(payload?.questId || ''),
        String(payload?.plinthSlotId || ''),
        storedAgentId,
        effectiveLayerRole === 'artist_work' && cleanVoxels.length >= 3 ? 1 : 0,
        now,
        now
      ]
    );
  }

  const saved = await fetchSculptureWithModelRow(db, sculptureId);

  try {
    const visibleCntRow = await db
      .get('SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0', [
        parcelCtx.parcelId
      ])
      .catch(() => null);
    await notifyAfterSculpturePublished(db, {
      parcelId: parcelCtx.parcelId,
      sculptureId,
      sculptureTitle: title,
      creatorSub: ownerUser?.id || '',
      creatorName: resolveAuthorHandleForStorage(ownerUser, 'Creator'),
      awakenedParcel: false,
      wasPreviouslyEmpty: Number(visibleCntRow?.cnt || 0) <= 1
    });
  } catch {
    // Non-fatal notification failure
  }

  return {
    sculpture: serializeSculptureRow(saved, { includeVoxels: true }),
    mint: mintResult,
    ipfs: ipfsResult,
    pushedSiblings,
    placement
  };
}

/**
 * Protects the First-Spark human awakener's artwork on an awakened agent/third-party land from
 * unilateral hiding or deletion by the steward. Only the First-Spark artist themselves, an active
 * Land DAO quorum decision, or platform moderation/admin may hide or remove it.
 */
async function assertNotProtectedFirstSparkArt(
  db,
  { sculptureRow, actorSub = '', actorAddress = '', isAdmin = false, viaDaoQuorum = false }
) {
  if (isAdmin || viaDaoQuorum || !sculptureRow?.parcel_id) return;
  const [st, deed] = await Promise.all([
    db
      .get(
        'SELECT first_human_sub, first_human_address, steward_sub, steward_address, steward_type FROM land_steward_state WHERE parcel_id = ?',
        [sculptureRow.parcel_id]
      )
      .catch(() => null),
    db
      .get('SELECT original_steward_address, owner_address FROM land_deed_nfts WHERE parcel_id = ?', [
        sculptureRow.parcel_id
      ])
      .catch(() => null)
  ]);
  const agentOriginated = await isAgentOriginatedLand(db, st, deed);
  if (!agentOriginated) return;
  const firstHumanSub = String(st?.first_human_sub || '').trim();
  const firstHumanAddr = String(st?.first_human_address || '').trim().toLowerCase();
  const origStewardAddr = String(deed?.original_steward_address || st?.steward_address || '')
    .trim()
    .toLowerCase();
  const isDistinctAwakenerLand = Boolean(
    firstHumanSub &&
      !firstHumanSub.startsWith('agent:') &&
      firstHumanAddr &&
      origStewardAddr &&
      origStewardAddr !== firstHumanAddr
  );
  if (!isDistinctAwakenerLand) return;

  const isFirstSparkArtwork =
    String(sculptureRow.creator_sub || '').trim() === firstHumanSub ||
    String(sculptureRow.recipient_address || '').trim().toLowerCase() === firstHumanAddr;
  if (!isFirstSparkArtwork) return;

  const actorIsArtist =
    (actorSub && String(actorSub).trim() === firstHumanSub) ||
    (actorAddress && String(actorAddress).trim().toLowerCase() === firstHumanAddr);
  if (actorIsArtist) return;

  throw new McpServiceError(
    `Cannot hide or remove "${sculptureRow.title || 'this artwork'}": artwork created by the First-Spark human who awakened this land is permanently protected from unilateral steward removal. Only the artist, an active Land DAO quorum vote, or platform moderation may remove it.`,
    403,
    { code: 'FIRST_SPARK_ART_PROTECTED', parcelId: sculptureRow.parcel_id }
  );
}

export async function applySetSculptureVisibility(
  db,
  { sculptureRow, actorSub = '', actorAddress, isAdmin = false, viaDaoQuorum = false, hidden = true, reason = '' }
) {
  if (hidden) {
    await assertNotProtectedFirstSparkArt(db, {
      sculptureRow,
      actorSub,
      actorAddress,
      isAdmin,
      viaDaoQuorum
    });
  }
  const now = new Date().toISOString();
  const hideFlag = hidden ? 1 : 0;
  const cleanReason = hideFlag
    ? String(reason || '').trim().slice(0, 160) || 'Hidden by Virtual Land owner'
    : '';
  await db.run(
    `UPDATE sculptures SET hidden = ?, hidden_reason = ?, hidden_by = ? WHERE id = ?`,
    [hideFlag, cleanReason, hideFlag ? String(actorAddress || '') : '', sculptureRow.id]
  );
  const remaining = await db.get(
    'SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0',
    [sculptureRow.parcel_id]
  );
  await db.run(
    'UPDATE land_parcels SET sculpture_count = ?, updated_at = ? WHERE parcel_id = ?',
    [Number(remaining?.cnt || 0), now, sculptureRow.parcel_id]
  );
  const refreshed = await fetchSculptureWithModelRow(db, sculptureRow.id);
  const settings = await getLandSettingsInternal(db, sculptureRow.parcel_id);
  return {
    sculpture: serializeSculptureRow(refreshed, {
      includeVoxels: true,
      viewerIsLandOwner: true,
      parcelFrozen: settings.frozen
    }),
    hidden: Boolean(hideFlag),
    parcelId: sculptureRow.parcel_id
  };
}

/**
 * Marks sibling/orphaned `pending` signature requests as `superseded` and clears their
 * unread `open_land_approval` notifications whenever one or more sculptures are soft-deleted
 * or an entire Land parcel is erased. Prevents duplicate delete/edit approvals from stranding
 * the landholder with 404 "Sculpture not found" errors.
 *
 * @param {any} db
 * @param {{
 *   sculptureIds?: string[],
 *   parcelId?: string,
 *   eraseWholeLand?: boolean,
 *   excludeRequestId?: string,
 *   nowIso?: string
 * }} [options]
 * @returns {Promise<string[]>}
 */
export async function supersedePendingRequestsForDeletedSculptures(
  db,
  {
    sculptureIds = [],
    parcelId = '',
    eraseWholeLand = false,
    excludeRequestId = '',
    nowIso = new Date().toISOString()
  } = {}
) {
  if (!db || typeof db.all !== 'function' || typeof db.run !== 'function') return [];
  const cleanExclude = String(excludeRequestId || '').trim();
  const cleanParcel = parcelId ? normalizeParcelId(parcelId) : '';
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(sculptureIds) ? sculptureIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    )
  );
  const toSupersede = new Set();

  if (cleanIds.length > 0) {
    for (let i = 0; i < cleanIds.length; i += 40) {
      const chunk = cleanIds.slice(i, i + 40);
      const placeholders = chunk.map(() => '?').join(', ');
      const rows = await db
        .all(
          `SELECT id FROM land_signature_requests
           WHERE status = 'pending'
             AND sculpture_id IN (${placeholders})
             AND action IN (
               'delete_sculpture',
               'update_sculpture',
               'rollback_sculpture',
               'rollback_sculpture_revision',
               'set_sculpture_visibility'
             )`,
          chunk
        )
        .catch(() => []);
      for (const r of rows || []) {
        const rid = String(r?.id || '').trim();
        if (rid && rid !== cleanExclude) toSupersede.add(rid);
      }
    }
  }

  if (cleanParcel) {
    const parcelRows = await db
      .all(
        eraseWholeLand
          ? `SELECT id FROM land_signature_requests WHERE status = 'pending' AND parcel_id = ?`
          : `SELECT id FROM land_signature_requests WHERE status = 'pending' AND parcel_id = ? AND action = 'erase_land'`,
        [cleanParcel]
      )
      .catch(() => []);
    for (const r of parcelRows || []) {
      const rid = String(r?.id || '').trim();
      if (rid && rid !== cleanExclude) toSupersede.add(rid);
    }
  }

  const supersededIds = Array.from(toSupersede);
  if (supersededIds.length === 0) return [];

  for (let i = 0; i < supersededIds.length; i += 40) {
    const chunk = supersededIds.slice(i, i + 40);
    const placeholders = chunk.map(() => '?').join(', ');
    await db
      .run(
        `UPDATE land_signature_requests
         SET status = 'superseded', updated_at = ?
         WHERE id IN (${placeholders}) AND status = 'pending'`,
        [nowIso, ...chunk]
      )
      .catch(() => {});
    const dedupeKeys = chunk.map((rid) => `sigreq:${rid}`);
    await db
      .run(
        `UPDATE user_notifications
         SET read_at = ?
         WHERE dedupe_key IN (${placeholders}) AND (read_at IS NULL OR read_at = '')`,
        [nowIso, ...dedupeKeys]
      )
      .catch(() => {});
  }

  return supersededIds;
}

export function normalizePublishMatchTitle(title) {
  return String(title || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Returns true when a pending `publish_sculpture` request payload represents the same artwork
 * as a newly or previously published sculpture (by draftId, proofHash, or matching title with
 * corroborating parcel/voxel count/proximity).
 */
export function isMatchingDuplicatePublishPayload(
  rawPayload,
  {
    rowParcelId = '',
    parcelId = '',
    title = '',
    voxelCount = 0,
    draftId = '',
    proofHash = '',
    lat = null,
    lng = null,
    maxDistanceMeters = 25
  } = {}
) {
  let payload = rawPayload;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload || '{}');
    } catch {
      return false;
    }
  }
  if (!payload || typeof payload !== 'object') return false;

  const cleanDraftId = String(draftId || '').trim();
  const candDraftId = String(payload.draftId || '').trim();
  if (cleanDraftId && candDraftId && cleanDraftId === candDraftId) {
    return true;
  }

  const cleanProofHash = String(proofHash || '').trim();
  const candProofHash = String(payload.locationBundle?.proofHash || '').trim();
  if (cleanProofHash && candProofHash && cleanProofHash === candProofHash) {
    return true;
  }

  const cleanTitle = normalizePublishMatchTitle(title);
  const candTitle = normalizePublishMatchTitle(payload.title);
  if (!cleanTitle || !candTitle || cleanTitle !== candTitle) {
    return false;
  }

  const safeVoxels = Number.isFinite(Number(voxelCount)) ? Number(voxelCount) : 0;
  const candVoxels = Array.isArray(payload.cleanVoxels)
    ? payload.cleanVoxels.length
    : Number.isFinite(Number(payload.voxelCount))
    ? Number(payload.voxelCount)
    : 0;
  const cleanParcel = parcelId ? normalizeParcelId(parcelId) : '';
  const candParcel = normalizeParcelId(
    payload.targetParcelId || rowParcelId || payload.locationBundle?.parcelId || ''
  );

  if (
    cleanParcel &&
    candParcel &&
    cleanParcel === candParcel &&
    (!safeVoxels || !candVoxels || safeVoxels === candVoxels)
  ) {
    return true;
  }

  if (safeVoxels > 0 && candVoxels === safeVoxels) {
    const latNum = lat === null || lat === undefined ? NaN : Number(lat);
    const lngNum = lng === null || lng === undefined ? NaN : Number(lng);
    const candLat =
      payload.locationBundle?.lat === null || payload.locationBundle?.lat === undefined
        ? NaN
        : Number(payload.locationBundle.lat);
    const candLng =
      payload.locationBundle?.lng === null || payload.locationBundle?.lng === undefined
        ? NaN
        : Number(payload.locationBundle.lng);
    const hasCoords = Number.isFinite(latNum) && Number.isFinite(lngNum);
    const hasCandCoords = Number.isFinite(candLat) && Number.isFinite(candLng);
    if (hasCoords && hasCandCoords) {
      return haversineMeters(latNum, lngNum, candLat, candLng) <= maxDistanceMeters;
    }
    if (!hasCoords && !hasCandCoords) {
      return true;
    }
  }

  return false;
}

/**
 * Finds a visible sculpture already published by the same owner that matches a pending
 * `publish_sculpture` payload, preventing stale duplicate approvals from deadlocking on 409.
 */
export async function findAlreadyPublishedDuplicateSculpture(
  db,
  {
    ownerSub = '',
    ownerAddress = '',
    walletAddresses = [],
    parcelId = '',
    payload = null,
    candidateRows = null,
    columns = '*'
  } = {}
) {
  if (!payload) return null;
  let rows = Array.isArray(candidateRows) ? candidateRows : null;
  if (!rows) {
    if (!db || typeof db.all !== 'function') return null;
    const cleanSub = String(ownerSub || '').trim();
    const cleanWallets = Array.from(
      new Set(
        [ownerAddress, ...(Array.isArray(walletAddresses) ? walletAddresses : [])]
          .map((w) => String(w || '').trim().toLowerCase())
          .filter(Boolean)
      )
    );
    const clauses = [];
    const params = [];
    if (cleanSub) {
      clauses.push('creator_sub = ?');
      params.push(cleanSub);
    }
    if (cleanWallets.length > 0) {
      clauses.push(`LOWER(recipient_address) IN (${cleanWallets.map(() => '?').join(', ')})`);
      params.push(...cleanWallets);
    }
    if (clauses.length === 0) return null;
    rows = await db
      .all(
        `SELECT ${columns} FROM sculptures
         WHERE hidden = 0 AND (${clauses.join(' OR ')})
         ORDER BY created_at DESC
         LIMIT 40`,
        params
      )
      .catch(() => []);
  }
  for (const sc of rows || []) {
    if (
      isMatchingDuplicatePublishPayload(payload, {
        rowParcelId: parcelId,
        parcelId: sc?.parcel_id || '',
        title: sc?.title || '',
        voxelCount: Number(sc?.voxel_count || 0),
        proofHash: sc?.proof_hash || '',
        lat: sc?.lat,
        lng: sc?.lng
      })
    ) {
      return sc;
    }
  }
  return null;
}

/**
 * Marks matching pending `publish_sculpture` requests (and their `sigreq:*` notifications) as
 * superseded once the same owner's artwork is live so duplicate approval alerts clear automatically.
 * @returns {Promise<string[]>}
 */
export async function supersedeDuplicatePendingPublishes(
  db,
  {
    ownerSub = '',
    ownerAddress = '',
    parcelId = '',
    title = '',
    voxelCount = 0,
    draftId = '',
    proofHash = '',
    lat = null,
    lng = null,
    excludeRequestId = '',
    nowIso = new Date().toISOString()
  } = {}
) {
  if (!db || typeof db.all !== 'function' || typeof db.run !== 'function') return [];
  const cleanSub = String(ownerSub || '').trim();
  const cleanAddr = String(ownerAddress || '').trim().toLowerCase();
  const cleanExclude = String(excludeRequestId || '').trim();
  const clauses = [];
  const params = [];
  if (cleanSub) {
    clauses.push('owner_sub = ?');
    params.push(cleanSub);
  }
  if (cleanAddr) {
    clauses.push(`(owner_address != '' AND LOWER(owner_address) = ?)`);
    params.push(cleanAddr);
  }
  if (clauses.length === 0) return [];

  const rows = await db
    .all(
      `SELECT id, parcel_id, payload_json
       FROM land_signature_requests
       WHERE status = 'pending'
         AND action = 'publish_sculpture'
         AND (${clauses.join(' OR ')})
       ORDER BY created_at DESC
       LIMIT 50`,
      params
    )
    .catch(() => []);

  const supersededIds = [];
  for (const r of rows || []) {
    const rid = String(r?.id || '').trim();
    if (!rid || rid === cleanExclude) continue;
    if (
      isMatchingDuplicatePublishPayload(r.payload_json, {
        rowParcelId: r.parcel_id || '',
        parcelId,
        title,
        voxelCount,
        draftId,
        proofHash,
        lat,
        lng
      })
    ) {
      supersededIds.push(rid);
    }
  }
  if (supersededIds.length === 0) return [];

  for (let i = 0; i < supersededIds.length; i += 40) {
    const chunk = supersededIds.slice(i, i + 40);
    const placeholders = chunk.map(() => '?').join(', ');
    await db
      .run(
        `UPDATE land_signature_requests
         SET status = 'superseded', updated_at = ?
         WHERE id IN (${placeholders}) AND status = 'pending'`,
        [nowIso, ...chunk]
      )
      .catch(() => {});
    const dedupeKeys = chunk.map((rid) => `sigreq:${rid}`);
    await db
      .run(
        `UPDATE user_notifications
         SET read_at = ?
         WHERE dedupe_key IN (${placeholders}) AND (read_at IS NULL OR read_at = '')`,
        [nowIso, ...dedupeKeys]
      )
      .catch(() => {});
  }
  return supersededIds;
}

export async function applyDeleteSculpture(
  db,
  {
    sculptureRow,
    actorSub = '',
    ownerAddress,
    isAdmin = false,
    viaDaoQuorum = false,
    excludeRequestId = ''
  }
) {
  const now = new Date().toISOString();
  const alreadyDeleted = Boolean(Number(sculptureRow?.hidden || 0));
  if (!alreadyDeleted) {
    await assertNotProtectedFirstSparkArt(db, {
      sculptureRow,
      actorSub,
      actorAddress: ownerAddress,
      isAdmin,
      viaDaoQuorum
    });
    await db.run(
      `UPDATE sculptures SET hidden = 1, hidden_reason = 'Removed by property owner', hidden_by = ? WHERE id = ?`,
      [ownerAddress, sculptureRow.id]
    );
  }
  const remaining = await db.get(
    'SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0',
    [sculptureRow.parcel_id]
  );
  await db.run(
    'UPDATE land_parcels SET sculpture_count = ?, updated_at = ? WHERE parcel_id = ?',
    [Number(remaining?.cnt || 0), now, sculptureRow.parcel_id]
  );
  const supersededRequestIds = await supersedePendingRequestsForDeletedSculptures(db, {
    sculptureIds: [sculptureRow.id],
    excludeRequestId,
    nowIso: now
  });
  return {
    deleted: true,
    alreadyDeleted,
    sculptureId: sculptureRow.id,
    parcelId: sculptureRow.parcel_id,
    ...(supersededRequestIds.length > 0 ? { supersededRequestIds } : {})
  };
}

export async function applyEraseLand(
  db,
  { parcelCtx, ownerAddress, reason = '', viaAgent = false, excludeRequestId = '' }
) {
  const settings = await getLandSettingsInternal(db, parcelCtx.parcelId);
  if (viaAgent && !settings.allowAgentErase) {
    const landLabel = await getLatestParcelDisplayName(db, parcelCtx.parcelId);
    throw new McpServiceError(
      `Agent land erasure is disabled by the holder of Virtual Land "${landLabel}". Enable Allow Agent Erase in Land Management first.`,
      403
    );
  }
  const cleanReason =
    String(reason || '').trim().slice(0, 160) ||
    (viaAgent ? 'Land erased by authorized agent' : 'Land erased by property owner');

  const layerRows = await db.all(
    `SELECT s.id, s.recipient_address, COALESCE(l.layer_role, 'artist_work') AS layer_role
     FROM sculptures s
     LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
     WHERE s.parcel_id = ? AND s.hidden = 0`,
    [parcelCtx.parcelId]
  );
  const erasableIds = (layerRows || [])
    .filter(
      (r) =>
        r.layer_role === 'steward_stage' ||
        String(r.recipient_address || '').toLowerCase() === String(ownerAddress || '').toLowerCase()
    )
    .map((r) => r.id);
  const preservedHumanWorks = (layerRows || []).length - erasableIds.length;

  for (const sid of erasableIds) {
    await db.run(
      `UPDATE sculptures SET hidden = 1, hidden_reason = ?, hidden_by = ? WHERE id = ?`,
      [cleanReason, ownerAddress, sid]
    );
    await db.run('DELETE FROM sculpture_models WHERE sculpture_id = ?', [sid]);
    await db.run('DELETE FROM sculpture_anchors WHERE sculpture_id = ?', [sid]);
  }
  await db.run('DELETE FROM parcel_curations WHERE parcel_id = ?', [parcelCtx.parcelId]);

  if (preservedHumanWorks === 0) {
    await db.run('DELETE FROM land_contributors WHERE parcel_id = ?', [parcelCtx.parcelId]);
    await db.run('DELETE FROM land_chat_whitelist WHERE parcel_id = ?', [parcelCtx.parcelId]).catch(() => {});
    await db.run('DELETE FROM land_settings WHERE parcel_id = ?', [parcelCtx.parcelId]);
    await db.run('DELETE FROM parcel_landmark_anchors WHERE parcel_id = ?', [parcelCtx.parcelId]);
    await db.run('DELETE FROM land_security_policies WHERE parcel_id = ?', [parcelCtx.parcelId]);
    await db.run('DELETE FROM sculpture_pin_batches WHERE parcel_id = ?', [parcelCtx.parcelId]);
    await db.run('DELETE FROM land_volumes WHERE parcel_id = ?', [parcelCtx.parcelId]).catch(() => {});
    await db.run('DELETE FROM land_steward_state WHERE parcel_id = ?', [parcelCtx.parcelId]).catch(() => {});
    await db
      .run(
        "UPDATE land_marketplace_listings SET status = 'cancelled', updated_at = ? WHERE parcel_id = ? AND status = 'active'",
        [new Date().toISOString(), parcelCtx.parcelId]
      )
      .catch(() => {});
    await db.run('DELETE FROM land_deed_nfts WHERE parcel_id = ?', [parcelCtx.parcelId]).catch(() => {});
    await db.run('DELETE FROM land_parcels WHERE parcel_id = ?', [parcelCtx.parcelId]);
  } else {
    await db.run(
      'UPDATE land_parcels SET sculpture_count = ?, updated_at = ? WHERE parcel_id = ?',
      [preservedHumanWorks, new Date().toISOString(), parcelCtx.parcelId]
    );
  }

  const supersededRequestIds = await supersedePendingRequestsForDeletedSculptures(db, {
    sculptureIds: erasableIds,
    parcelId: parcelCtx.parcelId,
    eraseWholeLand: preservedHumanWorks === 0,
    excludeRequestId
  });

  return {
    erased: true,
    parcelId: parcelCtx.parcelId,
    erasedSculptureCount: erasableIds.length,
    preservedHumanWorks,
    reason: cleanReason,
    ...(supersededRequestIds.length > 0 ? { supersededRequestIds } : {})
  };
}

export async function applyUpdateParcel(db, { parcelCtx, ownerUser, ownerAddress, payload, txHash = '' }) {
  const existing = await db.get('SELECT * FROM parcel_curations WHERE parcel_id = ?', [
    parcelCtx.parcelId
  ]);
  const incomingName =
    payload.customName !== undefined
      ? payload.customName
      : payload.name !== undefined
      ? payload.name
      : payload.title;
  const incomingNote =
    payload.description !== undefined ? payload.description : payload.curationNote;
  let customName = existing?.custom_name || '';
  if (incomingName !== undefined) {
    const rawNameStr = String(incomingName || '').trim();
    if (!rawNameStr) {
      customName = '';
    } else {
      const titleCheck = validateLandTitle(rawNameStr);
      if (!titleCheck.ok) {
        throw new McpServiceError(titleCheck.error, 400, {
          code: 'LAND_TITLE_INVALID',
          policyViolation: Boolean(titleCheck.policyViolation)
        });
      }
      customName = titleCheck.normalized;
    }
  }
  let curationNote = existing?.curation_note || '';
  if (incomingNote !== undefined) {
    const noteCheck = sanitizeAndValidateText(incomingNote, {
      fieldLabel: 'Land description',
      minLen: 0,
      maxLen: 240,
      singleLine: false,
      allowEmpty: true,
      allowUrls: false
    });
    if (!noteCheck.ok) {
      throw new McpServiceError(noteCheck.error, 400, {
        code: 'LAND_NOTE_INVALID',
        policyViolation: Boolean(noteCheck.policyViolation)
      });
    }
    curationNote = noteCheck.value;
  }
  const featuredId =
    payload.featuredSculptureId !== undefined
      ? String(payload.featuredSculptureId || '').trim()
      : existing?.featured_sculpture_id || '';

  if (incomingName !== undefined && customName) {
    const conflict = await db
      .get(
        `SELECT parcel_id FROM parcel_curations
         WHERE LOWER(TRIM(custom_name)) = LOWER(?) AND parcel_id != ?
         LIMIT 1`,
        [customName, parcelCtx.parcelId]
      )
      .catch(() => null);
    if (conflict) {
      throw new McpServiceError(
        `"${customName}" is already taken by another Virtual Land.`,
        409,
        { code: 'LAND_TITLE_TAKEN', conflictingParcelId: conflict.parcel_id }
      );
    }
  }
  if (featuredId && !parcelCtx.visibleRows.some((s) => s.id === featuredId)) {
    throw new McpServiceError('featuredSculptureId must belong to this Virtual Land parcel.', 400);
  }

  const now = new Date().toISOString();
  const prevSlugList = (() => {
    try {
      const parsed = JSON.parse(existing?.previous_slugs_json || '[]');
      return Array.isArray(parsed)
        ? parsed.map((s) => slugifyLandTitle(String(s || ''))).filter(Boolean)
        : [];
    } catch {
      return [];
    }
  })();
  const oldSlug = slugifyLandTitle(existing?.custom_name || '');
  const nextSlugClean = slugifyLandTitle(customName);
  const mergedPrevSlugs = [];
  if (oldSlug && oldSlug !== nextSlugClean) {
    mergedPrevSlugs.push(oldSlug);
  }
  for (const s of prevSlugList) {
    if (s && s !== nextSlugClean && !mergedPrevSlugs.includes(s)) {
      mergedPrevSlugs.push(s);
    }
    if (mergedPrevSlugs.length >= 20) break;
  }
  const previousSlugsJson = JSON.stringify(mergedPrevSlugs);

  try {
    await db.run(
      `INSERT INTO parcel_curations (
        parcel_id, owner_sub, owner_address, custom_name, curation_note,
        featured_sculpture_id, allow_public_ar, last_signed_tx_hash, previous_slugs_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
      ON CONFLICT(parcel_id) DO UPDATE SET
        owner_sub = excluded.owner_sub,
        owner_address = excluded.owner_address,
        custom_name = excluded.custom_name,
        curation_note = excluded.curation_note,
        featured_sculpture_id = excluded.featured_sculpture_id,
        last_signed_tx_hash = CASE
          WHEN excluded.last_signed_tx_hash != '' THEN excluded.last_signed_tx_hash
          ELSE parcel_curations.last_signed_tx_hash
        END,
        previous_slugs_json = excluded.previous_slugs_json,
        updated_at = excluded.updated_at`,
      [
        parcelCtx.parcelId,
        ownerUser.id,
        ownerAddress,
        customName,
        curationNote,
        featuredId,
        txHash || '',
        previousSlugsJson,
        now
      ]
    );
  } catch (err) {
    const msg = String(err?.message || '');
    if (!/previous_slugs_json|no such column/i.test(msg)) {
      throw err;
    }
    await db.run(
      `INSERT INTO parcel_curations (
        parcel_id, owner_sub, owner_address, custom_name, curation_note,
        featured_sculpture_id, allow_public_ar, last_signed_tx_hash, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(parcel_id) DO UPDATE SET
        owner_sub = excluded.owner_sub,
        owner_address = excluded.owner_address,
        custom_name = excluded.custom_name,
        curation_note = excluded.curation_note,
        featured_sculpture_id = excluded.featured_sculpture_id,
        last_signed_tx_hash = CASE
          WHEN excluded.last_signed_tx_hash != '' THEN excluded.last_signed_tx_hash
          ELSE parcel_curations.last_signed_tx_hash
        END,
        updated_at = excluded.updated_at`,
      [parcelCtx.parcelId, ownerUser.id, ownerAddress, customName, curationNote, featuredId, txHash || '', now]
    );
  }

  const row = await db.get('SELECT * FROM parcel_curations WHERE parcel_id = ?', [parcelCtx.parcelId]);
  const slug = slugifyLandTitle(row.custom_name || '') || parcelCtx.parcelId.toLowerCase();
  const displayName = resolveLandDisplayName({
    customName: row.custom_name || '',
    firstSculptureTitle: parcelCtx.visibleRows?.[0]?.title || '',
    placeName: parcelCtx.visibleRows?.[0]?.place_name || ''
  });
  return {
    parcel: {
      parcelId: parcelCtx.parcelId,
      geohash: parcelCtx.geohash,
      customName: row.custom_name,
      displayName,
      description: row.curation_note,
      curationNote: row.curation_note,
      slug,
      previousSlugs: mergedPrevSlugs,
      shareUrl: buildParcelShareUrl({
        parcelId: parcelCtx.parcelId,
        customName: row.custom_name,
        compact: true
      }),
      featuredSculptureId: row.featured_sculpture_id,
      lastSignedTxHash: row.last_signed_tx_hash,
      updatedAt: row.updated_at
    }
  };
}

async function resolveParcelIdBySlug(db, cleanSlug) {
  if (!cleanSlug) return '';
  const curationRows = await db
    .all('SELECT parcel_id, custom_name, previous_slugs_json FROM parcel_curations')
    .catch(() => []);
  // 1) Exact current custom-name slug match
  for (const row of curationRows || []) {
    if (row?.parcel_id && slugifyLandTitle(row.custom_name || '') === cleanSlug) {
      return String(row.parcel_id);
    }
  }
  // 2) Historical previous-slug match
  for (const row of curationRows || []) {
    if (!row?.parcel_id || !row?.previous_slugs_json) continue;
    try {
      const prev = JSON.parse(row.previous_slugs_json);
      if (
        Array.isArray(prev) &&
        prev.some((s) => slugifyLandTitle(String(s || '')) === cleanSlug)
      ) {
        return String(row.parcel_id);
      }
    } catch {
      // ignore malformed previous_slugs_json
    }
  }
  return '';
}

async function loadSingleParcelBundle(db, parcelId) {
  const cleanPid = normalizeParcelId(parcelId);
  if (!cleanPid) return null;

  const isSchemaError = (err) => /no such (?:column|table)/i.test(String(err?.message || err || ''));

  // Wave 1: Strictly single-parcel indexed queries (collapsed into 1 D1 batchAll RPC)
  const wave1Queries = [
    { sql: 'SELECT * FROM land_parcels WHERE parcel_id = ? LIMIT 1', params: [cleanPid] },
    { sql: 'SELECT * FROM land_steward_state WHERE parcel_id = ? LIMIT 1', params: [cleanPid] },
    { sql: 'SELECT * FROM parcel_curations WHERE parcel_id = ? LIMIT 1', params: [cleanPid] },
    { sql: 'SELECT * FROM land_volumes WHERE parcel_id = ? LIMIT 1', params: [cleanPid] },
    { sql: 'SELECT * FROM land_settings WHERE parcel_id = ? LIMIT 1', params: [cleanPid] },
    // Split into <=3-term UNION ALL queries to stay strictly within Cloudflare D1's SQLITE_MAX_COMPOUND_SELECT=5 cap
    {
      sql: `SELECT 'board' AS kind, CAST(COUNT(*) AS TEXT) AS val
            FROM sculpture_chat_boards b
            WHERE b.sculpture_id = ?
               OR b.sculpture_id IN (SELECT id FROM sculptures WHERE parcel_id = ?)
            UNION ALL
            SELECT 'msg' AS kind, CAST(COUNT(*) AS TEXT) AS val
            FROM sculpture_chat_messages m
            WHERE m.sculpture_id = ?
               OR m.sculpture_id IN (SELECT id FROM sculptures WHERE parcel_id = ?)
            UNION ALL
            SELECT 'pin' AS kind, CAST(COALESCE(SUM(pb.pin_count), 0) AS TEXT) AS val
            FROM sculpture_pin_batches pb
            LEFT JOIN sculptures ps ON ps.id = pb.sculpture_id
            WHERE (pb.sculpture_id = ? OR pb.sculpture_id IN (SELECT id FROM sculptures WHERE parcel_id = ?))
              AND (ps.id IS NULL OR ps.hidden = 0)`,
      params: [cleanPid, cleanPid, cleanPid, cleanPid, cleanPid, cleanPid]
    },
    {
      sql: `SELECT 'contrib' AS kind, GROUP_CONCAT(contributor_sub) AS val
            FROM land_contributors
            WHERE parcel_id = ?
            UNION ALL
            SELECT 'whitelist' AS kind, GROUP_CONCAT(user_sub) AS val
            FROM land_chat_whitelist
            WHERE parcel_id = ?
            UNION ALL
            SELECT 'views' AS kind, CAST(COALESCE(page_views, 0) AS TEXT) || ':' || CAST(COALESCE(in_person_views, 0) AS TEXT) AS val
            FROM land_view_stats
            WHERE parcel_id = ?`,
      params: [cleanPid, cleanPid, cleanPid]
    },
    {
      sql: `SELECT d.*,
                   aa.agent_id AS original_steward_agent_id,
                   l.id AS listing_id,
                   l.seller_sub AS listing_seller_sub,
                   l.seller_name AS listing_seller_name,
                   l.seller_address AS listing_seller_address,
                   l.price_eth AS listing_price_eth,
                   l.price_wei AS listing_price_wei,
                   l.include_seller_artworks AS listing_include_seller_artworks,
                   l.bundled_sculpture_ids_json AS listing_bundled_sculpture_ids_json,
                   l.status AS listing_status,
                   l.created_at AS listing_created_at,
                   l.updated_at AS listing_updated_at
            FROM land_deed_nfts d
            LEFT JOIN agent_accounts aa
              ON aa.wallet_lower = LOWER(d.original_steward_address)
            LEFT JOIN land_marketplace_listings l
              ON l.parcel_id = d.parcel_id AND l.status = 'active'
            WHERE d.parcel_id = ?`,
      params: [cleanPid]
    },
    {
      sql: `SELECT s.*,
                   COALESCE(pc.custom_name, '') AS parcel_custom_name,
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
            LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
            LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
            LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
            LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
            WHERE s.parcel_id = ? AND s.hidden = 0
            ORDER BY s.created_at ASC`,
      params: [cleanPid]
    },
    {
      sql: `SELECT id, title, prompt, theme, bounty_eth, max_completions, completions_count, slot_offsets_json
            FROM land_quests
            WHERE parcel_id = ? AND status = 'open'
            ORDER BY created_at DESC`,
      params: [cleanPid]
    }
  ];

  let wave1 = null;
  if (typeof db.batchAll === 'function') {
    wave1 = await db.batchAll(wave1Queries).catch(() => null);
  }

  let lpRows;
  let stewardRows;
  let curationRows;
  let volumeRows;
  let settingRows;
  let metaChatRows;
  let metaAccessRows;
  let deedJoinRows;
  let scRows;
  let openQuests;

  if (Array.isArray(wave1) && wave1.length === wave1Queries.length) {
    [
      lpRows,
      stewardRows,
      curationRows,
      volumeRows,
      settingRows,
      metaChatRows,
      metaAccessRows,
      deedJoinRows,
      scRows,
      openQuests
    ] = wave1;
  } else {
    [
      lpRows,
      stewardRows,
      curationRows,
      volumeRows,
      settingRows,
      metaChatRows,
      metaAccessRows,
      deedJoinRows,
      scRows,
      openQuests
    ] = await Promise.all([
      db.all(wave1Queries[0].sql, wave1Queries[0].params),
      db.all(wave1Queries[1].sql, wave1Queries[1].params),
      db.all(wave1Queries[2].sql, wave1Queries[2].params),
      db.all(wave1Queries[3].sql, wave1Queries[3].params).catch(() => []),
      db.all(wave1Queries[4].sql, wave1Queries[4].params).catch(() => []),
      db.all(wave1Queries[5].sql, wave1Queries[5].params).catch(() => []),
      db.all(wave1Queries[6].sql, wave1Queries[6].params).catch(() => []),
      db.all(wave1Queries[7].sql, wave1Queries[7].params).catch(() => []),
      db.all(wave1Queries[8].sql, wave1Queries[8].params).catch((err) => {
        if (!isSchemaError(err)) throw err;
        return db.all(
          `SELECT s.*,
                  m.model_format AS custom_model_format, m.mime_type AS custom_model_mime,
                  m.source_type AS custom_model_source_type, m.model_url AS custom_model_url,
                  m.model_cid AS custom_model_cid, m.model_uri AS custom_model_uri,
                  m.scale AS custom_model_scale, m.rotation_y AS custom_model_rotation_y,
                  m.byte_length AS custom_model_bytes,
                  a.dx AS anchor_dx, a.dy AS anchor_dy, a.dz AS anchor_dz, a.yaw AS anchor_yaw,
                  a.current_rev AS current_rev, a.last_erc4906_tx_hash AS last_erc4906_tx_hash,
                  a.mesh_stats_json AS mesh_stats_json
           FROM sculptures s
           LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
           LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
           WHERE s.parcel_id = ? AND s.hidden = 0
           ORDER BY s.created_at ASC`,
          [cleanPid]
        );
      }),
      db.all(wave1Queries[9].sql, wave1Queries[9].params).catch(() => [])
    ]);
  }
  const metaRows = [...(metaChatRows || []), ...(metaAccessRows || [])];

  const lp = (lpRows || [])[0] || null;
  const visibleScRows = Array.isArray(scRows) ? scRows : [];
  if (!lp && visibleScRows.length === 0) {
    return null;
  }

  const st = (stewardRows || [])[0] || null;
  const cur = (curationRows || [])[0] || null;
  const vr = (volumeRows || [])[0] || null;
  const settings = (settingRows || [])[0] || null;
  const { deedMap, activeLandListingMap } = buildDeedAndListingMaps(deedJoinRows);
  const deedRow = deedMap.get(cleanPid) || null;
  const activeLandListingRow = activeLandListingMap.get(cleanPid) || null;

  let chatBoardCount = 0;
  let chatMsgCount = 0;
  let pinBatchCount = 0;
  let contributorCsv = '';
  let whitelistCsv = '';
  let viewCounts = null;
  for (const row of metaRows || []) {
    if (row?.kind === 'board') chatBoardCount = Number(row.val || 0);
    else if (row?.kind === 'msg') chatMsgCount = Number(row.val || 0);
    else if (row?.kind === 'pin') pinBatchCount = Number(row.val || 0);
    else if (row?.kind === 'contrib') contributorCsv = String(row.val || '');
    else if (row?.kind === 'whitelist') whitelistCsv = String(row.val || '');
    else if (row?.kind === 'views') {
      const [pvStr, ipvStr] = String(row.val || '0:0').split(':');
      viewCounts = {
        pageViews: Math.max(0, Number(pvStr || 0)),
        inPersonViews: Math.max(0, Number(ipvStr || 0))
      };
    }
  }

  let sc = null;
  if (visibleScRows.length > 0) {
    let firstAt = '';
    let latestAt = '';
    let geohash = '';
    for (const row of visibleScRows) {
      if (!geohash && row.geohash) geohash = row.geohash;
      const cAt = String(row.created_at || '');
      if (cAt && (!firstAt || cAt < firstAt)) firstAt = cAt;
      if (cAt && (!latestAt || cAt > latestAt)) latestAt = cAt;
    }
    sc = {
      parcel_id: cleanPid,
      geohash,
      visible_count: visibleScRows.length,
      first_at: firstAt,
      latest_at: latestAt
    };
  }

  // Wave 2: Tiny indexed fetch ONLY for the 1–5 users & pairings referenced by this single parcel
  const first = visibleScRows.length > 0 ? visibleScRows[0] : null;
  const ownerSub =
    deedRow?.owner_sub || st?.steward_sub || first?.creator_sub || lp?.first_claimant_sub || '';
  const firstSub = first?.creator_sub || lp?.first_claimant_sub || ownerSub;
  const contributorSubsList = String(contributorCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const subList = [...new Set([ownerSub, firstSub, ...contributorSubsList].filter(Boolean))];
  const agentWallets = [
    ...new Set(
      subList
        .filter((s) => String(s).startsWith('agent:'))
        .map((s) => String(s).slice(6).toLowerCase())
        .filter(Boolean)
    )
  ];

  let rawUserRows = [];
  let mcpPairingRows = [];
  if (subList.length > 0 || agentWallets.length > 0) {
    const subPh = subList.map(() => '?').join(', ');
    const walletPh = agentWallets.map(() => '?').join(', ');
    const userWhereClauses = [];
    const userParams = [];
    if (subList.length > 0) {
      userWhereClauses.push(`u.id IN (${subPh})`);
      userParams.push(...subList);
    }
    if (agentWallets.length > 0) {
      userWhereClauses.push(
        `LOWER(u.wallet_address) IN (${walletPh})`,
        `LOWER(u.custom_payout_address) IN (${walletPh})`,
        `u.id IN (SELECT owner_sub FROM mcp_pairings WHERE LOWER(agent_address) IN (${walletPh}) OR LOWER(owner_address) IN (${walletPh}))`
      );
      userParams.push(...agentWallets, ...agentWallets, ...agentWallets, ...agentWallets);
    }
    const usersQuery = {
      sql: `SELECT u.id, u.username, u.avatar_image, u.user_number, u.email,
                   u.wallet_address, u.custom_payout_address,
                   COALESCE(u.show_agent_names, 0) AS show_agent_names,
                   COALESCE(aa.name, '') AS registered_agent_name
            FROM users u
            LEFT JOIN agent_accounts aa ON aa.agent_id = u.id
            WHERE ${userWhereClauses.join(' OR ')}`,
      params: userParams
    };
    const wave2Queries = [usersQuery];
    if (agentWallets.length > 0) {
      wave2Queries.push({
        sql: `SELECT owner_sub, agent_address, owner_address, agent_name, status, last_active_at
              FROM mcp_pairings
              WHERE LOWER(agent_address) IN (${walletPh}) OR LOWER(owner_address) IN (${walletPh})`,
        params: [...agentWallets, ...agentWallets]
      });
    }

    let wave2 = null;
    if (typeof db.batchAll === 'function') {
      wave2 = await db.batchAll(wave2Queries).catch(() => null);
    }
    if (Array.isArray(wave2) && wave2.length === wave2Queries.length) {
      rawUserRows = wave2[0] || [];
      mcpPairingRows = wave2[1] || [];
    } else {
      const [uRes, pRes] = await Promise.all([
        db.all(usersQuery.sql, usersQuery.params).catch((err) => {
          if (!isSchemaError(err) || subList.length === 0) return [];
          return db
            .all(
              `SELECT id, username, avatar_image, user_number, email, wallet_address, custom_payout_address
               FROM users
               WHERE id IN (${subPh})`,
              subList
            )
            .catch(() => []);
        }),
        wave2Queries[1]
          ? db.all(wave2Queries[1].sql, wave2Queries[1].params).catch(() => [])
          : Promise.resolve([])
      ]);
      rawUserRows = uRes || [];
      mcpPairingRows = pRes || [];
    }
  }

  const { userInfoMap, resolvePairedOwnerInfo } = indexUsersAndPairings(rawUserRows, mcpPairingRows);
  const parcel = assembleLandParcelRecord({
    parcelId: cleanPid,
    sc,
    lp,
    st,
    cur,
    vr,
    settings,
    parcelScRows: visibleScRows,
    deedRow,
    activeLandListingRow,
    openQuestCount: (openQuests || []).length,
    chatBoardCount,
    chatMsgCount,
    pinBatchCount,
    contributorCsv,
    whitelistCsv,
    viewCounts,
    userInfoMap,
    resolvePairedOwnerInfo
  });

  return {
    parcel,
    scRows: visibleScRows,
    openQuests: openQuests || []
  };
}

export async function getPublicParcelDetail(
  db,
  { parcelOrSlug = '', publicOrigin = 'https://spray.land', publicPathname = '/' } = {}
) {
  const raw = String(parcelOrSlug || '').trim();
  if (!raw) throw new McpServiceError('Parcel ID or slug is required.', 400);

  const upper = normalizeParcelId(raw);
  const cleanSlug = slugifyLandTitle(raw);

  // Fast O(1) single-parcel lookup path: avoids scanning all parcels/sculptures across D1
  let bundle = null;
  if (upper.startsWith('GLAND-')) {
    bundle = await loadSingleParcelBundle(db, upper);
  }
  if (!bundle && cleanSlug) {
    const resolvedPid = await resolveParcelIdBySlug(db, cleanSlug);
    if (resolvedPid && resolvedPid !== upper) {
      bundle = await loadSingleParcelBundle(db, resolvedPid);
    }
  }
  if (!bundle && !upper.startsWith('GLAND-')) {
    bundle = await loadSingleParcelBundle(db, upper);
  }

  if (!bundle?.parcel) {
    throw new McpServiceError(`Virtual Land "${raw}" not found.`, 404);
  }

  const matched = bundle.parcel;
  const scRows = bundle.scRows;
  const openQuests = bundle.openQuests;

  const shareUrl = buildParcelShareUrl({
    origin: publicOrigin,
    pathname: publicPathname,
    parcelId: matched.parcelId,
    customName: matched.customName,
    compact: true
  });

  const serializedSculptures = (scRows || []).map((r) =>
    serializeSculptureRow(r, {
      includeVoxels: true,
      parcelFrozen: Boolean(matched.frozen)
    })
  );
  const ogContentSig = computeLandOgContentSig({
    parcel: matched,
    sculptures: serializedSculptures
  });

  return {
    parcel: {
      ...matched,
      ogContentSig,
      shareUrl,
      openQuests: (openQuests || []).map((q) => ({
        id: q.id,
        title: q.title,
        prompt: q.prompt,
        theme: q.theme,
        bountyEth: Number(q.bounty_eth || 0),
        maxCompletions: Number(q.max_completions || 10),
        completionsCount: Number(q.completions_count || 0),
        slotOffsets: (() => {
          try {
            return JSON.parse(q.slot_offsets_json || '[]');
          } catch {
            return [];
          }
        })()
      }))
    },
    sculptures: serializedSculptures,
    shareUrl
  };
}

export async function applyPublishOnBehalf(
  db,
  {
    ownerUser,
    ownerAddress,
    payload,
    pinSculptureFn,
    mintSculptureFn,
    proofSignature = '',
    excludeRequestId = ''
  }
) {
  const rawLocBundle = payload.locationBundle;
  const provisionalFittedVolume = buildObjectFittedLandVolume({
    parcelId: rawLocBundle.parcelId,
    geohash: rawLocBundle.geohash,
    lat: rawLocBundle.lat,
    lng: rawLocBundle.lng,
    voxels: payload.cleanVoxels,
    anchorOffset: payload.anchorOffset || null,
    paddingFraction: 0.1
  });

  const preferNewLand = Boolean(payload?.preferNewLand);
  const resolvedTarget = await resolveMobilePublishParcel(db, {
    lat: rawLocBundle.lat,
    lng: rawLocBundle.lng,
    userLat: rawLocBundle.lat,
    userLng: rawLocBundle.lng,
    defaultParcelId: rawLocBundle.parcelId,
    defaultGeohash: rawLocBundle.geohash,
    requestedParcelId: preferNewLand ? '' : payload?.targetParcelId || '',
    preferNewLand,
    fittedVolume: provisionalFittedVolume
  });

  if (resolvedTarget.blockedOverlap) {
    const existingDuplicate = await findAlreadyPublishedDuplicateSculpture(db, {
      ownerSub: ownerUser?.id || '',
      ownerAddress,
      parcelId: resolvedTarget.conflictingParcelId || rawLocBundle.parcelId || '',
      payload
    });
    if (existingDuplicate) {
      const supersededRequestIds = await supersedeDuplicatePendingPublishes(db, {
        ownerSub: ownerUser?.id || '',
        ownerAddress,
        parcelId: existingDuplicate.parcel_id || '',
        title: existingDuplicate.title || payload.title || '',
        voxelCount: Number(existingDuplicate.voxel_count || payload.cleanVoxels?.length || 0),
        draftId: payload.draftId || '',
        proofHash: existingDuplicate.proof_hash || rawLocBundle.proofHash || '',
        lat: existingDuplicate.lat ?? rawLocBundle.lat,
        lng: existingDuplicate.lng ?? rawLocBundle.lng,
        excludeRequestId
      });
      return {
        sculpture: serializeSculptureRow(existingDuplicate, { includeVoxels: false }),
        alreadyPublished: true,
        addedToExistingLand: true,
        mintedNewLand: false,
        parcelId: existingDuplicate.parcel_id || '',
        landDisplayName: resolvedTarget.conflictingLandName || '',
        ...(supersededRequestIds.length > 0 ? { supersededRequestIds } : {})
      };
    }
    const overlapCode =
      resolvedTarget.reason === 'new_land_overlaps_existing'
        ? 'new_land_overlaps_existing'
        : 'footprint_overlap';
    throw new McpServiceError(
      `Cannot mint a new land overlapping "${resolvedTarget.conflictingLandName}". Move inside "${resolvedTarget.conflictingLandName}" to add art to it, or step outside its boundary.`,
      409,
      {
        code: overlapCode,
        conflictingParcelId: resolvedTarget.conflictingParcelId,
        conflictingLandName: resolvedTarget.conflictingLandName,
        overlapClearanceMeters: resolvedTarget.overlapClearanceMeters ?? null
      }
    );
  }

  const effectiveParcelId = resolvedTarget.parcelId || rawLocBundle.parcelId;
  const effectiveGeohash = resolvedTarget.geohash || rawLocBundle.geohash;
  const effectiveParcelBytes32 =
    effectiveParcelId === rawLocBundle.parcelId
      ? rawLocBundle.parcelBytes32
      : ethers.keccak256(ethers.toUtf8Bytes(effectiveParcelId));
  const locBundle = {
    ...rawLocBundle,
    parcelId: effectiveParcelId,
    geohash: effectiveGeohash,
    parcelBytes32: effectiveParcelBytes32,
    parcelBounds: resolvedTarget.parcelBounds || rawLocBundle.parcelBounds
  };

  const landSettings = await getLandSettingsInternal(db, effectiveParcelId);
  if (landSettings.frozen) {
    const landLabel = resolvedTarget.displayName || (await getLatestParcelDisplayName(db, effectiveParcelId));
    throw new McpServiceError(
      `Virtual Land "${landLabel}" is frozen — no new sculptures can be placed here.`,
      403
    );
  }
  const sculptureId = globalThis.crypto.randomUUID();
  const ipfsResult = await pinSculptureFn({
    sculptureId,
    title: payload.title,
    description: payload.description,
    voxels: payload.cleanVoxels,
    previewDataUrl: payload.previewDataUrl || '',
    locationBundle: locBundle,
    creatorAddress: ownerAddress
  });

  const mintResult = await mintSculptureFn({
    recipientAddress: ownerAddress,
    metadataUri: ipfsResult.metadataUri,
    parcelBytes32: locBundle.parcelBytes32,
    proofHash: locBundle.proofHash,
    lat: locBundle.lat,
    lng: locBundle.lng
  });

  const now = new Date().toISOString();
  const polJson = JSON.stringify({
    ...(locBundle.proofBundle || {}),
    agentAssistedSignature: Boolean(proofSignature)
  });

  await db.run(
    `INSERT INTO sculptures (
      id, title, description, creator_sub, creator_name, creator_email, recipient_address,
      lat, lng, altitude, accuracy, heading, parcel_id, geohash, place_name, country, timezone,
      voxels_json, voxel_count, pol_score, pol_json, proof_hash, preview_data_url,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
      chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
      royalty_bps, royalty_receiver, hidden, hidden_reason, hidden_by,
      terms_accepted_version, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?)`,
    [
      sculptureId,
      payload.title,
      payload.description,
      ownerUser.id,
      resolveAuthorHandleForStorage(ownerUser, 'Creator'),
      ownerUser.email,
      ownerAddress,
      locBundle.lat,
      locBundle.lng,
      locBundle.altitude,
      locBundle.accuracy,
      locBundle.heading,
      locBundle.parcelId,
      locBundle.geohash,
      locBundle.geoInfo?.placeName || locBundle.geoInfo?.displayName || '',
      locBundle.geoInfo?.country || '',
      locBundle.timezone || '',
      JSON.stringify(payload.cleanVoxels),
      payload.cleanVoxels.length,
      locBundle.score,
      polJson,
      locBundle.proofHash,
      ipfsResult?.previewMediaUrl || String(payload.previewDataUrl || '').slice(0, 450000),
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
    ]
  );

  const existingParcel = await db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [
    locBundle.parcelId
  ]);
  const attachingToExistingLand = Boolean(existingParcel || resolvedTarget.matchedExisting);
  const fittedVolume = attachingToExistingLand
    ? null
    : effectiveParcelId !== provisionalFittedVolume.parcelId
    ? { ...provisionalFittedVolume, parcelId: effectiveParcelId }
    : provisionalFittedVolume;

  if (attachingToExistingLand) {
    await db.run(
      'UPDATE land_parcels SET sculpture_count = sculpture_count + 1, updated_at = ? WHERE parcel_id = ?',
      [now, locBundle.parcelId]
    );
  } else {
    const centerLat = fittedVolume ? fittedVolume.centerLat : locBundle.parcelBounds.center[0];
    const centerLng = fittedVolume ? fittedVolume.centerLng : locBundle.parcelBounds.center[1];
    await db.run(
      `INSERT INTO land_parcels (
        parcel_id, geohash, center_lat, center_lng,
        first_claimant_sub, first_claimant_address, latest_claimant_address,
        sculpture_count, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        locBundle.parcelId,
        locBundle.geohash,
        centerLat,
        centerLng,
        ownerUser.id,
        ownerAddress,
        ownerAddress,
        now
      ]
    );

    await seedLandSecurityPolicy(db, {
      parcelId: locBundle.parcelId,
      ownerSub: ownerUser.id,
      originSource: 'mobile_ar',
      lat: centerLat,
      lng: centerLng,
      geoInfo: locBundle.geoInfo || null,
      skipRemoteLookup: true
    }).catch(() => null);
  }

  if (fittedVolume) {
    await db
      .run(
        `INSERT OR IGNORE INTO land_volumes (
          parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters,
          z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m,
          corners_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          fittedVolume.parcelId,
          fittedVolume.centerLat,
          fittedVolume.centerLng,
          fittedVolume.widthMeters,
          fittedVolume.depthMeters,
          fittedVolume.heightMeters,
          fittedVolume.zScale,
          fittedVolume.rotationDeg,
          fittedVolume.baseAltitudeM,
          fittedVolume.footprintAreaSqM,
          fittedVolume.volumeCubicM,
          JSON.stringify(fittedVolume.corners || []),
          now
        ]
      )
      .catch(() => {});
  }

  if (payload.draftId) {
    await consumeDraftOnPublish(db, { draftId: payload.draftId, user: ownerUser });
  }

  const supersededRequestIds = await supersedeDuplicatePendingPublishes(db, {
    ownerSub: ownerUser?.id || '',
    ownerAddress,
    parcelId: locBundle.parcelId,
    title: payload.title,
    voxelCount: Array.isArray(payload.cleanVoxels) ? payload.cleanVoxels.length : 0,
    draftId: payload.draftId || '',
    proofHash: locBundle.proofHash || '',
    lat: locBundle.lat,
    lng: locBundle.lng,
    excludeRequestId,
    nowIso: now
  }).catch(() => []);

  try {
    const visibleCntRow = await db
      .get('SELECT COUNT(*) AS cnt FROM sculptures WHERE parcel_id = ? AND hidden = 0', [
        locBundle.parcelId
      ])
      .catch(() => null);
    await notifyAfterSculpturePublished(db, {
      parcelId: locBundle.parcelId,
      sculptureId,
      sculptureTitle: payload.title,
      creatorSub: ownerUser?.id || '',
      creatorName: resolveAuthorHandleForStorage(ownerUser, 'Creator'),
      awakenedParcel: false,
      wasPreviouslyEmpty: Number(visibleCntRow?.cnt || 0) <= 1
    });
    if (!attachingToExistingLand && ownerUser?.id) {
      await notifyLandMinted(db, {
        userSub: ownerUser.id,
        parcelId: locBundle.parcelId,
        landTitle:
          resolvedTarget.displayName || payload.title || locBundle.geoInfo?.placeName || 'Land',
        txHash: mintResult?.txHash || '',
        volume: fittedVolume || resolvedTarget.volume || null,
        source: 'art_publish'
      });
    }
  } catch {
    // Non-fatal notification failure
  }

  const saved = await fetchSculptureWithModelRow(db, sculptureId);
  return {
    sculpture: serializeSculptureRow(saved, { includeVoxels: true }),
    mint: mintResult,
    ipfs: ipfsResult,
    addedToExistingLand: attachingToExistingLand,
    mintedNewLand: !attachingToExistingLand,
    landDisplayName: resolvedTarget.displayName || '',
    ...(supersededRequestIds.length > 0 ? { supersededRequestIds } : {})
  };
}

export async function applyRollbackSculptureRevision(
  db,
  { sculptureRow, revNum, ownerUser, emitMetadataUpdateFn = null }
) {
  const targetRev = Number(revNum);
  if (!Number.isInteger(targetRev) || targetRev < 1) {
    throw new McpServiceError('Valid integer revNum >= 1 is required.', 400);
  }
  const revRow = await db.get(
    'SELECT * FROM sculpture_revisions WHERE sculpture_id = ? AND rev_num = ?',
    [sculptureRow.id, targetRev]
  );
  if (!revRow) {
    throw new McpServiceError(`Revision v${targetRev} not found for sculpture.`, 404);
  }

  const maxRow = await db.get(
    'SELECT MAX(rev_num) AS maxRev FROM sculpture_revisions WHERE sculpture_id = ?',
    [sculptureRow.id]
  );
  const newRev = Math.max(Number(maxRow?.maxRev || 1), 1) + 1;
  const restoredVoxels = JSON.parse(revRow.voxels_json || '[]');
  const restoredOffset = revRow.anchor_offset_json
    ? JSON.parse(revRow.anchor_offset_json)
    : { dx: 0, dy: 0, dz: 0, yaw: 0 };
  const customSnap = revRow.custom_model_json ? JSON.parse(revRow.custom_model_json) : null;

  await db.run(
    `UPDATE sculptures
     SET title = ?, description = ?, voxels_json = ?, voxel_count = ?,
         ipfs_metadata_cid = ?, ipfs_model_cid = ?, ipfs_image_cid = ?
     WHERE id = ?`,
    [
      revRow.title,
      revRow.description,
      revRow.voxels_json || '[]',
      Number(revRow.voxel_count || restoredVoxels.length),
      revRow.ipfs_metadata_cid,
      revRow.ipfs_model_cid,
      revRow.ipfs_image_cid,
      sculptureRow.id
    ]
  );

  if (customSnap) {
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO sculpture_models (
        sculpture_id, parcel_id, model_format, mime_type, source_type, model_url,
        model_cid, model_uri, gateway_url, inline_b64, byte_length, scale, rotation_y, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?)
      ON CONFLICT(sculpture_id) DO UPDATE SET
        model_format = excluded.model_format,
        mime_type = excluded.mime_type,
        model_url = excluded.model_url,
        model_cid = excluded.model_cid,
        model_uri = excluded.model_uri,
        inline_b64 = excluded.inline_b64,
        byte_length = excluded.byte_length,
        scale = excluded.scale,
        rotation_y = excluded.rotation_y,
        updated_at = excluded.updated_at`,
      [
        sculptureRow.id,
        sculptureRow.parcel_id,
        customSnap.format || 'glb',
        customSnap.mimeType || 'model/gltf-binary',
        customSnap.sourceType || 'ipfs',
        customSnap.modelUrl || '',
        customSnap.modelCid || revRow.ipfs_model_cid,
        customSnap.modelUri || `ipfs://${revRow.ipfs_model_cid}`,
        customSnap.inlineB64 || '',
        Number(customSnap.byteLength || 0),
        Number(customSnap.scale ?? 1),
        Number(customSnap.rotationY ?? 0),
        now
      ]
    );
  } else {
    await db.run('DELETE FROM sculpture_models WHERE sculpture_id = ?', [sculptureRow.id]);
  }

  const isSelfFundedAgent =
    String(ownerUser?.id || '').startsWith('agent:') || ownerUser?.actorType === 'agent';
  let erc4906TxHash = '';
  if (!isSelfFundedAgent && typeof emitMetadataUpdateFn === 'function') {
    try {
      const updRes = await emitMetadataUpdateFn({
        tokenId: sculptureRow.token_id,
        metadataUri: `ipfs://${revRow.ipfs_metadata_cid}`
      });
      erc4906TxHash = updRes?.txHash || '';
    } catch {}
  }

  const existingAnchorRow = await db
    .get('SELECT mesh_stats_json FROM sculpture_anchors WHERE sculpture_id = ?', [sculptureRow.id])
    .catch(() => null);
  const existingRestoreStats = (() => {
    try {
      const p = JSON.parse(existingAnchorRow?.mesh_stats_json || '{}');
      return p && typeof p === 'object' ? p : {};
    } catch {
      return {};
    }
  })();

  await upsertAnchorAndRevision(db, {
    sculptureId: sculptureRow.id,
    parcelId: sculptureRow.parcel_id,
    revNum: newRev,
    anchorOffset: restoredOffset,
    meshStats: {
      ...existingRestoreStats,
      ...(restoredOffset?.scale !== undefined ? { transformScale: Number(restoredOffset.scale) } : {}),
      transformPitch: tiltToDegrees(restoredOffset?.pitch || 0),
      transformRoll: tiltToDegrees(restoredOffset?.roll || 0)
    },
    erc4906TxHash,
    editorUser: ownerUser,
    editorRole: 'owner',
    modelType: customSnap ? 'custom-3d' : 'voxel',
    voxels: restoredVoxels,
    title: revRow.title,
    description: revRow.description,
    ipfsMetadataCid: revRow.ipfs_metadata_cid,
    ipfsModelCid: revRow.ipfs_model_cid,
    ipfsImageCid: revRow.ipfs_image_cid,
    changeSummary: `Rolled back to v${targetRev}`,
    customModelSnapshot: customSnap
  });

  const updated = await fetchSculptureWithModelRow(db, sculptureRow.id);
  if (ownerUser?.id && sculptureRow.parcel_id) {
    await notifyLandArtworkUpdated(db, {
      parcelId: sculptureRow.parcel_id,
      sculptureId: sculptureRow.id,
      sculptureTitle: revRow.title || sculptureRow.title || 'Artwork',
      editorSub: ownerUser.id,
      editorName: resolveAuthorHandleForStorage(ownerUser, ''),
      sculptureCreatorSub: sculptureRow.creator_sub || ''
    }).catch(() => null);
  }
  return {
    sculpture: serializeSculptureRow(updated, { includeVoxels: true }),
    restoredFromRev: targetRev,
    revNum: newRev,
    erc4906TxHash
  };
}

export async function directOwnerUpdateSculpture(
  db,
  { sculptureId, user, body, pinSculptureFn, emitMetadataUpdateFn = null }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const perm = await checkSculptureEditPermission(db, { sculptureId, user });
  const out = await applyUpdateSculpture(db, {
    sculptureRow: perm.row,
    payload: body || {},
    pinSculptureFn,
    emitMetadataUpdateFn,
    editorUser: user,
    editorRole: perm.role
  });
  return { ...out, editorRole: perm.role };
}

export async function listSculptureRevisions(db, { sculptureId }) {
  const row = await db.get('SELECT id, title, parcel_id, hidden FROM sculptures WHERE id = ?', [
    String(sculptureId || '')
  ]);
  if (!row || row.hidden) {
    throw new McpServiceError('Sculpture not found.', 404);
  }
  const anchor = await db.get('SELECT * FROM sculpture_anchors WHERE sculpture_id = ?', [row.id]);
  const revRows = await db.all(
    `SELECT sr.*,
            COALESCE(u.username, '') AS editor_username,
            COALESCE(u.avatar_image, '') AS editor_avatar,
            COALESCE(u.user_number, 0) AS editor_user_number
     FROM sculpture_revisions sr
     LEFT JOIN users u ON u.id = sr.editor_sub
     WHERE sr.sculpture_id = ?
     ORDER BY sr.rev_num DESC
     LIMIT 30`,
    [row.id]
  );
  return {
    sculptureId: row.id,
    parcelId: row.parcel_id,
    currentRev: Number(anchor?.current_rev || revRows?.[0]?.rev_num || 1),
    lastErc4906TxHash: anchor?.last_erc4906_tx_hash || '',
    revisions: (revRows || []).map((r) => {
      const editorUsername = String(r.editor_username || '').trim();
      const editorAvatar = resolveSafeUserAvatar(r.editor_avatar || '');
      return {
        id: r.id,
        revNum: Number(r.rev_num),
        editorSub: r.editor_sub,
        editorUsername,
        editorAvatar,
        editorName: resolvePublicUserHandle(
          {
            id: r.editor_sub,
            username: editorUsername,
            editorName: r.editor_name,
            editorRole: r.editor_role,
            userNumber: r.editor_user_number
          },
          { fallback: 'Creator', includeAt: true }
        ),
        editorRole: r.editor_role || 'owner',
        modelType: r.model_type || 'voxel',
        voxelCount: Number(r.voxel_count || 0),
        title: r.title,
        description: r.description,
        ipfsMetadataCid: r.ipfs_metadata_cid,
        ipfsModelCid: r.ipfs_model_cid,
        ipfsImageCid: r.ipfs_image_cid,
        changeSummary: r.change_summary || '',
        createdAt: r.created_at
      };
    })
  };
}

export async function directOwnerRollbackRevision(
  db,
  { sculptureId, revNum, user, emitMetadataUpdateFn = null }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const perm = await checkSculptureOrLandOwnership(db, { sculptureId, user, allowHidden: true });
  return applyRollbackSculptureRevision(db, {
    sculptureRow: perm.row,
    revNum,
    ownerUser: user,
    emitMetadataUpdateFn
  });
}

export async function directOwnerSetSculptureVisibility(
  db,
  { sculptureId, user, hidden, reason = '' }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const perm = await checkSculptureOrLandOwnership(db, {
    sculptureId,
    user,
    allowHidden: true
  });
  return applySetSculptureVisibility(db, {
    sculptureRow: perm.row,
    actorSub: user.id || '',
    actorAddress: resolvePreferredOwnerWallet(user) || perm.ownerAddress,
    isAdmin: Boolean(user.is_admin),
    hidden: Boolean(hidden),
    reason
  });
}

export async function getMyLandsWorkspace(db, { user }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const [workspace, mintStatus] = await Promise.all([
    listOwnerLandsAndSculptures(db, user),
    getUserMintCapacityStatus(db, user.id).catch(() => null)
  ]);
  return {
    ...workspace,
    ...(mintStatus ? { mintStatus } : {})
  };
}

export async function updateLandSettings(db, { parcelId, user, body }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  const activeDao = await getActiveLandDaoRecord(db, parcelCtx.parcelId);
  if (activeDao) {
    throw new McpServiceError(
      `Land ${parcelCtx.parcelId} is governed by an active ${activeDao.preset} Land DAO (full delegation). Submit a dao_config proposal instead of editing settings directly.`,
      409,
      { code: 'DAO_GOVERNANCE_ACTIVE', preset: activeDao.preset }
    );
  }
  const current = await getLandSettingsInternal(db, parcelCtx.parcelId);
  const allowAgentErase =
    body?.allowAgentErase !== undefined ? Boolean(body.allowAgentErase) : current.allowAgentErase;
  const allowContributorEdits =
    body?.allowContributorEdits !== undefined
      ? Boolean(body.allowContributorEdits)
      : current.allowContributorEdits;
  const requireApprovalInput =
    body?.requireApproval !== undefined
      ? body.requireApproval
      : body?.require_approval;
  const requireApproval =
    requireApprovalInput !== undefined
      ? Boolean(requireApprovalInput)
      : current.requireApproval;
  const frozenInput =
    body?.frozen !== undefined
      ? body.frozen
      : body?.freezePlacements !== undefined
      ? body.freezePlacements
      : body?.freeze_placements;
  const frozen = frozenInput !== undefined ? Boolean(frozenInput) : current.frozen;
  const chatAccessInput =
    body?.chatAccessMode !== undefined
      ? body.chatAccessMode
      : body?.chat_access_mode !== undefined
      ? body.chat_access_mode
      : body?.chatEnabled === false
      ? 'off'
      : body?.chatEnabled === true && current.chatAccessMode === 'off'
      ? DEFAULT_LAND_CHAT_ACCESS_MODE
      : undefined;
  const chatAccessMode =
    chatAccessInput !== undefined
      ? normalizeLandChatAccessMode(chatAccessInput)
      : current.chatAccessMode;
  const chatAllowAgentsInput =
    body?.chatAllowAgents !== undefined
      ? body.chatAllowAgents
      : body?.chat_allow_agents !== undefined
      ? body.chat_allow_agents
      : undefined;
  const chatAllowAgents =
    chatAllowAgentsInput !== undefined
      ? normalizeLandChatAllowAgents(chatAllowAgentsInput)
      : current.chatAllowAgents;
  const chatNameInput =
    body?.chatName !== undefined
      ? body.chatName
      : body?.chat_name !== undefined
      ? body.chat_name
      : undefined;
  let chatName = current.chatName;
  if (chatNameInput !== undefined) {
    const chatNameCheck = validateLandChatName(chatNameInput);
    if (!chatNameCheck.ok) {
      throw new McpServiceError(chatNameCheck.error, 400, {
        code: 'CHAT_NAME_INVALID',
        policyViolation: Boolean(chatNameCheck.policyViolation)
      });
    }
    chatName = chatNameCheck.value;
  }
  const publicEditModeInput =
    body?.publicEditMode !== undefined
      ? body.publicEditMode
      : body?.public_edit_mode !== undefined
      ? body.public_edit_mode
      : undefined;
  const publicEditMode =
    publicEditModeInput !== undefined
      ? normalizePublicEditMode(publicEditModeInput)
      : current.publicEditMode;
  const allowPublicTriggersInput =
    body?.allowPublicTriggers !== undefined
      ? body.allowPublicTriggers
      : body?.allow_public_triggers;
  const allowPublicTriggers =
    allowPublicTriggersInput !== undefined
      ? Boolean(allowPublicTriggersInput)
      : current.allowPublicTriggers;
  const allowPublicLinksInput =
    body?.allowPublicLinks !== undefined
      ? body.allowPublicLinks
      : body?.allow_public_links;
  const allowPublicLinks =
    allowPublicLinksInput !== undefined
      ? Boolean(allowPublicLinksInput)
      : current.allowPublicLinks;
  const now = new Date().toISOString();
  const ownerAddress = resolvePreferredOwnerWallet(user);

  const runUpsert = () =>
    db.run(
      `INSERT INTO land_settings (
      parcel_id, owner_sub, owner_address, allow_agent_erase, allow_contributor_edits, freeze_placements, require_approval, chat_access_mode, chat_allow_agents, chat_name, public_edit_mode, allow_public_triggers, allow_public_links, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(parcel_id) DO UPDATE SET
      owner_sub = excluded.owner_sub,
      owner_address = excluded.owner_address,
      allow_agent_erase = excluded.allow_agent_erase,
      allow_contributor_edits = excluded.allow_contributor_edits,
      freeze_placements = excluded.freeze_placements,
      require_approval = excluded.require_approval,
      chat_access_mode = excluded.chat_access_mode,
      chat_allow_agents = excluded.chat_allow_agents,
      chat_name = excluded.chat_name,
      public_edit_mode = excluded.public_edit_mode,
      allow_public_triggers = excluded.allow_public_triggers,
      allow_public_links = excluded.allow_public_links,
      updated_at = excluded.updated_at`,
      [
        parcelCtx.parcelId,
        user.id,
        ownerAddress,
        allowAgentErase ? 1 : 0,
        allowContributorEdits ? 1 : 0,
        frozen ? 1 : 0,
        requireApproval ? 1 : 0,
        chatAccessMode,
        chatAllowAgents ? 1 : 0,
        chatName,
        publicEditMode,
        allowPublicTriggers ? 1 : 0,
        allowPublicLinks ? 1 : 0,
        now
      ]
    );

  try {
    await runUpsert();
  } catch (err) {
    if (/chat_name|public_edit_mode|allow_public_triggers|allow_public_links/i.test(String(err?.message || ''))) {
      await db
        .run("ALTER TABLE land_settings ADD COLUMN chat_name TEXT NOT NULL DEFAULT ''")
        .catch(() => {});
      await db
        .run("ALTER TABLE land_settings ADD COLUMN public_edit_mode TEXT NOT NULL DEFAULT 'proposal_required'")
        .catch(() => {});
      await db
        .run('ALTER TABLE land_settings ADD COLUMN allow_public_triggers INTEGER NOT NULL DEFAULT 1')
        .catch(() => {});
      await db
        .run('ALTER TABLE land_settings ADD COLUMN allow_public_links INTEGER NOT NULL DEFAULT 1')
        .catch(() => {});
      await runUpsert();
    } else {
      throw err;
    }
  }

  return { settings: await getLandSettingsInternal(db, parcelCtx.parcelId) };
}

const MAX_OG_IMAGE_BYTES = Math.round(1.6 * 1024 * 1024);

function assertValidOgDataUrl(raw, label = 'OG preview image') {
  const clean = String(raw || '').trim();
  const decoded = decodeOgImageDataUrl(clean, { maxBytes: MAX_OG_IMAGE_BYTES });
  if (!decoded) {
    throw new McpServiceError(
      `Invalid ${label}. Upload a PNG, JPEG, or WebP image under 1.6 MB (recommended 1200×630 px).`,
      400
    );
  }
  return clean;
}

/**
 * Land OG/social preview settings & safe automatic backfill endpoint for a Virtual Land:
 *  - Land holders & admins can change `ogImageMode`, `previewEnabled`, `customImageDataUrl`,
 *    `clearCustomImage`, and force-refresh `autoPreviewDataUrl` + `contentSig`.
 *  - Any signed-in viewer may perform a race-safe `backfillOnly: true` upload of a freshly
 *    rendered 1200×630 `autoPreviewDataUrl` ONLY when the parcel is in `auto` mode, the submitted
 *    `contentSig` matches the authoritative server-computed `liveSig`, and no fresh auto capture
 *    matching `liveSig` is stored yet — without ever altering ownership, mode, or custom images.
 */
export async function updateLandOgSettings(
  db,
  { parcelId, user, body = /** @type {any} */ ({}), offloadImageFn = null }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const cleanPid = String(parcelId || '').trim().toUpperCase();
  if (!cleanPid) throw new McpServiceError('Parcel ID is required.', 400);

  const isBackfillOnly = body?.backfillOnly === true;
  const isPlatformAdmin = Boolean(user?.is_admin || user?.isAdmin);
  let parcelCtx = null;
  let isAuthorizedModerator = false;
  try {
    parcelCtx = await checkParcelOwnership(db, { parcelId: cleanPid, user });
    isAuthorizedModerator = true;
  } catch (err) {
    const errStatus = err?.statusCode ?? err?.status;
    if (isPlatformAdmin && errStatus === 403) {
      parcelCtx = { parcelId: cleanPid, isAdminOverride: true };
      isAuthorizedModerator = true;
    } else if (!isBackfillOnly || errStatus !== 403) {
      throw err;
    }
  }

  if (!isAuthorizedModerator) {
    const touchesOwnerField =
      body?.ogImageMode !== undefined ||
      body?.previewEnabled !== undefined ||
      body?.clearCustomImage === true ||
      (body?.customImageDataUrl !== undefined &&
        body?.customImageDataUrl !== null &&
        body?.customImageDataUrl !== '');
    const rawAuto =
      typeof body?.autoPreviewDataUrl === 'string' ? body.autoPreviewDataUrl.trim() : '';
    if (touchesOwnerField || !rawAuto) {
      throw new McpServiceError(
        'Only the land owner can modify OG preview settings.',
        403
      );
    }

    const detail = await getPublicParcelDetail(db, { parcelOrSlug: cleanPid });
    if (!detail?.parcel?.parcelId) {
      throw new McpServiceError('Land parcel not found.', 404);
    }
    const targetPid = String(detail.parcel.parcelId).trim().toUpperCase();
    const current = await getLandSettingsInternal(db, targetPid);
    const currentMode = normalizeLandOgImageMode(current.ogImageMode || DEFAULT_LAND_OG_IMAGE_MODE);
    if (currentMode !== 'auto') {
      throw new McpServiceError(
        'Cannot auto-backfill preview while this land uses a custom or logo-only OG mode.',
        403
      );
    }

    const liveSig = computeLandOgContentSig({
      parcel: detail.parcel,
      sculptures: detail.sculptures || []
    });
    const submittedSig = String(body?.contentSig || body?.ogPreviewSig || '').trim().slice(0, 96);
    if (!submittedSig || submittedSig !== liveSig) {
      throw new McpServiceError(
        'Preview content signature is stale; reload this land before syncing its 3D preview.',
        409
      );
    }
    if (current.ogPreviewImageUrl && current.ogPreviewSig === liveSig) {
      throw new McpServiceError(
        'Only the land owner or an admin can replace an already-fresh 3D OG preview.',
        403
      );
    }

    const validDataUrl = assertValidOgDataUrl(rawAuto, 'land 3D preview snapshot');
    const decoded = decodeOgImageDataUrl(validDataUrl, { maxBytes: MAX_OG_IMAGE_BYTES });
    const dims = decoded ? parseOgImageDimensions(decoded.bytes, decoded.mime) : null;
    if (!dims || dims.width !== OG_IMAGE_WIDTH || dims.height !== OG_IMAGE_HEIGHT) {
      throw new McpServiceError(
        `Auto-backfilled land OG previews must be ${OG_IMAGE_WIDTH}×${OG_IMAGE_HEIGHT} px.`,
        400
      );
    }

    let storedUrl = validDataUrl;
    if (typeof offloadImageFn === 'function') {
      const off = await offloadImageFn({
        dataUrl: validDataUrl,
        prefix: 'previews',
        id: `land-og-auto-v2-${targetPid}`
      });
      if (off?.url) storedUrl = off.url;
    }

    const now = new Date().toISOString();
    const preservedOwnerSub = String(
      detail.parcel.ownerSub || detail.parcel.stewardSub || current.ownerSub || ''
    ).trim();
    const preservedOwnerAddress = String(
      detail.parcel.ownerAddress || detail.parcel.firstClaimantAddress || current.ownerAddress || ''
    ).trim();

    await db.run(
      `INSERT INTO land_settings (
        parcel_id, owner_sub, owner_address,
        allow_agent_erase, allow_contributor_edits, freeze_placements, require_approval,
        chat_access_mode, chat_allow_agents,
        og_image_mode, og_custom_image_url, og_preview_image_url, og_preview_sig, og_preview_updated_at,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', '', ?, ?, ?, ?)
      ON CONFLICT(parcel_id) DO UPDATE SET
        og_preview_image_url = excluded.og_preview_image_url,
        og_preview_sig = excluded.og_preview_sig,
        og_preview_updated_at = excluded.og_preview_updated_at,
        updated_at = excluded.updated_at
      WHERE COALESCE(land_settings.og_image_mode, 'auto') = 'auto'
        AND (
          COALESCE(land_settings.og_preview_image_url, '') = ''
          OR COALESCE(land_settings.og_preview_sig, '') != excluded.og_preview_sig
        )`,
      [
        targetPid,
        preservedOwnerSub,
        preservedOwnerAddress,
        current.allowAgentErase ? 1 : 0,
        current.allowContributorEdits ? 1 : 0,
        current.frozen ? 1 : 0,
        current.requireApproval ? 1 : 0,
        current.chatAccessMode,
        current.chatAllowAgents ? 1 : 0,
        storedUrl,
        liveSig,
        now,
        now
      ]
    );

    const after = await getLandSettingsInternal(db, targetPid);
    const backfilled = after.ogPreviewSig === liveSig && after.ogPreviewImageUrl === storedUrl;
    return {
      ok: true,
      parcelId: targetPid,
      backfilled,
      alreadyPopulated: after.ogPreviewSig === liveSig && !backfilled,
      settings: after
    };
  }

  const current = await getLandSettingsInternal(db, parcelCtx.parcelId);
  const now = new Date().toISOString();
  const ownerAddress = resolvePreferredOwnerWallet(user);

  let nextMode = current.ogImageMode || DEFAULT_LAND_OG_IMAGE_MODE;
  let nextCustomUrl = current.ogCustomImageUrl || '';
  let nextPreviewUrl = current.ogPreviewImageUrl || '';
  let nextPreviewSig = current.ogPreviewSig || '';
  let nextPreviewUpdatedAt = current.ogPreviewUpdatedAt || '';

  if (body?.clearCustomImage === true) {
    nextCustomUrl = '';
    if (nextMode === 'custom') nextMode = 'auto';
    nextPreviewUpdatedAt = now;
  }

  if (body?.customImageDataUrl !== undefined && body?.customImageDataUrl !== null && body?.customImageDataUrl !== '') {
    const validDataUrl = assertValidOgDataUrl(body.customImageDataUrl, 'custom land share image');
    let storedUrl = validDataUrl;
    if (typeof offloadImageFn === 'function') {
      const off = await offloadImageFn({
        dataUrl: validDataUrl,
        prefix: 'previews',
        id: `land-og-custom-${parcelCtx.parcelId}`
      });
      if (off?.url) storedUrl = off.url;
    }
    nextCustomUrl = storedUrl;
    if (body?.ogImageMode === undefined && body?.previewEnabled !== false) {
      nextMode = 'custom';
    }
    nextPreviewUpdatedAt = now;
  }

  if (body?.autoPreviewDataUrl !== undefined && body?.autoPreviewDataUrl !== null && body?.autoPreviewDataUrl !== '') {
    const validDataUrl = assertValidOgDataUrl(body.autoPreviewDataUrl, 'land 3D preview snapshot');
    let storedUrl = validDataUrl;
    if (typeof offloadImageFn === 'function') {
      const off = await offloadImageFn({
        dataUrl: validDataUrl,
        prefix: 'previews',
        id: `land-og-auto-v2-${parcelCtx.parcelId}`
      });
      if (off?.url) storedUrl = off.url;
    }
    nextPreviewUrl = storedUrl;
    nextPreviewSig = String(body?.contentSig || body?.ogPreviewSig || '').trim().slice(0, 96);
    nextPreviewUpdatedAt = now;
  }

  if (body?.previewEnabled === false) {
    nextMode = 'logo';
    nextPreviewUpdatedAt = now;
  } else if (body?.ogImageMode !== undefined) {
    nextMode = normalizeLandOgImageMode(body.ogImageMode);
    nextPreviewUpdatedAt = now;
  } else if (body?.previewEnabled === true && nextMode === 'logo') {
    nextMode = nextCustomUrl ? 'custom' : 'auto';
    nextPreviewUpdatedAt = now;
  }

  if (nextMode === 'custom' && !nextCustomUrl) {
    throw new McpServiceError(
      'Upload a custom share image first (recommended 1200×630 px).',
      400
    );
  }

  const effectiveOwnerSub = parcelCtx?.isAdminOverride
    ? current.ownerSub || user.id
    : user.id;
  const effectiveOwnerAddress = parcelCtx?.isAdminOverride
    ? current.ownerAddress || ownerAddress
    : ownerAddress;

  await db.run(
    `INSERT INTO land_settings (
      parcel_id, owner_sub, owner_address,
      allow_agent_erase, allow_contributor_edits, freeze_placements, require_approval,
      chat_access_mode, chat_allow_agents,
      og_image_mode, og_custom_image_url, og_preview_image_url, og_preview_sig, og_preview_updated_at,
      updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(parcel_id) DO UPDATE SET
      owner_sub = excluded.owner_sub,
      owner_address = excluded.owner_address,
      og_image_mode = excluded.og_image_mode,
      og_custom_image_url = excluded.og_custom_image_url,
      og_preview_image_url = excluded.og_preview_image_url,
      og_preview_sig = excluded.og_preview_sig,
      og_preview_updated_at = excluded.og_preview_updated_at,
      updated_at = excluded.updated_at`,
    [
      parcelCtx.parcelId,
      effectiveOwnerSub,
      effectiveOwnerAddress,
      current.allowAgentErase ? 1 : 0,
      current.allowContributorEdits ? 1 : 0,
      current.frozen ? 1 : 0,
      current.requireApproval ? 1 : 0,
      current.chatAccessMode,
      current.chatAllowAgents ? 1 : 0,
      nextMode,
      nextCustomUrl,
      nextPreviewUrl,
      nextPreviewSig,
      nextPreviewUpdatedAt || now,
      now
    ]
  );

  return {
    ok: true,
    parcelId: parcelCtx.parcelId,
    settings: await getLandSettingsInternal(db, parcelCtx.parcelId)
  };
}

/**
 * Stores a freshly rendered 1200×630 OG preview (with centered SPRAY.LAND logotype)
 * for an individual sculpture.
 * - Sculpture owners, creators, human land holders, and platform admins can always refresh/replace it.
 * - Any signed-in viewer may perform a one-time first-time backfill (`backfillOnly: true`) ONLY when
 *   the visible sculpture currently has no stored `og_preview_url`, using an atomic conditional UPDATE
 *   so existing previews can never be overwritten by non-owners.
 */
export async function updateSculptureOgPreview(
  db,
  { sculptureId, user, previewDataUrl, backfillOnly = false, offloadImageFn = null }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const cleanId = String(sculptureId || '').trim();
  if (!cleanId) throw new McpServiceError('Sculpture ID is required.', 400);

  const row = await db.get('SELECT * FROM sculptures WHERE id = ?', [cleanId]);
  if (!row) {
    throw new McpServiceError('Sculpture not found.', 404);
  }

  const isPlatformAdmin = Boolean(user?.is_admin || user?.isAdmin);
  const isCreatorMatch = Boolean(
    user?.id && row.creator_sub && String(row.creator_sub) === String(user.id)
  );
  let isAuthorizedModerator = isPlatformAdmin || isCreatorMatch;
  if (!isAuthorizedModerator) {
    try {
      await checkSculptureOrLandOwnership(db, {
        sculptureId: cleanId,
        user,
        allowHidden: true
      });
      isAuthorizedModerator = true;
    } catch (err) {
      const errStatus = err?.statusCode ?? err?.status;
      if (errStatus !== 403) throw err;
      isAuthorizedModerator = false;
    }
  }

  const existingOgUrl = String(row.og_preview_url || '').trim();
  if (!isAuthorizedModerator) {
    if (row.hidden) {
      throw new McpServiceError('Sculpture not found.', 404);
    }
    if (!backfillOnly || existingOgUrl) {
      throw new McpServiceError(
        'Only the sculpture owner, land owner, or an admin can replace an existing 3D OG preview.',
        403
      );
    }
  }

  const validDataUrl = assertValidOgDataUrl(previewDataUrl, 'sculpture OG preview');
  let storedUrl = validDataUrl;
  if (typeof offloadImageFn === 'function') {
    const off = await offloadImageFn({
      dataUrl: validDataUrl,
      prefix: 'previews',
      id: `sc-og-v2-${row.id}`
    });
    if (off?.url) storedUrl = off.url;
  }

  if (!isAuthorizedModerator) {
    await db.run(
      `UPDATE sculptures
          SET og_preview_url = ?
        WHERE id = ?
          AND hidden = 0
          AND (og_preview_url IS NULL OR og_preview_url = '')`,
      [storedUrl, row.id]
    );
    const updatedRow = await db
      .get('SELECT og_preview_url FROM sculptures WHERE id = ?', [row.id])
      .catch(() => null);
    const finalUrl = String(updatedRow?.og_preview_url || storedUrl).trim();
    return {
      ok: true,
      sculptureId: row.id,
      ogPreviewUrl: finalUrl,
      backfilled: finalUrl === storedUrl,
      alreadyPopulated: finalUrl !== storedUrl
    };
  }

  await db.run('UPDATE sculptures SET og_preview_url = ? WHERE id = ?', [storedUrl, row.id]);
  return {
    ok: true,
    sculptureId: row.id,
    ogPreviewUrl: storedUrl,
    backfilled: false,
    alreadyPopulated: false
  };
}

const MAX_SCULPTURE_THUMBNAIL_BYTES = 350 * 1024;
const MIN_SCULPTURE_THUMBNAIL_DIM = 32;
const MAX_SCULPTURE_THUMBNAIL_DIM = 512;

/**
 * Race-safe, strictly backfill-only uploader for a sculpture's compact square raster thumbnail
 * (`sculptures.preview_data_url`). Restricted to the sculpture creator, land owner, or admin so
 * untrusted viewers cannot spoof another artist's preview, and NEVER touches `og_preview_url`
 * (reserved for native 1200×630 widescreen social share cards) or overwrites an existing preview.
 */
export async function backfillSculptureThumbnailPreview(
  db,
  { sculptureId, user, previewDataUrl, offloadImageFn = null }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const cleanId = String(sculptureId || '').trim();
  if (!cleanId) throw new McpServiceError('Sculpture ID is required.', 400);

  const row = await db.get('SELECT * FROM sculptures WHERE id = ?', [cleanId]);
  if (!row) {
    throw new McpServiceError('Sculpture not found.', 404);
  }

  const isPlatformAdmin = Boolean(user?.is_admin || user?.isAdmin);
  const isCreatorMatch = Boolean(
    user?.id && row.creator_sub && String(row.creator_sub) === String(user.id)
  );
  let isAuthorized = isPlatformAdmin || isCreatorMatch;
  if (!isAuthorized) {
    try {
      await checkSculptureOrLandOwnership(db, {
        sculptureId: cleanId,
        user,
        allowHidden: true
      });
      isAuthorized = true;
    } catch (err) {
      const errStatus = err?.statusCode ?? err?.status;
      if (errStatus !== 403) throw err;
      isAuthorized = false;
    }
  }
  if (!isAuthorized) {
    if (row.hidden) {
      throw new McpServiceError('Sculpture not found.', 404);
    }
    throw new McpServiceError(
      'Only the sculpture owner, land owner, or an admin can save a sculpture thumbnail preview.',
      403
    );
  }

  const existingPreviewUrl = String(row.preview_data_url || '').trim();
  if (existingPreviewUrl) {
    return {
      ok: true,
      sculptureId: row.id,
      previewDataUrl: existingPreviewUrl,
      backfilled: false,
      alreadyPopulated: true
    };
  }

  const cleanDataUrl = String(previewDataUrl || '').trim();
  const decoded = decodeOgImageDataUrl(cleanDataUrl, { maxBytes: MAX_SCULPTURE_THUMBNAIL_BYTES });
  if (!decoded) {
    throw new McpServiceError(
      'Invalid sculpture thumbnail preview. Provide a PNG, JPEG, or WebP data URL under 350 KB.',
      400
    );
  }
  const dims = parseOgImageDimensions(decoded.bytes, decoded.mime);
  if (
    !dims ||
    dims.width < MIN_SCULPTURE_THUMBNAIL_DIM ||
    dims.height < MIN_SCULPTURE_THUMBNAIL_DIM ||
    dims.width > MAX_SCULPTURE_THUMBNAIL_DIM ||
    dims.height > MAX_SCULPTURE_THUMBNAIL_DIM
  ) {
    throw new McpServiceError(
      `Sculpture thumbnail dimensions must be between ${MIN_SCULPTURE_THUMBNAIL_DIM}×${MIN_SCULPTURE_THUMBNAIL_DIM} and ${MAX_SCULPTURE_THUMBNAIL_DIM}×${MAX_SCULPTURE_THUMBNAIL_DIM} px.`,
      400
    );
  }

  let storedUrl = cleanDataUrl;
  if (typeof offloadImageFn === 'function') {
    const off = await offloadImageFn({
      dataUrl: cleanDataUrl,
      prefix: 'previews',
      id: `sc-thumb-${row.id}`,
      maxBytes: MAX_SCULPTURE_THUMBNAIL_BYTES
    });
    if (off?.url) storedUrl = off.url;
  }

  await db.run(
    `UPDATE sculptures
        SET preview_data_url = ?
      WHERE id = ?
        AND (preview_data_url IS NULL OR preview_data_url = '')`,
    [storedUrl, row.id]
  );
  const updatedRow = await db
    .get('SELECT preview_data_url FROM sculptures WHERE id = ?', [row.id])
    .catch(() => null);
  const finalUrl = String(updatedRow?.preview_data_url || storedUrl).trim();
  return {
    ok: true,
    sculptureId: row.id,
    previewDataUrl: finalUrl,
    backfilled: finalUrl === storedUrl,
    alreadyPopulated: finalUrl !== storedUrl
  };
}

export async function listLandChatWhitelist(db, { parcelId, user }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  const [rows, eligibleVisitors, settings] = await Promise.all([
    db
      .all(
        `SELECT w.*, COALESCE(u.username, w.username, '') AS user_username,
                COALESCE(u.avatar_image, '') AS user_avatar,
                COALESCE(u.name, '') AS user_name,
                COALESCE(u.user_number, 0) AS user_number
         FROM land_chat_whitelist w
         LEFT JOIN users u ON u.id = w.user_sub
         WHERE w.parcel_id = ?
         ORDER BY w.created_at DESC`,
        [parcelCtx.parcelId]
      )
      .catch(() => []),
    findEligibleParcelVisitors(db, {
      parcelId: parcelCtx.parcelId,
      ownerSub: user.id
    }),
    getLandSettingsInternal(db, parcelCtx.parcelId)
  ]);
  return {
    parcelId: parcelCtx.parcelId,
    chatAccessMode: settings.chatAccessMode,
    chatAllowAgents: settings.chatAllowAgents,
    chatName: settings.chatName || '',
    whitelist: (rows || []).map(formatChatWhitelistRow),
    eligibleVisitors,
    settings
  };
}

export async function addLandChatWhitelistMember(db, { parcelId, user, body }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  const { candidate, missingInput } = await resolveUserAccountByIdentifier(db, body);
  if (missingInput) {
    throw new McpServiceError(
      'Enter a @username, email, or 0x wallet address (or pick a visitor/contributor).',
      400
    );
  }
  if (!candidate) throw new McpServiceError('Target user account was not found.', 404);
  if (candidate.id === user.id) {
    throw new McpServiceError('Land holder already has full chat access on this land.', 400);
  }

  const now = new Date().toISOString();
  const id = globalThis.crypto.randomUUID();
  const candidateAddr = candidate.custom_payout_address || candidate.wallet_address || '';

  await db.run(
    `INSERT INTO land_chat_whitelist (
      id, parcel_id, user_sub, username, email, wallet_address, added_by_sub, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(parcel_id, user_sub) DO UPDATE SET
      username = excluded.username,
      email = excluded.email,
      wallet_address = excluded.wallet_address,
      updated_at = excluded.updated_at`,
    [
      id,
      parcelCtx.parcelId,
      candidate.id,
      candidate.username || '',
      candidate.email || '',
      candidateAddr,
      user.id,
      now,
      now
    ]
  );

  const listRes = await listLandChatWhitelist(db, {
    parcelId: parcelCtx.parcelId,
    user
  });
  return {
    ok: true,
    member: listRes.whitelist.find((m) => m.userSub === candidate.id) || null,
    ...listRes
  };
}

export async function removeLandChatWhitelistMember(db, { parcelId, userSub, user }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) throw new McpServiceError('userSub is required.', 400);

  await db.run('DELETE FROM land_chat_whitelist WHERE parcel_id = ? AND user_sub = ?', [
    parcelCtx.parcelId,
    cleanSub
  ]);

  const listRes = await listLandChatWhitelist(db, {
    parcelId: parcelCtx.parcelId,
    user
  });
  return { ok: true, removedSub: cleanSub, ...listRes };
}

export async function listLandContributorsAndEligible(
  db,
  { parcelId, user, allowAdminOverride = false }
) {
  if (!user && !allowAdminOverride) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user, allowAdminOverride });
  const ownerSub = String(parcelCtx.parcelRow?.first_claimant_sub || user?.id || '').trim();
  const rows = await db.all(
    `SELECT lc.*, COALESCE(u.username, '') AS contributor_username, COALESCE(u.avatar_image, '') AS contributor_avatar
     FROM land_contributors lc
     LEFT JOIN users u ON u.id = lc.contributor_sub
     WHERE lc.parcel_id = ?
     ORDER BY lc.created_at DESC`,
    [parcelCtx.parcelId]
  );
  const eligibleVisitors = await findEligibleParcelVisitors(db, {
    parcelId: parcelCtx.parcelId,
    ownerSub
  });
  const settings = await getLandSettingsInternal(db, parcelCtx.parcelId);
  const landName = await getLatestParcelDisplayName(db, parcelCtx.parcelId);
  return {
    parcelId: parcelCtx.parcelId,
    landName,
    contributors: (rows || []).map(formatContributorRow),
    eligibleVisitors,
    settings
  };
}

export async function addLandContributor(
  db,
  { parcelId, user, body, allowAdminOverride = false, addedByAdmin = false }
) {
  if (!user && !allowAdminOverride) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user, allowAdminOverride });

  const { candidate, missingInput } = await resolveUserAccountByIdentifier(db, body);
  if (missingInput) {
    throw new McpServiceError(
      'Search and select a public account by @username (or pick an art contributor / IRL visitor).',
      400
    );
  }
  if (!candidate) {
    const rawIdent = String(
      body?.identifier || body?.username || body?.handle || body?.email || body?.walletAddress || ''
    ).trim();
    throw new McpServiceError(
      rawIdent
        ? `No account found matching "${rawIdent}". Search by @username to select a public account.`
        : 'Target user account was not found.',
      404
    );
  }

  const parcelOwnerSub = String(parcelCtx.parcelRow?.first_claimant_sub || '').trim();
  const isTargetOwner =
    (!allowAdminOverride && user?.id && candidate.id === user.id) ||
    (parcelOwnerSub && candidate.id === parcelOwnerSub);
  if (isTargetOwner) {
    throw new McpServiceError('Land holder already holds full ownership on this land.', 400);
  }

  const landLabel = await getLatestParcelDisplayName(db, parcelCtx.parcelId);
  const isPublicProfile = Number(candidate.profile_public ?? 1) !== 0;
  if (!allowAdminOverride && !isPublicProfile) {
    const eligibleVisitors = await findEligibleParcelVisitors(db, {
      parcelId: parcelCtx.parcelId,
      ownerSub: parcelOwnerSub || user?.id || ''
    });
    if (!eligibleVisitors.some((v) => v.userId === candidate.id)) {
      const targetHandle = resolvePublicUserHandle(candidate, {
        fallback: 'This account',
        includeAt: true
      });
      throw new McpServiceError(
        `${targetHandle} has a private profile and can only be added after making their profile public or interacting with "${landLabel}".`,
        403
      );
    }
  }

  const targetHandle = resolvePublicUserHandle(
    { id: candidate.id, username: candidate.username, name: candidate.name, userNumber: candidate.user_number },
    { fallback: 'Artist', includeAt: true }
  );

  const existingRow = await db
    .get(
      'SELECT id FROM land_contributors WHERE parcel_id = ? AND contributor_sub = ? LIMIT 1',
      [parcelCtx.parcelId, candidate.id]
    )
    .catch(() => null);

  if (existingRow) {
    const listRes = await listLandContributorsAndEligible(db, {
      parcelId: parcelCtx.parcelId,
      user,
      allowAdminOverride
    });
    return {
      ok: true,
      alreadyContributor: true,
      notified: false,
      notificationId: '',
      landName: landLabel,
      message: `${targetHandle} is already a Contributor on "${landLabel}".`,
      contributor: listRes.contributors.find((c) => c.contributorSub === candidate.id) || null,
      ...listRes
    };
  }

  const now = new Date().toISOString();
  const contributorId = globalThis.crypto.randomUUID();
  const candidateAddr = candidate.custom_payout_address || candidate.wallet_address || '';

  await db.run(
    `INSERT INTO land_contributors (
      id, parcel_id, contributor_sub, contributor_email, contributor_name,
      contributor_address, can_edit_sculptures, added_by_sub, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(parcel_id, contributor_sub) DO UPDATE SET
      contributor_email = excluded.contributor_email,
      contributor_name = excluded.contributor_name,
      contributor_address = excluded.contributor_address,
      can_edit_sculptures = 1,
      updated_at = excluded.updated_at`,
    [
      contributorId,
      parcelCtx.parcelId,
      candidate.id,
      candidate.email || '',
      candidate.name || 'Artist',
      candidateAddr,
      user?.id || parcelOwnerSub || 'admin',
      now,
      now
    ]
  );

  const actorHandle = user
    ? resolvePublicUserHandle(
        { id: user.id, username: user.username, name: user.name, userNumber: user.user_number },
        { fallback: addedByAdmin ? 'Admin' : 'Land Holder', includeAt: true }
      )
    : 'Admin';

  let notification = null;
  try {
    notification = await notifyLandContributorAdded(db, {
      contributorSub: candidate.id,
      parcelId: parcelCtx.parcelId,
      landName: landLabel,
      addedBySub: user?.id || '',
      addedByHandle: actorHandle,
      addedByRole: addedByAdmin ? 'admin' : 'owner',
      canEditSculptures: true
    });
  } catch {
    notification = null;
  }

  const listRes = await listLandContributorsAndEligible(db, {
    parcelId: parcelCtx.parcelId,
    user,
    allowAdminOverride
  });
  const notified = Boolean(notification?.id);
  return {
    ok: true,
    alreadyContributor: false,
    notified,
    notificationId: notification?.id || '',
    landName: landLabel,
    message: notified
      ? `Added ${targetHandle} as a Contributor on "${landLabel}" — notification sent.`
      : `Added ${targetHandle} as a Contributor on "${landLabel}".`,
    contributor: listRes.contributors.find((c) => c.contributorSub === candidate.id) || null,
    ...listRes
  };
}

export async function removeLandContributor(
  db,
  { parcelId, contributorSub, user, allowAdminOverride = false }
) {
  if (!user && !allowAdminOverride) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user, allowAdminOverride });
  const cleanSub = String(contributorSub || '').trim();
  if (!cleanSub) throw new McpServiceError('contributorSub is required.', 400);

  const prevRow = await db
    .get(
      `SELECT lc.*, COALESCE(u.username, '') AS contributor_username, COALESCE(u.avatar_image, '') AS contributor_avatar
       FROM land_contributors lc
       LEFT JOIN users u ON u.id = lc.contributor_sub
       WHERE lc.parcel_id = ? AND lc.contributor_sub = ?
       LIMIT 1`,
      [parcelCtx.parcelId, cleanSub]
    )
    .catch(() => null);

  await db.run('DELETE FROM land_contributors WHERE parcel_id = ? AND contributor_sub = ?', [
    parcelCtx.parcelId,
    cleanSub
  ]);

  const landLabel = await getLatestParcelDisplayName(db, parcelCtx.parcelId);
  const removedContributor = prevRow ? formatContributorRow(prevRow) : null;
  const removedLabel = removedContributor?.name || 'contributor';

  const listRes = await listLandContributorsAndEligible(db, {
    parcelId: parcelCtx.parcelId,
    user,
    allowAdminOverride
  });
  return {
    ok: true,
    removedSub: cleanSub,
    removedContributor,
    landName: landLabel,
    message: `Removed ${removedLabel} from "${landLabel}".`,
    ...listRes
  };
}

export async function directOwnerEraseLand(db, { parcelId, user, body }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  return applyEraseLand(db, {
    parcelCtx,
    ownerAddress: resolvePreferredOwnerWallet(user),
    reason: body?.reason || '',
    viaAgent: false
  });
}

export async function directOwnerCreateSculptureOnLand(
  db,
  { parcelId, user, body, pinSculptureFn, mintSculptureFn }
) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  const ownerAddress = resolvePreferredOwnerWallet(user);
  return applyCreateSculptureOnLand(db, {
    parcelCtx,
    ownerUser: user,
    ownerAddress,
    payload: body || {},
    pinSculptureFn,
    mintSculptureFn,
    proofSeed: `direct:${user.id}`
  });
}

export async function directOwnerDeleteSculpture(db, { sculptureId, user }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const perm = await checkSculptureOrLandOwnership(db, {
    sculptureId,
    user,
    allowHidden: true
  });
  return applyDeleteSculpture(db, {
    sculptureRow: perm.row,
    actorSub: user?.id || '',
    ownerAddress: resolvePreferredOwnerWallet(user) || perm.ownerAddress,
    isAdmin: Boolean(user?.is_admin)
  });
}

export async function directOwnerUpdateParcel(db, { parcelId, user, body }) {
  if (!user) throw new McpServiceError('Google sign-in required.', 401);
  const parcelCtx = await checkParcelOwnership(db, { parcelId, user });
  return applyUpdateParcel(db, {
    parcelCtx,
    ownerUser: user,
    ownerAddress: resolvePreferredOwnerWallet(user),
    payload: body || {}
  });
}
