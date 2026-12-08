import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import {
  buildStatusOgMetadata,
  buildStatusSharePageHtml,
  renderStatusOgPng,
  STATUS_OG_HEIGHT,
  STATUS_OG_WIDTH,
  VALID_STATUS_SECTIONS
} from '../shared/statusOgRenderer.mjs';
import {
  buildOfflineFallbackSnapshot,
  buildStatusPortalFiles
} from '../scripts/build-status-portal.mjs';
import { readPngDimensions, verifyBuiltStatusOg } from '../scripts/verify-og-tags.mjs';

describe('Status Portal 1200×630 PNG Open Graph Banners & Social Share HTML', () => {
  test('renderStatusOgPng produces valid 1200×630 RGB PNGs under 300 KB across all sections & model cards', async () => {
    const snap = buildOfflineFallbackSnapshot({ nowIso: '2026-12-08T07:45:00.000Z' });
    snap.stats.lands = 263;
    snap.stats.activeSculptures = 436;
    snap.stats.users = 20;
    snap.stats.verifiedAgents = 6;
    snap.stats.totalPageViews = 739;

    for (const sec of VALID_STATUS_SECTIONS) {
      const png = await renderStatusOgPng(snap, { section: sec });
      const dims = readPngDimensions(png);
      assert.deepEqual(dims, { width: STATUS_OG_WIDTH, height: STATUS_OG_HEIGHT }, `section=${sec}`);
      assert.ok(png.byteLength > 2000 && png.byteLength < 300 * 1024, `section=${sec} size=${png.byteLength}`);
    }

    // Dynamic per-library model card & per-feature card
    const kenneyMeta = buildStatusOgMetadata(snap, { section: 'models', sourceId: 'kenney' });
    assert.ok(kenneyMeta.title.length <= 60);
    assert.ok(kenneyMeta.description.length <= 155);
    assert.ok(kenneyMeta.imageUrl.includes('/share/status/models.png?source=kenney&v=og-'));
    const kenneyPng = await renderStatusOgPng(snap, { section: 'models', sourceId: 'kenney' });
    assert.deepEqual(readPngDimensions(kenneyPng), { width: 1200, height: 630 });

    const featMeta = buildStatusOgMetadata(snap, { section: 'features', featureId: 'webxr-ar-studio' });
    assert.ok(featMeta.canonicalUrl.endsWith('/status/features/#feature-webxr-ar-studio'));
    const html = buildStatusSharePageHtml(featMeta);
    assert.ok(html.includes('property="og:image:width" content="1200"'));
    assert.ok(html.includes('property="og:image:height" content="630"'));
    assert.ok(html.includes('name="twitter:card" content="summary_large_image"'));
    assert.ok(html.includes('http-equiv="refresh"'));
  });

  test('buildStatusPortalFiles emits all 15 static 1200×630 PNGs & passes verifyBuiltStatusOg', async () => {
    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-og-verify-'));
    try {
      const res = await buildStatusPortalFiles({ outDir: tmpOut, fetchLive: false });
      const check = verifyBuiltStatusOg(tmpOut);
      assert.equal(check.ok, true, `OG verify errors: ${check.errors.join('; ')}`);
      assert.equal(check.checkedHtml, 7);
      assert.equal(check.checkedPng, 15); // 7 sections + 8 3D catalog sources
      assert.ok(res.written.includes('status/og/overview.png'));
      assert.ok(res.written.includes('status/og/model-kenney.png'));
      assert.ok(res.written.includes('status/og/model-pixels.png'));
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
    }
  });
});
