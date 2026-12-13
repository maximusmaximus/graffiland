import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  MOBILE_3D_MAP_MAX_MODELS_OVERVIEW,
  scoreSculptureHeroProminence,
  selectPrioritizedThreeLayerSculptures
} from '../client/src/utils/mobileMapPerformance.js';

const ROOT = process.cwd();

function makeParcel(
  parcelId,
  name,
  { lat = 39.728305, lng = -121.838863, w = 16, d = 16, h = 18, featuredSculptureId = '' } = {}
) {
  return {
    parcelId,
    customName: name,
    displayName: name,
    centerLat: lat,
    centerLng: lng,
    featuredSculptureId,
    volume: {
      parcelId,
      centerLat: lat,
      centerLng: lng,
      widthMeters: w,
      depthMeters: d,
      heightMeters: h,
      baseAltitudeM: 0,
      rotationDeg: 0
    }
  };
}

function makeSculpture(
  id,
  title,
  {
    parcelId = 'GLAND-9R1652RD',
    lat = 39.728305,
    lng = -121.838863,
    dx = 0,
    dy = 0,
    dz = 0,
    scale = 1,
    distanceMeters = 12,
    dimensions = { width: 1.4, height: 1.6, depth: 1.4 },
    modelType = 'custom-3d'
  } = {}
) {
  return {
    id,
    parcelId,
    title,
    description: `${title} description`,
    lat,
    lng,
    scale,
    distanceMeters,
    dimensions,
    modelType,
    anchorOffset: { dx, dy, dz, yaw: 0 }
  };
}

describe('Mobile Map Busy-Land Auto-Declutter & City-Zoom Hero Model Overview Priority', () => {
  let dom;
  let RTL;
  let tmpDir;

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
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-mobile-declutter-hero-'));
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
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsx(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      tmpDir,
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
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl', 'ethers'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-assets',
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

  test('1. City-zoom overview picks each Land featured model or largest physical hero landmark first across round-robin slots', () => {
    const baseLat = 39.728305;
    const baseLng = -121.838863;

    // Land A: no featuredSculptureId -> 77m Christmas Tree (listed LAST) must beat tiny earlier objects
    const landA = makeParcel('GLAND-DRUGDEN', 'DRUGDEN', { lat: baseLat, lng: baseLng });
    const tinyA1 = makeSculpture('sc-a-tiny1', 'Clown Rat', {
      parcelId: 'GLAND-DRUGDEN',
      lat: baseLat,
      lng: baseLng,
      dimensions: { width: 1.0, height: 1.2, depth: 1.0 },
      scale: 1
    });
    const tinyA2 = makeSculpture('sc-a-tiny2', 'Santa Bunny', {
      parcelId: 'GLAND-DRUGDEN',
      lat: baseLat,
      lng: baseLng,
      dimensions: { width: 1.1, height: 1.4, depth: 1.1 },
      scale: 1
    });
    const giantTree = makeSculpture('sc-a-tree', 'Christmas Tree', {
      parcelId: 'GLAND-DRUGDEN',
      lat: baseLat + 0.00005,
      lng: baseLng,
      dimensions: { width: 1.2, height: 1.4, depth: 1.2 },
      scale: 55
    });

    // Land B: explicitly featured smaller centerpiece must beat an unfeatured larger tower
    const landB = makeParcel('GLAND-PLAZA', 'Neon Plaza', {
      lat: baseLat + 0.0008,
      lng: baseLng + 0.0004,
      featuredSculptureId: 'sc-b-featured'
    });
    const giantUnfeaturedB = makeSculpture('sc-b-giant', 'Giant Pillar', {
      parcelId: 'GLAND-PLAZA',
      lat: baseLat + 0.0008,
      lng: baseLng + 0.0004,
      dimensions: { width: 4, height: 22, depth: 4 },
      scale: 1
    });
    const featuredSmallB = makeSculpture('sc-b-featured', 'Featured Crown', {
      parcelId: 'GLAND-PLAZA',
      lat: baseLat + 0.0008,
      lng: baseLng + 0.0004,
      dimensions: { width: 1.2, height: 1.5, depth: 1.2 },
      scale: 1
    });

    // Verify pure hero prominence scoring
    const treeScore = scoreSculptureHeroProminence(giantTree);
    const ratScore = scoreSculptureHeroProminence(tinyA1);
    assert.ok(treeScore.heroSpanMeters > 70, `Expected 77m tree span, got ${treeScore.heroSpanMeters}`);
    assert.ok(treeScore.heroSpanMeters > ratScore.heroSpanMeters * 40);

    const featScore = scoreSculptureHeroProminence(featuredSmallB, {
      featuredSculptureId: 'sc-b-featured'
    });
    assert.equal(featScore.isFeatured, true);

    // 8 more city Lands (10 total visible lands == MOBILE_3D_MAP_MAX_MODELS_OVERVIEW)
    const extraParcels = [];
    const extraSculptures = [];
    for (let i = 0; i < 8; i += 1) {
      const pid = `GLAND-CITY-${i + 1}`;
      const pLat = baseLat + 0.0012 + i * 0.0004;
      const pLng = baseLng - 0.0004 - i * 0.0002;
      extraParcels.push(makeParcel(pid, `City Land ${i + 1}`, { lat: pLat, lng: pLng }));
      extraSculptures.push(
        makeSculpture(`sc-city-${i + 1}-small`, `Small ${i + 1}`, {
          parcelId: pid,
          lat: pLat,
          lng: pLng,
          dimensions: { width: 0.8, height: 0.9, depth: 0.8 },
          scale: 1
        }),
        makeSculpture(`sc-city-${i + 1}-hero`, `Hero Statue ${i + 1}`, {
          parcelId: pid,
          lat: pLat,
          lng: pLng,
          dimensions: { width: 2.5, height: 9.5, depth: 2.5 },
          scale: 2
        })
      );
    }

    const allParcels = [landA, landB, ...extraParcels];
    const allSculptures = [tinyA1, tinyA2, giantTree, giantUnfeaturedB, featuredSmallB, ...extraSculptures];

    const picked = selectPrioritizedThreeLayerSculptures(allSculptures, {
      isDesktop: false,
      isFullExpanded: true,
      overviewZoom: true,
      visibleParcelIds: allParcels.map((p) => p.parcelId),
      focusedParcelId: 'GLAND-DRUGDEN',
      focusCoords: { lat: baseLat, lng: baseLng },
      parcels: allParcels
    });

    assert.equal(picked.length, MOBILE_3D_MAP_MAX_MODELS_OVERVIEW);
    const pickedIds = picked.map((s) => s.id);
    assert.equal(pickedIds[0], 'sc-a-tree', 'DRUGDEN largest 77m Christmas Tree must be picked first');
    assert.ok(
      pickedIds.includes('sc-b-featured'),
      'Neon Plaza explicitly featured sculpture must beat unfeatured giant pillar'
    );
    assert.ok(!pickedIds.includes('sc-b-giant'), 'Unfeatured tower on Plaza should wait for round 2');
    for (let i = 0; i < 8; i += 1) {
      assert.ok(
        pickedIds.includes(`sc-city-${i + 1}-hero`),
        `City Land ${i + 1} hero statue must win round 0 ahead of small accent`
      );
    }
  });

  test('2. anchorOffset (dx, dz) is honored in distance tie-breaking when two models share identical size & lat/lng', () => {
    const center = { lat: 39.7285, lng: -121.8375 };
    const farViaOffset = makeSculpture('sc-offset-far', 'Far Offset', {
      parcelId: 'GLAND-OFF',
      lat: center.lat,
      lng: center.lng,
      dx: 120,
      dz: 120,
      dimensions: { width: 2, height: 2, depth: 2 }
    });
    const nearViaOffset = makeSculpture('sc-offset-near', 'Near Offset', {
      parcelId: 'GLAND-OFF',
      lat: center.lat,
      lng: center.lng,
      dx: 1,
      dz: 1,
      dimensions: { width: 2, height: 2, depth: 2 }
    });

    const picked = selectPrioritizedThreeLayerSculptures([farViaOffset, nearViaOffset], {
      isDesktop: false,
      isFullExpanded: false,
      overviewZoom: false,
      focusedParcelId: 'GLAND-OFF',
      focusCoords: center,
      maxMobileModels: 1
    });
    assert.equal(picked.length, 1);
    assert.equal(picked[0].id, 'sc-offset-near');
  });

  test('3. MobileMapSheet auto-declutters >3 floating labels on busy Land, preserves pending previews, and offers 1-tap object browse chip', async () => {
    const { default: MobileMapSheet } = await loadJsx('client/src/components/studio/MobileMapSheet.jsx');
    const drugden = makeParcel('GLAND-9R1652RD', 'DRUGDEN', { lat: 39.728305, lng: -121.838863 });
    const sculptures = [
      makeSculpture('sc-1', 'Christmas Tree', { parcelId: 'GLAND-9R1652RD', scale: 55 }),
      makeSculpture('sc-2', 'Santa Bunny', { parcelId: 'GLAND-9R1652RD' }),
      makeSculpture('sc-3', 'Clown Rat', { parcelId: 'GLAND-9R1652RD' }),
      makeSculpture('sc-4', 'SEBUH Portrait', { parcelId: 'GLAND-9R1652RD' }),
      makeSculpture('sc-5', 'Tree', { parcelId: 'GLAND-9R1652RD' }),
      makeSculpture('sc-6', 'Jimmy Cliff-Hanger', { parcelId: 'GLAND-9R1652RD' })
    ];
    const pendingSignatures = [
      {
        id: 'pending-req-1',
        status: 'pending',
        action: 'publish_sculpture',
        title: 'AI Neon Dragon',
        payload: {
          title: 'AI Neon Dragon',
          parcelId: 'GLAND-9R1652RD',
          lat: 39.728305,
          lng: -121.838863,
          modelUrl: 'https://spray.land/models/dragon.glb'
        }
      }
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.728305, lng: -121.838863, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: [drugden],
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        pendingSignatures,
        selectedParcelId: 'GLAND-9R1652RD',
        onClose: () => {},
        onSelectSculpture: () => {},
        onApprovePending: () => {},
        onRejectPending: () => {}
      })
    );

    const mapRoot = view.getByTestId('mobile-iso-3d-map');
    assert.equal(
      mapRoot.getAttribute('data-decluttered-labels'),
      'true',
      'Busy 6-model Land in Nearest Lands must auto-declutter floating artwork labels'
    );

    // All 6 regular labels are decluttered, while the pending-approval preview label stays visible!
    assert.equal(
      view.queryAllByTestId('plot-artwork-label').length,
      0,
      'All 6 regular floating artwork labels should be auto-decluttered at top overview'
    );
    const pendingPreviewLabels = view.queryAllByTestId('plot-preview-label');
    assert.equal(
      pendingPreviewLabels.length,
      1,
      'Pending-approval preview callout must remain visible even while busy-land labels declutter'
    );
    assert.match(pendingPreviewLabels[0].textContent || '', /AI Neon Dragon/);

    // Compact bottom-center objects pill is visible with the 6 regular objects count
    const chip = view.getByTestId('mobile-iso-decluttered-objects-chip');
    assert.match(chip.textContent || '', /6 objects/i);

    // Tapping the chip expands the DRUGDEN Land card so its 6 objects are immediately browsable
    const drugdenCard = view.getByTestId('mobile-land-card');
    assert.equal(drugdenCard.getAttribute('data-expanded'), 'false');
    RTL.fireEvent.click(chip);
    assert.equal(
      drugdenCard.getAttribute('data-expanded'),
      'true',
      'Tapping the decluttered objects pill must expand the busy Land card to reveal its objects'
    );
    assert.equal(view.queryAllByTestId('land-sculpture-item').length, 6);

    // In fullscreen map, tapping the chip exits fullscreen back to split list view
    const expandBtn = view.getByTestId('mobile-map-fullscreen-btn');
    RTL.fireEvent.click(expandBtn);
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-map-fullscreen'), 'true');
    const fullscreenChip = view.getByTestId('mobile-iso-decluttered-objects-chip');
    RTL.fireEvent.click(fullscreenChip);
    assert.equal(
      view.getByTestId('mobile-map-overlay').getAttribute('data-map-fullscreen'),
      'false',
      'Tapping the decluttered objects pill in fullscreen must return to split browse view'
    );
  });

  test('4. MobileMapSheet keeps all floating labels visible and omits the decluttered pill on Lands with <=3 models', async () => {
    const { default: MobileMapSheet } = await loadJsx('client/src/components/studio/MobileMapSheet.jsx');
    const quietLand = makeParcel('GLAND-QUIET3', 'Quiet Trio Land', {
      lat: 39.7285,
      lng: -121.8375
    });
    const sculptures = [
      makeSculpture('sc-q1', 'Bunny One', { parcelId: 'GLAND-QUIET3' }),
      makeSculpture('sc-q2', 'Live Demo', { parcelId: 'GLAND-QUIET3' }),
      makeSculpture('sc-q3', 'Big Cheese', { parcelId: 'GLAND-QUIET3' })
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: [quietLand],
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        selectedParcelId: 'GLAND-QUIET3',
        onClose: () => {},
        onSelectSculpture: () => {}
      })
    );

    const mapRoot = view.getByTestId('mobile-iso-3d-map');
    assert.equal(mapRoot.getAttribute('data-decluttered-labels'), 'false');
    assert.equal(
      view.queryAllByTestId('plot-artwork-label').length,
      3,
      'Lands with <=3 models must keep all 3 floating labels visible'
    );
    assert.equal(
      view.queryByTestId('mobile-iso-decluttered-objects-chip'),
      null,
      'Decluttered objects pill must not appear when <=3 labels are shown'
    );
  });

  test('5. Scrolling into spotlight on a busy 6-model Land hides the decluttered pill and shows ONLY the targeted object label', async () => {
    const { default: MobileMapSheet } = await loadJsx('client/src/components/studio/MobileMapSheet.jsx');
    const drugden = makeParcel('GLAND-9R1652RD', 'DRUGDEN', { lat: 39.728305, lng: -121.838863 });
    const sculptures = [
      makeSculpture('sc-1', 'Christmas Tree', { parcelId: 'GLAND-9R1652RD', scale: 55, distanceMeters: 5 }),
      makeSculpture('sc-2', 'Santa Bunny', { parcelId: 'GLAND-9R1652RD', distanceMeters: 6 }),
      makeSculpture('sc-3', 'Clown Rat', { parcelId: 'GLAND-9R1652RD', distanceMeters: 7 }),
      makeSculpture('sc-4', 'SEBUH Portrait', { parcelId: 'GLAND-9R1652RD', distanceMeters: 8 }),
      makeSculpture('sc-5', 'Tree', { parcelId: 'GLAND-9R1652RD', distanceMeters: 9 }),
      makeSculpture('sc-6', 'Jimmy Cliff-Hanger', { parcelId: 'GLAND-9R1652RD', distanceMeters: 10 })
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.728305, lng: -121.838863, accuracy: 8 },
        areaFilterMode: 'nearby',
        mapParcels: [drugden],
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        initialListTab: 'objects',
        onClose: () => {}
      })
    );

    const listEl = view.getByTestId('mobile-nearest-lands-list');
    const mapRoot = view.getByTestId('mobile-iso-3d-map');
    const cards = view.getAllByTestId('nearby-object-item');
    assert.equal(cards.length, 6);

    // At top overview: decluttered (0 floating artwork labels, 6 objects pill shown)
    assert.equal(mapRoot.getAttribute('data-decluttered-labels'), 'true');
    assert.equal(view.queryAllByTestId('plot-artwork-label').length, 0);
    assert.ok(view.getByTestId('mobile-iso-decluttered-objects-chip'));

    // Mock vertical layout geometry & scroll onto card #2 ("Santa Bunny")
    let scrollTopVal = 0;
    Object.defineProperty(listEl, 'scrollTop', {
      configurable: true,
      get: () => scrollTopVal,
      set: (v) => {
        scrollTopVal = Number(v) || 0;
      }
    });
    Object.defineProperty(listEl, 'clientHeight', { configurable: true, value: 240 });
    Object.defineProperty(listEl, 'scrollHeight', { configurable: true, value: 900 });
    listEl.getBoundingClientRect = () => ({ top: 0, bottom: 240, height: 240, left: 0, right: 360, width: 360 });
    cards.forEach((card, idx) => {
      card.getBoundingClientRect = () => {
        const top = 60 + idx * 110 - scrollTopVal;
        return { top, bottom: top + 96, height: 96, left: 0, right: 360, width: 360 };
      };
    });

    scrollTopVal = 140;
    RTL.fireEvent.scroll(listEl);

    assert.equal(mapRoot.getAttribute('data-isolate-focused-sculpture'), 'true');
    assert.equal(
      view.queryByTestId('mobile-iso-decluttered-objects-chip'),
      null,
      'Decluttered objects pill must hide while spotlighting a single scrolled object'
    );
    const spotlightLabels = view.queryAllByTestId('plot-artwork-label');
    assert.equal(spotlightLabels.length, 1, 'Only the targeted object floating label should appear');
    assert.match(spotlightLabels[0].textContent || '', /Santa Bunny/);

    // Scroll back to top -> restores decluttered overview and brings back the 6 objects pill
    scrollTopVal = 0;
    RTL.fireEvent.scroll(listEl);
    assert.equal(mapRoot.getAttribute('data-isolate-focused-sculpture'), 'false');
    assert.equal(view.queryAllByTestId('plot-artwork-label').length, 0);
    assert.ok(view.getByTestId('mobile-iso-decluttered-objects-chip'));
  });
});
