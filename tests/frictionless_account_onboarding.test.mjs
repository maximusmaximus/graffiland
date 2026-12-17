import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  checkUsernameAvailability,
  findAvailableUsernameSuggestions,
  updateUserProfile
} from '../shared/profileService.mjs';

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

describe('Frictionless Account Onboarding & Username Availability (Backend + Worker)', () => {
  test('1. checkUsernameAvailability & updateUserProfile return verified-available handle suggestions when taken and allow bio updates before username claim', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(SCHEMA_SQL);
    const db = createSqliteAdapter(sqlite);
    const now = '2026-12-17T19:00:00.000Z';

    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'google:existing-1',
        'marisol1@example.com',
        'Marisol',
        'marisol',
        1,
        '0x1111111111111111111111111111111111111111',
        '{}',
        now,
        now
      );

    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'google:existing-2',
        'marisol2@example.com',
        'Marisol Two',
        'marisol_2',
        2,
        '0x2222222222222222222222222222222222222222',
        '{}',
        now,
        now
      );

    sqlite
      .prepare(
        `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, created_at, last_login_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'google:new-user',
        'newuser@example.com',
        'Creator',
        '',
        3,
        '0x3333333333333333333333333333333333333333',
        '{}',
        now,
        now
      );

    const check = await checkUsernameAvailability(db, {
      username: 'marisol',
      excludeUserId: 'google:new-user'
    });
    assert.equal(check.available, false);
    assert.ok(Array.isArray(check.suggestions) && check.suggestions.length === 3);
    assert.ok(!check.suggestions.includes('marisol'), 'must not suggest the taken handle');
    assert.ok(!check.suggestions.includes('marisol_2'), 'must skip other already-taken candidates');
    assert.ok(check.suggestions.includes('marisol_art'));

    const standalone = await findAvailableUsernameSuggestions(db, 'marisol', { count: 2 });
    assert.equal(standalone.length, 2);
    assert.ok(!standalone.includes('marisol_2'));

    // Conflict on updateUserProfile includes 409 + USERNAME_TAKEN + verified suggestions
    await assert.rejects(
      () =>
        updateUserProfile(db, {
          user: { id: 'google:new-user' },
          username: 'marisol'
        }),
      (err) => {
        assert.equal(err.statusCode, 409);
        assert.equal(err.extra?.code, 'USERNAME_TAKEN');
        assert.ok(Array.isArray(err.extra?.suggestions) && err.extra.suggestions.length >= 2);
        assert.ok(!err.extra.suggestions.includes('marisol_2'));
        return true;
      }
    );

    // User who skipped onboarding can still save bio without being blocked
    const bioOnly = await updateUserProfile(db, {
      user: { id: 'google:new-user' },
      bio: 'Building AR murals!'
    });
    assert.equal(bioOnly.bio, 'Building AR murals!');
    assert.equal(bioOnly.username, '');

    // Claiming one of the suggested handles succeeds immediately
    const claimed = await updateUserProfile(db, {
      user: { id: 'google:new-user' },
      username: check.suggestions[0]
    });
    assert.equal(claimed.username, check.suggestions[0]);
    sqlite.close();
  });

  test('2. Worker /api/auth/google, /api/auth/me, and /api/profile/check-username avoid D1 contention & never map DB busy to 401', () => {
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');

    const googleStart = workerSrc.indexOf("if (pathname === '/api/auth/google' && request.method === 'POST')");
    const meStart = workerSrc.indexOf("if (pathname === '/api/auth/me' && request.method === 'GET')");
    const checkStart = workerSrc.indexOf("if (pathname === '/api/profile/check-username' && request.method === 'GET')");
    const profileMeStart = workerSrc.indexOf("if (pathname === '/api/profile/me' && request.method === 'GET')");

    assert.ok(googleStart > 0 && meStart > googleStart && checkStart > meStart && profileMeStart > checkStart);

    const googleBlock = workerSrc.slice(googleStart, meStart);
    const meBlock = workerSrc.slice(meStart, checkStart);
    const checkBlock = workerSrc.slice(checkStart, profileMeStart);

    // /api/auth/google uses resilient adapter, fails open on 503 guard contention, and surfaces 503 DB_BUSY instead of 401
    assert.match(googleBlock, /createResilientD1Adapter/);
    assert.doesNotMatch(googleBlock, /env\.DB\.prepare\(/, '/api/auth/google must not use raw env.DB.prepare without retry');
    assert.match(googleBlock, /isTransientD1OverloadError\(guardErr\)/);
    assert.match(googleBlock, /workerErrorResponse\(err,\s*'Sign-in briefly busy',\s*503\)/);

    // /api/auth/me wraps getAuthUser in try/catch with workerErrorResponse
    assert.match(meBlock, /workerErrorResponse\(err,\s*'Failed to verify session',\s*503\)/);

    // /api/profile/check-username parses JWT in memory (zero extra D1 queries via getAuthUser)
    assert.match(checkBlock, /verifyJwt\(bearer,\s*cfg\.sessionSecret\)/);
    assert.doesNotMatch(checkBlock, /getAuthUser\(/, '/api/profile/check-username must not hit D1 via getAuthUser');
  });
});

describe('Frictionless Onboarding UI (UsernameOnboardingModal + ProfileModal)', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let UsernameOnboardingModal;
  let ProfileModal;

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
          name: 'stub-assets-onboarding',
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-onboarding-'));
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
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    if (!dom.window.matchMedia) {
      dom.window.matchMedia = () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false
      });
    }

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    UsernameOnboardingModal = await loadJsx('client/src/components/UsernameOnboardingModal.jsx');
    ProfileModal = await loadJsx('client/src/components/ProfileModal.jsx');
  });

  after(() => {
    try {
      cleanup?.();
    } catch {
      // ignore
    }
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
    dom?.window?.close();
  });

  test('3. UsernameOnboardingModal never shows DB busy errors, keeps Save enabled immediately, auto-retries silently, offers 1-click suggestions, and supports Skip for now', async () => {
    let checkCalls = 0;
    let saveCalls = 0;
    let completedUser = null;
    let skippedCount = 0;

    const view = RTL.render(
      React.createElement(UsernameOnboardingModal, {
        user: { id: 'google:marisol', name: 'Creator', username: '', bio: '' },
        checkUsernameFn: async (handle) => {
          checkCalls += 1;
          if (handle === 'marisol' && checkCalls <= 2) {
            const busy = new Error(
              'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.'
            );
            busy.status = 503;
            busy.data = { code: 'DB_BUSY', retryable: true };
            throw busy;
          }
          if (handle === 'marisol') {
            return {
              available: false,
              username: 'marisol',
              reason: '@marisol is already taken. Try another handle.',
              suggestions: ['marisol_2', 'marisol_art', 'marisol_irl']
            };
          }
          return {
            available: true,
            username: handle,
            reason: `@${handle} is available!`,
            suggestions: []
          };
        },
        saveProfileFn: async (payload) => {
          saveCalls += 1;
          if (saveCalls === 1) {
            const busy = new Error('Briefly busy — syncing updates automatically.');
            busy.status = 503;
            busy.data = { code: 'DB_BUSY', retryable: true };
            throw busy;
          }
          return {
            user: {
              id: 'google:marisol',
              username: payload.username,
              bio: payload.bio,
              needsUsernameOnboarding: false
            }
          };
        },
        onComplete: (u) => {
          completedUser = u;
        },
        onSkip: () => {
          skippedCount += 1;
        },
        onLogout: () => {}
      })
    );

    const input = view.getByLabelText('Choose username');
    const saveBtn = view.getByTestId('onboarding-save-username-btn');

    // Generic masked name "Creator" must NOT pre-fill "creator"
    assert.equal(input.value, '');

    // Skip for now lets user jump straight into the app immediately
    const skipBtn = view.getByTestId('onboarding-skip-btn');
    RTL.fireEvent.click(skipBtn);
    assert.equal(skippedCount, 1);

    // Typing "marisol" enables Save IMMEDIATELY — never blocked while checking or during DB busy
    RTL.fireEvent.change(input, { target: { value: 'marisol' } });
    assert.equal(saveBtn.disabled, false);

    // Wait for silent auto-retry to recover after 2 busy failures (and assert ZERO technical DB error text ever shown)
    await RTL.waitFor(
      () => {
        const statusText = view.getByTestId('onboarding-username-status').textContent || '';
        assert.doesNotMatch(statusText, /database|briefly busy|tap retry/i);
        assert.ok(statusText.includes('already taken'), `Expected taken status after retries, got: ${statusText}`);
      },
      { timeout: 3000 }
    );
    assert.ok(checkCalls >= 3, 'Expected silent auto-retry on transient 503 check errors');
    assert.equal(saveBtn.disabled, true);

    // 1-click suggestion chip appears and fills an available handle immediately
    const chip = view.getByTestId('onboarding-suggestion-marisol_art');
    RTL.fireEvent.click(chip);
    assert.equal(input.value, 'marisol_art');
    assert.equal(saveBtn.disabled, false);

    // Clicking Save succeeds even when first save call hits transient 503 DB_BUSY (silent auto-retry)
    await RTL.act(async () => {
      RTL.fireEvent.click(saveBtn);
    });
    await RTL.waitFor(() => {
      assert.equal(completedUser?.username, 'marisol_art');
    });
    assert.equal(saveCalls, 2);
    cleanup();
  });

  test('4. ProfileModal username edit silently retries transient DB busy errors without locking Save', async () => {
    let checkCalls = 0;
    const ownerUser = {
      id: 'google:u-prof',
      username: 'old_handle',
      bio: 'Sculptor',
      profilePublic: true,
      showAgentNames: false,
      showActivitiesMenu: false,
      showGovernanceMenu: false
    };

    const view = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'old_handle',
        user: ownerUser,
        onClose: () => {},
        onUserUpdate: () => {},
        fetchProfileFn: async () => ({
          profile: {
            id: ownerUser.id,
            username: ownerUser.username,
            displayName: '@old_handle',
            bio: ownerUser.bio,
            profilePublic: true,
            walletAddress: '0x4444444444444444444444444444444444444444'
          },
          stats: { landCount: 0, sculptureCount: 0, activeListingCount: 0, actionCount: 0, totalBlocks: 0 },
          lands: [],
          sculptures: [],
          listings: [],
          actions: []
        }),
        checkUsernameFn: async () => {
          checkCalls += 1;
          const busy = new Error(
            'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.'
          );
          busy.status = 503;
          busy.data = { code: 'DB_BUSY', retryable: true };
          throw busy;
        }
      })
    );

    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('profile-edit-btn'));
    });
    RTL.fireEvent.click(view.getByTestId('profile-edit-btn'));

    const input = view.getByLabelText('Username', { exact: true });
    RTL.fireEvent.change(input, { target: { value: 'fresh_handle' } });

    const saveBtn = view.getByTestId('profile-save-btn');
    assert.equal(saveBtn.disabled, false, 'Save Profile must stay enabled while checking/retrying');

    await RTL.waitFor(
      () => {
        const statusText = view.getByTestId('profile-username-status').textContent || '';
        assert.doesNotMatch(statusText, /database|briefly busy|tap retry/i);
        assert.ok(statusText.includes('Ready to save @fresh_handle'), `Got: ${statusText}`);
      },
      { timeout: 3000 }
    );
    assert.ok(checkCalls >= 4, 'Expected silent retries before settling to calm ready state');
    assert.equal(saveBtn.disabled, false, 'Save Profile must stay enabled after transient check failures');
    cleanup();
  });
});
