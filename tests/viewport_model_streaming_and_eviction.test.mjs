import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { JSDOM } from 'jsdom';

import { disposeObject3D } from '../client/src/components/VoxelEngine3D.js';
import {
  clearCustomModelBufferCache,
  evictFarCustomModelBuffers,
  getCustomModelBufferCacheStats,
  hasCachedCustomModelBuffer,
  loadCustomModelObject,
  prefetchCustomModelBuffer
} from '../client/src/utils/customModelLoader.js';
import {
  collectVisibleAndPrefetchParcelIds,
  createSculptureThreeLayer,
  DESKTOP_MAP_IN_VIEW_MIN_ZOOM,
  DESKTOP_MAP_MAX_ACTIVE_LANDS,
  MAP_MIN_CLOSEST_RENDERED_MODELS,
  selectClosestRenderedSculptures,
  selectDesktopActive3DLands
} from '../client/src/utils/map3dSculptureLayer.js';
import { selectPrioritizedThreeLayerSculptures } from '../client/src/utils/mobileMapPerformance.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeParcel(parcelId, lat, lng) {
  return {
    parcelId,
    customName: `Land ${parcelId}`,
    centerLat: lat,
    centerLng: lng,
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

function makeVoxelSculpture(id, parcelId, lat, lng) {
  return {
    id,
    title: `Voxel ${id}`,
    parcelId,
    lat,
    lng,
    modelType: 'voxel',
    voxels: [
      { x: 0, y: 0, z: 0, color: '#00f5d4' },
      { x: 0.25, y: 0.25, z: 0, color: '#ff3e7f' }
    ]
  };
}

function makeObjSculpture(id, parcelId, lat, lng, urlPath) {
  return {
    id,
    title: `Obj ${id}`,
    parcelId,
    lat,
    lng,
    modelType: 'custom-3d',
    customModel: {
      format: 'obj',
      downloadUrl: urlPath
    }
  };
}

const TINY_TRIANGLE_OBJ = new TextEncoder().encode(
  'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
).buffer;

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
  clearCustomModelBufferCache();
});

describe('Viewport-Only 3D Model Streaming, GPU Texture Disposal & Far-Away Eviction', () => {
  test('1. disposeObject3D frees geometries, materials, deduped PBR textures & custom uniform textures without destroying shared envMap', () => {
    const disposedLog = [];
    const makeTex = (label, { shared = false, withBitmap = false } = {}) => {
      const tex = new THREE.Texture();
      tex.userData = shared ? { __sharedTexture: true } : {};
      let closed = false;
      if (withBitmap && typeof globalThis.ImageBitmap === 'function') {
        tex.image = Object.assign(Object.create(globalThis.ImageBitmap.prototype), {
          close: () => {
            closed = true;
            disposedLog.push(`${label}:bitmap-close`);
          }
        });
      }
      const origDispose = tex.dispose.bind(tex);
      tex.dispose = () => {
        disposedLog.push(label);
        origDispose();
      };
      tex.__isBitmapClosed = () => closed;
      return tex;
    };

    const sharedDiffuse = makeTex('diffuse');
    const normalTex = makeTex('normal');
    const emissiveTex = makeTex('emissive');
    const sharedEnv = makeTex('envMap');
    const markedShared = makeTex('markedShared', { shared: true });
    const uniformTex = makeTex('shaderUniform');

    const matA = new THREE.MeshStandardMaterial({
      map: sharedDiffuse,
      normalMap: normalTex,
      emissiveMap: emissiveTex,
      envMap: sharedEnv
    });
    const matB = new THREE.MeshStandardMaterial({
      map: sharedDiffuse, // shared across 2 meshes — must be disposed exactly once
      aoMap: markedShared
    });
    const matShader = new THREE.ShaderMaterial({
      uniforms: { uTex: { value: uniformTex } }
    });

    let geoDisposes = 0;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const origGeoDispose = geo.dispose.bind(geo);
    geo.dispose = () => {
      geoDisposes += 1;
      origGeoDispose();
    };

    const group = new THREE.Group();
    group.add(new THREE.Mesh(geo, matA));
    group.add(new THREE.Mesh(geo, matB));
    group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), matShader));

    disposeObject3D(group);

    assert.equal(geoDisposes, 1, 'Shared geometry must be disposed once');
    assert.equal(
      disposedLog.filter((k) => k === 'diffuse').length,
      1,
      'Shared PBR diffuse texture must be disposed exactly once'
    );
    assert.ok(disposedLog.includes('normal'));
    assert.ok(disposedLog.includes('emissive'));
    assert.ok(disposedLog.includes('shaderUniform'));
    assert.equal(disposedLog.includes('envMap'), false, 'Shared envMap must NEVER be disposed');
    assert.equal(
      disposedLog.includes('markedShared'),
      false,
      'Textures flagged __sharedTexture must NEVER be disposed'
    );
  });

  test('2. collectVisibleAndPrefetchParcelIds uses true screen projection to exclude pitched behind/side off-screen parcels inside getBounds()', () => {
    const parcels = [
      makeParcel('IN-VIEW', 37.78, -122.41),
      makeParcel('EDGE-PREFETCH', 37.781, -122.405),
      makeParcel('OFF-SIDE', 37.782, -122.39),
      makeParcel('BEHIND-CAM', 37.775, -122.41)
    ];

    const screenPoints = {
      '-122.41,37.78': { x: 640, y: 400 }, // squarely on screen
      '-122.405,37.781': { x: 1410, y: 400 }, // 130px past right edge -> prefetch band
      '-122.39,37.782': { x: 2400, y: 400 }, // far off-screen to side despite being in bounds
      '-122.41,37.775': { x: 640, y: 400, z: 1.4 } // behind perspective camera plane
    };

    const res = collectVisibleAndPrefetchParcelIds({
      parcels,
      bounds: { south: 37.77, north: 37.79, west: -122.43, east: -122.38 },
      viewportWidth: 1280,
      viewportHeight: 800,
      projectLngLat: (lng, lat) => screenPoints[`${lng},${lat}`] || { x: -5000, y: -5000 }
    });

    assert.deepEqual(res.visibleParcelIds, ['IN-VIEW']);
    assert.deepEqual(res.prefetchParcelIds, ['EDGE-PREFETCH']);
  });

  test('3. Explicit visibleParcelIds strictly loads ONLY visible lands, unmounts on empty view/far zoom, and keeps edge neighbors warm with hysteresis', () => {
    const baseLat = 37.7749;
    const baseLng = -122.4194;
    const parcels = [
      makeParcel('LAND-A', baseLat, baseLng),
      makeParcel('LAND-B', baseLat + 0.0005, baseLng), // ~55m away
      makeParcel('LAND-C', baseLat + 0.001, baseLng), // ~111m away
      makeParcel('LAND-D', baseLat + 0.0015, baseLng), // ~166m away
      makeParcel('LAND-FAR', baseLat + 0.04, baseLng) // ~4.4km away
    ];
    const sculptures = parcels.map((p, i) =>
      makeVoxelSculpture(`sc-${i + 1}`, p.parcelId, p.centerLat, p.centerLng)
    );

    // Closest-5 helper respects explicit visibleParcelIds and NEVER pulls off-screen lands
    const closestOnlyA = selectClosestRenderedSculptures({
      sculptures,
      parcels,
      viewCenterLat: baseLat,
      viewCenterLng: baseLng,
      visibleParcelIds: ['LAND-A'],
      minModels: MAP_MIN_CLOSEST_RENDERED_MODELS
    });
    assert.deepEqual(closestOnlyA.orderedSculptureIds, ['sc-1']);

    // Empty viewport returns 0 active lands (no invisible off-screen fallback)
    const emptySel = selectDesktopActive3DLands({
      parcels,
      sculptures,
      viewCenterLat: 35.0,
      viewCenterLng: -130.0,
      viewZoom: 16.5,
      visibleParcelIds: []
    });
    assert.deepEqual(emptySel.orderedParcelIds, []);

    // Live Three.js layer with minClosestModels=5 mounts ONLY LAND-A when only LAND-A is visible
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const mockMap = {
      getCanvas: () => dom.window.document.createElement('canvas'),
      getCenter: () => ({ lat: baseLat, lng: baseLng }),
      getZoom: () => 17.0,
      triggerRepaint: () => {}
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
      minClosestModels: MAP_MIN_CLOSEST_RENDERED_MODELS,
      prefetchMaxModels: 0
    });
    layer.onAdd(mockMap, {});
    layer.setViewport({
      lat: baseLat,
      lng: baseLng,
      zoom: 17.0,
      visibleParcelIds: ['LAND-A'],
      prefetchParcelIds: ['LAND-B']
    });
    layer.setData({ sculptures, parcels, selectedSculptureId: '', selectedParcelId: '' });

    assert.equal(layer.getStats().loadedCount, 1, 'Must mount ONLY visible LAND-A');
    assert.ok(layer.getTransform('sc-1'));
    assert.equal(layer.getTransform('sc-2'), null);
    assert.equal(layer.getTransform('sc-5'), null);

    // Slight pan onto LAND-B where already-loaded LAND-A sits inside prefetch hysteresis band
    layer.setViewport({
      lat: parcels[1].centerLat,
      lng: baseLng,
      zoom: 17.0,
      visibleParcelIds: ['LAND-B'],
      prefetchParcelIds: ['LAND-A', 'LAND-C']
    });
    assert.ok(layer.getTransform('sc-2'), 'Newly visible LAND-B must mount');
    assert.ok(layer.getTransform('sc-1'), 'Just-exited edge neighbor LAND-A stays warm via hysteresis');
    assert.equal(layer.getTransform('sc-3'), null, 'Unmounted prefetch LAND-C does not eagerly mount GPU mesh');

    // Pan far away (4.4km) to LAND-FAR -> evicts LAND-A and LAND-B cleanly!
    layer.setViewport({
      lat: parcels[4].centerLat,
      lng: baseLng,
      zoom: 17.0,
      visibleParcelIds: ['LAND-FAR'],
      prefetchParcelIds: []
    });
    assert.equal(layer.getStats().loadedCount, 1);
    assert.ok(layer.getTransform('sc-5'));
    assert.equal(layer.getTransform('sc-1'), null);
    assert.equal(layer.getTransform('sc-2'), null);
    assert.ok(layer.getStats().evictedCount >= 2);

    // Zoom below DESKTOP_MAP_IN_VIEW_MIN_ZOOM -> unmounts everything cleanly
    layer.setViewport({
      lat: parcels[4].centerLat,
      lng: baseLng,
      zoom: DESKTOP_MAP_IN_VIEW_MIN_ZOOM - 1.5,
      visibleParcelIds: ['LAND-FAR'],
      prefetchParcelIds: []
    });
    assert.equal(layer.getStats().loadedCount, 0);

    layer.onRemove();
    dom.window.close();
  });

  test('4. Ref-counted AbortSignal cancels stale GLB downloads on pan & evictFarCustomModelBuffers reclaims distant RAM', async () => {
    const fetchSignals = [];
    let releaseFirst;
    globalThis.fetch = (url, init = {}) => {
      const u = String(url);
      if (u.includes('shared-slow.obj')) {
        fetchSignals.push(init.signal);
        return new Promise((resolve, reject) => {
          const onAbort = () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          };
          init.signal?.addEventListener('abort', onAbort, { once: true });
          releaseFirst = () => {
            init.signal?.removeEventListener('abort', onAbort);
            resolve({
              ok: true,
              status: 200,
              arrayBuffer: async () => TINY_TRIANGLE_OBJ.slice(0)
            });
          };
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: async () => TINY_TRIANGLE_OBJ.slice(0)
      });
    };

    const sharedSc = makeObjSculpture('sc-shared', 'P-NEAR', 37.78, -122.41, 'https://cdn.test/shared-slow.obj');
    const c1 = new AbortController();
    const c2 = new AbortController();

    const p1 = loadCustomModelObject(sharedSc, (u) => u, { signal: c1.signal });
    const p2 = loadCustomModelObject(sharedSc, (u) => u, { signal: c2.signal });

    assert.equal(fetchSignals.length, 1, 'Two concurrent callers must share 1 HTTP fetch');
    // Cancelling 1 of 2 callers must NOT abort the shared fetch
    c1.abort();
    await assert.rejects(p1, { name: 'AbortError' });
    assert.equal(fetchSignals[0].aborted, false, 'Shared fetch stays active while 2nd caller awaits');

    releaseFirst();
    const loaded = await p2;
    assert.ok(loaded?.object3d);
    disposeObject3D(loaded.object3d);

    // Single caller aborting MUST immediately abort the underlying HTTP fetch!
    const lonelySc = makeObjSculpture('sc-lonely', 'P-LONELY', 37.78, -122.41, 'https://cdn.test/shared-slow.obj?v=2');
    const c3 = new AbortController();
    const p3 = loadCustomModelObject(lonelySc, (u) => u, { signal: c3.signal });
    assert.equal(fetchSignals.length, 2);
    c3.abort();
    await assert.rejects(p3, { name: 'AbortError' });
    assert.equal(fetchSignals[1].aborted, true, 'Underlying HTTP fetch must abort when last waiter cancels');

    // Prefetch a far-away land (Los Angeles ~559km from SF) and verify spatial cache eviction
    const laSc = makeObjSculpture('sc-la', 'P-LA', 34.0522, -118.2437, 'https://cdn.test/la.obj');
    const prefetched = await prefetchCustomModelBuffer(laSc, (u) => u);
    assert.equal(prefetched, true);
    assert.equal(hasCachedCustomModelBuffer(laSc, (u) => u), true);
    assert.equal(hasCachedCustomModelBuffer(sharedSc, (u) => u), true);

    const evictRes = evictFarCustomModelBuffers({
      centerLat: 37.78,
      centerLng: -122.41,
      maxDistanceMeters: 2000
    });
    assert.equal(evictRes.evictedCount, 1);
    assert.equal(hasCachedCustomModelBuffer(laSc, (u) => u), false, 'Far LA buffer must be evicted');
    assert.equal(hasCachedCustomModelBuffer(sharedSc, (u) => u), true, 'Nearby SF buffer stays cached for fast return');
    assert.equal(getCustomModelBufferCacheStats().entries, 1);
  });

  test('5. Priority loadQueue fetches selected/closest visible model first & layer aborts in-flight fetch on pan-away', async () => {
    const requestedUrls = [];
    const resolvers = new Map();
    const signals = new Map();

    globalThis.fetch = (url, init = {}) => {
      const u = String(url);
      requestedUrls.push(u);
      signals.set(u, init.signal);
      return new Promise((resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          },
          { once: true }
        );
        resolvers.set(u, () =>
          resolve({
            ok: true,
            status: 200,
            arrayBuffer: async () => TINY_TRIANGLE_OBJ.slice(0)
          })
        );
      });
    };

    const baseLat = 37.7749;
    const baseLng = -122.4194;
    const parcels = [
      makeParcel('P-FAR', baseLat + 0.002, baseLng),
      makeParcel('P-NEAR', baseLat + 0.0001, baseLng),
      makeParcel('P-SEL', baseLat + 0.0018, baseLng)
    ];
    // Pass farthest first in array order to verify priority sorting (NOT FIFO!)
    const sculptures = [
      makeObjSculpture('sc-far', 'P-FAR', parcels[0].centerLat, baseLng, 'https://cdn.test/far.obj'),
      makeObjSculpture('sc-near', 'P-NEAR', parcels[1].centerLat, baseLng, 'https://cdn.test/near.obj'),
      makeObjSculpture('sc-sel', 'P-SEL', parcels[2].centerLat, baseLng, 'https://cdn.test/sel.obj')
    ];

    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const mockMap = {
      getCanvas: () => dom.window.document.createElement('canvas'),
      getCenter: () => ({ lat: baseLat, lng: baseLng }),
      getZoom: () => 17,
      triggerRepaint: () => {}
    };
    const mockMaplibre = {
      MercatorCoordinate: {
        fromLngLat: () => ({ x: 0.5, y: 0.5, z: 0, meterInMercatorCoordinateUnits: () => 1e-7 })
      }
    };

    const layer = createSculptureThreeLayer({
      maplibregl: mockMaplibre,
      proximityGating: true,
      maxConcurrentLoads: 1,
      prefetchMaxModels: 0
    });
    layer.onAdd(mockMap, {});
    layer.setViewport({
      lat: baseLat,
      lng: baseLng,
      zoom: 17,
      visibleParcelIds: ['P-FAR', 'P-NEAR', 'P-SEL']
    });
    layer.setData({ sculptures, parcels, selectedSculptureId: 'sc-sel', selectedParcelId: '' });

    // Slot #1 must go to explicitly selected model first (not FIFO sc-far!)
    assert.deepEqual(requestedUrls, ['https://cdn.test/sel.obj']);

    // Resolve selected model -> Slot #2 must go to closest P-NEAR before P-FAR
    resolvers.get('https://cdn.test/sel.obj')();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(requestedUrls, ['https://cdn.test/sel.obj', 'https://cdn.test/near.obj']);

    // Pan away while near.obj is still downloading -> must abort near.obj and NEVER request far.obj!
    layer.setViewport({
      lat: 34.05,
      lng: -118.24,
      zoom: 17,
      visibleParcelIds: []
    });
    assert.equal(signals.get('https://cdn.test/near.obj')?.aborted, true);
    assert.equal(requestedUrls.includes('https://cdn.test/far.obj'), false);
    assert.ok(layer.getStats().abortedCount >= 1);

    layer.onRemove();
    dom.window.close();
  });

  test('6. selectPrioritizedThreeLayerSculptures drops off-screen models on both mobile and desktop when visibleParcelIds is supplied', () => {
    const items = [
      { id: 'in-1', parcelId: 'LV-1', lat: 36.11, lng: -115.17 },
      { id: 'off-1', parcelId: 'SF-1', lat: 37.78, lng: -122.41 },
      { id: 'off-2', parcelId: 'NYC-1', lat: 40.71, lng: -74.0 }
    ];

    // Mobile: even though 3 <= cap (5), off-screen SF & NYC must NOT load!
    const mobilePicked = selectPrioritizedThreeLayerSculptures(items, {
      isDesktop: false,
      visibleParcelIds: ['LV-1'],
      focusedParcelId: 'SF-1', // far away from current Vegas camera!
      focusCoords: { lat: 36.11, lng: -115.17 }
    });
    assert.deepEqual(
      mobilePicked.map((s) => s.id),
      ['in-1']
    );

    // Desktop modal map: also respects explicit visibleParcelIds instead of mounting the entire world
    const desktopPicked = selectPrioritizedThreeLayerSculptures(items, {
      isDesktop: true,
      visibleParcelIds: ['LV-1'],
      focusCoords: { lat: 36.11, lng: -115.17 }
    });
    assert.deepEqual(
      desktopPicked.map((s) => s.id),
      ['in-1']
    );

    // Showcase mode keeps all passed items
    const showcasePicked = selectPrioritizedThreeLayerSculptures(items, {
      isDesktop: true,
      showcaseMode: true,
      visibleParcelIds: ['LV-1']
    });
    assert.equal(showcasePicked.length, 3);
  });

  test('7. Admin portal CSP permits Google Sign-In stylesheet & Cloudflare beacon cleanly', () => {
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(
      workerSrc,
      /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com https:\/\/accounts\.google\.com/
    );
    assert.match(
      workerSrc,
      /script-src 'self' https:\/\/accounts\.google\.com https:\/\/static\.cloudflareinsights\.com/
    );
  });
});
