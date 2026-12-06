import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Land Label "Show Details" Button -> Full Land Preview Across All Views', () => {
  let dom;
  let React;
  let RTL;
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
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-land-label-show-details-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    Object.defineProperty(globalThis, 'navigator', {
      value: {
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        clipboard: { writeText: async () => {} }
      },
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    RTL?.cleanup();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. ARFloatingLandLabels renders a "Show Details" button on every floating land label that opens full preview without triggering AR inspect', async () => {
    const { default: ARFloatingLandLabels } = await loadJsxModule(
      'client/src/components/studio/ARFloatingLandLabels.jsx'
    );

    const inspected = [];
    const openedFull = [];
    const lands = [
      { parcelId: 'GLAND-A', displayName: 'Eyeball Pumpkin 1', isInside: false },
      { parcelId: 'GLAND-B', displayName: '2nd & Main East', isInside: false }
    ];
    const projectedLabels = [
      { parcelId: 'GLAND-A', visible: true, mode: 'tracking', pillX: 110, pillY: 180, anchorX: 110, anchorY: 260, showLeader: true },
      { parcelId: 'GLAND-B', visible: true, mode: 'tracking', pillX: 210, pillY: 240, anchorX: 250, anchorY: 310, showLeader: true }
    ];

    const view = RTL.render(
      React.createElement(ARFloatingLandLabels, {
        lands,
        projectedLabels,
        onInspectLand: (l) => inspected.push(l.parcelId),
        onOpenLandPreview: (l) => openedFull.push(l.parcelId)
      })
    );

    const detailsBtns = view.getAllByTestId('ar-floating-land-details-btn');
    assert.equal(detailsBtns.length, 2, 'Every visible floating AR land label must include a Show Details button');
    assert.equal(detailsBtns[0].textContent, 'Show Details');
    assert.equal(detailsBtns[1].textContent, 'Show Details');

    RTL.fireEvent.click(detailsBtns[1]);
    assert.deepEqual(openedFull, ['GLAND-B']);
    assert.deepEqual(inspected, [], 'Clicking Show Details must go straight to full preview without firing AR inspect');
  });

  test('2. MobileIsometricMap renders "Show Details" on the land label in Nearest Lands mode and hides it inside PlotVisitView showcaseMode', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );

    const parcel = {
      parcelId: 'GLAND-SPACE1',
      displayName: 'Spaceman Land',
      centerLat: 39.7285,
      centerLng: -121.8375,
      volume: {
        centerLat: 39.7285,
        centerLng: -121.8375,
        widthMeters: 10,
        depthMeters: 10,
        heightMeters: 8
      }
    };

    const openedFull = [];
    const selected = [];
    const view = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [parcel],
        sculptures: [],
        selectedParcelId: 'GLAND-SPACE1',
        showcaseMode: false,
        onSelectLand: (p) => selected.push(p.parcelId),
        onOpenLandPreview: (p) => openedFull.push(p.parcelId)
      })
    );

    const detailsBtn = view.getByTestId('plot-land-label-details-btn');
    assert.equal(detailsBtn.textContent, 'Show Details');
    RTL.fireEvent.click(detailsBtn);
    assert.deepEqual(openedFull, ['GLAND-SPACE1']);
    assert.deepEqual(selected, []);
    RTL.cleanup();

    // Inside PlotVisitView (showcaseMode=true), Show Details button is NOT duplicated on the label
    const showcaseView = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [parcel],
        sculptures: [],
        selectedParcelId: 'GLAND-SPACE1',
        showcaseMode: true,
        onOpenLandPreview: (p) => openedFull.push(p.parcelId)
      })
    );
    assert.equal(showcaseView.queryByTestId('plot-land-label-details-btn'), null);
  });

  test('3. MobileMapSheet forwards onOpenLandPreview to 3D map, 2D map, and full-screen dock Show Details button', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const openedFull = [];
    const parcels = [
      {
        parcelId: 'GLAND-SPACE1',
        customName: 'Spaceman Land',
        centerLat: 39.7285,
        centerLng: -121.8375,
        stewardStatus: 'awakened',
        sculptureCount: 1,
        volume: {
          centerLat: 39.7285,
          centerLng: -121.8375,
          widthMeters: 8,
          depthMeters: 8,
          heightMeters: 6
        }
      }
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375 },
        mapParcels: parcels,
        displayedMapSculptures: [],
        areaSculpturesSorted: [],
        areaFilterMode: 'nearby',
        initialDimensionMode: '3d',
        onOpenLandPreview: (land) => openedFull.push(land.parcelId),
        onClose: () => {}
      })
    );

    // Compact 3D map label has Show Details
    const labelDetailsBtn = view.getByTestId('plot-land-label-details-btn');
    RTL.fireEvent.click(labelDetailsBtn);
    assert.deepEqual(openedFull, ['GLAND-SPACE1']);

    // Expand full-screen map via in-map icon button -> dock also exposes Show Details
    assert.equal(view.queryByTestId('mobile-map-expand-header-btn'), null);
    RTL.fireEvent.click(view.getByTestId('mobile-map-fullscreen-btn'));
    const dockDetailsBtn = view.getByTestId('mobile-map-dock-show-details-btn');
    assert.equal(dockDetailsBtn.textContent, 'Show Details');
    RTL.fireEvent.click(dockDetailsBtn);
    assert.deepEqual(openedFull, ['GLAND-SPACE1', 'GLAND-SPACE1']);
  });

  test('4. MapView3D, MapView, DesktopHub, MobileStudio, and styles.css wire "Show Details" consistently across every land label', () => {
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const map2dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView.jsx'), 'utf8');
    const desktopSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    const mobileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MobileStudio.jsx'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    assert.match(map3dSrc, /map3d-land-details-btn/);
    assert.match(map3dSrc, /detailsBtn\.textContent\s*=\s*'Show Details'/);
    assert.match(map3dSrc, /onOpenLandPreviewRef\.current\?\.\(p\)/);

    assert.match(map2dSrc, /data-testid="map-land-details-btn"/);
    assert.match(map2dSrc, />Show Details<\/button>/);
    assert.match(map2dSrc, /onOpenLandPreviewRef\.current\?\.\(p\)/);

    assert.match(desktopSrc, /onOpenLandPreview=\{openLandShowcase\}/);
    assert.match(mobileSrc, /const openMobileLandFullPreview = useCallback/);
    assert.match(mobileSrc, /<ARFloatingLandLabels[\s\S]*?onOpenLandPreview=\{openMobileLandFullPreview\}/);
    assert.match(mobileSrc, /<MobileMapSheet[\s\S]*?onOpenLandPreview=\{openMobileLandFullPreview\}/);

    assert.match(css, /\.map3d-land-label-details-btn\s*\{/);
    assert.match(css, /\.map-land-label-details-btn\s*\{/);
    assert.match(css, /\.plot-iso-land-details-btn\s*\{/);
    assert.match(css, /\.ar-floating-land-details-btn\s*\{/);
    assert.match(css, /\.mobile-land-compact-row\s*\{/);
    assert.match(css, /\.mobile-land-show-details-btn\s*\{/);
  });

  test('5. Nearest Lands list rows each include a one-tap Show Details button that opens full preview without expanding or focusing the row', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const openedFull = [];
    const selectedParcels = [];
    const parcels = [
      {
        parcelId: 'GLAND-SPACE1',
        customName: 'Spaceman Land',
        ownerSub: 'user-owner',
        centerLat: 39.7285,
        centerLng: -121.8375,
        stewardStatus: 'awakened',
        sculptureCount: 1,
        volume: {
          centerLat: 39.7285,
          centerLng: -121.8375,
          widthMeters: 8,
          depthMeters: 8,
          heightMeters: 6
        }
      },
      {
        parcelId: 'GLAND-SPATIAL2',
        customName: 'SPATIAL',
        ownerSub: 'user-other',
        centerLat: 39.7288,
        centerLng: -121.8378,
        stewardStatus: 'awakened',
        sculptureCount: 2,
        volume: {
          centerLat: 39.7288,
          centerLng: -121.8378,
          widthMeters: 10,
          depthMeters: 6,
          heightMeters: 5
        }
      }
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        user: { id: 'user-owner', username: 'owner' },
        ownedParcelIds: ['GLAND-SPACE1'],
        location: { lat: 39.7285, lng: -121.8375 },
        mapParcels: parcels,
        displayedMapSculptures: [],
        areaSculpturesSorted: [],
        areaFilterMode: 'all',
        initialDimensionMode: '3d',
        onSelectParcel: (pid) => selectedParcels.push(pid),
        onOpenLandPreview: (land) => openedFull.push(land.parcelId),
        onClose: () => {}
      })
    );

    const cards = view.getAllByTestId('mobile-land-card');
    assert.equal(cards.length, 2);

    const rowButtons = view.getAllByTestId('land-card-show-details-btn');
    assert.equal(rowButtons.length, 2, 'Every Nearest Lands row must render a Show Details button');
    assert.equal(rowButtons[0].textContent, 'Show Details');
    assert.equal(rowButtons[1].textContent, 'Show Details');

    // Click Show Details on the second (non-owned) land row -> goes straight to full preview
    RTL.fireEvent.click(rowButtons[1]);
    assert.deepEqual(openedFull, ['GLAND-SPATIAL2']);
    assert.deepEqual(
      selectedParcels,
      [],
      'Clicking row Show Details must not trigger card blank-area map focus/selection'
    );
    assert.equal(
      cards[1].getAttribute('data-expanded'),
      'false',
      'Clicking row Show Details must not toggle inline card expansion'
    );

    // Click Show Details on the first (owned) land row -> opens that land too
    RTL.fireEvent.click(rowButtons[0]);
    assert.deepEqual(openedFull, ['GLAND-SPATIAL2', 'GLAND-SPACE1']);

    RTL.cleanup();

    // When onOpenLandPreview is omitted, no dead Show Details row button is rendered
    const noHandlerView = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375 },
        mapParcels: parcels,
        displayedMapSculptures: [],
        areaSculpturesSorted: [],
        areaFilterMode: 'all',
        initialDimensionMode: '3d',
        onClose: () => {}
      })
    );
    assert.equal(noHandlerView.queryAllByTestId('land-card-show-details-btn').length, 0);
  });
});
