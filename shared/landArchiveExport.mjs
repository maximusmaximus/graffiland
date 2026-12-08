// @ts-check
/**
 * Zero-PII Open-Data Virtual Lands Archive exporter & privacy leak gate.
 *
 * Reuses `classifyParcelForMainnet` / `resolveParcelBytes32` from `./mainnetSnapshot.mjs`
 * and `resolveLandDisplayName` / `slugifyLandTitle` from `./landVolume.mjs`.
 *
 * Security invariant:
 *   - Explicit public column allow-list ONLY (never SELECT *).
 *   - Strips hidden sculptures, hidden triggers/links, `unlock_secret_hash`,
 *     emails, `encrypted_wallet_json`, raw OAuth `google:...` subjects, and
 *     respects both `users.profile_public` and `users.show_agent_names`.
 *   - Every emitted payload passes `auditPublicArchiveZeroPii()` fail-closed.
 */

import { CATALOG_MANIFEST } from './catalogManifest.mjs';
import { CATALOG_SOURCES } from './catalogSearchService.mjs';
import { resolveLandDisplayName, slugifyLandTitle } from './landVolume.mjs';
import {
  classifyParcelForMainnet,
  normalizeWalletAddress,
  resolveParcelBytes32
} from './mainnetSnapshot.mjs';

export const OPEN_LANDS_ARCHIVE_SCHEMA_VERSION = 'sprayland.open-lands-archive.v1';
export const DEFAULT_LANDS_ARCHIVE_REPO = 'maximusmaximus/sprayland-lands-archive';

const METERS_PER_DEG_LAT = 111320;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const OAUTH_SUB_RE = /\bgoogle:\d{8,}\b/i;
const JWT_RE = /^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;
const FORBIDDEN_PUBLIC_KEY_RE =
  /^(email|creator_email|encrypted_wallet_json|password|passkey|session_secret|private_key|creator_sub|owner_sub|steward_sub|first_claimant_sub|first_human_sub|last_human_interaction_sub|created_by_sub|updated_by_sub|contributor_sub|unlock_secret_hash|creator_signature|push_subscription|clue_answer|clue_wrapped_json|inline_b64)$/i;

function parseJsonSafe(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/**
 * Deterministic SHA-256 hex digest using Web Crypto (works identically in Node 24 & Workers).
 * @param {string} text
 */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Recursive fail-closed Zero-PII & secret leak gate for public open-data exports.
 * @param {any} value
 * @param {string} [rootPath]
 * @returns {{ ok: boolean, violations: string[] }}
 */
export function auditPublicArchiveZeroPii(value, rootPath = '$') {
  /** @type {string[]} */
  const violations = [];

  const visit = (node, nodePath) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      if (EMAIL_RE.test(node)) {
        violations.push(`${nodePath}: email-like pattern detected`);
      }
      if (OAUTH_SUB_RE.test(node)) {
        violations.push(`${nodePath}: raw OAuth subject ID detected`);
      }
      if (JWT_RE.test(node.trim())) {
        violations.push(`${nodePath}: JWT-like token detected`);
      }
      if (node.includes('PRIVATE KEY-----')) {
        violations.push(`${nodePath}: PEM private key marker detected`);
      }
      if (node.startsWith(['AGE', 'SECRET', 'KEY', ''].join('-'))) {
        violations.push(`${nodePath}: backup secret key detected`);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${nodePath}[${i}]`);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        const childPath = `${nodePath}.${k}`;
        if (FORBIDDEN_PUBLIC_KEY_RE.test(k)) {
          violations.push(`${childPath}: forbidden private column key "${k}"`);
          continue;
        }
        visit(v, childPath);
      }
    }
  };

  visit(value, rootPath);
  return { ok: violations.length === 0, violations };
}

/**
 * Computes a closed RFC 7946 GeoJSON Polygon ring (`[[lng, lat], ...]`, 5 vertices)
 * representing the rotated rectangular footprint of a Virtual Land.
 */
export function computeFootprintPolygonRing({
  centerLat,
  centerLng,
  widthMeters = 14,
  depthMeters = 14,
  rotationDeg = 0
}) {
  const lat = Number(centerLat);
  const lng = Number(centerLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const hw = Math.max(0.5, Number(widthMeters || 14)) / 2;
  const hd = Math.max(0.5, Number(depthMeters || 14)) / 2;
  const rad = (Number(rotationDeg || 0) * Math.PI) / 180;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const metersPerDegLng = Math.max(1e-6, METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180));

  // Counter-clockwise ring per RFC 7946 right-hand rule
  const localCorners = [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd]
  ];
  const ring = localCorners.map(([x, y]) => {
    const rx = x * cosR - y * sinR;
    const ry = x * sinR + y * cosR;
    const cLng = Number((lng + rx / metersPerDegLng).toFixed(7));
    const cLat = Number((lat + ry / METERS_PER_DEG_LAT).toFixed(7));
    return [cLng, cLat];
  });
  ring.push([ring[0][0], ring[0][1]]);
  return ring;
}

/**
 * Strips any accidental email or OAuth subject from free-form display names.
 */
function sanitizePublicLabel(raw, fallback = 'Community Creator') {
  const str = String(raw || '').trim();
  if (!str) return fallback;
  if (EMAIL_RE.test(str) || OAUTH_SUB_RE.test(str)) return fallback;
  return str.slice(0, 80);
}

/**
 * Builds public attribution metadata respecting `profile_public` and `show_agent_names`.
 */
function resolvePublicCreator(userRow, fallbackName = '') {
  if (!userRow) {
    return {
      handle: '',
      displayLabel: sanitizePublicLabel(fallbackName, 'Community Creator'),
      profilePublic: false,
      showAgentNames: false,
      walletAddress: ''
    };
  }
  const isPublic = Number(userRow.profile_public ?? 1) !== 0;
  const showAgentNames = Number(userRow.show_agent_names ?? 0) !== 0;
  const cleanUser = String(userRow.username || '').trim();
  const handle = isPublic && cleanUser ? `@${cleanUser}` : '';
  const displayLabel = isPublic
    ? handle || sanitizePublicLabel(userRow.name || fallbackName, 'Community Creator')
    : 'Community Creator';
  const walletAddress = isPublic
    ? normalizeWalletAddress(userRow.custom_payout_address || userRow.wallet_address || '')
    : '';
  return { handle, displayLabel, profilePublic: isPublic, showAgentNames, walletAddress };
}

function classifyModelSource(modelUrl = '', sourceType = '') {
  const url = String(modelUrl || '');
  if (/\/kenney@/i.test(url)) return 'kenney';
  if (/\/quaternius-showcase@/i.test(url)) return 'quaternius';
  if (/\/NASA-3D-Resources@/i.test(url)) return 'nasa';
  if (/\/glTF-Sample-Assets@/i.test(url)) return 'khronos';
  if (/\/KayKit-/i.test(url)) return 'kaykit';
  if (/\/BabylonJS\/Assets@/i.test(url)) return 'babylon';
  if (/pixel-atlas-glb/i.test(url)) return 'pixels';
  if (/xeroemoji/i.test(url)) return 'xeroemoji';
  if (sourceType) return String(sourceType).toLowerCase();
  return 'custom';
}

/**
 * Builds a complete, deterministic, zero-PII Open-Data Lands Archive dataset from raw DB rows.
 * All caller queries should already select ONLY non-PII allow-listed columns; this function also
 * discards any extra columns defensively and runs `auditPublicArchiveZeroPii()` before returning.
 */
export async function buildOpenLandsArchiveDataset({
  capturedAt = new Date().toISOString(),
  publicOrigin = 'https://spray.land',
  apiOrigin = 'https://api.spray.land',
  archiveRepo = DEFAULT_LANDS_ARCHIVE_REPO,
  nowMs = Date.now(),
  users = [],
  parcels = [],
  stewardStates = [],
  volumes = [],
  curations = [],
  settings = [],
  sculptures = [],
  sculptureModels = [],
  sculptureAnchors = [],
  landmarks = [],
  entityLinks = [],
  landTriggers = [],
  landQuests = [],
  viewStats = [],
  includeVoxelFiles = true
} = {}) {
  const pubOrigin = String(publicOrigin || 'https://spray.land').replace(/\/+$/, '');
  const cleanApi = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');

  const userById = new Map();
  for (const u of users || []) {
    if (u?.id) userById.set(String(u.id), u);
  }
  const stewardByParcel = new Map(
    (stewardStates || []).map((r) => [String(r.parcel_id || '').toUpperCase(), r])
  );
  const volumeByParcel = new Map(
    (volumes || []).map((r) => [String(r.parcel_id || '').toUpperCase(), r])
  );
  const curationByParcel = new Map(
    (curations || []).map((r) => [String(r.parcel_id || '').toUpperCase(), r])
  );
  const settingsByParcel = new Map(
    (settings || []).map((r) => [String(r.parcel_id || '').toUpperCase(), r])
  );
  const landmarkByParcel = new Map(
    (landmarks || []).map((r) => [String(r.parcel_id || '').toUpperCase(), r])
  );
  const viewsByParcel = new Map(
    (viewStats || []).map((r) => [String(r.parcel_id || '').toUpperCase(), r])
  );
  const modelBySculpture = new Map(
    (sculptureModels || []).map((r) => [String(r.sculpture_id || ''), r])
  );
  const anchorBySculpture = new Map(
    (sculptureAnchors || []).map((r) => [String(r.sculpture_id || ''), r])
  );

  const linksByParcel = new Map();
  for (const lk of entityLinks || []) {
    if (Number(lk?.is_hidden || 0) !== 0 || Number(lk?.enabled ?? 1) === 0) continue;
    const pid = String(lk.parcel_id || '').toUpperCase();
    if (!pid) continue;
    if (!linksByParcel.has(pid)) linksByParcel.set(pid, []);
    linksByParcel.get(pid).push({
      id: String(lk.id || ''),
      sculptureId: String(lk.sculpture_id || ''),
      entityType: String(lk.entity_type || 'land'),
      linkType: String(lk.link_type || 'web'),
      direction: String(lk.direction || 'bidirectional'),
      title: sanitizePublicLabel(lk.title, 'Link'),
      description: sanitizePublicLabel(lk.description, ''),
      targetUrl: String(lk.target_url || ''),
      targetParcelId: String(lk.target_parcel_id || ''),
      targetSculptureId: String(lk.target_sculpture_id || ''),
      previewUrl: String(lk.preview_url || '').startsWith('http') ? String(lk.preview_url) : '',
      createdAt: String(lk.created_at || '')
    });
  }

  const triggersByParcel = new Map();
  for (const tr of landTriggers || []) {
    if (Number(tr?.is_hidden || 0) !== 0 || Number(tr?.enabled ?? 1) === 0) continue;
    const pid = String(tr.parcel_id || '').toUpperCase();
    if (!pid) continue;
    if (!triggersByParcel.has(pid)) triggersByParcel.set(pid, []);
    // Explicitly omit unlock_secret_hash, creator_signature, creator_signer_address, created_by_sub
    triggersByParcel.get(pid).push({
      id: String(tr.id || ''),
      sculptureId: String(tr.sculpture_id || ''),
      targetType: String(tr.target_type || 'land'),
      triggerType: String(tr.trigger_type || ''),
      name: sanitizePublicLabel(tr.name, 'Trigger'),
      description: sanitizePublicLabel(tr.description, ''),
      unlockMode: String(tr.unlock_mode || 'none'),
      unlockHint: sanitizePublicLabel(tr.unlock_hint, ''),
      proximityRadiusM: Number(tr.proximity_radius_m ?? 4),
      actionType: String(tr.action_type || 'notify'),
      cooldownSec: Number(tr.cooldown_sec ?? 0),
      fireCount: Number(tr.fire_count ?? 0),
      createdAt: String(tr.created_at || '')
    });
  }

  const questsByParcel = new Map();
  for (const q of landQuests || []) {
    const pid = String(q?.parcel_id || '').toUpperCase();
    if (!pid) continue;
    if (!questsByParcel.has(pid)) questsByParcel.set(pid, []);
    questsByParcel.get(pid).push({
      id: String(q.id || ''),
      title: sanitizePublicLabel(q.title, 'Quest'),
      prompt: sanitizePublicLabel(q.prompt, ''),
      theme: String(q.theme || 'open'),
      bountyEth: Number(q.bounty_eth || 0),
      maxCompletions: Number(q.max_completions || 10),
      completionsCount: Number(q.completions_count || 0),
      status: String(q.status || 'open'),
      createdAt: String(q.created_at || '')
    });
  }

  const sculpturesByParcel = new Map();
  /** @type {Record<string, any>} */
  const voxelFiles = {};
  const allSculpturesFlat = [];
  const creatorAttributionMap = new Map();
  const customR2MediaRefs = new Map();

  for (const s of sculptures || []) {
    if (Number(s?.hidden || 0) !== 0) continue;
    const sid = String(s.id || '').trim();
    const pid = String(s.parcel_id || '').trim().toUpperCase();
    if (!sid || !pid) continue;

    const creatorUser = userById.get(String(s.creator_sub || ''));
    const creator = resolvePublicCreator(creatorUser, s.creator_name);
    if (creator.handle) {
      const prev = creatorAttributionMap.get(creator.handle) || { handle: creator.handle, sculptures: 0, lands: new Set() };
      prev.sculptures += 1;
      prev.lands.add(pid);
      creatorAttributionMap.set(creator.handle, prev);
    }

    const model = modelBySculpture.get(sid);
    const anchor = anchorBySculpture.get(sid);
    const modelUrl = String(model?.model_url || '').trim();
    const modelCid = String(model?.model_cid || '').trim();
    const modelSource = model ? classifyModelSource(modelUrl, model.source_type) : 'voxel';
    const hasCustomModel = Boolean(model);

    if (includeVoxelFiles && !hasCustomModel && s.voxels_json) {
      const parsedVoxels = parseJsonSafe(s.voxels_json, []);
      if (Array.isArray(parsedVoxels) && parsedVoxels.length > 0) {
        voxelFiles[`lands/${pid}/voxels/${sid}.json`] = {
          sculptureId: sid,
          parcelId: pid,
          voxelCount: Number(s.voxel_count || parsedVoxels.length),
          voxels: parsedVoxels
        };
      }
    }

    if (model && (modelUrl.startsWith(`${cleanApi}/api/media/`) || modelUrl.startsWith('/api/media/'))) {
      const r2Key = decodeURIComponent(modelUrl.split('/api/media/')[1]?.split('?')[0] || '');
      if (r2Key) {
        customR2MediaRefs.set(r2Key, {
          r2Key,
          sculptureId: sid,
          parcelId: pid,
          mimeType: String(model.mime_type || 'model/gltf-binary'),
          byteLength: Number(model.byte_length || 0),
          modelFormat: String(model.model_format || 'glb')
        });
      }
    }

    const scRecord = {
      sculptureId: sid,
      parcelId: pid,
      title: sanitizePublicLabel(s.title, 'Untitled 3D Artwork'),
      description: sanitizePublicLabel(s.description, ''),
      artistHandle: creator.handle,
      artistLabel: creator.displayLabel,
      recipientAddress: normalizeWalletAddress(s.recipient_address || ''),
      location: {
        lat: Number(s.lat),
        lng: Number(s.lng),
        altitude: s.altitude != null ? Number(s.altitude) : null,
        geohash: String(s.geohash || ''),
        placeName: sanitizePublicLabel(s.place_name, ''),
        country: sanitizePublicLabel(s.country, '')
      },
      modelType: hasCustomModel ? 'glb' : 'voxel',
      modelSource,
      voxelCount: Number(s.voxel_count || 0),
      voxelFile: !hasCustomModel && voxelFiles[`lands/${pid}/voxels/${sid}.json`]
        ? `voxels/${sid}.json`
        : null,
      polScore: Number(s.pol_score || 0),
      proofHash: String(s.proof_hash || ''),
      ipfs: {
        metadataCid: String(s.ipfs_metadata_cid || '').trim(),
        modelCid: String(s.ipfs_model_cid || '').trim(),
        imageCid: String(s.ipfs_image_cid || '').trim(),
        gatewayUrl: String(s.ipfs_gateway_url || '').trim(),
        metadataUri: s.ipfs_metadata_cid ? `ipfs://${String(s.ipfs_metadata_cid).trim()}` : ''
      },
      previewUrl: String(s.preview_data_url || '').startsWith('http')
        ? String(s.preview_data_url)
        : String(s.og_preview_url || '').startsWith('http')
        ? String(s.og_preview_url)
        : '',
      model: model
        ? {
            format: String(model.model_format || 'glb'),
            mimeType: String(model.mime_type || 'model/gltf-binary'),
            source: modelSource,
            modelUrl: modelUrl.startsWith('http') || modelUrl.startsWith('/') ? modelUrl : '',
            modelCid,
            gatewayUrl: String(model.gateway_url || '').startsWith('http') ? String(model.gateway_url) : '',
            byteLength: Number(model.byte_length || 0),
            scale: Number(model.scale ?? 1),
            rotationY: Number(model.rotation_y ?? 0)
          }
        : null,
      anchor: anchor
        ? {
            dx: Number(anchor.dx ?? 0),
            dy: Number(anchor.dy ?? 0),
            dz: Number(anchor.dz ?? 0),
            yaw: Number(anchor.yaw ?? 0),
            currentRev: Number(anchor.current_rev ?? 1)
          }
        : null,
      chain: {
        chainId: Number(s.chain_id || 0),
        chainName: String(s.chain_name || ''),
        contractAddress: String(s.contract_address || ''),
        tokenId: String(s.token_id || ''),
        txHash: String(s.tx_hash || ''),
        simulated: Number(s.simulated_chain || 0) !== 0,
        royaltyBps: Number(s.royalty_bps ?? 500)
      },
      shareUrl: `${pubOrigin}/?sculpture=${encodeURIComponent(sid)}`,
      createdAt: String(s.created_at || '')
    };

    if (!sculpturesByParcel.has(pid)) sculpturesByParcel.set(pid, []);
    sculpturesByParcel.get(pid).push(scRecord);
    allSculpturesFlat.push(scRecord);
  }

  for (const list of sculpturesByParcel.values()) {
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sculptureId.localeCompare(b.sculptureId));
  }
  allSculpturesFlat.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sculptureId.localeCompare(b.sculptureId));

  const sortedParcels = [...(parcels || [])].sort((a, b) =>
    String(a.parcel_id || '').localeCompare(String(b.parcel_id || ''))
  );

  const indexEntries = [];
  /** @type {Record<string, any>} */
  const landBundles = {};
  /** @type {Record<string, any>} */
  const landModelManifests = {};
  const geoFeatures = [];
  const countries = new Set();

  for (const p of sortedParcels) {
    const pid = String(p?.parcel_id || '').trim().toUpperCase();
    if (!pid) continue;
    const st = stewardByParcel.get(pid) || null;
    const vol = volumeByParcel.get(pid) || null;
    const cur = curationByParcel.get(pid) || null;
    const set = settingsByParcel.get(pid) || null;
    const lm = landmarkByParcel.get(pid) || null;
    const vs = viewsByParcel.get(pid) || null;
    const visibleSculptures = sculpturesByParcel.get(pid) || [];

    const firstClaimant = userById.get(String(p.first_claimant_sub || ''));
    const stewardUser = userById.get(String(st?.steward_sub || '')) || firstClaimant;
    const ownerInfo = resolvePublicCreator(stewardUser);
    const stewardType = String(st?.steward_type || 'human');
    const isAgentSteward = stewardType === 'agent';
    const stewardLabel = isAgentSteward && !ownerInfo.showAgentNames
      ? ownerInfo.displayLabel
      : sanitizePublicLabel(st?.steward_name || ownerInfo.displayLabel, ownerInfo.displayLabel);

    const displayName = resolveLandDisplayName(
      { parcelId: pid, customName: cur?.custom_name || '' },
      { fallback: pid }
    );
    const slug = slugifyLandTitle(cur?.custom_name || displayName) || pid.toLowerCase();

    const centerLat = Number(vol?.center_lat ?? p.center_lat);
    const centerLng = Number(vol?.center_lng ?? p.center_lng);
    const widthMeters = Number(vol?.width_meters ?? 14);
    const depthMeters = Number(vol?.depth_meters ?? 14);
    const heightMeters = Number(vol?.height_meters ?? 18);
    const rotationDeg = Number(vol?.rotation_deg ?? 0);

    const classification = classifyParcelForMainnet(
      {
        stewardStatus: st?.status || 'awakened',
        hadHumanInteraction: Number(st?.had_human_interaction || 0) !== 0,
        leaseExpiresAt: st?.lease_expires_at || '',
        inactivityExpiresAt: st?.inactivity_expires_at || ''
      },
      visibleSculptures,
      { nowMs }
    );

    const countrySample = visibleSculptures.find((x) => x.location.country)?.location.country || '';
    if (countrySample) countries.add(countrySample);
    const placeSample = visibleSculptures.find((x) => x.location.placeName)?.location.placeName || '';

    const footprintRing = computeFootprintPolygonRing({
      centerLat,
      centerLng,
      widthMeters,
      depthMeters,
      rotationDeg
    });

    const landDoc = {
      schemaVersion: OPEN_LANDS_ARCHIVE_SCHEMA_VERSION,
      parcelId: pid,
      landParcelBytes32: resolveParcelBytes32(pid),
      slug,
      name: sanitizePublicLabel(displayName, pid),
      curationNote: sanitizePublicLabel(cur?.curation_note, ''),
      featuredSculptureId: String(cur?.featured_sculpture_id || ''),
      location: {
        centerLat,
        centerLng,
        geohash: String(p.geohash || ''),
        placeName: placeSample,
        country: countrySample
      },
      volume: {
        widthMeters,
        depthMeters,
        heightMeters,
        zScale: Number(vol?.z_scale ?? 1),
        rotationDeg,
        baseAltitudeM: Number(vol?.base_altitude_m ?? 0),
        footprintAreaSqm: Number(vol?.footprint_area_sqm ?? Number((widthMeters * depthMeters).toFixed(2))),
        volumeCubicM: Number(vol?.volume_cubic_m ?? Number((widthMeters * depthMeters * heightMeters).toFixed(2)))
      },
      steward: {
        handle: ownerInfo.handle,
        displayLabel: stewardLabel,
        type: stewardType,
        aiAssisted: isAgentSteward,
        status: String(st?.status || 'awakened'),
        tier: classification.tier,
        hadHumanInteraction: Number(st?.had_human_interaction || 0) !== 0,
        claimedAt: String(st?.claimed_at || '')
      },
      settings: {
        allowPublicAr: Number(cur?.allow_public_ar ?? 1) !== 0,
        allowContributorEdits: Number(set?.allow_contributor_edits ?? 1) !== 0,
        freezePlacements: Number(set?.freeze_placements ?? 0) !== 0,
        requireApproval: Number(set?.require_approval ?? 0) !== 0,
        publicEditMode: String(set?.public_edit_mode || 'proposal_required'),
        chatAccessMode: String(set?.chat_access_mode || 'open')
      },
      stats: {
        sculptureCount: visibleSculptures.length,
        pageViews: Number(vs?.page_views || 0),
        inPersonViews: Number(vs?.in_person_views || 0)
      },
      landmark: lm
        ? {
            descriptorDigest: String(lm.descriptor_digest || ''),
            keyframeCount: Number(lm.keyframe_count || 0),
            featureCount: Number(lm.feature_count || 0),
            anchorCid: String(lm.anchor_cid || ''),
            anchorUri: String(lm.anchor_uri || '')
          }
        : null,
      sculptures: visibleSculptures,
      links: (linksByParcel.get(pid) || []).sort((a, b) => a.id.localeCompare(b.id)),
      triggers: (triggersByParcel.get(pid) || []).sort((a, b) => a.id.localeCompare(b.id)),
      quests: (questsByParcel.get(pid) || []).sort((a, b) => a.id.localeCompare(b.id)),
      urls: {
        view3d: `${pubOrigin}/?parcel=${encodeURIComponent(pid)}`,
        apiExportJson: `${cleanApi}/api/public/lands/${encodeURIComponent(pid)}/export`,
        apiExportGeoJson: `${cleanApi}/api/public/lands/${encodeURIComponent(pid)}/export?format=geojson`,
        archivePath: `lands/${pid}/land.json`
      },
      updatedAt: String(p.updated_at || '')
    };

    const landSha = await sha256Hex(stableStringify(landDoc));
    landBundles[pid] = landDoc;
    landModelManifests[pid] = {
      parcelId: pid,
      models: visibleSculptures
        .filter((s) => s.model)
        .map((s) => ({
          sculptureId: s.sculptureId,
          title: s.title,
          source: s.model.source,
          format: s.model.format,
          mimeType: s.model.mimeType,
          modelUrl: s.model.modelUrl,
          modelCid: s.model.modelCid,
          byteLength: s.model.byteLength,
          license: CATALOG_SOURCES[s.model.source]?.license || 'Creator Attribution'
        }))
    };

    indexEntries.push({
      parcelId: pid,
      slug,
      name: landDoc.name,
      centerLat,
      centerLng,
      geohash: landDoc.location.geohash,
      placeName: placeSample,
      country: countrySample,
      widthMeters,
      depthMeters,
      heightMeters,
      rotationDeg,
      sculptureCount: visibleSculptures.length,
      pageViews: landDoc.stats.pageViews,
      inPersonViews: landDoc.stats.inPersonViews,
      tier: classification.tier,
      stewardHandle: ownerInfo.handle,
      stewardLabel,
      updatedAt: landDoc.updatedAt,
      sha256Short: landSha.slice(0, 12),
      bundlePath: `lands/${pid}/land.json`,
      viewUrl: landDoc.urls.view3d,
      exportUrl: landDoc.urls.apiExportJson
    });

    if (footprintRing) {
      geoFeatures.push({
        type: 'Feature',
        id: pid,
        geometry: {
          type: 'Polygon',
          coordinates: [footprintRing]
        },
        properties: {
          parcelId: pid,
          slug,
          name: landDoc.name,
          centerLat,
          centerLng,
          widthMeters,
          depthMeters,
          heightMeters,
          rotationDeg,
          sculptureCount: visibleSculptures.length,
          pageViews: landDoc.stats.pageViews,
          inPersonViews: landDoc.stats.inPersonViews,
          tier: classification.tier,
          stewardLabel,
          placeName: placeSample,
          country: countrySample,
          viewUrl: landDoc.urls.view3d,
          exportUrl: landDoc.urls.apiExportJson,
          updatedAt: landDoc.updatedAt
        }
      });
    }
  }

  const geojson = {
    type: 'FeatureCollection',
    name: 'SPRAY.LAND Virtual Lands',
    features: geoFeatures
  };

  const catalogSourcesDoc = {
    schemaVersion: 'sprayland.catalog-sources.v1',
    manifestGeneratedAt: CATALOG_MANIFEST?.generatedAt || '',
    sources: Object.values(CATALOG_SOURCES).map((src) => ({
      id: src.id,
      name: src.name,
      repo: src.repo,
      repoUrl: src.repoUrl,
      license: src.license,
      commit: src.commit || 'main',
      count: Number(CATALOG_MANIFEST?.sources?.[src.id]?.count || (src.id === 'pixels' ? 6194 : src.id === 'xeroemoji' ? 500 : 0)),
      glbBaseUrl: src.glbBaseUrl || src.cdnBaseUrl || ''
    }))
  };

  const sculpturesNdjson = allSculpturesFlat.map((s) => JSON.stringify(s)).join('\n') + (allSculpturesFlat.length ? '\n' : '');

  // Deterministic content digest ignores `capturedAt` so workflows skip noisy empty commits!
  const contentDigest = await sha256Hex(
    stableStringify({ indexEntries, landBundles, voxelFiles })
  );

  const contributorsList = Array.from(creatorAttributionMap.values())
    .map((c) => ({ handle: c.handle, sculptures: c.sculptures, lands: c.lands.size }))
    .sort((a, b) => b.sculptures - a.sculptures || a.handle.localeCompare(b.handle));

  const manifest = {
    schemaVersion: OPEN_LANDS_ARCHIVE_SCHEMA_VERSION,
    repository: archiveRepo,
    repositoryUrl: `https://github.com/${archiveRepo}`,
    exportedAt: capturedAt,
    contentSha256: contentDigest,
    contentSha256Short: contentDigest.slice(0, 12),
    zeroPiiVerified: true,
    counts: {
      lands: indexEntries.length,
      sculptures: allSculpturesFlat.length,
      voxelFiles: Object.keys(voxelFiles).length,
      customR2MediaObjects: customR2MediaRefs.size,
      publicCreators: contributorsList.length,
      countries: countries.size
    },
    files: {
      index: 'catalog/index.json',
      geojson: 'catalog/lands.geojson',
      sculpturesNdjson: 'catalog/sculptures.ndjson',
      catalogSources: 'catalog/catalog-sources.json',
      schema: 'schemas/land-archive.v1.schema.json',
      attribution: 'ATTRIBUTION.md',
      license: 'LICENSE-DATA.md'
    }
  };

  // Mandatory fail-closed Zero-PII Gate over every emitted JSON document!
  for (const [label, payload] of [
    ['manifest', manifest],
    ['index', indexEntries],
    ['geojson', geojson],
    ['catalogSources', catalogSourcesDoc],
    ['lands', landBundles],
    ['models', landModelManifests]
  ]) {
    const audit = auditPublicArchiveZeroPii(payload, `$.${label}`);
    if (!audit.ok) {
      throw new Error(`Open Lands Archive Zero-PII gate BLOCKED export: ${audit.violations.slice(0, 8).join('; ')}`);
    }
  }

  return {
    manifest,
    index: indexEntries,
    geojson,
    sculpturesNdjson,
    catalogSources: catalogSourcesDoc,
    landBundles,
    landModelManifests,
    voxelFiles,
    contributors: contributorsList,
    customR2MediaRefs: Array.from(customR2MediaRefs.values()).sort((a, b) => a.r2Key.localeCompare(b.r2Key))
  };
}

/**
 * Loads and exports a single public Virtual Land directly from a D1/SQLite adapter
 * (`GET /api/public/lands/:parcelId/export`).
 */
export async function loadSinglePublicLandExport(db, parcelId, opts = {}) {
  const pid = String(parcelId || '').trim().toUpperCase();
  if (!pid) return null;
  const parcel = await db.get(
    `SELECT parcel_id, geohash, center_lat, center_lng, first_claimant_sub, updated_at
     FROM land_parcels WHERE UPPER(parcel_id) = ?`,
    [pid]
  );
  if (!parcel) return null;

  const [
    steward,
    volume,
    curation,
    setting,
    landmark,
    views,
    sculptures,
    models,
    anchors,
    links,
    triggers,
    quests
  ] = await Promise.all([
    db.get(
      `SELECT parcel_id, steward_sub, steward_name, steward_type, status, claimed_at, lease_expires_at, inactivity_expires_at, had_human_interaction
       FROM land_steward_state WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => null),
    db.get(
      `SELECT parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m
       FROM land_volumes WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => null),
    db.get(
      `SELECT parcel_id, custom_name, curation_note, featured_sculpture_id, allow_public_ar
       FROM parcel_curations WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => null),
    db.get(
      `SELECT parcel_id, allow_contributor_edits, freeze_placements, require_approval, public_edit_mode, chat_access_mode
       FROM land_settings WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => null),
    db.get(
      `SELECT parcel_id, descriptor_digest, keyframe_count, feature_count, anchor_cid, anchor_uri
       FROM parcel_landmark_anchors WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => null),
    db.get(
      `SELECT parcel_id, page_views, in_person_views FROM land_view_stats WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => null),
    db.all(
      `SELECT id, parcel_id, title, description, creator_sub, creator_name, recipient_address,
              lat, lng, altitude, geohash, place_name, country, voxels_json, voxel_count,
              pol_score, proof_hash, preview_data_url, og_preview_url,
              ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
              chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
              royalty_bps, hidden, created_at
       FROM sculptures WHERE parcel_id = ? AND hidden = 0`,
      [parcel.parcel_id]
    ).catch(() => []),
    db.all(
      `SELECT sculpture_id, parcel_id, model_format, mime_type, source_type, model_url, model_cid, gateway_url, byte_length, scale, rotation_y
       FROM sculpture_models WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => []),
    db.all(
      `SELECT sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev FROM sculpture_anchors WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => []),
    db.all(
      `SELECT id, parcel_id, sculpture_id, entity_type, link_type, direction, title, description, target_url, target_parcel_id, target_sculpture_id, preview_url, is_hidden, enabled, created_at
       FROM entity_links WHERE parcel_id = ? AND is_hidden = 0 AND enabled = 1`,
      [parcel.parcel_id]
    ).catch(() => []),
    db.all(
      `SELECT id, parcel_id, sculpture_id, target_type, trigger_type, name, description, unlock_mode, unlock_hint, proximity_radius_m, action_type, cooldown_sec, fire_count, is_hidden, enabled, created_at
       FROM land_triggers WHERE parcel_id = ? AND is_hidden = 0 AND enabled = 1`,
      [parcel.parcel_id]
    ).catch(() => []),
    db.all(
      `SELECT id, parcel_id, title, prompt, theme, bounty_eth, max_completions, completions_count, status, created_at
       FROM land_quests WHERE parcel_id = ?`,
      [parcel.parcel_id]
    ).catch(() => [])
  ]);

  const userIds = Array.from(
    new Set(
      [
        parcel.first_claimant_sub,
        steward?.steward_sub,
        ...(sculptures || []).map((s) => s.creator_sub)
      ].filter(Boolean)
    )
  );
  let users = [];
  if (userIds.length > 0) {
    const placeholders = userIds.map(() => '?').join(',');
    users = await db
      .all(
        `SELECT id, username, name, wallet_address, custom_payout_address, profile_public, show_agent_names
         FROM users WHERE id IN (${placeholders})`,
        userIds
      )
      .catch(() => []);
  }

  const dataset = await buildOpenLandsArchiveDataset({
    ...opts,
    users,
    parcels: [parcel],
    stewardStates: steward ? [steward] : [],
    volumes: volume ? [volume] : [],
    curations: curation ? [curation] : [],
    settings: setting ? [setting] : [],
    landmarks: landmark ? [landmark] : [],
    viewStats: views ? [views] : [],
    sculptures,
    sculptureModels: models,
    sculptureAnchors: anchors,
    entityLinks: links,
    landTriggers: triggers,
    landQuests: quests,
    includeVoxelFiles: Boolean(opts.includeVoxels)
  });

  const land = dataset.landBundles[pid] || null;
  if (!land) return null;
  const feature = dataset.geojson.features[0] || null;
  return {
    land,
    feature,
    geojson: { type: 'FeatureCollection', features: feature ? [feature] : [] },
    models: dataset.landModelManifests[pid] || { parcelId: pid, models: [] },
    voxels: dataset.voxelFiles
  };
}

/**
 * Renders a crisp LLM-ready Markdown summary of a single exported Virtual Land.
 */
export function renderLandExportMarkdown(land) {
  const lines = [
    `# ${land.name} (\`${land.parcelId}\`)`,
    '',
    `- **Schema**: \`${land.schemaVersion}\` (zero-PII public export)`,
    `- **Coordinates**: \`${land.location.centerLat}, ${land.location.centerLng}\` (geohash \`${land.location.geohash}\`)`,
    land.location.placeName || land.location.country
      ? `- **Region**: ${[land.location.placeName, land.location.country].filter(Boolean).join(', ')}`
      : null,
    `- **Volume**: ${land.volume.widthMeters}m × ${land.volume.depthMeters}m × ${land.volume.heightMeters}m (rot ${land.volume.rotationDeg}°)`,
    `- **Steward**: ${land.steward.displayLabel} (${land.steward.tier})`,
    `- **Artworks**: ${land.stats.sculptureCount} visible · **Views**: ${land.stats.pageViews} web / ${land.stats.inPersonViews} IRL`,
    `- **Open in 3D**: ${land.urls.view3d}`,
    `- **JSON Export**: ${land.urls.apiExportJson}`,
    `- **GeoJSON Export**: ${land.urls.apiExportGeoJson}`,
    ''
  ].filter((x) => x !== null);

  if (land.curationNote) {
    lines.push(`> ${land.curationNote}`, '');
  }

  lines.push('## 3D Artworks', '');
  if (!land.sculptures.length) {
    lines.push('_No visible 3D artworks on this land._', '');
  } else {
    lines.push('| Title | Type | Source | Artist | Offset (dx, dy, dz) | Model / IPFS |');
    lines.push('| :--- | :--- | :--- | :--- | :--- | :--- |');
    for (const s of land.sculptures) {
      const ao = s.anchor ? `${s.anchor.dx}, ${s.anchor.dy}, ${s.anchor.dz}` : '0, 0, 0';
      const ref = s.model?.modelUrl || s.ipfs?.metadataUri || 'voxel';
      lines.push(
        `| ${s.title.replace(/\|/g, '\\|')} | ${s.modelType} | ${s.modelSource} | ${s.artistLabel.replace(/\|/g, '\\|')} | \`${ao}\` | ${ref} |`
      );
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

export function renderAttributionMarkdown(dataset) {
  const lines = [
    '# Attribution & Open-Data Credits',
    '',
    `Snapshot content digest: \`${dataset.manifest.contentSha256Short}\` · Exported: \`${dataset.manifest.exportedAt}\``,
    '',
    '## 3D Catalog Sources',
    '',
    '| Library | License | Pinned Commit | Assets | Upstream |',
    '| :--- | :--- | :--- | ---: | :--- |'
  ];
  for (const s of dataset.catalogSources.sources) {
    lines.push(
      `| ${s.name} | ${s.license} | \`${String(s.commit || 'main').slice(0, 10)}\` | ${s.count.toLocaleString('en-US')} | ${s.repoUrl} |`
    );
  }
  lines.push('', '## Public SPRAY.LAND Creators', '');
  if (!dataset.contributors.length) {
    lines.push('_No public handles listed yet._', '');
  } else {
    lines.push('| Creator | Public Artworks | Lands |', '| :--- | ---: | ---: |');
    for (const c of dataset.contributors) {
      lines.push(`| ${c.handle} | ${c.sculptures} | ${c.lands} |`);
    }
    lines.push('');
  }
  lines.push(
    '> Note: Creators with `profile_public = 0` are credited anonymously as `Community Creator`. AI agent names are omitted unless the account owner explicitly enabled `show_agent_names`.',
    ''
  );
  return lines.join('\n');
}

export function renderLicenseDataMarkdown() {
  return [
    '# Open-Data Lands Archive License',
    '',
    'This archive is published for archival preservation, spatial interoperability, visualization, research, and extending SPRAY.LAND.',
    '',
    '- **Land coordinates, footprints, GeoJSON indexes, and JSON schemas**: Released under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) where permitted by law.',
    '- **Referenced 3D Catalog Assets**: Governed by each upstream library license (`CC0-1.0`, `Public Domain (NASA)`, `CC-BY-4.0`, `Apache-2.0`) — see `catalog/catalog-sources.json` and `ATTRIBUTION.md`.',
    '- **Original User-Created 3D Artworks, Custom GLBs & Voxel Sculptures**: Copyright remains with their respective creators / on-chain token holders. Please credit the creator handle (or `SPRAY.LAND Community Creator`) and link back to the artwork share URL when remixing or displaying.',
    '- **Privacy**: This repository strictly excludes emails, private account IDs, encrypted wallets, private drafts, hidden artworks, E2EE chat messages, and secret clues.',
    ''
  ].join('\n');
}
