import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  isSpacePanHeld,
  isSpacebarTypingTarget,
  registerSpacebarMapPan,
  resetSpacebarMapPanForTest
} from '../client/src/utils/spacebarMapPan.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Universal Spacebar Hand-Pan Across All Maps + 3D Land Height Drag Fix', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-height-space-'));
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

  test('1. registerSpacebarMapPan enables hand-pan cursor & panning on both MapLibre and Leaflet maps, honors mid-drag release, and ignores inputs/non-map modals', () => {
    resetSpacebarMapPanForTest();
    const body = dom.window.document.body;
    body.innerHTML = '';

    const mlContainer = dom.window.document.createElement('div');
    const mlCanvasContainer = dom.window.document.createElement('div');
    mlContainer.appendChild(mlCanvasContainer);
    body.appendChild(mlContainer);

    const lfContainer = dom.window.document.createElement('div');
    body.appendChild(lfContainer);

    let mlDragPanEnabled = false;
    const mlMap = {
      getCanvasContainer: () => mlCanvasContainer,
      dragPan: {
        isEnabled: () => mlDragPanEnabled,
        enable: () => {
          mlDragPanEnabled = true;
        },
        disable: () => {
          mlDragPanEnabled = false;
        }
      }
    };

    let lfDraggingEnabled = false;
    const lfMap = {
      getContainer: () => lfContainer,
      dragging: {
        enabled: () => lfDraggingEnabled,
        enable: () => {
          lfDraggingEnabled = true;
        },
        disable: () => {
          lfDraggingEnabled = false;
        }
      }
    };

    const changes = [];
    const unregMl = registerSpacebarMapPan({
      id: 'test-ml',
      getContainer: () => mlContainer,
      getMap: () => mlMap,
      kind: 'maplibre',
      shouldRestoreDisabled: () => true,
      onSpacePanChange: (active) => changes.push(['ml', active])
    });
    const unregLf = registerSpacebarMapPan({
      id: 'test-lf',
      getContainer: () => lfContainer,
      getMap: () => lfMap,
      kind: 'leaflet',
      shouldRestoreDisabled: () => true,
      onSpacePanChange: (active) => changes.push(['lf', active])
    });

    // Holding Spacebar enables hand pan across BOTH MapLibre & Leaflet maps
    const spaceDown = new dom.window.KeyboardEvent('keydown', {
      code: 'Space',
      key: ' ',
      bubbles: true,
      cancelable: true
    });
    dom.window.dispatchEvent(spaceDown);
    assert.equal(spaceDown.defaultPrevented, true);
    assert.equal(isSpacePanHeld(), true);
    assert.equal(mlDragPanEnabled, true);
    assert.equal(lfDraggingEnabled, true);
    assert.equal(mlContainer.getAttribute('data-space-pan'), 'ready');
    assert.equal(mlContainer.classList.contains('is-space-pan-ready'), true);
    assert.equal(lfContainer.getAttribute('data-space-pan'), 'ready');
    assert.equal(lfContainer.classList.contains('is-space-pan-ready'), true);

    // Pressing mouse down inside MapLibre map switches to grabbing hand
    const ptrDown = new dom.window.MouseEvent('pointerdown', {
      button: 0,
      bubbles: true,
      cancelable: true
    });
    mlCanvasContainer.dispatchEvent(ptrDown);
    assert.equal(mlContainer.getAttribute('data-space-pan'), 'dragging');
    assert.equal(mlContainer.classList.contains('is-space-pan-dragging'), true);

    // Releasing Spacebar mid-drag keeps MapLibre panning until mouse up, while Leaflet restores immediately
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    );
    assert.equal(isSpacePanHeld(), false);
    assert.equal(mlDragPanEnabled, true, 'Mid-drag pan must continue until mouse button releases');
    assert.equal(lfDraggingEnabled, false, 'Non-dragging map must restore disabled immediately');

    // Mouse up finishes the drag and restores disabled dragPan cleanly
    dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }));
    assert.equal(mlDragPanEnabled, false);
    assert.equal(mlContainer.getAttribute('data-space-pan'), null);
    assert.equal(mlContainer.classList.contains('is-space-pan-ready'), false);
    assert.equal(mlContainer.classList.contains('is-space-pan-dragging'), false);

    // Typing Space inside an <input> must NEVER activate hand pan
    const inputEl = dom.window.document.createElement('input');
    inputEl.type = 'text';
    body.appendChild(inputEl);
    inputEl.focus();
    assert.equal(isSpacebarTypingTarget(inputEl), true);
    const inputSpace = new dom.window.KeyboardEvent('keydown', {
      code: 'Space',
      key: ' ',
      bubbles: true,
      cancelable: true
    });
    inputEl.dispatchEvent(inputSpace);
    assert.equal(inputSpace.defaultPrevented, false);
    assert.equal(isSpacePanHeld(), false);
    inputEl.blur();

    // Opening a non-map dialog modal on top prevents Spacebar from hijacking dialog interactions
    const modal = dom.window.document.createElement('div');
    modal.setAttribute('role', 'dialog');
    body.appendChild(modal);
    const modalSpace = new dom.window.KeyboardEvent('keydown', {
      code: 'Space',
      key: ' ',
      bubbles: true,
      cancelable: true
    });
    dom.window.dispatchEvent(modalSpace);
    assert.equal(isSpacePanHeld(), false);
    assert.equal(modalSpace.defaultPrevented, false);

    // Placing a map inside the open modal DOES enable Spacebar pan strictly for that modal's map
    const modalMapEl = dom.window.document.createElement('div');
    modal.appendChild(modalMapEl);
    let modalPanEnabled = false;
    const unregModal = registerSpacebarMapPan({
      id: 'modal-map',
      getContainer: () => modalMapEl,
      getMap: () => ({
        getContainer: () => modalMapEl,
        dragging: {
          enabled: () => modalPanEnabled,
          enable: () => {
            modalPanEnabled = true;
          },
          disable: () => {
            modalPanEnabled = false;
          }
        }
      }),
      kind: 'leaflet',
      shouldRestoreDisabled: () => false
    });
    const modalMapSpace = new dom.window.KeyboardEvent('keydown', {
      code: 'Space',
      key: ' ',
      bubbles: true,
      cancelable: true
    });
    dom.window.dispatchEvent(modalMapSpace);
    assert.equal(isSpacePanHeld(), true);
    assert.equal(modalMapEl.getAttribute('data-space-pan'), 'ready');
    assert.equal(mlContainer.getAttribute('data-space-pan'), null, 'Background map behind modal stays inactive');

    // Window blur cleanly releases stuck Spacebar state
    dom.window.dispatchEvent(new dom.window.Event('blur'));
    assert.equal(isSpacePanHeld(), false);
    assert.equal(modalMapEl.getAttribute('data-space-pan'), null);

    unregModal();
    unregLf();
    unregMl();
    body.innerHTML = '<div id="root"></div>';
    resetSpacebarMapPanForTest();
  });

  test('2. All 6 map components wire registerSpacebarMapPan and styles.css enforces grab/grabbing hand cursors', () => {
    const mapFiles = [
      'client/src/components/MapView3D.jsx',
      'client/src/components/MapView.jsx',
      'client/src/components/LandIsometricPreview.jsx',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/SculptureModal.jsx',
      'client/src/components/studio/MobileIsometricMap.jsx'
    ];
    for (const rel of mapFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.match(src, /registerSpacebarMapPan\(/, `${rel} must call registerSpacebarMapPan`);
      assert.match(src, /unregisterSpacePan\(\)/, `${rel} must clean up unregisterSpacePan on unmount`);
    }

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.is-space-pan-ready[\s\S]*?cursor:\s*grab\s*!important/);
    assert.match(css, /\.is-space-pan-dragging[\s\S]*?cursor:\s*grabbing\s*!important/);
    assert.match(css, /\.is-space-pan-ready \.map3d-floating-pins-layer \*/);

    // MapView3D height drag hardening structural checks
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    assert.match(map3dSrc, /setPointerCapture\?\.\(e\.pointerId\)/);
    assert.match(map3dSrc, /\(e\.buttons & 1\) === 0/);
    assert.match(map3dSrc, /onLostPointerCapture=/);
    assert.match(map3dSrc, /window\.addEventListener\('mouseup', onGlobalPointerEnd, true\)/);
    assert.match(map3dSrc, /if \(isSpacePanHeld\(\)\)/);
  });

  test('3. MapView3D height drag locks desired height on release or buttons===0 move and keeps height when clicking off', async () => {
    resetSpacebarMapPanForTest();

    // Bundle MapView3D with a lightweight deterministic MapLibre stub so we can drive
    // real pointerdown -> pointermove (buttons:1) -> release/move(buttons:0) -> click-off!
    const absIn = path.join(ROOT, 'client/src/components/MapView3D.jsx');
    const absOut = path.join(outTmpDir, 'MapView3D_height_test.mjs');

    const mockMaplibreCode = `
      const noop = () => {};
      class MockMap {
        constructor(opts) {
          this._center = { lng: (opts?.center?.[0] ?? -122.4194), lat: (opts?.center?.[1] ?? 37.7749) };
          this._zoom = opts?.zoom ?? 17;
          this._pitch = opts?.pitch ?? 52;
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
          globalThis.__TEST_MAP_INSTANCE__ = this;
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
        jumpTo(o) {
          if (o?.zoom !== undefined) this._zoom = o.zoom;
          if (o?.bearing !== undefined) this._bearing = o.bearing;
          if (o?.pitch !== undefined) this._pitch = o.pitch;
        }
        easeTo() {}
        flyTo() {}
        fitBounds() {}
        remove() {}
        project([lng, lat]) {
          const x = 450 + (Number(lng) - this._center.lng) * 200000;
          const y = 380 - (Number(lat) - this._center.lat) * 200000;
          return { x, y };
        }
        unproject([x, y]) {
          return {
            lng: this._center.lng + (Number(x) - 450) / 200000,
            lat: this._center.lat - (Number(y) - 380) / 200000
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
      const maplibregl = {
        Map,
        NavigationControl,
        Marker,
        LngLatBounds,
        setWorkerUrl,
        MercatorCoordinate
      };
      export default maplibregl;
    `;

    // Stub map3dProjection so the draft prism projects cleanly onto predictable screen coordinates
    const mockProjectionCode = `
      export function projectLngLatAltToScreen(map, _ml, lng, lat, alt = 0) {
        const p = map.project([lng, lat]);
        return { x: p.x, y: p.y - Number(alt || 0) * 3, visible: true };
      }
      export function computePrismScreenGeometry(map, _ml, draft) {
        const c = map.project([draft.centerLng, draft.centerLat]);
        const hPx = Number(draft.heightMeters || 18) * 3;
        const bottom = [
          { x: c.x - 40, y: c.y - 30, visible: true },
          { x: c.x + 40, y: c.y - 30, visible: true },
          { x: c.x + 40, y: c.y + 30, visible: true },
          { x: c.x - 40, y: c.y + 30, visible: true }
        ];
        const top = bottom.map((pt) => ({ x: pt.x, y: pt.y - hPx, visible: true }));
        const topCenter = { x: c.x, y: c.y - hPx, visible: true };
        return {
          bottom,
          top,
          topCenter,
          screenBounds: { minX: c.x - 40, maxX: c.x + 40, minY: c.y - hPx - 30, maxY: c.y + 30 }
        };
      }
      export function computeDraft3DAutoFit() { return null; }
      export function hitTestMintedParcelPrism() { return false; }
      export function projectBoxFootprintToScreen() { return null; }
      export function collectProjectedBuildingOccluders() { return []; }
      export function pointInPolygon2D() { return false; }
      export function projectClippedPrismEdges() { return []; }
      export function resolveTerrainGroundMeters() { return 0; }
    `;

    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [
        {
          name: 'stub-map3d-height-test',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 's.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 's.url', namespace: 'stub-url' }));
            build.onResolve({ filter: /^maplibre-gl$/ }, () => ({ path: 'mock-ml', namespace: 'mock-ml' }));
            build.onResolve({ filter: /map3dProjection\.js$/ }, () => ({
              path: 'mock-proj',
              namespace: 'mock-proj'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'mock-ml' }, () => ({
              contents: mockMaplibreCode,
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'mock-proj' }, () => ({
              contents: mockProjectionCode,
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });

    const { default: MapView3D } = await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);

    const updates = [];
    let currentDraft = {
      id: 'draft-1',
      centerLat: 37.7749,
      centerLng: -122.4194,
      widthMeters: 20,
      depthMeters: 20,
      heightMeters: 18,
      rotationDeg: 0,
      customName: 'Tall Tower'
    };

    function Harness() {
      const [drafts, setDrafts] = React.useState([currentDraft]);
      return React.createElement(MapView3D, {
        parcels: [],
        sculptures: [],
        draftParcels: drafts,
        selectedDraftId: 'draft-1',
        drawMode: false,
        onUpdateDraft: (id, patch) => {
          updates.push({ id, ...patch });
          setDrafts((prev) =>
            prev.map((d) => {
              if (d.id !== id) return d;
              currentDraft = { ...d, ...patch };
              return currentDraft;
            })
          );
        },
        onSelectDraft: () => {},
        onAddDraft: () => {},
        onDraftGestureStart: () => {},
        onDraftGestureEnd: () => {}
      });
    }

    const view = RTL.render(React.createElement(Harness));
    const mapContainer = view.container.querySelector('.map-container');
    assert.ok(mapContainer, 'Expected .map-container to mount');

    // Give mapHostRef a deterministic bounding box (0,0 -> 900x650)
    const mapHost = mapContainer.firstElementChild;
    mapHost.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 900,
      bottom: 650,
      width: 900,
      height: 650
    });

    // Wait for mock MapLibre map to mount
    await RTL.waitFor(() => {
      assert.ok(globalThis.__TEST_MAP_INSTANCE__);
    });

    // Height handle orb sits at topCenter.x = 450, topCenter.y - 34 = (380 - 54) - 34 = 292
    let capturedPointerId = null;
    mapContainer.setPointerCapture = (pid) => {
      capturedPointerId = pid;
    };
    mapContainer.releasePointerCapture = () => {};

    // 1) Press & hold on the height handle orb (450, 292)
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 292
    });
    assert.equal(capturedPointerId, 7, 'Height drag must capture pointer so outside releases commit cleanly');

    // 2) Drag UPWARD to y=192 (+100px up) while holding primary mouse button (buttons: 1)
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 192
    });
    const tallHeight = currentDraft.heightMeters;
    assert.ok(tallHeight > 30, `Expected height to grow taller while dragging up, got ${tallHeight}`);

    // 3) Simulate the exact bug scenario: mouse button was released outside the map container
    //    (pointerup missed on container), and user moves mouse BACK DOWN with buttons === 0!
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 0,
      pointerId: 7,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 420
    });
    assert.equal(
      currentDraft.heightMeters,
      tallHeight,
      `Height must NEVER drop when mouse moves down without holding button (expected ${tallHeight}, got ${currentDraft.heightMeters})`
    );

    // 4) Click off on empty map space (100, 100) -> desired height stays locked!
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 8,
      pointerType: 'mouse',
      clientX: 100,
      clientY: 100
    });
    RTL.fireEvent.pointerUp(mapContainer, {
      button: 0,
      buttons: 0,
      pointerId: 8,
      pointerType: 'mouse',
      clientX: 100,
      clientY: 100
    });
    assert.equal(currentDraft.heightMeters, tallHeight, 'Clicking off must preserve desired height');

    // 5) Test global window mouseup commits height drag even if released outside mapContainer
    const newOrbY = 380 - tallHeight * 3 - 34;
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 9,
      pointerType: 'mouse',
      clientX: 450,
      clientY: newOrbY
    });
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 9,
      pointerType: 'mouse',
      clientX: 450,
      clientY: newOrbY - 60
    });
    const evenTaller = currentDraft.heightMeters;
    assert.ok(evenTaller > tallHeight, `Expected second upward drag to increase height beyond ${tallHeight}`);
    dom.window.dispatchEvent(new dom.window.MouseEvent('mouseup', { bubbles: true }));
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 9,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 500
    });
    assert.equal(
      currentDraft.heightMeters,
      evenTaller,
      'Global window mouseup must terminate gizmo drag immediately so height never drops'
    );

    // 6) Holding Spacebar enables Hand Pan on MapView3D even while draft orbit mode has dragPan disabled
    const mockMap = globalThis.__TEST_MAP_INSTANCE__;
    mockMap.dragPan.disable();
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    );
    assert.equal(mockMap.dragPan.isEnabled(), true, 'Holding Spacebar must enable MapView3D dragPan');
    assert.equal(mapContainer.getAttribute('data-space-pan'), 'ready');

    // Dragging over the height handle while Spacebar is held pans the map instead of grabbing the gizmo
    const beforeSpaceHeight = currentDraft.heightMeters;
    RTL.fireEvent.pointerDown(mapContainer, {
      button: 0,
      buttons: 1,
      pointerId: 10,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 380 - beforeSpaceHeight * 3 - 34
    });
    RTL.fireEvent.pointerMove(mapContainer, {
      buttons: 1,
      pointerId: 10,
      pointerType: 'mouse',
      clientX: 450,
      clientY: 520
    });
    assert.equal(currentDraft.heightMeters, beforeSpaceHeight, 'Spacebar pan must not mutate draft height');
    dom.window.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true }));
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true, cancelable: true })
    );

    cleanup();
    resetSpacebarMapPanForTest();
  });
});
