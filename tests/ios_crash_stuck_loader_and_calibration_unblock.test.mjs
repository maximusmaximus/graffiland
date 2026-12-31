import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import React from 'react';
import { JSDOM } from 'jsdom';

import {
  isIosMobileWebKit,
  isConstrainedMobileGpu,
  resolveWebGlRendererBudget,
  resolveMobileArCustomModelBudget,
  shouldAvoidSecondWebGlInPublishModal,
  selectActiveCustomModelIds,
  resolveSelectedLandLoadStatus,
  SELECTED_LAND_LOAD_MAX_MS
} from '../client/src/utils/mobileGpuBudget.js';
import {
  CALIBRATION_MAG_INTERFERENCE_MS,
  CALIBRATION_RELOCK_GRACE_MS,
  createCalibrationHealthState,
  stepCalibrationHealthMonitor
} from '../client/src/utils/arCalibrationManager.js';
import { ArOrientationFusion } from '../client/src/utils/arSensorFusion.js';
import {
  clearCustomModelBufferCache,
  prefetchCustomModelBuffer
} from '../client/src/utils/customModelLoader.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function readRepo(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

const bundleCache = new Map();
async function loadJsxModule(relPath) {
  if (bundleCache.has(relPath)) return bundleCache.get(relPath);
  const absPath = path.join(ROOT, relPath);
  const outDir = path.join(ROOT, '.tmp-test-bundles');
  fs.mkdirSync(outDir, { recursive: true });
  const safeName = relPath.replace(/[^a-zA-Z0-9_-]/g, '_');
  const outFile = path.join(outDir, `${safeName}_${Date.now()}.mjs`);
  await esbuild.build({
    entryPoints: [absPath],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl', '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'three', 'maplibre-gl'],
    define: {
      'import.meta.env.VITE_API_BASE': '""',
      'import.meta.env.BASE_URL': '"/"'
    }
  });
  const mod = await import(pathToFileURL(outFile).href);
  try {
    fs.unlinkSync(outFile);
  } catch {
    // ignore cleanup error
  }
  bundleCache.set(relPath, mod);
  return mod;
}

async function withDom(fn) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'https://spray.land/'
  });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNavigator = globalThis.navigator;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevSVGElement = globalThis.SVGElement;
  const prevRAF = globalThis.requestAnimationFrame;
  const prevCAF = globalThis.cancelAnimationFrame;

  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', {
    value: dom.window.navigator,
    configurable: true,
    writable: true
  });
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  globalThis.SVGElement = dom.window.SVGElement;
  globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

  const { render, cleanup } = await import('@testing-library/react');
  try {
    return await fn({ dom, render });
  } finally {
    cleanup();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    if (prevNavigator !== undefined) {
      Object.defineProperty(globalThis, 'navigator', {
        value: prevNavigator,
        configurable: true,
        writable: true
      });
    }
    globalThis.HTMLElement = prevHTMLElement;
    globalThis.Node = prevNode;
    globalThis.SVGElement = prevSVGElement;
    globalThis.requestAnimationFrame = prevRAF;
    globalThis.cancelAnimationFrame = prevCAF;
    dom.window.close();
  }
}

describe('iOS Safari OOM Crash Prevention, Stuck Land Loader Fix & Calibration Unblock', () => {
  test('1. mobileGpuBudget detects iOS WebKit and enforces strict VRAM-safe DPR, shadow, and custom-GLB budgets', () => {
    const iosNav = {
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5
    };
    const ipadDesktopNav = {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5
    };
    const desktopNav = {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0',
      platform: 'Win32',
      maxTouchPoints: 0
    };

    assert.equal(isIosMobileWebKit(iosNav), true);
    assert.equal(isIosMobileWebKit(ipadDesktopNav), true);
    assert.equal(isIosMobileWebKit(desktopNav), false);
    assert.equal(isConstrainedMobileGpu(iosNav, { innerWidth: 393 }), true);
    assert.equal(isConstrainedMobileGpu(desktopNav, { innerWidth: 1440 }), false);

    // iPhone 3x DPR must cap WebGL pixelRatio at 1.5, disable MSAA, use 512 shadows, and avoid preserveDrawingBuffer
    const iosArBudget = resolveWebGlRendererBudget({
      role: 'ar-viewport',
      isIos: true,
      isMobile: true,
      devicePixelRatio: 3
    });
    assert.equal(iosArBudget.pixelRatio, 1.5);
    assert.equal(iosArBudget.antialias, false);
    assert.equal(iosArBudget.preserveDrawingBuffer, false);
    assert.equal(iosArBudget.shadowMapSize, 512);

    // SculptureViewer3D must NEVER render at 3x or 4x DPR (old bug capped at 4) and forces context release on mobile unmount
    const iosViewerBudget = resolveWebGlRendererBudget({
      role: 'sculpture-viewer',
      isIos: true,
      isMobile: true,
      devicePixelRatio: 3
    });
    assert.equal(iosViewerBudget.pixelRatio, 1.5);
    assert.equal(iosViewerBudget.shadowMapSize, 512);
    assert.equal(iosViewerBudget.forceContextLossOnUnmount, true);

    const desktopViewerBudget = resolveWebGlRendererBudget({
      role: 'sculpture-viewer',
      isIos: false,
      isMobile: false,
      devicePixelRatio: 3
    });
    assert.equal(desktopViewerBudget.pixelRatio, 2);
    assert.equal(desktopViewerBudget.shadowMapSize, 1024);

    // Mobile AR custom-3D GLB model cap prevents 20 nearby 80k-tri monuments from exhausting iOS Jetsam memory
    const iosModelBudget = resolveMobileArCustomModelBudget({
      isIos: true,
      isMobile: true,
      vehicleArMode: false
    });
    assert.equal(iosModelBudget.maxActiveCustomModels, 6);
    assert.equal(iosModelBudget.disposeCustomModelsOnPublish, true);
    assert.ok(iosModelBudget.maxShadowCastVertices <= 10000);

    // Priority selection always preserves selected-land models first, then inside-land, then nearest
    const densePlaza = Array.from({ length: 14 }, (_, idx) => ({
      id: `sc-${idx}`,
      isOnSelectedLand: idx === 12 || idx === 13,
      isOnInsideLand: idx === 10,
      distanceMeters: 5 + idx * 6
    }));
    const allowed = selectActiveCustomModelIds(densePlaza, 6);
    assert.equal(allowed.size, 6);
    assert.equal(allowed.has('sc-12'), true, 'Selected land model #1 must always stay loaded');
    assert.equal(allowed.has('sc-13'), true, 'Selected land model #2 must always stay loaded');
    assert.equal(allowed.has('sc-10'), true, 'Inside-land model must be prioritized');
    assert.equal(allowed.has('sc-0'), true, 'Closest nearby model must fill remaining budget');
    assert.equal(allowed.has('sc-11'), false, 'Farthest non-selected models must be evicted to protect VRAM');

    // Publish modal on mobile avoids mounting a second simultaneous WebGL context over ARViewportCanvas
    assert.equal(
      shouldAvoidSecondWebGlInPublishModal({
        isMobile: true,
        isIos: true,
        hasIsolatedSnapshot: true,
        hasVoxels: true
      }),
      true
    );
    assert.equal(
      shouldAvoidSecondWebGlInPublishModal({
        isMobile: false,
        isIos: false,
        hasIsolatedSnapshot: true,
        hasVoxels: true
      }),
      false
    );
  });

  test('2. resolveSelectedLandLoadStatus resolves stuck "Loading land art..." race when GLBs are already cached', () => {
    assert.equal(SELECTED_LAND_LOAD_MAX_MS, 8000);
    assert.equal(
      resolveSelectedLandLoadStatus({ arSelectedLandId: '', apiDone: true, sculptures: [] }),
      'idle'
    );
    assert.equal(
      resolveSelectedLandLoadStatus({
        arSelectedLandId: 'GLAND-9R1652RR',
        apiDone: false,
        sculptures: []
      }),
      'loading'
    );

    const eyeballSculptures = [
      { id: 'sc-pumpkin', modelType: 'custom-3d', customModel: { format: 'glb' } },
      { id: 'sc-sebuh', modelType: 'custom-3d', customModel: { format: 'glb' } }
    ];
    // One GLB still downloading -> stays loading
    const partialEntries = new Map([
      ['sc-pumpkin', { loaded: true, isCustom3d: true }],
      ['sc-sebuh', { loaded: false, isCustom3d: true }]
    ]);
    assert.equal(
      resolveSelectedLandLoadStatus({
        arSelectedLandId: 'GLAND-9R1652RR',
        apiDone: true,
        sculptures: eyeballSculptures,
        loadedEntriesMap: partialEntries
      }),
      'loading'
    );

    // Both GLBs ALREADY loaded before getLandDetail returned -> MUST immediately transition to 'ready'!
    const alreadyLoadedEntries = new Map([
      ['sc-pumpkin', { loaded: true, isCustom3d: true }],
      ['sc-sebuh', { loaded: true, isCustom3d: true }]
    ]);
    assert.equal(
      resolveSelectedLandLoadStatus({
        arSelectedLandId: 'GLAND-9R1652RR',
        apiDone: true,
        sculptures: eyeballSculptures,
        loadedEntriesMap: alreadyLoadedEntries
      }),
      'ready',
      'Already-loaded custom GLBs must never trap "Loading land art..." permanently'
    );

    // Voxel-only land -> immediately ready once API resolves
    assert.equal(
      resolveSelectedLandLoadStatus({
        arSelectedLandId: 'GLAND-VOXEL',
        apiDone: true,
        sculptures: [{ id: 'sc-v1', modelType: 'voxels', voxels: [{ x: 0, y: 0, z: 0 }] }],
        loadedEntriesMap: new Map()
      }),
      'ready'
    );
  });

  test('3. customModelLoader aborts stalled fetches on timeout and falls through to next candidate URL', async () => {
    clearCustomModelBufferCache();
    const prevFetch = globalThis.fetch;
    const requestedUrls = [];
    const fallbackBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 1, 2, 3, 4]).buffer;

    globalThis.fetch = (url, init = {}) => {
      requestedUrls.push(String(url));
      if (requestedUrls.length === 1) {
        // Simulate a permanently hanging 5G primary download that only rejects on AbortSignal
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('Timed out');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true }
          );
        });
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        arrayBuffer: async () => fallbackBytes
      });
    };

    try {
      const ok = await prefetchCustomModelBuffer(
        {
          id: 'sc-timeout-test',
          currentRev: 1,
          customModel: {
            format: 'glb',
            downloadUrl: 'https://slow.example/model.glb',
            proxyUrl: 'https://fast-proxy.example/model.glb'
          }
        },
        (u) => u,
        { timeoutMs: 40 }
      );
      assert.equal(ok, true, 'Timed-out primary URL must fall back cleanly to proxy URL');
      assert.equal(requestedUrls.length, 2);
      assert.equal(requestedUrls[0], 'https://slow.example/model.glb');
      assert.equal(requestedUrls[1], 'https://fast-proxy.example/model.glb');
    } finally {
      globalThis.fetch = prevFetch;
      clearCustomModelBufferCache();
    }
  });

  test('4. Sustained compass interference with active gyro hold OR active draft NEVER drops calibration to lost', () => {
    // 4a. Active CoreMotion / relative gyro hold keeps calibration alive through downtown metal interference
    const stGyro = createCalibrationHealthState();
    const t0 = 10000;
    const res1 = stepCalibrationHealthMonitor(stGyro, {
      nowMs: t0,
      magneticInterference: true,
      gyroHeadingHoldActive: true,
      lastOrientationEventTs: t0 - 20
    });
    const res2 = stepCalibrationHealthMonitor(stGyro, {
      nowMs: t0 + CALIBRATION_MAG_INTERFERENCE_MS + 5000,
      magneticInterference: true,
      gyroHeadingHoldActive: true,
      lastOrientationEventTs: t0 + CALIBRATION_MAG_INTERFERENCE_MS + 4980
    });
    assert.equal(res1.status, 'calibrated');
    assert.equal(res2.status, 'calibrated');
    assert.equal(res2.gyroHoldProtected, true);
    assert.equal(res2.loss, null);

    // 4b. Walking 54 ft while holding an unsaved drawing silently refreshes instead of popping up a blocking Calibration Reset card
    const anchor = { lat: 39.729223, lng: -121.839237, accuracy: 6 };
    const stDraftWalk = createCalibrationHealthState();
    const movedLoc = { lat: 39.72948, lng: -121.839237, accuracy: 6 }; // ~28m away
    stepCalibrationHealthMonitor(stDraftWalk, {
      nowMs: 20000,
      anchorLocation: anchor,
      currentLocation: movedLoc,
      currentLocationTs: 20000,
      lastOrientationEventTs: 19950,
      hasSessionOrbKeyframes: true,
      hasUnsavedDraft: true,
      backgroundWalkCalibration: false
    });
    const walkDraftRes = stepCalibrationHealthMonitor(stDraftWalk, {
      nowMs: 21500,
      anchorLocation: anchor,
      currentLocation: movedLoc,
      currentLocationTs: 21500,
      lastOrientationEventTs: 21450,
      hasSessionOrbKeyframes: true,
      hasUnsavedDraft: true,
      backgroundWalkCalibration: false
    });
    assert.equal(walkDraftRes.status, 'calibrated');
    assert.equal(walkDraftRes.backgroundWalkRefresh, true);
    assert.equal(walkDraftRes.loss, null);

    // 4c. Active unsaved draft also stays protected from compass interference even without gyro hold
    const stDraftMag = createCalibrationHealthState();
    const magDraftRes = stepCalibrationHealthMonitor(stDraftMag, {
      nowMs: 30000 + CALIBRATION_MAG_INTERFERENCE_MS + CALIBRATION_RELOCK_GRACE_MS + 500,
      magneticInterference: true,
      gyroHeadingHoldActive: false,
      hasUnsavedDraft: true,
      lastOrientationEventTs: 30000 + CALIBRATION_MAG_INTERFERENCE_MS + CALIBRATION_RELOCK_GRACE_MS + 480
    });
    assert.equal(magDraftRes.status, 'calibrated');
    assert.equal(magDraftRes.loss, null);

    // 4d. ArOrientationFusion exposes hasGyroHeadingHold() cleanly for iOS compass-fused CoreMotion stream
    const fusion = new ArOrientationFusion();
    assert.equal(fusion.hasGyroHeadingHold(1000), false);
    fusion.updateFromDeviceOrientation(
      { alpha: 45, beta: 85, gamma: 0, webkitCompassHeading: 120, webkitCompassAccuracy: 8 },
      0,
      1000
    );
    assert.equal(fusion.hasGyroHeadingHold(1050), true);
  });

  test('5. PublishSculptureModal avoids second WebGL context on mobile & SceneCoverageWidget offers Finish & Publish Art escape hatch', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );
    const { default: SceneCoverageWidget } = await loadJsxModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );

    await withDom(async ({ render }) => {
      // 5a. Mobile PublishSculptureModal uses zero-WebGL snapshot / voxel SVG (never mounts a second WebGL context!)
      const pubView = render(
        React.createElement(PublishSculptureModal, {
          config: { minVoxels: 1 },
          user: { id: 'u1', username: 'keepitsimp' },
          isMobile: true,
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4' },
            { x: 1, y: 0, z: 0, color: '#ff00aa' }
          ],
          artPreviewUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
          title: 'Pumpkin Tag',
          setTitle: () => {},
          description: '',
          setDescription: () => {},
          cluePrompt: '',
          setCluePrompt: () => {},
          clueAnswer: '',
          setClueAnswer: () => {},
          termsAccepted: true,
          setTermsAccepted: () => {},
          onSubmitPublish: () => {},
          onClose: () => {}
        })
      );
      const previewCard = pubView.getByTestId('publish-isolated-art-preview');
      assert.notEqual(
        previewCard.getAttribute('data-preview-kind'),
        'interactive-3d',
        'Mobile publish modal must NOT mount a second WebGL SculptureViewer3D context over ARViewportCanvas'
      );
      assert.equal(pubView.queryByTestId('publish-art-preview-3d'), null);

      // 5b. SceneCoverageWidget shows primary Finish & Publish Art CTA whenever user has unsaved art during calibration loss
      let publishTriggered = 0;
      const calView = render(
        React.createElement(SceneCoverageWidget, {
          sceneScan: { scannedCount: 2, targetCount: 7, coveragePct: 28, optimal: false },
          orbStatus: { keyframes: 1 },
          scanBoxCollapsed: false,
          onToggleCollapse: () => {},
          dockOpen: false,
          mode: 'draw',
          calibrationState: 'lost',
          calibrationLoss: {
            code: 'camera_lost',
            title: 'Camera Interrupted',
            summary: 'Your camera feed paused.'
          },
          voxelCount: 14,
          hasUnsavedArt: true,
          onFinishAndPublish: () => {
            publishTriggered += 1;
          },
          onRestartMapping: () => {}
        })
      );
      const finishBtn = calView.getByTestId('calibration-finish-publish-btn');
      assert.ok(finishBtn, 'Calibration lost banner must give artists a Finish & Publish Art escape hatch');
      finishBtn.click();
      assert.equal(publishTriggered, 1);
    });
  });

  test('6. Source wiring audit: MobileStudio, useARPreview, ARViewportCanvas, SculptureViewer3D, and customModelLoader connect all safeguards', () => {
    const mobileSrc = readRepo('client/src/components/MobileStudio.jsx');
    const arPreviewSrc = readRepo('client/src/hooks/useARPreview.js');
    const viewportSrc = readRepo('client/src/components/studio/ARViewportCanvas.jsx');
    const viewerSrc = readRepo('client/src/components/SculptureViewer3D.jsx');
    const loaderSrc = readRepo('client/src/utils/customModelLoader.js');
    const polSrc = readRepo('client/src/hooks/useProofOfLocation.js');

    // MobileStudio: flushes local draft before publish, never blocks publishing existing art on !cov.optimal,
    // wires Finish & Publish to SceneCoverageWidget, and prevents modal stacking with ARLandGuidanceOverlay
    assert.match(mobileSrc, /if\s*\(!cov\.optimal\s*&&\s*!hasAnyArt\)/);
    assert.match(mobileSrc, /drafts\.flushLocalDraftNow\?\.\(\)/);
    assert.match(mobileSrc, /onFinishAndPublish=\{\(\)\s*=>\s*\{/);
    assert.match(mobileSrc, /!isTransformMode\s*&&\s*\(Boolean\(pol\.mappingRestartPrompt/);

    // useARPreview: fixes stuck loader race + 8s safety timeout + mobile GLB cap + publish GLB disposal
    assert.match(arPreviewSrc, /resolveSelectedLandLoadStatus\(/);
    assert.match(arPreviewSrc, /SELECTED_LAND_LOAD_MAX_MS/);
    assert.match(arPreviewSrc, /selectedLandApiDoneTick/);
    assert.match(arPreviewSrc, /selectActiveCustomModelIds\(/);
    assert.match(arPreviewSrc, /disposeCustomModelsOnPublish/);

    // ARViewportCanvas & SculptureViewer3D: use mobileGpuBudget instead of uncapped 4x DPR
    assert.match(viewportSrc, /resolveWebGlRendererBudget\(\{\s*role:\s*'ar-viewport'\s*\}\)/);
    assert.match(viewerSrc, /resolveWebGlRendererBudget\(\{\s*role:\s*'sculpture-viewer'\s*\}\)/);
    assert.doesNotMatch(viewerSrc, /Math\.min\(window\.devicePixelRatio\s*\|\|\s*1,\s*4\)/);
    assert.match(viewerSrc, /forceContextLoss\?\.\(\)/);

    // customModelLoader: releases KTX2 probe context via WEBGL_lose_context and enforces fetch timeout
    assert.match(loaderSrc, /getExtension\('WEBGL_lose_context'\)\?\.loseContext\?\.\(\)/);
    assert.match(loaderSrc, /MODEL_FETCH_TIMEOUT_MS/);

    // useProofOfLocation: passes gyroHeadingHoldActive and hasUnsavedDraft to stepCalibrationHealthMonitor
    assert.match(polSrc, /gyroHeadingHoldActive:\s*Boolean\(/);
    assert.match(polSrc, /hasUnsavedDraft,/);
  });
});
