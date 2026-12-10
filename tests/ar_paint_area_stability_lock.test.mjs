import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  captureInitialArtPose,
  clampStableSurfaceDepth,
  MAX_LOCKED_BRUSH_PLANE_DIST_M,
  MAX_STABLE_SURFACE_LOCK_DEPTH_M,
  resolveInitialPublishPose,
  resolveLockedBrushPlanePoint,
  resolveLockedGridPosition,
  shouldBreakStrokeSegment,
  shouldPreserveLockedSurfaceOnTap,
  shouldRunMonocularDrawVio
} from '../client/src/utils/arPaintAnchorLock.js';
import { ArOrientationFusion, shortestSignedAngleDeg } from '../client/src/utils/arSensorFusion.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('AR paint-area stability & initial artwork placement lock', () => {
  test('resolveLockedBrushPlanePoint stays flush on the floor inside reach and saturates smoothly across shallow tilts without snap-back', () => {
    const origin = { x: 0, y: 0.4, z: 2.2 };
    const anchor = { x: 0, y: -0.9, z: 0.9, nx: 0, ny: 1, nz: 0, depthM: 1.84, locked: true };
    const cellStep = 0.05;

    // Steep downward pitch directly onto the locked floor stays flush on y = anchor.y + cellStep / 2
    const steepPitch = (-45 * Math.PI) / 180;
    const steepPt = resolveLockedBrushPlanePoint({
      origin,
      dir: { x: 0, y: Math.sin(steepPitch), z: -Math.cos(steepPitch) },
      anchor,
      reachMeters: 1.8,
      cellStep
    });
    assert.equal(steepPt.onExactPlane, true);
    assert.ok(Math.abs(steepPt.y - (-0.9 + cellStep * 0.5)) < 1e-4, `expected flush floor y, got ${steepPt.y}`);

    // Sweep 1° at a time from straight down (-80°) through shallow grazing (-10°, -3°, 0°) up to +45°
    let prev = null;
    let maxStep = 0;
    let maxDist = 0;
    for (let deg = -80; deg <= 45; deg += 1) {
      const rad = (deg * Math.PI) / 180;
      const pt = resolveLockedBrushPlanePoint({
        origin,
        dir: { x: 0, y: Math.sin(rad), z: -Math.cos(rad) },
        anchor,
        reachMeters: 1.8,
        cellStep
      });
      assert.ok(
        Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z),
        `non-finite point at ${deg}°`
      );
      if (pt.distance > maxDist) maxDist = pt.distance;
      if (prev) {
        const step = Math.hypot(pt.x - prev.x, pt.y - prev.y, pt.z - prev.z);
        if (step > maxStep) maxStep = step;
      }
      prev = pt;
    }

    assert.ok(
      maxDist <= MAX_LOCKED_BRUSH_PLANE_DIST_M + 1e-6,
      `distance escaped safe bound: ${maxDist.toFixed(2)} m`
    );
    assert.ok(
      maxStep <= 0.12,
      `detected snap-back jump across 1° tilt sweep: ${maxStep.toFixed(3)} m`
    );

    // Coplanar camera origin still yields a finite point at clamped base depth
    const coplanarPt = resolveLockedBrushPlanePoint({
      origin: { x: 0, y: -0.9, z: 2.2 },
      dir: { x: 0, y: 0, z: -1 },
      anchor,
      reachMeters: 1.8,
      cellStep
    });
    assert.ok(Math.abs(coplanarPt.distance - 1.84) < 0.01);

    // Explicit extended reach (> 3.6 m) remains respected without breaking smooth saturation
    const farDirLen = Math.hypot(0, -1, -8);
    const extendedPt = resolveLockedBrushPlanePoint({
      origin: { x: 0, y: 1.0, z: 2.0 },
      dir: { x: 0, y: -1 / farDirLen, z: -8 / farDirLen },
      anchor: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0, depthM: 2.0, locked: true },
      reachMeters: 9.5,
      cellStep
    });
    assert.ok(Math.hypot(extendedPt.x, extendedPt.y, extendedPt.z) > 5.0);
    assert.ok(extendedPt.distance <= 9.5);
  });

  test('clampStableSurfaceDepth prevents shallow floor/table angles from pushing reach out to 5–12 m', () => {
    assert.equal(clampStableSurfaceDepth(1.25 / 0.13), MAX_STABLE_SURFACE_LOCK_DEPTH_M);
    assert.equal(clampStableSurfaceDepth(0.65 / 0.12), MAX_STABLE_SURFACE_LOCK_DEPTH_M);
    assert.equal(clampStableSurfaceDepth(12.0), MAX_STABLE_SURFACE_LOCK_DEPTH_M);
    assert.equal(clampStableSurfaceDepth(0.15), 0.5);
    assert.equal(clampStableSurfaceDepth(2.146), 2.15);
    assert.equal(clampStableSurfaceDepth(NaN, 1.9), 1.9);
  });

  test('shouldRunMonocularDrawVio pauses non-WebXR camera translation while painting, stationary, viewing, or after first voxel', () => {
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'draw',
        isViewingMode: false,
        isPainting: true,
        hasPlacedVoxels: false,
        isActivelyWalking: true
      }),
      false
    );
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'draw',
        isViewingMode: false,
        isPainting: false,
        hasPlacedVoxels: true,
        isActivelyWalking: true
      }),
      false
    );
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'draw',
        isViewingMode: false,
        isPainting: false,
        hasPlacedVoxels: false,
        isActivelyWalking: false
      }),
      false
    );
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'preview',
        isViewingMode: true,
        isPainting: false,
        hasPlacedVoxels: false,
        isActivelyWalking: true
      }),
      false
    );
    assert.equal(
      shouldRunMonocularDrawVio({
        mode: 'draw',
        isViewingMode: false,
        isPainting: false,
        hasPlacedVoxels: false,
        isActivelyWalking: true
      }),
      true
    );
  });

  test('shouldBreakStrokeSegment breaks multi-meter teleports (e.g. 9.34 m Club doing it chord) while keeping fluid sweeps intact', () => {
    assert.equal(
      shouldBreakStrokeSegment({ x: 1.25, y: 0.45, z: 3.75 }, { x: -2.25, y: -0.9, z: -4.8 }),
      true
    );
    assert.equal(
      shouldBreakStrokeSegment({ x: 0.2, y: 0.1, z: -1.8 }, { x: 0.38, y: 0.16, z: -1.78 }),
      false
    );
    assert.equal(shouldBreakStrokeSegment(null, { x: 0, y: 0, z: -1.8 }), false);
    assert.equal(
      shouldBreakStrokeSegment({ x: 0, y: 0, z: -1.8 }, { x: NaN, y: 0, z: -1.8 }),
      true
    );
  });

  test('shouldPreserveLockedSurfaceOnTap keeps locked Brush/Spraycan/Stack surface pinned once initial voxels are placed', () => {
    assert.equal(
      shouldPreserveLockedSurfaceOnTap({ tool: 'brush', hasLockedAnchor: true, hasPlacedVoxels: true }),
      true
    );
    assert.equal(
      shouldPreserveLockedSurfaceOnTap({ tool: 'spraycan', hasLockedAnchor: true, hasPlacedVoxels: true }),
      true
    );
    assert.equal(
      shouldPreserveLockedSurfaceOnTap({ tool: 'stack', hasLockedAnchor: true, hasPlacedVoxels: true }),
      true
    );
    assert.equal(
      shouldPreserveLockedSurfaceOnTap({ tool: 'brush', hasLockedAnchor: true, hasPlacedVoxels: false }),
      false
    );
    assert.equal(
      shouldPreserveLockedSurfaceOnTap({ tool: 'brush', hasLockedAnchor: false, hasPlacedVoxels: true }),
      false
    );
    assert.equal(
      shouldPreserveLockedSurfaceOnTap({ tool: 'erase', hasLockedAnchor: true, hasPlacedVoxels: true }),
      false
    );
  });

  test('resolveLockedGridPosition keeps grid anchored to initial voxel XZ instead of hopping with camera', () => {
    assert.equal(
      resolveLockedGridPosition({
        anchor: { x: 0, y: -0.8, z: -1.8 },
        placedVoxels: [{ x: 1.2, y: 0, z: 3.6 }],
        cameraPosition: { x: 9, y: 0.4, z: -7 }
      }),
      null
    );
    assert.deepEqual(
      resolveLockedGridPosition({
        anchor: null,
        placedVoxels: [],
        cameraPosition: { x: 3.4, y: 0.4, z: -2.6 }
      }),
      { x: 3, y: -0.805, z: -3 }
    );
    const latched = resolveLockedGridPosition({
      anchor: null,
      placedVoxels: [{ x: 1.25, y: 0.45, z: 3.75 }],
      cameraPosition: { x: 0, y: 0.4, z: 2.2 }
    });
    assert.deepEqual(latched, { x: 1, y: -0.805, z: 4 });
    assert.deepEqual(
      resolveLockedGridPosition({
        anchor: null,
        placedVoxels: [{ x: 1.25, y: 0.45, z: 3.75 }],
        cameraPosition: { x: 14.2, y: 0.4, z: -9.8 },
        latchedPos: latched
      }),
      { x: 1, y: -0.805, z: 4 }
    );
  });

  test('captureInitialArtPose and resolveInitialPublishPose keep initial voxel heading & reach when rotating before publish', () => {
    const initialPose = captureInitialArtPose({
      liveHeadingDeg: 161.4,
      surfaceDepthM: 1.92,
      reachMeters: 1.8
    });
    assert.deepEqual(initialPose, { trueHeadingDeg: 161.4, forwardReachM: 1.92 });

    const publishPose = resolveInitialPublishPose({
      initialPose,
      liveHeadingDeg: 342.8,
      surfaceDepthM: 3.4,
      reachMeters: 3.0
    });
    assert.deepEqual(publishPose, { trueHeadingDeg: 161.4, forwardReachM: 1.92 });

    const fallbackPose = resolveInitialPublishPose({
      initialPose: null,
      liveHeadingDeg: 92.5,
      surfaceDepthM: null,
      reachMeters: 2.4
    });
    assert.deepEqual(fallbackPose, { trueHeadingDeg: 92.5, forwardReachM: 2.4 });
  });

  test('ArOrientationFusion yawDriftLockActive blocks sudden compass flips, relative-to-absolute snaps, ORB relock twists, and GPS course drift while allowing smooth turning', () => {
    const fusion = new ArOrientationFusion();
    fusion.updateFromDeviceOrientation({ absolute: true, alpha: 200, beta: 75, gamma: 0 }, 0, 1000);
    const startHeading = fusion.getTrueHeadingDeg();

    fusion.setYawDriftLock(true);
    // Simulate active brush hand speed (>= 12 deg/s previously bypassed Android spike rejection)
    fusion.updateFromDeviceMotion({ rotationRate: { alpha: 18, beta: 6, gamma: 4 } }, 0, 1016);
    // Inject sudden ~175° indoor magnetometer flip 16 ms later
    fusion.updateFromDeviceOrientation({ absolute: true, alpha: 25, beta: 75, gamma: 0 }, 0, 1032);
    const afterFlipDelta = Math.abs(shortestSignedAngleDeg(fusion.getTrueHeadingDeg(), startHeading));
    assert.ok(
      afterFlipDelta < 2,
      `expected locked heading to ignore 175° compass flip, shifted ${afterFlipDelta.toFixed(1)}°`
    );

    // Background ORB yaw correction and GPS course updates must not twist the active drawing
    fusion.setOrbYawCorrectionRad(0.38);
    assert.equal(fusion.orbYawCorrectionRad, 0);
    fusion.updateFromGpsCourse({ headingDeg: (startHeading + 90) % 360, speedMps: 1.6, accuracyM: 5 });
    assert.equal(fusion.courseBiasDeg, 0);

    // Legitimate gentle turn (~8°) during painting still rotates smoothly
    fusion.updateFromDeviceOrientation({ absolute: true, alpha: 208, beta: 75, gamma: 0 }, 0, 1064);
    const smoothDelta = Math.abs(shortestSignedAngleDeg(fusion.getTrueHeadingDeg(), startHeading));
    assert.ok(smoothDelta > 1.5 && smoothDelta < 12, `expected smooth turn tracking, got ${smoothDelta.toFixed(1)}°`);

    // Unlocking restores ORB correction acceptance
    fusion.setYawDriftLock(false);
    fusion.setOrbYawCorrectionRad(0.22);
    assert.equal(fusion.orbYawCorrectionRad, 0.22);

    // Switching from relative-gyro to absolute must not snap heading mid-draw
    const relFusion = new ArOrientationFusion();
    relFusion.updateFromDeviceOrientation({ absolute: false, alpha: 40, beta: 80, gamma: 0 }, 0, 2000);
    const relHeading = relFusion.getTrueHeadingDeg();
    relFusion.setYawDriftLock(true);
    relFusion.updateFromDeviceOrientation({ absolute: true, alpha: 215, beta: 80, gamma: 0 }, 0, 2032);
    assert.ok(
      Math.abs(shortestSignedAngleDeg(relFusion.getTrueHeadingDeg(), relHeading)) < 1,
      'relative-gyro to absolute switch snapped heading during active draw lock'
    );

    // iOS compass-fused branch freezes magnetic yaw pull (yawGain = 0) while locked
    const iosFusion = new ArOrientationFusion();
    iosFusion.updateFromDeviceOrientation(
      { alpha: 100, beta: 80, gamma: 0, webkitCompassHeading: 90, webkitCompassAccuracy: 8 },
      0,
      3000
    );
    const iosStartHeading = iosFusion.getTrueHeadingDeg();
    iosFusion.setYawDriftLock(true);
    iosFusion.updateFromDeviceOrientation(
      { alpha: 100, beta: 80, gamma: 0, webkitCompassHeading: 140, webkitCompassAccuracy: 8 },
      0,
      3032
    );
    assert.ok(
      Math.abs(shortestSignedAngleDeg(iosFusion.getTrueHeadingDeg(), iosStartHeading)) < 0.5,
      'iOS compass yaw pull shifted heading during active draw lock'
    );
  });

  test('ARViewportCanvas, useVoxelBrush, and MobileStudio wire paint-area locks cleanly', () => {
    const canvasSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    const brushSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/useVoxelBrush.js'),
      'utf8'
    );
    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );

    assert.match(canvasSrc, /setYawDriftLock\?\.\(!activeXrSession && shouldLockDrawFrame\)/);
    assert.match(canvasSrc, /shouldRunMonocularDrawVio\(/);
    assert.match(canvasSrc, /shouldBreakStrokeSegment\(/);
    assert.match(canvasSrc, /resolveLockedGridPosition\(/);
    assert.match(canvasSrc, /lockedDrawCamPos/);

    assert.match(brushSrc, /resolveLockedBrushPlanePoint\(/);
    assert.match(brushSrc, /clampStableSurfaceDepth\(/);
    assert.match(brushSrc, /shouldPreserveLockedSurfaceOnTap\(/);
    assert.match(brushSrc, /if \(!dragStartRef\.current \|\| rawOrientationRef\.current \|\| paintingRef\.current\) return;/);

    assert.match(mobileSrc, /captureInitialArtPose\(/);
    assert.match(mobileSrc, /resolveInitialPublishPose\(/);
    assert.match(mobileSrc, /initialArtPoseRef/);
  });
});
