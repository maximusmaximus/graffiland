import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Ideal Land Chat App UI: Date Dividers, Full Timestamps, Clickable Profile Links, Grouping, Replies & Polished Composer', () => {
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
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-ideal-chat-ui-'));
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

  test('1. chatMessageHelpers formats day dividers, groups consecutive messages, resolves profile handles, and tokenizes @mentions + URLs', async () => {
    const {
      buildChatProfileHref,
      buildChatTimelineItems,
      formatChatDayLabel,
      formatChatFullDateTime,
      resolveChatProfileHandle,
      tokenizeChatMessageText
    } = await import('../client/src/utils/chatMessageHelpers.js');

    const now = new Date(2026, 11, 1, 12, 0, 0); // Dec 1, 2026 local noon
    const todayIso = new Date(2026, 11, 1, 1, 52, 0).toISOString();
    const yesterdayIso = new Date(2026, 10, 30, 16, 7, 0).toISOString();
    const yesterdayIso2 = new Date(2026, 10, 30, 16, 8, 0).toISOString();
    const lastYearIso = new Date(2025, 5, 14, 9, 30, 0).toISOString();

    assert.match(formatChatDayLabel(todayIso, now), /^Today · /);
    assert.match(formatChatDayLabel(yesterdayIso, now), /^Yesterday · /);
    assert.match(formatChatDayLabel(lastYearIso, now), /2025/);
    assert.ok(formatChatFullDateTime(todayIso).includes('·'));

    const timeline = buildChatTimelineItems(
      [
        { id: 'm1', senderSub: 'u1', senderUsername: 'bigdog', authorName: '@bigdog', text: 'Yooo', createdAt: yesterdayIso },
        { id: 'm2', senderSub: 'u1', senderUsername: 'bigdog', authorName: '@bigdog', text: 'Anyone here?', createdAt: yesterdayIso2 },
        { id: 'm3', senderSub: 'u1', senderUsername: 'bigdog', authorName: '@bigdog', text: 'Working!', createdAt: todayIso }
      ],
      { currentUserId: 'u1', now }
    );

    const dividers = timeline.filter((it) => it.kind === 'day-divider');
    assert.equal(dividers.length, 2, 'Must insert 2 day dividers for Yesterday and Today');
    assert.match(dividers[0].label, /^Yesterday · /);
    assert.match(dividers[1].label, /^Today · /);

    const msgs = timeline.filter((it) => it.kind === 'message');
    assert.equal(msgs[0].isGroupStart, true);
    assert.equal(msgs[0].isGroupEnd, false);
    assert.equal(msgs[1].isGroupStart, false, '2nd consecutive same-sender message within 5m groups cleanly');
    assert.equal(msgs[1].isGroupEnd, true);
    assert.equal(msgs[2].isGroupStart, true, 'New day starts a fresh message group');

    assert.equal(resolveChatProfileHandle({ senderUsername: 'bigdog' }), 'bigdog');
    assert.equal(resolveChatProfileHandle({ authorName: '@maya_art' }), 'maya_art');
    assert.equal(resolveChatProfileHandle({ authorName: 'Artist' }), '');
    assert.equal(buildChatProfileHref('bigdog'), '?profile=bigdog');

    const tokens = tokenizeChatMessageText('Shoutout @maya_art check https://spray.land/?parcel=GLAND-1!');
    assert.ok(tokens.some((t) => t.type === 'mention' && t.handle === 'maya_art' && t.href === '?profile=maya_art'));
    assert.ok(tokens.some((t) => t.type === 'link' && t.href === 'https://spray.land/?parcel=GLAND-1'));
    assert.ok(
      !tokenizeChatMessageText('javascript:alert(1)').some((t) => t.type === 'link'),
      'Must never linkify javascript: URLs'
    );
  });

  test('2. SculptureChatDrawer renders multi-day date dividers, clickable profile links everywhere, reply quotes, pinned dates & modern composer', async () => {
    const {
      encryptChatMessage,
      generateRoomKeyB64,
      getOrCreateDeviceIdentity,
      saveLocalRoomKey
    } = await import('../client/src/utils/chatCrypto.js');

    const roomKeyB64 = generateRoomKeyB64();
    saveLocalRoomKey('u-bigdog', 'sc-twin', 1, roomKeyB64);

    const bigdogId = await getOrCreateDeviceIdentity('u-bigdog');
    const mayaId = await getOrCreateDeviceIdentity('u-maya');

    const yesterdayDate = new Date(Date.now() - 86_400_000);
    const todayDate = new Date();

    const rawMsg1 = await encryptChatMessage({
      roomKeyB64,
      sculptureId: 'sc-twin',
      keyEpoch: 1,
      senderSub: 'u-maya',
      identity: mayaId,
      text: 'Welcome @bigdog check https://spray.land',
      authorName: '@maya',
      authorUsername: 'maya',
      sightDistM: 4.2
    });
    const rawMsg2 = await encryptChatMessage({
      roomKeyB64,
      sculptureId: 'sc-twin',
      keyEpoch: 1,
      senderSub: 'u-bigdog',
      identity: bigdogId,
      text: 'Holy cow this works!',
      authorName: '@bigdog',
      authorUsername: 'bigdog',
      replyTo: { id: rawMsg1.id, authorName: '@maya', preview: 'Welcome @bigdog check https://spray.land' },
      sightDistM: 3.6
    });

    const serverMessages = [
      {
        ...rawMsg1,
        senderSub: 'u-maya',
        senderUsername: 'maya',
        senderAvatar: '',
        createdAt: yesterdayDate.toISOString()
      },
      {
        ...rawMsg2,
        senderSub: 'u-bigdog',
        senderUsername: 'bigdog',
        senderAvatar: '',
        createdAt: todayDate.toISOString()
      }
    ];

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/chat/enter')) {
        return new Response(
          JSON.stringify({
            ok: true,
            initialized: true,
            boardId: 'sc-twin',
            board: { sculptureId: 'sc-twin', keyEpoch: 1, creatorSub: 'u-bigdog', hasClue: false },
            sight: { distanceMeters: 3.6 },
            isLandHolder: true,
            messages: serverMessages,
            pendingRequestsCount: 0,
            pinMeta: { hasPins: true, batchSeq: 1 }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ ok: true, grants: [], meta: { hasPins: true, batchSeq: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    const { default: SculptureChatDrawer } = await loadJsxModule(
      'client/src/components/SculptureChatDrawer.jsx'
    );

    const openedProfiles = [];
    const view = RTL.render(
      React.createElement(SculptureChatDrawer, {
        sculpture: {
          id: 'sc-twin',
          title: 'Spiral',
          parcelId: 'GLAND-TWINPALM',
          parcelName: 'Twin Palms',
          creatorSub: 'u-bigdog',
          creatorUsername: 'bigdog',
          distanceMeters: 3.6
        },
        user: { id: 'u-bigdog', username: 'bigdog' },
        location: { lat: 39.7285, lng: -121.8375, altitude: 60 },
        cameraReady: true,
        initialPinData: {
          unlocked: true,
          batchSeq: 1,
          pins: [
            {
              id: 'pin-1',
              text: 'Meet at Twin Palms @maya!',
              authorName: '@bigdog',
              authorUsername: 'bigdog',
              pinnedAt: yesterdayDate.toISOString()
            }
          ],
          meta: { hasPins: true, batchSeq: 1, ipfsCid: 'QmPinTest123456' }
        },
        onOpenProfile: (handle) => openedProfiles.push(handle),
        onRequestLogin: () => {},
        onClose: () => {}
      })
    );

    // Wait for decrypted multi-day feed
    await RTL.waitFor(() => {
      assert.equal(view.getAllByTestId('chat-day-divider').length, 2);
      assert.equal(view.getAllByTestId('chat-bubble').length, 2);
    });

    // Day dividers show Yesterday and Today
    const dividers = view.getAllByTestId('chat-day-divider');
    assert.match(dividers[0].textContent, /^Yesterday · /);
    assert.match(dividers[1].textContent, /^Today · /);

    // Reply quote renders inside 2nd bubble
    const replyQuote = view.getByTestId('chat-bubble-reply');
    assert.ok(replyQuote.textContent.includes('@maya'));

    // Clickable profile links in header, sender handle, avatar, and inline @mention
    const headerProfileLink = view.getByTestId('chat-header-profile-link');
    assert.equal(headerProfileLink.getAttribute('href'), '?profile=bigdog');
    RTL.fireEvent.click(headerProfileLink);

    const msgProfileLinks = view.getAllByTestId('chat-msg-profile-link');
    assert.equal(msgProfileLinks[0].getAttribute('href'), '?profile=maya');
    RTL.fireEvent.click(msgProfileLinks[0]);

    const avatarLink = view.getByTestId('chat-msg-avatar-link');
    assert.equal(avatarLink.getAttribute('href'), '?profile=maya');
    RTL.fireEvent.click(avatarLink);

    const inlineMention = view.getByTestId('chat-inline-mention');
    assert.equal(inlineMention.getAttribute('href'), '?profile=bigdog');
    RTL.fireEvent.click(inlineMention);

    // Reply button opens reply draft bar cleanly
    RTL.fireEvent.click(view.getAllByTestId('chat-msg-reply-btn')[0]);
    assert.ok(view.getByTestId('chat-reply-draft-bar').textContent.includes('@maya'));

    // Composer placeholder fits cleanly & Send button flips to .is-ready when typing
    const input = view.getByTestId('chat-composer-input');
    assert.equal(input.getAttribute('placeholder'), 'Message Twin Palms…');
    const sendBtn = view.getByTestId('chat-composer-send');
    assert.equal(sendBtn.classList.contains('is-ready'), false);
    RTL.fireEvent.change(input, { target: { value: 'Looks awesome!' } });
    assert.equal(sendBtn.classList.contains('is-ready'), true);

    // Pinned tab renders clickable author profile link AND formatted date
    RTL.fireEvent.click(view.getByTestId('chat-tab-pins'));
    const pinProfile = view.getByTestId('chat-pin-profile-link');
    assert.equal(pinProfile.getAttribute('href'), '?profile=bigdog');
    RTL.fireEvent.click(pinProfile);
    assert.ok(view.getByTestId('chat-pin-date').textContent.includes('·'));

    // Access tab renders clickable Land Holder profile link
    RTL.fireEvent.click(view.getByTestId('chat-tab-access'));
    const holderLink = view.getByTestId('chat-access-holder-link');
    assert.equal(holderLink.getAttribute('href'), '?profile=bigdog');
    RTL.fireEvent.click(holderLink);

    assert.deepEqual(openedProfiles, ['bigdog', 'maya', 'maya', 'bigdog', 'bigdog', 'bigdog']);

    // Verify ProfileModal backdrop z-index sits above full-screen Land Chat backdrop
    const css = fs.readFileSync(path.join(ROOT, 'client', 'src', 'styles.css'), 'utf8');
    const chatZ = Number(css.match(/\.modal-backdrop\.chat-board-backdrop[\s\S]*?z-index:\s*(\d+)/)?.[1] || 0);
    const profZ = Number(css.match(/\.modal-backdrop\.profile-modal-backdrop[\s\S]*?z-index:\s*(\d+)/)?.[1] || 0);
    assert.ok(profZ > chatZ, `ProfileModal z-index (${profZ}) must sit above Land Chat (${chatZ})`);
    cleanup();
  });
});
