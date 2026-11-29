import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  AR_WALKTHROUGH_SENSORS,
  evaluateMobileArToolAccess,
  shouldDeferAutoSensors
} from '../client/src/utils/arSensorPermissions.js';
import { evaluateCalibrationReadiness } from '../client/src/utils/arCalibrationManager.js';

const ROOT = path.resolve(process.cwd());

describe('Refactored Sensor Onboarding, Calibration Re-Anchoring & Strict Tool Hiding', () => {
  describe('1. Pure Sensor Permission Gate, Calibration Readiness & Compass Re-Anchoring', () => {
    test('evaluateMobileArToolAccess strictly hides creation & add-item tools until permissions and calibration succeed', () => {
      assert.equal(AR_WALKTHROUGH_SENSORS.length, 4);
      assert.ok(AR_WALKTHROUGH_SENSORS.some((s) => s.id === 'camera'));
      assert.ok(AR_WALKTHROUGH_SENSORS.some((s) => s.id === 'motion'));
      assert.ok(AR_WALKTHROUGH_SENSORS.some((s) => s.id === 'compass'));
      assert.ok(AR_WALKTHROUGH_SENSORS.some((s) => s.id === 'location'));

      // 1) Camera ready, motion waiting on Allow Motion Access tap -> ALL tools hidden
      const needsMotionTap = evaluateMobileArToolAccess({
        cameraReady: true,
        cameraPermission: 'granted',
        motionReady: false,
        motionPermission: 'prompt',
        needsGyroTap: true,
        locationReady: true,
        locationPermission: 'granted',
        calibrationReady: false
      });
      assert.equal(needsMotionTap.canShowDrawTools, false);
      assert.equal(needsMotionTap.canShowAddItemTools, false);
      assert.equal(needsMotionTap.canShowMap, true);
      assert.equal(needsMotionTap.needsSensorActivation, true);

      // 2) Camera + Motion granted, still calibrating -> ALL tools hidden
      const stillCalibrating = evaluateMobileArToolAccess({
        cameraReady: true,
        cameraPermission: 'granted',
        motionReady: true,
        motionPermission: 'granted',
        needsGyroTap: false,
        locationReady: true,
        locationPermission: 'granted',
        calibrationReady: false
      });
      assert.equal(stillCalibrating.canShowDrawTools, false);
      assert.equal(stillCalibrating.canShowAddItemTools, false);

      // 3) Motion explicitly denied -> ALL creation tools hidden even if calibration flag were flipped
      const motionDenied = evaluateMobileArToolAccess({
        cameraReady: true,
        cameraPermission: 'granted',
        motionReady: true,
        motionPermission: 'denied',
        needsGyroTap: false,
        locationReady: true,
        locationPermission: 'granted',
        calibrationReady: true
      });
      assert.equal(motionDenied.canShowDrawTools, false);
      assert.equal(motionDenied.canShowAddItemTools, false);

      // 4) Calibrated with Camera + Motion, WITHOUT GPS -> draw tools unlock, Add 3D Model stays hidden!
      const calibratedNoGps = evaluateMobileArToolAccess({
        cameraReady: true,
        cameraPermission: 'granted',
        motionReady: true,
        motionPermission: 'granted',
        needsGyroTap: false,
        locationReady: false,
        locationPermission: 'prompt',
        calibrationReady: true
      });
      assert.equal(calibratedNoGps.canShowDrawTools, true);
      assert.equal(calibratedNoGps.canShowAddItemTools, false);

      // 5) Calibrated with Camera + Motion + GPS -> BOTH draw & add-item tools unlock!
      const fullyReady = evaluateMobileArToolAccess({
        cameraReady: true,
        cameraPermission: 'granted',
        motionReady: true,
        motionPermission: 'granted',
        needsGyroTap: false,
        locationReady: true,
        locationPermission: 'granted',
        calibrationReady: true
      });
      assert.equal(fullyReady.canShowDrawTools, true);
      assert.equal(fullyReady.canShowAddItemTools, true);
      assert.deepEqual(fullyReady.missingPermissions, []);
    });

    test('shouldDeferAutoSensors defers automatic native permission popups behind walkthrough or direct previews', () => {
      assert.equal(shouldDeferAutoSensors({ isWelcomeOpen: true }), true);
      assert.equal(shouldDeferAutoSensors({ isDirectLink: true }), true);
      assert.equal(shouldDeferAutoSensors({ hasFullscreenOverlay: true }), true);
      assert.equal(
        shouldDeferAutoSensors({
          isWelcomeOpen: false,
          isDirectLink: false,
          hasFullscreenOverlay: false
        }),
        false
      );
    });

    test('evaluateCalibrationReadiness strictly blocks denied motion and provides accurate guidance copy', () => {
      const denied = evaluateCalibrationReadiness({
        cameraReady: true,
        cameraFrames: 8,
        sceneContrast: 16,
        motionPermission: 'denied',
        gyroFallbackActive: true,
        scannedCount: 8,
        orbKeyframes: 2
      });
      assert.equal(denied.sufficient, false);
      assert.equal(denied.blockingStep, 'motion');
      assert.match(denied.headline, /Motion Access Blocked/i);

      const tapNeeded = evaluateCalibrationReadiness({
        cameraReady: true,
        cameraFrames: 6,
        sceneContrast: 14,
        needsGyroTap: true,
        scannedCount: 1,
        orbKeyframes: 1
      });
      assert.equal(tapNeeded.sufficient, false);
      assert.match(tapNeeded.subHint, /Allow Motion Access above/i);
    });
  });

  describe('2. React JSDOM E2E: Calibration Yaw Re-Anchoring, Sensor Walkthrough, Skip to Map & Strict Tool Hiding', () => {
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
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-onboarding-cal-'));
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
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
        if (type === '2d') {
          return {
            clearRect() {},
            fillRect() {},
            drawImage() {},
            getImageData: (_x, _y, w = 1, h = 1) => ({
              data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
              width: w,
              height: h
            }),
            putImageData() {},
            createImageData: (w = 1, h = 1) => ({
              data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
              width: w,
              height: h
            }),
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            arc() {},
            fill() {},
            save() {},
            restore() {},
            scale() {},
            translate() {}
          };
        }
        return null;
      };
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

    test('ProofOfLocationTracker never locks yaw=0 before motion wakes up and re-anchors cleanly when facing South (180°)', async () => {
      const { ProofOfLocationTracker } = await import(
        '../client/src/components/ProofOfLocation.js'
      );
      const tracker = new ProofOfLocationTracker();
      tracker.cameraFrames = 6;
      tracker.sceneContrast = 14;

      // 1) Before motion initializes (hasMotion: false) -> must NOT lock anchorYawDeg=0 or mark bogus 1/7
      const beforeMotion = tracker.recordViewPose({
        yawDeg: 0,
        pitchDeg: 0,
        hasCamera: true,
        hasMotion: false,
        poseSource: 'none'
      });
      assert.equal(tracker.anchorYawDeg, null);
      assert.equal(beforeMotion.scannedCount, 0);

      // 2) Even if a fallback pose touched yaw=0 first, real gyro waking up at South (175°) re-anchors!
      tracker.recordViewPose({
        yawDeg: 0,
        pitchDeg: 0,
        hasCamera: true,
        hasMotion: true,
        poseSource: 'fallback'
      });
      assert.equal(tracker.anchorYawDeg, 0);

      // User is actually facing South (175°) when gyro/fused compass wakes up -> sweeps left/right/up/down around 175°
      const sweepPoses = [
        [175, 0],
        [140, 0],
        [210, 0],
        [120, 0],
        [230, 0],
        [175, 22],
        [175, -22],
        [140, 22],
        [210, -22]
      ];
      let cov = null;
      for (const [yawDeg, pitchDeg] of sweepPoses) {
        cov = tracker.recordViewPose({
          yawDeg,
          pitchDeg,
          hasCamera: true,
          hasMotion: true,
          poseSource: 'fused'
        });
      }
      assert.equal(tracker.anchorYawDeg, 175, 'Must re-anchor cleanly to real facing direction (South)');
      assert.ok(
        cov.scannedCount >= 7 && cov.optimal,
        `Expected full 7/7 sweep while facing South, got ${cov.scannedCount}/7 (optimal=${cov.optimal})`
      );
    });

    test('MobileStudio defers sensors during walkthrough, skips cleanly to Map, and hides ALL creation tools until calibrated', async () => {
      const origFetch = globalThis.fetch;
      const origMediaDevices = globalThis.navigator.mediaDevices;
      const origGeolocation = globalThis.navigator.geolocation;
      const origDeviceOrientation = globalThis.DeviceOrientationEvent;
      let getUserMediaCalls = 0;
      let geoWatchCalls = 0;
      let requestPermCalls = 0;

      Object.defineProperty(globalThis.navigator, 'userAgent', {
        value:
          'Mozilla/5.0 (Linux; Android 15; SM-S928U) AppleWebKit/537.36 Chrome/136.0.0.0 Mobile Safari/537.36',
        configurable: true
      });
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        value: {
          getUserMedia: async () => {
            getUserMediaCalls += 1;
            return {
              getVideoTracks: () => [
                {
                  readyState: 'live',
                  muted: false,
                  enabled: true,
                  stop() {},
                  addEventListener() {},
                  removeEventListener() {}
                }
              ],
              getTracks: () => [{ stop() {} }]
            };
          },
          addEventListener() {},
          removeEventListener() {}
        },
        configurable: true
      });
      Object.defineProperty(globalThis.navigator, 'geolocation', {
        value: {
          watchPosition: () => {
            geoWatchCalls += 1;
            return 1;
          },
          clearWatch() {},
          getCurrentPosition: () => {}
        },
        configurable: true
      });
      globalThis.DeviceOrientationEvent = {
        requestPermission: async () => {
          requestPermCalls += 1;
          return 'granted';
        }
      };

      dom.reconfigure({ url: 'https://spray.land/' });
      globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ sculptures: [], parcels: [], notifications: [] })
      });

      try {
        const { default: MobileStudio } = await loadJsxModule(
          'client/src/components/MobileStudio.jsx'
        );

        // A) While onboarding walkthrough is open -> ZERO sensor prompts AND ALL creation tools HIDDEN!
        const activateRef = { current: null };
        const view = RTL.render(
          React.createElement(MobileStudio, {
            config: { policy: {} },
            user: { id: 'u1', username: 'bigdog' },
            onUserUpdate: () => {},
            onLogout: () => {},
            activateSensorsBridgeRef: activateRef,
            isWelcomeOpen: true
          })
        );

        await RTL.act(async () => {
          await new Promise((r) => setTimeout(r, 80));
        });

        assert.equal(getUserMediaCalls, 0, 'Must NOT prompt Camera while walkthrough is open');
        assert.equal(geoWatchCalls, 0, 'Must NOT prompt GPS while walkthrough is open');
        assert.equal(view.queryByTestId('key-carousel'), null, 'Must hide ToolCarouselBar before calibration');
        assert.equal(view.queryByTestId('ar-mode-switch-toggle'), null, 'Must hide Brush/Review toggle before calibration');
        assert.equal(view.queryByTestId('palette-options-toggle'), null, 'Must hide Palette button before calibration');
        assert.equal(view.queryByTestId('mobile-catalog-search-btn'), null, 'Must hide Add 3D Model search button before calibration');
        assert.equal(view.queryByTestId('floating-agent-prompt-btn'), null, 'Must hide AI Agent button before calibration');
        assert.equal(view.queryByTestId('camera-first-tools-prompt'), null, 'Must hide starter tools card before calibration');
        // Map button stays visible so user can always jump to the 3D Map
        assert.ok(view.getByRole('button', { name: /Open Nearest Lands Map/i }));

        // B) Clicking "Activate Sensors & Start" invokes requestPermission + getUserMedia synchronously!
        assert.equal(typeof activateRef.current, 'function');
        await RTL.act(async () => {
          await activateRef.current();
          view.rerender(
            React.createElement(MobileStudio, {
              config: { policy: {} },
              user: { id: 'u1', username: 'bigdog' },
              onUserUpdate: () => {},
              onLogout: () => {},
              activateSensorsBridgeRef: activateRef,
              isWelcomeOpen: false
            })
          );
          await new Promise((r) => setTimeout(r, 80));
        });

        assert.ok(requestPermCalls >= 1, 'Activate Sensors must request Motion permission immediately');
        assert.ok(getUserMediaCalls >= 1, 'Activate Sensors must request Camera immediately');
        assert.ok(geoWatchCalls >= 1, 'GPS watch must start after walkthrough activates sensors');

        // Still calibrating (not yet 7/7) -> creation & add-item tools MUST STILL BE HIDDEN!
        assert.equal(view.queryByTestId('key-carousel'), null);
        assert.equal(view.queryByTestId('ar-mode-switch-toggle'), null);
        assert.equal(view.queryByTestId('palette-options-toggle'), null);
        assert.equal(view.queryByTestId('mobile-catalog-search-btn'), null);
        assert.equal(view.queryByTestId('floating-agent-prompt-btn'), null);
        assert.equal(view.queryByTestId('camera-first-tools-prompt'), null);
        assert.ok(view.getByTestId('scene-coverage-widget'));

        cleanup();

        // C) Skip to Map from walkthrough -> opens 3D Map directly with ZERO camera/GPS prompts!
        getUserMediaCalls = 0;
        geoWatchCalls = 0;
        const skipView = RTL.render(
          React.createElement(MobileStudio, {
            config: { policy: {} },
            user: null,
            onUserUpdate: () => {},
            onLogout: () => {},
            onboardingAction: { type: 'skip_to_map', ts: 12345 },
            isWelcomeOpen: false
          })
        );
        await RTL.act(async () => {
          await new Promise((r) => setTimeout(r, 80));
        });
        assert.equal(getUserMediaCalls, 0, 'Skip to Map must NOT trigger camera permission popup');
        assert.ok(skipView.getByTestId('mobile-map-overlay'));
        cleanup();
      } finally {
        cleanup();
        globalThis.fetch = origFetch;
        Object.defineProperty(globalThis.navigator, 'mediaDevices', {
          value: origMediaDevices,
          configurable: true
        });
        Object.defineProperty(globalThis.navigator, 'geolocation', {
          value: origGeolocation,
          configurable: true
        });
        globalThis.DeviceOrientationEvent = origDeviceOrientation;
      }
    });

    test('ToolCarouselBar and CameraFirstToolsPrompt hide Add 3D Model / Search 3D whenever GPS permission is unavailable', async () => {
      const { default: ToolCarouselBar } = await loadJsxModule(
        'client/src/components/studio/ToolCarouselBar.jsx'
      );
      const { default: CameraFirstToolsPrompt } = await loadJsxModule(
        'client/src/components/studio/CameraFirstToolsPrompt.jsx'
      );

      const carouselView = RTL.render(
        React.createElement(ToolCarouselBar, {
          activeKeyTool: 'brush',
          toolAvailability: {
            brush: { usable: true },
            pencil: { usable: true },
            stack: { usable: true },
            erase: { usable: true },
            search: { usable: false }
          },
          allowSearchTool: false,
          canTouch: true,
          swipeDragPx: 0,
          isDraggingKey: false,
          painting: false,
          mode: 'draw',
          dockOpen: false,
          voxelsLength: 0,
          artTransform: { scale: 1, rotXDeg: 0, rotYDeg: 0, rotZDeg: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
          onSetArtTransform: () => {},
          onToggleTransformLock: () => {},
          onStepKeyTool: () => {},
          onKeyPointerDown: () => {},
          onKeyPointerMove: () => {},
          onKeyPointerUp: () => {},
          onKeyPointerCancel: () => {}
        })
      );
      assert.equal(carouselView.queryByTestId('key-slot-search'), null);
      assert.equal(carouselView.queryByTestId('key-slot-center-search'), null);
      cleanup();

      const starterView = RTL.render(
        React.createElement(CameraFirstToolsPrompt, {
          calibrationReady: true,
          calibrationProgressPct: 100,
          allowAddModel: false,
          onSelectTool: () => {},
          onDismiss: () => {}
        })
      );
      assert.ok(starterView.getByTestId('first-tools-btn-draw'));
      assert.ok(starterView.getByTestId('first-tools-btn-paint'));
      assert.equal(starterView.queryByTestId('first-tools-btn-search'), null);
      cleanup();
    });
  });
});
