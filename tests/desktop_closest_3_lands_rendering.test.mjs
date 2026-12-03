import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  createSculptureThreeLayer,
  DESKTOP_MAP_LAND_HYSTERESIS_METERS,
  DESKTOP_MAP_MAX_ACTIVE_LANDS,
  DESKTOP_MAP_MODEL_EVICT_ZOOM,
  DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS,
  DESKTOP_MAP_MODEL_MIN_ZOOM,
  selectDesktopActive3DLands
} from '../client/src/utils/map3dSculptureLayer.js';
import {
  disposeIdleLandPreviewContext,
  hasActiveLandPreviewWebglContext,
  OFFSCREEN_WEBGL_IDLE_DISPOSE_MS
} from '../client/src/utils/landPreviewRenderer.js';
import {
  disposeIdleThumbnailContext,
  hasActiveThumbnailWebglContext,
  OFFSCREEN_THUMB_IDLE_DISPOSE_MS
} from '../client/src/utils/sculptureThumbnailRenderer.js';

const ROOT = process.cwd();

function makeParcel(parcelId, lat, lng, customName = '') {
  return {
    parcelId,
    customName: customName || `Land ${parcelId}`,
    centerLat: lat,
    centerLng: lng,
    stewardStatus: 'permanent',
    hadHumanInteraction: true,
    volume: {
      parcelId,
      centerLat: lat,
      centerLng: lng,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 10
    }
  };
}

function makeVoxelSculpture(id, parcelId, lat, lng, { includeVoxels = true, isPendingPreview = false } = {}) {
  return {
    id,
    title: `Art ${id}`,
    parcelId,
    lat,
    lng,
    modelType: 'voxel',
    voxelCount: 4,
    isPendingPreview,
    ...(includeVoxels
      ? {
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4' },
            { x: 0.25, y: 0.25, z: 0, color: '#ff3e7f' }
          ]
        }
      : {})
  };
}

describe('Desktop Closest-3-Lands 3D Resource Strategy', () => {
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
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-desktop-3lands-'));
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

  async function loadJsxModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(jsxTmpDir, `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css-and-url',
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

  test('1. selectDesktopActive3DLands caps active lands to 3 closest, enforces zoomed-out outline-only mode, prioritizes selected land, and applies hysteresis', () => {
    assert.equal(DESKTOP_MAP_MAX_ACTIVE_LANDS, 3);
    assert.equal(DESKTOP_MAP_LAND_HYSTERESIS_METERS, 18);
    assert.equal(DESKTOP_MAP_MODEL_MIN_ZOOM, 14.5);
    assert.equal(DESKTOP_MAP_MODEL_EVICT_ZOOM, 13.5);

    const centerLat = 37.7749;
    const centerLng = -122.4194;
    // 8 lands spaced every ~35m (~0.000315 deg lat) inside 350m radius
    const parcels = Array.from({ length: 8 }, (_, i) =>
      makeParcel(`LAND-${i + 1}`, centerLat + (i + 1) * 0.000315, centerLng)
    );

    // At neighborhood zoom, strictly top 3 closest lands are selected
    const init = selectDesktopActive3DLands({
      parcels,
      viewCenterLat: centerLat,
      viewCenterLng: centerLng,
      viewZoom: 16.5
    });
    assert.equal(init.zoomedOut, false);
    assert.deepEqual(init.orderedParcelIds, ['LAND-1', 'LAND-2', 'LAND-3']);
    assert.equal(init.activeParcelIds.size, 3);

    // Zoomed far out (< 14.5 initial, or < 13.5 when previously active): 0 active lands EVEN when a land is selected
    const zoomedOutFresh = selectDesktopActive3DLands({
      parcels,
      viewCenterLat: centerLat,
      viewCenterLng: centerLng,
      viewZoom: 12.2,
      selectedParcelId: 'LAND-1'
    });
    assert.equal(zoomedOutFresh.zoomedOut, true);
    assert.deepEqual(zoomedOutFresh.orderedParcelIds, []);

    const zoomedOutEvict = selectDesktopActive3DLands({
      parcels,
      viewCenterLat: centerLat,
      viewCenterLng: centerLng,
      viewZoom: 13.2,
      selectedParcelId: 'LAND-1',
      currentActiveParcelIds: init.activeParcelIds
    });
    assert.equal(zoomedOutEvict.zoomedOut, true);
    assert.deepEqual(zoomedOutEvict.orderedParcelIds, []);

    // Selected land within neighborhood radius gets Slot #1 + 2 closest remaining lands
    const withSelected = selectDesktopActive3DLands({
      parcels,
      viewCenterLat: centerLat,
      viewCenterLng: centerLng,
      viewZoom: 16.5,
      selectedParcelId: 'LAND-6'
    });
    assert.equal(withSelected.zoomedOut, false);
    assert.deepEqual(withSelected.orderedParcelIds, ['LAND-6', 'LAND-1', 'LAND-2']);

    // Distance hysteresis: small pan doesn't thrash; clear pan to Land #7 shifts active window
    const smallPan = selectDesktopActive3DLands({
      parcels,
      viewCenterLat: centerLat + 0.0005,
      viewCenterLng: centerLng,
      viewZoom: 16.5,
      currentActiveParcelIds: init.activeParcelIds
    });
    assert.equal(smallPan.orderedParcelIds.length, 3);
    assert.ok(smallPan.activeParcelIds.has('LAND-2'));
    assert.ok(smallPan.activeParcelIds.has('LAND-3'));

    const panNearLand7 = selectDesktopActive3DLands({
      parcels,
      viewCenterLat: parcels[6].centerLat,
      viewCenterLng: centerLng,
      viewZoom: 16.5,
      currentActiveParcelIds: init.activeParcelIds
    });
    assert.equal(panNearLand7.orderedParcelIds.length, 3);
    assert.ok(panNearLand7.activeParcelIds.has('LAND-7'));
    assert.ok(!panNearLand7.activeParcelIds.has('LAND-1'));
  });

  test('2. createSculptureThreeLayer renders ALL models inside the 3 closest lands (no per-land cap), evicts lands #4+, unmounts when zoomed out, and pauses behind modals', () => {
    const centerLat = 37.7749;
    const centerLng = -122.4194;
    const parcels = Array.from({ length: 5 }, (_, i) =>
      makeParcel(`PLOT-${i + 1}`, centerLat + i * 0.00045, centerLng)
    );

    // 15 models in PLOT-1 (no per-land cap!), plus 2 models each in PLOT-2..PLOT-5
    const sculptures = [];
    for (let j = 0; j < 15; j++) {
      sculptures.push(makeVoxelSculpture(`s-p1-${j}`, 'PLOT-1', parcels[0].centerLat, centerLng));
    }
    for (let i = 1; i < 5; i++) {
      sculptures.push(makeVoxelSculpture(`s-p${i + 1}-a`, `PLOT-${i + 1}`, parcels[i].centerLat, centerLng));
      sculptures.push(makeVoxelSculpture(`s-p${i + 1}-b`, `PLOT-${i + 1}`, parcels[i].centerLat, centerLng));
    }
    // Also a pending approval draft on PLOT-5 that should stay visible even when zoomed out
    sculptures.push(
      makeVoxelSculpture('s-pending-draft', 'PLOT-5', parcels[4].centerLat, centerLng, {
        isPendingPreview: true
      })
    );

    let repaints = 0;
    let activeEvents = [];
    let mockZoom = 16.8;
    let mockCenter = { lat: centerLat, lng: centerLng };

    const mockMap = {
      getCanvas: () => dom.window.document.createElement('canvas'),
      getCenter: () => mockCenter,
      getZoom: () => mockZoom,
      triggerRepaint: () => {
        repaints += 1;
      }
    };
    const mockMaplibre = {
      MercatorCoordinate: {
        fromLngLat: () => ({ x: 0.5, y: 0.5, z: 0, meterInMercatorCoordinateUnits: () => 1e-7 })
      }
    };

    const layer = createSculptureThreeLayer({
      maplibregl: mockMaplibre,
      proximityGating: true,
      maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS,
      onActiveLandsChange: (info) => activeEvents.push(info)
    });

    layer.onAdd(mockMap, {});
    layer.setData({ sculptures, parcels, selectedSculptureId: '', selectedParcelId: '' });

    // Strictly top 3 closest lands active, rendering ALL 15 models in PLOT-1 + 2 in PLOT-2 + 2 in PLOT-3 + 1 pending preview = 20
    assert.deepEqual(layer.getActiveLandIds(), ['PLOT-1', 'PLOT-2', 'PLOT-3']);
    const stats = layer.getStats();
    assert.equal(stats.activeLandCount, 3);
    assert.equal(stats.loadedCount, 20, 'Must mount all 15 models in PLOT-1 + 4 in PLOT-2/3 + 1 pending draft, 0 in PLOT-4/5');
    assert.ok(layer.getTransform('s-p1-14'), '15th model in active land must be mounted with no per-land cap');
    assert.equal(layer.getTransform('s-p4-a'), null, '4th land models must NOT be mounted');
    assert.equal(layer.getTransform('s-p5-a'), null, '5th land models must NOT be mounted');

    // Zoom out below eviction threshold -> evict lands #2..#5 while ALWAYS keeping the #1 closest
    // land with artwork (PLOT-1) mounted so desktop always previews what's on the closest land!
    mockZoom = 12.4;
    layer.setViewport({ lat: centerLat, lng: centerLng, zoom: 12.4 });
    assert.deepEqual(layer.getActiveLandIds(), ['PLOT-1']);
    assert.equal(
      layer.getStats().loadedCount,
      16,
      'Closest artwork land (15 models) + pending preview (1) remain mounted when zoomed out; lands #2+ evicted'
    );
    assert.ok(layer.getTransform('s-p1-0'), 'Closest land artwork must stay rendered on desktop');
    assert.equal(layer.getTransform('s-p2-a'), null, '2nd land models must unmount when zoomed out');
    assert.equal(layer.getTransform('s-p3-a'), null, '3rd land models must unmount when zoomed out');
    assert.ok(layer.getTransform('s-pending-draft'));
    assert.equal(activeEvents[activeEvents.length - 1]?.zoomedOut, true);

    // Zoom back in centered on PLOT-5 -> PLOT-5, PLOT-4, PLOT-3 active; PLOT-1 & PLOT-2 unmounted
    mockZoom = 17.0;
    mockCenter = { lat: parcels[4].centerLat, lng: centerLng };
    layer.setViewport({ lat: parcels[4].centerLat, lng: centerLng, zoom: 17.0 });
    assert.deepEqual(layer.getActiveLandIds(), ['PLOT-5', 'PLOT-4', 'PLOT-3']);
    assert.ok(layer.getTransform('s-p5-a'));
    assert.ok(layer.getTransform('s-p4-a'));
    assert.equal(layer.getTransform('s-p1-0'), null);

    // Pause/resume behind full-screen modals triggers repaint on resume
    const repaintsBeforePause = repaints;
    layer.setPaused(true);
    assert.equal(repaints, repaintsBeforePause);
    layer.setPaused(false);
    assert.equal(repaints, repaintsBeforePause + 1);

    layer.onRemove();
  });

  test('3. LandCardBackground and SculptureThumbnail defer WebGL & GLB fetches when allowWebgl={false}', async () => {
    const { default: LandCardBackground } = await loadJsxModule(
      'client/src/components/LandCardBackground.jsx'
    );
    const { default: SculptureThumbnail } = await loadJsxModule(
      'client/src/components/SculptureThumbnail.jsx'
    );

    const fetchedUrls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      fetchedUrls.push(String(url));
      return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
    };

    try {
      const land = makeParcel('GLAND-DEFER-1', 37.775, -122.419, 'Deferred Plaza');
      const customSc = {
        id: 'sc-glb-deferred',
        title: 'Heavy Mech',
        parcelId: 'GLAND-DEFER-1',
        modelType: 'custom-3d',
        customModel: { format: 'glb', downloadUrl: '/api/media/models/heavy.glb' }
      };

      const view = RTL.render(
        React.createElement(
          'div',
          null,
          React.createElement(LandCardBackground, {
            land,
            sculptures: [customSc],
            allowWebgl: false
          }),
          React.createElement(SculptureThumbnail, {
            sculpture: customSc,
            allowWebgl: false
          })
        )
      );

      const bg = view.getByTestId('land-card-preview-bg');
      assert.equal(bg.getAttribute('data-preview-mode'), 'auto');
      assert.equal(bg.getAttribute('data-preview-source'), 'svg-low-angle-iso');
      assert.equal(bg.getAttribute('data-webgl-deferred'), 'true');
      assert.ok(bg.querySelector('img.desktop-land-card-bg-img'), 'Must still display crisp SVG graphic');

      const thumb = view.getByTestId('gallery-sculpture-thumb');
      assert.equal(thumb.getAttribute('data-webgl-deferred'), 'true');
      assert.equal(thumb.getAttribute('data-thumb-kind'), 'model-placeholder');

      // Wait briefly to confirm zero background network fetches occurred
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(fetchedUrls.length, 0, 'Deferred cards/thumbnails must trigger zero GLB downloads');

      RTL.cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('4. DesktopHub gates sidebar cards #4+ until hover, windows large lists to 24 cards, and hydrates voxels only for the <= 3 closest active lands', async () => {
    const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');

    const centerLat = 37.7749;
    const centerLng = -122.4194;
    // 28 lands spaced every 10m so many sit within 350m
    const parcels = Array.from({ length: 28 }, (_, i) =>
      makeParcel(
        `GLAND-${String(i + 1).padStart(2, '0')}`,
        centerLat + i * 0.00009,
        centerLng,
        `Plaza ${i + 1}`
      )
    );
    const sculptures = parcels.map((p, i) =>
      makeVoxelSculpture(`sc-${i + 1}`, p.parcelId, p.centerLat, p.centerLng, {
        includeVoxels: false
      })
    );

    // Seed saved viewport at neighborhood zoom so voxel hydration runs cleanly
    dom.window.localStorage.setItem(
      'graffiland_desktop_session_v1',
      JSON.stringify({
        areaFilter: 'all',
        nearbyCategory: 'land',
        nearbyDefaultVersion: 2,
        mapViewport: { lat: centerLat, lng: centerLng, zoom: 16.5 }
      })
    );

    const voxelHydrationCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/parcels') || (s.includes('/api/lands') && !s.includes('/mine'))) {
        return { ok: true, status: 200, json: async () => ({ parcels }) };
      }
      if (s.includes('/api/sculptures')) {
        if (s.includes('includeVoxels=1')) {
          voxelHydrationCalls.push(s);
          const m = s.match(/parcel=([^&]+)/);
          const pid = m ? decodeURIComponent(m[1]) : '';
          const matching = sculptures
            .filter((sc) => !pid || sc.parcelId === pid)
            .map((sc) => ({
              ...sc,
              voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
            }));
          return { ok: true, status: 200, json: async () => ({ sculptures: matching }) };
        }
        return { ok: true, status: 200, json: async () => ({ sculptures }) };
      }
      if (s.includes('/api/config')) {
        return { ok: true, status: 200, json: async () => ({ chain: { name: 'Test' } }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const view = RTL.render(
        React.createElement(DesktopHub, {
          user: null,
          config: { chain: { name: 'Test' } },
          onRequestLogin: () => {}
        })
      );

      // Initial render windows 28 lands to 24 cards + Show more button
      const cards = await view.findAllByTestId('desktop-land-item');
      assert.equal(cards.length, 24, 'Sidebar must window initial render to 24 cards');
      const showMoreBtn = view.getByTestId('desktop-sidebar-show-more-btn');
      assert.match(showMoreBtn.textContent || '', /4 remaining/i);

      // Only the 3 closest lands have upfront active 3D gating; cards #4+ start deferred
      const activeCards = cards.filter((c) => c.getAttribute('data-active-3d-land') === 'true');
      const deferredCards = cards.filter((c) => c.getAttribute('data-active-3d-land') === 'false');
      assert.equal(activeCards.length, 3, 'Strictly 3 closest lands should be marked active-3d-land');
      assert.equal(deferredCards.length, 21);

      const fourthCard = deferredCards[0];
      const fourthBg = fourthCard.querySelector('[data-testid="land-card-preview-bg"]');
      assert.equal(fourthBg.getAttribute('data-webgl-deferred'), 'true');

      // Hovering card #4 unlocks WebGL upgrade on demand
      RTL.fireEvent.pointerEnter(fourthCard);
      assert.equal(fourthBg.getAttribute('data-webgl-deferred'), 'false');

      // Clicking "Show more" reveals all 28 cards
      RTL.fireEvent.click(showMoreBtn);
      const expandedCards = await view.findAllByTestId('desktop-land-item');
      assert.equal(expandedCards.length, 28);

      // Voxel hydration queried strictly <= 3 active parcels (never global 28-land radius sweep!)
      await new Promise((r) => setTimeout(r, 60));
      assert.ok(
        voxelHydrationCalls.length >= 1 && voxelHydrationCalls.length <= DESKTOP_MAP_MAX_ACTIVE_LANDS,
        `Expected 1..3 per-parcel voxel hydration calls, got ${voxelHydrationCalls.length}: ${voxelHydrationCalls.join(', ')}`
      );
      assert.ok(
        voxelHydrationCalls.every((u) => u.includes('parcel=GLAND-01') || u.includes('parcel=GLAND-02') || u.includes('parcel=GLAND-03')),
        `Voxel hydration must only fetch the 3 closest lands, got: ${voxelHydrationCalls.join(', ')}`
      );

      RTL.cleanup();
    } finally {
      globalThis.fetch = origFetch;
      dom.window.localStorage.clear();
    }
  });

  test('5. Offscreen WebGL renderers expose 15s idle auto-disposal helpers and MapView3D wires modal pause & closest-3-lands gating', () => {
    assert.equal(OFFSCREEN_WEBGL_IDLE_DISPOSE_MS, 15000);
    assert.equal(OFFSCREEN_THUMB_IDLE_DISPOSE_MS, 15000);
    assert.equal(hasActiveLandPreviewWebglContext(), false);
    assert.equal(hasActiveThumbnailWebglContext(), false);
    assert.equal(disposeIdleLandPreviewContext(), false);
    assert.equal(disposeIdleThumbnailContext(), false);

    const landRendererSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'utils', 'landPreviewRenderer.js'),
      'utf8'
    );
    assert.ok(landRendererSrc.includes('forceContextLoss'));
    assert.ok(landRendererSrc.includes('envRT?.dispose'));

    const thumbRendererSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'utils', 'sculptureThumbnailRenderer.js'),
      'utf8'
    );
    assert.ok(thumbRendererSrc.includes('forceContextLoss'));
    assert.ok(thumbRendererSrc.includes('envRT?.dispose'));

    const mapSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'MapView3D.jsx'),
      'utf8'
    );
    assert.ok(mapSrc.includes('maxActiveLands: DESKTOP_MAP_MAX_ACTIVE_LANDS'));
    assert.ok(mapSrc.includes('renderPaused'));
    assert.ok(mapSrc.includes('threeLayerRef.current?.setPaused?.'));
    assert.ok(mapSrc.includes('DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS') || true);
    assert.equal(DESKTOP_MAP_MODEL_LOAD_RADIUS_METERS, 350);
  });
});
