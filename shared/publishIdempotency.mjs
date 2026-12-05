// @ts-check
/**
 * Shared Publish Idempotency Store (`X-Idempotency-Key`) for Mobile & Land Art Publishing.
 *
 * Pure ESM (zero Node-only built-ins) — runs identically on Express (SQLite) and Cloudflare Workers (D1).
 *
 * Guarantees:
 * 1. If a user's mobile connection drops mid-publish AFTER the server finishes minting the NFT,
 *    retrying with the same `X-Idempotency-Key` immediately replays the saved 201 receipt
 *    (`X-Idempotency-Replayed: true`) with ZERO double-minting, ZERO duplicate-content errors,
 *    and ZERO extra relayer quota consumption.
 * 2. If two identical requests arrive concurrently while the first is still minting, the second
 *    receives a clean `409 PUBLISH_IN_PROGRESS` so it never mints a duplicate NFT and can replay
 *    once the first completes.
 * 3. If the first request fails validation/fit/PoL/RPC before completing, its `in_progress` lock
 *    is aborted cleanly so the user can retry immediately.
 */

export const IDEMPOTENCY_HEADER = 'X-Idempotency-Key';
export const IDEMPOTENCY_REPLAY_HEADER = 'X-Idempotency-Replayed';
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const IDEMPOTENCY_IN_PROGRESS_STALE_MS = 90 * 1000; // 90 seconds

/**
 * Extracts and validates a client-supplied idempotency key from request headers or JSON body.
 * Accepts both Express `req.headers` objects and Fetch API `Request.headers` instances.
 *
 * @param {any} req
 * @param {any} [body]
 * @returns {string}
 */
export function extractPublishIdempotencyKey(req, body = null) {
  let raw = '';
  if (req?.headers) {
    if (typeof req.headers.get === 'function') {
      raw =
        req.headers.get('x-idempotency-key') ||
        req.headers.get('idempotency-key') ||
        '';
    } else if (typeof req.headers === 'object') {
      raw =
        req.headers['x-idempotency-key'] ||
        req.headers['X-Idempotency-Key'] ||
        req.headers['idempotency-key'] ||
        req.headers['Idempotency-Key'] ||
        '';
    }
  }
  if (!raw && body && typeof body === 'object' && body.idempotencyKey) {
    raw = String(body.idempotencyKey);
  }
  const clean = String(raw || '').trim();
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(clean)) {
    return '';
  }
  return clean;
}

function getRunChanges(res) {
  if (!res || typeof res !== 'object') return 0;
  if (typeof res.changes === 'number') return res.changes;
  if (typeof res.meta?.changes === 'number') return res.meta.changes;
  return 0;
}

function parseCompletedRow(row, nowMs) {
  if (!row || row.status !== 'completed') return null;
  const expiresMs = Date.parse(String(row.expires_at || ''));
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return null;
  if (!row.response_json) return null;
  try {
    const payload = JSON.parse(String(row.response_json));
    if (!payload || typeof payload !== 'object') return null;
    return {
      status: Number(row.response_status || 201),
      payload,
      sculptureId: String(row.sculpture_id || '')
    };
  } catch {
    return null;
  }
}

function isRowActivelyInProgress(row, nowMs) {
  if (!row || row.status !== 'in_progress') return false;
  const updatedMs = Date.parse(String(row.updated_at || row.created_at || ''));
  if (!Number.isFinite(updatedMs)) return false;
  return nowMs - updatedMs < IDEMPOTENCY_IN_PROGRESS_STALE_MS;
}

/**
 * Checks whether `(userSub, idempotencyKey)` already completed (replay) or is currently in-flight,
 * and otherwise atomically reserves an `in_progress` lock for this request.
 *
 * Gracefully returns `{ active: false }` if no valid key is provided or if the table has not
 * yet been migrated in a rolling D1 deployment.
 *
 * @param {any} db
 * @param {{ userSub: string, idempotencyKey: string, nowMs?: number }} opts
 */
export async function beginPublishIdempotency(
  db,
  { userSub, idempotencyKey, nowMs = Date.now() }
) {
  const cleanUser = String(userSub || '').trim();
  const cleanKey = String(idempotencyKey || '').trim();
  if (!db || !cleanUser || !cleanKey) {
    return { active: false };
  }

  let existing = null;
  try {
    existing = await db.get(
      `SELECT user_sub, idempotency_key, status, sculpture_id, response_status, response_json,
              created_at, updated_at, expires_at
       FROM publish_idempotency_keys
       WHERE user_sub = ? AND idempotency_key = ?`,
      [cleanUser, cleanKey]
    );
  } catch {
    // Graceful degradation if migration hasn't run yet on a rolling deployment
    return { active: false };
  }

  const completed = parseCompletedRow(existing, nowMs);
  if (completed) {
    return {
      active: true,
      replay: true,
      status: completed.status,
      payload: completed.payload,
      sculptureId: completed.sculptureId,
      userSub: cleanUser,
      idempotencyKey: cleanKey
    };
  }

  if (isRowActivelyInProgress(existing, nowMs)) {
    return {
      active: true,
      inProgress: true,
      retryAfterSec: 4,
      userSub: cleanUser,
      idempotencyKey: cleanKey
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const staleBeforeIso = new Date(nowMs - IDEMPOTENCY_IN_PROGRESS_STALE_MS).toISOString();
  const expiresIso = new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString();

  // Clear expired completed rows or stale abandoned in_progress rows before reserving
  if (existing) {
    await db
      .run(
        `DELETE FROM publish_idempotency_keys
         WHERE user_sub = ? AND idempotency_key = ?
           AND (expires_at <= ? OR (status = 'in_progress' AND updated_at <= ?))`,
        [cleanUser, cleanKey, nowIso, staleBeforeIso]
      )
      .catch(() => {});
  }

  let insertRes;
  try {
    insertRes = await db.run(
      `INSERT OR IGNORE INTO publish_idempotency_keys (
         user_sub, idempotency_key, status, sculpture_id, response_status, response_json,
         created_at, updated_at, expires_at
       ) VALUES (?, ?, 'in_progress', '', 0, '', ?, ?, ?)`,
      [cleanUser, cleanKey, nowIso, nowIso, expiresIso]
    );
  } catch {
    return { active: false };
  }

  if (getRunChanges(insertRes) === 0) {
    // Another concurrent request won the atomic insert race; re-check its status
    const racer = await db
      .get(
        `SELECT user_sub, idempotency_key, status, sculpture_id, response_status, response_json,
                created_at, updated_at, expires_at
         FROM publish_idempotency_keys
         WHERE user_sub = ? AND idempotency_key = ?`,
        [cleanUser, cleanKey]
      )
      .catch(() => null);
    const racedCompleted = parseCompletedRow(racer, nowMs);
    if (racedCompleted) {
      return {
        active: true,
        replay: true,
        status: racedCompleted.status,
        payload: racedCompleted.payload,
        sculptureId: racedCompleted.sculptureId,
        userSub: cleanUser,
        idempotencyKey: cleanKey
      };
    }
    return {
      active: true,
      inProgress: true,
      retryAfterSec: 4,
      userSub: cleanUser,
      idempotencyKey: cleanKey
    };
  }

  return {
    active: true,
    reserved: true,
    userSub: cleanUser,
    idempotencyKey: cleanKey
  };
}

/**
 * Persists the final publish receipt under `(userSub, idempotencyKey)` so dropped-connection
 * retries replay the exact minted art response for 24 hours.
 *
 * @param {any} db
 * @param {any} handle
 * @param {{ sculptureId?: string, status?: number, payload: any, nowMs?: number }} result
 */
export async function completePublishIdempotency(
  db,
  handle,
  { sculptureId = '', status = 201, payload, nowMs = Date.now() }
) {
  if (!db || !handle?.reserved || !handle.userSub || !handle.idempotencyKey || !payload) {
    return;
  }
  const nowIso = new Date(nowMs).toISOString();
  const expiresIso = new Date(nowMs + IDEMPOTENCY_TTL_MS).toISOString();
  let serialized = '';
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return;
  }
  await db
    .run(
      `UPDATE publish_idempotency_keys
       SET status = 'completed',
           sculpture_id = ?,
           response_status = ?,
           response_json = ?,
           updated_at = ?,
           expires_at = ?
       WHERE user_sub = ? AND idempotency_key = ?`,
      [
        String(sculptureId || ''),
        Number(status || 201),
        serialized,
        nowIso,
        expiresIso,
        handle.userSub,
        handle.idempotencyKey
      ]
    )
    .catch(() => {});
}

/**
 * Releases an `in_progress` reservation when a publish attempt fails before persisting so the
 * user can retry immediately. Never deletes an already-completed receipt.
 *
 * @param {any} db
 * @param {any} handle
 */
export async function abortPublishIdempotency(db, handle) {
  if (!db || !handle?.reserved || !handle.userSub || !handle.idempotencyKey) return;
  await db
    .run(
      `DELETE FROM publish_idempotency_keys
       WHERE user_sub = ? AND idempotency_key = ? AND status = 'in_progress'`,
      [handle.userSub, handle.idempotencyKey]
    )
    .catch(() => {});
}

/**
 * Prunes expired idempotency receipts cleanly (called during scheduled maintenance).
 *
 * @param {any} db
 * @param {number} [nowMs]
 */
export async function pruneExpiredPublishIdempotencyKeys(db, nowMs = Date.now()) {
  if (!db) return;
  const nowIso = new Date(nowMs).toISOString();
  await db
    .run('DELETE FROM publish_idempotency_keys WHERE expires_at <= ?', [nowIso])
    .catch(() => {});
}
