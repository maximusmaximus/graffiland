import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  CALIBRATION_MIN_SECTORS,
  CALIBRATION_ORB_FALLBACK_WAIT_MS,
  CALIBRATION_PITCH_HALF_DEG,
  CALIBRATION_QUICK_LOCK_HOLD_MS,
  CALIBRATION_QUICK_LOCK_MAX_GPS_ACC_M,
  CALIBRATION_QUICK_LOCK_MIN_CONTRAST,
  CALIBRATION_QUICK_LOCK_MIN_FRAMES,
  CALIBRATION_QUICK_LOCK_MIN_ORB_FEATURES,
  CALIBRATION_YAW_HALF_DEG,
  evaluateCalibrationReadiness,
  resolveRelativeOrbBucket
} from '../client/src/utils/arCalibrationManager.js';

const ROOT = process.cwd();

describe('Smooth Ergonomic AR Calibration & Zero Floating/Flickering Models During Scan', () => {
  let dom;
  let RTL;
  let tmpDir;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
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
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      drawImage: () => {},
      clearRect: () => {},
      getImageData: (_x, _y, w = 1, h = 1) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
      createImageData: (w = 1, h = 1) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h })
    });
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-ar-cal-smooth-'));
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

  async function loadModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      tmpDir,
      `${path.basename(relPath).replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three'],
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
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  test('1. Relative pitch anchoring starts comfortably centered even when holding phone angled down, and completes with gentle wrist tilts', async () => {
    const { ProofOfLocationTracker } = await loadModule('client/src/components/ProofOfLocation.js');
    const tracker = new ProofOfLocationTracker();
    tracker.cameraFrames = 6;
    tracker.sceneContrast = 14;

    // User holds phone naturally angled down at -20 deg facing East (90 deg)
    const startCov = tracker.recordViewPose({
      yawDeg: 90,
      pitchDeg: -20,
      hasCamera: true,
      hasMotion: true,
      poseSource: 'fused'
    });
    assert.equal(tracker.anchorYawDeg, 90);
    assert.equal(tracker.anchorPitchDeg, -20);
    assert.equal(startCov.relPitch, 0);
    assert.ok(
      Math.abs(startCov.cursorY - 0.5) < 0.05,
      `Natural downward grip (-20 deg) must start centered vertically, got cursorY=${startCov.cursorY}`
    );
    assert.ok(startCov.nextTargetIndex >= 0, 'Must suggest an immediate next unlit target tile');

    // A gentle small wrist circle (±18 deg yaw, ±6 deg relative pitch — no wide arm swings!) completes 7/7!
    const gentlePoses = [
      [82, -20], // tiny tilt left (-8 deg)
      [72, -20], // gentle left (-18 deg)
      [82, -14], // gentle upper-left (-8 deg yaw, +6 deg pitch)
      [90, -14], // gentle tilt up (+6 deg)
      [108, -20], // gentle right (+18 deg)
      [90, -26] // gentle tilt down (-6 deg)
    ];
    let cov = startCov;
    for (const [yawDeg, pitchDeg] of gentlePoses) {
      cov = tracker.recordViewPose({
        yawDeg,
        pitchDeg,
        hasCamera: true,
        hasMotion: true,
        poseSource: 'fused'
      });
    }
    assert.ok(
      cov.scannedCount >= CALIBRATION_MIN_SECTORS && cov.optimal,
      `Gentle ±18° × ±6° wrist circle must reach optimal calibration (got ${cov.scannedCount}/${CALIBRATION_MIN_SECTORS})`
    );
    assert.equal(cov.coveragePct, 100);
    assert.equal(cov.nextTargetIndex, -1);

    // Ergonomic sweep bounds stay tight and gentle ORB buckets capture at ±10 deg
    assert.ok(CALIBRATION_YAW_HALF_DEG <= 34);
    assert.ok(CALIBRATION_PITCH_HALF_DEG <= 15);
    assert.equal(resolveRelativeOrbBucket(-10), 'left');
    assert.equal(resolveRelativeOrbBucket(0), 'center');
    assert.equal(resolveRelativeOrbBucket(10), 'right');
    assert.ok(CALIBRATION_ORB_FALLBACK_WAIT_MS <= 5000);

    // Plain-English readiness copy uses gentle guidance without technical jargon
    const sweepStep = evaluateCalibrationReadiness({
      cameraReady: true,
      cameraFrames: 6,
      sceneContrast: 14,
      orientationInitialized: true,
      scannedCount: 3,
      orbKeyframes: 1
    });
    assert.equal(sweepStep.blockingStep, 'sweep');
    assert.match(sweepStep.headline, /Gentle Tilt/i);
  });

  test('2. SceneCoverageWidget highlights the next target tile with a gentle arrow cue and clears it once calibrated', async () => {
    const { default: SceneCoverageWidget } = await loadModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );
    const sectors = Array.from({ length: 12 }, (_, i) => i === 5);

    const view = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: {
          coveragePct: 24,
          scannedCount: 1,
          targetCount: 7,
          sectors,
          nextTargetIndex: 6,
          nextTargetDirection: 'right',
          cursorX: 0.45,
          cursorY: 0.5,
          optimal: false,
          precisionMeters: 2.0,
          hint: 'Tilt slightly right →'
        },
        orbStatus: { engine: 'Gyro+ORB', keyframes: 1 },
        scanBoxCollapsed: false,
        onToggleCollapse: () => {},
        dockOpen: false,
        mode: 'draw',
        calibrationState: 'calibrating',
        calibrationReadiness: {
          sufficient: false,
          progressPct: 24,
          sweepTarget: 7,
          orbTarget: 2,
          headline: 'Gentle Tilt to Set Up',
          subHint: 'Tilt slightly right →',
          checks: { camera: true, motion: true, sweep: false, orb: false }
        },
        cameraReady: true
      })
    );

    const logoBox = view.getByTestId('calibration-logo-reveal');
    const nextTargets = logoBox.querySelectorAll('.scene-scan-cell[data-next-target="true"]');
    assert.equal(nextTargets.length, 1, 'Exactly one next target tile should pulse to guide the user');
    assert.equal(nextTargets[0].textContent.trim(), '→');

    // Once calibrated, target glow clears and all 12 tiles reveal cleanly
    view.rerender(
      React.createElement(SceneCoverageWidget, {
        sceneScan: {
          coveragePct: 100,
          scannedCount: 7,
          targetCount: 7,
          sectors: Array.from({ length: 12 }, (_, i) => i < 7),
          nextTargetIndex: -1,
          nextTargetDirection: '',
          cursorX: 0.5,
          cursorY: 0.5,
          optimal: true,
          precisionMeters: 0.15,
          hint: 'All set — ready to draw!'
        },
        orbStatus: { engine: 'Gyro+ORB', keyframes: 2 },
        scanBoxCollapsed: false,
        onToggleCollapse: () => {},
        dockOpen: false,
        mode: 'draw',
        calibrationState: 'calibrated',
        calibrationReadiness: {
          sufficient: true,
          progressPct: 100,
          sweepTarget: 7,
          orbTarget: 2,
          headline: 'Ready to Spray!',
          subHint: 'Your space is lined up — start drawing in 3D!',
          checks: { camera: true, motion: true, sweep: true, orb: true }
        },
        cameraReady: true
      })
    );
    assert.equal(
      view.getByTestId('calibration-logo-reveal').querySelectorAll('[data-next-target="true"]').length,
      0
    );
  });

  test('3. ARViewportCanvas, MobileStudio, and styles suppress floating AR models, flickering land prisms, floating labels & heavy grayscale backdrop-filter while calibrating', () => {
    const arSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'studio', 'ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.match(arSrc, /const isCalibratingDrawOverlay = Boolean\([\s\S]*?!isCalibratedForDraw/);
    assert.match(arSrc, /nearbyGroup\.visible = !isPublishIsolatedFrame && !isCalibratingDrawOverlay;/);
    assert.match(arSrc, /if \(isCalibratingDrawOverlay\) \{[\s\S]*?grid\.visible = false;[\s\S]*?shadowCatcher\.visible = false;[\s\S]*?draftGroup\.visible = false;/);
    assert.match(arSrc, /calibrationReadyRef\.current &&[\s\S]*?orbScaleLock\?\.locked/);
    assert.match(arSrc, /data-calibrating-scene=/);

    const studioSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'MobileStudio.jsx'),
      'utf8'
    );
    assert.match(studioSrc, /\(pol\.calibrationReady \|\| isArViewOnly\) &&[\s\S]*?<ARFloatingLandLabels/);

    const css = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    const unmappedRule = css.match(/\.mapping-grayscale-cell\.unmapped\s*\{[^}]*\}/);
    assert.ok(unmappedRule, 'Expected .mapping-grayscale-cell.unmapped CSS rule');
    assert.doesNotMatch(
      unmappedRule[0],
      /backdrop-filter\s*:\s*grayscale/i,
      'Must not use heavy per-cell backdrop-filter: grayscale across 48 tiles (causes mobile GPU flicker)'
    );
    assert.match(css, /\.webgl-overlay\[data-calibrating-scene="true"\] canvas\s*\{\s*opacity:\s*0;/);
    assert.match(css, /\.scene-scan-cell\.is-next-target\s*\{/);
    assert.match(css, /\.calibration-quick-lock-cue\s*\{/);
  });

  test('4. Calibration haptics expose subtle calTile and calLock patterns and honor AR haptics settings', async () => {
    const { HAPTIC_PATTERNS, triggerHaptic } = await loadModule('client/src/utils/haptics.js');
    const { saveArSettings } = await loadModule('client/src/utils/arSettings.js');

    assert.ok(Array.isArray(HAPTIC_PATTERNS.calTile) && HAPTIC_PATTERNS.calTile[0] <= 12);
    assert.ok(Array.isArray(HAPTIC_PATTERNS.calLock) && HAPTIC_PATTERNS.calLock.length === 3);

    const calls = [];
    const prevVibrate = globalThis.navigator?.vibrate;
    Object.defineProperty(globalThis.navigator, 'vibrate', {
      configurable: true,
      writable: true,
      value: (pattern) => {
        calls.push(pattern);
        return true;
      }
    });

    try {
      saveArSettings({ hapticsEnabled: true });
      assert.equal(triggerHaptic('calTile'), true);
      assert.equal(triggerHaptic('calLock'), true);
      assert.deepEqual(calls, [HAPTIC_PATTERNS.calTile, HAPTIC_PATTERNS.calLock]);

      calls.length = 0;
      saveArSettings({ hapticsEnabled: false });
      assert.equal(triggerHaptic('calTile'), false);
      assert.equal(triggerHaptic('calLock'), false);
      assert.equal(calls.length, 0, 'Must stay completely silent when user disabled haptics');
    } finally {
      saveArSettings({ hapticsEnabled: true });
      if (prevVibrate === undefined) {
        delete globalThis.navigator.vibrate;
      } else {
        Object.defineProperty(globalThis.navigator, 'vibrate', {
          configurable: true,
          writable: true,
          value: prevVibrate
        });
      }
    }
  });

  test('5. Stationary Quick-Lock boosts steady high-detail scenes with strong landmarks + GPS without false positives', async () => {
    const baseRichScene = {
      cameraReady: true,
      cameraFrames: CALIBRATION_QUICK_LOCK_MIN_FRAMES,
      sceneContrast: CALIBRATION_QUICK_LOCK_MIN_CONTRAST + 4,
      horizonLuminance: 130,
      meanLuminance: 126,
      orientationInitialized: true,
      scannedCount: 1,
      orbKeyframes: 1,
      orbFeatures: CALIBRATION_QUICK_LOCK_MIN_ORB_FEATURES + 6,
      orbWorkerSupported: true,
      hasLocation: true,
      gpsAccuracyM: CALIBRATION_QUICK_LOCK_MAX_GPS_ACC_M - 6,
      magneticInterference: false
    };

    // Building phase before hold window completes: smooth progress glide + quickLockBuilding cue
    const building = evaluateCalibrationReadiness({
      ...baseRichScene,
      cameraFrames: 3,
      elapsedScanningMs: Math.round(CALIBRATION_QUICK_LOCK_HOLD_MS * 0.55)
    });
    assert.equal(building.sufficient, false);
    assert.equal(building.quickLocked, false);
    assert.equal(building.quickLockBuilding, true);
    assert.ok(building.progressPct >= 50 && building.progressPct < 100);

    // Once held steady past hold window + min live frames -> Quick-Lock unlocks cleanly!
    const locked = evaluateCalibrationReadiness({
      ...baseRichScene,
      elapsedScanningMs: CALIBRATION_QUICK_LOCK_HOLD_MS + 100
    });
    assert.equal(locked.sufficient, true);
    assert.equal(locked.quickLocked, true);
    assert.equal(locked.quickLockBuilding, false);
    assert.equal(locked.progressPct, 100);
    assert.equal(locked.blockingStep, 'ready');
    assert.equal(locked.checks.quickLock, true);

    // Guardrails: never false-trigger on low detail, sparse ORB features, missing/weak GPS, darkness, or magnetic interference
    const blockers = [
      { sceneContrast: CALIBRATION_QUICK_LOCK_MIN_CONTRAST - 3 },
      { orbFeatures: CALIBRATION_QUICK_LOCK_MIN_ORB_FEATURES - 5 },
      { hasLocation: false },
      { gpsAccuracyM: CALIBRATION_QUICK_LOCK_MAX_GPS_ACC_M + 12 },
      { magneticInterference: true },
      { meanLuminance: 12, horizonLuminance: 12 }
    ];
    for (const override of blockers) {
      const blocked = evaluateCalibrationReadiness({
        ...baseRichScene,
        elapsedScanningMs: CALIBRATION_QUICK_LOCK_HOLD_MS + 500,
        ...override
      });
      assert.equal(
        blocked.sufficient,
        false,
        `Quick-Lock must NOT trigger with override ${JSON.stringify(override)}`
      );
      assert.equal(blocked.quickLocked, false);
    }

    // ProofOfLocationTracker.completeQuickLock fills all 12 sectors & marks optimal so unmapped veil clears
    const { ProofOfLocationTracker } = await loadModule('client/src/components/ProofOfLocation.js');
    const tracker = new ProofOfLocationTracker();
    tracker.cameraFrames = 5;
    const completed = tracker.completeQuickLock();
    assert.equal(completed.optimal, true);
    assert.equal(completed.coveragePct, 100);
    assert.equal(completed.scannedCount, 12);
    assert.equal(completed.nextTargetIndex, -1);
  });

  test('6. SceneCoverageWidget shows calm Quick-Lock cue without jargon, keeps details in "i", and celebrates Quick-Locked state', async () => {
    const { default: SceneCoverageWidget } = await loadModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );
    const view = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: {
          coveragePct: 40,
          scannedCount: 2,
          targetCount: 7,
          sectors: Array.from({ length: 12 }, (_, i) => i < 2),
          nextTargetIndex: 2,
          nextTargetDirection: 'right',
          cursorX: 0.5,
          cursorY: 0.5,
          optimal: false,
          precisionMeters: 1.7,
          hint: 'Tilt slightly right →'
        },
        orbStatus: { engine: 'Gyro+ORB', keyframes: 1, features: 26 },
        scanBoxCollapsed: false,
        onToggleCollapse: () => {},
        dockOpen: false,
        mode: 'draw',
        calibrationState: 'calibrating',
        calibrationReadiness: {
          sufficient: false,
          quickLocked: false,
          quickLockBuilding: true,
          progressPct: 68,
          sweepTarget: 7,
          orbTarget: 2,
          headline: 'Gentle Tilt to Set Up',
          subHint: 'Tilt slightly right →',
          checks: { camera: true, motion: true, sweep: false, orb: false, quickLock: false, gps: true, gpsAccuracyM: 8 }
        },
        cameraReady: true
      })
    );

    const cue = view.getByTestId('calibration-quick-lock-cue');
    assert.match(cue.textContent, /hold steady to quick-lock/i);
    // Keep main card free of technical jargon (ORB/6-DoF/GPS ± stay tucked inside the "i" InfoTip)
    const cardText = view.getByTestId('scene-coverage-widget').textContent || '';
    assert.doesNotMatch(cardText, /\bORB\b|6-DoF/i);

    // Minimized celebration pill distinguishes Quick-Locked vs normal Calibrated
    view.rerender(
      React.createElement(SceneCoverageWidget, {
        sceneScan: {
          coveragePct: 100,
          scannedCount: 12,
          targetCount: 7,
          sectors: Array(12).fill(true),
          nextTargetIndex: -1,
          nextTargetDirection: '',
          cursorX: 0.5,
          cursorY: 0.5,
          optimal: true,
          precisionMeters: 0.15,
          hint: 'All set — ready to draw!'
        },
        orbStatus: { engine: 'Gyro+ORB', keyframes: 1, features: 26 },
        scanBoxCollapsed: true,
        onToggleCollapse: () => {},
        dockOpen: false,
        mode: 'draw',
        calibrationState: 'calibrated',
        calibrationJustLocked: true,
        calibrationReadiness: {
          sufficient: true,
          quickLocked: true,
          quickLockBuilding: false,
          progressPct: 100,
          sweepTarget: 7,
          orbTarget: 2,
          headline: 'Ready to Spray!',
          subHint: 'Strong view locked in — start drawing in 3D!',
          checks: { camera: true, motion: true, sweep: true, orb: false, quickLock: true, gps: true, gpsAccuracyM: 8 }
        },
        cameraReady: true
      })
    );
    assert.match(view.getByRole('status').textContent, /Quick-Locked!/);
  });

  test('7. useProofOfLocation wires foreground-only calTile/calLock haptics and completes Quick-Lock cleanly', () => {
    const hookSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'hooks', 'useProofOfLocation.js'),
      'utf8'
    );
    assert.match(hookSrc, /import \{ triggerHaptic \} from '\.\.\/utils\/haptics\.js';/);
    assert.match(hookSrc, /orbFeatures:\s*orbStatus\?\.features \|\| 0/);
    assert.match(hookSrc, /triggerHaptic\('calTile'\)/);
    assert.match(hookSrc, /triggerHaptic\('calLock'\)/);
    assert.match(hookSrc, /polRef\.current\.completeQuickLock\(\)/);
    assert.match(
      hookSrc,
      /isForegroundCalibrationVisible[\s\S]*?!overlayCalBridgeRef\.current\?\.current/
    );
  });
});
