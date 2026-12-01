import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Clear On-Screen Chat Lock Errors & Universal Next-Action Resolve Buttons for Every Error', () => {
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const safeName = relPath.replace(/[^a-zA-Z0-9._-]/g, '_');
    const absOut = path.join(outTmpDir, `${safeName}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
      loader: { '.svg': 'dataurl' },
      define: { 'import.meta.env': '{}' },
      plugins: [
        {
          name: 'stub-css-for-jsdom',
          setup(build) {
            build.onResolve({ filter: /\.css$/ }, () => ({ path: 'stub.css', namespace: 'stub-css' }));
            build.onResolve({ filter: /\?url$/ }, () => ({ path: 'stub-url', namespace: 'stub-url' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({ contents: '', loader: 'js' }));
            build.onLoad({ filter: /.*/, namespace: 'stub-url' }, () => ({
              contents: 'export default "";',
              loader: 'js'
            }));
          }
        }
      ],
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-chat-error-resolve-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.localStorage = dom.window.localStorage;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.Event = dom.window.Event;
    globalThis.PointerEvent = dom.window.MouseEvent;
    globalThis.MutationObserver = dom.window.MutationObserver;
    globalThis.getComputedStyle = dom.window.getComputedStyle;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 0);
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
    origFetch = globalThis.fetch;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(() => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (outTmpDir && fs.existsSync(outTmpDir)) {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
    }
  });

  test('1. Every Land Chat lock reason has plain-English copy (no "Proof of Sight" jargon) and a concrete next-action resolution', async () => {
    const { evaluateLandChatAvailability } = await import(
      '../client/src/utils/landChatHelpers.js'
    );

    const land = {
      parcelId: 'GLAND-TWINPALM',
      customName: 'Twin Palms',
      displayName: 'Twin Palms',
      centerLat: 39.7285,
      centerLng: -121.8375,
      isInside: true,
      edgeDistanceMeters: 0,
      ownerSub: 'owner-1',
      sculptures: [{ id: 'sc-1', title: 'Spiral', creatorSub: 'owner-1' }]
    };

    const cases = [
      {
        name: 'no_camera',
        args: { land, cameraReady: false, hasLocation: true, isSignedIn: true },
        expectedActionType: 'enable_camera',
        labelRe: /Enable AR Camera/i
      },
      {
        name: 'no_gps',
        args: { land, cameraReady: true, hasLocation: false, isSignedIn: true },
        expectedActionType: 'enable_gps',
        labelRe: /Enable Location/i
      },
      {
        name: 'out_of_range',
        args: {
          land: { ...land, isInside: false, edgeDistanceMeters: 280, outOfArRange: true },
          cameraReady: true,
          hasLocation: true,
          isSignedIn: true
        },
        expectedActionType: 'get_directions',
        labelRe: /Get Directions/i,
        expectHref: true
      },
      {
        name: 'signed_out',
        args: { land, cameraReady: true, hasLocation: true, isSignedIn: false },
        expectedActionType: 'sign_in',
        labelRe: /Sign In/i
      },
      {
        name: 'desktop_only',
        args: { land, isDesktop: true },
        expectedActionType: 'open_mobile_qr',
        labelRe: /Scan on Phone/i
      },
      {
        name: 'chat_contributors_only',
        args: {
          land: { ...land, chatAccessMode: 'contributors' },
          userId: 'visitor-2',
          cameraReady: true,
          hasLocation: true,
          isSignedIn: true
        },
        expectedActionType: 'add_art',
        labelRe: /Add Art/i
      },
      {
        name: 'chat_whitelist_only',
        args: {
          land: { ...land, chatAccessMode: 'whitelist', chatWhitelistSubs: [] },
          userId: 'visitor-2',
          cameraReady: true,
          hasLocation: true,
          isSignedIn: true
        },
        expectedActionType: 'view_land',
        labelRe: /View Land/i
      },
      {
        name: 'chat_disabled (owner)',
        args: {
          land: { ...land, chatAccessMode: 'off', isOwned: true },
          userId: 'owner-1'
        },
        expectedActionType: 'manage_land',
        labelRe: /Manage Chat Settings/i
      }
    ];

    for (const c of cases) {
      const res = evaluateLandChatAvailability(c.args);
      assert.equal(res.canChat, false, `${c.name}: expected canChat=false`);
      assert.ok(res.title && res.title.length >= 8, `${c.name}: expected clear title`);
      assert.ok(res.reason && res.reason.length >= 16, `${c.name}: expected clear reason`);
      assert.ok(
        !/proof of sight/i.test(res.reason),
        `${c.name}: must not use cryptic "Proof of Sight" jargon`
      );
      assert.ok(res.resolution, `${c.name}: expected structured resolution object`);
      assert.equal(res.resolution.actionType, c.expectedActionType, `${c.name}: actionType mismatch`);
      assert.match(res.resolution.label, c.labelRe, `${c.name}: label mismatch`);
      if (c.expectHref) {
        assert.match(res.resolution.href, /google\.com\/maps\/dir/i, `${c.name}: expected Google Maps URL`);
      }
    }
  });

  test('2. SettingsSavedToast fixes narrow 50vw mobile bug and guarantees a next-action button on EVERY warning/error toast', async () => {
    const css = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    const toastBlock = css.match(/\.settings-saved-toast\s*\{[^}]*\}/)?.[0] || '';
    assert.ok(toastBlock.includes('left: 12px;'), 'Toast must anchor left: 12px (not shrink-to-50vw left: 50%)');
    assert.ok(toastBlock.includes('right: 12px;'), 'Toast must anchor right: 12px for clean full-width mobile fit');
    assert.ok(!toastBlock.includes('left: 50%'), 'Toast must NOT use shrink-to-fit left: 50%');

    const { default: SettingsSavedToast } = await loadJsxModule(
      'client/src/components/SettingsSavedToast.jsx'
    );
    const { notifySettingsSaved } = await import('../client/src/utils/toastNotice.js');
    const { subscribeErrorResolveAction } = await import('../client/src/utils/errorResolution.js');

    const dispatched = [];
    const unsub = subscribeErrorResolveAction((action) => dispatched.push(action));
    try {
      const view = RTL.render(React.createElement(SettingsSavedToast));

      const errorSamples = [
        { msg: 'Camera blocked. Allow Camera in browser settings.', tone: 'error', expectType: 'enable_camera' },
        { msg: 'Waiting for GPS fix before unlocking land chat.', tone: 'warning', expectType: 'enable_gps' },
        { msg: 'Sign in with Google to continue.', tone: 'warning', expectType: 'sign_in' },
        { msg: 'Re-pair needed: Pairing code expired.', tone: 'warning', expectType: 'open_pair' },
        { msg: 'Unexpected backend failure while saving.', tone: 'error', expectType: 'open_help' }
      ];

      for (const sample of errorSamples) {
        await RTL.act(async () => {
          notifySettingsSaved(sample.msg, { tone: sample.tone });
        });
        const toastEl = view.getByTestId('settings-saved-toast');
        assert.equal(toastEl.getAttribute('data-has-action'), 'true', `Expected action button for: ${sample.msg}`);
        const actionBtn = view.getByTestId('settings-toast-action-btn');
        assert.equal(actionBtn.getAttribute('data-resolve-action'), sample.expectType);
        RTL.fireEvent.click(actionBtn);
      }

      assert.deepEqual(
        dispatched.map((d) => d.actionType),
        ['enable_camera', 'enable_gps', 'sign_in', 'open_pair', 'open_help']
      );

      // Out-of-range toast with directionsUrl renders an external Google Maps link button
      await RTL.act(async () => {
        notifySettingsSaved("You're 250m away — walk within 75m of Twin Palms.", {
          tone: 'warning',
          code: 'out_of_range',
          directionsUrl: 'https://www.google.com/maps/dir/?api=1&destination=39.7285,-121.8375'
        });
      });
      const dirLink = view.getByTestId('settings-toast-action-btn');
      assert.equal(dirLink.tagName.toLowerCase(), 'a');
      assert.match(dirLink.getAttribute('href'), /google\.com\/maps\/dir/i);
      cleanup();
    } finally {
      unsub();
    }
  });

  test('3. NotificationCenter locked Live Land Chat shows clear toast + "📷 Enable AR Camera" resolve button (both in toast & inside "i")', async () => {
    const { NotificationProvider, GlobalNotificationBell } = await loadJsxModule(
      'client/src/components/NotificationCenter.jsx'
    );
    const { default: SettingsSavedToast } = await loadJsxModule(
      'client/src/components/SettingsSavedToast.jsx'
    );
    const { buildLiveLandChatNotification } = await import(
      '../client/src/utils/landChatHelpers.js'
    );

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ unreadCount: 0, preferences: {}, notifications: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });

    const twinPalms = {
      parcelId: 'GLAND-TWINPALM',
      displayName: 'Twin Palms',
      isInside: true,
      edgeDistanceMeters: 0,
      chatInitialized: true,
      chatMessageCount: 3,
      chatPinCount: 1,
      sculptures: [{ id: 'sc-1', title: 'Spiral', chatSummary: { initialized: true, messageCount: 3 } }]
    };

    const lockedEntry = buildLiveLandChatNotification(twinPalms, {
      isDesktop: false,
      isSignedIn: true,
      cameraReady: false,
      hasLocation: true
    });

    const resolvedActions = [];
    const view = RTL.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(
          NotificationProvider,
          {
            user: { id: 'u1', username: 'max' },
            variant: 'mobile',
            liveLandChats: [lockedEntry],
            onAction: (item) => resolvedActions.push(item)
          },
          React.createElement(GlobalNotificationBell, { testId: 'bell-btn' })
        ),
        React.createElement(SettingsSavedToast)
      )
    );

    // Open Notifications -> click locked Land Chat -> clean toast appears with Enable AR Camera button
    RTL.fireEvent.click(view.getByTestId('bell-btn'));
    RTL.fireEvent.click(view.getByTestId('notif-open-land-chat-btn'));

    const toast = view.getByTestId('settings-saved-toast');
    assert.equal(view.getByTestId('settings-toast-title').textContent, 'Turn On AR Camera to Chat');
    assert.ok(toast.textContent.includes('Twin Palms'));
    assert.ok(!/proof of sight/i.test(toast.textContent));

    const toastResolveBtn = view.getByTestId('settings-toast-action-btn');
    assert.match(toastResolveBtn.textContent, /Enable AR Camera/i);
    RTL.fireEvent.click(toastResolveBtn);

    assert.equal(resolvedActions.length, 1);
    assert.equal(resolvedActions[0].actionType, 'resolve_land_chat_lock');
    assert.equal(resolvedActions[0].lockCode, 'no_camera');
    assert.equal(resolvedActions[0].resolution.actionType, 'enable_camera');

    // Re-open Notifications -> click "(i)" -> inline resolve button also works directly
    RTL.fireEvent.click(view.getByTestId('bell-btn'));
    const infoBtn = view.getByTestId('notif-land-chat-lock-info').querySelector('.info-tip-btn');
    RTL.fireEvent.click(infoBtn);
    const inlineResolveBtn = view.getByTestId('notif-land-chat-resolve-btn');
    assert.match(inlineResolveBtn.textContent, /Enable AR Camera/i);
    RTL.fireEvent.click(inlineResolveBtn);
    assert.equal(resolvedActions.length, 2);
    assert.equal(resolvedActions[1].actionType, 'resolve_land_chat_lock');
    cleanup();
  });

  test('4. PublishSculptureModal inline error banner and SculptureIrlChatPanel include next-action resolution buttons', async () => {
    const { default: PublishSculptureModal } = await loadJsxModule(
      'client/src/components/studio/PublishSculptureModal.jsx'
    );
    const { default: SculptureIrlChatPanel } = await loadJsxModule(
      'client/src/components/sculpture/SculptureIrlChatPanel.jsx'
    );

    let loginRequested = 0;
    const pubView = RTL.render(
      React.createElement(PublishSculptureModal, {
        config: { policy: {} },
        user: null,
        voxels: [{ x: 0, y: 0, z: 0, color: '#00f5d4' }],
        title: 'Test',
        setTitle: () => {},
        description: 'Desc',
        setDescription: () => {},
        cluePrompt: '',
        setCluePrompt: () => {},
        clueAnswer: '',
        setClueAnswer: () => {},
        termsAccepted: true,
        setTermsAccepted: () => {},
        publishing: false,
        publishError: 'Sign in with Google to continue.',
        setPublishError: () => {},
        mintReceipt: null,
        mcpPairingsState: { mcpActive: false },
        onSubmitPublish: (e) => e?.preventDefault?.(),
        onRequestLogin: () => {
          loginRequested += 1;
        },
        onOpenInfo: () => {},
        onOpenPair: () => {},
        onOpenManageLand: () => {},
        onViewInARPreview: () => {},
        onShowHint: () => {},
        onClose: () => {}
      })
    );
    const pubResolveBtn = pubView.getByTestId('publish-error-resolve-btn');
    assert.match(pubResolveBtn.textContent, /Sign In/i);
    RTL.fireEvent.click(pubResolveBtn);
    assert.equal(loginRequested, 1);
    cleanup();

    const irlView = RTL.render(
      React.createElement(SculptureIrlChatPanel, {
        messageCount: 4,
        pinCount: 1,
        landName: 'Twin Palms',
        distanceLabel: '430 mi away',
        googleMapsUrl: 'https://www.google.com/maps/dir/?api=1&destination=39.7285,-121.8375'
      })
    );
    const dirLink = irlView.getByTestId('irl-chat-directions-link');
    assert.match(dirLink.getAttribute('href'), /google\.com\/maps\/dir/i);
    cleanup();
  });
});
