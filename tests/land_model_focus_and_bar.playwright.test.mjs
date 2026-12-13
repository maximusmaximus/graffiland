/* global document, window */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function resolveChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  try {
    const pwPath = chromium.executablePath();
    if (pwPath && fs.existsSync(pwPath)) return pwPath;
  } catch {
    // ignore when playwright browser is not downloaded
  }
  return '';
}

const CHROME_PATH = resolveChromeExecutable();
const hasChrome = Boolean(CHROME_PATH);
const hasDist = fs.existsSync(path.join(ROOT, 'dist', 'index.html'));
const requireInCi = process.env.CI_REQUIRE_PLAYWRIGHT_OVERFLOW === '1';

if (requireInCi && (!hasChrome || !hasDist)) {
  throw new Error(
    `Playwright land model E2E requires Chrome + dist/: hasChrome=${hasChrome} (${CHROME_PATH || 'none'}), hasDist=${hasDist}`
  );
}

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function publishSeedArtwork({
  baseUrl,
  token,
  title,
  lat,
  lng,
  targetParcelId = '',
  dx = 0,
  dz = 0
}) {
  const res = await fetch(`${baseUrl}/api/sculptures/publish`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'User-Agent': MOBILE_UA
    },
    body: JSON.stringify({
      title,
      description: `Seeded 3D model "${title}" for Playwright viewport fill & object bar E2E.`,
      termsAccepted: true,
      ...(targetParcelId ? { targetParcelId } : {}),
      location: { lat, lng, altitude: 18, accuracy: 4 },
      anchorOffset: { dx, dy: 0, dz, yaw: 0 },
      proofOfLocation: {
        cameraFrames: 6,
        gpsSamples: [
          { lat, lng, t: Date.now() - 3200 },
          { lat: lat + 0.00001, lng: lng + 0.00001, t: Date.now() - 500 }
        ],
        frameHashes: ['a1', 'a2', 'a3', 'a4'],
        gyroSamples: [
          { alpha: 2, beta: 3, gamma: 4 },
          { alpha: 12, beta: 6, gamma: 2 }
        ],
        flowCorrelation: 0.88,
        skyPalette: ['#00f5d4'],
        visualDHash: '1010101010101010',
        frameCount: 6,
        flowScore: 0.88
      },
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
        { x: 0, y: 0.5, z: 0, color: '#ffd166', material: 'matte' },
        { x: 0.4, y: 0.5, z: 0.3, color: '#ff3e7f', material: 'glass' },
        { x: -0.4, y: 1.0, z: -0.3, color: '#ffffff', material: 'neon' }
      ]
    })
  });
  const data = await res.json();
  assert.equal(
    res.ok,
    true,
    `Failed to seed "${title}" (${res.status}): ${JSON.stringify(data)}`
  );
  return data;
}

describe(
  'Live Chromium E2E: 1-Model Viewport Fill & >3-Model Decluttered Bar, Gradients, Stepper & Auto-Scroll',
  { skip: !hasChrome || !hasDist },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-model-bar-e2e-'));
    let srv;
    let baseUrl;
    let browser;
    let authToken = '';
    let singleParcelId = '';
    let singleSculptureId = '';
    let crowdedParcelId = '';
    let crowdedSculptureIds = [];

    before(async () => {
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'model-bar.sqlite');
      process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
      process.env.PINATA_JWT = '';
      process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
      process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

      const { createAppServer } = await import('../server/index.mjs');
      const { app, server } = createAppServer();
      app.use(express.static(path.join(ROOT, 'dist')));
      srv = server;
      await new Promise((resolve) => {
        srv.listen(0, '127.0.0.1', () => {
          baseUrl = `http://127.0.0.1:${srv.address().port}`;
          resolve();
        });
      });

      const loginRes = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          devProfile: { email: 'waffles_e2e@spray.test', name: 'Waffles Artist' }
        })
      }).then((r) => r.json());
      authToken = loginRes.token;
      assert.ok(authToken);

      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({ username: 'waffles_e2e' })
      });

      // 1) Claim a full 16m x 16m x 18m Land ("Waffles") and place 1 small model ("Stare-a-lot") inside it
      const wafflesClaim = await fetch(`${baseUrl}/api/lands/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          lat: 37.7648,
          lng: -122.4312,
          customName: 'Waffles',
          volume: { widthMeters: 16, depthMeters: 16, heightMeters: 18 }
        })
      }).then((r) => r.json());
      singleParcelId = wafflesClaim?.parcel?.parcelId || wafflesClaim?.parcelId || '';
      assert.ok(singleParcelId, `Expected Waffles parcelId, got ${JSON.stringify(wafflesClaim)}`);

      const singlePub = await publishSeedArtwork({
        baseUrl,
        token: authToken,
        title: 'Stare-a-lot',
        lat: 37.7648,
        lng: -122.4312,
        targetParcelId: singleParcelId
      });
      singleSculptureId = singlePub.sculpture.id;
      assert.ok(singleSculptureId);

      // 2) Claim a full 16m x 16m x 18m Land ("Neon Sculpture Park") and place 5 distinct artworks inside it
      const parkLat = 37.7755;
      const parkLng = -122.4194;
      const parkClaim = await fetch(`${baseUrl}/api/lands/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          lat: parkLat,
          lng: parkLng,
          customName: 'Neon Sculpture Park',
          volume: { widthMeters: 16, depthMeters: 16, heightMeters: 18 }
        })
      }).then((r) => r.json());
      crowdedParcelId = parkClaim?.parcel?.parcelId || parkClaim?.parcelId || '';
      assert.ok(crowdedParcelId, `Expected park parcelId, got ${JSON.stringify(parkClaim)}`);

      const parkModels = [
        { title: 'Crystal Fox', dx: -3.2, dz: -2.2 },
        { title: 'Laser Moth', dx: -1.5, dz: 1.4 },
        { title: 'Chrome Owl', dx: 0.4, dz: -2.0 },
        { title: 'Stare-a-lot', dx: 2.0, dz: 1.5 },
        { title: 'Vapor Dragon', dx: 3.4, dz: -0.9 }
      ];
      crowdedSculptureIds = [];
      for (const m of parkModels) {
        const res = await publishSeedArtwork({
          baseUrl,
          token: authToken,
          title: m.title,
          lat: parkLat,
          lng: parkLng,
          targetParcelId: crowdedParcelId,
          dx: m.dx,
          dz: m.dz
        });
        crowdedSculptureIds.push(res.sculpture.id);
      }
      assert.equal(crowdedSculptureIds.length, 5);

      browser = await chromium.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: [
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--enable-webgl',
          '--ignore-gpu-blocklist',
          '--use-gl=angle',
          '--use-angle=swiftshader'
        ]
      });
    });

    after(async () => {
      await browser?.close?.();
      if (srv) {
        srv.closeAllConnections?.();
        await new Promise((resolve) => srv.close(resolve));
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup
      }
    });

    async function openParcelPage(parcelId, { viewport = { width: 390, height: 844 }, mobile = true } = {}) {
      const context = await browser.newContext({
        viewport,
        ...(mobile ? { userAgent: MOBILE_UA, isMobile: true, hasTouch: true } : {})
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));

      const proxyToLocal = async (route, originPrefix) => {
        try {
          const req = route.request();
          const target = req.url().replace(originPrefix, baseUrl);
          const fwdHeaders = { ...req.headers() };
          delete fwdHeaders.host;
          delete fwdHeaders['content-length'];
          const res = await fetch(target, {
            method: req.method(),
            headers: fwdHeaders,
            body: ['GET', 'HEAD'].includes(req.method()) ? undefined : req.postDataBuffer()
          });
          const body = Buffer.from(await res.arrayBuffer());
          const respHeaders = Object.fromEntries(res.headers.entries());
          delete respHeaders['content-encoding'];
          delete respHeaders['transfer-encoding'];
          respHeaders['access-control-allow-origin'] = '*';
          await route.fulfill({ status: res.status, headers: respHeaders, body });
        } catch {
          await route.abort().catch(() => {});
        }
      };

      await page.route('https://api.spray.land/**', (route) =>
        proxyToLocal(route, 'https://api.spray.land')
      );
      await page.route('https://graffiland-api.maxinfeld-artshow.workers.dev/**', (route) =>
        proxyToLocal(route, 'https://graffiland-api.maxinfeld-artshow.workers.dev')
      );
      await page.route(
        /^https?:\/\/(?!127\.0\.0\.1|localhost|api\.spray\.land|graffiland-api\.)/,
        (route) => route.abort()
      );

      await page.addInitScript(() => {
        window.localStorage.setItem('graffiland_first_visit_welcome_seen_v1', '1');
        window.localStorage.setItem('graffiland_studio_tutorial_v1', '1');
        window.localStorage.setItem('graffiland_direct_link_intro_seen_v1', '1');
      });

      await page.goto(`${baseUrl}/?parcel=${encodeURIComponent(parcelId)}`, {
        waitUntil: 'domcontentloaded'
      });
      await page.waitForSelector('[data-testid="mobile-iso-3d-map"]', { timeout: 20000 });
      await page.waitForSelector('[data-testid="plot-selector-scroll-wrap"]', { timeout: 15000 });
      await page
        .locator('.launch-splash-overlay, [data-testid="launch-splash"]')
        .first()
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => {});
      await page.waitForTimeout(450);
      return { context, page, pageErrors };
    }

    test('1) 1-model Land ("Waffles") auto-frames model to fill viewport on first open without stepper clutter', async () => {
      const { context, page, pageErrors } = await openParcelPage(singleParcelId, {
        viewport: { width: 390, height: 844 },
        mobile: true
      });
      try {
        // Wait for showcase model-fill zoom to settle
        await page.waitForFunction(
          () => {
            const el = document.querySelector('[data-testid="mobile-iso-3d-map"]');
            return el && el.getAttribute('data-fitted-to-models') === 'true';
          },
          { timeout: 12000 }
        );

        const state = await page.evaluate(() => {
          const mapEl = document.querySelector('[data-testid="mobile-iso-3d-map"]');
          const scrollWrap = document.querySelector('[data-testid="plot-selector-scroll-wrap"]');
          const artLabels = Array.from(document.querySelectorAll('[data-testid="plot-artwork-label"]'));
          return {
            fittedToModels: mapEl?.getAttribute('data-fitted-to-models'),
            liveZoom: Number(mapEl?.getAttribute('data-live-zoom') || 0),
            decluttered: mapEl?.getAttribute('data-decluttered-labels'),
            manyObjects: scrollWrap?.getAttribute('data-many-objects'),
            hasStepper: Boolean(document.querySelector('[data-testid="plot-object-stepper"]')),
            labelCount: artLabels.length,
            firstLabelSculptureId: artLabels[0]?.getAttribute('data-sculpture-id') || '',
            docOverflow: document.documentElement.scrollWidth - window.innerWidth
          };
        });

        assert.equal(state.fittedToModels, 'true', '1-model land must auto-frame tightly to the model');
        assert.ok(
          state.liveZoom >= 21.0,
          `Expected zoomed-in viewport-filling model view (>= 21.0), got z${state.liveZoom}`
        );
        assert.equal(state.decluttered, 'false');
        assert.equal(state.manyObjects, 'false');
        assert.equal(state.hasStepper, false, '1-model land must not show crowded stepper');
        assert.equal(state.labelCount, 1);
        assert.equal(state.firstLabelSculptureId, singleSculptureId);
        assert.ok(state.docOverflow <= 2, `Unexpected horizontal overflow: ${state.docOverflow}px`);
        assert.deepEqual(pageErrors, []);
      } finally {
        await context.close();
      }
    });

    test('2) 5-model Land declutters floating labels, renders dual-side fade gradients, scrolls bar smoothly to selected model, and cycles with ‹ / › stepper', async () => {
      const { context, page, pageErrors } = await openParcelPage(crowdedParcelId, {
        viewport: { width: 390, height: 844 },
        mobile: true
      });
      try {
        await page.waitForSelector('[data-testid="plot-object-stepper"]', { timeout: 10000 });

        // Initial state: decluttered (0 floating labels), stepper shows "– / 5", bar overflows right
        const initial = await page.evaluate(() => {
          const mapEl = document.querySelector('[data-testid="mobile-iso-3d-map"]');
          const scrollWrap = document.querySelector('[data-testid="plot-selector-scroll-wrap"]');
          const tablist = scrollWrap?.querySelector('[role="tablist"]');
          const counter = document.querySelector('[data-testid="plot-object-counter"]');
          const tabs = document.querySelectorAll('[data-testid="plot-tab-artwork"]');
          const labels = document.querySelectorAll('[data-testid="plot-artwork-label"]');
          return {
            decluttered: mapEl?.getAttribute('data-decluttered-labels'),
            manyObjects: scrollWrap?.getAttribute('data-many-objects'),
            canScrollRight: scrollWrap?.getAttribute('data-can-scroll-right'),
            overflowPx: tablist ? tablist.scrollWidth - tablist.clientWidth : 0,
            counterText: (counter?.textContent || '').trim(),
            tabCount: tabs.length,
            labelCount: labels.length,
            docOverflow: document.documentElement.scrollWidth - window.innerWidth
          };
        });

        assert.equal(initial.decluttered, 'true');
        assert.equal(initial.manyObjects, 'true');
        assert.equal(initial.tabCount, 5);
        assert.equal(initial.labelCount, 0, 'Must suppress cluttered floating labels when >3 models exist');
        assert.equal(initial.counterText, '– / 5');
        assert.ok(initial.overflowPx > 40, `Expected horizontally scrollable bottom bar, got overflow=${initial.overflowPx}px`);
        assert.equal(initial.canScrollRight, 'true');
        assert.ok(initial.docOverflow <= 2, `Mobile 390px bar must not cause page overflow: ${initial.docOverflow}px`);

        // Click › (Next) -> selects Model #1 ("1 / 5"), shows ONLY Model #1's floating label
        await page.click('[data-testid="plot-object-next-btn"]');
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="plot-object-counter"]')?.textContent || '').trim() === '1 / 5',
          { timeout: 6000 }
        );
        const afterStep1 = await page.evaluate(() => {
          const mapEl = document.querySelector('[data-testid="mobile-iso-3d-map"]');
          const labels = Array.from(document.querySelectorAll('[data-testid="plot-artwork-label"]'));
          return {
            focusedId: mapEl?.getAttribute('data-focused-sculpture-id') || '',
            focusTick: Number(mapEl?.getAttribute('data-focus-sculpture-tick') || 0),
            labelCount: labels.length,
            labelSculptureId: labels[0]?.getAttribute('data-sculpture-id') || ''
          };
        });
        assert.ok(afterStep1.focusedId);
        assert.ok(afterStep1.focusTick >= 1);
        assert.equal(afterStep1.labelCount, 1);
        assert.equal(afterStep1.labelSculptureId, afterStep1.focusedId);

        // Step forward 3 more times to Model #4 ("4 / 5") -> verifies bar auto-scrolls & BOTH edge fade gradients light up!
        for (let step = 2; step <= 4; step += 1) {
          await page.click('[data-testid="plot-object-next-btn"]');
          await page.waitForFunction(
            (expected) =>
              (document.querySelector('[data-testid="plot-object-counter"]')?.textContent || '').trim() === expected,
            `${step} / 5`,
            { timeout: 6000 }
          );
        }

        // Wait for smooth scroll animation to settle
        await page.waitForFunction(
          () => {
            const tablist = document.querySelector('[data-testid="plot-selector-scroll-wrap"] [role="tablist"]');
            return tablist && tablist.scrollLeft > 10;
          },
          { timeout: 6000 }
        );
        await page.waitForTimeout(420);

        const atModel4 = await page.evaluate(() => {
          const mapEl = document.querySelector('[data-testid="mobile-iso-3d-map"]');
          const scrollWrap = document.querySelector('[data-testid="plot-selector-scroll-wrap"]');
          const tablist = scrollWrap?.querySelector('[role="tablist"]');
          const activePill = tablist?.querySelector('[data-testid="plot-tab-artwork"].is-active');
          const tabRect = tablist?.getBoundingClientRect();
          const pillRect = activePill?.getBoundingClientRect();
          const beforeOpacity = scrollWrap ? window.getComputedStyle(scrollWrap, '::before').opacity : '0';
          const afterOpacity = scrollWrap ? window.getComputedStyle(scrollWrap, '::after').opacity : '0';
          const labels = Array.from(document.querySelectorAll('[data-testid="plot-artwork-label"]'));
          return {
            focusedId: mapEl?.getAttribute('data-focused-sculpture-id') || '',
            focusTick: Number(mapEl?.getAttribute('data-focus-sculpture-tick') || 0),
            scrollLeft: tablist?.scrollLeft || 0,
            canScrollLeft: scrollWrap?.getAttribute('data-can-scroll-left'),
            canScrollRight: scrollWrap?.getAttribute('data-can-scroll-right'),
            beforeOpacity,
            afterOpacity,
            pillVisibleInBar: Boolean(
              tabRect &&
                pillRect &&
                pillRect.left >= tabRect.left - 8 &&
                pillRect.right <= tabRect.right + 8
            ),
            labelCount: labels.length,
            labelSculptureId: labels[0]?.getAttribute('data-sculpture-id') || ''
          };
        });

        assert.ok(atModel4.scrollLeft > 10, `Expected object menu to scroll to Model #4, got scrollLeft=${atModel4.scrollLeft}`);
        assert.equal(atModel4.canScrollLeft, 'true', 'Left fade gradient must be active when scrolled to Model #4');
        assert.equal(atModel4.canScrollRight, 'true', 'Right fade gradient must be active when Model #5 sits to the right');
        assert.equal(atModel4.beforeOpacity, '1', 'Left ::before fade gradient opacity must be 1');
        assert.equal(atModel4.afterOpacity, '1', 'Right ::after fade gradient opacity must be 1');
        assert.equal(atModel4.pillVisibleInBar, true, 'Selected Model #4 pill must be scrolled cleanly into view');
        assert.equal(atModel4.labelCount, 1);
        assert.equal(atModel4.labelSculptureId, atModel4.focusedId);

        // Click ‹ (Prev) -> steps cleanly back to Model #3 ("3 / 5") and switches the single floating label
        await page.click('[data-testid="plot-object-prev-btn"]');
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="plot-object-counter"]')?.textContent || '').trim() === '3 / 5',
          { timeout: 6000 }
        );
        const atModel3 = await page.evaluate(() => {
          const mapEl = document.querySelector('[data-testid="mobile-iso-3d-map"]');
          const labels = Array.from(document.querySelectorAll('[data-testid="plot-artwork-label"]'));
          return {
            focusedId: mapEl?.getAttribute('data-focused-sculpture-id') || '',
            labelCount: labels.length,
            labelSculptureId: labels[0]?.getAttribute('data-sculpture-id') || ''
          };
        });
        assert.notEqual(atModel3.focusedId, atModel4.focusedId);
        assert.equal(atModel3.labelCount, 1);
        assert.equal(atModel3.labelSculptureId, atModel3.focusedId);
        assert.deepEqual(pageErrors, []);
      } finally {
        await context.close();
      }
    });

    test('3) Desktop 1280px 5-model Land renders stepper cleanly with zero horizontal overflow', async () => {
      const { context, page, pageErrors } = await openParcelPage(crowdedParcelId, {
        viewport: { width: 1280, height: 800 },
        mobile: false
      });
      try {
        await page.waitForSelector('[data-testid="plot-object-stepper"]', { timeout: 10000 });
        await page.click('[data-testid="plot-object-next-btn"]');
        await page.waitForFunction(
          () => (document.querySelector('[data-testid="plot-object-counter"]')?.textContent || '').trim() === '1 / 5',
          { timeout: 6000 }
        );
        const desktopCheck = await page.evaluate(() => ({
          labelCount: document.querySelectorAll('[data-testid="plot-artwork-label"]').length,
          docOverflow: document.documentElement.scrollWidth - window.innerWidth
        }));
        assert.equal(desktopCheck.labelCount, 1);
        assert.ok(desktopCheck.docOverflow <= 2, `Desktop horizontal overflow: ${desktopCheck.docOverflow}px`);
        assert.deepEqual(pageErrors, []);
      } finally {
        await context.close();
      }
    });
  }
);
