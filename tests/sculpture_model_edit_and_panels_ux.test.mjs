import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';
import {
  GIZMO_FACE_BALL_FACES,
  computeTiltRotationFromDrag,
  selectPerpendicularTiltBars
} from '../client/src/utils/gizmoFaceDrag.js';
import { validateTransferDestination } from '../client/src/utils/transferValidation.js';
import {
  MODEL_VIEW_3D_MAP_THRESHOLD_FT,
  MODEL_VIEW_3D_MAP_THRESHOLD_METERS,
  formatIrlChatMessageCount,
  shouldShowModelView3dMap
} from '../client/src/utils/sculpturePanelHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function buildFixture({
  baseDimensions = { width: 2.0, height: 2.0, depth: 2.0 },
  chatMessageCount = 7
} = {}) {
  const parcel = {
    parcelId: 'GLAND-UX-1',
    customName: 'Neon Alley',
    description: 'Downtown mural corner',
    ownerSub: 'u-owner-1',
    lat: 39.7285,
    lng: -121.8375,
    widthMeters: 25,
    depthMeters: 25,
    heightMeters: 18,
    frozen: false,
    chatSummary: { initialized: true, messageCount: chatMessageCount }
  };
  const sculpture = {
    id: 'sc-ux-1',
    title: 'Chrome Dragon',
    description: 'A giant floating chrome dragon',
    parcelId: parcel.parcelId,
    parcelName: parcel.customName,
    creatorSub: 'u-owner-1',
    creatorUsername: 'maxartist',
    ownerAddress: '0x1111111111111111111111111111111111111111',
    recipientAddress: '0x1111111111111111111111111111111111111111',
    lat: parcel.lat,
    lng: parcel.lng,
    accuracy: 4,
    altitude: 62,
    heading: 180,
    timezone: 'America/Los_Angeles',
    voxelCount: 240,
    voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
    baseDimensions,
    anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 },
    polScore: 96,
    proofHash: '0xproofhash1234567890abcdef',
    proofOfLocation: {
      geoInfo: { displayName: 'Chico, CA' },
      solar: { regime: 'daylight', solarAltitudeDeg: 42, solarAzimuthDeg: 210 },
      sensors: {
        opticalFlowCorrelation: 0.94,
        horizonLuminance: 188,
        visualDHash: 'a1b2c3d4e5f6',
        ambientPalette: ['#00f5d4', '#ff1f8f'],
        cameraFrames: 48,
        gyroSamples: 120,
        gpsSampleCount: 5
      }
    },
    chain: {
      chainId: 46630,
      chainName: 'Robinhood Chain Testnet',
      contractAddress: '0x2222222222222222222222222222222222222222',
      tokenId: 42,
      txHash: '0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      royaltyPercent: 5,
      royaltyBps: 500,
      simulated: true
    },
    ipfs: {
      metadataUri: 'ipfs://bafytestmeta123',
      gatewayUrl: '/api/ipfs/bafytestmeta123'
    },
    chatSummary: { initialized: true, messageCount: chatMessageCount },
    pinSummary: { pinCount: 2 }
  };
  const user = {
    id: 'u-owner-1',
    username: 'maxartist',
    walletAddress: '0x1111111111111111111111111111111111111111'
  };
  return { parcel, sculpture, user };
}

describe('Model Editing Gizmo (Perpendicular Tilt Bars & 5 Red Face Balls without Stem)', () => {
  test('1. Red move balls exist on strictly the 5 non-bottom faces and red elevation stem is removed', () => {
    const ids = GIZMO_FACE_BALL_FACES.map((f) => f.id);
    assert.deepEqual(ids.sort(), ['back', 'front', 'left', 'right', 'top']);
    assert.ok(!ids.includes('bottom'), 'Bottom face must NOT receive a red ball');

    const viewerSrc = fs.readFileSync(
      path.join(ROOT, 'client', 'src', 'components', 'SculptureViewer3D.jsx'),
      'utf8'
    );
    assert.ok(viewerSrc.includes('GIZMO_FACE_BALL_FACES'));
    assert.ok(viewerSrc.includes('gizmoFaceBall: true'));
    assert.ok(viewerSrc.includes("gizmoRole: 'tilt'"));
    assert.ok(!viewerSrc.includes('const stemLen ='), 'Red elevation stem must be removed');
    assert.ok(!viewerSrc.includes('const topBall ='), 'Floating top stem ball must be removed');
  });

  test('2. selectPerpendicularTiltBars tracks which horizontal bars are perpendicular to camera across 360 deg', () => {
    // Camera at +Z looking toward origin -> front/back bars along X are perpendicular to gaze
    const frontView = selectPerpendicularTiltBars([0, 2, 6], [0, 0, 0], 0);
    assert.equal(frontView.primaryAxis, 'x');
    assert.equal(frontView.isXActive, true);
    assert.equal(frontView.isZActive, false);

    // Camera orbits to +X looking toward origin -> left/right bars along Z are now perpendicular
    const sideView = selectPerpendicularTiltBars([6, 2, 0], [0, 0, 0], 0);
    assert.equal(sideView.primaryAxis, 'z');
    assert.equal(sideView.isZActive, true);
    assert.equal(sideView.isXActive, false);

    // Model rotated 90 deg yaw while camera stays at +Z -> local Z bars now align along world X (perpendicular!)
    const yawedFront = selectPerpendicularTiltBars([0, 2, 6], [0, 0, 0], Math.PI / 2);
    assert.equal(yawedFront.primaryAxis, 'z');
    assert.equal(yawedFront.isZActive, true);
  });

  test('3. computeTiltRotationFromDrag tilts up/down intuitively from camera angle and matches Three.js YXZ Euler', () => {
    // Front camera at +Z looking -Z; grabbing closer front bar (z=+1) and dragging UP lifts front up (negative pitch)
    const frontDragUp = computeTiltRotationFromDrag({
      startYaw: 0,
      startPitch: 0,
      startRoll: 0,
      barAxisWorld: [1, 0, 0],
      barOffsetFromCenter: [0, 0, 1],
      camViewXZ: [0, 0, -1],
      deltaY: 1.0,
      tiltRadiusMeters: 1.0
    });
    assert.ok(frontDragUp.pitch < -30, `Expected negative pitch lifting front up, got ${frontDragUp.pitch}`);
    assert.equal(Math.round(frontDragUp.roll), 0);

    // Verify front point (0, 0, 1) actually rises (+Y) under Three.js YXZ rotator
    const frontPt = new THREE.Vector3(0, 0, 1).applyEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(frontDragUp.pitch),
        THREE.MathUtils.degToRad(frontDragUp.yaw),
        THREE.MathUtils.degToRad(frontDragUp.roll),
        'YXZ'
      )
    );
    assert.ok(frontPt.y > 0.5, `Front bar point should rise upward (+Y), got y=${frontPt.y}`);

    // Dragging farther back bar (z=-1) UP lifts back point (0, 0, -1) upward
    const backDragUp = computeTiltRotationFromDrag({
      startYaw: 0,
      startPitch: 0,
      startRoll: 0,
      barAxisWorld: [1, 0, 0],
      barOffsetFromCenter: [0, 0, -1],
      camViewXZ: [0, 0, -1],
      deltaY: 1.0,
      tiltRadiusMeters: 1.0
    });
    const backPt = new THREE.Vector3(0, 0, -1).applyEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(backDragUp.pitch),
        THREE.MathUtils.degToRad(backDragUp.yaw),
        THREE.MathUtils.degToRad(backDragUp.roll),
        'YXZ'
      )
    );
    assert.ok(backPt.y > 0.5, `Back bar point should rise upward (+Y), got y=${backPt.y}`);

    // Side camera at +X looking -X; grabbing right bar (x=+1) and dragging UP tilts sideways (+roll) lifting right edge up
    const sideDragUp = computeTiltRotationFromDrag({
      startYaw: 0,
      startPitch: 0,
      startRoll: 0,
      barAxisWorld: [0, 0, 1],
      barOffsetFromCenter: [1, 0, 0],
      camViewXZ: [-1, 0, 0],
      deltaY: 1.0,
      tiltRadiusMeters: 1.0
    });
    const rightPt = new THREE.Vector3(1, 0, 0).applyEuler(
      new THREE.Euler(
        THREE.MathUtils.degToRad(sideDragUp.pitch),
        THREE.MathUtils.degToRad(sideDragUp.yaw),
        THREE.MathUtils.degToRad(sideDragUp.roll),
        'YXZ'
      )
    );
    assert.ok(rightPt.y > 0.5, `Right bar point should rise upward (+Y), got y=${rightPt.y}`);
    assert.ok(Math.abs(sideDragUp.roll) > 30, `Expected significant roll tilt from side view, got ${sideDragUp.roll}`);
  });
});

describe('Pure Helpers — Large Artwork >25 ft 3D Map Threshold, Transfer Validation & IRL Chat Count', () => {
  test('4. shouldShowModelView3dMap activates strictly above 25 feet (7.62 m) when coordinates exist', () => {
    assert.equal(MODEL_VIEW_3D_MAP_THRESHOLD_FT, 25);
    assert.ok(Math.abs(MODEL_VIEW_3D_MAP_THRESHOLD_METERS - 7.62) < 0.001);
    assert.equal(shouldShowModelView3dMap({ dims: { w: 7.62, h: 2, d: 2 }, hasCoords: true }), false);
    assert.equal(shouldShowModelView3dMap({ dims: { w: 6.0, h: 3.0, d: 4.0 }, hasCoords: true }), false);
    assert.equal(shouldShowModelView3dMap({ dims: { w: 8.2, h: 2.0, d: 2.0 }, hasCoords: true }), true);
    assert.equal(shouldShowModelView3dMap({ dims: { w: 2.0, h: 9.0, d: 2.0 }, hasCoords: true }), true);
    assert.equal(shouldShowModelView3dMap({ dims: { w: 12.0, h: 2.0, d: 2.0 }, hasCoords: false }), false);
  });

  test('5. validateTransferDestination validates EVM/Robinhood Chain addresses, checksums, zero & self guards', () => {
    const owner = '0x1111111111111111111111111111111111111111';
    const validLower = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const zero = '0x0000000000000000000000000000000000000000';
    const dead = '0x000000000000000000000000000000000000dEaD';

    assert.equal(validateTransferDestination({ toAddress: '', ownerAddress: owner }).empty, true);
    assert.match(
      validateTransferDestination({ toAddress: 'abc123', ownerAddress: owner }).error,
      /must start with 0x/i
    );
    assert.match(
      validateTransferDestination({ toAddress: '0x1234', ownerAddress: owner }).error,
      /42 characters/i
    );
    assert.match(
      validateTransferDestination({ toAddress: '0x' + 'g'.repeat(40), ownerAddress: owner }).error,
      /non-hex/i
    );
    // Bad mixed-case EIP-55 checksum
    assert.match(
      validateTransferDestination({
        toAddress: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeE',
        ownerAddress: owner
      }).error,
      /checksum/i
    );
    assert.match(
      validateTransferDestination({ toAddress: zero, ownerAddress: owner }).error,
      /zero address/i
    );
    assert.match(
      validateTransferDestination({ toAddress: owner, ownerAddress: owner }).error,
      /already the current owner/i
    );

    const okRes = validateTransferDestination({
      toAddress: `  ${validLower}  `,
      ownerAddress: owner,
      chainName: 'Robinhood Chain Testnet',
      chainId: 46630
    });
    assert.equal(okRes.valid, true);
    assert.equal(okRes.normalizedAddress, '0xaAaAaAaaAaAaAaaAaAAAAAAAAaaaAaAaAaaAaaAa');
    assert.equal(okRes.error, '');

    const deadRes = validateTransferDestination({ toAddress: dead, ownerAddress: owner });
    assert.equal(deadRes.valid, true);
    assert.match(deadRes.warning, /burn address/i);

    assert.equal(formatIrlChatMessageCount(0), '0 messages on this land');
    assert.equal(formatIrlChatMessageCount(1), '1 message on this land');
    assert.equal(formatIrlChatMessageCount(14), '14 messages on this land');
  });
});

describe('SculptureModal Refactored Panels & Model View UX (React + jsdom)', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.ui-sc-panels-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close?.();
    if (outTmpDir && fs.existsSync(outTmpDir)) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('6. Overview is first panel with "More" stats foldout, Modify starts closed & opens on model click, Metadata nests Proof of Location, Transfer is separate below, and IRL Chat shows in-person lock + message count', async () => {
    const { default: SculptureModal } = await loadJsxModule('client/src/components/SculptureModal.jsx');
    const { parcel, sculpture, user } = buildFixture({ chatMessageCount: 7 });

    const apiCalls = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = opts.method || 'GET';
      apiCalls.push({ method, url: u, body: opts.body ? JSON.parse(opts.body) : null });
      if (u.includes(`/api/lands/${parcel.parcelId}/update`) && method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            parcel: { ...parcel, customName: body.customName, description: body.curationNote }
          })
        };
      }
      if (u.includes(`/api/lands/${parcel.parcelId}`)) {
        return { ok: true, status: 200, json: async () => ({ parcel, sculptures: [sculpture] }) };
      }
      if (u.includes(`/api/sculptures/${sculpture.id}/transfer`) && method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            transfer: {
              toAddress: body.toAddress,
              txHash: '0x9999999999999999999999999999999999999999999999999999999999999999',
              method: 'embedded'
            },
            sculpture: {
              ...sculpture,
              ownerAddress: body.toAddress,
              recipientAddress: body.toAddress
            }
          })
        };
      }
      if (u.includes(`/api/sculptures/${sculpture.id}`) && method === 'PUT') {
        const body = JSON.parse(opts.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            sculpture: { ...sculpture, title: body.title, description: body.description }
          })
        };
      }
      if (u.includes(`/api/sculptures/${sculpture.id}`)) {
        return { ok: true, status: 200, json: async () => ({ sculpture }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture,
          user,
          config: { chain: { network: { name: 'Robinhood Chain Testnet', explorerUrl: 'https://explorer.testnet.chain.robinhood.com' } } },
          isDesktop: true,
          allParcels: [parcel],
          allSculptures: [sculpture],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('sculpture-overview-panel'));
      });

      // (A) Panel Order: Overview is FIRST inside sculpture-scroll-body, followed by Save Artwork Changes (open by default), Modify, Metadata (collapsed), Transfer (collapsed) — NO Chat panel on objects (Land-only!)
      const scrollBody = view.getByTestId('sculpture-scroll-body');
      const overviewEl = view.getByTestId('sculpture-overview-panel');
      const savePanelEl = view.getByTestId('sculpture-save-panel');
      const modifyEl = view.getByTestId('sculpture-transform-studio');
      assert.equal(view.queryByTestId('sculpture-irl-chat-panel'), null, 'Chat is Land-only — SculptureModal must not render IRL Chat on objects');
      const metadataEl = view.getByTestId('sculpture-metadata-panel');
      const transferEl = view.getByTestId('sculpture-transfer-panel');
      assert.equal(scrollBody.firstElementChild, overviewEl, 'Overview must be the first panel');
      assert.ok(overviewEl.compareDocumentPosition(savePanelEl) & 4);
      assert.ok(savePanelEl.compareDocumentPosition(modifyEl) & 4);
      assert.equal(savePanelEl.getAttribute('data-save-panel-open'), 'true');
      assert.ok(savePanelEl.contains(view.getByTestId('sculpture-save-transform-btn')));
      assert.ok(!modifyEl.contains(view.getByTestId('sculpture-save-transform-btn')));
      assert.ok(modifyEl.compareDocumentPosition(metadataEl) & 4);
      assert.ok(metadataEl.compareDocumentPosition(transferEl) & 4);

      // (B) Overview heading, top-right map "(i)" hides name/GPS, no top Tx button, and "More" unfolds stats
      assert.ok(overviewEl.textContent.includes('Overview'));
      assert.ok(!overviewEl.textContent.includes('Location & Virtual Land'));
      assert.equal(view.queryByTestId('overview-tx-btn'), null, 'Top Tx button should be hidden');
      assert.ok(view.getByTestId('overview-map-info-corner'), 'Map name & GPS should live in top-right (i)');
      assert.equal(view.queryByTestId('overview-more-stats'), null, 'Extra stats should start folded under More');
      RTL.fireEvent.click(view.getByTestId('overview-more-toggle'));
      const moreStats = view.getByTestId('overview-more-stats');
      assert.ok(moreStats.textContent.includes('Coordinates'));
      assert.ok(moreStats.textContent.includes('Solar Regime'));

      // (C) Modify starts CLOSED, renamed to "Modify", and opens when clicking the 3D model
      assert.equal(modifyEl.getAttribute('data-modify-open'), 'false');
      assert.ok(!modifyEl.textContent.includes('Modify, Scale & Move Artwork'));
      assert.equal(view.queryByTestId('sculpture-scale-slider'), null);
      assert.equal(view.getByTestId('sculpture-viewer-3d').getAttribute('data-face-balls'), '5');
      assert.equal(view.getByTestId('sculpture-viewer-3d').getAttribute('data-red-stem'), 'removed');
      RTL.fireEvent.click(view.getByTestId('sculpture-viewer-canvas-host'));
      assert.equal(modifyEl.getAttribute('data-modify-open'), 'true');
      assert.ok(view.getByTestId('sculpture-scale-slider'), 'Clicking the model must open Modify sliders');

      // (D) Top Inline Name + Desc Panel is separate from Modify; clicking off (blur) auto-saves Model and Land
      const identityPanel = view.getByTestId('sculpture-identity-panel');
      assert.ok(!modifyEl.contains(identityPanel), 'Name & Desc panel must be separate from Modify');

      const modelNameInput = view.getByTestId('inline-model-name-input');
      const modelDescInput = view.getByTestId('inline-model-desc-input');
      RTL.fireEvent.change(modelNameInput, { target: { value: 'Golden Phoenix' } });
      RTL.fireEvent.change(modelDescInput, { target: { value: 'Updated phoenix description' } });
      await RTL.act(async () => {
        RTL.fireEvent.blur(modelDescInput);
      });
      await RTL.waitFor(() => {
        const putSc = apiCalls.find((c) => c.method === 'PUT' && c.url.includes(`/api/sculptures/${sculpture.id}`));
        assert.ok(putSc, 'Blurring dirty model name/desc must auto-save immediately');
        assert.equal(putSc.body.title, 'Golden Phoenix');
        assert.equal(putSc.body.description, 'Updated phoenix description');
      });

      const landNameInput = view.getByTestId('inline-land-name-input');
      const landDescInput = view.getByTestId('inline-land-desc-input');
      RTL.fireEvent.change(landNameInput, { target: { value: 'Phoenix Plaza' } });
      RTL.fireEvent.change(landDescInput, { target: { value: 'Revamped corner gallery' } });
      await RTL.act(async () => {
        RTL.fireEvent.blur(landNameInput);
      });
      await RTL.waitFor(() => {
        const postLand = apiCalls.find(
          (c) => c.method === 'POST' && c.url.includes(`/api/lands/${parcel.parcelId}/update`)
        );
        assert.ok(postLand, 'Blurring dirty land name/desc must auto-save immediately');
        assert.equal(postLand.body.customName, 'Phoenix Plaza');
        assert.equal(postLand.body.curationNote, 'Revamped corner gallery');
      });

      // Pressing Escape reverts unsaved inline land edits without hitting API
      const callsBeforeDiscard = apiCalls.length;
      RTL.fireEvent.change(landNameInput, { target: { value: 'Accidental Typo' } });
      RTL.fireEvent.keyDown(landNameInput, { key: 'Escape' });
      assert.equal(landNameInput.value, 'Phoenix Plaza');
      assert.equal(apiCalls.length, callsBeforeDiscard);

      // (E) Chat is strictly Land-only — SculptureModal renders NO IRL Chat panel or Chat nav chip on objects
      assert.equal(view.queryByTestId('sculpture-irl-chat-panel'), null);
      assert.equal(view.queryByTestId('sculpture-nav-chat-btn'), null);

      // (F) Metadata panel starts minimized by default, expands on toggle, and contains "Proof of Location" nested inside it (not Transfer!)
      assert.ok(metadataEl.textContent.includes('Metadata'));
      assert.ok(!metadataEl.textContent.includes('IPFS, 3D GLB & Robinhood Chain NFT'));
      assert.equal(view.queryByTestId('metadata-proof-of-location'), null, 'Metadata starts minimized by default');
      RTL.fireEvent.click(view.getByTestId('metadata-panel-toggle'));
      const polSub = view.getByTestId('metadata-proof-of-location');
      assert.ok(metadataEl.contains(polSub), 'Proof of Location must be nested under Metadata');
      assert.ok(polSub.textContent.includes('Proof of Location'));
      assert.ok(!polSub.textContent.includes('Camera + GPS Proof of Location'));
      assert.ok(!metadataEl.contains(transferEl), 'Transfer must be a separate panel below Metadata');

      // (G) Separate Transfer panel starts minimized by default, expands on toggle, validates address, enforces confirmation check, and confirms "Sent!"
      assert.equal(transferEl.getAttribute('data-transfer-open'), 'false', 'Transfer starts minimized by default');
      assert.equal(view.queryByTestId('transfer-destination-input'), null);
      RTL.fireEvent.click(view.getByTestId('transfer-panel-toggle'));
      assert.equal(transferEl.getAttribute('data-transfer-open'), 'true');
      const destInput = view.getByTestId('transfer-destination-input');
      const initBtn = view.getByTestId('transfer-initiate-btn');
      assert.equal(initBtn.disabled, true);

      // Invalid address -> error + disabled
      RTL.fireEvent.change(destInput, { target: { value: '0xinvalid' } });
      assert.ok(view.getByTestId('transfer-validation-error'));
      assert.equal(initBtn.disabled, true);

      // Self-transfer -> error + disabled
      RTL.fireEvent.change(destInput, { target: { value: user.walletAddress } });
      assert.match(view.getByTestId('transfer-validation-error').textContent, /already the current owner/i);
      assert.equal(initBtn.disabled, true);

      // Valid destination address -> opens "Are you sure" confirmation gate before sending
      const validDest = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      RTL.fireEvent.change(destInput, { target: { value: validDest } });
      assert.ok(view.getByTestId('transfer-validation-ok'));
      assert.equal(initBtn.disabled, false);

      RTL.fireEvent.click(initBtn);
      const confirmBox = view.getByTestId('transfer-confirm-box');
      assert.match(confirmBox.textContent, /Are you sure you want to transfer/i);
      assert.equal(
        apiCalls.filter((c) => c.url.includes('/transfer')).length,
        0,
        'Transfer API must NOT fire before user confirms'
      );

      // Confirm button requires checkbox check first
      const sendBtn = view.getByTestId('transfer-confirm-send-btn');
      assert.equal(sendBtn.disabled, true);
      RTL.fireEvent.click(view.getByTestId('transfer-confirm-checkbox'));
      assert.equal(sendBtn.disabled, false);

      await RTL.act(async () => {
        RTL.fireEvent.click(sendBtn);
      });
      await RTL.waitFor(() => {
        const sentBanner = view.getByTestId('transfer-sent-banner');
        assert.match(sentBanner.textContent, /Sent!/i);
        assert.match(sentBanner.textContent, /#42/);
      });

      // (H) Small artwork (<= 25 ft) does NOT render the extra 3D map under the model view
      assert.equal(view.queryByTestId('sculpture-large-art-3d-map'), null);
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });

  test('7. Artwork longer than 25 feet renders the 3D map directly beneath the model view with ZERO map buttons', async () => {
    const { default: SculptureModal } = await loadJsxModule('client/src/components/SculptureModal.jsx');
    // 9.5 m (~31.2 ft) > 25 ft threshold
    const { parcel, sculpture, user } = buildFixture({
      baseDimensions: { width: 9.5, height: 3.2, depth: 2.4 }
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes(`/api/lands/${parcel.parcelId}`)) {
        return { ok: true, status: 200, json: async () => ({ parcel, sculptures: [sculpture] }) };
      }
      if (u.includes(`/api/sculptures/${sculpture.id}`)) {
        return { ok: true, status: 200, json: async () => ({ sculpture }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture,
          user,
          config: {},
          isDesktop: true,
          allParcels: [parcel],
          allSculptures: [sculpture],
          onClose: () => {}
        })
      );

      const largeMapWrap = await RTL.waitFor(() => view.getByTestId('sculpture-large-art-3d-map'));
      const stickyStage = view.getByTestId('sculpture-sticky-stage');
      assert.ok(stickyStage.contains(largeMapWrap), '3D map must render inside the model view stage');

      const isoMap = largeMapWrap.querySelector('[data-testid="mobile-iso-3d-map"]');
      assert.ok(isoMap, 'Expected 3D isometric map component inside sculpture-large-art-3d-map');
      assert.equal(isoMap.getAttribute('data-hide-controls'), 'true');
      // Combined bottom strip pairs the 2D map (left ~2/3) with the clean 3D Land pane (right ~1/3)
      const land3dPane = largeMapWrap.querySelector('[data-testid="sculpture-land-3d-pane"]');
      assert.ok(land3dPane, 'Expected right-third 3D land pane inside combined strip');
      assert.ok(largeMapWrap.querySelector('[data-testid="mini-land-map-wrap"]'), 'Expected 2D map docked on left side');
      // Strictly ZERO map buttons rendered inside the embedded 3D map pane
      assert.equal(
        land3dPane.querySelectorAll('button').length,
        0,
        'Large-art 3D map pane under model view must NOT show any map buttons'
      );
      assert.equal(largeMapWrap.querySelector('[data-testid="mobile-map-2d-toggle-btn"]'), null);
      assert.equal(largeMapWrap.querySelector('[data-testid="mobile-map-fit-btn"]'), null);
      assert.equal(largeMapWrap.querySelector('[data-testid="mobile-map-theme-toggle-btn"]'), null);
      assert.equal(largeMapWrap.querySelector('[data-testid="land-map-view-label"]')?.textContent?.trim(), 'Land');
      assert.equal(view.getByTestId('viewer-view-label').textContent.trim(), 'Model');
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });

  test('Mobile view labels each view Model / Land at top-left, puts Reset Origin emoji at top-right of each map, and hides Land label lines when hideControls=true', async () => {
    const origInnerWidth = globalThis.window.innerWidth;
    Object.defineProperty(globalThis.window, 'innerWidth', { value: 390, configurable: true, writable: true });

    const { default: SculptureModal } = await loadJsxModule('client/src/components/SculptureModal.jsx');
    const user = { id: 'owner-m1', username: 'sebuh', walletAddress: '0x1111111111111111111111111111111111111111' };
    const parcel = {
      parcelId: 'GLAND-LARGE-M1',
      customName: 'Infsol, Inc. Headquarters',
      ownerSub: 'owner-m1',
      centerLat: 34.1808,
      centerLng: -118.309,
      volume: {
        parcelId: 'GLAND-LARGE-M1',
        centerLat: 34.1808,
        centerLng: -118.309,
        widthMeters: 24,
        depthMeters: 24,
        heightMeters: 18,
        rotationDeg: 0,
        corners: [
          [-118.3091, 34.1807],
          [-118.3089, 34.1807],
          [-118.3089, 34.1809],
          [-118.3091, 34.1809]
        ],
        ring: [
          [-118.3091, 34.1807],
          [-118.3089, 34.1807],
          [-118.3089, 34.1809],
          [-118.3091, 34.1809],
          [-118.3091, 34.1807]
        ]
      }
    };
    const sculpture = {
      id: 'sc-large-mobile-1',
      title: 'Spiraling out',
      description: 'Large spiral hallway drawing',
      creatorSub: 'owner-m1',
      creatorUsername: 'sebuh',
      parcelId: 'GLAND-LARGE-M1',
      lat: 34.1808,
      lng: -118.309,
      voxelCount: 2,
      voxels: [
        { x: -5, y: 0, z: 0, color: '#00f5d4', material: 'matte' },
        { x: 5, y: 2, z: 0, color: '#ff3e7f', material: 'matte' }
      ],
      chain: { tokenId: '1', txHash: '0x709aea1234', networkName: 'Robinhood Testnet', simulated: false },
      ipfs: {},
      proofOfLocation: { score: 92 }
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/')) {
        return new Response(JSON.stringify({ parcel, sculptures: [sculpture], userRole: 'owner' }), { status: 200 });
      }
      if (u.includes('/chat/board')) {
        return new Response(JSON.stringify({ initialized: false, messageCount: 0 }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture,
          user,
          config: {},
          isMobile: true,
          allParcels: [parcel],
          allSculptures: [sculpture],
          onClose: () => {}
        })
      );

      const largeMapWrap = await RTL.waitFor(() => view.getByTestId('sculpture-large-art-3d-map'));

      // Top-left labels on Model view, Land 3D map, and docked 2D Map
      assert.equal(view.getByTestId('viewer-view-label').textContent.trim(), 'Model');
      assert.equal(largeMapWrap.querySelector('[data-testid="land-map-view-label"]')?.textContent?.trim(), 'Land');
      assert.equal(view.getByTestId('overview-map-view-label').textContent.trim(), '2D Map');

      // Top-right Reset Origin View emoji button on EACH mobile map/view
      const modelResetBtn = view.getByTestId('mobile-model-reset-origin-btn');
      const land3dPane = largeMapWrap.querySelector('[data-testid="sculpture-land-3d-pane"]');
      const landResetBtn = land3dPane.querySelector('[data-testid="mobile-land-reset-origin-btn"]');
      const overviewResetBtn = view.getByTestId('mobile-overview-map-reset-origin-btn');
      assert.ok(modelResetBtn, 'Expected top-right Reset Origin button on Model view');
      assert.ok(landResetBtn, 'Expected top-right Reset Origin button on Land 3D map');
      assert.ok(overviewResetBtn, 'Expected top-right Reset Origin button on 2D map');
      assert.equal(
        land3dPane.querySelectorAll('button').length,
        1,
        'Embedded Land 3D map pane on mobile must ONLY show the single Reset Origin emoji button'
      );

      // Clicking Reset Origin buttons triggers cleanly without throwing
      RTL.fireEvent.click(modelResetBtn);
      RTL.fireEvent.click(landResetBtn);
      RTL.fireEvent.click(overviewResetBtn);

      // Static verification: MobileIsometricMap returns early when hideControlsRef.current is true
      // BEFORE drawing artwork leader lines (yellow line + white dot) or floating land labels
      const mobIsoSrc = fs.readFileSync(
        path.join(ROOT, 'client', 'src', 'components', 'studio', 'MobileIsometricMap.jsx'),
        'utf8'
      );
      const earlyGuardIdx = mobIsoSrc.indexOf('if (hideControlsRef.current) {');
      const calloutLeaderIdx = mobIsoSrc.indexOf('drawArtworkCalloutLeader(ctx, c)');
      assert.ok(earlyGuardIdx > 0 && calloutLeaderIdx > earlyGuardIdx, 'hideControls early return must precede drawArtworkCalloutLeader');
    } finally {
      Object.defineProperty(globalThis.window, 'innerWidth', { value: origInnerWidth, configurable: true, writable: true });
      globalThis.fetch = origFetch;
      cleanup();
    }
  });
});
