import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  ArOrientationFusion,
  detectChromiumRotationRateAxisOrder,
  extractCameraHeadingDegFromQuat,
  shortestSignedAngleDeg
} from '../client/src/utils/arSensorFusion.js';
import {
  computeTrueNorthOrbYawErrorRad,
  matchAgainstKeyframes,
  toB64
} from '../client/src/utils/orbMatcher.js';
import {
  createWalkingApproachTracker,
  stepWalkingApproachTracker
} from '../client/src/utils/arWalkingApproach.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEG2RAD = Math.PI / 180;

function makeW3cSensorQuat({ headingDeg = 0, pitchDeg = 0, rollDeg = 0 } = {}) {
  // Upright facing headingDeg clockwise from +Y_earth, then local pitch (+X) and roll (+Z)
  const qUpright = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
  const qHeading = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    -headingDeg * DEG2RAD
  );
  const qPitch = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(1, 0, 0),
    pitchDeg * DEG2RAD
  );
  const qRoll = new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 0, 1),
    rollDeg * DEG2RAD
  );
  const q = qHeading.multiply(qUpright).multiply(qPitch).multiply(qRoll).normalize();
  return [q.x, q.y, q.z, q.w];
}

function makeDescB64(seed) {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    let x = ((seed + 1) * 2654435761 + (i + 1) * 1597334677) >>> 0;
    x ^= x >>> 13;
    x = Math.imul(x, 0x5bd1e995) >>> 0;
    bytes[i] = (x >>> 16) & 0xff;
  }
  return toB64(bytes);
}

describe('AR Stationary World-Locked Tracking (Android RelativeOrientationSensor, Chromium Gyro, True-North ORB & Indoor Stability)', () => {
  test('1. Android RelativeOrientationSensor + AbsoluteOrientationSensor keeps stationary 3D models world-locked through 120° pan & return even under +85° indoor magnetic distortion', () => {
    const fusion = new ArOrientationFusion({ chromiumRotationRateOrder: true });
    // Declination = 0 for simple numeric verification (True North === Mag North)
    let t = 10_000;

    // RelativeOrientationSensor starts with arbitrary offset (+73° yaw origin)
    const REL_ORIGIN = 73;
    fusion.updateFromRelativeSensor(makeW3cSensorQuat({ headingDeg: REL_ORIGIN }), 0, t);
    fusion.updateFromAbsoluteSensor(makeW3cSensorQuat({ headingDeg: 0 }), 0, t + 4);
    assert.equal(fusion.trueNorthLocked, true);
    assert.equal(fusion.shouldUseDirectCameraQuaternion(t + 4), true);
    assert.ok(Math.abs(shortestSignedAngleDeg(fusion.getTrueHeadingDeg(), 0)) < 0.5);

    // Project a stationary 3D sculpture sitting 5m straight ahead (North: 0, 0, -5)
    const cam = new THREE.PerspectiveCamera(65, 9 / 19.5, 0.05, 320);
    cam.position.set(0, 0, 0);
    fusion.getCameraQuaternion(cam.quaternion);
    cam.updateMatrixWorld(true);
    const bustWorld = new THREE.Vector3(0, 0, -5);
    const ndcStart = bustWorld.clone().project(cam);
    assert.ok(Math.abs(ndcStart.x) < 0.05, 'Sculpture starts dead-center when facing North');

    // Simulate exact Samsung Chrome studio pan:
    // User pans 120° LEFT (0° -> 240°) over 4 seconds while monitors inject +85° magnetic drift
    // AND Chromium devicemotion fires simultaneously (must be ignored while RelativeOrientationSensor streams)
    for (let i = 1; i <= 80; i += 1) {
      t += 50;
      const realHeadingDeg = (360 - i * 1.5) % 360; // panning left 1.5°/step = 120° total
      const relHeadingDeg = (REL_ORIGIN + realHeadingDeg) % 360;
      const distortedCompassDeg = (realHeadingDeg + i * 1.06) % 360; // +85° creeping steel/monitor interference!
      fusion.updateFromRelativeSensor(makeW3cSensorQuat({ headingDeg: relHeadingDeg }), 0, t);
      fusion.updateFromDeviceMotion(
        {
          // Even if devicemotion emits dead zeros or Chromium axes, RelativeOrientationSensor stays 1:1
          rotationRate: { alpha: 0, beta: 0, gamma: 0 },
          accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 }
        },
        0,
        t + 2
      );
      fusion.updateFromAbsoluteSensor(makeW3cSensorQuat({ headingDeg: distortedCompassDeg }), 0, t + 4);
    }

    const headingAtFullLeft = fusion.getTrueHeadingDeg();
    assert.ok(
      Math.abs(shortestSignedAngleDeg(headingAtFullLeft, 240)) < 4.5,
      `Expected camera to track full 120° left pan (~240°) instead of freezing with models, got ${headingAtFullLeft}°`
    );

    // At 45°+ left of the bust, the stationary bust MUST be far off to the right / behind, NOT stuck on screen!
    fusion.getCameraQuaternion(cam.quaternion);
    cam.updateMatrixWorld(true);
    const localBustAtFullLeft = bustWorld.clone().applyMatrix4(cam.matrixWorldInverse);
    assert.ok(
      localBustAtFullLeft.x > 3.5 && localBustAtFullLeft.z > 0,
      `Stationary bust must move off to the right/behind when panning 120° left (got local x=${localBustAtFullLeft.x.toFixed(2)}, z=${localBustAtFullLeft.z.toFixed(2)})`
    );

    // Now pan 120° RIGHT back to the exact hallway window (240° -> 0°)
    for (let i = 79; i >= 0; i -= 1) {
      t += 50;
      const realHeadingDeg = (360 - i * 1.5) % 360;
      const relHeadingDeg = (REL_ORIGIN + realHeadingDeg) % 360;
      const distortedCompassDeg = (realHeadingDeg + 85) % 360;
      fusion.updateFromRelativeSensor(makeW3cSensorQuat({ headingDeg: relHeadingDeg }), 0, t);
      fusion.updateFromAbsoluteSensor(makeW3cSensorQuat({ headingDeg: distortedCompassDeg }), 0, t + 4);
    }

    const headingBackAtWindow = fusion.getTrueHeadingDeg();
    assert.ok(
      Math.abs(shortestSignedAngleDeg(headingBackAtWindow, 0)) < 4.5,
      `Returning to hallway window must land back near 0° so the same land/bust is still there, got ${headingBackAtWindow}°`
    );
  });

  test('2. Android non-absolute deviceorientation (GAME_ROTATION_VECTOR) keeps tracking 1:1 after True-North lock even without RelativeOrientationSensor', () => {
    const fusion = new ArOrientationFusion({ chromiumRotationRateOrder: true });
    let t = 20_000;

    // Absolute compass locks initially at 90° East (alpha=270, beta=90, gamma=0)
    fusion.updateFromDeviceOrientation({ absolute: true, alpha: 270, beta: 90, gamma: 0 }, 0, t);
    // Relative orientation (absolute=false) starts at arbitrary alpha=40
    fusion.updateFromDeviceOrientation({ absolute: false, alpha: 40, beta: 90, gamma: 0 }, 0, t + 5);
    assert.ok(Math.abs(shortestSignedAngleDeg(fusion.getTrueHeadingDeg(), 90)) < 1.0);

    // User pans 60° LEFT (relative alpha increases +60° CCW: 40 -> 100) while compass jumps +70° bogus spike
    for (let i = 1; i <= 20; i += 1) {
      t += 30;
      const relAlpha = (40 + i * 3) % 360; // +60° CCW = 90° -> 30° heading
      fusion.updateFromDeviceOrientation({ absolute: false, alpha: relAlpha, beta: 90, gamma: 0 }, 0, t);
      fusion.updateFromDeviceOrientation(
        { absolute: true, alpha: (270 - 70 + 360) % 360, beta: 90, gamma: 0 },
        0,
        t + 5
      );
    }

    const finalHeading = fusion.getTrueHeadingDeg();
    assert.ok(
      Math.abs(shortestSignedAngleDeg(finalHeading, 30)) < 3.0,
      `Expected relative-euler to track 60° left pan (90° -> 30°) despite compass spike, got ${finalHeading}°`
    );
  });

  test('3. Chromium DeviceMotionEvent.rotationRate axis mapping & self-healing fail-safe prevent scrambled or dead gyros from freezing AR tracking', () => {
    assert.equal(
      detectChromiumRotationRateAxisOrder(
        'Mozilla/5.0 (Linux; Android 14; SM-S918U) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
      ),
      true
    );
    assert.equal(
      detectChromiumRotationRateAxisOrder(
        'Mozilla/5.0 (Linux; Android 14; SM-S918U) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36'
      ),
      true
    );
    assert.equal(
      detectChromiumRotationRateAxisOrder(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
      ),
      false
    );
    assert.equal(
      detectChromiumRotationRateAxisOrder(
        'Mozilla/5.0 (Android 14; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0'
      ),
      false
    );

    // A) Chromium axis order (alpha=gyro.x, beta=gyro.y, gamma=gyro.z):
    //    User pans LEFT 60° over 2s -> gyro.y = +30 deg/s -> Chromium puts +30 in `beta`!
    const chromeFusion = new ArOrientationFusion({ chromiumRotationRateOrder: true });
    let tc = 30_000;
    chromeFusion.updateFromAbsoluteSensor(makeW3cSensorQuat({ headingDeg: 0 }), 0, tc);
    for (let i = 1; i <= 50; i += 1) {
      tc += 40;
      chromeFusion.updateFromDeviceMotion(
        {
          rotationRate: { alpha: 0, beta: 30, gamma: 0 },
          accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 }
        },
        0,
        tc
      );
      chromeFusion.updateFromAbsoluteSensor(
        makeW3cSensorQuat({ headingDeg: (360 - i * 1.2) % 360 }),
        0,
        tc + 4
      );
    }
    assert.equal(chromeFusion.magneticInterference, false);
    assert.equal(chromeFusion.devicemotionGyroUntrusted, false);
    assert.ok(
      Math.abs(shortestSignedAngleDeg(chromeFusion.getTrueHeadingDeg(), 300)) < 3.0,
      `Chromium-ordered left pan should reach ~300°, got ${chromeFusion.getTrueHeadingDeg()}°`
    );

    // B) Self-healing fail-safe: simulate an unknown OEM browser sending scrambled axes
    //    (chromiumRotationRateOrder=false receiving Chromium's beta=+30 deg/s) with NO RelativeOrientationSensor.
    //    Instead of locking up and dragging models with the camera, fusion MUST detect the mismatch and track targetQ!
    const scrambledFusion = new ArOrientationFusion({ chromiumRotationRateOrder: false });
    let ts = 40_000;
    scrambledFusion.updateFromAbsoluteSensor(makeW3cSensorQuat({ headingDeg: 0 }), 0, ts);
    for (let i = 1; i <= 40; i += 1) {
      ts += 30;
      scrambledFusion.updateFromDeviceMotion(
        {
          rotationRate: { alpha: 0, beta: 35, gamma: 0 },
          accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 }
        },
        0,
        ts
      );
      scrambledFusion.updateFromAbsoluteSensor(
        makeW3cSensorQuat({ headingDeg: (360 - i * 1.5) % 360 }),
        0,
        ts + 4
      );
    }
    assert.equal(
      scrambledFusion.devicemotionGyroUntrusted,
      true,
      'Scrambled devicemotion rotationRate axes must automatically trigger self-healing fallback'
    );
    assert.ok(
      Math.abs(shortestSignedAngleDeg(scrambledFusion.getTrueHeadingDeg(), 300)) < 3.0,
      `Self-healed fallback must track real 60° left pan (~300°), got ${scrambledFusion.getTrueHeadingDeg()}°`
    );

    // C) Dead-zero devicemotion rotationRate during real 3D tilt also auto-demotes instead of freezing pitch/yaw
    const deadGyroFusion = new ArOrientationFusion({ chromiumRotationRateOrder: true });
    let td = 50_000;
    deadGyroFusion.updateFromAbsoluteSensor(makeW3cSensorQuat({ headingDeg: 0, pitchDeg: 0 }), 0, td);
    for (let i = 1; i <= 25; i += 1) {
      td += 30;
      deadGyroFusion.updateFromDeviceMotion(
        {
          rotationRate: { alpha: 0, beta: 0, gamma: 0 },
          accelerationIncludingGravity: { x: 0, y: 9.81, z: 0 }
        },
        0,
        td
      );
      deadGyroFusion.updateFromAbsoluteSensor(
        makeW3cSensorQuat({ headingDeg: i * 2, pitchDeg: i * 0.8 }),
        0,
        td + 4
      );
    }
    assert.equal(deadGyroFusion.devicemotionGyroUntrusted, true);
    assert.ok(Math.abs(shortestSignedAngleDeg(deadGyroFusion.getTrueHeadingDeg(), 50)) < 3.0);
  });

  test('4. computeTrueNorthOrbYawErrorRad cancels normal camera panning to 0° and ignores legacy uncalibrated keyframes', () => {
    // A) Normal 15° right pan away from a True-North keyframe at 90° -> landmarks shift LEFT (-15° rad)
    const normalPanErr = computeTrueNorthOrbYawErrorRad({
      match: {
        inlierCount: 14,
        reprojectionErrorPx: 1.8,
        matchedKeyframeYawOffsetDeg: 90,
        matchedKeyframeHeadingFrame: 'true-north',
        poseCorrectionYawRad: -15 * DEG2RAD
      },
      liveTrueHeadingDeg: 105
    });
    assert.ok(
      normalPanErr !== null && Math.abs(normalPanErr) < 0.005,
      `Normal 15° pan must produce ~0 rad residual (never drag models), got ${normalPanErr}`
    );

    // B) Genuine -10° compass offset (live reads 80° while facing 90° keyframe dead-on -> centerDx = 0)
    const realOffsetErr = computeTrueNorthOrbYawErrorRad({
      match: {
        inlierCount: 14,
        reprojectionErrorPx: 1.8,
        matchedKeyframeYawOffsetDeg: 90,
        matchedKeyframeHeadingFrame: 'true-north',
        poseCorrectionYawRad: 0
      },
      liveTrueHeadingDeg: 80
    });
    assert.ok(
      realOffsetErr !== null && Math.abs(realOffsetErr - -10 * DEG2RAD) < 0.01,
      `Expected -10° rad correction to rotate compass 80° -> 90°, got ${realOffsetErr}`
    );

    // C) Legacy keyframe without headingFrame: 'true-north' MUST return null (never inject raw centerDx)
    const legacyErr = computeTrueNorthOrbYawErrorRad({
      match: {
        inlierCount: 18,
        reprojectionErrorPx: 1.2,
        matchedKeyframeYawOffsetDeg: 0,
        matchedKeyframeHeadingFrame: '',
        poseCorrectionYawRad: -0.25
      },
      liveTrueHeadingDeg: 140
    });
    assert.equal(legacyErr, null);

    // D) matchAgainstKeyframes propagates matchedKeyframeYawOffsetDeg & matchedKeyframeHeadingFrame
    const feats = Array.from({ length: 10 }, (_, i) => ({
      u: 0.15 + (i % 4) * 0.22,
      v: 0.2 + Math.floor(i / 4) * 0.25,
      angle: 0.1,
      descB64: makeDescB64(700 + i)
    }));
    const res = matchAgainstKeyframes(
      feats,
      [
        {
          keyframeIndex: 0,
          yawOffsetDeg: 135.5,
          headingFrame: 'true-north',
          frameWidth: 160,
          frameHeight: 120,
          lightingTag: 'daylight',
          features: feats
        }
      ],
      160,
      120,
      8.0
    );
    assert.equal(res.matchedKeyframeYawOffsetDeg, 135.5);
    assert.equal(res.matchedKeyframeHeadingFrame, 'true-north');
  });

  test('5. stepWalkingApproachTracker ignores ±2.5m indoor GPS multipath jitter when GPS accuracy is coarse', () => {
    const tracker = createWalkingApproachTracker();
    const baseLat = 37.7749;
    const baseLng = -122.4194;

    stepWalkingApproachTracker(tracker, {
      nowMs: 1000,
      location: { lat: baseLat, lng: baseLng, accuracy: 16, rawAccuracy: 18 },
      speedMps: 0,
      cameraPos: { x: 0, y: 0.4, z: 2.2 },
      lands: [{ parcelId: 'GLAND-STUDIO', distanceMeters: 0, insideParcel: true }]
    });

    // 2.5m indoor GPS wander with 18m rawAccuracy is noise, NOT walking
    const indoorJitter = stepWalkingApproachTracker(tracker, {
      nowMs: 3000,
      location: { lat: baseLat + 2.5 / 111320, lng: baseLng, accuracy: 16, rawAccuracy: 18 },
      speedMps: 0,
      cameraPos: { x: 0, y: 0.4, z: 2.2 },
      lands: [{ parcelId: 'GLAND-STUDIO', distanceMeters: 0, insideParcel: true }]
    });
    assert.equal(
      indoorJitter.isWalking,
      false,
      '±2.5m indoor GPS jitter under 18m accuracy must NOT falsely set isWalking=true'
    );
  });

  test('6. Full client & shared source wiring audit for RelativeOrientationSensor, zero-lag camera, world-fixed ORB pull, and True-North ORB yaw', () => {
    const polSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/useProofOfLocation.js'),
      'utf8'
    );
    const previewSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/useARPreview.js'),
      'utf8'
    );
    const canvasSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    const landmarkSrc = fs.readFileSync(
      path.join(ROOT, 'shared/landmarkService.mjs'),
      'utf8'
    );

    assert.match(polSrc, /RelativeOrientationSensor/);
    assert.match(polSrc, /updateFromRelativeSensor\(/);
    assert.match(polSrc, /computeTrueNorthOrbYawErrorRad\(/);

    assert.match(previewSrc, /computeTrueNorthOrbYawErrorRad\(/);
    assert.match(previewSrc, /getTrueHeadingDeg\?\.\(\)/);
    assert.equal(
      previewSrc.includes('getHeadingDeg?.()'),
      false,
      'Non-existent getHeadingDeg() call must be removed from useARPreview.js'
    );

    assert.match(canvasSrc, /shouldUseDirectCameraQuaternion\?\.\(\)/);
    assert.match(canvasSrc, /camera\.quaternion\.copy\(fusedQuat\)/);
    assert.match(canvasSrc, /orbPullWorldDirX/);
    assert.match(canvasSrc, /orbPullWorldDirZ/);

    assert.match(landmarkSrc, /headingFrame:\s*cleanHeadingFrame/);
  });
});
