import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Nearest Lands Search Hides Small Map Buttons & Centered Land Model Loader (React + jsdom)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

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
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-assets-for-jsdom',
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.search-loader-ui-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(async () => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  const twinPalmsParcel = {
    parcelId: 'GLAND-TWIN1',
    customName: 'Twin Palms',
    ownerUsername: 'bigdog',
    centerLat: 39.7295,
    centerLng: -121.8415,
    volume: {
      parcelId: 'GLAND-TWIN1',
      centerLat: 39.7295,
      centerLng: -121.8415,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 12,
      rotationDeg: 0
    }
  };

  const suitableParcel = {
    parcelId: 'GLAND-SUIT2',
    customName: 'SUITABLE FOR MINORS',
    ownerUsername: 'bigdog',
    centerLat: 39.732,
    centerLng: -121.844,
    volume: {
      parcelId: 'GLAND-SUIT2',
      centerLat: 39.732,
      centerLng: -121.844,
      widthMeters: 18,
      depthMeters: 18,
      heightMeters: 14,
      rotationDeg: 0
    }
  };

  test('1. Nearest Lands search hides smaller floating map buttons temporarily in 3D and 2D modes and restores them on close', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    // 3D mode check
    const view3d = RTL.render(
      React.createElement(MobileMapSheet, {
        open: true,
        location: { lat: 39.7295, lng: -121.8415 },
        mapSculptures: [],
        mapParcels: [twinPalmsParcel, suitableParcel],
        selectedParcelId: 'GLAND-TWIN1',
        initialDimensionMode: '3d',
        onSelectParcel: () => {},
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    const canvas3d = view3d.getByTestId('mobile-map-canvas');
    assert.equal(canvas3d.getAttribute('data-search-open'), 'false');
    assert.ok(view3d.getByTestId('mobile-map-2d-toggle-btn'));
    assert.ok(view3d.getByTestId('mobile-map-fit-btn'));
    assert.ok(view3d.getByTestId('mobile-map-theme-toggle-btn'));
    assert.ok(view3d.getByTestId('mobile-map-fullscreen-btn'));
    assert.ok(view3d.container.querySelector('.map-compact-fab-row'));

    // Open Nearest Lands search -> smaller map buttons disappear immediately
    const trigger3d = view3d.getByTestId('mobile-map-search-trigger-btn');
    RTL.fireEvent.click(trigger3d);
    assert.ok(view3d.getByTestId('mobile-map-search-popover'));
    assert.equal(canvas3d.getAttribute('data-search-open'), 'true');
    assert.equal(view3d.queryByTestId('mobile-map-2d-toggle-btn'), null);
    assert.equal(view3d.queryByTestId('mobile-map-fit-btn'), null);
    assert.equal(view3d.queryByTestId('mobile-map-theme-toggle-btn'), null);
    assert.equal(view3d.queryByTestId('mobile-map-fullscreen-btn'), null);
    assert.equal(view3d.container.querySelector('.map-compact-fab-row'), null);

    // Close search via Escape -> smaller map buttons return immediately
    RTL.fireEvent.keyDown(view3d.getByTestId('mobile-map-search-input'), { key: 'Escape' });
    assert.equal(view3d.queryByTestId('mobile-map-search-popover'), null);
    assert.equal(canvas3d.getAttribute('data-search-open'), 'false');
    assert.ok(view3d.getByTestId('mobile-map-2d-toggle-btn'));
    assert.ok(view3d.getByTestId('mobile-map-fit-btn'));
    assert.ok(view3d.container.querySelector('.map-compact-fab-row'));
    cleanup();

    // 2D mode check
    const view2d = RTL.render(
      React.createElement(MobileMapSheet, {
        open: true,
        location: { lat: 39.7295, lng: -121.8415 },
        mapSculptures: [],
        mapParcels: [twinPalmsParcel, suitableParcel],
        selectedParcelId: 'GLAND-TWIN1',
        initialDimensionMode: '2d',
        onSelectParcel: () => {},
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    const canvas2d = view2d.getByTestId('mobile-map-canvas');
    assert.equal(canvas2d.getAttribute('data-search-open'), 'false');
    assert.ok(view2d.getByTestId('mobile-map-3d-toggle-btn'));

    RTL.fireEvent.click(view2d.getByTestId('mobile-map-search-trigger-btn'));
    assert.equal(canvas2d.getAttribute('data-search-open'), 'true');
    assert.equal(view2d.queryByTestId('mobile-map-3d-toggle-btn'), null);
    assert.equal(view2d.container.querySelector('.map-compact-fab-row'), null);

    RTL.fireEvent.pointerDown(view2d.getByTestId('mobile-map-search-backdrop'));
    assert.equal(canvas2d.getAttribute('data-search-open'), 'false');
    assert.ok(view2d.getByTestId('mobile-map-3d-toggle-btn'));
    cleanup();
  });

  test('2. MobileIsometricMap and LandIsometricPreview play the centered brand spray-can animation while land models load and clear once loaded', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );
    const { default: LandIsometricPreview } = await loadJsxModule(
      'client/src/components/LandIsometricPreview.jsx'
    );

    let resolveMobSculpture;
    let resolvePreviewSculpture;
    globalThis.fetch = (url) => {
      const u = String(url);
      if (u.includes('/api/sculptures/sc-hydrating-iso-1')) {
        return new Promise((resolve) => {
          resolveMobSculpture = () =>
            resolve(
              new Response(
                JSON.stringify({
                  sculpture: {
                    id: 'sc-hydrating-iso-1',
                    parcelId: 'GLAND-TWIN1',
                    title: 'Voxel Lantern',
                    voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
                  }
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            );
        });
      }
      if (u.includes('/api/sculptures/sc-hydrating-prev-1')) {
        return new Promise((resolve) => {
          resolvePreviewSculpture = () =>
            resolve(
              new Response(
                JSON.stringify({
                  sculpture: {
                    id: 'sc-hydrating-prev-1',
                    parcelId: 'GLAND-TWIN1',
                    title: 'Preview Totem',
                    voxels: [{ x: 0, y: 0, z: 0, color: '#ffd166' }]
                  }
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            );
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      );
    };

    // 2a) MobileIsometricMap shows centered spray-can animation while hydrating model voxels
    const isoView = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [twinPalmsParcel],
        sculptures: [
          {
            id: 'sc-hydrating-iso-1',
            parcelId: 'GLAND-TWIN1',
            title: 'Voxel Lantern',
            modelType: 'voxel',
            voxels: []
          }
        ],
        selectedParcelId: 'GLAND-TWIN1',
        showcaseMode: true,
        isDesktop: true
      })
    );

    await RTL.waitFor(() => {
      assert.ok(isoView.getByTestId('land-models-loading-indicator'));
    });
    const isoLoader = isoView.getByTestId('land-models-spray-loader');
    assert.equal(isoLoader.getAttribute('data-spray-can-only'), 'true');
    assert.equal(
      isoView.getByTestId('land-models-loading-indicator').getAttribute('data-loading-count'),
      '1'
    );

    // Finish loading -> centered animation disappears cleanly
    await RTL.act(async () => {
      resolveMobSculpture();
    });
    await RTL.waitFor(() => {
      assert.equal(isoView.queryByTestId('land-models-loading-indicator'), null);
    });
    cleanup();

    // 2b) LandIsometricPreview shows centered spray-can animation while hydrating models
    const prevView = RTL.render(
      React.createElement(LandIsometricPreview, {
        parcel: {
          ...twinPalmsParcel,
          sculptures: [
            {
              id: 'sc-hydrating-prev-1',
              parcelId: 'GLAND-TWIN1',
              title: 'Preview Totem',
              modelType: 'voxel',
              voxels: []
            }
          ]
        }
      })
    );

    await RTL.waitFor(() => {
      assert.ok(prevView.getByTestId('land-models-loading-indicator'));
    });
    assert.equal(
      prevView.getByTestId('land-models-spray-loader').getAttribute('data-spray-can-only'),
      'true'
    );

    await RTL.act(async () => {
      resolvePreviewSculpture();
    });
    await RTL.waitFor(() => {
      assert.equal(prevView.queryByTestId('land-models-loading-indicator'), null);
    });
    cleanup();
  });

  test('3. PlotVisitView loading screen, map3dSculptureLayer loadingCount, MapView3D, MobileStudio, and styles.css wire centered loader and search stacking', async () => {
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, requests: [], sculptures: [], parcels: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const loadingPlot = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel: null,
        sculptures: [],
        loading: true,
        onClose: () => {}
      })
    );
    assert.ok(loadingPlot.getByTestId('plot-loading-center'));
    assert.equal(
      loadingPlot.getByTestId('land-models-spray-loader').getAttribute('data-spray-can-only'),
      'true'
    );
    cleanup();

    const layerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/utils/map3dSculptureLayer.js'),
      'utf8'
    );
    const map3dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView3D.jsx'),
      'utf8'
    );
    const mobileStudioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // map3dSculptureLayer tracks inFlightLoads + queuedActiveCount and emits loadingCount / isLoading
    assert.match(layerSrc, /const loadingCount = disposed \? 0 : Math\.max\(0, inFlightLoads \+ queuedActiveCount\);/);
    assert.match(layerSrc, /loadingCount,\s*isLoading:\s*loadingCount > 0/);
    assert.match(layerSrc, /if \(!disposed\) emitStats\(\);/);

    // MapView3D and MobileStudio render centered SprayCanPendingLoader while models on land load
    assert.match(map3dSrc, /setThreeLoadingCount\(stats\?\.loadingCount \|\| 0\)/);
    assert.match(map3dSrc, /className="land-models-loading-center"/);
    assert.match(mobileStudioSrc, /ar\.selectedLandLoadState\?\.status === 'loading'/);
    assert.match(mobileStudioSrc, /className="land-models-loading-center"/);

    // CSS centers loader non-blockingly and stacks search popover above map compact buttons
    assert.match(
      cssSrc,
      /\.land-models-loading-center\s*\{[\s\S]*?left:\s*50%;[\s\S]*?top:\s*50%;[\s\S]*?transform:\s*translate\(-50%,\s*-50%\);[\s\S]*?pointer-events:\s*none;/
    );
    assert.match(cssSrc, /\.mobile-map-search-popover\s*\{[\s\S]*?z-index:\s*1250;/);
    assert.match(cssSrc, /\.mobile-map-canvas\[data-search-open="true"\]\s+\.map-compact-fab-row/);
    assert.match(
      cssSrc,
      /\.mobile-map-canvas\[data-search-open="true"\]\s+\.neighbor-edge-arrows-layer/
    );
    assert.match(cssSrc, /\.map3d-stage\[data-search-open="true"\]\s+\.neighbor-edge-arrows-layer/);
  });

  test('4. Map edge-arrow tags hide behind open search popups on both mobile (3D/2D) and desktop MapView3D', async () => {
    const { default: MapView3D } = await loadJsxModule('client/src/components/MapView3D.jsx');

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    // Live React check on desktop MapView3D: typing a matching land opens search dropdown,
    // flips data-search-open="true", hides NeighborEdgeArrowsOverlay, and restores on Escape.
    const deskView = RTL.render(
      React.createElement(MapView3D, {
        parcels: [twinPalmsParcel, suitableParcel],
        sculptures: [],
        userLocation: { lat: 39.7295, lng: -121.8415 },
        viewMode: '3d',
        onSelectParcel: () => {}
      })
    );

    const stageEl = deskView.container.querySelector('.map3d-stage');
    assert.ok(stageEl);
    assert.equal(stageEl.getAttribute('data-search-open'), 'false');

    const inputEl = deskView.getByPlaceholderText(/Search lands, places, addresses/i);
    RTL.fireEvent.change(inputEl, { target: { value: 'Twin' } });

    await RTL.waitFor(() => {
      assert.ok(deskView.container.querySelector('.map3d-search-results'));
      assert.equal(stageEl.getAttribute('data-search-open'), 'true');
      assert.equal(deskView.queryByTestId('neighbor-edge-arrows-layer'), null);
    });

    // Pressing Escape closes the search dropdown and restores data-search-open="false"
    RTL.fireEvent.keyDown(inputEl, { key: 'Escape' });
    await RTL.waitFor(() => {
      assert.equal(deskView.container.querySelector('.map3d-search-results'), null);
      assert.equal(stageEl.getAttribute('data-search-open'), 'false');
    });
    cleanup();

    // Verify mobile 3D (MobileIsometricMap), mobile 2D (MapView), and desktop (MapView3D)
    // all gate NeighborEdgeArrowsOverlay on the search-open / hideFloatingButtons state.
    const mobIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const map2dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView.jsx'),
      'utf8'
    );
    const map3dSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MapView3D.jsx'),
      'utf8'
    );

    assert.match(
      mobIsoSrc,
      /\{!hideControls && !hideFloatingButtons && effectiveShowLabels && \(\s*<NeighborEdgeArrowsOverlay/
    );
    assert.match(
      map2dSrc,
      /\{!hideFloatingButtons && effectiveShowLabels && \(\s*<NeighborEdgeArrowsOverlay/
    );
    assert.match(map3dSrc, /\{!isSearchPopupVisible && \(\s*<NeighborEdgeArrowsOverlay/);
  });
});
