import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const ROOT = process.cwd();

describe('LaunchSplashOverlay Kinetic Brand Intro (React + jsdom + CSS)', () => {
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
      define: { 'import.meta.env': '{}' },
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.launch-splash-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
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

  test('zooms in, waits for appReady, brings spray can forward without wordmark in can-focus, fades out, and unmounts cleanly', async () => {
    const { default: LaunchSplashOverlay } = await loadJsxModule(
      'client/src/components/LaunchSplashOverlay.jsx'
    );

    let completedCount = 0;
    const view = RTL.render(
      React.createElement(LaunchSplashOverlay, {
        appReady: false,
        introDurationMs: 40,
        settleHoldMs: 25,
        canFocusDurationMs: 60,
        fadeOutDurationMs: 60,
        onComplete: () => {
          completedCount += 1;
        }
      })
    );

    // Starts in intro phase with official Spray Can mark + SPRAY.LAND wordmark + sparks + synced CSS vars
    const overlay = view.getByTestId('launch-splash-overlay');
    assert.equal(overlay.getAttribute('data-phase'), 'intro');
    assert.equal(overlay.style.getPropertyValue('--launch-intro-ms'), '40ms');
    assert.equal(overlay.style.getPropertyValue('--launch-can-focus-ms'), '60ms');
    assert.equal(overlay.style.getPropertyValue('--launch-fadeout-ms'), '60ms');
    assert.ok(view.getByTestId('brand-logo-mark'));
    assert.ok(view.getByTestId('brand-logo-wordmark'));
    assert.equal(view.getByTestId('launch-splash-mark-layer').getAttribute('data-can-focused'), 'false');
    assert.equal(view.getByTestId('launch-splash-wordmark-layer').getAttribute('data-wordmark-visible'), 'true');
    assert.ok(view.getByTestId('launch-splash-sparks').children.length >= 6);

    // Transitions to settle after introDurationMs and holds while appReady is false
    await RTL.waitFor(() => {
      assert.equal(view.getByTestId('launch-splash-overlay').getAttribute('data-phase'), 'settle');
    });
    assert.equal(completedCount, 0);
    assert.equal(view.getByTestId('launch-splash-wordmark-layer').getAttribute('data-wordmark-visible'), 'true');

    // Once appReady flips true -> enters can-focus (spray can forward, wordmark exited) -> fadeout -> unmounts
    view.rerender(
      React.createElement(LaunchSplashOverlay, {
        appReady: true,
        introDurationMs: 40,
        settleHoldMs: 25,
        canFocusDurationMs: 60,
        fadeOutDurationMs: 60,
        onComplete: () => {
          completedCount += 1;
        }
      })
    );

    await RTL.waitFor(() => {
      const el = view.getByTestId('launch-splash-overlay');
      assert.equal(el.getAttribute('data-phase'), 'can-focus');
      assert.ok(el.classList.contains('is-can-focused'));
      assert.equal(view.getByTestId('launch-splash-mark-layer').getAttribute('data-can-focused'), 'true');
      assert.equal(view.getByTestId('launch-splash-wordmark-layer').getAttribute('data-wordmark-visible'), 'false');
      // Skip hint also hides during can-focus so the spray-can hero frame stays free of all text
      assert.equal(view.getByTestId('launch-splash-skip-hint').getAttribute('data-visible'), 'false');
    });
    assert.equal(completedCount, 0);

    await RTL.waitFor(() => {
      const el = view.getByTestId('launch-splash-overlay');
      assert.equal(el.getAttribute('data-phase'), 'fadeout');
      // Keeps is-can-focused so spray can holds its forward high-contrast pose during fadeout without snapping back
      assert.ok(el.classList.contains('is-can-focused'));
      assert.equal(view.getByTestId('launch-splash-wordmark-layer').getAttribute('data-wordmark-visible'), 'false');
    });

    await RTL.waitFor(() => {
      assert.equal(Boolean(view.queryByTestId('launch-splash-overlay')), false);
      assert.equal(completedCount, 1);
    });
    cleanup();
  });

  test('supports Escape skip (stopping propagation), queued skip while booting, armed pointerdown skip without snap-back, and replay event', async () => {
    const {
      default: LaunchSplashOverlay,
      requestLaunchSplashReplay
    } = await loadJsxModule('client/src/components/LaunchSplashOverlay.jsx');

    let completedCount = 0;
    let bubbleEscCalls = 0;
    const onBubbleEsc = (e) => {
      if (e.key === 'Escape') bubbleEscCalls += 1;
    };
    dom.window.addEventListener('keydown', onBubbleEsc, false);

    try {
      const view = RTL.render(
        React.createElement(LaunchSplashOverlay, {
          appReady: false,
          introDurationMs: 400,
          settleHoldMs: 300,
          canFocusDurationMs: 400,
          fadeOutDurationMs: 400,
          skipFadeOutMs: 45,
          skipArmDelayMs: 80,
          onComplete: () => {
            completedCount += 1;
          }
        })
      );

      // Press Escape while appReady=false -> queues skip without dismissing into a blank boot backdrop
      RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
      assert.equal(bubbleEscCalls, 0, 'Escape should not bubble to underlying modals while splash is active');
      assert.equal(view.getByTestId('launch-splash-overlay').getAttribute('data-phase'), 'intro');

      // Once appReady flips true -> flushes queued skip immediately with fast skipFadeOutMs
      view.rerender(
        React.createElement(LaunchSplashOverlay, {
          appReady: true,
          introDurationMs: 400,
          settleHoldMs: 300,
          canFocusDurationMs: 400,
          fadeOutDurationMs: 400,
          skipFadeOutMs: 45,
          skipArmDelayMs: 80,
          onComplete: () => {
            completedCount += 1;
          }
        })
      );

      await RTL.waitFor(() => {
        const el = view.getByTestId('launch-splash-overlay');
        assert.equal(el.getAttribute('data-phase'), 'fadeout');
        assert.equal(el.getAttribute('data-skipped'), 'true');
        assert.equal(el.style.getPropertyValue('--launch-fadeout-ms'), '45ms');
      });

      await RTL.waitFor(() => {
        assert.equal(Boolean(view.queryByTestId('launch-splash-overlay')), false);
        assert.equal(completedCount, 1);
      });

      // Trigger global replay event after splash unmounted -> remounts cleanly at intro
      RTL.act(() => {
        assert.equal(requestLaunchSplashReplay(), true);
      });

      const replayed = view.getByTestId('launch-splash-overlay');
      assert.equal(replayed.getAttribute('data-phase'), 'intro');
      assert.equal(replayed.getAttribute('data-skipped'), 'false');
      assert.equal(replayed.getAttribute('data-replay-count'), '1');

      // Pointerdown during skipArmDelayMs grace window must NOT immediately dismiss the replayed splash
      RTL.act(() => {
        dom.window.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
      });
      assert.equal(view.getByTestId('launch-splash-overlay').getAttribute('data-phase'), 'intro');

      // Wait until pointer skip arms, then tap skips smoothly to fadeout -> done
      await new Promise((r) => setTimeout(r, 110));
      RTL.act(() => {
        dom.window.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }));
      });

      await RTL.waitFor(() => {
        const el = view.getByTestId('launch-splash-overlay');
        assert.equal(el.getAttribute('data-phase'), 'fadeout');
        assert.equal(el.getAttribute('data-skipped'), 'true');
      });

      await RTL.waitFor(() => {
        assert.equal(Boolean(view.queryByTestId('launch-splash-overlay')), false);
        assert.equal(completedCount, 2);
      });
    } finally {
      dom.window.removeEventListener('keydown', onBubbleEsc, false);
      cleanup();
    }
  });

  test('skipping mid can-focus keeps is-can-focused so spray can never snaps back during fadeout', async () => {
    const { default: LaunchSplashOverlay } = await loadJsxModule(
      'client/src/components/LaunchSplashOverlay.jsx'
    );

    const view = RTL.render(
      React.createElement(LaunchSplashOverlay, {
        appReady: true,
        introDurationMs: 25,
        settleHoldMs: 15,
        canFocusDurationMs: 600,
        fadeOutDurationMs: 400,
        skipFadeOutMs: 55,
        skipArmDelayMs: 0
      })
    );

    await RTL.waitFor(() => {
      assert.equal(view.getByTestId('launch-splash-overlay').getAttribute('data-phase'), 'can-focus');
    });

    RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });

    await RTL.waitFor(() => {
      const el = view.getByTestId('launch-splash-overlay');
      assert.equal(el.getAttribute('data-phase'), 'fadeout');
      assert.equal(el.getAttribute('data-skipped'), 'true');
      assert.ok(el.classList.contains('is-can-focused'));
      assert.equal(view.getByTestId('launch-splash-wordmark-layer').getAttribute('data-wordmark-visible'), 'false');
    });
    cleanup();
  });

  test('default intro zoom completes in under a second (< 1000ms) with longer spray-can hold and snappier fadeout', async () => {
    const { default: LaunchSplashOverlay } = await loadJsxModule(
      'client/src/components/LaunchSplashOverlay.jsx'
    );

    const view = RTL.render(React.createElement(LaunchSplashOverlay, { appReady: false }));
    const overlay = view.getByTestId('launch-splash-overlay');
    const introMs = Number.parseFloat(overlay.style.getPropertyValue('--launch-intro-ms'));
    const canFocusMs = Number.parseFloat(overlay.style.getPropertyValue('--launch-can-focus-ms'));
    const fadeOutMs = Number.parseFloat(overlay.style.getPropertyValue('--launch-fadeout-ms'));

    assert.equal(introMs, 740);
    assert.ok(introMs > 0 && introMs < 1000, `Expected default introDurationMs < 1000ms, got ${introMs}ms`);
    assert.equal(canFocusMs, 780);
    assert.equal(fadeOutMs, 380);
    cleanup();
  });

  test('InfoTermsModal exposes Replay Intro button wired to requestLaunchSplashReplay', () => {
    const src = fs.readFileSync(path.join(ROOT, 'client/src/components/InfoTermsModal.jsx'), 'utf8');
    assert.ok(src.includes("import { requestLaunchSplashReplay } from './LaunchSplashOverlay.jsx';"));
    assert.ok(src.includes('data-testid="info-replay-splash-btn"'));
    assert.ok(src.includes('Replay Intro'));
    assert.ok(src.includes('requestLaunchSplashReplay()'));
  });

  test('CSS defines sub-second outside-viewport zoom, sharp pixel shadows (wordmark + boot fallback), longer spray-can hold, skip hint hiding, and reduced-motion support', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    // Matching sharp pixel drop shadow on the Suspense "Loading SPRAY.LAND" fallback text
    assert.match(
      css,
      /\.app-boot-loading-fallback \.land-models-loading-text\s*\{[\s\S]*text-shadow:[\s\S]*1px 1px 0px rgba\(0,\s*0,\s*0[\s\S]*2px 2px 0px rgba\(0,\s*0,\s*0/
    );
    assert.ok(css.includes('.info-guide-footer-actions'));

    const startIdx = css.indexOf('/* ---------- Kinetic Site Launch Splash');
    assert.ok(startIdx >= 0, 'Launch splash CSS section must exist');
    const endIdx = css.indexOf('/* Desktop Pinch-to-Zoom', startIdx);
    const section = endIdx > startIdx ? css.slice(startIdx, endIdx) : css.slice(startIdx);

    // Non-blocking overlay and unclipped stage for outside-viewport zoom
    assert.ok(section.includes('.launch-splash-overlay'));
    assert.ok(section.includes('pointer-events: none;'));
    assert.ok(section.includes('overflow: visible;'));
    assert.ok(section.includes('--launch-intro-ms, 740ms'));
    assert.ok(section.includes('--launch-can-focus-ms, 780ms'));
    assert.ok(section.includes('--launch-fadeout-ms, 380ms'));

    // Skip hint stays non-blocking and hides cleanly during can-focus & fadeout
    assert.ok(section.includes('.launch-splash-skip-hint'));
    assert.match(section, /\.launch-splash-overlay\.is-can-focused \.launch-splash-skip-hint[\s\S]*opacity:\s*0;[\s\S]*visibility:\s*hidden;/);

    // Sharp few-pixel hard drop shadow on the wordmark SVG text (0px blur stepped offset)
    assert.match(section, /drop-shadow\(1px 1px 0px rgba\(0,\s*0,\s*0/);
    assert.match(section, /drop-shadow\(3px 3px 0px rgba\(3,\s*6,\s*14/);

    // Sub-second zoom inward from outside the viewport (scale >= 5)
    assert.ok(section.includes('@keyframes launchMarkZoomIn'));
    assert.match(section, /@keyframes launchMarkZoomIn[\s\S]*scale\(6\.8\)/);
    assert.ok(section.includes('@keyframes launchWordmarkZoomIn'));
    assert.match(section, /@keyframes launchWordmarkZoomIn[\s\S]*scale\(5\.8\)/);

    // Spray can comes forward from its resting recessed location (scale 0.64, opacity 0.34, blur 1.2px)
    // reaches full focus early (44%/58%) and holds native 1:1 sharp (blur 0px), high-contrast (contrast 1.28) to 100%
    assert.ok(section.includes('@keyframes launchMarkComeForward'));
    assert.match(section, /\.launch-splash-overlay\.is-can-focused \.launch-splash-mark-layer[\s\S]*z-index:\s*3;/);
    assert.match(section, /@keyframes launchMarkComeForward[\s\S]*0%\s*\{[\s\S]*scale\(0\.64\)[\s\S]*opacity:\s*0\.34;[\s\S]*blur\(1\.2px\)/);
    assert.match(section, /@keyframes launchMarkComeForward[\s\S]*44%\s*\{[\s\S]*scale\(1\.035\)/);
    assert.match(section, /@keyframes launchMarkComeForward[\s\S]*58%\s*\{[\s\S]*scale\(1\)/);
    assert.match(section, /@keyframes launchMarkComeForward[\s\S]*100%\s*\{[\s\S]*scale\(1\)[\s\S]*opacity:\s*1;[\s\S]*contrast\(1\.28\)[\s\S]*blur\(0px\)/);

    // Wordmark hides completely during can-focus & fadeout
    assert.ok(section.includes('@keyframes launchWordmarkExit'));
    assert.match(section, /\.launch-splash-overlay\.is-can-focused \.launch-splash-wordmark-layer[\s\S]*launchWordmarkExit/);
    assert.match(section, /@keyframes launchWordmarkExit[\s\S]*100%\s*\{[\s\S]*opacity:\s*0;[\s\S]*visibility:\s*hidden;/);

    // Accessible reduced-motion fallback
    assert.ok(section.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(section.includes('@keyframes launchMarkZoomInReduced'));
    assert.ok(section.includes('@keyframes launchMarkComeForwardReduced'));
  });
});
