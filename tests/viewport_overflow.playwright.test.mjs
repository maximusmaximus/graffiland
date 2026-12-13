/* global document, window, CSS */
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
    `Playwright InfoTip CI audit requires both Chrome and built dist/: hasChrome=${hasChrome} (${CHROME_PATH || 'none'}), hasDist=${hasDist}`
  );
}

/**
 * Audits the currently rendered page in real Chromium for any element, form field,
 * InfoTip panel, or modal body overflowing past its enclosing modal or viewport edge.
 */
async function auditViewportContainment(page, contextLabel) {
  const issues = await page.evaluate(() => {
    const violations = [];
    const vw = window.innerWidth;

    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };

    // 1. Page-level horizontal overflow
    const docOverflow = document.documentElement.scrollWidth - vw;
    if (docOverflow > 2) {
      violations.push(`Page horizontal overflow: scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${vw}`);
    }

    // 2. Modal cards, scrollable bodies & desktop sidebars must never spawn horizontal scrollbars or exceed viewport
    const containers = document.querySelectorAll(
      '.modal-card, .profile-modal-body, .spray-guide-card, .desktop-nearby-panel, .land-builder-panel, .desktop-nearby-list'
    );
    for (const box of containers) {
      if (!isVisible(box)) continue;
      const r = box.getBoundingClientRect();
      if (r.left < -2 || r.right > vw + 2) {
        violations.push(
          `Container "${box.className}" outside viewport: [${Math.round(r.left)}, ${Math.round(r.right)}] vs [0, ${vw}]`
        );
      }
      const xOverflow = box.scrollWidth - box.clientWidth;
      if (xOverflow > 3) {
        violations.push(
          `Container "${box.className}" has horizontal overflow: scrollWidth=${box.scrollWidth} > clientWidth=${box.clientWidth}`
        );
      }
    }

    // 3. Every visible InfoTip panel, form field, and chip inside dialogs must stay within its dialog + viewport
    const checkedSelectors = [
      '.info-tip-unfold',
      '.info-tip-popover',
      '.profile-feature-done-chip',
      '.modal-card input:not([type="file"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"])',
      '.modal-card textarea',
      '.modal-card select'
    ].join(', ');

    for (const el of document.querySelectorAll(checkedSelectors)) {
      if (!isVisible(el)) continue;
      if (el.closest('.catalog-results-carousel')) continue;

      const r = el.getBoundingClientRect();
      const anchorBtn =
        el.getAttribute('data-infotip-portaled') === 'true' && el.id
          ? document.querySelector(`button[aria-controls="${CSS.escape(el.id)}"]`)
          : null;
      const dialog = (anchorBtn || el).closest('.modal-card, .spray-guide-card, [role="dialog"]');
      const dialogRect = dialog ? dialog.getBoundingClientRect() : null;
      const bounds =
        dialogRect && dialogRect.width >= 240 ? dialogRect : { left: 0, right: vw };

      if (r.right > bounds.right + 2 || r.left < bounds.left - 2 || r.right > vw + 2 || r.left < -2) {
        const snippet = String(el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.className)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 60);
        violations.push(
          `Element <${el.tagName.toLowerCase()} class="${el.className}"> ("${snippet}") overflows bounds [${Math.round(bounds.left)}, ${Math.round(bounds.right)}] / vw=${vw}: rect=[${Math.round(r.left)}, ${Math.round(r.right)}]`
        );
      }
    }

    return violations;
  });

  assert.deepEqual(
    issues,
    [],
    `Viewport/modal overflow detected in [${contextLabel}]:\n  - ${issues.join('\n  - ')}`
  );
}

/**
 * Clicks every visible InfoTip button inside `scopeSelector`, verifies:
 *  - zero horizontal overflow while open
 *  - tooltip opens immediately near its clicked "i" button (no 600px vertical void blowup!)
 *  - enclosing vertical flex-direction: column container never wraps siblings into a second column
 *  - closes cleanly
 */
async function auditAllInfoTipsInScope(page, scopeSelector, contextLabel) {
  const buttons = page.locator(`${scopeSelector} button.info-tip-btn`);
  const count = await buttons.count();
  for (let i = 0; i < count; i += 1) {
    const btn = buttons.nth(i);
    if (!(await btn.isVisible().catch(() => false))) continue;
    const label = (await btn.getAttribute('aria-label')) || `tip-${i}`;
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await btn.click({ force: true });
    const closeBtn = page.locator('.info-tip-close').first();
    await closeBtn.waitFor({ state: 'visible', timeout: 800 }).catch(() => {});
    await auditViewportContainment(page, `${contextLabel} -> ${label}`);

    // Geometry check: tooltip must stay vertically adjacent to its trigger button (no column height blowup
    // or sideways sibling wrapping inside flex-direction: column containers).
    const geomIssues = await page.evaluate((tipLabel) => {
      const issues = [];
      const btnEl = document.querySelector(`button.info-tip-btn[aria-label="${CSS.escape(tipLabel)}"]`);
      const tipEl = document.querySelector('[data-info-tip-mode]');
      if (!btnEl || !tipEl) return issues;
      const br = btnEl.getBoundingClientRect();
      const tr = tipEl.getBoundingClientRect();
      if (tr.height <= 4 || tr.width <= 40) {
        issues.push(`Tooltip "${tipLabel}" collapsed to ${Math.round(tr.width)}x${Math.round(tr.height)}px`);
      }
      const gapBelow = tr.top - br.bottom;
      const gapAbove = br.top - tr.bottom;
      if (gapBelow > 240 && gapAbove > 240) {
        issues.push(
          `Tooltip "${tipLabel}" detached far from its "i" button (btn bottom=${Math.round(br.bottom)}, tip top=${Math.round(tr.top)})`
        );
      }
      // Check if an enclosing vertical flex column spawned sideways wrapping or clipped children horizontally
      const colParent = btnEl.closest('.land-builder-panel, .desktop-nearby-panel, .modal-card');
      const isPortaled = tipEl.getAttribute('data-infotip-portaled') === 'true';
      if (colParent) {
        const cr = colParent.getBoundingClientRect();
        if (!isPortaled && (tr.left < cr.left - 4 || tr.right > cr.right + 4)) {
          issues.push(
            `Tooltip "${tipLabel}" escaped container bounds [${Math.round(cr.left)}, ${Math.round(cr.right)}]: [${Math.round(tr.left)}, ${Math.round(tr.right)}]`
          );
        }
        if (isPortaled && (tr.left < -2 || tr.right > window.innerWidth + 2 || tr.top < -2 || tr.bottom > window.innerHeight + 2)) {
          issues.push(
            `Portaled tooltip "${tipLabel}" clipped viewport [0..${window.innerWidth} x 0..${window.innerHeight}]: [${Math.round(tr.left)}, ${Math.round(tr.top)}, ${Math.round(tr.right)}, ${Math.round(tr.bottom)}]`
          );
        }
        const hostRow = btnEl.closest('.land-limits-compact, .land-builder-actions, .land-section-header');
        if (hostRow) {
          const hr = hostRow.getBoundingClientRect();
          if (hr.left > cr.left + cr.width * 0.45) {
            issues.push(
              `Host row for "${tipLabel}" was shoved sideways (host left=${Math.round(hr.left)} vs panel left=${Math.round(cr.left)})`
            );
          }
          if (hr.height > tr.height + 240) {
            issues.push(
              `Host row for "${tipLabel}" stretched vertically to ${Math.round(hr.height)}px vs tooltip ${Math.round(tr.height)}px`
            );
          }
        }
      }
      return issues;
    }, label);
    assert.deepEqual(
      geomIssues,
      [],
      `InfoTip geometry violation in [${contextLabel} -> ${label}]:\n  - ${geomIssues.join('\n  - ')}`
    );

    // Close the opened tip safely without sending an unguarded Escape that could dismiss the modal
    if (await closeBtn.isVisible().catch(() => false)) {
      await closeBtn.click({ force: true, timeout: 2000 }).catch(() => {});
      await closeBtn.waitFor({ state: 'hidden', timeout: 500 }).catch(() => {});
    }
    if ((await btn.getAttribute('aria-expanded').catch(() => null)) === 'true') {
      await btn.click({ force: true, timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(30);
    }
  }
}

describe(
  'App-Wide Multi-Viewport Overflow & InfoTip Containment E2E (Headless Chrome)',
  { skip: !hasChrome || !hasDist },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-overflow-e2e-'));
    let srv;
    let baseUrl;
    let browser;
    let authToken = '';
    let seededParcelId = '';
    let seededSculptureId = '';

    before(async () => {
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'overflow.sqlite');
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

      // Seed a realistic power-user profile with lands, sculptures & bio so every card + chip renders
      const loginRes = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'bigdog@graffiland.test', name: 'Big Dog' } })
      }).then((r) => r.json());
      authToken = loginRes.token;

      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
        body: JSON.stringify({
          username: 'bigdog_test',
          bio: 'We know who the big dog is here! Testing full viewport layout containment across all modals.'
        })
      });

      const pubRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile'
        },
        body: JSON.stringify({
          title: 'Parking Lot Sculpture',
          description: 'Seeded sculpture to exercise profile, land management, add item, and sculpture views.',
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

      // Seed a second sibling sculpture on the same land so SculptureModal renders ghost icons
      if (seededParcelId) {
        await fetch(`${baseUrl}/api/sculptures/publish`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile'
          },
          body: JSON.stringify({
            title: 'Sibling Ghost Buddy',
            description: 'Second seeded sculpture on the same parcel to test ghost icon bar.',
            termsAccepted: true,
            parcelId: seededParcelId,
            autoFit: true,
            location: { lat: 37.77492, lng: -122.41938, altitude: 18, accuracy: 5 },
            proofOfLocation: {
              cameraFrames: 6,
              gpsSamples: [
                { lat: 37.77492, lng: -122.41938, t: Date.now() - 3000 },
                { lat: 37.77493, lng: -122.41939, t: Date.now() - 500 }
              ],
              frameHashes: ['g1', 'g2', 'g3', 'g4'],
              gyroSamples: [
                { alpha: 2, beta: 3, gamma: 4 },
                { alpha: 12, beta: 6, gamma: 3 }
              ],
              flowCorrelation: 0.85,
              skyPalette: ['#ffd166'],
              visualDHash: '0101010101010101',
              frameCount: 6,
              flowScore: 0.85
            },
            voxels: [
              { x: 0, y: 0, z: 0, color: '#ffd166', material: 'neon' },
              { x: 0, y: 0.05, z: 0, color: '#ff3e7f', material: 'matte' },
              { x: 0.05, y: 0, z: 0, color: '#00f5d4', material: 'glass' }
            ]
          })
        });
      }

      browser = await chromium.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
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

    async function createAuthedPage(viewport) {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => {
        pageErrors.push(String(err?.message || err));
      });
      page._auditPageErrors = pageErrors;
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
      // Proxy production API calls to our local test server cleanly across https -> http
      await page.route('https://api.spray.land/**', (route) =>
        proxyToLocal(route, 'https://api.spray.land')
      );
      await page.route('https://graffiland-api.maxinfeld-artshow.workers.dev/**', (route) =>
        proxyToLocal(route, 'https://graffiland-api.maxinfeld-artshow.workers.dev')
      );
      // Avoid slow external map tile / CDN stalls during headless layout verification
      await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost|api\.spray\.land|graffiland-api\.)/, (route) =>
        route.abort()
      );
      await page.addInitScript((token) => {
        window.localStorage.setItem('graffiland_jwt', token);
        window.localStorage.setItem('graffiland_welcome_seen', '1');
        window.localStorage.setItem('graffiland_tutorial_seen', '1');
        window.localStorage.setItem('graffiland_direct_link_intro_seen', '1');
      }, authToken);
      return { context, page };
    }

    async function waitForLaunchSplashGone(page, timeoutMs = 4000) {
      const splash = page
        .locator('.launch-splash-overlay, [data-testid="launch-splash-overlay"]')
        .first();
      if (await splash.isVisible().catch(() => false)) {
        // Trigger the 160ms fast-skip fadeout instead of waiting out the full 2.2s intro animation
        await splash.click({ force: true, timeout: 500 }).catch(() => {});
      }
      await splash.waitFor({ state: 'detached', timeout: timeoutMs }).catch(() => {});
    }

    /**
     * Navigates to a deep-linked route and waits for its primary modal/container to hydrate,
     * tolerating 2-vCPU SwiftShader WebGL cold-start contention with one clean retry and
     * actionable diagnostics if the target never becomes visible.
     */
    async function gotoAndWaitVisible(
      page,
      url,
      selector,
      { label = selector, timeoutMs = 18000, waitForSplash = false } = {}
    ) {
      let lastErr = null;
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
          await page.locator(selector).first().waitFor({ state: 'visible', timeout: timeoutMs });
          if (waitForSplash) {
            await waitForLaunchSplashGone(page, 4000);
          }
          return;
        } catch (err) {
          lastErr = err;
          if (attempt === 1) {
            // Brief settle before one clean retry if SwiftShader/lazy-chunk hydration transiently stalled
            await page.waitForTimeout(250);
          }
        }
      }
      const diag = await page
        .evaluate(() => ({
          href: window.location.href,
          readyState: document.readyState,
          splashVisible: Boolean(document.querySelector('.launch-splash-overlay')),
          bootFallback: Boolean(document.querySelector('.app-boot-loading-fallback')),
          rootLen: (document.getElementById('root')?.innerHTML || '').length
        }))
        .catch(() => ({}));
      const errs = Array.isArray(page._auditPageErrors) ? page._auditPageErrors.slice(-5) : [];
      throw new Error(
        `[${label}] Timed out waiting for "${selector}" at ${url} after 2 attempts. ` +
          `diag=${JSON.stringify(diag)} pageErrors=${JSON.stringify(errs)} cause=${lastErr?.message || lastErr}`
      );
    }

    for (const vp of [
      { label: 'Desktop-1280', width: 1280, height: 800 },
      { label: 'Compact-640', width: 640, height: 820 },
      { label: 'Mobile-390', width: 390, height: 844 }
    ]) {
      test(`Zero horizontal overflow across ProfileModal (Feature Rating + Settings + Edit), LandManagement, AddItem, InfoTerms, Archive & Sculpture at ${vp.label}`, async () => {
        const { context, page } = await createAuthedPage({ width: vp.width, height: vp.height });
        try {
          // 1) Open ProfileModal directly via ?u=bigdog_test
          await gotoAndWaitVisible(
            page,
            `${baseUrl}/?u=bigdog_test`,
            '[data-testid="profile-feature-rating"]',
            { label: `${vp.label}: ProfileModal`, timeoutMs: 18000, waitForSplash: true }
          );
          await auditViewportContainment(page, `${vp.label}: ProfileModal initial`);

          // Explicitly verify Feature Rating "i" links to What's New changelog in a new tab
          const featureInfoLink = page
            .locator('[data-testid="profile-feature-info-link"]')
            .first();
          await featureInfoLink.waitFor({ timeout: 5000 });
          assert.equal(await featureInfoLink.getAttribute('target'), '_blank');
          assert.match((await featureInfoLink.getAttribute('href')) || '', /(\/new|new\.spray\.land)/);
          if (process.env.OVERFLOW_PROOF_SHOT && vp.label === 'Compact-640') {
            await page.waitForTimeout(200);
            await page.screenshot({ path: process.env.OVERFLOW_PROOF_SHOT });
          }

          // Open EVERY remaining InfoTip button in ProfileModal (excluding the new-tab <a> link)
          await auditAllInfoTipsInScope(page, '.profile-modal-card', `${vp.label}: ProfileModal`);

          // Open Settings panel inside ProfileModal & audit every InfoTip & input inside it
          const settingsBtn = page.locator('[data-testid="profile-settings-toggle-btn"]');
          if (await settingsBtn.isVisible().catch(() => false)) {
            await settingsBtn.click();
            await page.waitForTimeout(80);
            await auditViewportContainment(page, `${vp.label}: ProfileModal Settings`);
            await auditAllInfoTipsInScope(page, '.profile-settings-panel', `${vp.label}: ProfileSettings`);
            await settingsBtn.click();
          }

          // Open Edit Profile form & audit all inputs + InfoTips
          const editBtn = page.locator('[data-testid="profile-edit-btn"]');
          if (await editBtn.isVisible().catch(() => false)) {
            await editBtn.click();
            await page.waitForTimeout(80);
            await auditViewportContainment(page, `${vp.label}: ProfileModal Edit Form`);
            await auditAllInfoTipsInScope(page, '.profile-modal-card', `${vp.label}: ProfileEditForm`);
          }

          // 2) Open Desktop modals (Welcome Overlay, InfoTerms, LandManagement, AddItem, Mint Land & Gallery)
          //    on a single hydrated DesktopHub session so we avoid redundant SwiftShader WebGL reloads.
          if (vp.width >= 640) {
            await gotoAndWaitVisible(page, `${baseUrl}/`, '.map3d-stage', {
              label: `${vp.label}: DesktopHub main view`,
              timeoutMs: 18000,
              waitForSplash: true
            });

            // Audit & dismiss Welcome Overlay if displayed
            const welcomeBackdrop = page.locator('[data-testid="first-visit-intro-backdrop"]');
            if (await welcomeBackdrop.isVisible().catch(() => false)) {
              await auditViewportContainment(page, `${vp.label}: WelcomeOverlay`);
              await auditAllInfoTipsInScope(
                page,
                '[data-testid="first-visit-intro-backdrop"]',
                `${vp.label}: WelcomeOverlay`
              );
              await page.keyboard.press('Escape');
              await page.waitForTimeout(150);
              if (await welcomeBackdrop.isVisible().catch(() => false)) {
                const closeWelcome = welcomeBackdrop
                  .locator('button[aria-label*="Close"], button:has-text("Explore"), button:has-text("Skip"), button:has-text("Got it")')
                  .first();
                if (await closeWelcome.isVisible().catch(() => false)) {
                  await closeWelcome.click({ force: true });
                  await page.waitForTimeout(150);
                }
              }
            }

            await auditViewportContainment(page, `${vp.label}: DesktopHub main view`);

            // Info & Terms modal
            const infoBtn = page.locator('button[title="Info & Guide"], button[aria-label*="Info"]').first();
            if (
              !(await welcomeBackdrop.isVisible().catch(() => false)) &&
              (await infoBtn.isVisible().catch(() => false))
            ) {
              await infoBtn.click();
              await page.waitForTimeout(150);
              if (await page.locator('.modal-card').first().isVisible().catch(() => false)) {
                await auditViewportContainment(page, `${vp.label}: InfoTermsModal`);
                await auditAllInfoTipsInScope(page, '.modal-card', `${vp.label}: InfoTermsModal`);
                const closeInfo = page
                  .locator('.modal-card .modal-header button[aria-label*="Close"], .modal-card .modal-header .btn')
                  .last();
                if (await closeInfo.isVisible().catch(() => false)) {
                  await closeInfo.click({ force: true });
                } else {
                  await page.keyboard.press('Escape');
                }
                await page
                  .locator('.modal-backdrop')
                  .first()
                  .waitFor({ state: 'detached', timeout: 3000 })
                  .catch(() => {});
              }
            }

            // Land Management modal
            const manageBtn = page
              .locator('[data-testid="desktop-land-manage-btn"], button[aria-label*="Manage"]')
              .first();
            if (
              !(await page.locator('.modal-backdrop').first().isVisible().catch(() => false)) &&
              (await manageBtn.isVisible().catch(() => false))
            ) {
              await manageBtn.click();
              await page.waitForTimeout(200);
              if (await page.locator('.land-mgmt-modal').first().isVisible().catch(() => false)) {
                await auditViewportContainment(page, `${vp.label}: LandManagementModal`);
                await auditAllInfoTipsInScope(page, '.land-mgmt-modal', `${vp.label}: LandManagementModal`);
                const closeMgmt = page
                  .locator('.land-mgmt-modal .modal-header button[aria-label*="Close"], .land-mgmt-modal .modal-header .btn')
                  .last();
                if (await closeMgmt.isVisible().catch(() => false)) {
                  await closeMgmt.click({ force: true });
                } else {
                  await page.keyboard.press('Escape');
                }
                await page
                  .locator('.land-mgmt-modal')
                  .first()
                  .waitFor({ state: 'detached', timeout: 3000 })
                  .catch(() => {});
              }
            }

            // Add 3D Item modal (plus expanded Add Manually form fields)
            const addItemBtn = page
              .locator('[data-testid="desktop-add-item-btn"], button[title*="Add 3D Item"]')
              .first();
            if (
              !(await page.locator('.modal-backdrop').first().isVisible().catch(() => false)) &&
              (await addItemBtn.isVisible().catch(() => false))
            ) {
              await addItemBtn.click();
              await page.waitForTimeout(200);
              const addCard = page.locator('[data-testid="add-item-modal-card"]');
              if (await addCard.isVisible().catch(() => false)) {
                await auditViewportContainment(page, `${vp.label}: AddLandItemModal`);
                await auditAllInfoTipsInScope(page, '[data-testid="add-item-modal-card"]', `${vp.label}: AddLandItemModal`);
                const manualToggle = page.locator('[data-testid="add-item-manual-toggle"]');
                if (await manualToggle.isVisible().catch(() => false)) {
                  await manualToggle.click();
                  await page.waitForTimeout(120);
                  await auditViewportContainment(page, `${vp.label}: AddLandItemModal Add Manually`);
                }
                const closeAddItem = addCard
                  .locator('.modal-header button[aria-label*="Close"], .modal-header .btn')
                  .last();
                if (await closeAddItem.isVisible().catch(() => false)) {
                  await closeAddItem.click({ force: true });
                } else {
                  await page.keyboard.press('Escape');
                }
                await addCard.waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
              }
            }

            // 2b) On Desktop (>= 1024), audit "Mint Land" dimming (0.25 opacity) + Builder InfoTips + Masonry Gallery
            //     right here on the already-hydrated DesktopHub session (eliminates a redundant WebGL reload).
            if (vp.width >= 1024) {
              for (let attempt = 0; attempt < 3; attempt += 1) {
                const backdrop = page.locator('.modal-backdrop').first();
                if (!(await backdrop.isVisible().catch(() => false))) break;
                const closeBtn = backdrop
                  .locator('button[aria-label*="Close"], button[aria-label*="close"], .modal-header button')
                  .last();
                if (await closeBtn.isVisible().catch(() => false)) {
                  await closeBtn.click({ force: true });
                } else {
                  await page.keyboard.press('Escape');
                }
                await page.waitForTimeout(160);
              }
              const mintBtn = page.getByRole('button', { name: /Mint Land/i }).first();
              await mintBtn.waitFor({ timeout: 10000 });
              await mintBtn.click();
              await page.locator('.map3d-stage[data-mint-land-mode="on"]').waitFor({ timeout: 8000 });
              // Move pointer off the map canvas so no land label stays accidentally hovered (`has-mint-lit-land`),
              // then wait deterministically for the 160ms CSS opacity transition to settle at 0.25.
              await page.mouse.move(4, 4);
              await page
                .waitForFunction(
                  () => {
                    const container = document.querySelector('.map-container.is-mint-land-view');
                    const pinsLayer = document.querySelector('[data-testid="map3d-floating-pins-layer"]');
                    const artLayer = document.querySelector('[data-testid="map3d-floating-artwork-layer"]');
                    if (!container || !pinsLayer || !artLayer) return false;
                    const pinsOp = Number(window.getComputedStyle(pinsLayer).opacity);
                    const artOp = Number(window.getComputedStyle(artLayer).opacity);
                    if (!container.classList.contains('has-mint-lit-land')) {
                      return Math.abs(pinsOp - 0.25) < 0.02 && Math.abs(artOp - 0.25) < 0.02;
                    }
                    const unlitPins = Array.from(
                      pinsLayer.querySelectorAll('.map3d-owned-action-pin:not(.is-mint-lit)')
                    );
                    return (
                      unlitPins.length > 0 &&
                      unlitPins.every((el) => Math.abs(Number(window.getComputedStyle(el).opacity) - 0.25) < 0.02)
                    );
                  },
                  { timeout: 3000 }
                )
                .catch(() => {});
              const mintDimState = await page.evaluate(() => {
                const stage = document.querySelector('.map3d-stage');
                const container = document.querySelector('.map-container.is-mint-land-view');
                const pinsLayer = document.querySelector('[data-testid="map3d-floating-pins-layer"]');
                const artLayer = document.querySelector('[data-testid="map3d-floating-artwork-layer"]');
                const hasLitLand = Boolean(container?.classList?.contains('has-mint-lit-land'));
                const samplePin = hasLitLand
                  ? pinsLayer?.querySelector('.map3d-owned-action-pin:not(.is-mint-lit)')
                  : pinsLayer;
                const sampleArt = hasLitLand
                  ? artLayer?.querySelector('.map3d-sculpture-marker:not(.is-mint-lit)')
                  : artLayer;
                return {
                  mintMode: stage?.getAttribute('data-mint-land-mode') || '',
                  otherOpacityAttr: stage?.getAttribute('data-other-lands-opacity') || '',
                  hasLitLand,
                  pinsOpacity: samplePin ? Number(window.getComputedStyle(samplePin).opacity) : -1,
                  artOpacity: sampleArt ? Number(window.getComputedStyle(sampleArt).opacity) : -1
                };
              });
              assert.equal(mintDimState.mintMode, 'on', `${vp.label}: Mint Land mode should activate`);
              assert.equal(mintDimState.otherOpacityAttr, '0.25', `${vp.label}: other lands opacity attribute should be 0.25`);
              assert.ok(
                Math.abs(mintDimState.pinsOpacity - 0.25) < 0.02,
                `${vp.label}: floating land labels should be 0.25 opacity (75% transparent), got ${mintDimState.pinsOpacity}`
              );
              if (!mintDimState.hasLitLand || mintDimState.artOpacity >= 0) {
                assert.ok(
                  Math.abs(mintDimState.artOpacity - 0.25) < 0.02,
                  `${vp.label}: floating artwork labels should be 0.25 opacity (75% transparent), got ${mintDimState.artOpacity}`
                );
              }
              // Audit EVERY InfoTip inside DesktopLandBuilderPanel ("On-Map 3D Controls", "3D Land Limits & Rules",
              // "Shape Controls", "Proportional Scale", "Rotate Plot", "3D Height & Volume", "Share & Export Minted Lands")
              await auditAllInfoTipsInScope(page, '.desktop-nearby-panel', `${vp.label}: Mint Land Sidebar`);
              const addSquareBtn = page.getByRole('button', { name: /\+ Add Square/i }).first();
              if (await addSquareBtn.isVisible().catch(() => false)) {
                await addSquareBtn.click({ force: true });
                await page.waitForTimeout(160);
                const manualToggle = page
                  .locator('.land-builder-panel button')
                  .filter({ hasText: /Manual Sliders|Adjust Size/i })
                  .first();
                if (await manualToggle.isVisible().catch(() => false)) {
                  await manualToggle.click({ force: true });
                  await page.waitForTimeout(100);
                }
                await auditAllInfoTipsInScope(
                  page,
                  '.desktop-nearby-panel',
                  `${vp.label}: Mint Land Sidebar (With Draft)`
                );
              }

              // Exit Mint Land -> verify labels restore back to full opacity (1.0)
              const listBtn = page.getByRole('button', { name: /List/i }).first();
              await listBtn.click();
              await page.locator('.map3d-stage[data-mint-land-mode="off"]').waitFor({ timeout: 5000 });
              await page.waitForTimeout(180);
              const restoredState = await page.evaluate(() => {
                const pinsLayer = document.querySelector('[data-testid="map3d-floating-pins-layer"]');
                const artLayer = document.querySelector('[data-testid="map3d-floating-artwork-layer"]');
                return {
                  pinsOpacity: pinsLayer ? Number(window.getComputedStyle(pinsLayer).opacity) : -1,
                  artOpacity: artLayer ? Number(window.getComputedStyle(artLayer).opacity) : -1
                };
              });
              assert.ok(
                Math.abs(restoredState.pinsOpacity - 1) < 0.02,
                `${vp.label}: floating land labels should restore to 1.0 opacity after exiting Mint Land, got ${restoredState.pinsOpacity}`
              );
              assert.ok(
                Math.abs(restoredState.artOpacity - 1) < 0.02,
                `${vp.label}: floating artwork labels should restore to 1.0 opacity after exiting Mint Land, got ${restoredState.artOpacity}`
              );

              // Confirm explorer map's focused land label pill stays expanded (never collapses to 0x0)
              const explorerPillMetrics = await page.evaluate(() => {
                const pills = [...document.querySelectorAll('.map3d-land-label-pill')].filter((el) => {
                  const st = window.getComputedStyle(el);
                  return st.display !== 'none' && st.visibility !== 'hidden';
                });
                if (!pills.length) return { count: 0, minW: 0, minH: 0 };
                return {
                  count: pills.length,
                  minW: Math.round(Math.min(...pills.map((p) => p.getBoundingClientRect().width))),
                  minH: Math.round(Math.min(...pills.map((p) => p.getBoundingClientRect().height)))
                };
              });
              if (explorerPillMetrics.count > 0) {
                assert.ok(
                  explorerPillMetrics.minW >= 32 && explorerPillMetrics.minH >= 18,
                  `${vp.label}: explorer map3d-land-label-pill collapsed (${explorerPillMetrics.minW}x${explorerPillMetrics.minH}px)`
                );
              }

              // Open Masonry Gallery in desktop sidebar and assert NO card collapses to thin horizontal slivers (height >= 120px)
              const galleryBtn = page
                .locator('.desktop-nearby-panel')
                .getByRole('button', { name: /Gallery/i })
                .first();
              if (await galleryBtn.isVisible().catch(() => false)) {
                await galleryBtn.click();
                await page.locator('[data-testid="desktop-gallery-grid"]').waitFor({ timeout: 6000 });
                await page.locator('[data-gallery-item="true"]').first().waitFor({ timeout: 6000 });
                await page.waitForTimeout(160);
                const galMetrics = await page.evaluate(() => {
                  const grid = document.querySelector('[data-testid="desktop-gallery-grid"]');
                  const cards = [...document.querySelectorAll('[data-gallery-item="true"]')];
                  return {
                    layout: grid?.getAttribute('data-gallery-layout') || '',
                    count: cards.length,
                    minHeight: cards.length
                      ? Math.round(Math.min(...cards.map((c) => c.getBoundingClientRect().height)))
                      : 0,
                    minWidth: cards.length
                      ? Math.round(Math.min(...cards.map((c) => c.getBoundingClientRect().width)))
                      : 0,
                    overflowX: grid ? grid.scrollWidth - grid.clientWidth : 0
                  };
                });
                assert.equal(galMetrics.layout, 'masonry');
                assert.ok(galMetrics.count >= 1, `${vp.label}: expected >=1 gallery item`);
                assert.ok(
                  galMetrics.minHeight >= 120,
                  `${vp.label}: gallery card collapsed vertically (minHeight=${galMetrics.minHeight}px)`
                );
                assert.ok(
                  galMetrics.minWidth >= 80,
                  `${vp.label}: gallery card collapsed horizontally (minWidth=${galMetrics.minWidth}px)`
                );
                assert.ok(
                  galMetrics.overflowX <= 3,
                  `${vp.label}: gallery horizontal overflow=${galMetrics.overflowX}px`
                );
              }
            }
          }

          // 3) Open seeded Land Archive (?archive=1) and audit containment
          await gotoAndWaitVisible(page, `${baseUrl}/?archive=1`, '.modal-card', {
            label: `${vp.label}: LandArchiveModal`,
            timeoutMs: 18000,
            waitForSplash: false
          });
          await auditViewportContainment(page, `${vp.label}: LandArchiveModal`);
          await auditAllInfoTipsInScope(page, '.modal-card', `${vp.label}: LandArchiveModal`);

          // 4) Open seeded SculptureModal (?sculpture=...) and audit containment + InfoTips + Mobile clean 3D HUD
          if (seededSculptureId) {
            await gotoAndWaitVisible(
              page,
              `${baseUrl}/?sculpture=${encodeURIComponent(seededSculptureId)}`,
              '[data-testid="sculpture-modal"]',
              {
                label: `${vp.label}: SculptureModal`,
                timeoutMs: 18000,
                waitForSplash: false
              }
            );
            await page.locator('[data-testid="viewer-ghost-siblings-bar"]').waitFor({ timeout: 15000 });
            await auditViewportContainment(page, `${vp.label}: SculptureModal`);
            await auditAllInfoTipsInScope(page, '.modal-card', `${vp.label}: SculptureModal`);

            const isMobileWidth = vp.width <= 768;
            if (isMobileWidth) {
              assert.equal(
                await page.locator('[data-testid="sculpture-viewer-corner-tl"]').isVisible().catch(() => false),
                false,
                `${vp.label}: top-left icons/badges should be hidden in mobile model details 3D view`
              );
              assert.equal(
                await page.locator('[data-testid="sculpture-viewer-corner-tr"]').isVisible().catch(() => false),
                false,
                `${vp.label}: top-right icons/badges should be hidden in mobile model details 3D view`
              );
              assert.equal(
                await page.locator('[data-testid="sculpture-camera-controls"]').isVisible().catch(() => false),
                false,
                `${vp.label}: camera/bounds/gizmo buttons should be hidden in mobile model details 3D view`
              );
              assert.equal(
                await page.locator('[data-testid="sculpture-gizmo-hud"]').isVisible().catch(() => false),
                false,
                `${vp.label}: gizmo HUD legend should be hidden in mobile model details 3D view`
              );
              assert.equal(
                await page.locator('[data-testid="viewer-ghost-siblings-bar"]').isVisible(),
                true,
                `${vp.label}: ghost icons bar must stay visible in mobile model details 3D view`
              );
              assert.equal(
                await page.locator('[data-testid="viewer-art-callout-svg"]').isVisible().catch(() => false),
                false,
                `${vp.label}: mobile clean HUD should keep 3D viewer clear of extra art callout overlays`
              );
            } else {
              assert.equal(
                await page.locator('[data-testid="sculpture-viewer-corner-tl"]').isVisible(),
                true,
                `${vp.label}: desktop model details should keep top-left telemetry`
              );
              assert.equal(
                await page.locator('[data-testid="sculpture-viewer-corner-tr"]').isVisible(),
                true,
                `${vp.label}: desktop model details should keep top-right stats`
              );
              assert.equal(
                await page.locator('[data-testid="sculpture-camera-controls"]').isVisible(),
                true,
                `${vp.label}: desktop model details should keep camera buttons`
              );
              assert.equal(
                await page.locator('[data-testid="viewer-ghost-siblings-bar"]').isVisible(),
                true,
                `${vp.label}: desktop model details should keep ghost icons bar`
              );
              assert.equal(
                await page.locator('[data-testid="viewer-art-callout-svg"]').isVisible(),
                true,
                `${vp.label}: desktop model details must render leader line pointing to art on the land`
              );
              assert.equal(
                await page.locator('[data-testid="viewer-art-callout-label"]').isVisible(),
                true,
                `${vp.label}: desktop model details must render label pointing to art on the land`
              );
              const calloutInsideViewer = await page.evaluate(() => {
                const viewer = document.querySelector('[data-testid="sculpture-viewer-3d"]');
                const pill = document.querySelector('[data-testid="viewer-art-callout-label"]');
                if (!viewer || !pill) return false;
                const vr = viewer.getBoundingClientRect();
                const pr = pill.getBoundingClientRect();
                return (
                  pr.left >= vr.left - 2 &&
                  pr.right <= vr.right + 2 &&
                  pr.top >= vr.top - 2 &&
                  pr.bottom <= vr.bottom + 2
                );
              });
              assert.equal(
                calloutInsideViewer,
                true,
                `${vp.label}: artwork callout pill must stay cleanly inside 3D viewer bounds`
              );
            }
          }

          // 5) Open seeded Plot / Land Visit (?parcel=...) and verify solo (+) pin visibility & zero stem gap
          if (seededParcelId) {
            await gotoAndWaitVisible(
              page,
              `${baseUrl}/?parcel=${encodeURIComponent(seededParcelId)}`,
              '.plot-iso-land-label-stack.is-solo-plus-pin [data-testid="plot-land-label-owner-add-btn"]',
              {
                label: `${vp.label}: PlotVisitView solo (+) pin`,
                timeoutMs: 18000,
                waitForSplash: false
              }
            );
            await page
              .waitForFunction(
                () => {
                  const stack = document.querySelector('.plot-iso-land-label-stack.is-solo-plus-pin');
                  if (!stack) return false;
                  const svgLine = stack
                    .closest('.mobile-iso-map-root, .mobile-parcel-map-stage, .plot-visit-stage, .plot-iso-stage')
                    ?.querySelector('[data-testid="plot-land-leader-line"]');
                  if (svgLine) {
                    const lr = svgLine.getBoundingClientRect();
                    return lr.height > 2;
                  }
                  return Boolean(stack.dataset.leaderFromX && stack.dataset.leaderFromY);
                },
                { timeout: 6000 }
              )
              .catch(() => {});
            await auditViewportContainment(page, `${vp.label}: PlotVisitView`);

            const pinMetrics = await page.evaluate(() => {
              const stack = document.querySelector('.plot-iso-land-label-stack.is-solo-plus-pin');
              const pill = stack?.querySelector('.plot-iso-land-label-pill');
              const btn = stack?.querySelector('[data-testid="plot-land-label-owner-add-btn"]');
              if (!stack || !btn) return null;
              const sr = stack.getBoundingClientRect();
              const br = btn.getBoundingClientRect();
              const btnStyle = window.getComputedStyle(btn);
              const pillDisplay = pill ? window.getComputedStyle(pill).display : 'none';
              const mapRoot =
                stack.closest('.mobile-iso-map-root') ||
                stack.closest('.mobile-parcel-map-stage') ||
                stack.parentElement;
              const rr = mapRoot ? mapRoot.getBoundingClientRect() : null;
              const svgLine = mapRoot?.querySelector('[data-testid="plot-land-leader-line"]') || null;
              if (svgLine) {
                const lr = svgLine.getBoundingClientRect();
                const svgEl = svgLine.ownerSVGElement;
                let topX = (lr.left + lr.right) / 2;
                let topY = lr.top;
                if (svgEl && typeof svgEl.getScreenCTM === 'function') {
                  const ctm = svgEl.getScreenCTM();
                  const pt = svgEl.createSVGPoint();
                  pt.x = Number(svgLine.getAttribute('x1') || 0);
                  pt.y = Number(svgLine.getAttribute('y1') || 0);
                  if (ctm) {
                    const screenPt = pt.matrixTransform(ctm);
                    topX = screenPt.x;
                    topY = screenPt.y;
                  }
                }
                return {
                  mode: 'svg',
                  soloAttr: stack.getAttribute('data-solo-plus-pin'),
                  pillDisplay,
                  btnPosition: btnStyle.position,
                  stackW: sr.width,
                  stackH: sr.height,
                  btnLeft: br.left,
                  btnRight: br.right,
                  btnTop: br.top,
                  btnBottom: br.bottom,
                  btnW: br.width,
                  btnH: br.height,
                  lineLen: lr.height,
                  fromX: topX,
                  fromY: topY,
                  edgeY: br.bottom,
                  placement: topY <= br.top + br.height * 0.4 ? 'south' : 'north'
                };
              }
              if (rr && stack.dataset.leaderFromX && stack.dataset.leaderFromY) {
                return {
                  mode: 'canvas',
                  soloAttr: stack.getAttribute('data-solo-plus-pin'),
                  pillDisplay,
                  btnPosition: btnStyle.position,
                  stackW: sr.width,
                  stackH: sr.height,
                  btnLeft: br.left,
                  btnRight: br.right,
                  btnTop: br.top,
                  btnBottom: br.bottom,
                  btnW: br.width,
                  btnH: br.height,
                  lineLen: 10,
                  fromX: rr.left + Number(stack.dataset.leaderFromX),
                  fromY: rr.top + Number(stack.dataset.leaderFromY),
                  edgeY: rr.top + Number(stack.dataset.leaderEdgeY),
                  placement: stack.dataset.leaderPlacement || 'north'
                };
              }
              return {
                mode: 'none',
                soloAttr: stack.getAttribute('data-solo-plus-pin'),
                pillDisplay,
                btnPosition: btnStyle.position,
                stackW: sr.width,
                stackH: sr.height,
                btnW: br.width,
                btnH: br.height
              };
            });

            assert.ok(pinMetrics, `${vp.label}: expected solo (+) land pin inside PlotVisitView`);
            assert.equal(pinMetrics.soloAttr, 'true');
            assert.equal(
              pinMetrics.pillDisplay,
              'none',
              `${vp.label}: duplicate floating land label pill should be hidden in solo (+) Land view`
            );
            assert.equal(
              pinMetrics.btnPosition,
              'relative',
              `${vp.label}: solo (+) button must sit in-flow (position: relative), got ${pinMetrics.btnPosition}`
            );
            assert.ok(
              pinMetrics.btnW >= 28 && pinMetrics.btnH >= 28,
              `${vp.label}: solo (+) button collapsed (${pinMetrics.btnW}x${pinMetrics.btnH}px)`
            );
            assert.ok(
              pinMetrics.mode === 'svg' || pinMetrics.mode === 'canvas',
              `${vp.label}: expected rendered land leader stem (mode=${pinMetrics.mode})`
            );
            const btnCenterX = (pinMetrics.btnLeft + pinMetrics.btnRight) / 2;
            const dx = Math.abs(btnCenterX - pinMetrics.fromX);
            assert.ok(
              dx <= 2.5,
              `${vp.label}: solo (+) pin horizontally offset from leader stem by ${dx.toFixed(1)}px (${pinMetrics.mode})`
            );
            assert.ok(
              pinMetrics.fromY >= pinMetrics.btnTop - 2 && pinMetrics.fromY <= pinMetrics.btnBottom + 2,
              `${vp.label}: gap between solo (+) pin [${pinMetrics.btnTop.toFixed(1)}..${pinMetrics.btnBottom.toFixed(1)}] and leader stem start y=${pinMetrics.fromY.toFixed(1)} (${pinMetrics.mode})`
            );
          }
        } finally {
          await context.close();
        }
      });
    }
  }
);
