import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  computePrismScreenGeometry,
  projectClippedPrismEdges
} from '../client/src/utils/map3dProjection.js';
import { computeOrientedFootprintLngLat } from '../shared/landVolume.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeDraftVolume({
  id = 'draft-1',
  customName = 'CRISSY LONGING',
  lat = 37.8045,
  lng = -122.4645,
  widthMeters = 100,
  depthMeters = 40,
  heightMeters = 18,
  rotationDeg = 10
} = {}) {
  const { corners, ring } = computeOrientedFootprintLngLat({
    lat,
    lng,
    widthMeters,
    depthMeters,
    rotationDeg
  });
  return {
    id,
    parcelId: `GLAND-${id.toUpperCase()}`,
    customName,
    centerLat: lat,
    centerLng: lng,
    widthMeters,
    depthMeters,
    heightMeters,
    zScale: 1,
    rotationDeg,
    corners,
    ring,
    valid: true,
    hasOverlap: false
  };
}

/**
 * Creates a fake MapLibre camera whose `pixelMatrix3D` puts mercator points with `y > splitY`
 * behind the near-plane (`ow <= 0`) while keeping points with `y < splitY` cleanly on screen.
 */
function makePartialClipMap(splitY, { allBehind = false } = {}) {
  const worldSize = 1000;
  // Column-major 4x4 matrix where:
  // ox = (px - 500) * 4 + 400
  // oy = (py - splitY) * 4 - alt * 2 + 300
  // ow = allBehind ? -1 : (splitY - py) * 5
  const m = new Float64Array(16);
  // Column 0 (px)
  m[0] = 4;
  m[1] = 0;
  m[2] = 0;
  m[3] = 0;
  // Column 1 (py)
  m[4] = 0;
  m[5] = 4;
  m[6] = 0;
  m[7] = allBehind ? 0 : -5;
  // Column 2 (alt)
  m[8] = 0;
  m[9] = -2;
  m[10] = 1;
  m[11] = 0;
  // Column 3 (translation)
  m[12] = -1600;
  m[13] = 300 - splitY * 4;
  m[14] = 0;
  m[15] = allBehind ? -1 : splitY * 5;

  const maplibregl = {
    MercatorCoordinate: {
      fromLngLat([lng, lat]) {
        // Simple linear mapping centered around (-122.4645, 37.8045) -> (0.5, 0.5)
        const x = 0.5 + (Number(lng) + 122.4645) * 10;
        const y = 0.5 - (Number(lat) - 37.8045) * 10;
        return { x, y, z: 0 };
      }
    }
  };
  const map = {
    getCanvas: () => ({ clientWidth: 900, clientHeight: 600, width: 900, height: 600 }),
    getTerrain: () => null,
    getPitch: () => 52,
    getZoom: () => 17,
    _camera: {
      projectedCamera: {
        pixelMatrix3D: m,
        worldSize
      }
    }
  };
  return { map, maplibregl };
}

describe('3D Near-Plane Clipped Prism Projection for Unminted Drafts', () => {
  test('projectClippedPrismEdges preserves visible draft wireframe lines when corners clip behind the camera', () => {
    const draft = makeDraftVolume();
    // Place the camera near-plane right across the middle of the draft (py = 500)
    // so 2 bottom + 2 top corners are behind the camera (`ow < 0`) and 2 bottom + 2 top are in front!
    const { map, maplibregl } = makePartialClipMap(500);

    // Classic 8-corner projector returns null when ANY corner is behind camera
    const fullGeom = computePrismScreenGeometry(map, maplibregl, draft);
    assert.equal(fullGeom, null);

    // Near-plane clipped projector MUST keep every visible edge segment + label anchor!
    const clipped = projectClippedPrismEdges(map, maplibregl, draft);
    assert.ok(clipped, 'Expected partially visible draft to return clipped edges');
    assert.ok(clipped.edges.length >= 6, `Expected >= 6 visible clipped edges, got ${clipped.edges.length}`);
    for (const edge of clipped.edges) {
      assert.ok(Number.isFinite(edge.a.x) && Number.isFinite(edge.a.y));
      assert.ok(Number.isFinite(edge.b.x) && Number.isFinite(edge.b.y));
    }
    assert.ok(clipped.labelAnchor && Number.isFinite(clipped.labelAnchor.x) && Number.isFinite(clipped.labelAnchor.y));

    // When ALL 8 corners are behind camera, returns null cleanly
    const { map: behindMap, maplibregl: behindMl } = makePartialClipMap(500, { allBehind: true });
    assert.equal(projectClippedPrismEdges(behindMap, behindMl, draft), null);
  });
});

describe('MapView3D draft outline layers, clipped wireframe persistence & DesktopHub optimistic mint', () => {
  let dom;
  let outTmpDir;
  let origFetch;
  let React;
  let RTL;
  let MapView3D;
  let DesktopHub;
  let addedLayers = [];
  let sourcesData = new Map();
  let strokedColors = [];
  let simulatePartialBehindCamera = false;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-draft-lines-persist-'));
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
    origFetch = globalThis.fetch;

    // Mock 2D canvas context so drawWireframes strokes can be asserted directly
    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
      if (type !== '2d') return null;
      const ctx = {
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
          strokedColors.push(String(this.strokeStyle || ''));
        }
      };
      return ctx;
    };

    const mockMapLibrePlugin = {
      name: 'mock-maplibre-draft-lines',
      setup(build) {
        build.onResolve({ filter: /^maplibre-gl$/ }, () => ({
          path: 'maplibre-gl',
          namespace: 'mock-maplibre'
        }));
        build.onLoad({ filter: /.*/, namespace: 'mock-maplibre' }, () => ({
          contents: `
            const g = globalThis.__TEST_MAPLIBRE_HOOK__;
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
              getWest() { return -122.6; }
              getEast() { return -122.3; }
              getSouth() { return 37.7; }
              getNorth() { return 37.9; }
            }
            export const MercatorCoordinate = {
              fromLngLat([lng, lat]) {
                const x = 0.5 + (Number(lng) + 122.4645) * 10;
                const y = 0.5 - (Number(lat) - 37.8045) * 10;
                return { x, y, z: 0 };
              }
            };
            export class Map {
              constructor(opts) {
                this._container = opts?.container || null;
                this._handlers = new globalThis.Map();
                this._sources = new globalThis.Map();
                this._layers = new Set();
                this._canvas = document.createElement('canvas');
                Object.defineProperty(this._canvas, 'clientWidth', { value: 900, configurable: true });
                Object.defineProperty(this._canvas, 'clientHeight', { value: 600, configurable: true });
                this._canvas.width = 900;
                this._canvas.height = 600;
                this.dragPan = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.dragRotate = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.scrollZoom = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.boxZoom = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.doubleClickZoom = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.touchZoomRotate = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.touchPitch = { enable() {}, disable() {}, isEnabled() { return true; } };
                this.keyboard = { enable() {}, disable() {}, isEnabled() { return true; } };
                this._camera = {
                  get projectedCamera() {
                    return g.getProjectedCamera();
                  }
                };
                setTimeout(() => {
                  this._emit('style.load');
                  this._emit('render');
                }, 0);
              }
              _emit(ev, payload) {
                for (const fn of this._handlers.get(ev) || []) fn(payload);
              }
              on(ev, fn) {
                if (!this._handlers.has(ev)) this._handlers.set(ev, new Set());
                this._handlers.get(ev).add(fn);
              }
              off(ev, fn) {
                this._handlers.get(ev)?.delete(fn);
              }
              once(ev, fn) { this.on(ev, fn); }
              addControl() {}
              getCanvas() { return this._canvas; }
              getCenter() { return { lat: 37.8045, lng: -122.4645 }; }
              getZoom() { return 17; }
              getPitch() { return 52; }
              getBearing() { return 0; }
              getBounds() { return new LngLatBounds(); }
              getTerrain() { return null; }
              setTerrain() {}
              setPaintProperty() {}
              setFeatureState() {}
              setStyle() {}
              isStyleLoaded() { return true; }
              queryRenderedFeatures() { return []; }
              getSource(id) { return this._sources.get(id) || null; }
              addSource(id, def) {
                const src = {
                  id,
                  data: def?.data || null,
                  setData(d) {
                    this.data = d;
                    g.onSetData(id, d);
                  }
                };
                this._sources.set(id, src);
              }
              getLayer(id) { return this._layers.has(id) ? { id } : null; }
              addLayer(layer) {
                this._layers.add(layer.id);
                g.onAddLayer(layer);
              }
              project([lng, lat]) {
                return { x: 450 + (lng + 122.4645) * 4000, y: 300 - (lat - 37.8045) * 4000 };
              }
              unproject([x, y]) {
                return { lng: -122.4645 + (x - 450) / 4000, lat: 37.8045 - (y - 300) / 4000 };
              }
              jumpTo() { this._emit('render'); }
              easeTo() { this._emit('render'); }
              flyTo() { this._emit('render'); }
              fitBounds() { this._emit('render'); }
              resize() {}
              triggerRepaint() { this._emit('render'); }
              remove() {}
            }
            export default { Map, Marker, NavigationControl, LngLatBounds, MercatorCoordinate, setWorkerUrl };
          `,
          loader: 'js'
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
      }
    };

    globalThis.__TEST_MAPLIBRE_HOOK__ = {
      onAddLayer: (layer) => addedLayers.push(layer),
      onSetData: (id, data) => sourcesData.set(id, data),
      getProjectedCamera: () => {
        if (!simulatePartialBehindCamera) return null;
        return makePartialClipMap(500).map._camera.projectedCamera;
      }
    };

    const mapOut = path.join(outTmpDir, 'MapView3D.mjs');
    const hubOut = path.join(outTmpDir, 'DesktopHub.mjs');
    await Promise.all([
      esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/MapView3D.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        plugins: [mockMapLibrePlugin],
        loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: mapOut
      }),
      esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/DesktopHub.jsx')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        plugins: [mockMapLibrePlugin],
        loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: hubOut
      })
    ]);

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    MapView3D = (await import(pathToFileURL(mapOut).href)).default;
    DesktopHub = (await import(pathToFileURL(hubOut).href)).default;
  });

  after(() => {
    RTL?.cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    delete globalThis.__TEST_MAPLIBRE_HOOK__;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('MapView3D registers WebGL draft outline layers and keeps draft lines drawn when adjacent land is minted/selected and corners clip behind camera', async () => {
    RTL.cleanup();
    addedLayers = [];
    sourcesData = new Map();
    strokedColors = [];
    simulatePartialBehindCamera = true;

    const mintedNeighbor = {
      parcelId: 'GLAND-CRISSY1',
      customName: 'CRISSY TIME',
      centerLat: 37.8042,
      centerLng: -122.4648,
      stewardStatus: 'dormant',
      volume: makeDraftVolume({
        id: 'minted-1',
        customName: 'CRISSY TIME',
        lat: 37.8042,
        lng: -122.4648,
        widthMeters: 28,
        depthMeters: 26,
        heightMeters: 18
      })
    };
    const adjacentDraft = makeDraftVolume({
      id: 'draft-crissy-longing',
      customName: 'CRISSY LONGING',
      lat: 37.8045,
      lng: -122.4645,
      widthMeters: 100,
      depthMeters: 40,
      heightMeters: 18
    });

    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels: [mintedNeighbor],
        draftParcels: [adjacentDraft],
        selectedDraftId: 'owned:GLAND-CRISSY1',
        selectedParcelId: 'GLAND-CRISSY1',
        mintLandMode: true,
        drawMode: false,
        viewMode: 'isometric'
      })
    );

    try {
      await RTL.waitFor(() => {
        const layerIds = new Set(addedLayers.map((l) => l.id));
        assert.ok(layerIds.has('draft-lands-floor-glow'), 'Expected draft-lands-floor-glow WebGL layer');
        assert.ok(layerIds.has('draft-lands-floor-outline'), 'Expected draft-lands-floor-outline WebGL layer');
        assert.ok(layerIds.has('draft-lands-floor-core'), 'Expected draft-lands-floor-core WebGL layer');
      });

      await RTL.waitFor(() => {
        const draftFc = sourcesData.get('draft-lands');
        assert.equal(draftFc?.features?.length, 1);
        assert.equal(draftFc.features[0].properties.id, 'draft-crissy-longing');
        // Clipped wireframe fallback stroked the unselected draft's neon cyan outline even with corners behind camera!
        assert.ok(
          strokedColors.some((c) => c.toLowerCase() === '#00bbf9' || c.toLowerCase() === '#cbeeff'),
          `Expected draft cyan outline to be stroked, saw: ${strokedColors.slice(0, 12).join(', ')}`
        );
      });

      // Now mint that draft (remove from draftParcels, add to parcels) -> draft source clears cleanly
      strokedColors = [];
      const mintedSecond = {
        parcelId: 'GLAND-CRISSY2',
        customName: 'CRISSY LONGING',
        centerLat: adjacentDraft.centerLat,
        centerLng: adjacentDraft.centerLng,
        stewardStatus: 'dormant',
        volume: adjacentDraft
      };
      view.rerender(
        React.createElement(MapView3D, {
          parcels: [mintedNeighbor, mintedSecond],
          draftParcels: [],
          selectedDraftId: 'owned:GLAND-CRISSY2',
          selectedParcelId: 'GLAND-CRISSY2',
          mintLandMode: true,
          drawMode: false,
          viewMode: 'isometric'
        })
      );

      await RTL.waitFor(() => {
        const draftFc = sourcesData.get('draft-lands');
        assert.equal(draftFc?.features?.length, 0);
        const ownedFc = sourcesData.get('owned-lands');
        assert.equal(ownedFc?.features?.length, 2);
      });
    } finally {
      simulatePartialBehindCamera = false;
      view.unmount();
      RTL.cleanup();
    }
  });

  test('DesktopHub atomically upserts newly minted land into owned-lands while keeping remaining draft lines visible before refresh completes', async () => {
    RTL.cleanup();
    sourcesData = new Map();
    simulatePartialBehindCamera = false;
    localStorage.removeItem('graffiland_desktop_session_v1');

    const ownerUser = {
      id: 'google:draft-lines-mint-user',
      name: 'Crissy Creator',
      username: 'crissycreator',
      walletAddress: '0x7777777777777777777777777777777777777777'
    };

    let releasePostMintParcelsFetch = null;
    let parcelsCallCount = 0;

    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.includes('/api/lands/claim')) {
        const body = JSON.parse(String(init?.body || '{}'));
        const payload = {
          parcelId: 'GLAND-NEWMINT1',
          customName: body.customName,
          volume: body.volume,
          gasPaidBy: 'platform-relayer'
        };
        return {
          ok: true,
          status: 201,
          headers: { get: () => null },
          text: async () => JSON.stringify(payload),
          json: async () => payload
        };
      }
      if (u.includes('/api/parcels')) {
        parcelsCallCount += 1;
        if (parcelsCallCount >= 2) {
          // Hold post-mint refresh open to prove there is ZERO vanish gap before refreshData resolves!
          await new Promise((resolve) => {
            releasePostMintParcelsFetch = resolve;
          });
          return { ok: true, json: async () => ({ parcels: [] }) };
        }
        return { ok: true, json: async () => ({ parcels: [] }) };
      }
      if (u.includes('/api/lands/mine')) return { ok: true, json: async () => ({ parcelCount: 0, parcels: [] }) };
      if (u.includes('/api/lands/check-name')) return { ok: true, json: async () => ({ available: true }) };
      if (u.includes('/api/mcp/pairings')) return { ok: true, json: async () => ({ mcpActive: false, pairings: [] }) };
      if (u.includes('/api/signatures/pending')) return { ok: true, json: async () => ({ requests: [] }) };
      if (u.includes('/api/notifications')) return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      if (u.includes('/api/sculptures')) return { ok: true, json: async () => ({ sculptures: [] }) };
      if (u.includes('/api/quests/nearby')) return { ok: true, json: async () => ({ quests: [] }) };
      if (u.includes('/api/marketplace/listings')) return { ok: true, json: async () => ({ listings: [] }) };
      if (u.includes('/api/agents/leaderboard')) return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      return { ok: true, json: async () => ({ ok: true }) };
    };

    const view = RTL.render(
      React.createElement(DesktopHub, {
        config: {},
        user: ownerUser,
        onUserUpdate: () => {},
        onLogout: () => {}
      })
    );

    try {
      await RTL.waitFor(() => {
        assert.ok(view.getAllByRole('button', { name: /Mint Land/i }).length > 0);
      });
      RTL.fireEvent.click(view.getAllByRole('button', { name: /Mint Land/i })[0]);

      // Add & name 2 drafts
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(1\//)));
      RTL.fireEvent.change(view.getAllByPlaceholderText(/Name this land/i)[0], {
        target: { value: 'CRISSY ONE' }
      });

      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(2\//)));
      RTL.fireEvent.change(view.getAllByPlaceholderText(/Name this land/i)[1], {
        target: { value: 'CRISSY TWO' }
      });

      // Mint ONLY the active 2nd draft ("Mint This Land") while /api/parcels refresh stays pending
      const mintOneBtn = await RTL.waitFor(() => {
        const b = view.getByRole('button', { name: /Mint This Land/i });
        assert.equal(b.disabled, false);
        return b;
      });
      RTL.fireEvent.click(mintOneBtn);

      // Immediately after claimLand resolves (BEFORE /api/parcels refresh resolves!):
      // 1) Minted land GLAND-NEWMINT1 is ALREADY in owned-lands with its ring/lines (zero vanish gap!)
      // 2) Remaining unminted draft CRISSY ONE is STILL in draft-lands with its lines intact!
      await RTL.waitFor(() => {
        const ownedFc = sourcesData.get('owned-lands');
        const draftFc = sourcesData.get('draft-lands');
        assert.equal(ownedFc?.features?.length, 1);
        assert.equal(ownedFc.features[0].properties.parcelId, 'GLAND-NEWMINT1');
        assert.equal(draftFc?.features?.length, 1);
      });

      // Even if /api/parcels returns an eventually-consistent stale empty list right after mint,
      // the optimistic minted parcel stays visible instead of vanishing!
      releasePostMintParcelsFetch?.();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(sourcesData.get('owned-lands')?.features?.length, 1);
      assert.equal(sourcesData.get('draft-lands')?.features?.length, 1);
    } finally {
      releasePostMintParcelsFetch?.();
      view.unmount();
      RTL.cleanup();
    }
  });
});
