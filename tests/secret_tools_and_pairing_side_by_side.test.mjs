import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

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

describe('Profile Secret Tools (Large Live 3D Drawing View) & Side-by-Side Simple Pairing View', () => {
  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.secret-tools-pairing-test-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.KeyboardEvent = dom.window.KeyboardEvent;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.CustomEvent = dom.window.CustomEvent;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        platform: 'Win32',
        maxTouchPoints: 0,
        vibrate: () => true,
        clipboard: { writeText: async () => {} }
      }
    });
    Object.defineProperty(dom.window, 'innerWidth', {
      value: 1280,
      writable: true,
      configurable: true
    });
    Object.defineProperty(dom.window, 'innerHeight', {
      value: 800,
      writable: true,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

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

  test('1. User Profile shows Secret Tools at bottom with Experimental Feature label, explanation, and click-to-fullscreen viewport mode (owner only)', async () => {
    const { default: ProfileModal } = await loadJsxModule('client/src/components/ProfileModal.jsx');
    const ownerUser = {
      id: 'google:secret-owner',
      username: 'secret_artist',
      walletAddress: '0x1111111111111111111111111111111111111111'
    };
    const mockProfile = {
      profile: {
        id: ownerUser.id,
        username: ownerUser.username,
        walletAddress: ownerUser.walletAddress,
        bio: 'Testing secret tools',
        isOwner: true,
        joinedAt: '2026-01-01T00:00:00Z'
      },
      lands: [],
      sculptures: [],
      listings: [],
      actions: [],
      snapshots: []
    };

    let closedCount = 0;
    const view = RTL.render(
      React.createElement(ProfileModal, {
        handle: ownerUser.username,
        user: ownerUser,
        config: { policy: {} },
        onClose: () => {
          closedCount += 1;
        },
        fetchProfileFn: async () => mockProfile
      })
    );

    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('profile-secret-tools'));
    });

    const secretSection = view.getByTestId('profile-secret-tools');
    const modalBody = view.container.querySelector('.profile-modal-body');
    assert.ok(modalBody, 'Expected profile modal body');
    assert.equal(
      modalBody.lastElementChild,
      secretSection,
      'Secret Tools must sit at the very bottom of the user profile'
    );
    assert.match(secretSection.textContent || '', /Secret Tools/i);
    assert.match(
      view.getByTestId('secret-tools-experimental-badge').textContent || '',
      /Experimental Feature/i
    );
    assert.match(secretSection.textContent || '', /Large Live 3D Drawing View/i);

    const desc = view.getByTestId('secret-tools-live-view-desc');
    assert.match(desc.textContent || '', /phone/i);
    assert.match(desc.textContent || '', /full screen/i);

    // Click the live 3D drawing view -> expands to full screen across viewport
    assert.equal(dom.window.document.querySelector('[data-testid="secret-tools-live-view-fullscreen"]'), null);
    RTL.fireEvent.click(view.getByTestId('secret-tools-live-view-trigger'));

    await RTL.waitFor(() => {
      assert.ok(dom.window.document.querySelector('[data-testid="secret-tools-live-view-fullscreen"]'));
    });
    const fullscreenEl = dom.window.document.querySelector(
      '[data-testid="secret-tools-live-view-fullscreen"]'
    );
    assert.equal(fullscreenEl.getAttribute('role'), 'dialog');
    assert.match(fullscreenEl.textContent || '', /Large Live 3D Drawing View/i);
    assert.match(fullscreenEl.textContent || '', /Experimental/i);

    // Clicking Exit Full Screen closes the viewport overlay without closing ProfileModal
    const exitBtn = dom.window.document.querySelector(
      '[data-testid="secret-tools-live-view-exit-btn"]'
    );
    assert.ok(exitBtn);
    RTL.fireEvent.click(exitBtn);
    await RTL.waitFor(() => {
      assert.equal(
        dom.window.document.querySelector('[data-testid="secret-tools-live-view-fullscreen"]'),
        null
      );
    });
    assert.equal(closedCount, 0, 'Exiting fullscreen must not close the profile modal');

    // Opening via Full Screen button and pressing Escape exits cleanly
    RTL.fireEvent.click(view.getByTestId('secret-tools-live-view-fullscreen-btn'));
    await RTL.waitFor(() => {
      assert.ok(dom.window.document.querySelector('[data-testid="secret-tools-live-view-fullscreen"]'));
    });
    RTL.fireEvent.keyDown(dom.window, { key: 'Escape' });
    await RTL.waitFor(() => {
      assert.equal(
        dom.window.document.querySelector('[data-testid="secret-tools-live-view-fullscreen"]'),
        null
      );
    });
    RTL.cleanup();

    // Another user viewing this profile must NOT see Secret Tools
    const otherView = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'other_creator',
        user: ownerUser,
        config: { policy: {} },
        onClose: () => {},
        fetchProfileFn: async () => ({
          ...mockProfile,
          profile: {
            ...mockProfile.profile,
            id: 'google:someone-else',
            username: 'other_creator',
            isOwner: false
          }
        })
      })
    );
    await RTL.waitFor(() => {
      assert.ok(otherView.getByTestId('profile-handle'));
    });
    assert.equal(
      otherView.queryByTestId('profile-secret-tools'),
      null,
      'Secret Tools must only appear on the signed-in owner profile'
    );
  });

  test('2. Pairing modal places Phone Pairing & Agent Pairing (MCP) side-by-side with simple top descriptions, removes "Optional Setup", and omits Large Live 3D Drawing View', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const u = String(url || '');
      if (u.includes('/api/sculptures')) {
        return { ok: true, status: 200, json: async () => ({ sculptures: [] }) };
      }
      if (u.includes('/api/parcels')) {
        return { ok: true, status: 200, json: async () => ({ parcels: [] }) };
      }
      if (u.includes('/api/my-lands')) {
        return { ok: true, status: 200, json: async () => ({ parcelCount: 0, parcels: [], mintStatus: null }) };
      }
      if (u.includes('/api/mcp/pairings')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ mcpActive: false, activePairing: null, pairings: [] })
        };
      }
      if (u.includes('/api/snapshots/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ snapshotStatus: { eligible: true, readySnapshotCount: 0 } })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };

    try {
      const { default: DesktopHub } = await loadJsxModule('client/src/components/DesktopHub.jsx');
      const view = RTL.render(
        React.createElement(DesktopHub, {
          config: { policy: {} },
          user: {
            id: 'u-pair-1',
            username: 'pair_tester',
            walletAddress: '0x1111111111111111111111111111111111111111'
          },
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('nav-pair-phone-btn'));
      });
      RTL.fireEvent.click(view.getByTestId('nav-pair-phone-btn'));

      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('pair-phone-modal'));
        assert.ok(view.getByTestId('pair-two-col-grid'));
      });

      const modal = view.getByTestId('pair-phone-modal');
      const grid = view.getByTestId('pair-two-col-grid');
      const phoneCol = view.getByTestId('pair-phone-column');
      const agentCol = view.getByTestId('pair-agent-accordion');

      assert.equal(phoneCol.parentElement, grid, 'Phone Pairing column must be direct child of side-by-side grid');
      assert.equal(agentCol.parentElement, grid, 'Agent Pairing column must be direct child of side-by-side grid');

      // Clear simple descriptions at the top of both columns
      const phoneDesc = view.getByTestId('pair-phone-col-desc');
      const agentDesc = view.getByTestId('pair-agent-col-desc');
      assert.ok((phoneDesc.textContent || '').trim().length > 15);
      assert.ok((agentDesc.textContent || '').trim().length > 15);
      assert.match(phoneDesc.textContent || '', /phone/i);
      assert.match(agentDesc.textContent || '', /AI agent/i);

      // Both codes present side-by-side
      assert.ok(view.getByTestId('pair-phone-code-value'));
      assert.ok(view.getByTestId('pair-agent-code-value'));
      assert.ok(view.getByTestId('pair-agent-structured-steps'));
      assert.equal(
        view.getByTestId('pair-agent-reveal-toggle').getAttribute('aria-expanded'),
        'true'
      );

      // "Optional Setup" must be completely removed from the MCP view
      const modalText = modal.textContent || '';
      assert.equal(
        /optional setup/i.test(modalText),
        false,
        '"Optional Setup" must be removed from the MCP pairing view'
      );

      // Large Live 3D Drawing View must no longer live inside the Pairing modal
      assert.equal(
        /Large Live 3D Drawing View/i.test(modalText),
        false,
        'Large Live 3D Drawing View must be moved out of the Pairing modal into Profile Secret Tools'
      );

      // CSS layout rules verify true 2-column side-by-side grid and 100vw x 100dvh fullscreen viewport
      const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
      assert.match(
        css,
        /\.pair-two-col-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/s,
        'Pairing modal must render Phone and Agent columns side-by-side in a 2-column CSS grid'
      );
      assert.match(
        css,
        /\.secret-tools-fullscreen-backdrop\s*\{[^}]*position:\s*fixed;[^}]*inset:\s*0;[^}]*width:\s*100vw;[^}]*height:\s*100dvh;/s,
        'Secret Tools full-screen live 3D view must cover the full viewport (100vw x 100dvh)'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
