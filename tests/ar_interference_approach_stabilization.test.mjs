import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
  ArOrientationFusion,
  ArPositionKalmanFilter,
  shortestSignedAngleDeg
} from '../client/src/utils/arSensorFusion.js';
import { resolveStableArWorldAnchor } from '../client/src/utils/arWalkingApproach.js';
import { ArSpatialDrawTracker } from '../client/src/utils/arSpatialDrawTracker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEG2RAD = Math.PI / 180;

function makeUprightW3cSensorQuat(magHeadingDeg = 0) {
  const qUpright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const qHeading = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    -magHeadingDeg * DEG2RAD
  );
  const q = qHeading.multiply(qUpright).normalize();
  return [q.x, q.y, q.z, q.w];
}

function makeTexturedGrayFrame(width = 64, height = 48) {
  const buf = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const v =
        128 +
        Math.round(52 * Math.sin(x * 0.45) * Math.cos(y * 0.42)) +
        Math.round(32 * Math.cos((x + y) * 0.31));
      buf[y * width + x] = Math.max(0, Math.min(255, v));
    }
  }
  return buf;
}

describe('AR Interference & Walking Approach Stabilization', () => {
  test('Android gyro-primary fusion freezes compass yaw pull during gradual creeping magnetic distortion and tracks real gyro turns', () => {
    const fusion = new ArOrientationFusion();
    fusion.setLocation(37.7749, -122.4194, new Date('2026-06-01T00:00:00Z'));

    let t = 10000;
    fusion.updateFromAbsoluteSensor(makeUprightW3cSensorQuat(0), 0, t);
    const startHeading = fusion.getTrueHeadingDeg();

    // Establish 60Hz stationary gyro stream while compass creeps +3°/tick (90° total over 30 ticks)
    for (let i = 1; i <= 30; i += 1) {
      t += 20;
      fusion.updateFromDeviceMotion(
        {
          rotationRate: { alpha: 0, beta: 0, gamma: 0 },
          accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 }
        },
        0,
        t
      );
      fusion.updateFromAbsoluteSensor(makeUprightW3cSensorQuat(i * 3), 0, t + 2);
    }

    assert.equal(fusion.magneticInterference, true);
    assert.equal(fusion.lastInterferenceReason, 'gradual_magnetic_drift');
    const driftDeg = Math.abs(shortestSignedAngleDeg(fusion.getTrueHeadingDeg(), startHeading));
    assert.ok(
      driftDeg < 5.0,
      `Expected gyro-primary heading to resist +90° gradual compass creep (<5°), drifted ${driftDeg.toFixed(2)}°`
    );

    // Pure-gyro quaternion remains unaffected by the +90° compass creep
    const pureGyroQ = fusion.getPureGyroQuaternion();
    const camQ = fusion.getCameraQuaternion();
    assert.ok(pureGyroQ.angleTo(camQ) * (180 / Math.PI) < 6);

    // Now test a clean real-world clockwise turn (+30° over 1s: gamma = -30 deg/s, compass agrees +30°)
    const cleanFusion = new ArOrientationFusion();
    let tc = 20000;
    cleanFusion.updateFromAbsoluteSensor(makeUprightW3cSensorQuat(0), 0, tc);
    for (let i = 1; i <= 50; i += 1) {
      tc += 20;
      cleanFusion.updateFromDeviceMotion(
        {
          rotationRate: { alpha: 0, beta: 0, gamma: -30 },
          accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 }
        },
        0,
        tc
      );
      cleanFusion.updateFromAbsoluteSensor(makeUprightW3cSensorQuat(i * 0.6), 0, tc + 2);
    }
    assert.equal(cleanFusion.magneticInterference, false);
    const turnedHeading = cleanFusion.getTrueHeadingDeg();
    assert.ok(
      Math.abs(shortestSignedAngleDeg(turnedHeading, 30)) < 3.0,
      `Expected clean +30° gyro+compass turn to track near 30°, got ${turnedHeading.toFixed(1)}°`
    );
  });

  test('iOS compass-fused mode freezes yaw gain on gradual magnetic drift while relative gyro is steady', () => {
    const fusion = new ArOrientationFusion();
    let t = 30000;
    fusion.updateFromDeviceOrientation(
      { alpha: 10, beta: 90, gamma: 0, webkitCompassHeading: 90, webkitCompassAccuracy: 8 },
      0,
      t
    );
    const startHeading = fusion.getTrueHeadingDeg();

    for (let i = 1; i <= 25; i += 1) {
      t += 20;
      fusion.updateFromDeviceOrientation(
        {
          alpha: 10,
          beta: 90,
          gamma: 0,
          webkitCompassHeading: (90 + i * 3) % 360,
          webkitCompassAccuracy: 10
        },
        0,
        t
      );
    }

    assert.equal(fusion.magneticInterference, true);
    const driftDeg = Math.abs(shortestSignedAngleDeg(fusion.getTrueHeadingDeg(), startHeading));
    assert.ok(
      driftDeg < 4.5,
      `Expected iOS heading to hold within <4.5° under +75° compass creep, drifted ${driftDeg.toFixed(2)}°`
    );
  });

  test('ArPositionKalmanFilter guards IMU footsteps during magnetic interference and supports pure-gyro fallback', () => {
    const kf = new ArPositionKalmanFilter();
    let t = 40000;
    kf.updateGps({ latitude: 37.7749, longitude: -122.4194, accuracy: 5 }, t);
    const origin = kf.getFilteredLocation();

    // Corrupted compass (West = 270°) with magneticInterference=true and no gyro fallback must NOT inject steps
    t += 450;
    const stepRejected = kf.updateImuMotion({
      accelWithGravity: { x: 0, y: 12.2, z: 0 },
      headingDeg: 270,
      magneticInterference: true,
      fallbackHeadingDeg: null,
      nowMs: t
    });
    assert.equal(stepRejected, false);
    const deltaAfterRejected = kf.getLiveSubmeterDeltaMeters(origin, t + 400);
    assert.ok(Math.hypot(deltaAfterRejected.east, deltaAfterRejected.north) < 0.05);

    // Untrusted compass headingAccuracyDeg=40 WITH resilient gyro fallbackHeadingDeg=90 (East) advances cleanly East
    t += 450;
    assert.equal(
      kf.updateImuMotion({
        accelWithGravity: { x: 0, y: 12.3, z: 0 },
        headingDeg: 270,
        headingAccuracyDeg: 40,
        fallbackHeadingDeg: 90,
        nowMs: t
      }),
      true
    );
    t += 450;
    assert.equal(
      kf.updateImuMotion({
        accelWithGravity: { x: 0, y: 12.4, z: 0 },
        headingDeg: 270,
        headingAccuracyDeg: 40,
        fallbackHeadingDeg: 90,
        nowMs: t
      }),
      true
    );
    const deltaEast = kf.getLiveSubmeterDeltaMeters(origin, t + 350);
    assert.ok(
      deltaEast.east > 0.3 && Math.abs(deltaEast.north) < 0.15,
      `Expected gyro-fallback East steps, got east=${deltaEast.east.toFixed(2)}, north=${deltaEast.north.toFixed(2)}`
    );
  });

  test('ArPositionKalmanFilter rejects single-fix backward recoil, preserves rawAccuracy, damps post-dropout kicks, and derives walking GPS course', () => {
    const kf = new ArPositionKalmanFilter();
    const baseLat = 37.7749;
    const baseLng = -122.4194;
    let t = 50000;

    // Walk steadily North (+2m/s) toward a land with coords.heading = null (matching 90% of mobile sessions)
    for (let step = 0; step <= 4; step += 1) {
      kf.updateGps(
        {
          latitude: baseLat + (step * 2.0) / 111320,
          longitude: baseLng,
          accuracy: 5,
          heading: null,
          speed: null
        },
        t
      );
      t += 1000;
    }

    // Derived walking course should be ~0° (True North) at ~2 m/s
    const derived = kf.lastDerivedCourse;
    assert.ok(derived, 'Expected derived walking GPS course-over-ground when coords.heading is null');
    assert.ok(
      Math.abs(shortestSignedAngleDeg(derived.headingDeg, 0)) < 3.0,
      `Expected derived course ~0° North, got ${derived.headingDeg}°`
    );
    assert.ok(derived.speedMps >= 1.5 && derived.speedMps <= 2.5);

    // Feeding derived course into ArOrientationFusion adapts compass bias
    const fusion = new ArOrientationFusion();
    fusion.updateFromAbsoluteSensor(makeUprightW3cSensorQuat(350), 0, t);
    for (let i = 0; i < 6; i += 1) {
      fusion.updateFromGpsCourse(derived);
    }
    assert.ok(fusion.courseBiasDeg > 1.0, `Expected courseBiasDeg > 1°, got ${fusion.courseBiasDeg}`);

    // Now inject a single degraded multipath GPS fix 12m BACKWARD (South) while walking North
    const beforeRecoil = kf.getFilteredLocation();
    const northBeforeM = (beforeRecoil.lat - baseLat) * 111320;
    const afterRecoil = kf.updateGps(
      {
        latitude: baseLat + (northBeforeM - 12) / 111320,
        longitude: baseLng,
        accuracy: 22,
        heading: null
      },
      t
    );
    const northAfterM = (afterRecoil.lat - baseLat) * 111320;
    assert.equal(kf.recoilRejectedCount, 1);
    assert.equal(afterRecoil.gpsInterference, true);
    assert.equal(afterRecoil.rawAccuracy, 22);
    assert.ok(
      northAfterM >= northBeforeM - 0.5,
      `Single backward multipath fix should NOT pull user away from land (${northBeforeM.toFixed(1)}m -> ${northAfterM.toFixed(1)}m)`
    );

    // Post-dropout degraded fix after a 4s bridge/building shadow damps velocity instead of kicking backward
    t += 4000;
    kf.updateGps(
      {
        latitude: baseLat + (northBeforeM - 2.0) / 111320,
        longitude: baseLng,
        accuracy: 20,
        heading: null
      },
      t
    );
    assert.ok(
      kf.vNorth >= -0.25,
      `Post-dropout degraded fix must not inject strong backward velocity (vNorth=${kf.vNorth.toFixed(2)} m/s)`
    );
    const diag = kf.getTrackingDiagnostics(t);
    assert.equal(diag.gpsInterference, true);
    assert.equal(diag.rawAccuracyM, 20);
  });

  test('resolveStableArWorldAnchor honors rawAccuracy + interferenceActive, and ArSpatialDrawTracker ignores compass twitches when pure-gyro rotationQuat is steady', () => {
    const start = { lat: 37.7749, lng: -122.4194, accuracy: 2.0, rawAccuracy: 24 };
    const anchor1 = resolveStableArWorldAnchor(null, start, { isWalking: false });
    // 7m stationary jitter while Kalman accuracy collapsed to 1.8m but rawAccuracy is 24m must hold anchor
    const noisyFix = {
      lat: 37.7749 + 7.0 / 111320,
      lng: -122.4194,
      accuracy: 1.8,
      rawAccuracy: 24
    };
    const anchorHeld = resolveStableArWorldAnchor(anchor1, noisyFix, { isWalking: false });
    assert.equal(anchorHeld, anchor1, 'Expected rawAccuracy=24m deadzone to hold world anchor still');

    // During GPS interference while walking, small 4m bounce should not whipsaw world anchor
    const bounce4m = {
      lat: 37.7749 + 4.0 / 111320,
      lng: -122.4194,
      accuracy: 2.5,
      rawAccuracy: 18
    };
    const anchorInterferenceHeld = resolveStableArWorldAnchor(anchor1, bounce4m, {
      isWalking: true,
      interferenceActive: true
    });
    assert.equal(
      anchorInterferenceHeld,
      anchor1,
      'Expected interferenceActive to widen walking anchor threshold'
    );

    // ArSpatialDrawTracker with identical video frames + +18° magnetometer yaw twitch in cameraQuat
    // MUST produce zero phantom translation when pure-gyro rotationQuat stays stationary!
    const tracker = new ArSpatialDrawTracker({ sampleWidth: 64, sampleHeight: 48 });
    const gray = makeTexturedGrayFrame(64, 48);
    const qIdentity = new THREE.Quaternion();
    const qCompassTwitch = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      -18 * DEG2RAD
    );

    tracker.ingestGrayscaleFrame(gray, {
      cameraQuat: qIdentity,
      rotationQuat: qIdentity,
      vFovDeg: 64,
      aspect: 64 / 48,
      depthMeters: 2.0,
      nowMs: 1000
    });
    const res = tracker.ingestGrayscaleFrame(gray, {
      cameraQuat: qCompassTwitch,
      rotationQuat: qIdentity,
      vFovDeg: 64,
      aspect: 64 / 48,
      depthMeters: 2.0,
      nowMs: 1040
    });
    assert.ok(res && res.valid);
    assert.equal(res.tx, 0);
    assert.equal(res.ty, 0);
    assert.equal(res.tz, 0);
    assert.equal(tracker.localOffset.x, 0);
    assert.equal(tracker.localOffset.z, 0);
  });

  describe('ARLandGuidanceOverlay interference pill & full client source wiring', () => {
    const tmpDir = path.join(ROOT, 'tests', '.tmp-ar-interference-ui');
    let dom = null;
    let React = null;
    let createRoot = null;
    let act = null;
    let ARLandGuidanceOverlay = null;

    before(async () => {
      fs.mkdirSync(tmpDir, { recursive: true });
      const bundlePath = path.join(tmpDir, 'guidance.mjs');
      await esbuild.build({
        entryPoints: [path.join(ROOT, 'client/src/components/studio/ARLandGuidanceOverlay.jsx')],
        outfile: bundlePath,
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
        logLevel: 'silent'
      });

      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;

      React = (await import('react')).default;
      ({ createRoot } = await import('react-dom/client'));
      ({ act } = await import('react'));
      ({ default: ARLandGuidanceOverlay } = await import(pathToFileURL(bundlePath).href));
    });

    after(() => {
      if (dom) {
        dom.window.close();
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    test('renders interference hold badge only when trackingInterference.active is true', async () => {
      const container = dom.window.document.getElementById('root');
      const root = createRoot(container);
      const land = {
        parcelId: 'GLAND-TEST1',
        displayName: 'Test Plaza',
        lat: 37.7749,
        lng: -122.4194,
        isInside: false
      };
      const inViewGuidance = {
        inView: true,
        edge: 'top',
        distanceMeters: 16,
        sharpnessPct: 82,
        tier: 'sharp',
        tierLabel: 'Sharp'
      };

      await act(async () => {
        root.render(
          React.createElement(ARLandGuidanceOverlay, {
            land,
            guidance: inViewGuidance,
            trackingInterference: { active: false, kind: '', label: '' }
          })
        );
      });
      assert.equal(container.querySelector('[data-testid="ar-interference-hold-badge"]'), null);

      await act(async () => {
        root.render(
          React.createElement(ARLandGuidanceOverlay, {
            land,
            guidance: inViewGuidance,
            trackingInterference: {
              active: true,
              kind: 'compass',
              label: 'Compass interference'
            }
          })
        );
      });
      const badgeInView = container.querySelector('[data-testid="ar-interference-hold-badge"]');
      assert.ok(badgeInView, 'Expected interference hold badge in view');
      assert.equal(badgeInView.getAttribute('data-interference-kind'), 'compass');
      assert.match(badgeInView.textContent || '', /Holding steady · Compass interference/);

      // Also shows on off-screen guidance pill during GPS signal drift
      await act(async () => {
        root.render(
          React.createElement(ARLandGuidanceOverlay, {
            land,
            guidance: {
              inView: false,
              edge: 'right',
              angleDeg: 35,
              turnDegrees: 35,
              instruction: 'Turn right',
              distanceMeters: 22
            },
            trackingInterference: {
              active: true,
              kind: 'gps',
              label: 'GPS signal drift'
            }
          })
        );
      });
      const badgeOffScreen = container.querySelector('[data-testid="ar-interference-hold-badge"]');
      assert.ok(badgeOffScreen, 'Expected interference hold badge off-screen');
      assert.equal(badgeOffScreen.getAttribute('data-interference-kind'), 'gps');
      assert.match(badgeOffScreen.textContent || '', /Holding steady · GPS signal drift/);

      await act(async () => {
        root.unmount();
      });
    });

    test('ARViewportCanvas, useARPreview, useProofOfLocation, MobileStudio, and styles.css wire stabilization cleanly', () => {
      const canvasSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
        'utf8'
      );
      const previewSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/hooks/useARPreview.js'),
        'utf8'
      );
      const polSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/hooks/useProofOfLocation.js'),
        'utf8'
      );
      const mobileSrc = fs.readFileSync(
        path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
        'utf8'
      );
      const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

      assert.match(canvasSrc, /const anchorLoc = worldAnchorRef\?\.current \|\| locationRef\.current/);
      assert.match(canvasSrc, /getPureGyroQuaternion\(pureGyroQuat\)/);
      assert.match(canvasSrc, /rotationQuat: rotQuat/);
      assert.match(canvasSrc, /baseCameraPos\.x \+ walkX - subDelta\.east/);
      assert.match(canvasSrc, /baseCameraPos\.z \+ walkZ \+ subDelta\.north/);

      assert.match(previewSrc, /interferenceActive: Boolean\(location\?\.gpsInterference\)/);
      assert.match(previewSrc, /worldAnchorRef,/);

      assert.match(polSrc, /trackTelemetryEvent\('tracking_drift_event'/);
      assert.match(polSrc, /rawAccuracy: pos\.coords\.accuracy/);
      assert.match(polSrc, /kalmanLoc\?\.derivedCourse/);
      assert.match(polSrc, /getInterferenceResilientHeadingDeg\(/);

      assert.match(mobileSrc, /worldAnchorRef=\{ar\.worldAnchorRef\}/);
      assert.match(mobileSrc, /trackingInterference=\{pol\.sensorStatus\?\.trackingInterference\}/);
      assert.match(cssSrc, /\.ar-interference-hold-badge\s*\{/);
    });
  });
});
