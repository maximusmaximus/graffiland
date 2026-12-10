import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

const ROOT = path.resolve(process.cwd());

describe('Center Tool & Block-Diameter Reticle Circle (Brush & Pencil)', () => {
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
          }
        }
      ],
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-tool-reticle-'));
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
    dom.window.HTMLCanvasElement.prototype.getContext = (kind) =>
      kind === '2d'
        ? {
            createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
            getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
            putImageData: () => {},
            clearRect: () => {},
            drawImage: () => {}
          }
        : null;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  test('1. computeCenterToolReticleMetrics scales strictly across S/M/L/XL, Brush vs Pencil, and depth', async () => {
    const { computeCenterToolReticleMetrics } = await loadJsxModule(
      'client/src/utils/toolReticleSizing.js'
    );

    for (const depthMeters of [0.8, 1.8, 3.0]) {
      const s = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 0.5, depthMeters });
      const m = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 1, depthMeters });
      const l = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 1.5, depthMeters });
      const xl = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 2, depthMeters });
      assert.ok(
        s.diameterPx < m.diameterPx && m.diameterPx < l.diameterPx && l.diameterPx < xl.diameterPx,
        `Pencil diameter must scale monotonically at depth=${depthMeters}m: ${s.diameterPx}, ${m.diameterPx}, ${l.diameterPx}, ${xl.diameterPx}`
      );

      const brushM = computeCenterToolReticleMetrics({ tool: 'brush', blockSize: 1, depthMeters });
      assert.ok(
        brushM.diameterPx > m.diameterPx,
        `Brush diameter (${brushM.diameterPx}) must reflect spray cone wider than Pencil (${m.diameterPx})`
      );
      assert.equal(brushM.blockDiameterPx, m.blockDiameterPx);
    }

    const nearM = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 1, depthMeters: 0.8 });
    const farM = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 1, depthMeters: 2.4 });
    assert.ok(nearM.diameterPx > farM.diameterPx, 'Closer surface depth must render a larger projected diameter');
  });

  test('2. ToolCenterReticle displays tool/block diameter circle, locks & draws on hold, and unlocks on tap to change location', async () => {
    const { default: ToolCenterReticle, RETICLE_HOLD_LOCK_DRAW_MS } = await loadJsxModule(
      'client/src/components/studio/ToolCenterReticle.jsx'
    );

    let setSurfaceCalls = 0;
    let unlockSurfaceCalls = 0;
    let drawCenterCalls = 0;
    let holdStartCalls = 0;
    let holdStopCalls = 0;

    // 2a) Non-drawing modes (e.g. preview) keep standard passive .reticle
    const previewView = RTL.render(
      React.createElement(ToolCenterReticle, {
        tool: 'preview',
        blockSize: 1
      })
    );
    assert.equal(previewView.queryByTestId('tool-center-reticle'), null);
    assert.ok(previewView.container.querySelector('.reticle'));
    cleanup();

    // 2b) Unlocked Brush -> click & hold locks surface and immediately starts drawing at that location
    const view = RTL.render(
      React.createElement(ToolCenterReticle, {
        tool: 'brush',
        blockSize: 0.5,
        color: '#ef4444',
        reachMeters: 1.4,
        surfaceAnchor: null,
        onSetCenterSurface: () => {
          setSurfaceCalls += 1;
          return { x: 0, y: 0, z: -1.4, nx: 0, ny: 0, nz: 1, depthM: 1.4, locked: true };
        },
        onUnlockCenterSurface: () => {
          unlockSurfaceCalls += 1;
        },
        onDrawAtCenter: () => {
          drawCenterCalls += 1;
        },
        onStartCenterBrushHold: () => {
          holdStartCalls += 1;
        },
        onStopCenterBrushHold: () => {
          holdStopCalls += 1;
        }
      })
    );

    const reticle = view.getByTestId('tool-center-reticle');
    const ring = view.getByTestId('tool-reticle-ring');
    const smallDiameter = Number(reticle.getAttribute('data-diameter-px'));
    assert.equal(reticle.getAttribute('data-surface-set'), 'false');
    assert.equal(reticle.getAttribute('data-surface-locked'), 'false');
    assert.match(view.getByTestId('tool-reticle-caption').textContent, /Hold to lock & draw/i);
    assert.equal(ring.style.width, `${smallDiameter}px`);

    // Hold inside unlocked circle -> locks & starts spraying immediately
    RTL.fireEvent.pointerDown(reticle, { button: 0, pointerId: 1 });
    await new Promise((r) => setTimeout(r, RETICLE_HOLD_LOCK_DRAW_MS + 40));
    assert.equal(setSurfaceCalls, 1, 'Holding unlocked circle must lock the drawing surface');
    assert.equal(holdStartCalls, 1, 'Holding unlocked Brush circle must start spraying immediately');
    RTL.fireEvent.pointerUp(reticle, { button: 0, pointerId: 1 });
    assert.equal(holdStopCalls, 1, 'Releasing circle hold must stop spraying while keeping lock');
    assert.equal(unlockSurfaceCalls, 0, 'Releasing a hold stroke must NOT unlock the surface');

    // 2c) Rerender with XL block & locked surface -> circle grows, shows lock dot, tap unlocks to change location
    view.rerender(
      React.createElement(ToolCenterReticle, {
        tool: 'pencil',
        blockSize: 2,
        color: '#ef4444',
        reachMeters: 1.4,
        surfaceAnchor: { x: 0, y: 0, z: -1.4, nx: 0, ny: 0, nz: 1, depthM: 1.4, locked: true },
        onSetCenterSurface: () => {
          setSurfaceCalls += 1;
          return { x: 0, y: 0, z: -1.4, nx: 0, ny: 0, nz: 1, depthM: 1.4, locked: true };
        },
        onUnlockCenterSurface: () => {
          unlockSurfaceCalls += 1;
        },
        onDrawAtCenter: () => {
          drawCenterCalls += 1;
        },
        onStartCenterBrushHold: () => {
          holdStartCalls += 1;
        },
        onStopCenterBrushHold: () => {
          holdStopCalls += 1;
        }
      })
    );

    const xlDiameter = Number(view.getByTestId('tool-center-reticle').getAttribute('data-diameter-px'));
    assert.ok(xlDiameter > smallDiameter, 'Selecting XL block must increase center circle diameter');
    assert.equal(view.getByTestId('tool-center-reticle').getAttribute('data-surface-set'), 'true');
    assert.ok(view.getByTestId('tool-reticle-lock-dot'), 'Locked circle must show subtle lock dot');

    // Quick tap on locked circle unlocks so user can change location (and synthetic click does NOT re-lock!)
    RTL.fireEvent.pointerDown(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 2 });
    RTL.fireEvent.pointerUp(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 2 });
    RTL.fireEvent.click(view.getByTestId('tool-center-reticle'));
    assert.equal(unlockSurfaceCalls, 1, 'Clicking locked circle again must unlock to change location');
    assert.equal(setSurfaceCalls, 1, 'Synthetic click after pointerUp must NOT re-lock');
    assert.equal(drawCenterCalls, 0, 'Unlocking click must NOT place an unwanted stray block');

    // 2d) Holding an already-locked circle in Brush mode keeps lock & sprays on that surface
    view.rerender(
      React.createElement(ToolCenterReticle, {
        tool: 'brush',
        blockSize: 2,
        color: '#00f5d4',
        reachMeters: 1.4,
        surfaceAnchor: { x: 0, y: 0, z: -1.4, nx: 0, ny: 0, nz: 1, depthM: 1.4, locked: true },
        onSetCenterSurface: () => {
          setSurfaceCalls += 1;
        },
        onUnlockCenterSurface: () => {
          unlockSurfaceCalls += 1;
        },
        onDrawAtCenter: () => {
          drawCenterCalls += 1;
        },
        onStartCenterBrushHold: () => {
          holdStartCalls += 1;
        },
        onStopCenterBrushHold: () => {
          holdStopCalls += 1;
        }
      })
    );

    const brushXlDiameter = Number(
      view.getByTestId('tool-center-reticle').getAttribute('data-diameter-px')
    );
    assert.ok(brushXlDiameter > xlDiameter, 'Brush diameter should exceed Pencil for the same XL block');

    RTL.fireEvent.pointerDown(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 3 });
    await new Promise((r) => setTimeout(r, RETICLE_HOLD_LOCK_DRAW_MS + 40));
    assert.equal(setSurfaceCalls, 1, 'Holding already-locked circle must keep existing surface lock');
    assert.equal(holdStartCalls, 2, 'Holding locked circle in Brush mode must start continuous spray');
    RTL.fireEvent.pointerUp(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 3 });
    assert.equal(holdStopCalls, 2, 'Releasing circle hold must stop continuous spray');
    assert.equal(unlockSurfaceCalls, 1, 'Releasing hold must NOT unlock');
    cleanup();
  });

  test('3. End-to-end with useVoxelBrush: hold circle locks & draws voxel synchronously; tap circle again unlocks to change location', async () => {
    const { default: ToolCenterReticle, RETICLE_HOLD_LOCK_DRAW_MS } = await loadJsxModule(
      'client/src/components/studio/ToolCenterReticle.jsx'
    );
    const { useVoxelBrush } = await loadJsxModule('client/src/hooks/useVoxelBrush.js');

    function CenterCircleDrawHarness() {
      const polRef = React.useRef({
        analyzeSurfacePatch: () => ({ sharpnessScore: 0.42 })
      });
      const rawOrientationRef = React.useRef(null);
      const fallbackEulerRef = React.useRef({ yaw: 0, pitch: 0 });
      const canvasHostRef = React.useRef({
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 })
      });
      const cameraRef = React.useRef(null);
      if (!cameraRef.current) {
        const cam = new THREE.PerspectiveCamera(65, 390 / 844, 0.05, 100);
        cam.position.set(0, 0.4, 2.2);
        cam.lookAt(0, 0.4, 0);
        cam.updateMatrixWorld(true);
        cameraRef.current = cam;
      }
      const draftGroupRef = React.useRef(new THREE.Group());
      const transformBoxRef = React.useRef(null);
      const surfaceMarkerRef = React.useRef(null);
      const shadowPlaneRef = React.useRef(null);
      const gridHelperRef = React.useRef(null);
      const nearbyGroupRef = React.useRef(new THREE.Group());
      const arTargetedIdRef = React.useRef('');
      const locationRef = React.useRef({ lat: 39.73, lng: -121.84 });

      const brush = useVoxelBrush({
        config: { policy: {} },
        initialDraft: {},
        user: { id: 'u1', username: 'creator' },
        location: locationRef.current,
        locationRef,
        cameraReady: true,
        sceneScan: { optimal: true, scannedCount: 7, targetCount: 7 },
        calibrationReady: true,
        polRef,
        rawOrientationRef,
        fallbackEulerRef,
        enterFullscreen: () => {},
        setSensorBanner: () => {},
        showTemporaryHint: () => {},
        canvasHostRef,
        cameraRef,
        draftGroupRef,
        transformBoxRef,
        surfaceMarkerRef,
        shadowPlaneRef,
        gridHelperRef,
        nearbyGroupRef,
        arTargetedIdRef,
        setArTargetedSculpture: () => {},
        arPinPreview: null,
        openCameraSelectedChat: () => {},
        openAgentHandoffRef: React.useRef(() => {}),
        openPublishSheetRef: React.useRef(() => {})
      });

      return React.createElement(
        'div',
        null,
        React.createElement('div', { 'data-testid': 'voxel-count' }, String(brush.voxels.length)),
        React.createElement(
          'div',
          { 'data-testid': 'surface-label' },
          brush.surfaceAnchor?.locked ? brush.surfaceAnchor.label : 'unlocked'
        ),
        React.createElement(ToolCenterReticle, {
          tool: brush.tool,
          blockSize: brush.blockSize,
          color: brush.color,
          reachMeters: brush.reachMeters,
          surfaceAnchor: brush.surfaceAnchor,
          painting: brush.painting,
          onSetCenterSurface: (opts) => brush.selectSurfaceAtScreenPoint(undefined, undefined, opts),
          onUnlockCenterSurface: () => brush.unlockSurfaceAnchor(),
          onDrawAtCenter: brush.drawAtCenter,
          onStartCenterBrushHold: () => brush.startContinuousHoldTool('brush'),
          onStopCenterBrushHold: brush.stopBrushPainting
        })
      );
    }

    const view = RTL.render(React.createElement(CenterCircleDrawHarness));
    assert.equal(view.getByTestId('surface-label').textContent, 'unlocked');
    assert.equal(view.getByTestId('voxel-count').textContent, '0');

    // Click & hold on circle locks surface synchronously AND draws immediately at that location!
    await RTL.act(async () => {
      RTL.fireEvent.pointerDown(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 10 });
      await new Promise((r) => setTimeout(r, RETICLE_HOLD_LOCK_DRAW_MS + 40));
      RTL.fireEvent.pointerUp(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 10 });
    });

    assert.notEqual(view.getByTestId('surface-label').textContent, 'unlocked');
    assert.equal(view.getByTestId('voxel-count').textContent, '1');

    // Clicking the circle again unlocks so user can change draw location without placing a stray block!
    await RTL.act(async () => {
      RTL.fireEvent.pointerDown(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 11 });
      RTL.fireEvent.pointerUp(view.getByTestId('tool-center-reticle'), { button: 0, pointerId: 11 });
      RTL.fireEvent.click(view.getByTestId('tool-center-reticle'));
    });
    assert.equal(view.getByTestId('surface-label').textContent, 'unlocked');
    assert.equal(view.getByTestId('voxel-count').textContent, '1');
    cleanup();
  });

  test('4. computeReticleCaptionPlacement keeps the tool caption unobstructed (below, above, left/right slide, side lane, compact wrap, and inside-top)', async () => {
    const { computeReticleCaptionPlacement } = await import(
      '../client/src/utils/toolReticleSizing.js'
    );

    const overlapsAny = (res, width, height, obstacles) =>
      obstacles.some((o) => {
        const ix = Math.min(res.left + width, o.right) - Math.max(res.left, o.left);
        const iy = Math.min(res.top + height, o.bottom) - Math.max(res.top, o.top);
        return ix > 0 && iy > 0;
      });

    // 4a. Default clear phone viewport keeps label centered below the ring
    const clear = computeReticleCaptionPlacement({
      anchorRect: { left: 166, top: 382, right: 246, bottom: 462 },
      captionSize: { width: 152, height: 22 },
      viewportRect: { left: 0, top: 0, right: 412, bottom: 844 },
      obstacles: [{ left: 162, top: 680, right: 250, bottom: 722 }]
    });
    assert.equal(clear.placement, 'below');
    assert.equal(clear.blocked, false);
    assert.equal(clear.compact, false);

    // 4b. Large 10x Brush ring on compact phone where calibration pill (🎯🔄) covers below -> flips cleanly above
    const calFab = { left: 164, top: 492, right: 248, bottom: 534 };
    const topHud = { left: 12, top: 12, right: 400, bottom: 62 };
    const carousel = { left: 86, top: 542, right: 326, bottom: 686 };
    const mobileBlockedBottom = computeReticleCaptionPlacement({
      anchorRect: { left: 56, top: 204, right: 356, bottom: 504 },
      captionSize: { width: 152, height: 22 },
      viewportRect: { left: 0, top: 0, right: 412, bottom: 700 },
      obstacles: [topHud, calFab, carousel],
      coreHeightPx: 230
    });
    assert.equal(mobileBlockedBottom.placement, 'above');
    assert.equal(mobileBlockedBottom.blocked, false);
    assert.equal(overlapsAny(mobileBlockedBottom, 152, 22, [topHud, calFab, carousel]), false);
    assert.ok(mobileBlockedBottom.top >= 10 && mobileBlockedBottom.left >= 10);

    // 4c. Both below-center and above-center covered -> slides cleanly left or right of the bottom obstacle
    const topBanner = { left: 40, top: 150, right: 372, bottom: 202 };
    const slideSide = computeReticleCaptionPlacement({
      anchorRect: { left: 56, top: 204, right: 356, bottom: 504 },
      captionSize: { width: 136, height: 22 },
      viewportRect: { left: 0, top: 0, right: 412, bottom: 700 },
      obstacles: [topHud, topBanner, calFab, carousel],
      coreHeightPx: 230
    });
    assert.ok(
      slideSide.placement === 'below-left' || slideSide.placement === 'below-right',
      `expected below-left or below-right, got ${slideSide.placement}`
    );
    assert.equal(slideSide.blocked, false);
    assert.equal(overlapsAny(slideSide, 136, 22, [topHud, topBanner, calFab, carousel]), false);

    // 4d. Short landscape viewport with top & bottom blocked and right mode rail close -> moves beside ring on the left
    const landscapeObstacles = [
      { left: 10, top: 8, right: 834, bottom: 58 },
      { left: 260, top: 286, right: 584, bottom: 354 },
      { left: 564, top: 64, right: 834, bottom: 300 }
    ];
    const landscapeLeft = computeReticleCaptionPlacement({
      anchorRect: { left: 302, top: 56, right: 542, bottom: 296 },
      captionSize: { width: 152, height: 22 },
      viewportRect: { left: 0, top: 0, right: 844, bottom: 360 },
      obstacles: landscapeObstacles
    });
    assert.equal(landscapeLeft.placement, 'left');
    assert.equal(landscapeLeft.blocked, false);
    assert.equal(overlapsAny(landscapeLeft, 152, 22, landscapeObstacles), false);

    // 4e. Left side blocked in landscape -> shifts to the right side of the ring
    const landscapeLeftBlocked = [
      { left: 10, top: 8, right: 834, bottom: 58 },
      { left: 260, top: 286, right: 584, bottom: 354 },
      { left: 10, top: 64, right: 292, bottom: 300 }
    ];
    const landscapeRight = computeReticleCaptionPlacement({
      anchorRect: { left: 302, top: 56, right: 542, bottom: 296 },
      captionSize: { width: 152, height: 22 },
      viewportRect: { left: 0, top: 0, right: 844, bottom: 360 },
      obstacles: landscapeLeftBlocked
    });
    assert.equal(landscapeRight.placement, 'right');
    assert.equal(landscapeRight.blocked, false);
    assert.equal(overlapsAny(landscapeRight, 152, 22, landscapeLeftBlocked), false);

    // 4f. Narrow side lane beside bottom obstacle triggers compact wrapping instead of overlapping
    const wideBottomCenter = { left: 138, top: 492, right: 274, bottom: 544 };
    const compactSide = computeReticleCaptionPlacement({
      anchorRect: { left: 46, top: 184, right: 366, bottom: 486 },
      captionSize: { width: 168, height: 22 },
      viewportRect: { left: 0, top: 0, right: 412, bottom: 700 },
      obstacles: [
        { left: 0, top: 0, right: 412, bottom: 182 },
        wideBottomCenter,
        { left: 0, top: 552, right: 412, bottom: 700 }
      ]
    });
    assert.equal(compactSide.blocked, false);
    assert.equal(compactSide.compact, true);
    assert.ok(compactSide.left >= 10 && compactSide.left + compactSide.maxWidth <= 402);
    assert.equal(
      overlapsAny(compactSide, compactSide.maxWidth, 42, [wideBottomCenter]),
      false
    );

    // 4g. When every outer edge around an oversized ring is blocked, tucks cleanly inside the upper inner arc
    const walledIn = [
      { left: 0, top: 0, right: 390, bottom: 150 },
      { left: 0, top: 440, right: 390, bottom: 600 },
      { left: 0, top: 150, right: 58, bottom: 440 },
      { left: 332, top: 150, right: 390, bottom: 440 }
    ];
    const inside = computeReticleCaptionPlacement({
      anchorRect: { left: 45, top: 145, right: 345, bottom: 445 },
      captionSize: { width: 148, height: 22 },
      viewportRect: { left: 0, top: 0, right: 390, bottom: 600 },
      obstacles: walledIn,
      coreHeightPx: 220
    });
    assert.equal(inside.placement, 'inside-top');
    assert.equal(inside.blocked, false);
  });

  test('5. ToolCenterReticle repositions its caption live away from overlapping HUD elements inside .mobile-fullscreen', async () => {
    const { default: ToolCenterReticle } = await loadJsxModule(
      'client/src/components/studio/ToolCenterReticle.jsx'
    );
    const makeRect = (left, top, right, bottom) => ({
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      x: left,
      y: top,
      toJSON: () => ({})
    });

    function StudioHarness({ blockTop = false }) {
      return React.createElement(
        'div',
        { className: 'mobile-fullscreen', 'data-testid': 'studio-root' },
        React.createElement(ToolCenterReticle, {
          tool: 'brush',
          blockSize: 10,
          viewportWidth: 412,
          surfaceAnchor: null
        }),
        React.createElement(
          'div',
          { className: 'hud-layer' },
          React.createElement('div', {
            className: 'scene-scan-box hud-interactive collapsed minimized-fab',
            'data-testid': 'mock-cal-fab'
          }),
          blockTop
            ? React.createElement('div', {
                className: 'mobile-hud-banner hud-interactive',
                'data-testid': 'mock-top-banner'
              })
            : null
        )
      );
    }

    const origGbr = dom.window.HTMLElement.prototype.getBoundingClientRect;
    dom.window.HTMLElement.prototype.getBoundingClientRect = function mockGbr() {
      const tid = this.getAttribute?.('data-testid');
      if (tid === 'studio-root') return makeRect(0, 0, 412, 700);
      if (tid === 'tool-center-reticle') return makeRect(72, 210, 340, 490);
      if (tid === 'tool-reticle-ring') return makeRect(62, 206, 350, 494);
      if (tid === 'tool-reticle-caption') return makeRect(130, 502, 282, 524);
      if (tid === 'mock-cal-fab') return makeRect(164, 490, 248, 534);
      if (tid === 'mock-top-banner') return makeRect(30, 152, 382, 202);
      return origGbr.call(this);
    };

    try {
      const view = RTL.render(React.createElement(StudioHarness, { blockTop: false }));
      const caption = view.getByTestId('tool-reticle-caption');
      assert.equal(caption.getAttribute('data-placement'), 'above');
      assert.equal(caption.getAttribute('data-blocked'), 'false');
      assert.ok(parseFloat(caption.style.top) <= 198, `expected caption above ring, got ${caption.style.top}`);

      // Mounting a blocking top banner dynamically pushes the caption beside the bottom calibration FAB (left/right)
      view.rerender(React.createElement(StudioHarness, { blockTop: true }));
      await RTL.waitFor(() => {
        const movedEl = view.getByTestId('tool-reticle-caption');
        const movedPlacement = movedEl.getAttribute('data-placement');
        assert.ok(
          movedPlacement === 'below-left' ||
            movedPlacement === 'below-right' ||
            movedPlacement === 'inside-top',
          `expected lateral or inner dodge when top and bottom are blocked, got ${movedPlacement} (${movedEl.getAttribute('style')})`
        );
        assert.equal(movedEl.getAttribute('data-blocked'), 'false');
      });
    } finally {
      dom.window.HTMLElement.prototype.getBoundingClientRect = origGbr;
      cleanup();
    }
  });

  test('6. Brush/non-pencil reticle matches XL (2x) palette badge cap, lock dot defaults clear of right rail, and caption names the active tool', async () => {
    const { normalizeBlockScaleForTool } = await import('../shared/voxelStroke.mjs');
    const { computeCenterToolReticleMetrics, computeReticleBadgeCorner } = await import(
      '../client/src/utils/toolReticleSizing.js'
    );
    const { default: ToolCenterReticle } = await loadJsxModule(
      'client/src/components/studio/ToolCenterReticle.jsx'
    );
    const { default: StudioDockDrawer } = await loadJsxModule(
      'client/src/components/studio/StudioDockDrawer.jsx'
    );

    assert.equal(normalizeBlockScaleForTool(10, 'brush'), 2);
    assert.equal(normalizeBlockScaleForTool(10, 'stack'), 2);
    assert.equal(normalizeBlockScaleForTool(10, 'pencil'), 10);
    assert.equal(normalizeBlockScaleForTool(10, 'pen'), 10);

    const brush10 = computeCenterToolReticleMetrics({ tool: 'brush', blockSize: 10 });
    const brush2 = computeCenterToolReticleMetrics({ tool: 'brush', blockSize: 2 });
    assert.equal(brush10.blockScale, 2);
    assert.equal(brush10.sizePresetLabel, 'XL');
    assert.equal(brush10.diameterPx, brush2.diameterPx);
    assert.equal(brush10.blockDiameterPx, brush2.blockDiameterPx);

    const pencil10 = computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: 10 });
    assert.equal(pencil10.blockScale, 10);
    assert.equal(pencil10.sizePresetLabel, '10×');

    // Brush with stored blockSize=10 shows XL on BOTH reticle and palette FAB
    const brushView = RTL.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ToolCenterReticle, { tool: 'brush', blockSize: 10 }),
        React.createElement(StudioDockDrawer, {
          dockOpen: false,
          onToggleDock: () => {},
          tool: 'brush',
          blockSize: 10,
          color: '#00f5d4',
          material: 'matte',
          reachMeters: 1.8
        })
      )
    );
    assert.equal(brushView.getByTestId('tool-center-reticle').getAttribute('data-size-label'), 'XL');
    assert.equal(brushView.container.querySelector('.palette-fab-size-tag')?.textContent, 'XL');
    assert.match(brushView.getByTestId('tool-reticle-caption').textContent, /^Brush · XL · Hold to lock & draw$/);
    cleanup();

    // Switching back to Pencil preserves 10x across BOTH reticle and palette FAB
    const pencilView = RTL.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(ToolCenterReticle, {
          tool: 'pencil',
          blockSize: 10,
          surfaceAnchor: { locked: true, label: 'Wall', depthM: 1.8 }
        }),
        React.createElement(StudioDockDrawer, {
          dockOpen: false,
          onToggleDock: () => {},
          tool: 'pencil',
          blockSize: 10,
          color: '#00f5d4',
          material: 'matte',
          reachMeters: 1.8
        })
      )
    );
    assert.equal(pencilView.getByTestId('tool-center-reticle').getAttribute('data-size-label'), '10×');
    assert.equal(pencilView.container.querySelector('.palette-fab-size-tag')?.textContent, '10×');
    assert.match(pencilView.getByTestId('tool-reticle-caption').textContent, /^Pencil · 10× · Wall · /);
    assert.equal(pencilView.getByTestId('tool-reticle-lock-dot').getAttribute('data-corner'), 'top-left');
    cleanup();

    // Tool display prefixes for pen, spraycan, erase, and stack
    const toolExpectations = [
      { props: { tool: 'pen', blockSize: 10 }, pattern: /^Pen · 10× · / },
      { props: { tool: 'spraycan', spraycanStartPx: 2, spraycanEndPx: 8 }, pattern: /^Spraycan · EXP · 2→8px · / },
      { props: { tool: 'erase', blockSize: 10 }, pattern: /^Eraser · / },
      { props: { tool: 'stack', blockSize: 10 }, pattern: /^Stack · XL · / }
    ];
    for (const { props, pattern } of toolExpectations) {
      const v = RTL.render(React.createElement(ToolCenterReticle, props));
      assert.match(v.getByTestId('tool-reticle-caption').textContent, pattern);
      cleanup();
    }

    // Lock badge picks top-left on 360px phone (clear of right mode rail), and flips when top-left is blocked
    const ring360 = { left: 76, top: 217, right: 283, bottom: 424 };
    const vp360 = { left: 0, top: 0, right: 360, bottom: 640 };
    const rightRail = { left: 278, top: 150, right: 350, bottom: 356 };
    assert.equal(
      computeReticleBadgeCorner({ ringRect: ring360, viewportRect: vp360, obstacles: [rightRail] }),
      'top-left'
    );
    const topLeftBlocker = { left: 86, top: 228, right: 132, bottom: 268 };
    const flipped = computeReticleBadgeCorner({
      ringRect: ring360,
      viewportRect: vp360,
      obstacles: [topLeftBlocker]
    });
    assert.equal(flipped, 'top-right');
    const topRightBlocker = { left: 232, top: 228, right: 278, bottom: 268 };
    assert.equal(
      computeReticleBadgeCorner({
        ringRect: ring360,
        viewportRect: vp360,
        obstacles: [topLeftBlocker, topRightBlocker]
      }),
      'bottom-left'
    );
  });
});
