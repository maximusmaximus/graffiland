/* global document, window */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jsQR from 'jsqr';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const hasChrome = fs.existsSync(CHROME_PATH);
const hasDist = fs.existsSync(path.join(ROOT, 'dist', 'index.html'));
const SCREENSHOT_DIR = process.env.DESKTOP_CAMERA_SHOT_DIR || '';

const MOBILE_UA_FOR_PUBLISH =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function makeGradientPngDataUrl(width, height, [r1, g1, b1], [r2, g2, b2]) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * (width * 3 + 1);
    raw[rowOff] = 0;
    const ty = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const tx = x / Math.max(1, width - 1);
      const t = Math.max(0, Math.min(1, ty * 0.7 + tx * 0.3));
      const off = rowOff + 1 + x * 3;
      raw[off] = Math.round(r1 + (r2 - r1) * t);
      raw[off + 1] = Math.round(g1 + (g2 - g1) * t);
      raw[off + 2] = Math.round(b1 + (b2 - b1) * t);
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

async function maybeShot(page, name) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}.png`), fullPage: false });
}

describe(
  'Desktop Bottom-Left Camera Snapshot Shortcut Icon & Hub E2E (Headless Chrome)',
  { skip: !hasChrome || !hasDist },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-desktop-cam-e2e-'));
    let srv;
    let baseUrl;
    let browser;
    let newbieToken = '';
    let eligibleToken = '';
    let seededParcelId = '';

    const samplePng = makeGradientPngDataUrl(160, 220, [14, 24, 58], [0, 245, 212]);

    async function openDesktopPage(viewport, token) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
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
      await page.addInitScript(
        ({ jwt }) => {
          window.localStorage.setItem('graffiland_first_visit_welcome_seen_v1', '1');
          window.localStorage.setItem('graffiland_studio_tutorial_v1', '1');
          window.localStorage.setItem('graffiland_direct_link_intro_seen_v1', '1');
          if (jwt) window.localStorage.setItem('graffiland_jwt', jwt);
          else window.localStorage.removeItem('graffiland_jwt');
        },
        { jwt: token }
      );
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-testid="map3d-legend"]', { timeout: 15000 });
      await page
        .locator('.launch-splash-overlay, [data-testid="launch-splash"]')
        .first()
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => {});
      await page.waitForTimeout(350);
      return { context, page };
    }

    before(async () => {
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'desktop-cam.sqlite');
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

      // 1. Ineligible user (0 visits, 0 art)
      const newbieLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'desk_newbie@spray.test', name: 'Desk Newbie' } })
      }).then((r) => r.json());
      newbieToken = newbieLogin.token;
      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${newbieToken}` },
        body: JSON.stringify({ username: 'desk_newbie' })
      });

      // 2. Eligible user (visited a Land + made art on Land + opted in + 1 snapshot)
      const eligibleLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'desk_artist@spray.test', name: 'Desk Artist' } })
      }).then((r) => r.json());
      eligibleToken = eligibleLogin.token;
      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({ username: 'desk_artist' })
      });

      const pubRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${eligibleToken}`,
          'User-Agent': MOBILE_UA_FOR_PUBLISH
        },
        body: JSON.stringify({
          title: 'Neon Spire',
          description: 'Art on land to qualify for Camera Snapshot Mode.',
          termsAccepted: true,
          location: { lat: 37.7749, lng: -122.4194, altitude: 18, accuracy: 5 },
          proofOfLocation: {
            cameraFrames: 6,
            gpsSamples: [
              { lat: 37.7749, lng: -122.4194, t: Date.now() - 3000 },
              { lat: 37.77491, lng: -122.41941, t: Date.now() - 500 }
            ],
            frameHashes: ['f1', 'f2', 'f3', 'f4'],
            gyroSamples: [
              { alpha: 1, beta: 2, gamma: 3 },
              { alpha: 11, beta: 5, gamma: 2 }
            ],
            flowCorrelation: 0.85,
            skyPalette: ['#00f5d4'],
            visualDHash: '1010101010101010',
            frameCount: 6,
            flowScore: 0.85
          },
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0, y: 0.05, z: 0, color: '#ffd166', material: 'matte' }
          ]
        })
      }).then((r) => r.json());
      seededParcelId = pubRes?.sculpture?.parcelId || '';
      assert.ok(seededParcelId);

      await fetch(`${baseUrl}/api/snapshots/visit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({ parcelId: seededParcelId })
      });
      await fetch(`${baseUrl}/api/snapshots/opt-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({})
      });
      const snapRes = await fetch(`${baseUrl}/api/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({
          imageDataUrl: samplePng,
          thumbDataUrl: samplePng,
          parcelId: seededParcelId,
          landName: 'Neon Spire Land',
          sculptureId: pubRes?.sculpture?.id || '',
          modelName: 'Neon Spire',
          targetType: 'model'
        })
      }).then((r) => r.json());
      assert.equal(snapRes.status, 'ready');

      browser = await chromium.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-gpu']
      });
    });

    after(async () => {
      try {
        await browser?.close();
      } catch {
        // ignore
      }
      try {
        await new Promise((resolve) => srv?.close(resolve));
      } catch {
        // ignore
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    });

    test('1. Bottom-left desktop camera icon is strictly HIDDEN when signed out or ineligible', async () => {
      // Signed out
      const anon = await openDesktopPage({ width: 1280, height: 800 }, '');
      try {
        assert.equal(
          await anon.page.locator('[data-testid="desktop-camera-snapshot-btn"]').count(),
          0,
          'Signed-out visitors must NOT see the bottom-left camera icon'
        );
      } finally {
        await anon.context.close();
      }

      // Signed in but ineligible (no land visit + no art on land)
      const ineligible = await openDesktopPage({ width: 1280, height: 800 }, newbieToken);
      try {
        assert.equal(
          await ineligible.page.locator('[data-testid="desktop-camera-snapshot-btn"]').count(),
          0,
          'Ineligible accounts must NOT see the bottom-left camera icon'
        );
      } finally {
        await ineligible.context.close();
      }
      // Signed in, eligible, but only 1 snapshot saved -> STILL hidden (requires > 1 snapshot)
      const singleSnap = await openDesktopPage({ width: 1280, height: 800 }, eligibleToken);
      try {
        assert.equal(
          await singleSnap.page.locator('[data-testid="desktop-camera-snapshot-btn"]').count(),
          0,
          'Main screen camera icon must remain hidden when only 1 snapshot exists'
        );
      } finally {
        await singleSnap.context.close();
      }
    });

    test('2. Eligible user with > 1 snapshot sees bottom-left camera icon clear of legend on 1280x800 & 640x820 and can open Snapshot Hub -> Lightbox', async () => {
      // Seed a 2nd snapshot so user has > 1 snapshot on file
      const secondSnapRes = await fetch(`${baseUrl}/api/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({
          imageDataUrl: samplePng,
          thumbDataUrl: samplePng,
          parcelId: seededParcelId,
          landName: 'Neon Spire Land',
          modelName: 'Neon Spire Angle 2',
          targetType: 'model'
        })
      }).then((r) => r.json());
      assert.equal(secondSnapRes.status, 'ready');

      for (const vp of [
        { name: 'Desktop-1280', width: 1280, height: 800 },
        { name: 'Compact-640', width: 640, height: 820 }
      ]) {
        const { context, page } = await openDesktopPage(vp, eligibleToken);
        try {
          const camBtn = page.locator('[data-testid="desktop-camera-snapshot-btn"]');
          await camBtn.waitFor({ state: 'visible', timeout: 10000 });

          // Verify bottom-left placement with ZERO overlap against the map legend
          const rects = await page.evaluate(() => {
            const btn = document.querySelector('[data-testid="desktop-camera-snapshot-btn"]');
            const legend = document.querySelector('[data-testid="map3d-legend"]');
            const stage = document.querySelector('.map3d-stage');
            const r = (el) => {
              const b = el.getBoundingClientRect();
              return { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height };
            };
            return {
              vw: window.innerWidth,
              vh: window.innerHeight,
              btn: r(btn),
              legend: r(legend),
              stage: r(stage)
            };
          });

          assert.ok(
            rects.btn.left - rects.stage.left <= 24,
            `${vp.name}: Camera icon should sit on the bottom-left edge of the map stage (${JSON.stringify(rects.btn)})`
          );
          assert.ok(
            rects.btn.bottom <= rects.legend.top - 4,
            `${vp.name}: Camera icon must sit cleanly above the legend with zero overlap`
          );
          assert.equal(
            (await page.locator('[data-testid="desktop-camera-snapshot-badge"]').textContent()).trim(),
            '2'
          );

          if (vp.width === 1280) {
            await maybeShot(page, '01_desktop_1280_bottom_left_camera_icon');
          } else if (vp.width === 640) {
            await maybeShot(page, '03_desktop_640_bottom_left_camera_icon');
          }

          // Click bottom-left camera icon -> opens Camera Snapshot Mode Hub!
          await camBtn.click();
          await page.waitForSelector('[data-testid="desktop-camera-snapshot-modal"]', { timeout: 8000 });
          await page.waitForSelector('[data-testid="snapshot-scrub-item"]', { timeout: 8000 });
          await page.waitForSelector('[data-testid="desktop-snapshot-mobile-qr"]', { timeout: 8000 });
          await page.waitForTimeout(160);

          // Confirm zero horizontal overflow on modal
          const overflow = await page.evaluate(() => {
            const card = document.querySelector('[data-testid="desktop-camera-snapshot-modal"]');
            const r = card.getBoundingClientRect();
            return {
              docOverflow: document.documentElement.scrollWidth - window.innerWidth,
              cardOverflow: card.scrollWidth - card.clientWidth,
              cardRight: r.right,
              vw: window.innerWidth
            };
          });
          assert.ok(overflow.docOverflow <= 2, `${vp.name}: page horizontal overflow ${overflow.docOverflow}`);
          assert.ok(overflow.cardOverflow <= 2, `${vp.name}: modal horizontal overflow ${overflow.cardOverflow}`);
          assert.ok(overflow.cardRight <= overflow.vw + 2, `${vp.name}: modal extends outside viewport`);

          // Decode the Mobile Snapshot QR code inside the modal and confirm it links to ?mode=snapshot
          const qrPixels = await page.evaluate(() => {
            const img = document.querySelector('[data-testid="desktop-snapshot-mobile-qr"]');
            const size = 220;
            const c = document.createElement('canvas');
            c.width = size;
            c.height = size;
            const ctx = c.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, size, size);
            ctx.drawImage(img, 0, 0, size, size);
            const data = ctx.getImageData(0, 0, size, size);
            return { width: data.width, height: data.height, pixels: Array.from(data.data) };
          });
          const decodedMobileQr = jsQR(
            new Uint8ClampedArray(qrPixels.pixels),
            qrPixels.width,
            qrPixels.height
          );
          assert.ok(decodedMobileQr?.data, `${vp.name}: mobile handoff QR must be scannable`);
          assert.equal(new URL(decodedMobileQr.data).searchParams.get('mode'), 'snapshot');

          if (vp.width === 1280) {
            await maybeShot(page, '02_desktop_1280_camera_snapshot_modal');
          }

          // Clicking the saved snapshot icon opens full-bleed SnapshotLightboxModal pointing QR to that Land
          await page.locator('[data-testid="snapshot-scrub-thumb-btn"]').first().click();
          await page.waitForSelector('[data-testid="snapshot-lightbox-modal"]', { timeout: 8000 });
          const landQrUrl = await page
            .locator('[data-testid="snapshot-lightbox-brand-qr"]')
            .getAttribute('data-qr-url');
          assert.equal(new URL(landQrUrl).searchParams.get('parcel'), seededParcelId);

          await page.locator('[data-testid="snapshot-lightbox-close-btn"]').click();
          await page.locator('[data-testid="desktop-camera-snapshot-close-btn"]').click();
        } finally {
          await context.close();
        }
      }
    });
  }
);
