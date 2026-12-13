import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  computeIsometricCameraFit,
  computeSculptureIsometricCameraFit,
  resolveParcelVolume
} from '../client/src/utils/landPreviewHelpers.js';
import {
  computeCenteredCardScrollTop,
  computeScrollEdgeFadeState,
  filterIsolatedFocusedSculptures,
  resolveObjectCardTapAction,
  resolveScrollSpotlightState,
  SCROLL_RETURN_ALL_PILL_MIN_TOP_PX,
  SCROLL_SPOTLIGHT_TOP_RETURN_PX,
  shouldShowReturnToAllObjectsPill
} from '../client/src/utils/nearbyScrollSpotlight.js';

const ROOT = process.cwd();

function makeParcel(parcelId, name, { lat = 39.7285, lng = -121.8375, w = 16, d = 16, h = 18 } = {}) {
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
      rotationDeg: 0
    }
  };
}

function makeSculpture(
  id,
  title,
  {
    parcelId = 'GLAND-STIBBLEZ',
    lat = 39.7285,
    lng = -121.8375,
    dx = 0,
    dy = 0,
    dz = 0,
    distanceMeters = 7,
    dimensions = { width: 1.4, height: 1.6, depth: 1.4 },
    modelType = 'voxel',
    voxelCount = 319
  } = {}
) {
  return {
    id,
    parcelId,
    title,
    description: `${title} description`,
    lat,
    lng,
    distanceMeters,
    dimensions,
    modelType,
    voxelCount,
    anchorOffset: { dx, dy, dz, yaw: 0 }
  };
}

describe('Nearby Objects Scroll Spotlight, Tight 3D Object Framing & Label Isolation', () => {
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
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-nearby-scroll-spotlight-'));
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

  test('1. Pure spotlight helpers stay in Land overview at top, target centered object on scroll, and isolate cleanly', () => {
    const itemsAtScroll = (scrollTop) => [
      { id: 'sc-bunny', parcelId: 'GLAND-STIBBLEZ', top: 100 - scrollTop, bottom: 200 - scrollTop },
      { id: 'sc-live', parcelId: 'GLAND-STIBBLEZ', top: 210 - scrollTop, bottom: 310 - scrollTop },
      { id: 'sc-cheese', parcelId: 'GLAND-STIBBLEZ', top: 320 - scrollTop, bottom: 420 - scrollTop }
    ];

    // At top -> Land overview (shows all objects)
    const atTop = resolveScrollSpotlightState({
      scrollTop: 0,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'objects',
      items: itemsAtScroll(0)
    });
    assert.equal(atTop.mode, 'land-overview');
    assert.equal(atTop.focusedSculptureId, '');

    // Within top return threshold -> still Land overview
    const nearTop = resolveScrollSpotlightState({
      scrollTop: SCROLL_SPOTLIGHT_TOP_RETURN_PX,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'objects',
      items: itemsAtScroll(SCROLL_SPOTLIGHT_TOP_RETURN_PX)
    });
    assert.equal(nearTop.mode, 'land-overview');

    // Scrolled down onto card #1 -> Bunny Wailer-Leaf centered
    const onFirst = resolveScrollSpotlightState({
      scrollTop: 42,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'objects',
      items: itemsAtScroll(42)
    });
    assert.equal(onFirst.mode, 'object-focus');
    assert.equal(onFirst.focusedSculptureId, 'sc-bunny');
    assert.equal(onFirst.focusedParcelId, 'GLAND-STIBBLEZ');

    // Scrolled down onto card #2 -> Live demo centered
    const onSecond = resolveScrollSpotlightState({
      scrollTop: 145,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'objects',
      items: itemsAtScroll(145)
    });
    assert.equal(onSecond.mode, 'object-focus');
    assert.equal(onSecond.focusedSculptureId, 'sc-live');

    // Scrolled down onto card #3 -> Big cheese centered
    const onThird = resolveScrollSpotlightState({
      scrollTop: 255,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'objects',
      items: itemsAtScroll(255)
    });
    assert.equal(onThird.mode, 'object-focus');
    assert.equal(onThird.focusedSculptureId, 'sc-cheese');

    // Lands tab: Land header centered keeps Land overview; scrolling into sculptures spotlights sculpture
    const landsHeaderFocused = resolveScrollSpotlightState({
      scrollTop: 120,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'lands',
      items: [{ id: 'sc-live', parcelId: 'GLAND-STIBBLEZ', top: 180, bottom: 260 }],
      landHeaderRects: [{ top: 90, bottom: 140 }]
    });
    assert.equal(landsHeaderFocused.mode, 'land-overview');

    const landsSculptureFocused = resolveScrollSpotlightState({
      scrollTop: 220,
      containerTop: 0,
      containerHeight: 240,
      listTab: 'lands',
      items: [{ id: 'sc-live', parcelId: 'GLAND-STIBBLEZ', top: 80, bottom: 165 }],
      landHeaderRects: [{ top: -110, bottom: -50 }]
    });
    assert.equal(landsSculptureFocused.mode, 'object-focus');
    assert.equal(landsSculptureFocused.focusedSculptureId, 'sc-live');

    // Scroll edge fade calculations
    assert.deepEqual(
      computeScrollEdgeFadeState({ scrollTop: 0, scrollHeight: 520, clientHeight: 240 }),
      { canScrollUp: false, canScrollDown: true }
    );
    assert.deepEqual(
      computeScrollEdgeFadeState({ scrollTop: 140, scrollHeight: 520, clientHeight: 240 }),
      { canScrollUp: true, canScrollDown: true }
    );
    assert.deepEqual(
      computeScrollEdgeFadeState({ scrollTop: 280, scrollHeight: 520, clientHeight: 240 }),
      { canScrollUp: true, canScrollDown: false }
    );

    // Sculpture isolation filter
    const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    assert.deepEqual(
      filterIsolatedFocusedSculptures(list, { isolateFocusedSculpture: false, focusedSculptureId: 'b' }),
      list
    );
    assert.deepEqual(
      filterIsolatedFocusedSculptures(list, { isolateFocusedSculpture: true, focusedSculptureId: 'b' }),
      [{ id: 'b' }]
    );
    assert.deepEqual(
      filterIsolatedFocusedSculptures(list, { isolateFocusedSculpture: true, focusedSculptureId: 'missing' }),
      list
    );
  });

  test('2. Tight scroll-focused 3D camera fit centers squarely on the scrolled object and fills most of the mobile 3D viewport', () => {
    const land = makeParcel('GLAND-STIBBLEZ', 'Stibblez Land', { w: 16, d: 16, h: 18 });
    const vol = resolveParcelVolume(land);
    const liveDemo = makeSculpture('sc-live-demo', 'Live demo', {
      parcelId: 'GLAND-STIBBLEZ',
      dx: 3.2,
      dz: -2.4,
      dimensions: { width: 1.5, height: 1.5, depth: 1.5 }
    });

    const outerLandFit = computeIsometricCameraFit(vol, {
      viewportWidth: 380,
      viewportHeight: 380,
      viewMode: 'isometric'
    });
    const tightObjectFit = computeSculptureIsometricCameraFit(liveDemo, vol, {
      viewportWidth: 380,
      viewportHeight: 380,
      showcaseMode: true,
      topInsetPx: 50,
      bottomInsetPx: 36,
      isMobile: true,
      maxZoom: 23.4
    });

    assert.ok(outerLandFit && tightObjectFit);
    assert.equal(tightObjectFit.fittedToModels, true);
    assert.ok(
      tightObjectFit.zoom >= outerLandFit.zoom + 2.0,
      `Focused object must zoom tightly into viewport (object z${tightObjectFit.zoom} vs land z${outerLandFit.zoom})`
    );
    assert.ok(
      tightObjectFit.viewportWidthFill >= 0.6 || tightObjectFit.viewportHeightFill >= 0.6,
      `Focused object must take up most of the open 3D view (w=${tightObjectFit.viewportWidthFill}, h=${tightObjectFit.viewportHeightFill})`
    );
    assert.notEqual(
      tightObjectFit.center[0].toFixed(6),
      vol.centerLng.toFixed(6),
      'Camera center must track offset object coordinates rather than empty land center'
    );
  });

  test('3. MobileMapSheet Nearby Objects scroll fades non-targeted cards, isolates focused object & hides other labels, and restores all objects on return to top', async () => {
    const { default: MobileMapSheet } = await loadJsx(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const stibblez = makeParcel('GLAND-STIBBLEZ', 'Stibblez Land', { lat: 39.7285, lng: -121.8375 });
    const burgery = makeParcel('GLAND-BURGERY', 'BURGERY Bridge', { lat: 39.7289, lng: -121.8371 });
    const sculptures = [
      makeSculpture('sc-bunny', 'Bunny Wailer-Leaf', {
        parcelId: 'GLAND-STIBBLEZ',
        dx: -2,
        dz: 1,
        distanceMeters: 7,
        modelType: 'custom-3d'
      }),
      makeSculpture('sc-live-demo', 'Live demo', {
        parcelId: 'GLAND-STIBBLEZ',
        dx: 2,
        dz: -1,
        distanceMeters: 7.5
      }),
      makeSculpture('sc-big-cheese', 'Big cheese', {
        parcelId: 'GLAND-STIBBLEZ',
        dx: 0,
        dz: 3,
        distanceMeters: 8
      }),
      makeSculpture('sc-burgery-1', 'Burger Monument', {
        parcelId: 'GLAND-BURGERY',
        lat: 39.7289,
        lng: -121.8371,
        distanceMeters: 34
      })
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: [stibblez, burgery],
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        initialListTab: 'objects',
        onClose: () => {}
      })
    );

    const listEl = view.getByTestId('mobile-nearest-lands-list');
    const shellEl = view.getByTestId('mobile-map-list-shell');
    const mapEl = view.getByTestId('mobile-iso-3d-map');
    const cards = view.getAllByTestId('nearby-object-item');
    assert.equal(cards.length, 4);

    // 1) Initial resting state at top of view -> Land overview shows ALL objects & Land label
    assert.equal(listEl.getAttribute('data-scroll-spotlight-active'), 'false');
    assert.equal(mapEl.getAttribute('data-isolate-focused-sculpture'), 'false');
    assert.ok(view.getByTestId('plot-land-label'), 'Land label must be visible at top overview');
    assert.equal(
      view.getAllByTestId('plot-artwork-label').length,
      3,
      'All 3 objects on Stibblez Land should have labels at top overview'
    );
    assert.equal(
      view.getByTestId('mobile-objects-land-overview-pill').getAttribute('data-overview-active'),
      'true'
    );
    for (const c of cards) {
      assert.equal(c.getAttribute('data-scroll-focused'), 'false');
      assert.equal(c.getAttribute('data-scroll-faded'), 'false');
    }

    // Wire realistic mobile bottom-list geometry (240px visible viewport, 560px scrollHeight)
    let mockScrollTop = 0;
    Object.defineProperty(listEl, 'scrollTop', {
      configurable: true,
      get: () => mockScrollTop,
      set: (v) => {
        mockScrollTop = Number(v) || 0;
      }
    });
    Object.defineProperty(listEl, 'clientHeight', { configurable: true, value: 240 });
    Object.defineProperty(listEl, 'scrollHeight', { configurable: true, value: 580 });
    listEl.getBoundingClientRect = () => ({
      top: 500,
      bottom: 740,
      left: 0,
      right: 390,
      width: 390,
      height: 240
    });
    const baseOffsets = [100, 210, 320, 430];
    cards.forEach((card, idx) => {
      card.getBoundingClientRect = () => ({
        top: 500 + baseOffsets[idx] - mockScrollTop,
        bottom: 500 + baseOffsets[idx] + 98 - mockScrollTop,
        left: 12,
        right: 378,
        width: 366,
        height: 98
      });
    });

    // 2) Scroll down to "Live demo" (card index 1 -> center at 500 + 259 - 140 = 619 vs viewport center 620)
    mockScrollTop = 140;
    RTL.fireEvent.scroll(listEl);

    assert.equal(listEl.getAttribute('data-scroll-spotlight-active'), 'true');
    assert.equal(listEl.getAttribute('data-scroll-focused-sculpture-id'), 'sc-live-demo');
    assert.equal(shellEl.getAttribute('data-fade-top'), 'true');
    assert.equal(shellEl.getAttribute('data-fade-bottom'), 'true');

    // Bottom cards: ONLY "Live demo" is crisp/targeted, ALL others are faded
    assert.equal(cards[0].getAttribute('data-scroll-faded'), 'true');
    assert.equal(cards[1].getAttribute('data-scroll-focused'), 'true');
    assert.equal(cards[1].getAttribute('data-scroll-faded'), 'false');
    assert.equal(cards[2].getAttribute('data-scroll-faded'), 'true');
    assert.equal(cards[3].getAttribute('data-scroll-faded'), 'true');

    // 3D map: isolates "Live demo", advances sculpture focus tick, hides Land label & other artwork labels
    assert.equal(mapEl.getAttribute('data-isolate-focused-sculpture'), 'true');
    assert.equal(mapEl.getAttribute('data-focused-sculpture-id'), 'sc-live-demo');
    assert.equal(Number(mapEl.getAttribute('data-focus-sculpture-tick')), 1);
    assert.equal(
      view.queryByTestId('plot-land-label'),
      null,
      'Primary land label must hide while single scrolled object is targeted'
    );
    const isolatedCallouts = view.getAllByTestId('plot-artwork-label');
    assert.equal(isolatedCallouts.length, 1, 'Only the targeted object label must remain visible');
    assert.equal(isolatedCallouts[0].getAttribute('data-sculpture-id'), 'sc-live-demo');

    // 3) Scroll down further to an object on a DIFFERENT Land ("Burger Monument" on GLAND-BURGERY)
    mockScrollTop = 360;
    RTL.fireEvent.scroll(listEl);

    assert.equal(listEl.getAttribute('data-scroll-focused-sculpture-id'), 'sc-burgery-1');
    assert.equal(cards[3].getAttribute('data-scroll-focused'), 'true');
    assert.equal(cards[1].getAttribute('data-scroll-faded'), 'true');
    assert.equal(mapEl.getAttribute('data-focused-parcel-id'), 'GLAND-BURGERY');
    assert.equal(mapEl.getAttribute('data-focused-sculpture-id'), 'sc-burgery-1');
    assert.equal(Number(mapEl.getAttribute('data-focus-sculpture-tick')), 2);
    const burgeryCallouts = view.getAllByTestId('plot-artwork-label');
    assert.equal(burgeryCallouts.length, 1);
    assert.equal(burgeryCallouts[0].getAttribute('data-sculpture-id'), 'sc-burgery-1');

    // 4) Scroll back to the top where they targeted the Land -> restores original Land & ALL objects/labels
    const focusTickBeforeReturn = Number(mapEl.getAttribute('data-focus-tick'));
    mockScrollTop = 0;
    RTL.fireEvent.scroll(listEl);

    assert.equal(listEl.getAttribute('data-scroll-spotlight-active'), 'false');
    assert.equal(listEl.getAttribute('data-scroll-focused-sculpture-id'), '');
    assert.equal(mapEl.getAttribute('data-isolate-focused-sculpture'), 'false');
    assert.equal(mapEl.getAttribute('data-focused-parcel-id'), 'GLAND-STIBBLEZ');
    assert.ok(
      Number(mapEl.getAttribute('data-focus-tick')) > focusTickBeforeReturn,
      'Returning to top must trigger Land camera refit'
    );
    assert.ok(view.getByTestId('plot-land-label'), 'Land label must reappear at top');
    assert.equal(
      view.getAllByTestId('plot-artwork-label').length,
      3,
      'All 3 objects on Stibblez Land must reappear when returning to top'
    );
    for (const c of cards) {
      assert.equal(c.getAttribute('data-scroll-faded'), 'false');
      assert.equal(c.getAttribute('data-scroll-focused'), 'false');
    }

    // 5) Clicking Fit button while scrolled down also resets back to top Land overview
    mockScrollTop = 140;
    RTL.fireEvent.scroll(listEl);
    assert.equal(mapEl.getAttribute('data-isolate-focused-sculpture'), 'true');
    RTL.fireEvent.click(view.getByTestId('mobile-map-fit-btn'));
    assert.equal(mapEl.getAttribute('data-isolate-focused-sculpture'), 'false');
    assert.equal(listEl.getAttribute('data-scroll-spotlight-active'), 'false');
    assert.equal(mockScrollTop, 0);
  });

  test('4. CSS and MobileIsometricMap wiring enforce clean bottom fade gradients, spotlight styling, and 3D isolation', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    const isoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );

    assert.match(css, /\.mobile-map-list-shell::before/);
    assert.match(css, /\.mobile-map-list-shell::after/);
    assert.match(css, /\.mobile-map-list\.has-object-spotlight-list[\s\S]*?scroll-snap-type:\s*y proximity/);
    assert.match(css, /\.mobile-nearby-object-card[\s\S]*?scroll-snap-align:\s*center/);
    assert.match(css, /\.mobile-land-sculpture-item\.is-scroll-focused[\s\S]*?opacity:\s*1/);
    assert.match(css, /\.mobile-land-sculpture-item\.is-scroll-faded[\s\S]*?opacity:\s*0\.24/);

    // Verify 3D map isolates sculpture source, hides secondary labels & hides neighbor arrows when isolating
    assert.match(isoSrc, /filterIsolatedFocusedSculptures/);
    assert.match(isoSrc, /const secondaryLabelsToDraw = isIsolating \? \[\] : pendingLabels;/);
    assert.match(isoSrc, /arrows=\{isIsolatingFocusedSculpture \? \[\] : neighborArrows\}/);
    assert.match(css, /\.mobile-map-return-all-pill/);
    assert.match(css, /\.mobile-scroll-focus-cue/);
  });

  test('5. Pure helpers govern floating return-to-all pill visibility, two-tap faded card decisions, and centered card scroll math', () => {
    // Return-to-all pill only shows once scrolled past min threshold while focusing an object
    assert.equal(
      shouldShowReturnToAllObjectsPill({ scrollTop: 0, focusedSculptureId: '' }),
      false
    );
    assert.equal(
      shouldShowReturnToAllObjectsPill({
        scrollTop: SCROLL_RETURN_ALL_PILL_MIN_TOP_PX - 10,
        focusedSculptureId: 'sc-1'
      }),
      false
    );
    assert.equal(
      shouldShowReturnToAllObjectsPill({
        scrollTop: SCROLL_RETURN_ALL_PILL_MIN_TOP_PX,
        focusedSculptureId: ''
      }),
      false
    );
    assert.equal(
      shouldShowReturnToAllObjectsPill({
        scrollTop: SCROLL_RETURN_ALL_PILL_MIN_TOP_PX,
        focusedSculptureId: 'sc-1'
      }),
      true
    );

    // Two-tap faded card decision
    assert.equal(
      resolveObjectCardTapAction({ sculptureId: 'sc-1', scrollFocusedSculptureId: '' }),
      'open-details',
      'At top overview (no faded cards), first tap opens details immediately'
    );
    assert.equal(
      resolveObjectCardTapAction({ sculptureId: 'sc-2', scrollFocusedSculptureId: 'sc-1' }),
      'focus-preview',
      'Tapping a faded card centers and previews it in 3D first'
    );
    assert.equal(
      resolveObjectCardTapAction({ sculptureId: 'sc-2', scrollFocusedSculptureId: 'sc-2' }),
      'open-details',
      'Second tap on the focused card opens full details'
    );

    // Centered scroll math clamps safely above top Land-overview return threshold
    const card0Top = computeCenteredCardScrollTop({
      containerScrollTop: 140,
      containerTop: 500,
      containerHeight: 240,
      itemTop: 500 + 100 - 140,
      itemHeight: 98,
      maxScrollTop: 340
    });
    assert.ok(
      card0Top >= SCROLL_SPOTLIGHT_TOP_RETURN_PX + 8,
      `Centering card 0 must stay inside spotlight zone (${card0Top})`
    );
    const card2Top = computeCenteredCardScrollTop({
      containerScrollTop: 140,
      containerTop: 500,
      containerHeight: 240,
      itemTop: 500 + 320 - 140,
      itemHeight: 98,
      maxScrollTop: 340
    });
    assert.equal(card2Top, 249);
  });

  test('6. MobileMapSheet shows floating 1-tap "↑ All objects" pill when scrolled deep and supports two-tap faded card preview', async () => {
    const { default: MobileMapSheet } = await loadJsx(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const stibblez = makeParcel('GLAND-STIBBLEZ', 'Stibblez Land', { lat: 39.7285, lng: -121.8375 });
    const burgery = makeParcel('GLAND-BURGERY', 'BURGERY Bridge', { lat: 39.7289, lng: -121.8371 });
    const sculptures = [
      makeSculpture('sc-bunny', 'Bunny Wailer-Leaf', {
        parcelId: 'GLAND-STIBBLEZ',
        dx: -2,
        dz: 1,
        distanceMeters: 7
      }),
      makeSculpture('sc-live-demo', 'Live demo', {
        parcelId: 'GLAND-STIBBLEZ',
        dx: 2,
        dz: -1,
        distanceMeters: 7.5
      }),
      makeSculpture('sc-big-cheese', 'Big cheese', {
        parcelId: 'GLAND-STIBBLEZ',
        dx: 0,
        dz: 3,
        distanceMeters: 8
      }),
      makeSculpture('sc-burgery-1', 'Burger Monument', {
        parcelId: 'GLAND-BURGERY',
        lat: 39.7289,
        lng: -121.8371,
        distanceMeters: 34
      })
    ];

    const openedIds = [];
    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: [stibblez, burgery],
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        initialListTab: 'objects',
        onSelectSculpture: (sc) => {
          if (sc?.id) openedIds.push(sc.id);
        },
        onClose: () => {}
      })
    );

    const listEl = view.getByTestId('mobile-nearest-lands-list');
    const mapEl = view.getByTestId('mobile-iso-3d-map');
    const cards = view.getAllByTestId('nearby-object-item');

    let mockScrollTop = 0;
    Object.defineProperty(listEl, 'scrollTop', {
      configurable: true,
      get: () => mockScrollTop,
      set: (v) => {
        mockScrollTop = Number(v) || 0;
      }
    });
    listEl.scrollTo = ({ top } = {}) => {
      mockScrollTop = Number(top) || 0;
    };
    Object.defineProperty(listEl, 'clientHeight', { configurable: true, value: 240 });
    Object.defineProperty(listEl, 'scrollHeight', { configurable: true, value: 580 });
    listEl.getBoundingClientRect = () => ({
      top: 500,
      bottom: 740,
      left: 0,
      right: 390,
      width: 390,
      height: 240
    });
    const baseOffsets = [100, 210, 320, 430];
    cards.forEach((card, idx) => {
      card.getBoundingClientRect = () => ({
        top: 500 + baseOffsets[idx] - mockScrollTop,
        bottom: 500 + baseOffsets[idx] + 98 - mockScrollTop,
        left: 12,
        right: 378,
        width: 366,
        height: 98
      });
    });

    // At top -> no return-all pill, and first tap opens details immediately
    assert.equal(view.queryByTestId('mobile-objects-return-all-pill'), null);
    RTL.fireEvent.click(cards[0]);
    assert.deepEqual(openedIds, ['sc-bunny']);

    // Scroll deep down onto "Live demo" (scrollTop = 140 >= 96)
    mockScrollTop = 140;
    RTL.fireEvent.scroll(listEl);

    const returnPill = view.getByTestId('mobile-objects-return-all-pill');
    assert.ok(returnPill.textContent.includes('All objects'));
    assert.ok(returnPill.textContent.includes('Stibblez Land'));
    assert.equal(cards[1].getAttribute('data-scroll-focused'), 'true');
    assert.equal(cards[3].getAttribute('data-scroll-faded'), 'true');
    assert.ok(view.getByTestId('nearby-object-tap-details-cue'));

    // First tap on FADED card ("Burger Monument") -> previews in 3D & centers card, does NOT open details yet
    RTL.fireEvent.click(cards[3]);
    assert.deepEqual(openedIds, ['sc-bunny'], 'First tap on faded card must preview in 3D instead of opening modal');
    assert.equal(listEl.getAttribute('data-scroll-focused-sculpture-id'), 'sc-burgery-1');
    assert.equal(cards[3].getAttribute('data-scroll-focused'), 'true');
    assert.equal(cards[1].getAttribute('data-scroll-faded'), 'true');
    assert.equal(mapEl.getAttribute('data-focused-parcel-id'), 'GLAND-BURGERY');
    assert.equal(mapEl.getAttribute('data-focused-sculpture-id'), 'sc-burgery-1');
    assert.equal(mockScrollTop, 340, 'Should smoothly scroll tapped card toward center (clamped to maxScrollTop)');

    // Second tap on now-focused card ("Burger Monument") -> opens full details!
    RTL.fireEvent.click(cards[3]);
    assert.deepEqual(openedIds, ['sc-bunny', 'sc-burgery-1']);

    // Tap floating "↑ All objects" pill -> returns to top, hides pill, restores Stibblez Land & all objects
    const returnPillDeep = view.getByTestId('mobile-objects-return-all-pill');
    assert.ok(returnPillDeep.textContent.includes('Stibblez Land'));
    RTL.fireEvent.click(returnPillDeep);

    assert.equal(mockScrollTop, 0);
    assert.equal(view.queryByTestId('mobile-objects-return-all-pill'), null);
    assert.equal(listEl.getAttribute('data-scroll-spotlight-active'), 'false');
    assert.equal(mapEl.getAttribute('data-isolate-focused-sculpture'), 'false');
    assert.equal(mapEl.getAttribute('data-focused-parcel-id'), 'GLAND-STIBBLEZ');
    assert.ok(view.getByTestId('plot-land-label'));
    assert.equal(view.getAllByTestId('plot-artwork-label').length, 3);
  });
});
