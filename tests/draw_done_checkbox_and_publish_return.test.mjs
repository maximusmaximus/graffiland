import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  capturePublishReturnView,
  formatPublishReturnLabel,
  isCalibrationBlockingDoneButton,
  shouldShowDrawDoneCheckbox
} from '../client/src/utils/publishReturnView.js';

const ROOT = path.resolve(process.cwd());

describe('Drawing/Painting Done Checkbox & Publish Return-to-Previous-View Flow', () => {
  describe('1. Pure Done-checkbox visibility & previous-view return snapshot helpers', () => {
    test('shouldShowDrawDoneCheckbox appears only after user starts drawing/painting and hides in publish/transform', () => {
      assert.equal(
        shouldShowDrawDoneCheckbox({ voxelsLength: 0, mode: 'draw', hasDoneHandler: true }),
        false
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({ voxelsLength: 1, mode: 'draw', hasDoneHandler: true }),
        true
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({ voxelsLength: 12, mode: 'preview', hasDoneHandler: true }),
        true
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({
          voxelsLength: 0,
          placedCatalogItem: { id: 'cat:1' },
          mode: 'draw',
          hasDoneHandler: true
        }),
        true
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({ voxelsLength: 5, mode: 'publish', hasDoneHandler: true }),
        false
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({ voxelsLength: 5, mode: 'transform', hasDoneHandler: true }),
        false
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({ voxelsLength: 5, mode: 'draw', hasDoneHandler: false }),
        false
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({
          voxelsLength: 12,
          mode: 'draw',
          hasDoneHandler: true,
          calibrationActive: true
        }),
        false,
        'Done checkbox must never appear while calibration is active'
      );
      assert.equal(
        shouldShowDrawDoneCheckbox({
          voxelsLength: 0,
          placedCatalogItem: { id: 'cat:1' },
          mode: 'draw',
          hasDoneHandler: true,
          calibrationActive: true
        }),
        false,
        'Done checkbox must stay hidden for staged 3D items while calibration is active'
      );
    });

    test('isCalibrationBlockingDoneButton blocks Done during active calibration, lost/restart, 100% READY Fullscreen AR prompt, and expanded calibration card', () => {
      // Active calibration
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: false,
          calibrationState: 'calibrating',
          scanBoxCollapsed: false
        }),
        true
      );
      // Lost / restart prompt
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'lost',
          scanBoxCollapsed: true
        }),
        true
      );
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'calibrated',
          mappingRestartPrompt: { reason: 'device_moved' },
          scanBoxCollapsed: true
        }),
        true
      );
      // 100% READY + Go Fullscreen AR centered prompt
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'calibrated',
          showWebXrPreCalPrompt: true,
          webxrActive: false,
          scanBoxCollapsed: true,
          sceneCoverageVisible: true
        }),
        true
      );
      // WebXR starting transition
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'calibrated',
          webxrStarting: true,
          scanBoxCollapsed: true
        }),
        true
      );
      // Expanded calibration card while calibrated
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'calibrated',
          scanBoxCollapsed: false,
          sceneCoverageVisible: true
        }),
        true
      );
      // Calibrated & collapsed to minimized fab -> Done allowed
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'calibrated',
          showWebXrPreCalPrompt: false,
          webxrActive: false,
          webxrStarting: false,
          scanBoxCollapsed: true,
          sceneCoverageVisible: true
        }),
        false
      );
      // Review mode (SceneCoverageWidget unmounted) while calibrated -> Done allowed
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: true,
          calibrationState: 'calibrated',
          showWebXrPreCalPrompt: true,
          scanBoxCollapsed: false,
          sceneCoverageVisible: false
        }),
        false
      );
      // Paused/dismissed calibration fallback (calibration UI not open) -> Done allowed
      assert.equal(
        isCalibrationBlockingDoneButton({
          calibrationReady: false,
          calibrationState: 'calibrating',
          dismissedReason: 'too_dark',
          scanBoxCollapsed: true,
          sceneCoverageVisible: true
        }),
        false
      );
    });

    test('capturePublishReturnView and formatPublishReturnLabel preserve exact prior view & tool', () => {
      const fromBrush = capturePublishReturnView({
        mode: 'draw',
        tool: 'brush',
        activeKeyTool: 'brush'
      });
      assert.equal(fromBrush.mode, 'draw');
      assert.equal(fromBrush.tool, 'brush');
      assert.equal(fromBrush.label, 'Back to Painting');

      const fromPencil = capturePublishReturnView({
        mode: 'draw',
        tool: 'pencil',
        activeKeyTool: 'publish'
      });
      assert.equal(fromPencil.tool, 'pencil');
      assert.equal(fromPencil.activeKeyTool, 'pencil');
      assert.equal(fromPencil.label, 'Back to Drawing');

      const fromReview = capturePublishReturnView({
        mode: 'preview',
        tool: 'brush',
        activeKeyTool: 'preview'
      });
      assert.equal(fromReview.mode, 'preview');
      assert.equal(fromReview.label, 'Back to Review');

      const fromTransform = capturePublishReturnView({
        mode: 'transform',
        tool: 'brush',
        activeKeyTool: 'transform'
      });
      assert.equal(fromTransform.mode, 'transform');
      assert.equal(fromTransform.label, 'Back to Scale & Place');

      const fromAgent = capturePublishReturnView({
        mode: 'draw',
        tool: 'brush',
        originModal: 'agent'
      });
      assert.equal(fromAgent.originModal, 'agent');
      assert.equal(fromAgent.label, 'Back to Agent Prompt');

      assert.equal(formatPublishReturnLabel(null), 'Back to Drawing');
    });
  });

  describe('2. React JSDOM UI: Done checkbox next to Brush/Pencil -> Publish -> Return to Previous View', () => {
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
        define: { 'import.meta.env': '{}' },
        plugins: [
          {
            name: 'ignore-css-and-url',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, (args) => ({
                path: args.path,
                namespace: 'ignore-css'
              }));
              build.onLoad({ filter: /.*/, namespace: 'ignore-css' }, () => ({
                contents: '',
                loader: 'js'
              }));
              build.onResolve({ filter: /\?url$/ }, (args) => ({
                path: args.path,
                namespace: 'mock-url'
              }));
              build.onLoad({ filter: /.*/, namespace: 'mock-url' }, () => ({
                contents: 'export default "";',
                loader: 'js'
              }));
            }
          }
        ],
        loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
        outfile: absOut
      });
      return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
    }

    before(async () => {
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-draw-done-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.Event = dom.window.Event;
      globalThis.MouseEvent = dom.window.MouseEvent;
      globalThis.PointerEvent = dom.window.PointerEvent || dom.window.MouseEvent;
      globalThis.KeyboardEvent = dom.window.KeyboardEvent;
      globalThis.CustomEvent = dom.window.CustomEvent;
      globalThis.localStorage = dom.window.localStorage;
      globalThis.sessionStorage = dom.window.sessionStorage;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
      globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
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
      try {
        cleanup?.();
      } catch {
        // ignore
      }
      dom?.window?.close();
      if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
    });

    test('ToolCarouselBar renders Done checkbox right next to Brush/Pencil once voxels > 0 and triggers publish on click', async () => {
      const { default: ToolCarouselBar } = await loadJsxModule(
        'client/src/components/studio/ToolCarouselBar.jsx'
      );

      let doneClicks = 0;
      const baseProps = {
        activeKeyTool: 'brush',
        toolAvailability: {
          brush: { usable: true },
          pencil: { usable: true },
          stack: { usable: true },
          erase: { usable: true }
        },
        canTouch: true,
        swipeDragPx: 0,
        isDraggingKey: false,
        painting: false,
        mode: 'draw',
        dockOpen: false,
        voxelsLength: 0,
        artTransform: {
          scale: 1,
          rotXDeg: 0,
          rotYDeg: 0,
          rotZDeg: 0,
          offsetX: 0,
          offsetY: 0,
          offsetZ: 0
        },
        onDonePublish: () => {
          doneClicks += 1;
        },
        onSetArtTransform: () => {},
        onToggleTransformLock: () => {},
        onStepKeyTool: () => {},
        onKeyPointerDown: () => {},
        onKeyPointerMove: () => {},
        onKeyPointerUp: () => {},
        onKeyPointerCancel: () => {}
      };

      // Before drawing starts (0 voxels) -> Done checkbox must NOT appear
      const view = RTL.render(React.createElement(ToolCarouselBar, baseProps));
      assert.equal(view.queryByTestId('draw-done-publish-btn'), null);

      // User starts painting (>= 1 voxel) -> larger Done check button appears centered above minimized calibration FAB with distinct emoji
      view.rerender(React.createElement(ToolCarouselBar, { ...baseProps, voxelsLength: 3 }));
      const doneDock = view.getByTestId('draw-done-center-dock');
      const doneBtn = view.getByTestId('draw-done-publish-btn');
      assert.equal(doneDock.getAttribute('data-placement'), 'above-calibration-fab');
      assert.equal(doneBtn.getAttribute('data-placement'), 'above-calibration-fab');
      assert.equal(doneBtn.parentElement, doneDock);
      assert.ok(doneBtn.textContent.includes('Done'));
      const checkIconWrap = doneBtn.querySelector('.key-done-checkbox');
      assert.ok(checkIconWrap, 'Expected check emoji container inside Done button');
      assert.ok(
        checkIconWrap.innerHTML.includes('2611') || checkIconWrap.textContent.includes('☑️'),
        'Done button must use distinct ☑️ emoji (not the calibration icon)'
      );

      // Clicking Done triggers publishing callback
      RTL.fireEvent.click(doneBtn);
      assert.equal(doneClicks, 1);
      cleanup();
    });

    test('Minimized calibration FAB uses distinct target emoji, PublishSculptureModal pins to visualViewport when keyboard opens, and WebXR snapshot falls back to voxel preview', async () => {
      const { default: SceneCoverageWidget } = await loadJsxModule(
        'client/src/components/studio/SceneCoverageWidget.jsx'
      );
      const { default: PublishSculptureModal } = await loadJsxModule(
        'client/src/components/studio/PublishSculptureModal.jsx'
      );
      const { captureIsolatedDraftSnapshot } = await import(
        '../client/src/utils/publishArtPreview.js'
      );

      // 1) Minimized calibration FAB uses 🎯 (not ✅/☑️) so Done button above it is visually distinct
      const calView = RTL.render(
        React.createElement(SceneCoverageWidget, {
          sceneScan: { scannedCount: 7, targetCount: 7, coveragePct: 100, optimal: true },
          orbStatus: { keyframes: 2, engine: 'Gyro+ORB' },
          scanBoxCollapsed: true,
          calibrationState: 'calibrated',
          onToggleCollapse: () => {}
        })
      );
      const minFab = calView.getByTestId('calibration-minimized-fab');
      assert.ok(
        minFab.innerHTML.includes('1f3af') || minFab.textContent.includes('🎯'),
        'Minimized calibration button must use 🎯 emoji distinct from Done check button'
      );
      cleanup();

      // 2) WebXR presenting renderer must NOT produce a blank transparent PNG snapshot
      const blankXrSnap = captureIsolatedDraftSnapshot({
        renderer: {
          xr: { isPresenting: true },
          render: () => {},
          domElement: { toDataURL: () => 'data:image/png;base64,BLANK' }
        },
        scene: {},
        camera: {}
      });
      assert.equal(blankXrSnap, '');

      // 3) PublishSculptureModal pins cleanly to visualViewport when mobile virtual keyboard opens
      const vvListeners = new Map();
      const mockVv = {
        width: 390,
        height: 844,
        offsetTop: 0,
        offsetLeft: 0,
        addEventListener: (ev, fn) => {
          if (!vvListeners.has(ev)) vvListeners.set(ev, new Set());
          vvListeners.get(ev).add(fn);
        },
        removeEventListener: (ev, fn) => {
          vvListeners.get(ev)?.delete(fn);
        }
      };
      const prevInnerH = globalThis.window.innerHeight;
      const prevInnerW = globalThis.window.innerWidth;
      const prevVv = globalThis.window.visualViewport;
      Object.defineProperty(globalThis.window, 'innerWidth', { value: 390, configurable: true });
      Object.defineProperty(globalThis.window, 'innerHeight', { value: 844, configurable: true });
      Object.defineProperty(globalThis.window, 'visualViewport', {
        value: mockVv,
        configurable: true
      });

      try {
        const pubView = RTL.render(
          React.createElement(PublishSculptureModal, {
            config: { policy: { titleMax: 48, descriptionMax: 240, descriptionMaxWords: 45 } },
            user: {
              id: 'u1',
              username: 'bigdog',
              walletAddress: '0x1111111111111111111111111111111111111111'
            },
            voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
            polStats: { frames: 12, flow: 90 },
            location: { lat: 37.77, lng: -122.41 },
            orbStatus: { keyframes: 2, features: 20 },
            title: '',
            setTitle: () => {},
            description: '',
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
            mcpPairingsState: { mcpActive: false },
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

        assert.equal(globalThis.document.body.style.overflow, 'hidden');
        assert.ok(globalThis.document.documentElement.classList.contains('publish-modal-open'));
        assert.ok(globalThis.document.body.classList.contains('publish-modal-open'));
        const backdrop = pubView.getByTestId('publish-sculpture-modal');
        // When visualViewport matches layout innerHeight (Android resizes-content / WebXR :xr-overlay),
        // backdrop uses full CSS inset: 0 (no stale pixel clamp cutting off above keyboard)
        assert.equal(backdrop.style.height, '');
        assert.equal(backdrop.getAttribute('data-keyboard-open'), 'false');

        // Simulate mobile virtual keyboard shrinking visualViewport below layout innerHeight & shifting offsetTop
        await RTL.act(async () => {
          mockVv.height = 470;
          mockVv.offsetTop = 24;
          for (const fn of vvListeners.get('resize') || []) fn();
        });
        assert.equal(backdrop.style.height, '470px');
        assert.equal(backdrop.style.top, '24px');
        assert.equal(backdrop.getAttribute('data-keyboard-open'), 'true');
        assert.ok(backdrop.className.includes('is-keyboard-open'));

        cleanup();
        assert.equal(globalThis.document.body.style.overflow, '');
        assert.equal(globalThis.document.documentElement.classList.contains('publish-modal-open'), false);
        assert.equal(globalThis.document.body.classList.contains('publish-modal-open'), false);
      } finally {
        Object.defineProperty(globalThis.window, 'innerWidth', {
          value: prevInnerW,
          configurable: true
        });
        Object.defineProperty(globalThis.window, 'innerHeight', {
          value: prevInnerH,
          configurable: true
        });
        Object.defineProperty(globalThis.window, 'visualViewport', {
          value: prevVv,
          configurable: true
        });
      }
    });

    test('End-to-end Done checkbox -> Publish view -> easy Back return restores exact prior view (Painting, Drawing, Review)', async () => {
      const { default: ToolCarouselBar } = await loadJsxModule(
        'client/src/components/studio/ToolCarouselBar.jsx'
      );
      const { default: PublishSculptureModal } = await loadJsxModule(
        'client/src/components/studio/PublishSculptureModal.jsx'
      );

      function StudioFlowHarness() {
        const [mode, setMode] = React.useState('draw');
        const [tool, setTool] = React.useState('brush');
        const [voxels] = React.useState([{ x: 0, y: 0, z: 0, color: '#00f5d4' }]);
        const [returnSnap, setReturnSnap] = React.useState(() => capturePublishReturnView());

        const openPublish = () => {
          const snap = capturePublishReturnView({ mode, tool, activeKeyTool: mode === 'preview' ? 'preview' : tool });
          setReturnSnap(snap);
          setMode('publish');
        };
        const returnPrev = () => {
          setMode(returnSnap.mode);
          if (returnSnap.tool) setTool(returnSnap.tool);
        };

        return React.createElement(
          'div',
          { 'data-testid': 'harness-state', 'data-mode': mode, 'data-tool': tool },
          React.createElement(
            'button',
            { type: 'button', 'data-testid': 'switch-to-pencil', onClick: () => { setMode('draw'); setTool('pencil'); } },
            'Pencil'
          ),
          React.createElement(
            'button',
            { type: 'button', 'data-testid': 'switch-to-review', onClick: () => setMode('preview') },
            'Review'
          ),
          React.createElement(ToolCarouselBar, {
            activeKeyTool: mode === 'preview' ? 'preview' : tool,
            toolAvailability: { brush: { usable: true }, pencil: { usable: true }, preview: { usable: true } },
            canTouch: true,
            swipeDragPx: 0,
            isDraggingKey: false,
            painting: false,
            mode,
            dockOpen: false,
            voxelsLength: voxels.length,
            artTransform: { scale: 1, rotXDeg: 0, rotYDeg: 0, rotZDeg: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
            onDonePublish: openPublish,
            onSetArtTransform: () => {},
            onToggleTransformLock: () => {},
            onStepKeyTool: () => {},
            onKeyPointerDown: () => {},
            onKeyPointerMove: () => {},
            onKeyPointerUp: () => {},
            onKeyPointerCancel: () => {}
          }),
          mode === 'publish'
            ? React.createElement(PublishSculptureModal, {
                config: { policy: { titleMax: 48, descriptionMax: 240, descriptionMaxWords: 45 } },
                user: { id: 'u1', username: 'bigdog', walletAddress: '0x1111111111111111111111111111111111111111' },
                voxels,
                polStats: { frames: 12, flow: 90 },
                location: { lat: 37.77, lng: -122.41 },
                orbStatus: { keyframes: 2, features: 20 },
                title: '',
                setTitle: () => {},
                description: '',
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
                mcpPairingsState: { mcpActive: false },
                agentPublishPrompt: null,
                draftsBusy: false,
                draftStatusText: '',
                onSubmitPublish: (e) => e.preventDefault(),
                onCopyAgentPublishPrompt: () => {},
                onManualSaveDraft: () => {},
                onOpenInfo: () => {},
                onOpenPair: () => {},
                onOpenManageLand: () => {},
                onViewInARPreview: () => setMode('preview'),
                onShowHint: () => {},
                returnLabel: returnSnap.label,
                onClose: returnPrev
              })
            : null
        );
      }

      const view = RTL.render(React.createElement(StudioFlowHarness));
      const stateEl = view.getByTestId('harness-state');

      // 1) Painting (Brush) -> Done checkbox -> Publish shows "Back to Painting" -> top Back returns to Brush
      RTL.fireEvent.click(view.getByTestId('draw-done-publish-btn'));
      assert.equal(stateEl.getAttribute('data-mode'), 'publish');
      assert.equal(view.getByTestId('publish-back-btn').getAttribute('aria-label'), 'Back to Painting');
      assert.match(view.getByTestId('publish-return-prev-btn').textContent, /Back to Painting/i);
      RTL.fireEvent.click(view.getByTestId('publish-back-btn'));
      assert.equal(stateEl.getAttribute('data-mode'), 'draw');
      assert.equal(stateEl.getAttribute('data-tool'), 'brush');

      // 2) Review mode -> Done checkbox -> Publish shows "Back to Review" -> bottom Return restores Review
      RTL.fireEvent.click(view.getByTestId('switch-to-review'));
      assert.equal(stateEl.getAttribute('data-mode'), 'preview');
      RTL.fireEvent.click(view.getByTestId('draw-done-publish-btn'));
      assert.equal(stateEl.getAttribute('data-mode'), 'publish');
      assert.match(view.getByTestId('publish-return-prev-btn').textContent, /Back to Review/i);
      RTL.fireEvent.click(view.getByTestId('publish-return-prev-btn'));
      assert.equal(stateEl.getAttribute('data-mode'), 'preview');

      // 3) Drawing (Pencil) -> Done checkbox -> Publish shows "Back to Drawing" -> Escape returns to Pencil
      RTL.fireEvent.click(view.getByTestId('switch-to-pencil'));
      RTL.fireEvent.click(view.getByTestId('draw-done-publish-btn'));
      assert.equal(stateEl.getAttribute('data-mode'), 'publish');
      assert.equal(view.getByTestId('publish-back-btn').getAttribute('aria-label'), 'Back to Drawing');
      RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
      assert.equal(stateEl.getAttribute('data-mode'), 'draw');
      assert.equal(stateEl.getAttribute('data-tool'), 'pencil');

      cleanup();
    });

    test('ToolCarouselBar hides Done button when calibrationActive is true and MobileStudio wires isCalibrationBlockingDoneButton', async () => {
      const { default: ToolCarouselBar } = await loadJsxModule(
        'client/src/components/studio/ToolCarouselBar.jsx'
      );
      const baseProps = {
        activeKeyTool: 'brush',
        toolAvailability: { brush: { usable: true, reason: '' } },
        canTouch: true,
        swipeDragPx: 0,
        isDraggingKey: false,
        painting: false,
        mode: 'draw',
        dockOpen: false,
        voxelsLength: 14,
        onDonePublish: () => {},
        onStepKeyTool: () => {},
        onKeyPointerDown: () => {},
        onKeyPointerMove: () => {},
        onKeyPointerUp: () => {},
        onKeyPointerCancel: () => {}
      };

      const view = RTL.render(
        React.createElement(ToolCarouselBar, { ...baseProps, calibrationActive: true })
      );
      assert.equal(
        view.queryByTestId('draw-done-publish-btn'),
        null,
        'Done button must not render while calibrationActive is true'
      );
      assert.equal(view.queryByTestId('draw-done-center-dock'), null);

      view.rerender(
        React.createElement(ToolCarouselBar, { ...baseProps, calibrationActive: false })
      );
      assert.ok(
        view.getByTestId('draw-done-publish-btn'),
        'Done button should reappear once calibration finishes and card collapses'
      );
      cleanup();

      const mobileSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
        'utf8'
      );
      assert.match(mobileSrc, /isCalibrationBlockingDoneButton/);
      assert.match(mobileSrc, /const isCalibrationBlockingDone = isCalibrationBlockingDoneButton\(\{/);
      assert.match(mobileSrc, /<ToolCarouselBar[\s\S]*?calibrationActive=\{isCalibrationBlockingDone\}/);
    });
  });
});
