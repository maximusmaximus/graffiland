import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { validateAndNormalizeLandVolume } from '../shared/landVolume.mjs';
import {
  formatCompactRelativeTime,
  groupNearestLandsWithSculptures,
  parseTimestampMs,
  resolveLandActivityMeta
} from '../client/src/utils/landMapHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

describe('MobileMapSheet: "All" rename, "Recent" view, and in-map Expand icon', () => {
  let dom;
  let RTL;
  const tempFiles = [];

  async function loadJsxModule(relPath) {
    const absPath = path.join(repoRoot, relPath);
    const outFile = path.join(
      repoRoot,
      '.tmp-test-bundle-' +
        relPath.replace(/[^a-zA-Z0-9]/g, '_') +
        '-' +
        Date.now() +
        '-' +
        Math.random().toString(36).slice(2) +
        '.mjs'
    );
    await esbuild.build({
      entryPoints: [absPath],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'text' },
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'three'],
      define: { 'process.env.NODE_ENV': '"test"' },
      logLevel: 'silent'
    });
    tempFiles.push(outFile);
    return import(pathToFileURL(outFile).href);
  }

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    for (const f of tempFiles) {
      try {
        fs.unlinkSync(f);
      } catch {
        // ignore
      }
    }
    dom?.window?.close();
  });

  test('1) Recency helpers parse ISO/SQLite/epoch dates and sort lands & nested sculptures newest-first', () => {
    const now = Date.parse('2026-12-06T20:00:00Z');
    assert.equal(parseTimestampMs('2026-12-06 19:45:00'), Date.parse('2026-12-06T19:45:00Z'));
    assert.equal(parseTimestampMs(Math.floor(now / 1000)), now);
    assert.equal(parseTimestampMs(''), null);

    assert.equal(formatCompactRelativeTime(now - 20_000, now), 'Just now');
    assert.equal(formatCompactRelativeTime(now - 12 * 60_000, now), '12m ago');
    assert.equal(formatCompactRelativeTime(now - 3 * 3_600_000, now), '3h ago');
    assert.equal(formatCompactRelativeTime(now - 4 * 86_400_000, now), '4d ago');
    assert.equal(formatCompactRelativeTime(now - 21 * 86_400_000, now), '3w ago');

    const newArtMeta = resolveLandActivityMeta(
      { parcelId: 'GLAND-A', createdAt: '2026-11-01T00:00:00Z' },
      [{ id: 'sc-new', title: 'Chrome Dragon', createdAt: '2026-12-06T19:50:00Z' }],
      now
    );
    assert.equal(newArtMeta.recentActivityKind, 'new-art');
    assert.equal(newArtMeta.recentActivitySummary, 'New art');
    assert.equal(newArtMeta.recentActivityLabel, '10m ago');
    assert.equal(newArtMeta.latestSculptureTitle, 'Chrome Dragon');
    assert.equal(newArtMeta.isActiveToday, true);

    const newLandMeta = resolveLandActivityMeta(
      { parcelId: 'GLAND-B', createdAt: '2026-12-06T18:00:00Z', latestAt: '2026-12-06T18:00:00Z' },
      [],
      now
    );
    assert.equal(newLandMeta.recentActivityKind, 'new-land');
    assert.equal(newLandMeta.recentActivitySummary, 'Minted');
    assert.equal(newLandMeta.recentActivityLabel, '2h ago');

    const parcels = [
      {
        parcelId: 'GLAND-CLOSE-OLD',
        customName: 'Closest Old',
        centerLat: 39.73,
        centerLng: -121.84,
        createdAt: '2026-10-01T10:00:00Z',
        latestAt: '2026-10-01T10:00:00Z'
      },
      {
        parcelId: 'GLAND-FAR-NEWART',
        customName: 'Far With Fresh Art',
        centerLat: 37.78,
        centerLng: -122.41,
        createdAt: '2026-10-15T10:00:00Z',
        latestAt: '2026-10-15T10:00:00Z'
      },
      {
        parcelId: 'GLAND-MID-MINT',
        customName: 'Newly Minted',
        centerLat: 39.735,
        centerLng: -121.845,
        createdAt: '2026-12-06T18:00:00Z',
        latestAt: '2026-12-06T18:00:00Z'
      },
      {
        parcelId: 'GLAND-NO-DATE',
        customName: 'Undated Land',
        centerLat: 39.731,
        centerLng: -121.841
      }
    ];
    const sculptures = [
      {
        id: 'sc-old',
        parcelId: 'GLAND-FAR-NEWART',
        title: 'Old Pedestal',
        lat: 37.78,
        lng: -122.41,
        createdAt: '2026-10-16T10:00:00Z'
      },
      {
        id: 'sc-fresh',
        parcelId: 'GLAND-FAR-NEWART',
        title: 'Neon Lotus',
        lat: 37.78,
        lng: -122.41,
        createdAt: '2026-12-06T19:52:00Z'
      }
    ];

    const recentGrouped = groupNearestLandsWithSculptures({
      parcels,
      sculptures,
      location: { lat: 39.73, lng: -121.84 },
      filterMode: 'recent',
      nowMs: now,
      unitSystem: 'imperial'
    });
    assert.deepEqual(
      recentGrouped.displayedLands.map((l) => l.parcelId),
      ['GLAND-FAR-NEWART', 'GLAND-MID-MINT', 'GLAND-CLOSE-OLD', 'GLAND-NO-DATE']
    );
    assert.deepEqual(
      recentGrouped.displayedLands[0].sculptures.map((s) => s.id),
      ['sc-fresh', 'sc-old'],
      'Nested sculptures inside Recent mode should be ordered newest first'
    );
    assert.equal(recentGrouped.recentTodayCount, 2);

    // Distance mode stays closest-first
    const allGrouped = groupNearestLandsWithSculptures({
      parcels,
      sculptures,
      location: { lat: 39.73, lng: -121.84 },
      filterMode: 'all',
      nowMs: now,
      unitSystem: 'imperial'
    });
    assert.equal(allGrouped.displayedLands[0].parcelId, 'GLAND-CLOSE-OLD');
  });

  test('2) MobileMapSheet renames "All Lands" -> "All", adds functional "Recent" view for Lands & Objects, and replaces Expand Map button with in-map icon', async () => {
    const { default: MobileMapSheet } = await loadJsxModule(
      'client/src/components/studio/MobileMapSheet.jsx'
    );
    const now = Date.parse('2026-12-06T20:00:00Z');
    const makeVol = (lat, lng) =>
      validateAndNormalizeLandVolume({
        lat,
        lng,
        widthMeters: 4,
        depthMeters: 4,
        heightMeters: 4,
        rotationDeg: 0
      }).volume;

    const parcels = [
      {
        parcelId: 'GLAND-NEAR1',
        customName: 'Scribble',
        centerLat: 39.73,
        centerLng: -121.84,
        volume: makeVol(39.73, -121.84),
        createdAt: '2026-11-10T10:00:00Z',
        latestAt: '2026-11-10T10:00:00Z'
      },
      {
        parcelId: 'GLAND-FRESH1',
        customName: 'Fresh Mint Plaza',
        centerLat: 37.78,
        centerLng: -122.41,
        volume: makeVol(37.78, -122.41),
        createdAt: '2026-12-06T19:00:00Z',
        latestAt: '2026-12-06T19:00:00Z'
      },
      {
        parcelId: 'GLAND-FRESHART',
        customName: 'Harbor Art Box',
        centerLat: 37.79,
        centerLng: -122.39,
        volume: makeVol(37.79, -122.39),
        createdAt: '2026-11-20T10:00:00Z',
        latestAt: '2026-11-20T10:00:00Z'
      }
    ];
    const sculptures = [
      {
        id: 'sc-old-near',
        parcelId: 'GLAND-NEAR1',
        title: 'Early Doodle',
        lat: 39.73,
        lng: -121.84,
        createdAt: '2026-11-12T10:00:00Z'
      },
      {
        id: 'sc-brand-new',
        parcelId: 'GLAND-FRESHART',
        title: 'Glass Lighthouse',
        lat: 37.79,
        lng: -122.39,
        createdAt: '2026-12-06T19:55:00Z'
      }
    ];

    function StatefulHarness() {
      const [mode, setMode] = React.useState('nearby');
      return React.createElement(MobileMapSheet, {
        location: { lat: 39.73, lng: -121.84 },
        areaFilterMode: mode,
        setAreaFilterMode: setMode,
        mapParcels: parcels,
        displayedMapSculptures: sculptures,
        areaSculpturesSorted: sculptures,
        selectedParcelId: 'GLAND-NEAR1',
        nowMsOverride: now,
        onClose: () => {}
      });
    }

    const view = RTL.render(React.createElement(StatefulHarness));

    // Toggle shows clean count-free Nearest, All [NOT "All Lands" or "(N)"], Recent
    const nearBtn = view.getByTestId('mobile-map-filter-nearby-btn');
    const allBtn = view.getByTestId('mobile-map-filter-all-btn');
    const recentBtn = view.getByTestId('mobile-map-filter-recent-btn');
    assert.equal(nearBtn.textContent.trim(), 'Nearest');
    assert.equal(allBtn.textContent.trim(), 'All');
    assert.equal(allBtn.textContent.includes('All Lands'), false);
    assert.equal(recentBtn.textContent.trim(), 'Recent');

    // Old separate "Expand Map" header button is removed
    assert.equal(view.queryByTestId('mobile-map-expand-header-btn'), null);
    assert.equal(view.container.textContent.includes('Expand Map'), false);

    // In-map icon-only expand button replaces raw ⤢ angle-shift glyph with crisp XeroIcon (↕️ -> 2195)
    const mapExpandBtn = view.getByTestId('mobile-map-fullscreen-btn');
    assert.ok(mapExpandBtn.className.includes('is-square-icon'));
    assert.equal((mapExpandBtn.textContent || '').trim(), '', 'In-map expand button must be icon-only');
    assert.equal(mapExpandBtn.innerHTML.includes('⤢'), false);
    assert.equal(mapExpandBtn.innerHTML.includes('⤡'), false);
    assert.ok(mapExpandBtn.innerHTML.includes('2195'), 'Compact expand button should render ↕️ XeroIcon');

    // Switch to Recent -> header, summary, subtitle, card order, timestamps, latest-art cue all update
    RTL.fireEvent.click(recentBtn);
    assert.equal(recentBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-filter-mode'), 'recent');
    assert.ok(view.container.querySelector('.mobile-map-title').textContent.includes('Recent Lands'));
    assert.ok(view.getByTestId('mobile-map-recent-note').textContent.includes('Newest first'));
    assert.ok(view.getByTestId('mobile-map-recent-note').textContent.includes('2 today'));

    const recentCards = view.getAllByTestId('mobile-land-card');
    assert.deepEqual(
      recentCards.map((el) => el.getAttribute('data-parcel-id')),
      ['GLAND-FRESHART', 'GLAND-FRESH1', 'GLAND-NEAR1']
    );
    const timeBadges = view.getAllByTestId('land-recent-time-badge');
    assert.ok(timeBadges[0].textContent.includes('5m ago'));
    assert.ok(timeBadges[0].textContent.includes('New art'));
    assert.ok(timeBadges[1].textContent.includes('1h ago'));
    assert.ok(timeBadges[1].textContent.includes('Minted'));
    assert.equal(
      view.getByTestId('mobile-iso-3d-map').getAttribute('data-focused-parcel-id'),
      'GLAND-FRESHART',
      'Switching into Recent should automatically focus the newest active land on the map'
    );
    assert.ok(view.getAllByTestId('land-latest-art-note')[0].textContent.includes('Glass Lighthouse'));

    // Empty-search quick suggestions label switches to "Recent Lands"
    RTL.fireEvent.click(view.getByTestId('mobile-map-search-trigger-btn'));
    assert.ok(
      view.getByTestId('mobile-map-search-popover').textContent.includes('Recent Lands')
    );
    RTL.fireEvent.click(view.getByTestId('mobile-map-search-trigger-btn'));

    // Switch to Objects sub-tab while in Recent -> newest sculpture first with timestamp chip
    RTL.fireEvent.click(view.getByTestId('mobile-map-tab-objects'));
    assert.ok(view.container.querySelector('.mobile-map-title').textContent.includes('Recent Objects'));
    const objCards = view.getAllByTestId('nearby-object-item');
    assert.deepEqual(
      objCards.map((el) => el.getAttribute('data-sculpture-id')),
      ['sc-brand-new', 'sc-old-near']
    );
    assert.ok(view.getAllByTestId('object-recent-time-badge')[0].textContent.includes('5m ago'));

    // Tap in-map expand icon -> enters fullscreen, topbar keeps Nearest / All / Recent and NO Exit Full text pill
    RTL.fireEvent.click(view.getByTestId('mobile-map-fullscreen-btn'));
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-map-fullscreen'), 'true');
    assert.equal(view.queryByTestId('mobile-map-expand-header-btn'), null);
    assert.equal(view.getByTestId('mobile-map-filter-nearby-btn').textContent.trim(), 'Nearest');
    assert.equal(view.getByTestId('mobile-map-filter-all-btn').textContent.trim(), 'All');
    assert.ok(view.getByTestId('mobile-map-filter-recent-btn').getAttribute('aria-pressed') === 'true');
    assert.ok(view.getByTestId('mobile-map-fullscreen-dock').textContent.includes('5m ago'));

    const expandedIconBtn = view.getByTestId('mobile-map-fullscreen-btn');
    assert.ok(expandedIconBtn.className.includes('is-expanded'));
    assert.ok(expandedIconBtn.innerHTML.includes('2199'), 'Expanded button should render ↙️ collapse XeroIcon');

    // Switch to 2D map -> in-map icon button ALSO renders XeroIcon (no raw ⤢/⤡)
    RTL.fireEvent.click(view.getByTestId('mobile-map-2d-toggle-btn'));
    const map2dExpandBtn = view.getByTestId('mobile-map-fullscreen-btn');
    assert.equal((map2dExpandBtn.textContent || '').trim(), '');
    assert.equal(map2dExpandBtn.innerHTML.includes('⤢'), false);
    assert.equal(map2dExpandBtn.innerHTML.includes('⤡'), false);
    assert.ok(map2dExpandBtn.innerHTML.includes('2199'));

    // Tap 2D in-map button -> collapses back to compact split view
    RTL.fireEvent.click(map2dExpandBtn);
    assert.equal(view.getByTestId('mobile-map-overlay').getAttribute('data-map-fullscreen'), 'false');
    assert.ok(view.getByTestId('mobile-map-fullscreen-btn').innerHTML.includes('2195'));
  });
});
