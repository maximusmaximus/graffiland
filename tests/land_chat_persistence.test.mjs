import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';
import { JSDOM } from 'jsdom';

const testTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graffiland-chat-persist-'));
process.env.GRAFFILAND_DB_PATH = path.join(testTmpDir, 'test.sqlite');
process.env.GRAFFILAND_IPFS_DIR = path.join(testTmpDir, 'ipfs');
process.env.PINATA_JWT = '';
process.env.ROBINHOOD_CONTRACT_ADDRESS = '';
process.env.ROBINHOOD_RELAYER_PRIVATE_KEY = '';
process.env.ROBINHOOD_ROYALTY_RECEIVER = '';

const { createAppServer } = await import('../server/index.mjs');
const { getDb } = await import('../server/db.mjs');
const chatCrypto = await import('../client/src/utils/chatCrypto.js');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

function makeValidPol(lat, lng, overrides = {}) {
  const now = Date.now();
  return {
    cameraFrames: 12,
    gyroSamples: 24,
    gyroVariance: 3.1,
    opticalFlowCorrelation: 0.74,
    opticalFlowSamples: 8,
    gpsSamples: [
      { lat, lng, accuracy: 8, altitude: 22, ts: now - 5000 },
      { lat: lat + 0.00001, lng: lng + 0.00001, accuracy: 7, altitude: 22, ts: now - 2500 },
      { lat, lng, accuracy: 6, altitude: 22, ts: now }
    ],
    horizonLuma: 150,
    ambientPalette: ['#112233', '#223344', '#334455', '#445566', '#556677'],
    visualDHash: 'a1b2c3d4e5f60718',
    sceneScan: { optimal: true, scannedCount: 9, targetCount: 9, coveragePct: 100 },
    ...overrides
  };
}

function createFakeIndexedDb() {
  const backing = new Map();
  const makeReq = (fn) => {
    const req = { result: undefined, onsuccess: null, onerror: null, onupgradeneeded: null };
    queueMicrotask(() => {
      try {
        fn(req);
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  };
  const dbObj = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => ({}),
    transaction: () => {
      const tx = {
        oncomplete: null,
        onerror: null,
        objectStore: () => ({
          get: (k) =>
            makeReq((req) => {
              req.result = backing.has(k) ? backing.get(k) : undefined;
              req.onsuccess?.({ target: req });
            }),
          put: (v, k) => {
            backing.set(k, v);
            queueMicrotask(() => tx.oncomplete?.());
            return {};
          },
          delete: (k) => {
            backing.delete(k);
            queueMicrotask(() => tx.oncomplete?.());
            return {};
          },
          openCursor: () => {
            const entries = Array.from(backing.entries());
            let idx = 0;
            const req = { result: null, onsuccess: null, onerror: null };
            const emitNext = () => {
              queueMicrotask(() => {
                if (idx >= entries.length) {
                  req.result = null;
                  req.onsuccess?.({ target: req });
                  return;
                }
                const [k, v] = entries[idx];
                idx += 1;
                req.result = {
                  key: k,
                  value: v,
                  continue: () => emitNext()
                };
                req.onsuccess?.({ target: req });
              });
            };
            emitNext();
            return req;
          }
        })
      };
      return tx;
    }
  };
  return {
    backing,
    api: {
      open: () =>
        makeReq((req) => {
          req.result = dbObj;
          req.onupgradeneeded?.({ target: req });
          req.onsuccess?.({ target: req });
        })
    }
  };
}

describe('Persistent Land Chat: Hidden Boards, Split Legacy Boards, Multi-Epoch History, Latest-200 Window & Vault Recovery', () => {
  let srv;
  let baseUrl;
  let db;
  let dom;
  let React;
  let RTL;
  let cleanup;
  let outTmpDir;
  let origFetch;

  async function apiJson(pathname, opts = {}) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        ...(opts.headers || {})
      }
    });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
    return { status: res.status, body };
  }

  async function loginDevUser(email, name, username) {
    const auth = await apiJson('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ devProfile: { email, name } })
    });
    assert.equal(auth.status, 200, JSON.stringify(auth.body));
    const token = auth.body.token;
    if (username) {
      const upd = await apiJson('/api/profile', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ username })
      });
      assert.equal(upd.status, 200, JSON.stringify(upd.body));
    }
    return { token, user: auth.body.user };
  }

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

  const mobileUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148';

  async function makeSight(idObj, sculptureId, parcelId, lat, lng) {
    return chatCrypto.signSightProof(idObj, {
      sculptureId,
      parcelId,
      sightProof: {
        selectionMethod: 'ar-camera-raycast',
        rayHit: true,
        inFrustum: true,
        cameraReady: true,
        cameraFrames: 8,
        opticalFlowCorrelation: 0.85,
        visualDHash: 'a1b2c3d4e5f60718',
        lat,
        lng,
        altitude: 22,
        selectedAt: new Date().toISOString()
      }
    });
  }

  before(async () => {
    outTmpDir = fs.mkdtempSync(path.join(ROOT, 'node_modules', '.cache-land-chat-persist-'));
    const { server } = createAppServer();
    srv = server;
    db = getDb();
    await new Promise((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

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

  after(async () => {
    cleanup?.();
    if (origFetch !== undefined) globalThis.fetch = origFetch;
    dom?.window?.close();
    if (srv) {
      await new Promise((resolve) => srv.close(resolve));
    }
    try {
      fs.rmSync(outTmpDir, { recursive: true, force: true });
      fs.rmSync(testTmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  });

  test('1. Hiding the original sculpture NEVER orphans Land Chat history, and posting to the canonical board still succeeds', async () => {
    const lat = 39.7311;
    const lng = -121.8412;
    const owner = await loginDevUser('persist-hidden@spray.test', 'Persist Owner', 'persistowner');

    const pub1 = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        title: 'Original Anchor Piece',
        description: 'First artwork claiming this Land.',
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
          { x: 0, y: 0.05, z: 0, color: '#ff3e7f', material: 'matte' },
          { x: 0, y: 0.1, z: 0, color: '#ffd166', material: 'glass' }
        ],
        location: { lat, lng, accuracy: 6, altitude: 22 },
        proofOfLocation: makeValidPol(lat, lng),
        deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 },
        termsAccepted: true
      })
    });
    assert.equal(pub1.status, 201, JSON.stringify(pub1.body));
    const sc1 = pub1.body.sculpture;
    const parcelId = sc1.parcelId;

    const pub2 = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        title: 'Second Piece',
        description: 'Remaining visible artwork on this Land.',
        targetParcelId: parcelId,
        autoFit: true,
        voxels: [
          { x: 0.4, y: 0, z: 0, color: '#ffd166', material: 'neon' },
          { x: 0.4, y: 0.05, z: 0, color: '#00f5d4', material: 'matte' },
          { x: 0.4, y: 0.1, z: 0, color: '#ff3e7f', material: 'glass' }
        ],
        location: { lat, lng, accuracy: 6, altitude: 22 },
        proofOfLocation: makeValidPol(lat, lng),
        deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 },
        termsAccepted: true
      })
    });
    assert.equal(pub2.status, 201, JSON.stringify(pub2.body));
    const sc2 = pub2.body.sculpture;

    const ownerId = await chatCrypto.getOrCreateDeviceIdentity(owner.user.id);
    const roomKey1 = chatCrypto.generateRoomKeyB64();
    const { roomKeyCommit } = await chatCrypto.computeRoomPossessionProof(roomKey1, sc1.id, 1);
    const selfWrap = await chatCrypto.wrapRoomKeyForRecipient({
      roomKeyB64: roomKey1,
      sculptureId: sc1.id,
      keyEpoch: 1,
      recipientEcdhPubJwk: ownerId.ecdhPublicJwk,
      recipientPubFp: ownerId.pubFingerprint,
      grantorIdentity: ownerId
    });

    const initRes = await apiJson(`/api/sculptures/${sc1.id}/chat/init`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        ownerEcdhPubJwk: ownerId.ecdhPublicJwk,
        ownerSignPubJwk: ownerId.signPublicJwk,
        ownerPubFp: ownerId.pubFingerprint,
        selfGrantEnvelope: selfWrap.wrappedKeyJson,
        selfGrantSig: selfWrap.grantSig,
        roomKeyCommit,
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(initRes.status, 200, JSON.stringify(initRes.body));

    const enc1 = await chatCrypto.encryptChatMessage({
      roomKeyB64: roomKey1,
      sculptureId: sc1.id,
      keyEpoch: 1,
      senderSub: owner.user.id,
      identity: ownerId,
      text: 'Message posted before original sculpture was hidden!',
      authorName: '@persistowner',
      authorUsername: 'persistowner'
    });
    const post1 = await apiJson(`/api/sculptures/${sc1.id}/chat/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        ...enc1,
        sightProof: await makeSight(ownerId, sc1.id, parcelId, lat, lng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(post1.status, 200, JSON.stringify(post1.body));

    // Hide the original sculpture that hosted the chat board!
    db.prepare('UPDATE sculptures SET hidden = 1 WHERE id = ?').run(sc1.id);

    // Entering via sc2 MUST still resolve to sc1's board and return message #1
    const enterViaSc2 = await apiJson(`/api/sculptures/${sc2.id}/chat/enter`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        requesterPubFp: ownerId.pubFingerprint,
        sightProof: await makeSight(ownerId, sc2.id, parcelId, lat, lng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(enterViaSc2.status, 200, JSON.stringify(enterViaSc2.body));
    assert.equal(enterViaSc2.body.initialized, true);
    assert.equal(enterViaSc2.body.boardId, sc1.id);
    assert.equal(enterViaSc2.body.messages.length, 1);

    // Posting a 2nd message directly to boardId (= sc1.id, even though sc1 is hidden!) MUST succeed (no 404!)
    const enc2 = await chatCrypto.encryptChatMessage({
      roomKeyB64: roomKey1,
      sculptureId: sc1.id,
      keyEpoch: 1,
      senderSub: owner.user.id,
      identity: ownerId,
      text: 'Second message after sc1 was hidden!',
      authorName: '@persistowner',
      authorUsername: 'persistowner'
    });
    const post2 = await apiJson(`/api/sculptures/${sc1.id}/chat/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        ...enc2,
        sightProof: await makeSight(ownerId, sc1.id, parcelId, lat, lng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(post2.status, 200, JSON.stringify(post2.body));

    // Verify /api/sculptures/:sc2 reports the full land-wide count (2) including the hidden sculpture's board!
    const sc2Meta = await apiJson(`/api/sculptures/${sc2.id}`);
    assert.equal(sc2Meta.status, 200);
    assert.equal(sc2Meta.body.sculpture.chatSummary.initialized, true);
    assert.equal(sc2Meta.body.sculpture.chatSummary.messageCount, 2);
  });

  test('2. Legacy split boards + multiple epochs on the same Land unify seamlessly (Twin Palms recovery pattern)', async () => {
    const lat = 39.7395;
    const lng = -121.8495;
    const owner = await loginDevUser('persist-split@spray.test', 'Split Owner', 'splitowner');

    const pubLegacy = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        title: 'Legacy Hidden Board Art',
        description: 'Legacy piece with its own older chat board.',
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
          { x: 0, y: 0.05, z: 0, color: '#ff3e7f', material: 'matte' },
          { x: 0, y: 0.1, z: 0, color: '#ffd166', material: 'glass' }
        ],
        location: { lat, lng, accuracy: 6, altitude: 22 },
        proofOfLocation: makeValidPol(lat, lng),
        deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 },
        termsAccepted: true
      })
    });
    assert.equal(pubLegacy.status, 201);
    const scLegacy = pubLegacy.body.sculpture;
    const parcelId = scLegacy.parcelId;

    const pubActive = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        title: 'Active Visible Art',
        description: 'Visible piece on the same Land.',
        targetParcelId: parcelId,
        autoFit: true,
        voxels: [
          { x: 0.5, y: 0, z: 0, color: '#ff3e7f', material: 'neon' },
          { x: 0.5, y: 0.05, z: 0, color: '#ffd166', material: 'matte' },
          { x: 0.5, y: 0.1, z: 0, color: '#00f5d4', material: 'glass' }
        ],
        location: { lat, lng, accuracy: 6, altitude: 22 },
        proofOfLocation: makeValidPol(lat, lng),
        deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 },
        termsAccepted: true
      })
    });
    assert.equal(pubActive.status, 201);
    const scActive = pubActive.body.sculpture;

    // Simulate production Twin Palms state:
    // - scLegacy (hidden=1) has epoch 1 msg (from lost old phone) + epoch 2 msg (from current phone)
    // - scActive (hidden=0) has epoch 1 msg (from current phone, newer timestamp)
    const oldLostPhone = await chatCrypto.getOrCreateDeviceIdentity('lost-old-phone');
    const curPhone = await chatCrypto.getOrCreateDeviceIdentity('split-current-phone');

    const legacyEp1Key = chatCrypto.generateRoomKeyB64();
    const legacyEp2Key = chatCrypto.generateRoomKeyB64();
    const activeEp1Key = chatCrypto.generateRoomKeyB64();

    const { roomKeyCommit: legacyEp2Commit } = await chatCrypto.computeRoomPossessionProof(
      legacyEp2Key,
      scLegacy.id,
      2
    );
    const { roomKeyCommit: activeEp1Commit } = await chatCrypto.computeRoomPossessionProof(
      activeEp1Key,
      scActive.id,
      1
    );

    const legacyEp2Wrap = await chatCrypto.wrapRoomKeyForRecipient({
      roomKeyB64: legacyEp2Key,
      sculptureId: scLegacy.id,
      keyEpoch: 2,
      recipientEcdhPubJwk: curPhone.ecdhPublicJwk,
      recipientPubFp: curPhone.pubFingerprint,
      grantorIdentity: curPhone
    });
    const activeEp1Wrap = await chatCrypto.wrapRoomKeyForRecipient({
      roomKeyB64: activeEp1Key,
      sculptureId: scActive.id,
      keyEpoch: 1,
      recipientEcdhPubJwk: curPhone.ecdhPublicJwk,
      recipientPubFp: curPhone.pubFingerprint,
      grantorIdentity: curPhone
    });

    const t1 = '2026-11-24T05:42:59.000Z';
    const t2 = '2026-11-30T00:08:00.000Z';
    const t3 = '2026-12-03T06:21:00.000Z';

    db.prepare('UPDATE sculptures SET hidden = 1 WHERE id = ?').run(scLegacy.id);
    db.prepare(
      `INSERT INTO sculpture_chat_boards (sculpture_id, creator_sub, key_epoch, room_key_commit, clue_prompt, clue_wrapped_json, auto_grant_pol, created_at, updated_at)
       VALUES (?, ?, 2, ?, '', '', 1, ?, ?)`
    ).run(scLegacy.id, owner.user.id, legacyEp2Commit, t1, t2);
    db.prepare(
      `INSERT INTO sculpture_chat_boards (sculpture_id, creator_sub, key_epoch, room_key_commit, clue_prompt, clue_wrapped_json, auto_grant_pol, created_at, updated_at)
       VALUES (?, ?, 1, ?, '', '', 1, ?, ?)`
    ).run(scActive.id, owner.user.id, activeEp1Commit, t1, t3);

    const insertGrant = db.prepare(
      `INSERT INTO sculpture_chat_grants (
        id, sculpture_id, key_epoch, requester_sub, requester_name,
        requester_ecdh_pub_jwk, requester_sign_pub_jwk, requester_pub_fp,
        sight_proof_json, sight_score, sight_distance_m, status,
        grantor_sub, grantor_ecdh_pub_jwk, grantor_sign_pub_jwk, wrapped_key_json, grant_sig,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 100, 0, 'granted', ?, ?, ?, ?, ?, ?, ?)`
    );
    insertGrant.run(
      crypto.randomUUID(),
      scLegacy.id,
      2,
      owner.user.id,
      'Split Owner',
      JSON.stringify(curPhone.ecdhPublicJwk),
      JSON.stringify(curPhone.signPublicJwk),
      curPhone.pubFingerprint,
      owner.user.id,
      JSON.stringify(curPhone.ecdhPublicJwk),
      JSON.stringify(curPhone.signPublicJwk),
      JSON.stringify(legacyEp2Wrap.wrappedKeyJson),
      legacyEp2Wrap.grantSig,
      t2,
      t2
    );
    insertGrant.run(
      crypto.randomUUID(),
      scActive.id,
      1,
      owner.user.id,
      'Split Owner',
      JSON.stringify(curPhone.ecdhPublicJwk),
      JSON.stringify(curPhone.signPublicJwk),
      curPhone.pubFingerprint,
      owner.user.id,
      JSON.stringify(curPhone.ecdhPublicJwk),
      JSON.stringify(curPhone.signPublicJwk),
      JSON.stringify(activeEp1Wrap.wrappedKeyJson),
      activeEp1Wrap.grantSig,
      t3,
      t3
    );

    const encLost = await chatCrypto.encryptChatMessage({
      roomKeyB64: legacyEp1Key,
      sculptureId: scLegacy.id,
      keyEpoch: 1,
      senderSub: owner.user.id,
      identity: oldLostPhone,
      text: 'From lost Nov 24 phone',
      authorName: '@splitowner',
      authorUsername: 'splitowner'
    });
    const encLegacyRec = await chatCrypto.encryptChatMessage({
      roomKeyB64: legacyEp2Key,
      sculptureId: scLegacy.id,
      keyEpoch: 2,
      senderSub: owner.user.id,
      identity: curPhone,
      text: 'Recovered from hidden Happy Maxident board!',
      authorName: '@splitowner',
      authorUsername: 'splitowner'
    });
    const encActiveRec = await chatCrypto.encryptChatMessage({
      roomKeyB64: activeEp1Key,
      sculptureId: scActive.id,
      keyEpoch: 1,
      senderSub: owner.user.id,
      identity: curPhone,
      text: 'Latest message on First Plant board!',
      authorName: '@splitowner',
      authorUsername: 'splitowner'
    });

    const insertMsg = db.prepare(
      `INSERT INTO sculpture_chat_messages (
        id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
        iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertMsg.run(
      encLost.id,
      scLegacy.id,
      1,
      owner.user.id,
      encLost.senderPubFp,
      JSON.stringify(encLost.senderSignPubJwk),
      encLost.ivB64,
      encLost.ciphertextB64,
      encLost.aadJson,
      encLost.signatureB64,
      t1
    );
    insertMsg.run(
      encLegacyRec.id,
      scLegacy.id,
      2,
      owner.user.id,
      encLegacyRec.senderPubFp,
      JSON.stringify(encLegacyRec.senderSignPubJwk),
      encLegacyRec.ivB64,
      encLegacyRec.ciphertextB64,
      encLegacyRec.aadJson,
      encLegacyRec.signatureB64,
      t2
    );
    insertMsg.run(
      encActiveRec.id,
      scActive.id,
      1,
      owner.user.id,
      encActiveRec.senderPubFp,
      JSON.stringify(encActiveRec.senderSignPubJwk),
      encActiveRec.ivB64,
      encActiveRec.ciphertextB64,
      encActiveRec.aadJson,
      encActiveRec.signatureB64,
      t3
    );

    // Backend enterChatBoard MUST unify BOTH boards, return BOTH grants, and return ALL 3 messages chronologically!
    const enterRes = await apiJson(`/api/sculptures/${scActive.id}/chat/enter`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        requesterPubFp: curPhone.pubFingerprint,
        sightProof: await makeSight(curPhone, scActive.id, parcelId, lat, lng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(enterRes.status, 200, JSON.stringify(enterRes.body));
    assert.equal(enterRes.body.boardId, scActive.id, 'Most recently active board is canonical');
    assert.ok(enterRes.body.relatedBoardIds.includes(scActive.id));
    assert.ok(enterRes.body.relatedBoardIds.includes(scLegacy.id));
    assert.equal(enterRes.body.myGrants.length, 2, 'Must return grants for BOTH boards/epochs');
    assert.equal(enterRes.body.messages.length, 3, 'Must return all 3 messages across both boards');
    assert.equal(enterRes.body.totalMessageCount, 3);
    assert.deepEqual(
      enterRes.body.messages.map((m) => m.id),
      [encLost.id, encLegacyRec.id, encActiveRec.id]
    );

    // Client SculptureChatDrawer MUST unwrap BOTH grants (even with a bogus stale local key cached!),
    // decrypt BOTH recoverable messages across sibling boards, and show a calm banner for the 1 lost-device msg!
    globalThis.localStorage.clear();
    // Seed curPhone identity under owner.user.id AND intentionally plant a CORRUPTED stale local room key!
    globalThis.localStorage.setItem(
      `graffiland_e2ee_id_v1_${owner.user.id}`,
      JSON.stringify({
        ecdhPrivateJwk: curPhone.ecdhPrivateJwk,
        ecdhPublicJwk: curPhone.ecdhPublicJwk,
        signPrivateJwk: curPhone.signPrivateJwk,
        signPublicJwk: curPhone.signPublicJwk,
        pubFingerprint: curPhone.pubFingerprint
      })
    );
    chatCrypto.saveLocalRoomKey(owner.user.id, scActive.id, 1, chatCrypto.generateRoomKeyB64());

    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/chat/enter')) {
        return new Response(JSON.stringify(enterRes.body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        });
      }
      return new Response(JSON.stringify({ ok: true, grants: [], meta: { hasPins: false, batchSeq: 0 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    };

    try {
      const { default: SculptureChatDrawer } = await loadJsxModule(
        'client/src/components/SculptureChatDrawer.jsx'
      );
      const view = RTL.render(
        React.createElement(SculptureChatDrawer, {
          sculpture: {
            id: scActive.id,
            title: 'Active Visible Art',
            parcelId,
            parcelName: 'Twin Palms Test',
            creatorSub: owner.user.id,
            creatorUsername: 'splitowner',
            distanceMeters: 2.5
          },
          user: { id: owner.user.id, username: 'splitowner' },
          location: { lat, lng, altitude: 22 },
          cameraReady: true,
          onRequestLogin: () => {},
          onClose: () => {}
        })
      );

      await RTL.waitFor(() => {
        const bubbles = view.getAllByTestId('chat-bubble');
        assert.equal(bubbles.length, 2);
      });

      const bubbleTexts = view.getAllByTestId('chat-bubble').map((el) => el.textContent || '');
      assert.ok(
        bubbleTexts[0].includes('Recovered from hidden Happy Maxident board!'),
        `Expected recovered legacy board message first, got: ${bubbleTexts[0]}`
      );
      assert.ok(
        bubbleTexts[1].includes('Latest message on First Plant board!'),
        `Expected active board message second, got: ${bubbleTexts[1]}`
      );

      const priorBanner = view.getByTestId('chat-prior-epoch-banner');
      assert.match(priorBanner.textContent, /1 earlier message was encrypted on a previous device key/i);
      assert.equal(
        chatCrypto.loadLocalRoomKey(owner.user.id, scActive.id, 1),
        activeEp1Key,
        'Bogus stale local key must be evicted and replaced with the verified unwrapped grant key'
      );
      assert.equal(
        chatCrypto.loadLocalRoomKey(owner.user.id, scLegacy.id, 2),
        legacyEp2Key,
        'Legacy sibling board key must also be persisted locally after unwrap'
      );
      cleanup();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test('3. Latest-200 chronological window returns messages #6..#205 (never drops newest posts)', async () => {
    const lat = 39.7445;
    const lng = -121.8555;
    const owner = await loginDevUser('persist-205@spray.test', 'Busy Owner', 'busyowner');

    const pub = await apiJson('/api/sculptures/publish', {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        title: 'Busy Plaza Art',
        description: 'Tests >200 messages chronological window.',
        voxels: [
          { x: 0, y: 0, z: 0, color: '#00f5d4', material: 'neon' },
          { x: 0, y: 0.05, z: 0, color: '#ff3e7f', material: 'matte' },
          { x: 0, y: 0.1, z: 0, color: '#ffd166', material: 'glass' }
        ],
        location: { lat, lng, accuracy: 6, altitude: 22 },
        proofOfLocation: makeValidPol(lat, lng),
        deviceProfile: { isMobile: true, hasCamera: true, screenWidth: 390, screenHeight: 844 },
        termsAccepted: true
      })
    });
    assert.equal(pub.status, 201);
    const sc = pub.body.sculpture;

    const ownerId = await chatCrypto.getOrCreateDeviceIdentity(owner.user.id);
    const roomKey = chatCrypto.generateRoomKeyB64();
    const { roomKeyCommit } = await chatCrypto.computeRoomPossessionProof(roomKey, sc.id, 1);
    const selfWrap = await chatCrypto.wrapRoomKeyForRecipient({
      roomKeyB64: roomKey,
      sculptureId: sc.id,
      keyEpoch: 1,
      recipientEcdhPubJwk: ownerId.ecdhPublicJwk,
      recipientPubFp: ownerId.pubFingerprint,
      grantorIdentity: ownerId
    });
    const initRes = await apiJson(`/api/sculptures/${sc.id}/chat/init`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        ownerEcdhPubJwk: ownerId.ecdhPublicJwk,
        ownerSignPubJwk: ownerId.signPublicJwk,
        ownerPubFp: ownerId.pubFingerprint,
        selfGrantEnvelope: selfWrap.wrappedKeyJson,
        selfGrantSig: selfWrap.grantSig,
        roomKeyCommit,
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(initRes.status, 200);

    const insertMsg = db.prepare(
      `INSERT INTO sculpture_chat_messages (
        id, sculpture_id, key_epoch, sender_sub, sender_pub_fp, sender_sign_pub_jwk,
        iv_b64, ciphertext_b64, aad_json, signature_b64, created_at
      ) VALUES (?, ?, 1, ?, ?, ?, 'iv', 'ct', '{}', 'sig', ?)`
    );
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    for (let i = 1; i <= 205; i += 1) {
      insertMsg.run(
        `msg-${String(i).padStart(3, '0')}`,
        sc.id,
        owner.user.id,
        ownerId.pubFingerprint,
        JSON.stringify(ownerId.signPublicJwk),
        new Date(baseMs + i * 1000).toISOString()
      );
    }

    const enterRes = await apiJson(`/api/sculptures/${sc.id}/chat/enter`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'User-Agent': mobileUa },
      body: JSON.stringify({
        requesterPubFp: ownerId.pubFingerprint,
        sightProof: await makeSight(ownerId, sc.id, sc.parcelId, lat, lng),
        deviceProfile: { isMobile: true }
      })
    });
    assert.equal(enterRes.status, 200);
    assert.equal(enterRes.body.totalMessageCount, 205);
    assert.equal(enterRes.body.messages.length, 200);
    assert.equal(enterRes.body.messages[0].id, 'msg-006', 'Oldest returned msg must be #6');
    assert.equal(enterRes.body.messages[199].id, 'msg-205', 'Newest returned msg must be #205');
  });

  test('4. IndexedDB dual-persistence recovers exact device fingerprint and room keys after localStorage eviction', async () => {
    const fakeIdb = createFakeIndexedDb();
    const prevIdb = globalThis.indexedDB;
    globalThis.indexedDB = fakeIdb.api;
    globalThis.localStorage.clear();

    try {
      const freshCrypto = await import(
        `${pathToFileURL(path.join(ROOT, 'client/src/utils/chatCrypto.js')).href}?idbtest=${Date.now()}`
      );
      const userId = 'u-idb-evict-test';
      const idBefore = await freshCrypto.getOrCreateDeviceIdentity(userId);
      const keyBefore = freshCrypto.generateRoomKeyB64();
      freshCrypto.saveLocalRoomKey(userId, 'board-xyz', 2, keyBefore);

      // Wait a tick for async IndexedDB mirror writes
      await new Promise((r) => setTimeout(r, 25));

      // Simulate mobile browser wiping localStorage!
      globalThis.localStorage.clear();
      assert.equal(freshCrypto.loadLocalRoomKey(userId, 'board-xyz', 2), '');

      // getOrCreateDeviceIdentity MUST recover the EXACT SAME keypair/fingerprint from IndexedDB
      const idAfter = await freshCrypto.getOrCreateDeviceIdentity(userId);
      assert.equal(idAfter.pubFingerprint, idBefore.pubFingerprint);

      // loadLocalRoomKeyAsync & listAllLocalRoomKeysForUserAsync MUST recover the room key & backfill localStorage
      const keyAfter = await freshCrypto.loadLocalRoomKeyAsync(userId, 'board-xyz', 2);
      assert.equal(keyAfter, keyBefore);
      assert.equal(
        freshCrypto.loadLocalRoomKey(userId, 'board-xyz', 2),
        keyBefore,
        'Recovered key must be backfilled into localStorage'
      );

      const allKeys = await freshCrypto.listAllLocalRoomKeysForUserAsync(userId);
      assert.ok(
        allKeys.some((k) => k.sculptureId === 'board-xyz' && k.keyEpoch === 2 && k.roomKeyB64 === keyBefore)
      );
    } finally {
      if (prevIdb === undefined) {
        delete globalThis.indexedDB;
      } else {
        globalThis.indexedDB = prevIdb;
      }
    }
  });
});
