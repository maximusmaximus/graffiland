import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

const ROOT = process.cwd();

describe('NotificationCenter Approve All, Spray-Can Nozzle Pending Animation & Exit Slide-Up', () => {
  let dom;
  let RTL;
  let jsxTmpDir;

  before(async () => {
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
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.matchMedia =
      globalThis.matchMedia ||
      (() => ({
        matches: false,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      }));
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    if (!globalThis.navigator) {
      globalThis.navigator = dom.window.navigator;
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    RTL = await import('@testing-library/react');
    jsxTmpDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-notif-approve-all-'));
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
    if (jsxTmpDir) {
      fs.rmSync(jsxTmpDir, { recursive: true, force: true });
    }
  });

  async function loadJsxModule(relPath) {
    const absIn = path.resolve(ROOT, relPath);
    const outFile = path.join(
      jsxTmpDir,
      `${path.basename(relPath, '.jsx')}-${Date.now()}-${Math.random().toString(16).slice(2)}.mjs`
    );
    await esbuild.build({
      entryPoints: [absIn],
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
          name: 'stub-css-and-url',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, (args) => ({
              path: args.path,
              namespace: 'css-stub'
            }));
            build.onResolve({ filter: /\?url$/ }, () => ({
              path: 'stub-url',
              namespace: 'url-stub'
            }));
            build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
              contents: '',
              loader: 'js'
            }));
            build.onLoad({ filter: /.*/, namespace: 'url-stub' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ]
    });
    return import(`file://${outFile.replace(/\\/g, '/')}`);
  }

  function makePendingReq(id, title, parcelId = 'GLAND-9001') {
    return {
      id,
      status: 'pending',
      action: 'create_sculpture',
      parcelId,
      landDisplayName: 'BUY BITCOIN Harmon',
      summaryTitle: title,
      agentName: 'Spray.land Testing 1',
      expiresAt: new Date(Date.now() + 20 * 60000).toISOString(),
      createdAt: new Date().toISOString()
    };
  }

  test('1. SprayCanPendingLoader renders brand spray-can ONLY (no text) with animated nozzle & 3 spray puffs, and CSS wires exit slide-up collapse', async () => {
    const { default: SprayCanPendingLoader } = await loadJsxModule(
      'client/src/components/SprayCanPendingLoader.jsx'
    );

    const view = RTL.render(React.createElement(SprayCanPendingLoader, { size: 24 }));
    const loader = view.getByTestId('spray-can-pending-loader');
    assert.equal(loader.getAttribute('data-spray-can-only'), 'true');
    assert.equal(loader.querySelectorAll('text').length, 0, 'Spray can loader must contain can only (no wordmark text)');
    assert.ok(loader.querySelector('[data-spray-part="nozzle"]'), 'Must render spray can nozzle');
    assert.ok(loader.querySelector('[data-spray-part="mist"]'), 'Must render spray mist cone from nozzle');
    assert.ok(loader.querySelector('[data-spray-part="puff-1"]'), 'Must render puff 1');
    assert.ok(loader.querySelector('[data-spray-part="puff-2"]'), 'Must render puff 2');
    assert.ok(loader.querySelector('[data-spray-part="puff-3"]'), 'Must render puff 3');
    view.unmount();

    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /@keyframes\s+sprayNozzlePress/);
    assert.match(css, /@keyframes\s+sprayPuffStream1/);
    assert.match(css, /@keyframes\s+sprayPuffStream2/);
    assert.match(css, /@keyframes\s+sprayPuffStream3/);
    assert.match(css, /\.notif-item-slot\.is-exiting\s*\{[\s\S]*grid-template-rows:\s*0fr/);
  });

  test('2. NotificationCenter hides Approve All for 1 item, shows Approve All + "Are you sure?" for >1 items, retries transient failure, and confirms & clears all items', async () => {
    const notifMod = await loadJsxModule('client/src/components/NotificationCenter.jsx');
    const NotificationCenter = notifMod.default;
    const exitMs = notifMod.NOTIF_EXIT_ANIM_MS || 380;

    const req1 = makePendingReq('req-batch-1', 'Place "Ranunculus Bitcoin Pot"');
    const req2 = makePendingReq('req-batch-2', 'Place "Amaryllis Bitcoin Planter"');
    const req3 = makePendingReq('req-batch-3', 'Place "Allium Globe Bitcoin Bowl"');

    const signedOrder = [];
    let req2Attempts = 0;
    const serverConfirmed = new Set();
    const origFetch = globalThis.fetch;

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/mobile-sign') && opts.method === 'POST') {
        const match = u.match(/\/signatures\/requests\/([^/]+)\/mobile-sign/);
        const reqId = match ? decodeURIComponent(match[1]) : '';
        signedOrder.push(reqId);
        // Simulate transient 503 error on first attempt for req-batch-2 to prove retry ensures ALL confirm
        if (reqId === 'req-batch-2' && req2Attempts === 0) {
          req2Attempts += 1;
          return new Response(JSON.stringify({ error: 'Temporary gateway blip' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        serverConfirmed.add(reqId);
        return new Response(
          JSON.stringify({
            ok: true,
            request: { id: reqId, parcelId: 'GLAND-9001', landDisplayName: 'BUY BITCOIN Harmon', status: 'executed' },
            result: { sculpture: { id: `sc-${reqId}`, parcelId: 'GLAND-9001' } },
            notification: {
              id: `notif-done-${reqId}`,
              category: 'land_activity',
              severity: 'success',
              title: `✅ Approved & minted: ${reqId}`,
              message: 'Confirmed on land.',
              parcelId: 'GLAND-9001',
              actionType: 'open_land',
              actionLabel: 'Go to Land',
              meta: { requestId: reqId, approvedAndMinted: true, parcelId: 'GLAND-9001' },
              read: false,
              createdAt: new Date().toISOString()
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/signatures/pending')) {
        const remaining = [req1, req2, req3].filter((r) => !serverConfirmed.has(r.id));
        return new Response(JSON.stringify({ requests: remaining }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications/read')) {
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications')) {
        return new Response(JSON.stringify({ unreadCount: 0, notifications: [] }), {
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
      // 2a) With only 1 pending notification, Approve All must NOT appear
      const singleView = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-owner', name: 'Owner', walletAddress: '0x1111111111111111111111111111111111111111' },
          variant: 'mobile',
          pendingApprovals: [req1]
        })
      );
      await RTL.act(async () => {
        RTL.fireEvent.click(singleView.getByRole('button', { name: /Notifications/i }));
      });
      assert.equal(singleView.queryByTestId('notif-approve-all-btn'), null);
      singleView.unmount();

      // 2b) With 3 pending notifications, Approve All appears -> asks "Are you sure?" -> Cancel -> Confirm -> ALL 3 confirm & clear!
      const resolvedEvents = [];
      const multiView = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-owner', name: 'Owner', walletAddress: '0x1111111111111111111111111111111111111111' },
          variant: 'mobile',
          pendingApprovals: [req1, req2, req3],
          onApprovalResolved: (ev) => resolvedEvents.push(ev)
        })
      );

      await RTL.act(async () => {
        RTL.fireEvent.click(multiView.getByRole('button', { name: /Notifications/i }));
      });

      // Header shows bell emoji only (no visible "Notifications" word) + bare number count pill (no "pending"/"new" word)
      const headerBell = multiView.getByTestId('notif-header-bell');
      assert.equal(headerBell.textContent.trim(), '');
      assert.equal(headerBell.getAttribute('aria-label'), 'Notifications');
      assert.match(headerBell.querySelector('img')?.getAttribute('src') || '', /1f514/);
      const headerTitleEl = multiView.container.querySelector('.notif-header-title');
      assert.doesNotMatch(headerTitleEl?.textContent || '', /Notifications|pending|new|live/i);
      const countPill = multiView.getByTestId('notif-header-count-pill');
      assert.equal(countPill.textContent.trim(), '3');
      assert.equal(countPill.getAttribute('aria-label'), '3 pending');

      // Header pending badge shows animated spray-can pending loader
      assert.ok(multiView.getByTestId('notif-pending-spray-loader'));

      // Approve All button visible for 3 items
      const approveAllBtn = multiView.getByTestId('notif-approve-all-btn');
      assert.match(approveAllBtn.textContent, /Approve All \(3\)/i);

      // Step 1: Click Approve All -> asks "Are you sure?" without signing yet, with full-width 2/3 + 1/3 button classes
      RTL.fireEvent.click(approveAllBtn);
      const confirmBox = multiView.getByTestId('notif-approve-all-confirm');
      assert.match(confirmBox.textContent, /Are you sure\?/i);
      assert.ok(
        multiView.getByTestId('notif-approve-all-confirm-btn').classList.contains('notif-approve-all-confirm-btn')
      );
      assert.ok(
        multiView.getByTestId('notif-approve-all-cancel-btn').classList.contains('notif-approve-all-cancel-btn')
      );
      assert.equal(signedOrder.length, 0, 'Must NOT approve anything before user confirms');

      // Step 2: Cancel closes confirm dialog cleanly
      RTL.fireEvent.click(multiView.getByTestId('notif-approve-all-cancel-btn'));
      assert.equal(multiView.queryByTestId('notif-approve-all-confirm'), null);
      assert.equal(signedOrder.length, 0);

      // Step 3: Re-open and confirm -> approves & confirms ALL 3 items (including transient retry on req2)
      const copiedPayloads = [];
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        value: { writeText: async (text) => copiedPayloads.push(text) },
        configurable: true
      });
      RTL.fireEvent.click(multiView.getByTestId('notif-approve-all-btn'));
      await RTL.act(async () => {
        RTL.fireEvent.click(multiView.getByTestId('notif-approve-all-confirm-btn'));
      });

      await RTL.waitFor(
        () => {
          assert.equal(req2Attempts, 1, 'Transient 503 on req-batch-2 should have triggered a retry');
          assert.equal(serverConfirmed.size, 3);
          assert.equal(resolvedEvents.length, 3);
          const statusBar = multiView.getByTestId('notif-approval-status');
          assert.match(statusBar.textContent, /Approved & confirmed all 3 items/i);
        },
        { timeout: 4000 }
      );

      // Group approval status exposes icon-only 🔗 copy button that copies ALL 3 approved share links
      const batchCopyBtn = multiView.getByTestId('notif-approved-copy-link-btn');
      assert.equal(batchCopyBtn.textContent.trim(), '');
      assert.equal(batchCopyBtn.getAttribute('data-copy-count'), '3');
      assert.match(batchCopyBtn.querySelector('img')?.getAttribute('src') || '', /1f517/);
      assert.match(batchCopyBtn.getAttribute('aria-label') || '', /Copy 3 share links/i);
      await RTL.act(async () => {
        RTL.fireEvent.click(batchCopyBtn);
      });
      assert.equal(copiedPayloads.length, 1);
      assert.match(copiedPayloads[0], /\/share\/sculpture\/sc-req-batch-1/);
      assert.match(copiedPayloads[0], /\/share\/sculpture\/sc-req-batch-2/);
      assert.match(copiedPayloads[0], /\/share\/sculpture\/sc-req-batch-3/);
      assert.equal(batchCopyBtn.textContent.trim(), '✓');

      // After exit animation finishes, all 3 approved cards are cleared completely from Inbox
      await new Promise((r) => setTimeout(r, exitMs + 80));
      assert.equal(multiView.queryAllByTestId('notif-inline-approve-btn').length, 0);
      assert.equal(multiView.container.querySelectorAll('[data-request-id]').length, 0);
      multiView.unmount();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('3. Single approve and reject show spray-can nozzle pending loader, animate card exit for slide-up, and clear item from Inbox', async () => {
    const notifMod = await loadJsxModule('client/src/components/NotificationCenter.jsx');
    const NotificationCenter = notifMod.default;
    const exitMs = notifMod.NOTIF_EXIT_ANIM_MS || 380;

    const reqA = makePendingReq('req-anim-a', 'Place "Neon Bonsai"');
    const reqB = makePendingReq('req-anim-b', 'Place "Crystal Lotus"');

    let resolveApproveA;
    let resolveRejectB;
    const origFetch = globalThis.fetch;

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('req-anim-a/mobile-sign') && opts.method === 'POST') {
        return new Promise((resolve) => {
          resolveApproveA = () =>
            resolve(
              new Response(
                JSON.stringify({
                  ok: true,
                  request: { id: 'req-anim-a', parcelId: 'GLAND-9001', status: 'executed' },
                  result: { sculpture: { id: 'sc-a', parcelId: 'GLAND-9001' } }
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              )
            );
        });
      }
      if (u.includes('req-anim-b/reject') && opts.method === 'POST') {
        return new Promise((resolve) => {
          resolveRejectB = () =>
            resolve(
              new Response(JSON.stringify({ ok: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' }
              })
            );
        });
      }
      if (u.includes('/api/notifications')) {
        return new Response(JSON.stringify({ unreadCount: 0, notifications: [] }), {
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
      function StatefulParentHarness() {
        const [pending, setPending] = React.useState([reqA, reqB]);
        return React.createElement(NotificationCenter, {
          user: { id: 'u-owner', name: 'Owner', walletAddress: '0x1111111111111111111111111111111111111111' },
          variant: 'mobile',
          pendingApprovals: pending,
          onApprovalResolved: (ev) => {
            setPending((prev) => prev.filter((r) => String(r.id) !== String(ev?.requestId || '')));
          }
        });
      }
      const view = RTL.render(React.createElement(StatefulParentHarness));

      await RTL.act(async () => {
        RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
      });

      const cardA = view.container.querySelector('[data-request-id="req-anim-a"]');
      assert.ok(cardA);

      // Click Approve on item A -> shows animated spray-can nozzle loader while pending
      RTL.fireEvent.click(cardA.querySelector('[data-testid="notif-inline-approve-btn"]'));
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('notif-btn-spray-loader'));
        assert.ok(view.getByTestId('notif-row-spray-loader'));
      });

      // Resolve Approve A -> card enters exiting-approved animation state so item B slides up smoothly
      await RTL.act(async () => {
        resolveApproveA();
      });
      await RTL.waitFor(() => {
        const exitingSlot = view.container.querySelector('.notif-item-slot.is-exiting-approved');
        assert.ok(exitingSlot, 'Approved card must enter smooth exiting-approved animation state');
      });

      // Wait for exit animation to complete -> card A is removed cleanly, card B remains at top!
      await new Promise((r) => setTimeout(r, exitMs + 80));
      assert.equal(view.container.querySelector('[data-request-id="req-anim-a"]'), null);
      const cardB = view.container.querySelector('[data-request-id="req-anim-b"]');
      assert.ok(cardB, 'Second notification must remain after first slides up and clears');

      // Click Reject on item B -> shows spray-can pending loader, then enters exiting-rejected state and clears!
      RTL.fireEvent.click(cardB.querySelector('[data-testid="notif-inline-reject-btn"]'));
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('notif-btn-spray-loader'));
      });
      await RTL.act(async () => {
        resolveRejectB();
      });
      await RTL.waitFor(() => {
        const exitingRejectSlot = view.container.querySelector('.notif-item-slot.is-exiting-rejected');
        assert.ok(exitingRejectSlot, 'Rejected card must enter smooth exiting-rejected animation state');
      });

      await new Promise((r) => setTimeout(r, exitMs + 80));
      assert.equal(view.container.querySelector('[data-request-id="req-anim-b"]'), null);
      view.unmount();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('4. MobilePairApprovalDropdown offers Approve All + "Are you sure?" confirmation and spray-can pending loader', async () => {
    const { default: MobilePairApprovalDropdown } = await loadJsxModule(
      'client/src/components/studio/MobilePairApprovalDropdown.jsx'
    );

    const signed = [];
    const req1 = makePendingReq('pair-req-1', 'Place "Lotus Lamp"');
    const req2 = makePendingReq('pair-req-2', 'Place "Pixel Bonsai"');

    const view = RTL.render(
      React.createElement(MobilePairApprovalDropdown, {
        open: true,
        activeTab: 'pending',
        onSelectTab: () => {},
        onClose: () => {},
        user: { id: 'u1', name: 'Owner' },
        pendingSignatures: [req1, req2],
        onMobileSignPending: async (item) => {
          signed.push(item.id);
          return {
            ok: true,
            request: { id: item.id, parcelId: item.parcelId },
            result: { sculpture: { id: `sc-${item.id}`, parcelId: item.parcelId } }
          };
        },
        onMobileRejectPending: async () => {},
        onRefreshSignatures: async () => {}
      })
    );

    const mobileCopied = [];
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      value: { writeText: async (text) => mobileCopied.push(text) },
      configurable: true
    });

    assert.ok(view.getByTestId('mobile-pair-pending-spray-loader'));
    const btn = view.getByTestId('mobile-pair-approve-all-btn');
    RTL.fireEvent.click(btn);
    const confirmBox = view.getByTestId('mobile-pair-approve-all-confirm');
    assert.match(confirmBox.textContent, /Are you sure\?/i);
    assert.equal(signed.length, 0);

    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('mobile-pair-approve-all-confirm-btn'));
    });

    assert.deepEqual(signed, ['pair-req-1', 'pair-req-2']);
    const mobileBannerCopy = view.getByTestId('mobile-approval-banner-copy-link-btn');
    assert.equal(mobileBannerCopy.getAttribute('data-copy-count'), '2');
    await RTL.act(async () => {
      RTL.fireEvent.click(mobileBannerCopy);
    });
    assert.equal(mobileCopied.length, 1);
    assert.match(mobileCopied[0], /\/share\/sculpture\/sc-pair-req-1/);
    assert.match(mobileCopied[0], /\/share\/sculpture\/sc-pair-req-2/);
    view.unmount();
  });

  test('5. CSS enforces single-row header and full-width 2/3 Approve + 1/3 Cancel layout with narrow stacking, and buildBatchApprovalSharePayload deduplicates & skips deleted art', async () => {
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');
    assert.match(css, /\.notif-header\s*\{[^}]*flex-wrap:\s*nowrap/s);
    assert.match(css, /\.notif-approve-all-confirm\s*\{[^}]*width:\s*100%[^}]*container-type:\s*inline-size/s);
    assert.match(
      css,
      /\.notif-approve-all-confirm-actions\s*\{[^}]*display:\s*grid[^}]*grid-template-columns:\s*minmax\(0,\s*2fr\)\s+minmax\(0,\s*1fr\)/s
    );
    assert.match(css, /@container notif-approve-confirm \(max-width:\s*319px\)\s*\{[^}]*grid-template-columns:\s*1fr/s);

    const { buildBatchApprovalSharePayload } = await loadJsxModule('client/src/utils/clipboard.js');
    assert.deepEqual(buildBatchApprovalSharePayload([]), { items: [], count: 0, text: '', title: '' });

    const single = buildBatchApprovalSharePayload(
      [{ action: 'create_sculpture', parcelId: 'GLAND-1', landTitle: 'Quartz', sculptureId: 'sc-1', title: 'Place "Obelisk"' }],
      { apiBase: 'https://spray.land' }
    );
    assert.equal(single.count, 1);
    assert.equal(single.text, 'https://spray.land/share/sculpture/sc-1');

    const mixed = buildBatchApprovalSharePayload(
      [
        { action: 'create_sculpture', parcelId: 'GLAND-1', landTitle: 'Quartz', sculptureId: 'sc-1', title: 'Place "Obelisk"' },
        { action: 'create_sculpture', parcelId: 'GLAND-1', landTitle: 'Quartz', sculptureId: 'sc-1', title: 'Place "Obelisk"' },
        { action: 'delete_sculpture', parcelId: 'GLAND-1', landTitle: 'Quartz', sculptureId: 'sc-deleted', title: 'Delete Artwork' },
        { action: 'update_parcel', parcelId: 'GLAND-2', landTitle: 'Prism', title: 'Update Land Details' }
      ],
      { apiBase: 'https://spray.land' }
    );
    assert.equal(mixed.count, 3);
    assert.equal(mixed.title, 'Copy 3 share links');
    assert.doesNotMatch(mixed.text, /sc-deleted/);
    assert.equal(
      mixed.text,
      [
        'Obelisk: https://spray.land/share/sculpture/sc-1',
        'Quartz: https://spray.land/share/land/GLAND-1?slug=quartz',
        'Prism: https://spray.land/share/land/GLAND-2?slug=prism'
      ].join('\n')
    );
  });
});
