import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Mobile Model Details 3D Viewer — Clean HUD (Ghost Icons Only)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let SculptureModal;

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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.ui-mobile-sc-viewer-'));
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
    ({ default: SculptureModal } = await loadJsxModule('client/src/components/SculptureModal.jsx'));
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  function setInnerWidth(w) {
    Object.defineProperty(dom.window, 'innerWidth', {
      value: w,
      writable: true,
      configurable: true
    });
  }

  function buildFixtures({ withSiblings = true } = {}) {
    const parcel = {
      parcelId: 'GLAND-DRUGDEN',
      customName: 'DRUGDEN',
      displayName: 'DRUGDEN',
      ownerSub: 'google:bigdog',
      volume: {
        parcelId: 'GLAND-DRUGDEN',
        centerLat: 39.73,
        centerLng: -121.84,
        widthMeters: 22.9,
        depthMeters: 22.4,
        heightMeters: 32.5
      }
    };
    const mainSculpture = {
      id: 'sc-squiggle',
      title: 'Squiggle',
      description: 'Test sculpture.',
      creatorSub: 'google:bigdog',
      creatorUsername: 'bigdog',
      creatorName: '@bigdog',
      recipientAddress: '0x2222222222222222222222222222222222222222',
      parcelId: 'GLAND-DRUGDEN',
      parcelName: 'DRUGDEN',
      lat: 39.73,
      lng: -121.84,
      voxelCount: 858,
      voxels: [
        { x: 0, y: 0, z: 0, color: '#00f5d4' },
        { x: 0.2, y: 0.2, z: 0.2, color: '#ff3e7f' }
      ],
      anchorOffset: { dx: -1.2, dy: 0, dz: 2.1, yaw: 65 },
      currentRev: 1,
      polScore: 97,
      viewerIsLandOwner: true,
      chain: { tokenId: '1', royaltyPercent: 5, simulated: true, txHash: '0x055645f7aaaa' },
      ipfs: { metadataCid: 'bafy1' }
    };
    const siblings = withSiblings
      ? [
          {
            ...mainSculpture,
            id: 'sc-clown-rat',
            title: 'Clown Rat',
            anchorOffset: { dx: 2.5, dy: 0, dz: -2.0, yaw: 0 }
          },
          {
            ...mainSculpture,
            id: 'sc-santa-bunny',
            title: 'Santa Bunny',
            anchorOffset: { dx: -3.0, dy: 0, dz: -1.5, yaw: 30 }
          }
        ]
      : [];
    const user = {
      id: 'google:bigdog',
      username: 'bigdog',
      walletAddress: '0x2222222222222222222222222222222222222222'
    };
    return { parcel, mainSculpture, siblings, user };
  }

  function mockFetchForLand({ parcel, mainSculpture, siblings }) {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/GLAND-DRUGDEN')) {
        return new Response(
          JSON.stringify({ parcel, sculptures: [mainSculpture, ...siblings] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/sculptures/sc-squiggle')) {
        return new Response(JSON.stringify({ sculpture: mainSculpture }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true, revisions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };
    return () => {
      globalThis.fetch = origFetch;
    };
  }

  test('1. Mobile viewport (390px) removes corner icons, badges, gizmo legend, and map buttons while keeping ghost icons', async () => {
    setInnerWidth(390);
    const fixtures = buildFixtures({ withSiblings: true });
    const restoreFetch = mockFetchForLand(fixtures);
    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: fixtures.mainSculpture,
          user: fixtures.user,
          config: {},
          allParcels: [fixtures.parcel],
          allSculptures: [fixtures.mainSculpture, ...fixtures.siblings],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('sculpture-viewer-3d'));
        assert.ok(view.getByTestId('viewer-ghost-siblings-bar'));
      });

      const viewer = view.getByTestId('sculpture-viewer-3d');
      assert.equal(viewer.getAttribute('data-mobile-clean-hud'), 'true');
      assert.ok(viewer.className.includes('is-mobile-clean-hud'));

      // Top-left & top-right icons/badges are removed on mobile
      assert.equal(view.queryByTestId('sculpture-viewer-corner-tl'), null);
      assert.equal(view.queryByTestId('sculpture-vertical-height-badge'), null);
      assert.equal(view.queryByTestId('sculpture-corner-land-pill'), null);
      assert.equal(view.queryByTestId('sculpture-corner-transform-pill'), null);
      assert.equal(view.queryByTestId('sculpture-viewer-corner-tr'), null);
      assert.equal(view.queryByTestId('sculpture-corner-stats'), null);

      // Camera / bounds / gizmo buttons and gizmo HUD legend are removed on mobile
      assert.equal(view.queryByTestId('sculpture-camera-controls'), null);
      assert.equal(view.queryByTestId('sculpture-focus-model-btn'), null);
      assert.equal(view.queryByTestId('sculpture-fit-land-btn'), null);
      assert.equal(view.queryByTestId('sculpture-land-preview-toggle'), null);
      assert.equal(view.queryByTestId('sculpture-gizmo-toggle'), null);
      assert.equal(view.queryByTestId('sculpture-cam-reset-btn'), null);
      assert.equal(view.queryByTestId('sculpture-gizmo-hud'), null);

      // Ghost icons bar & chips remain present and editable
      assert.ok(view.getByTestId('viewer-ghost-siblings-bar'));
      assert.ok(view.getByTestId('viewer-ghost-chip-sc-clown-rat'));
      assert.ok(view.getByTestId('viewer-ghost-chip-sc-santa-bunny'));
      assert.equal(
        view.getByTestId('viewer-ghost-chip-sc-clown-rat').getAttribute('data-can-edit'),
        'true'
      );
    } finally {
      restoreFetch();
      cleanup();
    }
  });

  test('2. Mobile viewport with no sibling ghosts renders zero corner overlay stacks inside the 3D viewer', async () => {
    setInnerWidth(390);
    const fixtures = buildFixtures({ withSiblings: false });
    const restoreFetch = mockFetchForLand(fixtures);
    try {
      const view = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: fixtures.mainSculpture,
          user: fixtures.user,
          config: {},
          allParcels: [fixtures.parcel],
          allSculptures: [fixtures.mainSculpture],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('sculpture-viewer-3d'));
      });

      assert.equal(view.queryByTestId('sculpture-viewer-corner-tl'), null);
      assert.equal(view.queryByTestId('sculpture-viewer-corner-tr'), null);
      assert.equal(view.queryByTestId('sculpture-viewer-corner-bl'), null);
      assert.equal(view.queryByTestId('viewer-ghost-siblings-bar'), null);
      assert.equal(view.queryByTestId('sculpture-camera-controls'), null);
      assert.equal(view.queryByTestId('sculpture-gizmo-hud'), null);
    } finally {
      restoreFetch();
      cleanup();
    }
  });

  test('3. Explicit isMobile prop enforces clean mobile 3D viewer HUD even at wider viewports, while desktop keeps full HUD', async () => {
    setInnerWidth(1280);
    const fixtures = buildFixtures({ withSiblings: true });
    const restoreFetch = mockFetchForLand(fixtures);
    try {
      // MobileStudio passes isMobile={true}
      const mobileView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: fixtures.mainSculpture,
          user: fixtures.user,
          config: {},
          isMobile: true,
          allParcels: [fixtures.parcel],
          allSculptures: [fixtures.mainSculpture, ...fixtures.siblings],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(mobileView.getByTestId('viewer-ghost-siblings-bar'));
      });
      assert.equal(mobileView.queryByTestId('sculpture-viewer-corner-tl'), null);
      assert.equal(mobileView.queryByTestId('sculpture-viewer-corner-tr'), null);
      assert.equal(mobileView.queryByTestId('sculpture-camera-controls'), null);
      assert.equal(mobileView.queryByTestId('sculpture-gizmo-hud'), null);
      cleanup();

      // Desktop keeps full 4-corner HUD + buttons + ghost bar
      const desktopView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: fixtures.mainSculpture,
          user: fixtures.user,
          config: {},
          isMobile: false,
          allParcels: [fixtures.parcel],
          allSculptures: [fixtures.mainSculpture, ...fixtures.siblings],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(desktopView.getByTestId('sculpture-viewer-corner-tl'));
        assert.ok(desktopView.getByTestId('sculpture-viewer-corner-tr'));
        assert.ok(desktopView.getByTestId('sculpture-camera-controls'));
        assert.ok(desktopView.getByTestId('viewer-ghost-siblings-bar'));
      });
      assert.equal(
        desktopView.getByTestId('sculpture-viewer-3d').getAttribute('data-mobile-clean-hud'),
        'false'
      );
      assert.ok(desktopView.getByTestId('sculpture-focus-model-btn'));
      assert.ok(desktopView.getByTestId('sculpture-fit-land-btn'));
      assert.ok(desktopView.getByTestId('sculpture-gizmo-info-tip'));
      assert.ok(desktopView.getByTestId('sculpture-viewer-edit-actions'));
      assert.equal(desktopView.queryByTestId('sculpture-gizmo-hud'), null);
    } finally {
      restoreFetch();
      cleanup();
    }
  });

  test('4. CSS enforces mobile clean-viewer rules under .is-mobile-clean-hud and @media (max-width: 768px)', () => {
    const css = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    assert.match(css, /\.sculpture-viewer-wrap\.is-mobile-clean-hud\s+\.viewer-corner-controls/);
    assert.match(css, /@media \(max-width: 768px\)[\s\S]*\.modal-card\.sculpture-modal-card\s+\.viewer-corner-controls/);
    assert.match(css, /@media \(max-width: 768px\)[\s\S]*\.modal-card\.sculpture-modal-card\s+\.viewer-corner-stack\.is-top-left/);
    assert.match(css, /@media \(max-width: 768px\)[\s\S]*\.modal-card\.sculpture-modal-card\s+\.viewer-corner-stack\.is-top-right/);
  });
});
