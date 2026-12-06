import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { rectsOverlap } from '../client/src/utils/canvasLabelLayout.js';
import {
  buildProjectedLandBox,
  computeFloatingLandLabelBox,
  computeSideArtworkCallouts
} from '../client/src/utils/map3dLabelOverlay.js';

const ROOT = process.cwd();

describe('Nearest Lands Header Search Popup & Non-Overlapping Compact Map Labels', () => {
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
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-nearest-lands-ux-'));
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

  const twinPalmsParcel = {
    parcelId: 'GLAND-TWIN1',
    customName: 'Twin Palms',
    stewardUsername: 'bigdog',
    centerLat: 39.7285,
    centerLng: -121.8375,
    stewardStatus: 'permanent',
    hadHumanInteraction: true,
    volume: {
      parcelId: 'GLAND-TWIN1',
      centerLat: 39.7285,
      centerLng: -121.8375,
      widthMeters: 2.93,
      depthMeters: 2.04,
      heightMeters: 2.23,
      rotationDeg: 0
    }
  };

  const suitableParcel = {
    parcelId: 'GLAND-SUIT2',
    customName: 'SUITABLE FOR MINORS',
    stewardUsername: 'alice',
    centerLat: 39.731,
    centerLng: -121.839,
    stewardStatus: 'permanent',
    hadHumanInteraction: true,
    volume: {
      parcelId: 'GLAND-SUIT2',
      centerLat: 39.731,
      centerLng: -121.839,
      widthMeters: 12,
      depthMeters: 10,
      heightMeters: 8,
      rotationDeg: 0
    }
  };

  const twinPalmsSculptures = [
    {
      id: 'sc-l-shape',
      parcelId: 'GLAND-TWIN1',
      title: 'L shape',
      modelType: 'voxel',
      voxelCount: 44,
      lat: 39.7285,
      lng: -121.83751
    },
    {
      id: 'sc-drawings',
      parcelId: 'GLAND-TWIN1',
      title: 'Drawings fun',
      modelType: 'voxel',
      voxelCount: 489,
      lat: 39.72851,
      lng: -121.83749
    },
    {
      id: 'sc-first-plant',
      parcelId: 'GLAND-TWIN1',
      title: 'First Plant 🌿',
      modelType: 'voxel',
      voxelCount: 1084,
      lat: 39.72849,
      lng: -121.83748
    }
  ];

  test('1. MobileMapSheet removes header subtext, hides inline search bar, opens autofill search popup from header icon, and closes on click-outside / Escape / selection', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );

    const selectedParcelIds = [];
    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        user: { id: 'u1', username: 'bigdog' },
        ownedParcelIds: ['GLAND-TWIN1'],
        config: {},
        location: { lat: 39.7285, lng: -121.8375 },
        areaFilterMode: 'nearby',
        setAreaFilterMode: () => {},
        displayedMapSculptures: twinPalmsSculptures,
        areaSculpturesSorted: twinPalmsSculptures,
        mapParcels: [twinPalmsParcel, suitableParcel],
        selectedParcelId: 'GLAND-TWIN1',
        initialDimensionMode: '3d',
        onSelectParcel: (pid) => selectedParcelIds.push(pid),
        onSelectSculpture: () => {},
        onClose: () => {}
      })
    );

    // 1) Subtext under Nearest Lands is completely removed
    assert.equal(view.container.querySelector('.mobile-map-subtitle'), null);
    assert.ok(
      !view.container.textContent.includes('Closest parcels · Sculptures · Expiry · Navigate'),
      'Header subtext under Nearest Lands must be removed'
    );

    // 2) Inline search bar is hidden initially so the map sits higher
    assert.equal(view.queryByTestId('mobile-map-search-input'), null);
    assert.equal(view.queryByTestId('mobile-map-search-popover'), null);

    // 3) Header search trigger icon is rendered right beside Nearest Lands header actions
    const triggerBtn = view.getByTestId('mobile-map-search-trigger-btn');
    assert.equal(triggerBtn.getAttribute('aria-expanded'), 'false');

    // 4) Clicking search icon opens popup with quick closest lands suggestions & input
    RTL.fireEvent.click(triggerBtn);
    assert.equal(triggerBtn.getAttribute('aria-expanded'), 'true');
    const popover = view.getByTestId('mobile-map-search-popover');
    const input = view.getByTestId('mobile-map-search-input');
    assert.ok(popover);
    assert.equal(input.getAttribute('enterkeyhint'), 'search');
    assert.equal(input.getAttribute('autocomplete'), 'off');

    // Quick Closest Lands suggestions show immediately before typing
    const initialOptions = popover.querySelectorAll('[role="option"]');
    assert.ok(initialOptions.length >= 2, 'Expected instant quick-pick suggestions when opening search');

    // 5) Typing a single character or prefix triggers instant local land autofill
    RTL.fireEvent.change(input, { target: { value: 'SUIT' } });
    const filteredOptions = popover.querySelectorAll('[role="option"]');
    assert.equal(filteredOptions.length, 1);
    assert.ok(filteredOptions[0].textContent.includes('SUITABLE FOR MINORS'));

    // 6) Clicking off the popup (backdrop) closes it cleanly
    const backdrop = view.getByTestId('mobile-map-search-backdrop');
    RTL.fireEvent.pointerDown(backdrop);
    assert.equal(view.queryByTestId('mobile-map-search-popover'), null);
    assert.equal(triggerBtn.getAttribute('aria-expanded'), 'false');

    // 7) Re-opening shows preserved query, keyboard ArrowDown + Enter selects the land and closes popup
    RTL.fireEvent.click(triggerBtn);
    const input2 = view.getByTestId('mobile-map-search-input');
    assert.equal(input2.value, 'SUIT');
    RTL.fireEvent.keyDown(input2, { key: 'ArrowDown' });
    RTL.fireEvent.keyDown(input2, { key: 'Enter' });
    assert.equal(view.queryByTestId('mobile-map-search-popover'), null);
    assert.ok(selectedParcelIds.includes('GLAND-SUIT2'));

    // 8) Opening again and pressing Escape closes cleanly
    RTL.fireEvent.click(triggerBtn);
    assert.ok(view.getByTestId('mobile-map-search-popover'));
    RTL.fireEvent.keyDown(view.getByTestId('mobile-map-search-input'), { key: 'Escape' });
    assert.equal(view.queryByTestId('mobile-map-search-popover'), null);

    view.unmount();
  });

  test('2. Map labels omit land dimensions and sculpture block counts to stay compact and narrow', async () => {
    const { default: MobileIsometricMap } = await loadJsxModule(
      'client/src/components/studio/MobileIsometricMap.jsx'
    );

    const view = RTL.render(
      React.createElement(MobileIsometricMap, {
        parcels: [twinPalmsParcel],
        sculptures: twinPalmsSculptures,
        selectedParcelId: 'GLAND-TWIN1',
        onCopyLandShareLink: () => {},
        onOpenAddLandItem: () => {}
      })
    );

    const landLabel = view.getByTestId('plot-land-label');
    assert.ok(landLabel.textContent.includes('Twin Palms'));
    assert.equal(view.queryByTestId('plot-land-label-size'), null, 'Land map label must not render dimensions');
    assert.doesNotMatch(landLabel.textContent, /×/, 'Land map label must not include W×D×H dimensions');

    const artLabels = view.getAllByTestId('plot-artwork-label');
    assert.equal(artLabels.length, 3);
    for (const btn of artLabels) {
      assert.equal(
        btn.querySelector('.plot-iso-callout-meta'),
        null,
        'Sculpture map label must omit block count / meta line'
      );
      assert.doesNotMatch(
        btn.textContent,
        /\bblocks?\b/i,
        `Sculpture map label must not show block counts, got: "${btn.textContent}"`
      );
    }

    view.unmount();
  });

  test('3. computeSideArtworkCallouts guarantees zero overlap between land label, HUD, and sculpture labels across tight mobile & desktop viewports', () => {
    const viewports = [
      { w: 320, h: 320, labelH: 26, landW: 228, landH: 34 },
      { w: 360, h: 360, labelH: 26, landW: 252, landH: 34 },
      { w: 390, h: 390, labelH: 26, landW: 264, landH: 34 },
      { w: 430, h: 430, labelH: 26, landW: 274, landH: 34 },
      { w: 800, h: 460, labelH: 30, landW: 260, landH: 36 }
    ];

    const sculptures = [
      ...twinPalmsSculptures,
      { id: 'sc-4', parcelId: 'GLAND-TWIN1', title: 'Neon Arch', voxelCount: 210, lat: 39.72852, lng: -121.83752 },
      { id: 'sc-5', parcelId: 'GLAND-TWIN1', title: 'Sky Totem', voxelCount: 92, lat: 39.72848, lng: -121.83747 },
      { id: 'sc-6', parcelId: 'GLAND-TWIN1', title: 'Glow Cube', voxelCount: 16, lat: 39.7285, lng: -121.83753 }
    ];

    for (const vp of viewports) {
      const cx = vp.w * 0.5;
      const cy = vp.h * 0.34;
      const prismGeom = {
        bottom: [
          { x: cx - 28, y: cy + 20 },
          { x: cx + 28, y: cy + 20 },
          { x: cx + 28, y: cy + 44 },
          { x: cx - 28, y: cy + 44 }
        ],
        top: [
          { x: cx - 28, y: cy - 18 },
          { x: cx + 28, y: cy - 18 },
          { x: cx + 28, y: cy + 6 },
          { x: cx - 28, y: cy + 6 }
        ]
      };
      const topHudRect = { x: 0, y: 0, w: vp.w, h: 44 };
      const landBox = computeFloatingLandLabelBox(prismGeom, {
        viewportWidth: vp.w,
        liftPx: 18,
        minY: 50,
        pillHeight: vp.landH,
        approxWidth: vp.landW
      });
      const landRect = {
        x: landBox.centerX - vp.landW / 2,
        y: landBox.y,
        w: vp.landW,
        h: vp.landH
      };

      // Force sculpture targets right near the land label height (reproducing the screenshot bug!)
      const callouts = computeSideArtworkCallouts({
        sculptures,
        volume: twinPalmsParcel.volume,
        viewportWidth: vp.w,
        viewportHeight: vp.h,
        topInsetPx: 50,
        bottomInsetPx: 44,
        marginPx: vp.w < 520 ? 8 : 14,
        labelHeight: vp.labelH,
        gapPx: 6,
        landBox: buildProjectedLandBox(prismGeom),
        dockOutsideBox: vp.w >= 520,
        boxGapPx: 18,
        avoidRects: [topHudRect, landRect],
        projectScreenPt: (_lng, _lat, _alt, _sc, idx) => ({
          x: cx + (idx % 2 === 0 ? -24 : 24),
          y: landRect.y + 8 + idx * 6
        })
      });

      assert.equal(callouts.length, sculptures.length);

      for (let i = 0; i < callouts.length; i += 1) {
        const a = callouts[i];
        const aRect = { x: a.x, y: a.y, w: a.width, h: a.height };

        // Never overlaps top HUD or primary Land Label pill!
        assert.equal(
          rectsOverlap(aRect, topHudRect, 0),
          false,
          `Viewport ${vp.w}x${vp.h}: "${a.title}" overlapped top HUD`
        );
        assert.equal(
          rectsOverlap(aRect, landRect, 0),
          false,
          `Viewport ${vp.w}x${vp.h}: "${a.title}" (${JSON.stringify(aRect)}) overlapped Land Label (${JSON.stringify(landRect)})`
        );

        // Stays cleanly within viewport X bounds
        assert.ok(a.x >= 0 && a.x + a.width <= vp.w, `Viewport ${vp.w}: "${a.title}" clipped horizontally`);

        // Never overlaps ANY other sculpture label (same column OR opposite column!)
        for (let j = i + 1; j < callouts.length; j += 1) {
          const b = callouts[j];
          const bRect = { x: b.x, y: b.y, w: b.width, h: b.height };
          assert.equal(
            rectsOverlap(aRect, bRect, 0),
            false,
            `Viewport ${vp.w}x${vp.h}: "${a.title}" (${JSON.stringify(aRect)}) overlapped "${b.title}" (${JSON.stringify(bRect)})`
          );
        }
      }

      // Narrow short label stays genuinely compact on mobile even with built-in Details (👀) + Share Link (🔗) + Open (↗) buttons
      if (vp.w === 360) {
        const lShape = callouts.find((c) => c.sculptureId === 'sc-l-shape');
        assert.equal(lShape.sizeTier, 'compact');
        assert.ok(lShape.shareUrl && lShape.shareUrl.includes('sc-l-shape'));
        assert.ok(lShape.width <= 126, `Expected compact narrow width for "L shape", got ${lShape.width}`);
        assert.equal(lShape.height, 26);
      }
    }
  });
});
