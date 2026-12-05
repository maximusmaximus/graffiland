import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  GIZMO_FACE_BALL_FACES,
  computeFaceAxisDragSpec,
  computeFaceAxisDragTransform,
  computeFaceAxisGuideSpan
} from '../client/src/utils/gizmoFaceDrag.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('3D Gizmo Center Face Ball Pull / Push Axis Movement', () => {
  const byId = Object.fromEntries(GIZMO_FACE_BALL_FACES.map((f) => [f.id, f]));

  test('1. Front & Back center balls pull forward and push backward strictly along model Z normal', () => {
    const camPos = { x: 3.2, y: 2.6, z: 3.8 };
    const hitPt = { x: 0, y: 1.0, z: 0.8 };

    const frontSpec = computeFaceAxisDragSpec({
      face: byId.front,
      yawRad: 0,
      hitPoint: hitPt,
      cameraPos: camPos
    });
    assert.equal(frontSpec.mode, 'plane');
    assert.equal(frontSpec.isVertical, false);
    assert.deepEqual(frontSpec.axisDir, [0, 0, 1]);

    // Drag plane must contain axisDir so pulling/pushing along the arrow has full 1:1 range
    const dotAxisPlane =
      frontSpec.axisDir[0] * frontSpec.normal[0] +
      frontSpec.axisDir[1] * frontSpec.normal[1] +
      frontSpec.axisDir[2] * frontSpec.normal[2];
    assert.ok(Math.abs(dotAxisPlane) < 1e-6, 'drag plane must contain outward axisDir');

    // Pulling front ball forward (+Z) moves dz forward with zero sideways dx drift
    const pulled = computeFaceAxisDragTransform({
      axisDir: frontSpec.axisDir,
      mode: frontSpec.mode,
      startDx: 1.2,
      startDy: 0.5,
      startDz: -0.4,
      startPt: hitPt,
      hitPoint: { x: 4.5, y: 2.0, z: 2.6 }, // lateral/vertical mouse wobble must be projected out
      moveRanges: { minDx: -10, maxDx: 10, minDz: -10, maxDz: 10, maxDy: 8 }
    });
    assert.deepEqual(pulled, { dx: 1.2, dz: 1.4 });
    assert.equal(pulled.dy, undefined);

    // Pushing front ball backward (-Z) moves dz backward
    const pushed = computeFaceAxisDragTransform({
      axisDir: frontSpec.axisDir,
      mode: frontSpec.mode,
      startDx: 1.2,
      startDy: 0.5,
      startDz: -0.4,
      startPt: hitPt,
      hitPoint: { x: -3.0, y: 0.1, z: -1.7 },
      moveRanges: { minDx: -10, maxDx: 10, minDz: -10, maxDz: 10, maxDy: 8 }
    });
    assert.deepEqual(pushed, { dx: 1.2, dz: -2.9 });

    // Back ball has outward normal [0, 0, -1]: pulling backward moves -Z, pushing moves +Z
    const backSpec = computeFaceAxisDragSpec({
      face: byId.back,
      yawRad: 0,
      hitPoint: { x: 0, y: 1.0, z: -0.8 },
      cameraPos: { x: -3.2, y: 2.6, z: -3.8 }
    });
    assert.equal(backSpec.mode, 'plane');
    assert.deepEqual(backSpec.axisDir, [0, 0, -1]);
    const backPulled = computeFaceAxisDragTransform({
      axisDir: backSpec.axisDir,
      mode: backSpec.mode,
      startDx: 0,
      startDz: 0,
      startPt: { x: 0, y: 1.0, z: -0.8 },
      hitPoint: { x: 0, y: 1.0, z: -3.3 }
    });
    assert.deepEqual(backPulled, { dx: 0, dz: -2.5 });
  });

  test('2. Left & Right center balls pull/push sideways and respect model yaw rotation', () => {
    const rightSpec = computeFaceAxisDragSpec({
      face: byId.right,
      yawRad: 0,
      hitPoint: { x: 0.9, y: 1.0, z: 0 },
      cameraPos: { x: 3.5, y: 2.4, z: 3.0 }
    });
    assert.equal(rightSpec.mode, 'plane');
    assert.deepEqual(rightSpec.axisDir, [1, 0, 0]);

    const rightPull = computeFaceAxisDragTransform({
      axisDir: rightSpec.axisDir,
      mode: rightSpec.mode,
      startDx: 0,
      startDz: 2.5,
      startPt: { x: 0.9, y: 1.0, z: 0 },
      hitPoint: { x: 3.15, y: 1.4, z: -4.0 }
    });
    assert.deepEqual(rightPull, { dx: 2.25, dz: 2.5 });

    // With yaw = +90 deg, model's front face (+Z local) points along world +X
    const rot90FrontSpec = computeFaceAxisDragSpec({
      face: byId.front,
      yawRad: Math.PI / 2,
      hitPoint: { x: 0.8, y: 1.0, z: 0 },
      cameraPos: { x: 2.5, y: 2.2, z: 4.0 }
    });
    assert.equal(rot90FrontSpec.mode, 'plane');
    assert.ok(Math.abs(rot90FrontSpec.axisDir[0] - 1) < 1e-6);
    assert.ok(Math.abs(rot90FrontSpec.axisDir[2]) < 1e-6);

    const rot90Pull = computeFaceAxisDragTransform({
      axisDir: rot90FrontSpec.axisDir,
      mode: rot90FrontSpec.mode,
      startDx: -1,
      startDz: 3,
      startPt: { x: 0.8, y: 1.0, z: 0 },
      hitPoint: { x: 2.8, y: 1.0, z: 5.0 }
    });
    assert.deepEqual(rot90Pull, { dx: 1, dz: 3 });

    // With yaw = -72 deg, front ball moves along rotated forward vector
    const yawRad = (-72 * Math.PI) / 180;
    const rotDiagSpec = computeFaceAxisDragSpec({
      face: byId.front,
      yawRad,
      hitPoint: { x: 0, y: 1, z: 0 },
      cameraPos: { x: 0, y: 4, z: 5 }
    });
    const dist = 2.0;
    const rotDiagPull = computeFaceAxisDragTransform({
      axisDir: rotDiagSpec.axisDir,
      mode: rotDiagSpec.mode,
      startDx: 0,
      startDz: 0,
      startPt: { x: 0, y: 1, z: 0 },
      hitPoint: {
        x: rotDiagSpec.axisDir[0] * dist,
        y: 1,
        z: rotDiagSpec.axisDir[2] * dist
      }
    });
    assert.ok(Math.abs(rotDiagPull.dx - Math.round(Math.sin(yawRad) * dist * 100) / 100) <= 0.01);
    assert.ok(Math.abs(rotDiagPull.dz - Math.round(Math.cos(yawRad) * dist * 100) / 100) <= 0.01);
  });

  test('3. Top center ball moves strictly up and down and clamps to [0, maxDy]', () => {
    const topSpec = computeFaceAxisDragSpec({
      face: byId.top,
      yawRad: 0.5,
      hitPoint: { x: 0, y: 2.0, z: 0 },
      cameraPos: { x: 4, y: 3, z: 4 }
    });
    assert.equal(topSpec.mode, 'plane');
    assert.equal(topSpec.isVertical, true);
    assert.deepEqual(topSpec.axisDir, [0, 1, 0]);

    const lifted = computeFaceAxisDragTransform({
      axisDir: topSpec.axisDir,
      mode: topSpec.mode,
      startDx: 2,
      startDy: 1.0,
      startDz: -1,
      startPt: { x: 0, y: 2.0, z: 0 },
      hitPoint: { x: 5.0, y: 4.35, z: -5.0 },
      moveRanges: { minDx: -10, maxDx: 10, minDz: -10, maxDz: 10, maxDy: 6 }
    });
    assert.deepEqual(lifted, { dy: 3.35 });

    // Pushing below ground clamps cleanly to 0; pulling past ceiling clamps to maxDy
    const pushedFloor = computeFaceAxisDragTransform({
      axisDir: topSpec.axisDir,
      mode: topSpec.mode,
      startDy: 1.0,
      startPt: { x: 0, y: 2.0, z: 0 },
      hitPoint: { x: 0, y: -3.0, z: 0 },
      moveRanges: { maxDy: 6 }
    });
    assert.deepEqual(pushedFloor, { dy: 0 });

    const pulledCeiling = computeFaceAxisDragTransform({
      axisDir: topSpec.axisDir,
      mode: topSpec.mode,
      startDy: 1.0,
      startPt: { x: 0, y: 2.0, z: 0 },
      hitPoint: { x: 0, y: 20.0, z: 0 },
      moveRanges: { maxDy: 6 }
    });
    assert.deepEqual(pulledCeiling, { dy: 6 });
  });

  test('4. Head-on collinear views switch to screen-depth pull/push with zero dead zones', () => {
    // Staring straight down the barrel of the Front arrow
    const headOnFront = computeFaceAxisDragSpec({
      face: byId.front,
      yawRad: 0,
      hitPoint: { x: 0, y: 1.0, z: 0.8 },
      cameraPos: { x: 0.05, y: 1.0, z: 5.8 }
    });
    assert.equal(headOnFront.mode, 'screen-depth');
    assert.equal(headOnFront.pullSign, 1);

    // Dragging down (+clientY) pulls forward (+Z); pushing up (-clientY) pushes backward (-Z)
    const pullForward = computeFaceAxisDragTransform({
      axisDir: headOnFront.axisDir,
      mode: headOnFront.mode,
      startDx: 0,
      startDz: 0,
      deltaClientY: 100,
      pullSign: headOnFront.pullSign,
      metersPerPx: headOnFront.metersPerPx
    });
    assert.ok(pullForward.dz > 0.5, `expected positive +Z pull, got ${pullForward.dz}`);
    assert.equal(pullForward.dx, 0);

    const pushBackward = computeFaceAxisDragTransform({
      axisDir: headOnFront.axisDir,
      mode: headOnFront.mode,
      startDx: 0,
      startDz: 0,
      deltaClientY: -100,
      pullSign: headOnFront.pullSign,
      metersPerPx: headOnFront.metersPerPx
    });
    assert.ok(pushBackward.dz < -0.5, `expected negative -Z push, got ${pushBackward.dz}`);
    assert.equal(pushBackward.dx, 0);

    // Overhead straight-down view on Top ball: dragging UP (-clientY) raises +Y
    const overheadTop = computeFaceAxisDragSpec({
      face: byId.top,
      yawRad: 0,
      hitPoint: { x: 0, y: 2.0, z: 0 },
      cameraPos: { x: 0.02, y: 8.0, z: 0.02 }
    });
    assert.equal(overheadTop.mode, 'screen-depth');
    assert.equal(overheadTop.pullSign, -1);

    const liftTop = computeFaceAxisDragTransform({
      axisDir: overheadTop.axisDir,
      mode: overheadTop.mode,
      startDy: 0.5,
      deltaClientY: -80,
      pullSign: overheadTop.pullSign,
      metersPerPx: overheadTop.metersPerPx,
      moveRanges: { maxDy: 10 }
    });
    assert.ok(liftTop.dy > 1.0, `expected overhead top upward drag to increase dy, got ${liftTop.dy}`);
  });

  test('5. Respects land moveRanges clamping and maxJumpMeters safety cap', () => {
    const clamped = computeFaceAxisDragTransform({
      axisDir: [0, 0, 1],
      mode: 'plane',
      startDx: 1,
      startDz: 2,
      startPt: { x: 0, y: 1, z: 0 },
      hitPoint: { x: 0, y: 1, z: 50 },
      moveRanges: { minDx: -5, maxDx: 5, minDz: -5, maxDz: 5 }
    });
    assert.deepEqual(clamped, { dx: 1, dz: 5 });

    const capped = computeFaceAxisDragTransform({
      axisDir: [0, 0, 1],
      mode: 'plane',
      startDx: 0,
      startDz: 0,
      startPt: { x: 0, y: 1, z: 0 },
      hitPoint: { x: 0, y: 1, z: 999 },
      maxJumpMeters: 25
    });
    assert.deepEqual(capped, { dx: 0, dz: 25 });
  });

  test('6. SculptureViewer3D & SculptureModal wire center face balls to face-axis drag cleanly', () => {
    const viewerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureViewer3D.jsx'),
      'utf8'
    );
    const modalSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureModal.jsx'),
      'utf8'
    );

    assert.match(viewerSrc, /computeFaceAxisDragSpec/);
    assert.match(viewerSrc, /computeFaceAxisDragTransform/);
    assert.match(viewerSrc, /computeFaceAxisGuideSpan/);
    assert.match(viewerSrc, /axisGuideOverlayRef/);
    assert.match(viewerSrc, /data-axis-guide=/);
    assert.match(viewerSrc, /data-axis-guide-mode=/);
    assert.match(viewerSrc, /gizmoRole:\s*'face-axis'/);
    assert.match(viewerSrc, /gizmoFaceBall:\s*true/);
    assert.match(viewerSrc, /gizmoFaceBallVisualsRef/);
    assert.match(viewerSrc, /Moving Forward \/ Back/);
    assert.match(viewerSrc, /Moving Left \/ Right/);
    assert.match(viewerSrc, /Moving Up \/ Down/);
    assert.match(modalSrc, /role === 'face-axis'/);
  });

  test('7. computeFaceAxisGuideSpan intersects land bounds cleanly for horizontal, rotated, and vertical rails', () => {
    // Axis-aligned front ball (+Z) at dx=1, dz=-2 inside [-6, 6] x [-6, 6]
    const zSpan = computeFaceAxisGuideSpan({
      axisDir: [0, 0, 1],
      originPos: [1, 0.9, -1.1],
      startDx: 1,
      startDz: -2,
      moveRanges: { minDx: -6, maxDx: 6, minDz: -6, maxDz: 6, maxDy: 10 }
    });
    assert.equal(zSpan.minT, -4);
    assert.equal(zSpan.maxT, 8);
    assert.equal(zSpan.length, 12);
    assert.deepEqual(zSpan.startPoint, [1, 0.9, -5.1]);
    assert.deepEqual(zSpan.endPoint, [1, 0.9, 6.9]);

    // Diagonal 45-degree yaw slab intersection hits exact corner of [-5, 5] x [-5, 5]
    const invSqrt2 = Math.SQRT1_2;
    const diagSpan = computeFaceAxisGuideSpan({
      axisDir: [invSqrt2, 0, invSqrt2],
      originPos: [0, 1, 0],
      startDx: 0,
      startDz: 0,
      moveRanges: { minDx: -5, maxDx: 5, minDz: -5, maxDz: 5, maxDy: 8 }
    });
    const expectedDiag = Math.round(5 * Math.SQRT2 * 100) / 100;
    assert.ok(Math.abs(diagSpan.maxT - expectedDiag) <= 0.02);
    assert.ok(Math.abs(diagSpan.minT + expectedDiag) <= 0.02);

    // Vertical Top ball starting on ground (startDy=0) starts at t=0 and extends up to maxDy
    const ySpanFloor = computeFaceAxisGuideSpan({
      axisDir: [0, 1, 0],
      originPos: [0, 1.8, 0],
      startDy: 0,
      moveRanges: { maxDy: 9 }
    });
    assert.equal(ySpanFloor.isVertical, true);
    assert.equal(ySpanFloor.minT, 0);
    assert.equal(ySpanFloor.maxT, 9);
    assert.equal(ySpanFloor.length, 9);

    // Vertical Top ball elevated at startDy=2.5 extends -2.5 down to ground and +6.5 up to ceiling
    const ySpanMid = computeFaceAxisGuideSpan({
      axisDir: [0, 1, 0],
      originPos: [0, 4.3, 0],
      startDy: 2.5,
      moveRanges: { maxDy: 9 }
    });
    assert.equal(ySpanMid.minT, -2.5);
    assert.equal(ySpanMid.maxT, 6.5);
    assert.equal(ySpanMid.length, 9);

    // Hover preview cap restricts half-length cleanly even on huge lands
    const hoverCap = computeFaceAxisGuideSpan({
      axisDir: [0, 0, 1],
      originPos: [0, 1, 0],
      startDx: 0,
      startDz: 0,
      moveRanges: { minDx: -50, maxDx: 50, minDz: -50, maxDz: 50 },
      maxHalfLen: 2.2
    });
    assert.equal(hoverCap.minT, -2.2);
    assert.equal(hoverCap.maxT, 2.2);
    assert.equal(hoverCap.length, 4.4);
  });
});
