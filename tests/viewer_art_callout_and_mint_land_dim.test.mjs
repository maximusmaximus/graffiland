import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  buildArrowheadPoints,
  buildViewerHudReservedRects,
  computeViewerArtworkCallouts
} from '../client/src/utils/viewerArtworkCallouts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function rectsOverlap(a, b) {
  return (
    a.x < b.x + b.w &&
    a.x + a.w > b.x &&
    a.y < b.y + b.h &&
    a.y + a.h > b.y
  );
}

describe('Model Details Artwork Leader-Line Callouts & Mint Land 75% Transparency', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let SculptureModal;
  let MapView3D;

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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.ui-callout-mint-dim-'));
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
    ({ default: MapView3D } = await loadJsxModule('client/src/components/MapView3D.jsx'));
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

  test('1. computeViewerArtworkCallouts places non-overlapping labels with elbow leader lines & arrowheads pointing to art inside viewport bounds', () => {
    const reserved = buildViewerHudReservedRects({ viewportWidth: 820, viewportHeight: 540 });
    const callouts = computeViewerArtworkCallouts({
      items: [
        { id: 'sc-main', title: 'GW X Studio', isPrimary: true, targetX: 410, targetY: 290 },
        { id: 'sc-sib-1', title: 'Clown Rat', isPrimary: false, canEdit: true, targetX: 280, targetY: 250 },
        { id: 'sc-sib-2', title: 'Santa Bunny', isPrimary: false, canEdit: true, targetX: 540, targetY: 310 }
      ],
      viewportWidth: 820,
      viewportHeight: 540,
      reservedRects: reserved,
      marginPx: 12
    });

    assert.equal(callouts.length, 3);
    assert.equal(callouts[0].id, 'sc-main');
    assert.equal(callouts[0].isPrimary, true);

    for (const c of callouts) {
      assert.ok(c.pillX >= 12 && c.pillX + c.pillW <= 820 - 12, `Label ${c.id} must stay horizontally within viewport`);
      assert.ok(c.pillY >= 12 && c.pillY + c.pillH <= 540 - 12, `Label ${c.id} must stay vertically within viewport`);
      assert.ok(c.polylinePoints.split(' ').length === 3, `Expected 3-point elbow polyline for ${c.id}`);
      assert.ok(c.arrowPoints.split(' ').length === 3, `Expected arrowhead triangle for ${c.id}`);
      assert.ok(c.polylinePoints.endsWith(`${c.targetX},${c.targetY}`), `Leader line must point to target (${c.targetX},${c.targetY})`);
      const rect = { x: c.pillX, y: c.pillY, w: c.pillW, h: c.pillH };
      for (const hud of reserved) {
        assert.equal(rectsOverlap(rect, hud), false, `Label ${c.id} must not overlap corner HUD`);
      }
    }

    // Labels must not overlap one another
    for (let i = 0; i < callouts.length; i += 1) {
      for (let j = i + 1; j < callouts.length; j += 1) {
        const a = { x: callouts[i].pillX, y: callouts[i].pillY, w: callouts[i].pillW, h: callouts[i].pillH };
        const b = { x: callouts[j].pillX, y: callouts[j].pillY, w: callouts[j].pillW, h: callouts[j].pillH };
        assert.equal(rectsOverlap(a, b), false, `Callout labels ${callouts[i].id} and ${callouts[j].id} must not overlap`);
      }
    }

    assert.equal(buildArrowheadPoints(10, 10, 11, 11), '');
  });

  test('2. Desktop SculptureModal renders leader line + label pointed to the art on the land (and sibling art), while Mobile stays clean', async () => {
    const parcel = {
      parcelId: 'GLAND-GWX',
      customName: 'GW X Studio Land',
      displayName: 'GW X Studio Land',
      ownerSub: 'google:max',
      volume: {
        parcelId: 'GLAND-GWX',
        centerLat: 39.7304,
        centerLng: -121.8392,
        widthMeters: 10,
        depthMeters: 14,
        heightMeters: 8
      }
    };
    const mainSc = {
      id: 'sc-gwx',
      title: 'GW X Studio',
      description: 'Secret art sauce!',
      creatorSub: 'google:max',
      creatorUsername: 'max',
      parcelId: 'GLAND-GWX',
      parcelName: 'GW X Studio Land',
      lat: 39.7304,
      lng: -121.8392,
      voxelCount: 243,
      voxels: [{ x: 0, y: 0, z: 0, color: '#c084fc' }],
      anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0 },
      currentRev: 1,
      polScore: 87
    };
    const sibSc = {
      ...mainSc,
      id: 'sc-gwx-sib',
      title: 'Neon Totem',
      anchorOffset: { dx: 2, dy: 0, dz: -2, yaw: 0 }
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/lands/GLAND-GWX')) {
        return new Response(JSON.stringify({ parcel, sculptures: [mainSc, sibSc] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/sculptures/sc-gwx')) {
        return new Response(JSON.stringify({ sculpture: mainSc }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true, revisions: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      // Desktop: shows leader line + label pointed to GW X Studio and sibling art
      setInnerWidth(1280);
      const desktopView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: mainSc,
          user: null,
          config: {},
          allParcels: [parcel],
          allSculptures: [mainSc, sibSc],
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(desktopView.getByTestId('viewer-art-callout-svg'));
        assert.ok(desktopView.getByTestId('viewer-art-callout-label'));
      });

      const viewer = desktopView.getByTestId('sculpture-viewer-3d');
      assert.equal(viewer.getAttribute('data-art-callouts'), 'on');

      const primaryLabel = desktopView.getByTestId('viewer-art-callout-label');
      assert.match(primaryLabel.textContent, /GW X Studio/);
      assert.equal(primaryLabel.getAttribute('data-primary'), 'true');

      const lines = desktopView.getAllByTestId('viewer-art-leader-line');
      assert.ok(lines.length >= 2, `Expected leader lines for primary + sibling art, got ${lines.length}`);
      const primaryLine = lines.find((el) => el.getAttribute('data-primary') === 'true');
      assert.ok(primaryLine);
      assert.ok(primaryLine.querySelector('.viewer-art-leader-stem')?.getAttribute('points'));
      assert.ok(primaryLine.querySelector('.viewer-art-leader-arrow')?.getAttribute('points'));
      assert.ok(primaryLine.querySelector('.viewer-art-leader-dot'));

      const siblingLabel = desktopView.getByTestId('viewer-art-callout-label-sc-gwx-sib');
      assert.match(siblingLabel.textContent, /Neon Totem/);
      cleanup();

      // Mobile: keeps clean HUD (ghost icons bar only; no extra callout clutter)
      setInnerWidth(390);
      const mobileView = RTL.render(
        React.createElement(SculptureModal, {
          sculpture: mainSc,
          user: null,
          config: {},
          allParcels: [parcel],
          allSculptures: [mainSc, sibSc],
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => {
        assert.ok(mobileView.getByTestId('sculpture-viewer-3d'));
      });
      assert.equal(mobileView.queryByTestId('viewer-art-callout-svg'), null);
      assert.equal(mobileView.queryByTestId('viewer-art-callout-label'), null);
      assert.ok(mobileView.getByTestId('viewer-ghost-siblings-bar'));
    } finally {
      globalThis.fetch = origFetch;
      cleanup();
    }
  });

  test('3. Mint Land view dims other lands and labels to 75% transparent (0.25 opacity) and restores to 1.0 when exited', async () => {
    setInnerWidth(1280);
    const sampleParcel = {
      parcelId: 'GLAND-OTHER1',
      customName: 'Existing Land',
      centerLat: 37.7749,
      centerLng: -122.4194,
      volume: {
        parcelId: 'GLAND-OTHER1',
        centerLat: 37.7749,
        centerLng: -122.4194,
        widthMeters: 12,
        depthMeters: 12,
        heightMeters: 10
      }
    };

    try {
      const view = RTL.render(
        React.createElement(MapView3D, {
          parcels: [sampleParcel],
          sculptures: [],
          draftParcels: [],
          drawMode: false,
          mintLandMode: false
        })
      );

      const stage = view.container.querySelector('.map3d-stage');
      const mapContainer = view.container.querySelector('.map-container');
      assert.equal(stage.getAttribute('data-mint-land-mode'), 'off');
      assert.equal(stage.getAttribute('data-other-lands-opacity'), '1');
      assert.equal(mapContainer.classList.contains('is-mint-land-view'), false);
      assert.equal(view.getByTestId('map3d-floating-pins-layer').getAttribute('data-mint-dimmed'), 'false');
      assert.equal(view.getByTestId('map3d-floating-artwork-layer').getAttribute('data-mint-dimmed'), 'false');

      // Enter "Mint Land" view (even if drawMode is later toggled off while still on Mint Land tab)
      view.rerender(
        React.createElement(MapView3D, {
          parcels: [sampleParcel],
          sculptures: [],
          draftParcels: [],
          drawMode: false,
          mintLandMode: true
        })
      );

      assert.equal(stage.getAttribute('data-mint-land-mode'), 'on');
      assert.equal(stage.getAttribute('data-other-lands-opacity'), '0.25');
      assert.equal(mapContainer.classList.contains('is-mint-land-view'), true);
      assert.equal(view.getByTestId('map3d-floating-pins-layer').getAttribute('data-mint-dimmed'), 'true');
      assert.equal(view.getByTestId('map3d-floating-artwork-layer').getAttribute('data-mint-dimmed'), 'true');

      // Selecting a just-minted land (`owned:...` or `selectedParcelId`) while NOT drawing
      // lights that land & its label up at 100% while keeping other lands dimmed to 0.25
      view.rerender(
        React.createElement(MapView3D, {
          parcels: [sampleParcel],
          sculptures: [],
          draftParcels: [],
          drawMode: false,
          mintLandMode: true,
          selectedDraftId: 'owned:GLAND-OTHER1',
          selectedParcelId: 'GLAND-OTHER1'
        })
      );

      assert.equal(stage.getAttribute('data-mint-land-mode'), 'on');
      assert.equal(stage.getAttribute('data-mint-lit-parcel-id'), 'GLAND-OTHER1');
      assert.equal(mapContainer.classList.contains('is-mint-land-view'), true);
      assert.equal(mapContainer.classList.contains('has-mint-lit-land'), true);
      assert.equal(view.getByTestId('map3d-floating-pins-layer').getAttribute('data-mint-dimmed'), 'partial');
      const litPin = view.container.querySelector('.map3d-owned-action-pin.is-mint-lit');
      assert.ok(litPin, 'Selected minted land label must carry .is-mint-lit for 100% visibility');
      assert.equal(litPin.dataset.focused, 'true');

      // Toggling drawMode ON while drafting dims background lands again so the draft stands out
      view.rerender(
        React.createElement(MapView3D, {
          parcels: [sampleParcel],
          sculptures: [],
          draftParcels: [],
          drawMode: true,
          mintLandMode: true,
          selectedDraftId: 'owned:GLAND-OTHER1',
          selectedParcelId: 'GLAND-OTHER1'
        })
      );

      assert.equal(mapContainer.classList.contains('has-mint-lit-land'), false);
      assert.equal(view.getByTestId('map3d-floating-pins-layer').getAttribute('data-mint-dimmed'), 'true');

      // Exit Mint Land view -> restores full 100% opacity
      view.rerender(
        React.createElement(MapView3D, {
          parcels: [sampleParcel],
          sculptures: [],
          draftParcels: [],
          drawMode: false,
          mintLandMode: false
        })
      );

      assert.equal(stage.getAttribute('data-mint-land-mode'), 'off');
      assert.equal(stage.getAttribute('data-other-lands-opacity'), '1');
      assert.equal(mapContainer.classList.contains('is-mint-land-view'), false);
      assert.equal(mapContainer.classList.contains('has-mint-lit-land'), false);
      assert.equal(view.getByTestId('map3d-floating-pins-layer').getAttribute('data-mint-dimmed'), 'false');
      assert.equal(view.getByTestId('map3d-floating-artwork-layer').getAttribute('data-mint-dimmed'), 'false');
    } finally {
      cleanup();
    }
  });

  test('4. CSS, helpers & MapView3D dim other lands to 0.25 during drafting while keeping selected / just-minted / solo lands 100% lit with crisp labels', async () => {
    const css = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    const mapSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'MapView3D.jsx'), 'utf8');
    const hubSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'components', 'DesktopHub.jsx'), 'utf8');
    const threeSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', 'utils', 'map3dSculptureLayer.js'), 'utf8');
    const {
      resolveEffectiveSelectedParcelId,
      resolveMintViewLandHighlight
    } = await import('../client/src/utils/landMapHelpers.js');

    // Pure highlight logic checks
    assert.equal(
      resolveEffectiveSelectedParcelId({ selectedParcelId: '', selectedDraftId: 'owned:gland-minilake' }),
      'GLAND-MINILAKE'
    );
    assert.equal(
      resolveEffectiveSelectedParcelId({ selectedParcelId: 'GLAND-OLD', selectedDraftId: 'draft-123' }),
      ''
    );
    // Just minted / selected land in Mint Land tab (not drawing) -> 100% lit
    assert.deepEqual(
      resolveMintViewLandHighlight({
        isMintLandView: true,
        drawMode: false,
        isSelectedParcel: true
      }),
      { isLit: true, opacity: 1 }
    );
    // Solo land in viewport with no drafts & not drawing -> 100% lit
    assert.deepEqual(
      resolveMintViewLandHighlight({
        isMintLandView: true,
        drawMode: false,
        hasActiveDrafts: false,
        isSelectedParcel: false,
        isSoloInView: true
      }),
      { isLit: true, opacity: 1 }
    );
    // Actively drawing -> existing lands dim to 0.25
    assert.deepEqual(
      resolveMintViewLandHighlight({
        isMintLandView: true,
        drawMode: true,
        isSelectedParcel: true,
        isSoloInView: true
      }),
      { isLit: false, opacity: 0.25 }
    );
    // Other unselected land when multiple lands are visible -> 0.25
    assert.deepEqual(
      resolveMintViewLandHighlight({
        isMintLandView: true,
        drawMode: false,
        hasActiveDrafts: false,
        isSelectedParcel: false,
        isSoloInView: false
      }),
      { isLit: false, opacity: 0.25 }
    );

    assert.match(css, /\.map-container\.is-mint-land-view:not\(\.has-mint-lit-land\) \.map3d-floating-pins-layer,[\s\S]*opacity:\s*0\.25;/);
    assert.match(css, /\.map-container\.is-mint-land-view\.has-mint-lit-land \.map3d-floating-pins-layer \.map3d-owned-action-pin\.is-mint-lit[\s\S]*opacity:\s*1 !important;/);
    assert.match(mapSrc, /const OTHER_LANDS_MINT_OPACITY = 0\.25;/);
    assert.match(mapSrc, /owned-lands-floor-fill[\s\S]*0\.2 \* otherAlphaScale/);
    assert.match(mapSrc, /owned-lands-floor-outline[\s\S]*0\.92 \* otherAlphaScale/);
    assert.match(mapSrc, /ctx\.globalAlpha = otherLandAlpha;/);
    assert.match(mapSrc, /litHighlight:\s*isLitHeroParcel/);
    assert.match(hubSrc, /mintLandMode=\{sidebarTab === 'land' \|\| drawMode\}/);
    assert.match(threeSrc, /setGlobalOpacity\(alpha = 1/);
  });
});
