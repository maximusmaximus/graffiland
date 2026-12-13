import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  applyWelcomeSwipeRubberBand,
  getWelcomeSwipeTrackOffsetPct,
  resolveWelcomeSwipeStep
} from '../client/src/utils/welcomeSwipe.js';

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
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
    outfile: absOut
  });
  return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
}

describe('Intro Steps 1–4 Swipe Carousel (No Next/Back Buttons + Obvious Swipe Cues)', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.welcome-swipe-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('1. Pure welcomeSwipe math computes peeking offsets, rubber-band edge damping, and swipe/flick transitions', () => {
    assert.equal(getWelcomeSwipeTrackOffsetPct(0, 4), 0);
    assert.equal(getWelcomeSwipeTrackOffsetPct(1, 4), -82);
    assert.equal(getWelcomeSwipeTrackOffsetPct(2, 4), -171);
    assert.equal(getWelcomeSwipeTrackOffsetPct(3, 4), -253);

    // Rubber-band resists pulling past start or end, but follows 1:1 in valid directions
    assert.equal(applyWelcomeSwipeRubberBand(100, 0, 4), 26);
    assert.equal(applyWelcomeSwipeRubberBand(-100, 0, 4), -100);
    assert.equal(applyWelcomeSwipeRubberBand(-100, 3, 4), -26);
    assert.equal(applyWelcomeSwipeRubberBand(100, 3, 4), 100);

    // Distance threshold (>= 36px) and fast flick (>= 18px & >= 0.35 px/ms)
    assert.equal(resolveWelcomeSwipeStep({ currentIndex: 0, totalSteps: 4, deltaX: -48, durationMs: 260 }), 1);
    assert.equal(resolveWelcomeSwipeStep({ currentIndex: 1, totalSteps: 4, deltaX: 48, durationMs: 260 }), 0);
    assert.equal(resolveWelcomeSwipeStep({ currentIndex: 0, totalSteps: 4, deltaX: -22, durationMs: 40 }), 1);
    assert.equal(resolveWelcomeSwipeStep({ currentIndex: 0, totalSteps: 4, deltaX: -12, durationMs: 200 }), 0);
    // Clamped at edges
    assert.equal(resolveWelcomeSwipeStep({ currentIndex: 0, totalSteps: 4, deltaX: 120, durationMs: 120 }), 0);
    assert.equal(resolveWelcomeSwipeStep({ currentIndex: 3, totalSteps: 4, deltaX: -120, durationMs: 120 }), 3);
  });

  test('2. FirstVisitWelcomeOverlay removes Next Step / Back buttons and renders obvious peeking cards + swipe cues across Steps 1–4', async () => {
    const { default: FirstVisitWelcomeOverlay } = await loadJsxModule(
      'client/src/components/FirstVisitWelcomeOverlay.jsx'
    );

    const view = RTL.render(
      React.createElement(FirstVisitWelcomeOverlay, {
        isMobile: true,
        onExplore: () => {},
        onSkipToMap: () => {},
        onActivateSensors: () => {}
      })
    );

    // No Next Step or Back step-navigation buttons on Step 1
    assert.equal(view.queryByRole('button', { name: /Next Step/i }), null);
    assert.equal(view.queryByRole('button', { name: /Back/i }), null);

    // Obvious swipe affordances: swipe viewport, all 4 slides in peeking deck, right edge cue, animated swipe hint
    const stage = view.getByTestId('welcome-step-1');
    assert.equal(stage.getAttribute('data-swipeable'), 'true');
    const viewport = view.getByTestId('welcome-swipe-viewport');
    assert.equal(view.getByTestId('welcome-slide-1').getAttribute('data-active'), 'true');
    assert.equal(view.getByTestId('welcome-slide-2').getAttribute('data-active'), 'false');
    assert.equal(view.getByTestId('welcome-slide-3').getAttribute('data-active'), 'false');
    assert.equal(view.getByTestId('welcome-slide-4').getAttribute('data-active'), 'false');
    assert.ok(view.container.querySelector('.welcome-swipe-edge-cue.is-right'));
    assert.equal(view.container.querySelector('.welcome-swipe-edge-cue.is-left'), null);
    assert.ok(view.container.querySelector('.welcome-swipe-nudge-wrap.has-intro-nudge'));
    assert.equal(view.getByTestId('welcome-step-badge').textContent.trim(), 'Step 1 of 4');
    assert.match(view.getByTestId('welcome-swipe-hint').textContent, /Swipe left · Step 1 of 4/i);
    assert.equal(
      view.getByTestId('welcome-slide-2').querySelector('.welcome-slide-peek-badge')?.textContent?.trim(),
      '2/4'
    );

    // Pointer/mouse drag swipe left -> Step 2 (and removes intro nudge + shows both left & right edge cues)
    RTL.fireEvent.pointerDown(viewport, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 300, clientY: 160 });
    RTL.fireEvent.pointerMove(viewport, { pointerId: 1, pointerType: 'mouse', clientX: 160, clientY: 164 });
    RTL.fireEvent.pointerUp(viewport, { pointerId: 1, pointerType: 'mouse', clientX: 140, clientY: 164 });

    assert.ok(view.getByTestId('welcome-step-2'));
    assert.equal(view.getByTestId('welcome-slide-2').getAttribute('data-active'), 'true');
    assert.equal(view.queryByRole('button', { name: /Next Step/i }), null);
    assert.equal(view.queryByRole('button', { name: /Back/i }), null);
    assert.ok(view.container.querySelector('.welcome-swipe-edge-cue.is-left'));
    assert.ok(view.container.querySelector('.welcome-swipe-edge-cue.is-right'));
    assert.equal(view.container.querySelector('.welcome-swipe-nudge-wrap.has-intro-nudge'), null);
    assert.equal(view.getByTestId('welcome-step-badge').textContent.trim(), 'Step 2 of 4');
    assert.match(view.getByTestId('welcome-swipe-hint').textContent, /Swipe left or right · Step 2 of 4/i);

    // Touch swipe left -> Step 3
    RTL.fireEvent.touchStart(viewport, { touches: [{ clientX: 280, clientY: 150 }] });
    RTL.fireEvent.touchMove(viewport, { touches: [{ clientX: 130, clientY: 155 }] });
    RTL.fireEvent.touchEnd(viewport, { changedTouches: [{ clientX: 120, clientY: 155 }] });

    assert.ok(view.getByTestId('welcome-step-3'));
    assert.equal(view.getByTestId('welcome-slide-3').getAttribute('data-active'), 'true');
    assert.equal(view.getByTestId('welcome-step-badge').textContent.trim(), 'Step 3 of 4');
    assert.match(view.getByTestId('welcome-swipe-hint').textContent, /Swipe left or right · Step 3 of 4/i);

    // Vertical scroll drag must NOT advance steps
    RTL.fireEvent.touchStart(viewport, { touches: [{ clientX: 200, clientY: 280 }] });
    RTL.fireEvent.touchMove(viewport, { touches: [{ clientX: 192, clientY: 120 }] });
    RTL.fireEvent.touchEnd(viewport, { changedTouches: [{ clientX: 192, clientY: 120 }] });
    assert.ok(view.getByTestId('welcome-step-3'));

    // Horizontal trackpad wheel swipe -> Step 4
    RTL.fireEvent.wheel(viewport, { deltaX: 60, deltaY: 2 });
    assert.ok(view.getByTestId('welcome-step-4'));
    assert.equal(view.getByTestId('welcome-slide-4').getAttribute('data-active'), 'true');
    assert.ok(view.getByTestId('welcome-sensors-checklist'));
    assert.ok(view.getByTestId('welcome-get-started-btn'));
    assert.equal(view.queryByRole('button', { name: /Next Step/i }), null);
    assert.equal(view.queryByRole('button', { name: /Back/i }), null);
    assert.equal(view.container.querySelector('.welcome-swipe-edge-cue.is-right'), null);
    assert.ok(view.container.querySelector('.welcome-swipe-edge-cue.is-left'));
    assert.equal(view.getByTestId('welcome-step-badge').textContent.trim(), 'Step 4 of 4');
    assert.match(view.getByTestId('welcome-swipe-hint').textContent, /Swipe right to review · Step 4 of 4/i);

    // Clicking peeking Step 3 card navigates smoothly back to Step 3
    RTL.fireEvent.click(view.getByTestId('welcome-slide-3'));
    assert.ok(view.getByTestId('welcome-step-3'));

    // Opening an InfoTip "i" inside Step 3 works cleanly and swiping closes it
    const stepInfoBtn = view.getByRole('button', { name: /Info: Sharing, Pairing & Sale Split/i });
    RTL.fireEvent.click(stepInfoBtn);
    assert.ok(view.getByRole('tooltip'));
    RTL.fireEvent.touchStart(viewport, { touches: [{ clientX: 100, clientY: 150 }] });
    RTL.fireEvent.touchMove(viewport, { touches: [{ clientX: 260, clientY: 152 }] });
    RTL.fireEvent.touchEnd(viewport, { changedTouches: [{ clientX: 270, clientY: 152 }] });
    assert.ok(view.getByTestId('welcome-step-2'));
    assert.equal(view.queryByRole('tooltip'), null);

    cleanup();
  });
});
