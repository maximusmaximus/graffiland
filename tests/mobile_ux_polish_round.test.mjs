import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import React from 'react';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

let tmpBuildDir = '';
let RTL = null;
let dom = null;
let appBundle = null;

async function buildUnifiedTestBundle() {
  const entryFile = path.join(tmpBuildDir, 'entry.jsx');
  const outFile = path.join(tmpBuildDir, 'bundle.mjs');
  const rel = (p) => path.join(ROOT, p).replace(/\\/g, '/');
  fs.writeFileSync(
    entryFile,
    `
export * as abusePow from '${rel('client/src/utils/abusePow.js')}';
export { default as SecurityNoticeBar } from '${rel('client/src/components/SecurityNoticeBar.jsx')}';
export {
  default as NotificationCenter,
  NotificationProvider,
  NOTIF_POLL_INTERVAL_MS
} from '${rel('client/src/components/NotificationCenter.jsx')}';
export {
  CLOUD_DRAFT_AUTOSAVE_DEBOUNCE_MS,
  AGENT_SESSION_POLL_INTERVAL_MS
} from '${rel('client/src/hooks/useDrafts.js')}';
export { CHAT_BOARD_POLL_INTERVAL_MS } from '${rel('client/src/components/SculptureChatDrawer.jsx')}';
export { CHAT_PENDING_GRANTS_POLL_MS } from '${rel('client/src/hooks/useChat.js')}';
export * as toolUsageOrder from '${rel('client/src/utils/toolUsageOrder.js')}';
export { KEY_TOOLS } from '${rel('client/src/hooks/useVoxelBrush.js')}';
export { default as ToolCarouselBar } from '${rel('client/src/components/studio/ToolCarouselBar.jsx')}';
export { default as PublishSculptureModal } from '${rel('client/src/components/studio/PublishSculptureModal.jsx')}';
`,
    'utf8'
  );
  await esbuild.build({
    entryPoints: [entryFile],
    outfile: outFile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    jsx: 'automatic',
    packages: 'external',
    loader: { '.js': 'jsx', '.jsx': 'jsx', '.svg': 'dataurl' },
    define: { 'import.meta.env': '{}' }
  });
  return import(`${pathToFileURL(outFile).href}?t=${Date.now()}`);
}

describe('Mobile UX polish round: Slow Down in Notifications, Tool Drawer Pairing & Labels, Left-Middle Undo/Redo, Saving Art Header/Form, Access Tab Order', () => {
  before(async () => {
    tmpBuildDir = fs.mkdtempSync(path.join(ROOT, '.tmp-mobile-ux-polish-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Node = dom.window.Node;
    globalThis.Element = dom.window.Element;
    globalThis.Event = dom.window.Event;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    RTL = await import('@testing-library/react');
    appBundle = await buildUnifiedTestBundle();
  });

  after(() => {
    try {
      RTL?.cleanup?.();
    } catch {
      // ignore
    }
    try {
      dom?.window?.close();
    } catch {
      // ignore
    }
    if (tmpBuildDir) {
      fs.rmSync(tmpBuildDir, { recursive: true, force: true });
    }
  });

  test('1. Slow Down moves to top of Notifications with clear "i" explanation, hides from floating SecurityNoticeBar, and cuts polling 10x', async () => {
    const {
      COOLDOWN_POLL_INTERVAL_MS,
      clearAllActionCooldowns,
      getSlowdownExplanation,
      recordActionCooldown
    } = appBundle.abusePow;
    const {
      SecurityNoticeBar,
      NotificationCenter,
      NOTIF_POLL_INTERVAL_MS,
      CLOUD_DRAFT_AUTOSAVE_DEBOUNCE_MS,
      AGENT_SESSION_POLL_INTERVAL_MS,
      CHAT_BOARD_POLL_INTERVAL_MS,
      CHAT_PENDING_GRANTS_POLL_MS
    } = appBundle;
    const { ABUSE_BUDGETS } = await import('../shared/abuseGuard.mjs');

    // Verify 10x reduced polling intervals & relaxed non-abusive background budgets
    assert.equal(COOLDOWN_POLL_INTERVAL_MS, 5000);
    assert.equal(NOTIF_POLL_INTERVAL_MS, 150000);
    assert.equal(CLOUD_DRAFT_AUTOSAVE_DEBOUNCE_MS, 20000);
    assert.equal(AGENT_SESSION_POLL_INTERVAL_MS, 25000);
    assert.equal(CHAT_BOARD_POLL_INTERVAL_MS, 28000);
    assert.equal(CHAT_PENDING_GRANTS_POLL_MS, 150000);
    assert.ok(ABUSE_BUDGETS.draft_save.burstMax >= 60);
    assert.ok(ABUSE_BUDGETS.chat_admin.burstMax >= 20);

    const prevFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const s = String(url);
      if (s.includes('/api/notifications')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            notifications: [
              {
                id: 'n-1',
                title: 'New art on Twin Palms',
                message: 'Someone added art nearby.',
                read: false,
                createdAt: new Date().toISOString()
              }
            ],
            unreadCount: 1,
            preferences: {}
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, requests: [] }) };
    };

    clearAllActionCooldowns();
    recordActionCooldown({
      scope: 'draft_save',
      retryAfterSec: 185,
      reason: 'Too many requests'
    });

    const explanation = getSlowdownExplanation({ scope: 'draft_save', formatted: '3m 5s' });
    assert.match(explanation.summary, /prevent spam/i);
    assert.match(explanation.tip, /safe/i);

    const barView = RTL.render(React.createElement(SecurityNoticeBar));
    assert.equal(
      barView.queryByTestId('security-notice-bar'),
      null,
      'Floating SecurityNoticeBar must NOT render Slow down over app headers'
    );
    barView.unmount();

    const notifView = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-1', username: 'bigdog' },
        variant: 'mobile'
      })
    );
    try {
      const bellBtn = notifView.container.querySelector('[data-notif-trigger="1"]');
      assert.ok(bellBtn, 'Notification bell should render');
      assert.ok(
        bellBtn.className.includes('has-slowdown'),
        'Bell button should reflect active Slow Down notice'
      );

      RTL.fireEvent.click(bellBtn);
      const popover = notifView.getByTestId('notif-popover');
      const slowdownBanner = notifView.getByTestId('notif-slowdown-banner');
      const inboxBody = popover.querySelector('.notif-inbox-body');
      assert.ok(slowdownBanner, 'Slow down banner should appear inside Notifications');
      assert.match(slowdownBanner.textContent || '', /Slow down — please wait/i);
      assert.ok(
        Boolean(
          slowdownBanner.compareDocumentPosition(inboxBody) &
            globalThis.Node.DOCUMENT_POSITION_FOLLOWING
        ),
        'Slow down banner must sit at the very top of Notifications above the inbox body'
      );

      // Click the "i" InfoTip next to Slow down and verify clear plain-English explanation
      const infoBtn = slowdownBanner.querySelector('button[aria-expanded]');
      assert.ok(infoBtn, 'Expected "i" InfoTip right next to Slow down banner');
      RTL.fireEvent.click(infoBtn);
      const infoBody = notifView.getByTestId('notif-slowdown-info-body');
      assert.match(infoBody.textContent || '', /prevent spam/i);
      assert.match(infoBody.textContent || '', /safe/i);
      assert.match(infoBody.textContent || '', /timer/i);
    } finally {
      clearAllActionCooldowns();
      notifView.unmount();
      globalThis.fetch = prevFetch;
    }
  });

  test('2. Bottom ToolCarouselBar pairs most commonly used tools around center, puts labels under all 3 tools, and fades side icons & text', async () => {
    const {
      orderToolsByFrequentPairing,
      recordToolUsage,
      resetToolUsageCounts,
      loadToolUsageCounts
    } = appBundle.toolUsageOrder;
    const { KEY_TOOLS, ToolCarouselBar } = appBundle;

    resetToolUsageCounts();
    assert.deepEqual(loadToolUsageCounts(), {});

    // Zero usage preserves default KEY_TOOLS order
    assert.deepEqual(
      orderToolsByFrequentPairing(KEY_TOOLS, {}).map((t) => t.id),
      KEY_TOOLS.map((t) => t.id)
    );

    // Frequent usage of Preview (12), Drafts (9), Brush (6) clusters them around center:
    // index 0 = preview (#1), right (+1) = drafts (#2), left (-1 = n-1) = brush (#3)
    const ordered = orderToolsByFrequentPairing(KEY_TOOLS, {
      preview: 12,
      drafts: 9,
      brush: 6,
      erase: 2
    });
    assert.equal(ordered[0].id, 'preview');
    assert.equal(ordered[1].id, 'drafts');
    assert.equal(ordered[ordered.length - 1].id, 'brush');
    assert.equal(ordered[2].id, 'erase');

    recordToolUsage('preview');
    assert.equal(loadToolUsageCounts().preview, 1);
    resetToolUsageCounts();

    const avail = Object.fromEntries(KEY_TOOLS.map((t) => [t.id, { usable: true, reason: '' }]));
    const view = RTL.render(
      React.createElement(ToolCarouselBar, {
        activeKeyTool: 'preview',
        toolAvailability: avail,
        toolUsageCounts: { preview: 12, drafts: 9, brush: 6 },
        canTouch: true,
        swipeDragPx: 0,
        isDraggingKey: false,
        painting: false,
        mode: 'preview',
        dockOpen: false,
        voxelsLength: 10,
        onStepKeyTool: () => {},
        onKeyPointerDown: () => {},
        onKeyPointerMove: () => {},
        onKeyPointerUp: () => {},
        onKeyPointerCancel: () => {}
      })
    );
    try {
      const leftSlot = view.container.querySelector('[data-tool-rel="-1"]');
      const centerSlot = view.container.querySelector('[data-tool-rel="0"]');
      const rightSlot = view.container.querySelector('[data-tool-rel="1"]');

      assert.equal(centerSlot?.getAttribute('data-tool-id'), 'preview');
      assert.equal(leftSlot?.getAttribute('data-tool-id'), 'brush');
      assert.equal(rightSlot?.getAttribute('data-tool-id'), 'drafts');

      // Labels render under all 3 visible slots
      assert.equal(view.getByTestId('key-slot-label-brush').textContent, 'Brush');
      assert.equal(view.getByTestId('key-slot-label-center-preview').textContent, 'Preview');
      assert.equal(view.getByTestId('key-slot-label-drafts').textContent, 'Drafts');

      // Side slots (icons + text) are faded compared to center slot
      assert.equal(centerSlot.getAttribute('data-slot-faded'), 'false');
      assert.equal(leftSlot.getAttribute('data-slot-faded'), 'true');
      assert.equal(rightSlot.getAttribute('data-slot-faded'), 'true');
      assert.ok(Number(centerSlot.style.opacity) === 1);
      assert.ok(Number(leftSlot.style.opacity) < 0.55);
      assert.ok(Number(rightSlot.style.opacity) < 0.55);
      assert.ok(view.getByTestId('key-slot-label-brush').className.includes('is-faded'));
      assert.ok(view.getByTestId('key-slot-label-drafts').className.includes('is-faded'));
      assert.ok(view.getByTestId('key-slot-label-center-preview').className.includes('is-center'));
    } finally {
      view.unmount();
    }
  });

  test('3. Redo and Undo are stacked vertically on the left middle in MobileStudio and CSS', () => {
    const studioSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/MobileStudio.jsx'),
      'utf8'
    );
    const css = fs.readFileSync(path.join(ROOT, 'client/src/styles.css'), 'utf8');

    assert.match(
      studioSrc,
      /data-testid="ar-edge-history-stack"[\s\S]*?data-position="left-middle"[\s\S]*?data-testid="ar-edge-redo-btn"[\s\S]*?data-testid="ar-edge-undo-btn"/
    );
    assert.doesNotMatch(
      studioSrc,
      /className="ar-edge-history-btn is-right"/,
      'Redo button must no longer sit on the right edge'
    );
    assert.match(
      css,
      /\.ar-edge-history-stack\s*\{[\s\S]*top:\s*50%;[\s\S]*left:\s*max\([\s\S]*flex-direction:\s*column;/
    );
  });

  test('4 & 5. PublishSculptureModal puts emoji-only back, bell & X in top left, removes blocks count, and moves Passkey + info button further down', async () => {
    const { PublishSculptureModal, NotificationProvider } = appBundle;

    const prevPKC = globalThis.window.PublicKeyCredential;
    const prevCreds = globalThis.navigator.credentials;
    const prevFetch = globalThis.fetch;
    globalThis.window.PublicKeyCredential = function PublicKeyCredential() {};
    Object.defineProperty(globalThis.navigator, 'credentials', {
      value: { create: async () => ({}), get: async () => ({}) },
      configurable: true
    });
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ notifications: [], unreadCount: 0, preferences: {}, requests: [] })
    });

    const view = RTL.render(
      React.createElement(
        NotificationProvider,
        { user: { id: 'u-1', username: 'bigdog' }, variant: 'mobile' },
        React.createElement(PublishSculptureModal, {
          open: true,
          user: { id: 'u-1', username: 'bigdog', wallet_address: '0x1234567890abcdef1234567890abcdef12345678' },
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4', scale: 1 },
            { x: 0.05, y: 0, z: 0, color: '#00f5d4', scale: 1 }
          ],
          title: '',
          setTitle: () => {},
          description: '',
          setDescription: () => {},
          cluePrompt: '',
          setCluePrompt: () => {},
          clueAnswer: '',
          setClueAnswer: () => {},
          termsAccepted: false,
          setTermsAccepted: () => {},
          mcpPairingsState: { mcpActive: false, activePairing: null, pairings: [] },
          activeTargetLand: { parcelId: 'GLAND-TP', displayName: 'Twin Palms' },
          passkeyCount: 2,
          onEnrollPasskey: async () => {},
          onSubmitPublish: (e) => e.preventDefault(),
          onClose: () => {},
          returnLabel: 'Back to Painting'
        })
      )
    );

    try {
      const headerActions = view.getByTestId('publish-modal-header-actions');
      const titleGroup = view.container.querySelector('.publish-modal-title-group');
      assert.ok(headerActions.className.includes('publish-modal-top-left-actions'));
      assert.ok(
        Boolean(
          headerActions.compareDocumentPosition(titleGroup) &
            globalThis.Node.DOCUMENT_POSITION_FOLLOWING
        ),
        'Top-left actions (Back, Bell, Close) must appear BEFORE the title group in the header'
      );

      const backBtn = view.getByTestId('publish-back-btn');
      assert.ok(headerActions.contains(backBtn), 'Back button should be in top-left actions');
      assert.ok(
        headerActions.querySelector('[data-testid="publish-modal-notif-bell-btn"]'),
        'Notification bell should be in top-left actions'
      );
      assert.ok(
        headerActions.querySelector('button[aria-label="Close publish sheet"]'),
        'Close X button should be in top-left actions'
      );
      assert.equal(
        /back/i.test(backBtn.textContent || ''),
        false,
        'Back button must NOT show the word "Back" — only the left-facing emoji'
      );
      assert.equal(backBtn.getAttribute('aria-label'), 'Back to Painting');

      // Block count ("2 blocks") must NOT appear on the saving art view
      assert.equal(
        /\b\d+\s+blocks\b/i.test(view.container.textContent || ''),
        false,
        'Saving art view must not display the block count badge'
      );

      // Passkey + info tip live inside the collapsible Security fold-down AFTER Title and Description inputs
      const descInput = view.container.querySelector('textarea');
      const securityToggle = view.getByTestId('publish-security-toggle');
      assert.equal(securityToggle.getAttribute('aria-expanded'), 'false');
      RTL.fireEvent.click(securityToggle);
      const passkeyGroup = view.getByTestId('publish-passkey-group');
      assert.ok(descInput && passkeyGroup);
      assert.ok(
        Boolean(
          descInput.compareDocumentPosition(passkeyGroup) &
            globalThis.Node.DOCUMENT_POSITION_FOLLOWING
        ),
        'Passkey button and info tip must appear further down AFTER Description'
      );
    } finally {
      globalThis.window.PublicKeyCredential = prevPKC;
      Object.defineProperty(globalThis.navigator, 'credentials', {
        value: prevCreds,
        configurable: true
      });
      globalThis.fetch = prevFetch;
      view.unmount();
    }
  });

  test('6. SculptureChatDrawer Access tab puts interactive/changeable controls BEFORE read-only stats', () => {
    const drawerSrc = fs.readFileSync(
      path.join(ROOT, 'client/src/components/SculptureChatDrawer.jsx'),
      'utf8'
    );
    const accessBlockStart = drawerSrc.indexOf('data-testid="chat-panel-access"');
    assert.ok(accessBlockStart > 0);
    const accessBlock = drawerSrc.slice(accessBlockStart);

    const unlockIdx = accessBlock.indexOf('data-testid="chat-access-clue-unlock-form"');
    const editIdx = accessBlock.indexOf('data-testid="chat-access-clue-editor-card"');
    const backupIdx = accessBlock.indexOf('data-testid="chat-access-backup-card"');
    const gridIdx = accessBlock.indexOf('data-testid="chat-access-details-grid"');
    const descIdx = accessBlock.indexOf('Land Description');

    assert.ok(unlockIdx > 0 && editIdx > 0 && backupIdx > 0 && gridIdx > 0 && descIdx > 0);
    assert.ok(
      unlockIdx < gridIdx && editIdx < gridIdx && backupIdx < gridIdx,
      'Interactive clue unlock, clue editor & key backup controls must appear BEFORE the read-only stats grid'
    );
    assert.ok(gridIdx < descIdx, 'Read-only stats grid appears before read-only description');
  });
});
