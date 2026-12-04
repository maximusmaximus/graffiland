import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { deleteActivity } from '../shared/activityBuilderService.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function createCanvas2dStub() {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return new Proxy(
    {
      measureText: (t) => ({ width: String(t || '').length * 7 }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) })
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return noop;
      },
      set(target, prop, value) {
        target[prop] = value;
        return true;
      }
    }
  );
}

describe('Activity Deployed Undo & Desktop Topbar Mark-Only Logo + Full-Width Live Bar', () => {
  let dom;
  let RTL;
  let outTmpDir;
  const loadedModules = new Map();

  async function loadJsxModule(relPath) {
    if (loadedModules.has(relPath)) return loadedModules.get(relPath);
    const outFile = path.join(outTmpDir, `${relPath.replace(/[\\/]/g, '_')}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      outfile: outFile,
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
      plugins: [
        {
          name: 'stub-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-css'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onResolve({ filter: /\?url$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-url'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      define: {
        'import.meta.env.VITE_API_URL': JSON.stringify(''),
        'import.meta.env.DEV': 'false',
        'import.meta.env.PROD': 'true'
      }
    });
    const mod = await import(pathToFileURL(outFile).href);
    loadedModules.set(relPath, mod);
    return mod;
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.deploy-undo-topbar-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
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
    dom.window.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {}
    });
    dom.window.HTMLCanvasElement.prototype.getContext = function getContext(type) {
      if (type === '2d') return createCanvas2dStub();
      return null;
    };
    RTL = await import('@testing-library/react');
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    try {
      dom?.window?.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('1. deleteActivity authorizes creator/owner, deletes the activity row + materialized primitives, and server/worker wire DELETE /api/activities/:id', async () => {
    const deletedSql = [];
    const activityRow = {
      id: 'act_signal_1',
      parcel_id: 'GLAND-9Q8ZJF6X',
      title: 'Hidden Signal Hunt',
      created_by_sub: 'user-owner-1',
      definition_json: JSON.stringify({
        title: 'Hidden Signal Hunt',
        materialized: {
          triggers: ['trg_1', 'trg_2'],
          links: ['lnk_1'],
          consensusKeys: ['pkey_1']
        }
      })
    };
    const mockDb = {
      async get(sql, params) {
        if (sql.includes('FROM land_activities') && params?.[0] === 'act_signal_1') {
          return activityRow;
        }
        return null;
      },
      async all() {
        return [];
      },
      async run(sql, params) {
        deletedSql.push({ sql: sql.trim(), params });
      }
    };

    // Unauthenticated rejected
    await assert.rejects(
      () => deleteActivity(mockDb, { activityId: 'act_signal_1', user: null }),
      (err) => err.statusCode === 401
    );

    // Unrelated third-party rejected
    await assert.rejects(
      () =>
        deleteActivity(mockDb, {
          activityId: 'act_signal_1',
          user: { id: 'stranger-99', isAdmin: false }
        }),
      (err) => err.statusCode === 403
    );

    // Creator cleanly undoes deploy + removes all materialized primitives
    const result = await deleteActivity(mockDb, {
      activityId: 'act_signal_1',
      user: { id: 'user-owner-1', isAdmin: false }
    });
    assert.equal(result.ok, true);
    assert.equal(result.deletedActivityId, 'act_signal_1');
    assert.deepEqual(result.removedPrimitives, { triggers: 2, links: 1, consensusKeys: 1 });
    assert.ok(deletedSql.some((d) => d.sql.includes('DELETE FROM land_triggers') && d.params[0] === 'trg_1'));
    assert.ok(deletedSql.some((d) => d.sql.includes('DELETE FROM entity_links') && d.params[0] === 'lnk_1'));
    assert.ok(
      deletedSql.some((d) => d.sql.includes('DELETE FROM physical_key_objects') && d.params[0] === 'pkey_1')
    );
    assert.ok(
      deletedSql.some((d) => d.sql.includes('DELETE FROM land_activities') && d.params[0] === 'act_signal_1')
    );

    // Verify Express server & Cloudflare Worker both wire DELETE /api/activities/:id
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server/index.mjs'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    assert.match(serverSrc, /app\.delete\(\s*['"]\/api\/activities\/:id['"]/);
    assert.match(workerSrc, /activityDetailMatch && request\.method === ['"]DELETE['"]/);
  });

  test('2. ActivityGalleryModal shows an Undo button on the Deployed banner and clicking Undo deletes the deployed activity', async () => {
    const template = {
      templateId: 'hidden-signal-hunt',
      title: 'Hidden Signal Hunt',
      description: 'Find hidden signals on this land.',
      category: 'discovery',
      difficulty: 'simple',
      estimatedMinutes: 5,
      primitivesUsed: ['Triggers', 'Rewards'],
      steps: [{ order: 1, title: 'Find beacon', instruction: 'Tap the beacon' }]
    };
    const deleteCalls = [];
    let liveList = [];

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url || '');
      const method = String(init.method || 'GET').toUpperCase();
      if (u.includes('/api/activities/templates')) {
        return { ok: true, json: async () => ({ templates: [template] }) };
      }
      if (u.includes('/api/lands/GLAND-9Q8ZJF6X/activities') && method === 'POST') {
        const created = { id: 'act_deployed_1', parcelId: 'GLAND-9Q8ZJF6X', title: template.title };
        liveList = [created];
        return { ok: true, json: async () => ({ mode: 'created', activity: created }) };
      }
      if (u.includes('/api/activities/act_deployed_1') && method === 'DELETE') {
        deleteCalls.push(u);
        liveList = [];
        return { ok: true, json: async () => ({ ok: true, deletedActivityId: 'act_deployed_1' }) };
      }
      if (u.includes('/api/activities')) {
        return { ok: true, json: async () => ({ activities: liveList }) };
      }
      return { ok: true, json: async () => ({ ok: true }) };
    };

    try {
      const { default: ActivityGalleryModal } = await loadJsxModule(
        'client/src/components/ActivityGalleryModal.jsx'
      );
      const view = RTL.render(
        React.createElement(ActivityGalleryModal, {
          open: true,
          parcelId: 'GLAND-9Q8ZJF6X',
          user: { id: 'user-owner-1', username: 'owner' },
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('activity-template-card-hidden-signal-hunt'));
      });

      const launchBtn = view.getByRole('button', { name: /Launch/i });
      RTL.fireEvent.click(launchBtn);

      await RTL.waitFor(() => {
        const banner = view.getByTestId('activity-deploy-status-banner');
        assert.ok(
          (banner.textContent || '').includes('Deployed "Hidden Signal Hunt" live on GLAND-9Q8ZJF6X!')
        );
        assert.ok(view.getByTestId('activity-deploy-undo-btn'));
      });

      // Click Undo -> calls DELETE /api/activities/act_deployed_1 and updates banner
      RTL.fireEvent.click(view.getByTestId('activity-deploy-undo-btn'));
      await RTL.waitFor(() => {
        assert.equal(deleteCalls.length, 1);
        const banner = view.getByTestId('activity-deploy-status-banner');
        assert.ok((banner.textContent || '').includes('Undid "Hidden Signal Hunt" on GLAND-9Q8ZJF6X.'));
        assert.equal(view.queryByTestId('activity-deploy-undo-btn'), null);
      });

      view.unmount();
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
    }
  });

  test('3. Desktop topbar renders mark-only spray logo at menu-item height (40px, no text) and expands live activity ticker across remaining width', async () => {
    dom.window.history.replaceState({}, '', '/');
    localStorage.clear();
    localStorage.setItem('graffiland_first_visit_welcome_seen_v1', '1');

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/sculptures')) return { ok: true, json: async () => ({ sculptures: [] }) };
      if (u.includes('/api/parcels')) return { ok: true, json: async () => ({ parcels: [] }) };
      if (u.includes('/api/lands/mine')) return { ok: true, json: async () => ({ parcelCount: 0, parcels: [] }) };
      if (u.includes('/api/marketplace/listings')) return { ok: true, json: async () => ({ listings: [] }) };
      if (u.includes('/api/agents/leaderboard')) return { ok: true, json: async () => ({ aiStewards: [], humanArtists: [] }) };
      return { ok: true, json: async () => ({ ok: true }) };
    };

    try {
      const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
      const view = RTL.render(
        React.createElement(DesktopHub, {
          config: {},
          user: null,
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      const navEl = view.container.querySelector('header.desktop-nav');
      assert.ok(navEl, 'Expected header.desktop-nav');
      const brandEl = navEl.querySelector('.brand');
      assert.ok(brandEl, 'Expected .brand container');

      // Mark-only spray can logo (no SPRAY.LAND wordmark text!) at 40px menu-item height
      const markLogo = brandEl.querySelector('[data-testid="brand-logo-mark"]');
      assert.ok(markLogo, 'Desktop nav must render spray can mark logo without wordmark text');
      assert.equal(brandEl.querySelector('[data-testid="brand-logo-lockup"]'), null);
      assert.equal(brandEl.querySelector('[data-testid="brand-logo-wordmark"]'), null);
      assert.equal((brandEl.textContent || '').trim(), '');
      assert.equal(markLogo.style.height, '40px');
      assert.equal(markLogo.style.width, '40px');

      // Live activity ticker sits directly in the header to fill remaining width
      assert.ok(navEl.querySelector('[data-testid="desktop-live-activity-ticker"]'));

      // Verify CSS aligns logo height, menu buttons height, and full-width ticker flex
      const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
      assert.match(css, /\.desktop-nav\s+\.desktop-nav-brand-mark\s*\{[^}]*height:\s*40px;[^}]*width:\s*40px;/);
      assert.match(css, /\.desktop-nav\s+\.desktop-nav-actions\s*>\s*\.btn\s*\{[^}]*height:\s*40px;/);
      assert.match(css, /\.desktop-activity-ticker\s*\{[^}]*flex:\s*1\s+1\s+0%;[^}]*height:\s*40px;/);

      view.unmount();
    } finally {
      globalThis.fetch = origFetch;
      RTL.cleanup();
    }
  });
});
