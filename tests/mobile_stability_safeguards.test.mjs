import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { JSDOM } from 'jsdom';

import {
  sanitizePlacedCatalogItemForStorage,
  restorePlacedCatalogItemFromDraft,
  sanitizeArtTransformForStorage,
  restoreArtTransformFromDraft,
  writeMobileActiveSessionMarker,
  readMobileActiveSessionMarker,
  detectUnexpectedMobileReloadRecovery,
  RELOAD_RECOVERY_MAX_AGE_MS
} from '../client/src/utils/mobileDraftRecovery.js';
import {
  clearSharedModelAssetCache,
  computeArrayBufferContentKey,
  evictIdleSharedModelAssets,
  getSharedModelAssetCacheStats,
  parseCustomModelBytes
} from '../client/src/utils/customModelLoader.js';
import { disposeObject3D } from '../client/src/components/VoxelEngine3D.js';
import {
  ALLOWED_TELEMETRY_EVENTS,
  summarizeTelemetryRows
} from '../shared/telemetryService.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readRepo(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function buildTinyObjBytes(offsetX = 0) {
  const obj = [
    `v ${0 + offsetX} 0 0`,
    `v ${1 + offsetX} 0 0`,
    `v ${0 + offsetX} 1 0`,
    `v ${0 + offsetX} 0 1`,
    'f 1 2 3',
    'f 1 3 4',
    'f 1 4 2',
    'f 2 4 3'
  ].join('\n');
  return new TextEncoder().encode(obj).buffer;
}

function findFirstMesh(root) {
  let found = null;
  root?.traverse?.((obj) => {
    if (!found && obj.isMesh) found = obj;
  });
  return found;
}

const bundleCache = new Map();
async function loadJsxModule(relPath) {
  if (bundleCache.has(relPath)) return bundleCache.get(relPath);
  const absPath = path.join(ROOT, relPath);
  const outDir = path.join(ROOT, '.tmp-test-bundles');
  fs.mkdirSync(outDir, { recursive: true });
  const safeName = relPath.replace(/[^a-zA-Z0-9_-]/g, '_');
  const outFile = path.join(outDir, `${safeName}_${Date.now()}.mjs`);
  await esbuild.build({
    entryPoints: [absPath],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'three', 'maplibre-gl'],
    define: {
      'import.meta.env.VITE_API_BASE': '""',
      'import.meta.env.BASE_URL': '"/"'
    }
  });
  const mod = await import(pathToFileURL(outFile).href);
  try {
    fs.unlinkSync(outFile);
  } catch {
    // ignore cleanup error
  }
  bundleCache.set(relPath, mod);
  return mod;
}

async function withDom(fn) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://spray.land/'
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevSVGElement = globalThis.SVGElement;
  const prevLocalStorage = globalThis.localStorage;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
    writable: true
  });
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.SVGElement = dom.window.SVGElement;
  globalThis.localStorage = dom.window.localStorage;

  const { render, cleanup } = await import('@testing-library/react');
  try {
    return await fn({ dom, render });
  } finally {
    cleanup();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNavigator,
        configurable: true,
        writable: true
      });
    }
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.Node = prevNode;
    globalThis.SVGElement = prevSVGElement;
    globalThis.localStorage = prevLocalStorage;
    dom.window.close();
  }
}

describe('Mobile Stability Safeguards: Placed 3D Reload Restore, Shared GPU Geometry & Admin Telemetry', () => {
  test('1. mobileDraftRecovery persists/restores placed 3D catalog items + artTransform and detects unexpected reloads', () => {
    const oversizedPreview = `data:image/png;base64,${'A'.repeat(75000)}`;
    const clean = sanitizePlacedCatalogItemForStorage({
      id: 'cat-pumpkin-1',
      rawId: 'pumpkin-1',
      source: 'poly',
      sourceName: 'Poly Pizza',
      title: 'Eyeball Pumpkin',
      modelFormat: 'glb',
      modelUrl: 'https://spray.land/api/media/pumpkin.glb',
      previewImageUrl: oversizedPreview,
      scale: 1.45,
      rotXDeg: 10,
      rotYDeg: 95,
      rotZDeg: -5,
      pos: { x: 0.4, y: -0.2, z: -1.8 },
      baseSize: { width: 1.2, height: 1.1, depth: 1.2 }
    });
    assert.ok(clean);
    assert.equal(clean.id, 'cat-pumpkin-1');
    assert.equal(clean.previewImageUrl, null, 'Oversized base64 preview must be stripped to protect localStorage quota');
    assert.equal(clean.scale, 1.45);
    assert.deepEqual(clean.pos, { x: 0.4, y: -0.2, z: -1.8 });

    // Identity transform returns null; non-identity transform is preserved
    assert.equal(
      sanitizeArtTransformForStorage({
        scale: 1,
        rotXDeg: 0,
        rotYDeg: 0,
        rotZDeg: 0,
        offsetX: 0,
        offsetY: 0,
        offsetZ: 0
      }),
      null
    );
    const savedTr = sanitizeArtTransformForStorage({
      scale: 1.8,
      rotXDeg: 0,
      rotYDeg: 45,
      rotZDeg: 0,
      offsetX: 0.25,
      offsetY: 0.1,
      offsetZ: -0.3
    });
    assert.deepEqual(restoreArtTransformFromDraft({ artTransform: savedTr }), savedTr);
    assert.deepEqual(restorePlacedCatalogItemFromDraft({ placedCatalogItem: clean }), clean);

    // Session marker round-trip using mock storage
    const memStore = new Map();
    const mockStorage = {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => memStore.set(k, String(v)),
      removeItem: (k) => memStore.delete(k)
    };
    const nowMs = 1_700_000_000_000;
    writeMobileActiveSessionMarker(
      { mode: 'publish', hasVoxels: false, hasPlacedModel: true, ts: nowMs - 5000 },
      mockStorage
    );
    const marker = readMobileActiveSessionMarker(mockStorage);
    assert.equal(marker.mode, 'publish');

    const recovered = detectUnexpectedMobileReloadRecovery({
      initialDraft: {
        placedCatalogItem: clean,
        artTransform: savedTr,
        voxels: [],
        updatedAt: new Date(nowMs - 4000).toISOString()
      },
      sessionMarker: marker,
      navigationType: 'reload',
      nowMs
    });
    assert.equal(recovered.recovered, true);
    assert.equal(recovered.restoredKind, 'catalog_model');
    assert.equal(recovered.hadPlacedModel, true);
    assert.equal(recovered.hadTransform, true);
    assert.equal(recovered.hadPublishOpen, true);
    assert.match(recovered.message, /Eyeball Pumpkin/);

    // Old draft opened hours later with no recent session marker is NOT falsely flagged as a crash reload
    const stale = detectUnexpectedMobileReloadRecovery({
      initialDraft: {
        placedCatalogItem: clean,
        voxels: [],
        updatedAt: new Date(nowMs - RELOAD_RECOVERY_MAX_AGE_MS - 600_000).toISOString()
      },
      sessionMarker: null,
      navigationType: 'navigate',
      nowMs
    });
    assert.equal(stale.recovered, false);
  });

  test('2. Duplicate 3D models share GPU BufferGeometry with independent material shells & ref-counted leak-free disposal', async () => {
    clearSharedModelAssetCache();
    const sebuhBytes = buildTinyObjBytes(0);
    const otherBytes = buildTinyObjBytes(2);

    const key1 = computeArrayBufferContentKey(sebuhBytes, 'obj');
    const key2 = computeArrayBufferContentKey(sebuhBytes.slice(0), 'obj');
    const keyOther = computeArrayBufferContentKey(otherBytes, 'obj');
    assert.equal(key1, key2, 'Identical bytes must map to the exact same shared GPU asset key');
    assert.notEqual(key1, keyOther, 'Different geometry bytes must produce distinct asset keys');

    // Simulate 3 duplicate SEBUH monuments placed across Eyeball Pumpkin 1, 2, and 3
    const inst1 = await parseCustomModelBytes(sebuhBytes, 'obj', { scale: 1.0, rotationY: 0.2 });
    const inst2 = await parseCustomModelBytes(sebuhBytes, 'obj', { scale: 1.5, rotationY: 1.1 });
    const inst3 = await parseCustomModelBytes(sebuhBytes, 'obj', { scale: 0.8, rotationY: 2.4 });

    const statsAfter3 = getSharedModelAssetCacheStats();
    assert.equal(statsAfter3.entries, 1, 'All 3 duplicate models must share 1 single parsed GPU template entry');
    assert.equal(statsAfter3.activeRefs, 3, 'Active refCount must track all 3 live instances');
    assert.equal(statsAfter3.totalClonesServed, 3);

    const mesh1 = findFirstMesh(inst1.object3d);
    const mesh2 = findFirstMesh(inst2.object3d);
    const mesh3 = findFirstMesh(inst3.object3d);
    assert.ok(mesh1 && mesh2 && mesh3);

    // Exact same GPU BufferGeometry shared across all 3 monuments!
    assert.strictEqual(mesh1.geometry, mesh2.geometry);
    assert.strictEqual(mesh2.geometry, mesh3.geometry);
    assert.equal(mesh1.geometry.userData.__sharedGeometry, true);

    // Independent material shells so fading land #1 does NOT mutate land #2 or #3
    assert.notStrictEqual(mesh1.material, mesh2.material);
    mesh1.material.transparent = true;
    mesh1.material.opacity = 0.22;
    assert.equal(mesh2.material.opacity, 1);

    // Spy on shared BufferGeometry.dispose(): disposing instance #1 must NOT destroy GPU geometry for #2 and #3!
    let sharedGeoDisposedCalls = 0;
    const origGeoDispose = mesh1.geometry.dispose.bind(mesh1.geometry);
    mesh1.geometry.dispose = () => {
      sharedGeoDisposedCalls += 1;
      origGeoDispose();
    };
    let inst1MatDisposedCalls = 0;
    const origMat1Dispose = mesh1.material.dispose.bind(mesh1.material);
    mesh1.material.dispose = () => {
      inst1MatDisposedCalls += 1;
      origMat1Dispose();
    };

    disposeObject3D(inst1.object3d);
    assert.equal(sharedGeoDisposedCalls, 0, 'Shared GPU geometry MUST NOT be disposed while sibling instances remain');
    assert.equal(inst1MatDisposedCalls, 1, 'Per-instance cloned material shell MUST still be disposed cleanly');
    assert.equal(getSharedModelAssetCacheStats().activeRefs, 2);

    // Disposing remaining instances drops refCount to 0, and idle eviction frees the underlying GPU BufferGeometry!
    disposeObject3D(inst2.object3d);
    disposeObject3D(inst3.object3d);
    assert.equal(getSharedModelAssetCacheStats().activeRefs, 0);
    assert.equal(sharedGeoDisposedCalls, 0);

    const evicted = evictIdleSharedModelAssets();
    assert.equal(evicted, 1);
    assert.equal(sharedGeoDisposedCalls, 1, 'Evicting idle shared template must truly free GPU BufferGeometry');
    assert.equal(getSharedModelAssetCacheStats().entries, 0);
  });

  test('3. telemetryService aggregates webgl_context_event & mobile_reload_recovered for Admin Portal & AdminPanel', async () => {
    assert.equal(ALLOWED_TELEMETRY_EVENTS.has('webgl_context_event'), true);
    assert.equal(ALLOWED_TELEMETRY_EVENTS.has('mobile_reload_recovered'), true);

    const now = Date.now();
    const summary = summarizeTelemetryRows([
      {
        session_id: 'sess-ios-1',
        event_name: 'webgl_context_event',
        device_class: 'mobile',
        os_family: 'ios',
        browser_family: 'safari',
        geohash_6: '9r1652',
        props_json: JSON.stringify({ phase: 'lost', surface: 'ar_viewport', render_paused: false }),
        ts_ms: now - 5000
      },
      {
        session_id: 'sess-ios-1',
        event_name: 'webgl_context_event',
        device_class: 'mobile',
        os_family: 'ios',
        browser_family: 'safari',
        geohash_6: '9r1652',
        props_json: JSON.stringify({ phase: 'restored', surface: 'ar_viewport' }),
        ts_ms: now - 4000
      },
      {
        session_id: 'sess-ios-2',
        event_name: 'mobile_reload_recovered',
        device_class: 'mobile',
        os_family: 'ios',
        browser_family: 'safari',
        geohash_6: '9r1652',
        props_json: JSON.stringify({
          restored_kind: 'catalog_model',
          voxel_count: 0,
          had_placed_model: true,
          had_transform: true,
          had_publish_open: true,
          nav_type: 'reload'
        }),
        ts_ms: now - 3000
      },
      {
        session_id: 'sess-android-1',
        event_name: 'mobile_reload_recovered',
        device_class: 'mobile',
        os_family: 'android',
        browser_family: 'chrome',
        geohash_6: '9q8yyk',
        props_json: JSON.stringify({
          restored_kind: 'both',
          voxel_count: 42,
          had_placed_model: true,
          had_publish_open: false
        }),
        ts_ms: now - 2000
      }
    ]);

    assert.equal(summary.stability.webglLostEvents, 1);
    assert.equal(summary.stability.webglRestoredEvents, 1);
    assert.equal(summary.stability.webglAffectedSessions, 1);
    assert.equal(summary.stability.reloadRecoveries, 2);
    assert.equal(summary.stability.reloadRecoveredVoxels, 1);
    assert.equal(summary.stability.reloadRecoveredCatalogModels, 2);
    assert.equal(summary.stability.reloadDuringPublish, 1);
    assert.equal(summary.stability.hotspots[0].geohash6, '9r1652');
    assert.equal(summary.stability.hotspots[0].events, 2);

    // Live React render check of AdminPanel stability card + clickable hotspot button
    const { default: AdminPanel } = await loadJsxModule('client/src/components/AdminPanel.jsx');
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/admin/metrics')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 'healthy',
            relayerTodayOps: 2,
            counts: { sculptures: 12, revisions: 18, landmarks: 4, rateLimitTrips24h: 0, pinFailures24h: 0 },
            recentAlerts: [],
            clientTelemetry: summary
          })
        };
      }
      if (u.includes('/api/admin/abuse')) {
        return { ok: true, status: 200, json: async () => ({ events: [], buckets: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ sculptures: [] }) };
    };
    try {
      await withDom(async ({ render }) => {
        let jumpedHash = '';
        const view = render(
          React.createElement(AdminPanel, {
            user: { id: 'adm-1', username: 'admin', isAdmin: true },
            config: { chain: { network: 'testnet' } },
            onJumpToLocation: (_lat, _lng, _label, meta) => {
              jumpedHash = meta?.geohash6 || '';
            }
          })
        );
        const sec = await view.findByTestId('admin-stability-telemetry-section');
        assert.ok(sec.textContent.includes('1 WebGL lost'));
        assert.ok(sec.textContent.includes('2 reloads recovered'));
        assert.ok(sec.textContent.includes('3D Models Saved: 2'));
        const hotspotBtn = view.getByTestId('admin-stability-hotspot-9r1652');
        hotspotBtn.click();
        assert.equal(jumpedHash, '9r1652');
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('4. Source wiring audit connects all 3 safeguards cleanly across MobileStudio, ARViewportCanvas, SculptureViewer3D & Admin Portal', () => {
    const mobileSrc = readRepo('client/src/components/MobileStudio.jsx');
    const draftsSrc = readRepo('client/src/hooks/useDrafts.js');
    const brushSrc = readRepo('client/src/hooks/useVoxelBrush.js');
    const viewportSrc = readRepo('client/src/components/studio/ARViewportCanvas.jsx');
    const viewerSrc = readRepo('client/src/components/SculptureViewer3D.jsx');
    const arPreviewSrc = readRepo('client/src/hooks/useARPreview.js');
    const portalSrc = readRepo('client/src/admin/AdminPortalApp.jsx');

    assert.match(mobileSrc, /restorePlacedCatalogItemFromDraft\(initialDraft\)/);
    assert.match(mobileSrc, /detectUnexpectedMobileReloadRecovery\(/);
    assert.match(mobileSrc, /trackTelemetryEvent\('mobile_reload_recovered'/);
    assert.match(mobileSrc, /onSceneReady=\{\(\)\s*=>\s*setArSceneReadyTick/);

    assert.match(draftsSrc, /sanitizePlacedCatalogItemForStorage\(placedCatalogItem\)/);
    assert.match(draftsSrc, /sanitizeArtTransformForStorage\(artTransform\)/);
    assert.match(brushSrc, /restoreArtTransformFromDraft\(initialDraft\)/);

    assert.match(viewportSrc, /trackTelemetryEvent\('webgl_context_event'/);
    assert.match(viewportSrc, /onSceneReadyRef\.current\?\.\(\)/);
    assert.match(viewerSrc, /trackTelemetryEvent\('webgl_context_event'/);

    assert.match(arPreviewSrc, /evictIdleSharedModelAssets\(\)/);
    assert.match(portalSrc, /data-testid="admin-portal-stability-telemetry-section"/);
  });
});
