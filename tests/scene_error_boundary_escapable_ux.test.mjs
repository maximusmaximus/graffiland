import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

const ROOT = process.cwd();

describe('Escapable Plain-English 3D Scene Error Fallback, InfoTip Technical Details & Background AR Guard', () => {
  let dom;
  let RTL;
  let tmpDir;
  let SceneErrorBoundary;
  let classifySceneError;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/?parcel=GLAND-9R1652RD'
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
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }

    RTL = await import('@testing-library/react');
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-scene-error-ux-'));
    const outFile = path.join(tmpDir, 'SceneErrorBoundary.mjs');
    await esbuild.build({
      entryPoints: [path.resolve(ROOT, 'client/src/components/SceneErrorBoundary.jsx')],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
          }
        }
      ]
    });
    const mod = await import(`file://${outFile.replace(/\\/g, '/')}`);
    SceneErrorBoundary = mod.default;
    classifySceneError = mod.classifySceneError;
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('1. classifySceneError hides WebGL/voxel jargon from main text and puts technical explanation inside InfoTip payload', () => {
    const webglCopy = classifySceneError('THREE.WebGLRenderer: Error creating WebGL context.');
    assert.equal(webglCopy.isWebglContextIssue, true);
    assert.equal(webglCopy.title, '3D View Paused');
    for (const plainField of [webglCopy.title, webglCopy.summary, webglCopy.hint]) {
      assert.doesNotMatch(plainField, /THREE\.WebGLRenderer|WebGL|voxel|reinitialize/i);
    }
    assert.match(webglCopy.techSummary, /WebGL/i);
    assert.match(webglCopy.techTip, /tabs/i);
    assert.equal(webglCopy.technicalMessage, 'THREE.WebGLRenderer: Error creating WebGL context.');

    const genericCopy = classifySceneError('Unexpected mesh parse crash');
    assert.equal(genericCopy.isWebglContextIssue, false);
    assert.doesNotMatch(genericCopy.summary, /Unexpected mesh parse crash/i);
    assert.equal(genericCopy.technicalMessage, 'Unexpected mesh parse crash');
  });

  test('2. Main card shows plain English, tucks technical details inside "i" InfoTip, and backdrop tap closes InfoTip before dismissing card', () => {
    function BrokenWebGL() {
      throw new Error('THREE.WebGLRenderer: Error creating WebGL context.');
    }

    const origErr = console.error;
    console.error = () => {};
    try {
      const view = RTL.render(
        React.createElement(
          SceneErrorBoundary,
          { onRecover: () => {}, onOpenMap: () => {} },
          React.createElement(BrokenWebGL)
        )
      );

      const card = view.getByTestId('scene-error-card');
      assert.match(card.textContent || '', /3D View Paused/);
      assert.match(card.textContent || '', /Your device paused 3D graphics to free up memory/i);
      assert.doesNotMatch(
        card.textContent || '',
        /THREE\.WebGLRenderer|reinitialize WebGL|draft voxels/i,
        'Main card must stay simple and jargon-free'
      );

      // Opening "i" reveals the technical knowledge & raw error string
      const infoBtn = view.getByRole('button', {
        name: /Info: Why 3D graphics paused/i
      });
      RTL.fireEvent.click(infoBtn);
      const techCode = view.getByTestId('scene-error-tech-details');
      assert.equal(techCode.textContent, 'THREE.WebGLRenderer: Error creating WebGL context.');
      assert.ok(view.getByText(/Closing extra browser tabs/i));

      // Clicking backdrop while InfoTip is open closes the InfoTip first without trapping or double-closing the card
      const overlay = view.getByTestId('scene-error-overlay');
      RTL.fireEvent.pointerDown(overlay);
      RTL.fireEvent.click(overlay);
      assert.ok(view.getByTestId('scene-error-card'));
      assert.equal(view.queryByTestId('scene-error-tech-details'), null);

      // Clicking backdrop again dismisses the blocking overlay into a tiny non-blocking pill
      RTL.fireEvent.pointerDown(overlay);
      RTL.fireEvent.click(overlay);
      assert.equal(view.queryByTestId('scene-error-overlay'), null);
      const pill = view.getByTestId('scene-error-dismissed-pill');
      assert.match(pill.textContent || '', /3D paused/i);

      // Even the non-blocking pill can be hidden cleanly
      RTL.fireEvent.click(view.getByTestId('scene-error-pill-hide-btn'));
      assert.equal(view.queryByTestId('scene-error-dismissed-pill'), null);
    } finally {
      console.error = origErr;
    }
  });

  test('3. Users can always escape via X button, Dismiss, Escape key, Open Map, or Refresh Page', () => {
    function BrokenWebGL() {
      throw new Error('THREE.WebGLRenderer: Error creating WebGL context.');
    }

    const origErr = console.error;
    console.error = () => {};
    try {
      // A) Escape via X button
      let dismissedCount = 0;
      const v1 = RTL.render(
        React.createElement(
          SceneErrorBoundary,
          { onDismiss: () => { dismissedCount += 1; } },
          React.createElement(BrokenWebGL)
        )
      );
      RTL.fireEvent.click(v1.getByTestId('scene-error-close-btn'));
      assert.equal(dismissedCount, 1);
      assert.equal(v1.queryByTestId('scene-error-overlay'), null);
      RTL.cleanup();

      // B) Escape via Open Map button
      let openedMap = false;
      const v2 = RTL.render(
        React.createElement(
          SceneErrorBoundary,
          { onOpenMap: () => { openedMap = true; } },
          React.createElement(BrokenWebGL)
        )
      );
      RTL.fireEvent.click(v2.getByTestId('scene-error-open-map-btn'));
      assert.equal(openedMap, true);
      assert.equal(v2.queryByTestId('scene-error-overlay'), null);
      RTL.cleanup();

      // C) Escape via Refresh Page button
      let refreshed = false;
      const v3 = RTL.render(
        React.createElement(
          SceneErrorBoundary,
          { onRefreshPage: () => { refreshed = true; } },
          React.createElement(BrokenWebGL)
        )
      );
      RTL.fireEvent.click(v3.getByTestId('scene-error-refresh-btn'));
      assert.equal(refreshed, true);
      RTL.cleanup();

      // D) Escape key closes notice (only after closing any open InfoTip first)
      const v4 = RTL.render(
        React.createElement(SceneErrorBoundary, {}, React.createElement(BrokenWebGL))
      );
      RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
      assert.equal(v4.queryByTestId('scene-error-overlay'), null);
    } finally {
      console.error = origErr;
    }
  });

  test('4. Suppressed background SceneErrorBoundary never hijacks PlotVisitView/Map and auto-recovers once unsuppressed', () => {
    let shouldThrow = true;
    function BackgroundArScene() {
      if (shouldThrow) throw new Error('THREE.WebGLRenderer: Error creating WebGL context.');
      return React.createElement('div', { 'data-testid': 'ar-recovered' }, 'AR Ready');
    }

    const origErr = console.error;
    console.error = () => {};
    let recoverCalls = 0;
    try {
      const view = RTL.render(
        React.createElement(
          SceneErrorBoundary,
          {
            suppressed: true,
            scopedToArViewport: true,
            onRecover: () => { recoverCalls += 1; }
          },
          React.createElement(BackgroundArScene)
        )
      );
      // While suppressed (e.g. PlotVisitView open over AR), nothing blocks the user!
      assert.equal(view.queryByTestId('scene-error-overlay'), null);
      assert.equal(view.queryByTestId('scene-error-dismissed-pill'), null);

      // Once user returns to AR (suppressed -> false), SceneErrorBoundary auto-retries cleanly
      shouldThrow = false;
      view.rerender(
        React.createElement(
          SceneErrorBoundary,
          {
            suppressed: false,
            scopedToArViewport: true,
            onRecover: () => { recoverCalls += 1; }
          },
          React.createElement(BackgroundArScene)
        )
      );
      assert.equal(recoverCalls, 1);
      assert.ok(view.getByTestId('ar-recovered'));
    } finally {
      console.error = origErr;
    }
  });

  test('5. ARViewportCanvas defers WebGL init while paused on mount, scopes SceneErrorBoundary, and wires onOpenMap from MobileStudio', () => {
    const arSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'studio', 'ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.match(arSrc, /const \[hasBeenUnpaused, setHasBeenUnpaused\] = useState\(\(\) => !effectiveRenderPaused\);/);
    assert.match(arSrc, /if \(!hasBeenUnpaused\) return undefined;/);
    assert.match(arSrc, /<SceneErrorBoundary[\s\S]*?suppressed=\{Boolean\(props\.renderPaused \|\| props\.cameraHidden\)\}[\s\S]*?scopedToArViewport/);
    assert.match(arSrc, /onOpenMap=\{props\.onOpenMap\}/);
    assert.match(arSrc, /ar-webgl-recovery-close-btn/);
    assert.match(arSrc, /title="Why 3D is refreshing"/);

    const mobileStudioSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'MobileStudio.jsx'),
      'utf8'
    );
    assert.match(mobileStudioSrc, /onOpenMap=\{\(\) => ar\.setMapOpen\(true\)\}/);
    assert.match(mobileStudioSrc, /chat\.chatSelection \|\|\s*profileHandle \|\|/);
  });

  test('6. SculptureViewer3D shows plain-English non-blocking WebGL fallback with InfoTip details and preserves click-to-modify', async () => {
    const viewerOut = path.join(tmpDir, 'SculptureViewer3D.mjs');
    await esbuild.build({
      entryPoints: [path.resolve(ROOT, 'client/src/components/SculptureViewer3D.jsx')],
      outfile: viewerOut,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl', 'ethers'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-assets',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    const { default: SculptureViewer3D } = await import(`file://${viewerOut.replace(/\\/g, '/')}`);

    let modelClicked = 0;
    const view = RTL.render(
      React.createElement(SculptureViewer3D, {
        sculpture: {
          id: 'sc-test-webgl',
          title: 'Christmas Tree',
          modelType: 'voxel',
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
        },
        onModelClick: () => {
          modelClicked += 1;
        }
      })
    );

    const notice = view.getByTestId('sculpture-viewer-webgl-notice');
    assert.match(notice.textContent || '', /3D Preview Paused/i);
    assert.doesNotMatch(notice.textContent || '', /THREE\.WebGLRenderer/i);

    // Tapping "i" opens technical explanation + error code without triggering onModelClick
    const infoBtn = view.getByRole('button', { name: /Info: Why 3D graphics paused/i });
    RTL.fireEvent.click(infoBtn);
    assert.ok(view.getByTestId('sculpture-viewer-webgl-notice-tech-details'));
    assert.equal(modelClicked, 0, 'Clicking InfoTip inside WebGL notice must not leak to canvas click');

    // Tapping Hide dismisses the notice cleanly
    RTL.fireEvent.click(view.getByTestId('sculpture-viewer-webgl-notice-dismiss-btn'));
    assert.equal(view.queryByTestId('sculpture-viewer-webgl-notice'), null);

    // Clicking the canvas host itself still fires onModelClick
    RTL.fireEvent.click(view.getByTestId('sculpture-viewer-canvas-host'));
    assert.equal(modelClicked, 1);
  });

  test('7. NotificationModelPreview3D and ProfileObjectAngleEditor surface plain-English WebGL notices with InfoTip details and Retry without leaking taps', async () => {
    const buildJsx = async (relPath, outName) => {
      const outFile = path.join(tmpDir, outName);
      await esbuild.build({
        entryPoints: [path.resolve(ROOT, relPath)],
        outfile: outFile,
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        platform: 'browser',
        loader: { '.svg': 'dataurl', '.png': 'dataurl' },
        external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl', 'ethers'],
        define: {
          'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
        },
        plugins: [
          {
            name: 'stub-assets',
            setup(build) {
              build.onResolve({ filter: /\.css$/ }, (args) => ({
                path: args.path,
                namespace: 'css-stub'
              }));
              build.onResolve({ filter: /\?url$/ }, () => ({
                path: 'stub-url',
                namespace: 'url-stub'
              }));
              build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
                contents: '',
                loader: 'js'
              }));
              build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
                contents: 'export default "";',
                loader: 'js'
              }));
            }
          }
        ]
      });
      return import(`file://${outFile.replace(/\\/g, '/')}`);
    };

    const { default: NotificationModelPreview3D } = await buildJsx(
      'client/src/components/NotificationModelPreview3D.jsx',
      'NotificationModelPreview3D.mjs'
    );
    let openedFullPreview = 0;
    const notifView = RTL.render(
      React.createElement(NotificationModelPreview3D, {
        request: {
          id: 'req-webgl-1',
          status: 'pending',
          action: 'publish_sculpture',
          title: 'Neon Cat',
          payload: {
            title: 'Neon Cat',
            lat: 39.7285,
            lng: -121.8375,
            voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
          }
        },
        onOpenFullPreview: () => {
          openedFullPreview += 1;
        }
      })
    );

    const pill = notifView.getByTestId('notif-3d-webgl-pill');
    assert.match(pill.textContent || '', /3D paused/i);
    assert.equal(notifView.queryByText(/Drag to spin/i), null);
    RTL.fireEvent.click(notifView.getByRole('button', { name: /Info: Why 3D graphics paused/i }));
    assert.ok(notifView.getByTestId('notif-3d-webgl-pill-tech-details'));
    assert.equal(openedFullPreview, 0, 'Clicking InfoTip in notification preview must not open full preview');
    RTL.cleanup();

    const { default: ProfileObjectAngleEditor } = await buildJsx(
      'client/src/components/ProfileObjectAngleEditor.jsx',
      'ProfileObjectAngleEditor.mjs'
    );
    const editorView = RTL.render(
      React.createElement(ProfileObjectAngleEditor, {
        sculpture: {
          id: 'sc-prof-1',
          title: 'Dragon Crown',
          modelType: 'voxel',
          voxels: [{ x: 0, y: 0, z: 0, color: '#ff3e7f' }]
        },
        targetKind: 'avatar',
        onApplyImage: () => {},
        onCancel: () => {}
      })
    );
    const editorNotice = editorView.getByTestId('profile-3d-editor-webgl-notice');
    assert.match(editorNotice.textContent || '', /Live 3D Preview Paused/i);
    RTL.fireEvent.click(editorView.getByRole('button', { name: /Info: Why 3D graphics paused/i }));
    assert.ok(editorView.getByTestId('profile-3d-editor-webgl-notice-tech-details'));
    RTL.fireEvent.click(editorView.getByTestId('profile-3d-editor-webgl-notice-dismiss-btn'));
    assert.equal(editorView.queryByTestId('profile-3d-editor-webgl-notice'), null);
  });
});
