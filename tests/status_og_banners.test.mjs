import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { describe } from 'node:test';
import {
  buildStatusOgMetadata,
  buildStatusSharePageHtml,
  renderStatusOgPng,
  STATUS_OG_BOTTOM_SAFE_TOP_Y,
  STATUS_OG_HEIGHT,
  STATUS_OG_RENDER_VERSION,
  STATUS_OG_WIDTH,
  VALID_STATUS_SECTIONS
} from '../shared/statusOgRenderer.mjs';
import { decodePngToRgba } from '../shared/landOgImage.mjs';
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

  test('status OG banners render the official SPRAY.LAND lockup, smooth Audiowide header, and clear X.com bottom safe-zone', async () => {
    assert.equal(STATUS_OG_RENDER_VERSION, 'v2');
    const snap = buildOfflineFallbackSnapshot({ nowIso: '2026-12-08T15:12:00.000Z' });
    snap.stats.lands = 263;
    snap.stats.activeSculptures = 436;

    const overviewPng = await renderStatusOgPng(snap, { section: 'overview' });
    const dec = await decodePngToRgba(overviewPng, { maxDim: 1200 });
    assert.ok(dec, 'decodePngToRgba must decode rendered status PNG');
    assert.equal(dec.width, STATUS_OG_WIDTH);
    assert.equal(dec.height, STATUS_OG_HEIGHT);

    const { rgba, width } = dec;
    let lockupWhite = 0;
    let lockupColorMark = 0;
    for (let y = 68; y < 105; y += 1) {
      for (let x = 80; x < 350; x += 1) {
        const i = (y * width + x) * 4;
        const r = rgba[i]; const g = rgba[i + 1]; const b = rgba[i + 2];
        if (r > 210 && g > 210 && b > 210) lockupWhite += 1;
        // Official gradient spray can has distinct magenta/violet/cyan chroma at x < 120
        if (x < 120 && Math.max(r, g, b) - Math.min(r, g, b) > 85) lockupColorMark += 1;
      }
    }
    assert.ok(lockupWhite > 400, `Expected crisp SPRAY.LAND wordmark pixels, got ${lockupWhite}`);
    assert.ok(lockupColorMark > 40, `Expected colored gradient spray can mark pixels, got ${lockupColorMark}`);

    // X.com bottom safe-zone (y: 540..610) stays clear of bright text or footer overlays
    let bottomBright = 0;
    for (let y = STATUS_OG_BOTTOM_SAFE_TOP_Y + 8; y < 610; y += 1) {
      for (let x = 40; x < 1160; x += 1) {
        const i = (y * width + x) * 4;
        const luma = rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114;
        if (luma >= 140) bottomBright += 1;
      }
    }
    assert.equal(
      bottomBright,
      0,
      `Expected zero bright text/badge pixels in status banner bottom safe-zone, found ${bottomBright}`
    );
  });
});
