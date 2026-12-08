import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildOfflineFallbackSnapshot,
  buildStatusPortalFiles,
  STATUS_ROUTES
} from '../scripts/build-status-portal.mjs';
import { auditPublicArchiveZeroPii } from '../shared/landArchiveExport.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

describe('GitHub Pages Static Status Portal Build (/status/*)', () => {
  test('client/status/app.js passes strict ES module syntax check', () => {
    execFileSync(process.execPath, ['--check', path.join(REPO_ROOT, 'client/status/app.js')], {
      stdio: 'pipe'
    });
  });

  test('buildStatusPortalFiles emits all 7 routes, 8 JSON fallbacks, 7 Markdown twins, RSS feed & 6 SVG badges', async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-status-build-'));
    try {
      const res = await buildStatusPortalFiles({
        outDir: tmpOut,
        publicOrigin: 'https://spray.land',
        apiOrigin: 'https://api.spray.land',
        fetchLive: false
      });

      assert.equal(auditPublicArchiveZeroPii(res.snapshot).ok, true);

      // Verify all 7 static HTML routes have full OG, Twitter, canonical, Markdown alternate & JSON-LD
      for (const r of STATUS_ROUTES) {
        const htmlPath = path.join(tmpOut, 'status', r.relDir ? `${r.relDir}/index.html` : 'index.html');
        assert.ok(fs.existsSync(htmlPath), `Missing ${htmlPath}`);
        const html = fs.readFileSync(htmlPath, 'utf8');
        assert.ok(html.includes('property="og:title"'), `${r.id} missing og:title`);
        assert.ok(html.includes('property="og:description"'), `${r.id} missing og:description`);
        assert.ok(html.includes('property="og:image"'), `${r.id} missing og:image`);
        assert.ok(html.includes('property="og:image:width" content="1200"'), `${r.id} missing og:image:width`);
        assert.ok(html.includes('property="og:image:height" content="630"'), `${r.id} missing og:image:height`);
        assert.ok(html.includes('property="og:image:alt"'), `${r.id} missing og:image:alt`);
        assert.ok(html.includes('name="twitter:card" content="summary_large_image"'), `${r.id} missing twitter:card`);
        assert.ok(html.includes('rel="canonical"'), `${r.id} missing canonical`);
        assert.ok(html.includes('type="text/markdown"'), `${r.id} missing alternate markdown link`);
        assert.ok(html.includes('application/ld+json'), `${r.id} missing JSON-LD`);
        assert.ok(html.includes('window.__SPRAY_STATUS_BOOTSTRAP__'), `${r.id} missing bootstrap`);
        if (r.id === 'lands') {
          assert.ok(html.includes('"@type":"Dataset"'), 'lands route must emit Schema.org Dataset JSON-LD');
        }
      }

      // Verify 8 outage-proof JSON files
      for (const f of ['status', 'network', 'models', 'features', 'stats', 'lands', 'backups', 'history']) {
        const p = path.join(tmpOut, `status/data/${f}.json`);
        assert.ok(fs.existsSync(p), `Missing data/${f}.json`);
        assert.doesNotThrow(() => JSON.parse(fs.readFileSync(p, 'utf8')));
      }

      // Verify 7 Markdown twins
      for (const r of STATUS_ROUTES) {
        const p = path.join(tmpOut, 'status', r.mdFile);
        assert.ok(fs.existsSync(p), `Missing ${r.mdFile}`);
        assert.ok(fs.readFileSync(p, 'utf8').startsWith('---\n'));
      }

      // Verify Atom RSS & 6 SVG badges
      const xml = fs.readFileSync(path.join(tmpOut, 'status/feed.xml'), 'utf8');
      assert.ok(xml.includes('<feed xmlns="http://www.w3.org/2005/Atom">'));
      for (const b of ['badge.svg', 'badge-uptime.svg', 'badge-lands.svg', 'badge-artworks.svg', 'badge-models.svg', 'badge-backup.svg']) {
        const svg = fs.readFileSync(path.join(tmpOut, 'status', b), 'utf8');
        assert.ok(svg.startsWith('<svg '), `Invalid SVG badge ${b}`);
      }

      // Verify degraded outage fallback marks api_worker outage cleanly
      const down = buildOfflineFallbackSnapshot({ apiDownError: 'timeout' });
      assert.equal(down.overview.overallStatus, 'degraded');
      assert.equal(down.network.incidents.length, 1);
      assert.equal(down.network.components.find((c) => c.id === 'api_worker').status, 'outage');
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});
