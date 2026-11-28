import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import * as THREE from 'three';

import {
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

  test('3. ARFloatingLandLabels renders chat button next to land name only when permitted, upgrades to Chat CTA inside land, and enters chat on click', async () => {
    const { default: ARFloatingLandLabels } = await loadJsxModule(
      'client/src/components/studio/ARFloatingLandLabels.jsx'
    );
    const user = { id: 'u-visitor' };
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

    const inspected = [];
    const chatsOpened = [];
    const view = RTL.render(
      React.createElement(ARFloatingLandLabels, {
        lands,
        user,
        cameraReady: true,
        hasLocation: true,
        projectedLabels,
        onInspectLand: (l) => inspected.push(l.parcelId),
        onOpenLandChat: (l) => chatsOpened.push(l.parcelId)
      })
    );

    const pills = view.getAllByTestId('ar-floating-land-label');
    assert.equal(pills.length, 3);

    const openPill = pills.find((el) => el.getAttribute('data-parcel-id') === 'GLAND-OPEN');
    const offPill = pills.find((el) => el.getAttribute('data-parcel-id') === 'GLAND-OFF');
    const insidePill = pills.find((el) => el.getAttribute('data-parcel-id') === 'GLAND-INSIDE');

    assert.equal(openPill.getAttribute('data-chat-permitted'), 'true');
    assert.equal(offPill.getAttribute('data-chat-permitted'), 'false');
    assert.equal(insidePill.getAttribute('data-chat-permitted'), 'true');
    assert.equal(insidePill.getAttribute('data-inside'), 'true');

    // Chat button exists on permitted near + inside lands, absent on 'off' land
    const openChatBtn = openPill.querySelector('[data-testid="ar-floating-land-chat-btn"]');
    const offChatBtn = offPill.querySelector('[data-testid="ar-floating-land-chat-btn"]');
    const insideChatBtn = insidePill.querySelector('[data-testid="ar-floating-land-chat-btn"]');
    assert.ok(openChatBtn, 'Permitted nearby land must show chat icon button next to name');
    assert.equal(offChatBtn, null, 'Chat-disabled land must NOT show chat icon');
    assert.ok(insideChatBtn, 'Inside permitted land must show chat button');
    assert.ok(insideChatBtn.textContent.includes('Chat'), 'Inside land chat button should show explicit Chat CTA');

    // Clicking chat button opens chat directly without triggering land inspect
    RTL.fireEvent.click(openChatBtn);
    RTL.fireEvent.click(insideChatBtn);
    assert.deepEqual(chatsOpened, ['GLAND-OPEN', 'GLAND-INSIDE']);
    assert.deepEqual(inspected, []);

    // Clicking land name opens land inspect
    RTL.fireEvent.click(openPill.querySelector('[data-testid="ar-floating-land-name-btn"]'));
    assert.deepEqual(inspected, ['GLAND-OPEN']);
    cleanup();
  });

  test('4. StudioHudTopBar & MobileIsometricMap show clickable Chat button beside land name when permitted', async () => {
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
      chatAccessMode: 'open',
      sculptures: [{ id: 's1', title: 'Palm', parcelId: 'GLAND-TP' }]
    };

    const hudChats = [];
    const hudView = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-visitor', username: 'visitor' },
        mode: 'draw',
        dockOpen: false,
        location: { lat: 33.83, lng: -116.54 },
        cameraReady: true,
        voxels: [],
        originStatus: { originBlocked: false, reason: '' },
        nearbyCameraLand: insideLand,
        nearbyCameraLandCount: 1,
        onInspectArLand: () => {},
        onOpenLandChat: (land) => hudChats.push(land.parcelId)
      })
    );
    const hudChatBtn = hudView.getByTestId('ar-nearby-land-chat-btn');
    RTL.fireEvent.click(hudChatBtn);
    assert.deepEqual(hudChats, ['GLAND-TP']);
    cleanup();

    // When chat is off, top pill chat button is hidden
    const hudOffView = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-visitor', username: 'visitor' },
        mode: 'draw',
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
    assert.equal(hudOffView.queryByTestId('ar-nearby-land-chat-btn'), null);
    cleanup();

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
});
