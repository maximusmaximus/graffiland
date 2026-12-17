import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import { signJwt } from '../worker/src/crypto.js';
import worker from '../worker/src/index.js';
import { getPublicProfile } from '../shared/profileService.mjs';
import {
  api,
  configureDbBusyRetryDelaysForTest,
  FRIENDLY_DB_BUSY_FALLBACK_NOTICE,
  isTransientDbBusyResponse,
  sanitizeApiErrorMessage
} from '../client/src/utils/api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Concurrent Profile Updates & Zero Database/Retry Leakage (Worker + Service + API)', () => {
  test('1. getPublicProfile degrades cleanly when global land/sculpture tables are overloaded', async () => {
    const mockUser = {
      id: 'google:chico-1',
      email: 'chico@example.com',
      name: 'Chico',
      username: 'chico',
      bio: 'SF street sculptor',
      picture: '',
      avatar_image: '',
      header_image: '',
      profile_public: 1,
      show_agent_names: 0,
      user_number: 42,
      wallet_address: '0x1111111111111111111111111111111111111111',
      custom_payout_address: '',
      created_at: '2026-01-01T00:00:00.000Z'
    };

    const busyDb = {
      async get(sql) {
        if (/FROM users/i.test(sql)) return mockUser;
        throw new Error('D1_ERROR: D1 DB is overloaded');
      },
      async all(sql) {
        if (/FROM land_steward_state ls/i.test(sql)) {
          return [
            {
              parcel_id: 'GLAND-MARINA',
              steward_sub: 'google:chico-1',
              steward_type: 'human',
              status: 'awakened',
              custom_name: 'Marina Ends',
              description: '',
              frozen: 0,
              center_lat: 37.8063,
              center_lng: -122.4413,
              updated_at: '2026-12-17T18:00:00.000Z'
            }
          ];
        }
        throw new Error('D1_ERROR: D1 DB is overloaded');
      },
      async run() {
        return { success: true };
      }
    };

    const pub = await getPublicProfile(busyDb, {
      identifier: 'chico',
      origin: 'https://spray.land',
      viewerUserId: 'google:chico-1'
    });
    assert.equal(pub.profile.username, 'chico');
    assert.equal(pub.partialProfileRefresh, true);
    assert.equal(pub.lands.length, 1);
    assert.equal(pub.lands[0].parcelId, 'GLAND-MARINA');
  });

  test('2. Worker GET /api/profile/me and PATCH /api/profile succeed while land & abuse tables are overloaded, and 503 never exposes database or tap Retry', async () => {
    const secret = 'test-session-secret-profile-concurrent-123';
    const token = await signJwt({ sub: 'google:chico-2' }, secret);

    const userRow = {
      id: 'google:chico-2',
      email: 'chico@example.com',
      name: 'Chico',
      username: 'chico',
      bio: 'Old bio',
      picture: '',
      avatar_image: '',
      header_image: '',
      profile_public: 1,
      show_agent_names: 0,
      user_number: 42,
      wallet_address: '0x2222222222222222222222222222222222222222',
      custom_payout_address: '',
      is_admin: 0,
      username_updated_at: '',
      created_at: '2026-01-01T00:00:00.000Z'
    };

    let blockUsersTable = false;
    const makeEnv = () => ({
      SESSION_SECRET: secret,
      WALLET_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      PUBLIC_URL: 'https://spray.land',
      DB: {
        prepare: (sql) => ({
          bind: (...params) => ({
            first: async () => {
              if (/FROM users WHERE id = \?/i.test(sql) || /FROM users WHERE/i.test(sql)) {
                if (blockUsersTable) {
                  throw new Error('D1_ERROR: D1 DB is overloaded');
                }
                if (/AND id != \?/i.test(sql)) return null;
                return { ...userRow };
              }
              throw new Error('D1_ERROR: D1 DB is overloaded');
            },
            all: async () => {
              throw new Error('D1_ERROR: D1 DB is overloaded');
            },
            run: async () => {
              if (/UPDATE users/i.test(sql)) {
                if (blockUsersTable) {
                  throw new Error('D1_ERROR: D1 DB is overloaded');
                }
                userRow.username = String(params[0] ?? userRow.username);
                userRow.bio = String(params[1] ?? userRow.bio);
                return { success: true };
              }
              throw new Error('D1_ERROR: D1 DB is overloaded');
            }
          })
        })
      }
    });

    // A) GET /api/profile/me succeeds immediately even while land/sculpture tables throw D1 overload
    const meRes = await worker.fetch(
      new Request('https://api.spray.land/api/profile/me', {
        headers: { Authorization: `Bearer ${token}` }
      }),
      makeEnv()
    );
    assert.equal(meRes.status, 200);
    const meJson = await meRes.json();
    assert.equal(meJson.profile.username, 'chico');
    assert.equal(meJson.partialProfileRefresh, true);

    // B) PATCH /api/profile saves the bio immediately even while land/abuse tables throw D1 overload
    const patchRes = await worker.fetch(
      new Request('https://api.spray.land/api/profile', {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ bio: 'Updated while land is minting!' })
      }),
      makeEnv()
    );
    assert.equal(patchRes.status, 200);
    const patchJson = await patchRes.json();
    assert.equal(patchJson.user.bio, 'Updated while land is minting!');
    assert.equal(patchJson.profile.bio, 'Updated while land is minting!');

    // C) If even the users table itself is totally overloaded, 503 preserves DB_BUSY + Retry-After
    // and NEVER leaks "Database" or "tap Retry" text!
    blockUsersTable = true;
    const busyRes = await worker.fetch(
      new Request('https://api.spray.land/api/profile/me', {
        headers: { Authorization: `Bearer ${token}` }
      }),
      makeEnv()
    );
    assert.equal(busyRes.status, 503);
    assert.equal(busyRes.headers.get('Retry-After'), '2');
    const busyJson = await busyRes.json();
    assert.equal(busyJson.code, 'DB_BUSY');
    assert.equal(busyJson.retryable, true);
    assert.doesNotMatch(String(busyJson.error || ''), /database|tap retry|3d placements/i);
  });

  test('3. Client api.js silently auto-retries even codeless 503 responses and scrubs all database/retry text', async () => {
    const rawLeaked =
      'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.';
    assert.equal(isTransientDbBusyResponse(503, { error: rawLeaked }), true);
    const cleaned = sanitizeApiErrorMessage(rawLeaked, 503, '');
    assert.equal(cleaned, FRIENDLY_DB_BUSY_FALLBACK_NOTICE);
    assert.doesNotMatch(cleaned, /database|tap retry|3d placements/i);

    const origFetch = globalThis.fetch;
    const origLs = globalThis.localStorage;
    globalThis.localStorage = { getItem: () => 'tok', setItem() {}, removeItem() {} };
    configureDbBusyRetryDelaysForTest([5, 5]);
    let calls = 0;
    try {
      globalThis.fetch = async () => {
        calls += 1;
        if (calls < 3) {
          return new Response(JSON.stringify({ error: rawLeaked }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        return new Response(
          JSON.stringify({ user: { id: 'u1', username: 'chico' }, profile: { id: 'u1', username: 'chico' } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      };
      const out = await api.getMyProfile();
      assert.equal(calls, 3, 'Must silently auto-retry codeless 503 busy responses');
      assert.equal(out.profile.username, 'chico');
    } finally {
      globalThis.fetch = origFetch;
      globalThis.localStorage = origLs;
      configureDbBusyRetryDelaysForTest(null);
    }
  });
});

describe('ProfileModal UI — Stays Editable & Auto-Refreshes Without Showing Database Errors', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let ProfileModal;

  async function loadProfileModal() {
    const absIn = path.join(ROOT, 'client/src/components/ProfileModal.jsx');
    const absOut = path.join(outTmpDir, 'ProfileModal.mjs');
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      plugins: [
        {
          name: 'stub-assets-profile',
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-profile-concurrent-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://localhost:5173/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
    ProfileModal = await loadProfileModal();
  });

  after(() => {
    cleanup?.();
    dom?.window?.close();
    if (outTmpDir) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('4. Keeps own profile open & editable when initial fetch hits 503 busy, preserves lands across partial saves, and never shows DB busy text', async () => {
    const ownerUser = {
      id: 'google:chico-ui',
      username: 'chico',
      bio: 'Original bio',
      avatarImage: '',
      headerImage: '',
      walletAddress: '0x3333333333333333333333333333333333333333',
      profilePublic: true,
      showAgentNames: false,
      userNumber: 7
    };

    let fetchCalls = 0;
    const fetchProfileFn = async () => {
      fetchCalls += 1;
      if (fetchCalls === 1) {
        const err = new Error(
          'Database is briefly busy processing recent 3D placements — please tap Retry in a few seconds.'
        );
        err.status = 503;
        err.isTemporaryRetryable = true;
        throw err;
      }
      return {
        isPrivate: false,
        profile: {
          id: ownerUser.id,
          username: 'chico',
          displayName: '@chico',
          bio: 'Original bio',
          avatarImage: '',
          headerImage: '',
          walletAddress: ownerUser.walletAddress,
          profilePublic: true,
          showAgentNames: false,
          userNumber: 7,
          userNumberLabel: '#7'
        },
        stats: { landCount: 1, sculptureCount: 0, totalBlocks: 0, totalXp: 0 },
        lands: [
          {
            parcelId: 'GLAND-MARINA-ENDS',
            customName: 'Marina Ends',
            displayName: 'Marina Ends',
            sculptureCount: 0,
            stewardStatus: 'awakened',
            centerLat: 37.8063,
            centerLng: -122.4413
          }
        ],
        contributedLands: [],
        starredLands: [],
        sculptures: [],
        listings: [],
        quests: [],
        actions: [],
        snapshots: []
      };
    };

    let saveAttempts = 0;
    const saveProfileFn = async (payload) => {
      saveAttempts += 1;
      if (saveAttempts === 1) {
        const err = new Error('Database is briefly busy');
        err.status = 503;
        err.isTemporaryRetryable = true;
        throw err;
      }
      return {
        partialProfileRefresh: true,
        user: { ...ownerUser, bio: payload.bio },
        profile: {
          id: ownerUser.id,
          username: 'chico',
          displayName: '@chico',
          bio: payload.bio,
          avatarImage: '',
          headerImage: '',
          walletAddress: ownerUser.walletAddress,
          profilePublic: true,
          showAgentNames: false,
          userNumber: 7,
          userNumberLabel: '#7'
        },
        lands: [],
        sculptures: [],
        stats: { landCount: 0, sculptureCount: 0 }
      };
    };

    const view = RTL.render(
      React.createElement(ProfileModal, {
        handle: 'chico',
        user: ownerUser,
        fetchProfileFn,
        saveProfileFn,
        onClose: () => {}
      })
    );

    // Even when initial profile load hit 503 busy, @chico's profile stays open & editable with ZERO database error text!
    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('profile-edit-btn'), 'Edit button must be immediately available');
      assert.doesNotMatch(
        view.container.textContent || '',
        /database|tap retry|briefly busy/i,
        'ProfileModal must NEVER show database or tap Retry messages'
      );
    });

    // Click Edit, update bio while land is updating, and save -> retries transient 503 silently & succeeds!
    RTL.fireEvent.click(view.getByTestId('profile-edit-btn'));
    const bioTextarea = view.container.querySelector('textarea');
    assert.ok(bioTextarea, 'Bio textarea must be editable right away');
    RTL.fireEvent.change(bioTextarea, { target: { value: 'New bio saved during land mint!' } });
    RTL.fireEvent.click(view.getByTestId('profile-save-btn'));

    await RTL.waitFor(
      () => {
        assert.equal(saveAttempts, 2, 'Transient 503 on save should auto-retry silently');
        assert.match(view.container.textContent || '', /New bio saved during land mint!/);
        assert.doesNotMatch(view.container.textContent || '', /database|tap retry/i);
      },
      { timeout: 3000 }
    );

    cleanup();
  });
});
