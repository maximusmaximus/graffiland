import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  CALIBRATION_BRIGHT_RECOVER_MS,
  CALIBRATION_MIN_DARK_FRAMES,
  CALIBRATION_STUCK_DENIED_TRIGGER_MS,
  CALIBRATION_STUCK_HINT_MS,
  CALIBRATION_STUCK_TRIGGER_MS,
  CALIBRATION_TOO_DARK_TRIGGER_MS,
  createCalibrationProgressMonitorState,
  evaluateCalibrationReadiness,
  isCameraSceneTooDark,
  stepCalibrationProgressMonitor
} from '../client/src/utils/arCalibrationManager.js';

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

describe('Calibration low-light dismissal & stuck-calibration Nearby Objects redirect', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.cal-low-light-test-'));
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

  test('isCameraSceneTooDark and evaluateCalibrationReadiness detect dark/dim scenes without false positives on bright rooms', () => {
    // Pitch dark camera -> tooDark
    const pitchDark = isCameraSceneTooDark({
      cameraReady: true,
      cameraFrames: 5,
      meanLuminance: 12,
      sceneContrast: 5
    });
    assert.equal(pitchDark.tooDark, true);

    // Dim low-contrast room -> tooDark
    const dimRoom = isCameraSceneTooDark({
      cameraReady: true,
      cameraFrames: 5,
      meanLuminance: 24,
      sceneContrast: 2.5
    });
    assert.equal(dimRoom.tooDark, true);

    // Well-lit room (even low-texture white wall) -> NOT tooDark
    const brightWall = isCameraSceneTooDark({
      cameraReady: true,
      cameraFrames: 6,
      meanLuminance: 135,
      sceneContrast: 2.8
    });
    assert.equal(brightWall.tooDark, false);

    // Readiness strictly blocks calibration when camera is too dark
    const darkReadiness = evaluateCalibrationReadiness({
      cameraReady: true,
      cameraFrames: 6,
      meanLuminance: 14,
      sceneContrast: 2.0,
      orientationInitialized: true,
      scannedCount: 8,
      orbKeyframes: 2
    });
    assert.equal(darkReadiness.sufficient, false);
    assert.equal(darkReadiness.cameraTooDark, true);
    assert.equal(darkReadiness.blockingStep, 'occluded');
    assert.match(darkReadiness.subHint, /well lit/i);
  });

  test('stepCalibrationProgressMonitor triggers too_dark after sustained darkness and recovers when scene brightens', () => {
    const st = createCalibrationProgressMonitorState();

    // Brief darkness (< trigger ms) does not fire prematurely
    const t0 = stepCalibrationProgressMonitor(st, {
      nowMs: 1000,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: CALIBRATION_MIN_DARK_FRAMES,
      cameraTooDark: true,
      blockingStep: 'occluded',
      progressPct: 10
    });
    assert.equal(t0.action, 'none');

    const tMid = stepCalibrationProgressMonitor(st, {
      nowMs: 1000 + CALIBRATION_TOO_DARK_TRIGGER_MS - 300,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: CALIBRATION_MIN_DARK_FRAMES + 2,
      cameraTooDark: true,
      blockingStep: 'occluded',
      progressPct: 10
    });
    assert.equal(tMid.action, 'none');

    // Sustained darkness triggers too_dark action
    const tDark = stepCalibrationProgressMonitor(st, {
      nowMs: 1000 + CALIBRATION_TOO_DARK_TRIGGER_MS + 50,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: CALIBRATION_MIN_DARK_FRAMES + 4,
      cameraTooDark: true,
      blockingStep: 'occluded',
      progressPct: 10
    });
    assert.equal(tDark.action, 'too_dark');

    // Once dismissed for too_dark, moving into a bright scene recovers automatically after grace
    const r0 = stepCalibrationProgressMonitor(st, {
      nowMs: 6000,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: 10,
      cameraTooDark: false,
      dismissedReason: 'too_dark'
    });
    assert.equal(r0.action, 'none');

    const rBright = stepCalibrationProgressMonitor(st, {
      nowMs: 6000 + CALIBRATION_BRIGHT_RECOVER_MS + 50,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: 12,
      cameraTooDark: false,
      dismissedReason: 'too_dark'
    });
    assert.equal(rBright.action, 'bright_recovered');
    assert.equal(rBright.brightRecovered, true);
  });

  test('stepCalibrationProgressMonitor resets on forward progress and triggers stuck redirect when stalled at any point', () => {
    const st = createCalibrationProgressMonitorState();

    // Start at 31% sweep
    assert.equal(
      stepCalibrationProgressMonitor(st, {
        nowMs: 1000,
        isCalibrating: true,
        cameraReady: true,
        cameraFrames: 5,
        blockingStep: 'sweep',
        progressPct: 31,
        scannedCount: 1
      }).action,
      'none'
    );

    // Making forward progress resets stuck timer
    assert.equal(
      stepCalibrationProgressMonitor(st, {
        nowMs: 1000 + CALIBRATION_STUCK_HINT_MS + 1000,
        isCalibrating: true,
        cameraReady: true,
        cameraFrames: 10,
        blockingStep: 'sweep',
        progressPct: 54,
        scannedCount: 3
      }).showStuckHint,
      false
    );

    // Paused (e.g. onboarding or modal open) never counts toward stuck
    const pausedRes = stepCalibrationProgressMonitor(st, {
      nowMs: 30000,
      isCalibrating: true,
      isPaused: true,
      cameraReady: true,
      cameraFrames: 10,
      blockingStep: 'sweep',
      progressPct: 54,
      scannedCount: 3
    });
    assert.equal(pausedRes.action, 'none');

    // Now genuinely stuck at 54% after resume
    const resume0 = stepCalibrationProgressMonitor(st, {
      nowMs: 40000,
      isCalibrating: true,
      isPaused: false,
      cameraReady: true,
      cameraFrames: 12,
      blockingStep: 'sweep',
      progressPct: 54,
      scannedCount: 3
    });
    assert.equal(resume0.action, 'none');
    assert.equal(resume0.showStuckHint, false);

    // Mid-stall surfaces helpful hint button
    const hintRes = stepCalibrationProgressMonitor(st, {
      nowMs: 40000 + CALIBRATION_STUCK_HINT_MS + 100,
      isCalibrating: true,
      isPaused: false,
      cameraReady: true,
      cameraFrames: 20,
      blockingStep: 'sweep',
      progressPct: 54,
      scannedCount: 3
    });
    assert.equal(hintRes.action, 'none');
    assert.equal(hintRes.showStuckHint, true);

    // Full stall triggers stuck redirect to Nearby Objects view
    const stuckRes = stepCalibrationProgressMonitor(st, {
      nowMs: 40000 + CALIBRATION_STUCK_TRIGGER_MS + 100,
      isCalibrating: true,
      isPaused: false,
      cameraReady: true,
      cameraFrames: 30,
      blockingStep: 'sweep',
      progressPct: 54,
      scannedCount: 3
    });
    assert.equal(stuckRes.action, 'stuck');
    assert.equal(stuckRes.blockingStep, 'sweep');
    assert.equal(stuckRes.progressPct, 54);

    // Denied sensor permission triggers stuck redirect even sooner
    const stDenied = createCalibrationProgressMonitorState();
    stepCalibrationProgressMonitor(stDenied, {
      nowMs: 1000,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: 4,
      blockingStep: 'motion',
      motionPermission: 'denied',
      progressPct: 15
    });
    const deniedStuck = stepCalibrationProgressMonitor(stDenied, {
      nowMs: 1000 + CALIBRATION_STUCK_DENIED_TRIGGER_MS + 50,
      isCalibrating: true,
      cameraReady: true,
      cameraFrames: 10,
      blockingStep: 'motion',
      motionPermission: 'denied',
      progressPct: 15
    });
    assert.equal(deniedStuck.action, 'stuck');
  });

  test('CalibrationLowLightModal warns about dark area, asks to retry when well lit, and click-off routes to Nearby Lands', async () => {
    const { default: CalibrationLowLightModal } = await loadJsxModule(
      'client/src/components/studio/CalibrationLowLightModal.jsx'
    );

    let nearbyLandsCalls = 0;
    let retryCalls = 0;
    const view = RTL.render(
      React.createElement(CalibrationLowLightModal, {
        onGoToNearbyLands: () => {
          nearbyLandsCalls += 1;
        },
        onRetryCalibration: () => {
          retryCalls += 1;
        }
      })
    );

    try {
      const modal = view.getByTestId('calibration-low-light-modal');
      assert.match(modal.textContent, /night view/i);
      assert.match(modal.textContent, /too dark/i);
      assert.match(modal.textContent, /existing lands/i);
      assert.match(modal.textContent, /until daytime/i);
      assert.match(
        view.getByTestId('low-light-well-lit-note').textContent,
        /daytime.*well lit|well lit/i
      );
      assert.match(
        view.getByTestId('low-light-nearby-lands-btn').textContent,
        /2D Map/i
      );

      // Dragging starting inside card and releasing on backdrop must NOT dismiss
      const card = modal.querySelector('.calibration-low-light-card');
      RTL.fireEvent.pointerDown(card);
      RTL.fireEvent.click(modal);
      assert.equal(nearbyLandsCalls, 0);

      // Clicking off on backdrop -> goes directly to Nearby Lands view
      RTL.fireEvent.pointerDown(modal);
      RTL.fireEvent.click(modal);
      assert.equal(nearbyLandsCalls, 1);

      // Clicking Close button -> goes directly to Nearby Lands view
      RTL.fireEvent.click(view.getByTestId('low-light-close-btn'));
      assert.equal(nearbyLandsCalls, 2);

      // Pressing Escape -> goes directly to Nearby Lands view
      RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
      assert.equal(nearbyLandsCalls, 3);

      // Primary button -> goes directly to Nearby Lands view
      RTL.fireEvent.click(view.getByTestId('low-light-nearby-lands-btn'));
      assert.equal(nearbyLandsCalls, 4);

      // Secondary button -> retries calibration when lit
      RTL.fireEvent.click(view.getByTestId('low-light-retry-btn'));
      assert.equal(retryCalls, 1);
    } finally {
      cleanup();
    }
  });

  test('SceneCoverageWidget dismisses mapping view on dismissedReason and offers Nearby Objects escape on stuckHint', async () => {
    const { default: SceneCoverageWidget } = await loadJsxModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );

    // 1. Dismissed for too_dark -> mapping view completely hidden
    const dismissedView = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: { coveragePct: 12, scannedCount: 1, targetCount: 7, sectors: Array(12).fill(false) },
        orbStatus: { keyframes: 0, engine: 'Gyro+ORB' },
        scanBoxCollapsed: false,
        calibrationState: 'calibrating',
        dismissedReason: 'too_dark'
      })
    );
    assert.equal(dismissedView.queryByTestId('scene-coverage-widget'), null);
    cleanup();

    // 2. Active calibration with stuckHint -> shows Browse Nearby Objects button
    let openedNearbyObjects = 0;
    const stuckHintView = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: { coveragePct: 40, scannedCount: 2, targetCount: 7, sectors: Array(12).fill(false) },
        orbStatus: { keyframes: 0, engine: 'Gyro+ORB' },
        scanBoxCollapsed: false,
        calibrationState: 'calibrating',
        cameraReady: true,
        stuckHint: true,
        onOpenNearbyObjects: () => {
          openedNearbyObjects += 1;
        }
      })
    );
    const stuckBtn = stuckHintView.getByTestId('calibration-stuck-nearby-objects-btn');
    RTL.fireEvent.click(stuckBtn);
    assert.equal(openedNearbyObjects, 1);
    cleanup();
  });

  test('MobileMapSheet supports Nearby Objects view (for stuck calibration) and Nearby Lands fallback banner (for too dark)', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const parcels = [
      {
        parcelId: 'GLAND-ALPHA1',
        customName: 'Bright Plaza',
        centerLat: 39.73,
        centerLng: -121.84,
        bounds: { minLat: 39.7299, maxLat: 39.7301, minLng: -121.8401, maxLng: -121.8399 }
      }
    ];
    const sculptures = [
      {
        id: 'sc-obj-1',
        title: 'Neon Dragon',
        parcelId: 'GLAND-ALPHA1',
        lat: 39.73,
        lng: -121.84,
        distanceMeters: 22,
        modelType: 'custom-3d',
        modelFormat: 'glb'
      },
      {
        id: 'sc-obj-2',
        title: 'Voxel Crown',
        parcelId: 'GLAND-ALPHA1',
        lat: 39.7301,
        lng: -121.8401,
        distanceMeters: 48,
        voxelCount: 180
      }
    ];

    let selectedSculpture = null;
    let retriedCalibration = 0;
    const objectsView = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.73, lng: -121.84, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: parcels,
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        initialListTab: 'objects',
        fallbackReason: 'calibration_stuck',
        onSelectSculpture: (sc) => {
          selectedSculpture = sc;
        },
        onRetryCalibration: () => {
          retriedCalibration += 1;
        },
        onClose: () => {}
      })
    );

    try {
      const banner = objectsView.getByTestId('mobile-map-calibration-banner');
      assert.equal(banner.getAttribute('data-reason'), 'calibration_stuck');
      const objectsList = objectsView.getByTestId('mobile-nearby-objects-list');
      assert.ok(objectsList.textContent.includes('Neon Dragon'));
      assert.ok(objectsList.textContent.includes('Voxel Crown'));

      // Tapping an object opens it for inspection
      const items = objectsView.getAllByTestId('nearby-object-item');
      assert.equal(items.length, 2);
      RTL.fireEvent.click(items[0]);
      assert.equal(selectedSculpture?.id, 'sc-obj-1');

      // Switching tabs between Objects and Lands works seamlessly
      RTL.fireEvent.click(objectsView.getByTestId('mobile-map-tab-lands'));
      assert.equal(objectsView.queryByTestId('mobile-nearby-objects-list'), null);
      assert.ok(objectsView.getAllByTestId('mobile-land-card').length === 1);

      // Retry Calibration CTA triggers callback
      RTL.fireEvent.click(objectsView.getByTestId('mobile-map-retry-calibration-btn'));
      assert.equal(retriedCalibration, 1);
    } finally {
      cleanup();
    }

    // Low-light redirect opens directly to Nearest Lands with well-lit message
    const darkLandsView = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.73, lng: -121.84, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: parcels,
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        initialListTab: 'lands',
        fallbackReason: 'too_dark',
        onClose: () => {}
      })
    );
    try {
      const banner = darkLandsView.getByTestId('mobile-map-calibration-banner');
      assert.equal(banner.getAttribute('data-reason'), 'too_dark');
      assert.match(banner.textContent, /too dark/i);
      assert.match(banner.textContent, /well lit/i);
      assert.equal(darkLandsView.queryByTestId('mobile-nearby-objects-list'), null);
      assert.equal(darkLandsView.getAllByTestId('mobile-land-card').length, 1);
    } finally {
      cleanup();
    }
  });

  test('MobileStudio wires too-dark modal -> Nearby Lands and stuck calibration -> Nearby Objects, and dismisses mapping grid', () => {
    const studioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(studioSrc, /<CalibrationLowLightModal/);
    assert.match(
      studioSrc,
      /ar\.openAreaMap\(\{\s*initialDimensionMode:\s*'2d',\s*initialListTab:\s*'lands',\s*fallbackReason:\s*'too_dark'\s*\}\)/
    );
    assert.match(studioSrc, /resolveNightViewCalibrationAction/);
    assert.match(
      studioSrc,
      /ar\.openAreaMap\(\{\s*initialListTab:\s*'objects',\s*fallbackReason:\s*'calibration_stuck'\s*\}\)/
    );
    assert.match(
      studioSrc,
      /mappingDismissed=\{Boolean\(calibrationLowLightNotice \|\| pol\.calibrationDismissedReason\)\}/
    );
    assert.match(studioSrc, /dismissedReason=\{pol\.calibrationDismissedReason\}/);
  });
});
