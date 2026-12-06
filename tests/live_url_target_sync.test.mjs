import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  buildSelectionUrlAndTitle,
  DEFAULT_APP_TITLE,
  normalizeBaseAppPathname,
  resolveDesktopUrlState,
  resolveMobileUrlState
} from '../client/src/utils/appUrlSync.js';
import { createInAppHistoryController } from '../client/src/utils/inAppHistory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createCanvas2dStub() {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return new Proxy(
    {
      measureText: (t) => ({ width: String(t || '').length * 7 }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) })
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return noop;
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      }
    }
  );
}

describe('Live Browser URL Sync for Targeted Lands & 3D Objects', () => {
  let dom;
  let RTL;
  let outTmpDir;
  const loadedModules = new Map();

  async function loadJsxModule(relPath) {
    if (loadedModules.has(relPath)) return loadedModules.get(relPath);
    const outFile = path.join(outTmpDir, `${relPath.replace(/[\\/]/g, '_')}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      outfile: outFile,
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      plugins: [
        {
          name: 'stub-css-and-assets',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-css'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onResolve({ filter: /\?url$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-url'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      define: {
        'import.meta.env.VITE_API_URL': JSON.stringify(''),
        'import.meta.env.DEV': 'false',
        'import.meta.env.PROD': 'true'
      }
    });
    const mod = await import(pathToFileURL(outFile).href);
    loadedModules.set(relPath, mod);
    return mod;
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.live-url-target-sync-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    dom.window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {}
    });
    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
      if (type === '2d') return createCanvas2dStub();
      return null;
    };
    RTL = await import('@testing-library/react');
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    try {
      dom?.window?.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  const drugdenParcel = {
    parcelId: 'GLAND-9R1652RD',
    customName: 'DRUGDEN',
    displayName: 'DRUGDEN',
    stewardStatus: 'awakened',
    hadHumanInteraction: true,
    centerLat: 39.7285,
    centerLng: -121.8375,
    sculptureCount: 2,
    volume: {
      parcelId: 'GLAND-9R1652RD',
      centerLat: 39.7285,
      centerLng: -121.8375,
      widthMeters: 22,
      depthMeters: 18,
      heightMeters: 16,
      baseAltitudeM: 0,
      rotationDeg: 0
    }
  };

  const twinPalmsParcel = {
    parcelId: 'GLAND-TWIN1',
    customName: 'Twin Palms',
    displayName: 'Twin Palms',
    stewardStatus: 'awakened',
    hadHumanInteraction: true,
    centerLat: 39.7295,
    centerLng: -121.8365,
    sculptureCount: 1,
    volume: {
      parcelId: 'GLAND-TWIN1',
      centerLat: 39.7295,
      centerLng: -121.8365,
      widthMeters: 10,
      depthMeters: 8,
      heightMeters: 8,
      baseAltitudeM: 0,
      rotationDeg: 0
    }
  };

  const treeSculpture = {
    id: 'sc-xmas-tree',
    title: 'Christmas Tree',
    parcelId: 'GLAND-9R1652RD',
    parcelName: 'DRUGDEN',
    lat: 39.7285,
    lng: -121.8375,
    modelType: 'voxel',
    voxelCount: 320,
    voxels: [[0, 0, 0, '#00ff88']]
  };

  const bunnySculpture = {
    id: 'sc-santa-bunny',
    title: 'Santa Bunny',
    parcelId: 'GLAND-9R1652RD',
    parcelName: 'DRUGDEN',
    lat: 39.72851,
    lng: -121.83751,
    modelType: 'voxel',
    voxelCount: 180,
    voxels: [[0, 0, 0, '#ff4da6']]
  };

  test('1. Pure appUrlSync builds clean Land & Object URLs, handles PlotVisitView object targeting, MobileMapSheet targeting, renames, and deep-link hold', () => {
    // Normalizing /share/land/... and /share/sculpture/... paths back to /
    assert.equal(normalizeBaseAppPathname('/share/land/GLAND-9R1652RD'), '/');
    assert.equal(normalizeBaseAppPathname('/share/sculpture/sc-xmas-tree'), '/');
    assert.equal(normalizeBaseAppPathname('/app/share/land/GLAND-9R1652RD'), '/app/');

    // Targeting a land builds ?parcel=...&slug=... (preserving unrelated query params)
    const landState = buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: drugdenParcel,
      parcelId: drugdenParcel.parcelId,
      currentSearch: '?utm_source=x',
      currentPathname: '/'
    });
    assert.equal(landState.url, '/?utm_source=x&parcel=GLAND-9R1652RD&slug=drugden');
    assert.equal(landState.title, 'DRUGDEN · SPRAY.LAND');

    // Targeting an object builds ?sculpture=...&parcel=...&slug=...
    const objState = buildSelectionUrlAndTitle({
      kind: 'sculpture',
      sculpture: treeSculpture,
      parcel: drugdenParcel,
      currentSearch: '?parcel=GLAND-TWIN1&slug=twin-palms',
      currentPathname: '/'
    });
    assert.equal(objState.url, '/?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden');
    assert.equal(objState.title, 'Christmas Tree · DRUGDEN · SPRAY.LAND');

    // Pending preview object never puts a synthetic pending ID into the URL — falls back to parent land
    const pendingState = buildSelectionUrlAndTitle({
      kind: 'sculpture',
      sculpture: { id: 'pending-req-99', isPendingPreview: true, parcelId: 'GLAND-9R1652RD' },
      parcel: drugdenParcel
    });
    assert.equal(pendingState.url, '/?parcel=GLAND-9R1652RD&slug=drugden');

    // Preserves ?land=... when already on a ?land= deep link for the same parcel (e.g. live rename)
    const renamedLandLink = buildSelectionUrlAndTitle({
      kind: 'land',
      parcel: { parcelId: 'GLAND-9Q8ZNB7Z', customName: 'Renamed Oasis' },
      currentSearch: '?land=GLAND-9Q8ZNB7Z'
    });
    assert.equal(renamedLandLink.url, '/?land=GLAND-9Q8ZNB7Z&slug=renamed-oasis');

    // Desktop: loading deep link holds URL untouched
    assert.equal(
      resolveDesktopUrlState({
        deepSculptureLoading: true,
        currentSearch: '?sculpture=sc-xmas-tree'
      }).url,
      null
    );

    // Desktop: PlotVisitView targeting Land vs targeting Object inside PlotVisitView
    const plotLandUrl = resolveDesktopUrlState({
      visitedParcel: { loading: false, parcel: drugdenParcel, sculptures: [treeSculpture] },
      plotActiveTarget: { kind: 'land', parcel: drugdenParcel, sculpture: null },
      parcels: [drugdenParcel]
    });
    assert.equal(plotLandUrl.url, '/?parcel=GLAND-9R1652RD&slug=drugden');

    const plotObjUrl = resolveDesktopUrlState({
      visitedParcel: { loading: false, parcel: drugdenParcel, sculptures: [treeSculpture] },
      plotActiveTarget: { kind: 'artwork', parcel: drugdenParcel, sculpture: treeSculpture },
      parcels: [drugdenParcel]
    });
    assert.equal(plotObjUrl.url, '/?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden');

    // Desktop: targeting a Land on the world map (selectedLandParcelId)
    const desktopMapLandUrl = resolveDesktopUrlState({
      selectedLandParcelId: 'GLAND-9R1652RD',
      parcels: [drugdenParcel]
    });
    assert.equal(desktopMapLandUrl.url, '/?parcel=GLAND-9R1652RD&slug=drugden');

    // Mobile: MobileMapSheet targeting a Land updates URL; closing returns to root
    const mobileMapLandUrl = resolveMobileUrlState({
      mapOpen: true,
      activeMapLand: twinPalmsParcel,
      mapParcels: [twinPalmsParcel, drugdenParcel]
    });
    assert.equal(mobileMapLandUrl.url, '/?parcel=GLAND-TWIN1&slug=twin-palms');

    const mobileIdleUrl = resolveMobileUrlState({ mapOpen: false });
    assert.equal(mobileIdleUrl.url, '/');
    assert.equal(mobileIdleUrl.title, DEFAULT_APP_TITLE);

    // Mobile: AR targeted object updates URL to object link
    const mobileArObjUrl = resolveMobileUrlState({
      isInteractingWithLand: true,
      activeArLand: drugdenParcel,
      arTargetedSculpture: { sculpture: bunnySculpture },
      mapParcels: [drugdenParcel]
    });
    assert.equal(mobileArObjUrl.url, '/?sculpture=sc-santa-bunny&parcel=GLAND-9R1652RD&slug=drugden');
  });

  test('2. createInAppHistoryController updates browser URL live on forward nav, in-place target switch, and Back restoration', () => {
    dom.window.history.replaceState({}, '', '/');
    let steppedBack = false;
    const ctrl = createInAppHistoryController({
      win: dom.window,
      initialViewKey: 'desktop-map',
      initialUrl: '/',
      initialTitle: DEFAULT_APP_TITLE,
      onBackStep: () => {
        steppedBack = true;
        return true;
      }
    });

    ctrl.syncViewKey('plot:GLAND-9R1652RD', {
      url: '/?parcel=GLAND-9R1652RD&slug=drugden',
      title: 'DRUGDEN · SPRAY.LAND'
    });
    assert.equal(dom.window.location.search, '?parcel=GLAND-9R1652RD&slug=drugden');
    assert.equal(dom.window.document.title, 'DRUGDEN · SPRAY.LAND');

    // In-place target switch within PlotVisitView (same view key, new object URL) uses replaceState cleanly
    ctrl.syncViewKey('plot:GLAND-9R1652RD', {
      url: '/?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden',
      title: 'Christmas Tree · DRUGDEN · SPRAY.LAND'
    });
    assert.equal(
      dom.window.location.search,
      '?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden'
    );
    assert.equal(dom.window.document.title, 'Christmas Tree · DRUGDEN · SPRAY.LAND');

    // Closing modal back to desktop-map restores root URL
    ctrl.syncViewKey('desktop-map', { url: '/', title: DEFAULT_APP_TITLE });
    assert.equal(dom.window.location.search, '');
    assert.equal(dom.window.document.title, DEFAULT_APP_TITLE);

    // Popstate triggers onBackStep cleanly
    dom.window.dispatchEvent(new dom.window.Event('popstate'));
    assert.equal(steppedBack, true);

    ctrl.destroy();
  });

  test('3. Standalone PlotVisitView updates browser URL live when targeting Land vs targeting 3D Objects', async () => {
    dom.window.history.replaceState({}, '', '/');
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/lands/')) {
        return {
          ok: true,
          json: async () => ({
            parcel: drugdenParcel,
            sculptures: [treeSculpture, bunnySculpture]
          })
        };
      }
      if (u.includes('/api/sculptures/')) {
        return { ok: true, json: async () => ({ sculpture: treeSculpture }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };

    try {
      const { default: PlotVisitView } = await loadJsxModule(
        'client/src/components/PlotVisitView.jsx'
      );
      const view = RTL.render(
        React.createElement(PlotVisitView, {
          variant: 'desktop',
          parcel: drugdenParcel,
          sculptures: [treeSculpture, bunnySculpture],
          allParcels: [drugdenParcel, twinPalmsParcel],
          user: null,
          onClose: () => {}
        })
      );

      // Opening DRUGDEN from bare "/" immediately syncs the Land URL into the address bar!
      await RTL.waitFor(() => {
        assert.equal(dom.window.location.search, '?parcel=GLAND-9R1652RD&slug=drugden');
      });

      // Clicking "Christmas Tree" object chip in PlotVisitView updates the URL to the object link!
      const treeBtn = view
        .getAllByTestId('plot-artwork-label')
        .find((el) => /Christmas Tree/i.test(el.textContent || ''));
      assert.ok(treeBtn, 'Expected Christmas Tree artwork label button');
      RTL.fireEvent.click(treeBtn);
      await RTL.waitFor(() => {
        assert.equal(
          dom.window.location.search,
          '?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden'
        );
      });

      // Clicking "Santa Bunny" switches the URL to Santa Bunny's link!
      const bunnyBtn = view
        .getAllByTestId('plot-artwork-label')
        .find((el) => /Santa Bunny/i.test(el.textContent || ''));
      assert.ok(bunnyBtn, 'Expected Santa Bunny artwork label button');
      RTL.fireEvent.click(bunnyBtn);
      await RTL.waitFor(() => {
        assert.equal(
          dom.window.location.search,
          '?sculpture=sc-santa-bunny&parcel=GLAND-9R1652RD&slug=drugden'
        );
      });

      // Clicking "DRUGDEN" land chip switches the URL cleanly back to the Land link!
      const landChip = view.getByTestId('plot-tab-land');
      RTL.fireEvent.click(landChip);
      await RTL.waitFor(() => {
        assert.equal(dom.window.location.search, '?parcel=GLAND-9R1652RD&slug=drugden');
      });

      view.unmount();
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
    }
  });

  test('4. DesktopHub updates browser URL when targeting a Land, inspecting it in PlotVisitView, targeting an Object inside it, and returning to root', async () => {
    dom.window.history.replaceState({}, '', '/');
    localStorage.clear();
    localStorage.setItem('graffiland_first_visit_welcome_seen_v1', '1');

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/lands/GLAND-9R1652RD')) {
        return {
          ok: true,
          json: async () => ({ parcel: drugdenParcel, sculptures: [treeSculpture, bunnySculpture] })
        };
      }
      if (u.includes('/api/sculptures/sc-xmas-tree')) {
        return { ok: true, json: async () => ({ sculpture: treeSculpture }) };
      }
      if (u.includes('/api/sculptures')) {
        return {
          ok: true,
          json: async () => ({
            sculptures: [treeSculpture, bunnySculpture],
            parcels: [drugdenParcel, twinPalmsParcel]
          })
        };
      }
      if (u.includes('/api/lands/mine')) {
        return { ok: true, json: async () => ({ parcelCount: 0, parcels: [] }) };
      }
      if (u.includes('/api/parcels') || u.includes('/api/lands')) {
        return { ok: true, json: async () => ({ parcels: [drugdenParcel, twinPalmsParcel] }) };
      }
      if (u.includes('/api/marketplace/listings')) {
        return { ok: true, json: async () => ({ listings: [] }) };
      }
      if (u.includes('/api/agents/leaderboard')) {
        return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };

    try {
      const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
      const view = RTL.render(
        React.createElement(DesktopHub, {
          config: {},
          user: null,
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getAllByTestId('desktop-land-item').length >= 1);
      });

      // 1st click on DRUGDEN in sidebar targets the land -> URL reflects DRUGDEN immediately!
      const drugdenCard = view
        .getAllByTestId('desktop-land-item')
        .find((el) => el.getAttribute('data-parcel-id') === 'GLAND-9R1652RD');
      assert.ok(drugdenCard);
      RTL.fireEvent.click(drugdenCard);
      await RTL.waitFor(() => {
        assert.equal(dom.window.location.search, '?parcel=GLAND-9R1652RD&slug=drugden');
      });

      // 2nd click opens PlotVisitView -> URL remains DRUGDEN land link
      RTL.fireEvent.click(drugdenCard);
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('desktop-plot-visit-view'));
      });
      assert.equal(dom.window.location.search, '?parcel=GLAND-9R1652RD&slug=drugden');

      // Clicking "Christmas Tree" tab inside Desktop PlotVisitView updates URL to the object link!
      const plotEl = view.getByTestId('desktop-plot-visit-view');
      const treeTab = RTL.within(plotEl).getByRole('tab', { name: /Christmas Tree/i });
      RTL.fireEvent.click(treeTab);
      await RTL.waitFor(() => {
        assert.equal(
          dom.window.location.search,
          '?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden'
        );
      });

      // Clicking DRUGDEN tab inside Desktop PlotVisitView switches URL back to DRUGDEN land link!
      RTL.fireEvent.click(RTL.within(plotEl).getByTestId('plot-tab-land'));
      await RTL.waitFor(() => {
        assert.equal(dom.window.location.search, '?parcel=GLAND-9R1652RD&slug=drugden');
      });

      view.unmount();
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
      dom.window.history.replaceState({}, '', '/');
    }
  });

  test('5. Opening a copied object URL (?sculpture=...&parcel=...&slug=...) on DesktopHub loads the object directly without opening PlotVisitView underneath', async () => {
    dom.window.history.replaceState(
      {},
      '',
      '/?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden'
    );
    localStorage.clear();
    localStorage.setItem('graffiland_first_visit_welcome_seen_v1', '1');

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/sculptures/sc-xmas-tree')) {
        return { ok: true, json: async () => ({ sculpture: treeSculpture }) };
      }
      if (u.includes('/api/sculptures')) {
        return {
          ok: true,
          json: async () => ({
            sculptures: [treeSculpture],
            parcels: [drugdenParcel]
          })
        };
      }
      if (u.includes('/api/lands/mine')) {
        return { ok: true, json: async () => ({ parcelCount: 0, parcels: [] }) };
      }
      if (u.includes('/api/lands')) {
        return { ok: true, json: async () => ({ parcels: [drugdenParcel] }) };
      }
      if (u.includes('/api/marketplace/listings')) {
        return { ok: true, json: async () => ({ listings: [] }) };
      }
      if (u.includes('/api/agents/leaderboard')) {
        return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };

    try {
      const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
      const view = RTL.render(
        React.createElement(DesktopHub, {
          config: {},
          user: null,
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      // URL must stay intact while loading and after SculptureModal mounts, without opening PlotVisitView
      await RTL.waitFor(() => {
        assert.ok(view.container.textContent.includes('Christmas Tree'));
      });
      assert.equal(
        dom.window.location.search,
        '?sculpture=sc-xmas-tree&parcel=GLAND-9R1652RD&slug=drugden'
      );
      assert.equal(view.queryByTestId('desktop-plot-visit-view'), null);

      view.unmount();
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
      dom.window.history.replaceState({}, '', '/');
    }
  });

  test('6. MobileMapSheet reports focused land changes so MobileStudio syncs browser URL live when targeting lands on mobile', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );
    const focusedHistory = [];
    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        user: null,
        ownedParcelIds: [],
        config: {},
        location: { lat: 39.7285, lng: -121.8375 },
        areaFilterMode: 'all',
        setAreaFilterMode: () => {},
        mapLoading: false,
        loadPublicMapData: () => {},
        displayedMapSculptures: [treeSculpture],
        areaSculpturesSorted: [treeSculpture],
        mapParcels: [drugdenParcel, twinPalmsParcel],
        selectedParcelId: '',
        onSelectParcel: () => {},
        onSelectSculpture: () => {},
        onFocusedLandChange: (land) => {
          if (land?.parcelId) focusedHistory.push(land.parcelId);
        },
        onClose: () => {}
      })
    );

    // Initially focuses closest land (DRUGDEN)
    await RTL.waitFor(() => {
      assert.ok(focusedHistory.includes('GLAND-9R1652RD'));
    });

    // Clicking Twin Palms card updates focused land -> reports GLAND-TWIN1 for live URL sync!
    const twinCard = view
      .getAllByTestId('mobile-land-card')
      .find((el) => el.getAttribute('data-parcel-id') === 'GLAND-TWIN1');
    assert.ok(twinCard);
    const twinTrigger = twinCard.querySelector('[data-testid="land-title-target-trigger"]');
    RTL.fireEvent.click(twinTrigger);
    await RTL.waitFor(() => {
      assert.equal(focusedHistory[focusedHistory.length - 1], 'GLAND-TWIN1');
    });

    const syncedMobileUrl = resolveMobileUrlState({
      mapOpen: true,
      activeMapLand: twinPalmsParcel,
      mapParcels: [drugdenParcel, twinPalmsParcel]
    });
    assert.equal(syncedMobileUrl.url, '/?parcel=GLAND-TWIN1&slug=twin-palms');

    view.unmount();
    RTL.cleanup();
  });
});
