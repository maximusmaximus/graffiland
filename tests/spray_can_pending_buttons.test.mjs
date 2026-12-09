import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Inline Spray-Paint Pending Loader on Pressed & Waiting Action Buttons', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let SculptureModal;
  let Catalog3DSearchBox;
  let createSprayCanLoaderElement;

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
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.ui-spray-pending-btns-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    ({ default: SculptureModal } = await loadJsxModule('client/src/components/SculptureModal.jsx'));
    ({ default: Catalog3DSearchBox } = await loadJsxModule(
      'client/src/components/Catalog3DSearchBox.jsx'
    ));
    ({ createSprayCanLoaderElement } = await loadJsxModule(
      'client/src/components/SprayCanPendingLoader.jsx'
    ));
  });

  afterEach(() => {
    cleanup?.();
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  function buildPendingSculptureFixture() {
    const parcel = {
      parcelId: 'GLAND-MINILAKE',
      customName: 'MINILAKE',
      displayName: 'MINILAKE',
      ownerSub: 'google:owner1',
      volume: {
        parcelId: 'GLAND-MINILAKE',
        centerLat: 37.802,
        centerLng: -122.448,
        widthMeters: 54,
        depthMeters: 54,
        heightMeters: 98
      }
    };
    const pendingSculpture = {
      id: 'pending-preview-req-butterfly',
      parcelId: 'GLAND-MINILAKE',
      title: 'Butterfly Abduction',
      description: 'A chrome flying saucer hovers high above the lake.',
      authorName: 'Spray.land Testing 1',
      creatorSub: 'agent:testing-1',
      isPendingPreview: true,
      pendingRequest: {
        id: 'req-butterfly-1',
        parcelId: 'GLAND-MINILAKE',
        status: 'pending',
        action: 'create_sculpture',
        expiresAt: new Date(Date.now() + 58 * 60000).toISOString()
      },
      modelType: 'voxel',
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
      bounds: { minX: -1, maxX: 1, minY: 0, maxY: 2, minZ: -1, maxZ: 1 }
    };
    const user = { id: 'google:owner1', name: 'Land Owner', username: 'owner1' };
    return { parcel, pendingSculpture, user };
  }

  function assertAnimatedSprayCanInside(buttonEl, expectedTestId, expectedLabel) {
    const loader = buttonEl.querySelector(`[data-testid="${expectedTestId}"]`);
    assert.ok(loader, `Expected spray-can loader "${expectedTestId}" inside pressed button`);
    assert.equal(loader.getAttribute('data-spray-can-only'), 'true');
    assert.ok(loader.querySelector('[data-spray-part="nozzle"]'), 'Missing spray nozzle');
    assert.ok(loader.querySelector('[data-spray-part="mist"]'), 'Missing spray mist cone');
    assert.ok(loader.querySelector('[data-spray-part="puff-1"]'), 'Missing puff 1');
    assert.ok(loader.querySelector('[data-spray-part="puff-2"]'), 'Missing puff 2');
    assert.ok(loader.querySelector('[data-spray-part="puff-3"]'), 'Missing puff 3');
    assert.ok(
      buttonEl.classList.contains('is-spray-pending'),
      'Pressed waiting button must carry is-spray-pending class'
    );
    assert.equal(buttonEl.disabled, true, 'Pressed waiting button must be disabled while in flight');
    if (expectedLabel) {
      assert.match(buttonEl.textContent || '', new RegExp(expectedLabel));
    }
  }

  test('1. SculptureModal Approve & Mint shows animated spray-paint loader ONLY on pressed approve button and keeps Reject clean', async () => {
    const { parcel, pendingSculpture, user } = buildPendingSculptureFixture();
    let resolveApprove;
    const approveDeferred = new Promise((resolve) => {
      resolveApprove = resolve;
    });

    const view = RTL.render(
      React.createElement(SculptureModal, {
        sculpture: pendingSculpture,
        parcel,
        user,
        onClose: () => {},
        onApprovePending: () => approveDeferred,
        onRejectPending: () => Promise.resolve()
      })
    );

    const approveBtn = view.getByTestId('preview-modal-approve-btn');
    const rejectBtn = view.getByTestId('preview-modal-reject-btn');
    assert.match(approveBtn.textContent || '', /Approve & Mint/);
    assert.match(rejectBtn.textContent || '', /Reject/);

    RTL.fireEvent.click(approveBtn);

    await RTL.waitFor(() => {
      assertAnimatedSprayCanInside(
        approveBtn,
        'preview-approve-spray-loader',
        'Approving & Minting…'
      );
    });

    // Sibling Reject button is disabled to prevent concurrent clicks,
    // but must NOT switch to "Working…" or show a competing spray animation.
    assert.equal(rejectBtn.disabled, true);
    assert.equal(rejectBtn.classList.contains('is-spray-pending'), false);
    assert.equal(rejectBtn.querySelector('[data-spray-can-only="true"]'), null);
    assert.doesNotMatch(rejectBtn.textContent || '', /Working/);
    assert.match(rejectBtn.textContent || '', /Reject/);

    resolveApprove();
    await RTL.waitFor(() => {
      assert.equal(approveBtn.disabled, false);
      assert.equal(approveBtn.querySelector('[data-spray-can-only="true"]'), null);
    });
  });

  test('2. SculptureModal Reject shows animated spray-paint loader ONLY on pressed Reject button', async () => {
    const { parcel, pendingSculpture, user } = buildPendingSculptureFixture();
    let resolveReject;
    const rejectDeferred = new Promise((resolve) => {
      resolveReject = resolve;
    });

    const view = RTL.render(
      React.createElement(SculptureModal, {
        sculpture: pendingSculpture,
        parcel,
        user,
        onClose: () => {},
        onApprovePending: () => Promise.resolve(),
        onRejectPending: () => rejectDeferred
      })
    );

    const approveBtn = view.getByTestId('preview-modal-approve-btn');
    const rejectBtn = view.getByTestId('preview-modal-reject-btn');

    RTL.fireEvent.click(rejectBtn);

    await RTL.waitFor(() => {
      assertAnimatedSprayCanInside(rejectBtn, 'preview-reject-spray-loader', 'Rejecting…');
    });

    assert.equal(approveBtn.disabled, true);
    assert.equal(approveBtn.classList.contains('is-spray-pending'), false);
    assert.equal(approveBtn.querySelector('[data-spray-can-only="true"]'), null);
    assert.match(approveBtn.textContent || '', /Approve & Mint/);

    resolveReject();
    await RTL.waitFor(() => {
      assert.equal(rejectBtn.disabled, false);
      assert.equal(rejectBtn.querySelector('[data-spray-can-only="true"]'), null);
    });
  });

  test('3. SculptureModal Auto-Fit & Approve shows animated spray-paint loader ONLY on Auto-Fit button', async () => {
    const { parcel, pendingSculpture, user } = buildPendingSculptureFixture();
    let resolveAutoFit;
    const autoFitDeferred = new Promise((resolve) => {
      resolveAutoFit = resolve;
    });
    const receivedOpts = [];

    const view = RTL.render(
      React.createElement(SculptureModal, {
        sculpture: pendingSculpture,
        parcel,
        user,
        onClose: () => {},
        pendingApprovalError: {
          code: 'exceeds_land_bounds',
          message: 'Model exceeds land height by 12ft.',
          maxSafeScale: 0.45
        },
        onApprovePending: (_req, opts) => {
          receivedOpts.push(opts);
          return autoFitDeferred;
        },
        onRejectPending: () => Promise.resolve()
      })
    );

    const autoFitBtn = view.getByTestId('preview-modal-autofit-btn');
    const approveBtn = view.getByTestId('preview-modal-approve-btn');
    const rejectBtn = view.getByTestId('preview-modal-reject-btn');

    RTL.fireEvent.click(autoFitBtn);

    await RTL.waitFor(() => {
      assertAnimatedSprayCanInside(
        autoFitBtn,
        'preview-autofit-spray-loader',
        'Fitting & Minting…'
      );
    });

    assert.equal(receivedOpts[0]?.autoFitScale, true);
    assert.equal(approveBtn.disabled, true);
    assert.equal(approveBtn.querySelector('[data-spray-can-only="true"]'), null);
    assert.equal(rejectBtn.disabled, true);
    assert.equal(rejectBtn.querySelector('[data-spray-can-only="true"]'), null);

    resolveAutoFit();
    await RTL.waitFor(() => {
      assert.equal(autoFitBtn.disabled, false);
      assert.equal(autoFitBtn.querySelector('[data-spray-can-only="true"]'), null);
    });
  });

  test('4. CSS keeps pending spray-paint buttons vivid & legible while disabled and all key interactive views wire SprayCanPendingLoader', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.spray-can-pending-label\s*\{/);
    assert.match(
      css,
      /\.btn:has\(\.spray-can-pending-loader\):disabled[\s\S]*opacity:\s*0\.94;[\s\S]*cursor:\s*progress;/
    );
    assert.match(css, /button\.is-spray-pending:disabled/);
    assert.match(css, /\.btn-primary\s+\.spray-can-pending-svg/);

    const wiredComponents = [
      'client/src/components/SculptureModal.jsx',
      'client/src/components/SculptureViewer3D.jsx',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/NotificationCenter.jsx',
      'client/src/components/DesktopLandBuilderPanel.jsx',
      'client/src/components/TitleLandModal.jsx',
      'client/src/components/DeleteArtworkConfirmModal.jsx',
      'client/src/components/AddLandItemModal.jsx',
      'client/src/components/Catalog3DSearchBox.jsx',
      'client/src/components/LandManagementModal.jsx',
      'client/src/components/LandOgPreviewCard.jsx',
      'client/src/components/LandDeedPanel.jsx',
      'client/src/components/LandDaoSettingsCard.jsx',
      'client/src/components/GovernancePanel.jsx',
      'client/src/components/ProfileModal.jsx',
      'client/src/components/ProfileObjectAngleEditor.jsx',
      'client/src/components/GoogleLoginGate.jsx',
      'client/src/components/DirectLinkIntroOverlay.jsx',
      'client/src/components/UsernameOnboardingModal.jsx',
      'client/src/components/FirstVisitWelcomeOverlay.jsx',
      'client/src/components/TransportModal.jsx',
      'client/src/components/ActivityBuilderModal.jsx',
      'client/src/components/ActivityGalleryModal.jsx',
      'client/src/components/DaoStatsPanel.jsx',
      'client/src/components/PrimitivesPanel.jsx',
      'client/src/components/ConsensusKeyModal.jsx',
      'client/src/components/SculptureChatDrawer.jsx',
      'client/src/components/SculptureRevisionsPanel.jsx',
      'client/src/components/SnapshotLightboxModal.jsx',
      'client/src/components/MapView3D.jsx',
      'client/src/components/DesktopHub.jsx',
      'client/src/components/DesktopIntroBanner.jsx',
      'client/src/components/InfoTermsModal.jsx',
      'client/src/components/ArTrackingSettings.jsx',
      'client/src/components/sculpture/InlineIdentityPanel.jsx',
      'client/src/components/sculpture/SculptureTransferPanel.jsx',
      'client/src/components/studio/PublishSculptureModal.jsx',
      'client/src/components/studio/StudioHudTopBar.jsx',
      'client/src/components/studio/MobilePairApprovalDropdown.jsx',
      'client/src/components/studio/AgentPairModals.jsx',
      'client/src/components/studio/ARLandInspectorPanel.jsx',
      'client/src/components/studio/InstagramStoryShareModal.jsx',
      'client/src/components/studio/MobileMapSheet.jsx',
      'client/src/components/DaoConversionWizardModal.jsx',
      'client/src/components/DesktopCameraSnapshotModal.jsx',
      'client/src/components/PairWorkbench3D.jsx',
      'client/src/components/studio/ARViewportCanvas.jsx',
      'client/src/components/studio/SceneCoverageWidget.jsx'
    ];

    for (const rel of wiredComponents) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(
        src,
        /<SprayCanPendingLoader\b/,
        `${rel} must render <SprayCanPendingLoader> on its pending waiting actions`
      );
    }

    // Regression guard: active loading/waiting states in client/src/components must never regress to ⏳
    const forbiddenHourglassRe =
      /⏳\s*(Loading|Saving|Solving|Unlocking|Auto-wrapping|Locking|Waiting for Agent)/i;
    const walk = (dir) => {
      const out = [];
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) out.push(...walk(full));
        else if (/\.(jsx?|tsx?)$/.test(ent.name)) out.push(full);
      }
      return out;
    };
    for (const fp of walk(path.join(ROOT, 'client/src/components'))) {
      const text = fs.readFileSync(fp, 'utf8');
      assert.doesNotMatch(
        text,
        forbiddenHourglassRe,
        `${path.relative(ROOT, fp)} contains an hourglass ⏳ loading string — use <SprayCanPendingLoader> instead`
      );
      assert.doesNotMatch(
        text,
        /<XeroIcon\s+emoji="⏳"[^>]*\/>\s*(Loading|Unlocking|Auto-wrapping)/i,
        `${path.relative(ROOT, fp)} uses <XeroIcon emoji="⏳" /> for loading — use <SprayCanPendingLoader> instead`
      );
      assert.doesNotMatch(
        text,
        /map3d-preview-spinner/,
        `${path.relative(ROOT, fp)} must use createSprayCanLoaderElement instead of map3d-preview-spinner`
      );
    }
  });

  test('5. Catalog3DSearchBox always renders animated SprayCanPendingLoader on initial load, New 6 shuffle, place click, and external busy prop', async () => {
    const origFetch = globalThis.fetch;
    const pendingFetches = [];
    const dolphinItem = {
      id: 'quaternius-dolphin',
      title: 'Dolphin',
      source: 'quaternius',
      sourceName: 'Quaternius (CC0)',
      modelUrl: 'https://assets.spray.land/quaternius/dolphin.glb',
      previewImageUrl: 'data:image/png;base64,iVBORw0KGgo=',
      usageCount: 0
    };
    const flushFetches = () => {
      while (pendingFetches.length > 0) {
        pendingFetches.shift()();
      }
    };
    globalThis.fetch = () =>
      new Promise((resolve) => {
        pendingFetches.push(() =>
          resolve(
            new Response(
              JSON.stringify({ ok: true, items: [dolphinItem], total: 1, myModelsCount: 0 }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          )
        );
      });

    try {
      let resolvePlace;
      const onPlaceItem = () =>
        new Promise((resolve) => {
          resolvePlace = resolve;
        });

      const view = RTL.render(
        React.createElement(Catalog3DSearchBox, {
          actionLabel: '+ Place on Land',
          onPlaceItem
        })
      );

      // Initial empty load uses animated spray-can loader (no ⏳)
      const initLoader = await view.findByTestId('catalog-search-spray-loader');
      assert.equal(initLoader.getAttribute('data-spray-can-only'), 'true');
      assert.ok(!view.container.textContent.includes('⏳'));

      await RTL.waitFor(() => assert.ok(pendingFetches.length > 0));
      flushFetches();
      const card = await view.findByTestId('catalog-item-card-quaternius-dolphin');

      // Reload / shuffle while items exist shows animated spray-can loader on New 6 button
      const shuffleBtn = view.getByTestId('catalog-shuffle-btn');
      RTL.fireEvent.click(shuffleBtn);
      await RTL.waitFor(() => {
        assertAnimatedSprayCanInside(shuffleBtn, 'catalog-reload-spray-loader', 'Loading…');
      });
      await RTL.waitFor(() => assert.ok(pendingFetches.length > 0));
      flushFetches();
      await RTL.waitFor(() => {
        assert.equal(shuffleBtn.disabled, false);
      });

      // Select Dolphin and click "+ Place on Land" -> animated spray can inside button
      RTL.fireEvent.click(card);
      const placeBtn = await view.findByTestId('catalog-place-selected-btn');
      RTL.fireEvent.click(placeBtn);
      await RTL.waitFor(() => {
        assertAnimatedSprayCanInside(placeBtn, 'catalog-place-spray-loader', 'Loading 3D…');
      });
      assert.ok(!placeBtn.textContent.includes('⏳'));

      resolvePlace();
      await RTL.waitFor(() => {
        assert.equal(Boolean(view.queryByTestId('catalog-place-selected-btn')), false);
      });

      // Re-select Dolphin and verify external parent `busy={true}` also shows animated spray can
      RTL.fireEvent.click(view.getByTestId('catalog-item-card-quaternius-dolphin'));
      const placeBtn2 = await view.findByTestId('catalog-place-selected-btn');
      view.rerender(
        React.createElement(Catalog3DSearchBox, {
          actionLabel: '+ Place on Land',
          busy: true,
          onPlaceItem
        })
      );
      assertAnimatedSprayCanInside(placeBtn2, 'catalog-place-spray-loader', 'Loading 3D…');
      view.unmount();
    } finally {
      flushFetches();
      globalThis.fetch = origFetch;
    }
  });

  test('6. createSprayCanLoaderElement builds imperative SVG brand spray-can DOM element for MapView3D labels', () => {
    const el1 = createSprayCanLoaderElement({ size: 13, testId: 'preview-label-pending-loader' });
    const el2 = createSprayCanLoaderElement({ size: 22, testId: 'med-loader' });
    assert.equal(el1.getAttribute('data-testid'), 'preview-label-pending-loader');
    assert.equal(el1.getAttribute('data-spray-can-only'), 'true');
    assert.equal(el1.getAttribute('data-size-tier'), 'inline');
    assert.equal(el2.getAttribute('data-size-tier'), 'medium');
    assert.ok(el1.querySelector('svg.spray-can-pending-svg'));
    for (const part of ['motion-lines', 'glint', 'nozzle', 'spark', 'mist', 'puff-1', 'puff-3', 'puff-5']) {
      assert.ok(el1.querySelector(`[data-spray-part="${part}"]`), `Missing imperative part ${part}`);
    }
    const g1 = el1.querySelector('linearGradient')?.getAttribute('id');
    const g2 = el2.querySelector('linearGradient')?.getAttribute('id');
    assert.ok(g1 && g2 && g1 !== g2, 'Gradient IDs must be unique per instance');
  });
});
