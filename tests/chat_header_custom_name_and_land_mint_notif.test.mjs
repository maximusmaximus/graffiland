import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

import {
  LAND_CHAT_NAME_MAX_LEN,
  normalizeLandChatName,
  resolveLandChatDisplayName
} from '../shared/chatPolicy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

describe('Chat Header Cleanup, Land Settings Custom Chat Name & New-Land Rename Notifications', () => {
  test('normalizeLandChatName & resolveLandChatDisplayName default to "<Land Name> Chat" and sanitize custom names', () => {
    assert.equal(resolveLandChatDisplayName('SPATIAL 📡', ''), 'SPATIAL 📡 Chat');
    assert.equal(resolveLandChatDisplayName('SPATIAL 📡', '   '), 'SPATIAL 📡 Chat');
    assert.equal(resolveLandChatDisplayName('SPATIAL 📡', 'Signal Lounge'), 'Signal Lounge');
    assert.equal(resolveLandChatDisplayName('', ''), 'Land Chat');
    assert.equal(normalizeLandChatName('  Midnight\t\nLounge  '), 'Midnight Lounge');
    const longInput = 'A'.repeat(LAND_CHAT_NAME_MAX_LEN + 20);
    assert.equal(normalizeLandChatName(longInput).length, LAND_CHAT_NAME_MAX_LEN);
  });

  describe('UI: SculptureChatDrawer header, LandManagementModal Chat Name setting & NotificationCenter Rename action', () => {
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
              build.onResolve({ filter: /\.css$/ }, () => ({
                path: 'stub.css',
                namespace: 'stub-css'
              }));
              build.onResolve({ filter: /\?url$/ }, () => ({
                path: 'stub-url',
                namespace: 'stub-url'
              }));
              build.onLoad({ filter: /.*/, namespace: 'stub-css' }, () => ({
                contents: '',
                loader: 'js'
              }));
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
      outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-chat-header-name-'));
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
      globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
      globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
      origFetch = globalThis.fetch;

      React = (await import('react')).default;
      RTL = await import('@testing-library/react');
      cleanup = RTL.cleanup;
    });

    afterEach(() => {
      cleanup?.();
    });

    after(() => {
      cleanup?.();
      globalThis.fetch = origFetch;
      try {
        dom?.window?.close?.();
      } catch {
        // ignore
      }
      if (outTmpDir) {
        try {
          fs.rmSync(outTmpDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    });

    test('SculptureChatDrawer hides green dot, E2EE, distance & "Chat ·", shows Land name first then Chat name under it, with no chat-name input in chat UI', async () => {
      const { default: SculptureChatDrawer } = await loadJsxModule(
        'client/src/components/SculptureChatDrawer.jsx'
      );

      // 1) Default chat name (<Land Name> Chat) + clean header
      const defaultView = RTL.render(
        React.createElement(SculptureChatDrawer, {
          sculpture: {
            id: 'sc-spatial-1',
            title: 'Beacon',
            parcelId: 'GLAND-SPATIAL1',
            parcelName: 'SPATIAL 📡',
            creatorSub: 'u-bigdog',
            creatorUsername: 'bigdog',
            creatorName: 'Big Dog',
            distanceMeters: 3.1
          },
          user: null,
          onRequestLogin: () => {},
          onClose: () => {}
        })
      );

      const headerEl = defaultView.container.querySelector('.chat-board-header');
      assert.ok(headerEl, 'chat header should render');
      assert.equal(
        headerEl.querySelector('.chat-board-status-dot'),
        null,
        'green status dot must be removed from chat header'
      );
      assert.equal(
        headerEl.querySelector('.chat-board-status-text'),
        null,
        'legacy status line (Chat · E2EE Live · distance) must be removed from chat header'
      );
      assert.ok(!/E2EE/i.test(headerEl.textContent), 'header must not display E2EE');
      assert.ok(!/\b\d+\s*(ft|m)\b/i.test(headerEl.textContent), 'header must not display distance');

      const landNameEl = defaultView.getByTestId('chat-board-land-name');
      const chatNameEl = defaultView.getByTestId('chat-board-chat-name');
      assert.equal(landNameEl.textContent, 'SPATIAL 📡');
      assert.equal(chatNameEl.textContent, 'SPATIAL 📡 Chat');
      assert.equal(
        Boolean(landNameEl.compareDocumentPosition(chatNameEl) & globalThis.Node.DOCUMENT_POSITION_FOLLOWING),
        true,
        'Land name must appear above/before Chat name'
      );
      assert.equal(
        defaultView.getByTestId('chat-header-profile-link').getAttribute('href'),
        '?profile=bigdog'
      );
      assert.equal(
        defaultView.container.querySelector('[data-testid="land-chat-name-input"]'),
        null,
        'chat drawer must not expose any input to rename chat'
      );
      cleanup();

      // 2) Custom chat name set by landholder renders directly under Land name
      const customView = RTL.render(
        React.createElement(SculptureChatDrawer, {
          sculpture: {
            id: 'sc-spatial-2',
            title: 'Beacon',
            parcelId: 'GLAND-SPATIAL1',
            parcelName: 'SPATIAL 📡',
            parcelChatName: 'Roof Deck Vibes',
            creatorSub: 'u-bigdog',
            creatorUsername: 'bigdog'
          },
          user: null,
          onRequestLogin: () => {},
          onClose: () => {}
        })
      );
      assert.equal(customView.getByTestId('chat-board-land-name').textContent, 'SPATIAL 📡');
      assert.equal(customView.getByTestId('chat-board-chat-name').textContent, 'Roof Deck Vibes');
      cleanup();
    });

    test('LandManagementModal lets landholder edit Chat Name in Land Settings and persists it via updateLandSettings', async () => {
      const { default: LandManagementModal } = await loadJsxModule(
        'client/src/components/LandManagementModal.jsx'
      );

      let savedSettingsBody = null;
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        if (u.includes('/api/lands/mine')) {
          return new Response(
            JSON.stringify({
              parcels: [
                {
                  parcelId: 'GLAND-SPATIAL1',
                  customName: 'SPATIAL 📡',
                  displayName: 'SPATIAL 📡',
                  description: 'Rooftop gallery',
                  chatName: '',
                  settings: {
                    allowAgentErase: true,
                    allowContributorEdits: true,
                    requireApproval: false,
                    frozen: false,
                    chatAccessMode: 'open',
                    chatAllowAgents: true,
                    chatName: ''
                  },
                  securityPolicy: {
                    requirePasskeyUnlock: false,
                    requireOrbUnlock: false,
                    isAuto: true,
                    lightingAdaptive: true
                  },
                  sculptures: [],
                  contributors: [],
                  chatWhitelist: []
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (u.includes('/api/passkeys')) {
          return new Response(JSON.stringify({ passkeys: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }
        if (u.includes('/api/lands/GLAND-SPATIAL1/settings') && init.method === 'POST') {
          savedSettingsBody = JSON.parse(init.body || '{}');
          return new Response(
            JSON.stringify({ settings: { ...savedSettingsBody, parcelId: 'GLAND-SPATIAL1' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const view = RTL.render(
        React.createElement(LandManagementModal, {
          user: { id: 'u-holder', name: 'Holder', username: 'holder' },
          initialParcelId: 'GLAND-SPATIAL1',
          onClose: () => {}
        })
      );

      const chatNameInput = await RTL.waitFor(() => view.getByTestId('land-chat-name-input'));
      assert.equal(chatNameInput.getAttribute('placeholder'), 'SPATIAL 📡 Chat');
      assert.equal(chatNameInput.value, '');

      RTL.fireEvent.change(chatNameInput, { target: { value: 'Signal Lounge' } });
      const formEl = chatNameInput.closest('form');
      assert.ok(formEl, 'Chat Name input should belong to the Land Settings save form');
      RTL.fireEvent.submit(formEl);

      await RTL.waitFor(() => {
        assert.ok(savedSettingsBody, 'updateLandSettings should be called on save');
      });
      assert.equal(savedSettingsBody.chatName, 'Signal Lounge');
      cleanup();
    });

    test('NotificationCenter renders Rename Land action for minted-land notification and triggers open_land_manage', async () => {
      const { default: NotificationCenter } = await loadJsxModule(
        'client/src/components/NotificationCenter.jsx'
      );

      globalThis.fetch = async (url) => {
        if (String(url).includes('/api/notifications')) {
          return new Response(
            JSON.stringify({
              notifications: [
                {
                  id: 'notif-mint-rename-1',
                  category: 'land_activity',
                  severity: 'success',
                  title: '🏗️ Land minted: "Beacon"',
                  message:
                    'Your artwork created new Land "Beacon"! You can update your Land\'s name anytime in Land Settings.',
                  parcelId: 'GLAND-NEWLAND1',
                  actionType: 'open_land_manage',
                  actionLabel: 'Rename Land',
                  meta: {
                    landMinted: true,
                    canRenameLand: true,
                    parcelId: 'GLAND-NEWLAND1',
                    parcelUrl: '?parcel=GLAND-NEWLAND1'
                  },
                  read: false,
                  createdAt: new Date().toISOString()
                }
              ],
              unreadCount: 1,
              preferences: {}
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      };

      const actions = [];
      const view = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-creator', name: 'Creator', username: 'creator' },
          onAction: (item) => actions.push(item)
        })
      );

      const bell = view.getByRole('button', { name: /Notifications/i });
      RTL.fireEvent.click(bell);

      const renameBtn = await RTL.waitFor(() => view.getByTestId('notif-rename-land-btn'));
      assert.ok(renameBtn.textContent.includes('Rename Land'));
      assert.ok(view.container.textContent.includes("update your Land's name"));
      RTL.fireEvent.click(renameBtn);

      assert.equal(actions.length, 1);
      assert.equal(actions[0].actionType, 'open_land_manage');
      assert.equal(actions[0].parcelId, 'GLAND-NEWLAND1');
      cleanup();
    });
  });

  describe('Full-Stack API: Custom Chat Name Persistence & New-Land Mint Rename Notifications', () => {
    let server;
    let baseUrl;
    let tmpDir;
    let userToken;

    before(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-chat-name-notif-'));
      process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'chat-name-notif.sqlite');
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
            email: 'landholder-chat@spray.land',
            name: 'Land Holder',
            username: 'landholder_chat'
          }
        })
      });
      const loginBody = await loginRes.json();
      assert.equal(loginRes.status, 200);
      userToken = loginBody.token;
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

    test('Minting Land via map claim emits rename notification, and Land Settings persists custom chatName into enterChatBoard & /api/parcels', async () => {
      const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userToken}`
        },
        body: JSON.stringify({
          lat: 37.7851,
          lng: -122.4051,
          customName: 'SPATIAL 📡',
          volume: {
            centerLat: 37.7851,
            centerLng: -122.4051,
            widthMeters: 12,
            depthMeters: 12,
            heightMeters: 10
          }
        })
      });
      const claimBody = await claimRes.json();
      assert.equal(claimRes.status, 201, JSON.stringify(claimBody));
      const parcelId = claimBody.parcelId;

      // 1) Notification tells user they can update their Land's name in Land Settings
      const notifRes = await fetch(`${baseUrl}/api/notifications`, {
        headers: { Authorization: `Bearer ${userToken}` }
      });
      const notifBody = await notifRes.json();
      const mintNotif = (notifBody.notifications || []).find((n) => n.parcelId === parcelId);
      assert.ok(mintNotif, 'claiming a new land must emit a notification');
      assert.equal(mintNotif.actionType, 'open_land_manage');
      assert.equal(mintNotif.actionLabel, 'Rename Land');
      assert.match(mintNotif.message, /update your Land's name/i);

      // 2) Save custom chatName via Land Settings
      const settingsRes = await fetch(`${baseUrl}/api/lands/${encodeURIComponent(parcelId)}/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userToken}`
        },
        body: JSON.stringify({
          chatName: 'Signal Lounge',
          chatAccessMode: 'open',
          chatAllowAgents: true
        })
      });
      const settingsBody = await settingsRes.json();
      assert.equal(settingsRes.status, 200, JSON.stringify(settingsBody));
      assert.equal(settingsBody.settings.chatName, 'Signal Lounge');

      // 3) Verify /api/lands/mine and /api/parcels both expose chatName
      const [myLandsRes, parcelsRes] = await Promise.all([
        fetch(`${baseUrl}/api/lands/mine`, {
          headers: { Authorization: `Bearer ${userToken}` }
        }),
        fetch(`${baseUrl}/api/parcels`)
      ]);
      const myLandsBody = await myLandsRes.json();
      const parcelsBody = await parcelsRes.json();
      const myParcel = (myLandsBody.parcels || []).find((p) => p.parcelId === parcelId);
      const pubParcel = (parcelsBody.parcels || []).find((p) => p.parcelId === parcelId);
      assert.equal(myParcel?.chatName, 'Signal Lounge');
      assert.equal(myParcel?.settings?.chatName, 'Signal Lounge');
      assert.equal(pubParcel?.chatName, 'Signal Lounge');
      assert.equal(pubParcel?.settings?.chatName, 'Signal Lounge');

      // 4) Verify enterChatBoard returns chatName from land_settings
      const enterRes = await fetch(`${baseUrl}/api/sculptures/${encodeURIComponent(parcelId)}/chat/enter`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userToken}`
        },
        body: JSON.stringify({
          deviceProfile: { isMobile: true },
          sightProof: {
            selectionMethod: 'ar-camera-raycast',
            rayHit: true,
            inFrustum: true,
            cameraReady: true,
            cameraFrames: 4,
            opticalFlowCorrelation: 0.72,
            lat: 37.7851,
            lng: -122.4051,
            selectedAt: new Date().toISOString()
          }
        })
      });
      const enterBody = await enterRes.json();
      assert.equal(enterRes.status, 200, JSON.stringify(enterBody));
      assert.equal(enterBody.chatName, 'Signal Lounge');
    });

    test('Publishing art/3D model on unclaimed ground turns it into new Land and emits rename-land notification', async () => {
      const pubRes = await fetch(`${baseUrl}/api/sculptures/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userToken}`
        },
        body: JSON.stringify({
          title: 'Neon Cactus',
          description: 'Fresh art that creates a brand new Land',
          termsAccepted: true,
          voxels: [
            { x: 0, y: 0, z: 0, color: '#00f5d4' },
            { x: 0, y: 1, z: 0, color: '#00f5d4' },
            { x: 1, y: 1, z: 0, color: '#ff2a85' }
          ],
          location: {
            lat: 37.7915,
            lng: -122.4185,
            altitude: 12,
            accuracy: 5,
            heading: 0
          },
          proofOfLocation: {
            cameraReady: true,
            cameraFrames: 6,
            opticalFlowCorrelation: 0.78,
            gyroSamples: 8,
            sculptDurationMs: 4200,
            gpsSamples: [
              { lat: 37.7915, lng: -122.4185, accuracy: 5, ts: Date.now() - 3000 },
              { lat: 37.791502, lng: -122.418499, accuracy: 5, ts: Date.now() - 1500 },
              { lat: 37.791501, lng: -122.418501, accuracy: 4, ts: Date.now() }
            ],
            capturedAt: new Date().toISOString()
          },
          deviceProfile: {
            isMobile: true,
            hasCamera: true,
            screenWidth: 390,
            screenHeight: 844
          }
        })
      });
      const pubBody = await pubRes.json();
      assert.equal(pubRes.status, 201, JSON.stringify(pubBody));
      assert.equal(pubBody.mintedNewLand, true);
      const newParcelId = pubBody.sculpture?.parcelId;
      assert.ok(newParcelId, 'published sculpture should create a new parcelId');

      const notifRes = await fetch(`${baseUrl}/api/notifications`, {
        headers: { Authorization: `Bearer ${userToken}` }
      });
      const notifBody = await notifRes.json();
      const artLandNotif = (notifBody.notifications || []).find(
        (n) => n.parcelId === newParcelId && n.meta?.landMinted === true
      );
      assert.ok(artLandNotif, 'art turning into new Land must emit a Land minted notification');
      assert.equal(artLandNotif.actionType, 'open_land_manage');
      assert.equal(artLandNotif.actionLabel, 'Rename Land');
      assert.match(artLandNotif.message, /update your Land's name/i);
    });
  });
});
