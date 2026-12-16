import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';
import {
  adminAddLandContributor,
  adminRemoveLandContributor,
  getAdminUser360,
  listAdminLandContributors,
  searchAdminLands
} from '../shared/adminService.mjs';
import {
  addLandContributor,
  listLandsWithCurations,
  removeLandContributor
} from '../shared/mcp/landMutations.mjs';
import { handleMcpJsonRpc } from '../shared/mcpService.mjs';
import { listUserNotifications } from '../shared/notificationService.mjs';
import { getPublicProfile, searchPublicAccounts } from '../shared/profileService.mjs';

const ROOT = process.cwd();

function makeDbAdapter(sqliteDb) {
  return {
    get: async (sql, params = []) => sqliteDb.prepare(sql).get(...params) || null,
    all: async (sql, params = []) => sqliteDb.prepare(sql).all(...params) || [],
    run: async (sql, params = []) => {
      const info = sqliteDb.prepare(sql).run(...params);
      return { changes: Number(info?.changes || 0) };
    }
  };
}

describe('Land Contributor Public Search, Validation, Notifications, UI & Admin Flow', () => {
  let tmpDir;
  let dbPath;
  let sqliteDb;
  let db;
  let dom;
  let RTL;
  let bundleDir;

  const ownerUser = {
    id: 'u-owner-1',
    email: 'owner@spray.test',
    name: 'Big Dog',
    username: 'bigdog',
    wallet_address: '0x1111111111111111111111111111111111111111'
  };
  const publicMaxUser = {
    id: 'u-public-max',
    email: 'max-secret@spray.test',
    name: 'Max Creator',
    username: 'max',
    wallet_address: '0x2222222222222222222222222222222222222222'
  };
  const publicMaxineUser = {
    id: 'u-public-maxine',
    email: 'maxine-secret@spray.test',
    name: 'Maxine Artist',
    username: 'maxine_art',
    wallet_address: '0x3333333333333333333333333333333333333333'
  };
  const privateHiddenUser = {
    id: 'u-private-ghost',
    email: 'ghost@spray.test',
    name: 'Ghost',
    username: 'maxghost',
    wallet_address: '0x4444444444444444444444444444444444444444'
  };
  const adminUser = {
    id: 'u-admin-1',
    email: 'ops@spray.test',
    name: 'Ops Admin',
    username: 'opsadmin',
    wallet_address: '0x5555555555555555555555555555555555555555',
    is_admin: 1
  };
  const parcelId = 'GLAND-9Q8YYK8';

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-contrib-flow-'));
    dbPath = path.join(tmpDir, 'test.sqlite');
    sqliteDb = new DatabaseSync(dbPath);
    sqliteDb.exec(fs.readFileSync(path.join(ROOT, 'worker', 'schema.sql'), 'utf8'));
    db = makeDbAdapter(sqliteDb);

    const now = new Date().toISOString();
    const insertUser = sqliteDb.prepare(
      `INSERT INTO users (id, email, name, username, user_number, wallet_address, encrypted_wallet_json, profile_public, is_admin, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)`
    );
    insertUser.run(ownerUser.id, ownerUser.email, ownerUser.name, ownerUser.username, 1, ownerUser.wallet_address, 1, 0, now, now);
    insertUser.run(publicMaxUser.id, publicMaxUser.email, publicMaxUser.name, publicMaxUser.username, 2, publicMaxUser.wallet_address, 1, 0, now, now);
    insertUser.run(publicMaxineUser.id, publicMaxineUser.email, publicMaxineUser.name, publicMaxineUser.username, 3, publicMaxineUser.wallet_address, 1, 0, now, now);
    insertUser.run(privateHiddenUser.id, privateHiddenUser.email, privateHiddenUser.name, privateHiddenUser.username, 4, privateHiddenUser.wallet_address, 0, 0, now, now);
    insertUser.run(adminUser.id, adminUser.email, adminUser.name, adminUser.username, 5, adminUser.wallet_address, 1, 1, now, now);

    sqliteDb
      .prepare(
        `INSERT INTO land_parcels (parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at)
         VALUES (?, '9q8yyk8', 37.7749, -122.4194, ?, ?, ?, 1, ?)`
      )
      .run(parcelId, ownerUser.id, ownerUser.wallet_address, ownerUser.wallet_address, now);

    sqliteDb
      .prepare(
        `INSERT INTO parcel_curations (parcel_id, owner_sub, owner_address, custom_name, curation_note, updated_at)
         VALUES (?, ?, ?, 'Stibblez Land', 'Community collaborative plaza', ?)`
      )
      .run(parcelId, ownerUser.id, ownerUser.wallet_address, now);

    sqliteDb
      .prepare(
        `INSERT INTO sculptures (
          id, title, description, creator_sub, creator_name, creator_email, recipient_address,
          lat, lng, altitude, parcel_id, geohash, voxels_json, voxel_count, pol_score, pol_json,
          proof_hash, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url,
          chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain,
          royalty_bps, royalty_receiver, hidden, terms_accepted_version, created_at
        ) VALUES (
          'sc-1', 'Anchor Totem', 'Starter piece', ?, '@bigdog', ?, ?,
          37.7749, -122.4194, 10, ?, '9q8yyk8', '[]', 4, 90, '{}',
          'hash-1', 'cid-meta', 'cid-model', 'cid-img', 'https://ipfs.io/ipfs/cid-meta',
          11155111, 'sepolia', '0x0000000000000000000000000000000000000001', '1', '0xtx1', 1,
          500, ?, 0, 'v1', ?
        )`
      )
      .run(
        ownerUser.id,
        ownerUser.email,
        ownerUser.wallet_address,
        parcelId,
        ownerUser.wallet_address,
        now
      );

    sqliteDb
      .prepare(
        `INSERT INTO mcp_pairings (code, owner_sub, owner_address, status, agent_name, agent_address, key_connected, challenge_nonce, connected_at, last_active_at, created_at, expires_at)
         VALUES ('GLP-ABCD-EFGH-IJKL-MNOP', ?, ?, 'connected', 'TestAgent', ?, 1, 'nonce-1', ?, ?, ?, '2099-01-01T00:00:00.000Z')`
      )
      .run(ownerUser.id, ownerUser.wallet_address, ownerUser.wallet_address, now, now, now);

    // Setup jsdom for React component tests
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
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
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    dom.window.HTMLCanvasElement.prototype.getContext = () => null;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    RTL = await import('@testing-library/react');
    bundleDir = fs.mkdtempSync(path.join(ROOT, '.tmp-contrib-ui-'));
  });

  afterEach(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
  });

  after(() => {
    try {
      RTL?.cleanup();
    } catch {
      // ignore
    }
    dom?.window?.close();
    try {
      sqliteDb?.close?.();
    } catch {
      // ignore
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    if (bundleDir) fs.rmSync(bundleDir, { recursive: true, force: true });
  });

  async function loadClientModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      bundleDir,
      `${path.basename(relPath).replace(/[^a-zA-Z0-9._-]/g, '_')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
      outfile: outFile,
      bundle: true,
      format: 'esm',
      jsx: 'automatic',
      platform: 'browser',
      loader: { '.js': 'jsx', '.jsx': 'jsx', '.svg': 'dataurl', '.png': 'dataurl' },
      external: ['react', 'react-dom', 'react-dom/client', 'three'],
      define: {
        'import.meta.env.VITE_API_BASE': JSON.stringify('http://127.0.0.1:0')
      },
      plugins: [
        {
          name: 'stub-css',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  test('1. searchPublicAccounts returns matching public handles, hides private profiles, leaks zero PII, and annotates land status', async () => {
    const res = await searchPublicAccounts(db, {
      query: 'max',
      parcelId,
      excludeUserId: ownerUser.id
    });
    assert.equal(res.ok, true);
    const usernames = res.accounts.map((a) => a.username);
    assert.deepEqual(usernames, ['max', 'maxine_art'], 'Exact match @max should rank first, private @maxghost must be hidden');
    for (const acc of res.accounts) {
      assert.equal(acc.email, undefined, 'Public account search must never expose private emails');
      assert.equal(acc.walletAddress, undefined, 'Public account search must never expose private wallets');
      assert.equal(acc.isAlreadyContributor, false);
      assert.equal(acc.isLandOwner, false);
    }
  });

  test('2. Adding a public account as contributor validates cleanly, notifies the user, prevents duplicates, hydrates public land + profile, and supports MCP', async () => {
    // Private non-visitor is blocked with clear 403
    await assert.rejects(
      () => addLandContributor(db, { parcelId, user: ownerUser, body: { username: 'maxghost' } }),
      (err) => err?.statusCode === 403 && /private profile/i.test(err.message)
    );

    // Owner self-add blocked with clear 400
    await assert.rejects(
      () => addLandContributor(db, { parcelId, user: ownerUser, body: { username: 'bigdog' } }),
      (err) => err?.statusCode === 400 && /already holds full ownership/i.test(err.message)
    );

    // Unknown account blocked with clear 404
    await assert.rejects(
      () => addLandContributor(db, { parcelId, user: ownerUser, body: { username: 'nobody_here_999' } }),
      (err) => err?.statusCode === 404 && /No account found/i.test(err.message)
    );

    // Add public @max -> succeeds with notified=true and clear validation message
    const added = await addLandContributor(db, {
      parcelId,
      user: ownerUser,
      body: { contributorUserId: publicMaxUser.id, username: 'max' }
    });
    assert.equal(added.ok, true);
    assert.equal(added.alreadyContributor, false);
    assert.equal(added.notified, true);
    assert.ok(added.notificationId);
    assert.match(added.message, /Added @max as a Contributor on "Stibblez Land" — notification sent\./);
    assert.equal(added.contributors.length, 1);
    assert.equal(added.contributors[0].username, 'max');

    // @max received a persistent open_land notification
    const maxNotifs = await listUserNotifications(db, publicMaxUser.id, { limit: 10 });
    const contribAlert = (maxNotifs.notifications || []).find(
      (n) => n.meta?.eventType === 'contributor_added'
    );
    assert.ok(contribAlert, 'Added contributor must have a persisted notification');
    assert.equal(contribAlert.actionType, 'open_land');
    assert.equal(contribAlert.actionLabel, 'Open Land');
    assert.equal(contribAlert.parcelId, parcelId);
    assert.match(contribAlert.title, /Stibblez Land/);
    assert.match(contribAlert.message, /@bigdog added you as a Contributor/);

    // Duplicate add returns alreadyContributor=true without spamming another notification
    const dup = await addLandContributor(db, {
      parcelId,
      user: ownerUser,
      body: { username: '@max' }
    });
    assert.equal(dup.ok, true);
    assert.equal(dup.alreadyContributor, true);
    assert.equal(dup.notified, false);
    assert.match(dup.message, /already a Contributor/i);

    // Public search now annotates @max as isAlreadyContributor=true
    const afterSearch = await searchPublicAccounts(db, { query: 'max', parcelId, excludeUserId: ownerUser.id });
    const maxSearchItem = afterSearch.accounts.find((a) => a.username === 'max');
    assert.equal(maxSearchItem?.isAlreadyContributor, true);

    // Public land listing hydrates contributors[] cleanly without PII
    const allLands = await listLandsWithCurations(db);
    const land = allLands.find((p) => p.parcelId === parcelId);
    assert.ok(land);
    assert.deepEqual(land.contributorSubs, [publicMaxUser.id]);
    assert.equal(land.contributors.length, 1);
    assert.equal(land.contributors[0].username, 'max');
    assert.equal(land.contributors[0].email, undefined);

    // Added user's public profile lists Stibblez Land in contributedLands[]
    const maxProfile = await getPublicProfile(db, {
      identifier: 'max',
      origin: 'https://spray.land',
      viewerUserId: publicMaxUser.id
    });
    assert.equal(maxProfile.stats.contributedLandCount, 1);
    assert.equal(maxProfile.contributedLands.length, 1);
    assert.equal(maxProfile.contributedLands[0].parcelId, parcelId);
    assert.equal(maxProfile.contributedLands[0].displayName, 'Stibblez Land');

    // MCP manage_land_contributors: search -> add @maxine_art -> list -> remove @maxine_art
    const callMcp = (args) =>
      handleMcpJsonRpc(db, {
        pairingCode: 'GLP-ABCD-EFGH-IJKL-MNOP',
        rpcBody: {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'manage_land_contributors', arguments: args }
        }
      });

    const mcpSearch = await callMcp({ parcelId, action: 'search', query: 'maxine' });
    const mcpSearchData = mcpSearch.result.structuredContent;
    assert.equal(mcpSearchData.accounts.length, 1);
    assert.equal(mcpSearchData.accounts[0].username, 'maxine_art');

    const mcpAdd = await callMcp({ parcelId, action: 'add', username: 'maxine_art' });
    const mcpAddData = mcpAdd.result.structuredContent;
    assert.equal(mcpAddData.ok, true);
    assert.equal(mcpAddData.notified, true);
    assert.equal(mcpAddData.contributors.length, 2);

    const mcpRm = await callMcp({ parcelId, action: 'remove', username: 'maxine_art' });
    assert.equal(mcpRm.result.structuredContent.contributors.length, 1);
  });

  test('3. Admin service exposes land contributors, Users 360 contributedLands, and admin add/remove with notifications', async () => {
    const landsRes = await searchAdminLands(db, { query: 'max', filter: 'has_contributors' });
    assert.equal(landsRes.lands.length, 1);
    assert.equal(landsRes.lands[0].parcelId, parcelId);
    assert.equal(landsRes.lands[0].contributorCount, 1);
    assert.equal(landsRes.lands[0].contributors[0].username, 'max');

    const u360 = await getAdminUser360(db, publicMaxUser.id, { redactPii: true });
    assert.equal(u360.contributedLands.length, 1);
    assert.equal(u360.contributedLands[0].parcelId, parcelId);

    const adminList = await listAdminLandContributors(db, { parcelId, adminUser });
    assert.equal(adminList.contributors.length, 1);

    const adminAdd = await adminAddLandContributor(db, {
      parcelId,
      adminUser,
      body: { username: 'maxine_art' }
    });
    assert.equal(adminAdd.ok, true);
    assert.equal(adminAdd.notified, true);
    assert.equal(adminAdd.contributors.length, 2);

    const maxineNotifs = await listUserNotifications(db, publicMaxineUser.id, { limit: 10 });
    const adminNotif = (maxineNotifs.notifications || []).find(
      (n) => n.meta?.eventType === 'contributor_added' && n.meta?.addedByRole === 'admin'
    );
    assert.ok(adminNotif, 'Admin-added contributor must receive an admin contributor notification');

    const adminRm = await adminRemoveLandContributor(db, {
      parcelId,
      contributorSub: publicMaxineUser.id,
      adminUser
    });
    assert.equal(adminRm.ok, true);
    assert.equal(adminRm.contributors.length, 1);

    // Clean up @max so removal path is verified too
    const ownerRm = await removeLandContributor(db, {
      parcelId,
      contributorSub: publicMaxUser.id,
      user: ownerUser
    });
    assert.equal(ownerRm.contributors.length, 0);
    assert.match(ownerRm.message, /Removed @max from "Stibblez Land"/);
  });

  test('4. LandManagementModal searches public usernames, adds with clear inline validation + notified badge, and updates added list', async () => {
    const { default: LandManagementModal } = await loadClientModule(
      'client/src/components/LandManagementModal.jsx'
    );
    let contributorsState = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      const okJson = (data) => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify(data),
        json: async () => data
      });
      if (u.includes('/api/lands/mine')) {
        return okJson({
          parcels: [
            {
              parcelId,
              customName: 'Stibblez Land',
              description: 'Art plaza',
              contributors: contributorsState,
              eligibleVisitors: [],
              chatWhitelist: [],
              sculptures: [],
              settings: { allowContributorEdits: true, chatAccessMode: 'open', chatAllowAgents: true }
            }
          ]
        });
      }
      if (u.includes('/api/auth/passkeys')) {
        return okJson({ passkeys: [] });
      }
      if (u.includes('/api/mcp/signatures/pending')) {
        return okJson({ requests: [] });
      }
      if (u.includes('/api/profiles/search')) {
        return okJson({
          ok: true,
          query: 'max',
          accounts: [
            {
              id: publicMaxUser.id,
              username: 'max',
              handle: '@max',
              name: '@max',
              avatarImage: '',
              isAgent: false,
              isAlreadyContributor: contributorsState.some((c) => c.contributorSub === publicMaxUser.id),
              isLandOwner: false,
              isArtContributor: true,
              isIrlVisitor: false
            }
          ]
        });
      }
      if (u.includes(`/api/lands/${encodeURIComponent(parcelId)}/contributors`) && init.method === 'POST') {
        const addedRow = {
          id: 'lc-1',
          parcelId,
          contributorSub: publicMaxUser.id,
          username: 'max',
          name: '@max',
          avatarImage: '',
          canEditSculptures: true,
          createdAt: new Date().toISOString()
        };
        contributorsState = [addedRow];
        return okJson({
          ok: true,
          alreadyContributor: false,
          notified: true,
          notificationId: 'notif-1',
          landName: 'Stibblez Land',
          message: 'Added @max as a Contributor on "Stibblez Land" — notification sent.',
          contributor: addedRow,
          contributors: contributorsState,
          eligibleVisitors: []
        });
      }
      if (u.includes(`/api/lands/${encodeURIComponent(parcelId)}/contributors/`) && init.method === 'DELETE') {
        contributorsState = [];
        return okJson({
          ok: true,
          removedSub: publicMaxUser.id,
          landName: 'Stibblez Land',
          message: 'Removed @max from "Stibblez Land".',
          contributors: [],
          eligibleVisitors: []
        });
      }
      return okJson({});
    };

    try {
      const view = RTL.render(
        React.createElement(LandManagementModal, {
          user: ownerUser,
          initialParcelId: parcelId,
          singleLandOnly: true,
          isMobile: true,
          onClose: () => {}
        })
      );

      const searchInput = await view.findByTestId('contributor-search-input');
      RTL.fireEvent.focus(searchInput);
      RTL.fireEvent.change(searchInput, { target: { value: 'max' } });

      const addBtn = await view.findByTestId('contributor-search-add-max');
      RTL.fireEvent.click(addBtn);

      const feedback = await view.findByTestId('land-contributor-feedback');
      assert.match(feedback.textContent, /Added @max as a Contributor on "Stibblez Land" — notification sent\./);
      const list = view.getByTestId('land-contributors-list');
      assert.match(list.textContent, /@max/);
      assert.ok(view.getByTestId('land-contributor-notified-badge'));

      // Remove contributor and verify inline confirmation updates
      RTL.fireEvent.click(view.getByTestId('land-contributor-remove-btn'));
      await RTL.waitFor(() => {
        assert.match(view.getByTestId('land-contributor-feedback').textContent, /Removed @max/);
        assert.ok(view.getByTestId('land-contributors-empty'));
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('5. PlotVisitView shows added Contributors + viewer Contributor badge, and ProfileModal shows Contributor On lands', async () => {
    const { default: PlotVisitView } = await loadClientModule('client/src/components/PlotVisitView.jsx');
    const { default: ProfileModal } = await loadClientModule('client/src/components/ProfileModal.jsx');

    const parcelWithContrib = {
      parcelId,
      customName: 'Stibblez Land',
      description: 'Shared studio space',
      ownerSub: ownerUser.id,
      stewardSub: ownerUser.id,
      stewardUsername: 'bigdog',
      stewardName: '@bigdog',
      centerLat: 37.7749,
      centerLng: -122.4194,
      sculptureCount: 0,
      contributorSubs: [publicMaxUser.id],
      contributors: [
        {
          id: publicMaxUser.id,
          contributorSub: publicMaxUser.id,
          username: 'max',
          name: '@max',
          avatarImage: ''
        }
      ],
      settings: { allowContributorEdits: true, chatAccessMode: 'contributors', chatAllowAgents: true }
    };

    const openedProfiles = [];
    const plotView = RTL.render(
      React.createElement(PlotVisitView, {
        parcel: parcelWithContrib,
        sculptures: [],
        user: publicMaxUser,
        variant: 'mobile',
        onOpenProfile: (h) => openedProfiles.push(h),
        onClose: () => {}
      })
    );

    // Open Land details panel so metadata & Contributors list are visible
    RTL.fireEvent.click(plotView.getByTestId('plot-details-toggle'));
    const viewerBadge = await plotView.findByTestId('plot-viewer-contributor-badge');
    assert.match(viewerBadge.textContent, /Contributor/);
    const contribRow = plotView.getByTestId('plot-land-contributors');
    assert.match(contribRow.textContent, /Contributors \(1\)/);
    assert.match(contribRow.textContent, /@max/);
    RTL.fireEvent.click(plotView.getByTestId('plot-land-contributor-chip'));
    assert.deepEqual(openedProfiles, ['max']);

    RTL.cleanup();

    // ProfileModal renders Contributor On section for @max
    const profileView = RTL.render(
      React.createElement(ProfileModal, {
        user: publicMaxUser,
        targetHandle: 'max',
        fetchProfileFn: async () => ({
          isPrivate: false,
          profile: {
            id: publicMaxUser.id,
            username: 'max',
            displayName: '@max',
            profilePublic: true,
            userNumber: 2
          },
          stats: {
            landCount: 0,
            contributedLandCount: 1,
            starredLandCount: 0,
            sculptureCount: 0,
            actionCount: 0,
            totalBlocks: 0,
            totalXp: 0
          },
          lands: [],
          contributedLands: [
            {
              parcelId,
              customName: 'Stibblez Land',
              displayName: 'Stibblez Land',
              ownerHandle: '@bigdog',
              sculptureCount: 4,
              frozen: false,
              shareUrl: `https://spray.land/?p=${parcelId}`
            }
          ],
          starredLands: [],
          sculptures: [],
          listings: [],
          quests: [],
          actions: []
        }),
        onClose: () => {}
      })
    );

    const contribSection = await profileView.findByTestId('profile-contributed-lands-list');
    assert.match(contribSection.textContent, /Contributor On \(1\)/);
    assert.match(contribSection.textContent, /Stibblez Land/);
    assert.match(contribSection.textContent, /@bigdog/);
  });

  test('6. AdminPortalApp displays Land Contributors drawer with search, add + notification validation, and Users 360 Contributor On card', async () => {
    const { default: AdminPortalApp } = await loadClientModule(
      'client/src/admin/AdminPortalApp.jsx'
    );
    let adminContribs = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      const okJson = (data) => ({
        ok: true,
        status: 200,
        text: async () => JSON.stringify(data),
        json: async () => data
      });
      if (u.includes('/api/config')) return okJson({ googleClientId: '' });
      if (u.includes('/api/admin/v2/me')) {
        return okJson({
          user: { id: adminUser.id, email: adminUser.email, displayName: '@opsadmin' },
          rbac: { primaryRole: 'super_admin', roles: ['super_admin'], permissions: ['*'] },
          security: { accessMode: 'dev', stepUpRemainingSec: 0, hasPasskey: false }
        });
      }
      if (u.includes('/api/admin/v2/overview')) {
        return okJson({ kpis: {}, health: {}, security: {}, recentAudit: [], topActions24h: [] });
      }
      if (u.includes('/api/admin/v2/lands') && u.includes('/contributors') && (!init.method || init.method === 'GET')) {
        return okJson({
          parcelId,
          landName: 'Stibblez Land',
          contributors: adminContribs,
          eligibleVisitors: []
        });
      }
      if (u.includes('/api/admin/v2/lands') && u.includes('/contributors') && init.method === 'POST') {
        const added = {
          id: 'adm-lc-1',
          parcelId,
          contributorSub: publicMaxUser.id,
          username: 'max',
          name: '@max',
          createdAt: new Date().toISOString()
        };
        adminContribs = [added];
        return okJson({
          ok: true,
          alreadyContributor: false,
          notified: true,
          landName: 'Stibblez Land',
          message: 'Added @max as a Contributor on "Stibblez Land" — notification sent.',
          contributor: added,
          contributors: adminContribs,
          eligibleVisitors: []
        });
      }
      if (u.includes('/api/admin/v2/lands')) {
        return okJson({
          total: 1,
          lands: [
            {
              parcelId,
              displayName: 'Stibblez Land',
              geohash: '9q8yyk8',
              ownerSub: ownerUser.id,
              ownerHandle: '@bigdog',
              liveSculptures: 1,
              hiddenSculptures: 0,
              pendingRequests: 0,
              contributorCount: adminContribs.length,
              contributors: adminContribs.map((c) => ({
                contributorSub: c.contributorSub,
                username: c.username,
                displayName: c.name
              })),
              pageViews: 10,
              inPersonViews: 2,
              frozen: false
            }
          ]
        });
      }
      if (u.includes(`/api/admin/v2/users/${encodeURIComponent(publicMaxUser.id)}`)) {
        return okJson({
          user: {
            id: publicMaxUser.id,
            userNumber: 2,
            username: 'max',
            displayName: '@max',
            email: 'm***@spray.test',
            walletAddress: '0x2222…2222'
          },
          rbac: { roles: [], permissions: [] },
          passkeys: [],
          lands: [],
          contributedLands: [
            {
              parcelId,
              name: 'Stibblez Land',
              ownerHandle: '@bigdog',
              canEditSculptures: true,
              addedAt: new Date().toISOString()
            }
          ],
          sculptures: [],
          pairings: [],
          signatureRequests: [],
          abuseStrikes: [],
          triedFeatures: [],
          recentActions: []
        });
      }
      if (u.includes('/api/admin/v2/users')) {
        return okJson({
          total: 1,
          users: [
            {
              id: publicMaxUser.id,
              username: 'max',
              displayName: '@max',
              profilePublic: true,
              isAgent: false,
              roles: [],
              landsCount: 0,
              sculpturesCount: 1,
              activeAgentsCount: 0,
              pendingSigCount: 0,
              passkeyCount: 0,
              strikes: 0,
              isMuted: false
            }
          ]
        });
      }
      return okJson({});
    };

    try {
      const view = RTL.render(React.createElement(AdminPortalApp));
      const landsNav = await view.findByRole('button', { name: /Lands & Moderation/i });
      RTL.fireEvent.click(landsNav);

      const contribBtn = await view.findByTestId(`admin-land-contributors-btn-${parcelId}`);
      RTL.fireEvent.click(contribBtn);

      const searchInput = await view.findByTestId('admin-contrib-search-input');
      RTL.fireEvent.change(searchInput, { target: { value: 'max' } });

      const pickBtn = await view.findByTestId('admin-contrib-pick-max');
      RTL.fireEvent.click(pickBtn);

      const feedback = await view.findByTestId('admin-contrib-feedback');
      assert.match(feedback.textContent, /Added @max as a Contributor on "Stibblez Land" — notification sent\./);
      assert.match(view.getByTestId('admin-land-contributors-list').textContent, /@max/);

      // Jump from contributor row directly into Users 360° drawer -> verify Contributor On card
      RTL.fireEvent.click(view.getByRole('button', { name: '360°' }));
      const contribOnCard = await view.findByTestId('admin-user360-contributed-lands');
      assert.match(contribOnCard.textContent, /Contributor On \(1\)/);
      assert.match(contribOnCard.textContent, /Stibblez Land/);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
