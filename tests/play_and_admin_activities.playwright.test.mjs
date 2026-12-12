/* global document, window */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { chromium } from 'playwright-core';
import { PLAY_DEMO_SPECS } from '../shared/activityDemoSpecs.mjs';
import { CUSTOM_LEVEL_EXAMPLE } from '../shared/activityGuideDoc.mjs';
import { createActivityOrPropose } from '../shared/activityBuilderService.mjs';
import {
  adminCancelPreapprovalProposals,
  getAdminActivityAnalytics,
  getAdminLandActivityDetail,
  listAdminPreapprovalProposals
} from '../shared/adminActivityAnalytics.mjs';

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
const hasDist =
  fs.existsSync(path.join(ROOT, 'dist', 'index.html')) &&
  fs.existsSync(path.join(ROOT, 'dist', 'admin', 'index.html'));
const requireInCi = process.env.CI_REQUIRE_PLAYWRIGHT_OVERFLOW === '1';

if (requireInCi && (!hasChrome || !hasDist)) {
  throw new Error(
    `Playwright /play & Admin E2E requires Chrome and built dist/: hasChrome=${hasChrome}, hasDist=${hasDist}`
  );
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth + 3,
    `[${label}] horizontal overflow: scrollWidth=${overflow.scrollWidth} > innerWidth=${overflow.innerWidth}`
  );
}

describe(
  '/play Hub, All 8 Live Demos, /play/guide & Admin Activities Tab E2E (Headless Chrome)',
  { skip: !hasChrome || !hasDist },
  () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-play-admin-e2e-'));
    let srv;
    let baseUrl = '';
    let browser;
    let seededParcelId = '';

    before(async () => {
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'play-admin.sqlite');
      process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
      process.env.PINATA_JWT = '';
      process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
      process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

      const { createAppServer } = await import('../server/index.mjs');
      const { app, server, chatDb } = createAppServer();

      // Mount read-only test harness Admin v2 routes backed by real adminActivityAnalytics against SQLite
      app.get('/api/admin/v2/me', (_req, res) => {
        res.json({
          ok: true,
          user: { id: 'admin-e2e', email: 'admin@spray.land', name: 'E2E Admin' },
          roles: ['super_admin'],
          permissions: ['admin:overview:read', 'admin:lands:read', 'admin:users:read', 'admin:audit:read'],
          security: { cfAccessVerified: true, stepUpActive: true, stepUpRemainingSec: 900 }
        });
      });
      app.get('/api/admin/v2/overview', (_req, res) => {
        res.json({ ok: true, totals: {}, recentAlerts: [] });
      });
      app.get('/api/admin/v2/activities/analytics', async (req, res) => {
        try {
          const out = await getAdminActivityAnalytics(chatDb, {
            query: String(req.query.q || ''),
            feature: String(req.query.feature || 'all'),
            templateId: String(req.query.templateId || 'all'),
            creatorRole: String(req.query.creatorRole || 'all'),
            sinceHours: Number(req.query.sinceHours || 168),
            limit: Number(req.query.limit || 60),
            offset: Number(req.query.offset || 0)
          });
          res.json(out);
        } catch (err) {
          res.status(500).json({ error: err?.message || 'Analytics error' });
        }
      });
      app.get('/api/admin/v2/activities/lands/:parcelId', async (req, res) => {
        try {
          const out = await getAdminLandActivityDetail(chatDb, req.params.parcelId);
          res.json(out);
        } catch (err) {
          res.status(404).json({ error: err?.message || 'Land not found' });
        }
      });
      app.get('/api/admin/v2/activities/preapprovals', async (req, res) => {
        try {
          const out = await listAdminPreapprovalProposals(chatDb, {
            query: String(req.query.q || ''),
            parcelId: String(req.query.parcelId || ''),
            staleHours: Number(req.query.staleHours || 0),
            expiredOnly: req.query.expiredOnly === '1',
            limit: Number(req.query.limit || 100)
          });
          res.json(out);
        } catch (err) {
          res.status(500).json({ error: err?.message || 'Preapproval list error' });
        }
      });
      app.post('/api/admin/v2/activities/preapprovals/cancel', express.json(), async (req, res) => {
        try {
          const out = await adminCancelPreapprovalProposals(chatDb, {
            proposalIds: Array.isArray(req.body?.proposalIds) ? req.body.proposalIds : [],
            staleOlderThanHours: Number(req.body?.staleOlderThanHours || 0),
            includeExpiredOnly: Boolean(req.body?.includeExpiredOnly),
            reason: String(req.body?.reason || ''),
            actorSub: 'admin-e2e'
          });
          res.json({ ok: true, ...out });
        } catch (err) {
          res.status(400).json({ error: err?.message || 'Preapproval cancel error' });
        }
      });

      app.use(express.static(path.join(ROOT, 'dist')));
      app.get(/^\/play(\/.*)?$/, (_req, res) => {
        res.sendFile(path.join(ROOT, 'dist', 'index.html'));
      });
      app.get(/^\/admin(\/.*)?$/, (_req, res) => {
        res.sendFile(path.join(ROOT, 'dist', 'admin', 'index.html'));
      });

      srv = server;
      await new Promise((resolve) => {
        srv.listen(0, '127.0.0.1', () => {
          baseUrl = `http://127.0.0.1:${srv.address().port}`;
          resolve();
        });
      });

      // Seed a realistic Land + sculpture + custom 2-stage activity so Admin Activities tab has live rows
      const loginRes = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'playadmin@spray.land', name: 'Play Admin Seed' } })
      }).then((r) => r.json());
      const authToken = loginRes.token;
      const seededUser = loginRes.user;

      const pubRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile'
        },
        body: JSON.stringify({
          title: 'Plaza Beacon',
          description: 'Seeded voxel sculpture with exact persisted 3D bounding box.',
          termsAccepted: true,
          location: { lat: 39.7285, lng: -121.8375, altitude: 60, accuracy: 4 },
          proofOfLocation: {
            cameraFrames: 6,
            gpsSamples: [
              { lat: 39.7285, lng: -121.8375, t: Date.now() - 3000 },
              { lat: 39.72851, lng: -121.83751, t: Date.now() - 500 }
            ],
            frameHashes: ['p1', 'p2', 'p3', 'p4'],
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
            { x: 0.6, y: 0, z: 0, color: '#ffd166', material: 'matte' },
            { x: 0, y: 1.2, z: 0.4, color: '#ff3e7f', material: 'glass' }
          ]
        })
      }).then((r) => r.json());
      const seededSculptureId = pubRes?.sculpture?.id || '';
      seededParcelId = pubRes?.sculpture?.parcelId || '';
      assert.ok(seededParcelId && seededSculptureId, 'Failed to seed Land & sculpture for E2E');

      const customDef = JSON.parse(
        JSON.stringify(CUSTOM_LEVEL_EXAMPLE).replaceAll('SCULPTURE_ID_FROM_PREFLIGHT', seededSculptureId)
      );
      await createActivityOrPropose(chatDb, {
        parcelId: seededParcelId,
        definition: customDef,
        user: {
          id: seededUser.id,
          sub: seededUser.id,
          email: seededUser.email,
          name: seededUser.name,
          walletAddress: seededUser.walletAddress
        }
      });

      // Seed a stale third-party paired-agent pre-approval draft so the Admin Pre-Approval Queue E2E verifies inspect & cancel
      const guestLogin = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email: 'guestpaired@spray.land', name: 'Guest Paired Human' } })
      }).then((r) => r.json());
      const preDraft = await createActivityOrPropose(chatDb, {
        parcelId: seededParcelId,
        definition: {
          title: 'Stale Third-Party Draft',
          category: 'custom',
          triggers: [{ name: 'Hi', triggerType: 'press_tap', actionType: 'notify' }]
        },
        user: {
          id: guestLogin.user.id,
          sub: guestLogin.user.id,
          email: guestLogin.user.email,
          name: guestLogin.user.name,
          walletAddress: guestLogin.user.walletAddress
        },
        isAgentRequest: true,
        pairing: { code: 'GLP-E2E-PRE', agentName: 'GuestScoutBot' }
      });
      if (preDraft?.proposal?.id) {
        const staleIso = new Date(Date.now() - 80 * 3600000).toISOString();
        await chatDb.run('UPDATE proposal_queues SET created_at = ? WHERE id = ?', [staleIso, preDraft.proposal.id]);
      }

      browser = await chromium.launch({
        executablePath: CHROME_PATH,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
      });
    });

    after(async () => {
      await browser?.close().catch(() => {});
      await new Promise((resolve) => srv?.close(() => resolve()) ?? resolve());
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // SQLite WAL/SHM handles may release slightly after server close on Windows
      }
    });

    for (const vp of [
      { label: 'Desktop-1280', width: 1280, height: 800 },
      { label: 'Mobile-390', width: 390, height: 844 }
    ]) {
      test(`${vp.label}: /play hub, all 8 live demos & /play/guide render cleanly without overflow or errors`, async () => {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        const page = await context.newPage();
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));

        try {
          // 1. /play hub shows all 8 cards + guide button
          await page.goto(`${baseUrl}/play`, { waitUntil: 'domcontentloaded' });
          await page.locator('[data-testid="play-hub-page"]').waitFor({ state: 'visible', timeout: 15000 });
          await page.locator('[data-testid="play-nav-guide-btn"]').waitFor({ state: 'visible', timeout: 5000 });
          for (const spec of PLAY_DEMO_SPECS) {
            await page.locator(`[data-testid="play-hub-card-${spec.slug}"]`).waitFor({ state: 'visible', timeout: 5000 });
          }
          await assertNoHorizontalOverflow(page, `${vp.label} /play`);

          // 2. /play/guide via button click + audience filter toggles
          await page.locator('[data-testid="play-nav-guide-btn"]').click();
          await page.locator('[data-testid="play-guide-page"]').waitFor({ state: 'visible', timeout: 10000 });
          await page.locator('[data-testid="copy-guide-md-btn"]').waitFor({ state: 'visible', timeout: 5000 });
          await assertNoHorizontalOverflow(page, `${vp.label} /play/guide`);

          await page.getByRole('button', { name: /Human Guide/i }).click();
          await page.locator('#human-workflow').waitFor({ state: 'visible', timeout: 3000 });
          assert.equal(await page.locator('#agent-workflow').count(), 0);

          await page.getByRole('button', { name: /AI Agent Guide/i }).click();
          await page.locator('#agent-workflow').waitFor({ state: 'visible', timeout: 3000 });
          assert.equal(await page.locator('#human-workflow').count(), 0);

          await page.getByRole('button', { name: /^Everyone$/i }).click();
          await page.locator('#human-workflow').waitFor({ state: 'visible', timeout: 3000 });
          await page.locator('#agent-workflow').waitFor({ state: 'visible', timeout: 3000 });

          // Confirm raw /activities-guide.md serves clean markdown
          const mdRes = await fetch(`${baseUrl}/activities-guide.md`);
          assert.equal(mdRes.status, 200);
          const mdBody = await mdRes.text();
          assert.match(mdBody, /inspect_land_activity_space/);
          assert.match(mdBody, /awaiting_human_preapproval/);

          // 3. Visit all 8 live interactive demos & verify zero "Coming Soon" placeholders or crashes
          for (const spec of PLAY_DEMO_SPECS) {
            await page.goto(`${baseUrl}/play/${spec.slug}`, { waitUntil: 'domcontentloaded' });
            await page.locator(`[data-testid="play-detail-${spec.slug}"]`).waitFor({ state: 'visible', timeout: 10000 });
            const h1Text = await page.locator('h1').first().textContent();
            assert.ok(
              h1Text && h1Text.toLowerCase().includes(spec.title.toLowerCase().slice(0, 10)),
              `${vp.label} /play/${spec.slug}: unexpected heading "${h1Text}"`
            );
            const comingSoonCount = await page.getByText(/Coming Soon/i).count();
            assert.equal(comingSoonCount, 0, `${vp.label} /play/${spec.slug} must be a live interactive demo`);
            await assertNoHorizontalOverflow(page, `${vp.label} /play/${spec.slug}`);
          }

          assert.deepEqual(pageErrors, [], `${vp.label} uncaught page errors: ${pageErrors.join(' | ')}`);
        } finally {
          await context.close();
        }
      });
    }

    test('Desktop-1280: Admin Portal Activities & Features tab renders KPIs, subtabs & Land inspect drawer', async () => {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (err) => pageErrors.push(err?.message || String(err)));

      try {
        await page.goto(`${baseUrl}/admin/index.html`, { waitUntil: 'domcontentloaded' });
        const navBtn = page.getByRole('button', { name: /Activities & Features/i });
        await navBtn.waitFor({ state: 'visible', timeout: 15000 });
        await navBtn.click();

        const tabRoot = page.locator('[data-testid="admin-activities-tab"]');
        await tabRoot.waitFor({ state: 'visible', timeout: 10000 });

        // Wait for seeded Land row to appear
        await tabRoot.getByText(seededParcelId).first().waitFor({ state: 'visible', timeout: 10000 });
        await assertNoHorizontalOverflow(page, 'Admin Activities Tab - Lands');

        // Open inline Land inspect drawer and verify activities, checkpoint groups & abbreviated explorer link
        await tabRoot.getByRole('button', { name: /^Inspect$/i }).first().click();
        await tabRoot.locator('[data-testid="admin-land-activity-detail"]').waitFor({ state: 'visible', timeout: 10000 });
        await tabRoot.getByText(/Courtyard Relic Gauntlet/i).waitFor({ state: 'visible', timeout: 10000 });
        const explorerLink = tabRoot.locator('a[href^="https://explorer.testnet.chain.robinhood.com/address/"]').first();
        await explorerLink.waitFor({ state: 'visible', timeout: 5000 });
        const addrText = (await explorerLink.textContent())?.trim() || '';
        assert.match(addrText, /^0x[0-9a-fA-F]\.\.\.[0-9a-fA-F]{4}$/, `Unexpected address format "${addrText}"`);

        // Switch across all remaining subtabs
        await tabRoot.getByRole('button', { name: /Features, Templates & Queues/i }).click();
        await tabRoot.getByText(/Starter Templates vs\. Custom Levels/i).waitFor({ state: 'visible', timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'Admin Activities Tab - Breakdown');

        // Inspect & clear stale awaiting_human_preapproval draft in Pre-Approval Queue subtab
        await tabRoot.getByRole('button', { name: /Pre-Approval Queue/i }).click();
        const preSec = tabRoot.locator('[data-testid="admin-preapproval-queue-section"]');
        await preSec.waitFor({ state: 'visible', timeout: 5000 });
        await preSec.getByText(/Stale Third-Party Draft/i).waitFor({ state: 'visible', timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'Admin Activities Tab - Pre-Approval Queue');
        await preSec.getByRole('button', { name: /Cancel/i }).first().click();
        await preSec.getByText(/No awaiting_human_preapproval drafts/i).waitFor({ state: 'visible', timeout: 5000 });

        await tabRoot.getByRole('button', { name: /\/play Demo Funnel/i }).click();
        await tabRoot.getByText(/land-circuit-run/i).waitFor({ state: 'visible', timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'Admin Activities Tab - Funnel');

        await tabRoot.getByRole('button', { name: /Feature Events/i }).click();
        await tabRoot.getByText(/activity_created/i).first().waitFor({ state: 'visible', timeout: 5000 });
        await assertNoHorizontalOverflow(page, 'Admin Activities Tab - Events');

        assert.deepEqual(pageErrors, [], `Admin Activities uncaught page errors: ${pageErrors.join(' | ')}`);
      } finally {
        await context.close();
      }
    });
  }
);
