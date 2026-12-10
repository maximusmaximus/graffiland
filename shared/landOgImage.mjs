import { decodeJpegToRgba, isJpegBytes } from './jpegDecoder.mjs';
import { buildParcelShareUrl, resolveLandDisplayName, slugifyLandTitle } from './landVolume.mjs';
import {
  buildRegionAppUrl,
  buildRegionOgImageUrl,
  buildRegionOgShareUrl,
  filterParcelsAndObjectsInRegion,
  formatLocationCategoryBadge,
  normalizeRegionSpec
} from './regionShare.mjs';
import {
  OG_BRAND_LOCKUP_DATA,
  OG_FONT_META_DATA,
  OG_FONT_TITLE_DATA
} from './ogBrandAssets.mjs';
import { extractPublicUsername, sanitizeAgentDisplayName } from './userDisplay.mjs';

export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_RENDER_VERSION = 'v2';

/**
 * Shared layout safe-zones for 1200x630 Open Graph & X.com (Twitter) `summary_large_image` cards.
 * Reserves:
 *  - Top 118px for the cleanly organized title, metadata row, and official SPRAY.LAND lockup.
 *  - Bottom 98px clear of text/badges/hero subjects so X.com's bottom-left dark title pill
 *    never collides with dimensions, creator handles, or artwork.
 */
export const OG_SAFE_ZONES = Object.freeze({
  topHeaderBottomY: 118,
  bottomSafeTopY: 532,
  bottomSafeHeight: 98,
  stageLeftX: 44,
  stageRightX: 1156,
  stageTopY: 128,
  stageBottomY: 520
});

const OG_WIDTH = OG_IMAGE_WIDTH;
const OG_HEIGHT = OG_IMAGE_HEIGHT;
const FEET_PER_METER = 3.28084;

export const LAND_OG_IMAGE_MODES = ['auto', 'custom', 'logo'];
export const DEFAULT_LAND_OG_IMAGE_MODE = 'auto';

export function normalizeLandOgImageMode(raw) {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase();
  if (clean === 'logo' || clean === 'off' || clean === 'none' || clean === 'disabled' || clean === 'false') {
    return 'logo';
  }
  if (clean === 'custom' || clean === 'upload') {
    return 'custom';
  }
  return DEFAULT_LAND_OG_IMAGE_MODE;
}

function fnv1aHex(str) {
  let h = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * Deterministic freshness signature for a Virtual Land's OG share preview.
 * Changes whenever `OG_RENDER_VERSION`, the land's name, dimensions, OG mode/custom image,
 * or any visible sculpture's placement, orientation, scale, or revision changes — busting
 * X.com, Signal, iMessage, Discord & Facebook caches immediately.
 *
 * NOTE: Uses fields present identically across `listLandsWithCurations`, `getOwnerLandWorkspace`,
 * `getPublicParcelDetail`, and client parcel/sculpture state so server & client signatures match.
 */
export function computeLandOgContentSig({ parcel = null, sculptures = [] } = {}) {
  const mode = normalizeLandOgImageMode(
    parcel?.ogImageMode ?? parcel?.settings?.ogImageMode ?? DEFAULT_LAND_OG_IMAGE_MODE
  );
  const customUrl = String(
    parcel?.ogCustomImageUrl ?? parcel?.settings?.ogCustomImageUrl ?? ''
  ).trim();
  const vol = parcel?.volume || {};
  const visible = (sculptures || [])
    .filter((s) => s && !s.hidden)
    .map((s) => {
      const ao = s.anchorOffset || {};
      const pitch = Math.round(Number(ao.pitch || 0));
      const roll = Math.round(Number(ao.roll || 0));
      const tiltSuffix = pitch || roll ? `:${pitch}:${roll}` : '';
      return [
        s.id || '',
        s.currentRev || 1,
        s.modelType || 'voxel',
        Math.round(Number(ao.dx || 0) * 100),
        Math.round(Number(ao.dy || 0) * 100),
        Math.round(Number(ao.dz || 0) * 100),
        Math.round(Number(ao.yaw || 0)),
        Math.round(Number(ao.scale ?? s.customModel?.scale ?? 1) * 100),
        `${s.updatedAt || s.createdAt || ''}${tiltSuffix}`
      ].join(':');
    })
    .sort();
  const landName = resolveLandDisplayName(parcel || {}, { fallback: 'Land' });
  const slug = slugifyLandTitle(parcel?.customName || landName);
  const basis = [
    OG_RENDER_VERSION,
    mode,
    mode === 'custom' ? customUrl.slice(-64) : '',
    slug,
    Math.round(Number(vol.widthMeters || 0) * 10),
    Math.round(Number(vol.depthMeters || 0) * 10),
    Math.round(Number(vol.heightMeters || 0) * 10),
    Math.round(Number(vol.rotationDeg || 0)),
    parcel?.frozen ? '1' : '0',
    visible.join('|')
  ].join('#');
  return `${OG_RENDER_VERSION}-${mode}-${visible.length}-${fnv1aHex(basis)}`;
}

export function computeSculptureOgContentSig({ sculpture = null, parcel = null } = {}) {
  const rev = Number(sculpture?.currentRev || 1);
  const landName = parcel
    ? resolveLandDisplayName(parcel, { defaultName: '' })
    : String(sculpture?.parcelName || '');
  const basis = [
    OG_RENDER_VERSION,
    sculpture?.id || '',
    rev,
    sculpture?.title || '',
    sculpture?.modelType || 'voxel',
    sculpture?.voxelCount || sculpture?.voxels?.length || 0,
    String(sculpture?.ogPreviewUrl || '').slice(-48),
    String(sculpture?.previewDataUrl || '').slice(-48),
    landName
  ].join('#');
  return `${OG_RENDER_VERSION}-s${rev}-${fnv1aHex(basis)}`;
}

/**
 * Compact cache-busting token suitable for appending as `?v=<token>` on shared X/social URLs.
 */
export function buildShortOgShareVersion(contentSig = '', updatedAt = '') {
  const sig = String(contentSig || '').trim();
  const stamp = String(updatedAt || '')
    .replace(/[^0-9]/g, '')
    .slice(-8);
  if (!sig && !stamp) return '';
  return fnv1aHex(`${sig}#${stamp}`);
}

/**
 * Parses the visible artwork count embedded in a deterministic auto Land OG content signature
 * (`auto-3-...` or `v2-auto-3-...`). Returns `null` when the signature does not match.
 */
export function extractOgSigArtworkCount(sig = '') {
  const m = String(sig || '')
    .trim()
    .match(/^(?:v\d+-)?auto-(\d+)-/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * Returns `true` when at least one visible sculpture on a parcel is a custom-3D mesh without
 * inline voxel cubes (which the server's pure-JS fallback can otherwise only sketch as a beacon).
 */
export function hasCustomMeshWithoutVoxels(sculptures = []) {
  if (!Array.isArray(sculptures) || sculptures.length === 0) return false;
  return sculptures.some(
    (s) =>
      s &&
      !s.hidden &&
      !(Array.isArray(s.voxels) && s.voxels.length > 0) &&
      (s.modelType === 'custom-3d' || Number(s.voxelCount || 0) === 0)
  );
}

/**
 * Allows serving a previously stored real WebGL `auto` capture as a short-TTL fallback while a
 * fresh signature capture is pending ONLY when:
 *  - The land is in `auto` mode and has a stored preview URL + signature differing from `liveSig`.
 *  - Stored and live signatures contain the EXACT same non-zero artwork count (so empty `auto-0`
 *    captures or pre-addition shots never hide new/removed art).
 *  - At least one visible artwork is a custom-3D mesh without voxels (so real rendered 3D geometry
 *    wins over a generic diamond beacon until the refreshed v2 shot uploads).
 */
export function canServeStaleRealLandPreview({
  ogMode = 'auto',
  autoUrl = '',
  autoSig = '',
  liveSig = '',
  sculptures = []
} = {}) {
  if (normalizeLandOgImageMode(ogMode) !== 'auto') return false;
  const cleanUrl = String(autoUrl || '').trim();
  const cleanAutoSig = String(autoSig || '').trim();
  const cleanLiveSig = String(liveSig || '').trim();
  if (!cleanUrl || !cleanAutoSig || !cleanLiveSig || cleanAutoSig === cleanLiveSig) return false;
  const oldCount = extractOgSigArtworkCount(cleanAutoSig);
  const newCount = extractOgSigArtworkCount(cleanLiveSig);
  if (oldCount === null || newCount === null || oldCount < 1 || oldCount !== newCount) {
    return false;
  }
  return hasCustomMeshWithoutVoxels(sculptures);
}

/**
 * Checks pixel width & height from PNG, JPEG, or WebP headers without external decoders.
 */
export function parseOgImageDimensions(bytes, mime = '') {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cleanMime = String(mime || '').toLowerCase();

  // PNG: 8-byte signature + IHDR length + 'IHDR' + width (4) + height (4)
  if (
    (cleanMime === 'image/png' || !cleanMime) &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // JPEG: SOI (FF D8) followed by marker segments until SOF0..SOF3/SOF5..SOF7/SOF9..SOF11/SOF13..SOF15
  if ((cleanMime === 'image/jpeg' || !cleanMime) && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let off = 2;
    while (off + 4 < bytes.length) {
      if (bytes[off] !== 0xff) {
        off += 1;
        continue;
      }
      while (off < bytes.length && bytes[off] === 0xff) off += 1;
      if (off >= bytes.length) break;
      const marker = bytes[off];
      off += 1;
      if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (off + 2 > bytes.length) break;
      const segLen = view.getUint16(off, false);
      if (segLen < 2 || off + segLen > bytes.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segLen >= 7) {
        const height = view.getUint16(off + 3, false);
        const width = view.getUint16(off + 5, false);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      off += segLen;
    }
    return null;
  }

  // WebP: RIFF....WEBP + VP8X / VP8  / VP8L chunk
  if (
    (cleanMime === 'image/webp' || !cleanMime) &&
    bytes.length >= 30 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff;
      const height = view.getUint16(28, true) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
  }

  return null;
}

/**
 * Checks whether a parcel's sculpture array is complete enough for auto-uploading an OG snapshot
 * (blocks the `auto-0` race where a populated parcel with `sculptureCount > 0` briefly passes `[]`
 * before `/api/lands/:id` finishes loading).
 */
export function isLandSculptureListReadyForOg(parcel, sculptures = []) {
  if (!parcel?.parcelId) return false;
  const visible = Array.isArray(sculptures) ? sculptures.filter((s) => s && !s.hidden) : [];
  const declaredCount = Math.max(0, Number(parcel.sculptureCount || 0));
  if (declaredCount > 0 && visible.length === 0) return false;
  return true;
}

const READ_ONLY_MCP_TOOL_RE =
  /^(?:list|get|scout|search|status|inspect|describe|check|read|fetch|browse|find|query|view|audit|export|preview|whoami|ping|help|catalog_search|catalog_list|catalog_get)(?:$|_)/i;
const PARCEL_ID_TOKEN_RE = /^GLAND-[A-Z0-9]{4,24}$/i;
const SAFE_ENTITY_ID_RE = /^[a-zA-Z0-9_-]{3,96}$/;

/**
 * Returns `true` when an MCP tool name is strictly read-only so Worker OG edge-cache
 * invalidation skips unnecessary `caches.default.delete` work on queries.
 */
export function isReadOnlyMcpToolName(toolName = '') {
  const clean = String(toolName || '').trim();
  if (!clean) return true;
  return READ_ONLY_MCP_TOOL_RE.test(clean);
}

/**
 * Safely collects all unique `parcelIds` and `sculptureIds` affected by an MCP JSON-RPC tool
 * call, pending-signature approval, or proposal execution payload so the Cloudflare Worker
 * can immediately purge `/share/*`, `/api/og/*`, and `/__og_spa__/*` edge cache entries.
 */
export function extractOgPurgeTargets(sources = [], { maxDepth = 5, maxNodes = 260, maxIds = 16 } = {}) {
  const parcelIds = new Set();
  const sculptureIds = new Set();
  const visited = new WeakSet();
  let nodesSeen = 0;

  const addParcel = (val) => {
    if (parcelIds.size >= maxIds || typeof val !== 'string') return;
    const clean = val.trim().toUpperCase();
    if (PARCEL_ID_TOKEN_RE.test(clean)) parcelIds.add(clean);
  };
  const addSculpture = (val) => {
    if (sculptureIds.size >= maxIds || typeof val !== 'string') return;
    const clean = val.trim();
    if (SAFE_ENTITY_ID_RE.test(clean) && !PARCEL_ID_TOKEN_RE.test(clean)) {
      sculptureIds.add(clean);
    }
  };

  const walk = (node, depth, parentKey) => {
    if (node === null || node === undefined || depth > maxDepth || nodesSeen >= maxNodes) return;
    if (parcelIds.size >= maxIds && sculptureIds.size >= maxIds) return;
    if (typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);
    nodesSeen += 1;

    if (Array.isArray(node)) {
      const limit = Math.min(node.length, 24);
      for (let i = 0; i < limit; i += 1) {
        const item = node[i];
        if (typeof item === 'string') {
          if (parentKey === 'parcelIds' || parentKey === 'parcel_ids') addParcel(item);
          else if (parentKey === 'sculptureIds' || parentKey === 'sculpture_ids') addSculpture(item);
        } else {
          walk(item, depth + 1, parentKey);
        }
      }
      return;
    }

    // Parse compact JSON payloads embedded inside MCP `content: [{ type: 'text', text: '{...}' }]`
    if (
      parentKey === 'content' &&
      node.type === 'text' &&
      typeof node.text === 'string' &&
      node.text.length <= 32768
    ) {
      const trimmed = node.text.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          walk(JSON.parse(trimmed), depth + 1, 'mcpTextJson');
        } catch {
          // ignore plain prose responses
        }
      }
      return;
    }

    for (const [k, v] of Object.entries(node)) {
      if (nodesSeen >= maxNodes) break;
      if (typeof v === 'string') {
        if (
          k === 'parcelId' ||
          k === 'parcel_id' ||
          k === 'targetParcelId' ||
          k === 'sourceParcelId' ||
          k === 'parcelOrSlug'
        ) {
          addParcel(v);
        } else if (
          k === 'sculptureId' ||
          k === 'sculpture_id' ||
          k === 'deletedSculptureId' ||
          k === 'removedSculptureId' ||
          k === 'createdSculptureId' ||
          k === 'updatedSculptureId'
        ) {
          addSculpture(v);
        } else if (
          k === 'id' &&
          (parentKey === 'sculpture' || parentKey === 'sculptures' || parentKey === 'deletedSculpture')
        ) {
          addSculpture(v);
        }
      } else if (v && typeof v === 'object') {
        walk(v, depth + 1, k);
      }
    }
  };

  const list = Array.isArray(sources) ? sources : [sources];
  for (const src of list) walk(src, 0, '');
  return {
    parcelIds: Array.from(parcelIds),
    sculptureIds: Array.from(sculptureIds)
  };
}

/**
 * Privacy-safe creator label for OG cards & metadata.
 * Never returns raw Google names, emails, or `ownerSub` IDs; shows `AI · @handle`
 * (or opted-in agent name when `showAgentName` is true) for AI-placed content.
 */
export function resolveOgCreatorLabel(record = null) {
  if (!record || typeof record !== 'object') return '';
  const username = extractPublicUsername({
    ...record,
    stewardUsername:
      record.stewardUsername ||
      record.steward_username ||
      record.ownerUsername ||
      record.owner_username ||
      record.firstClaimantUsername ||
      record.first_claimant_username ||
      ''
  });
  const isAi = Boolean(
    record.isAiPlaced ||
      record.is_ai_placed ||
      String(record.stewardType || '').toLowerCase() === 'agent' ||
      String(record.creatorSub || record.creator_sub || '').startsWith('agent:')
  );
  const showAgent = Boolean(record.showAgentName || record.show_agent_name || record.showAgentNames);
  const safeAgent = showAgent
    ? sanitizeAgentDisplayName(record.agentName || record.agent_name || '')
    : '';

  if (username) {
    const cleanHandle = `@${username.slice(0, 20)}`;
    if (isAi) {
      return safeAgent ? `AI ${safeAgent.slice(0, 14)} · ${cleanHandle}` : `AI · ${cleanHandle}`;
    }
    return cleanHandle;
  }
  if (isAi) {
    return safeAgent ? `AI · ${safeAgent.slice(0, 18)}` : 'AI Agent';
  }
  return '';
}

/**
 * Formats Virtual Land dimensions cleanly using proper multiplication signs (`×`) and unit.
 */
export function formatOgLandDimensions(volume = null, { unitSystem = 'imperial' } = {}) {
  const vol = volume || {};
  const wM = Number(vol.widthMeters || 0);
  const dM = Number(vol.depthMeters || 0);
  const hM = Number(vol.heightMeters || 0);
  if (!(wM > 0 && dM > 0 && hM > 0)) return '';
  if (String(unitSystem || '').toLowerCase() === 'metric') {
    const fmtM = (v) => (v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));
    return `${fmtM(wM)} × ${fmtM(dM)} × ${fmtM(hM)} m`;
  }
  const wFt = Math.max(1, Math.round(wM * FEET_PER_METER));
  const dFt = Math.max(1, Math.round(dM * FEET_PER_METER));
  const hFt = Math.max(1, Math.round(hM * FEET_PER_METER));
  return `${wFt} × ${dFt} × ${hFt} ft`;
}

/**
 * Selects the optimal elevated 3/4 camera azimuth & elevation (in degrees) for showcasing
 * all objects inside a Virtual Land in a wide 1.91:1 (1200x630) preview shot.
 *
 * Evaluates 24 candidate azimuths around 360° and maximizes:
 *  1. Minimal pairwise horizontal occlusion (especially avoiding tall objects blocking shorter ones).
 *  2. Wide horizontal fan-out across the 1.91:1 frame rather than deep single-file stacking.
 *  3. Clear nearest-neighbor spacing between adjacent silhouettes.
 *  4. Amphitheater depth composition (taller/larger pieces framed gently behind shorter ones).
 *  5. Front-facing orientation affinity (`yawDeg`) + attractive 3/4 diagonal perspective.
 *
 * Shared between the pure-JS Worker/Node OG renderer and the client Three.js WebGL renderer.
 */
export function selectBestLandCameraAngle({
  widthM = 18,
  depthM = 18,
  heightM = 14,
  items = []
} = {}) {
  const list = Array.isArray(items)
    ? items.filter((it) => it && Number.isFinite(Number(it.x)) && Number.isFinite(Number(it.z)))
    : [];

  if (list.length === 0) {
    const azim = Number(widthM) >= Number(depthM) ? 34 : 56;
    const aspectH = Number(heightM) / Math.max(4, Number(widthM), Number(depthM));
    const elev = Math.max(19, Math.min(26, Math.round(20 + aspectH * 5)));
    return { azimuthDeg: azim, elevationDeg: elev, score: 0 };
  }

  if (list.length === 1) {
    const only = list[0];
    const rx = Math.max(0.25, Number(only.radiusX ?? only.radius ?? 1));
    const rz = Math.max(0.25, Number(only.radiusZ ?? only.radius ?? 1));
    const ry = Math.max(0.25, Number(only.radiusY ?? only.height ?? rx * 1.2));
    const baseYaw = Number.isFinite(Number(only.yawDeg)) ? Number(only.yawDeg) : 0;
    const broadShift = rz > rx * 1.3 ? 90 : 0;
    const azimuthDeg = ((baseYaw + broadShift + 34) % 360 + 360) % 360;
    const tallRatio = ry / Math.max(0.25, rx, rz);
    const elevationDeg = tallRatio > 1.35 ? 17 : tallRatio < 0.45 ? 27 : 21;
    return { azimuthDeg, elevationDeg, score: 1 };
  }

  const normalized = list.map((it) => {
    const rx = Math.max(0.35, Number(it.radiusX ?? it.radius ?? 1.2));
    const rz = Math.max(0.35, Number(it.radiusZ ?? it.radius ?? 1.2));
    const h = Math.max(0.5, Number(it.height ?? (Number(it.radiusY || 1.2) * 2)));
    return {
      x: Number(it.x || 0),
      y: Number(it.y || 0),
      z: Number(it.z || 0),
      rx,
      rz,
      h,
      yawRad: ((Number(it.yawDeg || 0) || 0) * Math.PI) / 180
    };
  });

  // Compute centroid so angles evaluate balanced framing around the cluster
  let cx = 0;
  let cz = 0;
  let avgH = 0;
  for (const it of normalized) {
    cx += it.x;
    cz += it.z;
    avgH += it.h;
  }
  cx /= normalized.length;
  cz /= normalized.length;
  avgH /= normalized.length;

  // Evaluate 20 genuine 3/4 angled azimuths across all 4 quadrants (avoiding flat orthogonal
  // 0°/90°/180°/270° box-on views so every land preview has dramatic 3D diagonal depth).
  const candidateAzimuths = [
    22, 32, 42, 54, 66,
    114, 126, 138, 148, 158,
    202, 212, 222, 234, 246,
    294, 306, 318, 328, 338
  ];
  let bestAzim = 34;
  let bestScore = -Infinity;
  let bestDepthRatio = 0.6;

  for (const azimDeg of candidateAzimuths) {
    const a = (azimDeg * Math.PI) / 180;
    const sinA = Math.sin(a);
    const cosA = Math.cos(a);

    // Camera looks FROM (+sinA, +cosA) toward origin.
    // Right axis in XZ plane: (+cosA, -sinA)
    // Toward-camera depth axis in XZ plane: (+sinA, +cosA) (larger = closer to camera)
    const proj = normalized.map((it) => {
      const dx = it.x - cx;
      const dz = it.z - cz;
      const u = dx * cosA - dz * sinA;
      const depth = dx * sinA + dz * cosA;
      const halfSpanU = Math.abs(it.rx * cosA) + Math.abs(it.rz * sinA);
      const facing = Math.cos(a - it.yawRad);
      return { u, depth, halfSpanU, h: it.h, y: it.y, facing };
    });

    let minU = Infinity;
    let maxU = -Infinity;
    let minD = Infinity;
    let maxD = -Infinity;
    let facingSum = 0;
    let amphitheaterSum = 0;

    for (const p of proj) {
      if (p.u - p.halfSpanU < minU) minU = p.u - p.halfSpanU;
      if (p.u + p.halfSpanU > maxU) maxU = p.u + p.halfSpanU;
      if (p.depth < minD) minD = p.depth;
      if (p.depth > maxD) maxD = p.depth;
      facingSum += p.facing;
      // Positive when taller objects are farther from camera (smaller depth)
      amphitheaterSum += (p.h - avgH) * -p.depth;
    }

    const spanU = Math.max(0.5, maxU - minU);
    const spanD = Math.max(0.5, maxD - minD);
    const aspectBonus = Math.min(3.2, spanU / Math.max(0.6, spanD));

    // Pairwise horizontal occlusion penalty (heavier when a tall/close piece eclipses a short/far piece)
    let overlapPenalty = 0;
    let minGapRatio = 1.5;
    for (let i = 0; i < proj.length; i += 1) {
      for (let j = i + 1; j < proj.length; j += 1) {
        const pi = proj[i];
        const pj = proj[j];
        const distU = Math.abs(pi.u - pj.u);
        const sumR = pi.halfSpanU + pj.halfSpanU;
        const overlap = Math.max(0, sumR - distU);
        const normDist = distU / Math.max(0.25, spanU);
        if (normDist < minGapRatio) minGapRatio = normDist;
        if (overlap > 0) {
          const front = pi.depth >= pj.depth ? pi : pj;
          const back = pi.depth >= pj.depth ? pj : pi;
          const eclipseWeight = front.h >= back.h * 0.9 ? 1.8 : 0.95;
          overlapPenalty += (overlap / Math.max(0.3, Math.min(pi.halfSpanU, pj.halfSpanU))) * eclipseWeight;
        }
      }
    }

    // Prefer genuine 3/4 diagonal angles over flat 0/90/180/270 orthogonal box edges
    const diagonalBonus = 0.5 - 0.5 * Math.cos(4 * a); // 0 at 0/90°, 1 at 45/135°
    const amphitheaterNorm = amphitheaterSum / Math.max(1, normalized.length * avgH * spanD);
    const facingAvg = facingSum / normalized.length;

    const score =
      aspectBonus * 2.4 +
      minGapRatio * Math.min(8, normalized.length) * 1.4 -
      overlapPenalty * 1.85 +
      amphitheaterNorm * 1.15 +
      facingAvg * 0.55 +
      diagonalBonus * 0.42;

    if (score > bestScore) {
      bestScore = score;
      bestAzim = azimDeg;
      bestDepthRatio = spanD / Math.max(0.5, spanU);
    }
  }

  // Adapt pitch subtly: deeper clusters get a slightly higher hero angle so rear objects stay unobstructed
  const baseElev = normalized.length >= 6 ? 24 : 20;
  const elevationDeg = Math.max(18, Math.min(29, Math.round(baseElev + Math.min(1, bestDepthRatio) * 4.5)));

  return {
    azimuthDeg: Math.round(bestAzim * 10) / 10,
    elevationDeg,
    score: Math.round(bestScore * 1000) / 1000
  };
}

/**
 * Selects the optimal hero 3/4 camera azimuth & elevation (in degrees) for an individual 3D sculpture.
 */
export function selectBestSculptureCameraAngle({
  sizeX = 1,
  sizeY = 1,
  sizeZ = 1,
  yawDeg = 0
} = {}) {
  const sx = Math.max(0.05, Number(sizeX || 1));
  const sy = Math.max(0.05, Number(sizeY || 1));
  const sz = Math.max(0.05, Number(sizeZ || 1));
  const broadShift = sz > sx * 1.25 ? 90 : 0;
  const azimuthDeg = (((Number(yawDeg || 0) || 0) + broadShift + 34) % 360 + 360) % 360;
  const maxHoriz = Math.max(sx, sz);
  const tallRatio = sy / maxHoriz;
  const elevationDeg = tallRatio > 1.45 ? 16 : tallRatio < 0.42 ? 28 : 21;
  return { azimuthDeg, elevationDeg };
}

const OG_COMPASS_CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * Converts a live MapLibre 3D viewport (`bearing`, `pitch`) into the matching parcel-local
 * Three.js studio camera angle (`azimuthDeg`, `elevationDeg`) for `renderLandOgWebglShot`.
 * Accounts for the parcel's clockwise `rotationDeg` so the captured OG card matches the exact
 * side and tilt the owner is currently viewing.
 * @param {{ bearing?: number | string | null, bearingDeg?: number | string | null, pitch?: number | string | null, pitchDeg?: number | string | null } | null | undefined} viewport
 * @param {{ rotationDeg?: number | string | null, volume?: { rotationDeg?: number | string | null } } | null} [parcel]
 */
export function mapViewportToOgCameraAngle(viewport, parcel = null) {
  if (!viewport || typeof viewport !== 'object') return null;
  const rawBearing = viewport.bearing ?? viewport.bearingDeg;
  const rawPitch = viewport.pitch ?? viewport.pitchDeg;
  const hasBearing =
    rawBearing !== null &&
    rawBearing !== undefined &&
    rawBearing !== '' &&
    Number.isFinite(Number(rawBearing));
  const hasPitch =
    rawPitch !== null &&
    rawPitch !== undefined &&
    rawPitch !== '' &&
    Number.isFinite(Number(rawPitch));
  if (!hasBearing && !hasPitch) return null;

  const roundedBearing =
    Math.round(((((hasBearing ? Number(rawBearing) : 0) % 360) + 360) % 360) * 10) / 10;
  const bearingDeg = roundedBearing === 360 ? 0 : roundedBearing;
  const rawRot = parcel?.volume?.rotationDeg ?? parcel?.rotationDeg ?? 0;
  const parcelRotationDeg = Number.isFinite(Number(rawRot)) ? Number(rawRot) : 0;
  const roundedAz =
    Math.round((((-(bearingDeg - parcelRotationDeg)) % 360) + 360) % 360 * 10) / 10;
  const azimuthDeg = roundedAz === 360 ? 0 : roundedAz;

  const pitchDeg =
    Math.round(Math.max(0, Math.min(85, hasPitch ? Number(rawPitch) : 58)) * 10) / 10;
  const elevationDeg = Math.round(Math.max(8, Math.min(76, 90 - pitchDeg)) * 10) / 10;
  const cardinal = OG_COMPASS_CARDINALS[Math.round(bearingDeg / 45) % 8];
  const label = `${Math.round(bearingDeg)}° ${cardinal} · ${Math.round(elevationDeg)}° elev`;

  return {
    azimuthDeg,
    elevationDeg,
    bearingDeg,
    pitchDeg,
    parcelRotationDeg,
    cardinal,
    label
  };
}

const OG_IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

function decodeBase64ToBytes(b64) {
  const cleanB64 = String(b64 || '').replace(/\s+/g, '');
  if (!cleanB64) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(cleanB64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(cleanB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Decodes a validated base64 image data URL (`png`, `jpeg`, `webp`) into raw bytes.
 * Works in both Node.js and Cloudflare Workers runtimes.
 */
export function decodeOgImageDataUrl(dataUrl, { maxBytes = 1.6 * 1024 * 1024 } = {}) {
  const str = String(dataUrl || '').trim();
  if (!str) return null;
  const match = str.match(OG_IMAGE_DATA_URL_RE);
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  try {
    const bytes = decodeBase64ToBytes(match[2]);
    if (!bytes.length || bytes.length > maxBytes) return null;
    return { mime, bytes };
  } catch {
    return null;
  }
}

// Precomputed IEEE 802.3 CRC32 table for valid PNG chunks
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, data) {
  const len = data.length;
  const out = new Uint8Array(12 + len);
  const view = new DataView(out.buffer);
  view.setUint32(0, len, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = typeStr.charCodeAt(i);
  }
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + len);
  view.setUint32(8 + len, crc32(crcInput), false);
  return out;
}

async function runStreamTransform(stream, inputBytes) {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(inputBytes).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const ch of chunks) {
    merged.set(ch, offset);
    offset += ch.byteLength;
  }
  return merged;
}

async function deflateZlib(rawBytes) {
  return runStreamTransform(new CompressionStream('deflate'), rawBytes);
}

async function inflateZlib(compressedBytes) {
  return runStreamTransform(new DecompressionStream('deflate'), compressedBytes);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Lightweight zero-dependency 8-bit PNG decoder (color types 0, 2, 4, 6; filters 0–4)
 * using Web-standard `DecompressionStream('deflate')`. Returns `{ width, height, rgba }`
 * or `null` for unsupported/non-PNG/oversized payloads.
 */
export async function decodePngToRgba(bytes, { maxDim = 1024 } = {}) {
  try {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
    if (buf.byteLength < 33) return null;
    if (
      buf[0] !== 137 ||
      buf[1] !== 80 ||
      buf[2] !== 78 ||
      buf[3] !== 71 ||
      buf[4] !== 13 ||
      buf[5] !== 10 ||
      buf[6] !== 26 ||
      buf[7] !== 10
    ) {
      return null;
    }
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let pos = 8;
    let width = 0;
    let height = 0;
    let bitDepth = 0;
    let colorType = 0;
    let interlace = 0;
    const idatChunks = [];
    let idatTotal = 0;

    while (pos + 12 <= buf.byteLength) {
      const len = view.getUint32(pos, false);
      const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
      const dataStart = pos + 8;
      if (dataStart + len + 4 > buf.byteLength) break;
      if (type === 'IHDR' && len >= 13) {
        width = view.getUint32(dataStart, false);
        height = view.getUint32(dataStart + 4, false);
        bitDepth = buf[dataStart + 8];
        colorType = buf[dataStart + 9];
        interlace = buf[dataStart + 12];
      } else if (type === 'IDAT') {
        const chunk = buf.subarray(dataStart, dataStart + len);
        idatChunks.push(chunk);
        idatTotal += chunk.byteLength;
      } else if (type === 'IEND') {
        break;
      }
      pos = dataStart + len + 4;
    }

    if (
      !width ||
      !height ||
      width > maxDim ||
      height > maxDim ||
      bitDepth !== 8 ||
      interlace !== 0 ||
      idatTotal === 0
    ) {
      return null;
    }

    const channels =
      colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
    if (!channels) return null;

    const idat = new Uint8Array(idatTotal);
    let off = 0;
    for (const ch of idatChunks) {
      idat.set(ch, off);
      off += ch.byteLength;
    }
    const inflated = await inflateZlib(idat);
    const stride = width * channels;
    if (inflated.byteLength < height * (stride + 1)) return null;

    const recon = new Uint8Array(height * stride);
    for (let y = 0; y < height; y += 1) {
      const fType = inflated[y * (stride + 1)];
      const srcRow = y * (stride + 1) + 1;
      const dstRow = y * stride;
      const prevRow = (y - 1) * stride;
      for (let x = 0; x < stride; x += 1) {
        const raw = inflated[srcRow + x];
        const a = x >= channels ? recon[dstRow + x - channels] : 0;
        const b = y > 0 ? recon[prevRow + x] : 0;
        const c = x >= channels && y > 0 ? recon[prevRow + x - channels] : 0;
        let val = raw;
        if (fType === 1) val = (raw + a) & 0xff;
        else if (fType === 2) val = (raw + b) & 0xff;
        else if (fType === 3) val = (raw + ((a + b) >>> 1)) & 0xff;
        else if (fType === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
        recon[dstRow + x] = val;
      }
    }

    if (colorType === 6) {
      return { width, height, rgba: recon };
    }
    const rgba = new Uint8Array(width * height * 4);
    for (let i = 0, p = 0; i < width * height; i += 1, p += 4) {
      if (colorType === 2) {
        const s = i * 3;
        rgba[p] = recon[s];
        rgba[p + 1] = recon[s + 1];
        rgba[p + 2] = recon[s + 2];
        rgba[p + 3] = 255;
      } else if (colorType === 4) {
        const s = i * 2;
        rgba[p] = recon[s];
        rgba[p + 1] = recon[s];
        rgba[p + 2] = recon[s];
        rgba[p + 3] = recon[s + 1];
      } else {
        const g = recon[i];
        rgba[p] = g;
        rgba[p + 1] = g;
        rgba[p + 2] = g;
        rgba[p + 3] = 255;
      }
    }
    return { width, height, rgba };
  } catch {
    return null;
  }
}

/**
 * Decodes either a PNG or baseline/extended-sequential JPEG byte buffer into `{ width, height, rgba }`.
 */
export async function decodeRasterImageToRgba(bytes, { maxDim = 280 } = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  if (buf.byteLength < 16) return null;
  if (isJpegBytes(buf)) {
    return decodeJpegToRgba(buf, { maxDim });
  }
  return decodePngToRgba(buf, { maxDim });
}

/**
 * Tightly crops flat dark outer borders (and thin perimeter OG frames) around the rendered
 * 3D subject so miniature preview cards floating over isometric region prisms stay bold and vivid.
 */
function cropRegionThumbSprite(sprite) {
  if (!sprite?.rgba || sprite.width < 24 || sprite.height < 24) return sprite;
  const { width: w, height: h, rgba } = sprite;
  const sampleAt = (sx, sy) => {
    const i = (Math.max(0, Math.min(h - 1, sy)) * w + Math.max(0, Math.min(w - 1, sx))) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2]];
  };
  const insetX = Math.max(2, Math.floor(w * 0.08));
  const insetY = Math.max(2, Math.floor(h * 0.14));
  const corners = [
    sampleAt(insetX, insetY),
    sampleAt(w - 1 - insetX, insetY),
    sampleAt(insetX, h - 1 - insetY),
    sampleAt(w - 1 - insetX, h - 1 - insetY)
  ];
  const br = (corners[0][0] + corners[1][0] + corners[2][0] + corners[3][0]) * 0.25;
  const bg = (corners[0][1] + corners[1][1] + corners[2][1] + corners[3][1]) * 0.25;
  const bb = (corners[0][2] + corners[1][2] + corners[2][2] + corners[3][2]) * 0.25;

  // Skip outer decorative hairline frame borders; for wide 1.91:1 cards also stay inset from edges
  const xStart = Math.floor(w * 0.06);
  const xEnd = Math.ceil(w * 0.94);
  const yStart = Math.floor(h * (w / h > 1.6 ? 0.14 : 0.06));
  const yEnd = Math.ceil(h * (w / h > 1.6 ? 0.88 : 0.94));
  const threshold = 44;

  let minX = xEnd;
  let maxX = xStart;
  let minY = yEnd;
  let maxY = yStart;
  let hits = 0;

  for (let y = yStart; y < yEnd; y += 2) {
    const row = y * w * 4;
    for (let x = xStart; x < xEnd; x += 2) {
      const idx = row + x * 4;
      if (rgba[idx + 3] < 24) continue;
      const diff =
        Math.abs(rgba[idx] - br) +
        Math.abs(rgba[idx + 1] - bg) +
        Math.abs(rgba[idx + 2] - bb);
      if (diff > threshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        hits += 1;
      }
    }
  }

  if (hits < 16 || maxX - minX < w * 0.14 || maxY - minY < h * 0.14) {
    // Fallback to clean center crop removing outer empty frame bars on wide 1.91:1 renders
    if (w / h > 1.55) {
      const cw = Math.max(24, Math.round(h * 1.28));
      const ch = Math.max(24, Math.round(h * 0.8));
      const cx0 = Math.max(0, Math.floor((w - cw) / 2));
      const cy0 = Math.max(0, Math.floor((h - ch) / 2));
      const out = new Uint8Array(cw * ch * 4);
      for (let row = 0; row < ch; row += 1) {
        const srcOff = ((cy0 + row) * w + cx0) * 4;
        out.set(rgba.subarray(srcOff, srcOff + cw * 4), row * cw * 4);
      }
      return { width: cw, height: ch, rgba: out };
    }
    return sprite;
  }

  const padX = Math.max(6, Math.round((maxX - minX) * 0.12));
  const padY = Math.max(6, Math.round((maxY - minY) * 0.14));
  let cx0 = Math.max(xStart, minX - padX);
  let cy0 = Math.max(yStart, minY - padY);
  let cx1 = Math.min(xEnd, maxX + padX);
  let cy1 = Math.min(yEnd, maxY + padY);
  let cw = cx1 - cx0;
  let ch = cy1 - cy0;

  // Keep thumbnail card proportions pleasant (between 0.85:1 and 1.48:1)
  const ratio = cw / Math.max(1, ch);
  if (ratio > 1.48) {
    const targetH = Math.min(h, Math.round(cw / 1.42));
    const midY = (cy0 + cy1) * 0.5;
    cy0 = Math.max(0, Math.round(midY - targetH / 2));
    cy1 = Math.min(h, cy0 + targetH);
    cy0 = Math.max(0, cy1 - targetH);
    ch = cy1 - cy0;
  } else if (ratio < 0.85) {
    const targetW = Math.min(w, Math.round(ch * 0.92));
    const midX = (cx0 + cx1) * 0.5;
    cx0 = Math.max(0, Math.round(midX - targetW / 2));
    cx1 = Math.min(w, cx0 + targetW);
    cx0 = Math.max(0, cx1 - targetW);
    cw = cx1 - cx0;
  }

  if (cw >= w * 0.92 && ch >= h * 0.92) return sprite;
  const out = new Uint8Array(cw * ch * 4);
  for (let row = 0; row < ch; row += 1) {
    const srcOff = ((cy0 + row) * w + cx0) * 4;
    out.set(rgba.subarray(srcOff, srcOff + cw * 4), row * cw * 4);
  }
  return { width: cw, height: ch, rgba: out };
}

// Lazily decoded, memoized real brand lockup sprite & antialiased Audiowide font atlases
let decodedAssetsPromise = null;

async function getDecodedBrandAssets() {
  if (!decodedAssetsPromise) {
    decodedAssetsPromise = (async () => {
      const [lockupFiltered, titleAlpha, metaAlpha] = await Promise.all([
        inflateZlib(decodeBase64ToBytes(OG_BRAND_LOCKUP_DATA.deflateB64)),
        inflateZlib(decodeBase64ToBytes(OG_FONT_TITLE_DATA.deflateB64)),
        inflateZlib(decodeBase64ToBytes(OG_FONT_META_DATA.deflateB64))
      ]);
      const lw = OG_BRAND_LOCKUP_DATA.width;
      const lh = OG_BRAND_LOCKUP_DATA.height;
      const stride = lw * 4;
      const lockupRgba = new Uint8Array(lw * lh * 4);
      for (let y = 0; y < lh; y += 1) {
        const rowOff = y * stride;
        lockupRgba[rowOff] = lockupFiltered[rowOff];
        lockupRgba[rowOff + 1] = lockupFiltered[rowOff + 1];
        lockupRgba[rowOff + 2] = lockupFiltered[rowOff + 2];
        lockupRgba[rowOff + 3] = lockupFiltered[rowOff + 3];
        for (let x = 4; x < stride; x += 1) {
          lockupRgba[rowOff + x] = (lockupFiltered[rowOff + x] + lockupRgba[rowOff + x - 4]) & 0xff;
        }
      }
      return {
        lockup: { width: lw, height: lh, rgba: lockupRgba },
        titleFont: { ...OG_FONT_TITLE_DATA, alpha: titleAlpha },
        metaFont: { ...OG_FONT_META_DATA, alpha: metaAlpha }
      };
    })().catch((err) => {
      decodedAssetsPromise = null;
      throw err;
    });
  }
  return decodedAssetsPromise;
}

function sanitizeAtlasText(raw, glyphs) {
  const normalized = String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\|/g, '·')
    .replace(/\s+/g, ' ')
    .trim();
  let out = '';
  for (const ch of normalized) {
    if (glyphs[ch]) {
      out += ch;
    } else if (ch === ' ') {
      out += ' ';
    } else if (/[À-ÖØ-öø-ÿ]/.test(ch)) {
      const ascii = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      for (const a of ascii) {
        if (glyphs[a]) out += a;
      }
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

function createCanvas(width, height, assets) {
  // Opaque RGB framebuffer (faster blends & smaller PNG output)
  const buf = new Uint8Array(width * height * 3);

  function blendPixel(ix, iy, r, g, b, a = 1) {
    if (ix < 0 || iy < 0 || ix >= width || iy >= height || a <= 0.002) return;
    const idx = (iy * width + ix) * 3;
    if (a >= 0.998) {
      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      return;
    }
    const inv = 1 - a;
    buf[idx] = Math.round(buf[idx] * inv + r * a);
    buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * a);
    buf[idx + 2] = Math.round(buf[idx + 2] * inv + b * a);
  }

  function fillRect(x, y, w, h, r, g, b, a = 1) {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.ceil(x + w));
    const y1 = Math.min(height, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        blendPixel(px, py, r, g, b, a);
      }
    }
  }

  // Smooth SDF antialiased rounded rectangle fill
  function fillRoundedRect(x, y, w, h, radius, r, g, b, a = 1) {
    if (w <= 0 || h <= 0 || a <= 0) return;
    const rad = Math.max(0, Math.min(radius, w / 2, h / 2));
    const hw = w / 2;
    const hh = h / 2;
    const cx = x + hw;
    const cy = y + hh;
    const bx = hw - rad;
    const by = hh - rad;
    const x0 = Math.max(0, Math.floor(x - 1));
    const y0 = Math.max(0, Math.floor(y - 1));
    const x1 = Math.min(width - 1, Math.ceil(x + w + 1));
    const y1 = Math.min(height - 1, Math.ceil(y + h + 1));
    for (let py = y0; py <= y1; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      const my = qy > 0 ? qy : 0;
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const mx = qx > 0 ? qx : 0;
        const dist = Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - rad;
        if (dist < 0.75) {
          const cov = dist <= -0.75 ? 1 : (0.75 - dist) / 1.5;
          blendPixel(px, py, r, g, b, a * cov);
        }
      }
    }
  }

  // Smooth SDF antialiased rounded rectangle stroke
  function strokeRoundedRect(x, y, w, h, radius, thickness, r, g, b, a = 1) {
    if (w <= 0 || h <= 0 || thickness <= 0 || a <= 0) return;
    const rad = Math.max(0, Math.min(radius, w / 2, h / 2));
    const hw = w / 2;
    const hh = h / 2;
    const cx = x + hw;
    const cy = y + hh;
    const bx = hw - rad;
    const by = hh - rad;
    const halfT = thickness / 2;
    const pad = Math.ceil(halfT + 2);
    const x0 = Math.max(0, Math.floor(x - pad));
    const y0 = Math.max(0, Math.floor(y - pad));
    const x1 = Math.min(width - 1, Math.ceil(x + w + pad));
    const y1 = Math.min(height - 1, Math.ceil(y + h + pad));
    for (let py = y0; py <= y1; py += 1) {
      const qy = Math.abs(py + 0.5 - cy) - by;
      const my = qy > 0 ? qy : 0;
      for (let px = x0; px <= x1; px += 1) {
        const qx = Math.abs(px + 0.5 - cx) - bx;
        const mx = qx > 0 ? qx : 0;
        const sdf = Math.hypot(mx, my) + Math.min(Math.max(qx, qy), 0) - rad;
        const edgeDist = Math.abs(sdf) - halfT;
        if (edgeDist < 0.8) {
          const cov = edgeDist <= -0.8 ? 1 : (0.8 - edgeDist) / 1.6;
          blendPixel(px, py, r, g, b, a * cov);
        }
      }
    }
  }

  // Soft radial ellipse fill (ideal for ambient contact shadows & floor glows)
  function fillSoftEllipse(cx, cy, rx, ry, r, g, b, maxAlpha = 0.5, power = 1.8) {
    if (rx <= 0.5 || ry <= 0.5 || maxAlpha <= 0) return;
    const x0 = Math.max(0, Math.floor(cx - rx - 1));
    const y0 = Math.max(0, Math.floor(cy - ry - 1));
    const x1 = Math.min(width - 1, Math.ceil(cx + rx + 1));
    const y1 = Math.min(height - 1, Math.ceil(cy + ry + 1));
    const invRx = 1 / rx;
    const invRy = 1 / ry;
    for (let py = y0; py <= y1; py += 1) {
      const dy = (py + 0.5 - cy) * invRy;
      const dy2 = dy * dy;
      if (dy2 >= 1) continue;
      for (let px = x0; px <= x1; px += 1) {
        const dx = (px + 0.5 - cx) * invRx;
        const d2 = dx * dx + dy2;
        if (d2 >= 1) continue;
        const t = 1 - Math.sqrt(d2);
        blendPixel(px, py, r, g, b, maxAlpha * Math.pow(t, power));
      }
    }
  }

  function strokeEllipse(cx, cy, rx, ry, thickness, r, g, b, a = 1) {
    if (rx <= 1 || ry <= 1 || a <= 0) return;
    const segs = Math.max(24, Math.min(96, Math.round((rx + ry) * 0.45)));
    let prevX = cx + rx;
    let prevY = cy;
    for (let i = 1; i <= segs; i += 1) {
      const th = (i / segs) * Math.PI * 2;
      const nx = cx + Math.cos(th) * rx;
      const ny = cy + Math.sin(th) * ry;
      drawLine(prevX, prevY, nx, ny, thickness, r, g, b, a);
      prevX = nx;
      prevY = ny;
    }
  }

  function fillCircle(cx, cy, rad, r, g, b, a = 1) {
    const x0 = Math.max(0, Math.floor(cx - rad - 1));
    const y0 = Math.max(0, Math.floor(cy - rad - 1));
    const x1 = Math.min(width - 1, Math.ceil(cx + rad + 1));
    const y1 = Math.min(height - 1, Math.ceil(cy + rad + 1));
    for (let py = y0; py <= y1; py += 1) {
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px += 1) {
        const dx = px + 0.5 - cx;
        const d = Math.hypot(dx, dy) - rad;
        if (d < 0.75) {
          const cov = d <= -0.75 ? 1 : (0.75 - d) / 1.5;
          blendPixel(px, py, r, g, b, a * cov);
        }
      }
    }
  }

  // Signed-distance antialiased line segment renderer (crisp glowing neon wireframes!)
  function drawLine(x0, y0, x1, y1, thickness, r, g, b, a = 1) {
    if (a <= 0.002) return;
    const halfT = Math.max(0.35, thickness * 0.5);
    const pad = halfT + 1.25;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - pad));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1) + pad));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - pad));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1) + pad));
    if (minX > maxX || minY > maxY) return;

    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = dx * dx + dy * dy;
    if (len2 < 0.0001) {
      fillCircle(x0, y0, halfT, r, g, b, a);
      return;
    }
    const invLen2 = 1 / len2;
    const len = Math.sqrt(len2);
    // Walk along narrow bounding corridor so long diagonal lines stay very fast
    const steps = Math.max(1, Math.ceil(len));
    if (steps > 48 && Math.abs(dx) > 12 && Math.abs(dy) > 12) {
      const slope = dy / dx;
      if (Math.abs(slope) <= 1) {
        const band = Math.ceil(pad * Math.hypot(1, slope)) + 1;
        for (let px = minX; px <= maxX; px += 1) {
          const expectedY = y0 + (px + 0.5 - x0) * slope;
          const sy0 = Math.max(minY, Math.floor(expectedY - band));
          const sy1 = Math.min(maxY, Math.ceil(expectedY + band));
          for (let py = sy0; py <= sy1; py += 1) {
            const t = Math.max(0, Math.min(1, ((px + 0.5 - x0) * dx + (py + 0.5 - y0) * dy) * invLen2));
            const dist = Math.hypot(px + 0.5 - (x0 + t * dx), py + 0.5 - (y0 + t * dy)) - halfT;
            if (dist < 0.85) {
              const cov = dist <= -0.85 ? 1 : (0.85 - dist) / 1.7;
              blendPixel(px, py, r, g, b, a * cov);
            }
          }
        }
      } else {
        const invSlope = dx / dy;
        const band = Math.ceil(pad * Math.hypot(1, invSlope)) + 1;
        for (let py = minY; py <= maxY; py += 1) {
          const expectedX = x0 + (py + 0.5 - y0) * invSlope;
          const sx0 = Math.max(minX, Math.floor(expectedX - band));
          const sx1 = Math.min(maxX, Math.ceil(expectedX + band));
          for (let px = sx0; px <= sx1; px += 1) {
            const t = Math.max(0, Math.min(1, ((px + 0.5 - x0) * dx + (py + 0.5 - y0) * dy) * invLen2));
            const dist = Math.hypot(px + 0.5 - (x0 + t * dx), py + 0.5 - (y0 + t * dy)) - halfT;
            if (dist < 0.85) {
              const cov = dist <= -0.85 ? 1 : (0.85 - dist) / 1.7;
              blendPixel(px, py, r, g, b, a * cov);
            }
          }
        }
      }
      return;
    }

    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const t = Math.max(0, Math.min(1, ((px + 0.5 - x0) * dx + (py + 0.5 - y0) * dy) * invLen2));
        const dist = Math.hypot(px + 0.5 - (x0 + t * dx), py + 0.5 - (y0 + t * dy)) - halfT;
        if (dist < 0.85) {
          const cov = dist <= -0.85 ? 1 : (0.85 - dist) / 1.7;
          blendPixel(px, py, r, g, b, a * cov);
        }
      }
    }
  }

  function fillPolygon(points, r, g, b, a = 1) {
    if (!Array.isArray(points) || points.length < 3 || a <= 0.002) return;
    let minY = height;
    let maxY = 0;
    for (const [, py] of points) {
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(height - 1, Math.ceil(maxY));
    for (let py = y0; py <= y1; py += 1) {
      const scanY = py + 0.5;
      const nodes = [];
      for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
        const [xi, yi] = points[i];
        const [xj, yj] = points[j];
        if ((yi < scanY && yj >= scanY) || (yj < scanY && yi >= scanY)) {
          nodes.push(xi + ((scanY - yi) / (yj - yi)) * (xj - xi));
        }
      }
      if (nodes.length < 2) continue;
      nodes.sort((u, v) => u - v);
      for (let n = 0; n < nodes.length - 1; n += 2) {
        const left = nodes[n];
        const right = nodes[n + 1];
        if (right <= left) continue;
        const xStart = Math.max(0, Math.floor(left));
        const xEnd = Math.min(width - 1, Math.floor(right));
        for (let px = xStart; px <= xEnd; px += 1) {
          const cov = Math.min(px + 1, right) - Math.max(px, left);
          if (cov > 0.02) {
            blendPixel(px, py, r, g, b, a * cov);
          }
        }
      }
    }
  }

  // Bilinear (with box supersampling when strongly downscaling) RGBA sprite blitter
  function drawRgbaSprite(sprite, dx, dy, dw, dh, { alpha = 1, clipRadius = 0, shadowAlpha = 0 } = {}) {
    if (!sprite?.rgba || !sprite.width || !sprite.height || dw <= 0 || dh <= 0) return;
    const sw = sprite.width;
    const sh = sprite.height;
    const src = sprite.rgba;
    const scaleX = sw / dw;
    const scaleY = sh / dh;
    const superX = scaleX > 1.8 ? 2 : 1;
    const superY = scaleY > 1.8 ? 2 : 1;
    const samples = superX * superY;

    const sampleBilinear = (u, v) => {
      const fx = Math.max(0, Math.min(sw - 1, u));
      const fy = Math.max(0, Math.min(sh - 1, v));
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(sw - 1, x0 + 1);
      const y1 = Math.min(sh - 1, y0 + 1);
      const tx = fx - x0;
      const ty = fy - y0;
      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const w00 = (1 - tx) * (1 - ty);
      const w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty;
      const w11 = tx * ty;
      const a00 = src[i00 + 3] * w00;
      const a10 = src[i10 + 3] * w10;
      const a01 = src[i01 + 3] * w01;
      const a11 = src[i11 + 3] * w11;
      const aSum = a00 + a10 + a01 + a11;
      if (aSum <= 0.5) return [0, 0, 0, 0];
      const r = (src[i00] * a00 + src[i10] * a10 + src[i01] * a01 + src[i11] * a11) / aSum;
      const g = (src[i00 + 1] * a00 + src[i10 + 1] * a10 + src[i01 + 1] * a01 + src[i11 + 1] * a11) / aSum;
      const b = (src[i00 + 2] * a00 + src[i10 + 2] * a10 + src[i01 + 2] * a01 + src[i11 + 2] * a11) / aSum;
      return [r, g, b, aSum / 255];
    };

    const x0 = Math.max(0, Math.floor(dx));
    const y0 = Math.max(0, Math.floor(dy));
    const x1 = Math.min(width - 1, Math.ceil(dx + dw));
    const y1 = Math.min(height - 1, Math.ceil(dy + dh));
    const rad = Math.max(0, Math.min(clipRadius, dw / 2, dh / 2));
    const hw = dw / 2;
    const hh = dh / 2;
    const rcx = dx + hw;
    const rcy = dy + hh;
    const rbx = hw - rad;
    const rby = hh - rad;

    for (let py = y0; py <= y1; py += 1) {
      for (let px = x0; px <= x1; px += 1) {
        if (px + 0.5 < dx || px + 0.5 > dx + dw || py + 0.5 < dy || py + 0.5 > dy + dh) continue;
        let clipCov = 1;
        if (rad > 0) {
          const qx = Math.abs(px + 0.5 - rcx) - rbx;
          const qy = Math.abs(py + 0.5 - rcy) - rby;
          const dist = Math.hypot(qx > 0 ? qx : 0, qy > 0 ? qy : 0) + Math.min(Math.max(qx, qy), 0) - rad;
          if (dist >= 0.75) continue;
          if (dist > -0.75) clipCov = (0.75 - dist) / 1.5;
        }
        let rr = 0;
        let gg = 0;
        let bb = 0;
        let aa = 0;
        for (let sy = 0; sy < superY; sy += 1) {
          const v = ((py + (sy + 0.5) / superY - dy) / dh) * (sh - 1);
          for (let sx = 0; sx < superX; sx += 1) {
            const u = ((px + (sx + 0.5) / superX - dx) / dw) * (sw - 1);
            const [sr, sg, sb, sa] = sampleBilinear(u, v);
            rr += sr * sa;
            gg += sg * sa;
            bb += sb * sa;
            aa += sa;
          }
        }
        if (aa <= 0.002) continue;
        const avgA = (aa / samples) * alpha * clipCov;
        if (shadowAlpha > 0) {
          blendPixel(px + 2, py + 3, 2, 5, 14, avgA * shadowAlpha);
        }
        blendPixel(px, py, rr / aa, gg / aa, bb / aa, avgA);
      }
    }
  }

  function pickFont(fontSize) {
    return fontSize >= 25 ? assets.titleFont : assets.metaFont;
  }

  function measureText(rawText, fontSize, letterSpacing = 0) {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return 0;
    const scale = fontSize / font.size;
    let w = 0;
    for (let i = 0; i < clean.length; i += 1) {
      const g = font.glyphs[clean[i]] || font.glyphs[' '];
      if (!g) continue;
      w += g[6] * scale;
      if (i < clean.length - 1) w += letterSpacing;
    }
    return w;
  }

  function fitTextWithEllipsis(rawText, fontSize, maxWidth, letterSpacing = 0) {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return '';
    if (measureText(clean, fontSize, letterSpacing) <= maxWidth) return clean;
    const ell = font.glyphs['…'] ? '…' : '...';
    let lo = 1;
    let hi = clean.length;
    let best = ell;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const cand = `${clean.slice(0, mid).trimEnd()}${ell}`;
      if (measureText(cand, fontSize, letterSpacing) <= maxWidth) {
        best = cand;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  function drawAtlasText(
    rawText,
    x,
    yTop,
    fontSize,
    r,
    g,
    b,
    { alpha = 1, letterSpacing = 0, shadowAlpha = 0, shadowOffsetY = 2 } = {}
  ) {
    const font = pickFont(fontSize);
    const clean = sanitizeAtlasText(rawText, font.glyphs);
    if (!clean) return 0;
    const scale = fontSize / font.size;
    const baselineY = yTop + font.ascent * scale;
    const aw = font.width;
    const alphaBuf = font.alpha;
    let cursorX = x;

    const blitGlyph = (gx, gy, gw, gh, dstX, dstY, dstW, dstH, cr, cg, cb, ca) => {
      const px0 = Math.max(0, Math.floor(dstX));
      const py0 = Math.max(0, Math.floor(dstY));
      const px1 = Math.min(width - 1, Math.ceil(dstX + dstW));
      const py1 = Math.min(height - 1, Math.ceil(dstY + dstH));
      for (let py = py0; py <= py1; py += 1) {
        const sv = ((py + 0.5 - dstY) / dstH) * gh - 0.5;
        if (sv < -0.5 || sv > gh - 0.5) continue;
        const fy = Math.max(0, Math.min(gh - 1, sv));
        const sy0 = Math.floor(fy);
        const sy1 = Math.min(gh - 1, sy0 + 1);
        const ty = fy - sy0;
        const row0 = (gy + sy0) * aw + gx;
        const row1 = (gy + sy1) * aw + gx;
        for (let px = px0; px <= px1; px += 1) {
          const su = ((px + 0.5 - dstX) / dstW) * gw - 0.5;
          if (su < -0.5 || su > gw - 0.5) continue;
          const fx = Math.max(0, Math.min(gw - 1, su));
          const sx0 = Math.floor(fx);
          const sx1 = Math.min(gw - 1, sx0 + 1);
          const tx = fx - sx0;
          const a0 = alphaBuf[row0 + sx0] * (1 - tx) + alphaBuf[row0 + sx1] * tx;
          const a1 = alphaBuf[row1 + sx0] * (1 - tx) + alphaBuf[row1 + sx1] * tx;
          const ga = ((a0 * (1 - ty) + a1 * ty) / 255) * ca;
          if (ga > 0.008) {
            blendPixel(px, py, cr, cg, cb, ga);
          }
        }
      }
    };

    for (let i = 0; i < clean.length; i += 1) {
      const glyph = font.glyphs[clean[i]] || font.glyphs[' '];
      if (!glyph) continue;
      const [gx, gy, gw, gh, ox, oy, adv] = glyph;
      if (gw > 0 && gh > 0) {
        const dstX = cursorX + ox * scale;
        const dstY = baselineY + oy * scale;
        const dstW = gw * scale;
        const dstH = gh * scale;
        if (shadowAlpha > 0) {
          blitGlyph(gx, gy, gw, gh, dstX, dstY + shadowOffsetY, dstW, dstH, 2, 5, 14, alpha * shadowAlpha);
        }
        blitGlyph(gx, gy, gw, gh, dstX, dstY, dstW, dstH, r, g, b, alpha);
      }
      cursorX += adv * scale + (i < clean.length - 1 ? letterSpacing : 0);
    }
    return cursorX - x;
  }

  function applyVerticalScrim(yStart, yEnd, r, g, b, alphaStart, alphaEnd, power = 1.4) {
    const lo = Math.max(0, Math.floor(Math.min(yStart, yEnd)));
    const hi = Math.min(height - 1, Math.ceil(Math.max(yStart, yEnd)));
    const span = Math.max(1, yEnd - yStart);
    for (let py = lo; py <= hi; py += 1) {
      const rawT = Math.max(0, Math.min(1, (py - yStart) / span));
      const t = Math.pow(rawT, power);
      const a = alphaStart + (alphaEnd - alphaStart) * t;
      if (a <= 0.002) continue;
      const inv = 1 - a;
      const rowOff = py * width * 3;
      const ra = r * a;
      const ga = g * a;
      const ba = b * a;
      for (let x = 0; x < width; x += 1) {
        const idx = rowOff + x * 3;
        buf[idx] = Math.round(buf[idx] * inv + ra);
        buf[idx + 1] = Math.round(buf[idx + 1] * inv + ga);
        buf[idx + 2] = Math.round(buf[idx + 2] * inv + ba);
      }
    }
  }

  return {
    buf,
    assets,
    blendPixel,
    fillRect,
    fillRoundedRect,
    strokeRoundedRect,
    fillSoftEllipse,
    strokeEllipse,
    fillCircle,
    drawLine,
    fillPolygon,
    drawRgbaSprite,
    measureText,
    fitTextWithEllipsis,
    drawAtlasText,
    applyVerticalScrim
  };
}

function parseHexRgb(hex, fallback = [0, 245, 212]) {
  const m = String(hex || '')
    .trim()
    .match(/^#?([0-9a-f]{6})$/i);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function scaleRgb(rgb, factor, add = 0) {
  return [
    Math.max(0, Math.min(255, Math.round(rgb[0] * factor + add))),
    Math.max(0, Math.min(255, Math.round(rgb[1] * factor + add))),
    Math.max(0, Math.min(255, Math.round(rgb[2] * factor + add)))
  ];
}

function escapeHtmlAttr(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function encodeCanvasPng(canvas) {
  const stride = OG_WIDTH * 3;
  const raw = new Uint8Array(OG_HEIGHT * (stride + 1));
  for (let y = 0; y < OG_HEIGHT; y += 1) {
    const rowOff = y * (stride + 1);
    const srcOff = y * stride;
    // PNG Sub filter (type 1) significantly cuts payload size for smooth studio gradients
    raw[rowOff] = 1;
    raw[rowOff + 1] = canvas.buf[srcOff];
    raw[rowOff + 2] = canvas.buf[srcOff + 1];
    raw[rowOff + 3] = canvas.buf[srcOff + 2];
    for (let x = 3; x < stride; x += 1) {
      raw[rowOff + 1 + x] = (canvas.buf[srcOff + x] - canvas.buf[srcOff + x - 3]) & 0xff;
    }
  }
  const compressed = await deflateZlib(raw);

  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, OG_WIDTH, false);
  ihdrView.setUint32(4, OG_HEIGHT, false);
  ihdrData[8] = 8; // 8-bit depth
  ihdrData[9] = 2; // Opaque RGB (smaller, faster for social crawlers)
  ihdrData[10] = 0;
  ihdrData[11] = 0;
  ihdrData[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = makePngChunk('IHDR', ihdrData);
  const idat = makePngChunk('IDAT', compressed);
  const iend = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let pos = 0;
  png.set(sig, pos);
  pos += sig.length;
  png.set(ihdr, pos);
  pos += ihdr.length;
  png.set(idat, pos);
  pos += idat.length;
  png.set(iend, pos);
  return png;
}

function paintMidnightBackdrop(
  canvas,
  {
    spotlightX = 600,
    spotlightY = 345,
    primaryGlow = [0, 245, 212],
    secondaryGlow = [255, 48, 136],
    showGrid = true
  } = {}
) {
  const [pr, pg, pb] = primaryGlow;
  const [sr, sg, sb] = secondaryGlow;
  for (let y = 0; y < OG_HEIGHT; y += 1) {
    const ty = y / OG_HEIGHT;
    const rowOff = y * OG_WIDTH * 3;
    for (let x = 0; x < OG_WIDTH; x += 1) {
      const tx = x / OG_WIDTH;
      // Rich dark space-navy vignette gradient
      let r = 5 + tx * 4 + (1 - Math.abs(ty - 0.54)) * 7;
      let g = 9 + tx * 7 + (1 - Math.abs(ty - 0.54)) * 13;
      let b = 20 + tx * 11 + (1 - Math.abs(ty - 0.54)) * 22;

      // Primary stage radial glow directly behind the 3D showcase
      const dxC = (x - spotlightX) / 520;
      const dyC = (y - spotlightY) / 290;
      const dC = Math.max(0, 1 - (dxC * dxC + dyC * dyC));
      const gC = dC * dC * 0.19;
      r += pr * gC;
      g += pg * gC;
      b += pb * gC;

      // Soft magenta/violet rim glow in upper-left atmospheric wash
      const dxM = (x - 180) / 480;
      const dyM = (y - 90) / 310;
      const dM = Math.max(0, 1 - (dxM * dxM + dyM * dyM));
      const gM = dM * dM * 0.14;
      r += sr * gM;
      g += sg * gM;
      b += sb * gM;

      // Subtle cool indigo rim glow in right backdrop
      const dxR = (x - 1040) / 420;
      const dyR = (y - 260) / 320;
      const dR = Math.max(0, 1 - (dxR * dxR + dyR * dyR));
      const gR = dR * dR * 0.09;
      r += 56 * gR;
      g += 130 * gR;
      b += 246 * gR;

      const idx = rowOff + x * 3;
      canvas.buf[idx] = Math.min(255, Math.round(r));
      canvas.buf[idx + 1] = Math.min(255, Math.round(g));
      canvas.buf[idx + 2] = Math.min(255, Math.round(b));
    }
  }

  if (showGrid) {
    for (let gx = 60; gx < OG_WIDTH; gx += 80) {
      canvas.drawLine(gx, 0, gx, OG_HEIGHT, 1, 148, 163, 184, 0.035);
    }
    for (let gy = 60; gy < OG_HEIGHT; gy += 80) {
      canvas.drawLine(0, gy, OG_WIDTH, gy, 1, 148, 163, 184, 0.035);
    }
  }
}

/**
 * Draws the sleek, cleanly organized top header bar with:
 *  - Left: glowing accent bar, crisp antialiased title (Audiowide), and structured metadata chips
 *  - Right: official pre-rasterized SPRAY.LAND lockup inside a subtle frosted dark-glass pill
 * Leaves the entire center hero stage AND bottom 98px X.com safe-zone 100% unobstructed.
 */
function drawOrganizedOgHeader(
  canvas,
  {
    title = 'SPRAY.LAND',
    chips = [],
    accentRgb = [0, 245, 212]
  } = {}
) {
  // Smooth top atmospheric scrim so title & brand lockup always stay crisp over bright 3D art
  canvas.applyVerticalScrim(0, 134, 4, 8, 18, 0.86, 0, 1.35);
  // Subtle bottom safe-zone floor fade so X.com's black title pill blends naturally
  canvas.applyVerticalScrim(512, OG_HEIGHT, 4, 8, 18, 0, 0.56, 1.5);

  // Subtle top-right frosted glass pill holding the REAL SPRAY.LAND transparent lockup
  const lockup = canvas.assets.lockup;
  const logoDrawW = 266;
  const logoDrawH = Math.round((logoDrawW * lockup.height) / lockup.width);
  const pillPadX = 20;
  const pillW = logoDrawW + pillPadX * 2; // 306px
  const pillH = 58;
  const pillX = OG_WIDTH - 38 - pillW; // 856px
  const pillY = 28;

  canvas.fillRoundedRect(pillX, pillY + 3, pillW, pillH, 16, 2, 5, 14, 0.5);
  canvas.fillRoundedRect(pillX, pillY, pillW, pillH, 16, 7, 13, 28, 0.82);
  canvas.strokeRoundedRect(pillX, pillY, pillW, pillH, 16, 1.4, 0, 245, 212, 0.36);
  // Subtle glass top highlight
  canvas.drawLine(pillX + 18, pillY + 1.5, pillX + pillW - 18, pillY + 1.5, 1, 255, 255, 255, 0.14);

  const logoX = pillX + (pillW - logoDrawW) / 2;
  const logoY = pillY + (pillH - logoDrawH) / 2;
  canvas.drawRgbaSprite(lockup, logoX, logoY, logoDrawW, logoDrawH, { alpha: 0.99, shadowAlpha: 0.35 });

  // Top-left vertical glowing accent bar + title + metadata chip row
  const barX = 40;
  const barY = 27;
  const barH = chips.length > 0 ? 74 : 50;
  canvas.fillRoundedRect(barX - 2, barY - 2, 9, barH + 4, 5, accentRgb[0], accentRgb[1], accentRgb[2], 0.22);
  canvas.fillRoundedRect(barX, barY, 5, barH, 3, accentRgb[0], accentRgb[1], accentRgb[2], 0.96);

  const titleX = 58;
  const maxTitleW = pillX - titleX - 28; // ~770px safe width
  const cleanRawTitle = String(title || 'SPRAY.LAND').trim() || 'SPRAY.LAND';

  // Auto-scale display title size so both short names ("OPENLANDS") and long titles fit cleanly in 1 line
  let titleSize = 40;
  for (const cand of [40, 36, 32, 29, 26]) {
    if (canvas.measureText(cleanRawTitle, cand, 0.4) <= maxTitleW) {
      titleSize = cand;
      break;
    }
    titleSize = cand;
  }
  const fittedTitle = canvas.fitTextWithEllipsis(cleanRawTitle, titleSize, maxTitleW, 0.4);
  const titleY = chips.length > 0 ? 25 + Math.round((40 - titleSize) * 0.35) : 33;
  canvas.drawAtlasText(fittedTitle, titleX, titleY, titleSize, 248, 251, 255, {
    alpha: 0.99,
    letterSpacing: 0.4,
    shadowAlpha: 0.72,
    shadowOffsetY: 3
  });

  // Cleanly formatted metadata chips right beneath the title (always within y <= 104, never colliding with bottom X bar!)
  if (chips.length > 0) {
    const chipY = 75;
    const chipH = 27;
    const chipFontSize = 13.5;
    let curX = titleX;
    const maxRowRight = pillX - 20;

    for (const chip of chips) {
      if (!chip?.text) continue;
      const padX = 11;
      const dotExtra = chip.dotRgb ? 12 : 0;
      const remainingW = maxRowRight - curX;
      if (remainingW < 64) break;
      const maxLabelW = remainingW - padX * 2 - dotExtra;
      const label = canvas.fitTextWithEllipsis(chip.text, chipFontSize, maxLabelW, 0.2);
      if (!label) continue;
      const textW = canvas.measureText(label, chipFontSize, 0.2);
      const chipW = Math.ceil(textW + padX * 2 + dotExtra);
      if (curX + chipW > maxRowRight) break;

      const bg = chip.bgRgb || [12, 22, 44];
      const border = chip.borderRgb || [148, 163, 184];
      const fg = chip.fgRgb || [226, 232, 240];
      canvas.fillRoundedRect(curX, chipY, chipW, chipH, 13, bg[0], bg[1], bg[2], chip.bgAlpha ?? 0.78);
      canvas.strokeRoundedRect(
        curX,
        chipY,
        chipW,
        chipH,
        13,
        1.1,
        border[0],
        border[1],
        border[2],
        chip.borderAlpha ?? 0.36
      );
      if (chip.dotRgb) {
        canvas.fillCircle(curX + padX + 3, chipY + chipH / 2, 3.2, chip.dotRgb[0], chip.dotRgb[1], chip.dotRgb[2], 0.96);
      }
      const textY = chipY + Math.round((chipH - chipFontSize * 1.04) / 2);
      canvas.drawAtlasText(label, curX + padX + dotExtra, textY, chipFontSize, fg[0], fg[1], fg[2], {
        alpha: 0.97,
        letterSpacing: 0.2
      });
      curX += chipW + 8;
    }
  }

  // Crisp outer glass accent border
  canvas.strokeRoundedRect(14, 14, OG_WIDTH - 28, OG_HEIGHT - 28, 20, 1.4, accentRgb[0], accentRgb[1], accentRgb[2], 0.22);
}

/**
 * Renders the default logo-only 1200x630 PNG (used when a land holder turns off
 * the land share preview image — displays the REAL SPRAY.LAND lockup centered on brand backdrop).
 */
export async function renderBrandLogoOgPng() {
  const assets = await getDecodedBrandAssets();
  const canvas = createCanvas(OG_WIDTH, OG_HEIGHT, assets);
  paintMidnightBackdrop(canvas, {
    spotlightX: 600,
    spotlightY: 300,
    primaryGlow: [0, 245, 212],
    secondaryGlow: [255, 48, 136],
    showGrid: true
  });

  // Subtle decorative studio horizon ring behind the hero lockup
  canvas.fillSoftEllipse(600, 315, 420, 140, 0, 245, 212, 0.08, 2.0);
  canvas.strokeRoundedRect(18, 18, OG_WIDTH - 36, OG_HEIGHT - 36, 22, 1.6, 0, 245, 212, 0.28);

  const lockup = assets.lockup;
  const drawW = 640;
  const drawH = Math.round((drawW * lockup.height) / lockup.width);
  const drawX = Math.round((OG_WIDTH - drawW) / 2);
  const drawY = Math.round(286 - drawH / 2);
  canvas.drawRgbaSprite(lockup, drawX, drawY, drawW, drawH, { alpha: 1, shadowAlpha: 0.55 });

  // Clean antialiased subtitle strictly above X.com's bottom safe-zone
  const sub = '3D AR GRAFFITI · 3D LANDS';
  const subSize = 18;
  const subW = canvas.measureText(sub, subSize, 1.8);
  canvas.drawAtlasText(sub, Math.round((OG_WIDTH - subW) / 2), drawY + drawH + 34, subSize, 148, 242, 228, {
    alpha: 0.9,
    letterSpacing: 1.8,
    shadowAlpha: 0.5
  });

  return encodeCanvasPng(canvas);
}

/**
 * Extracts normalized bounding extents (meters) for a sculpture from `voxels` or `meshStats`.
 */
function inferSculptureExtents(sc, scale, fallbackW, fallbackH) {
  const voxels = Array.isArray(sc?.voxels) ? sc.voxels : [];
  if (voxels.length > 0) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const step = voxels.length > 600 ? Math.ceil(voxels.length / 600) : 1;
    for (let i = 0; i < voxels.length; i += step) {
      const v = voxels[i];
      const vx = Number(v?.x);
      const vy = Number(v?.y);
      const vz = Number(v?.z);
      if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) continue;
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    if (Number.isFinite(minX)) {
      return {
        sx: Math.max(0.6, (maxX - minX + 0.16) * scale),
        sy: Math.max(0.6, (maxY - minY + 0.16) * scale),
        sz: Math.max(0.6, (maxZ - minZ + 0.16) * scale),
        voxelBounds: { minX, maxX, minY, maxY, minZ, maxZ }
      };
    }
  }
  const ms = sc?.meshStats || {};
  const rawX = Number(ms.sizeX ?? ms.width ?? ms.bounds?.x ?? 0);
  const rawY = Number(ms.sizeY ?? ms.height ?? ms.bounds?.y ?? 0);
  const rawZ = Number(ms.sizeZ ?? ms.depth ?? ms.bounds?.z ?? 0);
  if (rawX > 0.05 && rawY > 0.05 && rawZ > 0.05) {
    return {
      sx: rawX * scale,
      sy: rawY * scale,
      sz: rawZ * scale,
      voxelBounds: null
    };
  }
  return {
    sx: fallbackW * Math.sqrt(scale),
    sy: fallbackH * Math.sqrt(scale),
    sz: fallbackW * Math.sqrt(scale),
    voxelBounds: null
  };
}

/**
 * Builds a fitted 3D perspective camera that projects arbitrary world points `(wx, wy, wz)`
 * inside a target pixel stage rectangle `[left, right] x [top, bottom]`.
 */
function buildFittedPerspectiveCamera({
  pointsToFit,
  targetX,
  targetY,
  targetZ,
  azimuthDeg,
  elevationDeg,
  stageLeft,
  stageRight,
  stageTop,
  stageBottom,
  fovDeg = 34,
  padding = 0.08
}) {
  const az = (azimuthDeg * Math.PI) / 180;
  const el = (elevationDeg * Math.PI) / 180;
  // Unit vector pointing FROM target TO camera
  const dirX = Math.cos(el) * Math.sin(az);
  const dirY = Math.sin(el);
  const dirZ = Math.cos(el) * Math.cos(az);

  // Forward = -dir (from camera toward target)
  const fwdX = -dirX;
  const fwdY = -dirY;
  const fwdZ = -dirZ;

  // Right = normalize(cross(fwd, worldUp(0,1,0))) = (cos(az), 0, -sin(az))
  const rightX = Math.cos(az);
  const rightY = 0;
  const rightZ = -Math.sin(az);

  // Up = cross(right, fwd)
  const upX = rightY * fwdZ - rightZ * fwdY;
  const upY = rightZ * fwdX - rightX * fwdZ;
  const upZ = rightX * fwdY - rightY * fwdX;

  const stageW = Math.max(100, stageRight - stageLeft);
  const stageH = Math.max(100, stageBottom - stageTop);
  const usableHalfW = (stageW * (1 - padding * 2)) / 2;
  const usableHalfH = (stageH * (1 - padding * 2)) / 2;
  const focal = (stageH * 0.5) / Math.tan(((fovDeg * 0.5) * Math.PI) / 180);

  // Solve minimum camera distance along `dir` so every point fits within [usableHalfW, usableHalfH]
  let dist = 0.5;
  for (const [wx, wy, wz] of pointsToFit) {
    const rx = wx - targetX;
    const ry = wy - targetY;
    const rz = wz - targetZ;
    const cx = rx * rightX + ry * rightY + rz * rightZ;
    const cy = rx * upX + ry * upY + rz * upZ;
    const towardCam = rx * dirX + ry * dirY + rz * dirZ;
    const reqX = towardCam + (Math.abs(cx) * focal) / usableHalfW;
    const reqY = towardCam + (Math.abs(cy) * focal) / usableHalfH;
    const reqMin = towardCam + 0.5;
    if (reqX > dist) dist = reqX;
    if (reqY > dist) dist = reqY;
    if (reqMin > dist) dist = reqMin;
  }

  const camX = targetX + dirX * dist;
  const camY = targetY + dirY * dist;
  const camZ = targetZ + dirZ * dist;
  const rawCenterX = (stageLeft + stageRight) / 2;
  const rawCenterY = (stageTop + stageBottom) / 2;

  const projectRaw = (wx, wy, wz) => {
    const vx = wx - camX;
    const vy = wy - camY;
    const vz = wz - camZ;
    const px = vx * rightX + vy * rightY + vz * rightZ;
    const py = vx * upX + vy * upY + vz * upZ;
    const pz = Math.max(0.25, vx * fwdX + vy * fwdY + vz * fwdZ);
    const invZ = focal / pz;
    return [rawCenterX + px * invZ, rawCenterY - py * invZ, pz, invZ];
  };

  // Re-center exact projected screen bounding box squarely inside the stage rect
  let minSx = Infinity;
  let maxSx = -Infinity;
  let minSy = Infinity;
  let maxSy = -Infinity;
  for (const [wx, wy, wz] of pointsToFit) {
    const [sx, sy] = projectRaw(wx, wy, wz);
    if (sx < minSx) minSx = sx;
    if (sx > maxSx) maxSx = sx;
    if (sy < minSy) minSy = sy;
    if (sy > maxSy) maxSy = sy;
  }
  const shiftX = Number.isFinite(minSx) ? rawCenterX - (minSx + maxSx) / 2 : 0;
  const shiftY = Number.isFinite(minSy) ? rawCenterY - (minSy + maxSy) / 2 : 0;

  return {
    camX,
    camY,
    camZ,
    dirX,
    dirY,
    dirZ,
    dist,
    focal,
    project(wx, wy, wz) {
      const [sx, sy, pz, invZ] = projectRaw(wx, wy, wz);
      return [sx + shiftX, sy + shiftY, pz, invZ];
    },
    project2d(wx, wy, wz) {
      const [sx, sy] = projectRaw(wx, wy, wz);
      return [sx + shiftX, sy + shiftY];
    }
  };
}

/**
 * Draws a shaded 3D oriented box using perspective projection and automatic back-face culling.
 */
function drawShaded3dBox(canvas, cam, { cx, cy, cz, hx, hy, hz, yawRad = 0, rgb = [0, 245, 212], alpha = 0.96, edgeAlpha = 0 }) {
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const xform = (lx, ly, lz) => [
    cx + lx * cosY - lz * sinY,
    cy + ly,
    cz + lx * sinY + lz * cosY
  ];

  // 8 vertices (bottom 0..3, top 4..7)
  const v = [
    xform(-hx, -hy, -hz), // 0
    xform(hx, -hy, -hz),  // 1
    xform(hx, -hy, hz),   // 2
    xform(-hx, -hy, hz),  // 3
    xform(-hx, hy, -hz),  // 4
    xform(hx, hy, -hz),   // 5
    xform(hx, hy, hz),    // 6
    xform(-hx, hy, hz)    // 7
  ];

  const faces = [
    { idx: [4, 5, 6, 7], n: [0, 1, 0], shade: 1.16, lift: 28 },         // top
    { idx: [0, 3, 2, 1], n: [0, -1, 0], shade: 0.45, lift: 0 },         // bottom
    { idx: [3, 2, 6, 7], n: [-sinY, 0, cosY], shade: 0.94, lift: 6 },   // +z
    { idx: [1, 0, 4, 5], n: [sinY, 0, -cosY], shade: 0.72, lift: 0 },   // -z
    { idx: [2, 1, 5, 6], n: [cosY, 0, sinY], shade: 0.80, lift: 0 },    // +x
    { idx: [0, 3, 7, 4], n: [-cosY, 0, -sinY], shade: 0.64, lift: 0 }   // -x
  ];

  const projected = v.map((pt) => cam.project(pt[0], pt[1], pt[2]));
  const visible = [];
  for (const f of faces) {
    const fcx = (v[f.idx[0]][0] + v[f.idx[2]][0]) * 0.5;
    const fcy = (v[f.idx[0]][1] + v[f.idx[2]][1]) * 0.5;
    const fcz = (v[f.idx[0]][2] + v[f.idx[2]][2]) * 0.5;
    const toCamX = cam.camX - fcx;
    const toCamY = cam.camY - fcy;
    const toCamZ = cam.camZ - fcz;
    if (toCamX * f.n[0] + toCamY * f.n[1] + toCamZ * f.n[2] <= 0) continue;
    const avgDepth =
      (projected[f.idx[0]][2] +
        projected[f.idx[1]][2] +
        projected[f.idx[2]][2] +
        projected[f.idx[3]][2]) *
      0.25;
    visible.push({ f, avgDepth });
  }
  visible.sort((a, b) => b.avgDepth - a.avgDepth);

  for (const { f } of visible) {
    const pts = f.idx.map((k) => [projected[k][0], projected[k][1]]);
    const col = scaleRgb(rgb, f.shade, f.lift);
    canvas.fillPolygon(pts, col[0], col[1], col[2], alpha);
    if (edgeAlpha > 0) {
      const hi = scaleRgb(rgb, 1.25, 60);
      for (let e = 0; e < 4; e += 1) {
        const pA = pts[e];
        const pB = pts[(e + 1) % 4];
        canvas.drawLine(pA[0], pA[1], pB[0], pB[1], 1.1, hi[0], hi[1], hi[2], edgeAlpha);
      }
    }
  }
}

/**
 * Draws a sleek multi-faceted architectural holographic monument (pedestal + beveled diamond/octahedron
 * spire + glowing rim edges) for custom 3D GLB assets that haven't received a browser WebGL snapshot yet.
 */
function drawFaceted3dMonument(canvas, cam, { x, y, z, radius, height, yawRad, rgb, variant = 0 }) {
  const baseH = Math.max(height * 0.14, 0.45);
  const baseR = radius * 0.92;
  // Ground contact shadow + luminous anchor ring
  const [gx, gy, , gScale] = cam.project(x, 0.02, z);
  const srX = Math.max(14, baseR * gScale * 1.45);
  const srY = Math.max(6, srX * 0.34);
  canvas.fillSoftEllipse(gx, gy + 2, srX * 1.25, srY * 1.25, 2, 5, 14, 0.62, 1.6);
  canvas.fillSoftEllipse(gx, gy, srX * 0.95, srY * 0.95, rgb[0], rgb[1], rgb[2], 0.24, 1.9);
  canvas.strokeEllipse(gx, gy, srX * 0.82, srY * 0.82, 1.3, rgb[0], rgb[1], rgb[2], 0.52);

  // Dark metallic plinth step
  drawShaded3dBox(canvas, cam, {
    cx: x,
    cy: y + baseH * 0.5,
    cz: z,
    hx: baseR * 0.72,
    hy: baseH * 0.5,
    hz: baseR * 0.72,
    yawRad,
    rgb: [24, 40, 68],
    alpha: 0.94,
    edgeAlpha: 0.42
  });

  // Glowing inner collar
  drawShaded3dBox(canvas, cam, {
    cx: x,
    cy: y + baseH + baseH * 0.18,
    cz: z,
    hx: baseR * 0.54,
    hy: baseH * 0.18,
    hz: baseR * 0.54,
    yawRad,
    rgb,
    alpha: 0.92,
    edgeAlpha: 0.55
  });

  const bodyBottom = y + baseH * 1.55;
  const bodyTop = y + height;
  const bodyH = Math.max(0.6, bodyTop - bodyBottom);
  const midY = bodyBottom + bodyH * (variant % 3 === 1 ? 0.45 : 0.56);
  const sides = variant % 3 === 0 ? 6 : variant % 3 === 1 ? 4 : 5;
  const bodyR = radius * (variant % 3 === 1 ? 0.68 : 0.62);
  const apex = [x, bodyTop, z];
  const nadir = [x, bodyBottom, z];

  const ring = [];
  for (let i = 0; i < sides; i += 1) {
    const th = yawRad + (i / sides) * Math.PI * 2 + 0.35;
    ring.push([x + Math.cos(th) * bodyR, midY, z + Math.sin(th) * bodyR]);
  }

  const tris = [];
  for (let i = 0; i < sides; i += 1) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % sides];
    const addTri = (a, b, c, isUpper) => {
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      const tcx = (a[0] + b[0] + c[0]) / 3;
      const tcy = (a[1] + b[1] + c[1]) / 3;
      const tcz = (a[2] + b[2] + c[2]) / 3;
      // Ensure outward normal points away from body center
      if ((tcx - x) * nx + (tcy - midY) * ny + (tcz - z) * nz < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const viewDot = (cam.camX - tcx) * nx + (cam.camY - tcy) * ny + (cam.camZ - tcz) * nz;
      if (viewDot <= 0) return;
      const lightDot = Math.max(0, nx * 0.42 + ny * 0.78 + nz * 0.46);
      const pa = cam.project(a[0], a[1], a[2]);
      const pb = cam.project(b[0], b[1], b[2]);
      const pc = cam.project(c[0], c[1], c[2]);
      tris.push({
        pts: [
          [pa[0], pa[1]],
          [pb[0], pb[1]],
          [pc[0], pc[1]]
        ],
        depth: (pa[2] + pb[2] + pc[2]) / 3,
        shade: (isUpper ? 0.72 : 0.46) + lightDot * 0.56,
        lift: isUpper ? Math.round(lightDot * 44) : 0
      });
    };
    addTri(p1, p2, apex, true);
    addTri(p2, p1, nadir, false);
  }
  tris.sort((a, b) => b.depth - a.depth);
  const edgeCol = scaleRgb(rgb, 1.2, 85);
  for (const t of tris) {
    const col = scaleRgb(rgb, t.shade, t.lift);
    canvas.fillPolygon(t.pts, col[0], col[1], col[2], 0.9);
    canvas.drawLine(t.pts[0][0], t.pts[0][1], t.pts[1][0], t.pts[1][1], 1.15, edgeCol[0], edgeCol[1], edgeCol[2], 0.58);
    canvas.drawLine(t.pts[1][0], t.pts[1][1], t.pts[2][0], t.pts[2][1], 1.15, edgeCol[0], edgeCol[1], edgeCol[2], 0.58);
  }
  const topPt = cam.project2d(x, bodyTop, z);
  canvas.fillCircle(topPt[0], topPt[1], 3.2, 255, 255, 255, 0.92);
  return topPt;
}

/**
 * Places non-overlapping compact floating artwork title pills fanned cleanly outward around
 * the 3D sculpture cluster so NO label obscures any sculpture body and ALL visible titles fit
 * strictly inside the unobstructed stage (`stageTopY .. stageBottomY`, clearing X's bottom bar).
 */
function drawNonOverlappingNameplates(
  canvas,
  entries,
  {
    minX = 44,
    maxX = 1156,
    minY = 128,
    maxY = 508,
    avoidBoxes = [],
    maxLabelWidth = 200,
    avoidPadX = 6,
    avoidPadY = 4,
    extraSpread = false
  } = {}
) {
  if (!entries.length) return;
  const fontSize = 13;
  const pillH = 26;
  const padX = 10;
  const placed = [];

  // Sort left-to-right across the wide 1.91:1 canvas to fan side labels naturally outward
  const ordered = [...entries].sort((a, b) => a.anchorX - b.anchorX);
  const midClusterX =
    ordered.reduce((sum, e) => sum + e.anchorX, 0) / Math.max(1, ordered.length);

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const entry = ordered[idx];
    const label = canvas.fitTextWithEllipsis(entry.title, fontSize, maxLabelWidth, 0.2);
    if (!label) continue;
    const tw = canvas.measureText(label, fontSize, 0.2);
    const pillW = Math.ceil(tw + padX * 2 + 12);
    const isLeft = entry.anchorX < midClusterX - 18;
    const isRight = entry.anchorX > midClusterX + 18;
    const sideDir = isLeft ? -1 : isRight ? 1 : idx % 2 === 0 ? -1 : 1;

    // Fan labels gracefully left/right/above so stems angle cleanly away from the sculpture cluster
    const candidates = [
      [sideDir * (pillW * 0.56 + 44), -26],
      [sideDir * (pillW * 0.62 + 64), 6],
      [sideDir * (pillW * 0.45 + 26), -58],
      [0, -48],
      [sideDir * (pillW * 0.68 + 86), -56],
      [sideDir * (pillW * 0.68 + 86), 38],
      [0, -82],
      [sideDir * (pillW * 0.52 + 40), -90],
      [-sideDir * (pillW * 0.56 + 48), -44],
      [0, 56],
      [sideDir * (pillW * 0.72 + 120), -14],
      [sideDir * (pillW * 0.72 + 120), -76],
      [sideDir * (pillW * 0.72 + 120), 48],
      [-sideDir * (pillW * 0.68 + 100), -72]
    ];
    if (extraSpread) {
      candidates.push(
        [sideDir * (pillW * 0.78 + 165), -42],
        [sideDir * (pillW * 0.78 + 165), 18],
        [sideDir * (pillW * 0.78 + 165), 76],
        [sideDir * (pillW * 0.82 + 215), -68],
        [sideDir * (pillW * 0.82 + 215), 2],
        [sideDir * (pillW * 0.82 + 215), 68],
        [sideDir * (pillW * 0.56 + 64), 96],
        [0, 108],
        [sideDir * (pillW * 0.62 + 115), 118],
        [-sideDir * (pillW * 0.76 + 150), -92],
        [-sideDir * (pillW * 0.76 + 150), 86]
      );
    }

    const hitsPlaced = (cx, cy) =>
      placed.some(
        (p) =>
          cx < p.x + p.w + 10 &&
          cx + pillW + 10 > p.x &&
          cy < p.y + p.h + 8 &&
          cy + pillH + 8 > p.y
      );
    const hitsSculpture = (cx, cy) =>
      avoidBoxes.some(
        (b) =>
          cx < b.x1 + avoidPadX &&
          cx + pillW + avoidPadX > b.x0 &&
          cy < b.y1 + avoidPadY &&
          cy + pillH + avoidPadY > b.y0
      );

    let chosen = null;
    // Pass 1: avoid BOTH other pills AND every sculpture body silhouette
    for (const [ox, oy] of candidates) {
      const cx = Math.max(minX, Math.min(maxX - pillW, entry.anchorX - pillW / 2 + ox));
      const cy = Math.max(minY, Math.min(maxY - pillH, entry.anchorY - pillH / 2 + oy));
      if (!hitsPlaced(cx, cy) && !hitsSculpture(cx, cy)) {
        chosen = { x: cx, y: cy, w: pillW, h: pillH };
        break;
      }
    }
    // Pass 2: if crowded, still strictly avoid other pills
    if (!chosen) {
      for (const [ox, oy] of candidates) {
        const cx = Math.max(minX, Math.min(maxX - pillW, entry.anchorX - pillW / 2 + ox));
        const cy = Math.max(minY, Math.min(maxY - pillH, entry.anchorY - pillH / 2 + oy));
        if (!hitsPlaced(cx, cy)) {
          chosen = { x: cx, y: cy, w: pillW, h: pillH };
          break;
        }
      }
    }
    if (!chosen) continue;
    placed.push(chosen);

    const [r, g, b] = entry.rgb;
    // Connect leader line from the nearest pill edge to the sculpture's apex node
    const pillMidY = chosen.y + chosen.h / 2;
    let stemStartX;
    let stemStartY;
    if (entry.anchorX < chosen.x) {
      stemStartX = chosen.x;
      stemStartY = pillMidY;
    } else if (entry.anchorX > chosen.x + chosen.w) {
      stemStartX = chosen.x + chosen.w;
      stemStartY = pillMidY;
    } else {
      stemStartX = Math.max(chosen.x + 12, Math.min(chosen.x + chosen.w - 12, entry.anchorX));
      stemStartY = chosen.y + chosen.h < entry.anchorY ? chosen.y + chosen.h : chosen.y;
    }
    canvas.drawLine(stemStartX, stemStartY, entry.anchorX, entry.anchorY, 1.4, r, g, b, 0.72);
    canvas.fillCircle(entry.anchorX, entry.anchorY, 3.2, 255, 255, 255, 0.96);

    canvas.fillRoundedRect(chosen.x, chosen.y + 2, chosen.w, chosen.h, 13, 2, 5, 14, 0.54);
    canvas.fillRoundedRect(chosen.x, chosen.y, chosen.w, chosen.h, 13, 7, 13, 28, 0.9);
    canvas.strokeRoundedRect(chosen.x, chosen.y, chosen.w, chosen.h, 13, 1.25, r, g, b, 0.66);
    canvas.fillCircle(chosen.x + padX + 3, pillMidY, 3.3, r, g, b, 0.98);
    const ty = chosen.y + Math.round((chosen.h - fontSize * 1.05) / 2);
    canvas.drawAtlasText(label, chosen.x + padX + 12, ty, fontSize, 241, 246, 255, {
      alpha: 0.98,
      letterSpacing: 0.2
    });
  }
}

/**
 * Renders a crisp 1200x630 PNG Open Graph & X.com preview image for a specific SPRAY.LAND parcel:
 * - In `'logo'` mode: renders the official SPRAY.LAND lockup centered on brand backdrop.
 * - In `'auto'` mode: selects the best 3/4 angled camera view across 24 azimuths to separate and
 *   showcase all visible objects (real 3D voxels, decoded PNG thumbnails, or sculpted holographic
 *   monuments with clean non-overlapping nameplates), framed cleanly between the organized top
 *   header (Title + metadata + REAL SPRAY.LAND logo) and X.com's 98px bottom safe-zone.
 */
export async function renderLandOgPng({
  parcel = null,
  sculptures = [],
  mode = '',
  unitSystem = 'imperial',
  previewImagesById = null
} = {}) {
  const resolvedMode = normalizeLandOgImageMode(
    mode || parcel?.ogImageMode || parcel?.settings?.ogImageMode
  );
  if (resolvedMode === 'logo') {
    return renderBrandLogoOgPng();
  }

  const assets = await getDecodedBrandAssets();
  const canvas = createCanvas(OG_WIDTH, OG_HEIGHT, assets);
  const landName = resolveLandDisplayName(parcel || {}, { fallback: 'Land' });
  const vol = parcel?.volume || {};
  const wM = Math.max(4, Number(vol.widthMeters || 18));
  const dM = Math.max(4, Number(vol.depthMeters || 18));
  const hM = Math.max(4, Number(vol.heightMeters || 14));
  const isFrozen = Boolean(parcel?.frozen || parcel?.isFrozen);
  const isPermanent = Boolean(
    parcel?.stewardStatus === 'permanent' || parcel?.landDeed || parcel?.hadHumanInteraction
  );
  const visibleSculptures = (sculptures || []).filter((s) => s && !s.hidden);

  const wireRgb = isFrozen
    ? [125, 211, 252]
    : isPermanent
      ? [0, 245, 212]
      : [255, 56, 138];
  const accentRgb = isFrozen ? [125, 211, 252] : [0, 245, 212];

  // 1. Deep atmospheric midnight backdrop
  paintMidnightBackdrop(canvas, {
    spotlightX: 600,
    spotlightY: 355,
    primaryGlow: accentRgb,
    secondaryGlow: isFrozen ? [56, 189, 248] : [255, 48, 136],
    showGrid: true
  });

  // 2. Build normalized 3D descriptors for up to 16 visible artworks
  const palette = [
    [0, 245, 212],
    [255, 68, 140],
    [56, 189, 248],
    [255, 209, 102],
    [168, 85, 247],
    [52, 211, 153]
  ];
  const halfW = wM / 2;
  const halfD = dM / 2;
  const maxSpan = Math.max(wM, dM, 8);
  const defaultObjW = Math.max(1.4, Math.min(maxSpan * 0.14, 6.4));
  const defaultObjH = Math.max(2.4, Math.min(hM * 0.42, maxSpan * 0.2));
  const count = Math.min(visibleSculptures.length, 16);

  const decodedThumbs = new Map();
  if (count > 0) {
    const thumbJobs = [];
    for (let i = 0; i < Math.min(count, 6); i += 1) {
      const sc = visibleSculptures[i];
      const hasVoxels = Array.isArray(sc?.voxels) && sc.voxels.length > 0;
      if (hasVoxels) continue;
      const providedBytes = previewImagesById && sc?.id ? previewImagesById[sc.id] : null;
      const inline =
        !providedBytes && (sc?.previewDataUrl || sc?.ogPreviewUrl)
          ? decodeOgImageDataUrl(sc.previewDataUrl || sc.ogPreviewUrl)
          : null;
      const imgBytes =
        providedBytes instanceof Uint8Array
          ? providedBytes
          : inline?.mime === 'image/png' || inline?.mime === 'image/jpeg' || inline?.mime === 'image/jpg'
            ? inline.bytes
            : null;
      if (imgBytes) {
        thumbJobs.push(
          decodeRasterImageToRgba(imgBytes, { maxDim: 640 }).then((img) => {
            if (img) decodedThumbs.set(sc.id || String(i), img);
          })
        );
      }
    }
    if (thumbJobs.length > 0) {
      await Promise.all(thumbJobs);
    }
  }

  const items = [];
  for (let i = 0; i < count; i += 1) {
    const sc = visibleSculptures[i];
    const ao = sc?.anchorOffset || {};
    const hasOffset =
      Number.isFinite(Number(ao.dx)) &&
      Number.isFinite(Number(ao.dz)) &&
      (Math.abs(Number(ao.dx || 0)) > 0.04 || Math.abs(Number(ao.dz || 0)) > 0.04);

    let x;
    let z;
    if (hasOffset) {
      x = Math.max(-halfW * 0.84, Math.min(halfW * 0.84, Number(ao.dx || 0)));
      z = Math.max(-halfD * 0.84, Math.min(halfD * 0.84, Number(ao.dz || 0)));
    } else if (count === 1) {
      x = 0;
      z = 0;
    } else {
      const cols = Math.ceil(Math.sqrt(count));
      const rows = Math.ceil(count / cols);
      const col = i % cols;
      const row = Math.floor(i / cols);
      x = ((col + 0.5) / cols - 0.5) * wM * 0.64;
      z = ((row + 0.5) / rows - 0.5) * dM * 0.64;
    }
    const y = Math.max(0, Math.min(hM * 0.45, Number(ao.dy || 0)));
    const scale = Math.max(0.3, Math.min(6, Number(ao.scale ?? sc?.customModel?.scale ?? 1)));
    const yawDeg = Number(ao.yaw || 0) || 0;
    const ext = inferSculptureExtents(sc, scale, defaultObjW, defaultObjH);

    // Ensure every piece has visible visual presence even on giant 75m x 75m parcels
    const minVisW = Math.max(1.1, maxSpan * (count <= 3 ? 0.095 : count <= 6 ? 0.078 : 0.055));
    const minVisH = Math.max(1.8, Math.min(hM * 0.55, maxSpan * (count <= 3 ? 0.16 : count <= 6 ? 0.135 : 0.095)));
    const visSx = Math.max(minVisW, Math.min(maxSpan * 0.34, ext.sx));
    const visSz = Math.max(minVisW, Math.min(maxSpan * 0.34, ext.sz));
    const visSy = Math.max(minVisH, Math.min(hM * 0.78, ext.sy));

    const vox = Array.isArray(sc?.voxels) ? sc.voxels : [];
    const rgb = vox[0]?.color
      ? parseHexRgb(vox[0].color, palette[i % palette.length])
      : palette[i % palette.length];

    items.push({
      sc,
      index: i,
      key: sc?.id || String(i),
      title: String(sc?.title || '').trim(),
      x,
      y,
      z,
      yawDeg,
      yawRad: (yawDeg * Math.PI) / 180,
      radiusX: visSx * 0.5,
      radiusZ: visSz * 0.5,
      radiusY: visSy * 0.5,
      height: visSy,
      rgb,
      voxels: vox,
      voxelBounds: ext.voxelBounds,
      thumb: decodedThumbs.get(sc?.id || String(i)) || null
    });
  }

  // 3. Score 20 angled 3/4 azimuths to pick the BEST shot separating every object in the land
  const angle = selectBestLandCameraAngle({ widthM: wM, depthM: dM, heightM: hM, items });

  // Fit perspective camera generously to the land prism + artworks inside the unobstructed stage
  const displayH = Math.max(Math.min(hM, maxSpan * 0.44), maxSpan * 0.21);
  const pointsToFit = [
    [-halfW, 0, -halfD],
    [halfW, 0, -halfD],
    [halfW, 0, halfD],
    [-halfW, 0, halfD],
    [-halfW, displayH, -halfD],
    [halfW, displayH, -halfD],
    [halfW, displayH, halfD],
    [-halfW, displayH, halfD]
  ];
  for (const it of items) {
    pointsToFit.push([it.x, it.y + it.height * 1.15, it.z]);
  }

  // Boost monument prominence gently on expansive lands so objects fill the stage vividly
  const hasNameplates = items.some((it) => !it.voxels.length && !it.thumb && it.title);
  if (hasNameplates && items.length > 0) {
    const clusterScaleBoost = count <= 6 ? 1.32 : 1.12;
    for (const it of items) {
      if (!it.voxels.length && !it.thumb) {
        it.radiusX = Math.min(maxSpan * 0.14, it.radiusX * clusterScaleBoost);
        it.radiusZ = Math.min(maxSpan * 0.14, it.radiusZ * clusterScaleBoost);
        it.height = Math.min(displayH * 0.86, it.height * clusterScaleBoost);
      }
    }
  }

  const cam = buildFittedPerspectiveCamera({
    pointsToFit,
    targetX: 0,
    targetY: displayH * 0.34,
    targetZ: 0,
    azimuthDeg: angle.azimuthDeg,
    elevationDeg: angle.elevationDeg,
    stageLeft: OG_SAFE_ZONES.stageLeftX + 16,
    stageRight: OG_SAFE_ZONES.stageRightX - 16,
    stageTop: hasNameplates ? OG_SAFE_ZONES.stageTopY + 14 : OG_SAFE_ZONES.stageTopY + 6,
    stageBottom: OG_SAFE_ZONES.stageBottomY - 4,
    fovDeg: 31,
    padding: 0.03
  });

  // 4. Subtle extended ambient horizon grid outside the parcel footprint
  const extSpan = Math.max(halfW, halfD) * 1.65;
  const extSteps = 6;
  for (let i = -extSteps; i <= extSteps; i += 1) {
    const t = (i / extSteps) * extSpan;
    const fade = 1 - Math.abs(i) / (extSteps + 2);
    const a1 = cam.project2d(-extSpan, 0, t);
    const a2 = cam.project2d(extSpan, 0, t);
    canvas.drawLine(a1[0], a1[1], a2[0], a2[1], 1, accentRgb[0], accentRgb[1], accentRgb[2], 0.065 * fade);
    const b1 = cam.project2d(t, 0, -extSpan);
    const b2 = cam.project2d(t, 0, extSpan);
    canvas.drawLine(b1[0], b1[1], b2[0], b2[1], 1, accentRgb[0], accentRgb[1], accentRgb[2], 0.065 * fade);
  }

  // Soft studio glow directly beneath the land center
  const floorMid = cam.project2d(0, 0, 0);
  canvas.fillSoftEllipse(floorMid[0], floorMid[1], 390, 120, accentRgb[0], accentRgb[1], accentRgb[2], 0.14, 1.8);

  // 5. Parcel floor & depth-ordered back walls / edges
  const baseCorners = [
    [-halfW, 0, -halfD],
    [halfW, 0, -halfD],
    [halfW, 0, halfD],
    [-halfW, 0, halfD]
  ];
  const topCorners = baseCorners.map(([bx, , bz]) => [bx, displayH, bz]);
  const bProj = baseCorners.map((p) => cam.project(p[0], p[1], p[2]));
  const tProj = topCorners.map((p) => cam.project(p[0], p[1], p[2]));
  const b2 = bProj.map((p) => [p[0], p[1]]);
  const t2 = tProj.map((p) => [p[0], p[1]]);

  // Translucent tinted floor pad
  canvas.fillPolygon(b2, 10, 28, 48, 0.72);
  canvas.fillPolygon(b2, accentRgb[0], accentRgb[1], accentRgb[2], 0.17);

  // Crisp internal parcel floor grid
  const innerDivs = Math.max(4, Math.min(8, Math.round(maxSpan / 8)));
  for (let i = 1; i < innerDivs; i += 1) {
    const u = -halfW + (wM * i) / innerDivs;
    const pA = cam.project2d(u, 0.01, -halfD);
    const pB = cam.project2d(u, 0.01, halfD);
    canvas.drawLine(pA[0], pA[1], pB[0], pB[1], 1, accentRgb[0], accentRgb[1], accentRgb[2], 0.22);
    const v = -halfD + (dM * i) / innerDivs;
    const pC = cam.project2d(-halfW, 0.01, v);
    const pD = cam.project2d(halfW, 0.01, v);
    canvas.drawLine(pC[0], pC[1], pD[0], pD[1], 1, accentRgb[0], accentRgb[1], accentRgb[2], 0.22);
  }

  // Classify each side wall & corner as back vs front relative to the chosen camera azimuth
  const sideWalls = [
    { a: 0, b: 1, n: [0, 0, -1] },
    { a: 1, b: 2, n: [1, 0, 0] },
    { a: 2, b: 3, n: [0, 0, 1] },
    { a: 3, b: 0, n: [-1, 0, 0] }
  ];
  const backWalls = [];
  const frontWalls = [];
  for (const w of sideWalls) {
    const mx = (baseCorners[w.a][0] + baseCorners[w.b][0]) * 0.5;
    const mz = (baseCorners[w.a][2] + baseCorners[w.b][2]) * 0.5;
    const dot = (cam.camX - mx) * w.n[0] + (cam.camZ - mz) * w.n[2];
    if (dot < 0) backWalls.push(w);
    else frontWalls.push(w);
  }

  for (const w of backWalls) {
    canvas.fillPolygon([b2[w.a], b2[w.b], t2[w.b], t2[w.a]], wireRgb[0], wireRgb[1], wireRgb[2], 0.055);
    canvas.drawLine(b2[w.a][0], b2[w.a][1], b2[w.b][0], b2[w.b][1], 1.8, wireRgb[0], wireRgb[1], wireRgb[2], 0.42);
    canvas.drawLine(t2[w.a][0], t2[w.a][1], t2[w.b][0], t2[w.b][1], 1.4, wireRgb[0], wireRgb[1], wireRgb[2], 0.32);
  }
  // Classify each vertical corner pillar as front only if it touches at least one front wall
  const frontCornerSet = new Set();
  for (const w of frontWalls) {
    frontCornerSet.add(w.a);
    frontCornerSet.add(w.b);
  }
  for (let i = 0; i < 4; i += 1) {
    if (frontCornerSet.has(i)) continue;
    canvas.drawLine(
      b2[i][0],
      b2[i][1],
      t2[i][0],
      t2[i][1],
      1.5,
      wireRgb[0],
      wireRgb[1],
      wireRgb[2],
      0.34
    );
  }

  // 6. Render sculptures strictly back-to-front by camera depth
  const nameplateQueue = [];
  const sculptureAvoidBoxes = [];
  if (items.length > 0) {
    const voxelScCount = items.filter((it) => it.voxels.length > 0).length;
    const maxVoxPerSc = Math.max(100, Math.min(340, Math.floor(680 / Math.max(1, voxelScCount))));

    const sortedItems = items
      .map((it) => ({ it, depth: cam.project(it.x, it.y + it.height * 0.35, it.z)[2] }))
      .sort((a, b) => b.depth - a.depth);

    for (const { it } of sortedItems) {
      if (it.voxels.length > 0 && it.voxelBounds) {
        const vb = it.voxelBounds;
        const spanX = Math.max(0.2, vb.maxX - vb.minX);
        const spanY = Math.max(0.2, vb.maxY - vb.minY);
        const spanZ = Math.max(0.2, vb.maxZ - vb.minZ);
        const rawMax = Math.max(spanX, spanY, spanZ, 0.25);
        const targetSpan = Math.max(it.radiusX * 2, it.radiusZ * 2, it.height);
        const fitScale = targetSpan / rawMax;
        const midX = (vb.minX + vb.maxX) * 0.5;
        const midZ = (vb.minZ + vb.maxZ) * 0.5;
        const cosY = Math.cos(it.yawRad);
        const sinY = Math.sin(it.yawRad);

        // Ground shadow ellipse beneath the voxel sculpture
        const [gx, gy, , gScale] = cam.project(it.x, 0.02, it.z);
        const srX = Math.max(12, Math.max(it.radiusX, it.radiusZ) * gScale * 1.05);
        canvas.fillSoftEllipse(gx, gy + 2, srX, Math.max(5, srX * 0.34), 2, 5, 14, 0.58, 1.7);

        const step = it.voxels.length > maxVoxPerSc ? Math.ceil(it.voxels.length / maxVoxPerSc) : 1;
        const sampled = [];
        for (let vi = 0; vi < it.voxels.length; vi += step) {
          const v = it.voxels[vi];
          const vx = Number(v?.x);
          const vy = Number(v?.y);
          const vz = Number(v?.z);
          if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) continue;
          const lx = (vx - midX) * fitScale;
          const ly = (vy - vb.minY) * fitScale;
          const lz = (vz - midZ) * fitScale;
          const wx = it.x + lx * cosY - lz * sinY;
          const wy = it.y + ly;
          const wz = it.z + lx * sinY + lz * cosY;
          const depth = cam.project(wx, wy, wz)[2];
          sampled.push({ wx, wy, wz, depth, rgb: parseHexRgb(v.color, it.rgb) });
        }
        sampled.sort((a, b) => b.depth - a.depth);
        const cubeHalf = Math.max(
          targetSpan * 0.028,
          Math.min(targetSpan * 0.11, (targetSpan / Math.max(4, Math.cbrt(sampled.length) * 1.85)) * 0.52)
        );
        for (const sv of sampled) {
          drawShaded3dBox(canvas, cam, {
            cx: sv.wx,
            cy: sv.wy + cubeHalf,
            cz: sv.wz,
            hx: cubeHalf,
            hy: cubeHalf,
            hz: cubeHalf,
            yawRad: it.yawRad,
            rgb: sv.rgb,
            alpha: 0.96
          });
        }
      } else if (it.thumb) {
        // Real decoded PNG 3D thumbnail floating cleanly over its anchored glowing pedestal!
        const [gx, gy, , gScale] = cam.project(it.x, 0.02, it.z);
        const srX = Math.max(14, it.radiusX * gScale * 1.2);
        canvas.fillSoftEllipse(gx, gy + 2, srX, Math.max(6, srX * 0.34), 2, 5, 14, 0.62, 1.6);
        canvas.strokeEllipse(gx, gy, srX * 0.78, Math.max(4, srX * 0.27), 1.4, it.rgb[0], it.rgb[1], it.rgb[2], 0.78);
        const cardH = Math.max(76, Math.min(138, count <= 2 ? 132 : count <= 4 ? 110 : 88));
        const cardW = Math.round(cardH * Math.max(0.85, Math.min(1.5, it.thumb.width / it.thumb.height)));
        const topPt = cam.project2d(it.x, it.y + it.height * 0.5, it.z);
        const cx = Math.max(48, Math.min(OG_WIDTH - 48 - cardW, topPt[0] - cardW / 2));
        const cy = Math.max(OG_SAFE_ZONES.stageTopY + 8, Math.min(gy - cardH - 16, topPt[1] - cardH * 0.65));
        canvas.drawLine(gx, gy, cx + cardW / 2, cy + cardH, 1.8, it.rgb[0], it.rgb[1], it.rgb[2], 0.72);
        canvas.fillCircle(gx, gy, 3.5, 255, 255, 255, 0.95);
        canvas.fillRoundedRect(cx - 2, cy + 2, cardW + 4, cardH + 4, 14, 2, 5, 14, 0.55);
        canvas.fillRoundedRect(cx, cy, cardW, cardH, 12, 8, 15, 32, 0.94);
        canvas.drawRgbaSprite(it.thumb, cx + 2, cy + 2, cardW - 4, cardH - 4, { alpha: 1, clipRadius: 10 });
        canvas.strokeRoundedRect(cx, cy, cardW, cardH, 12, 1.8, it.rgb[0], it.rgb[1], it.rgb[2], 0.85);
        sculptureAvoidBoxes.push({ x0: cx, y0: cy, x1: cx + cardW, y1: cy + cardH });
        if (it.title && nameplateQueue.length < 5) {
          nameplateQueue.push({ title: it.title, anchorX: cx + cardW / 2, anchorY: cy, rgb: it.rgb });
        }
      } else {
        // Sculpted multi-faceted holographic monument + nameplate for freshly placed GLBs awaiting WebGL capture
        const [gx, gy, , gScale] = cam.project(it.x, 0.02, it.z);
        const monR = Math.max(it.radiusX, it.radiusZ);
        const topPt = drawFaceted3dMonument(canvas, cam, {
          x: it.x,
          y: it.y,
          z: it.z,
          radius: monR,
          height: it.height,
          yawRad: it.yawRad,
          rgb: it.rgb,
          variant: it.index
        });
        const halfPx = Math.max(18, monR * gScale * 0.95);
        sculptureAvoidBoxes.push({
          x0: Math.min(gx, topPt[0]) - halfPx,
          y0: topPt[1] - 4,
          x1: Math.max(gx, topPt[0]) + halfPx,
          y1: gy + 10
        });
        if (it.title && nameplateQueue.length < 5) {
          nameplateQueue.push({ title: it.title, anchorX: topPt[0], anchorY: topPt[1], rgb: it.rgb });
        }
      }
    }
  } else {
    // Empty open land: sleek luminous beacon crystal inviting creators & AI agents to build
    drawFaceted3dMonument(canvas, cam, {
      x: 0,
      y: 0,
      z: 0,
      radius: Math.max(1.2, maxSpan * 0.1),
      height: Math.max(2.6, displayH * 0.56),
      yawRad: 0.4,
      rgb: accentRgb,
      variant: 0
    });
  }

  // 7. Crisp glowing front wireframe edges & corner nodes
  const drawGlowEdge = (pA, pB, coreW = 2.2, alpha = 0.9) => {
    canvas.drawLine(pA[0], pA[1], pB[0], pB[1], coreW + 3.5, wireRgb[0], wireRgb[1], wireRgb[2], alpha * 0.16);
    canvas.drawLine(pA[0], pA[1], pB[0], pB[1], coreW, wireRgb[0], wireRgb[1], wireRgb[2], alpha);
  };
  for (const w of frontWalls) {
    drawGlowEdge(b2[w.a], b2[w.b], 2.5, 0.92);
    drawGlowEdge(t2[w.a], t2[w.b], 2.0, 0.72);
  }
  for (let i = 0; i < 4; i += 1) {
    if (!frontCornerSet.has(i)) continue;
    drawGlowEdge(b2[i], t2[i], 2.1, 0.78);
  }
  for (let i = 0; i < 4; i += 1) {
    const isBack = !frontCornerSet.has(i);
    const nodeA = isBack ? 0.45 : 0.95;
    canvas.fillCircle(t2[i][0], t2[i][1], isBack ? 3.2 : 4.5, wireRgb[0], wireRgb[1], wireRgb[2], nodeA * 0.45);
    canvas.fillCircle(t2[i][0], t2[i][1], isBack ? 2.0 : 2.8, 255, 255, 255, nodeA);
    if (!isBack) {
      canvas.fillCircle(b2[i][0], b2[i][1], 4.2, accentRgb[0], accentRgb[1], accentRgb[2], 0.45);
      canvas.fillCircle(b2[i][0], b2[i][1], 2.5, 255, 255, 255, 0.92);
    }
  }

  // 8. Clean non-overlapping floating object title pills fanned cleanly around sculpture bodies
  if (nameplateQueue.length > 0) {
    drawNonOverlappingNameplates(canvas, nameplateQueue, {
      minX: OG_SAFE_ZONES.stageLeftX,
      maxX: OG_SAFE_ZONES.stageRightX,
      minY: OG_SAFE_ZONES.stageTopY + 2,
      maxY: OG_SAFE_ZONES.stageBottomY - 8,
      avoidBoxes: sculptureAvoidBoxes
    });
  }

  // 9. Cleanly organized top header (Title + Creator/Artwork/Size chips on left, REAL SPRAY.LAND logo on right)
  const creatorLabel = resolveOgCreatorLabel(parcel);
  const artText =
    visibleSculptures.length > 0
      ? `${visibleSculptures.length} 3D Artwork${visibleSculptures.length === 1 ? '' : 's'}`
      : 'Open for 3D Art';
  const dimText = formatOgLandDimensions({ widthMeters: wM, depthMeters: dM, heightMeters: hM }, { unitSystem });
  const deedToken = parcel?.landDeed?.tokenId ?? parcel?.landDeed?.token_id ?? null;

  const chips = [];
  if (creatorLabel) {
    chips.push({
      text: creatorLabel,
      bgRgb: [32, 24, 12],
      borderRgb: [255, 209, 102],
      borderAlpha: 0.48,
      fgRgb: [255, 226, 148]
    });
  }
  chips.push({
    text: artText,
    dotRgb: accentRgb,
    bgRgb: [8, 26, 36],
    borderRgb: accentRgb,
    borderAlpha: 0.46,
    fgRgb: [164, 250, 238]
  });
  if (dimText) {
    chips.push({
      text: dimText,
      bgRgb: [12, 20, 38],
      borderRgb: [148, 163, 184],
      borderAlpha: 0.34,
      fgRgb: [214, 224, 240]
    });
  }
  if (deedToken !== null && deedToken !== undefined && String(deedToken).trim() !== '') {
    chips.push({
      text: `Deed #${String(deedToken).trim()}`,
      bgRgb: [10, 32, 26],
      borderRgb: [52, 211, 153],
      borderAlpha: 0.46,
      fgRgb: [167, 243, 208]
    });
  } else if (isFrozen) {
    chips.push({
      text: 'Frozen',
      bgRgb: [12, 28, 46],
      borderRgb: [125, 211, 252],
      borderAlpha: 0.5,
      fgRgb: [186, 230, 253]
    });
  }

  drawOrganizedOgHeader(canvas, {
    title: landName,
    chips,
    accentRgb: wireRgb
  });

  return encodeCanvasPng(canvas);
}

/**
 * Renders a crisp 1200x630 PNG Open Graph & X.com preview image for an individual 3D sculpture:
 * - Cleanly organized top header (Artwork Title + `on Land · @creator · format` on left,
 *   REAL SPRAY.LAND lockup on right).
 * - Unobstructed best-angled 3/4 hero stage (real PNG thumbnail, real depth-sorted 3D voxels,
 *   or sleek holographic pedestal monument).
 * - Full 98px X.com bottom safe-zone clear of text and overlapping UI.
 */
export async function renderSculptureOgPng({
  sculpture = null,
  parcel = null,
  previewImageBytes = null
} = {}) {
  const assets = await getDecodedBrandAssets();
  const canvas = createCanvas(OG_WIDTH, OG_HEIGHT, assets);
  const title = String(sculpture?.title || '3D Artwork').trim() || '3D Artwork';
  const landName = resolveLandDisplayName(
    {
      customName: parcel?.customName || sculpture?.parcelName || '',
      displayName: parcel?.displayName || sculpture?.landDisplayName || '',
      firstSculptureTitle: parcel?.firstSculptureTitle || title || '',
      placeName: parcel?.placeName || sculpture?.placeName || ''
    },
    { fallback: '' }
  );
  const voxels = Array.isArray(sculpture?.voxels) ? sculpture.voxels : [];
  const accentRgb = [0, 245, 212];

  paintMidnightBackdrop(canvas, {
    spotlightX: 600,
    spotlightY: 332,
    primaryGlow: accentRgb,
    secondaryGlow: [168, 85, 247],
    showGrid: true
  });

  // Check if we have a real decodable PNG preview thumbnail for this sculpture
  let thumbImg = null;
  if (previewImageBytes instanceof Uint8Array) {
    thumbImg = await decodePngToRgba(previewImageBytes, { maxDim: 1024 });
  } else if (sculpture?.previewDataUrl) {
    const dec = decodeOgImageDataUrl(sculpture.previewDataUrl);
    if (dec?.mime === 'image/png') {
      thumbImg = await decodePngToRgba(dec.bytes, { maxDim: 1024 });
    }
  }

  if (thumbImg) {
    canvas.fillSoftEllipse(600, 488, 280, 46, 0, 245, 212, 0.16, 1.8);
    canvas.strokeEllipse(600, 488, 220, 30, 1.4, 0, 245, 212, 0.32);
    const availW = 760;
    const availH = 368;
    const scale = Math.min(availW / thumbImg.width, availH / thumbImg.height);
    const dw = Math.round(thumbImg.width * scale);
    const dh = Math.round(thumbImg.height * scale);
    const dx = Math.round((OG_WIDTH - dw) / 2);
    const dy = Math.round(136 + (availH - dh) / 2);
    canvas.fillRoundedRect(dx - 4, dy + 4, dw + 8, dh + 8, 20, 2, 5, 14, 0.56);
    canvas.fillRoundedRect(dx - 2, dy - 2, dw + 4, dh + 4, 18, 9, 16, 34, 0.92);
    canvas.drawRgbaSprite(thumbImg, dx, dy, dw, dh, { alpha: 1, clipRadius: 16 });
    canvas.strokeRoundedRect(dx - 2, dy - 2, dw + 4, dh + 4, 18, 1.8, 0, 245, 212, 0.45);
  } else if (voxels.length > 0) {
    const maxSample = 520;
    const step = voxels.length > maxSample ? Math.ceil(voxels.length / maxSample) : 1;
    const pts = [];
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < voxels.length; i += step) {
      const v = voxels[i];
      const vx = Number(v?.x);
      const vy = Number(v?.y);
      const vz = Number(v?.z);
      if (!Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isFinite(vz)) continue;
      pts.push({ x: vx, y: vy, z: vz, rgb: parseHexRgb(v.color, accentRgb) });
      if (vx < minX) minX = vx;
      if (vx > maxX) maxX = vx;
      if (vy < minY) minY = vy;
      if (vy > maxY) maxY = vy;
      if (vz < minZ) minZ = vz;
      if (vz > maxZ) maxZ = vz;
    }
    if (pts.length > 0) {
      // Scale small voxel units (e.g. 0.4m sculptures) up to a ~10-unit studio scale so camera near-plane never dwarfs them
      const rawSx = Math.max(0.05, maxX - minX);
      const rawSy = Math.max(0.05, maxY - minY);
      const rawSz = Math.max(0.05, maxZ - minZ);
      const normScale = 10 / Math.max(rawSx, rawSy, rawSz);
      const sx = rawSx * normScale;
      const sy = rawSy * normScale;
      const sz = rawSz * normScale;
      const midX = (minX + maxX) * 0.5;
      const midZ = (minZ + maxZ) * 0.5;
      const best = selectBestSculptureCameraAngle({ sizeX: sx, sizeY: sy, sizeZ: sz });
      const pad = 0.85;
      const cam = buildFittedPerspectiveCamera({
        pointsToFit: [
          [-sx / 2 - pad, 0, -sz / 2 - pad],
          [sx / 2 + pad, 0, -sz / 2 - pad],
          [sx / 2 + pad, 0, sz / 2 + pad],
          [-sx / 2 - pad, 0, sz / 2 + pad],
          [-sx / 2 - pad, sy + pad, -sz / 2 - pad],
          [sx / 2 + pad, sy + pad, -sz / 2 - pad],
          [sx / 2 + pad, sy + pad, sz / 2 + pad],
          [-sx / 2 - pad, sy + pad, sz / 2 + pad]
        ],
        targetX: 0,
        targetY: sy * 0.48,
        targetZ: 0,
        azimuthDeg: best.azimuthDeg,
        elevationDeg: best.elevationDeg,
        stageLeft: 180,
        stageRight: 1020,
        stageTop: 138,
        stageBottom: 492,
        fovDeg: 30,
        padding: 0.05
      });

      // Ground turntable ring directly under the sculpture's projected base
      const [baseX, baseY, , baseScale] = cam.project(0, 0, 0);
      const ringRx = Math.max(120, Math.min(280, Math.max(sx, sz) * baseScale * 0.82));
      const ringRy = Math.max(22, Math.round(ringRx * 0.2));
      canvas.fillSoftEllipse(baseX, baseY + 6, ringRx * 1.25, ringRy * 1.35, 0, 245, 212, 0.16, 1.8);
      canvas.fillSoftEllipse(baseX, baseY + 2, ringRx * 0.72, ringRy * 0.78, 2, 5, 14, 0.65, 1.6);
      canvas.strokeEllipse(baseX, baseY + 4, ringRx, ringRy, 1.5, 0, 245, 212, 0.36);
      canvas.strokeEllipse(baseX, baseY + 4, ringRx * 0.68, ringRy * 0.68, 1.0, 255, 62, 127, 0.28);

      const cubeHalf = Math.max(
        0.22,
        Math.min(1.15, (10 / Math.max(3.5, Math.cbrt(pts.length) * 1.7)) * 0.52)
      );
      const sorted = pts
        .map((p) => {
          const wx = (p.x - midX) * normScale;
          const wy = (p.y - minY) * normScale;
          const wz = (p.z - midZ) * normScale;
          return { wx, wy, wz, rgb: p.rgb, depth: cam.project(wx, wy, wz)[2] };
        })
        .sort((a, b) => b.depth - a.depth);
      for (const p of sorted) {
        drawShaded3dBox(canvas, cam, {
          cx: p.wx,
          cy: p.wy + cubeHalf,
          cz: p.wz,
          hx: cubeHalf,
          hy: cubeHalf,
          hz: cubeHalf,
          rgb: p.rgb,
          alpha: 0.97
        });
      }
    }
  } else {
    // Sleek multi-faceted 3D showcase monument for custom GLB/OBJ/STL assets awaiting browser snapshot
    const cam = buildFittedPerspectiveCamera({
      pointsToFit: [
        [-5.2, 0, -4.5],
        [5.2, 0, 4.5],
        [-5.2, 7.2, 4.5],
        [5.2, 7.2, -4.5]
      ],
      targetX: 0,
      targetY: 3.1,
      targetZ: 0,
      azimuthDeg: 34,
      elevationDeg: 19,
      stageLeft: 220,
      stageRight: 980,
      stageTop: 138,
      stageBottom: 492,
      fovDeg: 31,
      padding: 0.04
    });
    const [baseX, baseY, , baseScale] = cam.project(0, 0, 0);
    const ringRx = Math.max(150, Math.min(310, 5.2 * baseScale * 0.96));
    const ringRy = Math.max(28, Math.round(ringRx * 0.23));
    canvas.fillSoftEllipse(baseX, baseY + 6, ringRx * 1.25, ringRy * 1.35, 0, 245, 212, 0.16, 1.8);
    canvas.strokeEllipse(baseX, baseY + 4, ringRx, ringRy, 1.5, 0, 245, 212, 0.36);
    canvas.strokeEllipse(baseX, baseY + 4, ringRx * 0.68, ringRy * 0.68, 1.0, 255, 62, 127, 0.28);

    const monuments = [
      { x: -4.2, y: 0, z: -2.0, radius: 1.2, height: 3.1, yawRad: 0.9, rgb: [255, 62, 127], variant: 1 },
      { x: 4.1, y: 0, z: -1.8, radius: 1.1, height: 2.6, yawRad: -0.5, rgb: [255, 209, 102], variant: 2 },
      { x: 0, y: 0, z: 0, radius: 3.0, height: 6.6, yawRad: 0.25, rgb: [0, 245, 212], variant: 0 }
    ]
      .map((m) => ({ m, depth: cam.project(m.x, m.height * 0.3, m.z)[2] }))
      .sort((a, b) => b.depth - a.depth);
    for (const { m } of monuments) {
      drawFaceted3dMonument(canvas, cam, m);
    }
  }

  const creatorLabel = resolveOgCreatorLabel(sculpture);
  const fmt = String(sculpture?.customModel?.format || '').trim().toUpperCase();
  const voxCount = Number(sculpture?.voxelCount || voxels.length || 0);
  const kindLabel =
    sculpture?.modelType === 'custom-3d' || fmt
      ? `${fmt || 'GLB'} 3D Model`
      : voxCount > 0
        ? `${voxCount.toLocaleString('en-US')} Voxels`
        : '3D AR Artwork';

  const chips = [];
  if (landName && landName.toUpperCase() !== 'SPRAY.LAND') {
    chips.push({
      text: `on ${landName}`,
      dotRgb: [255, 62, 127],
      bgRgb: [28, 12, 30],
      borderRgb: [255, 62, 127],
      borderAlpha: 0.48,
      fgRgb: [255, 204, 224]
    });
  }
  if (creatorLabel) {
    chips.push({
      text: creatorLabel,
      bgRgb: [32, 24, 12],
      borderRgb: [255, 209, 102],
      borderAlpha: 0.48,
      fgRgb: [255, 226, 148]
    });
  }
  chips.push({
    text: kindLabel,
    dotRgb: accentRgb,
    bgRgb: [8, 26, 36],
    borderRgb: accentRgb,
    borderAlpha: 0.44,
    fgRgb: [164, 250, 238]
  });

  drawOrganizedOgHeader(canvas, {
    title,
    chips,
    accentRgb
  });

  return encodeCanvasPng(canvas);
}

function truncateCleanText(raw = '', maxLen = 200) {
  const clean = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, Math.max(1, maxLen - 1));
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxLen * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,.;:!?-]+$/, '')}…`;
}

export function detectOgImageMime(urlOrHint = '') {
  const raw = String(urlOrHint || '').trim().toLowerCase();
  if (!raw) return 'image/png';
  if (raw.startsWith('data:image/jpeg') || raw.startsWith('data:image/jpg') || /\.jpe?g(?:$|[?#])/i.test(raw)) {
    return 'image/jpeg';
  }
  if (raw.startsWith('data:image/webp') || /\.webp(?:$|[?#])/i.test(raw)) {
    return 'image/webp';
  }
  return 'image/png';
}

function normalizeIsoTimestamp(raw) {
  if (!raw) return '';
  const ms = Date.parse(String(raw));
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toISOString();
}

/**
 * Pure RFC 7233 single-range byte parser supporting `bytes=start-end`, `bytes=start-`, and `bytes=-suffix`.
 * Used by both Cloudflare Worker and Express OG/share endpoints so Signal, iMessage, and strict
 * HTTP range clients always receive valid `206 Partial Content`, `Content-Range`, and `Content-Length`.
 */
export function parseByteRangeHeader(rangeHeader, totalLength) {
  const total = Number(totalLength);
  if (!Number.isFinite(total) || total <= 0) return null;
  const raw = String(rangeHeader || '').trim();
  if (!raw) return null;
  const match = raw.match(/^bytes\s*=\s*(\d*)\s*-\s*(\d*)$/i);
  if (!match) return { unsatisfiable: true, total };
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) return { unsatisfiable: true, total };

  let start;
  let end;
  if (!startStr) {
    const suffix = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return { unsatisfiable: true, total };
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    end = endStr ? Number.parseInt(endStr, 10) : total - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
      return { unsatisfiable: true, total };
    }
    end = Math.min(total - 1, end);
  }

  return {
    unsatisfiable: false,
    start,
    end,
    total,
    length: end - start + 1,
    contentRange: `bytes ${start}-${end}/${total}`
  };
}

/**
 * Slices a Uint8Array response payload according to an optional HTTP `Range` header and returns
 * exact status (`200`, `206`, or `416`), `Content-Length`, and `Content-Range` metadata.
 */
export function buildRangeAwareResponsePayload({ bytes = new Uint8Array(0), rangeHeader = '' } = {}) {
  const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  const total = buf.byteLength;
  if (!rangeHeader || !String(rangeHeader).trim()) {
    return {
      status: 200,
      body: buf,
      contentLength: total,
      contentRange: null
    };
  }
  const parsed = parseByteRangeHeader(rangeHeader, total);
  if (!parsed) {
    return {
      status: 200,
      body: buf,
      contentLength: total,
      contentRange: null
    };
  }
  if (parsed.unsatisfiable) {
    return {
      status: 416,
      body: new Uint8Array(0),
      contentLength: 0,
      contentRange: `bytes */${total}`
    };
  }
  return {
    status: 206,
    body: buf.subarray(parsed.start, parsed.end + 1),
    contentLength: parsed.length,
    contentRange: parsed.contentRange
  };
}

/**
 * Builds normalized Open Graph + Twitter/X Card metadata (title, description, image URL, alt text,
 * MIME type, and timestamps) for a specific land parcel and its visible 3D objects.
 */
export function buildLandOgMetadata({
  parcelId = '',
  parcel = null,
  sculptures = [],
  apiOrigin = 'https://api.spray.land',
  publicUrl = 'https://spray.land'
} = {}) {
  const cleanPid = String(parcel?.parcelId || parcelId || '').trim().toUpperCase();
  const landName = resolveLandDisplayName(parcel || {}, { fallback: 'Land' });
  const visibleObjects = (sculptures || []).filter((s) => s && !s.hidden);
  const visibleCount = visibleObjects.length;
  const featuredTitles = visibleObjects
    .map((s) => truncateCleanText(s?.title || '', 38))
    .filter(Boolean)
    .slice(0, 3);
  const creatorLabel = resolveOgCreatorLabel(parcel);
  const targetAppUrl = buildParcelShareUrl({
    origin: publicUrl,
    pathname: '/',
    parcelId: cleanPid,
    customName: parcel?.customName || landName,
    compact: true
  });
  const slug = slugifyLandTitle(parcel?.customName || landName);
  const cleanApiOrigin = String(apiOrigin || '').replace(/\/+$/, '');
  const cleanPublic = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  const sharePageUrl = `${cleanApiOrigin}/share/land/${encodeURIComponent(cleanPid)}${
    slug ? `?slug=${encodeURIComponent(slug)}` : ''
  }`;
  const contentSig = computeLandOgContentSig({ parcel, sculptures });
  const updatedStamp = String(
    parcel?.ogPreviewUpdatedAt || parcel?.settings?.ogPreviewUpdatedAt || ''
  )
    .replace(/[^0-9]/g, '')
    .slice(-10);
  const ogVersion = updatedStamp ? `${contentSig}-${updatedStamp}` : contentSig;
  const ogImageUrl = `${cleanApiOrigin}/api/og/land/${encodeURIComponent(cleanPid)}.png?v=${encodeURIComponent(ogVersion)}`;
  const ogMode = normalizeLandOgImageMode(parcel?.ogImageMode ?? parcel?.settings?.ogImageMode);
  const storedAutoUrl = String(
    parcel?.ogPreviewImageUrl ?? parcel?.settings?.ogPreviewImageUrl ?? ''
  ).trim();
  const storedAutoSig = String(parcel?.ogPreviewSig ?? parcel?.settings?.ogPreviewSig ?? '').trim();
  const isFreshAuto = Boolean(ogMode === 'auto' && storedAutoUrl && storedAutoSig && storedAutoSig === contentSig);
  const isStaleMeshAuto =
    !isFreshAuto &&
    canServeStaleRealLandPreview({
      ogMode,
      autoUrl: storedAutoUrl,
      autoSig: storedAutoSig,
      liveSig: contentSig,
      sculptures: visibleObjects
    });
  const storedPreviewUrl =
    ogMode === 'custom'
      ? parcel?.ogCustomImageUrl ?? parcel?.settings?.ogCustomImageUrl
      : isFreshAuto || isStaleMeshAuto
        ? storedAutoUrl
        : '';
  // When no stored auto snapshot will be served, server outputs PNG (`renderLandOgPng`)
  const ogImageMime = storedPreviewUrl ? detectOgImageMime(storedPreviewUrl) : 'image/png';

  const ogTitle = `${landName} — View & Build in 3D on SPRAY.LAND`;
  const creatorClause = creatorLabel ? ` by ${creatorLabel}` : '';
  const featuredSuffix =
    featuredTitles.length > 0 ? ` featuring ${featuredTitles.join(', ')}` : '';
  const ogDescription =
    visibleCount > 0
      ? truncateCleanText(
          `Explore ${landName}${creatorClause} (${visibleCount} 3D artwork${visibleCount === 1 ? '' : 's'}${featuredSuffix}) on SPRAY.LAND. View it in 3D, add your own art, or hand this land to your AI agent to add 3D models.`,
          240
        )
      : truncateCleanText(
          `Explore ${landName}${creatorClause} on SPRAY.LAND. View it in 3D, add your own art, or hand this land to your AI agent to add 3D models.`,
          240
        );
  const ogImageAlt =
    visibleCount > 0
      ? truncateCleanText(
          `${landName}${creatorClause} — angled 3D Land preview with ${visibleCount} 3D artwork${visibleCount === 1 ? '' : 's'}${featuredSuffix} on SPRAY.LAND`,
          190
        )
      : `${landName}${creatorClause} — 3D Land on SPRAY.LAND`;
  const modifiedTime = normalizeIsoTimestamp(
    parcel?.ogPreviewUpdatedAt ||
      parcel?.settings?.ogPreviewUpdatedAt ||
      parcel?.updatedAt ||
      parcel?.createdAt
  );

  return {
    parcelId: cleanPid,
    landName,
    creatorLabel,
    visibleCount,
    contentSig,
    shareVersion: buildShortOgShareVersion(contentSig, updatedStamp),
    sharePageUrl,
    targetAppUrl,
    publicUrl: cleanPublic,
    ogImageUrl,
    ogImageMime,
    ogTitle,
    ogDescription,
    ogImageAlt,
    modifiedTime
  };
}

/**
 * Builds an Open Graph + Twitter/X Card HTML page for a specific land parcel so Signal, X,
 * Facebook, Discord, Slack & iMessage render a crisp 1200x630 OG preview with alt text and
 * description while human browsers jump straight to the live land on SPRAY.LAND.
 */
export function buildLandSharePageHtml({
  parcelId = '',
  parcel = null,
  sculptures = [],
  apiOrigin = 'https://graffiland-api.maxinfeld-artshow.workers.dev',
  publicUrl = 'https://spray.land'
} = {}) {
  const meta = buildLandOgMetadata({ parcelId, parcel, sculptures, apiOrigin, publicUrl });
  const safeTitle = escapeHtmlAttr(meta.ogTitle);
  const safeDesc = escapeHtmlAttr(meta.ogDescription);
  const safeAlt = escapeHtmlAttr(meta.ogImageAlt);
  const safeImage = escapeHtmlAttr(meta.ogImageUrl);
  const safeImageMime = escapeHtmlAttr(meta.ogImageMime);
  const safeShareUrl = escapeHtmlAttr(meta.sharePageUrl);
  const safeAppUrl = escapeHtmlAttr(meta.targetAppUrl);
  const safePublic = escapeHtmlAttr(meta.publicUrl);
  const safeLandName = escapeHtmlAttr(meta.landName);
  const modifiedTags = meta.modifiedTime
    ? `\n    <meta property="og:updated_time" content="${escapeHtmlAttr(meta.modifiedTime)}" />\n    <meta property="article:modified_time" content="${escapeHtmlAttr(meta.modifiedTime)}" />`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <link rel="icon" type="image/png" href="${safePublic}/favicon-32.png" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="SPRAY.LAND" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:url" content="${safeShareUrl}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:url" content="${safeImage}" />
    <meta property="og:image:secure_url" content="${safeImage}" />
    <meta property="og:image:type" content="${safeImageMime}" />
    <meta property="og:image:width" content="${OG_WIDTH}" />
    <meta property="og:image:height" content="${OG_HEIGHT}" />
    <meta property="og:image:alt" content="${safeAlt}" />${modifiedTags}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@sprayland" />
    <meta name="twitter:title" content="${safeTitle}" />
    <meta name="twitter:description" content="${safeDesc}" />
    <meta name="twitter:image" content="${safeImage}" />
    <meta name="twitter:image:alt" content="${safeAlt}" />
    <meta http-equiv="refresh" content="0;url=${safeAppUrl}" />
    <link rel="canonical" href="${safeAppUrl}" />
    <script>window.location.replace(${JSON.stringify(meta.targetAppUrl)});</script>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #060a14; color: #f3f6ff; font-family: system-ui, sans-serif; text-align: center; }
      main { max-width: 640px; }
      img { width: 100%; height: auto; border-radius: 12px; border: 1px solid rgba(0, 245, 212, 0.3); margin-bottom: 16px; }
      a { color: #00f5d4; font-weight: 700; }
      p { color: #c7d4eb; line-height: 1.5; }
    </style>
  </head>
  <body>
    <main>
      <img src="${safeImage}" alt="${safeAlt}" width="${OG_WIDTH}" height="${OG_HEIGHT}" />
      <h1>${safeLandName}</h1>
      <p>${safeDesc}</p>
      <p>Opening <strong>${safeLandName}</strong> on <a href="${safeAppUrl}">SPRAY.LAND</a>…</p>
    </main>
  </body>
</html>`;
}

/**
 * Builds normalized Open Graph + Twitter/X Card metadata (title, description, image URL, alt text,
 * MIME type, and timestamps) for an individual 3D object anchored on a land.
 */
export function buildSculptureOgMetadata({
  sculptureId = '',
  sculpture = null,
  parcel = null,
  apiOrigin = 'https://api.spray.land',
  publicUrl = 'https://spray.land'
} = {}) {
  const cleanId = String(sculpture?.id || sculptureId || '').trim();
  const title = String(sculpture?.title || '3D Artwork').trim() || '3D Artwork';
  const landName = resolveLandDisplayName(
    {
      customName: parcel?.customName || sculpture?.parcelName || '',
      displayName: parcel?.displayName || sculpture?.landDisplayName || '',
      firstSculptureTitle: parcel?.firstSculptureTitle || title || '',
      placeName: parcel?.placeName || sculpture?.placeName || ''
    },
    { fallback: 'SPRAY.LAND' }
  );
  const creatorLabel = resolveOgCreatorLabel(sculpture);
  const cleanPublic = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  const cleanApiOrigin = String(apiOrigin || '').replace(/\/+$/, '');
  const targetAppUrl = `${cleanPublic}/?sculpture=${encodeURIComponent(cleanId)}`;
  const sharePageUrl = `${cleanApiOrigin}/share/sculpture/${encodeURIComponent(cleanId)}`;
  const contentSig = computeSculptureOgContentSig({ sculpture, parcel });
  const ogImageUrl = `${cleanApiOrigin}/api/og/sculpture/${encodeURIComponent(cleanId)}.png?v=${encodeURIComponent(contentSig)}`;
  const ogImageMime = detectOgImageMime(sculpture?.ogPreviewUrl || '');

  const ogTitle = `${title} on ${landName} — 3D AR Artwork on SPRAY.LAND`;
  const rawDesc = String(sculpture?.description || '').trim();
  const creatorClause = creatorLabel ? ` by ${creatorLabel}` : '';
  const ogDescription = rawDesc
    ? truncateCleanText(rawDesc, 200)
    : `Inspect "${title}"${creatorClause} anchored on ${landName} in 3D & Mobile AR on SPRAY.LAND.`;
  const altDescSnippet = rawDesc ? ` — ${truncateCleanText(rawDesc, 110)}` : '';
  const ogImageAlt = truncateCleanText(
    `${title} on ${landName}${creatorClause}${altDescSnippet} — 3D AR Artwork on SPRAY.LAND`,
    200
  );
  const modifiedTime = normalizeIsoTimestamp(sculpture?.updatedAt || sculpture?.createdAt);

  return {
    sculptureId: cleanId,
    title,
    landName,
    creatorLabel,
    contentSig,
    shareVersion: buildShortOgShareVersion(contentSig, sculpture?.updatedAt || sculpture?.createdAt || ''),
    sharePageUrl,
    targetAppUrl,
    publicUrl: cleanPublic,
    ogImageUrl,
    ogImageMime,
    ogTitle,
    ogDescription,
    ogImageAlt,
    modifiedTime
  };
}

/**
 * Builds an Open Graph + Twitter/X Card HTML page for a specific 3D sculpture so Signal, X,
 * Facebook, Discord, and iMessage render its 1200x630 OG preview with alt text and description
 * while human visitors jump straight to the artwork on SPRAY.LAND.
 */
export function buildSculptureSharePageHtml({
  sculptureId = '',
  sculpture = null,
  parcel = null,
  apiOrigin = 'https://graffiland-api.maxinfeld-artshow.workers.dev',
  publicUrl = 'https://spray.land'
} = {}) {
  const meta = buildSculptureOgMetadata({
    sculptureId,
    sculpture,
    parcel,
    apiOrigin,
    publicUrl
  });
  const safeTitle = escapeHtmlAttr(meta.ogTitle);
  const safeDesc = escapeHtmlAttr(meta.ogDescription);
  const safeAlt = escapeHtmlAttr(meta.ogImageAlt);
  const safeImage = escapeHtmlAttr(meta.ogImageUrl);
  const safeImageMime = escapeHtmlAttr(meta.ogImageMime);
  const safeShareUrl = escapeHtmlAttr(meta.sharePageUrl);
  const safeAppUrl = escapeHtmlAttr(meta.targetAppUrl);
  const safePublic = escapeHtmlAttr(meta.publicUrl);
  const safeArtTitle = escapeHtmlAttr(meta.title);
  const modifiedTags = meta.modifiedTime
    ? `\n    <meta property="og:updated_time" content="${escapeHtmlAttr(meta.modifiedTime)}" />\n    <meta property="article:modified_time" content="${escapeHtmlAttr(meta.modifiedTime)}" />`
    : '';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <link rel="icon" type="image/png" href="${safePublic}/favicon-32.png" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="SPRAY.LAND" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:url" content="${safeShareUrl}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:url" content="${safeImage}" />
    <meta property="og:image:secure_url" content="${safeImage}" />
    <meta property="og:image:type" content="${safeImageMime}" />
    <meta property="og:image:width" content="${OG_WIDTH}" />
    <meta property="og:image:height" content="${OG_HEIGHT}" />
    <meta property="og:image:alt" content="${safeAlt}" />${modifiedTags}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@sprayland" />
    <meta name="twitter:title" content="${safeTitle}" />
    <meta name="twitter:description" content="${safeDesc}" />
    <meta name="twitter:image" content="${safeImage}" />
    <meta name="twitter:image:alt" content="${safeAlt}" />
    <meta http-equiv="refresh" content="0;url=${safeAppUrl}" />
    <link rel="canonical" href="${safeAppUrl}" />
    <script>window.location.replace(${JSON.stringify(meta.targetAppUrl)});</script>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #060a14; color: #f3f6ff; font-family: system-ui, sans-serif; text-align: center; }
      main { max-width: 640px; }
      img { width: 100%; height: auto; border-radius: 12px; border: 1px solid rgba(0, 245, 212, 0.3); margin-bottom: 16px; }
      a { color: #00f5d4; font-weight: 700; }
      p { color: #c7d4eb; line-height: 1.5; }
    </style>
  </head>
  <body>
    <main>
      <img src="${safeImage}" alt="${safeAlt}" width="${OG_WIDTH}" height="${OG_HEIGHT}" />
      <h1>${safeArtTitle}</h1>
      <p>${safeDesc}</p>
      <p>Opening <strong>${safeArtTitle}</strong> on <a href="${safeAppUrl}">SPRAY.LAND</a>…</p>
    </main>
  </body>
</html>`;
}

/**
 * Rewrites the static SPA `index.html` `<head>` with dynamic Open Graph & Twitter/X Card tags
 * (including image, alt text, and description) so direct `https://spray.land/?sculpture=...`
 * and `https://spray.land/?parcel=...` links render full rich previews in Signal, X, iMessage,
 * Discord, and Slack even without going through `/share/*`.
 */
export function injectOgMetaIntoSpaHtml(indexHtml, meta = null) {
  const html = String(indexHtml || '');
  if (!html || !meta || !meta.ogTitle || !meta.ogImageUrl) return html;

  const safeTitle = escapeHtmlAttr(meta.ogTitle);
  const safeDesc = escapeHtmlAttr(meta.ogDescription || meta.ogTitle);
  const safeAlt = escapeHtmlAttr(meta.ogImageAlt || meta.ogTitle);
  const safeImage = escapeHtmlAttr(meta.ogImageUrl);
  const safeImageMime = escapeHtmlAttr(meta.ogImageMime || 'image/png');
  const safeUrl = escapeHtmlAttr(meta.targetAppUrl || meta.sharePageUrl || 'https://spray.land/');
  const modifiedTags = meta.modifiedTime
    ? `\n    <meta property="og:updated_time" content="${escapeHtmlAttr(meta.modifiedTime)}" />\n    <meta property="article:modified_time" content="${escapeHtmlAttr(meta.modifiedTime)}" />`
    : '';

  const injectedBlock = `
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <meta property="og:site_name" content="SPRAY.LAND" />
    <meta property="og:type" content="website" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:url" content="${safeUrl}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:url" content="${safeImage}" />
    <meta property="og:image:secure_url" content="${safeImage}" />
    <meta property="og:image:type" content="${safeImageMime}" />
    <meta property="og:image:width" content="${OG_WIDTH}" />
    <meta property="og:image:height" content="${OG_HEIGHT}" />
    <meta property="og:image:alt" content="${safeAlt}" />${modifiedTags}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@sprayland" />
    <meta name="twitter:title" content="${safeTitle}" />
    <meta name="twitter:description" content="${safeDesc}" />
    <meta name="twitter:image" content="${safeImage}" />
    <meta name="twitter:image:alt" content="${safeAlt}" />`;

  // Strip any existing static title, description, og:*, article:*, or twitter:* tags cleanly
  const stripped = html
    .replace(/<title[^>]*>[\s\S]*?<\/title>\s*/gi, '')
    .replace(/<meta\b[^>]*\bname\s*=\s*"description"[^>]*\/?>\s*/gi, '')
    .replace(/<meta\b[^>]*\bproperty\s*=\s*"(?:og|article):[^"]*"[^>]*\/?>\s*/gi, '')
    .replace(/<meta\b[^>]*\bname\s*=\s*"twitter:[^"]*"[^>]*\/?>\s*/gi, '');

  if (/<\/head>/i.test(stripped)) {
    return stripped.replace(/<\/head>/i, `${injectedBlock}\n  </head>`);
  }
  return `${injectedBlock}\n${stripped}`;
}

const REGION_PRISM_PALETTE = [
  [0, 245, 212],   // electric cyan
  [255, 209, 102], // solar gold
  [255, 62, 148],  // neon magenta
  [178, 120, 255], // ultraviolet
  [56, 189, 248],  // laser sky
  [52, 211, 153]   // spray emerald
];

function computeRegionVoxelBounds(voxels = []) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const v of voxels) {
    const x = Number(v?.x);
    const y = Number(v?.y);
    const z = Number(v?.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function drawDashedIsoPlotOutline(canvas, cam, cx, cz, halfW, halfD, rgb = [0, 245, 212], alpha = 0.22) {
  const corners = [
    cam.project2d(cx - halfW, 0.02, cz - halfD),
    cam.project2d(cx + halfW, 0.02, cz - halfD),
    cam.project2d(cx + halfW, 0.02, cz + halfD),
    cam.project2d(cx - halfW, 0.02, cz + halfD)
  ];
  canvas.fillPolygon(corners, rgb[0], rgb[1], rgb[2], alpha * 0.16);
  const segs = 5;
  for (let side = 0; side < 4; side += 1) {
    const a = corners[side];
    const b = corners[(side + 1) % 4];
    for (let s = 0; s < segs; s += 1) {
      const t0 = s / segs;
      const t1 = (s + 0.56) / segs;
      canvas.drawLine(
        a[0] + (b[0] - a[0]) * t0,
        a[1] + (b[1] - a[1]) * t0,
        a[0] + (b[0] - a[0]) * t1,
        a[1] + (b[1] - a[1]) * t1,
        1.2,
        rgb[0],
        rgb[1],
        rgb[2],
        alpha
      );
    }
  }
}

function medianNumber(values = []) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Projects up to 8 regional lands onto the isometric ground slab using outlier-resistant
 * median centering, perpendicular staggering for collinear highway/corridor clusters,
 * iterative collision relaxation, and final bounding-box re-centering around `(0, 0)`.
 */
export function computeRegionSlabLayout(lands = [], halfSlabX = 20, halfSlabZ = 13.5) {
  const count = lands.length;
  if (count === 0) return [];
  const halfFoot = count === 1 ? 4.4 : count === 2 ? 3.5 : count <= 4 ? 2.85 : count <= 6 ? 2.4 : 2.1;
  const baseH = count === 1 ? 5.6 : count === 2 ? 4.6 : count <= 4 ? 3.9 : 3.35;
  const padX = halfFoot + 2.2;
  const padZ = halfFoot + 1.85;
  const usableX = Math.max(4, halfSlabX - padX);
  const usableZ = Math.max(3, halfSlabZ - padZ);

  if (count === 1) {
    return [{ entry: lands[0], x: 0, z: 0, halfW: halfFoot, halfD: halfFoot, height: baseH }];
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const l of lands) {
    if (l.lat < minLat) minLat = l.lat;
    if (l.lat > maxLat) maxLat = l.lat;
    if (l.lng < minLng) minLng = l.lng;
    if (l.lng > maxLng) maxLng = l.lng;
  }
  const spanLat = maxLat - minLat;
  const spanLng = maxLng - minLng;
  const collapsedGeo = spanLat < 0.00015 && spanLng < 0.00015;

  // Outlier-resistant centering (prevents a single distant parcel from pinning a corridor against the back rim)
  const medLat = medianNumber(lands.map((l) => l.lat));
  const medLng = medianNumber(lands.map((l) => l.lng));
  const rawDx = lands.map((l) => l.lng - medLng);
  const rawDz = lands.map((l) => -(l.lat - medLat));
  const madX = medianNumber(rawDx.map((v) => Math.abs(v)));
  const madZ = medianNumber(rawDz.map((v) => Math.abs(v)));
  const maxAbsX = Math.max(...rawDx.map((v) => Math.abs(v)), 1e-6);
  const maxAbsZ = Math.max(...rawDz.map((v) => Math.abs(v)), 1e-6);
  const scaleX = count >= 4 && madX > 0.00005 ? Math.min(maxAbsX, madX * 2.6) : maxAbsX;
  const scaleZ = count >= 4 && madZ > 0.00005 ? Math.min(maxAbsZ, madZ * 2.6) : maxAbsZ;
  const softClamp = (val) => Math.tanh(val * 0.95);

  const nodes = lands.map((entry, idx) => {
    let x;
    let z;
    if (collapsedGeo) {
      const ang = (idx / count) * Math.PI * 2 + 0.45;
      x = Math.cos(ang) * usableX * 0.62;
      z = Math.sin(ang) * usableZ * 0.62;
    } else if (count === 2) {
      const dx = entry.lng - (minLng + maxLng) / 2;
      const dz = -((entry.lat - (minLat + maxLat) / 2));
      const len = Math.hypot(dx, dz) || 1;
      x = (dx / len) * Math.min(usableX * 0.72, 7.8);
      z = (dz / len) * Math.min(usableZ * 0.56, 4.2);
    } else {
      const nx = spanLng > 0.00015 ? softClamp(rawDx[idx] / scaleX) : ((idx % 3) - 1) * 0.55;
      const nz = spanLat > 0.00015 ? softClamp(rawDz[idx] / scaleZ) : idx % 2 === 0 ? -0.45 : 0.45;
      x = nx * usableX * 0.84;
      z = nz * usableZ * 0.78;
    }
    const artBoost = Math.min(1.5, Math.sqrt(Math.max(0, entry.sculptureCount)) * 0.52);
    return {
      entry,
      x,
      z,
      halfW: halfFoot,
      halfD: halfFoot,
      height: Number((baseH + artBoost).toFixed(2))
    };
  });

  // Detect collinear / road-corridor layouts (e.g. Highway 36 in Mineral) and stagger alternating
  // parcels cleanly across the perpendicular axis while preserving their true along-road order.
  if (count >= 4 && !collapsedGeo) {
    const meanX = nodes.reduce((s, n) => s + n.x, 0) / count;
    const meanZ = nodes.reduce((s, n) => s + n.z, 0) / count;
    let sxx = 0;
    let szz = 0;
    let sxz = 0;
    for (const n of nodes) {
      const dx = n.x - meanX;
      const dz = n.z - meanZ;
      sxx += dx * dx;
      szz += dz * dz;
      sxz += dx * dz;
    }
    const trace = sxx + szz;
    const disc = Math.sqrt(Math.max(0, (sxx - szz) * (sxx - szz) + 4 * sxz * sxz));
    const eigMax = (trace + disc) * 0.5;
    const eigMin = Math.max(0, (trace - disc) * 0.5);
    const aspectSpread = Math.sqrt(eigMin / Math.max(eigMax, 1e-6));

    if (aspectSpread < 0.48) {
      const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz);
      const axisX = Math.cos(angle);
      const axisZ = Math.sin(angle);
      const perpX = -axisZ;
      const perpZ = axisX;

      const byAlong = [...nodes].sort(
        (a, b) =>
          (a.x - meanX) * axisX +
          (a.z - meanZ) * axisZ -
          ((b.x - meanX) * axisX + (b.z - meanZ) * axisZ)
      );
      const bandOffset = Math.min(usableZ * 0.72, halfFoot * (count >= 6 ? 3.2 : 2.4));
      for (let i = 0; i < byAlong.length; i += 1) {
        const t = byAlong.length > 1 ? (i / (byAlong.length - 1)) * 2 - 1 : 0;
        const along = t * Math.min(usableX * 0.88, halfFoot * byAlong.length * 1.62);
        const side = i % 2 === 0 ? -1 : 1;
        // Retain subtle pull toward original off-axis side while guaranteeing crisp 2-row breathing room
        const origPerp = (byAlong[i].x - meanX) * perpX + (byAlong[i].z - meanZ) * perpZ;
        const targetPerp = side * bandOffset + Math.max(-1.6, Math.min(1.6, origPerp * 0.22));
        byAlong[i].x = Math.max(-usableX, Math.min(usableX, along * axisX + targetPerp * perpX));
        byAlong[i].z = Math.max(-usableZ, Math.min(usableZ, along * axisZ + targetPerp * perpZ));
      }
    }
  }

  // Gently relax overlapping plots so every prism and floating preview card breathes cleanly
  const minDist = halfFoot * 3.75;
  for (let iter = 0; iter < 36; iter += 1) {
    let moved = false;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        let dx = b.x - a.x;
        let dz = b.z - a.z;
        let d = Math.hypot(dx, dz);
        if (d < 0.01) {
          const ang = (i * 2.39996 + j) % (Math.PI * 2);
          dx = Math.cos(ang);
          dz = Math.sin(ang);
          d = 1;
        }
        if (d < minDist) {
          const push = (minDist - d) * 0.52;
          const ux = dx / d;
          const uz = dz / d;
          a.x = Math.max(-usableX, Math.min(usableX, a.x - ux * push));
          a.z = Math.max(-usableZ, Math.min(usableZ, a.z - uz * push));
          b.x = Math.max(-usableX, Math.min(usableX, b.x + ux * push));
          b.z = Math.max(-usableZ, Math.min(usableZ, b.z + uz * push));
          moved = true;
        }
      }
    }
    if (!moved) break;
  }

  // Re-center final cluster midpoint onto (0, 0) so the isometric slab stays balanced on all sides
  let nMinX = Infinity;
  let nMaxX = -Infinity;
  let nMinZ = Infinity;
  let nMaxZ = -Infinity;
  for (const n of nodes) {
    if (n.x < nMinX) nMinX = n.x;
    if (n.x > nMaxX) nMaxX = n.x;
    if (n.z < nMinZ) nMinZ = n.z;
    if (n.z > nMaxZ) nMaxZ = n.z;
  }
  const shiftX = (nMinX + nMaxX) * 0.5;
  const shiftZ = (nMinZ + nMaxZ) * 0.5;
  for (const n of nodes) {
    n.x = Math.max(-usableX, Math.min(usableX, n.x - shiftX));
    n.z = Math.max(-usableZ, Math.min(usableZ, n.z - shiftZ));
  }

  return nodes;
}

const layoutRegionLandsOnSlab = computeRegionSlabLayout;

/**
 * Builds Open Graph & Twitter/X `summary_large_image` metadata for a shared geographic
 * area/region view (city, town, county, state, neighborhood, ZIP, or location).
 */
export function buildRegionOgMetadata({
  region = null,
  parcels = [],
  sculptures = [],
  apiOrigin = 'https://api.spray.land',
  publicUrl = 'https://spray.land',
  matched: precomputedMatch = null
} = {}) {
  const spec = normalizeRegionSpec(region || precomputedMatch?.region);
  const cleanApi = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const cleanPublic = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  if (!spec) {
    return null;
  }

  const matched =
    precomputedMatch && precomputedMatch.region
      ? precomputedMatch
      : filterParcelsAndObjectsInRegion({
          parcels,
          sculptures,
          region: spec,
          maxFeaturedLands: 12,
          maxObjectsPerLand: 4
        });

  const { totalLands, totalArtworks, featuredLandNames, featuredObjectTitles, contentSig } = matched;
  const shortVer = buildShortOgShareVersion(contentSig, '');
  const sharePageUrl = buildRegionOgShareUrl(spec, { apiOrigin: cleanApi, version: shortVer });
  const targetAppUrl = buildRegionAppUrl(spec, { origin: cleanPublic, pathname: '/' });
  const ogImageUrl = buildRegionOgImageUrl(spec, { apiOrigin: cleanApi, version: contentSig });
  const kindLabel = spec.areaLabel || formatLocationCategoryBadge(spec.kind);
  const subClause = spec.subtitle ? ` (${spec.subtitle})` : '';

  const ogTitle =
    totalLands > 0
      ? truncateCleanText(
          `${spec.name} — ${totalLands} 3D Land${totalLands === 1 ? '' : 's'} on SPRAY.LAND`,
          110
        )
      : truncateCleanText(`${spec.name} — 3D Isometric Area Map on SPRAY.LAND`, 110);

  const landHighlight =
    featuredLandNames.length > 0 ? ` featuring ${featuredLandNames.slice(0, 3).join(', ')}` : '';
  const objHighlight =
    featuredObjectTitles.length > 0
      ? ` with ${featuredObjectTitles.slice(0, 3).join(', ')}`
      : '';

  const ogDescription =
    totalLands > 0
      ? truncateCleanText(
          `Explore ${totalLands} 3D land${totalLands === 1 ? '' : 's'}${
            totalArtworks > 0 ? ` and ${totalArtworks} artwork${totalArtworks === 1 ? '' : 's'}` : ''
          } in ${spec.name}${subClause}${landHighlight}${objHighlight} in isometric 3D on SPRAY.LAND.`,
          240
        )
      : truncateCleanText(
          `Explore ${spec.name}${subClause} (${kindLabel}) in isometric 3D on SPRAY.LAND. Claim the first 3D land, paint in AR, or send your AI agent to build here.`,
          240
        );

  const ogImageAlt =
    totalLands > 0
      ? truncateCleanText(
          `Isometric 3D region map of ${spec.name} showing ${totalLands} land${
            totalLands === 1 ? '' : 's'
          }${landHighlight}${objHighlight} on SPRAY.LAND`,
          190
        )
      : truncateCleanText(
          `Isometric 3D region map of ${spec.name}${subClause} ready for new 3D lands on SPRAY.LAND`,
          190
        );

  return {
    region: spec,
    totalLands,
    totalArtworks,
    contentSig,
    shareVersion: shortVer,
    sharePageUrl,
    targetAppUrl,
    publicUrl: cleanPublic,
    ogImageUrl,
    ogImageMime: 'image/png',
    ogTitle,
    ogDescription,
    ogImageAlt
  };
}

/**
 * Builds an Open Graph + Twitter/X Card redirect HTML page for `/share/region?...`.
 */
export function buildRegionSharePageHtml({
  region = null,
  parcels = [],
  sculptures = [],
  apiOrigin = 'https://api.spray.land',
  publicUrl = 'https://spray.land',
  matched = null
} = {}) {
  const meta = buildRegionOgMetadata({ region, parcels, sculptures, apiOrigin, publicUrl, matched });
  if (!meta) return '';
  const safeTitle = escapeHtmlAttr(meta.ogTitle);
  const safeDesc = escapeHtmlAttr(meta.ogDescription);
  const safeAlt = escapeHtmlAttr(meta.ogImageAlt);
  const safeImage = escapeHtmlAttr(meta.ogImageUrl);
  const safeShareUrl = escapeHtmlAttr(meta.sharePageUrl);
  const safeAppUrl = escapeHtmlAttr(meta.targetAppUrl);
  const safePublic = escapeHtmlAttr(meta.publicUrl);
  const safeRegionName = escapeHtmlAttr(meta.region.name);
  const safeRedirectLiteral = JSON.stringify(meta.targetAppUrl).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${safeTitle}</title>
    <meta name="description" content="${safeDesc}" />
    <link rel="icon" type="image/png" href="${safePublic}/favicon-32.png" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="SPRAY.LAND" />
    <meta property="og:title" content="${safeTitle}" />
    <meta property="og:description" content="${safeDesc}" />
    <meta property="og:url" content="${safeShareUrl}" />
    <meta property="og:image" content="${safeImage}" />
    <meta property="og:image:url" content="${safeImage}" />
    <meta property="og:image:secure_url" content="${safeImage}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="${OG_WIDTH}" />
    <meta property="og:image:height" content="${OG_HEIGHT}" />
    <meta property="og:image:alt" content="${safeAlt}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@sprayland" />
    <meta name="twitter:title" content="${safeTitle}" />
    <meta name="twitter:description" content="${safeDesc}" />
    <meta name="twitter:image" content="${safeImage}" />
    <meta name="twitter:image:alt" content="${safeAlt}" />
    <meta http-equiv="refresh" content="0;url=${safeAppUrl}" />
    <link rel="canonical" href="${safeAppUrl}" />
    <script>window.location.replace(${safeRedirectLiteral});</script>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #060a14; color: #f3f6ff; font-family: system-ui, sans-serif; text-align: center; }
      main { max-width: 640px; }
      img { width: 100%; height: auto; border-radius: 12px; border: 1px solid rgba(0, 245, 212, 0.34); margin-bottom: 16px; }
      a { color: #00f5d4; font-weight: 700; }
      p { color: #c7d4eb; line-height: 1.5; }
    </style>
  </head>
  <body>
    <main>
      <img src="${safeImage}" alt="${safeAlt}" width="${OG_WIDTH}" height="${OG_HEIGHT}" />
      <h1>${safeRegionName}</h1>
      <p>${safeDesc}</p>
      <p>Opening isometric map of <strong>${safeRegionName}</strong> on <a href="${safeAppUrl}">SPRAY.LAND</a>…</p>
    </main>
  </body>
</html>`;
}

/**
 * Renders a crisp 1200x630 PNG Open Graph & X.com isometric region card displaying the lands
 * available in the requested city, county, state, or location alongside their key 3D objects
 * (sampled shaded voxel sculptures, decoded PNG preview cards, or faceted holo-monuments),
 * non-overlapping leader labels, and the official SPRAY.LAND lockup inside `OG_SAFE_ZONES`.
 */
export async function renderRegionOgPng({
  region = null,
  parcels = [],
  sculptures = [],
  matched: precomputedMatch = null,
  previewImagesById = null,
  landPreviewImagesById = null
} = {}) {
  const spec = normalizeRegionSpec(region || precomputedMatch?.region);
  if (!spec) {
    return renderBrandLogoOgPng();
  }
  const matched =
    precomputedMatch && precomputedMatch.region
      ? precomputedMatch
      : filterParcelsAndObjectsInRegion({
          parcels,
          sculptures,
          region: spec,
          maxFeaturedLands: 8,
          maxObjectsPerLand: 3
        });

  const shownLands = (matched.lands || []).slice(0, 8);
  const assets = await getDecodedBrandAssets();
  const canvas = createCanvas(OG_WIDTH, OG_HEIGHT, assets);
  const accentRgb = [0, 245, 212];

  // 1. Sleek midnight backdrop matching SPRAY.LAND OG aesthetic
  paintMidnightBackdrop(canvas, {
    spotlightX: 590,
    spotlightY: 315,
    primaryGlow: [0, 245, 212],
    secondaryGlow: shownLands.length > 0 ? [255, 62, 148] : [56, 189, 248],
    showGrid: false
  });

  // 2. Isometric regional slab & camera strictly framed inside X.com-safe stage bounds
  const halfSlabX = 20;
  const halfSlabZ = 13.5;
  const slabDepth = 0.95;
  const pointsToFit = [
    [-halfSlabX, -slabDepth, -halfSlabZ],
    [halfSlabX, -slabDepth, -halfSlabZ],
    [halfSlabX, -slabDepth, halfSlabZ],
    [-halfSlabX, -slabDepth, halfSlabZ],
    [-halfSlabX * 0.72, 5.2, -halfSlabZ * 0.72],
    [halfSlabX * 0.72, 5.2, -halfSlabZ * 0.72],
    [halfSlabX * 0.72, 5.2, halfSlabZ * 0.72],
    [-halfSlabX * 0.72, 5.2, halfSlabZ * 0.72]
  ];
  const cam = buildFittedPerspectiveCamera({
    pointsToFit,
    targetX: 0,
    targetY: 1.4,
    targetZ: 0.35,
    azimuthDeg: 32,
    elevationDeg: 26,
    stageLeft: OG_SAFE_ZONES.stageLeftX + 12,
    stageRight: OG_SAFE_ZONES.stageRightX - 12,
    stageTop: OG_SAFE_ZONES.stageTopY + 4,
    stageBottom: OG_SAFE_ZONES.stageBottomY + 8,
    fovDeg: 27,
    padding: -0.02
  });

  // Subtle ambient exterior radar grid
  const extX = halfSlabX * 1.55;
  const extZ = halfSlabZ * 1.55;
  for (let i = -5; i <= 5; i += 1) {
    const t = i / 5;
    const fade = 1 - Math.abs(t) * 0.72;
    const a1 = cam.project2d(-extX, -slabDepth, t * extZ);
    const a2 = cam.project2d(extX, -slabDepth, t * extZ);
    canvas.drawLine(a1[0], a1[1], a2[0], a2[1], 1, 0, 245, 212, 0.05 * fade);
    const b1 = cam.project2d(t * extX, -slabDepth, -extZ);
    const b2 = cam.project2d(t * extX, -slabDepth, extZ);
    canvas.drawLine(b1[0], b1[1], b2[0], b2[1], 1, 0, 245, 212, 0.05 * fade);
  }

  // Regional isometric map tile corners
  const topSlab = [
    [-halfSlabX, 0, -halfSlabZ],
    [halfSlabX, 0, -halfSlabZ],
    [halfSlabX, 0, halfSlabZ],
    [-halfSlabX, 0, halfSlabZ]
  ];
  const botSlab = topSlab.map(([x, , z]) => [x, -slabDepth, z]);
  const ts2 = topSlab.map(([x, y, z]) => cam.project2d(x, y, z));
  const bs2 = botSlab.map(([x, y, z]) => cam.project2d(x, y, z));

  const slabCenterPx = cam.project2d(0, 0, 0);
  canvas.fillSoftEllipse(slabCenterPx[0], slabCenterPx[1] + 24, 480, 140, 2, 6, 18, 0.72, 1.6);
  canvas.fillSoftEllipse(slabCenterPx[0], slabCenterPx[1], 420, 128, 0, 245, 212, 0.12, 1.9);

  // Draw slab beveled front thickness sides
  const slabSides = [
    { a: 1, b: 2, rgb: [12, 52, 74] },
    { a: 2, b: 3, rgb: [9, 38, 58] },
    { a: 3, b: 0, rgb: [10, 44, 66] }
  ];
  for (const s of slabSides) {
    canvas.fillPolygon([ts2[s.a], ts2[s.b], bs2[s.b], bs2[s.a]], s.rgb[0], s.rgb[1], s.rgb[2], 0.92);
    canvas.drawLine(bs2[s.a][0], bs2[s.a][1], bs2[s.b][0], bs2[s.b][1], 1.3, 0, 245, 212, 0.28);
  }

  // Top translucent map ground pad
  canvas.fillPolygon(ts2, 9, 19, 38, 0.88);
  canvas.fillPolygon(ts2, 0, 220, 210, 0.065);

  // Subtle regional street/coordinate grid on top of slab
  const cols = 8;
  const rows = 6;
  for (let i = 1; i < cols; i += 1) {
    const x = -halfSlabX + (halfSlabX * 2 * i) / cols;
    const p1 = cam.project2d(x, 0.01, -halfSlabZ);
    const p2 = cam.project2d(x, 0.01, halfSlabZ);
    canvas.drawLine(p1[0], p1[1], p2[0], p2[1], 1, 100, 210, 235, i === cols / 2 ? 0.18 : 0.09);
  }
  for (let j = 1; j < rows; j += 1) {
    const z = -halfSlabZ + (halfSlabZ * 2 * j) / rows;
    const p1 = cam.project2d(-halfSlabX, 0.01, z);
    const p2 = cam.project2d(halfSlabX, 0.01, z);
    canvas.drawLine(p1[0], p1[1], p2[0], p2[1], 1, 100, 210, 235, j === rows / 2 ? 0.18 : 0.09);
  }
  // Glowing outer rim of the isometric regional map slab
  for (let side = 0; side < 4; side += 1) {
    const a = ts2[side];
    const b = ts2[(side + 1) % 4];
    canvas.drawLine(a[0], a[1], b[0], b[1], 4.2, 0, 245, 212, 0.12);
    canvas.drawLine(a[0], a[1], b[0], b[1], 1.8, 0, 245, 212, 0.62);
  }

  // 3. Subtle North compass indicator tucked clearly outside the back rim of the slab
  const northCorner = cam.project2d(0, 0.05, -halfSlabZ - 0.1);
  const northTip = cam.project2d(0, 0.05, -halfSlabZ - 1.75);
  canvas.drawLine(northCorner[0], northCorner[1], northTip[0], northTip[1], 1.8, 0, 245, 212, 0.68);
  canvas.drawAtlasText('N', northTip[0] - 4, northTip[1] - 16, 11.5, 165, 243, 252, { alpha: 0.84 });

  // 4. Decode up to 8 stored PNG or baseline JPEG thumbnails (sculpture render preferred, land capture fallback)
  const decodedThumbs = new Map();
  const decodedLandThumbs = new Map();
  const extractSupportedBytes = (provided, ...candidateUrls) => {
    if (provided instanceof Uint8Array && provided.byteLength >= 16) return provided;
    for (const raw of candidateUrls) {
      const clean = String(raw || '').trim();
      if (!clean.startsWith('data:image/')) continue;
      const dec = decodeOgImageDataUrl(clean, { maxBytes: 450000 });
      const mime = String(dec?.mime || '').toLowerCase();
      if (dec?.bytes?.length && (mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/jpg')) {
        return dec.bytes;
      }
    }
    return null;
  };
  let thumbBudget = 8;
  const decodeJobs = [];
  for (const landEntry of shownLands) {
    if (thumbBudget <= 0) break;
    const keyObjs = (landEntry.keyObjects || []).slice(0, 2);
    const hasInlineVoxelHero = keyObjs.some((o) => Array.isArray(o?.voxels) && o.voxels.length > 0);
    if (hasInlineVoxelHero) continue;

    let queued = false;
    for (const obj of keyObjs) {
      if (!obj?.id) continue;
      const bytes = extractSupportedBytes(
        previewImagesById ? previewImagesById[obj.id] : null,
        obj.previewDataUrl,
        obj.ogPreviewUrl
      );
      if (bytes) {
        thumbBudget -= 1;
        queued = true;
        decodeJobs.push(
          decodeRasterImageToRgba(bytes, { maxDim: 280 })
            .then((sprite) => {
              if (sprite?.width > 0 && sprite?.height > 0) {
                decodedThumbs.set(obj.id, cropRegionThumbSprite(sprite));
              }
            })
            .catch(() => null)
        );
        break;
      }
    }
    if (!queued && thumbBudget > 0) {
      const p = landEntry.parcel || {};
      const pMode = normalizeLandOgImageMode(p.ogImageMode);
      if (pMode !== 'logo') {
        const lBytes = extractSupportedBytes(
          landPreviewImagesById ? landPreviewImagesById[landEntry.parcelId] : null,
          pMode === 'custom' ? p.ogCustomImageUrl : p.ogPreviewImageUrl
        );
        if (lBytes) {
          thumbBudget -= 1;
          decodeJobs.push(
            decodeRasterImageToRgba(lBytes, { maxDim: 280 })
              .then((sprite) => {
                if (sprite?.width > 0 && sprite?.height > 0) {
                  decodedLandThumbs.set(landEntry.parcelId, cropRegionThumbSprite(sprite));
                }
              })
              .catch(() => null)
          );
        }
      }
    }
  }
  if (decodeJobs.length > 0) {
    await Promise.all(decodeJobs);
  }

  // 5. Place lands & key objects in isometric 3D space
  const nameplateQueue = [];
  const avoidBoxes = [];
  const nodes = layoutRegionLandsOnSlab(shownLands, halfSlabX, halfSlabZ);

  if (nodes.length <= 2) {
    const openHints =
      nodes.length === 0
        ? [
            [-9.5, -5.2],
            [9.5, -5.2],
            [-9.2, 5.4],
            [9.2, 5.4]
          ]
        : [
            [-11.8, -6.2],
            [11.8, -5.8],
            [-11.2, 6.2],
            [11.5, 6.1]
          ];
    for (const [hx, hz] of openHints) {
      drawDashedIsoPlotOutline(canvas, cam, hx, hz, 2.5, 2.5, [0, 245, 212], 0.24);
    }
  }

  // Draw subtle isometric connector paths linking each land to its nearest neighbor
  if (nodes.length >= 2) {
    const drawnPairs = new Set();
    for (let i = 0; i < nodes.length; i += 1) {
      let bestJ = -1;
      let bestD = Infinity;
      for (let j = 0; j < nodes.length; j += 1) {
        if (i === j) continue;
        const d = Math.hypot(nodes[i].x - nodes[j].x, nodes[i].z - nodes[j].z);
        if (d < bestD) {
          bestD = d;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        const key = i < bestJ ? `${i}:${bestJ}` : `${bestJ}:${i}`;
        if (!drawnPairs.has(key)) {
          drawnPairs.add(key);
          const pA = cam.project2d(nodes[i].x, 0.04, nodes[i].z);
          const pB = cam.project2d(nodes[bestJ].x, 0.04, nodes[bestJ].z);
          canvas.drawLine(pA[0], pA[1], pB[0], pB[1], 1.5, 0, 245, 212, 0.28);
        }
      }
    }
  }

  if (nodes.length > 0) {
    const sortedNodes = nodes
      .map((node, origIdx) => ({
        node,
        origIdx,
        rgb: REGION_PRISM_PALETTE[origIdx % REGION_PRISM_PALETTE.length],
        depth: cam.project(node.x, node.height * 0.4, node.z)[2]
      }))
      .sort((a, b) => b.depth - a.depth);

    const maxVoxPerObj = Math.max(36, Math.min(130, Math.floor(420 / Math.max(1, sortedNodes.length))));
    const placedThumbCards = [];
    const deferredThumbDraws = [];

    for (const { node, origIdx, rgb } of sortedNodes) {
      const { entry, x, z, halfW, halfD, height } = node;
      const landFallbackThumb = decodedLandThumbs.get(entry.parcelId) || null;
      let nodeThumbAnchor = null;
      const basePts = [
        [x - halfW, 0.04, z - halfD],
        [x + halfW, 0.04, z - halfD],
        [x + halfW, 0.04, z + halfD],
        [x - halfW, 0.04, z + halfD]
      ];
      const topPts = basePts.map(([bx, , bz]) => [bx, height, bz]);
      const b2 = basePts.map(([bx, by, bz]) => cam.project2d(bx, by, bz));
      const t2 = topPts.map(([tx, ty, tz]) => cam.project2d(tx, ty, tz));

      // Floor ambient glow & tinted translucent prism pad
      const [fx, fy, , fScale] = cam.project(x, 0.04, z);
      const glowR = Math.max(26, halfW * fScale * 1.4);
      canvas.fillSoftEllipse(fx, fy + 3, glowR, Math.max(10, glowR * 0.36), rgb[0], rgb[1], rgb[2], 0.2, 1.7);
      canvas.fillPolygon(b2, 10, 24, 46, 0.78);
      canvas.fillPolygon(b2, rgb[0], rgb[1], rgb[2], 0.22);

      // Clean crosshatch inside each land footprint
      const midN = cam.project2d(x, 0.05, z - halfD);
      const midS = cam.project2d(x, 0.05, z + halfD);
      const midW = cam.project2d(x - halfW, 0.05, z);
      const midE = cam.project2d(x + halfW, 0.05, z);
      canvas.drawLine(midN[0], midN[1], midS[0], midS[1], 0.9, rgb[0], rgb[1], rgb[2], 0.28);
      canvas.drawLine(midW[0], midW[1], midE[0], midE[1], 0.9, rgb[0], rgb[1], rgb[2], 0.28);

      // Back translucent walls (facing away from azimuth 32 deg)
      for (const [a, b] of [
        [0, 1],
        [3, 0]
      ]) {
        canvas.fillPolygon([b2[a], b2[b], t2[b], t2[a]], rgb[0], rgb[1], rgb[2], 0.075);
        canvas.drawLine(b2[a][0], b2[a][1], b2[b][0], b2[b][1], 1.4, rgb[0], rgb[1], rgb[2], 0.45);
        canvas.drawLine(t2[a][0], t2[a][1], t2[b][0], t2[b][1], 1.1, rgb[0], rgb[1], rgb[2], 0.32);
      }
      canvas.drawLine(b2[0][0], b2[0][1], t2[0][0], t2[0][1], 1.15, rgb[0], rgb[1], rgb[2], 0.36);

      const queueFloatingThumb = (sprite, wx, wz, targetH, cardRgb) => {
        const [gx, gy] = cam.project(wx, 0.08, wz);
        const cardH = nodes.length === 1 ? 128 : nodes.length <= 3 ? 90 : nodes.length <= 6 ? 72 : 62;
        const cardW = Math.round(cardH * Math.max(0.88, Math.min(1.45, sprite.width / sprite.height)));
        const anchorPt = cam.project2d(wx, targetH * 0.78, wz);
        const baseX = anchorPt[0] - cardW / 2;
        const baseY = Math.min(gy - cardH - 12, anchorPt[1] - cardH * 0.58);
        const offsets = [
          [0, 0],
          [0, -24],
          [-38, -16],
          [38, -16],
          [0, 30],
          [-46, 28],
          [46, 28],
          [-72, -16],
          [72, -16],
          [0, -52],
          [-78, 34],
          [78, 34],
          [-108, 0],
          [108, 0],
          [-106, -34],
          [106, -34],
          [-108, 42],
          [108, 42],
          [0, 66],
          [0, -80],
          [-142, -14],
          [142, -14],
          [-142, 32],
          [142, 32]
        ];
        const minX = 54;
        const maxX = OG_WIDTH - 54 - cardW;
        const minY = OG_SAFE_ZONES.stageTopY + 14;
        const maxY = OG_SAFE_ZONES.stageBottomY - cardH - 14;
        let cx = Math.max(minX, Math.min(maxX, baseX));
        let cy = Math.max(minY, Math.min(maxY, baseY));
        let bestOverlapArea = Infinity;
        for (const [ox, oy] of offsets) {
          const tx = Math.max(minX, Math.min(maxX, baseX + ox));
          const ty = Math.max(minY, Math.min(maxY, baseY + oy));
          let overlapArea = 0;
          for (const r of placedThumbCards) {
            const ix = Math.max(0, Math.min(tx + cardW + 10, r.x1) - Math.max(tx - 10, r.x0));
            const iy = Math.max(0, Math.min(ty + cardH + 8, r.y1) - Math.max(ty - 8, r.y0));
            overlapArea += ix * iy;
          }
          if (overlapArea === 0) {
            cx = tx;
            cy = ty;
            break;
          }
          if (overlapArea < bestOverlapArea) {
            bestOverlapArea = overlapArea;
            cx = tx;
            cy = ty;
          }
        }
        const rect = { x0: cx, y0: cy, x1: cx + cardW, y1: cy + cardH };
        placedThumbCards.push(rect);
        avoidBoxes.push(rect);
        deferredThumbDraws.push({ sprite, gx, gy, cx, cy, cardW, cardH, rgb: cardRgb });
        // Anchor small pedestal glow directly on the prism floor beneath the pin
        canvas.strokeEllipse(gx, gy, Math.max(9, halfW * fScale * 0.42), Math.max(4, halfW * fScale * 0.16), 1.3, cardRgb[0], cardRgb[1], cardRgb[2], 0.8);
        if (!nodeThumbAnchor) {
          nodeThumbAnchor = [cx + cardW / 2, cy];
        }
      };

      // Render key objects anchored right inside the land prism
      const keyObjs = (entry.keyObjects || []).slice(0, nodes.length <= 4 ? 3 : 2);
      const slotOffsets =
        keyObjs.length <= 1
          ? [[0, 0]]
          : keyObjs.length === 2
          ? [
              [-halfW * 0.42, -halfD * 0.14],
              [halfW * 0.42, halfD * 0.18]
            ]
          : [
              [0, -halfD * 0.36],
              [-halfW * 0.42, halfD * 0.3],
              [halfW * 0.42, halfD * 0.3]
            ];

      let usedLandThumb = false;
      if (keyObjs.length > 0) {
        const objDrawList = keyObjs
          .map((obj, oi) => {
            const [ox, oz] = slotOffsets[oi] || [0, 0];
            return {
              obj,
              oi,
              wx: x + ox,
              wz: z + oz,
              objRgb: oi === 0 ? rgb : REGION_PRISM_PALETTE[(origIdx + oi + 1) % REGION_PRISM_PALETTE.length],
              depth: cam.project(x + ox, height * 0.35, z + oz)[2]
            };
          })
          .sort((a, b) => b.depth - a.depth);

        const targetSpan = keyObjs.length === 1 ? halfW * 1.28 : keyObjs.length === 2 ? halfW * 0.84 : halfW * 0.68;
        const targetH = keyObjs.length === 1 ? height * 0.72 : height * 0.56;

        for (const item of objDrawList) {
          const vox = Array.isArray(item.obj.voxels) ? item.obj.voxels : [];
          const vb = vox.length > 0 ? computeRegionVoxelBounds(vox) : null;
          const thumb = decodedThumbs.get(item.obj.id) || null;

          if (vb) {
            const sx = Math.max(0.2, vb.maxX - vb.minX);
            const sy = Math.max(0.2, vb.maxY - vb.minY);
            const sz = Math.max(0.2, vb.maxZ - vb.minZ);
            const fit = Math.min(targetSpan / Math.max(sx, sz), targetH / sy);
            const midX = (vb.minX + vb.maxX) * 0.5;
            const midZ = (vb.minZ + vb.maxZ) * 0.5;
            const step = vox.length > maxVoxPerObj ? Math.ceil(vox.length / maxVoxPerObj) : 1;
            const sampled = [];
            for (let vi = 0; vi < vox.length; vi += step) {
              const v = vox[vi];
              const px = item.wx + (Number(v.x) - midX) * fit;
              const py = 0.08 + (Number(v.y) - vb.minY) * fit;
              const pz = item.wz + (Number(v.z) - midZ) * fit;
              sampled.push({
                px,
                py,
                pz,
                depth: cam.project(px, py, pz)[2],
                rgb: parseHexRgb(v.color, item.objRgb)
              });
            }
            sampled.sort((a, b) => b.depth - a.depth);
            const cHalf = Math.max(
              targetSpan * 0.045,
              Math.min(targetSpan * 0.14, (targetSpan / Math.max(3.5, Math.cbrt(sampled.length) * 1.6)) * 0.54)
            );
            for (const sv of sampled) {
              drawShaded3dBox(canvas, cam, {
                cx: sv.px,
                cy: sv.py + cHalf,
                cz: sv.pz,
                hx: cHalf,
                hy: cHalf,
                hz: cHalf,
                rgb: sv.rgb,
                alpha: 0.97
              });
            }
          } else if (thumb) {
            queueFloatingThumb(thumb, item.wx, item.wz, targetH, item.objRgb);
          } else if (landFallbackThumb && !usedLandThumb && item.oi === 0) {
            usedLandThumb = true;
            queueFloatingThumb(landFallbackThumb, x, z, height * 0.72, rgb);
          } else {
            drawFaceted3dMonument(canvas, cam, {
              x: item.wx,
              y: 0.06,
              z: item.wz,
              radius: Math.max(0.58, targetSpan * 0.34),
              height: Math.max(1.5, targetH * (item.oi === 0 ? 1 : 0.82)),
              yawRad: 0.45 + origIdx * 0.6 + item.oi * 0.9,
              rgb: item.objRgb,
              variant: origIdx + item.oi
            });
          }
        }
      } else if (landFallbackThumb) {
        queueFloatingThumb(landFallbackThumb, x, z, height * 0.72, rgb);
      } else {
        // Open claimed parcel beacon
        drawFaceted3dMonument(canvas, cam, {
          x,
          y: 0.06,
          z,
          radius: Math.max(0.55, halfW * 0.24),
          height: Math.max(1.6, height * 0.48),
          yawRad: 0.4 + origIdx * 0.5,
          rgb,
          variant: 0
        });
      }

      // Front glowing wireframe edges
      for (const [a, b] of [
        [1, 2],
        [2, 3]
      ]) {
        canvas.drawLine(b2[a][0], b2[a][1], b2[b][0], b2[b][1], 4.2, rgb[0], rgb[1], rgb[2], 0.16);
        canvas.drawLine(b2[a][0], b2[a][1], b2[b][0], b2[b][1], 2.0, rgb[0], rgb[1], rgb[2], 0.92);
        canvas.drawLine(t2[a][0], t2[a][1], t2[b][0], t2[b][1], 1.4, rgb[0], rgb[1], rgb[2], 0.66);
      }
      for (const ci of [1, 2, 3]) {
        canvas.drawLine(b2[ci][0], b2[ci][1], t2[ci][0], t2[ci][1], 1.55, rgb[0], rgb[1], rgb[2], 0.72);
        canvas.fillCircle(t2[ci][0], t2[ci][1], 2.4, 255, 255, 255, 0.85);
      }

      // Record bounding box & clean nameplate showing BOTH the land name and its key object
      const xs = [...b2.map((p) => p[0]), ...t2.map((p) => p[0])];
      const ys = [...b2.map((p) => p[1]), ...t2.map((p) => p[1])];
      avoidBoxes.push({
        x0: Math.min(...xs),
        y0: Math.min(...ys),
        x1: Math.max(...xs),
        y1: Math.max(...ys)
      });
      if (origIdx < 6) {
        const apex = nodeThumbAnchor || cam.project2d(x, height, z);
        const shortLand = truncateCleanText(entry.displayName || entry.parcelId, 22);
        const firstObj = entry.keyObjectTitles?.[0]
          ? truncateCleanText(entry.keyObjectTitles[0], 18)
          : '';
        const plateText = firstObj
          ? `${shortLand} · ${firstObj}`
          : entry.sculptureCount > 0
          ? `${shortLand} · ${entry.sculptureCount} art`
          : `${shortLand} · Open`;
        nameplateQueue.push({
          title: plateText,
          anchorX: apex[0],
          anchorY: apex[1],
          rgb
        });
      }
    }

    // Paint floating cropped 3D thumbnail tiles cleanly above front prism wireframes (back-to-front)
    for (const card of deferredThumbDraws) {
      const [r, g, b] = card.rgb;
      canvas.drawLine(card.gx, card.gy, card.cx + card.cardW / 2, card.cy + card.cardH, 1.8, r, g, b, 0.85);
      canvas.fillCircle(card.gx, card.gy, 3.2, 255, 255, 255, 0.96);
      canvas.fillRoundedRect(card.cx - 2, card.cy + 3, card.cardW + 4, card.cardH + 4, 11, 2, 5, 14, 0.62);
      canvas.fillRoundedRect(card.cx, card.cy, card.cardW, card.cardH, 9, 7, 13, 28, 0.96);
      canvas.drawRgbaSprite(card.sprite, card.cx + 2, card.cy + 2, card.cardW - 4, card.cardH - 4, {
        alpha: 1,
        clipRadius: 7
      });
      canvas.strokeRoundedRect(card.cx, card.cy, card.cardW, card.cardH, 9, 1.8, r, g, b, 0.92);
    }
  } else {
    // No claimed lands in this region yet: draw central glowing beacon inviting creators
    const centerTop = drawFaceted3dMonument(canvas, cam, {
      x: 0,
      y: 0.08,
      z: 0,
      radius: 2.35,
      height: 5.5,
      yawRad: 0.45,
      rgb: accentRgb,
      variant: 0
    });
    nameplateQueue.push({
      title: `${truncateCleanText(spec.name, 22)} · Claim 1st Land`,
      anchorX: centerTop[0],
      anchorY: centerTop[1],
      rgb: accentRgb
    });
  }

  drawNonOverlappingNameplates(canvas, nameplateQueue, {
    minX: OG_SAFE_ZONES.stageLeftX - 10,
    maxX: OG_SAFE_ZONES.stageRightX + 10,
    minY: OG_SAFE_ZONES.stageTopY + 2,
    maxY: OG_SAFE_ZONES.stageBottomY - 6,
    avoidBoxes,
    maxLabelWidth: 300,
    avoidPadX: 10,
    avoidPadY: 8,
    extraSpread: true
  });

  // 6. Organized top header with region title, kind/geography/land count chips & official SPRAY.LAND lockup
  const kindLabel = (spec.areaLabel || formatLocationCategoryBadge(spec.kind)).toUpperCase();
  /** @type {Array<{ text: string, dotRgb?: number[], borderRgb?: number[], fgRgb?: number[] }>} */
  const chips = [
    {
      text: kindLabel,
      dotRgb: [0, 245, 212],
      borderRgb: [0, 245, 212],
      fgRgb: [167, 255, 239]
    }
  ];
  if (spec.subtitle && spec.subtitle.toLowerCase() !== spec.name.toLowerCase()) {
    chips.push({
      text: truncateCleanText(spec.subtitle, 34),
      borderRgb: [148, 163, 184],
      fgRgb: [226, 232, 240]
    });
  }
  if (matched.totalLands > 0) {
    const landWord = matched.totalLands === 1 ? 'LAND' : 'LANDS';
    const artSuffix =
      matched.totalArtworks > 0
        ? ` · ${matched.totalArtworks} 3D ${matched.totalArtworks === 1 ? 'OBJECT' : 'OBJECTS'}`
        : '';
    chips.push({
      text: `${matched.totalLands} ${landWord}${artSuffix}`,
      dotRgb: [255, 209, 102],
      borderRgb: [255, 209, 102],
      fgRgb: [255, 236, 179]
    });
    if (matched.totalLands > shownLands.length) {
      chips.push({
        text: `+${matched.totalLands - shownLands.length} MORE`,
        borderRgb: [192, 132, 252],
        fgRgb: [233, 213, 255]
      });
    }
  } else {
    chips.push({
      text: 'OPEN AREA · CLAIM FIRST LAND',
      dotRgb: [56, 189, 248],
      borderRgb: [56, 189, 248],
      fgRgb: [186, 230, 253]
    });
  }

  drawOrganizedOgHeader(canvas, {
    title: spec.name,
    chips,
    accentRgb
  });

  return encodeCanvasPng(canvas);
}
