import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import React from 'react';
import {
  buildMintedLandChatTarget,
  evaluateLandChatAvailability,
  resolveLandChatTarget
} from '../client/src/utils/landChatHelpers.js';

const ROOT = path.resolve(import.meta.dirname, '..');

describe('Land Created Receipt & Toast: Side-by-Side Manage Land + Chat Button', () => {
  test('1. buildMintedLandChatTarget produces an immediately chattable target even before nearbyParcels refreshes', () => {
    const receipt = {
      addedToExistingLand: false,
      mintedNewLand: true,
      landDisplayName: 'Sunburst Plaza',
      sculpture: {
        id: 'sc-sun-1',
        title: 'Sunburst',
        parcelId: 'GLAND-SUN001',
        parcelName: 'Sunburst Plaza',
        lat: 38.5844,
        lng: -121.5006,
        creatorSub: 'u-creator-1'
      }
    };

    const land = buildMintedLandChatTarget({
      parcelId: 'GLAND-SUN001',
      mintReceipt: receipt,
      landDisplayName: 'Sunburst Plaza',
      location: { lat: 38.5844, lng: -121.5006, accuracy: 5 },
      user: { id: 'u-creator-1', username: 'creator', name: 'Creator' },
      existingParcels: []
    });

    assert.ok(land);
    assert.equal(land.parcelId, 'GLAND-SUN001');
    assert.equal(land.displayName, 'Sunburst Plaza');
    assert.equal(land.isInside, true);
    assert.equal(land.isOwned, true);
    assert.equal(land.sculptures.length, 1);

    const canonical = resolveLandChatTarget(land, land.displayName);
    assert.ok(canonical);
    assert.equal(canonical.parcelId, 'GLAND-SUN001');
    assert.equal(canonical.isLandChatTarget, true);

    const avail = evaluateLandChatAvailability({
      land,
      displayName: land.displayName,
      isDesktop: false,
      isSignedIn: true,
      userId: 'u-creator-1',
      cameraReady: true,
      hasLocation: true
    });
    assert.equal(avail.canChat, true);
  });

  test('2. PublishSculptureModal renders Chat directly beside Manage Land in a 2-column pair and dispatches onOpenLandChat', async () => {
    const outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-pub-chat-'));
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    const keys = [
      'window',
      'document',
      'HTMLElement',
      'Element',
      'Node',
      'Event',
      'MouseEvent',
      'CustomEvent',
      'localStorage',
      'sessionStorage',
      'navigator',
      'IS_REACT_ACT_ENVIRONMENT'
    ];
    const saved = {};
    for (const k of keys) {
      saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
    }
    const setGlobal = (k, v) => {
      Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
    };
    setGlobal('window', dom.window);
    setGlobal('document', dom.window.document);
    setGlobal('HTMLElement', dom.window.HTMLElement);
    setGlobal('Element', dom.window.Element);
    setGlobal('Node', dom.window.Node);
    setGlobal('Event', dom.window.Event);
    setGlobal('MouseEvent', dom.window.MouseEvent);
    setGlobal('CustomEvent', dom.window.CustomEvent);
    setGlobal('localStorage', dom.window.localStorage);
    setGlobal('sessionStorage', dom.window.sessionStorage);
    setGlobal('navigator', dom.window.navigator);
    setGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    let cleanup = () => {};
    try {
      const RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
      const absOut = path.join(outTmpDir, 'PublishSculptureModal.mjs');
      await build({
        entryPoints: [path.join(ROOT, 'client', 'src', 'components', 'studio', 'PublishSculptureModal.jsx')],
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        external: ['react', 'react-dom', 'react/jsx-runtime', 'three'],
        outfile: absOut
      });
      const { default: PublishSculptureModal } = await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);

      const managed = [];
      const chatted = [];
      const receipt = {
        addedToExistingLand: false,
        mintedNewLand: true,
        parcelSculptureCount: 1,
        landDisplayName: 'Sunburst Plaza',
        sculpture: {
          id: 'sc-sun-1',
          title: 'Sunburst',
          parcelId: 'GLAND-SUN001',
          parcelName: 'Sunburst Plaza',
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
        },
        mint: { tokenId: 101, txHash: '0xabc123' },
        ipfs: { metadataCid: 'QmSun123' }
      };

      const view = RTL.render(
        React.createElement(PublishSculptureModal, {
          config: {},
          user: { id: 'u-creator-1', name: 'Creator', username: 'creator' },
          isMobile: true,
          voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
          polStats: { frames: 6, flow: 80 },
          location: { lat: 38.5844, lng: -121.5006, altitude: 10 },
          mintReceipt: receipt,
          onOpenManageLand: (pid) => managed.push(pid),
          onOpenLandChat: (payload) => chatted.push(payload),
          onViewInARPreview: () => {},
          onClose: () => {}
        })
      );

      const pair = view.getByTestId('publish-land-actions-pair');
      assert.ok(pair.className.includes('is-two-col'));

      const manageBtn = view.getByTestId('publish-manage-land-btn');
      const chatBtn = view.getByTestId('publish-land-chat-btn');
      assert.equal(manageBtn.parentElement, pair);
      assert.equal(chatBtn.parentElement, pair);
      assert.equal(manageBtn.nextElementSibling, chatBtn);
      assert.match(manageBtn.textContent || '', /Manage Land and Permissions/);
      assert.match(chatBtn.textContent || '', /Chat/);
      assert.match(chatBtn.textContent || '', /Leave a message/i);

      RTL.fireEvent.click(manageBtn);
      assert.deepEqual(managed, ['GLAND-SUN001']);

      RTL.fireEvent.click(chatBtn);
      assert.equal(chatted.length, 1);
      assert.equal(chatted[0].parcelId, 'GLAND-SUN001');
      assert.equal(chatted[0].landName, 'Sunburst Plaza');
    } finally {
      cleanup();
      for (const k of keys) {
        if (saved[k]) Object.defineProperty(globalThis, k, saved[k]);
        else delete globalThis[k];
      }
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('3. MobileStudio wires onOpenLandChat into PublishSculptureModal and New Land Minted toast', () => {
    const mobileSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'MobileStudio.jsx'), 'utf8');
    assert.match(mobileSrc, /onOpenLandChat=\{openMintedLandChat\}/);
    assert.match(mobileSrc, /testId:\s*'settings-toast-land-chat-btn'/);
    assert.match(mobileSrc, /buildMintedLandChatTarget/);
  });
});
