/**
 * Bookmarked ("Starred") Virtual Lands service.
 * Works identically on Node SQLite (`chatDb`) and Cloudflare D1 (`d1Adapter`).
 * Powers:
 *  - Nearby-land notification "Star" action
 *  - Public profile Starred Lands display & owner bookmark management
 *  - Paired & autonomous AI agent MCP bookmark tools
 */

import { buildParcelShareUrl, resolveLandDisplayName } from './landVolume.mjs';
import { notifyLandStarred } from './notificationService.mjs';
import { normalizeUsername } from './profileRules.mjs';
import { resolveActorAttribution } from './userDisplay.mjs';

export const MAX_STARRED_LANDS = 200;
export const MAX_STAR_NOTE_LENGTH = 160;
const MAX_INLINE_PREVIEW_BYTES = 450000;

const VALID_STAR_SOURCES = new Set(['ui', 'notification', 'agent', 'api', 'profile']);

function makeError(message, statusCode = 400) {
  const err = new Error(message);
  /** @type {any} */ (err).statusCode = statusCode;
  return err;
}

function isMissingTableError(err) {
  return /no such table.*user_starred_lands/i.test(String(err?.message || ''));
}

export function normalizeStarredParcelId(raw = '') {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 64);
}

export function normalizeStarredNote(raw = '') {
  return String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, MAX_STAR_NOTE_LENGTH);
}

export function normalizeStarredSource(raw = 'ui') {
  const clean = String(raw || 'ui').trim().toLowerCase();
  return VALID_STAR_SOURCES.has(clean) ? clean : 'ui';
}

function sanitizePreviewUrl(raw = '') {
  const clean = String(raw || '').trim();
  if (!clean || clean.length > MAX_INLINE_PREVIEW_BYTES) return '';
  if (/^\/api\/media\//i.test(clean) && !/[\r\n\0]/.test(clean)) return clean;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(clean)) return clean;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Reject unsafe URL schemes
  }
  return '';
}

function formatStarredLandRow(row, origin = 'https://spray.land') {
  if (!row || !row.parcel_id) return null;
  const cleanOrigin = String(origin || 'https://spray.land').replace(/\/+$/, '');
  const parcelId = String(row.parcel_id);
  const customName = String(row.custom_name || '').trim();
  const displayName = resolveLandDisplayName(
    { parcelId, customName, geohash: row.geohash || '' },
    { defaultName: parcelId }
  );
  const ownerSub = String(row.owner_sub || row.first_claimant_sub || '').trim();
  const isOwnerAi = ownerSub.startsWith('agent:');
  const attr = ownerSub
    ? resolveActorAttribution(
        {
          id: ownerSub,
          name: row.owner_name || '',
          username: row.owner_username || '',
          userNumber: row.owner_user_number || 0,
          showAgentNames: Number(row.owner_show_agent_names || 0) === 1,
          isAiPlaced: isOwnerAi
        },
        { fallback: '', includeAt: true }
      )
    : null;
  const ogMode = String(row.og_image_mode || 'auto').trim().toLowerCase();
  const rawPreview =
    ogMode === 'custom' && row.og_custom_image_url
      ? row.og_custom_image_url
      : row.sculpture_preview_url || row.og_preview_image_url || row.og_custom_image_url || '';
  const previewImageUrl = sanitizePreviewUrl(rawPreview);
  const url = buildParcelShareUrl({
    origin: cleanOrigin,
    pathname: '/',
    parcelId,
    customName
  });
  const arUrl = `${cleanOrigin}/?parcel=${encodeURIComponent(parcelId)}&view=ar`;

  return {
    parcelId,
    displayName,
    customName,
    description: String(row.curation_note || '').trim(),
    note: String(row.note || '').trim(),
    starredVia: normalizeStarredSource(row.starred_via),
    starredAt: Number(row.starred_at_ms) || 0,
    updatedAt: Number(row.updated_at_ms) || Number(row.starred_at_ms) || 0,
    lat: Number.isFinite(Number(row.center_lat)) ? Number(row.center_lat) : null,
    lng: Number.isFinite(Number(row.center_lng)) ? Number(row.center_lng) : null,
    geohash: String(row.geohash || ''),
    sculptureCount: Math.max(0, Number(row.sculpture_count) || 0),
    frozen: Number(row.freeze_placements || 0) === 1,
    allowPublicAr:
      row.allow_public_ar === undefined || row.allow_public_ar === null
        ? true
        : Number(row.allow_public_ar) !== 0,
    previewImageUrl,
    ownerHandle: attr?.displayHandle || '',
    ownerUsername: String(row.owner_username || '').trim(),
    ownerUserNumber: Number(row.owner_user_number || 0) || 0,
    isOwnerAi,
    url,
    arUrl
  };
}

/**
 * Resolve an optional land parcel row by exact parcel ID to verify existence before bookmarking.
 * @param {any} db
 * @param {string} parcelId
 */
async function ensureParcelExists(db, parcelId) {
  const cleanId = normalizeStarredParcelId(parcelId);
  if (!cleanId) {
    throw makeError('Valid parcelId is required.', 400);
  }
  const row = await db.get('SELECT parcel_id FROM land_parcels WHERE parcel_id = ? LIMIT 1', [
    cleanId
  ]);
  if (!row?.parcel_id) {
    throw makeError(`Land "${cleanId}" was not found.`, 404);
  }
  return String(row.parcel_id);
}

/**
 * List bookmarked ("starred") lands for a given user ID (newest starred first).
 * @param {any} db
 * @param {string} userSub
 * @param {{ origin?: string, limit?: number }} [options]
 */
export async function listUserStarredLands(
  db,
  userSub,
  { origin = 'https://spray.land', limit = MAX_STARRED_LANDS } = {}
) {
  const sub = String(userSub || '').trim();
  if (!db || !sub) return [];
  const safeLimit = Math.max(1, Math.min(MAX_STARRED_LANDS, Number(limit) || MAX_STARRED_LANDS));

  const runQuery = async (includeShowAgentNames) =>
    db.all(
      `SELECT
         usl.parcel_id,
         usl.note,
         usl.starred_via,
         usl.starred_at_ms,
         usl.updated_at_ms,
         lp.geohash,
         lp.center_lat,
         lp.center_lng,
         lp.first_claimant_sub,
         lp.sculpture_count,
         pc.owner_sub,
         pc.custom_name,
         pc.curation_note,
         pc.allow_public_ar,
         ls.freeze_placements,
         ls.og_image_mode,
         CASE WHEN LENGTH(COALESCE(ls.og_custom_image_url, '')) <= ${MAX_INLINE_PREVIEW_BYTES}
              THEN ls.og_custom_image_url ELSE '' END AS og_custom_image_url,
         CASE WHEN LENGTH(COALESCE(ls.og_preview_image_url, '')) <= ${MAX_INLINE_PREVIEW_BYTES}
              THEN ls.og_preview_image_url ELSE '' END AS og_preview_image_url,
         (
           SELECT CASE
             WHEN LENGTH(COALESCE(s.og_preview_url, '')) BETWEEN 1 AND ${MAX_INLINE_PREVIEW_BYTES}
               THEN s.og_preview_url
             WHEN LENGTH(COALESCE(s.preview_data_url, '')) BETWEEN 1 AND ${MAX_INLINE_PREVIEW_BYTES}
               THEN s.preview_data_url
             ELSE ''
           END
           FROM sculptures s
           WHERE s.parcel_id = lp.parcel_id
             AND COALESCE(s.hidden, 0) = 0
             AND (COALESCE(s.og_preview_url, '') != '' OR COALESCE(s.preview_data_url, '') != '')
           ORDER BY s.rowid DESC
           LIMIT 1
         ) AS sculpture_preview_url,
         u.name AS owner_name,
         u.username AS owner_username,
         u.user_number AS owner_user_number,
         ${includeShowAgentNames ? 'COALESCE(u.show_agent_names, 0)' : '0'} AS owner_show_agent_names
       FROM user_starred_lands usl
       INNER JOIN land_parcels lp ON lp.parcel_id = usl.parcel_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
       LEFT JOIN land_settings ls ON ls.parcel_id = lp.parcel_id
       LEFT JOIN users u ON u.id = COALESCE(NULLIF(pc.owner_sub, ''), lp.first_claimant_sub)
       WHERE usl.user_sub = ?
       ORDER BY usl.starred_at_ms DESC, usl.parcel_id ASC
       LIMIT ?`,
      [sub, safeLimit]
    );

  try {
    const rows = await runQuery(true);
    return (rows || []).map((r) => formatStarredLandRow(r, origin)).filter(Boolean);
  } catch (err) {
    const msg = String(err?.message || '');
    if (isMissingTableError(err)) return [];
    if (/no such column.*show_agent_names/i.test(msg)) {
      const rows = await runQuery(false);
      return (rows || []).map((r) => formatStarredLandRow(r, origin)).filter(Boolean);
    }
    throw err;
  }
}

/**
 * List public starred lands for a user identified by @username handle or user ID.
 * Respects `profile_public` when the viewer is not the profile owner.
 * @param {any} db
 * @param {{ identifier?: string, viewerUserId?: string, origin?: string, limit?: number }} [params]
 */
export async function listPublicStarredLandsByHandle(
  db,
  { identifier = '', viewerUserId = '', origin = 'https://spray.land', limit = MAX_STARRED_LANDS } = {}
) {
  const raw = String(identifier || '').trim();
  if (!raw) throw makeError('Profile handle is required.', 400);
  const normalized = normalizeUsername(raw);
  let userRow = null;
  if (normalized) {
    userRow = await db.get(
      'SELECT id, username, profile_public FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1',
      [normalized]
    );
  }
  if (!userRow) {
    userRow = await db.get('SELECT id, username, profile_public FROM users WHERE id = ? LIMIT 1', [
      raw
    ]);
  }
  if (!userRow?.id) {
    throw makeError('Profile not found.', 404);
  }
  const userId = String(userRow.id);
  const isPublic =
    userRow.profile_public === undefined || userRow.profile_public === null
      ? true
      : Number(userRow.profile_public) !== 0;
  const isOwner = Boolean(viewerUserId && String(viewerUserId) === userId);
  if (!isPublic && !isOwner) {
    return {
      ok: true,
      isPrivate: true,
      username: String(userRow.username || ''),
      items: [],
      parcelIds: [],
      count: 0
    };
  }
  const items = await listUserStarredLands(db, userId, { origin, limit });
  return {
    ok: true,
    isPrivate: false,
    username: String(userRow.username || ''),
    items,
    parcelIds: items.map((i) => i.parcelId),
    count: items.length
  };
}

/**
 * Bookmark ("star") a land for a user (idempotent upsert).
 * When `note` is omitted (`undefined`), any existing bookmark note is preserved.
 * @param {any} db
 * @param {{ userSub?: string, parcelId?: string, note?: string, source?: string, nowMs?: number, origin?: string }} [params]
 */
export async function starUserLand(
  db,
  {
    userSub = '',
    parcelId = '',
    note = undefined,
    source = 'ui',
    nowMs = Date.now(),
    origin = 'https://spray.land'
  } = {}
) {
  const sub = String(userSub || '').trim();
  if (!sub) throw makeError('Authentication required.', 401);
  const cleanId = await ensureParcelExists(db, parcelId);
  const hasNote = note !== undefined && note !== null;
  const cleanNote = hasNote ? normalizeStarredNote(note) : '';
  const cleanSource = normalizeStarredSource(source);
  const ts = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();

  let wasAlreadyStarred = false;
  try {
    const existing = await db.get(
      'SELECT parcel_id FROM user_starred_lands WHERE user_sub = ? AND parcel_id = ? LIMIT 1',
      [sub, cleanId]
    );
    wasAlreadyStarred = Boolean(existing);
    if (!existing) {
      const cntRow = await db.get(
        'SELECT COUNT(*) AS cnt FROM user_starred_lands WHERE user_sub = ?',
        [sub]
      );
      if (Number(cntRow?.cnt || 0) >= MAX_STARRED_LANDS) {
        throw makeError(
          `You can star up to ${MAX_STARRED_LANDS} lands. Unstar one before adding another.`,
          400
        );
      }
    }
    await db.run(
      `INSERT INTO user_starred_lands (
         user_sub, parcel_id, note, starred_via, starred_at_ms, updated_at_ms
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_sub, parcel_id) DO UPDATE SET
         note = CASE WHEN ? = 1 THEN excluded.note ELSE user_starred_lands.note END,
         starred_via = excluded.starred_via,
         updated_at_ms = excluded.updated_at_ms`,
      [sub, cleanId, cleanNote, cleanSource, ts, ts, hasNote ? 1 : 0]
    );
  } catch (err) {
    if (isMissingTableError(err)) {
      throw makeError('Starred lands storage is initializing. Please try again shortly.', 503);
    }
    throw err;
  }

  if (!wasAlreadyStarred) {
    await notifyLandStarred(db, {
      parcelId: cleanId,
      actorSub: sub
    }).catch(() => null);
  }

  const items = await listUserStarredLands(db, sub, { origin });
  const item = items.find((entry) => entry.parcelId === cleanId) || null;
  return {
    ok: true,
    starred: true,
    parcelId: cleanId,
    item,
    items,
    parcelIds: items.map((entry) => entry.parcelId),
    count: items.length
  };
}

/**
 * Update the public bookmark note on an already-starred land.
 * @param {any} db
 * @param {{ userSub?: string, parcelId?: string, note?: string, nowMs?: number, origin?: string }} [params]
 */
export async function updateUserStarredLand(
  db,
  { userSub = '', parcelId = '', note = '', nowMs = Date.now(), origin = 'https://spray.land' } = {}
) {
  const sub = String(userSub || '').trim();
  if (!sub) throw makeError('Authentication required.', 401);
  const cleanId = normalizeStarredParcelId(parcelId);
  if (!cleanId) throw makeError('Valid parcelId is required.', 400);
  const cleanNote = normalizeStarredNote(note);
  const ts = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();

  try {
    const existing = await db.get(
      'SELECT parcel_id FROM user_starred_lands WHERE user_sub = ? AND parcel_id = ? LIMIT 1',
      [sub, cleanId]
    );
    if (!existing) {
      throw makeError(`Land "${cleanId}" is not in your starred lands.`, 404);
    }
    await db.run(
      'UPDATE user_starred_lands SET note = ?, updated_at_ms = ? WHERE user_sub = ? AND parcel_id = ?',
      [cleanNote, ts, sub, cleanId]
    );
  } catch (err) {
    if (isMissingTableError(err)) {
      throw makeError('Starred lands storage is initializing. Please try again shortly.', 503);
    }
    throw err;
  }

  const items = await listUserStarredLands(db, sub, { origin });
  const item = items.find((entry) => entry.parcelId === cleanId) || null;
  return {
    ok: true,
    starred: true,
    parcelId: cleanId,
    item,
    items,
    parcelIds: items.map((entry) => entry.parcelId),
    count: items.length
  };
}

/**
 * Remove a land bookmark ("unstar"). Idempotent if the parcel was not starred.
 * @param {any} db
 * @param {{ userSub?: string, parcelId?: string, origin?: string }} [params]
 */
export async function unstarUserLand(
  db,
  { userSub = '', parcelId = '', origin = 'https://spray.land' } = {}
) {
  const sub = String(userSub || '').trim();
  if (!sub) throw makeError('Authentication required.', 401);
  const cleanId = normalizeStarredParcelId(parcelId);
  if (!cleanId) throw makeError('Valid parcelId is required.', 400);

  let removed = false;
  try {
    const existing = await db.get(
      'SELECT parcel_id FROM user_starred_lands WHERE user_sub = ? AND parcel_id = ? LIMIT 1',
      [sub, cleanId]
    );
    removed = Boolean(existing?.parcel_id);
    if (removed) {
      await db.run('DELETE FROM user_starred_lands WHERE user_sub = ? AND parcel_id = ?', [
        sub,
        cleanId
      ]);
    }
  } catch (err) {
    if (isMissingTableError(err)) {
      return { ok: true, starred: false, removed: false, parcelId: cleanId, items: [], parcelIds: [], count: 0 };
    }
    throw err;
  }

  const items = await listUserStarredLands(db, sub, { origin });
  return {
    ok: true,
    starred: false,
    removed,
    parcelId: cleanId,
    items,
    parcelIds: items.map((entry) => entry.parcelId),
    count: items.length
  };
}

/**
 * Replace a user's full starred-lands list in display order (first entry = newest).
 * Unknown parcel IDs are skipped and reported in `missingParcelIds`.
 * @param {any} db
 * @param {{ userSub?: string, items?: Array<string | { parcelId?: string, note?: string }>, source?: string, nowMs?: number, origin?: string }} [params]
 */
export async function replaceUserStarredLands(
  db,
  { userSub = '', items = [], source = 'agent', nowMs = Date.now(), origin = 'https://spray.land' } = {}
) {
  const sub = String(userSub || '').trim();
  if (!sub) throw makeError('Authentication required.', 401);
  if (!Array.isArray(items)) throw makeError('items must be an array.', 400);

  const cleanSource = normalizeStarredSource(source);
  const baseTs = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();
  const deduped = [];
  const seen = new Set();
  for (const raw of items) {
    const parcelId = normalizeStarredParcelId(typeof raw === 'string' ? raw : raw?.parcelId);
    if (!parcelId || seen.has(parcelId)) continue;
    seen.add(parcelId);
    deduped.push({
      parcelId,
      note: typeof raw === 'string' ? '' : normalizeStarredNote(raw?.note || '')
    });
    if (deduped.length >= MAX_STARRED_LANDS) break;
  }

  const valid = [];
  const missingParcelIds = [];
  for (const entry of deduped) {
    const row = await db.get('SELECT parcel_id FROM land_parcels WHERE parcel_id = ? LIMIT 1', [
      entry.parcelId
    ]);
    if (row?.parcel_id) valid.push(entry);
    else missingParcelIds.push(entry.parcelId);
  }

  try {
    await db.run('DELETE FROM user_starred_lands WHERE user_sub = ?', [sub]);
    for (let i = 0; i < valid.length; i += 1) {
      const entry = valid[i];
      const ts = baseTs - i; // Preserve caller ordering under starred_at_ms DESC
      await db.run(
        `INSERT INTO user_starred_lands (
           user_sub, parcel_id, note, starred_via, starred_at_ms, updated_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?)`,
        [sub, entry.parcelId, entry.note, cleanSource, ts, baseTs]
      );
    }
  } catch (err) {
    if (isMissingTableError(err)) {
      throw makeError('Starred lands storage is initializing. Please try again shortly.', 503);
    }
    throw err;
  }

  const stored = await listUserStarredLands(db, sub, { origin });
  return {
    ok: true,
    items: stored,
    parcelIds: stored.map((entry) => entry.parcelId),
    count: stored.length,
    missingParcelIds
  };
}
