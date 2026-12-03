import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import express from 'express';
import { chromium } from 'playwright-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const BROWSER_CANDIDATES = [
  { name: 'Chrome', path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' },
  { name: 'Edge', path: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe' }
].filter((b) => fs.existsSync(b.path));

const SELECTED_BROWSER = process.env.PW_BROWSER_PATH
  ? { name: process.env.PW_BROWSER_NAME || 'Custom', path: process.env.PW_BROWSER_PATH }
  : BROWSER_CANDIDATES[0] || null;

describe(
  `Chat Composer Above Virtual Keyboard — Real Browser Multi-Platform & Multi-Viewport (${SELECTED_BROWSER?.name || 'none'})`,
  { skip: !SELECTED_BROWSER },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-chat-kb-pw-'));
    const harnessDir = path.join(tmpDir, 'harness');
    let srv;
    let baseUrl;
    let browser;
    let ownerToken = '';
    let ownerUser = null;
    let parcelId = '';
    let sculptureId = '';

    before(async () => {
      fs.mkdirSync(harnessDir, { recursive: true });
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'chat-kb.sqlite');
      process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
      process.env.PINATA_JWT = '';
      process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
      process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

      // Bundle the REAL SculptureChatDrawer.jsx + production styles.css for fast, deterministic
      // multi-platform / multi-viewport browser layout verification against the live API server.
      const entryJsx = path.join(harnessDir, 'entry.jsx');
      fs.writeFileSync(
        entryJsx,
        `
import React from 'react';
import { createRoot } from 'react-dom/client';
import ${JSON.stringify(path.join(ROOT, 'client/src/styles.css'))};
import SculptureChatDrawer from ${JSON.stringify(path.join(ROOT, 'client/src/components/SculptureChatDrawer.jsx'))};
import { saveLocalRoomKey } from ${JSON.stringify(path.join(ROOT, 'client/src/utils/chatCrypto.js'))};

const cfg = window.__CHAT_HARNESS_CONFIG__;
if (cfg.mobilePortraitLocked) {
  document.documentElement.classList.add('mobile-portrait-locked');
  document.body.classList.add('mobile-portrait-locked');
}
if (cfg.webXrActive) {
  document.documentElement.classList.add('webxr-ar-active');
}
if (cfg.roomKeyB64) {
  saveLocalRoomKey(cfg.user.id, cfg.sculpture.id, 1, cfg.roomKeyB64);
}

createRoot(document.getElementById('root')).render(
  React.createElement(
    'div',
    { className: 'mobile-fullscreen' },
    React.createElement(SculptureChatDrawer, {
      sculpture: cfg.sculpture,
      user: cfg.user,
      location: cfg.location,
      cameraReady: true,
      initialSightProof: cfg.sightProof,
      onRequestLogin: () => {},
      onClose: () => {}
    })
  )
);
`,
        'utf8'
      );

      await esbuild.build({
        entryPoints: [entryJsx],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        nodePaths: [path.join(ROOT, 'node_modules')],
        define: {
          'process.env.NODE_ENV': '"production"',
          'import.meta.env': '{}'
        },
        loader: { '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: path.join(harnessDir, 'bundle.js')
      });

      const indexHtml = fs.readFileSync(path.join(ROOT, 'client/index.html'), 'utf8');
      const viewportMetaMatch = indexHtml.match(/<meta\s+name="viewport"[\s\S]*?\/>/i);
      const viewportMeta =
        viewportMetaMatch?.[0] ||
        '<meta name="viewport" content="width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content" />';

      fs.writeFileSync(
        path.join(harnessDir, 'index.html'),
        `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  ${viewportMeta}
  <link rel="stylesheet" href="/harness/bundle.css" />
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/harness/bundle.js"></script>
</body>
</html>`,
        'utf8'
      );

      const { createAppServer } = await import('../server/index.mjs');
      const { app, server } = createAppServer();
      app.use('/harness', express.static(harnessDir));
      srv = server;
      await new Promise((resolve) => {
        srv.listen(0, '127.0.0.1', () => {
          baseUrl = `http://127.0.0.1:${srv.address().port}`;
          resolve();
        });
      });

      const authRes = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          devProfile: {
            email: 'multiplatform-kb@graffiland.local',
            name: 'bigdog',
            username: 'bigdog'
          }
        })
      }).then((r) => r.json());
      assert.ok(authRes?.token);
      ownerToken = authRes.token;
      ownerUser = authRes.user;

      const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          lat: 37.7755,
          lng: -122.4182,
          customName: 'Twin Palms',
          volume: {
            centerLat: 37.7755,
            centerLng: -122.4182,
            widthMeters: 16,
            depthMeters: 16,
            heightMeters: 12,
            rotationDeg: 0
          }
        })
      }).then((r) => r.json());
      parcelId = claimRes?.parcelId;
      assert.ok(parcelId);

      // Publish one sculpture on Twin Palms so we have a real board ID
      const pubRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
          'User-Agent': 'Mozilla/5.0 (Linux; Android 15; SM-S928U) Mobile'
        },
        body: JSON.stringify({
          title: 'Twin Palms Portal',
          description: 'Multi-platform keyboard test sculpture',
          termsAccepted: true,
          parcelId,
          location: { lat: 37.7755, lng: -122.4182, altitude: 14, accuracy: 4 },
          proofOfLocation: {
            cameraFrames: 6,
            gpsSamples: [
              { lat: 37.7755, lng: -122.4182, t: Date.now() - 2500 },
              { lat: 37.77551, lng: -122.41821, t: Date.now() - 500 }
            ],
            frameHashes: ['f1', 'f2', 'f3', 'f4'],
            gyroSamples: [{ alpha: 1, beta: 2, gamma: 3 }, { alpha: 12, beta: 5, gamma: 2 }],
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
      sculptureId = pubRes?.sculpture?.id || parcelId;
      assert.ok(sculptureId);

      browser = await chromium.launch({
        executablePath: SELECTED_BROWSER.path,
        headless: true,
        args: ['--no-sandbox', '--disable-gpu']
      });
    });

    after(async () => {
      if (browser) await browser.close();
      if (srv) await new Promise((resolve) => srv.close(resolve));
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore Windows handle cleanup delay
      }
    });

    async function openHarness({
      viewport,
      isMobile,
      hasTouch,
      userAgent,
      mobilePortraitLocked = isMobile,
      webXrActive = false,
      mockChatApi = true,
      initScript = null,
      initArg = undefined
    }) {
      const ctx = await browser.newContext({
        viewport,
        isMobile,
        hasTouch,
        userAgent
      });

      const roomKeyB64 = Buffer.from(new Uint8Array(32).fill(7)).toString('base64');
      await ctx.addInitScript(
        ({ token, cfg }) => {
          globalThis.localStorage.setItem('graffiland_jwt', token);
          globalThis.__CHAT_HARNESS_CONFIG__ = cfg;
        },
        {
          token: ownerToken,
          cfg: {
            mobilePortraitLocked,
            webXrActive,
            roomKeyB64,
            user: ownerUser,
            location: { lat: 37.7755, lng: -122.4182, altitude: 14 },
            sightProof: {
              cameraReady: true,
              cameraFrames: 8,
              opticalFlowCorrelation: 0.85,
              visualDHash: '1010101010101010',
              lat: 37.7755,
              lng: -122.4182,
              altitude: 14
            },
            sculpture: {
              id: sculptureId,
              title: 'Twin Palms',
              parcelId,
              parcelName: 'Twin Palms',
              creatorSub: ownerUser.id,
              creatorUsername: 'bigdog',
              distanceMeters: 2.7
            }
          }
        }
      );

      if (initScript) {
        await ctx.addInitScript(initScript, initArg);
      }

      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));

      if (mockChatApi) {
        const storedMessages = [];
        await page.route('**/api/sculptures/*/chat/**', async (route) => {
          const url = route.request().url();
          const method = route.request().method();
          if (url.includes('/chat/enter')) {
            await route.fulfill({
              status: 200,
              contentType: 'application/json',
              body: JSON.stringify({
                ok: true,
                initialized: true,
                boardId: sculptureId,
                board: {
                  sculptureId,
                  keyEpoch: 1,
                  creatorSub: ownerUser.id,
                  hasClue: false
                },
                sight: { distanceMeters: 2.7 },
                isLandHolder: true,
                chatAccessMode: 'everyone_on_site',
                chatAllowAgents: true,
                viewerChatRole: 'land_holder',
                messages: storedMessages,
                pendingRequestsCount: 0,
                pinMeta: { hasPins: false, batchSeq: 0 }
              })
            });
            return;
          }
          if (url.includes('/chat/messages') && method === 'POST') {
            const body = JSON.parse(route.request().postData() || '{}');
            const created = {
              ...body,
              id: body.id || `msg-${storedMessages.length + 1}`,
              keyEpoch: body.keyEpoch || 1,
              senderSub: ownerUser.id,
              authorSub: ownerUser.id,
              authorName: 'bigdog',
              authorUsername: 'bigdog',
              distanceMeters: 2.7,
              createdAt: new Date().toISOString()
            };
            storedMessages.push(created);
            await route.fulfill({
              status: 201,
              contentType: 'application/json',
              body: JSON.stringify({ ok: true, message: created })
            });
            return;
          }
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ok: true, grants: [], meta: { hasPins: false, batchSeq: 0 } })
          });
        });
      }

      await page.goto(`${baseUrl}/harness/index.html`, { waitUntil: 'networkidle' });
      await page.waitForSelector('[data-testid="sculpture-chat-backdrop"]', { timeout: 10000 });
      await page.waitForSelector('[data-testid="chat-composer-input"]', { timeout: 10000 });
      return { ctx, page, errors };
    }

    async function readRects(page, inputTestId = 'chat-composer-input', sendTestId = 'chat-composer-send') {
      return page.evaluate(
        ({ iId, sId }) => {
          const bd = globalThis.document.querySelector('[data-testid="sculpture-chat-backdrop"]');
          const modal = globalThis.document.querySelector('[data-testid="sculpture-chat-drawer"]');
          const header = globalThis.document.querySelector('.chat-board-header');
          const tabs = globalThis.document.querySelector('.chat-board-tabs');
          const feed = globalThis.document.querySelector('[data-testid="chat-board-feed"]');
          const composer = globalThis.document.querySelector('[data-testid="chat-composer-form"], [data-testid="chat-pin-composer-form"]');
          const input = globalThis.document.querySelector(`[data-testid="${iId}"]`);
          const send = globalThis.document.querySelector(`[data-testid="${sId}"]`);
          const emojiPop = globalThis.document.querySelector('.emoji-picker-popover');
          return {
            keyboardOpen: bd?.getAttribute('data-keyboard-open'),
            vkOverlay: bd?.getAttribute('data-vk-overlay'),
            vkInset: bd?.getAttribute('data-vk-inset'),
            fallback: bd?.getAttribute('data-keyboard-fallback'),
            styleHeight: bd?.style?.height || '',
            styleTop: bd?.style?.top || '',
            modalPadBottom: modal ? parseFloat(globalThis.getComputedStyle(modal).paddingBottom || '0') : 0,
            inputFontSizePx: input ? parseFloat(globalThis.getComputedStyle(input).fontSize || '0') : 0,
            bdRect: bd?.getBoundingClientRect().toJSON(),
            headerRect: header?.getBoundingClientRect().toJSON(),
            tabsRect: tabs?.getBoundingClientRect().toJSON(),
            feedRect: feed?.getBoundingClientRect().toJSON(),
            composerRect: composer?.getBoundingClientRect().toJSON(),
            inputRect: input?.getBoundingClientRect().toJSON(),
            sendRect: send?.getBoundingClientRect().toJSON(),
            emojiRect: emojiPop?.getBoundingClientRect().toJSON() || null,
            scrollWidth: globalThis.document.documentElement.scrollWidth
          };
        },
        { iId: inputTestId, sId: sendTestId }
      );
    }

    test('1. iOS Safari (iPhone SE 375x667, iPhone 15 Pro 393x852, iPhone 15 Pro Max 430x932): visualViewport shrink + offsetTop keeps composer, send & upward emoji picker cleanly above keyboard', async () => {
      const iosDevices = [
        { name: 'iPhone SE', width: 375, height: 667, kbVvH: 330, kbOffsetTop: 44 },
        { name: 'iPhone 15 Pro', width: 393, height: 852, kbVvH: 450, kbOffsetTop: 62 },
        { name: 'iPhone 15 Pro Max', width: 430, height: 932, kbVvH: 470, kbOffsetTop: 68 }
      ];

      for (const dev of iosDevices) {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: dev.width, height: dev.height },
          isMobile: true,
          hasTouch: true,
          userAgent:
            'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
          initScript: ({ w, h }) => {
            const listeners = new Map();
            const mockVv = {
              width: w,
              height: h,
              offsetTop: 0,
              offsetLeft: 0,
              scale: 1,
              addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
              },
              removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn);
              },
              __emit(type) {
                for (const fn of listeners.get(type) || []) fn();
              }
            };
            Object.defineProperty(globalThis, 'visualViewport', { value: mockVv, configurable: true });
            globalThis.__mockVv = mockVv;
          },
          initArg: { w: dev.width, h: dev.height }
        });

        try {
          const inputLoc = page.getByTestId('chat-composer-input');
          await inputLoc.click();
          await page.evaluate(
            ({ vvH, top }) => {
              globalThis.__mockVv.height = vvH;
              globalThis.__mockVv.offsetTop = top;
              globalThis.__mockVv.__emit('resize');
              globalThis.__mockVv.__emit('scroll');
            },
            { vvH: dev.kbVvH, top: dev.kbOffsetTop }
          );

          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-open') === 'true'
          );

          await inputLoc.type('Hello iOS :fir', { delay: 5 });
          await page.waitForSelector('.emoji-picker-popover', { timeout: 5000 });

          const m = await readRects(page);
          const visibleBottom = dev.kbOffsetTop + dev.kbVvH;
          assert.equal(m.fallback, 'false', `${dev.name}: native resize must not trigger fallback`);
          assert.equal(m.modalPadBottom, 0, `${dev.name}: zero double-padding`);
          assert.ok(m.inputFontSizePx >= 16, `${dev.name}: >=16px input font prevents iOS zoom`);
          assert.ok(m.inputRect.top >= m.tabsRect.bottom - 1, `${dev.name}: input below header+tabs`);
          assert.ok(
            m.inputRect.bottom <= visibleBottom + 2,
            `${dev.name}: input bottom (${m.inputRect.bottom}) above iOS keyboard (${visibleBottom})`
          );
          assert.ok(
            m.sendRect.bottom <= visibleBottom + 2 && m.sendRect.right <= dev.width + 1,
            `${dev.name}: send button strictly on-screen above iOS keyboard`
          );
          assert.ok(m.feedRect.height >= 40, `${dev.name}: chat feed visible (${m.feedRect.height}px)`);
          assert.ok(
            m.emojiRect && m.emojiRect.bottom <= m.inputRect.top + 4 && m.emojiRect.top >= dev.kbOffsetTop - 2,
            `${dev.name}: emoji popover opens upward inside visible viewport`
          );
          assert.ok(m.scrollWidth <= dev.width, `${dev.name}: zero horizontal overflow`);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }
    });

    test('2. Android Chrome (Small 360x640, Galaxy S24 412x915 resizes-content, Galaxy S24 Bottom-Bar stale visualViewport): composer strictly visible above keyboard', async () => {
      // 2A. Small Android (360x640 -> 360x340)
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 360, height: 640 },
          isMobile: true,
          hasTouch: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 13; SM-A146U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.setViewportSize({ width: 360, height: 340 });
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-open') === 'true'
          );
          const m = await readRects(page);
          assert.ok(m.inputRect.bottom <= 341, `360x340 input bottom=${m.inputRect.bottom}`);
          assert.ok(m.sendRect.bottom <= 341 && m.sendRect.right <= 361);
          assert.ok(m.feedRect.height >= 40, `360x340 feed height=${m.feedRect.height}`);
          assert.ok(m.scrollWidth <= 360);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }

      // 2B. Galaxy S24 (412x915 -> 412x480 standard resizes-content)
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 412, height: 915 },
          isMobile: true,
          hasTouch: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.setViewportSize({ width: 412, height: 480 });
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-open') === 'true'
          );
          const m = await readRects(page);
          assert.equal(m.fallback, 'false');
          assert.equal(m.modalPadBottom, 0);
          assert.ok(m.inputRect.bottom <= 481);
          assert.ok(m.sendRect.bottom <= 481 && m.sendRect.right <= 413);
          assert.ok(m.feedRect.height >= 120);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }

      // 2C. Galaxy S24 Bottom Address Bar with STALE visualViewport.height = 915 while innerHeight shrinks to 490
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 412, height: 915 },
          isMobile: true,
          hasTouch: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
          initScript: () => {
            Object.defineProperty(globalThis, 'visualViewport', {
              value: {
                width: 412,
                height: 915,
                offsetTop: 0,
                offsetLeft: 0,
                scale: 1,
                addEventListener() {},
                removeEventListener() {}
              },
              configurable: true
            });
          }
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.setViewportSize({ width: 412, height: 490 });
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-open') === 'true'
          );
          const m = await readRects(page);
          assert.equal(m.styleHeight, '490px');
          assert.equal(m.fallback, 'false');
          assert.ok(m.inputRect.bottom <= 491, `Stale-vv input bottom=${m.inputRect.bottom}`);
          assert.ok(m.sendRect.bottom <= 491 && m.sendRect.right <= 413);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }
    });

    test('3. Samsung Galaxy S24 (412x915): passive VirtualKeyboard geometrychange AND ZERO-SIGNAL Bottom-Bar fallback keep Chat & Pinned composers visible and tappable', async () => {
      // 3A. Non-WebXR Chrome passive VirtualKeyboard geometrychange (375px keyboard while viewport stays 915px)
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 412, height: 915 },
          isMobile: true,
          hasTouch: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
          initScript: () => {
            const listeners = new Map();
            const mockVk = {
              overlaysContent: false,
              boundingRect: { x: 0, y: 0, width: 0, height: 0 },
              addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
              },
              removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn);
              },
              __emit(h) {
                mockVk.boundingRect = { x: 0, y: 915 - h, width: 412, height: h };
                for (const fn of listeners.get('geometrychange') || []) fn({ target: mockVk });
              }
            };
            Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
              value: mockVk,
              configurable: true
            });
            globalThis.__mockVk = mockVk;
          }
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.evaluate(() => globalThis.__mockVk.__emit(375));
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-vk-inset') === '375'
          );
          const m = await readRects(page);
          assert.equal(m.keyboardOpen, 'true');
          assert.equal(m.fallback, 'false');
          assert.equal(m.modalPadBottom, 375);
          assert.ok(m.inputRect.bottom <= 915 - 375 + 2, `Passive VK input bottom=${m.inputRect.bottom}`);
          assert.ok(m.sendRect.bottom <= 915 - 375 + 2);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }

      // 3B. ZERO-SIGNAL Samsung Bottom Address Bar / Android WebView (exact user screenshot repro!)
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 412, height: 915 },
          isMobile: true,
          hasTouch: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; SM-S928U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'
        });
        try {
          const inputLoc = page.getByTestId('chat-composer-input');
          await inputLoc.click();
          await inputLoc.type('I think i did it', { delay: 10 });

          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-fallback') === 'true',
            null,
            { timeout: 3000 }
          );

          const m = await readRects(page);
          assert.equal(m.keyboardOpen, 'true');
          assert.ok(m.modalPadBottom >= 380, `Expected >=380px lift, got ${m.modalPadBottom}`);
          assert.ok(
            m.inputRect.bottom <= 525,
            `Composer input MUST sit strictly above Samsung keyboard + spray.land strip (bottom=${m.inputRect.bottom})`
          );
          assert.ok(
            m.sendRect.bottom <= 525 && m.sendRect.right <= 413,
            `Send button MUST sit strictly above Samsung keyboard (bottom=${m.sendRect.bottom})`
          );
          assert.ok(m.feedRect.height >= 180, `Message feed remains comfortably readable (${m.feedRect.height}px)`);

          // Tap Send button WHILE lifted -> must NOT shift out from under tap, message must encrypt & render!
          await page.getByTestId('chat-composer-send').click();
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="chat-board-feed"]')
                ?.textContent?.includes('I think i did it'),
            null,
            { timeout: 10000 }
          );

          // Blur restores composer cleanly to bottom (~915px)
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-fallback') === 'false',
            null,
            { timeout: 3000 }
          );
          const restored = await readRects(page);
          assert.equal(restored.modalPadBottom, 0);
          assert.ok(restored.inputRect.bottom >= 880, `Restored composer at bottom (bottom=${restored.inputRect.bottom})`);

          // Pinned tab composer also lifts cleanly above keyboard under zero-signal fallback
          await page.getByTestId('chat-tab-pins').click();
          await page.getByTestId('chat-pin-composer-input').click();
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-fallback') === 'true',
            null,
            { timeout: 3000 }
          );
          const pinM = await readRects(page, 'chat-pin-composer-input', 'chat-pin-composer-send');
          assert.ok(pinM.inputRect.bottom <= 525, `Pinned input bottom=${pinM.inputRect.bottom}`);
          assert.ok(pinM.sendRect.bottom <= 525);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }
    });

    test('4. WebXR dom-overlay (412x915), Mobile Landscape (844x390), iPad Portrait/Landscape (768x1024, 1024x768), and Desktop (1440x900) render cleanly', async () => {
      // 4A. WebXR dom-overlay (full 915px opaque backdrop + composer above 350px VK inset)
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 412, height: 915 },
          isMobile: true,
          hasTouch: true,
          webXrActive: true,
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36',
          initScript: () => {
            const listeners = new Map();
            const mockVk = {
              overlaysContent: false,
              boundingRect: { x: 0, y: 0, width: 0, height: 0 },
              addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, new Set());
                listeners.get(type).add(fn);
              },
              removeEventListener(type, fn) {
                listeners.get(type)?.delete(fn);
              },
              __emit(h) {
                mockVk.boundingRect = { x: 0, y: 915 - h, width: 412, height: h };
                for (const fn of listeners.get('geometrychange') || []) fn({ target: mockVk });
              }
            };
            Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
              value: mockVk,
              configurable: true
            });
            globalThis.__mockVk = mockVk;
          }
        });
        try {
          await page.evaluate(() => globalThis.__mockVk.__emit(350));
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-vk-inset') === '350'
          );
          const m = await readRects(page);
          assert.equal(m.vkOverlay, 'true');
          assert.equal(Math.round(m.bdRect.height), 915, 'WebXR backdrop stays 100% edge-to-edge (zero camera gap)');
          assert.ok(m.inputRect.bottom <= 915 - 350 + 2, `WebXR composer above keyboard (bottom=${m.inputRect.bottom})`);
          assert.ok(m.sendRect.bottom <= 915 - 350 + 2);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }

      // 4B. Mobile Landscape (844x390 -> 844x215 with keyboard)
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 844, height: 390 },
          isMobile: true,
          hasTouch: true,
          mobilePortraitLocked: false,
          userAgent:
            'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Mobile Safari/537.36'
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.setViewportSize({ width: 844, height: 215 });
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-open') === 'true'
          );
          const m = await readRects(page);
          assert.ok(m.inputRect.bottom <= 216, `Landscape input bottom=${m.inputRect.bottom}`);
          assert.ok(m.inputRect.height >= 36, `Landscape input height=${m.inputRect.height}`);
          assert.ok(m.sendRect.bottom <= 216 && m.sendRect.right <= 845);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }

      // 4C. iPad Portrait (768x1024 -> 620) & iPad Landscape (1024x768 -> 400)
      for (const tab of [
        { name: 'iPad Portrait', w: 768, h: 1024, kbH: 620 },
        { name: 'iPad Landscape', w: 1024, h: 768, kbH: 400 }
      ]) {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: tab.w, height: tab.h },
          isMobile: false,
          hasTouch: true,
          mobilePortraitLocked: false,
          userAgent:
            'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.setViewportSize({ width: tab.w, height: tab.kbH });
          await page.waitForFunction(
            () =>
              globalThis.document
                .querySelector('[data-testid="sculpture-chat-backdrop"]')
                ?.getAttribute('data-keyboard-open') === 'true'
          );
          const m = await readRects(page);
          assert.equal(m.fallback, 'false', `${tab.name}: no false fallback`);
          assert.ok(m.inputRect.bottom <= tab.kbH + 2, `${tab.name}: input bottom=${m.inputRect.bottom}`);
          assert.ok(m.sendRect.bottom <= tab.kbH + 2 && m.sendRect.right <= tab.w + 1);
          assert.ok(m.scrollWidth <= tab.w);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }

      // 4D. Desktop (1440x900, fine pointer) -> composer at bottom, fallback NEVER triggers
      {
        const { ctx, page, errors } = await openHarness({
          viewport: { width: 1440, height: 900 },
          isMobile: false,
          hasTouch: false,
          mobilePortraitLocked: false,
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
        });
        try {
          await page.getByTestId('chat-composer-input').click();
          await page.waitForTimeout(600);
          const m = await readRects(page);
          assert.equal(m.fallback, 'false', 'Desktop must NEVER trigger mobile fallback');
          assert.equal(m.keyboardOpen, 'false');
          assert.equal(m.modalPadBottom, 0);
          assert.ok(m.inputRect.bottom >= 870 && m.inputRect.bottom <= 901);
          assert.ok(m.scrollWidth <= 1440);
          assert.deepEqual(errors, []);
        } finally {
          await ctx.close();
        }
      }
    });
  }
);
