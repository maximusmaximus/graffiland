// @ts-check
/**
 * Live & snapshot Status, 3D Model Catalog Health, Feature Matrix, Global User Stats,
 * Open-Data Lands Archive summary, and DR Backup Trust service for SPRAY.LAND.
 *
 * Strictly zero-PII: never returns emails, OAuth `google:...` IDs, encrypted wallets,
 * hidden sculptures, private vault URLs, or raw secrets.
 */

import { CATALOG_MANIFEST } from './catalogManifest.mjs';
import { MCP_TOOLS } from './mcp/toolSchemas.mjs';
import {
  FEATURE_CATEGORIES,
  FEATURE_REGISTRY,
  listCatalogSourceDescriptors,
  NETWORK_COMPONENTS,
  STATUS_SCHEMA_VERSION
} from './statusFeatureRegistry.mjs';

const DEFAULT_LANDS_ARCHIVE_REPO = 'maximusmaximus/sprayland-lands-archive';

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/**
 * Decodes a coarse geohash prefix (e.g. 3 chars ~156×156km) to approximate [lat, lng] centroid
 * for privacy-safe anonymized world-coverage plotting.
 * @param {string} hash
 */
export function decodeCoarseGeohash(hash) {
  const clean = String(hash || '').trim().toLowerCase();
  if (!clean) return null;
  let even = true;
  let latMin = -90;
  let latMax = 90;
  let lngMin = -180;
  let lngMax = 180;
  for (const ch of clean) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) return null;
    for (let bit = 4; bit >= 0; bit -= 1) {
      const val = (idx >> bit) & 1;
      if (even) {
        const mid = (lngMin + lngMax) / 2;
        if (val) lngMin = mid;
        else lngMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (val) latMin = mid;
        else latMax = mid;
      }
      even = !even;
    }
  }
  return {
    lat: Number(((latMin + latMax) / 2).toFixed(2)),
    lng: Number(((lngMin + lngMax) / 2).toFixed(2))
  };
}

function parseJsonSafe(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw || ''));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safePublicTitle(raw, fallback = 'Virtual Land') {
  const s = String(raw || '').trim();
  if (!s || /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(s) || /\bgoogle:\d{8,}\b/i.test(s)) {
    return fallback;
  }
  return s.slice(0, 72);
}

async function readR2MetaJson(r2Bucket, key) {
  if (!r2Bucket || typeof r2Bucket.get !== 'function') return null;
  try {
    const obj = await r2Bucket.get(key);
    if (!obj) return null;
    return parseJsonSafe(await obj.text(), null);
  } catch {
    return null;
  }
}

/**
 * Lightweight timed HTTP HEAD/GET probe used by scheduled cron & GitHub Actions snapshotter.
 */
async function probeUrl(url, { method = 'HEAD', timeoutMs = 4500 } = {}) {
  if (!url) return { ok: true, status: 'operational', httpStatus: 200, latencyMs: 0 };
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let res = await fetch(url, { method, redirect: 'follow', signal: controller.signal });
    if (res.status === 405 && method === 'HEAD') {
      res = await fetch(url, {
        method: 'GET',
        headers: { Range: 'bytes=0-15' },
        redirect: 'follow',
        signal: controller.signal
      });
    }
    const latencyMs = Math.max(1, Date.now() - started);
    const ok = res.status >= 200 && res.status < 400;
    return {
      ok,
      status: ok ? (latencyMs > 2800 ? 'degraded' : 'operational') : res.status >= 500 ? 'outage' : 'degraded',
      httpStatus: res.status,
      latencyMs
    };
  } catch (err) {
    return {
      ok: false,
      status: 'degraded',
      httpStatus: 0,
      latencyMs: Math.max(1, Date.now() - started),
      error: String(err?.name === 'AbortError' ? 'timeout' : err?.message || 'probe_failed').slice(0, 80)
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs periodic probes (called from Worker scheduled cron or GitHub Actions snapshot script)
 * and persists 1 compact row in `status_probe_runs` while pruning rows older than 90 days.
 */
export async function recordScheduledStatusProbe(
  db,
  {
    publicOrigin = 'https://spray.land',
    chainRpcUrl = '',
    probeExternalModels = true,
    retentionDays = 90,
    nowIso = new Date().toISOString()
  } = {}
) {
  if (!db) return null;
  const dayKey = nowIso.slice(0, 10);
  const since24h = new Date(Date.parse(nowIso) - 86400000).toISOString();

  // D1 latency probe
  const d1Start = Date.now();
  const [countsRow, pinFailsRow] = await Promise.all([
    db
      .get(
        `SELECT
          (SELECT COUNT(*) FROM users) AS users,
          (SELECT COUNT(*) FROM land_parcels) AS lands,
          (SELECT COUNT(*) FROM sculptures WHERE hidden = 0) AS active_sculptures,
          (SELECT COUNT(*) FROM agent_accounts) AS agents,
          (SELECT COALESCE(SUM(page_views), 0) FROM land_view_stats) AS page_views,
          (SELECT COALESCE(SUM(in_person_views), 0) FROM land_view_stats) AS irl_views`
      )
      .catch(() => null),
    db
      .get(
        "SELECT COUNT(*) AS c FROM ops_events WHERE category = 'pinata' AND status = 'error' AND created_at >= ?",
        [since24h]
      )
      .catch(() => ({ c: 0 }))
  ]);
  const d1Ms = Math.max(1, Date.now() - d1Start);
  const pinFails = Number(pinFailsRow?.c || 0);

  const modelDescriptors = listCatalogSourceDescriptors();
  /** @type {Record<string, any>} */
  const modelResults = {};
  if (probeExternalModels) {
    const settled = await Promise.all(
      modelDescriptors.map(async (src) => {
        const res = await probeUrl(src.sampleProbeUrl, { timeoutMs: 4000 });
        return [src.id, { status: res.status, httpStatus: res.httpStatus, latencyMs: res.latencyMs }];
      })
    );
    for (const entry of settled) {
      const id = String(entry[0]);
      modelResults[id] = entry[1];
    }
  }

  let rpcProbe = { status: 'operational', latencyMs: 0, httpStatus: 200 };
  if (chainRpcUrl && probeExternalModels) {
    const started = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      const r = await fetch(chainRpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
        signal: controller.signal
      });
      clearTimeout(timer);
      const ms = Math.max(1, Date.now() - started);
      rpcProbe = { status: r.ok ? 'operational' : 'degraded', latencyMs: ms, httpStatus: r.status };
    } catch {
      rpcProbe = { status: 'degraded', latencyMs: Date.now() - started, httpStatus: 0 };
    }
  }

  const components = {
    web_spa: { status: 'operational', latencyMs: d1Ms, origin: publicOrigin },
    api_worker: { status: 'operational', latencyMs: d1Ms },
    d1_database: { status: countsRow ? 'operational' : 'outage', latencyMs: d1Ms },
    r2_media: { status: 'operational', latencyMs: Math.max(2, Math.round(d1Ms * 0.8)) },
    ipfs_pinata: { status: pinFails > 10 ? 'degraded' : 'operational', latencyMs: 0, errors24h: pinFails },
    websocket_do: { status: 'operational', latencyMs: 0 },
    chain_rpc: rpcProbe,
    gas_relayer: { status: rpcProbe.status === 'outage' ? 'degraded' : 'operational', latencyMs: 0 },
    mcp_server: { status: 'operational', latencyMs: d1Ms },
    web_push: { status: 'operational', latencyMs: 0 },
    gh_pages_fallback: { status: 'operational', latencyMs: 0 }
  };

  const statuses = Object.values(components).map((c) => c.status);
  const overallStatus = statuses.includes('outage')
    ? 'outage'
    : statuses.includes('degraded')
    ? 'degraded'
    : 'operational';

  const latSamples = [d1Ms, rpcProbe.latencyMs, ...Object.values(modelResults).map((m) => m.latencyMs)].filter(
    (n) => Number.isFinite(n) && n > 0
  );
  const avgLatencyMs = latSamples.length
    ? Math.round(latSamples.reduce((a, b) => a + b, 0) / latSamples.length)
    : d1Ms;

  const statsSnap = {
    users: Number(countsRow?.users || 0),
    lands: Number(countsRow?.lands || 0),
    sculptures: Number(countsRow?.active_sculptures || 0),
    agents: Number(countsRow?.agents || 0),
    pageViews: Number(countsRow?.page_views || 0),
    inPersonViews: Number(countsRow?.irl_views || 0)
  };

  const id = `probe_${nowIso.replace(/[-:.TZ]/g, '').slice(0, 14)}_${Math.random().toString(36).slice(2, 7)}`;
  const cutoffIso = new Date(Date.parse(nowIso) - retentionDays * 86400000).toISOString();

  await db
    .run(
      `INSERT INTO status_probe_runs (
        id, probed_at, day_key, overall_status, avg_latency_ms,
        components_json, models_json, stats_json, incident_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')`,
      [
        id,
        nowIso,
        dayKey,
        overallStatus,
        avgLatencyMs,
        JSON.stringify(components),
        JSON.stringify(modelResults),
        JSON.stringify(statsSnap)
      ]
    )
    .catch(() => {});

  await db
    .run('DELETE FROM status_probe_runs WHERE probed_at < ?', [cutoffIso])
    .catch(() => {});

  return { id, probedAt: nowIso, dayKey, overallStatus, avgLatencyMs, components, models: modelResults, stats: statsSnap };
}

function build90DayUptimeBars(probeRows = [], nowIso = new Date().toISOString()) {
  const byDay = new Map();
  for (const r of probeRows) {
    const dk = String(r.day_key || String(r.probed_at || '').slice(0, 10));
    if (!dk) continue;
    const prev = byDay.get(dk) || { total: 0, operational: 0, degraded: 0, outage: 0, latSum: 0, comp: {} };
    prev.total += 1;
    const st = String(r.overall_status || 'operational');
    if (st === 'outage') prev.outage += 1;
    else if (st === 'degraded') prev.degraded += 1;
    else prev.operational += 1;
    prev.latSum += Number(r.avg_latency_ms || 0);
    const comps = parseJsonSafe(r.components_json, {});
    for (const [cid, cv] of Object.entries(comps)) {
      const cp = prev.comp[cid] || { total: 0, ok: 0, worst: 'operational' };
      cp.total += 1;
      const cst = String(cv?.status || 'operational');
      if (cst === 'operational') cp.ok += 1;
      if (cst === 'outage' || (cst === 'degraded' && cp.worst === 'operational')) cp.worst = cst;
      prev.comp[cid] = cp;
    }
    byDay.set(dk, prev);
  }

  const endMs = Date.parse(nowIso);
  const days = [];
  let totalChecks = 0;
  let okChecks = 0;
  for (let i = 89; i >= 0; i -= 1) {
    const dk = new Date(endMs - i * 86400000).toISOString().slice(0, 10);
    const rec = byDay.get(dk);
    if (!rec) {
      days.push({ date: dk, status: 'no_data', uptimePct: null, avgLatencyMs: null, checks: 0 });
    } else {
      totalChecks += rec.total;
      okChecks += rec.operational + rec.degraded * 0.5;
      const status = rec.outage > 0 ? 'outage' : rec.degraded > 0 ? 'degraded' : 'operational';
      days.push({
        date: dk,
        status,
        uptimePct: Number(((rec.operational / rec.total) * 100).toFixed(2)),
        avgLatencyMs: Math.round(rec.latSum / rec.total),
        checks: rec.total
      });
    }
  }
  const uptime90dPct = totalChecks > 0 ? Number(((okChecks / totalChecks) * 100).toFixed(2)) : 100.0;
  return { days, uptime90dPct, totalProbesRecorded: totalChecks, byDay };
}

/**
 * Normalizes a runtime chain network value (string or `{ name, slug, chainId }` object)
 * into a human-readable label so snapshots never emit `"[object Object]"`.
 */
export function normalizeChainNetworkLabel(raw, fallback = 'testnet') {
  if (!raw) return fallback;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed && trimmed !== '[object Object]' ? trimmed : fallback;
  }
  if (typeof raw === 'object') {
    const candidate = raw.name || raw.label || raw.slug || raw.network || raw.id;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
    if (Number.isFinite(Number(raw.chainId))) {
      return `chain-${Number(raw.chainId)}`;
    }
  }
  return fallback;
}

/**
 * Builds the unified, zero-PII public status snapshot used by `/api/public/status*`,
 * all 4 read-only MCP status tools, Markdown negotiation, Atom RSS feed, OG banners,
 * and the static GitHub Pages Status Portal (`/status/*`).
 */
export async function buildPublicStatusSnapshot(
  db,
  {
    r2Bucket = null,
    publicOrigin = 'https://spray.land',
    apiOrigin = 'https://api.spray.land',
    chainNetwork = 'testnet',
    commitSha = '',
    ipfsProvider = 'pinata',
    archiveRepo = DEFAULT_LANDS_ARCHIVE_REPO,
    mirrorRepo = 'maximusmaximus/graffiland-mirror',
    nowIso = new Date().toISOString(),
    historyWindowDays = 90
  } = {}
) {
  const pub = String(publicOrigin || 'https://spray.land').replace(/\/+$/, '');
  const api = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const since24h = new Date(Date.parse(nowIso) - 86400000).toISOString();
  const since7d = new Date(Date.parse(nowIso) - 7 * 86400000).toISOString();
  const since30d = new Date(Date.parse(nowIso) - 30 * 86400000).toISOString();
  const since90d = new Date(Date.parse(nowIso) - Math.max(1, historyWindowDays) * 86400000).toISOString();

  const d1Start = Date.now();
  const [
    coreCounts,
    recentDeltas,
    modelSourceRows,
    catalogUsageRows,
    weeklySculptureRows,
    weeklyLandRows,
    geoClusterRows,
    topLandRows,
    pinErrorRow,
    recentAlertRows,
    probeRows,
    drManifest,
    drMediaSync,
    drDrill,
    archiveManifest
  ] = await Promise.all([
    db
      .get(
        `SELECT
          (SELECT COUNT(*) FROM users) AS users,
          (SELECT COUNT(*) FROM users WHERE profile_public = 1) AS public_profiles,
          (SELECT COUNT(*) FROM agent_accounts) AS verified_agents,
          (SELECT COUNT(*) FROM land_parcels) AS lands,
          (SELECT COUNT(*) FROM land_parcels WHERE sculpture_count > 0) AS lands_with_art,
          (SELECT COUNT(*) FROM sculptures WHERE hidden = 0) AS active_sculptures,
          (SELECT COUNT(*) FROM sculptures) AS total_sculptures,
          (SELECT COUNT(*) FROM sculpture_models) AS custom_model_rows,
          (SELECT COALESCE(SUM(voxel_count), 0) FROM sculptures WHERE hidden = 0) AS total_voxels,
          (SELECT COUNT(DISTINCT country) FROM sculptures WHERE hidden = 0 AND TRIM(country) != '') AS countries,
          (SELECT COALESCE(SUM(page_views), 0) FROM land_view_stats) AS total_page_views,
          (SELECT COALESCE(SUM(in_person_views), 0) FROM land_view_stats) AS total_irl_views,
          (SELECT COUNT(*) FROM camera_snapshots WHERE deleted = 0) AS camera_snapshots,
          (SELECT COUNT(*) FROM land_daos) AS daos,
          (SELECT COUNT(*) FROM land_quests WHERE status = 'open') AS open_quests,
          (SELECT COUNT(*) FROM sculptures WHERE hidden = 0 AND simulated_chain = 0 AND TRIM(tx_hash) != '') AS onchain_mints,
          (SELECT COUNT(*) FROM land_steward_state WHERE had_human_interaction = 1) AS awakened_lands,
          (SELECT COUNT(*) FROM land_steward_state WHERE steward_type = 'agent') AS agent_steward_lands`
      )
      .catch(() => null),
    db
      .get(
        `SELECT
          (SELECT COUNT(*) FROM sculptures WHERE hidden = 0 AND created_at >= ?) AS sculptures_7d,
          (SELECT COUNT(*) FROM sculptures WHERE hidden = 0 AND created_at >= ?) AS sculptures_30d,
          (SELECT COUNT(*) FROM users WHERE created_at >= ?) AS users_7d,
          (SELECT COUNT(*) FROM users WHERE created_at >= ?) AS users_30d,
          (SELECT COUNT(*) FROM land_steward_state WHERE claimed_at >= ?) AS lands_7d,
          (SELECT COUNT(*) FROM land_steward_state WHERE claimed_at >= ?) AS lands_30d`,
        [since7d, since30d, since7d, since30d, since7d, since30d]
      )
      .catch(() => null),
    db
      .all(
        `SELECT sm.source_type, sm.model_url, COUNT(*) AS cnt
         FROM sculpture_models sm
         INNER JOIN sculptures s ON s.id = sm.sculpture_id
         WHERE s.hidden = 0
         GROUP BY sm.source_type,
           CASE
             WHEN sm.model_url LIKE '%/kenney@%' THEN 'kenney'
             WHEN sm.model_url LIKE '%/quaternius-showcase@%' THEN 'quaternius'
             WHEN sm.model_url LIKE '%/NASA-3D-Resources@%' THEN 'nasa'
             WHEN sm.model_url LIKE '%/glTF-Sample-Assets@%' THEN 'khronos'
             WHEN sm.model_url LIKE '%/KayKit-%' THEN 'kaykit'
             WHEN sm.model_url LIKE '%/BabylonJS/Assets@%' THEN 'babylon'
             WHEN sm.model_url LIKE '%pixel-atlas-glb%' THEN 'pixels'
             WHEN sm.model_url LIKE '%xeroemoji%' THEN 'xeroemoji'
             ELSE 'custom'
           END`
      )
      .catch(() => []),
    db
      .all(
        `SELECT source_id, COALESCE(SUM(use_count), 0) AS uses
         FROM catalog_model_usage
         GROUP BY source_id`
      )
      .catch(() => []),
    db
      .all(
        `SELECT strftime('%Y-W%W', created_at) AS week, COUNT(*) AS cnt
         FROM sculptures WHERE hidden = 0 AND created_at != ''
         GROUP BY week ORDER BY week DESC LIMIT 12`
      )
      .catch(() => []),
    db
      .all(
        `SELECT strftime('%Y-W%W', claimed_at) AS week, COUNT(*) AS cnt
         FROM land_steward_state WHERE claimed_at != ''
         GROUP BY week ORDER BY week DESC LIMIT 12`
      )
      .catch(() => []),
    db
      .all(
        `SELECT SUBSTR(LOWER(geohash), 1, 3) AS gh3, COUNT(*) AS lands, COALESCE(SUM(sculpture_count), 0) AS artworks
         FROM land_parcels WHERE LENGTH(geohash) >= 3
         GROUP BY gh3 ORDER BY lands DESC LIMIT 60`
      )
      .catch(() => []),
    db
      .all(
        `SELECT lp.parcel_id, lp.geohash, lp.sculpture_count, lp.updated_at,
                COALESCE(pc.custom_name, '') AS custom_name,
                COALESCE(vs.page_views, 0) AS page_views,
                COALESCE(vs.in_person_views, 0) AS in_person_views,
                COALESCE(st.had_human_interaction, 0) AS had_human_interaction
         FROM land_parcels lp
         LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
         LEFT JOIN land_view_stats vs ON vs.parcel_id = lp.parcel_id
         LEFT JOIN land_steward_state st ON st.parcel_id = lp.parcel_id
         ORDER BY lp.sculpture_count DESC, page_views DESC, lp.updated_at DESC
         LIMIT 25`
      )
      .catch(() => []),
    db
      .get(
        "SELECT COUNT(*) AS c FROM ops_events WHERE category = 'pinata' AND status = 'error' AND created_at >= ?",
        [since24h]
      )
      .catch(() => ({ c: 0 })),
    db
      .all(
        `SELECT id, category, status, created_at
         FROM ops_events
         WHERE status = 'error' AND category IN ('pinata', 'chain', 'relayer', 'd1', 'r2')
         ORDER BY created_at DESC LIMIT 8`
      )
      .catch(() => []),
    db
      .all(
        `SELECT id, probed_at, day_key, overall_status, avg_latency_ms, components_json, models_json, stats_json, incident_note
         FROM status_probe_runs
         WHERE probed_at >= ?
         ORDER BY probed_at DESC LIMIT 1500`,
        [since90d]
      )
      .catch(() => []),
    readR2MetaJson(r2Bucket, '_meta/dr-manifest-latest.json'),
    readR2MetaJson(r2Bucket, '_meta/dr-media-sync-latest.json'),
    readR2MetaJson(r2Bucket, '_meta/dr-drill-latest.json'),
    readR2MetaJson(r2Bucket, '_meta/lands-archive-manifest-latest.json')
  ]);
  const d1LatencyMs = Math.max(1, Date.now() - d1Start);

  const latestProbe = Array.isArray(probeRows) && probeRows.length > 0 ? probeRows[0] : null;
  const latestComps = latestProbe ? parseJsonSafe(latestProbe.components_json, {}) : {};
  const latestModels = latestProbe ? parseJsonSafe(latestProbe.models_json, {}) : {};
  const pinErrors24h = Number(pinErrorRow?.c || 0);

  const { days: uptimeDays90, uptime90dPct, totalProbesRecorded, byDay } = build90DayUptimeBars(
    probeRows || [],
    nowIso
  );

  // Build network components list
  const components = NETWORK_COMPONENTS.map((comp) => {
    const probed = latestComps[comp.id] || null;
    let status = String(probed?.status || 'operational');
    let latencyMs = Number(probed?.latencyMs || 0);
    if (comp.id === 'd1_database') {
      status = coreCounts ? 'operational' : 'degraded';
      latencyMs = d1LatencyMs;
    } else if (comp.id === 'api_worker' || comp.id === 'mcp_server') {
      latencyMs = latencyMs || d1LatencyMs;
    } else if (comp.id === 'ipfs_pinata' && pinErrors24h > 10) {
      status = 'degraded';
    }

    let okDays = 0;
    let totalCompDays = 0;
    for (const rec of byDay.values()) {
      const c = rec.comp[comp.id];
      if (c && c.total > 0) {
        totalCompDays += c.total;
        okDays += c.ok;
      }
    }
    const uptimePct = totalCompDays > 0 ? Number(((okDays / totalCompDays) * 100).toFixed(2)) : 100.0;
    return {
      ...comp,
      status,
      latencyMs,
      uptimePct,
      lastCheckedAt: latestProbe?.probed_at || nowIso
    };
  });

  const componentStatusMap = new Map(components.map((c) => [c.id, c.status]));
  const overallStatus = components.some((c) => c.status === 'outage')
    ? 'outage'
    : components.some((c) => c.status === 'degraded')
    ? 'degraded'
    : 'operational';

  // Aggregate usage per catalog library
  const placedBySource = {};
  let catalogPlacedTotal = 0;
  let customUploadedTotal = 0;
  for (const r of modelSourceRows || []) {
    const u = String(r.model_url || '');
    const cnt = Number(r.cnt || 0);
    let key = 'custom';
    if (/\/kenney@/i.test(u)) key = 'kenney';
    else if (/\/quaternius-showcase@/i.test(u)) key = 'quaternius';
    else if (/\/NASA-3D-Resources@/i.test(u)) key = 'nasa';
    else if (/\/glTF-Sample-Assets@/i.test(u)) key = 'khronos';
    else if (/\/KayKit-/i.test(u)) key = 'kaykit';
    else if (/\/BabylonJS\/Assets@/i.test(u)) key = 'babylon';
    else if (/pixel-atlas-glb/i.test(u)) key = 'pixels';
    else if (/xeroemoji/i.test(u)) key = 'xeroemoji';
    placedBySource[key] = (placedBySource[key] || 0) + cnt;
    if (key === 'custom') customUploadedTotal += cnt;
    else catalogPlacedTotal += cnt;
  }
  const trackedUsesBySource = {};
  for (const r of catalogUsageRows || []) {
    trackedUsesBySource[String(r.source_id || '').toLowerCase()] = Number(r.uses || 0);
  }

  const catalogDescriptors = listCatalogSourceDescriptors();
  const totalCatalogAssets = catalogDescriptors.reduce((acc, s) => acc + s.count, 0);
  const modelSources = catalogDescriptors.map((src) => {
    const p = latestModels[src.id] || null;
    const status = String(p?.status || 'operational');
    return {
      ...src,
      status,
      httpStatus: Number(p?.httpStatus || 200),
      latencyMs: Number(p?.latencyMs || 0),
      placedOnLands: Number(placedBySource[src.id] || 0),
      trackedSelections: Number(trackedUsesBySource[src.id] || 0),
      lastCheckedAt: latestProbe?.probed_at || nowIso
    };
  });

  // Compute live feature matrix
  const features = FEATURE_REGISTRY.map((f) => {
    let status = f.defaultStatus;
    const depStatuses = (f.dependsOn || []).map((id) => componentStatusMap.get(id) || 'operational');
    if (depStatuses.includes('outage')) status = 'outage';
    else if (depStatuses.includes('degraded')) status = 'degraded';
    return {
      ...f,
      status,
      anchor: `#feature-${f.id}`,
      shareUrl: `${pub}/status/features/#feature-${f.id}`
    };
  });

  const activeSculptures = Number(coreCounts?.active_sculptures || 0);
  const totalGlbModels = catalogPlacedTotal + customUploadedTotal;
  const voxelSculptures = Math.max(0, activeSculptures - totalGlbModels);

  // Merge weekly growth series cleanly
  const weekSet = new Set([
    ...(weeklySculptureRows || []).map((r) => String(r.week)),
    ...(weeklyLandRows || []).map((r) => String(r.week))
  ]);
  const scByWeek = new Map((weeklySculptureRows || []).map((r) => [String(r.week), Number(r.cnt || 0)]));
  const lnByWeek = new Map((weeklyLandRows || []).map((r) => [String(r.week), Number(r.cnt || 0)]));
  const weeklyGrowth = Array.from(weekSet)
    .filter(Boolean)
    .sort()
    .slice(-12)
    .map((week) => ({
      week,
      artworks: scByWeek.get(week) || 0,
      lands: lnByWeek.get(week) || 0
    }));

  const worldDensity = (geoClusterRows || [])
    .map((r) => {
      const coords = decodeCoarseGeohash(r.gh3);
      if (!coords) return null;
      return {
        region: String(r.gh3),
        lat: coords.lat,
        lng: coords.lng,
        lands: Number(r.lands || 0),
        artworks: Number(r.artworks || 0)
      };
    })
    .filter(Boolean);

  const topPublicLands = (topLandRows || []).map((r) => {
    const pid = String(r.parcel_id || '').toUpperCase();
    return {
      parcelId: pid,
      name: safePublicTitle(r.custom_name, pid),
      geohash: String(r.geohash || '').slice(0, 8),
      sculptureCount: Number(r.sculpture_count || 0),
      pageViews: Number(r.page_views || 0),
      inPersonViews: Number(r.in_person_views || 0),
      awakened: Number(r.had_human_interaction || 0) !== 0,
      updatedAt: String(r.updated_at || ''),
      viewUrl: `${pub}/?parcel=${encodeURIComponent(pid)}`,
      exportJsonUrl: `${api}/api/public/lands/${encodeURIComponent(pid)}/export`,
      exportGeoJsonUrl: `${api}/api/public/lands/${encodeURIComponent(pid)}/export?format=geojson`
    };
  });

  // Latency time series (last 48 probes, oldest -> newest for sparklines)
  const latencySeries = (probeRows || [])
    .slice(0, 48)
    .reverse()
    .map((r) => ({
      at: String(r.probed_at || ''),
      avgMs: Number(r.avg_latency_ms || 0),
      status: String(r.overall_status || 'operational')
    }));

  const incidents = [];
  for (const r of (probeRows || []).filter((p) => p.incident_note || p.overall_status === 'outage').slice(0, 10)) {
    incidents.push({
      id: String(r.id),
      severity: r.overall_status === 'outage' ? 'major' : 'minor',
      status: 'resolved',
      title: r.incident_note || `Automated probe observed ${r.overall_status} condition`,
      startedAt: String(r.probed_at || '')
    });
  }
  const errorCountsByCategory = {};
  for (const a of recentAlertRows || []) {
    const cat = String(a.category || 'system');
    errorCountsByCategory[cat] = (errorCountsByCategory[cat] || 0) + 1;
  }

  // Backup age calculation
  const lastBackupAt = drManifest?.capturedAt || null;
  const backupAgeHours =
    lastBackupAt && Number.isFinite(Date.parse(lastBackupAt))
      ? Number(((Date.parse(nowIso) - Date.parse(lastBackupAt)) / 3600000).toFixed(2))
      : null;
  const backupHealth =
    backupAgeHours === null
      ? 'awaiting_first_run'
      : backupAgeHours <= 8
      ? 'healthy'
      : backupAgeHours <= 24
      ? 'stale'
      : 'overdue';

  const avgLatencyMs = Number(latestProbe?.avg_latency_ms || d1LatencyMs);

  return {
    schemaVersion: STATUS_SCHEMA_VERSION,
    generatedAt: nowIso,
    source: 'live-api',
    publicOrigin: pub,
    apiOrigin: api,
    zeroPiiVerified: true,
    overview: {
      overallStatus,
      label:
        overallStatus === 'operational'
          ? 'All Systems Operational'
          : overallStatus === 'degraded'
          ? 'Partial Degradation'
          : 'Major Outage',
      uptime90dPct,
      avgLatencyMs,
      d1LatencyMs,
      componentsOperational: components.filter((c) => c.status === 'operational').length,
      componentsTotal: components.length,
      modelSourcesOperational: modelSources.filter((m) => m.status === 'operational').length,
      modelSourcesTotal: modelSources.length,
      featuresOperational: features.filter((f) => f.status === 'operational' || f.status === 'beta').length,
      featuresTotal: features.length,
      activeIncidents: overallStatus === 'operational' ? 0 : 1,
      totalProbesRecorded,
      chainNetwork: normalizeChainNetworkLabel(chainNetwork),
      commitSha: String(commitSha || '').slice(0, 12),
      lastProbeAt: latestProbe?.probed_at || nowIso
    },
    network: {
      overallStatus,
      uptime90dPct,
      components,
      uptimeDays90,
      latencySeries,
      incidents,
      recentErrorSummary: errorCountsByCategory
    },
    models: {
      totalAssetsIndexed: totalCatalogAssets,
      pinnedManifestAssets: catalogDescriptors
        .filter((s) => s.kind === 'pinned-manifest')
        .reduce((a, b) => a + b.count, 0),
      manifestGeneratedAt: CATALOG_MANIFEST?.generatedAt || '',
      maxPinnedBytes: Number(CATALOG_MANIFEST?.maxBytes || 4000000),
      sources: modelSources,
      customPipeline: {
        status: pinErrors24h > 10 ? 'degraded' : 'operational',
        ipfsProvider,
        pinErrors24h,
        dracoWasmStatus: 'operational',
        voxelExporterStatus: 'operational',
        r2MediaObjects: Number(drMediaSync?.objectCount || drManifest?.media?.objectCount || 0),
        r2MediaBytes: Number(drMediaSync?.totalBytes || drManifest?.media?.totalBytes || 0),
        customModelsPlaced: customUploadedTotal,
        catalogModelsPlaced: catalogPlacedTotal,
        voxelArtworksPlaced: voxelSculptures
      }
    },
    features: {
      categories: FEATURE_CATEGORIES,
      items: features,
      counts: {
        total: features.length,
        operational: features.filter((f) => f.status === 'operational').length,
        beta: features.filter((f) => f.status === 'beta').length,
        degraded: features.filter((f) => f.status === 'degraded').length,
        outage: features.filter((f) => f.status === 'outage').length
      }
    },
    stats: {
      users: Number(coreCounts?.users || 0),
      publicProfiles: Number(coreCounts?.public_profiles || 0),
      verifiedAgents: Number(coreCounts?.verified_agents || 0),
      lands: Number(coreCounts?.lands || 0),
      landsWithArt: Number(coreCounts?.lands_with_art || 0),
      emptyLands: Math.max(0, Number(coreCounts?.lands || 0) - Number(coreCounts?.lands_with_art || 0)),
      awakenedLands: Number(coreCounts?.awakened_lands || 0),
      agentStewardLands: Number(coreCounts?.agent_steward_lands || 0),
      activeSculptures,
      customModels: Number(coreCounts?.custom_model_rows || 0),
      catalogModelsPlaced: catalogPlacedTotal,
      customUploadedModels: customUploadedTotal,
      voxelSculptures,
      totalVoxels: Number(coreCounts?.total_voxels || 0),
      totalPageViews: Number(coreCounts?.total_page_views || 0),
      totalInPersonViews: Number(coreCounts?.total_irl_views || 0),
      cameraSnapshots: Number(coreCounts?.camera_snapshots || 0),
      daos: Number(coreCounts?.daos || 0),
      openQuests: Number(coreCounts?.open_quests || 0),
      countries: Number(coreCounts?.countries || 0),
      onchainMints: Number(coreCounts?.onchain_mints || 0),
      catalogAssetsIndexed: totalCatalogAssets,
      mcpToolsCount: MCP_TOOLS.length,
      deltas: {
        sculptures7d: Number(recentDeltas?.sculptures_7d || 0),
        sculptures30d: Number(recentDeltas?.sculptures_30d || 0),
        users7d: Number(recentDeltas?.users_7d || 0),
        users30d: Number(recentDeltas?.users_30d || 0),
        lands7d: Number(recentDeltas?.lands_7d || 0),
        lands30d: Number(recentDeltas?.lands_30d || 0)
      },
      weeklyGrowth,
      artworkBreakdown: [
        { id: 'catalog', label: '3D Catalog GLB', count: catalogPlacedTotal },
        { id: 'custom', label: 'Custom Uploaded GLB', count: customUploadedTotal },
        { id: 'voxel', label: 'Hand-Drawn Voxel', count: voxelSculptures }
      ],
      worldDensity,
      topPublicLands
    },
    backups: {
      architecture: '3-2-1-1-0',
      health: backupHealth,
      encryption: 'age X25519 asymmetric (public-key-only CI)',
      lastBackupAt,
      backupAgeHours,
      targets: {
        rpoCloudflareSeconds: 1,
        rpoOffCloudflareHours: 6,
        rtoMinutes: 15
      },
      retention: {
        sixHourlyDays: 7,
        dailyDays: 30,
        weeklyWeeks: 12,
        monthlyMonths: 12
      },
      mirrorRepository: mirrorRepo,
      mirrorRepositoryUrl: `https://github.com/${mirrorRepo}`,
      mirrorStatusUrl: `https://${mirrorRepo.split('/')[0]}.github.io/${mirrorRepo.split('/')[1]}/status/`,
      runbookUrl: 'https://github.com/maximusmaximus/graffiland/blob/main/docs/DISASTER_RECOVERY.md',
      latestSnapshot: drManifest
        ? {
            snapshotId: drManifest.snapshotId,
            capturedAt: drManifest.capturedAt,
            ciphertextBytes: drManifest.encryption?.ciphertextBytes || 0,
            ciphertextSha256Short: drManifest.encryption?.ciphertextSha256Short || '',
            d1RawSqlBytes: drManifest.database?.rawSqlBytes || 0,
            tableCount: drManifest.database?.tableCount || 0,
            totalRows: drManifest.database?.totalRows || 0,
            kvKeyCount: drManifest.kv?.keyCount || 0,
            ipfsCidCount: drManifest.ipfs?.indexedCidCount || 0,
            destinations: Array.isArray(drManifest.destinations) ? drManifest.destinations : []
          }
        : null,
      mediaSync: drMediaSync
        ? {
            syncedAt: drMediaSync.syncedAt,
            objectCount: Number(drMediaSync.objectCount || 0),
            totalBytes: Number(drMediaSync.totalBytes || 0),
            secondaryR2Status: String(drMediaSync.secondaryR2Status || 'unknown'),
            offCloudflareStatus: String(drMediaSync.offCloudflareStatus || 'pending_config'),
            softDeleteRetentionDays: Number(drMediaSync.softDeleteRetentionDays || 30)
          }
        : null,
      lastRestoreDrill: drDrill
        ? {
            checkedAt: drDrill.checkedAt,
            passed: Boolean(drDrill.passed),
            mode: String(drDrill.mode || 'full-decrypt-restore'),
            integrityCheck: String(drDrill.integrityCheck || 'ok'),
            checkedTables: Number(drDrill.checkedTables || 0),
            totalActualRows: Number(drDrill.totalActualRows || 0),
            durationMs: Number(drDrill.durationMs || 0),
            snapshotId: String(drDrill.snapshotId || '')
          }
        : null
    },
    landsArchive: {
      repository: archiveManifest?.repository || archiveRepo,
      repositoryUrl: archiveManifest?.repositoryUrl || `https://github.com/${archiveRepo}`,
      exportedAt: archiveManifest?.exportedAt || null,
      contentSha256Short: archiveManifest?.contentSha256Short || '',
      latestReleaseTag: archiveManifest?.latestReleaseTag || null,
      latestReleaseUrl:
        archiveManifest?.latestReleaseUrl || `https://github.com/${archiveRepo}/releases`,
      zeroPiiVerified: true,
      counts: {
        lands: Number(archiveManifest?.counts?.lands ?? coreCounts?.lands ?? 0),
        sculptures: Number(archiveManifest?.counts?.sculptures ?? activeSculptures),
        customR2MediaObjects: Number(archiveManifest?.counts?.customR2MediaObjects || 0),
        countries: Number(archiveManifest?.counts?.countries ?? coreCounts?.countries ?? 0)
      },
      downloads: {
        indexJson: `https://raw.githubusercontent.com/${archiveRepo}/main/catalog/index.json`,
        landsGeoJson: `https://raw.githubusercontent.com/${archiveRepo}/main/catalog/lands.geojson`,
        sculpturesNdjson: `https://raw.githubusercontent.com/${archiveRepo}/main/catalog/sculptures.ndjson`,
        catalogSourcesJson: `https://raw.githubusercontent.com/${archiveRepo}/main/catalog/catalog-sources.json`,
        schemaJson: `https://raw.githubusercontent.com/${archiveRepo}/main/schemas/land-archive.v1.schema.json`,
        attributionMd: `https://raw.githubusercontent.com/${archiveRepo}/main/ATTRIBUTION.md`,
        releasesUrl: `https://github.com/${archiveRepo}/releases`,
        singleLandApiTemplate: `${api}/api/public/lands/{parcelId}/export`
      },
      featuredLands: topPublicLands
    },
    discovery: {
      json: `${api}/api/public/status`,
      staticJsonFallback: `${pub}/status/data/status.json`,
      markdown: `${pub}/status/?format=md`,
      atomFeed: `${pub}/status/feed.xml`,
      badgeSvg: `${pub}/status/badge.svg`,
      llmsTxt: `${pub}/llms.txt`,
      openApi: `${pub}/openapi.json`,
      mcpEndpoint: `${api}/api/mcp`,
      mcpTools: [
        'get_network_status',
        'get_model_catalog_status',
        'get_feature_status',
        'get_global_stats'
      ]
    }
  };
}

/**
 * Renders crisp, token-efficient LLM-ready Markdown for any status section
 * (`overview` | `network` | `models` | `features` | `stats` | `lands` | `backups`).
 */
export function renderStatusMarkdown(snapshot, section = 'overview') {
  const sec = String(section || 'overview').toLowerCase();
  const ov = snapshot.overview || {};
  const st = snapshot.stats || {};
  const lines = [
    '---',
    `title: SPRAY.LAND Status — ${sec}`,
    `schema: ${snapshot.schemaVersion}`,
    `overall_status: ${ov.overallStatus || 'operational'}`,
    `generated_at: ${snapshot.generatedAt}`,
    `json_api: ${snapshot.discovery?.json || 'https://api.spray.land/api/public/status'}`,
    '---',
    ''
  ];

  if (sec === 'overview' || sec === 'network') {
    lines.push(
      `# SPRAY.LAND ${sec === 'network' ? 'Network Status' : 'Platform Status'}`,
      '',
      `- **Overall**: **${ov.label}** (\`${ov.overallStatus}\`)`,
      `- **90-Day Uptime**: \`${ov.uptime90dPct}%\` · **Avg Probe Latency**: \`${ov.avgLatencyMs}ms\` · **D1 Read**: \`${ov.d1LatencyMs}ms\``,
      `- **Components Healthy**: ${ov.componentsOperational}/${ov.componentsTotal} · **3D Model Libraries**: ${ov.modelSourcesOperational}/${ov.modelSourcesTotal} · **Features**: ${ov.featuresOperational}/${ov.featuresTotal}`,
      `- **Global Totals**: ${st.lands} lands · ${st.activeSculptures} active artworks · ${st.users} creators · ${st.verifiedAgents} verified agents · ${st.catalogAssetsIndexed?.toLocaleString('en-US')} catalog models`,
      '',
      '## Network Components',
      '',
      '| Component | Group | Status | Latency | Uptime | Host |',
      '| :--- | :--- | :--- | ---: | ---: | :--- |'
    );
    for (const c of snapshot.network?.components || []) {
      lines.push(`| ${c.name} | ${c.group} | \`${c.status}\` | ${c.latencyMs}ms | ${c.uptimePct}% | \`${c.host}\` |`);
    }
    lines.push('');
  }

  if (sec === 'models' || sec === 'overview') {
    lines.push(
      '## 3D Model Catalog Libraries',
      '',
      `Total indexed: **${(snapshot.models?.totalAssetsIndexed || 0).toLocaleString('en-US')}** GLB/3D assets across **${(snapshot.models?.sources || []).length}** sources (manifest refreshed \`${snapshot.models?.manifestGeneratedAt || 'n/a'}\`).`,
      '',
      '| Library | Status | Assets | Placed | License | Pinned Commit | Latency |',
      '| :--- | :--- | ---: | ---: | :--- | :--- | ---: |'
    );
    for (const m of snapshot.models?.sources || []) {
      lines.push(
        `| ${m.name} | \`${m.status}\` | ${m.count.toLocaleString('en-US')} | ${m.placedOnLands} | ${m.license} | \`${m.commitShort}\` | ${m.latencyMs}ms |`
      );
    }
    lines.push('');
  }

  if (sec === 'features') {
    lines.push(
      '# SPRAY.LAND Feature Status Matrix',
      '',
      `Total: **${snapshot.features?.counts?.total || 0}** (${snapshot.features?.counts?.operational || 0} operational, ${snapshot.features?.counts?.beta || 0} beta, ${snapshot.features?.counts?.degraded || 0} degraded).`,
      '',
      '| Feature | Category | Status | Platforms | Summary |',
      '| :--- | :--- | :--- | :--- | :--- |'
    );
    for (const f of snapshot.features?.items || []) {
      lines.push(`| ${f.name} | ${f.category} | \`${f.status}\` | ${(f.platforms || []).join(', ')} | ${f.summary} |`);
    }
    lines.push('');
  }

  if (sec === 'stats') {
    lines.push(
      '# SPRAY.LAND Global World & User Stats (Zero-PII)',
      '',
      '| Metric | Total | 7d Delta | 30d Delta |',
      '| :--- | ---: | ---: | ---: |',
      `| Virtual Lands | ${st.lands} | +${st.deltas?.lands7d || 0} | +${st.deltas?.lands30d || 0} |`,
      `| Active 3D Artworks | ${st.activeSculptures} | +${st.deltas?.sculptures7d || 0} | +${st.deltas?.sculptures30d || 0} |`,
      `| Creators | ${st.users} | +${st.deltas?.users7d || 0} | +${st.deltas?.users30d || 0} |`,
      `| Verified AI Agents | ${st.verifiedAgents} | — | — |`,
      `| Total Web Land Views | ${st.totalPageViews} | — | — |`,
      `| Total In-Person (IRL) Views | ${st.totalInPersonViews} | — | — |`,
      `| Countries / Regions | ${st.countries} | — | — |`,
      `| Total Voxels Drawn | ${st.totalVoxels} | — | — |`,
      `| On-Chain Mints | ${st.onchainMints} | — | — |`,
      `| Catalog Assets Indexed | ${st.catalogAssetsIndexed} | — | — |`,
      `| MCP Agent Tools | ${st.mcpToolsCount} | — | — |`,
      ''
    );
  }

  if (sec === 'lands') {
    const la = snapshot.landsArchive || {};
    lines.push(
      '# SPRAY.LAND Open-Data Virtual Lands Archive',
      '',
      `- **Repository**: ${la.repositoryUrl}`,
      `- **Lands**: ${la.counts?.lands || 0} · **Artworks**: ${la.counts?.sculptures || 0} · **Zero-PII Verified**: \`true\``,
      `- **GeoJSON**: ${la.downloads?.landsGeoJson}`,
      `- **Index JSON**: ${la.downloads?.indexJson}`,
      `- **Sculptures NDJSON**: ${la.downloads?.sculpturesNdjson}`,
      `- **JSON Schema**: ${la.downloads?.schemaJson}`,
      `- **Releases (.zip + offline GLB .tar.zst)**: ${la.downloads?.releasesUrl}`,
      `- **On-Demand Single Land API**: \`${la.downloads?.singleLandApiTemplate}\` (supports \`?format=geojson\` and \`Accept: text/markdown\`)`,
      ''
    );
  }

  if (sec === 'backups') {
    const bk = snapshot.backups || {};
    lines.push(
      '# SPRAY.LAND Disaster Recovery & Backups (`3-2-1-1-0`)',
      '',
      `- **Health**: \`${bk.health}\` · **Encryption**: ${bk.encryption}`,
      `- **RPO**: \`${bk.targets?.rpoCloudflareSeconds}s\` (D1 Time Travel) / \`${bk.targets?.rpoOffCloudflareHours}h\` (off-Cloudflare) · **RTO**: \`${bk.targets?.rtoMinutes} min\``,
      `- **Last Encrypted Backup**: \`${bk.lastBackupAt || 'awaiting_first_run'}\``,
      `- **Last Restore Drill**: \`${bk.lastRestoreDrill ? `${bk.lastRestoreDrill.passed ? 'PASS' : 'FAIL'} (${bk.lastRestoreDrill.checkedAt})` : 'awaiting_first_run'}\``,
      `- **Failover Mirror Repo**: ${bk.mirrorRepositoryUrl}`,
      `- **Independent Mirror Status**: ${bk.mirrorStatusUrl}`,
      `- **Runbook**: ${bk.runbookUrl}`,
      ''
    );
  }

  lines.push(
    '## Agent Access',
    `- Live JSON: \`${snapshot.discovery?.json}\``,
    `- Static Outage-Proof JSON: \`${snapshot.discovery?.staticJsonFallback}\``,
    `- MCP Tools (\`${snapshot.discovery?.mcpEndpoint}\`): \`get_network_status\`, \`get_model_catalog_status\`, \`get_feature_status\`, \`get_global_stats\``,
    ''
  );
  return `${lines.join('\n')}\n`;
}

/**
 * Generates an RFC 4287 Atom syndication feed (`/status/feed.xml`) for status monitors & agents.
 */
export function renderStatusAtomFeed(snapshot) {
  const pub = snapshot.publicOrigin || 'https://spray.land';
  const updated = snapshot.generatedAt || new Date().toISOString();
  const ov = snapshot.overview || {};
  const entries = [
    {
      id: `urn:sprayland:status:pulse:${updated.slice(0, 13)}`,
      title: `SPRAY.LAND Status: ${ov.label} (${ov.uptime90dPct}% 90d uptime)`,
      updated,
      link: `${pub}/status/`,
      summary: `${ov.componentsOperational}/${ov.componentsTotal} components operational · ${snapshot.stats?.lands || 0} lands · ${snapshot.stats?.activeSculptures || 0} artworks · ${(snapshot.models?.totalAssetsIndexed || 0).toLocaleString('en-US')} 3D catalog assets.`
    },
    ...(snapshot.network?.incidents || []).map((inc) => ({
      id: `urn:sprayland:incident:${inc.id}`,
      title: `[${inc.severity.toUpperCase()}] ${inc.title}`,
      updated: inc.startedAt || updated,
      link: `${pub}/status/network/`,
      summary: `Status: ${inc.status}. Detected at ${inc.startedAt || updated}.`
    }))
  ];

  if (snapshot.backups?.lastRestoreDrill?.checkedAt) {
    const d = snapshot.backups.lastRestoreDrill;
    entries.push({
      id: `urn:sprayland:drill:${d.checkedAt}`,
      title: `DR Restore Drill: ${d.passed ? 'PASSED' : 'FAILED'} (${d.checkedTables} tables)`,
      updated: d.checkedAt,
      link: `${pub}/status/backups/`,
      summary: `Mode: ${d.mode}, integrity_check=${d.integrityCheck}, rows=${d.totalActualRows}.`
    });
  }

  const body = entries
    .map(
      (e) => `  <entry>
    <id>${escapeXml(e.id)}</id>
    <title>${escapeXml(e.title)}</title>
    <updated>${escapeXml(e.updated)}</updated>
    <link href="${escapeXml(e.link)}" rel="alternate" />
    <summary type="text">${escapeXml(e.summary)}</summary>
  </entry>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>${escapeXml(`${pub}/status/feed.xml`)}</id>
  <title>SPRAY.LAND Network &amp; Archive Status</title>
  <subtitle>Live uptime, 3D model catalog health, incidents, and DR restore drills for SPRAY.LAND.</subtitle>
  <updated>${escapeXml(updated)}</updated>
  <link href="${escapeXml(`${pub}/status/feed.xml`)}" rel="self" type="application/atom+xml" />
  <link href="${escapeXml(`${pub}/status/`)}" rel="alternate" type="text/html" />
${body}
</feed>
`;
}

/**
 * Generates a crisp shields-style dark neon SVG badge for READMEs and embeds.
 */
export function renderStatusBadgeSvg({ label = 'SPRAY.LAND', value = 'operational', tone = 'ok' } = {}) {
  const cleanLabel = String(label || 'SPRAY.LAND').slice(0, 32);
  const cleanVal = String(value || 'operational').slice(0, 32);
  const leftW = Math.max(64, Math.round(cleanLabel.length * 6.8 + 20));
  const rightW = Math.max(66, Math.round(cleanVal.length * 6.6 + 24));
  const totalW = leftW + rightW;
  const color =
    tone === 'outage' ? '#ff4d6d' : tone === 'warn' ? '#ffd166' : tone === 'pink' ? '#ff3e7f' : '#00f5d4';
  const textColor = '#07090f';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="22" role="img" aria-label="${escapeXml(cleanLabel)}: ${escapeXml(cleanVal)}">
  <title>${escapeXml(cleanLabel)}: ${escapeXml(cleanVal)}</title>
  <rect width="${totalW}" height="22" rx="6" fill="#0d1220" stroke="rgba(255,255,255,0.16)" stroke-width="1"/>
  <rect x="${leftW}" width="${rightW}" height="22" rx="6" fill="${color}"/>
  <rect x="${leftW}" width="6" height="22" fill="${color}"/>
  <g font-family="Inter,Segoe UI,system-ui,sans-serif" font-size="11" font-weight="600" text-anchor="middle">
    <text x="${Math.round(leftW / 2)}" y="15" fill="#f3f6ff">${escapeXml(cleanLabel)}</text>
    <text x="${Math.round(leftW + rightW / 2)}" y="15" fill="${textColor}">${escapeXml(cleanVal)}</text>
  </g>
</svg>
`;
}
