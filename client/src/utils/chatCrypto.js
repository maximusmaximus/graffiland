import {
  buildParcelPresenceSignPayload,
  CHAT_CLUE_PBKDF2_ITERATIONS
} from '../../../shared/chatPolicy.mjs';

const ID_PREFIX = 'graffiland_e2ee_id_v1_';
const ROOM_PREFIX = 'graffiland_e2ee_room_v1_';
const IDB_NAME = 'graffiland_e2ee_vault_v1';
const IDB_STORE = 'kv';

const textEnc = new TextEncoder();
const textDec = new TextDecoder();

let idbOpenPromise = null;
let persistRequested = false;

function requestDurableBrowserStorage() {
  if (persistRequested) return;
  persistRequested = true;
  try {
    if (
      typeof globalThis.navigator !== 'undefined' &&
      globalThis.navigator?.storage &&
      typeof globalThis.navigator.storage.persist === 'function'
    ) {
      globalThis.navigator.storage.persist().catch(() => {});
    }
  } catch {
    // non-fatal
  }
}

function withIdbTimeout(promise, fallbackValue, timeoutMs = 2000) {
  let timer = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve(fallbackValue), timeoutMs);
      if (typeof timer?.unref === 'function') timer.unref();
    })
  ]);
}

function openE2eeVaultDb() {
  if (typeof globalThis.indexedDB === 'undefined') return Promise.resolve(null);
  if (idbOpenPromise) return idbOpenPromise;
  idbOpenPromise = withIdbTimeout(
    new Promise((resolve) => {
      try {
        const req = globalThis.indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          try {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
              db.createObjectStore(IDB_STORE);
            }
          } catch {
            // ignore upgrade errors
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          idbOpenPromise = null;
          resolve(null);
        };
        req.onblocked = () => {
          idbOpenPromise = null;
          resolve(null);
        };
      } catch {
        idbOpenPromise = null;
        resolve(null);
      }
    }),
    null
  );
  return idbOpenPromise;
}

async function idbGetItem(key) {
  const db = await openE2eeVaultDb();
  if (!db) return null;
  return withIdbTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    }),
    null
  );
}

async function idbSetItem(key, val) {
  requestDurableBrowserStorage();
  const db = await openE2eeVaultDb();
  if (!db) return false;
  return withIdbTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(String(val), key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    }),
    false
  );
}

async function idbRemoveItem(key) {
  const db = await openE2eeVaultDb();
  if (!db) return false;
  return withIdbTimeout(
    new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    }),
    false
  );
}

async function idbListEntriesByPrefix(prefix) {
  const db = await openE2eeVaultDb();
  if (!db) return [];
  return withIdbTimeout(
    new Promise((resolve) => {
      try {
        const out = [];
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve(out);
            return;
          }
          const k = String(cursor.key || '');
          if (k.startsWith(prefix) && typeof cursor.value === 'string' && cursor.value) {
            out.push([k, cursor.value]);
          }
          cursor.continue();
        };
        req.onerror = () => resolve(out);
      } catch {
        resolve([]);
      }
    }),
    []
  );
}

function bytesToB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(buf) {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function getStorage() {
  if (typeof globalThis.localStorage !== 'undefined') return globalThis.localStorage;
  if (!globalThis.__graffilandMemStore) globalThis.__graffilandMemStore = new Map();
  const map = globalThis.__graffilandMemStore;
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k)
  };
}

function stripPrivateJwk(jwk) {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}

async function computePubFingerprint(ecdhPublicJwk, signPublicJwk) {
  const canonical = JSON.stringify({
    e: [ecdhPublicJwk.x, ecdhPublicJwk.y],
    s: [signPublicJwk.x, signPublicJwk.y]
  });
  const digest = await crypto.subtle.digest('SHA-256', textEnc.encode(canonical));
  const hex = bytesToHex(digest).slice(0, 16).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

async function hydrateIdentity(rawRecord) {
  const ecdhPrivateKey = await crypto.subtle.importKey(
    'jwk',
    rawRecord.ecdhPrivateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const ecdhPublicKey = await crypto.subtle.importKey(
    'jwk',
    rawRecord.ecdhPublicJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    []
  );
  const signPrivateKey = await crypto.subtle.importKey(
    'jwk',
    rawRecord.signPrivateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign']
  );
  const signPublicKey = await crypto.subtle.importKey(
    'jwk',
    rawRecord.signPublicJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['verify']
  );

  return {
    ...rawRecord,
    ecdhPrivateKey,
    ecdhPublicKey,
    signPrivateKey,
    signPublicKey
  };
}

export async function getOrCreateDeviceIdentity(userId) {
  const store = getStorage();
  const key = `${ID_PREFIX}${userId || 'anon'}`;
  const existing = store.getItem(key);
  if (existing) {
    try {
      const hydrated = await hydrateIdentity(JSON.parse(existing));
      idbSetItem(key, existing).catch(() => {});
      return hydrated;
    } catch {
      // fall through to IndexedDB recovery before regenerating
    }
  }

  const fromIdb = await idbGetItem(key);
  if (fromIdb) {
    try {
      const hydrated = await hydrateIdentity(JSON.parse(fromIdb));
      try {
        store.setItem(key, fromIdb);
      } catch {
        // ignore storage quota error
      }
      return hydrated;
    } catch {
      // regenerate corrupted identity
    }
  }

  const ecdhPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const signPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );

  const ecdhPrivateJwk = await crypto.subtle.exportKey('jwk', ecdhPair.privateKey);
  const ecdhPublicJwk = stripPrivateJwk(await crypto.subtle.exportKey('jwk', ecdhPair.publicKey));
  const signPrivateJwk = await crypto.subtle.exportKey('jwk', signPair.privateKey);
  const signPublicJwk = stripPrivateJwk(await crypto.subtle.exportKey('jwk', signPair.publicKey));
  const pubFingerprint = await computePubFingerprint(ecdhPublicJwk, signPublicJwk);

  const record = {
    ecdhPrivateJwk,
    ecdhPublicJwk,
    signPrivateJwk,
    signPublicJwk,
    pubFingerprint
  };
  const serialized = JSON.stringify(record);
  try {
    store.setItem(key, serialized);
  } catch {
    // ignore localStorage quota error
  }
  await idbSetItem(key, serialized).catch(() => {});
  return hydrateIdentity(record);
}

export async function signSightProof(identity, { sculptureId, parcelId = '', sightProof }) {
  const payload = `${sculptureId}|${parcelId}|${identity.pubFingerprint}|${sightProof.lat}|${sightProof.lng}|${sightProof.visualDHash || ''}|${sightProof.selectedAt}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.signPrivateKey,
    textEnc.encode(payload)
  );
  return {
    ...sightProof,
    sightSignatureB64: bytesToB64(sig)
  };
}

export function generateRoomKeyB64() {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  return bytesToB64(raw);
}

export function saveLocalRoomKey(userId, sculptureId, keyEpoch, roomKeyB64) {
  const key = `${ROOM_PREFIX}${userId}_${sculptureId}_${keyEpoch}`;
  try {
    getStorage().setItem(key, roomKeyB64);
  } catch {
    // ignore localStorage quota error
  }
  idbSetItem(key, roomKeyB64).catch(() => {});
}

export function removeLocalRoomKey(userId, sculptureId, keyEpoch = 1) {
  const key = `${ROOM_PREFIX}${userId}_${sculptureId}_${keyEpoch}`;
  try {
    getStorage().removeItem(key);
  } catch {
    // ignore
  }
  idbRemoveItem(key).catch(() => {});
}

export function loadLocalRoomKey(userId, sculptureId, keyEpoch = 1) {
  return getStorage().getItem(`${ROOM_PREFIX}${userId}_${sculptureId}_${keyEpoch}`) || '';
}

export async function loadLocalRoomKeyAsync(userId, sculptureId, keyEpoch = 1) {
  const key = `${ROOM_PREFIX}${userId}_${sculptureId}_${keyEpoch}`;
  const fromLocal = getStorage().getItem(key) || '';
  if (fromLocal) {
    idbSetItem(key, fromLocal).catch(() => {});
    return fromLocal;
  }
  const fromIdb = (await idbGetItem(key)) || '';
  if (fromIdb) {
    try {
      getStorage().setItem(key, fromIdb);
    } catch {
      // ignore
    }
  }
  return fromIdb;
}

export function listAllLocalRoomKeysForUser(userId) {
  const prefix = `${ROOM_PREFIX}${userId}_`;
  const found = [];
  const collect = (k, val) => {
    if (k && k.startsWith(prefix) && val) {
      const rest = k.slice(prefix.length);
      const lastUnderscore = rest.lastIndexOf('_');
      if (lastUnderscore > 0) {
        found.push({
          sculptureId: rest.slice(0, lastUnderscore),
          keyEpoch: Number(rest.slice(lastUnderscore + 1)) || 1,
          roomKeyB64: val
        });
      }
    }
  };
  if (typeof globalThis.localStorage !== 'undefined') {
    for (let i = 0; i < globalThis.localStorage.length; i++) {
      const k = globalThis.localStorage.key(i);
      collect(k, globalThis.localStorage.getItem(k));
    }
  } else if (globalThis.__graffilandMemStore) {
    for (const [k, val] of globalThis.__graffilandMemStore.entries()) {
      collect(k, val);
    }
  }
  return found;
}

export async function listAllLocalRoomKeysForUserAsync(userId) {
  const prefix = `${ROOM_PREFIX}${userId}_`;
  const byKey = new Map();
  for (const item of listAllLocalRoomKeysForUser(userId)) {
    byKey.set(`${item.sculptureId}:${item.keyEpoch}`, item);
  }
  const idbEntries = await idbListEntriesByPrefix(prefix);
  const store = getStorage();
  for (const [k, val] of idbEntries) {
    const rest = k.slice(prefix.length);
    const lastUnderscore = rest.lastIndexOf('_');
    if (lastUnderscore <= 0 || !val) continue;
    const sculptureId = rest.slice(0, lastUnderscore);
    const keyEpoch = Number(rest.slice(lastUnderscore + 1)) || 1;
    const mapKey = `${sculptureId}:${keyEpoch}`;
    if (!byKey.has(mapKey)) {
      byKey.set(mapKey, { sculptureId, keyEpoch, roomKeyB64: val });
      try {
        store.setItem(k, val);
      } catch {
        // ignore
      }
    }
  }
  return Array.from(byKey.values());
}

/**
 * Produces a double-hashed blinded possession proof so holders of K_room can prove
 * knowledge of K_room (e.g. after clue unlock) without exposing K_room or the clue answer.
 */
export async function computeRoomPossessionProof(roomKeyB64, sculptureId, keyEpoch = 1) {
  const hmacKey = await crypto.subtle.importKey(
    'raw',
    b64ToBytes(roomKeyB64),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const tag = await crypto.subtle.sign(
    'HMAC',
    hmacKey,
    textEnc.encode(`graffiland:room-commit:${sculptureId}:${keyEpoch}`)
  );
  const roomProofToken = bytesToHex(tag);
  const commitDigest = await crypto.subtle.digest('SHA-256', textEnc.encode(roomProofToken));
  return {
    roomProofToken,
    roomKeyCommit: bytesToHex(commitDigest)
  };
}

async function deriveEcdhWrapKey(ecdhPrivKey, peerPubJwk, sculptureId, keyEpoch, recipientPubFp) {
  const peerKey = await crypto.subtle.importKey(
    'jwk',
    stripPrivateJwk(peerPubJwk),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerKey },
    ecdhPrivKey,
    256
  );
  const hkdfBase = await crypto.subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: textEnc.encode(`graffiland-ecdh-wrap-v1:${sculptureId}:${keyEpoch}`),
      info: textEnc.encode(String(recipientPubFp))
    },
    hkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function wrapRoomKeyForRecipient({
  roomKeyB64,
  sculptureId,
  keyEpoch = 1,
  recipientEcdhPubJwk,
  recipientPubFp,
  grantorIdentity
}) {
  // Fresh ephemeral ECDH keypair per grant gives per-delivery forward secrecy
  const ephPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const ephPubJwk = stripPrivateJwk(await crypto.subtle.exportKey('jwk', ephPair.publicKey));
  const wrapKey = await deriveEcdhWrapKey(
    ephPair.privateKey,
    recipientEcdhPubJwk,
    sculptureId,
    keyEpoch,
    recipientPubFp
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = textEnc.encode(`${sculptureId}|${keyEpoch}|${recipientPubFp}`);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    wrapKey,
    b64ToBytes(roomKeyB64)
  );

  const ivB64 = bytesToB64(iv);
  const ctB64 = bytesToB64(ct);
  const signPayload = `${sculptureId}|${keyEpoch}|${recipientPubFp}|${ephPubJwk.x}|${ephPubJwk.y}|${ivB64}|${ctB64}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    grantorIdentity.signPrivateKey,
    textEnc.encode(signPayload)
  );

  return {
    wrappedKeyJson: {
      alg: 'ECDH-P256-HKDF-SHA256-AES256GCM',
      ephPubJwk,
      iv: ivB64,
      ciphertext: ctB64
    },
    grantSig: bytesToB64(sig)
  };
}

export async function unwrapRoomKeyFromGrant({
  wrappedKeyJson,
  grantSig,
  grantorSignPubJwk,
  sculptureId,
  keyEpoch = 1,
  identity
}) {
  if (!wrappedKeyJson?.ephPubJwk || !wrappedKeyJson?.iv || !wrappedKeyJson?.ciphertext) {
    throw new Error('Missing wrapped key payload');
  }

  if (grantSig && grantorSignPubJwk) {
    const signPub = await crypto.subtle.importKey(
      'jwk',
      stripPrivateJwk(grantorSignPubJwk),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const signPayload = `${sculptureId}|${keyEpoch}|${identity.pubFingerprint}|${wrappedKeyJson.ephPubJwk.x}|${wrappedKeyJson.ephPubJwk.y}|${wrappedKeyJson.iv}|${wrappedKeyJson.ciphertext}`;
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      signPub,
      b64ToBytes(grantSig),
      textEnc.encode(signPayload)
    );
    if (!valid) {
      throw new Error('Invalid grantor ECDSA signature on key envelope.');
    }
  }

  const wrapKey = await deriveEcdhWrapKey(
    identity.ecdhPrivateKey,
    wrappedKeyJson.ephPubJwk,
    sculptureId,
    keyEpoch,
    identity.pubFingerprint
  );
  const aad = textEnc.encode(`${sculptureId}|${keyEpoch}|${identity.pubFingerprint}`);
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: b64ToBytes(wrappedKeyJson.iv),
      additionalData: aad,
      tagLength: 128
    },
    wrapKey,
    b64ToBytes(wrappedKeyJson.ciphertext)
  );
  return bytesToB64(plain);
}

export function normalizeClueAnswer(answer) {
  return String(answer || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

async function deriveClueAesKey(clueAnswer, sculptureId, keyEpoch = 1, iterations = CHAT_CLUE_PBKDF2_ITERATIONS) {
  const norm = normalizeClueAnswer(clueAnswer);
  if (!norm) throw new Error('Enter the real-world clue answer first.');
  const base = await crypto.subtle.importKey('raw', textEnc.encode(norm), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: textEnc.encode(`graffiland:clue:v1:${sculptureId}:${keyEpoch}`),
      iterations
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function wrapRoomKeyWithClue({ roomKeyB64, sculptureId, keyEpoch = 1, clueAnswer }) {
  const aesKey = await deriveClueAesKey(clueAnswer, sculptureId, keyEpoch);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = textEnc.encode(`${sculptureId}|${keyEpoch}|clue`);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    aesKey,
    b64ToBytes(roomKeyB64)
  );
  return {
    alg: 'PBKDF2-SHA256-AES256GCM',
    iterations: CHAT_CLUE_PBKDF2_ITERATIONS,
    iv: bytesToB64(iv),
    ciphertext: bytesToB64(ct)
  };
}

export async function unwrapRoomKeyWithClue({ clueWrappedJson, sculptureId, keyEpoch = 1, clueAnswer }) {
  const iterations = Number(clueWrappedJson?.iterations) || CHAT_CLUE_PBKDF2_ITERATIONS;
  const aesKey = await deriveClueAesKey(clueAnswer, sculptureId, keyEpoch, iterations);
  const aad = textEnc.encode(`${sculptureId}|${keyEpoch}|clue`);
  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: b64ToBytes(clueWrappedJson.iv),
      additionalData: aad,
      tagLength: 128
    },
    aesKey,
    b64ToBytes(clueWrappedJson.ciphertext)
  );
  return bytesToB64(plain);
}

export async function encryptChatMessage({
  roomKeyB64,
  sculptureId,
  keyEpoch = 1,
  senderSub,
  identity,
  text,
  authorName,
  authorUsername = '',
  replyTo = null,
  sightDistM = null,
  altM = null
}) {
  const cleanText = String(text || '').trim().slice(0, 500);
  if (!cleanText) throw new Error('Message cannot be empty.');
  const clientMsgId = crypto.randomUUID();
  const sentAt = new Date().toISOString();

  const cleanUsername = String(authorUsername || '').replace(/^@+/, '').trim().slice(0, 32);
  const cleanReplyTo =
    replyTo && typeof replyTo === 'object' && replyTo.id
      ? {
          id: String(replyTo.id).slice(0, 64),
          authorName: String(replyTo.authorName || 'Artist').slice(0, 48),
          authorUsername: String(replyTo.authorUsername || '').replace(/^@+/, '').trim().slice(0, 32),
          preview: String(replyTo.preview || '').trim().slice(0, 110)
        }
      : null;

  const payloadJson = JSON.stringify({
    v: 1,
    text: cleanText,
    authorName: String(authorName || 'Artist').slice(0, 48),
    ...(cleanUsername ? { authorUsername: cleanUsername } : {}),
    ...(cleanReplyTo ? { replyTo: cleanReplyTo } : {}),
    sightDistM,
    altM,
    sentAt
  });

  const aadJson = JSON.stringify({
    sculptureId,
    keyEpoch,
    senderSub,
    senderPubFp: identity.pubFingerprint,
    clientMsgId
  });

  const aesKey = await crypto.subtle.importKey(
    'raw',
    b64ToBytes(roomKeyB64),
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEnc.encode(aadJson), tagLength: 128 },
    aesKey,
    textEnc.encode(payloadJson)
  );

  const ivB64 = bytesToB64(iv);
  const ciphertextB64 = bytesToB64(ct);
  const signInput = `${sculptureId}|${keyEpoch}|${identity.pubFingerprint}|${ivB64}|${ciphertextB64}|${aadJson}`;
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.signPrivateKey,
    textEnc.encode(signInput)
  );

  return {
    id: clientMsgId,
    keyEpoch,
    senderPubFp: identity.pubFingerprint,
    senderSignPubJwk: identity.signPublicJwk,
    ivB64,
    ciphertextB64,
    aadJson,
    signatureB64: bytesToB64(sig)
  };
}

export async function decryptChatMessage({ msg, roomKeyB64, sculptureId }) {
  const parsedAad = JSON.parse(msg.aadJson || '{}');
  if (
    parsedAad.sculptureId !== sculptureId ||
    Number(parsedAad.keyEpoch) !== Number(msg.keyEpoch) ||
    parsedAad.senderSub !== msg.senderSub ||
    parsedAad.senderPubFp !== msg.senderPubFp
  ) {
    throw new Error('Authenticated metadata mismatch.');
  }

  let verifiedSig = false;
  if (msg.senderSignPubJwk && msg.signatureB64) {
    const signPub = await crypto.subtle.importKey(
      'jwk',
      stripPrivateJwk(msg.senderSignPubJwk),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const signInput = `${sculptureId}|${msg.keyEpoch}|${msg.senderPubFp}|${msg.ivB64}|${msg.ciphertextB64}|${msg.aadJson}`;
    verifiedSig = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      signPub,
      b64ToBytes(msg.signatureB64),
      textEnc.encode(signInput)
    );
  }

  if (!verifiedSig) {
    throw new Error('Failed ECDSA sender signature verification.');
  }

  const aesKey = await crypto.subtle.importKey(
    'raw',
    b64ToBytes(roomKeyB64),
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: b64ToBytes(msg.ivB64),
      additionalData: textEnc.encode(msg.aadJson),
      tagLength: 128
    },
    aesKey,
    b64ToBytes(msg.ciphertextB64)
  );

  const data = JSON.parse(textDec.decode(plain));
  return {
    id: msg.id,
    senderSub: msg.senderSub,
    senderUsername: String(msg.senderUsername || data.authorUsername || '').trim(),
    senderAvatar: String(msg.senderAvatar || data.authorAvatar || '').trim(),
    senderPubFp: msg.senderPubFp,
    createdAt: msg.createdAt,
    verifiedSig,
    text: String(data.text || ''),
    authorName: String(data.authorName || 'Artist'),
    replyTo: data.replyTo && typeof data.replyTo === 'object' ? data.replyTo : null,
    sightDistM: data.sightDistM ?? null,
    altM: data.altM ?? null,
    sentAt: data.sentAt || msg.createdAt
  };
}

async function derivePinBatchKey({ parcelSealKeyB64, sculptureId, parcelId, geohash, usages }) {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    b64ToBytes(parcelSealKeyB64),
    'HKDF',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: textEnc.encode(`graffiland-ipfs-pin-batch-v1:${sculptureId}:${parcelId}`),
      info: textEnc.encode(String(geohash || '').toLowerCase())
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  );
}

export async function computeSealKeyCommitment(parcelSealKeyB64) {
  const digest = await crypto.subtle.digest('SHA-256', b64ToBytes(parcelSealKeyB64));
  return bytesToHex(digest);
}

export async function encryptPinnedIpfsBatch({
  pins,
  sculptureId,
  parcelId,
  geohash,
  batchSeq = 1,
  parcelSealKeyB64,
  identity
}) {
  const cleanPins = (Array.isArray(pins) ? pins : [])
    .map((p) => ({
      id: String(p?.id || crypto.randomUUID()),
      text: String(p?.text || '').trim().slice(0, 500),
      authorName: String(p?.authorName || 'Land Holder').slice(0, 80),
      authorAddress: String(p?.authorAddress || ''),
      pinnedAt: p?.pinnedAt || new Date().toISOString(),
      updatedAt: p?.updatedAt || new Date().toISOString()
    }))
    .filter((p) => p.text.length > 0);

  const updatedAt = new Date().toISOString();
  const aadJson = JSON.stringify({
    version: 'graffiland-pins-ipfs-v1',
    sculptureId,
    parcelId,
    geohash: String(geohash || '').toLowerCase(),
    batchSeq: Number(batchSeq)
  });

  const aesKey = await derivePinBatchKey({
    parcelSealKeyB64,
    sculptureId,
    parcelId,
    geohash,
    usages: ['encrypt']
  });

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = JSON.stringify({
    pins: cleanPins,
    updatedAt
  });
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEnc.encode(aadJson), tagLength: 128 },
    aesKey,
    textEnc.encode(plaintext)
  );

  const ivB64 = bytesToB64(iv);
  const ciphertextB64 = bytesToB64(ct);
  const keyCommitment = await computeSealKeyCommitment(parcelSealKeyB64);

  let ownerSignatureB64 = '';
  let ownerSignPubJwk = null;
  let ownerPubFp = '';
  if (identity?.signPrivateKey && identity?.signPublicJwk) {
    const signInput = `${aadJson}|${ivB64}|${ciphertextB64}|${keyCommitment}`;
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      identity.signPrivateKey,
      textEnc.encode(signInput)
    );
    ownerSignatureB64 = bytesToB64(sig);
    ownerSignPubJwk = stripPrivateJwk(identity.signPublicJwk);
    ownerPubFp = identity.pubFingerprint;
  }

  return {
    version: 'graffiland-pins-ipfs-v1',
    alg: 'AES-GCM-HKDF-PARCEL-SEAL',
    sculptureId,
    parcelId,
    geohash: String(geohash || '').toLowerCase(),
    batchSeq: Number(batchSeq),
    pinCount: cleanPins.length,
    aadJson,
    ivB64,
    ciphertextB64,
    keyCommitment,
    ownerPubFp,
    ownerSignPubJwk,
    ownerSignatureB64,
    updatedAt
  };
}

export async function decryptPinnedIpfsBatch({
  encryptedBatch,
  parcelSealKeyB64,
  sculptureId,
  parcelId,
  geohash
}) {
  if (!encryptedBatch?.ivB64 || !encryptedBatch?.ciphertextB64 || !encryptedBatch?.aadJson) {
    throw new Error('Invalid encrypted IPFS pin batch envelope.');
  }
  const parsedAad = JSON.parse(encryptedBatch.aadJson);
  if (
    parsedAad.sculptureId !== sculptureId ||
    parsedAad.parcelId !== parcelId ||
    String(parsedAad.geohash || '').toLowerCase() !== String(geohash || '').toLowerCase()
  ) {
    throw new Error('Encrypted IPFS batch parcel mismatch.');
  }

  if (encryptedBatch.keyCommitment) {
    const actualCommit = await computeSealKeyCommitment(parcelSealKeyB64);
    if (actualCommit !== encryptedBatch.keyCommitment) {
      throw new Error('Parcel seal key commitment mismatch.');
    }
  }

  let sigVerified = false;
  if (encryptedBatch.ownerSignPubJwk && encryptedBatch.ownerSignatureB64) {
    const signPub = await crypto.subtle.importKey(
      'jwk',
      stripPrivateJwk(encryptedBatch.ownerSignPubJwk),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const signInput = `${encryptedBatch.aadJson}|${encryptedBatch.ivB64}|${encryptedBatch.ciphertextB64}|${encryptedBatch.keyCommitment || ''}`;
    sigVerified = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      signPub,
      b64ToBytes(encryptedBatch.ownerSignatureB64),
      textEnc.encode(signInput)
    );
    if (!sigVerified) {
      throw new Error('Land holder signature verification failed on IPFS pin batch.');
    }
  }

  const aesKey = await derivePinBatchKey({
    parcelSealKeyB64,
    sculptureId,
    parcelId,
    geohash,
    usages: ['decrypt']
  });

  const plain = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: b64ToBytes(encryptedBatch.ivB64),
      additionalData: textEnc.encode(encryptedBatch.aadJson),
      tagLength: 128
    },
    aesKey,
    b64ToBytes(encryptedBatch.ciphertextB64)
  );

  const data = JSON.parse(textDec.decode(plain));
  return {
    pins: Array.isArray(data.pins) ? data.pins : [],
    updatedAt: data.updatedAt || encryptedBatch.updatedAt || '',
    batchSeq: Number(parsedAad.batchSeq || encryptedBatch.batchSeq || 1),
    sigVerified
  };
}

export async function signParcelPresenceProof(
  identity,
  { sculptureId, parcelId, geohash, challengeId, challengeNonce, sightProof, polSnapshot }
) {
  const cameraFrames = Math.max(
    Number(polSnapshot?.cameraFrames || 0),
    Number(sightProof?.cameraFrames || 0)
  );
  const visualDHash = String(polSnapshot?.visualDHash || sightProof?.visualDHash || '');
  const payload = buildParcelPresenceSignPayload({
    sculptureId,
    parcelId,
    geohash,
    challengeId,
    challengeNonce,
    pubFingerprint: identity.pubFingerprint,
    lat: sightProof.lat,
    lng: sightProof.lng,
    cameraFrames,
    visualDHash,
    selectedAt: sightProof.selectedAt
  });
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    identity.signPrivateKey,
    textEnc.encode(payload)
  );
  return {
    challengeId,
    requesterPubFp: identity.pubFingerprint,
    requesterEcdhPubJwk: identity.ecdhPublicJwk,
    requesterSignPubJwk: identity.signPublicJwk,
    presenceSignatureB64: bytesToB64(sig),
    sightProof,
    polSnapshot
  };
}

export const CHAT_BACKUP_PBKDF2_ITERATIONS = 210000;
export const CHAT_BACKUP_MIN_PIN_LEN = 6;

/**
 * Exports this device's E2EE identity keypair and all locally cached Land Chat room keys
 * into an in-memory payload ready to be encrypted client-side before cloud backup.
 */
export async function exportLocalChatVaultPayload(userId) {
  if (!userId) throw new Error('Sign in before backing up your Land Chat keys.');
  const identity = await getOrCreateDeviceIdentity(userId);
  const roomKeys = await listAllLocalRoomKeysForUserAsync(userId);
  return {
    version: 1,
    pubFingerprint: identity.pubFingerprint,
    identityRecord: {
      ecdhPrivateJwk: identity.ecdhPrivateJwk,
      ecdhPublicJwk: identity.ecdhPublicJwk,
      signPrivateJwk: identity.signPrivateJwk,
      signPublicJwk: identity.signPublicJwk,
      pubFingerprint: identity.pubFingerprint
    },
    roomKeys: roomKeys.map((entry) => ({
      sculptureId: String(entry.sculptureId || ''),
      keyEpoch: Number(entry.keyEpoch || 1),
      roomKeyB64: String(entry.roomKeyB64 || '')
    })),
    keyCount: roomKeys.length,
    exportedAt: new Date().toISOString()
  };
}

/**
 * Restores a decrypted zero-knowledge chat vault payload into BOTH localStorage and IndexedDB
 * on this device so the exact device fingerprint and every backed-up Land room key work immediately.
 */
export async function importLocalChatVaultPayload(userId, vaultPayload) {
  if (!userId) throw new Error('Sign in before restoring your Land Chat keys.');
  if (!vaultPayload || typeof vaultPayload !== 'object') {
    throw new Error('Invalid chat key backup payload.');
  }
  const rec = vaultPayload.identityRecord;
  if (
    !rec ||
    typeof rec !== 'object' ||
    !rec.ecdhPrivateJwk ||
    !rec.ecdhPublicJwk ||
    !rec.signPrivateJwk ||
    !rec.signPublicJwk
  ) {
    throw new Error('Chat key backup is missing a valid device identity keypair.');
  }
  const verifiedFp = await computePubFingerprint(rec.ecdhPublicJwk, rec.signPublicJwk);
  const normalizedRecord = {
    ecdhPrivateJwk: rec.ecdhPrivateJwk,
    ecdhPublicJwk: stripPrivateJwk(rec.ecdhPublicJwk),
    signPrivateJwk: rec.signPrivateJwk,
    signPublicJwk: stripPrivateJwk(rec.signPublicJwk),
    pubFingerprint: verifiedFp
  };
  // Validate keys import cleanly before overwriting local storage
  await hydrateIdentity(normalizedRecord);

  const idKey = `${ID_PREFIX}${userId}`;
  const serialized = JSON.stringify(normalizedRecord);
  try {
    getStorage().setItem(idKey, serialized);
  } catch {
    // ignore quota error
  }
  await idbSetItem(idKey, serialized).catch(() => {});

  let restoredKeyCount = 0;
  const list = Array.isArray(vaultPayload.roomKeys) ? vaultPayload.roomKeys : [];
  for (const item of list) {
    const bId = String(item?.sculptureId || '').trim();
    const ep = Number(item?.keyEpoch || 1);
    const rk = String(item?.roomKeyB64 || '').trim();
    if (!bId || !rk || !Number.isInteger(ep) || ep < 1) continue;
    saveLocalRoomKey(userId, bId, ep, rk);
    restoredKeyCount += 1;
  }

  return {
    pubFingerprint: verifiedFp,
    restoredKeyCount
  };
}

async function deriveChatBackupWrapKey({
  userId,
  wrapMethod,
  saltBytes,
  iterations = CHAT_BACKUP_PBKDF2_ITERATIONS,
  recoveryPin = '',
  prfBytes = null,
  usages = ['encrypt']
}) {
  if (wrapMethod === 'passkey-prf') {
    const rawPrf = prfBytes instanceof Uint8Array ? prfBytes : new Uint8Array(prfBytes || 0);
    if (rawPrf.byteLength < 16) {
      throw new Error('Valid Passkey PRF key material is required.');
    }
    const hkdfBase = await crypto.subtle.importKey('raw', rawPrf, 'HKDF', false, ['deriveKey']);
    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: saltBytes,
        info: textEnc.encode(`graffiland-chat-backup-v1:passkey-prf:${userId}`)
      },
      hkdfBase,
      { name: 'AES-GCM', length: 256 },
      false,
      usages
    );
  }

  const cleanPin = String(recoveryPin || '').trim();
  if (cleanPin.length < CHAT_BACKUP_MIN_PIN_LEN) {
    throw new Error(`Enter a Recovery PIN or passphrase of at least ${CHAT_BACKUP_MIN_PIN_LEN} characters.`);
  }
  const pbkdfBase = await crypto.subtle.importKey(
    'raw',
    textEnc.encode(cleanPin),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBytes,
      iterations: Math.max(100000, Number(iterations) || CHAT_BACKUP_PBKDF2_ITERATIONS)
    },
    pbkdfBase,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  );
}

/**
 * Encrypts a user's Land Chat identity & room-key vault strictly client-side with AES-256-GCM
 * using either a Recovery PIN/Passphrase (PBKDF2-SHA256) or WebAuthn Passkey PRF (HKDF-SHA256).
 */
export async function encryptChatKeyBackup({
  userId,
  vaultPayload,
  wrapMethod = 'pin-pbkdf2',
  recoveryPin = '',
  prfBytes = null,
  prfCredentialId = '',
  saltB64 = ''
}) {
  if (!userId) throw new Error('Sign in before encrypting a chat key backup.');
  if (!vaultPayload?.identityRecord?.pubFingerprint) {
    throw new Error('Valid local chat vault payload is required.');
  }
  const method = wrapMethod === 'passkey-prf' ? 'passkey-prf' : 'pin-pbkdf2';
  const saltBytes = saltB64 ? b64ToBytes(saltB64) : crypto.getRandomValues(new Uint8Array(16));
  const resolvedSaltB64 = bytesToB64(saltBytes);
  const iterations = method === 'pin-pbkdf2' ? CHAT_BACKUP_PBKDF2_ITERATIONS : 0;

  const aesKey = await deriveChatBackupWrapKey({
    userId,
    wrapMethod: method,
    saltBytes,
    iterations,
    recoveryPin,
    prfBytes,
    usages: ['encrypt']
  });

  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aadJson = JSON.stringify({
    version: 1,
    userId: String(userId),
    wrapMethod: method,
    pubFingerprint: String(vaultPayload.identityRecord.pubFingerprint)
  });

  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: textEnc.encode(aadJson), tagLength: 128 },
    aesKey,
    textEnc.encode(JSON.stringify(vaultPayload))
  );

  return {
    version: 1,
    wrapMethod: method,
    saltB64: resolvedSaltB64,
    iterations,
    prfCredentialId: method === 'passkey-prf' ? String(prfCredentialId || '') : '',
    ivB64: bytesToB64(iv),
    ciphertextB64: bytesToB64(ct),
    aadJson,
    pubFingerprint: String(vaultPayload.identityRecord.pubFingerprint),
    keyCount: Array.isArray(vaultPayload.roomKeys) ? vaultPayload.roomKeys.length : 0
  };
}

/**
 * Decrypts a zero-knowledge Land Chat key backup strictly client-side.
 * Throws if the PIN/Passkey is wrong or if AAD metadata was tampered with.
 */
export async function decryptChatKeyBackup({
  userId,
  backup,
  recoveryPin = '',
  prfBytes = null
}) {
  if (!userId || !backup?.ivB64 || !backup?.ciphertextB64 || !backup?.saltB64 || !backup?.aadJson) {
    throw new Error('Invalid encrypted chat key backup.');
  }
  const parsedAad = JSON.parse(backup.aadJson);
  if (parsedAad?.userId !== String(userId) || Number(parsedAad?.version) !== 1) {
    throw new Error('Backup account binding mismatch.');
  }
  const method = backup.wrapMethod === 'passkey-prf' ? 'passkey-prf' : 'pin-pbkdf2';
  if (parsedAad?.wrapMethod !== method) {
    throw new Error('Backup encryption method mismatch.');
  }

  const aesKey = await deriveChatBackupWrapKey({
    userId,
    wrapMethod: method,
    saltBytes: b64ToBytes(backup.saltB64),
    iterations: Number(backup.iterations || CHAT_BACKUP_PBKDF2_ITERATIONS),
    recoveryPin,
    prfBytes,
    usages: ['decrypt']
  });

  let plainBuf;
  try {
    plainBuf = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: b64ToBytes(backup.ivB64),
        additionalData: textEnc.encode(backup.aadJson),
        tagLength: 128
      },
      aesKey,
      b64ToBytes(backup.ciphertextB64)
    );
  } catch {
    throw new Error(
      method === 'passkey-prf'
        ? 'Could not unlock backup with that Passkey. Use the same Passkey that created the backup.'
        : 'Incorrect Recovery PIN or passphrase.'
    );
  }

  return JSON.parse(textDec.decode(plainBuf));
}
