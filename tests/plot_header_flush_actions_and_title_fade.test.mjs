import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function extractCssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(re);
  assert.ok(match, `Expected CSS block for selector "${selector}"`);
  return match[1];
}

describe('PlotVisitView flush top-right header actions, single-line tag row, and title fade', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;
  let origResizeObserver;
  let resizeCallbacks = [];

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
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({ contents: 'export default "";', loader: 'js' }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.plot-header-fade-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    origFetch = globalThis.fetch;
    origResizeObserver = globalThis.ResizeObserver;

    class MockResizeObserver {
      constructor(cb) {
        this._cb = cb;
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        resizeCallbacks = resizeCallbacks.filter((fn) => fn !== this._cb);
      }
    }
    globalThis.ResizeObserver = MockResizeObserver;
    dom.window.ResizeObserver = MockResizeObserver;

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ ok: true, parcels: [], counted: false, pageViews: 9, inPersonViews: 11 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    if (origResizeObserver !== undefined) {
      globalThis.ResizeObserver = origResizeObserver;
    } else {
      delete globalThis.ResizeObserver;
    }
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('CSS pins the top-right action bar with thin margin, keeps tags full-width single-line, and fades only overflowing titles over frosted glass', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    const plotSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');

    assert.match(
      plotSrc,
      /data-testid="plot-visit-header-actions"[\s\S]{0,220}GlobalNotificationBell compact testId="plot-visit-notif-bell-btn"/,
      'Notification bell must stay inside the top-right actions group alongside Share, X, and Close'
    );

    const headerBase = extractCssBlock(css, '.mobile-parcel-header');
    assert.match(headerBase, /flex-direction:\s*column;/);
    assert.match(headerBase, /align-items:\s*stretch;/);
    assert.match(headerBase, /padding:\s*6px 6px 8px 12px;/);
    assert.match(headerBase, /overflow:\s*visible;/);

    const cleanHeader = extractCssBlock(css, '.plot-visit-shell.is-mobile.is-clean-fullscreen .plot-visit-header');
    assert.match(cleanHeader, /padding:\s*6px 6px 8px 11px;/);
    assert.match(cleanHeader, /overflow:\s*visible;/);

    const topRow = extractCssBlock(css, '.plot-visit-header-top');
    assert.match(topRow, /display:\s*flex;/);
    assert.match(topRow, /align-items:\s*flex-start;/);
    assert.match(topRow, /justify-content:\s*space-between;/);
    assert.match(topRow, /width:\s*100%;/);
    assert.match(topRow, /min-width:\s*0;/);

    const actions = extractCssBlock(css, '.plot-visit-header-actions');
    assert.match(actions, /align-self:\s*flex-start;/);
    assert.match(actions, /flex-shrink:\s*0;/);
    assert.match(actions, /margin-left:\s*auto;/);

    const tags = extractCssBlock(css, '.plot-visit-title-tags');
    assert.match(tags, /flex-wrap:\s*nowrap;/);
    assert.match(tags, /width:\s*100%;/);
    assert.match(tags, /overflow-x:\s*auto;/);
    assert.match(tags, /scrollbar-width:\s*none;/);

    const titleBase = extractCssBlock(css, '.mobile-parcel-title');
    assert.match(titleBase, /white-space:\s*nowrap;/);
    assert.match(titleBase, /overflow:\s*hidden;/);
    assert.match(titleBase, /text-overflow:\s*clip;/);
    assert.doesNotMatch(titleBase, /text-overflow:\s*ellipsis/);

    const titleFaded = extractCssBlock(css, '.mobile-parcel-title.is-title-faded');
    assert.match(titleFaded, /-webkit-mask-image:\s*linear-gradient\([\s\S]*to right[\s\S]*transparent 100%\s*\)/);
    assert.match(titleFaded, /mask-image:\s*linear-gradient\([\s\S]*to right[\s\S]*transparent 100%\s*\)/);
    assert.doesNotMatch(
      titleFaded,
      /padding-right\s*:/,
      'Faded title class must not toggle padding-right or it can cause ResizeObserver oscillation'
    );
  });

  test('renders tags row as a full-width sibling below the title+actions row and toggles title fade strictly on overflow', async () => {
    const { default: PlotVisitView } = await loadJsxModule('client/src/components/PlotVisitView.jsx');

    // Loading state: single top row without tags row or tooltip
    const loadingView = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: null,
        loading: true,
        onClose: () => {}
      })
    );
    const loadingTitle = loadingView.getByTestId('plot-visit-title');
    assert.equal(loadingTitle.getAttribute('title'), null);
    assert.equal(loadingView.queryByTestId('plot-visit-title-tags'), null);
    loadingView.unmount();

    const parcel = {
      parcelId: 'GLAND-HEADER1',
      customName: 'Twin Palms',
      stewardUsername: 'bigdog',
      stewardType: 'human',
      centerLat: 39.7283,
      centerLng: -121.8369,
      createdAt: '2026-11-25T20:00:00Z',
      pageViews: 9,
      inPersonViews: 11,
      landDeed: { tokenId: 2 },
      volume: {
        centerLat: 39.7283,
        centerLng: -121.8369,
        widthMeters: 4.3,
        depthMeters: 4.3,
        heightMeters: 3.0,
        rotationDeg: 0
      }
    };

    const view = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel,
        sculptures: [],
        allParcels: [parcel],
        onClose: () => {}
      })
    );

    const header = view.getByTestId('plot-visit-header');
    const topRow = view.getByTestId('plot-visit-header-top');
    const titleEl = view.getByTestId('plot-visit-title');
    const actionsEl = view.getByTestId('plot-visit-header-actions');
    const tagsRow = view.getByTestId('plot-visit-title-tags');

    // Top row holds title + action buttons; metadata tags sit below as direct sibling of topRow
    assert.equal(topRow.parentElement, header);
    assert.equal(tagsRow.parentElement, header);
    assert.ok(topRow.contains(titleEl));
    assert.ok(topRow.contains(actionsEl));
    assert.equal(topRow.contains(tagsRow), false, 'Metadata tags must sit outside the top action row so they span full width');
    assert.ok(Boolean(topRow.compareDocumentPosition(tagsRow) & 4), 'Tags row must render below the top row');
    assert.ok(actionsEl.contains(view.getByTestId('plot-share-btn')));
    assert.ok(actionsEl.contains(view.getByTestId('plot-share-x-btn')));
    assert.ok(actionsEl.contains(view.getByTestId('plot-close-btn')));
    assert.ok(tagsRow.contains(view.getByTestId('plot-status-badge')));
    assert.ok(tagsRow.contains(view.getByTestId('plot-land-deed-badge')));
    assert.ok(tagsRow.contains(view.getByTestId('plot-views-counter')));

    // Short title: no premature fade
    let mockClientWidth = 170;
    let mockScrollWidth = 96;
    Object.defineProperty(titleEl, 'clientWidth', { configurable: true, get: () => mockClientWidth });
    Object.defineProperty(titleEl, 'scrollWidth', { configurable: true, get: () => mockScrollWidth });

    RTL.act(() => {
      globalThis.window.dispatchEvent(new globalThis.Event('resize'));
    });
    assert.equal(titleEl.getAttribute('data-title-overflow'), 'false');
    assert.equal(titleEl.classList.contains('is-title-faded'), false);
    assert.equal(titleEl.getAttribute('title'), 'Twin Palms');

    // Overflowing title: fades smoothly into the 4-button area
    const longName = 'THE GRAND MUSEUM OF INTERGALACTIC SPACESHIPS';
    view.rerender(
      React.createElement(PlotVisitView, {
        variant: 'mobile',
        parcel: { ...parcel, customName: longName },
        sculptures: [],
        allParcels: [{ ...parcel, customName: longName }],
        onClose: () => {}
      })
    );
    mockClientWidth = 148;
    mockScrollWidth = 362;
    RTL.act(() => {
      resizeCallbacks.forEach((cb) => cb([]));
    });
    assert.equal(titleEl.getAttribute('data-title-overflow'), 'true');
    assert.equal(titleEl.classList.contains('is-title-faded'), true);
    assert.equal(titleEl.getAttribute('title'), longName);

    // Expanding viewport so title fits again removes the fade cleanly
    mockClientWidth = 420;
    mockScrollWidth = 362;
    RTL.act(() => {
      globalThis.window.dispatchEvent(new globalThis.Event('resize'));
    });
    assert.equal(titleEl.getAttribute('data-title-overflow'), 'false');
    assert.equal(titleEl.classList.contains('is-title-faded'), false);

    view.unmount();
  });
});
