import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  PENDING_CHAT_AFTER_CALIBRATION_TTL_MS,
  buildPendingChatAfterCalibration,
  isChatCalibrationResolutionAction,
  markPendingChatCalibrationProgress,
  resolvePendingChatLaunchTarget,
  shouldForwardPendingChatAfterCalibration
} from '../client/src/utils/pendingChatAfterCalibration.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Pending chat after calibration state helpers', () => {
  const sampleLand = {
    parcelId: 'GLAND-TWINPALM',
    customName: 'Twin Palms',
    displayName: 'Twin Palms',
    centerLat: 39.7285,
    centerLng: -121.8375,
    isInside: true,
    edgeDistanceMeters: 0,
    sculptures: [{ id: 'sc-1', parcelId: 'GLAND-TWINPALM', title: 'Spiral', lat: 39.7285, lng: -121.8375 }]
  };

  test('identifies chat calibration resolution actions and ignores non-chat sensor actions', () => {
    assert.equal(
      isChatCalibrationResolutionAction({
        actionType: 'enable_camera',
        parcelId: 'GLAND-TWINPALM',
        land: sampleLand,
        returnToChat: true,
        source: 'chat'
      }),
      true
    );
    assert.equal(
      isChatCalibrationResolutionAction({
        actionType: 'open_calibration',
        parcelId: 'GLAND-TWINPALM',
        chatTarget: sampleLand.sculptures[0],
        returnToChat: true
      }),
      true
    );
    // Drawing / non-chat camera or calibration actions must NOT hijack into chat
    assert.equal(
      isChatCalibrationResolutionAction({
        actionType: 'enable_camera',
        parcelId: 'GLAND-TWINPALM'
      }),
      false
    );
    assert.equal(
      isChatCalibrationResolutionAction({
        actionType: 'open_calibration'
      }),
      false
    );
    assert.equal(
      isChatCalibrationResolutionAction({
        actionType: 'get_directions',
        parcelId: 'GLAND-TWINPALM',
        returnToChat: true
      }),
      false
    );
  });

  test('waits through camera, GPS, and calibration, then forwards immediately once calibrated', () => {
    const t0 = 1_700_000_000_000;
    const pending = buildPendingChatAfterCalibration(
      {
        actionType: 'enable_camera',
        parcelId: 'GLAND-TWINPALM',
        land: sampleLand,
        returnToChat: true
      },
      { currentlyCalibrated: false, requireCalibration: true, nowMs: t0 }
    );

    assert.ok(pending);
    assert.equal(pending.parcelId, 'GLAND-TWINPALM');
    assert.equal(pending.displayName, 'Twin Palms');
    assert.equal(pending.sawUncalibrated, true);

    assert.equal(
      shouldForwardPendingChatAfterCalibration(pending, {
        calibrationReady: false,
        calibrationState: 'calibrating',
        cameraReady: false,
        hasLocation: true,
        nowMs: t0 + 1000
      }).reason,
      'waiting_camera'
    );

    assert.equal(
      shouldForwardPendingChatAfterCalibration(pending, {
        calibrationReady: false,
        calibrationState: 'calibrating',
        cameraReady: true,
        hasLocation: false,
        nowMs: t0 + 2000
      }).reason,
      'waiting_location'
    );

    assert.equal(
      shouldForwardPendingChatAfterCalibration(pending, {
        calibrationReady: false,
        calibrationState: 'calibrating',
        cameraReady: true,
        hasLocation: true,
        nowMs: t0 + 3000
      }).reason,
      'waiting_calibration'
    );

    assert.equal(
      shouldForwardPendingChatAfterCalibration(pending, {
        calibrationReady: true,
        calibrationState: 'calibrated',
        cameraReady: true,
        hasLocation: true,
        hasBlockingOverlay: true,
        nowMs: t0 + 4000
      }).reason,
      'overlay_open'
    );

    const ready = shouldForwardPendingChatAfterCalibration(pending, {
      calibrationReady: true,
      calibrationState: 'calibrated',
      cameraReady: true,
      hasLocation: true,
      hasBlockingOverlay: false,
      nowMs: t0 + 5000
    });
    assert.deepEqual(ready, { action: 'forward', reason: 'ready' });

    // Also works in WebXR 6-DoF mode when standard cameraReady is false
    const webxrReady = shouldForwardPendingChatAfterCalibration(pending, {
      calibrationReady: true,
      calibrationState: 'calibrated',
      cameraReady: false,
      webxrActive: true,
      hasLocation: true,
      nowMs: t0 + 6000
    });
    assert.deepEqual(webxrReady, { action: 'forward', reason: 'ready' });

    // Expires cleanly after TTL
    const expired = shouldForwardPendingChatAfterCalibration(pending, {
      calibrationReady: true,
      calibrationState: 'calibrated',
      cameraReady: true,
      hasLocation: true,
      nowMs: t0 + PENDING_CHAT_AFTER_CALIBRATION_TTL_MS + 1000
    });
    assert.deepEqual(expired, { action: 'expire', reason: 'expired' });
  });

  test('requireFreshCalibration waits for recalibration to start and finish before forwarding back to chat', () => {
    const t0 = 1_700_000_000_000;
    const pending = buildPendingChatAfterCalibration(
      {
        actionType: 'open_calibration',
        parcelId: 'GLAND-TWINPALM',
        chatTarget: sampleLand.sculptures[0],
        returnToChat: true
      },
      { currentlyCalibrated: true, requireCalibration: true, requireFreshCalibration: true, nowMs: t0 }
    );

    assert.equal(pending.sawUncalibrated, false);
    assert.equal(
      shouldForwardPendingChatAfterCalibration(pending, {
        calibrationReady: true,
        calibrationState: 'calibrated',
        cameraReady: true,
        hasLocation: true,
        nowMs: t0 + 100
      }).reason,
      'waiting_recalibration_start'
    );

    const duringCal = markPendingChatCalibrationProgress(pending, {
      calibrationReady: false,
      calibrationState: 'calibrating'
    });
    assert.equal(duringCal.sawUncalibrated, true);
    assert.equal(
      shouldForwardPendingChatAfterCalibration(duringCal, {
        calibrationReady: false,
        calibrationState: 'calibrating',
        cameraReady: true,
        hasLocation: true,
        nowMs: t0 + 500
      }).reason,
      'waiting_calibration'
    );

    const done = shouldForwardPendingChatAfterCalibration(duringCal, {
      calibrationReady: true,
      calibrationState: 'calibrated',
      cameraReady: true,
      hasLocation: true,
      nowMs: t0 + 2500
    });
    assert.deepEqual(done, { action: 'forward', reason: 'ready' });
  });

  test('resolvePendingChatLaunchTarget prefers freshest land proximity while preserving chat target', () => {
    const pending = buildPendingChatAfterCalibration({
      actionType: 'enable_camera',
      parcelId: 'GLAND-TWINPALM',
      land: { ...sampleLand, edgeDistanceMeters: 24, isInside: false },
      returnToChat: true
    });
    const freshLand = {
      ...sampleLand,
      edgeDistanceMeters: 0,
      isInside: true,
      chatAccessMode: 'open'
    };
    const resolved = resolvePendingChatLaunchTarget(pending, {
      immediateCameraLands: [freshLand]
    });
    assert.equal(resolved.parcelId, 'GLAND-TWINPALM');
    assert.equal(resolved.land.isInside, true);
    assert.equal(resolved.land.edgeDistanceMeters, 0);
    assert.equal(resolved.chatTarget.id, 'sc-1');
    assert.equal(resolved.displayName, 'Twin Palms');
  });
});

describe('UI calibration-to-chat propagation and automatic post-calibration redirect', () => {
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

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.calibrate-chat-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('SceneCoverageWidget shows pending chat redirect notice while calibrating and supports Cancel', async () => {
    const { default: SceneCoverageWidget } = await loadJsxModule(
      'client/src/components/studio/SceneCoverageWidget.jsx'
    );
    let cancelled = 0;
    const view = RTL.render(
      React.createElement(SceneCoverageWidget, {
        sceneScan: { scannedCount: 2, targetCount: 7, coveragePct: 28, optimal: false },
        orbStatus: { keyframes: 1, engine: 'Gyro+ORB' },
        calibrationState: 'calibrating',
        cameraReady: true,
        pendingChatLabel: 'Twin Palms',
        onCancelPendingChat: () => {
          cancelled += 1;
        }
      })
    );

    const note = view.getByTestId('calibration-pending-chat-note');
    assert.ok(note.textContent.includes('Twin Palms'));
    assert.ok(note.textContent.includes('Chat automatically once calibrated'));
    assert.ok(!/Land Chat/i.test(note.textContent));

    RTL.fireEvent.click(view.getByTestId('calibration-cancel-pending-chat-btn'));
    assert.equal(cancelled, 1);
    cleanup();
  });

  test('PlotVisitView locked chat CTA dispatches returnToChat calibration action and auto-forwards after calibration', async () => {
    const { default: PlotVisitView } = await loadJsxModule(
      'client/src/components/PlotVisitView.jsx'
    );
    const { subscribeErrorResolveAction } = await import(
      '../client/src/utils/errorResolution.js'
    );

    const dispatched = [];
    const unsub = subscribeErrorResolveAction((action) => dispatched.push(action));
    try {
      let viewInArCalls = 0;
      const parcel = {
        parcelId: 'GLAND-TWINPALM',
        customName: 'Twin Palms',
        centerLat: 39.7285,
        centerLng: -121.8375,
        chatAccessMode: 'open',
        volume: {
          centerLat: 39.7285,
          centerLng: -121.8375,
          widthMeters: 20,
          depthMeters: 20,
          heightMeters: 18
        }
      };
      const sculptures = [
        {
          id: 'sc-twin-1',
          parcelId: 'GLAND-TWINPALM',
          title: 'Palm Arch',
          lat: 39.7285,
          lng: -121.8375,
          voxelCount: 12
        }
      ];

      const view = RTL.render(
        React.createElement(PlotVisitView, {
          variant: 'mobile',
          parcel,
          sculptures,
          user: { id: 'u-1', username: 'artist' },
          userLocation: { lat: 39.7285, lng: -121.8375 },
          cameraReady: false,
          onViewInAR: () => {
            viewInArCalls += 1;
          },
          onOpenLandChat: () => {},
          onClose: () => {}
        })
      );

      // Expand details to inspect locked Chat info button and click Enable AR Camera
      RTL.fireEvent.click(view.getByTestId('plot-details-toggle'));
      const infoBtn = view.getByTestId('plot-land-chat-lock-info').querySelector('.info-tip-btn');
      RTL.fireEvent.click(infoBtn);
      RTL.fireEvent.click(view.getByTestId('plot-land-chat-resolve-btn'));

      assert.equal(viewInArCalls, 0, 'Must route to calibration-to-chat rather than view-only AR');
      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].actionType, 'enable_camera');
      assert.equal(dispatched[0].returnToChat, true);
      assert.equal(dispatched[0].source, 'chat');
      assert.equal(dispatched[0].parcelId, 'GLAND-TWINPALM');
      assert.equal(dispatched[0].chatTarget?.id, 'sc-twin-1');

      // Feed the dispatched action into the post-calibration queue and verify it forwards immediately once calibrated
      const pending = buildPendingChatAfterCalibration(dispatched[0], {
        currentlyCalibrated: false,
        requireCalibration: true
      });
      assert.equal(
        shouldForwardPendingChatAfterCalibration(pending, {
          calibrationReady: false,
          calibrationState: 'calibrating',
          cameraReady: true,
          hasLocation: true
        }).action,
        'wait'
      );
      assert.equal(
        shouldForwardPendingChatAfterCalibration(pending, {
          calibrationReady: true,
          calibrationState: 'calibrated',
          cameraReady: true,
          hasLocation: true
        }).action,
        'forward'
      );
      const target = resolvePendingChatLaunchTarget(pending);
      assert.equal(target.parcelId, 'GLAND-TWINPALM');
      assert.equal(target.chatTarget?.id, 'sc-twin-1');
    } finally {
      unsub();
      cleanup();
    }
  });

  test('ARLandInspectorPanel locked chat CTA includes returnToChat & chatTarget', async () => {
    const { default: ARLandInspectorPanel } = await loadJsxModule(
      'client/src/components/studio/ARLandInspectorPanel.jsx'
    );
    const { subscribeErrorResolveAction } = await import(
      '../client/src/utils/errorResolution.js'
    );

    const dispatched = [];
    const unsub = subscribeErrorResolveAction((action) => dispatched.push(action));
    try {
      const view = RTL.render(
        React.createElement(ARLandInspectorPanel, {
          land: {
            parcelId: 'GLAND-SUNSET01',
            customName: 'Sunset Deck',
            displayName: 'Sunset Deck',
            isInside: true,
            edgeDistanceMeters: 0,
            chatAccessMode: 'open',
            sculptures: [{ id: 'sc-sun-1', parcelId: 'GLAND-SUNSET01', title: 'Sun Totem' }]
          },
          isDesktop: false,
          isSignedIn: true,
          userId: 'u-1',
          cameraReady: false,
          hasLocation: true,
          onOpenLandChat: () => {}
        })
      );

      const infoBtn = view.getByTestId('ar-land-chat-lock-info').querySelector('.info-tip-btn');
      RTL.fireEvent.click(infoBtn);
      RTL.fireEvent.click(view.getByTestId('ar-land-chat-resolve-btn'));

      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].actionType, 'enable_camera');
      assert.equal(dispatched[0].returnToChat, true);
      assert.equal(dispatched[0].source, 'chat');
      assert.equal(dispatched[0].parcelId, 'GLAND-SUNSET01');
      assert.equal(dispatched[0].chatTarget?.id, 'sc-sun-1');
    } finally {
      unsub();
      cleanup();
    }
  });

  test('StudioHudTopBar locked chat CTA dispatches returnToChat, land, and chatTarget', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );
    const { subscribeErrorResolveAction } = await import(
      '../client/src/utils/errorResolution.js'
    );

    const dispatched = [];
    const unsub = subscribeErrorResolveAction((action) => dispatched.push(action));
    try {
      const view = RTL.render(
        React.createElement(StudioHudTopBar, {
          user: { id: 'u-1', username: 'artist' },
          mode: 'preview',
          location: { lat: 39.7285, lng: -121.8375, accuracy: 8 },
          cameraReady: false,
          webxrActive: false,
          nearbyCameraLand: {
            parcelId: 'GLAND-HUDCHAT1',
            customName: 'Neon Plaza',
            displayName: 'Neon Plaza',
            isInside: true,
            edgeDistanceMeters: 0,
            chatAccessMode: 'open',
            sculptures: [{ id: 'sc-hud-1', parcelId: 'GLAND-HUDCHAT1', title: 'Neon Arch' }]
          },
          originStatus: { originBlocked: false },
          onOpenLandChat: () => {},
          onOpenCameraSelectedChat: () => {}
        })
      );

      const infoBtn = view
        .getByTestId('ar-select-land-chat-lock-info')
        .querySelector('.info-tip-btn');
      RTL.fireEvent.click(infoBtn);
      RTL.fireEvent.click(view.getByTestId('ar-select-land-chat-resolve-btn'));

      assert.equal(dispatched.length, 1);
      assert.equal(dispatched[0].actionType, 'enable_camera');
      assert.equal(dispatched[0].returnToChat, true);
      assert.equal(dispatched[0].source, 'chat');
      assert.equal(dispatched[0].parcelId, 'GLAND-HUDCHAT1');
      assert.equal(dispatched[0].chatTarget?.id, 'sc-hud-1');
    } finally {
      unsub();
      cleanup();
    }
  });

  test('MobileStudio source wires post-calibration auto-forward and suppresses pre-cal prompts while chat is pending', () => {
    const studioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(studioSrc, /pendingChatAfterCalibration/);
    assert.match(studioSrc, /isChatCalibrationResolutionAction/);
    assert.match(studioSrc, /shouldForwardPendingChatAfterCalibration/);
    assert.match(studioSrc, /resolvePendingChatLaunchTarget/);
    assert.match(studioSrc, /!pendingChatAfterCalibration &&\s*shouldShowWebXrPreCalibrationPrompt/);
    assert.match(studioSrc, /pendingChatLabel=\{pendingChatAfterCalibration\?\.displayName \|\| ''\}/);
  });
});
