#!/usr/bin/env node
/**
 * Builds the static, outage-proof SPRAY.LAND GitHub Pages Status Portal into `<outDir>/status/`.
 *
 * Emits:
 *   - 7 real static HTML pages (/, /network/, /models/, /features/, /stats/, /lands/, /backups/)
 *     each with route-specific OG/Twitter meta tags, canonical link, JSON-LD structured data,
 *     <link rel="alternate" type="text/markdown">, and semantic no-JS SSR fallback HTML.
 *   - 8 static outage-proof JSON files in status/data/*.json
 *   - 7 static LLM-ready Markdown twins (status/*.md)
 *   - Atom RSS feed (status/feed.xml)
 *   - 6 shields-style dark neon SVG badges (status/badge*.svg)
 *   - Lightweight client bundle (status/app.js + status/styles.css)
 *
 * Usage:
 *   node scripts/build-status-portal.mjs --out-dir dist
 *   node scripts/build-status-portal.mjs --out-dir dist --fetch-live --probe-fallback
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CATALOG_MANIFEST } from '../shared/catalogManifest.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';
import {
  FEATURE_CATEGORIES,
  FEATURE_REGISTRY,
  listCatalogSourceDescriptors,
  NETWORK_COMPONENTS,
  STATUS_SCHEMA_VERSION
} from '../shared/statusFeatureRegistry.mjs';
import {
  renderStatusAtomFeed,
  renderStatusBadgeSvg,
  renderStatusMarkdown
} from '../shared/statusService.mjs';
import {
  MCP_CLIENTS_DIRECTORY_URL,
  SUPPORTED_AI_AGENTS
} from '../shared/supportedAiAgents.mjs';
import {
  computeStatusOgContentSig,
  renderStatusOgPng
} from '../shared/statusOgRenderer.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

export const STATUS_ROUTES = Object.freeze([
  {
    id: 'overview',
    relDir: '',
    mdFile: 'index.md',
    ogFile: 'overview.png',
    label: 'Overview',
    icon: '⚡',
    title: 'SPRAY.LAND Status — Network, 3D Models & Global Stats',
    description:
      'Live operational status for the SPRAY.LAND spatial AR network, 8 open 3D model libraries (13,700+ models), platform features, global stats, downloadable lands, and 3-2-1-1-0 backups.'
  },
  {
    id: 'network',
    relDir: 'network',
    mdFile: 'network.md',
    ogFile: 'network.png',
    label: 'Network',
    icon: '📡',
    title: 'Network & Uptime Status — SPRAY.LAND',
    description:
      '90-day uptime history, latency sparklines, and live probes for SPRAY.LAND Edge API, D1 database, R2 media store, IPFS/Pinata, Durable Objects, Robinhood RPC, and MCP server.'
  },
  {
    id: 'models',
    relDir: 'models',
    mdFile: 'models.md',
    ogFile: 'models.png',
    label: '3D Models',
    icon: '🧊',
    title: '3D Model Catalog Status (8 Libraries) — SPRAY.LAND',
    description:
      'Live CDN status, licenses, pinned commit SHAs, and asset counts for Kenney, Quaternius, NASA, KayKit, Babylon, Khronos, Pixels Atlas, XeroEmoji, and custom GLB pipelines.'
  },
  {
    id: 'features',
    relDir: 'features',
    mdFile: 'features.md',
    ogFile: 'features.png',
    label: 'Features',
    icon: '✨',
    title: 'Feature Status Matrix — SPRAY.LAND',
    description:
      'Real-time status for all 26 SPRAY.LAND features across Spatial & AR Studio, Virtual Lands & Social, Web3 Deeds & DAOs, and Agentic MCP Protocol.'
  },
  {
    id: 'stats',
    relDir: 'stats',
    mdFile: 'stats.md',
    ogFile: 'stats.png',
    label: 'Global Stats',
    icon: '📊',
    title: 'Global User & World Stats — SPRAY.LAND',
    description:
      'Privacy-safe, zero-PII global statistics across SPRAY.LAND: Virtual Lands, active 3D artworks, creators, verified AI agents, views, weekly growth, and anonymized global coverage.'
  },
  {
    id: 'lands',
    relDir: 'lands',
    mdFile: 'lands.md',
    ogFile: 'lands.png',
    label: 'Lands Archive',
    icon: '🌍',
    title: 'Open-Data Virtual Lands Archive — SPRAY.LAND',
    description:
      'Download public zero-PII SPRAY.LAND Virtual Lands in JSON, RFC 7946 GeoJSON, NDJSON, and voxel formats plus offline custom GLB bundles to remix or extend the project.'
  },
  {
    id: 'backups',
    relDir: 'backups',
    mdFile: 'backups.md',
    ogFile: 'backups.png',
    label: 'Backups & DR',
    icon: '🛡️',
    title: '3-2-1-1-0 Disaster Recovery & Backups — SPRAY.LAND',
    description:
      'Public transparency status for SPRAY.LAND encrypted 6-hourly backups, secondary R2 & off-Cloudflare Object Lock replication, failover mirror repo, and weekly restore drills.'
  }
]);

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function writeUtf8Lf(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, String(content).replace(/\r\n/g, '\n'), 'utf8');
}

/**
 * Builds a deterministic offline fallback snapshot using the declarative feature & catalog registries
 * so `npm run build:pages` always succeeds in air-gapped CI environments.
 */
export function buildOfflineFallbackSnapshot({
  publicOrigin = 'https://spray.land',
  apiOrigin = 'https://api.spray.land',
  commitSha = '',
  nowIso = new Date().toISOString(),
  apiDownError = ''
} = {}) {
  const pub = String(publicOrigin || 'https://spray.land').replace(/\/+$/, '');
  const api = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const sources = listCatalogSourceDescriptors().map((s) => ({
    ...s,
    status: 'operational',
    httpStatus: 200,
    latencyMs: 0,
    placedOnLands: 0,
    trackedSelections: 0,
    lastCheckedAt: nowIso
  }));
  const totalAssets = sources.reduce((a, b) => a + b.count, 0);
  const pinnedAssets = sources
    .filter((s) => s.kind === 'pinned-manifest')
    .reduce((a, b) => a + b.count, 0);
  const overallStatus = apiDownError ? 'degraded' : 'operational';
  const components = NETWORK_COMPONENTS.map((c) => ({
    ...c,
    status: apiDownError && c.id === 'api_worker' ? 'outage' : 'operational',
    latencyMs: 0,
    uptimePct: 100,
    lastCheckedAt: nowIso
  }));
  const features = FEATURE_REGISTRY.map((f) => ({
    ...f,
    status: apiDownError && f.dependsOn?.includes('api_worker') ? 'degraded' : f.defaultStatus,
    anchor: `#feature-${f.id}`,
    shareUrl: `${pub}/status/features/#feature-${f.id}`
  }));

  const endMs = Date.parse(nowIso);
  const uptimeDays90 = [];
  for (let i = 89; i >= 0; i -= 1) {
    const dk = new Date(endMs - i * 86400000).toISOString().slice(0, 10);
    uptimeDays90.push({ date: dk, status: i === 0 ? overallStatus : 'no_data', uptimePct: i === 0 ? (apiDownError ? 0 : 100) : null, avgLatencyMs: null, checks: i === 0 ? 1 : 0 });
  }

  return {
    schemaVersion: STATUS_SCHEMA_VERSION,
    generatedAt: nowIso,
    source: apiDownError ? 'static-probe-fallback' : 'build-baseline',
    publicOrigin: pub,
    apiOrigin: api,
    zeroPiiVerified: true,
    overview: {
      overallStatus,
      label: apiDownError ? 'Edge API Probe Degraded' : 'All Systems Operational',
      uptime90dPct: 100,
      avgLatencyMs: 0,
      d1LatencyMs: 0,
      componentsOperational: components.filter((c) => c.status === 'operational').length,
      componentsTotal: components.length,
      modelSourcesOperational: sources.length,
      modelSourcesTotal: sources.length,
      featuresOperational: features.filter((f) => f.status === 'operational' || f.status === 'beta').length,
      featuresTotal: features.length,
      activeIncidents: apiDownError ? 1 : 0,
      totalProbesRecorded: 1,
      chainNetwork: 'testnet',
      commitSha: String(commitSha || '').slice(0, 12),
      lastProbeAt: nowIso
    },
    network: {
      overallStatus,
      uptime90dPct: 100,
      components,
      uptimeDays90,
      latencySeries: [],
      incidents: apiDownError
        ? [
            {
              id: 'snapshot-probe-alert',
              severity: 'major',
              status: 'investigating',
              title: `Scheduled snapshot probe could not reach ${api}/api/public/status (${apiDownError})`,
              startedAt: nowIso
            }
          ]
        : [],
      recentErrorSummary: {}
    },
    models: {
      totalAssetsIndexed: totalAssets,
      pinnedManifestAssets: pinnedAssets,
      manifestGeneratedAt: CATALOG_MANIFEST?.generatedAt || '',
      maxPinnedBytes: Number(CATALOG_MANIFEST?.maxBytes || 4000000),
      sources,
      customPipeline: {
        status: 'operational',
        ipfsProvider: 'pinata',
        pinErrors24h: 0,
        dracoWasmStatus: 'operational',
        voxelExporterStatus: 'operational',
        r2MediaObjects: 0,
        r2MediaBytes: 0,
        customModelsPlaced: 0,
        catalogModelsPlaced: 0,
        voxelArtworksPlaced: 0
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
      users: 0,
      publicProfiles: 0,
      verifiedAgents: 0,
      lands: 0,
      landsWithArt: 0,
      emptyLands: 0,
      awakenedLands: 0,
      agentStewardLands: 0,
      activeSculptures: 0,
      customModels: 0,
      catalogModelsPlaced: 0,
      customUploadedModels: 0,
      voxelSculptures: 0,
      totalVoxels: 0,
      totalPageViews: 0,
      totalInPersonViews: 0,
      cameraSnapshots: 0,
      daos: 0,
      openQuests: 0,
      countries: 0,
      onchainMints: 0,
      catalogAssetsIndexed: totalAssets,
      mcpToolsCount: MCP_TOOLS.length,
      deltas: { sculptures7d: 0, sculptures30d: 0, users7d: 0, users30d: 0, lands7d: 0, lands30d: 0 },
      weeklyGrowth: [],
      artworkBreakdown: [
        { id: 'catalog', label: '3D Catalog GLB', count: 0 },
        { id: 'custom', label: 'Custom Uploaded GLB', count: 0 },
        { id: 'voxel', label: 'Hand-Drawn Voxel', count: 0 }
      ],
      worldDensity: [],
      topPublicLands: []
    },
    backups: {
      architecture: '3-2-1-1-0',
      health: 'awaiting_first_run',
      encryption: 'age X25519 asymmetric (public-key-only CI)',
      lastBackupAt: null,
      backupAgeHours: null,
      targets: { rpoCloudflareSeconds: 1, rpoOffCloudflareHours: 6, rtoMinutes: 15 },
      retention: { sixHourlyDays: 7, dailyDays: 30, weeklyWeeks: 12, monthlyMonths: 12 },
      mirrorRepository: 'maximusmaximus/graffiland-mirror',
      mirrorRepositoryUrl: 'https://github.com/maximusmaximus/graffiland-mirror',
      mirrorStatusUrl: 'https://maximusmaximus.github.io/graffiland-mirror/status/',
      runbookUrl: 'https://github.com/maximusmaximus/graffiland/blob/main/docs/DISASTER_RECOVERY.md',
      latestSnapshot: null,
      mediaSync: null,
      lastRestoreDrill: null
    },
    landsArchive: {
      repository: 'maximusmaximus/sprayland-lands-archive',
      repositoryUrl: 'https://github.com/maximusmaximus/sprayland-lands-archive',
      exportedAt: null,
      contentSha256Short: '',
      latestReleaseTag: null,
      latestReleaseUrl: 'https://github.com/maximusmaximus/sprayland-lands-archive/releases',
      zeroPiiVerified: true,
      counts: { lands: 0, sculptures: 0, customR2MediaObjects: 0, countries: 0 },
      downloads: {
        indexJson: 'https://raw.githubusercontent.com/maximusmaximus/sprayland-lands-archive/main/catalog/index.json',
        landsGeoJson: 'https://raw.githubusercontent.com/maximusmaximus/sprayland-lands-archive/main/catalog/lands.geojson',
        sculpturesNdjson: 'https://raw.githubusercontent.com/maximusmaximus/sprayland-lands-archive/main/catalog/sculptures.ndjson',
        catalogSourcesJson: 'https://raw.githubusercontent.com/maximusmaximus/sprayland-lands-archive/main/catalog/catalog-sources.json',
        schemaJson: 'https://raw.githubusercontent.com/maximusmaximus/sprayland-lands-archive/main/schemas/land-archive.v1.schema.json',
        attributionMd: 'https://raw.githubusercontent.com/maximusmaximus/sprayland-lands-archive/main/ATTRIBUTION.md',
        releasesUrl: 'https://github.com/maximusmaximus/sprayland-lands-archive/releases',
        singleLandApiTemplate: `${api}/api/public/lands/{parcelId}/export`
      },
      featuredLands: []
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
      mcpTools: ['get_network_status', 'get_model_catalog_status', 'get_feature_status', 'get_global_stats']
    }
  };
}

function buildJsonLd(route, snapshot, canonicalUrl) {
  if (route.id === 'lands') {
    return {
      '@context': 'https://schema.org',
      '@type': 'Dataset',
      name: 'SPRAY.LAND Open-Data Virtual Lands Archive',
      description: route.description,
      url: canonicalUrl,
      license: 'https://creativecommons.org/publicdomain/zero/1.0/',
      isAccessibleForFree: true,
      dateModified: snapshot.landsArchive?.exportedAt || snapshot.generatedAt,
      distribution: [
        {
          '@type': 'DataDownload',
          encodingFormat: 'application/geo+json',
          contentUrl: snapshot.landsArchive?.downloads?.landsGeoJson
        },
        {
          '@type': 'DataDownload',
          encodingFormat: 'application/json',
          contentUrl: snapshot.landsArchive?.downloads?.indexJson
        },
        {
          '@type': 'DataDownload',
          encodingFormat: 'application/x-ndjson',
          contentUrl: snapshot.landsArchive?.downloads?.sculpturesNdjson
        }
      ]
    };
  }
  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: route.title,
    description: route.description,
    url: canonicalUrl,
    dateModified: snapshot.generatedAt,
    isPartOf: {
      '@type': 'WebSite',
      name: 'SPRAY.LAND',
      url: snapshot.publicOrigin || 'https://spray.land'
    }
  };
}

function renderStaticRouteHtml({
  route,
  snapshot,
  publicOrigin,
  apiOrigin,
  statusBasePath,
  ogSig,
  ogImageExists
}) {
  const pub = publicOrigin.replace(/\/+$/, '');
  const base = statusBasePath.replace(/\/?$/, '/');
  const routePath = route.relDir ? `${route.relDir}/` : '';
  const canonicalUrl = `${pub}/status/${routePath}`;
  const mdUrl = `${pub}/status/${route.mdFile}`;
  const ogImageUrl = ogImageExists
    ? `${pub}/status/og/${route.ogFile}?v=${ogSig}`
    : `${pub}/og-image.png?v=${ogSig}`;
  const ogAlt = `${route.title} — ${snapshot.overview?.label || 'All Systems Operational'} (${snapshot.overview?.uptime90dPct ?? 100}% 90d uptime)`;
  const jsonLd = JSON.stringify(buildJsonLd(route, snapshot, canonicalUrl));

  // Safely escape `</` inside inline JSON script bootstrap
  const bootJson = JSON.stringify({
    statusBasePath: base,
    publicOrigin: pub,
    apiOrigin: apiOrigin.replace(/\/+$/, ''),
    initialSection: route.id,
    supportedAgents: SUPPORTED_AI_AGENTS,
    mcpClientsDirectoryUrl: MCP_CLIENTS_DIRECTORY_URL,
    snapshot
  }).replace(/</g, '\\u003c');

  const navHtml = STATUS_ROUTES.map((r) => {
    const href = `${base}${r.relDir ? `${r.relDir}/` : ''}`;
    const cur = r.id === route.id ? ' aria-current="page"' : '';
    return `<a class="nav-pill" href="${escHtml(href)}" data-nav="${escHtml(r.id)}"${cur}><span aria-hidden="true">${r.icon}</span> ${escHtml(r.label)}</a>`;
  }).join('');

  const ov = snapshot.overview || {};
  const st = snapshot.stats || {};
  const noJsSummary = `
    <section class="hero">
      <span class="status-pill ${escHtml(ov.overallStatus || 'operational')}"><span class="pulse-dot" aria-hidden="true"></span>${escHtml(ov.label || 'All Systems Operational')}</span>
      <h1 class="hero-title">${escHtml(route.title)}</h1>
      <p class="hero-sub">${escHtml(route.description)}</p>
      <div class="hero-meta">
        <span>90d Uptime: <strong class="mono">${escHtml(ov.uptime90dPct ?? 100)}%</strong></span>
        <span>Lands: <strong class="mono">${escHtml(st.lands ?? 0)}</strong></span>
        <span>Artworks: <strong class="mono">${escHtml(st.activeSculptures ?? 0)}</strong></span>
        <span>3D Models: <strong class="mono">${escHtml(snapshot.models?.totalAssetsIndexed ?? 0)}</strong></span>
        <span>Updated: <span class="mono">${escHtml(snapshot.generatedAt)}</span></span>
      </div>
    </section>
    <noscript>
      <div class="notice-banner">JavaScript is disabled. Showing static status snapshot — machine-readable feeds: <a href="${escHtml(base)}data/status.json">JSON</a> · <a href="${escHtml(base)}${escHtml(route.mdFile)}">Markdown</a> · <a href="${escHtml(base)}feed.xml">Atom RSS</a>.</div>
    </noscript>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#07090f" />
    <title>${escHtml(route.title)}</title>
    <meta name="description" content="${escHtml(route.description)}" />
    <link rel="canonical" href="${escHtml(canonicalUrl)}" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="alternate" type="text/markdown" title="Markdown version" href="${escHtml(mdUrl)}" />
    <link rel="alternate" type="application/json" title="Live Status JSON" href="${escHtml(apiOrigin.replace(/\/+$/, ''))}/api/public/status" />
    <link rel="alternate" type="application/atom+xml" title="SPRAY.LAND Status Atom Feed" href="${escHtml(pub)}/status/feed.xml" />

    <!-- Open Graph -->
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="SPRAY.LAND" />
    <meta property="og:title" content="${escHtml(route.title)}" />
    <meta property="og:description" content="${escHtml(route.description)}" />
    <meta property="og:url" content="${escHtml(canonicalUrl)}" />
    <meta property="og:image" content="${escHtml(ogImageUrl)}" />
    <meta property="og:image:secure_url" content="${escHtml(ogImageUrl)}" />
    <meta property="og:image:type" content="image/png" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${escHtml(ogAlt)}" />

    <!-- Twitter / X Card -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escHtml(route.title)}" />
    <meta name="twitter:description" content="${escHtml(route.description)}" />
    <meta name="twitter:image" content="${escHtml(ogImageUrl)}" />
    <meta name="twitter:image:alt" content="${escHtml(ogAlt)}" />

    <script type="application/ld+json">${jsonLd}</script>
    <link rel="stylesheet" href="${escHtml(base)}styles.css" />
  </head>
  <body>
    <a class="skip-link" href="#status-app">Skip to status content</a>
    <header class="topbar">
      <div class="topbar-inner">
        <a class="brand-link" href="${escHtml(pub)}/">
          <span class="brand-mark" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
              <path d="M12 2L21 7V17L12 22L3 17V7L12 2Z" stroke="#00f5d4" stroke-width="2" />
              <path d="M12 22V12M12 12L21 7M12 12L3 7" stroke="#ff3e7f" stroke-width="1.6" />
            </svg>
          </span>
          <span>SPRAY.LAND</span>
          <span class="brand-sub">Status</span>
        </a>
        <div class="topbar-actions">
          <button type="button" class="btn btn-sm btn-pink" data-open-agents="1">🤖 <span class="hide-xs">For Agents</span></button>
          <a class="btn btn-sm btn-accent" href="${escHtml(pub)}/">Open App ↗</a>
        </div>
      </div>
      <nav class="nav-strip-wrap" aria-label="Status sections">
        <div class="nav-strip">${navHtml}</div>
      </nav>
    </header>

    <main id="status-app" class="container" aria-live="polite">${noJsSummary}</main>

    <footer class="footer">
      <div>
        <strong>SPRAY.LAND</strong> · Public zero-PII status &amp; open archive portal · GitHub Pages outage-resilient
      </div>
      <div class="footer-links">
        <a href="${escHtml(base)}data/status.json">JSON</a>
        <a href="${escHtml(base)}index.md">Markdown</a>
        <a href="${escHtml(base)}feed.xml">Atom RSS</a>
        <a href="${escHtml(pub)}/llms.txt">llms.txt</a>
        <a href="${escHtml(pub)}/openapi.json">OpenAPI</a>
        <a href="https://github.com/maximusmaximus/graffiland" target="_blank" rel="noopener">GitHub</a>
        <a href="https://github.com/maximusmaximus/graffiland-mirror" target="_blank" rel="noopener">Failover Mirror</a>
      </div>
    </footer>

    <script>window.__SPRAY_STATUS_BOOTSTRAP__ = ${bootJson};</script>
    <script type="module" src="${escHtml(base)}app.js"></script>
  </body>
</html>
`;
}

async function fetchLiveSnapshotWithFallback({ apiOrigin, publicOrigin, commitSha, timeoutMs = 10000 }) {
  const api = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${api}/api/public/status`, {
      headers: { Accept: 'application/json', 'User-Agent': 'sprayland-status-snapshotter/1.0' },
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data?.overview || !data?.network) throw new Error('Invalid status JSON');
    return { snapshot: { ...data, source: 'scheduled-snapshot' }, liveOk: true };
  } catch (err) {
    return {
      snapshot: buildOfflineFallbackSnapshot({
        publicOrigin,
        apiOrigin,
        commitSha,
        apiDownError: err?.name === 'AbortError' ? 'timeout' : String(err?.message || 'unreachable')
      }),
      liveOk: false
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Emits all static Status Portal HTML, CSS, JS, JSON, Markdown, Atom RSS & SVG badges into `<outDir>/status/`.
 */
export async function buildStatusPortalFiles({
  outDir = path.join(REPO_ROOT, 'dist'),
  publicOrigin = process.env.PUBLIC_URL || 'https://spray.land',
  apiOrigin = process.env.VITE_API_BASE || 'https://api.spray.land',
  statusBasePath = '/status/',
  commitSha = process.env.GITHUB_SHA || '',
  fetchLive = false,
  snapshotOverride = null
} = {}) {
  const statusDir = path.join(outDir, 'status');
  fs.mkdirSync(statusDir, { recursive: true });

  let snapshot = snapshotOverride;
  let liveFetched = false;
  if (!snapshot && fetchLive) {
    const fetched = await fetchLiveSnapshotWithFallback({ apiOrigin, publicOrigin, commitSha });
    snapshot = fetched.snapshot;
    liveFetched = fetched.liveOk;
  }
  if (!snapshot) {
    snapshot = buildOfflineFallbackSnapshot({ publicOrigin, apiOrigin, commitSha });
  }

  const written = [];
  const emit = (rel, content) => {
    const abs = path.join(statusDir, rel);
    writeUtf8Lf(abs, content);
    written.push(`status/${rel.replace(/\\/g, '/')}`);
  };

  // Copy static assets (styles.css & app.js)
  const cssSrc = path.join(REPO_ROOT, 'client/status/styles.css');
  const jsSrc = path.join(REPO_ROOT, 'client/status/app.js');
  emit('styles.css', fs.readFileSync(cssSrc, 'utf8'));
  emit('app.js', fs.readFileSync(jsSrc, 'utf8'));

  // Emit 8 static outage-proof JSON fallback files
  emit('data/status.json', `${JSON.stringify(snapshot, null, 2)}\n`);
  emit('data/network.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, overview: snapshot.overview, network: snapshot.network }, null, 2)}\n`);
  emit('data/models.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, overview: snapshot.overview, models: snapshot.models }, null, 2)}\n`);
  emit('data/features.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, overview: snapshot.overview, features: snapshot.features }, null, 2)}\n`);
  emit('data/stats.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, overview: snapshot.overview, stats: snapshot.stats }, null, 2)}\n`);
  emit('data/lands.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, landsArchive: snapshot.landsArchive }, null, 2)}\n`);
  emit('data/backups.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, backups: snapshot.backups }, null, 2)}\n`);
  emit('data/history.json', `${JSON.stringify({ schemaVersion: snapshot.schemaVersion, generatedAt: snapshot.generatedAt, uptime90dPct: snapshot.overview?.uptime90dPct ?? 100, uptimeDays90: snapshot.network?.uptimeDays90 || [], latencySeries: snapshot.network?.latencySeries || [], weeklyGrowth: snapshot.stats?.weeklyGrowth || [] }, null, 2)}\n`);

  // Emit 7 static Markdown twins
  for (const r of STATUS_ROUTES) {
    emit(r.mdFile, renderStatusMarkdown(snapshot, r.id));
  }

  // Emit Atom RSS feed
  emit('feed.xml', renderStatusAtomFeed(snapshot));

  // Emit 6 dark-neon SVG shield badges
  const ov = snapshot.overview || {};
  const tone = ov.overallStatus === 'outage' ? 'outage' : ov.overallStatus === 'degraded' ? 'warn' : 'ok';
  emit('badge.svg', renderStatusBadgeSvg({ label: 'SPRAY.LAND', value: ov.overallStatus || 'operational', tone }));
  emit('badge-uptime.svg', renderStatusBadgeSvg({ label: 'uptime 90d', value: `${ov.uptime90dPct ?? 100}%`, tone: 'ok' }));
  emit('badge-lands.svg', renderStatusBadgeSvg({ label: 'virtual lands', value: String(snapshot.stats?.lands ?? 0), tone: 'ok' }));
  emit('badge-artworks.svg', renderStatusBadgeSvg({ label: '3D artworks', value: String(snapshot.stats?.activeSculptures ?? 0), tone: 'pink' }));
  emit('badge-models.svg', renderStatusBadgeSvg({ label: '3D models', value: (snapshot.models?.totalAssetsIndexed || 0).toLocaleString('en-US'), tone: 'ok' }));
  emit('badge-backup.svg', renderStatusBadgeSvg({
    label: 'DR backup',
    value: snapshot.backups?.health === 'healthy' ? 'verified' : String(snapshot.backups?.health || 'ready').replace(/_/g, ' '),
    tone: snapshot.backups?.health === 'healthy' ? 'ok' : 'warn'
  }));

  // Emit 1200x630 PNG Open Graph banners (7 section routes + 8 per-library model cards)
  const ogDir = path.join(statusDir, 'og');
  fs.mkdirSync(ogDir, { recursive: true });
  for (const r of STATUS_ROUTES) {
    const pngBytes = await renderStatusOgPng(snapshot, {
      section: r.id,
      publicOrigin,
      apiOrigin
    });
    fs.writeFileSync(path.join(ogDir, r.ogFile), pngBytes);
    written.push(`status/og/${r.ogFile}`);
  }
  for (const src of snapshot.models?.sources || []) {
    if (!src?.id) continue;
    const pngBytes = await renderStatusOgPng(snapshot, {
      section: 'models',
      sourceId: src.id,
      publicOrigin,
      apiOrigin
    });
    const fname = `model-${src.id}.png`;
    fs.writeFileSync(path.join(ogDir, fname), pngBytes);
    written.push(`status/og/${fname}`);
  }

  // Emit 7 static HTML routes with full OG/Twitter/JSON-LD/alternate-md tags
  const ogSig = computeStatusOgContentSig(snapshot, 'overview');
  for (const r of STATUS_ROUTES) {
    const routeSig = computeStatusOgContentSig(snapshot, r.id);
    const ogPngPath = path.join(statusDir, 'og', r.ogFile);
    const html = renderStaticRouteHtml({
      route: r,
      snapshot,
      publicOrigin,
      apiOrigin,
      statusBasePath,
      ogSig: routeSig,
      ogImageExists: fs.existsSync(ogPngPath)
    });
    const relHtml = r.relDir ? `${r.relDir}/index.html` : 'index.html';
    emit(relHtml, html);
  }

  return { written, snapshot, liveFetched, ogSig };
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const argv = process.argv.slice(2);
  let outDir = path.join(REPO_ROOT, 'dist');
  let fetchLive = false;
  let statusBasePath = '/status/';
  let publicOrigin = process.env.PUBLIC_URL || 'https://spray.land';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-dir' && argv[i + 1]) outDir = path.resolve(argv[++i]);
    else if (argv[i] === '--fetch-live') fetchLive = true;
    else if (argv[i] === '--base-path' && argv[i + 1]) statusBasePath = String(argv[++i]);
    else if (argv[i] === '--public-origin' && argv[i + 1]) publicOrigin = String(argv[++i]);
  }
  buildStatusPortalFiles({ outDir, fetchLive, statusBasePath, publicOrigin }).then((res) => {
    console.log(
      `✅ Built Status Portal (${res.written.length} files, liveFetched=${res.liveFetched}, ogSig=${res.ogSig}).`
    );
  });
}
