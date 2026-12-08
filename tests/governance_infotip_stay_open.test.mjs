/* global window, document */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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
    jsx: 'automatic',
    plugins: [
      {
        name: 'stub-assets-for-jsdom',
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
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
}

function installGovernanceMockFetch() {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('/api/governance/lands')) {
      return new Response(
        JSON.stringify({
          lands: [
            {
              parcelId: 'GLAND-SOLAR1',
              displayName: 'Solar Plaza',
              customName: 'Solar Plaza',
              governanceMode: 'dao',
              role: 'dao_member',
              preset: '3-of-5',
              quorumThreshold: 3,
              memberCap: 5,
              seatIndex: 1,
              pendingProposals: 1
            }
          ],
          totalGovernedLands: 1,
          totalPendingProposals: 1
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('/api/proposals')) {
      return new Response(
        JSON.stringify({
          proposals: [
            {
              id: 'prop_solar_1',
              parcelId: 'GLAND-SOLAR1',
              landDisplayName: 'Solar Plaza',
              queueType: 'trigger',
              action: 'create_trigger',
              title: 'Add Welcome Bell Trigger',
              summary: 'Chimes when someone walks into Solar Plaza.',
              proposerRole: 'ai_agent',
              proposerName: 'SparkBot',
              governanceMode: 'dao',
              requiredApprovals: 3,
              acceptCount: 1,
              rejectCount: 0,
              status: 'pending'
            }
          ],
          total: 1
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  };
}

describe('Governance "How Governance Works" InfoTip stays open until closed', () => {
  const origFetch = globalThis.fetch;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-gov-infotip-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    Object.defineProperty(globalThis.window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(globalThis.window, 'innerHeight', { value: 800, configurable: true });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    installGovernanceMockFetch();
  });

  after(() => {
    cleanup?.();
    globalThis.fetch = origFetch;
    dom?.window?.close();
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup error
    }
  });

  test('1. isInfoTipScrollAncestor accepts only true enclosing scroll containers', async () => {
    const { isInfoTipScrollAncestor } = await loadJsxModule('client/src/components/InfoTip.jsx');
    const outer = document.createElement('div');
    const header = document.createElement('div');
    const siblingTicker = document.createElement('div');
    const siblingBody = document.createElement('div');
    const btn = document.createElement('button');
    const panel = document.createElement('div');
    const panelInner = document.createElement('div');

    panel.appendChild(panelInner);
    header.appendChild(btn);
    header.appendChild(panel);
    outer.appendChild(siblingTicker);
    outer.appendChild(header);
    outer.appendChild(siblingBody);
    document.body.appendChild(outer);

    try {
      assert.equal(isInfoTipScrollAncestor(window, btn, panel), true);
      assert.equal(isInfoTipScrollAncestor(document, btn, panel), true);
      assert.equal(isInfoTipScrollAncestor(outer, btn, panel), true);
      assert.equal(isInfoTipScrollAncestor(header, btn, panel), true);

      // Unrelated sibling elements & self/panel-interior must NEVER dismiss the tooltip
      assert.equal(isInfoTipScrollAncestor(siblingTicker, btn, panel), false);
      assert.equal(isInfoTipScrollAncestor(siblingBody, btn, panel), false);
      assert.equal(isInfoTipScrollAncestor(btn, btn, panel), false);
      assert.equal(isInfoTipScrollAncestor(panel, btn, panel), false);
      assert.equal(isInfoTipScrollAncestor(panelInner, btn, panel), false);
    } finally {
      outer.remove();
    }
  });

  test('2. "How Governance Works" popup stays open during live activity ticker & sibling body scrolls, and closes via X, toggle, Escape, outside click, or sibling InfoTip', async () => {
    const { default: GovernancePanel } = await loadJsxModule(
      'client/src/components/GovernancePanel.jsx'
    );

    let panelCloseCalls = 0;
    const view = RTL.render(
      React.createElement(
        'div',
        null,
        React.createElement('div', {
          className: 'desktop-live-ticker-scroller',
          'data-testid': 'mock-live-ticker'
        }),
        React.createElement(GovernancePanel, {
          user: { id: 'google:123', email: 'owner@example.com', name: 'Owner' },
          isMobile: false,
          onOpenActivities: () => {},
          onClose: () => {
            panelCloseCalls += 1;
          }
        })
      )
    );

    const tickerEl = view.getByTestId('mock-live-ticker');
    tickerEl.getBoundingClientRect = () => ({
      top: 0,
      bottom: 44,
      left: 0,
      right: 1280,
      width: 1280,
      height: 44
    });

    const infoBtn = await view.findByRole('button', { name: 'Info: How Governance Works' });
    infoBtn.getBoundingClientRect = () => ({
      top: 90,
      bottom: 108,
      left: 340,
      right: 358,
      width: 18,
      height: 18
    });

    // Open "How Governance Works"
    RTL.fireEvent.click(infoBtn);
    assert.equal(infoBtn.getAttribute('aria-expanded'), 'true');
    const tooltip = view.getByRole('tooltip');
    assert.match(tooltip.textContent || '', /Governance is your control center/i);
    tooltip.getBoundingClientRect = () => ({
      top: 115,
      bottom: 245,
      left: 340,
      right: 635,
      width: 295,
      height: 130
    });

    // Simulate 25 continuous animation-frame scrolls on the top live ticker bar (capture phase on document)
    for (let i = 1; i <= 25; i += 1) {
      tickerEl.scrollLeft = i * 4;
      RTL.fireEvent.scroll(tickerEl);
    }
    assert.ok(
      view.queryByRole('tooltip'),
      'Tooltip must remain readable while the desktop live activity ticker auto-scrolls'
    );
    assert.equal(infoBtn.getAttribute('aria-expanded'), 'true');

    // Simulate scrolling a sibling body container below .gov-header
    const siblingPane = document.createElement('div');
    siblingPane.className = 'gov-main';
    siblingPane.getBoundingClientRect = () => ({
      top: 160,
      bottom: 740,
      left: 220,
      right: 1060,
      width: 840,
      height: 580
    });
    siblingPane.scrollTop = 320;
    view.container.appendChild(siblingPane);
    RTL.fireEvent.scroll(siblingPane);
    assert.ok(
      view.queryByRole('tooltip'),
      'Scrolling a sibling proposal pane below the fixed Governance header must NOT close the tooltip'
    );

    // Clicking inside the tooltip text while reading keeps it open
    RTL.fireEvent.click(tooltip);
    assert.ok(view.queryByRole('tooltip'), 'Clicking inside the tooltip must keep it open');

    // Close #1: explicit ✕ close button
    const closeBtn = view.getByRole('button', { name: 'Close How Governance Works tooltip' });
    RTL.fireEvent.click(closeBtn);
    assert.equal(view.queryByRole('tooltip'), null, 'Close X button must dismiss tooltip');
    assert.equal(infoBtn.getAttribute('aria-expanded'), 'false');

    // Close #2: toggling the "i" button a second time
    RTL.fireEvent.click(infoBtn);
    assert.ok(view.getByRole('tooltip'));
    RTL.fireEvent.click(infoBtn);
    assert.equal(view.queryByRole('tooltip'), null, 'Clicking "i" again must toggle tooltip closed');

    // Close #3: pressing Escape dismisses ONLY the tooltip (not the entire Governance panel)
    RTL.fireEvent.click(infoBtn);
    assert.ok(view.getByRole('tooltip'));
    RTL.fireEvent.keyDown(window, { key: 'Escape' });
    assert.equal(view.queryByRole('tooltip'), null, 'Escape must close tooltip');
    assert.equal(panelCloseCalls, 0, 'Escape while tooltip is open must NOT close GovernancePanel');

    // Close #4: clicking outside dismisses tooltip
    RTL.fireEvent.click(infoBtn);
    assert.ok(view.getByRole('tooltip'));
    RTL.fireEvent.click(document.body);
    assert.equal(view.queryByRole('tooltip'), null, 'Outside click must dismiss tooltip');

    // Close #5: opening another header InfoTip switches cleanly to the new tooltip
    RTL.fireEvent.click(infoBtn);
    assert.match(view.getByRole('tooltip').textContent || '', /control center/i);
    const activitiesTipBtn = view.getByRole('button', { name: 'Info: Activities & Games' });
    RTL.fireEvent.click(activitiesTipBtn);
    const allTips = view.getAllByRole('tooltip');
    assert.equal(allTips.length, 1);
    assert.match(allTips[0].textContent || '', /Activities Gallery/i);

    view.unmount();
  });

  test('3. InfoTip inside an already-scrolled vertical ancestor ignores minor/horizontal scrolls and closes only when scrolled far past', async () => {
    const { default: InfoTip } = await loadJsxModule('client/src/components/InfoTip.jsx');

    const view = RTL.render(
      React.createElement(
        'div',
        { 'data-testid': 'scroll-box', style: { overflowY: 'auto', height: '400px' } },
        React.createElement(
          InfoTip,
          { title: 'How Governance Works', mode: 'inline' },
          'Detailed governance rules for readers.'
        )
      )
    );

    const scrollBox = view.getByTestId('scroll-box');
    scrollBox.getBoundingClientRect = () => ({
      top: 0,
      bottom: 400,
      left: 0,
      right: 600,
      width: 600,
      height: 400
    });
    // Container is already scrolled down 300px BEFORE user clicks "i"
    scrollBox.scrollTop = 300;
    scrollBox.scrollLeft = 0;

    const btn = view.getByRole('button', { name: 'Info: How Governance Works' });
    btn.getBoundingClientRect = () => ({
      top: 120,
      bottom: 138,
      left: 40,
      right: 58,
      width: 18,
      height: 18
    });

    RTL.fireEvent.click(btn);
    const tip = view.getByRole('tooltip');
    tip.getBoundingClientRect = () => ({
      top: 145,
      bottom: 230,
      left: 40,
      right: 340,
      width: 300,
      height: 85
    });

    // Small 25px vertical scroll (300 -> 325) must keep the tooltip open
    scrollBox.scrollTop = 325;
    RTL.fireEvent.scroll(scrollBox);
    assert.ok(view.queryByRole('tooltip'), 'Minor scroll relative to openScrollTop must stay open');

    // Horizontal-only scroll on the ancestor must NOT trip vertical bounds dismissal
    scrollBox.scrollLeft = 50;
    RTL.fireEvent.scroll(scrollBox);
    assert.ok(view.queryByRole('tooltip'), 'Minor horizontal scroll must keep tooltip open');

    // Scrolling inside the tooltip panel itself must keep it open
    RTL.fireEvent.scroll(tip);
    assert.ok(view.queryByRole('tooltip'), 'Scrolling inside tooltip body must keep it open');

    // Scrolling >= 140px vertically past where the user opened it (300 -> 460) dismisses cleanly
    scrollBox.scrollTop = 460;
    RTL.fireEvent.scroll(scrollBox);
    assert.equal(
      view.queryByRole('tooltip'),
      null,
      'Scrolling >= 140px vertically in the enclosing scroll container must dismiss the tooltip'
    );

    view.unmount();
  });
});
