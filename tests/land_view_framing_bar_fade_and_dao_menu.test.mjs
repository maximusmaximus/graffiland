import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  computeIsometricCameraFit,
  computeShowcaseLandCameraFit,
  resolveParcelVolume,
  shouldAutoRefitAfterModelBoundsLoad
} from '../client/src/utils/landPreviewHelpers.js';
import {
  computeClosestVerticalBarFade,
  computeFrontTopCornerFade,
  drawDepthFadedPrismEdges
} from '../client/src/utils/prismDepthFade.js';
import { computeNeighborEdgeArrows } from '../client/src/utils/neighborEdgeArrows.js';
import { rectsOverlap } from '../client/src/utils/canvasLabelLayout.js';

const ROOT = process.cwd();

function makeParcelEntry({ parcelId, name, lat, lng, w = 2.5, d = 2.5, h = 2.5, rotationDeg = 0 }) {
  const parcel = {
    parcelId,
    customName: name,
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
  return { parcel, volume: resolveParcelVolume(parcel) };
}

describe('3D Land View Tight Framing, Closest Vertical Bar Fade, Bottom Nearby Arrows, Toolbar Clearance & Info DAO Guide Link', () => {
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
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-land-view-framing-'));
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

  test('1. computeShowcaseLandCameraFit zooms small single-land visits tightly to fill most of the open stage', () => {
    // Reproduces "OH DEER, MINERAL" (~2.5m cube at Mineral, CA) on a 390x780 mobile viewport
    const deer = makeParcelEntry({
      parcelId: 'GLAND-DEER1',
      name: 'OH DEER, MINERAL',
      lat: 40.348,
      lng: -121.596,
      w: 2.5,
      d: 2.5,
      h: 2.5
    });

    // Legacy default computeIsometricCameraFit without maxZoom preserves <= 19.6 cap for compact street maps
    const legacyFit = computeIsometricCameraFit(deer.volume, {
      viewportWidth: 390,
      viewportHeight: 780,
      viewMode: 'isometric'
    });
    assert.ok(legacyFit && legacyFit.zoom <= 19.6, `Legacy default must stay <= 19.6, got ${legacyFit?.zoom}`);

    // Showcase first-load fit frames the 3D prism prominently (~74-86% width) inside open vertical band
    const showcaseFit = computeShowcaseLandCameraFit(deer.volume, {
      viewportWidth: 390,
      viewportHeight: 780,
      topInsetPx: 230,
      bottomInsetPx: 112,
      isMobile: true
    });
    assert.ok(showcaseFit);
    assert.ok(
      showcaseFit.zoom >= 21.8 && showcaseFit.zoom <= 23.4,
      `Expected close zoomed-in fit for 2.5m plot, got z${showcaseFit.zoom}`
    );
    assert.ok(
      showcaseFit.viewportWidthFill >= 0.72 && showcaseFit.viewportWidthFill <= 0.88,
      `Expected cube to fill ~72-88% of mobile width, got ${(showcaseFit.viewportWidthFill * 100).toFixed(1)}%`
    );
    assert.ok(
      showcaseFit.padding.top >= 230 && showcaseFit.padding.top + showcaseFit.padding.bottom <= Math.floor(780 * 0.74),
      `Padding must clear top HUD safely without over-constraining MapLibre: ${JSON.stringify(showcaseFit.padding)}`
    );
    assert.equal(showcaseFit.pitch, 55);
  });

  test('2. computeShowcaseLandCameraFit adapts to tall on-parcel models and large lands while ignoring GPS outliers', () => {
    const plaza = makeParcelEntry({
      parcelId: 'GLAND-PLAZA',
      name: 'Sculpture Plaza',
      lat: 37.78,
      lng: -122.41,
      w: 10,
      d: 10,
      h: 6
    });

    const baseFit = computeShowcaseLandCameraFit(plaza.volume, {
      viewportWidth: 390,
      viewportHeight: 760,
      isMobile: true
    });
    const tallModelFit = computeShowcaseLandCameraFit(plaza.volume, {
      viewportWidth: 390,
      viewportHeight: 760,
      isMobile: true,
      sculptures: [
        {
          id: 'sc-tall',
          parcelId: 'GLAND-PLAZA',
          anchorOffset: { dx: 0, dy: 2, dz: 0 },
          dimensions: { width: 3, height: 14, depth: 3 },
          scale: 1
        }
      ]
    });
    assert.ok(
      tallModelFit.zoom < baseFit.zoom,
      `Tall on-parcel model should gently pull camera back (${tallModelFit.zoom} < ${baseFit.zoom})`
    );

    const outlierFit = computeShowcaseLandCameraFit(plaza.volume, {
      viewportWidth: 390,
      viewportHeight: 760,
      isMobile: true,
      sculptures: [
        {
          id: 'sc-outlier',
          parcelId: 'GLAND-PLAZA',
          lat: 37.79, // > 1 km away glitch
          lng: -122.41,
          dimensions: { width: 2, height: 2, depth: 2 }
        }
      ]
    });
    assert.equal(
      outlierFit.zoom,
      baseFit.zoom,
      'Distant rogue GPS outlier must never pull single-land showcase camera out'
    );
  });

  test('3. Closest front vertical corner bar dynamically fades to keep interior 3D models unobstructed', () => {
    // 45° isometric diamond: corner 2 is front center closest to viewer (depth 10), 1 & 3 are outer sides (depth 15), 0 is back (depth 20)
    const bottom = [
      { x: 180, y: 120, depth: 20 },
      { x: 300, y: 190, depth: 15 },
      { x: 180, y: 260, depth: 10 },
      { x: 60, y: 190, depth: 15 }
    ];
    const top = bottom.map((p) => ({ ...p, y: p.y - 120 }));
    const columnDepthT = [1, 0.5, 0, 0.5];

    const fade = computeClosestVerticalBarFade(bottom, top, columnDepthT, {
      closestVerticalAlpha: 0.18
    });
    assert.equal(fade.closestIndex, 2);
    assert.ok(fade.multipliers[2] <= 0.2, `Front center vertical bar should fade to ~0.18, got ${fade.multipliers[2]}`);
    assert.equal(fade.multipliers[1], 1, 'Right outer silhouette bar must stay crisp');
    assert.equal(fade.multipliers[3], 1, 'Left outer silhouette bar must stay crisp');
    assert.equal(fade.multipliers[0], 1, 'Back bar keeps standard far-side depth fade');

    // Orbit 180°: corner 0 is now closest (depthT = 0) and fades instead of corner 2
    const orbited = computeClosestVerticalBarFade(bottom, top, [0, 0.5, 1, 0.5], {
      closestVerticalAlpha: 0.18
    });
    assert.equal(orbited.closestIndex, 0);
    assert.ok(orbited.multipliers[0] <= 0.2);
    assert.equal(orbited.multipliers[2], 1);

    // Head-on flat angle: two closest bars sit on outer left/right edges so they stay mostly readable
    const headOnBottom = [
      { x: 100, y: 140, depth: 20 },
      { x: 260, y: 140, depth: 20 },
      { x: 260, y: 240, depth: 10 },
      { x: 100, y: 240, depth: 10 }
    ];
    const headOnTop = headOnBottom.map((p) => ({ ...p, y: p.y - 100 }));
    const headOn = computeClosestVerticalBarFade(headOnBottom, headOnTop, [1, 1, 0, 0]);
    assert.ok(
      headOn.multipliers[2] >= 0.8 && headOn.multipliers[3] >= 0.8,
      `Outer silhouette bars in head-on view should stay readable, got ${headOn.multipliers}`
    );

    // Flat top-down view (zero depth span) produces no fade
    const flat = computeClosestVerticalBarFade(bottom, bottom, [0, 0, 0, 0]);
    assert.deepEqual(flat.multipliers, [1, 1, 1, 1]);

    // drawDepthFadedPrismEdges skips the dark halo stroke on the faded front vertical bar (35 vs 36 strokes)
    const countStrokes = (fadeClosestVerticalEdge) => {
      let strokes = 0;
      const mockCtx = {
        save() {},
        restore() {},
        setLineDash() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {
          strokes += 1;
        },
        createLinearGradient() {
          return { addColorStop() {} };
        }
      };
      drawDepthFadedPrismEdges(
        mockCtx,
        { bottom, top },
        {
          outerColor: '#ffb703',
          innerColor: '#fff3c4',
          lineWidth: 2.2,
          glowBlur: 13,
          fadeClosestVerticalEdge,
          closestVerticalAlpha: 0.18
        }
      );
      return strokes;
    };
    assert.equal(countStrokes(false), 36, 'Default behavior must preserve 36 strokes (12 edges x 3 passes)');
    assert.equal(
      countStrokes(true),
      35,
      'With fadeClosestVerticalEdge=true, heavy dark halo stroke is omitted on the faded front vertical bar'
    );
  });

  test('4. computeNeighborEdgeArrows with pinEdgeArrowsToBottom pins nearby land pills neatly near the bottom above the dock', () => {
    const focused = makeParcelEntry({
      parcelId: 'GLAND-DEER1',
      name: 'OH DEER, MINERAL',
      lat: 40.348,
      lng: -121.596
    });
    // Due west (would otherwise float at y ~ 50% mid-screen!) and southeast neighbor
    const westNeighbor = makeParcelEntry({
      parcelId: 'GLAND-LUPINE',
      name: 'LUPINE ON STAGE',
      lat: 40.348,
      lng: -121.5992 // ~272m (~893ft) west
    });
    const seNeighbor = makeParcelEntry({
      parcelId: 'GLAND-MULE',
      name: "MULE'S EAR MEADOW",
      lat: 40.3468,
      lng: -121.5944 // ~185m (~606ft) SE
    });

    const vh = 780;
    const bottomInsetY = 82;
    const bottomDockRect = { x: 10, y: vh - 72, w: 370, h: 62 };
    const prismRect = { x: 42, y: 245, w: 306, h: 335 };

    const arrows = computeNeighborEdgeArrows({
      focusedEntry: focused,
      otherEntries: [westNeighbor, seNeighbor],
      viewportWidth: 390,
      viewportHeight: vh,
      bearingDeg: 0,
      reservedRects: [bottomDockRect],
      avoidRects: [prismRect],
      maxArrows: 2,
      topInsetY: 170,
      bottomInsetY,
      pinEdgeArrowsToBottom: true,
      unitSystem: 'imperial'
    });

    assert.equal(arrows.length, 2);
    for (const a of arrows) {
      assert.ok(
        a.y >= vh - bottomInsetY - 120 && a.y + a.height / 2 <= vh - bottomInsetY + 1,
        `Arrow "${a.label}" should be pinned cleanly in bottom rail above dock, got y=${a.y}`
      );
      const pillRect = { x: a.x - a.width / 2, y: a.y - a.height / 2, w: a.width, h: a.height };
      assert.equal(rectsOverlap(pillRect, bottomDockRect, 2), false, 'Arrow must never overlap bottom dock');
    }
    const lupine = arrows.find((a) => a.parcelId === 'GLAND-LUPINE');
    const mule = arrows.find((a) => a.parcelId === 'GLAND-MULE');
    assert.equal(lupine?.side, 'left', 'West neighbor stays on bottom-left');
    assert.equal(mule?.side, 'right', 'SE neighbor stays on bottom-right');
    assert.ok(Math.abs(Math.abs(lupine.arrowDeg) - 180) <= 5, `West arrow keeps true compass angle, got ${lupine.arrowDeg}`);
  });

  test('5. PlotVisitView, styles.css & MobileIsometricMap wire live header clearance, vertical bar fade, and showcase framing', () => {
    const plotSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
    const mapSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    assert.match(plotSrc, /--plot-visit-controls-top/, 'PlotVisitView must dynamically set --plot-visit-controls-top');
    assert.match(plotSrc, /--plot-visit-bottom-bar-height/, 'PlotVisitView must dynamically set --plot-visit-bottom-bar-height');
    assert.match(plotSrc, /topSafeInsetPx=/, 'PlotVisitView must pass topSafeInsetPx to MobileIsometricMap');
    assert.match(plotSrc, /bottomSafeInsetPx=/, 'PlotVisitView must pass bottomSafeInsetPx to MobileIsometricMap');

    assert.match(
      cssSrc,
      /\.plot-visit-shell\.is-mobile\.is-clean-fullscreen \.map-compact-fab-row\s*\{[^}]*var\(--plot-visit-controls-top/,
      'Clean-fullscreen map toolbar must use live --plot-visit-controls-top instead of hardcoded 74px'
    );
    assert.equal(
      /\.plot-visit-shell\.is-mobile\.is-clean-fullscreen \.map-compact-fab-row\s*\{[^}]*top:\s*calc\(74px/.test(cssSrc),
      false,
      'Stale 74px hardcoded toolbar offset must be removed so 3-row headers never clip map buttons'
    );

    assert.match(mapSrc, /computeShowcaseLandCameraFit/, 'MobileIsometricMap must use computeShowcaseLandCameraFit');
    assert.match(mapSrc, /fadeClosestVerticalEdge:\s*true/, 'MobileIsometricMap must fade closest vertical corner bar');
    assert.match(mapSrc, /pinEdgeArrowsToBottom:/, 'MobileIsometricMap must pin nearby arrows to bottom on showcase mobile');
    assert.match(mapSrc, /maxZoom:\s*24/, 'MapLibre maxZoom must support close framing of small lands');
  });

  test('6. InfoTermsModal exposes Land DAO Guide links in both the top tab bar and the Guide tab', async () => {
    const { default: InfoTermsModal } = await loadJsx('client/src/components/InfoTermsModal.jsx');
    const view = RTL.render(
      React.createElement(InfoTermsModal, {
        config: {},
        user: null,
        initialTab: 'guide',
        onClose: () => {}
      })
    );

    const navLink = view.getByTestId('info-dao-guide-link');
    assert.equal(navLink.tagName, 'A');
    assert.equal(navLink.getAttribute('href'), '/dao');
    assert.match(navLink.textContent || '', /DAO Guide/i);

    const cardLink = view.getByTestId('info-guide-dao-card-link');
    assert.equal(cardLink.tagName, 'A');
    assert.equal(cardLink.getAttribute('href'), '/dao');
    assert.match(cardLink.textContent || '', /Open DAO Guide/i);
  });

  test('7. One-shot post-load auto-refit honors live Three.js renderedSize and never overrides user drags', () => {
    const plot = makeParcelEntry({
      parcelId: 'GLAND-LIVE1',
      name: 'Tall Statue Land',
      lat: 37.78,
      lng: -122.41,
      w: 5,
      d: 5,
      h: 4
    });
    const sc = { id: 'sc-glb-1', parcelId: 'GLAND-LIVE1', scale: 1 };
    const beforeLoad = computeShowcaseLandCameraFit(plot.volume, {
      viewportWidth: 390,
      viewportHeight: 780,
      isMobile: true,
      sculptures: [sc]
    });
    const afterLoad = computeShowcaseLandCameraFit(plot.volume, {
      viewportWidth: 390,
      viewportHeight: 780,
      isMobile: true,
      sculptures: [sc],
      getLiveTransform: (id) =>
        id === 'sc-glb-1'
          ? {
              worldLat: 37.78,
              worldLng: -122.41,
              altitudeMeters: 0.5,
              renderedSize: { x: 4, y: 12, z: 4 }
            }
          : null
    });
    assert.ok(
      afterLoad.zoom < beforeLoad.zoom - 0.3,
      `Live loaded 12m GLB height must pull zoom out (${afterLoad.zoom} < ${beforeLoad.zoom})`
    );

    // Still loading -> wait (do not mark done yet)
    assert.deepEqual(
      shouldAutoRefitAfterModelBoundsLoad({
        showcaseMode: true,
        mapReady: true,
        parcelId: 'GLAND-LIVE1',
        threeLoadingCount: 1,
        loadedThree3dCount: 0,
        hasVisibleModels: true,
        currentZoom: beforeLoad.zoom,
        nextZoom: afterLoad.zoom
      }),
      { ready: false, shouldRefit: false, markDone: false }
    );

    // Finished loading with significant zoom delta -> refit once & mark done
    assert.deepEqual(
      shouldAutoRefitAfterModelBoundsLoad({
        showcaseMode: true,
        mapReady: true,
        parcelId: 'GLAND-LIVE1',
        threeLoadingCount: 0,
        hydratingModelsCount: 0,
        loadedThree3dCount: 1,
        hasVisibleModels: true,
        currentZoom: beforeLoad.zoom,
        nextZoom: afterLoad.zoom
      }),
      { ready: true, shouldRefit: true, markDone: true }
    );

    // Already refitted for this parcel -> never refit a second time
    assert.deepEqual(
      shouldAutoRefitAfterModelBoundsLoad({
        showcaseMode: true,
        mapReady: true,
        parcelId: 'GLAND-LIVE1',
        alreadyRefittedParcelId: 'GLAND-LIVE1',
        loadedThree3dCount: 1,
        hasVisibleModels: true,
        currentZoom: beforeLoad.zoom,
        nextZoom: afterLoad.zoom
      }),
      { ready: false, shouldRefit: false, markDone: false }
    );

    // Tiny negligible delta -> mark done with zero camera jitter
    assert.deepEqual(
      shouldAutoRefitAfterModelBoundsLoad({
        showcaseMode: true,
        mapReady: true,
        parcelId: 'GLAND-LIVE1',
        loadedThree3dCount: 1,
        hasVisibleModels: true,
        currentZoom: 21.5,
        nextZoom: 21.53,
        currentCenter: [-122.41, 37.78],
        nextCenter: [-122.41, 37.78]
      }),
      { ready: true, shouldRefit: false, markDone: true }
    );

    // User already dragged -> never override camera
    assert.deepEqual(
      shouldAutoRefitAfterModelBoundsLoad({
        showcaseMode: true,
        mapReady: true,
        parcelId: 'GLAND-LIVE2',
        userDragged: true,
        loadedThree3dCount: 1,
        hasVisibleModels: true,
        currentZoom: beforeLoad.zoom,
        nextZoom: afterLoad.zoom
      }),
      { ready: true, shouldRefit: false, markDone: true }
    );
  });

  test('8. computeFrontTopCornerFade softens only the closest front top diamond corner when tall models pass behind it', () => {
    const bottom = [
      { x: 180, y: 200, depth: 20 },
      { x: 300, y: 270, depth: 15 },
      { x: 180, y: 340, depth: 10 },
      { x: 60, y: 270, depth: 15 }
    ];
    const top = bottom.map((p) => ({ ...p, y: p.y - 120 }));
    // top[2] (front closest diamond tip) is at (180, 220)
    const cvf = computeClosestVerticalBarFade(bottom, top, [1, 0.5, 0, 0.5]);

    // Short grounded model well below top[2] (y = 265..315) -> top rim stays crisp 1.0
    const shortModel = computeFrontTopCornerFade(top, cvf, [{ x: 150, y: 265, w: 60, h: 50 }]);
    assert.deepEqual(shortModel.cornerMultipliers, [1, 1, 1, 1]);
    assert.equal(shortModel.overlapWeight, 0);

    // Tall model passing right behind front top corner top[2] = (180, 220) -> softens only corner 2
    const tallModel = computeFrontTopCornerFade(top, cvf, [{ x: 145, y: 170, w: 70, h: 140 }], {
      frontTopCornerAlpha: 0.36
    });
    assert.equal(tallModel.cornerIndex, 2);
    assert.equal(tallModel.overlapWeight, 1);
    assert.ok(tallModel.cornerMultipliers[2] <= 0.37, `Expected front top corner <= 0.37, got ${tallModel.cornerMultipliers[2]}`);
    assert.equal(tallModel.cornerMultipliers[0], 1);
    assert.equal(tallModel.cornerMultipliers[1], 1);
    assert.equal(tallModel.cornerMultipliers[3], 1);

    // Subtle feathering just outside padPx (17px away from top[2]) -> partial blend between 0.36 and 1.0
    const nearModel = computeFrontTopCornerFade(top, cvf, [{ x: 155, y: 237, w: 50, h: 60 }], {
      frontTopCornerAlpha: 0.36,
      padPx: 8,
      featherPx: 18
    });
    assert.ok(
      nearModel.cornerMultipliers[2] > 0.4 && nearModel.cornerMultipliers[2] < 0.95,
      `Expected smooth feathered alpha multiplier, got ${nearModel.cornerMultipliers[2]}`
    );

    // Verify drawDepthFadedPrismEdges emits linear gradient stops with softened corner alpha
    const colorStops = [];
    const mockCtx = {
      save() {},
      restore() {},
      setLineDash() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      createLinearGradient() {
        return {
          addColorStop(offset, color) {
            colorStops.push({ offset, color });
          }
        };
      }
    };
    drawDepthFadedPrismEdges(
      mockCtx,
      { bottom, top },
      {
        outerColor: '#ffb703',
        innerColor: '#fff3c4',
        lineWidth: 2.2,
        glowBlur: 13,
        fadeClosestVerticalEdge: true,
        modelScreenRects: [{ x: 145, y: 170, w: 70, h: 140 }],
        frontTopCornerAlpha: 0.36
      }
    );
    assert.ok(colorStops.length > 0, 'Expected feathered linear gradient strokes on softened top corner edges');

    // Static wiring check in MobileIsometricMap.jsx
    const mapSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'), 'utf8');
    assert.match(mapSrc, /shouldAutoRefitAfterModelBoundsLoad/);
    assert.match(mapSrc, /asyncModelRefitParcelRef/);
    assert.match(mapSrc, /modelScreenRects:\s*primaryModelRectsForCornerFade/);
  });
});
