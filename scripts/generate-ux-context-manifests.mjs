#!/usr/bin/env node
/**
 * Generates deterministic, lightweight repository context manifests for authorized
 * SPRAY.LAND UX evolution agents (`repo_get_context_manifests` / CI artifact / R2 upload).
 *
 * Usage:
 *   node scripts/generate-ux-context-manifests.mjs [--out dist/ux-manifests] [--summary]
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getAllProfileFeatureMilestones,
  getWhatsNewChangelogEntries
} from '../shared/featureCatalog.mjs';
import { ALLOWED_TELEMETRY_EVENTS } from '../shared/telemetryService.mjs';
import {
  ALLOWED_SPRAYLAND_VIEWS,
  DEFAULT_ALLOWED_REPO,
  DEFAULT_REPO_VISIBILITY,
  HARD_BLOCKED_ACTIONS,
  SPRAYLAND_DEFAULT_PATH_ALLOWLIST,
  SPRAYLAND_GLOBAL_PATH_DENYLIST,
  evaluateFilePath
} from '../shared/uxAgentPolicy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  let outDir = path.join(ROOT, 'dist', 'ux-manifests');
  let summaryOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1]) {
      outDir = path.resolve(ROOT, argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--summary') {
      summaryOnly = true;
    }
  }
  return { outDir, summaryOnly };
}

function getHeadSha() {
  try {
    return execSync('git rev-parse HEAD', { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    return 'unknown';
  }
}

function walkFiles(dirRel) {
  const start = path.join(ROOT, dirRel);
  if (!fs.existsSync(start)) return [];
  const results = [];
  const stack = [start];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const ent of entries) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (/\.(js|jsx|mjs|css)$/.test(ent.name)) {
        results.push(path.relative(ROOT, full).replace(/\\/g, '/'));
      }
    }
  }
  results.sort();
  return results;
}

function extractCssCustomProperties(relPath) {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return [];
  const raw = fs.readFileSync(full, 'utf8');
  const seen = new Map();
  const re = /(--[a-zA-Z0-9_-]{2,48})\s*:\s*([^;}{]{1,120});/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    const name = m[1];
    if (!seen.has(name)) {
      seen.set(name, m[2].replace(/\s+/g, ' ').trim());
    }
  }
  return [...seen.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([token, sampleValue]) => ({ token, sampleValue }));
}

function extractExportsSummary(relPath) {
  const raw = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
  const lines = raw.split(/\r?\n/).length;
  const named = [];
  const re = /^\s*export\s+(?:async\s+)?(?:function|const|class)\s+([A-Za-z0-9_$]+)/gm;
  let m;
  while ((m = re.exec(raw)) !== null && named.length < 24) {
    named.push(m[1]);
  }
  const hasDefault = /^\s*export\s+default\b/m.test(raw);
  return { lines, hasDefault, exports: named };
}

function buildTelemetryEventMap(clientFiles) {
  const events = [...ALLOWED_TELEMETRY_EVENTS].sort();
  /** @type {Record<string, string[]>} */
  const map = Object.fromEntries(events.map((ev) => [ev, []]));
  for (const rel of clientFiles) {
    const raw = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    for (const ev of events) {
      if (raw.includes(`'${ev}'`) || raw.includes(`"${ev}"`)) {
        map[ev].push(rel);
      }
    }
  }
  return map;
}

export function generateUxContextManifests() {
  const headSha = getHeadSha();
  const generatedAt = new Date().toISOString();
  const grantPolicy = {
    pathAllowlist: [...SPRAYLAND_DEFAULT_PATH_ALLOWLIST],
    pathDenylist: []
  };

  const clientFiles = [
    ...walkFiles('client/src/components'),
    ...walkFiles('client/src/hooks'),
    ...walkFiles('client/src/utils'),
    ...walkFiles('client/src/admin')
  ];
  for (const top of ['client/src/App.jsx', 'client/src/main.jsx', 'client/src/styles.css']) {
    if (fs.existsSync(path.join(ROOT, top))) clientFiles.push(top);
  }
  clientFiles.sort();

  const uiInventory = clientFiles.map((rel) => {
    const writeEval = evaluateFilePath(rel, grantPolicy, SPRAYLAND_GLOBAL_PATH_DENYLIST, 'write');
    const summary = rel.endsWith('.css')
      ? { lines: fs.readFileSync(path.join(ROOT, rel), 'utf8').split(/\r?\n/).length, hasDefault: false, exports: [] }
      : extractExportsSummary(rel);
    return {
      path: rel,
      editableByUxAgent: writeEval.allowed,
      policyLayer: writeEval.layer,
      ...summary
    };
  });

  const featureCatalog = {
    headSha,
    generatedAt,
    milestones: getAllProfileFeatureMilestones(),
    recentChangelog: getWhatsNewChangelogEntries().slice(0, 30)
  };

  const designSystem = {
    headSha,
    generatedAt,
    brandDoc: fs.existsSync(path.join(ROOT, 'brand', 'BRAND.md')) ? 'brand/BRAND.md' : null,
    appCssTokens: extractCssCustomProperties('client/src/styles.css'),
    adminCssTokensReadOnly: extractCssCustomProperties('client/src/admin/admin.css')
  };

  const telemetryEventMap = {
    headSha,
    generatedAt,
    allowedViews: [...ALLOWED_SPRAYLAND_VIEWS],
    clientEvents: buildTelemetryEventMap(clientFiles.filter((f) => !f.endsWith('.css')))
  };

  const policySnapshot = {
    repo: DEFAULT_ALLOWED_REPO,
    defaultVisibility: DEFAULT_REPO_VISIBILITY,
    headSha,
    generatedAt,
    defaultPathAllowlist: [...SPRAYLAND_DEFAULT_PATH_ALLOWLIST],
    globalPathDenylist: [...SPRAYLAND_GLOBAL_PATH_DENYLIST],
    hardBlockedActions: [...HARD_BLOCKED_ACTIONS]
  };

  const index = {
    schemaVersion: '1.0.0',
    repo: DEFAULT_ALLOWED_REPO,
    headSha,
    generatedAt,
    counts: {
      totalUiFiles: uiInventory.length,
      editableUiFiles: uiInventory.filter((f) => f.editableByUxAgent).length,
      lockedUiFiles: uiInventory.filter((f) => !f.editableByUxAgent).length,
      appCssTokens: designSystem.appCssTokens.length,
      milestones: featureCatalog.milestones.length,
      telemetryEvents: ALLOWED_TELEMETRY_EVENTS.size
    },
    files: [
      'feature_catalog.json',
      'design_system.json',
      'ui_inventory.json',
      'telemetry_event_map.json',
      'policy_snapshot.json'
    ]
  };

  return {
    'index.json': index,
    'feature_catalog.json': featureCatalog,
    'design_system.json': designSystem,
    'ui_inventory.json': { headSha, generatedAt, files: uiInventory },
    'telemetry_event_map.json': telemetryEventMap,
    'policy_snapshot.json': policySnapshot
  };
}

const isDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const { outDir, summaryOnly } = parseArgs(process.argv.slice(2));
  const bundle = generateUxContextManifests();
  if (!summaryOnly) {
    fs.mkdirSync(outDir, { recursive: true });
    for (const [name, data] of Object.entries(bundle)) {
      fs.writeFileSync(path.join(outDir, name), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    }
  }
  console.log(JSON.stringify({ outDir: summaryOnly ? null : path.relative(ROOT, outDir).replace(/\\/g, '/'), ...bundle['index.json'] }, null, 2));
}
