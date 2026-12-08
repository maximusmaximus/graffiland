import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { generateAgentDiscoveryFiles } from './generate-agent-discovery.mjs';
import { buildStatusPortalFiles } from './build-status-portal.mjs';

const basePath = process.env.VITE_BASE_PATH || '/';
const apiBase =
  process.env.VITE_API_BASE || 'https://api.spray.land';
const publicUrl = process.env.PUBLIC_URL || 'https://spray.land';

// Auto-sync user-facing What's New changelog & Feature Rating milestones from merged commits on main
try {
  execSync('node scripts/sync-feature-changelog.mjs --write', {
    stdio: 'inherit'
  });
} catch (err) {
  console.warn('[build-pages] Skipped git changelog sync:', err?.message || err);
}

execSync('npx vite build', {
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_BASE_PATH: basePath,
    VITE_API_BASE: apiBase
  }
});

// Emit static agent-readiness manifests (robots.txt, sitemap.xml, llms.txt, /.well-known/*)
const generatedFiles = await generateAgentDiscoveryFiles({
  outDir: path.join(process.cwd(), 'dist'),
  publicOrigin: publicUrl,
  apiOrigin: apiBase
});
if (!generatedFiles.includes('.well-known/agent-skills/index.json')) {
  throw new Error('Pages build verification failed: agent discovery manifests were not generated.');
}

// Emit static outage-proof Status Portal (/status/*, data/*.json, *.md, feed.xml, badge*.svg)
const statusBuild = await buildStatusPortalFiles({
  outDir: path.join(process.cwd(), 'dist'),
  publicOrigin: publicUrl,
  apiOrigin: apiBase,
  fetchLive: process.env.FETCH_LIVE_STATUS_SNAPSHOT === '1'
});
if (!statusBuild.written.includes('status/index.html')) {
  throw new Error('Pages build verification failed: status portal was not generated.');
}

// Workers Static Assets: hashed Vite bundles are immutable (ignored by GitHub Pages).
fs.writeFileSync(
  path.join(process.cwd(), 'dist', '_headers'),
  '/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n'
);

// Guard against static replacement regressions (e.g. non-literal import.meta?.env skipping VITE_API_BASE)
const assetsDir = path.join(process.cwd(), 'dist', 'assets');
const entryFiles = fs
  .readdirSync(assetsDir)
  .filter((name) => /^index-.*\.js$/.test(name));
if (entryFiles.length === 0) {
  throw new Error('Pages build verification failed: no dist/assets/index-*.js entry bundle found.');
}
const combinedEntryCode = entryFiles
  .map((name) => fs.readFileSync(path.join(assetsDir, name), 'utf8'))
  .join('\n');
if (!combinedEntryCode.includes(apiBase) || combinedEntryCode.includes('.VITE_API_BASE')) {
  throw new Error(
    `Pages build verification failed: expected VITE_API_BASE (${apiBase}) to be statically inlined without leftover .VITE_API_BASE references.`
  );
}
