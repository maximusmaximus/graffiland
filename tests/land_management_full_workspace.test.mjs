import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  computeLandPortfolioSummary,
  createDefaultOpenExtras,
  filterAndSortManagedLands,
  getLandShortStatus,
  getParcelPreviewThumb
} from '../client/src/utils/landManagementWorkspace.js';
import {
  createInitialDesktopWindowState,
  focusWindow,
  isWindowExpanded,
  isWindowMinimized,
  minimizeWindow,
  toggleDockTab,
  toggleExpandWindow
} from '../client/src/utils/desktopWindowState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Full-screen Land Management workspace helpers & React UX', () => {
  const sampleParcels = [
    {
      parcelId: 'GLAND-ZEBRA',
      customName: 'Zebra Park',
      description: 'Sculpture garden downtown',
      centerLat: 37.78,
      centerLng: -122.41,
      sculptureCount: 5,
      latestAt: '2026-12-08T05:00:00Z',
      ogImageMode: 'auto',
      ogPreviewImageUrl: '/api/media/previews/zebra.png',
      frozen: false,
      settings: { allowAgentErase: true, allowContributorEdits: true, requireApproval: false, frozen: false },
      sculptures: [{ id: 'sc-z1', title: 'Neon Zebra', voxelCount: 12 }],
      chatWhitelist: [],
      contributors: []
    },
    {
      parcelId: 'GLAND-ALPHA',
      customName: 'Alpha Plaza',
      description: 'Quiet corner lot',
      centerLat: 37.77,
      centerLng: -122.42,
      sculptureCount: 0,
      latestAt: '2026-12-06T05:00:00Z',
      ogImageMode: 'logo',
      ogPreviewImageUrl: '/api/media/previews/ignored-logo.png',
      frozen: true,
      settings: { allowAgentErase: true, allowContributorEdits: true, requireApproval: false, frozen: true },
      sculptures: [],
      chatWhitelist: [],
      contributors: []
    },
    {
      parcelId: 'GLAND-MID',
      customName: 'Midtown Tower',
      description: 'Approval-gated terrace',
      centerLat: 40.75,
      centerLng: -73.98,
      sculptureCount: 2,
      latestAt: '2026-12-09T02:00:00Z',
      ogImageMode: 'auto',
      ogPreviewImageUrl: 'https://api.spray.land/api/media/previews/placeholder.svg',
      frozen: false,
      requireApproval: true,
      settings: { allowAgentErase: true, allowContributorEdits: true, requireApproval: true, frozen: false },
      sculptures: [{ id: 'sc-m1', title: 'Glass Spire', voxelCount: 20 }],
      chatWhitelist: [{ userSub: 'u-w1', username: 'alice', name: '@alice' }],
      contributors: []
    }
  ];

  test('portfolio summary, filtering, sorting, status & raster thumbnail helpers', () => {
    const pendingMap = new Map([['GLAND-MID', 2]]);
    const summary = computeLandPortfolioSummary(sampleParcels, pendingMap);
    assert.deepEqual(summary, {
      total: 3,
      totalArt: 7,
      pendingLands: 1,
      pendingItems: 2,
      withArt: 2,
      empty: 1,
      frozen: 1,
      approvalRequired: 1
    });

    // Thumbnail skips logo mode and .svg placeholders, resolves relative raster paths
    assert.ok(getParcelPreviewThumb(sampleParcels[0]).endsWith('/api/media/previews/zebra.png'));
    assert.equal(getParcelPreviewThumb(sampleParcels[1]), '');
    assert.equal(getParcelPreviewThumb(sampleParcels[2]), '');

    // Status priority: pending > frozen > approval > open
    assert.equal(getLandShortStatus(sampleParcels[2], 2).key, 'pending');
    assert.equal(getLandShortStatus(sampleParcels[2], 0).key, 'approval');
    assert.equal(getLandShortStatus(sampleParcels[1], 0).key, 'frozen');
    assert.equal(getLandShortStatus(sampleParcels[0], 0).key, 'open');

    // Sorting modes
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, { sort: 'name_asc' }).map((p) => p.parcelId),
      ['GLAND-ALPHA', 'GLAND-MID', 'GLAND-ZEBRA']
    );
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, { sort: 'art_desc' }).map((p) => p.parcelId),
      ['GLAND-ZEBRA', 'GLAND-MID', 'GLAND-ALPHA']
    );
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, { sort: 'recent_desc' }).map((p) => p.parcelId),
      ['GLAND-MID', 'GLAND-ZEBRA', 'GLAND-ALPHA']
    );
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, {
        sort: 'pending_desc',
        pendingCountByParcelKey: pendingMap
      }).map((p) => p.parcelId),
      ['GLAND-MID', 'GLAND-ALPHA', 'GLAND-ZEBRA']
    );

    // Filters & search query
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, {
        filter: 'pending',
        pendingCountByParcelKey: pendingMap
      }).map((p) => p.parcelId),
      ['GLAND-MID']
    );
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, { filter: 'empty' }).map((p) => p.parcelId),
      ['GLAND-ALPHA']
    );
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, { filter: 'frozen' }).map((p) => p.parcelId),
      ['GLAND-ALPHA']
    );
    assert.deepEqual(
      filterAndSortManagedLands(sampleParcels, { query: 'terrace' }).map((p) => p.parcelId),
      ['GLAND-MID']
    );

    // Every secondary disclosure defaults closed (share preview hidden)
    const defaults = createDefaultOpenExtras();
    assert.equal(Object.values(defaults).every((v) => v === false), true);
  });

  describe('Desktop full-screen slot rendering, organization, hidden share preview & dock controls', () => {
    let dom;
    let React;
    let RTL;
    let tmpDir;
    let origFetch;
    let winMgrMod;
    let LandManagementModal;

    async function loadCombinedModules() {
      const entryIn = path.join(tmpDir, 'entry.mjs');
      const absOut = path.join(tmpDir, 'combined.mjs');
      fs.writeFileSync(
        entryIn,
        `export * as winMgrMod from ${JSON.stringify(path.join(ROOT, 'client/src/components/DesktopWindowManager.jsx'))};\n` +
          `export { default as LandManagementModal } from ${JSON.stringify(path.join(ROOT, 'client/src/components/LandManagementModal.jsx'))};\n`
      );
      await esbuild.build({
        entryPoints: [entryIn],
        bundle: true,
        format: 'esm',
        platform: 'node',
        packages: 'external',
        define: { 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'stub-assets',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'css' }));
              build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub.url', namespace: 'url' }));
              build.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ contents: '', loader: 'js' }));
              build.onLoad({ filter: /.*/, namespace: 'url' }, () => ({
                contents: 'export default "";',
                loader: 'js'
              }));
            }
          }
        ],
        loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
        outfile: absOut
      });
      return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
    }

    before(async () => {
      tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-land-mgmt-full-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.SVGElement = dom.window.SVGElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.Event = dom.window.Event;
      globalThis.MouseEvent = dom.window.MouseEvent;
      globalThis.KeyboardEvent = dom.window.KeyboardEvent;
      globalThis.localStorage = dom.window.localStorage;
      globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      origFetch = globalThis.fetch;

      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      const loaded = await loadCombinedModules();
      winMgrMod = loaded.winMgrMod;
      LandManagementModal = loaded.LandManagementModal;
    });

    afterEach(() => {
      RTL.cleanup();
      globalThis.fetch = origFetch;
      dom.window.document.documentElement.removeAttribute('data-desktop-dock-open');
    });

    after(() => {
      if (tmpDir && fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
      dom?.window?.close();
    });

    test('opens expanded full-screen with persistent sidebar, search/filter/sort, All Lands grid, hidden Share Preview, and minimize/restore', async () => {
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.includes('/api/lands/mine')) {
          return new Response(JSON.stringify({ parcels: sampleParcels }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (u.includes('/api/passkeys')) {
          return new Response(JSON.stringify({ passkeys: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(JSON.stringify({ requests: [], ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const { DesktopWindowProvider, DesktopWindowSlot, DesktopWindowDock } = winMgrMod;
      function Harness() {
        const [st, setSt] = React.useState(() => createInitialDesktopWindowState());
        const openWindows = [
          {
            id: 'land-manage',
            title: 'Land Management',
            emoji: '🗺️',
            defaultExpanded: true,
            canClose: true,
            blocksMap: true,
            onClose: () => {}
          }
        ];
        return React.createElement(
          DesktopWindowProvider,
          {
            state: st,
            openWindows,
            onMinimize: (id) => setSt((p) => minimizeWindow(p, id)),
            onRestore: (id) => setSt((p) => focusWindow(p, id)),
            onToggleExpand: (id, def) => setSt((p) => toggleExpandWindow(p, id, def)),
            onSetExpanded: () => {},
            onToggleDockTab: (id) => setSt((p) => toggleDockTab(p, id, openWindows)),
            onCloseAllDockedModals: () => {}
          },
          React.createElement(
            DesktopWindowSlot,
            { id: 'land-manage', title: 'Land Management', defaultExpanded: true },
            React.createElement(LandManagementModal, {
              user: { id: 'u-owner', username: 'owner' },
              onFocusParcel: () => {},
              onOpenAddLandItem: () => {},
              onClose: () => {}
            })
          ),
          React.createElement(DesktopWindowDock)
        );
      }

      const view = RTL.render(React.createElement(Harness));
      const modal = await view.findByTestId('land-management-modal');

      await RTL.waitFor(() => {
        assert.equal(view.getAllByTestId('land-mgmt-sidebar-row').length, 3);
      });

      // Defaults to expanded desktop full-screen workspace
      assert.equal(modal.getAttribute('data-workspace-mode'), 'desktop-full');
      assert.equal(modal.getAttribute('data-window-expanded'), 'true');
      const slot = dom.window.document.querySelector('[data-desktop-window-id="land-manage"]');
      assert.equal(slot.getAttribute('data-window-expanded'), 'true');

      // Social share preview & noisy secondary panels are hidden by default
      assert.equal(view.queryByTestId('land-og-preview-card'), null);
      assert.equal(view.queryByTestId('land-deed-panel'), null);

      // Search filters the sidebar immediately
      const search = view.getByTestId('land-mgmt-search-input');
      RTL.fireEvent.change(search, { target: { value: 'zebra' } });
      assert.deepEqual(
        view.getAllByTestId('land-mgmt-sidebar-row').map((el) => el.getAttribute('data-parcel-id')),
        ['GLAND-ZEBRA']
      );
      RTL.fireEvent.click(view.getByTestId('land-mgmt-search-clear-btn'));
      assert.equal(view.getAllByTestId('land-mgmt-sidebar-row').length, 3);

      // Sort by Most Art puts Zebra Park (5 art) first
      RTL.fireEvent.change(view.getByTestId('land-mgmt-sort-select'), { target: { value: 'art_desc' } });
      assert.deepEqual(
        view.getAllByTestId('land-mgmt-sidebar-row').map((el) => el.getAttribute('data-parcel-id')),
        ['GLAND-ZEBRA', 'GLAND-MID', 'GLAND-ALPHA']
      );

      // Filter Frozen isolates Alpha Plaza
      RTL.fireEvent.click(view.getByTestId('land-mgmt-filter-frozen'));
      assert.deepEqual(
        view.getAllByTestId('land-mgmt-sidebar-row').map((el) => el.getAttribute('data-parcel-id')),
        ['GLAND-ALPHA']
      );
      RTL.fireEvent.click(view.getByTestId('land-mgmt-filter-all'));

      // Toggle to All Lands grid and pick Midtown Tower to jump back into Split workspace
      RTL.fireEvent.click(view.getByTestId('land-mgmt-mode-grid-btn'));
      const cards = view.getAllByTestId('land-mgmt-grid-card');
      assert.equal(cards.length, 3);
      const midCard = cards.find((c) => c.getAttribute('data-parcel-id') === 'GLAND-MID');
      RTL.fireEvent.click(RTL.within(midCard).getByRole('button', { name: /Manage/i }));
      assert.equal(modal.getAttribute('data-workspace-view'), 'split');
      assert.equal(
        view.getByTestId('land-mgmt-iso-preview').getAttribute('data-parcel-id'),
        'GLAND-MID'
      );

      // Sidebar collapses & restores cleanly
      RTL.fireEvent.click(view.getByTestId('land-mgmt-sidebar-toggle-btn'));
      assert.equal(view.queryByTestId('land-mgmt-sidebar'), null);
      RTL.fireEvent.click(view.getByTestId('land-mgmt-sidebar-toggle-btn'));
      assert.ok(view.getByTestId('land-mgmt-sidebar'));

      // Switch to More tab -> Social Share Preview stays collapsed until toggled open
      RTL.fireEvent.click(view.getByTestId('land-mgmt-tab-more'));
      const shareToggle = view.getByTestId('land-mgmt-extra-toggle-sharePreview');
      assert.equal(shareToggle.getAttribute('aria-expanded'), 'false');
      assert.equal(view.queryByTestId('land-og-preview-card'), null);
      RTL.fireEvent.click(shareToggle);
      assert.equal(shareToggle.getAttribute('aria-expanded'), 'true');
      assert.ok(view.getByTestId('land-og-preview-card'));

      // Collapse full-screen to compact floating window, then minimize to bottom dock and restore
      const expandBtn = view.getByTestId('desktop-win-expand-land-manage');
      assert.equal(expandBtn.getAttribute('aria-pressed'), 'true');
      RTL.fireEvent.click(expandBtn);
      assert.equal(slot.getAttribute('data-window-expanded'), 'false');
      assert.equal(expandBtn.getAttribute('aria-pressed'), 'false');

      RTL.fireEvent.click(view.getByTestId('desktop-win-minimize-land-manage'));
      assert.equal(slot.getAttribute('data-window-minimized'), 'true');
      assert.ok(view.getByTestId('desktop-dock-tab-land-manage'));

      // Restoring from dock keeps active More tab & compact window state intact
      RTL.fireEvent.click(view.getByTestId('desktop-dock-tab-btn-land-manage'));
      assert.equal(slot.getAttribute('data-window-minimized'), 'false');
      assert.equal(slot.getAttribute('data-window-expanded'), 'false');
      assert.equal(view.getByTestId('land-mgmt-tab-more').getAttribute('aria-selected'), 'true');
      assert.equal(isWindowMinimized(createInitialDesktopWindowState(), 'land-manage'), false);
      assert.equal(isWindowExpanded(createInitialDesktopWindowState(), 'land-manage', true), true);
    });

    test('DesktopHub configures land-manage slot as defaultExpanded and uses openDesktopLandManagement helper', () => {
      const hub = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
      assert.match(hub, /id:\s*'land-manage'[\s\S]{0,180}defaultExpanded:\s*true/);
      assert.match(hub, /<DesktopWindowSlot[\s\S]{0,140}id="land-manage"[\s\S]{0,140}defaultExpanded/);
      assert.ok(hub.includes('const openDesktopLandManagement = useCallback'));
    });
  });
});
