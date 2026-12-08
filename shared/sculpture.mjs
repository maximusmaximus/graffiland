import { decodeGeohashBounds } from '../server/services/pol.mjs';
import { resolveLandDisplayName } from './landVolume.mjs';
import {
  extractPublicUsername,
  resolveActorAttribution,
  resolveSafeUserAvatar,
  sanitizeAgentDisplayName
} from './userDisplay.mjs';

const PAIRED_OWNER_SUB_EXPR = `
  COALESCE(
    CASE WHEN s.creator_sub LIKE 'agent:%' THEN (
      SELECT mp.owner_sub
      FROM mcp_pairings mp
      WHERE mp.owner_sub != ''
        AND mp.owner_sub NOT LIKE 'agent:%'
        AND (
          LOWER(mp.agent_address) = LOWER(SUBSTR(s.creator_sub, 7))
          OR LOWER(mp.owner_address) = LOWER(SUBSTR(s.creator_sub, 7))
        )
      ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' THEN (
      SELECT hu.id
      FROM users hu
      WHERE hu.id NOT LIKE 'agent:%'
        AND (
          LOWER(hu.wallet_address) = LOWER(SUBSTR(s.creator_sub, 7))
          OR LOWER(hu.custom_payout_address) = LOWER(SUBSTR(s.creator_sub, 7))
        )
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' THEN (
      SELECT sr.owner_sub
      FROM land_signature_requests sr
      WHERE sr.sculpture_id = s.id
        AND sr.status IN ('signed', 'executed', 'completed')
        AND sr.owner_sub != ''
        AND sr.owner_sub NOT LIKE 'agent:%'
      ORDER BY COALESCE(sr.updated_at, sr.created_at) DESC
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' AND COALESCE(l.layer_role, '') = 'steward_stage' AND COALESCE(pc.owner_sub, '') != '' AND pc.owner_sub NOT LIKE 'agent:%' THEN pc.owner_sub ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' AND COALESCE(l.layer_role, '') = 'steward_stage' AND COALESCE(lss.steward_sub, '') != '' AND lss.steward_sub NOT LIKE 'agent:%' THEN lss.steward_sub ELSE NULL END,
    ''
  )
`;

/**
 * Shared SELECT column list omitting `voxels_json` on lightweight list/spatial queries
 * so D1 / SQLite never reads large 3D voxel blobs when `includeVoxels=0`.
 */
export const SCULPTURE_BASE_COLUMNS_NO_VOXELS = `
  s.id, s.title, s.description, s.creator_sub, s.creator_name, s.creator_email, s.recipient_address,
  s.lat, s.lng, s.altitude, s.accuracy, s.heading, s.parcel_id, s.geohash, s.place_name, s.country, s.timezone,
  s.voxel_count, s.pol_score, s.pol_json, s.proof_hash, s.preview_data_url, s.og_preview_url,
  s.ipfs_metadata_cid, s.ipfs_model_cid, s.ipfs_image_cid, s.ipfs_gateway_url,
  s.chain_id, s.chain_name, s.contract_address, s.token_id, s.tx_hash, s.simulated_chain,
  s.royalty_bps, s.royalty_receiver, s.hidden, s.hidden_reason, s.hidden_by,
  s.terms_accepted_version, s.created_at
`;

export function buildSculptureSelectSql({
  includeVoxels = true,
  includeExtendedAttribution = true
} = {}) {
  const cols = includeVoxels ? 's.*' : SCULPTURE_BASE_COLUMNS_NO_VOXELS;
  const extendedCols = includeExtendedAttribution
    ? `,
      COALESCE(l.agent_id, '') AS layer_agent_id,
      COALESCE(l.agent_name, '') AS layer_agent_name,
      COALESCE(cu.email, '') AS creator_account_email,
      COALESCE(cu.show_agent_names, 0) AS creator_show_agent_names,
      COALESCE(aa.name, '') AS registered_agent_name,
      COALESCE(pu.id, '') AS paired_owner_sub,
      COALESCE(pu.username, '') AS paired_owner_username,
      COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
      COALESCE(pu.user_number, 0) AS paired_owner_user_number,
      COALESCE(pu.email, '') AS paired_owner_email,
      COALESCE(pu.show_agent_names, 0) AS paired_owner_show_agent_names,
      COALESCE((
        SELECT mp.agent_name
        FROM mcp_pairings mp
        WHERE s.creator_sub LIKE 'agent:%'
          AND mp.agent_name != ''
          AND (
            LOWER(mp.agent_address) = LOWER(SUBSTR(s.creator_sub, 7))
            OR LOWER(mp.owner_address) = LOWER(SUBSTR(s.creator_sub, 7))
          )
        ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
        LIMIT 1
      ), '') AS paired_agent_name,
      COALESCE((
        SELECT sr.agent_name
        FROM land_signature_requests sr
        WHERE sr.sculpture_id = s.id
          AND sr.action = 'create_sculpture'
          AND sr.status IN ('signed', 'executed', 'completed')
          AND sr.agent_name != ''
          AND sr.agent_name != 'mobile-delegated-publish'
          AND (sr.requested_by = 'agent' OR (sr.requested_by = 'guest_proposal' AND sr.agent_name LIKE '% via %'))
        ORDER BY COALESCE(sr.updated_at, sr.created_at) DESC
        LIMIT 1
      ), '') AS sig_agent_name`
    : `,
      COALESCE(l.agent_id, '') AS layer_agent_id,
      COALESCE(cu.email, '') AS creator_account_email,
      COALESCE(aa.name, '') AS registered_agent_name,
      COALESCE(pu.id, '') AS paired_owner_sub,
      COALESCE(pu.username, '') AS paired_owner_username,
      COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
      COALESCE(pu.user_number, 0) AS paired_owner_user_number,
      COALESCE(pu.email, '') AS paired_owner_email`;
  return `
    SELECT ${cols},
      (SELECT COUNT(*) FROM sculpture_chat_boards b
        LEFT JOIN sculptures bs ON bs.id = b.sculpture_id
        WHERE b.sculpture_id = s.id OR b.sculpture_id = s.parcel_id OR (s.parcel_id != '' AND bs.parcel_id = s.parcel_id AND bs.hidden = 0)) AS chat_initialized,
      (SELECT COUNT(*) FROM sculpture_chat_messages m
        LEFT JOIN sculptures ms ON ms.id = m.sculpture_id
        WHERE m.sculpture_id = s.id OR m.sculpture_id = s.parcel_id OR (s.parcel_id != '' AND ms.parcel_id = s.parcel_id AND ms.hidden = 0)) AS chat_message_count,
      (SELECT COUNT(*) FROM sculpture_chat_boards b
        LEFT JOIN sculptures bs ON bs.id = b.sculpture_id
        WHERE (b.sculpture_id = s.id OR b.sculpture_id = s.parcel_id OR (s.parcel_id != '' AND bs.parcel_id = s.parcel_id AND bs.hidden = 0))
          AND b.clue_prompt != '' AND b.clue_wrapped_json != '') AS chat_has_clue,
      (SELECT b.batch_seq FROM sculpture_pin_batches b WHERE b.sculpture_id = s.id) AS pin_batch_seq,
      (SELECT b.pin_count FROM sculpture_pin_batches b WHERE b.sculpture_id = s.id) AS pin_count,
      (SELECT b.ipfs_cid FROM sculpture_pin_batches b WHERE b.sculpture_id = s.id) AS pin_ipfs_cid,
      (SELECT b.ipfs_uri FROM sculpture_pin_batches b WHERE b.sculpture_id = s.id) AS pin_ipfs_uri,
      (SELECT b.updated_at FROM sculpture_pin_batches b WHERE b.sculpture_id = s.id) AS pin_updated_at,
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
      COALESCE(pc.custom_name, '') AS parcel_custom_name,
      COALESCE(cu.username, '') AS creator_username,
      COALESCE(cu.avatar_image, '') AS creator_avatar,
      COALESCE(cu.user_number, 0) AS creator_user_number${extendedCols}
     FROM sculptures s
     LEFT JOIN sculpture_models m ON m.sculpture_id = s.id
     LEFT JOIN sculpture_anchors a ON a.sculpture_id = s.id
     LEFT JOIN sculpture_layers l ON l.sculpture_id = s.id
     LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
     LEFT JOIN land_steward_state lss ON lss.parcel_id = s.parcel_id
     LEFT JOIN users cu ON cu.id = s.creator_sub
     LEFT JOIN agent_accounts aa ON aa.agent_id = s.creator_sub
     LEFT JOIN users pu ON pu.id = ${PAIRED_OWNER_SUB_EXPR}
  `;
}

export const SCULPTURES_MAX_PAGE_LIMIT = 500;

/**
 * Parses a geographic bounding box query value `"west,south,east,north"` (GeoJSON / WMS order).
 * Supports antimeridian-crossing boxes (`west > east`). Returns `null` if malformed/out of range.
 */
export function parseSpatialBboxParam(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const west = Number(raw.west);
    const south = Number(raw.south);
    const east = Number(raw.east);
    const north = Number(raw.north);
    if (
      !Number.isFinite(west) ||
      !Number.isFinite(south) ||
      !Number.isFinite(east) ||
      !Number.isFinite(north)
    ) {
      return null;
    }
    if (south < -90 || north > 90 || south > north || west < -180 || west > 180 || east < -180 || east > 180) {
      return null;
    }
    return { west, south, east, north };
  }
  const str = String(raw).trim();
  if (!str) return null;
  const parts = str.split(',').map((s) => s.trim());
  if (parts.length !== 4 || parts.some((p) => p === '')) return null;
  const [west, south, east, north] = parts.map(Number);
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(south) ||
    !Number.isFinite(east) ||
    !Number.isFinite(north)
  ) {
    return null;
  }
  if (
    south < -90 ||
    north > 90 ||
    south > north ||
    west < -180 ||
    west > 180 ||
    east < -180 ||
    east > 180
  ) {
    return null;
  }
  return { west, south, east, north };
}

/**
 * Parses optional `limit` / `offset` query values for backwards-compatible endpoint pagination.
 */
export function parseSculpturePaginationParams(
  { limit = null, offset = null } = {},
  { maxLimit = SCULPTURES_MAX_PAGE_LIMIT } = {}
) {
  const hasLimit = limit !== null && limit !== undefined && String(limit).trim() !== '';
  const hasOffset = offset !== null && offset !== undefined && String(offset).trim() !== '';
  if (!hasLimit && !hasOffset) {
    return { hasPagination: false, limit: null, offset: 0 };
  }
  const parsedLimit = hasLimit ? Math.floor(Number(limit)) : maxLimit;
  const safeLimit =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.max(1, Math.min(maxLimit, parsedLimit))
      : maxLimit;
  const parsedOffset = hasOffset ? Math.floor(Number(offset)) : 0;
  const safeOffset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;
  return { hasPagination: true, limit: safeLimit, offset: safeOffset };
}

/**
 * Computes a conservative padded geographic bounding box (`{ west, south, east, north }`)
 * around a map camera center & zoom level for fast viewport-first sculpture streaming.
 */
export function buildViewportBboxFromCenter({
  lat = null,
  lng = null,
  zoom = 15,
  padFactor = 2.2
} = {}) {
  const cLat = Number(lat);
  const cLng = Number(lng);
  if (!Number.isFinite(cLat) || !Number.isFinite(cLng)) return null;
  const z = Number.isFinite(Number(zoom)) ? Math.max(1, Math.min(22, Number(zoom))) : 15;
  const pad = Math.max(1, Math.min(6, Number(padFactor) || 2.2));
  // ~180° / 2^z approximates half-screen latitude degrees at standard desktop/mobile viewports
  const halfLat = Math.max(0.008, Math.min(85, (180 / Math.pow(2, z)) * 1.4 * pad));
  const cosLat = Math.max(0.2, Math.abs(Math.cos((cLat * Math.PI) / 180)));
  const halfLng = Math.max(0.01, Math.min(179, (halfLat / cosLat) * 1.45));
  const south = Math.max(-85, Number((cLat - halfLat).toFixed(5)));
  const north = Math.min(85, Number((cLat + halfLat).toFixed(5)));
  let west = cLng - halfLng;
  let east = cLng + halfLng;
  if (halfLng >= 179) {
    west = -180;
    east = 180;
  } else {
    if (west < -180) west += 360;
    if (east > 180) east -= 360;
  }
  return {
    west: Number(west.toFixed(5)),
    south,
    east: Number(east.toFixed(5)),
    north
  };
}

export function buildSpatialBoundingWhere({
  lat = null,
  lng = null,
  radiusMeters = null,
  parcel = '',
  bbox = null
} = {}) {
  const clauses = ['s.hidden = 0'];
  const params = [];
  const cleanParcel = String(parcel || '').trim().toUpperCase();
  if (cleanParcel) {
    clauses.push('s.parcel_id = ?');
    params.push(cleanParcel);
  }
  const parsedBbox = bbox ? parseSpatialBboxParam(bbox) : null;
  if (parsedBbox) {
    clauses.push('s.lat BETWEEN ? AND ?');
    params.push(parsedBbox.south, parsedBbox.north);
    if (parsedBbox.west <= parsedBbox.east) {
      clauses.push('s.lng BETWEEN ? AND ?');
      params.push(parsedBbox.west, parsedBbox.east);
    } else {
      // Antimeridian-crossing viewport
      clauses.push('(s.lng >= ? OR s.lng <= ?)');
      params.push(parsedBbox.west, parsedBbox.east);
    }
  }
  if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(radiusMeters) && radiusMeters > 0) {
    const padLat = radiusMeters / 111320 + 0.0005;
    const cosLat = Math.max(0.15, Math.abs(Math.cos((lat * Math.PI) / 180)));
    const padLng = radiusMeters / (111320 * cosLat) + 0.0005;
    clauses.push('s.lat BETWEEN ? AND ?');
    params.push(lat - padLat, lat + padLat);
    clauses.push('s.lng BETWEEN ? AND ?');
    params.push(lng - padLng, lng + padLng);
  }
  return { whereSql: clauses.join(' AND '), params };
}

export function computeVerticalBounds(voxels = []) {
  if (!Array.isArray(voxels) || voxels.length === 0) {
    return { minY: 0, maxY: 0 };
  }
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of voxels) {
    const y = Number(v?.y);
    if (!Number.isFinite(y)) continue;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minY)) return { minY: 0, maxY: 0 };
  return {
    minY: Math.round(minY * 1000) / 1000,
    maxY: Math.round(maxY * 1000) / 1000
  };
}

export function serializeSculptureRow(
  row,
  {
    includeAdminFields = false,
    includeVoxels = true,
    compact = false,
    transfers = undefined,
    viewerCanContribute = undefined,
    viewerIsLandOwner = undefined,
    parcelFrozen = undefined
  } = {}
) {
  const pol = JSON.parse(row.pol_json || '{}');
  const elevation = pol.elevation || {
    deviceAltitudeMeters: row.altitude ?? null,
    altitudeAccuracyMeters: null,
    altitudeSource: row.altitude !== null && row.altitude !== undefined ? 'device-sensor' : 'unavailable',
    terrainElevationMeters: null,
    anchorAltitudeMeters: row.altitude ?? null,
    heightAboveGroundMeters: null,
    sculptureVerticalMinM: 0,
    sculptureVerticalMaxM: 0
  };
  const customFormat = row.custom_model_format || '';
  const isCustom3d = Boolean(customFormat);
  const parsedMeshStats = row.mesh_stats_json
    ? (() => {
        try {
          const parsed = JSON.parse(row.mesh_stats_json);
          return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
          return null;
        }
      })()
    : null;
  const rawTransformScale =
    parsedMeshStats?.transformScale !== undefined && parsedMeshStats?.transformScale !== null
      ? Number(parsedMeshStats.transformScale)
      : isCustom3d && row.custom_model_scale !== undefined && row.custom_model_scale !== null
      ? Number(row.custom_model_scale)
      : 1;
  const effectiveScale =
    Number.isFinite(rawTransformScale) && rawTransformScale > 0
      ? Math.max(0.1, Math.min(60, Math.round(rawTransformScale * 10000) / 10000))
      : 1;

  const rawSigAgent = String(row.sig_agent_name || '').trim();
  const parsedSigAgent = rawSigAgent.includes(' via ')
    ? rawSigAgent.split(' via ').slice(1).join(' via ').trim()
    : rawSigAgent;
  const internalEmails = [
    row.creator_email || '',
    row.creator_account_email || '',
    row.paired_owner_email || ''
  ].filter(Boolean);
  const rawAgentCandidate =
    sanitizeAgentDisplayName(row.layer_agent_name || '', internalEmails) ||
    sanitizeAgentDisplayName(parsedSigAgent, internalEmails) ||
    sanitizeAgentDisplayName(row.paired_agent_name || '', internalEmails) ||
    sanitizeAgentDisplayName(row.registered_agent_name || '', internalEmails);
  const isAiPlaced = Boolean(
    String(row.creator_sub || '').startsWith('agent:') ||
      String(row.layer_role || '') === 'steward_stage' ||
      String(row.layer_agent_id || '').trim() ||
      String(row.layer_agent_name || '').trim() ||
      Boolean(parsedSigAgent && parsedSigAgent.toLowerCase() !== 'mobile-delegated-publish') ||
      row.is_ai_placed === true ||
      Number(row.is_ai_placed || 0) === 1
  );
  const showAgentNamesPref = Boolean(
    row.paired_owner_sub
      ? Number(row.paired_owner_show_agent_names || 0) === 1
      : Number(row.creator_show_agent_names || 0) === 1
  );

  const attribution = resolveActorAttribution(
    {
      id: row.creator_sub,
      username: row.creator_username || '',
      creatorName: row.creator_name || '',
      avatarImage: row.creator_avatar || '',
      userNumber: row.creator_user_number || 0,
      email: row.creator_email || row.creator_account_email || '',
      pairedOwnerSub: row.paired_owner_sub || '',
      pairedOwnerUsername: row.paired_owner_username || '',
      pairedOwnerAvatar: row.paired_owner_avatar || '',
      pairedOwnerUserNumber: row.paired_owner_user_number || 0,
      pairedOwnerEmail: row.paired_owner_email || '',
      isAiPlaced,
      layerRole: row.layer_role || 'artist_work',
      agentName: rawAgentCandidate,
      showAgentNames: showAgentNamesPref
    },
    { fallback: 'Creator', includeAt: true }
  );

  const creatorUsername =
    attribution.primaryUsername ||
    extractPublicUsername({
      username: row.paired_owner_username || row.creator_username || '',
      creatorName: row.creator_name || ''
    });
  const creatorAvatar =
    attribution.avatar ||
    resolveSafeUserAvatar(row.paired_owner_avatar || row.creator_avatar || '');
  const safeCreatorName = attribution.displayHandle;

  const customModelCid = row.custom_model_cid || row.ipfs_model_cid || '';
  const modelCacheTag = customModelCid
    ? `?cid=${encodeURIComponent(String(customModelCid).slice(0, 16))}`
    : `?rev=${Number(row.current_rev || 1)}`;

  const normalizeTilt = (raw) => {
    const n = Number(raw ?? 0);
    if (!Number.isFinite(n) || n === 0) return 0;
    let wrapped = ((n + 180) % 360 + 360) % 360 - 180;
    if (wrapped === -180 && n > 0) wrapped = 180;
    return Math.round(wrapped * 100) / 100;
  };
  const effectivePitch = normalizeTilt(parsedMeshStats?.transformPitch);
  const effectiveRoll = normalizeTilt(parsedMeshStats?.transformRoll);

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    creatorSub: row.creator_sub,
    creatorName: safeCreatorName,
    creatorUsername,
    creatorAvatar,
    isAiPlaced: attribution.isAiPlaced,
    collaboratorSub: attribution.primarySub,
    collaboratorUsername: attribution.primaryUsername,
    collaboratorHandle: attribution.primaryHandle,
    collaboratorNote: attribution.collaboratorNote,
    showAgentName: attribution.showAgentName,
    agentName: attribution.agentName,
    ...(includeAdminFields ? { creatorEmail: row.creator_email } : {}),
    recipientAddress: row.recipient_address,
    ownerAddress: row.recipient_address,
    modelType: isCustom3d ? 'custom-3d' : 'voxel',
    scale: effectiveScale,
    ...(isCustom3d
      ? {
          customModel: {
            format: customFormat,
            mimeType: row.custom_model_mime || 'model/gltf-binary',
            sourceType: row.custom_model_source_type || 'ipfs',
            externalUrl: row.custom_model_url || '',
            ipfsCid: customModelCid,
            ipfsUri: row.custom_model_uri || `ipfs://${row.ipfs_model_cid}`,
            downloadUrl: `/api/sculptures/${row.id}/model${modelCacheTag}`,
            scale: effectiveScale,
            rotationY: Number(row.custom_model_rotation_y || 0),
            byteLength: Number(row.custom_model_bytes || 0)
          }
        }
      : { customModel: null }),
    modelGlbUrl:
      isCustom3d && customFormat !== 'glb'
        ? `/api/sculptures/${row.id}/model${modelCacheTag}`
        : isCustom3d
        ? `/api/sculptures/${row.id}/model.glb${modelCacheTag}`
        : `/api/sculptures/${row.id}/model.glb`,
    metadataUrl: `/api/sculptures/${row.id}/metadata.json`,
    lat: row.lat,
    lng: row.lng,
    altitude: row.altitude,
    elevation,
    accuracy: row.accuracy,
    heading: row.heading,
    parcelId: row.parcel_id,
    parcelName: String(row.parcel_custom_name || '').trim(),
    landDisplayName: resolveLandDisplayName({
      customName: row.parcel_custom_name || '',
      placeName: row.place_name || '',
      firstSculptureTitle: row.title || ''
    }),
    geohash: row.geohash,
    ...(compact ? {} : { parcelBounds: decodeGeohashBounds(row.geohash) }),
    anchorOffset: {
      dx: Number(row.anchor_dx || 0),
      dy: Number(row.anchor_dy || 0),
      dz: Number(row.anchor_dz || 0),
      yaw: Number(row.anchor_yaw || 0),
      pitch: effectivePitch,
      roll: effectiveRoll,
      scale: effectiveScale
    },
    currentRev: Number(row.current_rev || 1),
    lastErc4906TxHash: row.last_erc4906_tx_hash || '',
    layerRole: row.layer_role || 'artist_work',
    questId: row.layer_quest_id || '',
    plinthSlotId: row.layer_plinth_slot_id || '',
    qualifiesForContributorPool:
      row.qual_contributor !== undefined ? Boolean(row.qual_contributor) : true,
    ...(parsedMeshStats ? { meshStats: parsedMeshStats } : {}),
    placeName: row.place_name,
    country: row.country,
    timezone: row.timezone,
    voxelCount: row.voxel_count,
    ...(includeVoxels ? { voxels: JSON.parse(row.voxels_json || '[]') } : {}),
    polScore: row.pol_score,
    ...(compact ? {} : { proofOfLocation: pol, proofHash: row.proof_hash }),
    previewDataUrl: row.preview_data_url,
    ogPreviewUrl: row.og_preview_url || '',
    ipfs: compact
      ? {
          modelCid: row.ipfs_model_cid || '',
          imageCid: row.ipfs_image_cid || '',
          gatewayUrl: row.ipfs_gateway_url || ''
        }
      : {
          metadataCid: row.ipfs_metadata_cid,
          modelCid: row.ipfs_model_cid,
          imageCid: row.ipfs_image_cid,
          metadataUri: `ipfs://${row.ipfs_metadata_cid}`,
          modelUri: `ipfs://${row.ipfs_model_cid}`,
          imageUri: `ipfs://${row.ipfs_image_cid}`,
          gatewayUrl: row.ipfs_gateway_url
        },
    ...(Array.isArray(transfers) ? { transfers } : {}),
    chain: {
      chainId: row.chain_id,
      chainName: row.chain_name,
      contractAddress: row.contract_address,
      tokenId: row.token_id,
      txHash: row.tx_hash,
      simulated: Boolean(row.simulated_chain),
      royaltyBps: row.royalty_bps,
      royaltyPercent: row.royalty_bps / 100,
      royaltyReceiver: row.royalty_receiver
    },
    hidden: Boolean(row.hidden),
    ...(row.chat_message_count !== undefined || row.chat_initialized !== undefined
      ? {
          chatSummary: {
            initialized: Boolean(row.chat_initialized),
            messageCount: Number(row.chat_message_count || 0),
            hasClue: Boolean(row.chat_has_clue)
          }
        }
      : {}),
    ...(row.pin_batch_seq !== undefined ||
    row.pin_count !== undefined ||
    row.pin_ipfs_cid !== undefined
      ? {
          pinSummary: {
            hasPins: Number(row.pin_count || 0) > 0 && Boolean(row.pin_ipfs_cid),
            batchSeq: Number(row.pin_batch_seq || 0),
            pinCount: Number(row.pin_count || 0),
            ipfsCid: row.pin_ipfs_cid || '',
            ipfsUri: row.pin_ipfs_uri || '',
            updatedAt: row.pin_updated_at || ''
          }
        }
      : {}),
    ...(includeAdminFields
      ? {
          hiddenReason: row.hidden_reason || '',
          hiddenBy: row.hidden_by || ''
        }
      : row.hidden
      ? {
          hiddenReason: row.hidden_reason || ''
        }
      : {}),
    ...(viewerCanContribute !== undefined
      ? { viewerCanContribute: Boolean(viewerCanContribute) }
      : {}),
    ...(viewerIsLandOwner !== undefined
      ? { viewerIsLandOwner: Boolean(viewerIsLandOwner) }
      : {}),
    ...(parcelFrozen !== undefined ? { parcelFrozen: Boolean(parcelFrozen) } : {}),
    termsAcceptedVersion: row.terms_accepted_version,
    createdAt: row.created_at
  };
}

/**
 * Builds a strictly public, PII-free metadata object for UI inspection & clipboard export.
 * Explicitly excludes private/admin/internal fields (`creatorEmail`, `creatorSub`, `hiddenBy`,
 * `hiddenReason`, `viewerIsLandOwner`, `viewerCanContribute`, raw `voxels`, `previewDataUrl`).
 * @param {any} sculpture
 * @param {{ ownerAddress?: string, elevation?: any, parcelFrozen?: boolean }} [options]
 */
export function buildSafePublicSculptureMetadata(
  sculpture,
  { ownerAddress = '', elevation = null, parcelFrozen = false } = {}
) {
  if (!sculpture || typeof sculpture !== 'object') return {};
  const resolvedOwnerAddr =
    ownerAddress || sculpture.recipientAddress || sculpture.ownerAddress || '';
  const resolvedElevation =
    elevation ?? sculpture.elevation ?? sculpture.proofOfLocation?.elevation ?? null;
  return {
    id: sculpture.id,
    title: sculpture.title,
    description: sculpture.description,
    creatorName: sculpture.creatorName,
    creatorUsername: sculpture.creatorUsername || '',
    ownerAddress: resolvedOwnerAddr,
    parcelId: sculpture.parcelId,
    geohash: sculpture.geohash,
    coordinates: {
      lat: sculpture.lat,
      lng: sculpture.lng,
      altitude: sculpture.altitude
    },
    elevation: resolvedElevation,
    modelType: sculpture.modelType,
    voxelCount: sculpture.voxelCount,
    customModel: sculpture.customModel || null,
    meshStats: sculpture.meshStats || null,
    anchorOffset: sculpture.anchorOffset || { dx: 0, dy: 0, dz: 0, yaw: 0 },
    layerRole: sculpture.layerRole,
    currentRev: sculpture.currentRev || 1,
    hidden: Boolean(sculpture.hidden),
    parcelFrozen: Boolean(parcelFrozen),
    polScore: sculpture.polScore,
    proofHash: sculpture.proofHash,
    ipfs: sculpture.ipfs,
    chain: sculpture.chain,
    createdAt: sculpture.createdAt
  };
}

export function buildIpfsMetadata({
  sculptureId,
  title,
  description,
  imageUri,
  modelUri,
  modelMimeType = 'model/gltf-binary',
  modelFormat = 'glb',
  voxelJsonUri,
  publicUrl,
  voxels,
  locationBundle,
  creatorAddress,
  royaltyBps,
  royaltyReceiver
}) {
  const elev = locationBundle.elevation || {};
  const attrs = [
    { trait_type: 'Virtual Land Parcel', value: locationBundle.parcelId },
    { trait_type: 'Geohash', value: locationBundle.geohash },
    { trait_type: 'City', value: locationBundle.geoInfo.city || 'Unknown' },
    { trait_type: 'Country', value: locationBundle.geoInfo.country || 'Unknown' },
    { trait_type: 'Model Format', value: String(modelFormat || 'glb').toUpperCase() },
    { trait_type: 'Voxel Count', display_type: 'number', value: voxels.length },
    { trait_type: 'Proof of Location Score', display_type: 'number', value: locationBundle.score },
    {
      trait_type: 'Camera-Gyro Flow Match',
      display_type: 'boost_percentage',
      value: Math.round((locationBundle.proofBundle.sensors.opticalFlowCorrelation || 0) * 100)
    },
    { trait_type: 'Solar Regime', value: locationBundle.solar.regime },
    { trait_type: 'Resale Fee', value: `${royaltyBps / 100}%` }
  ];

  if (elev.anchorAltitudeMeters !== null && elev.anchorAltitudeMeters !== undefined) {
    attrs.push({
      trait_type: 'Anchor Elevation (m)',
      display_type: 'number',
      value: elev.anchorAltitudeMeters
    });
  }
  if (elev.heightAboveGroundMeters !== null && elev.heightAboveGroundMeters !== undefined) {
    attrs.push({
      trait_type: 'Height Above Ground (m)',
      display_type: 'number',
      value: elev.heightAboveGroundMeters
    });
  }

  return {
    name: title,
    description,
    image: imageUri,
    animation_url: modelUri,
    animation_mime_type: modelMimeType,
    ...(voxelJsonUri ? { voxel_model_uri: voxelJsonUri } : {}),
    external_url: `${publicUrl}/?sculpture=${sculptureId}`,
    seller_fee_basis_points: royaltyBps,
    fee_recipient: royaltyReceiver,
    properties: {
      category: '3d-model',
      files: [
        { uri: modelUri, type: modelMimeType },
        { uri: imageUri, type: 'image/png' }
      ]
    },
    royalty: {
      standard: 'ERC-2981',
      resale_fee_bps: royaltyBps,
      resale_fee_percent: royaltyBps / 100,
      recipient: royaltyReceiver
    },
    virtual_land: {
      parcel_id: locationBundle.parcelId,
      geohash: locationBundle.geohash,
      bounds: locationBundle.parcelBounds,
      claimant: creatorAddress,
      anchor_elevation_meters: elev.anchorAltitudeMeters ?? null
    },
    location: {
      latitude: locationBundle.lat,
      longitude: locationBundle.lng,
      altitude_meters: locationBundle.altitude,
      altitude_accuracy_meters: elev.altitudeAccuracyMeters ?? null,
      altitude_source: elev.altitudeSource || 'unavailable',
      terrain_elevation_meters: elev.terrainElevationMeters ?? null,
      height_above_ground_meters: elev.heightAboveGroundMeters ?? null,
      sculpture_vertical_min_m: elev.sculptureVerticalMinM ?? 0,
      sculpture_vertical_max_m: elev.sculptureVerticalMaxM ?? 0,
      gps_accuracy_meters: locationBundle.accuracy,
      compass_heading_deg: locationBundle.heading,
      timezone: locationBundle.timezone,
      place_name: locationBundle.geoInfo.placeName,
      neighborhood: locationBundle.geoInfo.neighborhood,
      road: locationBundle.geoInfo.road,
      city: locationBundle.geoInfo.city,
      state: locationBundle.geoInfo.state,
      country: locationBundle.geoInfo.country,
      country_code: locationBundle.geoInfo.countryCode,
      postcode: locationBundle.geoInfo.postcode,
      display_name: locationBundle.geoInfo.displayName,
      solar_altitude_deg: locationBundle.solar.solarAltitudeDeg,
      solar_azimuth_deg: locationBundle.solar.solarAzimuthDeg ?? null,
      solar_regime: locationBundle.solar.regime
    },
    proof_of_location: {
      hash: locationBundle.proofHash,
      score: locationBundle.score,
      verified: locationBundle.verified,
      ...locationBundle.proofBundle
    },
    attributes: attrs
  };
}

export function buildContractMetadata({
  publicUrl,
  apiOrigin,
  royaltyBps = 500,
  royaltyReceiver,
  contractAddress,
  chain
}) {
  return {
    name: 'GRAFFILAND 3D',
    symbol: 'GLAND',
    description:
      'Location-anchored 3D voxel graffiti sculptures and Geohash Virtual Land deeds verified by Camera + GPS Proof of Location on Robinhood Chain.',
    image: `${publicUrl}/icon-512.png`,
    external_link: publicUrl,
    seller_fee_basis_points: royaltyBps,
    fee_recipient: royaltyReceiver,
    royalties: {
      standard: 'ERC-2981',
      bps: royaltyBps,
      percent: royaltyBps / 100,
      recipient: royaltyReceiver
    },
    contract: {
      address: contractAddress || null,
      chainId: chain?.chainId || 46630,
      chainName: chain?.name || 'Robinhood Chain Testnet',
      standards: ['ERC-721', 'ERC-721Enumerable', 'ERC-721URIStorage', 'ERC-4906', 'ERC-2981', 'EIP-7572'],
      tokenMetadataEndpoint: `${apiOrigin}/api/tokens/{id}.json`
    }
  };
}

export function formatMarketplaceTokenMetadata(row, { apiOrigin, publicUrl }) {
  const s = serializeSculptureRow(row, { includeVoxels: false });
  const glbUrl = s.customModel?.downloadUrl
    ? `${apiOrigin}${s.customModel.downloadUrl}`
    : `${apiOrigin}/api/sculptures/${s.id}/model.glb`;
  const modelMime = s.customModel?.mimeType || 'model/gltf-binary';
  const imageUrl = s.ipfs?.imageCid
    ? `${apiOrigin}/ipfs/${s.ipfs.imageCid}`
    : `${publicUrl}/icon-512.png`;
  const pol = s.proofOfLocation || {};
  const elev = s.elevation || {};
  const geo = pol.geoInfo || {};
  const attrs = [
    { trait_type: 'Virtual Land Parcel', value: s.parcelId },
    { trait_type: 'Geohash', value: s.geohash },
    { trait_type: 'City', value: geo.city || s.placeName || 'Unknown' },
    { trait_type: 'Country', value: s.country || geo.country || 'Unknown' },
    { trait_type: 'Voxel Count', display_type: 'number', value: s.voxelCount },
    { trait_type: 'Proof of Location Score', display_type: 'number', value: s.polScore },
    { trait_type: 'Resale Fee', value: `${s.chain.royaltyPercent}%` }
  ];
  if (elev.anchorAltitudeMeters !== null && elev.anchorAltitudeMeters !== undefined) {
    attrs.push({
      trait_type: 'Anchor Elevation (m)',
      display_type: 'number',
      value: elev.anchorAltitudeMeters
    });
  }
  return {
    name: s.title,
    description: s.description,
    image: imageUrl,
    animation_url: glbUrl,
    animation_mime_type: modelMime,
    external_url: `${publicUrl}/?sculpture=${s.id}`,
    seller_fee_basis_points: s.chain.royaltyBps,
    fee_recipient: s.chain.royaltyReceiver,
    owner: s.recipientAddress,
    token_id: s.chain.tokenId,
    contract_address: s.chain.contractAddress,
    chain_id: s.chain.chainId,
    properties: {
      category: '3d-model',
      files: [
        { uri: glbUrl, type: modelMime },
        { uri: imageUrl, type: 'image/png' }
      ]
    },
    royalty: {
      standard: 'ERC-2981',
      resale_fee_bps: s.chain.royaltyBps,
      resale_fee_percent: s.chain.royaltyPercent,
      recipient: s.chain.royaltyReceiver
    },
    virtual_land: {
      parcel_id: s.parcelId,
      geohash: s.geohash,
      bounds: s.parcelBounds,
      current_owner: s.recipientAddress,
      anchor_elevation_meters: elev.anchorAltitudeMeters ?? null
    },
    location: {
      latitude: s.lat,
      longitude: s.lng,
      altitude_meters: s.altitude,
      altitude_accuracy_meters: elev.altitudeAccuracyMeters ?? null,
      altitude_source: elev.altitudeSource || 'unavailable',
      terrain_elevation_meters: elev.terrainElevationMeters ?? null,
      height_above_ground_meters: elev.heightAboveGroundMeters ?? null,
      sculpture_vertical_min_m: elev.sculptureVerticalMinM ?? 0,
      sculpture_vertical_max_m: elev.sculptureVerticalMaxM ?? 0,
      place_name: s.placeName || geo.placeName || '',
      country: s.country || geo.country || '',
      timezone: s.timezone || ''
    },
    proof_of_location_hash: s.proofHash,
    attributes: attrs
  };
}
