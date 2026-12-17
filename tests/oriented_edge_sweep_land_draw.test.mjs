import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { LAND_VOLUME_LIMITS } from '../shared/constants.mjs';
import {
  computeEdgeLinePreview,
  computeEdgeSweptDraftBox,
  computeOrientedFootprintLngLat
} from '../shared/landVolume.mjs';
import { resetSpacebarMapPanForTest } from '../client/src/utils/spacebarMapPan.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const METERS_PER_DEG_LAT = 111320;

function offsetLatLng(lat, lng, eastM, northM) {
  const mPerDegLng = METERS_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180);
  return {
    lat: lat + northM / METERS_PER_DEG_LAT,
    lng: lng + eastM / mPerDegLng
  };
}

function approxEqual(a, b, tol = 0.5) {
  return Math.abs(Number(a) - Number(b)) <= tol;
}

describe('Oriented Bottom-Left Edge-Drag -> Sweep-Width Land Drawing', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-oriented-draw-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    if (!dom.window.matchMedia) {
      dom.window.matchMedia = () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false
      });
    }

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    resetSpacebarMapPanForTest();
    try {
      cleanup?.();
    } catch {
      // ignore
    }
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
    dom?.window?.close();
  });

  test('1. Pure geometry pins click-and-hold point A as SW (bottom-left) corner and aligns orientation to the drawn edge on BOTH sweep sides', () => {
    const startLat = 37.7749;
    const startLng = -122.4194;

    // Case A: User drags NE (45°) 40m along the left edge, then sweeps SE (right/clockwise) 24m
    const rad45 = (45 * Math.PI) / 180;
    const edgeB = offsetLatLng(startLat, startLng, 40 * Math.sin(rad45), 40 * Math.cos(rad45));
    const edgePreview = computeEdgeLinePreview({
      startLat,
      startLng,
      endLat: edgeB.lat,
      endLng: edgeB.lng
    });
    assert.ok(approxEqual(edgePreview.bearingDeg, 45, 0.3), `Expected ~45°, got ${edgePreview.bearingDeg}`);
    assert.ok(approxEqual(edgePreview.lengthMeters, 40, 0.3), `Expected ~40m, got ${edgePreview.lengthMeters}`);

    // Sweep 24m to the right (bearing 135° -> east = +24*cos45, north = -24*sin45 from B)
    const sweepRight = offsetLatLng(
      edgeB.lat,
      edgeB.lng,
      24 * Math.cos(rad45),
      -24 * Math.sin(rad45)
    );
    const boxRight = computeEdgeSweptDraftBox({
      startLat,
      startLng,
      edgeEndLat: edgeB.lat,
      edgeEndLng: edgeB.lng,
      sweepLat: sweepRight.lat,
      sweepLng: sweepRight.lng
    });

    assert.ok(approxEqual(boxRight.rotationDeg, 45, 0.3), `Expected rotation ~45°, got ${boxRight.rotationDeg}`);
    assert.ok(approxEqual(boxRight.depthMeters, 40, 0.4), `Expected depth ~40m, got ${boxRight.depthMeters}`);
    assert.ok(approxEqual(boxRight.widthMeters, 24, 0.4), `Expected width ~24m, got ${boxRight.widthMeters}`);
    assert.equal(boxRight.anchorEdge.sweepSide, 1);

    // SW corner (corners[3]) MUST match click-and-hold anchor A, and NW corner (corners[0]) MUST match edgeB!
    const [nwLng, nwLat] = boxRight.corners[0];
    const [swLng, swLat] = boxRight.corners[3];
    assert.ok(Math.abs(swLat - startLat) < 1e-5 && Math.abs(swLng - startLng) < 1e-5, 'SW corner must stay pinned at A');
    assert.ok(Math.abs(nwLat - edgeB.lat) < 1e-5 && Math.abs(nwLng - edgeB.lng) < 1e-5, 'NW corner must stay pinned at B');

    // Case B: User drags along a bottom edge at 125° (ESE) 50m, then sweeps UP/LEFT (bearing 35°, counter-clockwise) 30m
    const rad125 = (125 * Math.PI) / 180;
    const rad35 = (35 * Math.PI) / 180;
    const edgeB2 = offsetLatLng(startLat, startLng, 50 * Math.sin(rad125), 50 * Math.cos(rad125));
    const sweepLeft = offsetLatLng(
      edgeB2.lat,
      edgeB2.lng,
      30 * Math.sin(rad35),
      30 * Math.cos(rad35)
    );
    const boxLeft = computeEdgeSweptDraftBox({
      startLat,
      startLng,
      edgeEndLat: edgeB2.lat,
      edgeEndLng: edgeB2.lng,
      sweepLat: sweepLeft.lat,
      sweepLng: sweepLeft.lng
    });

    // Edge at 125° is bottom side (+X), so box rotation is 125° - 90° = 35°!
    assert.ok(approxEqual(boxLeft.rotationDeg, 35, 0.4), `Expected rotation ~35°, got ${boxLeft.rotationDeg}`);
    assert.ok(approxEqual(boxLeft.widthMeters, 50, 0.4), `Expected width ~50m, got ${boxLeft.widthMeters}`);
    assert.ok(approxEqual(boxLeft.depthMeters, 30, 0.4), `Expected depth ~30m, got ${boxLeft.depthMeters}`);
    assert.equal(boxLeft.anchorEdge.sweepSide, -1);

    // SW corner (corners[3]) STILL equals A, and SE corner (corners[2]) equals edgeB2!
    const [seLng, seLat] = boxLeft.corners[2];
    const [sw2Lng, sw2Lat] = boxLeft.corners[3];
    assert.ok(Math.abs(sw2Lat - startLat) < 1e-5 && Math.abs(sw2Lng - startLng) < 1e-5, 'SW corner must stay pinned at A on left sweep');
    assert.ok(Math.abs(seLat - edgeB2.lat) < 1e-5 && Math.abs(seLng - edgeB2.lng) < 1e-5, 'SE corner must stay pinned at B on left sweep');

    // Case C: Area limit (5,000 m²) caps sweep cleanly while preserving the chosen baseline edge length!
    const longEdge = offsetLatLng(startLat, startLng, 0, 120); // 120m North
    const hugeSweep = offsetLatLng(startLat, startLng, 150, 120); // 150m East -> 18,000 m² raw
    const capped = computeEdgeSweptDraftBox({
      startLat,
      startLng,
      edgeEndLat: longEdge.lat,
      edgeEndLng: longEdge.lng,
      sweepLat: hugeSweep.lat,
      sweepLng: hugeSweep.lng
    });
    assert.equal(capped.hitLimit, true);
    assert.ok(approxEqual(capped.depthMeters, 120, 0.3), 'Edge length stays preserved when capping sweep');
    assert.ok(capped.widthMeters * capped.depthMeters <= LAND_VOLUME_LIMITS.maxFootprintAreaSqM);
  });

  test('2. MapView3D 2-step oriented draw locks angle on Stage 1 release, opens toward sweep side on Stage 2 click, honors Spacebar pan & Esc cancel', async () => {
    resetSpacebarMapPanForTest();
    const absIn = path.join(ROOT, 'client/src/components/MapView3D.jsx');
    const absOut = path.join(outTmpDir, 'MapView3D_oriented_draw.mjs');

    const mockMaplibreCode = `
      const noop = () => {};
      class MockMap {
        constructor(opts) {
          this._center = { lng: (opts?.center?.[0] ?? -122.4194), lat: (opts?.center?.[1] ?? 37.7749) };
          this._zoom = opts?.zoom ?? 17;
          this._pitch = opts?.pitch ?? 0;
          this._bearing = opts?.bearing ?? 0;
          this._handlers = {};
          this._dragPanEnabled = true;
          this._container = opts?.container || document.createElement('div');
          this._canvasContainer = document.createElement('div');
          this._canvas = document.createElement('canvas');
          Object.defineProperty(this._canvas, 'clientWidth', { value: 900, configurable: true });
          Object.defineProperty(this._canvas, 'clientHeight', { value: 650, configurable: true });
          this._canvasContainer.appendChild(this._canvas);
          this._container.appendChild(this._canvasContainer);
          this.dragPan = {
            isEnabled: () => this._dragPanEnabled,
            enable: () => { this._dragPanEnabled = true; },
            disable: () => { this._dragPanEnabled = false; }
          };
          this.scrollZoom = { enable: noop, setWheelZoomRate: noop, setZoomRate: noop };
          this.touchZoomRotate = { enable: noop };
          globalThis.__ORIENTED_DRAW_MAP__ = this;
        }
        on(ev, fn) { (this._handlers[ev] ||= []).push(fn); }
        off(ev, fn) { this._handlers[ev] = (this._handlers[ev] || []).filter((f) => f !== fn); }
        once(ev, fn) { this.on(ev, fn); }
        addControl() {}
        getCenter() { return this._center; }
        getZoom() { return this._zoom; }
        getPitch() { return this._pitch; }
        getBearing() { return this._bearing; }
        getCanvas() { return this._canvas; }
        getCanvasContainer() { return this._canvasContainer; }
        getContainer() { return this._container; }
        isStyleLoaded() { return false; }
        getStyle() { return { layers: [] }; }
        getLayer() { return null; }
        getSource() { return null; }
        addSource() {}
        addLayer() {}
        removeLayer() {}
        removeSource() {}
        setLayoutProperty() {}
        setPaintProperty() {}
        setFilter() {}
        queryRenderedFeatures() { return []; }
        resize() {}
        jumpTo() {}
        easeTo() {}
        flyTo() {}
        fitBounds() {}
        remove() {}
        // 1px = 0.5m East (+x) and 0.5m North (-y) around center for exact angle testing
        project([lng, lat]) {
          const mPerDegLng = 111320 * Math.cos((this._center.lat * Math.PI) / 180);
          const eastM = (Number(lng) - this._center.lng) * mPerDegLng;
          const northM = (Number(lat) - this._center.lat) * 111320;
          return { x: 450 + eastM * 2, y: 325 - northM * 2 };
        }
        unproject([x, y]) {
          const mPerDegLng = 111320 * Math.cos((this._center.lat * Math.PI) / 180);
          const eastM = (Number(x) - 450) / 2;
          const northM = (325 - Number(y)) / 2;
          return {
            lng: this._center.lng + eastM / mPerDegLng,
            lat: this._center.lat + northM / 111320
          };
        }
      }
      class MockNavigationControl {}
      class MockMarker { setLngLat() { return this; } addTo() { return this; } remove() {} }
      class MockLngLatBounds { extend() { return this; } isEmpty() { return false; } }
      export const Map = MockMap;
      export const NavigationControl = MockNavigationControl;
      export const Marker = MockMarker;
      export const LngLatBounds = MockLngLatBounds;
      export const setWorkerUrl = noop;
      export const MercatorCoordinate = {
        fromLngLat(coord, alt = 0) {
          const lng = Array.isArray(coord) ? coord[0] : coord.lng;
          const lat = Array.isArray(coord) ? coord[1] : coord.lat;
          return { x: lng, y: lat, z: alt, meterInMercatorCoordinateUnits: () => 1 };
        }
      };
      export default { Map, NavigationControl, Marker, LngLatBounds, setWorkerUrl, MercatorCoordinate };
    `;

    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [
        {
          name: 'stub-map3d-oriented-draw',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 's.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 's.url', namespace: 'stub-url' }));
            build.onResolve({ filter: /^maplibre-gl$/ }, () => ({ path: 'mock-ml', namespace: 'mock-ml' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'mock-ml' }, () => ({
              contents: mockMaplibreCode,
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });

    const { default: MapView3D } = await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
    const addedDrafts = [];

    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels: [],
        sculptures: [],
        draftParcels: [],
        selectedDraftId: '',
        drawMode: true,
        onAddDraftRectangle: (draft) => addedDrafts.push(draft),
        onUpdateDraft: () => {},
        onSelectDraft: () => {}
      })
    );

    const stage = view.container.querySelector('.map3d-stage');
    const mapContainer = view.container.querySelector('.map-container');
    const mapHost = mapContainer.firstElementChild;
    mapHost.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 900,
      bottom: 650,
      width: 900,
      height: 650
    });
    mapContainer.setPointerCapture = () => {};
    mapContainer.releasePointerCapture = () => {};

    await RTL.waitFor(() => {
      assert.ok(globalThis.__ORIENTED_DRAW_MAP__);
    });
    const mockMap = globalThis.__ORIENTED_DRAW_MAP__;
    assert.equal(stage.getAttribute('data-draw-stage'), 'idle');

    // --- Test A: Drag bottom-left edge NE at 45° (80px -> 40m), release into sweep, sweep SE (right), click to place ---
    const startPtA = { x: 400, y: 380 };
    const startLL = mockMap.unproject([startPtA.x, startPtA.y]);

    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: startPtA.x,
      clientY: startPtA.y
    });
    assert.equal(stage.getAttribute('data-draw-stage'), 'edge');

    // Drag NE (+60px East, -60px North -> exact 45° bearing, ~42.4m)
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: startPtA.x + 60,
      clientY: startPtA.y - 60
    });
    assert.equal(addedDrafts.length, 0, 'Stage 1 edge drag must not place box before sweep');

    // Release -> enters Stage 2 ('sweep') with angle locked at 45°
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: startPtA.x + 60,
      clientY: startPtA.y - 60
    });
    assert.equal(stage.getAttribute('data-draw-stage'), 'sweep');
    assert.equal(addedDrafts.length, 0);

    // Spacebar pan mid-Stage-2 must NOT place or cancel the active sweep!
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    );
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 2,
      pointerType: 'mouse',
      clientX: 480,
      clientY: 360
    });
    dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }));
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    );
    assert.equal(stage.getAttribute('data-draw-stage'), 'sweep', 'Spacebar pan must preserve Stage 2 sweep');
    assert.equal(addedDrafts.length, 0);

    // Sweep sideways SE (+40px East, +40px South from B -> ~28.3m wide) & click to place!
    const sweepPtA = { x: startPtA.x + 100, y: startPtA.y - 20 };
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 0,
      pointerId: 3,
      pointerType: 'mouse',
      clientX: sweepPtA.x,
      clientY: sweepPtA.y
    });
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 3,
      pointerType: 'mouse',
      clientX: sweepPtA.x,
      clientY: sweepPtA.y
    });
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 3,
      pointerType: 'mouse',
      clientX: sweepPtA.x,
      clientY: sweepPtA.y
    });

    assert.equal(stage.getAttribute('data-draw-stage'), 'idle');
    assert.equal(addedDrafts.length, 1);
    const placedA = addedDrafts[0];
    assert.ok(approxEqual(placedA.rotationDeg, 45, 0.8), `Expected ~45° orientation (not 0° camera), got ${placedA.rotationDeg}`);
    const fpA = computeOrientedFootprintLngLat({
      lat: placedA.lat,
      lng: placedA.lng,
      widthMeters: placedA.widthMeters,
      depthMeters: placedA.depthMeters,
      rotationDeg: placedA.rotationDeg
    });
    assert.ok(
      Math.abs(fpA.corners[3][1] - startLL.lat) < 2e-5 && Math.abs(fpA.corners[3][0] - startLL.lng) < 2e-5,
      'Placed box SW (bottom-left) corner must match the exact click-and-hold start point'
    );

    // --- Test B: Drag bottom edge ESE (120°) and sweep UP/LEFT -> auto-opens upward at 30°! ---
    const startPtB = { x: 350, y: 420 };
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 4,
      pointerType: 'mouse',
      clientX: startPtB.x,
      clientY: startPtB.y
    });
    // Bearing 120°: dx = +69.3, dy = +40 (since screen +y is South)
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 4,
      pointerType: 'mouse',
      clientX: startPtB.x + 69,
      clientY: startPtB.y + 40
    });
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 4,
      pointerType: 'mouse',
      clientX: startPtB.x + 69,
      clientY: startPtB.y + 40
    });
    assert.equal(stage.getAttribute('data-draw-stage'), 'sweep');
    // Sweep upward/left (NE at 30°: +25x, -43y from B) and click to place
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 0,
      pointerId: 5,
      pointerType: 'mouse',
      clientX: startPtB.x + 94,
      clientY: startPtB.y - 3
    });
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 5,
      pointerType: 'mouse',
      clientX: startPtB.x + 94,
      clientY: startPtB.y - 3
    });
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 5,
      pointerType: 'mouse',
      clientX: startPtB.x + 94,
      clientY: startPtB.y - 3
    });
    assert.equal(addedDrafts.length, 2);
    assert.ok(approxEqual(addedDrafts[1].rotationDeg, 30, 1.5), `Expected ~30° orientation on left sweep, got ${addedDrafts[1].rotationDeg}`);

    // --- Test C: Escape cancels Stage 2 sweep cleanly without placing a draft ---
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 6,
      pointerType: 'mouse',
      clientX: 400,
      clientY: 400
    });
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 6,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 360
    });
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 6,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 360
    });
    assert.equal(stage.getAttribute('data-draw-stage'), 'sweep');
    RTL.act(() => {
      dom.window.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
    });
    assert.equal(stage.getAttribute('data-draw-stage'), 'idle');
    assert.equal(addedDrafts.length, 2, 'Escape during Stage 2 sweep must cancel without placing a box');

    // --- Test D: Quick single click without dragging still drops a default box cleanly ---
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 325
    });
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 325
    });
    assert.equal(addedDrafts.length, 3, 'Quick tap without drag still drops default box immediately');

    cleanup();
    resetSpacebarMapPanForTest();
  });
});
