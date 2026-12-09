import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  cachePinnedHomeView,
  clearPinnedHomeView,
  DEFAULT_HOME_2D_ZOOM,
  DEFAULT_HOME_3D_ZOOM,
  getDefaultHomeCameraAngles,
  isSameHomeCameraView,
  loadPinnedHomeView,
  normalizePinnedHomeView,
  parseStoredPinnedHomeView,
  pickNewerPinnedHomeView,
  PINNED_HOME_VIEW_STORAGE_KEY,
  reconcilePinnedHomeViewWithUser,
  resolveActiveHomeViewState,
  resolveHomeViewTarget,
  savePinnedHomeView,
  serializePinnedHomeView
} from '../client/src/utils/pinnedHomeView.js';
import {
  updateUserPinnedHomeView,
  updateUserProfile
} from '../shared/profileService.mjs';
import {
  CITY_BLOCK_METERS,
  compute3DLandDistanceFade,
  computeHomeView4BlockOutlineState,
  HOME_VIEW_THIN_OUTLINE_FADE_OUT_METERS,
  HOME_VIEW_THIN_OUTLINE_LABEL_MAX_ALPHA,
  HOME_VIEW_THIN_OUTLINE_LABEL_MIN_ALPHA,
  HOME_VIEW_THIN_OUTLINE_LINE_WIDTH,
  HOME_VIEW_THIN_OUTLINE_MAX_ALPHA,
  HOME_VIEW_THIN_OUTLINE_MAX_METERS,
  HOME_VIEW_THIN_OUTLINE_MIN_ALPHA
} from '../client/src/utils/prismDepthFade.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear()
  };
}

describe('Pinned Home View & 4-Block Thin Land Outlines + Labels', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(outTmpDir, `${safeName}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      loader: { '.svg': 'dataurl' },
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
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
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-home-view-4block-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Persists, loads (user-scoped + device fallback), normalizes, and clears pinned Home views', () => {
    const storage = createMemoryStorage();
    assert.equal(loadPinnedHomeView({ storage }), null);

    const saved = savePinnedHomeView(
      {
        lat: 39.72851234,
        lng: -121.83748912,
        zoom: 16.854,
        pitch: 54.26,
        bearing: -41.74,
        viewMode: 'isometric'
      },
      { userId: 'usr_alpha', storage }
    );
    assert.ok(saved);
    assert.equal(saved.source, 'pinned');
    assert.equal(saved.lat, 39.728512);
    assert.equal(saved.lng, -121.837489);
    assert.equal(saved.zoom, 16.85);
    assert.equal(saved.pitch, 54.3);
    assert.equal(saved.bearing, -41.7);
    assert.equal(saved.viewMode, 'isometric');
    assert.ok(saved.pinnedAt.length > 10);

    // User-scoped lookup succeeds
    const loadedUser = loadPinnedHomeView({ userId: 'usr_alpha', storage });
    assert.deepEqual(
      {
        lat: loadedUser.lat,
        lng: loadedUser.lng,
        zoom: loadedUser.zoom,
        pitch: loadedUser.pitch,
        bearing: loadedUser.bearing,
        viewMode: loadedUser.viewMode
      },
      {
        lat: 39.728512,
        lng: -121.837489,
        zoom: 16.85,
        pitch: 54.3,
        bearing: -41.7,
        viewMode: 'isometric'
      }
    );

    // Device fallback works prior to auth hydration
    const loadedDevice = loadPinnedHomeView({ storage });
    assert.equal(loadedDevice.lat, 39.728512);

    // Another user saving a separate pin gets their own user-scoped pin while alpha keeps theirs
    savePinnedHomeView(
      { lat: 37.7749, lng: -122.4194, zoom: 16.2, pitch: 48, bearing: 20, viewMode: '3d' },
      { userId: 'usr_beta', storage }
    );
    assert.equal(loadPinnedHomeView({ userId: 'usr_alpha', storage }).lat, 39.728512);
    assert.equal(loadPinnedHomeView({ userId: 'usr_beta', storage }).lat, 37.7749);

    // 2D mode forces flat pitch/bearing
    const flat = normalizePinnedHomeView({
      lat: 39.73,
      lng: -121.84,
      zoom: 15.5,
      pitch: 55,
      bearing: -40,
      viewMode: '2d'
    });
    assert.equal(flat.pitch, 0);
    assert.equal(flat.bearing, 0);

    // Rejects invalid / null-island coords
    assert.equal(normalizePinnedHomeView({ lat: 0, lng: 0, zoom: 16 }), null);
    assert.equal(normalizePinnedHomeView({ lat: 999, lng: -121, zoom: 16 }), null);

    // Corrupt storage falls back safely
    storage.setItem(PINNED_HOME_VIEW_STORAGE_KEY, '{bad-json');
    assert.equal(loadPinnedHomeView({ storage }), null);

    // Clear removes both device & user key
    clearPinnedHomeView({ userId: 'usr_alpha', storage });
    assert.equal(loadPinnedHomeView({ userId: 'usr_alpha', storage }), null);
  });

  test('2. isSameHomeCameraView checks tolerances including +/-180 bearing wrap-around', () => {
    const base = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.6,
      pitch: 52,
      bearing: -179.0,
      viewMode: 'isometric'
    };
    assert.equal(
      isSameHomeCameraView(base, {
        ...base,
        bearing: 179.2,
        zoom: 16.68,
        pitch: 53.5
      }),
      true
    );
    assert.equal(isSameHomeCameraView(base, { ...base, bearing: -170 }), false);
    assert.equal(isSameHomeCameraView(base, { ...base, zoom: 17.2 }), false);
    assert.equal(isSameHomeCameraView(base, { ...base, viewMode: '3d' }), false);
    assert.equal(isSameHomeCameraView(base, { ...base, lat: 39.7295 }), false);
  });

  test('3. resolveHomeViewTarget follows priority: pinned > live GPS > initial > null', () => {
    const pinned = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.4,
      pitch: 50,
      bearing: -30,
      viewMode: '3d',
      source: 'pinned'
    };
    const gps = { lat: 39.731, lng: -121.841 };
    const initial = {
      lat: 39.725,
      lng: -121.832,
      zoom: 17.1,
      pitch: 52,
      bearing: -45,
      viewMode: 'isometric',
      source: 'initial'
    };

    const t1 = resolveHomeViewTarget({
      pinnedHomeView: pinned,
      userLocation: gps,
      initialHomeView: initial,
      viewMode: '2d'
    });
    assert.equal(t1.source, 'pinned');
    assert.equal(t1.lat, 39.7285);
    assert.equal(t1.viewMode, '3d');
    assert.equal(t1.pitch, 50);

    const t2 = resolveHomeViewTarget({
      userLocation: gps,
      initialHomeView: initial,
      viewMode: 'isometric'
    });
    assert.equal(t2.source, 'user_location');
    assert.equal(t2.zoom, DEFAULT_HOME_3D_ZOOM);
    assert.equal(t2.pitch, 52);
    assert.equal(t2.bearing, -45);

    const t2Flat = resolveHomeViewTarget({ userLocation: gps, viewMode: '2d' });
    assert.equal(t2Flat.zoom, DEFAULT_HOME_2D_ZOOM);
    assert.equal(t2Flat.pitch, 0);
    assert.deepEqual(getDefaultHomeCameraAngles('2d'), {
      viewMode: '2d',
      zoom: DEFAULT_HOME_2D_ZOOM,
      pitch: 0,
      bearing: 0
    });

    const t3 = resolveHomeViewTarget({ initialHomeView: initial });
    assert.equal(t3.source, 'initial');
    assert.equal(t3.lat, 39.725);

    assert.equal(resolveHomeViewTarget({}), null);
  });

  test('4. resolveActiveHomeViewState activates near home in 3D and disables when selected/drafting/2D/far', () => {
    const pinned = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.5,
      pitch: 52,
      bearing: -45,
      viewMode: 'isometric',
      source: 'pinned'
    };

    const active = resolveActiveHomeViewState({
      mapCenter: { lat: 39.7292, lng: -121.838 }, // ~90m away
      mapPitch: 52,
      pinnedHomeView: pinned,
      userLocation: { lat: 39.74, lng: -121.85 }
    });
    assert.equal(active.active, true);
    assert.equal(active.anchor.source, 'pinned');

    // Disabled in 2D
    assert.equal(
      resolveActiveHomeViewState({ mapCenter: pinned, mapPitch: 0, pinnedHomeView: pinned }).active,
      false
    );
    // Disabled when a land is selected
    assert.equal(
      resolveActiveHomeViewState({
        mapCenter: pinned,
        mapPitch: 52,
        pinnedHomeView: pinned,
        selectedParcelId: 'GLAND-123'
      }).active,
      false
    );
    // Disabled when drawing or active drafts exist
    assert.equal(
      resolveActiveHomeViewState({
        mapCenter: pinned,
        mapPitch: 52,
        pinnedHomeView: pinned,
        drawMode: true
      }).active,
      false
    );
    assert.equal(
      resolveActiveHomeViewState({
        mapCenter: pinned,
        mapPitch: 52,
        pinnedHomeView: pinned,
        hasActiveDrafts: true
      }).active,
      false
    );
    // Disabled when panned far (> 360m) away from pinned, GPS, and initial
    assert.equal(
      resolveActiveHomeViewState({
        mapCenter: { lat: 39.74, lng: -121.84 }, // ~1.28km away
        mapPitch: 52,
        pinnedHomeView: pinned
      }).active,
      false
    );
  });

  test('5. computeHomeView4BlockOutlineState keeps thin outlines + labels across 4 blocks (340m) while leaving base fade intact', () => {
    assert.equal(CITY_BLOCK_METERS, 85);
    assert.equal(HOME_VIEW_THIN_OUTLINE_MAX_METERS, 340);
    assert.equal(HOME_VIEW_THIN_OUTLINE_FADE_OUT_METERS, 395);

    // Base compute3DLandDistanceFade stays untouched at 160m
    const baseAt160 = compute3DLandDistanceFade({ distanceMeters: 160, pitchDeg: 52 });
    assert.equal(baseAt160.landAlpha, 0);
    assert.equal(baseAt160.labelAlpha, 0);

    // Block 0..1 (<= 85m): full glowing outline
    const block1 = computeHomeView4BlockOutlineState({
      baseFade: compute3DLandDistanceFade({ distanceMeters: 50, pitchDeg: 52 }),
      homeDistanceMeters: 50,
      pitchDeg: 52,
      isHomeView: true
    });
    assert.equal(block1.isThinOutline, false);
    assert.equal(block1.within4Blocks, true);
    assert.equal(block1.outlineAlpha, 1);
    assert.equal(block1.labelAlpha, 1);
    assert.equal(block1.lineWidth, 1.8);

    // Blocks 1..4 (160m, 250m, 340m): crisp thin outline + visible label
    for (const d of [160, 250, 340]) {
      const base = compute3DLandDistanceFade({ distanceMeters: d, pitchDeg: 52 });
      const res = computeHomeView4BlockOutlineState({
        baseFade: base,
        homeDistanceMeters: d,
        pitchDeg: 52,
        isHomeView: true
      });
      assert.equal(res.within4Blocks, true, `expected within4Blocks at ${d}m`);
      assert.equal(res.isThinOutline, true, `expected thin outline at ${d}m`);
      assert.equal(res.lineWidth, HOME_VIEW_THIN_OUTLINE_LINE_WIDTH);
      assert.ok(
        res.outlineAlpha >= HOME_VIEW_THIN_OUTLINE_MIN_ALPHA - 1e-4 &&
          res.outlineAlpha <= HOME_VIEW_THIN_OUTLINE_MAX_ALPHA + 1e-4,
        `outlineAlpha ${res.outlineAlpha} out of range at ${d}m`
      );
      assert.ok(
        res.labelAlpha >= HOME_VIEW_THIN_OUTLINE_LABEL_MIN_ALPHA - 1e-4 &&
          res.labelAlpha <= HOME_VIEW_THIN_OUTLINE_LABEL_MAX_ALPHA + 1e-4,
        `labelAlpha ${res.labelAlpha} out of range at ${d}m`
      );
    }

    // Soft feather band (340m..395m)
    const feather = computeHomeView4BlockOutlineState({
      baseFade: { landAlpha: 0, labelAlpha: 0 },
      homeDistanceMeters: 365,
      pitchDeg: 52,
      isHomeView: true
    });
    assert.equal(feather.within4Blocks, false);
    assert.equal(feather.isThinOutline, true);
    assert.ok(feather.outlineAlpha > 0 && feather.outlineAlpha < HOME_VIEW_THIN_OUTLINE_MIN_ALPHA);
    assert.ok(feather.labelAlpha > 0 && feather.labelAlpha < HOME_VIEW_THIN_OUTLINE_LABEL_MIN_ALPHA);

    // Past 395m returns base 0
    const far = computeHomeView4BlockOutlineState({
      baseFade: { landAlpha: 0, labelAlpha: 0 },
      homeDistanceMeters: 420,
      pitchDeg: 52,
      isHomeView: true
    });
    assert.equal(far.within4Blocks, false);
    assert.equal(far.isThinOutline, false);
    assert.equal(far.outlineAlpha, 0);
    assert.equal(far.labelAlpha, 0);

    // Disabled when not in Home view, selected, or flat 2D
    const offHome = computeHomeView4BlockOutlineState({
      baseFade: baseAt160,
      homeDistanceMeters: 160,
      pitchDeg: 52,
      isHomeView: false
    });
    assert.equal(offHome.outlineAlpha, 0);
    assert.equal(offHome.labelAlpha, 0);
    assert.equal(offHome.isThinOutline, false);

    const flat2d = computeHomeView4BlockOutlineState({
      baseFade: baseAt160,
      homeDistanceMeters: 160,
      pitchDeg: 0,
      isHomeView: true
    });
    assert.equal(flat2d.isThinOutline, false);
  });

  test('6. MapView3D renders icon-only square Home & Pin Home controls and wires click callbacks', async () => {
    const { default: MapView3D } = await loadJsxModule('client/src/components/MapView3D.jsx');
    let goHomeCalls = 0;
    let pinHomeCalls = 0;

    const parcelA = {
      parcelId: 'GLAND-A1',
      customName: 'HANDS Land',
      centerLat: 39.7285,
      centerLng: -121.8375,
      volume: {
        centerLat: 39.7285,
        centerLng: -121.8375,
        widthMeters: 20,
        depthMeters: 20,
        heightMeters: 12,
        rotationDeg: 0
      }
    };
    const pinned = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.5,
      pitch: 52,
      bearing: -45,
      viewMode: 'isometric',
      source: 'pinned'
    };

    const view = RTL.render(
      React.createElement(MapView3D, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        pinnedHomeView: pinned,
        onGoHome: () => {
          goHomeCalls += 1;
        },
        onPinHomeView: () => {
          pinHomeCalls += 1;
        }
      })
    );

    const stage = view.container.querySelector('.map3d-stage');
    assert.equal(stage?.getAttribute('data-has-pinned-home'), 'true');

    const homeBtn = view.getByTestId('map3d-home-btn');
    const pinBtn = view.getByTestId('map3d-pin-home-btn');
    const meBtn = view.getByTestId('map3d-me-btn');

    for (const btn of [homeBtn, pinBtn, meBtn]) {
      assert.ok(btn.className.includes('is-square-icon'));
      assert.equal((btn.textContent || '').trim(), '');
    }
    assert.ok(homeBtn.className.includes('is-home-pinned'));
    assert.ok(pinBtn.className.includes('is-home-pinned'));
    assert.equal(pinBtn.getAttribute('aria-pressed'), 'true');

    RTL.fireEvent.click(homeBtn);
    RTL.fireEvent.click(pinBtn);
    assert.equal(goHomeCalls, 1);
    assert.equal(pinHomeCalls, 1);
    view.unmount();

    // Without onPinHomeView, map3d-pin-home-btn is omitted and data-has-pinned-home is false
    const plainView = RTL.render(
      React.createElement(MapView3D, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 }
      })
    );
    assert.equal(
      plainView.container.querySelector('.map3d-stage')?.getAttribute('data-has-pinned-home'),
      'false'
    );
    assert.equal(plainView.queryByTestId('map3d-pin-home-btn'), null);
    assert.ok(plainView.getByTestId('map3d-home-btn'));
    plainView.unmount();
  });

  test('7. Source & CSS invariants preserve layout contracts, viewMode race guard, pitch sync, and mobile parity', () => {
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // Desktop brand Home button stays inside .brand wrapper before live ticker
    assert.match(
      desktopSrc,
      /<div className="brand">\s*<button[\s\S]*?data-testid="desktop-home-btn"[\s\S]*?onClick=\{handleGoHome\}[\s\S]*?<BrandLogo[\s\S]*?<\/button>\s*<\/div>\s*<DesktopLiveActivityTicker/
    );
    assert.match(desktopSrc, /skipViewModeEase:\s*viewModeWillChange/);

    // MapView3D guards viewMode ease without swallowing future manual switches
    assert.match(map3dSrc, /suppressNextViewModeEaseRef/);
    assert.match(map3dSrc, /lastSyncedViewModeRef/);
    assert.match(map3dSrc, /currentViewModeRef/);
    assert.match(map3dSrc, /const maxOverlapLabels = isWithin4BlocksPin && homeViewState\.active \? 18 : 6;/);
    assert.match(map3dSrc, /owned-lands-floor-outline[\s\S]*0\.92 \* otherAlphaScale/);
    assert.match(
      map3dSrc,
      /\['coalesce',\s*\['feature-state',\s*'outlineAlpha'\],\s*\['feature-state',\s*'fadeAlpha'\],\s*1\]/
    );
    assert.match(
      map3dSrc,
      /onViewportChangeRef\.current\?\.\(\{\s*lat,\s*lng,\s*zoom:\s*z,\s*pitch,\s*bearing\s*\}\)/
    );
    assert.match(
      map3dSrc,
      /onViewportChangeRef\.current\?\.\(\{\s*lat,\s*lng,\s*zoom:\s*z,\s*pitch,\s*bearing,\s*userInitiated:\s*wasUserInitiated\s*\}\)/
    );

    // MobileIsometricMap mirrors 4-block thin outlines & floor feature-state
    assert.match(mobileSrc, /computeHomeView4BlockOutlineState/);
    assert.match(mobileSrc, /resolveActiveHomeViewState/);
    assert.match(
      mobileSrc,
      /mobile-iso-lands-floor-outline[\s\S]*\['feature-state',\s*'isThinOutline'\][\s\S]*\['feature-state',\s*'outlineAlpha'\]/
    );

    // CSS preserves desktop-nav-brand-mark contract and adds new styles
    assert.match(css, /\.desktop-nav\s+\.desktop-nav-brand-mark\s*\{[^}]*height:\s*40px;[^}]*width:\s*40px;/);
    assert.match(css, /\.desktop-nav\s+\.desktop-brand-home-btn\s*\{/);
    assert.match(css, /\.map3d-floating-toolbar\s+\.btn\.is-home-pinned\s*\{/);
    assert.match(css, /\.map3d-floating-toolbar\s+\.btn\.is-at-pinned-home\s*\{/);
    assert.match(css, /\.map3d-owned-action-pin\.is-thin-outline\s+\.map3d-land-label-pill\s*\{/);
    assert.match(css, /\.map-recenter-fab\.is-home-pinned\s*\{/);
    assert.match(css, /\.map-recenter-fab\.is-at-pinned-home\s*\{/);
  });

  test('8. reconcilePinnedHomeViewWithUser syncs cloud pins, propagates cross-device unpins, and isolates shared browsers', () => {
    const storage = createMemoryStorage();
    const remotePin = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.7,
      pitch: 53,
      bearing: -42,
      viewMode: 'isometric',
      source: 'pinned',
      pinnedAt: '2026-12-08T12:00:00.000Z'
    };

    // New device with empty localStorage hydrates from server
    const hydrated = reconcilePinnedHomeViewWithUser(
      { id: 'usr_a', pinnedHomeView: remotePin },
      { storage }
    );
    assert.equal(hydrated.hydratedFromServer, true);
    assert.equal(hydrated.shouldUploadLocal, false);
    assert.equal(hydrated.view.lat, 39.7285);
    assert.equal(loadPinnedHomeView({ userId: 'usr_a', storage }).lat, 39.7285);

    // Unpinned on another device (server returns null, local is already synced) -> clears local cache
    const unpinned = reconcilePinnedHomeViewWithUser(
      { id: 'usr_a', pinnedHomeView: null },
      { storage }
    );
    assert.equal(unpinned.view, null);
    assert.equal(unpinned.shouldUploadLocal, false);
    assert.equal(loadPinnedHomeView({ userId: 'usr_a', storage }), null);

    // Anonymous/pre-login pin (pendingSync, no ownerUserId) uploads when user signs in
    savePinnedHomeView(
      { lat: 37.7749, lng: -122.4194, zoom: 16.4, pitch: 50, bearing: -35, viewMode: '3d' },
      { storage, pendingSync: true }
    );
    const uploadPreLogin = reconcilePinnedHomeViewWithUser(
      { id: 'usr_a', pinnedHomeView: null },
      { storage }
    );
    assert.equal(uploadPreLogin.shouldUploadLocal, true);
    assert.equal(uploadPreLogin.view.lat, 37.7749);

    // Shared-browser isolation: User A's offline pendingSync pin MUST NEVER upload to User B
    storage.clear();
    cachePinnedHomeView(
      {
        lat: 39.7285,
        lng: -121.8375,
        zoom: 16.5,
        pitch: 52,
        bearing: -45,
        viewMode: 'isometric',
        pinnedAt: '2026-12-08T18:00:00.000Z'
      },
      { userId: 'usr_a', storage, pendingSync: true }
    );
    const userBSignIn = reconcilePinnedHomeViewWithUser(
      { id: 'usr_b', pinnedHomeView: null },
      { storage }
    );
    assert.equal(userBSignIn.shouldUploadLocal, false);
    assert.equal(userBSignIn.view, null);

    // Same user with newer offline pendingSync pin wins over older remote pin
    cachePinnedHomeView(
      {
        lat: 34.0522,
        lng: -118.2437,
        zoom: 16.9,
        pitch: 55,
        bearing: 15,
        viewMode: '3d',
        pinnedAt: '2026-12-08T20:00:00.000Z'
      },
      { userId: 'usr_a', storage, pendingSync: true }
    );
    const newerLocal = reconcilePinnedHomeViewWithUser(
      { id: 'usr_a', pinnedHomeView: remotePin },
      { storage }
    );
    assert.equal(newerLocal.shouldUploadLocal, true);
    assert.equal(newerLocal.view.lat, 34.0522);

    // pickNewerPinnedHomeView prefers remote on exact timestamp ties
    const tied = pickNewerPinnedHomeView(
      { ...remotePin, lat: 40.0 },
      { ...remotePin, lat: 39.7285 }
    );
    assert.equal(tied.lat, 39.7285);
  });

  test('9. Shared serialize/parse helpers and updateUserPinnedHomeView handle validation and missing-column rolling deploys', async () => {
    assert.equal(serializePinnedHomeView(null).json, '');
    assert.equal(serializePinnedHomeView({ lat: 0, lng: 0 }).ok, false);
    assert.equal(serializePinnedHomeView('not-an-object').ok, false);
    assert.equal(parseStoredPinnedHomeView('x'.repeat(600)), null);
    assert.equal(parseStoredPinnedHomeView('{bad'), null);

    const encoded = serializePinnedHomeView({
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.5,
      pitch: 52,
      bearing: -45,
      viewMode: 'isometric'
    });
    assert.equal(encoded.ok, true);
    assert.equal(parseStoredPinnedHomeView(encoded.json).lat, 39.7285);

    // Missing column in SQLite (`no such column`) or D1 (`has no column named`) degrades gracefully with synced: false
    for (const errMsg of [
      'SQLITE_ERROR: no such column: pinned_home_view_json',
      'D1_ERROR: table users has no column named pinned_home_view_json: SQLITE_ERROR'
    ]) {
      const mockDb = {
        get: async () => ({ id: 'u1', username: 'alice' }),
        run: async () => {
          throw new Error(errMsg);
        }
      };
      const res = await updateUserPinnedHomeView(mockDb, {
        user: { id: 'u1' },
        pinnedHomeView: { lat: 39.7285, lng: -121.8375, zoom: 16.5, pitch: 52, bearing: -45 }
      });
      assert.equal(res.synced, false);
      assert.equal(res.pinnedHomeView.lat, 39.7285);
    }

    // updateUserProfile allows updating pinnedHomeView before username onboarding
    let savedJson = '';
    const profileDb = {
      get: async () => ({
        id: 'u2',
        username: '',
        bio: '',
        avatar_image: '',
        header_image: '',
        profile_public: 1,
        show_agent_names: 0,
        user_number: 7,
        pinned_home_view_json: savedJson
      }),
      run: async (sql, params) => {
        if (sql.includes('pinned_home_view_json = ?')) {
          savedJson = params[0];
        }
      }
    };
    const updatedRow = await updateUserProfile(profileDb, {
      user: { id: 'u2' },
      pinnedHomeView: { lat: 39.7285, lng: -121.8375, zoom: 16.8, pitch: 51, bearing: -40 }
    });
    assert.equal(parseStoredPinnedHomeView(updatedRow.pinned_home_view_json).zoom, 16.8);
  });

  test('10. Express /api/profile/home-view syncs privately per user and NEVER leaks on public /api/profiles/:handle', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-home-view-api-'));
    const prevDb = process.env.GRAFFILAND_DB_PATH;
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'test.sqlite');

    const { getDb } = await import('../server/db.mjs');
    const { issueSessionToken } = await import('../server/services/auth.mjs');
    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer();
    const db = getDb();

    const nowIso = new Date().toISOString();
    const userId = 'u-home-sync-1';
    db.prepare(
      `INSERT OR REPLACE INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)`
    ).run(
      userId,
      'homesync@spray.land',
      'Home Sync',
      'homesyncer',
      '0x1111111111111111111111111111111111111111',
      '{}',
      nowIso,
      nowIso
    );
    const token = issueSessionToken({
      id: userId,
      email: 'homesync@spray.land',
      wallet_address: '0x1111111111111111111111111111111111111111'
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    try {
      // Unauthenticated -> 401
      const unauth = await fetch(`${baseUrl}/api/profile/home-view`);
      assert.equal(unauth.status, 401);

      const authHeaders = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      };

      // Initially null
      const initialGet = await fetch(`${baseUrl}/api/profile/home-view`, { headers: authHeaders });
      assert.equal(initialGet.status, 200);
      assert.equal((await initialGet.json()).pinnedHomeView, null);

      // PUT saves pin & returns sanitized user with pinnedHomeView
      const putRes = await fetch(`${baseUrl}/api/profile/home-view`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          pinnedHomeView: {
            lat: 39.728512,
            lng: -121.837489,
            zoom: 16.65,
            pitch: 53.5,
            bearing: -42.2,
            viewMode: 'isometric'
          }
        })
      });
      assert.equal(putRes.status, 200);
      const putData = await putRes.json();
      assert.equal(putData.synced, true);
      assert.equal(putData.pinnedHomeView.lat, 39.728512);
      assert.equal(putData.pinnedHomeView.pitch, 53.5);
      assert.equal(putData.user.pinnedHomeView.lng, -121.837489);

      // GET /api/auth/me exposes private pinnedHomeView to owner
      const meRes = await fetch(`${baseUrl}/api/auth/me`, { headers: authHeaders });
      assert.equal(meRes.status, 200);
      const meData = await meRes.json();
      assert.equal(meData.user.pinnedHomeView.zoom, 16.65);

      // Invalid coords rejected with 400
      const badRes = await fetch(`${baseUrl}/api/profile/home-view`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ pinnedHomeView: { lat: 0, lng: 0, zoom: 16 } })
      });
      assert.equal(badRes.status, 400);

      // Public profile MUST NEVER expose pinned Home coordinates
      const pubRes = await fetch(`${baseUrl}/api/profiles/homesyncer`);
      assert.equal(pubRes.status, 200);
      const pubText = await pubRes.text();
      assert.equal(pubText.includes('pinnedHomeView'), false);
      assert.equal(pubText.includes('pinned_home_view_json'), false);
      assert.equal(pubText.includes('39.728512'), false);
      assert.equal(pubText.includes('-121.837489'), false);

      // DELETE clears pin
      const delRes = await fetch(`${baseUrl}/api/profile/home-view`, {
        method: 'DELETE',
        headers: authHeaders
      });
      assert.equal(delRes.status, 200);
      const delData = await delRes.json();
      assert.equal(delData.pinnedHomeView, null);
      assert.equal(delData.user.pinnedHomeView, null);

      const afterDel = await fetch(`${baseUrl}/api/profile/home-view`, { headers: authHeaders });
      assert.equal((await afterDel.json()).pinnedHomeView, null);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (prevDb === undefined) delete process.env.GRAFFILAND_DB_PATH;
      else process.env.GRAFFILAND_DB_PATH = prevDb;
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows SQLite handle may remain open across shared singleton
      }
    }
  });

  test('11. MobileIsometricMap renders icon-only square Home & Pin Home FABs, respects showcaseMode/hideFloatingButtons, and Worker + D1 migration 0028 stay in sync', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );
    let goHomeCalls = 0;
    let pinHomeCalls = 0;
    const parcelA = {
      parcelId: 'GLAND-M1',
      customName: 'HANDS Land',
      centerLat: 39.7285,
      centerLng: -121.8375,
      volume: {
        centerLat: 39.7285,
        centerLng: -121.8375,
        widthMeters: 20,
        depthMeters: 20,
        heightMeters: 12,
        rotationDeg: 0
      }
    };
    const pinned = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.5,
      pitch: 52,
      bearing: -45,
      viewMode: '3d',
      source: 'pinned'
    };

    const view = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        pinnedHomeView: pinned,
        onGoHome: () => {
          goHomeCalls += 1;
        },
        onPinHomeView: () => {
          pinHomeCalls += 1;
        },
        onToggle2D: () => {}
      })
    );
    assert.equal(view.getByTestId('mobile-iso-3d-map').getAttribute('data-has-pinned-home'), 'true');
    const homeBtn = view.getByTestId('mobile-map-home-btn');
    const pinBtn = view.getByTestId('mobile-map-pin-home-btn');
    const meBtn = view.getByTestId('mobile-map-me-btn');
    for (const btn of [homeBtn, pinBtn, meBtn]) {
      assert.ok(btn.className.includes('map-recenter-fab'));
      assert.ok(btn.className.includes('is-square-icon'));
      assert.equal((btn.textContent || '').trim(), '');
    }
    assert.ok(homeBtn.className.includes('is-home-pinned'));
    assert.ok(pinBtn.className.includes('is-home-pinned'));
    assert.equal(pinBtn.getAttribute('aria-pressed'), 'true');

    RTL.fireEvent.click(homeBtn);
    RTL.fireEvent.click(pinBtn);
    assert.equal(goHomeCalls, 1);
    assert.equal(pinHomeCalls, 1);
    view.unmount();

    // Hidden in showcaseMode and hideFloatingButtons
    const showcaseView = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        showcaseMode: true,
        pinnedHomeView: pinned,
        onGoHome: () => {},
        onPinHomeView: () => {}
      })
    );
    assert.equal(showcaseView.queryByTestId('mobile-map-home-btn'), null);
    assert.equal(showcaseView.queryByTestId('mobile-map-pin-home-btn'), null);
    showcaseView.unmount();

    const hiddenBtnsView = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        hideFloatingButtons: true,
        onGoHome: () => {},
        onPinHomeView: () => {}
      })
    );
    assert.equal(hiddenBtnsView.queryByTestId('mobile-map-home-btn'), null);
    assert.equal(hiddenBtnsView.queryByTestId('mobile-map-pin-home-btn'), null);
    hiddenBtnsView.unmount();

    // Migration 0028, schemas, cd-canary.yml, Worker route, and MobileMapSheet parity
    const migrationSql = fs.readFileSync(
      path.join(ROOT, 'worker/migrations/0028_user_pinned_home_view.sql'),
      'utf8'
    );
    const workerSchema = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
    const serverDb = fs.readFileSync(path.join(ROOT, 'server/db.mjs'), 'utf8');
    const cdCanary = fs.readFileSync(path.join(ROOT, '.github/workflows/cd-canary.yml'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    const mobileSheetSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileMapSheet.jsx'),
      'utf8'
    );

    assert.match(migrationSql, /ALTER TABLE users ADD COLUMN pinned_home_view_json TEXT NOT NULL DEFAULT '';/);
    assert.match(workerSchema, /pinned_home_view_json TEXT NOT NULL DEFAULT ''/);
    assert.match(serverDb, /ALTER TABLE users ADD COLUMN pinned_home_view_json TEXT NOT NULL DEFAULT ''/);
    assert.match(
      cdCanary,
      /run_d1_alter_cmd "ALTER TABLE users ADD COLUMN pinned_home_view_json TEXT NOT NULL DEFAULT '';"/
    );
    assert.match(workerSrc, /pathname === '\/api\/profile\/home-view'/);
    assert.match(workerSrc, /request\.method === 'PUT' \|\| request\.method === 'PATCH'/);
    assert.match(workerSrc, /request\.method === 'DELETE'/);
    assert.match(workerSrc, /pinnedHomeView:\s*parseStoredPinnedHomeView\(row\.pinned_home_view_json\)/);
    assert.match(mobileSheetSrc, /onGoHome=\{handleMobileGoHome\}/);
    assert.match(mobileSheetSrc, /onPinHomeView=\{handleMobilePinHomeView\}/);
    assert.match(
      mobileSheetSrc,
      /<MapView[\s\S]*?pinnedHomeView=\{pinnedHomeView\}[\s\S]*?onGoHome=\{handleMobileGoHome\}[\s\S]*?onPinHomeView=\{handleMobilePinHomeView\}/
    );
    assert.match(mobileSheetSrc, /target\.viewMode === '2d' && mapDimensionMode !== '2d'/);
    assert.match(
      mobileSheetSrc,
      /\(target\.viewMode === '3d' \|\| target\.viewMode === 'isometric'\) &&\s*mapDimensionMode === '2d'/
    );
  });

  test('12. Compact 2D MapView renders icon-only square Home & Pin Home FABs, fires callbacks, and respects hideFloatingButtons', async () => {
    const { default: MapView } = await loadJsxModule('client/src/components/MapView.jsx');
    const goHomeTargets = [];
    let pinHomeCalls = 0;
    let clearSelCalls = 0;

    const parcelA = {
      parcelId: 'GLAND-2D1',
      customName: 'HANDS Land',
      centerLat: 39.7285,
      centerLng: -121.8375,
      volume: {
        centerLat: 39.7285,
        centerLng: -121.8375,
        widthMeters: 20,
        depthMeters: 20,
        heightMeters: 12,
        rotationDeg: 0
      }
    };
    const pinned2d = {
      lat: 39.7285,
      lng: -121.8375,
      zoom: 16.25,
      pitch: 0,
      bearing: 0,
      viewMode: '2d',
      source: 'pinned'
    };

    const view = RTL.render(
      React.createElement(MapView, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        compact: true,
        pinnedHomeView: pinned2d,
        onGoHome: (target) => {
          goHomeTargets.push(target);
          return true;
        },
        onPinHomeView: () => {
          pinHomeCalls += 1;
        },
        onClearSelectionForHome: () => {
          clearSelCalls += 1;
        },
        onToggle3D: () => {}
      })
    );

    const container = view.container.querySelector('.map-container');
    assert.equal(container?.getAttribute('data-map-mode'), '2d');
    assert.equal(container?.getAttribute('data-has-pinned-home'), 'true');

    const homeBtn = view.getByTestId('mobile-map-home-btn');
    const pinBtn = view.getByTestId('mobile-map-pin-home-btn');
    const meBtn = view.getByTestId('mobile-map-me-btn');
    for (const btn of [homeBtn, pinBtn, meBtn]) {
      assert.ok(btn.className.includes('map-recenter-fab'));
      assert.ok(btn.className.includes('is-square-icon'));
      assert.equal((btn.textContent || '').trim(), '');
    }
    assert.ok(homeBtn.className.includes('is-home-pinned'));
    assert.ok(pinBtn.className.includes('is-home-pinned'));
    assert.equal(pinBtn.getAttribute('aria-pressed'), 'true');

    RTL.fireEvent.click(homeBtn);
    RTL.fireEvent.click(pinBtn);
    assert.equal(goHomeTargets.length, 1);
    assert.equal(goHomeTargets[0].source, 'pinned');
    assert.equal(goHomeTargets[0].viewMode, '2d');
    assert.equal(goHomeTargets[0].lat, 39.7285);
    assert.equal(clearSelCalls, 1);
    assert.equal(pinHomeCalls, 1);
    view.unmount();

    // Hidden when hideFloatingButtons is true
    const hiddenView = RTL.render(
      React.createElement(MapView, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        compact: true,
        hideFloatingButtons: true,
        pinnedHomeView: pinned2d,
        onGoHome: () => {},
        onPinHomeView: () => {}
      })
    );
    assert.equal(hiddenView.queryByTestId('mobile-map-home-btn'), null);
    assert.equal(hiddenView.queryByTestId('mobile-map-pin-home-btn'), null);
    hiddenView.unmount();

    // Without onPinHomeView, mobile-map-pin-home-btn is omitted
    const plainView = RTL.render(
      React.createElement(MapView, {
        parcels: [parcelA],
        sculptures: [],
        userLocation: { lat: 39.7285, lng: -121.8375 },
        compact: true
      })
    );
    assert.equal(
      plainView.container.querySelector('.map-container')?.getAttribute('data-has-pinned-home'),
      'false'
    );
    assert.equal(plainView.queryByTestId('mobile-map-pin-home-btn'), null);
    assert.ok(plainView.getByTestId('mobile-map-home-btn'));
    plainView.unmount();
  });
});
