import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Desktop Substantial & High-Motion Loading Indicators', () => {
  let dom;
  let outTmpDir;
  let React;
  let RTL;

  async function loadJsx(relPath) {
    const absOut = path.join(outTmpDir, `${relPath.replace(/[^a-zA-Z0-9._-]/g, '_')}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [
        {
          name: 'stub-assets',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 's.css', namespace: 'stub' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 's.url', namespace: 'stub-u' }));
            build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-u' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(pathToFileURL(absOut).href);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-desktop-loader-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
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

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  after(() => {
    RTL?.cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. SprayCanPendingLoader exposes size tiers, zero SVG <text>, and full kinetic spray parts', async () => {
    const { default: SprayCanPendingLoader } = await loadJsx(
      'client/src/components/SprayCanPendingLoader.jsx'
    );

    const inlineView = RTL.render(
      React.createElement(SprayCanPendingLoader, { size: 15, label: 'Minting…' })
    );
    const inlineEl = inlineView.getByTestId('spray-can-pending-loader');
    assert.equal(inlineEl.getAttribute('data-spray-can-only'), 'true');
    assert.equal(inlineEl.getAttribute('data-size-tier'), 'inline');
    assert.equal(inlineEl.style.getPropertyValue('--spray-px'), '15px');
    assert.equal(inlineEl.querySelectorAll('text').length, 0);
    for (const part of [
      'motion-lines',
      'glint',
      'nozzle',
      'spark',
      'mist',
      'puff-1',
      'puff-2',
      'puff-3',
      'puff-4',
      'puff-5'
    ]) {
      assert.ok(inlineEl.querySelector(`[data-spray-part="${part}"]`), `Missing spray part: ${part}`);
    }
    inlineView.unmount();

    const medView = RTL.render(React.createElement(SprayCanPendingLoader, { size: 24 }));
    assert.equal(medView.getByTestId('spray-can-pending-loader').getAttribute('data-size-tier'), 'medium');
    medView.unmount();

    const stageView = RTL.render(React.createElement(SprayCanPendingLoader, { size: 52 }));
    const stageEl = stageView.getByTestId('spray-can-pending-loader');
    assert.equal(stageEl.getAttribute('data-size-tier'), 'stage');
    assert.equal(stageEl.querySelector('svg')?.getAttribute('width'), '52');
    stageView.unmount();
  });

  test('2. Desktop PlotVisitView renders substantial orbital stage card with 56px animated spray can & progress bar', async () => {
    const { default: PlotVisitView } = await loadJsx('client/src/components/PlotVisitView.jsx');
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ ok: true, requests: [], sculptures: [], parcels: [] })
    });
    try {
      const view = RTL.render(
        React.createElement(PlotVisitView, {
          variant: 'desktop',
          parcel: null,
          sculptures: [],
          loading: true,
          onClose: () => {}
        })
      );
      const center = view.getByTestId('plot-loading-center');
      assert.ok(center.querySelector('.land-models-loading-card'));
      assert.ok(center.querySelector('.land-view-loader-stage.is-variant-hero'));
      assert.ok(center.querySelector('.land-models-loading-orbit'));
      assert.ok(center.querySelector('.land-models-loading-pulse'));
      assert.ok(center.querySelector('.land-models-loading-pulse.is-echo'));
      assert.ok(center.querySelector('.land-view-loader-sparks'));
      assert.equal(center.querySelectorAll('.land-view-loader-spark').length, 6);
      assert.ok(center.querySelector('.land-view-loader-quip'));
      assert.ok(center.querySelector('.land-models-loading-bar'));
      assert.equal(
        view.getByTestId('land-models-spray-loader').querySelector('svg')?.getAttribute('width'),
        '56'
      );
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
    }
  });

  test('2b. LandManagementModal ("Your Lands") renders big, fun LandViewLoadingStage instead of static hourglass while loading', async () => {
    const { default: LandManagementModal } = await loadJsx(
      'client/src/components/LandManagementModal.jsx'
    );
    let resolveWorkspace;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url || '');
      if (s.includes('/api/my-lands/workspace') || s.includes('/api/lands/my')) {
        return new Promise((resolve) => {
          resolveWorkspace = () =>
            resolve({
              ok: true,
              status: 200,
              headers: { get: () => 'application/json' },
              json: async () => ({ ok: true, parcels: [], sculptures: [], pendingRequests: [] })
            });
        });
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ ok: true, parcels: [], sculptures: [], requests: [] })
      };
    };
    try {
      const view = RTL.render(
        React.createElement(LandManagementModal, {
          user: { id: 'u-1', username: 'bigdog', walletAddress: '0x1111111111111111111111111111111111111111' },
          config: { chain: { network: { name: 'Robinhood Testnet', chainId: 46630 } } },
          onClose: () => {}
        })
      );
      const stage = view.getByTestId('land-mgmt-loading-stage');
      assert.equal(stage.getAttribute('data-loader-variant'), 'hero');
      assert.equal(stage.getAttribute('data-loader-context'), 'your-lands');
      assert.ok(stage.querySelector('.land-models-loading-orbit'));
      assert.ok(stage.querySelector('.land-models-loading-bar'));
      assert.equal(stage.querySelectorAll('.land-view-loader-spark').length, 6);
      assert.ok(view.getByTestId('land-mgmt-loading-spray-loader'));
      assert.doesNotMatch(stage.textContent || '', /⏳/);
      resolveWorkspace?.();
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
    }
  });

  test('3. CSS and desktop map/viewer views define substantial sizing, dual orbital rings, sweeping progress bar, strong motion, and reduced-motion override', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // Substantial desktop map stage loader (never looks like a small round icon)
    assert.match(css, /\.map3d-stage\s+\.land-models-loading-center\s*\{[\s\S]*?min-width:\s*204px;/);
    assert.match(css, /\.map3d-stage\s+\.land-models-loading-center\s+\.land-models-loading-orbit\s*\{[\s\S]*?width:\s*86px;[\s\S]*?height:\s*86px;/);
    assert.match(css, /\.map3d-stage\s+\.land-models-loading-center\s+\.spray-can-pending-svg\s*\{[\s\S]*?width:\s*54px;[\s\S]*?height:\s*54px;/);

    // Big, fun unified Land View loader hero/overlay sizing & playful spark keyframes
    assert.match(css, /\.land-view-loader-stage\.is-variant-hero\s*\{/);
    assert.match(css, /\.land-view-loader-stage\.is-variant-overlay\s*\{/);
    assert.match(css, /\.land-view-loader-sparks\s*\{/);
    assert.match(css, /@keyframes\s+landLoaderSparkFloat\b/);
    assert.match(css, /@keyframes\s+landLoaderQuipFade\b/);

    // Dual counter-rotating orbital rings, sonar pulse wave, bouncing dots, indeterminate progress bar, shimmer
    for (const kf of [
      'landLoaderOrbitSpin',
      'landLoaderOrbitSpinReverse',
      'landLoaderPulseWave',
      'landLoaderBarSweep',
      'landLoaderDotBounce',
      'landLoaderStageBreath',
      'sprayPendingShimmer',
      'sprayMotionLinesFlash',
      'sprayNozzleSpark',
      'sprayPuffStream4',
      'sprayPuffStream5'
    ]) {
      assert.match(css, new RegExp(`@keyframes\\s+${kf}\\b`), `Missing @keyframes ${kf}`);
    }

    // Stronger kinetic tilt angle (no tiny 2.5deg static-looking wobble)
    assert.match(css, /@keyframes\s+sprayCanBob\s*\{[\s\S]*?rotate\(-13deg\)/);

    // Desktop inline & medium button scaling
    assert.match(css, /\.spray-can-pending-loader\.is-tier-inline\s+\.spray-can-pending-svg/);
    assert.match(css, /\.sculpture-viewer-status-pill\.is-loading/);

    // Reduced motion disables new loop animations
    const reducedBlock = css.slice(css.indexOf('.spray-can-pending-svg .spray-loader-motion-lines,'));
    assert.match(reducedBlock, /\.land-models-loading-orbit::before/);
    assert.match(reducedBlock, /\.land-models-loading-bar::after/);
    assert.match(reducedBlock, /\.land-view-loader-spark/);
    assert.match(reducedBlock, /animation:\s*none;/);

    // Unified LandViewLoadingStage component itself renders orbital ring, progress bar, sparks & SprayCanPendingLoader
    const stageSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandViewLoadingStage.jsx'),
      'utf8'
    );
    assert.match(stageSrc, /land-models-loading-orbit/);
    assert.match(stageSrc, /land-models-loading-bar/);
    assert.match(stageSrc, /land-view-loader-sparks/);
    assert.match(stageSrc, /<SprayCanPendingLoader\b/);

    // All key desktop & land loading views mount either the orbital stage markup directly or LandViewLoadingStage
    for (const rel of [
      'client/src/components/MapView3D.jsx',
      'client/src/components/LandIsometricPreview.jsx',
      'client/src/components/studio/MobileIsometricMap.jsx',
      'client/src/components/LandManagementModal.jsx',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/studio/MobileMapSheet.jsx',
      'client/src/components/LandArchiveModal.jsx',
      'client/src/components/SculptureViewer3D.jsx',
      'client/src/App.jsx'
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const usesUnifiedStage = /<LandViewLoadingStage\b/.test(src);
      if (!usesUnifiedStage) {
        assert.match(src, /land-models-loading-orbit/, `${rel} must render orbital loading ring`);
        assert.match(src, /land-models-loading-bar/, `${rel} must render indeterminate loading bar`);
        assert.match(src, /<SprayCanPendingLoader\b/, `${rel} must render SprayCanPendingLoader`);
      }
    }

    // Legacy static hourglass "Loading your lands…" is completely removed from LandManagementModal
    const mgmtSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandManagementModal.jsx'),
      'utf8'
    );
    assert.doesNotMatch(mgmtSrc, /emoji="⏳"[\s\S]{0,40}Loading your lands/);
  });
});
