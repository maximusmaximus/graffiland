import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { generateAgentDiscoveryFiles } from './generate-agent-discovery.mjs';
import { buildStatusPortalFiles } from './build-status-portal.mjs';
import { extractAssetPathsFromHtml } from './smoke-check-prod.mjs';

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

// Workers Static Assets response headers (ignored by GitHub Pages).
// Do NOT put a wildcard `Cache-Control: immutable` on `/assets/*` or `/draco/*` here because
// Cloudflare applies `_headers` even to asset-layer 404 responses whenever the Worker is skipped.
// Instead, `worker/wrangler.toml` enables `run_worker_first = true` and `worker/src/index.js` sets
// status-conditional `Cache-Control: public, max-age=31536000, immutable` strictly on real 200/206/304
// bundles and `Cache-Control: no-store, no-cache, must-revalidate` on 404 misses.
fs.writeFileSync(
  path.join(process.cwd(), 'dist', '_headers'),
  [
    '/assets/*',
    '  X-Content-Type-Options: nosniff',
    '',
    '/draco/*',
    '  X-Content-Type-Options: nosniff',
    '',
    '/sw.js',
    '  Cache-Control: no-cache, no-store, must-revalidate',
    '  CDN-Cache-Control: no-store',
    '',
    '/index.html',
    '  Cache-Control: public, max-age=0, must-revalidate',
    '  CDN-Cache-Control: no-store',
    ''
  ].join('\n')
);

// Guard against dangling Vite manifest links before uploading dist/ to Cloudflare.
for (const htmlRelPath of ['index.html', 'admin/index.html']) {
  const htmlAbsPath = path.join(process.cwd(), 'dist', htmlRelPath);
  if (!fs.existsSync(htmlAbsPath)) continue;
  const htmlContent = fs.readFileSync(htmlAbsPath, 'utf8');
  const referencedAssets = extractAssetPathsFromHtml(htmlContent);
  if (referencedAssets.length === 0) {
    throw new Error(`Pages build verification failed: dist/${htmlRelPath} references zero /assets/* bundles.`);
  }
  for (const assetRelUrl of referencedAssets) {
    const assetAbsPath = path.join(process.cwd(), 'dist', assetRelUrl.replace(/^\/+/, ''));
    if (!fs.existsSync(assetAbsPath)) {
      throw new Error(
        `Pages build verification failed: dist/${htmlRelPath} references missing file ${assetRelUrl}.`
      );
    }
  }
}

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
