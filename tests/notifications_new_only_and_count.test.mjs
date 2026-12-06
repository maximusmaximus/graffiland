import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  compactSignatureRequestsMaintenance,
  rejectSignatureRequest
} from '../shared/mcp/signatureService.mjs';
import {
  listUserNotifications,
  reconcileStaleUnreadNotifications
} from '../shared/notificationService.mjs';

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

function seedUser(db, { id, username, walletAddress }) {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT INTO users (
        id, email, name, username, bio, profile_public, user_number,
        wallet_address, encrypted_wallet_json, is_admin, created_at, last_login_at
      ) VALUES (?, ?, ?, ?, '', 1, ?, ?, '{}', 0, ?, ?)`
    )
    .run(
      id,
      `${username}@example.test`,
      username,
      username,
      Math.floor(Math.random() * 90000) + 100,
      walletAddress,
      now,
      now
    );
}

function insertSigReq(db, { id, ownerSub, ownerAddress, status = 'pending', expiresAt }) {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT INTO land_signature_requests (
        id, owner_sub, owner_address, action, parcel_id, payload_json,
        payload_hash, canonical_message, nonce, status, created_at, updated_at, expires_at
      ) VALUES (?, ?, ?, 'update_land_details', 'GLAND-TEST01', '{}', 'hash', 'msg', 'nonce', ?, ?, ?, ?)`
    )
    .run(id, ownerSub, ownerAddress, status, now, now, expiresAt);
}

function insertProposal(db, { id, proposerSub, status = 'pending', expiresAt }) {
  const now = new Date().toISOString();
  db.raw
    .prepare(
      `INSERT INTO proposal_queues (
        id, parcel_id, queue_type, action, title, payload_json, payload_hash,
        proposer_sub, status, created_at, updated_at, expires_at
      ) VALUES (?, 'GLAND-TEST01', 'edit', 'update_land', 'Proposal Title', '{}', 'phash', ?, ?, ?, ?, ?)`
    )
    .run(id, proposerSub, status, now, now, expiresAt);
}

function insertNotif(
  db,
  {
    id,
    userSub,
    title = 'Alert',
    actionType = 'open_land',
    meta = {},
    readAt = '',
    dedupeKey = '',
    createdAt = new Date().toISOString()
  }
) {
  db.raw
    .prepare(
      `INSERT INTO user_notifications (
        id, user_sub, category, severity, title, message, parcel_id, sculpture_id,
        action_type, action_label, meta_json, read_at, dedupe_key, created_at
      ) VALUES (?, ?, 'land_activity', 'info', ?, 'Body', 'GLAND-TEST01', '', ?, 'Open', ?, ?, ?, ?)`
    )
    .run(id, userSub, title, actionType, JSON.stringify(meta), readAt, dedupeKey, createdAt);
}

describe('Notifications backend: unreadOnly & stale unread reconciliation', () => {
  test('reconciles stale approval & pending governance rows (including >45 row D1 chunks) while keeping live alerts, outcome alerts, and default contract', async () => {
    const db = createSqliteAdapter();
    try {
      const userSub = 'u-reconcile-1';
      const wallet = '0x1111111111111111111111111111111111111111';
      seedUser(db, { id: userSub, username: 'owner_one', walletAddress: wallet });

      const futureIso = new Date(Date.now() + 3600_000).toISOString();
      const pastIso = new Date(Date.now() - 3600_000).toISOString();

      // Live pending approval -> must stay unread
      insertSigReq(db, { id: 'req-live', ownerSub: userSub, ownerAddress: wallet, status: 'pending', expiresAt: futureIso });
      insertNotif(db, {
        id: 'n-req-live',
        userSub,
        title: 'Live approval',
        actionType: 'open_land_approval',
        meta: { requestId: 'req-live' },
        dedupeKey: 'sigreq:req-live'
      });

      // Stale approvals: rejected, executed, expired-pending, missing, plus 46 bulk executed rows (tests 40-item D1 chunking)
      insertSigReq(db, { id: 'req-rej', ownerSub: userSub, ownerAddress: wallet, status: 'rejected', expiresAt: futureIso });
      insertNotif(db, {
        id: 'n-req-rej',
        userSub,
        actionType: 'open_land_approval',
        meta: { requestId: 'req-rej' },
        dedupeKey: 'sigreq:req-rej'
      });
      insertSigReq(db, { id: 'req-exp', ownerSub: userSub, ownerAddress: wallet, status: 'pending', expiresAt: pastIso });
      insertNotif(db, {
        id: 'n-req-exp',
        userSub,
        actionType: 'open_land_approval',
        meta: { requestId: 'req-exp' },
        dedupeKey: 'sigreq:req-exp'
      });
      insertNotif(db, {
        id: 'n-req-missing',
        userSub,
        actionType: 'open_land_approval',
        meta: { requestId: 'req-missing' },
        dedupeKey: 'sigreq:req-missing'
      });
      for (let i = 0; i < 46; i += 1) {
        const rid = `req-bulk-${i}`;
        insertSigReq(db, { id: rid, ownerSub: userSub, ownerAddress: wallet, status: 'executed', expiresAt: futureIso });
        insertNotif(db, {
          id: `n-${rid}`,
          userSub,
          actionType: 'open_land_approval',
          meta: { requestId: rid },
          dedupeKey: `sigreq:${rid}`
        });
      }

      // Governance proposals: live pending (keep), resolved pending (reconcile), outcome alert (keep!)
      insertProposal(db, { id: 'prop-live', proposerSub: userSub, status: 'pending', expiresAt: futureIso });
      insertNotif(db, {
        id: 'n-prop-live',
        userSub,
        title: 'Live proposal',
        actionType: 'open_governance_proposal',
        meta: { proposalId: 'prop-live', status: 'pending' }
      });
      insertProposal(db, { id: 'prop-done', proposerSub: userSub, status: 'approved', expiresAt: futureIso });
      insertNotif(db, {
        id: 'n-prop-done-stale',
        userSub,
        title: 'Stale pending proposal',
        actionType: 'open_governance_proposal',
        meta: { proposalId: 'prop-done', status: 'pending' }
      });
      insertNotif(db, {
        id: 'n-prop-done-outcome',
        userSub,
        title: 'Proposal approved outcome',
        actionType: 'open_governance_proposal',
        meta: { proposalId: 'prop-done', status: 'approved' }
      });

      // Historical read regular alert & live unread regular alert
      insertNotif(db, {
        id: 'n-hist-read',
        userSub,
        title: 'Old historical read alert',
        readAt: pastIso
      });
      insertNotif(db, {
        id: 'n-fresh-art',
        userSub,
        title: 'Fresh unread art alert'
      });

      const unreadRes = await listUserNotifications(db, userSub, {
        limit: 40,
        includeMintStatus: false,
        unreadOnly: true
      });
      const unreadIds = unreadRes.notifications.map((n) => n.id).sort();
      assert.deepEqual(unreadIds, [
        'n-fresh-art',
        'n-prop-done-outcome',
        'n-prop-live',
        'n-req-live'
      ]);
      assert.equal(unreadRes.unreadCount, 4);
      assert.equal(unreadRes.notifications.every((n) => !n.read), true);

      // Default unreadOnly=false contract still returns historical read rows while unreadCount stays 4
      const allRes = await listUserNotifications(db, userSub, {
        limit: 100,
        includeMintStatus: false
      });
      assert.equal(allRes.unreadCount, 4);
      const histRow = allRes.notifications.find((n) => n.id === 'n-hist-read');
      assert.equal(histRow?.read, true);
      const bulkReconciled = allRes.notifications.find((n) => n.id === 'n-req-bulk-45');
      assert.equal(bulkReconciled?.read, true);

      // Second reconciliation run is a no-op
      const secondRun = await reconcileStaleUnreadNotifications(db, userSub);
      assert.equal(secondRun, 0);
    } finally {
      db.raw.close();
    }
  });

  test('rejectSignatureRequest and compactSignatureRequestsMaintenance mark sigreq notifications read immediately', async () => {
    const db = createSqliteAdapter();
    try {
      const userSub = 'u-sig-cleanup';
      const wallet = '0x2222222222222222222222222222222222222222';
      seedUser(db, { id: userSub, username: 'owner_two', walletAddress: wallet });
      const futureIso = new Date(Date.now() + 3600_000).toISOString();
      const pastIso = new Date(Date.now() - 3600_000).toISOString();

      insertSigReq(db, { id: 'req-to-reject', ownerSub: userSub, ownerAddress: wallet, status: 'pending', expiresAt: futureIso });
      insertNotif(db, {
        id: 'n-to-reject',
        userSub,
        actionType: 'open_land_approval',
        meta: { requestId: 'req-to-reject' },
        dedupeKey: 'sigreq:req-to-reject'
      });

      await rejectSignatureRequest(db, {
        user: { id: userSub, walletAddress: wallet },
        requestId: 'req-to-reject'
      });

      const afterReject = await db.get('SELECT read_at FROM user_notifications WHERE id = ?', ['n-to-reject']);
      assert.ok(afterReject?.read_at, 'rejectSignatureRequest must mark sigreq notification read');

      insertSigReq(db, { id: 'req-to-expire', ownerSub: userSub, ownerAddress: wallet, status: 'pending', expiresAt: pastIso });
      insertNotif(db, {
        id: 'n-to-expire',
        userSub,
        actionType: 'open_land_approval',
        meta: { requestId: 'req-to-expire' },
        dedupeKey: 'sigreq:req-to-expire'
      });

      await compactSignatureRequestsMaintenance(db);
      const afterExpire = await db.get('SELECT read_at FROM user_notifications WHERE id = ?', ['n-to-expire']);
      assert.ok(afterExpire?.read_at, 'compactSignatureRequestsMaintenance must mark expired sigreq notification read');
    } finally {
      db.raw.close();
    }
  });
});

describe('Notifications HTTP API: GET /api/notifications?unreadOnly=1', () => {
  let server;
  let baseUrl;
  let tmpDir;
  let userToken;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-notif-unread-only-'));
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'notif.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
    const { createAppServer } = await import('../server/index.mjs');
    const created = createAppServer();
    server = created.server;
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${server.address().port}`;
        resolve();
      });
    });

    const loginRes = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        devProfile: {
          email: 'unread-only@spray.land',
          name: 'Unread Only',
          username: 'unread_only_user'
        }
      })
    });
    userToken = (await loginRes.json()).token;
  });

  after(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Ignore Windows SQLite file-lock cleanup race
      }
    }
  });

  test('unreadOnly=1 returns only unread rows while default endpoint preserves read rows', async () => {
    for (const [idx, [lat, lng]] of [
      [37.7711, -122.4211],
      [37.7755, -122.4255]
    ].entries()) {
      const res = await fetch(`${baseUrl}/api/lands/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userToken}`
        },
        body: JSON.stringify({
          customName: `Unread Test Land ${idx + 1}`,
          lat,
          lng,
          widthMeters: 8,
          depthMeters: 8,
          heightMeters: 6
        })
      });
      assert.equal(res.status, 201);
    }

    const allBefore = await (
      await fetch(`${baseUrl}/api/notifications`, {
        headers: { Authorization: `Bearer ${userToken}` }
      })
    ).json();
    assert.ok(allBefore.notifications.length >= 2);
    const firstId = allBefore.notifications[0].id;

    await fetch(`${baseUrl}/api/notifications/read`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`
      },
      body: JSON.stringify({ ids: [firstId] })
    });

    const unreadOnlyBody = await (
      await fetch(`${baseUrl}/api/notifications?limit=40&unreadOnly=1`, {
        headers: { Authorization: `Bearer ${userToken}` }
      })
    ).json();
    assert.equal(unreadOnlyBody.notifications.some((n) => n.id === firstId), false);
    assert.equal(unreadOnlyBody.notifications.every((n) => !n.read), true);
    assert.equal(unreadOnlyBody.unreadCount, unreadOnlyBody.notifications.length);

    const defaultBody = await (
      await fetch(`${baseUrl}/api/notifications`, {
        headers: { Authorization: `Bearer ${userToken}` }
      })
    ).json();
    const readRow = defaultBody.notifications.find((n) => n.id === firstId);
    assert.equal(readRow?.read, true);
  });
});

describe('NotificationCenter UI: new notifications only & exact badge counts', () => {
  let dom;
  let outTmpDir;
  let origFetch;
  let React;
  let RTL;
  let notifMod;

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-notif-newonly-'));
    dom = new JSDOM('<!doctype html><html><body></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia = () => ({
      matches: false,
      media: '',
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {}
    });
    origFetch = globalThis.fetch;

    const outFile = path.join(outTmpDir, 'NotificationCenter.mjs');
    await esbuild.build({
      entryPoints: [path.join(ROOT, 'client/src/components/NotificationCenter.jsx')],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'],
      loader: { '.svg': 'dataurl', '.png': 'dataurl', '.css': 'text' }
    });
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    notifMod = await import(pathToFileURL(outFile).href);
  });

  after(() => {
    RTL?.cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('requests unreadOnly=1, hides History & read rows, eliminates phantom 13 new count, redirects history tab, keeps viewed alert open until close, and drops it on reopen', async () => {
    const { NotificationProvider, GlobalNotificationBell } = notifMod;
    const fetchedUrls = [];
    const readIds = new Set();

    const makeServerRows = () => [
      {
        id: 'n-new-1',
        category: 'sculpture_on_land',
        severity: 'info',
        title: '🎨 Fresh Art Alert',
        message: 'A new piece just landed on Obelisk.',
        parcelId: 'GLAND-OBELISK',
        actionType: 'open_land',
        actionLabel: 'Go to Land',
        meta: { parcelUrl: '?parcel=GLAND-OBELISK' },
        read: readIds.has('n-new-1'),
        createdAt: new Date().toISOString()
      },
      {
        id: 'n-old-read',
        category: 'land_activity',
        severity: 'success',
        title: '✅ Approved: Update Land Details',
        message: '"Update Land Details" was approved on "Obelisk".',
        parcelId: 'GLAND-OBELISK',
        actionType: 'open_land',
        actionLabel: 'Go to Land',
        meta: { parcelUrl: '?parcel=GLAND-OBELISK' },
        read: true,
        createdAt: new Date(Date.now() - 1200_000).toISOString()
      }
    ];

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/api/notifications/read') && opts.method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        for (const id of body.ids || []) readIds.add(id);
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        fetchedUrls.push(u);
        // Simulate a stale/buggy server returning unreadCount=14 AND a legacy read:true row with <40 total items
        const rows = makeServerRows().filter((r) => !readIds.has(r.id) || r.id === 'n-old-read');
        return new Response(
          JSON.stringify({
            unreadCount: readIds.size === 0 ? 14 : 13,
            preferences: { browser_push_enabled: false },
            notifications: rows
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
          user: { id: 'u-ui-1', username: 'max' },
          pendingApprovals: [],
          pendingGovernanceProposals: []
        },
        React.createElement(GlobalNotificationBell, { testId: 'main-bell' })
      )
    );

    try {
      // Badge MUST show 1 (exact visible unread alert), NEVER phantom 14!
      await RTL.waitFor(() => {
        const badge = view.getByTestId('notif-unread-badge');
        assert.equal(badge.textContent, '1');
      });
      assert.ok(
        fetchedUrls.some((u) => u.includes('unreadOnly=1')),
        `Expected /api/notifications call to include unreadOnly=1, got: ${fetchedUrls.join(', ')}`
      );

      // Dispatching legacy open-notifications event with tab:'history' redirects to Inbox
      RTL.act(() => {
        globalThis.window.dispatchEvent(
          new globalThis.window.CustomEvent('sprayland:open-notifications', {
            detail: { tab: 'history' }
          })
        );
      });

      await RTL.waitFor(() => {
        assert.ok(RTL.screen.getByTestId('notif-popover'));
        assert.equal(RTL.screen.getByTestId('notif-tab-inbox').getAttribute('aria-selected'), 'true');
        assert.ok(RTL.screen.getByText(/Fresh Art Alert/i));
      });

      // No History tab, no View recent history button, no historical read row
      assert.equal(RTL.screen.queryByTestId('notif-tab-history'), null);
      assert.equal(RTL.screen.queryByTestId('notif-open-history-from-empty'), null);
      assert.equal(RTL.screen.queryByText(/Approved: Update Land Details/i), null);

      // Wait for mark-read to fire; alert stays visible while user reads open Inbox
      await RTL.waitFor(() => {
        assert.equal(readIds.has('n-new-1'), true);
      });
      assert.ok(RTL.screen.getByText(/Fresh Art Alert/i));

      // Switch to Settings tab -> badge MUST stay 0 (NEVER phantom 13 new!)
      RTL.fireEvent.click(RTL.screen.getByTestId('notif-tab-settings'));
      assert.equal(view.queryByTestId('notif-unread-badge'), null);
      assert.equal(RTL.screen.queryByText(/13 new/i), null);

      // Close popover -> viewed alert is removed from memory; reopen Inbox shows empty state
      RTL.fireEvent.click(RTL.screen.getByLabelText('Close notifications'));
      await RTL.waitFor(() => {
        assert.equal(RTL.screen.queryByTestId('notif-popover'), null);
      });
      assert.equal(view.queryByTestId('notif-unread-badge'), null);

      RTL.fireEvent.click(view.getByTestId('main-bell'));
      await RTL.waitFor(() => {
        assert.ok(RTL.screen.getByTestId('notif-popover'));
      });
      RTL.fireEvent.click(RTL.screen.getByTestId('notif-tab-inbox'));
      await RTL.waitFor(() => {
        assert.ok(RTL.screen.getByText(/You’re all caught up!/i));
      });
      assert.equal(RTL.screen.queryByText(/Fresh Art Alert/i), null);
      assert.equal(RTL.screen.queryByTestId('notif-open-history-from-empty'), null);
    } finally {
      RTL.cleanup();
    }
  });

  test('inline approve does not insert historical echo row and keeps badge at 0 even across Settings switch', async () => {
    const { NotificationProvider, GlobalNotificationBell } = notifMod;
    const markedReadIds = [];
    let pendingList = [
      {
        id: 'req-approve-1',
        status: 'pending',
        action: 'update_land_details',
        parcelId: 'GLAND-MAPLE',
        landDisplayName: 'Maple',
        summaryTitle: 'Update Land Details',
        ownerAddress: '0x1111111111111111111111111111111111111111',
        createdAt: new Date().toISOString()
      }
    ];

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/mobile-sign') && opts.method === 'POST') {
        pendingList = [];
        return new Response(
          JSON.stringify({
            ok: true,
            request: { id: 'req-approve-1', status: 'executed', parcelId: 'GLAND-MAPLE', landDisplayName: 'Maple' },
            notification: {
              id: 'n-echo-approved',
              title: '✅ Approved: Update Land Details',
              message: '"Update Land Details" was approved on "Maple".',
              parcelId: 'GLAND-MAPLE',
              actionType: 'open_land',
              read: false,
              createdAt: new Date().toISOString()
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/notifications/read') && opts.method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        markedReadIds.push(...(body.ids || []));
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        return new Response(
          JSON.stringify({
            unreadCount: pendingList.length,
            preferences: { browser_push_enabled: false },
            notifications: pendingList.length
              ? [
                  {
                    id: 'n-pending-1',
                    title: '✍️ Approval needed: Update Land Details',
                    message: 'Approve update on Maple',
                    parcelId: 'GLAND-MAPLE',
                    actionType: 'open_land_approval',
                    meta: { requestId: 'req-approve-1', landTitle: 'Maple' },
                    read: false,
                    createdAt: new Date().toISOString()
                  }
                ]
              : []
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/mcp/signatures/pending')) {
        return new Response(JSON.stringify({ requests: pendingList }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true, proposals: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const view = RTL.render(
      React.createElement(
        NotificationProvider,
        {
          user: {
            id: 'u-ui-2',
            username: 'max',
            walletAddress: '0x1111111111111111111111111111111111111111'
          },
          pendingGovernanceProposals: []
        },
        React.createElement(GlobalNotificationBell, { testId: 'approve-bell' })
      )
    );

    try {
      await RTL.waitFor(() => {
        assert.equal(view.getByTestId('notif-unread-badge').textContent, '1');
      });

      RTL.fireEvent.click(view.getByTestId('approve-bell'));
      await RTL.waitFor(() => {
        assert.ok(RTL.screen.getByText(/Approval needed: Update Land Details/i));
      });

      const approveBtn = RTL.screen.getByRole('button', { name: /Approve/i });
      RTL.fireEvent.click(approveBtn);

      await RTL.waitFor(() => {
        assert.ok(markedReadIds.includes('n-echo-approved'));
      });

      // Switch to Settings -> badge remains 0 and echo row was never injected as a notification card
      RTL.fireEvent.click(RTL.screen.getByTestId('notif-tab-settings'));
      assert.equal(view.queryByTestId('notif-unread-badge'), null);
      RTL.fireEvent.click(RTL.screen.getByTestId('notif-tab-inbox'));
      assert.equal(RTL.screen.queryByText(/^✅ Approved: Update Land Details$/i), null);
    } finally {
      RTL.cleanup();
    }
  });

  test('external mobileSignRequest callers mark owner self-approval echo notification read', () => {
    const callers = [
      'client/src/components/DesktopHub.jsx',
      'client/src/hooks/usePairing.js',
      'client/src/components/PlotVisitView.jsx',
      'client/src/components/SculptureModal.jsx'
    ];
    for (const rel of callers) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      const idx = src.indexOf('api.mobileSignRequest(');
      assert.ok(idx !== -1, `${rel} should call api.mobileSignRequest`);
      const windowSlice = src.slice(idx, idx + 320);
      assert.ok(
        windowSlice.includes('api.markNotificationsRead(') && windowSlice.includes('notification.id'),
        `${rel} must mark owner echo notification.id read right after mobileSignRequest`
      );
    }
  });
});
