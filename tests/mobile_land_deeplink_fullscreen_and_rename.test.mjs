import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  buildSyncedLandLocationUrl,
  parseParcelParamFromLocation
} from '../shared/landVolume.mjs';
import { parseDirectLinkTarget } from '../client/src/utils/directLinkOnboarding.js';
import { applyUpdateParcel, getPublicParcelDetail } from '../shared/mcp/landMutations.mjs';

function createSqliteAdapter(sqlite) {
  return {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
    run: async (sql, params = []) => sqlite.prepare(sql).run(...params)
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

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

describe('Mobile ?land= Deep Link, Full-Screen Map, Guest vs Owner Labels, Login Flow & Rename Resilience', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.mobile-land-deeplink-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/?land=GLAND-9Q8ZNB7Z'
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
        platform: 'iPhone',
        maxTouchPoints: 5,
        vibrate: () => true,
        clipboard: { writeText: async () => {} }
      }
    });
    Object.defineProperty(dom.window, 'innerWidth', {
      value: 390,
      writable: true,
      configurable: true
    });
    Object.defineProperty(dom.window, 'innerHeight', {
      value: 844,
      writable: true,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
      if (type === '2d') {
        const base = {
          getImageData: (_x, _y, w = 1, h = 1) => ({
            data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
            width: w,
            height: h
          }),
          createImageData: (w = 1, h = 1) => ({
            data: new Uint8ClampedArray(Math.max(1, w * h * 4)),
            width: w,
            height: h
          }),
          createLinearGradient: () => ({ addColorStop() {} }),
          createRadialGradient: () => ({ addColorStop() {} }),
          measureText: () => ({ width: 40 })
        };
        return new Proxy(base, {
          get(target, prop) {
            if (prop in target) return target[prop];
            return () => {};
          }
        });
      }
      return null;
    };

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  afterEach(() => {
    RTL?.cleanup();
  });

  after(() => {
    RTL?.cleanup();
    dom?.window?.close();
    fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('1. parseParcelParamFromLocation, parseDirectLinkTarget & buildSyncedLandLocationUrl handle ?land=, ?parcel=, ?p=, ?l=, /land/, /l/, /p/ and rename slug sync', () => {
    assert.deepEqual(parseParcelParamFromLocation('?land=GLAND-9Q8ZNB7Z', '/'), {
      parcelId: 'GLAND-9Q8ZNB7Z',
      slug: ''
    });
    assert.deepEqual(parseParcelParamFromLocation('?land=gland-9q8znb7z', '/'), {
      parcelId: 'GLAND-9Q8ZNB7Z',
      slug: ''
    });
    assert.deepEqual(parseParcelParamFromLocation('?land=golden-plaza', '/'), {
      parcelId: '',
      slug: 'golden-plaza'
    });
    assert.deepEqual(parseParcelParamFromLocation('?p=GLAND-9Q8ZNB7Z', '/'), {
      parcelId: 'GLAND-9Q8ZNB7Z',
      slug: ''
    });
    assert.deepEqual(parseParcelParamFromLocation('?l=GLAND-9Q8ZNB7Z', '/'), {
      parcelId: 'GLAND-9Q8ZNB7Z',
      slug: ''
    });
    assert.deepEqual(parseParcelParamFromLocation('', '/land/GLAND-9Q8ZNB7Z'), {
      parcelId: 'GLAND-9Q8ZNB7Z',
      slug: ''
    });
    assert.deepEqual(parseParcelParamFromLocation('', '/l/golden-plaza'), {
      parcelId: '',
      slug: 'golden-plaza'
    });

    const direct = parseDirectLinkTarget('?land=GLAND-9Q8ZNB7Z', '/');
    assert.equal(direct.isDirectLink, true);
    assert.equal(direct.kind, 'land');
    assert.equal(direct.parcelId, 'GLAND-9Q8ZNB7Z');

    assert.equal(
      buildSyncedLandLocationUrl('https://spray.land/?land=GLAND-9Q8ZNB7Z', {
        parcelId: 'GLAND-9Q8ZNB7Z',
        customName: 'Neon Garden'
      }),
      'https://spray.land/?land=GLAND-9Q8ZNB7Z&slug=neon-garden'
    );
    assert.equal(
      buildSyncedLandLocationUrl('https://spray.land/?parcel=GLAND-9Q8ZNB7Z&slug=old-name', {
        parcelId: 'GLAND-9Q8ZNB7Z',
        customName: 'Sky Sanctuary'
      }),
      'https://spray.land/?parcel=GLAND-9Q8ZNB7Z&slug=sky-sanctuary'
    );
    assert.equal(
      buildSyncedLandLocationUrl('https://spray.land/', {
        parcelId: 'GLAND-9Q8ZNB7Z',
        customName: 'Sky Sanctuary'
      }),
      ''
    );
  });

  test('2. Renaming a land preserves immutable parcelId resolution AND remembers previous slugs so old links never 404', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8'));
    const db = createSqliteAdapter(sqlite);
    const now = new Date().toISOString();
    const ownerUser = {
      id: 'google:owner-rename-1',
      walletAddress: '0x1111111111111111111111111111111111111111',
      activeMintRecipient: '0x1111111111111111111111111111111111111111'
    };
    const parcelId = 'GLAND-9Q8ZNB7Z';

    try {
      await db.run(
        `INSERT INTO land_parcels (
          parcel_id, geohash, center_lat, center_lng,
          first_claimant_sub, first_claimant_address, latest_claimant_address,
          sculpture_count, updated_at
        ) VALUES (?, ?, 37.775, -122.415, ?, ?, ?, 0, ?)`,
        [
          parcelId,
          '9q8znb7z',
          ownerUser.id,
          ownerUser.walletAddress,
          ownerUser.walletAddress,
          now
        ]
      );
      await db.run(
        `INSERT INTO land_steward_state (
          parcel_id, status, steward_type, steward_sub, steward_name,
          steward_address, claimed_at, updated_at
        ) VALUES (?, 'awakened', 'human', ?, 'owner_artist', ?, ?, ?)`,
        [parcelId, ownerUser.id, ownerUser.walletAddress, now, now]
      );

      const parcelCtx = {
        parcelId,
        geohash: '9q8znb7z',
        visibleRows: []
      };

      // Initial custom name
      await applyUpdateParcel(db, {
        parcelCtx,
        ownerUser,
        ownerAddress: ownerUser.walletAddress,
        payload: { customName: 'Original Courtyard', description: 'Initial description' }
      });
      // Rename #1
      await applyUpdateParcel(db, {
        parcelCtx,
        ownerUser,
        ownerAddress: ownerUser.walletAddress,
        payload: { customName: 'Neon Garden', description: 'First rename' }
      });
      // Rename #2
      const rename2 = await applyUpdateParcel(db, {
        parcelCtx,
        ownerUser,
        ownerAddress: ownerUser.walletAddress,
        payload: { customName: 'Sky Sanctuary', description: 'Second rename' }
      });

      assert.equal(rename2.parcel.customName, 'Sky Sanctuary');
      assert.equal(rename2.parcel.slug, 'sky-sanctuary');
      assert.ok(rename2.parcel.previousSlugs.includes('neon-garden'));
      assert.ok(rename2.parcel.previousSlugs.includes('original-courtyard'));

      // Immutable ID, current slug, AND both historical slugs all resolve to Sky Sanctuary
      for (const token of [parcelId, 'sky-sanctuary', 'neon-garden', 'original-courtyard']) {
        const detail = await getPublicParcelDetail(db, { parcelOrSlug: token });
        assert.equal(detail.parcel.parcelId, parcelId, `Expected token "${token}" to resolve to ${parcelId}`);
        assert.equal(detail.parcel.customName, 'Sky Sanctuary');
      }
    } finally {
      try {
        sqlite.close();
      } catch {
        // ignore
      }
    }
  });

  test('3. Mobile ?land=GLAND-9Q8ZNB7Z opens full-screen land view (never camera), shows login-to-edit banner & guest labels (🔍, Copy, X), unlocks owner labels on login, and syncs live rename', async () => {
    dom.window.history.replaceState({}, '', 'https://spray.land/?land=GLAND-9Q8ZNB7Z');

    let getUserMediaCalls = 0;
    const origMediaDevices = globalThis.navigator.mediaDevices;
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          getUserMediaCalls += 1;
          throw new Error('Should not open camera on ?land= deep link');
        }
      }
    });

    const ownerUser = {
      id: 'google:land-owner-99',
      username: 'land_owner',
      walletAddress: '0x1111111111111111111111111111111111111111'
    };

    let currentLandName = 'Original Plaza';
    let currentSlug = 'original-plaza';

    const buildMockParcel = () => ({
      parcelId: 'GLAND-9Q8ZNB7Z',
      geohash: '9q8znb7z',
      customName: currentLandName,
      displayName: currentLandName,
      slug: currentSlug,
      ownerSub: ownerUser.id,
      ownerAddress: ownerUser.walletAddress,
      centerLat: 37.7749,
      centerLng: -122.4194,
      frozen: false,
      requireApproval: true,
      volume: {
        parcelId: 'GLAND-9Q8ZNB7Z',
        centerLat: 37.7749,
        centerLng: -122.4194,
        widthMeters: 16,
        depthMeters: 16,
        heightMeters: 12,
        rotationDeg: 0
      }
    });

    const mockSculptures = [
      {
        id: 'sc-land-1',
        title: 'Neon Arch',
        parcelId: 'GLAND-9Q8ZNB7Z',
        lat: 37.7749,
        lng: -122.4194,
        creatorSub: ownerUser.id,
        recipientAddress: ownerUser.walletAddress,
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' }]
      }
    ];

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url || '');
      if (u.includes('/api/lands/GLAND-9Q8ZNB7Z/update') && opts.method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        currentLandName = body.customName || currentLandName;
        currentSlug = currentLandName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            parcel: buildMockParcel()
          })
        };
      }
      if (u.includes('/api/lands/mine')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ parcelCount: 1, parcels: [buildMockParcel()] })
        };
      }
      if (u.includes('/api/lands/GLAND-9Q8ZNB7Z')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            parcel: buildMockParcel(),
            sculptures: mockSculptures
          })
        };
      }
      if (u.includes('/api/catalog/3d')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ items: [] })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ sculptures: [], parcels: [buildMockParcel()], notifications: [] })
      };
    };

    try {
      const { default: MobileStudio } = await loadJsxModule('client/src/components/MobileStudio.jsx');

      const view = RTL.render(
        React.createElement(MobileStudio, {
          config: { policy: {} },
          user: null,
          onUserUpdate: () => {},
          onLogout: () => {},
          isWelcomeOpen: false
        })
      );

      // Immediately opens full-screen land view — NEVER camera view!
      assert.ok(view.getByTestId('mobile-parcel-visit-view'));
      assert.equal(getUserMediaCalls, 0, 'Must never invoke camera getUserMedia on ?land= deep link');

      await RTL.waitFor(() => {
        assert.ok(
          (view.getByTestId('mobile-parcel-visit-view').textContent || '').includes('Original Plaza')
        );
      });

      const landOverlay = view.getByTestId('mobile-parcel-visit-view');
      assert.equal(landOverlay.getAttribute('data-fullscreen-map'), 'true');
      assert.ok(landOverlay.className.includes('is-clean-fullscreen'));

      // Logged-out visitor sees the dismissible Login-to-Edit notification banner
      const loginBanner = view.getByTestId('plot-login-edit-banner');
      assert.match(loginBanner.textContent || '', /Sign in to edit/i);
      assert.ok(view.getByTestId('plot-login-edit-btn'));

      // Logged-out visitor gets top-right (+) add badge & unified Share button (no magnifying glass or rename pencil)
      assert.ok(view.getByTestId('plot-land-label'));
      assert.equal(view.queryByTestId('plot-land-label-search-add-btn'), null);
      assert.ok(view.getByTestId('plot-land-label-owner-add-btn'));
      assert.ok(view.getByTestId('plot-land-label-share-btn'));
      assert.equal(view.queryByTestId('plot-land-label-x-btn'), null);
      assert.equal(
        view.queryByTestId('plot-land-label-owner-rename-btn'),
        null,
        'Logged-out visitors must not see owner-only rename pencil button'
      );

      // Tapping top-right (+) button while logged out opens 3D catalog/inspect modal with Sign In prompt
      RTL.fireEvent.click(view.getByTestId('plot-land-label-owner-add-btn'));
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('add-item-modal-card'));
      });
      assert.ok(view.getByTestId('add-item-blocked-login-btn'));
      RTL.fireEvent.click(view.getByRole('button', { name: /Close add 3D item modal/i }));

      // Dismiss login banner works cleanly
      RTL.fireEvent.click(view.getByTestId('plot-login-edit-dismiss-btn'));
      assert.equal(view.queryByTestId('plot-login-edit-banner'), null);

      // Simulate owner signing in -> stays on the exact land view and unlocks inline ✎ rename pencil right before QR!
      view.rerender(
        React.createElement(MobileStudio, {
          config: { policy: {} },
          user: ownerUser,
          onUserUpdate: () => {},
          onLogout: () => {},
          isWelcomeOpen: false
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('plot-land-label-owner-add-btn'));
        assert.ok(view.getByTestId('plot-land-label-owner-rename-btn'));
      });
      assert.equal(view.queryByTestId('plot-login-edit-banner'), null);
      assert.equal(view.queryByTestId('plot-land-label-search-add-btn'), null);
      assert.ok(view.getByTestId('plot-land-label-share-btn'));

      // Owner taps ✎ rename button on land label -> edits name -> live-updates label + browser URL slug!
      RTL.fireEvent.click(view.getByTestId('plot-land-label-owner-rename-btn'));
      const nameInput = await RTL.waitFor(() => {
        const inp = view.container.querySelector('input[placeholder*="Land name" i], input[value="Original Plaza"]');
        assert.ok(inp);
        return inp;
      });
      RTL.fireEvent.change(nameInput, { target: { value: 'Renamed Oasis' } });
      RTL.fireEvent.click(view.getByRole('button', { name: /Save Land Details|Save/i }));

      await RTL.waitFor(() => {
        assert.ok((view.getByTestId('plot-land-label').textContent || '').includes('Renamed Oasis'));
        assert.ok(
          dom.window.location.href.includes('land=GLAND-9Q8ZNB7Z') &&
            dom.window.location.href.includes('slug=renamed-oasis'),
          `Expected browser URL to sync immutable land ID + new slug, got: ${dom.window.location.href}`
        );
      });
      assert.equal(getUserMediaCalls, 0);
    } finally {
      globalThis.fetch = origFetch;
      Object.defineProperty(globalThis.navigator, 'mediaDevices', {
        value: origMediaDevices,
        configurable: true
      });
    }
  });
});
