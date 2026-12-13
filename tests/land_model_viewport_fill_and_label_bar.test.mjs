import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  computeSculptureIsometricCameraFit,
  computeShowcaseLandCameraFit,
  computeShowcaseModelsCameraFit,
  resolveParcelVolume
} from '../client/src/utils/landPreviewHelpers.js';
import {
  ARTWORK_CALLOUT_UNCLUTTERED_MAX,
  computeCenteredHorizontalScrollLeft,
  resolveAdjacentArtworkSelection,
  selectVisibleCanvasCalloutSculptures,
  shouldDeclutterArtworkCallouts
} from '../client/src/utils/map3dLabelOverlay.js';

const ROOT = process.cwd();

function makeParcel(parcelId, name, { lat = 37.7648, lng = -122.4312, w = 16, d = 16, h = 18, rotationDeg = 0 } = {}) {
  return {
    parcelId,
    customName: name,
    displayName: name,
    centerLat: lat,
    centerLng: lng,
    volume: {
      parcelId,
      centerLat: lat,
      centerLng: lng,
      widthMeters: w,
      depthMeters: d,
      heightMeters: h,
      baseAltitudeM: 0,
      rotationDeg
    }
  };
}

function makeSculpture(id, title, { parcelId = 'GLAND-WAFFLES', lat = 37.7648, lng = -122.4312, dx = 0, dy = 0, dz = 0, scale = 1, dimensions = null, isPendingPreview = false } = {}) {
  return {
    id,
    parcelId,
    title,
    lat,
    lng,
    scale,
    ...(dimensions ? { dimensions } : {}),
    anchorOffset: { dx, dy, dz, yaw: 0 },
    isPendingPreview
  };
}

describe('Land Model Viewport Fill, >3 Label Declutter, Dual-Side Scroll Gradients & Synchronized Menu Scroll', () => {
  let dom;
  let RTL;
  let tmpDir;

  before(async () => {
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
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-land-model-focus-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsx(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      tmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl', 'ethers'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-assets',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  test('1. computeShowcaseModelsCameraFit frames a single model tightly to fill the mobile viewport instead of shrinking it inside a huge land box', () => {
    // Reproduces "Waffles" (16m x 16m x 18m land) containing 1 model "Stare-a-lot" (~1.4m)
    const waffles = makeParcel('GLAND-WAFFLES', 'Waffles', { w: 16, d: 16, h: 18 });
    const vol = resolveParcelVolume(waffles);
    const stareALot = makeSculpture('sc-stare', 'Stare-a-lot', {
      parcelId: 'GLAND-WAFFLES',
      dx: 1.5,
      dz: -1.2,
      dimensions: { width: 1.4, height: 1.5, depth: 1.4 }
    });

    const outerLandFit = computeShowcaseLandCameraFit(vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      topInsetPx: 196,
      bottomInsetPx: 112,
      isMobile: true,
      sculptures: [stareALot],
      fitToModels: false
    });

    const modelFillFit = computeShowcaseModelsCameraFit(vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      topInsetPx: 196,
      bottomInsetPx: 112,
      isMobile: true,
      sculptures: [stareALot]
    });

    assert.ok(outerLandFit && modelFillFit);
    assert.equal(outerLandFit.fittedToModels, false);
    assert.equal(modelFillFit.fittedToModels, true);
    assert.equal(modelFillFit.fittedModelCount, 1);
    assert.ok(
      modelFillFit.zoom >= outerLandFit.zoom + 2.0,
      `Single model should zoom tightly to fill viewport (model z${modelFillFit.zoom} vs outer land z${outerLandFit.zoom})`
    );
    assert.ok(
      modelFillFit.viewportWidthFill >= 0.65 || modelFillFit.viewportHeightFill >= 0.55,
      `Single model frame should fill open stage cleanly (w=${modelFillFit.viewportWidthFill}, h=${modelFillFit.viewportHeightFill})`
    );
    // Centers on the offset model, not the empty land origin
    assert.notEqual(
      modelFillFit.center[0].toFixed(6),
      vol.centerLng.toFixed(6),
      'Camera center must track offset model position'
    );

    // Live Three.js renderedSize refinement once GLB finishes loading
    const largerLiveFit = computeShowcaseModelsCameraFit(vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      topInsetPx: 196,
      bottomInsetPx: 112,
      isMobile: true,
      sculptures: [stareALot],
      getLiveTransform: (id) =>
        id === 'sc-stare'
          ? {
              worldLat: 37.76482,
              worldLng: -122.43118,
              altitudeMeters: 0,
              renderedSize: { x: 4.0, y: 4.5, z: 4.0 }
            }
          : null
    });
    assert.ok(
      largerLiveFit.zoom < modelFillFit.zoom - 0.5,
      `Larger live GLB bounds must adaptively adjust zoom (${largerLiveFit.zoom} < ${modelFillFit.zoom})`
    );

    // Single-model showcase refocus via computeSculptureIsometricCameraFit matches tight viewport fill
    const focusFit = computeSculptureIsometricCameraFit(stareALot, vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      showcaseMode: true,
      topInsetPx: 196,
      bottomInsetPx: 112,
      isMobile: true
    });
    assert.ok(focusFit && focusFit.fittedToModels === true);
    assert.equal(focusFit.zoom, modelFillFit.zoom);
  });

  test('2. computeShowcaseModelsCameraFit frames multi-model clusters tightly, ignores GPS outliers, and falls back on empty lands', () => {
    const hugeLand = makeParcel('GLAND-GALLERY', 'Gallery Plaza', { w: 30, d: 30, h: 20 });
    const vol = resolveParcelVolume(hugeLand);
    const clusterModels = [
      makeSculpture('sc-1', 'Alpha', { parcelId: 'GLAND-GALLERY', dx: -2, dz: -2, dimensions: { width: 1.5, height: 2, depth: 1.5 } }),
      makeSculpture('sc-2', 'Beta', { parcelId: 'GLAND-GALLERY', dx: 2, dz: -2, dimensions: { width: 1.5, height: 2, depth: 1.5 } }),
      makeSculpture('sc-3', 'Gamma', { parcelId: 'GLAND-GALLERY', dx: -2, dz: 2, dimensions: { width: 1.5, height: 2, depth: 1.5 } }),
      makeSculpture('sc-4', 'Delta', { parcelId: 'GLAND-GALLERY', dx: 2, dz: 2, dimensions: { width: 1.5, height: 2, depth: 1.5 } }),
      // Rogue GPS outlier > 1km away
      makeSculpture('sc-outlier', 'Glitch', { parcelId: 'GLAND-GALLERY', lat: 37.78, lng: -122.4312 })
    ];

    const fullLandFit = computeShowcaseLandCameraFit(vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      isMobile: true,
      sculptures: clusterModels,
      fitToModels: false
    });
    const clusterFit = computeShowcaseModelsCameraFit(vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      isMobile: true,
      sculptures: clusterModels
    });

    assert.equal(clusterFit.fittedToModels, true);
    assert.equal(clusterFit.fittedModelCount, 4, 'Must include 4 on-parcel models and ignore 1km GPS outlier');
    assert.ok(
      clusterFit.zoom > fullLandFit.zoom + 1.0,
      `Multi-model cluster inside huge 30m land must zoom tighter (${clusterFit.zoom} > ${fullLandFit.zoom})`
    );

    // Empty land -> seamlessly falls back to full land framing
    const emptyFit = computeShowcaseModelsCameraFit(vol, {
      viewportWidth: 390,
      viewportHeight: 780,
      isMobile: true,
      sculptures: []
    });
    assert.equal(emptyFit.fittedToModels, false);
    assert.equal(emptyFit.fittedModelCount, 0);
    assert.equal(emptyFit.zoom, fullLandFit.zoom);
  });

  test('3. >3 models declutter floating labels while preserving selected model label + pending previews, and centered scroll math clamps cleanly', () => {
    assert.equal(ARTWORK_CALLOUT_UNCLUTTERED_MAX, 3);

    const three = [
      makeSculpture('sc-1', 'One'),
      makeSculpture('sc-2', 'Two'),
      makeSculpture('sc-3', 'Three')
    ];
    assert.equal(shouldDeclutterArtworkCallouts(three), false);
    assert.deepEqual(
      selectVisibleCanvasCalloutSculptures(three, { selectedSculptureId: '' }).map((s) => s.id),
      ['sc-1', 'sc-2', 'sc-3']
    );

    const fiveWithPending = [
      ...three,
      makeSculpture('sc-4', 'Four'),
      makeSculpture('sc-5', 'Five'),
      makeSculpture('pending-preview:req-1', 'Pending Dragon', { isPendingPreview: true })
    ];
    assert.equal(shouldDeclutterArtworkCallouts(fiveWithPending), true);

    // No model selected -> 0 cluttered regular labels, pending preview still visible
    assert.deepEqual(
      selectVisibleCanvasCalloutSculptures(fiveWithPending, { selectedSculptureId: '' }).map((s) => s.id),
      ['pending-preview:req-1']
    );

    // Model #4 selected -> ONLY model #4 + pending preview render floating callouts + leader lines
    assert.deepEqual(
      selectVisibleCanvasCalloutSculptures(fiveWithPending, { selectedSculptureId: 'sc-4' }).map((s) => s.id),
      ['sc-4', 'pending-preview:req-1']
    );

    // Switching to model #2 -> switches floating callout cleanly to model #2
    assert.deepEqual(
      selectVisibleCanvasCalloutSculptures(fiveWithPending, { selectedSculptureId: 'sc-2' }).map((s) => s.id),
      ['sc-2', 'pending-preview:req-1']
    );

    // Horizontal centering scroll math
    assert.equal(
      computeCenteredHorizontalScrollLeft({
        containerWidth: 240,
        scrollWidth: 760,
        itemOffsetLeft: 0,
        itemWidth: 100
      }),
      0
    );
    assert.equal(
      computeCenteredHorizontalScrollLeft({
        containerWidth: 240,
        scrollWidth: 760,
        itemOffsetLeft: 380,
        itemWidth: 120
      }),
      320 // 380 - (240 - 120)/2 = 320
    );
    assert.equal(
      computeCenteredHorizontalScrollLeft({
        containerWidth: 240,
        scrollWidth: 760,
        itemOffsetLeft: 700,
        itemWidth: 100
      }),
      520 // clamped to maxScroll = 760 - 240
    );
    assert.equal(
      computeCenteredHorizontalScrollLeft({
        containerWidth: 400,
        scrollWidth: 300,
        itemOffsetLeft: 120,
        itemWidth: 80
      }),
      0
    );

    // Circular prev/next artwork stepper selection (ignores hidden & pending previews)
    const stepperList = [
      ...fiveWithPending,
      makeSculpture('sc-hidden', 'Hidden Model')
    ];
    stepperList[stepperList.length - 1].hidden = true;
    const firstFromNone = resolveAdjacentArtworkSelection(stepperList, '', 1);
    assert.equal(firstFromNone.sculpture?.id, 'sc-1');
    assert.equal(firstFromNone.index, 0);
    assert.equal(firstFromNone.total, 5);

    const lastFromNone = resolveAdjacentArtworkSelection(stepperList, '', -1);
    assert.equal(lastFromNone.sculpture?.id, 'sc-5');
    assert.equal(lastFromNone.index, 4);
    assert.equal(lastFromNone.total, 5);

    const wrapNext = resolveAdjacentArtworkSelection(stepperList, 'sc-5', 1);
    assert.equal(wrapNext.sculpture?.id, 'sc-1');
    assert.equal(wrapNext.index, 0);

    const wrapPrev = resolveAdjacentArtworkSelection(stepperList, 'sc-1', -1);
    assert.equal(wrapPrev.sculpture?.id, 'sc-5');
    assert.equal(wrapPrev.index, 4);
  });

  test('4. PlotVisitView with >3 models declutters canvas labels, scrolls bottom object menu to selected item with dual-side gradients, refocuses camera, and draws leader line to its label', async () => {
    const { default: PlotVisitView } = await loadJsx('client/src/components/PlotVisitView.jsx');
    const parcel = makeParcel('GLAND-CROWD5', 'Neon Sculpture Park');
    const fiveSculptures = [
      makeSculpture('sc-1', 'Crystal Fox', { parcelId: 'GLAND-CROWD5', dx: -4, dz: -3 }),
      makeSculpture('sc-2', 'Laser Moth', { parcelId: 'GLAND-CROWD5', dx: -2, dz: 1 }),
      makeSculpture('sc-3', 'Chrome Owl', { parcelId: 'GLAND-CROWD5', dx: 0, dz: -2 }),
      makeSculpture('sc-4', 'Stare-a-lot', { parcelId: 'GLAND-CROWD5', dx: 2, dz: 2 }),
      makeSculpture('sc-5', 'Vapor Dragon', { parcelId: 'GLAND-CROWD5', dx: 4, dz: -1 })
    ];

    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel,
        sculptures: fiveSculptures,
        user: null,
        userLocation: { lat: 37.7648, lng: -122.4312 },
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    const mapRoot = view.getByTestId('mobile-iso-3d-map');
    assert.equal(mapRoot.getAttribute('data-decluttered-labels'), 'true');
    // Initially uncluttered: 0 floating artwork labels on canvas, all 5 models cleanly listed at bottom
    assert.equal(view.queryAllByTestId('plot-artwork-label').length, 0);
    const artworkTabs = view.getAllByTestId('plot-tab-artwork');
    assert.equal(artworkTabs.length, 5);

    const scrollWrap = view.getByTestId('plot-selector-scroll-wrap');
    assert.equal(scrollWrap.getAttribute('data-many-objects'), 'true');
    assert.ok(scrollWrap.classList.contains('is-many-objects'));

    // Crowded (>3 models) bar shows compact subtle index counter & prev/next stepper
    const stepper = view.getByTestId('plot-object-stepper');
    const prevBtn = view.getByTestId('plot-object-prev-btn');
    const nextBtn = view.getByTestId('plot-object-next-btn');
    const counter = view.getByTestId('plot-object-counter');
    assert.equal(stepper.getAttribute('data-total-count'), '5');
    assert.equal(stepper.getAttribute('data-current-index'), '0');
    assert.equal((counter.textContent || '').trim(), '– / 5');

    const tablist = scrollWrap.querySelector('[role="tablist"]');
    assert.ok(tablist);

    // Mock horizontal overflow layout (240px viewport over 760px pill strip) + smooth scrollTo tracker
    let mockScrollLeft = 0;
    const scrollToCalls = [];
    Object.defineProperty(tablist, 'clientWidth', { configurable: true, get: () => 240 });
    Object.defineProperty(tablist, 'scrollWidth', { configurable: true, get: () => 760 });
    Object.defineProperty(tablist, 'scrollLeft', {
      configurable: true,
      get: () => mockScrollLeft,
      set: (v) => {
        mockScrollLeft = v;
      }
    });
    tablist.scrollTo = (opts) => {
      scrollToCalls.push(opts);
      if (opts && Number.isFinite(Number(opts.left))) {
        mockScrollLeft = Number(opts.left);
      }
    };

    const allTabs = Array.from(tablist.children);
    allTabs.forEach((btn, idx) => {
      Object.defineProperty(btn, 'offsetLeft', { configurable: true, get: () => idx * 124 });
      Object.defineProperty(btn, 'offsetWidth', { configurable: true, get: () => 116 });
    });

    // Click Model #4 ("Stare-a-lot", child index 4 => offsetLeft 496, offsetWidth 116 => centered left = 496 - (240-116)/2 = 434)
    await RTL.act(async () => {
      RTL.fireEvent.click(artworkTabs[3]);
    });

    assert.equal(mapRoot.getAttribute('data-focused-sculpture-id'), 'sc-4');
    assert.equal(mapRoot.getAttribute('data-focus-sculpture-tick'), '1');

    // Bottom menu scrolled smoothly to center Model #4 AND both left & right edge gradients are active!
    assert.ok(scrollToCalls.length >= 1, 'Expected smooth scrollTo call on object menu');
    const lastScrollCall = scrollToCalls[scrollToCalls.length - 1];
    assert.equal(lastScrollCall.behavior, 'smooth');
    assert.equal(lastScrollCall.left, 434);
    assert.equal(mockScrollLeft, 434);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'true');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'true');
    assert.ok(scrollWrap.classList.contains('has-scroll-left'));
    assert.ok(scrollWrap.classList.contains('has-scroll-right'));

    // Exactly 1 floating callout label + leader line render pointing directly to Model #4!
    const labelsFor4 = view.getAllByTestId('plot-artwork-label');
    assert.equal(labelsFor4.length, 1);
    assert.equal(labelsFor4[0].getAttribute('data-sculpture-id'), 'sc-4');
    const leadersFor4 = view.getAllByTestId('plot-artwork-leader-line');
    assert.equal(leadersFor4.length, 1);
    assert.equal(leadersFor4[0].getAttribute('data-sculpture-id'), 'sc-4');

    // Select Model #2 ("Laser Moth", child index 2 => offsetLeft 248 => centered left = 248 - 62 = 186)
    await RTL.act(async () => {
      RTL.fireEvent.click(artworkTabs[1]);
    });
    assert.equal(mapRoot.getAttribute('data-focused-sculpture-id'), 'sc-2');
    assert.equal(mapRoot.getAttribute('data-focus-sculpture-tick'), '2');
    assert.equal(mockScrollLeft, 186);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'true');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'true');

    const labelsFor2 = view.getAllByTestId('plot-artwork-label');
    assert.equal(labelsFor2.length, 1);
    assert.equal(labelsFor2[0].getAttribute('data-sculpture-id'), 'sc-2');
    const leadersFor2 = view.getAllByTestId('plot-artwork-leader-line');
    assert.equal(leadersFor2.length, 1);
    assert.equal(leadersFor2[0].getAttribute('data-sculpture-id'), 'sc-2');

    // Clicking the Land tab resets focus to the Land, clears floating clutter, and scrolls bar back to start
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('plot-tab-land'));
    });
    assert.equal(mapRoot.getAttribute('data-focused-sculpture-id'), '');
    assert.equal(view.queryAllByTestId('plot-artwork-label').length, 0);
    assert.equal((counter.textContent || '').trim(), '– / 5');
    assert.equal(mockScrollLeft, 0);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'false');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'true');

    // Prev/Next stepper buttons cycle cleanly across all 5 models with live counter, refocus, scroll & leader line
    await RTL.act(async () => {
      RTL.fireEvent.click(nextBtn);
    });
    assert.equal(mapRoot.getAttribute('data-focused-sculpture-id'), 'sc-1');
    assert.equal((counter.textContent || '').trim(), '1 / 5');
    assert.equal(view.getAllByTestId('plot-artwork-label')[0].getAttribute('data-sculpture-id'), 'sc-1');

    // Prev from #1 wraps circularly to #5 ("Vapor Dragon") and scrolls to end of menu
    await RTL.act(async () => {
      RTL.fireEvent.click(prevBtn);
    });
    assert.equal(mapRoot.getAttribute('data-focused-sculpture-id'), 'sc-5');
    assert.equal((counter.textContent || '').trim(), '5 / 5');
    assert.equal(view.getAllByTestId('plot-artwork-label')[0].getAttribute('data-sculpture-id'), 'sc-5');
    assert.equal(mockScrollLeft, 520);
    assert.equal(scrollWrap.getAttribute('data-can-scroll-left'), 'true');
    assert.equal(scrollWrap.getAttribute('data-can-scroll-right'), 'false');

    // Stepper stays hidden on lands with <=3 models (no visual clutter on small lands)
    view.unmount();
    const smallView = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel,
        sculptures: fiveSculptures.slice(0, 3),
        user: null,
        userLocation: { lat: 37.7648, lng: -122.4312 },
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );
    assert.equal(smallView.queryByTestId('plot-object-stepper'), null);
    assert.equal(smallView.getAllByTestId('plot-artwork-label').length, 3);
  });

  test('5. Source and CSS wiring preserve model-fill showcase framing, 3D tap picking, and symmetrical dual-side scroll gradients', () => {
    const mapSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const plotSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    assert.match(mapSrc, /fitToModels:\s*true/, 'Showcase camera fit must fill viewport with models');
    assert.match(
      mapSrc,
      /reframeActiveShowcaseTarget/,
      'Passive layout refits must honor active selected sculpture without snapping back out'
    );
    assert.match(
      mapSrc,
      /latestSculptureHitTargetsRef/,
      '3D click handler must pick all on-parcel models even when >3 labels are decluttered'
    );
    assert.match(
      mapSrc,
      /selectVisibleCanvasCalloutSculptures/,
      'MobileIsometricMap must declutter floating labels when >3 models exist'
    );
    assert.match(
      plotSrc,
      /computeCenteredHorizontalScrollLeft/,
      'PlotVisitView must smoothly center selected items in the bottom side-scrolling object bar'
    );
    assert.match(
      plotSrc,
      /selectVisibleCanvasCalloutSculptures/,
      'PlotVisitView 2D overlay must also declutter floating labels when >3 models exist'
    );
    assert.match(
      cssSrc,
      /\.plot-visit-selector-pills-wrap\.is-many-objects\.has-scroll-left:not\(\.has-scroll-right\)::after/,
      'Many-objects scroll list must render symmetrical depth gradients without overriding full opacity when both edges scroll'
    );
    assert.match(
      cssSrc,
      /\.plot-visit-selector-pills\s*\{[^}]*scroll-behavior:\s*smooth/,
      'Bottom object list must support smooth horizontal scrolling'
    );
  });
});
