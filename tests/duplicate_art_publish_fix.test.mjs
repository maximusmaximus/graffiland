import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  ABUSE_BUDGETS,
  AbuseGuardError,
  buildPublishArtFingerprint,
  enforceAbuseGuard,
  releaseAbuseGuardOnFailure
} from '../shared/abuseGuard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMemoryDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../worker/migrations/0015_abuse_strikes.sql', import.meta.url), 'utf8'));
  const db = {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) ?? null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
    run: async (sql, params = []) => {
      const r = sqlite.prepare(sql).run(...params);
      return { changes: Number(r.changes), meta: { changes: Number(r.changes) } };
    }
  };
  return { sqlite, db };
}

describe('Duplicate Art Publish False-Positive Prevention & Rollback', () => {
  test('1. releaseAbuseGuardOnFailure clears duplicate hash + spacing timestamp so failed/auto-fit retries succeed immediately, and countdown reports exact remaining seconds', async () => {
    const { sqlite, db } = createMemoryDb();

    try {
      assert.equal(
        ABUSE_BUDGETS.publish.duplicateWindowSec,
        15,
        'publish duplicateWindowSec must match the 15s max wait so users never hit double-15s loops'
      );

      const user = {
        id: 'u-maker-1',
        username: 'maker',
        createdAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString()
      };
      const t0 = 1_750_000_000_000;

      // 1A) Failed publish attempt records guard, then rolls back immediately on 409/422 failure
      const firstGuard = await enforceAbuseGuard(db, {
        scope: 'publish',
        user,
        duplicatePayload: ['Art?', "I don't know if this is art", 'GLAND-SPATIAL', 'vox:5:a'],
        strict: true,
        nowMs: t0
      });
      assert.ok(firstGuard.rollbackContext?.duplicateDigestKey);

      await releaseAbuseGuardOnFailure(db, firstGuard);

      // Immediate Auto-Fit retry 400ms later with the EXACT same title/description/land MUST pass!
      const immediateRetry = await enforceAbuseGuard(db, {
        scope: 'publish',
        user,
        duplicatePayload: ['Art?', "I don't know if this is art", 'GLAND-SPATIAL', 'vox:5:a'],
        strict: true,
        nowMs: t0 + 400
      });
      assert.equal(immediateRetry.allowed, true);

      // 1B) Different 3D art (different geometry fingerprint) with the same title/description passes after spacing
      const diffArt = await enforceAbuseGuard(db, {
        scope: 'publish',
        user,
        duplicatePayload: ['Art?', "I don't know if this is art", 'GLAND-SPATIAL', 'vox:12:b'],
        strict: true,
        nowMs: t0 + 3_000
      });
      assert.equal(diffArt.allowed, true);

      // 1C) True duplicate (identical title + description + land + geometry) reports exact remaining seconds (never stuck at 15s)
      await assert.rejects(
        () =>
          enforceAbuseGuard(db, {
            scope: 'publish',
            user,
            duplicatePayload: ['Art?', "I don't know if this is art", 'GLAND-SPATIAL', 'vox:5:a'],
            strict: true,
            nowMs: t0 + 11_400 // 11s after t0+400 => 4s remaining of 15s window
          }),
        (err) => {
          assert.ok(err instanceof AbuseGuardError);
          assert.equal(err.code, 'DUPLICATE_CONTENT');
          assert.equal(err.retryAfterSec, 4, `Expected exact 4s remaining, got ${err.retryAfterSec}`);
          assert.match(err.message, /4s/);
          return true;
        }
      );

      // 1D) Right after those 4s elapse (t0 + 15_500ms), retry succeeds cleanly (no second 15s loop!)
      const afterExactWait = await enforceAbuseGuard(db, {
        scope: 'publish',
        user,
        duplicatePayload: ['Art?', "I don't know if this is art", 'GLAND-SPATIAL', 'vox:5:a'],
        strict: true,
        nowMs: t0 + 15_500
      });
      assert.equal(afterExactWait.allowed, true);
    } finally {
      sqlite.close();
    }
  });

  test('2. buildPublishArtFingerprint differentiates distinct drawings and catalog models cleanly', () => {
    const fpA = buildPublishArtFingerprint({
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0.2, y: 0.2, z: 0, color: '#00f5d4' },
        { x: 0.4, y: 0.4, z: 0, color: '#ff006e' }
      ]
    });
    const fpB = buildPublishArtFingerprint({
      voxels: [
        { x: 0, y: 0, z: 0, color: '#ffd166' },
        { x: 0.1, y: 0.3, z: 0.2, color: '#ffd166' },
        { x: 0.5, y: 0.6, z: 0.1, color: '#00f5d4' },
        { x: 0.6, y: 0.7, z: 0.1, color: '#00f5d4' }
      ]
    });
    const fpModel = buildPublishArtFingerprint({
      catalogItemId: 'kenney:tree_oak',
      customModel: { scale: 1.5 }
    });
    assert.ok(fpA && fpB && fpModel);
    assert.notEqual(fpA, fpB);
    assert.notEqual(fpA, fpModel);
  });

  test('3. Full-stack strict Express publish: failed PoL (422) and in-land collision (409 canAutoFit) roll back duplicate guard so immediate retry / Auto-Fit succeeds', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-dup-http-'));
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'http.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer({ strictAbuseGuard: true });
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const mobileUa = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36';

    const apiJson = async (urlPath, opts = {}) => {
      const res = await fetch(`${baseUrl}${urlPath}`, {
        ...opts,
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': mobileUa,
          ...(opts.headers || {})
        }
      });
      const body = await res.json().catch(() => ({}));
      return { status: res.status, body };
    };

    try {
      const auth = await apiJson('/api/auth/google', {
        method: 'POST',
        body: JSON.stringify({
          devProfile: {
            email: 'duptest@example.com',
            name: 'Dup Tester'
          }
        })
      });
      assert.equal(auth.status, 200);
      const token = auth.body.token;

      const lat = 39.7381;
      const lng = -121.8425;
      const nowMs = Date.now();
      const validPol = {
        cameraReady: true,
        cameraFrames: 18,
        gyroSamples: 20,
        opticalFlowCorrelation: 0.9,
        sceneCoveragePct: 100,
        gpsSamples: [
          { lat, lng, accuracy: 4, ts: nowMs - 2000 },
          { lat: lat + 0.000001, lng, accuracy: 4, ts: nowMs - 1000 },
          { lat, lng, accuracy: 4, ts: nowMs }
        ],
        lat,
        lng,
        accuracy: 4,
        timestamp: new Date(nowMs).toISOString()
      };
      const baseVoxels = [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0.2, y: 0.2, z: 0, color: '#ff006e' },
        { x: 0.4, y: 0.4, z: 0, color: '#ffd166' }
      ];

      // 3A) First publish fails PoL (422) -> guard MUST roll back!
      const badPolRes = await apiJson('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: 'Art?',
          description: "I don't know if this is art",
          termsAccepted: true,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels: baseVoxels,
          proofOfLocation: { cameraReady: false, cameraFrames: 0, gyroSamples: 0 },
          deviceProfile: { isMobile: true, hasCamera: false, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(badPolRes.status, 422, JSON.stringify(badPolRes.body));

      // 3B) Immediate retry (< 1s later) with valid PoL and EXACT SAME title/description/voxels MUST succeed (201, NOT 429 Duplicate!)
      const firstSuccess = await apiJson('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: 'Art?',
          description: "I don't know if this is art",
          termsAccepted: true,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels: baseVoxels,
          proofOfLocation: validPol,
          deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(
        firstSuccess.status,
        201,
        `Immediate retry after 422 must succeed without false duplicate/spacing 429: ${JSON.stringify(firstSuccess.body)}`
      );
      const parcelId = firstSuccess.body.sculpture.parcelId;
      assert.ok(parcelId);

      // Wait >2s spacing before adding a 2nd piece inside the same Land at overlapping spot
      await new Promise((r) => setTimeout(r, 2100));

      const secondVoxels = [
        { x: 0, y: 0.1, z: 0, color: '#ffffff' },
        { x: 0.15, y: 0.25, z: 0, color: '#00f5d4' },
        { x: 0.3, y: 0.4, z: 0, color: '#ff006e' }
      ];

      // 3C) Overlapping placement inside existing Land without autoFit -> 409 canAutoFit: true
      const conflictRes = await apiJson('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: 'Second Piece',
          description: 'Added inside the land',
          termsAccepted: true,
          targetParcelId: parcelId,
          autoFit: false,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels: secondVoxels,
          proofOfLocation: validPol,
          deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(conflictRes.status, 409, JSON.stringify(conflictRes.body));
      assert.equal(conflictRes.body.canAutoFit, true);

      // 3D) User immediately taps "Auto-Fit & Move" (< 200ms later!) with EXACT SAME title/description/voxels + autoFit: true -> MUST SUCCEED (201, ZERO Duplicate 429!)
      const autoFitRetry = await apiJson('/api/sculptures/publish', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          title: 'Second Piece',
          description: 'Added inside the land',
          termsAccepted: true,
          targetParcelId: parcelId,
          autoFit: true,
          location: { lat, lng, altitude: 20, accuracy: 4, heading: 0 },
          voxels: secondVoxels,
          proofOfLocation: validPol,
          deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 }
        })
      });
      assert.equal(
        autoFitRetry.status,
        201,
        `Immediate Auto-Fit retry after 409 must succeed without Duplicate 429: ${JSON.stringify(autoFitRetry.body)}`
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows keeps SQLite file handle briefly after server.close()
      }
    }
  });

  describe('4. Client UX: DUPLICATE_CONTENT never locks publish cooldown, clears on edit, offers "Edit Title & Retry", and MobileStudio guards rapid double-taps', () => {
    let dom;
    let React;
    let RTL;
    let cleanup;
    let outTmpDir;

    async function loadJsxModule(relPath) {
      const absIn = path.join(ROOT, relPath);
      const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
      const absOut = path.join(outTmpDir, `${safeName}.mjs`);
      await esbuild.build({
        entryPoints: [absIn],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        loader: { '.svg': 'dataurl' },
        define: { 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'stub-css-for-jsdom',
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
          }
        ],
        outfile: absOut
      });
      return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
    }

    before(async () => {
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-dup-client-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.SVGElement = dom.window.SVGElement;
      globalThis.CustomEvent = dom.window.CustomEvent;
      globalThis.Event = dom.window.Event;
      globalThis.MutationObserver = dom.window.MutationObserver;
      globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
      globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      if (!globalThis.navigator) {
        Object.defineProperty(globalThis, 'navigator', {
          value: dom.window.navigator,
          configurable: true
        });
      }
      globalThis.localStorage = dom.window.localStorage;
      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
    });

    after(() => {
      cleanup?.();
      dom?.window?.close();
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    });

    test('api.js skips scope cooldown on DUPLICATE_CONTENT 429, errorResolution offers Edit Title & Retry, and editing clears duplicate error', async () => {
      const { api } = await loadJsxModule('client/src/utils/api.js');
      const { getActionCooldown, clearAllActionCooldowns } = await loadJsxModule(
        'client/src/utils/abusePow.js'
      );
      const { resolveErrorNextAction } = await loadJsxModule('client/src/utils/errorResolution.js');
      const { default: PublishSculptureModal } = await loadJsxModule(
        'client/src/components/studio/PublishSculptureModal.jsx'
      );

      clearAllActionCooldowns();
      const prevFetch = globalThis.fetch;
      globalThis.fetch = async () => ({
        ok: false,
        status: 429,
        headers: new Map([['Retry-After', '12']]),
        json: async () => ({
          error: 'Duplicate art publish detected. Please wait 12s or change your content.',
          code: 'DUPLICATE_CONTENT',
          scope: 'publish',
          retryAfterSec: 12
        })
      });

      try {
        await assert.rejects(() => api.publishSculpture({ title: 'Art?' }));
        assert.equal(
          getActionCooldown('publish').active,
          false,
          'DUPLICATE_CONTENT must NOT lock the publish scope cooldown button when the user edits content'
        );
      } finally {
        globalThis.fetch = prevFetch;
      }

      const resolved = resolveErrorNextAction(
        'Duplicate art publish detected. Please wait 12s or change your content.'
      );
      assert.equal(resolved.actionType, 'edit_publish_content');
      assert.match(resolved.actionLabel, /Edit Title/i);

      // PublishSculptureModal shows "Edit Title & Retry" and clears duplicate error on typing
      let errState = 'Duplicate art publish detected. Please wait 12s or change your content.';
      let titleState = 'Art?';
      const view = RTL.render(
        React.createElement(PublishSculptureModal, {
          config: { policy: { titleMax: 48, descriptionMax: 240, descriptionMaxWords: 45 } },
          user: { id: 'u1', username: 'maker', walletAddress: '0x1111111111111111111111111111111111111111' },
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          title: titleState,
          setTitle: (v) => {
            titleState = v;
          },
          description: 'Desc',
          setDescription: () => {},
          termsAccepted: true,
          publishError: errState,
          setPublishError: (v) => {
            errState = v;
          },
          mcpPairingsState: { mcpActive: false },
          isMobile: true,
          onSubmitPublish: (e) => e?.preventDefault?.(),
          onClose: () => {}
        })
      );
      const resolveBtn = view.getByTestId('publish-error-resolve-btn');
      assert.match(resolveBtn.textContent, /Edit Title/i);
      RTL.fireEvent.change(view.getByTestId('publish-title-input'), {
        target: { value: 'Art v2' }
      });
      assert.equal(errState, '', 'Editing title must immediately clear duplicate error');
      cleanup();

      // MobileStudio uses synchronous publishInFlightRef lock
      const mobileSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
        'utf8'
      );
      assert.match(mobileSrc, /if\s*\(\s*publishInFlightRef\.current\s*\)\s*return;/);
    });
  });
});
