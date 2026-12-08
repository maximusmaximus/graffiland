import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('General User Settings Placement (Measurement Units & Show Agent Names in Activity)', () => {
  let dom;
  let RTL;
  let tmpDir;
  let origFetch;

  before(async () => {
    origFetch = globalThis.fetch;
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
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 8);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia = () => ({
      matches: false,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {}
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-user-settings-move-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    globalThis.fetch = origFetch;
    dom?.window?.close();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function loadJsx(relPath) {
    const outFile = path.join(
      tmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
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
            build.onResolve({ filter: /\.css$/ }, (args) => ({ path: args.path, namespace: 'css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'u', namespace: 'url' }));
            build.onLoad({ filter: /.*/, namespace: 'css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'url' }, () => ({ contents: 'export default "";', loader: 'js' }));
          }
        }
      ]
    });
    return import(pathToFileURL(outFile).href);
  }

  test('1. NotificationCenter Settings tab excludes Measurement Units and Show Agent Names in Activity', async () => {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/notifications')) {
        return new Response(
          JSON.stringify({ notifications: [], unreadCount: 0, preferences: { browser_push_enabled: false } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, requests: [], proposals: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const { NotificationProvider, GlobalNotificationBell } = await loadJsx(
      'client/src/components/NotificationCenter.jsx'
    );
    const view = RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'u-1', username: 'bigdog', showAgentNames: false },
          pendingApprovals: [],
          pendingGovernanceProposals: []
        },
        React.createElement(GlobalNotificationBell, { testId: 'settings-bell' })
      )
    );

    RTL.fireEvent.click(view.getByTestId('settings-bell'));
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByTestId('notif-tab-settings'));
    });
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-tab-settings'));

    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByText(/Browser Notifications/i));
    });
    assert.equal(RTL.screen.queryByTestId('measurement-unit-setting'), null);
    assert.equal(RTL.screen.queryByText(/Measurement Units/i), null);
    assert.equal(RTL.screen.queryByTestId('notif-agent-names-setting'), null);
    assert.equal(RTL.screen.queryByTestId('notif-setting-toggle-show-agent-names'), null);
    assert.equal(RTL.screen.queryByText(/Show Agent Names in Activity/i), null);
  });

  test('2. InfoTermsModal Account & Settings tab renders both Measurement Units and Show Agent Names and broadcasts live updates', async () => {
    const patches = [];
    const userUpdates = [];
    const syncedEvents = [];
    const onSync = (ev) => syncedEvents.push(ev.detail);
    globalThis.window.addEventListener('graffiland:profile-settings-updated', onSync);

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/profile') && (opts.method === 'PATCH' || opts.method === 'POST')) {
        const body = JSON.parse(opts.body || '{}');
        patches.push(body);
        return new Response(
          JSON.stringify({
            ok: true,
            user: { id: 'u-1', username: 'bigdog', showAgentNames: Boolean(body.showAgentNames) }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, passkeys: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      const { default: InfoTermsModal } = await loadJsx('client/src/components/InfoTermsModal.jsx');
      const view = RTL.render(
        React.createElement(InfoTermsModal, {
          config: {},
          user: { id: 'u-1', username: 'bigdog', showAgentNames: false },
          initialTab: 'account',
          onUserUpdate: (u) => userUpdates.push(u),
          onClose: () => {}
        })
      );

      assert.ok(view.getByTestId('measurement-unit-setting'), 'Measurement Units must live in Account & Settings');
      assert.ok(view.getByTestId('account-agent-names-setting'), 'Show Agent Names must live in Account & Settings');

      const toggle = view.getByTestId('account-setting-toggle-show-agent-names');
      assert.equal(toggle.getAttribute('aria-checked'), 'false');
      RTL.fireEvent.click(toggle);

      await RTL.waitFor(() => {
        assert.equal(toggle.getAttribute('aria-checked'), 'true');
      });
      assert.deepEqual(patches, [{ showAgentNames: true }]);
      assert.equal(userUpdates.at(-1)?.showAgentNames, true);
      assert.equal(syncedEvents.at(-1)?.showAgentNames, true);
    } finally {
      globalThis.window.removeEventListener('graffiland:profile-settings-updated', onSync);
    }
  });

  test('3. ProfileModal main User Settings keeps both controls and CSS keeps inline AI pill compact (never full-width block)', () => {
    const profileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/ProfileModal.jsx'), 'utf8');
    const cssSrc = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(profileSrc, /data-testid="profile-agent-names-setting"/);
    assert.match(profileSrc, /<MeasurementUnitSetting\s*\/>/);
    assert.match(cssSrc, /\.ar-settings-toggle-copy\s+strong\s+\.profile-ai-pill\.is-inline\s*\{[^}]*display:\s*inline-flex/);
  });
});
