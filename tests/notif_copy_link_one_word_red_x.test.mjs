import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function countWords(text) {
  const cleaned = String(text || '')
    .replace(/\p{Extended_Pictographic}|\uFE0F|\u200D|[✓✕×→←↗]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 0;
  return cleaned.split(' ').length;
}

describe('Copy-link emoji buttons, one-word labels, and red ❌ close icons', () => {
  let dom;
  let tmpDir;
  let React;
  let RTL;
  let origFetch;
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
            build.onResolve({ filter: /(\?url|\.css)$/ }, (args) => ({
              path: args.path,
              namespace: 'stub-asset'
            }));
            build.onLoad({ filter: /.*/, namespace: 'stub-asset' }, () => ({
              contents: 'export default "";',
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
    tmpDir = fs.mkdtempSync(path.join(ROOT, '.tmp-notif-link-redx-'));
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
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.SVGElement = dom.window.SVGElement;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
  });

  after(() => {
    globalThis.fetch = origFetch;
    try {
      RTL?.cleanup?.();
    } catch {
      // ignore
    }
    try {
      dom?.window?.close?.();
    } catch {
      // ignore
    }
    try {
      if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  test('compactNotifActionLabel and resolveNotificationShareLinks normalize legacy labels & URLs', async () => {
    const { compactNotifActionLabel, isDeletedArtworkNotification, resolveNotificationShareLinks } =
      await loadJsxModule('client/src/components/NotificationCenter.jsx');

    assert.equal(compactNotifActionLabel('Rename Land'), 'Rename');
    assert.equal(compactNotifActionLabel('✏️ Rename Land →'), 'Rename');
    assert.equal(compactNotifActionLabel('Go to Land →'), 'Land');
    assert.equal(compactNotifActionLabel('Open Land'), 'Land');
    assert.equal(compactNotifActionLabel('View Art'), 'Art');
    assert.equal(compactNotifActionLabel('Review in Governance →'), 'Review');
    assert.equal(compactNotifActionLabel('Re-pair Now'), 'Re-pair');
    assert.equal(compactNotifActionLabel('Sign Terms & Opt In'), 'Sign');
    assert.equal(compactNotifActionLabel('View Screenshot'), 'View');
    assert.equal(compactNotifActionLabel('Open Land Chat'), 'Chat');
    assert.equal(compactNotifActionLabel('Navigate to Land'), 'Navigate');
    assert.equal(compactNotifActionLabel('Inspect Land'), 'Inspect');
    assert.equal(compactNotifActionLabel('Clear All'), 'Clear');

    const landLinks = resolveNotificationShareLinks({
      parcelId: 'GLAND-PREMIUM1',
      actionType: 'open_land_manage',
      meta: { landTitle: 'PREMIUM' }
    });
    assert.equal(landLinks.primary?.kind, 'land');
    assert.match(landLinks.primary?.url || '', /\/share\/land\/GLAND-PREMIUM1\?slug=premium$/);
    assert.equal(landLinks.secondary, null);

    const dualLinks = resolveNotificationShareLinks({
      parcelId: 'GLAND-DUAL1',
      sculptureId: 'sc-99',
      actionType: 'open_land',
      meta: { landTitle: 'Obelisk', sculptureTitle: 'Gold Spire' }
    });
    assert.equal(dualLinks.primary?.kind, 'land');
    assert.equal(dualLinks.secondary?.kind, 'art');
    assert.match(dualLinks.secondary?.url || '', /\/share\/sculpture\/sc-99$/);

    const repairLinks = resolveNotificationShareLinks({
      actionType: 'open_pair_mobile',
      meta: { needsRepair: true, url: 'javascript:alert(1)' }
    });
    assert.equal(repairLinks.primary, null);
    assert.equal(repairLinks.secondary, null);

    // Approved "Delete Artwork" suppresses stale sculpture share link while preserving Land share link
    const deletedApproved = {
      title: '✅ Approved: Delete Artwork',
      message: '"Delete Artwork" was approved on "Quartz".',
      parcelId: 'GLAND-QUARTZ1',
      sculptureId: 'sc-deleted-1',
      actionType: 'open_land',
      meta: { landTitle: 'Quartz', parcelUrl: '?parcel=GLAND-QUARTZ1', sculptureUrl: '?sculpture=sc-deleted-1' }
    };
    assert.equal(isDeletedArtworkNotification(deletedApproved), true);
    const deletedLinks = resolveNotificationShareLinks(deletedApproved, {
      artHref: '?sculpture=sc-deleted-1',
      parcelHref: '?parcel=GLAND-QUARTZ1'
    });
    assert.equal(deletedLinks.primary?.kind, 'land');
    assert.equal(deletedLinks.secondary, null, 'Deleted artwork must not expose a dead art share link');

    // Pending delete approval keeps preview & sculpture links untouched until actually approved
    assert.equal(
      isDeletedArtworkNotification({
        title: '✍️ Approval needed: Delete Artwork',
        actionType: 'open_land_approval',
        parcelId: 'GLAND-QUARTZ1',
        sculptureId: 'sc-still-alive',
        meta: { action: 'delete_sculpture', requestStatus: 'pending' }
      }),
      false
    );
  });

  test('NotificationCenter renders 🔗 copy-link buttons, one-word labels, and red ❌ close/dismiss icons', async () => {
    const { default: NotificationCenter } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );

    const copiedTexts = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          copiedTexts.push(text);
        }
      },
      configurable: true
    });

    const nowIso = new Date().toISOString();
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/notifications')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            notifications: [
              {
                id: 'n-land-mint',
                read: false,
                category: 'land_activity',
                severity: 'success',
                title: '🏗️ Land minted: "PREMIUM"',
                message: '"PREMIUM" is now minted and live on the map.',
                parcelId: 'GLAND-PREMIUM1',
                actionType: 'open_land_manage',
                actionLabel: 'Rename Land',
                createdAt: nowIso,
                meta: {
                  landMinted: true,
                  landTitle: 'PREMIUM',
                  parcelUrl: '?parcel=GLAND-PREMIUM1'
                }
              },
              {
                id: 'n-dual-art',
                read: false,
                category: 'land_activity',
                severity: 'success',
                title: '✅ Approved & minted: Obelisk',
                message: '"Obelisk" was approved and minted on "Plaza".',
                parcelId: 'GLAND-PLAZA9',
                sculptureId: 'sc-obelisk-1',
                actionType: 'open_land',
                actionLabel: 'Go to Land',
                createdAt: nowIso,
                meta: {
                  landTitle: 'Plaza',
                  sculptureTitle: 'Obelisk',
                  parcelUrl: '?parcel=GLAND-PLAZA9',
                  sculptureUrl: '?sculpture=sc-obelisk-1'
                }
              },
              {
                id: 'n-repair',
                read: false,
                category: 'land_activity',
                severity: 'warning',
                title: '🔗 Re-pair needed',
                message: 'Your previous pairing expired.',
                actionType: 'open_pair_mobile',
                actionLabel: 'Re-pair Now',
                createdAt: nowIso,
                meta: { needsRepair: true }
              }
            ],
            unreadCount: 3,
            preferences: {}
          })
        };
      }
      if (s.includes('/api/signatures/requests')) {
        return { ok: true, status: 200, json: async () => ({ requests: [] }) };
      }
      if (s.includes('/api/governance/proposals')) {
        return { ok: true, status: 200, json: async () => ({ proposals: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    const actions = [];
    const view = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-1', name: 'Tester', username: 'tester' },
        variant: 'desktop',
        usePortal: false,
        onAction: (item) => actions.push(item)
      })
    );

    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    });

    const renameBtn = await RTL.waitFor(() => view.getByTestId('notif-rename-land-btn'));
    assert.equal(countWords(renameBtn.textContent), 1, `Expected 1 word, got "${renameBtn.textContent}"`);
    assert.match(renameBtn.textContent, /Rename/);

    const landPill = view.getByTestId('notif-land-link');
    assert.equal(landPill.textContent.trim(), '', 'Standalone Go to Land button should be icon-only');
    assert.ok(landPill.classList.contains('btn'), 'Go to Land pill should use button styling');
    assert.match(landPill.querySelector('img')?.getAttribute('src') || '', /1f5fa/);
    assert.match(landPill.getAttribute('aria-label') || '', /Go to Land/i);

    const goLandBtn = view.getByTestId('notif-go-to-land-btn');
    assert.equal(goLandBtn.textContent.trim(), '', 'Primary Go to Land button should be icon-only');
    assert.match(goLandBtn.querySelector('img')?.getAttribute('src') || '', /1f5fa/);
    assert.match(goLandBtn.getAttribute('aria-label') || '', /Go to Land/i);

    const artLink = view.getByTestId('notif-art-link');
    assert.equal(artLink.textContent.trim(), '', 'View Art button should be icon-only');
    assert.ok(artLink.classList.contains('btn'), 'View Art should be styled as a button');
    assert.match(artLink.querySelector('img')?.getAttribute('src') || '', /1f440/);
    assert.match(artLink.getAttribute('aria-label') || '', /View Art/i);

    // Dual-link alert groups each 🔗 copy icon directly beside its matching 🗺️ Land or 👀 Art button
    const landPair = goLandBtn.closest('[data-testid="notif-land-action-pair"]');
    assert.ok(landPair, 'Go to Land button should be wrapped in notif-land-action-pair with its copy icon');
    assert.ok(
      landPair.querySelector('[data-testid="notif-copy-link-btn"][data-share-kind="land"]'),
      'Land copy icon should sit inside the Land action pair capsule'
    );
    const artPair = artLink.closest('[data-testid="notif-art-action-pair"]');
    assert.ok(artPair, 'View Art button should be wrapped in notif-art-action-pair with its copy icon');
    assert.ok(
      artPair.querySelector('[data-testid="notif-copy-secondary-link-btn"][data-share-kind="art"]'),
      'Art copy icon should sit inside the Art action pair capsule'
    );

    const repairBtn = view.getByTestId('notif-repair-btn');
    assert.equal(countWords(repairBtn.textContent), 1, `Expected 1 word, got "${repairBtn.textContent}"`);
    assert.match(repairBtn.textContent, /Re-pair/);

    const clearBtn = view.getByTestId('notif-clear-all-btn');
    assert.equal(countWords(clearBtn.textContent), 1, `Expected 1 word, got "${clearBtn.textContent}"`);
    assert.match(clearBtn.textContent, /Clear/);

    // Copy link buttons exist on shareable cards (2 primary + 1 secondary on dual card), NOT on repair card
    const primaryCopyBtns = view.getAllByTestId('notif-copy-link-btn');
    assert.equal(primaryCopyBtns.length, 2, 'Only the 2 shareable notifications should have a copy-link button');
    const secondaryCopyBtns = view.getAllByTestId('notif-copy-secondary-link-btn');
    assert.equal(secondaryCopyBtns.length, 1, 'Dual land+art notification exposes secondary art copy-link button');

    // Verify link emoji SVG (1f517.svg) renders inside the button
    const linkImg = primaryCopyBtns[0].querySelector('img');
    assert.ok(linkImg && linkImg.getAttribute('src')?.includes('1f517'), 'Expected 🔗 XeroIcon inside copy button');

    // Clicking copy-link copies the share URL, flips to confirmed, and does NOT trigger row navigation
    await RTL.act(async () => {
      RTL.fireEvent.click(primaryCopyBtns[0]);
    });
    assert.equal(actions.length, 0, 'Copy-link click must not trigger card navigation');
    assert.equal(copiedTexts.length, 1);
    assert.match(copiedTexts[0], /\/share\/land\/GLAND-PREMIUM1\?slug=premium$/);
    assert.ok(primaryCopyBtns[0].classList.contains('is-copy-confirmed'));
    assert.equal(primaryCopyBtns[0].textContent.trim(), '✓');

    // Secondary copy button copies sculpture OG share link
    await RTL.act(async () => {
      RTL.fireEvent.click(secondaryCopyBtns[0]);
    });
    assert.match(copiedTexts[1], /\/share\/sculpture\/sc-obelisk-1$/);

    // Header tabs: Inbox includes 📥 emoji, Settings gear ⚙️ is icon-only with accessible label/alt
    const inboxTab = view.getByTestId('notif-tab-inbox');
    assert.match(inboxTab.textContent, /Inbox/);
    assert.match(inboxTab.querySelector('img')?.getAttribute('src') || '', /1f4e5/);
    const settingsTab = view.getByTestId('notif-tab-settings');
    assert.equal(settingsTab.textContent.trim(), '', 'Settings gear tab should omit the word Settings');
    assert.equal(settingsTab.getAttribute('aria-label'), 'Settings');
    assert.equal(settingsTab.getAttribute('title'), 'Settings');
    assert.match(settingsTab.querySelector('img')?.getAttribute('src') || '', /2699/);
    assert.equal(settingsTab.querySelector('img')?.getAttribute('alt'), 'Settings');

    // Drawer header close X AND per-card dismiss X are BOTH red ❌ (274c.svg)
    const closeBtn = view.getByRole('button', { name: 'Close notifications' });
    assert.ok(closeBtn.classList.contains('is-red-close-btn'));
    assert.match(closeBtn.querySelector('img')?.getAttribute('src') || '', /274c/);

    const dismissBtns = view.getAllByRole('button', { name: 'Dismiss notification' });
    assert.equal(dismissBtns.length, 3);
    for (const btn of dismissBtns) {
      assert.ok(btn.classList.contains('is-red-close-btn'));
      assert.match(btn.querySelector('img')?.getAttribute('src') || '', /274c/);
    }

    RTL.cleanup();
  });

  test('MobilePairApprovalDropdown renders red ❌ close button, one-word buttons, and 🔗 copy links', async () => {
    const { default: MobilePairApprovalDropdown } = await loadJsxModule(
      'client/src/components/studio/MobilePairApprovalDropdown.jsx'
    );

    const copiedTexts = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          copiedTexts.push(text);
        }
      },
      configurable: true
    });

    const pendingItem = {
      id: 'sig-1',
      status: 'pending',
      action: 'create_sculpture',
      parcelId: 'GLAND-PAIR42',
      landDisplayName: 'Skyline',
      summaryTitle: 'Place Pillar',
      agentName: 'helper-bot',
      expiresAt: new Date(Date.now() + 15 * 60000).toISOString()
    };
    const historyItem = {
      id: 'sig-hist-1',
      status: 'executed',
      action: 'create_sculpture',
      parcelId: 'GLAND-PAIR42',
      sculptureId: 'sc-pillar-7',
      landDisplayName: 'Skyline',
      summaryTitle: 'Place Pillar',
      agentName: 'helper-bot',
      updatedAt: new Date().toISOString()
    };

    const view = RTL.render(
      React.createElement(MobilePairApprovalDropdown, {
        open: true,
        activeTab: 'pending',
        onSelectTab: () => {},
        onClose: () => {},
        user: { id: 'u-1', name: 'Owner', username: 'owner' },
        pendingSignatures: [pendingItem],
        signatureHistory: [historyItem],
        onMobileSignPending: async () => ({ ok: true }),
        onMobileRejectPending: () => {},
        onPreviewPending: () => {},
        onNavigateToLand: () => {},
        onRefreshSignatures: () => {}
      })
    );

    const closeBtn = view.getByRole('button', { name: 'Close Pairing and Approvals' });
    assert.ok(closeBtn.classList.contains('is-red-close-btn'));
    assert.match(closeBtn.querySelector('img')?.getAttribute('src') || '', /274c/);

    const approveBtn = view.getByRole('button', { name: /^✅?\s*Approve$/i });
    assert.equal(countWords(approveBtn.textContent), 1);
    const rejectBtn = view.getByRole('button', { name: /Reject$/i });
    assert.equal(countWords(rejectBtn.textContent), 1);

    const pendingCopyBtn = view.getByTestId('mobile-approval-copy-link-btn');
    assert.match(pendingCopyBtn.querySelector('img')?.getAttribute('src') || '', /1f517/);
    await RTL.act(async () => {
      RTL.fireEvent.click(pendingCopyBtn);
    });
    assert.match(copiedTexts[0], /\/share\/land\/GLAND-PAIR42\?slug=skyline$/);
    RTL.cleanup();

    const histView = RTL.render(
      React.createElement(MobilePairApprovalDropdown, {
        open: true,
        activeTab: 'history',
        onSelectTab: () => {},
        onClose: () => {},
        user: { id: 'u-1', name: 'Owner', username: 'owner' },
        pendingSignatures: [],
        signatureHistory: [historyItem],
        onMobileSignPending: async () => ({ ok: true }),
        onMobileRejectPending: () => {},
        onNavigateToLand: () => {},
        onRefreshSignatures: () => {}
      })
    );
    const histGoBtn = histView.getByTestId('mobile-history-go-land-btn');
    assert.equal(histGoBtn.textContent.trim(), '', 'Mobile history Go to Land should be icon-only');
    assert.match(histGoBtn.querySelector('img')?.getAttribute('src') || '', /1f5fa/);
    assert.match(histGoBtn.getAttribute('aria-label') || '', /Go to Land/i);
    const histCopyBtn = histView.getByTestId('mobile-history-copy-link-btn');
    await RTL.act(async () => {
      RTL.fireEvent.click(histCopyBtn);
    });
    assert.match(copiedTexts[1], /\/share\/sculpture\/sc-pillar-7$/);
    RTL.cleanup();

    // Executed delete_sculpture history item copies the Land link (never the deleted sculpture link)
    const deletedHistView = RTL.render(
      React.createElement(MobilePairApprovalDropdown, {
        open: true,
        activeTab: 'history',
        onSelectTab: () => {},
        onClose: () => {},
        user: { id: 'u-1', name: 'Owner', username: 'owner' },
        pendingSignatures: [],
        signatureHistory: [
          {
            ...historyItem,
            id: 'sig-del-1',
            action: 'delete_sculpture',
            summaryTitle: 'Delete Artwork',
            sculptureId: 'sc-gone-99'
          }
        ],
        onMobileSignPending: async () => ({ ok: true }),
        onMobileRejectPending: () => {},
        onNavigateToLand: () => {},
        onRefreshSignatures: () => {}
      })
    );
    const delCopyBtn = deletedHistView.getByTestId('mobile-history-copy-link-btn');
    assert.equal(delCopyBtn.getAttribute('aria-label'), 'Copy land share link');
    await RTL.act(async () => {
      RTL.fireEvent.click(delCopyBtn);
    });
    assert.match(copiedTexts[2], /\/share\/land\/GLAND-PAIR42\?slug=skyline$/);
    RTL.cleanup();
  });

  test('NotificationCenter hides dead 👀 View Art and art 🔗 copy buttons on Approved: Delete Artwork alerts', async () => {
    const { default: NotificationCenter } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );
    const { notifyLandApprovalExecuted } = await import('../shared/notificationService.mjs');

    // Backend notifyLandApprovalExecuted drops sculptureId/sculptureUrl for delete_sculpture
    let savedRow = null;
    const fakeDb = {
      async get(sql) {
        if (/SELECT \* FROM user_notifications WHERE id = \?/i.test(sql)) return savedRow;
        return null;
      },
      async all() {
        return [];
      },
      async run(sql, params) {
        if (/INSERT\s+INTO\s+user_notifications/i.test(sql)) {
          savedRow = {
            id: params[0],
            user_sub: params[1],
            category: params[2],
            severity: params[3],
            title: params[4],
            message: params[5],
            parcel_id: params[6],
            sculpture_id: params[7],
            action_type: params[8],
            action_label: params[9],
            meta_json: params[10],
            read_at: '',
            dedupe_key: params[11],
            created_at: params[12]
          };
        }
        return { changes: 1 };
      }
    };
    const emitted = await notifyLandApprovalExecuted(fakeDb, {
      userSub: 'u-del-test',
      request: {
        id: 'req-del-42',
        action: 'delete_sculpture',
        parcelId: 'GLAND-QUARTZ1',
        parcelName: 'Quartz',
        sculptureId: 'sc-deleted-42',
        summaryTitle: 'Delete Artwork'
      }
    });
    assert.ok(savedRow, 'Expected notification row to be inserted');
    assert.equal(savedRow.sculpture_id, '');
    assert.equal(emitted?.sculptureId, '');
    assert.equal(emitted?.meta?.sculptureUrl, '');
    assert.equal(emitted?.parcelId, 'GLAND-QUARTZ1');

    // Frontend also hides 👀 + secondary art 🔗 on legacy saved D1 rows that still carry a stale sculptureId
    const nowIso = new Date().toISOString();
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/notifications')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            notifications: [
              {
                id: 'n-del-legacy',
                read: false,
                category: 'land_activity',
                severity: 'success',
                title: '✅ Approved: Delete Artwork',
                message: '"Delete Artwork" was approved on "Quartz".',
                parcelId: 'GLAND-QUARTZ1',
                sculptureId: 'sc-deleted-legacy',
                actionType: 'open_land',
                actionLabel: 'Go to Land',
                createdAt: nowIso,
                meta: {
                  landTitle: 'Quartz',
                  parcelUrl: '?parcel=GLAND-QUARTZ1',
                  sculptureUrl: '?sculpture=sc-deleted-legacy'
                }
              }
            ],
            unreadCount: 1,
            preferences: {}
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ requests: [], proposals: [] }) };
    };

    const view = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-del-test', name: 'Tester', username: 'tester' },
        variant: 'desktop',
        usePortal: false,
        onAction: () => {}
      })
    );
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    });
    await RTL.waitFor(() => assert.ok(view.getByTestId('notif-go-to-land-btn')));
    assert.equal(view.queryByTestId('notif-art-link'), null, 'Deleted artwork row must hide 👀 button');
    assert.equal(
      view.queryByTestId('notif-copy-secondary-link-btn'),
      null,
      'Deleted artwork row must hide dead art 🔗 copy button'
    );
    assert.ok(view.getByTestId('notif-land-action-pair'), 'Valid Land [🗺️ 🔗] pair stays visible');
    assert.equal(view.getAllByTestId('notif-copy-link-btn').length, 1);
    RTL.cleanup();
  });

  test('Modal/view close icons use red ❌ with no leftover emoji="✕" and preserve XLogoIcon share buttons', () => {
    const componentsDir = path.join(ROOT, 'client/src/components');
    const stack = [componentsDir];
    const badFiles = [];
    while (stack.length > 0) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.name.endsWith('.jsx')) {
          const text = fs.readFileSync(full, 'utf8');
          if (text.includes('emoji="✕"')) badFiles.push(path.relative(ROOT, full));
        }
      }
    }
    assert.deepEqual(badFiles, [], `Found non-red emoji="✕" icons in: ${badFiles.join(', ')}`);

    const plotSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/PlotVisitView.jsx'), 'utf8');
    assert.match(plotSrc, /data-testid="plot-share-btn"[\s\S]{0,200}<ShareIcon/);
    assert.match(plotSrc, /is-red-close-btn[\s\S]{0,200}data-testid="plot-close-btn"[\s\S]{0,200}<XeroIcon emoji="❌"/);
    const shareHubSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/ShareHubModal.jsx'), 'utf8');
    assert.match(shareHubSrc, /<XLogoIcon/);

    const landMgmtSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandManagementModal.jsx'),
      'utf8'
    );
    assert.match(landMgmtSrc, /is-red-close-btn[\s\S]{0,160}Close land management[\s\S]{0,120}<XeroIcon emoji="❌"/);

    const profileSrc = fs.readFileSync(path.join(ROOT, 'client/src/components/ProfileModal.jsx'), 'utf8');
    assert.match(profileSrc, /data-testid="profile-land-copy-link-btn"/);
    assert.match(profileSrc, /data-testid="profile-sculpture-copy-link-btn"/);
    assert.match(profileSrc, /data-testid="profile-contrib-copy-link-btn"/);
    assert.match(profileSrc, /data-testid="profile-listing-copy-link-btn"/);
    assert.match(profileSrc, /data-testid="profile-action-copy-link-btn"/);

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.is-red-close-btn\s*\{[\s\S]*?#ff4d6d/);
    assert.match(css, /\.notif-close-btn\s*\{[\s\S]*?#ff4d6d/);
    assert.match(css, /\.notif-dismiss-btn\s*\{[\s\S]*?#ff4d6d/);
    assert.match(css, /\.notif-copy-link-btn\s*\{/);
    assert.match(css, /\.notif-copy-link-btn\.is-copy-confirmed\s*\{/);

    const isoSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/LandIsometricPreview.jsx'),
      'utf8'
    );
    assert.match(isoSrc, /🗺️ Map/);
    assert.match(isoSrc, /📋 Coords/);
  });

  test('Notification dimensions convert dynamically between ft (imperial) and m (metric) on render', async () => {
    const unitsMod = await loadJsxModule('client/src/utils/measurementUnits.js');
    const { default: NotificationCenter } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );
    const { localizeMetricDimensionsInText, setStoredUnitPreference } = unitsMod;

    // Pure helper checks: legacy saved metric strings + exact volume + false-positive guards
    assert.equal(
      localizeMetricDimensionsInText(
        '"PREMIUM" (77×38×159m) is now minted and live on the map.',
        'imperial'
      ),
      '"PREMIUM" (253×125×522ft) is now minted and live on the map.'
    );
    assert.equal(
      localizeMetricDimensionsInText(
        '"PREMIUM" (77×38×159m) is now minted and live on the map.',
        'metric'
      ),
      '"PREMIUM" (77×38×159m) is now minted and live on the map.'
    );
    assert.equal(
      localizeMetricDimensionsInText('"Exact" (10×5×3m) minted.', 'imperial', {
        volume: { widthMeters: 10.4, depthMeters: 5.2, heightMeters: 3.1 }
      }),
      '"Exact" (34×17×10ft) minted.'
    );
    assert.equal(
      localizeMetricDimensionsInText('Plot (10×5m) updated 1m ago, 15m left, 10x10 max, 5mi away', 'imperial'),
      'Plot (33×16ft) updated 1m ago, 15m left, 10x10 max, 5mi away'
    );

    // Verify NotificationCenter renders in ft for imperial and live-switches to m when toggled
    setStoredUnitPreference('imperial');
    const nowIso = new Date().toISOString();
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/notifications')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            notifications: [
              {
                id: 'n-units-1',
                read: false,
                category: 'land_activity',
                severity: 'success',
                title: '🏗️ Land minted: "PREMIUM"',
                message: '"PREMIUM" (77×38×159m) is now minted and live on the map.',
                parcelId: 'GLAND-PREMIUM1',
                actionType: 'open_land_manage',
                actionLabel: 'Rename',
                createdAt: nowIso,
                meta: { landMinted: true, landTitle: 'PREMIUM' }
              }
            ],
            unreadCount: 1,
            preferences: {}
          })
        };
      }
      if (s.includes('/api/signatures/requests')) {
        return { ok: true, status: 200, json: async () => ({ requests: [] }) };
      }
      if (s.includes('/api/governance/proposals')) {
        return { ok: true, status: 200, json: async () => ({ proposals: [] }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    };

    const view = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-units', name: 'Tester', username: 'tester' },
        variant: 'desktop',
        usePortal: false
      })
    );
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    });
    const msgEl = await RTL.waitFor(() => view.getByTestId('notif-item-msg'));
    assert.match(msgEl.textContent, /\(253×125×522ft\)/);

    await RTL.act(async () => {
      setStoredUnitPreference('metric');
    });
    assert.match(view.getByTestId('notif-item-msg').textContent, /\(77×38×159m\)/);

    setStoredUnitPreference('auto');
    RTL.cleanup();
  });
});
