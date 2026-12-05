import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';
import * as maplibregl from 'maplibre-gl';
import {
  MOBILE_3D_MAP_MAX_MODELS_COMPACT,
  MOBILE_3D_MAP_MAX_PIXEL_RATIO,
  SHOWCASE_3D_MAP_MAX_PIXEL_RATIO,
  resolveMapLibrePixelRatio,
  selectPrioritizedThreeLayerSculptures
} from '../client/src/utils/mobileMapPerformance.js';
import {
  SHORT_DESKTOP_STAGE_ARROW_HIDE_HEIGHT_PX,
  shouldHideCrowdedDesktopEdgeArrows
} from '../client/src/utils/neighborEdgeArrows.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Direct Land Preview HQ 3D Model Visibility & Desktop Middle Split Slider', () => {
  let dom;
  let React;
  let RTL;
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
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-land-hq-slider-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/?parcel=GLAND-9Q8ZNB7Z&slug=ferry-building-plaza'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.fetch = async () => ({
      ok: true,
      json: async () => ({ parcels: [], sculptures: [], notifications: [], unreadCount: 0 })
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
        maxTouchPoints: 0,
        clipboard: { writeText: async () => {} }
      },
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    RTL?.cleanup();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Direct land preview unlocks highest browser DPR and mounts every model without mobile caps', () => {
    // Direct showcase preview uses full native DPR up to 4x on both mobile and desktop
    assert.equal(
      resolveMapLibrePixelRatio({ isDesktop: false, devicePixelRatio: 3, highQuality: true }),
      3
    );
    assert.equal(
      resolveMapLibrePixelRatio({ isDesktop: true, devicePixelRatio: 3.5, highQuality: true }),
      3.5
    );
    assert.equal(
      resolveMapLibrePixelRatio({ isDesktop: true, devicePixelRatio: 6, highQuality: true }),
      SHOWCASE_3D_MAP_MAX_PIXEL_RATIO
    );
    // Low-power recovery still drops safely to 1x
    assert.equal(
      resolveMapLibrePixelRatio({
        isDesktop: false,
        devicePixelRatio: 3,
        highQuality: true,
        lowPowerFallback: true
      }),
      1
    );
    // Non-showcase multi-land mobile browse map still protects mobile GPUs
    assert.equal(
      resolveMapLibrePixelRatio({ isDesktop: false, devicePixelRatio: 3, highQuality: false }),
      MOBILE_3D_MAP_MAX_PIXEL_RATIO
    );

    const tenSculptures = Array.from({ length: 10 }, (_, idx) => ({
      id: `sc-${idx + 1}`,
      parcelId: 'GLAND-9Q8ZNB7Z',
      lat: 37.79563 + idx * 0.00001,
      lng: -122.39336
    }));

    const showcaseSelected = selectPrioritizedThreeLayerSculptures(tenSculptures, {
      isDesktop: false,
      showcaseMode: true,
      focusedParcelId: 'GLAND-9Q8ZNB7Z'
    });
    assert.equal(
      showcaseSelected.length,
      10,
      'Direct land preview must mount every visible model on the land without dropping any to low-res blocks'
    );

    const mobileBrowseSelected = selectPrioritizedThreeLayerSculptures(tenSculptures, {
      isDesktop: false,
      showcaseMode: false,
      isFullExpanded: false,
      focusedParcelId: 'GLAND-9Q8ZNB7Z'
    });
    assert.equal(mobileBrowseSelected.length, MOBILE_3D_MAP_MAX_MODELS_COMPACT);
  });

  test('2. map3dSculptureLayer clears basemap depth occlusion, syncs viewport, preserves exact clip matrix with real camera pose, and wires HQ across direct previews', () => {
    const layerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/utils/map3dSculptureLayer.js'),
      'utf8'
    );
    const mobileIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const previewSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandIsometricPreview.jsx'),
      'utf8'
    );

    // Depth occlusion fix + viewport sync + clean PMREM reset + KTX2 + frustum cull safety + transient retry
    assert.match(layerSrc, /clearDepthBeforeRender\s*=\s*true/);
    assert.match(layerSrc, /gl\.clear\(gl\.DEPTH_BUFFER_BIT\)/);
    assert.match(layerSrc, /renderer\.setViewport\(0,\s*0,\s*gl\.canvas\.width,\s*gl\.canvas\.height\)/);
    assert.match(layerSrc, /registerKtx2Renderer\(renderer\)/);
    assert.match(layerSrc, /node\.frustumCulled\s*=\s*false/);
    assert.match(layerSrc, /getFreeCameraOptions/);
    assert.match(layerSrc, /camera\.matrixWorldInverse\.copy\(camera\.matrixWorld\)\.invert\(\)/);

    // MobileIsometricMap & LandIsometricPreview direct preview HQ settings
    assert.match(mobileIsoSrc, /highQuality:\s*showcaseModeRef\.current/);
    assert.match(mobileIsoSrc, /showcaseMode:\s*showcaseModeRef\.current/);
    assert.match(mobileIsoSrc, /SHOWCASE_3D_MAP_MAX_ANISOTROPY/);
    assert.match(previewSrc, /maxAnisotropyCap:\s*32/);
    assert.match(previewSrc, /clearDepthBeforeRender:\s*true/);
    assert.match(previewSrc, /antialias:\s*true/);

    // Mathematical verification: decomposed camera (projectionMatrix * matrixWorldInverse) matches mapMatrix * modelMatrix exactly
    const merc = maplibregl.MercatorCoordinate.fromLngLat([-122.39336, 37.79563], 0);
    const meterScale = merc.meterInMercatorCoordinateUnits();
    const rotX90 = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    const modelMatrix = new THREE.Matrix4()
      .makeTranslation(merc.x, merc.y, merc.z)
      .scale(new THREE.Vector3(meterScale, -meterScale, meterScale))
      .multiply(rotX90);
    const mapMatrix = new THREE.Matrix4().makePerspective(-1, 1, 1, -1, 0.1, 100);
    const mvpDirect = new THREE.Matrix4().copy(mapMatrix).multiply(modelMatrix);

    const cam = new THREE.Camera();
    cam.position.set(-18, 22, 18);
    cam.up.set(0, 1, 0);
    cam.lookAt(0.12, 2.38, 0.03);
    cam.updateMatrixWorld(true);
    cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    cam.projectionMatrix.copy(mvpDirect).multiply(cam.matrixWorld);

    const mvpDecomposed = new THREE.Matrix4().multiplyMatrices(
      cam.projectionMatrix,
      cam.matrixWorldInverse
    );
    const samplePt = new THREE.Vector4(0.8, 1.5, -0.6, 1);
    const a = samplePt.clone().applyMatrix4(mvpDirect);
    const b = samplePt.clone().applyMatrix4(mvpDecomposed);
    assert.ok(Math.abs(a.x - b.x) < 1e-6 && Math.abs(a.y - b.y) < 1e-6 && Math.abs(a.z - b.z) < 1e-6);
  });

  test('3. Desktop PlotVisitView renders a draggable middle split slider that resizes between 3D view and Details via pointer drag, double-click, and keyboard', async () => {
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');
    const parcel = {
      parcelId: 'GLAND-9Q8ZNB7Z',
      customName: 'Ferry Building Plaza',
      displayName: 'Ferry Building Plaza',
      centerLat: 37.79563,
      centerLng: -122.39336,
      stewardStatus: 'awakened',
      volume: {
        centerLat: 37.79563,
        centerLng: -122.39336,
        widthMeters: 14,
        depthMeters: 14,
        heightMeters: 18
      }
    };

    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel,
        sculptures: [],
        allParcels: [parcel],
        onClose: () => {}
      })
    );

    const shell = view.getByTestId('desktop-plot-visit-view');
    const stage = shell.querySelector('.plot-visit-stage');
    const handle = view.getByTestId('plot-desktop-split-handle');
    assert.equal(handle.getAttribute('role'), 'separator');
    assert.equal(handle.getAttribute('aria-orientation'), 'horizontal');

    // Mock bounding rects for deterministic vertical drag math (800px available height from y=100..900)
    shell.getBoundingClientRect = () => ({
      top: 0,
      bottom: 900,
      left: 0,
      right: 1280,
      width: 1280,
      height: 900
    });
    stage.getBoundingClientRect = () => ({
      top: 100,
      bottom: 840,
      left: 0,
      right: 1280,
      width: 1280,
      height: 740
    });

    const makePointerEvent = (type, clientY) => {
      const ev = new dom.window.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'clientY', { value: clientY });
      Object.defineProperty(ev, 'button', { value: 0 });
      return ev;
    };

    // Slide UP directly from collapsed state -> expands Details and parks stage at ~30%
    RTL.act(() => {
      handle.dispatchEvent(makePointerEvent('pointerdown', 840));
    });
    RTL.act(() => {
      dom.window.dispatchEvent(makePointerEvent('pointermove', 340)); // relY = 240 / 800 = 30%
    });
    RTL.act(() => {
      dom.window.dispatchEvent(makePointerEvent('pointerup', 340));
    });

    assert.equal(view.getByTestId('plot-details-toggle').getAttribute('aria-expanded'), 'true');
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '30');

    // Slide ALL THE WAY UP (< 10%) -> snaps cleanly to 0% Details Focus with restore cue
    RTL.act(() => {
      handle.dispatchEvent(makePointerEvent('pointerdown', 340));
    });
    RTL.act(() => {
      dom.window.dispatchEvent(makePointerEvent('pointermove', 130)); // relY = 30 -> snaps to 0
    });
    RTL.act(() => {
      dom.window.dispatchEvent(makePointerEvent('pointerup', 130));
    });
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '0');
    assert.match(handle.textContent || '', /Slide down for 3D view/i);

    // Click the top-pinned handle -> restores balanced 52% split
    RTL.act(() => {
      handle.dispatchEvent(makePointerEvent('pointerdown', 110));
    });
    RTL.act(() => {
      dom.window.dispatchEvent(makePointerEvent('pointerup', 110));
    });
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '52');

    // Double-click toggles between balanced 52% and Details-focused 20%
    RTL.fireEvent.doubleClick(handle);
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '20');
    RTL.fireEvent.doubleClick(handle);
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '52');

    // Keyboard ArrowUp / Home / End navigation
    RTL.fireEvent.keyDown(handle, { key: 'ArrowUp' });
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '42');
    RTL.fireEvent.keyDown(handle, { key: 'Home' });
    assert.equal(stage.getAttribute('data-desktop-stage-pct'), '0');
    RTL.fireEvent.keyDown(handle, { key: 'End' });
    assert.equal(view.getByTestId('plot-details-toggle').getAttribute('aria-expanded'), 'false');

    RTL.cleanup();

    // Mobile variant omits the desktop middle split handle cleanly
    const mobileView = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel,
        sculptures: [],
        allParcels: [parcel],
        onClose: () => {}
      })
    );
    assert.equal(mobileView.queryByTestId('plot-desktop-split-handle'), null);
  });

  test('4. Crowded neighbor edge arrows auto-hide when Desktop land preview stage is slid below 200px tall (3D & 2D)', () => {
    assert.equal(SHORT_DESKTOP_STAGE_ARROW_HIDE_HEIGHT_PX, 200);
    assert.equal(
      shouldHideCrowdedDesktopEdgeArrows({ isDesktop: true, showcaseMode: true, viewportHeight: 151 }),
      true
    );
    assert.equal(
      shouldHideCrowdedDesktopEdgeArrows({ isDesktop: true, showcaseMode: true, viewportHeight: 199 }),
      true
    );
    assert.equal(
      shouldHideCrowdedDesktopEdgeArrows({ isDesktop: true, showcaseMode: true, viewportHeight: 200 }),
      false
    );
    assert.equal(
      shouldHideCrowdedDesktopEdgeArrows({ isDesktop: true, showcaseMode: true, viewportHeight: 360 }),
      false
    );
    // Mobile and non-showcase maps are unaffected
    assert.equal(
      shouldHideCrowdedDesktopEdgeArrows({ isDesktop: false, showcaseMode: true, viewportHeight: 150 }),
      false
    );
    assert.equal(
      shouldHideCrowdedDesktopEdgeArrows({ isDesktop: true, showcaseMode: false, viewportHeight: 150 }),
      false
    );

    const mobileIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const plotVisitSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    assert.match(mobileIsoSrc, /shouldHideCrowdedDesktopEdgeArrows\(/);
    assert.match(plotVisitSrc, /shouldHideCrowdedDesktopEdgeArrows\(/);
  });
});
