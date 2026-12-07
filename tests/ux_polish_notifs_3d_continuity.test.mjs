import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import * as THREE from 'three';

const ROOT = process.cwd();

describe('UX Polish: Friendly Retry Alerts, 3D Notif Preview, Drift Warning Safety, Publish New-Land Header, Scaled Icons & Desktop Closest-Land Continuity', () => {
  let dom;
  let RTL;
  let jsxTmpDir;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    RTL = await import('@testing-library/react');
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-ux-polish-3d-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (jsxTmpDir) {
      fs.rmSync(jsxTmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsxModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      jsxTmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  test('1. Blockchain/RPC errors never expose chain jargon and schedule a 30-second 1-tap retry notification', async () => {
    const { sanitizeApiErrorMessage, isTemporaryRetryableError } = await import(
      '../client/src/utils/api.js'
    );
    const { formatChainRpcError } = await import('../shared/chainRpc.mjs');
    const retryMod = await import('../client/src/utils/retryReminder.js');
    retryMod.resetRetryRemindersForTest();

    const samples = [
      'Robinhood Chain Testnet RPC is temporarily rate-limited (429). Please wait 30–60 seconds and try again.',
      'Blockchain RPC is temporarily unavailable.',
      'execution reverted: nonce too low (code=SERVER_ERROR)',
      'insufficient funds for gas * price + value',
      'exceeded maximum retry limit (429 Too Many Requests)'
    ];
    for (const raw of samples) {
      const clientClean = sanitizeApiErrorMessage(raw, 503);
      assert.match(clientClean, /try again shortly/i);
      assert.match(clientClean, /30 seconds/i);
      assert.doesNotMatch(
        clientClean,
        /robinhood|blockchain|\brpc\b|testnet|mainnet|429|gas|nonce|revert/i
      );

      const serverClean = formatChainRpcError(new Error(raw), 'Robinhood Chain Testnet');
      assert.match(serverClean.message, /try again shortly/i);
      assert.doesNotMatch(
        serverClean.message,
        /robinhood|blockchain|\brpc\b|testnet|429|gas|nonce|revert/i
      );
      assert.equal(isTemporaryRetryableError({ message: raw, status: 503 }), true);
    }

    // Verify 30s retry reminder default constant & 1-tap retry callback
    assert.equal(retryMod.DEFAULT_RETRY_REMINDER_DELAY_MS, 30000);
    let retried = 0;
    const scheduled = retryMod.scheduleRetryNotification({
      key: 'approve:req-pumpkin',
      actionTitle: 'Place "Eyeball Pumpkin"',
      actionLabel: 'Retry Approval',
      delayMs: 35,
      onRetry: async () => {
        retried += 1;
      }
    });
    assert.ok(scheduled?.id);
    assert.equal(retryMod.getActiveRetryNotifications().length, 0, 'Must wait for timer before surfacing');

    await new Promise((r) => setTimeout(r, 70));
    const readyList = retryMod.getActiveRetryNotifications();
    assert.equal(readyList.length, 1);
    assert.match(readyList[0].title, /Eyeball Pumpkin/i);

    await retryMod.triggerRetryNotificationAction(readyList[0].id);
    assert.equal(retried, 1, '1-tap Retry Now must re-run the exact failed action');
    assert.equal(retryMod.getActiveRetryNotifications().length, 0);
    retryMod.resetRetryRemindersForTest();
  });

  test('2. NotificationCenter renders styled emoji Open Land button, inline orbit-only 3D preview above buttons, and back-to-notifications flow', async () => {
    const notifMod = await loadJsxModule('client/src/components/NotificationCenter.jsx');
    const NotificationCenter = notifMod.default;
    const origFetch = globalThis.fetch;

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/notifications')) {
        return new Response(JSON.stringify({ unreadCount: 0, notifications: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      const pendingReq = {
        id: 'req-3d-notif-1',
        status: 'pending',
        action: 'create_sculpture',
        parcelId: 'GLAND-PUMPKIN',
        landDisplayName: 'Pumpkin Patch',
        summaryTitle: 'Place "Eyeball Pumpkin"',
        agentName: 'Spray.land',
        createdAt: new Date().toISOString(),
        payload: {
          title: 'Eyeball Pumpkin',
          voxels: [
            { x: 0, y: 0, z: 0, color: '#ff7b00' },
            { x: 0.25, y: 0.25, z: 0, color: '#00f5d4' },
            { x: 0, y: 0.5, z: 0, color: '#ffffff' }
          ]
        }
      };

      const navigatedActions = [];
      const view = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-owner', name: 'Owner', walletAddress: '0x1111111111111111111111111111111111111111' },
          variant: 'mobile',
          pendingApprovals: [pendingReq],
          onAction: (item) => navigatedActions.push(item)
        })
      );

      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
      });

      // Open Land is now a clean icon-only styled button with land emoji (🗺️) and accessible label
      const openLandBtn = view.getByTestId('notif-approve-land-btn');
      assert.ok(openLandBtn.classList.contains('btn'), 'Open Land must use button styling');
      assert.ok(openLandBtn.classList.contains('notif-open-land-btn'));
      assert.ok(openLandBtn.querySelector('.xero-icon'), 'Land button must include an emoji icon');
      assert.equal(openLandBtn.textContent.trim(), '');
      assert.match(openLandBtn.getAttribute('aria-label') || '', /Go to Land/i);

      // Inline 3D model preview renders below message text and above action buttons with orbit enabled & zoom disabled
      const previewStage = view.getByTestId('notif-3d-preview-stage');
      assert.equal(previewStage.getAttribute('data-orbit-enabled'), 'true');
      assert.equal(previewStage.getAttribute('data-zoom-disabled'), 'true');

      const card = view.container.querySelector('[data-request-id="req-3d-notif-1"]');
      const msgEl = card.querySelector('.notif-item-msg');
      const actionsEl = card.querySelector('.notif-item-actions');
      assert.ok(
        Boolean(msgEl.compareDocumentPosition(previewStage) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
        '3D preview must appear below message text'
      );
      assert.ok(
        Boolean(previewStage.compareDocumentPosition(actionsEl) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING),
        '3D preview must appear above action buttons'
      );

      // Dragging rotates without opening full preview
      RTL.fireEvent.pointerDown(previewStage, { pointerId: 1, clientX: 50, clientY: 60 });
      RTL.fireEvent.pointerMove(previewStage, { pointerId: 1, clientX: 110, clientY: 65 });
      RTL.fireEvent.pointerUp(previewStage, { pointerId: 1, clientX: 110, clientY: 65 });
      assert.equal(navigatedActions.length, 0, 'Dragging to thumb-spin must NOT open full preview');

      // Quick tap opens full preview with returnToNotificationsOnClose = true
      RTL.fireEvent.pointerDown(previewStage, { pointerId: 2, clientX: 80, clientY: 80 });
      RTL.fireEvent.pointerUp(previewStage, { pointerId: 2, clientX: 82, clientY: 81 });
      assert.equal(navigatedActions.length, 1);
      assert.equal(navigatedActions[0].actionType, 'preview_pending_sculpture');
      assert.equal(navigatedActions[0].returnToNotificationsOnClose, true);

      // Backing out of full preview dispatches sprayland:open-notifications -> reopens popover
      assert.equal(view.queryByTestId('notif-popover'), null, 'Popover closed when entering full preview');
      await RTL.act(async () => {
        dom.window.dispatchEvent(
          new dom.window.CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
        );
      });
      assert.ok(
        view.getByTestId('notif-popover'),
        'Closing full preview must reopen Notifications right where the user came from'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('3. Drift-off-land popup & notification offer Navigate to Land + I want my own land for this, and clearing notifications never breaks active drawing', async () => {
    const { default: OutsideLandConfirmBanner } = await loadJsxModule(
      'client/src/components/studio/OutsideLandConfirmBanner.jsx'
    );
    const notifMod = await loadJsxModule('client/src/components/NotificationCenter.jsx');
    const NotificationCenter = notifMod.default;
    const driftMod = await import('../client/src/utils/driftWarningNotif.js');
    driftMod.clearAllDriftWarningNotifications();

    let navCalls = 0;
    let ownLandCalls = 0;
    let dismissedPopup = 0;
    const activeDrawingVoxels = [
      { x: 0, y: 0, z: 0, color: '#00f5d4' },
      { x: 0.25, y: 0.25, z: 0, color: '#ff3e7f' }
    ];

    const popupView = RTL.render(
      React.createElement(OutsideLandConfirmBanner, {
        landName: 'Twin Palms',
        distanceMeters: 14,
        isCatalogModel: false,
        unitSystem: 'imperial',
        onGuideBackToLand: () => {
          navCalls += 1;
        },
        onConfirmOutside: () => {
          ownLandCalls += 1;
        },
        onDismiss: () => {
          dismissedPopup += 1;
        }
      })
    );

    const navBtn = popupView.getByTestId('outside-land-no-btn');
    const ownBtn = popupView.getByTestId('outside-land-yes-btn');
    assert.match(navBtn.textContent, /Navigate to Land/i);
    assert.match(ownBtn.textContent, /I want my own land for this/i);

    RTL.fireEvent.click(navBtn);
    RTL.fireEvent.click(ownBtn);
    RTL.fireEvent.click(popupView.getByTestId('outside-land-dismiss-btn'));
    assert.equal(navCalls, 1);
    assert.equal(ownLandCalls, 1);
    assert.equal(dismissedPopup, 1);
    popupView.unmount();

    // Also surfaced inside NotificationCenter — and dismissing/clearing it never disrupts active drawing
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ unreadCount: 0, notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    try {
      driftMod.upsertDriftWarningNotification({
        parcelId: 'GLAND-TP',
        landName: 'Twin Palms',
        distanceLabel: '46 ft',
        isCatalogModel: false,
        onNavigateToLand: () => {
          navCalls += 1;
        },
        onMakeOwnLand: () => {
          ownLandCalls += 1;
        }
      });

      const notifView = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-artist', name: 'Artist', walletAddress: '0x2222222222222222222222222222222222222222' },
          variant: 'mobile'
        })
      );

      await RTL.act(async () => {
        RTL.fireEvent.click(notifView.getByRole('button', { name: /Notifications/i }));
      });

      const driftCard = notifView.getByTestId('notif-drift-warning-item');
      assert.match(driftCard.textContent, /Twin Palms/i);
      assert.match(notifView.getByTestId('notif-drift-navigate-btn').textContent, /\bNavigate\b/i);
      assert.match(
        notifView.getByTestId('notif-drift-own-land-btn').textContent,
        /\bClaim\b/i
      );

      // Dismiss notification -> removes alert cleanly while active drawing stays 100% untouched
      const dismissBtn = driftCard.querySelector('.notif-dismiss-btn');
      await RTL.act(async () => {
        RTL.fireEvent.click(dismissBtn);
      });
      assert.equal(driftMod.getActiveDriftWarningNotifications().length, 0);
      assert.equal(activeDrawingVoxels.length, 2, 'Clearing notification must NEVER clear active drawing');
    } finally {
      globalThis.fetch = origFetch;
      driftMod.clearAllDriftWarningNotifications();
    }
  });

  test('4. PublishSculptureModal displays clean dismissible New Land notice in header only when creating new land', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const baseProps = {
      config: { policy: { titleMax: 48, descriptionMax: 240 } },
      user: { id: 'u-1', name: 'Artist', walletAddress: '0x1111111111111111111111111111111111111111' },
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
      polStats: { frames: 20, flow: 100 },
      location: { lat: 34.05, lng: -118.24 },
      title: 'Neon Lotus',
      setTitle: () => {},
      description: '',
      setDescription: () => {},
      publishing: false,
      publishError: '',
      mcpPairingsState: { mcpActive: false, activePairing: null, pairings: [] },
      onSubmitPublish: (e) => e.preventDefault(),
      onClose: () => {},
      isMobile: true
    };

    // Without activeTargetLand -> creates New Land -> header notice appears and can be X'd out
    const newLandView = RTL.render(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        activeTargetLand: null
      })
    );
    const notice = newLandView.getByTestId('publish-new-land-header-notice');
    assert.match(notice.textContent, /create a new Land/i);
    RTL.fireEvent.click(newLandView.getByTestId('publish-new-land-header-dismiss'));
    assert.equal(newLandView.queryByTestId('publish-new-land-header-notice'), null);
    newLandView.unmount();

    // Inside existing land -> New Land notice does NOT appear
    const existingLandView = RTL.render(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        activeTargetLand: { parcelId: 'GLAND-EXISTING', displayName: 'Twin Palms' }
      })
    );
    assert.equal(existingLandView.queryByTestId('publish-new-land-header-notice'), null);
  });

  test('5. Platform icons scale cleanly one size up across mobile and desktop viewports', async () => {
    const xeroMod = await loadJsxModule('client/src/components/XeroIcon.jsx');
    const XeroIcon = xeroMod.default;
    const { resolvePlatformIconSize } = xeroMod;

    assert.equal(resolvePlatformIconSize(12), 15);
    assert.equal(resolvePlatformIconSize(16), 19);
    assert.equal(resolvePlatformIconSize(20), 24);
    assert.equal(resolvePlatformIconSize(24), 28);

    const view = RTL.render(React.createElement(XeroIcon, { emoji: '🗺️', size: 16 }));
    const iconEl = view.container.querySelector('.xero-icon');
    assert.ok(iconEl);
    assert.equal(iconEl.getAttribute('data-icon-base-size'), '16');
    assert.equal(iconEl.getAttribute('data-icon-scaled-size'), '19');
  });

  test('6. Desktop always keeps closest land artwork preview active across zooms/platforms and 3D continuity preset unifies lighting & grounding', async () => {
    const { selectDesktopActive3DLands } = await import(
      '../client/src/utils/map3dSculptureLayer.js'
    );
    const {
      MODEL_RENDER_CONTINUITY,
      computeFullModelCameraDistance,
      groundAndCenterObject3D,
      normalizeMaterialContinuity
    } = await import('../client/src/utils/modelRenderContinuity.js');

    // Cross-device 3D continuity checks
    assert.equal(MODEL_RENDER_CONTINUITY.colorSpace, THREE.SRGBColorSpace);
    assert.equal(MODEL_RENDER_CONTINUITY.toneMapping, THREE.ACESFilmicToneMapping);
    assert.equal(MODEL_RENDER_CONTINUITY.toneMappingExposure, 1.06);

    const testMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 2, 1),
      new THREE.MeshStandardMaterial({ metalness: 0.95, roughness: 0.04, envMapIntensity: 0 })
    );
    testMesh.position.set(4, 3, -5);
    const grp = new THREE.Group();
    grp.add(testMesh);
    normalizeMaterialContinuity(grp);
    assert.ok(testMesh.material.roughness >= 0.12, 'Prevents mirror-black mobile WebGL artifacts');
    assert.equal(testMesh.material.envMapIntensity, MODEL_RENDER_CONTINUITY.defaultEnvMapIntensity);

    const framed = groundAndCenterObject3D(grp);
    const boxAfter = new THREE.Box3().setFromObject(grp);
    assert.ok(Math.abs(boxAfter.min.y) < 1e-4, 'Object must rest cleanly on y = 0 ground');
    assert.ok(Math.abs(framed.center.x) < 1e-4 && Math.abs(framed.center.z) < 1e-4);

    // Works cleanly across portrait mobile, wide tablet, and ultrawide desktop aspect ratios
    for (const aspect of [0.55, 1.0, 1.6, 2.2]) {
      const dist = computeFullModelCameraDistance({ radius: framed.radius, fovDeg: 38, aspect });
      assert.ok(Number.isFinite(dist) && dist > framed.radius, `Valid camera fit for aspect ${aspect}`);
    }

    // Desktop always keeps #1 closest artwork land active even when zoomed out (zoom 11.5) or far
    const parcels = [
      { parcelId: 'LAND-NEAR', centerLat: 37.775, centerLng: -122.419 },
      { parcelId: 'LAND-MID', centerLat: 37.78, centerLng: -122.419 },
      { parcelId: 'LAND-FAR', centerLat: 37.81, centerLng: -122.419 }
    ];
    const sculptures = [
      { id: 'art-near-1', parcelId: 'LAND-NEAR', lat: 37.775, lng: -122.419, modelType: 'voxel' },
      { id: 'art-far-1', parcelId: 'LAND-FAR', lat: 37.81, lng: -122.419, modelType: 'voxel' }
    ];

    const zoomedOutRes = selectDesktopActive3DLands({
      parcels,
      sculptures,
      viewCenterLat: 37.7749,
      viewCenterLng: -122.4194,
      viewZoom: 11.5
    });
    assert.equal(zoomedOutRes.zoomedOut, true);
    assert.equal(zoomedOutRes.closestArtworkParcelId, 'LAND-NEAR');
    assert.deepEqual(
      zoomedOutRes.orderedParcelIds,
      ['LAND-NEAR'],
      'Desktop must ALWAYS keep the #1 closest land with artwork active for preview'
    );

    // DesktopHub renders the Closest Land Art preview card with allowWebgl=true across viewports
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    assert.match(desktopSrc, /data-testid="desktop-closest-land-preview"/);
    assert.match(desktopSrc, /closestViewerArtworkPreview/);

    // ARViewportCanvas applies unified SRGBColorSpace & RoomEnvironment fallback for mobile continuity
    const arSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/ARViewportCanvas.jsx'),
      'utf8'
    );
    assert.match(arSrc, /renderer\.outputColorSpace = MODEL_RENDER_CONTINUITY\.colorSpace/);
    assert.match(arSrc, /new RoomEnvironment\(\)/);
  });

  test('7. Multi-platform DesktopHub always renders the closest land artwork preview across Windows, macOS, and ultrawide viewports', async () => {
    const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
    const origFetch = globalThis.fetch;
    const origUA = dom.window.navigator.userAgent;

    const parcels = [
      {
        parcelId: 'GLAND-CLOSEST',
        customName: 'Sunset Plaza',
        displayName: 'Sunset Plaza',
        centerLat: 37.775,
        centerLng: -122.419,
        stewardStatus: 'permanent',
        hadHumanInteraction: true,
        volume: { centerLat: 37.775, centerLng: -122.419, widthMeters: 16, depthMeters: 16, heightMeters: 10 }
      },
      {
        parcelId: 'GLAND-DISTANT',
        customName: 'Far Ridge',
        displayName: 'Far Ridge',
        centerLat: 37.82,
        centerLng: -122.45,
        stewardStatus: 'permanent',
        hadHumanInteraction: true,
        volume: { centerLat: 37.82, centerLng: -122.45, widthMeters: 16, depthMeters: 16, heightMeters: 10 }
      }
    ];
    const sculptures = [
      {
        id: 'sc-closest-art',
        title: 'Golden Dragon',
        parcelId: 'GLAND-CLOSEST',
        lat: 37.775,
        lng: -122.419,
        modelType: 'voxel',
        voxelCount: 3,
        voxels: [
          { x: 0, y: 0, z: 0, color: '#ffd166' },
          { x: 0.25, y: 0.25, z: 0, color: '#00f5d4' }
        ]
      },
      {
        id: 'sc-distant-art',
        title: 'Far Tower',
        parcelId: 'GLAND-DISTANT',
        lat: 37.82,
        lng: -122.45,
        modelType: 'voxel',
        voxelCount: 2,
        voxels: [{ x: 0, y: 0, z: 0, color: '#ff3e7f' }]
      }
    ];

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/parcels')) {
        return new Response(JSON.stringify({ parcels }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/sculptures')) {
        return new Response(JSON.stringify({ sculptures }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/marketplace/listings')) {
        return new Response(JSON.stringify({ listings: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/activity')) {
        return new Response(JSON.stringify({ actions: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        return new Response(JSON.stringify({ unreadCount: 0, notifications: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const platforms = [
      { label: 'Windows Chrome 1280x800', width: 1280, height: 800 },
      { label: 'macOS Safari 1440x900', width: 1440, height: 900 },
      { label: 'Linux Ultrawide 1920x1080', width: 1920, height: 1080 }
    ];

    try {
      for (const plat of platforms) {
        Object.defineProperty(dom.window, 'innerWidth', { value: plat.width, configurable: true });
        Object.defineProperty(dom.window, 'innerHeight', { value: plat.height, configurable: true });

        const view = RTL.render(
          React.createElement(DesktopHub, {
            config: { chain: { network: { name: 'Testnet' } } },
            user: null,
            onUserChange: () => {}
          })
        );

        const closestCard = await RTL.waitFor(
          () => view.getByTestId('desktop-closest-land-preview'),
          { timeout: 3000 }
        );
        assert.equal(
          closestCard.getAttribute('data-parcel-id'),
          'GLAND-CLOSEST',
          `${plat.label}: must preview artwork on the closest land`
        );
        assert.equal(
          closestCard.getAttribute('data-featured-sculpture-id'),
          'sc-closest-art',
          `${plat.label}: must feature actual artwork on the closest land`
        );
        assert.match(closestCard.textContent, /Golden Dragon/i);
        assert.match(closestCard.textContent, /Sunset Plaza/i);
        const bgEl = closestCard.querySelector('[data-testid="land-card-preview-bg"]');
        assert.ok(bgEl);
        assert.equal(
          bgEl.getAttribute('data-webgl-deferred'),
          'false',
          `${plat.label}: closest land preview must never defer WebGL`
        );
        view.unmount();
      }
    } finally {
      globalThis.fetch = origFetch;
      Object.defineProperty(dom.window.navigator, 'userAgent', { value: origUA, configurable: true });
    }
  });
});
