import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';
import {
  base64UrlDecode,
  base64UrlEncode,
  buildBrowserNotificationPayload,
  buildVapidAuthHeader,
  encryptWebPushPayload,
  generateVapidKeyPair,
  validatePushEndpointUrl
} from '../shared/webPushService.mjs';

const ROOT = process.cwd();
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

function concatBytes(...chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Independent RFC 8291 (`aes128gcm`) subscriber-side decryptor built directly from the spec,
 * used to cryptographically verify that real browsers (Chrome FCM, Firefox Autopush, Apple APNs)
 * can decrypt payloads produced by `encryptWebPushPayload`.
 */
async function decryptAes128GcmPayload({ body, uaPrivateKey, uaPubRaw, authSecret }) {
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  const salt = bytes.slice(0, 16);
  const rs = new DataView(bytes.buffer, bytes.byteOffset + 16, 4).getUint32(0, false);
  const idlen = bytes[20];
  assert.equal(rs, 4096);
  assert.equal(idlen, 65);
  const asPubRaw = bytes.slice(21, 21 + idlen);
  const ciphertext = bytes.slice(21 + idlen);

  const asPubKey = await globalThis.crypto.subtle.importKey(
    'raw',
    asPubRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: 'ECDH', public: asPubKey },
      uaPrivateKey,
      256
    )
  );
  const keyInfo = concatBytes(TEXT_ENCODER.encode('WebPush: info\0'), uaPubRaw, asPubRaw);
  const ecdhHkdfKey = await globalThis.crypto.subtle.importKey('raw', ecdhSecret, 'HKDF', false, [
    'deriveBits'
  ]);
  const ikm = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: authSecret, info: keyInfo },
      ecdhHkdfKey,
      256
    )
  );
  const ikmHkdfKey = await globalThis.crypto.subtle.importKey('raw', ikm, 'HKDF', false, [
    'deriveBits'
  ]);
  const cekBits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt,
      info: TEXT_ENCODER.encode('Content-Encoding: aes128gcm\0')
    },
    ikmHkdfKey,
    128
  );
  const nonce = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: TEXT_ENCODER.encode('Content-Encoding: nonce\0')
      },
      ikmHkdfKey,
      96
    )
  );
  const cekKey = await globalThis.crypto.subtle.importKey(
    'raw',
    cekBits,
    { name: 'AES-GCM' },
    false,
    ['decrypt']
  );
  const padded = new Uint8Array(
    await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      cekKey,
      ciphertext
    )
  );
  // Strip trailing 0x00 padding then verify final record delimiter 0x02
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end -= 1;
  assert.equal(padded[end], 0x02, 'Expected RFC 8188 final record delimiter 0x02');
  return TEXT_DECODER.decode(padded.slice(0, end));
}

async function generateBrowserSubscriberKeys() {
  const kp = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const uaPubRaw = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', kp.publicKey));
  const authSecret = new Uint8Array(16);
  globalThis.crypto.getRandomValues(authSecret);
  return {
    uaPrivateKey: kp.privateKey,
    uaPubRaw,
    authSecret,
    p256dh: base64UrlEncode(uaPubRaw),
    auth: base64UrlEncode(authSecret)
  };
}

describe('W3C Web Push Cryptography (RFC 8291 aes128gcm & RFC 8292 VAPID ES256)', () => {
  test('encryptWebPushPayload round-trips cleanly through independent RFC 8291 decryption', async () => {
    const subscriber = await generateBrowserSubscriberKeys();
    const original = buildBrowserNotificationPayload(
      {
        id: 'notif-crypto-1',
        title: '🎨 New art "Neon Dragon" on "Ferry Building Plaza"',
        message: '@maya minted "Neon Dragon" on your Land.',
        parcelId: 'GLAND-9Q8ZNB7Z',
        sculptureId: 'sc-99',
        actionType: 'open_sculpture',
        actionLabel: 'View Art',
        category: 'sculpture_on_land',
        severity: 'info'
      },
      'https://spray.land'
    );

    const { body } = await encryptWebPushPayload({
      payload: original,
      p256dh: subscriber.p256dh,
      auth: subscriber.auth
    });

    const decryptedJson = await decryptAes128GcmPayload({
      body,
      uaPrivateKey: subscriber.uaPrivateKey,
      uaPubRaw: subscriber.uaPubRaw,
      authSecret: subscriber.authSecret
    });
    const parsed = JSON.parse(decryptedJson);
    assert.equal(parsed.id, 'notif-crypto-1');
    assert.equal(parsed.tag, 'notif-crypto-1');
    assert.equal(parsed.title, original.title);
    assert.equal(parsed.url, 'https://spray.land/?sculpture=sc-99');
    assert.equal(parsed.actionType, 'open_sculpture');
  });

  test('buildVapidAuthHeader produces a valid RFC 8292 ES256 JWT verifiable with the VAPID public key', async () => {
    const vapid = await generateVapidKeyPair('mailto:alerts@spray.land');
    const endpoint = 'https://fcm.googleapis.com/fcm/send/example-token-123';
    const { authorization, jwt } = await buildVapidAuthHeader({
      endpoint,
      publicKey: vapid.publicKey,
      privateJwk: vapid.privateJwk,
      subject: vapid.subject
    });

    assert.ok(authorization.startsWith('vapid t='));
    assert.ok(authorization.endsWith(`, k=${vapid.publicKey}`));

    const [headerB64, claimsB64, sigB64] = jwt.split('.');
    const header = JSON.parse(TEXT_DECODER.decode(base64UrlDecode(headerB64)));
    const claims = JSON.parse(TEXT_DECODER.decode(base64UrlDecode(claimsB64)));
    assert.equal(header.alg, 'ES256');
    assert.equal(claims.aud, 'https://fcm.googleapis.com');
    assert.equal(claims.sub, 'mailto:alerts@spray.land');
    assert.ok(claims.exp > Math.floor(Date.now() / 1000));

    const verifyKey = await globalThis.crypto.subtle.importKey(
      'raw',
      base64UrlDecode(vapid.publicKey),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const verified = await globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      verifyKey,
      base64UrlDecode(sigB64),
      TEXT_ENCODER.encode(`${headerB64}.${claimsB64}`)
    );
    assert.equal(verified, true);
  });

  test('validatePushEndpointUrl enforces HTTPS and blocks SSRF/private hosts', () => {
    assert.equal(
      validatePushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc123'),
      'https://fcm.googleapis.com/fcm/send/abc123'
    );
    assert.equal(
      validatePushEndpointUrl('https://web.push.apple.com/QBS123'),
      'https://web.push.apple.com/QBS123'
    );
    assert.equal(validatePushEndpointUrl('http://fcm.googleapis.com/fcm/send/abc123'), null);
    assert.equal(validatePushEndpointUrl('https://localhost/push'), null);
    assert.equal(validatePushEndpointUrl('https://127.0.0.1/push'), null);
    assert.equal(validatePushEndpointUrl('https://169.254.169.254/latest/meta-data/'), null);
    assert.equal(validatePushEndpointUrl('https://10.0.0.5/internal'), null);
    assert.equal(validatePushEndpointUrl('https://[::1]/push'), null);
    assert.equal(validatePushEndpointUrl('https://[fd00::1]/push'), null);
    assert.equal(validatePushEndpointUrl('https://user:pass@fcm.googleapis.com/push'), null);
  });
});

describe('Backend 3-Response Gate & Automatic Bell -> Web Push Routing API', () => {
  let server;
  let baseUrl;
  let tmpDir;
  let userToken;
  const pushedRequests = [];
  let nextPushStatus = 201;

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-webpush-api-'));
    process.env.GRAFFILAND_DB_PATH = path.join(tmpDir, 'webpush.sqlite');
    process.env.GRAFFILAND_IPFS_DIR = path.join(tmpDir, 'ipfs');
    process.env.PINATA_JWT = '';
    process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
    process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';

    const { createAppServer } = await import('../server/index.mjs');
    const created = createAppServer({
      publishRateLimit: 100,
      awaitWebPush: true,
      webPushFetchImpl: async (url, opts = {}) => {
        pushedRequests.push({
          url: String(url),
          headers: opts.headers || {},
          body: opts.body instanceof Uint8Array ? opts.body : new Uint8Array(opts.body || [])
        });
        return { status: nextPushStatus, ok: nextPushStatus >= 200 && nextPushStatus < 300 };
      }
    });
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
          email: 'webpush-user@spray.land',
          name: 'WebPush Tester',
          username: 'webpush_tester'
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
        // Ignore Windows SQLite cleanup race
      }
    }
  });

  test('enforces 3 distinct responses before unlocking pushPrompt, delivers encrypted Web Push when enabled, skips when disabled, and prunes 410 Gone endpoints', async () => {
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${userToken}`
    };

    // 1) Before any responses: promptEligible is false
    const initList = await fetch(`${baseUrl}/api/notifications`, { headers: authHeaders }).then(
      (r) => r.json()
    );
    assert.equal(initList.pushPrompt.respondedCount, 0);
    assert.equal(initList.pushPrompt.threshold, 3);
    assert.equal(initList.pushPrompt.promptEligible, false);

    // 2) Respond to 1st, duplicate 1st, 2nd, and 3rd distinct notifications
    const r1 = await fetch(`${baseUrl}/api/notifications/respond`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ notificationId: 'resp-1' })
    }).then((r) => r.json());
    assert.equal(r1.respondedCount, 1);
    assert.equal(r1.promptEligible, false);

    const r1Dup = await fetch(`${baseUrl}/api/notifications/respond`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ notificationId: 'resp-1' })
    }).then((r) => r.json());
    assert.equal(r1Dup.respondedCount, 1);
    assert.equal(r1Dup.promptEligible, false);

    const r2 = await fetch(`${baseUrl}/api/notifications/respond`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ notificationId: 'resp-2' })
    }).then((r) => r.json());
    assert.equal(r2.respondedCount, 2);
    assert.equal(r2.promptEligible, false);

    const r3 = await fetch(`${baseUrl}/api/notifications/respond`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ notificationId: 'resp-3' })
    }).then((r) => r.json());
    assert.equal(r3.respondedCount, 3);
    assert.equal(r3.promptEligible, true);

    // 3) Fetch stable VAPID public key
    const cfg1 = await fetch(`${baseUrl}/api/notifications/push/config`, {
      headers: authHeaders
    }).then((r) => r.json());
    assert.equal(cfg1.supported, true);
    assert.equal(base64UrlDecode(cfg1.publicKey).length, 65);
    const cfg2 = await fetch(`${baseUrl}/api/notifications/push/config`, {
      headers: authHeaders
    }).then((r) => r.json());
    assert.equal(cfg2.publicKey, cfg1.publicKey);

    // 4) Subscribe a real browser ECDH subscription
    const subscriber = await generateBrowserSubscriberKeys();
    const pushEndpoint = 'https://fcm.googleapis.com/fcm/send/sprayland-test-sub-1';
    const subRes = await fetch(`${baseUrl}/api/notifications/push/subscribe`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        subscription: {
          endpoint: pushEndpoint,
          keys: { p256dh: subscriber.p256dh, auth: subscriber.auth }
        },
        platform: 'Win32'
      })
    }).then((r) => r.json());
    assert.equal(subRes.ok, true);
    assert.equal(subRes.subscriptionCount, 1);
    assert.equal(subRes.preferences.browser_push_enabled, true);

    // 5) Mint a Land -> triggers real bell notification -> automatically forwards encrypted Web Push!
    pushedRequests.length = 0;
    nextPushStatus = 201;
    const claimRes = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customName: 'WebPush Plaza',
        lat: 37.7891,
        lng: -122.4012,
        widthMeters: 8,
        depthMeters: 8,
        heightMeters: 6
      })
    });
    assert.equal(claimRes.status, 201);
    assert.equal(pushedRequests.length, 1, 'Expected bell notification to forward via Web Push');
    assert.equal(pushedRequests[0].url, pushEndpoint);
    assert.equal(pushedRequests[0].headers['Content-Encoding'], 'aes128gcm');
    assert.ok(pushedRequests[0].headers.Authorization.startsWith('vapid t='));

    // Decrypt the live HTTP body with subscriber's private key to prove real browser compatibility
    const decrypted = JSON.parse(
      await decryptAes128GcmPayload({
        body: pushedRequests[0].body,
        uaPrivateKey: subscriber.uaPrivateKey,
        uaPubRaw: subscriber.uaPubRaw,
        authSecret: subscriber.authSecret
      })
    );
    assert.match(decrypted.title, /WebPush Plaza/i);
    assert.ok(decrypted.url.includes('?parcel='), 'Deep-link parcel URL must be in push payload');

    // 6) Disable browser_push_enabled -> subsequent bell alerts must NOT push
    await fetch(`${baseUrl}/api/notifications/preferences`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ browser_push_enabled: false })
    });
    pushedRequests.length = 0;
    const claimRes2 = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customName: 'Silent Plaza',
        lat: 37.7931,
        lng: -122.4052,
        widthMeters: 8,
        depthMeters: 8,
        heightMeters: 6
      })
    });
    assert.equal(claimRes2.status, 201);
    assert.equal(pushedRequests.length, 0, 'Disabled preference must not forward Web Push');

    // 7) Re-enable and simulate 410 Gone -> dead endpoint is auto-pruned from DB
    await fetch(`${baseUrl}/api/notifications/preferences`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({ browser_push_enabled: true })
    });
    nextPushStatus = 410;
    const claimRes3 = await fetch(`${baseUrl}/api/lands/claim`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        customName: 'Prune Plaza',
        lat: 37.7971,
        lng: -122.4092,
        widthMeters: 8,
        depthMeters: 8,
        heightMeters: 6
      })
    });
    assert.equal(claimRes3.status, 201);
    assert.equal(pushedRequests.length, 1);

    const cfgAfterPrune = await fetch(`${baseUrl}/api/notifications/push/config`, {
      headers: authHeaders
    }).then((r) => r.json());
    assert.equal(cfgAfterPrune.subscriptionCount, 0, '410 Gone endpoint must be auto-pruned');
  });
});

describe('NotificationCenter 3-Response Browser Opt-In UI & SW Routing', () => {
  let dom;
  let outTmpDir;
  let React;
  let RTL;
  let cleanup;
  let origFetch;
  let origNotification;
  let origPushManager;

  async function loadJsxModule(relPath) {
    const absIn = path.join(ROOT, relPath);
    const absOut = path.join(outTmpDir, `${path.basename(relPath, path.extname(relPath))}.mjs`);
    await esbuild.build({
      entryPoints: [absIn],
      bundle: true,
      format: 'esm',
      platform: 'node',
      packages: 'external',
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
      loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' },
      outfile: absOut
    });
    return import(`${pathToFileURL(absOut).href}?v=${Date.now()}`);
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, '.browser-notif-ui-test-cache-'));
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://spray.land/'
    });
    globalThis.window = dom.window;
    globalThis.document = dom.window.document;
    globalThis.HTMLElement = dom.window.HTMLElement;
    globalThis.Element = dom.window.Element;
    globalThis.Node = dom.window.Node;
    globalThis.CustomEvent = dom.window.CustomEvent;
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });
    globalThis.localStorage = dom.window.localStorage;
    globalThis.sessionStorage = dom.window.sessionStorage;
    origFetch = globalThis.fetch;
    origNotification = globalThis.Notification;
    origPushManager = dom.window.PushManager;

    React = (await import('react')).default;
    RTL = await import('@testing-library/react');
    cleanup = RTL.cleanup;
  });

  after(async () => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    globalThis.Notification = origNotification;
    if (dom?.window) {
      dom.window.Notification = origNotification;
      dom.window.PushManager = origPushManager;
      dom.window.close();
    }
    if (outTmpDir) fs.rmSync(outTmpDir, { recursive: true, force: true });
  });

  test('prompts only after 3 distinct responses, subscribes PushManager + forwards future alerts without duplicates, and routes SW clicks into onAction', async () => {
    const notifMod = await loadJsxModule('client/src/components/NotificationCenter.jsx');
    const NotificationCenter = notifMod.default;
    const vapid = await generateVapidKeyPair();
    const subscriber = await generateBrowserSubscriberKeys();

    const swNotificationsShown = [];
    const swMessageListeners = new Set();
    let swRegisteredScript = '';
    let pushSubscribeKeyLen = 0;
    const savedPushSubscriptions = [];
    const respondedBatches = [];
    const prefPatches = [];
    let activeBrowserPush = false;
    let promptStatus = '';
    const respondedSet = new Set();

    const fakeSubscription = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/jsdom-test-sub',
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/jsdom-test-sub',
        keys: { p256dh: subscriber.p256dh, auth: subscriber.auth }
      }),
      unsubscribe: async () => true
    };
    let currentSub = null;
    const fakeRegistration = {
      pushManager: {
        getSubscription: async () => currentSub,
        subscribe: async ({ applicationServerKey }) => {
          pushSubscribeKeyLen = applicationServerKey?.length || 0;
          currentSub = fakeSubscription;
          return fakeSubscription;
        }
      },
      showNotification: async (title, options) => {
        swNotificationsShown.push({ title, options });
      }
    };

    Object.defineProperty(dom.window.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: async (script) => {
          swRegisteredScript = script;
          return fakeRegistration;
        },
        ready: Promise.resolve(fakeRegistration),
        addEventListener: (type, fn) => {
          if (type === 'message') swMessageListeners.add(fn);
        },
        removeEventListener: (type, fn) => {
          if (type === 'message') swMessageListeners.delete(fn);
        }
      }
    });
    dom.window.PushManager = function PushManager() {};

    let permRequests = 0;
    function MockNotification(title, options) {
      swNotificationsShown.push({ title, options, viaWindowFallback: true });
    }
    MockNotification.permission = 'default';
    MockNotification.requestPermission = async () => {
      permRequests += 1;
      MockNotification.permission = 'granted';
      return 'granted';
    };
    globalThis.Notification = MockNotification;
    dom.window.Notification = MockNotification;

    const serverNotifications = [
      {
        id: 'n-resp-1',
        category: 'sculpture_on_land',
        severity: 'info',
        title: '🎨 Alert One',
        message: 'First bell notification.',
        parcelId: 'GLAND-11111111',
        actionType: 'open_land',
        actionLabel: 'Go to Land',
        read: false,
        createdAt: new Date().toISOString()
      },
      {
        id: 'n-resp-2',
        category: 'sculpture_on_land',
        severity: 'info',
        title: '🎨 Alert Two',
        message: 'Second bell notification.',
        parcelId: 'GLAND-22222222',
        actionType: 'open_land',
        actionLabel: 'Go to Land',
        read: false,
        createdAt: new Date().toISOString()
      },
      {
        id: 'n-resp-3',
        category: 'sculpture_on_land',
        severity: 'info',
        title: '🎨 Alert Three',
        message: 'Third bell notification.',
        parcelId: 'GLAND-33333333',
        actionType: 'open_land',
        actionLabel: 'Go to Land',
        read: false,
        createdAt: new Date().toISOString()
      },
      {
        id: 'n-resp-4',
        category: 'sculpture_on_land',
        severity: 'info',
        title: '🎨 Alert Four',
        message: 'Fourth bell notification stays visible.',
        parcelId: 'GLAND-44444444',
        actionType: 'open_land',
        actionLabel: 'Go to Land',
        read: false,
        createdAt: new Date().toISOString()
      }
    ];

    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      const method = String(opts.method || 'GET').toUpperCase();
      if (u.includes('/api/notifications/respond') && method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        respondedBatches.push(body);
        for (const id of body.ids || [body.notificationId].filter(Boolean)) respondedSet.add(id);
        return new Response(
          JSON.stringify({
            respondedCount: respondedSet.size,
            threshold: 3,
            promptStatus,
            promptEligible: respondedSet.size >= 3 && !activeBrowserPush && promptStatus === ''
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/notifications/push/config') && method === 'GET') {
        return new Response(
          JSON.stringify({ supported: true, publicKey: vapid.publicKey, subscriptionCount: 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/notifications/push/subscribe') && method === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        savedPushSubscriptions.push(body);
        activeBrowserPush = true;
        promptStatus = 'accepted';
        return new Response(
          JSON.stringify({
            ok: true,
            subscriptionCount: 1,
            preferences: {
              sculpture_on_land: true,
              mint_slots_unlocked: true,
              mint_limit_reached: true,
              land_expiring: true,
              land_activity: true,
              governance_proposals: true,
              browser_push_enabled: true,
              browser_push_prompt_status: 'accepted'
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/notifications/preferences') && method === 'PATCH') {
        const body = JSON.parse(opts.body || '{}');
        prefPatches.push(body);
        if (typeof body.browser_push_enabled === 'boolean') activeBrowserPush = body.browser_push_enabled;
        if (typeof body.browser_push_prompt_status === 'string') promptStatus = body.browser_push_prompt_status;
        return new Response(
          JSON.stringify({
            preferences: {
              sculpture_on_land: true,
              mint_slots_unlocked: true,
              mint_limit_reached: true,
              land_expiring: true,
              land_activity: true,
              governance_proposals: true,
              browser_push_enabled: activeBrowserPush,
              browser_push_prompt_status: promptStatus
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (u.includes('/api/notifications/read') && method === 'POST') {
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      if (u.includes('/api/notifications/') && method === 'DELETE') {
        const deletedId = decodeURIComponent(u.split('/api/notifications/')[1].split('?')[0]);
        const idx = serverNotifications.findIndex((n) => n.id === deletedId);
        if (idx >= 0) serverNotifications.splice(idx, 1);
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({
          notifications: serverNotifications,
          unreadCount: serverNotifications.filter((n) => !n.read).length,
          preferences: {
            sculpture_on_land: true,
            mint_slots_unlocked: true,
            mint_limit_reached: true,
            land_expiring: true,
            land_activity: true,
            governance_proposals: true,
            browser_push_enabled: activeBrowserPush,
            responded_count: respondedSet.size,
            browser_push_prompt_status: promptStatus
          },
          pushPrompt: {
            respondedCount: respondedSet.size,
            threshold: 3,
            promptStatus,
            browserPushEnabled: activeBrowserPush,
            promptEligible: respondedSet.size >= 3 && !activeBrowserPush && promptStatus === ''
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    dom.window.localStorage.clear();
    const actions = [];
    const view = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-optin-gate', name: 'OptIn User' },
        variant: 'desktop',
        refreshSignal: 0,
        onAction: (item) => actions.push(item)
      })
    );

    await RTL.waitFor(() => {
      assert.equal(view.getByTestId('notif-unread-badge').textContent, '4');
    });

    // Open Bell: passive auto-read must NOT trigger the browser notifications opt-in card
    RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));
    assert.ok(view.getByText(/Alert One/i));
    assert.equal(view.queryByTestId('notif-browser-optin-card'), null);

    // Respond to 1st, 2nd, and 3rd distinct notifications -> opt-in card appears strictly on the 3rd!
    const dismissBtns = view.getAllByRole('button', { name: /Dismiss notification/i });
    assert.equal(dismissBtns.length, 4);

    RTL.fireEvent.click(dismissBtns[0]);
    assert.equal(view.queryByTestId('notif-browser-optin-card'), null);

    RTL.fireEvent.click(dismissBtns[1]);
    assert.equal(view.queryByTestId('notif-browser-optin-card'), null);

    // Respond to 3rd distinct notification -> opt-in card appears immediately!
    RTL.fireEvent.click(dismissBtns[2]);
    await RTL.waitFor(() => {
      assert.ok(view.getByTestId('notif-browser-optin-card'));
    });
    assert.ok(respondedBatches.length >= 3);

    // User approves Browser Notifications from the opt-in card
    await RTL.act(async () => {
      RTL.fireEvent.click(view.getByTestId('notif-browser-optin-accept'));
    });

    await RTL.waitFor(() => {
      assert.equal(view.queryByTestId('notif-browser-optin-card'), null);
    });
    assert.equal(permRequests, 1);
    assert.equal(swRegisteredScript, '/sw.js');
    assert.equal(pushSubscribeKeyLen, 65, 'PushManager.subscribe must receive 65-byte VAPID key');
    assert.equal(savedPushSubscriptions.length, 1);
    assert.ok(prefPatches.some((p) => p.browser_push_enabled === true));
    assert.ok(
      swNotificationsShown.some((n) => n.options?.tag === 'graffiland-push-enabled'),
      'Expected activation confirmation notification'
    );

    // Push a brand-new bell notification (n-new-5) -> forwarded once via SW showNotification
    swNotificationsShown.length = 0;
    serverNotifications.unshift({
      id: 'n-new-5',
      category: 'sculpture_on_land',
      severity: 'info',
      title: '🎨 Forwarded Sculpture Alert',
      message: 'New 3D model minted on your land.',
      parcelId: 'GLAND-55555555',
      actionType: 'open_land',
      actionLabel: 'Go to Land',
      read: false,
      createdAt: new Date().toISOString()
    });
    view.rerender(
      React.createElement(NotificationCenter, {
        user: { id: 'u-optin-gate', name: 'OptIn User' },
        variant: 'desktop',
        refreshSignal: 1,
        onAction: (item) => actions.push(item)
      })
    );
    await RTL.waitFor(() => {
      assert.ok(swNotificationsShown.some((n) => n.options?.tag === 'n-new-5'));
    });

    // Simulate SW already pushing n-new-6 in the background before the poll arrives -> ZERO duplicate
    for (const fn of swMessageListeners) {
      fn({ data: { type: 'SPRAYLAND_PUSH_DELIVERED', notificationId: 'n-new-6', tag: 'n-new-6' } });
    }
    serverNotifications.unshift({
      id: 'n-new-6',
      category: 'land_activity',
      severity: 'success',
      title: '💎 Already Pushed In Background',
      message: 'Should not duplicate in foreground poll.',
      parcelId: 'GLAND-66666666',
      actionType: 'open_land',
      actionLabel: 'Go to Land',
      read: false,
      createdAt: new Date().toISOString()
    });
    view.rerender(
      React.createElement(NotificationCenter, {
        user: { id: 'u-optin-gate', name: 'OptIn User' },
        variant: 'desktop',
        refreshSignal: 2,
        onAction: (item) => actions.push(item)
      })
    );
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(
      swNotificationsShown.filter((n) => n.options?.tag === 'n-new-6').length,
      0,
      'Notification already delivered by Service Worker push must not duplicate in foreground poll'
    );

    // Simulate clicking the OS notification -> SW sends SPRAYLAND_NOTIFICATION_CLICK -> routes to onAction
    for (const fn of swMessageListeners) {
      fn({
        data: {
          type: 'SPRAYLAND_NOTIFICATION_CLICK',
          notification: {
            id: 'n-new-6',
            actionType: 'open_land',
            parcelId: 'GLAND-66666666'
          }
        }
      });
    }
    await RTL.waitFor(() => {
      assert.ok(actions.some((a) => a.parcelId === 'GLAND-66666666'));
    });

    cleanup();

    // Verify "Not now" dismissal persists and hides the opt-in card permanently for a second user
    MockNotification.permission = 'default';
    activeBrowserPush = false;
    promptStatus = '';
    respondedSet.clear();
    respondedSet.add('d-1');
    respondedSet.add('d-2');
    respondedSet.add('d-3');
    prefPatches.length = 0;

    const view2 = RTL.render(
      React.createElement(NotificationCenter, {
        user: { id: 'u-optin-dismiss', name: 'Dismiss User' },
        variant: 'desktop'
      })
    );
    await RTL.waitFor(() => {
      assert.ok(view2.getByRole('button', { name: /Notifications/i }));
    });
    RTL.fireEvent.click(view2.getByRole('button', { name: /Notifications/i }));
    await RTL.waitFor(() => {
      assert.ok(view2.getByTestId('notif-browser-optin-card'));
    });
    RTL.fireEvent.click(view2.getByTestId('notif-browser-optin-dismiss'));
    await RTL.waitFor(() => {
      assert.equal(view2.queryByTestId('notif-browser-optin-card'), null);
    });
    assert.ok(prefPatches.some((p) => p.browser_push_prompt_status === 'dismissed'));
    cleanup();
  });

  test('detects iPhone Safari, iPadOS desktop-mode Safari, and iOS in-app WebViews and displays Add to Home Screen setup guide in Inbox & Settings', async () => {
    const helperMod = await loadJsxModule('client/src/utils/browserNotifications.js');
    const { getIosWebPushContext, getIosHomeScreenGuideCopy, shouldOfferBrowserPushPrompt } =
      helperMod;

    // 1) Regular iPhone Safari tab (no Notification API until installed to Home Screen)
    const iphoneSafari = getIosWebPushContext({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
      standalone: false,
      hasNotification: false
    });
    assert.equal(iphoneSafari.isIos, true);
    assert.equal(iphoneSafari.deviceLabel, 'iPhone');
    assert.equal(iphoneSafari.browser, 'safari');
    assert.equal(iphoneSafari.needsHomeScreenInstall, true);
    assert.equal(
      shouldOfferBrowserPushPrompt({
        user: { id: 'u-ios' },
        respondedCount: 2,
        browserPermission: 'unsupported',
        iosNeedsHomeScreenInstall: iphoneSafari.needsHomeScreenInstall
      }),
      false
    );
    assert.equal(
      shouldOfferBrowserPushPrompt({
        user: { id: 'u-ios' },
        respondedCount: 3,
        browserPermission: 'unsupported',
        iosNeedsHomeScreenInstall: iphoneSafari.needsHomeScreenInstall
      }),
      true
    );

    // 2) Modern iPadOS desktop-mode Safari (Macintosh UA + multi-touch)
    const ipadDesktop = getIosWebPushContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
      standalone: false,
      hasNotification: false
    });
    assert.equal(ipadDesktop.isIos, true);
    assert.equal(ipadDesktop.deviceLabel, 'iPad');
    assert.equal(ipadDesktop.needsHomeScreenInstall, true);

    // 3) iOS Instagram in-app WebView -> copy asks to Open in Safari first & shows Copy Link button
    const instaWebView = getIosWebPushContext({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0',
      platform: 'iPhone',
      maxTouchPoints: 5,
      standalone: false,
      hasNotification: false
    });
    assert.equal(instaWebView.isInAppWebView, true);
    assert.equal(instaWebView.needsHomeScreenInstall, true);
    const instaCopy = getIosHomeScreenGuideCopy(instaWebView);
    assert.equal(instaCopy.showCopyLink, true);
    assert.match(instaCopy.title, /Open in Safari/i);

    // 4) Installed iOS Home Screen standalone PWA -> no install guide needed, uses real Web Push
    const iphonePwa = getIosWebPushContext({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
      standalone: true,
      hasNotification: true
    });
    assert.equal(iphonePwa.isStandalone, true);
    assert.equal(iphonePwa.needsHomeScreenInstall, false);

    // 5) Desktop Chrome -> not iOS
    const desktopChrome = getIosWebPushContext({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 0,
      standalone: false,
      hasNotification: true
    });
    assert.equal(desktopChrome.isIos, false);
    assert.equal(desktopChrome.needsHomeScreenInstall, false);

    // 6) Live React UI render on simulated iPhone Safari tab (window.Notification === undefined)
    const notifMod = await loadJsxModule('client/src/components/NotificationCenter.jsx');
    const NotificationCenter = notifMod.default;
    const origUaDesc = Object.getOwnPropertyDescriptor(dom.window.navigator, 'userAgent');
    const origPlatDesc = Object.getOwnPropertyDescriptor(dom.window.navigator, 'platform');
    const origTouchDesc = Object.getOwnPropertyDescriptor(dom.window.navigator, 'maxTouchPoints');

    Object.defineProperty(dom.window.navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
    });
    Object.defineProperty(dom.window.navigator, 'platform', {
      configurable: true,
      value: 'iPhone'
    });
    Object.defineProperty(dom.window.navigator, 'maxTouchPoints', {
      configurable: true,
      value: 5
    });
    globalThis.Notification = undefined;
    dom.window.Notification = undefined;

    let accountPushEnabled = false;
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/api/notifications/read')) {
        return new Response(JSON.stringify({ unreadCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(
        JSON.stringify({
          notifications: [],
          unreadCount: 0,
          preferences: {
            sculpture_on_land: true,
            mint_slots_unlocked: true,
            mint_limit_reached: true,
            land_expiring: true,
            land_activity: true,
            governance_proposals: true,
            browser_push_enabled: accountPushEnabled,
            responded_count: 3,
            browser_push_prompt_status: accountPushEnabled ? 'accepted' : ''
          },
          pushPrompt: {
            respondedCount: 3,
            threshold: 3,
            promptStatus: accountPushEnabled ? 'accepted' : '',
            browserPushEnabled: accountPushEnabled,
            promptEligible: !accountPushEnabled
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    try {
      dom.window.localStorage.clear();
      const view = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-ios-safari', name: 'iPhone User' },
          variant: 'mobile'
        })
      );

      await RTL.waitFor(() => {
        assert.ok(view.getByRole('button', { name: /Notifications/i }));
      });
      RTL.fireEvent.click(view.getByRole('button', { name: /Notifications/i }));

      // Opt-in card MUST appear on iPhone Safari after 3 responses even though window.Notification is undefined
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('notif-browser-optin-card'));
      });
      assert.match(view.getByTestId('notif-browser-optin-card').textContent, /iPhone/i);
      assert.equal(view.queryByTestId('notif-ios-install-guide'), null);

      // Tapping the CTA expands the 3-step Safari "Add to Home Screen" guide
      RTL.fireEvent.click(view.getByTestId('notif-browser-optin-accept'));
      await RTL.waitFor(() => {
        assert.ok(view.getByTestId('notif-ios-install-guide'));
      });
      const guideText = view.getByTestId('notif-ios-install-guide').textContent;
      assert.match(guideText, /Share icon/i);
      assert.match(guideText, /Add to Home Screen/i);

      // Settings tab exposes an ENABLED "How to Enable" / "Hide Steps" button instead of dead "Not supported"
      RTL.fireEvent.click(view.getByTestId('notif-tab-settings'));
      const settingsToggleBtn = view.getByRole('button', { name: /Hide Steps|How to Enable/i });
      assert.equal(settingsToggleBtn.disabled, false);
      assert.ok(view.getByTestId('notif-ios-install-guide'));
      RTL.fireEvent.click(settingsToggleBtn);
      assert.equal(view.queryByTestId('notif-ios-install-guide'), null);

      cleanup();

      // Cross-device sync on iPhone Safari: user enabled push on Desktop -> shows iPhone Home Screen sync card
      accountPushEnabled = true;
      const viewSync = RTL.render(
        React.createElement(NotificationCenter, {
          user: { id: 'u-ios-sync', name: 'Sync User' },
          variant: 'mobile'
        })
      );
      await RTL.waitFor(() => {
        assert.ok(viewSync.getByRole('button', { name: /Notifications/i }));
      });
      RTL.fireEvent.click(viewSync.getByRole('button', { name: /Notifications/i }));
      await RTL.waitFor(() => {
        assert.ok(viewSync.getByTestId('notif-browser-device-sync-card'));
      });
      RTL.fireEvent.click(viewSync.getByTestId('notif-browser-device-sync-accept'));
      await RTL.waitFor(() => {
        assert.ok(viewSync.getByTestId('notif-ios-install-guide'));
      });
      cleanup();
    } finally {
      if (origUaDesc) Object.defineProperty(dom.window.navigator, 'userAgent', origUaDesc);
      if (origPlatDesc) Object.defineProperty(dom.window.navigator, 'platform', origPlatDesc);
      if (origTouchDesc) Object.defineProperty(dom.window.navigator, 'maxTouchPoints', origTouchDesc);
    }
  });
});
