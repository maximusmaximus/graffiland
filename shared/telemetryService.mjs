// @ts-check
/**
 * Shared privacy-by-design client sensor & micro-funnel telemetry service.
 * Zero Node-only imports so Cloudflare Workers (D1) and Node Express (SQLite) run identically.
 *
 * Guardrails:
 * - Strictly whitelists event names and strips any PII / raw coordinates / raw imagery keys.
 * - Truncates geohashes to <= 6 chars (~100m coarse bucketing).
 * - Clamps batch size (<= 30 events) and serialized property size (<= 2048 bytes).
 * - Aggregates daily rollups and prunes raw events older than 14 days via Worker cron.
 */
import { checkRateLimit } from './monitoringService.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

export const TELEMETRY_SCHEMA_VERSION = '1.0.0';
export const TELEMETRY_MAX_BATCH_EVENTS = 30;
export const TELEMETRY_MAX_PROPS_BYTES = 2048;
export const TELEMETRY_RAW_RETENTION_DAYS = 14;

export const ALLOWED_TELEMETRY_EVENTS = new Set([
  'session_hardware_cap',
  'calibration_stage_change',
  'calibration_abandoned',
  'hud_help_friction',
  'stroke_completed',
  'tracking_drift_event',
  'relocalization_outcome',
  'perf_health_heartbeat',
  'land_mint_funnel',
  'webgl_context_event',
  'mobile_reload_recovered'
]);

const FORBIDDEN_PROP_KEYS = new Set([
  'lat',
  'lng',
  'lon',
  'latitude',
  'longitude',
  'email',
  'token',
  'jwt',
  'password',
  'authorization',
  'auth',
  'cookie',
  'ip',
  'ip_address',
  'serial',
  'device_serial',
  'frame',
  'image',
  'data_url',
  'dataurl',
  'pixels',
  'raw_frame',
  'wallet_private_key',
  'private_key'
]);

const BASE32_GEOHASH_RE = /^[0-9b-hjkmnp-z]+$/;

function cleanToken(val, maxLen = 64) {
  return String(val ?? '')
    .trim()
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, maxLen);
}

/**
 * Truncates any geohash string to a 6-character coarse bucket (~100m precision).
 * Returns '' if invalid.
 * @param {any} raw
 * @returns {string}
 */
export function sanitizeGeohash6(raw) {
  const clean = String(raw ?? '')
    .trim()
    .toLowerCase()
    .slice(0, 6);
  if (!clean || !BASE32_GEOHASH_RE.test(clean)) return '';
  return clean;
}

function finiteOrNull(val, { min = -1e9, max = 1e9 } = {}) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, Math.round(n * 1000) / 1000));
}

/**
 * Recursively strips forbidden PII / coordinate / imagery keys and bounds string/array sizes.
 * @param {any} rawProps
 * @returns {Record<string, any>}
 */
export function sanitizeTelemetryProps(rawProps) {
  if (!rawProps || typeof rawProps !== 'object' || Array.isArray(rawProps)) {
    return {};
  }
  /** @type {Record<string, any>} */
  const out = {};
  let keyCount = 0;
  for (const [rawKey, rawVal] of Object.entries(rawProps)) {
    if (keyCount >= 28) break;
    const key = cleanToken(rawKey, 48).replace(/[^a-zA-Z0-9_.-]/g, '_');
    if (!key) continue;
    const lowerKey = key.toLowerCase();
    if (FORBIDDEN_PROP_KEYS.has(lowerKey)) continue;
    if (lowerKey === 'geohash' || lowerKey === 'geohash_6') {
      const gh = sanitizeGeohash6(rawVal);
      if (gh) {
        out.geohash_6 = gh;
        keyCount += 1;
      }
      continue;
    }
    if (rawVal === null || rawVal === undefined) continue;
    if (typeof rawVal === 'boolean') {
      out[key] = rawVal;
      keyCount += 1;
    } else if (typeof rawVal === 'number') {
      if (Number.isFinite(rawVal)) {
        out[key] = Math.round(rawVal * 1000) / 1000;
        keyCount += 1;
      }
    } else if (typeof rawVal === 'string') {
      const cleaned = cleanToken(rawVal, 120);
      if (cleaned && !/^data:image\//i.test(cleaned)) {
        out[key] = cleaned;
        keyCount += 1;
      }
    }
  }
  return out;
}

/**
 * Validates and normalizes an incoming client telemetry batch payload.
 * @param {any} body
 * @param {number} [nowMs]
 */
export function normalizeTelemetryBatch(body, nowMs = Date.now()) {
  const sessionId = cleanToken(body?.session_id || body?.sessionId, 64);
  const anonId = cleanToken(body?.anon_id || body?.user_id || body?.anonId, 64);
  const appVersion = cleanToken(body?.app_version || body?.appVersion, 32);
  const rawEvents = Array.isArray(body?.events) ? body.events : [];

  if (!sessionId) {
    return { ok: false, error: 'Missing session_id', events: [] };
  }

  const maxAgeMs = 7 * 24 * 60 * 60 * 1000;
  const maxFutureMs = 5 * 60 * 1000;
  const normalized = [];

  for (const rawEv of rawEvents.slice(0, TELEMETRY_MAX_BATCH_EVENTS)) {
    if (!rawEv || typeof rawEv !== 'object') continue;
    const eventName = cleanToken(rawEv.event_name || rawEv.eventName, 48).toLowerCase();
    if (!ALLOWED_TELEMETRY_EVENTS.has(eventName)) continue;

    const rawTs = Number(rawEv.ts_ms ?? rawEv.tsMs ?? nowMs);
    const tsMs =
      Number.isFinite(rawTs) && rawTs >= nowMs - maxAgeMs && rawTs <= nowMs + maxFutureMs
        ? Math.round(rawTs)
        : nowMs;

    const props = sanitizeTelemetryProps(rawEv.props);
    let propsJson = JSON.stringify(props);
    if (propsJson.length > TELEMETRY_MAX_PROPS_BYTES) {
      propsJson = '{}';
    }

    const deviceClass = cleanToken(props.device_class || body?.device_class || 'unknown', 24).toLowerCase() || 'unknown';
    const osFamily = cleanToken(props.os_family || body?.os_family || 'unknown', 24).toLowerCase() || 'unknown';
    const browserFamily =
      cleanToken(props.browser_family || body?.browser_family || 'unknown', 24).toLowerCase() || 'unknown';
    const routedMode = cleanToken(props.routed_mode || '', 40).toLowerCase();
    const blockingSensor = cleanToken(props.blocking_sensor || '', 40).toLowerCase();
    const fromState = cleanToken(props.from_state || '', 40);
    const toState = cleanToken(props.to_state || '', 40);
    const parcelId = cleanToken(props.parcel_id || '', 40).toUpperCase();
    const geohash6 = sanitizeGeohash6(props.geohash_6 || props.geohash || '');
    const durationMs = finiteOrNull(
      props.elapsed_ms ?? props.total_wait_ms ?? props.duration_ms ?? props.recovery_ms ?? props.elapsed_since_cam_ms,
      { min: 0, max: 3_600_000 }
    );
    const numericMetric = finiteOrNull(
      props.fps_p95 ?? props.orb_inliers ?? props.orb_keypoints ?? props.points_used ?? props.pose_delta_m,
      { min: 0, max: 1_000_000 }
    );

    normalized.push({
      sessionId,
      anonId,
      appVersion,
      eventName,
      deviceClass,
      osFamily,
      browserFamily,
      routedMode,
      blockingSensor,
      fromState,
      toState,
      parcelId,
      geohash6,
      durationMs,
      numericMetric,
      propsJson,
      tsMs
    });
  }

  return { ok: true, error: '', events: normalized };
}

/**
 * Ingests a privacy-safe batch of client sensor & UX funnel events into D1/SQLite.
 * @param {DbAdapter} db
 * @param {any} body
 * @param {{ actorKey?: string, skipRateLimit?: boolean }} [opts]
 */
export async function ingestTelemetryBatch(db, body, { actorKey = 'anon', skipRateLimit = false } = {}) {
  if (!db) {
    return { accepted: 0, dropped: 0 };
  }
  const nowMs = Date.now();
  const parsed = normalizeTelemetryBatch(body, nowMs);
  if (!parsed.ok) {
    /** @type {any} */
    const err = new Error(parsed.error || 'Invalid telemetry payload');
    err.statusCode = 400;
    throw err;
  }

  if (!skipRateLimit) {
    const rateKey = cleanToken(actorKey || parsed.events[0]?.sessionId || 'anon', 80) || 'anon';
    await checkRateLimit(db, {
      scope: 'telemetry_batch',
      key: rateKey,
      windowSec: 60,
      maxRequests: 600
    });
  }

  const rawCount = Array.isArray(body?.events) ? body.events.length : 0;
  if (parsed.events.length === 0) {
    return { accepted: 0, dropped: rawCount };
  }

  const createdAt = new Date(nowMs).toISOString();
  let accepted = 0;
  for (const ev of parsed.events) {
    const id = `tel_${globalThis.crypto.randomUUID()}`;
    await db.run(
      `INSERT INTO client_telemetry_events (
        id, session_id, anon_id, app_version, event_name,
        device_class, os_family, browser_family, routed_mode, blocking_sensor,
        from_state, to_state, parcel_id, geohash_6, duration_ms, numeric_metric,
        props_json, ts_ms, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        ev.sessionId,
        ev.anonId,
        ev.appVersion,
        ev.eventName,
        ev.deviceClass,
        ev.osFamily,
        ev.browserFamily,
        ev.routedMode,
        ev.blockingSensor,
        ev.fromState,
        ev.toState,
        ev.parcelId,
        ev.geohash6,
        ev.durationMs,
        ev.numericMetric,
        ev.propsJson,
        ev.tsMs,
        createdAt
      ]
    );
    accepted += 1;
  }

  return {
    accepted,
    dropped: Math.max(0, rawCount - accepted)
  };
}

function safeJsonParse(raw, fallback = {}) {
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function roundPct(num, den) {
  if (!den || den <= 0) return 0;
  return Math.round((num / den) * 1000) / 10;
}

function computeMedian(values) {
  if (!values.length) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const med = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return Math.round(med);
}

/**
 * Aggregates raw client telemetry rows into structured funnel, blocker, friction & perf metrics.
 * Works identically across SQLite and Cloudflare D1 without BigQuery-specific SQL functions.
 * @param {any[]} rows
 */
export function summarizeTelemetryRows(rows = []) {
  /** @type {Map<string, any>} */
  const sessions = new Map();
  /** @type {Map<string, { count: number, waitSumMs: number, waitCount: number }>} */
  const blockerCounts = new Map();
  /** @type {Map<string, number>} */
  const helpTipCounts = new Map();
  let helpFrictionTotal = 0;
  let driftEvents = 0;
  let autoRecoveredDrifts = 0;
  /** @type {Set<string>} */
  const driftSessions = new Set();
  const driftByKind = { compass: 0, gps: 0, combined: 0, other: 0 };
  /** @type {Map<string, number>} */
  const driftReasonCounts = new Map();
  /** @type {Map<string, number>} */
  const driftRecoilBySession = new Map();
  /** @type {Map<string, { events: number, kinds: Set<string> }>} */
  const driftHotspotMap = new Map();
  let driftRawAccSum = 0;
  let driftRawAccCount = 0;
  let relocAttempts = 0;
  let relocSuccesses = 0;
  let fpsSum = 0;
  let fpsCount = 0;
  const lockDurationsMs = [];

  // Mobile WebGL context loss & unexpected reload recovery stability diagnostics
  let webglLostEvents = 0;
  let webglRestoredEvents = 0;
  let webglCreateFailures = 0;
  /** @type {Set<string>} */
  const webglAffectedSessions = new Set();
  let reloadRecoveries = 0;
  let reloadRecoveredVoxels = 0;
  let reloadRecoveredCatalogModels = 0;
  let reloadDuringPublish = 0;
  /** @type {Set<string>} */
  const reloadRecoveredSessions = new Set();
  /** @type {Map<string, { osFamily: string, webglLost: number, reloadRecoveries: number }>} */
  const stabilityByOsMap = new Map();
  /** @type {Map<string, { surface: string, webglLost: number, webglRestored: number, createFailures: number }>} */
  const stabilityBySurfaceMap = new Map();
  /** @type {Map<string, { events: number, webglLost: number, reloadRecoveries: number }>} */
  const stabilityHotspotMap = new Map();

  for (const row of rows || []) {
    const sid = String(row.session_id || '');
    if (!sid) continue;
    let sess = sessions.get(sid);
    if (!sess) {
      sess = {
        sessionId: sid,
        day: new Date(Number(row.ts_ms || Date.now())).toISOString().slice(0, 10),
        deviceClass: 'unknown',
        osFamily: 'unknown',
        browserFamily: 'unknown',
        desktopFallback: false,
        calibrationStarted: false,
        calibrationLocked: false,
        calibrationAbandoned: false,
        firstStroke: false,
        mintConfirmed: false
      };
      sessions.set(sid, sess);
    }

    if (row.device_class && row.device_class !== 'unknown') sess.deviceClass = row.device_class;
    if (row.os_family && row.os_family !== 'unknown') sess.osFamily = row.os_family;
    if (row.browser_family && row.browser_family !== 'unknown') sess.browserFamily = row.browser_family;

    const props = safeJsonParse(row.props_json, {});
    const evName = String(row.event_name || '');

    if (evName === 'session_hardware_cap') {
      if (row.routed_mode === 'desktop_fallback_no_rear_cam') {
        sess.desktopFallback = true;
      }
    } else if (evName === 'calibration_stage_change') {
      const toState = String(row.to_state || props.to_state || '').toLowerCase();
      if (toState === 'calibrating' || toState === 's2_diagnostic_scan' || toState === 'scanning') {
        sess.calibrationStarted = true;
      }
      if (toState === 'calibrated' || toState === 's4_world_lock_6dof') {
        sess.calibrationStarted = true;
        sess.calibrationLocked = true;
        const dur = Number(row.duration_ms ?? props.elapsed_ms);
        if (Number.isFinite(dur) && dur > 0) {
          lockDurationsMs.push(dur);
        }
      }
    } else if (evName === 'calibration_abandoned') {
      sess.calibrationStarted = true;
      sess.calibrationAbandoned = true;
      const blocker = String(row.blocking_sensor || props.blocking_sensor || 'unknown').toLowerCase() || 'unknown';
      const cur = blockerCounts.get(blocker) || { count: 0, waitSumMs: 0, waitCount: 0 };
      cur.count += 1;
      const waitMs = Number(row.duration_ms ?? props.total_wait_ms);
      if (Number.isFinite(waitMs) && waitMs > 0) {
        cur.waitSumMs += waitMs;
        cur.waitCount += 1;
      }
      blockerCounts.set(blocker, cur);
    } else if (evName === 'hud_help_friction') {
      helpFrictionTotal += 1;
      const tip = cleanToken(props.tip_title || props.title || 'Unknown Tip', 80) || 'Unknown Tip';
      helpTipCounts.set(tip, (helpTipCounts.get(tip) || 0) + 1);
    } else if (evName === 'stroke_completed') {
      sess.firstStroke = true;
    } else if (evName === 'land_mint_funnel') {
      const step = String(props.step_num || props.step || '').toLowerCase();
      if (step === 'mint_confirmed' || step === 'published') {
        sess.mintConfirmed = true;
      }
    } else if (evName === 'tracking_drift_event') {
      driftEvents += 1;
      driftSessions.add(sid);
      if (props.auto_recovered_bool === true) {
        autoRecoveredDrifts += 1;
      }
      const kindRaw = String(props.kind || '').trim().toLowerCase();
      if (kindRaw === 'compass' || kindRaw === 'gps' || kindRaw === 'combined') {
        driftByKind[kindRaw] += 1;
      } else if (props.magnetic_interference === true && props.gps_interference === true) {
        driftByKind.combined += 1;
      } else if (props.magnetic_interference === true) {
        driftByKind.compass += 1;
      } else if (props.gps_interference === true) {
        driftByKind.gps += 1;
      } else {
        driftByKind.other += 1;
      }
      const reasonRaw = cleanToken(props.reason || kindRaw || 'unknown', 48).toLowerCase() || 'unknown';
      driftReasonCounts.set(reasonRaw, (driftReasonCounts.get(reasonRaw) || 0) + 1);
      const recoilCount = Number(props.recoil_rejected_count);
      if (Number.isFinite(recoilCount) && recoilCount > 0) {
        const prevMax = driftRecoilBySession.get(sid) || 0;
        if (recoilCount > prevMax) driftRecoilBySession.set(sid, Math.round(recoilCount));
      }
      const rawGpsAcc = Number(props.raw_gps_accuracy_m);
      if (Number.isFinite(rawGpsAcc) && rawGpsAcc > 0 && rawGpsAcc <= 500) {
        driftRawAccSum += rawGpsAcc;
        driftRawAccCount += 1;
      }
      const gh6 = sanitizeGeohash6(row.geohash_6 || props.geohash_6 || '');
      if (gh6) {
        let spot = driftHotspotMap.get(gh6);
        if (!spot) {
          spot = { events: 0, kinds: new Set() };
          driftHotspotMap.set(gh6, spot);
        }
        spot.events += 1;
        if (kindRaw) spot.kinds.add(kindRaw);
      }
    } else if (evName === 'relocalization_outcome') {
      relocAttempts += 1;
      if (props.locked_bool === true || props.success === true) {
        relocSuccesses += 1;
      }
    } else if (evName === 'perf_health_heartbeat') {
      const fps = Number(props.fps_p95 ?? row.numeric_metric);
      if (Number.isFinite(fps) && fps > 0 && fps <= 240) {
        fpsSum += fps;
        fpsCount += 1;
      }
    } else if (evName === 'webgl_context_event') {
      const phase = String(props.phase || '').trim().toLowerCase();
      const surface = cleanToken(props.surface || 'unknown', 40).toLowerCase() || 'unknown';
      const osKey = String(row.os_family || sess.osFamily || 'unknown').toLowerCase() || 'unknown';
      let surfEntry = stabilityBySurfaceMap.get(surface);
      if (!surfEntry) {
        surfEntry = { surface, webglLost: 0, webglRestored: 0, createFailures: 0 };
        stabilityBySurfaceMap.set(surface, surfEntry);
      }
      if (phase === 'lost') {
        webglLostEvents += 1;
        surfEntry.webglLost += 1;
        webglAffectedSessions.add(sid);
        let osEntry = stabilityByOsMap.get(osKey);
        if (!osEntry) {
          osEntry = { osFamily: osKey, webglLost: 0, reloadRecoveries: 0 };
          stabilityByOsMap.set(osKey, osEntry);
        }
        osEntry.webglLost += 1;
        const gh6 = sanitizeGeohash6(row.geohash_6 || props.geohash_6 || props.geohash);
        if (gh6) {
          let spot = stabilityHotspotMap.get(gh6);
          if (!spot) {
            spot = { events: 0, webglLost: 0, reloadRecoveries: 0 };
            stabilityHotspotMap.set(gh6, spot);
          }
          spot.events += 1;
          spot.webglLost += 1;
        }
      } else if (phase === 'restored' || phase === 'recovered') {
        webglRestoredEvents += 1;
        surfEntry.webglRestored += 1;
      } else if (phase === 'create_failed') {
        webglCreateFailures += 1;
        surfEntry.createFailures += 1;
        webglAffectedSessions.add(sid);
      }
    } else if (evName === 'mobile_reload_recovered') {
      reloadRecoveries += 1;
      reloadRecoveredSessions.add(sid);
      const kind = String(props.restored_kind || '').trim().toLowerCase();
      if (kind === 'voxels' || kind === 'both' || Number(props.voxel_count || 0) > 0) {
        reloadRecoveredVoxels += 1;
      }
      if (kind === 'catalog_model' || kind === 'both' || props.had_placed_model === true) {
        reloadRecoveredCatalogModels += 1;
      }
      if (props.had_publish_open === true) {
        reloadDuringPublish += 1;
      }
      const osKey = String(row.os_family || sess.osFamily || 'unknown').toLowerCase() || 'unknown';
      let osEntry = stabilityByOsMap.get(osKey);
      if (!osEntry) {
        osEntry = { osFamily: osKey, webglLost: 0, reloadRecoveries: 0 };
        stabilityByOsMap.set(osKey, osEntry);
      }
      osEntry.reloadRecoveries += 1;
      const gh6 = sanitizeGeohash6(row.geohash_6 || props.geohash_6 || props.geohash);
      if (gh6) {
        let spot = stabilityHotspotMap.get(gh6);
        if (!spot) {
          spot = { events: 0, webglLost: 0, reloadRecoveries: 0 };
          stabilityHotspotMap.set(gh6, spot);
        }
        spot.events += 1;
        spot.reloadRecoveries += 1;
      }
    }
  }

  let totalSessions = 0;
  let calibrationStarted = 0;
  let calibrationLocked = 0;
  let calibrationAbandoned = 0;
  let firstStrokeSessions = 0;
  let mintConfirmedSessions = 0;
  let desktopFallbackSessions = 0;

  /** @type {Map<string, any>} */
  const deviceMap = new Map();
  for (const sess of sessions.values()) {
    totalSessions += 1;
    if (sess.calibrationStarted) calibrationStarted += 1;
    if (sess.calibrationLocked) calibrationLocked += 1;
    if (sess.calibrationAbandoned && !sess.calibrationLocked) calibrationAbandoned += 1;
    if (sess.firstStroke) firstStrokeSessions += 1;
    if (sess.mintConfirmed) mintConfirmedSessions += 1;
    if (sess.desktopFallback) desktopFallbackSessions += 1;

    const dc = sess.deviceClass || 'unknown';
    let entry = deviceMap.get(dc);
    if (!entry) {
      entry = {
        deviceClass: dc,
        sessions: 0,
        calibrationStarted: 0,
        calibrationLocked: 0,
        abandoned: 0,
        firstStroke: 0,
        minted: 0,
        desktopFallback: 0
      };
      deviceMap.set(dc, entry);
    }
    entry.sessions += 1;
    if (sess.calibrationStarted) entry.calibrationStarted += 1;
    if (sess.calibrationLocked) entry.calibrationLocked += 1;
    if (sess.calibrationAbandoned && !sess.calibrationLocked) entry.abandoned += 1;
    if (sess.firstStroke) entry.firstStroke += 1;
    if (sess.mintConfirmed) entry.minted += 1;
    if (sess.desktopFallback) entry.desktopFallback += 1;
  }

  const byDeviceClass = Array.from(deviceMap.values())
    .map((d) => ({
      ...d,
      lockPct: roundPct(d.calibrationLocked, d.calibrationStarted || d.sessions)
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const byBlockingSensor = Array.from(blockerCounts.entries())
    .map(([blockingSensor, stats]) => ({
      blockingSensor,
      abandonedSessions: stats.count,
      avgWaitSec: stats.waitCount > 0 ? Math.round((stats.waitSumMs / stats.waitCount / 1000) * 10) / 10 : 0
    }))
    .sort((a, b) => b.abandonedSessions - a.abandonedSessions);

  const topHelpFriction = Array.from(helpTipCounts.entries())
    .map(([tipTitle, taps]) => ({ tipTitle, taps }))
    .sort((a, b) => b.taps - a.taps)
    .slice(0, 10);

  let recoilRejectedTotal = 0;
  for (const cnt of driftRecoilBySession.values()) {
    recoilRejectedTotal += cnt;
  }
  const driftByReason = Array.from(driftReasonCounts.entries())
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const driftHotspots = Array.from(driftHotspotMap.entries())
    .map(([geohash6, info]) => ({
      geohash6,
      events: info.events,
      kinds: Array.from(info.kinds)
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 6);

  const stabilityByOs = Array.from(stabilityByOsMap.values()).sort(
    (a, b) => b.webglLost + b.reloadRecoveries - (a.webglLost + a.reloadRecoveries)
  );
  const stabilityBySurface = Array.from(stabilityBySurfaceMap.values()).sort(
    (a, b) => b.webglLost + b.createFailures - (a.webglLost + a.createFailures)
  );
  const stabilityHotspots = Array.from(stabilityHotspotMap.entries())
    .map(([geohash6, info]) => ({
      geohash6,
      events: info.events,
      webglLost: info.webglLost,
      reloadRecoveries: info.reloadRecoveries
    }))
    .sort((a, b) => b.events - a.events)
    .slice(0, 6);

  return {
    totalEvents: (rows || []).length,
    totalSessions,
    funnel: {
      totalSessions,
      calibrationStarted,
      calibrationLocked,
      calibrationLockPct: roundPct(calibrationLocked, calibrationStarted || totalSessions),
      calibrationAbandoned,
      firstStrokeSessions,
      firstStrokePct: roundPct(firstStrokeSessions, calibrationLocked || totalSessions),
      mintConfirmedSessions,
      strokeToMintPct: roundPct(mintConfirmedSessions, firstStrokeSessions),
      medianLockMs: computeMedian(lockDurationsMs)
    },
    desktopFallbackSessions,
    helpFrictionTotal,
    byDeviceClass,
    byBlockingSensor,
    topHelpFriction,
    drift: {
      events: driftEvents,
      affectedSessions: driftSessions.size,
      autoRecovered: autoRecoveredDrifts,
      autoRecoverPct: roundPct(autoRecoveredDrifts, driftEvents),
      byKind: driftByKind,
      recoilRejectedTotal,
      avgRawGpsAccuracyM:
        driftRawAccCount > 0 ? Math.round((driftRawAccSum / driftRawAccCount) * 10) / 10 : null,
      byReason: driftByReason,
      hotspots: driftHotspots
    },
    stability: {
      webglLostEvents,
      webglRestoredEvents,
      webglCreateFailures,
      webglAffectedSessions: webglAffectedSessions.size,
      reloadRecoveries,
      reloadRecoveredVoxels,
      reloadRecoveredCatalogModels,
      reloadDuringPublish,
      reloadRecoveredSessions: reloadRecoveredSessions.size,
      byOsFamily: stabilityByOs,
      bySurface: stabilityBySurface,
      hotspots: stabilityHotspots
    },
    relocalization: {
      attempts: relocAttempts,
      successes: relocSuccesses,
      successPct: roundPct(relocSuccesses, relocAttempts)
    },
    perf: {
      heartbeats: fpsCount,
      avgFpsP95: fpsCount > 0 ? Math.round((fpsSum / fpsCount) * 10) / 10 : null
    }
  };
}

/**
 * Computes the live admin funnel & sensor diagnostics report for the last `days` days.
 * @param {DbAdapter} db
 * @param {{ days?: number }} [opts]
 */
export async function getTelemetryFunnelSummary(db, { days = TELEMETRY_RAW_RETENTION_DAYS } = {}) {
  const windowDays = Math.max(1, Math.min(30, Math.round(Number(days) || TELEMETRY_RAW_RETENTION_DAYS)));
  const empty = { windowDays, ...summarizeTelemetryRows([]) };
  if (!db) return empty;
  const cutoffMs = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  try {
    const rows = await db.all(
      `SELECT session_id, event_name, device_class, os_family, browser_family,
              routed_mode, blocking_sensor, from_state, to_state, geohash_6, duration_ms,
              numeric_metric, props_json, ts_ms
       FROM client_telemetry_events
       WHERE ts_ms >= ?
       ORDER BY ts_ms ASC
       LIMIT 15000`,
      [cutoffMs]
    );
    return { windowDays, ...summarizeTelemetryRows(rows || []) };
  } catch {
    return empty;
  }
}

/**
 * Runs inside the 30-minute Worker cron: rolls up recent raw events into `telemetry_daily_rollups`
 * and prunes raw `client_telemetry_events` older than `retentionDays` (default 14 days).
 * @param {DbAdapter} db
 * @param {{ retentionDays?: number, nowMs?: number }} [opts]
 */
export async function rollupAndPruneTelemetry(
  db,
  { retentionDays = TELEMETRY_RAW_RETENTION_DAYS, nowMs = Date.now() } = {}
) {
  if (!db) return { rolledDays: 0, prunedEvents: 0 };
  const safeRetention = Math.max(1, Math.min(90, Math.round(Number(retentionDays) || TELEMETRY_RAW_RETENTION_DAYS)));
  const rollupSinceMs = nowMs - 2 * 24 * 60 * 60 * 1000;
  const pruneBeforeMs = nowMs - safeRetention * 24 * 60 * 60 * 1000;
  const updatedAt = new Date(nowMs).toISOString();

  let rolledDays = 0;
  let prunedEvents = 0;
  try {
    const recentRows = await db.all(
      `SELECT session_id, event_name, device_class, os_family, browser_family,
              routed_mode, blocking_sensor, from_state, to_state, geohash_6, duration_ms,
              numeric_metric, props_json, ts_ms
       FROM client_telemetry_events
       WHERE ts_ms >= ?
       ORDER BY ts_ms ASC
       LIMIT 15000`,
      [rollupSinceMs]
    );

    /** @type {Map<string, any[]>} */
    const grouped = new Map();
    for (const r of recentRows || []) {
      const day = new Date(Number(r.ts_ms || nowMs)).toISOString().slice(0, 10);
      const dc = String(r.device_class || 'unknown').toLowerCase() || 'unknown';
      const key = `${day}::${dc}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(r);
    }

    for (const [key, groupRows] of grouped.entries()) {
      const [day, deviceClass] = key.split('::');
      const summary = summarizeTelemetryRows(groupRows);
      await db.run(
        `INSERT INTO telemetry_daily_rollups (
          day, device_class, total_sessions, calibration_started, calibration_locked,
          calibration_abandoned, first_stroke_sessions, mint_confirmed_sessions,
          help_friction_taps, drift_events, auto_recovered_drifts,
          reloc_attempts, reloc_successes, desktop_fallback_sessions,
          avg_lock_ms, avg_fps_p95, top_blockers_json, top_help_tips_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(day, device_class) DO UPDATE SET
          total_sessions = excluded.total_sessions,
          calibration_started = excluded.calibration_started,
          calibration_locked = excluded.calibration_locked,
          calibration_abandoned = excluded.calibration_abandoned,
          first_stroke_sessions = excluded.first_stroke_sessions,
          mint_confirmed_sessions = excluded.mint_confirmed_sessions,
          help_friction_taps = excluded.help_friction_taps,
          drift_events = excluded.drift_events,
          auto_recovered_drifts = excluded.auto_recovered_drifts,
          reloc_attempts = excluded.reloc_attempts,
          reloc_successes = excluded.reloc_successes,
          desktop_fallback_sessions = excluded.desktop_fallback_sessions,
          avg_lock_ms = excluded.avg_lock_ms,
          avg_fps_p95 = excluded.avg_fps_p95,
          top_blockers_json = excluded.top_blockers_json,
          top_help_tips_json = excluded.top_help_tips_json,
          updated_at = excluded.updated_at`,
        [
          day,
          deviceClass,
          summary.totalSessions,
          summary.funnel.calibrationStarted,
          summary.funnel.calibrationLocked,
          summary.funnel.calibrationAbandoned,
          summary.funnel.firstStrokeSessions,
          summary.funnel.mintConfirmedSessions,
          summary.helpFrictionTotal,
          summary.drift.events,
          summary.drift.autoRecovered,
          summary.relocalization.attempts,
          summary.relocalization.successes,
          summary.desktopFallbackSessions,
          summary.funnel.medianLockMs,
          summary.perf.avgFpsP95,
          JSON.stringify(summary.byBlockingSensor.slice(0, 6)),
          JSON.stringify(summary.topHelpFriction.slice(0, 8)),
          updatedAt
        ]
      );
      rolledDays += 1;
    }

    const oldRow = await db.get(
      'SELECT COUNT(*) AS c FROM client_telemetry_events WHERE ts_ms < ?',
      [pruneBeforeMs]
    );
    prunedEvents = Number(oldRow?.c || 0);
    if (prunedEvents > 0) {
      await db.run('DELETE FROM client_telemetry_events WHERE ts_ms < ?', [pruneBeforeMs]);
    }
  } catch {
    // Graceful no-op before migration is applied
  }
  return { rolledDays, prunedEvents };
}
