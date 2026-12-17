import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  AUTO_RESUME_SAFETY_BUFFER_MS,
  MAX_AUTO_RESUME_COOLDOWN_SEC,
  MAX_CONSECUTIVE_AUTO_MINT_RETRIES,
  computeAutoResumeDelayMs,
  createBatchPacingCooldownPayload,
  shouldAutoResumeMintCooldown
} from '../client/src/utils/landClaimErrors.js';
import { enforceAbuseGuard } from '../shared/abuseGuard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  return {
    sqlite,
    db: {
      get: async (sql, params = []) => sqlite.prepare(sql).get(...params) ?? null,
      all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
      run: async (sql, params = []) => {
        const r = sqlite.prepare(sql).run(...params);
        return { changes: Number(r.changes), meta: { changes: Number(r.changes) } };
      }
    }
  };
}

describe('Batch mint cooldown auto-resume policy helpers', () => {
  test('shouldAutoResumeMintCooldown permits short anti-spam cooldowns and blocks hard stops', () => {
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'ABUSE_COOLDOWN', retryAfterSec: 5 },
        { remainingDrafts: 3 }
      ),
      true
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'BATCH_PACING', retryAfterSec: 5, autoResume: true },
        { remainingDrafts: 2 }
      ),
      true
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'RATE_LIMITED', retryAfterSec: MAX_AUTO_RESUME_COOLDOWN_SEC },
        { remainingDrafts: 1 }
      ),
      true
    );

    // Blocked cases
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'ABUSE_COOLDOWN', retryAfterSec: 86400 },
        { remainingDrafts: 3 }
      ),
      false
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'DUPLICATE_CONTENT', retryAfterSec: 15 },
        { remainingDrafts: 3 }
      ),
      false
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'ABUSE_COOLING_BOX', retryAfterSec: 30 },
        { remainingDrafts: 3 }
      ),
      false
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'ABUSE_COOLDOWN', retryAfterSec: 5, autoResume: false },
        { remainingDrafts: 3 }
      ),
      false
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'ABUSE_COOLDOWN', retryAfterSec: 5 },
        { remainingDrafts: 0 }
      ),
      false
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'rate_limit', code: 'ABUSE_COOLDOWN', retryAfterSec: 5 },
        { remainingDrafts: 3, consecutiveRetries: MAX_CONSECUTIVE_AUTO_MINT_RETRIES }
      ),
      false
    );
    assert.equal(
      shouldAutoResumeMintCooldown(
        { kind: 'starter_limit', code: 'STARTER_FREE_LAND_LIMIT_REACHED', retryAfterSec: 5 },
        { remainingDrafts: 3 }
      ),
      false
    );
  });

  test('computeAutoResumeDelayMs adds progressive safety buffer past integer seconds', () => {
    assert.equal(computeAutoResumeDelayMs(0), 0);
    assert.equal(computeAutoResumeDelayMs(5, 0), 5000 + AUTO_RESUME_SAFETY_BUFFER_MS);
    assert.equal(computeAutoResumeDelayMs(5, 1), 5800);
    assert.equal(computeAutoResumeDelayMs(5, 2), 6500);
  });

  test('createBatchPacingCooldownPayload preserves live slot counts and queued counts', () => {
    const payload = createBatchPacingCooldownPayload({
      spacingSec: 5,
      mintedCount: 1,
      totalCount: 4,
      mintStatus: { usedSlots: 8, maxSlots: 21, remainingSlots: 13 },
      nowMs: 1_700_000_000_000
    });
    assert.equal(payload.kind, 'rate_limit');
    assert.equal(payload.code, 'BATCH_PACING');
    assert.equal(payload.autoResume, true);
    assert.equal(payload.retryAfterSec, 5);
    assert.equal(payload.mintedCount, 1);
    assert.equal(payload.totalCount, 4);
    assert.equal(payload.remainingDrafts, 3);
    assert.equal(payload.usedSlots, 8);
    assert.equal(payload.maxSlots, 21);
    assert.equal(payload.remainingSlots, 13);
    assert.match(payload.message, /Please wait 5s between new Land creation actions/i);
  });

  test('enforceAbuseGuard exposes minSpacingSec=5 for land_create in strict mode and 0 in non-strict mode', async () => {
    const { sqlite, db } = createMemoryDb();
    try {
      const user = { id: 'u-batch-spacing', username: 'batchcreator', createdAt: new Date(Date.now() - 86400 * 3 * 1000).toISOString() };
      const strictRes = await enforceAbuseGuard(db, {
        scope: 'land_create',
        user,
        strict: true,
        duplicatePayload: ['CRISSY TIME', '37.804', '-122.464']
      });
      assert.equal(strictRes.allowed, true);
      assert.equal(strictRes.minSpacingSec, 5);

      const nonStrictRes = await enforceAbuseGuard(db, {
        scope: 'land_create',
        user: { id: 'u-batch-nonstrict', username: 'devcreator' },
        strict: false,
        duplicatePayload: ['DEV LAND', '37.805', '-122.465']
      });
      assert.equal(nonStrictRes.allowed, true);
      assert.equal(nonStrictRes.minSpacingSec, 0);
    } finally {
      sqlite.close();
    }
  });
});

describe('Batch mint live countdown UI & DesktopHub automatic resume (jsdom)', () => {
  let dom;
  let outTmpDir;
  let origFetch;
  let React;
  let RTL;
  let DesktopLandBuilderPanel;
  let DesktopHub;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-batch-auto-mint-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    origFetch = globalThis.fetch;

    const stubCssUrlPlugin = {
      name: 'stub-css-url',
      setup(build) {
        build.onResolve({ filter: /\.css$/ }, () => ({
          path: 'stub.css',
          namespace: 'stub-css'
        }));
        build.onResolve({ filter: /\?url$/ }, () => ({
          path: 'stub-url',
          namespace: 'stub-url'
        }));
        build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
          contents: '',
          loader: 'js'
        }));
        build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
          contents: 'export default "";',
          loader: 'js'
        }));
      }
    };

    const panelOut = path.join(outTmpDir, 'DesktopLandBuilderPanel.mjs');
    const hubOut = path.join(outTmpDir, 'DesktopHub.mjs');
    await Promise.all([
      esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/DesktopLandBuilderPanel.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        plugins: [stubCssUrlPlugin],
        loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: panelOut
      }),
      esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/DesktopHub.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        plugins: [stubCssUrlPlugin],
        loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: hubOut
      })
    ]);

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    const panelMod = await import(pathToFileURL(panelOut).href);
    DesktopLandBuilderPanel = panelMod.default || panelMod.DesktopLandBuilderPanel;
    DesktopHub = (await import(pathToFileURL(hubOut).href)).default;
  });

  after(() => {
    RTL?.cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('DesktopLandBuilderPanel displays live auto-minting countdown & Pause Auto-Mint control', async () => {
    RTL.cleanup();
    let pauseClicks = 0;
    const queuedDrafts = [
      {
        id: 'd-1',
        parcelId: 'GLAND-CRISSY01',
        customName: 'CRISSY LONGING',
        centerLat: 37.8041,
        centerLng: -122.4641,
        widthMeters: 30,
        depthMeters: 20,
        heightMeters: 18,
        rotationDeg: 10,
        valid: true,
        hasOverlap: false
      },
      {
        id: 'd-2',
        parcelId: 'GLAND-CRISSY02',
        customName: 'CRISSY HALLWAY',
        centerLat: 37.8051,
        centerLng: -122.4651,
        widthMeters: 30,
        depthMeters: 20,
        heightMeters: 18,
        rotationDeg: 4,
        valid: true,
        hasOverlap: false
      },
      {
        id: 'd-3',
        parcelId: 'GLAND-CRISSY03',
        customName: 'CRISSY GOLDEN GATE',
        centerLat: 37.8061,
        centerLng: -122.4661,
        widthMeters: 30,
        depthMeters: 20,
        heightMeters: 18,
        rotationDeg: 359,
        valid: true,
        hasOverlap: false
      }
    ];

    const view = RTL.render(
      React.createElement(DesktopLandBuilderPanel, {
        draftParcels: queuedDrafts,
        ownedParcels: [],
        selectedDraftId: 'd-1',
        autoMintQueued: true,
        checkLandNameFn: async () => ({ available: true }),
        onCancelAutoMint: () => {
          pauseClicks += 1;
        },
        mintStatus: { usedSlots: 8, maxSlots: 21, remainingSlots: 13 },
        mintLimitError: createBatchPacingCooldownPayload({
          spacingSec: 5,
          mintedCount: 1,
          totalCount: 4,
          mintStatus: { usedSlots: 8, maxSlots: 21, remainingSlots: 13 },
          nowMs: Date.now()
        }),
        user: { id: 'u-crissy', name: 'Crissy Artist' }
      })
    );

    const card = view.getByTestId('mint-cooldown-notification');
    assert.match(card.textContent, /Auto-Minting Queue — Anti-Spam Cooldown/i);
    assert.match(view.getByTestId('mint-cooldown-timer').textContent, /Auto-minting next in [1-5]s/i);
    assert.match(
      view.getByTestId('mint-cooldown-batch-note').textContent,
      /will auto-mint automatically when the countdown finishes — no need to click/i
    );
    await RTL.waitFor(() => {
      assert.match(
        view.getByTestId('land-batch-auto-countdown').textContent,
        /Auto-minting \(3\) in [1-5]s/i
      );
    });

    RTL.fireEvent.click(view.getByTestId('mint-cooldown-pause-auto-btn'));
    assert.equal(pauseClicks, 1);
    RTL.cleanup();
  });

  test('DesktopHub counts down and auto-mints remaining drafts on reactive 429 cooldown without extra clicks', async () => {
    RTL.cleanup();
    localStorage.removeItem('graffiland_desktop_session_v1');
    const ownerUser = {
      id: 'google:auto-mint-429-user',
      name: 'Batch Minters',
      username: 'batchminter',
      walletAddress: '0x4444444444444444444444444444444444444444'
    };

    const claimedNames = [];
    let attemptCount = 0;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('/api/lands/claim')) {
        attemptCount += 1;
        const body = JSON.parse(String(init?.body || '{}'));
        // 2nd request simulates a 1s anti-spam cooldown 429
        if (attemptCount === 2) {
          const payload = {
            error: 'Please wait 1s between new Land creation actions.',
            code: 'ABUSE_COOLDOWN',
            scope: 'land_create',
            retryAfterSec: 1,
            cooldownLevel: 1
          };
          return {
            ok: false,
            status: 429,
            headers: { get: (k) => (String(k).toLowerCase() === 'retry-after' ? '1' : null) },
            text: async () => JSON.stringify(payload),
            json: async () => payload
          };
        }
        claimedNames.push(body.customName);
        const resBody = {
          parcelId: `GLAND-AUTO${claimedNames.length}`,
          customName: body.customName,
          volume: body.volume,
          gasPaidBy: 'platform-relayer'
        };
        return {
          ok: true,
          status: 201,
          headers: { get: () => null },
          text: async () => JSON.stringify(resBody),
          json: async () => resBody
        };
      }
      if (u.includes('/api/lands/mine')) {
        return {
          ok: true,
          json: async () => ({
            parcelCount: claimedNames.length,
            parcels: claimedNames.map((name, idx) => ({
              parcelId: `GLAND-AUTO${idx + 1}`,
              customName: name
            })),
            mintStatus: { usedSlots: claimedNames.length, maxSlots: 21, remainingSlots: 21 - claimedNames.length }
          })
        };
      }
      if (u.includes('/api/lands/check-name')) return { ok: true, json: async () => ({ available: true }) };
      if (u.includes('/api/mcp/pairings')) return { ok: true, json: async () => ({ mcpActive: false, pairings: [] }) };
      if (u.includes('/api/signatures/pending')) return { ok: true, json: async () => ({ requests: [] }) };
      if (u.includes('/api/notifications')) return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      if (u.includes('/api/sculptures')) return { ok: true, json: async () => ({ sculptures: [] }) };
      if (u.includes('/api/parcels')) return { ok: true, json: async () => ({ parcels: [] }) };
      if (u.includes('/api/quests/nearby')) return { ok: true, json: async () => ({ quests: [] }) };
      if (u.includes('/api/marketplace/listings')) return { ok: true, json: async () => ({ listings: [] }) };
      if (u.includes('/api/agents/leaderboard')) return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const view = RTL.render(
      React.createElement(DesktopHub, {
        config: {},
        user: ownerUser,
        onUserUpdate: () => {},
        onLogout: () => {}
      })
    );

    try {
      await RTL.waitFor(() => {
        assert.ok(view.getAllByRole('button', { name: /Mint Land/i }).length > 0);
      });
      RTL.fireEvent.click(view.getAllByRole('button', { name: /Mint Land/i })[0]);

      // Create & name 2 non-overlapping draft plots
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(1\//)));
      const firstInput = view.getAllByPlaceholderText(/Name this land/i)[0];
      assert.ok(firstInput);
      RTL.fireEvent.change(firstInput, { target: { value: 'CRISSY TIME' } });

      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(2\//)));
      const inputs = view.getAllByPlaceholderText(/Name this land/i);
      assert.equal(inputs.length, 2);
      RTL.fireEvent.change(inputs[1], { target: { value: 'CRISSY LONGING' } });

      // Click Mint All (2) ONCE
      const mintAllBtn = await RTL.waitFor(() =>
        view.getByRole('button', { name: /Mint All \(2\)/i })
      );
      RTL.fireEvent.click(mintAllBtn);

      // Cooldown card enters auto-minting countdown after draft 1 succeeds & draft 2 gets 429
      await RTL.waitFor(
        () => {
          assert.ok(view.getByTestId('mint-cooldown-notification'));
          assert.match(view.getByTestId('mint-cooldown-timer').textContent, /Auto-minting|Resuming auto-mint/i);
        },
        { timeout: 3000 }
      );

      // Without ANY second click, draft 2 auto-mints after the 1s countdown finishes!
      await RTL.waitFor(
        () => {
          assert.deepEqual(claimedNames, ['CRISSY TIME', 'CRISSY LONGING']);
          assert.equal(view.queryByTestId('mint-cooldown-notification'), null);
        },
        { timeout: 5000 }
      );
    } finally {
      view.unmount();
      RTL.cleanup();
    }
  });

  test('DesktopHub proactively paces nextMintSpacingSec and Pause Auto-Mint halts remaining drafts', async () => {
    RTL.cleanup();
    localStorage.removeItem('graffiland_desktop_session_v1');
    const ownerUser = {
      id: 'google:auto-mint-pace-user',
      name: 'Pace Minters',
      username: 'paceminter',
      walletAddress: '0x5555555555555555555555555555555555555555'
    };

    const claimedNames = [];
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('/api/lands/claim')) {
        const body = JSON.parse(String(init?.body || '{}'));
        claimedNames.push(body.customName);
        const resBody = {
          parcelId: `GLAND-PACE${claimedNames.length}`,
          customName: body.customName,
          volume: body.volume,
          gasPaidBy: 'platform-relayer',
          nextMintSpacingSec: 2
        };
        return {
          ok: true,
          status: 201,
          headers: { get: () => null },
          text: async () => JSON.stringify(resBody),
          json: async () => resBody
        };
      }
      if (u.includes('/api/lands/mine')) {
        return {
          ok: true,
          json: async () => ({
            parcelCount: claimedNames.length,
            parcels: [],
            mintStatus: { usedSlots: claimedNames.length, maxSlots: 21, remainingSlots: 21 - claimedNames.length }
          })
        };
      }
      if (u.includes('/api/lands/check-name')) return { ok: true, json: async () => ({ available: true }) };
      if (u.includes('/api/mcp/pairings')) return { ok: true, json: async () => ({ mcpActive: false, pairings: [] }) };
      if (u.includes('/api/signatures/pending')) return { ok: true, json: async () => ({ requests: [] }) };
      if (u.includes('/api/notifications')) return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      if (u.includes('/api/sculptures')) return { ok: true, json: async () => ({ sculptures: [] }) };
      if (u.includes('/api/parcels')) return { ok: true, json: async () => ({ parcels: [] }) };
      if (u.includes('/api/quests/nearby')) return { ok: true, json: async () => ({ quests: [] }) };
      if (u.includes('/api/marketplace/listings')) return { ok: true, json: async () => ({ listings: [] }) };
      if (u.includes('/api/agents/leaderboard')) return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const view = RTL.render(
      React.createElement(DesktopHub, {
        config: {},
        user: ownerUser,
        onUserUpdate: () => {},
        onLogout: () => {}
      })
    );

    try {
      await RTL.waitFor(() => {
        assert.ok(view.getAllByRole('button', { name: /Mint Land/i }).length > 0);
      });
      RTL.fireEvent.click(view.getAllByRole('button', { name: /Mint Land/i })[0]);

      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(1\//)));
      RTL.fireEvent.change(view.getAllByPlaceholderText(/Name this land/i)[0], {
        target: { value: 'PACE ONE' }
      });

      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(2\//)));
      RTL.fireEvent.change(view.getAllByPlaceholderText(/Name this land/i)[1], {
        target: { value: 'PACE TWO' }
      });

      const mintAllBtn = await RTL.waitFor(() =>
        view.getByRole('button', { name: /Mint All \(2\)/i })
      );
      RTL.fireEvent.click(mintAllBtn);

      // Proactive spacing starts countdown right after PACE ONE without hitting any 429
      const pauseBtn = await RTL.waitFor(
        () => view.getByTestId('mint-cooldown-pause-auto-btn'),
        { timeout: 3000 }
      );
      assert.deepEqual(claimedNames, ['PACE ONE']);

      // User clicks Pause Auto-Mint -> stops timer & leaves PACE TWO safely queued
      RTL.fireEvent.click(pauseBtn);
      await RTL.waitFor(() => {
        assert.equal(view.queryByTestId('mint-cooldown-pause-auto-btn'), null);
        assert.match(view.getByTestId('mint-cooldown-notification').textContent, /Minting Paused/i);
      });

      // Wait longer than 2.4s to confirm PACE TWO was NOT auto-minted after pausing
      await new Promise((r) => setTimeout(r, 2600));
      assert.deepEqual(claimedNames, ['PACE ONE']);
    } finally {
      view.unmount();
      RTL.cleanup();
    }
  });
});
