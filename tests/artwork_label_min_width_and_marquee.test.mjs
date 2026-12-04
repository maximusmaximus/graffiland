import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { computeSideArtworkCallouts } from '../client/src/utils/map3dLabelOverlay.js';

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
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('Land Item Artwork Callout Labels: 50% Minimum Visible Text & Marquee Scrolling', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-art-label-scroll-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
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
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('computeSideArtworkCallouts budgets owner action buttons and keeps at least 1/2 of the title text visible', () => {
    const ownerExtraChrome = 3 * 34 + 4; // Edit + Delete + Copy buttons on desktop
    const callouts = computeSideArtworkCallouts({
      sculptures: [
        { id: 'sc-mushroom', title: 'Mushroom Garden', lat: 39.7285, lng: -121.8375 },
        {
          id: 'sc-sebuh',
          title: 'SEBUH — Sky-High 3D Portrait',
          lat: 39.7284,
          lng: -121.8376
        },
        {
          id: 'sc-long',
          title: 'Super Mega Colossal Interactive Downtown Neon Light Sculpture',
          lat: 39.7286,
          lng: -121.8374
        }
      ],
      viewportWidth: 1200,
      viewportHeight: 700,
      getExtraChromePx: () => ownerExtraChrome,
      projectScreenPt: (_lng, _lat, _alt, sc) => {
        if (sc.id === 'sc-sebuh') return { x: 420, y: 420 };
        if (sc.id === 'sc-mushroom') return { x: 760, y: 340 };
        return { x: 780, y: 260 };
      }
    });

    assert.equal(callouts.length, 3);
    const mushroom = callouts.find((c) => c.sculptureId === 'sc-mushroom');
    const sebuh = callouts.find((c) => c.sculptureId === 'sc-sebuh');
    const longOne = callouts.find((c) => c.sculptureId === 'sc-long');

    // Mushroom Garden must NEVER be smooshed down to 1 letter — full title fits alongside all 4 buttons
    assert.ok(
      mushroom.width >= 250,
      `Expected Mushroom Garden callout width >= 250px with owner buttons, got ${mushroom.width}`
    );
    assert.equal(mushroom.visibleTitleRatio, 1, 'Mushroom Garden should be 100% visible');

    // SEBUH and even a 61-char mega title keep >= 50% text visible AND flag titleOverflowPx for scrolling
    assert.ok(
      sebuh.visibleTitleRatio >= 0.5,
      `Expected >= 50% visible title for SEBUH, got ${sebuh.visibleTitleRatio}`
    );
    assert.ok(
      longOne.visibleTitleRatio >= 0.5,
      `Expected >= 50% visible title for 61-char title, got ${longOne.visibleTitleRatio}`
    );
    assert.ok(
      longOne.titleOverflowPx > 0,
      'Long overflowing title must report positive titleOverflowPx so marquee scrolling activates'
    );

    // Left and right columns must never horizontally overlap
    const lefts = callouts.filter((c) => c.side === 'left');
    const rights = callouts.filter((c) => c.side === 'right');
    for (const l of lefts) {
      for (const r of rights) {
        assert.ok(l.x + l.width <= r.x, 'Left and right callout columns must stay separated');
      }
    }
  });

  test('ScrollingCalloutTitle stays static when fitting and activates marquee scrolling when overflowing', async () => {
    const { default: ScrollingCalloutTitle } = await loadJsxModule(
      'client/src/components/ScrollingCalloutTitle.jsx'
    );

    // Case 1: Fits cleanly (no estimated overflow)
    const fitView = RTL.render(
      React.createElement(ScrollingCalloutTitle, {
        text: 'Mushroom Garden',
        className: 'plot-iso-callout-title',
        estimatedOverflowPx: 0
      })
    );
    const fitWrap = fitView.container.querySelector('.callout-marquee-wrap');
    assert.equal(fitWrap.getAttribute('data-scrolling'), 'false');
    assert.ok(!fitWrap.className.includes('is-scrolling'));
    cleanup();

    // Case 2: Overflows -> activates marquee with CSS distance & duration custom properties
    const scrollView = RTL.render(
      React.createElement(ScrollingCalloutTitle, {
        text: 'SEBUH — Sky-High 3D Portrait Extended Edition',
        className: 'plot-iso-callout-title',
        estimatedOverflowPx: 92
      })
    );
    const scrollWrap = scrollView.container.querySelector('.callout-marquee-wrap');
    assert.equal(scrollWrap.getAttribute('data-scrolling'), 'true');
    assert.ok(scrollWrap.className.includes('is-scrolling'));
    assert.equal(scrollWrap.style.getPropertyValue('--callout-scroll-dist'), '-100px');
    assert.ok(
      parseFloat(scrollWrap.style.getPropertyValue('--callout-scroll-duration')) >= 4.5,
      'Scroll duration must be calm and legible'
    );
    cleanup();
  });

  test('MobileIsometricMap, PlotVisitView & CSS wire getExtraChromePx and marquee keyframes', () => {
    const isoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    const plotSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    assert.ok(isoSrc.includes('getExtraChromePx'), 'MobileIsometricMap must budget owner buttons');
    assert.ok(isoSrc.includes('ScrollingCalloutTitle'), 'MobileIsometricMap must use ScrollingCalloutTitle');
    assert.ok(plotSrc.includes('getExtraChromePx'), 'PlotVisitView must budget owner buttons');
    assert.ok(plotSrc.includes('ScrollingCalloutTitle'), 'PlotVisitView must use ScrollingCalloutTitle');
    assert.ok(css.includes('@keyframes callout-title-scroll'), 'CSS must define callout marquee animation');
  });
});
