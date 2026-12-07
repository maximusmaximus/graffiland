import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

const ROOT = process.cwd();

describe('Mobile Map HUD cleanup: top-pinned property label, no compass/scale on mobile, count-free Nearest/All, and Labels toggle switch', () => {
  let dom;
  let RTL;
  let jsxTmpDir;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.DOMParser = dom.window.DOMParser;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-mobile-map-hud-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    if (jsxTmpDir) {
      fs.rmSync(jsxTmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsxModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      jsxTmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  function makeParcel() {
    return {
      parcelId: 'GLAND-SPACE01',
      customName: 'Museum of Spaceships',
      centerLat: 40.758,
      centerLng: -73.9855,
      volume: {
        centerLat: 40.758,
        centerLng: -73.9855,
        widthMeters: 120,
        depthMeters: 38,
        heightMeters: 81,
        rotationDeg: 0
      }
    };
  }

  function makeSculptures() {
    return [
      { id: 'sc-1', title: 'Glass Jelly', parcelId: 'GLAND-SPACE01', lat: 40.758, lng: -73.9855 },
      { id: 'sc-2', title: 'Saucer Gamma', parcelId: 'GLAND-SPACE01', lat: 40.758, lng: -73.9855 },
      { id: 'sc-3', title: 'Orbiter Delta', parcelId: 'GLAND-SPACE01', lat: 40.758, lng: -73.9855 }
    ];
  }

  test('1) MobileIsometricMap hides compass & distance scale bar on mobile, pins property label at top, and toggles Labels switch cleanly (ON by default)', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );

    const view = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [makeParcel()],
        sculptures: makeSculptures(),
        selectedParcelId: 'GLAND-SPACE01',
        isDesktop: false,
        isFullExpanded: true
      })
    );

    // Mode chip stays, compass & distance scale meter are removed on mobile
    assert.equal(view.getByTestId('mobile-iso-mode-chip').textContent?.trim(), '3D FREE');
    assert.equal(view.queryByTestId('mobile-iso-compass-chip'), null);
    assert.equal(view.queryByTestId('mobile-iso-scale-chip'), null);
    assert.equal(view.container.querySelector('.mobile-iso-scale-chip'), null);

    // Property label is pinned at the top above every artwork callout
    const landStack = view.getByTestId('plot-land-label').closest('.plot-iso-land-label-stack');
    assert.equal(landStack?.getAttribute('data-land-label-pinned'), 'top');
    assert.equal(view.getAllByTestId('plot-artwork-label').length, 3);

    // Bottom-right Labels switch is ON by default and hides all floating labels & leader lines when toggled OFF
    const toggle = view.getByTestId('map-labels-toggle');
    assert.equal(toggle.getAttribute('role'), 'switch');
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.equal(toggle.textContent?.trim(), 'Labels');
    assert.equal(view.getByTestId('mobile-iso-3d-map').getAttribute('data-labels-visible'), 'true');

    RTL.fireEvent.click(toggle);
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    assert.equal(view.getByTestId('mobile-iso-3d-map').getAttribute('data-labels-visible'), 'false');
    assert.equal(view.queryByTestId('plot-land-label'), null);
    assert.equal(view.queryByTestId('plot-artwork-label'), null);
    assert.equal(view.queryByTestId('plot-artwork-leader-line'), null);

    // Toggling back ON immediately restores property + artwork labels
    RTL.fireEvent.click(toggle);
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.ok(view.getByTestId('plot-land-label'));
    assert.equal(view.getAllByTestId('plot-artwork-label').length, 3);
  });

  test('2) MobileMapSheet removes numeric counts from Nearest & All in both compact and fullscreen headers and preserves Labels toggle state across 3D <-> 2D', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );
    const parcel = makeParcel();
    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        config: {},
        location: { lat: 40.758, lng: -73.9855 },
        areaFilterMode: 'nearby',
        setAreaFilterMode: () => {},
        displayedMapSculptures: makeSculptures(),
        areaSculpturesSorted: makeSculptures(),
        mapParcels: [parcel],
        selectedParcelId: parcel.parcelId,
        onSelectParcel: () => {},
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    // Compact header: clean Nearest, All, Recent (no parenthesized counts)
    assert.equal(view.getByTestId('mobile-map-filter-nearby-btn').textContent?.trim(), 'Nearest');
    assert.equal(view.getByTestId('mobile-map-filter-all-btn').textContent?.trim(), 'All');
    assert.equal(view.getByTestId('mobile-map-filter-recent-btn').textContent?.trim(), 'Recent');

    // Fullscreen header: clean Nearest, All, Recent (no parenthesized counts)
    RTL.fireEvent.click(view.getByTestId('mobile-map-fullscreen-btn'));
    assert.equal(view.getByTestId('mobile-map-filter-nearby-btn').textContent?.trim(), 'Nearest');
    assert.equal(view.getByTestId('mobile-map-filter-all-btn').textContent?.trim(), 'All');
    assert.equal(view.getByTestId('mobile-map-filter-recent-btn').textContent?.trim(), 'Recent');

    // Toggle Labels OFF in 3D, switch to 2D -> stays OFF on 2D map too!
    const toggle3d = view.getByTestId('map-labels-toggle');
    assert.equal(toggle3d.getAttribute('aria-checked'), 'true');
    RTL.fireEvent.click(toggle3d);
    assert.equal(toggle3d.getAttribute('aria-checked'), 'false');

    RTL.fireEvent.click(view.getByTestId('mobile-map-2d-toggle-btn'));
    const toggle2d = view.getByTestId('map-labels-toggle');
    assert.equal(toggle2d.getAttribute('aria-checked'), 'false');
    const map2dEl = view.container.querySelector('.map-container');
    assert.equal(map2dEl?.getAttribute('data-labels-visible'), 'false');
    assert.ok(map2dEl?.className.includes('is-labels-hidden'));
  });

  test('3) Source wiring confirms 3D mobile top-pin puts artwork callouts strictly below property label and mobile CSS hides LandIsometricPreview compass & scale bar', () => {
    const mobileIsoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileIsometricMap.jsx'),
      'utf8'
    );
    assert.match(mobileIsoSrc, /const pinLandLabelTop = !isDesktopRef\.current;/);
    assert.match(mobileIsoSrc, /const placedY = pinLandLabelTop \? landMinY : landBox\.y;/);
    assert.match(mobileIsoSrc, /primaryLandBottomY = placedY \+ pillH \+ 6;/);
    assert.match(mobileIsoSrc, /topInsetPx: calloutTopInset,/);

    const plotVisitSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/PlotVisitView.jsx'),
      'utf8'
    );
    assert.match(plotVisitSrc, /const pinTopMobile = w < 520;/);
    assert.match(plotVisitSrc, /Math\.ceil\(landTag\.y \+ landTag\.h \+ 8\)/);

    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(cssSrc, /\.map-labels-switch\s*\{[\s\S]*right:\s*8px;[\s\S]*bottom:\s*8px;/);
    assert.match(
      cssSrc,
      /@media\s*\(max-width:\s*768px\)\s*\{[\s\S]*\.land-preview-compass,\s*[\r\n]+\s*\.land-preview-scale\s*\{[\s\S]*display:\s*none\s*!important;/
    );
  });
});
