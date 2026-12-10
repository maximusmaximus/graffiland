import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
import React from 'react';
import {
  listPublicStarredLandsByHandle,
  listUserStarredLands,
  replaceUserStarredLands,
  starUserLand,
  unstarUserLand,
  updateUserStarredLand
} from '../shared/starredLandsService.mjs';
import { getPublicProfile } from '../shared/profileService.mjs';
import { MCP_TOOLS } from '../shared/mcp/toolSchemas.mjs';
import { handleMcpJsonRpc } from '../shared/mcpService.mjs';
import { isReadOnlyMcpToolName } from '../shared/landOgImage.mjs';
import { generateRobustPairingCode } from '../shared/landSignatureMessage.mjs';
import {
  buildNearbyLandNotificationPayload,
  buildNearbyLandNotificationTag,
  claimNearbyLandNotificationSlot,
  collectHudVisibleParcelIds,
  evaluateNearbyNotificationEligibility,
  filterHudVisibleNearbyNotifications,
  NEARBY_LAND_COOLDOWN_MS,
  NEARBY_LAND_DISMISS_COOLDOWN_MS,
  NEARBY_LAND_HUD_SEEN_SUPPRESS_MS,
  pickNearbyLandForNotification,
  recordNearbyLandDismissed,
  VIEW_STALE_MS
} from '../client/src/utils/nearbyLandNotifications.js';

const ROOT = process.cwd();

function createSchemaTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
  sqlite.exec(schemaSql);

  const adapter = {
    async get(sql, params = []) {
      const row = sqlite.prepare(sql).get(...params);
      return row ?? null;
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqlite.prepare(sql).run(...params);
    },
    close() {
      sqlite.close();
    }
  };
  return adapter;
}

async function seedUsersAndLands(db) {
  const nowIso = '2026-12-10T20:00:00.000Z';
  await db.run(
    `INSERT INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, 1, ?, '{}', ?, ?)`,
    ['u-alice', 'alice@example.com', 'Alice', 'alice', '0x1111111111111111111111111111111111111111', nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO users (id, email, name, username, profile_public, wallet_address, encrypted_wallet_json, created_at, last_login_at)
     VALUES (?, ?, ?, ?, 0, ?, '{}', ?, ?)`,
    ['u-private', 'priv@example.com', 'Priv', 'privuser', '0x2222222222222222222222222222222222222222', nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
     VALUES (?, '9r1t8cn', 40.3475, -121.5966, 'u-alice', '0x1111111111111111111111111111111111111111', '0x1111111111111111111111111111111111111111', 2, ?)`,
    ['GLAND-DEER01', nowIso]
  );
  await db.run(
    `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
     VALUES ('GLAND-DEER01', 'u-alice', '0x1111111111111111111111111111111111111111', 'OH DEER, MINERAL', 'Mule deer meadow', ?)`,
    [nowIso]
  );
  await db.run(
    `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
     VALUES (?, '9r1t8be', 40.3481, -121.5951, 'u-alice', '0x1111111111111111111111111111111111111111', '0x1111111111111111111111111111111111111111', 1, ?)`,
    ['GLAND-PIKA02', nowIso]
  );
  await db.run(
    `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
     VALUES ('GLAND-PIKA02', 'u-alice', '0x1111111111111111111111111111111111111111', 'TINY HAYMAKER', 'Pika talus slope', ?)`,
    [nowIso]
  );
  await db.run(
    `INSERT INTO land_settings (parcel_id, owner_sub, owner_address, og_preview_image_url, updated_at)
     VALUES ('GLAND-DEER01', 'u-alice', '0x1111111111111111111111111111111111111111', 'https://api.spray.land/api/media/previews/deer.jpg', ?)`,
    [nowIso]
  );
  const pairingCode = generateRobustPairingCode();
  await db.run(
    `INSERT INTO mcp_pairings (code, owner_sub, owner_address, agent_name, status, key_connected, challenge_nonce, expires_at, created_at, last_active_at)
     VALUES (?, 'u-alice', '0x1111111111111111111111111111111111111111', 'scout-bot', 'connected', 1, 'test-nonce-1', '2099-01-01T00:00:00.000Z', ?, ?)`,
    [pairingCode, nowIso, nowIso]
  );
  return { pairingCode };
}

describe('Background Nearby-Land Notifications & Starred Lands Bookmarks', () => {
  test('1. starredLandsService CRUD & privacy run cleanly against real worker/schema.sql', async () => {
    const db = createSchemaTestDb();
    try {
      await seedUsersAndLands(db);

      await assert.rejects(
        () => starUserLand(db, { userSub: 'u-alice', parcelId: 'GLAND-NOPE99' }),
        (err) => err.statusCode === 404
      );

      const s1 = await starUserLand(db, {
        userSub: 'u-alice',
        parcelId: 'gland-deer01',
        note: 'Great sunset spot',
        source: 'notification',
        nowMs: 1_700_000_000_000
      });
      assert.equal(s1.starred, true);
      assert.equal(s1.count, 1);
      assert.equal(s1.item.displayName, 'OH DEER, MINERAL');
      assert.equal(s1.item.note, 'Great sunset spot');
      assert.equal(s1.item.starredVia, 'notification');
      assert.equal(s1.item.previewImageUrl, 'https://api.spray.land/api/media/previews/deer.jpg');

      // Re-starring without a note preserves existing bookmark note
      const s1Again = await starUserLand(db, {
        userSub: 'u-alice',
        parcelId: 'GLAND-DEER01',
        source: 'ui',
        nowMs: 1_700_000_005_000
      });
      assert.equal(s1Again.item.note, 'Great sunset spot');

      // Update note & add second land
      const upd = await updateUserStarredLand(db, {
        userSub: 'u-alice',
        parcelId: 'GLAND-DEER01',
        note: 'Bring friends in AR',
        nowMs: 1_700_000_010_000
      });
      assert.equal(upd.item.note, 'Bring friends in AR');
      await starUserLand(db, {
        userSub: 'u-alice',
        parcelId: 'GLAND-PIKA02',
        source: 'profile',
        nowMs: 1_700_000_020_000
      });

      const pub = await listPublicStarredLandsByHandle(db, { identifier: 'alice' });
      assert.equal(pub.isPrivate, false);
      assert.deepEqual(pub.parcelIds, ['GLAND-PIKA02', 'GLAND-DEER01']);

      const fullProfile = await getPublicProfile(db, {
        identifier: 'alice',
        origin: 'https://spray.land'
      });
      assert.equal(fullProfile.stats.starredLandCount, 2);
      assert.deepEqual(
        fullProfile.starredLands.map((l) => l.parcelId),
        ['GLAND-PIKA02', 'GLAND-DEER01']
      );

      // Private profiles hide starred lands from outsiders but allow owner access
      await starUserLand(db, { userSub: 'u-private', parcelId: 'GLAND-DEER01' });
      const hidden = await listPublicStarredLandsByHandle(db, {
        identifier: 'privuser',
        viewerUserId: 'u-alice'
      });
      assert.equal(hidden.isPrivate, true);
      assert.equal(hidden.count, 0);
      assert.deepEqual(hidden.items, []);
      const ownPrivate = await listPublicStarredLandsByHandle(db, {
        identifier: 'privuser',
        viewerUserId: 'u-private'
      });
      assert.equal(ownPrivate.isPrivate, false);
      assert.equal(ownPrivate.count, 1);

      const hiddenProfile = await getPublicProfile(db, {
        identifier: 'privuser',
        viewerUserId: 'u-alice'
      });
      assert.equal(hiddenProfile.stats.starredLandCount, 0);
      assert.deepEqual(hiddenProfile.starredLands, []);

      // Replace order and unstar idempotently
      const rep = await replaceUserStarredLands(db, {
        userSub: 'u-alice',
        items: [{ parcelId: 'GLAND-DEER01', note: 'First' }, 'GLAND-MISSING', 'GLAND-PIKA02'],
        source: 'agent'
      });
      assert.deepEqual(rep.parcelIds, ['GLAND-DEER01', 'GLAND-PIKA02']);
      assert.deepEqual(rep.missingParcelIds, ['GLAND-MISSING']);

      const rm1 = await unstarUserLand(db, { userSub: 'u-alice', parcelId: 'GLAND-DEER01' });
      assert.equal(rm1.removed, true);
      assert.deepEqual(rm1.parcelIds, ['GLAND-PIKA02']);
      const rm2 = await unstarUserLand(db, { userSub: 'u-alice', parcelId: 'GLAND-DEER01' });
      assert.equal(rm2.removed, false);
      assert.equal((await listUserStarredLands(db, 'u-alice')).length, 1);
    } finally {
      db.close();
    }
  });

  test('2. MCP tools let paired agents list, star, update note, and unstar public profile lands', async () => {
    const names = new Set(MCP_TOOLS.map((t) => t.name));
    for (const expected of ['list_starred_lands', 'star_land', 'update_starred_land', 'unstar_land']) {
      assert.ok(names.has(expected), `MCP_TOOLS missing ${expected}`);
    }
    assert.equal(isReadOnlyMcpToolName('list_starred_lands'), true);
    assert.equal(isReadOnlyMcpToolName('star_land'), false);
    assert.equal(isReadOnlyMcpToolName('update_starred_land'), false);
    assert.equal(isReadOnlyMcpToolName('unstar_land'), false);

    const db = createSchemaTestDb();
    try {
      const { pairingCode } = await seedUsersAndLands(db);
      const callTool = async (name, args = {}) => {
        const res = await handleMcpJsonRpc(db, {
          pairingCode,
          rpcBody: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }
        });
        return JSON.parse(res.result.content[0].text);
      };

      const starred = await callTool('star_land', { parcelId: 'GLAND-DEER01', note: 'Curated pick' });
      assert.equal(starred.ok, true);
      assert.equal(starred.item.starredVia, 'agent');
      assert.equal(starred.item.note, 'Curated pick');

      const listed = await callTool('list_starred_lands');
      assert.equal(listed.count, 1);
      assert.equal(listed.items[0].parcelId, 'GLAND-DEER01');

      const edited = await callTool('update_starred_land', {
        parcelId: 'GLAND-DEER01',
        note: 'Updated by paired agent'
      });
      assert.equal(edited.item.note, 'Updated by paired agent');

      const prof = await callTool('get_my_profile');
      assert.equal(prof.stats.starredLandCount, 1);
      assert.equal(prof.starredLands[0].note, 'Updated by paired agent');

      const unstarred = await callTool('unstar_land', { parcelId: 'GLAND-DEER01' });
      assert.equal(unstarred.removed, true);
      assert.equal(unstarred.count, 0);
    } finally {
      db.close();
    }
  });

  test('3. nearbyLandNotifications enforces foreground, multi-view, HUD visibility, cooldown, and 3-action contract', () => {
    const now = 1_800_000_000_000;

    // Suppress on main foreground view
    assert.equal(
      evaluateNearbyNotificationEligibility({
        currentTabId: 'a',
        isCurrentVisible: true,
        isCurrentFocused: true,
        currentActiveAt: now,
        nowMs: now
      }).reason,
      'foreground-main-view'
    );

    // Suppress when another tab/window is visible
    assert.equal(
      evaluateNearbyNotificationEligibility({
        currentTabId: 'a',
        isCurrentVisible: false,
        isCurrentFocused: false,
        currentActiveAt: now - 30_000,
        peerViews: [{ id: 'b', visible: true, focused: true, activeAt: now, updatedAt: now - 1000 }],
        nowMs: now
      }).reason,
      'another-view-visible'
    );

    // Suppress when actively using 2+ tabs/views even if both were just backgrounded
    assert.equal(
      evaluateNearbyNotificationEligibility({
        currentTabId: 'a',
        isCurrentVisible: false,
        isCurrentFocused: false,
        currentActiveAt: now - 15_000,
        peerViews: [{ id: 'b', visible: false, focused: false, activeAt: now - 20_000, updatedAt: now - 2000 }],
        nowMs: now
      }).reason,
      'multi-view-active'
    );

    // Suppress when multiple workspace panels are active inside one window
    assert.equal(
      evaluateNearbyNotificationEligibility({
        currentTabId: 'a',
        isCurrentVisible: false,
        isCurrentFocused: false,
        currentOpenViewCount: 2,
        currentActiveAt: now - 10_000,
        nowMs: now
      }).reason,
      'multi-panel-active'
    );

    // Allow when strictly one single view is running in the background (ignoring expired peer tab)
    const ok = evaluateNearbyNotificationEligibility({
      currentTabId: 'a',
      isCurrentVisible: false,
      isCurrentFocused: false,
      currentOpenViewCount: 1,
      currentActiveAt: now - 15_000,
      peerViews: [{ id: 'stale', visible: true, activeAt: now, updatedAt: now - VIEW_STALE_MS - 1000 }],
      nowMs: now
    });
    assert.equal(ok.allowed, true);
    assert.equal(ok.reason, 'background-single-view');

    // HUD suppression & cooldown picker
    const location = { lat: 40.3475, lng: -121.5966 };
    const parcels = [
      { parcelId: 'GLAND-HUD', customName: 'Seen In HUD', lat: 40.34751, lng: -121.5966, sculptureCount: 1 },
      { parcelId: 'GLAND-RECENT-HUD', customName: 'Recently Seen', lat: 40.34755, lng: -121.5966, sculptureCount: 1 },
      { parcelId: 'GLAND-DISMISSED', customName: 'Dismissed', lat: 40.3476, lng: -121.5966, sculptureCount: 1 },
      { parcelId: 'GLAND-COOLDOWN', customName: 'Notified', lat: 40.34762, lng: -121.5966, sculptureCount: 1 },
      { parcelId: 'GLAND-TARGET', customName: 'OH DEER', lat: 40.34775, lng: -121.5966, sculptureCount: 3 },
      { parcelId: 'GLAND-FAR', customName: 'Way Far', lat: 40.36, lng: -121.62, sculptureCount: 1 }
    ];
    const hudVisibleIds = collectHudVisibleParcelIds({ primaryCameraLand: { parcelId: 'gland-hud' } });
    const pick = pickNearbyLandForNotification({
      location,
      parcels,
      hudVisibleIds,
      hudSeenMap: { 'GLAND-RECENT-HUD': now - NEARBY_LAND_HUD_SEEN_SUPPRESS_MS + 5000 },
      ledger: {
        'GLAND-DISMISSED': { dismissedAt: now - NEARBY_LAND_DISMISS_COOLDOWN_MS + 5000 },
        'GLAND-COOLDOWN': { notifiedAt: now - NEARBY_LAND_COOLDOWN_MS + 5000 }
      },
      nowMs: now
    });
    assert.equal(pick?.parcelId, 'GLAND-TARGET');

    const payload = buildNearbyLandNotificationPayload({
      parcel: pick.parcel,
      distanceMeters: pick.distanceMeters,
      unitSystem: 'metric'
    });
    assert.equal(payload.category, 'nearby_land');
    assert.equal(payload.actionType, 'open_ar_land');
    assert.equal(payload.tag, buildNearbyLandNotificationTag('GLAND-TARGET'));
    assert.deepEqual(
      payload.actions.map((a) => a.action),
      ['view_ar', 'star', 'dismiss']
    );

    // Filter out HUD-visible nearby_land items from inbox while keeping unrelated alerts
    const filtered = filterHudVisibleNearbyNotifications(
      [
        { id: '1', category: 'nearby_land', parcelId: 'GLAND-HUD' },
        { id: '2', category: 'nearby_land', parcelId: 'GLAND-TARGET' },
        { id: '3', category: 'land_activity', parcelId: 'GLAND-HUD' }
      ],
      hudVisibleIds
    );
    assert.deepEqual(
      filtered.map((n) => n.id),
      ['2', '3']
    );

    // Exclusive cross-tab slot claim & dismiss persistence
    const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://spray.land/' });
    const prevWin = globalThis.window;
    globalThis.window = dom.window;
    try {
      assert.equal(claimNearbyLandNotificationSlot('GLAND-TARGET', 'tab-1', now), true);
      assert.equal(claimNearbyLandNotificationSlot('GLAND-TARGET', 'tab-2', now + 100), false);
      recordNearbyLandDismissed('GLAND-NEW', now);
      assert.equal(claimNearbyLandNotificationSlot('GLAND-NEW', 'tab-1', now + 1000), false);
    } finally {
      globalThis.window = prevWin;
    }
  });

  test('4. sw.js suppresses foreground/multi-tab nearby push and routes view_ar, star, and dismiss actions', async () => {
    const swCode = fs.readFileSync(path.join(ROOT, 'client', 'public', 'sw.js'), 'utf8');
    const listeners = {};
    const shown = [];
    const opened = [];
    let mockClients = [];
    const sandbox = {
      URL,
      clients: {
        claim: async () => {},
        matchAll: async () => mockClients,
        openWindow: async (u) => opened.push(u)
      },
      self: {
        location: { origin: 'https://spray.land' },
        skipWaiting: async () => {},
        registration: {
          showNotification: async (title, options) => shown.push({ title, options })
        },
        addEventListener: (type, fn) => {
          listeners[type] = fn;
        }
      }
    };
    vm.runInNewContext(swCode, sandbox);
    const dispatch = async (type, eventObj) => {
      const waits = [];
      listeners[type]({ ...eventObj, waitUntil: (p) => waits.push(p) });
      await Promise.all(waits);
    };
    const makeClient = ({ visible = false, focused = false } = {}) => {
      const messages = [];
      let focusCount = 0;
      return {
        url: 'https://spray.land/',
        visibilityState: visible ? 'visible' : 'hidden',
        focused,
        messages,
        get focusCount() {
          return focusCount;
        },
        focus: async () => {
          focusCount += 1;
        },
        postMessage: (m) => messages.push(m)
      };
    };

    const pushPayload = {
      title: 'Near OH DEER',
      body: '20 m away',
      category: 'nearby_land',
      parcelId: 'GLAND-DEER01',
      actions: [
        { action: 'view_ar', title: 'See AR Land' },
        { action: 'star', title: '★ Star' },
        { action: 'dismiss', title: 'Dismiss' }
      ]
    };

    // Visible tab -> suppressed
    mockClients = [makeClient({ visible: true, focused: true })];
    await dispatch('push', { data: { json: () => pushPayload } });
    assert.equal(shown.length, 0);

    // Two open tabs -> suppressed
    mockClients = [makeClient(), makeClient()];
    await dispatch('push', { data: { json: () => pushPayload } });
    assert.equal(shown.length, 0);

    // Single background tab -> shown with 3 actions
    const bgClient = makeClient();
    mockClients = [bgClient];
    await dispatch('push', { data: { json: () => pushPayload } });
    assert.equal(shown.length, 1);
    assert.equal(shown[0].options.actions.length, 3);

    const notifData = shown[0].options.data;
    // Dismiss -> posts dismiss without focusing or opening window
    await dispatch('notificationclick', { action: 'dismiss', notification: { data: notifData, close() {} } });
    assert.equal(bgClient.focusCount, 0);
    assert.equal(bgClient.messages.at(-1).action, 'dismiss');

    // Star -> posts star silently without stealing focus
    await dispatch('notificationclick', { action: 'star', notification: { data: notifData, close() {} } });
    assert.equal(bgClient.focusCount, 0);
    assert.equal(bgClient.messages.at(-1).action, 'star');

    // View AR -> focuses tab and posts view_ar
    await dispatch('notificationclick', { action: 'view_ar', notification: { data: notifData, close() {} } });
    assert.equal(bgClient.focusCount, 1);
    assert.equal(bgClient.messages.at(-1).action, 'view_ar');

    // Cold star with no window client opens ?parcel=...&star=1
    mockClients = [];
    await dispatch('notificationclick', { action: 'star', notification: { data: notifData, close() {} } });
    assert.equal(opened.at(-1), 'https://spray.land/?parcel=GLAND-DEER01&star=1');

    // Worker and Express wire starred-lands endpoints
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker', 'src', 'index.js'), 'utf8');
    const serverSrc = fs.readFileSync(path.join(ROOT, 'server', 'index.mjs'), 'utf8');
    assert.ok(workerSrc.includes("'/api/profile/starred-lands'"));
    assert.ok(workerSrc.includes('/^\\/api\\/profiles\\/([^/]+)\\/starred-lands$/'));
    assert.ok(workerSrc.includes('/^\\/api\\/lands\\/([^/]+)\\/star$/'));
    assert.match(serverSrc, /\/api\/profile\/starred-lands/);
    assert.match(serverSrc, /\/api\/profiles\/:handle\/starred-lands/);
    assert.match(serverSrc, /\/api\/lands\/:parcelId\/star/);
  });

  test('5. ProfileModal shows Starred Lands publicly and lets owners add, edit note, and unstar', async () => {
    const outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-starred-prof-'));
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/?u=alice'
    });
    const savedGlobals = {};
    for (const k of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'CustomEvent', 'localStorage', 'sessionStorage', 'IS_REACT_ACT_ENVIRONMENT']) {
      savedGlobals[k] = globalThis[k];
    }
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      HTMLElement: dom.window.HTMLElement,
      Element: dom.window.Element,
      Node: dom.window.Node,
      Event: dom.window.Event,
      MouseEvent: dom.window.MouseEvent,
      CustomEvent: dom.window.CustomEvent,
      localStorage: dom.window.localStorage,
      sessionStorage: dom.window.sessionStorage,
      IS_REACT_ACT_ENVIRONMENT: true
    });
    let cleanup = () => {};
    try {
      const RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
      const absOut = path.join(outTmpDir, 'ProfileModal.mjs');
      await build({
        entryPoints: [path.join(ROOT, 'client', 'src', 'components', 'ProfileModal.jsx')],
        bundle: true,
        format: 'esm',
        jsx: 'automatic',
        loader: { '.svg': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
        external: ['react', 'react-dom', 'react/jsx-runtime', 'three'],
        outfile: absOut
      });
      const { default: ProfileModal } = await import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);

      const initialStarred = [
        {
          parcelId: 'GLAND-DEER01',
          displayName: 'OH DEER, MINERAL',
          note: 'Best buck sculpture',
          starredVia: 'notification',
          starredAt: 1_700_000_000_000,
          sculptureCount: 2,
          ownerHandle: '@alice',
          url: 'https://spray.land/?parcel=GLAND-DEER01',
          arUrl: 'https://spray.land/?parcel=GLAND-DEER01&view=ar'
        }
      ];
      const baseProfile = {
        isPrivate: false,
        profile: { id: 'u-alice', username: 'alice', displayName: '@alice', profilePublic: true },
        stats: { landCount: 0, starredLandCount: 1, sculptureCount: 0, totalBlocks: 0, actionCount: 0 },
        lands: [],
        starredLands: initialStarred,
        sculptures: [],
        actions: []
      };

      // Public visitor can view starred lands & note, without owner edit/unstar controls
      const visitorView = RTL.render(
        React.createElement(ProfileModal, {
          handle: 'alice',
          user: { id: 'u-bob', username: 'bob' },
          fetchProfileFn: async () => baseProfile,
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => visitorView.getByTestId('profile-tab-starred'));
      RTL.fireEvent.click(visitorView.getByTestId('profile-tab-starred'));
      assert.equal(visitorView.getAllByTestId('profile-starred-item').length, 1);
      assert.match(visitorView.getByTestId('profile-starred-note').textContent, /Best buck sculpture/);
      assert.equal(visitorView.queryByTestId('profile-star-add-toggle'), null);
      assert.equal(visitorView.queryByTestId('profile-starred-unstar-btn'), null);
      cleanup();

      // Owner can add a land, edit a note, and unstar
      let current = [...initialStarred];
      const ownerView = RTL.render(
        React.createElement(ProfileModal, {
          handle: 'alice',
          user: { id: 'u-alice', username: 'alice' },
          fetchProfileFn: async () => ({ ...baseProfile, starredLands: current }),
          starLandFn: async (parcelId, { note = '' } = {}) => {
            const added = {
              parcelId,
              displayName: 'TINY HAYMAKER',
              note,
              starredVia: 'profile',
              starredAt: 1_700_000_100_000,
              sculptureCount: 1
            };
            current = [added, ...current];
            return { ok: true, item: added, items: current };
          },
          updateStarredLandFn: async (parcelId, note) => {
            current = current.map((i) => (i.parcelId === parcelId ? { ...i, note } : i));
            return { ok: true, items: current };
          },
          unstarLandFn: async (parcelId) => {
            current = current.filter((i) => i.parcelId !== parcelId);
            return { ok: true, items: current };
          },
          onClose: () => {}
        })
      );
      await RTL.waitFor(() => ownerView.getByTestId('profile-tab-starred'));
      RTL.fireEvent.click(ownerView.getByTestId('profile-tab-starred'));
      RTL.fireEvent.click(ownerView.getByTestId('profile-star-add-toggle'));
      RTL.fireEvent.change(ownerView.getByTestId('profile-star-add-input'), {
        target: { value: 'GLAND-PIKA02' }
      });
      RTL.fireEvent.change(ownerView.getByTestId('profile-star-add-note-input'), {
        target: { value: 'Mountain pika' }
      });
      RTL.fireEvent.submit(ownerView.getByTestId('profile-star-add-form'));
      await RTL.waitFor(() => {
        assert.equal(ownerView.getAllByTestId('profile-starred-item').length, 2);
      });

      // Edit note on first card (GLAND-PIKA02)
      RTL.fireEvent.click(ownerView.getAllByTestId('profile-starred-edit-note-btn')[0]);
      RTL.fireEvent.change(ownerView.getByTestId('profile-starred-note-input'), {
        target: { value: 'Updated pika note' }
      });
      RTL.fireEvent.click(ownerView.getByTestId('profile-starred-note-save-btn'));
      await RTL.waitFor(() => {
        assert.match(ownerView.getAllByTestId('profile-starred-note')[0].textContent, /Updated pika note/);
      });

      // Unstar removes item and updates list count
      RTL.fireEvent.click(ownerView.getAllByTestId('profile-starred-unstar-btn')[0]);
      await RTL.waitFor(() => {
        assert.equal(ownerView.getAllByTestId('profile-starred-item').length, 1);
      });
    } finally {
      cleanup();
      Object.assign(globalThis, savedGlobals);
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });
});
