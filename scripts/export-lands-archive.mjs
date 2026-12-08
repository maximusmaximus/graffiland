#!/usr/bin/env node
/**
 * Exports the public, strictly Zero-PII SPRAY.LAND Open-Data Virtual Lands Archive
 * into a target directory ready for `maximusmaximus/sprayland-lands-archive` and
 * versioned GitHub Releases (including optional custom GLB media manifest).
 *
 * Usage:
 *   node scripts/export-lands-archive.mjs --out-dir ./lands-archive-out
 *   node scripts/export-lands-archive.mjs --sqlite ./local.db --out-dir ./lands-archive-out
 */

import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  auditPublicArchiveZeroPii,
  buildOpenLandsArchiveDataset,
  DEFAULT_LANDS_ARCHIVE_REPO,
  renderAttributionMarkdown,
  renderLicenseDataMarkdown
} from '../shared/landArchiveExport.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    outDir: path.resolve('.lands-archive-out'),
    sqlite: '',
    d1Name: process.env.DR_D1_NAME || 'graffiland-db',
    wranglerConfig: path.resolve('worker/wrangler.toml'),
    archiveRepo: process.env.LANDS_ARCHIVE_REPO || DEFAULT_LANDS_ARCHIVE_REPO,
    publicOrigin: process.env.PUBLIC_URL || 'https://spray.land',
    apiOrigin: process.env.VITE_API_BASE || 'https://api.spray.land',
    skipVoxels: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === '--sqlite' && argv[i + 1]) args.sqlite = path.resolve(argv[++i]);
    else if (a === '--d1-name' && argv[i + 1]) args.d1Name = String(argv[++i]);
    else if (a === '--wrangler-config' && argv[i + 1]) args.wranglerConfig = path.resolve(argv[++i]);
    else if (a === '--archive-repo' && argv[i + 1]) args.archiveRepo = String(argv[++i]);
    else if (a === '--skip-voxels') args.skipVoxels = true;
  }
  return args;
}

function quoteWinArg(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^%]/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

function runWrangler(wranglerArgs) {
  if (process.platform === 'win32') {
    const cmdLine = ['npx.cmd', 'wrangler', ...wranglerArgs.map(quoteWinArg)].join(' ');
    return execSync(cmdLine, { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  }
  return execFileSync('npx', ['wrangler', ...wranglerArgs], {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024
  });
}

function queryRemoteD1(sql, args) {
  try {
    const raw = runWrangler([
      'd1',
      'execute',
      args.d1Name,
      '--remote',
      '--config',
      args.wranglerConfig,
      '--json',
      '--command',
      sql
    ]);
    const idx = raw.indexOf('[');
    if (idx < 0) return [];
    const parsed = JSON.parse(raw.slice(idx));
    return Array.isArray(parsed) && parsed[0]?.results ? parsed[0].results : [];
  } catch (err) {
    console.warn(`⚠️ D1 query fallback ([]): ${String(err?.message || err).slice(0, 140)}`);
    return [];
  }
}

// Strictly allow-listed non-PII SQL projections — NEVER select email, encrypted_wallet_json, or unlock_secret_hash!
const PUBLIC_QUERIES = {
  users:
    'SELECT id, username, name, wallet_address, custom_payout_address, profile_public, show_agent_names FROM users;',
  parcels:
    'SELECT parcel_id, geohash, center_lat, center_lng, first_claimant_sub, updated_at FROM land_parcels;',
  stewardStates:
    'SELECT parcel_id, steward_sub, steward_name, steward_type, status, claimed_at, lease_expires_at, inactivity_expires_at, had_human_interaction FROM land_steward_state;',
  volumes:
    'SELECT parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, z_scale, rotation_deg, base_altitude_m, footprint_area_sqm, volume_cubic_m FROM land_volumes;',
  curations:
    'SELECT parcel_id, custom_name, curation_note, featured_sculpture_id, allow_public_ar FROM parcel_curations;',
  settings:
    'SELECT parcel_id, allow_contributor_edits, freeze_placements, require_approval, public_edit_mode, chat_access_mode FROM land_settings;',
  sculptures:
    'SELECT id, parcel_id, title, description, creator_sub, creator_name, recipient_address, lat, lng, altitude, geohash, place_name, country, voxels_json, voxel_count, pol_score, proof_hash, preview_data_url, og_preview_url, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain, royalty_bps, hidden, created_at FROM sculptures WHERE hidden = 0;',
  sculptureModels:
    'SELECT sculpture_id, parcel_id, model_format, mime_type, source_type, model_url, model_cid, gateway_url, byte_length, scale, rotation_y FROM sculpture_models;',
  sculptureAnchors:
    'SELECT sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev FROM sculpture_anchors;',
  landmarks:
    'SELECT parcel_id, descriptor_digest, keyframe_count, feature_count, anchor_cid, anchor_uri FROM parcel_landmark_anchors;',
  entityLinks:
    'SELECT id, parcel_id, sculpture_id, entity_type, link_type, direction, title, description, target_url, target_parcel_id, target_sculpture_id, preview_url, is_hidden, enabled, created_at FROM entity_links WHERE is_hidden = 0 AND enabled = 1;',
  landTriggers:
    'SELECT id, parcel_id, sculpture_id, target_type, trigger_type, name, description, unlock_mode, unlock_hint, proximity_radius_m, action_type, cooldown_sec, fire_count, is_hidden, enabled, created_at FROM land_triggers WHERE is_hidden = 0 AND enabled = 1;',
  landQuests:
    'SELECT id, parcel_id, title, prompt, theme, bounty_eth, max_completions, completions_count, status, created_at FROM land_quests;',
  viewStats:
    'SELECT parcel_id, page_views, in_person_views FROM land_view_stats;'
};

function readRowsFromSqlite(sqlitePath) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  const safeAll = (sql) => {
    try {
      return db.prepare(sql).all();
    } catch {
      return [];
    }
  };
  try {
    const out = {};
    for (const [k, sql] of Object.entries(PUBLIC_QUERIES)) {
      out[k] = safeAll(sql);
    }
    return out;
  } finally {
    db.close();
  }
}

function readRowsFromRemoteD1(args) {
  const out = {};
  for (const [k, sql] of Object.entries(PUBLIC_QUERIES)) {
    out[k] = queryRemoteD1(sql, args);
  }
  return out;
}

function writeUtf8(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, String(content).replace(/\r\n/g, '\n'), 'utf8');
}

function renderArchiveReadme(dataset) {
  const m = dataset.manifest;
  return [
    '# SPRAY.LAND — Open-Data Virtual Lands Archive',
    '',
    'Automated, **zero-PII**, schema-validated snapshot of every public Virtual Land and visible 3D artwork on [SPRAY.LAND](https://spray.land) — designed for preservation, spatial mapping, research, AI agents, and building extensions.',
    '',
    '## Latest Snapshot',
    '',
    `- **Virtual Lands**: **${m.counts.lands.toLocaleString('en-US')}**`,
    `- **Visible 3D Artworks**: **${m.counts.sculptures.toLocaleString('en-US')}**`,
    `- **Custom R2 GLB Media Refs**: **${m.counts.customR2MediaObjects.toLocaleString('en-US')}** (see GitHub Releases for offline \`.tar.zst\` bundles)`,
    `- **Countries / Regions**: **${m.counts.countries}**`,
    `- **Content Digest (SHA-256)**: \`${m.contentSha256Short}\``,
    `- **Exported (UTC)**: \`${m.exportedAt}\``,
    '',
    '## Key Files',
    '',
    '| Path | Format | Best For |',
    '| :--- | :--- | :--- |',
    '| `catalog/index.json` | JSON | Lightweight search & browsing of all public lands |',
    '| `catalog/lands.geojson` | RFC 7946 GeoJSON | Mapbox, MapLibre, QGIS, Leaflet, Felt, GeoJSON.io |',
    '| `catalog/sculptures.ndjson` | NDJSON | Streaming, DuckDB, Python/Pandas, jq |',
    '| `catalog/catalog-sources.json` | JSON | Pinned commit SHAs & licenses for all 8 3D asset catalogs |',
    '| `lands/<PARCEL_ID>/land.json` | JSON | Full self-contained land record + anchors + links + quests |',
    '| `lands/<PARCEL_ID>/models.json` | JSON | Direct GLB / IPFS CID / license refs for that land |',
    '| `lands/<PARCEL_ID>/voxels/*.json` | JSON | Raw voxel geometry for hand-drawn voxel artworks |',
    '| `schemas/land-archive.v1.schema.json` | JSON Schema 2020-12 | Automated validation |',
    '',
    '## Live On-Demand API & Agent Tooling',
    '',
    '- Single land JSON: `https://api.spray.land/api/public/lands/<PARCEL_ID>/export`',
    '- Single land GeoJSON: `https://api.spray.land/api/public/lands/<PARCEL_ID>/export?format=geojson`',
    '- Single land Markdown (for LLMs/agents): `curl -H "Accept: text/markdown" https://api.spray.land/api/public/lands/<PARCEL_ID>/export`',
    '- Live Status & Downloads Portal: `https://spray.land/status/lands/`',
    '',
    '## Offline Custom GLB Bundles',
    '',
    'Git tracks compact JSON, GeoJSON, and voxel files so `git clone` stays fast. Full offline bundles (`sprayland-lands-data-YYYY-MM-DD.zip` and `sprayland-lands-media-YYYY-MM-DD.tar.zst`) are published under **GitHub Releases** whenever content changes.',
    '',
    '## Starter Examples',
    '',
    'See `examples/` for minimal copy-paste starters in **Three.js**, **Python + DuckDB**, and **Node/MCP agent remixing**.',
    '',
    '## Privacy & Attribution',
    '',
    'See [`ATTRIBUTION.md`](./ATTRIBUTION.md) and [`LICENSE-DATA.md`](./LICENSE-DATA.md). Every build runs an automated fail-closed zero-PII gate.',
    ''
  ].join('\n');
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(srcPath, destPath);
    else fs.copyFileSync(srcPath, destPath);
  }
}

export async function runExportLandsArchive(opts) {
  const rows = opts.sqlite ? readRowsFromSqlite(opts.sqlite) : readRowsFromRemoteD1(opts);
  const dataset = await buildOpenLandsArchiveDataset({
    ...rows,
    archiveRepo: opts.archiveRepo || DEFAULT_LANDS_ARCHIVE_REPO,
    publicOrigin: opts.publicOrigin || 'https://spray.land',
    apiOrigin: opts.apiOrigin || 'https://api.spray.land',
    includeVoxelFiles: !opts.skipVoxels
  });

  // Clean output directory cleanly before emitting fresh deterministic tree
  fs.mkdirSync(opts.outDir, { recursive: true });
  for (const sub of ['catalog', 'lands', 'schemas', 'examples']) {
    fs.rmSync(path.join(opts.outDir, sub), { recursive: true, force: true });
  }

  writeUtf8(path.join(opts.outDir, 'manifest.json'), `${JSON.stringify(dataset.manifest, null, 2)}\n`);
  writeUtf8(path.join(opts.outDir, 'catalog/index.json'), `${JSON.stringify(dataset.index, null, 2)}\n`);
  writeUtf8(path.join(opts.outDir, 'catalog/lands.geojson'), `${JSON.stringify(dataset.geojson, null, 2)}\n`);
  writeUtf8(path.join(opts.outDir, 'catalog/sculptures.ndjson'), dataset.sculpturesNdjson);
  writeUtf8(
    path.join(opts.outDir, 'catalog/catalog-sources.json'),
    `${JSON.stringify(dataset.catalogSources, null, 2)}\n`
  );
  writeUtf8(
    path.join(opts.outDir, 'catalog/custom-media-refs.json'),
    `${JSON.stringify(dataset.customR2MediaRefs, null, 2)}\n`
  );

  for (const [pid, landDoc] of Object.entries(dataset.landBundles)) {
    writeUtf8(
      path.join(opts.outDir, `lands/${pid}/land.json`),
      `${JSON.stringify(landDoc, null, 2)}\n`
    );
    writeUtf8(
      path.join(opts.outDir, `lands/${pid}/models.json`),
      `${JSON.stringify(dataset.landModelManifests[pid], null, 2)}\n`
    );
  }
  for (const [relPath, voxDoc] of Object.entries(dataset.voxelFiles)) {
    writeUtf8(path.join(opts.outDir, relPath), `${JSON.stringify(voxDoc)}\n`);
  }

  const schemaSrc = path.join(REPO_ROOT, 'schemas/land-archive.v1.schema.json');
  if (fs.existsSync(schemaSrc)) {
    fs.mkdirSync(path.join(opts.outDir, 'schemas'), { recursive: true });
    fs.copyFileSync(schemaSrc, path.join(opts.outDir, 'schemas/land-archive.v1.schema.json'));
  }
  copyDirRecursive(
    path.join(REPO_ROOT, 'examples/lands-archive'),
    path.join(opts.outDir, 'examples')
  );

  writeUtf8(path.join(opts.outDir, 'ATTRIBUTION.md'), renderAttributionMarkdown(dataset));
  writeUtf8(path.join(opts.outDir, 'LICENSE-DATA.md'), renderLicenseDataMarkdown());
  writeUtf8(path.join(opts.outDir, 'README.md'), renderArchiveReadme(dataset));

  // Final post-write disk audit on emitted manifest & text files
  const finalAudit = auditPublicArchiveZeroPii({
    readme: fs.readFileSync(path.join(opts.outDir, 'README.md'), 'utf8'),
    attribution: fs.readFileSync(path.join(opts.outDir, 'ATTRIBUTION.md'), 'utf8')
  });
  if (!finalAudit.ok) {
    throw new Error(`Post-write Zero-PII check failed: ${finalAudit.violations.join('; ')}`);
  }

  return dataset;
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const args = parseArgs(process.argv.slice(2));
  runExportLandsArchive(args)
    .then((dataset) => {
      const m = dataset.manifest;
      console.log(
        `✅ Open-Data Lands Archive exported to ${args.outDir}: ${m.counts.lands} lands, ${m.counts.sculptures} artworks, ${m.counts.customR2MediaObjects} custom GLBs, sha256=${m.contentSha256Short}`
      );
    })
    .catch((err) => {
      console.error(`❌ ${err?.message || err}`);
      process.exit(1);
    });
}
