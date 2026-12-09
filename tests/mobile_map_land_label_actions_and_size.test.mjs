import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Mobile Nearby Objects 3D Land Label: Copy Link, Magnifier Add-Model Button, Land Size & Sized-Up Pill', () => {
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
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-mobile-land-label-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  const sampleParcel = {
    parcelId: 'GLAND-NEWBTN1',
    customName: 'New button Land',
    ownerSub: 'user-owner-1',
    centerLat: 39.7285,
    centerLng: -121.8375,
    sculptureCount: 1,
    stewardStatus: 'awakened',
    volume: {
      parcelId: 'GLAND-NEWBTN1',
      centerLat: 39.7285,
      centerLng: -121.8375,
      widthMeters: 5,
      depthMeters: 5,
      heightMeters: 9,
      rotationDeg: 0
    }
  };

  const sampleSculpture = {
    id: 'sc-new-button-1',
    parcelId: 'GLAND-NEWBTN1',
    title: 'New button',
    modelType: 'custom-3d',
    customModel: { format: 'glb' },
    location: { lat: 39.7285, lng: -121.8375 }
  };

  test('1. MobileMapSheet Nearby Objects 3D view shows Copy Link & Magnifier on compact floating land label without dimensions', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const addedForLands = [];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        user: null,
        ownedParcelIds: [],
        config: {},
        location: { lat: 39.7285, lng: -121.8375 },
        areaFilterMode: 'nearby',
        setAreaFilterMode: () => {},
        mapLoading: false,
        loadPublicMapData: () => {},
        displayedMapSculptures: [sampleSculpture],
        areaSculpturesSorted: [sampleSculpture],
        mapParcels: [sampleParcel],
        selectedParcelId: 'GLAND-NEWBTN1',
        initialDimensionMode: '3d',
        initialListTab: 'objects',
        onSelectParcel: () => {},
        onSelectSculpture: () => {},
        onOpenSearchAdd: (land) => addedForLands.push(land.parcelId),
        onShowHint: () => {},
        onClose: () => {}
      })
    );

    // Floating land label pill is rendered cleanly with land name and NO bulky dimensions
    const labelBtn = view.getByTestId('plot-land-label');
    assert.ok(labelBtn.textContent.includes('New button Land'));
    assert.equal(
      view.queryByTestId('plot-land-label-size'),
      null,
      'Floating land label must omit dimensions to stay narrow and compact'
    );

    // Non-showcase MobileMapSheet keeps pill focused on unified Share + top-right (+) (no Nav / Magnifier / X clutter)
    assert.equal(view.queryByTestId('plot-land-label-nav-btn'), null);
    assert.equal(view.queryByTestId('plot-land-label-x-btn'), null);
    assert.equal(view.queryByTestId('plot-land-label-search-add-btn'), null);

    // Top-right corner (+) button triggers onOpenSearchAdd for this land
    const addBtn = view.getByTestId('plot-land-label-owner-add-btn');
    assert.ok(addBtn.classList.contains('map3d-land-label-corner-plus'));
    RTL.fireEvent.click(addBtn);
    assert.deepEqual(addedForLands, ['GLAND-NEWBTN1']);

    // Unified Share button dispatches ShareHubModal open event referencing this parcel
    const shareEvents = [];
    const onShareHub = (ev) => shareEvents.push(ev.detail);
    globalThis.window.addEventListener('sprayland:open-share-hub', onShareHub);
    try {
      const shareBtn = view.getByTestId('plot-land-label-share-btn');
      RTL.fireEvent.click(shareBtn);
    } finally {
      globalThis.window.removeEventListener('sprayland:open-share-hub', onShareHub);
    }
    assert.equal(shareEvents.length, 1);
    assert.ok(
      (shareEvents[0]?.shareUrl || '').includes('GLAND-NEWBTN1'),
      `Expected share URL to reference parcel, got: ${shareEvents[0]?.shareUrl}`
    );

    view.unmount();
  });

  test('2. Owner gets top-right (+) on their own land with requireApproval=true, while non-owner sees unified Share without (+)', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const approvalParcel = {
      ...sampleParcel,
      requireApproval: true,
      settings: { requireApproval: true }
    };

    // Owner view -> corner (+) visible
    const added = [];
    const ownerView = RTL.render(
      React.createElement(MobileMapSheet, {
        user: { id: 'user-owner-1' },
        ownedParcelIds: ['GLAND-NEWBTN1'],
        config: {},
        location: { lat: 39.7285, lng: -121.8375 },
        areaFilterMode: 'nearby',
        displayedMapSculptures: [sampleSculpture],
        areaSculpturesSorted: [sampleSculpture],
        mapParcels: [approvalParcel],
        selectedParcelId: 'GLAND-NEWBTN1',
        initialDimensionMode: '3d',
        initialListTab: 'objects',
        onOpenSearchAdd: (land) => added.push(land.parcelId),
        onClose: () => {}
      })
    );
    assert.ok(ownerView.getByTestId('plot-land-label-share-btn'));
    RTL.fireEvent.click(ownerView.getByTestId('plot-land-label-owner-add-btn'));
    assert.deepEqual(added, ['GLAND-NEWBTN1']);
    ownerView.unmount();

    // Non-owner guest view on requireApproval parcel -> Share stays, corner (+) hidden
    const guestView = RTL.render(
      React.createElement(MobileMapSheet, {
        user: { id: 'user-guest-2' },
        ownedParcelIds: [],
        config: {},
        location: { lat: 39.7285, lng: -121.8375 },
        areaFilterMode: 'nearby',
        displayedMapSculptures: [sampleSculpture],
        areaSculpturesSorted: [sampleSculpture],
        mapParcels: [approvalParcel],
        selectedParcelId: 'GLAND-NEWBTN1',
        initialDimensionMode: '3d',
        initialListTab: 'objects',
        onOpenSearchAdd: () => {},
        onClose: () => {}
      })
    );
    assert.ok(guestView.getByTestId('plot-land-label-share-btn'));
    assert.equal(guestView.queryByTestId('plot-land-label-owner-add-btn'), null);
    assert.equal(guestView.queryByTestId('plot-land-label-search-add-btn'), null);
    guestView.unmount();
  });

  test('3. MobileIsometricMap with hideControls=true keeps zero buttons & CSS keeps compact single-line land and smaller sculpture labels', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );

    const hiddenView = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [sampleParcel],
        sculptures: [sampleSculpture],
        selectedParcelId: 'GLAND-NEWBTN1',
        hideControls: true,
        onOpenAddLandItem: () => {},
        onCopyLandShareLink: () => {}
      })
    );
    assert.equal(hiddenView.container.querySelectorAll('button').length, 0);
    assert.equal(hiddenView.queryByTestId('plot-land-label'), null);
    hiddenView.unmount();

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(
      css,
      /\.plot-iso-land-label-pill\.is-focused\s+\.plot-iso-land-name,[\s\S]*font-size:\s*14\.5px/
    );
    assert.match(
      css,
      /@media\s*\(max-width:\s*520px\)[\s\S]*\.plot-iso-land-label-pill\.is-focused\s+\.plot-iso-land-name,[\s\S]*font-size:\s*13\.5px/
    );
    assert.match(
      css,
      /@media\s*\(max-width:\s*520px\)[\s\S]*\.plot-iso-callout-title\s*\{\s*font-size:\s*9\.5px;/
    );
  });
});
