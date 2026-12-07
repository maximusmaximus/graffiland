import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  buildDefault2dHudRects,
  plan2dLandLabelLayout,
  rectsIntersect,
  resolve2dLabelBudget,
  shouldShowFullSculpturePin
} from '../client/src/utils/map2dLabelLayout.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Readable 2D Map Labels, Pin Decluttering, Toolbar Fit & Organized Nearest Lands Summary', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-readable-2d-labels-'));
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

  test('1. plan2dLandLabelLayout eliminates all overlaps across 68 densely clustered lands, prioritizes closest ranks, and avoids HUD zones', () => {
    const vw = 360;
    const vh = 360;
    const hudRects = buildDefault2dHudRects({
      viewportWidth: vw,
      viewportHeight: vh,
      isCompact: true
    });

    // Simulate 68 lands tightly packed across the center of a 360x360 mobile 2D map
    const denseItems = Array.from({ length: 68 }, (_, idx) => {
      const col = idx % 8;
      const row = Math.floor(idx / 8);
      const ax = 68 + col * 32 + ((idx * 7) % 11);
      const ny = 96 + row * 24 + ((idx * 5) % 9);
      return {
        id: `GLAND-${idx + 1}`,
        rankIndex: idx,
        isSelected: false,
        anchorX: ax,
        northY: ny,
        southY: ny + 14,
        width: 118,
        height: 26
      };
    });

    const res = plan2dLandLabelLayout({
      items: denseItems,
      viewportWidth: vw,
      viewportHeight: vh,
      reservedRects: hudRects,
      isCompact: true,
      isFullExpanded: false,
      zoom: 15
    });

    const budget = resolve2dLabelBudget({
      isCompact: true,
      isFullExpanded: false,
      viewportWidth: vw,
      zoom: 15
    });
    assert.ok(res.visibleCount >= 1 && res.visibleCount <= budget);
    assert.equal(res.totalInViewCount, 68);
    assert.equal(res.hiddenInViewCount, 68 - res.visibleCount);

    // Closest rank (#1) MUST win placement ahead of arbitrary high-rank lands (#38, #51...)
    const rank1 = res.placements.get('GLAND-1');
    assert.equal(rank1?.visible, true, 'Rank #1 closest land must remain visible');

    // Verify ZERO overlap among all visible labels and ZERO overlap against every HUD rect
    const visibleRects = [];
    for (const [id, plan] of res.placements.entries()) {
      if (!plan.visible) continue;
      assert.ok(plan.rect, `Visible label ${id} must include rect`);
      for (const hud of hudRects) {
        assert.equal(
          rectsIntersect(plan.rect, hud, 0),
          false,
          `Label ${id} (${JSON.stringify(plan.rect)}) must not overlap HUD (${JSON.stringify(hud)})`
        );
      }
      for (const prev of visibleRects) {
        assert.equal(
          rectsIntersect(plan.rect, prev.rect, 0),
          false,
          `Label ${id} must not overlap label ${prev.id}`
        );
      }
      visibleRects.push({ id, rect: plan.rect });
    }

    // Selected land (even rank #42) ALWAYS gets placed first and is never suppressed
    const withSelected = denseItems.map((it) =>
      it.id === 'GLAND-42' ? { ...it, isSelected: true, width: 204, height: 38 } : it
    );
    const resSel = plan2dLandLabelLayout({
      items: withSelected,
      viewportWidth: vw,
      viewportHeight: vh,
      reservedRects: hudRects,
      isCompact: true,
      isFullExpanded: false,
      zoom: 15
    });
    assert.equal(
      resSel.placements.get('GLAND-42')?.visible,
      true,
      'Selected land label must never be suppressed'
    );

    // Off-screen lands are suppressed cleanly as 'offscreen' and excluded from hiddenInViewCount
    const resOffscreen = plan2dLandLabelLayout({
      items: [
        ...denseItems.slice(0, 2),
        {
          id: 'GLAND-FAR',
          rankIndex: 99,
          isSelected: false,
          anchorX: 900,
          northY: 900,
          southY: 912,
          width: 118,
          height: 26
        }
      ],
      viewportWidth: vw,
      viewportHeight: vh,
      reservedRects: hudRects,
      isCompact: true,
      zoom: 16
    });
    assert.equal(resOffscreen.placements.get('GLAND-FAR')?.suppressedReason, 'offscreen');
    assert.equal(resOffscreen.totalInViewCount, 2);

    // Zooming in increases readable label budget
    assert.ok(
      resolve2dLabelBudget({ isCompact: true, isFullExpanded: false, viewportWidth: 360, zoom: 19 }) >
        resolve2dLabelBudget({ isCompact: true, isFullExpanded: false, viewportWidth: 360, zoom: 14 })
    );
  });

  test('2. shouldShowFullSculpturePin switches crowded multi-land overviews to subtle dots while keeping focused/zoomed pins', () => {
    assert.equal(
      shouldShowFullSculpturePin({
        isFocusedSingleLand: false,
        isSelectedParcel: false,
        isPendingPreview: false,
        hasParcel: true,
        totalParcels: 68,
        zoom: 15
      }),
      false,
      'Crowded 68-land overview at zoom 15 must use clean dots instead of giant overlapping red pins'
    );

    assert.equal(
      shouldShowFullSculpturePin({
        isFocusedSingleLand: false,
        isSelectedParcel: true,
        totalParcels: 68,
        zoom: 15
      }),
      true,
      'Selected land always shows full sculpture pins'
    );

    assert.equal(
      shouldShowFullSculpturePin({
        isFocusedSingleLand: false,
        isSelectedParcel: false,
        totalParcels: 68,
        zoom: 18
      }),
      true,
      'Zooming in close (>= 17.5) restores individual sculpture pins'
    );

    assert.equal(
      shouldShowFullSculpturePin({
        isFocusedSingleLand: true,
        totalParcels: 1,
        zoom: 14
      }),
      true,
      'Focused single-land view always keeps full sculpture pins'
    );
  });

  test('3. MapView.jsx and styles.css enforce compact unselected pills, label-above-pin z-index, density pill, and non-overlapping compact zoom controls', () => {
    const mapSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/MapView.jsx'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    assert.match(mapSrc, /plan2dLandLabelLayout\(/);
    assert.match(mapSrc, /shouldShowFullSculpturePin\(/);
    assert.match(mapSrc, /is-compact-name-only/);
    assert.match(mapSrc, /is-label-suppressed/);
    assert.match(mapSrc, /data-testid="map2d-label-density-pill"/);
    assert.match(mapSrc, /zIndexOffset:\s*isSelectedParcel \? 700 : 450/);
    assert.match(mapSrc, /zIndexOffset:\s*isPendingPreview \? 650 : 240/);
    assert.match(mapSrc, /map-fab-label-extra/);

    assert.match(css, /\.map-land-simple-label\.is-compact-name-only\s+\.map-land-label-copy-btn\s*\{[\s\S]*?display:\s*none;/);
    assert.match(css, /\.map-land-simple-label\.is-label-suppressed\s*\{[\s\S]*?visibility:\s*hidden;/);
    assert.match(css, /\.map-container\.compact\s+\.leaflet-top\.leaflet-left\s*\{[\s\S]*?top:\s*52px;/);
    assert.match(css, /\.mobile-map-view-tabs\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/);
    assert.match(css, /\.mobile-map-summary-badges\s+\.badge\s*\{[\s\S]*?white-space:\s*nowrap;/);
  });

  test('4. MobileMapSheet renders cleanly organized summary header, side-by-side Lands/Objects tabs, and clearly separated card metadata', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );
    const futureExpiry = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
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
          widthMeters: 1.04,
          depthMeters: 0.61,
          heightMeters: 2.07
        }
      },
      {
        parcelId: 'GLAND-SPATIAL2',
        customName: 'SPATIAL',
        centerLat: 39.7286,
        centerLng: -121.8374,
        stewardStatus: 'dormant',
        leaseExpiresAt: futureExpiry,
        sculptureCount: 2,
        volume: {
          centerLat: 39.7286,
          centerLng: -121.8374,
          widthMeters: 4.88,
          depthMeters: 2.29,
          heightMeters: 0.61
        }
      }
    ];
    const sculptures = [
      { id: 'sc-1', parcelId: 'GLAND-SPACE1', title: 'Astro', lat: 39.7285, lng: -121.8375 },
      { id: 'sc-2', parcelId: 'GLAND-SPATIAL2', title: 'Beam', lat: 39.7286, lng: -121.8374 },
      { id: 'sc-3', parcelId: 'GLAND-SPATIAL2', title: 'Echo', lat: 39.7286, lng: -121.8374 }
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375 },
        mapParcels: parcels,
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        areaFilterMode: 'nearby',
        initialDimensionMode: '3d',
        onClose: () => {}
      })
    );

    const summaryHead = view.container.querySelector('.mobile-map-summary-head');
    assert.ok(summaryHead, 'Summary must group title and badges cleanly in .mobile-map-summary-head');
    const summaryBadges = summaryHead.querySelector('.mobile-map-summary-badges');
    assert.ok(summaryBadges, 'Summary badges must live on the header row beside the title');
    assert.doesNotMatch(summaryBadges.textContent || '', /\bart\b/i, 'Total artwork count badge stays hidden');
    assert.match(summaryBadges.textContent || '', /1 expiring/);
    assert.equal(summaryHead.querySelector('strong')?.textContent?.trim(), 'Nearest Lands');

    const tabs = view.container.querySelector('.mobile-map-view-tabs');
    assert.ok(tabs, 'Lands/Objects view tabs must be rendered cleanly');
    assert.equal(view.getByTestId('mobile-map-tab-lands').textContent.trim(), 'Lands');
    assert.equal(view.getByTestId('mobile-map-tab-objects').textContent.trim(), 'Objects');

    const metas = view.getAllByTestId('land-compact-meta');
    assert.ok(metas.length >= 2);
    assert.match(
      metas[0].textContent || '',
      /1 art\s*·/,
      'Card metadata must clearly label artwork count with a separator before dimensions'
    );
  });

  test('5. Tapping the expiring badge filters both map and list to lands needing human art, clears stale permanent selection, and works in full-screen mode', async () => {
    const { isLandExpiringOrNeedsHumanArt } = await import(
      '../client/src/utils/landMapHelpers.js'
    );
    const now = Date.now();
    const soonIso = new Date(now + 12 * 60 * 60 * 1000).toISOString();
    const pastIso = new Date(now - 60 * 60 * 1000).toISOString();

    assert.equal(
      isLandExpiringOrNeedsHumanArt({ stewardStatus: 'awakened' }, now),
      false,
      'Permanent awakened land is not expiring'
    );
    assert.equal(
      isLandExpiringOrNeedsHumanArt({ stewardStatus: 'dormant', leaseExpiresAt: soonIso }, now),
      true,
      'Active 72h agent lease land needs human art'
    );
    assert.equal(
      isLandExpiringOrNeedsHumanArt({ stewardStatus: 'dormant' }, now),
      true,
      'Dormant land without timestamp still needs human art'
    );
    assert.equal(
      isLandExpiringOrNeedsHumanArt({ stewardStatus: 'awakened', inactivityExpiresAt: soonIso }, now),
      true,
      '28-day map-made-first land is expiring'
    );
    assert.equal(
      isLandExpiringOrNeedsHumanArt({ stewardStatus: 'expired', leaseExpiresAt: pastIso }, now),
      true,
      'Expired reclaimable land matches expiring filter'
    );

    const sheetSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/studio/MobileMapSheet.jsx'),
      'utf8'
    );
    assert.match(sheetSrc, /<MobileIsometricMap[\s\S]*?parcels=\{filteredMapLands\}/);
    assert.match(sheetSrc, /<MapView[\s\S]*?parcels=\{filteredMapLands\}/);

    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );
    const parcels = [
      {
        parcelId: 'GLAND-PERM1',
        customName: 'Permanent Mural',
        centerLat: 39.7285,
        centerLng: -121.8375,
        stewardStatus: 'awakened',
        sculptureCount: 1
      },
      {
        parcelId: 'GLAND-EXP1',
        customName: 'Needs Spark',
        centerLat: 39.7286,
        centerLng: -121.8374,
        stewardStatus: 'dormant',
        leaseExpiresAt: soonIso,
        sculptureCount: 2
      }
    ];
    const sculptures = [
      { id: 'sc-p1', parcelId: 'GLAND-PERM1', title: 'Perm Work', lat: 39.7285, lng: -121.8375 },
      { id: 'sc-e1', parcelId: 'GLAND-EXP1', title: 'Spark A', lat: 39.7286, lng: -121.8374 },
      { id: 'sc-e2', parcelId: 'GLAND-EXP1', title: 'Spark B', lat: 39.7286, lng: -121.8374 }
    ];

    const view = RTL.render(
      React.createElement(MobileMapSheet, {
        location: { lat: 39.7285, lng: -121.8375 },
        mapParcels: parcels,
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        areaFilterMode: 'nearby',
        selectedParcelId: 'GLAND-PERM1',
        initialDimensionMode: '3d',
        onClose: () => {}
      })
    );

    assert.equal(view.getAllByTestId('mobile-land-card').length, 2);
    const filterBtn = view.getByTestId('mobile-map-expiring-filter-btn');
    assert.equal(filterBtn.getAttribute('aria-pressed'), 'false');

    // Tap "1 expiring" -> filters down to ONLY GLAND-EXP1, excludes Perm Work, and clears stale GLAND-PERM1 selection
    RTL.fireEvent.click(filterBtn);
    assert.equal(filterBtn.getAttribute('aria-pressed'), 'true');
    assert.ok(filterBtn.className.includes('is-active'));
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-expiring-filter'), 'true');
    assert.ok(view.getByTestId('mobile-map-expiring-active-note'));
    const filteredCards = view.getAllByTestId('mobile-land-card');
    assert.equal(filteredCards.length, 1);
    assert.equal(filteredCards[0].getAttribute('data-parcel-id'), 'GLAND-EXP1');
    assert.equal(view.getByTestId('mobile-map-tab-lands').textContent.trim(), 'Lands');
    assert.equal(view.getByTestId('mobile-map-tab-objects').textContent.trim(), 'Objects');
    assert.equal(
      view.getByTestId('mobile-map-canvas').getAttribute('data-focused-parcel-id'),
      '',
      'Stale selection of a permanent land must clear when expiring-only filter hides it'
    );

    // Expand full-screen map via in-map icon -> expiring toggle stays visible & interactive in topbar
    assert.equal(view.queryByTestId('mobile-map-expand-header-btn'), null);
    RTL.fireEvent.click(view.getByTestId('mobile-map-fullscreen-btn'));
    const fullFilterBtn = view.getByTestId('mobile-map-fullscreen-expiring-filter-btn');
    assert.equal(fullFilterBtn.getAttribute('aria-pressed'), 'true');

    // Toggle filter OFF from full-screen and collapse back -> both lands restored
    RTL.fireEvent.click(fullFilterBtn);
    assert.equal(fullFilterBtn.getAttribute('aria-pressed'), 'false');
    RTL.fireEvent.click(view.getByTestId('mobile-map-fullscreen-btn'));
    assert.equal(view.getAllByTestId('mobile-land-card').length, 2);
    assert.equal(view.getByTestId('mobile-map-tab-objects').textContent.trim(), 'Objects');
    RTL.fireEvent.click(view.getByTestId('mobile-map-tab-objects'));
    assert.equal(view.getAllByTestId('nearby-object-item').length, 3);
  });
});
