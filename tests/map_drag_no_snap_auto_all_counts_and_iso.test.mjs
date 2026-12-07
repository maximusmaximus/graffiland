import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { shouldAutoSwitchNearbyToAll } from '../client/src/utils/landMapHelpers.js';

const ROOT = process.cwd();

describe('Map drag no-snap-back, auto-switch Nearest -> All, hidden total counts (expiring kept), and plain non-isometric labels', () => {
  let dom;
  let RTL;
  let jsxTmpDir;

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
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-map-drag-iso-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    delete globalThis.__LAST_MOCK_LEAFLET_MAP__;
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (jsxTmpDir) {
      fs.rmSync(jsxTmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsxModule(relPath, { mockLeaflet = false } = {}) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      jsxTmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    const external = mockLeaflet
      ? ['react', 'react-dom', 'react-dom/client', 'three', 'maplibre-gl']
      : ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'];
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external,
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-assets-and-optional-leaflet',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            if (mockLeaflet) {
              build.onResolve({ filter: /^leaflet$/ }, () => ({
                path: 'leaflet',
                namespace: 'leaflet-mock'
              }));
              build.onLoad({ filter: /.*/, namespace: 'leaflet-mock' }, () => ({
                contents: `
                  function makeLayer() {
                    const obj = {
                      addTo() { return obj; },
                      remove() { return obj; },
                      clearLayers() { return obj; },
                      bindTooltip() { return obj; },
                      on() { return obj; },
                      off() { return obj; },
                      getElement() { return null; },
                      setLatLng() { return obj; }
                    };
                    return obj;
                  }
                  const L = {
                    map(_el, opts = {}) {
                      const handlers = new Map();
                      let center = { lat: opts.center?.[0] ?? 0, lng: opts.center?.[1] ?? 0 };
                      let zoom = opts.zoom ?? 14;
                      const calls = { fitBounds: 0, setView: 0, flyTo: 0 };
                      const emit = (ev, payload = {}) => {
                        for (const fn of handlers.get(ev) || []) fn(payload);
                      };
                      const inst = {
                        calls,
                        on(ev, fn) {
                          if (!handlers.has(ev)) handlers.set(ev, new Set());
                          handlers.get(ev).add(fn);
                          return inst;
                        },
                        off(ev, fn) {
                          handlers.get(ev)?.delete(fn);
                          return inst;
                        },
                        emit,
                        simulateUserDrag(nextLat, nextLng, nextZoom = zoom) {
                          emit('dragstart');
                          center = { lat: nextLat, lng: nextLng };
                          zoom = nextZoom;
                          emit('drag');
                          emit('move');
                          emit('dragend');
                          emit('moveend');
                        },
                        getCenter() { return center; },
                        getZoom() { return zoom; },
                        latLngToContainerPoint() { return { x: 120, y: 120 }; },
                        invalidateSize() { return inst; },
                        stop() { return inst; },
                        removeLayer() { return inst; },
                        fitBounds(bounds) {
                          calls.fitBounds += 1;
                          if (Array.isArray(bounds) && bounds.length > 0) {
                            const first = bounds[0];
                            if (Array.isArray(first)) {
                              center = { lat: Number(first[0]), lng: Number(first[1]) };
                            }
                          }
                          emit('moveend');
                          return inst;
                        },
                        setView(ll, z) {
                          calls.setView += 1;
                          if (Array.isArray(ll)) center = { lat: Number(ll[0]), lng: Number(ll[1]) };
                          if (Number.isFinite(z)) zoom = z;
                          emit('moveend');
                          return inst;
                        },
                        flyTo(ll, z) {
                          calls.flyTo += 1;
                          if (Array.isArray(ll)) center = { lat: Number(ll[0]), lng: Number(ll[1]) };
                          if (Number.isFinite(z)) zoom = z;
                          emit('moveend');
                          return inst;
                        },
                        remove() { handlers.clear(); }
                      };
                      globalThis.__LAST_MOCK_LEAFLET_MAP__ = inst;
                      return inst;
                    },
                    tileLayer() { return makeLayer(); },
                    layerGroup() { return makeLayer(); },
                    circle() { return makeLayer(); },
                    circleMarker() { return makeLayer(); },
                    polygon() { return makeLayer(); },
                    rectangle() { return makeLayer(); },
                    marker() { return makeLayer(); },
                    divIcon(cfg) { return cfg || {}; }
                  };
                  export default L;
                `,
                loader: 'js'
              }));
            }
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

  test('1. shouldAutoSwitchNearbyToAll triggers only on user-initiated moves beyond the Nearest radius', () => {
    const origin = { lat: 39.7285, lng: -121.8375 };

    // Programmatic moves never switch Nearest -> All
    assert.equal(
      shouldAutoSwitchNearbyToAll({
        filterMode: 'nearby',
        viewport: { lat: 39.95, lng: -121.8375, userInitiated: false },
        userLocation: origin,
        radiusMeters: 5000
      }),
      false
    );

    // Small user drag inside 5km radius stays on Nearest
    assert.equal(
      shouldAutoSwitchNearbyToAll({
        filterMode: 'nearby',
        viewport: { lat: 39.732, lng: -121.8375, userInitiated: true },
        userLocation: origin,
        radiusMeters: 5000
      }),
      false
    );

    // User drag outside 5km (~24km north) switches Nearest -> All
    assert.equal(
      shouldAutoSwitchNearbyToAll({
        filterMode: 'nearby',
        viewport: { lat: 39.95, lng: -121.8375, userInitiated: true },
        userLocation: origin,
        radiusMeters: 5000
      }),
      true
    );

    // Already on All or Recent -> false
    assert.equal(
      shouldAutoSwitchNearbyToAll({
        filterMode: 'all',
        viewport: { lat: 39.95, lng: -121.8375, userInitiated: true },
        userLocation: origin,
        radiusMeters: 5000
      }),
      false
    );
    assert.equal(
      shouldAutoSwitchNearbyToAll({
        filterMode: 'recent',
        viewport: { lat: 39.95, lng: -121.8375, userInitiated: true },
        userLocation: origin,
        radiusMeters: 5000
      }),
      false
    );

    // Falls back to anchorLocation when userLocation is unavailable
    assert.equal(
      shouldAutoSwitchNearbyToAll({
        filterMode: 'nearby',
        viewport: { lat: 40.1, lng: -121.8375, userInitiated: true },
        userLocation: null,
        anchorLocation: origin,
        radiusMeters: 5000
      }),
      true
    );
  });

  test('2. Dragging MobileMapSheet 2D map never snaps back on parcel updates and auto-switches Nearest -> All when dragging away', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx',
      { mockLeaflet: true }
    );
    const soonIso = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    const parcels = [
      {
        parcelId: 'GLAND-NEAR-A',
        customName: 'Twin Palms',
        centerLat: 39.7285,
        centerLng: -121.8375,
        bounds: { sw: [39.7284, -121.8376], ne: [39.7286, -121.8374], center: [39.7285, -121.8375] },
        stewardStatus: 'awakened',
        sculptureCount: 2
      },
      {
        parcelId: 'GLAND-NEAR-B',
        customName: 'Park Plaza',
        centerLat: 39.7295,
        centerLng: -121.8365,
        bounds: { sw: [39.7294, -121.8366], ne: [39.7296, -121.8364], center: [39.7295, -121.8365] },
        stewardStatus: 'dormant',
        leaseExpiresAt: soonIso,
        sculptureCount: 1
      },
      {
        parcelId: 'GLAND-FAR-1',
        customName: 'Distant Mesa',
        centerLat: 39.92,
        centerLng: -121.62,
        bounds: { sw: [39.9199, -121.6201], ne: [39.9201, -121.6199], center: [39.92, -121.62] },
        stewardStatus: 'awakened',
        sculptureCount: 1
      }
    ];
    const sculptures = [
      { id: 'sc-1', parcelId: 'GLAND-NEAR-A', title: 'Palm One', lat: 39.7285, lng: -121.8375 },
      { id: 'sc-2', parcelId: 'GLAND-NEAR-A', title: 'Palm Two', lat: 39.7285, lng: -121.8375 },
      { id: 'sc-3', parcelId: 'GLAND-NEAR-B', title: 'Spark', lat: 39.7295, lng: -121.8365 },
      { id: 'sc-4', parcelId: 'GLAND-FAR-1', title: 'Mesa Spire', lat: 39.92, lng: -121.62 }
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375 },
        mapParcels: parcels,
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        areaFilterMode: 'nearby',
        selectedParcelId: 'GLAND-NEAR-A',
        initialDimensionMode: '2d',
        onClose: () => {}
      })
    );

    const mockMap = globalThis.__LAST_MOCK_LEAFLET_MAP__;
    assert.ok(mockMap, 'Expected mock Leaflet instance to mount');
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-filter-mode'), 'nearby');
    assert.equal(view.getAllByTestId('mobile-land-card').length, 2);

    // Drag immediately (even during initial post-fitBounds cooldown!) 400m north — stays on Nearest
    const fitsBeforeLocalDrag = mockMap.calls.fitBounds;
    RTL.act(() => {
      mockMap.simulateUserDrag(39.7321, -121.8375, 15);
    });
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-filter-mode'), 'nearby');
    assert.equal(mockMap.calls.fitBounds, fitsBeforeLocalDrag, 'Local drag must not trigger fitBounds snap-back');

    // Simulate GPS micro-shift reordering nearest parcels — camera must NOT snap back to origin
    view.rerender(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7292, lng: -121.8368 },
        mapParcels: [parcels[1], parcels[0], parcels[2]],
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        areaFilterMode: 'nearby',
        selectedParcelId: 'GLAND-NEAR-A',
        initialDimensionMode: '2d',
        onClose: () => {}
      })
    );
    assert.equal(mockMap.calls.fitBounds, fitsBeforeLocalDrag, 'Parcel reorder after drag must not snap back');
    assert.equal(mockMap.getCenter().lat, 39.7321);

    // Drag ~24km away -> automatically switches Nearest -> All WITHOUT snapping camera back
    RTL.act(() => {
      mockMap.simulateUserDrag(39.92, -121.62, 13);
    });
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-filter-mode'), 'all');
    assert.equal(view.getAllByTestId('mobile-land-card').length, 3, 'Distant land unlocks immediately in All mode');
    assert.equal(
      view.getByTestId('mobile-map-canvas').getAttribute('data-focused-parcel-id'),
      '',
      'Stale nearby selection clears so all lands in dragged region appear'
    );
    assert.equal(mockMap.calls.fitBounds, fitsBeforeLocalDrag, 'Auto-switch to All must NOT snap camera back');
    assert.equal(mockMap.getCenter().lat, 39.92);
    assert.equal(mockMap.getCenter().lng, -121.62);

    // Summary header and tabs hide land/object totals while keeping expiring count
    const summaryHead = view.container.querySelector('.mobile-map-summary-head');
    assert.equal(summaryHead.querySelector('strong')?.textContent?.trim(), 'All Lands');
    assert.doesNotMatch(summaryHead.textContent || '', /\(\d+\)/);
    assert.doesNotMatch(summaryHead.querySelector('.mobile-map-summary-badges')?.textContent || '', /\bart\b/i);
    assert.match(view.getByTestId('mobile-map-expiring-filter-btn').textContent || '', /1 expiring/);
    assert.equal(view.getByTestId('mobile-map-tab-lands').textContent.trim(), 'Lands');
    assert.equal(view.getByTestId('mobile-map-tab-objects').textContent.trim(), 'Objects');

    // Explicitly tapping "Nearest" returns to nearby filter and refits the map
    const fitsBeforeExplicitNearest = mockMap.calls.fitBounds;
    RTL.fireEvent.click(view.getByTestId('mobile-map-filter-nearby-btn'));
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-filter-mode'), 'nearby');
    assert.ok(
      mockMap.calls.fitBounds > fitsBeforeExplicitNearest,
      'Explicitly clicking Nearest should refit back to nearest lands'
    );
  });

  test('3. User-facing labels and loading screens drop "isometric" jargon (except explanations) and hide Desktop/2D total counts', () => {
    const plotSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
    const mobIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const landPrevSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandIsometricPreview.jsx'),
      'utf8'
    );
    const ogCardSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandOgPreviewCard.jsx'),
      'utf8'
    );
    const map2dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView.jsx'), 'utf8');
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const scModalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx'),
      'utf8'
    );
    const desktopSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );

    // Plain loading messages with zero "isometric" technical term
    assert.doesNotMatch(plotSrc, /Loading isometric plot showcase/i);
    assert.match(plotSrc, /Loading land/);
    assert.doesNotMatch(mobIsoSrc, /Loading 3D Isometric/i);
    assert.match(mobIsoSrc, /Loading 3D map…/);
    assert.doesNotMatch(mobIsoSrc, /'3D ISO'/);
    assert.doesNotMatch(mobIsoSrc, /'3D Isometric Land/);
    assert.doesNotMatch(mobIsoSrc, /title=\{`Center .* isometrically`\}/);
    assert.doesNotMatch(plotSrc, /title=\{`Center .* isometrically`\}/);

    assert.doesNotMatch(landPrevSrc, /Loading isometric map/i);
    assert.match(landPrevSrc, /Loading 3D map…/);
    assert.doesNotMatch(landPrevSrc, /🧊 Iso\b/);
    assert.match(landPrevSrc, /🧊 3D/);
    assert.doesNotMatch(landPrevSrc, /aria-label=\{`Isometric map preview/);
    assert.doesNotMatch(landPrevSrc, /Refit isometric land view/);
    assert.doesNotMatch(ogCardSrc, /Live 3D Isometric/);
    assert.doesNotMatch(map2dSrc, /Switch to 3D isometric map/);
    assert.doesNotMatch(map3dSrc, />\s*Isometric\s*</);
    assert.doesNotMatch(scModalSrc, /🧊 Isometric/);

    // 3D mobile & desktop drag guards + userInitiated viewport flag
    assert.match(mobIsoSrc, /map\.on\('dragstart', markUserDragGesture\)/);
    assert.match(mobIsoSrc, /userInitiated: wasUserInitiated/);
    assert.match(mobIsoSrc, /explicitSelectionChanged/);
    assert.match(map3dSrc, /userInitiated: wasUserInitiated/);
    assert.match(desktopSrc, /shouldAutoSwitchNearbyToAll/);

    // Non-compact 2D map & Desktop sidebar hide land/sculpture counts
    assert.doesNotMatch(map2dSrc, /Land Parcels/);
    assert.doesNotMatch(map2dSrc, /closest shown/);
    assert.match(map2dSrc, /Zoom in for more lands/);
    assert.doesNotMatch(desktopSrc, /desktop-nearby-tab-count/);
    assert.doesNotMatch(desktopSrc, /Global \(/);
  });
});
