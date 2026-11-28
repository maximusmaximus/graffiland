/* global window */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(process.cwd());

describe('3D Model Placement Entry Gate & Actionable Error Guidance', () => {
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
      jsx: 'automatic',
      plugins: [
        {
          name: 'ignore-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'ignore-css'
            }));
            build.onLoad({ filter: /.*/, namespace: 'ignore-css' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onResolve({ filter: /\?url$/ }, (args) => ({
              path: args.path,
              namespace: 'mock-url'
            }));
            build.onLoad({ filter: /.*/, namespace: 'mock-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-model-placement-gate-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    if (dom.window.HTMLCanvasElement) {
      dom.window.HTMLCanvasElement.prototype.getContext = function getContext() {
        return {
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
          getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
          putImageData() {},
          drawImage() {},
          clearRect() {},
          fillRect() {},
          save() {},
          restore() {}
        };
      };
    }
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126 Mobile jsdom',
        maxTouchPoints: 5,
        clipboard: { writeText: async () => {} }
      },
      configurable: true
    });
    window.matchMedia = () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {}
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  });

  test('1. evaluateMobileModelPlacementGate blocks every non-ready condition with exact next steps', async () => {
    const { evaluateMobileModelPlacementGate } = await import(
      pathToFileURL(path.join(ROOT, 'client/src/utils/modelPlacementGate.js')).href
    );

    const noCam = evaluateMobileModelPlacementGate({
      cameraReady: false,
      webxrActive: false,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true
    });
    assert.equal(noCam.canPlace, false);
    assert.equal(noCam.code, 'camera_required');
    assert.equal(noCam.actionType, 'retry_camera');
    assert.match(noCam.message, /rear camera/i);

    const noGps = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: null,
      calibrationReady: true
    });
    assert.equal(noGps.canPlace, false);
    assert.equal(noGps.code, 'location_required');
    assert.equal(noGps.actionType, 'retry_location');
    assert.match(noGps.message, /GPS/i);

    const frozenVisitor = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true,
      targetLand: {
        parcelId: 'GLAND-FRZ1',
        customName: 'Twin Palms',
        isFrozen: true,
        isOwned: false,
        isInside: true
      }
    });
    assert.equal(frozenVisitor.canPlace, false);
    assert.equal(frozenVisitor.code, 'land_frozen');
    assert.equal(frozenVisitor.actionType, 'none');
    assert.match(frozenVisitor.message, /Twin Palms.*frozen by its owner/i);

    const frozenOwner = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true,
      targetLand: {
        parcelId: 'GLAND-FRZ2',
        customName: 'Owner Lot',
        frozen: true,
        isOwned: true,
        isInside: true
      }
    });
    assert.equal(frozenOwner.canPlace, false);
    assert.equal(frozenOwner.code, 'land_frozen');
    assert.equal(frozenOwner.actionType, 'manage_land');
    assert.match(frozenOwner.message, /unfreeze it first/i);

    const archivedLand = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true,
      targetLand: {
        parcelId: 'GLAND-ARC1',
        customName: 'Old Corner',
        stewardStatus: 'archived',
        isInside: true
      }
    });
    assert.equal(archivedLand.canPlace, false);
    assert.equal(archivedLand.code, 'land_unavailable');
    assert.match(archivedLand.message, /archived/i);

    const farLand = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true,
      requireInsideTargetLand: true,
      unitSystem: 'imperial',
      targetLand: {
        parcelId: 'GLAND-FAR1',
        customName: 'North Plaza',
        isInside: false,
        edgeDistanceMeters: 30
      }
    });
    assert.equal(farLand.canPlace, false);
    assert.equal(farLand.code, 'land_out_of_range');
    assert.equal(farLand.actionType, 'find_in_ar');
    assert.match(farLand.message, /Walk inside its glowing boundary/i);

    const uncalibrated = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: false,
      calibrationReadiness: { progressPct: 42 }
    });
    assert.equal(uncalibrated.canPlace, false);
    assert.equal(uncalibrated.code, 'calibration_required');
    assert.equal(uncalibrated.actionType, 'expand_calibration');
    assert.match(uncalibrated.message, /42%/);
    assert.match(uncalibrated.message, /SPRAY\.LAND blocks reach 100%/i);

    const blockedView = evaluateMobileModelPlacementGate({
      cameraReady: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true,
      originBlocked: true,
      originReason: 'Hand covering rear lens'
    });
    assert.equal(blockedView.canPlace, false);
    assert.equal(blockedView.code, 'view_blocked');
    assert.match(blockedView.message, /Uncover your rear camera/i);

    const ready = evaluateMobileModelPlacementGate({
      cameraReady: false,
      webxrActive: true,
      location: { lat: 39.73, lng: -121.84 },
      calibrationReady: true,
      originBlocked: false,
      targetLand: {
        parcelId: 'GLAND-OPEN',
        customName: 'Sunny Yard',
        isInside: true,
        isFrozen: false
      }
    });
    assert.equal(ready.canPlace, true);
    assert.equal(ready.code, 'ready');
  });

  test('2. evaluateDesktopLandModelPlacementGate and formatModelPlacementError produce plain-English guidance', async () => {
    const {
      evaluateDesktopLandModelPlacementGate,
      formatModelPlacementError
    } = await import(pathToFileURL(path.join(ROOT, 'client/src/utils/modelPlacementGate.js')).href);

    const signedOut = evaluateDesktopLandModelPlacementGate({
      parcel: { parcelId: 'GLAND-1', customName: 'Twin Palms' },
      user: null,
      isFrozen: false,
      isLandOwner: false
    });
    assert.equal(signedOut.canPlace, false);
    assert.equal(signedOut.code, 'login_required');
    assert.equal(signedOut.actionType, 'login');
    assert.match(signedOut.message, /Sign in with Google/i);

    const frozenForOwner = evaluateDesktopLandModelPlacementGate({
      parcel: { parcelId: 'GLAND-1', customName: 'Twin Palms', frozen: true },
      user: { id: 'u-owner' },
      isFrozen: true,
      isLandOwner: true
    });
    assert.equal(frozenForOwner.canPlace, false);
    assert.equal(frozenForOwner.code, 'land_frozen');
    assert.equal(frozenForOwner.actionType, 'unfreeze_land');
    assert.match(frozenForOwner.message, /Unfreeze Land/i);

    const boundsMsg = formatModelPlacementError(
      { data: { error: 'Model exceeds parcel bounds', maxSafeScale: 0.42 } },
      { itemTitle: 'Ginkgo Tree', landName: 'Twin Palms' }
    );
    assert.match(boundsMsg, /Ginkgo Tree/);
    assert.match(boundsMsg, /0\.42×/);
    assert.match(boundsMsg, /Twin Palms/);

    const overlapMsg = formatModelPlacementError(new Error('Collides with another sculpture'), {
      itemTitle: 'Cactus',
      landName: 'Desert Yard'
    });
    assert.match(overlapMsg, /overlaps another artwork/i);

    const networkMsg = formatModelPlacementError(new TypeError('Failed to fetch'), {
      itemTitle: 'Ginkgo Tree'
    });
    assert.match(networkMsg, /Check your internet connection/i);
    assert.equal(networkMsg.includes('TypeError'), false);

    const sizeMsg = formatModelPlacementError({ status: 413, message: 'Payload Too Large' }, {
      itemTitle: 'Mega Statue'
    });
    assert.match(sizeMsg, /4 MB/i);
  });

  test('3. useVoxelBrush gates Search 3D tool when uncalibrated or on frozen land and refuses to open modal', async () => {
    const { useVoxelBrush } = await loadJsxModule('client/src/hooks/useVoxelBrush.js');

    let openCalls = 0;
    let requireCalCalls = 0;
    const hints = [];
    let latestBrush = null;

    function GateBrushHarness({ calibrationReady, targetLand = null }) {
      const dummyRef = React.useRef(null);
      const openCatalogSearchRef = React.useRef(() => {
        openCalls += 1;
      });
      const brush = useVoxelBrush({
        config: { policy: {} },
        initialDraft: {},
        user: { id: 'u1' },
        location: { lat: 39.73, lng: -121.84 },
        cameraReady: true,
        sceneScan: { optimal: calibrationReady, scannedCount: calibrationReady ? 9 : 3, targetCount: 9 },
        calibrationReady,
        calibrationReadiness: { progressPct: calibrationReady ? 100 : 33 },
        targetLand,
        onRequireCalibration: () => {
          requireCalCalls += 1;
        },
        showTemporaryHint: (msg) => hints.push(msg),
        canvasHostRef: dummyRef,
        cameraRef: dummyRef,
        draftGroupRef: dummyRef,
        transformBoxRef: dummyRef,
        surfaceMarkerRef: dummyRef,
        shadowPlaneRef: dummyRef,
        gridHelperRef: dummyRef,
        nearbyGroupRef: dummyRef,
        arTargetedIdRef: dummyRef,
        openCatalogSearchRef
      });
      latestBrush = brush;
      return null;
    }

    const view = RTL.render(
      React.createElement(GateBrushHarness, { calibrationReady: false })
    );
    assert.equal(latestBrush.toolAvailability.search.usable, false);
    assert.equal(latestBrush.toolAvailability.search.needsCalibration, true);
    assert.match(latestBrush.toolAvailability.search.reason, /33%/);

    await RTL.act(async () => {
      latestBrush.selectKeyTool('search');
      latestBrush.triggerActiveKeyTool();
    });
    assert.equal(openCalls, 0, 'Must NEVER open Search 3D modal while uncalibrated');
    assert.ok(requireCalCalls >= 1, 'Must expand calibration box so user knows what to do');
    assert.ok(hints.some((h) => /calibrat/i.test(h)));

    // Now calibrated, but standing inside a frozen land -> still blocked with clear frozen explanation
    view.rerender(
      React.createElement(GateBrushHarness, {
        calibrationReady: true,
        targetLand: {
          parcelId: 'GLAND-ICE',
          customName: 'Ice Yard',
          isFrozen: true,
          isInside: true
        }
      })
    );
    assert.equal(latestBrush.toolAvailability.search.usable, false);
    assert.equal(latestBrush.toolAvailability.search.blockCode, 'land_frozen');
    assert.match(latestBrush.toolAvailability.search.reason, /Ice Yard.*frozen/i);

    await RTL.act(async () => {
      latestBrush.triggerActiveKeyTool();
    });
    assert.equal(openCalls, 0, 'Must NEVER open Search 3D modal on a frozen land');
    cleanup();
  });

  test('4. MobileCatalogSearchModal replaces dead disabled Place button with clear blocked view & displays inline place errors', async () => {
    const { default: MobileCatalogSearchModal } = await loadJsxModule(
      'client/src/components/studio/MobileCatalogSearchModal.jsx'
    );

    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          totalCount: 1,
          items: [
            {
              id: 'pixels:ginkgo',
              title: 'Ginkgo Tree',
              source: 'pixels',
              sourceName: 'Pixels Atlas',
              modelFormat: 'glb',
              modelUrl: 'https://example.com/ginkgo.glb'
            }
          ]
        }),
        { status: 200 }
      );

    try {
      let actionReceived = null;
      const blockedView = RTL.render(
        React.createElement(MobileCatalogSearchModal, {
          blockedGate: {
            canPlace: false,
            code: 'calibration_required',
            title: 'Calibrate Your Space First',
            message:
              'Finish calibrating your space first (40% done). Slowly pan your phone left and right until the SPRAY.LAND blocks reach 100%, then tap Search 3D Models again.',
            actionLabel: 'Calibrate in Camera',
            actionType: 'expand_calibration'
          },
          onBlockedAction: (gate) => {
            actionReceived = gate;
          },
          onPlaceItem: () => {},
          onClose: () => {}
        })
      );

      const blockedCard = blockedView.getByTestId('mobile-catalog-blocked-view');
      assert.equal(blockedCard.getAttribute('data-block-code'), 'calibration_required');
      assert.match(blockedCard.textContent, /Calibrate Your Space First/);
      assert.match(blockedCard.textContent, /40% done/);
      assert.equal(
        blockedView.queryByTestId('catalog-place-selected-btn'),
        null,
        'Must NOT render a dead disabled Place & Scale button when placement is blocked'
      );

      RTL.fireEvent.click(blockedView.getByTestId('mobile-catalog-blocked-action-btn'));
      assert.equal(actionReceived?.actionType, 'expand_calibration');
      cleanup();

      // When open & allowed, inline placement failure error is unmistakably visible inside modal
      let cleared = 0;
      const errView = RTL.render(
        React.createElement(MobileCatalogSearchModal, {
          placeError:
            'Could not download "Ginkgo Tree" because of a network or host error. Check your internet connection and try again, or pick another 3D model.',
          onClearPlaceError: () => {
            cleared += 1;
          },
          onPlaceItem: () => {},
          onClose: () => {}
        })
      );
      const errAlert = errView.getByTestId('mobile-catalog-place-error');
      assert.match(errAlert.textContent, /Ginkgo Tree/);
      assert.match(errAlert.textContent, /internet connection/i);
      RTL.fireEvent.click(errView.getByRole('button', { name: /Dismiss placement error/i }));
      assert.equal(cleared, 1);
      cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('5. StudioHudTopBar shows blocked indicator on floating Search 3D button while keeping tap-for-guidance active', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );

    let searchClicks = 0;
    const view = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u1', username: 'bigdog' },
        mode: 'draw',
        dockOpen: false,
        location: { lat: 39.73, lng: -121.84 },
        voxels: [],
        cameraReady: true,
        originStatus: { originBlocked: false, reason: '' },
        sceneScan: { optimal: false, scannedCount: 2, targetCount: 9 },
        arSelectHint:
          'Finish calibrating your space first (22% done). Slowly pan your phone left and right until the SPRAY.LAND blocks reach 100%.',
        catalogSearchGate: {
          canPlace: false,
          code: 'calibration_required',
          title: 'Calibrate Your Space First',
          shortHint: 'Finish calibrating (22%)',
          message: 'Finish calibrating your space first (22% done).'
        },
        onOpenCatalogSearch: () => {
          searchClicks += 1;
        }
      })
    );

    const searchBtn = view.getByTestId('mobile-catalog-search-btn');
    assert.equal(searchBtn.getAttribute('data-placement-blocked'), 'true');
    assert.ok(searchBtn.classList.contains('is-blocked'));
    assert.ok(view.getByTestId('floating-search-blocked-badge'));

    RTL.fireEvent.click(searchBtn);
    assert.equal(searchClicks, 1, 'Tapping blocked button must still trigger actionable error guidance');

    const hintBanner = view.getByTestId('mobile-hud-hint-banner');
    assert.ok(hintBanner.classList.contains('is-warn'));
    cleanup();
  });

  test('6. AddLandItemModal surfaces clear blocked banners (signed out & frozen owner) and formats placement errors', async () => {
    const { default: AddLandItemModal } = await loadJsxModule(
      'client/src/components/AddLandItemModal.jsx'
    );

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/catalog/search')) {
        return new Response(
          JSON.stringify({
            totalCount: 1,
            items: [
              {
                id: 'pixels:ginkgo',
                title: 'Ginkgo Tree',
                source: 'pixels',
                sourceName: 'Pixels Atlas',
                modelFormat: 'glb',
                modelUrl: 'https://example.com/ginkgo.glb'
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (s.includes('/api/models/validate')) {
        return new Response(JSON.stringify({ valid: true }), { status: 200 });
      }
      if (s.includes('/sculptures')) {
        return new Response(
          JSON.stringify({ error: 'Model exceeds parcel bounds', maxSafeScale: 0.35 }),
          { status: 400 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    try {
      // 6a) Signed out -> clear blocked banner + Sign-In button + inline disabled reason near Place button
      let loginRequested = 0;
      const loggedOutView = RTL.render(
        React.createElement(AddLandItemModal, {
          parcel: { parcelId: 'GLAND-LO1', customName: 'Twin Palms', ownerSub: 'u-owner' },
          user: null,
          onRequestLogin: () => {
            loginRequested += 1;
          },
          onClose: () => {}
        })
      );

      const loginBanner = loggedOutView.getByTestId('add-item-placement-blocked-banner');
      assert.equal(loginBanner.getAttribute('data-block-code'), 'login_required');
      assert.match(loginBanner.textContent, /Sign in with Google/i);
      RTL.fireEvent.click(loggedOutView.getByTestId('add-item-blocked-login-btn'));
      assert.equal(loginRequested, 1);

      await RTL.waitFor(() => {
        assert.ok(loggedOutView.getByTestId('catalog-place-disabled-reason'));
        assert.ok(loggedOutView.getByTestId('catalog-item-card-pixels:ginkgo'));
      });
      RTL.fireEvent.click(loggedOutView.getByTestId('catalog-item-card-pixels:ginkgo'));
      assert.equal(loggedOutView.getByTestId('catalog-place-selected-btn').disabled, true);
      cleanup();

      // 6b) Frozen land for owner -> Unfreeze CTA works
      const unfreezeCalls = [];
      const frozenView = RTL.render(
        React.createElement(AddLandItemModal, {
          parcel: {
            parcelId: 'GLAND-FRZ9',
            customName: 'Owner Plaza',
            ownerSub: 'u-owner',
            frozen: true
          },
          user: { id: 'u-owner', username: 'owner' },
          onToggleFreeze: async (pid, next) => unfreezeCalls.push({ pid, next }),
          onClose: () => {}
        })
      );
      const frozenBanner = frozenView.getByTestId('add-item-placement-blocked-banner');
      assert.equal(frozenBanner.getAttribute('data-block-code'), 'land_frozen');
      await RTL.act(async () => {
        RTL.fireEvent.click(frozenView.getByTestId('add-item-blocked-unfreeze-btn'));
      });
      assert.deepEqual(unfreezeCalls, [{ pid: 'GLAND-FRZ9', next: false }]);
      cleanup();

      // 6c) Server bounds error -> clear plain-English scale guidance
      const errView = RTL.render(
        React.createElement(AddLandItemModal, {
          parcel: {
            parcelId: 'GLAND-FIT1',
            customName: 'Compact Lot',
            ownerSub: 'u-owner'
          },
          user: { id: 'u-owner', username: 'owner' },
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => {
        assert.ok(errView.getByTestId('catalog-item-card-pixels:ginkgo'));
      });
      RTL.fireEvent.click(errView.getByTestId('catalog-item-card-pixels:ginkgo'));
      await RTL.act(async () => {
        RTL.fireEvent.click(errView.getByTestId('catalog-place-selected-btn'));
        await new Promise((r) => setTimeout(r, 30));
      });
      const statusBanner = errView.getByTestId('add-item-status-banner');
      assert.equal(statusBanner.getAttribute('role'), 'alert');
      assert.match(statusBanner.textContent, /Ginkgo Tree/);
      assert.match(statusBanner.textContent, /0\.35×/);
      cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
