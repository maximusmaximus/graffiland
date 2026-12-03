import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import * as THREE from 'three';

import {
  PREVIEW_HQ_ENTER_THRESHOLD,
  PREVIEW_HQ_EXIT_THRESHOLD,
  applyPreviewHqFocusToSharpness,
  computeLandViewportCoverage,
  computeTightLandShadowFrustum,
  createAdaptiveQualityGovernor,
  detectPreviewQualityCapability,
  resolveTierRuntimeConfig,
  selectPreviewHighQualityLand,
  stepAdaptiveQualityGovernor
} from '../client/src/utils/arLandPreviewQuality.js';
import {
  applyProximitySharpnessToObject3D,
  computeProximitySharpness
} from '../client/src/utils/arLandGuidance.js';

function makePrismCorners({ cx = 0, baseY = -1, cz = -12, width = 6, height = 4, depth = 6 } = {}) {
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const topY = baseY + height;
  return [
    new THREE.Vector3(cx - hw, baseY, cz - hd),
    new THREE.Vector3(cx + hw, baseY, cz - hd),
    new THREE.Vector3(cx + hw, baseY, cz + hd),
    new THREE.Vector3(cx - hw, baseY, cz + hd),
    new THREE.Vector3(cx - hw, topY, cz - hd),
    new THREE.Vector3(cx + hw, topY, cz - hd),
    new THREE.Vector3(cx + hw, topY, cz + hd),
    new THREE.Vector3(cx - hw, topY, cz + hd)
  ];
}

function makePrismNode(parcelId, boxOpts, extra = {}) {
  return {
    userData: {
      isParcelPerimeter: true,
      parcelId,
      displayName: extra.displayName || parcelId,
      distanceMeters: extra.distanceMeters ?? Math.abs(boxOpts.cz || 12),
      cornersLocal: makePrismCorners(boxOpts)
    }
  };
}

function makePortraitMobileCamera() {
  const camera = new THREE.PerspectiveCamera(68, 390 / 844, 0.05, 320);
  camera.position.set(0, 1.0, 0);
  camera.lookAt(0, 1.0, -10);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

describe('Mobile Preview >= 90% Framed Land High-Quality Rendering', () => {
  test('1. computeLandViewportCoverage & selectPreviewHighQualityLand activate strictly at >= 90% in view with smooth 84% hysteresis', () => {
    const camera = makePortraitMobileCamera();

    // Fully centered land 14m ahead -> 100% visible -> activates Preview HQ
    const centeredNode = makePrismNode('GLAND-CENTER', { cx: 0, baseY: -1, cz: -14, width: 4, height: 4, depth: 4 });
    const fullCov = computeLandViewportCoverage({
      cornersLocal: centeredNode.userData.cornersLocal,
      camera
    });
    assert.equal(fullCov.visiblePct, 100);
    assert.ok(fullCov.screenCoverageRatio > 0.02);

    const pickFull = selectPreviewHighQualityLand({
      prismNodes: [centeredNode],
      camera
    });
    assert.equal(pickFull?.parcelId, 'GLAND-CENTER');
    assert.ok(pickFull.visibleFraction >= PREVIEW_HQ_ENTER_THRESHOLD);

    // Partially clipped off right edge (~50-75% visible) -> MUST NOT enter Preview HQ
    const halfOffNode = makePrismNode('GLAND-HALF', { cx: 4.5, baseY: -1, cz: -14, width: 6, height: 4, depth: 4 });
    const halfCov = computeLandViewportCoverage({
      cornersLocal: halfOffNode.userData.cornersLocal,
      camera
    });
    assert.ok(halfCov.visibleFraction > 0.2 && halfCov.visibleFraction < PREVIEW_HQ_ENTER_THRESHOLD, `Got ${halfCov.visibleFraction}`);
    assert.equal(
      selectPreviewHighQualityLand({ prismNodes: [halfOffNode], camera }),
      null
    );

    // Hysteresis: find a position between 84% and 89% visible — does not enter cold, but holds when already active
    let hysteresisNode = null;
    for (let cx = 2.0; cx <= 5.5; cx += 0.08) {
      const candidate = makePrismNode('GLAND-HYST', { cx, baseY: -1, cz: -16, width: 4.5, height: 4, depth: 4.5 });
      const cov = computeLandViewportCoverage({ cornersLocal: candidate.userData.cornersLocal, camera });
      if (cov.visibleFraction >= PREVIEW_HQ_EXIT_THRESHOLD && cov.visibleFraction < PREVIEW_HQ_ENTER_THRESHOLD) {
        hysteresisNode = candidate;
        break;
      }
    }
    assert.ok(hysteresisNode, 'Should find a 84%..89% hysteresis framing geometry');
    assert.equal(
      selectPreviewHighQualityLand({ prismNodes: [hysteresisNode], camera, currentHqParcelId: '' }),
      null,
      'Cold framing under 90% must not trigger HQ'
    );
    const held = selectPreviewHighQualityLand({
      prismNodes: [hysteresisNode],
      camera,
      currentHqParcelId: 'GLAND-HYST'
    });
    assert.equal(held?.parcelId, 'GLAND-HYST', 'Active HQ land holds smoothly between 84% and 89%');

    // Behind camera -> 0% visible -> never selected
    const behindNode = makePrismNode('GLAND-BEHIND', { cx: 0, baseY: -1, cz: 14, width: 4, height: 4, depth: 4 });
    const behindCov = computeLandViewportCoverage({ cornersLocal: behindNode.userData.cornersLocal, camera });
    assert.equal(behindCov.visibleFraction, 0);
    assert.equal(selectPreviewHighQualityLand({ prismNodes: [behindNode], camera }), null);

    // Multiple lands >= 90% in view -> prefers selectedLandId, otherwise largest projected footprint
    const nearLarge = makePrismNode('GLAND-BIG', { cx: 0, baseY: -1, cz: -14, width: 4.2, height: 4.2, depth: 4.2 });
    const farSmall = makePrismNode('GLAND-FAR', { cx: 0, baseY: -1, cz: -38, width: 4.0, height: 4.0, depth: 4.0 });
    const defaultWinner = selectPreviewHighQualityLand({
      prismNodes: [farSmall, nearLarge],
      camera
    });
    assert.equal(defaultWinner?.parcelId, 'GLAND-BIG');

    const selectedWinner = selectPreviewHighQualityLand({
      prismNodes: [farSmall, nearLarge],
      camera,
      selectedLandId: 'GLAND-FAR'
    });
    assert.equal(selectedWinner?.parcelId, 'GLAND-FAR');
  });

  test('2. detectPreviewQualityCapability profiles connection + browser/GPU cleanly across 5G Ultra, iOS Safari, 3G Balanced, and Save-Data Saver', () => {
    const flagshipRenderer = {
      capabilities: {
        isWebGL2: true,
        maxTextureSize: 16384,
        getMaxAnisotropy: () => 16
      }
    };

    // Flagship Android 5G / Wi-Fi -> ultra tier (full native 3.0 DPR, 2048px shadows, 16x aniso, 512x256 env)
    const ultraCap = detectPreviewQualityCapability({
      navigatorObj: {
        deviceMemory: 8,
        hardwareConcurrency: 8,
        connection: { effectiveType: '4g', downlink: 25, rtt: 30, saveData: false }
      },
      windowObj: { devicePixelRatio: 3, innerWidth: 412, innerHeight: 915 },
      renderer: flagshipRenderer,
      viewportWidth: 412,
      viewportHeight: 915
    });
    assert.equal(ultraCap.networkTier, 'fast');
    assert.equal(ultraCap.maxCeilingTier, 'ultra');
    assert.ok(ultraCap.config.targetPixelRatio >= 2.8, `Expected high DPR >= 2.8, got ${ultraCap.config.targetPixelRatio}`);
    assert.equal(ultraCap.config.shadowMapSize, 2048);
    assert.equal(ultraCap.config.anisotropy, 16);
    assert.equal(ultraCap.config.envResolutionTier, 'ultra');
    assert.equal(ultraCap.config.enableRimLight, true);
    assert.equal(ultraCap.config.maxHydratedSculptures, 64);
    assert.equal(ultraCap.config.concurrentModelLoads, 6);

    // iOS Safari (no deviceMemory, no navigator.connection) on Retina 3x Pro -> infers ultra cleanly
    const iosCap = detectPreviewQualityCapability({
      navigatorObj: { hardwareConcurrency: 6 },
      windowObj: { devicePixelRatio: 3, innerWidth: 393, innerHeight: 852 },
      renderer: {
        capabilities: { isWebGL2: true, maxTextureSize: 8192, getMaxAnisotropy: () => 16 }
      },
      viewportWidth: 393,
      viewportHeight: 852
    });
    assert.equal(iosCap.maxCeilingTier, 'ultra');
    assert.equal(iosCap.config.targetPixelRatio, 3);

    // 3G connection caps to balanced even on flagship phone
    const threeGCap = detectPreviewQualityCapability({
      navigatorObj: {
        deviceMemory: 8,
        hardwareConcurrency: 8,
        connection: { effectiveType: '3g', downlink: 1.8, rtt: 260, saveData: false }
      },
      windowObj: { devicePixelRatio: 3, innerWidth: 390, innerHeight: 844 },
      renderer: flagshipRenderer
    });
    assert.equal(threeGCap.networkTier, 'moderate');
    assert.equal(threeGCap.maxCeilingTier, 'balanced');
    assert.equal(threeGCap.config.concurrentModelLoads, 2);
    assert.equal(threeGCap.config.shadowMapSize, 1024);

    // Save-Data / 2G caps strictly to saver (no shadows, 1 concurrent download, gentle DPR)
    const saverCap = detectPreviewQualityCapability({
      navigatorObj: {
        deviceMemory: 8,
        hardwareConcurrency: 8,
        connection: { effectiveType: '4g', downlink: 10, rtt: 40, saveData: true }
      },
      windowObj: { devicePixelRatio: 3, innerWidth: 390, innerHeight: 844 },
      renderer: flagshipRenderer
    });
    assert.equal(saverCap.networkTier, 'constrained');
    assert.equal(saverCap.maxCeilingTier, 'saver');
    assert.equal(saverCap.config.enableShadows, false);
    assert.equal(saverCap.config.concurrentModelLoads, 1);
    assert.equal(saverCap.config.maxHydratedSculptures, 12);

    // Safe framebuffer pixel budget prevents mobile OOM on huge logical viewports
    const hugeViewportCfg = resolveTierRuntimeConfig('ultra', {
      nativeDpr: 3,
      gpuMaxAnisotropy: 16,
      gpuMaxTextureSize: 16384,
      viewportWidth: 1200,
      viewportHeight: 2400
    });
    assert.ok(
      hugeViewportCfg.targetPixelRatio < 2.0,
      `Expected framebuffer pixel cap to restrain DPR on huge viewport, got ${hugeViewportCfg.targetPixelRatio}`
    );
  });

  test('3. Adaptive FPS governor steps down smoothly under GPU load and climbs back up when smooth', () => {
    const cap = detectPreviewQualityCapability({
      navigatorObj: {
        deviceMemory: 8,
        hardwareConcurrency: 8,
        connection: { effectiveType: '4g', downlink: 25, rtt: 30, saveData: false }
      },
      windowObj: { devicePixelRatio: 3, innerWidth: 390, innerHeight: 844 },
      renderer: {
        capabilities: { isWebGL2: true, maxTextureSize: 16384, getMaxAnisotropy: () => 16 }
      }
    });
    const gov = createAdaptiveQualityGovernor(cap);
    assert.equal(gov.ceilingIndex, 3); // ultra

    // Simulate ~2.2s of slow 36ms (~28 fps) frames -> steps down ultra -> high
    let now = 5000;
    let last;
    for (let i = 0; i < 70; i += 1) {
      now += 36;
      last = stepAdaptiveQualityGovernor(gov, { dtMs: 36, nowMs: now, active: true });
    }
    assert.equal(last.tier, 'high');

    // Simulate ~5s of smooth 16ms (60 fps) frames -> climbs back up high -> ultra
    for (let i = 0; i < 320; i += 1) {
      now += 16;
      last = stepAdaptiveQualityGovernor(gov, { dtMs: 16, nowMs: now, active: true });
    }
    assert.equal(last.tier, 'ultra');
  });

  test('4. applyPreviewHqFocusToSharpness upgrades ONLY the focused land to zero-haze/full-anisotropy/shadows while keeping sibling lands lean', () => {
    const dist = 32; // Far enough to normally get haze, coarse LOD, no shadows
    const baseFar = computeProximitySharpness(dist);
    assert.equal(baseFar.simplifyVoxelLod, true);
    assert.equal(baseFar.enableShadows, false);
    assert.ok(baseFar.atmosphericHaze > 0.25);

    const ultraCfg = resolveTierRuntimeConfig('ultra', {
      nativeDpr: 3,
      gpuMaxAnisotropy: 16,
      gpuMaxTextureSize: 16384
    });
    const hqSharp = applyPreviewHqFocusToSharpness(baseFar, ultraCfg);
    assert.equal(hqSharp.sharpness, 1);
    assert.equal(hqSharp.atmosphericHaze, 0);
    assert.equal(hqSharp.simplifyVoxelLod, false);
    assert.equal(hqSharp.enableShadows, true);
    assert.equal(hqSharp.canvasBlurPx, 0);
    assert.equal(hqSharp.sculptureOpacity, 1);
    assert.equal(hqSharp.roughnessSoftening, 0);

    const makeSculptureMesh = () => {
      const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
      tex.anisotropy = 1;
      const mat = new THREE.MeshStandardMaterial({
        color: 0x00f5d4,
        roughness: 0.25,
        metalness: 0.4,
        map: tex
      });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
      const group = new THREE.Group();
      group.add(mesh);
      return { group, mesh, mat, tex };
    };

    const focused = makeSculptureMesh();
    const sibling = makeSculptureMesh();
    applyProximitySharpnessToObject3D(focused.group, hqSharp, ultraCfg.anisotropy);
    applyProximitySharpnessToObject3D(sibling.group, { ...baseFar, enableShadows: false }, 8);

    assert.equal(focused.mesh.castShadow, true);
    assert.equal(focused.mat.opacity, 1);
    assert.equal(focused.tex.anisotropy, 16);
    assert.equal(focused.mat.roughness, 0.25);

    assert.equal(sibling.mesh.castShadow, false);
    assert.ok(sibling.mat.opacity < 0.9);
    assert.ok(sibling.tex.anisotropy < 16);

    const bounds = computeLandViewportCoverage({
      cornersLocal: makePrismCorners({ cx: 2, baseY: -1, cz: -18, width: 8, height: 5, depth: 8 }),
      camera: makePortraitMobileCamera()
    }).worldBounds;
    const frustum = computeTightLandShadowFrustum(bounds, { x: 4, y: 10, z: 3 });
    assert.ok(frustum);
    assert.ok(frustum.frustumBound >= 5 && frustum.frustumBound <= 12);
    assert.equal(frustum.target.x, 2);
    assert.equal(frustum.target.z, -18);
  });

  test('5. Wiring verification across VoxelEngine3D, ARViewportCanvas, useARPreview, and MobileStudio preserves WebXR guards', () => {
    const root = process.cwd();
    const voxelSrc = fs.readFileSync(path.join(root, 'client/src/components/VoxelEngine3D.js'), 'utf8');
    const canvasSrc = fs.readFileSync(
      path.join(root, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    const previewSrc = fs.readFileSync(
      path.join(root, 'client/src/hooks/useARPreview.js'),
      'utf8'
    );
    const mobileSrc = fs.readFileSync(
      path.join(root, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );

    assert.match(voxelSrc, /resolutionTier === 'ultra' \? 512 : 256/);
    assert.match(voxelSrc, /function getStudioFallbackEnv\(\)/);

    assert.match(canvasSrc, /powerPreference:\s*'high-performance'/);
    assert.match(canvasSrc, /registerKtx2Renderer\(renderer\)/);
    assert.match(canvasSrc, /selectPreviewHighQualityLand\(/);
    assert.match(canvasSrc, /computeTightLandShadowFrustum\(/);
    assert.match(canvasSrc, /hqKeyLight\.castShadow = true;/);
    assert.match(canvasSrc, /onPreviewHqLandChangeRef\.current\?\./);
    assert.match(canvasSrc, /if \(!activeXrSession && !activePreviewHq\)/);

    assert.match(previewSrc, /previewHqLand = null/);
    assert.match(previewSrc, /!isOnPreviewHqLand/);
    assert.match(previewSrc, /enforceCrispTexturesAndShading\(sub, targetModelAniso\)/);
    assert.match(previewSrc, /previewHqConcurrency/);

    assert.match(mobileSrc, /const \[previewHqLand, setPreviewHqLand\] = useState\(null\);/);
    assert.match(mobileSrc, /onPreviewHqLandChange=\{setPreviewHqLand\}/);
  });
});
