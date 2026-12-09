import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('Public Snapshots API & Masonry Gallery with Land Visits', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-gallery-masonry-'));
  const bundleDir = fs.mkdtempSync(path.join(ROOT, '.tmp-gallery-masonry-'));
  let srv;
  let baseUrl;
  let dom;
  let React;
  let RTL;
  let cleanup;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(bundleDir, `${safeName}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [
        {
          name: 'stub-assets-for-jsdom',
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
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'gallery.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer();
    srv = server;
    await new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${srv.address().port}`;
        resolve();
      });
    });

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
    globalThis.MouseEvent = dom.window.MouseEvent;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    srv?.closeAllConnections?.();
    srv?.close?.();
    try {
      fs.rmSync(bundleDir, { recursive: true, force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Ignore transient Windows SQLite lock on temp dir cleanup
    }
  });

  test('1. GET /api/snapshots/public returns only finalized public snapshots, excludes pending/deleted/private-profile rows, supports pagination & parcelId filter', async () => {
    const loginUser = async (email, name, username) => {
      const res = await fetch(`${baseUrl}/api/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ devProfile: { email, name } })
      }).then((r) => r.json());
      await fetch(`${baseUrl}/api/profile`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${res.token}` },
        body: JSON.stringify({ username })
      });
      return res;
    };

    const seedArtAndVisit = async (token, title, lat, lng) => {
      const pub = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile'
        },
        body: JSON.stringify({
          title,
          description: 'Test sculpture for public screenshot gallery verification.',
          termsAccepted: true,
          location: { lat, lng, altitude: 10, accuracy: 4 },
          proofOfLocation: {
            cameraFrames: 6,
            gpsSamples: [
              { lat, lng, t: Date.now() - 3000 },
              { lat: lat + 0.00001, lng: lng + 0.00001, t: Date.now() - 400 }
            ],
            frameHashes: ['h1', 'h2', 'h3', 'h4'],
            gyroSamples: [
              { alpha: 1, beta: 2, gamma: 3 },
              { alpha: 9, beta: 4, gamma: 1 }
            ],
            flowCorrelation: 0.9,
            skyPalette: ['#00f5d4'],
            visualDHash: '1010101010101010',
            frameCount: 6,
            flowScore: 0.9
          },
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
            { x: 0.05, y: 0, z: 0, color: '#ff3e7f', material: 'glass' },
            { x: 0, y: 0.05, z: 0, color: '#ffd166', material: 'matte' }
          ]
        })
      }).then((r) => r.json());
      assert.ok(pub?.sculpture?.parcelId, `Expected sculpture publish to succeed, got: ${JSON.stringify(pub)}`);
      const parcelId = pub.sculpture.parcelId;
      await fetch(`${baseUrl}/api/snapshots/visit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ parcelId })
      });
      return { parcelId, sculptureId: pub.sculpture.id };
    };

    // Public opted-in artist A: 2 ready snapshots + 1 deleted snapshot
    const artistA = await loginUser('pub_artist@spray.test', 'Public Artist', 'pub_artist');
    const landA = await seedArtAndVisit(artistA.token, 'Neon Arch', 37.7749, -122.4194);
    const snapA1 = await fetch(`${baseUrl}/api/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistA.token}` },
      body: JSON.stringify({
        imageDataUrl: TINY_PNG_DATA_URL,
        parcelId: landA.parcelId,
        landName: 'Sunset Plaza',
        sculptureId: landA.sculptureId,
        modelName: 'Neon Arch',
        lat: 37.7749,
        lng: -122.4194
      })
    }).then((r) => r.json());
    assert.equal(snapA1.status, 'pending_opt_in');

    // Before opt-in, unauthenticated feed MUST NOT expose pending_opt_in snapshot
    const beforeOptIn = await fetch(`${baseUrl}/api/snapshots/public`).then((r) => r.json());
    assert.equal(beforeOptIn.snapshots.length, 0);
    assert.equal(beforeOptIn.total, 0);

    // Opt in -> snapA1 becomes ready & public
    await fetch(`${baseUrl}/api/snapshots/opt-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistA.token}` },
      body: JSON.stringify({})
    });

    // Small tick so created_at ordering is deterministic
    await new Promise((r) => setTimeout(r, 15));
    const snapA2 = await fetch(`${baseUrl}/api/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistA.token}` },
      body: JSON.stringify({
        imageDataUrl: TINY_PNG_DATA_URL,
        parcelId: landA.parcelId,
        landName: 'Sunset Plaza',
        modelName: 'Golden Crest',
        lat: 37.7749,
        lng: -122.4194
      })
    }).then((r) => r.json());
    assert.equal(snapA2.status, 'ready');

    // Create & delete snapA3 -> must never appear
    const snapA3 = await fetch(`${baseUrl}/api/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistA.token}` },
      body: JSON.stringify({
        imageDataUrl: TINY_PNG_DATA_URL,
        parcelId: landA.parcelId,
        landName: 'Sunset Plaza',
        modelName: 'Deleted Shot'
      })
    }).then((r) => r.json());
    await fetch(`${baseUrl}/api/snapshots/${encodeURIComponent(snapA3.snapshot.id)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${artistA.token}` }
    });

    // Artist B opts in with a ready snapshot, then toggles Public Profile OFF -> must vanish immediately
    const artistB = await loginUser('priv_artist@spray.test', 'Private Artist', 'priv_artist');
    const landB = await seedArtAndVisit(artistB.token, 'Hidden Beacon', 37.781, -122.411);
    await fetch(`${baseUrl}/api/snapshots/opt-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistB.token}` },
      body: JSON.stringify({})
    });
    const snapB = await fetch(`${baseUrl}/api/snapshots`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistB.token}` },
      body: JSON.stringify({
        imageDataUrl: TINY_PNG_DATA_URL,
        parcelId: landB.parcelId,
        landName: 'Secret Alley',
        modelName: 'Hidden Beacon'
      })
    }).then((r) => r.json());
    assert.equal(snapB.status, 'ready');

    // Before hiding profile: 3 public snapshots
    const withB = await fetch(`${baseUrl}/api/snapshots/public`).then((r) => r.json());
    assert.equal(withB.snapshots.length, 3);
    assert.equal(withB.total, 3);

    // Toggle artistB profile private -> hidden immediately from public feed
    await fetch(`${baseUrl}/api/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${artistB.token}` },
      body: JSON.stringify({ profilePublic: false })
    });

    const publicFeed = await fetch(`${baseUrl}/api/snapshots/public`).then((r) => r.json());
    assert.equal(publicFeed.total, 2);
    assert.equal(publicFeed.snapshots.length, 2);
    assert.equal(publicFeed.snapshots[0].modelName, 'Golden Crest', 'Newest snapshot should be first');
    assert.equal(publicFeed.snapshots[1].modelName, 'Neon Arch');
    assert.equal(publicFeed.snapshots[0].username, 'pub_artist');
    assert.equal(publicFeed.snapshots[0].email, undefined, 'Never leak user email in public feed');
    assert.equal(publicFeed.hasMore, false);

    // Pagination check (limit=1, offset=0 -> offset=1)
    const page1 = await fetch(`${baseUrl}/api/snapshots/public?limit=1&offset=0`).then((r) => r.json());
    assert.equal(page1.snapshots.length, 1);
    assert.equal(page1.total, 2);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.nextOffset, 1);

    const page2 = await fetch(`${baseUrl}/api/snapshots/public?limit=1&offset=1`).then((r) => r.json());
    assert.equal(page2.snapshots.length, 1);
    assert.equal(page2.hasMore, false);
    assert.notEqual(page1.snapshots[0].id, page2.snapshots[0].id);

    // parcelId filter check
    const byParcel = await fetch(
      `${baseUrl}/api/snapshots/public?parcelId=${encodeURIComponent(landB.parcelId)}`
    ).then((r) => r.json());
    assert.equal(byParcel.snapshots.length, 0, 'Private-profile parcel snapshots stay hidden');
  });

  test('2. Pure masonry helpers compute responsive columns, preserve order on append, filter queries & extract raster land shots', async () => {
    const {
      computeMasonryColumnCount,
      distributeMasonryColumns,
      extractPublicLandScreenshots,
      matchesSnapshotFilterQuery
    } = await loadJsxModule('client/src/components/DesktopGalleryMasonry.jsx');

    assert.equal(computeMasonryColumnCount({ expanded: false, viewportWidth: 1440 }), 2);
    assert.equal(computeMasonryColumnCount({ expanded: true, viewportWidth: 1440 }), 5);
    assert.equal(computeMasonryColumnCount({ expanded: true, viewportWidth: 1120 }), 4);
    assert.equal(computeMasonryColumnCount({ expanded: true, viewportWidth: 800 }), 3);
    assert.equal(computeMasonryColumnCount({ expanded: true, viewportWidth: 500 }), 2);

    const colsBefore = distributeMasonryColumns(['a', 'b', 'c', 'd'], 2);
    const colsAfter = distributeMasonryColumns(['a', 'b', 'c', 'd', 'e', 'f'], 2);
    assert.deepEqual(
      colsBefore[0].map((x) => x.item),
      ['a', 'c']
    );
    assert.deepEqual(
      colsAfter[0].map((x) => x.item).slice(0, 2),
      ['a', 'c'],
      'Appending items must not reshuffle earlier masonry rows'
    );

    assert.equal(
      matchesSnapshotFilterQuery(
        { parcelId: 'GLAND-XYZ1', landName: 'Old Plaza', modelName: 'Fire Totem', username: 'maya' },
        '@maya',
        'Neon Plaza'
      ),
      true
    );
    assert.equal(
      matchesSnapshotFilterQuery(
        { parcelId: 'GLAND-XYZ1', landName: 'Old Plaza', modelName: 'Fire Totem', username: 'maya' },
        'neon plaza',
        'Neon Plaza'
      ),
      true
    );

    const extracted = extractPublicLandScreenshots([
      {
        parcelId: 'GLAND-LOGO',
        customName: 'Logo Only',
        ogImageMode: 'logo',
        ogPreviewImageUrl: TINY_PNG_DATA_URL
      },
      {
        parcelId: 'GLAND-SVG',
        customName: 'Svg Placeholder',
        ogImageMode: 'auto',
        ogPreviewImageUrl: 'https://api.spray.land/placeholder.svg'
      },
      {
        parcelId: 'GLAND-REAL',
        customName: 'Solar Courtyard',
        ownerUsername: 'bigdog',
        centerLat: 39.72,
        centerLng: -121.84,
        ogImageMode: 'auto',
        ogPreviewImageUrl: TINY_PNG_DATA_URL
      }
    ]);
    assert.equal(extracted.length, 1);
    assert.equal(extracted[0].parcelId, 'GLAND-REAL');
    assert.equal(extracted[0].landName, 'Solar Courtyard');
    assert.equal(extracted[0].isLandPreviewShot, true);
  });

  test('3. DesktopGalleryMasonry + SnapshotLightboxModal support masonry browsing, filter pills, Global empty-state jump & Visit Land', async () => {
    const { default: DesktopGalleryMasonry } = await loadJsxModule(
      'client/src/components/DesktopGalleryMasonry.jsx'
    );
    const { default: SnapshotLightboxModal } = await loadJsxModule(
      'client/src/components/SnapshotLightboxModal.jsx'
    );

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(
      css,
      /\.desktop-gallery-grid\s*\{[^}]*display:\s*block\s*!important;/,
      '.desktop-gallery-grid must use display: block !important so Chromium never collapses grid cards to 2px stripes'
    );

    const shot1 = {
      id: 'snap-1',
      userSub: 'u-1',
      username: 'bigdog',
      parcelId: 'GLAND-PLAZA1',
      landName: 'Prometheus Plaza',
      modelName: 'Golden Prometheus',
      imageUrl: TINY_PNG_DATA_URL,
      thumbUrl: TINY_PNG_DATA_URL,
      lat: 39.728,
      lng: -121.838,
      createdAt: '2026-12-08T12:00:00Z',
      nft: { autoMinted: true, tokenId: '7' }
    };
    const sc1 = {
      id: 'sc-1',
      title: 'Prism Spire',
      parcelId: 'GLAND-SPIRE2',
      parcelName: 'Spire Park',
      creatorSub: 'u-2',
      creatorUsername: 'nova',
      lat: 39.73,
      lng: -121.84,
      voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }]
    };

    const visitedLands = [];
    const openedSnapshots = [];
    const openedSculptures = [];
    const openedProfiles = [];
    const filterChanges = [];

    const view = RTL.render(
      React.createElement(DesktopGalleryMasonry, {
        columnCount: 2,
        galleryFilter: 'all',
        onChangeFilter: (f) => filterChanges.push(f),
        totalSnapshotCount: 1,
        globalSnapshotCount: 4,
        totalArtCount: 1,
        visibleEntries: [
          { type: 'snapshot', data: shot1 },
          { type: 'sculpture', data: sc1 }
        ],
        totalEntryCount: 2,
        getLiveLandName: (item, fb = 'Land') => item?.customName || item?.parcelName || item?.landName || fb,
        onVisitLand: (land) => visitedLands.push(land),
        onOpenSnapshot: (s) => openedSnapshots.push(s),
        onOpenSculpture: (s) => openedSculptures.push(s),
        onOpenProfile: (h) => openedProfiles.push(h)
      })
    );

    const grid = view.getByTestId('desktop-gallery-grid');
    assert.equal(grid.getAttribute('data-gallery-layout'), 'masonry');
    assert.equal(view.getAllByTestId('desktop-gallery-masonry-col').length, 2);
    assert.equal(view.getAllByTestId('desktop-gallery-snapshot-card').length, 1);
    assert.equal(view.getAllByTestId('desktop-gallery-card').length, 1);
    assert.ok(view.getByText('SSNAP #7'));

    // Click screenshot media -> opens lightbox callback
    RTL.fireEvent.click(view.getByTestId('desktop-gallery-snapshot-open-btn'));
    assert.equal(openedSnapshots.length, 1);
    assert.equal(openedSnapshots[0].id, 'snap-1');

    // Click Visit Land directly on snapshot card & on artwork card (without opening SculptureModal!)
    const visitBtns = view.getAllByTestId('desktop-gallery-visit-land-btn');
    assert.equal(visitBtns.length, 2);
    RTL.fireEvent.click(visitBtns[0]);
    RTL.fireEvent.click(visitBtns[1]);
    assert.equal(visitedLands.length, 2);
    assert.equal(visitedLands[0].parcelId, 'GLAND-PLAZA1');
    assert.equal(visitedLands[1].parcelId, 'GLAND-SPIRE2');
    assert.equal(openedSculptures.length, 0, 'Clicking land badge on artwork card must not open SculptureModal');

    // Switch filter pill to Shots
    RTL.fireEvent.click(view.getByTestId('gallery-filter-snapshots'));
    assert.deepEqual(filterChanges, ['snapshots']);
    cleanup();

    // Empty Near Me shots state offers 1-click jump to Global screenshots
    let switchedGlobal = 0;
    const emptyView = RTL.render(
      React.createElement(DesktopGalleryMasonry, {
        galleryFilter: 'snapshots',
        areaFilter: 'nearby',
        globalSnapshotCount: 12,
        visibleEntries: [],
        totalEntryCount: 0,
        onSwitchToGlobal: () => {
          switchedGlobal += 1;
        },
        getLiveLandName: () => 'Land'
      })
    );
    const jumpGlobalBtn = emptyView.getByTestId('gallery-show-global-shots-btn');
    assert.match(jumpGlobalBtn.textContent, /Show all 12 Global screenshots/i);
    RTL.fireEvent.click(jumpGlobalBtn);
    assert.equal(switchedGlobal, 1);
    cleanup();

    // SnapshotLightboxModal Visit Land button calls onVisitLand with current snapshot
    const lightboxVisited = [];
    const lbView = RTL.render(
      React.createElement(SnapshotLightboxModal, {
        open: true,
        snapshot: shot1,
        snapshots: [shot1],
        onVisitLand: (s) => lightboxVisited.push(s),
        onClose: () => {}
      })
    );
    RTL.fireEvent.click(lbView.getByTestId('snapshot-lightbox-visit-land-btn'));
    assert.equal(lightboxVisited.length, 1);
    assert.equal(lightboxVisited[0].parcelId, 'GLAND-PLAZA1');
    cleanup();
  });
});
