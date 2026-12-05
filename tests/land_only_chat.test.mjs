import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { resolveLandChatTarget } from '../client/src/utils/landChatHelpers.js';
import { enterChatBoard, initChatBoard } from '../shared/chatService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Land-Only Chat Enforcement (No Chat on Objects — Lands Only)', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-land-only-chat-'));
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
    if (!globalThis.ResizeObserver) {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. StudioHudTopBar hides Chat completely when aiming at a 3D object outside a Land, and keeps Land Chat anchored to the Land when standing on a Land', async () => {
    const { default: StudioHudTopBar } = await loadJsxModule(
      'client/src/components/studio/StudioHudTopBar.jsx'
    );

    const inspectedSculptures = [];
    const openedLandChats = [];

    // 1A) Aiming at a 3D object while NOT inside a Land: NO Chat button, tapping card inspects object
    const objectOnlyView = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u1', username: 'visitor' },
        mode: 'preview',
        dockOpen: false,
        location: { lat: 39.728, lng: -121.838 },
        cameraReady: true,
        voxels: [],
        originStatus: { originBlocked: false, reason: '' },
        arTargetedSculpture: {
          distanceM: 12,
          sculpture: {
            id: 'sc-obj-1',
            title: 'Neon Totem',
            description: 'Placed on Spatial',
            parcelId: 'GLAND-SPATIAL',
            parcelName: 'SPATIAL 🔊'
          }
        },
        nearbyCameraLand: {
          parcelId: 'GLAND-SPATIAL',
          customName: 'SPATIAL 🔊',
          displayName: 'SPATIAL 🔊',
          isInside: false,
          edgeDistanceMeters: 12
        },
        onInspectSculpture: (sc) => inspectedSculptures.push(sc.id),
        onOpenLandChat: (land) => openedLandChats.push(land.parcelId)
      })
    );

    const objCard = objectOnlyView.getByTestId('ar-select-card');
    assert.equal(objCard.getAttribute('data-on-land'), 'false');
    assert.ok(objCard.textContent.includes('Neon Totem'));
    assert.equal(
      objectOnlyView.queryByTestId('ar-select-land-chat-btn'),
      null,
      'Aiming at a 3D object must NOT show a Chat button'
    );
    assert.equal(
      objectOnlyView.queryByTestId('ar-select-chat-fab-wrap'),
      null,
      'Aiming at a 3D object must NOT render the Chat FAB wrapper'
    );
    RTL.fireEvent.click(objCard);
    assert.deepEqual(inspectedSculptures, ['sc-obj-1'], 'Clicking object card should inspect object, not open chat');
    assert.deepEqual(openedLandChats, [], 'Clicking object card must NEVER open chat');
    cleanup();

    // 1B) Standing inside a Land while aiming at an object on that Land:
    //     Bottom card stays anchored to the LAND and opens Land Chat via onOpenLandChat!
    const onLandView = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u1', username: 'visitor' },
        mode: 'preview',
        dockOpen: false,
        location: { lat: 39.728, lng: -121.838 },
        cameraReady: true,
        voxels: [],
        originStatus: { originBlocked: false, reason: '' },
        arTargetedSculpture: {
          distanceM: 3,
          sculpture: {
            id: 'sc-obj-1',
            title: 'Neon Totem',
            parcelId: 'GLAND-SPATIAL',
            parcelName: 'SPATIAL 🔊'
          }
        },
        nearbyCameraLand: {
          parcelId: 'GLAND-SPATIAL',
          customName: 'SPATIAL 🔊',
          displayName: 'SPATIAL 🔊',
          isInside: true,
          edgeDistanceMeters: 0,
          chatAccessMode: 'open',
          stewardUsername: 'landlord',
          sculptures: [{ id: 'sc-obj-1', title: 'Neon Totem', parcelId: 'GLAND-SPATIAL' }]
        },
        onOpenLandChat: (land, target) => openedLandChats.push({ parcelId: land.parcelId, target })
      })
    );

    const landCard = onLandView.getByTestId('ar-select-card');
    assert.equal(landCard.getAttribute('data-on-land'), 'true');
    assert.ok(landCard.textContent.includes('SPATIAL 🔊'), 'On-land card must stay titled as the Land');
    assert.ok(landCard.textContent.includes('On Land'));
    const chatBtn = onLandView.getByTestId('ar-select-land-chat-btn');
    assert.equal(chatBtn.getAttribute('data-locked'), 'false');
    RTL.fireEvent.click(chatBtn);
    assert.equal(openedLandChats.length, 1);
    assert.equal(openedLandChats[0].parcelId, 'GLAND-SPATIAL');
    assert.equal(openedLandChats[0].target?.isLandChatTarget, true);
    assert.equal(openedLandChats[0].target?.landStewardUsername, 'landlord');
    cleanup();
  });

  test('2. SculptureModal (3D Object viewer) renders ZERO Chat nav chips or IRL Chat panels on mobile or desktop', async () => {
    const prevFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ parcel: null, sculptures: [], triggers: [], links: [], portals: [] })
    });

    try {
      const { default: SculptureModal } = await loadJsxModule(
        'client/src/components/SculptureModal.jsx'
      );

      const sculpture = {
        id: 'sc-no-chat',
        title: 'Crystal Cube',
        description: '3D Object on a Land',
        parcelId: 'GLAND-SPATIAL',
        parcelName: 'SPATIAL 🔊',
        creatorSub: 'u-artist',
        creatorUsername: 'artist',
        lat: 39.728,
        lng: -121.838,
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        chatSummary: { initialized: true, messageCount: 4 }
      };

      Object.defineProperty(globalThis.window, 'innerWidth', { value: 390, configurable: true });
      const mobileView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture,
          user: { id: 'u-artist', username: 'artist' },
          isMobile: true,
          config: {},
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => {
        assert.ok(mobileView.getByTestId('sculpture-overview-panel'));
      });
      assert.equal(
        mobileView.queryByTestId('sculpture-nav-chat-btn'),
        null,
        'Mobile SculptureModal must NOT render a Chat nav button on objects'
      );
      assert.equal(
        mobileView.queryByTestId('sculpture-irl-chat-panel'),
        null,
        'Mobile SculptureModal must NOT render an IRL Chat panel on objects'
      );
      cleanup();

      Object.defineProperty(globalThis.window, 'innerWidth', { value: 1280, configurable: true });
      const desktopView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture,
          user: { id: 'u-artist', username: 'artist' },
          isDesktop: true,
          config: {},
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => {
        assert.ok(desktopView.getByTestId('sculpture-overview-panel'));
      });
      assert.equal(
        desktopView.queryByTestId('sculpture-irl-chat-panel'),
        null,
        'Desktop SculptureModal must NOT render an IRL Chat panel on objects'
      );
      cleanup();
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  test('3. useChat.openCameraSelectedChat rejects raw 3D objects and only opens canonical Land chat targets', async () => {
    const { useChat } = await loadJsxModule('client/src/hooks/useChat.js');
    let hookApi = null;
    const Harness = () => {
      hookApi = useChat({
        user: { id: 'u-1', username: 'walker' },
        mode: 'preview',
        arTargetedSculpture: null,
        locationRef: { current: { lat: 37.7749, lng: -122.4194, altitude: 10 } },
        cameraReadyRef: { current: true },
        webxrActiveRef: { current: false },
        polRef: {
          current: {
            getSnapshot: () => ({ cameraFrames: 4, opticalFlowCorrelation: 0.8, visualDHash: 'abc' })
          }
        },
        videoRef: { current: null },
        orbPackCacheRef: { current: new Map() },
        orbTrackerRef: { current: null },
        latestOrbProofRef: { current: null },
        handleEnrollPasskey: async () => false,
        setArSelectHint: () => {},
        showTemporaryHint: () => {}
      });
      return null;
    };

    const view = RTL.render(React.createElement(Harness));

    // Raw sculpture object (not resolved as a Land chat target) MUST be rejected
    let openedObj = true;
    await RTL.act(async () => {
      openedObj = hookApi.openCameraSelectedChat(
        {
          id: 'sc-raw-uuid-123',
          title: 'Just An Object',
          parcelId: 'GLAND-SPATIAL',
          lat: 37.7749,
          lng: -122.4194
        },
        2,
        null
      );
    });
    assert.equal(openedObj, false, 'Raw 3D object must be rejected from opening chat');
    assert.equal(hookApi.chatSelection, null);

    // Canonical Land target from resolveLandChatTarget MUST open cleanly
    const landTarget = resolveLandChatTarget(
      {
        parcelId: 'GLAND-SPATIAL',
        customName: 'SPATIAL 🔊',
        stewardUsername: 'landowner',
        centerLat: 37.7749,
        centerLng: -122.4194,
        sculptures: [
          { id: 'sc-1', title: 'Guest Piece', creatorUsername: 'guestartist' }
        ]
      },
      'SPATIAL 🔊'
    );
    assert.equal(landTarget.isLandChatTarget, true);
    assert.equal(landTarget.landStewardUsername, 'landowner');

    let openedLand = false;
    await RTL.act(async () => {
      openedLand = hookApi.openCameraSelectedChat(landTarget, 0, null);
    });
    assert.equal(openedLand, true, 'Canonical Land target must open chat');
    assert.equal(hookApi.chatSelection?.sculpture?.parcelId, 'GLAND-SPATIAL');
    view.unmount();
  });

  test('4. Tapping a 3D object in Mobile AR (useVoxelBrush) never calls openCameraSelectedChat', () => {
    const brushSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/hooks/useVoxelBrush.js'),
      'utf8'
    );
    assert.ok(
      !brushSrc.includes('openCameraSelectedChat'),
      'useVoxelBrush must not reference or invoke openCameraSelectedChat on 3D object taps'
    );
    assert.match(
      brushSrc,
      /onInspectSculpture\(hitSc\)/,
      'Tapping a 3D object in AR preview should inspect the object rather than open chat'
    );
  });

  test('5. Backend chatService rejects chat on standalone objects with no Virtual Land parcel_id', async () => {
    const fakeDb = {
      get: async (sql, params) => {
        if (sql.includes('FROM sculptures WHERE id = ?')) {
          return {
            id: params[0],
            parcel_id: '',
            title: 'Unattached Object',
            lat: 37.7749,
            lng: -122.4194,
            creator_sub: 'u1',
            hidden: 0
          };
        }
        return null;
      },
      all: async () => [],
      run: async () => ({})
    };

    await assert.rejects(
      () =>
        enterChatBoard(fakeDb, {
          sculptureId: 'sc-orphan-1',
          user: { id: 'u1', name: 'Tester' },
          body: { deviceProfile: { isMobile: true } }
        }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Virtual Lands/i);
        return true;
      }
    );

    await assert.rejects(
      () =>
        initChatBoard(fakeDb, {
          sculptureId: 'sc-orphan-1',
          user: { id: 'u1', name: 'Tester' },
          body: { deviceProfile: { isMobile: true } }
        }),
      (err) => {
        assert.equal(err.statusCode, 400);
        assert.match(err.message, /Virtual Lands/i);
        return true;
      }
    );
  });

  test('6. PublishSculptureModal hides Secret Spot Question when adding an object to an existing Land and MobileStudio skips initSculptureChat on existing Lands', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );

    const baseProps = {
      config: { policy: { titleMax: 48, descriptionMax: 240, descriptionMaxWords: 45 } },
      user: { id: 'u-pub-1', username: 'maker', walletAddress: '0x1111111111111111111111111111111111111111' },
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0.2, y: 0, z: 0, color: '#ff006e' },
        { x: 0.4, y: 0, z: 0, color: '#ffd166' }
      ],
      title: 'Art?',
      description: 'Test art',
      cluePrompt: 'What color is the sign?',
      clueAnswer: 'blue',
      termsAccepted: true,
      mcpPairingsState: { mcpActive: false },
      isMobile: true,
      onSubmitPublish: (e) => e?.preventDefault?.(),
      onClose: () => {}
    };

    // 6A) Claiming a brand-new Land (activeTargetLand = null): Secret Spot Question IS shown
    const newLandView = RTL.render(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        activeTargetLand: null
      })
    );
    assert.ok(
      newLandView.getByTestId('publish-secret-question-section'),
      'Secret Spot Question must remain visible when claiming a brand-new Land'
    );
    assert.ok(newLandView.getByTestId('publish-secret-question-toggle'));
    cleanup();

    // 6B) Adding an object to an existing Land: Secret Spot Question MUST be hidden even with draft clue values
    const existingLandView = RTL.render(
      React.createElement(PublishSculptureModal, {
        ...baseProps,
        activeTargetLand: {
          parcelId: 'GLAND-SPATIAL',
          customName: 'SPATIAL 🔊',
          displayName: 'SPATIAL 🔊',
          isFrozen: false
        }
      })
    );
    assert.equal(
      existingLandView.queryByTestId('publish-secret-question-section'),
      null,
      'Secret Spot Question section must be hidden when adding an object to an existing Land'
    );
    assert.equal(existingLandView.queryByTestId('publish-secret-question-toggle'), null);
    assert.equal(existingLandView.queryByTestId('publish-secret-question-fields'), null);
    cleanup();

    // 6C) MobileStudio skips initSculptureChat when res.addedToExistingLand is true
    const mobileStudioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(
      mobileStudioSrc,
      /if\s*\(\s*user\?\.id\s*&&\s*res\?\.sculpture\?\.id\s*&&\s*!res\?\.addedToExistingLand\s*\)/,
      'MobileStudio must skip initSculptureChat when adding an object to an existing Land'
    );
  });
});
