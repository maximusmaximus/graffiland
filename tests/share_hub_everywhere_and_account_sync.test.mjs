import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  MAX_SHARE_HISTORY_ITEMS,
  deleteUserShareHistory,
  listUserShareHistory,
  normalizeShareHistoryEntry,
  normalizeShareUrlKey,
  upsertUserShareHistory
} from '../shared/shareHistoryService.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Share Hub Everywhere & Cross-Device Account History Sync', () => {
  let dom;
  let tmpDir;
  let dbTmpDir;
  let srv;
  let baseUrl;
  let React;
  let RTL;
  const loadedModules = new Map();

  async function loadJsxModule(relPath) {
    if (loadedModules.has(relPath)) return loadedModules.get(relPath);
    const outFile = path.join(tmpDir, `${relPath.replace(/[^a-z0-9]+/gi, '_')}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(ROOT, relPath)],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      jsx: 'automatic',
      packages: 'external',
      outfile: outFile,
      plugins: [
        {
          name: 'stub-assets-and-css',
          setup(build) {
            build.onResolve({ filter: /(\?url|\.css|\.svg|\.png)$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-asset'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-asset' }, () => ({
              contents: 'export default "/stub-asset.svg";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    const mod = await import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
    loadedModules.set(relPath, mod);
    return mod;
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-share-sync-'));
    dbTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-share-sync-db-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    Object.defineProperty(dom.window.navigator, 'clipboard', {
      value: {
        writeText: async (txt) => {
          globalThis.__shareSyncLastCopied = txt;
        }
      },
      configurable: true
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    React = (await import('react')).default;
    RTL = await import('@testing-library/react');

    process.env.GRAFFILAND_DB_PATH = path.join(dbTmpDir, 'share-sync.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(dbTmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
    const { createAppServer } = await import('../server/index.mjs');
    const { server } = createAppServer();
    srv = server;
    await new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${srv.address().port}`;
        resolve();
      });
    });
  });

  after(async () => {
    try {
      RTL?.cleanup?.();
    } catch {
      // ignore
    }
    try {
      await new Promise((resolve) => (srv ? srv.close(resolve) : resolve()));
    } catch {
      // ignore
    }
    try {
      dom?.window?.close?.();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows temp lock
    }
    try {
      fs.rmSync(dbTmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows SQLite file lock until process exit
    }
  });

  test('1. shareHistoryService validates URLs strictly, strips ?v= keys, requires auth, and handles missing tables gracefully', async () => {
    assert.equal(normalizeShareUrlKey('javascript:alert(1)'), '');
    assert.equal(normalizeShareUrlKey('data:text/html,hi'), '');
    assert.equal(
      normalizeShareUrlKey('https://api.spray.land/share/land/GLAND-ABC123/?v=999'),
      'https://api.spray.land/share/land/gland-abc123'
    );

    const bad = normalizeShareHistoryEntry({ shareUrl: 'javascript:evil()' });
    assert.equal(bad, null);

    const cleaned = normalizeShareHistoryEntry({
      kind: 'LAND',
      title: '  Prometheus\nFire  ',
      shareUrl: 'https://api.spray.land/share/land/GLAND-9R1652ZV?v=123',
      previewImageUrl: 'javascript:bad()',
      parcelId: 'gland-9r1652zv',
      lastPlatform: 'X'
    });
    assert.ok(cleaned);
    assert.equal(cleaned.kind, 'land');
    assert.equal(cleaned.title, 'Prometheus Fire');
    assert.equal(cleaned.previewImageUrl, '');
    assert.equal(cleaned.parcelId, 'GLAND-9R1652ZV');
    assert.equal(cleaned.lastPlatform, 'x');

    const missingTableDb = {
      all: async () => {
        throw new Error('SQLITE_ERROR: no such table: user_share_history');
      },
      run: async () => {
        throw new Error('SQLITE_ERROR: no such table: user_share_history');
      }
    };
    assert.deepEqual(await listUserShareHistory(missingTableDb, 'u-1'), []);
    assert.deepEqual(
      await upsertUserShareHistory(missingTableDb, {
        userSub: 'u-1',
        item: { shareUrl: 'https://spray.land/?land=GLAND-1', title: 'Test' }
      }),
      { ok: true, syncedCount: 0, items: [] }
    );
    assert.deepEqual(await deleteUserShareHistory(missingTableDb, { userSub: 'u-1' }), {
      ok: true,
      items: []
    });

    await assert.rejects(
      () => upsertUserShareHistory(missingTableDb, { userSub: '' }),
      (err) => err?.statusCode === 401
    );
    await assert.rejects(
      () => deleteUserShareHistory(missingTableDb, { userSub: '' }),
      (err) => err?.statusCode === 401
    );
  });

  test('2. GET/POST/DELETE /api/profile/share-history enforces auth, isolates users, deduplicates ?v=, prunes to 18, and clears cleanly', async () => {
    const unauthGet = await fetch(`${baseUrl}/api/profile/share-history`);
    const unauthPost = await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item: { shareUrl: 'https://spray.land/' } })
    });
    const unauthDel = await fetch(`${baseUrl}/api/profile/share-history`, { method: 'DELETE' });
    assert.equal(unauthGet.status, 401);
    assert.equal(unauthPost.status, 401);
    assert.equal(unauthDel.status, 401);

    const userA = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devProfile: { email: 'sharea@graffiland.test', name: 'Share A' } })
    }).then((r) => r.json());
    const userB = await fetch(`${baseUrl}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ devProfile: { email: 'shareb@graffiland.test', name: 'Share B' } })
    }).then((r) => r.json());
    assert.ok(userA.token && userB.token);

    const t0 = Date.now() - 60_000;
    const post1 = await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        items: [
          {
            kind: 'land',
            parcelId: 'GLAND-ALPHA1',
            title: 'Alpha Plaza',
            shareUrl: 'https://api.spray.land/share/land/GLAND-ALPHA1?v=1',
            lastPlatform: 'x',
            sharedAt: t0
          },
          {
            kind: 'page',
            title: 'XSS attempt',
            shareUrl: 'javascript:alert(1)'
          }
        ]
      })
    }).then((r) => r.json());
    assert.equal(post1.ok, true);
    assert.equal(post1.syncedCount, 1);
    assert.equal(post1.items.length, 1);
    assert.equal(post1.items[0].shareCount, 1);

    // Repeating the same timestamp is idempotent (no double-counting shareCount)
    const postSame = await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        item: {
          kind: 'land',
          parcelId: 'GLAND-ALPHA1',
          title: 'Alpha Plaza',
          shareUrl: 'https://api.spray.land/share/land/GLAND-ALPHA1?v=2',
          lastPlatform: 'x',
          sharedAt: t0
        }
      })
    }).then((r) => r.json());
    assert.equal(postSame.items.length, 1);
    assert.equal(postSame.items[0].shareCount, 1);

    // Newer timestamp updates platform/title and increments shareCount
    const postNewer = await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({
        item: {
          kind: 'land',
          parcelId: 'GLAND-ALPHA1',
          title: 'Alpha Plaza Renamed',
          shareUrl: 'https://api.spray.land/share/land/GLAND-ALPHA1?v=3',
          lastPlatform: 'instagram',
          sharedAt: t0 + 10_000
        }
      })
    }).then((r) => r.json());
    assert.equal(postNewer.items.length, 1);
    assert.equal(postNewer.items[0].title, 'Alpha Plaza Renamed');
    assert.equal(postNewer.items[0].lastPlatform, 'instagram');
    assert.equal(postNewer.items[0].shareCount, 2);

    // Per-user isolation: userB sees empty history and deleting userB never touches userA
    const bGet = await fetch(`${baseUrl}/api/profile/share-history`, {
      headers: { Authorization: `Bearer ${userB.token}` }
    }).then((r) => r.json());
    assert.equal(bGet.items.length, 0);
    await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userB.token}` }
    });

    // Overflow > MAX_SHARE_HISTORY_ITEMS (18) prunes oldest rows automatically
    const batch = Array.from({ length: 20 }, (_, i) => ({
      kind: 'sculpture',
      sculptureId: `sc-${i}`,
      title: `Art ${i}`,
      shareUrl: `https://api.spray.land/share/sculpture/sc-${i}`,
      lastPlatform: 'copy',
      sharedAt: t0 + (i + 1) * 1000
    }));
    const overflow = await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userA.token}` },
      body: JSON.stringify({ items: batch })
    }).then((r) => r.json());
    assert.equal(overflow.items.length, MAX_SHARE_HISTORY_ITEMS);
    assert.equal(overflow.items[0].title, 'Art 19');

    // Single-item delete by URL key
    const delOne = await fetch(
      `${baseUrl}/api/profile/share-history?id=${encodeURIComponent('https://api.spray.land/share/sculpture/sc-19')}`,
      {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${userA.token}` }
      }
    ).then((r) => r.json());
    assert.equal(delOne.items.length, MAX_SHARE_HISTORY_ITEMS - 1);
    assert.equal(delOne.items.some((x) => x.sculptureId === 'sc-19'), false);

    // Full clear
    const delAll = await fetch(`${baseUrl}/api/profile/share-history`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userA.token}` }
    }).then((r) => r.json());
    assert.deepEqual(delAll.items, []);
  });

  test('3. Client mergeShareHistoryLists, reconcileShareHistoryOwner & syncShareHistoryWithAccount preserve guest shares and isolate switched accounts', async () => {
    dom.window.localStorage.clear();
    const sh = await loadJsxModule('client/src/utils/shareHistory.js');

    // Guest shares one item prior to login
    sh.recordSharedItem(
      {
        kind: 'land',
        parcelId: 'GLAND-GUEST1',
        title: 'Guest Spot',
        shareUrl: 'https://api.spray.land/share/land/GLAND-GUEST1',
        sharedAt: 1700000002000
      },
      'copy'
    );

    const uploadedBatches = [];
    const mockApiA = {
      getShareHistory: async () => ({
        ok: true,
        items: [
          {
            kind: 'sculpture',
            sculptureId: 'sc-phone',
            title: 'Phone Sculpture',
            shareUrl: 'https://api.spray.land/share/sculpture/sc-phone',
            lastPlatform: 'instagram',
            sharedAt: 1700000003000,
            shareCount: 2
          }
        ]
      }),
      syncShareHistory: async ({ items }) => {
        uploadedBatches.push(items);
        return {
          ok: true,
          items: [
            {
              kind: 'sculpture',
              sculptureId: 'sc-phone',
              title: 'Phone Sculpture',
              shareUrl: 'https://api.spray.land/share/sculpture/sc-phone',
              lastPlatform: 'instagram',
              sharedAt: 1700000003000,
              shareCount: 2
            },
            ...items
          ]
        };
      }
    };

    const resA = await sh.syncShareHistoryWithAccount('user-a', mockApiA);
    assert.equal(resA.synced, true);
    assert.equal(uploadedBatches.length, 1);
    assert.equal(uploadedBatches[0].length, 1);
    assert.equal(uploadedBatches[0][0].parcelId, 'GLAND-GUEST1');
    assert.deepEqual(
      resA.items.map((x) => x.title),
      ['Phone Sculpture', 'Guest Spot']
    );

    // Switching from user-a to user-b wipes user-a's cached items BEFORE uploading to user-b
    const uploadedToB = [];
    const resB = await sh.syncShareHistoryWithAccount('user-b', {
      getShareHistory: async () => ({ ok: true, items: [] }),
      syncShareHistory: async ({ items }) => {
        uploadedToB.push(...items);
        return { ok: true, items };
      }
    });
    assert.equal(resB.synced, true);
    assert.equal(uploadedToB.length, 0);
    assert.deepEqual(resB.items, []);

    // Pure merge helper deduplicates across ?v= and keeps newer metadata
    const merged = sh.mergeShareHistoryLists(
      [
        {
          title: 'Old Name',
          shareUrl: 'https://api.spray.land/share/land/GLAND-Z?v=1',
          lastPlatform: 'copy',
          sharedAt: 1000
        }
      ],
      [
        {
          title: 'New Name',
          shareUrl: 'https://api.spray.land/share/land/GLAND-Z?v=2',
          lastPlatform: 'x',
          sharedAt: 2000,
          shareCount: 3
        }
      ]
    );
    assert.equal(merged.length, 1);
    assert.equal(merged[0].title, 'New Name');
    assert.equal(merged[0].lastPlatform, 'x');
    assert.equal(merged[0].shareCount, 3);
  });

  test('4. ShareHubModal renders Synced badge for signed-in users, pushes shares, and syncs Clear without resurrecting items', async () => {
    dom.window.localStorage.clear();
    const { default: ShareHubModal } = await loadJsxModule('client/src/components/ShareHubModal.jsx');
    const calls = { get: 0, post: [], del: 0 };
    const remoteItems = [
      {
        id: 'https://api.spray.land/share/land/gland-other',
        kind: 'land',
        parcelId: 'GLAND-OTHER',
        title: 'Synced Desktop Land',
        shareUrl: 'https://api.spray.land/share/land/GLAND-OTHER',
        lastPlatform: 'x',
        sharedAt: Date.now() - 120_000,
        shareCount: 1
      }
    ];
    const mockApi = {
      getShareHistory: async () => {
        calls.get += 1;
        return { ok: true, items: [...remoteItems] };
      },
      syncShareHistory: async ({ item, items }) => {
        calls.post.push({ item, items });
        const added = item ? [item] : items || [];
        return { ok: true, items: [...added, ...remoteItems] };
      },
      deleteShareHistory: async () => {
        calls.del += 1;
        remoteItems.length = 0;
        return { ok: true, items: [] };
      }
    };

    const view = RTL.render(
      React.createElement(ShareHubModal, {
        listenGlobal: false,
        user: { id: 'user-sync-ui' },
        apiClient: mockApi,
        target: {
          kind: 'land',
          parcelId: 'GLAND-CURRENT',
          title: 'Current Land',
          shareUrl: 'https://api.spray.land/share/land/GLAND-CURRENT'
        },
        onClose: () => {}
      })
    );

    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('share-hub-history-synced'));
      assert.ok(view.baseElement.textContent.includes('Synced Desktop Land'));
    });
    assert.equal(calls.get, 1, 'Initial mount should deduplicate into a single GET request');

    // Copy current link -> pushes item to account API
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('share-hub-copy-link-btn'));
      await new Promise((r) => setTimeout(r, 15));
    });
    assert.ok(
      calls.post.some((p) => p.item?.parcelId === 'GLAND-CURRENT'),
      'Copying a share link while signed in must push to account sync API'
    );

    // Clear removes history locally AND calls DELETE /api/profile/share-history
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('share-hub-history-clear-btn'));
      await new Promise((r) => setTimeout(r, 15));
    });
    assert.equal(calls.del, 1);
    assert.ok(view.getByTestId('share-hub-history-empty'));
    RTL.cleanup();
  });

  test('5. Remaining views route share clicks to unified Share Hub with ShareIcon and D1 migration 0028 is wired everywhere', async () => {
    const upgradedFiles = [
      'client/src/components/studio/ARLandInspectorPanel.jsx',
      'client/src/components/studio/MobileMapSheet.jsx',
      'client/src/components/AddLandItemModal.jsx',
      'client/src/components/DesktopLandBuilderPanel.jsx',
      'client/src/components/GovernancePanel.jsx',
      'client/src/components/LandArchiveModal.jsx',
      'client/src/components/MapView.jsx'
    ];
    for (const rel of upgradedFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      assert.equal(
        /CopyLinkIcon|buildCopyLinkIconSvgHtml/.test(src),
        false,
        `${rel} should use ShareIcon instead of legacy CopyLinkIcon`
      );
      assert.match(src, /openShareHub/, `${rel} must route share buttons to openShareHub`);
      assert.match(
        src,
        /ShareIcon|buildShareIconSvgHtml/,
        `${rel} must render vector ShareIcon`
      );
    }

    // Behavioral check on ARLandInspectorPanel, AddLandItemModal & LandArchiveModal
    const events = [];
    const onHub = (ev) => events.push(ev.detail);
    dom.window.addEventListener('sprayland:open-share-hub', onHub);
    try {
      const { default: ARLandInspectorPanel } = await loadJsxModule(
        'client/src/components/studio/ARLandInspectorPanel.jsx'
      );
      const arView = RTL.render(
        React.createElement(ARLandInspectorPanel, {
          land: { parcelId: 'GLAND-AR99', customName: 'AR Plaza', isInside: true, sculptures: [] },
          onClose: () => {}
        })
      );
      RTL.fireEvent.click(arView.getByTestId('ar-land-copy-link-btn'));
      assert.equal(events.at(-1)?.kind, 'land');
      assert.equal(events.at(-1)?.parcelId, 'GLAND-AR99');
      assert.match(events.at(-1)?.shareUrl || '', /\/share\/land\/GLAND-AR99/);
      RTL.cleanup();

      const { default: AddLandItemModal } = await loadJsxModule(
        'client/src/components/AddLandItemModal.jsx'
      );
      const addView = RTL.render(
        React.createElement(AddLandItemModal, {
          parcel: { parcelId: 'GLAND-ADD99', customName: 'Sky Yard' },
          user: { id: 'u-1', username: 'bigdog' },
          onClose: () => {}
        })
      );
      RTL.fireEvent.click(addView.getByTestId('add-item-header-copy-link-btn'));
      assert.equal(events.at(-1)?.parcelId, 'GLAND-ADD99');
      assert.match(events.at(-1)?.shareUrl || '', /\/share\/land\/GLAND-ADD99/);
      RTL.cleanup();

      const { default: LandArchiveModal } = await loadJsxModule(
        'client/src/components/LandArchiveModal.jsx'
      );
      const prevFetch = globalThis.fetch;
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ archivedParcels: [], stats: {} }), { status: 200 });
      try {
        const archView = RTL.render(React.createElement(LandArchiveModal, { onClose: () => {} }));
        RTL.fireEvent.click(archView.getByTestId('archive-header-copy-link-btn'));
        assert.equal(events.at(-1)?.title, 'SPRAY.LAND Land Archive');
        RTL.cleanup();
      } finally {
        globalThis.fetch = prevFetch;
      }
    } finally {
      dom.window.removeEventListener('sprayland:open-share-hub', onHub);
    }

    // Verify DesktopHub passes user={user} via App.jsx and routes handleCopyParcelShareLink through openShareHub
    const appSrc = fs.readFileSync(path.join(ROOT, 'client/src/App.jsx'), 'utf8');
    assert.match(appSrc, /<ShareHubModal\s+user=\{user\}\s*\/>/);
    const hubSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/DesktopHub.jsx'), 'utf8');
    assert.match(
      hubSrc,
      /const handleCopyParcelShareLink = useCallback\([\s\S]{0,650}openShareHub\(/
    );

    // Verify D1 migration 0028 + schema parity + Worker routes + Canary deploy workflow
    assert.ok(fs.existsSync(path.join(ROOT, 'worker/migrations/0028_user_share_history.sql')));
    const dbSrc = fs.readFileSync(path.join(ROOT, 'server/db.mjs'), 'utf8');
    const schemaSrc = fs.readFileSync(path.join(ROOT, 'worker/schema.sql'), 'utf8');
    const workerSrc = fs.readFileSync(path.join(ROOT, 'worker/src/index.js'), 'utf8');
    const canarySrc = fs.readFileSync(path.join(ROOT, '.github/workflows/cd-canary.yml'), 'utf8');
    assert.match(dbSrc, /CREATE TABLE IF NOT EXISTS user_share_history/);
    assert.match(schemaSrc, /CREATE TABLE IF NOT EXISTS user_share_history/);
    assert.match(workerSrc, /pathname === '\/api\/profile\/share-history' && request\.method === 'GET'/);
    assert.match(workerSrc, /pathname === '\/api\/profile\/share-history' && request\.method === 'POST'/);
    assert.match(workerSrc, /pathname === '\/api\/profile\/share-history' && request\.method === 'DELETE'/);
    assert.match(canarySrc, /0028_user_share_history\.sql/);
  });
});
