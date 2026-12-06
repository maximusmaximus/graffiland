import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  clearRegisteredDesktopMaps,
  installDesktopMapPinchZoom,
  registerDesktopZoomableMap
} from '../client/src/utils/desktopMapPinchZoom.js';
import {
  createMapObjectWheelHandler,
  hitTestSculptureWorldAnchorAtScreenPt,
  interpolateTargetAltitude,
  resolveSculptureWorldSpan,
  resolveVolumeWorldAnchor,
  wheelEventToMapZoomDelta,
  zoomMapLibreAroundWorldPoint
} from '../client/src/utils/mapObjectWheelZoom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function mockRect(el, rect) {
  el.getBoundingClientRect = () => ({
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
    x: rect.left,
    y: rect.top
  });
}

/**
 * Realistic pitched 3D MapLibre-like camera model for verifying that zooming in/out
 * around an elevated 3D object `(lng, lat, alt)` keeps the exact targeted 3D point
 * pinned at its pre-zoom screen pixel `(x, y)` (matching MapLibre GL v6 `zoomTo` + `panBy`).
 */
function createPitchedMockMap({
  centerLng = -122.4194,
  centerLat = 37.7749,
  zoom = 17,
  pitch = 60,
  width = 800,
  height = 600,
  container = null
} = {}) {
  const state = { centerLng, centerLat, zoom, pitch };
  const pitchRad = (pitch * Math.PI) / 180;
  const pxPerDegAtZ0 = 256 / 360;
  const pxPerMeterAtZ0 = 256 / 40075016.686;

  function scaleForZoom(z) {
    return Math.pow(2, z);
  }

  function project3DImpl(lng, lat, alt = 0) {
    const sc = scaleForZoom(state.zoom);
    const cosLat = Math.cos((state.centerLat * Math.PI) / 180);
    const dxWorldPx = (lng - state.centerLng) * pxPerDegAtZ0 * sc;
    const dyWorldPx = -(lat - state.centerLat) * (pxPerDegAtZ0 / Math.max(0.1, cosLat)) * sc;
    // Perspective foreshortening factor along pitched view axis
    const focalPx = height * 1.35;
    const depthOffset = dyWorldPx * Math.sin(pitchRad);
    const depth = focalPx - depthOffset;
    if (depth <= 20) return { x: 0, y: 0, depth, visible: false };
    const persp = focalPx / depth;
    const altPx = (alt / Math.max(0.1, cosLat)) * pxPerMeterAtZ0 * sc * Math.sin(pitchRad);
    const sx = width / 2 + dxWorldPx * persp;
    const sy = height / 2 + (dyWorldPx * Math.cos(pitchRad) - altPx) * persp;
    return { x: sx, y: sy, depth, visible: true };
  }

  function projectGround(lngLat) {
    const [lng, lat] = Array.isArray(lngLat) ? lngLat : [lngLat.lng, lngLat.lat];
    const p = project3DImpl(lng, lat, 0);
    return { x: p.x, y: p.y };
  }

  function unprojectGround([sx, sy]) {
    const sc = scaleForZoom(state.zoom);
    const cosLat = Math.cos((state.centerLat * Math.PI) / 180);
    const focalPx = height * 1.35;
    const relY = sy - height / 2;
    const denom = focalPx * Math.cos(pitchRad) + relY * Math.sin(pitchRad);
    const dyWorldPx = (relY * focalPx) / Math.max(10, denom);
    const depth = focalPx - dyWorldPx * Math.sin(pitchRad);
    const dxWorldPx = ((sx - width / 2) * depth) / focalPx;
    return {
      lng: state.centerLng + dxWorldPx / (pxPerDegAtZ0 * sc),
      lat: state.centerLat - dyWorldPx / ((pxPerDegAtZ0 / Math.max(0.1, cosLat)) * sc)
    };
  }

  const calls = { zoomTo: [], panBy: [] };
  const map = {
    state,
    calls,
    getZoom: () => state.zoom,
    getMinZoom: () => 1,
    getMaxZoom: () => 22,
    getPitch: () => state.pitch,
    getCenter: () => ({ lng: state.centerLng, lat: state.centerLat }),
    getCanvas: () => ({ clientWidth: width, clientHeight: height, width, height }),
    getContainer: () => container,
    project: projectGround,
    unproject: unprojectGround,
    zoomTo(nextZoom, opts = {}) {
      calls.zoomTo.push({ nextZoom, opts });
      if (opts.around) {
        const [aLng, aLat] = Array.isArray(opts.around)
          ? opts.around
          : [opts.around.lng, opts.around.lat];
        const before = projectGround([aLng, aLat]);
        state.zoom = nextZoom;
        // Shift center so ground `around` remains at `before`
        for (let i = 0; i < 4; i += 1) {
          const cur = unprojectGround([before.x, before.y]);
          state.centerLng += aLng - cur.lng;
          state.centerLat += aLat - cur.lat;
        }
      } else {
        state.zoom = nextZoom;
      }
      return map;
    },
    panBy(offset, opts = {}) {
      const [ox, oy] = Array.isArray(offset) ? offset : [offset.x, offset.y];
      calls.panBy.push({ offset: [ox, oy], opts });
      // MapLibre `panBy([ox, oy])` shifts the map center to unproject([cx + ox, cy + oy]),
      // which moves screen features by [-ox, -oy].
      const nextCenter = unprojectGround([width / 2 + ox, height / 2 + oy]);
      state.centerLng = nextCenter.lng;
      state.centerLat = nextCenter.lat;
      return map;
    }
  };

  return {
    map,
    project3D: (_m, _ml, lng, lat, alt = 0) => project3DImpl(lng, lat, alt)
  };
}

describe('Object-Relative Mouse Wheel Zoom Math & Handler', () => {
  test('zoomMapLibreAroundWorldPoint pins an elevated 3D object on a pitched map when zooming both IN and OUT', () => {
    const objLng = -122.4188;
    const objLat = 37.7753;
    const objAlt = 35;

    const { map, project3D } = createPitchedMockMap({ zoom: 17, pitch: 60 });
    const startPt = project3D(map, null, objLng, objLat, objAlt);
    assert.equal(startPt.visible, true);

    // Baseline check: pure ground-only zoom without altitude compensation drifts significantly on a pitched map
    const baseline = createPitchedMockMap({ zoom: 17, pitch: 60 });
    const baseBefore = baseline.project3D(baseline.map, null, objLng, objLat, objAlt);
    baseline.map.zoomTo(17.8, { around: [objLng, objLat], duration: 0 });
    const baseAfter = baseline.project3D(baseline.map, null, objLng, objLat, objAlt);
    const uncompensatedDrift = Math.hypot(baseAfter.x - baseBefore.x, baseAfter.y - baseBefore.y);
    assert.ok(uncompensatedDrift > 15, `Expected large uncompensated drift, got ${uncompensatedDrift.toFixed(2)}px`);

    // Zoom IN (+0.8) relative to the elevated 3D object
    let userZoomCount = 0;
    const okIn = zoomMapLibreAroundWorldPoint(map, null, {
      zoomDelta: 0.8,
      lng: objLng,
      lat: objLat,
      altitudeMeters: objAlt,
      onUserZoom: () => {
        userZoomCount += 1;
      },
      project3D
    });
    assert.equal(okIn, true);
    assert.equal(userZoomCount, 1);
    assert.ok(Math.abs(map.getZoom() - 17.8) < 1e-6);
    const afterInPt = project3D(map, null, objLng, objLat, objAlt);
    const driftIn = Math.hypot(afterInPt.x - startPt.x, afterInPt.y - startPt.y);
    assert.ok(driftIn < 0.5, `Expected elevated 3D anchor drift < 0.5px on zoom-in, got ${driftIn.toFixed(3)}px`);

    // Zoom OUT (-1.1) relative to the elevated 3D object
    const okOut = zoomMapLibreAroundWorldPoint(map, null, {
      zoomDelta: -1.1,
      lng: objLng,
      lat: objLat,
      altitudeMeters: objAlt,
      onUserZoom: () => {
        userZoomCount += 1;
      },
      project3D
    });
    assert.equal(okOut, true);
    assert.equal(userZoomCount, 2);
    assert.ok(Math.abs(map.getZoom() - 16.7) < 1e-6);
    const afterOutPt = project3D(map, null, objLng, objLat, objAlt);
    const driftOut = Math.hypot(afterOutPt.x - startPt.x, afterOutPt.y - startPt.y);
    assert.ok(driftOut < 0.5, `Expected elevated 3D anchor drift < 0.5px on zoom-out, got ${driftOut.toFixed(3)}px`);
  });

  test('interpolateTargetAltitude, resolveSculptureWorldSpan, hitTestSculptureWorldAnchorAtScreenPt, and resolveVolumeWorldAnchor behave accurately', () => {
    // Base, mid, top interpolation along screen Y (topY < botY)
    assert.equal(
      interpolateTargetAltitude({ cursorY: 300, topY: 200, botY: 300, baseAlt: 2, topAlt: 32 }),
      2
    );
    assert.equal(
      interpolateTargetAltitude({ cursorY: 250, topY: 200, botY: 300, baseAlt: 2, topAlt: 32 }),
      17
    );
    assert.equal(
      interpolateTargetAltitude({ cursorY: 200, topY: 200, botY: 300, baseAlt: 2, topAlt: 32 }),
      32
    );
    // Label pill without cursorY defaults to vertical midpoint
    assert.equal(
      interpolateTargetAltitude({ baseAlt: 4, topAlt: 24 }),
      14
    );

    // Wheel delta signs
    assert.ok(wheelEventToMapZoomDelta({ deltaY: -100, deltaMode: 0, ctrlKey: false }) > 0);
    assert.ok(wheelEventToMapZoomDelta({ deltaY: 100, deltaMode: 0, ctrlKey: false }) < 0);
    assert.ok(
      Math.abs(wheelEventToMapZoomDelta({ deltaY: -60, deltaMode: 0, ctrlKey: true })) >
        Math.abs(wheelEventToMapZoomDelta({ deltaY: -60, deltaMode: 0, ctrlKey: false }))
    );

    // Live transform world position & scale
    const liveSpan = resolveSculptureWorldSpan(
      { id: 'sc-1', lat: 37.7, lng: -122.4 },
      {
        liveTransform: {
          lat: 37.7,
          lng: -122.4,
          worldLat: 37.7002,
          worldLng: -122.4003,
          altitudeMeters: 3,
          renderedSize: { y: 12 }
        },
        overviewScale: 1
      }
    );
    assert.deepEqual(liveSpan, { lng: -122.4003, lat: 37.7002, baseAlt: 3, topAlt: 15 });

    // Frontmost overlapping sculpture wins screen-space hit test
    const fakeProject = (_m, _ml, lng, _lat, alt) => {
      if (lng === -122.41) {
        return { x: 400, y: alt > 0 ? 220 : 300, depth: 500, visible: true };
      }
      return { x: 400, y: alt > 0 ? 220 : 300, depth: 900, visible: true };
    };
    const hit = hitTestSculptureWorldAnchorAtScreenPt(
      {},
      null,
      [
        { id: 'sc-far', lat: 37.77, lng: -122.42, heightMeters: 20 },
        { id: 'sc-near', lat: 37.77, lng: -122.41, heightMeters: 20 }
      ],
      405,
      240,
      { project3D: fakeProject }
    );
    assert.equal(hit?.id, 'sc-near');
    assert.equal(hit?.lng, -122.41);

    // Volume world anchor interpolates height when cursorY provided
    const volAnchor = resolveVolumeWorldAnchor(
      {},
      null,
      { id: 'draft-1', centerLat: 37.77, centerLng: -122.41, heightMeters: 40 },
      { cursorY: 220, project3D: fakeProject, kind: 'draft' }
    );
    assert.equal(volAnchor.kind, 'draft');
    assert.equal(volAnchor.altitudeMeters, 40);
  });

  test('createMapObjectWheelHandler intercepts sibling labels & 3D objects, preserves empty-ground native scrollZoom, respects scrollable overlays, and prevents ctrl+wheel double-zoom', () => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/'
    });
    const { window: win } = dom;
    const { document: doc } = win;
    try {
      clearRegisteredDesktopMaps();
      doc.body.innerHTML = `
        <div id="stage">
          <div id="map-host"><canvas id="gl-canvas"></canvas></div>
          <div id="art-layer">
            <div id="art-pill" class="map3d-sculpture-marker" data-sculpture-id="sc-hero">
              <span id="art-title">Hero Kaiju</span>
            </div>
          </div>
          <div id="badge-overlay">Loose Badge</div>
          <div id="hud-toolbar" class="map3d-top-overlay"><button id="hud-btn">Fit</button></div>
          <div id="search-results" class="map3d-search-results" style="overflow-y: auto;">
            <div id="search-row">Result 1</div>
          </div>
        </div>
      `;
      const stage = doc.getElementById('stage');
      const mapHost = doc.getElementById('map-host');
      const glCanvas = doc.getElementById('gl-canvas');
      const artTitle = doc.getElementById('art-title');
      const badgeOverlay = doc.getElementById('badge-overlay');
      const hudBtn = doc.getElementById('hud-btn');
      const searchResults = doc.getElementById('search-results');
      const searchRow = doc.getElementById('search-row');
      mockRect(stage, { left: 0, top: 0, width: 800, height: 600 });
      mockRect(mapHost, { left: 0, top: 0, width: 800, height: 600 });
      Object.defineProperty(searchResults, 'scrollHeight', { value: 320 });
      Object.defineProperty(searchResults, 'clientHeight', { value: 120 });

      const { map, project3D } = createPitchedMockMap({
        zoom: 17,
        pitch: 60,
        container: mapHost
      });
      const objLng = -122.4189;
      const objLat = 37.7752;
      const objAlt = 25;

      let nativeCanvasWheelCount = 0;
      glCanvas.addEventListener('wheel', () => {
        nativeCanvasWheelCount += 1;
      });

      let pinchFallbackCalls = 0;
      const unreg = registerDesktopZoomableMap({
        id: 'test-map',
        getContainer: () => stage,
        getNativeTarget: () => mapHost,
        zoomByDelta: () => {
          pinchFallbackCalls += 1;
        }
      });
      const uninstallPinch = installDesktopMapPinchZoom({ win, doc });

      const resolvedHits = [];
      const onWheel = createMapObjectWheelHandler({
        getMap: () => map,
        getMapLibre: () => null,
        getStageEl: () => stage,
        getMapHostEl: () => mapHost,
        ignoreSelector: '.map3d-top-overlay',
        project3D,
        win,
        resolveTarget: ({ targetEl, px, py }) => {
          if (targetEl?.closest?.('[data-sculpture-id="sc-hero"]')) {
            return { kind: 'sculpture-label', lng: objLng, lat: objLat, altitudeMeters: objAlt };
          }
          if (px >= 380 && px <= 460 && py >= 220 && py <= 320) {
            return { kind: 'sculpture', lng: objLng, lat: objLat, altitudeMeters: objAlt };
          }
          return null;
        },
        onAfterZoom: (r) => resolvedHits.push(r?.kind || 'cursor-overlay')
      });
      stage.addEventListener('wheel', onWheel, { passive: false, capture: true });

      // 1) Scrolling over a sibling floating object label pill zooms IN relative to that object
      const beforeLabel = project3D(map, null, objLng, objLat, objAlt);
      const labelWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -100,
        clientX: 620,
        clientY: 190
      });
      artTitle.dispatchEvent(labelWheel);
      assert.equal(labelWheel.defaultPrevented, true);
      assert.ok(map.getZoom() > 17.4);
      const afterLabel = project3D(map, null, objLng, objLat, objAlt);
      assert.ok(Math.hypot(afterLabel.x - beforeLabel.x, afterLabel.y - beforeLabel.y) < 0.5);
      assert.equal(resolvedHits.at(-1), 'sculpture-label');

      // 2) Scrolling directly over the 3D object on canvas intercepts before native MapLibre ground handler
      const zoomBeforeCanvasObj = map.getZoom();
      const objWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 100,
        clientX: 410,
        clientY: 260
      });
      glCanvas.dispatchEvent(objWheel);
      assert.equal(objWheel.defaultPrevented, true);
      assert.equal(nativeCanvasWheelCount, 0, 'Must stop propagation so MapLibre does not double-zoom');
      assert.ok(map.getZoom() < zoomBeforeCanvasObj);
      assert.equal(resolvedHits.at(-1), 'sculpture');

      // 3) Ctrl+wheel trackpad pinch over the object prevents double-zoom with installDesktopMapPinchZoom
      const pinchWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ctrlKey: true,
        deltaY: -50,
        clientX: 410,
        clientY: 260
      });
      glCanvas.dispatchEvent(pinchWheel);
      assert.equal(pinchWheel.defaultPrevented, true);
      assert.equal(pinchFallbackCalls, 0);

      // 4) Scrolling on empty map ground leaves event untouched for MapLibre's native scrollZoom
      const emptyWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -100,
        clientX: 120,
        clientY: 500
      });
      glCanvas.dispatchEvent(emptyWheel);
      assert.equal(emptyWheel.defaultPrevented, false);
      assert.equal(nativeCanvasWheelCount, 1);

      // 5) Scrolling inside a scrollable search results dropdown is NOT intercepted
      const listWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 120,
        clientX: 410,
        clientY: 260
      });
      searchRow.dispatchEvent(listWheel);
      assert.equal(listWheel.defaultPrevented, false);

      // 6) Scrolling on ignored HUD toolbar is NOT intercepted
      const hudWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: 120,
        clientX: 20,
        clientY: 20
      });
      hudBtn.dispatchEvent(hudWheel);
      assert.equal(hudWheel.defaultPrevented, false);

      // 7) Scrolling on a non-scrollable sibling map badge forwards zoom around cursor
      const badgeWheel = new win.WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        deltaY: -80,
        clientX: 200,
        clientY: 420
      });
      badgeOverlay.dispatchEvent(badgeWheel);
      assert.equal(badgeWheel.defaultPrevented, true);
      assert.equal(resolvedHits.at(-1), 'cursor-overlay');

      stage.removeEventListener('wheel', onWheel, { capture: true });
      uninstallPinch();
      unreg();
    } finally {
      clearRegisteredDesktopMaps();
      dom.window.close();
    }
  });

  test('All three 3D map components wire & clean up capture-phase object wheel zoom and tag floating labels', () => {
    const map3d = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const preview = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandIsometricPreview.jsx'),
      'utf8'
    );
    const mobileIso = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );

    for (const [name, src] of [
      ['MapView3D.jsx', map3d],
      ['LandIsometricPreview.jsx', preview],
      ['MobileIsometricMap.jsx', mobileIso]
    ]) {
      assert.match(src, /createMapObjectWheelHandler\(/, `${name} must use createMapObjectWheelHandler`);
      assert.match(
        src,
        /addEventListener\?\.\('wheel',[\s\S]{0,80}passive:\s*false,\s*capture:\s*true/,
        `${name} must register capture-phase non-passive wheel listener`
      );
      assert.match(
        src,
        /removeEventListener\?\.\('wheel',[\s\S]{0,80}capture:\s*true/,
        `${name} must remove capture-phase wheel listener on cleanup`
      );
    }

    assert.match(map3d, /wrap\.dataset\.parcelId = pid;/);
    assert.match(preview, /data-sculpture-id=\{sc\.id\}/);
    assert.match(mobileIso, /data-parcel-id=\{primaryEntry\.parcel\?\.parcelId \|\| undefined\}/);
    // Stale hover cleanup + mid-drag Escape preventDefault inside MapView3D
    assert.match(map3d, /if \(hoveredDraftIdRef\.current && !validIds\.has\(hoveredDraftIdRef\.current\)\)/);
    assert.match(map3d, /if \(!hadActiveDrag\) return;\s*e\.preventDefault\(\);/);
  });
});

describe('DesktopHub: deleting unminted draft resumes Draw Land / Mint Land tool', () => {
  let dom;
  let outTmpDir;
  let origFetch;
  let React;
  let RTL;
  let DesktopHub;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-draw-resume-'));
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

    const absOut = path.join(outTmpDir, 'DesktopHub.mjs');
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'client/src/components/DesktopHub.jsx')],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [
        {
          name: 'stub-css-url',
          setup(build) {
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
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    DesktopHub = (await import(pathToFileURL(absOut).href)).default;
  });

  after(() => {
    RTL?.cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('deleting draft via toolbar Delete, Delete/Backspace keys, 1st Escape, row remove, and Clear all resume Draw Land (2nd Escape exits)', async () => {
    localStorage.removeItem('graffiland_desktop_session_v1');
    const ownerUser = {
      id: 'google:draw-resume-user',
      name: 'Land Drawer',
      username: 'landdrawer',
      walletAddress: '0x3333333333333333333333333333333333333333'
    };

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/mine')) return { ok: true, json: async () => ({ parcelCount: 0, parcels: [] }) };
      if (u.includes('/api/mcp/pairings')) return { ok: true, json: async () => ({ mcpActive: false, pairings: [] }) };
      if (u.includes('/api/signatures/pending')) return { ok: true, json: async () => ({ requests: [] }) };
      if (u.includes('/api/notifications')) return { ok: true, json: async () => ({ notifications: [], unreadCount: 0 }) };
      if (u.includes('/api/sculptures')) return { ok: true, json: async () => ({ sculptures: [] }) };
      if (u.includes('/api/parcels')) return { ok: true, json: async () => ({ parcels: [] }) };
      if (u.includes('/api/quests/nearby')) return { ok: true, json: async () => ({ quests: [] }) };
      if (u.includes('/api/marketplace/listings')) return { ok: true, json: async () => ({ listings: [] }) };
      if (u.includes('/api/agents/leaderboard')) return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      if (u.includes('/api/lands/check-name')) return { ok: true, json: async () => ({ available: true }) };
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

    const getDrawToggleBtn = () =>
      view.getByRole('button', { name: /Drawing on Map|Draw Land/i });

    try {
      // Enter Mint Land mode -> Draw Land starts active
      await RTL.waitFor(() => {
        assert.ok(view.getAllByRole('button', { name: /Mint Land/i }).length > 0);
      });
      RTL.fireEvent.click(view.getAllByRole('button', { name: /Mint Land/i })[0]);
      await RTL.waitFor(() => {
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });

      // Add a draft plot -> draw mode auto-pauses so user can size/name/mint it
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(1\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'false');
      });

      // 1) Sidebar Delete button -> removes draft & immediately resumes Draw Land tool!
      RTL.fireEvent.click(view.getByTestId('land-delete-draft-btn'));
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(0\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
        assert.match(getDrawToggleBtn().textContent, /Drawing on Map/);
      });

      // Undo restores draft (exits draw mode so user can edit); Redo re-deletes & resumes Draw Land!
      RTL.fireEvent.keyDown(globalThis.window, { key: 'z', ctrlKey: true });
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(1\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'false');
      });
      RTL.fireEvent.keyDown(globalThis.window, { key: 'y', ctrlKey: true });
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(0\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });

      // 2) Delete key -> resumes Draw Land
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(1\//)));
      RTL.fireEvent.keyDown(globalThis.window, { key: 'Delete' });
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(0\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });

      // 3) Backspace key -> resumes Draw Land
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(1\//)));
      RTL.fireEvent.keyDown(globalThis.window, { key: 'Backspace' });
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(0\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });

      // 4) 1st Escape removes draft & resumes Draw Land; 2nd Escape exits Draw Land cleanly
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(1\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'false');
      });
      RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(0\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });
      RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
      await RTL.waitFor(() => {
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'false');
      });

      // 5) With 2 drafts: row ✕ removes one & resumes Draw Land; Clear (1) clears remaining & stays in Draw Land
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(1\//)));
      RTL.fireEvent.click(view.getByRole('button', { name: /\+ Add Square/i }));
      await RTL.waitFor(() => assert.ok(view.getByText(/Draft Plots \(2\//)));

      const removeBtns = view.getAllByRole('button', { name: /^Remove /i });
      RTL.fireEvent.click(removeBtns[0]);
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(1\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });

      RTL.fireEvent.click(view.getByRole('button', { name: /Clear \(1\)/i }));
      await RTL.waitFor(() => {
        assert.ok(view.getByText(/Draft Plots \(0\//));
        assert.equal(getDrawToggleBtn().getAttribute('aria-pressed'), 'true');
      });
    } finally {
      localStorage.removeItem('graffiland_desktop_session_v1');
      RTL.cleanup();
    }
  });
});
