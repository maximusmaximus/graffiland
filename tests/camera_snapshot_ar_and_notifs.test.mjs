/* global document */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
  SNAPSHOT_STILLNESS_HOLD_MS,
  computeQuaternionAngleDeg,
  createCameraStillnessTracker,
  stepCameraStillnessTracker
} from '../client/src/utils/cameraStillnessDetector.js';
import { captureCleanArCameraSnapshot } from '../client/src/utils/cameraSnapshotCapture.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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
        name: 'stub-assets-for-jsdom',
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

describe('Camera Snapshot AR Stillness Detector, Clean Capture & Notification Opt-In Flow', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.camera-snap-ar-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.DOMRect =
      dom.window.DOMRect ||
      class {
        constructor(x = 0, y = 0, w = 0, h = 0) {
          this.x = x;
          this.y = y;
          this.width = w;
          this.height = h;
          this.left = x;
          this.top = y;
          this.right = x + w;
          this.bottom = y + h;
        }
      };
    globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
        clipboard: { writeText: async () => {} }
      }
    });
    Object.defineProperty(dom.window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {}
      })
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
    try {
      dom?.window?.close();
    } catch {
      // ignore
    }
    try {
      if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('1. 2-second phone stillness detector fires once on steady hold, resets on phone motion, and re-arms on new target', () => {
    const qIdentity = new THREE.Quaternion();
    const qTinyJitter = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      THREE.MathUtils.degToRad(0.8)
    );
    const qBigMove = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      THREE.MathUtils.degToRad(9.5)
    );

    assert.ok(computeQuaternionAngleDeg(qIdentity, qIdentity) < 0.01);
    assert.ok(Math.abs(computeQuaternionAngleDeg(qIdentity, qBigMove) - 9.5) < 0.25);

    const targetA = {
      targetType: 'model',
      parcelId: 'GLAND-9Q8YYK8Q',
      landName: 'Neon Alley',
      sculptureId: 'sc-dragon-1',
      modelName: 'Cyber Dragon'
    };
    const targetB = {
      targetType: 'land',
      parcelId: 'GLAND-9Q8YYK8R',
      landName: 'Rooftop Mural',
      sculptureId: '',
      modelName: ''
    };
    const pos = { x: 0, y: 1.5, z: 0 };

    const tracker = createCameraStillnessTracker({ holdDurationMs: SNAPSHOT_STILLNESS_HOLD_MS });

    // No target facing -> stays in aim
    const aimStep = stepCameraStillnessTracker(tracker, {
      nowMs: 1000,
      quaternion: qIdentity,
      position: pos,
      facingTarget: null,
      enabled: true
    });
    assert.equal(aimStep.state, 'aim');
    assert.equal(aimStep.shouldCapture, false);

    // Start holding on targetA
    const t0 = stepCameraStillnessTracker(tracker, {
      nowMs: 2000,
      quaternion: qIdentity,
      position: pos,
      facingTarget: targetA,
      enabled: true
    });
    assert.equal(t0.state, 'holding');
    assert.equal(t0.progress, 0);

    // 1.0s steady with slight hand tremor (< 2.6 deg) -> 50% progress
    const tHalf = stepCameraStillnessTracker(tracker, {
      nowMs: 3000,
      quaternion: qTinyJitter,
      position: pos,
      facingTarget: targetA,
      enabled: true
    });
    assert.equal(tHalf.state, 'holding');
    assert.ok(Math.abs(tHalf.progress - 0.5) < 0.01);
    assert.equal(tHalf.shouldCapture, false);

    // Phone turns > 2.6 deg at 1.4s -> resets timer cleanly (no capture!)
    const tMoved = stepCameraStillnessTracker(tracker, {
      nowMs: 3400,
      quaternion: qBigMove,
      position: pos,
      facingTarget: targetA,
      enabled: true
    });
    assert.equal(tMoved.progress, 0);
    assert.equal(tMoved.shouldCapture, false);

    // Hold steady at new orientation for full 2000ms -> captures once!
    const tHold1 = stepCameraStillnessTracker(tracker, {
      nowMs: 5399,
      quaternion: qBigMove,
      position: pos,
      facingTarget: targetA,
      enabled: true
    });
    assert.equal(tHold1.shouldCapture, false);

    const tFire = stepCameraStillnessTracker(tracker, {
      nowMs: 5400,
      quaternion: qBigMove,
      position: pos,
      facingTarget: targetA,
      enabled: true
    });
    assert.equal(tFire.state, 'captured');
    assert.equal(tFire.shouldCapture, true);
    assert.equal(tFire.target.modelName, 'Cyber Dragon');

    // Immediately after on same target -> cooldown (no double capture)
    const tCool = stepCameraStillnessTracker(tracker, {
      nowMs: 5600,
      quaternion: qBigMove,
      position: pos,
      facingTarget: targetA,
      enabled: true
    });
    assert.equal(tCool.state, 'cooldown');
    assert.equal(tCool.shouldCapture, false);

    // Turning to a DIFFERENT target clears cooldown and immediately starts fresh 2s hold
    const tSwitch = stepCameraStillnessTracker(tracker, {
      nowMs: 5700,
      quaternion: qBigMove,
      position: pos,
      facingTarget: targetB,
      enabled: true
    });
    assert.equal(tSwitch.state, 'holding');
    assert.equal(tSwitch.target.landName, 'Rooftop Mural');
  });

  test('2. Clean AR capture temporarily hides all AR helpers/gizmos during render and restores visibility', () => {
    const ghost = { visible: true, name: 'ghost' };
    const grid = { visible: true, name: 'grid' };
    const reticle = { visible: false, name: 'reticle' };
    const gizmo = { visible: true, name: 'gizmo' };

    const seenDuringRender = [];
    let renderCalls = 0;

    // Mock lightweight 2D canvas in jsdom
    const origCreateElement = document.createElement.bind(document);
    document.createElement = (tag, ...rest) => {
      const el = origCreateElement(tag, ...rest);
      if (String(tag).toLowerCase() === 'canvas') {
        el.getContext = () => ({
          createLinearGradient: () => ({ addColorStop() {} }),
          fillRect() {},
          drawImage() {}
        });
        el.toDataURL = () => TINY_PNG_DATA_URL;
      }
      return el;
    };

    try {
      const fakeGlCanvas = { clientWidth: 390, clientHeight: 844, width: 780, height: 1688 };
      const fakeRenderer = {
        domElement: fakeGlCanvas,
        render() {
          renderCalls += 1;
          if (renderCalls === 1) {
            // Capture frame must have ALL gizmos hidden!
            seenDuringRender.push(ghost.visible, grid.visible, reticle.visible, gizmo.visible);
          }
        }
      };

      const out = captureCleanArCameraSnapshot({
        videoEl: null,
        renderer: fakeRenderer,
        scene: {},
        camera: {},
        hiddenObjects: [ghost, grid, reticle, gizmo]
      });

      assert.ok(out);
      assert.equal(out.imageDataUrl, TINY_PNG_DATA_URL);
      assert.equal(out.thumbDataUrl, TINY_PNG_DATA_URL);
      assert.deepEqual(seenDuringRender, [false, false, false, false]);
      // Original visibility must be restored after capture!
      assert.equal(ghost.visible, true);
      assert.equal(grid.visible, true);
      assert.equal(reticle.visible, false);
      assert.equal(gizmo.visible, true);
    } finally {
      document.createElement = origCreateElement;
    }
  });

  test('3. ARModeSwitchToggle hides Snapshot Mode for ineligible users and exposes it when eligible; ARSnapshotOverlay displays top-left "i" info', async () => {
    const { default: ARModeSwitchToggle } = await loadJsxModule(
      'client/src/components/studio/ARModeSwitchToggle.jsx'
    );
    const { default: ARSnapshotOverlay } = await loadJsxModule(
      'client/src/components/studio/ARSnapshotOverlay.jsx'
    );

    let snapClicked = 0;

    // Ineligible -> strictly NO Snapshot button at all!
    const r1 = RTL.render(
      React.createElement(ARModeSwitchToggle, {
        mode: 'draw',
        selectedToolId: 'brush',
        showSnapshotMode: false,
        onSelectTool: () => {},
        onSelectReview: () => {},
        onSelectSnapshot: () => {
          snapClicked += 1;
        }
      })
    );
    assert.equal(Boolean(r1.queryByTestId('ar-mode-toggle-snapshot')), false);
    assert.ok(r1.getByTestId('ar-mode-toggle-tool'));
    assert.ok(r1.getByTestId('ar-mode-toggle-review'));
    r1.unmount();

    // Eligible -> 3rd Snapshot Mode button appears and activates callback
    const r2 = RTL.render(
      React.createElement(ARModeSwitchToggle, {
        mode: 'draw',
        selectedToolId: 'brush',
        showSnapshotMode: true,
        onSelectTool: () => {},
        onSelectReview: () => {},
        onSelectSnapshot: () => {
          snapClicked += 1;
        }
      })
    );
    const snapBtn = r2.getByTestId('ar-mode-toggle-snapshot');
    RTL.fireEvent.click(snapBtn);
    assert.equal(snapClicked, 1);
    r2.unmount();

    // ARSnapshotOverlay shows top-left "i" info, target label, and back button
    let exitClicks = 0;
    const r3 = RTL.render(
      React.createElement(ARSnapshotOverlay, {
        stillness: {
          state: 'holding',
          progress: 0.5,
          target: { landName: 'Neon Alley', modelName: 'Cyber Dragon' }
        },
        snapshotStatus: {
          autoMintedCount: 2,
          maxAutoMints: 10,
          remainingAutoMints: 8
        },
        onExit: () => {
          exitClicks += 1;
        }
      })
    );
    assert.ok(r3.getByTestId('ar-snapshot-overlay'));
    assert.match(r3.getByTestId('ar-snapshot-status-pill').textContent, /Cyber Dragon/);
    assert.match(r3.getByTestId('ar-snapshot-status-pill').textContent, /Hold still/i);
    const infoBtn = r3.container.querySelector('.info-tip-btn');
    assert.ok(infoBtn, 'Snapshot overlay should include top-left "i" info button');
    RTL.fireEvent.click(infoBtn);
    assert.match(document.body.textContent, /10 screenshots/i);
    assert.match(document.body.textContent, /5% Platform/i);

    RTL.fireEvent.click(r3.getByTestId('ar-snapshot-exit-btn'));
    assert.equal(exitClicks, 1);
    r3.unmount();
  });

  test('4. NotificationCenter renders Notification #1 (Opt-In Terms), signs terms inline, immediately reveals Notification #2 (Screenshot Ready), and opens viewer on click', async () => {
    const optInNotif = {
      id: 'notif-optin-1',
      read: false,
      category: 'camera_snapshot',
      severity: 'action',
      title: '📸 Opt in to Camera Snapshot Mode',
      message:
        'Your snapshot of "Cyber Dragon" is waiting! Camera Snapshot photos may be publicly visible and recorded on a public ledger.',
      actionType: 'sign_snapshot_terms',
      actionLabel: 'Sign Terms & Opt In',
      createdAt: new Date().toISOString(),
      meta: {
        isSnapshotOptIn: true,
        snapshotId: 'snap-ready-1',
        termsVersion: 'camera-snapshot-terms-v1',
        canonicalMessage: 'SPRAY.LAND Camera Snapshot Mode Terms',
        termsClauses: [
          'All Camera Snapshot Mode photos may be publicly visible and stored on IPFS & Robinhood Chain.',
          'Up to 10 snapshots per account auto-mint into the separate SPRAY.LAND Camera Snapshots collection.'
        ]
      }
    };
    const readyNotif = {
      id: 'notif-ready-2',
      read: false,
      category: 'camera_snapshot',
      severity: 'success',
      title: '📸 Your SPRAY.LAND screenshot is ready!',
      message: 'Captured "Cyber Dragon" at Neon Alley · Minted as Camera Snapshot NFT #1.',
      actionType: 'open_snapshot',
      actionLabel: 'View Screenshot',
      createdAt: new Date().toISOString(),
      meta: {
        isSnapshotReady: true,
        snapshotId: 'snap-ready-1',
        imageUrl: TINY_PNG_DATA_URL,
        thumbUrl: TINY_PNG_DATA_URL,
        landName: 'Neon Alley',
        modelName: 'Cyber Dragon',
        autoMinted: true,
        tokenId: '1'
      }
    };

    let optInCalls = 0;
    let markReadIds = [];
    const origFetch = globalThis.fetch;

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String(opts?.method || 'GET').toUpperCase();
      if (u.includes('/api/notifications/read')) {
        const body = JSON.parse(opts.body || '{}');
        markReadIds.push(...(body.ids || []));
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        return new Response(
          JSON.stringify({
            notifications: optInCalls > 0 ? [readyNotif, { ...optInNotif, read: true }] : [optInNotif],
            unreadCount: 1,
            preferences: {}
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/signatures/pending')) {
        return new Response(JSON.stringify({ requests: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/snapshots/opt-in') && method === 'POST') {
        optInCalls += 1;
        return new Response(
          JSON.stringify({
            optedIn: true,
            notification: readyNotif,
            snapshotStatus: {
              eligible: true,
              optedIn: true,
              autoMintedCount: 1,
              maxAutoMints: 10,
              remainingAutoMints: 9
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      dom.window.fetch = globalThis.fetch;
      const { default: NotificationCenter } = await loadJsxModule(
        'client/src/components/NotificationCenter.jsx'
      );

      let openedActionItem = null;
      let resolvedOptInPayload = null;

      const rendered = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-snap-1', username: 'graff_hero', walletAddress: '0x1111111111111111111111111111111111111111' },
          variant: 'mobile',
          pendingApprovals: [],
          pendingApprovalsLoaded: true,
          onSnapshotOptInResolved: (res) => {
            resolvedOptInPayload = res;
          },
          onAction: (item) => {
            openedActionItem = item;
          }
        })
      );

      // Bell badge shows 1 unread notification
      await RTL.waitFor(() => {
        assert.equal(rendered.getByTestId('notif-unread-badge').textContent.trim(), '1');
      });

      // Open Notifications popover
      const bell = rendered.container.querySelector('[data-notif-trigger="1"]');
      RTL.fireEvent.click(bell);

      // Notification #1 (Opt-in terms) renders and stays unread (NOT auto-marked read!)
      await RTL.waitFor(() => {
        assert.ok(rendered.getByTestId('notif-snapshot-terms-box'));
      });
      assert.match(rendered.getByTestId('notif-snapshot-terms-box').textContent, /Public Ledger Notice/i);
      assert.equal(markReadIds.includes('notif-optin-1'), false);

      // Click "Sign Terms & Opt In" inside Notifications
      RTL.fireEvent.click(rendered.getByTestId('notif-snapshot-sign-btn'));

      // Notification #2 ("Your SPRAY.LAND screenshot is ready!") immediately appears with preview thumb & View button!
      await RTL.waitFor(() => {
        assert.ok(rendered.getByTestId('notif-open-snapshot-btn'));
      });
      assert.equal(optInCalls, 1);
      assert.equal(resolvedOptInPayload?.optedIn, true);
      assert.ok(rendered.getByTestId('notif-snapshot-ready-thumb'));

      // Click Notification #2 -> fires onAction with actionType: 'open_snapshot' and snapshotId
      RTL.fireEvent.click(rendered.getByTestId('notif-open-snapshot-btn'));
      assert.equal(openedActionItem?.actionType, 'open_snapshot');
      assert.equal(openedActionItem?.meta?.snapshotId, 'snap-ready-1');

      rendered.unmount();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
