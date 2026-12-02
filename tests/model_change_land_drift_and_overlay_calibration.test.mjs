import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Model Change Metadata Reset, Moving/Outside-Land Placement Prompt + Dashed Return Arrows, and Background Calibration Behind Screen-Covering Views', () => {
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
      loader: { '.svg': 'dataurl' },
      define: { 'import.meta.env': '{}' },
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
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-model-drift-cal-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.MutationObserver = dom.window.MutationObserver;
    globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    if (!globalThis.navigator) {
      Object.defineProperty(globalThis, 'navigator', {
        value: dom.window.navigator,
        configurable: true
      });
    }
    globalThis.localStorage = dom.window.localStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. Changing a 3D model clears stale description and refreshes title with the new model title', async () => {
    const { resolveNextModelFormMetadata } = await loadJsxModule(
      'client/src/utils/placementLandDrift.js'
    );

    // Switching from "Cactus Tall" (with custom description) to "Crystal2"
    const switched = resolveNextModelFormMetadata({
      prevModel: { id: 'cat-cactus', modelUrl: 'https://cdn/cactus.glb', title: 'Cactus Tall' },
      nextModel: { id: 'cat-crystal2', modelUrl: 'https://cdn/crystal2.glb', title: 'Crystal2' },
      currentTitle: 'Cactus Tall',
      currentDescription: "It's so cute I made this here"
    });
    assert.equal(switched.changed, true);
    assert.equal(switched.title, 'Crystal2', 'Title must refresh to the newly selected model title');
    assert.equal(switched.description, '', 'Description must clear when changing models');

    // First model placement after stale draft text also refreshes title & clears old description
    const firstFresh = resolveNextModelFormMetadata({
      prevModel: null,
      nextModel: { id: 'cat-crystal2', modelUrl: 'https://cdn/crystal2.glb', title: 'Crystal2' },
      currentTitle: 'Old Stale Title',
      currentDescription: 'Old stale desc'
    });
    assert.equal(firstFresh.changed, true);
    assert.equal(firstFresh.title, 'Crystal2');
    assert.equal(firstFresh.description, '');

    // Removing model clears both title and description
    const cleared = resolveNextModelFormMetadata({
      prevModel: { id: 'cat-crystal2', modelUrl: 'https://cdn/crystal2.glb', title: 'Crystal2' },
      nextModel: null,
      currentTitle: 'Crystal2',
      currentDescription: 'Some desc'
    });
    assert.equal(cleared.changed, true);
    assert.equal(cleared.title, '');
    assert.equal(cleared.description, '');

    // Re-confirming the exact same model preserves user edits
    const sameModel = resolveNextModelFormMetadata({
      prevModel: { id: 'cat-crystal2', modelUrl: 'https://cdn/crystal2.glb', title: 'Crystal2' },
      nextModel: { id: 'cat-crystal2', modelUrl: 'https://cdn/crystal2.glb', title: 'Crystal2' },
      currentTitle: 'My Pink Crystal',
      currentDescription: 'Custom description'
    });
    assert.equal(sameModel.changed, false);
    assert.equal(sameModel.title, 'My Pink Crystal');
    assert.equal(sameModel.description, 'Custom description');

    // Verify MobileStudio and AddLandItemModal wire metadata reset cleanly
    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(mobileSrc, /resolveNextModelFormMetadata\(/);
    assert.match(mobileSrc, /setDescription\(nextFormMeta\.description\)/);
    assert.match(mobileSrc, /setTitle\(nextFormMeta\.title\)/);
  });

  test('2. evaluateInitialLandDeparture detects moving/drifting away from initial Land and computeCompassReturnGuidance guides back accurately', async () => {
    const {
      evaluateInitialLandDeparture,
      computeCompassReturnGuidance
    } = await loadJsxModule('client/src/utils/placementLandDrift.js');

    const initialLand = {
      parcelId: 'GLAND-1ST',
      displayName: '1ST STREET PARTY',
      centerLat: 34.05,
      centerLng: -118.24
    };

    // Standing inside initial land -> not departed
    const inside = evaluateInitialLandDeparture({
      initialLand,
      currentInsideLand: initialLand,
      location: { lat: 34.05, lng: -118.24 },
      hasActiveArt: true
    });
    assert.equal(inside.departed, false);
    assert.equal(inside.returnedToInitialLand, true);

    // User walks ~25m East (or land floats away) -> departed!
    const movedLoc = { lat: 34.05, lng: -118.2397 };
    const departed = evaluateInitialLandDeparture({
      initialLand,
      currentInsideLand: null,
      location: movedLoc,
      hasActiveArt: true
    });
    assert.equal(departed.departed, true);
    assert.equal(departed.landName, '1ST STREET PARTY');
    assert.ok(departed.distanceMeters > 15 && departed.distanceMeters < 40);

    // Once user confirms "Yes, Place Outside" -> departed clears
    const approved = evaluateInitialLandDeparture({
      initialLand,
      currentInsideLand: null,
      location: movedLoc,
      hasActiveArt: true,
      outsideLandApprovedParcelId: 'GLAND-1ST'
    });
    assert.equal(approved.departed, false);

    // Compass return guidance when user is East of land facing North (0°): land is West (270° -> left)
    const leftGuide = computeCompassReturnGuidance({
      targetLand: initialLand,
      location: movedLoc,
      trueHeadingDeg: 0
    });
    assert.equal(leftGuide.inView, false);
    assert.equal(leftGuide.edge, 'left');
    assert.ok(leftGuide.instruction.includes('1ST STREET PARTY'));

    // Facing West (270°) straight at the land -> walk forward!
    const forwardGuide = computeCompassReturnGuidance({
      targetLand: initialLand,
      location: movedLoc,
      trueHeadingDeg: 270
    });
    assert.equal(forwardGuide.inView, true);
    assert.match(forwardGuide.instruction, /Walk straight toward 1ST STREET PARTY/i);
  });

  test('3. OutsideLandConfirmBanner asks with "i" (making your own land); Yes allows outside & No shows dashed return arrows', async () => {
    const { default: OutsideLandConfirmBanner } = await loadJsxModule(
      'client/src/components/studio/OutsideLandConfirmBanner.jsx'
    );
    const { default: ARLandGuidanceOverlay } = await loadJsxModule(
      'client/src/components/studio/ARLandGuidanceOverlay.jsx'
    );
    const { default: ToolCarouselBar } = await loadJsxModule(
      'client/src/components/studio/ToolCarouselBar.jsx'
    );

    let confirmedOutside = 0;
    let guidedBack = 0;
    const bannerView = RTL.render(
      React.createElement(OutsideLandConfirmBanner, {
        landName: 'Twin Palms',
        distanceMeters: 12,
        isCatalogModel: true,
        unitSystem: 'imperial',
        onConfirmOutside: () => {
          confirmedOutside += 1;
        },
        onGuideBackToLand: () => {
          guidedBack += 1;
        }
      })
    );

    const banner = bannerView.getByTestId('outside-land-confirm-banner');
    assert.ok(banner.textContent.includes('Twin Palms'));
    assert.ok(banner.textContent.includes('outside'));

    // Click the "i" InfoTip to confirm it explains creating your own land
    const infoBtn = banner.querySelector('button[aria-label="Info: Creating Your Own Land"]');
    assert.ok(infoBtn, 'Expected "i" InfoTip explaining new land creation');
    RTL.fireEvent.click(infoBtn);
    const infoBody = bannerView.getByTestId('outside-land-info-body');
    assert.match(infoBody.textContent, /making your own new Land/i);

    RTL.fireEvent.click(bannerView.getByTestId('outside-land-yes-btn'));
    RTL.fireEvent.click(bannerView.getByTestId('outside-land-no-btn'));
    assert.equal(confirmedOutside, 1);
    assert.equal(guidedBack, 1);
    cleanup();

    // When user responds No -> dashed directional arrows guide them back to the land (off-screen)
    let switchedOutside = 0;
    const dashedOffView = RTL.render(
      React.createElement(ARLandGuidanceOverlay, {
        land: { parcelId: 'GLAND-TP', displayName: 'Twin Palms', isInside: false, outOfArRange: true },
        guidance: {
          parcelId: 'GLAND-TP',
          displayName: 'Twin Palms',
          inView: false,
          isInside: false,
          edge: 'right',
          angleDeg: 0,
          turnDegrees: 65,
          distanceMeters: 22,
          instruction: 'Turn right toward Twin Palms'
        },
        variant: 'return-dashed',
        hasBottomInspector: false,
        onPlaceOutsideInstead: () => {
          switchedOutside += 1;
        }
      })
    );
    const dashedArrows = dashedOffView.getByTestId('ar-return-dashed-arrows');
    assert.equal(dashedArrows.getAttribute('data-arrow-style'), 'dashed');
    const dashedLines = dashedArrows.querySelectorAll('line[stroke-dasharray]');
    assert.ok(dashedLines.length >= 3, 'Expected cascading dashed arrow SVGs directing user back');
    RTL.fireEvent.click(dashedOffView.getByTestId('ar-return-place-outside-btn'));
    assert.equal(switchedOutside, 1);
    cleanup();

    // Forward walk dashed arrows when land comes into view in front of user
    const dashedInView = RTL.render(
      React.createElement(ARLandGuidanceOverlay, {
        land: { parcelId: 'GLAND-TP', displayName: 'Twin Palms', isInside: false },
        guidance: {
          parcelId: 'GLAND-TP',
          displayName: 'Twin Palms',
          inView: true,
          isInside: false,
          edge: 'top',
          distanceMeters: 8,
          instruction: 'Walk straight toward Twin Palms'
        },
        variant: 'return-dashed',
        hasBottomInspector: false
      })
    );
    const forwardArrows = dashedInView.getByTestId('ar-return-dashed-arrows');
    assert.equal(forwardArrows.getAttribute('data-direction'), 'top');
    assert.ok(forwardArrows.querySelectorAll('line[stroke-dasharray]').length >= 3);
    assert.ok(forwardArrows.textContent.includes('Walk forward into Twin Palms'));
    cleanup();

    // ToolCarouselBar exposes "📍 Here" button in transform mode so moved users can place model at their new spot
    let recentered = 0;
    const barView = RTL.render(
      React.createElement(ToolCarouselBar, {
        activeKeyTool: 'transform',
        toolAvailability: { transform: { usable: true } },
        canTouch: true,
        swipeDragPx: 0,
        isDraggingKey: false,
        painting: false,
        mode: 'transform',
        dockOpen: false,
        voxelsLength: 0,
        placedCatalogItem: { id: 'cat-crystal2', title: 'Crystal2' },
        onRecenterCatalogHere: () => {
          recentered += 1;
        },
        artTransform: { scale: 1, rotXDeg: 0, rotYDeg: 0, rotZDeg: 0, offsetX: 0, offsetY: 0, offsetZ: 0 },
        onSetArtTransform: () => {},
        onToggleTransformLock: () => {},
        onStepKeyTool: () => {}
      })
    );
    RTL.fireEvent.click(barView.getByTestId('transform-recenter-here-btn'));
    assert.equal(recentered, 1);
    cleanup();
  });

  test('4. Background calibration data continues collecting during screen-covering views leading up to item placement', async () => {
    const {
      shouldCollectOverlayCalibration,
      extractPoseFromSensors
    } = await loadJsxModule('client/src/utils/overlayCalibrationCollector.js');

    // Screen-covering pre-placement views (Map, 3D Model Search, Drafts, Land View) -> COLLECT!
    assert.equal(
      shouldCollectOverlayCalibration({
        hasFullscreenOverlay: true,
        mode: 'draw',
        sensorsDeferred: false,
        documentHidden: false,
        calibrationReady: false,
        sceneOptimal: false,
        orbKeyframeCount: 0,
        cameraFrames: 0
      }),
      true
    );
    assert.equal(
      shouldCollectOverlayCalibration({
        catalogSearchOpen: true,
        mode: 'draw',
        sensorsDeferred: false,
        documentHidden: false,
        calibrationReady: true,
        sceneOptimal: true,
        orbKeyframeCount: 1,
        cameraFrames: 2
      }),
      true
    );

    // Hidden tab, deferred sensors, publish mode, or already fully calibrated -> STOP!
    assert.equal(
      shouldCollectOverlayCalibration({
        hasFullscreenOverlay: true,
        documentHidden: true,
        calibrationReady: false
      }),
      false
    );
    assert.equal(
      shouldCollectOverlayCalibration({
        hasFullscreenOverlay: true,
        mode: 'publish',
        calibrationReady: false
      }),
      false
    );
    assert.equal(
      shouldCollectOverlayCalibration({
        hasFullscreenOverlay: true,
        calibrationReady: true,
        sceneOptimal: true,
        orbKeyframeCount: 3,
        cameraFrames: 12
      }),
      false
    );

    // Pose extraction works purely from sensor fusion or raw DeviceOrientation without WebGL RAF
    const fusedPose = extractPoseFromSensors({
      orientationFusion: {
        initialized: true,
        getCameraQuaternion: (out) => out.setFromEuler(new THREE.Euler(0.15, -0.5, 0, 'YXZ'))
      }
    });
    assert.equal(fusedPose.poseSource, 'fused');
    assert.ok(Number.isFinite(fusedPose.yawDeg) && Number.isFinite(fusedPose.pitchDeg));

    const gyroPose = extractPoseFromSensors({
      rawOrientation: { alpha: 120, beta: 75, gamma: 2 }
    });
    assert.equal(gyroPose.poseSource, 'gyro');
    assert.ok(Number.isFinite(gyroPose.yawDeg) && Number.isFinite(gyroPose.pitchDeg));

    // Verify full pipeline wiring across MobileStudio, useProofOfLocation & ARViewportCanvas
    const mobileSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    const polHookSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/useProofOfLocation.js'),
      'utf8'
    );
    const viewportSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.match(mobileSrc, /overlayCalibrationActiveRef\.current = shouldCollectOverlayCalibration\(/);
    assert.match(polHookSrc, /const overlayCalId = setInterval\(/);
    assert.match(polHookSrc, /extractPoseFromSensors\(/);
    assert.match(viewportSrc, /if \(shouldSealXrOpaque\)[\s\S]*?overlayCalibrationActiveRef\?\.current/);
  });
});
