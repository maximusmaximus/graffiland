import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { resolveVisibleParcelFadeOverride } from '../client/src/utils/landMapHelpers.js';
import { compute3DLandDistanceFade } from '../client/src/utils/prismDepthFade.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function buildRectCorners(centerLng, centerLat, widthM, depthM) {
  const halfLat = (depthM * 0.5) / 111320;
  const halfLng = (widthM * 0.5) / (111320 * Math.cos((centerLat * Math.PI) / 180));
  const corners = [
    [centerLng - halfLng, centerLat + halfLat],
    [centerLng + halfLng, centerLat + halfLat],
    [centerLng + halfLng, centerLat - halfLat],
    [centerLng - halfLng, centerLat - halfLat]
  ];
  return { corners, ring: [...corners, corners[0]] };
}

describe('resolveVisibleParcelFadeOverride — Mint Land boundaries & rendered-model label visibility', () => {
  test('1. Keeps on-screen occupied lands fully visible in Mint Land mode even past 155m distance fade cutoff', () => {
    const raw204m = compute3DLandDistanceFade({
      avgDepth: 204,
      focusDepth: 80,
      pitchDeg: 58,
      distanceMeters: 204,
      blockFullMeters: 85,
      blockFadeEndMeters: 155,
      isSelected: false
    });
    assert.equal(raw204m.landAlpha, 0);
    assert.equal(raw204m.labelAlpha, 0);

    const mintOverride = resolveVisibleParcelFadeOverride({
      rawDistFade: raw204m,
      isInViewport: true,
      isMintLandView: true,
      hasRenderedModel: false,
      mapZoom: 17
    });
    assert.equal(mintOverride.landAlpha, 1);
    assert.ok(mintOverride.labelAlpha >= 0.92);
    assert.equal(mintOverride.isFocused, true);
  });

  test('2. Keeps parent land boundary & label visible whenever a closest-5 3D model is rendered in Explore mode', () => {
    const raw204m = compute3DLandDistanceFade({
      avgDepth: 204,
      focusDepth: 80,
      pitchDeg: 58,
      distanceMeters: 204,
      blockFullMeters: 85,
      blockFadeEndMeters: 155,
      isSelected: false
    });
    const renderedModelOverride = resolveVisibleParcelFadeOverride({
      rawDistFade: raw204m,
      isInViewport: true,
      isMintLandView: false,
      hasRenderedModel: true,
      mapZoom: 17
    });
    assert.ok(renderedModelOverride.landAlpha >= 0.92);
    assert.ok(renderedModelOverride.labelAlpha >= 0.92);
    assert.equal(renderedModelOverride.isFocused, true);

    // Distant empty land without a rendered model still fades cleanly in street-level Explore mode
    const emptyDistant = resolveVisibleParcelFadeOverride({
      rawDistFade: raw204m,
      isInViewport: true,
      isMintLandView: false,
      hasRenderedModel: false,
      mapZoom: 17
    });
    assert.equal(emptyDistant.landAlpha, 0);
    assert.equal(emptyDistant.labelAlpha, 0);

    // Off-screen parcels are never overridden
    const offscreen = resolveVisibleParcelFadeOverride({
      rawDistFade: raw204m,
      isInViewport: false,
      isMintLandView: true,
      hasRenderedModel: true,
      mapZoom: 17
    });
    assert.equal(offscreen.landAlpha, 0);
    assert.equal(offscreen.labelAlpha, 0);
  });
});

describe('MapView3D — Occupied boundaries during Mint Land & labels for visible 3D models (Marina Ends scenario)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let MapView3D;

  const mapState = {
    layers: new Map(),
    sources: new Map(),
    featureStates: new Map(),
    paintChanges: [],
    handlers: new Map(),
    strokes: []
  };

  function makeMercatorFromLngLat(lng, lat, alt = 0) {
    const x = (lng + 180) / 360;
    const latRad = (lat * Math.PI) / 180;
    const y = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
    const metersPerMerc = 40075016.68557849 * Math.cos(latRad);
    const z = Number(alt || 0) / Math.max(1, metersPerMerc);
    return { x, y, z };
  }

  // Linear projection matrix centered on Marina Ends (~37.8063, -122.4413) so:
  // - Marina Ends sits top-left-center
  // - GOT CRYPTO BROTENDOS (204m east) sits cleanly in the bottom-right viewport
  // - Fillmore Ends (330m east, 144.3m tall) sits inside the right edge with its tall roof projecting off top (y < 0)
  // - Empty Distant Far Land (280m south-west) sits inside bottom-left viewport
  function buildTestProjectionMatrix() {
    const origin = makeMercatorFromLngLat(-122.4401, 37.8064, 0);
    // Map delta mercator x/y/z -> clip coordinates cleanly inside [-0.95, 0.95]
    const sx = 95000;
    const sy = -95000;
    const sz = 110000;
    // Column-major 4x4 matrix where:
    // ox = sx * (x - origin.x), oy = sy * (y - origin.y) + sz * z, ow = 1
    // Note: in map3dProjection, screenY = (1 - oy/ow) * 0.5 * h -> larger +oy moves UP on screen.
    return [
      sx, 0, 0, 0,
      0, sy, 0, 0,
      0, sz, 1, 0,
      -sx * origin.x, -sy * origin.y, 0.5, 1
    ];
  }

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(outTmpDir, `${safeName}.mjs`);

    const mockMapLibrePlugin = {
      name: 'mock-maplibre-mint-boundaries',
      setup(build) {
        build.onResolve({ filter: /^maplibre-gl$/ }, () => ({
          path: 'maplibre-gl',
          namespace: 'mock-maplibre'
        }));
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
        build.onLoad({ filter: /.*/, namespace: 'mock-maplibre' }, () => ({
          contents: `
            const hook = globalThis.__TEST_MINT_BOUNDARY_HOOK__;
            export function setWorkerUrl() {}
            export class NavigationControl {}
            export class Marker {
              constructor({ element } = {}) { this._el = element || null; }
              setLngLat() { return this; }
              addTo() { return this; }
              remove() {}
              getElement() { return this._el; }
            }
            export class LngLatBounds {
              extend() { return this; }
            }
            export const MercatorCoordinate = {
              fromLngLat([lng, lat], alt = 0) {
                return hook.fromLngLat(lng, lat, alt);
              }
            };
            export class Map {
              constructor(opts) {
                this._container = opts.container;
                this._center = { lng: -122.4401, lat: 37.8064 };
                this._zoom = 17;
                this._pitch = 58;
                this._bearing = 0;
                this._canvas = document.createElement('canvas');
                Object.defineProperty(this._canvas, 'clientWidth', { value: 1000, configurable: true });
                Object.defineProperty(this._canvas, 'clientHeight', { value: 700, configurable: true });
                this._canvas.width = 1000;
                this._canvas.height = 700;
                this._canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 700 });
                this.dragPan = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.dragRotate = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.scrollZoom = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.touchZoomRotate = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.doubleClickZoom = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.boxZoom = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.touchPitch = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.keyboard = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.transform = {
                  width: 1000,
                  height: 700,
                  projMatrix: hook.buildMatrix()
                };
                hook.onMapCreated(this);
                setTimeout(() => {
                  for (const evName of ['style.load', 'load', 'render']) {
                    const cbs = hook.handlers.get(evName) || [];
                    for (const cb of cbs) cb();
                  }
                }, 0);
              }
              on(ev, cb) {
                const list = hook.handlers.get(ev) || [];
                list.push(cb);
                hook.handlers.set(ev, list);
              }
              off(ev, cb) {
                const list = hook.handlers.get(ev) || [];
                hook.handlers.set(ev, list.filter((fn) => fn !== cb));
              }
              once(ev, cb) { this.on(ev, cb); }
              addControl() {}
              removeControl() {}
              resize() {}
              remove() {}
              triggerRepaint() {
                const cbs = hook.handlers.get('render') || [];
                for (const cb of cbs) cb();
              }
              isStyleLoaded() { return true; }
              getTerrain() { return null; }
              getStyle() { return { layers: Array.from(hook.layers.values()) }; }
              getCanvas() { return this._canvas; }
              getContainer() { return this._container; }
              getCenter() { return this._center; }
              getZoom() { return this._zoom; }
              getPitch() { return this._pitch; }
              getBearing() { return this._bearing; }
              getBounds() {
                return {
                  getWest: () => -122.45,
                  getEast: () => -122.43,
                  getSouth: () => 37.80,
                  getNorth: () => 37.81
                };
              }
              setTerrain() {}
              setStyle() {}
              setFog() {}
              easeTo() {}
              flyTo() {}
              jumpTo() {}
              fitBounds() {}
              project([lng, lat]) {
                const m = hook.fromLngLat(lng, lat, 0);
                const mat = this.transform.projMatrix;
                const ox = mat[0] * m.x + mat[4] * m.y + mat[8] * m.z + mat[12];
                const oy = mat[1] * m.x + mat[5] * m.y + mat[9] * m.z + mat[13];
                const ow = mat[3] * m.x + mat[7] * m.y + mat[11] * m.z + mat[15];
                return { x: (ox / ow + 1) * 500, y: (1 - oy / ow) * 350 };
              }
              unproject([x, y]) {
                return { lng: -122.441346, lat: 37.806305 };
              }
              queryRenderedFeatures() { return []; }
              getSource(id) { return hook.sources.get(id) || null; }
              addSource(id, spec) {
                const src = {
                  id,
                  spec,
                  data: spec?.data || null,
                  setData(d) { this.data = d; }
                };
                hook.sources.set(id, src);
              }
              getLayer(id) { return hook.layers.get(id) || null; }
              addLayer(layer) {
                if (layer?.type === 'custom' && typeof layer.onAdd === 'function') {
                  // Do not initialize real Three.js WebGL context inside jsdom
                }
                hook.layers.set(layer.id, layer);
              }
              removeLayer(id) { hook.layers.delete(id); }
              setPaintProperty(id, prop, val) {
                const layer = hook.layers.get(id);
                if (layer) {
                  layer.paint = { ...(layer.paint || {}), [prop]: val };
                }
                hook.paintChanges.push({ id, prop, val });
              }
              setLayoutProperty() {}
              setFilter() {}
              setFeatureState({ source, id }, state) {
                const key = source + ':' + id;
                hook.featureStates.set(key, { ...(hook.featureStates.get(key) || {}), ...state });
              }
            }
            export default { Map, NavigationControl, Marker, LngLatBounds, MercatorCoordinate, setWorkerUrl };
          `,
          loader: 'js'
        }));
      }
    };

    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [mockMapLibrePlugin],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-mint-boundaries-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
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
    Object.defineProperty(dom.window, 'innerWidth', { value: 1280, writable: true, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: 800, writable: true, configurable: true });
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
      if (type !== '2d') return null;
      return {
        strokeStyle: '',
        fillStyle: '',
        shadowColor: '',
        shadowBlur: 0,
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        globalAlpha: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {},
        restore() {},
        setTransform() {},
        clearRect() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        rect() {},
        roundRect() {},
        clip() {},
        ellipse() {},
        arc() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        setLineDash() {},
        translate() {},
        rotate() {},
        scale() {},
        fill() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        strokeText() {},
        measureText: (t) => ({ width: String(t || '').length * 7 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        stroke() {
          mapState.strokes.push({
            strokeStyle: String(this.strokeStyle || ''),
            globalAlpha: Number(this.globalAlpha)
          });
        }
      };
    };

    // Give map containers deterministic non-zero bounding boxes in jsdom
    const origGetBcr = dom.window.HTMLElement.prototype.getBoundingClientRect;
    dom.window.HTMLElement.prototype.getBoundingClientRect = function getBcr() {
      if (this.classList?.contains('map3d-host') || this.classList?.contains('map3d-stage')) {
        return { left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700 };
      }
      return origGetBcr.call(this);
    };

    globalThis.__TEST_MINT_BOUNDARY_HOOK__ = {
      layers: mapState.layers,
      sources: mapState.sources,
      featureStates: mapState.featureStates,
      paintChanges: mapState.paintChanges,
      handlers: mapState.handlers,
      fromLngLat: makeMercatorFromLngLat,
      buildMatrix: buildTestProjectionMatrix,
      onMapCreated(instance) {
        mapState.map = instance;
      }
    };

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    ({ default: MapView3D } = await loadJsxModule('client/src/components/MapView3D.jsx'));
  });

  after(() => {
    cleanup?.();
    delete globalThis.__TEST_MINT_BOUNDARY_HOOK__;
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('3. Shows occupied boundaries & labels across viewport in Mint Land mode and protects closest-5 rendered model lands in Explore mode', async () => {
    mapState.layers.clear();
    mapState.sources.clear();
    mapState.featureStates.clear();
    mapState.paintChanges.length = 0;
    mapState.handlers.clear();
    mapState.strokes.length = 0;

    const marinaEndsGeom = buildRectCorners(-122.441346, 37.806305, 120, 36.7);
    const brotendosGeom = buildRectCorners(-122.439022, 37.806616, 6, 6);
    const fillmoreGeom = buildRectCorners(-122.437554, 37.806586, 45, 5.5);
    const distantEmptyGeom = buildRectCorners(-122.4426, 37.8042, 12, 12);

    const parcels = [
      {
        parcelId: 'GLAND-9Q8ZJF2V',
        customName: 'Marina Ends',
        displayName: 'Marina Ends',
        stewardStatus: 'awakened',
        sculptureCount: 0,
        centerLat: 37.806305,
        centerLng: -122.441346,
        volume: {
          parcelId: 'GLAND-9Q8ZJF2V',
          centerLat: 37.806305,
          centerLng: -122.441346,
          widthMeters: 120,
          depthMeters: 36.7,
          heightMeters: 18,
          rotationDeg: 0,
          ...marinaEndsGeom
        }
      },
      {
        parcelId: 'GLAND-9Q8ZJF6X',
        customName: 'GOT CRYPTO BROTENDOS',
        displayName: 'GOT CRYPTO BROTENDOS',
        stewardStatus: 'awakened',
        sculptureCount: 1,
        centerLat: 37.806616,
        centerLng: -122.439022,
        volume: {
          parcelId: 'GLAND-9Q8ZJF6X',
          centerLat: 37.806616,
          centerLng: -122.439022,
          widthMeters: 6,
          depthMeters: 6,
          heightMeters: 8,
          rotationDeg: 0,
          ...brotendosGeom
        }
      },
      {
        parcelId: 'GLAND-9Q8ZJF7X',
        customName: 'Fillmore Ends',
        displayName: 'Fillmore Ends',
        stewardStatus: 'awakened',
        sculptureCount: 0,
        centerLat: 37.806586,
        centerLng: -122.437554,
        volume: {
          parcelId: 'GLAND-9Q8ZJF7X',
          centerLat: 37.806586,
          centerLng: -122.437554,
          widthMeters: 45,
          depthMeters: 5.5,
          heightMeters: 144.3,
          rotationDeg: 0,
          ...fillmoreGeom
        }
      },
      {
        parcelId: 'GLAND-DISTANT-EMPTY',
        customName: 'Distant Empty Plot',
        displayName: 'Distant Empty Plot',
        stewardStatus: 'awakened',
        sculptureCount: 0,
        centerLat: 37.8042,
        centerLng: -122.4426,
        volume: {
          parcelId: 'GLAND-DISTANT-EMPTY',
          centerLat: 37.8042,
          centerLng: -122.4426,
          widthMeters: 12,
          depthMeters: 12,
          heightMeters: 10,
          rotationDeg: 0,
          ...distantEmptyGeom
        }
      }
    ];

    const sculptures = [
      {
        id: 'sc-brotendos-faucet',
        title: 'Got Crypto Brotendos? Faucet',
        parcelId: 'GLAND-9Q8ZJF6X',
        parcelName: 'GOT CRYPTO BROTENDOS',
        lat: 37.806616,
        lng: -122.439022,
        hidden: false
      }
    ];

    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels,
        sculptures,
        draftParcels: [],
        drawMode: false,
        mintLandMode: true,
        selectedDraftId: 'owned:GLAND-9Q8ZJF2V',
        selectedParcelId: 'GLAND-9Q8ZJF2V'
      })
    );

    await RTL.waitFor(() => {
      assert.ok(mapState.layers.has('owned-lands-mint-boundary'), 'owned-lands-mint-boundary WebGL layer must exist');
      assert.ok(mapState.featureStates.has('owned-lands:GLAND-9Q8ZJF6X'), 'GOT CRYPTO BROTENDOS feature state must be set');
    });

    // 1) In Mint Land mode: WebGL occupied boundary layer is active (non-zero dashed opacity)
    const mintBoundaryLayer = mapState.layers.get('owned-lands-mint-boundary');
    assert.equal(mintBoundaryLayer.type, 'line');
    assert.deepEqual(mintBoundaryLayer.paint['line-dasharray'], [3, 1.5]);
    assert.ok(Array.isArray(mintBoundaryLayer.paint['line-opacity']), 'owned-lands-mint-boundary opacity expression must be active in Mint mode');

    // 2) GOT CRYPTO BROTENDOS (204m away, past 155m cutoff) & Fillmore Ends (330m away, 144m tall)
    // BOTH retain fadeAlpha = 1 in Mint Land mode so their occupied boundaries are never erased!
    assert.equal(mapState.featureStates.get('owned-lands:GLAND-9Q8ZJF6X')?.fadeAlpha, 1);
    assert.equal(mapState.featureStates.get('owned-lands:GLAND-9Q8ZJF7X')?.fadeAlpha, 1);
    assert.equal(mapState.featureStates.get('owned-lands:GLAND-DISTANT-EMPTY')?.fadeAlpha, 1);

    // 3) Canvas2D stroked occupied land boundaries at crisp >= 0.7 alpha (not crushed to 0.25)
    const occupiedStrokes = mapState.strokes.filter((s) => s.globalAlpha >= 0.7 && s.globalAlpha < 0.9);
    assert.ok(
      occupiedStrokes.length > 0,
      'Expected crisp occupied-land boundary strokes (~0.72 alpha) in Mint Land mode'
    );

    // 4) Floating land labels for GOT CRYPTO BROTENDOS AND tall Fillmore Ends stay VISIBLE (display: flex)
    const brotendosLabel = view.container.querySelector('[data-land-name="GOT CRYPTO BROTENDOS"]');
    const brotendosPin = brotendosLabel?.closest('.map3d-owned-action-pin');
    assert.ok(brotendosPin, 'GOT CRYPTO BROTENDOS floating pin must exist');
    assert.equal(brotendosPin.style.display, 'flex', 'GOT CRYPTO BROTENDOS label must be visible (not display:none) in Mint Land mode');

    const fillmoreLabel = view.container.querySelector('[data-land-name="Fillmore Ends"]');
    const fillmorePin = fillmoreLabel?.closest('.map3d-owned-action-pin');
    assert.ok(fillmorePin, 'Fillmore Ends floating pin must exist');
    assert.equal(fillmorePin.style.display, 'flex', 'Tall Fillmore Ends label must stay visible even when its 144m roof projects off top');

    // 5) Actively drawing a new land (drawMode: true) STILL keeps all occupied boundaries crisp & visible
    mapState.strokes.length = 0;
    view.rerender(
      React.createElement(MapView3D, {
        parcels,
        sculptures,
        draftParcels: [],
        drawMode: true,
        mintLandMode: true,
        selectedDraftId: '',
        selectedParcelId: 'GLAND-9Q8ZJF2V'
      })
    );
    await RTL.waitFor(() => {
      assert.equal(mapState.featureStates.get('owned-lands:GLAND-9Q8ZJF6X')?.fadeAlpha, 1);
      assert.equal(mapState.featureStates.get('owned-lands:GLAND-9Q8ZJF2V')?.fadeAlpha, 1);
      assert.ok(
        mapState.strokes.some((s) => s.globalAlpha >= 0.7 && s.globalAlpha < 0.9),
        'Actively drawing must keep occupied land boundaries clearly stroked'
      );
    });

    // 6) Exit Mint Land mode -> Explore mode:
    // - owned-lands-mint-boundary turns off (opacity 0)
    // - GOT CRYPTO BROTENDOS (204m away, hosting visible closest-5 3D model) STILL keeps boundary >= 0.92 & visible label!
    // - Distant Empty Plot (260m+ away, no rendered model) cleanly fades to 0 & hides label.
    view.rerender(
      React.createElement(MapView3D, {
        parcels,
        sculptures,
        draftParcels: [],
        drawMode: false,
        mintLandMode: false,
        selectedDraftId: '',
        selectedParcelId: 'GLAND-9Q8ZJF2V'
      })
    );
    await RTL.waitFor(() => {
      assert.equal(mapState.layers.get('owned-lands-mint-boundary')?.paint?.['line-opacity'], 0);
      assert.ok(
        (mapState.featureStates.get('owned-lands:GLAND-9Q8ZJF6X')?.fadeAlpha || 0) >= 0.92,
        'Rendered closest-5 model land must keep visible boundary in Explore mode'
      );
      assert.equal(
        brotendosPin.style.display,
        'flex',
        'Rendered closest-5 model land must keep its visible label in Explore mode'
      );
      assert.equal(
        mapState.featureStates.get('owned-lands:GLAND-DISTANT-EMPTY')?.fadeAlpha,
        0,
        'Distant empty land past 155m should still fade out cleanly in street-level Explore mode'
      );
    });

    const emptyPin = view.container
      .querySelector('[data-land-name="Distant Empty Plot"]')
      ?.closest('.map3d-owned-action-pin');
    assert.equal(emptyPin?.style.display, 'none', 'Distant empty land label should stay hidden in Explore mode');
    cleanup();
  });
});
