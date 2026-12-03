import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

import {
  DEFAULT_APP_TITLE,
  buildSelectionUrlAndTitle,
  normalizeBaseAppPathname,
  resolveDesktopUrlState,
  resolveMobileUrlState
} from '../client/src/utils/appUrlSync.js';
import { parseDirectLinkTarget } from '../client/src/utils/directLinkOnboarding.js';
import { createInAppHistoryController } from '../client/src/utils/inAppHistory.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

describe('Live URL / HTML Slug Sync on Selection', () => {
  test('1. buildSelectionUrlAndTitle formats canonical URLs, normalizes share paths, preserves unrelated query params, and tracks document titles', () => {
    assert.equal(normalizeBaseAppPathname('/share/land/GLAND-123456'), '/');
    assert.equal(normalizeBaseAppPathname('/share/sculpture/sc-99'), '/');
    assert.equal(normalizeBaseAppPathname('/p/twin-palms'), '/');
    assert.equal(normalizeBaseAppPathname('/graffiland/'), '/graffiland/');

    const focusedLand = buildSelectionUrlAndTitle({
      kind: 'land',
      parcelId: 'gland-aaaa11',
      parcel: { parcelId: 'GLAND-AAAA11', customName: 'Twin Palms' },
      focus: true,
      currentSearch: '?parcel=GLAND-OLD&slug=old-land&draft=d-7',
      currentPathname: '/share/land/old-land'
    });
    assert.equal(focusedLand.url, '/?draft=d-7&parcel=GLAND-AAAA11&slug=twin-palms&focus=1');
    assert.equal(focusedLand.title, 'Twin Palms · SPRAY.LAND');

    const visitedLand = buildSelectionUrlAndTitle({
      kind: 'land',
      parcelId: 'GLAND-BBBB22',
      parcel: { parcelId: 'GLAND-BBBB22', customName: 'Neon Alley' },
      focus: false,
      currentSearch: '?parcel=GLAND-AAAA11&slug=twin-palms&focus=1',
      currentPathname: '/'
    });
    assert.equal(visitedLand.url, '/?parcel=GLAND-BBBB22&slug=neon-alley');
    assert.equal(visitedLand.title, 'Neon Alley · SPRAY.LAND');

    const sculpture = buildSelectionUrlAndTitle({
      kind: 'sculpture',
      sculpture: { id: 'sc-42', title: 'Chrome Dragon', parcelId: 'GLAND-BBBB22' },
      parcel: { parcelId: 'GLAND-BBBB22', customName: 'Neon Alley' },
      currentSearch: '?parcel=GLAND-AAAA11&slug=twin-palms',
      currentPathname: '/'
    });
    assert.equal(sculpture.url, '/?sculpture=sc-42&parcel=GLAND-BBBB22&slug=neon-alley');
    assert.equal(sculpture.title, 'Chrome Dragon · Neon Alley · SPRAY.LAND');

    const profile = buildSelectionUrlAndTitle({
      kind: 'profile',
      profileHandle: '@bigdog',
      currentSearch: '?sculpture=sc-42&parcel=GLAND-BBBB22&slug=neon-alley',
      currentPathname: '/'
    });
    assert.equal(profile.url, '/?u=bigdog');
    assert.equal(profile.title, '@bigdog · SPRAY.LAND');

    const root = buildSelectionUrlAndTitle({
      kind: 'root',
      currentSearch: '?parcel=GLAND-BBBB22&slug=neon-alley&focus=1',
      currentPathname: '/'
    });
    assert.equal(root.url, '/');
    assert.equal(root.title, DEFAULT_APP_TITLE);

    const hold = buildSelectionUrlAndTitle({ kind: 'hold' });
    assert.equal(hold.url, null);
    assert.equal(hold.title, '');

    // parseDirectLinkTarget extracts focus=1 for map-focused lands
    const parsedFocused = parseDirectLinkTarget('?parcel=GLAND-AAAA11&slug=twin-palms&focus=1', '/');
    assert.equal(parsedFocused.kind, 'land');
    assert.equal(parsedFocused.parcelId, 'GLAND-AAAA11');
    assert.equal(parsedFocused.slug, 'twin-palms');
    assert.equal(parsedFocused.focus, true);

    const parsedVisit = parseDirectLinkTarget('?parcel=GLAND-AAAA11&slug=twin-palms', '/');
    assert.equal(parsedVisit.focus, false);
  });

  test('2. resolveDesktopUrlState & resolveMobileUrlState hold URL during deep-link loading, track priority, and update slugs live on rename', () => {
    // Hold while deep link is loading
    assert.equal(
      resolveDesktopUrlState({
        visitedParcel: { loading: true, parcel: null },
        currentSearch: '?parcel=GLAND-FIRST&slug=first-land'
      }).url,
      null
    );
    assert.equal(
      resolveMobileUrlState({
        deepSculptureLoading: true,
        currentSearch: '?sculpture=sc-99'
      }).url,
      null
    );

    // Desktop live rename updates slug from old-name -> sunset-plaza
    const renamed = resolveDesktopUrlState({
      visitedParcel: {
        loading: false,
        parcel: { parcelId: 'GLAND-RENAME', customName: 'Old Name' }
      },
      parcels: [{ parcelId: 'GLAND-RENAME', customName: 'Sunset Plaza' }],
      currentSearch: '?parcel=GLAND-RENAME&slug=old-name'
    });
    assert.equal(renamed.url, '/?parcel=GLAND-RENAME&slug=sunset-plaza');
    assert.equal(renamed.title, 'Sunset Plaza · SPRAY.LAND');

    // Mobile AR land interaction syncs land URL cleanly
    const mobileArLand = resolveMobileUrlState({
      isInteractingWithLand: true,
      activeArLand: { parcelId: 'GLAND-AR01', customName: 'Harbor Pier' },
      currentSearch: '?parcel=GLAND-OLD&slug=old-land'
    });
    assert.equal(mobileArLand.url, '/?parcel=GLAND-AR01&slug=harbor-pier');
    assert.equal(mobileArLand.title, 'Harbor Pier · SPRAY.LAND');
  });

  test('3. createInAppHistoryController updates URL & title on every selection change, replaces in-place on rename/close, and restores URL on Back', () => {
    const historyStack = [{ state: null, url: 'https://spray.land/?parcel=GLAND-FIRST&slug=first-land' }];
    let historyIdx = 0;
    const listeners = new Map();
    const fakeDoc = { title: DEFAULT_APP_TITLE };

    const updateFakeLocation = (rawUrl) => {
      const resolved = new URL(rawUrl, 'https://spray.land/');
      fakeWin.location.href = resolved.href;
      fakeWin.location.pathname = resolved.pathname;
      fakeWin.location.search = resolved.search;
    };

    const fakeWin = {
      document: fakeDoc,
      location: {
        href: 'https://spray.land/?parcel=GLAND-FIRST&slug=first-land',
        pathname: '/',
        search: '?parcel=GLAND-FIRST&slug=first-land'
      },
      history: {
        get state() {
          return historyStack[historyIdx]?.state ?? null;
        },
        replaceState(state, _title, url) {
          historyStack[historyIdx] = { state, url };
          if (url) updateFakeLocation(url);
        },
        pushState(state, _title, url) {
          historyStack.splice(historyIdx + 1);
          historyStack.push({ state, url });
          historyIdx = historyStack.length - 1;
          if (url) updateFakeLocation(url);
        }
      },
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      removeEventListener(type) {
        listeners.delete(type);
      }
    };

    let currentView = 'plot:GLAND-FIRST';
    const ctrl = createInAppHistoryController({
      win: fakeWin,
      initialViewKey: currentView,
      initialUrl: '/?parcel=GLAND-FIRST&slug=first-land',
      initialTitle: 'First Land · SPRAY.LAND',
      onBackStep: ({ previousKey }) => {
        if (previousKey) {
          currentView = previousKey;
          return true;
        }
        return false;
      }
    });

    try {
      assert.equal(fakeWin.location.search, '?parcel=GLAND-FIRST&slug=first-land');
      assert.equal(fakeDoc.title, 'First Land · SPRAY.LAND');

      // Select Second Land -> address bar MUST change from first-land to second-land!
      currentView = 'land:GLAND-SECOND';
      ctrl.syncViewKey(currentView, {
        url: '/?parcel=GLAND-SECOND&slug=second-land&focus=1',
        title: 'Second Land · SPRAY.LAND'
      });
      assert.equal(fakeWin.location.search, '?parcel=GLAND-SECOND&slug=second-land&focus=1');
      assert.equal(fakeDoc.title, 'Second Land · SPRAY.LAND');
      const depthBeforeRename = historyStack.length;

      // Rename Second Land in-place -> updates slug via replaceState WITHOUT adding a duplicate Back entry
      ctrl.syncViewKey(currentView, {
        url: '/?parcel=GLAND-SECOND&slug=second-land-renamed&focus=1',
        title: 'Second Land Renamed · SPRAY.LAND'
      });
      assert.equal(fakeWin.location.search, '?parcel=GLAND-SECOND&slug=second-land-renamed&focus=1');
      assert.equal(fakeDoc.title, 'Second Land Renamed · SPRAY.LAND');
      assert.equal(historyStack.length, depthBeforeRename, 'In-place slug rename must not push a duplicate Back entry');

      // Open Sculpture -> address bar updates to sculpture + parcel slug
      currentView = 'sculpture:sc-77';
      ctrl.syncViewKey(currentView, {
        url: '/?sculpture=sc-77&parcel=GLAND-SECOND&slug=second-land-renamed',
        title: 'Neon Cat · Second Land Renamed · SPRAY.LAND'
      });
      assert.equal(
        fakeWin.location.search,
        '?sculpture=sc-77&parcel=GLAND-SECOND&slug=second-land-renamed'
      );

      // Close Sculpture via UI X returning to Second Land -> address bar immediately updates back to Second Land!
      currentView = 'land:GLAND-SECOND';
      ctrl.syncViewKey(currentView, {
        url: '/?parcel=GLAND-SECOND&slug=second-land-renamed&focus=1',
        title: 'Second Land Renamed · SPRAY.LAND'
      });
      assert.equal(fakeWin.location.search, '?parcel=GLAND-SECOND&slug=second-land-renamed&focus=1');

      // Browser Back restores First Land URL cleanly
      historyIdx -= 1;
      updateFakeLocation(historyStack[historyIdx].url);
      listeners.get('popstate')?.({ state: historyStack[historyIdx].state });
      ctrl.syncViewKey(currentView, {
        url: '/?parcel=GLAND-FIRST&slug=first-land',
        title: 'First Land · SPRAY.LAND'
      });
      assert.equal(fakeWin.location.search, '?parcel=GLAND-FIRST&slug=first-land');
      assert.equal(fakeDoc.title, 'First Land · SPRAY.LAND');
    } finally {
      ctrl.destroy();
    }
  });

  describe('4. DesktopHub live URL slug sync & focus=1 reload behavior (JSDOM)', () => {
    let tmpBuildDir = '';
    let dom = null;
    let RTL = null;
    let DesktopHub = null;

    before(async () => {
      tmpBuildDir = fs.mkdtempSync(path.join(ROOT, '.tmp-slug-sync-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/?parcel=GLAND-FIRST1&slug=first-land&focus=1'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Node = dom.window.Node;
      globalThis.Element = dom.window.Element;
      globalThis.Event = dom.window.Event;
      globalThis.CustomEvent = dom.window.CustomEvent;
      globalThis.localStorage = dom.window.localStorage;
      globalThis.sessionStorage = dom.window.sessionStorage;
      Object.defineProperty(globalThis, 'navigator', {
        value: dom.window.navigator,
        configurable: true
      });
      globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      RTL = await import('@testing-library/react');

      const outFile = path.join(tmpBuildDir, 'DesktopHub.bundle.mjs');
      await esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/DesktopHub.jsx')],
        outfile: outFile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        jsx: 'automatic',
        packages: 'external',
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
        loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        define: { 'import.meta.env': '{}' }
      });
      DesktopHub = (await import(pathToFileURL(outFile).href)).default;
    });

    after(() => {
      try {
        RTL?.cleanup?.();
      } catch {
        // ignore
      }
      try {
        dom?.window?.close();
      } catch {
        // ignore
      }
      if (tmpBuildDir) {
        fs.rmSync(tmpBuildDir, { recursive: true, force: true });
      }
    });

    test('focus=1 reloads focused Land on map without popping PlotVisitView, and switching to a second Land updates window.location.search', async () => {
      const land1 = {
        parcelId: 'GLAND-FIRST1',
        customName: 'First Land',
        centerLat: 37.7749,
        centerLng: -122.4194,
        sculptureCount: 1,
        volume: { centerLat: 37.7749, centerLng: -122.4194, widthMeters: 30, depthMeters: 30, heightMeters: 20 }
      };
      const land2 = {
        parcelId: 'GLAND-SECOND',
        customName: 'Second Plaza',
        centerLat: 37.7755,
        centerLng: -122.4188,
        sculptureCount: 1,
        volume: { centerLat: 37.7755, centerLng: -122.4188, widthMeters: 30, depthMeters: 30, heightMeters: 20 }
      };

      const prevFetch = globalThis.fetch;
      globalThis.fetch = async (url) => {
        const s = String(url);
        if (s.includes('/api/lands/GLAND-FIRST1')) {
          return { ok: true, status: 200, json: async () => ({ parcel: land1, sculptures: [] }) };
        }
        if (s.includes('/api/lands/GLAND-SECOND')) {
          return { ok: true, status: 200, json: async () => ({ parcel: land2, sculptures: [] }) };
        }
        if (s.includes('/api/parcels')) {
          return { ok: true, status: 200, json: async () => ({ parcels: [land1, land2] }) };
        }
        if (s.includes('/api/sculptures')) {
          return { ok: true, status: 200, json: async () => ({ sculptures: [] }) };
        }
        if (s.includes('/api/marketplace')) {
          return { ok: true, status: 200, json: async () => ({ listings: [] }) };
        }
        if (s.includes('/api/activity')) {
          return { ok: true, status: 200, json: async () => ({ actions: [] }) };
        }
        if (s.includes('/api/agents/leaderboard')) {
          return { ok: true, status: 200, json: async () => ({ aiStewards: [], humanArtists: [] }) };
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      };

      const view = RTL.render(
        React.createElement(DesktopHub, {
          user: null,
          config: {},
          onUserChange: () => {}
        })
      );

      try {
        await RTL.waitFor(() => {
          assert.match(view.container.textContent || '', /Second Plaza/);
        });

        // With ?focus=1, PlotVisitView modal must NOT pop open on reload
        assert.equal(
          view.container.querySelector('[data-testid="plot-visit-modal"]'),
          null,
          'focus=1 should keep the Land focused on the 3D map without popping PlotVisitView'
        );
        assert.equal(
          globalThis.window.location.search,
          '?parcel=GLAND-FIRST1&slug=first-land&focus=1'
        );

        // Clicking Second Plaza in the sidebar immediately updates the URL slug to second-plaza!
        const landItems = Array.from(
          view.container.querySelectorAll('[data-testid="desktop-land-item"]')
        );
        const secondLandCard = landItems.find((el) =>
          (el.textContent || '').includes('Second Plaza')
        );
        assert.ok(secondLandCard, 'Expected Second Plaza card in sidebar');
        RTL.fireEvent.click(secondLandCard);

        await RTL.waitFor(() => {
          assert.equal(
            globalThis.window.location.search,
            '?parcel=GLAND-SECOND&slug=second-plaza&focus=1'
          );
        });
        assert.equal(globalThis.document.title, 'Second Plaza · SPRAY.LAND');

        // Clicking Visit/Inspect on Second Plaza transitions to canonical visit URL (without focus=1)
        const inspectBtn = secondLandCard.querySelector(
          '[data-testid="desktop-land-inspect-btn"]'
        );
        if (inspectBtn) {
          RTL.fireEvent.click(inspectBtn);
          await RTL.waitFor(() => {
            assert.equal(
              globalThis.window.location.search,
              '?parcel=GLAND-SECOND&slug=second-plaza'
            );
          });
        }
      } finally {
        view.unmount();
        globalThis.fetch = prevFetch;
      }
    });
  });
});
