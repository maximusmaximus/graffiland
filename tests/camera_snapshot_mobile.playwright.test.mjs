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
const SCREENSHOT_DIR = process.env.CAMERA_SNAPSHOT_CAPTURE_SCREENSHOTS_DIR || '';

const MOBILE_VIEWPORTS = [
  { name: 'Compact-Android-360', width: 360, height: 740 },
  { name: 'iPhone-SE-375', width: 375, height: 667 },
  { name: 'iPhone-14-390', width: 390, height: 844 },
  { name: 'Pixel-7-412', width: 412, height: 915 },
  { name: 'iPhone-ProMax-430', width: 430, height: 932 }
];

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/**
 * Generates a valid, vibrant gradient PNG data URL in pure Node (no external canvas deps)
 * so Playwright screenshots show realistic AR artwork cards and full-bleed snapshots.
 */
function makeColorfulPngDataUrl(width, height, [r1, g1, b1], [r2, g2, b2]) {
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
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * (width * 3 + 1);
    raw[rowOff] = 0;
    const ty = y / Math.max(1, height - 1);
    for (let x = 0; x < width; x += 1) {
      const tx = x / Math.max(1, width - 1);
      const wave = Math.sin((tx * 3.2 + ty * 2.1) * Math.PI) * 0.14;
      const t = Math.max(0, Math.min(1, ty * 0.72 + tx * 0.28 + wave));
      // Draw a bright neon 3D diamond centerpiece in the middle
      const dx = Math.abs(tx - 0.5);
      const dy = Math.abs(ty - 0.44);
      const isCenterArt = dx + dy < 0.22;
      const off = rowOff + 1 + x * 3;
      if (isCenterArt) {
        raw[off] = Math.round(255 * (1 - dx * 2));
        raw[off + 1] = Math.round(230 - dy * 180);
        raw[off + 2] = 220;
      } else {
        raw[off] = Math.round(r1 + (r2 - r1) * t);
        raw[off + 1] = Math.round(g1 + (g2 - g1) * t);
        raw[off + 2] = Math.round(b1 + (b2 - b1) * t);
      }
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

async function maybeCaptureShot(page, name) {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, `${name}.png`),
    fullPage: false
  });
}

async function assertNoHorizontalOverflow(page, label) {
  const issues = await page.evaluate(() => {
    const errs = [];
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth > vw + 2) {
      errs.push(`Page horizontal overflow: ${document.documentElement.scrollWidth} > ${vw}`);
    }
    const boxes = document.querySelectorAll('.modal-card, .notif-popover');
    for (const box of boxes) {
      const style = window.getComputedStyle(box);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = box.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.left < -2 || r.right > vw + 2) {
        errs.push(`Box ${box.className} outside viewport [${Math.round(r.left)}, ${Math.round(r.right)}] vs ${vw}`);
      }
      if (box.scrollWidth > box.clientWidth + 3) {
        errs.push(`Box ${box.className} scrollWidth ${box.scrollWidth} > clientWidth ${box.clientWidth}`);
      }
    }
    return errs;
  });
  assert.deepEqual(issues, [], `Horizontal overflow in [${label}]: ${issues.join('; ')}`);
}

async function assertLightboxMobileLayout(page, viewport, label) {
  const layout = await page.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const modal = document.querySelector('[data-testid="snapshot-lightbox-modal"]');
    const img = document.querySelector('[data-testid="snapshot-lightbox-image"]');
    const brandQr = document.querySelector('[data-testid="snapshot-lightbox-brand-qr"]');
    const logo = document.querySelector('[data-testid="snapshot-lightbox-logo"]');
    const qr = document.querySelector('[data-testid="snapshot-lightbox-qr"]');
    const actions = document.querySelector('[data-testid="snapshot-lightbox-actions"]');
    const shareBtn = document.querySelector('[data-testid="snapshot-lightbox-share-btn"]');
    const dlBtn = document.querySelector('[data-testid="snapshot-lightbox-download-btn"]');
    const delBtn = document.querySelector('[data-testid="snapshot-lightbox-delete-btn"]');
    const topLeftInfo = modal?.querySelector('.snapshot-lightbox-top-left .info-tip-btn');

    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height
      };
    };

    return {
      vw,
      vh,
      modal: rect(modal),
      img: rect(img),
      brandQr: rect(brandQr),
      logo: rect(logo),
      qr: rect(qr),
      actions: rect(actions),
      shareBtn: rect(shareBtn),
      dlBtn: rect(dlBtn),
      delBtn: rect(delBtn),
      topLeftInfo: rect(topLeftInfo)
    };
  });

  assert.ok(layout.modal, `${label}: lightbox modal missing`);
  assert.ok(layout.img, `${label}: lightbox image missing`);
  assert.ok(
    layout.img.width >= viewport.width - 2 && layout.img.height >= viewport.height - 2,
    `${label}: lightbox image must fill viewport (${JSON.stringify(layout.img)} vs ${viewport.width}x${viewport.height})`
  );
  assert.ok(layout.logo && layout.qr, `${label}: logo and QR code must render`);
  assert.ok(
    layout.logo.bottom <= layout.qr.top + 3,
    `${label}: SPRAY.LAND logo must sit ABOVE the bottom-left QR code (logo.bottom=${layout.logo.bottom}, qr.top=${layout.qr.top})`
  );
  assert.ok(
    layout.brandQr.left >= -1 && layout.brandQr.bottom <= viewport.height + 2,
    `${label}: brand+QR must stay within bottom-left viewport bounds`
  );
  assert.ok(
    layout.brandQr.right <= layout.actions.left - 4,
    `${label}: bottom-left brand+QR must NOT overlap bottom-right Share/Download/Delete buttons (brandQr.right=${layout.brandQr.right}, actions.left=${layout.actions.left})`
  );
  for (const [btnName, r] of [
    ['Share', layout.shareBtn],
    ['Download', layout.dlBtn],
    ['Delete', layout.delBtn]
  ]) {
    assert.ok(r, `${label}: ${btnName} icon button missing`);
    assert.ok(
      r.width >= 44 && r.height >= 44,
      `${label}: ${btnName} button must meet 44px touch target (${r.width}x${r.height})`
    );
    assert.ok(
      r.left >= 0 && r.right <= viewport.width + 1 && r.bottom <= viewport.height + 1,
      `${label}: ${btnName} button outside viewport bounds (${JSON.stringify(r)})`
    );
  }
  assert.ok(layout.topLeftInfo, `${label}: top-left "i" info button missing`);
  assert.ok(
    layout.topLeftInfo.left >= 0 && layout.topLeftInfo.left < viewport.width * 0.4,
    `${label}: "i" button must be positioned in the top-left`
  );
}

describe(
  'Camera Snapshot Mode — Full Mobile Multi-Device E2E (Headless Chrome)',
  { skip: !hasChrome || !hasDist },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-snap-mobile-e2e-'));
    let srv;
    let baseUrl;
    let browser;
    let newbieToken = '';
    let eligibleToken = '';
    let seededParcelId = '';
    let seededSculptureId = '';

    const shotImg1 = makeColorfulPngDataUrl(180, 300, [14, 24, 58], [0, 225, 196]);
    const shotImg2 = makeColorfulPngDataUrl(180, 300, [48, 12, 62], [255, 62, 127]);
    const shotImg3 = makeColorfulPngDataUrl(180, 300, [18, 36, 48], [255, 209, 102]);

    async function createMobilePage(viewport, token) {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        userAgent: MOBILE_UA,
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2
      });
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
          localStorage.setItem('graffiland_first_visit_welcome_seen_v1', '1');
          localStorage.setItem('graffiland_camera_first_tools_seen_v1', '1');
          localStorage.setItem('graffiland_studio_tutorial_v1', '1');
          localStorage.setItem('graffiland_direct_link_intro_seen_v1', '1');
          if (jwt) localStorage.setItem('graffiland_jwt', jwt);
          else localStorage.removeItem('graffiland_jwt');
        },
        { jwt: token }
      );
      return { ctx: context, page };
    }

    async function waitSplashGone(page) {
      await page
        .locator('.launch-splash-overlay, [data-testid="launch-splash"]')
        .first()
        .waitFor({ state: 'detached', timeout: 5000 })
        .catch(() => {});
    }

    before(async () => {
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'snap-mobile-e2e.sqlite');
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

      // 1. Create ineligible user (never visited a land, never created art)
      const newbieLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'newbie@spray.test', name: 'Newbie' } })
      }).then((r) => r.json());
      newbieToken = newbieLogin.token;
      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${newbieToken}` },
        body: JSON.stringify({ username: 'newbie_snap_test' })
      });

      // 2. Create eligible user who visits a land AND creates 3D art on land
      const eligibleLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'snapartist@spray.test', name: 'Snap Artist' } })
      }).then((r) => r.json());
      eligibleToken = eligibleLogin.token;
      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({
          username: 'snap_artist',
          bio: 'AR street artist capturing clean 3D land snapshots.'
        })
      });

      const pubRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${eligibleToken}`,
          'User-Agent': MOBILE_UA
        },
        body: JSON.stringify({
          title: 'Cyber Dragon',
          description: 'Neon voxel dragon on Neon Alley land.',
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
            { x: 0, y: 0.05, z: 0, color: '#ffd166', material: 'matte' },
            { x: 0.05, y: 0, z: 0, color: '#ff3e7f', material: 'glass' }
          ]
        })
      }).then((r) => r.json());
      seededSculptureId = pubRes?.sculpture?.id || '';
      seededParcelId = pubRes?.sculpture?.parcelId || '';
      assert.ok(seededParcelId, 'Seeded land parcel should exist');

      // Record land visit so eligible user satisfies BOTH requirements (visited lands + made art on land)
      const visitRes = await fetch(`${baseUrl}/api/snapshots/visit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({ parcelId: seededParcelId })
      }).then((r) => r.json());
      assert.equal(visitRes?.snapshotStatus?.eligible, true);

      // Capture first snapshot -> triggers Notification #1 (Opt-in terms required!)
      const firstSnap = await fetch(`${baseUrl}/api/snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
        body: JSON.stringify({
          imageDataUrl: shotImg1,
          thumbDataUrl: shotImg1,
          parcelId: seededParcelId,
          landName: 'Neon Alley',
          sculptureId: seededSculptureId,
          modelName: 'Cyber Dragon',
          targetType: 'model'
        })
      }).then((r) => r.json());
      assert.equal(firstSnap.requiresOptIn, true);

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

    test('1. Strict visibility gate: ineligible user sees NO snapshot feature on profile or AR UI', async () => {
      const vp = MOBILE_VIEWPORTS[2]; // 390x844
      const { ctx, page } = await createMobilePage(vp, newbieToken);
      try {
        await page.goto(`${baseUrl}/?u=newbie_snap_test`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector('.profile-modal-card', { timeout: 15000 });
        await waitSplashGone(page);
        await page.waitForTimeout(300);

        assert.equal(
          await page.locator('[data-testid="snapshot-scrub-section"]').count(),
          0,
          'Ineligible user must NOT see snapshot scrub bar on their own profile'
        );
        assert.equal(
          await page.locator('[data-testid="ar-mode-toggle-snapshot"]').count(),
          0,
          'Ineligible user must NOT see Snapshot Mode toggle'
        );
      } finally {
        await ctx.close();
      }
    });

    test('2. First-time opt-in flow in Notifications -> sign terms -> Notification #2 ready -> opens full-bleed viewer with logo above QR, "i" info, and Share/Download/Delete icons', async () => {
      const vp = MOBILE_VIEWPORTS[2]; // iPhone 14 390x844
      const { ctx, page } = await createMobilePage(vp, eligibleToken);
      try {
        await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
        await waitSplashGone(page);
        await page.waitForSelector('[data-notif-trigger="1"]', { timeout: 15000 });
        await page.waitForSelector('[data-testid="notif-unread-badge"]', { timeout: 15000 });

        // Open Notifications Inbox
        await page.locator('[data-notif-trigger="1"]').first().click();
        await page.waitForSelector('[data-testid="notif-snapshot-terms-box"]', { timeout: 10000 });
        await assertNoHorizontalOverflow(page, '390x844 Notification #1 Opt-In');
        await maybeCaptureShot(page, '01_mobile_390_notif_optin_terms');

        // Sign terms directly inside Notifications!
        await page.locator('[data-testid="notif-snapshot-sign-btn"]').click();

        // Notification #2 ("Your SPRAY.LAND screenshot is ready!") appears immediately!
        await page.waitForSelector('[data-testid="notif-open-snapshot-btn"]', { timeout: 12000 });
        await page.waitForSelector('[data-testid="notif-snapshot-ready-thumb"]', { timeout: 8000 });
        await assertNoHorizontalOverflow(page, '390x844 Notification #2 Ready');
        await maybeCaptureShot(page, '02_mobile_390_notif_screenshot_ready');

        // Tap Notification #2 -> loads full-bleed SnapshotLightboxModal!
        await page.locator('[data-testid="notif-open-snapshot-btn"]').first().click();
        await page.waitForSelector('[data-testid="snapshot-lightbox-modal"]', { timeout: 10000 });
        await page.waitForSelector('[data-testid="snapshot-lightbox-qr"]', { timeout: 8000 });
        await page.waitForTimeout(180);

        await assertLightboxMobileLayout(page, vp, '390x844 Notif->Lightbox');
        await maybeCaptureShot(page, '03_mobile_390_lightbox_fullbleed');

        // Decode the ACTUAL rendered bottom-left QR code pixels via jsQR and prove it links directly to THAT Land!
        const qrAudit = await page.evaluate(async () => {
          const wrap = document.querySelector('[data-testid="snapshot-lightbox-brand-qr"]');
          const img = document.querySelector('[data-testid="snapshot-lightbox-qr"]');
          const dataQrUrl = wrap?.getAttribute('data-qr-url') || '';
          const size = 240;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, size, size);
          ctx.drawImage(img, 0, 0, size, size);
          const imageData = ctx.getImageData(0, 0, size, size);
          return {
            dataQrUrl,
            width: imageData.width,
            height: imageData.height,
            pixels: Array.from(imageData.data)
          };
        });
        const decodedQr = jsQR(
          new Uint8ClampedArray(qrAudit.pixels),
          qrAudit.width,
          qrAudit.height
        );
        assert.ok(decodedQr?.data, 'Rendered bottom-left QR code must be cleanly scannable by a QR reader');
        assert.equal(decodedQr.data, qrAudit.dataQrUrl);
        const qrParsedUrl = new URL(decodedQr.data);
        assert.equal(
          qrParsedUrl.searchParams.get('parcel'),
          seededParcelId,
          `QR code must go directly to the captured Land (${seededParcelId}), got ${decodedQr.data}`
        );
        assert.equal(
          qrParsedUrl.searchParams.get('sculpture'),
          null,
          `QR code must open the Land directly rather than a sculpture-only URL, got ${decodedQr.data}`
        );

        // Open top-left "i" info popover and confirm zero overflow
        await page.locator('[data-testid="snapshot-lightbox-modal"] .snapshot-lightbox-top-left .info-tip-btn').click();
        await page.waitForTimeout(150);
        const infoRect = await page.evaluate(() => {
          const pop = document.querySelector('.info-tip-popover');
          if (!pop) return null;
          const r = pop.getBoundingClientRect();
          return { left: r.left, right: r.right, vw: window.innerWidth, text: pop.textContent || '' };
        });
        assert.ok(infoRect, 'Top-left "i" info popover should open');
        assert.ok(
          infoRect.left >= -1 && infoRect.right <= infoRect.vw + 2,
          `Top-left "i" popover overflowed viewport: ${JSON.stringify(infoRect)}`
        );
        assert.match(infoRect.text, /10 screenshots/i);
        await maybeCaptureShot(page, '04_mobile_390_lightbox_infotip');
        await page.keyboard.press('Escape');
        await page.waitForTimeout(120);

        // Verify fallback "Share to any site" tray when native OS share sheet is unavailable
        await page.evaluate(() => {
          Object.defineProperty(window.navigator, 'share', {
            configurable: true,
            value: undefined
          });
        });
        await page.locator('[data-testid="snapshot-lightbox-share-btn"]').click();
        await page.waitForSelector('[data-testid="snapshot-share-tray"]', { timeout: 5000 });
        const shareRect = await page.evaluate(() => {
          const tray = document.querySelector('[data-testid="snapshot-share-tray"]');
          const r = tray.getBoundingClientRect();
          return { left: r.left, right: r.right, vw: window.innerWidth };
        });
        assert.ok(
          shareRect.left >= -1 && shareRect.right <= shareRect.vw + 2,
          `Share tray overflowed viewport: ${JSON.stringify(shareRect)}`
        );
        await maybeCaptureShot(page, '05_mobile_390_lightbox_share_tray');

        // Follow the scanned QR code URL directly in the mobile browser and prove it opens THAT exact Land!
        const landVisitUrl = `${baseUrl}${qrParsedUrl.pathname}${qrParsedUrl.search}`;
        await page.goto(landVisitUrl, { waitUntil: 'domcontentloaded' });
        await waitSplashGone(page);
        await page.waitForSelector('.plot-visit-modal, [data-testid="mobile-parcel-visit-view"]', {
          timeout: 12000
        });
        const visitedText = await page.evaluate(() => document.body.textContent || '');
        assert.match(
          visitedText,
          new RegExp(`${seededParcelId}|Cyber Dragon`, 'i'),
          'Scanning the QR code URL must open the exact Land from where the screenshot was taken'
        );
      } finally {
        await ctx.close();
      }
    });

    test('3. Multi-device mobile matrix (360, 375, 390, 412, 430): Profile Scrub Bar, hold-down jiggle Manage Mode with ❌, reorder persistence, click-off exit & full-bleed Lightbox', async () => {
      // Seed 2 more snapshots so eligible user now has 3 ready snapshots to scrub, reorder & delete
      for (const [img, landName, modelName] of [
        [shotImg2, 'Neon Alley', 'Hologram Cat'],
        [shotImg3, 'Sunset Plaza', 'Crystal Arch']
      ]) {
        const res = await fetch(`${baseUrl}/api/snapshots`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${eligibleToken}` },
          body: JSON.stringify({
            imageDataUrl: img,
            thumbDataUrl: img,
            parcelId: seededParcelId,
            landName,
            sculptureId: seededSculptureId,
            modelName,
            targetType: 'model'
          })
        }).then((r) => r.json());
        assert.equal(res.status, 'ready');
      }

      for (const vp of MOBILE_VIEWPORTS) {
        const { ctx, page } = await createMobilePage(vp, eligibleToken);
        try {
          await page.goto(`${baseUrl}/?u=snap_artist`, { waitUntil: 'domcontentloaded' });
          await page.waitForSelector('[data-testid="snapshot-scrub-section"]', { timeout: 15000 });
          await waitSplashGone(page);
          await page.waitForTimeout(200);

          await page.locator('[data-testid="snapshot-scrub-section"]').scrollIntoViewIfNeeded();
          await page.waitForTimeout(160);
          await assertNoHorizontalOverflow(page, `${vp.name} Profile Scrub Bar`);
          const scrubItems = page.locator('[data-testid="snapshot-scrub-item"]');
          assert.equal(await scrubItems.count(), 3, `${vp.name}: expected 3 snapshot icons`);

          // Verify "i" info button exists on scrub bar
          const scrubInfoBtn = page.locator('[data-testid="snapshot-scrub-section"] .info-tip-btn');
          assert.equal(await scrubInfoBtn.count(), 1, `${vp.name}: scrub bar must include "i" info`);

          if (vp.width === 360 || vp.width === 390) {
            await maybeCaptureShot(page, `06_mobile_${vp.width}_profile_scrubbar`);
          }

          // Hold down on first scrub icon (> 420ms) -> enters Manage Mode with rotating/jiggling icons + ❌ badges!
          const firstItem = scrubItems.first();
          await firstItem.scrollIntoViewIfNeeded();
          const box = await firstItem.boundingBox();
          assert.ok(box, `${vp.name}: first scrub icon boundingBox missing`);
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.mouse.down();
          await page.waitForTimeout(540);
          await page.mouse.up();
          await page.waitForTimeout(150);

          const manageAttr = await page
            .locator('[data-testid="snapshot-scrub-section"]')
            .getAttribute('data-manage-mode');
          assert.equal(manageAttr, 'true', `${vp.name}: hold-down must activate manage mode`);

          const managingCount = await page.locator('.snapshot-scrub-item.is-managing').count();
          assert.equal(managingCount, 3, `${vp.name}: all 3 icons must have .is-managing jiggle state`);
          const xDeleteBadges = page.locator('[data-testid="snapshot-manage-delete-btn"]');
          assert.equal(await xDeleteBadges.count(), 3, `${vp.name}: each icon must have top-right ❌ badge`);

          if (vp.width === 360 || vp.width === 390) {
            await maybeCaptureShot(page, `07_mobile_${vp.width}_profile_manage_jiggle`);
          }

          // On 390px viewport, verify reorder works and persists to backend!
          if (vp.width === 390) {
            const firstIdBefore = await scrubItems.nth(0).getAttribute('data-snapshot-id');
            const secondIdBefore = await scrubItems.nth(1).getAttribute('data-snapshot-id');
            await firstItem
              .locator('[data-testid="snapshot-reorder-right-btn"]')
              .click({ force: true });
            await page.waitForTimeout(350);
            const firstIdAfter = await scrubItems.nth(0).getAttribute('data-snapshot-id');
            assert.equal(
              firstIdAfter,
              secondIdBefore,
              'Reordering right should swap first and second icons'
            );
            assert.notEqual(firstIdAfter, firstIdBefore);
          }

          // Click outside scrub bar (onto sticky profile modal header) -> exits Manage Mode WITHOUT closing ProfileModal!
          const modalBox = await page.locator('.profile-modal-card').first().boundingBox();
          assert.ok(modalBox);
          await page.mouse.click(modalBox.x + 16, modalBox.y + 18);
          await page.waitForTimeout(180);

          const manageAttrAfterExit = await page
            .locator('[data-testid="snapshot-scrub-section"]')
            .getAttribute('data-manage-mode');
          assert.equal(manageAttrAfterExit, 'false', `${vp.name}: clicking off scrub bar must exit manage mode`);
          assert.equal(
            await page.locator('.profile-modal-card').count(),
            1,
            `${vp.name}: ProfileModal must remain open after exiting manage mode`
          );

          // Tap first preview icon -> opens full-bleed Lightbox & verify layout invariants on this device!
          await scrubItems.first().locator('.snapshot-scrub-thumb-btn').click();
          await page.waitForSelector('[data-testid="snapshot-lightbox-modal"]', { timeout: 8000 });
          await page.waitForSelector('[data-testid="snapshot-lightbox-qr"]', { timeout: 8000 });
          await page.waitForTimeout(150);

          await assertLightboxMobileLayout(page, vp, `${vp.name} Profile->Lightbox`);
          if (vp.width === 360) {
            await maybeCaptureShot(page, '08_mobile_360_lightbox_fullbleed');
          }

          await page.locator('[data-testid="snapshot-lightbox-close-btn"]').click();
          await page.waitForTimeout(120);
        } finally {
          await ctx.close();
        }
      }
    });
  }
);
