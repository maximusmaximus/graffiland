import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Land Label Barcode QR Popup & Mobile Proximity Directions (AR Arrows vs Google Maps)', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-land-qr-directions-'));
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
    parcelId: 'GLAND-QRDIR01',
    customName: 'Sunset Neon Courtyard',
    centerLat: 37.7749,
    centerLng: -122.4194,
    sculptureCount: 1,
    stewardStatus: 'awakened',
    volume: {
      parcelId: 'GLAND-QRDIR01',
      centerLat: 37.7749,
      centerLng: -122.4194,
      widthMeters: 16,
      depthMeters: 16,
      heightMeters: 14,
      rotationDeg: 0
    }
  };

  const sampleSculptures = [
    {
      id: 'sc-qr-1',
      parcelId: 'GLAND-QRDIR01',
      title: 'Neon Spire',
      modelType: 'custom-3d',
      customModel: { format: 'glb' },
      lat: 37.7749,
      lng: -122.4194
    }
  ];

  test('1. Pure helpers build directions=1 QR URL, parse direct link directions flag, and classify < 300 ft vs far', async () => {
    const { buildLandDirectionsQrUrl, evaluateMobileLandDirectionsAccess } = await loadJsxModule(
      'client/src/utils/landDirectionsQr.js'
    );
    const { parseDirectLinkTarget } = await loadJsxModule(
      'client/src/utils/directLinkOnboarding.js'
    );

    const qrUrl = buildLandDirectionsQrUrl(sampleParcel, {
      origin: 'https://spray.land',
      pathname: '/'
    });
    const parsedUrl = new URL(qrUrl);
    assert.equal(parsedUrl.searchParams.get('parcel'), 'GLAND-QRDIR01');
    assert.equal(parsedUrl.searchParams.get('slug'), 'sunset-neon-courtyard');
    assert.equal(parsedUrl.searchParams.get('directions'), '1');

    const parsedDirect = parseDirectLinkTarget(parsedUrl.search, parsedUrl.pathname);
    assert.equal(parsedDirect.isDirectLink, true);
    assert.equal(parsedDirect.kind, 'land');
    assert.equal(parsedDirect.parcelId, 'GLAND-QRDIR01');
    assert.equal(parsedDirect.directions, true);

    const parsedNormal = parseDirectLinkTarget('?parcel=GLAND-QRDIR01', '/');
    assert.equal(parsedNormal.directions, false);

    // Within viewing distance (~40m / ~131 ft away -> < 300 ft / 91.44 m)
    const nearby = evaluateMobileLandDirectionsAccess({
      parcel: sampleParcel,
      userLocation: { lat: 37.77526, lng: -122.4194 }
    });
    assert.equal(nearby.status, 'within_viewing_distance');
    assert.equal(nearby.withinViewingDistance, true);
    assert.equal(nearby.isFar, false);
    assert.ok(nearby.edgeDistanceMeters < 91.44);

    // Far away (~3.9 km)
    const far = evaluateMobileLandDirectionsAccess({
      parcel: sampleParcel,
      userLocation: { lat: 37.81, lng: -122.42 }
    });
    assert.equal(far.status, 'far');
    assert.equal(far.withinViewingDistance, false);
    assert.equal(far.isFar, true);
    assert.ok(far.edgeDistanceMeters > 3000);
    assert.match(far.googleMapsUrl, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/);

    // Unknown GPS
    const unknown = evaluateMobileLandDirectionsAccess({
      parcel: sampleParcel,
      userLocation: null
    });
    assert.equal(unknown.status, 'unknown');
    assert.equal(unknown.withinViewingDistance, false);
    assert.equal(unknown.isFar, false);
    assert.match(unknown.googleMapsUrl, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/);
  });

  test('2. Barcode icon on land label opens compact Scan QR popup with scannable SVG QR code and closes via button or Escape', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        user: null,
        ownedParcelIds: [],
        config: {},
        location: { lat: 37.7749, lng: -122.4194 },
        areaFilterMode: 'nearby',
        displayedMapSculptures: sampleSculptures,
        areaSculpturesSorted: sampleSculptures,
        mapParcels: [sampleParcel],
        selectedParcelId: 'GLAND-QRDIR01',
        initialDimensionMode: '3d',
        initialListTab: 'objects',
        onOpenSearchAdd: () => {},
        onClose: () => {}
      })
    );

    const qrBtn = view.getByTestId('plot-land-label-qr-btn');
    assert.ok(qrBtn, 'Expected barcode QR button on floating land label');
    assert.ok(qrBtn.querySelector('svg.barcode-svg-icon'), 'Expected crisp barcode SVG icon');

    RTL.fireEvent.click(qrBtn);

    const popover = await RTL.waitFor(() => RTL.screen.getByTestId('land-qr-popover'));
    assert.equal(popover.getAttribute('data-parcel-id'), 'GLAND-QRDIR01');
    assert.ok(
      popover.getAttribute('data-qr-url').includes('directions=1'),
      `Expected QR URL to include directions=1, got: ${popover.getAttribute('data-qr-url')}`
    );

    const qrImg = await RTL.waitFor(() => RTL.screen.getByTestId('land-qr-popup-img'));
    assert.ok(
      qrImg.getAttribute('src').startsWith('data:image/svg+xml;charset=utf-8,'),
      'Expected scannable inline SVG QR code data URI'
    );

    const gmapsLink = RTL.screen.getByTestId('land-qr-popup-gmaps-link');
    assert.match(gmapsLink.getAttribute('href'), /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=/);

    // Close via close button
    RTL.fireEvent.click(RTL.screen.getByTestId('land-qr-popup-close-btn'));
    assert.equal(RTL.screen.queryByTestId('land-qr-popover'), null);

    // Re-open and close via Escape
    RTL.fireEvent.click(qrBtn);
    await RTL.waitFor(() => RTL.screen.getByTestId('land-qr-popover'));
    RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
    assert.equal(RTL.screen.queryByTestId('land-qr-popover'), null);

    view.unmount();
  });

  test('3. Mobile directionsMode within viewing distance (< 300 ft) auto-launches AR arrows; far away shows Land View with central lower Google Maps Get Directions button', async () => {
    const { default: MobileParcelVisitView } = await loadJsxModule(
      'client/src/components/studio/MobileParcelVisitView.jsx'
    );
    const { default: PlotVisitView } = await loadJsxModule(
      'client/src/components/PlotVisitView.jsx'
    );

    // 3a) Within viewing distance (~35m away) + directionsMode=true -> immediately invokes onViewInAR for on-screen AR arrows!
    const arLaunches = [];
    const nearDirView = RTL.render(
      React.createElement(MobileParcelVisitView, {
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        userLocation: { lat: 37.7752, lng: -122.4194 },
        directionsMode: true,
        onViewInAR: (p, scs) => arLaunches.push({ parcelId: p?.parcelId, count: scs?.length || 0 }),
        onClose: () => {}
      })
    );
    await RTL.waitFor(() => assert.equal(arLaunches.length, 1));
    assert.deepEqual(arLaunches[0], { parcelId: 'GLAND-QRDIR01', count: 1 });
    nearDirView.unmount();

    // 3b) Far away (~3.9 km) + directionsMode=true -> stays on Land View (no auto AR, no floating Get Directions map overlay)
    //     and opens the bottom fitted Distance + Navigate Google Maps bar immediately
    const farArLaunches = [];
    const farDirView = RTL.render(
      React.createElement(MobileParcelVisitView, {
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        userLocation: { lat: 37.81, lng: -122.42 },
        directionsMode: true,
        onViewInAR: (p) => farArLaunches.push(p?.parcelId),
        onClose: () => {}
      })
    );
    assert.equal(farArLaunches.length, 0, 'Must NOT launch AR arrows when user is far away');
    assert.equal(farDirView.queryByTestId('plot-get-directions-btn'), null, 'Floating Get Directions map overlay must be removed');
    assert.equal(farDirView.queryByTestId('plot-directions-bottom-bar'), null);
    await RTL.waitFor(() => assert.ok(farDirView.getByTestId('plot-navigate-btn')));
    const dirRow = farDirView.getByTestId('parcel-directions-row');
    const distLabel = farDirView.getByTestId('parcel-proximity-far');
    const dirBtn = farDirView.getByTestId('plot-navigate-btn');
    assert.ok(dirRow.contains(distLabel));
    assert.ok(dirRow.contains(dirBtn));
    assert.ok(dirRow.className.includes('has-navigate'));
    assert.match(distLabel.textContent || '', /away/);
    assert.ok(dirBtn.textContent.includes('Navigate'));
    assert.equal(dirBtn.textContent.includes('Get Directions'), false);
    assert.ok(
      Boolean(distLabel.compareDocumentPosition(dirBtn) & 4),
      'Distance label must sit directly before the fitted Navigate button'
    );
    assert.match(
      dirBtn.getAttribute('href'),
      /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=37\.774900%2C-122\.419400/
    );
    assert.equal(dirBtn.getAttribute('target'), '_blank');
    assert.equal(farDirView.queryByTestId('plot-ar-arrows-btn'), null);
    farDirView.unmount();

    // 3c) Within viewing distance without directionsMode (normal visit / returned from AR) -> hides Google Maps button and offers Follow AR Arrows
    const manualArLaunches = [];
    const nearNormalView = RTL.render(
      React.createElement(MobileParcelVisitView, {
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        userLocation: { lat: 37.7751, lng: -122.4194 },
        directionsMode: false,
        onViewInAR: (p) => manualArLaunches.push(p?.parcelId),
        onClose: () => {}
      })
    );
    assert.equal(nearNormalView.queryByTestId('plot-get-directions-btn'), null);
    const arrowsBtn = nearNormalView.getByTestId('plot-ar-arrows-btn');
    RTL.fireEvent.click(arrowsBtn);
    assert.deepEqual(manualArLaunches, ['GLAND-QRDIR01']);
    nearNormalView.unmount();

    // 3d) Desktop PlotVisitView has Barcode QR button on land label but does NOT show mobile bottom directions bar
    const desktopView = RTL.render(
      React.createElement(PlotVisitView, {
        variant: 'desktop',
        parcel: sampleParcel,
        sculptures: sampleSculptures,
        userLocation: { lat: 37.81, lng: -122.42 },
        onClose: () => {}
      })
    );
    assert.ok(desktopView.getByTestId('plot-land-label-qr-btn'));
    assert.equal(desktopView.queryByTestId('plot-directions-bottom-bar'), null);
    RTL.fireEvent.click(desktopView.getByTestId('plot-details-toggle'));
    const desktopDirRow = desktopView.getByTestId('parcel-directions-row');
    assert.ok(desktopDirRow.className.includes('is-compact'));
    assert.ok(desktopDirRow.className.includes('has-navigate'));
    assert.ok(desktopDirRow.contains(desktopView.getByTestId('parcel-proximity-far')));
    assert.ok(desktopDirRow.contains(desktopView.getByTestId('plot-navigate-btn')));
    desktopView.unmount();
  });

  test('4. MapView3D, MapView, MobileIsometricMap, and MobileStudio all wire Barcode QR & directionsMode cleanly', () => {
    const map3dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView3D.jsx'), 'utf8');
    const map2dSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView.jsx'), 'utf8');
    const mobileStudioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    assert.match(map3dSrc, /map3d-land-qr-btn/);
    assert.match(map3dSrc, /LandQrCodePopover/);
    assert.match(map2dSrc, /map-land-qr-btn/);
    assert.match(map2dSrc, /LandQrCodePopover/);
    assert.match(mobileStudioSrc, /directionsMode=\{Boolean\(parcelVisit\?\.directionsMode\)\}/);
  });
});
