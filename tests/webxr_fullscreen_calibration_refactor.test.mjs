import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  evaluateCalibrationReadiness,
  isCameraSceneTooDark
} from '../client/src/utils/arCalibrationManager.js';
import { shouldShowWebXrFullscreenPrompt } from '../client/src/utils/arSettings.js';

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

describe('Calibrate-First -> Fullscreen AR Refactor & WebXR Calibration Bug Fixes', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.webxr-cal-fix-test-'));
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

  test('ProofOfLocationTracker marks all 4 WebXR sectors and never emits "Allow camera access" when <video> is released for ARCore', async () => {
    const { ProofOfLocationTracker } = await loadJsxModule(
      'client/src/components/ProofOfLocation.js'
    );
    const pol = new ProofOfLocationTracker();
    // Simulate WebXR active immediately after releaseCameraForWebXr (cameraFrames = 0, sceneContrast = 0)
    assert.equal(pol.cameraFrames, 0);
    assert.equal(pol.sceneContrast, 0);
    pol.setWebxrActive(true);

    const initialCov = pol.getSceneCoverage();
    assert.equal(initialCov.targetCount, 4);
    assert.equal(
      /allow camera access/i.test(initialCov.hint),
      false,
      `WebXR coverage hint must never claim camera is missing (got "${initialCov.hint}")`
    );

    // Sweeping phone across 4 distinct WebXR poses must fill 4/4 sectors and reach optimal=true
    const poses = [
      { yawDeg: 0, pitchDeg: 0 },
      { yawDeg: 42, pitchDeg: 0 },
      { yawDeg: -42, pitchDeg: 0 },
      { yawDeg: 0, pitchDeg: 22 }
    ];
    let cov = initialCov;
    for (const p of poses) {
      cov = pol.recordViewPose({
        yawDeg: p.yawDeg,
        pitchDeg: p.pitchDeg,
        hasCamera: true,
        hasMotion: true,
        poseSource: 'webxr'
      });
    }
    assert.equal(cov.scannedCount, 4);
    assert.equal(cov.optimal, true);
    assert.equal(cov.coveragePct, 100);
    assert.equal(/allow camera access/i.test(cov.hint), false);
  });

  test('evaluateCalibrationReadiness completes WebXR calibration cleanly with cameraFrames=0 and orbKeyframes=0, and sanitizes stale camera hints', () => {
    // Regression check: previously stuck forever at 30% 0/4 "Allow camera access to get started"
    const midWebxr = evaluateCalibrationReadiness({
      cameraReady: true,
      cameraFrames: 0,
      sceneContrast: 0,
      horizonLuminance: 0,
      meanLuminance: 0,
      webxrActive: true,
      scannedCount: 2,
      orbKeyframes: 0,
      sweepHint: 'Allow camera access to get started'
    });
    assert.equal(midWebxr.sufficient, false);
    assert.equal(midWebxr.blockingStep, 'sweep');
    assert.equal(midWebxr.cameraTooDark, false);
    assert.equal(midWebxr.checks.camera, true);
    assert.equal(midWebxr.checks.motion, true);
    assert.equal(midWebxr.checks.orb, true);
    assert.ok(midWebxr.progressPct > 50, `Expected >50% progress at 2/4 sectors, got ${midWebxr.progressPct}%`);
    assert.equal(
      /allow camera access/i.test(midWebxr.subHint),
      false,
      `Must never display "Allow camera access" while WebXR camera is live (got "${midWebxr.subHint}")`
    );

    // At 4/4 sectors in WebXR -> immediately 100% sufficient even with <video> torn down (frames=0, orb=0)
    const doneWebxr = evaluateCalibrationReadiness({
      cameraReady: true,
      cameraFrames: 0,
      sceneContrast: 0,
      webxrActive: true,
      scannedCount: 4,
      orbKeyframes: 0
    });
    assert.equal(doneWebxr.sufficient, true);
    assert.equal(doneWebxr.progressPct, 100);
    assert.equal(doneWebxr.blockingStep, 'ready');

    // isCameraSceneTooDark never false-triggers on WebXR with 0 <video> frames
    const xrLight = isCameraSceneTooDark({
      cameraReady: true,
      cameraFrames: 0,
      meanLuminance: 0,
      sceneContrast: 0,
      webxrActive: true
    });
    assert.equal(xrLight.tooDark, false);
    assert.equal(xrLight.lensOccluded, false);
  });

  test('Calibrate-first flow: Fullscreen AR prompt stays hidden during calibration, shows right after calibrated, and never claims camera missing in WebXR', async () => {
    const { default: SceneCoverageWidget } = await loadJsxModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );

    // 1. Before calibration finishes -> Fullscreen prompt is OFF
    assert.equal(
      shouldShowWebXrFullscreenPrompt({
        webxrSupported: true,
        webxrActive: false,
        calibrationReady: false
      }),
      false
    );
    // 2. Right after calibration finishes -> Fullscreen prompt is ON
    assert.equal(
      shouldShowWebXrFullscreenPrompt({
        webxrSupported: true,
        webxrActive: false,
        calibrationReady: true
      }),
      true
    );

    // 3. Even if SceneCoverageWidget is calibrating inside WebXR with cameraReady=false and stale hint,
    //    it treats WebXR camera as live and never asks to "Allow camera access" or "Enable Camera"
    const xrCalView = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: {
          scannedCount: 1,
          targetCount: 4,
          coveragePct: 45,
          optimal: false,
          hint: 'Allow camera access to get started'
        },
        orbStatus: { keyframes: 0, engine: 'WebXR+ORB' },
        scanBoxCollapsed: false,
        calibrationState: 'calibrating',
        cameraReady: false,
        webxrActive: true,
        onRetryCameraAccess: () => {}
      })
    );
    assert.equal(xrCalView.queryByTestId('calibration-retry-camera-btn'), null);
    assert.equal(/allow camera access/i.test(xrCalView.container.textContent || ''), false);
    cleanup();

    // 4. After calibration completes on WebXR-capable phone -> shows ultra-simple Fullscreen AR prompt
    //    with zero technical jargon on the card and all technical details inside the "i" popover.
    let enteredFullscreen = 0;
    let stayedStandard = 0;
    const postCalView = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: { scannedCount: 7, targetCount: 7, coveragePct: 100, optimal: true },
        orbStatus: { keyframes: 2, engine: 'Gyro+ORB' },
        scanBoxCollapsed: true,
        calibrationState: 'calibrated',
        cameraReady: true,
        webxrSupported: true,
        webxrActive: false,
        showWebXrPreCalPrompt: true,
        onStartWebXrPreCal: () => {
          enteredFullscreen += 1;
        },
        onSkipWebXrPreCal: () => {
          stayedStandard += 1;
        }
      })
    );
    assert.ok(postCalView.getByTestId('webxr-precalibration-prompt'));
    assert.ok(postCalView.getByText(/^Fullscreen AR$/i));
    assert.ok(postCalView.getByText(/Go fullscreen for a steadier view\?/i));
    assert.equal(postCalView.getByTestId('webxr-precalibration-start-btn').textContent.trim(), 'Go Fullscreen');
    assert.equal(postCalView.getByTestId('webxr-precalibration-skip-btn').textContent.trim(), 'Stay Here');

    // Visible card must stay jargon-free before tapping "i"
    const visibleCardText = postCalView.getByTestId('scene-coverage-widget').textContent || '';
    assert.doesNotMatch(
      visibleCardText,
      /Calibrated|6-DoF|Enhanced AR|WebXR|ARCore|ORB|world lock|Standard View/i,
      'Fullscreen AR prompt card must keep wording simple with zero technical jargon'
    );

    // Tapping the "i" info icon exposes all technical details cleanly
    const preCalInfoBtn = postCalView.getByTestId('calibration-tech-info-tip').querySelector('button');
    assert.ok(preCalInfoBtn, 'Fullscreen AR prompt must expose an "i" button for technical details');
    RTL.fireEvent.click(preCalInfoBtn);
    const techInfoText = postCalView.getByTestId('calibration-tech-info-body').textContent || '';
    assert.match(techInfoText, /calibrated/i);
    assert.match(techInfoText, /6-DoF ARCore \(WebXR\)/i);
    assert.match(techInfoText, /ORB/i);
    assert.match(techInfoText, /Standard View/i);
    assert.match(techInfoText, /Profile .* Settings/i);

    RTL.fireEvent.click(postCalView.getByTestId('webxr-precalibration-start-btn'));
    RTL.fireEvent.click(postCalView.getByTestId('webxr-precalibration-skip-btn'));
    assert.equal(enteredFullscreen, 1);
    assert.equal(stayedStandard, 1);

    // 5. After staying in standard view, expanding the calibrated popover still offers 1-tap Go Fullscreen AR (no 6-DoF jargon)
    postCalView.rerender(
      React.createElement(SceneCoverageWidget, {
        sceneScan: { scannedCount: 7, targetCount: 7, coveragePct: 100, optimal: true },
        orbStatus: { keyframes: 2, engine: 'Gyro+ORB' },
        scanBoxCollapsed: false,
        calibrationState: 'calibrated',
        cameraReady: true,
        webxrSupported: true,
        webxrActive: false,
        showWebXrPreCalPrompt: false,
        onStartWebXrPreCal: () => {
          enteredFullscreen += 1;
        }
      })
    );
    const popFullscreenBtn = postCalView.getByTestId('calibration-popover-fullscreen-ar-btn');
    assert.doesNotMatch(popFullscreenBtn.textContent || '', /6-DoF/i);
    RTL.fireEvent.click(popFullscreenBtn);
    assert.equal(enteredFullscreen, 2);
    cleanup();
  });

  test('useProofOfLocation self-heals cameraReady on decoded frames and preserves WebXR calibrated health; ARViewportCanvas skips empty <video> ORB in WebXR', () => {
    const polSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/useProofOfLocation.js'),
      'utf8'
    );
    assert.match(
      polSrc,
      /cameraReady:\s*xrLive \? true : Boolean\(cameraReadyRef\.current && videoLive\)/
    );
    assert.match(
      polSrc,
      /cameraRecovering:\s*Boolean\(inFlightCameraRef\.current \|\| webxrStartingRef\.current\)/
    );
    assert.match(polSrc, /if \(!cameraReadyRef\.current\)\s*\{\s*cameraReadyRef\.current = true;/);

    const canvasSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.match(canvasSrc, /const hasVideoPixelsForOrb = Boolean\(\s*!activeXrSession &&/);
  });
});
