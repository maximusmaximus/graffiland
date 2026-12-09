import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
  buildCalligraphySpraycanStamp,
  computeAdjacentCandidateSlots,
  computeSpraycanStrokeWidthPx,
  findBestAdjacentVoxelSlot,
  formatBlockSizeLabel,
  getBlockSizePresetsForTool,
  MAX_BLOCK_SCALE,
  normalizeBlockScale,
  normalizeSpraycanSizes,
  PENCIL_BLOCK_SIZE_PRESETS
} from '../shared/voxelStroke.mjs';
import {
  buildLockedPlaneFrame,
  buildPencilPlaneAnchorFromFace,
  describePencilFacePlane,
  signedDistanceToLockedPlane
} from '../shared/pencilPlane.mjs';
import { latLngToParcelLocalMeters, parcelLocalOffsetToWorldLatLng } from '../shared/sculpturePlacement.mjs';
import { computeObjectVoxelBoundsMeters } from '../shared/landVolume.mjs';
import { sanitizeVoxels } from '../server/services/moderation.mjs';
import { buildSculptureGlb } from '../shared/glb.mjs';
import { VOXEL_STEP } from '../shared/constants.mjs';
import {
  buildPendingPreviewSculpture,
  isUserPermittedPreviewOnParcel
} from '../client/src/utils/pendingApprovalPreview.js';
import { shouldShowFloorElevationButton } from '../client/src/utils/arLandHelpers.js';
import {
  computeCenterToolReticleMetrics,
  computeDrawTargetWidthPx,
  DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW,
  isInteractiveDrawTool
} from '../client/src/utils/toolReticleSizing.js';

const ROOT = path.resolve(process.cwd());
const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Mobile AR tools, Publish layout, in-land preview, scroll depth fades, Floor gate & crisp Details previews', () => {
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
      jsx: 'automatic',
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-assets-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({
              path: 'stub.css',
              namespace: 'stub-css'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub.url',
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
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.svg': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}_${Math.random()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.tmp-ar-ux-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.PointerEvent || dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
      putImageData: () => {},
      clearRect: () => {},
      drawImage: () => {}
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
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('1. computeScrollEdgeFade detects overflow above and below the fold accurately', async () => {
    const { computeScrollEdgeFade, default: ScrollEdgeFade } = await loadJsxModule(
      'client/src/components/ScrollEdgeFade.jsx'
    );
    assert.deepEqual(
      computeScrollEdgeFade({ scrollTop: 0, scrollHeight: 300, clientHeight: 300 }),
      { top: false, bottom: false }
    );
    assert.deepEqual(
      computeScrollEdgeFade({ scrollTop: 0, scrollHeight: 620, clientHeight: 300 }),
      { top: false, bottom: true }
    );
    assert.deepEqual(
      computeScrollEdgeFade({ scrollTop: 120, scrollHeight: 620, clientHeight: 300 }),
      { top: true, bottom: true }
    );
    assert.deepEqual(
      computeScrollEdgeFade({ scrollTop: 318, scrollHeight: 620, clientHeight: 300 }),
      { top: true, bottom: false }
    );

    const view = RTL.render(React.createElement(ScrollEdgeFade, { position: 'top', visible: true }));
    const fadeEl = view.getByTestId('scroll-edge-fade-top');
    assert.equal(fadeEl.getAttribute('data-visible'), 'true');
    assert.ok(fadeEl.classList.contains('is-visible'));
    assert.ok(fadeEl.classList.contains('is-top'));

    // Wired into ARLandInspectorPanel, PlotVisitView, PublishSculptureModal & ProfileModal
    for (const rel of [
      'client/src/components/studio/ARLandInspectorPanel.jsx',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/studio/PublishSculptureModal.jsx',
      'client/src/components/ProfileModal.jsx'
    ]) {
      const src = readRepo(rel);
      assert.match(src, /useScrollEdgeFade/, `${rel} should track vertical scroll overflow`);
      assert.match(src, /has-scroll-edge-fade/, `${rel} should render top/bottom depth fade gradients`);
    }
  });

  test('2. buildPendingPreviewSculpture rebases geohash-center offset (RIPEMPIRE case) and clamps inside permitted land bounds only', () => {
    const spiralParcel = {
      parcelId: 'GLAND-9R13GR6K',
      customName: "It's a spiral Land",
      ownerSub: 'google:115933089146422565011',
      frozen: false,
      requireApproval: false,
      bounds: { center: [39.723215103149414, -121.84610366821289] },
      centerLat: 39.72311,
      centerLng: -121.84598,
      volume: {
        centerLat: 39.72311,
        centerLng: -121.84598,
        widthMeters: 9.43,
        depthMeters: 9.43,
        heightMeters: 6.06,
        rotationDeg: 291.3
      }
    };

    // Case A: Exact RIPEMPIRE double-offset repro (payload.lat/lng at geohash bounds.center with compensating anchorOffset)
    const reqWithPayloadLat = {
      id: 'req-rip-1',
      status: 'pending',
      action: 'create_sculpture',
      parcelId: 'GLAND-9R13GR6K',
      requesterSub: 'google:115933089146422565011',
      payload: {
        title: 'RIPEMPIRE',
        modelFormat: 'glb',
        modelUrl: 'https://example.com/rip.glb',
        lat: 39.723215103149414,
        lng: -121.84610366821289,
        anchorOffset: { dx: -4.918, dy: 0, dz: 10.475, yaw: 0 }
      }
    };
    const previewA = buildPendingPreviewSculpture(reqWithPayloadLat, {
      parcels: [spiralParcel],
      currentUser: { id: 'google:115933089146422565011' }
    });
    assert.ok(previewA);
    assert.equal(previewA.previewPermittedOnParcel, true);
    assert.equal(previewA.previewRebasedToParcelCenter, true);
    const worldA = parcelLocalOffsetToWorldLatLng(
      previewA.lat,
      previewA.lng,
      previewA.anchorOffset.dx,
      previewA.anchorOffset.dz,
      spiralParcel.volume.rotationDeg
    );
    const localA = latLngToParcelLocalMeters(worldA.lat, worldA.lng, spiralParcel.volume);
    assert.ok(
      Math.abs(localA.baseX) <= spiralParcel.volume.widthMeters * 0.5 &&
        Math.abs(localA.baseZ) <= spiralParcel.volume.depthMeters * 0.5,
      `Expected rebased preview inside 9.43×9.43m parcel, got (${localA.baseX}, ${localA.baseZ})`
    );

    // Case B: Out-of-bounds offset with no payload.lat still clamps cleanly inside the permitted land
    const reqFarOffset = {
      id: 'req-far-2',
      status: 'pending',
      action: 'create_sculpture',
      parcelId: 'GLAND-9R13GR6K',
      payload: {
        title: 'Far Model',
        modelFormat: 'glb',
        modelUrl: 'https://example.com/far.glb',
        anchorOffset: { dx: 25, dy: 14, dz: -18, yaw: 0 }
      }
    };
    const previewB = buildPendingPreviewSculpture(reqFarOffset, {
      parcels: [spiralParcel],
      currentUser: { id: 'google:115933089146422565011' }
    });
    assert.equal(previewB.previewClampedToParcelBounds, true);
    assert.ok(Math.abs(previewB.anchorOffset.dx) < spiralParcel.volume.widthMeters * 0.5);
    assert.ok(Math.abs(previewB.anchorOffset.dz) < spiralParcel.volume.depthMeters * 0.5);
    assert.ok(previewB.anchorOffset.dy < spiralParcel.volume.heightMeters);

    // Case C: Non-owner on frozen or restricted land is NOT permitted to force preview inside parcel
    const frozenParcel = { ...spiralParcel, frozen: true };
    assert.equal(
      isUserPermittedPreviewOnParcel(reqFarOffset, frozenParcel, { currentUser: { id: 'google:other' } }),
      false
    );
    const reqUnpermitted = {
      id: 'req-unperm-3',
      status: 'pending',
      action: 'create_sculpture',
      parcelId: 'GLAND-9R13GR6K',
      payload: {
        title: 'Visitor Model',
        modelFormat: 'glb',
        modelUrl: 'https://example.com/v.glb',
        lat: 39.724,
        lng: -121.847,
        anchorOffset: { dx: 12, dy: 0, dz: 0, yaw: 0 }
      }
    };
    const previewC = buildPendingPreviewSculpture(reqUnpermitted, {
      parcels: [frozenParcel],
      currentUser: { id: 'google:other' }
    });
    assert.equal(previewC.previewPermittedOnParcel, false);
    assert.equal(previewC.lat, 39.724);
    assert.equal(previewC.anchorOffset.dx, 12);
  });

  test('3. PublishSculptureModal groups Wallet & Passkey inside a Security fold-down, pairs Publish with Agent Prompt, and renders Save Draft as disk icon only', async () => {
    const src = readRepo('client/src/components/studio/PublishSculptureModal.jsx');
    // Structure check + verify WebAuthn & Security row markup
    assert.match(src, /data-testid="publish-security-disclosure"/);
    assert.match(src, /data-testid="publish-security-toggle"/);
    assert.match(src, /data-testid="publish-security-row"/);
    assert.match(src, /data-testid="publish-primary-actions-row"/);
    assert.match(src, /data-testid="publish-agent-prompt-btn"/);
    assert.match(src, /<span>Agent Prompt<\/span>/);
    assert.match(src, /data-testid="publish-save-draft-btn"/);
    assert.match(src, /aria-label="Save Draft"/);
    assert.doesNotMatch(src, /<span>Save Draft<\/span>/);

    // Runtime render verifying collapsed-by-default Security fold-down expands to show Wallet & Passkey on one row
    globalThis.window.PublicKeyCredential = function PublicKeyCredential() {};
    Object.defineProperty(globalThis.navigator, 'credentials', {
      value: { create: async () => null, get: async () => null },
      configurable: true
    });
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );
    const view = RTL.render(
      React.createElement(PublishSculptureModal, {
        user: {
          id: 'u1',
          username: 'bigdog',
          walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5',
          custodialWallet: { address: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5' }
        },
        passkeyCount: 2,
        voxels: [{ x: 0, y: 0, z: -1, color: '#00f5d4', material: 'matte', scale: 1 }],
        title: 'Squiggle my Wiggle',
        setTitle: () => {},
        description: '',
        setDescription: () => {},
        termsAccepted: true,
        setTermsAccepted: () => {},
        publishing: true,
        draftsBusy: false,
        mcpPairingsState: { mcpActive: true, activePairing: { code: 'GLP-1234' } },
        onSubmitPublish: (e) => e?.preventDefault?.(),
        onCopyAgentPublishPrompt: () => {},
        onManualSaveDraft: () => {},
        onEnrollPasskey: async () => {},
        onClose: () => {}
      })
    );

    // Security starts collapsed
    const secToggle = view.getByTestId('publish-security-toggle');
    assert.equal(secToggle.getAttribute('aria-expanded'), 'false');
    assert.match(secToggle.textContent, /Security/);
    assert.equal(view.queryByTestId('publish-security-row'), null);

    // Expanding shows Wallet and Passkey inside the same horizontal row container
    RTL.fireEvent.click(secToggle);
    assert.equal(secToggle.getAttribute('aria-expanded'), 'true');
    const secRow = view.getByTestId('publish-security-row');
    assert.ok(secRow.textContent.includes('Wallet'));
    assert.ok(secRow.querySelector('[data-testid="publish-passkey-btn"]'));

    // Primary row shares Publish/Publishing, Agent Prompt (with SVG copy icon), and disk-only Save Draft
    const actionRow = view.getByTestId('publish-primary-actions-row');
    const submitBtn = view.getByTestId('publish-submit-btn');
    const agentBtn = view.getByTestId('publish-agent-prompt-btn');
    const draftBtn = view.getByTestId('publish-save-draft-btn');
    assert.ok(actionRow.contains(submitBtn));
    assert.ok(actionRow.contains(agentBtn));
    assert.ok(actionRow.contains(draftBtn));
    assert.equal(agentBtn.textContent.trim(), 'Agent Prompt');
    assert.ok(agentBtn.querySelector('svg'), 'Agent Prompt button must include a copy SVG icon');
    assert.equal(draftBtn.textContent.trim(), '', 'Save Draft button must render icon only (no visible label text)');
    assert.equal(draftBtn.getAttribute('aria-label'), 'Save Draft');
  });

  test('4. Draw target area is 65vw across draw tools, Pencil supports up to 10x + 6-direction attach planes, Switch Plane popup is hidden, and experimental Spraycan tapers small->big with 3D thickness', async () => {
    // 4a. 65vw target sizing across Pencil, future Pen, Brush, Spraycan, Eraser, Stack
    assert.equal(DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW, 65);
    assert.equal(computeDrawTargetWidthPx(400), 260);
    for (const t of ['pencil', 'pen', 'brush', 'spraycan', 'erase', 'stack']) {
      assert.equal(isInteractiveDrawTool(t), true, `${t} must share the 65vw interactive draw zone`);
    }
    assert.equal(isInteractiveDrawTool('preview'), false);

    // 4b. Pencil scale reaches 10× across presets, normalizer, sanitizer, volume bounds, and GLB export
    assert.equal(MAX_BLOCK_SCALE, 10);
    assert.equal(normalizeBlockScale(10), 10);
    assert.equal(normalizeBlockScale(14), 10);
    assert.equal(formatBlockSizeLabel(10), '10×');
    assert.equal(getBlockSizePresetsForTool('pencil'), PENCIL_BLOCK_SIZE_PRESETS);
    assert.ok(PENCIL_BLOCK_SIZE_PRESETS.some((p) => p.scale === 10));

    const prevDiams = PENCIL_BLOCK_SIZE_PRESETS.map(
      (p) => computeCenterToolReticleMetrics({ tool: 'pencil', blockSize: p.scale, depthMeters: 1.8 }).diameterPx
    );
    for (let i = 1; i < prevDiams.length; i += 1) {
      assert.ok(
        prevDiams[i] > prevDiams[i - 1],
        `Pencil reticle diameter must increase strictly through 10×: ${JSON.stringify(prevDiams)}`
      );
    }

    const san = sanitizeVoxels([{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'matte', scale: 10 }]);
    assert.equal(san.errors.length, 0);
    assert.equal(san.cleanVoxels[0].scale, 10);
    const vol = computeObjectVoxelBoundsMeters(san.cleanVoxels);
    assert.ok(vol.widthMeters >= VOXEL_STEP * 10 - 0.001, `Expected 10× width >= 0.5m, got ${vol.widthMeters}`);
    const glb = buildSculptureGlb(san.cleanVoxels);
    assert.ok(glb && glb.byteLength > 100);

    // 4c. 6-direction stacking preview slots include face normals & produce locked face anchors for all 6 faces
    const originVoxel = { x: 0, y: 0, z: -2, scale: 2 };
    const slots = computeAdjacentCandidateSlots([originVoxel], { step: VOXEL_STEP, blockScale: 2 });
    assert.equal(slots.length, 6);
    for (const s of slots) {
      assert.equal(Math.abs(s.nx) + Math.abs(s.ny) + Math.abs(s.nz), 1);
      const anchor = buildPencilPlaneAnchorFromFace({
        parentVoxel: originVoxel,
        normal: { x: s.nx, y: s.ny, z: s.nz },
        face: s.face,
        step: VOXEL_STEP
      });
      assert.equal(anchor.locked, true);
      assert.ok(describePencilFacePlane({ x: s.nx, y: s.ny, z: s.nz }, s.face).length > 0);
      const frame = buildLockedPlaneFrame(anchor, { step: VOXEL_STEP, blockScale: 2 });
      assert.ok(Math.abs(signedDistanceToLockedPlane(s, frame)) <= 0.002);
    }

    const bestUp = findBestAdjacentVoxelSlot({
      rayOrigin: { x: 0, y: 0.1, z: 0 },
      rayDir: { x: 0, y: 0, z: -1 },
      voxels: [originVoxel],
      step: VOXEL_STEP,
      blockScale: 2
    });
    assert.ok(bestUp && Math.abs(bestUp.nx) + Math.abs(bestUp.ny) + Math.abs(bestUp.nz) === 1);

    // 4d. Switch Plane popup bar is no longer rendered inside MobileStudio
    const mobileSrc = readRepo('client/src/components/MobileStudio.jsx');
    assert.doesNotMatch(mobileSrc, /<PencilPlaneBar\b/);

    // 4e. Experimental Spraycan calligraphy taper math (starts small -> swells to big, slight 3D depth)
    assert.deepEqual(normalizeSpraycanSizes(8, 2), { startPx: 8, endPx: 2, smallPx: 2, bigPx: 8 });
    const wStart = computeSpraycanStrokeWidthPx({ strokeDistanceM: 0, rampDistanceM: 1, startPx: 1, endPx: 8 });
    const wMid = computeSpraycanStrokeWidthPx({ strokeDistanceM: 0.5, rampDistanceM: 1, startPx: 1, endPx: 8 });
    const wEnd = computeSpraycanStrokeWidthPx({ strokeDistanceM: 1.0, rampDistanceM: 1, startPx: 1, endPx: 8 });
    assert.equal(wStart.widthPx, 1);
    assert.ok(wMid.widthPx > wStart.widthPx && wMid.widthPx < wEnd.widthPx);
    assert.equal(wEnd.widthPx, 8);

    const startStamp = buildCalligraphySpraycanStamp({
      center: { x: 0, y: 0, z: -1.5 },
      startDistanceM: 0,
      rampDistanceM: 0.8,
      startPx: 1,
      endPx: 7,
      thicknessLayers: 2
    });
    const endStamp = buildCalligraphySpraycanStamp({
      center: { x: 0.85, y: 0, z: -1.5 },
      startDistanceM: 0.85,
      rampDistanceM: 0.8,
      startPx: 1,
      endPx: 7,
      thicknessLayers: 2
    });
    assert.ok(startStamp.path.length === 2, `1px × 2 depth layers should emit 2 voxels, got ${startStamp.path.length}`);
    assert.ok(endStamp.path.length > startStamp.path.length * 4, 'End of tapered calligraphy stroke must be much wider than start');
    const uniqueZ = new Set(startStamp.path.map((v) => v.z));
    assert.equal(uniqueZ.size, 2, 'Calligraphy Spraycan ribbon should carry slight 2-layer 3D thickness');

    // 4f. UI renders 65vw target reticle + Spraycan Experimental badge & dual size controls
    const { default: ToolCenterReticle } = await loadJsxModule(
      'client/src/components/studio/ToolCenterReticle.jsx'
    );
    const { default: StudioDockDrawer } = await loadJsxModule(
      'client/src/components/studio/StudioDockDrawer.jsx'
    );
    const { default: ToolCarouselBar } = await loadJsxModule(
      'client/src/components/studio/ToolCarouselBar.jsx'
    );

    const retView = RTL.render(
      React.createElement(ToolCenterReticle, {
        tool: 'spraycan',
        spraycanStartPx: 2,
        spraycanEndPx: 8,
        surfaceAnchor: null
      })
    );
    const retEl = retView.getByTestId('tool-center-reticle');
    assert.equal(retEl.style.width, '65vw');
    assert.equal(retEl.getAttribute('data-target-width-vw'), '65');
    assert.ok(retView.getByTestId('spraycan-max-ring'));
    cleanup();

    const dockSpray = RTL.render(
      React.createElement(StudioDockDrawer, {
        dockOpen: true,
        onToggleDock: () => {},
        tool: 'spraycan',
        spraycanStartPx: 2,
        spraycanEndPx: 9,
        color: '#00f5d4',
        material: 'matte',
        reachMeters: 1.8
      })
    );
    assert.equal(dockSpray.getByTestId('dock-spraycan-experimental-badge').textContent, 'Experimental');
    assert.equal(dockSpray.getByTestId('spraycan-taper-summary').textContent, '2px → 9px');
    assert.ok(dockSpray.getByTestId('spraycan-start-px-slider'));
    assert.ok(dockSpray.getByTestId('spraycan-end-px-slider'));
    cleanup();

    const dockPencil = RTL.render(
      React.createElement(StudioDockDrawer, {
        dockOpen: true,
        onToggleDock: () => {},
        tool: 'pencil',
        blockSize: 10,
        color: '#00f5d4',
        material: 'matte',
        reachMeters: 1.8
      })
    );
    assert.ok(dockPencil.getByTestId('block-size-10x'));
    assert.equal(dockPencil.getByTestId('pencil-block-size-slider').getAttribute('max'), '10');
    cleanup();

    const carouselView = RTL.render(
      React.createElement(ToolCarouselBar, {
        activeKeyTool: 'spraycan',
        toolAvailability: { spraycan: { usable: true, reason: '' } },
        canTouch: true,
        swipeDragPx: 0,
        isDraggingKey: false,
        painting: false,
        mode: 'draw',
        dockOpen: false,
        voxelsLength: 0,
        spraycanStartPx: 1,
        spraycanEndPx: 6,
        onOpenPaletteOptions: () => {}
      })
    );
    assert.equal(
      carouselView.getByTestId('tool-caption-experimental-badge').textContent,
      'Experimental'
    );
    assert.ok(carouselView.getByTestId('spraycan-taper-quick-pill'));
    cleanup();

    // 4g. useVoxelBrush unlocked Pencil ray against an existing voxel face previews outward 6-dir attachment + anchor
    const { useVoxelBrush } = await loadJsxModule('client/src/hooks/useVoxelBrush.js');
    const cam = new THREE.PerspectiveCamera(65, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -2);
    cam.updateMatrixWorld(true);
    const boxMesh = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1));
    boxMesh.position.set(0, 0, -2);
    boxMesh.userData.voxel = { x: 0, y: 0, z: -2, scale: 2 };
    boxMesh.updateMatrixWorld(true);
    const draftGroup = new THREE.Group();
    draftGroup.add(boxMesh);
    const hostEl = globalThis.document.createElement('div');
    hostEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 800 });

    let hookApi = null;
    function Harness() {
      hookApi = useVoxelBrush({
        config: { policy: { maxVoxels: 4096 } },
        initialDraft: {
          voxels: [{ x: 0, y: 0, z: -2, scale: 2, color: '#00f5d4', material: 'matte' }],
          blockSize: 2
        },
        user: { id: 'u-p' },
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
        showTemporaryHint: () => {},
        canvasHostRef: { current: hostEl },
        cameraRef: { current: cam },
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
      return null;
    }
    RTL.render(React.createElement(Harness));
    await RTL.act(async () => {
      hookApi.selectKeyTool('pencil');
      hookApi.setSurfaceAnchor(null);
    });
    const attachPreview = hookApi.computeTargetVoxel(false);
    assert.equal(attachPreview.action, 'add');
    assert.equal(attachPreview.z, -1.9, 'Unlocked Pencil aiming at front +Z face of z=-2 (2×) voxel should preview attached z=-1.9');
    assert.ok(attachPreview.attachAnchor && attachPreview.attachAnchor.nz > 0.9);
    assert.equal(attachPreview.nearbySlots.length, 5, 'Remaining 5 cardinal stacking faces should be exposed for real-time preview');
  });

  test('5. Floor icon is hidden at ground level / low altitude confidence and shown only when deduced above ground or manually offset', () => {
    // Ground level same-plane -> hidden
    assert.equal(
      shouldShowFloorElevationButton({
        parcelId: 'GLAND-9R13GR6K',
        hasStepHandler: true,
        activeLandVerticalFrame: {
          source: 'same-plane',
          confidenceOk: false,
          datumCompatible: true,
          autoDeltaY: 0,
          manualDeltaY: 0
        }
      }),
      false
    );

    // Noisy unconfident altitude -> hidden
    assert.equal(
      shouldShowFloorElevationButton({
        parcelId: 'GLAND-9R13GR6K',
        hasStepHandler: true,
        activeLandVerticalFrame: {
          source: 'gps-auto',
          confidenceOk: false,
          datumCompatible: true,
          autoDeltaY: -4.2,
          manualDeltaY: 0
        }
      }),
      false
    );

    // Confident upstairs reading (land sits 3.2m below viewer => autoDeltaY = -3.2) -> shown
    assert.equal(
      shouldShowFloorElevationButton({
        parcelId: 'GLAND-9R13GR6K',
        hasStepHandler: true,
        activeLandVerticalFrame: {
          source: 'gps-auto',
          confidenceOk: true,
          datumCompatible: true,
          autoDeltaY: -3.2,
          manualDeltaY: 0
        }
      }),
      true
    );

    // User already below land (ground floor looking up, autoDeltaY = +3.5) -> hidden
    assert.equal(
      shouldShowFloorElevationButton({
        parcelId: 'GLAND-9R13GR6K',
        hasStepHandler: true,
        activeLandVerticalFrame: {
          source: 'gps-auto',
          confidenceOk: true,
          datumCompatible: true,
          autoDeltaY: 3.5,
          manualDeltaY: 0
        }
      }),
      false
    );

    // Existing non-zero manual floor offset -> stays shown so user can reset back to ground
    assert.equal(
      shouldShowFloorElevationButton({
        parcelId: 'GLAND-9R13GR6K',
        hasStepHandler: true,
        activeLandVerticalFrame: {
          source: 'manual',
          confidenceOk: false,
          datumCompatible: false,
          autoDeltaY: 0,
          manualDeltaY: -3.0
        }
      }),
      true
    );
  });

  test('6. Square SculptureThumbnail removes min-height: 96px sliver bug and PlotVisitView renders zoomed-in artwork previews', async () => {
    const css = readRepo('client/src/styles.css');
    assert.doesNotMatch(
      css,
      /\.gallery-thumb-frame\.is-square,\s*\.desktop-gallery-card\s+\.gallery-thumb-frame\s*\{\s*aspect-ratio:\s*1\s*\/\s*1;\s*min-height:\s*96px;/,
      '.gallery-thumb-frame.is-square must not inherit min-height: 96px that stretched pill/row thumbs into skinny vertical slivers'
    );
    assert.match(css, /\.plot-details-art-grid/);

    const { default: SculptureThumbnail } = await loadJsxModule(
      'client/src/components/SculptureThumbnail.jsx'
    );
    const thumbView = RTL.render(
      React.createElement(SculptureThumbnail, {
        sculpture: {
          id: 'sc-spiral',
          title: "It's a spiral",
          modelType: 'voxel',
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
        },
        variant: 'square',
        size: 26,
        allowWebgl: false,
        testId: 'pill-thumb'
      })
    );
    const frame = thumbView.getByTestId('pill-thumb');
    assert.equal(frame.style.width, '26px');
    assert.equal(frame.style.height, '26px');
    assert.equal(frame.style.minWidth, '26px');
    assert.equal(frame.style.minHeight, '26px');

    const plotSrc = readRepo('client/src/components/PlotVisitView.jsx');
    assert.match(plotSrc, /data-testid="plot-details-artworks-grid"/);
    assert.match(plotSrc, /data-testid="plot-details-art-card"/);
    assert.match(plotSrc, /testId="plot-tab-preview-thumb"/);
  });
});
