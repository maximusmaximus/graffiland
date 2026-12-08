import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  SIDEBAR_WINDOW_ID,
  createInitialDesktopWindowState,
  focusWindow,
  getDesktopDockTabs,
  hasVisibleBlockingModal,
  isWindowExpanded,
  isWindowMinimized,
  minimizeWindow,
  pruneClosedWindows,
  restoreWindow,
  shouldShowDesktopDock,
  toggleDockTab,
  toggleExpandWindow
} from '../client/src/utils/desktopWindowState.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

let dom;
let React;
let RTL;
let tmpDir;
let winMgrMod;

async function loadJsxModule(relPath) {
  const absIn = path.join(ROOT, relPath);
  const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
  const absOut = path.join(tmpDir, `${safeName}.mjs`);
  await esbuild.build({
    entryPoints: [absIn],
    bundle: true,
    format: 'esm',
    platform: 'node',
    packages: 'external',
    plugins: [
      {
        name: 'stub-assets',
        setup(build) {
          build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
          build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
          build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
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
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('Desktop window state helper (minimize, expand & bottom dock)', () => {
  const sampleWindows = [
    { id: SIDEBAR_WINDOW_ID, title: 'Land', emoji: '🗺️', isSidebar: true, canClose: false, blocksMap: false },
    { id: 'pair', title: 'Pairing', emoji: '🔗', canClose: true, blocksMap: true },
    { id: 'profile', title: '@max', emoji: '👤', canClose: true, blocksMap: true }
  ];

  test('hides dock until >=1 window is minimized, then shows minimized + active open views', () => {
    let st = createInitialDesktopWindowState();
    assert.equal(shouldShowDesktopDock(st, sampleWindows), false);
    assert.deepEqual(getDesktopDockTabs(st, sampleWindows), []);
    assert.equal(hasVisibleBlockingModal(st, sampleWindows), true);

    st = minimizeWindow(st, 'pair');
    assert.equal(shouldShowDesktopDock(st, sampleWindows), true);
    assert.equal(isWindowMinimized(st, 'pair'), true);
    assert.equal(hasVisibleBlockingModal(st, sampleWindows), true);

    const tabs = getDesktopDockTabs(st, sampleWindows);
    assert.deepEqual(
      tabs.map((t) => ({ id: t.id, min: t.isMinimized, active: t.isActive })),
      [
        { id: 'pair', min: true, active: false },
        { id: 'profile', min: false, active: true }
      ]
    );

    // Minimizing the remaining modal unpauses the 3D map
    st = minimizeWindow(st, 'profile');
    assert.equal(hasVisibleBlockingModal(st, sampleWindows), false);
    assert.equal(getDesktopDockTabs(st, sampleWindows).every((t) => t.isMinimized), true);
  });

  test('1-click dock tab switching auto-docks active modal and toggles active tab down', () => {
    let st = minimizeWindow(createInitialDesktopWindowState(), 'pair');
    st = toggleDockTab(st, 'pair', sampleWindows);
    assert.equal(isWindowMinimized(st, 'pair'), false);
    assert.equal(isWindowMinimized(st, 'profile'), true);

    // Clicking the now-active tab minimizes it down too
    st = toggleDockTab(st, 'pair', sampleWindows);
    assert.equal(isWindowMinimized(st, 'pair'), true);
    assert.equal(isWindowMinimized(st, 'profile'), true);

    // Restoring minimized sidebar while pair is active auto-docks pair so sidebar is visible
    st = restoreWindow(st, 'pair');
    st = minimizeWindow(st, SIDEBAR_WINDOW_ID);
    st = toggleDockTab(st, SIDEBAR_WINDOW_ID, sampleWindows);
    assert.equal(isWindowMinimized(st, SIDEBAR_WINDOW_ID), false);
    assert.equal(isWindowMinimized(st, 'pair'), true);
  });

  test('preserves expand state across minimize/restore and clears on close prune', () => {
    let st = toggleExpandWindow(createInitialDesktopWindowState(), 'pair');
    assert.equal(isWindowExpanded(st, 'pair'), true);

    st = minimizeWindow(st, 'pair');
    assert.equal(isWindowExpanded(st, 'pair'), true);

    st = restoreWindow(st, 'pair');
    assert.equal(isWindowExpanded(st, 'pair'), true);

    // Default-expanded view (PlotVisitView) toggles compact floating <-> full screen
    assert.equal(isWindowExpanded(st, 'plot', true), true);
    st = toggleExpandWindow(st, 'plot', true);
    assert.equal(isWindowExpanded(st, 'plot', true), false);

    // Focus un-minimizes and moves to top of focusOrder
    st = minimizeWindow(st, 'pair');
    st = focusWindow(st, 'pair');
    assert.equal(isWindowMinimized(st, 'pair'), false);
    assert.equal(st.focusOrder[st.focusOrder.length - 1], 'pair');

    // Closing pair clears its minimized/expanded overrides
    st = minimizeWindow(st, 'pair');
    st = pruneClosedWindows(st, [SIDEBAR_WINDOW_ID, 'profile']);
    assert.equal(isWindowMinimized(st, 'pair'), false);
    assert.equal(isWindowExpanded(st, 'pair'), false);
  });
});

describe('DesktopWindowManager React rendering & mobile isolation', () => {
  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.desktop-win-test-'));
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
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    winMgrMod = await loadJsxModule('client/src/components/DesktopWindowManager.jsx');
  });

  afterEach(() => {
    RTL.cleanup();
    dom.window.document.documentElement.removeAttribute('data-desktop-dock-open');
  });

  after(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    dom?.window?.close();
  });

  test('DesktopWindowControls renders null outside DesktopWindowProvider (mobile isolation)', () => {
    const view = RTL.render(
      React.createElement(winMgrMod.DesktopWindowControls, { viewLabel: 'Pairing' })
    );
    assert.equal(view.container.innerHTML, '');
  });

  test('preserves input state while minimized, toggles expand, and switches/closes from dock', () => {
    const { DesktopWindowProvider, DesktopWindowSlot, DesktopWindowControls, DesktopWindowDock } =
      winMgrMod;

    function StatefulForm({ label }) {
      const [val, setVal] = React.useState('');
      return React.createElement('input', {
        'aria-label': label,
        value: val,
        onChange: (e) => setVal(e.target.value)
      });
    }

    function Harness() {
      const [pairOpen, setPairOpen] = React.useState(true);
      const [infoOpen, setInfoOpen] = React.useState(true);
      const [st, setSt] = React.useState(() => createInitialDesktopWindowState());
      const openWindows = [
        ...(pairOpen
          ? [{ id: 'pair', title: 'Pairing', emoji: '🔗', canClose: true, blocksMap: true, onClose: () => setPairOpen(false) }]
          : []),
        ...(infoOpen
          ? [{ id: 'info', title: 'Guide & Terms', emoji: '📘', canClose: true, blocksMap: true, onClose: () => setInfoOpen(false) }]
          : [])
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
          onCloseAllDockedModals: () => {
            for (const w of openWindows) {
              if (w.canClose && isWindowMinimized(st, w.id)) w.onClose();
            }
          }
        },
        pairOpen &&
          React.createElement(
            DesktopWindowSlot,
            { id: 'pair', title: 'Pairing' },
            React.createElement(
              'div',
              { className: 'modal-backdrop' },
              React.createElement(
                'div',
                { className: 'modal-card' },
                React.createElement(
                  'div',
                  { className: 'modal-header' },
                  React.createElement(DesktopWindowControls, { viewLabel: 'Pairing' }),
                  React.createElement('h2', null, 'Pairing')
                ),
                React.createElement(StatefulForm, { label: 'pairing-draft' })
              )
            )
          ),
        infoOpen &&
          React.createElement(
            DesktopWindowSlot,
            { id: 'info', title: 'Guide & Terms' },
            React.createElement(
              'div',
              { className: 'modal-backdrop' },
              React.createElement(
                'div',
                { className: 'modal-card' },
                React.createElement(
                  'div',
                  { className: 'modal-header' },
                  React.createElement(DesktopWindowControls, { viewLabel: 'Guide & Terms' }),
                  React.createElement('h2', null, 'Guide & Terms')
                )
              )
            )
          ),
        React.createElement(DesktopWindowDock)
      );
    }

    const view = RTL.render(React.createElement(Harness));
    // Dock is hidden when nothing is minimized
    assert.equal(view.queryByTestId('desktop-window-dock'), null);
    assert.equal(dom.window.document.documentElement.getAttribute('data-desktop-dock-open'), null);

    // Type into Pairing input, expand it, then minimize it
    const input = view.getByLabelText('pairing-draft');
    RTL.fireEvent.change(input, { target: { value: 'keep-me-alive' } });

    const expandBtn = view.getByTestId('desktop-win-expand-pair');
    assert.equal(expandBtn.getAttribute('aria-pressed'), 'false');
    RTL.fireEvent.click(expandBtn);
    assert.equal(expandBtn.getAttribute('aria-pressed'), 'true');

    const pairSlot = dom.window.document.querySelector('[data-desktop-window-id="pair"]');
    assert.equal(pairSlot.getAttribute('data-window-expanded'), 'true');
    assert.ok(pairSlot.classList.contains('is-expanded'));

    RTL.fireEvent.click(view.getByTestId('desktop-win-minimize-pair'));
    assert.equal(pairSlot.getAttribute('data-window-minimized'), 'true');
    assert.ok(pairSlot.classList.contains('is-minimized'));
    assert.equal(dom.window.document.documentElement.getAttribute('data-desktop-dock-open'), 'true');

    // Bottom dock shows BOTH minimized Pairing and active Guide & Terms
    assert.ok(view.getByTestId('desktop-window-dock'));
    assert.equal(view.getByTestId('desktop-dock-tab-pair').getAttribute('data-dock-state'), 'minimized');
    assert.equal(view.getByTestId('desktop-dock-tab-info').getAttribute('data-dock-state'), 'active');

    // Clicking Pairing tab restores Pairing (with draft value + expanded intact!) and docks Guide
    RTL.fireEvent.click(view.getByTestId('desktop-dock-tab-btn-pair'));
    assert.equal(pairSlot.getAttribute('data-window-minimized'), 'false');
    assert.equal(pairSlot.getAttribute('data-window-expanded'), 'true');
    assert.equal(view.getByLabelText('pairing-draft').value, 'keep-me-alive');
    assert.equal(view.getByTestId('desktop-dock-tab-info').getAttribute('data-dock-state'), 'minimized');

    // Closing minimized Guide & Terms directly from the dock dismisses the dock cleanly
    RTL.fireEvent.click(view.getByTestId('desktop-dock-tab-close-info'));
    assert.equal(view.queryByTestId('desktop-dock-tab-info'), null);
    assert.equal(view.queryByTestId('desktop-window-dock'), null);
  });

  test('all 14 desktop views and sidebar wire DesktopWindowControls cleanly in source', () => {
    const modalFiles = [
      'client/src/components/ProfileModal.jsx',
      'client/src/components/SculptureModal.jsx',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/LandManagementModal.jsx',
      'client/src/components/AddLandItemModal.jsx',
      'client/src/components/TitleLandModal.jsx',
      'client/src/components/GovernancePanel.jsx',
      'client/src/components/ActivityGalleryModal.jsx',
      'client/src/components/ActivityBuilderModal.jsx',
      'client/src/components/DesktopCameraSnapshotModal.jsx',
      'client/src/components/InfoTermsModal.jsx',
      'client/src/components/LandArchiveModal.jsx'
    ];
    for (const rel of modalFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.ok(src.includes('<DesktopWindowControls'), `Missing <DesktopWindowControls /> in ${rel}`);
    }

    const hub = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    for (const slotId of [
      'pair',
      'admin',
      'plot',
      'sculpture',
      'add-item',
      'title-land',
      'land-manage',
      'governance',
      'activities',
      'activity-builder',
      'profile',
      'snapshots',
      'info',
      'archive'
    ]) {
      assert.ok(hub.includes(`id="${slotId}"`), `Missing DesktopWindowSlot id="${slotId}" in DesktopHub.jsx`);
    }
    assert.ok(hub.includes('desktop-win-minimize-sidebar'), 'Missing sidebar minimize control');
    assert.ok(hub.includes('desktop-win-expand-sidebar'), 'Missing sidebar expand control');
    assert.ok(hub.includes('<DesktopWindowDock />'), 'Missing <DesktopWindowDock /> in DesktopHub.jsx');

    // Verify top-left controls are rendered BEFORE title elements in modal headers
    const profileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/ProfileModal.jsx'), 'utf8');
    assert.ok(
      profileSrc.indexOf('<DesktopWindowControls') < profileSrc.indexOf('<h2 className="modal-title">')
    );

    // Verify portaled DesktopCameraSnapshotModal handles minimized & expanded classes directly
    const snapSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/DesktopCameraSnapshotModal.jsx'),
      'utf8'
    );
    assert.ok(snapSrc.includes('is-desktop-win-minimized'));
    assert.ok(snapSrc.includes('is-desktop-win-expanded'));
  });
});
