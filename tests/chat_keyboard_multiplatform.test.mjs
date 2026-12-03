import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  computeFallbackKeyboardInset,
  computeVisualViewportLayout,
  isCoarseTouchMobileViewport
} from '../client/src/utils/visualViewportMetrics.js';
import { saveLocalRoomKey } from '../client/src/utils/chatCrypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createMockVisualViewport(width, height) {
  const listeners = new Map();
  return {
    width,
    height,
    offsetTop: 0,
    offsetLeft: 0,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emit(type) {
      for (const fn of listeners.get(type) || []) fn();
    }
  };
}

function createMockVirtualKeyboard() {
  const listeners = new Map();
  const vk = {
    overlaysContent: false,
    boundingRect: { x: 0, y: 0, width: 0, height: 0 },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    emitGeometry(height, width = 412) {
      vk.boundingRect = { x: 0, y: 0, width, height };
      for (const fn of listeners.get('geometrychange') || []) {
        fn({ target: vk });
      }
    }
  };
  return vk;
}

function createMockMatchMedia({ coarse = false, fine = !coarse } = {}) {
  return (query) => {
    const q = String(query || '');
    const matches = q.includes('pointer: coarse')
      ? Boolean(coarse)
      : q.includes('pointer: fine')
      ? Boolean(fine)
      : false;
    return {
      matches,
      media: q,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {}
    };
  };
}

describe('Multi-Platform & Multi-Viewport Chat Keyboard Layout Metrics', () => {
  test('1. computeVisualViewportLayout resolves tightest visible height across iOS Safari, Android resizes-content, stale visualViewport (Samsung Bottom Bar), clientHeight shrink, tablets & desktop', () => {
    // iPhone SE (375x667) iOS Safari resizes-visual + offsetTop
    const iphoneSe = computeVisualViewportLayout(
      {
        innerWidth: 375,
        innerHeight: 667,
        visualViewport: { width: 375, height: 330, offsetTop: 44, offsetLeft: 0 }
      },
      { baselineHeight: 667, inputFocused: true }
    );
    assert.equal(iphoneSe.height, 330);
    assert.equal(iphoneSe.top, 44);
    assert.equal(iphoneSe.keyboardInset, 337);
    assert.equal(iphoneSe.keyboardOpen, true);

    // iPhone 15 Pro Max (430x932) iOS Safari
    const iphone15ProMax = computeVisualViewportLayout(
      {
        innerWidth: 430,
        innerHeight: 932,
        visualViewport: { width: 430, height: 470, offsetTop: 62, offsetLeft: 0 }
      },
      { baselineHeight: 932, inputFocused: true }
    );
    assert.equal(iphone15ProMax.height, 470);
    assert.equal(iphone15ProMax.top, 62);
    assert.equal(iphone15ProMax.keyboardOpen, true);

    // Samsung Galaxy S24 (412x915) Android Chrome Bottom Address Bar:
    // innerHeight shrinks to 490 while visualViewport.height stays stale at 915!
    const samsungStaleVv = computeVisualViewportLayout(
      {
        innerWidth: 412,
        innerHeight: 490,
        visualViewport: { width: 412, height: 915, offsetTop: 0, offsetLeft: 0 }
      },
      { baselineHeight: 915, inputFocused: true }
    );
    assert.equal(samsungStaleVv.height, 490, 'Must prefer shrunk innerHeight over stale visualViewport.height');
    assert.equal(samsungStaleVv.keyboardInset, 425);
    assert.equal(samsungStaleVv.keyboardOpen, true);

    // Android Chrome where BOTH innerHeight and visualViewport.height lag at 915,
    // but documentElement.clientHeight shrank to 485
    const clientHeightShrunk = computeVisualViewportLayout(
      {
        innerWidth: 412,
        innerHeight: 915,
        visualViewport: { width: 412, height: 915, offsetTop: 0, offsetLeft: 0 }
      },
      {
        baselineHeight: 915,
        inputFocused: true,
        doc: { documentElement: { clientHeight: 485 } }
      }
    );
    assert.equal(clientHeightShrunk.height, 485);
    assert.equal(clientHeightShrunk.keyboardInset, 430);
    assert.equal(clientHeightShrunk.keyboardOpen, true);

    // Unexpanded JSDOM clientHeight=0 must be ignored
    const jsdomStub = computeVisualViewportLayout(
      {
        innerWidth: 390,
        innerHeight: 844,
        visualViewport: { width: 390, height: 844, offsetTop: 0, offsetLeft: 0 }
      },
      {
        baselineHeight: 844,
        inputFocused: false,
        doc: { documentElement: { clientHeight: 0 } }
      }
    );
    assert.equal(jsdomStub.height, 844);
    assert.equal(jsdomStub.keyboardOpen, false);

    // Landscape phone (844x390) with soft keyboard shrinking height to 200
    const landscapePhone = computeVisualViewportLayout(
      {
        innerWidth: 844,
        innerHeight: 200,
        visualViewport: { width: 844, height: 200, offsetTop: 0, offsetLeft: 0 }
      },
      { baselineHeight: 390, inputFocused: true }
    );
    assert.equal(landscapePhone.height, 200);
    assert.equal(landscapePhone.keyboardOpen, true);

    // iPad Portrait (768x1024) with keyboard shrinking to 620
    const ipad = computeVisualViewportLayout(
      {
        innerWidth: 768,
        innerHeight: 1024,
        visualViewport: { width: 768, height: 620, offsetTop: 0, offsetLeft: 0 }
      },
      { baselineHeight: 1024, inputFocused: true }
    );
    assert.equal(ipad.height, 620);
    assert.equal(ipad.keyboardInset, 404);
    assert.equal(ipad.keyboardOpen, true);

    // Desktop (1440x900)
    const desktop = computeVisualViewportLayout(
      {
        innerWidth: 1440,
        innerHeight: 900,
        visualViewport: { width: 1440, height: 900, offsetTop: 0, offsetLeft: 0 }
      },
      { baselineHeight: 900, inputFocused: true }
    );
    assert.equal(desktop.height, 900);
    assert.equal(desktop.keyboardOpen, false);
  });

  test('2. isCoarseTouchMobileViewport and computeFallbackKeyboardInset engage ONLY on zero-resize touch phones and never double-pad or trigger on desktop/tablets', () => {
    // Coarse touch phones match
    assert.equal(
      isCoarseTouchMobileViewport(
        { innerWidth: 412, innerHeight: 915, matchMedia: createMockMatchMedia({ coarse: true }) },
        { maxTouchPoints: 5 }
      ),
      true
    );
    assert.equal(
      isCoarseTouchMobileViewport(
        { innerWidth: 844, innerHeight: 390, matchMedia: createMockMatchMedia({ coarse: true }) },
        { maxTouchPoints: 5 }
      ),
      true
    );

    // Desktop, touchscreen Windows laptop (pointer: fine), and iPad/tablet do NOT match
    assert.equal(
      isCoarseTouchMobileViewport(
        { innerWidth: 1440, innerHeight: 900, matchMedia: createMockMatchMedia({ coarse: false, fine: true }) },
        { maxTouchPoints: 0 }
      ),
      false
    );
    assert.equal(
      isCoarseTouchMobileViewport(
        { innerWidth: 1366, innerHeight: 768, matchMedia: createMockMatchMedia({ coarse: false, fine: true }) },
        { maxTouchPoints: 10 }
      ),
      false
    );
    assert.equal(
      isCoarseTouchMobileViewport(
        { innerWidth: 768, innerHeight: 1024, matchMedia: createMockMatchMedia({ coarse: true }) },
        { maxTouchPoints: 5 }
      ),
      false
    );

    // Zero-resize Samsung Galaxy S24 (412x915) -> lifts composer cleanly (~403px, leaving ~512px visible)
    const galaxyLift = computeFallbackKeyboardInset({
      baselineHeight: 915,
      viewportWidth: 412,
      viewportHeight: 915,
      isCoarseTouch: true,
      inputFocused: true
    });
    assert.ok(galaxyLift >= 380 && galaxyLift <= 420, `Expected ~403px lift on Galaxy S24, got ${galaxyLift}`);

    // Zero-resize iPhone SE (375x667) -> ~293px lift, leaving >= 370px visible
    const seLift = computeFallbackKeyboardInset({
      baselineHeight: 667,
      viewportWidth: 375,
      viewportHeight: 667,
      isCoarseTouch: true,
      inputFocused: true
    });
    assert.ok(seLift >= 290 && seLift <= 320, `Expected ~293px lift on iPhone SE, got ${seLift}`);
    assert.ok(667 - seLift >= 210);

    // Zero-resize Landscape phone (844x390) -> clamped to leave >= 210px visible
    const landscapeLift = computeFallbackKeyboardInset({
      baselineHeight: 390,
      viewportWidth: 844,
      viewportHeight: 390,
      isCoarseTouch: true,
      inputFocused: true
    });
    assert.ok(landscapeLift >= 150 && landscapeLift <= 180, `Expected 150..180px landscape lift, got ${landscapeLift}`);
    assert.ok(390 - landscapeLift >= 210);

    // MUST return 0 whenever ANY native signal is active or previously observed, or unfocused, or desktop
    const zeroCases = [
      { label: 'unfocused', opts: { inputFocused: false } },
      { label: 'desktop', opts: { isCoarseTouch: false } },
      { label: 'viewportShrunk', opts: { viewportShrunk: true } },
      { label: 'vkInsetHeight', opts: { vkInsetHeight: 350 } },
      { label: 'cssViewportShrunk', opts: { cssViewportShrunk: true } },
      { label: 'cssEnvInsetPx', opts: { cssEnvInsetPx: 340 } },
      { label: 'hasObservedNativeResize', opts: { hasObservedNativeResize: true } },
      { label: 'tablet dimensions', opts: { viewportWidth: 768, viewportHeight: 1024, baselineHeight: 1024 } }
    ];
    for (const { label, opts } of zeroCases) {
      const val = computeFallbackKeyboardInset({
        baselineHeight: 915,
        viewportWidth: 412,
        viewportHeight: 915,
        isCoarseTouch: true,
        inputFocused: true,
        ...opts
      });
      assert.equal(val, 0, `Fallback inset must be 0 for case: ${label}`);
    }
  });

  test('3. CSS enforces frame-0 100dvh clamp and non-WebXR env(keyboard-inset-height) lift without breaking WebXR overlay seal', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(
      css,
      /\.modal-backdrop\.chat-board-backdrop\s*\{[\s\S]*?height:\s*100dvh;[\s\S]*?max-height:\s*100dvh;/
    );
    assert.match(
      css,
      /\.modal-backdrop\.chat-board-backdrop\.is-vk-overlay\s*\{[\s\S]*?max-height:\s*none;/
    );
    assert.match(
      css,
      /\.modal-backdrop\.chat-board-backdrop:not\(\.is-viewport-shrunk\)\s+\.chat-board-modal\s*\{[\s\S]*?padding-bottom:\s*max\(var\(--chat-vk-inset,\s*0px\),\s*env\(keyboard-inset-height,\s*0px\)\);/
    );
  });
});

describe('SculptureChatDrawer Multi-Platform Keyboard Docking (React + JSDOM)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;
  let SculptureChatDrawer;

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
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  function mockUnlockedChatApi(boardId = 'sc-multi-kb', userId = 'u-multi-kb') {
    const roomKeyB64 = Buffer.from(new Uint8Array(32).fill(5)).toString('base64');
    saveLocalRoomKey(userId, boardId, 1, roomKeyB64);
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/chat/enter')) {
        return new Response(
          JSON.stringify({
            ok: true,
            initialized: true,
            boardId,
            board: {
              sculptureId: boardId,
              keyEpoch: 1,
              creatorSub: userId,
              hasClue: false
            },
            sight: { distanceMeters: 1.8 },
            isLandHolder: true,
            messages: [],
            pendingRequestsCount: 0,
            pinMeta: { hasPins: false, batchSeq: 0 }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, grants: [], meta: { hasPins: false, batchSeq: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };
  }

  function renderDrawer(boardId = 'sc-multi-kb', userId = 'u-multi-kb') {
    return RTL.render(
      React.createElement(SculptureChatDrawer, {
        sculpture: {
          id: boardId,
          title: 'Twin Palms',
          parcelId: 'GLAND-TP',
          parcelName: 'Twin Palms',
          creatorSub: userId,
          creatorUsername: 'bigdog',
          distanceMeters: 2
        },
        user: { id: userId, username: 'bigdog', name: 'bigdog' },
        location: { lat: 37.7749, lng: -122.4194, altitude: 10 },
        cameraReady: true,
        onRequestLogin: () => {},
        onClose: () => {}
      })
    );
  }

  function configureViewport({ width, height, coarse = true, virtualKeyboard = undefined }) {
    Object.defineProperty(globalThis.window, 'innerWidth', { value: width, configurable: true, writable: true });
    Object.defineProperty(globalThis.window, 'innerHeight', { value: height, configurable: true, writable: true });
    const mockVv = createMockVisualViewport(width, height);
    Object.defineProperty(globalThis.window, 'visualViewport', { value: mockVv, configurable: true, writable: true });
    globalThis.window.matchMedia = createMockMatchMedia({ coarse, fine: !coarse });
    Object.defineProperty(globalThis.navigator, 'maxTouchPoints', {
      value: coarse ? 5 : 0,
      configurable: true
    });
    Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
      value: virtualKeyboard,
      configurable: true
    });
    return mockVv;
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-chat-kb-multi-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    if (!globalThis.Element.prototype.scrollIntoView) {
      globalThis.Element.prototype.scrollIntoView = () => {};
    }
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;

    const mod = await loadJsxModule('client/src/components/SculptureChatDrawer.jsx');
    SculptureChatDrawer = mod.default;
  });

  after(() => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('4. Samsung Android Chrome Bottom Address Bar: shrinks to innerHeight even when visualViewport.height stays stale', async () => {
    configureViewport({ width: 412, height: 915, coarse: true });
    mockUnlockedChatApi('sc-samsung-stale', 'u-samsung');
    const view = renderDrawer('sc-samsung-stale', 'u-samsung');

    try {
      const input = await view.findByTestId('chat-composer-input');
      const backdrop = view.getByTestId('sculpture-chat-backdrop');
      assert.equal(backdrop.style.height, '915px');
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'false');

      // Focus input and shrink window.innerHeight to 490 while visualViewport.height stays stale at 915
      RTL.fireEvent.focus(input);
      await RTL.act(async () => {
        globalThis.window.innerHeight = 490;
        globalThis.window.dispatchEvent(new globalThis.Event('resize'));
      });

      assert.equal(backdrop.style.height, '490px');
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      assert.equal(backdrop.getAttribute('data-keyboard-fallback'), 'false');
      assert.ok(backdrop.className.includes('is-viewport-shrunk'));
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), '0px');
    } finally {
      cleanup();
    }
  });

  test('5. Non-WebXR Android Chrome: passive VirtualKeyboard geometrychange lifts composer even when overlaysContent was not requested', async () => {
    const vk = createMockVirtualKeyboard();
    configureViewport({ width: 412, height: 915, coarse: true, virtualKeyboard: vk });
    mockUnlockedChatApi('sc-passive-vk', 'u-passive-vk');
    const view = renderDrawer('sc-passive-vk', 'u-passive-vk');

    try {
      await view.findByTestId('chat-composer-input');
      const backdrop = view.getByTestId('sculpture-chat-backdrop');
      // Non-WebXR must NOT mutate vk.overlaysContent
      assert.equal(vk.overlaysContent, false);
      assert.equal(backdrop.getAttribute('data-vk-overlay'), 'false');

      // Chrome emits VirtualKeyboard geometrychange (365px) without shrinking visualViewport
      await RTL.act(async () => {
        vk.emitGeometry(365, 412);
      });

      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      assert.equal(backdrop.getAttribute('data-vk-inset'), '365');
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), '365px');
      assert.equal(backdrop.getAttribute('data-keyboard-fallback'), 'false');

      // Dismiss keyboard -> inset clears to 0
      await RTL.act(async () => {
        vk.emitGeometry(0, 412);
      });
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'false');
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), '0px');
    } finally {
      cleanup();
    }
  });

  test('6. Samsung Chrome Bottom Address Bar / Android WebView ZERO-SIGNAL fallback engages while typing, yields immediately to delayed native resize, and clears on blur', async () => {
    const mockVv = configureViewport({ width: 412, height: 915, coarse: true });
    mockUnlockedChatApi('sc-zero-signal', 'u-zero-signal');
    const view = renderDrawer('sc-zero-signal', 'u-zero-signal');

    try {
      const input = await view.findByTestId('chat-composer-input');
      const backdrop = view.getByTestId('sculpture-chat-backdrop');

      // User taps composer and types "I think i did it" while ALL browser APIs report 0 shrink
      await RTL.act(async () => {
        input.focus();
        RTL.fireEvent.focus(input);
        RTL.fireEvent.change(input, { target: { value: 'I think i did it' } });
      });

      // Wait past the 420ms settle window
      await RTL.act(async () => {
        await new Promise((r) => setTimeout(r, 480));
      });

      assert.equal(backdrop.getAttribute('data-keyboard-fallback'), 'true');
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      assert.ok(backdrop.className.includes('is-keyboard-fallback'));
      const fallbackInset = Number(backdrop.getAttribute('data-vk-inset') || '0');
      assert.ok(fallbackInset >= 380 && fallbackInset <= 420, `Expected ~403px fallback inset, got ${fallbackInset}`);
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), `${fallbackInset}px`);

      // If a delayed real native resize finally arrives, fallback MUST immediately clear (zero double-padding!)
      await RTL.act(async () => {
        mockVv.height = 490;
        mockVv.emit('resize');
      });

      assert.equal(backdrop.getAttribute('data-keyboard-fallback'), 'false');
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      assert.equal(backdrop.style.height, '490px');
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), '0px');
    } finally {
      cleanup();
    }

    // Fresh mount: verify blur cleanly clears zero-signal fallback back to 0
    configureViewport({ width: 412, height: 915, coarse: true });
    const view2 = renderDrawer('sc-zero-signal', 'u-zero-signal');
    try {
      const input2 = await view2.findByTestId('chat-composer-input');
      const backdrop2 = view2.getByTestId('sculpture-chat-backdrop');

      await RTL.act(async () => {
        input2.focus();
        RTL.fireEvent.focus(input2);
        await new Promise((r) => setTimeout(r, 480));
      });
      assert.equal(backdrop2.getAttribute('data-keyboard-fallback'), 'true');

      await RTL.act(async () => {
        input2.blur();
        RTL.fireEvent.blur(input2);
      });
      await RTL.waitFor(
        () => {
          assert.equal(backdrop2.getAttribute('data-keyboard-fallback'), 'false');
          assert.equal(backdrop2.getAttribute('data-keyboard-open'), 'false');
          assert.equal(backdrop2.style.getPropertyValue('--chat-vk-inset'), '0px');
        },
        { timeout: 1500 }
      );
    } finally {
      cleanup();
    }
  });

  test('7. WebXR zero-boundingRect fallback protects Pinned Messages composer too, while Desktop never triggers mobile fallback', async () => {
    // Part A: WebXR active + broken vk.boundingRect=0 on Pinned Messages composer
    const vk = createMockVirtualKeyboard();
    globalThis.document.documentElement.classList.add('webxr-ar-active');
    configureViewport({ width: 390, height: 844, coarse: true, virtualKeyboard: vk });
    mockUnlockedChatApi('sc-pins-xr', 'u-pins-xr');
    const viewXr = renderDrawer('sc-pins-xr', 'u-pins-xr');

    try {
      await viewXr.findByTestId('chat-composer-input');
      RTL.fireEvent.click(viewXr.getByTestId('chat-tab-pins'));
      const pinInput = await viewXr.findByTestId('chat-pin-composer-input');
      const backdrop = viewXr.getByTestId('sculpture-chat-backdrop');
      assert.equal(backdrop.getAttribute('data-vk-overlay'), 'true');

      await RTL.act(async () => {
        pinInput.focus();
        RTL.fireEvent.focus(pinInput);
        await new Promise((r) => setTimeout(r, 480));
      });

      assert.equal(backdrop.getAttribute('data-keyboard-fallback'), 'true');
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      const inset = Number(backdrop.getAttribute('data-vk-inset') || '0');
      assert.ok(inset >= 340 && inset <= 400, `Expected ~371px WebXR fallback inset, got ${inset}`);
    } finally {
      cleanup();
      globalThis.document.documentElement.classList.remove('webxr-ar-active');
    }

    // Part B: Desktop (1440x900, pointer: fine) NEVER triggers mobile fallback
    configureViewport({ width: 1440, height: 900, coarse: false });
    mockUnlockedChatApi('sc-desktop-kb', 'u-desktop-kb');
    const viewDesktop = renderDrawer('sc-desktop-kb', 'u-desktop-kb');

    try {
      const input = await viewDesktop.findByTestId('chat-composer-input');
      const backdrop = viewDesktop.getByTestId('sculpture-chat-backdrop');

      await RTL.act(async () => {
        input.focus();
        RTL.fireEvent.focus(input);
        await new Promise((r) => setTimeout(r, 480));
      });

      assert.equal(backdrop.getAttribute('data-keyboard-fallback'), 'false');
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'false');
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), '0px');
    } finally {
      cleanup();
    }
  });
});
