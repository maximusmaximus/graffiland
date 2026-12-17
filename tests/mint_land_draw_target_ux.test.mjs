import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  FIRST_LAND_DRAW_TIP_STORAGE_KEY,
  drawTargetHoverPrismOverlay,
  getMouseDrawHoverLabel,
  hasSeenFirstLandDrawTip,
  markFirstLandDrawTipSeen,
  shouldShowFirstLandDrawPrompt
} from '../client/src/utils/mintLandDrawGuidance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Mint Land Bold Target Drawing Tool & First-Land Guidance Helpers', () => {
  test('first-land draw tip storage helpers round-trip cleanly and handle restricted storage safely', () => {
    const map = new Map();
    const fakeStore = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v))
    };
    assert.equal(hasSeenFirstLandDrawTip(fakeStore), false);
    assert.equal(markFirstLandDrawTipSeen(fakeStore), true);
    assert.equal(map.get(FIRST_LAND_DRAW_TIP_STORAGE_KEY), '1');
    assert.equal(hasSeenFirstLandDrawTip(fakeStore), true);

    const throwingStore = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      }
    };
    assert.equal(hasSeenFirstLandDrawTip(throwingStore), false);
    assert.equal(markFirstLandDrawTipSeen(throwingStore), false);
  });

  test('shouldShowFirstLandDrawPrompt and hover label activate only on first mouse hover before drawing a land', () => {
    assert.equal(
      shouldShowFirstLandDrawPrompt({
        hasSeenTip: false,
        isDrawModeActive: true,
        hasMouseHoverPreview: false,
        existingDraftCount: 0
      }),
      false,
      'Must wait until the user sees the mouse drawing item'
    );
    assert.equal(
      shouldShowFirstLandDrawPrompt({
        hasSeenTip: false,
        isDrawModeActive: true,
        hasMouseHoverPreview: true,
        existingDraftCount: 0
      }),
      true
    );
    assert.equal(
      shouldShowFirstLandDrawPrompt({
        hasSeenTip: true,
        isDrawModeActive: true,
        hasMouseHoverPreview: true,
        existingDraftCount: 0
      }),
      false
    );
    assert.equal(
      shouldShowFirstLandDrawPrompt({
        hasSeenTip: false,
        isDrawModeActive: true,
        hasMouseHoverPreview: true,
        existingDraftCount: 1
      }),
      false
    );

    assert.match(getMouseDrawHoverLabel({ showFirstLandPrompt: true }), /Draw your first land/i);
    assert.match(getMouseDrawHoverLabel({ showFirstLandPrompt: false }), /Click or drag to draw land/i);
  });

  test('drawTargetHoverPrismOverlay strokes bold target outline, 4 corner brackets, and center reticle', () => {
    const ops = [];
    const ctx = {
      save: () => ops.push('save'),
      restore: () => ops.push('restore'),
      beginPath: () => ops.push('beginPath'),
      closePath: () => ops.push('closePath'),
      moveTo: (x, y) => ops.push(['moveTo', Math.round(x), Math.round(y)]),
      lineTo: (x, y) => ops.push(['lineTo', Math.round(x), Math.round(y)]),
      arc: (x, y, r) => ops.push(['arc', Math.round(x), Math.round(y), r]),
      stroke: () => ops.push('stroke'),
      fill: () => ops.push('fill')
    };
    const geom = {
      bottom: [
        { x: 100, y: 100 },
        { x: 180, y: 100 },
        { x: 180, y: 160 },
        { x: 100, y: 160 }
      ]
    };
    drawTargetHoverPrismOverlay(ctx, geom, { showTargetReticle: true });

    const strokes = ops.filter((o) => o === 'stroke').length;
    const arcs = ops.filter((o) => Array.isArray(o) && o[0] === 'arc');
    assert.ok(strokes >= 14, `Expected bold outline + 4 brackets + reticle ticks, got ${strokes} strokes`);
    assert.equal(arcs.length, 4, 'Expected 2 target rings (backing + neon) and 2 center bullseye pips');
    // Center of 100..180, 100..160 is (140, 130)
    assert.equal(arcs[0][1], 140);
    assert.equal(arcs[0][2], 130);
  });
});

describe('Mint Land Draw Tool After Naming & First-Time Mouse Target Prompt UI (React + jsdom)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

  async function loadComponent(relPath, outName) {
    const outfile = path.join(outTmpDir, outName);
    if (!fs.existsSync(outfile)) {
      await esbuild.build({
        entryPoints: [path.join(ROOT, relPath)],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        outfile,
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        external: ['react', 'react-dom', 'react-dom/client', 'ethers', 'xeroemoji', 'three'],
        plugins: [
          {
            name: 'stub-mint-draw-deps',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, (args) => ({
                path: args.path,
                namespace: 'css-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
                contents: '',
                loader: 'js'
              }));
              build.onResolve({ filter: /\?url$/ }, (args) => ({
                path: args.path,
                namespace: 'url-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
                contents: 'export default "";',
                loader: 'js'
              }));
              build.onResolve({ filter: /^maplibre-gl$/ }, () => ({
                path: 'maplibre-gl',
                namespace: 'maplibre-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'maplibre-stub' }, () => ({
                contents: `
                  export function setWorkerUrl() {}
                  export class LngLatBounds {
                    extend() { return this; }
                    getWest() { return -122.6; }
                    getEast() { return -122.4; }
                    getSouth() { return 37.7; }
                    getNorth() { return 37.85; }
                  }
                  export class NavigationControl {}
                  export class Marker {
                    constructor({ element } = {}) { this._el = element || null; }
                    setLngLat() { return this; }
                    addTo() { return this; }
                    remove() {}
                    getElement() { return this._el; }
                  }
                  export class Map {
                    constructor() {
                      this._center = { lat: 37.77, lng: -122.42 };
                      this._zoom = 17;
                      this._pitch = 52;
                      this._bearing = -45;
                      const noopHandler = { enable() {}, disable() {}, isEnabled() { return true; } };
                      this.dragPan = noopHandler;
                      this.dragRotate = noopHandler;
                      this.scrollZoom = noopHandler;
                      this.boxZoom = noopHandler;
                      this.doubleClickZoom = noopHandler;
                      this.touchZoomRotate = noopHandler;
                      this.touchPitch = noopHandler;
                      this.keyboard = noopHandler;
                      this._canvas = document.createElement('canvas');
                      Object.defineProperty(this._canvas, 'clientWidth', { value: 844, configurable: true });
                      Object.defineProperty(this._canvas, 'clientHeight', { value: 715, configurable: true });
                    }
                    addControl() {}
                    on() {}
                    off() {}
                    once() {}
                    getCanvas() { return this._canvas; }
                    getCenter() { return this._center; }
                    getZoom() { return this._zoom; }
                    getPitch() { return this._pitch; }
                    getBearing() { return this._bearing; }
                    getBounds() { return new LngLatBounds(); }
                    getSource() { return null; }
                    getLayer() { return null; }
                    isStyleLoaded() { return false; }
                    project() { return { x: 420, y: 350 }; }
                    unproject() { return { lat: 37.77, lng: -122.42 }; }
                    resize() {}
                    triggerRepaint() {}
                    remove() {}
                    flyTo() {}
                    jumpTo() {}
                    easeTo() {}
                    fitBounds() {}
                  }
                  export default { Map, Marker, NavigationControl, LngLatBounds, setWorkerUrl };
                `,
                loader: 'js'
              }));
              build.onResolve({ filter: /map3dSculptureLayer\.js$/ }, () => ({
                path: 'map3dSculptureLayer',
                namespace: 'three-layer-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'three-layer-stub' }, () => ({
                contents: `
                  export const DESKTOP_MAP_MAX_ACTIVE_LANDS = 4;
                  export const DESKTOP_MAP_PREFETCH_PADDING_PX = 180;
                  export const MAP_MIN_CLOSEST_RENDERED_MODELS = 5;
                  export function collectVisibleAndPrefetchParcelIds() { return { visibleParcelIds: [], prefetchParcelIds: [] }; }
                  export function createSculptureThreeLayer() { return null; }
                  export function selectClosestRenderedSculptures() { return { closestIds: new Set(), closestParcelIds: new Set() }; }
                  export function selectDesktopActive3DLands() { return { activeParcelIds: new Set(), orderedParcelIds: [], zoomedOut: false }; }
                `,
                loader: 'js'
              }));
            }
          }
        ]
      });
    }
    const mod = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
    return mod.default || mod.DesktopLandBuilderPanel;
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.mint-draw-target-test-cache-'));
    origFetch = globalThis.fetch;

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    globalThis.fetch = origFetch;
    dom?.window?.close?.();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('DesktopLandBuilderPanel lets users re-select the bold target drawing tool right after naming a draft or minted land', async () => {
    const DesktopLandBuilderPanel = await loadComponent(
      'client/src/components/DesktopLandBuilderPanel.jsx',
      'DesktopLandBuilderPanel.mjs'
    );

    const draftBase = {
      id: 'draft-1',
      parcelId: 'GLAND-DRAFT1',
      centerLat: 37.77,
      centerLng: -122.42,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 14,
      zScale: 1,
      rotationDeg: 0,
      valid: true,
      hasOverlap: false,
      customName: ''
    };

    let selectedDrawToolCalls = 0;
    let toggledDrawCalls = 0;

    // 1) Unnamed draft -> top bold target Draw Land button exists; Draw Another stays hidden until named
    const view = RTL.render(
      React.createElement(DesktopLandBuilderPanel, {
        draftParcels: [draftBase],
        selectedDraftId: 'draft-1',
        drawMode: false,
        user: { id: 'u1', username: 'artist' },
        onToggleDrawMode: () => {
          toggledDrawCalls += 1;
        },
        onSelectDrawTool: () => {
          selectedDrawToolCalls += 1;
        },
        onUpdateDraft: () => {},
        onMintDraft: () => {}
      })
    );

    const topDrawBtn = view.getByTestId('land-draw-tool-btn');
    assert.ok(topDrawBtn.classList.contains('land-draw-target-btn'));
    assert.equal(view.queryByTestId('land-editor-draw-again-btn'), null);

    // 2) User names the land -> top Draw Land gets named-ready target highlight AND "Draw Another" appears right in editor actions
    view.rerender(
      React.createElement(DesktopLandBuilderPanel, {
        draftParcels: [{ ...draftBase, customName: 'Sunset Courtyard' }],
        selectedDraftId: 'draft-1',
        drawMode: false,
        user: { id: 'u1', username: 'artist' },
        onToggleDrawMode: () => {
          toggledDrawCalls += 1;
        },
        onSelectDrawTool: () => {
          selectedDrawToolCalls += 1;
        },
        onUpdateDraft: () => {},
        onMintDraft: () => {}
      })
    );

    assert.ok(view.getByTestId('land-draw-tool-btn').classList.contains('is-named-ready'));
    const drawAgainBtn = view.getByTestId('land-editor-draw-again-btn');
    assert.ok(drawAgainBtn.classList.contains('land-draw-target-btn'));
    assert.match(drawAgainBtn.textContent, /Draw Another/i);

    RTL.fireEvent.click(drawAgainBtn);
    assert.equal(selectedDrawToolCalls, 1);

    RTL.fireEvent.click(view.getByTestId('land-draw-tool-btn'));
    assert.equal(toggledDrawCalls, 1);
    cleanup();
  });

  test('MapView3D shows bold target Draw Tool only in Mint Land mode and prompts "Draw your first land" on first mouse hover', async () => {
    globalThis.localStorage.removeItem(FIRST_LAND_DRAW_TIP_STORAGE_KEY);
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const MapView3D = await loadComponent('client/src/components/MapView3D.jsx', 'MapView3D.mjs');
    let mapToggleCalls = 0;

    // 1) Browsing mode (mintLandMode: false) -> map toolbar draw button stays hidden
    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels: [],
        sculptures: [],
        draftParcels: [],
        mintLandMode: false,
        drawMode: false,
        onToggleDrawMode: () => {
          mapToggleCalls += 1;
        }
      })
    );
    assert.equal(view.queryByTestId('map3d-draw-tool-btn'), null);
    assert.equal(view.queryByTestId('map3d-first-land-draw-hint'), null);

    // 2) Enter Mint Land mode with drawMode active -> bold target Draw Tool button appears
    view.rerender(
      React.createElement(MapView3D, {
        parcels: [],
        sculptures: [],
        draftParcels: [],
        mintLandMode: true,
        drawMode: true,
        onToggleDrawMode: () => {
          mapToggleCalls += 1;
        }
      })
    );

    const mapDrawBtn = view.getByTestId('map3d-draw-tool-btn');
    assert.ok(mapDrawBtn.classList.contains('map3d-draw-target-btn'));
    assert.equal(mapDrawBtn.getAttribute('aria-pressed'), 'true');
    // Prompt waits until the user actually moves their mouse onto the map and sees the mouse target item
    assert.equal(view.queryByTestId('map3d-first-land-draw-hint'), null);

    // 3) First time user hovers mouse onto map -> mouse draw item activates & "Draw your first land" banner appears!
    const mapContainer = view.container.querySelector('.map-container');
    assert.ok(mapContainer);
    await RTL.act(async () => {
      RTL.fireEvent.pointerMove(mapContainer, { clientX: 240, clientY: 220 });
    });

    await RTL.waitFor(() => {
      const hint = view.getByTestId('map3d-first-land-draw-hint');
      assert.match(hint.textContent, /Draw your first land/i);
    });

    // 4) Clicking "Got it" dismisses the first-time hint and persists to localStorage
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('map3d-first-land-draw-hint-dismiss'));
    });
    assert.equal(view.queryByTestId('map3d-first-land-draw-hint'), null);
    assert.equal(globalThis.localStorage.getItem(FIRST_LAND_DRAW_TIP_STORAGE_KEY), '1');

    // Clicking the map toolbar Draw Tool button toggles draw mode
    RTL.fireEvent.click(mapDrawBtn);
    assert.equal(mapToggleCalls, 1);
    cleanup();
  });
});
