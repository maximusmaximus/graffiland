import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
  computeArFloatingHudExclusionZones,
  computeFloatingLabelSafeTopPx,
  evaluateArFloatingLandChatAccess,
  projectArLandCenterLabels
} from '../client/src/utils/arFloatingLandLabels.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

describe('AR Floating Land Center Labels & Permitted Chat Button (Near + Inside + 3D Map)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let tmpDir;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(
      tmpDir,
      `${safeName}_${Date.now()}_${Math.random().toString(36).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: absOut,
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      define: { 'import.meta.env': '{}' },
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }
    });
    return import(pathToFileURL(absOut).href);
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-ar-float-chat-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test('1. evaluateArFloatingLandChatAccess enforces enabled chat, land permissions, and proximity (near & inside)', () => {
    const user = { id: 'u-visitor' };
    const owner = { id: 'u-owner' };
    const baseLand = {
      parcelId: 'GLAND-TP',
      displayName: 'Twin Palms',
      ownerSub: 'u-owner',
      edgeDistanceMeters: 16,
      isInside: false,
      chatAccessMode: 'open',
      sculptures: [{ id: 'sc-1', title: 'Palm Arch', parcelId: 'GLAND-TP', creatorSub: 'u-owner' }]
    };

    // Permitted on open land when near (<= 75m)
    const openNear = evaluateArFloatingLandChatAccess({
      land: baseLand,
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(openNear.showChatIcon, true);
    assert.equal(openNear.canChat, true);

    // Hidden when chat is disabled ('off')
    const offLand = evaluateArFloatingLandChatAccess({
      land: { ...baseLand, chatAccessMode: 'off' },
      user: owner,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(offLand.showChatIcon, false);

    // Whitelist-only: hidden for stranger, visible for whitelisted user & owner
    const wlStranger = evaluateArFloatingLandChatAccess({
      land: { ...baseLand, chatAccessMode: 'whitelist', chatWhitelistSubs: ['u-vip'] },
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(wlStranger.showChatIcon, false);

    const wlVip = evaluateArFloatingLandChatAccess({
      land: { ...baseLand, chatAccessMode: 'whitelist', chatWhitelistSubs: ['u-visitor'] },
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(wlVip.showChatIcon, true);

    // Contributors-only: hidden for stranger, visible for art contributor
    const contribDenied = evaluateArFloatingLandChatAccess({
      land: { ...baseLand, chatAccessMode: 'contributors' },
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(contribDenied.showChatIcon, false);

    const contribAllowed = evaluateArFloatingLandChatAccess({
      land: {
        ...baseLand,
        chatAccessMode: 'contributors',
        contributorSubs: ['u-visitor']
      },
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(contribAllowed.showChatIcon, true);

    // Beyond 75m chat proximity -> hidden
    const farAway = evaluateArFloatingLandChatAccess({
      land: { ...baseLand, edgeDistanceMeters: 84 },
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(farAway.showChatIcon, false);

    // Inside land -> visible & flagged isInside
    const inside = evaluateArFloatingLandChatAccess({
      land: { ...baseLand, edgeDistanceMeters: 0, isInside: true },
      user,
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(inside.showChatIcon, true);
    assert.equal(inside.isInside, true);
  });

  test('2. projectArLandCenterLabels tracks exact 3D land center smoothly across camera pans & stays accessible when inside land', () => {
    const camera = new THREE.PerspectiveCamera(68, 390 / 844, 0.05, 320);
    camera.position.set(0, 0.4, 0);
    camera.lookAt(0, 0.4, -14);
    camera.updateMatrixWorld();

    const makePrism = (parcelId, name, cx, cy, cz, topY, opts = {}) => ({
      userData: {
        parcelId,
        displayName: name,
        insideParcel: Boolean(opts.insideParcel),
        distanceMeters: opts.distanceMeters ?? Math.hypot(cx, cz),
        landCenterLocal: new THREE.Vector3(cx, cy, cz),
        topCenterLocal: new THREE.Vector3(cx, topY, cz)
      }
    });

    const centerLand = makePrism('GLAND-CENTER', 'Twin Palms', 0, 0.4, -14, 2.2, {
      distanceMeters: 14
    });
    const rightLand = makePrism('GLAND-RIGHT', 'East Plaza', 3.2, 0.4, -16, 2.2, {
      distanceMeters: 16.3
    });

    const out = projectArLandCenterLabels({
      prismNodes: [centerLand, rightLand],
      camera,
      viewportWidth: 390,
      viewportHeight: 844
    });
    assert.equal(out.length, 2);
    const cLabel = out.find((x) => x.parcelId === 'GLAND-CENTER');
    const rLabel = out.find((x) => x.parcelId === 'GLAND-RIGHT');
    assert.ok(cLabel && rLabel);
    assert.equal(cLabel.mode, 'tracking');
    assert.ok(
      Math.abs(cLabel.anchorX - 195) <= 2,
      `Expected center land anchorX near 195, got ${cLabel.anchorX}`
    );
    assert.ok(rLabel.anchorX > cLabel.anchorX + 60, 'East land must project to the right of center land');

    // Panning camera right moves Twin Palms left across screen (true 3D center tracking)
    camera.lookAt(3.0, 0.4, -14);
    camera.updateMatrixWorld();
    const outPanned = projectArLandCenterLabels({
      prismNodes: [centerLand],
      camera,
      viewportWidth: 390,
      viewportHeight: 844
    });
    assert.equal(outPanned.length, 1);
    assert.ok(outPanned[0].anchorX < 140, `Expected label to shift left when panning right, got ${outPanned[0].anchorX}`);

    // Inside land whose 3D center is behind the user still docks cleanly when allowDockedInside is true
    const insideBehind = makePrism('GLAND-IN', 'Inside Oasis', 0, 0.4, 8, 2.2, {
      insideParcel: true,
      distanceMeters: 0
    });
    camera.lookAt(0, 0.4, -10);
    camera.updateMatrixWorld();
    const outInsideDocked = projectArLandCenterLabels({
      prismNodes: [insideBehind],
      camera,
      viewportWidth: 390,
      viewportHeight: 844,
      allowDockedInside: true
    });
    assert.equal(outInsideDocked.length, 1);
    assert.equal(outInsideDocked[0].mode, 'docked-inside');
    assert.equal(outInsideDocked[0].isInside, true);
    assert.equal(outInsideDocked[0].showLeader, false);
  });

  test('3. ARFloatingLandLabels removes top chat labels, hides inside/duplicate lands when requested, and opens land inspect on tap', async () => {
    const { default: ARFloatingLandLabels } = await loadJsxModule(
      'client/src/components/studio/ARFloatingLandLabels.jsx'
    );
    const lands = [
      {
        parcelId: 'GLAND-OPEN',
        displayName: 'Twin Palms',
        edgeDistanceMeters: 15,
        isInside: false,
        chatAccessMode: 'open',
        sculptures: [{ id: 's1', title: 'Palm', parcelId: 'GLAND-OPEN' }]
      },
      {
        parcelId: 'GLAND-OFF',
        displayName: 'Quiet Zone',
        edgeDistanceMeters: 12,
        isInside: false,
        chatAccessMode: 'off',
        sculptures: [{ id: 's2', title: 'Zen', parcelId: 'GLAND-OFF' }]
      },
      {
        parcelId: 'GLAND-INSIDE',
        displayName: 'Oasis Court',
        edgeDistanceMeters: 0,
        isInside: true,
        chatAccessMode: 'open',
        sculptures: [{ id: 's3', title: 'Fountain', parcelId: 'GLAND-INSIDE' }]
      }
    ];
    const projectedLabels = [
      { parcelId: 'GLAND-OPEN', visible: true, mode: 'tracking', pillX: 140, pillY: 220, anchorX: 140, anchorY: 280, showLeader: true },
      { parcelId: 'GLAND-OFF', visible: true, mode: 'tracking', pillX: 280, pillY: 260, anchorX: 280, anchorY: 320, showLeader: true },
      { parcelId: 'GLAND-INSIDE', visible: true, mode: 'tracking', pillX: 195, pillY: 160, anchorX: 195, anchorY: 220, showLeader: true }
    ];

    // When on the land (hideInsideLands=true) and another parcel is already in top banner (suppressedParcelIds),
    // both the inside land label and duplicate top label are hidden, and zero top chat buttons render.
    const inspected = [];
    const view = RTL.render(
      React.createElement(ARFloatingLandLabels, {
        lands,
        hideInsideLands: true,
        suppressedParcelIds: ['GLAND-OFF'],
        projectedLabels,
        onInspectLand: (l) => inspected.push(l.parcelId)
      })
    );

    const pills = view.getAllByTestId('ar-floating-land-label');
    assert.equal(pills.length, 1, 'Inside land & suppressed top-banner land must be hidden from floating top labels');
    assert.equal(pills[0].getAttribute('data-parcel-id'), 'GLAND-OPEN');
    assert.equal(
      view.container.querySelector('[data-testid="ar-floating-land-chat-btn"]'),
      null,
      'Top floating land labels must NOT render a Chat button/label'
    );

    // Clicking land name opens land inspect
    RTL.fireEvent.click(pills[0].querySelector('[data-testid="ar-floating-land-name-btn"]'));
    assert.deepEqual(inspected, ['GLAND-OPEN']);
    cleanup();
  });

  test('4. StudioHudTopBar keeps current Land at the top (no top Chat), floating labels stay strictly underneath it, and bottom popup has round top-right strobing Chat FAB', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );

    const insideLand = {
      parcelId: 'GLAND-TP',
      displayName: 'Twin Palms',
      edgeDistanceMeters: 0,
      isInside: true,
      isOwned: true,
      chatAccessMode: 'open',
      sculptures: [{ id: 's1', title: 'Palm', parcelId: 'GLAND-TP' }]
    };

    // 4a) On the land in Review/preview mode: current Land pill sits cleanly AT THE TOP (no top chat button),
    // and bottom popup shows cleanly with round top-right overhanging strobing Chat FAB.
    const hudChats = [];
    const inspected = [];
    const hudPreviewOnLand = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-visitor', username: 'visitor' },
        mode: 'preview',
        dockOpen: false,
        location: { lat: 33.83, lng: -116.54 },
        cameraReady: true,
        voxels: [],
        originStatus: { originBlocked: false, reason: '' },
        nearbyCameraLand: insideLand,
        nearbyCameraLandCount: 3,
        onInspectArLand: (land) => inspected.push(land.parcelId),
        onOpenLandChat: (land) => hudChats.push(land.parcelId)
      })
    );
    const topLandPill = hudPreviewOnLand.getByTestId('ar-nearby-land-pill');
    assert.ok(topLandPill, 'Current Land pill must appear at the top when standing on a Land');
    assert.ok(topLandPill.textContent.includes('On Land:'));
    assert.ok(topLandPill.textContent.includes('Twin Palms'));
    assert.equal(
      hudPreviewOnLand.queryByTestId('ar-nearby-land-chat-btn'),
      null,
      'Top view must NOT have a Chat button/label'
    );
    const bottomCard = hudPreviewOnLand.getByTestId('ar-select-card');
    assert.equal(bottomCard.getAttribute('data-on-land'), 'true');
    assert.ok(bottomCard.textContent.includes('Twin Palms'));
    const roundChatBtn = hudPreviewOnLand.getByTestId('ar-select-land-chat-btn');
    assert.equal(roundChatBtn.getAttribute('data-shape'), 'round');
    assert.equal(roundChatBtn.getAttribute('data-strobing'), 'true');
    assert.ok(roundChatBtn.className.includes('ar-select-chat-fab'));
    assert.ok(roundChatBtn.className.includes('is-strobing'));
    RTL.fireEvent.click(roundChatBtn);
    assert.deepEqual(hudChats, ['GLAND-TP']);
    RTL.fireEvent.click(hudPreviewOnLand.getByTestId('ar-select-land-details-btn'));
    assert.deepEqual(inspected, ['GLAND-TP']);
    cleanup();

    // 4a-ii) Dynamic safeTopPx ensures floating nearby labels ALWAYS fit strictly underneath the top Land bar
    // and cascade downward (nearest above farthest) with zero overlap into the top bar!
    const safeTop = computeFloatingLabelSafeTopPx({ hudBottomPx: 120, pillHalfHeightPx: 19, gapPx: 12 });
    assert.equal(safeTop, 151);
    const cam = new THREE.PerspectiveCamera(60, 390 / 844, 0.1, 300);
    cam.position.set(0, 1.6, 0);
    cam.lookAt(0, 1.6, -20);
    cam.updateMatrixWorld();
    const stackedProjection = projectArLandCenterLabels({
      prismNodes: [
        {
          userData: {
            parcelId: 'GLAND-NEAR',
            displayName: 'Prometheus',
            insideParcel: false,
            distanceMeters: 18,
            landCenterLocal: new THREE.Vector3(0, 8, -18),
            topCenterLocal: new THREE.Vector3(0, 14, -18)
          }
        },
        {
          userData: {
            parcelId: 'GLAND-FAR',
            displayName: 'Distant Plaza',
            insideParcel: false,
            distanceMeters: 42,
            landCenterLocal: new THREE.Vector3(0, 14, -42),
            topCenterLocal: new THREE.Vector3(0, 22, -42)
          }
        }
      ],
      camera: cam,
      viewportWidth: 390,
      viewportHeight: 844,
      safeTopPx: safeTop
    });
    assert.equal(stackedProjection.length, 2);
    const nearProj = stackedProjection.find((p) => p.parcelId === 'GLAND-NEAR');
    const farProj = stackedProjection.find((p) => p.parcelId === 'GLAND-FAR');
    assert.ok(nearProj.pillY >= safeTop, `Nearest floating pill (${nearProj.pillY}) must sit strictly under top Land bar (${safeTop})`);
    assert.ok(nearProj.pillY - 19 >= 132, 'Top edge of floating pill must stay strictly below top Land bar bottom (120px + 12px gap)');
    assert.ok(farProj.pillY >= nearProj.pillY + 40, `Farther pill (${farProj.pillY}) must stack cleanly below nearer pill (${nearProj.pillY})`);

    // 4b) Near a land (not inside) in preview mode: top pill has NO Chat button
    const hudNear = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-visitor', username: 'visitor' },
        mode: 'preview',
        dockOpen: false,
        location: { lat: 33.83, lng: -116.54 },
        cameraReady: true,
        voxels: [],
        originStatus: { originBlocked: false, reason: '' },
        nearbyCameraLand: { ...insideLand, isInside: false, edgeDistanceMeters: 5 },
        nearbyCameraLandCount: 1,
        onInspectArLand: () => {},
        onOpenLandChat: () => {}
      })
    );
    assert.ok(hudNear.getByTestId('ar-nearby-land-pill'));
    assert.equal(hudNear.queryByTestId('ar-nearby-land-chat-btn'), null);
    cleanup();

    // 4c) When chat is off on the land, bottom popup round chat button is locked and NOT strobing
    const hudOffView = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-visitor', username: 'visitor' },
        mode: 'preview',
        dockOpen: false,
        location: { lat: 33.83, lng: -116.54 },
        cameraReady: true,
        voxels: [],
        originStatus: { originBlocked: false, reason: '' },
        nearbyCameraLand: { ...insideLand, chatAccessMode: 'off' },
        nearbyCameraLandCount: 1,
        onInspectArLand: () => {},
        onOpenLandChat: () => {}
      })
    );
    const lockedRoundBtn = hudOffView.getByTestId('ar-select-land-chat-btn');
    assert.equal(lockedRoundBtn.getAttribute('data-locked'), 'true');
    assert.equal(lockedRoundBtn.getAttribute('data-shape'), 'round');
    assert.equal(lockedRoundBtn.getAttribute('data-strobing'), 'false');
    cleanup();

    // 4d) CSS check: bottom popup Chat FAB is round, overhanging top-right corner, and strobing on edges
    const cssText = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(cssText, /\.ar-select-chat-fab-wrap\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?top:\s*-20px;[\s\S]*?right:\s*-10px;/);
    assert.match(cssText, /\.ar-select-chat-fab\s*\{[\s\S]*?width:\s*52px;[\s\S]*?height:\s*52px;[\s\S]*?border-radius:\s*50%;/);
    assert.match(cssText, /@keyframes ar-chat-edge-strobe/);
    assert.match(cssText, /@keyframes ar-chat-edge-ring-strobe/);

    // MobileIsometricMap floating land label shows clickable chat icon when permitted
    const mapChats = [];
    const mapView = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [
          {
            parcelId: 'GLAND-TP',
            displayName: 'Twin Palms',
            centerLat: 33.83,
            centerLng: -116.54,
            volume: {
              centerLat: 33.83,
              centerLng: -116.54,
              widthMeters: 8,
              depthMeters: 8,
              heightMeters: 6
            }
          }
        ],
        sculptures: [],
        selectedParcelId: 'GLAND-TP',
        showcaseMode: true,
        canChatOnPrimaryLand: true,
        onOpenLandChat: (parcel) => mapChats.push(parcel.parcelId)
      })
    );
    const mapChatBtn = mapView.getByTestId('plot-land-label-chat-btn');
    RTL.fireEvent.click(mapChatBtn);
    assert.deepEqual(mapChats, ['GLAND-TP']);
    cleanup();
  });

  test('5. ARFloatingLandLabels renders floor badges for stacked lands, orders higher floors above lower, and clears expanded floor stepper', async () => {
    const { default: ARFloatingLandLabels } = await loadJsxModule(
      'client/src/components/studio/ARFloatingLandLabels.jsx'
    );
    const lands = [
      { parcelId: 'GLAND-CUR', displayName: 'Studio 2F', isInside: true, edgeDistanceMeters: 0 },
      { parcelId: 'GLAND-SAME-INSIDE', displayName: 'Hallway 2F', isInside: true, edgeDistanceMeters: 0 },
      { parcelId: 'GLAND-LOWER', displayName: 'Barkinglot', isInside: true, edgeDistanceMeters: 0 },
      { parcelId: 'GLAND-UPPER', displayName: 'Rooftop', isInside: false, edgeDistanceMeters: 10 },
      { parcelId: 'GLAND-FLAT', displayName: 'Courtyard', isInside: false, edgeDistanceMeters: 18 }
    ];
    const landVerticalFramesByParcel = {
      'GLAND-CUR': { totalDeltaY: 0, isBelowViewer: false, isAboveViewer: false },
      'GLAND-SAME-INSIDE': { totalDeltaY: 0.4, isBelowViewer: false, isAboveViewer: false },
      'GLAND-LOWER': { totalDeltaY: -3.2, isBelowViewer: true, isAboveViewer: false },
      'GLAND-UPPER': { totalDeltaY: 6.4, isBelowViewer: false, isAboveViewer: true },
      'GLAND-FLAT': { totalDeltaY: 0, isBelowViewer: false, isAboveViewer: false }
    };
    const projectedLabels = lands.map((l, idx) => ({
      parcelId: l.parcelId,
      visible: true,
      mode: 'tracking',
      pillX: 180,
      pillY: 180 + idx * 44,
      anchorX: 180,
      anchorY: 240 + idx * 44,
      showLeader: true
    }));

    const view = RTL.render(
      React.createElement(ARFloatingLandLabels, {
        lands,
        hideInsideLands: true,
        suppressedParcelIds: ['GLAND-CUR'],
        landVerticalFramesByParcel,
        unitSystem: 'imperial',
        projectedLabels,
        onOpenLandPreview: () => {}
      })
    );

    const pills = view.getAllByTestId('ar-floating-land-label');
    const renderedIds = pills.map((el) => el.getAttribute('data-parcel-id'));
    assert.deepEqual(
      renderedIds,
      ['GLAND-LOWER', 'GLAND-UPPER', 'GLAND-FLAT'],
      'Top-banner land and same-floor inside land stay hidden while stacked off-floor land remains visible'
    );

    const lowerPill = pills.find((el) => el.getAttribute('data-parcel-id') === 'GLAND-LOWER');
    assert.equal(lowerPill.getAttribute('data-vertical-relation'), 'below');
    assert.ok(lowerPill.classList.contains('is-below-viewer'));
    const lowerBadge = lowerPill.querySelector('[data-testid="ar-floating-land-floor-badge"]');
    assert.equal(lowerBadge?.textContent, '↓ 1F below');
    const lowerLeader = view.container.querySelector('g[data-parcel-id="GLAND-LOWER"] .ar-floating-leader-line');
    assert.equal(lowerLeader?.getAttribute('stroke-dasharray'), '4 3');

    const upperPill = pills.find((el) => el.getAttribute('data-parcel-id') === 'GLAND-UPPER');
    assert.equal(upperPill.getAttribute('data-vertical-relation'), 'above');
    assert.ok(upperPill.classList.contains('is-above-viewer'));
    assert.equal(
      upperPill.querySelector('[data-testid="ar-floating-land-floor-badge"]')?.textContent,
      '↑ 2F above'
    );

    const flatPill = pills.find((el) => el.getAttribute('data-parcel-id') === 'GLAND-FLAT');
    assert.equal(flatPill.getAttribute('data-vertical-relation'), 'same');
    assert.equal(flatPill.querySelector('[data-testid="ar-floating-land-floor-badge"]'), null);
    cleanup();

    // Stacked projection orders higher floors above lower floors when horizontally co-located
    const cam = new THREE.PerspectiveCamera(60, 390 / 780, 0.1, 300);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -15);
    cam.updateMatrixWorld();
    const mkNode = (parcelId, dy) => ({
      userData: {
        parcelId,
        displayName: parcelId,
        insideParcel: false,
        distanceMeters: 15,
        verticalDeltaY: dy,
        isBelowViewer: dy <= -1.8,
        isAboveViewer: dy >= 1.8,
        landCenterLocal: new THREE.Vector3(0, dy, -15),
        topCenterLocal: new THREE.Vector3(0, dy + 2, -15)
      }
    });
    const stackedProj = projectArLandCenterLabels({
      prismNodes: [mkNode('LOW', -3.2), mkNode('HIGH', 6.4), mkNode('MID', 0)],
      camera: cam,
      viewportWidth: 390,
      viewportHeight: 780
    });
    assert.deepEqual(
      stackedProj.map((p) => p.parcelId),
      ['HIGH', 'MID', 'LOW']
    );
    assert.equal(stackedProj[0].verticalRelation, 'above');
    assert.equal(stackedProj[2].verticalRelation, 'below');
    assert.ok(stackedProj[0].pillY < stackedProj[2].pillY);

    // HUD exclusion zone respects expanded floor stepper & look cue height
    const hudRoot = {
      querySelector(sel) {
        if (sel === '[data-testid="ar-floor-stepper"]') {
          return { getBoundingClientRect: () => ({ left: 10, top: 120, width: 370, height: 38 }) };
        }
        if (sel === '[data-testid="ar-vertical-look-cue"]') {
          return { getBoundingClientRect: () => ({ left: 80, top: 164, width: 230, height: 26 }) };
        }
        return null;
      }
    };
    const zones = computeArFloatingHudExclusionZones({
      hudRoot,
      hostRect: { top: 0, left: 0, width: 390, height: 780 }
    });
    assert.ok(zones.safeTopPx >= 190 + 19 + 12, `Expected safeTopPx >= 221 below look cue, got ${zones.safeTopPx}`);

    const mobileStudioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(mobileStudioSrc, /landVerticalFramesByParcel=\{ar\.landVerticalFramesByParcel\}/);
  });
});
