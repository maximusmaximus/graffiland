import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  buildFallbackParcelFromSearchItem,
  buildFallbackSculptureFromSearchItem,
  computeDesktopMapFocusPadding,
  isExactSearchItemMatch
} from '../client/src/utils/landSearchHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Desktop Search-to-Land Big Map Preview Helpers & Wiring', () => {
  test('computeDesktopMapFocusPadding clears top-left region card when open and balances HUD insets when focusing a land', () => {
    const landPad = computeDesktopMapFocusPadding({
      viewportWidth: 844,
      viewportHeight: 715,
      activeRegionCardOpen: false
    });
    assert.ok(landPad.top >= 60 && landPad.top <= 80);
    assert.ok(landPad.bottom >= 32 && landPad.bottom <= 52);
    assert.ok(landPad.left >= 20 && landPad.left <= 36);
    assert.equal(landPad.left, landPad.right);

    const regionPad = computeDesktopMapFocusPadding({
      viewportWidth: 844,
      viewportHeight: 715,
      activeRegionCardOpen: true
    });
    assert.ok(
      regionPad.left >= 300,
      `Desktop active region card padding must clear left overlay (~320px), got ${regionPad.left}`
    );
    assert.ok(regionPad.top >= 80);

    const narrowPad = computeDesktopMapFocusPadding({
      viewportWidth: 520,
      viewportHeight: 600,
      activeRegionCardOpen: true
    });
    assert.ok(narrowPad.left <= 52, `Narrow viewport should not over-pad left (${narrowPad.left})`);
  });

  test('isExactSearchItemMatch matches exact Land/Sculpture titles & parcelIds but rejects unrelated places', () => {
    assert.equal(
      isExactSearchItemMatch(
        { label: 'KEEPITSIMP tm', category: 'land', isVirtualLand: true, parcelId: 'GLAND-9Q8YU1K8' },
        'keepitsimp tm'
      ),
      true
    );
    assert.equal(
      isExactSearchItemMatch(
        { label: 'KEEPITSIMP tm', category: 'land', isVirtualLand: true, parcelId: 'GLAND-9Q8YU1K8' },
        'GLAND-9Q8YU1K8'
      ),
      true
    );
    assert.equal(
      isExactSearchItemMatch(
        { label: 'Happy Birthday Arch', category: 'art', isSculpture: true, sculptureId: 'sc-1' },
        'Happy Birthday Arch'
      ),
      true
    );
    assert.equal(
      isExactSearchItemMatch({ label: 'TM', category: 'country', isRegion: true }, 'TM'),
      false
    );
    assert.equal(
      isExactSearchItemMatch(
        { label: 'KEEPITSIMP tm', category: 'land', isVirtualLand: true },
        'Happy Birthday'
      ),
      false
    );
  });

  test('fallback parcel and sculpture builders produce navigable objects with stub flags', () => {
    const p = buildFallbackParcelFromSearchItem({
      label: 'KEEPITSIMP tm',
      parcelId: 'gland-9q8yu1k8',
      lat: 37.755976,
      lng: -122.51318,
      sculptureCount: 23,
      ownerUsername: 'harrison'
    });
    assert.equal(p.parcelId, 'GLAND-9Q8YU1K8');
    assert.equal(p.customName, 'KEEPITSIMP tm');
    assert.equal(p.centerLat, 37.755976);
    assert.equal(p.centerLng, -122.51318);
    assert.equal(p.isStubFromSearch, true);

    const sc = buildFallbackSculptureFromSearchItem({
      label: 'Happy Birthday Arch',
      sculptureId: 'sc-hbd-1',
      parcelId: 'gland-9q8yu1k8',
      lat: 37.755976,
      lng: -122.51318
    });
    assert.equal(sc.id, 'sc-hbd-1');
    assert.equal(sc.parcelId, 'GLAND-9Q8YU1K8');
    assert.equal(sc.title, 'Happy Birthday Arch');
    assert.equal(sc.isStubFromSearch, true);
  });

  test('DesktopHub wires real mapStageRef sizing, on-demand land hydration, and upsert voxel merging', () => {
    const desktopSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    assert.match(desktopSrc, /className="desktop-map-stage"\s+ref=\{mapStageRef\}/);
    assert.match(desktopSrc, /function getMapStageViewportSize\(/);
    assert.match(desktopSrc, /const upsertParcelInState = useCallback\(/);
    assert.match(desktopSrc, /const hydrateLandForMapPreview = useCallback\(/);
    assert.match(desktopSrc, /onNavigateParcel=\{\(land, opts\) => focusLandOnMap\(land, opts\)\}/);
    assert.match(desktopSrc, /focusLandForSculpture\(sc, opts\)/);
    assert.match(
      desktopSrc,
      /mergeSculpturesPreservingVoxels\(prev, hydratedList, \{ replaceAll: false \}\)/
    );
  });
});

describe('MapView3D Search Selection & Big Map Preview Visibility (React + jsdom)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;
  let mapSpyCalls;

  async function loadMapView3D() {
    const outfile = path.join(outTmpDir, 'MapView3D.mjs');
    if (!fs.existsSync(outfile)) {
      await esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/MapView3D.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        outfile,
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        external: ['react', 'react-dom', 'react-dom/client', 'ethers', 'xeroemoji', 'three'],
        plugins: [
          {
            name: 'stub-map3d-deps',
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
                    constructor() { this._pts = []; }
                    extend(pt) { this._pts.push(pt); return this; }
                    getWest() { return -122.6; }
                    getEast() { return -122.4; }
                    getSouth() { return 37.7; }
                    getNorth() { return 37.85; }
                  }
                  export class NavigationControl {}
                  export class Marker {
                    constructor({ element } = {}) { this._el = element || null; }
                    setLngLat(ll) { this._ll = ll; return this; }
                    addTo() { return this; }
                    remove() {}
                    getElement() { return this._el; }
                  }
                  export class Map {
                    constructor() {
                      this._center = { lat: 37.77, lng: -122.42 };
                      this._zoom = 15;
                      this._pitch = 52;
                      this._bearing = -45;
                      this._handlers = {};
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
                    on(ev, fn) { (this._handlers[ev] ||= []).push(fn); }
                    off() {}
                    once(ev, fn) { (this._handlers[ev] ||= []).push(fn); }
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
                    resize() {}
                    triggerRepaint() {}
                    remove() {}
                    flyTo(opts) {
                      globalThis.__MAP_SPY_CALLS__?.push({ method: 'flyTo', opts });
                      if (Array.isArray(opts?.center)) {
                        this._center = { lng: opts.center[0], lat: opts.center[1] };
                      }
                      if (Number.isFinite(Number(opts?.zoom))) this._zoom = Number(opts.zoom);
                    }
                    jumpTo(opts) {
                      globalThis.__MAP_SPY_CALLS__?.push({ method: 'jumpTo', opts });
                      if (Array.isArray(opts?.center)) {
                        this._center = { lng: opts.center[0], lat: opts.center[1] };
                      }
                      if (Number.isFinite(Number(opts?.zoom))) this._zoom = Number(opts.zoom);
                    }
                    easeTo(opts) {
                      globalThis.__MAP_SPY_CALLS__?.push({ method: 'easeTo', opts });
                    }
                    fitBounds(bounds, opts) {
                      globalThis.__MAP_SPY_CALLS__?.push({ method: 'fitBounds', bounds, opts });
                    }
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
    return mod.default;
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.search-map-preview-test-cache-'));
    origFetch = globalThis.fetch;
    mapSpyCalls = [];
    globalThis.__MAP_SPY_CALLS__ = mapSpyCalls;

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
    delete globalThis.__MAP_SPY_CALLS__;
    dom?.window?.close?.();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('Remote Land search result missing from local parcels hydrates via getLandDetail and NEVER falls back to Location card', async () => {
    const keepitsimpParcel = {
      parcelId: 'GLAND-9Q8YU1K8',
      customName: 'KEEPITSIMP tm',
      displayName: 'KEEPITSIMP tm',
      centerLat: 37.755976,
      centerLng: -122.51318,
      sculptureCount: 23,
      volume: {
        parcelId: 'GLAND-9Q8YU1K8',
        centerLat: 37.755976,
        centerLng: -122.51318,
        widthMeters: 120,
        depthMeters: 34,
        heightMeters: 45,
        rotationDeg: 0
      }
    };
    const keepitsimpSculpture = {
      id: 'sc-hbd-arch',
      parcelId: 'GLAND-9Q8YU1K8',
      title: 'Happy Birthday Arch',
      lat: 37.755976,
      lng: -122.51318,
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
    };

    const fetchedUrls = [];
    globalThis.fetch = async (url) => {
      const s = String(url);
      fetchedUrls.push(s);
      if (s.includes('/api/geocode/search')) {
        return new Response(
          JSON.stringify({
            query: 'KEEPITSIMP tm',
            results: [
              {
                id: 'land-GLAND-9Q8YU1K8',
                label: 'KEEPITSIMP tm',
                subtitle: '@harrison · 23 arts · Has "Happy Birthday Arch"',
                category: 'land',
                isVirtualLand: true,
                lat: 37.755976,
                lng: -122.51318,
                parcelId: 'GLAND-9Q8YU1K8',
                sculptureCount: 23,
                ownerUsername: 'harrison'
              },
              {
                id: 'arc-tm',
                label: 'TM',
                subtitle: 'Turkmenistan',
                category: 'country',
                isRegion: true,
                lat: 39.19,
                lng: 59.17
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (s.includes('/api/lands/GLAND-9Q8YU1K8')) {
        return new Response(
          JSON.stringify({
            ok: true,
            parcel: keepitsimpParcel,
            sculptures: [keepitsimpSculpture]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const MapView3D = await loadMapView3D();
    const navigatedParcels = [];

    // Mount with EMPTY local parcels (stale tab / newly created land!)
    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels: [],
        sculptures: [],
        onNavigateParcel: (parcel, opts) => navigatedParcels.push({ parcel, opts })
      })
    );

    const input = view.container.querySelector('.map3d-search-form input');
    assert.ok(input);
    await RTL.act(async () => {
      RTL.fireEvent.change(input, { target: { value: 'KEEPITSIMP tm' } });
    });
    await RTL.act(async () => {
      RTL.fireEvent.submit(view.container.querySelector('.map3d-search-form'));
    });

    await RTL.waitFor(() => {
      assert.equal(navigatedParcels.length, 1);
    });

    assert.equal(navigatedParcels[0].parcel.parcelId, 'GLAND-9Q8YU1K8');
    assert.equal(navigatedParcels[0].parcel.volume.widthMeters, 120);
    assert.equal(navigatedParcels[0].opts?.hydratedSculptures?.length, 1);
    assert.equal(navigatedParcels[0].opts.hydratedSculptures[0].id, 'sc-hbd-arch');
    assert.ok(
      fetchedUrls.some((u) => u.includes('/api/lands/GLAND-9Q8YU1K8')),
      'Should hydrate missing land via /api/lands/:parcelId'
    );
    assert.equal(
      view.queryByTestId('map3d-active-region-card'),
      null,
      'Must NEVER fall through to generic Location region card for a Land search result'
    );
    cleanup();
  });

  test('focusTarget resets stale padding, clamps zoom to live canvas, and dismisses leftover region card', async () => {
    mapSpyCalls.length = 0;
    const MapView3D = await loadMapView3D();
    const keepitsimpVol = {
      parcelId: 'GLAND-9Q8YU1K8',
      centerLat: 37.755976,
      centerLng: -122.51318,
      widthMeters: 120,
      depthMeters: 34,
      heightMeters: 45,
      rotationDeg: 0
    };
    const parcels = [
      {
        parcelId: 'GLAND-9Q8YU1K8',
        customName: 'KEEPITSIMP tm',
        centerLat: 37.755976,
        centerLng: -122.51318,
        volume: keepitsimpVol
      }
    ];

    globalThis.fetch = async (url) => {
      if (String(url).includes('/api/geocode/search')) {
        return new Response(
          JSON.stringify({
            query: 'San Francisco',
            results: [
              {
                id: 'arc-sf',
                label: 'San Francisco',
                displayTitle: 'San Francisco, CA',
                subtitle: 'California',
                category: 'city',
                isRegion: true,
                lat: 37.7749,
                lng: -122.4194,
                viewport: { swLat: 37.7, swLng: -122.52, neLat: 37.82, neLng: -122.36 }
              }
            ]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const navigatedParcels = [];
    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels,
        sculptures: [],
        onNavigateParcel: (parcel) => navigatedParcels.push(parcel)
      })
    );

    // 1. Search a real geographic city -> region card opens & fitBounds clears left card width
    mapSpyCalls.length = 0;
    const input = view.container.querySelector('.map3d-search-form input');
    await RTL.act(async () => {
      RTL.fireEvent.change(input, { target: { value: 'San Francisco' } });
    });
    await RTL.act(async () => {
      RTL.fireEvent.submit(view.container.querySelector('.map3d-search-form'));
    });

    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('map3d-active-region-card'));
    });
    const fitCall = mapSpyCalls.filter((c) => c.method === 'fitBounds').at(-1);
    assert.ok(fitCall, 'Region framing should call fitBounds');
    assert.ok(
      fitCall.opts?.padding?.left >= 300,
      `Region fitBounds should pad left to clear region card (got ${fitCall.opts?.padding?.left})`
    );

    // 2. Clicking a land chip inside the active region card clears the card so the land is unobstructed
    const landChip = view.getByTestId('map3d-active-region-lands').querySelector('button');
    assert.ok(landChip);
    await RTL.act(async () => {
      RTL.fireEvent.click(landChip);
    });
    assert.equal(view.queryByTestId('map3d-active-region-card'), null);
    assert.equal(navigatedParcels.length, 1);
    assert.equal(navigatedParcels[0].parcelId, 'GLAND-9Q8YU1K8');

    // 3. Focusing the land passes balanced HUD padding and clamps an overly tight zoom to the real canvas
    mapSpyCalls.length = 0;
    view.rerender(
      React.createElement(MapView3D, {
        parcels,
        sculptures: [],
        focusTarget: {
          lat: 37.755976,
          lng: -122.51318,
          zoom: 20.5,
          pitch: 55,
          bearing: -45,
          parcelId: 'GLAND-9Q8YU1K8',
          volume: keepitsimpVol,
          ts: Date.now()
        },
        onNavigateParcel: (parcel) => navigatedParcels.push(parcel)
      })
    );

    await RTL.waitFor(() => {
      const flyCall = mapSpyCalls.find((c) => c.method === 'flyTo');
      assert.ok(flyCall, 'focusTarget should trigger map.flyTo');
      assert.ok(flyCall.opts.padding, 'focusTarget must explicitly set balanced HUD padding');
      assert.ok(flyCall.opts.padding.top >= 60);
      assert.ok(
        flyCall.opts.zoom < 19.0,
        `Overly tight zoom 20.5 for 120m×45m land must clamp to live 844x715 canvas (got ${flyCall.opts.zoom})`
      );
    });
    cleanup();
  });
});
