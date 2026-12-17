import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { getPublicProfile, updateUserProfile } from '../shared/profileService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCHEMA_SQL = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');

function createSqliteAdapter(sqlite) {
  return {
    get: async (sql, params = []) => sqlite.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqlite.prepare(sql).all(...params),
    run: async (sql, params = []) => sqlite.prepare(sql).run(...params)
  };
}

describe('Per-User Key Menu Toggles for Activities & Governance (Schema + DB + Service)', () => {
  test('1. Schema, migration 0033, server/db.mjs, and cd-canary.yml define show_activities_menu & show_governance_menu defaulting to 0', () => {
    const migSql = fs.readFileSync(
      path.join(ROOT, 'worker/migrations/0033_user_menu_prefs.sql'),
      'utf8'
    );
    const serverDbSrc = fs.readFileSync(path.join(ROOT, 'server/db.mjs'), 'utf8');
    const cdSrc = fs.readFileSync(path.join(ROOT, '.github/workflows/cd-canary.yml'), 'utf8');

    assert.match(SCHEMA_SQL, /show_activities_menu INTEGER NOT NULL DEFAULT 0/);
    assert.match(SCHEMA_SQL, /show_governance_menu INTEGER NOT NULL DEFAULT 0/);
    assert.match(migSql, /ALTER TABLE users ADD COLUMN show_activities_menu INTEGER NOT NULL DEFAULT 0/i);
    assert.match(migSql, /ALTER TABLE users ADD COLUMN show_governance_menu INTEGER NOT NULL DEFAULT 0/i);
    assert.match(serverDbSrc, /ALTER TABLE users ADD COLUMN show_activities_menu INTEGER NOT NULL DEFAULT 0/i);
    assert.match(serverDbSrc, /ALTER TABLE users ADD COLUMN show_governance_menu INTEGER NOT NULL DEFAULT 0/i);
    assert.match(cdSrc, /ALTER TABLE users ADD COLUMN show_activities_menu INTEGER NOT NULL DEFAULT 0/i);
    assert.match(cdSrc, /ALTER TABLE users ADD COLUMN show_governance_menu INTEGER NOT NULL DEFAULT 0/i);
  });

  test('2. updateUserProfile and getPublicProfile persist Activities & Governance menu preferences independently per user', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(SCHEMA_SQL);
    const db = createSqliteAdapter(sqlite);
    const now = '2026-12-17T18:00:00.000Z';

    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, show_agent_names, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
      )
      .run('google:user-a', 'a@example.com', 'User A', 'usera', 1, '0x1111111111111111111111111111111111111111', '{}', now, now);

    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, show_agent_names, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`
      )
      .run('google:user-b', 'b@example.com', 'User B', 'userb', 2, '0x2222222222222222222222222222222222222222', '{}', now, now);

    // Defaults: both hidden (false)
    const defA = await getPublicProfile(db, { identifier: 'usera', viewerUserId: 'google:user-a' });
    const defB = await getPublicProfile(db, { identifier: 'userb', viewerUserId: 'google:user-b' });
    assert.equal(defA.profile.showActivitiesMenu, false);
    assert.equal(defA.profile.showGovernanceMenu, false);
    assert.equal(defB.profile.showActivitiesMenu, false);
    assert.equal(defB.profile.showGovernanceMenu, false);

    // User A enables Activities only; User B enables Governance only
    const updA = await updateUserProfile(db, {
      user: { id: 'google:user-a' },
      showActivitiesMenu: true
    });
    const updB = await updateUserProfile(db, {
      user: { id: 'google:user-b' },
      showGovernanceMenu: true
    });
    assert.equal(Number(updA.show_activities_menu), 1);
    assert.equal(Number(updA.show_governance_menu), 0);
    assert.equal(Number(updB.show_activities_menu), 0);
    assert.equal(Number(updB.show_governance_menu), 1);

    const profA = await getPublicProfile(db, { identifier: 'usera', viewerUserId: 'google:user-a' });
    const profB = await getPublicProfile(db, { identifier: 'userb', viewerUserId: 'google:user-b' });
    assert.equal(profA.profile.showActivitiesMenu, true);
    assert.equal(profA.profile.showGovernanceMenu, false);
    assert.equal(profB.profile.showActivitiesMenu, false);
    assert.equal(profB.profile.showGovernanceMenu, true);

    sqlite.close();
  });
});

describe('Key Menu Visibility & Settings Toggles UI (DesktopHub + ProfileModal + InfoTermsModal + StudioHudTopBar)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let DesktopHub;
  let ProfileModal;
  let InfoTermsModal;
  let StudioHudTopBar;

  async function loadJsx(relPath) {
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
          name: 'stub-assets-menu-toggles',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 's.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 's.url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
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
    return (await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`)).default;
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-menu-toggles-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    Object.defineProperty(dom.window, 'innerWidth', { value: 1280, writable: true, configurable: true });
    Object.defineProperty(dom.window, 'innerHeight', { value: 800, writable: true, configurable: true });
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    DesktopHub = await loadJsx('client/src/components/DesktopHub.jsx');
    ProfileModal = await loadJsx('client/src/components/ProfileModal.jsx');
    InfoTermsModal = await loadJsx('client/src/components/InfoTermsModal.jsx');
    StudioHudTopBar = await loadJsx('client/src/components/studio/StudioHudTopBar.jsx');
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('3. DesktopHub hides Activities & Governance in the key menu by default and shows them immediately when toggled ON', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ parcels: [], sculptures: [], items: [], notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    try {
      const baseUser = {
        id: 'google:u-menu',
        username: 'chico',
        showActivitiesMenu: false,
        showGovernanceMenu: false
      };

      const view = RTL.render(
        React.createElement(DesktopHub, {
          user: baseUser,
          config: {},
          onUserUpdate: () => {},
          onLogout: () => {}
        })
      );

      // Default: BOTH Activities and Governance are hidden from the key menu
      assert.equal(view.queryByTestId('desktop-activities-btn'), null);
      assert.equal(view.queryByTestId('desktop-governance-btn'), null);

      // Simulate user turning Activities ON via Settings event -> appears immediately; Governance stays hidden
      RTL.act(() => {
        dom.window.dispatchEvent(
          new dom.window.CustomEvent('graffiland:profile-settings-updated', {
            detail: { showActivitiesMenu: true }
          })
        );
      });
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('desktop-activities-btn'));
        assert.equal(view.queryByTestId('desktop-governance-btn'), null);
      });

      // Simulate user turning Governance ON -> both visible
      RTL.act(() => {
        dom.window.dispatchEvent(
          new dom.window.CustomEvent('graffiland:profile-settings-updated', {
            detail: { showGovernanceMenu: true }
          })
        );
      });
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('desktop-activities-btn'));
        assert.ok(view.getByTestId('desktop-governance-btn'));
      });

      // Turn both back OFF -> hidden again
      RTL.act(() => {
        dom.window.dispatchEvent(
          new dom.window.CustomEvent('graffiland:profile-settings-updated', {
            detail: { showActivitiesMenu: false, showGovernanceMenu: false }
          })
        );
      });
      await RTL.waitFor(() => {
        assert.equal(view.queryByTestId('desktop-activities-btn'), null);
        assert.equal(view.queryByTestId('desktop-governance-btn'), null);
      });
      cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('4. ProfileModal User Settings & InfoTermsModal Account Settings expose Activities & Governance toggles and persist per-user updates', async () => {
    const ownerUser = {
      id: 'google:u-settings',
      username: 'chico',
      bio: '',
      profilePublic: true,
      showAgentNames: false,
      showActivitiesMenu: false,
      showGovernanceMenu: false,
      walletAddress: '0x4444444444444444444444444444444444444444'
    };

    const savedPayloads = [];
    const fetchProfileFn = async () => ({
      isPrivate: false,
      profile: {
        ...ownerUser,
        displayName: '@chico',
        userNumber: 9,
        userNumberLabel: '#9'
      },
      stats: { landCount: 0, sculptureCount: 0, totalBlocks: 0, totalXp: 0 },
      lands: [],
      contributedLands: [],
      starredLands: [],
      sculptures: [],
      listings: [],
      quests: [],
      actions: [],
      snapshots: []
    });
    const saveProfileFn = async (payload) => {
      savedPayloads.push(payload);
      Object.assign(ownerUser, payload);
      return {
        user: { ...ownerUser },
        profile: { ...ownerUser, displayName: '@chico', userNumber: 9, userNumberLabel: '#9' }
      };
    };

    const profView = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'chico',
        user: ownerUser,
        fetchProfileFn,
        saveProfileFn,
        onClose: () => {}
      })
    );

    await RTL.waitFor(() => {
      assert.ok(profView.getByTestId('profile-settings-gear-btn'));
    });
    RTL.fireEvent.click(profView.getByTestId('profile-settings-gear-btn'));

    const actToggle = profView.getByTestId('setting-toggle-show-activities-menu');
    const govToggle = profView.getByTestId('setting-toggle-show-governance-menu');
    assert.equal(actToggle.getAttribute('aria-checked'), 'false');
    assert.equal(govToggle.getAttribute('aria-checked'), 'false');

    RTL.fireEvent.click(actToggle);
    await RTL.waitFor(() => {
      assert.equal(actToggle.getAttribute('aria-checked'), 'true');
    });
    RTL.fireEvent.click(govToggle);
    await RTL.waitFor(() => {
      assert.equal(govToggle.getAttribute('aria-checked'), 'true');
    });
    assert.deepEqual(savedPayloads, [
      { showActivitiesMenu: true },
      { showGovernanceMenu: true }
    ]);
    cleanup();

    // InfoTermsModal Account/Settings tab also exposes both toggles cleanly
    const origFetch = globalThis.fetch;
    const patches = [];
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('/api/profile') && opts?.method === 'PATCH') {
        const body = JSON.parse(String(opts.body || '{}'));
        patches.push(body);
        Object.assign(ownerUser, body);
        return new Response(JSON.stringify({ user: { ...ownerUser } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      const infoView = RTL.render(
        React.createElement(InfoTermsModal, {
          open: true,
          initialTab: 'account',
          user: { ...ownerUser },
          onClose: () => {}
        })
      );
      const acctAct = infoView.getByTestId('account-setting-toggle-show-activities-menu');
      const acctGov = infoView.getByTestId('account-setting-toggle-show-governance-menu');
      assert.equal(acctAct.getAttribute('aria-checked'), 'true');
      assert.equal(acctGov.getAttribute('aria-checked'), 'true');

      RTL.fireEvent.click(acctAct);
      await RTL.waitFor(() => {
        assert.deepEqual(patches, [{ showActivitiesMenu: false }]);
      });
      cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }

    // StudioHudTopBar hides both mobile buttons when omitted (default) and shows each when provided
    const mobHidden = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-1', username: 'chico' },
        mode: 'draw',
        dockOpen: false,
        voxels: [],
        originStatus: { originBlocked: false },
        sceneScan: { optimal: true },
        onOpenActivities: null,
        onOpenGovernance: null
      })
    );
    assert.equal(mobHidden.queryByTestId('mobile-activities-btn'), null);
    assert.equal(mobHidden.queryByTestId('mobile-governance-btn'), null);
    cleanup();

    let actClicked = 0;
    let govClicked = 0;
    const mobShown = RTL.render(
      React.createElement(StudioHudTopBar, {
        user: { id: 'u-1', username: 'chico' },
        mode: 'draw',
        dockOpen: false,
        voxels: [],
        originStatus: { originBlocked: false },
        sceneScan: { optimal: true },
        onOpenActivities: () => {
          actClicked += 1;
        },
        onOpenGovernance: () => {
          govClicked += 1;
        }
      })
    );
    RTL.fireEvent.click(mobShown.getByTestId('mobile-activities-btn'));
    RTL.fireEvent.click(mobShown.getByTestId('mobile-governance-btn'));
    assert.equal(actClicked, 1);
    assert.equal(govClicked, 1);
    cleanup();
  });
});
