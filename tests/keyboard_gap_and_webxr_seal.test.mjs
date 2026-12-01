import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  acquireVirtualKeyboardOverlay,
  isVirtualKeyboardSupported,
  readVirtualKeyboardInsetHeight,
  scrollFieldInsideContainer
} from '../client/src/utils/virtualKeyboardOverlay.js';
import {
  resetMobileViewportAnchor,
  syncMobileViewportDimensions
} from '../client/src/utils/mobilePortraitLock.js';
import { saveLocalRoomKey } from '../client/src/utils/chatCrypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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
    emitGeometry(height, width = 390) {
      vk.boundingRect = { x: 0, y: 0, width, height };
      for (const fn of listeners.get('geometrychange') || []) {
        fn({ target: vk });
      }
    }
  };
  return vk;
}

describe('Mobile Keyboard Gap Resolution & WebXR Opaque Framebuffer Seal', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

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

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-keyboard-gap-'));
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
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. acquireVirtualKeyboardOverlay ref-counts overlaysContent, tracks geometrychange, and restores cleanly', () => {
    const vk = createMockVirtualKeyboard();
    const mockNav = { virtualKeyboard: vk };
    const doc = dom.window.document;

    assert.equal(isVirtualKeyboardSupported(mockNav), true);
    assert.equal(isVirtualKeyboardSupported({}), false);

    const seenHeights = [];
    const leaseA = acquireVirtualKeyboardOverlay({
      nav: mockNav,
      doc,
      onGeometryChange: (h) => seenHeights.push(h)
    });
    assert.equal(leaseA.active, true);
    assert.equal(vk.overlaysContent, true);
    assert.equal(doc.documentElement.classList.contains('vk-overlays-content'), true);

    const leaseB = acquireVirtualKeyboardOverlay({ nav: mockNav, doc });
    assert.equal(leaseB.active, true);

    vk.emitGeometry(342);
    assert.equal(readVirtualKeyboardInsetHeight(mockNav), 342);
    assert.deepEqual(seenHeights, [342]);
    assert.equal(doc.documentElement.style.getPropertyValue('--vk-inset-height'), '342px');

    // Releasing lease A keeps overlaysContent active while lease B holds a lease
    leaseA.release();
    assert.equal(vk.overlaysContent, true);
    assert.equal(doc.documentElement.classList.contains('vk-overlays-content'), true);

    // Releasing final lease restores original overlaysContent=false and cleans DOM state
    leaseB.release();
    assert.equal(vk.overlaysContent, false);
    assert.equal(doc.documentElement.classList.contains('vk-overlays-content'), false);
    assert.equal(doc.documentElement.style.getPropertyValue('--vk-inset-height'), '');
  });

  test('2. scrollFieldInsideContainer scrolls only modal card without shifting window/document scroll', () => {
    let scrolledWindowTo = null;
    const mockWin = {
      scrollX: 0,
      scrollY: 40,
      scrollTo: (x, y) => {
        scrolledWindowTo = [x, y];
      }
    };
    const mockDoc = {
      documentElement: { scrollTop: 40 },
      body: { scrollTop: 12 }
    };
    let cardScrollTo = null;
    const mockCard = {
      scrollTop: 80,
      scrollHeight: 1200,
      clientHeight: 844,
      getBoundingClientRect: () => ({ top: 0, bottom: 844, height: 844 }),
      scrollTo: ({ top }) => {
        cardScrollTo = top;
      }
    };
    const mockField = {
      getBoundingClientRect: () => ({ top: 520, bottom: 630, height: 110 })
    };

    // Keyboard occupies bottom 384px -> visibleBottom = 844 - 384 - 28 = 432
    // Field bottom (630) > 432 -> card scrolls down by 198px (80 + 198 = 278)
    const moved = scrollFieldInsideContainer(mockCard, mockField, {
      bottomObstructionPx: 384,
      win: mockWin,
      doc: mockDoc
    });
    assert.equal(moved, true);
    assert.deepEqual(scrolledWindowTo, [0, 0]);
    assert.equal(mockDoc.documentElement.scrollTop, 0);
    assert.equal(mockDoc.body.scrollTop, 0);
    assert.equal(cardScrollTo, 278);
  });

  test('3. mobilePortraitLock keeps full height during WebXR and resets window scroll during Publish/Chat', () => {
    const doc = dom.window.document;
    doc.documentElement.classList.add('webxr-ar-active', 'publish-modal-open');
    const mockInput = doc.createElement('textarea');
    doc.body.appendChild(mockInput);
    mockInput.focus();

    let scrolledTo = null;
    const mockWin = {
      innerWidth: 390,
      innerHeight: 844,
      scrollX: 0,
      scrollY: 40,
      visualViewport: { width: 390, height: 804 },
      scrollTo: (x, y) => {
        scrolledTo = [x, y];
      }
    };

    try {
      const reset = resetMobileViewportAnchor(mockWin, doc);
      assert.equal(reset, true, 'Must reset window scroll inside publish-modal-open even while typing');
      assert.deepEqual(scrolledTo, [0, 0]);

      mockInput.blur();
      const dims = syncMobileViewportDimensions(mockWin, doc);
      assert.equal(
        dims.height,
        844,
        'WebXR session must use max(vvH, innerH) so --mobile-app-height never under-clamps'
      );
    } finally {
      mockInput.remove();
      doc.documentElement.classList.remove('webxr-ar-active', 'publish-modal-open');
    }
  });

  test('4. PublishSculptureModal enables VirtualKeyboard overlaysContent, exits DOM fullscreen, and keeps backdrop 100% edge-to-edge with zero gap', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const vk = createMockVirtualKeyboard();
    const prevVk = globalThis.navigator.virtualKeyboard;
    const prevInnerH = globalThis.window.innerHeight;
    const prevInnerW = globalThis.window.innerWidth;
    const prevVv = globalThis.window.visualViewport;
    const prevExitFs = globalThis.document.exitFullscreen;
    const prevFsElDesc = Object.getOwnPropertyDescriptor(globalThis.document, 'fullscreenElement');

    let exitFullscreenCalls = 0;
    Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
      value: vk,
      configurable: true
    });
    Object.defineProperty(globalThis.window, 'innerWidth', { value: 412, configurable: true });
    Object.defineProperty(globalThis.window, 'innerHeight', { value: 915, configurable: true });
    Object.defineProperty(globalThis.window, 'visualViewport', {
      value: {
        width: 412,
        height: 915,
        offsetTop: 0,
        offsetLeft: 0,
        addEventListener() {},
        removeEventListener() {}
      },
      configurable: true
    });
    Object.defineProperty(globalThis.document, 'fullscreenElement', {
      value: globalThis.document.documentElement,
      configurable: true
    });
    globalThis.document.exitFullscreen = async () => {
      exitFullscreenCalls += 1;
    };

    try {
      const view = RTL.render(
        React.createElement(PublishSculptureModal, {
          config: { policy: { titleMax: 48, descriptionMax: 240, descriptionMaxWords: 45 } },
          user: { id: 'u1', username: 'max', walletAddress: '0x66e6000000000000000000000000000000000fe5' },
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          polStats: { frames: 12, flow: 90 },
          location: { lat: 37.77, lng: -122.41 },
          orbStatus: { keyframes: 2, features: 20 },
          title: 'Max',
          setTitle: () => {},
          description: 'Legit this is getting good',
          setDescription: () => {},
          cluePrompt: '',
          setCluePrompt: () => {},
          clueAnswer: '',
          setClueAnswer: () => {},
          termsAccepted: false,
          setTermsAccepted: () => {},
          publishing: false,
          publishError: '',
          setPublishError: () => {},
          mintReceipt: null,
          mcpPairingsState: { mcpActive: true },
          agentPublishPrompt: null,
          draftsBusy: false,
          draftStatusText: '',
          onSubmitPublish: (e) => e.preventDefault(),
          onCopyAgentPublishPrompt: () => {},
          onManualSaveDraft: () => {},
          onOpenInfo: () => {},
          onOpenPair: () => {},
          onOpenManageLand: () => {},
          onViewInARPreview: () => {},
          onShowHint: () => {},
          returnLabel: 'Back to Painting',
          onClose: () => {}
        })
      );

      assert.equal(exitFullscreenCalls, 1, 'Must safely exit DOM fullscreen on Publish mount');
      assert.equal(vk.overlaysContent, true, 'Must enable navigator.virtualKeyboard.overlaysContent');

      const backdrop = view.getByTestId('publish-sculpture-modal');
      assert.equal(backdrop.getAttribute('data-vk-overlay'), 'true');
      assert.ok(backdrop.className.includes('is-vk-overlay'));
      assert.equal(backdrop.style.height, '', 'Backdrop must stay full CSS height: 100% with zero pixel clamp');

      // Simulate Android soft keyboard opening via geometrychange (360px keyboard)
      await RTL.act(async () => {
        vk.emitGeometry(360, 412);
      });

      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      assert.equal(backdrop.getAttribute('data-vk-inset'), '360');
      assert.equal(
        backdrop.style.height,
        '',
        'Even with keyboard open, backdrop stays 100% edge-to-edge behind keyboard (zero 40px gap!)'
      );
      assert.equal(
        backdrop.style.getPropertyValue('--publish-keyboard-pad'),
        '408px',
        'Internal card padding must reserve keyboard height + comfortable scroll buffer'
      );

      // Closing Publish modal cleanly restores navigator.virtualKeyboard.overlaysContent = false
      cleanup();
      assert.equal(vk.overlaysContent, false);
    } finally {
      Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
        value: prevVk,
        configurable: true
      });
      Object.defineProperty(globalThis.window, 'innerWidth', { value: prevInnerW, configurable: true });
      Object.defineProperty(globalThis.window, 'innerHeight', { value: prevInnerH, configurable: true });
      Object.defineProperty(globalThis.window, 'visualViewport', { value: prevVv, configurable: true });
      globalThis.document.exitFullscreen = prevExitFs;
      if (prevFsElDesc) {
        Object.defineProperty(globalThis.document, 'fullscreenElement', prevFsElDesc);
      } else {
        delete globalThis.document.fullscreenElement;
      }
    }
  });

  test('5. SculptureChatDrawer inside WebXR activates overlaysContent, chat-modal-open, and --chat-vk-inset without gap', async () => {
    const { default: SculptureChatDrawer } = await loadJsxModule(
      'client/src/components/SculptureChatDrawer.jsx'
    );

    const vk = createMockVirtualKeyboard();
    const prevVk = globalThis.navigator.virtualKeyboard;
    const prevInnerH = globalThis.window.innerHeight;
    const prevInnerW = globalThis.window.innerWidth;
    const prevVv = globalThis.window.visualViewport;

    dom.window.document.documentElement.classList.add('webxr-ar-active');
    Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
      value: vk,
      configurable: true
    });
    Object.defineProperty(globalThis.window, 'innerWidth', { value: 412, configurable: true });
    Object.defineProperty(globalThis.window, 'innerHeight', { value: 915, configurable: true });
    Object.defineProperty(globalThis.window, 'visualViewport', {
      value: {
        width: 412,
        height: 915,
        offsetTop: 0,
        offsetLeft: 0,
        addEventListener() {},
        removeEventListener() {}
      },
      configurable: true
    });

    const roomKeyB64 = Buffer.from(new Uint8Array(32).fill(9)).toString('base64');
    saveLocalRoomKey('u-xr-chat', 'sc-xr-chat', 1, roomKeyB64);
    globalThis.fetch = async (url) => {
      if (String(url).includes('/chat/enter')) {
        return new Response(
          JSON.stringify({
            ok: true,
            initialized: true,
            boardId: 'sc-xr-chat',
            board: { sculptureId: 'sc-xr-chat', keyEpoch: 1, creatorSub: 'u-xr-chat', hasClue: false },
            sight: { distanceMeters: 1.5 },
            isLandHolder: true,
            messages: [],
            pendingRequestsCount: 0,
            pinMeta: { hasPins: false, batchSeq: 0 }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, grants: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      const view = RTL.render(
        React.createElement(SculptureChatDrawer, {
          sculpture: {
            id: 'sc-xr-chat',
            title: 'Twin Palms',
            parcelId: 'GLAND-TP',
            parcelName: 'Twin Palms',
            creatorSub: 'u-xr-chat',
            creatorUsername: 'bigdog',
            distanceMeters: 2
          },
          user: { id: 'u-xr-chat', username: 'bigdog', name: 'bigdog' },
          location: { lat: 37.77, lng: -122.41, altitude: 10 },
          cameraReady: true,
          onRequestLogin: () => {},
          onClose: () => {}
        })
      );

      await view.findByTestId('chat-composer-input');
      const backdrop = view.getByTestId('sculpture-chat-backdrop');
      assert.equal(dom.window.document.documentElement.classList.contains('chat-modal-open'), true);
      assert.equal(vk.overlaysContent, true);
      assert.equal(backdrop.getAttribute('data-vk-overlay'), 'true');
      assert.equal(backdrop.style.height, '');

      await RTL.act(async () => {
        vk.emitGeometry(350, 412);
      });
      assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
      assert.equal(backdrop.style.getPropertyValue('--chat-vk-inset'), '350px');

      cleanup();
      assert.equal(vk.overlaysContent, false);
      assert.equal(dom.window.document.documentElement.classList.contains('chat-modal-open'), false);
    } finally {
      dom.window.document.documentElement.classList.remove('webxr-ar-active');
      Object.defineProperty(globalThis.navigator, 'virtualKeyboard', {
        value: prevVk,
        configurable: true
      });
      Object.defineProperty(globalThis.window, 'innerWidth', { value: prevInnerW, configurable: true });
      Object.defineProperty(globalThis.window, 'innerHeight', { value: prevInnerH, configurable: true });
      Object.defineProperty(globalThis.window, 'visualViewport', { value: prevVv, configurable: true });
    }
  });

  test('6. ARViewportCanvas, MobileStudio, and CSS seal WebXR XRWebGLLayer & :xr-overlay::backdrop opaque #070b16', () => {
    const arCanvasSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.ok(
      arCanvasSrc.includes('const xrOpaqueSealScene = new THREE.Scene()'),
      'ARViewportCanvas must create dedicated NDC opaque seal scene for WebXR alpha-blend sessions'
    );
    assert.ok(
      arCanvasSrc.includes('blending: THREE.NoBlending') &&
        arCanvasSrc.includes('gl_FragColor = vec4(0.027451, 0.043137, 0.086275, 1.0);'),
      'Opaque NDC seal shader must bypass Three.js alpha-blend clear override with solid #070b16 alpha=1'
    );
    assert.ok(
      arCanvasSrc.includes('renderer.render(xrOpaqueSealScene, xrRenderCamera);'),
      'renderFrame must seal XRWebGLLayer opaque when cameraHidden/xrOpaqueBackdrop/publish/chat is active'
    );
    assert.ok(
      arCanvasSrc.includes('xrOpaqueSealGeo.dispose();') &&
        arCanvasSrc.includes('xrOpaqueSealMat.dispose();'),
      'ARViewportCanvas cleanup must dispose opaque seal GPU resources'
    );

    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.ok(
      mobileSrc.includes('xrOpaqueBackdrop={Boolean('),
      'MobileStudio must pass xrOpaqueBackdrop to ARViewportCanvas for fullscreen opaque modals'
    );

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(
      css,
      /html\.webxr-ar-active\.publish-modal-open #root:xr-overlay::backdrop[\s\S]*?background:\s*#070b16 !important;/
    );
    assert.match(
      css,
      /html\.publish-modal-open \.mobile-fullscreen[\s\S]*?height:\s*100% !important;/
    );
    assert.match(
      css,
      /\.modal-backdrop\.publish-modal-backdrop\.is-vk-overlay \.publish-modal-card\s*\{[\s\S]*?--publish-keyboard-pad/
    );
    assert.match(
      css,
      /\.modal-backdrop\.chat-board-backdrop\.is-vk-overlay \.chat-board-modal\s*\{[\s\S]*?--chat-vk-inset/
    );
  });
});
