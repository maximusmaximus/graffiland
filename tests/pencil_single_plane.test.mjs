import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
  buildLockedPlaneFrame,
  computeLockedPlaneNeighborSlots,
  findVoxelAtLockedPlaneCell,
  isVoxelOnLockedPlane,
  projectRayOntoLockedPlane,
  signedDistanceToLockedPlane
} from '../shared/pencilPlane.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Single-Plane Pencil Mode, Plane Switching, Info Buttons & README Updates', () => {
  test('Pure math: locked Floor, cardinal Wall, and 45-degree angled Wall keep all pixels strictly on the selected plane', () => {
    // 1) Floor plane (y = -0.8, normal = +Y)
    const floorFrame = buildLockedPlaneFrame(
      { x: 0, y: -0.8, z: -2, nx: 0, ny: 1, nz: 0, label: 'Floor', locked: true },
      { blockScale: 1 }
    );
    assert.ok(floorFrame);
    const floorRays = [
      { x: 0, y: -0.45, z: -0.9 },
      { x: 0.3, y: -0.35, z: -0.88 },
      { x: -0.42, y: -0.5, z: -0.75 }
    ];
    const floorPoints = floorRays.map((rayDir) =>
      projectRayOntoLockedPlane({
        rayOrigin: { x: 0, y: 0, z: 0 },
        rayDir,
        planeFrame: floorFrame
      })
    );
    for (const pt of floorPoints) {
      assert.ok(pt, 'Floor ray should intersect Floor plane');
      assert.equal(pt.y, floorFrame.origin.y, 'Every Floor pixel must share identical Y');
      assert.ok(Math.abs(signedDistanceToLockedPlane(pt, floorFrame)) <= 0.002);
      assert.equal(isVoxelOnLockedPlane(pt, floorFrame), true);
    }

    // Ray aiming UP away from floor returns null (never falls back to mid-air!)
    const upRay = projectRayOntoLockedPlane({
      rayOrigin: { x: 0, y: 0, z: 0 },
      rayDir: { x: 0, y: 0.6, z: -0.8 },
      planeFrame: floorFrame
    });
    assert.equal(upRay, null, 'Ray missing the locked plane must return null, never mid-air');

    // 2) Angled 45-degree vertical Wall (normal = (1/sqrt2, 0, 1/sqrt2))
    const invSqrt2 = Math.SQRT1_2;
    const angledWall = buildLockedPlaneFrame(
      {
        x: -1.5,
        y: 0,
        z: -1.5,
        nx: invSqrt2,
        ny: 0,
        nz: invSqrt2,
        label: 'Wall / Surface',
        locked: true
      },
      { blockScale: 1 }
    );
    assert.ok(angledWall);
    for (const rayDir of [
      { x: -0.7, y: 0, z: -0.7 },
      { x: -0.5, y: 0.25, z: -0.8 },
      { x: -0.85, y: -0.2, z: -0.45 },
      { x: -0.62, y: 0.4, z: -0.68 }
    ]) {
      const pt = projectRayOntoLockedPlane({
        rayOrigin: { x: 0, y: 0, z: 0 },
        rayDir,
        planeFrame: angledWall
      });
      assert.ok(pt, 'Angled wall ray should intersect plane');
      assert.ok(
        Math.abs(signedDistanceToLockedPlane(pt, angledWall)) <= 0.002,
        `Angled wall pixel drifted off plane: dist=${signedDistanceToLockedPlane(pt, angledWall)}`
      );
      assert.equal(isVoxelOnLockedPlane(pt, angledWall), true);
    }

    // 3) Coplanar neighbor slots ONLY lie on the selected plane (4 slots, never 6)
    const centerPt = floorPoints[0];
    const slots = computeLockedPlaneNeighborSlots(centerPt, [centerPt], floorFrame);
    assert.equal(slots.length, 4, 'Locked plane should expose exactly 4 coplanar neighbor slots');
    for (const s of slots) {
      assert.equal(s.y, floorFrame.origin.y, 'Every neighbor slot must stay strictly on the plane');
      assert.equal(isVoxelOnLockedPlane(s, floorFrame), true);
    }

    // 4) Voxel on a different plane is cleanly rejected by isVoxelOnLockedPlane & findVoxelAtLockedPlaneCell
    const offPlaneVoxel = { x: centerPt.x, y: centerPt.y + 0.5, z: centerPt.z, scale: 1 };
    assert.equal(isVoxelOnLockedPlane(offPlaneVoxel, floorFrame), false);
    assert.equal(findVoxelAtLockedPlaneCell([offPlaneVoxel], centerPt, floorFrame), null);
  });

  describe('useVoxelBrush & UI: Single-Plane Lock, Plane Switching & Info Buttons', () => {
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
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-pencil-single-plane-'));
      dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
        url: 'https://spray.land/'
      });
      globalThis.window = dom.window;
      globalThis.document = dom.window.document;
      globalThis.HTMLElement = dom.window.HTMLElement;
      globalThis.Element = dom.window.Element;
      globalThis.Node = dom.window.Node;
      globalThis.localStorage = dom.window.localStorage;
      Object.defineProperty(globalThis, 'navigator', {
        value: dom.window.navigator,
        configurable: true
      });
      globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      dom.window.HTMLCanvasElement.prototype.getContext = () => ({
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
        putImageData: () => {},
        drawImage: () => {},
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
        clearRect: () => {},
        fillRect: () => {}
      });

      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
    });

    afterEach(() => {
      cleanup?.();
    });

    after(() => {
      cleanup?.();
      try {
        dom?.window?.close?.();
      } catch {
        // ignore
      }
      if (outTmpDir) {
        try {
          fs.rmSync(outTmpDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    });

    test('useVoxelBrush keeps all Pencil pixels on Plane A, blocks off-plane aims, then switches cleanly to Plane B only', async () => {
      const { useVoxelBrush } = await loadJsxModule('client/src/hooks/useVoxelBrush.js');

      const camera = new THREE.PerspectiveCamera(65, 1, 0.1, 100);
      camera.position.set(0, 0, 0);
      camera.lookAt(0, 0, -2);
      camera.updateMatrixWorld(true);

      const draftGroup = new THREE.Group();
      const canvasEl = globalThis.document.createElement('div');
      canvasEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 800 });

      let hookApi = null;
      const hints = [];

      function Harness() {
        const api = useVoxelBrush({
          config: { policy: { maxVoxels: 4096 } },
          initialDraft: { voxels: [], color: '#00f5d4', material: 'matte', blockSize: 1 },
          user: { id: 'u-pencil-1' },
          location: { lat: 37.78, lng: -122.41 },
          locationRef: { current: { lat: 37.78, lng: -122.41 } },
          cameraReady: true,
          sceneScan: { optimal: true, scannedCount: 4, targetCount: 4 },
          calibrationReady: true,
          polRef: { current: { analyzeSurfacePatch: () => ({ sharpnessScore: 0.6 }) } },
          rawOrientationRef: { current: null },
          fallbackEulerRef: { current: { yaw: 0, pitch: 0 } },
          enterFullscreen: () => {},
          setSensorBanner: () => {},
          showTemporaryHint: (m) => hints.push(m),
          canvasHostRef: { current: canvasEl },
          cameraRef: { current: camera },
          draftGroupRef: { current: draftGroup },
          transformBoxRef: { current: null },
          surfaceMarkerRef: { current: null },
          shadowPlaneRef: { current: null },
          gridHelperRef: { current: null },
          nearbyGroupRef: { current: new THREE.Group() },
          arTargetedIdRef: { current: null },
          setArTargetedSculpture: () => {},
          arPinPreview: null,
          openCameraSelectedChat: () => {}
        });
        hookApi = api;
        return null;
      }

      RTL.render(React.createElement(Harness));

      // Switch to Pencil and lock Plane A: Vertical Wall at z = -2.0, normal = (0, 0, 1)
      await RTL.act(async () => {
        hookApi.selectKeyTool('pencil');
        hookApi.setSurfaceAnchor({
          x: 0,
          y: 0,
          z: -2.0,
          nx: 0,
          ny: 0,
          nz: 1,
          depthM: 2.0,
          label: 'Wall / Surface',
          source: 'surface',
          locked: true
        });
      });

      const planeAZ = buildLockedPlaneFrame(hookApi.surfaceAnchor, { blockScale: 1 }).origin.z;

      // Draw 3 pixels at different look angles -> ALL stay strictly on Plane A (same Z)
      for (const lookPt of [
        [0, 0, -2],
        [0.35, 0.25, -2],
        [-0.4, -0.15, -2]
      ]) {
        camera.lookAt(lookPt[0], lookPt[1], lookPt[2]);
        camera.updateMatrixWorld(true);
        const target = hookApi.computeTargetVoxel();
        assert.ok(target && target.action === 'add', `Expected add on Plane A, got ${JSON.stringify(target)}`);
        assert.equal(target.z, planeAZ, 'Every Plane A pixel must stay strictly on Plane A Z');
        assert.equal(target.planeLocked, true);
        assert.ok(
          (target.nearbySlots || []).every((s) => s.z === planeAZ),
          'All preview neighbor slots must stay coplanar on Plane A'
        );
        await RTL.act(async () => {
          hookApi.applyVoxelAction(target);
        });
      }
      assert.equal(hookApi.voxels.length, 3);
      assert.ok(hookApi.voxels.every((v) => v.z === planeAZ));

      // Aim parallel/away from Plane A (looking at +Z behind the camera) -> off_plane, places NOTHING
      camera.lookAt(0, 0, 5);
      camera.updateMatrixWorld(true);
      const offTarget = hookApi.computeTargetVoxel();
      assert.equal(offTarget.action, 'off_plane');
      await RTL.act(async () => {
        hookApi.applyVoxelAction(offTarget);
      });
      assert.equal(hookApi.voxels.length, 3, 'Off-plane aim must NOT place any voxel');

      // Switch to Plane B: Floor at y = -0.8, normal = (0, 1, 0)
      await RTL.act(async () => {
        hookApi.unlockSurfaceAnchor({ forPlaneSwitch: true });
      });
      assert.equal(hookApi.surfaceAnchor, null);
      assert.equal(hookApi.awaitingPlaneSwitch, true);

      await RTL.act(async () => {
        hookApi.setSurfaceAnchor({
          x: 0,
          y: -0.8,
          z: -2.0,
          nx: 0,
          ny: 1,
          nz: 0,
          depthM: 2.1,
          label: 'Floor',
          source: 'surface',
          locked: true
        });
      });

      const planeBY = buildLockedPlaneFrame(hookApi.surfaceAnchor, { blockScale: 1 }).origin.y;

      // Draw 2 pixels on Plane B (even while aiming near Plane A's Z) -> ALL stay strictly on Plane B Y!
      for (const lookPt of [
        [0, -0.8, -1.6],
        [0.45, -0.8, -2.2]
      ]) {
        camera.lookAt(lookPt[0], lookPt[1], lookPt[2]);
        camera.updateMatrixWorld(true);
        const target = hookApi.computeTargetVoxel();
        assert.ok(target && target.action === 'add', `Expected add on Plane B, got ${JSON.stringify(target)}`);
        assert.equal(target.y, planeBY, 'Every Plane B pixel must stay strictly on Plane B Y');
        await RTL.act(async () => {
          hookApi.applyVoxelAction(target);
        });
      }

      assert.equal(hookApi.voxels.length, 5);
      // First 3 stayed on Plane A; last 2 stayed exclusively on Plane B!
      assert.ok(hookApi.voxels.slice(0, 3).every((v) => v.z === planeAZ));
      assert.ok(hookApi.voxels.slice(3).every((v) => v.y === planeBY));
    });

    test('PencilPlaneBar, StudioDockDrawer, InfoTermsModal & README reflect single-plane Pencil and plane switching', async () => {
      const { default: PencilPlaneBar } = await loadJsxModule(
        'client/src/components/studio/PencilPlaneBar.jsx'
      );
      const { default: StudioDockDrawer } = await loadJsxModule(
        'client/src/components/studio/StudioDockDrawer.jsx'
      );
      const { default: InfoTermsModal } = await loadJsxModule(
        'client/src/components/InfoTermsModal.jsx'
      );

      // 1) PencilPlaneBar unlocked -> locked -> Switch Plane -> InfoTip popover
      let lockCalls = 0;
      let switchCalls = 0;
      const barView = RTL.render(
        React.createElement(PencilPlaneBar, {
          surfaceAnchor: null,
          awaitingPlaneSwitch: false,
          onLockCurrentPlane: () => {
            lockCalls += 1;
          },
          onSwitchPlane: () => {
            switchCalls += 1;
          }
        })
      );
      assert.match(barView.getByTestId('pencil-plane-label').textContent, /Select a plane/i);
      RTL.fireEvent.click(barView.getByTestId('pencil-lock-plane-btn'));
      assert.equal(lockCalls, 1);

      barView.rerender(
        React.createElement(PencilPlaneBar, {
          surfaceAnchor: { label: 'Wall / Surface', locked: true },
          awaitingPlaneSwitch: false,
          onLockCurrentPlane: () => {
            lockCalls += 1;
          },
          onSwitchPlane: () => {
            switchCalls += 1;
          }
        })
      );
      assert.equal(barView.getByTestId('pencil-plane-label').textContent, 'Plane: Wall / Surface');
      RTL.fireEvent.click(barView.getByTestId('pencil-switch-plane-btn'));
      assert.equal(switchCalls, 1);

      const planeInfoBtn = barView.getByRole('button', { name: /Info: Single-Plane Pencil/i });
      RTL.fireEvent.click(planeInfoBtn);
      assert.ok(
        globalThis.document.body.textContent.includes('locks all pixels onto your selected plane') &&
          globalThis.document.body.textContent.includes('draw on that new plane only')
      );
      cleanup();

      // 2) StudioDockDrawer exposes Single-Plane Pencil InfoTip & hint when Pencil is active
      const dockView = RTL.render(
        React.createElement(StudioDockDrawer, {
          dockOpen: true,
          onToggleDock: () => {},
          tool: 'pencil',
          blockSize: 1,
          color: '#00f5d4',
          material: 'matte',
          reachMeters: 1.8
        })
      );
      assert.match(dockView.container.textContent, /Pencil locked to 1 plane/i);
      const dockInfoBtn = dockView.getByRole('button', { name: /Info: Single-Plane Pencil/i });
      RTL.fireEvent.click(dockInfoBtn);
      assert.ok(
        globalThis.document.body.textContent.includes(
          'keeps every pixel strictly on your selected plane'
        )
      );
      cleanup();

      // 3) InfoTermsModal Mobile Guide InfoTip reflects single-plane Pencil
      const infoView = RTL.render(
        React.createElement(InfoTermsModal, {
          initialTab: 'guide',
          initialViewportGuide: 'mobile',
          onClose: () => {}
        })
      );
      const brushInfoBtn = infoView.getByRole('button', {
        name: /Info: Spray Brush, 3D Manipulator Bars & Mobile Gestures/i
      });
      RTL.fireEvent.click(brushInfoBtn);
      assert.ok(
        infoView.container.textContent.includes('Single-Plane Pencil') &&
          infoView.container.textContent.includes('draw on that new plane only')
      );
      cleanup();

      // 4) README documents Single-Plane Pencil & recent updates
      const readmeText = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
      assert.match(readmeText, /Single-Plane Pencil/i);
      assert.match(readmeText, /Switch Plane/i);
      assert.match(readmeText, /Chat Name/i);
      assert.match(readmeText, /Rename Land/i);
    });
  });
});
