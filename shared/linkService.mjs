// @ts-check
/**
 * SPRAY.LAND Framework Primitive 3.2 — Link Service.
 * Lives on surfaces or shapes of Land or Sculpture (Object).
 * Bidirectional (pull / send / bidirectional), Media / Old-Medium Link type with
 * platform-generated low-res preview (R2 MEDIA_BUCKET, max 512px, <= 150 KB, HTTPS allowlist
 * + MIME checks), Hidden Links, and creator/app-defined fullResPolicy.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { sanitizeAndValidateText } from './textGuard.mjs';
import { McpServiceError, normalizeParcelId } from './mcp/helpers.mjs';
import { generateFrameworkId, resolveActorLandRole } from './frameworkPermissions.mjs';

export const LINK_TYPES = Object.freeze([
  'land',
  'sculpture',
  'web',
  'media',
  'old_medium',
  'app',
  'transport'
]);

export const LINK_DIRECTIONS = Object.freeze(['pull', 'send', 'bidirectional']);

export const LINK_FULL_RES_POLICIES = Object.freeze([
  'creator_url',
  'linked_app',
  'on_land_unlock'
]);

export const LINK_PREVIEW_MAX_BYTES = 150 * 1024; // 150 KB cap (Decision A2)
export const LINK_PREVIEW_MAX_DIMENSION_PX = 512; // 512px max width/height (Decision A2)
export const LINK_ALLOWED_MEDIA_MIMES = Object.freeze([
  'image/webp',
  'image/jpeg',
  'image/png',
  'image/gif'
]);

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|172\.(1[6-9]|2\d|3[01])\.|.*\.local$|.*\.internal$)/i;

const DATA_URL_PREVIEW_RE = /^data:(image\/(?:webp|jpeg|jpg|png|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

function parseJsonSafe(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Validates external URLs for Links with strict HTTPS allowlisting and SSRF/private-host blocking.
 * @param {string} rawUrl
 * @param {{ allowEmpty?: boolean }} [opts]
 */
export function validateSafeLinkUrl(rawUrl, { allowEmpty = false } = {}) {
  const clean = String(rawUrl || '').trim();
  if (!clean) {
    if (allowEmpty) return '';
    throw new McpServiceError('A valid https:// targetUrl is required.', 400);
  }
  if (clean.length > 1024) {
    throw new McpServiceError('Link URL exceeds 1024 character limit.', 400);
  }
  let parsed;
  try {
    parsed = new URL(clean);
  } catch {
    throw new McpServiceError('Invalid URL format.', 400);
  }
  if (parsed.protocol !== 'https:') {
    throw new McpServiceError(
      `Only https:// URLs are permitted on Links (received "${parsed.protocol}").`,
      400
    );
  }
  if (parsed.username || parsed.password) {
    throw new McpServiceError('Link URLs must not embed credentials.', 400);
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || !host.includes('.') || PRIVATE_HOST_RE.test(host)) {
    throw new McpServiceError('Private, local, or non-routable hosts are not allowed on Links.', 400);
  }
  return parsed.toString();
}

/**
 * Validates a low-res preview data URL against MIME allowlist & 150 KB byte limit.
 */
export function validateLinkPreviewDataUrl(dataUrl) {
  const raw = String(dataUrl || '').trim();
  if (!raw) return null;
  const match = raw.match(DATA_URL_PREVIEW_RE);
  if (!match) {
    throw new McpServiceError(
      `Low-res preview must be a base64 data URL with MIME in: ${LINK_ALLOWED_MEDIA_MIMES.join(', ')}.`,
      400
    );
  }
  const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const cleanB64 = match[2].replace(/\s+/g, '');
  const approxBytes = Math.floor((cleanB64.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > LINK_PREVIEW_MAX_BYTES) {
    throw new McpServiceError(
      `Low-res Link preview exceeds the ${Math.round(LINK_PREVIEW_MAX_BYTES / 1024)} KB size cap.`,
      400
    );
  }
  return { mime, approxBytes, dataUrl: raw };
}

/**
 * Validates and normalizes surface/shape attachment metadata on a Land or Sculpture.
 */
export function normalizeSurfaceAttachment(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const allowedFaces = ['north', 'south', 'east', 'west', 'top', 'bottom', 'front', 'back', 'surface'];
  const faceRaw = String(src.face || 'surface').trim().toLowerCase();
  const face = allowedFaces.includes(faceRaw) ? faceRaw : 'surface';
  const clamp = (v, min, max, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    face,
    shapeAnchor: String(src.shapeAnchor || src.shape_anchor || 'bounds').trim().slice(0, 40),
    localOffset: {
      x: clamp(src.localOffset?.x ?? src.x, -50, 50, 0),
      y: clamp(src.localOffset?.y ?? src.y, -50, 50, 0),
      z: clamp(src.localOffset?.z ?? src.z, -50, 50, 0)
    },
    normal: {
      x: clamp(src.normal?.x, -1, 1, 0),
      y: clamp(src.normal?.y, -1, 1, 0),
      z: clamp(src.normal?.z, -1, 1, 1)
    },
    uv: {
      u: clamp(src.uv?.u, 0, 1, 0.5),
      v: clamp(src.uv?.v, 0, 1, 0.5)
    }
  };
}

export function serializeLinkRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    parcelId: row.parcel_id,
    sculptureId: row.sculpture_id || '',
    entityType: row.entity_type || 'land',
    linkType: row.link_type || 'web',
    direction: row.direction || 'bidirectional',
    title: row.title,
    description: row.description || '',
    targetUrl: row.target_url || '',
    targetParcelId: row.target_parcel_id || '',
    targetSculptureId: row.target_sculpture_id || '',
    surfaceAttachment: parseJsonSafe(row.surface_attachment_json, {}),
    isHidden: Boolean(row.is_hidden),
    unlockTriggerId: row.unlock_trigger_id || '',
    media: {
      mimeType: row.media_mime_type || '',
      byteLength: Number(row.media_byte_length || 0),
      previewUrl: row.preview_url || '',
      previewR2Key: row.preview_r2_key || '',
      previewWidth: Number(row.preview_width || 0),
      previewHeight: Number(row.preview_height || 0),
      previewStatus: row.preview_status || 'none',
      fullResPolicy: row.full_res_policy || 'creator_url',
      fullResUrl: row.full_res_url || ''
    },
    enabled: Boolean(row.enabled),
    createdBySub: row.created_by_sub || '',
    createdByRole: row.created_by_role || 'landholder',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Validates Link creation payload before direct insert or proposal queueing.
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{ parcelId: string, input?: Record<string, any> }} params
 */
export async function validateLinkInput(db, { parcelId, input = /** @type {Record<string, any>} */ ({}) }) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const linkType = String(input.linkType ?? input.link_type ?? 'web')
    .trim()
    .toLowerCase();
  if (!LINK_TYPES.includes(linkType)) {
    throw new McpServiceError(
      `Invalid linkType "${linkType}". Allowed: ${LINK_TYPES.join(', ')}.`,
      400
    );
  }

  const direction = String(input.direction ?? 'bidirectional')
    .trim()
    .toLowerCase();
  if (!LINK_DIRECTIONS.includes(direction)) {
    throw new McpServiceError(
      `Invalid direction "${direction}". Allowed: ${LINK_DIRECTIONS.join(', ')}.`,
      400
    );
  }

  const titleCheck = sanitizeAndValidateText(input.title, {
    fieldLabel: 'Link title',
    minLen: 2,
    maxLen: 80,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!titleCheck.ok) {
    throw new McpServiceError(titleCheck.error, 400, {
      policyViolation: Boolean(titleCheck.policyViolation)
    });
  }

  let description = '';
  if (input.description !== undefined && String(input.description || '').trim()) {
    const descCheck = sanitizeAndValidateText(input.description, {
      fieldLabel: 'Link description',
      minLen: 1,
      maxLen: 320,
      singleLine: false,
      allowEmpty: true,
      allowUrls: false
    });
    if (!descCheck.ok) {
      throw new McpServiceError(descCheck.error, 400, {
        policyViolation: Boolean(descCheck.policyViolation)
      });
    }
    description = descCheck.value;
  }

  const sculptureId = String(input.sculptureId ?? input.sculpture_id ?? '').trim();
  let entityType = 'land';
  if (sculptureId) {
    const scRow = await db
      .get('SELECT id, parcel_id FROM sculptures WHERE id = ? AND hidden = 0', [sculptureId])
      .catch(() => null);
    if (!scRow || normalizeParcelId(scRow.parcel_id) !== cleanParcelId) {
      throw new McpServiceError(
        `Sculpture ${sculptureId} was not found on Land ${cleanParcelId}.`,
        404
      );
    }
    entityType = 'sculpture';
  }

  const targetParcelId = normalizeParcelId(input.targetParcelId ?? input.target_parcel_id ?? '');
  const targetSculptureId = String(input.targetSculptureId ?? input.target_sculpture_id ?? '').trim();
  const isInternalTarget = linkType === 'land' || linkType === 'sculpture' || linkType === 'transport';

  const targetUrl = validateSafeLinkUrl(input.targetUrl ?? input.target_url ?? '', {
    allowEmpty: isInternalTarget
  });
  if (isInternalTarget && !targetParcelId && !targetSculptureId && !targetUrl) {
    throw new McpServiceError(
      `Links of type "${linkType}" require targetParcelId, targetSculptureId, or targetUrl.`,
      400
    );
  }

  const fullResPolicyRaw = String(input.fullResPolicy ?? input.full_res_policy ?? 'creator_url')
    .trim()
    .toLowerCase();
  if (!LINK_FULL_RES_POLICIES.includes(fullResPolicyRaw)) {
    throw new McpServiceError(
      `Invalid fullResPolicy "${fullResPolicyRaw}". Allowed: ${LINK_FULL_RES_POLICIES.join(', ')}.`,
      400
    );
  }
  const fullResUrl = validateSafeLinkUrl(input.fullResUrl ?? input.full_res_url ?? '', {
    allowEmpty: true
  });

  const previewDataUrl = String(input.previewDataUrl ?? input.preview_data_url ?? '').trim();
  let previewInfo = null;
  if (previewDataUrl) {
    previewInfo = validateLinkPreviewDataUrl(previewDataUrl);
  }

  const previewWidth = Math.min(
    LINK_PREVIEW_MAX_DIMENSION_PX,
    Math.max(0, Math.floor(Number(input.previewWidth ?? input.preview_width ?? 0)))
  );
  const previewHeight = Math.min(
    LINK_PREVIEW_MAX_DIMENSION_PX,
    Math.max(0, Math.floor(Number(input.previewHeight ?? input.preview_height ?? 0)))
  );
  if (
    Number(input.previewWidth ?? 0) > LINK_PREVIEW_MAX_DIMENSION_PX ||
    Number(input.previewHeight ?? 0) > LINK_PREVIEW_MAX_DIMENSION_PX
  ) {
    throw new McpServiceError(
      `Low-res preview dimensions must not exceed ${LINK_PREVIEW_MAX_DIMENSION_PX}px.`,
      400
    );
  }

  const mediaMimeType =
    previewInfo?.mime ||
    String(input.mediaMimeType ?? input.media_mime_type ?? '')
      .trim()
      .toLowerCase();
  if (mediaMimeType && !LINK_ALLOWED_MEDIA_MIMES.includes(mediaMimeType)) {
    throw new McpServiceError(
      `Unsupported media MIME "${mediaMimeType}". Allowed: ${LINK_ALLOWED_MEDIA_MIMES.join(', ')}.`,
      400
    );
  }

  const surfaceAttachment = normalizeSurfaceAttachment(
    input.surfaceAttachment ?? input.surface_attachment
  );
  const isHidden = Boolean(input.isHidden ?? input.is_hidden ?? false);
  const unlockTriggerId = String(input.unlockTriggerId ?? input.unlock_trigger_id ?? '').trim();

  return {
    parcelId: cleanParcelId,
    sculptureId,
    entityType,
    linkType,
    direction,
    title: titleCheck.value,
    description,
    targetUrl,
    targetParcelId,
    targetSculptureId,
    surfaceAttachment,
    surfaceAttachmentJson: JSON.stringify(surfaceAttachment),
    isHidden,
    unlockTriggerId,
    mediaMimeType,
    mediaByteLength: previewInfo?.approxBytes || 0,
    previewDataUrl: previewInfo?.dataUrl || '',
    previewWidth,
    previewHeight,
    fullResPolicy: fullResPolicyRaw,
    fullResUrl: fullResUrl || targetUrl
  };
}

/**
 * Inserts a Link record directly, offloading any low-res media preview to R2 MEDIA_BUCKET when available.
 */
export async function insertLinkRecord(
  db,
  {
    validated,
    createdBySub,
    createdByRole = 'landholder',
    creatorSignature = '',
    offloadPreviewFn = null
  }
) {
  const id = generateFrameworkId('lnk');
  const now = new Date().toISOString();

  let previewUrl = '';
  let previewR2Key = '';
  let mediaByteLength = validated.mediaByteLength || 0;
  let mediaMimeType = validated.mediaMimeType || '';
  let previewStatus =
    validated.linkType === 'media' || validated.linkType === 'old_medium' ? 'pending' : 'none';

  if (validated.previewDataUrl) {
    if (typeof offloadPreviewFn === 'function') {
      const stored = await offloadPreviewFn({
        dataUrl: validated.previewDataUrl,
        linkId: id
      });
      previewUrl = stored?.url || validated.previewDataUrl;
      previewR2Key = stored?.key || '';
      mediaByteLength = Number(stored?.bytes || mediaByteLength);
      mediaMimeType = stored?.mimeType || mediaMimeType;
      previewStatus = 'ready';
    } else {
      previewUrl = validated.previewDataUrl;
      previewStatus = 'ready';
    }
  }

  await db.run(
    `INSERT INTO entity_links (
      id, parcel_id, sculpture_id, entity_type, link_type, direction, title, description,
      target_url, target_parcel_id, target_sculpture_id, surface_attachment_json,
      is_hidden, unlock_trigger_id, media_mime_type, media_byte_length,
      preview_url, preview_r2_key, preview_width, preview_height, preview_status,
      full_res_policy, full_res_url, enabled, created_by_sub, created_by_role,
      creator_signature, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    [
      id,
      validated.parcelId,
      validated.sculptureId,
      validated.entityType,
      validated.linkType,
      validated.direction,
      validated.title,
      validated.description,
      validated.targetUrl,
      validated.targetParcelId,
      validated.targetSculptureId,
      validated.surfaceAttachmentJson,
      validated.isHidden ? 1 : 0,
      validated.unlockTriggerId,
      mediaMimeType,
      mediaByteLength,
      previewUrl,
      previewR2Key,
      validated.previewWidth,
      validated.previewHeight,
      previewStatus,
      validated.fullResPolicy,
      validated.fullResUrl,
      createdBySub,
      createdByRole,
      creatorSignature,
      now,
      now
    ]
  );

  const row = await db.get('SELECT * FROM entity_links WHERE id = ?', [id]);
  return serializeLinkRow(row);
}

/**
 * Lists Links attached to a Land or Sculpture, hiding Hidden Links unless authorized or unlocked.
 */
export async function listLinks(
  db,
  {
    parcelId,
    sculptureId = '',
    user = null,
    signerAddress = '',
    isAgentRequest = false,
    pairing = null,
    includeHidden = false,
    unlockedTriggerIds = []
  }
) {
  const roleCtx = await resolveActorLandRole(db, {
    parcelId,
    user,
    signerAddress,
    isAgentRequest,
    pairing
  });
  const canSeeHidden =
    Boolean(includeHidden) && (roleCtx.isLandholderPreDao || roleCtx.isDaoMember);
  const unlockedSet = new Set((unlockedTriggerIds || []).map((x) => String(x || '').trim()));

  const cleanSculptureId = String(sculptureId || '').trim();
  const rows = cleanSculptureId
    ? await db.all(
        'SELECT * FROM entity_links WHERE parcel_id = ? AND sculpture_id = ? AND enabled = 1 ORDER BY created_at DESC',
        [roleCtx.parcel.parcelId, cleanSculptureId]
      )
    : await db.all(
        'SELECT * FROM entity_links WHERE parcel_id = ? AND enabled = 1 ORDER BY created_at DESC',
        [roleCtx.parcel.parcelId]
      );

  const links = [];
  let hiddenCount = 0;

  for (const row of rows || []) {
    if (row.is_hidden) {
      const unlocked = Boolean(row.unlock_trigger_id && unlockedSet.has(row.unlock_trigger_id));
      if (!canSeeHidden && !unlocked) {
        hiddenCount += 1;
        continue;
      }
    }
    links.push(serializeLinkRow(row));
  }

  return {
    parcelId: roleCtx.parcel.parcelId,
    role: roleCtx.role,
    links,
    hiddenCount,
    totalVisible: links.length
  };
}

/**
 * Soft-disables a Link directly (used by pre-DAO Landholder or executed DAO proposal).
 */
export async function disableLinkRecord(db, { linkId }) {
  const cleanId = String(linkId || '').trim();
  const existing = await db.get('SELECT * FROM entity_links WHERE id = ? AND enabled = 1', [cleanId]);
  if (!existing) {
    throw new McpServiceError('Link not found.', 404);
  }
  const now = new Date().toISOString();
  await db.run('UPDATE entity_links SET enabled = 0, updated_at = ? WHERE id = ?', [now, cleanId]);
  return { deleted: true, linkId: cleanId, parcelId: existing.parcel_id };
}

/**
 * Merges a partial Link update payload onto an existing `entity_links` DB row before validation.
 * Preserves existing fields (including surfaceAttachment sub-keys & explicit fullResUrl) when omitted,
 * clears `unlockTriggerId` if the Link is un-hidden, and allows replacing or removing low-res previews.
 *
 * @param {Record<string, any>} existing
 * @param {Record<string, any>} [patch]
 */
export function mergeLinkPatchInput(existing, patch = {}) {
  const src = patch && typeof patch === 'object' ? patch : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(src, key) && src[key] !== undefined;
  const pick = (camel, snake, fallback) =>
    has(camel) ? src[camel] : has(snake) ? src[snake] : fallback;

  const isHidden = Boolean(pick('isHidden', 'is_hidden', Boolean(existing.is_hidden)));
  const rawUnlockTriggerId = pick('unlockTriggerId', 'unlock_trigger_id', existing.unlock_trigger_id || '');
  const unlockTriggerId = isHidden ? String(rawUnlockTriggerId || '').trim() : '';

  const existingSurface = parseJsonSafe(existing.surface_attachment_json, {});
  const patchSurface = pick('surfaceAttachment', 'surface_attachment', null);
  const surfaceAttachment =
    patchSurface && typeof patchSurface === 'object'
      ? { ...existingSurface, ...patchSurface }
      : existingSurface;

  const targetUrl = pick('targetUrl', 'target_url', existing.target_url || '');
  const targetUrlChanged =
    String(targetUrl || '').trim() !== String(existing.target_url || '').trim();
  const existingHadExplicitFullRes =
    Boolean(existing.full_res_url) &&
    String(existing.full_res_url) !== String(existing.target_url || '');
  const fullResUrl =
    has('fullResUrl') || has('full_res_url')
      ? pick('fullResUrl', 'full_res_url', '')
      : existingHadExplicitFullRes || !targetUrlChanged
        ? existing.full_res_url || ''
        : '';

  const previewDataUrl = String(pick('previewDataUrl', 'preview_data_url', '') || '').trim();
  const removePreview = Boolean(pick('removePreview', 'remove_preview', false)) && !previewDataUrl;

  let previewWidth = Number(existing.preview_width || 0);
  let previewHeight = Number(existing.preview_height || 0);
  let mediaMimeType = existing.media_mime_type || '';
  if (previewDataUrl) {
    previewWidth = Number(pick('previewWidth', 'preview_width', 0));
    previewHeight = Number(pick('previewHeight', 'preview_height', 0));
    mediaMimeType = String(pick('mediaMimeType', 'media_mime_type', '') || '');
  } else if (removePreview) {
    previewWidth = 0;
    previewHeight = 0;
    mediaMimeType = '';
  }

  return {
    sculptureId: pick('sculptureId', 'sculpture_id', existing.sculpture_id || ''),
    linkType: pick('linkType', 'link_type', existing.link_type || 'web'),
    direction: pick('direction', 'direction', existing.direction || 'bidirectional'),
    title: pick('title', 'title', existing.title || ''),
    description: pick('description', 'description', existing.description || ''),
    targetUrl,
    targetParcelId: pick('targetParcelId', 'target_parcel_id', existing.target_parcel_id || ''),
    targetSculptureId: pick(
      'targetSculptureId',
      'target_sculpture_id',
      existing.target_sculpture_id || ''
    ),
    surfaceAttachment,
    isHidden,
    unlockTriggerId,
    fullResPolicy: pick('fullResPolicy', 'full_res_policy', existing.full_res_policy || 'creator_url'),
    fullResUrl,
    previewDataUrl,
    previewWidth,
    previewHeight,
    mediaMimeType
  };
}

/**
 * Updates an active Link record in place. Preserves existing R2/inline media preview metadata
 * unless a new `previewDataUrl` is supplied or `removePreview` is explicitly true.
 *
 * @param {import('./types.d.ts').DbAdapter} db
 * @param {{
 *   linkId: string,
 *   validated: Record<string, any>,
 *   existingRow?: Record<string, any> | null,
 *   removePreview?: boolean,
 *   offloadPreviewFn?: ((opts: { dataUrl: string, linkId: string }) => Promise<any>) | null
 * }} params
 */
export async function updateLinkRecord(
  db,
  { linkId, validated, existingRow = null, removePreview = false, offloadPreviewFn = null }
) {
  const cleanId = String(linkId || '').trim();
  const existing =
    existingRow ||
    (await db.get('SELECT * FROM entity_links WHERE id = ? AND enabled = 1', [cleanId]));
  if (!existing) {
    throw new McpServiceError('Link not found.', 404);
  }

  const now = new Date().toISOString();
  const isMediaType = validated.linkType === 'media' || validated.linkType === 'old_medium';

  let previewUrl = existing.preview_url || '';
  let previewR2Key = existing.preview_r2_key || '';
  let mediaByteLength = Number(existing.media_byte_length || 0);
  let mediaMimeType = existing.media_mime_type || '';
  let previewWidth = Number(existing.preview_width || 0);
  let previewHeight = Number(existing.preview_height || 0);
  let previewStatus = previewUrl
    ? existing.preview_status || 'ready'
    : isMediaType
      ? 'pending'
      : 'none';

  if (validated.previewDataUrl) {
    mediaByteLength = Number(validated.mediaByteLength || 0);
    mediaMimeType = validated.mediaMimeType || '';
    previewWidth = Number(validated.previewWidth || 0);
    previewHeight = Number(validated.previewHeight || 0);
    if (typeof offloadPreviewFn === 'function') {
      const stored = await offloadPreviewFn({
        dataUrl: validated.previewDataUrl,
        linkId: cleanId
      });
      previewUrl = stored?.url || validated.previewDataUrl;
      previewR2Key = stored?.key || '';
      mediaByteLength = Number(stored?.bytes || mediaByteLength);
      mediaMimeType = stored?.mimeType || mediaMimeType;
      previewStatus = 'ready';
    } else {
      previewUrl = validated.previewDataUrl;
      previewR2Key = '';
      previewStatus = 'ready';
    }
  } else if (removePreview) {
    previewUrl = '';
    previewR2Key = '';
    mediaByteLength = 0;
    mediaMimeType = '';
    previewWidth = 0;
    previewHeight = 0;
    previewStatus = isMediaType ? 'pending' : 'none';
  }

  await db.run(
    `UPDATE entity_links
     SET sculpture_id = ?,
         entity_type = ?,
         link_type = ?,
         direction = ?,
         title = ?,
         description = ?,
         target_url = ?,
         target_parcel_id = ?,
         target_sculpture_id = ?,
         surface_attachment_json = ?,
         is_hidden = ?,
         unlock_trigger_id = ?,
         media_mime_type = ?,
         media_byte_length = ?,
         preview_url = ?,
         preview_r2_key = ?,
         preview_width = ?,
         preview_height = ?,
         preview_status = ?,
         full_res_policy = ?,
         full_res_url = ?,
         updated_at = ?
     WHERE id = ? AND enabled = 1`,
    [
      validated.sculptureId,
      validated.entityType,
      validated.linkType,
      validated.direction,
      validated.title,
      validated.description,
      validated.targetUrl,
      validated.targetParcelId,
      validated.targetSculptureId,
      validated.surfaceAttachmentJson,
      validated.isHidden ? 1 : 0,
      validated.unlockTriggerId,
      mediaMimeType,
      mediaByteLength,
      previewUrl,
      previewR2Key,
      previewWidth,
      previewHeight,
      previewStatus,
      validated.fullResPolicy,
      validated.fullResUrl,
      now,
      cleanId
    ]
  );

  const updated = await db.get('SELECT * FROM entity_links WHERE id = ?', [cleanId]);
  return serializeLinkRow(updated);
}
