import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  isDesktopInFullscreenView,
  shouldFocusApprovedItemOnDesktop
} from '../client/src/utils/approvalNavigation.js';
import {
  NOTIFICATIONS_WINDOW_ID,
  SIDEBAR_WINDOW_ID,
  createInitialDesktopWindowState,
  isWindowExpanded,
  isWindowMinimized,
  minimizeWindow,
  setWindowExpanded
} from '../client/src/utils/desktopWindowState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Desktop Full-Screen Single-Approval Land & Item Focus Logic', () => {
  test('isDesktopInFullscreenView detects full-screen PlotVisitView, LandManagement, expanded Notifications, expanded Sidebar, and full-screen map', () => {
    const baseState = createInitialDesktopWindowState();
    const splitWindows = [
      { id: SIDEBAR_WINDOW_ID, blocksMap: false, defaultExpanded: false },
      { id: NOTIFICATIONS_WINDOW_ID, blocksMap: false, defaultExpanded: false }
    ];

    // 1) Normal split desktop (non-expanded sidebar + non-expanded Notifications popover) -> NOT full screen
    assert.equal(
      isDesktopInFullscreenView({
        desktopWinState: baseState,
        openWindows: splitWindows,
        isWindowMinimizedFn: isWindowMinimized,
        isWindowExpandedFn: isWindowExpanded,
        sidebarMinimized: false
      }),
      false
    );

    // 2) Full-screen Land view (PlotVisitView has defaultExpanded: true) -> FULL SCREEN
    assert.equal(
      isDesktopInFullscreenView({
        desktopWinState: baseState,
        openWindows: [
          ...splitWindows,
          { id: 'plot', defaultExpanded: true, blocksMap: true }
        ],
        isWindowMinimizedFn: isWindowMinimized,
        isWindowExpandedFn: isWindowExpanded,
        sidebarMinimized: false
      }),
      true
    );

    // 3) Un-expanded (floating) Land view -> NOT full screen
    const unexpandedPlot = setWindowExpanded(baseState, 'plot', false);
    assert.equal(
      isDesktopInFullscreenView({
        desktopWinState: unexpandedPlot,
        openWindows: [
          ...splitWindows,
          { id: 'plot', defaultExpanded: true, blocksMap: true }
        ],
        isWindowMinimizedFn: isWindowMinimized,
        isWindowExpandedFn: isWindowExpanded,
        sidebarMinimized: false
      }),
      false
    );

    // 4) Full-screen Manage Land (defaultExpanded: true) -> FULL SCREEN
    assert.equal(
      isDesktopInFullscreenView({
        desktopWinState: baseState,
        openWindows: [
          ...splitWindows,
          { id: 'land-manage', defaultExpanded: true, blocksMap: true }
        ],
        isWindowMinimizedFn: isWindowMinimized,
        isWindowExpandedFn: isWindowExpanded,
        sidebarMinimized: false
      }),
      true
    );

    // 5) Expanded Notifications full-screen -> FULL SCREEN
    const expandedNotifs = setWindowExpanded(baseState, NOTIFICATIONS_WINDOW_ID, true);
    assert.equal(
      isDesktopInFullscreenView({
        desktopWinState: expandedNotifs,
        openWindows: splitWindows,
        isWindowMinimizedFn: isWindowMinimized,
        isWindowExpandedFn: isWindowExpanded,
        sidebarMinimized: false
      }),
      true
    );

    // 6) Minimized Browse sidebar with no blocking modal (full-screen 3D desktop map) -> FULL SCREEN
    const minSidebar = minimizeWindow(baseState, SIDEBAR_WINDOW_ID);
    assert.equal(
      isDesktopInFullscreenView({
        desktopWinState: minSidebar,
        openWindows: [{ id: SIDEBAR_WINDOW_ID, blocksMap: false, defaultExpanded: false }],
        isWindowMinimizedFn: isWindowMinimized,
        isWindowExpandedFn: isWindowExpanded,
        sidebarMinimized: true
      }),
      true
    );
  });

  test('shouldFocusApprovedItemOnDesktop moves to land & item ONLY when single approval AND in full-screen view', () => {
    // Single item approved in full-screen view -> YES, move to land & focus item!
    assert.deepEqual(
      shouldFocusApprovedItemOnDesktop({
        type: 'approved',
        remainingPendingCount: 0,
        inFullscreenView: true
      }),
      { shouldMoveToLandAndItem: true, shouldCloseNotifications: true }
    );

    // Multiple items left to approve (remaining > 0) in full-screen view -> NO, don't yank away
    assert.deepEqual(
      shouldFocusApprovedItemOnDesktop({
        type: 'approved',
        remainingPendingCount: 2,
        inFullscreenView: true
      }),
      { shouldMoveToLandAndItem: false, shouldCloseNotifications: false }
    );

    // Multi-item batch Approve All in full-screen view -> NO single-item focus
    assert.deepEqual(
      shouldFocusApprovedItemOnDesktop({
        type: 'approved',
        isBatch: true,
        batchCount: 3,
        remainingPendingCount: 0,
        inFullscreenView: true
      }),
      { shouldMoveToLandAndItem: false, shouldCloseNotifications: true }
    );

    // Single item approved in NON-fullscreen split desktop view -> NO full-screen takeover
    assert.deepEqual(
      shouldFocusApprovedItemOnDesktop({
        type: 'approved',
        remainingPendingCount: 0,
        inFullscreenView: false
      }),
      { shouldMoveToLandAndItem: false, shouldCloseNotifications: true }
    );

    // Rejected item -> NO
    assert.deepEqual(
      shouldFocusApprovedItemOnDesktop({
        type: 'rejected',
        remainingPendingCount: 0,
        inFullscreenView: true
      }),
      { shouldMoveToLandAndItem: false, shouldCloseNotifications: false }
    );
  });

  test('DesktopHub and LandManagementModal wire fullscreen single-approval focusing cleanly', () => {
    const desktopSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopHub.jsx'),
      'utf8'
    );
    const landManageSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandManagementModal.jsx'),
      'utf8'
    );
    const isoMapSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );

    assert.match(desktopSrc, /isDesktopInFullscreenView\(/);
    assert.match(desktopSrc, /shouldFocusApprovedItemOnDesktop\(/);
    assert.match(desktopSrc, /focusSculptureId:\s*outcome\.sculptureId \|\| ''/);
    assert.match(desktopSrc, /setExpandedDesktopWin\('plot',\s*true\)/);
    assert.match(desktopSrc, /onApprovalResolved=\{handleDesktopApprovalResolved\}/);
    assert.match(desktopSrc, /item\.focusApprovedItem \|\| item\.meta\?\.focusApprovedItem/);
    assert.match(desktopSrc, /onJumpToApprovedItem=/);
    assert.match(landManageSrc, /onApprovalResolved\?\.\(\{/);
    assert.match(isoMapSrc, /const lastHandledSculptureFocusTickRef = useRef\(0\)/);
  });
});

describe('PlotVisitView & NotificationCenter Approved Item Focus & Jump UI (React + jsdom)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

  async function loadBundledComponent(relPath, outName) {
    const outfile = path.join(outTmpDir, outName);
    if (!fs.existsSync(outfile)) {
      await esbuild.build({
        entryPoints: [path.join(ROOT, relPath)],
        bundle: true,
        format: 'esm',
        platform: 'browser',
        jsx: 'automatic',
        outfile,
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        external: ['react', 'react-dom', 'react-dom/client', 'leaflet', 'ethers', 'xeroemoji', 'three'],
        plugins: [
          {
            name: 'stub-plot-deps',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, (args) => ({
                path: args.path,
                namespace: 'css-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
                contents: '',
                loader: 'js'
              }));
              build.onResolve({ filter: /MobileIsometricMap\.jsx$/ }, (args) => ({
                path: args.path,
                namespace: 'iso-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'iso-stub' }, () => ({
                contents: `
                  import React from 'react';
                  export default function StubIsoMap(props) {
                    return React.createElement('div', {
                      'data-testid': 'stub-iso-map',
                      'data-parcel-id': props.selectedParcelId || '',
                      'data-selected-sculpture-id': props.selectedSculptureId || '',
                      'data-highlighted-sculpture-id': props.highlightedSculptureId || '',
                      'data-focus-sculpture-tick': String(props.focusSculptureTick || 0),
                      'data-focus-parcel-tick': String(props.focusParcelTick || 0),
                      'data-land-selected': props.landSelected ? 'true' : 'false'
                    });
                  }
                `,
                loader: 'js'
              }));
              build.onResolve({ filter: /ShareHubModal\.jsx$|LandQrPopup\.jsx$/ }, (args) => ({
                path: args.path,
                namespace: 'modal-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'modal-stub' }, () => ({
                contents: 'export default function StubModal() { return null; }',
                loader: 'js'
              }));
            }
          }
        ]
      });
    }
    const mod = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
    return mod.default;
  }

  async function loadPlotVisitView() {
    return loadBundledComponent('client/src/components/PlotVisitView.jsx', 'PlotVisitView.mjs');
  }

  async function loadNotificationCenter() {
    return loadBundledComponent(
      'client/src/components/NotificationCenter.jsx',
      'NotificationCenter.mjs'
    );
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.desktop-approve-focus-test-cache-'));
    origFetch = globalThis.fetch;

    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    globalThis.fetch = origFetch;
    dom?.window?.close?.();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('Switching from Land A to Land B with focusSculptureId focuses directly on the approved item ("Happy Birthday Banner")', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, requests: [], pairings: [], notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const PlotVisitView = await loadPlotVisitView();

    const landA = {
      parcelId: 'GLAND-OTHER1',
      customName: 'Other Land',
      ownerSub: 'u-owner',
      centerLat: 36.05,
      centerLng: -115.05,
      volume: { centerLat: 36.05, centerLng: -115.05, widthMeters: 10, depthMeters: 10, heightMeters: 8 }
    };
    const landB = {
      parcelId: 'GLAND-KEEPIT',
      customName: 'KEEPITSIMP tm',
      ownerSub: 'u-owner',
      centerLat: 36.06,
      centerLng: -115.06,
      volume: { centerLat: 36.06, centerLng: -115.06, widthMeters: 12, depthMeters: 12, heightMeters: 8 }
    };
    const existingItem = {
      id: 'sc-existing-1',
      parcelId: 'GLAND-KEEPIT',
      title: 'Existing Statue',
      lat: 36.06,
      lng: -115.06
    };
    const approvedBanner = {
      id: 'sc-hbd-banner',
      parcelId: 'GLAND-KEEPIT',
      title: 'Happy Birthday Banner',
      lat: 36.06002,
      lng: -115.06002
    };

    // Start viewing Land A full-screen on Desktop
    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel: landA,
        sculptures: [],
        user: { id: 'u-owner', username: 'owner' },
        ownedParcelIds: ['GLAND-OTHER1', 'GLAND-KEEPIT'],
        isWindowFullscreen: true,
        onClose: () => {}
      })
    );

    const stage = view.getByTestId('stub-iso-map');
    assert.equal(stage.getAttribute('data-parcel-id'), 'GLAND-OTHER1');
    assert.equal(stage.getAttribute('data-selected-sculpture-id'), '');

    // Single approval on KEEPITSIMP tm moves full-screen PlotVisitView to Land B + focuses Happy Birthday Banner
    view.rerender(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel: landB,
        sculptures: [existingItem, approvedBanner],
        user: { id: 'u-owner', username: 'owner' },
        ownedParcelIds: ['GLAND-OTHER1', 'GLAND-KEEPIT'],
        isWindowFullscreen: true,
        approvalNotice: {
          id: 'approved:req-hbd:1',
          parcelId: 'GLAND-KEEPIT',
          title: 'Happy Birthday Banner',
          landTitle: 'KEEPITSIMP tm',
          sculptureId: 'sc-hbd-banner',
          message: 'Approved "Happy Birthday Banner" — now live on "KEEPITSIMP tm".',
          ts: Date.now()
        },
        focusSculptureId: 'sc-hbd-banner',
        focusSculptureKey: 'approved:req-hbd:1',
        onClose: () => {}
      })
    );

    await RTL.waitFor(() => {
      assert.equal(stage.getAttribute('data-parcel-id'), 'GLAND-KEEPIT');
      assert.equal(stage.getAttribute('data-selected-sculpture-id'), 'sc-hbd-banner');
      assert.equal(stage.getAttribute('data-land-selected'), 'false');
      assert.ok(
        Number(stage.getAttribute('data-focus-sculpture-tick')) >= 1,
        'focusSculptureTick must advance so 3D camera flies directly onto the approved item'
      );
    });

    const banner = view.getByTestId('plot-approval-confirmed-banner');
    assert.match(banner.textContent, /Happy Birthday Banner/);
    assert.match(banner.textContent, /KEEPITSIMP tm/);
    // Single remaining item was already auto-focused, so Jump to item button is not redundant
    assert.equal(view.queryByTestId('plot-approval-jump-item-btn'), null);
    cleanup();
  });

  test('PlotVisitView banner shows 1-click "Jump to item" when multiple approvals remain and focuses the item on click', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, requests: [], pairings: [], notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const PlotVisitView = await loadPlotVisitView();
    const land = {
      parcelId: 'GLAND-MULTI2',
      customName: 'Multi Queue Plaza',
      ownerSub: 'u-owner',
      centerLat: 36.06,
      centerLng: -115.06,
      volume: { centerLat: 36.06, centerLng: -115.06, widthMeters: 12, depthMeters: 12, heightMeters: 8 }
    };
    const approvedItem = {
      id: 'sc-multi-1',
      parcelId: 'GLAND-MULTI2',
      title: 'Neon Spray Totem',
      lat: 36.06001,
      lng: -115.06001
    };

    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel: land,
        sculptures: [approvedItem],
        user: { id: 'u-owner', username: 'owner' },
        ownedParcelIds: ['GLAND-MULTI2'],
        isWindowFullscreen: true,
        approvalNotice: {
          id: 'approved:multi:1',
          parcelId: 'GLAND-MULTI2',
          title: 'Neon Spray Totem',
          landTitle: 'Multi Queue Plaza',
          sculptureId: 'sc-multi-1',
          remainingPendingCount: 2,
          message: 'Approved "Neon Spray Totem" — now live on "Multi Queue Plaza".',
          ts: Date.now()
        },
        onClose: () => {}
      })
    );

    const stage = view.getByTestId('stub-iso-map');
    assert.equal(stage.getAttribute('data-selected-sculpture-id'), '');
    const jumpBtn = view.getByTestId('plot-approval-jump-item-btn');
    assert.match(jumpBtn.textContent, /Jump to item/i);

    await RTL.act(async () => {
      RTL.fireEvent.click(jumpBtn);
    });

    await RTL.waitFor(() => {
      assert.equal(stage.getAttribute('data-selected-sculpture-id'), 'sc-multi-1');
      assert.equal(stage.getAttribute('data-land-selected'), 'false');
      assert.ok(Number(stage.getAttribute('data-focus-sculpture-tick')) >= 1);
      // Once focused on that item, Jump to item button hides automatically
      assert.equal(view.queryByTestId('plot-approval-jump-item-btn'), null);
    });
    cleanup();
  });

  test('NotificationCenter banner shows 1-click "Jump to item" when other pending approvals remain and emits focusApprovedItem', async () => {
    const req1 = {
      id: 'req-jump-1',
      action: 'place_sculpture',
      parcelId: 'GLAND-JUMP77',
      landName: 'Neon Rooftop',
      summaryTitle: 'Place "Chrome Crane"',
      status: 'pending',
      createdAt: new Date().toISOString(),
      payload: { title: 'Chrome Crane', parcelId: 'GLAND-JUMP77' }
    };
    const req2 = {
      id: 'req-jump-2',
      action: 'place_sculpture',
      parcelId: 'GLAND-JUMP88',
      landName: 'Skyline Alley',
      summaryTitle: 'Place "Laser Koi"',
      status: 'pending',
      createdAt: new Date().toISOString(),
      payload: { title: 'Laser Koi', parcelId: 'GLAND-JUMP88' }
    };

    let pendingList = [req1, req2];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u.includes('/api/signatures/pending')) {
        return new Response(JSON.stringify({ ok: true, requests: pendingList }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/signatures/requests/req-jump-1/mobile-sign') && init.method === 'POST') {
        pendingList = [req2];
        return new Response(
          JSON.stringify({
            ok: true,
            status: 'executed',
            request: { ...req1, status: 'executed' },
            result: {
              parcel: { parcelId: 'GLAND-JUMP77', customName: 'Neon Rooftop' },
              sculpture: { id: 'sc-chrome-crane', parcelId: 'GLAND-JUMP77', title: 'Chrome Crane' }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/signatures/requests/req-jump-2/mobile-sign') && init.method === 'POST') {
        pendingList = [];
        return new Response(
          JSON.stringify({
            ok: true,
            status: 'executed',
            request: { ...req2, status: 'executed' },
            result: {
              parcel: { parcelId: 'GLAND-JUMP88', customName: 'Skyline Alley' },
              sculpture: { id: 'sc-laser-koi', parcelId: 'GLAND-JUMP88', title: 'Laser Koi' }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, notifications: [], unreadCount: 0, pairings: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const NotificationCenter = await loadNotificationCenter();
    const actions = [];
    const view = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-owner', username: 'owner', email: 'owner@test.dev' },
        pendingApprovals: [req1, req2],
        onAction: (item) => actions.push(item)
      })
    );

    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    });
    await RTL.waitFor(() => {
      assert.equal(view.getAllByTestId('notif-inline-approve-btn').length, 2);
    });

    // Approve first of 2 pending approvals -> 1 still remains -> banner MUST show "Jump to item"
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getAllByTestId('notif-inline-approve-btn')[0]);
    });
    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('notif-approval-status'));
      assert.ok(view.getByTestId('notif-approved-jump-item-btn'));
    });

    const jumpBtn = view.getByTestId('notif-approved-jump-item-btn');
    assert.match(jumpBtn.textContent, /Jump to item/i);
    await RTL.act(async () => {
      RTL.fireEvent.click(jumpBtn);
    });
    assert.equal(actions.length, 1);
    assert.equal(actions[0].actionType, 'open_land');
    assert.equal(actions[0].parcelId, 'GLAND-JUMP77');
    assert.equal(actions[0].sculptureId, 'sc-chrome-crane');
    assert.equal(actions[0].focusApprovedItem, true);

    // Reopen and approve the LAST remaining item -> 0 remain -> Jump to item button is NOT shown
    view.rerender(
      React.createElement(NotificationCenter, {
        user: { id: 'u-owner', username: 'owner', email: 'owner@test.dev' },
        pendingApprovals: [req2],
        onAction: (item) => actions.push(item)
      })
    );
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    });
    await RTL.waitFor(() => {
      assert.equal(view.getAllByTestId('notif-inline-approve-btn').length, 1);
    });
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('notif-inline-approve-btn'));
    });
    await RTL.waitFor(() => {
      assert.match(view.getByTestId('notif-approval-status').textContent, /Laser Koi/);
    });
    assert.equal(view.queryByTestId('notif-approved-jump-item-btn'), null);
    cleanup();
  });
});
