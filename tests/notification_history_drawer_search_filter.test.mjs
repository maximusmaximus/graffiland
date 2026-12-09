import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import { listUserNotifications } from '../shared/notificationService.mjs';
import {
  formatHistoryTimestamp,
  groupNotificationsByDateBucket,
  isSwipeDownFromHistoryGesture,
  isSwipeUpToHistoryGesture,
  matchesNotificationHistoryFilter
} from '../client/src/utils/notificationHistoryHelpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function createSqliteAdapter() {
  const raw = new DatabaseSync(':memory:');
  const schemaSql = fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8');
  raw.exec(schemaSql);
  return {
    raw,
    async get(sql, params = []) {
      return raw.prepare(sql).get(...params) || null;
    },
    async all(sql, params = []) {
      return raw.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const info = raw.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0) };
    }
  };
}

function seedUser(db, id, username) {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT INTO users (
        id, email, name, username, bio, profile_public, user_number,
        wallet_address, encrypted_wallet_json, is_admin, created_at, last_login_at
      ) VALUES (?, ?, ?, ?, '', 1, 77, '0x1111111111111111111111111111111111111111', '{}', 0, ?, ?)`
    )
    .run(id, `${username}@example.test`, username, username, now, now);
}

function insertNotif(db, opts) {
  const {
    id,
    userSub,
    category = 'land_activity',
    title = 'Alert',
    message = 'Details',
    parcelId = 'GLAND-TEST1',
    sculptureId = '',
    actionType = 'open_land',
    actionLabel = 'Land',
    meta = {},
    readAt = '',
    dedupeKey = '',
    createdAt = new Date().toISOString()
  } = opts;
  db.raw
    .prepare(
      `INSERT INTO user_notifications (
        id, user_sub, category, severity, title, message, parcel_id, sculpture_id,
        action_type, action_label, meta_json, read_at, dedupe_key, created_at
      ) VALUES (?, ?, ?, 'info', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      userSub,
      category,
      title,
      message,
      parcelId,
      sculptureId,
      actionType,
      actionLabel,
      JSON.stringify(meta),
      readAt,
      dedupeKey,
      createdAt
    );
}

describe('Notification History: Backend Pagination, Search, Filter & Wildcard Safety', () => {
  test('1. listUserNotifications supports history=true, offset pagination, status/category/alias filters, and escaped search', async () => {
    const db = createSqliteAdapter();
    try {
      const uid = 'u-hist-1';
      seedUser(db, uid, 'butterscotch');
      const now = Date.now();
      const iso = (minAgo) => new Date(now - minAgo * 60_000).toISOString();

      insertNotif(db, {
        id: 'n1',
        userSub: uid,
        category: 'sculpture_on_land',
        title: 'Giant Ponderosa Pine minted',
        message: 'Fresh 100% organic sculpture placed on Butterscotch Giant',
        parcelId: 'GLAND-BUTTER',
        sculptureId: 'sc-pine',
        meta: { landTitle: 'The Butterscotch Giant' },
        readAt: iso(10),
        createdAt: iso(15)
      });
      insertNotif(db, {
        id: 'n2',
        userSub: uid,
        category: 'governance_proposals',
        title: '🏛️ Butterscotch Giant is DAO-eligible!',
        message: '5 verified humans reached.',
        parcelId: 'GLAND-BUTTER',
        actionType: 'dao_eligibility_prompt',
        dedupeKey: 'dao_eligible:GLAND-BUTTER:t5',
        readAt: '',
        createdAt: iso(5)
      });
      insertNotif(db, {
        id: 'n3',
        userSub: uid,
        category: 'land_activity',
        title: '✅ Approved: Place Lantern',
        message: 'Approved on Pine Ridge',
        dedupeKey: 'sigreq_exec:req-9',
        readAt: iso(30),
        createdAt: iso(40)
      });
      insertNotif(db, {
        id: 'n4',
        userSub: uid,
        category: 'mint_slots_unlocked',
        title: '🎉 New mint slot unlocked',
        message: 'You can mint another Desktop Land.',
        readAt: iso(60),
        createdAt: iso(90)
      });
      insertNotif(db, {
        id: 'n5',
        userSub: uid,
        category: 'land_expiring',
        title: '⏳ Land expiring soon',
        message: '3 hours left on Canyon Plot.',
        readAt: iso(120),
        createdAt: iso(180)
      });

      // Paginated history page 1 (limit=2, offset=0)
      const page1 = await listUserNotifications(db, uid, { limit: 2, offset: 0, history: true });
      assert.deepEqual(page1.notifications.map((n) => n.id), ['n2', 'n1']);
      assert.equal(page1.unreadCount, 1);
      assert.equal(page1.readCount, 4);
      assert.equal(page1.totalCount, 5);
      assert.equal(page1.hasMore, true);
      assert.equal(page1.nextOffset, 2);

      // Page 2 & Page 3
      const page2 = await listUserNotifications(db, uid, { limit: 2, offset: 2, history: true });
      assert.deepEqual(page2.notifications.map((n) => n.id), ['n3', 'n4']);
      assert.equal(page2.hasMore, true);
      const page3 = await listUserNotifications(db, uid, { limit: 2, offset: 4, history: true });
      assert.deepEqual(page3.notifications.map((n) => n.id), ['n5']);
      assert.equal(page3.hasMore, false);

      // Status filter
      const onlyRead = await listUserNotifications(db, uid, { status: 'read', history: true });
      assert.equal(onlyRead.notifications.length, 4);
      assert.equal(onlyRead.notifications.every((n) => n.read), true);

      const onlyUnread = await listUserNotifications(db, uid, { status: 'unread', history: true });
      assert.deepEqual(onlyUnread.notifications.map((n) => n.id), ['n2']);

      // Category & alias filters
      const artOnly = await listUserNotifications(db, uid, { category: 'sculpture_on_land', history: true });
      assert.deepEqual(artOnly.notifications.map((n) => n.id), ['n1']);

      const daoOnly = await listUserNotifications(db, uid, { category: 'dao', history: true });
      assert.deepEqual(daoOnly.notifications.map((n) => n.id), ['n2']);

      const approvalsOnly = await listUserNotifications(db, uid, { category: 'approvals', history: true });
      assert.deepEqual(approvalsOnly.notifications.map((n) => n.id), ['n3']);

      const slotsOnly = await listUserNotifications(db, uid, { category: 'slots', history: true });
      assert.deepEqual(slotsOnly.notifications.map((n) => n.id), ['n4']);

      // Literal LIKE wildcard search safety ('100%' only matches n1, NOT every row!)
      const wildcard = await listUserNotifications(db, uid, { search: '100%', history: true });
      assert.deepEqual(wildcard.notifications.map((n) => n.id), ['n1']);

      // Case-insensitive search across meta_json landTitle
      const byMeta = await listUserNotifications(db, uid, { search: 'PONDEROSA', history: true });
      assert.deepEqual(byMeta.notifications.map((n) => n.id), ['n1']);
    } finally {
      db.raw.close();
    }
  });
});

describe('Notification History Pure Helpers: Bucketing, Filtering & Swipe Gestures', () => {
  test('2. Date buckets, multi-word filter matching, timestamps, and swipe thresholds behave accurately', () => {
    const now = new Date('2026-12-07T16:50:00').getTime();
    const items = [
      { id: 't', createdAt: new Date(now - 30 * 60_000).toISOString() },
      { id: 'y', createdAt: new Date(now - 26 * 3600_000).toISOString() },
      { id: 'w', createdAt: new Date(now - 4 * 86_400_000).toISOString() },
      { id: 'e', createdAt: new Date(now - 20 * 86_400_000).toISOString() }
    ];
    const groups = groupNotificationsByDateBucket(items, now);
    assert.deepEqual(
      groups.map((g) => [g.label, g.items.map((x) => x.id)]),
      [
        ['Today', ['t']],
        ['Yesterday', ['y']],
        ['This Week', ['w']],
        ['Earlier', ['e']]
      ]
    );

    assert.equal(formatHistoryTimestamp(items[0].createdAt, now).short, '30m ago');
    assert.match(formatHistoryTimestamp(items[3].createdAt, now).short, /^Nov 17/);

    const sample = {
      title: 'Giant Ponderosa Pine minted',
      message: 'Added to The Butterscotch Giant',
      category: 'sculpture_on_land',
      read: true,
      meta: { landTitle: 'The Butterscotch Giant' }
    };
    assert.equal(matchesNotificationHistoryFilter(sample, { filter: 'all', query: 'ponderosa butterscotch' }), true);
    assert.equal(matchesNotificationHistoryFilter(sample, { filter: 'unread', query: '' }), false);
    assert.equal(matchesNotificationHistoryFilter(sample, { filter: 'read', query: 'pine' }), true);
    assert.equal(matchesNotificationHistoryFilter(sample, { filter: 'dao', query: '' }), false);

    // Swipe-up gestures
    assert.equal(
      isSwipeUpToHistoryGesture({ startX: 160, startY: 400, endX: 165, endY: 330, startedAtBottom: true }),
      true
    );
    assert.equal(
      isSwipeUpToHistoryGesture({ startX: 160, startY: 400, endX: 165, endY: 330, startedAtBottom: false }),
      false,
      'Must not trigger while still mid-scroll above bottom'
    );
    assert.equal(
      isSwipeUpToHistoryGesture({ startX: 100, startY: 400, endX: 220, endY: 340, startedAtBottom: true }),
      false,
      'Horizontal swipe must not trigger history'
    );
    assert.equal(
      isSwipeUpToHistoryGesture({ startX: 160, startY: 400, endX: 160, endY: 382, startedAtBottom: true }),
      false,
      'Tiny vertical tap jitter must not trigger history'
    );

    // Swipe-down gestures
    assert.equal(
      isSwipeDownFromHistoryGesture({ startX: 160, startY: 120, endX: 164, endY: 205, startedAtTop: true }),
      true
    );
    assert.equal(
      isSwipeDownFromHistoryGesture({ startX: 160, startY: 120, endX: 164, endY: 205, startedAtTop: false }),
      false
    );
  });
});

describe('NotificationCenter UI: Bottom History Trigger, Swipe Up, Search, Filter & Clean Back Navigation', () => {
  let dom;
  let RTL;
  let tmpDir;
  let notifMod;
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
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-notif-history-ui-'));
    const outFile = path.join(tmpDir, 'NotificationCenter.mjs');
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'client/src/components/NotificationCenter.jsx')],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three', 'leaflet', 'maplibre-gl'],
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
    notifMod = await import(pathToFileURL(outFile).href);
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

  test('3. Click & swipe-up open history from caught-up state, search/filter/paginate/delete work, and Back/swipe-down/Esc return to previous notifications', async () => {
    const { NotificationProvider, GlobalNotificationBell } = notifMod;
    const now = Date.now();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const todayItemMs = Math.max(startOfToday.getTime(), now - 20 * 60_000);
    const deletedIds = [];
    const historyUrls = [];

    const allRows = [
      {
        id: 'h-art-1',
        category: 'sculpture_on_land',
        title: '🎨 Giant Ponderosa Pine minted',
        message: 'SecretBot99 placed a new pine on The Butterscotch Giant.',
        parcelId: 'GLAND-BUTTER',
        sculptureId: 'sc-pine',
        actionType: 'open_sculpture',
        actionLabel: 'Art',
        meta: { landTitle: 'The Butterscotch Giant', agentName: 'SecretBot99' },
        read: true,
        createdAt: new Date(todayItemMs).toISOString()
      },
      {
        id: 'h-dao-1',
        category: 'governance_proposals',
        title: '🏛️ Butterscotch Giant ready for DAO',
        message: '5 verified humans reached on your land.',
        parcelId: 'GLAND-BUTTER',
        actionType: 'dao_eligibility_prompt',
        actionLabel: 'DAO Guide',
        meta: { landTitle: 'The Butterscotch Giant' },
        read: true,
        createdAt: new Date(now - 3 * 86_400_000).toISOString()
      },
      {
        id: 'h-old-1',
        category: 'mint_slots_unlocked',
        title: '🎉 Starter slot unlocked',
        message: 'You unlocked an extra Desktop Land slot.',
        actionType: '',
        meta: {},
        read: true,
        createdAt: new Date(now - 14 * 86_400_000).toISOString()
      }
    ];

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/notifications/') && opts.method === 'DELETE') {
        const id = decodeURIComponent(u.split('/api/notifications/')[1].split('?')[0]);
        deletedIds.push(id);
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications/read') && opts.method === 'POST') {
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        const parsed = new URL(u, 'https://spray.land');
        if (parsed.searchParams.get('unreadOnly') === '1') {
          return new Response(
            JSON.stringify({
              notifications: [],
              unreadCount: 0,
              readCount: 3,
              totalCount: 3,
              preferences: { browser_push_enabled: false }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        historyUrls.push(u);
        const offset = Number(parsed.searchParams.get('offset') || 0);
        const cat = parsed.searchParams.get('category') || '';
        const q = (parsed.searchParams.get('q') || '').toLowerCase();
        const filtered = allRows.filter((r) => {
          if (deletedIds.includes(r.id)) return false;
          if (cat === 'sculpture_on_land' && r.category !== 'sculpture_on_land') return false;
          if (cat === 'dao' && r.category !== 'governance_proposals') return false;
          if (q && !`${r.title} ${r.message}`.toLowerCase().includes(q)) return false;
          return true;
        });
        // Paginate 2 rows on unfiltered page 1 to verify Load Older button
        const pageSize = !cat && !q ? 2 : 40;
        const page = filtered.slice(offset, offset + pageSize);
        return new Response(
          JSON.stringify({
            notifications: page,
            unreadCount: 0,
            readCount: filtered.length,
            totalCount: filtered.length,
            hasMore: offset + page.length < filtered.length,
            nextOffset: offset + page.length
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, requests: [], proposals: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const view = RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'u-ui-hist', username: 'bigdog', showAgentNames: false },
          variant: 'mobile',
          pendingApprovals: [],
          pendingGovernanceProposals: []
        },
        React.createElement(GlobalNotificationBell, { testId: 'hist-bell' })
      )
    );

    // Open popover -> Caught up state with bottom History dock showing read count (3)
    RTL.fireEvent.click(view.getByTestId('hist-bell'));
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByText(/You’re all caught up!/i));
      assert.ok(RTL.screen.getByTestId('notif-history-trigger'));
      assert.equal(RTL.screen.getByTestId('notif-history-dock-count').textContent, '3');
    });
    assert.equal(RTL.screen.queryByTestId('notif-tab-history'), null, 'Top bar stays clean without History tab');
    assert.equal(historyUrls.length, 0, 'History must NOT be fetched until user clicks or swipes up');

    // Click bottom bar -> loads page 1 (2 items) and masks private agent name
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-history-trigger'));
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByTestId('notif-history-view'));
      assert.equal(RTL.screen.getAllByTestId('notif-history-item').length, 2);
    });
    assert.ok(historyUrls[0].includes('history=1'));
    assert.equal(RTL.screen.queryByText(/SecretBot99/), null, 'Hidden AI agent name must stay masked in History');
    assert.ok(RTL.screen.getByText('Today'));
    assert.ok(RTL.screen.getByText('This Week'));

    // Load older notifications -> appends 3rd item under Earlier
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-history-load-more-btn'));
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.getAllByTestId('notif-history-item').length, 3);
      assert.ok(RTL.screen.getByText('Earlier'));
    });

    // Filter chip: DAO
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-history-filter-dao'));
    await RTL.waitFor(() => {
      const items = RTL.screen.getAllByTestId('notif-history-item');
      assert.equal(items.length, 1);
      assert.match(items[0].textContent || '', /ready for DAO/i);
    });

    // Search with zero matches -> shows clean Clear search & filters button
    const searchInput = RTL.screen.getByTestId('notif-history-search-input');
    RTL.fireEvent.change(searchInput, { target: { value: 'xyznonexistent' } });
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByTestId('notif-history-empty'));
      assert.ok(RTL.screen.getByTestId('notif-history-clear-filters-btn'));
    });

    // Clear search & filters -> restores full list
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-history-clear-filters-btn'));
    await RTL.waitFor(() => {
      assert.equal(searchInput.value, '');
      assert.ok(RTL.screen.getAllByTestId('notif-history-item').length >= 2);
    });

    // Delete first history row
    const delBtns = RTL.screen.getAllByTestId('notif-history-delete-btn');
    RTL.fireEvent.click(delBtns[0]);
    await RTL.waitFor(() => {
      assert.ok(deletedIds.includes('h-art-1'));
    });

    // Exit via Back button -> returns to caught-up Inbox
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-history-back-btn'));
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.queryByTestId('notif-history-view'), null);
      assert.ok(RTL.screen.getByText(/You’re all caught up!/i));
    });

    // Swipe UP on bottom trigger -> re-opens History!
    const trigger = RTL.screen.getByTestId('notif-history-trigger');
    RTL.fireEvent.touchStart(trigger, { touches: [{ clientX: 180, clientY: 420 }] });
    RTL.fireEvent.touchMove(trigger, { touches: [{ clientX: 182, clientY: 360 }] });
    RTL.fireEvent.touchEnd(trigger, { changedTouches: [{ clientX: 182, clientY: 340 }] });
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByTestId('notif-history-view'));
    });

    // First Escape returns to Inbox without closing popover!
    RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.queryByTestId('notif-history-view'), null);
      assert.ok(RTL.screen.getByTestId('notif-popover'));
    });

    // Swipe UP on the caught-up Inbox area -> also opens History, swipe DOWN exits!
    const caughtUpText = RTL.screen.getByText(/You’re all caught up!/i);
    RTL.fireEvent.touchStart(caughtUpText, { touches: [{ clientX: 180, clientY: 350 }] });
    RTL.fireEvent.touchEnd(caughtUpText, { changedTouches: [{ clientX: 180, clientY: 270 }] });
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByTestId('notif-history-view'));
    });

    const histList = RTL.screen.getByTestId('notif-history-list');
    RTL.fireEvent.touchStart(histList, { touches: [{ clientX: 180, clientY: 160 }] });
    RTL.fireEvent.touchEnd(histList, { changedTouches: [{ clientX: 182, clientY: 250 }] });
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.queryByTestId('notif-history-view'), null);
      assert.ok(RTL.screen.getByTestId('notif-popover'));
    });

    // Second Escape closes the popover cleanly
    RTL.fireEvent.keyDown(globalThis.window, { key: 'Escape' });
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.queryByTestId('notif-popover'), null);
    });
  });

  test('4. Exiting History returns the user right back to their previous unread Inbox alerts untouched', async () => {
    const { NotificationProvider, GlobalNotificationBell } = notifMod;
    const now = Date.now();
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/notifications/read') && opts.method === 'POST') {
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        const parsed = new URL(u, 'https://spray.land');
        if (parsed.searchParams.get('unreadOnly') === '1') {
          return new Response(
            JSON.stringify({
              notifications: [
                {
                  id: 'u-live-1',
                  category: 'sculpture_on_land',
                  title: '🎨 Fresh Pine Alert',
                  message: 'Just arrived while open.',
                  parcelId: 'GLAND-BUTTER',
                  actionType: 'open_land',
                  read: false,
                  createdAt: new Date(now).toISOString()
                }
              ],
              unreadCount: 1,
              readCount: 1,
              totalCount: 2,
              preferences: { browser_push_enabled: false }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            notifications: [
              {
                id: 'old-read-1',
                category: 'land_activity',
                title: 'Old Archived Alert',
                message: 'From last month.',
                read: true,
                createdAt: new Date(now - 20 * 86_400_000).toISOString()
              }
            ],
            unreadCount: 0,
            readCount: 1,
            totalCount: 2,
            hasMore: false,
            nextOffset: 1
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, requests: [], proposals: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const view = RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: { id: 'u-ui-prev', username: 'bigdog' },
          pendingApprovals: [],
          pendingGovernanceProposals: []
        },
        React.createElement(GlobalNotificationBell, { testId: 'prev-bell' })
      )
    );

    await RTL.waitFor(() => {
      assert.equal(view.getByTestId('notif-unread-badge').textContent, '1');
    });

    RTL.fireEvent.click(view.getByTestId('prev-bell'));
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByText(/Fresh Pine Alert/i));
    });

    // Open History from bottom bar, verify old alert loads, then tap Inbox tab to return
    RTL.fireEvent.click(RTL.screen.getByTestId('notif-history-trigger'));
    await RTL.waitFor(() => {
      assert.ok(RTL.screen.getByText(/Old Archived Alert/i));
    });

    RTL.fireEvent.click(RTL.screen.getByTestId('notif-tab-inbox'));
    await RTL.waitFor(() => {
      assert.equal(RTL.screen.queryByTestId('notif-history-view'), null);
      assert.ok(RTL.screen.getByText(/Fresh Pine Alert/i), 'Previous Inbox alert must still be visible on return');
    });
  });
});
