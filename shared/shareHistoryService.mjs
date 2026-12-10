/**
 * Cross-device Share Hub "Previously Shared" history service.
 * Works identically on Node SQLite (`chatDb`) and Cloudflare D1 (`d1Adapter`).
 */

export const MAX_SHARE_HISTORY_ITEMS = 18;
export const MAX_SHARE_HISTORY_BATCH = 20;

const VALID_KINDS = new Set(['land', 'sculpture', 'profile', 'snapshot', 'region', 'page']);
const VALID_PLATFORMS = new Set([
  'x',
  'instagram',
  'facebook',
  'whatsapp',
  'telegram',
  'reddit',
  'qr',
  'native',
  'copy'
]);

function makeError(message, statusCode = 400) {
  const err = new Error(message);
  /** @type {any} */ (err).statusCode = statusCode;
  return err;
}

function isMissingTableError(err) {
  return /no such table.*user_share_history/i.test(String(err?.message || ''));
}

function sanitizeSafeHttpUrl(raw = '', { allowRelative = false, maxLen = 1024 } = {}) {
  const clean = String(raw || '').trim();
  if (!clean || clean.length > maxLen) return '';
  if (allowRelative && clean.startsWith('/') && !clean.startsWith('//')) {
    return /[\r\n\0]/.test(clean) ? '' : clean;
  }
  try {
    const parsed = new URL(clean);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString().slice(0, maxLen);
  } catch {
    return '';
  }
}

export function normalizeShareUrlKey(rawUrl = '') {
  const safe = sanitizeSafeHttpUrl(rawUrl);
  if (!safe) return '';
  try {
    const parsed = new URL(safe);
    parsed.searchParams.delete('v');
    return parsed.toString().replace(/\/+$/, '').toLowerCase().slice(0, 512);
  } catch {
    return safe.toLowerCase().slice(0, 512);
  }
}

export function normalizeShareHistoryEntry(raw = {}, nowMs = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const shareUrl = sanitizeSafeHttpUrl(raw.shareUrl || raw.share_url || raw.url || '');
  if (!shareUrl) return null;
  const id = normalizeShareUrlKey(shareUrl);
  if (!id) return null;

  const rawKind = String(raw.kind || 'page').trim().toLowerCase();
  const kind = VALID_KINDS.has(rawKind) ? rawKind : 'page';

  const rawPlatform = String(raw.lastPlatform || raw.last_platform || raw.platform || 'copy')
    .trim()
    .toLowerCase();
  const lastPlatform = VALID_PLATFORMS.has(rawPlatform) ? rawPlatform : 'copy';

  const title =
    String(raw.title || '')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 140) || 'SPRAY.LAND';
  const subtitle = String(raw.subtitle || '')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, 140);
  const previewImageUrl = sanitizeSafeHttpUrl(
    raw.previewImageUrl || raw.preview_image_url || '',
    { allowRelative: true, maxLen: 1024 }
  );
  const parcelId = String(raw.parcelId || raw.parcel_id || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 64);
  const sculptureId = String(raw.sculptureId || raw.sculpture_id || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 96);

  const rawTs = Number(raw.sharedAt ?? raw.shared_at_ms);
  const maxAllowedTs = nowMs + 5 * 60 * 1000;
  const minAllowedTs = 1577836800000; // 2020-01-01T00:00:00Z
  const sharedAt =
    Number.isFinite(rawTs) && rawTs >= minAllowedTs
      ? Math.min(Math.round(rawTs), maxAllowedTs)
      : nowMs;

  const rawCount = Number(raw.shareCount ?? raw.share_count ?? 1);
  const shareCount = Number.isFinite(rawCount)
    ? Math.max(1, Math.min(9999, Math.round(rawCount)))
    : 1;

  return {
    id,
    kind,
    title,
    subtitle,
    shareUrl,
    previewImageUrl,
    parcelId,
    sculptureId,
    lastPlatform,
    sharedAt,
    shareCount
  };
}

function rowToItem(row) {
  if (!row || !row.share_url) return null;
  return {
    id: String(row.url_key || ''),
    kind: VALID_KINDS.has(row.kind) ? row.kind : 'page',
    title: String(row.title || 'SPRAY.LAND'),
    subtitle: String(row.subtitle || ''),
    shareUrl: String(row.share_url || ''),
    previewImageUrl: String(row.preview_image_url || ''),
    parcelId: String(row.parcel_id || ''),
    sculptureId: String(row.sculpture_id || ''),
    lastPlatform: VALID_PLATFORMS.has(row.last_platform) ? row.last_platform : 'copy',
    sharedAt: Number(row.shared_at_ms) || 0,
    shareCount: Math.max(1, Number(row.share_count) || 1)
  };
}

/**
 * List synced Share Hub history for a signed-in user (newest first, max 18).
 * @param {any} db
 * @param {string} userSub
 */
export async function listUserShareHistory(db, userSub) {
  const sub = String(userSub || '').trim();
  if (!db || !sub) return [];
  try {
    const rows = await db.all(
      `SELECT url_key, kind, title, subtitle, share_url, preview_image_url,
              parcel_id, sculpture_id, last_platform, share_count, shared_at_ms
       FROM user_share_history
       WHERE user_sub = ?
       ORDER BY shared_at_ms DESC
       LIMIT ?`,
      [sub, MAX_SHARE_HISTORY_ITEMS]
    );
    return (rows || []).map(rowToItem).filter(Boolean);
  } catch (err) {
    if (isMissingTableError(err)) return [];
    throw err;
  }
}

/**
 * Upsert one or more shared items for a signed-in user and prune past 18 rows.
 * Deduplicates by normalized URL (ignoring cache-bust `?v=`) without double-counting
 * identical timestamps on repeat cross-device syncs.
 * @param {any} db
 * @param {{ userSub?: string, item?: any, items?: any[], nowMs?: number }} [params]
 */
export async function upsertUserShareHistory(
  db,
  { userSub = '', item = null, items = [], nowMs = Date.now() } = {}
) {
  const sub = String(userSub || '').trim();
  if (!sub) throw makeError('Authentication required.', 401);

  const rawList = [
    ...(Array.isArray(items) ? items : []),
    ...(item && typeof item === 'object' ? [item] : [])
  ].slice(0, MAX_SHARE_HISTORY_BATCH);

  const deduped = new Map();
  for (const candidate of rawList) {
    const normalized = normalizeShareHistoryEntry(candidate, nowMs);
    if (!normalized) continue;
    const prev = deduped.get(normalized.id);
    if (!prev || normalized.sharedAt >= prev.sharedAt) {
      deduped.set(normalized.id, {
        ...normalized,
        shareCount: prev
          ? Math.max(prev.shareCount, normalized.shareCount)
          : normalized.shareCount
      });
    }
  }

  let syncedCount = 0;
  for (const entry of deduped.values()) {
    try {
      await db.run(
        `INSERT INTO user_share_history (
           user_sub, url_key, kind, title, subtitle, share_url, preview_image_url,
           parcel_id, sculpture_id, last_platform, share_count, shared_at_ms
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_sub, url_key) DO UPDATE SET
           kind = CASE WHEN excluded.shared_at_ms >= user_share_history.shared_at_ms THEN excluded.kind ELSE user_share_history.kind END,
           title = CASE WHEN excluded.shared_at_ms >= user_share_history.shared_at_ms AND excluded.title != '' THEN excluded.title ELSE user_share_history.title END,
           subtitle = CASE WHEN excluded.shared_at_ms >= user_share_history.shared_at_ms THEN excluded.subtitle ELSE user_share_history.subtitle END,
           share_url = CASE WHEN excluded.shared_at_ms >= user_share_history.shared_at_ms THEN excluded.share_url ELSE user_share_history.share_url END,
           preview_image_url = CASE WHEN excluded.shared_at_ms >= user_share_history.shared_at_ms AND excluded.preview_image_url != '' THEN excluded.preview_image_url ELSE user_share_history.preview_image_url END,
           parcel_id = CASE WHEN excluded.parcel_id != '' THEN excluded.parcel_id ELSE user_share_history.parcel_id END,
           sculpture_id = CASE WHEN excluded.sculpture_id != '' THEN excluded.sculpture_id ELSE user_share_history.sculpture_id END,
           last_platform = CASE WHEN excluded.shared_at_ms >= user_share_history.shared_at_ms THEN excluded.last_platform ELSE user_share_history.last_platform END,
           share_count = CASE
             WHEN excluded.shared_at_ms > user_share_history.shared_at_ms THEN MIN(9999, MAX(user_share_history.share_count + 1, excluded.share_count))
             ELSE MIN(9999, MAX(user_share_history.share_count, excluded.share_count))
           END,
           shared_at_ms = MAX(user_share_history.shared_at_ms, excluded.shared_at_ms)`,
        [
          sub,
          entry.id,
          entry.kind,
          entry.title,
          entry.subtitle,
          entry.shareUrl,
          entry.previewImageUrl,
          entry.parcelId,
          entry.sculptureId,
          entry.lastPlatform,
          entry.shareCount,
          entry.sharedAt
        ]
      );
      syncedCount += 1;
    } catch (err) {
      if (isMissingTableError(err)) {
        return { ok: true, syncedCount: 0, items: [] };
      }
      throw err;
    }
  }

  if (syncedCount > 0) {
    try {
      await db.run(
        `DELETE FROM user_share_history
         WHERE user_sub = ?
           AND url_key NOT IN (
             SELECT url_key FROM user_share_history
             WHERE user_sub = ?
             ORDER BY shared_at_ms DESC
             LIMIT ?
           )`,
        [sub, sub, MAX_SHARE_HISTORY_ITEMS]
      );
    } catch (err) {
      if (!isMissingTableError(err)) throw err;
    }
  }

  const stored = await listUserShareHistory(db, sub);
  return { ok: true, syncedCount, items: stored };
}

/**
 * Remove a single shared item (by `id` / normalized URL) or clear all synced items for a user.
 * @param {any} db
 * @param {{ userSub?: string, id?: string }} [params]
 */
export async function deleteUserShareHistory(db, { userSub = '', id = '' } = {}) {
  const sub = String(userSub || '').trim();
  if (!sub) throw makeError('Authentication required.', 401);
  const cleanId = String(id || '').trim().toLowerCase().slice(0, 512);
  try {
    if (cleanId) {
      const urlKey = normalizeShareUrlKey(cleanId) || cleanId;
      await db.run(
        'DELETE FROM user_share_history WHERE user_sub = ? AND url_key = ?',
        [sub, urlKey]
      );
    } else {
      await db.run('DELETE FROM user_share_history WHERE user_sub = ?', [sub]);
    }
  } catch (err) {
    if (isMissingTableError(err)) {
      return { ok: true, items: [] };
    }
    throw err;
  }
  const remaining = await listUserShareHistory(db, sub);
  return { ok: true, items: remaining };
}
