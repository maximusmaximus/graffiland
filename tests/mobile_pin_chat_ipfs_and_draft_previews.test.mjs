import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Mobile Clean Copy (Pinned Message, No IPFS Links, No "Land Chat"), Desktop Object IPFS "i", and Saved Drafts Square Previews + Header "i"', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-mobile-clean-drafts-'));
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

  test('1. Mobile AR target card says "Chat" & "Pinned Message" with zero "Land Chat" or "IPFS" text/links', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );

    const view = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u1', username: 'bigdog' },
        mode: 'preview',
        arTargetedSculpture: {
          distanceM: 3,
          sculpture: {
            id: 'sc-mag',
            title: 'Magnolia',
            description: 'Just getting going',
            parcelId: 'GLAND-TP01',
            parcelName: 'Twin Palms',
            chatAccessMode: 'open',
            pinSummary: { pinCount: 1, batchSeq: 1, ipfsCid: 'QmUANTestCid1234567890' }
          }
        },
        arPinPreview: {
          sculptureId: 'sc-mag',
          status: 'unlocked',
          pins: [{ id: 'p1', text: 'Shhh! You have gotten to see something rare and special' }],
          batchSeq: 1,
          meta: { batchSeq: 1, ipfsCid: 'QmUANTestCid1234567890' },
          error: '',
          needsPasskey: false
        },
        arCameraLand: {
          parcelId: 'GLAND-TP01',
          displayName: 'Twin Palms',
          isInside: true,
          edgeDistanceMeters: 0,
          outOfArRange: false,
          chatAccessMode: 'open',
          sculptures: [{ id: 'sc-mag', title: 'Magnolia', parcelId: 'GLAND-TP01' }]
        },
        cameraReady: true,
        hasLocation: true,
        location: { lat: 34.05, lng: -118.24 },
        onOpenCameraSelectedChat: () => {},
        onOpenLandChat: () => {}
      })
    );

    const hudText = view.container.textContent || '';
    assert.ok(hudText.includes('Pinned Message (1)'), 'Expected "Pinned Message (1)" heading');
    assert.ok(!/\bIPFS\b/i.test(hudText), `Mobile AR HUD must not mention IPFS: ${hudText}`);
    assert.ok(!/ipfs:\/\//i.test(hudText), `Mobile AR HUD must hide ipfs:// links: ${hudText}`);
    assert.ok(!/Land Chat/i.test(hudText), `Mobile AR HUD must not say "Land Chat": ${hudText}`);
    assert.ok(view.getByTestId('ar-select-pinned-message'), 'Expected pinned message container');
    assert.equal(
      view.getByTestId('ar-select-land-chat-btn').textContent.trim(),
      'Chat',
      'Target card button must say "Chat"'
    );
    cleanup();
  });

  test('2. Mobile landChatHelpers & NotificationCenter remove "Land Chat" and use "Chat" + "pinned message"', async () => {
    const {
      buildLiveLandChatNotification,
      evaluateLandChatAvailability
    } = await loadJsxModule('client/src/utils/landChatHelpers.js');
    const { NotificationProvider, GlobalNotificationBell } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );

    const land = {
      parcelId: 'GLAND-TP02',
      customName: 'Twin Palms',
      isInside: true,
      edgeDistanceMeters: 0,
      chatAccessMode: 'open',
      sculptures: [
        {
          id: 'sc-1',
          title: 'Magnolia',
          chatSummary: { initialized: true, messageCount: 3 },
          pinSummary: { pinCount: 1 }
        }
      ]
    };

    const mobileCamLocked = evaluateLandChatAvailability({
      land,
      isDesktop: false,
      isSignedIn: true,
      cameraReady: false,
      hasLocation: true
    });
    assert.ok(!/Land Chat/i.test(mobileCamLocked.reason), mobileCamLocked.reason);
    assert.ok(!/Land Chat/i.test(mobileCamLocked.title), mobileCamLocked.title);

    const mobileOff = evaluateLandChatAvailability({
      land: { ...land, chatAccessMode: 'off' },
      isDesktop: false,
      isSignedIn: true,
      cameraReady: true,
      hasLocation: true
    });
    assert.ok(!/Land Chat/i.test(mobileOff.reason), mobileOff.reason);

    const mobileLive = buildLiveLandChatNotification(land, {
      isDesktop: false,
      isSignedIn: true,
      cameraReady: false,
      hasLocation: true
    });
    assert.equal(mobileLive.title, 'Live Chat at Twin Palms');
    assert.ok(mobileLive.message.includes('1 pinned message'));
    assert.ok(!/Land Chat/i.test(mobileLive.title + ' ' + mobileLive.message));

    const view = RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'u1', username: 'bigdog' },
          variant: 'mobile',
          liveLandChats: [mobileLive]
        },
        React.createElement(GlobalNotificationBell, { testId: 'mobile-bell-clean' })
      )
    );
    RTL.fireEvent.click(view.getByTestId('mobile-bell-clean'));
    const popText = view.getByTestId('notif-popover').textContent || '';
    assert.ok(!/Land Chat/i.test(popText), `Mobile NotificationCenter must not say "Land Chat": ${popText}`);
    cleanup();
  });

  test('3. SculptureMetadataPanel puts IPFS links inside an "i" on desktop and hides them completely on mobile', async () => {
    const { default: SculptureMetadataPanel } = await loadJsxModule(
      'client/src/components/sculpture/SculptureMetadataPanel.jsx'
    );

    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        revisions: [
          {
            revNum: 1,
            title: 'Twin Palms Arch',
            editorRole: 'owner',
            editorName: 'bigdog',
            ipfsMetadataCid: 'QmMetaCidDesktopOnly1234567890',
            voxelCount: 42
          }
        ]
      })
    });

    try {
      const sculpture = {
        id: 'sc-ipfs-test',
        title: 'Twin Palms Arch',
        currentRev: 1,
        chain: {
          chainName: 'Robinhood Chain Testnet',
          chainId: 46630,
          tokenId: 82,
          contractAddress: '0x1111111111111111111111111111111111111111',
          royaltyPercent: 5,
          royaltyBps: 500,
          txHash: '0x51ed00000000000000000000000000000000000000000000000000000000a12e'
        },
        ipfs: {
          metadataUri: 'ipfs://QmMetaCidDesktopOnly1234567890',
          gatewayUrl: '/api/ipfs/QmMetaCidDesktopOnly1234567890',
          modelUri: 'ipfs://QmModelCidDesktopOnly9876543210'
        }
      };

      // Desktop version: no inline IPFS table row, IPFS lives inside "i" button on the object
      const desktopView = RTL.render(
        React.createElement(SculptureMetadataPanel, {
          sculpture,
          ownerAddr: '0x2222222222222222222222222222222222222222',
          isMobile: false
        })
      );
      await new Promise((r) => setTimeout(r, 30));

      assert.ok(
        !desktopView.container.textContent.includes('IPFS Metadata'),
        'Inline "IPFS Metadata" table row must be removed in favor of desktop "i"'
      );
      assert.equal(
        desktopView.queryByTestId('desktop-object-ipfs-details'),
        null,
        'IPFS details must stay collapsed inside "i" until clicked'
      );

      const ipfsInfoBtn = desktopView.container.querySelector('button[aria-label="Info: IPFS Storage"]');
      assert.ok(ipfsInfoBtn, 'Desktop object metadata header must expose an "i" button for IPFS Storage');
      RTL.fireEvent.click(ipfsInfoBtn);

      const ipfsDetails = desktopView.getByTestId('desktop-object-ipfs-details');
      assert.ok(
        ipfsDetails.textContent.includes('ipfs://QmMetaCidDesktopOnly1234567890'),
        'Desktop "i" must reveal the IPFS metadata URI'
      );
      const ipfsAnchor = ipfsDetails.querySelector('a');
      assert.ok(ipfsAnchor && ipfsAnchor.getAttribute('href').includes('QmMetaCidDesktopOnly1234567890'));
      cleanup();

      // Mobile version: completely hides IPFS "i" button, IPFS links, and IPFS wording
      const mobileView = RTL.render(
        React.createElement(SculptureMetadataPanel, {
          sculpture,
          ownerAddr: '0x2222222222222222222222222222222222222222',
          isMobile: true
        })
      );
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(
        mobileView.container.querySelector('button[aria-label="Info: IPFS Storage"]'),
        null,
        'Mobile object view must hide the IPFS "i" button'
      );
      const mobileText = mobileView.container.textContent || '';
      assert.ok(!/\bIPFS\b/i.test(mobileText), `Mobile metadata must not say IPFS: ${mobileText}`);
      assert.ok(!/ipfs:\/\//i.test(mobileText), `Mobile metadata must hide ipfs:// links: ${mobileText}`);
      assert.ok(
        !mobileText.includes('QmMetaCidDes'),
        'Mobile revisions must hide IPFS metadata CIDs'
      );
      cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('4. PublishSculptureModal hides IPFS CID on mobile while keeping it under More on desktop', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const receipt = {
      sculpture: {
        id: 'sc-pub-1',
        title: 'Spiral',
        parcelId: 'GLAND-TP01',
        parcelName: 'Twin Palms',
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
      },
      mint: { tokenId: 82, txHash: '0x51ed00000000000000000000000000000000000000000000000000000000a12e' },
      ipfs: { metadataCid: 'QmWqz9Wq1234567890LFymS7' }
    };

    const mobilePub = RTL.render(
      React.createElement(PublishSculptureModal, {
        user: { id: 'u1', username: 'bigdog' },
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        mintReceipt: receipt,
        isMobile: true,
        onClose: () => {}
      })
    );
    RTL.fireEvent.click(mobilePub.getByTestId('publish-receipt-more-btn'));
    const mobileMore = mobilePub.getByTestId('publish-receipt-more-panel').textContent || '';
    assert.ok(!/IPFS/i.test(mobileMore), `Mobile Published Art More panel must hide IPFS CID: ${mobileMore}`);
    assert.ok(mobileMore.includes('#82'), 'Token ID remains in More panel');
    cleanup();

    const desktopPub = RTL.render(
      React.createElement(PublishSculptureModal, {
        user: { id: 'u1', username: 'bigdog' },
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        mintReceipt: receipt,
        isMobile: false,
        onClose: () => {}
      })
    );
    RTL.fireEvent.click(desktopPub.getByTestId('publish-receipt-more-btn'));
    const desktopMore = desktopPub.getByTestId('publish-receipt-more-panel').textContent || '';
    assert.ok(desktopMore.includes('IPFS CID'), 'Desktop Published Art More panel still exposes IPFS CID');
    cleanup();
  });

  test('5. SavedDraftsModal puts header description in top "i" and renders square art preview on the left of every cloud draft', async () => {
    const { SavedDraftsModal } = await loadJsxModule(
      'client/src/components/studio/AgentPairModals.jsx'
    );

    const view = RTL.render(
      React.createElement(SavedDraftsModal, {
        user: { id: 'u1', username: 'bigdog' },
        title: '',
        description: '',
        voxelsLength: 0,
        activeDraftId: '',
        draftStatusText: 'Ready',
        draftsBusy: false,
        draftError: '',
        cloudDrafts: [
          {
            id: 'd-voxel',
            title: 'Neon Sword',
            voxelCount: 3,
            parcelName: 'Twin Palms',
            updatedAt: '2026-11-30T13:56:59.000Z',
            voxels: [
              { x: 0, y: 0, z: 0, color: '#00f5d4' },
              { x: 0, y: 0.25, z: 0, color: '#ff2e93' },
              { x: 0, y: 0.5, z: 0, color: '#ffd166' }
            ]
          },
          {
            id: 'd-img',
            title: 'Sculpt Snapshot',
            voxelCount: 120,
            updatedAt: '2026-11-29T11:43:40.000Z',
            voxels: [],
            previewDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
          },
          {
            id: 'd-empty',
            title: 'Blank Sketch',
            voxelCount: 0,
            updatedAt: '2026-11-28T13:15:22.000Z',
            voxels: []
          }
        ],
        onManualSaveDraft: () => {},
        onStartNewDraft: () => {},
        onLoadDraft: () => {},
        onDeleteCloudDraft: () => {},
        onOpenLogin: () => {},
        onClose: () => {}
      })
    );

    // 1) Header description is NOT inline by default — it lives inside the top "i"
    assert.ok(
      !view.container.textContent.includes('Your canvas auto-saves on this device as you work'),
      'Saved Drafts description paragraph must be tucked inside the header "i", not inline'
    );
    const headerInfoBtn = view.container.querySelector(
      '.modal-header button[aria-label="Info: How Saved Drafts Work"]'
    );
    assert.ok(headerInfoBtn, 'Expected "i" button at the top of Saved Drafts modal header');

    RTL.fireEvent.click(headerInfoBtn);
    assert.ok(
      view.container.textContent.includes('Your canvas auto-saves on this device as you work'),
      'Clicking the top "i" must reveal the Saved Drafts description'
    );

    // 2) Every cloud draft row has a square art preview as its FIRST (left-most) child
    const rows = view.getAllByTestId('draft-cloud-row');
    assert.equal(rows.length, 3);
    for (const row of rows) {
      const firstChild = row.firstElementChild;
      assert.equal(
        firstChild?.getAttribute('data-testid'),
        'draft-cloud-thumb',
        'Square preview thumbnail must be placed on the left (first child) of each cloud saved draft'
      );
    }

    // Draft 1 (voxels) -> square 64x64 isometric SVG with polygons
    const svg = rows[0].querySelector('[data-testid="draft-thumb-svg"]');
    assert.ok(svg, 'Expected isometric SVG art preview for voxel draft');
    assert.equal(svg.getAttribute('viewBox'), '0 0 64 64', 'SVG preview must be 1:1 square');
    assert.ok(svg.querySelectorAll('polygon').length >= 9, 'Expected 3 isometric faces per voxel');

    // Draft 2 (previewDataUrl fallback) -> <img>
    const img = rows[1].querySelector('[data-testid="draft-thumb-img"]');
    assert.ok(img, 'Expected image preview when previewDataUrl is present without voxels');
    assert.ok(img.getAttribute('src').startsWith('data:image/png'));

    // Draft 3 (no voxels, no previewDataUrl) -> square placeholder
    const emptyThumb = rows[2].querySelector('[data-testid="draft-thumb-empty"]');
    assert.ok(emptyThumb, 'Expected square empty placeholder when draft has no art data yet');

    cleanup();
  });
});
