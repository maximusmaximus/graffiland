import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';
import {
  computeArFloatingHudExclusionZones,
  projectArLandCenterLabels
} from '../client/src/utils/arFloatingLandLabels.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function rectsOverlap(a, b, pad = 0) {
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

describe('Mobile AR HUD Non-Overlapping Views (Done Pill, AR Card, Right Rail & Floating Land Labels)', () => {
  let dom;
  let React;
  let RTL;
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
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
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
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-ar-hud-no-overlap-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        clipboard: { writeText: async () => {} }
      },
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    RTL?.cleanup();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. projectArLandCenterLabels nudges right-edge AR land labels cleanly left of the Stack/Review/Snap rail and keeps all labels clear of bottom AR card & Done pill', () => {
    const vw = 390;
    const vh = 780;
    const cam = new THREE.PerspectiveCamera(60, vw / vh, 0.1, 300);
    cam.position.set(0, 1.6, 0);
    cam.lookAt(0, 1.6, -20);
    cam.updateMatrixWorld();

    // Exact live HUD obstacles mirroring a 390x780 mobile AR screen in Review mode
    const rightRail = { x: 312, y: 210, w: 68, h: 176 }; // Stack / Review / Snap rail
    const arCard = { x: 18, y: 528, w: 354, h: 110 }; // Bottom targeted card
    const donePill = { x: 129, y: 454, w: 132, h: 46 }; // Lifted Done pill above card
    const reservedRects = [rightRail, arCard, donePill];

    // Place one land on the right edge inside the portrait frustum (anchorX ~ 355px,
    // right behind the Stack/Review/Snap rail at x=312..380) and one on the upper left
    const projected = projectArLandCenterLabels({
      prismNodes: [
        {
          userData: {
            parcelId: 'GLAND-RIGHT',
            displayName: '2nd & Main East',
            insideParcel: false,
            distanceMeters: 22,
            landCenterLocal: new THREE.Vector3(3.8, 3.6, -16),
            topCenterLocal: new THREE.Vector3(3.8, 4.6, -16)
          }
        },
        {
          userData: {
            parcelId: 'GLAND-LEFT',
            displayName: 'Eyeball Pumpkin 1',
            insideParcel: false,
            distanceMeters: 15,
            landCenterLocal: new THREE.Vector3(-2.6, 5.4, -14),
            topCenterLocal: new THREE.Vector3(-2.6, 6.2, -14)
          }
        }
      ],
      camera: cam,
      viewportWidth: vw,
      viewportHeight: vh,
      safeTopPx: 148,
      safeBottomPx: 340,
      reservedRects
    });

    const rightLabel = projected.find((p) => p.parcelId === 'GLAND-RIGHT');
    const leftLabel = projected.find((p) => p.parcelId === 'GLAND-LEFT');
    assert.ok(rightLabel && rightLabel.visible, 'Right-side land label must remain visible after nudging clear of the right rail');
    assert.ok(leftLabel && leftLabel.visible, 'Left-side land label must remain visible');
    const rightPillRect = {
      x: rightLabel.pillX - 86,
      y: rightLabel.pillY - 19,
      w: 172,
      h: 38
    };
    const leftPillRect = {
      x: leftLabel.pillX - 86,
      y: leftLabel.pillY - 19,
      w: 172,
      h: 38
    };
    assert.equal(
      rectsOverlap(rightPillRect, leftPillRect, 0),
      false,
      'Floating AR land pills must never overlap each other'
    );
    for (const obs of reservedRects) {
      assert.equal(
        rectsOverlap(rightPillRect, obs, 0),
        false,
        `Floating AR land pill (${JSON.stringify(rightPillRect)}) must never overlap HUD obstacle (${JSON.stringify(obs)})`
      );
      assert.equal(
        rectsOverlap(leftPillRect, obs, 0),
        false,
        `Left AR land pill (${JSON.stringify(leftPillRect)}) must never overlap HUD obstacle (${JSON.stringify(obs)})`
      );
    }
    assert.ok(
      rightPillRect.x + rightPillRect.w <= rightRail.x,
      `Right-side label right edge (${rightPillRect.x + rightPillRect.w}) must stay left of right rail (${rightRail.x})`
    );
  });

  test('2. computeArFloatingHudExclusionZones measures top HUD, bottom AR card/Done dock, and side rails together', () => {
    const fakeRects = new Map([
      ['[data-testid="ar-nearby-land-pill"]', { left: 16, top: 68, width: 358, height: 42, bottom: 110 }],
      ['.key-carousel', { left: 75, top: 654, width: 240, height: 112, bottom: 766 }],
      ['.ar-select-card', { left: 18, top: 528, width: 354, height: 110, bottom: 638 }],
      ['.draw-done-center-dock', { left: 129, top: 454, width: 132, height: 46, bottom: 500 }],
      ['.ar-mode-switch-toggle', { left: 312, top: 210, width: 68, height: 176, bottom: 386 }]
    ]);
    const fakeHudRoot = {
      querySelector(sel) {
        const rect = fakeRects.get(sel);
        return rect ? { getBoundingClientRect: () => rect } : null;
      }
    };

    const zones = computeArFloatingHudExclusionZones({
      hudRoot: fakeHudRoot,
      hostRect: { left: 0, top: 0, width: 390, height: 780 },
      pillHalfHeightPx: 19,
      gapPx: 12
    });

    assert.equal(zones.safeTopPx, 141);
    assert.ok(
      zones.safeBottomPx >= 780 - 454 + 19 + 12,
      `safeBottomPx (${zones.safeBottomPx}) must reserve vertical room above the lifted Done pill (y=454)`
    );
    assert.ok(
      zones.reservedRects.some((r) => r.x === 312 && r.w === 68 && r.h === 176),
      'reservedRects must include the right-edge Stack/Review/Snap rail'
    );
  });

  test('3. ToolCarouselBar lifts Done pill above AR select card and SceneCoverageWidget hides minimized calibration chip when AR card is shown', async () => {
    const { default: ToolCarouselBar } = await loadJsxModule(
      'client/src/components/studio/ToolCarouselBar.jsx'
    );
    const { default: SceneCoverageWidget } = await loadJsxModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );

    const baseToolProps = {
      activeKeyTool: 'preview',
      toolAvailability: { preview: { usable: true }, brush: { usable: true } },
      canTouch: true,
      swipeDragPx: 0,
      isDraggingKey: false,
      painting: false,
      mode: 'preview',
      dockOpen: false,
      voxelsLength: 5,
      onDonePublish: () => {},
      artTransform: { locked: false, scale: 1, rotY: 0, rotX: 0, rotZ: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
      onSetArtTransform: () => {},
      onToggleTransformLock: () => {},
      onStepKeyTool: () => {},
      onKeyPointerDown: () => {},
      onKeyPointerMove: () => {},
      onKeyPointerUp: () => {},
      onKeyPointerCancel: () => {}
    };

    // Without AR card -> Done dock sits in default position
    const toolNoCard = RTL.render(
      React.createElement(ToolCarouselBar, { ...baseToolProps, hasArSelectCard: false })
    );
    const dockDefault = toolNoCard.getByTestId('draw-done-center-dock');
    assert.equal(dockDefault.getAttribute('data-above-ar-card'), 'false');
    assert.equal(dockDefault.className.includes('has-ar-select-card'), false);
    RTL.cleanup();

    // With AR card visible -> Done dock lifts cleanly above AR select card
    const toolWithCard = RTL.render(
      React.createElement(ToolCarouselBar, { ...baseToolProps, hasArSelectCard: true })
    );
    const dockLifted = toolWithCard.getByTestId('draw-done-center-dock');
    assert.equal(dockLifted.getAttribute('data-above-ar-card'), 'true');
    assert.ok(dockLifted.className.includes('has-ar-select-card'));
    RTL.cleanup();

    // Minimized calibration chip hides while AR card occupies bottom-center band
    const calHidden = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: { scannedCount: 7, targetCount: 7, coveragePct: 100, optimal: true },
        orbStatus: { keyframes: 2, engine: 'Gyro+ORB' },
        scanBoxCollapsed: true,
        calibrationState: 'calibrated',
        hasArSelectCard: true,
        onToggleCollapse: () => {}
      })
    );
    assert.ok(
      calHidden.getByTestId('scene-coverage-widget').className.includes('hide-on-ar-card'),
      'Minimized calibration chip must hide cleanly while AR select card is displayed'
    );
    RTL.cleanup();
  });

  test('4. CSS & Studio wiring guarantee non-overlapping Done dock, right-rail upper-middle anchor, live card height sync, and obstacle-aware ARViewportCanvas', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    const studioSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MobileStudio.jsx'), 'utf8');
    const topBarSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/StudioHudTopBar.jsx'),
      'utf8'
    );
    const canvasSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );

    assert.match(css, /\.draw-done-center-dock\.has-ar-select-card\s*\{[\s\S]*?--ar-select-card-height/);
    assert.match(css, /\.scene-scan-box\.collapsed\.minimized-fab\.hide-on-ar-card\s*\{[\s\S]*?display:\s*none;/);
    assert.match(css, /\.ar-mode-switch-toggle\s*\{[\s\S]*?top:\s*clamp\(/);
    assert.match(css, /\.ar-select-card:not\(\.is-on-land\)\s+\.ar-select-card-head\s*\{[\s\S]*?padding-right:\s*0;/);

    assert.match(studioSrc, /<ToolCarouselBar[\s\S]*?hasArSelectCard=/);
    assert.match(studioSrc, /<SceneCoverageWidget[\s\S]*?hasArSelectCard=/);
    assert.match(topBarSrc, /--ar-select-card-height/);
    assert.match(canvasSrc, /computeArFloatingHudExclusionZones\(/);
    assert.match(canvasSrc, /reservedRects:\s*cachedReservedRects/);
  });

  test('5. Bottom AR sighting card and On-Land card expose a quick ✕ dismiss button that hides the card without opening details/chat and auto-resets on target change', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );

    const inspected = [];
    const chats = [];
    const sc1 = {
      id: 'sc-colossal',
      title: 'SEBUH — Colossal',
      description: 'Colossal portrait',
      parcelId: 'GLAND-2ND',
      parcelName: '2nd & Main East'
    };
    const sc2 = {
      id: 'sc-pumpkin',
      title: 'Eyeball Pumpkin 1',
      description: 'Floating pumpkin',
      parcelId: 'GLAND-PUMP',
      parcelName: 'Pumpkin Corner'
    };

    // 1) Object Sighting Card: tapping ✕ dismisses immediately without triggering onInspectSculpture
    const baseProps = {
      user: { id: 'u-1', username: 'bigdog' },
      mode: 'preview',
      dockOpen: false,
      location: { lat: 39.7285, lng: -121.8375 },
      cameraReady: true,
      voxels: [],
      originStatus: { originBlocked: false, reason: '' },
      arTargetedSculpture: { sculpture: sc1, distanceM: 49 },
      onInspectSculpture: (sc) => inspected.push(sc.id),
      onOpenLandChat: (land) => chats.push(land?.parcelId)
    };
    const view = RTL.render(React.createElement(StudioHudTopBar, baseProps));
    assert.ok(view.getByTestId('ar-select-card'));
    RTL.fireEvent.click(view.getByTestId('ar-select-card-dismiss-btn'));
    assert.equal(view.queryByTestId('ar-select-card'), null, 'Card must hide immediately on ✕ tap');
    assert.deepEqual(inspected, [], 'Dismissing card must NOT open sculpture details');

    // Aiming at a different sculpture automatically restores the sighting card
    view.rerender(
      React.createElement(StudioHudTopBar, {
        ...baseProps,
        arTargetedSculpture: { sculpture: sc2, distanceM: 18 }
      })
    );
    assert.ok(
      view.getByTestId('ar-select-card').textContent.includes('Eyeball Pumpkin 1'),
      'Targeting a new sculpture must auto-reset dismissal and show the new sighting card'
    );
    RTL.cleanup();

    // 2) Controlled On-Land Card: tapping ✕ calls onDismissArSelectCard without opening Land Chat
    let dismissCalls = 0;
    const landProps = {
      user: { id: 'u-1', username: 'bigdog' },
      mode: 'preview',
      dockOpen: false,
      location: { lat: 39.7285, lng: -121.8375 },
      cameraReady: true,
      voxels: [],
      originStatus: { originBlocked: false, reason: '' },
      nearbyCameraLand: {
        parcelId: 'GLAND-SPATIAL',
        displayName: 'SPATIAL',
        isInside: true,
        chatEnabled: true,
        chatAccessMode: 'open',
        sculptures: [sc1]
      },
      onOpenLandChat: (land) => chats.push(land?.parcelId),
      onDismissArSelectCard: () => {
        dismissCalls += 1;
      }
    };
    const landView = RTL.render(React.createElement(StudioHudTopBar, landProps));
    assert.ok(landView.getByTestId('ar-select-card'));
    RTL.fireEvent.click(landView.getByTestId('ar-select-card-dismiss-btn'));
    assert.equal(dismissCalls, 1);
    assert.deepEqual(chats, [], 'Dismissing On-Land card must NOT open Land Chat');

    // Controlled arSelectCardDismissed=true hides card cleanly
    landView.rerender(
      React.createElement(StudioHudTopBar, { ...landProps, arSelectCardDismissed: true })
    );
    assert.equal(landView.queryByTestId('ar-select-card'), null);
    RTL.cleanup();

    // 3) MobileStudio wires dismissal + auto-reset on Review toggle cleanly
    const studioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(studioSrc, /arSelectCardDismissed=\{isArSelectCardDismissed\}/);
    assert.match(studioSrc, /onDismissArSelectCard=/);
    assert.match(studioSrc, /handleRightToggleSelectReview[\s\S]*?setDismissedArCardKey\(''\)/);
  });
});
