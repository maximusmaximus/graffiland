// @ts-check
/**
 * SPRAY.LAND Agentic Land, Object & Activity Intelligence Service.
 *
 * Provides privacy-safe (k-anonymized, zero PII) visitor, dwell-time, social,
 * AR tracking-health, object-engagement, and activity/trigger/portal analytics
 * plus collision-checked smart placement recommendations for AI agents and humans.
 *
 * Zero Node-only built-ins — runs identically on Cloudflare Workers (D1) and Node Express (SQLite).
 */
import { decodeGeohashBounds, encodeGeohash, haversineMeters } from '../server/services/pol.mjs';
import { LAND_VOLUME_LIMITS } from './constants.mjs';
import {
  buildDefaultVolumeFromBounds,
  footprintsOverlap,
  resolveLandDisplayName,
  validateAndNormalizeLandVolume
} from './landVolume.mjs';
import { MAX_IN_PERSON_VIEW_DISTANCE_M } from './landViewService.mjs';
import { McpServiceError, normalizeParcelId } from './mcp/helpers.mjs';

export const LAND_ENGAGEMENT_HEARTBEAT_CLAMP_MS = 20000;
export const LAND_ENGAGEMENT_SESSION_CAP_MS = 30 * 60 * 1000;
export const LIVE_OCCUPANCY_WINDOW_MS = 5 * 60 * 1000;
export const K_ANONYMITY_MIN_VISITORS = 3;
export const PUBLIC_MAX_LIMIT = 25;
export const AUTHENTICATED_MAX_LIMIT = 100;
export const PUBLIC_MAX_RECOMMENDATIONS = 10;
export const AUTHENTICATED_MAX_RECOMMENDATIONS = 25;

export const VALID_VISIT_MODES = Object.freeze(['irl_ar', 'web_3d', 'web_2d', 'vehicle_ar']);
export const VALID_ENTRY_SOURCES = Object.freeze([
  'map',
  'share_link',
  'search',
  'nearby_alert',
  'portal',
  'gallery',
  'direct',
  'agent_link',
  'ar_walkin'
]);
export const VALID_ENTITY_TYPES = Object.freeze([
  'sculpture',
  'activity',
  'trigger',
  'link',
  'quest',
  'key_object'
]);
export const VALID_ENTITY_EVENT_KINDS = Object.freeze([
  'view',
  'interact',
  'complete',
  'dropoff',
  'click',
  'snapshot'
]);

const DWELL_BUCKET_DEFS = Object.freeze([
  { key: 'b0_10', min: 0, max: 10 },
  { key: 'b10_30', min: 10, max: 30 },
  { key: 'b30_60', min: 30, max: 60 },
  { key: 'b60_180', min: 60, max: 180 },
  { key: 'b180_600', min: 180, max: 600 },
  { key: 'b600_plus', min: 600, max: 1800 }
]);

const _analyticsTablesChecked = new WeakSet();

function parseJsonSafe(raw, fallback = {}) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function round1(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 10) / 10;
}

function round2(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v)) return 0;
  return Math.round(v * 100) / 100;
}

function clamp(n, min, max) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function satScore(value, scale) {
  const v = Math.max(0, Number(value || 0));
  if (v <= 0 || scale <= 0) return 0;
  return 1 - Math.exp(-v / scale);
}

/**
 * Deterministic, pure-JS 128-bit hex hash (zero Node crypto dependency).
 * Used to hash visitor/actor identifiers before persistence so zero PII is ever stored.
 * @param {string} raw
 * @returns {string}
 */
export function hashPrivacyKey(raw = '') {
  const s = `spray-analytics-v1:${String(raw || 'anon').slice(0, 256)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i * 3), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c ^ (i & 0xff)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((c << 3) + i), 0x27d4eb2d) >>> 0;
  }
  return (
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0') +
    h4.toString(16).padStart(8, '0')
  );
}

/**
 * Maps an active-last-5-minutes visitor count into a k-anonymity-safe occupancy band.
 * Never reveals whether an exact single person is standing on a parcel.
 * @param {number} activeVisitors5m
 * @returns {'none' | 'quiet' | 'active' | 'crowded'}
 */
export function classifyLiveOccupancyBand(activeVisitors5m = 0) {
  const n = Math.max(0, Number(activeVisitors5m || 0));
  if (n <= 0) return 'none';
  if (n <= 2) return 'quiet';
  if (n <= 7) return 'active';
  return 'crowded';
}

/**
 * Classifies 14-day AR tracking drift events in a coarse geohash_6 cell.
 * @param {number} driftEvents14d
 * @returns {'low' | 'moderate' | 'high'}
 */
export function classifyDriftRiskLevel(driftEvents14d = 0) {
  const n = Math.max(0, Number(driftEvents14d || 0));
  if (n >= 10) return 'high';
  if (n >= 3) return 'moderate';
  return 'low';
}

function getDwellBucketKey(dwellSec) {
  const s = Math.max(0, Number(dwellSec || 0));
  for (const b of DWELL_BUCKET_DEFS) {
    if (s < b.max) return b.key;
  }
  return 'b600_plus';
}

/**
 * Estimates a percentile (e.g., 0.5 for median, 0.75 for p75) from dwell histogram buckets.
 * @param {Record<string, number>} buckets
 * @param {number} q
 */
export function estimatePercentileFromBuckets(buckets = {}, q = 0.5) {
  let total = 0;
  for (const b of DWELL_BUCKET_DEFS) {
    total += Math.max(0, Number(buckets?.[b.key] || 0));
  }
  if (total <= 0) return 0;
  const target = total * clamp(q, 0, 1);
  let cumulative = 0;
  for (const b of DWELL_BUCKET_DEFS) {
    const cnt = Math.max(0, Number(buckets?.[b.key] || 0));
    if (cnt <= 0) continue;
    if (cumulative + cnt >= target) {
      const frac = (target - cumulative) / cnt;
      return round1(b.min + frac * (b.max - b.min));
    }
    cumulative += cnt;
  }
  return 600;
}

function computePercentileFromSortedNumbers(sorted, q = 0.5) {
  if (!sorted.length) return 0;
  const idx = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return round1(sorted[lo]);
  const frac = idx - lo;
  return round1(sorted[lo] * (1 - frac) + sorted[hi] * frac);
}

function windowToDurationMs(windowStr = '30d') {
  const w = String(windowStr || '30d').trim().toLowerCase();
  if (w === '24h' || w === '1d') return 24 * 60 * 60 * 1000;
  if (w === '7d') return 7 * 24 * 60 * 60 * 1000;
  if (w === '30d') return 30 * 24 * 60 * 60 * 1000;
  if (w === 'all') return null;
  return 30 * 24 * 60 * 60 * 1000;
}

function normalizeWindowName(windowStr = '30d') {
  const w = String(windowStr || '30d').trim().toLowerCase();
  if (w === '24h' || w === '1d') return '24h';
  if (w === '7d') return '7d';
  if (w === 'all') return 'all';
  return '30d';
}

/**
 * Determines whether a REST analytics request qualifies for the authenticated/paired tier
 * (higher limits + full breakdowns) vs the anonymous public tier (compact limits).
 * @param {any} db
 * @param {{ callerUser?: any, pairingCode?: string }} [opts]
 * @returns {Promise<boolean>}
 */
export async function resolveAnalyticsAuthTier(db, { callerUser = null, pairingCode = '' } = {}) {
  if (callerUser && (callerUser.id || callerUser.sub || callerUser.wallet_address)) {
    return true;
  }
  const cleanCode = String(pairingCode || '').trim();
  if (!db || !cleanCode) return false;
  try {
    const row = await db.get(
      `SELECT code, status, expires_at FROM mcp_pairings WHERE code = ? LIMIT 1`,
      [cleanCode]
    );
    if (!row || row.status !== 'connected') return false;
    if (row.expires_at && Date.parse(row.expires_at) < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensures the 4 engagement analytics tables exist (idempotent, WeakSet-cached).
 * Safe on both Node SQLite and Cloudflare D1.
 * @param {any} db
 */
export async function ensureLandAnalyticsTables(db) {
  if (!db || _analyticsTablesChecked.has(db)) return;
  try {
    await db.run(
      `CREATE TABLE IF NOT EXISTS land_visit_sessions (
        session_id TEXT NOT NULL,
        parcel_id TEXT NOT NULL,
        visitor_key_hash TEXT NOT NULL,
        visit_mode TEXT NOT NULL DEFAULT 'web_3d',
        entry_source TEXT NOT NULL DEFAULT 'direct',
        pol_verified INTEGER NOT NULL DEFAULT 0,
        active_dwell_ms INTEGER NOT NULL DEFAULT 0,
        interaction_count INTEGER NOT NULL DEFAULT 0,
        started_at_ms INTEGER NOT NULL,
        last_heartbeat_at_ms INTEGER NOT NULL,
        PRIMARY KEY (session_id, parcel_id)
      )`
    );
    await db.run(
      `CREATE TABLE IF NOT EXISTS land_engagement_stats (
        parcel_id TEXT PRIMARY KEY,
        total_visits_all INTEGER NOT NULL DEFAULT 0,
        irl_visits_all INTEGER NOT NULL DEFAULT 0,
        web_visits_all INTEGER NOT NULL DEFAULT 0,
        total_dwell_sec REAL NOT NULL DEFAULT 0,
        irl_dwell_sec REAL NOT NULL DEFAULT 0,
        web_dwell_sec REAL NOT NULL DEFAULT 0,
        bounced_visits INTEGER NOT NULL DEFAULT 0,
        engaged_visits INTEGER NOT NULL DEFAULT 0,
        dwell_buckets_json TEXT NOT NULL DEFAULT '{}',
        hourly_visits_json TEXT NOT NULL DEFAULT '{}',
        entry_sources_json TEXT NOT NULL DEFAULT '{}',
        last_visit_at_ms INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`
    );
    await db.run(
      `CREATE TABLE IF NOT EXISTS entity_engagement_stats (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        parcel_id TEXT NOT NULL DEFAULT '',
        views_all INTEGER NOT NULL DEFAULT 0,
        interactions_all INTEGER NOT NULL DEFAULT 0,
        completions_all INTEGER NOT NULL DEFAULT 0,
        clicks_all INTEGER NOT NULL DEFAULT 0,
        snapshots_all INTEGER NOT NULL DEFAULT 0,
        total_dwell_sec REAL NOT NULL DEFAULT 0,
        total_completion_sec REAL NOT NULL DEFAULT 0,
        total_load_ms REAL NOT NULL DEFAULT 0,
        load_samples INTEGER NOT NULL DEFAULT 0,
        drop_off_json TEXT NOT NULL DEFAULT '{}',
        meta_json TEXT NOT NULL DEFAULT '{}',
        last_active_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id)
      )`
    );
    await db.run(
      `CREATE TABLE IF NOT EXISTS entity_engagement_actors (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        actor_key_hash TEXT NOT NULL,
        last_seen_at_ms INTEGER NOT NULL,
        PRIMARY KEY (entity_type, entity_id, actor_key_hash)
      )`
    );
    _analyticsTablesChecked.add(db);
  } catch {
    // Gracefully fallback on read-only DBs
  }
}

async function resolveParcelAnchor(db, parcelId) {
  const cleanId = normalizeParcelId(parcelId);
  if (!cleanId) return null;
  const [lp, lv, sc] = await Promise.all([
    db.get('SELECT parcel_id, geohash, center_lat, center_lng FROM land_parcels WHERE parcel_id = ?', [cleanId]).catch(() => null),
    db.get('SELECT parcel_id, center_lat, center_lng, width_meters, depth_meters FROM land_volumes WHERE parcel_id = ?', [cleanId]).catch(() => null),
    db.get('SELECT parcel_id, geohash, lat, lng FROM sculptures WHERE parcel_id = ? AND hidden = 0 LIMIT 1', [cleanId]).catch(() => null)
  ]);
  if (!lp && !lv && !sc) return null;
  const geohash = String(lp?.geohash || sc?.geohash || cleanId.replace(/^GLAND-/, '').toLowerCase());
  const bounds = geohash ? decodeGeohashBounds(geohash) : null;
  const centerLat = Number(lv?.center_lat ?? lp?.center_lat ?? sc?.lat ?? bounds?.center?.[0]);
  const centerLng = Number(lv?.center_lng ?? lp?.center_lng ?? sc?.lng ?? bounds?.center?.[1]);
  const widthM = Number(lv?.width_meters || 14);
  const depthM = Number(lv?.depth_meters || 14);
  const maxIrlDistM = Math.max(
    MAX_IN_PERSON_VIEW_DISTANCE_M,
    Math.hypot(widthM / 2, depthM / 2) + 40
  );
  return {
    parcelId: cleanId,
    geohash,
    centerLat: Number.isFinite(centerLat) ? centerLat : null,
    centerLng: Number.isFinite(centerLng) ? centerLng : null,
    maxIrlDistM
  };
}

/**
 * Records a visibility-gated dwell-time & interaction heartbeat for a Virtual Land visit.
 * Enforces per-heartbeat clamping (<= 20s), session AFK cap (<= 30m), PoL proximity verification
 * for `irl_ar`, and hashes visitor keys so zero PII is ever persisted.
 *
 * @param {any} db
 * @param {{
 *   parcelId?: string,
 *   sessionId?: string,
 *   visitorKey?: string,
 *   visitMode?: string,
 *   entrySource?: string,
 *   deltaMs?: number,
 *   interactionsDelta?: number,
 *   lat?: number | string | null,
 *   lng?: number | string | null,
 *   verifiedInPerson?: boolean,
 *   nowMs?: number
 * }} [params]
 */
export async function recordLandEngagementHeartbeat(
  db,
  {
    parcelId = '',
    sessionId = '',
    visitorKey = '',
    visitMode = 'web_3d',
    entrySource = 'direct',
    deltaMs = 0,
    interactionsDelta = 0,
    lat = null,
    lng = null,
    verifiedInPerson = false,
    nowMs = Date.now()
  } = {}
) {
  const cleanParcel = normalizeParcelId(parcelId);
  if (!cleanParcel) throw new McpServiceError('parcelId is required.', 400);

  const cleanSession = String(sessionId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 72);
  if (cleanSession.length < 4) {
    throw new McpServiceError('sessionId (at least 4 chars) is required.', 400);
  }

  await ensureLandAnalyticsTables(db);
  const anchor = await resolveParcelAnchor(db, cleanParcel);
  if (!anchor) {
    throw new McpServiceError(`Virtual Land "${cleanParcel}" not found.`, 404);
  }

  const requestedMode = VALID_VISIT_MODES.includes(String(visitMode || '').toLowerCase())
    ? String(visitMode).toLowerCase()
    : 'web_3d';
  const cleanSource = VALID_ENTRY_SOURCES.includes(String(entrySource || '').toLowerCase())
    ? String(entrySource).toLowerCase()
    : 'direct';

  let polVerified = 0;
  let effectiveMode = requestedMode;
  let downgradedReason = '';

  if (requestedMode === 'irl_ar' || requestedMode === 'vehicle_ar') {
    if (verifiedInPerson) {
      polVerified = requestedMode === 'irl_ar' ? 1 : 0;
    } else {
      const nLat = Number(lat);
      const nLng = Number(lng);
      const hasCoords =
        lat !== null &&
        lat !== undefined &&
        lat !== '' &&
        lng !== null &&
        lng !== undefined &&
        lng !== '' &&
        Number.isFinite(nLat) &&
        Number.isFinite(nLng);
      if (hasCoords && anchor.centerLat !== null && anchor.centerLng !== null) {
        const distM = haversineMeters(nLat, nLng, anchor.centerLat, anchor.centerLng);
        if (distM <= anchor.maxIrlDistM) {
          polVerified = requestedMode === 'irl_ar' ? 1 : 0;
        } else if (requestedMode === 'irl_ar') {
          effectiveMode = 'web_3d';
          downgradedReason = 'outside_irl_proximity';
        }
      } else if (requestedMode === 'irl_ar') {
        effectiveMode = 'web_3d';
        downgradedReason = 'missing_irl_gps';
      }
    }
  }

  const clampedDeltaMs = Math.round(clamp(Number(deltaMs || 0), 0, LAND_ENGAGEMENT_HEARTBEAT_CLAMP_MS));
  const clampedInteractions = Math.round(clamp(Number(interactionsDelta || 0), 0, 50));
  const visitorKeyHash = hashPrivacyKey(visitorKey || `sess:${cleanSession}`);
  const safeNowMs = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();
  const nowIso = new Date(safeNowMs).toISOString();

  const existingSession = await db
    .get(
      'SELECT * FROM land_visit_sessions WHERE session_id = ? AND parcel_id = ?',
      [cleanSession, cleanParcel]
    )
    .catch(() => null);

  const prevDwellMs = Number(existingSession?.active_dwell_ms || 0);
  const prevInteractions = Number(existingSession?.interaction_count || 0);
  const prevPolVerified = Number(existingSession?.pol_verified || 0) === 1;
  const remainingCapMs = Math.max(0, LAND_ENGAGEMENT_SESSION_CAP_MS - prevDwellMs);
  const appliedDeltaMs = Math.min(clampedDeltaMs, remainingCapMs);
  const newDwellMs = prevDwellMs + appliedDeltaMs;
  const newInteractions = prevInteractions + clampedInteractions;
  const finalPolVerified = prevPolVerified || polVerified === 1 ? 1 : 0;
  const finalMode = finalPolVerified === 1 ? 'irl_ar' : effectiveMode;
  const capped = clampedDeltaMs > 0 && appliedDeltaMs < clampedDeltaMs;

  if (!existingSession) {
    await db.run(
      `INSERT INTO land_visit_sessions (
        session_id, parcel_id, visitor_key_hash, visit_mode, entry_source,
        pol_verified, active_dwell_ms, interaction_count, started_at_ms, last_heartbeat_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        cleanSession,
        cleanParcel,
        visitorKeyHash,
        finalMode,
        cleanSource,
        finalPolVerified,
        newDwellMs,
        newInteractions,
        safeNowMs,
        safeNowMs
      ]
    );
  } else {
    await db.run(
      `UPDATE land_visit_sessions
       SET visit_mode = ?,
           pol_verified = ?,
           active_dwell_ms = ?,
           interaction_count = ?,
           last_heartbeat_at_ms = ?
       WHERE session_id = ? AND parcel_id = ?`,
      [
        finalMode,
        finalPolVerified,
        newDwellMs,
        newInteractions,
        safeNowMs,
        cleanSession,
        cleanParcel
      ]
    );
  }

  // Update per-parcel rollup row
  const statRow = await db
    .get('SELECT * FROM land_engagement_stats WHERE parcel_id = ?', [cleanParcel])
    .catch(() => null);

  const buckets = parseJsonSafe(statRow?.dwell_buckets_json, {});
  const hourly = parseJsonSafe(statRow?.hourly_visits_json, {});
  const sources = parseJsonSafe(statRow?.entry_sources_json, {});

  let totalVisitsAll = Number(statRow?.total_visits_all || 0);
  let irlVisitsAll = Number(statRow?.irl_visits_all || 0);
  let webVisitsAll = Number(statRow?.web_visits_all || 0);
  let totalDwellSec = Number(statRow?.total_dwell_sec || 0);
  let irlDwellSec = Number(statRow?.irl_dwell_sec || 0);
  let webDwellSec = Number(statRow?.web_dwell_sec || 0);
  let bouncedVisits = Number(statRow?.bounced_visits || 0);
  let engagedVisits = Number(statRow?.engaged_visits || 0);

  const prevDwellSec = prevDwellMs / 1000;
  const newDwellSec = newDwellMs / 1000;
  const deltaSec = appliedDeltaMs / 1000;

  const wasEngaged = prevDwellSec >= 30 || (prevInteractions >= 2 && prevDwellSec >= 15);
  const isEngaged = newDwellSec >= 30 || (newInteractions >= 2 && newDwellSec >= 15);
  const wasBounced = prevDwellSec < 10;
  const isBounced = newDwellSec < 10;

  if (!existingSession) {
    totalVisitsAll += 1;
    if (finalPolVerified === 1) irlVisitsAll += 1;
    else webVisitsAll += 1;
    if (isBounced) bouncedVisits += 1;
    if (isEngaged) engagedVisits += 1;

    const bKey = getDwellBucketKey(newDwellSec);
    buckets[bKey] = Number(buckets[bKey] || 0) + 1;

    const utcHour = String(new Date(safeNowMs).getUTCHours());
    hourly[utcHour] = Number(hourly[utcHour] || 0) + 1;

    sources[cleanSource] = Number(sources[cleanSource] || 0) + 1;
  } else {
    if (!prevPolVerified && finalPolVerified === 1) {
      irlVisitsAll += 1;
      webVisitsAll = Math.max(0, webVisitsAll - 1);
      irlDwellSec += prevDwellSec;
      webDwellSec = Math.max(0, webDwellSec - prevDwellSec);
    }
    if (wasBounced && !isBounced) {
      bouncedVisits = Math.max(0, bouncedVisits - 1);
    }
    if (!wasEngaged && isEngaged) {
      engagedVisits += 1;
    }
    const oldBucket = getDwellBucketKey(prevDwellSec);
    const newBucket = getDwellBucketKey(newDwellSec);
    if (oldBucket !== newBucket) {
      buckets[oldBucket] = Math.max(0, Number(buckets[oldBucket] || 0) - 1);
      buckets[newBucket] = Number(buckets[newBucket] || 0) + 1;
    }
  }

  totalDwellSec = round2(totalDwellSec + deltaSec);
  if (finalPolVerified === 1) {
    irlDwellSec = round2(irlDwellSec + deltaSec);
  } else {
    webDwellSec = round2(webDwellSec + deltaSec);
  }

  await db.run(
    `INSERT INTO land_engagement_stats (
      parcel_id, total_visits_all, irl_visits_all, web_visits_all,
      total_dwell_sec, irl_dwell_sec, web_dwell_sec,
      bounced_visits, engaged_visits, dwell_buckets_json,
      hourly_visits_json, entry_sources_json, last_visit_at_ms, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(parcel_id) DO UPDATE SET
      total_visits_all = excluded.total_visits_all,
      irl_visits_all = excluded.irl_visits_all,
      web_visits_all = excluded.web_visits_all,
      total_dwell_sec = excluded.total_dwell_sec,
      irl_dwell_sec = excluded.irl_dwell_sec,
      web_dwell_sec = excluded.web_dwell_sec,
      bounced_visits = excluded.bounced_visits,
      engaged_visits = excluded.engaged_visits,
      dwell_buckets_json = excluded.dwell_buckets_json,
      hourly_visits_json = excluded.hourly_visits_json,
      entry_sources_json = excluded.entry_sources_json,
      last_visit_at_ms = excluded.last_visit_at_ms,
      updated_at = excluded.updated_at`,
    [
      cleanParcel,
      totalVisitsAll,
      irlVisitsAll,
      webVisitsAll,
      totalDwellSec,
      irlDwellSec,
      webDwellSec,
      bouncedVisits,
      engagedVisits,
      JSON.stringify(buckets),
      JSON.stringify(hourly),
      JSON.stringify(sources),
      safeNowMs,
      nowIso
    ]
  );

  return {
    ok: true,
    parcelId: cleanParcel,
    sessionId: cleanSession,
    visitMode: finalMode,
    polVerified: finalPolVerified === 1,
    downgradedReason,
    appliedDeltaMs,
    sessionDwellSec: round1(newDwellSec),
    isNewSession: !existingSession,
    capped
  };
}

/**
 * Records an engagement event for an individual 3D object, activity, trigger, link/portal,
 * quest, or physical consensus key (with privacy-hashed unique actor deduplication).
 *
 * @param {any} db
 * @param {{
 *   entityType?: string,
 *   entityId?: string,
 *   parcelId?: string,
 *   actorKey?: string,
 *   eventKind?: string,
 *   dwellDeltaSec?: number,
 *   completionSec?: number,
 *   loadTimeMs?: number,
 *   dropOffStep?: string | number | null,
 *   targetParcelId?: string,
 *   nowMs?: number
 * }} [params]
 */
export async function recordEntityEngagement(
  db,
  {
    entityType = '',
    entityId = '',
    parcelId = '',
    actorKey = '',
    eventKind = 'view',
    dwellDeltaSec = 0,
    completionSec = 0,
    loadTimeMs = 0,
    dropOffStep = null,
    targetParcelId = '',
    nowMs = Date.now()
  } = {}
) {
  const cleanType = String(entityType || '').trim().toLowerCase();
  if (!VALID_ENTITY_TYPES.includes(cleanType)) {
    throw new McpServiceError(
      `Invalid entityType "${entityType}". Expected one of: ${VALID_ENTITY_TYPES.join(', ')}.`,
      400
    );
  }
  const cleanId = String(entityId || '').trim().slice(0, 120);
  if (!cleanId) {
    throw new McpServiceError('entityId is required.', 400);
  }
  const cleanKind = VALID_ENTITY_EVENT_KINDS.includes(String(eventKind || '').toLowerCase())
    ? String(eventKind).toLowerCase()
    : 'view';
  const cleanParcel = parcelId ? normalizeParcelId(parcelId) : '';
  const cleanTargetParcel = targetParcelId ? normalizeParcelId(targetParcelId) : '';

  const safeDwell = round2(clamp(Number(dwellDeltaSec || 0), 0, 600));
  const safeCompletionSec = round2(clamp(Number(completionSec || 0), 0, 7200));
  const safeLoadMs = round1(clamp(Number(loadTimeMs || 0), 0, 60000));
  const safeNowMs = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();
  const nowIso = new Date(safeNowMs).toISOString();

  await ensureLandAnalyticsTables(db);

  if (actorKey) {
    const actorHash = hashPrivacyKey(actorKey);
    await db
      .run(
        `INSERT INTO entity_engagement_actors (entity_type, entity_id, actor_key_hash, last_seen_at_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(entity_type, entity_id, actor_key_hash)
         DO UPDATE SET last_seen_at_ms = excluded.last_seen_at_ms`,
        [cleanType, cleanId, actorHash, safeNowMs]
      )
      .catch(() => {});
  }

  const existing = await db
    .get('SELECT * FROM entity_engagement_stats WHERE entity_type = ? AND entity_id = ?', [
      cleanType,
      cleanId
    ])
    .catch(() => null);

  const dropOffMap = parseJsonSafe(existing?.drop_off_json, {});
  if (dropOffStep !== null && dropOffStep !== undefined && String(dropOffStep).trim() !== '') {
    const stepKey = String(dropOffStep).trim().slice(0, 40);
    dropOffMap[stepKey] = Number(dropOffMap[stepKey] || 0) + 1;
  }

  const meta = parseJsonSafe(existing?.meta_json, {});
  if (cleanTargetParcel && (cleanKind === 'click' || cleanKind === 'interact')) {
    const targets = meta.targetParcelCounts && typeof meta.targetParcelCounts === 'object'
      ? meta.targetParcelCounts
      : {};
    targets[cleanTargetParcel] = Number(targets[cleanTargetParcel] || 0) + 1;
    meta.targetParcelCounts = targets;
  }

  const viewsInc = cleanKind === 'view' ? 1 : 0;
  const interactionsInc = cleanKind === 'interact' ? 1 : 0;
  const completionsInc = cleanKind === 'complete' ? 1 : 0;
  const clicksInc = cleanKind === 'click' ? 1 : 0;
  const snapshotsInc = cleanKind === 'snapshot' ? 1 : 0;
  const loadSamplesInc = safeLoadMs > 0 ? 1 : 0;

  await db.run(
    `INSERT INTO entity_engagement_stats (
      entity_type, entity_id, parcel_id,
      views_all, interactions_all, completions_all, clicks_all, snapshots_all,
      total_dwell_sec, total_completion_sec, total_load_ms, load_samples,
      drop_off_json, meta_json, last_active_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(entity_type, entity_id) DO UPDATE SET
      parcel_id = COALESCE(NULLIF(excluded.parcel_id, ''), entity_engagement_stats.parcel_id),
      views_all = entity_engagement_stats.views_all + excluded.views_all,
      interactions_all = entity_engagement_stats.interactions_all + excluded.interactions_all,
      completions_all = entity_engagement_stats.completions_all + excluded.completions_all,
      clicks_all = entity_engagement_stats.clicks_all + excluded.clicks_all,
      snapshots_all = entity_engagement_stats.snapshots_all + excluded.snapshots_all,
      total_dwell_sec = entity_engagement_stats.total_dwell_sec + excluded.total_dwell_sec,
      total_completion_sec = entity_engagement_stats.total_completion_sec + excluded.total_completion_sec,
      total_load_ms = entity_engagement_stats.total_load_ms + excluded.total_load_ms,
      load_samples = entity_engagement_stats.load_samples + excluded.load_samples,
      drop_off_json = excluded.drop_off_json,
      meta_json = excluded.meta_json,
      last_active_at = excluded.last_active_at,
      updated_at = excluded.updated_at`,
    [
      cleanType,
      cleanId,
      cleanParcel,
      viewsInc,
      interactionsInc,
      completionsInc,
      clicksInc,
      snapshotsInc,
      safeDwell,
      safeCompletionSec,
      safeLoadMs,
      loadSamplesInc,
      JSON.stringify(dropOffMap),
      JSON.stringify(meta),
      nowIso,
      nowIso
    ]
  );

  return {
    ok: true,
    entityType: cleanType,
    entityId: cleanId,
    parcelId: cleanParcel || existing?.parcel_id || '',
    eventKind: cleanKind
  };
}

/**
 * Computes transparent 0–100 popularityScore + sub-score breakdown for a land.
 */
function computePopularityScore({
  irlVisitors = 0,
  irlVisits = 0,
  uniqueVisitors = 0,
  avgDwellSec = 0,
  totalDwellSec = 0,
  starCount = 0,
  shareCount = 0,
  snapshotCount = 0,
  chat7d = 0,
  activityPlays = 0,
  triggerFires = 0,
  questCompletions = 0,
  sculptureCount = 0,
  visits7d = 0
}) {
  const irlTraffic = round1(
    30 * (0.65 * satScore(irlVisitors, 12) + 0.35 * satScore(irlVisits, 25))
  );
  const dwell = round1(
    25 * (0.55 * satScore(avgDwellSec, 90) + 0.45 * satScore(totalDwellSec, 1800))
  );
  const social = round1(
    20 *
      (0.35 * satScore(starCount, 12) +
        0.25 * satScore(shareCount, 10) +
        0.2 * satScore(snapshotCount, 10) +
        0.2 * satScore(chat7d, 15))
  );
  const interactive = round1(
    15 *
      (0.35 * satScore(activityPlays, 15) +
        0.25 * satScore(triggerFires, 20) +
        0.2 * satScore(questCompletions, 8) +
        0.2 * satScore(sculptureCount, 6))
  );
  const momentum = round1(
    10 * (0.65 * satScore(visits7d, 20) + 0.35 * satScore(uniqueVisitors, 30))
  );

  const total = round1(clamp(irlTraffic + dwell + social + interactive + momentum, 0, 100));
  return {
    popularityScore: total,
    scoreBreakdown: {
      irlTraffic,
      dwell,
      social,
      interactive,
      momentum
    }
  };
}

async function loadBulkLandContext(db, { window = '30d', nowMs = Date.now() } = {}) {
  await ensureLandAnalyticsTables(db);
  const winName = normalizeWindowName(window);
  const winMs = windowToDurationMs(winName);
  const cutoffMs = winMs !== null ? nowMs - winMs : 0;
  const sevenDaysAgoMs = nowMs - 7 * 24 * 60 * 60 * 1000;
  const fourteenDaysAgoMs = nowMs - 14 * 24 * 60 * 60 * 1000;
  const liveCutoffMs = nowMs - LIVE_OCCUPANCY_WINDOW_MS;
  const sevenDaysAgoIso = new Date(sevenDaysAgoMs).toISOString();

  const [
    parcelRows,
    engStatsRows,
    sessionRows,
    viewStatsRows,
    starRows,
    shareRows,
    snapshotRows,
    chatRows,
    activityRows,
    triggerRows,
    linkRows,
    questRows,
    daoRows,
    daoMemberRows,
    deedRows,
    listingRows,
    sculptureAggRows,
    driftRows
  ] = await Promise.all([
    db
      .all(
        `SELECT lp.parcel_id, lp.geohash, lp.center_lat, lp.center_lng, lp.sculpture_count, lp.updated_at,
                st.steward_type, st.status AS steward_status, st.lease_expires_at,
                st.inactivity_expires_at, st.had_human_interaction, st.human_contributor_count,
                st.total_tx_volume_eth, st.awakened_at, st.last_human_interaction_at,
                pc.custom_name, pc.curation_note, pc.allow_public_ar,
                ls.freeze_placements, ls.require_approval, ls.public_edit_mode,
                ls.allow_public_triggers, ls.allow_public_links,
                lv.center_lat AS vol_lat, lv.center_lng AS vol_lng,
                lv.width_meters, lv.depth_meters, lv.height_meters, lv.rotation_deg,
                lv.footprint_area_sqm, lv.volume_cubic_m, lv.corners_json
         FROM land_parcels lp
         LEFT JOIN land_steward_state st ON st.parcel_id = lp.parcel_id
         LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
         LEFT JOIN land_settings ls ON ls.parcel_id = lp.parcel_id
         LEFT JOIN land_volumes lv ON lv.parcel_id = lp.parcel_id
         WHERE COALESCE(st.status, 'awakened') != 'expired'`
      )
      .catch(() => []),
    db.all('SELECT * FROM land_engagement_stats').catch(() => []),
    db
      .all(
        `SELECT parcel_id, visitor_key_hash, visit_mode, entry_source, pol_verified,
                active_dwell_ms, interaction_count, started_at_ms, last_heartbeat_at_ms
         FROM land_visit_sessions
         WHERE last_heartbeat_at_ms >= ?`,
        [Math.min(cutoffMs || 0, fourteenDaysAgoMs)]
      )
      .catch(() => []),
    db.all('SELECT parcel_id, page_views, in_person_views FROM land_view_stats').catch(() => []),
    db
      .all(
        `SELECT parcel_id,
                COUNT(*) AS star_count,
                SUM(CASE WHEN starred_at_ms >= ? THEN 1 ELSE 0 END) AS stars_7d
         FROM user_starred_lands
         GROUP BY parcel_id`,
        [sevenDaysAgoMs]
      )
      .catch(() => []),
    db
      .all(
        `SELECT parcel_id, last_platform, SUM(share_count) AS shares
         FROM user_share_history
         WHERE parcel_id != ''
         GROUP BY parcel_id, last_platform`
      )
      .catch(() => []),
    db
      .all(
        `SELECT parcel_id,
                COUNT(*) AS snap_count,
                SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS snaps_7d
         FROM camera_snapshots
         WHERE deleted = 0 AND parcel_id != ''
         GROUP BY parcel_id`,
        [sevenDaysAgoIso]
      )
      .catch(() => []),
    db
      .all(
        `SELECT COALESCE(NULLIF(s.parcel_id, ''), m.sculpture_id) AS parcel_id,
                COUNT(*) AS msg_count,
                SUM(CASE WHEN m.created_at >= ? THEN 1 ELSE 0 END) AS msg_7d,
                COUNT(DISTINCT m.sender_sub) AS unique_chatters
         FROM sculpture_chat_messages m
         LEFT JOIN sculptures s ON s.id = m.sculpture_id
         WHERE m.sculpture_id LIKE 'GLAND-%' OR (s.parcel_id IS NOT NULL AND s.parcel_id != '')
         GROUP BY COALESCE(NULLIF(s.parcel_id, ''), m.sculpture_id)`,
        [sevenDaysAgoIso]
      )
      .catch(() => []),
    db
      .all(
        `SELECT parcel_id,
                COUNT(*) AS active_count,
                SUM(play_count) AS plays,
                SUM(completion_count) AS completions
         FROM land_activities
         WHERE status = 'active'
         GROUP BY parcel_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT parcel_id,
                COUNT(*) AS active_count,
                SUM(fire_count) AS fires
         FROM land_triggers
         WHERE enabled = 1
         GROUP BY parcel_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT parcel_id, target_parcel_id, link_type
         FROM entity_links
         WHERE enabled = 1`
      )
      .catch(() => []),
    db
      .all(
        `SELECT parcel_id,
                SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_quests,
                SUM(completions_count) AS quest_completions
         FROM land_quests
         GROUP BY parcel_id`
      )
      .catch(() => []),
    db.all("SELECT parcel_id, status, preset FROM land_daos WHERE status = 'active'").catch(() => []),
    db
      .all(
        `SELECT parcel_id, COUNT(*) AS member_count
         FROM land_dao_members
         WHERE status = 'active'
         GROUP BY parcel_id`
      )
      .catch(() => []),
    db.all('SELECT parcel_id, token_id FROM land_deed_nfts').catch(() => []),
    db
      .all(
        `SELECT parcel_id, MIN(price_eth) AS min_price_eth
         FROM land_marketplace_listings
         WHERE status = 'active'
         GROUP BY parcel_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT s.parcel_id,
                COUNT(*) AS sc_count,
                SUM(COALESCE(s.voxel_count, 0)) AS total_voxels,
                SUM(CASE WHEN sm.sculpture_id IS NOT NULL THEN 1 ELSE 0 END) AS model_count
         FROM sculptures s
         LEFT JOIN sculpture_models sm ON sm.sculpture_id = s.id
         WHERE s.hidden = 0
         GROUP BY s.parcel_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT geohash_6, COUNT(*) AS drift_count
         FROM client_telemetry_events
         WHERE event_name = 'tracking_drift_event'
           AND geohash_6 != ''
           AND ts_ms >= ?
         GROUP BY geohash_6`,
        [fourteenDaysAgoMs]
      )
      .catch(() => [])
  ]);

  const engByParcel = new Map();
  for (const r of engStatsRows || []) engByParcel.set(normalizeParcelId(r.parcel_id), r);

  const viewByParcel = new Map();
  for (const r of viewStatsRows || []) viewByParcel.set(normalizeParcelId(r.parcel_id), r);

  const starByParcel = new Map();
  for (const r of starRows || []) starByParcel.set(normalizeParcelId(r.parcel_id), r);

  const shareByParcel = new Map();
  for (const r of shareRows || []) {
    const pid = normalizeParcelId(r.parcel_id);
    if (!pid) continue;
    const entry = shareByParcel.get(pid) || { total: 0, byPlatform: {} };
    const cnt = Number(r.shares || 0);
    entry.total += cnt;
    const plat = String(r.last_platform || 'copy');
    entry.byPlatform[plat] = Number(entry.byPlatform[plat] || 0) + cnt;
    shareByParcel.set(pid, entry);
  }

  const snapByParcel = new Map();
  for (const r of snapshotRows || []) snapByParcel.set(normalizeParcelId(r.parcel_id), r);

  const chatByParcel = new Map();
  for (const r of chatRows || []) chatByParcel.set(normalizeParcelId(r.parcel_id), r);

  const actByParcel = new Map();
  for (const r of activityRows || []) actByParcel.set(normalizeParcelId(r.parcel_id), r);

  const trigByParcel = new Map();
  for (const r of triggerRows || []) trigByParcel.set(normalizeParcelId(r.parcel_id), r);

  const linkOutByParcel = new Map();
  const linkInByParcel = new Map();
  const portalOutByParcel = new Map();
  for (const r of linkRows || []) {
    const src = normalizeParcelId(r.parcel_id);
    const dst = normalizeParcelId(r.target_parcel_id);
    if (src) {
      linkOutByParcel.set(src, (linkOutByParcel.get(src) || 0) + 1);
      if (dst || r.link_type === 'parcel_portal' || r.link_type === 'portal') {
        portalOutByParcel.set(src, (portalOutByParcel.get(src) || 0) + 1);
      }
    }
    if (dst) {
      linkInByParcel.set(dst, (linkInByParcel.get(dst) || 0) + 1);
    }
  }

  const questByParcel = new Map();
  for (const r of questRows || []) questByParcel.set(normalizeParcelId(r.parcel_id), r);

  const daoByParcel = new Map();
  for (const r of daoRows || []) daoByParcel.set(normalizeParcelId(r.parcel_id), r);

  const daoMembersByParcel = new Map();
  for (const r of daoMemberRows || []) {
    daoMembersByParcel.set(normalizeParcelId(r.parcel_id), Number(r.member_count || 0));
  }

  const deedByParcel = new Map();
  for (const r of deedRows || []) deedByParcel.set(normalizeParcelId(r.parcel_id), r);

  const listingByParcel = new Map();
  for (const r of listingRows || []) listingByParcel.set(normalizeParcelId(r.parcel_id), r);

  const scAggByParcel = new Map();
  for (const r of sculptureAggRows || []) scAggByParcel.set(normalizeParcelId(r.parcel_id), r);

  const driftByGh6 = new Map();
  for (const r of driftRows || []) {
    driftByGh6.set(String(r.geohash_6 || '').toLowerCase(), Number(r.drift_count || 0));
  }

  // Group visit sessions by parcel
  const sessionsByParcel = new Map();
  for (const s of sessionRows || []) {
    const pid = normalizeParcelId(s.parcel_id);
    if (!pid) continue;
    let list = sessionsByParcel.get(pid);
    if (!list) {
      list = [];
      sessionsByParcel.set(pid, list);
    }
    list.push(s);
  }

  return {
    winName,
    cutoffMs,
    sevenDaysAgoMs,
    fourteenDaysAgoMs,
    liveCutoffMs,
    parcelRows: parcelRows || [],
    engByParcel,
    viewByParcel,
    starByParcel,
    shareByParcel,
    snapByParcel,
    chatByParcel,
    actByParcel,
    trigByParcel,
    linkOutByParcel,
    linkInByParcel,
    portalOutByParcel,
    questByParcel,
    daoByParcel,
    daoMembersByParcel,
    deedByParcel,
    listingByParcel,
    scAggByParcel,
    driftByGh6,
    sessionsByParcel
  };
}

function buildParcelAnalyticsRecord(row, ctx, { isAuthenticated = false, refLat = null, refLng = null } = {}) {
  const pid = normalizeParcelId(row.parcel_id);
  const geohash = String(row.geohash || pid.replace(/^GLAND-/, '').toLowerCase());
  const bounds = geohash ? decodeGeohashBounds(geohash) : null;
  const lat = Number(row.vol_lat ?? row.center_lat ?? bounds?.center?.[0] ?? 0);
  const lng = Number(row.vol_lng ?? row.center_lng ?? bounds?.center?.[1] ?? 0);
  const geohash6 = geohash ? geohash.slice(0, 6).toLowerCase() : encodeGeohash(lat, lng, 6).toLowerCase();

  const eng = ctx.engByParcel.get(pid) || null;
  const legacyViews = ctx.viewByParcel.get(pid) || null;
  const allParcelSessions = ctx.sessionsByParcel.get(pid) || [];

  // Windowed session stats
  const winSessions =
    ctx.winName === 'all'
      ? allParcelSessions
      : allParcelSessions.filter((s) => Number(s.last_heartbeat_at_ms || 0) >= ctx.cutoffMs);

  const uniqueVisitorCounts = new Map();
  const uniqueIrlVisitors = new Set();
  const uniqueWebVisitors = new Set();
  const active5mVisitors = new Set();
  let visits7d = 0;
  let prior7dVisits = 0;

  let winTotalDwellSec = 0;
  let winIrlDwellSec = 0;
  let winWebDwellSec = 0;
  let winIrlVisits = 0;
  let winWebVisits = 0;
  let winBounced = 0;
  let winEngaged = 0;
  const winDwellSamples = [];
  const winHourly = {};
  const winSources = {};

  for (const s of allParcelSessions) {
    const lastMs = Number(s.last_heartbeat_at_ms || 0);
    const startMs = Number(s.started_at_ms || lastMs);
    if (lastMs >= ctx.liveCutoffMs) {
      active5mVisitors.add(s.visitor_key_hash);
    }
    if (startMs >= ctx.sevenDaysAgoMs) {
      visits7d += 1;
    } else if (startMs >= ctx.fourteenDaysAgoMs && startMs < ctx.sevenDaysAgoMs) {
      prior7dVisits += 1;
    }
  }

  for (const s of winSessions) {
    const vHash = String(s.visitor_key_hash || '');
    uniqueVisitorCounts.set(vHash, (uniqueVisitorCounts.get(vHash) || 0) + 1);
    const isIrl = Number(s.pol_verified || 0) === 1;
    const dwellSec = Math.max(0, Number(s.active_dwell_ms || 0) / 1000);
    const inter = Math.max(0, Number(s.interaction_count || 0));
    winDwellSamples.push(dwellSec);
    winTotalDwellSec += dwellSec;
    if (isIrl) {
      uniqueIrlVisitors.add(vHash);
      winIrlVisits += 1;
      winIrlDwellSec += dwellSec;
    } else {
      uniqueWebVisitors.add(vHash);
      winWebVisits += 1;
      winWebDwellSec += dwellSec;
    }
    if (dwellSec < 10) winBounced += 1;
    if (dwellSec >= 30 || (inter >= 2 && dwellSec >= 15)) winEngaged += 1;

    const hr = String(new Date(Number(s.started_at_ms || 0)).getUTCHours());
    winHourly[hr] = Number(winHourly[hr] || 0) + 1;
    const src = String(s.entry_source || 'direct');
    winSources[src] = Number(winSources[src] || 0) + 1;
  }

  const legacyPageViews = Math.max(0, Number(legacyViews?.page_views || 0));
  const legacyIrlViews = Math.max(0, Number(legacyViews?.in_person_views || 0));

  const useAllTimeRollup = ctx.winName === 'all';
  const totalVisits = useAllTimeRollup
    ? Math.max(Number(eng?.total_visits_all || 0), winSessions.length, legacyPageViews + legacyIrlViews)
    : Math.max(winSessions.length, winSessions.length === 0 ? 0 : winSessions.length);
  const irlVisits = useAllTimeRollup
    ? Math.max(Number(eng?.irl_visits_all || 0), winIrlVisits, legacyIrlViews)
    : winIrlVisits;
  const webVisits = useAllTimeRollup
    ? Math.max(Number(eng?.web_visits_all || 0), winWebVisits, legacyPageViews)
    : winWebVisits;

  // Include legacy counts smoothly on 30d/all when session table hasn't captured older visits yet
  const fallbackIrlFloor =
    ctx.winName === 'all' || (ctx.winName === '30d' && winSessions.length === 0)
      ? legacyIrlViews
      : 0;
  const fallbackWebFloor =
    ctx.winName === 'all' || (ctx.winName === '30d' && winSessions.length === 0)
      ? legacyPageViews
      : 0;

  const effectiveIrlVisits = Math.max(irlVisits, fallbackIrlFloor);
  const effectiveWebVisits = Math.max(webVisits, fallbackWebFloor);
  const effectiveTotalVisits = Math.max(totalVisits, effectiveIrlVisits + effectiveWebVisits);

  const uniqueVisitors =
    uniqueVisitorCounts.size > 0
      ? Math.max(uniqueVisitorCounts.size, useAllTimeRollup ? Math.min(effectiveTotalVisits, uniqueVisitorCounts.size + Math.max(0, legacyIrlViews + legacyPageViews - winSessions.length)) : uniqueVisitorCounts.size)
      : effectiveTotalVisits;
  const irlVisitors =
    uniqueIrlVisitors.size > 0
      ? Math.max(uniqueIrlVisitors.size, fallbackIrlFloor > winIrlVisits ? fallbackIrlFloor : 0)
      : effectiveIrlVisits;
  const webVisitors =
    uniqueWebVisitors.size > 0
      ? Math.max(uniqueWebVisitors.size, fallbackWebFloor > winWebVisits ? fallbackWebFloor : 0)
      : effectiveWebVisits;

  let repeatVisitors = 0;
  for (const cnt of uniqueVisitorCounts.values()) {
    if (cnt >= 2) repeatVisitors += 1;
  }
  const meetsKAnon = uniqueVisitorCounts.size >= K_ANONYMITY_MIN_VISITORS;
  const repeatVisitorRate = meetsKAnon
    ? round2(repeatVisitors / Math.max(1, uniqueVisitorCounts.size))
    : null;

  const totalDwellSec = round1(
    useAllTimeRollup ? Math.max(Number(eng?.total_dwell_sec || 0), winTotalDwellSec) : winTotalDwellSec
  );
  const irlDwellSec = round1(
    useAllTimeRollup ? Math.max(Number(eng?.irl_dwell_sec || 0), winIrlDwellSec) : winIrlDwellSec
  );
  const webDwellSec = round1(
    useAllTimeRollup ? Math.max(Number(eng?.web_dwell_sec || 0), winWebDwellSec) : winWebDwellSec
  );

  const sessionCountForDwell = useAllTimeRollup
    ? Math.max(Number(eng?.total_visits_all || 0), winSessions.length)
    : winSessions.length;
  const irlCountForDwell = useAllTimeRollup
    ? Math.max(Number(eng?.irl_visits_all || 0), winIrlVisits)
    : winIrlVisits;
  const webCountForDwell = useAllTimeRollup
    ? Math.max(Number(eng?.web_visits_all || 0), winWebVisits)
    : winWebVisits;

  const avgDwellSec = sessionCountForDwell > 0 ? round1(totalDwellSec / sessionCountForDwell) : 0;
  const avgIrlDwellSec = irlCountForDwell > 0 ? round1(irlDwellSec / irlCountForDwell) : 0;
  const avgWebDwellSec = webCountForDwell > 0 ? round1(webDwellSec / webCountForDwell) : 0;

  const buckets = useAllTimeRollup ? parseJsonSafe(eng?.dwell_buckets_json, {}) : null;
  let medianDwellSec = 0;
  let p75DwellSec = 0;
  if (winDwellSamples.length > 0 && !useAllTimeRollup) {
    winDwellSamples.sort((a, b) => a - b);
    medianDwellSec = computePercentileFromSortedNumbers(winDwellSamples, 0.5);
    p75DwellSec = computePercentileFromSortedNumbers(winDwellSamples, 0.75);
  } else if (buckets && Object.keys(buckets).length > 0) {
    medianDwellSec = estimatePercentileFromBuckets(buckets, 0.5);
    p75DwellSec = estimatePercentileFromBuckets(buckets, 0.75);
  } else if (winDwellSamples.length > 0) {
    winDwellSamples.sort((a, b) => a - b);
    medianDwellSec = computePercentileFromSortedNumbers(winDwellSamples, 0.5);
    p75DwellSec = computePercentileFromSortedNumbers(winDwellSamples, 0.75);
  }

  const bouncedCount = useAllTimeRollup ? Number(eng?.bounced_visits || winBounced) : winBounced;
  const engagedCount = useAllTimeRollup ? Number(eng?.engaged_visits || winEngaged) : winEngaged;
  const bounceRate = sessionCountForDwell > 0 ? round2(clamp(bouncedCount / sessionCountForDwell, 0, 1)) : 0;
  const engagedVisitRate =
    sessionCountForDwell > 0 ? round2(clamp(engagedCount / sessionCountForDwell, 0, 1)) : 0;

  const starRow = ctx.starByParcel.get(pid);
  const starCount = Number(starRow?.star_count || 0);
  const stars7d = Number(starRow?.stars_7d || 0);

  const shareInfo = ctx.shareByParcel.get(pid) || { total: 0, byPlatform: {} };
  const snapRow = ctx.snapByParcel.get(pid);
  const snapshotCount = Number(snapRow?.snap_count || 0);
  const snapshots7d = Number(snapRow?.snaps_7d || 0);

  const chatRow = ctx.chatByParcel.get(pid);
  const chatMessageCount = Number(chatRow?.msg_count || 0);
  const chat7d = Number(chatRow?.msg_7d || 0);
  const uniqueChatters = Number(chatRow?.unique_chatters || 0);

  const actRow = ctx.actByParcel.get(pid);
  const activeActivitiesCount = Number(actRow?.active_count || 0);
  const activityPlays = Number(actRow?.plays || 0);
  const activityCompletions = Number(actRow?.completions || 0);
  const activityCompletionRate =
    activityPlays > 0 ? round2(clamp(activityCompletions / activityPlays, 0, 1)) : 0;

  const trigRow = ctx.trigByParcel.get(pid);
  const activeTriggersCount = Number(trigRow?.active_count || 0);
  const triggerFires = Number(trigRow?.fires || 0);

  const outboundLinksCount = Number(ctx.linkOutByParcel.get(pid) || 0);
  const inboundLinksCount = Number(ctx.linkInByParcel.get(pid) || 0);
  const portalLinksCount = Number(ctx.portalOutByParcel.get(pid) || 0);

  const questRow = ctx.questByParcel.get(pid);
  const openQuestCount = Number(questRow?.open_quests || 0);
  const questCompletions = Number(questRow?.quest_completions || 0);

  const scAgg = ctx.scAggByParcel.get(pid);
  const sculptureCount = Math.max(Number(scAgg?.sc_count || 0), Number(row.sculpture_count || 0));
  const modelCount = Number(scAgg?.model_count || 0);
  const totalVoxels = Number(scAgg?.total_voxels || 0);

  const widthMeters = Number(row.width_meters || LAND_VOLUME_LIMITS.defaultWidthMeters);
  const depthMeters = Number(row.depth_meters || LAND_VOLUME_LIMITS.defaultDepthMeters);
  const heightMeters = Number(row.height_meters || LAND_VOLUME_LIMITS.defaultHeightMeters);
  const footprintAreaSqM = round1(Number(row.footprint_area_sqm || widthMeters * depthMeters));
  const volumeCubicM = round1(Number(row.volume_cubic_m || footprintAreaSqM * heightMeters));
  const objectDensityPer100SqM =
    footprintAreaSqM > 0 ? round2((sculptureCount / footprintAreaSqM) * 100) : 0;

  const driftEvents14d = Number(ctx.driftByGh6.get(geohash6) || 0);
  const driftRiskLevel = classifyDriftRiskLevel(driftEvents14d);

  const daoRow = ctx.daoByParcel.get(pid);
  const daoMemberCount = Number(ctx.daoMembersByParcel.get(pid) || 0);
  const deedRow = ctx.deedByParcel.get(pid);
  const listingRow = ctx.listingByParcel.get(pid);

  const freezePlacements = Number(row.freeze_placements || 0) === 1;
  const requireApproval = Number(row.require_approval || 0) === 1;
  const allowPublicAr = row.allow_public_ar === null || row.allow_public_ar === undefined ? true : Number(row.allow_public_ar) === 1;
  const openForPublicArt = !freezePlacements && allowPublicAr;

  const growthPct =
    prior7dVisits > 0
      ? round1(((visits7d - prior7dVisits) / prior7dVisits) * 100)
      : visits7d > 0
        ? 100
        : 0;

  const { popularityScore, scoreBreakdown } = computePopularityScore({
    irlVisitors,
    irlVisits: effectiveIrlVisits,
    uniqueVisitors,
    avgDwellSec,
    totalDwellSec,
    starCount,
    shareCount: shareInfo.total,
    snapshotCount,
    chat7d,
    activityPlays,
    triggerFires,
    questCompletions,
    sculptureCount,
    visits7d
  });

  const distanceMeters =
    refLat !== null && refLng !== null
      ? round1(haversineMeters(refLat, refLng, lat, lng))
      : null;

  const rawHourly = useAllTimeRollup ? parseJsonSafe(eng?.hourly_visits_json, winHourly) : winHourly;
  const rawSources = useAllTimeRollup ? parseJsonSafe(eng?.entry_sources_json, winSources) : winSources;
  const peakHoursUtc = meetsKAnon
    ? Object.entries(rawHourly)
        .map(([hour, visits]) => ({ hourUtc: Number(hour), visits: Number(visits || 0) }))
        .filter((x) => x.visits > 0)
        .sort((a, b) => b.visits - a.visits)
        .slice(0, 3)
    : [];

  const entrySources = meetsKAnon ? rawSources : null;

  const record = {
    parcelId: pid,
    displayName: resolveLandDisplayName({ customName: row.custom_name || '' }),
    customName: row.custom_name || '',
    geohash,
    geohash6,
    lat,
    lng,
    distanceMeters,
    status: row.steward_status || 'awakened',
    stewardType: row.steward_type || 'human',
    popularityScore,
    scoreBreakdown,
    visitors: {
      totalVisits: effectiveTotalVisits,
      uniqueVisitors,
      irlVisitors,
      irlVisits: effectiveIrlVisits,
      webVisitors,
      webVisits: effectiveWebVisits,
      repeatVisitorRate,
      liveOccupancyBand: classifyLiveOccupancyBand(active5mVisitors.size),
      visits7d,
      prior7dVisits,
      momentumGrowthPct: growthPct
    },
    dwell: {
      totalDwellSec,
      irlDwellSec,
      webDwellSec,
      avgDwellSec,
      avgIrlDwellSec,
      avgWebDwellSec,
      medianDwellSec,
      p75DwellSec,
      bounceRate,
      engagedVisitRate
    },
    social: {
      starCount,
      stars7d,
      shareCount: shareInfo.total,
      snapshotCount,
      snapshots7d,
      chatMessageCount,
      chat7d,
      uniqueChatters: uniqueChatters >= K_ANONYMITY_MIN_VISITORS ? uniqueChatters : uniqueChatters > 0 ? '<3' : 0
    },
    interactive: {
      sculptureCount,
      modelCount,
      totalVoxels,
      activeActivitiesCount,
      activityPlays,
      activityCompletions,
      activityCompletionRate,
      activeTriggersCount,
      triggerFires,
      outboundLinksCount,
      inboundLinksCount,
      portalLinksCount,
      openQuestCount,
      questCompletions
    },
    economy: {
      openForPublicArt,
      freezePlacements,
      requireApproval,
      allowPublicTriggers: row.allow_public_triggers === null || row.allow_public_triggers === undefined ? true : Number(row.allow_public_triggers) === 1,
      allowPublicLinks: row.allow_public_links === null || row.allow_public_links === undefined ? true : Number(row.allow_public_links) === 1,
      humanContributorCount: Number(row.human_contributor_count || 0),
      hadHumanInteraction: Number(row.had_human_interaction || 0) === 1,
      leaseExpiresAt: row.lease_expires_at || '',
      inactivityExpiresAt: row.inactivity_expires_at || '',
      daoActive: Boolean(daoRow),
      daoMemberCount,
      hasDeed: Boolean(deedRow),
      activeListingPriceEth: listingRow ? Number(listingRow.min_price_eth || 0) : null,
      totalTxVolumeEth: round2(Number(row.total_tx_volume_eth || 0))
    },
    spatial: {
      widthMeters,
      depthMeters,
      heightMeters,
      rotationDeg: Number(row.rotation_deg || 0),
      footprintAreaSqM,
      volumeCubicM,
      objectDensityPer100SqM
    },
    arHealth: {
      geohash6,
      driftEvents14d,
      driftRiskLevel
    }
  };

  if (isAuthenticated) {
    record.social.sharesByPlatform = shareInfo.byPlatform;
    record.visitors.entrySources = entrySources;
    record.visitors.peakHoursUtc = peakHoursUtc;
    record.visitors.kAnonymitySuppressed = !meetsKAnon;
    if (buckets) {
      record.dwell.buckets = buckets;
    }
  }

  return record;
}

/**
 * Computes the enriched engagement summary for a single Virtual Land.
 * @param {any} db
 * @param {string} parcelId
 * @param {{ isAuthenticated?: boolean, window?: string, nowMs?: number }} [opts]
 */
export async function getSingleLandAnalytics(
  db,
  parcelId,
  { isAuthenticated = false, window = '30d', nowMs = Date.now() } = {}
) {
  const cleanId = normalizeParcelId(parcelId);
  if (!cleanId) throw new McpServiceError('parcelId is required.', 400);
  const ctx = await loadBulkLandContext(db, { window, nowMs });
  const row = ctx.parcelRows.find((r) => normalizeParcelId(r.parcel_id) === cleanId);
  if (!row) {
    throw new McpServiceError(`Virtual Land "${cleanId}" not found.`, 404);
  }
  const land = buildParcelAnalyticsRecord(row, ctx, { isAuthenticated });
  return {
    tier: isAuthenticated ? 'authenticated' : 'public',
    window: ctx.winName,
    privacy: {
      kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
      piiIncluded: false,
      liveOccupancyBanded: true
    },
    land
  };
}

/**
 * Lightweight compact rollup map keyed by `parcelId`, used to enrich `scoutLands` and `getLandTelemetry`.
 * @param {any} db
 * @param {{ window?: string, nowMs?: number }} [opts]
 */
export async function getLandEngagementSummaryMap(db, { window = '30d', nowMs = Date.now() } = {}) {
  const ctx = await loadBulkLandContext(db, { window, nowMs });
  const map = new Map();
  for (const row of ctx.parcelRows) {
    const rec = buildParcelAnalyticsRecord(row, ctx, { isAuthenticated: false });
    map.set(rec.parcelId, {
      popularityScore: rec.popularityScore,
      totalVisits: rec.visitors.totalVisits,
      uniqueVisitors: rec.visitors.uniqueVisitors,
      irlVisitors: rec.visitors.irlVisitors,
      webVisitors: rec.visitors.webVisitors,
      totalDwellSec: rec.dwell.totalDwellSec,
      avgDwellSec: rec.dwell.avgDwellSec,
      medianDwellSec: rec.dwell.medianDwellSec,
      liveOccupancyBand: rec.visitors.liveOccupancyBand,
      visits7d: rec.visitors.visits7d,
      starCount: rec.social.starCount,
      shareCount: rec.social.shareCount,
      snapshotCount: rec.social.snapshotCount,
      chat7d: rec.social.chat7d,
      activityPlays: rec.interactive.activityPlays,
      triggerFires: rec.interactive.triggerFires,
      driftRiskLevel: rec.arHealth.driftRiskLevel
    });
  }
  return map;
}

/**
 * Sophisticated multi-filter, multi-sort land intelligence query for agents & humans.
 * Public reads are strictly k-anonymized with compact limits (<= 25); authenticated/paired
 * agents get higher limits (<= 100) and full breakdowns (entry sources, peak hours, platform shares).
 */
export async function queryLandsAnalytics(
  db,
  params = {},
  { isAuthenticated = false, nowMs = Date.now() } = {}
) {
  const geo = params?.geo && typeof params.geo === 'object' ? params.geo : {};
  const filters = params?.filters && typeof params.filters === 'object' ? params.filters : {};

  const window = normalizeWindowName(params?.window || '30d');
  const maxLimit = isAuthenticated ? AUTHENTICATED_MAX_LIMIT : PUBLIC_MAX_LIMIT;
  const defaultLimit = isAuthenticated ? 25 : 15;
  const limit = Math.round(clamp(Number(params?.limit || defaultLimit), 1, maxLimit));
  const offset = Math.max(0, Math.round(Number(params?.offset || 0)));

  const ctx = await loadBulkLandContext(db, { window, nowMs });

  // Resolve reference coordinates (either explicit lat/lng or nearParcelId)
  let refLat = geo.lat ?? params.lat ?? null;
  let refLng = geo.lng ?? params.lng ?? null;
  const nearParcelId = normalizeParcelId(geo.nearParcelId || params.nearParcelId || '');
  if ((refLat === null || refLat === '' || refLng === null || refLng === '') && nearParcelId) {
    const anchorRow = ctx.parcelRows.find((r) => normalizeParcelId(r.parcel_id) === nearParcelId);
    if (anchorRow) {
      refLat = Number(anchorRow.vol_lat ?? anchorRow.center_lat);
      refLng = Number(anchorRow.vol_lng ?? anchorRow.center_lng);
    }
  }
  const hasCoord =
    refLat !== null &&
    refLat !== undefined &&
    refLat !== '' &&
    refLng !== null &&
    refLng !== undefined &&
    refLng !== '' &&
    Number.isFinite(Number(refLat)) &&
    Number.isFinite(Number(refLng));
  const cleanLat = hasCoord ? Number(refLat) : null;
  const cleanLng = hasCoord ? Number(refLng) : null;
  const radiusMeters =
    hasCoord && (geo.radiusMeters !== undefined || params.radiusMeters !== undefined)
      ? clamp(Number(geo.radiusMeters ?? params.radiusMeters ?? 5000), 10, 500000)
      : hasCoord
        ? 5000
        : null;

  const bbox = geo.bbox && typeof geo.bbox === 'object' ? geo.bbox : null;
  const geohashPrefix = String(geo.geohashPrefix || params.geohashPrefix || '')
    .trim()
    .toLowerCase();

  const minIrlVisitors = Number(filters.minIrlVisitors ?? params.minIrlVisitors ?? 0) || 0;
  const minTotalVisitors = Number(filters.minTotalVisitors ?? params.minTotalVisitors ?? 0) || 0;
  const minAvgDwellSec = Number(filters.minAvgDwellSec ?? params.minAvgDwellSec ?? 0) || 0;
  const hasActiveActivities = Boolean(filters.hasActiveActivities ?? params.hasActiveActivities);
  const hasOpenQuests = Boolean(filters.hasOpenQuests ?? params.hasOpenQuests);
  const openForPublicArt = filters.openForPublicArt ?? params.openForPublicArt;
  const daoEligible = Boolean(filters.daoEligible ?? params.daoEligible);
  const excludeHighDrift = Boolean(filters.excludeHighDrift ?? params.excludeHighDrift);
  const statusFilter = String(filters.status ?? params.status ?? 'all').trim().toLowerCase();

  let records = ctx.parcelRows.map((row) =>
    buildParcelAnalyticsRecord(row, ctx, {
      isAuthenticated,
      refLat: cleanLat,
      refLng: cleanLng
    })
  );

  // Spatial filters
  if (hasCoord && radiusMeters !== null) {
    records = records.filter((r) => r.distanceMeters !== null && r.distanceMeters <= radiusMeters);
  }
  if (bbox) {
    const minLat = Number(bbox.minLat);
    const maxLat = Number(bbox.maxLat);
    const minLng = Number(bbox.minLng);
    const maxLng = Number(bbox.maxLng);
    if ([minLat, maxLat, minLng, maxLng].every(Number.isFinite)) {
      records = records.filter(
        (r) => r.lat >= minLat && r.lat <= maxLat && r.lng >= minLng && r.lng <= maxLng
      );
    }
  }
  if (geohashPrefix) {
    records = records.filter((r) => r.geohash.toLowerCase().startsWith(geohashPrefix));
  }

  // Attribute filters
  if (statusFilter && statusFilter !== 'all') {
    records = records.filter((r) => r.status === statusFilter);
  }
  if (minIrlVisitors > 0) {
    records = records.filter((r) => r.visitors.irlVisitors >= minIrlVisitors);
  }
  if (minTotalVisitors > 0) {
    records = records.filter((r) => r.visitors.uniqueVisitors >= minTotalVisitors);
  }
  if (minAvgDwellSec > 0) {
    records = records.filter((r) => r.dwell.avgDwellSec >= minAvgDwellSec);
  }
  if (hasActiveActivities) {
    records = records.filter((r) => r.interactive.activeActivitiesCount > 0);
  }
  if (hasOpenQuests) {
    records = records.filter((r) => r.interactive.openQuestCount > 0);
  }
  if (openForPublicArt === true || openForPublicArt === 'true' || openForPublicArt === '1') {
    records = records.filter((r) => r.economy.openForPublicArt);
  }
  if (daoEligible) {
    records = records.filter((r) => r.economy.daoActive || r.economy.humanContributorCount >= 2);
  }
  if (excludeHighDrift) {
    records = records.filter((r) => r.arHealth.driftRiskLevel !== 'high');
  }

  const sortBy = String(params?.sortBy || 'popularity_score').trim().toLowerCase();
  const sortOrder = String(
    params?.sortOrder || (sortBy === 'distance' ? 'asc' : 'desc')
  )
    .trim()
    .toLowerCase();
  const dir = sortOrder === 'asc' ? 1 : -1;

  const getSortVal = (r) => {
    switch (sortBy) {
      case 'irl_visitors':
        return r.visitors.irlVisitors;
      case 'unique_visitors':
        return r.visitors.uniqueVisitors;
      case 'total_dwell_sec':
        return r.dwell.totalDwellSec;
      case 'avg_dwell_sec':
        return r.dwell.avgDwellSec;
      case 'momentum_7d':
        return r.visitors.visits7d * 10 + r.visitors.momentumGrowthPct;
      case 'star_count':
        return r.social.starCount;
      case 'share_count':
        return r.social.shareCount;
      case 'activity_plays':
        return r.interactive.activityPlays;
      case 'trigger_fires':
        return r.interactive.triggerFires;
      case 'chat_velocity':
        return r.social.chat7d;
      case 'distance':
        return r.distanceMeters ?? Number.MAX_SAFE_INTEGER;
      case 'popularity_score':
      default:
        return r.popularityScore;
    }
  };

  records.sort((a, b) => {
    const diff = (getSortVal(a) - getSortVal(b)) * dir;
    if (diff !== 0) return diff;
    return (b.popularityScore - a.popularityScore) || a.parcelId.localeCompare(b.parcelId);
  });

  // Regional summary across all matched lands
  const popScores = records.map((r) => r.popularityScore).sort((a, b) => a - b);
  const avgDwells = records.map((r) => r.dwell.avgDwellSec).sort((a, b) => a - b);
  const totalIrlVisitors = records.reduce((acc, r) => acc + r.visitors.irlVisitors, 0);
  const totalUniqueVisitors = records.reduce((acc, r) => acc + r.visitors.uniqueVisitors, 0);
  const totalDwellSec = round1(records.reduce((acc, r) => acc + r.dwell.totalDwellSec, 0));
  const highDriftCells = new Set(
    records.filter((r) => r.arHealth.driftRiskLevel === 'high').map((r) => r.arHealth.geohash6)
  );

  const regionalSummary = {
    landCount: records.length,
    totalIrlVisitors,
    totalUniqueVisitors,
    totalDwellSec,
    medianLandAvgDwellSec: computePercentileFromSortedNumbers(avgDwells, 0.5),
    avgPopularityScore:
      records.length > 0
        ? round1(records.reduce((acc, r) => acc + r.popularityScore, 0) / records.length)
        : 0,
    p75PopularityScore: computePercentileFromSortedNumbers(popScores, 0.75),
    highDriftCellsCount: highDriftCells.size
  };

  // Optional section projection
  const includeArr = Array.isArray(params?.include)
    ? params.include.map((s) => String(s).trim().toLowerCase())
    : null;
  const sliced = records.slice(offset, offset + limit).map((r) => {
    if (!includeArr || includeArr.length === 0) return r;
    const projected = {
      parcelId: r.parcelId,
      displayName: r.displayName,
      geohash: r.geohash,
      lat: r.lat,
      lng: r.lng,
      distanceMeters: r.distanceMeters,
      status: r.status,
      popularityScore: r.popularityScore
    };
    if (includeArr.includes('visitors')) projected.visitors = r.visitors;
    if (includeArr.includes('dwell')) projected.dwell = r.dwell;
    if (includeArr.includes('social')) projected.social = r.social;
    if (includeArr.includes('interactive')) projected.interactive = r.interactive;
    if (includeArr.includes('economy')) projected.economy = r.economy;
    if (includeArr.includes('spatial')) projected.spatial = r.spatial;
    if (includeArr.includes('ar_health')) projected.arHealth = r.arHealth;
    return projected;
  });

  return {
    tier: isAuthenticated ? 'authenticated' : 'public',
    maxLimit,
    window,
    sortBy,
    sortOrder,
    totalMatched: records.length,
    returnedCount: sliced.length,
    offset,
    privacy: {
      kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
      piiIncluded: false,
      liveOccupancyBanded: true
    },
    regionalSummary,
    lands: sliced
  };
}

function buildFootprintVolumeForRow(row) {
  const pid = normalizeParcelId(row.parcel_id);
  const geohash = String(row.geohash || pid.replace(/^GLAND-/, '').toLowerCase());
  if (Number.isFinite(Number(row.width_meters)) && Number(row.width_meters) > 0) {
    let corners = [];
    try {
      corners = JSON.parse(row.corners_json || '[]');
    } catch {
      corners = [];
    }
    const cLat = Number(row.vol_lat ?? row.center_lat);
    const cLng = Number(row.vol_lng ?? row.center_lng);
    if (corners.length >= 4) {
      return {
        parcelId: pid,
        centerLat: cLat,
        centerLng: cLng,
        widthMeters: Number(row.width_meters),
        depthMeters: Number(row.depth_meters),
        rotationDeg: Number(row.rotation_deg || 0),
        corners
      };
    }
    const check = validateAndNormalizeLandVolume({
      lat: cLat,
      lng: cLng,
      widthMeters: Number(row.width_meters),
      depthMeters: Number(row.depth_meters),
      heightMeters: Number(row.height_meters || LAND_VOLUME_LIMITS.defaultHeightMeters),
      rotationDeg: Number(row.rotation_deg || 0),
      parcelId: pid,
      geohash
    });
    if (check.ok) return check.volume;
  }
  if (geohash) {
    return buildDefaultVolumeFromBounds(decodeGeohashBounds(geohash), pid, geohash);
  }
  return null;
}

function offsetLatLngMeters(lat, lng, eastM, northM) {
  const mPerDegLat = 111320;
  const cosLat = Math.max(0.08, Math.cos((Number(lat) * Math.PI) / 180));
  const mPerDegLng = mPerDegLat * cosLat;
  const newLat = clamp(Number(lat) + northM / mPerDegLat, -84.9, 84.9);
  const newLng = clamp(Number(lng) + eastM / mPerDegLng, -179.9, 179.9);
  return {
    lat: Number(newLat.toFixed(6)),
    lng: Number(newLng.toFixed(6))
  };
}

/**
 * Recommends collision-checked, high-value open land spots (or open contribution hubs /
 * dormant rescue lands) using foot traffic, dwell time, momentum, AR drift health, and
 * 72-hour First-Spark survival probability.
 */
export async function recommendLandSpots(
  db,
  params = {},
  { isAuthenticated = false, nowMs = Date.now() } = {}
) {
  const VALID_STRATEGIES = [
    'adjacent_to_popular',
    'high_dwell_hangout',
    'rising_corridor',
    'open_contribution_hubs',
    'awakening_rescue'
  ];
  const rawStrategy = String(params?.strategy || 'adjacent_to_popular').trim().toLowerCase();
  const strategy = VALID_STRATEGIES.includes(rawStrategy) ? rawStrategy : 'adjacent_to_popular';

  const maxLimit = isAuthenticated ? AUTHENTICATED_MAX_RECOMMENDATIONS : PUBLIC_MAX_RECOMMENDATIONS;
  const defaultLimit = isAuthenticated ? 8 : 5;
  const limit = Math.round(clamp(Number(params?.limit || defaultLimit), 1, maxLimit));
  const excludeHighDrift =
    params?.excludeHighDrift === undefined ? true : Boolean(params.excludeHighDrift);

  const desiredWidthMeters = clamp(
    Number(params?.desiredWidthMeters ?? LAND_VOLUME_LIMITS.defaultWidthMeters),
    LAND_VOLUME_LIMITS.minWidthMeters,
    LAND_VOLUME_LIMITS.maxWidthMeters
  );
  const desiredDepthMeters = clamp(
    Number(params?.desiredDepthMeters ?? LAND_VOLUME_LIMITS.defaultDepthMeters),
    LAND_VOLUME_LIMITS.minDepthMeters,
    LAND_VOLUME_LIMITS.maxDepthMeters
  );
  const desiredHeightMeters = clamp(
    Number(params?.desiredHeightMeters ?? LAND_VOLUME_LIMITS.defaultHeightMeters),
    LAND_VOLUME_LIMITS.minHeightMeters,
    LAND_VOLUME_LIMITS.maxHeightMeters
  );

  const ctx = await loadBulkLandContext(db, { window: '30d', nowMs });

  let refLat = params?.lat ?? null;
  let refLng = params?.lng ?? null;
  const nearParcelId = normalizeParcelId(params?.nearParcelId || '');
  if ((refLat === null || refLat === '' || refLng === null || refLng === '') && nearParcelId) {
    const anchorRow = ctx.parcelRows.find((r) => normalizeParcelId(r.parcel_id) === nearParcelId);
    if (anchorRow) {
      refLat = Number(anchorRow.vol_lat ?? anchorRow.center_lat);
      refLng = Number(anchorRow.vol_lng ?? anchorRow.center_lng);
    }
  }
  const hasCoord =
    refLat !== null &&
    refLat !== undefined &&
    refLat !== '' &&
    refLng !== null &&
    refLng !== undefined &&
    refLng !== '' &&
    Number.isFinite(Number(refLat)) &&
    Number.isFinite(Number(refLng));
  const cleanLat = hasCoord ? Number(refLat) : null;
  const cleanLng = hasCoord ? Number(refLng) : null;
  const radiusMeters = clamp(Number(params?.radiusMeters ?? 500), 40, 25000);

  const allLands = ctx.parcelRows.map((row) =>
    buildParcelAnalyticsRecord(row, ctx, {
      isAuthenticated,
      refLat: cleanLat,
      refLng: cleanLng
    })
  );

  const regionalLands = hasCoord
    ? allLands.filter((l) => l.distanceMeters !== null && l.distanceMeters <= radiusMeters)
    : allLands;

  // Strategy 4: Existing open contribution hubs (place art/activities on already-busy open lands)
  if (strategy === 'open_contribution_hubs') {
    const hubs = regionalLands
      .filter((l) => l.economy.openForPublicArt && (!excludeHighDrift || l.arHealth.driftRiskLevel !== 'high'))
      .map((l) => {
        const score = round1(
          clamp(
            l.popularityScore * 0.65 +
              (l.status === 'awakened' ? 12 : 0) +
              (l.interactive.openQuestCount > 0 ? 8 : 0) +
              (!l.economy.requireApproval ? 8 : 3) +
              (l.arHealth.driftRiskLevel === 'low' ? 7 : 2),
            0,
            100
          )
        );
        return {
          recommendationType: 'existing_open_hub',
          parcelId: l.parcelId,
          displayName: l.displayName,
          lat: l.lat,
          lng: l.lng,
          distanceMeters: l.distanceMeters,
          placementScore: score,
          popularityScore: l.popularityScore,
          irlVisitors: l.visitors.irlVisitors,
          avgDwellSec: l.dwell.avgDwellSec,
          openQuestCount: l.interactive.openQuestCount,
          requireApproval: l.economy.requireApproval,
          driftRiskLevel: l.arHealth.driftRiskLevel,
          rationale: l.economy.requireApproval
            ? 'Popular public-AR land accepting art proposals.'
            : 'Instant-publish public-AR hub with active visitor traffic.'
        };
      })
      .sort((a, b) => b.placementScore - a.placementScore)
      .slice(0, limit);

    return {
      tier: isAuthenticated ? 'authenticated' : 'public',
      strategy,
      searchCenter: hasCoord ? { lat: cleanLat, lng: cleanLng } : null,
      radiusMeters: hasCoord ? radiusMeters : null,
      candidates: hubs,
      privacy: {
        kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
        piiIncluded: false,
        liveOccupancyBanded: true
      }
    };
  }

  // Strategy 5: Awakening rescue (dormant lands with ticking 72h lease near high IRL activity)
  if (strategy === 'awakening_rescue') {
    const rescues = regionalLands
      .filter((l) => l.status === 'dormant')
      .map((l) => {
        const leaseMs = l.economy.leaseExpiresAt ? Date.parse(l.economy.leaseExpiresAt) : NaN;
        const hoursLeft = Number.isFinite(leaseMs)
          ? Math.max(0, round1((leaseMs - nowMs) / (3600 * 1000)))
          : 72;
        const nearbyBusy = allLands.filter(
          (o) =>
            o.parcelId !== l.parcelId &&
            haversineMeters(l.lat, l.lng, o.lat, o.lng) <= 250 &&
            o.visitors.irlVisitors > 0
        );
        const nearbyIrl = nearbyBusy.reduce((acc, o) => acc + o.visitors.irlVisitors, 0);
        const urgencyBoost = hoursLeft <= 24 ? 22 : hoursLeft <= 48 ? 14 : 8;
        const rescueScore = round1(
          clamp(
            45 * satScore(nearbyIrl + l.visitors.irlVisitors, 10) +
              25 * (l.interactive.openQuestCount > 0 ? 1 : 0.3) +
              urgencyBoost +
              (l.arHealth.driftRiskLevel === 'low' ? 8 : 2),
            0,
            100
          )
        );
        return {
          recommendationType: 'dormant_awakening_rescue',
          parcelId: l.parcelId,
          displayName: l.displayName,
          lat: l.lat,
          lng: l.lng,
          distanceMeters: l.distanceMeters,
          placementScore: rescueScore,
          hoursUntilLeaseExpiry: hoursLeft,
          leaseExpiresAt: l.economy.leaseExpiresAt,
          openQuestCount: l.interactive.openQuestCount,
          nearbyIrlVisitors250m: nearbyIrl,
          driftRiskLevel: l.arHealth.driftRiskLevel,
          firstSparkPerks: '2x XP, 1% permanent First-Spark royalties, Co-Curator & guaranteed DAO seat'
        };
      })
      .sort((a, b) => b.placementScore - a.placementScore)
      .slice(0, limit);

    return {
      tier: isAuthenticated ? 'authenticated' : 'public',
      strategy,
      searchCenter: hasCoord ? { lat: cleanLat, lng: cleanLng } : null,
      radiusMeters: hasCoord ? radiusMeters : null,
      candidates: rescues,
      privacy: {
        kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
        piiIncluded: false,
        liveOccupancyBanded: true
      }
    };
  }

  // Open-spot placement strategies: adjacent_to_popular, high_dwell_hangout, rising_corridor
  const existingVolumes = [];
  const existingParcelIds = new Set();
  for (const row of ctx.parcelRows) {
    const pid = normalizeParcelId(row.parcel_id);
    existingParcelIds.add(pid);
    const vol = buildFootprintVolumeForRow(row);
    if (vol) existingVolumes.push(vol);
  }

  const anchorRanker = (l) => {
    if (strategy === 'high_dwell_hangout') {
      return l.dwell.avgDwellSec * 0.65 + l.popularityScore * 0.35;
    }
    if (strategy === 'rising_corridor') {
      return l.visitors.visits7d * 4 + Math.max(0, l.visitors.momentumGrowthPct) * 0.4 + l.popularityScore * 0.5;
    }
    return l.popularityScore + l.visitors.irlVisitors * 1.5;
  };

  const seedAnchors = [...regionalLands]
    .sort((a, b) => anchorRanker(b) - anchorRanker(a))
    .slice(0, 8);

  const rawCandidatePoints = [];
  const candidateFootprintRadius = Math.hypot(desiredWidthMeters / 2, desiredDepthMeters / 2);

  // Generate collision-checked ring candidates around top anchor lands
  const bearingsDeg = [0, 45, 90, 135, 180, 225, 270, 315];
  for (const anchor of seedAnchors) {
    const anchorRadius = Math.hypot(anchor.spatial.widthMeters / 2, anchor.spatial.depthMeters / 2);
    const minRingM = Math.max(22, Math.ceil(anchorRadius + candidateFootprintRadius + 6));
    const rings = [minRingM, minRingM + 22, minRingM + 48];
    for (const ringM of rings) {
      for (const deg of bearingsDeg) {
        const rad = (deg * Math.PI) / 180;
        const pt = offsetLatLngMeters(
          anchor.lat,
          anchor.lng,
          Math.sin(rad) * ringM,
          Math.cos(rad) * ringM
        );
        if (hasCoord && haversineMeters(cleanLat, cleanLng, pt.lat, pt.lng) > radiusMeters) {
          continue;
        }
        rawCandidatePoints.push(pt);
      }
    }
  }

  // If no lands exist in the search area yet (greenfield area), sample clean candidates around search center
  if (rawCandidatePoints.length === 0 && hasCoord) {
    const greenfieldRings = [0, 30, 60];
    for (const ringM of greenfieldRings) {
      if (ringM === 0) {
        rawCandidatePoints.push({ lat: cleanLat, lng: cleanLng });
      } else {
        for (const deg of [0, 90, 180, 270]) {
          const rad = (deg * Math.PI) / 180;
          rawCandidatePoints.push(
            offsetLatLngMeters(cleanLat, cleanLng, Math.sin(rad) * ringM, Math.cos(rad) * ringM)
          );
        }
      }
    }
  }

  const seenGeohashes = new Set();
  const scoredCandidates = [];

  for (const pt of rawCandidatePoints) {
    const gh8 = encodeGeohash(pt.lat, pt.lng, 8);
    const pid = `GLAND-${gh8.toUpperCase()}`;
    if (seenGeohashes.has(gh8) || existingParcelIds.has(pid)) continue;
    seenGeohashes.add(gh8);

    const volCheck = validateAndNormalizeLandVolume({
      lat: pt.lat,
      lng: pt.lng,
      widthMeters: desiredWidthMeters,
      depthMeters: desiredDepthMeters,
      heightMeters: desiredHeightMeters,
      rotationDeg: 0,
      parcelId: pid,
      geohash: gh8
    });
    if (!volCheck.ok || !volCheck.volume) continue;

    // Exact collision check against all existing land footprints!
    let overlaps = false;
    for (const exVol of existingVolumes) {
      // Quick bounding pre-check (~220m) before exact SAT polygon overlap
      if (
        Math.abs(exVol.centerLat - pt.lat) < 0.0022 &&
        Math.abs(exVol.centerLng - pt.lng) < 0.0028 &&
        footprintsOverlap(volCheck.volume, exVol)
      ) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    const gh6 = gh8.slice(0, 6).toLowerCase();
    const driftEvents14d = Number(ctx.driftByGh6.get(gh6) || 0);
    const driftRiskLevel = classifyDriftRiskLevel(driftEvents14d);
    if (excludeHighDrift && driftRiskLevel === 'high') continue;

    // Score gravity from neighboring lands within 300m
    const neighbors = [];
    let weightedIrlGravity = 0;
    let weightedDwellGravity = 0;
    let weightedMomentumGravity = 0;
    let veryCloseCount = 0;

    for (const land of allLands) {
      const distM = haversineMeters(pt.lat, pt.lng, land.lat, land.lng);
      if (distM > 300) continue;
      if (distM < 60) veryCloseCount += 1;
      const decay = 1 / (1 + distM / 45);
      weightedIrlGravity += (land.visitors.irlVisitors * 1.4 + land.popularityScore * 0.25) * decay;
      weightedDwellGravity += land.dwell.avgDwellSec * decay;
      weightedMomentumGravity +=
        (land.visitors.visits7d * 1.8 + Math.max(0, land.visitors.momentumGrowthPct) * 0.08) * decay;
      neighbors.push({
        parcelId: land.parcelId,
        displayName: land.displayName,
        distanceMeters: round1(distM),
        popularityScore: land.popularityScore,
        irlVisitors: land.visitors.irlVisitors,
        avgDwellSec: land.dwell.avgDwellSec
      });
    }

    neighbors.sort((a, b) => a.distanceMeters - b.distanceMeters);

    const footTrafficGravity = round1(35 * satScore(weightedIrlGravity, 18));
    const dwellGravity = round1(25 * satScore(weightedDwellGravity, 140));
    const momentumBoost = round1(18 * satScore(weightedMomentumGravity, 16));
    const arSignalQuality = driftRiskLevel === 'low' ? 12 : driftRiskLevel === 'moderate' ? 6 : 1;
    const saturationPenalty = veryCloseCount >= 5 ? 8 : veryCloseCount >= 3 ? 3 : 0;

    let rawScore;
    if (strategy === 'high_dwell_hangout') {
      rawScore =
        dwellGravity * 1.35 +
        footTrafficGravity * 0.8 +
        momentumBoost * 0.85 +
        arSignalQuality -
        saturationPenalty;
    } else if (strategy === 'rising_corridor') {
      rawScore =
        momentumBoost * 1.65 +
        footTrafficGravity * 0.85 +
        dwellGravity * 0.75 +
        arSignalQuality -
        saturationPenalty;
    } else {
      rawScore =
        footTrafficGravity + dwellGravity + momentumBoost + arSignalQuality + 10 * satScore(neighbors.length, 3) - saturationPenalty;
    }

    const placementScore = round1(clamp(rawScore, 0, 100));
    const firstSparkSurvivalScore = round1(
      clamp(
        15 +
          55 * satScore(weightedIrlGravity, 12) +
          20 * satScore(weightedMomentumGravity, 10) +
          (driftRiskLevel === 'low' ? 10 : 2),
        0,
        100
      )
    );

    const riskFlags = [];
    if (firstSparkSurvivalScore < 40) riskFlags.push('low_irl_traffic_72h_risk');
    if (driftRiskLevel === 'high') riskFlags.push('high_magnetic_drift_cell');
    else if (driftRiskLevel === 'moderate') riskFlags.push('moderate_drift_cell');
    if (veryCloseCount >= 5) riskFlags.push('saturated_cluster');

    scoredCandidates.push({
      recommendationType: 'open_claimable_spot',
      parcelId: pid,
      geohash: gh8,
      geohash6: gh6,
      lat: pt.lat,
      lng: pt.lng,
      distanceFromSearchMeters: hasCoord ? round1(haversineMeters(cleanLat, cleanLng, pt.lat, pt.lng)) : null,
      collisionFree: true,
      placementScore,
      firstSparkSurvivalScore,
      scoreBreakdown: {
        footTrafficGravity,
        dwellGravity,
        momentumBoost,
        arSignalQuality,
        saturationPenalty
      },
      arHealth: {
        geohash6: gh6,
        driftEvents14d,
        driftRiskLevel
      },
      riskFlags,
      anchorNeighbors: neighbors.slice(0, 3),
      claimPayload: {
        parcelId: pid,
        lat: pt.lat,
        lng: pt.lng,
        volume: {
          widthMeters: desiredWidthMeters,
          depthMeters: desiredDepthMeters,
          heightMeters: desiredHeightMeters
        }
      }
    });
  }

  // Sort by placementScore and spatially diversify so candidates aren't stacked right next to each other
  scoredCandidates.sort((a, b) => b.placementScore - a.placementScore);
  const selected = [];
  for (const cand of scoredCandidates) {
    if (selected.length >= limit) break;
    const tooCloseToPicked = selected.some(
      (picked) => haversineMeters(cand.lat, cand.lng, picked.lat, picked.lng) < Math.max(18, candidateFootprintRadius * 1.4)
    );
    if (!tooCloseToPicked) {
      selected.push(cand);
    }
  }

  return {
    tier: isAuthenticated ? 'authenticated' : 'public',
    strategy,
    searchCenter: hasCoord ? { lat: cleanLat, lng: cleanLng } : null,
    radiusMeters: hasCoord ? radiusMeters : null,
    desiredVolume: {
      widthMeters: desiredWidthMeters,
      depthMeters: desiredDepthMeters,
      heightMeters: desiredHeightMeters
    },
    candidatesEvaluated: scoredCandidates.length,
    candidates: selected,
    privacy: {
      kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
      piiIncluded: false,
      liveOccupancyBanded: true
    }
  };
}

/**
 * Phase 2: Object-level engagement, load performance, snapshot, trigger & link analytics.
 */
export async function queryLandObjectsAnalytics(
  db,
  params = {},
  { isAuthenticated = false } = {}
) {
  await ensureLandAnalyticsTables(db);
  const cleanParcel = params?.parcelId ? normalizeParcelId(params.parcelId) : '';
  const maxLimit = isAuthenticated ? AUTHENTICATED_MAX_LIMIT : PUBLIC_MAX_LIMIT;
  const defaultLimit = isAuthenticated ? 30 : 15;
  const limit = Math.round(clamp(Number(params?.limit || defaultLimit), 1, maxLimit));
  const modelTypeFilter = String(params?.modelType || 'all').trim().toLowerCase();
  const sortBy = String(params?.sortBy || 'engagement_score').trim().toLowerCase();
  const hasTriggersOnly = Boolean(params?.hasTriggers);
  const hasLinksOnly = Boolean(params?.hasLinks);

  const hasCoord =
    params?.lat !== null &&
    params?.lat !== undefined &&
    params?.lat !== '' &&
    params?.lng !== null &&
    params?.lng !== undefined &&
    params?.lng !== '' &&
    Number.isFinite(Number(params.lat)) &&
    Number.isFinite(Number(params.lng));
  const refLat = hasCoord ? Number(params.lat) : null;
  const refLng = hasCoord ? Number(params.lng) : null;
  const radiusMeters = hasCoord ? clamp(Number(params?.radiusMeters ?? 5000), 10, 500000) : null;

  const scSql = cleanParcel
    ? `SELECT s.id, s.title, s.parcel_id, s.lat, s.lng, s.voxel_count, s.pol_score, s.created_at,
              sm.model_format, sm.byte_length, sm.scale AS model_scale, sm.source_type,
              sa.dx, sa.dy, sa.dz, sa.yaw, sa.current_rev, sa.mesh_stats_json,
              sl.layer_role, sl.agent_name
       FROM sculptures s
       LEFT JOIN sculpture_models sm ON sm.sculpture_id = s.id
       LEFT JOIN sculpture_anchors sa ON sa.sculpture_id = s.id
       LEFT JOIN sculpture_layers sl ON sl.sculpture_id = s.id
       WHERE s.hidden = 0 AND s.parcel_id = ?`
    : `SELECT s.id, s.title, s.parcel_id, s.lat, s.lng, s.voxel_count, s.pol_score, s.created_at,
              sm.model_format, sm.byte_length, sm.scale AS model_scale, sm.source_type,
              sa.dx, sa.dy, sa.dz, sa.yaw, sa.current_rev, sa.mesh_stats_json,
              sl.layer_role, sl.agent_name
       FROM sculptures s
       LEFT JOIN sculpture_models sm ON sm.sculpture_id = s.id
       LEFT JOIN sculpture_anchors sa ON sa.sculpture_id = s.id
       LEFT JOIN sculpture_layers sl ON sl.sculpture_id = s.id
       WHERE s.hidden = 0`;

  const [
    scRows,
    entityStatsRows,
    entityActorRows,
    snapRows,
    shareRows,
    chatRows,
    trigRows,
    linkRows,
    revRows
  ] = await Promise.all([
    db.all(scSql, cleanParcel ? [cleanParcel] : []).catch(() => []),
    db
      .all(
        `SELECT * FROM entity_engagement_stats WHERE entity_type = 'sculpture' ${
          cleanParcel ? 'AND parcel_id = ?' : ''
        }`,
        cleanParcel ? [cleanParcel] : []
      )
      .catch(() => []),
    db
      .all(
        `SELECT entity_id, COUNT(*) AS unique_actors
         FROM entity_engagement_actors
         WHERE entity_type = 'sculpture'
         GROUP BY entity_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT sculpture_id, COUNT(*) AS snap_count
         FROM camera_snapshots
         WHERE deleted = 0 AND sculpture_id != '' ${cleanParcel ? 'AND parcel_id = ?' : ''}
         GROUP BY sculpture_id`,
        cleanParcel ? [cleanParcel] : []
      )
      .catch(() => []),
    db
      .all(
        `SELECT sculpture_id, SUM(share_count) AS shares
         FROM user_share_history
         WHERE sculpture_id != '' ${cleanParcel ? 'AND parcel_id = ?' : ''}
         GROUP BY sculpture_id`,
        cleanParcel ? [cleanParcel] : []
      )
      .catch(() => []),
    db
      .all(
        `SELECT sculpture_id, COUNT(*) AS chat_count
         FROM sculpture_chat_messages
         GROUP BY sculpture_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT sculpture_id, COUNT(*) AS trigger_count, SUM(fire_count) AS trigger_fires
         FROM land_triggers
         WHERE enabled = 1 AND sculpture_id != '' ${cleanParcel ? 'AND parcel_id = ?' : ''}
         GROUP BY sculpture_id`,
        cleanParcel ? [cleanParcel] : []
      )
      .catch(() => []),
    db
      .all(
        `SELECT sculpture_id, COUNT(*) AS link_count
         FROM entity_links
         WHERE enabled = 1 AND sculpture_id != '' ${cleanParcel ? 'AND parcel_id = ?' : ''}
         GROUP BY sculpture_id`,
        cleanParcel ? [cleanParcel] : []
      )
      .catch(() => []),
    db
      .all(
        `SELECT sculpture_id, COUNT(*) AS rev_count
         FROM sculpture_revisions
         GROUP BY sculpture_id`
      )
      .catch(() => [])
  ]);

  const statById = new Map((entityStatsRows || []).map((r) => [r.entity_id, r]));
  const actorsById = new Map((entityActorRows || []).map((r) => [r.entity_id, Number(r.unique_actors || 0)]));
  const snapsById = new Map((snapRows || []).map((r) => [r.sculpture_id, Number(r.snap_count || 0)]));
  const sharesById = new Map((shareRows || []).map((r) => [r.sculpture_id, Number(r.shares || 0)]));
  const chatById = new Map((chatRows || []).map((r) => [r.sculpture_id, Number(r.chat_count || 0)]));
  const trigById = new Map((trigRows || []).map((r) => [r.sculpture_id, r]));
  const linkById = new Map((linkRows || []).map((r) => [r.sculpture_id, Number(r.link_count || 0)]));
  const revById = new Map((revRows || []).map((r) => [r.sculpture_id, Number(r.rev_count || 0)]));

  let objects = (scRows || []).map((s) => {
    const st = statById.get(s.id) || null;
    const inspectViews = Number(st?.views_all || 0);
    const interactions = Number(st?.interactions_all || 0);
    const totalDwellSec = round1(Number(st?.total_dwell_sec || 0));
    const avgInspectDwellSec = inspectViews > 0 ? round1(totalDwellSec / inspectViews) : 0;
    const rawUniqueInspectors = Number(actorsById.get(s.id) || 0);
    const uniqueInspectors =
      rawUniqueInspectors >= K_ANONYMITY_MIN_VISITORS
        ? rawUniqueInspectors
        : rawUniqueInspectors > 0
          ? '<3'
          : 0;
    const loadSamples = Number(st?.load_samples || 0);
    const avgLoadTimeMs = loadSamples > 0 ? round1(Number(st?.total_load_ms || 0) / loadSamples) : null;
    const snapshotCount = Math.max(Number(snapsById.get(s.id) || 0), Number(st?.snapshots_all || 0));
    const shareCount = Number(sharesById.get(s.id) || 0);
    const chatCount = Number(chatById.get(s.id) || 0);
    const trigInfo = trigById.get(s.id);
    const attachedTriggersCount = Number(trigInfo?.trigger_count || 0);
    const triggerFires = Number(trigInfo?.trigger_fires || 0);
    const attachedLinksCount = Number(linkById.get(s.id) || 0);
    const revisionCount = Math.max(Number(s.current_rev || 1), Number(revById.get(s.id) || 1));

    const modelType = s.model_format ? String(s.model_format).toLowerCase() : 'voxel';
    const distanceMeters =
      hasCoord && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lng))
        ? round1(haversineMeters(refLat, refLng, Number(s.lat), Number(s.lng)))
        : null;

    const engagementScore = round1(
      clamp(
        30 * satScore(inspectViews, 15) +
          25 * satScore(avgInspectDwellSec, 45) +
          15 * satScore(snapshotCount + shareCount, 8) +
          20 * satScore(triggerFires + interactions, 12) +
          10 * satScore(chatCount, 10),
        0,
        100
      )
    );

    const obj = {
      sculptureId: s.id,
      parcelId: normalizeParcelId(s.parcel_id),
      title: s.title || 'Untitled',
      modelType,
      layerRole: s.layer_role || 'artist_work',
      voxelCount: Number(s.voxel_count || 0),
      assetBytes: Number(s.byte_length || 0),
      polScore: Number(s.pol_score || 0),
      revisionCount,
      distanceMeters,
      engagementScore,
      engagement: {
        inspectViews,
        uniqueInspectors,
        interactions,
        totalInspectDwellSec: totalDwellSec,
        avgInspectDwellSec,
        snapshotCount,
        shareCount,
        chatCount,
        attachedTriggersCount,
        triggerFires,
        attachedLinksCount
      },
      performance: {
        avgLoadTimeMs,
        loadSamples
      },
      createdAt: s.created_at
    };

    if (isAuthenticated) {
      obj.placement = {
        dx: Number(s.dx || 0),
        dy: Number(s.dy || 0),
        dz: Number(s.dz || 0),
        yaw: Number(s.yaw || 0),
        scale: Number(s.model_scale || 1)
      };
    }

    return obj;
  });

  if (hasCoord && radiusMeters !== null) {
    objects = objects.filter((o) => o.distanceMeters !== null && o.distanceMeters <= radiusMeters);
  }
  if (modelTypeFilter && modelTypeFilter !== 'all') {
    if (modelTypeFilter === '3d' || modelTypeFilter === 'mesh' || modelTypeFilter === 'glb') {
      objects = objects.filter((o) => o.modelType !== 'voxel');
    } else {
      objects = objects.filter((o) => o.modelType === modelTypeFilter);
    }
  }
  if (hasTriggersOnly) {
    objects = objects.filter((o) => o.engagement.attachedTriggersCount > 0);
  }
  if (hasLinksOnly) {
    objects = objects.filter((o) => o.engagement.attachedLinksCount > 0);
  }

  objects.sort((a, b) => {
    switch (sortBy) {
      case 'inspect_views':
        return b.engagement.inspectViews - a.engagement.inspectViews;
      case 'avg_dwell_sec':
        return b.engagement.avgInspectDwellSec - a.engagement.avgInspectDwellSec;
      case 'snapshots':
        return b.engagement.snapshotCount - a.engagement.snapshotCount;
      case 'shares':
        return b.engagement.shareCount - a.engagement.shareCount;
      case 'trigger_fires':
        return b.engagement.triggerFires - a.engagement.triggerFires;
      case 'voxel_count':
        return b.voxelCount - a.voxelCount;
      case 'newest':
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      case 'engagement_score':
      default:
        return b.engagementScore - a.engagementScore || b.engagement.inspectViews - a.engagement.inspectViews;
    }
  });

  return {
    tier: isAuthenticated ? 'authenticated' : 'public',
    maxLimit,
    parcelId: cleanParcel || null,
    sortBy,
    totalMatched: objects.length,
    returnedCount: Math.min(objects.length, limit),
    privacy: {
      kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
      piiIncluded: false
    },
    objects: objects.slice(0, limit)
  };
}

/**
 * Phase 2: Activity, Trigger, Link/Portal, Quest, Consensus Key & Transport Action Analytics.
 */
export async function queryActivityAnalytics(
  db,
  params = {},
  { isAuthenticated = false, nowMs = Date.now() } = {}
) {
  await ensureLandAnalyticsTables(db);
  const cleanParcel = params?.parcelId ? normalizeParcelId(params.parcelId) : '';
  const categoryFilter = String(params?.category || '').trim().toLowerCase();
  const maxLimit = isAuthenticated ? AUTHENTICATED_MAX_LIMIT : PUBLIC_MAX_LIMIT;
  const defaultLimit = isAuthenticated ? 30 : 15;
  const limit = Math.round(clamp(Number(params?.limit || defaultLimit), 1, maxLimit));
  const sevenDaysAgoIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();

  const whereParcel = cleanParcel ? 'WHERE parcel_id = ?' : '';
  const parcelArgs = cleanParcel ? [cleanParcel] : [];

  const [
    activityRows,
    triggerRows,
    triggerAuditRows,
    linkRows,
    questRows,
    questCompletionRows,
    keyObjectRows,
    consensusSessionRows,
    transportRows,
    entityStatsRows,
    entityActorRows,
    landEngRows
  ] = await Promise.all([
    db
      .all(
        `SELECT * FROM land_activities ${whereParcel} ORDER BY play_count DESC, created_at DESC`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(
        `SELECT * FROM land_triggers ${whereParcel} ORDER BY fire_count DESC, created_at DESC`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(
        `SELECT trigger_id,
                SUM(CASE WHEN created_at >= ? AND event_type = 'fired' THEN 1 ELSE 0 END) AS fires_7d,
                SUM(CASE WHEN event_type IN ('unlock_failed', 'denied') THEN 1 ELSE 0 END) AS failed_attempts,
                SUM(CASE WHEN event_type = 'fired' THEN 1 ELSE 0 END) AS total_fired_logged
         FROM trigger_audit_log
         ${whereParcel}
         GROUP BY trigger_id`,
        [sevenDaysAgoIso, ...parcelArgs]
      )
      .catch(() => []),
    db
      .all(
        `SELECT * FROM entity_links ${whereParcel} ORDER BY created_at DESC`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(
        `SELECT * FROM land_quests ${whereParcel} ORDER BY completions_count DESC, created_at DESC`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(
        `SELECT quest_id,
                COUNT(*) AS cnt,
                AVG(voxel_count) AS avg_voxels,
                SUM(awakened_parcel) AS awakened_cnt
         FROM land_quest_completions
         ${whereParcel}
         GROUP BY quest_id`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(`SELECT * FROM physical_key_objects ${whereParcel}`, parcelArgs)
      .catch(() => []),
    db
      .all(
        `SELECT key_object_id,
                COUNT(*) AS sessions_opened,
                SUM(CASE WHEN status = 'reached' THEN 1 ELSE 0 END) AS sessions_reached
         FROM consensus_sessions
         ${whereParcel}
         GROUP BY key_object_id`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(
        `SELECT status, COUNT(*) AS cnt
         FROM transport_requests
         ${cleanParcel ? 'WHERE source_parcel_id = ? OR target_parcel_id = ?' : ''}
         GROUP BY status`,
        cleanParcel ? [cleanParcel, cleanParcel] : []
      )
      .catch(() => []),
    db
      .all(
        `SELECT * FROM entity_engagement_stats
         WHERE entity_type IN ('activity', 'trigger', 'link', 'quest', 'key_object')
         ${cleanParcel ? 'AND parcel_id = ?' : ''}`,
        parcelArgs
      )
      .catch(() => []),
    db
      .all(
        `SELECT entity_type, entity_id, COUNT(*) AS unique_actors
         FROM entity_engagement_actors
         WHERE entity_type IN ('activity', 'trigger', 'link', 'quest', 'key_object')
         GROUP BY entity_type, entity_id`
      )
      .catch(() => []),
    db
      .all(`SELECT parcel_id, total_visits_all FROM land_engagement_stats ${whereParcel}`, parcelArgs)
      .catch(() => [])
  ]);

  const statKey = (t, id) => `${t}:${id}`;
  const statMap = new Map((entityStatsRows || []).map((r) => [statKey(r.entity_type, r.entity_id), r]));
  const actorMap = new Map(
    (entityActorRows || []).map((r) => [statKey(r.entity_type, r.entity_id), Number(r.unique_actors || 0)])
  );
  const auditByTrigger = new Map((triggerAuditRows || []).map((r) => [r.trigger_id, r]));
  const questCompMap = new Map((questCompletionRows || []).map((r) => [r.quest_id, r]));
  const consensusByKey = new Map((consensusSessionRows || []).map((r) => [r.key_object_id, r]));
  const visitsByParcel = new Map(
    (landEngRows || []).map((r) => [normalizeParcelId(r.parcel_id), Number(r.total_visits_all || 0)])
  );

  // 1. Activities
  let activities = (activityRows || [])
    .filter((a) => !categoryFilter || String(a.category || '').toLowerCase() === categoryFilter)
    .map((a) => {
      const st = statMap.get(statKey('activity', a.id));
      const def = parseJsonSafe(a.definition_json, {});
      const playCount = Math.max(Number(a.play_count || 0), Number(st?.views_all || 0) + Number(st?.interactions_all || 0));
      const completionCount = Math.max(Number(a.completion_count || 0), Number(st?.completions_all || 0));
      const completionRatePct =
        playCount > 0 ? round1(clamp((completionCount / playCount) * 100, 0, 100)) : 0;
      const avgCompletionSec =
        Number(st?.completions_all || 0) > 0
          ? round1(Number(st?.total_completion_sec || 0) / Number(st.completions_all))
          : null;
      const rawUniquePlayers = Number(actorMap.get(statKey('activity', a.id)) || 0);
      const uniquePlayers =
        rawUniquePlayers >= K_ANONYMITY_MIN_VISITORS
          ? rawUniquePlayers
          : rawUniquePlayers > 0
            ? '<3'
            : 0;

      const dropOffMap = parseJsonSafe(st?.drop_off_json, {});
      const dropEntries = Object.entries(dropOffMap)
        .map(([step, count]) => ({ step, count: Number(count || 0) }))
        .filter((e) => e.count > 0)
        .sort((x, y) => y.count - x.count);
      const totalDropOffs = dropEntries.reduce((acc, e) => acc + e.count, 0);

      const rec = {
        activityId: a.id,
        parcelId: normalizeParcelId(a.parcel_id),
        title: a.title,
        category: a.category || 'discovery',
        difficulty: a.difficulty || 'simple',
        status: a.status || 'active',
        playCount,
        completionCount,
        completionRatePct,
        uniquePlayers,
        avgCompletionSec,
        topDropOffStep: totalDropOffs >= K_ANONYMITY_MIN_VISITORS && dropEntries[0] ? dropEntries[0].step : null,
        stepsCount: Array.isArray(def.steps) ? def.steps.length : 0,
        triggersCount: Array.isArray(def.triggers) ? def.triggers.length : 0,
        linksCount: Array.isArray(def.links) ? def.links.length : 0,
        createdAt: a.created_at
      };
      if (isAuthenticated && totalDropOffs >= K_ANONYMITY_MIN_VISITORS) {
        rec.dropOffByStep = dropOffMap;
      }
      return rec;
    });
  activities = activities.slice(0, limit);

  // 2. Triggers
  const triggers = (triggerRows || []).slice(0, limit).map((t) => {
    const aud = auditByTrigger.get(t.id);
    const pid = normalizeParcelId(t.parcel_id);
    const fireCountAll = Number(t.fire_count || 0);
    const fireCount7d = Number(aud?.fires_7d || 0);
    const failedAttempts = Number(aud?.failed_attempts || 0);
    const totalAttempts = Math.max(fireCountAll, Number(aud?.total_fired_logged || 0)) + failedAttempts;
    const unlockSuccessRatePct =
      totalAttempts > 0 ? round1(clamp(((totalAttempts - failedAttempts) / totalAttempts) * 100, 0, 100)) : null;
    const parcelVisits = Number(visitsByParcel.get(pid) || 0);
    const fireRatePerLandVisit = parcelVisits > 0 ? round2(fireCountAll / parcelVisits) : null;

    return {
      triggerId: t.id,
      parcelId: pid,
      sculptureId: t.sculpture_id || '',
      name: t.name,
      triggerType: t.trigger_type,
      actionType: t.action_type,
      isHidden: Number(t.is_hidden || 0) === 1,
      unlockMode: t.unlock_mode || 'none',
      enabled: Number(t.enabled || 0) === 1,
      fireCountAll,
      fireCount7d,
      unlockSuccessRatePct,
      fireRatePerLandVisit,
      lastFiredAt: t.last_fired_at || ''
    };
  });

  // 3. Links & Portal Traffic Graph
  const portalTrafficEdges = [];
  const links = (linkRows || []).slice(0, limit).map((l) => {
    const st = statMap.get(statKey('link', l.id));
    const clicks = Number(st?.clicks_all || 0) + Number(st?.interactions_all || 0);
    const rawUniqueClickers = Number(actorMap.get(statKey('link', l.id)) || 0);
    const uniqueClickers =
      rawUniqueClickers >= K_ANONYMITY_MIN_VISITORS
        ? rawUniqueClickers
        : rawUniqueClickers > 0
          ? '<3'
          : 0;
    const srcPid = normalizeParcelId(l.parcel_id);
    const dstPid = normalizeParcelId(l.target_parcel_id);
    const isPortal = Boolean(dstPid) || l.link_type === 'parcel_portal' || l.link_type === 'portal';
    if (isPortal && dstPid) {
      portalTrafficEdges.push({
        linkId: l.id,
        fromParcelId: srcPid,
        toParcelId: dstPid,
        title: l.title,
        direction: l.direction || 'bidirectional',
        clicks
      });
    }
    return {
      linkId: l.id,
      parcelId: srcPid,
      sculptureId: l.sculpture_id || '',
      title: l.title,
      linkType: l.link_type || 'web',
      direction: l.direction || 'bidirectional',
      targetParcelId: dstPid || '',
      isPortal,
      clicks,
      uniqueClickers
    };
  });
  portalTrafficEdges.sort((a, b) => b.clicks - a.clicks);

  // 4. Quests
  const quests = (questRows || []).slice(0, limit).map((q) => {
    const comp = questCompMap.get(q.id);
    const maxC = Math.max(1, Number(q.max_completions || 10));
    const compC = Number(q.completions_count || 0);
    let openSlotsCount = 0;
    try {
      const slots = JSON.parse(q.slot_offsets_json || '[]');
      if (Array.isArray(slots)) openSlotsCount = slots.filter((s) => !s?.claimedBySculptureId).length;
    } catch {
      openSlotsCount = 0;
    }
    return {
      questId: q.id,
      parcelId: normalizeParcelId(q.parcel_id),
      title: q.title,
      theme: q.theme || 'open',
      status: q.status || 'open',
      bountyEth: Number(q.bounty_eth || 0),
      completionsCount: compC,
      maxCompletions: maxC,
      fillRatePct: round1(clamp((compC / maxC) * 100, 0, 100)),
      openSlotsCount,
      avgVoxelsSubmitted: comp ? round1(Number(comp.avg_voxels || 0)) : 0,
      awakenedParcelCount: comp ? Number(comp.awakened_cnt || 0) : 0
    };
  });

  // 5. Physical Consensus Keys
  const consensusKeys = (keyObjectRows || []).slice(0, limit).map((k) => {
    const cs = consensusByKey.get(k.id);
    const opened = Number(cs?.sessions_opened || 0);
    const reached = Math.max(Number(cs?.sessions_reached || 0), Number(k.consensus_count || 0));
    return {
      keyObjectId: k.id,
      parcelId: normalizeParcelId(k.parcel_id),
      name: k.name,
      objectCategory: k.object_category || 'custom',
      requiredCameras: Number(k.required_cameras || 2),
      consensusCount: Number(k.consensus_count || 0),
      sessionsOpened: opened,
      sessionsReached: reached,
      consensusSuccessRatePct: opened > 0 ? round1(clamp((reached / opened) * 100, 0, 100)) : null
    };
  });

  // 6. Transport Requests Summary
  const transportCounts = Object.fromEntries(
    (transportRows || []).map((r) => [String(r.status || 'unknown'), Number(r.cnt || 0)])
  );
  const transports = {
    totalRequests: Object.values(transportCounts).reduce((a, b) => a + b, 0),
    executedCount: Number(transportCounts.executed || 0),
    pendingCount: Number(transportCounts.pending || 0),
    rejectedCount: Number(transportCounts.rejected || 0)
  };

  const totalActivityPlays = activities.reduce((acc, a) => acc + a.playCount, 0);
  const totalActivityCompletions = activities.reduce((acc, a) => acc + a.completionCount, 0);
  const totalTriggerFires = triggers.reduce((acc, t) => acc + t.fireCountAll, 0);
  const totalLinkClicks = links.reduce((acc, l) => acc + l.clicks, 0);

  return {
    tier: isAuthenticated ? 'authenticated' : 'public',
    maxLimit,
    scope: cleanParcel ? { parcelId: cleanParcel } : { global: true },
    privacy: {
      kAnonymityMinVisitors: K_ANONYMITY_MIN_VISITORS,
      piiIncluded: false
    },
    summary: {
      activitiesCount: activities.length,
      totalActivityPlays,
      totalActivityCompletions,
      overallActivityCompletionRatePct:
        totalActivityPlays > 0
          ? round1(clamp((totalActivityCompletions / totalActivityPlays) * 100, 0, 100))
          : 0,
      triggersCount: triggers.length,
      totalTriggerFires,
      linksCount: links.length,
      portalEdgesCount: portalTrafficEdges.length,
      totalLinkClicks,
      questsCount: quests.length,
      consensusKeysCount: consensusKeys.length,
      transports
    },
    activities,
    triggers,
    links,
    portalTrafficEdges: isAuthenticated ? portalTrafficEdges.slice(0, 50) : portalTrafficEdges.slice(0, 15),
    quests,
    consensusKeys,
    transports
  };
}
